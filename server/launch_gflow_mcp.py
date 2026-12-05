"""Cross-platform launcher for optional upstream `gflow mcp run` (macOS / Windows / Linux)."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path


def _find_gflow() -> str | None:
    env_bin = os.environ.get("GFLOW_BIN", "").strip()
    if env_bin and Path(os.path.expanduser(env_bin)).is_file():
        return os.path.expanduser(env_bin)

    found = shutil.which("gflow")
    if found:
        return found

    home = Path.home()
    candidates = [
        home / ".local" / "bin" / ("gflow.exe" if sys.platform == "win32" else "gflow"),
        home / "AppData" / "Local" / "uv" / "bin" / "gflow.exe",
        Path("/opt/homebrew/bin/gflow"),
        Path("/usr/local/bin/gflow"),
    ]
    for c in candidates:
        if c.is_file():
            return str(c)
    return None


def main() -> int:
    gflow_bin = _find_gflow()
    if not gflow_bin:
        sys.stderr.write(
            "gflow CLI not found. Install with `uv tool install gflow-cli` if you want the optional gflow_cli MCP tools.\n"
        )
        return 1
    env = dict(os.environ)
    env["GFLOW_CLI_UPDATE_CHECK"] = "0"
    if sys.platform != "win32":
        os.execvpe(gflow_bin, [gflow_bin, "mcp", "run", *sys.argv[1:]], env)
    proc = subprocess.run([gflow_bin, "mcp", "run", *sys.argv[1:]], env=env)
    return proc.returncode


if __name__ == "__main__":
    raise SystemExit(main())
