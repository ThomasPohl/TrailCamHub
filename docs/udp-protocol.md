# UDP protocol reference (PPPP/CS2 + ARTEMIS)

**Updated:** 2026-10-27
**Scope:** General reference for the camera's UDP wire protocol: the reliable-UDP
transport (PPPP/CS2, "Tutk"), the ARTEMIS application layer on top of it, the command
set, and the session lifecycle.

This document describes protocol *structure* only. The encryption of the JSON command
bodies is covered separately in [`protocol-analysis.md`](protocol-analysis.md); this
reference treats the encrypted body as an opaque Base64 blob.

> Facts below are marked **[verified]** when confirmed against our own TC100 captures
> and implementation, and **[tentative]** when taken from reference material and not yet
> independently confirmed.

---

## 1. Protocol stack

```
UDP datagram
└─ PPPP/CS2 reliable-UDP frame      (magic 0xF1, type, length)
   └─ ARTEMIS header                (20 bytes, carried as RUDP DATA payload)
      └─ Base64( AES-128-CBC( JSON command ) ) + 0x00
```

The camera listens on UDP (discovery is observed on port 40611). A single UDP socket
carries the whole session.

---

## 2. PPPP/CS2 frame

Every packet begins with the magic byte `0xF1`, followed by a 1-byte type and a 16-bit
big-endian length. **[verified]**

| Type byte | Name | Meaning |
|---|---|---|
| `0x30` | `LAN_SEARCH` | the app's broadcast search (port 32108, §2.3) |
| `0x41` | `DISCOVERY_REQUEST` | LBCS discovery probe |
| `0x42` | `DISCOVERY_REPLY` | discovery answer from the camera |
| `0x43` | — | the camera's address, to the app (§2.3) |
| `0xD0` | `DATA` | reliable data (carries the ARTEMIS payload) |
| `0xD1` | `DATA_ACK` | acknowledgement of DATA |
| `0xE0` | `ALIVE` | transport keep-alive (from camera) |
| `0xE1` | `ALIVE_ACK` | answer to ALIVE |
| `0xF0` | `CLOSE` | camera ends the session |
| `0xF9` | `PRE_LOGIN` | encryption-init handshake (see §7) |

### 2.1 Control frames
ALIVE / ALIVE_ACK / CLOSE are 4-byte frames with no payload: `F1 <type> 00 00`.
The camera's ALIVE **must** be answered with ALIVE_ACK, or the camera sends CLOSE.
**[verified]**

### 2.2 Reliable DATA/ACK framing ("DRW")
DATA and ACK use an 8-byte header: **[verified]**

```
F1 <D0|D1> <length:2 BE> D1 <channel=0> <word:2 BE> <payload...>
          └ length = bytes after the length field (header remainder + payload)
```

- For **DATA** (`0xD0`), `word` is the per-session packet **index**.
- For **ACK** (`0xD1`), `word` is the **count** of acknowledged indices, which follow
  as the payload. A single-index ACK is `F1 D1 00 06 D1 00 00 01 <index:2>`.

### 2.3 Discovery (LBCS)
A fixed 24-byte probe; the camera replies with a `0x42` frame. **[verified]**

```
F1 41 00 14 4C 42 43 53 00 00 00 00 00 00 00 00 43 43 43 4A 4A 00 00 00
            └ "LBCS"                             └ "CCCJJ"
```

