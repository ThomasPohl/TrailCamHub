import { describe, expect, it } from 'vitest';
import { AdminAuth } from './adminAuth';
import { HttpGalleryApi } from './http';

const CONFIG = { domain: 'login.test', clientId: 'gallery' };
const PAGE = 'https://app.test/gallery.html';

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

/** Cognito's token endpoint: hands out A1/R1, A2/R2 …; `status` makes it refuse. */
function cognito() {
  const calls: Array<{ url: string; fields: Record<string, string> }> = [];
  const server = { status: 200, calls, n: 0 };
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, fields: Object.fromEntries(init.body as URLSearchParams) });
    if (server.status !== 200) return new Response('{}', { status: server.status });
    server.n += 1;
    return new Response(
      JSON.stringify({
        access_token: `A${server.n}`,
        refresh_token: `R${server.n}`,
        expires_in: 3600,
      }),
    );
  }) as unknown as typeof fetch;
  return { server, fetchFn };
}

async function signedIn() {
  const { server, fetchFn } = cognito();
  const clock = { now: 1_000 };
  const storage = memory();
  const auth = new AdminAuth(storage, memory(), PAGE, fetchFn, () => clock.now);
  const url = new URL(await auth.startUrl(CONFIG));
  const state = url.searchParams.get('state') ?? '';
  expect(await auth.finish(new URLSearchParams({ code: 'CODE', state }))).toBe(true);
  return { auth, server, clock, storage, url, fetchFn };
}

describe('admin sign-in (#552)', () => {
  it('uses PKCE: the verifier sent at the end matches the challenge', async () => {
    const { server, url } = await signedIn();
    expect(url.origin + url.pathname).toBe('https://login.test/oauth2/authorize');
    expect(url.searchParams.get('redirect_uri')).toBe(PAGE);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const verifier = server.calls[0]?.fields.code_verifier ?? '';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(url.searchParams.get('code_challenge')).toBe(challenge);
  });

  it('ignores an answer that this tab did not ask for', async () => {
    const { server, fetchFn } = cognito();
    const auth = new AdminAuth(memory(), memory(), PAGE, fetchFn);
    await auth.startUrl(CONFIG);
    expect(await auth.finish(new URLSearchParams({ code: 'X', state: 'other' }))).toBe(false);
    expect(await auth.finish(new URLSearchParams({ demo: 'admin' }))).toBe(false);
    expect(server.calls).toHaveLength(0);
    expect(auth.signedIn()).toBe(false);
  });

  it('renews the token once for several requests and keeps the new refresh token', async () => {
    const { auth, server, clock } = await signedIn();
    expect(await auth.accessToken()).toBe('A1');
    clock.now += 3_590;
    expect(await Promise.all([auth.accessToken(), auth.accessToken()])).toEqual(['A2', 'A2']);
    clock.now += 3_590;
    expect(await auth.accessToken()).toBe('A3');
    expect(server.calls.map((c) => c.fields.refresh_token)).toEqual([undefined, 'R1', 'R2']);
  });

  it('stays signed in when Cognito is not reachable, but not when it refuses', async () => {
    const { auth, server, clock } = await signedIn();
    clock.now += 4_000;
    server.status = 503;
    await expect(auth.accessToken()).rejects.toThrow('503');
    expect(auth.signedIn()).toBe(true);
    server.status = 400;
    expect(await auth.accessToken()).toBeUndefined();
    expect(auth.signedIn()).toBe(false);
  });

  it('revokes the refresh token when signing out', async () => {
    const { auth, server } = await signedIn();
    const url = new URL((await auth.signOutUrl()) ?? '');
    expect(server.calls.at(-1)).toEqual({
      url: 'https://login.test/oauth2/revoke',
      fields: { token: 'R1', client_id: 'gallery' },
    });
    expect(url.pathname).toBe('/logout');
    expect(url.searchParams.get('logout_uri')).toBe(PAGE);
    expect(auth.signedIn()).toBe(false);
  });

  it('sends the Cognito token to the backend, and the app token after the sign-in ended', async () => {
    const { auth, server, clock } = await signedIn();
    const seen: Array<string | undefined> = [];
    const backend = (async (_url: string, init: RequestInit) => {
      seen.push((init.headers as Record<string, string>).Authorization);
      return new Response('[]');
    }) as unknown as typeof fetch;
    const api = new HttpGalleryApi('https://api', 'TOKEN', backend);
    api.useAdminAuth(auth);
    expect(api.elevated()).toBe(true);
    await api.adminHubs();
    clock.now += 4_000;
    server.status = 400;
    await api.status();
    expect(api.elevated()).toBe(false);
    expect(seen).toEqual(['Cognito A1', 'Bearer TOKEN']);
  });

  it('forgets a sign-in that the backend refuses (locked admin)', async () => {
    const { auth } = await signedIn();
    const backend = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch;
    const api = new HttpGalleryApi('https://api', undefined, backend);
    let ended = 0;
    api.useAdminAuth(auth, () => (ended += 1));
    await expect(api.status()).rejects.toMatchObject({ status: 401 });
    expect(auth.signedIn()).toBe(false);
    expect(ended).toBe(1);
  });
});
