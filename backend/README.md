# TrailCamHub backend (AWS SAM)

A small serverless backend for the hub and the gallery web app:

```
Hub (ESP32) ──Bearer <hub key>────────┐
Gallery app ──Bearer <userId.secret>──┼─▶ Lambda (Function URL) ──▶ DynamoDB (hubs, cameras, media, commands, users)
                                      │          │
                                      │          └─▶ S3 (thumbnails and videos, via presigned URLs)
```

## Hubs, cameras and users

- A **hub** is one TrailCamHub module. It has its own key and reports for one or
  more trail cameras.
- A **camera** is created automatically the first time a hub reports it and then
  belongs to that hub. If another hub reports the same camera id, that report is
  refused (`accepted: false`), so a hub cannot take over someone else's camera.
- **Users** (gallery app users with an app token) are linked to hubs and see
  every camera of their hubs. Several users can share a hub. A user is linked
  by an admin (`register-hub --user <id>`).

- **One Lambda function** (Node.js 22, TypeScript, arm64) behind a **Function URL**
  — no API Gateway needed.
- **DynamoDB** single table with provisioned 5/5 capacity, which stays in the
  always-free tier.
- **S3** bucket for thumbnails and requested videos. The hub uploads and the app
  downloads directly via short-lived presigned URLs; the bucket stays private.
  Thumbnails expire after `ThumbnailRetentionDays` (365), videos after
  `VideoRetentionDays` (30).

Everything is defined in [`template.yaml`](template.yaml) (AWS SAM).

## API v1

