#pragma once

// The camera side of a UDP session (stage 1 of #122): discovery, PRE_LOGIN,
// the reliable DATA/ACK layer and the ARTEMIS commands login (0), device
// info (512), media list (768) and heartbeat (525); since stage 3 also the
// camera actions photo (641), video start/stop (643/644), delete (773) and
// format (518). Answers are replayed
// from captures (capture_fixtures.hpp). Only the low-level primitives are
// shared with the hub: AES-128, Base64 and the parsing of the ARTEMIS
// request header (components/camera_link/artemis_*).
//
// Pure logic without ESP-IDF, driven by handle_packet() and poll() with the
// current time, so it runs in host tests as well. Not thread-safe.

#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <string>
#include <utility>
#include <vector>

#include "artemis_aes128.hpp"

namespace camera_mock
{

struct Options {
    // The camera retransmits unacknowledged DATA quickly: ~70 ms in the
    // captures (the hub uses 800 ms).
    std::int64_t retransmit_ms = 100;
    // Recordings in the media list. 90 = the captured list, byte for byte;
    // other sizes keep the first captured entries and invent the rest
    // (#122). 0 = an empty card.
    std::size_t media_count = 90;
    // The JPEG files served for thumbnails (772) and photos (1285), e.g.
    // embedded in the flash image (fixtures/thumbnail.jpg, photo.jpg). Not
    // set: a synthetic JPEG frame of a few KB / tens of KB.
    const std::uint8_t *thumbnail_jpeg = nullptr;
    std::size_t thumbnail_jpeg_size = 0;
    const std::uint8_t *photo_jpeg = nullptr;
    std::size_t photo_jpeg_size = 0;
    // DATA packets in flight before the next one waits for an ACK. The camera
    // sent up to 7 response fragments at once in the captures.
    std::size_t window = 8;
    // Without a PRE_LOGIN the camera sends its first DATA ("ACK") on its own
    // ~0.3-0.5 s after discovery (captures of the app, #51).
    std::int64_t first_data_delay_ms = 400;
    // The camera sends ALIVE about every 2 s and answers the client's.
    std::int64_t alive_interval_ms = 2000;
    // A session without any packet from the hub for this long is dropped.
    std::int64_t idle_timeout_ms = 30000;
    // Discovery probes this close together belong to one session start (the
    // app sends two); a later one starts a new session.
    std::int64_t discovery_merge_ms = 1000;
    // A probe (0x41) this soon after a LAN search (0x30) comes from the
    // vendor app, which also gets the camera's address (0x43) before the
    // 0x42; the hub sends no LAN search and gets only the 0x42.
    std::int64_t lan_search_window_ms = 5000;
    // 0x43 packets per probe of the app (the camera sent ~50 in 0.3 s).
    unsigned camera_address_repeats = 3;
};

// Faults the mock injects, switchable at run time (stage 2 of #122). All off
// by default. Random choices come from a fixed-seed generator, so a test
// sees the same sequence every time.
struct Faults {
    // Share of DATA packets to the hub (first sends and retransmissions)
    // that are not sent, in percent.
    unsigned drop_percent = 0;
    // Share of DATA packets sent twice, in percent.
    unsigned duplicate_percent = 0;
    // Acknowledge the hub's DATA this late (the real camera acknowledges up
    // to 1.5-2 s late while streaming thumbnails, #281).
    std::int64_t ack_delay_ms = 0;
    // Answer no ARTEMIS request after the login (as a camera that is
    // commanded before its session has settled).
    bool mute = false;
    // Values the device info (512) reports instead of the captured ones;
    // -1 = as captured (battery 100 %, 20617 MB of 29998 MB free).
    int battery_percent = -1;
    int sd_free_mb = -1;
    // Stop each bulk record (thumbnail, photo) after this many frames: the
    // rest is never sent, as when the camera gives up mid-transfer. 0 = off.
    unsigned abort_after_frames = 0;

    // Behaviour known only from huntcam's notes on the TrailCam Go app
    // (docs/protocol.md, #513), off by default until the hub handles it.
    // The `ret` of the BLE answer: 0 sends the credentials; -1 battery too
    // low, -2 Wi-Fi failed, -4 powered off send only {"ret":n} (#517).
    int ble_ret = 0;
    // The media list (768) also reports `hasMore` / `totalCount`, as other
    // models do (#519).
    bool list_has_more = false;
    bool list_total_count = false;
    // A battery event (channel 6, evtId 2) every this many ms during a
    // session; 0 = none (#515).
    std::int64_t battery_event_ms = 0;
    // A playback ends with a record of frame type 4 (#516).
    bool playback_end_frame = false;
    // Playback records carry the H.265 flag (#518).
    bool playback_h265 = false;
    // A photo download carries another mediaId than the requested file's
    // (#520).
    bool wrong_media_id = false;

