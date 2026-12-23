#pragma once

// The hub's own battery. On the Waveshare ESP32-S3-A7670E-4G a MAX17048 fuel
// gauge on I2C measures the cell (CONFIG_HUB_BATTERY_MAX17048); other boards
// have no measurement and report "unknown".
//
// Thread-safe: the console, the uplink and the memory log read it.

namespace hub_battery
{

struct Reading {
    int millivolts = -1;     // cell voltage; -1 = unknown
    int percent = -1;        // the percentage that is reported; -1 = unknown
    int gauge_percent = -1;  // the gauge's own state of charge; -1 = unknown
    // Whether the gauge gave its charge rate; without it the two values below
    // mean nothing.
    bool rate_known = false;
    // Change of the charge in 0.001 %/h (MAX17048 CRATE); 0 when unknown.
    int rate_millipercent_per_hour = 0;
    // The cell is being charged (e.g. by the solar panel).
    bool charging = false;
};

// True when the board measures its battery (Kconfig).
bool supported();

// Name of the measurement, e.g. "MAX17048"; "none" without one.
const char *source_name();

// Reads the gauge now. False when the board has no measurement or the gauge
// does not answer (for example no cell inserted); `out` is then "unknown".
bool read(Reading &out);

// The battery level in percent, or -1 if unknown.
int percent();

// True if the cell holds enough voltage to switch the modem on
// (CONFIG_HUB_BATTERY_MODEM_MIN_MV); also true when the battery is unknown.
// `millivolts` receives the voltage read (-1 unknown).
bool modem_allowed(int &millivolts);

// `power auto` (#417): whether a cell is present, from the gauge at boot. It
// tries a few times and keeps the last answer over deep sleep (a hiccup does
// not lose a cell, see `cell_present()`); false on boards without a gauge.
// Call once at start.
bool detect_cell();

// Checks the mode against the gauge: returns the warning text when a battery
// is detected while the hub runs in mains mode, otherwise nullptr. Reads the
// gauge. With `log_once` the warning is also logged, at most once per boot.
const char *power_mode_warning(bool mains, bool log_once);

// True when the build reads a DS18B20 on the cell (Kconfig). The sensor itself
// is optional.
bool temperature_supported();

// Temperature of the cell in 0.1 degrees Celsius; false (and `decidegrees`
// unchanged) without a valid reading. Blocks for about 0.8 s, except when the
// last attempt is less than 10 s old. Not for timer callbacks.
bool read_temperature(int &decidegrees);

// Writes the reading to the log, with `stage` naming the occasion.
void log_reading(const char *stage);

// The I2C master bus of the gauge (an i2c_master_bus_handle_t), opened if
// needed, so that another device (the OLED, #224) can share it; nullptr when
// the board has no gauge or the bus cannot be opened.
void *i2c_bus();

}  // namespace hub_battery
