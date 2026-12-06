"""Unit tests for settings persistence and MCP server tool surface."""

from __future__ import annotations

from pathlib import Path

import pytest

import server as srv
from settings import (
    append_job_history,
    cache_credits,
    load_job_history,
    load_settings,
    set_data_dir,
    update_settings,
)


def test_settings_persistence_and_validation(tmp_path: Path):
    set_data_dir(tmp_path)
    cfg = load_settings()
    assert cfg["max_credits"] == 100

    updated = update_settings({"max_credits": 250, "default_aspect": "16:9", "default_profile": "demo"})
    assert updated["max_credits"] == 250
    assert updated["default_aspect"] == "16:9"
    assert updated["default_profile"] == "demo"

    cache_credits("demo", {"balance": 1200, "checked_at": "2026-12-05T00:00:00Z"})
    reloaded = load_settings()
    assert reloaded["cached_credits"]["demo"]["balance"] == 1200

    with pytest.raises(ValueError):
        update_settings({"max_credits": -5})

    with pytest.raises(ValueError):
        update_settings({"default_aspect": "21:9"})


def test_job_history_dedup_and_order(tmp_path: Path):
    set_data_dir(tmp_path)
    append_job_history({"id": "j1", "status": "succeeded"})
    append_job_history({"id": "j2", "status": "failed"})
    append_job_history({"id": "j1", "status": "cancelled"})
    hist = load_job_history()
    assert [h["id"] for h in hist] == ["j1", "j2"]
    assert hist[0]["status"] == "cancelled"


@pytest.mark.asyncio
async def test_studio_html_and_missing_cli_graceful(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    set_data_dir(tmp_path)
    monkeypatch.setattr(srv, "resolve_gflow_bin", lambda override="": None)

    res = await srv.open_gflow_studio()
    assert not res.is_error
    assert res.structured_content is not None
    assert res.structured_content["cli"]["installed"] is False
    assert "gflow" in res.content[0].text.lower()

    err = await srv.gflow_check_credits()
    assert err.is_error
    assert err.structured_content is not None
    assert err.structured_content["ok"] is False

    html = srv.studio_html()
    assert "<html" in html.lower()
    assert "Google Flow Studio" in html


@pytest.mark.asyncio
async def test_app_upload_input_file_and_preview(tmp_path: Path):
    import base64

    set_data_dir(tmp_path)
    # Minimal 1x1 transparent PNG
    png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
    res = await srv.app_upload_input_file(filename="ref image.png", data_base64=f"data:image/png;base64,{png_b64}")
    assert not res.is_error
    assert res.structured_content is not None
    saved_path = Path(res.structured_content["local_path"])
    assert saved_path.is_file()
    assert saved_path.read_bytes() == base64.b64decode(png_b64)

    preview = await srv.app_get_media_preview(str(saved_path))
    assert not preview.is_error
    assert preview.structured_content is not None
    assert preview.structured_content["data_uri"].startswith("data:image/png;base64,")

    bad = await srv.app_upload_input_file(filename="evil.exe", data_base64=png_b64)
    assert bad.is_error


@pytest.mark.asyncio
async def test_video_poster_chunk_and_frame_extraction(tmp_path: Path):
    import base64
    import subprocess
    from gflow_bridge import resolve_ffmpeg_bin

    ffmpeg_bin = resolve_ffmpeg_bin()
    if not ffmpeg_bin:
        pytest.skip("ffmpeg not installed")

    set_data_dir(tmp_path)
    uploads = tmp_path / "uploads"
    uploads.mkdir(parents=True, exist_ok=True)
    vid = uploads / "sample.mp4"
    res_ff = subprocess.run(
        [
            ffmpeg_bin,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=160x280:d=0.6",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(vid),
        ],
        capture_output=True,
    )
    assert res_ff.returncode == 0 and vid.is_file()

    # 1. Video cover thumbnail via app_get_media_preview
    poster = await srv.app_get_media_preview(str(vid))
    assert not poster.is_error
    assert poster.structured_content is not None
    assert poster.structured_content["kind"] == "video_poster"
    assert poster.structured_content["data_uri"].startswith("data:image/")

    # 2. Chunked playback read via app_get_video_chunk
    collected = bytearray()
    offset = 0
    while True:
        chunk_res = await srv.app_get_video_chunk(str(vid), offset=offset, length=65_536)
        assert not chunk_res.is_error
        sc = chunk_res.structured_content
        assert sc is not None
        collected.extend(base64.b64decode(sc["data_base64"]))
        if sc["done"]:
            break
        offset = sc["next_offset"]
    assert bytes(collected) == vid.read_bytes()

    # 3. Last-frame extraction via app_extract_video_frame
    ext_res = await srv.app_extract_video_frame(str(vid), mode="last")
    assert not ext_res.is_error
    esc = ext_res.structured_content
    assert esc is not None
    extracted_file = Path(esc["local_path"])
    assert extracted_file.is_file()
    assert esc["preview_data_uri"].startswith("data:image/")


@pytest.mark.asyncio
async def test_refresh_credits_uses_chrome_extension_never_cli(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    set_data_dir(tmp_path)
    update_settings({"engine": "chrome_ext"})

    # Pretend Chrome extension is connected and returns 880 credits silently
    monkeypatch.setattr(type(srv.ext_bridge), "is_connected", property(lambda self: True))

    async def fake_call_ext(action: str, payload: dict, timeout: float = 20.0):
        assert action == "probe_flow"
        return {"ok": True, "signed_in": True, "credits_value": 880, "url": "https://flow.google.com/"}

    monkeypatch.setattr(srv.ext_bridge, "call_extension", fake_call_ext)

    async def fail_cli(*args, **kwargs):
        raise AssertionError("CLI credits check must NOT be invoked when chrome_ext is connected")

    monkeypatch.setattr(srv, "_live_check_credits", fail_cli)
    monkeypatch.setattr(srv, "resolve_gflow_bin", lambda override="": None)

    res = await srv.app_get_state(refresh_credits=True)
    assert not res.is_error
    assert res.structured_content is not None
    assert res.structured_content["credits"]["ok"] is True
    assert res.structured_content["credits"]["balance"] == 880.0
    assert res.structured_content["credits"]["source"] == "chrome_ext"