    bool any() const
    {
        return drop_percent > 0 || duplicate_percent > 0 || ack_delay_ms > 0 ||
               mute || battery_percent >= 0 || sd_free_mb >= 0 ||
               abort_after_frames > 0 || ble_ret != 0 || list_has_more ||
               list_total_count || battery_event_ms > 0 || playback_end_frame ||
               playback_h265 || wrong_media_id;
    }
};

// The camera's identity (#122 stage 2): its MAC ("devId" in 512, the BLE
// manufacturer data, the media header) and the BLE name derived from it.
// Default: the captured TC100. A second mock with another MAC stands for a
// second camera (#57).
struct Identity {
    std::uint8_t dev_id[6] = {0xc6, 0x1e, 0x0d, 0xe0, 0x0c, 0xfb};

    bool operator==(const Identity &other) const;
};

// "C6:1E:0D:E0:0C:FB".
std::string mac_text(const Identity &identity);
// "TC100_0CFB": as the camera, the last two bytes of the MAC.
std::string ble_name(const Identity &identity);
// Six hex bytes separated by ':' or '-'; false (and `identity` unchanged)
// otherwise. A multicast MAC (lowest bit of the first byte) is refused.
bool parse_mac(const std::string &text, Identity &identity);
// The device info with "devId" set to the identity's MAC.
std::string patch_identity(const std::string &json, const Identity &identity);

// The console command `fault …` without the word "fault": "off",
// "drop <0-100>", "dup <0-100>", "lateack <ms>", "mute on|off",
// "battery <0-100>|off", "sdfree <MB>|off", "abort <frames>|off",
// "ble ok|battery|wifi|poweroff", "paging hasmore|total|both|off",
// "events <s>|off", "endframe on|off", "h265 on|off", "wrongid on|off".
// Changes `faults`; false with a message in `error` (and `faults` unchanged)
// if the command is not valid.
bool apply_fault_command(Faults &faults, const std::vector<std::string> &args,
                         std::string &error);

// One line for the console: "drop 10 %, battery 15 %" or "none".
std::string describe(const Faults &faults);

// The console command `event …` without the word "event": "battery <0-100>",
// "poweroff", "lowbattery", "ota <0-100>". Returns the event's JSON
// (`{"evtId":2,"percent":80}`); empty with a message in `error` if the
// command is not valid. Field names from huntcam's notes (#515).
std::string event_json(const std::vector<std::string> &args,
                       std::string &error);

// An event record as the camera sends it on channel 6: ARTEMIS header with
// message type 9 and `sequence`, then the JSON with a NUL, not encrypted.
std::vector<std::uint8_t> event_record(std::uint32_t sequence,
                                       const std::string &json);

// The device info with the faults' battery and SD values put in.
std::string patch_device_info(const std::string &json, const Faults &faults);

// A setting as the app or the hub sends it with 513: the field name and its
// JSON value as text ("1", "true", "\"de\"").
using SettingField = std::pair<std::string, std::string>;

// The fields a settings request (513) changes: every top-level field but
// cmdId, token and seq. Nested values are skipped.
std::vector<SettingField> settings_fields(const std::string &request);

// The device info with the changed settings: an existing top-level field is
// replaced, a missing one is added. `capability` is left as it is.
std::string patch_settings(const std::string &json,
                           const std::vector<SettingField> &settings);

// Outgoing UDP datagrams to the hub.
class Output
{
  public:
    virtual ~Output() = default;
    virtual void send(const std::uint8_t *data, std::size_t size) = 0;
};

enum class LogLevel {
    info,
    warn,
};
using Logger = std::function<void(LogLevel, const std::string &)>;

struct Stats {
    unsigned sessions = 0;
    unsigned discoveries = 0;
    // LAN searches (0x30) of the vendor app.
    unsigned lan_searches = 0;
    unsigned pre_logins = 0;
    unsigned data_received = 0;
    unsigned duplicates = 0;
    unsigned out_of_order = 0;
    unsigned data_sent = 0;
    unsigned retransmissions = 0;
    unsigned alive_sent = 0;
    unsigned alive_acks = 0;
    unsigned responses = 0;
    // Injected faults (#122 stage 2).
    unsigned dropped = 0;
    unsigned duplicated = 0;
    unsigned muted = 0;
    // Camera actions answered (#122 stage 3).
    unsigned photos = 0;
    unsigned deletions = 0;
    unsigned formats = 0;
    // Settings requests (513) answered (#368).
    unsigned settings_changes = 0;
    // Event records sent on channel 6 (#515).
    unsigned events = 0;
    // Bulk channel (#122 stage 2/3): thumbnails (772), photos (1285).
    unsigned thumbnails = 0;
    unsigned downloads = 0;
    // Video playback (769): streams started, records sent (video + audio).
    unsigned playbacks = 0;
    unsigned playback_records = 0;
    unsigned bulk_frames_sent = 0;
    unsigned bulk_retransmissions = 0;
    unsigned aborted_records = 0;
    // Requests by cmdId.
    std::map<int, unsigned> requests;
};

class Camera
{
  public:
    enum class State {
        // No session: waiting for discovery.
        idle,
        // Discovery answered; the first DATA ("ACK") is not sent yet.
        discovered,
        // First DATA sent; waiting for and answering ARTEMIS requests.
        session,
    };

