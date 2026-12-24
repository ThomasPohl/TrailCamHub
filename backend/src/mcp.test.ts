import { describe, expect, it } from 'vitest';
import { createAppUser, revokeAppUser } from './admin';
import { handleRequest } from './api';
import type { ConnectorToken } from './auth/connector';
import type { ApiResponse } from './http';
import { MAX_CALLS_PER_DAY, SERVICE_USER_ID } from './mcp';
import { CAM_ID, HUB_ID, NOW, setup } from './test-utils';

const HOST = 'api.test';
const body = <T>(response: ApiResponse) => JSON.parse(response.body) as T;
interface Rpc {
  result?: {
    protocolVersion?: string;
    tools?: Array<{ name: string; annotations: { readOnlyHint: boolean } }>;
    structuredContent?: Record<string, unknown>;
    content?: Array<{ text: string }>;
    isError?: boolean;
  };
  error?: { code: number };
}

async function world() {
  const w = await setup();
  const admin = await createAppUser(
    { admin: 'createAppUser', name: 'Thomas', role: 'admin', email: 'thomas@example.org' },
    w.deps,
  );
  if (!admin.ok) throw new Error('setup failed');
  w.deps.adminSignIn = {
    config: { domain: 'login.test', clientId: 'gallery' },
    verify: async (token) => (token === 'ADMIN' ? String(admin.userId) : undefined),
    deleteLogin: async () => undefined,
  };
  const tokens = new Map<string, ConnectorToken>([
    [
      'GOOD',
      {
        username: String(admin.userId),
        audience: `https://${HOST}/mcp`,
        scopes: [`https://${HOST}/mcp/read`],
        grantId: 'grant-1',
      },
    ],
  ]);
  w.deps.connector = {
    domain: 'login.test',
    verify: async (token) => tokens.get(token),
    clientId: async () => 'claude-client',
  };
  const send = (
    method: string,
    path: string,
    authorization?: string,
    data?: unknown,
    headers: Record<string, string> = {},
  ) =>
    handleRequest(
      {
        method,
        path,
        host: HOST,
        headers: { authorization, ...headers },
        body: data === undefined ? undefined : JSON.stringify(data),
      },
      w.deps,
    );
  const asAdmin = (method: string, path: string, data?: unknown) =>
    send(method, path, 'Cognito ADMIN', data);
  const rpc = (method: string, params?: unknown, token = 'GOOD') =>
    send('POST', '/mcp', `Bearer ${token}`, { jsonrpc: '2.0', id: 1, method, params });
  const tool = async (name: string, args?: unknown) =>
    body<Rpc>(await rpc('tools/call', { name, arguments: args })).result;
  const enable = (hubIds = [HUB_ID]) => asAdmin('POST', '/v1/admin/service', { hubIds });
  const actions = async () => (await w.store.listAudit(50)).map((e) => e.action);
  return { ...w, admin, tokens, send, asAdmin, rpc, tool, enable, actions };
}

/** A hub with everything that must not get out. */
async function fillHub(w: Awaited<ReturnType<typeof world>>) {
  await w.store.updateHub(
    HUB_ID,
    {
      firmware: 'v0.1.20',
      batPercent: 80,
      schedule: {
        cameraPlan: 'sunrise-60-sunrise+60=30,*=120',
        cameraPlanOrigin: 'remote',
        checkinIntervalS: 1800,
        checkinOrigin: 'local',
        nextCameraReadAt: NOW + 777,
        nextCheckinAt: NOW + 600,
        sleeps: true,
        utcOffsetMin: 60,
        location: '52.5123,13.4123',
        locationOrigin: 'gnss',
        sunriseMin: 497,
        sunsetMin: 957,
      },
    },
    NOW - 60,
  );
  await w.store.setHubScheduleConfig(HUB_ID, { location: '52.5123,13.4123' });
  await w.store.claimCamera(CAM_ID, HUB_ID);
  await w.store.updateCamera(CAM_ID, { batPercent: 20, bleAddress: 'AA:BB:CC:DD:EE:FF' }, NOW - 90);
}

