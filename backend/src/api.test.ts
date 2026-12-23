import { describe, expect, it } from 'vitest';
import { handleRequest } from './api';
import type { ApiResponse } from './http';
import type { Camera, CameraCheckin, CheckinRequest, CheckinResponse } from './model';
import {
  appRequest,
  CAM_2,
  CAM_ID,
  HUB_ID,
  hubRequest,
  userToken,
  NOW,
  setup,
  USER_ID,
} from './test-utils';

const body = <T>(response: ApiResponse) => JSON.parse(response.body) as T;

const garden = {
  camId: CAM_ID,
  model: 'TC100',
  firmware: '2.3.0.3',
  batPercent: 78,
  sdFreeMB: 28412,
  readAt: NOW - 120,
  media: [
    { mediaId: 2035, dir: 100, num: 35, fileType: 2, mediaTime: NOW - 600 },
    { mediaId: 2036, dir: 100, num: 36, fileType: 0, mediaTime: NOW - 300 },
  ],
};

const meadow = {
  camId: CAM_2,
  batPercent: 40,
  media: [{ mediaId: 3007, dir: 100, num: 7, fileType: 0, mediaTime: NOW - 100 }],
};

const checkinBody: CheckinRequest = {
  hubFirmware: '0.5.0',
  hubBatPercent: 91,
  hubCharging: true,
  hubChargeRate: 72.5,
  hubBatTemperature: 4.5,
  cameras: [garden, meadow],
};

function camera(response: ApiResponse, camId: string): CameraCheckin | undefined {
  return body<CheckinResponse>(response).cameras.find((c) => c.camId === camId);
}

describe('routing', () => {
  it('answers the health check without auth', async () => {
    const { deps } = await setup();
    const res = await handleRequest({ method: 'GET', path: '/v1/health', headers: {} }, deps);
    expect(res.statusCode).toBe(200);
  });

  it('returns 404 for unknown paths and 405 for wrong methods', async () => {
    const { deps } = await setup();
    expect((await handleRequest(appRequest('GET', '/v2/x'), deps)).statusCode).toBe(404);
    expect((await handleRequest(appRequest('DELETE', '/v1/cameras'), deps)).statusCode).toBe(405);
  });
});

