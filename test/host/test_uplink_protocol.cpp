#include <doctest/doctest.h>

#include <string>

#include "uplink_protocol.hpp"

using namespace uplink;

TEST_CASE("check-in body lists every camera with its delta media")
{
    CheckinRequest request;
    request.hub_firmware = "0.5.0";

    CameraReport garden;
    garden.cam_id = "F4C15606ED3B";
    garden.read_at = 1766505900;
    garden.model = "TC100";
    garden.firmware = "2.3.0.3";
    garden.bat_percent = 78;
    garden.sd_free_mb = 28412;
    garden.media = {{4136037234, 100, 36, 0, 1766505692},
                    {3987654321, 100, 35, 2, 1766505600},
                    {2871466130, 100, 34, 7, 1766505500}};

    CameraReport meadow;
    meadow.cam_id = "A1B2C3D4E5F6";
    request.cameras = {garden, meadow};

    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"0.5.0\",\"cameras\":["
          "{\"camId\":\"F4C15606ED3B\",\"readAt\":1766505900,"
          "\"model\":\"TC100\",\"firmware\":\"2.3.0.3\",\"batPercent\":78,"
          "\"sdFreeMB\":28412,\"media\":[{\"mediaId\":4136037234,"
          "\"dir\":100,\"num\":36,\"fileType\":0,\"mediaTime\":1766505692},"
          "{\"mediaId\":3987654321,\"dir\":100,\"num\":35,\"fileType\":2,"
          "\"mediaTime\":1766505600}]},"
          "{\"camId\":\"A1B2C3D4E5F6\",\"media\":[]}]}");
}

TEST_CASE("check-in body without cameras")
{
    CheckinRequest request;
    request.hub_firmware = "dev";
    request.hub_bat_percent = 91;
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"hubBatPercent\":91,\"cameras\":[]}");
}

TEST_CASE("check-in body with a limit for the thumbnail uploads")
{
    CheckinRequest request;
    request.hub_firmware = "dev";
    request.max_thumb_uploads = 4;
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"maxThumbUploads\":4,\"cameras\":[]}");
    request.max_thumb_uploads = 0;
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"maxThumbUploads\":0,\"cameras\":[]}");
}

TEST_CASE("strings are JSON-escaped")
{
    CHECK(json_escape("a\"b\\c\nd") == "a\\\"b\\\\c\\nd");
    CHECK(json_escape(std::string("\x01", 1)) == "\\u0001");
}

TEST_CASE("check-in response is read per camera")
{
    const std::string json =
        "{\"serverTime\":1766506000,\"cameras\":["
        "{\"camId\":\"F4C15606ED3B\",\"accepted\":true,\"resync\":false,"
        "\"thumbUploads\":[{\"mediaId\":4136037234,\"url\":\"https://bucket."
        "s3.eu-central-1.amazonaws.com/thumb/F4/4136037234.jpg?X-Amz-Signature="
        "ab%2Fcd&x=1\"},{\"mediaId\":3987654321,\"url\":\"http://insecure."
        "example/\"},{\"mediaId\":0,\"url\":\"https://bucket.example/\"}],"
        "\"commands\":[{\"id\":\"c-1\",\"type\":\"requestVideo\","
        "\"mediaId\":3987654321,\"uploadUrl\":\"https://bucket.example/"
        "video/F4/3987654321.mp4?X-Amz-Signature=ef\"},"
        "{\"id\":\"c-2\",\"type\":\"requestVideo\",\"mediaId\":7,"
        "\"uploadUrl\":\"http://insecure.example/\"}]},"
        "{\"camId\":\"A1B2C3D4E5F6\",\"accepted\":true,\"resync\":true,"
        "\"thumbUploads\":[],\"commands\":[]},"
        "{\"camId\":\"OTHER\",\"accepted\":false,\"resync\":false,"
        "\"thumbUploads\":[],\"commands\":[]}],"
        "\"config\":{\"cameraPlan\":\"05:00-09:00=30,*=120\","
        "\"checkinIntervalS\":1800}}";

    CheckinResponse response;
    REQUIRE(parse_checkin_response(json, response));
    CHECK(response.server_time == 1766506000);
    CHECK(response.has_camera_plan);
    CHECK(response.camera_plan == "05:00-09:00=30,*=120");
    CHECK(response.checkin_interval_s == 1800);
    REQUIRE(response.cameras.size() == 3);

    const CameraCheckin &garden = response.cameras[0];
    CHECK(garden.cam_id == "F4C15606ED3B");
    CHECK(garden.accepted);
    CHECK_FALSE(garden.resync);
    // The http URL and the invalid mediaId are rejected.
    REQUIRE(garden.thumb_uploads.size() == 1);
    CHECK(garden.thumb_uploads[0].media_id == 4136037234);
    CHECK(garden.thumb_uploads[0].url.find("X-Amz-Signature=ab%2Fcd") !=
          std::string::npos);
    REQUIRE(garden.commands.size() == 2);
    CHECK(garden.commands[0].id == "c-1");
    CHECK(garden.commands[0].media_id == 3987654321);
    CHECK(garden.commands[0].upload_url ==
          "https://bucket.example/video/F4/3987654321.mp4?X-Amz-Signature=ef");
    // Only https upload URLs are taken.
    CHECK(garden.commands[1].upload_url.empty());

    CHECK(response.cameras[1].resync);
    CHECK(response.cameras[1].thumb_uploads.empty());
    CHECK_FALSE(response.cameras[2].accepted);
}

