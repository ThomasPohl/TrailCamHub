import {
  AdminDeleteUserCommand,
  UserNotFoundException,
} from '@aws-sdk/client-cognito-identity-provider';
import { describe, expect, it, vi } from 'vitest';
import { createAppUser, revokeAppUser } from '../admin';
import { handleRequest } from '../api';
import type { ApiResponse } from '../http';
import { HUB_ID, setup } from '../test-utils';
import { SERVICE_USER_ID } from '../mcp';
import { createAdminSession } from './admin-session';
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
  const deletedLogins: string[] = [];
  w.deps.adminSignIn = {
    config: { domain: 'login.test', clientId: 'gallery' },
    verify: async (token) => /^token-of-(.+)$/.exec(token)?.[1],
    deleteLogin: async (username) => {
      deletedLogins.push(username);
    },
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
  return { ...w, admin, user, call, deletedLogins };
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

describe('deleting users (#552)', () => {
  const path = (userId: number) => `/v1/admin/users/${userId}/delete`;

  async function withSecondAdmin() {
    const w = await world();
    const second = await createAppUser(
      { admin: 'createAppUser', name: 'Eva', role: 'admin', hubIds: [HUB_ID] },
      w.deps,
    );
    if (!second.ok) throw new Error('setup failed');
    return { ...w, second, auth: `Cognito token-of-${w.admin.userId}` };
  }

  it('removes a user with his hub links and share links', async () => {
    const w = await withSecondAdmin();
    const share = {
      shareId: 'abcd',
      tokenHash: 'hash',
      camId: 'F4C15606ED3B',
      mediaId: 1,
      kind: 'thumb' as const,
      showCamera: false,
      createdBy: w.user.userId,
      created: 1,
      expiresAt: 4_000_000_000,
    };
    await w.store.putShare(share);
    await w.store.putShare({ ...share, tokenHash: 'other', createdBy: w.second.userId });

    const res = await w.call(w.auth, 'POST', path(w.user.userId));
    expect(res.statusCode).toBe(200);
    expect(await w.store.getAppUser(w.user.userId)).toBeUndefined();
    expect(await w.store.listUserHubIds(w.user.userId)).toEqual([]);
    expect(await w.store.listHubUserIds(HUB_ID)).not.toContain(w.user.userId);
    expect(await w.store.getShareByTokenHash('hash')).toBeUndefined();
    // Nothing of anybody else is touched.
    expect(await w.store.getShareByTokenHash('other')).toBeDefined();
    expect(await w.store.isLinked(w.second.userId, HUB_ID)).toBe(true);
    expect((await w.call(`Bearer ${w.user.token}`, 'GET', '/v1/me')).statusCode).toBe(401);
    expect((await w.store.listAudit(1))[0]).toMatchObject({
      actor: w.admin.userId,
      action: 'deleteUser',
      target: w.user.userId,
      targetName: 'Opa',
    });
    expect((await w.call(w.auth, 'POST', path(w.user.userId))).statusCode).toBe(404);
  });

  it('removes another admin with his login; his token stops working', async () => {
    const w = await withSecondAdmin();
    expect((await w.call(w.auth, 'POST', path(w.second.userId))).statusCode).toBe(200);
    expect(w.deletedLogins).toEqual([String(w.second.userId)]);
    const res = await w.call(`Cognito token-of-${w.second.userId}`, 'GET', '/v1/admin/hubs');
    expect(res.statusCode).toBe(401);
  });

  it('works without a user pool, with the session from a code', async () => {
    const w = await withSecondAdmin();
    delete w.deps.adminSignIn;
    const admin = await w.store.getAppUser(w.admin.userId);
    const session = admin && createAdminSession(admin, w.deps.now());
    const res = await w.call(`Admin ${session}`, 'POST', path(w.second.userId));
    expect(res.statusCode).toBe(200);
    expect(await w.store.getAppUser(w.second.userId)).toBeUndefined();
  });

  it('refuses to delete oneself and the access for Claude', async () => {
    const w = await withSecondAdmin();
    await w.store.putAppUser({
      userId: SERVICE_USER_ID,
      name: 'Claude',
      role: 'service',
      tokenHash: '',
      created: 1,
    });
    for (const id of [w.admin.userId, SERVICE_USER_ID]) {
      expect((await w.call(w.auth, 'POST', path(id))).statusCode).toBe(409);
      expect(await w.store.getAppUser(id)).toBeDefined();
    }
    expect(w.deletedLogins).toEqual([]);
    expect((await w.call(w.auth, 'GET', '/v1/admin/hubs')).statusCode).toBe(200);
  });

  it('is only for admins with an active session', async () => {
    const w = await withSecondAdmin();
    for (const token of [w.user.token, w.admin.token]) {
      const res = await w.call(`Bearer ${token}`, 'POST', path(w.second.userId));
      expect(res.statusCode).toBe(403);
    }
    expect(await w.store.getAppUser(w.second.userId)).toBeDefined();
  });

  it('leaves the user locked when Cognito fails, and a second try finishes', async () => {
    const w = await withSecondAdmin();
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    const signIn = w.deps.adminSignIn!;
    w.deps.adminSignIn = {
      ...signIn,
      deleteLogin: async () => {
        throw new Error('down');
      },
    };
    expect((await w.call(w.auth, 'POST', path(w.second.userId))).statusCode).toBe(502);
    expect((await w.store.getAppUser(w.second.userId))?.tokenHash).toBe('');
    const locked = await w.call(`Cognito token-of-${w.second.userId}`, 'GET', '/v1/admin/hubs');
    expect(locked.statusCode).toBe(401);
    expect((await w.store.listAudit(1))[0]?.action).toBe('revokeUser');

    w.deps.adminSignIn = signIn;
    expect((await w.call(w.auth, 'POST', path(w.second.userId))).statusCode).toBe(200);
    expect(await w.store.getAppUser(w.second.userId)).toBeUndefined();
  });

  it('asks Cognito to delete the login and accepts that there is none', async () => {
    const send = vi.fn();
    const signIn = cognitoAdminSignIn('eu-central-1_AbCdEfGhI', 'gallery', 'login.test', { send });
    await signIn.deleteLogin('1000000000000001');
    const command = send.mock.calls[0]?.[0] as AdminDeleteUserCommand;
    expect(command).toBeInstanceOf(AdminDeleteUserCommand);
    expect(command.input).toEqual({
      UserPoolId: 'eu-central-1_AbCdEfGhI',
      Username: '1000000000000001',
    });
    send.mockRejectedValueOnce(new UserNotFoundException({ message: 'none', $metadata: {} }));
    await expect(signIn.deleteLogin('1')).resolves.toBeUndefined();
    send.mockRejectedValueOnce(new Error('AccessDenied'));
    await expect(signIn.deleteLogin('1')).rejects.toThrow('AccessDenied');
  });
});