describe('hub check-in with several cameras', () => {
  it('drops recordings the hub reports as removed from the card', async () => {
    const { deps, hubKey, store } = await setup();
    await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    const res = await handleRequest(
      hubRequest('/v1/device/checkin', hubKey, {
        cameras: [{ camId: CAM_ID, media: [], removedMedia: [2035, 9999] }],
      }),
      deps,
    );
    expect(res.statusCode).toBe(200);
    // Lost by the camera itself: deleted in the gallery too (#461), and
    // the unknown id leaves no record.
    const kept = (await store.listMedia(CAM_ID)).filter((m) => !m.deleted);
    expect(kept.map((m) => m.mediaId)).toEqual([2036]);
    expect(await store.getMedia(CAM_ID, 9999)).toBeUndefined();
    // Removed ids are not taken back by a later report of other media.
    expect((await store.listMedia(CAM_2)).map((m) => m.mediaId)).toEqual([3007]);
  });

  it('rejects invalid removed media', async () => {
    const { deps, hubKey } = await setup();
    const res = await handleRequest(
      hubRequest('/v1/device/checkin', hubKey, {
        cameras: [{ camId: CAM_ID, removedMedia: ['x'] as unknown as number[] }],
      }),
      deps,
    );
    expect(res.statusCode).toBe(400);
  });

  it('rejects an invalid hub key', async () => {
    const { deps } = await setup();
    const res = await handleRequest(
      hubRequest('/v1/device/checkin', `garden-hub.${'x'.repeat(43)}`, checkinBody),
      deps,
    );
    expect(res.statusCode).toBe(401);
  });

  it('creates both cameras, stores telemetry and asks for thumbnails newest first', async () => {
    const { deps, hubKey, store } = await setup();
    const res = await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);

    expect(res.statusCode).toBe(200);
    const result = body<CheckinResponse>(res);
    // No schedule set in the app: the hub keeps its own.
    expect(result.config).toEqual({});
    expect(result.cameras.map((c) => c.camId).sort()).toEqual([CAM_2, CAM_ID].sort());
    // New cameras: the hub should send the full media list next time.
    expect(camera(res, CAM_ID)).toMatchObject({ accepted: true, resync: true });

    expect(camera(res, CAM_2)?.thumbUploads.map((t) => t.mediaId)).toEqual([3007]);
    expect(camera(res, CAM_ID)?.thumbUploads.map((t) => t.mediaId)).toEqual([2036, 2035]);
    expect(camera(res, CAM_2)?.thumbUploads[0]?.url).toContain(`/put/${CAM_2}/`);

    expect(await store.getCamera(CAM_ID)).toMatchObject({
      hubId: 'garden-hub',
      batPercent: 78,
      model: 'TC100',
      lastSeen: NOW - 120,
    });
    expect((await store.getCamera(CAM_2))?.lastSeen).toBe(NOW);
    expect(await store.getHub('garden-hub')).toMatchObject({
      firmware: '0.5.0',
      batPercent: 91,
      lastSeen: NOW,
    });
  });

  it('caps thumbnail uploads over all cameras', async () => {
    const { deps, hubKey } = await setup();
    deps.config = { maxThumbUploadsPerCheckin: 2 };
    const res = await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    const all = body<CheckinResponse>(res).cameras.flatMap((c) =>
      c.thumbUploads.map((t) => `${c.camId}:${t.mediaId}`),
    );
    // The two newest recordings, whichever camera they belong to.
    expect(all.sort()).toEqual([`${CAM_2}:3007`, `${CAM_ID}:2036`].sort());
  });

  it('gives the hub no more thumbnail uploads than it asks for', async () => {
    const uploads = async (maxThumbUploads: unknown, backendLimit?: number) => {
      const { deps, hubKey } = await setup();
      if (backendLimit !== undefined) deps.config = { maxThumbUploadsPerCheckin: backendLimit };
      const res = await handleRequest(
        hubRequest('/v1/device/checkin', hubKey, { ...checkinBody, maxThumbUploads }),
        deps,
      );
      return body<CheckinResponse>(res).cameras.flatMap((c) =>
        c.thumbUploads.map((t) => `${c.camId}:${t.mediaId}`),
      );
    };
    // The newest recording only.
    expect(await uploads(1)).toEqual([`${CAM_2}:3007`]);
    expect(await uploads(0)).toEqual([]);
    // The backend's limit still applies.
    expect(await uploads(100, 2)).toHaveLength(2);
    // Values that are no count leave the backend's limit in place.
    for (const invalid of [-1, 1.5, '1', null]) {
      expect(await uploads(invalid)).toHaveLength(3);
    }
  });

  it('accepts deltas: known media keep their state, no resync for known cameras', async () => {
    const { deps, hubKey, storage } = await setup();
    await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    storage.uploaded.add(`${CAM_ID}/2036`);
    await handleRequest(
      hubRequest('/v1/device/ack', hubKey, {
        cameras: [{ camId: CAM_ID, uploadedThumbs: [{ mediaId: 2036 }] }],
      }),
      deps,
    );

    // Second check-in reports only the new recording of the first camera.
    const res = await handleRequest(
      hubRequest('/v1/device/checkin', hubKey, {
        cameras: [
          {
            camId: CAM_ID,
            media: [{ mediaId: 2037, dir: 100, num: 37, fileType: 0, mediaTime: NOW - 10 }],
          },
        ],
      }),
      deps,
    );
    expect(camera(res, CAM_ID)).toMatchObject({ accepted: true, resync: false });
    // 37 is new, 35 is still missing, 36 is done.
    expect(camera(res, CAM_ID)?.thumbUploads.map((t) => t.mediaId)).toEqual([2037, 2035]);
    // The second camera was not read, but its missing thumbnail is still asked for.
    expect(camera(res, CAM_2)?.thumbUploads.map((t) => t.mediaId)).toEqual([3007]);
  });

  it('keeps a new recording that reuses a dir/num after a card clear', async () => {
    const { deps, hubKey, storage, store } = await setup();
    await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    storage.uploaded.add(`${CAM_ID}/2036`);
    await handleRequest(
      hubRequest('/v1/device/ack', hubKey, {
        cameras: [{ camId: CAM_ID, uploadedThumbs: [{ mediaId: 2036 }] }],
      }),
      deps,
    );

    // The card was cleared: 100_36 comes back with a new mediaId.
    const res = await handleRequest(
      hubRequest('/v1/device/checkin', hubKey, {
        cameras: [
          {
            camId: CAM_ID,
            media: [{ mediaId: 4036, dir: 100, num: 36, fileType: 0, mediaTime: NOW - 5 }],
          },
        ],
      }),
      deps,
    );
    // Its thumbnail is asked for under its own id; the old one stays done.
    expect(camera(res, CAM_ID)?.thumbUploads.map((t) => t.mediaId)).toEqual([4036, 2035]);
    expect(camera(res, CAM_ID)?.thumbUploads[0]?.url).toContain(`/put/${CAM_ID}/4036.jpg`);
    expect(await store.getMedia(CAM_ID, 2036)).toMatchObject({ num: 36, thumbPresent: true });
    expect(await store.getMedia(CAM_ID, 4036)).toMatchObject({ num: 36, thumbPresent: false });
  });

  it('keeps a camera with the hub that reported it first', async () => {
    const { deps, hubKey, otherHubKey, store } = await setup();
    await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);

    const res = await handleRequest(
      hubRequest('/v1/device/checkin', otherHubKey, {
        cameras: [{ camId: CAM_ID, batPercent: 1, media: [] }],
      }),
      deps,
    );
    expect(camera(res, CAM_ID)).toMatchObject({ accepted: false, thumbUploads: [] });
    expect(await store.getCamera(CAM_ID)).toMatchObject({ hubId: 'garden-hub', batPercent: 78 });

    // Its acknowledgements for that camera are ignored as well.
    const ack = await handleRequest(
      hubRequest('/v1/device/ack', otherHubKey, {
        cameras: [{ camId: CAM_ID, uploadedThumbs: [{ mediaId: 2036 }] }],
      }),
      deps,
    );
    expect(body(ack)).toEqual({ thumbsConfirmed: 0, commandsUpdated: 0 });
  });

  it('rejects invalid requests before storing anything', async () => {
    const { deps, hubKey, store } = await setup();
    const bad = (cameras: unknown) =>
      handleRequest(hubRequest('/v1/device/checkin', hubKey, { cameras }), deps);

    expect((await bad([{ camId: '../x' }])).statusCode).toBe(400);
    expect((await bad([{ camId: 'A' }, { camId: 'A' }])).statusCode).toBe(400);
    expect((await bad([garden, { camId: CAM_2, media: [{ dir: 'x' }] }])).statusCode).toBe(400);
    // A media entry needs a valid mediaId.
    const noId = { dir: 100, num: 1, fileType: 0, mediaTime: NOW };
    expect((await bad([{ camId: CAM_2, media: [noId] }])).statusCode).toBe(400);
    expect((await bad([{ camId: CAM_2, media: [{ ...noId, mediaId: 0 }] }])).statusCode).toBe(400);
    expect((await bad('nope')).statusCode).toBe(400);
    expect(await store.getCamera(CAM_ID)).toBeUndefined();

    const badJson = await handleRequest(
      {
        method: 'POST',
        path: '/v1/device/checkin',
        headers: { authorization: `Bearer ${hubKey}` },
        body: '{',
      },
      deps,
    );
    expect(badJson.statusCode).toBe(400);
  });

  it('ignores implausible readAt values', async () => {
    const { deps, hubKey, store } = await setup();
    await handleRequest(
      hubRequest('/v1/device/checkin', hubKey, {
        cameras: [{ camId: CAM_ID, readAt: NOW + 3600 }],
      }),
      deps,
    );
    expect((await store.getCamera(CAM_ID))?.lastSeen).toBe(NOW);
  });
});