TEST_CASE("a check-in response without a schedule leaves it to the hub")
{
    CheckinResponse response;
    REQUIRE(parse_checkin_response(
        "{\"serverTime\":1,\"cameras\":[],\"config\":{\"cameraPlan\":null,"
        "\"checkinIntervalS\":null}}",
        response));
    CHECK_FALSE(response.has_camera_plan);
    CHECK(response.checkin_interval_s == -1);
    // An older backend.
    REQUIRE(parse_checkin_response(
        "{\"serverTime\":1,\"cameras\":[],\"config\":{\"sleepIntervalS\":"
        "1800}}",
        response));
    CHECK_FALSE(response.has_camera_plan);
    CHECK(response.checkin_interval_s == -1);
}

TEST_CASE("a check-in response carries the power setting only when valid")
{
    const auto parse = [](const std::string &config) {
        CheckinResponse response;
        REQUIRE(parse_checkin_response(
            "{\"serverTime\":1,\"cameras\":[],\"config\":" + config + "}",
            response));
        return response.power_setting;
    };
    for (const char *value : {"auto", "mains", "battery"}) {
        CHECK(parse(std::string("{\"powerSetting\":\"") + value + "\"}") ==
              value);
    }
    // Unknown values, null and an older backend leave the setting alone.
    CHECK(parse("{\"powerSetting\":\"solar\"}").empty());
    CHECK(parse("{\"powerSetting\":null}").empty());
    CHECK(parse("{\"powerSetting\":\"MAINS\"}").empty());
    CHECK(parse("{\"cameraPlan\":\"*=60\"}").empty());
}

TEST_CASE("the check-in carries the schedule")
{
    CheckinRequest request;
    request.hub_firmware = "dev";
    request.schedule.present = true;
    request.schedule.camera_plan = "05:00-09:00=30,*=120";
    request.schedule.camera_plan_origin = "remote";
    request.schedule.checkin_interval_s = 1800;
    request.schedule.checkin_origin = "built-in";
    request.schedule.next_camera_read_at = 1766506000;
    request.schedule.sleeps = true;
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"schedule\":{\"cameraPlan\":"
          "\"05:00-09:00=30,*=120\",\"cameraPlanOrigin\":\"remote\","
          "\"checkinIntervalS\":1800,\"checkinOrigin\":\"built-in\","
          "\"nextCameraReadAt\":1766506000,\"sleeps\":true},\"cameras\":[]}");
}

TEST_CASE("the check-in says why the schedule is stretched")
{
    CheckinRequest request;
    request.hub_firmware = "dev";
    request.schedule.present = true;
    request.schedule.camera_plan = "*=120";
    request.schedule.camera_plan_origin = "built-in";
    request.schedule.checkin_interval_s = 1800;
    request.schedule.checkin_origin = "built-in";
    request.schedule.stretch = "hubBatteryLow";
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"schedule\":{\"cameraPlan\":\"*=120\","
          "\"cameraPlanOrigin\":\"built-in\",\"checkinIntervalS\":1800,"
          "\"checkinOrigin\":\"built-in\",\"stretch\":\"hubBatteryLow\","
          "\"sleeps\":false},\"cameras\":[]}");
}

