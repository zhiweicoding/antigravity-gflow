---
name: gflow-studio
description: Drive Google Flow (Veo, Omni Flash, Nano Banana, Imagen) from Antigravity across macOS, Windows, and Linux using either the silent Chrome MV3 Extension background-tab bridge (zero focus stealing, zero Docker) or local gflow-cli. Use whenever the user wants to open the Google Flow Studio panel, pair or probe the Chrome extension, check credits, generate images/videos, or browse local generation history.
---

# Google Flow Studio (`gflow`)

This cross-platform plugin connects Antigravity to Google Flow via two engines:

1. **`chrome_ext` (Default — Recommended for macOS & Windows)**:
   - Drives a **background tab (`active: false`)** inside the user's already-open Google Chrome through the bundled MV3 extension (`extension/`) over an authenticated loopback WebSocket (`ws://127.0.0.1:19420/ws`).
   - Zero Docker, zero extra Chrome launches, zero window focus stealing, uses the user's real Chrome session & network, and saves finished media directly back to the configured local output path.
2. **`gflow_cli` (Optional local CLI engine)**:
   - Uses local `gflow-cli` for offline catalog queries, `video_edit`, `video_extend`, `video_upscale`, `image_upscale`, zero-credit download recovery (`gflow data download`), and the 30 upstream `gflow_cli` MCP tools (characters, instructions, narration, captions, assembly).

## Core Tools (`gflow_studio`)

- `open_gflow_studio(tab="")`: Opens the **Google Flow Studio** interactive panel (side pane & sidebar), including one-click Chrome extension pairing & token copy.
- `gflow_extension_status()`: Checks loopback bridge listening status, Chrome extension connectivity, background Flow tab info, and extension directory path.
- `gflow_extension_probe()`: Probes the live background Flow tab (signed-in status, classic composer readiness, visible credits, DOM selector health) without focusing Chrome.
- `gflow_extension_open_tab(focus=False, project_url="")`: Opens or reuses a background Flow tab (`focus=False` keeps Chrome completely undisturbed; use `focus=True` only when the user wants to log in).
- `gflow_run_generation(...)`: Runs credit-capped `image` (`t2i`/`i2i`), `video` (`t2v`/`i2v`/`r2v`), or CLI-only edit/extend/upscale jobs asynchronously (`wait=False`) or synchronously (`wait=True`).
- `gflow_job_status(job_id="")` / `gflow_cancel_job(job_id)`: Monitors live stage/logs or cancels a running job on either engine.
- `gflow_check_credits()` / `gflow_list_models()` / `gflow_list_catalog(...)` / `gflow_download_media(...)` / `gflow_doctor()`.

## First-Time Chrome Extension Pairing (macOS & Windows)

1. Open **Google Flow Studio** in Antigravity (`open_gflow_studio`).
2. In Chrome, open `chrome://extensions` → enable **Developer mode** → click **Load unpacked** → choose `<PLUGIN_ROOT>/extension`.
3. Click the **Google Flow Studio Bridge** icon in Chrome's toolbar, paste the **Bridge Token** copied from the Antigravity panel, and click **Save & Reconnect**.
4. Ensure you are signed in to `https://flow.google.com/` once in Chrome; afterwards all generations execute quietly in a background tab.