describe("the camera's SD card", () => {
  const read = async (deps: Awaited<ReturnType<typeof setup>>['deps']) =>
    body<Camera[]>(await handleRequest(appRequest('GET', '/v1/cameras'), deps)).find(
      (c) => c.camId === CAM_ID,
    );

  it('is unknown until the hub reports it', async () => {
    const { deps, hubKey } = await setup();
    await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    const cam = await read(deps);
    expect(cam?.sdCard).toBe('unknown');
    expect(cam?.sdError).toBeUndefined();
  });

  it('shows a missing card with the camera message until the card is back', async () => {
    const { deps, hubKey } = await setup();
    const report = (fields: Record<string, unknown>) =>
      handleRequest(
        hubRequest('/v1/device/checkin', hubKey, { cameras: [{ camId: CAM_ID, ...fields }] }),
        deps,
      );

    await report({
      sdCard: 'missing',
      sdError: 'Memory card not exist',
      sdFreeMB: 0,
      sdTotalMB: 0,
    });
    expect(await read(deps)).toMatchObject({
      sdCard: 'missing',
      sdError: 'Memory card not exist',
      sdFreeMB: 0,
      sdTotalMB: 0,
    });

    // A check-in without the state (an older read) keeps it.
    await report({ batPercent: 50 });
    expect((await read(deps))?.sdCard).toBe('missing');

    await report({ sdCard: 'ok', sdError: 'stale', sdFreeMB: 30000, sdTotalMB: 30436 });
    const cam = await read(deps);
    expect(cam).toMatchObject({ sdCard: 'ok', sdFreeMB: 30000, sdTotalMB: 30436 });
    expect(cam?.sdError).toBeUndefined();
  });

  it('ignores unknown states', async () => {
    const { deps, hubKey, store } = await setup();
    await handleRequest(
      hubRequest('/v1/device/checkin', hubKey, {
        cameras: [{ camId: CAM_ID, sdCard: 'broken', sdError: 'x' }],
      }),
      deps,
    );
    const record = await store.getCamera(CAM_ID);
    expect(record?.sdCard).toBeUndefined();
    expect(record?.sdError).toBeUndefined();
  });
});

