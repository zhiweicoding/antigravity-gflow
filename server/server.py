"""Google Flow Studio MCP App Server — Chrome Extension Background Bridge + gflow-cli."""

from __future__ import annotations

import argparse
import asyncio
import base64
import logging
import os
import platform
import re
import subprocess
import sys
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional

from mcp import types
from mcp.server.mcpserver import MCPServer

SERVER_DIR = Path(__file__).resolve().parent
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from ext_bridge import ExtensionBridge  # noqa: E402
from formatters import (  # noqa: E402
    format_credits_text,
    format_job_text,
    format_overview_text,
)
from gflow_bridge import (  # noqa: E402
    STATIC_MODELS_CATALOG,
    JobManager,
    build_generation_args,
    extract_video_frame_to_file,
    launch_auth_login_terminal,
    load_safe_image_preview,
    load_safe_video_chunk,
    resolve_gflow_bin,
    run_gflow_command,
)
from settings import (  # noqa: E402
    PLUGIN_ROOT,
    append_job_history,
    cache_auth,
    cache_credits,
    get_data_dir,
    load_job_history,
    load_settings,
    rotate_bridge_token,
    set_data_dir,
    update_settings,
)

logging.basicConfig(
    level=logging.INFO,
    stream=sys.stderr,
    format="%(asctime)s [gflow-studio] %(levelname)s %(message)s",
)
logger = logging.getLogger("gflow-studio")

DEFAULT_HTML_PATH = PLUGIN_ROOT / "ui" / "dist" / "studio.html"
EXTENSION_DIR = PLUGIN_ROOT / "extension"
APP_URI = "ui://gflow-studio/studio.html"

PANE_META = {
    "ui": {"resourceUri": APP_URI},
    "com.google.antigravity/ui": {
        "entrypoints": [
            {"type": "aux_pane", "title": "Google Flow Studio"},
            {"type": "global", "title": "Google Flow Studio"},
        ]
    },
}
MODEL_AND_APP_META = {"ui": {"visibility": ["model", "app"]}}
APP_ONLY_META = {"ui": {"visibility": ["app"]}}

cli_job_manager = JobManager(
    on_finished=lambda entry: append_job_history(entry),
    load_history=load_job_history,
)

ext_bridge = ExtensionBridge(
    get_token=lambda: str(load_settings().get("bridge_token") or ""),
    get_port=lambda: int(load_settings().get("bridge_port") or 19420),
    on_job_finished=lambda entry: append_job_history(entry),
)


@asynccontextmanager
async def _lifespan(_server: MCPServer) -> AsyncIterator[dict[str, Any]]:
    await ext_bridge.start()
    try:
        yield {"bridge": ext_bridge}
    finally:
        await ext_bridge.stop()


mcp = MCPServer("gflow-studio", lifespan=_lifespan)

_cached_version: Optional[str] = None
_cached_models: Optional[dict[str, Any]] = None
_catalog_allowed_paths: set[str] = set()


def _error_result(message: str, extra: Optional[dict[str, Any]] = None) -> types.CallToolResult:
    payload: dict[str, Any] = {"ok": False, "error": message}
    if extra:
        payload.update(extra)
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=message)],
        structured_content=payload,
        is_error=True,
    )


def _ok_result(text: str, payload: dict[str, Any]) -> types.CallToolResult:
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=text)],
        structured_content=payload,
    )


def _get_gflow_bin() -> Optional[str]:
    cfg = load_settings()
    return resolve_gflow_bin(str(cfg.get("gflow_bin") or ""))


def _merged_jobs(limit: int = 25) -> list[dict[str, Any]]:
    seen: set[str] = set()
    rows: list[dict[str, Any]] = []
    for item in ext_bridge.list_jobs() + cli_job_manager.list_jobs(limit=limit):
        jid = str(item.get("id") or "")
        if jid and jid not in seen:
            rows.append(item)
            seen.add(jid)
    rows.sort(key=lambda r: str(r.get("started_at") or ""), reverse=True)
    return rows[:limit]


async def _get_cli_version(gflow_bin: str) -> str:
    global _cached_version
    if _cached_version:
        return _cached_version
    res = await run_gflow_command(gflow_bin, ["--version"], timeout=10.0)
    raw = (res.get("stdout") or res.get("stderr") or "").strip()
    m = re.search(r"(\d+\.\d+\.\d+)", raw)
    ver = m.group(1) if m else (raw.splitlines()[0] if raw else "unknown")
    _cached_version = ver
    return ver


async def _get_models_catalog(gflow_bin: Optional[str], force: bool = False) -> dict[str, Any]:
    global _cached_models
    if _cached_models is not None and not force:
        return _cached_models
    if not gflow_bin:
        return STATIC_MODELS_CATALOG
    res = await run_gflow_command(gflow_bin, ["models", "--json"], timeout=15.0)
    if res["ok"] and isinstance(res["parsed"], dict):
        _cached_models = res["parsed"]
        return _cached_models
    return _cached_models or STATIC_MODELS_CATALOG


def _annotate_media_rows(rows: Any, limit: int = 25, media_type: str = "") -> list[dict[str, Any]]:
    if isinstance(rows, dict):
        items = rows.get("items") or rows.get("images") or rows.get("videos") or rows.get("errors") or []
    elif isinstance(rows, list):
        items = rows
    else:
        items = []

    out: list[dict[str, Any]] = []
    for item in items[:limit]:
        if not isinstance(item, dict):
            continue
        row = dict(item)
        if media_type and not row.get("media_type"):
            row["media_type"] = media_type
        lp = row.get("local_path")
        if isinstance(lp, str) and lp.strip():
            p = Path(lp)
            exists = p.is_file()
            row["local_exists"] = exists
            if exists:
                try:
                    _catalog_allowed_paths.add(str(p.resolve()))
                except OSError:
                    pass
        else:
            row["local_exists"] = False
        prompt_val = row.get("prompt")
        if isinstance(prompt_val, str):
            row["prompt"] = prompt_val[:3000]
            row["prompt_preview"] = (prompt_val[:220] + "…") if len(prompt_val) > 220 else prompt_val
        else:
            row["prompt"] = ""
            row["prompt_preview"] = ""
        out.append(row)
    return out


