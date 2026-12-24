# Hardware

TrailCamHub runs on several ESP32 boards; the board fixes what the hub can do
(modem, Ethernet, battery gauge, PSRAM, display), the [mode](modes.md)
decides how it is used. The single source for the list is
[`boards.json`](../boards.json): the web installer, CI and the capability
check in CI read it.

| Board | Target | Capabilities | Preset | Status |
|---|---|---|---|---|
| Waveshare ESP32-S3-A7670E-4G | esp32s3 | 4G modem, battery gauge, PSRAM, deep sleep | battery + push | main board, end-to-end tested |
| LilyGO T-Dongle-C5 | esp32c5 | display, button, web UI, PSRAM, deep sleep | mains + pull | boot and video download tested |
| LilyGO T-Dongle-S3 | esp32s3 | display, button, deep sleep; no PSRAM | mains + pull¹ | not tested on hardware |
| Waveshare ESP32-P4-NANO | esp32p4 | Ethernet (IP101), web UI, PSRAM; Wi-Fi/BLE over a C6 | mains + pull | in test |
| Waveshare ESP32-S3-ETH | esp32s3 | Ethernet (W5500), web UI, PSRAM, deep sleep | mains + pull | not tested on hardware |
| ESP32-WROOM-32D + SPI microSD | esp32 | deep sleep; no PSRAM, 4 MB flash | mains + pull¹ | not tested on hardware |

¹ Without a web UI the direction is push.