describe("the camera's state", () => {
  it('is stored from the check-in and shown in the app API', async () => {
    const { deps, hubKey } = await setup();
    const report = (fields: Record<string, unknown>) =>
      handleRequest(
        hubRequest('/v1/device/checkin', hubKey, { cameras: [{ camId: CAM_ID, ...fields }] }),
        deps,
      );
    const read = async () =>
      body<Camera[]>(await handleRequest(appRequest('GET', '/v1/cameras'), deps)).find(
        (c) => c.camId === CAM_ID,
      );

    await report({
      temperature: -3,
      isCharging: false,
      isSolarCharging: true,
      batType: 2,
      bleVersion: '3.9.4',
      cameraName: '0000',
    });
    expect(await read()).toMatchObject({
      temperature: -3,
      isCharging: false,
      isSolarCharging: true,
      batType: 2,
      bleVersion: '3.9.4',
      cameraName: '0000',
    });

    // Wrong types are ignored and keep the values known.
    await report({ temperature: '20', isCharging: 1, bleVersion: 'x'.repeat(65) });
    expect(await read()).toMatchObject({ temperature: -3, isCharging: false, bleVersion: '3.9.4' });
  });
});

describe('app API', () => {
  it('requires a valid app token', async () => {
    const { deps } = await setup();
    const noAuth = await handleRequest({ method: 'GET', path: '/v1/cameras', headers: {} }, deps);
    expect(noAuth.statusCode).toBe(401);
    const forged = await handleRequest(
      appRequest('GET', '/v1/cameras', undefined, `${USER_ID}.${'x'.repeat(43)}`),
      deps,
    );
    expect(forged.statusCode).toBe(401);
  });

  it('lists all cameras of the linked hubs with hub details', async () => {
    const { deps, hubKey } = await setup();
    await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);

    const mine = body<Array<Record<string, unknown>>>(
      await handleRequest(appRequest('GET', '/v1/cameras'), deps),
    );
    expect(mine.map((c) => c.camId)).toEqual([CAM_2, CAM_ID]); // most recently read first
    expect(mine[0]).toMatchObject({
      hubId: 'garden-hub',
      hubName: 'Garden hub',
      hubBatPercent: 91,
      hubCharging: true,
      hubChargeRate: 72.5,
      hubBatTemperature: 4.5,
      batPercent: 40,
    });

    const other = await handleRequest(
      appRequest('GET', '/v1/cameras', undefined, userToken(USER_ID + 1)),
      deps,
    );
    expect(body(other)).toEqual([]);
  });

  it('shows thumbnails only after S3 confirms the upload', async () => {
    const { deps, hubKey, storage } = await setup();
    await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    storage.uploaded.add(`${CAM_ID}/2036`); // 2035 "failed" to upload
    const ack = await handleRequest(
      hubRequest('/v1/device/ack', hubKey, {
        cameras: [
          {
            camId: CAM_ID,
            uploadedThumbs: [{ mediaId: 2036 }, { mediaId: 2035 }],
          },
        ],
      }),
      deps,
    );
    expect(body(ack)).toEqual({ thumbsConfirmed: 1, commandsUpdated: 0 });

    const media = await handleRequest(appRequest('GET', `/v1/cameras/${CAM_ID}/media`), deps);
    expect(body<Array<{ mediaId: number; num: number; thumbUrl: string }>>(media)).toEqual([
      expect.objectContaining({
        mediaId: 2036,
        num: 36,
        thumbUrl: expect.stringContaining(`/get/${CAM_ID}/2036.jpg`),
      }),
    ]);
  });

  it("hides other users' cameras behind 404", async () => {
    const { deps, hubKey } = await setup();
    await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    const res = await handleRequest(
      appRequest('GET', `/v1/cameras/${CAM_ID}/media`, undefined, userToken(USER_ID + 1)),
      deps,
    );
    expect(res.statusCode).toBe(404);
  });

  it('gives every user linked to the hub access', async () => {
    const { deps, hubKey, store } = await setup();
    await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    await store.linkUser(USER_ID + 1, 'garden-hub');
    const res = await handleRequest(
      appRequest('GET', `/v1/cameras/${CAM_2}/media`, undefined, userToken(USER_ID + 1)),
      deps,
    );
    expect(res.statusCode).toBe(200);
  });
});