async def _fetch_profiles(gflow_bin: str) -> list[dict[str, Any]]:
    res = await run_gflow_command(gflow_bin, ["auth", "list", "--json"], timeout=15.0)
    if res["ok"] and isinstance(res["parsed"], list):
        return [p for p in res["parsed"] if isinstance(p, dict)]
    return []


async def _fetch_projects(gflow_bin: str, limit: int = 40) -> list[dict[str, Any]]:
    res = await run_gflow_command(gflow_bin, ["project", "list", "--json"], timeout=15.0)
    if res["ok"] and isinstance(res["parsed"], dict):
        projs = res["parsed"].get("projects") or []
        return [p for p in projs if isinstance(p, dict)][:limit]
    if res["ok"] and isinstance(res["parsed"], list):
        return [p for p in res["parsed"] if isinstance(p, dict)][:limit]
    return []


async def _fetch_catalog_kind(
    gflow_bin: Optional[str],
    kind: str,
    limit: int = 25,
    search: str = "",
) -> dict[str, Any]:
    if not gflow_bin:
        return {"ok": True, "kind": kind, "count": 0, "items": []}
    capped = max(1, min(int(limit), 100))
    if kind == "all":
        v_res, i_res = await asyncio.gather(
            _fetch_catalog_kind(gflow_bin, "videos", limit=capped, search=search),
            _fetch_catalog_kind(gflow_bin, "images", limit=capped, search=search),
        )
        merged = list(v_res.get("items") or []) + list(i_res.get("items") or [])
        merged.sort(key=lambda r: str(r.get("created_at") or ""), reverse=True)
        merged = merged[:capped]
        return {"ok": True, "kind": "all", "count": len(merged), "items": merged}
    if kind == "projects":
        items = await _fetch_projects(gflow_bin, limit=capped)
    elif kind in {"videos", "images", "errors"}:
        args = ["data", "list", kind, "--limit", str(capped), "--json"]
        res = await run_gflow_command(gflow_bin, args, timeout=20.0)
        if not res["ok"]:
            return {
                "ok": False,
                "kind": kind,
                "items": [],
                "error": (res["stderr"] or res["stdout"] or f"Exit {res['returncode']}").strip()[:400],
            }
        mtype = "video" if kind == "videos" else ("image" if kind == "images" else "error")
        items = _annotate_media_rows(res["parsed"], limit=capped, media_type=mtype)
    else:
        return {"ok": False, "kind": kind, "items": [], "error": f"Unknown catalog kind: {kind}"}

    q = (search or "").strip().lower()
    if q:
        filtered: list[dict[str, Any]] = []
        for row in items:
            haystack = " ".join(
                str(row.get(k) or "")
                for k in (
                    "prompt",
                    "prompt_preview",
                    "title",
                    "media_id",
                    "project_id",
                    "model",
                    "local_path",
                    "error",
                    "message",
                )
            ).lower()
            if q in haystack:
                filtered.append(row)
        items = filtered

    return {"ok": True, "kind": kind, "count": len(items), "items": items}


def _extract_credit_balance(parsed: Any, raw_stdout: str) -> tuple[Optional[float], Optional[str]]:
    if isinstance(parsed, dict):
        for key in ("credits", "balance", "remaining_credits", "credit_balance", "remaining"):
            val = parsed.get(key)
            if isinstance(val, (int, float)):
                return float(val), str(parsed.get("tier") or parsed.get("plan") or "") or None
        for nested in parsed.values():
            if isinstance(nested, dict):
                bal, tier = _extract_credit_balance(nested, "")
                if bal is not None:
                    return bal, tier
    if isinstance(parsed, list) and parsed:
        return _extract_credit_balance(parsed[0], "")
    m = re.search(r"(\d[\d,]*(?:\.\d+)?)\s*(?:credits?|积分)", raw_stdout or "", re.IGNORECASE)
    if m:
        try:
            return float(m.group(1).replace(",", "")), None
        except ValueError:
            pass
    return None, None


async def _live_check_credits(gflow_bin: str, profile: str = "") -> dict[str, Any]:
    args = ["credits", "user", "--json"]
    if profile.strip():
        args.extend(["--profile", profile.strip()])
    res = await run_gflow_command(gflow_bin, args, timeout=90.0)
    checked_at = datetime.now(timezone.utc).isoformat()
    if not res["ok"]:
        err = ""
        if isinstance(res["parsed"], dict):
            err = str(res["parsed"].get("detail") or res["parsed"].get("error") or "")
        err = err or (res["stderr"] or res["stdout"]).strip()[-400:] or f"Exit {res['returncode']}"
        return {
            "ok": False,
            "profile": profile or "default",
            "balance": None,
            "checked_at": checked_at,
            "error": err,
        }

    balance, tier = _extract_credit_balance(res["parsed"], res["stdout"])
    payload = {
        "ok": True,
        "profile": profile or "default",
        "balance": balance,
        "tier": tier,
        "raw": res["parsed"],
        "checked_at": checked_at,
    }
    cache_credits(profile or "default", payload)
    return payload


async def _live_check_auth(gflow_bin: str, profile: str = "", probe: bool = True) -> dict[str, Any]:
    profiles = await _fetch_profiles(gflow_bin)
    target = profile.strip()
    if not target:
        for p in profiles:
            if p.get("is_default"):
                target = str(p.get("name") or "")
                break

    checked_at = datetime.now(timezone.utc).isoformat()
    if not probe:
        return {
            "ok": True,
            "profile": target or "default",
            "profiles": profiles,
            "probed": False,
            "checked_at": checked_at,
        }

    args = ["auth", "status"]
    if target:
        args.extend(["--profile", target])
    res = await run_gflow_command(gflow_bin, args, timeout=90.0)
    combined = ((res.get("stdout") or "") + "\n" + (res.get("stderr") or "")).strip()
    lower = combined.lower()
    not_signed_in = (
        not res["ok"]
        or "not signed in" in lower
        or "not to the flow app" in lower
        or "run gflow auth login" in lower
    )
    signed_in = not not_signed_in
    detail = "\n".join(
        ln for ln in combined.splitlines() if ln.strip() and not ln.strip().startswith("{")
    )[-500:]
    payload = {
        "ok": True,
        "profile": target or "default",
        "signed_in": signed_in,
        "probed": True,
        "detail": detail or ("Flow session active" if signed_in else "Session expired"),
        "profiles": profiles,
        "checked_at": checked_at,
    }
    cache_auth(
        target or "default",
        {
            "signed_in": signed_in,
            "detail": payload["detail"],
            "checked_at": checked_at,
        },
    )
    return payload


