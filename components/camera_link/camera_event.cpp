#include "camera_event.hpp"

#include <cstring>

#include "artemis_json.hpp"

namespace camera::artemis
{

namespace
{
constexpr std::uint8_t kSignature[8] = {'A', 'R', 'T', 'E', 'M', 'I', 'S', 0};
constexpr std::size_t kHeaderSize = 20;
// More than any event needs; a longer record is not an event.
constexpr std::size_t kMaxJson = 512;
}  // namespace

bool parse_camera_event(const std::uint8_t *payload, std::size_t size,
                        CameraEvent &out)
{
    out = CameraEvent{};
    if (payload == nullptr) {
        return false;
    }
    std::size_t begin = 0;
    if (size >= kHeaderSize &&
        std::memcmp(payload, kSignature, sizeof(kSignature)) == 0) {
        begin = kHeaderSize;
    }
    while (begin < size && (payload[begin] == ' ' || payload[begin] == '\n' ||
                            payload[begin] == '\r' || payload[begin] == '\t')) {
        ++begin;
    }
    if (begin >= size || payload[begin] != '{') {
        return false;
    }
    std::size_t end = begin;
    while (end < size && payload[end] != 0) {
        ++end;
    }
    if (end - begin > kMaxJson) {
        return false;
    }
    const std::string json(reinterpret_cast<const char *>(payload + begin),
                           end - begin);
    std::int64_t value = 0;
    if (!json_find_int(json, "evtId", value) || value < 0 ||
        value > 0x7fffffff) {
        return false;
    }
    out.evt_id = static_cast<int>(value);
    const char *percent_key = nullptr;
    switch (out.evt_id) {
    case 2:
        out.kind = CameraEventKind::battery;
        percent_key = "percent";
        break;
    case 3:
        out.kind = CameraEventKind::power_off_soon;
        break;
    case 4:
        out.kind = CameraEventKind::battery_low;
        break;
    case 6:
        out.kind = CameraEventKind::ota_progress;
        percent_key = "progressPercent";
        break;
    default:
        out.kind = CameraEventKind::other;
        break;
    }
    if (percent_key != nullptr && json_find_int(json, percent_key, value) &&
        value >= 0 && value <= 100) {
        out.percent = static_cast<int>(value);
    }
    return true;
}

std::string describe_camera_event(const CameraEvent &event)
{
    const std::string percent =
        event.percent >= 0 ? std::to_string(event.percent) + " %" : "?";
    switch (event.kind) {
    case CameraEventKind::battery:
        return "battery " + percent;
    case CameraEventKind::power_off_soon:
        return "camera powers off soon";
    case CameraEventKind::battery_low:
        return "battery low";
    case CameraEventKind::ota_progress:
        return "firmware update " + percent;
    case CameraEventKind::other:
        break;
    }
    return "evtId " + std::to_string(event.evt_id);
}

bool camera_event_ends_session(const CameraEvent &event)
{
    return event.kind == CameraEventKind::power_off_soon;
}

}  // namespace camera::artemis
