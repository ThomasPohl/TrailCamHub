import { describe, expect, it } from 'vitest';
import { createAppUser } from './admin';
import { handleRequest } from './api';
import { ADMIN_SESSION_S } from './auth/admin-session';
import { base32Decode, base32Encode, totpCode, totpUri, verifyTotp } from './auth/totp';
import type { ApiRequest, ApiResponse } from './http';
import { HUB_ID, NOW, setup } from './test-utils';

const body = <T>(response: ApiResponse) => JSON.parse(response.body) as T;

// RFC 6238 test secret "12345678901234567890" (SHA-1).
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC test vectors (last six digits)', () => {
    const at = (seconds: number) => totpCode(RFC_SECRET, Math.floor(seconds / 30));
    expect(at(59)).toBe('287082');
    expect(at(1111111109)).toBe('081804');
    expect(at(1234567890)).toBe('005924');
    expect(at(2000000000)).toBe('279037');
  });

  it('round-trips base32', () => {
    const bytes = Buffer.from('trailcam!');
    expect(base32Decode(base32Encode(bytes))?.toString()).toBe('trailcam!');
    expect(base32Decode('not base32!')).toBeUndefined();
  });

  it('accepts one step either side, refuses a replay and a wrong code', () => {
    const t = 1_700_000_000;
    const step = Math.floor(t / 30);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), t)).toBe(step);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 1), t)).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 1), t)).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 2), t)).toBeUndefined();
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), t, step)).toBeUndefined();
    expect(verifyTotp(RFC_SECRET, '12345', t)).toBeUndefined();
  });

  it('builds the otpauth URI', () => {
    expect(totpUri('ABC', 'Thomas P')).toBe(
      'otpauth://totp/TrailCamHub:Thomas%20P?secret=ABC&issuer=TrailCamHub',
    );
  });
});

async function adminWorld() {
  let now = NOW;
  const world = await setup();
  world.deps.now = () => now;
  const created = await createAppUser(
    { admin: 'createAppUser', name: 'Thomas', role: 'admin' },
    world.deps,
  );
  if (!created.ok || !created.totpSecret) throw new Error('admin needs a TOTP secret');
  const user = await createAppUser(
    { admin: 'createAppUser', name: 'Opa', hubIds: [HUB_ID] },
    world.deps,
  );
  if (!user.ok) throw new Error(user.error);
  const call = (authorization: string, method: string, path: string, data?: unknown) => {
    const req: ApiRequest = {
      method,
      path,
      headers: { authorization },
      body: data === undefined ? undefined : JSON.stringify(data),
    };
    return handleRequest(req, world.deps);
  };
  const secret = created.totpSecret;
  const elevate = async (code = totpCode(secret, Math.floor(now / 30))) => {
    const res = await call(`Bearer ${created.token}`, 'POST', '/v1/admin/elevate', { code });
    return { res, session: res.statusCode === 200 ? body<{ session: string }>(res).session : '' };
  };
  return {
    ...world,
    admin: created,
    user,
    secret,
    call,
    elevate,
    advance: (seconds: number) => (now += seconds),
    now: () => now,
  };
}