async def _check_credits_via_extension(cache_key: str = "default") -> dict[str, Any]:
    checked_at = datetime.now(timezone.utc).isoformat()
    probe = await ext_bridge.call_extension("probe_flow", {}, timeout=20.0)
    if not probe.get("ok"):
        return {
            "ok": False,
            "profile": "chrome-ext",
            "balance": None,
            "checked_at": checked_at,
            "source": "chrome_ext",
            "error": str(probe.get("error") or "Chrome 扩展检测失败，请确认扩展已连接"),
        }
    if not probe.get("signed_in"):
        return {
            "ok": False,
            "profile": "chrome-ext",
            "balance": None,
            "checked_at": checked_at,
            "source": "chrome_ext",
            "error": "Chrome 后台 Flow 页面未登录，请点击“Chrome 就绪 → 切到 Chrome”登录账号",
        }
    val = probe.get("credits_value")
    if val is None:
        return {
            "ok": False,
            "profile": "chrome-ext",
            "balance": None,
            "checked_at": checked_at,
            "source": "chrome_ext",
            "error": "扩展暂未读取到积分余额：请在 chrome://extensions 点一次刷新扩展图标，再重试查积分。",
        }
    payload = {
        "ok": True,
        "profile": "chrome-ext",
        "balance": float(val),
        "tier": None,
        "checked_at": checked_at,
        "source": "chrome_ext",
    }
    cache_credits("default", payload)
    if cache_key and cache_key != "default":
        cache_credits(cache_key, payload)
    return payload


async def _collect_studio_state(
    *,
    initial_tab: str = "",
    refresh_credits: bool = False,
    probe_auth: bool = False,
    notice: str = "",
) -> dict[str, Any]:
    cfg = load_settings()
    gflow_bin = resolve_gflow_bin(str(cfg.get("gflow_bin") or ""))
    updated_at = datetime.now(timezone.utc).isoformat()
    bridge_info = ext_bridge.status_snapshot()
    bridge_info["extension_dir"] = str(EXTENSION_DIR)
    use_ext_silent = cfg.get("engine") == "chrome_ext" and ext_bridge.is_connected

    public_settings = {
        k: v for k, v in cfg.items() if k not in {"cached_credits", "cached_auth", "bridge_token"}
    }

    if not gflow_bin:
        credits_info = cfg.get("cached_credits", {}).get("default")
        auth_info = cfg.get("cached_auth", {}).get("default")
        if refresh_credits and use_ext_silent:
            credits_info = await _check_credits_via_extension("default")
        if probe_auth and use_ext_silent:
            p = await ext_bridge.call_extension("probe_flow", {}, timeout=20.0)
            if p.get("ok"):
                auth_info = {
                    "signed_in": bool(p.get("signed_in")),
                    "detail": f"Chrome 后台标签页 ({p.get('url') or ''})",
                    "checked_at": updated_at,
                }
                cache_auth("default", auth_info)
        return {
            "ok": True,
            "updated_at": updated_at,
            "initial_tab": initial_tab or "generate",
            "cli": {"installed": False, "bin": None, "version": None},
            "bridge": bridge_info,
            "active_profile": "",
            "profiles": [],
            "credits": credits_info,
            "auth": auth_info,
            "models": STATIC_MODELS_CATALOG,
            "projects": [],
            "recent_videos": [],
            "recent_images": [],
            "stats_summary": {"projects_count": 0, "succeeded": 0, "failed": 0, "models": {}},
            "jobs": _merged_jobs(limit=25),
            "settings": public_settings,
            "notice": notice,
        }

    version, profiles, models, projects, videos_res, images_res, stats_res = await asyncio.gather(
        _get_cli_version(gflow_bin),
        _fetch_profiles(gflow_bin),
        _get_models_catalog(gflow_bin),
        _fetch_projects(gflow_bin, limit=30),
        _fetch_catalog_kind(gflow_bin, "videos", limit=30),
        _fetch_catalog_kind(gflow_bin, "images", limit=30),
        run_gflow_command(gflow_bin, ["data", "stats", "--json"], timeout=15.0),
    )

    active_profile = str(cfg.get("default_profile") or "")
    if not active_profile:
        for p in profiles:
            if p.get("is_default"):
                active_profile = str(p.get("name") or "")
                break

    profile_key = active_profile or "default"
    credits_info = cfg.get("cached_credits", {}).get(profile_key) or cfg.get("cached_credits", {}).get("default")
    auth_info = cfg.get("cached_auth", {}).get(profile_key) or cfg.get("cached_auth", {}).get("default")

    if refresh_credits:
        if use_ext_silent:
            credits_info = await _check_credits_via_extension(profile_key)
        else:
            credits_info = await _live_check_credits(gflow_bin, profile=active_profile)
    if probe_auth:
        if use_ext_silent:
            p = await ext_bridge.call_extension("probe_flow", {}, timeout=20.0)
            if p.get("ok"):
                auth_info = {
                    "signed_in": bool(p.get("signed_in")),
                    "detail": f"Chrome 后台标签页 ({p.get('url') or ''})",
                    "checked_at": updated_at,
                }
                cache_auth(profile_key, auth_info)
        else:
            auth_info = await _live_check_auth(gflow_bin, profile=active_profile, probe=True)

    succeeded = 0
    failed = 0
    model_counts: dict[str, int] = {}
    if stats_res["ok"] and isinstance(stats_res["parsed"], dict):
        for gen in stats_res["parsed"].get("generations") or []:
            if not isinstance(gen, dict):
                continue
            n = int(gen.get("n") or 0)
            st = str(gen.get("status") or "")
            if st == "succeeded":
                succeeded += n
            elif st == "failed":
                failed += n
            mdl = str(gen.get("model") or "other")
            model_counts[mdl] = model_counts.get(mdl, 0) + n

    return {
        "ok": True,
        "updated_at": updated_at,
        "initial_tab": initial_tab or "generate",
        "cli": {"installed": True, "bin": gflow_bin, "version": version},
        "bridge": bridge_info,
        "active_profile": active_profile,
        "profiles": profiles,
        "credits": credits_info,
        "auth": auth_info,
        "models": models,
        "projects": projects,
        "recent_videos": videos_res.get("items") or [],
        "recent_images": images_res.get("items") or [],
        "stats_summary": {
            "projects_count": len(projects),
            "succeeded": succeeded,
            "failed": failed,
            "models": model_counts,
        },
        "jobs": _merged_jobs(limit=25),
        "settings": public_settings,
        "notice": notice,
    }


