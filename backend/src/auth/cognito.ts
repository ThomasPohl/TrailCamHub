import {
  AdminDeleteUserCommand,
  CognitoIdentityProviderClient,
  UserNotFoundException,
} from '@aws-sdk/client-cognito-identity-provider';
import { CognitoJwtVerifier } from 'aws-jwt-verify';

/**
 * Sign-in of admins through Amazon Cognito (#552). Cognito runs the login page,
 * the password, the second factor and the tokens; the backend only checks the
 * access token, sent as `Authorization: Cognito <access token>`.
 *
 * The Cognito user name is the gallery user id. Whether that user is an admin,
 * and whether he is locked out, is decided by his record in the table on every
 * request, so a change there works at once and not only when a token expires.
 */
export interface AdminSignIn {
  /** What the gallery needs to open the login page; nothing here is secret. */
  config: { domain: string; clientId: string };
  /** The user name in a valid access token of the gallery's client, else undefined. */
  verify(accessToken: string): Promise<string | undefined>;
  /** Deletes the login with all its sessions; nothing happens if there is none. */
  deleteLogin(username: string): Promise<void>;
}

export function cognitoAdminSignIn(
  userPoolId: string,
  clientId: string,
  domain: string,
  /** For tests; otherwise created at the first delete. */
  client?: Pick<CognitoIdentityProviderClient, 'send'>,
): AdminSignIn {
  // Checks signature, issuer, expiry, token use and client id. The keys of the
  // user pool are fetched once and kept while the function is warm.
  const verifier = CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: 'access' });
  return {
    config: { domain, clientId },
    async verify(accessToken) {
      try {
        return (await verifier.verify(accessToken)).username;
      } catch (error) {
        // The name of the error is enough; never log the token.
        console.warn('Cognito token refused:', error instanceof Error ? error.name : 'unknown');
        return undefined;
      }
    },
    async deleteLogin(username) {
      client ??= new CognitoIdentityProviderClient({});
      try {
        await client.send(
          new AdminDeleteUserCommand({ UserPoolId: userPoolId, Username: username }),
        );
      } catch (error) {
        // Ordinary users have no login, and a repeated delete finds none any more.
        if (!(error instanceof UserNotFoundException)) throw error;
      }
    },
  };
}
