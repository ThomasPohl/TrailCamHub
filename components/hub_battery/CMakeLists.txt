# The hub's own battery: battery_level.cpp and ds18b20.cpp are pure logic (also
# built by the host tests), hub_battery.cpp reads the MAX17048 fuel gauge over
# I2C, battery_temperature.cpp a DS18B20 over 1-Wire. The 1-Wire driver depends
# on the target, not on Kconfig, because ESP-IDF resolves requirements before
# the configuration is known.
set(priv_requires esp_driver_i2c esp_timer freertos)
if(IDF_TARGET STREQUAL "esp32" OR IDF_TARGET STREQUAL "esp32s3")
    list(APPEND priv_requires espressif__onewire_bus)
endif()

idf_component_register(SRCS "battery_level.cpp" "hub_battery.cpp"
                            "ds18b20.cpp" "battery_temperature.cpp"
                       INCLUDE_DIRS "include"
                       PRIV_INCLUDE_DIRS "."
                       PRIV_REQUIRES ${priv_requires})