@mcp.resource(
    APP_URI,
    name="Google Flow Studio",
    mime_type="text/html;profile=mcp-app",
    meta={"ui": {"prefersBorder": False}},
)
def studio_html() -> str:
    html_path = Path(os.environ.get("GFLOW_STUDIO_HTML", str(DEFAULT_HTML_PATH)))
    if not html_path.exists():
        return (
            "<!doctype html><html><body style='font-family:system-ui;padding:24px'>"
            "<h3>Google Flow Studio UI bundle missing</h3>"
            "<p>Run <code>cd ui &amp;&amp; npm install &amp;&amp; npm run build</code> to generate <code>ui/dist/studio.html</code>.</p>"
            "</body></html>"
        )
    return html_path.read_text(encoding="utf-8")


@mcp.tool(
    name="open_gflow_studio",
    title="Google Flow Studio",
    description="Open the interactive Google Flow Studio dashboard (side pane & sidebar) supporting both the cross-platform Chrome Extension background-tab bridge (macOS/Windows, zero focus stealing) and local gflow-cli.",
    meta=PANE_META,
)
async def open_gflow_studio(tab: str = "") -> types.CallToolResult:
    state = await _collect_studio_state(initial_tab=tab)
    return _ok_result(format_overview_text(state), state)


@mcp.tool(
    name="gflow_studio_overview",
    title="Google Flow Studio Overview",
    description="Fast snapshot of Chrome Extension bridge status, local gflow-cli status, catalog stats, recent media, active jobs, and plugin settings.",
    meta=MODEL_AND_APP_META,
)
async def gflow_studio_overview(
    refresh_credits: bool = False,
    probe_auth: bool = False,
) -> types.CallToolResult:
    state = await _collect_studio_state(
        refresh_credits=refresh_credits,
        probe_auth=probe_auth,
    )
    return _ok_result(format_overview_text(state), state)


@mcp.tool(
    name="gflow_extension_status",
    title="Chrome Extension Bridge Status",
    description="Inspect the local 127.0.0.1 WebSocket bridge status, connected Chrome extension metadata, background Flow tab state, and extension directory path for loading unpacked in Chrome.",
    meta=MODEL_AND_APP_META,
)
async def gflow_extension_status() -> types.CallToolResult:
    snap = ext_bridge.status_snapshot()
    snap["extension_dir"] = str(EXTENSION_DIR)
    # Redact token from model-facing text; UI receives it via app_get_state
    text_lines = [
        f"Bridge listening: {snap['listening']} (ws://127.0.0.1:{snap['port']}/ws)",
        f"Chrome Extension connected: {snap['connected']}",
        f"Extension folder: {EXTENSION_DIR}",
    ]
    if snap.get("flow_tab"):
        text_lines.append(f"Background Flow tab: {snap['flow_tab']}")
    if snap.get("listen_error"):
        text_lines.append(f"Bridge error: {snap['listen_error']}")
    model_snap = {k: v for k, v in snap.items() if k != "token"}
    return _ok_result("\n".join(text_lines), {"ok": True, "bridge": model_snap})


@mcp.tool(
    name="gflow_extension_probe",
    title="Probe Chrome Background Flow Tab",
    description="Inspect the live flow.google.com background tab via the connected Chrome extension (signed-in state, composer readiness, visible credits, selector health) without focusing Chrome.",
    meta=MODEL_AND_APP_META,
)
async def gflow_extension_probe() -> types.CallToolResult:
    res = await ext_bridge.call_extension("probe_flow", {}, timeout=20.0)
    if not res.get("ok"):
        return _error_result(str(res.get("error") or "Probe failed"), res)
    return _ok_result(
        f"Flow tab probe: url={res.get('url')}, signed_in={res.get('signed_in')}, ready={res.get('composer_ready')}, credits={res.get('credits_text')}",
        res,
    )


@mcp.tool(
    name="gflow_extension_open_tab",
    title="Open / Reuse Chrome Flow Tab",
    description="Open or reuse a Google Flow tab in Chrome. Defaults to focus=False (background tab, never steals window focus). Set focus=True only when the user wants to sign in or view Chrome directly.",
    meta=MODEL_AND_APP_META,
)
async def gflow_extension_open_tab(
    focus: bool = False,
    project_url: str = "",
) -> types.CallToolResult:
    action = "focus_tab" if focus else "ensure_tab"
    res = await ext_bridge.call_extension(action, {"url": project_url.strip()}, timeout=15.0)
    if not res.get("ok"):
        return _error_result(str(res.get("error") or "Failed to open Flow tab"), res)
    return _ok_result(
        f"Flow tab ready (tabId={res.get('tabId')}, active={res.get('active')}, url={res.get('url')})",
        res,
    )


@mcp.tool(
    name="gflow_check_credits",
    title="Check Google Flow Credits",
    description="Check Google Flow credits via connected Chrome background tab (if chrome_ext connected) or local `gflow credits user --json`.",
    meta=MODEL_AND_APP_META,
)
async def gflow_check_credits(profile: str = "") -> types.CallToolResult:
    cfg = load_settings()
    if cfg.get("engine") == "chrome_ext" and ext_bridge.is_connected and not profile.strip():
        res = await _check_credits_via_extension(str(cfg.get("default_profile") or "default"))
        if not res.get("ok"):
            return _error_result(str(res.get("error") or format_credits_text(res)), res)
        return _ok_result(format_credits_text(res), res)

    gflow_bin = _get_gflow_bin()
    if not gflow_bin:
        return _error_result("gflow CLI not found, and Chrome extension did not report credits yet (open Flow tab first).")
    target_profile = profile.strip() or str(cfg.get("default_profile") or "")
    res = await _live_check_credits(gflow_bin, profile=target_profile)
    if not res.get("ok"):
        return _error_result(format_credits_text(res), res)
    return _ok_result(format_credits_text(res), res)


