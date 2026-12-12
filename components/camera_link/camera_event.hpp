#pragma once

// Events the camera sends on its own on DRW channel 6 (docs/protocol.md §8,
// #515): an ARTEMIS header with message type 9, then plain JSON with a NUL,
// not Base64 and not encrypted. The meaning of the evtIds comes from
// huntcam's notes on the TrailCam Go app; the sizes of the records a TC100
// sent (25 and 26 bytes) fit a battery event. Pure logic, host-tested.

#include <cstddef>
#include <cstdint>
#include <string>

namespace camera::artemis
{

// The DRW channel of the events.
inline constexpr std::uint8_t kEventChannel = 0x06;

enum class CameraEventKind : std::uint8_t {
    battery,         // evtId 2: battery percent ("percent")
    power_off_soon,  // evtId 3: the camera turns itself off soon
    battery_low,     // evtId 4
    ota_progress,    // evtId 6: firmware update ("progressPercent")
    other,           // any other evtId (PTZ 100/101, unknown ones)
};

struct CameraEvent {
    int evt_id = -1;
    CameraEventKind kind = CameraEventKind::other;
    // The percentage of a battery or OTA event; -1 if absent.
    int percent = -1;
};

// Parses one event record: the DRW payload of a channel-6 frame, with or
// without its 20-byte ARTEMIS header. False if it holds no JSON object with
// an integer evtId.
bool parse_camera_event(const std::uint8_t *payload, std::size_t size,
                        CameraEvent &out);

// One line for the log: "battery 85 %", "camera powers off soon",
// "battery low", "firmware update 40 %", "evtId 100".
std::string describe_camera_event(const CameraEvent &event);

// Whether the hub ends the session on this event: only when the camera says
// it turns itself off. A low battery is reported but the session goes on,
// so that what is still on the card gets fetched.
bool camera_event_ends_session(const CameraEvent &event);

}  // namespace camera::artemis
