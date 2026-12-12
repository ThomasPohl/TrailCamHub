#include <doctest/doctest.h>

#include <string>

#include "media_list.hpp"

using namespace camera::artemis;

namespace
{

// A real GET_MEDIA_LIST (cmdId 768) response captured from the camera on
// hardware. Trimmed to a representative set of items that preserves the shape
// the parser must handle: the paging fields, both file types, and a mediaId
// that overflows int32 (4136037234 > 2^31-1).
const char *kRealResponse =
    "{\"mediaFiles\":["
    "{\"fileType\":0,\"mediaDirNum\":100,\"mediaNum\":36,\"durationMs\":0,"
    "\"mediaId\":4136037234,\"mediaTime\":1766505692},"
    "{\"fileType\":2,\"mediaDirNum\":100,\"mediaNum\":35,\"durationMs\":10000,"
    "\"mediaId\":3987654321,\"mediaTime\":1766505600},"
    "{\"fileType\":0,\"mediaDirNum\":100,\"mediaNum\":1,\"durationMs\":0,"
    "\"mediaId\":1343182691,\"mediaTime\":1766400000}"
    "],\"cnt\":36,\"pageNo\":0,\"getMediaListRet\":0,\"errorMsg\":\"Success\","
    "\"result\":0,\"cmdId\":768}";

}  // namespace

TEST_CASE("parse_media_list reads the paging envelope")
{
    MediaList list;
    REQUIRE(parse_media_list(kRealResponse, list));
    CHECK(list.count == 36);
    CHECK(list.page_no == 0);
    CHECK(list.result == 0);
}

TEST_CASE("parse_media_list reads every item in the array")
{
    MediaList list;
    REQUIRE(parse_media_list(kRealResponse, list));
    REQUIRE(list.files.size() == 3);

    const MediaItem &first = list.files.front();
    CHECK(first.file_type == 0);
    CHECK(first.dir_num == 100);
    CHECK(first.num == 36);
    CHECK(first.duration_ms == 0);
    CHECK(first.id == 4136037234);  // must survive as int64
    CHECK(first.time == 1766505692);

    const MediaItem &second = list.files[1];
    CHECK(second.file_type == 2);
    CHECK(second.num == 35);
    CHECK(second.duration_ms == 10000);
    CHECK(second.id == 3987654321);

    const MediaItem &last = list.files.back();
    CHECK(last.file_type == 0);
    CHECK(last.num == 1);
    CHECK(last.id == 1343182691);
    CHECK(last.time == 1766400000);
}

TEST_CASE("parse_media_list does not bleed a field across item boundaries")
{
    // The first item omits mediaTime; the parser must leave it at 0 rather
    // than reading the next item's mediaTime.
    const std::string json =
        "{\"mediaFiles\":["
        "{\"fileType\":0,\"mediaNum\":2},"
        "{\"fileType\":0,\"mediaNum\":1,\"mediaTime\":1766400000}"
        "],\"cnt\":2,\"result\":0}";
    MediaList list;
    REQUIRE(parse_media_list(json, list));
    REQUIRE(list.files.size() == 2);
    CHECK(list.files[0].num == 2);
    CHECK(list.files[0].time == 0);
    CHECK(list.files[1].time == 1766400000);
}

TEST_CASE("parse_media_list handles an empty list")
{
    const std::string json =
        "{\"mediaFiles\":[],\"cnt\":0,\"pageNo\":0,\"result\":0,\"cmdId\":768}";
    MediaList list;
    REQUIRE(parse_media_list(json, list));
    CHECK(list.files.empty());
    CHECK(list.count == 0);
    CHECK(list.result == 0);
}

TEST_CASE("parse_media_list rejects a response without the array")
{
    const std::string json = "{\"result\":0,\"cmdId\":768}";
    MediaList list;
    CHECK_FALSE(parse_media_list(json, list));
    CHECK(list.files.empty());
}