@mcp.tool(
    name="gflow_check_auth",
    title="Check Google Flow Auth",
    description="Check Flow login status via Chrome extension background tab or local gflow-cli profiles.",
    meta=MODEL_AND_APP_META,
)
async def gflow_check_auth(profile: str = "", probe: bool = True) -> types.CallToolResult:
    cfg = load_settings()
    if cfg.get("engine") == "chrome_ext" and ext_bridge.is_connected and not profile.strip():
        p = await ext_bridge.call_extension("probe_flow", {}, timeout=20.0)
        if p.get("ok"):
            return _ok_result(
                f"Chrome Flow tab signed_in={p.get('signed_in')} ({p.get('url')})",
                {"ok": True, "signed_in": p.get("signed_in"), "source": "chrome_ext", "probe": p},
            )
        return _error_result(str(p.get("error") or "Chrome Flow tab probe failed"), p)

    gflow_bin = _get_gflow_bin()
    if not gflow_bin:
        return _error_result("Neither Chrome extension nor gflow CLI is available.")
    res = await _live_check_auth(gflow_bin, profile=profile, probe=probe)
    status_word = "active" if res.get("signed_in") else ("not probed" if not probe else "expired / needs login")
    text = f"gflow auth [{res.get('profile')}]: {status_word}\n{res.get('detail') or ''}".strip()
    return _ok_result(text, res)


@mcp.tool(
    name="gflow_list_models",
    title="List Google Flow Models",
    description="List available Google Flow image and video models, aliases, reference image caps, aspect ratios, and durations.",
    meta=MODEL_AND_APP_META,
)
async def gflow_list_models(refresh: bool = False) -> types.CallToolResult:
    gflow_bin = _get_gflow_bin()
    models = await _get_models_catalog(gflow_bin, force=refresh)
    img_names = [m.get("name") for m in (models.get("image") or {}).get("models") or []]
    vid_names = [m.get("name") for m in (models.get("video") or {}).get("models") or []]
    text = f"Image models: {', '.join(map(str, img_names))}\nVideo models: {', '.join(map(str, vid_names))}"
    return _ok_result(text, {"ok": True, "models": models})


@mcp.tool(
    name="gflow_list_catalog",
    title="Browse Google Flow Catalog",
    description="Query the local gflow SQLite catalog offline: kind in ('all', 'videos', 'images', 'projects', 'errors'), optional search filter and limit (1-100).",
    meta=MODEL_AND_APP_META,
)
async def gflow_list_catalog(
    kind: Literal["all", "videos", "images", "projects", "errors"] = "videos",
    limit: int = 25,
    search: str = "",
) -> types.CallToolResult:
    gflow_bin = _get_gflow_bin()
    res = await _fetch_catalog_kind(gflow_bin, kind=kind, limit=limit, search=search)
    if not res.get("ok"):
        return _error_result(str(res.get("error") or "Catalog query failed"), res)
    return _ok_result(f"Catalog [{kind}]: {res['count']} item(s) returned.", res)


