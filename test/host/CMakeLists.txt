# Host unit tests for the hardware-independent firmware logic.
#
#   cmake -S test/host -B build-host && cmake --build build-host
#   ctest --test-dir build-host --output-on-failure
cmake_minimum_required(VERSION 3.16)
project(trailcamhub_host_tests LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# For clang-tidy (.github/scripts/static-analysis.sh).
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# doctest is header-only; only its header is used (SOURCE_SUBDIR skips its
# CMake project).
include(FetchContent)
FetchContent_Declare(
    doctest
    GIT_REPOSITORY https://github.com/doctest/doctest.git
    GIT_TAG v2.5.3
    GIT_SHALLOW TRUE
    SOURCE_SUBDIR do-not-add)
FetchContent_MakeAvailable(doctest)

set(repo_root ${CMAKE_CURRENT_SOURCE_DIR}/../..)
set(ble_dir ${repo_root}/components/camera_ble)
set(link_dir ${repo_root}/components/camera_link)
set(session_dir ${repo_root}/components/session_controller)
set(ui_dir ${repo_root}/components/dongle_ui)
set(oled_dir ${repo_root}/components/oled_ui)
set(web_dir ${repo_root}/components/web_ui)
set(config_dir ${repo_root}/components/hub_config)
set(console_dir ${repo_root}/components/hub_console)
set(uplink_dir ${repo_root}/components/uplink)
set(mp4_dir ${repo_root}/components/mp4_mux)
set(time_dir ${repo_root}/components/time_sync)
set(wifi_dir ${repo_root}/components/camera_wifi)
set(schedule_dir ${repo_root}/components/schedule)
set(sd_log_dir ${repo_root}/components/sd_log)
set(ota_dir ${repo_root}/components/ota_update)
set(modem_dir ${repo_root}/components/modem_uplink)
set(battery_dir ${repo_root}/components/hub_battery)
set(copro_dir ${repo_root}/components/coprocessor_update)
set(diag_dir ${repo_root}/components/diagnostics)
set(mock_dir ${repo_root}/tools/camera_mock/core)

add_executable(host_tests
    test_main.cpp
    test_coprocessor_version.cpp
    test_cycle_record.cpp
    test_ble_advertising.cpp
    test_ble_wifi_response.cpp
    test_button_detector.cpp
    test_camera_mock.cpp
    test_gatt_profile.cpp
    test_hex_payload.cpp
    test_artemis_crypto.cpp
    test_artemis_json.cpp
    test_artemis_login.cpp
    test_camera_clock.cpp
    test_artemis_message.cpp
    test_artemis_reassembler.cpp
    test_battery_level.cpp
    test_ds18b20.cpp
    test_media_list.cpp
    test_media_list_flow.cpp
    test_camera_event.cpp
    test_media_transfer.cpp
    test_bulk_reassembler.cpp
    test_bulk_stream.cpp
    test_bulk_side_channel.cpp
    test_device_info.cpp
    test_camera_settings.cpp
    test_action_queue.cpp
    test_camera_action.cpp
    test_catalog_file.cpp
    test_media_catalog.cpp
    test_media_files.cpp
    test_media_store.cpp
    test_found_cameras.cpp
    test_mp4_mux.cpp
    test_mp4_body.cpp
    test_ota_policy.cpp
    test_modem_operator.cpp
    test_time_policy.cpp
    test_pppp_session.cpp
    test_playback.cpp
    test_playback_decoder.cpp
    test_prelogin.cpp
    test_video_stats.cpp
    test_thumbnail_queue.cpp
    test_deferred_command.cpp
    test_playback_policy.cpp
    test_schedule_plan.cpp
    test_scheduler_step.cpp
    test_sun.cpp
    test_energy.cpp
    test_sd_log_files.cpp
    test_session_fsm.cpp
    test_status_screen.cpp
    test_oled_renderer.cpp
    test_screen_renderer.cpp
    test_udp_packets.cpp
    test_web_paths.cpp
    test_hub_console.cpp
    test_uplink_protocol.cpp
    test_data_usage.cpp
    test_push_protocol.cpp
    test_video_request.cpp
    test_delete_request.cpp
    test_wifi_disconnect_policy.cpp
    ${ble_dir}/ble_advertising.cpp
    ${ble_dir}/ble_wifi_response.cpp
    ${ble_dir}/gatt_profile.cpp
    ${ble_dir}/hex_payload.cpp
    ${link_dir}/artemis_aes128.cpp
    ${link_dir}/artemis_crypto.cpp
    ${link_dir}/artemis_json.cpp
    ${link_dir}/camera_clock.cpp
    ${link_dir}/artemis_login.cpp
    ${link_dir}/artemis_message.cpp
    ${link_dir}/artemis_reassembler.cpp
    ${link_dir}/media_list.cpp
    ${link_dir}/media_list_flow.cpp
    ${link_dir}/camera_event.cpp
    ${link_dir}/media_transfer.cpp
    ${link_dir}/bulk_reassembler.cpp
    ${link_dir}/bulk_stream.cpp
    ${link_dir}/frame_reorder.cpp
    ${link_dir}/video_stats.cpp
    ${link_dir}/thumbnail_queue.cpp
    ${link_dir}/playback_policy.cpp
    ${link_dir}/playback_decoder.cpp
    ${link_dir}/playback_record.cpp
    ${link_dir}/playback_stream.cpp
    ${link_dir}/device_info.cpp
    ${link_dir}/camera_settings.cpp
    ${link_dir}/catalog_file.cpp
    ${link_dir}/camera_action.cpp
    ${link_dir}/action_queue.cpp
    ${link_dir}/action_store.cpp
    ${link_dir}/action_confirm.cpp
    ${link_dir}/media_catalog.cpp
    ${link_dir}/media_files.cpp
    ${link_dir}/found_cameras.cpp
    ${link_dir}/camera_prelogin.cpp
    ${link_dir}/camera_udp_packets.cpp
    ${link_dir}/pppp_session.cpp
    ${session_dir}/session_fsm.cpp
    ${ui_dir}/button_detector.cpp
    ${ui_dir}/status_screen.cpp
    ${ui_dir}/screen_renderer.cpp
    ${oled_dir}/oled_renderer.cpp
    ${ui_dir}/font5x7.cpp
    ${web_dir}/web_paths.cpp
    ${config_dir}/hub_config_rules.cpp
    ${console_dir}/command_parser.cpp
    ${uplink_dir}/uplink_protocol.cpp
    ${uplink_dir}/video_request.cpp
    ${uplink_dir}/delete_request.cpp
    ${uplink_dir}/mp4_body.cpp
    ${uplink_dir}/data_usage.cpp
    ${uplink_dir}/push_protocol.cpp
    ${mp4_dir}/mp4_mux.cpp
    ${mp4_dir}/mp4_file_source.cpp
    ${time_dir}/time_policy.cpp
    ${wifi_dir}/disconnect_policy.cpp
    ${schedule_dir}/schedule_plan.cpp
    ${schedule_dir}/sun.cpp
    ${schedule_dir}/energy.cpp
    ${schedule_dir}/scheduler_step.cpp
    ${sd_log_dir}/log_files.cpp
    ${ota_dir}/ota_policy.cpp
    ${modem_dir}/modem_operator.cpp
    ${copro_dir}/coprocessor_version.cpp
    ${battery_dir}/battery_level.cpp
    ${battery_dir}/ds18b20.cpp
    ${diag_dir}/cycle_record.cpp
    ${mock_dir}/ble_frames.cpp
    ${mock_dir}/capture_fixtures.cpp
    ${mock_dir}/mock_camera.cpp
    ${mock_dir}/mock_wire.cpp)
target_include_directories(host_tests PRIVATE ${ble_dir} ${link_dir} ${mp4_dir} ${time_dir}
                                              ${session_dir} ${ui_dir} ${oled_dir}
                                              ${web_dir}
                                              ${config_dir}/include
                                              ${console_dir} ${uplink_dir}
                                              ${wifi_dir} ${schedule_dir}
                                              ${sd_log_dir} ${ota_dir}/include ${modem_dir}/include ${battery_dir}
                                              ${copro_dir} ${diag_dir}
                                              ${mock_dir})
target_include_directories(host_tests SYSTEM PRIVATE ${doctest_SOURCE_DIR})
# The camera mock's pictures (tools/camera_mock/fixtures).
target_compile_definitions(host_tests PRIVATE
    MOCK_FIXTURE_DIR="${repo_root}/tools/camera_mock/fixtures")
target_compile_options(host_tests PRIVATE -Wall -Wextra -Werror)

# -DHOST_TESTS_SANITIZE=ON runs the tests with AddressSanitizer and
# UndefinedBehaviorSanitizer; any finding fails the test run. The parsers
# under test read bytes from the camera, so out-of-bounds reads matter.
option(HOST_TESTS_SANITIZE "Build the host tests with ASan and UBSan" OFF)
if(HOST_TESTS_SANITIZE)
    set(sanitize_flags -fsanitize=address,undefined
                       -fno-sanitize-recover=undefined
                       -fno-omit-frame-pointer)
    target_compile_options(host_tests PRIVATE ${sanitize_flags})
    target_link_options(host_tests PRIVATE ${sanitize_flags})
endif()

# Builds an MP4 from files of a video download, for checking it with ffmpeg
# or a player (not part of the tests): mp4_tool video.h264 audio.aac out.mp4
add_executable(mp4_tool mp4_tool.cpp ${mp4_dir}/mp4_mux.cpp)
target_include_directories(mp4_tool PRIVATE ${mp4_dir})
target_compile_options(mp4_tool PRIVATE -Wall -Wextra -Werror)

enable_testing()
add_test(NAME host_tests COMMAND host_tests)

# The camera session (components/camera_link/camera_*.cpp, ESP-IDF code) run
# against the camera mock over real UDP sockets on the loopback interface:
# esp_stubs stands in for the ESP-IDF headers, session/host_esp.cpp for what
# they provide, and the SD card is a directory. Runs in real time.
file(GLOB session_link_sources CONFIGURE_DEPENDS ${link_dir}/*.cpp)
list(REMOVE_ITEM session_link_sources ${link_dir}/sd_writer.cpp)
add_executable(session_tests
    test_main.cpp
    session/host_esp.cpp
    session/mock_server.cpp
    session/test_session.cpp
    ${session_link_sources}
    ${mp4_dir}/mp4_mux.cpp
    ${time_dir}/time_policy.cpp
    ${mock_dir}/ble_frames.cpp
    ${mock_dir}/capture_fixtures.cpp
    ${mock_dir}/mock_camera.cpp
    ${mock_dir}/mock_wire.cpp)
# esp_stubs first: its headers stand in for the ESP-IDF ones of the same name.
target_include_directories(session_tests BEFORE PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/esp_stubs)
target_include_directories(session_tests PRIVATE
    ${link_dir} ${link_dir}/include ${mp4_dir} ${time_dir}
    ${time_dir}/include ${mock_dir} ${CMAKE_CURRENT_SOURCE_DIR}/session)
target_include_directories(session_tests SYSTEM PRIVATE ${doctest_SOURCE_DIR})
target_compile_definitions(session_tests PRIVATE
    HOST_SD_ROOT="${CMAKE_BINARY_DIR}/sd-card"
    MOCK_FIXTURE_DIR="${repo_root}/tools/camera_mock/fixtures")
target_compile_options(session_tests PRIVATE -Wall -Wextra -Werror)
find_package(Threads REQUIRED)
target_link_libraries(session_tests PRIVATE Threads::Threads)
if(HOST_TESTS_SANITIZE)
    target_compile_options(session_tests PRIVATE ${sanitize_flags})
    target_link_options(session_tests PRIVATE ${sanitize_flags})
endif()
add_test(NAME session_tests COMMAND session_tests)
set_tests_properties(session_tests PROPERTIES TIMEOUT 300)

# The same session cases on an in-process network with a virtual clock
# (#354): the camera mock is called from the session's own thread, time only
# passes while the session waits, and nothing sleeps, so the cases that
# depend on time are exact. camera_udp_transport.cpp is replaced by the
# virtual sockets (session/virtual_net.cpp); socket(), bind(), setsockopt()
# and close() are redirected there by the linker.
set(session_virtual_link_sources ${session_link_sources})
list(REMOVE_ITEM session_virtual_link_sources
    ${link_dir}/camera_udp_transport.cpp)
add_executable(session_virtual_tests
    test_main.cpp
    session/host_esp.cpp
    session/mock_server_virtual.cpp
    session/virtual_net.cpp
    session/test_session.cpp
    ${session_virtual_link_sources}
    ${mp4_dir}/mp4_mux.cpp
    ${time_dir}/time_policy.cpp
    ${mock_dir}/ble_frames.cpp
    ${mock_dir}/capture_fixtures.cpp
    ${mock_dir}/mock_camera.cpp
    ${mock_dir}/mock_wire.cpp)
target_include_directories(session_virtual_tests BEFORE PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/esp_stubs)
target_include_directories(session_virtual_tests PRIVATE
    ${link_dir} ${link_dir}/include ${mp4_dir} ${time_dir}
    ${time_dir}/include ${mock_dir} ${CMAKE_CURRENT_SOURCE_DIR}/session)
target_include_directories(session_virtual_tests SYSTEM PRIVATE
    ${doctest_SOURCE_DIR})
target_compile_definitions(session_virtual_tests PRIVATE
    HOST_VIRTUAL_LINK=1
    HOST_SD_ROOT="${CMAKE_BINARY_DIR}/sd-card-virtual"
    MOCK_FIXTURE_DIR="${repo_root}/tools/camera_mock/fixtures")
target_compile_options(session_virtual_tests PRIVATE -Wall -Wextra -Werror)
target_link_options(session_virtual_tests PRIVATE
    -Wl,--wrap=socket -Wl,--wrap=bind -Wl,--wrap=setsockopt -Wl,--wrap=close)
target_link_libraries(session_virtual_tests PRIVATE Threads::Threads)
if(HOST_TESTS_SANITIZE)
    target_compile_options(session_virtual_tests PRIVATE ${sanitize_flags})
    target_link_options(session_virtual_tests PRIVATE ${sanitize_flags})
endif()
add_test(NAME session_virtual_tests COMMAND session_virtual_tests)
set_tests_properties(session_virtual_tests PROPERTIES TIMEOUT 120)

# The whole hub cycle (#446): the real cycle components with NVS in memory,
# a virtual wall clock and simulated restarts and deep sleeps
# (cycle/host_cycle.cpp). cycle/stubs comes before esp_stubs.
add_executable(cycle_tests
    test_main.cpp
    cycle/host_cycle.cpp
    cycle/test_cycle.cpp
    cycle/host_http.cpp
    cycle/test_http.cpp
    cycle/test_day.cpp
    ${uplink_dir}/http_util.cpp
    ${uplink_dir}/data_usage.cpp
    ${uplink_dir}/data_usage_store.cpp
    ${repo_root}/components/schedule_state/schedule_state.cpp
    ${config_dir}/hub_config.cpp
    ${config_dir}/hub_config_rules.cpp
    ${schedule_dir}/schedule_plan.cpp
    ${schedule_dir}/sun.cpp
    ${schedule_dir}/energy.cpp
    ${schedule_dir}/scheduler_step.cpp)
target_include_directories(cycle_tests BEFORE PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/cycle/stubs
    ${CMAKE_CURRENT_SOURCE_DIR}/esp_stubs)
target_include_directories(cycle_tests PRIVATE
    ${repo_root}/components/schedule_state/include ${config_dir}/include
    ${schedule_dir} ${time_dir}/include ${uplink_dir}
    ${CMAKE_CURRENT_SOURCE_DIR}/cycle)
target_include_directories(cycle_tests SYSTEM PRIVATE ${doctest_SOURCE_DIR})
target_compile_options(cycle_tests PRIVATE -Wall -Wextra -Werror)
# The components' wall clock is the test's (host_cycle.cpp).
target_link_options(cycle_tests PRIVATE -Wl,--wrap=gettimeofday -Wl,--wrap=time)
if(HOST_TESTS_SANITIZE)
    target_compile_options(cycle_tests PRIVATE ${sanitize_flags})
    target_link_options(cycle_tests PRIVATE ${sanitize_flags})
endif()
add_test(NAME cycle_tests COMMAND cycle_tests)
