import { randomUUID } from 'node:crypto';
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
  type QueryCommandInput,
  type ScanCommandInput,
} from '@aws-sdk/lib-dynamodb';
import type {
  AppUser,
  AuditEntry,
  ServiceGrant,
  ShareRecord,
  CameraRecord,
  CommandRecord,
  DataUsageDay,
  DataUsageReport,
  HubRecord,
  MediaRecord,
  FirmwareChange,
  FoundCamera,
  Sample,
  SampleOwner,
  DeleteTarget,
  ScheduleConfig,
  VideoState,
} from '../model';
import { AUDIT_KEEP_S, HISTORY_KEEP_S, SERVICE_GRANT_KEEP_S } from '../model';
import type { CameraTelemetry, HubTelemetry, Store } from './types';

/*
 * Single-table layout (PK / SK):
 *   HUB#<hubId>  / META                   hub record
 *   HUB#<hubId>  / CAM#<camId>            hub → camera (listing)
 *   USER#<id>    / HUB#<hubId>            user → hub link
 *   HUB#<hubId>  / USER#<id>              hub → user link (who gets notified)
 *   USER#<id>    / APP                    gallery app user (token hash, role, TOTP)
 *   AUDIT        / <at>#<random>          admin audit log entry (ttl)
 *   SERVICE      / GRANT#<id>             sign-in of the Claude connector (ttl, #552)
 *   SERVICE      / CALLS#<day>            its tool calls on a UTC day (ttl)
 *   SHARE#<hash> / META                   share link by token hash (ttl, #444)
 *   USER#<id>    / SHARE#<created>#<id>   share link of its owner (ttl)
 *   CAM#<camId>  / META                   camera record (with hubId)
 *   CAM#<camId>  / MEDIA#<dir>#<num>      media (zero-padded, sorts by file)
 *   CAM#<camId>  / CMD#<id>               command
 *   HUB#<hubId>  / BAT#<at>               battery sample of the hub (ttl)
 *   CAM#<camId>  / BAT#<at>               battery/SD sample of a camera (ttl)
 *   HUB#<hubId>  / FW#<at>                firmware change of the hub (ttl)
 *   HUB#<hubId>  / BLE#<address>          camera the hub found (#297)
 */
const hubPk = (hubId: string) => `HUB#${hubId}`;
const camPk = (camId: string) => `CAM#${camId}`;
const userPk = (userId: number) => `USER#${userId}`;
const mediaSk = (mediaId: number) => `MEDIA#${mediaId}`;
const cmdSk = (id: string) => `CMD#${id}`;
// Zero-padded so the sort key orders by time.
const sampleSk = (at: number) => `BAT#${String(Math.max(0, Math.floor(at))).padStart(10, '0')}`;
const ownerPk = (owner: SampleOwner) =>
  'hubId' in owner ? hubPk(owner.hubId) : camPk(owner.camId);

const userShareSk = (share: Pick<ShareRecord, 'created' | 'shareId'>) =>
  `SHARE#${String(share.created).padStart(10, '0')}#${share.shareId}`;

function withoutTtl(item: ShareRecord & { ttl?: number }): ShareRecord {
  const { ttl: _ttl, ...share } = item;
  void _ttl;
  return share;
}

function strip<T>(item: Record<string, unknown>): T {
  const { PK: _pk, SK: _sk, ...rest } = item;
  void _pk;
  void _sk;
  return rest as T;
}

function isConditionFailure(error: unknown): boolean {
  if (error instanceof ConditionalCheckFailedException) return true;
  // Transactions report failed conditions as cancellation reasons.
  const reasons = (error as { CancellationReasons?: Array<{ Code?: string }> }).CancellationReasons;
  return Array.isArray(reasons) && reasons.some((r) => r.Code === 'ConditionalCheckFailed');
}

export class DynamoStore implements Store {
  private readonly db: DynamoDBDocumentClient;

