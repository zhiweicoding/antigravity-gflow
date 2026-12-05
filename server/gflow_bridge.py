"""Subprocess bridge, command builders, JSON/JSONL parsing, and async job runner for gflow-cli."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import mimetypes
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

MAX_LOG_CHARS = 16_000
MAX_PREVIEW_BYTES = 4 * 1024 * 1024
MAX_VIDEO_PLAYBACK_BYTES = 60 * 1024 * 1024
ALLOWED_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
ALLOWED_VIDEO_EXTS = {".mp4", ".mov", ".webm", ".m4v"}
PROFILE_NAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")

# Canonical model name -> CLI alias + capabilities fallback (kept aligned with `gflow models --json`)
IMAGE_MODEL_CLI_ALIAS: dict[str, str] = {
    "NARWHAL": "nano2.1",
    "nano2": "nano2.1",
    "nano21": "nano2.1",
    "nano2.1": "nano2.1",
    "nano-2.1": "nano2.1",
    "GEM_PIX_2": "nano-pro",
    "nano-pro": "nano-pro",
    "IMAGEN_3_5": "imagen4",
    "image4": "imagen4",
    "imagen4": "imagen4",
    "HARBOR_SEAL": "nano2-lite",
    "nano2-lite": "nano2-lite",
}

IMAGE_MODEL_REF_CAP: dict[str, int] = {
    "nano2.1": 10,
    "nano-pro": 10,
    "imagen4": 3,
    "nano2-lite": 3,
}

VIDEO_MODEL_CLI_ALIAS: dict[str, str] = {
    "omni_1_2_flash": "omni-1.2-flash",
    "omni-1.2-flash": "omni-1.2-flash",
    "omni-1.2": "omni-1.2",
    "omni_flash": "omni-flash",
    "omni-flash": "omni-flash",
    "veo_3_1_lite": "veo-lite",
    "veo-lite": "veo-lite",
    "veo_3_1_fast": "veo-fast",
    "veo-fast": "veo-fast",
    "veo_3_1_quality": "veo-quality",
    "veo-quality": "veo-quality",
    "veo_3_1_lite_lower_priority": "veo-lite-lp",
    "veo-lite-lp": "veo-lite-lp",
}

VIDEO_MODEL_REF_CAP: dict[str, int] = {
    "omni-1.2-flash": 7,
    "omni-1.2": 7,
    "omni-flash": 7,
    "veo-lite": 3,
    "veo-fast": 3,
    "veo-lite-lp": 3,
    "veo-quality": 0,
}

VIDEO_MODEL_DURATIONS: dict[str, set[int]] = {
    "omni-1.2-flash": set(range(3, 16)),
    "omni-1.2": set(range(3, 16)),
    "omni-flash": {4, 6, 8, 10},
    "veo-lite": {4, 6, 8},
    "veo-fast": {4, 6, 8},
    "veo-lite-lp": {4, 6, 8},
    "veo-quality": {4, 6, 8},
}

VIDEO_EDIT_MODELS = {"omni-1.2", "omni-1.2-flash", "omni-flash"}

STATIC_MODELS_CATALOG: dict[str, Any] = {
    "image": {
        "models": [
            {
                "name": "NARWHAL",
                "label": "Nano Banana 2.1",
                "aliases": ["nano2.1", "nano2"],
                "ref_cap": 10,
                "default": True,
            },
            {
                "name": "GEM_PIX_2",
                "label": "Nano Banana Pro",
                "aliases": ["nano-pro"],
                "ref_cap": 10,
                "default": False,
            },
            {
                "name": "HARBOR_SEAL",
                "label": "Nano Banana 2 Lite",
                "aliases": ["nano2-lite"],
                "ref_cap": 3,
                "default": False,
            },
        ],
        "aspects": [
            {"ratio": "9:16"},
            {"ratio": "16:9"},
            {"ratio": "1:1"},
            {"ratio": "4:3"},
            {"ratio": "3:4"},
        ],
    },
    "video": {
        "models": [
            {
                "name": "omni_1_2_flash",
                "aliases": ["omni-1.2-flash", "omni-1.2"],
                "ref_cap": 7,
                "max_duration": 15,
                "durations": list(range(3, 16)),
                "retires_on": None,
            },
            {
                "name": "veo_3_1_lite",
                "aliases": ["veo-lite"],
                "ref_cap": 3,
                "max_duration": 8,
                "durations": [4, 6, 8],
                "retires_on": None,
            },
            {
                "name": "veo_3_1_lite_lower_priority",
                "aliases": ["veo-lite-lp"],
                "ref_cap": 3,
                "max_duration": 8,
                "durations": [4, 6, 8],
                "retires_on": None,
            },
            {
                "name": "veo_3_1_fast",
                "aliases": ["veo-fast"],
                "ref_cap": 3,
                "max_duration": 8,
                "durations": [4, 6, 8],
                "retires_on": None,
            },
            {
                "name": "veo_3_1_quality",
                "aliases": ["veo-quality"],
                "ref_cap": 0,
                "max_duration": 8,
                "durations": [4, 6, 8],
                "retires_on": None,
            },
        ],
        "aspects": [{"ratio": "9:16"}, {"ratio": "16:9"}],
    },
}


def resolve_gflow_bin(override: str = "") -> Optional[str]:
    candidates: list[str] = []
    if override.strip():
        candidates.append(os.path.expanduser(override.strip()))
    env_bin = os.environ.get("GFLOW_BIN", "").strip()
    if env_bin:
        candidates.append(os.path.expanduser(env_bin))
    found = shutil.which("gflow")
    if found:
        candidates.append(found)
    exe_name = "gflow.exe" if sys.platform == "win32" else "gflow"
    candidates.extend(
        [
            str(Path.home() / ".local" / "bin" / exe_name),
            str(Path.home() / "AppData" / "Local" / "uv" / "bin" / "gflow.exe"),
            "/opt/homebrew/bin/gflow",
            "/usr/local/bin/gflow",
        ]
    )
    for cand in candidates:
        p = Path(cand)
        if p.is_file() and os.access(p, os.X_OK):
            return str(p)
    return None


def build_subprocess_env() -> dict[str, str]:
    env = dict(os.environ)
    env["GFLOW_CLI_UPDATE_CHECK"] = "0"
    extra_paths = [
        str(Path.home() / ".local" / "bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
    ]
    current_path = env.get("PATH", "")
    parts = [p for p in current_path.split(os.pathsep) if p]
    for extra in reversed(extra_paths):
        if extra not in parts:
            parts.insert(0, extra)
    env["PATH"] = os.pathsep.join(parts)
    return env


def parse_json_or_jsonl(text: str) -> Any:
    """Parse a JSON object/array or JSON-Lines stream (ignoring non-JSON notice lines)."""
    stripped = (text or "").strip()
    if not stripped:
        return None
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        pass

    lines = [ln.strip() for ln in stripped.splitlines() if ln.strip()]
    parsed_items: list[Any] = []
    for ln in lines:
        if not (ln.startswith("{") or ln.startswith("[")):
            continue
        try:
            parsed_items.append(json.loads(ln))
        except json.JSONDecodeError:
            continue
    if len(parsed_items) == 1:
        return parsed_items[0]
    if len(parsed_items) > 1:
        return parsed_items

    # Fallback: try decoding from the first '{' or '[' in multi-line pretty JSON with leading log lines
    for idx, ch in enumerate(stripped):
        if ch in "{[":
            try:
                return json.loads(stripped[idx:])
            except json.JSONDecodeError:
                continue
    return None


def _extract_media_paths_and_ids(parsed: Any) -> tuple[list[str], list[str]]:
    paths: list[str] = []
    media_ids: list[str] = []

    def visit(obj: Any) -> None:
        if isinstance(obj, dict):
            for key in ("local_path", "output_path", "file_path", "saved_path"):
                val = obj.get(key)
                if isinstance(val, str) and val.strip() and val not in paths:
                    paths.append(val.strip())
            for key in ("media_id", "mediaId", "id"):
                val = obj.get(key)
                if (
                    isinstance(val, str)
                    and len(val) >= 16
                    and "-" in val
                    and val not in media_ids
                ):
                    media_ids.append(val)
            for val in obj.values():
                visit(val)
        elif isinstance(obj, list):
            for item in obj:
                visit(item)

    visit(parsed)
    return paths, media_ids


async def run_gflow_command(
    gflow_bin: str,
    args: list[str],
    timeout: float = 30.0,
) -> dict[str, Any]:
    start = time.monotonic()
    proc = await asyncio.create_subprocess_exec(
        gflow_bin,
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=build_subprocess_env(),
    )
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            proc.terminate()
            await asyncio.wait_for(proc.wait(), timeout=3.0)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        return {
            "ok": False,
            "returncode": -1,
            "stdout": "",
            "stderr": f"Command timed out after {timeout:.0f}s",
            "parsed": None,
            "elapsed_seconds": round(time.monotonic() - start, 2),
        }

    stdout = stdout_b.decode("utf-8", errors="replace")
    stderr = stderr_b.decode("utf-8", errors="replace")
    parsed = parse_json_or_jsonl(stdout)
    return {
        "ok": proc.returncode == 0,
        "returncode": proc.returncode,
        "stdout": stdout,
        "stderr": stderr,
        "parsed": parsed,
        "elapsed_seconds": round(time.monotonic() - start, 2),
    }


def normalize_image_model(model: str) -> str:
    raw = (model or "").strip()
    if not raw:
        return ""
    return IMAGE_MODEL_CLI_ALIAS.get(raw, IMAGE_MODEL_CLI_ALIAS.get(raw.lower(), raw))


def normalize_video_model(model: str) -> str:
    raw = (model or "").strip()
    if not raw:
        return ""
    return VIDEO_MODEL_CLI_ALIAS.get(raw, VIDEO_MODEL_CLI_ALIAS.get(raw.lower(), raw))


def _clean_path_list(items: Optional[list[str]]) -> list[str]:
    if not items:
        return []
    out: list[str] = []
    for raw in items:
        s = str(raw or "").strip()
        if s:
            out.append(os.path.expanduser(s))
    return out


def _validate_profile(profile: str) -> str:
    p = (profile or "").strip()
    if p and not PROFILE_NAME_RE.match(p):
        raise ValueError(f"Invalid profile name: {p!r}")
    return p


def build_generation_args(
    *,
    kind: str,
    prompt: str = "",
    source: str = "",
    media_id: str = "",
    model: str = "",
    aspect: str = "",
    duration: Optional[int] = None,
    resolution: str = "",
    count: int = 1,
    initial_frame: str = "",
    end_frame: str = "",
    refs: Optional[list[str]] = None,
    project: str = "",
    project_name: str = "",
    out_file: str = "",
    out_dir: str = "",
    profile: str = "",
    max_credits: Optional[int] = None,
    ignore_max_credits: bool = False,
    scale: str = "",
    browser_visibility: str = "",
) -> tuple[list[str], str]:
    """Validate inputs and construct safe argv for `gflow` generation/upscale commands."""
    clean_refs = _clean_path_list(refs)
    clean_profile = _validate_profile(profile)
    clean_out_file = os.path.expanduser(out_file.strip()) if out_file.strip() else ""
    clean_out_dir = os.path.expanduser(out_dir.strip()) if out_dir.strip() else ""
    out_target = clean_out_file or clean_out_dir
    clean_vis = (browser_visibility or "").strip().lower()
    if clean_vis and clean_vis not in {"auto", "headless", "headed"}:
        raise ValueError(f"Unsupported browser_visibility: {clean_vis}")

    if kind == "image":
        if not prompt.strip():
            raise ValueError("Image generation requires a non-empty prompt.")
        if count < 1 or count > 4:
            raise ValueError("Image count must be between 1 and 4.")
        norm_model = normalize_image_model(model) or "nano2.1"
        cap = IMAGE_MODEL_REF_CAP.get(norm_model, 10)
        if len(clean_refs) > cap:
            raise ValueError(
                f"Model {norm_model} supports at most {cap} reference image(s), got {len(clean_refs)}."
            )
        if aspect and aspect not in {"9:16", "16:9", "1:1", "4:3", "3:4"}:
            raise ValueError(f"Unsupported image aspect ratio: {aspect}")
        argv = ["image", "gen", prompt.strip(), "--json", "--model", norm_model]
        if aspect:
            argv.extend(["--aspect", aspect])
        if count != 1:
            argv.extend(["-n", str(count)])
        for ref in clean_refs:
            argv.extend(["--ref", ref])
        if project.strip():
            argv.extend(["--project", project.strip()])
        elif project_name.strip():
            argv.extend(["--project-name", project_name.strip()])
        if clean_out_file:
            argv.extend(["--out-file", clean_out_file])
        elif clean_out_dir:
            argv.extend(["--out-dir", clean_out_dir])
        if clean_profile:
            argv.extend(["--profile", clean_profile])
        if clean_vis:
            argv.extend(["--browser-visibility", clean_vis])
        return argv, out_target

    if kind == "video":
        if not prompt.strip():
            raise ValueError("Video generation requires a non-empty prompt.")
        if count < 1 or count > 4:
            raise ValueError("Video count must be between 1 and 4.")
        init_f = os.path.expanduser(initial_frame.strip()) if initial_frame.strip() else ""
        end_f = os.path.expanduser(end_frame.strip()) if end_frame.strip() else ""
        if end_f and not init_f:
            raise ValueError("end_frame requires initial_frame.")
        if init_f and clean_refs:
            raise ValueError("Cannot combine initial_frame (I2V) with refs (R2V).")
        norm_model = normalize_video_model(model) or "omni-1.2-flash"
        if clean_refs:
            cap = VIDEO_MODEL_REF_CAP.get(norm_model, 3)
            if cap == 0:
                raise ValueError(
                    f"Model {norm_model} does not support reference-to-video (--ref). Use omni-1.2-flash or veo-lite."
                )
            if len(clean_refs) > cap:
                raise ValueError(
                    f"Model {norm_model} supports at most {cap} reference image(s), got {len(clean_refs)}."
                )
        if duration is not None:
            valid_durs = VIDEO_MODEL_DURATIONS.get(norm_model)
            if valid_durs and int(duration) not in valid_durs:
                raise ValueError(
                    f"Model {norm_model} supports durations {sorted(valid_durs)}, got {duration}."
                )
        if aspect and aspect not in {"9:16", "16:9"}:
            raise ValueError(f"Video aspect must be '9:16' or '16:9', got {aspect!r}.")
        if resolution and resolution not in {"360p", "720p"}:
            raise ValueError(f"Video resolution must be '360p' or '720p', got {resolution!r}.")

        argv = ["video", "gen", prompt.strip(), "--json", "--model", norm_model]
        if aspect:
            argv.extend(["--aspect", aspect])
        if duration is not None:
            argv.extend(["--duration", str(int(duration))])
        if resolution:
            argv.extend(["--resolution", resolution])
        if count != 1:
            argv.extend(["--count", str(count)])
        if init_f:
            argv.extend(["--initial-frame", init_f])
        if end_f:
            argv.extend(["--end-frame", end_f])
        for ref in clean_refs:
            argv.extend(["--ref", ref])
        if project.strip():
            argv.extend(["--project", project.strip()])
        elif project_name.strip():
            argv.extend(["--project-name", project_name.strip()])
        if clean_out_file:
            argv.extend(["--out-file", clean_out_file])
        elif clean_out_dir:
            argv.extend(["--out-dir", clean_out_dir])
        if clean_profile:
            argv.extend(["--profile", clean_profile])
        if ignore_max_credits:
            argv.append("--no-max-credits")
        elif max_credits is not None and max_credits > 0:
            argv.extend(["--max-credits", str(int(max_credits))])
        return argv, out_target

    if kind == "video_edit":
        src = os.path.expanduser(source.strip()) if source.strip() else ""
        if not src:
            raise ValueError("video_edit requires source (local video path or Flow clip UUID).")
        if not prompt.strip():
            raise ValueError("video_edit requires a non-empty prompt.")
        if len(clean_refs) > 5:
            raise ValueError(f"video_edit supports at most 5 --ref images, got {len(clean_refs)}.")
        norm_model = normalize_video_model(model) or "omni-1.2"
        if norm_model not in VIDEO_EDIT_MODELS:
            raise ValueError(
                f"video_edit only supports Omni models ({sorted(VIDEO_EDIT_MODELS)}), got {norm_model}."
            )
        argv = ["video", "edit", src, prompt.strip(), "--json", "--model", norm_model]
        if aspect:
            if aspect not in {"9:16", "16:9"}:
                raise ValueError(f"Unsupported video aspect: {aspect}")
            argv.extend(["--aspect", aspect])
        if resolution:
            if resolution not in {"360p", "720p"}:
                raise ValueError(f"Unsupported video resolution: {resolution}")
            argv.extend(["--resolution", resolution])
        for ref in clean_refs:
            argv.extend(["--ref", ref])
        if project.strip():
            argv.extend(["--project", project.strip()])
        elif project_name.strip():
            argv.extend(["--project-name", project_name.strip()])
        if clean_out_file:
            argv.extend(["--out-file", clean_out_file])
        elif clean_out_dir:
            argv.extend(["--out-dir", clean_out_dir])
        if clean_profile:
            argv.extend(["--profile", clean_profile])
        if ignore_max_credits:
            argv.append("--no-max-credits")
        elif max_credits is not None and max_credits > 0:
            argv.extend(["--max-credits", str(int(max_credits))])
        return argv, out_target

    if kind == "video_extend":
        src = os.path.expanduser((source or media_id).strip())
        if not src:
            raise ValueError("video_extend requires source (Flow media UUID or local video path).")
        if not prompt.strip():
            raise ValueError("video_extend requires a non-empty prompt.")
        if len(clean_refs) > 3:
            raise ValueError(f"video_extend supports at most 3 --ref images, got {len(clean_refs)}.")
        argv = ["video", "extend", src, prompt.strip(), "--json", "--yes"]
        if duration is not None:
            if int(duration) < 3 or int(duration) > 10:
                raise ValueError("video_extend duration must be between 3 and 10 seconds.")
            argv.extend(["--duration", str(int(duration))])
        for ref in clean_refs:
            argv.extend(["--ref", ref])
        if project.strip():
            argv.extend(["--project", project.strip()])
        if clean_out_file:
            argv.extend(["--out-file", clean_out_file])
        elif clean_out_dir:
            argv.extend(["--out-dir", clean_out_dir])
        if clean_profile:
            argv.extend(["--profile", clean_profile])
        if ignore_max_credits:
            argv.append("--no-max-credits")
        elif max_credits is not None and max_credits > 0:
            argv.extend(["--max-credits", str(int(max_credits))])
        return argv, out_target

    if kind == "video_upscale":
        mid = (media_id or source).strip()
        if not mid:
            raise ValueError("video_upscale requires media_id.")
        sc = (scale or "1080p").strip().lower()
        if sc not in {"4k", "1080p", "720p", "270p"}:
            raise ValueError(f"video_upscale scale must be 4k, 1080p, 720p, or 270p (got {sc!r}).")
        argv = ["video", "upscale", mid, "--scale", sc, "--json"]
        if project.strip():
            argv.extend(["--project", project.strip()])
        if out_target:
            argv.extend(["--out", out_target])
        if clean_profile:
            argv.extend(["--profile", clean_profile])
        if clean_vis:
            argv.extend(["--browser-visibility", clean_vis])
        return argv, out_target

    if kind == "image_upscale":
        mid = (media_id or source).strip()
        if not mid:
            raise ValueError("image_upscale requires media_id.")
        sc = (scale or "2k").strip().lower()
        if sc not in {"2k", "4k"}:
            raise ValueError(f"image_upscale scale must be 2k or 4k (got {sc!r}).")
        argv = ["image", "upscale", mid, "--scale", sc, "--json"]
        if project.strip():
            argv.extend(["--project", project.strip()])
        if out_target:
            argv.extend(["--out", out_target])
        if clean_profile:
            argv.extend(["--profile", clean_profile])
        return argv, out_target

    raise ValueError(
        f"Unsupported generation kind: {kind!r}. Choose image, video, video_edit, video_extend, video_upscale, or image_upscale."
    )


def resolve_ffmpeg_bin() -> Optional[str]:
    """Locate ffmpeg for video thumbnailing and frame extraction (cross-platform)."""
    env_bin = os.environ.get("FFMPEG_BIN", "").strip()
    candidates: list[str] = []
    if env_bin:
        candidates.append(os.path.expanduser(env_bin))
    found = shutil.which("ffmpeg")
    if found:
        candidates.append(found)
    if sys.platform != "win32":
        candidates.extend(["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"])
    for cand in candidates:
        p = Path(cand)
        if p.is_file() and os.access(p, os.X_OK):
            return str(p)
    return None


def _resolve_allowed_media_path(
    file_path: str,
    allowed_exact_paths: set[str],
    allowed_dirs: list[Path],
    allowed_exts: set[str],
) -> tuple[Optional[Path], Optional[str]]:
    if not file_path or not file_path.strip():
        return None, "Empty file path"
    try:
        resolved = Path(os.path.expanduser(file_path.strip())).resolve(strict=True)
    except OSError:
        return None, "File does not exist"

    if not resolved.is_file():
        return None, "Path is not a file"

    if resolved.suffix.lower() not in allowed_exts:
        return None, f"Unsupported preview type: {resolved.suffix}"

    allowed = str(resolved) in allowed_exact_paths
    if not allowed:
        for base in allowed_dirs:
            try:
                base_resolved = base.resolve()
                resolved.relative_to(base_resolved)
                allowed = True
                break
            except (OSError, ValueError):
                continue

    if not allowed:
        return None, "Path is outside catalog/output allowlist"
    return resolved, None


def _run_ffmpeg_frame(
    ffmpeg_bin: str,
    video_path: Path,
    out_path: Path,
    *,
    seek_args: list[str],
    scale_width: Optional[int] = None,
    quality: int = 3,
) -> bool:
    cmd = [ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-y", *seek_args, "-i", str(video_path), "-frames:v", "1"]
    if scale_width:
        cmd.extend(["-vf", f"scale='min({scale_width},iw)':-2"])
    if out_path.suffix.lower() in {".jpg", ".jpeg"}:
        cmd.extend(["-q:v", str(quality)])
    cmd.append(str(out_path))
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=15)
        return res.returncode == 0 and out_path.is_file() and out_path.stat().st_size > 0
    except Exception:
        return False


def _extract_video_poster_bytes(video_path: Path, cache_dir: Optional[Path] = None) -> tuple[Optional[bytes], Optional[str]]:
    stat = video_path.stat()
    key = hashlib.sha1(f"{video_path}|{stat.st_mtime_ns}|{stat.st_size}".encode("utf-8")).hexdigest()[:18]
    cached_thumb: Optional[Path] = None
    if cache_dir is not None:
        cache_dir.mkdir(parents=True, exist_ok=True)
        cached_thumb = cache_dir / f"vthumb_{key}.jpg"
        if cached_thumb.is_file() and cached_thumb.stat().st_size > 0:
            return cached_thumb.read_bytes(), None

    ffmpeg_bin = resolve_ffmpeg_bin()
    if ffmpeg_bin:
        target = cached_thumb
        tmp_dir: Optional[tempfile.TemporaryDirectory[str]] = None
        if target is None:
            tmp_dir = tempfile.TemporaryDirectory(prefix="gflow_thumb_")
            target = Path(tmp_dir.name) / "thumb.jpg"
        try:
            tmp_out = target.with_suffix(f".{uuid.uuid4().hex[:6]}.jpg")
            ok = _run_ffmpeg_frame(ffmpeg_bin, video_path, tmp_out, seek_args=["-ss", "0.2"], scale_width=560, quality=4)
            if not ok:
                ok = _run_ffmpeg_frame(ffmpeg_bin, video_path, tmp_out, seek_args=["-ss", "0"], scale_width=560, quality=4)
            if ok:
                data = tmp_out.read_bytes()
                if cached_thumb is not None:
                    os.replace(tmp_out, cached_thumb)
                else:
                    try:
                        tmp_out.unlink()
                    except OSError:
                        pass
                return data, None
            if tmp_out.exists():
                try:
                    tmp_out.unlink()
                except OSError:
                    pass
        finally:
            if tmp_dir is not None:
                tmp_dir.cleanup()

    # macOS QuickLook fallback if ffmpeg is unavailable
    if sys.platform == "darwin" and shutil.which("qlmanage"):
        with tempfile.TemporaryDirectory(prefix="gflow_ql_") as td:
            try:
                res = subprocess.run(
                    ["qlmanage", "-t", "-s", "560", "-o", td, str(video_path)],
                    capture_output=True,
                    timeout=15,
                )
                if res.returncode == 0:
                    pngs = list(Path(td).glob("*.png"))
                    if pngs and pngs[0].stat().st_size > 0:
                        data = pngs[0].read_bytes()
                        if cached_thumb is not None:
                            cached_thumb.write_bytes(data)
                        return data, None
            except Exception:
                pass

    return None, "ffmpeg not found for video thumbnail extraction"


def load_safe_image_preview(
    file_path: str,
    allowed_exact_paths: set[str],
    allowed_dirs: list[Path],
    cache_dir: Optional[Path] = None,
) -> dict[str, Any]:
    """Read a local image or extracted video cover thumbnail as a base64 data URI within allowed media scope."""
    resolved, err = _resolve_allowed_media_path(
        file_path,
        allowed_exact_paths,
        allowed_dirs,
        ALLOWED_IMAGE_EXTS | ALLOWED_VIDEO_EXTS,
    )
    if err or resolved is None:
        return {"ok": False, "error": err or "Preview unavailable"}

    ext = resolved.suffix.lower()
    size = resolved.stat().st_size

    if ext in ALLOWED_VIDEO_EXTS:
        poster_bytes, v_err = _extract_video_poster_bytes(resolved, cache_dir=cache_dir)
        if v_err or not poster_bytes:
            return {"ok": False, "error": v_err or "Failed to extract video cover"}
        mime = "image/png" if poster_bytes.startswith(b"\x89PNG") else "image/jpeg"
        b64 = base64.b64encode(poster_bytes).decode("ascii")
        return {
            "ok": True,
            "path": str(resolved),
            "kind": "video_poster",
            "mime": mime,
            "size_bytes": len(poster_bytes),
            "video_size_bytes": size,
            "data_uri": f"data:{mime};base64,{b64}",
        }

    if size > MAX_PREVIEW_BYTES:
        # Try downscaling oversized local PNG/JPG into a lightweight cached JPEG thumbnail
        ffmpeg_bin = resolve_ffmpeg_bin()
        if ffmpeg_bin and cache_dir is not None:
            stat = resolved.stat()
            key = hashlib.sha1(f"{resolved}|{stat.st_mtime_ns}|{stat.st_size}".encode("utf-8")).hexdigest()[:18]
            cache_dir.mkdir(parents=True, exist_ok=True)
            thumb = cache_dir / f"ithumb_{key}.jpg"
            if not (thumb.is_file() and thumb.stat().st_size > 0):
                _run_ffmpeg_frame(ffmpeg_bin, resolved, thumb, seek_args=[], scale_width=960, quality=3)
            if thumb.is_file() and 0 < thumb.stat().st_size <= MAX_PREVIEW_BYTES:
                tb = thumb.read_bytes()
                return {
                    "ok": True,
                    "path": str(resolved),
                    "kind": "image_thumb",
                    "mime": "image/jpeg",
                    "size_bytes": len(tb),
                    "data_uri": f"data:image/jpeg;base64,{base64.b64encode(tb).decode('ascii')}",
                }
        return {
            "ok": False,
            "error": f"Image too large for inline preview ({size // 1024} KB > {MAX_PREVIEW_BYTES // 1024} KB)",
        }

    mime, _ = mimetypes.guess_type(str(resolved))
    mime = mime or "image/png"
    b64 = base64.b64encode(resolved.read_bytes()).decode("ascii")
    return {
        "ok": True,
        "path": str(resolved),
        "kind": "image",
        "mime": mime,
        "size_bytes": size,
        "data_uri": f"data:{mime};base64,{b64}",
    }


def load_safe_video_chunk(
    file_path: str,
    allowed_exact_paths: set[str],
    allowed_dirs: list[Path],
    *,
    offset: int = 0,
    length: int = 2 * 1024 * 1024,
) -> dict[str, Any]:
    """Read a bounded binary chunk of a local video for smooth in-webview Blob playback."""
    resolved, err = _resolve_allowed_media_path(
        file_path,
        allowed_exact_paths,
        allowed_dirs,
        ALLOWED_VIDEO_EXTS,
    )
    if err or resolved is None:
        return {"ok": False, "error": err or "Video unavailable"}

    total = resolved.stat().st_size
    if total <= 0:
        return {"ok": False, "error": "Video file is empty"}
    if total > MAX_VIDEO_PLAYBACK_BYTES:
        return {
            "ok": False,
            "error": f"视频文件较大 ({total // (1024 * 1024)} MB > {MAX_VIDEO_PLAYBACK_BYTES // (1024 * 1024)} MB)，请点击“系统播放器打开”观看。",
            "total_bytes": total,
        }

    safe_offset = max(0, int(offset))
    safe_length = max(65_536, min(int(length), 4 * 1024 * 1024))
    with resolved.open("rb") as fh:
        fh.seek(safe_offset)
        chunk = fh.read(safe_length)

    mime, _ = mimetypes.guess_type(str(resolved))
    if not mime or not mime.startswith("video/"):
        mime = "video/mp4"
    next_offset = safe_offset + len(chunk)
    return {
        "ok": True,
        "path": str(resolved),
        "mime": mime,
        "total_bytes": total,
        "offset": safe_offset,
        "chunk_bytes": len(chunk),
        "next_offset": next_offset,
        "done": next_offset >= total or len(chunk) == 0,
        "data_base64": base64.b64encode(chunk).decode("ascii"),
    }


def extract_video_frame_to_file(
    file_path: str,
    allowed_exact_paths: set[str],
    allowed_dirs: list[Path],
    output_dir: Path,
    *,
    mode: str = "last",
    timestamp_sec: Optional[float] = None,
) -> dict[str, Any]:
    """Extract first, last, or timestamped frame from a local video as a lossless PNG for I2V / R2V chaining."""
    resolved, err = _resolve_allowed_media_path(
        file_path,
        allowed_exact_paths,
        allowed_dirs,
        ALLOWED_VIDEO_EXTS,
    )
    if err or resolved is None:
        return {"ok": False, "error": err or "Video unavailable"}

    ffmpeg_bin = resolve_ffmpeg_bin()
    if not ffmpeg_bin:
        return {"ok": False, "error": "未检测到 ffmpeg，无法自动抽帧。请安装 ffmpeg（macOS: brew install ffmpeg）。"}

    output_dir.mkdir(parents=True, exist_ok=True)
    clean_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", resolved.stem).strip("._")[:48] or "video"
    tag = mode if mode in {"first", "last", "timestamp"} else "last"
    out_png = (output_dir / f"{uuid.uuid4().hex[:8]}_{clean_stem}_{tag}.png").resolve()

    if tag == "first":
        ok = _run_ffmpeg_frame(ffmpeg_bin, resolved, out_png, seek_args=["-ss", "0.05"])
        if not ok:
            ok = _run_ffmpeg_frame(ffmpeg_bin, resolved, out_png, seek_args=["-ss", "0"])
    elif tag == "timestamp" and timestamp_sec is not None:
        ts = max(0.0, float(timestamp_sec))
        ok = _run_ffmpeg_frame(ffmpeg_bin, resolved, out_png, seek_args=["-ss", f"{ts:.3f}"])
        if not ok:
            ok = _run_ffmpeg_frame(ffmpeg_bin, resolved, out_png, seek_args=["-ss", "0"])
    else:
        ok = _run_ffmpeg_frame(ffmpeg_bin, resolved, out_png, seek_args=["-sseof", "-0.12"])
        if not ok:
            ok = _run_ffmpeg_frame(ffmpeg_bin, resolved, out_png, seek_args=["-sseof", "-0.5"])
        if not ok:
            ok = _run_ffmpeg_frame(ffmpeg_bin, resolved, out_png, seek_args=["-ss", "0"])

    if not ok or not out_png.is_file():
        return {"ok": False, "error": "视频抽帧失败，请检查文件是否完整。"}

    # Generate lightweight inline preview JPEG alongside lossless PNG
    preview_uri = ""
    with tempfile.TemporaryDirectory(prefix="gflow_fprev_") as td:
        jpg = Path(td) / "prev.jpg"
        if _run_ffmpeg_frame(ffmpeg_bin, out_png, jpg, seek_args=[], scale_width=480, quality=4):
            preview_uri = f"data:image/jpeg;base64,{base64.b64encode(jpg.read_bytes()).decode('ascii')}"
    if not preview_uri and out_png.stat().st_size <= MAX_PREVIEW_BYTES:
        preview_uri = f"data:image/png;base64,{base64.b64encode(out_png.read_bytes()).decode('ascii')}"

    return {
        "ok": True,
        "local_path": str(out_png),
        "filename": out_png.name,
        "mode": tag,
        "timestamp_sec": timestamp_sec,
        "size_bytes": out_png.stat().st_size,
        "preview_data_uri": preview_uri,
    }


def launch_auth_login_terminal(gflow_bin: str, profile: str = "") -> dict[str, Any]:
    """Open an interactive terminal running `gflow auth login` for one-click OAuth refresh."""
    clean_profile = _validate_profile(profile)
    cmd_parts = [gflow_bin, "auth", "login"]
    if clean_profile:
        cmd_parts.extend(["--profile", clean_profile])
    shell_cmd = " ".join(shlex.quote(p) for p in cmd_parts)

    if sys.platform == "darwin":
        script = (
            'on run argv\n'
            '  tell application "Terminal"\n'
            '    activate\n'
            '    do script (item 1 of argv)\n'
            '  end tell\n'
            'end run\n'
        )
        res = subprocess.run(
            ["/usr/bin/osascript", "-e", script, "--", shell_cmd],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if res.returncode == 0:
            return {
                "ok": True,
                "launched": True,
                "command": shell_cmd,
                "message": "已打开 macOS 终端执行 gflow auth login，请在弹出的浏览器中完成 Google Flow 登录。",
            }
        return {
            "ok": False,
            "launched": False,
            "command": shell_cmd,
            "error": res.stderr.strip() or "Failed to open Terminal.app",
        }

    return {
        "ok": True,
        "launched": False,
        "command": shell_cmd,
        "message": f"请在本地终端运行：{shell_cmd}",
    }


@dataclass
class GflowJob:
    id: str
    kind: str
    summary: str
    command: list[str]
    out_target: str = ""
    status: str = "running"  # running | succeeded | failed | cancelled
    started_at: float = field(default_factory=time.time)
    finished_at: Optional[float] = None
    returncode: Optional[int] = None
    stdout: str = ""
    stderr: str = ""
    parsed: Any = None
    output_paths: list[str] = field(default_factory=list)
    media_ids: list[str] = field(default_factory=list)
    error: str = ""
    _proc: Optional[asyncio.subprocess.Process] = field(default=None, repr=False)
    _task: Optional[asyncio.Task[Any]] = field(default=None, repr=False)

    def to_dict(self) -> dict[str, Any]:
        end_ts = self.finished_at or time.time()
        return {
            "id": self.id,
            "kind": self.kind,
            "summary": self.summary,
            "command": " ".join(shlex.quote(a) for a in self.command),
            "out_target": self.out_target,
            "status": self.status,
            "started_at": datetime.fromtimestamp(self.started_at, tz=timezone.utc).isoformat(),
            "finished_at": (
                datetime.fromtimestamp(self.finished_at, tz=timezone.utc).isoformat()
                if self.finished_at
                else None
            ),
            "elapsed_seconds": round(max(0.0, end_ts - self.started_at), 1),
            "returncode": self.returncode,
            "output_paths": list(self.output_paths),
            "media_ids": list(self.media_ids),
            "error": self.error,
            "log_tail": (self.stderr or self.stdout)[-3000:],
        }


class JobManager:
    def __init__(
        self,
        on_finished: Optional[Callable[[dict[str, Any]], None]] = None,
        load_history: Optional[Callable[[], list[dict[str, Any]]]] = None,
    ) -> None:
        self._jobs: dict[str, GflowJob] = {}
        self._on_finished = on_finished
        self._load_history = load_history

    async def start_job(
        self,
        *,
        gflow_bin: str,
        kind: str,
        summary: str,
        args: list[str],
        out_target: str = "",
    ) -> GflowJob:
        job_id = uuid.uuid4().hex[:10]
        full_cmd = [gflow_bin, *args]
        job = GflowJob(
            id=job_id,
            kind=kind,
            summary=summary,
            command=full_cmd,
            out_target=out_target,
        )
        self._jobs[job_id] = job

        # Ensure output directory exists when out_target is explicitly set
        if out_target:
            target_p = Path(out_target)
            target_dir = target_p.parent if target_p.suffix else target_p
            try:
                target_dir.mkdir(parents=True, exist_ok=True)
            except OSError:
                pass

        job._task = asyncio.create_task(self._run(job))
        return job

    async def _stream_pipe(
        self,
        stream: Optional[asyncio.StreamReader],
        job: GflowJob,
        attr: str,
    ) -> None:
        if stream is None:
            return
        while True:
            chunk = await stream.read(4096)
            if not chunk:
                break
            text = chunk.decode("utf-8", errors="replace")
            cur = getattr(job, attr) + text
            if len(cur) > MAX_LOG_CHARS:
                cur = cur[-MAX_LOG_CHARS:]
            setattr(job, attr, cur)

    async def _run(self, job: GflowJob) -> None:
        try:
            proc = await asyncio.create_subprocess_exec(
                *job.command,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=build_subprocess_env(),
            )
            job._proc = proc
            await asyncio.gather(
                self._stream_pipe(proc.stdout, job, "stdout"),
                self._stream_pipe(proc.stderr, job, "stderr"),
            )
            rc = await proc.wait()
            job.returncode = rc
            job.parsed = parse_json_or_jsonl(job.stdout)
            paths, mids = _extract_media_paths_and_ids(job.parsed)
            if not paths and job.out_target and Path(job.out_target).is_file():
                paths.append(str(Path(job.out_target).resolve()))
            job.output_paths = paths
            job.media_ids = mids
            if job.status != "cancelled":
                if rc == 0:
                    job.status = "succeeded"
                else:
                    job.status = "failed"
                    err_detail = ""
                    if isinstance(job.parsed, dict):
                        err_detail = str(
                            job.parsed.get("detail")
                            or job.parsed.get("error")
                            or job.parsed.get("title")
                            or ""
                        )
                    job.error = err_detail or job.stderr.strip()[-400:] or f"Exited with code {rc}"
        except Exception as exc:
            if job.status != "cancelled":
                job.status = "failed"
                job.error = str(exc)
        finally:
            job.finished_at = time.time()
            job._proc = None
            if self._on_finished is not None:
                try:
                    self._on_finished(job.to_dict())
                except Exception:
                    pass

    async def wait_for_job(self, job_id: str, timeout: float = 300.0) -> Optional[dict[str, Any]]:
        job = self._jobs.get(job_id)
        if not job:
            return self.get_job(job_id)
        if job._task and not job._task.done():
            try:
                await asyncio.wait_for(asyncio.shield(job._task), timeout=timeout)
            except asyncio.TimeoutError:
                pass
        return job.to_dict()

    async def cancel_job(self, job_id: str) -> dict[str, Any]:
        job = self._jobs.get(job_id)
        if not job:
            return {"ok": False, "error": f"Job not found: {job_id}"}
        if job.status != "running":
            return {"ok": True, "job": job.to_dict(), "message": f"Job already {job.status}"}
        job.status = "cancelled"
        job.error = "Cancelled by user"
        proc = job._proc
        if proc is not None and proc.returncode is None:
            try:
                proc.terminate()
                await asyncio.wait_for(proc.wait(), timeout=3.0)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        job.finished_at = time.time()
        return {"ok": True, "job": job.to_dict()}

    def get_job(self, job_id: str) -> Optional[dict[str, Any]]:
        if job_id in self._jobs:
            return self._jobs[job_id].to_dict()
        if self._load_history:
            for row in self._load_history():
                if row.get("id") == job_id:
                    return row
        return None

    def list_jobs(self, limit: int = 20) -> list[dict[str, Any]]:
        seen: set[str] = set()
        rows: list[dict[str, Any]] = []
        active_sorted = sorted(
            self._jobs.values(),
            key=lambda j: j.started_at,
            reverse=True,
        )
        for job in active_sorted:
            rows.append(job.to_dict())
            seen.add(job.id)
        if self._load_history:
            for item in self._load_history():
                jid = str(item.get("id") or "")
                if jid and jid not in seen:
                    rows.append(item)
                    seen.add(jid)
        return rows[:limit]

    def known_output_paths(self) -> set[str]:
        out: set[str] = set()
        for row in self.list_jobs(limit=30):
            for p in row.get("output_paths") or []:
                try:
                    out.add(str(Path(p).resolve()))
                except OSError:
                    pass
        return out