**Origin of the constants (#51).** Checked against all 23 pcaps of
[pwnb0t/trailcam-automation](https://github.com/pwnb0t/trailcam-automation)
(TrailCam Go app 2.5.6 and a Python script, a MAXDONE camera of the same family):

- **Device ID.** The probe is byte-for-byte the same in all 96 discovery requests. It is
  the CS2/PPPP device ID `LBCS-000000-CCCJJ`, and the camera itself sends `0x41` and
  `0x43` packets carrying the same ID to the phone. The MAXDONE camera and our TC100
  have the same ID, so it is a fixed ID of this camera family, not a serial number.
- **PRE_LOGIN (`0xF9`).** The app sends no `0xF9` to the camera at all. It sends one
  `0xF9` of 84 bytes to each of three CS2 P2P servers (`119.23.219.190`,
  `47.52.46.203`, `121.43.173.0`, UDP port 32100); its first 23 bytes are always
  `0c cb 9a 2b … c9 d1 aa`, the next five differ per app session. The hub's 28-byte
  "static header" is the start of one of these server packets, taken over by
  pi_trailcam. In the captures the camera sends its first DATA packet (`F1 D0 00 07
  D1 00 00 00 "ACK"`) about 0.3–0.5 s after discovery on its own, without any
  PRE_LOGIN. The hub still sends PRE_LOGIN by default, because that is the flow verified
  on hardware; `CONFIG_CAMERA_SEND_PRELOGIN` switches it off for a test.

**The app's LAN search (#122).** Before the probe, the app broadcasts `F1 30 00 00`
to UDP port 32108 (to `192.168.43.255` and `255.255.255.255`). The camera answers from
port 40611 with a `0x41` carrying the device ID (the same 24 bytes as the probe); the
app then sends the probe to that address, and the camera answers with `0x43` packets
(device ID, then `00 02`, port and IPv4 address byte-swapped, 16 zero bytes) and the
`0x42`, then its first DATA. The hub skips the search and sends the probe to the
gateway directly. The camera mock answers both flows.

---

## 3. Reliability layer

The transport is a sliding-window reliable-UDP scheme implemented in
`components/camera_link/pppp_session`. **[verified]**

- DATA packets are numbered per session; indices restart at 0 on `reset()` in both
  directions.
- Up to **4** DATA packets may be outstanding (unacknowledged) at once.
- Each unacknowledged DATA is **retransmitted every 800 ms** until its ACK arrives.
- Received DATA is acknowledged immediately; duplicates (index not ahead of the next
  expected index, using a wrap-around `< 0x8000` comparison) are re-acknowledged but
  not re-delivered.
- ALIVE is answered with ALIVE_ACK; CLOSE and repeated discovery replies are reported
  to the caller.

This layer is free of ESP-IDF dependencies and is unit-tested on the host.

---

## 4. ARTEMIS application layer

An ARTEMIS message is the payload of a DATA frame. Its 20-byte header is: **[verified]**

| Offset | Field | Size | Encoding | Value |
|---|---|---|---|---|
| 0x00 | Signature | 8 | ASCII | `"ARTEMIS\0"` (`41 52 54 45 4D 49 53 00`) |
| 0x08 | MsgType | 4 | uint32 LE | `2` = request, `3` = response |
| 0x0C | AppSeq | 4 | uint32 LE | application sequence counter |
| 0x10 | PayloadLen | 4 | uint32 LE | bytes that follow: Base64 + NUL + zero padding |

After the header comes a **Base64** string terminated by `\x00` and then zero-padded;
`PayloadLen` counts all of it, so the Base64 ends at the first NUL. It decodes (as
**AES-128-CBC**, zero IV) to a NUL-terminated JSON object. The key and cipher parameters
are documented in [`protocol-analysis.md`](protocol-analysis.md).

---

## 5. Command set

Commands are JSON objects distinguished by `cmdId`. After login, every command carries
the numeric session `token` returned by the login response. **[verified]** (command
IDs and shapes confirmed against captured app logs)

| cmdId | Name | Direction | Notes |
|---|---|---|---|
| 0 | LOGIN | C→D | once per session |
| 258 | START_AV | C→D | start audio/video stream |
| 259 | STOP_AV | C→D | stop stream |
| 512 | GET_DEV_INFO | C→D | device/firmware/battery/SD info |
| 513 | SET_DEV_PARAM | C→D | changes settings; carries only the changed fields (seen on firmware 2.3.0.3), see [`camera-settings.md`](camera-settings.md) |
| 518 | FORMAT_SD_CARD | C→D | erases the card (seen on firmware 2.2.5.9), see [`camera-media-delete.md`](camera-media-delete.md) |
| 525 | HEARTBEAT | C→D | keep-alive, ~every 3 s, fire-and-forget |
| 641 | TRIGGER_SNAP | C→D | takes a photo (seen on firmware 2.2.5.9) |
| 643 / 644 | TRIGGER_RECORD / STOP_RECORD | C→D | starts / stops a video (seen on firmware 2.2.5.9) |
| 768 | GET_MEDIA_LIST | C→D | list stored media |
| 772 | GET_THUMBNAIL | C→D | media thumbnails |
| 773 | DELETE_MEDIA | C→D | deletes one file (seen on firmware 2.2.5.9), see [`camera-media-delete.md`](camera-media-delete.md) |
| 774 | DELETE_MEDIA_ALL | C→D | no effect and no answer on firmware 2.2.5.9 |

The login, device-info and media-list exchanges below are **[verified on hardware]**
(TC100, firmware 2.3.0.3, model "Wi-Fi TrailCam" / `LUTRANSTRA`).

### 5.1 Login (cmdId 0)
Request (decrypted):
```json
{"cmdId":0,"usrName":"admin","password":"admin","needVideo":0,"needAudio":0,"utcTime":<unix>,"supportHeartBeat":true}
```
Response:
```json
{"cmdId":0,"result":0,"token":<number>,"bat_percent":<n>,"errorMsg":"Success"}
```
`result:0` means success; the numeric `token` must be included in every later command.

### 5.2 Command ordering (important)
The camera is sensitive to *when* and *how* commands are sent:
- Send the first command only after the session has **settled** — in practice after a
  heartbeat has been acknowledged. A command fired immediately on the login response (while
  the camera is still retransmitting it) makes the camera stop responding.
- As the app does, request **device info (512) first**, then the media list (768).
- Commands carry the token: `{"cmdId":<id>,...,"token":<number>}`.

### 5.3 Device info (cmdId 512)
Request: `{"cmdId":512,"token":<number>}`. The response is a large JSON object (a few KB,
fragmented — see §5.6) with device identity and state: `devId`, `fwVerName`, `modelName`,
`subModelName`, `productId`, `batPercent`, `sdTotalMB`, `sdFreeMB`, a `capability` object,
`result:0`, etc. All settings it reports, their values and the `capability`
object are listed in [`camera-settings.md`](camera-settings.md).

The response also carries the camera's screen unlock code in cleartext
(`secureCodeOnOff`, `secureCode0` … `secureCode3`). The firmware never logs it:
`json_redact()` replaces those values (and anything named like a password) with
`"***"` before a camera answer is logged, and answers longer than 200 bytes are
logged in full only at DEBUG. These fields are not stored in `camera.json` and not
sent to any destination.

### 5.4 Media list (cmdId 768)
Request — the paging parameters are **required**, or the camera does not answer:
```json
{"cmdId":768,"itemCntPerPage":45,"pageNo":0,"token":<number>}
```
Response:
```json
{"mediaFiles":[{"fileType":0,"mediaDirNum":100,"mediaNum":36,"durationMs":0,
                "mediaId":4136037234,"mediaTime":1766505692}, …],
 "cnt":<n>,"pageNo":0,"getMediaListRet":0,"errorMsg":"Success","result":0,"cmdId":768}
```
Per entry: `fileType` (0 and 2 appear paired per capture — photo/video), `mediaDirNum`
+ `mediaNum` address the file (DCIM dir 100), `mediaId` is a 32-bit id for later
download/thumbnail, `mediaTime` is a Unix timestamp (unreliable while the camera clock
is unset). Page with `pageNo`.

Paging: the list is sorted newest first (descending `mediaNum`). A page holds up to
`itemCntPerPage` (45) entries; `cnt` is the number of entries on that page, not a total,
and no total is reported. A page past the end is empty with `result` 0, so the list
ends with a page of fewer than 45 entries. A scan reads the pages in order until then,
or until `CAMERA_MEDIA_LIST_MAX_PAGES` (default 20) pages were read, and merges each
page into the catalog; thumbnails and downloads are then fetched newest first.
Other models may report `hasMore` and `totalCount` (§9).

### 5.5 Heartbeat (cmdId 525)
Minimal body `{"cmdId":525}`, sent roughly every 3 seconds. The application sequence for
heartbeats starts at `0x10001`. The firmware currently replays a precomputed heartbeat
frame rather than encrypting one at runtime.

### 5.6 Large responses (fragmentation) **[verified on hardware]**
Large results (device info, media list) are split across several DRW DATA frames of
~1 KB with consecutive indices. Only the **first** fragment carries the 20-byte ARTEMIS
header; the rest are raw continuation. Concatenating the DATA payloads and reading the
header's `PayloadLen` (total Base64 + NUL + padding) reassembles the whole message, which
is then decoded as one unit. Each fragment is individually acknowledged. A datagram can be
~1.6 KB, so the receive path must not assume a small MTU.

### 5.7 Records the camera sends on its own (bulk subtype `0x06`) **[seen on hardware; meaning tentative, §9]**
Media arrive on the bulk channel (DRW frames with a non-zero subtype): `0x02` video
stream, `0x03` photo, `0x04` thumbnail. During a scan on 2026-11-15 a TC100 also sent
records on subtype `0x06` that the hub had not asked for: one frame each, an ARTEMIS
header with version 9, a type counting up from 1 and 25 or 26 payload bytes, one every 2
to 40 seconds for four minutes, starting right after a thumbnail request (cmdId 772).
The camera repeats a frame until it is acknowledged. According to huntcam, channel 6
carries the camera's events (msgId 9, plain JSON with an `evtId`, §9), which fits
version 9 and the short payloads; not yet checked against a logged frame.

The hub acknowledges such frames and otherwise ignores them
(`bulk_side_channel.hpp`): they are neither requested media nor progress of the
session. Until they are understood it logs each frame once with its content
(`BULK side channel 0x06 seq ...`, followed by a hex dump).

---

## 6. Session lifecycle

Driven by the session state machine
(`components/session_controller/session_fsm`): **[verified]**

```
idle → ble_activation → wifi_join → session → (backoff → …)
```

Within the UDP session (**verified on hardware**):

```
Discovery (LBCS) → PRE_LOGIN (0xF9, probably not needed, §2.3) → camera "ACK" DATA → ARTEMIS login (cmdId 0)
→ Magic1/Magic2 → heartbeats → login response (token)
→ [settle: wait for a heartbeat ACK] → device info (512) → media list (768)
```

---

## 7. Login handshake and timing

This flow is **verified on hardware** (the earlier belief, from reference captures, that
the genuine client skips the UDP `PRE_LOGIN` did not match our camera — the firmware's
PRE_LOGIN flow works). Notes that matter for a reliable session:

- After discovery, a short stabilization pause helps the camera leave discovery mode
  before login.
- Two "magic" ACK-shaped frames (`Magic1`, `Magic2`) are sent around login with fixed
  bytes; their exact purpose is not fully understood but the sequence works.
- **Settle before commanding:** send the first application command only after a heartbeat
  has been acknowledged. Commanding immediately (while the camera still retransmits the
  login response) makes the camera stop responding.
- **Device info before media list**, and `768` only with its paging parameters (§5.4).
- The camera retransmits unacknowledged DATA (including each response fragment) until it
  is acknowledged, so every received DATA/fragment must be ACKed promptly.

---

## 8. Sources

- Own implementation: `components/camera_link/` (framing, reliable-UDP session),
  `components/session_controller/` (lifecycle).
- Own TC100 captures (framing, discovery, ALIVE, heartbeat).
- Public `pi_trailcam` project (command IDs, login choreography, timing observations).
- Public [`renaudallard/huntcam`](https://github.com/renaudallard/huntcam)
  (`docs/arlink-protocol.md`), see §9.

---

## 9. Notes from huntcam **[tentative]** (#513)

[huntcam](https://github.com/renaudallard/huntcam) is an Android app (BSD-2-Clause)
whose TrailCam Go driver speaks this protocol. Its notes come from a decompilation of
TrailCam Go 2.10.12 and were checked against one camera, a WOLFANG WT09. Everything in
this section is **[tentative]** until seen on our own hardware.

huntcam counts the offsets of binary headers from the start of the ARTEMIS header; ours
count from the end of it. Subtract 20 to compare. With that, its playback header
(0x80 bytes) and thumbnail header (0x5C bytes) match ours field by field
([`video-download.md`](video-download.md), `media_transfer.hpp`).

**Matches what we have:** BLE frame `13 57` + message ID (u16 LE) + body length
(u32 LE, at most 512), no checksum and no encryption; LAN search and punch (§2.3);
device ID `LBCS-000000-CCCJJ`; no PPPP-level key on Wi-Fi cameras; the ARTEMIS header;
command and media encryption; login, token and heartbeat 525 every 3 s; 513 with only the
changed fields; the command IDs of §5 and [`video-download.md`](video-download.md).

**BLE advertising and answer.** Manufacturer ID `0x1987`; bytes 0–5 are the MAC, bytes
6–7 a big-endian product ID, where 4096 and above means a cellular model. The Wi-Fi
answer's `ret`: 0 success, −1 battery too low, −2 Wi-Fi failed, −4 powered off. The app
retries once after 20 s and does not retry after a refusal. The hub logs `ret` but does
not tell the codes apart yet.

**Bulk channels.** The DRW channel byte (our "subtype") is: 0 JSON commands and answers
(ARTEMIS msgId 2/3), 1 live frames (msgId 0), 2 playback frames (msgId 4), 3 file
downloads (msgId 5), 4 thumbnails (msgId 8), 6 **events** (msgId 9). That would explain
§5.7: event records are plain NUL-terminated JSON, not Base64, keyed by `evtId`:

| `evtId` | Meaning |
|---|---|
| 2 | battery percent |
| 3 | camera powers off soon |
| 4 | battery low |
| 6 | firmware update progress |
| 100, 101 | PTZ at its limit, calibration done |

**Download header (channel 3).** After the ARTEMIS header: `mediaId` at 0x30, chunk
count at 0x34 and chunk index at 0x35 (one byte each). The firmware reads only dir/num of
it so far.

**Media list paging.** 768 takes a `queryType` (LIST, CATEGORY_OVERVIEW,
CATEGORY_OVERVIEW_ALL, CATEGORY_HOURLY) and optional filters; without one it lists. The
app ends paging by `hasMore` if present, else by `totalCount`, else when a page comes back
short (§5.4). The WT09 sends neither field, as our TC100.

**Other commands** (not used by the hub):

| cmdId | Meaning |
|---|---|
| 256 / 257 | talk start / stop |
| 260 / 261 | live audio start / stop (no answer from a WT09) |
| 523 | change the live stream type |
| 1025 / 1026 | motor (PTZ) and 360° snapshot |
| 1293 / 1294 | camera firmware update start / abort; image chunks on PPPP channel 1 as msgId 10 (not run on hardware by huntcam either) |

**Timing.** The app acknowledges every DRW within 10 ms or when 17 are pending, sends
ALIVE after 1 s without traffic and treats about 7 s of silence as the end of the session.
It gives up on a login after 15 s and sends no `PRE_LOGIN` (§2.3).

**Settings.** `recordDuration` has model-specific limits (for example 5 when
`customName` is `FuKe`); booleans such as `osdInfoEnable` are written as 0/1.
