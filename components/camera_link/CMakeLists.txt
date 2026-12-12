idf_component_register(SRCS "camera_protocol.cpp"
 "camera_session.cpp" "camera_session_commands.cpp"
 "camera_session_bulk.cpp" "camera_session_downloads.cpp"
 "camera_session_lists.cpp" "camera_session_actions.cpp" "camera_handshake.cpp"
                            "camera_link_io.cpp" "camera_prelogin.cpp"
                            "camera_udp_packets.cpp" "camera_udp_transport.cpp"
                            "pppp_session.cpp"
                            "artemis_aes128.cpp" "artemis_crypto.cpp"
                            "artemis_json.cpp" "artemis_message.cpp"
                            "artemis_login.cpp" "artemis_reassembler.cpp"
                            "camera_clock.cpp"
                            "media_list.cpp" "media_list_flow.cpp"
                            "camera_event.cpp"
                            "media_transfer.cpp"
                            "bulk_reassembler.cpp" "bulk_stream.cpp"
                            "device_info.cpp" "camera_settings.cpp" "frame_reorder.cpp"
                            "catalog_file.cpp" "camera_action.cpp" "action_queue.cpp" "action_store.cpp" "camera_actions.cpp" "action_confirm.cpp"
                            "media_catalog.cpp" "media_files.cpp" "found_cameras.cpp"
                            "media_store.cpp"
                            "playback_decoder.cpp" "playback_record.cpp"
                            "playback_stream.cpp" "sd_writer.cpp"
                            "task_load.cpp" "thumbnail_queue.cpp" "video_stats.cpp"
                            "playback_download.cpp" "playback_policy.cpp"
                       # "." exposes the pure protocol/catalog headers to the
                       # uplink component.
                       INCLUDE_DIRS "include" "."
                       REQUIRES esp_netif
                       PRIV_REQUIRES esp_app_format esp_ringbuf esp_timer esp_wifi lwip mbedtls
                                     sd_storage time_sync)
