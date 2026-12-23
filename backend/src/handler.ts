import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { handleAdmin, isAdminEvent, type AdminEvent, type AdminResult } from './admin';
import { handleRequest, type Deps } from './api';
import { cognitoAdminSignIn, type AdminSignIn } from './auth/cognito';
import { cognitoConnectorSignIn, type ConnectorSignIn } from './auth/connector';
import { runFaultMail, SesMailer, type FaultMailResult } from './fault-mail';
import { runUserMail } from './user-mail';
import type { ApiRequest } from './http';
import { S3MediaStorage } from './storage';
import { DynamoStore } from './store/dynamo';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

/** Admin sign-in through Cognito (#552), if the stack has a user pool. */
function adminSignIn(): AdminSignIn | undefined {
  const { COGNITO_USER_POOL_ID: pool, COGNITO_CLIENT_ID: client } = process.env;
  const domain = process.env.COGNITO_DOMAIN;
  return pool && client && domain ? cognitoAdminSignIn(pool, client, domain) : undefined;
}

/** Sign-in of the Claude connector (#552), with the same user pool. */
function connectorSignIn(): ConnectorSignIn | undefined {
  const { COGNITO_USER_POOL_ID: pool, COGNITO_DOMAIN: domain } = process.env;
  return pool && domain ? cognitoConnectorSignIn(pool, domain) : undefined;
}

let deps: Deps | undefined;

const now = () => Math.floor(Date.now() / 1000);

function getDeps(): Deps {
  deps ??= {
    store: new DynamoStore(requireEnv('TABLE_NAME')),
    storage: new S3MediaStorage(requireEnv('MEDIA_BUCKET')),
    now,
    adminSignIn: adminSignIn(),
    connector: connectorSignIn(),
  };
  return deps;
}

export function toApiRequest(event: APIGatewayProxyEventV2): ApiRequest {
  const headers: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(event.headers ?? {})) {
    headers[key.toLowerCase()] = value;
  }
  const body =
    event.body && event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;
  return {
    method: event.requestContext.http.method.toUpperCase(),
    path: event.rawPath,
    host: event.requestContext.domainName,
    headers,
    body,
  };
}

/**
 * Lambda entry point. Function URL requests (payload format 2.0, CORS handled
 * by the URL config) go to the API; direct invocations with an `admin` field
 * run an admin task (see admin.ts).
 */
export async function handler(
  event: APIGatewayProxyEventV2 | AdminEvent,
): Promise<APIGatewayProxyStructuredResultV2 | AdminResult> {
  if (isAdminEvent(event)) return handleAdmin(event, getDeps());
  return handleRequest(toApiRequest(event as APIGatewayProxyEventV2), getDeps());
}

/**
 * Scheduled run (every 30 minutes, template.yaml): mails the operator about
 * new faults (#265). The sender and the recipient come from FAULT_MAIL_FROM
 * and FAULT_MAIL_TO; the function exists only when a sender is configured.
 */
export async function faultMailHandler(): Promise<FaultMailResult> {
  const from = requireEnv('FAULT_MAIL_FROM');
  const to = process.env.FAULT_MAIL_TO || from;
  const mailer = new SesMailer();
  const result = await runFaultMail(getDeps().store, mailer, { from, to }, now());
  console.log(JSON.stringify({ faultMail: result }));
  // Users with a mail address get their own notices (#445); a failure here
  // must not hide the operator mail.
  try {
    const users = await runUserMail(getDeps().store, mailer, from, now());
    console.log(JSON.stringify({ userMail: users }));
  } catch (error) {
    console.error(JSON.stringify({ userMailFailed: String(error) }));
  }
  return result;
}