describe('video requests (app → hub → app)', () => {
  async function withMedia() {
    const ctx = await setup();
    await handleRequest(hubRequest('/v1/device/checkin', ctx.hubKey, checkinBody), ctx.deps);
    return ctx;
  }

  it('validates the command', async () => {
    const { deps } = await withMedia();
    const path = `/v1/cameras/${CAM_ID}/commands`;
    const bad = (b: unknown) => handleRequest(appRequest('POST', path, b), deps);
    expect((await bad({ type: 'format' })).statusCode).toBe(400);
    expect((await bad({ type: 'requestVideo', dir: 100, num: 35 })).statusCode).toBe(400);
    expect((await bad({ type: 'requestVideo', mediaId: 0 })).statusCode).toBe(400);
    expect((await bad({ type: 'requestVideo', mediaId: 9999 })).statusCode).toBe(404);
    expect((await bad({ type: 'requestVideo', mediaId: 2036 })).statusCode).toBe(409);
  });

  it('delivers the command for the right camera until it is acknowledged', async () => {
    const { deps, hubKey, store, storage } = await withMedia();
    const path = `/v1/cameras/${CAM_ID}/commands`;
    const request = { type: 'requestVideo', mediaId: 2035 };

    const created = await handleRequest(appRequest('POST', path, request), deps);
    expect(created.statusCode).toBe(201);
    expect(body(created)).toEqual({ id: 'cmd-1', type: 'requestVideo', state: 'queued' });
    expect(body(await handleRequest(appRequest('POST', path, request), deps))).toMatchObject({
      id: 'cmd-1',
    });

    // Delivered even when the hub reports no camera, re-sent until acknowledged.
    for (const cameras of [[], [meadow]]) {
      const res = await handleRequest(hubRequest('/v1/device/checkin', hubKey, { cameras }), deps);
      expect(camera(res, CAM_ID)?.commands).toEqual([
        {
          id: 'cmd-1',
          type: 'requestVideo',
          mediaId: 2035,
          uploadUrl: `https://media.test/put/${CAM_ID}/2035.mp4`,
        },
      ]);
      expect(camera(res, CAM_2)?.commands ?? []).toEqual([]);
    }
    expect((await store.getMedia(CAM_ID, 2035))?.videoState).toBe('downloading');

    storage.uploadedVideos.add(`${CAM_ID}/2035`);
    await handleRequest(
      hubRequest('/v1/device/ack', hubKey, {
        cameras: [{ camId: CAM_ID, commands: [{ id: 'cmd-1', state: 'done' }] }],
      }),
      deps,
    );
    expect((await store.getCommand(CAM_ID, 'cmd-1'))?.state).toBe('done');
    expect((await store.getMedia(CAM_ID, 2035))?.videoState).toBe('available');

    const after = await handleRequest(
      hubRequest('/v1/device/checkin', hubKey, { cameras: [] }),
      deps,
    );
    expect(camera(after, CAM_ID)?.commands ?? []).toEqual([]);

    // The app gets a link to play it (listed once its thumbnail is there).
    await store.markThumbPresent(CAM_ID, 2035);
    await store.markThumbPresent(CAM_ID, 2036);
    const media = await handleRequest(appRequest('GET', `/v1/cameras/${CAM_ID}/media`), deps);
    const items = body(media) as Array<{ mediaId: number; videoUrl?: string }>;
    expect(items.find((m) => m.mediaId === 2035)?.videoUrl).toBe(
      `https://media.test/get/${CAM_ID}/2035.mp4`,
    );
    expect(items.find((m) => m.mediaId === 2036)?.videoUrl).toBeUndefined();
  });

  it('does not trust a "done" for a video that never reached S3', async () => {
    const { deps, hubKey, store } = await withMedia();
    await handleRequest(
      appRequest('POST', `/v1/cameras/${CAM_ID}/commands`, {
        type: 'requestVideo',
        mediaId: 2035,
      }),
      deps,
    );
    await handleRequest(
      hubRequest('/v1/device/ack', hubKey, {
        cameras: [{ camId: CAM_ID, commands: [{ id: 'cmd-1', state: 'done' }] }],
      }),
      deps,
    );
    expect(await store.getCommand(CAM_ID, 'cmd-1')).toMatchObject({
      state: 'failed',
      error: 'the video did not arrive',
    });
    expect((await store.getMedia(CAM_ID, 2035))?.videoState).toBe('failed');
  });

  it('marks the video as failed when the hub reports an error', async () => {
    const { deps, hubKey, store } = await withMedia();
    await handleRequest(
      appRequest('POST', `/v1/cameras/${CAM_ID}/commands`, {
        type: 'requestVideo',
        mediaId: 2035,
      }),
      deps,
    );
    await handleRequest(
      hubRequest('/v1/device/ack', hubKey, {
        cameras: [
          { camId: CAM_ID, commands: [{ id: 'cmd-1', state: 'failed', error: 'camera offline' }] },
        ],
      }),
      deps,
    );
    expect(await store.getCommand(CAM_ID, 'cmd-1')).toMatchObject({
      state: 'failed',
      error: 'camera offline',
    });
    expect((await store.getMedia(CAM_ID, 2035))?.videoState).toBe('failed');
  });
});