TEST_CASE("the check-in reports quiet hours, location and energy (#474)")
{
    CheckinRequest request;
    request.hub_firmware = "dev";
    request.schedule.present = true;
    request.schedule.camera_plan = "*=120";
    request.schedule.camera_plan_origin = "built-in";
    request.schedule.checkin_interval_s = 1800;
    request.schedule.checkin_origin = "built-in";
    request.schedule.sleeps = true;
    request.schedule.quiet = "23:00-06:00";
    request.schedule.quiet_origin = "built-in";
    request.schedule.has_utc_offset = true;
    request.schedule.utc_offset_min = 60;
    request.schedule.location = "52.5,13.4";
    request.schedule.location_origin = "gnss";
    request.schedule.sunrise_min = 488;
    request.schedule.sunset_min = 954;
    request.schedule.energy_permille = 750;
    request.schedule.energy_morning = 82;
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"schedule\":{\"cameraPlan\":\"*=120\","
          "\"cameraPlanOrigin\":\"built-in\",\"checkinIntervalS\":1800,"
          "\"checkinOrigin\":\"built-in\",\"quiet\":\"23:00-06:00\","
          "\"quietOrigin\":\"built-in\",\"utcOffsetMin\":60,"
          "\"location\":\"52.5,13.4\",\"locationOrigin\":\"gnss\","
          "\"sunriseMin\":488,\"sunsetMin\":954,\"energyPermille\":750,"
          "\"energyMorning\":82,\"sleeps\":true},\"cameras\":[]}");
}

TEST_CASE("the check-in says when no location is set")
{
    CheckinRequest request;
    request.hub_firmware = "dev";
    request.schedule.present = true;
    request.schedule.camera_plan = "*=120";
    request.schedule.camera_plan_origin = "built-in";
    request.schedule.checkin_origin = "built-in";
    request.schedule.quiet = "off";
    request.schedule.quiet_origin = "local";
    request.schedule.has_utc_offset = true;
    request.schedule.utc_offset_min = -300;
    request.schedule.location_missing = true;
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"schedule\":{\"cameraPlan\":\"*=120\","
          "\"cameraPlanOrigin\":\"built-in\",\"checkinIntervalS\":0,"
          "\"checkinOrigin\":\"built-in\",\"quiet\":\"off\","
          "\"quietOrigin\":\"local\",\"utcOffsetMin\":-300,"
          "\"locationMissing\":true,\"sleeps\":false},\"cameras\":[]}");
}

TEST_CASE("quiet hours and location from the backend's config (#436)")
{
    CheckinResponse response;
    REQUIRE(parse_checkin_response(
        "{\"serverTime\":1,\"config\":{\"quiet\":\"22:00-05:30\","
        "\"location\":\"48.1,11.6\"}}",
        response));
    CHECK(response.has_quiet);
    CHECK(response.quiet == "22:00-05:30");
    CHECK(response.has_location);
    CHECK(response.location == "48.1,11.6");

    REQUIRE(parse_checkin_response(
        "{\"serverTime\":1,\"config\":{\"cameraPlan\":\"*=60\"}}", response));
    CHECK_FALSE(response.has_quiet);
    CHECK_FALSE(response.has_location);

    REQUIRE(parse_checkin_response(
        "{\"serverTime\":1,\"config\":{\"quiet\":\"\",\"location\":\"\"}}",
        response));
    CHECK(response.has_quiet);
    CHECK(response.quiet.empty());
    CHECK(response.has_location);
}

TEST_CASE("brackets inside strings and entries without camId")
{
    CheckinResponse response;
    REQUIRE(parse_checkin_response(
        "{\"serverTime\":1,\"cameras\":[{\"accepted\":true},"
        "{\"camId\":\"a]b}\",\"commands\":[{\"id\":\"x]\",\"type\":\"t\"}]}]}",
        response));
    REQUIRE(response.cameras.size() == 1);
    CHECK(response.cameras[0].cam_id == "a]b}");
    REQUIRE(response.cameras[0].commands.size() == 1);
    CHECK(response.cameras[0].commands[0].id == "x]");
}

TEST_CASE("responses without serverTime are rejected")
{
    CheckinResponse response;
    CHECK_FALSE(
        parse_checkin_response("{\"error\":\"Invalid hub key\"}", response));
}

