/*
 * Reads the temperature of the hub's cell from a DS18B20 on a 1-Wire bus.
 */

#include <cstdint>
#include <mutex>

#include "esp_err.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "sdkconfig.h"

#include "ds18b20.hpp"
#include "hub_battery.hpp"

#if CONFIG_HUB_BATTERY_DS18B20
#include "onewire_bus.h"
#endif

namespace hub_battery
{

#if CONFIG_HUB_BATTERY_DS18B20

namespace
{

const char *TAG = "trailcamhub_battery";

// A reading takes about 0.8 s; callers in quick succession share one.
constexpr std::int64_t kReuseMs = 10000;

std::mutex s_lock;
bool s_tried = false;
bool s_ok = false;
int s_decidegrees = 0;
std::int64_t s_read_at_ms = 0;

esp_err_t command(onewire_bus_handle_t bus, std::uint8_t code)
{
    esp_err_t error = onewire_bus_reset(bus);
    if (error != ESP_OK) {
        return error;  // ESP_ERR_NOT_FOUND: no sensor answers
    }
    const std::uint8_t bytes[] = {kOneWireSkipRom, code};
    return onewire_bus_write_bytes(bus, bytes, sizeof(bytes));
}

esp_err_t measure(onewire_bus_handle_t bus, int &decidegrees)
{
    esp_err_t error = command(bus, kDs18b20Convert);
    if (error != ESP_OK) {
        return error;
    }
    // One tick more: the first one may be nearly over.
    vTaskDelay(pdMS_TO_TICKS(kDs18b20ConversionMs) + 1);
    error = command(bus, kDs18b20ReadScratchpad);
    if (error != ESP_OK) {
        return error;
    }
    std::uint8_t scratchpad[kDs18b20ScratchpadSize] = {};
    error = onewire_bus_read_bytes(bus, scratchpad, sizeof(scratchpad));
    if (error != ESP_OK) {
        return error;
    }
    return ds18b20_decode(scratchpad, decidegrees) ? ESP_OK
                                                   : ESP_ERR_INVALID_RESPONSE;
}

// The bus exists only during a reading: it holds two RMT channels, and the
// hub reads the sensor once per check-in.
esp_err_t read_sensor(int &decidegrees)
{
    onewire_bus_config_t bus_config = {};
    bus_config.bus_gpio_num = CONFIG_HUB_BATTERY_DS18B20_GPIO;
    // In addition to the external 4.7 kOhm; keeps the line high without a
    // sensor.
    bus_config.flags.en_pull_up = 1;
    onewire_bus_rmt_config_t rmt_config = {};
    rmt_config.max_rx_bytes = kDs18b20ScratchpadSize;
    onewire_bus_handle_t bus = nullptr;
    esp_err_t error = onewire_new_bus_rmt(&bus_config, &rmt_config, &bus);
    if (error != ESP_OK) {
        return error;
    }
    error = measure(bus, decidegrees);
    onewire_bus_del(bus);
    return error;
}

}  // namespace

bool temperature_supported()
{
    return true;
}

bool read_temperature(int &decidegrees)
{
    std::lock_guard<std::mutex> guard(s_lock);
    const std::int64_t now_ms = esp_timer_get_time() / 1000;
    if (!s_tried || now_ms - s_read_at_ms >= kReuseMs) {
        int value = 0;
        const esp_err_t error = read_sensor(value);
        const bool ok = error == ESP_OK;
        // The sensor is optional: a change is logged once.
        if (!ok && (!s_tried || s_ok)) {
            if (error == ESP_ERR_NOT_FOUND) {
                ESP_LOGI(TAG, "No DS18B20 temperature sensor on GPIO %d",
                         CONFIG_HUB_BATTERY_DS18B20_GPIO);
            } else {
                ESP_LOGW(TAG, "Could not read the DS18B20 on GPIO %d: %s",
                         CONFIG_HUB_BATTERY_DS18B20_GPIO,
                         esp_err_to_name(error));
            }
        }
        s_tried = true;
        s_ok = ok;
        s_decidegrees = value;
        s_read_at_ms = esp_timer_get_time() / 1000;
    }
    if (s_ok) {
        decidegrees = s_decidegrees;
    }
    return s_ok;
}

#else

bool temperature_supported()
{
    return false;
}

bool read_temperature(int &)
{
    return false;
}

#endif  // CONFIG_HUB_BATTERY_DS18B20

}  // namespace hub_battery