describe('wake-up schedule (app → hub, hub → app)', () => {
  const schedulePath = `/v1/hubs/${HUB_ID}/schedule`;
  const report = {
    cameraPlan: '*=120',
    cameraPlanOrigin: 'built-in',
    checkinIntervalS: 1800,
    checkinOrigin: 'local',
    nextCameraReadAt: NOW + 3600,
    nextCheckinAt: NOW + 1800,
    sleeps: true,
  };

  it('stores the schedule the hub reports and shows it with the cameras', async () => {
    const { deps, hubKey } = await setup();
    await handleRequest(
      hubRequest('/v1/device/checkin', hubKey, { ...checkinBody, schedule: report }),
      deps,
    );
    const cameras = body<Camera[]>(await handleRequest(appRequest('GET', '/v1/cameras'), deps));
    expect(cameras[0]).toMatchObject({
      hubLastSeen: NOW,
      hubSchedule: report,
      hubScheduleConfig: {},
      readRequested: false,
    });
  });

  it('drops implausible parts of the report', async () => {
    const { deps, hubKey, store } = await setup();
    await handleRequest(
      hubRequest('/v1/device/checkin', hubKey, {
        cameras: [],
        schedule: {
          ...report,
          cameraPlanOrigin: 'elsewhere',
          checkinIntervalS: -5,
          nextCameraReadAt: NOW + 30 * 86_400,
          nextCheckinAt: 'soon',
        },
      }),
      deps,
    );
    expect((await store.getHub(HUB_ID))?.schedule).toEqual({
      cameraPlan: '*=120',
      cameraPlanOrigin: 'built-in',
      checkinIntervalS: 0,
      checkinOrigin: 'local',
      nextCameraReadAt: undefined,
      nextCheckinAt: undefined,
      sleeps: true,
    });
  });

  it('keeps a known reason for a stretched schedule and drops others', async () => {
    const { deps, hubKey, store } = await setup();
    const checkin = (stretch: unknown) =>
      handleRequest(
        hubRequest('/v1/device/checkin', hubKey, {
          cameras: [],
          schedule: { ...report, stretch },
        }),
        deps,
      );
    await checkin('hubBatteryLow');
    expect((await store.getHub(HUB_ID))?.schedule?.stretch).toBe('hubBatteryLow');
    await checkin('solarFlare');
    expect((await store.getHub(HUB_ID))?.schedule?.stretch).toBeUndefined();
  });

  it('sends a schedule set in the app with every check-in', async () => {
    const { deps, hubKey } = await setup();
    const set = await handleRequest(
      appRequest('PUT', schedulePath, {
        cameraPlan: ' 17:00-22:00=30 , *=120',
        checkinIntervalS: 900,
      }),
      deps,
    );
    expect(set.statusCode).toBe(200);
    expect(body(set)).toEqual({ cameraPlan: '17:00-22:00=30,*=120', checkinIntervalS: 900 });

    const res = await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    expect(body<CheckinResponse>(res).config).toEqual({
      cameraPlan: '17:00-22:00=30,*=120',
      checkinIntervalS: 900,
    });

    // Null hands a setting back to the hub.
    await handleRequest(
      appRequest('PUT', schedulePath, { cameraPlan: null, checkinIntervalS: 900 }),
      deps,
    );
    const after = await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    expect(body<CheckinResponse>(after).config).toEqual({ checkinIntervalS: 900 });
  });

  it('keeps quiet hours, location, sun times and energy factor from the report (#474)', async () => {
    const { deps, hubKey, store } = await setup();
    const checkin = (extra: Record<string, unknown>) =>
      handleRequest(
        hubRequest('/v1/device/checkin', hubKey, {
          cameras: [],
          schedule: { ...report, ...extra },
        }),
        deps,
      );
    await checkin({
      quiet: '23:00-06:00',
      quietOrigin: 'built-in',
      utcOffsetMin: 60,
      location: '52.5,13.4',
      locationOrigin: 'gnss',
      sunriseMin: 488,
      sunsetMin: 954,
      energyPermille: 750,
      energyMorning: 82,
    });
    expect((await store.getHub(HUB_ID))?.schedule).toEqual({
      ...report,
      stretch: undefined,
      quiet: '23:00-06:00',
      quietOrigin: 'built-in',
      utcOffsetMin: 60,
      location: '52.5,13.4',
      locationOrigin: 'gnss',
      sunriseMin: 488,
      sunsetMin: 954,
      energyPermille: 750,
      energyMorning: 82,
    });

    await checkin({
      quiet: '23:00',
      utcOffsetMin: 2000,
      locationMissing: true,
      sunriseMin: 488,
      energyPermille: 2000,
      energyMorning: 50,
    });
    const schedule = (await store.getHub(HUB_ID))?.schedule;
    expect(schedule?.quiet).toBeUndefined();
    expect(schedule?.utcOffsetMin).toBeUndefined();
    expect(schedule?.locationMissing).toBe(true);
    expect(schedule?.sunriseMin).toBeUndefined();
    expect(schedule?.energyPermille).toBeUndefined();
  });

  it('sends quiet hours and location set in the app to the hub (#436)', async () => {
    const { deps, hubKey } = await setup();
    const set = await handleRequest(
      appRequest('PUT', schedulePath, {
        cameraPlan: 'sunrise-60..sunrise+90=30, sunset-90..sunset+60=30,*=120',
        quiet: '22:30-05:30',
        location: '52.52, 13.405',
      }),
      deps,
    );
    expect(set.statusCode).toBe(200);
    const config = {
      cameraPlan: 'sunrise-60..sunrise+90=30,sunset-90..sunset+60=30,*=120',
      quiet: '22:30-05:30',
      location: '52.5,13.4',
    };
    expect(body(set)).toEqual(config);
    const res = await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    expect(body<CheckinResponse>(res).config).toEqual(config);

    // "off" is a setting of its own; null hands it back to the hub.
    await handleRequest(appRequest('PUT', schedulePath, { quiet: 'off', location: null }), deps);
    const after = await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    expect(body<CheckinResponse>(after).config).toEqual({ quiet: 'off' });
  });

  it('validates the schedule and the hub', async () => {
    const { deps } = await setup();
    const put = (path: string, b: unknown, token?: string) =>
      handleRequest(appRequest('PUT', path, b, token), deps);
    expect((await put(schedulePath, { cameraPlan: 'hourly' })).statusCode).toBe(400);
    expect((await put(schedulePath, { cameraPlan: '*=2000' })).statusCode).toBe(400);
    expect((await put(schedulePath, { cameraPlan: 42 })).statusCode).toBe(400);
    expect((await put(schedulePath, { checkinIntervalS: 60 })).statusCode).toBe(400);
    expect((await put(schedulePath, { checkinIntervalS: 900.5 })).statusCode).toBe(400);
    expect((await put('/v1/hubs/other-hub/schedule', {})).statusCode).toBe(404);
    expect((await put('/v1/hubs/nope/schedule', {})).statusCode).toBe(404);
    expect((await put(schedulePath, {}, userToken(USER_ID + 1))).statusCode).toBe(404);
    expect((await put(schedulePath, { cameraPlan: 'off' })).statusCode).toBe(200);
    expect((await put(schedulePath, { quiet: '23:00' })).statusCode).toBe(400);
    expect((await put(schedulePath, { quiet: 2300 })).statusCode).toBe(400);
    expect((await put(schedulePath, { location: '95,10' })).statusCode).toBe(400);
    expect((await put(schedulePath, { location: 'Berlin' })).statusCode).toBe(400);
    expect((await put(schedulePath, { cameraPlan: 'sunrise..sunrise=30' })).statusCode).toBe(400);
  });
});