Pins, wiring and notes for the smaller boards are in [modes.md](modes.md#boards).
Wiring diagrams (38-pin and 30-pin boards) for the ESP32-WROOM-32D and its microSD reader: [wiring-wroom32d.md](wiring-wroom32d.md).
The 4G modem is described in [modem.md](modem.md).

**Optional OLED (#224):** `CONFIG_HUB_OLED` (menuconfig, "TrailCamHub: OLED display") shows the T-Dongle's status screens on an SSD1306 128x64 OLED over I2C (address 0x3C). On the main board it shares the MAX17048's bus (SDA 15, SCL 16); elsewhere give it pins of its own. Off by default, not tested on hardware yet.

**What you need besides the board:** a microSD card (FAT32, up to 32 GB
SDHC), a USB data cable, for the main board an 18650 cell, optionally a 6 V
solar panel and a SIM card with a data plan.

## Cameras

Which cameras were tried, and how to report one: [guide/compatibility.md](guide/compatibility.md). The protocol is in [protocol.md](protocol.md).

## Main board: Waveshare ESP32-S3-A7670E-4G

According to the [Waveshare documentation](https://docs.waveshare.com/ESP32-S3-A7670E-4G):

- ESP32-S3R8 with 512 KB SRAM, 8 MB octal PSRAM and 16 MB flash.
- A7670E LTE Cat-1 modem on the **native USB port of the ESP32-S3** (USB
  host, PPP), not on a UART. The S3 has a single USB PHY, so the console uses
  UART0 through the board's USB-to-UART bridge; the bridge and the modem
  share one USB-C port and DIP switches select which one is connected
  (**USB OFF** = modem on the S3, **4G ON** = modem powered).
- microSD slot on SDMMC in 1-bit mode (CLK GPIO5, CMD GPIO4, D0 GPIO6).
- 18650 holder, solar input and a MAX17048 fuel gauge on I2C (0x36,
  SDA 15, SCL 16). **The CAM DIP switch has to be ON for the gauge** (#412):
  with it OFF the I2C probe times out (`i2c.master: probe device timeout`) and
  the battery level stays unknown, even with a cell inserted. Probably the
  pull-ups of SDA/SCL sit on the switched camera supply; not checked against
  the schematic. Keep it ON also without a camera. While the gauge does not answer, the
  firmware tries three times at once and then at growing intervals (2 s up to
  5 min), resetting the I2C bus before each retry after a timeout.
- DIP switches for camera, USB hub and modem power, GNSS antenna connector,
  24-pin camera connector.

`sdkconfig.defaults` and `partitions.csv` target this board: 16 MB flash,
octal PSRAM, two 4 MB OTA slots, a 64 KB core dump partition and 64 KB NVS.
Board revisions V1 and V2 differ in some GPIOs (camera, I2C); the SD pins can
be changed in `menuconfig`.

Tested with a Sanyo NCR18650GA (3450 mAh) and a Waveshare 6 V / 5 W solar
panel, which matches the board's default solar setting.

### Temperature sensor on the cell (optional)

A DS18B20 (TO-92) fixed to the 18650 cell shows its temperature in `status`,
the check-in and the gallery. Not tested on hardware yet. All three wires fit
on the header side with the 3V3 pins; seen from the flat side of the sensor,
legs down:

| DS18B20      | Main board       |
| ------------ | ---------------- |
| left, GND    | GND (pin 5)      |
| middle, data | IO7 (pin 19)     |
| right, VDD   | 3V3 (pin 1 or 3) |

- A 4.7 kOhm resistor between data and 3V3. Never pull the line up to 5 V.
- GPIO 7 is also data line Y2 of the camera connector: **no camera module may
  be plugged into the board**. The CAM DIP switch stays ON (fuel gauge, see
  above).
- Other pin: `CONFIG_HUB_BATTERY_DS18B20_GPIO` (for example 2, on the other
  side, which the camera connector does not use). On an ESP32-WROOM-32D the
  sensor is off by default; with `CONFIG_HUB_BATTERY_DS18B20` it is on GPIO 4.
- With the [low-temperature charge cut-off](#low-temperature-charge-cut-off-optional)
  in the panel's minus line, take GND from the board, not from the panel side: the sensor wire would bridge the
  cut-off.

The value is for display only and does not control the charging.

### Low-temperature charge cut-off (optional)

Li-ion cells must not be charged below 0 °C, and the board's solar charger has
no temperature input. A small add-on circuit in the **minus line between the
panel and the solar input** disconnects the panel while the cell is cold. It
works without the firmware, is powered by the panel only, and the hub keeps
running from the cell. Charging over USB is **not** protected.

| Garden hub with panel | Box open |
| --- | --- |
| <img src="images/cold-switch/box-and-panel.jpg" width="380" alt="Closed junction box with the hub, connected to the solar panel"> | <img src="images/cold-switch/box-open.jpg" width="380" alt="Open junction box: main board in its acrylic case on the left, cut-off circuit on the right"> |
| **Cut-off, component side** | **Cut-off, solder side** |
| <img src="images/cold-switch/board-top.jpg" width="380" alt="Perfboard with LM393, MOSFET, screw terminal, resistors and capacitors"> | <img src="images/cold-switch/board-solder-side.jpg" width="380" alt="Solder side of the perfboard with insulated wire bridges"> |

The circuit's ground is panel minus, its supply panel plus. Panel plus goes
straight through to the board's solar input.

| Part | Value | Connection |
| --- | --- | --- |
| NTC, on the cell | 10 kOhm, B3950, 1 % | panel plus to node T |
| R1 | 27 kOhm, 1 % | node T to panel minus |
| R2, R3 | 100 kOhm each, 1 % | panel plus to node REF, node REF to panel minus |
| R4 (hysteresis) | 330 kOhm | LM393 pin 1 to node T |
| R5 (pull-up) | 10 kOhm | panel plus to LM393 pin 1 |
| C1 | 100 nF | LM393 pin 8 to pin 4 |
| C2, C3 | 100 nF each | node T and node REF to panel minus |
| U1 | LM393 | 8 = panel plus, 4 = panel minus, 3 = T, 2 = REF, 1 = output; 5 and 6 to panel minus |
| Q1 | IRLZ44N | gate = LM393 pin 1, source = panel minus, drain = minus of the board's solar input |

- Calculated thresholds: charging off below about +2.6 °C, on again above about
  +5.7 °C. **Not measured yet.**
- A broken NTC wire counts as cold (charging off). A shorted NTC is not caught
  (charging stays on).
- Only for 5–6 V panels; a higher voltage needs protection for the gate of Q1.
- Two LEDs, each with 2.2 kOhm in series: yellow across the panel input (panel
  delivers voltage), green across the output to the board (cut-off is
  switched through). Both on does not prove that the cell is charging; the hub's
  charge rate does ([hub battery](power-and-schedule.md#hub-battery)).
- Tested on the garden hub on 2026-12-24: switching through, disconnecting, and
  charging from the panel under an overcast sky.

### Open questions

- Modem power-control GPIO: the Waveshare FAQ names GPIO33, which collides
  with the S3R8's octal PSRAM.
- Power supply and modem peak current on battery.
- Switching temperatures of the low-temperature charge cut-off: calculated, not
  measured.
- LTE bands, SIM and antennas for the deployment location.

Camera credentials and SIM PINs must never be committed to the repository.