TEST_CASE("ack body is grouped by camera and skips empty cameras")
{
    AckRequest request;
    CameraAck garden;
    garden.cam_id = "F4C15606ED3B";
    garden.uploaded_thumbs = {4136037234};
    garden.commands = {{"c-1", true, ""}, {"c-2", false, "not supported"}};
    CameraAck idle;
    idle.cam_id = "A1B2C3D4E5F6";
    request.cameras = {garden, idle};

    CHECK_FALSE(ack_is_empty(request));
    CHECK(build_ack_json(request) ==
          "{\"cameras\":[{\"camId\":\"F4C15606ED3B\",\"uploadedThumbs\":["
          "{\"mediaId\":4136037234}],\"commands\":[{\"id\":\"c-1\",\"state\":"
          "\"done\"},{\"id\":\"c-2\",\"state\":\"failed\",\"error\":"
          "\"not supported\"}]}]}");

    AckRequest empty;
    empty.cameras = {idle};
    CHECK(ack_is_empty(empty));
}

TEST_CASE("check-in body carries the state of the camera's SD card")
{
    CheckinRequest request;
    CameraReport missing;
    missing.cam_id = "F4C15606ED3B";
    missing.sd_free_mb = 0;
    missing.sd_total_mb = 0;
    missing.sd_card = "missing";
    missing.sd_error = "Memory card not exist";
    CameraReport ok;
    ok.cam_id = "A1B2C3D4E5F6";
    ok.sd_card = "ok";
    ok.sd_error = "ignored";
    request.cameras = {missing, ok};

    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"\",\"cameras\":["
          "{\"camId\":\"F4C15606ED3B\",\"sdFreeMB\":0,\"sdTotalMB\":0,"
          "\"sdCard\":\"missing\",\"sdError\":\"Memory card not exist\","
          "\"media\":[]},"
          "{\"camId\":\"A1B2C3D4E5F6\",\"sdCard\":\"ok\",\"media\":[]}]}");
}

TEST_CASE("check-in body carries the camera's state when it is known")
{
    CheckinRequest request;
    CameraReport camera;
    camera.cam_id = "C61E0DE00CFB";
    camera.temperature_c = -3;
    camera.charging = false;
    camera.solar_charging = true;
    camera.bat_type = 2;
    camera.ble_version = "3.9.4";
    camera.camera_name = "Wald \"Nord\"";
    CameraReport unknown;
    unknown.cam_id = "A1B2C3D4E5F6";
    request.cameras = {camera, unknown};

    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"\",\"cameras\":["
          "{\"camId\":\"C61E0DE00CFB\",\"temperature\":-3,"
          "\"isCharging\":false,\"isSolarCharging\":true,\"batType\":2,"
          "\"bleVersion\":\"3.9.4\",\"cameraName\":\"Wald \\\"Nord\\\"\","
          "\"media\":[]},"
          "{\"camId\":\"A1B2C3D4E5F6\",\"media\":[]}]}");
}

TEST_CASE("the check-in carries the memory headroom")
{
    CheckinRequest request;
    request.hub_firmware = "dev";
    request.memory.present = true;
    request.memory.cycle = 12;
    request.memory.heap_min_internal = 81234;
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"memory\":{\"cycle\":12,"
          "\"heapMin\":81234},\"cameras\":[]}");
    request.memory.heap_min_psram = 3912345;
    request.memory.stack_session = 2100;
    request.memory.stack_uplink = 5400;
    request.memory.stack_controller = 3300;
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"memory\":{\"cycle\":12,"
          "\"heapMin\":81234,\"psramMin\":3912345,\"stackSession\":2100,"
          "\"stackUplink\":5400,\"stackController\":3300},\"cameras\":[]}");
}

TEST_CASE("check-in body lists removed media only when there are some")
{
    CheckinRequest request;
    request.hub_firmware = "dev";
    CameraReport cam;
    cam.cam_id = "AA";
    request.cameras.push_back(cam);
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"cameras\":[{\"camId\":\"AA\","
          "\"media\":[]}]}");
    request.cameras[0].removed = {22, 33};
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"cameras\":[{\"camId\":\"AA\","
          "\"media\":[],\"removedMedia\":[22,33]}]}");
}

