import { describe, expect, it } from 'vitest';
import { createAppUser, revokeAppUser } from '../admin';
import { handleRequest } from '../api';
import type { ApiResponse } from '../http';
import { HUB_ID, setup } from '../test-utils';
import { cognitoAdminSignIn } from './cognito';

const body = <T>(response: ApiResponse) => JSON.parse(response.body) as T;

/** An admin, a user, and a verifier that knows `token-of-<user id>`. */
async function world() {
  const w = await setup();
  const admin = await createAppUser(
    { admin: 'createAppUser', name: 'Thomas', role: 'admin' },
    w.deps,
  );
  const user = await createAppUser(
    { admin: 'createAppUser', name: 'Opa', hubIds: [HUB_ID] },
    w.deps,
  );
  if (!admin.ok || !user.ok) throw new Error('setup failed');
  w.deps.adminSignIn = {
    config: { domain: 'login.test', clientId: 'gallery' },
    verify: async (token) => /^token-of-(.+)$/.exec(token)?.[1],
  };
  const call = (authorization: string | undefined, method: string, path: string, data?: unknown) =>
    handleRequest(
      {
        method,
        path,
        headers: { authorization },
        body: data === undefined ? undefined : JSON.stringify(data),
      },
      w.deps,
    );
  return { ...w, admin, user, call };
}

describe('admin sign-in with Cognito (#552)', () => {
  it('gives an admin every hub without a code', async () => {
    const w = await world();
    const auth = `Cognito token-of-${w.admin.userId}`;
    const me = body<{ role: string; elevated: boolean; hubs: unknown[] }>(
      await w.call(auth, 'GET', '/v1/me'),
    );
    expect(me).toMatchObject({ role: 'admin', elevated: true });
    expect(me.hubs).toHaveLength(2);
    expect((await w.call(auth, 'GET', '/v1/admin/hubs')).statusCode).toBe(200);
  });

  it('refuses ordinary users, unknown users, odd names and invalid tokens', async () => {
    const w = await world();
    for (const token of [
      `token-of-${w.user.userId}`,
      'token-of-1000000000000009',
      `token-of- ${w.admin.userId}`,
      'token-of-thomas',
      'forged',
      '',
    ]) {
      const res = await w.call(`Cognito ${token}`, 'GET', '/v1/admin/hubs');
      expect(res.statusCode).toBe(401);
    }
  });

  it('refuses a locked admin at once, although his token is still valid', async () => {
    const w = await world();
    await revokeAppUser({ admin: 'revokeAppUser', userId: w.admin.userId }, w.deps);
    const res = await w.call(`Cognito token-of-${w.admin.userId}`, 'GET', '/v1/admin/hubs');
    expect(res.statusCode).toBe(401);
  });

  it('is off without a user pool', async () => {
    const w = await world();
    expect(body(await w.call(undefined, 'GET', '/v1/auth/config'))).toEqual({
      cognito: { domain: 'login.test', clientId: 'gallery' },
    });
    delete w.deps.adminSignIn;
    expect(body(await w.call(undefined, 'GET', '/v1/auth/config'))).toEqual({});
    const res = await w.call(`Cognito token-of-${w.admin.userId}`, 'GET', '/v1/me');
    expect(res.statusCode).toBe(401);
  });

  it('does not accept a token that is not a signed Cognito token', async () => {
    const signIn = cognitoAdminSignIn('eu-central-1_AbCdEfGhI', 'gallery', 'login.test');
    expect(await signIn.verify('forged')).toBeUndefined();
    // alg "none" with the right claims.
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${part({ alg: 'none', kid: 'x' })}.${part({
      iss: 'https://cognito-idp.eu-central-1.amazonaws.com/eu-central-1_AbCdEfGhI',
      client_id: 'gallery',
      token_use: 'access',
      username: '1000000000000001',
      exp: 4_000_000_000,
    })}.`;
    expect(await signIn.verify(unsigned)).toBeUndefined();
  });
});
