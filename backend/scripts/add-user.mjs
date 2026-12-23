#!/usr/bin/env node
// Creates a user of the gallery web app (#259), links hubs to the user, and
// prints the set-up link with the user's token.
//
//   npm run add-user -- --name "Opa" --hub garden-hub [--hub ...] [--admin] \
//     [--app-url https://thomaspohl.github.io/TrailCamHub/app/gallery.html] \
//     [--stack trailcamhub | --function <name>] [--region <region>]
//   npm run add-user -- --user <userId> [--hub ...]   # new token, more hubs
//   npm run add-user -- --user <userId> --revoke      # lock out (lost laptop)
//   npm run add-user -- --user <adminId> --rotate-totp # new TOTP secret (lost phone)
//   npm run add-user -- --user <userId> --email opa@example.org   # mail notices (#445)
//   npm run add-user -- --user <userId> --notify hubSilent,battery # only these (default: all)
//   npm run add-user -- --user <userId> --no-email                 # no more mail
//   npm run add-user -- --user <adminId> --sign-in thomas@example.org # Cognito login (#552)
//
// --sign-in creates the login of an admin in Cognito: Cognito mails a temporary
// password, and the first login asks for a new one and an authenticator app. It
// changes neither the admin's link nor his mail notices. Works together with
// --name "…" --admin for a new admin.
//
// Without Cognito, an admin has a second factor (TOTP): a new admin gets a secret, shown once
// as an otpauth:// URI (add it to an authenticator app, e.g. by QR code). The
// gallery asks for the 6-digit code before it opens the admin view; the plain
// link of an admin only shows his own hubs. Admin accounts are changed only
// here; the admin view rotates and revokes ordinary users.
//
// Open the link once on the user's laptop: the gallery keeps the token, and
// the user never signs in. The token is in the link's #fragment, which the
// browser does not send to any server. Anyone with the link sees the user's
// cameras, so send it privately; a new token (--user) makes the old link
// useless. --revoke makes the token useless at once without a new one; a
// later --user <userId> gives the user a new link. Needs the AWS CLI like
// register-hub.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    name: { type: 'string' },
    user: { type: 'string' },
    hub: { type: 'string', multiple: true, default: [] },
    admin: { type: 'boolean', default: false },
    revoke: { type: 'boolean', default: false },
    'rotate-totp': { type: 'boolean', default: false },
    email: { type: 'string' },
    'no-email': { type: 'boolean', default: false },
    notify: { type: 'string' },
    'sign-in': { type: 'string' },
    'app-url': {
      type: 'string',
      default: 'https://thomaspohl.github.io/TrailCamHub/app/gallery.html',
    },
    stack: { type: 'string', default: 'trailcamhub' },
    function: { type: 'string' },
    region: { type: 'string' },
  },
});

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

if (!values.user && !values.name) fail('--name is required for a new user');
if (values.user && !/^\d{16}$/.test(values.user)) fail('--user must be a gallery user id');
if (values.revoke && !values.user) fail('--revoke needs --user <userId>');
if (values['rotate-totp'] && !values.user) fail('--rotate-totp needs --user <adminId>');
if (values.email && values['no-email']) fail('--email and --no-email exclude each other');
const signIn = values['sign-in'];
if (signIn !== undefined && !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(signIn)) {
  fail('--sign-in must be a mail address');
}
if (signIn && !values.user && !values.admin) fail('--sign-in is only for admins (--admin)');
const NOTIFY_KINDS = ['hubSilent', 'cameraNotRead', 'battery'];
let notify;
if (values.notify !== undefined) {
  const chosen = values.notify.split(',').map((k) => k.trim());
  if (!chosen.every((k) => NOTIFY_KINDS.includes(k))) {
    fail(`--notify takes ${NOTIFY_KINDS.join(', ')} (comma separated)`);
  }
  notify = Object.fromEntries(NOTIFY_KINDS.map((k) => [k, chosen.includes(k)]));
}
for (const hub of values.hub) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(hub)) fail(`--hub must be a hub id (got ${hub})`);
}