    Camera(Output &output, Logger logger, const Options &options = Options());

    // A datagram from the hub or the vendor app (also the app's LAN search to
    // port 32108). Returns false if it was not a camera packet.
    bool handle_packet(const std::uint8_t *bytes, std::size_t size,
                       std::int64_t now_ms);
    // Timers: first DATA, retransmissions, ALIVE, idle timeout.
    void poll(std::int64_t now_ms);
    // Ends the session from the camera side (CLOSE), as the camera does
    // when it turns its Wi-Fi off.
    void close();
    // Sends an event record (event_json()) on channel 6; false outside a
    // session.
    bool send_event(const std::string &json, std::int64_t now_ms);
    // Sends the event at the next poll() in a session (for callers without
    // the mock's clock).
    void queue_event(const std::string &json)
    {
        queued_events_.push_back(json);
    }

    void set_faults(const Faults &faults)
    {
        faults_ = faults;
    }
    const Faults &faults() const
    {
        return faults_;
    }
    void set_media_count(std::size_t count)
    {
        options_.media_count = count;
    }
    std::size_t media_count() const
    {
        return options_.media_count;
    }
    void set_identity(const Identity &identity)
    {
        identity_ = identity;
    }
    const Identity &identity() const
    {
        return identity_;
    }

    State state() const
    {
        return state_;
    }
    bool logged_in() const
    {
        return logged_in_;
    }
    std::size_t outstanding() const
    {
        return tx_.size();
    }
    // A video started with 643 and not stopped yet.
    bool recording() const
    {
        return recording_;
    }
    // The card was erased with 518: the media list is empty from then on.
    bool formatted() const
    {
        return formatted_;
    }
    const Stats &stats() const
    {
        return stats_;
    }
    // The settings changed with 513 since start, latest value per field;
    // the next device info (512) reports them.
    const std::vector<SettingField> &settings() const
    {
        return settings_;
    }

  private:
    struct Outgoing {
        std::uint16_t index = 0;
        std::vector<std::uint8_t> packet;
        bool sent = false;
        std::int64_t last_sent_ms = 0;
    };