  constructor(
    private readonly table: string,
    client: DynamoDBClient = new DynamoDBClient({}),
  ) {
    this.db = DynamoDBDocumentClient.from(client, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  // ---- Hubs ----------------------------------------------------------------

  async putHub(hub: HubRecord): Promise<void> {
    await this.db.send(
      new PutCommand({ TableName: this.table, Item: { PK: hubPk(hub.hubId), SK: 'META', ...hub } }),
    );
  }

  async getHub(hubId: string): Promise<HubRecord | undefined> {
    return this.getItem<HubRecord>(hubPk(hubId), 'META');
  }

  /**
   * A scan: hubs have no index item of their own. Only the admin asks for
   * this, and the table is small (one maintainer's hubs, decision 8 of #258).
   */
  async listHubIds(): Promise<string[]> {
    const input: ScanCommandInput = {
      TableName: this.table,
      FilterExpression: 'SK = :meta AND begins_with(PK, :hub)',
      ExpressionAttributeValues: { ':meta': 'META', ':hub': 'HUB#' },
      ProjectionExpression: 'hubId',
    };
    const ids: string[] = [];
    let start: ScanCommandInput['ExclusiveStartKey'];
    do {
      const page = await this.db.send(new ScanCommand({ ...input, ExclusiveStartKey: start }));
      for (const item of page.Items ?? []) ids.push(String(item.hubId));
      start = page.LastEvaluatedKey;
    } while (start);
    return ids.sort();
  }

  async updateHub(
    hubId: string,
    telemetry: HubTelemetry,
    lastSeen: number,
    clear: ReadonlyArray<keyof HubTelemetry> = [],
  ): Promise<void> {
    await this.updateFields(hubPk(hubId), 'META', { ...telemetry, lastSeen }, clear);
  }

  async setHubScheduleConfig(hubId: string, config: ScheduleConfig): Promise<void> {
    await this.updateFields(hubPk(hubId), 'META', { scheduleConfig: config });
  }

  async setHubDeleteTargets(hubId: string, targets: DeleteTarget[]): Promise<void> {
    await this.updateFields(hubPk(hubId), 'META', { deleteTargets: targets });
  }

  async setHubDataBudget(hubId: string, budgetMB: number | undefined): Promise<void> {
    if (budgetMB !== undefined) {
      await this.updateFields(hubPk(hubId), 'META', { dataBudgetMB: budgetMB });
      return;
    }
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { PK: hubPk(hubId), SK: 'META' },
        ConditionExpression: 'attribute_exists(PK)',
        UpdateExpression: 'REMOVE dataBudgetMB',
      }),
    );
  }

  async addDataUsage(hubId: string, day: string, report: DataUsageReport): Promise<void> {
    // ADD is atomic: two check-ins on one day cannot overwrite each other.
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { PK: hubPk(hubId), SK: `USE#${day}#${report.transport}` },
        UpdateExpression:
          'ADD txBytes :tx, rxBytes :rx SET #day = :day, transport = :t, #ttl = :ttl',
        ExpressionAttributeNames: { '#day': 'day', '#ttl': 'ttl' },
        ExpressionAttributeValues: {
          ':tx': report.txBytes,
          ':rx': report.rxBytes,
          ':day': day,
          ':t': report.transport,
          ':ttl': Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000) + HISTORY_KEEP_S,
        },
      }),
    );
  }

  async listDataUsage(hubId: string, sinceDay: string): Promise<DataUsageDay[]> {
    const page = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'PK = :pk AND SK BETWEEN :from AND :to',
        ExpressionAttributeValues: {
          ':pk': hubPk(hubId),
          ':from': `USE#${sinceDay}`,
          ':to': 'USE#~',
        },
      }),
    );
    return (page.Items ?? []).map((item) => ({
      day: String(item.day),
      transport: item.transport as DataUsageDay['transport'],
      txBytes: Number(item.txBytes ?? 0),
      rxBytes: Number(item.rxBytes ?? 0),
    }));
  }

  // ---- Cameras -------------------------------------------------------------

  async claimCamera(camId: string, hubId: string) {
    const camera: CameraRecord = { camId, hubId, name: camId, lastSeen: 0 };
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.table,
                Item: { PK: camPk(camId), SK: 'META', ...camera },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            {
              Put: {
                TableName: this.table,
                Item: { PK: hubPk(hubId), SK: `CAM#${camId}`, camId },
              },
            },
          ],
        }),
      );
      return { camera, created: true };
    } catch (error) {
      if (!isConditionFailure(error)) throw error;
    }
    const existing = await this.getCamera(camId);
    if (!existing) throw new Error(`Camera ${camId} vanished while claiming it`);
    return { camera: existing, created: false };
  }

  async getCamera(camId: string): Promise<CameraRecord | undefined> {
    return this.getItem<CameraRecord>(camPk(camId), 'META');
  }

  async renameCamera(camId: string, name: string): Promise<void> {
    await this.updateFields(camPk(camId), 'META', { name });
  }

  async setCameraHidden(camId: string, hidden: boolean): Promise<void> {
    await this.updateFields(camPk(camId), 'META', { hidden });
  }

  async updateCamera(camId: string, telemetry: CameraTelemetry, lastSeen: number): Promise<void> {
    await this.updateFields(camPk(camId), 'META', { ...telemetry, lastSeen });
  }

  async listHubCameraIds(hubId: string): Promise<string[]> {
    const items = await this.queryPrefix(hubPk(hubId), 'CAM#');
    return items.map((item) => String(item.camId));
  }

  // ---- Users ---------------------------------------------------------------

  async linkUser(userId: number, hubId: string): Promise<void> {
    await this.db.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: { TableName: this.table, Item: { PK: userPk(userId), SK: `HUB#${hubId}`, hubId } },
          },
          {
            Put: {
              TableName: this.table,
              Item: { PK: hubPk(hubId), SK: `USER#${userId}`, userId },
            },
          },
        ],
      }),
    );
  }

  async unlinkUser(userId: number, hubId: string): Promise<void> {
    await this.db.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Delete: { TableName: this.table, Key: { PK: userPk(userId), SK: `HUB#${hubId}` } },
          },
          {
            Delete: { TableName: this.table, Key: { PK: hubPk(hubId), SK: `USER#${userId}` } },
          },
        ],
      }),
    );
  }

  async listUserHubIds(userId: number): Promise<string[]> {
    const items = await this.queryPrefix(userPk(userId), 'HUB#');
    return items.map((item) => String(item.hubId));
  }

  async isLinked(userId: number, hubId: string): Promise<boolean> {
    return (await this.getItem(userPk(userId), `HUB#${hubId}`)) !== undefined;
  }

  async listHubUserIds(hubId: string): Promise<number[]> {
    const items = await this.queryPrefix(hubPk(hubId), 'USER#');
    return items.map((item) => Number(item.userId));
  }

  async putAppUser(user: AppUser): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: { PK: userPk(user.userId), SK: 'APP', ...user },
      }),
    );
  }

  async getAppUser(userId: number): Promise<AppUser | undefined> {
    return this.getItem<AppUser>(userPk(userId), 'APP');
  }

  async deleteAppUser(userId: number): Promise<void> {
    await this.db.send(
      new DeleteCommand({ TableName: this.table, Key: { PK: userPk(userId), SK: 'APP' } }),
    );
  }

  async listAppUsers(): Promise<AppUser[]> {
    const input: ScanCommandInput = {
      TableName: this.table,
      FilterExpression: 'SK = :app AND begins_with(PK, :user)',
      ExpressionAttributeValues: { ':app': 'APP', ':user': 'USER#' },
    };
    const users: AppUser[] = [];
    let start: ScanCommandInput['ExclusiveStartKey'];
    do {
      const page = await this.db.send(new ScanCommand({ ...input, ExclusiveStartKey: start }));
      for (const item of page.Items ?? []) users.push(item as AppUser);
      start = page.LastEvaluatedKey;
    } while (start);
    return users.sort((a, b) => a.name.localeCompare(b.name));
  }

  // ---- Share links (#444) --------------------------------------------------

  async putShare(share: ShareRecord): Promise<void> {
    // DynamoDB removes the items a day after the link expired.
    const ttl = share.expiresAt + 24 * 60 * 60;
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: { PK: `SHARE#${share.tokenHash}`, SK: 'META', ...share, ttl },
      }),
    );
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: { PK: userPk(share.createdBy), SK: userShareSk(share), ...share, ttl },
      }),
    );
  }

  async getShareByTokenHash(tokenHash: string): Promise<ShareRecord | undefined> {
    const item = await this.getItem<ShareRecord & { ttl?: number }>(`SHARE#${tokenHash}`, 'META');
    return item && withoutTtl(item);
  }

  async getUserShare(userId: number, shareId: string): Promise<ShareRecord | undefined> {
    return (await this.listUserShares(userId)).find((s) => s.shareId === shareId);
  }

  async listUserShares(userId: number): Promise<ShareRecord[]> {
    const items = await this.queryPrefix(userPk(userId), 'SHARE#');
    return items
      .map((item) => withoutTtl(strip<ShareRecord & { ttl?: number }>(item)))
      .sort((a, b) => b.created - a.created);
  }

  async deleteShare(share: ShareRecord): Promise<void> {
    await this.db.send(
      new DeleteCommand({
        TableName: this.table,
        Key: { PK: `SHARE#${share.tokenHash}`, SK: 'META' },
      }),
    );
    await this.db.send(
      new DeleteCommand({
        TableName: this.table,
        Key: { PK: userPk(share.createdBy), SK: userShareSk(share) },
      }),
    );
  }

  async touchServiceGrant(id: string, at: number): Promise<'new' | 'known' | 'ended'> {
    try {
      const result = await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { PK: 'SERVICE', SK: `GRANT#${id}` },
          ConditionExpression: 'attribute_not_exists(#ended)',
          UpdateExpression:
            'SET #id = :id, #first = if_not_exists(#first, :at), #last = :at, #ttl = :ttl',
          ExpressionAttributeNames: {
            '#id': 'id',
            '#first': 'first',
            '#last': 'last',
            '#ended': 'ended',
            '#ttl': 'ttl',
          },
          ExpressionAttributeValues: { ':id': id, ':at': at, ':ttl': at + SERVICE_GRANT_KEEP_S },
          ReturnValues: 'ALL_OLD',
        }),
      );
      return result.Attributes ? 'known' : 'new';
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return 'ended';
      throw error;
    }
  }

  async listServiceGrants(): Promise<ServiceGrant[]> {
    const items = await this.queryPrefix('SERVICE', 'GRANT#');
    return items.map((item) => strip<ServiceGrant>(item));
  }

  async endServiceGrants(at: number): Promise<void> {
    for (const grant of await this.listServiceGrants()) {
      if (grant.ended !== undefined) continue;
      await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { PK: 'SERVICE', SK: `GRANT#${grant.id}` },
          UpdateExpression: 'SET #ended = :at, #ttl = :ttl',
          ExpressionAttributeNames: { '#ended': 'ended', '#ttl': 'ttl' },
          ExpressionAttributeValues: { ':at': at, ':ttl': at + SERVICE_GRANT_KEEP_S },
        }),
      );
    }
  }

  async countServiceCall(day: string): Promise<number> {
    const result = await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { PK: 'SERVICE', SK: `CALLS#${day}` },
        UpdateExpression: 'ADD #calls :one SET #ttl = :ttl',
        ExpressionAttributeNames: { '#calls': 'calls', '#ttl': 'ttl' },
        ExpressionAttributeValues: {
          ':one': 1,
          ':ttl': Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000) + 7 * 24 * 60 * 60,
        },
        ReturnValues: 'UPDATED_NEW',
      }),
    );
    return Number(result.Attributes?.calls);
  }

  async addAudit(entry: AuditEntry): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: {
          PK: 'AUDIT',
          SK: `${String(entry.at).padStart(10, '0')}#${randomUUID().slice(0, 8)}`,
          ...entry,
          ttl: entry.at + AUDIT_KEEP_S,
        },
      }),
    );
  }

  async listAudit(limit: number): Promise<AuditEntry[]> {
    const page = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': 'AUDIT' },
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
    return (page.Items ?? []).map((item) => {
      const { ttl: _ttl, ...entry } = strip<AuditEntry & { ttl?: number }>(item);
      void _ttl;
      return entry;
    });
  }

  // ---- Media ---------------------------------------------------------------

  async listMedia(camId: string): Promise<MediaRecord[]> {
    const items = await this.queryPrefix(camPk(camId), 'MEDIA#');
    return items.map((item) => strip<MediaRecord>(item));
  }

  async getMedia(camId: string, mediaId: number): Promise<MediaRecord | undefined> {
    return this.getItem<MediaRecord>(camPk(camId), mediaSk(mediaId));
  }

  async addMedia(camId: string, items: MediaRecord[]): Promise<void> {
    for (const item of items) {
      try {
        await this.db.send(
          new PutCommand({
            TableName: this.table,
            Item: { PK: camPk(camId), SK: mediaSk(item.mediaId), ...item },
            ConditionExpression: 'attribute_not_exists(PK)',
          }),
        );
      } catch (error) {
        if (!isConditionFailure(error)) throw error;
      }
    }
  }

  async markMediaDeleted(camId: string, mediaId: number): Promise<void> {
    await this.updateIfExists(camPk(camId), mediaSk(mediaId), 'deleted', true);
  }

  async markMediaOffCamera(camId: string, mediaId: number): Promise<void> {
    await this.updateIfExists(camPk(camId), mediaSk(mediaId), 'onCamera', false);
  }

  async markThumbPresent(camId: string, mediaId: number): Promise<void> {
    await this.updateIfExists(camPk(camId), mediaSk(mediaId), 'thumbPresent', true);
  }

  async setVideoState(camId: string, mediaId: number, state: VideoState): Promise<void> {
    await this.updateIfExists(camPk(camId), mediaSk(mediaId), 'videoState', state);
  }

  // ---- Commands ------------------------------------------------------------

  async addSample(owner: SampleOwner, sample: Sample): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: {
          PK: ownerPk(owner),
          SK: sampleSk(sample.at),
          ...sample,
          ttl: sample.at + HISTORY_KEEP_S,
        },
      }),
    );
  }

  async listSamples(owner: SampleOwner, since: number): Promise<Sample[]> {
    const input: QueryCommandInput = {
      TableName: this.table,
      KeyConditionExpression: 'PK = :pk AND SK BETWEEN :from AND :to',
      ExpressionAttributeValues: {
        ':pk': ownerPk(owner),
        ':from': sampleSk(since),
        ':to': 'BAT#~',
      },
    };
    const samples: Sample[] = [];
    let start: QueryCommandInput['ExclusiveStartKey'];
    do {
      const page = await this.db.send(new QueryCommand({ ...input, ExclusiveStartKey: start }));
      for (const item of page.Items ?? []) {
        const { ttl: _ttl, ...sample } = strip<Sample & { ttl?: number }>(item);
        void _ttl;
        samples.push(sample);
      }
      start = page.LastEvaluatedKey;
    } while (start);
    return samples;
  }

  async getFoundCamera(hubId: string, bleAddress: string): Promise<FoundCamera | undefined> {
    return this.getItem<FoundCamera>(hubPk(hubId), `BLE#${bleAddress}`);
  }

  async getNotifiedFaults(): Promise<string[]> {
    const item = await this.getItem<{ keys?: string[] }>('SYS#faults', 'NOTIFIED');
    return item?.keys ?? [];
  }

  async putNotifiedFaults(keys: string[], at: number): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: { PK: 'SYS#faults', SK: 'NOTIFIED', keys, at },
      }),
    );
  }

  async putFoundCamera(hubId: string, camera: FoundCamera): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: { PK: hubPk(hubId), SK: `BLE#${camera.bleAddress}`, ...camera },
      }),
    );
  }

  async listFoundCameras(hubId: string): Promise<FoundCamera[]> {
    const items = await this.queryPrefix(hubPk(hubId), 'BLE#');
    return items.map((item) => strip<FoundCamera>(item));
  }

  async addFirmwareChange(hubId: string, change: FirmwareChange): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: {
          PK: hubPk(hubId),
          SK: `FW#${String(change.at).padStart(10, '0')}`,
          ...change,
          ttl: change.at + HISTORY_KEEP_S,
        },
      }),
    );
  }

  async listFirmwareChanges(hubId: string, limit: number): Promise<FirmwareChange[]> {
    const page = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: { ':pk': hubPk(hubId), ':sk': 'FW#' },
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
    return (page.Items ?? []).map((item) => {
      const { ttl: _ttl, ...change } = strip<FirmwareChange & { ttl?: number }>(item);
      void _ttl;
      return change;
    });
  }

  async putCommand(camId: string, command: CommandRecord): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: { PK: camPk(camId), SK: cmdSk(command.id), ...command },
      }),
    );
  }

  async getCommand(camId: string, id: string): Promise<CommandRecord | undefined> {
    return this.getItem<CommandRecord>(camPk(camId), cmdSk(id));
  }

  async listCommands(camId: string): Promise<CommandRecord[]> {
    const items = await this.queryPrefix(camPk(camId), 'CMD#');
    return items.map((item) => strip<CommandRecord>(item)).sort((a, b) => a.created - b.created);
  }

  // ---- Helpers -------------------------------------------------------------

  private async getItem<T>(pk: string, sk: string): Promise<T | undefined> {
    const { Item } = await this.db.send(
      new GetCommand({ TableName: this.table, Key: { PK: pk, SK: sk } }),
    );
    return Item ? strip<T>(Item) : undefined;
  }

  /** Sets the defined `fields` and removes the attributes named in `remove`. */
  private async updateFields(
    pk: string,
    sk: string,
    fields: Record<string, unknown>,
    remove: readonly string[] = [],
  ) {
    const entries = Object.entries(fields).filter(
      ([key, value]) => value !== undefined && !remove.includes(key),
    );
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { PK: pk, SK: sk },
        ConditionExpression: 'attribute_exists(PK)',
        UpdateExpression:
          'SET ' +
          entries.map((_, i) => `#f${i} = :v${i}`).join(', ') +
          (remove.length > 0 ? ' REMOVE ' + remove.map((_, i) => `#r${i}`).join(', ') : ''),
        ExpressionAttributeNames: {
          ...Object.fromEntries(entries.map(([key], i) => [`#f${i}`, key])),
          ...Object.fromEntries(remove.map((key, i) => [`#r${i}`, key])),
        },
        ExpressionAttributeValues: Object.fromEntries(
          entries.map(([, value], i) => [`:v${i}`, value]),
        ),
      }),
    );
  }

  private async updateIfExists(pk: string, sk: string, field: string, value: unknown) {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { PK: pk, SK: sk },
          ConditionExpression: 'attribute_exists(PK)',
          UpdateExpression: 'SET #f = :v',
          ExpressionAttributeNames: { '#f': field },
          ExpressionAttributeValues: { ':v': value },
        }),
      );
    } catch (error) {
      if (!isConditionFailure(error)) throw error;
    }
  }

  private async queryPrefix(pk: string, prefix: string): Promise<Record<string, unknown>[]> {
    const input: QueryCommandInput = {
      TableName: this.table,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': pk, ':sk': prefix },
    };
    const items: Record<string, unknown>[] = [];
    let start: QueryCommandInput['ExclusiveStartKey'];
    do {
      const page = await this.db.send(new QueryCommand({ ...input, ExclusiveStartKey: start }));
      items.push(...(page.Items ?? []));
      start = page.LastEvaluatedKey;
    } while (start);
    return items;
  }
}