@mcp.tool(
    name="gflow_run_generation",
    title="Run Google Flow Generation",
    description=(
        "Execute a credit-guarded Google Flow generation job via Chrome Extension background tab (engine='chrome_ext', zero focus stealing, macOS/Windows) "
        "or local gflow-cli (engine='gflow_cli'). kind: 'image', 'video', 'video_edit', 'video_extend', 'video_upscale', 'image_upscale'."
    ),
    meta=MODEL_AND_APP_META,
)
async def gflow_run_generation(
    kind: Literal["image", "video", "video_edit", "video_extend", "video_upscale", "image_upscale"],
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
    engine: Literal["auto", "chrome_ext", "gflow_cli"] = "auto",
    browser_visibility: str = "",
    wait: bool = False,
    wait_timeout_sec: int = 300,
) -> types.CallToolResult:
    cfg = load_settings()
    selected_engine = engine if engine != "auto" else str(cfg.get("engine") or "chrome_ext")
    eff_out_dir = out_dir.strip() or ("" if out_file.strip() else str(cfg.get("default_out_dir") or ""))
    eff_max_credits = (
        max_credits
        if max_credits is not None
        else (int(cfg.get("max_credits") or 0) if not ignore_max_credits else None)
    )
    eff_model = model.strip()
    if not eff_model:
        if kind == "image":
            eff_model = str(cfg.get("default_image_model") or "nano2.1")
        elif kind == "video":
            eff_model = str(cfg.get("default_video_model") or "omni-1.2-flash")
    eff_aspect = aspect.strip() or (str(cfg.get("default_aspect") or "") if kind in {"image", "video"} else "")

    # Route 1: Chrome Extension background tab (cross-platform, zero focus stealing)
    if selected_engine == "chrome_ext":
        if kind not in {"image", "video"}:
            gflow_bin = _get_gflow_bin()
            if gflow_bin and engine == "auto":
                selected_engine = "gflow_cli"
            else:
                return _error_result(
                    f"Chrome 扩展后台模式目前支持 image / video 生成，{kind} 请切换到 gflow_cli 引擎。"
                )
        else:
            if not ext_bridge.is_connected:
                return _error_result(
                    f"Chrome 扩展未连接到 ws://127.0.0.1:{ext_bridge.status_snapshot()['port']}/ws。"
                    "请先在 Chrome 加载 extension 目录并确认扩展图标显示已连接（或将引擎切换为 gflow_cli）。"
                )
            try:
                job = await ext_bridge.start_generation_job(
                    kind=kind,
                    prompt=prompt,
                    model=eff_model,
                    aspect=eff_aspect,
                    duration=duration,
                    resolution=resolution,
                    count=count,
                    initial_frame=initial_frame,
                    end_frame=end_frame,
                    refs=refs,
                    project=project,
                    out_file=out_file,
                    out_dir=eff_out_dir,
                    max_credits=eff_max_credits,
                )
            except (ValueError, RuntimeError) as exc:
                return _error_result(str(exc))

            if wait:
                final = await ext_bridge.wait_for_job(job.id, timeout=float(max(10, min(wait_timeout_sec, 600))))
                if not final:
                    return _error_result(f"Job {job.id} disappeared")
                if final.get("status") == "failed":
                    return _error_result(format_job_text(final), {"ok": False, "job": final})
                return _ok_result(format_job_text(final), {"ok": True, "job": final})

            snap = job.to_dict()
            return _ok_result(
                f"已派发到 Chrome 后台标签页 [{snap['id']}] ({kind})。用 gflow_job_status(job_id='{snap['id']}') 查看实时进度。",
                {"ok": True, "job": snap},
            )

    # Route 2: Local gflow-cli engine
    gflow_bin = _get_gflow_bin()
    if not gflow_bin:
        return _error_result("未检测到 gflow CLI。请连接 Chrome 扩展（chrome_ext 引擎）或安装 gflow-cli。")

    eff_profile = profile.strip() or str(cfg.get("default_profile") or "")
    eff_vis = browser_visibility.strip() or str(cfg.get("browser_visibility") or "")

    try:
        args, out_target = build_generation_args(
            kind=kind,
            prompt=prompt,
            source=source,
            media_id=media_id,
            model=eff_model,
            aspect=eff_aspect,
            duration=duration,
            resolution=resolution,
            count=count,
            initial_frame=initial_frame,
            end_frame=end_frame,
            refs=refs,
            project=project,
            project_name=project_name,
            out_file=out_file,
            out_dir=eff_out_dir,
            profile=eff_profile,
            max_credits=eff_max_credits,
            ignore_max_credits=ignore_max_credits,
            scale=scale,
            browser_visibility=eff_vis,
        )
    except ValueError as exc:
        return _error_result(f"Invalid parameters: {exc}")

    label = (prompt.strip() or source.strip() or media_id.strip())[:80]
    job = await cli_job_manager.start_job(
        gflow_bin=gflow_bin,
        kind=kind,
        summary=f"{kind}: {label}",
        args=args,
        out_target=out_target,
    )

    if wait:
        final = await cli_job_manager.wait_for_job(job.id, timeout=float(max(10, min(wait_timeout_sec, 600))))
        if not final:
            return _error_result(f"Job {job.id} disappeared")
        if final.get("status") == "failed":
            return _error_result(format_job_text(final), {"ok": False, "job": final})
        return _ok_result(format_job_text(final), {"ok": True, "job": final})

    snap = job.to_dict()
    return _ok_result(
        f"Started background job [{snap['id']}] ({kind}). Poll with gflow_job_status(job_id='{snap['id']}').",
        {"ok": True, "job": snap},
    )


@mcp.tool(
    name="gflow_job_status",
    title="Google Flow Job Status",
    description="Check status, elapsed time, output paths, and logs for a specific job_id, or list all active & recent jobs across both Chrome Extension and CLI engines.",
    meta=MODEL_AND_APP_META,
)
async def gflow_job_status(job_id: str = "") -> types.CallToolResult:
    if job_id.strip():
        jid = job_id.strip()
        job = ext_bridge.get_job(jid) or cli_job_manager.get_job(jid)
        if not job:
            return _error_result(f"Job not found: {jid}")
        return _ok_result(format_job_text(job), {"ok": True, "job": job})
    jobs = _merged_jobs(limit=25)
    running = sum(1 for j in jobs if j.get("status") == "running")
    text = f"Google Flow jobs: {running} running, {len(jobs)} total tracked."
    return _ok_result(text, {"ok": True, "jobs": jobs})


@mcp.tool(
    name="gflow_cancel_job",
    title="Cancel Google Flow Job",
    description="Cancel a running Chrome Extension or local CLI generation job cleanly.",
    meta=MODEL_AND_APP_META,
)
async def gflow_cancel_job(job_id: str) -> types.CallToolResult:
    jid = job_id.strip()
    if ext_bridge.get_job(jid) is not None:
        res = await ext_bridge.cancel_job(jid)
    else:
        res = await cli_job_manager.cancel_job(jid)
    if not res.get("ok"):
        return _error_result(str(res.get("error") or "Cancel failed"), res)
    return _ok_result(f"Cancelled job {jid}", res)


@mcp.tool(
    name="gflow_download_media",
    title="Recover / Download Flow Video",
    description="Download an already-generated Flow video by media_id at zero credit cost (`gflow data download`).",
    meta=MODEL_AND_APP_META,
)
async def gflow_download_media(
    media_id: str,
    out_dir: str = "",
    profile: str = "",
) -> types.CallToolResult:
    gflow_bin = _get_gflow_bin()
    if not gflow_bin:
        return _error_result("gflow CLI not found on PATH or ~/.local/bin.")
    mid = media_id.strip()
    if not mid:
        return _error_result("media_id is required.")
    cfg = load_settings()
    target_out = os.path.expanduser(out_dir.strip() or str(cfg.get("default_out_dir") or ""))
    args = ["data", "download", mid, "--json"]
    if target_out:
        Path(target_out).mkdir(parents=True, exist_ok=True)
        args.extend(["--out", target_out])
    if profile.strip():
        args.extend(["--profile", profile.strip()])
    res = await run_gflow_command(gflow_bin, args, timeout=180.0)
    if not res["ok"]:
        err = (res["stderr"] or res["stdout"]).strip()[-400:] or f"Exit {res['returncode']}"
        return _error_result(f"Download failed for {mid}: {err}", res)
    return _ok_result(
        f"Downloaded media {mid} ({res['elapsed_seconds']}s).",
        {"ok": True, "result": res["parsed"] or res["stdout"]},
    )