| Method | Path                                           | Auth                   | Purpose                                                              |
| ------ | ---------------------------------------------- | ---------------------- | -------------------------------------------------------------------- |
| GET    | `/v1/health`                                   | –                      | Liveness check                                                       |
| GET    | `/v1/cameras`                                  | app user               | Cameras linked to the user                                           |
| GET    | `/v1/me`                                       | app user               | `{userId, name, role, elevated, hubs}` of the user                   |
| GET    | `/v1/admin/hubs`                               | app user, admin        | Every hub: state, cameras, users, faults                             |
| GET    | `/v1/admin/hubs/{hubId}/history`               | app user, admin        | Battery/SD samples of 30 days (#76)                                  |
| POST   | `/v1/admin/elevate`                            | app user, admin        | TOTP code → admin session, 15 min (#259)                             |
| GET    | `/v1/auth/config`                              | none                   | How an admin signs in; `{}` without Cognito (#552)                   |
| GET    | `/v1/admin/users`                              | admin session          | Every gallery user with his hubs (#552)                              |
| POST   | `/v1/admin/users/{id}/hubs`                    | admin session          | Replaces the hubs of an ordinary user (#552)                         |
| POST   | `/v1/admin/users`                              | admin session          | Creates an ordinary user, token returned once                        |
| POST   | `/v1/admin/users/{id}/rotate`                  | admin session          | New token of a user, returned once (#259)                            |
| POST   | `/v1/admin/users/{id}/revoke`                  | admin session          | Locks a user out until a new token (#259)                            |
| POST   | `/v1/admin/users/{id}/delete`                  | admin session          | Deletes a user or another admin for good, never oneself (#552)       |
| GET    | `/v1/admin/audit`                              | admin session          | Last 50 audit entries (#259)                                         |
| GET    | `/v1/admin/service`                            | admin session          | The access for Claude: state, address, client id, connections (#552) |
| POST   | `/v1/admin/service`                            | admin session          | Switches it on for `hubIds`                                          |
| POST   | `/v1/admin/service/end`                        | admin session          | Ends it with all connections                                         |
| POST   | `/mcp`                                         | connector token        | MCP server for Claude; 404 while switched off                        |
| POST   | `/v1/hubs/{hubId}/schedule`                    | app user               | Same as the PUT; the apps use it (CORS, #286)                        |
| GET    | `/v1/cameras/{camId}/media`                    | app user               | Recordings with uploaded thumbnails                                  |
| POST   | `/v1/cameras/{camId}/commands`                 | app user               | `{"type":"requestVideo","mediaId":3987654321}`                       |
| POST   | `/v1/cameras/{camId}/commands`                 | app user               | `{"type":"readCamera"}`                                              |
| PUT    | `/v1/hubs/{hubId}/schedule`                    | app user               | Wake-up schedule of a hub (see below)                                |
| POST   | `/v1/cameras/{camId}/commands`                 | app user               | `{"type":"deleteMedia","mediaIds":[…]}`                              |
| POST   | `/v1/hubs/{hubId}/delete-targets`              | app user               | `{"targets":["hub","backend"]}`: where a delete applies (#461)       |
| POST   | `/v1/cameras/{camId}/media/{mediaId}/withdraw` | app user               | Withdraw queued video/delete requests                                |
| POST   | `/v1/cameras/{camId}/media/{mediaId}/share`    | app user               | Link to the picture or video for people without the app (#444)       |
| GET    | `/v1/shares`                                   | app user               | The user's active share links                                        |
| POST   | `/v1/shares/{shareId}/revoke`                  | app user               | Make a share link useless at once                                    |
| GET    | `/v1/s/{token}`                                | none (token is secret) | The page of a share link: the picture or video, nothing else         |
| POST   | `/v1/cameras/{camId}/name`                     | app user               | `{"name":"Garten"}`, 1–40 characters                                 |
| POST   | `/v1/cameras/{camId}/hidden`                   | app user               | `{"hidden":true}`: hide in the gallery (#273)                        |
| POST   | `/v1/cameras/{camId}/commands`                 | app user               | `{"type":"setSettings","settings":{"pirSens":1}}` (#368)             |
| POST   | `/v1/cameras/{camId}/settings/withdraw`        | app user               | Take back a settings change the hub has not received (#368)          |
| GET    | `/v1/hubs/{hubId}/found-cameras`               | app user               | Cameras the hub found: new, approved, excluded (#297)                |
| POST   | `/v1/hubs/{hubId}/scan`                        | app user               | Read the cameras at the next contact; the scan finds new ones (#308) |
| POST   | `/v1/hubs/{hubId}/found-cameras/{bleAddress}`  | app user               | `{"state":"approved","name":"…"}` or `excluded`                      |
| POST   | `/v1/device/checkin`                           | `Bearer <hubId>.<key>` | Telemetry + media of all cameras (batch)                             |
| POST   | `/v1/device/ack`                               | `Bearer <hubId>.<key>` | Confirm uploaded thumbnails and commands                             |

A recording is identified by its **`mediaId`** (per camera), not by `dir`/`num`:
the camera reuses `dir`/`num` after its card was cleared. `dir`/`num` are only
data. See [docs/media-identity.md](../docs/media-identity.md).

### Gallery users (#259)

The gallery web app (`app/gallery.html`) signs in with an **app token**,
`Authorization: Bearer <userId>.<secret>`. The admin creates a user and links hubs:

```bash
npm run add-user -- --name "Opa" --hub garden-hub
```

The script prints a set-up link (`…/gallery.html#token=<token>`) to open once
on the user's laptop; the gallery keeps the token. `--user <userId>` issues a
new token (the old link stops working) and can link more hubs;
`--user <userId> --revoke` locks the user out at once (lost laptop) until a
new token is issued. `--admin` sets the admin role: with an **admin session**
(below) an admin sees and may use the cameras of **every** hub, linked or not.
`GET /v1/me` tells the gallery who is signed in (`{userId, name, role,
elevated, hubs}`). There is no self-registration.

**Admin second factor** (#259): a new admin gets a TOTP secret (RFC 6238,
shown once as an `otpauth://` URI; add it to an authenticator app).
`--user <adminId> --rotate-totp` issues a new one (lost phone). The plain
token of an admin acts like a user token: own hubs only, no admin endpoints
(403 `Admin session required`). `POST /v1/admin/elevate {"code": "123456"}`
with the plain token returns a 15-minute `session`; the gallery then sends
`Authorization: Admin <session>` instead. A code works once; five wrong codes
lock the account for 15 minutes. The session is signed with the token hash and
the TOTP secret, so a new token or secret ends it at once. With a session the
admin can create (`POST /v1/admin/users {"name": "Opa", "hubIds":
["garden-hub"]}`, at least one hub, token returned once), rotate (`POST
/v1/admin/users/{id}/rotate`, new token returned once)
or revoke (`…/revoke`) ordinary users, and read the audit log (`GET
/v1/admin/audit`, last 50 entries of 90 days). Admin accounts are never created or changed
through the API, only with `add-user`; deleting them is possible.

**Deleting a user** (`POST /v1/admin/users/{id}/delete`, #552) works for
ordinary users and for other admins; an admin cannot delete himself (409), so
one always remains. It removes the login in Cognito (if there is a user pool),
the share links, the hub links and the user record with the mail address.
Recordings and hubs stay. The audit log keeps the name for its 90 days. A
connection of Claude that the deleted admin made stops working. The user is
locked out first and the record goes last: if Cognito fails (502), the user
stays in the list as locked and can be deleted again.

**Admin sign-in with Cognito** (#552, optional): with the stack parameter
`AdminSignIn=true` the stack gets a Cognito user pool that holds **only the
admins**. Ordinary users keep their set-up link and never sign in. An admin
signs in on Cognito's page (mail address, password, authenticator app) and
stays signed in on that device for up to 30 days; there is no 15-minute session.
The gallery sends `Authorization: Cognito <access token>` (1 hour, renewed by
the gallery). The Cognito user name is the gallery user id, and the record in
the table decides on every request whether he is an admin: `--revoke` locks him
out at once. `GET /v1/auth/config` tells the gallery whether Cognito is there.
The TOTP code above keeps working by API until it is removed. Logins are not in
the audit log; changes made by the admin still are.

Switch it on:

1. Run the `deploy` command of the bootstrap stack again (see
   [One-time AWS setup](#one-time-aws-setup)): the execution role needs the Cognito permissions.
2. Set the repository variable `TRAILCAMHUB_ADMIN_SIGN_IN` to `true` and run the
   **Backend** workflow on `main`.
3. Create the login of the admin. His number stands in the admin view behind his
   name:

   ```bash
   npm run add-user -- --user <adminId> --sign-in thomas@example.org
   ```

   Cognito mails a temporary password (valid for 7 days). The first login asks
   for a new one and shows the QR code for the authenticator app.

With step 2 the gallery stops asking for the TOTP code, so the admin view opens
again only after step 3.

Lost authenticator: delete the login (`aws cognito-idp admin-delete-user
--user-pool-id <AdminUserPoolId output> --username <adminId>`) and repeat step 3.
Deleting the stack or switching back to `false` keeps the user pool.

**Read-only access for Claude** (#552, needs the Cognito sign-in above): a small
remote MCP server on `/mcp` (`src/mcp.ts`). An admin switches it on under
_Verwaltung_ → _Zugang für Claude_ and chooses the hubs; until then, and after
ending it, `/mcp` and its `/.well-known/` documents answer 404.

- Tools: `list_hubs`, `get_battery_history`, `get_data_usage`, `get_admin_log`.
  None changes anything. The answers hold no pictures, mail addresses, tokens or
  location (nor sun times or the next camera read, which would hint at it).
- Set-up: in Claude, add a custom connector with the address and the OAuth client
  id that the admin view shows, leave the client secret empty, and sign in as
  admin. Any admin login of the user pool can connect; there is no extra consent
  page. Every new connection is in the audit log.
- A token counts only for this address, with the scope `read`, while the admin
  who connected is not locked out. It opens nothing under `/v1/`.
- Ending the access works at once and for good: the old connection stays dead
  when the access is switched on again.
- The sign-in lasts up to 365 days, so scheduled runs work without a new login.
  At most 1,000 tool calls per UTC day; reading is logged once a day.

**Admin view and faults** (#264, #265): `GET /v1/admin/hubs` (admin only)
lists every hub with its reported state and schedule, the schedule set in the
app, its cameras and users, and `faults` from `src/faults.ts`: a hub that is
more than 30 minutes past its planned check-in (or silent for a day without
one) or never checked in, hub battery at most 25 % or 10 % (or a schedule
stretched for it), camera battery at most 25 % or 10 %, a missing camera SD
card, less than 1 GB / 5 % free or less than 200 MB, and failed video or
delete requests of the last 7 days. The gallery shows them to the admin; they
are not sent anywhere yet.

**Battery history** (#76): each check-in stores a sample of the hub battery
(level, charging, voltage, temperature of the cell) and of each camera
(battery, SD free, temperature; the camera's at its read time) as `HUB#<id>` / `CAM#<id>`, `BAT#<at>`, at most one per hour and owner,
deleted by the DynamoDB TTL after half a year. The admin view draws the last
30 days.

**Firmware changes** (#149): when a hub reports another `hubFirmware` than at
its check-in before (update, rollback, flash over USB), the backend stores
`HUB#<id>` / `FW#<at>` with `from` and `to` (ttl half a year).
`/v1/admin/hubs` lists the last five, and a step back to an older version in
the last 7 days is a `firmwareDowngrade` fault. The hub's own update record
(result, reason) is not reported yet.

**Camera names** (#273): a camera is called by its camId until it gets a
name. The end user names his cameras in the gallery ("Umbenennen";
`POST /v1/cameras/{camId}/name`, allowed for every user linked to the
camera's hub). The admin can also set it:
`npm run name-camera -- --camera F4_C1_56_06_ED_3B --name "Garten"`.
The gallery shows the name and uses it for the folder and file names on the
laptop; the camId stays the key. It is a POST because the Function URL's
CORS allows only GET and POST.

**Deleting** (#260, #461): `deleteMedia` says where the delete applies with
`targets`, a list of `camera` (the file on the camera's card), `hub` (the hub's
copies of the thumbnail and the file on its card) and `backend` (the gallery
entry, the thumbnail and the video in the bucket). Without `targets` the hub's
setting applies: `POST /v1/hubs/{hubId}/delete-targets` with `{"targets":[…]}`
(any user of the hub; the same for all of them). It defaults to `hub` and
`backend`; `GET /v1/cameras` shows it as `hubDeleteTargets`.

- `backend` alone needs no hub: the recording is gone from the gallery at once
  and no command is queued (status 200 with an empty list). The record stays
  as a tombstone (`deleted`), so a hub that reports the recording again does not
  bring it back, and a share link ends.
- With `camera` or `hub` the backend queues one command per recording; the hub
  gets it as `{"id", "type":"deleteMedia", "mediaId", "targets":["camera","hub"]}`
  (the targets for the hub, never `backend`) and acknowledges it like the
  others. When the hub reports it `done` and `backend` was asked for, the
  gallery's part follows. A `failed` delete changes nothing.
- A delete on the camera without `backend` keeps the recording in the gallery;
  the media list shows `onCamera: false` once the hub reports it gone, and a
  video that is not in the cloud cannot be requested any more.
- A recording the camera lost by itself (`removedMedia` without a delete asked
  for; deleted there, card formatted) is deleted in the gallery and the bucket,
  whatever the setting. 20 or more at once are logged (`manyRemoved`).
- A hub firmware that does not report `deleteTargets` in `features` always
  deletes on the camera. For such a hub the setting defaults to `camera` and
  `backend`, and a request for `hub`, or for `camera` and `hub`, is refused
  with 409. `GET /v1/cameras` shows `hubDeletesByTarget`.
- A failure to delete in the bucket is logged (`deleteMediaFailed`), not
  returned; the lifecycle rules remove what is left.

Recordings with a done delete on the gallery disappear from the media list; the
list shows `deleteState` (`requested`, `delivered`, `failed` with
`deleteError`) and, for failed videos, `videoError`. A queued request can be
withdrawn; once the hub has received it, `withdraw` answers 409. Hub firmware
without delete support acknowledges `failed` ("unsupported command").

**Camera settings** (#368): the hub reports the camera's settings and
capability with every check-in (see below); `GET /v1/cameras` returns them as
`settings` and `capability`. `setSettings` changes them: `settings` holds only
the fields to change, by the names of the camera's device info
([docs/camera-settings.md](../docs/camera-settings.md)), checked against the
fields in `src/settings.ts` and the camera's capability (400 otherwise; a field
the hub did not report is one the camera does not support). A change that
still waits for the hub takes the new fields; one the hub has received is
followed by the new one. The camera shows the open change merged as
`settingsPending` with `settingsState` (`requested`, `delivered`), or
`settingsError` when the last change failed. The hub gets
`{"id", "type":"setSettings", "settings":{…}}`, sends it to the camera with
cmdId 513 in the camera's next session and acknowledges it like a deletion.
Never part of it: the screen lock code, the clock and unknown fields.

### Hub check-in cycle

One check-in per cycle covers all cameras the hub read, so a cycle needs a single
request (and TLS handshake) however many cameras there are — important over LTE.

1. `POST /v1/device/checkin` with the hub's telemetry and one entry per camera:

   ```json
   {
     "hubFirmware": "0.5.0",
     "hubBatPercent": 91,
     "hubCharging": true,
     "hubChargeRate": 12.5,
     "hubBatTemperature": 4.5,
     "maxThumbUploads": 2,
     "schedule": {
       "cameraPlan": "05:00-09:00=30,*=120",
       "cameraPlanOrigin": "remote",
       "checkinIntervalS": 1800,
       "checkinOrigin": "built-in",
       "nextCameraReadAt": 1766509500,
       "nextCheckinAt": 1766507700,
       "sleeps": true
     },
     "cameras": [
       {
         "camId": "F4C15606ED3B",
         "readAt": 1766505900,
         "model": "TC100",
         "firmware": "2.3.0.3",
         "batPercent": 78,
         "sdFreeMB": 28412,
         "sdTotalMB": 30436,
         "sdCard": "ok",
         "media": [
           { "mediaId": 4136037234, "dir": 100, "num": 36, "fileType": 0, "mediaTime": 1766505692 }
         ]
       },
       { "camId": "A1B2C3D4E5F6", "batPercent": 40, "media": [] }
     ]
   }
   ```

   - `media` is a **delta**: only recordings the hub has not reported before. The
     backend only adds entries, so repeating one is harmless. Recordings that are
     no longer on the camera's card are never in `media`.
   - `removedMedia` (optional): mediaIds no longer on the camera's card (deleted
     on the camera or by a `deleteMedia` command). The backend deletes these
     recordings in the gallery, too, unless the gallery asked for a delete on the
     camera without `backend` (see _Deleting_); repeating an id is harmless.
   - `features` (optional, top level): what the firmware can do, `deleteTargets`
     for the `targets` of a delete (#461). Older firmware sends none, and the
     backend forgets what it stored.
   - `readAt` (hub clock) becomes the camera's "last seen"; implausible values are
     replaced by the server time.
   - `sdCard`: the camera's SD card at the hub's last media list, `ok` or
     `missing` (the camera answered the list with an error, as it does without a
     card); with `missing` also `sdError`, the camera's message (e.g.
     `Memory card not exist`). Absent if the hub does not know; the stored state is then
     kept. `sdFreeMB`/`sdTotalMB` come from the device info (cmdId 512).
   - Optional camera state from the device info, each absent when unknown (the
     stored value is then kept): `temperature` (°C), `isCharging`,
     `isSolarCharging` (booleans), `batType` (the camera's code), `bleVersion`
     and `cameraName` (the name set on the camera). The hub reads only these
     fields of the device info (an allowlist), so nothing else reaches the backend.
   - Optional `settings` (`{"workMode":0,"pirSens":2,"osdInfoEnable":true,
"languageCode":"en",…}`) and `capability` (`{"imgResolutions":[…],
"videoResolutions":[…],"languages":[…]}`), #368: the camera's settings
     from its own allowlist, only those the camera supports. Fields that do
     not fit are dropped; without `settings` the stored ones are kept.
   - Limits per request: 16 cameras, 2000 media entries.

   The response has one entry per reported camera, plus every other camera of the
   hub that has work (missing thumbnails or commands):

   ```json
   {
     "serverTime": 1766506000,
     "cameras": [
       {
         "camId": "F4C15606ED3B",
         "accepted": true,
         "resync": false,
         "thumbUploads": [{ "mediaId": 4136037234, "url": "https://…" }],
         "commands": [
           {
             "id": "…",
             "type": "requestVideo",
             "mediaId": 3987654321,
             "uploadUrl": "https://…"
           }
         ]
       }
     ],
     "config": { "cameraPlan": "05:00-09:00=30,*=120" }
   }
   ```

   - `schedule` (request): the hub's wake-up schedule in effect and where each
     setting comes from (`built-in` profile default, `local` setting on the hub,
     `remote` from this backend), and the planned next camera read and check-in
     (Unix seconds, absent without a valid clock or if none is planned). Shown in
     the app; implausible values are dropped.
   - `hubBoard`, `hubVariant` (request): the hub's board and build variant.
     The backend offers no firmware; the hub reads the releases from GitHub
     itself (see [docs/ota.md](../docs/ota.md)).
   - `memory` (request): the hub's memory headroom in the running cycle
     (`cycle`, `heapMin`, and where known `psramMin`, `stackSession`,
     `stackUplink`, `stackController`, all in bytes; see
     [docs/sd-layout.md](../docs/sd-layout.md#logscyclesjsonl)). Sent by the
     hub; this backend ignores it (it is not extended, #150).
   - `config` (response): the schedule set in the app for this hub
     (`cameraPlan`, `checkinIntervalS`) and its power setting (`powerSetting`:
     `auto`, `mains` or `battery`, #197); a missing field leaves the setting to
     the hub. See [docs/power-and-schedule.md](../docs/power-and-schedule.md).

   - `thumbUploads`: missing thumbnails, newest first over all cameras, at most 30
     per check-in, each with a presigned `PUT` URL. A hub can ask for fewer with
     `maxThumbUploads` in the request: the response arrives as one TLS record
     (7.6 KB for 4 uploads on the deployed backend), and a hub without PSRAM
     has no block of that size next to the TLS session (#244). The rest follows
     with the next check-ins.
   - `resync: true`: the camera is new to the backend; the hub should send its
     full media list at the next check-in.
   - `accepted: false`: the camera belongs to another hub; nothing was stored.

2. `PUT` each JPEG to its URL (`Content-Type: image/jpeg`).
3. `POST /v1/device/ack`, grouped by camera:

   ```json
   {
     "cameras": [
       {
         "camId": "F4C15606ED3B",
         "uploadedThumbs": [{ "mediaId": 4136037234 }],
         "commands": [{ "id": "…", "state": "done" }]
       }
     ]
   }
   ```

   The backend checks S3 before marking a thumbnail as present, and only then does
   it appear in the app. Commands are re-sent at every check-in until acknowledged.
   A hub acknowledges `readCamera` at the check-in after it has tried the read:
   `done` if that scan read the camera, `failed` if it did not. It scans (all its
   cameras) right after the check-in that brought the command.

   A `requestVideo` comes with a presigned `uploadUrl` (fresh at every check-in,
   valid for an hour). The hub reads the camera right after the check-in that
   first brought it, downloads the video by playback, and with the next sync
   `PUT`s it as MP4 (`Content-Type: video/mp4`) and acknowledges `done`. It
   acknowledges `failed` with a reason if the video cannot be fetched (no longer
   on the camera, three failed downloads, too large, firmware without video
   downloads). The backend checks S3 before it marks the video `available`; the
   app then gets a `videoUrl` with the recording.

### Hub schedule

`PUT /v1/hubs/{hubId}/schedule` with `{"cameraPlan": "05:00-09:00=30,*=120",
"checkinIntervalS": 900}` replaces the schedule set in the app for a hub the user
is linked to. `null` or a missing field hands that setting back to the hub. The
plan is validated and normalized like on the hub (time windows with an interval
in minutes, `*` for the rest of the day, `off` for no reads); check-in intervals
are 300–86400 seconds. `"powerSetting": "auto" | "mains" | "battery"` (#197)
sets the hub's `power` setting (`docs/modes.md`); the hub stores it if its board can
use it, and it applies from the hub's next start. The hub takes the change at its
next check-in.

`serverTime` lets the hub set its clock (and the camera's `utcTime`).

## Development

```bash
cd backend
npm install
npm test             # Vitest, uses an in-memory store
npm run lint && npm run typecheck && npm run format:check
sam validate --lint && sam build
```

## One-time AWS setup

This works in an **AWS project** (the new AWS sign-up, where AWS manages the
organization policies) as well as in a classic account. Projects do not allow
GitHub's OIDC identity provider, so GitHub Actions deploys with the access key of
an IAM user that may only deploy this stack.

Prerequisites: AWS CLI with credentials for your project or account, in the
project's home Region (AWS assigns it, e.g. `eu-central-1` or `eu-north-1`;
check AWS Settings → Projects). Calls to other Regions are denied there. Set
the GitHub variable `AWS_REGION` if it is not `eu-central-1`.

1. **Bootstrap** the deployment resources: artifact bucket, CloudFormation
   execution role limited to `trailcamhub-*` resources, and the deploy user:

   ```bash
   aws cloudformation deploy --stack-name trailcamhub-github-deploy \
     --template-file bootstrap/github-deploy.yaml --capabilities CAPABILITY_IAM
   aws cloudformation describe-stacks --stack-name trailcamhub-github-deploy \
     --query 'Stacks[0].Outputs'
   ```

   When `bootstrap/github-deploy.yaml` changes, run the same `deploy` command
   again; GitHub Actions cannot update this stack itself. Outputs, access key and
   repository settings stay the same.

2. **Access key** for the deploy user (`DeployUserName` from the outputs):

   ```bash
   aws iam create-access-key --user-name <DeployUserName>
   ```

3. In GitHub (Settings → Secrets and variables → Actions) set:

   | Kind     | Name                                   | Value                                      |
   | -------- | -------------------------------------- | ------------------------------------------ |
   | Secret   | `AWS_ACCESS_KEY_ID`                    | `AccessKeyId` from step 2                  |
   | Secret   | `AWS_SECRET_ACCESS_KEY`                | `SecretAccessKey` from step 2              |
   | Variable | `AWS_SAM_ARTIFACT_BUCKET`              | `ArtifactBucketName` output                |
   | Variable | `AWS_CFN_EXECUTION_ROLE_ARN`           | `CloudFormationExecutionRoleArn` output    |
   | Variable | `AWS_REGION` (optional)                | Home Region if not `eu-central-1`          |
   | Variable | `TRAILCAMHUB_ADMIN_SIGN_IN` (optional) | `true`: admins sign in with Cognito (#552) |

   Then run the **Backend** workflow on `main` (Actions → Backend → Run workflow)
   or push a change under `backend/`. The job summary shows the API URL; set it as
   the variable `TRAILCAMHUB_API_BASE_URL` so the gallery app uses the backend
   instead of demo data.

The access key can only create and run change sets for the `trailcamhub` stack;
everything else happens through the execution role. Rotate it from time to time
(`aws iam create-access-key`, update the secrets, `aws iam delete-access-key`).

4. **Register a hub** and link users to it:

   ```bash
   npm run register-hub -- --hub garden-hub --name Garden --user <userId>
   ```

   `<userId>` is the id of a gallery app user (see [Gallery users](#gallery-users-259)).

   The script runs the registration inside the backend's Lambda function
   (`aws lambda invoke`), because AWS projects deny people direct access to
   DynamoDB data while the function may still use its table. It needs the AWS
   CLI with credentials for the account; `--stack` (default `trailcamhub`) or
   `--function` selects the function.

   The printed hub key goes onto the hub (web installer → Device setup → Device
   key). Cameras need no registration: they appear when the hub first reports
   them. Add family members with `--user <id>`
   (repeatable); `--rotate-key` issues a new key.

   Admin tasks are only reachable by invoking the function directly; requests
   through the Function URL never trigger them.

## Mail about faults (#265)

The admin view lists every fault of the hubs and cameras. In addition the
operator gets a mail when a fault **appears**, so a silent hub does not go
unnoticed. End users are mailed only if the admin set an address for them
(next section).

- A function runs every 30 minutes (`FaultMailFunction`, `src/fault-mail.ts`),
  looks at every hub with the same rules as the admin view and sends **one mail
  with the new faults**. A fault that lasts is not mailed again; if it ends and
  comes back, it is. If sending fails, the next run tries again.
- Mailed: hub never seen or silent, hub battery critical, camera battery low or
  critical, SD card missing or full, failed requests, firmware went back or the
  update failed or was rolled back, camera not read. Early warnings (hub battery
  low, SD card nearly full, low memory) stay in the admin view.
- The mail goes through Amazon SES. The first run after switching it on mails
  all faults that exist at that moment.

Set up once:

1. In SES (same Region as the stack), verify the sender address (Verified
   identities → Create identity → Email address, then click the link in the
   mail). A new SES account is in the sandbox: it only sends to verified
   addresses, so verify the recipient too (the same address is fine).
2. Add the GitHub secret `FAULT_MAIL_FROM` (the sender address). Optionally
   `FAULT_MAIL_TO` for another recipient; without it the mail goes to the sender
   address. Without `FAULT_MAIL_FROM` the function is not deployed at all.
3. Run the `deploy` command of the bootstrap stack again (see above): the
   deploy role needs permission for the schedule. Then deploy the backend.

The address is a CloudFormation parameter with `NoEcho` and an environment
variable of the function; it is not in the repository.

### Mail to end users (#445)

A user with a mail address gets a short German mail about **their own hubs**,
in the same 30-minute run (`src/user-mail.ts`, sender `FAULT_MAIL_FROM`):

- hub has not checked in, and one mail when it is back (switch `hubSilent`),
- a camera was not read for a day although the hub checks in (`cameraNotRead`),
- hub or camera battery critical (`battery`).

A silent hub is mailed to users only **2 hours** after the check-in it planned
(the operator gets it after 30 minutes), so a slow modem attach is no mail.
Once per fault and user; one mail per user and run; the "back again" mail comes
once. If sending fails, the next run tries again. Quiet hours need nothing
extra: the last check-in before the night reports the next one.

The **admin** sets the address, the user cannot (no confirmation flow):

```bash
npm run add-user -- --user <userId> --email opa@example.org          # all notices on
npm run add-user -- --user <userId> --notify hubSilent,battery       # only these
npm run add-user -- --user <userId> --no-email                       # no more mail
```

In the SES sandbox every recipient must be verified. For users outside the team
SES needs production access (request in the AWS console, once). Unsubscribe
links and mail addresses set by the users themselves are not built; the admin
removes the address with `--no-email`.

## Share links (#444)

A user can share one recording with someone who has no app token: the viewer's
**Teilen** button creates a link for 1, 7 or 30 days, picture or (if it is in
the cloud) video. Nothing else of the account is visible behind it.

- The link is `<API URL>/v1/s/<token>`. The token is 128 random bits; only its
  SHA-256 is stored (`SHARE#<hash>` and `USER#<id>` / `SHARE#…`, with `ttl` a day
  after it expires). A presigned S3 URL cannot be the link: it stops working when
  the function's temporary credentials expire. The page therefore signs a fresh
  15-minute (picture) or 60-minute (video) URL at every visit.
- The page shows the recording and the camera's time. Hub name and camera name
  are **not** shown unless the user ticks "Namen der Kamera zeigen" (a name like
  "Waldrand" can give away where the camera hangs). Headers: `private, no-store`,
  `no-referrer`, `noindex`, and a CSP that allows only the bucket's picture or video.
- Unknown, malformed, expired and revoked tokens all answer the same 410 page.
  A link also ends when the recording is gone from the backend (deleted on the
  camera and confirmed) or the video is not available any more.
- Per user at most 50 active links (429 above that). Creating and revoking are
  written to the admin audit log (`shareCreated`, `shareRevoked`).
- Revoking is a POST, because the Function URL's CORS allows only GET and POST.
- No rate limit on `GET /v1/s/*`: Function URLs have none, and a 128-bit token
  cannot be guessed. Limit the function's concurrency in the console if you want
  a cap on abuse of a leaked link.
- Decision 24.11.: validity 1, 7 or 30 days, no "until revoked", no admin switch.
  Albums (several recordings per link) and passwords are not built.

## Costs

Lambda, DynamoDB (provisioned 5/5) and outbound traffic stay within the AWS
always-free allowances at this scale. S3 storage is billed normally (cents per
month for thumbnails). In an AWS project the spend limit caps the costs: close to
the limit, AWS blocks new resources and Lambda function URL calls instead of
billing more. In a classic account, set an AWS Budgets alert. The fault mails
(SES) cost $0.10 per 1,000 mails, so cents per year.

## Not yet included

Video upload from the hub and an OTA manifest.

## Found cameras (#296, #297)

A hub with new firmware reports the cameras it heard in its BLE scan
(`discovered`: BLE address, advertised name, RSSI, time) and the BLE address
of every camera it read (`cameras[].bleAddress`). The backend keeps them per
hub as `HUB#<id>` / `BLE#<address>` with a state:

- **new**: heard, not decided yet; the gallery offers to take it in.
- **approved**: the hub may read it. A camera read before any decision is
  approved, so existing cameras keep working after the update.
- **excluded**: the user stopped reading it; a later read does not change
  that, but the user can approve it again at any time.

Every user linked to the hub may decide (`POST …/found-cameras/{address}`).
A name given before the first read becomes the camera's name then. A hub that
reports BLE addresses gets `approvedCameras` (BLE addresses) in the check-in
response; firmware that reads only these follows in #299. Older hubs get no
list and read every camera.