TEST_CASE("the check-in carries BLE addresses and the cameras heard (#296)")
{
    CheckinRequest request;
    CameraReport camera;
    camera.cam_id = "F4_C1_56_06_ED_3B";
    camera.ble_address = "F4:C1:56:06:ED:3B";
    request.cameras = {camera};
    request.report_discovered = true;
    request.discovered = {{"F4:C1:56:06:ED:3B", "TC100_ED3B", -55, 1800000000},
                          {"AA:BB:CC:00:00:01", "", -80, 0}};
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"\",\"cameras\":["
          "{\"camId\":\"F4_C1_56_06_ED_3B\","
          "\"bleAddress\":\"F4:C1:56:06:ED:3B\",\"media\":[]}],"
          "\"discovered\":["
          "{\"bleAddress\":\"F4:C1:56:06:ED:3B\",\"name\":\"TC100_ED3B\","
          "\"rssi\":-55,\"seenAt\":1800000000},"
          "{\"bleAddress\":\"AA:BB:CC:00:00:01\",\"rssi\":-80}]}");

    // An empty list is sent too: the backend learns that this firmware
    // reports BLE addresses.
    CheckinRequest empty;
    empty.report_discovered = true;
    CHECK(build_checkin_json(empty) ==
          "{\"hubFirmware\":\"\",\"cameras\":[],\"discovered\":[]}");
}

TEST_CASE("the check-in response carries the approved cameras (#299)")
{
    CheckinResponse response;
    REQUIRE(parse_checkin_response(
        "{\"serverTime\":1800000000,\"approvedCameras\":"
        "[\"F4:C1:56:06:ED:3B\",\"AA:BB:CC:00:00:01\"],\"cameras\":[]}",
        response));
    CHECK(response.has_approved_cameras);
    CHECK(response.approved_cameras ==
          std::vector<std::string>{"F4:C1:56:06:ED:3B", "AA:BB:CC:00:00:01"});

    REQUIRE(parse_checkin_response(
        "{\"serverTime\":1,\"approvedCameras\":[],\"cameras\":[]}", response));
    CHECK(response.has_approved_cameras);
    CHECK(response.approved_cameras.empty());

    REQUIRE(
        parse_checkin_response("{\"serverTime\":1,\"cameras\":[]}", response));
    CHECK_FALSE(response.has_approved_cameras);
}

TEST_CASE("uplink: firmware update in the check-in (#149)")
{
    CheckinRequest request;
    request.hub_firmware = "v1.3.0";
    CHECK(build_checkin_json(request).find("firmwareUpdate") ==
          std::string::npos);
    request.firmware_update.present = true;
    request.firmware_update.from = "v1.2.0";
    request.firmware_update.to = "v1.3.0";
    request.firmware_update.result = "installed";
    request.firmware_update.at = 1763400000;
    CHECK(build_checkin_json(request).find(
              "\"firmwareUpdate\":{\"from\":\"v1.2.0\",\"to\":\"v1.3.0\","
              "\"result\":\"installed\",\"at\":1763400000}") !=
          std::string::npos);
}

TEST_CASE("uplink: a skipped update without a release leaves out `to` (#363)")
{
    CheckinRequest request;
    request.firmware_update.present = true;
    request.firmware_update.from = "v1.2.0";
    request.firmware_update.result = "skipped";
    request.firmware_update.reason = "battery low";
    const std::string json = build_checkin_json(request);
    CHECK(json.find("\"firmwareUpdate\":{\"from\":\"v1.2.0\","
                    "\"result\":\"skipped\",\"reason\":\"battery low\"}") !=
          std::string::npos);
    CHECK(json.find("\"to\"") == std::string::npos);
}

TEST_CASE("uplink: charging state and cell voltage in the check-in (#421)")
{
    CheckinRequest request;
    std::string json = build_checkin_json(request);
    CHECK(json.find("hubCharging") == std::string::npos);
    CHECK(json.find("hubBatMillivolts") == std::string::npos);
    request.hub_charging = 1;
    request.hub_bat_millivolts = 4187;
    json = build_checkin_json(request);
    CHECK(json.find("\"hubCharging\":true") != std::string::npos);
    CHECK(json.find("\"hubBatMillivolts\":4187") != std::string::npos);
    request.hub_charging = 0;
    CHECK(build_checkin_json(request).find("\"hubCharging\":false") !=
          std::string::npos);
}

