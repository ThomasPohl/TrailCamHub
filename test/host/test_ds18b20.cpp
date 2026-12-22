#include <cstdint>

#include "doctest/doctest.h"

#include "ds18b20.hpp"

using namespace hub_battery;

namespace
{

// A scratchpad with the raw temperature and a matching CRC.
bool decode(std::uint16_t raw, int &decidegrees, std::uint8_t config = 0x7F)
{
    std::uint8_t pad[kDs18b20ScratchpadSize] = {(std::uint8_t)(raw & 0xFF),
                                                (std::uint8_t)(raw >> 8),
                                                0x4B,
                                                0x46,
                                                config,
                                                0xFF,
                                                0x0C,
                                                0x10,
                                                0};
    pad[8] = onewire_crc8(pad, 8);
    return ds18b20_decode(pad, decidegrees);
}

}  // namespace

TEST_CASE("ds18b20: CRC-8 of the 1-Wire bus")
{
    // Example of Maxim's application note 27.
    const std::uint8_t rom[] = {0x02, 0x1C, 0xB8, 0x01, 0x00, 0x00, 0x00};
    CHECK(onewire_crc8(rom, sizeof(rom)) == 0xA2);
}

TEST_CASE("ds18b20: temperatures of the data sheet, rounded to 0.1 degrees")
{
    int value = 0;
    REQUIRE(decode(0x07D0, value));
    CHECK(value == 1250);
    REQUIRE(decode(0x0191, value));
    CHECK(value == 251);  // 25.0625
    REQUIRE(decode(0x0008, value));
    CHECK(value == 5);
    REQUIRE(decode(0x0000, value));
    CHECK(value == 0);
    REQUIRE(decode(0xFFF8, value));
    CHECK(value == -5);
    REQUIRE(decode(0xFF5E, value));
    CHECK(value == -101);  // -10.125
    REQUIRE(decode(0xFC90, value));
    CHECK(value == -550);
}

TEST_CASE("ds18b20: invalid readings are refused")
{
    int value = 123;
    CHECK_FALSE(decode(0x0550, value));  // 85 degrees: value after power-on
    CHECK_FALSE(decode(0x07D1, value));  // above the range
    CHECK_FALSE(decode(0xFC8F, value));  // below the range
    CHECK_FALSE(decode(0x0191, value, 0x00));
    const std::uint8_t low[kDs18b20ScratchpadSize] = {};
    CHECK_FALSE(ds18b20_decode(low, value));  // bus stuck low, CRC is valid
    std::uint8_t high[kDs18b20ScratchpadSize];
    for (std::uint8_t &byte : high) {
        byte = 0xFF;
    }
    CHECK_FALSE(ds18b20_decode(high, value));  // nobody answers
    CHECK(value == 123);
}