@mcp.tool(
    name="gflow_doctor",
    title="Google Flow Diagnostics",
    description="Run read-only diagnostics covering both Chrome Extension bridge health and optional `gflow doctor --json`.",
    meta=MODEL_AND_APP_META,
)
async def gflow_doctor() -> types.CallToolResult:
    bridge_snap = {k: v for k, v in ext_bridge.status_snapshot().items() if k != "token"}
    ext_probe = None
    if ext_bridge.is_connected:
        ext_probe = await ext_bridge.call_extension("probe_flow", {}, timeout=15.0)

    cli_doctor = None
    gflow_bin = _get_gflow_bin()
    if gflow_bin:
        res = await run_gflow_command(gflow_bin, ["doctor", "--json"], timeout=30.0)
        cli_doctor = res["parsed"] if isinstance(res["parsed"], dict) else {"raw": res["stdout"] or res["stderr"]}

    summary = f"Doctor: extension_connected={bridge_snap['connected']}, cli_installed={bool(gflow_bin)}"
    return _ok_result(
        summary,
        {"ok": True, "doctor": {"bridge": bridge_snap, "extension_probe": ext_probe, "cli_doctor": cli_doctor}},
    )


# ---------------------------------------------------------------------------
# App-Only Tools (called by Studio UI iframe; hidden from model context)
# ---------------------------------------------------------------------------


@mcp.tool(
    name="app_get_state",
    title="Studio Refresh State",
    description="App-only state refresh for Google Flow Studio UI.",
    meta=APP_ONLY_META,
)
async def app_get_state(
    refresh_credits: bool = False,
    probe_auth: bool = False,
) -> types.CallToolResult:
    state = await _collect_studio_state(
        refresh_credits=refresh_credits,
        probe_auth=probe_auth,
    )
    return _ok_result("ok", state)


@mcp.tool(
    name="app_extension_action",
    title="Studio Extension Action",
    description="App-only helper to probe, ensure background Flow tab, or focus Flow tab in Chrome.",
    meta=APP_ONLY_META,
)
async def app_extension_action(
    action: Literal["probe_flow", "ensure_tab", "focus_tab"],
    url: str = "",
) -> types.CallToolResult:
    res = await ext_bridge.call_extension(action, {"url": url.strip()}, timeout=20.0)
    if not res.get("ok"):
        return _error_result(str(res.get("error") or f"{action} failed"), res)
    state = await _collect_studio_state()
    return _ok_result("ok", {"ok": True, "result": res, "state": state})


@mcp.tool(
    name="app_rotate_bridge_token",
    title="Studio Rotate Bridge Token",
    description="App-only helper to rotate the local Chrome Extension bridge token.",
    meta=APP_ONLY_META,
)
async def app_rotate_bridge_token() -> types.CallToolResult:
    rotate_bridge_token()
    state = await _collect_studio_state(notice="已重新生成配对密钥，请复制到 Chrome 扩展中更新。")
    return _ok_result("ok", {"ok": True, "state": state})


def _allowed_media_scope() -> tuple[set[str], list[Path]]:
    cfg = load_settings()
    allowed_dirs = [
        Path(os.path.expanduser(str(cfg.get("default_out_dir") or ""))),
        get_data_dir() / "uploads",
    ]
    allowed_exact = (
        set(_catalog_allowed_paths)
        | cli_job_manager.known_output_paths()
        | ext_bridge.known_output_paths()
    )
    return allowed_exact, allowed_dirs


@mcp.tool(
    name="app_get_media_preview",
    title="Studio Media Thumbnail Preview",
    description="App-only safe image & video cover thumbnail loader for catalog or output files.",
    meta=APP_ONLY_META,
)
async def app_get_media_preview(local_path: str) -> types.CallToolResult:
    allowed_exact, allowed_dirs = _allowed_media_scope()
    thumbs_dir = get_data_dir() / "thumbs"
    res = await asyncio.to_thread(
        load_safe_image_preview,
        local_path,
        allowed_exact,
        allowed_dirs,
        thumbs_dir,
    )
    if not res.get("ok"):
        return _error_result(str(res.get("error") or "Preview unavailable"), res)
    return _ok_result("ok", res)


@mcp.tool(
    name="app_get_video_chunk",
    title="Studio Inline Video Stream Chunk",
    description="App-only bounded binary chunk reader for playing local Flow videos inline inside the Studio player.",
    meta=APP_ONLY_META,
)
async def app_get_video_chunk(
    local_path: str,
    offset: int = 0,
    length: int = 2 * 1024 * 1024,
) -> types.CallToolResult:
    allowed_exact, allowed_dirs = _allowed_media_scope()
    res = await asyncio.to_thread(
        load_safe_video_chunk,
        local_path,
        allowed_exact,
        allowed_dirs,
        offset=offset,
        length=length,
    )
    if not res.get("ok"):
        return _error_result(str(res.get("error") or "Video unavailable"), res)
    return _ok_result("ok", res)


@mcp.tool(
    name="app_extract_video_frame",
    title="Studio Extract Video Frame",
    description="App-only helper to extract the first frame, last frame, or an exact paused timestamp frame from a local video as a lossless PNG ready for I2V / R2V chaining.",
    meta=APP_ONLY_META,
)
async def app_extract_video_frame(
    local_path: str,
    mode: Literal["first", "last", "timestamp"] = "last",
    timestamp_sec: Optional[float] = None,
) -> types.CallToolResult:
    allowed_exact, allowed_dirs = _allowed_media_scope()
    uploads_dir = get_data_dir() / "uploads"
    res = await asyncio.to_thread(
        extract_video_frame_to_file,
        local_path,
        allowed_exact,
        allowed_dirs,
        uploads_dir,
        mode=mode,
        timestamp_sec=timestamp_sec,
    )
    if not res.get("ok"):
        return _error_result(str(res.get("error") or "Frame extraction failed"), res)
    if res.get("local_path"):
        _catalog_allowed_paths.add(str(res["local_path"]))
    return _ok_result("ok", res)


_UPLOAD_ALLOWED_EXTS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".bmp",
    ".mp4",
    ".mov",
    ".webm",
    ".m4v",
}
_UPLOAD_MAX_BYTES = 25 * 1024 * 1024  # 25 MB


def _open_path_in_os(target: Path) -> None:
    system = platform.system()
    if system == "Darwin":
        subprocess.Popen(["open", str(target)])
    elif system == "Windows":
        os.startfile(str(target))  # type: ignore[attr-defined]
    else:
        subprocess.Popen(["xdg-open", str(target)])