describe('admin second factor (#259)', () => {
  it('gives a new admin a secret and an otpauth URI, a user none', async () => {
    const w = await adminWorld();
    expect(w.admin.totpUri).toContain('otpauth://totp/TrailCamHub:Thomas?secret=');
    expect(w.user.totpSecret).toBeUndefined();
    expect((await w.store.getAppUser(w.user.userId))?.totpSecret).toBeUndefined();
  });

  it('treats an admin with a plain token like a user', async () => {
    const w = await adminWorld();
    const plain = `Bearer ${w.admin.token}`;
    const me = body<{ role: string; elevated: boolean; hubs: unknown[] }>(
      await w.call(plain, 'GET', '/v1/me'),
    );
    expect(me).toMatchObject({ role: 'admin', elevated: false, hubs: [] });
    const res = await w.call(plain, 'GET', '/v1/admin/hubs');
    expect(res.statusCode).toBe(403);
    expect(body<{ error: string }>(res).error).toBe('Admin session required');
  });

  it('elevates with a code and shows every hub', async () => {
    const w = await adminWorld();
    const { res, session } = await w.elevate();
    expect(res.statusCode).toBe(200);
    expect(body<{ expiresAt: number }>(res).expiresAt).toBe(NOW + ADMIN_SESSION_S);
    const me = body<{ elevated: boolean; hubs: Array<{ hubId: string }> }>(
      await w.call(`Admin ${session}`, 'GET', '/v1/me'),
    );
    expect(me.elevated).toBe(true);
    expect(me.hubs.map((h) => h.hubId)).toEqual([HUB_ID, 'other-hub']);
    expect((await w.call(`Admin ${session}`, 'GET', '/v1/admin/hubs')).statusCode).toBe(200);
  });

  it('refuses a replayed code and a wrong code, and a user without a secret', async () => {
    const w = await adminWorld();
    const code = totpCode(w.secret, Math.floor(NOW / 30));
    expect((await w.elevate(code)).res.statusCode).toBe(200);
    expect((await w.elevate(code)).res.statusCode).toBe(401);
    expect((await w.elevate('000000')).res.statusCode).toBe(401);
    const asUser = await w.call(`Bearer ${w.user.token}`, 'POST', '/v1/admin/elevate', { code });
    expect(asUser.statusCode).toBe(403);
  });

  it('locks the account after five wrong codes', async () => {
    const w = await adminWorld();
    for (let i = 0; i < 5; i++) expect((await w.elevate('000000')).res.statusCode).toBe(401);
    // Even the right code is refused during the lock ...
    expect((await w.elevate()).res.statusCode).toBe(429);
    // ... and works again after it.
    w.advance(15 * 60 + 1);
    expect((await w.elevate()).res.statusCode).toBe(200);
  });

  it('ends the session after 15 minutes', async () => {
    const w = await adminWorld();
    const { session } = await w.elevate();
    w.advance(ADMIN_SESSION_S - 1);
    expect((await w.call(`Admin ${session}`, 'GET', '/v1/admin/hubs')).statusCode).toBe(200);
    w.advance(1);
    expect((await w.call(`Admin ${session}`, 'GET', '/v1/admin/hubs')).statusCode).toBe(401);
  });

  it('ends the session when the token or the secret is rotated', async () => {
    const w = await adminWorld();
    const { session } = await w.elevate();
    await createAppUser({ admin: 'createAppUser', userId: w.admin.userId }, w.deps);
    expect((await w.call(`Admin ${session}`, 'GET', '/v1/admin/hubs')).statusCode).toBe(401);

    const again = await createAppUser(
      { admin: 'createAppUser', userId: w.admin.userId, rotateTotp: true },
      w.deps,
    );
    if (!again.ok) throw new Error(again.error);
    expect(again.totpSecret).toBeDefined();
    expect(again.totpSecret).not.toBe(w.secret);
    // The old secret no longer verifies.
    const old = await w.call(`Bearer ${again.token}`, 'POST', '/v1/admin/elevate', {
      code: totpCode(w.secret, Math.floor(w.now() / 30)),
    });
    expect(old.statusCode).toBe(401);
  });

  it('keeps the secret when only the token is rotated', async () => {
    const w = await adminWorld();
    const again = await createAppUser({ admin: 'createAppUser', userId: w.admin.userId }, w.deps);
    if (!again.ok) throw new Error(again.error);
    expect(again.totpSecret).toBeUndefined();
    expect((await w.store.getAppUser(w.admin.userId))?.totpSecret).toBe(w.secret);
  });

  it('refuses a TOTP secret for a user', async () => {
    const w = await adminWorld();
    const res = await createAppUser(
      { admin: 'createAppUser', userId: w.user.userId, rotateTotp: true },
      w.deps,
    );
    expect(res.ok).toBe(false);
  });
});