    void start_session(std::int64_t now_ms);
    void end_session(const char *reason);
    void send_first_data(std::int64_t now_ms);
    void handle_data(const std::uint8_t *payload, std::size_t size,
                     std::uint16_t index, std::int64_t now_ms);
    void handle_request(const std::uint8_t *bytes, std::size_t size,
                        std::int64_t now_ms);
    void respond(std::uint32_t app_sequence, const std::string &base64,
                 std::size_t padding, std::int64_t now_ms);
    // Encrypts and answers a JSON the mock builds itself (no capture).
    void respond_json(std::uint32_t app_sequence, const std::string &json,
                      std::int64_t now_ms);
    void handle_action(std::int64_t cmd_id, const std::string &request,
                       std::uint32_t app_sequence, std::int64_t now_ms);
    void queue_data(const std::uint8_t *payload, std::size_t size,
                    std::int64_t now_ms);
    // 772 and 1285: the JSON answer, then the media record on the bulk
    // channel.
    void handle_media(std::int64_t cmd_id, const std::string &request,
                      std::uint32_t app_sequence, std::int64_t now_ms);
    void queue_bulk_record(std::uint8_t subtype,
                           const std::vector<std::uint8_t> &record,
                           std::int64_t now_ms);
    void flush_bulk(std::int64_t now_ms);
    // 769 and 770: the playback stream of a video (#122 stage 3).
    void handle_playback(std::int64_t cmd_id, const std::string &request,
                         std::uint32_t app_sequence, std::int64_t now_ms);
    // Generates the next records while the bulk queue is short, so that a
    // long video never sits in RAM at once.
    void refill_playback(std::int64_t now_ms);
    void stop_playback();
    void flush(std::int64_t now_ms);
    void send(const std::vector<std::uint8_t> &packet);
    // A DATA packet, through the drop and duplicate faults.
    void send_data(const std::vector<std::uint8_t> &packet);
    void send_ack(std::uint16_t index, std::int64_t now_ms);
    // 0..99 from a fixed-seed generator.
    unsigned roll();
    void log(LogLevel level, const std::string &text);

