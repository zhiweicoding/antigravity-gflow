#!/usr/bin/env python3
"""Cross-platform installer for Google Flow Studio (Antigravity Plugin + Chrome MV3 Extension).

Works on macOS, Windows, and Linux using only the Python standard library.
Usage:
    python3 scripts/install.py
    python3 scripts/install.py --no-open
"""

from __future__ import annotations

import argparse
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
PLUGINS_DIR = Path.home() / ".gemini" / "config" / "plugins"
TARGET_PLUGIN_DIR = PLUGINS_DIR / "gflow"


def _copy_to_clipboard(text: str) -> bool:
    system = platform.system()
    try:
        if system == "Darwin":
            subprocess.run(["pbcopy"], input=text.encode("utf-8"), check=True)
            return True
        if system == "Windows":
            subprocess.run(["clip"], input=text.encode("utf-16le"), check=True)
            return True
        for cmd in (["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]):
            if shutil.which(cmd[0]):
                subprocess.run(cmd, input=text.encode("utf-8"), check=True)
                return True
    except Exception:
        return False
    return False


def _open_extension_folder(ext_dir: Path) -> bool:
    system = platform.system()
    try:
        if system == "Darwin":
            subprocess.Popen(["open", str(ext_dir)])
            return True
        if system == "Windows":
            os.startfile(str(ext_dir))  # type: ignore[attr-defined]
            return True
        if shutil.which("xdg-open"):
            subprocess.Popen(["xdg-open", str(ext_dir)])
            return True
    except Exception:
        return False
    return False


def _open_chrome_extensions_page() -> bool:
    system = platform.system()
    try:
        if system == "Darwin":
            chrome_app = Path("/Applications/Google Chrome.app")
            if chrome_app.exists():
                subprocess.Popen(["open", "-a", "Google Chrome", "chrome://extensions"])
                return True
        elif system == "Windows":
            candidates = [
                Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")) / "Google/Chrome/Application/chrome.exe",
                Path(os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")) / "Google/Chrome/Application/chrome.exe",
                Path(os.environ.get("LOCALAPPDATA", "")) / "Google/Chrome/Application/chrome.exe",
            ]
            for cand in candidates:
                if cand.is_file():
                    subprocess.Popen([str(cand), "chrome://extensions"])
                    return True
        else:
            for bin_name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
                exe = shutil.which(bin_name)
                if exe:
                    subprocess.Popen([exe, "chrome://extensions"])
                    return True
    except Exception:
        return False
    return False


def _ensure_plugin_link() -> Path:
    PLUGINS_DIR.mkdir(parents=True, exist_ok=True)
    if REPO_ROOT.resolve() == TARGET_PLUGIN_DIR.resolve():
        print(f"[ok] Plugin already located at {TARGET_PLUGIN_DIR}")
        return TARGET_PLUGIN_DIR

    if TARGET_PLUGIN_DIR.is_symlink():
        if TARGET_PLUGIN_DIR.resolve() == REPO_ROOT.resolve():
            print(f"[ok] Symlink already active: {TARGET_PLUGIN_DIR} -> {REPO_ROOT}")
            return TARGET_PLUGIN_DIR
        TARGET_PLUGIN_DIR.unlink()
    elif TARGET_PLUGIN_DIR.exists():
        print(f"[warn] {TARGET_PLUGIN_DIR} already exists (not a symlink). Using existing location.")
        return TARGET_PLUGIN_DIR

    system = platform.system()
    if system == "Windows":
        try:
            subprocess.run(
                ["cmd", "/c", "mklink", "/J", str(TARGET_PLUGIN_DIR), str(REPO_ROOT)],
                check=True,
                capture_output=True,
            )
            print(f"[ok] Created Windows junction: {TARGET_PLUGIN_DIR} -> {REPO_ROOT}")
            return TARGET_PLUGIN_DIR
        except Exception:
            shutil.copytree(REPO_ROOT, TARGET_PLUGIN_DIR, ignore=shutil.ignore_patterns(".git", ".venv", "node_modules"))
            print(f"[ok] Copied plugin into {TARGET_PLUGIN_DIR}")
            return TARGET_PLUGIN_DIR

    TARGET_PLUGIN_DIR.symlink_to(REPO_ROOT)
    print(f"[ok] Linked plugin: {TARGET_PLUGIN_DIR} -> {REPO_ROOT}")
    return TARGET_PLUGIN_DIR


def _sync_python_env(plugin_dir: Path) -> None:
    uv_bin = shutil.which("uv")
    if not uv_bin:
        for fallback in (
            Path.home() / ".local" / "bin" / "uv",
            Path.home() / ".cargo" / "bin" / "uv",
            Path.home() / ".local" / "bin" / "uv.exe",
        ):
            if fallback.is_file():
                uv_bin = str(fallback)
                break
    if not uv_bin:
        print(
            "[error] 'uv' is not installed. Install it first:\n"
            "  macOS/Linux: curl -LsSf https://astral.sh/uv/install.sh | sh\n"
            "  Windows:     powershell -ExecutionPolicy ByPass -c \"irm https://astral.sh/uv/install.ps1 | iex\"",
            file=sys.stderr,
        )
        sys.exit(1)

    server_dir = plugin_dir / "server"
    print(f"[run] {uv_bin} --directory {server_dir} sync")
    subprocess.run([uv_bin, "--directory", str(server_dir), "sync"], check=True)
    print("[ok] Python MCP server environment ready.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Install Google Flow Studio Antigravity Plugin + Chrome Extension helper")
    parser.add_argument("--no-open", action="store_true", help="Do not open Finder/Explorer or Chrome automatically")
    args = parser.parse_args()

    plugin_dir = _ensure_plugin_link()
    _sync_python_env(plugin_dir)

    ext_dir = (plugin_dir / "extension").resolve()
    studio_bundle = plugin_dir / "ui" / "dist" / "studio.html"
    if not studio_bundle.is_file():
        print(f"[warn] Missing UI bundle at {studio_bundle}. Run: cd ui && npm install && npm run build")

    copied = _copy_to_clipboard(str(ext_dir))
    if not args.no_open:
        _open_extension_folder(ext_dir)
        _open_chrome_extensions_page()

    print("\n=== Google Flow Studio 安装完成 ===")
    print(f"1. Antigravity 插件路径：{plugin_dir}")
    print(f"2. Chrome 扩展目录：{ext_dir}" + (" （已自动复制到剪贴板）" if copied else ""))
    print("3. 安装 Chrome 扩展（30 秒）：")
    print("   - 打开 Chrome -> chrome://extensions -> 开启右上角「开发者模式」")
    print("   - 点击「加载已解压的扩展程序」并选择上面的 extension 目录")
    print("4. 重启或刷新 Antigravity，打开「Google Flow Studio」面板，点「一键复制配对密钥」粘贴到 Chrome 扩展弹窗即可。")


if __name__ == "__main__":
    main()
