#pragma once

// Decoding of the DS18B20's scratchpad. No ESP-IDF dependencies, so the host
// tests build it.

#include <cstddef>
#include <cstdint>

namespace hub_battery
{

// 1-Wire commands. There is one sensor on the bus, so it is not addressed.
constexpr std::uint8_t kOneWireSkipRom = 0xCC;
constexpr std::uint8_t kDs18b20Convert = 0x44;
constexpr std::uint8_t kDs18b20ReadScratchpad = 0xBE;

constexpr std::size_t kDs18b20ScratchpadSize = 9;
// Longest conversion (12 bits), from the data sheet.
constexpr int kDs18b20ConversionMs = 750;

// CRC-8 of the 1-Wire bus (polynomial x^8 + x^5 + x^4 + 1, LSB first).
std::uint8_t onewire_crc8(const std::uint8_t *data, std::size_t size);

// Temperature in 0.1 degrees Celsius from the scratchpad. False if the data
// is not a valid reading: wrong CRC, a bus stuck low (all zero, which has a
// valid CRC), out of the sensor's range, or 85.0 degrees, the value after
// power-on, which means that no conversion took place.
bool ds18b20_decode(const std::uint8_t (&scratchpad)[kDs18b20ScratchpadSize],
                    int &decidegrees);

}  // namespace hub_battery