function aws(args) {
  try {
    return execFileSync('aws', values.region ? [...args, '--region', values.region] : args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    }).trim();
  } catch (error) {
    if (error.code === 'ENOENT') fail('the AWS CLI (aws) is not installed or not in PATH');
    fail(`aws ${args.slice(0, 2).join(' ')} failed`);
  }
}

function findFunction() {
  const name = aws([
    'cloudformation',
    'describe-stack-resources',
    '--stack-name',
    values.stack,
    '--query',
    "StackResources[?ResourceType=='AWS::Lambda::Function'].PhysicalResourceId | [0]",
    '--output',
    'text',
  ]);
  if (!name || name === 'None') fail(`no Lambda function in stack ${values.stack}`);
  return name;
}

const functionName = values.function ?? findFunction();

/** Runs an admin task in the function and returns its JSON result. */
function invoke(event) {
  // The response may hold the hub key, so it goes to a private temporary
  // file rather than a fixed path.
  const dir = mkdtempSync(join(tmpdir(), 'add-user-'));
  const outFile = join(dir, 'response.json');
  try {
    const functionError = aws([
      'lambda',
      'invoke',
      '--function-name',
      functionName,
      '--cli-binary-format',
      'raw-in-base64-out',
      '--payload',
      JSON.stringify(event),
      '--query',
      'FunctionError',
      '--output',
      'text',
      outFile,
    ]);
    const text = readFileSync(outFile, 'utf8');
    if (functionError && functionError !== 'None') {
      fail(`function ${functionName} failed: ${text}`);
    }
    return JSON.parse(text);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The login of an admin in Cognito (#552); the user name is the gallery user id. */
function createSignIn(userId, email) {
  const pool = aws([
    'cloudformation',
    'describe-stacks',
    '--stack-name',
    values.stack,
    '--query',
    "Stacks[0].Outputs[?OutputKey=='AdminUserPoolId'].OutputValue | [0]",
    '--output',
    'text',
  ]);
  if (!pool || pool === 'None') {
    fail(`stack ${values.stack} has no user pool; deploy it with AdminSignIn=true first`);
  }
  aws([
    'cognito-idp',
    'admin-create-user',
    '--user-pool-id',
    pool,
    '--username',
    String(userId),
    '--user-attributes',
    `Name=email,Value=${email}`,
    'Name=email_verified,Value=true',
    '--desired-delivery-mediums',
    'EMAIL',
    '--query',
    'User.UserStatus',
    '--output',
    'text',
  ]);
  console.log(`Created the login for admin ${userId}; Cognito sends a temporary password by mail.`);
}

// For an existing admin only the login is created; his link stays as it is.
if (signIn && values.user) {
  createSignIn(values.user, signIn);
  process.exit(0);
}

if (values.revoke) {
  const revoked = invoke({ admin: 'revokeAppUser', userId: Number(values.user) });
  if (!revoked.ok) fail(revoked.error);
  console.log(`Locked out user ${revoked.userId} (${revoked.name}): the old link no longer works.`);
  process.exit(0);
}

const result = invoke({
  admin: 'createAppUser',
  name: values.name,
  userId: values.user === undefined ? undefined : Number(values.user),
  hubIds: values.hub,
  role: values.admin ? 'admin' : undefined,
  rotateTotp: values['rotate-totp'] || undefined,
  email: values['no-email'] ? null : values.email,
  notify,
});
if (!result.ok) fail(result.error);

for (const hub of result.linkedHubs) console.log(`Linked hub ${hub} to user ${result.userId}.`);
console.log(
  `\nSet-up link for user ${result.userId} (open it once on the laptop; shown only once):\n`,
);
console.log(`  ${values['app-url']}#token=${result.token}\n`);

if (result.totpSecret) {
  console.log(
    'Second factor (TOTP) for this admin, shown only once. Add it to an authenticator app:',
  );
  console.log(`\n  ${result.totpUri}\n`);
  console.log(`  or enter the secret by hand: ${result.totpSecret}\n`);
}

if (signIn) createSignIn(result.userId, signIn);