@mcp.tool(
    name="app_upload_input_file",
    title="Studio Upload Input Media",
    description="App-only helper that stages a drag-and-dropped, selected, or pasted image/video from the Studio UI into plugin uploads storage.",
    meta=APP_ONLY_META,
)
async def app_upload_input_file(filename: str, data_base64: str) -> types.CallToolResult:
    raw_name = Path(filename or "upload.png").name
    ext = Path(raw_name).suffix.lower()
    if ext not in _UPLOAD_ALLOWED_EXTS:
        return _error_result(f"不支持的文件格式 ({ext or '无后缀'})，支持 PNG/JPG/WebP/GIF/MP4/MOV/WebM。")

    payload_b64 = (data_base64 or "").strip()
    if "," in payload_b64 and payload_b64.startswith("data:"):
        payload_b64 = payload_b64.split(",", 1)[1]
    if not payload_b64:
        return _error_result("文件内容为空。")

    try:
        raw_bytes = base64.b64decode(payload_b64, validate=False)
    except Exception as exc:
        return _error_result(f"文件解码失败：{exc}")

    if not raw_bytes:
        return _error_result("文件内容为空。")
    if len(raw_bytes) > _UPLOAD_MAX_BYTES:
        return _error_result("单个文件大小不能超过 25 MB。")

    safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(raw_name).stem).strip("._")[:64] or "media"
    uploads_dir = get_data_dir() / "uploads"
    uploads_dir.mkdir(parents=True, exist_ok=True)
    dest = (uploads_dir / f"{uuid.uuid4().hex[:10]}_{safe_stem}{ext}").resolve()
    await asyncio.to_thread(dest.write_bytes, raw_bytes)
    _catalog_allowed_paths.add(str(dest))

    return _ok_result(
        f"Uploaded {raw_name}",
        {
            "ok": True,
            "local_path": str(dest),
            "filename": raw_name,
            "size_bytes": len(raw_bytes),
        },
    )


@mcp.tool(
    name="app_open_folder",
    title="Studio Reveal Folder or Open File in OS",
    description="App-only helper to reveal the Chrome extension directory, output directory, file parent folder, or open a generated media file in the OS default player.",
    meta=APP_ONLY_META,
)
async def app_open_folder(
    target: Literal["extension", "output", "file_parent", "file"] = "extension",
    file_path: str = "",
) -> types.CallToolResult:
    cfg = load_settings()
    out_dir = Path(os.path.expanduser(str(cfg.get("default_out_dir") or ""))).resolve()
    if target == "extension":
        folder = EXTENSION_DIR.resolve()
    elif target == "output":
        out_dir.mkdir(parents=True, exist_ok=True)
        folder = out_dir
    else:
        raw = Path(os.path.expanduser(file_path.strip())).resolve() if file_path.strip() else out_dir
        allowed_exact, allowed_dirs = _allowed_media_scope()
        is_allowed = str(raw) in allowed_exact or raw == out_dir or any(
            d.resolve() in raw.parents for d in allowed_dirs if d.exists()
        )
        if not is_allowed:
            return _error_result("只能打开输出目录或已记录的生成素材。")
        folder = raw if (target == "file" and raw.is_file()) else (raw.parent if raw.is_file() else raw)

    if not folder.exists():
        return _error_result(f"目录不存在：{folder}")

    try:
        await asyncio.to_thread(_open_path_in_os, folder)
    except Exception as exc:
        return _error_result(f"打开目录失败：{exc}", {"path": str(folder)})
    return _ok_result(f"Opened {folder}", {"ok": True, "path": str(folder)})


@mcp.tool(
    name="app_update_settings",
    title="Studio Update Settings",
    description="App-only settings persistence for Google Flow Studio.",
    meta=APP_ONLY_META,
)
async def app_update_settings(
    engine: Optional[str] = None,
    bridge_port: Optional[int] = None,
    browser_visibility: Optional[str] = None,
    default_profile: Optional[str] = None,
    default_out_dir: Optional[str] = None,
    max_credits: Optional[int] = None,
    default_image_model: Optional[str] = None,
    default_video_model: Optional[str] = None,
    default_aspect: Optional[str] = None,
    gflow_bin: Optional[str] = None,
) -> types.CallToolResult:
    prev_port = int(load_settings().get("bridge_port") or 19420)
    try:
        updated = update_settings(
            {
                "engine": engine,
                "bridge_port": bridge_port,
                "browser_visibility": browser_visibility,
                "default_profile": default_profile,
                "default_out_dir": default_out_dir,
                "max_credits": max_credits,
                "default_image_model": default_image_model,
                "default_video_model": default_video_model,
                "default_aspect": default_aspect,
                "gflow_bin": gflow_bin,
            }
        )
    except ValueError as exc:
        return _error_result(str(exc))

    notice = "设置已保存"
    if int(updated.get("bridge_port") or 19420) != prev_port:
        await ext_bridge.stop()
        await ext_bridge.start()
        notice = f"设置已保存，本地桥接端口已切换到 {updated['bridge_port']}"

    state = await _collect_studio_state(notice=notice)
    return _ok_result("Settings updated", {"ok": True, "settings": updated, "state": state})


@mcp.tool(
    name="app_trigger_auth_login",
    title="Studio Trigger Auth Login",
    description="App-only helper to launch `gflow auth login` in an interactive terminal window.",
    meta=APP_ONLY_META,
)
async def app_trigger_auth_login(profile: str = "") -> types.CallToolResult:
    gflow_bin = _get_gflow_bin()
    if not gflow_bin:
        return _error_result("gflow CLI not found.")
    try:
        res = await asyncio.to_thread(launch_auth_login_terminal, gflow_bin, profile)
    except ValueError as exc:
        return _error_result(str(exc))
    if not res.get("ok"):
        return _error_result(str(res.get("error") or "Failed to launch login"), res)
    return _ok_result(str(res.get("message") or "Launched"), res)


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--data-dir", dest="data_dir", default=None)
    args, _ = parser.parse_known_args()
    data_dir = args.data_dir or os.environ.get("GFLOW_STUDIO_DATA_DIR")
    if data_dir:
        set_data_dir(data_dir)
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
