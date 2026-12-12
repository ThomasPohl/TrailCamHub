# Camera protocol reference

The wire protocol of the cameras of the TrailCam Go app (TC100 and its family), from
the BLE wake-up to the JSON commands, in the order a session uses it. This is the one
page for wire facts; the other pages describe behaviour and implementation and link
here:

| Topic | Page |
|---|---|
| Encryption keys and the evidence for them | [`protocol-analysis.md`](protocol-analysis.md) |
| Settings in 512 / 513, `capability` | [`camera-settings.md`](camera-settings.md) |
| Video download by playback, MP4 | [`video-download.md`](video-download.md) |
| Deleting and formatting (773, 518, 774), tests | [`camera-media-delete.md`](camera-media-delete.md) |
| Actions from the front ends (641, 643/644, 773, 518, 513) | [`camera-actions.md`](camera-actions.md) |
| Media identity (`mediaId`, `dir`/`num`) | [`media-identity.md`](media-identity.md) |
| Camera clock and media times | [`clock.md`](clock.md) |
| Which cameras were tried | [`guide/compatibility.md`](guide/compatibility.md) |

**Status markers.** **[verified]**: seen on our own camera (TC100, firmware 2.2.5.9 or
2.3.0.3) or in our implementation against it. **[captures]**: from public captures of the
same family (PH970S, MAXDONE, KJK230), not repeated on our camera. **[tentative]**: from
reference material only, mostly [huntcam](https://github.com/renaudallard/huntcam)
(a decompilation of TrailCam Go 2.10.12, checked on a WOLFANG WT09, #513).

**Offsets.** Offsets in binary headers count from the end of the 20-byte ARTEMIS header
(§4), as the firmware reads them. huntcam counts from its start: add 20 to compare.

---

## 1. Overview

```
BLE (service 0x8801)          wake the camera, get its Wi-Fi credentials   §2
Wi-Fi (camera's own AP)       join TrailCam_XXXX                           §3
UDP: PPPP/CS2 frame           magic 0xF1, type, length; reliable DRW       §4
  └─ ARTEMIS header           20 bytes, per DRW channel                    §5
     ├─ channel 0: Base64(AES-128-CBC(JSON)) + NUL   commands              §6, §7
     └─ channels 2–6: binary records                 media, events         §7.7, §8
```

A session: BLE wake-up → Wi-Fi join → discovery → (PRE_LOGIN) → login (token) →
heartbeats → device info (512) → media list (768) → thumbnails (772) → photo downloads
(1285) → video playback (769/770) → actions → CLOSE. Order and timing rules are in §9.

---

## 2. BLE

### 2.1 Advertising

Status: **[captures]**, unless marked otherwise.

Captured advertisement of a TC100-family camera (31 bytes, from the app's btsnoop log in
pwnb0t/trailcam-automation; the camera mock sends it byte for byte):

```
02 01 06                      flags
03 03 01 88                   16-bit service UUID 0x8801
0b ff 87 19 <MAC:6> 00 68     manufacturer data: ID 0x1987, MAC, product ID
0b 09 "TC100_0CFB"            complete name: model and the last two MAC bytes
```

The product ID is big-endian (`00 68` = 104); IDs of 4096 and above mark a cellular model
**[tentative]**. The Wi-Fi SSID cannot be predicted from the BLE name **[verified]**.

### 2.2 Service and frames

Status: **[verified]**, unless marked otherwise.

Service `0x8801` (full UUID `00008801-0000-1000-8000-00805f9b34fb`); write characteristic
`0x0002` (with response), notify characteristic `0x0003`.

Frames in both directions: `13 57`, message ID (u16 LE), body length (u32 LE), body. No
checksum, no encryption; bodies of at most 512 bytes **[tentative]**. Notifications are at
most 20 bytes and are reassembled by the length.

### 2.3 Wake-up and Wi-Fi credentials

- **The hub** writes ASCII `BT_KEY_ON` (`42 54 5F 4B 45 59 5F 4F 4E`) to `0x0002`
  (`CONFIG_CAMERA_WIFI_ENABLE_PAYLOAD_HEX`) **[verified]**.
- **The app** writes message 1 without a body (`13 57 01 00 00 00 00 00`, zero-padded to
  20 bytes) **[captures]**. The camera mock accepts both.

About 7 s later **[tentative]** the camera notifies message 1 with the credentials in
cleartext **[verified]**:

```json
{"ret":0,"ssid":"TrailCam_897B","bssid":"…","pwd":"…"}
```

`ret`: 0 success; −1 battery too low, −2 Wi-Fi failed, −4 powered off **[tentative]**.
The app waits 20 s and tries once more, then falls back to credentials cached from an
earlier connection; huntcam does the same but does not retry after a refusal
**[tentative]**. The hub (#517): −1 and −4 end this camera for the cycle without a retry
(camera result `battery-low` / `powered-off`, in `status`, the console event and the
installer); −2 is retried after the retry delay like a camera that did not answer; any
other code runs into the activation timeout as before. Whether a refusal carries more
fields than `ret` is not known. Credentials stay in RAM and are never logged or stored.

By default the hub then releases BLE (`CONFIG_CAMERA_BLE_RELEASE_AFTER_ACTIVATION`) to
free its memory for the session; the camera keeps its access point up **[verified]**.

---

## 3. Wi-Fi

The camera opens a WPA2 access point `TrailCam_XXXX` with the SSID and passphrase from
§2.3; the camera is `192.168.43.1` **[verified]**. The hub switches Wi-Fi power save off
while it is connected to the camera, because acknowledging a fast stream in modem sleep
runs out of TX buffers ([`video-download.md`](video-download.md)).

---

## 4. PPPP/CS2 transport

### 4.1 Frame

Every datagram starts with `0xF1`, a type byte and a 16-bit big-endian length of the rest
**[verified]**. One UDP socket carries the whole session; the hub uses local port `35281`.

| Type | Name | Direction | Meaning |
|---|---|---|---|
| `0x30` | `LAN_SEARCH` | app → broadcast | the app's search, UDP port 32108 (§4.4) |
| `0x41` | `PUNCH_PKT` | both | LBCS discovery probe (`discovery_request` in the code) / the camera's answer to a search |
| `0x42` | `P2P_RDY` | camera → client | discovery answer (`discovery_reply`) |
| `0x43` | — | camera → app | the camera's address (§4.4) |
| `0xD0` | `DRW` | both | reliable data (§4.2) |
| `0xD1` | `DRW_ACK` | both | acknowledgement of DRW |
| `0xE0` | `ALIVE` | both | keep-alive |
| `0xE1` | `ALIVE_ACK` | both | answer to ALIVE |
| `0xF0` | `CLOSE` | both | end of the session |
| `0xF9` | `PRE_LOGIN` | hub → camera | sent by the hub only (§4.5) |

ALIVE, ALIVE_ACK and CLOSE are 4-byte frames: `F1 <type> 00 00`. The camera's ALIVE
**must** be answered, or it sends CLOSE **[verified]**. A `0x42` without the `LBCS` marker
is not discovery.

### 4.2 DRW and DRW_ACK

Status: **[verified]**, unless marked otherwise.

```
F1 D0 <len:2 BE> D1 <channel> <seq:2 BE> <payload, up to 1024 bytes>
F1 D1 <len:2 BE> D1 <channel> <count:2 BE> <seq:2 BE> × count
```

- `channel` (0–7) selects the stream (§5). Older pages and some code call it "subtype".
- `seq` counts per channel and direction from 0 and wraps at 16 bits; comparisons use the
  `< 0x8000` rule. On the bulk channels it runs on across records; a record starts at the
  frame that carries its ARTEMIS header.
- Answers of a few KB come in DRW frames of about 1 KB with consecutive sequences, each
  acknowledged on its own. A datagram can be about 1.6 KB, so the receive buffer must
  not assume a small MTU **[verified]**.
- A DRW_ACK lists `count` sequences, up to 82 per packet **[tentative]**. A single ACK is
  `F1 D1 00 06 D1 <ch> 00 01 <seq:2>`.

### 4.3 Reliability

The camera resends every DRW until it is acknowledged (about 70 ms on the command channel
**[captures]**), so every frame, including each fragment of a response, must be
acknowledged promptly; duplicates are acknowledged again but not delivered twice
**[verified]**.

| | Hub (`pppp_session`, `camera_link`) | TrailCam Go app **[tentative]** |
|---|---|---|
| Command channel | at most 4 DRW outstanding, resent every 800 ms | – |
| ACK of received DRW | at once on channel 0; bulk: one ACK per 4 frames or after 10 ms, listing the last 16 sequences ([`video-download.md`](video-download.md)) | within 10 ms or when 17 are pending |
| ALIVE | answers the camera's | sends one after 1 s without traffic |
| End | idle and stall timeouts (Kconfig "Session") | about 7 s of silence |

### 4.4 Finding the camera

**The hub** sends the LBCS probe straight to the gateway, on ports `40611` and `3333`;
the source port of the answer is the camera's **[verified]**:

```
F1 41 00 14 4C 42 43 53 00 00 00 00 00 00 00 00 43 43 43 4A 4A 00 00 00
            └ "LBCS"                             └ "CCCJJ"
```

The camera answers with `0x42` and then its first DRW on channel 0,
`F1 D0 00 07 D1 00 00 00 "ACK"` **[verified]**. In the captures that DRW comes 0.3–0.5 s
after discovery on its own, without any PRE_LOGIN **[captures]**.

**The app** first broadcasts `F1 30 00 00` to port 32108 (on `192.168.43.255` and
`255.255.255.255`, every 100 ms). The camera answers from port 40611 with `0x41` carrying
its device ID; the app sends the probe to that address; the camera answers with `0x43`
(device ID, `00 02`, port and IPv4 address byte-swapped, 16 zero bytes), `0x42` and its
first DRW **[captures]**. The camera mock answers both flows.

The probe's 20-byte payload is the CS2 device ID `LBCS-000000-CCCJJ` (prefix, serial
u32 BE, check code). It is the same in all 96 probes of the 23 pcaps of
pwnb0t/trailcam-automation and for MAXDONE and TC100: a fixed ID of the family, not a
serial number **[captures]**. Wi-Fi cameras use no P2P key at this layer **[tentative]**.

### 4.5 PRE_LOGIN (`0xF9`)

What is known, in one place:

- **The app never sends `0xF9` to the camera.** It sends one 84-byte `0xF9` to each of
  three CS2 P2P servers (`119.23.219.190`, `47.52.46.203`, `121.43.173.0`, UDP port
  32100); the first 23 bytes are always `0c cb 9a 2b … c9 d1 aa`, the next five differ per
  session **[captures]** (#51). huntcam does not send it either **[tentative]**.
- **The hub sends one by default** after discovery: a 28-byte header (the start of such a
  server packet, taken over from pi_trailcam) and `{"utcTime":<n>,"nonce":"<hex>"}`,
  PKCS#7-padded and encrypted with AES-128-ECB under the bootstrap key
  (`camera_prelogin`, [`protocol-analysis.md`](protocol-analysis.md)).
- **Why:** that is the flow that was first made to work on the TC100 and has been
  verified on hardware since; an early belief from the reference captures that the
  client skips it "did not match our camera". The captures of #51 later showed that the
  app does work without it, so whether the TC100 needs it is open.
  `CONFIG_CAMERA_SEND_PRELOGIN=n` leaves it out; a run on a TC100 without it is not
  recorded yet.

---

## 5. ARTEMIS header and channels

### 5.1 Header

Status: **[verified]**, unless marked otherwise.

Every message on a channel starts with a 20-byte header:

| Offset | Size | Field | Value |
|---|---|---|---|
| 0x00 | 8 | signature | `"ARTEMIS\0"` (`41 52 54 45 4D 49 53 00`) |
| 0x08 | 4 | message type (u32 LE) | per channel, table below (called "version" in older notes and logs) |
| 0x0C | 4 | sequence (u32 LE) | commands: the AppSeq; media: a counter |
| 0x10 | 4 | payload length (u32 LE) | bytes that follow |

Large messages span several DRW frames; only the first carries the header, the rest is
continuation, and the payload length tells where the message ends **[verified]**.

### 5.2 Channels

| Channel | Message type | Content | Hub | Status |
|---|---|---|---|---|
| 0 | 2 request, 3 answer | JSON commands (§7) | yes | [verified] |
| 1 | 0 | live frames (258/259); firmware image as type 10 (1293) | no | [tentative] |
| 2 | 4 | playback frames of a video (769) | yes | [verified] |
| 3 | 5 | file download (1285); a low-resolution track during playback | yes | [verified]; type [tentative] |
| 4 | 8 | thumbnails (772) | yes | [verified]; type [tentative] |
| 6 | 9 | events: plain NUL-terminated JSON (§8) | acknowledged, logged | type [verified]; content [tentative] |

---

## 6. Channel 0: command encoding

### 6.1 Body

Status: **[verified]**, unless marked otherwise.

After the header: Base64, a NUL, then zero padding; the payload length counts all of it,
so the Base64 ends at the first NUL. It decodes as AES-128-CBC, key `xs38nul7cqf7m1va`,
zero IV, to a NUL-terminated JSON object padded with zeros to the block size
([`protocol-analysis.md`](protocol-analysis.md)).

- Camera answers carry a payload length of Base64 + 21 (NUL and 20 zeros) **[captures]**;
  some cameras add more zeros after the NUL **[tentative]**. Read up to the first NUL.
- The app pads with whatever is in its buffer; the hub pads with zeros and counts no
  NUL in the plaintext, which the camera accepts.
- An answer carries the sequence of its request.

### 6.2 Sequence

Heartbeats use `0x10000 + n`, `n` from 1 per session,
counting new heartbeats (a retransmission keeps its number), as the app does
(up to `0x1002e` in the captures) **[captures]** (#53).

### 6.3 Success fields

Status: **[verified]**, unless marked otherwise.

Answers carry `result` 0 also when nothing happened. Many commands have a field of their
own: `snapRet` (641), `recordRet` (643), `delRet` (773), `formatRet` (518), `startPbRet`
(769), `cmdRet` (1285), `getMediaListRet` (768). For the actions the hub counts only that
field; 513 and 644 have none, there `result` 0 counts
([`camera-actions.md`](camera-actions.md)). For 769 the hub checks `startPbRet` and
`result`.

---

## 7. Command catalog

After login every command carries the numeric `token`: `{"cmdId":<id>,…,"token":<n>}`.

| cmdId | Name | Hub uses | Status | Details |
|---|---|---|---|---|
| 0 | LOGIN | yes | [verified] | §7.1 |
| 256 / 257 | talk start / stop | no | [tentative] | |
| 258 / 259 | live audio/video start / stop | no (#198) | [verified] in app captures with our TC100 | [`camera-settings.md`](camera-settings.md) |
| 260 / 261 | live audio start / stop (no answer from a WT09) | no | [tentative] | |
| 512 | GET_DEV_INFO | yes | [verified] | §7.3, [`camera-settings.md`](camera-settings.md) |
| 513 | SET_DEV_PARAM: only the changed fields | yes | [verified] 2.3.0.3 | [`camera-settings.md`](camera-settings.md) |
| 514 | change the camera password | no | [captures] | |
| 518 | FORMAT_SD_CARD | yes (local only) | [verified] 2.2.5.9 | [`camera-media-delete.md`](camera-media-delete.md) |
| 523 | change the live stream type | no | [tentative] | |
| 525 | HEARTBEAT | yes | [verified] | §7.6 |
| 641 | TRIGGER_SNAP (photo) | yes | [verified] 2.2.5.9 | [`camera-actions.md`](camera-actions.md) |
| 643 / 644 | start / stop a video | yes | [verified] 2.2.5.9 | [`camera-actions.md`](camera-actions.md) |
| 768 | GET_MEDIA_LIST | yes | [verified] | §7.4 |
| 769 / 770 | START / STOP_PLAY_RECORD | yes | [verified] 2.2.5.9 | [`video-download.md`](video-download.md) |
| 772 | GET_THUMBNAIL | yes | [verified] | §7.5 |
| 773 | DELETE_MEDIA | yes | [verified] 2.2.5.9 | [`camera-media-delete.md`](camera-media-delete.md) |
| 774 | DELETE_MEDIA_ALL | no | no effect and no answer on 2.2.5.9 | [`camera-media-delete.md`](camera-media-delete.md) |
| 1025 / 1026 | motor (PTZ), 360° snapshot | no | [tentative] | |
| 1285 | download a file | photos | [verified] | §7.5 |
| 1293 / 1294 | camera firmware update start / abort; image on channel 1 as type 10 | no | [tentative], not run by huntcam either | |

### 7.1 Login (cmdId 0)

Status: **[verified]**, unless marked otherwise.

```json
{"cmdId":0,"usrName":"admin","password":"admin","needVideo":0,"needAudio":0,"utcTime":<unix>,"supportHeartBeat":true}
```

```json
{"cmdId":0,"result":0,"token":<number>,"bat_percent":<n>,"errorMsg":"Success"}
```

`result` 0 is success, −1 a wrong password **[tentative]**. User and password come from
`camera_user` / `camera_password` (empty = `admin`/`admin`). `utcTime` is the local wall
clock, or missing while the hub has no trusted time ([`clock.md`](clock.md)). The app gives
up after 15 s **[tentative]**.

### 7.2 Order

Device info (512) first, then the media list (768), as the app does; the first command
only after the session has settled (§9.2).

### 7.3 Device info (cmdId 512)

Status: **[verified]**, unless marked otherwise.

`{"cmdId":512,"token":<n>}`. The answer is a few KB (fragmented, §5.1): `devId`,
`fwVerName`, `modelName`, `subModelName`, `productId`, `batPercent`, `sdTotalMB`,
`sdFreeMB`, `timeUTC`, every setting and a `capability` object
([`camera-settings.md`](camera-settings.md)).

It also carries the screen unlock code in cleartext (`secureCodeOnOff`, `secureCode0` …
`secureCode3`). `json_redact()` replaces those values, and anything named like a password,
with `"***"` before an answer is logged; answers over 200 bytes are logged in full only at
DEBUG. These fields are not stored in `camera.json` and not sent anywhere.

Never send a 512 answer back as a 513: it would reset the camera clock **[tentative]**,
and some names differ between reading and writing ([`camera-settings.md`](camera-settings.md)).

### 7.4 Media list (cmdId 768)

Status: **[verified]**, unless marked otherwise.

The paging fields are required, or the camera does not answer:

```json
{"cmdId":768,"itemCntPerPage":45,"pageNo":0,"token":<n>}
```

```json
{"mediaFiles":[{"fileType":0,"mediaDirNum":100,"mediaNum":36,"durationMs":0,
                "mediaId":4136037234,"mediaTime":1766505692}, …],
 "cnt":<n>,"pageNo":0,"getMediaListRet":0,"errorMsg":"Success","result":0,"cmdId":768}
```

- `fileType`: 0 photo, 2 video on our camera (the app uses 1 for videos in 769,
  [`video-download.md`](video-download.md)). `mediaDirNum` + `mediaNum` address the file
  (DCIM 100) but are reused ([`media-identity.md`](media-identity.md)); `mediaId` (32 bit)
  identifies it. `mediaTime` is the camera's wall clock read as UTC ([`clock.md`](clock.md)).
- Newest first (descending `mediaNum`). `cnt` is the count on this page, not a total. A
  page past the end is empty with `result` 0; the list ends with a page of fewer than 45
  entries. The hub reads pages until then or until `CAMERA_MEDIA_LIST_MAX_PAGES` (20).
- **[tentative]** A `queryType` (LIST, CATEGORY_OVERVIEW, CATEGORY_OVERVIEW_ALL,
  CATEGORY_HOURLY) and filters can be given; without one the camera lists. Other models
  report `hasMore` (true/false or 1/0) and `totalCount`; the app ends paging on an empty
  page, else by `hasMore`, else `totalCount`, else a short page. The hub follows the same
  rules (`media_list_has_more()`, #519). The TC100 and the WT09 send neither. huntcam
  gives 1–40 as the range of `itemCntPerPage`; the TC100 takes the hub's 45.

### 7.5 Thumbnails (772) and file download (1285)

Status: **[verified]**, unless marked otherwise.

```json
{"cmdId":772,"thumbnailReqs":[{"fileType":0,"dirNum":100,"mediaNum":36}],"token":<n>}
{"cmdId":1285,"downloadReqs":[{"fileType":0,"dirNum":100,"mediaNum":36}],"token":<n>}
```

1285 is answered with `{"cmdRet":0,"result":0,"cmdId":1285}`; the data come on channel 3,
a photo as one record. For a video the camera acknowledges 1285 but sends nothing; videos
come by playback (769, [`video-download.md`](video-download.md)). Thumbnails come on
channel 4. The record layouts are in §7.7.

### 7.6 Heartbeat (cmdId 525)

Status: **[verified]**, unless marked otherwise.

`{"cmdId":525}`, fire-and-forget. The app sends it every 3 s; the hub every 1.5 s
(`CAMERA_RUDP_HEARTBEAT_INTERVAL_MS`; during a video `CONFIG_CAMERA_VIDEO_HEARTBEAT_INTERVAL_MS`).

### 7.7 Binary records on channels 2–4

Offsets after the ARTEMIS header; values little-endian.

**Thumbnail and download record** (channels 4 and 3): a 72-byte header, then the JPEG
**[verified]** for thumbnails (TC100, 2.2.5.9, #105):

| Offset | Size | Field |
|---|---|---|
| 0x00 | 17 | MAC address as ASCII (`F4:C1:56:06:ED:3B`) |
| 0x20 | 2 | `dirNum` |
| 0x22 | 2 | `mediaNum` |
| 0x24 | 4 | length of the data after the header |
| 0x28 | 4 | `mediaId` (thumbnails) |
| 0x30 | 4 | `mediaId` (downloads) **[tentative]** |
| 0x34 | 1 | chunk count (downloads) **[tentative]** |
| 0x35 | 1 | chunk index (downloads) **[tentative]** |

For a download the hub checks dir/num and, if the field at 0x30 is not zero, the
`mediaId`: a record of another file is discarded, because the camera reuses dir/num
(#520). A chunk count above 1 is logged; only one chunk per file is handled.

**Playback record** (channel 2): a 108-byte header per video or audio frame, records not
aligned to DRW frames **[verified]**:

| Offset | Field | Status |
|---|---|---|
| 0 | frame number | [tentative] |
| 8 | `pts_ms` (u32) | [verified] |
| 16 | data length of a video frame (record length − 108) | [verified] |
| 20 | data length of an audio frame | [verified] |
| 24 | key-frame flag | [tentative] |
| 28, 32 | width, height (0 for audio) | [verified] |
| 40 | frame type: 2 start, 3 seek, 4 end of the playback; the hub ends the stream on 4 | [tentative] (#516) |
| 48 | `sessionNo` of the 769 request | [verified] |
| 52 | encryption flag | [tentative] |
| 53 | H.265 flag; the hub gives such a video up with an error in the log, since it stores H.264 and muxes only H.264 into MP4 | [tentative] (#518) |

**Media encryption** **[verified]**: in every 0x1000-byte page of a record's data the first
0x60 bytes are AES-128-CBC encrypted with the command key and a zero IV, each page on its
own; a page with fewer than 0x60 bytes left stays plain. Live frames are always encrypted
**[tentative]**.

---

## 8. Channel 6: events

**Seen [verified]:** during a scan on 2026-11-15 a TC100 sent records on channel 6 that
the hub had not asked for: one frame each, message type 9, a sequence counting up from 1,
25 or 26 payload bytes, one every 2 to 40 seconds for four minutes, starting right after a
thumbnail request. The camera repeats a frame until it is acknowledged.

**Meaning [tentative]:** events, plain NUL-terminated JSON (not Base64), keyed by `evtId`:

| `evtId` | Meaning |
|---|---|
| 2 | battery percent |
| 3 | camera powers off soon |
| 4 | battery low |
| 6 | firmware update progress |
| 100, 101 | PTZ at its limit, calibration done |

The hub acknowledges such frames and reads each once (`camera_event.hpp`, #515): it
logs the event (`Camera event: battery 85 %`), takes the battery value of `evtId` 2 for
the session result, warns on `evtId` 4 and ends the session cleanly on `evtId` 3, as a
session that has nothing more to do. A record that is not such JSON is logged with a hex
dump. A battery event of two digits with its NUL is 25 bytes, `100` 26 bytes: the sizes
the TC100 sent on 2026-11-15.

---

## 9. Session flow and timing

### 9.1 Lifecycle

Status: **[verified]**, unless marked otherwise.

The cycle state machine (`components/session_controller/session_fsm`):

```
idle → ble_activation → wifi_join → session → (backoff → …)
```

Inside the UDP session:

```
discovery (LBCS) → PRE_LOGIN (§4.5) → camera "ACK" DRW → login (cmdId 0)
→ Magic1/Magic2 → heartbeats → login answer (token)
→ [settle: a heartbeat is acknowledged] → 512 → 768 → 772 → 1285 → 769/770 → actions
```

### 9.2 Rules that matter

Status: **[verified]**, unless marked otherwise.

- A short pause after discovery helps the camera leave discovery mode before the login.
- Two fixed ACK-shaped frames (`Magic1`, `Magic2`) are sent around the login. Their
  purpose is not understood; the sequence works.
- Send the first command only after a heartbeat has been acknowledged. A command sent
  while the camera still resends the login answer makes it stop responding.
- 512 before 768, and 768 only with its paging fields.
- Acknowledge every received DRW promptly (§4.3).

---

## 10. Quirks by model and firmware

| Camera, firmware | Quirk | Status |
|---|---|---|
| TC100 2.2.5.9 | 769 refuses `fileType` 1 (`startPbRet` −3), accepts the list's 2 | [verified] |
| TC100 2.2.5.9 | 774 has no effect and no answer | [verified] |
| TC100 2.2.5.9 | `result` 0 even when a delete did nothing; only `delRet` counts | [verified] |
| TC100 | answers 768 only with `itemCntPerPage` and `pageNo` | [verified] |
| TC100 2.3.0.3 | 513 names differ from 512 (`securityCodeOnOff`, `utcTime`) | [verified] |
| PH970S 2.3.6.5 | answers padded with exactly 21 bytes after the Base64 | [captures] |
| WT09 | no answer to 260/261; no `hasMore`/`totalCount` in 768; extra zeros after the NUL | [tentative] |
| some models | `recordDuration` limited (for example to 5 when `customName` is `FuKe`) | [tentative] |
| huntcam | writes booleans such as `osdInfoEnable` as 0/1 (512 reports true/false) | [tentative] |

---

## 11. Sources

- Own implementation: `components/camera_ble/`, `components/camera_link/`,
  `components/session_controller/`, and the camera mock (`tools/camera_mock/`).
- Own TC100 captures and logs (framing, discovery, ALIVE, heartbeat, login, media).
- [pwnb0t/trailcam-automation](https://github.com/pwnb0t/trailcam-automation): pcaps and
  btsnoop logs of TrailCam Go 2.5.6 with a MAXDONE and a PH970S, command notes.
- [pi_trailcam](https://github.com/philibertschlutzki/pi_trailcam): command IDs, login
  choreography, timing, the PRE_LOGIN bootstrap key, KJK230 captures.
- [renaudallard/huntcam](https://github.com/renaudallard/huntcam)
  (`docs/arlink-protocol.md`): decompilation of TrailCam Go 2.10.12, WOLFANG WT09 (#513).
