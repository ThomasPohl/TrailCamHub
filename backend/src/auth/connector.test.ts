import { createSign, generateKeyPairSync } from 'node:crypto';
import type { Jwks } from 'aws-jwt-verify/jwk';
import { describe, expect, it, vi } from 'vitest';
import { cognitoConnectorSignIn } from './connector';

const POOL = 'eu-central-1_AbCdEfGhI';
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = {
  keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }],
} as unknown as Jwks;

const now = () => Math.floor(Date.now() / 1000);
const CLAIMS = {
  iss: `https://cognito-idp.eu-central-1.amazonaws.com/${POOL}`,
  client_id: 'claude-client',
  token_use: 'access',
  username: '1000000000000001',
  scope: 'https://api.test/mcp/read',
  aud: 'https://api.test/mcp',
  origin_jti: 'grant-1',
};

function token(claims: Record<string, unknown>, key = keys.privateKey): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${part({ alg: 'RS256', kid: 'k1' })}.${part({
    iat: now(),
    exp: now() + 3600,
    ...CLAIMS,
    ...claims,
  })}`;
  return `${input}.${createSign('RSA-SHA256').update(input).sign(key).toString('base64url')}`;
}

describe('access tokens of the Claude connector (#552)', () => {
  const signIn = cognitoConnectorSignIn(POOL, 'login.test', jwks);

  it('reads user, audience, scopes and grant from a signed token', async () => {
    expect(await signIn.verify(token({}))).toEqual({
      username: '1000000000000001',
      audience: 'https://api.test/mcp',
      scopes: ['https://api.test/mcp/read'],
      grantId: 'grant-1',
    });
  });

  it('refuses a wrong key, an expired token, an id token and missing claims', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await signIn.verify(token({}, other.privateKey))).toBeUndefined();
    expect(await signIn.verify(token({ exp: now() - 10 }))).toBeUndefined();
    expect(await signIn.verify(token({ token_use: 'id' }))).toBeUndefined();
    expect(await signIn.verify(token({ iss: 'https://elsewhere.test' }))).toBeUndefined();
    // Without a resource in the request, Cognito sets no audience.
    expect(await signIn.verify(token({ aud: undefined }))).toBeUndefined();
    expect(await signIn.verify(token({ origin_jti: undefined }))).toBeUndefined();
  });
});