describe('rotating and revoking users by the admin (#259)', () => {
  it('rotates a user token: old token dead, new one works', async () => {
    const w = await adminWorld();
    const { session } = await w.elevate();
    const res = await w.call(`Admin ${session}`, 'POST', `/v1/admin/users/${w.user.userId}/rotate`);
    expect(res.statusCode).toBe(200);
    const rotated = body<{ token: string; name: string }>(res);
    expect(rotated.name).toBe('Opa');
    expect((await w.call(`Bearer ${w.user.token}`, 'GET', '/v1/cameras')).statusCode).toBe(401);
    expect((await w.call(`Bearer ${rotated.token}`, 'GET', '/v1/cameras')).statusCode).toBe(200);
    // The hub link survived.
    expect(await w.store.isLinked(w.user.userId, HUB_ID)).toBe(true);
  });

  it('revokes a user token', async () => {
    const w = await adminWorld();
    const { session } = await w.elevate();
    const res = await w.call(`Admin ${session}`, 'POST', `/v1/admin/users/${w.user.userId}/revoke`);
    expect(res.statusCode).toBe(200);
    expect((await w.call(`Bearer ${w.user.token}`, 'GET', '/v1/cameras')).statusCode).toBe(401);
  });

  it('needs an admin session and never touches admin accounts', async () => {
    const w = await adminWorld();
    const plain = `Bearer ${w.admin.token}`;
    const path = `/v1/admin/users/${w.user.userId}/rotate`;
    expect((await w.call(plain, 'POST', path)).statusCode).toBe(403);
    expect((await w.call(`Bearer ${w.user.token}`, 'POST', path)).statusCode).toBe(403);

    const { session } = await w.elevate();
    const adminPath = `/v1/admin/users/${w.admin.userId}`;
    expect((await w.call(`Admin ${session}`, 'POST', `${adminPath}/rotate`)).statusCode).toBe(403);
    expect((await w.call(`Admin ${session}`, 'POST', `${adminPath}/revoke`)).statusCode).toBe(403);
    const unknown = await w.call(`Admin ${session}`, 'POST', '/v1/admin/users/1/rotate');
    expect(unknown.statusCode).toBe(404);
  });

  it('creates a user with a working link, only on the chosen hubs', async () => {
    const w = await adminWorld();
    const { session } = await w.elevate();
    const res = await w.call(`Admin ${session}`, 'POST', '/v1/admin/users', {
      name: '  Oma ',
      hubIds: [HUB_ID, HUB_ID],
    });
    expect(res.statusCode).toBe(201);
    const created = body<{ userId: number; name: string; token: string }>(res);
    expect(created.name).toBe('Oma');
    const me = await w.call(`Bearer ${created.token}`, 'GET', '/v1/me');
    expect(body<{ role: string; hubs: Array<{ hubId: string }> }>(me)).toMatchObject({
      role: 'user',
      hubs: [{ hubId: HUB_ID }],
    });
    const log = body<Array<{ action: string; target?: number }>>(
      await w.call(`Admin ${session}`, 'GET', '/v1/admin/audit'),
    );
    expect(log).toContainEqual(
      expect.objectContaining({ action: 'createUser', target: created.userId }),
    );
  });

  it('creates users only with an admin session', async () => {
    const w = await adminWorld();
    const data = { name: 'Oma', hubIds: [HUB_ID] };
    const before = await w.store.listHubUserIds(HUB_ID);
    for (const auth of [`Bearer ${w.admin.token}`, `Bearer ${w.user.token}`]) {
      expect((await w.call(auth, 'POST', '/v1/admin/users', data)).statusCode).toBe(403);
    }
    expect(await w.store.listHubUserIds(HUB_ID)).toEqual(before);
  });

  it('refuses a new admin, a bad name and missing or unknown hubs', async () => {
    const w = await adminWorld();
    const { session } = await w.elevate();
    const before = await w.store.listHubUserIds(HUB_ID);
    const status = async (data: unknown) =>
      (await w.call(`Admin ${session}`, 'POST', '/v1/admin/users', data)).statusCode;
    expect(await status({ name: 'Eve', hubIds: [HUB_ID], role: 'admin' })).toBe(403);
    expect(await status({ name: ' ', hubIds: [HUB_ID] })).toBe(400);
    expect(await status({ name: 'x'.repeat(41), hubIds: [HUB_ID] })).toBe(400);
    expect(await status({ name: 'Oma' })).toBe(400);
    expect(await status({ name: 'Oma', hubIds: [] })).toBe(400);
    expect(await status({ name: 'Oma', hubIds: [HUB_ID, 'no-such-hub'] })).toBe(400);
    expect(await w.store.listHubUserIds(HUB_ID)).toEqual(before);
  });

  it('lists every user with his hubs, without secrets', async () => {
    const w = await adminWorld();
    const { session } = await w.elevate();
    const res = await w.call(`Admin ${session}`, 'GET', '/v1/admin/users');
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toMatch(/tokenHash|totp/i);
    const users = body<Array<{ userId: number }>>(res);
    expect(users.find((u) => u.userId === w.user.userId)).toEqual({
      userId: w.user.userId,
      name: 'Opa',
      role: 'user',
      locked: false,
      hubIds: [HUB_ID],
    });
    const asUser = await w.call(`Bearer ${w.user.token}`, 'GET', '/v1/admin/users');
    expect(asUser.statusCode).toBe(403);
  });

  it('changes the hubs of a user; a removed hub is gone at once', async () => {
    const w = await adminWorld();
    const { session } = await w.elevate();
    const path = `/v1/admin/users/${w.user.userId}/hubs`;
    const set = (hubIds: unknown) => w.call(`Admin ${session}`, 'POST', path, { hubIds });
    const seen = async () =>
      body<{ hubs: Array<{ hubId: string }> }>(
        await w.call(`Bearer ${w.user.token}`, 'GET', '/v1/me'),
      ).hubs.map((h) => h.hubId);

    expect((await set(['other-hub'])).statusCode).toBe(200);
    expect(await seen()).toEqual(['other-hub']);
    expect(await w.store.listHubUserIds(HUB_ID)).not.toContain(w.user.userId);
    expect((await set([])).statusCode).toBe(200);
    expect(await seen()).toEqual([]);

    // One unknown hub: nothing changes, not even the known one.
    expect((await set([HUB_ID, 'no-such-hub'])).statusCode).toBe(400);
    expect((await set('garden-hub')).statusCode).toBe(400);
    expect(await seen()).toEqual([]);

    // No change, no audit entry.
    await set([]);
    const log = body<Array<{ action: string }>>(
      await w.call(`Admin ${session}`, 'GET', '/v1/admin/audit'),
    );
    expect(log.filter((e) => e.action === 'setUserHubs')).toHaveLength(2);
  });

  it('changes hubs only with an admin session, never for admins', async () => {
    const w = await adminWorld();
    const data = { hubIds: ['other-hub'] };
    const path = `/v1/admin/users/${w.user.userId}/hubs`;
    for (const auth of [`Bearer ${w.admin.token}`, `Bearer ${w.user.token}`]) {
      expect((await w.call(auth, 'POST', path, data)).statusCode).toBe(403);
    }
    const { session } = await w.elevate();
    const adminPath = `/v1/admin/users/${w.admin.userId}/hubs`;
    expect((await w.call(`Admin ${session}`, 'POST', adminPath, data)).statusCode).toBe(403);
    expect(await w.store.listUserHubIds(w.user.userId)).toEqual([HUB_ID]);
  });

  it('writes an audit log, newest first, visible only with a session', async () => {
    const w = await adminWorld();
    await w.elevate('000000');
    w.advance(1);
    const { session } = await w.elevate();
    w.advance(1);
    await w.call(`Admin ${session}`, 'POST', `/v1/admin/users/${w.user.userId}/rotate`);
    w.advance(1);
    await w.call(`Admin ${session}`, 'POST', `/v1/admin/users/${w.user.userId}/revoke`);

    const log = body<Array<{ action: string; actor: number; target?: number }>>(
      await w.call(`Admin ${session}`, 'GET', '/v1/admin/audit'),
    );
    expect(log.map((e) => e.action)).toEqual([
      'revokeUser',
      'rotateUser',
      'elevate',
      'elevateFailed',
    ]);
    expect(log[0]).toMatchObject({ actor: w.admin.userId, target: w.user.userId });
    const plainAudit = await w.call(`Bearer ${w.admin.token}`, 'GET', '/v1/admin/audit');
    expect(plainAudit.statusCode).toBe(403);
  });
});
