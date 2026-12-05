"""Concise text formatters for MCP CallToolResult content blocks."""

from __future__ import annotations

from typing import Any


def format_overview_text(state: dict[str, Any]) -> str:
    cfg = state.get("settings") or {}
    engine = cfg.get("engine") or "chrome_ext"
    bridge = state.get("bridge") or {}
    cli = state.get("cli") or {}

    ext_status = (
        f"connected ({(bridge.get('flow_tab') or {}).get('url') or 'no Flow tab yet'})"
        if bridge.get("connected")
        else f"waiting on ws://127.0.0.1:{bridge.get('port', 19420)}/ws"
    )
    cli_status = f"v{cli.get('version')}" if cli.get("installed") else "not installed (optional)"
    profile = state.get("active_profile") or "(default)"
    credits = state.get("credits") or {}
    credit_str = (
        f"{credits.get('balance')} credits (checked {credits.get('checked_at', '')[:16]})"
        if credits.get("balance") is not None
        else "not queried yet"
    )
    stats = state.get("stats_summary") or {}
    running = [j for j in (state.get("jobs") or []) if j.get("status") == "running"]
    lines = [
        f"Google Flow Studio (engine={engine})",
        f"- Chrome Extension bridge: {ext_status}",
        f"- Local gflow-cli: {cli_status} | profile={profile}",
        f"- Credits: {credit_str}",
        f"- Catalog: {stats.get('projects_count', 0)} projects, {stats.get('succeeded', 0)} succeeded / {stats.get('failed', 0)} failed",
        f"- Active jobs: {len(running)} running | max_credits={cfg.get('max_credits', 100)}",
    ]
    return "\n".join(lines)


def format_credits_text(res: dict[str, Any]) -> str:
    if not res.get("ok"):
        return f"Credit check failed: {res.get('error') or 'unknown error'}"
    bal = res.get("balance")
    profile = res.get("profile") or "default"
    tier = res.get("tier")
    tier_str = f" ({tier})" if tier else ""
    return f"Google Flow credits [{profile}]: {bal}{tier_str}"


def format_job_text(job: dict[str, Any]) -> str:
    status = job.get("status", "unknown")
    jid = job.get("id", "?")
    kind = job.get("kind", "job")
    engine = job.get("engine", "gflow_cli")
    elapsed = job.get("elapsed_seconds", 0)
    lines = [f"[{jid}] {kind} ({engine}) — {status} ({elapsed}s)"]
    if job.get("quoted_credits") is not None:
        lines.append(f"Quoted credits: {job['quoted_credits']}")
    if job.get("output_paths"):
        lines.append("Outputs: " + ", ".join(job["output_paths"]))
    if job.get("media_ids"):
        lines.append("Media IDs: " + ", ".join(job["media_ids"]))
    if job.get("error"):
        lines.append(f"Error: {job['error']}")
    return "\n".join(lines)