TEST_CASE("uplink: charge rate of the hub's cell in the check-in")
{
    CheckinRequest request;
    CHECK(build_checkin_json(request).find("hubChargeRate") ==
          std::string::npos);
    request.has_hub_charge_rate = true;
    const auto sent = [&request](int decipercent, const char *expected) {
        request.hub_charge_rate_decipercent = decipercent;
        const std::string field =
            std::string("\"hubChargeRate\":") + expected + ",";
        return build_checkin_json(request).find(field) != std::string::npos;
    };
    CHECK(sent(725, "72.5"));
    CHECK(sent(0, "0.0"));
    CHECK(sent(-4, "-0.4"));
    CHECK(sent(-133, "-13.3"));
}

TEST_CASE("uplink: temperature of the hub's cell in the check-in")
{
    CheckinRequest request;
    CHECK(build_checkin_json(request).find("hubBatTemperature") ==
          std::string::npos);
    request.has_hub_bat_temperature = true;
    const auto sent = [&request](int decidegrees, const char *expected) {
        request.hub_bat_decidegrees = decidegrees;
        const std::string field =
            std::string("\"hubBatTemperature\":") + expected + ",";
        return build_checkin_json(request).find(field) != std::string::npos;
    };
    CHECK(sent(45, "4.5"));
    CHECK(sent(0, "0.0"));
    CHECK(sent(-5, "-0.5"));
    CHECK(sent(-101, "-10.1"));
}

TEST_CASE("uplink: power mode in the check-in (#416)")
{
    CheckinRequest request;
    CHECK(build_checkin_json(request).find("hubPowerMode") ==
          std::string::npos);
    request.hub_power_mode = "mains";
    CHECK(build_checkin_json(request).find("\"hubPowerMode\":\"mains\"") !=
          std::string::npos);
}

TEST_CASE("uplink: transport and modem signal in the check-in (#149)")
{
    CheckinRequest request;
    std::string json = build_checkin_json(request);
    CHECK(json.find("hubUplink") == std::string::npos);
    CHECK(json.find("modemSignalDbm") == std::string::npos);
    request.hub_uplink = "modem";
    request.modem_signal_dbm = -87;
    json = build_checkin_json(request);
    CHECK(json.find("\"hubUplink\":\"modem\"") != std::string::npos);
    CHECK(json.find("\"modemSignalDbm\":-87") != std::string::npos);
    // Older firmware sends no operator; the field is optional (#149).
    CHECK(json.find("modemOperator") == std::string::npos);
    request.modem_operator = "Telekom.de";
    json = build_checkin_json(request);
    CHECK(json.find("\"modemOperator\":\"Telekom.de\"") != std::string::npos);
}

TEST_CASE("the check-in names the features of this firmware (#461)")
{
    CheckinRequest request;
    request.hub_firmware = "dev";
    request.features = {kFeatureDeleteTargets};
    CHECK(build_checkin_json(request) ==
          "{\"hubFirmware\":\"dev\",\"features\":[\"deleteTargets\"],"
          "\"cameras\":[]}");
    request.features = {"a", "b"};
    CHECK(build_checkin_json(request).find("\"features\":[\"a\",\"b\"],") !=
          std::string::npos);
}

TEST_CASE("a delete command carries its targets (#461)")
{
    CheckinResponse response;
    REQUIRE(parse_checkin_response(
        "{\"serverTime\":1766506000,\"cameras\":[{\"camId\":\"A\","
        "\"accepted\":true,\"resync\":false,\"thumbUploads\":[],"
        "\"commands\":["
        "{\"id\":\"c1\",\"type\":\"deleteMedia\",\"mediaId\":5,"
        "\"targets\":[\"camera\",\"hub\"]},"
        "{\"id\":\"c2\",\"type\":\"deleteMedia\",\"mediaId\":6,"
        "\"targets\":[]},"
        "{\"id\":\"c3\",\"type\":\"deleteMedia\",\"mediaId\":7}]}]}",
        response));
    REQUIRE(response.cameras.size() == 1);
    const auto &commands = response.cameras[0].commands;
    REQUIRE(commands.size() == 3);
    CHECK(commands[0].has_targets);
    CHECK(commands[0].targets == std::vector<std::string>{"camera", "hub"});
    // Given but empty is not the same as absent (an older backend).
    CHECK(commands[1].has_targets);
    CHECK(commands[1].targets.empty());
    CHECK_FALSE(commands[2].has_targets);
}