describe('camera reads on request (app → hub → app)', () => {
  it('delivers a read request until the hub acknowledges it after the read', async () => {
    const { deps, hubKey, store } = await setup();
    await handleRequest(hubRequest('/v1/device/checkin', hubKey, checkinBody), deps);
    const path = `/v1/cameras/${CAM_ID}/commands`;

    const created = await handleRequest(appRequest('POST', path, { type: 'readCamera' }), deps);
    expect(created.statusCode).toBe(201);
    expect(body(created)).toEqual({ id: 'cmd-1', type: 'readCamera', state: 'queued' });
    // One open request per camera.
    const again = await handleRequest(appRequest('POST', path, { type: 'readCamera' }), deps);
    expect(again.statusCode).toBe(200);
    expect(body(again)).toMatchObject({ id: 'cmd-1' });

    let cameras = body<Camera[]>(await handleRequest(appRequest('GET', '/v1/cameras'), deps));
    expect(cameras.find((c) => c.camId === CAM_ID)?.readRequested).toBe(true);
    expect(cameras.find((c) => c.camId === CAM_2)?.readRequested).toBe(false);

    for (let i = 0; i < 2; i++) {
      const res = await handleRequest(
        hubRequest('/v1/device/checkin', hubKey, { cameras: [] }),
        deps,
      );
      expect(camera(res, CAM_ID)?.commands).toEqual([{ id: 'cmd-1', type: 'readCamera' }]);
    }

    await handleRequest(
      hubRequest('/v1/device/ack', hubKey, {
        cameras: [{ camId: CAM_ID, commands: [{ id: 'cmd-1', state: 'done' }] }],
      }),
      deps,
    );
    expect((await store.getCommand(CAM_ID, 'cmd-1'))?.state).toBe('done');
    cameras = body<Camera[]>(await handleRequest(appRequest('GET', '/v1/cameras'), deps));
    expect(cameras.find((c) => c.camId === CAM_ID)?.readRequested).toBe(false);

    // A new request after the last one was done.
    const next = await handleRequest(appRequest('POST', path, { type: 'readCamera' }), deps);
    expect(next.statusCode).toBe(201);
  });
});
