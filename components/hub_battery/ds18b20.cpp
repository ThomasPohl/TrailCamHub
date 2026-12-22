#include "ds18b20.hpp"

namespace hub_battery
{

std::uint8_t onewire_crc8(const std::uint8_t *data, std::size_t size)
{
    std::uint8_t crc = 0;
    for (std::size_t i = 0; i < size; ++i) {
        crc = (std::uint8_t)(crc ^ data[i]);
        for (int bit = 0; bit < 8; ++bit) {
            const bool carry = (crc & 1) != 0;
            crc = (std::uint8_t)(crc >> 1);
            if (carry) {
                crc = (std::uint8_t)(crc ^ 0x8C);
            }
        }
    }
    return crc;
}

bool ds18b20_decode(const std::uint8_t (&scratchpad)[kDs18b20ScratchpadSize],
                    int &decidegrees)
{
    if (onewire_crc8(scratchpad, kDs18b20ScratchpadSize - 1) !=
        scratchpad[kDs18b20ScratchpadSize - 1]) {
        return false;
    }
    // The low five bits of the configuration register always read as 1.
    if ((scratchpad[4] & 0x1F) != 0x1F) {
        return false;
    }
    // Two's complement in 1/16 degree.
    const int raw =
        (std::int16_t)(std::uint16_t)(scratchpad[0] | (scratchpad[1] << 8));
    constexpr int kPowerOnValue = 85 * 16;
    if (raw == kPowerOnValue || raw < -55 * 16 || raw > 125 * 16) {
        return false;
    }
    const int scaled = raw * 10;
    decidegrees = (scaled + (scaled < 0 ? -8 : 8)) / 16;
    return true;
}

}  // namespace hub_battery
