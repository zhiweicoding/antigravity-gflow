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
