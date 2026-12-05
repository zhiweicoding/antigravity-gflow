"""Persistent plugin settings, bridge credentials, credit/auth cache, and job history in ${PLUGIN_DATA}."""

from __future__ import annotations

import json
import os
import secrets
import tempfile
from pathlib import Path
from typing import Any

PLUGIN_ROOT = Path(__file__).resolve().parent.parent

DEFAULT_OUT_DIR = str(Path.home() / "Downloads" / "gflow-studio")
DEFAULT_BRIDGE_PORT = 19420
MAX_JOB_HISTORY = 40

_data_dir: Path = PLUGIN_ROOT / ".data"


def set_data_dir(path: str | Path) -> Path:
    global _data_dir
    resolved = Path(os.path.expanduser(str(path))).resolve()
    resolved.mkdir(parents=True, exist_ok=True)
    _data_dir = resolved
    return _data_dir


def get_data_dir() -> Path:
    _data_dir.mkdir(parents=True, exist_ok=True)
    return _data_dir


def settings_path() -> Path:
    return get_data_dir() / "settings.json"


def jobs_history_path() -> Path:
    return get_data_dir() / "jobs.json"


def atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        os.replace(tmp_path, path)
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def default_settings() -> dict[str, Any]:
    return {
        "engine": "chrome_ext",  # chrome_ext | gflow_cli
        "bridge_port": DEFAULT_BRIDGE_PORT,
        "bridge_token": "",
        "browser_visibility": "auto",  # auto | headless | headed (for gflow_cli engine)
        "default_profile": "",
        "default_out_dir": DEFAULT_OUT_DIR,
        "max_credits": 100,
        "default_image_model": "nano2.1",
        "default_video_model": "omni-1.2-flash",
        "default_aspect": "9:16",
        "gflow_bin": "",
        "cached_credits": {},
        "cached_auth": {},
    }


def load_settings() -> dict[str, Any]:
    base = default_settings()
    p = settings_path()
    needs_save = False
    if p.exists():
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                base.update(raw)
        except (OSError, json.JSONDecodeError):
            pass
    if not isinstance(base.get("cached_credits"), dict):
        base["cached_credits"] = {}
    if not isinstance(base.get("cached_auth"), dict):
        base["cached_auth"] = {}
    if not str(base.get("bridge_token") or "").strip():
        base["bridge_token"] = secrets.token_urlsafe(24)
        needs_save = True
    if needs_save:
        try:
            atomic_write_json(p, base)
        except OSError:
            pass
    return base


def save_settings(data: dict[str, Any]) -> dict[str, Any]:
    merged = default_settings()
    merged.update(data)
    if not str(merged.get("bridge_token") or "").strip():
        merged["bridge_token"] = secrets.token_urlsafe(24)
    atomic_write_json(settings_path(), merged)
    return merged


def rotate_bridge_token() -> dict[str, Any]:
    current = load_settings()
    current["bridge_token"] = secrets.token_urlsafe(24)
    return save_settings(current)


def update_settings(patch: dict[str, Any]) -> dict[str, Any]:
    current = load_settings()
    allowed_keys = {
        "engine",
        "bridge_port",
        "browser_visibility",
        "default_profile",
        "default_out_dir",
        "max_credits",
        "default_image_model",
        "default_video_model",
        "default_aspect",
        "gflow_bin",
    }
    for key, val in patch.items():
        if key not in allowed_keys or val is None:
            continue
        if key == "engine":
            text = str(val).strip()
            if text not in {"chrome_ext", "gflow_cli"}:
                raise ValueError(f"Unsupported engine: {text}")
            current[key] = text
        elif key == "browser_visibility":
            text = str(val).strip()
            if text not in {"auto", "headless", "headed"}:
                raise ValueError(f"Unsupported browser_visibility: {text}")
            current[key] = text
        elif key == "bridge_port":
            try:
                port = int(val)
            except (TypeError, ValueError) as exc:
                raise ValueError("bridge_port must be an integer") from exc
            if port < 1024 or port > 65535:
                raise ValueError("bridge_port must be between 1024 and 65535")
            current[key] = port
        elif key == "max_credits":
            try:
                num = int(val)
            except (TypeError, ValueError) as exc:
                raise ValueError("max_credits must be a non-negative integer") from exc
            if num < 0 or num > 100000:
                raise ValueError("max_credits must be between 0 and 100000")
            current[key] = num
        elif key == "default_aspect":
            text = str(val).strip()
            if text not in {"9:16", "16:9", "1:1", "4:3", "3:4"}:
                raise ValueError(f"Unsupported aspect ratio: {text}")
            current[key] = text
        else:
            current[key] = str(val).strip()
    return save_settings(current)


def cache_credits(profile_key: str, payload: dict[str, Any]) -> None:
    current = load_settings()
    key = profile_key or "default"
    current["cached_credits"][key] = payload
    save_settings(current)


def cache_auth(profile_key: str, payload: dict[str, Any]) -> None:
    current = load_settings()
    key = profile_key or "default"
    current["cached_auth"][key] = payload
    save_settings(current)


def load_job_history() -> list[dict[str, Any]]:
    p = jobs_history_path()
    if not p.exists():
        return []
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(raw, list):
            return [row for row in raw if isinstance(row, dict)][:MAX_JOB_HISTORY]
    except (OSError, json.JSONDecodeError):
        pass
    return []


def append_job_history(entry: dict[str, Any]) -> list[dict[str, Any]]:
    rows = [r for r in load_job_history() if r.get("id") != entry.get("id")]
    rows.insert(0, entry)
    rows = rows[:MAX_JOB_HISTORY]
    atomic_write_json(jobs_history_path(), rows)
    return rows
