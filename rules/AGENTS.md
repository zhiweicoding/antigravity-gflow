# Google Flow Studio (`gflow`) Cost & Safety Rules

1. **Prefer silent Chrome Extension background-tab execution when connected**: When driving Google Flow (`image` / `video` generation), prefer the `chrome_ext` engine via `gflow_studio` (`gflow_run_generation`, `gflow_extension_status`, `gflow_extension_probe`, `gflow_extension_open_tab`) so tasks execute inside the user's open Chrome background tab without launching extra Chrome instances or stealing window focus. Never call `gflow_extension_open_tab(focus=True)` unless the user explicitly asks to view Chrome or sign in.
2. **Enforce credit caps before paid video runs**: Before submitting paid video generations (`video`, `video_edit`, `video_extend`, `video_upscale --scale 4k`), enforce `max_credits` (from plugin settings or user confirmation) so Flow's pre-submit quote cannot silently overspend credits. Never pass `ignore_max_credits=True` unless explicitly requested.
3. **Validate model reference limits & durations up front**:
   - **Image models**: `nano2.1` (`NARWHAL`, max 10 refs), `nano-pro` (`GEM_PIX_2`, max 10 refs), `nano2-lite` (`HARBOR_SEAL`, max 3 refs).
   - **Video models**: `omni-1.2-flash` / `omni-1.2` (max 7 refs, 3–15s, 360p/720p), `veo-lite` / `veo-lite-lp` (max 3 refs, 4/6/8s), `veo-quality` (0 refs — reject R2V!).
4. **Never leak the local bridge token in chat**: The loopback WebSocket bridge (`127.0.0.1`) authenticates with a per-install secret token shown inside the **Google Flow Studio** UI panel; do not print or commit `${PLUGIN_DATA}/settings.json`.
5. **Recover failed downloads without regenerating**: When using `gflow-cli`, if a billed clip's download failed (`local_path` missing), use `gflow_download_media` (`gflow data download <media_id>`, 0 credits) instead of regenerating.
