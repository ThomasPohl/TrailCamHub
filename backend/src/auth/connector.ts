import {
  CognitoIdentityProviderClient,
  paginateListUserPoolClients,
} from '@aws-sdk/client-cognito-identity-provider';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import type { Jwks } from 'aws-jwt-verify/jwk';

/** What a valid access token of the connector says (#552). */
export interface ConnectorToken {
  /** The admin who connected: his gallery user id. */
  username: string;
  /** The API the token was made for. */
  audience: string;
  scopes: string[];
  /** The sign-in it came from; the same after every renewal. */
  grantId: string;
}

/** Sign-in of the Claude connector through the admins' user pool (#552). */
export interface ConnectorSignIn {
  /** Host of Cognito's authorize and token endpoints. */
  domain: string;
  verify(accessToken: string): Promise<ConnectorToken | undefined>;
  /** The client id to enter in Claude; not secret. */
  clientId(): Promise<string | undefined>;
}

/** Name of the app client in template.yaml. */
const CLIENT_NAME = 'claude';

export function cognitoConnectorSignIn(
  userPoolId: string,
  domain: string,
  /** For tests; otherwise the keys are fetched from the user pool. */
  jwks?: Jwks,
): ConnectorSignIn {
  // Any client of the pool passes here. The caller checks audience and scope:
  // Cognito gives this scope only to the connector's client.
  const verifier = CognitoJwtVerifier.create({ userPoolId, clientId: null, tokenUse: 'access' });
  if (jwks) verifier.cacheJwks(jwks);
  let clientId: string | undefined;
  return {
    domain,
    async verify(accessToken) {
      try {
        const token = await verifier.verify(accessToken);
        const { aud, origin_jti: grantId } = token as { aud?: unknown; origin_jti?: unknown };
        if (typeof aud !== 'string' || typeof grantId !== 'string') return undefined;
        return { username: token.username, audience: aud, scopes: token.scope.split(' '), grantId };
      } catch (error) {
        console.warn('Connector token refused:', error instanceof Error ? error.name : 'unknown');
        return undefined;
      }
    },
    // Looked up instead of passed by the stack: the client needs the address
    // of this function, so the function cannot depend on the client.
    async clientId() {
      if (clientId) return clientId;
      const client = new CognitoIdentityProviderClient({});
      for await (const page of paginateListUserPoolClients(
        { client },
        { UserPoolId: userPoolId },
      )) {
        clientId ??= page.UserPoolClients?.find((c) => c.ClientName === CLIENT_NAME)?.ClientId;
      }
      return clientId;
    },
  };
}
