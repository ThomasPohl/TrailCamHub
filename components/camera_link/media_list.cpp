#include "media_list.hpp"

#include <cstdio>
#include <ctime>

#include "artemis_json.hpp"

namespace camera::artemis
{

bool parse_media_list(const std::string &json, MediaList &out)
{
    out = MediaList{};

    std::int64_t value = 0;
    if (json_find_int(json, "cnt", value))
        out.count = value;
    if (json_find_int(json, "pageNo", value))
        out.page_no = value;
    if (json_find_int(json, "result", value))
        out.result = value;
    if (json_find_int(json, "getMediaListRet", value))
        out.list_ret = value;
    json_find_string(json, "errorMsg", out.error_msg);
    bool flag = false;
    if (json_find_bool(json, "hasMore", flag))
        out.has_more = flag ? 1 : 0;
    else if (json_find_int(json, "hasMore", value))
        out.has_more = value != 0 ? 1 : 0;
    if (json_find_int(json, "totalCount", value) && value >= 0)
        out.total_count = value;

    const std::size_t key = json.find("\"mediaFiles\"");
    if (key == std::string::npos)
        return false;
    const std::size_t array_begin = json.find('[', key);
    if (array_begin == std::string::npos)
        return false;
    const std::size_t array_end = json.find(']', array_begin);
    if (array_end == std::string::npos)
        return false;

    std::size_t pos = array_begin;
    while (true) {
        const std::size_t obj_begin = json.find('{', pos);
        if (obj_begin == std::string::npos || obj_begin > array_end)
            break;
        const std::size_t obj_end = json.find('}', obj_begin);
        if (obj_end == std::string::npos || obj_end > array_end)
            break;

        // Scope each field lookup to this object's substring so a key missing
        // from one item cannot be read from the next.
        const std::string obj = json.substr(obj_begin, obj_end - obj_begin + 1);
        MediaItem item;
        json_find_int(obj, "fileType", item.file_type);
        json_find_int(obj, "mediaDirNum", item.dir_num);
        json_find_int(obj, "mediaNum", item.num);
        json_find_int(obj, "durationMs", item.duration_ms);
        json_find_int(obj, "mediaId", item.id);
        json_find_int(obj, "mediaTime", item.time);
        out.files.push_back(item);

        pos = obj_end + 1;
    }

    return true;
}

bool media_list_failed(const MediaList &list)
{
    return list.list_ret != 0;
}

std::string media_list_request_fields(std::int64_t page_no)
{
    return ",\"itemCntPerPage\":" + std::to_string(kMediaListPageSize) +
           ",\"pageNo\":" + std::to_string(page_no);
}

bool media_list_has_more(const MediaList &list, std::int64_t files_so_far)
{
    if (list.files.empty())
        return false;
    if (list.has_more >= 0)
        return list.has_more == 1;
    if (list.total_count >= 0 && files_so_far >= 0)
        return files_so_far < list.total_count;
    return static_cast<std::int64_t>(list.files.size()) >= kMediaListPageSize;
}

std::string format_media_item(const MediaItem &item)
{
    // The wall clock is read as if it were UTC, so gmtime gives it unchanged.
    const std::time_t wall = static_cast<std::time_t>(item.time);
    struct tm parts = {};
    gmtime_r(&wall, &parts);
    char time_text[32];
    std::strftime(time_text, sizeof(time_text), "%Y-%m-%dT%H:%M:%S", &parts);
    return "type=" + std::to_string(item.file_type) +
           " dir=" + std::to_string(item.dir_num) +
           " num=" + std::to_string(item.num) +
           " id=" + std::to_string(item.id) + " time=" + time_text;
}

}  // namespace camera::artemis
