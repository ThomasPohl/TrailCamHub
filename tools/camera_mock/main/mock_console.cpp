#include "mock_console.hpp"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "esp_console.h"
#include "esp_log.h"
#include "sdkconfig.h"

#include "mock_ap.hpp"
#include "mock_ble.h"
#include "mock_identity.hpp"
#include "mock_udp.hpp"

namespace mock_console
{

namespace
{

const char *TAG = "mock_console";

int cmd_status(int argc, char **argv)
{
    (void)argc;
    (void)argv;
    bool subscribed = false;
    const bool connected = mock_ble_connected(&subscribed);
    std::printf("BLE: %s\n",
                connected ? (subscribed ? "connected, notifying" : "connected")
                          : "advertising");
    std::printf("AP: %s \"%s\" (BSSID %s, password %s), %d station(s)\n",
                mock_ap::running() ? "up" : "off", mock_ap::ssid().c_str(),
                mock_ap::bssid().c_str(), mock_ap::password().c_str(),
                mock_ap::station_count());
    std::printf("%s", mock_udp::status().c_str());
    return 0;
}

int cmd_close(int argc, char **argv)
{
    (void)argc;
    (void)argv;
    mock_udp::close_session();
    return 0;
}

int cmd_ap(int argc, char **argv)
{
    if (argc != 2 ||
        (std::strcmp(argv[1], "on") != 0 && std::strcmp(argv[1], "off") != 0)) {
        std::printf("usage: ap on|off\n");
        return 1;
    }
    if (std::strcmp(argv[1], "on") == 0) {
        return mock_ap::start() ? 0 : 1;
    }
    mock_udp::close_session();
    mock_ap::stop();
    return 0;
}

int cmd_id(int argc, char **argv)
{
    if (argc == 1) {
        const camera_mock::Identity identity = mock_udp::identity();
        std::printf("%s (%s)\n", camera_mock::mac_text(identity).c_str(),
                    camera_mock::ble_name(identity).c_str());
        return 0;
    }
    if (argc == 2 && std::strcmp(argv[1], "default") == 0) {
        mock_identity::clear();
        std::printf("Back to CONFIG_CAMERA_MOCK_DEV_ID after a reset\n");
        return 0;
    }
    if (argc != 2 || !mock_identity::save(argv[1])) {
        std::printf("usage: id [<MAC like C6:1E:0D:E0:0C:42> | default]\n");
        return 1;
    }
    std::printf("Stored; press reset to use it (BLE name and MAC)\n");
    return 0;
}

int cmd_event(int argc, char **argv)
{
    std::vector<std::string> args(argv + 1, argv + argc);
    std::string error;
    const std::string json = camera_mock::event_json(args, error);
    if (json.empty()) {
        std::printf("%s\n", error.c_str());
        return 1;
    }
    if (!mock_udp::send_event(json)) {
        std::printf("no session; event not sent\n");
        return 1;
    }
    std::printf("event sent: %s\n", json.c_str());
    return 0;
}

int cmd_fault(int argc, char **argv)
{
    std::vector<std::string> args(argv + 1, argv + argc);
    camera_mock::Faults faults = mock_udp::faults();
    std::string error;
    if (!camera_mock::apply_fault_command(faults, args, error)) {
        std::printf("%s\n", error.c_str());
        return 1;
    }
    mock_udp::set_faults(faults);
    std::printf("faults: %s\n", camera_mock::describe(faults).c_str());
    return 0;
}

int cmd_media(int argc, char **argv)
{
    if (argc == 1) {
        std::printf("%u recordings\n",
                    static_cast<unsigned>(mock_udp::media_count()));
        return 0;
    }
    char *end = nullptr;
    const long count = argc == 2 ? std::strtol(argv[1], &end, 10) : -1;
    if (argc != 2 || end == argv[1] || *end != '\0' || count < 0 ||
        count > static_cast<long>(camera_mock::kMaxMediaCount)) {
        std::printf("usage: media [<0-%u>]\n",
                    static_cast<unsigned>(camera_mock::kMaxMediaCount));
        return 1;
    }
    mock_udp::set_media_count(static_cast<size_t>(count));
    std::printf("%ld recordings (until the next reset)\n", count);
    return 0;
}

esp_err_t add(const char *name, const char *help, const char *hint,
              esp_console_cmd_func_t func)
{
    esp_console_cmd_t cmd = {};
    cmd.command = name;
    cmd.help = help;
    cmd.hint = hint;
    cmd.func = func;
    return esp_console_cmd_register(&cmd);
}

}  // namespace

esp_err_t start()
{
    esp_console_repl_t *repl = nullptr;
    esp_console_repl_config_t repl_config = ESP_CONSOLE_REPL_CONFIG_DEFAULT();
    repl_config.prompt = "mock>";
#if CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG
    // The native USB port of an ESP32-S3 (#447): a board with only that port
    // works, and the installer's web serial reaches it like a UART bridge.
    esp_console_dev_usb_serial_jtag_config_t usb_config =
        ESP_CONSOLE_DEV_USB_SERIAL_JTAG_CONFIG_DEFAULT();
    esp_err_t err =
        esp_console_new_repl_usb_serial_jtag(&usb_config, &repl_config, &repl);
#else
    esp_console_dev_uart_config_t uart_config =
        ESP_CONSOLE_DEV_UART_CONFIG_DEFAULT();
    esp_err_t err =
        esp_console_new_repl_uart(&uart_config, &repl_config, &repl);
#endif
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Console: %s", esp_err_to_name(err));
        return err;
    }
    esp_console_register_help_command();
    add("status", "BLE, access point and UDP session counters", nullptr,
        cmd_status);
    add("close", "end the session from the camera side (CLOSE)", nullptr,
        cmd_close);
    add("ap", "turn the access point on or off", "on|off", cmd_ap);
    add("id", "show or set the camera MAC (after a reset)", "[MAC|default]",
        cmd_id);
    add("media", "show or set the number of recordings in the media list",
        "[N]", cmd_media);
    add("fault",
        "inject faults: drop/dup DATA (percent), late ACKs (ms), mute after "
        "login, battery and SD free space in the device info, BLE refusal, "
        "paging fields, battery events, end frame, H.265 flag, wrong mediaId; "
        "'fault off'",
        "off|drop N|dup N|lateack MS|mute on|off|battery N|off|sdfree MB|off|"
        "abort N|off|ble ok|battery|wifi|poweroff|paging "
        "hasmore|total|both|off|"
        "events S|off|endframe on|off|h265 on|off|wrongid on|off",
        cmd_fault);
    add("event", "send a camera event on channel 6 now",
        "battery N|poweroff|lowbattery|ota N", cmd_event);
    return esp_console_start_repl(repl);
}

}  // namespace mock_console
