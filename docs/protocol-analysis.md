# Protocol analysis: encryption

**Scope:** the keys and ciphers of the camera protocol and the evidence for them. The
wire format itself (BLE, PPPP, ARTEMIS, commands) is in [`protocol.md`](protocol.md).
**Cameras observed:** TC100 (own hardware) and KJK230 (public reference captures from
the open-source `pi_trailcam` project).

> **Note on keys.** The cryptographic constants used by this camera family are already
> published in public reverse-engineering projects (see "Sources"). This document
> reuses those public constants for interoperability with a user-owned camera. This is
> consistent with the project goal of interoperability, not copying or distributing the
> proprietary app.

---

## 1. Key finding

There is **no runtime key exchange.** The protocol uses a **two-key model** with two
*fixed* keys, both of which are publicly documented:

| Stage | Purpose | Key | Source |
|---|---|---|---|
| **Bootstrap** | only the PRE_LOGIN frame (`0xF9`), which carries a nonce + time | `a01bc23ed45fF56A` | `pi_trailcam` |
| **Payload** | all ARTEMIS payloads (login, heartbeat, commands, answers) and the encrypted part of media records | `xs38nul7cqf7m1va` | `trailcam-automation` |

Both keys are static constants shared across the camera family; neither is negotiated
per session or per device. The BLE exchange is not encrypted at all: the camera sends
its Wi-Fi credentials in cleartext ([`protocol.md`](protocol.md#2-ble)).

### Command channel (payload key)

| Parameter | Value |
|---|---|
| Algorithm | **AES-128-CBC** |
| Key | `xs38nul7cqf7m1va` (16 ASCII bytes) |
| IV | 16 zero bytes (`00 … 00`) |
| Body | JSON, NUL-terminated, then padded to the 16-byte block size; Base64 on the wire |

Single-block messages (e.g. the heartbeat) are indistinguishable from ECB, which is why
an early look suggested ECB; the multi-block login exchange shows it is CBC with a zero
IV.

### Media records (payload key)

The first 0x60 bytes of every 0x1000-byte page of a record's data, each page on its own
with a zero IV ([`protocol.md`](protocol.md#77-binary-records-on-channels-24)).

### PRE_LOGIN (bootstrap key)

AES-128-ECB, PKCS#7 padding, plaintext `{"utcTime":<n>,"nonce":"<hex>"}`
(`camera_prelogin`). Only the hub sends this frame; the app does not
([`protocol.md`](protocol.md#45-pre_login-0xf9)).

---

## 2. Evidence

### 2.1 The bootstrap key only covers the handshake
The bootstrap key decrypts the PRE_LOGIN payload cleanly into a small JSON object of the
form `{"utcTime":<n>,"nonce":"<hex>"}`. It does **not** decrypt the ARTEMIS payloads.

### 2.2 The payload key is a family-wide constant
The heartbeat plaintext `{"cmdId":525}` encrypts to the Base64 block
`MzlB36X/IVo8ZzI5rG9j1w==`. This exact block appears **byte-for-byte identically** on

- the **TC100** (our own capture), and
- the **KJK230** (`pi_trailcam/tests/debug06012026_2.log:43`).

Identical plaintext → identical ciphertext → on two different devices, which is only
possible with a shared static key.

Decrypted completely, that block is `{"cmdId":525}\0` followed by the two stale bytes
`35 0a` ("5\n"): the app pads with whatever is in its buffer, and PayloadLen (25) counts
the NUL. The hub builds the heartbeat like every other command since #53 (zero padding,
PayloadLen without the NUL), which the camera accepts for login, device info and media
list as well.

### 2.3 Verification against real captures
Decrypting the captured TC100 login exchange with the command-channel parameters above
yields clean JSON (the login of [`protocol.md`](protocol.md#71-login-cmdid-0)), and the
same parameters decode the device info and the multi-fragment (~3 KB) media list on
hardware (TC100, firmware 2.3.0.3). huntcam's decompilation of TrailCam Go 2.10.12 uses
the same key and IV (#513).

The real obstacle in the reference project was the handshake choreography and timing,
not the cryptography ([`protocol.md`](protocol.md#9-session-flow-and-timing)).

---

## 3. Sources

- [`trailcam-automation`](https://github.com/pwnb0t/trailcam-automation) —
  publishes the AES command-channel key (`xs38nul7cqf7m1va`) and the zero IV
  (`src/constants.py`, "AES command channel (from libArLink.so)").
- [`pi_trailcam`](https://github.com/philibertschlutzki/pi_trailcam) — the PRE_LOGIN
  bootstrap key, and the capture (`tests/debug06012026_2.log:43`) used for
  cross-device verification.
- [`huntcam`](https://github.com/renaudallard/huntcam) — `docs/arlink-protocol.md`.
- Own TC100 captures (heartbeat, login exchange).