describe('read-only access for Claude (#552)', () => {
  it('does not exist until an admin switches it on, nor without a user pool', async () => {
    const w = await world();
    const paths: Array<[string, string]> = [
      ['POST', '/mcp'],
      ['GET', '/.well-known/oauth-protected-resource'],
      ['GET', '/.well-known/oauth-protected-resource/mcp'],
      ['GET', '/.well-known/oauth-authorization-server'],
    ];
    const statuses = () =>
      Promise.all(paths.map(async ([m, p]) => (await w.send(m, p, 'Bearer GOOD', {})).statusCode));
    expect(await statuses()).toEqual([404, 404, 404, 404]);
    expect((await w.enable()).statusCode).toBe(200);
    expect(await statuses()).toEqual([202, 200, 200, 200]);
    delete w.deps.connector;
    expect(await statuses()).toEqual([404, 404, 404, 404]);
    expect(body(await w.asAdmin('GET', '/v1/admin/service'))).toEqual({ available: false });
    expect((await w.enable()).statusCode).toBe(404);
  });

  it('tells Claude where to sign in', async () => {
    const w = await world();
    await w.enable();
    const refused = await w.send('POST', '/mcp', undefined, {});
    expect(refused.statusCode).toBe(401);
    expect(refused.headers['www-authenticate']).toContain(
      'resource_metadata="https://api.test/.well-known/oauth-protected-resource/mcp"',
    );
    expect(body(await w.send('GET', '/.well-known/oauth-protected-resource/mcp'))).toMatchObject({
      resource: 'https://api.test/mcp',
      authorization_servers: ['https://api.test'],
    });
    expect(body(await w.send('GET', '/.well-known/oauth-authorization-server'))).toMatchObject({
      issuer: 'https://api.test',
      authorization_endpoint: 'https://login.test/oauth2/authorize',
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
  });

  it('refuses tokens for another API, without the scope, or of someone who is no admin', async () => {
    const w = await world();
    await w.enable();
    const good = w.tokens.get('GOOD') as ConnectorToken;
    w.tokens.set('OTHER_API', { ...good, audience: 'https://other.test/mcp' });
    w.tokens.set('NO_SCOPE', { ...good, scopes: ['openid'] });
    w.tokens.set('SERVICE', { ...good, username: String(SERVICE_USER_ID) });
    w.tokens.set('ODD_NAME', { ...good, username: 'thomas' });
    const status = async (token: string) => (await w.rpc('tools/list', {}, token)).statusCode;
    expect(await status('FORGED')).toBe(401);
    expect(await status('OTHER_API')).toBe(401);
    expect(await status('NO_SCOPE')).toBe(403);
    expect(await status('SERVICE')).toBe(401);
    expect(await status('ODD_NAME')).toBe(401);
    expect(await status('GOOD')).toBe(200);
    await revokeAppUser({ admin: 'revokeAppUser', userId: w.admin.userId }, w.deps);
    expect(await status('GOOD')).toBe(401);
  });

  it('gives a connector token no way into the rest of the API', async () => {
    const w = await world();
    await w.enable();
    for (const scheme of ['Bearer', 'Cognito', 'Admin']) {
      for (const path of ['/v1/admin/hubs', '/v1/admin/service', '/v1/me', '/v1/cameras']) {
        expect((await w.send('GET', path, `${scheme} GOOD`)).statusCode).toBe(401);
      }
    }
  });

  it('speaks MCP: handshake, tools, notifications, unknown methods', async () => {
    const w = await world();
    await w.enable();
    const init = async (protocolVersion: string) =>
      body<Rpc>(await w.rpc('initialize', { protocolVersion })).result?.protocolVersion;
    expect(await init('2025-06-18')).toBe('2025-06-18');
    expect(await init('1999-01-01')).toBe('2025-11-25');
    const { tools } = body<Rpc>(await w.rpc('tools/list')).result ?? {};
    expect(tools?.map((t) => t.name)).toEqual([
      'list_hubs',
      'get_battery_history',
      'get_data_usage',
      'get_admin_log',
    ]);
    expect(tools?.every((t) => t.annotations.readOnlyHint)).toBe(true);
    expect(body<Rpc>(await w.rpc('resources/list')).error?.code).toBe(-32601);
    expect(body<Rpc>(await w.rpc('tools/call', { name: 'delete_all' })).error?.code).toBe(-32602);
    const note = { jsonrpc: '2.0', method: 'notifications/initialized' };
    expect((await w.send('POST', '/mcp', 'Bearer GOOD', note)).statusCode).toBe(202);
    expect((await w.send('GET', '/mcp', 'Bearer GOOD')).statusCode).toBe(405);
  });

  it('sends a client of the stateless revision back to the handshake', async () => {
    const w = await world();
    await w.enable();
    const res = await w.send(
      'POST',
      '/mcp',
      'Bearer GOOD',
      { jsonrpc: '2.0', id: 1, method: 'server/discover' },
      { 'mcp-protocol-version': '2026-07-28' },
    );
    expect(res.statusCode).toBe(400);
    // A JSON-RPC error here would keep the client from falling back.
    expect(body(res)).not.toHaveProperty('jsonrpc');
  });

  it('shows only the chosen hubs, and changes there work at once', async () => {
    const w = await world();
    await w.enable();
    const seen = async () =>
      ((await w.tool('list_hubs'))?.structuredContent?.hubs as Array<{ hub_id: string }>).map(
        (h) => h.hub_id,
      );
    expect(await seen()).toEqual([HUB_ID]);
    for (const name of ['get_battery_history', 'get_data_usage']) {
      expect((await w.tool(name, { hub_id: HUB_ID }))?.isError).toBeUndefined();
      expect((await w.tool(name, { hub_id: 'other-hub' }))?.isError).toBe(true);
      expect((await w.tool(name, {}))?.isError).toBe(true);
    }
    const set = await w.asAdmin('POST', `/v1/admin/users/${SERVICE_USER_ID}/hubs`, {
      hubIds: ['other-hub'],
    });
    expect(set.statusCode).toBe(200);
    expect(await seen()).toEqual(['other-hub']);
  });

  it('never returns location, sun times, addresses, mail or tokens', async () => {
    const w = await world();
    await fillHub(w);
    await w.enable();
    const texts = [];
    for (const name of ['list_hubs', 'get_battery_history', 'get_data_usage', 'get_admin_log']) {
      const result = await w.tool(name, { hub_id: HUB_ID });
      expect(result?.isError).toBeUndefined();
      texts.push(JSON.stringify(result));
    }
    const all = texts.join('\n');
    expect(all).toContain(CAM_ID);
    expect(all).toContain('cameraBatteryLow');
    for (const secret of [
      '52.5',
      '497',
      '957',
      'utc_offset',
      new Date((NOW + 777) * 1000).toISOString(),
      'AA:BB',
      'example.org',
      'Thomas',
      String(w.admin.userId),
      w.admin.token,
      'media.test',
      'keyHash',
    ]) {
      expect(all).not.toContain(secret);
    }
  });

  it('sums the battery history up by day', async () => {
    const w = await world();
    await w.enable();
    const day = 24 * 3600;
    const start = Math.floor(NOW / day) * day;
    await w.store.addSample(
      { hubId: HUB_ID },
      { at: start - day + 60, batPercent: 70, temperature: 6.5 },
    );
    await w.store.addSample(
      { hubId: HUB_ID },
      { at: start - day + 7200, batPercent: 60, temperature: -1.5 },
    );
    await w.store.addSample({ hubId: HUB_ID }, { at: start + 60, batPercent: 90, charging: true });
    const daily = await w.tool('get_battery_history', { hub_id: HUB_ID });
    expect(daily?.structuredContent?.hub).toMatchObject([
      {
        samples: 2,
        battery_first: 70,
        battery_last: 60,
        battery_min: 60,
        battery_max: 70,
        temperature_min_c: -1.5,
        temperature_max_c: 6.5,
      },
      { samples: 1, battery_last: 90, charging_samples: 1 },
    ]);
    const hourly = await w.tool('get_battery_history', { hub_id: HUB_ID, days: 3, hourly: true });
    expect(hourly?.structuredContent?.hub).toMatchObject([
      { temperature_c: 6.5 },
      { temperature_c: -1.5 },
      { battery_percent: 90 },
    ]);
    for (const args of [{ days: 31 }, { days: 0 }, { days: 1.5 }, { days: 4, hourly: true }]) {
      const result = await w.tool('get_battery_history', { hub_id: HUB_ID, ...args });
      expect(result?.isError).toBe(true);
    }
  });

  it('ends at once and for good; a new connection works after switching on again', async () => {
    const w = await world();
    await w.enable();
    expect((await w.rpc('tools/list')).statusCode).toBe(200);
    expect(body(await w.asAdmin('GET', '/v1/admin/service'))).toEqual({
      available: true,
      enabled: true,
      url: 'https://api.test/mcp',
      clientId: 'claude-client',
      connections: [{ since: NOW, lastUsed: NOW }],
    });
    expect((await w.asAdmin('POST', '/v1/admin/service/end')).statusCode).toBe(200);
    expect((await w.rpc('tools/list')).statusCode).toBe(404);

    await w.enable();
    expect((await w.rpc('tools/list')).statusCode).toBe(401);
    const good = w.tokens.get('GOOD') as ConnectorToken;
    w.tokens.set('NEW', { ...good, grantId: 'grant-2' });
    expect((await w.rpc('tools/list', {}, 'NEW')).statusCode).toBe(200);
    expect((await w.actions()).filter((a) => a.startsWith('service'))).toEqual([
      'serviceConnected',
      'serviceEnabled',
      'serviceEnded',
      'serviceConnected',
      'serviceEnabled',
    ]);
  });

  it('logs reading once a day and stops at the daily limit', async () => {
    const w = await world();
    await w.enable();
    await w.tool('list_hubs');
    await w.tool('list_hubs');
    expect((await w.actions()).filter((a) => a === 'serviceRead')).toHaveLength(1);
    for (let i = 2; i < MAX_CALLS_PER_DAY; i++) {
      await w.store.countServiceCall(new Date(NOW * 1000).toISOString().slice(0, 10));
    }
    expect((await w.tool('list_hubs'))?.isError).toBe(true);
  });

  it('is switched only by an admin and never gets a link', async () => {
    const w = await world();
    for (const [method, path] of [
      ['GET', '/v1/admin/service'],
      ['POST', '/v1/admin/service'],
      ['POST', '/v1/admin/service/end'],
    ] as const) {
      const res = await w.send(method, path, `Bearer ${w.admin.token}`, { hubIds: [HUB_ID] });
      expect(res.statusCode).toBe(403);
    }
    expect((await w.enable([])).statusCode).toBe(400);
    expect((await w.enable(['no-such-hub'])).statusCode).toBe(400);
    await w.enable();
    for (const action of ['rotate', 'revoke']) {
      const res = await w.asAdmin('POST', `/v1/admin/users/${SERVICE_USER_ID}/${action}`);
      expect(res.statusCode).toBe(403);
    }
    const users = body<Array<{ userId: number }>>(await w.asAdmin('GET', '/v1/admin/users'));
    expect(users.find((u) => u.userId === SERVICE_USER_ID)).toMatchObject({
      name: 'Claude',
      role: 'service',
      locked: false,
      hubIds: [HUB_ID],
    });
  });
});