    Output &output_;
    Logger logger_;
    Options options_;
    camera::artemis::Aes128 cipher_;
    State state_ = State::idle;
    bool logged_in_ = false;
    std::int64_t discovered_ms_ = 0;
    // Time of the last LAN search; -1 = none yet.
    std::int64_t lan_search_ms_ = -1;
    std::int64_t last_rx_ms_ = 0;
    std::int64_t last_alive_ms_ = 0;
    std::uint16_t next_tx_index_ = 0;
    std::uint16_t next_rx_index_ = 0;
    std::deque<Outgoing> tx_;
    // Bulk frames not acknowledged yet; `index` is the frame's sequence.
    struct BulkOutgoing {
        std::uint8_t subtype = 0;
        Outgoing frame;
    };
    std::deque<BulkOutgoing> bulk_tx_;
    std::uint16_t next_bulk_seq_ = 0;
    // Event records on channel 6: their own sequence, sent at once.
    std::deque<Outgoing> event_tx_;
    std::uint16_t next_event_seq_ = 0;
    std::uint32_t event_count_ = 0;
    std::int64_t last_battery_event_ms_ = 0;
    std::vector<std::string> queued_events_;
    // ARTEMIS request being reassembled from DATA payloads.
    std::vector<std::uint8_t> request_;
    std::size_t request_size_ = 0;
    Stats stats_;
    Faults faults_;
    Identity identity_;
    std::uint32_t random_ = 0x2545F491u;
    // ACKs held back by Faults::ack_delay_ms: index and when to send.
    std::deque<std::pair<std::uint16_t, std::int64_t>> late_acks_;
    bool recording_ = false;
    bool formatted_ = false;
    // The playback stream (769): records are cut into bulk frames as the
    // queue empties. `play_stream_` holds bytes not yet in a frame.
    bool playing_ = false;
    std::uint32_t play_session_ = 0;
    std::size_t play_frame_ = 0;        // next video frame to generate
    std::size_t play_frames_ = 0;       // video frames in the video
    std::size_t play_bulk_frames_ = 0;  // bulk frames queued so far
    std::vector<std::uint8_t> play_stream_;
    // Recordings deleted with 773, as "fileType/dirNum/mediaNum".
    std::vector<std::string> deleted_;
    std::vector<SettingField> settings_;
};

// The answer to a camera action (#122 stage 3). No capture holds one: the
// shape follows the other answers (result field, errorMsg, result, cmdId)
// and docs/camera-actions.md (snapRet, recordRet, delRet, formatRet; 644
// has only result). `field` empty = only result.
std::string action_response(int cmd_id, const char *field, int value);

// The bytes a bulk media record carries after its 20-byte ARTEMIS header
// (media_transfer.hpp in the hub, from a dump of a real TC100, #105): a
// 72-byte media header (camera MAC as text, dir and num as u16, data length
// and mediaId as u32, little-endian) and the file. The file is synthetic, a
// valid JPEG frame of SOI, filler and EOI; no capture holds a thumbnail.
std::vector<std::uint8_t> media_record(const Identity &identity,
                                       std::int64_t dir_num,
                                       std::int64_t media_num,
                                       std::int64_t media_id,
                                       std::size_t file_size);

// The same record around a given file (a real JPEG) instead of a synthetic one.
std::vector<std::uint8_t>
media_record_for_file(const Identity &identity, std::int64_t dir_num,
                      std::int64_t media_num, std::int64_t media_id,
                      const std::uint8_t *file, std::size_t file_size);

// The record of a full-file download (1285, channel 3). huntcam's layout
// (docs/protocol.md §7.7): dir, num and size as in a thumbnail, repeated at
// 0x28, the mediaId at 0x30, chunk count and index at 0x34 and 0x35. No dump
// of a TC100 download record exists to compare with.
std::vector<std::uint8_t>
download_record_for_file(const Identity &identity, std::int64_t dir_num,
                         std::int64_t media_num, std::int64_t media_id,
                         const std::uint8_t *file, std::size_t file_size);
std::vector<std::uint8_t> download_record(const Identity &identity,
                                          std::int64_t dir_num,
                                          std::int64_t media_num,
                                          std::int64_t media_id,
                                          std::size_t file_size);

// A playback record (the cmdId 769 stream, ARTEMIS version 4, docs/video-
// download.md): 20-byte ARTEMIS header, 108-byte header, then the frame data,
// whose first 0x60 bytes of every 0x1000-byte page are AES-128-CBC encrypted
// (zero IV). `video` selects H.264 (Annex-B; a key frame carries SPS, PPS and
// IDR) or AAC (ADTS). The frame's content is synthetic.
//
// Fields known only from huntcam (docs/protocol.md §7.7): the frame number
// (u64 at 0), a key-frame flag (24), the frame type (40: 2 start, 3 seek,
// 4 end), the encryption flag (52) and the H.265 flag (53).
struct PlaybackExtras {
    std::uint64_t frame_number = 0;
    std::uint8_t frame_type = 0;
    bool h265 = false;
};
std::vector<std::uint8_t>
playback_record(const camera::artemis::Aes128 &cipher, bool video,
                bool key_frame, std::uint32_t pts_ms, std::uint32_t session_no,
                std::size_t data_size, const PlaybackExtras &extras = {});

// The record that ends a playback (frame type 4, #516): a video record
// without data. Whether the camera's carries data is not known.
std::vector<std::uint8_t> playback_end_record(std::uint32_t pts_ms,
                                              std::uint32_t session_no,
                                              std::uint64_t frame_number,
                                              bool h265);
constexpr std::uint8_t kFrameTypeStart = 2;
constexpr std::uint8_t kFrameTypeEnd = 4;

// The mock streams 25 frames per second; a video without a duration in the
// list gets 100 frames.
constexpr std::uint32_t kPlaybackFrameMs = 40;
std::size_t playback_frame_count(std::int64_t duration_ms);

// The mediaId of a file in the media list of `count` entries (see
// Options::media_count); 0 if it is not there.
std::int64_t captured_media_id(const camera::artemis::Aes128 &cipher,
                               std::int64_t file_type, std::int64_t dir_num,
                               std::int64_t media_num, std::size_t count = 90);

// Entries of the captured list (page 0 and 1).
constexpr std::size_t kCapturedMediaCount = 90;
// The most the mock lists; the hub keeps a few hundred at most (#211).
constexpr std::size_t kMaxMediaCount = 1000;

// A media-list page (768) of a list with `count` entries, `per_page` to a
// page: the captured entries first (as captured), then invented ones (photo
// and video alternate, numbers count down from 436, 300 to a directory).
// Past the end the page is empty.
std::string media_list_page(const camera::artemis::Aes128 &cipher,
                            std::size_t count, int page_no, int per_page);

// Adds `hasMore` and/or `totalCount` to a media-list page of a list with
// `count` entries (#519).
std::string add_paging_fields(const std::string &page, std::size_t count,
                              int page_no, int per_page, bool has_more,
                              bool total_count);

// Builds an ARTEMIS response (MsgType 3) the way the camera frames it:
// header, Base64, then `padding` zero bytes, all counted in PayloadLen.
std::vector<std::uint8_t> artemis_response(std::uint32_t app_sequence,
                                           const std::string &base64,
                                           std::size_t padding);

// The media-list page past the captured ones. No capture has one; the shape
// follows docs/protocol.md §7.4 (an empty page with result 0 ends the
// list) and the key order of the captured pages.
std::string empty_media_list_page(int page_no);

// The integer value of `"key":` in `json`, without a JSON parser (and so
// without the hub's artemis_json). False if the key is missing.
bool find_int(const std::string &json, const char *key, std::int64_t &value);

}  // namespace camera_mock
