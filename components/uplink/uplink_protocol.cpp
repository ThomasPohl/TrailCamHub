#include "uplink_protocol.hpp"

#include <cstdio>

#include "artemis_json.hpp"

namespace uplink
{

namespace
{

using camera::artemis::json_find_int;
using camera::artemis::json_find_string;

// Index just past the string starting at `pos` (which holds '"').
std::size_t skip_string(const std::string &json, std::size_t pos)
{
    for (std::size_t i = pos + 1; i < json.size(); i++) {
        if (json[i] == '\\') {
            i++;
        } else if (json[i] == '"') {
            return i + 1;
        }
    }
    return std::string::npos;
}

// Index of the bracket closing the one at `open`, honouring nesting and
// strings; npos if unbalanced.
std::size_t matching_close(const std::string &json, std::size_t open)
{
    int depth = 0;
    for (std::size_t i = open; i < json.size();) {
        const char c = json[i];
        if (c == '"') {
            i = skip_string(json, i);
            if (i == std::string::npos) {
                return std::string::npos;
            }
            continue;
        }
        if (c == '[' || c == '{') {
            depth++;
        } else if (c == ']' || c == '}') {
            depth--;
            if (depth == 0) {
                return i;
            }
        }
        i++;
    }
    return std::string::npos;
}

// The objects of the array stored under `key`, each as its own substring.
std::vector<std::string> array_objects(const std::string &json,
                                       const std::string &key)
{
    std::vector<std::string> objects;
    const std::size_t key_pos = json.find("\"" + key + "\"");
    if (key_pos == std::string::npos) {
        return objects;
    }
    const std::size_t open =
        json.find_first_not_of(" \t\r\n:", key_pos + key.size() + 2);
    if (open == std::string::npos || json[open] != '[') {
        return objects;
    }
    const std::size_t close = matching_close(json, open);
    if (close == std::string::npos) {
        return objects;
    }
    std::size_t pos = open + 1;
    while (pos < close) {
        const std::size_t begin = json.find('{', pos);
        if (begin == std::string::npos || begin > close) {
            break;
        }
        const std::size_t end = matching_close(json, begin);
        if (end == std::string::npos || end > close) {
            break;
        }
        objects.push_back(json.substr(begin, end - begin + 1));
        pos = end + 1;
    }
    return objects;
}

void append_media(std::string &out, const MediaRef &m)
{
    char buffer[192];
    std::snprintf(buffer, sizeof(buffer),
                  "{\"mediaId\":%lld,\"dir\":%lld,\"num\":%lld,"
                  "\"fileType\":%lld,\"mediaTime\":%lld}",
                  (long long)m.media_id, (long long)m.dir, (long long)m.num,
                  (long long)m.file_type, (long long)m.media_time);
    out += buffer;
}

// The object stored under `key`, as its own substring; empty if missing.
std::string object_of(const std::string &json, const std::string &key)
{
    const std::size_t key_pos = json.find("\"" + key + "\"");
    if (key_pos == std::string::npos) {
        return "";
    }
    const std::size_t open =
        json.find_first_not_of(" \t\r\n:", key_pos + key.size() + 2);
    if (open == std::string::npos || json[open] != '{') {
        return "";
    }
    const std::size_t close = matching_close(json, open);
    if (close == std::string::npos) {
        return "";
    }
    return json.substr(open, close - open + 1);
}

// The strings of the array stored under `key` (no escapes inside them, as
// for BLE addresses); false if the key or the array is missing.
bool array_strings(const std::string &json, const std::string &key,
                   std::vector<std::string> &out)
{
    out.clear();
    const std::size_t key_pos = json.find("\"" + key + "\"");
    if (key_pos == std::string::npos) {
        return false;
    }
    const std::size_t open =
        json.find_first_not_of(" \t\r\n:", key_pos + key.size() + 2);
    if (open == std::string::npos || json[open] != '[') {
        return false;
    }
    const std::size_t close = json.find(']', open);
    if (close == std::string::npos) {
        return false;
    }
    std::size_t pos = open + 1;
    while (true) {
        const std::size_t begin = json.find('"', pos);
        if (begin == std::string::npos || begin > close) {
            break;
        }
        const std::size_t end = json.find('"', begin + 1);
        if (end == std::string::npos || end > close) {
            break;
        }
        out.push_back(json.substr(begin + 1, end - begin - 1));
        pos = end + 1;
    }
    return true;
}

// Reads a boolean field; leaves `out` unchanged if it is missing.
void find_bool(const std::string &json, const std::string &key, bool &out)
{
    const std::size_t key_pos = json.find("\"" + key + "\"");
    if (key_pos == std::string::npos) {
        return;
    }
    const std::size_t value =
        json.find_first_not_of(" \t\r\n:", key_pos + key.size() + 2);
    if (value == std::string::npos) {
        return;
    }
    if (json.compare(value, 4, "true") == 0) {
        out = true;
    } else if (json.compare(value, 5, "false") == 0) {
        out = false;
    }
}

// A value in tenths as a JSON number: -5 -> "-0.5".
std::string tenths(int value)
{
    const int magnitude = value < 0 ? -value : value;
    return std::string(value < 0 ? "-" : "") + std::to_string(magnitude / 10) +
           "." + std::to_string(magnitude % 10);
}

}  // namespace

std::string json_escape(const std::string &text)
{
    std::string out;
    out.reserve(text.size() + 2);
    for (unsigned char c : text) {
        switch (c) {
        case '"':
            out += "\\\"";
            break;
        case '\\':
            out += "\\\\";
            break;
        case '\n':
            out += "\\n";
            break;
        case '\r':
            out += "\\r";
            break;
        case '\t':
            out += "\\t";
            break;
        default:
            if (c < 0x20) {
                char buffer[8];
                std::snprintf(buffer, sizeof(buffer), "\\u%04x", c);
                out += buffer;
            } else {
                out.push_back(static_cast<char>(c));
            }
        }
    }
    return out;
}

std::string build_checkin_json(const CheckinRequest &request)
{
    std::string out =
        "{\"hubFirmware\":\"" + json_escape(request.hub_firmware) + "\"";
    if (!request.features.empty()) {
        out += ",\"features\":[";
        for (std::size_t i = 0; i < request.features.size(); ++i) {
            out += (i > 0 ? ",\"" : "\"") + json_escape(request.features[i]) +
                   "\"";
        }
        out += "]";
    }
    if (!request.hub_board.empty()) {
        out += ",\"hubBoard\":\"" + json_escape(request.hub_board) + "\"";
    }
    if (!request.hub_variant.empty()) {
        out += ",\"hubVariant\":\"" + json_escape(request.hub_variant) + "\"";
    }
    if (request.hub_charging >= 0) {
        out += std::string(",\"hubCharging\":") +
               (request.hub_charging != 0 ? "true" : "false");
    }
    if (request.has_hub_charge_rate) {
        out +=
            ",\"hubChargeRate\":" + tenths(request.hub_charge_rate_decipercent);
    }
    if (request.hub_bat_millivolts >= 0) {
        out += ",\"hubBatMillivolts\":" +
               std::to_string(request.hub_bat_millivolts);
    }
    if (request.has_hub_bat_temperature) {
        out += ",\"hubBatTemperature\":" + tenths(request.hub_bat_decidegrees);
    }
    if (request.hub_bat_percent >= 0) {
        out += ",\"hubBatPercent\":" + std::to_string(request.hub_bat_percent);
    }
    if (!request.hub_power_mode.empty()) {
        out +=
            ",\"hubPowerMode\":\"" + json_escape(request.hub_power_mode) + "\"";
    }
    if (!request.hub_uplink.empty()) {
        out += ",\"hubUplink\":\"" + json_escape(request.hub_uplink) + "\"";
    }
    if (request.modem_signal_dbm != 0) {
        out +=
            ",\"modemSignalDbm\":" + std::to_string(request.modem_signal_dbm);
    }
    if (!request.modem_operator.empty()) {
        out += ",\"modemOperator\":\"" + json_escape(request.modem_operator) +
               "\"";
    }
    if (request.max_thumb_uploads >= 0) {
        out +=
            ",\"maxThumbUploads\":" + std::to_string(request.max_thumb_uploads);
    }
    const ScheduleReport &schedule = request.schedule;
    if (schedule.present) {
        out += ",\"schedule\":{\"cameraPlan\":\"" +
               json_escape(schedule.camera_plan) +
               "\",\"cameraPlanOrigin\":\"" +
               json_escape(schedule.camera_plan_origin) +
               "\",\"checkinIntervalS\":" +
               std::to_string(schedule.checkin_interval_s) +
               ",\"checkinOrigin\":\"" + json_escape(schedule.checkin_origin) +
               "\"";
        if (schedule.next_camera_read_at > 0) {
            out += ",\"nextCameraReadAt\":" +
                   std::to_string(schedule.next_camera_read_at);
        }
        if (schedule.next_checkin_at > 0) {
            out += ",\"nextCheckinAt\":" +
                   std::to_string(schedule.next_checkin_at);
        }
        if (!schedule.stretch.empty()) {
            out += ",\"stretch\":\"" + json_escape(schedule.stretch) + "\"";
        }
        if (!schedule.quiet.empty()) {
            out += ",\"quiet\":\"" + json_escape(schedule.quiet) +
                   "\",\"quietOrigin\":\"" +
                   json_escape(schedule.quiet_origin) + "\"";
        }
        if (schedule.has_utc_offset) {
            out +=
                ",\"utcOffsetMin\":" + std::to_string(schedule.utc_offset_min);
        }
        if (!schedule.location.empty()) {
            out += ",\"location\":\"" + json_escape(schedule.location) +
                   "\",\"locationOrigin\":\"" +
                   json_escape(schedule.location_origin) + "\"";
        } else if (schedule.location_missing) {
            out += ",\"locationMissing\":true";
        }
        if (schedule.sunrise_min >= 0 && schedule.sunset_min >= 0) {
            out += ",\"sunriseMin\":" + std::to_string(schedule.sunrise_min) +
                   ",\"sunsetMin\":" + std::to_string(schedule.sunset_min);
        }
        if (schedule.energy_morning >= 0) {
            out +=
                ",\"energyPermille\":" +
                std::to_string(schedule.energy_permille) +
                ",\"energyMorning\":" + std::to_string(schedule.energy_morning);
        }
        out += schedule.sleeps ? ",\"sleeps\":true}" : ",\"sleeps\":false}";
    }
    const FirmwareUpdateReport &update = request.firmware_update;
    if (update.present) {
        // A `skipped` record from before the manifest was read names no
        // release: `to` is left out (#363).
        out += ",\"firmwareUpdate\":{\"from\":\"" + json_escape(update.from) +
               "\"";
        if (!update.to.empty()) {
            out += ",\"to\":\"" + json_escape(update.to) + "\"";
        }
        out += ",\"result\":\"" + json_escape(update.result) + "\"";
        if (!update.reason.empty()) {
            out += ",\"reason\":\"" + json_escape(update.reason) + "\"";
        }
        if (update.at > 0) {
            out += ",\"at\":" + std::to_string(update.at);
        }
        out += "}";
    }
    if (!request.data_usage.empty()) {
        out += ",\"dataUsage\":[";
        for (std::size_t i = 0; i < request.data_usage.size(); i++) {
            const DataUsageEntry &e = request.data_usage[i];
            out += std::string(i > 0 ? "," : "") + "{\"transport\":\"" +
                   json_escape(e.transport) +
                   "\",\"txBytes\":" + std::to_string(e.tx_bytes) +
                   ",\"rxBytes\":" + std::to_string(e.rx_bytes) +
                   ",\"estimate\":true}";
        }
        out += "]";
    }
    const MemoryReport &memory = request.memory;
    if (memory.present) {
        out += ",\"memory\":{\"cycle\":" + std::to_string(memory.cycle) +
               ",\"heapMin\":" + std::to_string(memory.heap_min_internal);
        if (memory.heap_min_psram >= 0) {
            out += ",\"psramMin\":" + std::to_string(memory.heap_min_psram);
        }
        if (memory.stack_session >= 0) {
            out += ",\"stackSession\":" + std::to_string(memory.stack_session);
        }
        if (memory.stack_uplink >= 0) {
            out += ",\"stackUplink\":" + std::to_string(memory.stack_uplink);
        }
        if (memory.stack_controller >= 0) {
            out += ",\"stackController\":" +
                   std::to_string(memory.stack_controller);
        }
        out += "}";
    }
    out += ",\"cameras\":[";
    for (std::size_t i = 0; i < request.cameras.size(); i++) {
        const CameraReport &c = request.cameras[i];
        if (i > 0) {
            out += ",";
        }
        out += "{\"camId\":\"" + json_escape(c.cam_id) + "\"";
        if (c.read_at > 0) {
            out += ",\"readAt\":" + std::to_string(c.read_at);
        }
        if (!c.model.empty()) {
            out += ",\"model\":\"" + json_escape(c.model) + "\"";
        }
        if (!c.firmware.empty()) {
            out += ",\"firmware\":\"" + json_escape(c.firmware) + "\"";
        }
        if (c.bat_percent >= 0) {
            out += ",\"batPercent\":" + std::to_string(c.bat_percent);
        }
        if (c.sd_free_mb >= 0) {
            out += ",\"sdFreeMB\":" + std::to_string(c.sd_free_mb);
        }
        if (c.sd_total_mb >= 0) {
            out += ",\"sdTotalMB\":" + std::to_string(c.sd_total_mb);
        }
        if (!c.sd_card.empty()) {
            out += ",\"sdCard\":\"" + json_escape(c.sd_card) + "\"";
            if (c.sd_card != "ok" && !c.sd_error.empty()) {
                out += ",\"sdError\":\"" + json_escape(c.sd_error) + "\"";
            }
        }
        if (c.temperature_c) {
            out += ",\"temperature\":" + std::to_string(*c.temperature_c);
        }
        if (c.charging) {
            out += std::string(",\"isCharging\":") +
                   (*c.charging ? "true" : "false");
        }
        if (c.solar_charging) {
            out += std::string(",\"isSolarCharging\":") +
                   (*c.solar_charging ? "true" : "false");
        }
        if (c.bat_type) {
            out += ",\"batType\":" + std::to_string(*c.bat_type);
        }
        if (!c.ble_version.empty()) {
            out += ",\"bleVersion\":\"" + json_escape(c.ble_version) + "\"";
        }
        if (!c.camera_name.empty()) {
            out += ",\"cameraName\":\"" + json_escape(c.camera_name) + "\"";
        }
        if (!c.ble_address.empty()) {
            out += ",\"bleAddress\":\"" + json_escape(c.ble_address) + "\"";
        }
        if (!c.settings.empty()) {
            out += "," + c.settings;
        }
        out += ",\"media\":[";
        bool first = true;
        for (const MediaRef &m : c.media) {
            if (m.file_type != 0 && m.file_type != 2) {
                continue;
            }
            if (!first) {
                out += ",";
            }
            append_media(out, m);
            first = false;
        }
        out += "]";
        if (!c.removed.empty()) {
            out += ",\"removedMedia\":[";
            for (std::size_t i = 0; i < c.removed.size(); ++i) {
                if (i > 0) {
                    out += ",";
                }
                out += std::to_string(c.removed[i]);
            }
            out += "]";
        }
        out += "}";
    }
    out += "]";
    if (request.report_discovered) {
        out += ",\"discovered\":[";
        for (std::size_t i = 0; i < request.discovered.size(); ++i) {
            const DiscoveredCamera &d = request.discovered[i];
            out += std::string(i > 0 ? "," : "") + "{\"bleAddress\":\"" +
                   json_escape(d.ble_address) + "\"";
            if (!d.name.empty()) {
                out += ",\"name\":\"" + json_escape(d.name) + "\"";
            }
            out += ",\"rssi\":" + std::to_string(d.rssi);
            if (d.seen_at > 0) {
                out += ",\"seenAt\":" + std::to_string(d.seen_at);
            }
            out += "}";
        }
        out += "]";
    }
    out += "}";
    return out;
}

bool ack_is_empty(const AckRequest &request)
{
    for (const CameraAck &c : request.cameras) {
        if (!c.uploaded_thumbs.empty() || !c.commands.empty()) {
            return false;
        }
    }
    return true;
}

std::string build_ack_json(const AckRequest &request)
{
    std::string out = "{\"cameras\":[";
    bool first_camera = true;
    for (const CameraAck &camera : request.cameras) {
        if (camera.uploaded_thumbs.empty() && camera.commands.empty()) {
            continue;
        }
        if (!first_camera) {
            out += ",";
        }
        first_camera = false;
        out += "{\"camId\":\"" + json_escape(camera.cam_id) +
               "\",\"uploadedThumbs\":[";
        for (std::size_t i = 0; i < camera.uploaded_thumbs.size(); i++) {
            if (i > 0) {
                out += ",";
            }
            out += "{\"mediaId\":" + std::to_string(camera.uploaded_thumbs[i]) +
                   "}";
        }
        out += "],\"commands\":[";
        for (std::size_t i = 0; i < camera.commands.size(); i++) {
            const CommandResult &c = camera.commands[i];
            if (i > 0) {
                out += ",";
            }
            out += "{\"id\":\"" + json_escape(c.id) + "\",\"state\":\"" +
                   (c.done ? "done" : "failed") + "\"";
            if (!c.done && !c.error.empty()) {
                out += ",\"error\":\"" + json_escape(c.error) + "\"";
            }
            out += "}";
        }
        out += "]}";
    }
    out += "]}";
    return out;
}

bool parse_checkin_response(const std::string &json, CheckinResponse &out)
{
    out = CheckinResponse{};
    if (!json_find_int(json, "serverTime", out.server_time)) {
        return false;
    }
    const std::string config = object_of(json, "config");
    if (!config.empty()) {
        out.has_camera_plan =
            json_find_string(config, "cameraPlan", out.camera_plan);
        if (!json_find_int(config, "checkinIntervalS",
                           out.checkin_interval_s) ||
            out.checkin_interval_s < 0) {
            out.checkin_interval_s = -1;
        }
        std::string power;
        if (json_find_string(config, "powerSetting", power) &&
            (power == "auto" || power == "mains" || power == "battery")) {
            out.power_setting = power;
        }
        out.has_quiet = json_find_string(config, "quiet", out.quiet);
        out.has_location = json_find_string(config, "location", out.location);
    }

    out.has_approved_cameras =
        array_strings(json, "approvedCameras", out.approved_cameras);

    for (const std::string &camera_json : array_objects(json, "cameras")) {
        CameraCheckin camera;
        if (!json_find_string(camera_json, "camId", camera.cam_id) ||
            camera.cam_id.empty()) {
            continue;
        }
        find_bool(camera_json, "accepted", camera.accepted);
        find_bool(camera_json, "resync", camera.resync);
        for (const std::string &obj :
             array_objects(camera_json, "thumbUploads")) {
            ThumbUpload upload;
            if (json_find_int(obj, "mediaId", upload.media_id) &&
                upload.media_id > 0 &&
                json_find_string(obj, "url", upload.url) &&
                upload.url.rfind("https://", 0) == 0) {
                camera.thumb_uploads.push_back(upload);
            }
        }
        for (const std::string &obj : array_objects(camera_json, "commands")) {
            Command command;
            if (json_find_string(obj, "id", command.id) &&
                json_find_string(obj, "type", command.type)) {
                json_find_int(obj, "mediaId", command.media_id);
                command.settings = object_of(obj, "settings");
                command.has_targets =
                    array_strings(obj, "targets", command.targets);
                if (!json_find_string(obj, "uploadUrl", command.upload_url) ||
                    command.upload_url.rfind("https://", 0) != 0) {
                    command.upload_url.clear();
                }
                camera.commands.push_back(command);
            }
        }
        out.cameras.push_back(camera);
    }
    return true;
}

}  // namespace uplink
