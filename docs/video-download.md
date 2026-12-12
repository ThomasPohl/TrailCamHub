# Video download (playback stream)

Status: implemented in `camera_link` and tried on one camera (TC100, firmware 2.2.5.9): several videos of about 460 frames were received completely in a row, each as an H.264 and an AAC file. Photos are downloaded as files (cmdId 1285, see `media_transfer.hpp`); for a video the camera acknowledges that request but sends no data. The TrailCam Go app gets videos by playing them back. This page summarizes the flow as documented by [`pwnb0t/trailcam-automation`](https://github.com/pwnb0t/trailcam-automation) (`docs/download-video.md`, `docs/video-download-apk-flow.md`, `docs/video-v4-decrypt-notes.md`), whose client reconstructs videos that match the camera's SD-card files frame by frame, and how the firmware implements it.

## Control plane

| Command | Body | Answer |
|---|---|---|
| 769 `START_PLAY_RECORD` | `fileType`, `dirNum`, `mediaNum`, `sessionNo` (random) | `startPbRet`, `videoWidth`, `videoHeight`, `totalFrame`, `totalTime`, `result` |
| 770 `STOP_PLAY_RECORD` | – | – |

The app sends `fileType: 1` for videos, while the media list of our camera reports videos as `fileType: 2`. The camera refuses playback with 1 (`startPbRet: -3`) and accepts 2, so the firmware sends the list's value first and, if the camera refuses (`startPbRet` or `result` not 0), repeats the request once with the app's value 1. Heartbeats continue during the stream.

## Data plane

The frames arrive on channel 2 with a running 16-bit sequence and are acknowledged with the same window ACK as thumbnails. In sequence order, the payloads form a byte stream of consecutive ARTEMIS records of message type 4, one per video or audio frame, not aligned to the DRW frames. Each record has a 108-byte header (`pts_ms`, video and audio data length, width and height, the `sessionNo` of the 769 request, and fields known only from huntcam such as the frame type and an H.265 flag), and the first 0x60 bytes of every 0x1000-byte page of its data are encrypted; both are described in [`protocol.md`](protocol.md#77-binary-records-on-channels-24).

Decrypted video data is H.264 in Annex-B form (start codes), audio data AAC with ADTS headers. A stream whose header carries the H.265 flag is given up (`Video is H.265, which the hub cannot store yet`) and counts as a failed attempt; a requested video is marked unavailable after three (#518). The app drops a marker frame that starts with `00 00 00 01 01`. We have not seen the camera mark the end of the stream yet; huntcam ends a playback on a record of frame type 4 **[tentative]**. The hub does the same (#516): `PlaybackDecoder` reports such a record of the stream's session (with or without data, after its data) and the download ends at once (`Video: the camera marked the end of the playback`). Without one it ends as before, when the camera stops sending (0.5 s after the announced `totalFrame` video frames, otherwise 3 s), and stops it with 770. A low-resolution preview track on channel 3 is ignored.

## Firmware implementation

- `FrameReorder` puts the bulk frames in order (shared with the photo download), `PlaybackStream` splits the byte stream into records and passes each record's payload on in pieces as it arrives, and `PlaybackDecoder` decodes them on the fly: it reads the 108-byte header, decrypts the encrypted prefix of each page through a 96-byte buffer, passes the rest of the data on unchanged, and drops marker frames and the alignment prefix of a video frame (`playback_record` has the functions for a complete record). The decoder's output is byte for byte that of the complete records, checked by a host test that feeds the same stream in frames of 20 to 1472 bytes and in pieces down to 1 byte (`test/host/test_playback_decoder.cpp`); only when `annexb_start_offset()` depends on the end of a frame (a short start code at 1 to 4 and no long one there) is that frame collected. All are host-tested (`test/host/test_playback.cpp`).
- `camera_protocol.cpp` sends 769 after the photos, writes video frames to `<mediaId>.h264` and audio frames to `<mediaId>.aac` in `/sdcard/<camera>/media/` (both as `.part` until complete), ends the stream after 3 s without frames, sends 770 and waits until no more frames of the stopped stream arrive (1 s) before the next video. A record with another session number is dropped; if the camera ignores the requested number, its own is followed after 30 records.
- Records are not collected; `CONFIG_CAMERA_DOWNLOAD_VIDEOS` needs PSRAM for the reorder window of 256 frames and the SD writer's 4 MB buffer (on for the T-Dongle-C5).

The raw `.h264` file plays in VLC. One MP4 is made without re-encoding with

```sh
ffmpeg -framerate 25 -i 3987654321.h264 -i 3987654321.aac -c copy 3987654321.mp4
```

(25 frames per second is the rate of the camera tried so far: 459 frames in 18.36 s, and the presentation times step by 40 ms; `totalFrame` and `totalTime` in the log give the rate of another camera). Writing the MP4 on the dongle is a later step, once the streams are verified.

## Speed

A 15-second 1080p video (459 frames, about 9.5 MB of H.264 and 124 KB of AAC) takes about 30 to 33 s on the T-Dongle-C5 (about 300 KB/s); a full sync of 45 such videos about half an hour. The download is CPU-bound: the session task (about 41 %) and the SD writer are the main limits. What was measured and changed to get there (reorder window, Wi-Fi power save, ACK grouping, SD writes, decoding on the fly, end of stream) is in [`measurements/video-download.md`](measurements/video-download.md#download-from-the-camera).

## MP4 on request (web UI)

The raw `.h264` and `.aac` files play poorly: no duration, no index, no sound in the same file, and the frame rate is guessed (25 fps by most tools; this camera sends about 30). With `CONFIG_CAMERA_VIDEO_MP4_ON_REQUEST` (menu "Media download", needs the web UI) the web UI lists a `<mediaId>.mp4` next to every video and builds it while it is downloaded. Nothing is stored and the download path does not change. The choice `CAMERA_VIDEO_MP4` is meant to take further ways later (for example an MP4 written next to the streams while they arrive), which can use the same `mp4_mux` component.

- **What is built.** `components/mp4_mux` scans the `.h264` file once (access units, key frames, SPS and PPS) and the `.aac` file (ADTS frames), builds the sample tables, and then produces any byte range of a classic MP4 (`ftyp`, `moov` first, `mdat`) on demand, so the size is known before the first byte and Range requests work. The streams are copied, not re-encoded: each slice gets a 4-byte length instead of its start code, the ADTS headers are dropped, and audio and video are interleaved in chunks of one second. Frames before the first key frame cannot be decoded and are left out (`100_52` begins with two such frames).
- **Timing.** The raw streams hold no timestamps. The duration of the video is that of the audio track (about 1 % shorter than the camera's `totalTime`, 15.04 s against 15.18 s for 460 frames); the frame rate follows from it. `mp4::Options::video_duration_ms` takes the camera's value, but it is not stored anywhere yet.
- **Checked.** Built from the stored files of three videos, the decoded pictures are identical to those of the raw `.h264` file (frame by frame, 460, 458 and 202 frames) and the audio is identical; ffmpeg reports no errors. The file the ESP32-P4 sends is byte for byte the one that `test/host/mp4_tool` builds from the same files on a PC.
- **Speed (ESP32-P4, SD card in 4-bit mode).** The first request for a video scans the `.h264` file before it sends the first byte: 8.6 s for 9.6 MB, of which 8.0 s are the reads, about 1.2 MB/s with 8 KB as well as with 32 KB per read. The scanned layout is kept for the next request (a player asks several times), so those answer within 50 ms; the cache holds one video. Sending takes about as long again (about 1 MB/s) and was limited by the connection or the card, not measured separately.
- **Limits.** Requests get `503 Service Unavailable` while a camera session runs, and a transfer in progress is ended when one starts: the session needs the card. Over Ethernet the web UI asks for a password (shown in the boot log and by the console's `status`; `config set web_password …` sets your own, after a restart).

## Videos on request (app → hub → backend)

With `CONFIG_CAMERA_VIDEO_ON_REQUEST` (the default of the autonomous profile) a session downloads only the videos the user asked for in the app or the bot, at most `CONFIG_CAMERA_VIDEO_MAX_PER_SESSION` (10, so that a batch from the gallery comes in one wake cycle), newest first. `CONFIG_CAMERA_VIDEO_ALL` downloads every missing video as before (dongles, P4).

1. The app queues a `requestVideo` command. At the next check-in the hub sets `kVideoRequested` in the camera's catalog and makes a camera read due at once (`schedule::request_camera_read()`); the command stays unanswered.
2. That read downloads the video (`MediaCatalog::download_queue()`).
3. At the sync after the read the backend sends the command again, with a fresh presigned `uploadUrl`. The hub builds the MP4 from the stored `.h264` and `.aac` while it sends it (`mp4::FileSource` + `mp4::Mp4File`, nothing extra on the card), sets `kVideoUploaded` and acknowledges `done`. A failed upload is tried again with the next check-in. The log line `Uploaded video … over Wi-Fi|the modem: … KB in … ms (… KB/s; reading the SD card … ms)` separates the time spent reading the card from the network.
4. The backend checks S3 and marks the video `available`; the app plays it from a presigned URL.

The hub answers `failed` (and forgets the request, so a new one starts over) when the video is no longer on the camera's card (a complete media list without it: `kVideoUnavailable`), when its download failed three times (counted in two bits of the catalog flags), when the MP4 is larger than `CONFIG_UPLINK_VIDEO_MAX_MB` (50) or, when the hub syncs over the cellular modem, `CONFIG_UPLINK_VIDEO_MAX_MB_MODEM` (15; error "too large for the cellular uplink (… MB, at most … MB)"), or when the build does not download videos. A hub syncs over one transport only, so a video too large for the modem is not kept for a Wi-Fi sync. A video downloaded before (e.g. with "every video") is uploaded without a camera read. Decisions: `uplink::decide_video()` and `uplink::video_size_failure()` (host-tested).

Not covered yet: the data volume over the modem (#54) and a notification when the video is there.

## What the log shows

`ARTEMIS response cmdId 769: {...}` with the camera's answer, `First video frame: WxH, pts …` with the first 16 decrypted bytes (they should start with `00 00 00 01`), progress every 100 frames, and a summary per video: video and audio frames, dropped markers, records of another session and other records, and the file sizes, followed by `Video transfer:` with the counts of frames out of order, frames repeated by the camera, frames beyond the reorder window and failed ACK sends, the time spent in SD writes (in total and the longest), the internal heap (free and minimum) and frames far behind the expected one. `Video transfer:` is also logged with every progress line and when the session ends during a video. The first 40 frames beyond the reorder window, and then every 500th, are logged as `Playback frame seq …, expected … (delta …)` with their first bytes.

## Upload speed (#154)

During a video upload and a firmware check the hub switches the home Wi-Fi to `WIFI_PS_NONE` (`camera_wifi_set_full_power()`) and back afterwards, and the PSRAM boards (ESP32-S3, ESP32-P4) use 32 KB TCP send and receive windows; the T-Dongle-S3 without PSRAM keeps the default. The measurements behind this are in [`measurements/video-download.md`](measurements/video-download.md#upload-to-the-backend); the effect on hardware is still to be measured (#166 follow-up).
