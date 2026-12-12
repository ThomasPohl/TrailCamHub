#include <doctest/doctest.h>

#include <cstdint>
#include <string>
#include <vector>

#include "camera_event.hpp"
#include "mock_camera.hpp"

using namespace camera::artemis;

namespace
{
std::vector<std::uint8_t> bytes(const std::string &text)
{
    return std::vector<std::uint8_t>(text.begin(), text.end());
}
}  // namespace

TEST_CASE("camera events: records as the mock sends them (#515)")
{
    CameraEvent event;
    const auto battery =
        camera_mock::event_record(1, "{\"evtId\":2,\"percent\":85}");
    REQUIRE(parse_camera_event(battery.data(), battery.size(), event));
    CHECK(event.evt_id == 2);
    CHECK(event.kind == CameraEventKind::battery);
    CHECK(event.percent == 85);
    CHECK(describe_camera_event(event) == "battery 85 %");
    CHECK_FALSE(camera_event_ends_session(event));

    const auto off = camera_mock::event_record(2, "{\"evtId\":3}");
    REQUIRE(parse_camera_event(off.data(), off.size(), event));
    CHECK(event.kind == CameraEventKind::power_off_soon);
    CHECK(camera_event_ends_session(event));

    const auto low = camera_mock::event_record(3, "{\"evtId\":4}");
    REQUIRE(parse_camera_event(low.data(), low.size(), event));
    CHECK(event.kind == CameraEventKind::battery_low);
    CHECK_FALSE(camera_event_ends_session(event));
    CHECK(describe_camera_event(event) == "battery low");

    const auto ota =
        camera_mock::event_record(4, "{\"evtId\":6,\"progressPercent\":40}");
    REQUIRE(parse_camera_event(ota.data(), ota.size(), event));
    CHECK(event.kind == CameraEventKind::ota_progress);
    CHECK(describe_camera_event(event) == "firmware update 40 %");
}

TEST_CASE("camera events: without header, unknown ids, junk (#515)")
{
    CameraEvent event;
    // The TC100's records were 25-26 bytes: the JSON alone, with its NUL.
    auto plain = bytes("{\"evtId\":2,\"percent\":100}");
    plain.push_back(0);
    CHECK(plain.size() == 26);
    REQUIRE(parse_camera_event(plain.data(), plain.size(), event));
    CHECK(event.percent == 100);

    const auto ptz = bytes("{\"evtId\":100}");
    REQUIRE(parse_camera_event(ptz.data(), ptz.size(), event));
    CHECK(event.kind == CameraEventKind::other);
    CHECK(describe_camera_event(event) == "evtId 100");

    const auto out_of_range = bytes("{\"evtId\":2,\"percent\":180}");
    REQUIRE(
        parse_camera_event(out_of_range.data(), out_of_range.size(), event));
    CHECK(event.percent == -1);
    CHECK(describe_camera_event(event) == "battery ?");

    const auto no_id = bytes("{\"percent\":5}");
    CHECK_FALSE(parse_camera_event(no_id.data(), no_id.size(), event));
    const std::vector<std::uint8_t> binary = {0x12, 0x00, 0xff, 0x7b};
    CHECK_FALSE(parse_camera_event(binary.data(), binary.size(), event));
    CHECK_FALSE(parse_camera_event(nullptr, 0, event));
}