TEST_CASE("parse_media_list reads the error of a camera without an SD card")
{
    // Logged on a TC100 with the card removed (#87): "result" is 0 although
    // the list failed.
    const std::string json =
        "{\"getMediaListRet\":-1,\"errorMsg\":\"Memory card not exist\","
        "\"result\":0,\"cmdId\":768}";
    MediaList list;
    CHECK_FALSE(parse_media_list(json, list));
    CHECK(list.list_ret == -1);
    CHECK(list.error_msg == "Memory card not exist");
    CHECK(list.result == 0);
    CHECK(media_list_failed(list));
}

TEST_CASE("media_list_failed is false for a valid list, also an empty one")
{
    MediaList list;
    REQUIRE(parse_media_list(
        "{\"mediaFiles\":[],\"cnt\":0,\"pageNo\":0,\"result\":0,\"cmdId\":768}",
        list));
    CHECK(list.list_ret == 0);
    CHECK(list.error_msg.empty());
    CHECK_FALSE(media_list_failed(list));

    // The real response carries "errorMsg":"Success".
    REQUIRE(parse_media_list(kRealResponse, list));
    CHECK(list.error_msg == "Success");
    CHECK_FALSE(media_list_failed(list));
}

TEST_CASE("media_list_failed flags an error even with a mediaFiles array")
{
    MediaList list;
    REQUIRE(parse_media_list(
        "{\"mediaFiles\":[],\"getMediaListRet\":2,\"result\":0,\"cmdId\":768}",
        list));
    CHECK(media_list_failed(list));
}

TEST_CASE("media_list_request_fields names the page")
{
    CHECK(media_list_request_fields(0) ==
          ",\"itemCntPerPage\":45,\"pageNo\":0");
    CHECK(media_list_request_fields(3) ==
          ",\"itemCntPerPage\":45,\"pageNo\":3");
}

TEST_CASE("media_list_has_more: only a full page can have a successor")
{
    MediaList list;
    CHECK_FALSE(media_list_has_more(list));  // past the end: empty
    list.files.resize(kMediaListPageSize - 1);
    CHECK_FALSE(media_list_has_more(list));
    // With exactly a page of files the next page is empty, and ends the list.
    list.files.resize(kMediaListPageSize);
    CHECK(media_list_has_more(list));
}

TEST_CASE("parse_media_list reads hasMore and totalCount (#519)")
{
    MediaList list;
    REQUIRE(parse_media_list("{\"mediaFiles\":[],\"hasMore\":true,"
                             "\"totalCount\":120}",
                             list));
    CHECK(list.has_more == 1);
    CHECK(list.total_count == 120);
    REQUIRE(parse_media_list("{\"mediaFiles\":[],\"hasMore\":0}", list));
    CHECK(list.has_more == 0);
    CHECK(list.total_count == -1);
    REQUIRE(parse_media_list("{\"mediaFiles\":[]}", list));
    CHECK(list.has_more == -1);
}

TEST_CASE("media_list_has_more follows the app's rules (#519)")
{
    MediaList list;
    list.files.resize(10);
    list.has_more = 1;
    CHECK(media_list_has_more(list));
    list.has_more = 0;
    list.files.resize(kMediaListPageSize);
    CHECK_FALSE(media_list_has_more(list));
    list.has_more = -1;
    list.total_count = 90;
    CHECK(media_list_has_more(list, 45));
    CHECK_FALSE(media_list_has_more(list, 90));
    // Without the count of files read, totalCount is not used.
    CHECK(media_list_has_more(list));
}

TEST_CASE("format_media_item shows the wall clock unchanged")
{
    MediaItem item;
    item.file_type = 2;
    item.dir_num = 100;
    item.num = 56;
    item.id = 4136037234;  // does not fit a signed 32-bit integer
    item.time = 1793740288;
    CHECK(format_media_item(item) ==
          "type=2 dir=100 num=56 id=4136037234 time=2026-11-03T21:11:28");
}
