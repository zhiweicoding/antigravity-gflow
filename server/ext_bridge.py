"""Loopback-only authenticated WebSocket & HTTP bridge for the Chrome MV3 extension.

Allows Antigravity (macOS / Windows / Linux) to drive a real Chrome background tab on
https://flow.google.com/ without launching extra Chrome instances, Docker, or stealing focus.
"""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import mimetypes
import os
import re
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

import uvicorn
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, Response
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect

logger = logging.getLogger("gflow-studio.bridge")

MAX_LOG_CHARS = 16_000
MAX_ARTIFACT_BYTES = 250 * 1024 * 1024  # 250 MB safety cap for 4K videos
SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
ALLOWED_ORIGIN_RE = re.compile(
    r"^(chrome-extension://[a-z]{32}|https?://(127\.0\.0\.1|localhost)(:\d+)?)$"
)


def _sanitize_filename(name: str, fallback: str = "flow_output.bin") -> str:
    base = Path(name or fallback).name
    cleaned = SAFE_FILENAME_RE.sub("_", base).strip("._")
    return cleaned[:120] or fallback


@dataclass
class ExtensionJob:
    id: str
    kind: str
    summary: str
    out_file: str = ""
    out_dir: str = ""
    input_files: list[str] = field(default_factory=list)
    status: str = "running"  # running | succeeded | failed | cancelled
    stage: str = "dispatching"
    started_at: float = field(default_factory=time.time)
    finished_at: Optional[float] = None
    output_paths: list[str] = field(default_factory=list)
    media_ids: list[str] = field(default_factory=list)
    quoted_credits: Optional[int] = None
    error: str = ""
    logs: str = ""
    _done_event: asyncio.Event = field(default_factory=asyncio.Event, repr=False)

    def append_log(self, line: str) -> None:
        ts = datetime.now().strftime("%H:%M:%S")
        next_logs = f"{self.logs}[{ts}] {line}\n"
        if len(next_logs) > MAX_LOG_CHARS:
            next_logs = next_logs[-MAX_LOG_CHARS:]
        self.logs = next_logs

    def to_dict(self) -> dict[str, Any]:
        end_ts = self.finished_at or time.time()
        return {
            "id": self.id,
            "engine": "chrome_ext",
            "kind": self.kind,
            "summary": self.summary,
            "command": f"chrome-ext:{self.kind} ({self.stage})",
            "out_target": self.out_file or self.out_dir,
            "status": self.status,
            "stage": self.stage,
            "started_at": datetime.fromtimestamp(self.started_at, tz=timezone.utc).isoformat(),
            "finished_at": (
                datetime.fromtimestamp(self.finished_at, tz=timezone.utc).isoformat()
                if self.finished_at
                else None
            ),
            "elapsed_seconds": round(max(0.0, end_ts - self.started_at), 1),
            "returncode": 0 if self.status == "succeeded" else (None if self.status == "running" else 1),
            "output_paths": list(self.output_paths),
            "media_ids": list(self.media_ids),
            "quoted_credits": self.quoted_credits,
            "error": self.error,
            "log_tail": self.logs[-3000:],
        }


class ExtensionBridge:
    """Loopback-only WebSocket & HTTP server coordinating the Chrome MV3 extension."""

    def __init__(
        self,
        *,
        get_token: Callable[[], str],
        get_port: Callable[[], int],
        on_job_finished: Optional[Callable[[dict[str, Any]], None]] = None,
    ) -> None:
        self._get_token = get_token
        self._get_port = get_port
        self._on_job_finished = on_job_finished

        self._ws: Optional[WebSocket] = None
        self._client_info: dict[str, Any] = {}
        self._connected_at: Optional[float] = None
        self._last_seen_at: Optional[float] = None
        self._flow_tab: dict[str, Any] = {}

        self._pending_rpc: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._jobs: dict[str, ExtensionJob] = {}

        self._server: Optional[uvicorn.Server] = None
        self._serve_task: Optional[asyncio.Task[Any]] = None
        self._listening: bool = False
        self._listen_error: str = ""
        self._bound_port: int = 0

        self.app = self._build_app()

    def _token_ok(self, provided: Optional[str]) -> bool:
        expected = (self._get_token() or "").strip()
        if not expected or not provided:
            return False
        return hmac.compare_digest(expected, provided.strip())

    def _origin_ok(self, origin: Optional[str]) -> bool:
        if not origin:
            return True
        return bool(ALLOWED_ORIGIN_RE.match(origin.strip()))

    def _build_app(self) -> Starlette:
        return Starlette(
            routes=[
                Route("/api/health", self._http_health, methods=["GET"]),
                Route("/api/jobs/{job_id}/input/{idx:int}", self._http_get_input, methods=["GET"]),
                Route("/api/jobs/{job_id}/artifact", self._http_upload_artifact, methods=["POST"]),
                WebSocketRoute("/ws", self._ws_endpoint),
            ]
        )

    def _auth_request(self, request: Request) -> Optional[Response]:
        if not self._origin_ok(request.headers.get("origin")):
            return JSONResponse({"ok": False, "error": "Forbidden origin"}, status_code=403)
        token = request.headers.get("x-bridge-token") or request.query_params.get("token")
        if not self._token_ok(token):
            return JSONResponse({"ok": False, "error": "Unauthorized"}, status_code=401)
        return None

    async def _http_health(self, request: Request) -> Response:
        err = self._auth_request(request)
        if err is not None:
            return err
        return JSONResponse(
            {
                "ok": True,
                "plugin": "gflow-studio",
                "version": "0.2.0",
                "connected": self.is_connected,
                "port": self._bound_port or self._get_port(),
            }
        )

    async def _http_get_input(self, request: Request) -> Response:
        err = self._auth_request(request)
        if err is not None:
            return err
        job_id = str(request.path_params["job_id"])
        idx = int(request.path_params["idx"])
        job = self._jobs.get(job_id)
        if not job or idx < 0 or idx >= len(job.input_files):
            return JSONResponse({"ok": False, "error": "Input file not found"}, status_code=404)
        fpath = Path(job.input_files[idx])
        if not fpath.is_file():
            return JSONResponse({"ok": False, "error": "Input file missing on disk"}, status_code=404)
        mime, _ = mimetypes.guess_type(str(fpath))
        return FileResponse(
            path=str(fpath),
            media_type=mime or "application/octet-stream",
            filename=fpath.name,
        )

    async def _http_upload_artifact(self, request: Request) -> Response:
        err = self._auth_request(request)
        if err is not None:
            return err
        job_id = str(request.path_params["job_id"])
        job = self._jobs.get(job_id)
        if not job:
            return JSONResponse({"ok": False, "error": "Unknown job_id"}, status_code=404)

        body = await request.body()
        if not body:
            return JSONResponse({"ok": False, "error": "Empty artifact body"}, status_code=400)
        if len(body) > MAX_ARTIFACT_BYTES:
            return JSONResponse({"ok": False, "error": "Artifact exceeds size limit"}, status_code=413)

        raw_name = request.query_params.get("filename") or request.headers.get("x-filename") or ""
        ext_hint = mimetypes.guess_extension(request.headers.get("content-type", "").split(";")[0].strip()) or ".bin"
        if ext_hint == ".jpe":
            ext_hint = ".jpg"
        safe_name = _sanitize_filename(raw_name, fallback=f"flow_{job.id}_{len(job.output_paths) + 1}{ext_hint}")

        if job.out_file and len(job.output_paths) == 0:
            dest = Path(os.path.expanduser(job.out_file)).resolve()
        else:
            out_dir = Path(os.path.expanduser(job.out_dir or str(Path.home() / "Downloads" / "gflow-studio"))).resolve()
            dest = out_dir / safe_name

        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp_dest = dest.with_suffix(dest.suffix + f".tmp.{uuid.uuid4().hex[:6]}")
        try:
            tmp_dest.write_bytes(body)
            os.replace(tmp_dest, dest)
        finally:
            if tmp_dest.exists():
                try:
                    tmp_dest.unlink()
                except OSError:
                    pass

        saved = str(dest)
        if saved not in job.output_paths:
            job.output_paths.append(saved)
        media_id = (request.query_params.get("media_id") or "").strip()
        if media_id and media_id not in job.media_ids:
            job.media_ids.append(media_id)
        job.append_log(f"已保存产物: {saved} ({len(body) // 1024} KB)")
        return JSONResponse({"ok": True, "saved_path": saved, "size_bytes": len(body)})

    async def _ws_endpoint(self, ws: WebSocket) -> None:
        if not self._origin_ok(ws.headers.get("origin")):
            await ws.close(code=1008, reason="Forbidden origin")
            return
        token = ws.query_params.get("token") or ws.headers.get("x-bridge-token")
        if not self._token_ok(token):
            await ws.close(code=1008, reason="Unauthorized")
            return

        await ws.accept()
        old_ws = self._ws
        self._ws = ws
        self._connected_at = time.time()
        self._last_seen_at = self._connected_at
        if old_ws is not None and old_ws is not ws:
            try:
                await old_ws.close(code=1000, reason="Replaced by newer extension connection")
            except Exception:
                pass
        logger.info("Chrome extension connected to loopback bridge")

        try:
            while True:
                raw = await ws.receive_text()
                self._last_seen_at = time.time()
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if isinstance(msg, dict):
                    await self._handle_ws_message(ws, msg)
        except WebSocketDisconnect:
            pass
        except Exception as exc:
            logger.debug("Extension WS loop ended: %s", exc)
        finally:
            if self._ws is ws:
                self._ws = None
                self._flow_tab = {}
                for req_id, fut in list(self._pending_rpc.items()):
                    if not fut.done():
                        fut.set_result({"ok": False, "error": "Chrome extension disconnected"})
                    self._pending_rpc.pop(req_id, None)
                logger.info("Chrome extension disconnected")

    async def _handle_ws_message(self, ws: WebSocket, msg: dict[str, Any]) -> None:
        mtype = str(msg.get("type") or "")
        if mtype == "hello":
            self._client_info = {
                "extension_version": msg.get("extension_version") or "0.1.0",
                "user_agent": msg.get("user_agent") or "",
                "platform": msg.get("platform") or "",
            }
            if isinstance(msg.get("flow_tab"), dict):
                self._flow_tab = msg["flow_tab"]
            await ws.send_text(json.dumps({"type": "welcome", "version": "0.2.0"}))
            return

        if mtype in {"ping", "pong"}:
            if isinstance(msg.get("flow_tab"), dict):
                self._flow_tab = msg["flow_tab"]
            if mtype == "ping":
                await ws.send_text(json.dumps({"type": "pong", "ts": time.time()}))
            return

        if mtype == "tab_state":
            if isinstance(msg.get("flow_tab"), dict):
                self._flow_tab = msg["flow_tab"]
            return

        if mtype == "rpc_result":
            req_id = str(msg.get("req_id") or "")
            fut = self._pending_rpc.pop(req_id, None)
            if fut and not fut.done():
                fut.set_result(msg.get("result") if isinstance(msg.get("result"), dict) else {"ok": True, "data": msg.get("result")})
            return

        if mtype == "job_log":
            job = self._jobs.get(str(msg.get("job_id") or ""))
            if job:
                if msg.get("stage"):
                    job.stage = str(msg["stage"])
                if msg.get("quoted_credits") is not None:
                    try:
                        job.quoted_credits = int(msg["quoted_credits"])
                    except (TypeError, ValueError):
                        pass
                if msg.get("message"):
                    job.append_log(str(msg["message"]))
            return

        if mtype == "job_complete":
            job = self._jobs.get(str(msg.get("job_id") or ""))
            if not job:
                return
            if job.status != "cancelled":
                ok = bool(msg.get("ok"))
                job.status = "succeeded" if ok else "failed"
                job.stage = "done" if ok else "failed"
                if msg.get("error"):
                    job.error = str(msg["error"])
                if msg.get("quoted_credits") is not None:
                    try:
                        job.quoted_credits = int(msg["quoted_credits"])
                    except (TypeError, ValueError):
                        pass
                for mid in msg.get("media_ids") or []:
                    s = str(mid).strip()
                    if s and s not in job.media_ids:
                        job.media_ids.append(s)
                if msg.get("message"):
                    job.append_log(str(msg["message"]))
            job.finished_at = time.time()
            job._done_event.set()
            if self._on_job_finished is not None:
                try:
                    self._on_job_finished(job.to_dict())
                except Exception:
                    pass

    @property
    def is_connected(self) -> bool:
        return self._ws is not None

    def status_snapshot(self) -> dict[str, Any]:
        port = self._bound_port or self._get_port()
        return {
            "listening": self._listening,
            "listen_error": self._listen_error or None,
            "host": "127.0.0.1",
            "port": port,
            "ws_url": f"ws://127.0.0.1:{port}/ws",
            "http_url": f"http://127.0.0.1:{port}",
            "token": self._get_token(),
            "connected": self.is_connected,
            "client": dict(self._client_info) if self.is_connected else None,
            "flow_tab": dict(self._flow_tab) if self.is_connected else None,
            "connected_at": (
                datetime.fromtimestamp(self._connected_at, tz=timezone.utc).isoformat()
                if self.is_connected and self._connected_at
                else None
            ),
            "last_seen_at": (
                datetime.fromtimestamp(self._last_seen_at, tz=timezone.utc).isoformat()
                if self.is_connected and self._last_seen_at
                else None
            ),
        }

    async def start(self) -> None:
        if self._serve_task is not None and not self._serve_task.done():
            return
        port = int(self._get_port() or 19420)
        self._bound_port = port
        self._listen_error = ""
        config = uvicorn.Config(
            app=self.app,
            host="127.0.0.1",
            port=port,
            log_level="warning",
            access_log=False,
        )
        server = uvicorn.Server(config)
        # Never install signal handlers on top of MCP stdio server
        server.install_signal_handlers = lambda: None  # type: ignore[method-assign]
        self._server = server

        async def _runner() -> None:
            try:
                await server.serve()
            except BaseException as exc:
                self._listening = False
                self._listen_error = str(exc)
                logger.warning("Extension bridge exited: %s", exc)

        self._serve_task = asyncio.create_task(_runner())
        # Wait briefly until uvicorn binds or fails
        for _ in range(40):
            if server.started:
                self._listening = True
                return
            if self._serve_task.done():
                self._listening = False
                if not self._listen_error:
                    self._listen_error = f"Port 127.0.0.1:{port} unavailable"
                return
            await asyncio.sleep(0.05)

    async def stop(self) -> None:
        if self._ws is not None:
            try:
                await self._ws.close(code=1001, reason="Server shutting down")
            except Exception:
                pass
            self._ws = None
        if self._server is not None:
            self._server.should_exit = True
        if self._serve_task is not None:
            try:
                await asyncio.wait_for(self._serve_task, timeout=3.0)
            except Exception:
                self._serve_task.cancel()
        self._listening = False

    async def call_extension(
        self,
        action: str,
        payload: Optional[dict[str, Any]] = None,
        timeout: float = 25.0,
    ) -> dict[str, Any]:
        ws = self._ws
        if ws is None:
            return {
                "ok": False,
                "error": "Chrome 扩展尚未连接。请确认 Chrome 已加载 extension 文件夹并填入了 Bridge Token。",
            }
        req_id = uuid.uuid4().hex[:10]
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pending_rpc[req_id] = fut
        try:
            await ws.send_text(
                json.dumps(
                    {
                        "type": "rpc",
                        "req_id": req_id,
                        "action": action,
                        "payload": payload or {},
                    }
                )
            )
            return await asyncio.wait_for(fut, timeout=timeout)
        except asyncio.TimeoutError:
            self._pending_rpc.pop(req_id, None)
            return {"ok": False, "error": f"Extension RPC '{action}' timed out after {timeout:.0f}s"}
        except Exception as exc:
            self._pending_rpc.pop(req_id, None)
            return {"ok": False, "error": str(exc)}

    async def start_generation_job(
        self,
        *,
        kind: str,
        prompt: str,
        model: str = "",
        aspect: str = "9:16",
        duration: Optional[int] = None,
        resolution: str = "",
        count: int = 1,
        initial_frame: str = "",
        end_frame: str = "",
        refs: Optional[list[str]] = None,
        project: str = "",
        out_file: str = "",
        out_dir: str = "",
        max_credits: Optional[int] = None,
    ) -> ExtensionJob:
        if self._ws is None:
            raise RuntimeError("Chrome 扩展未连接，请先在 Chrome 工具栏点击 Google Flow Studio 扩展确认连接。")
        if kind not in {"image", "video"}:
            raise ValueError(
                f"Chrome 扩展后台模式当前支持 'image' (T2I/I2I) 和 'video' (T2V/I2V/R2V)，不支持 {kind!r}（可切回 gflow_cli 引擎）。"
            )
        if not prompt.strip():
            raise ValueError("Prompt 不能为空。")

        # Register local input files so the extension can fetch them safely over 127.0.0.1
        input_files: list[str] = []
        input_descriptors: list[dict[str, Any]] = []

        def register_file(role: str, raw_path: str) -> None:
            p = Path(os.path.expanduser(raw_path.strip())).resolve()
            if not p.is_file():
                raise ValueError(f"输入文件不存在: {raw_path}")
            idx = len(input_files)
            input_files.append(str(p))
            mime, _ = mimetypes.guess_type(str(p))
            input_descriptors.append(
                {
                    "role": role,
                    "index": idx,
                    "filename": p.name,
                    "mime": mime or "image/png",
                }
            )

        if initial_frame.strip():
            register_file("initial_frame", initial_frame)
        if end_frame.strip():
            if not initial_frame.strip():
                raise ValueError("end_frame 必须配合 initial_frame 使用。")
            register_file("end_frame", end_frame)
        for ref in refs or []:
            if str(ref).strip():
                if kind == "video" and initial_frame.strip():
                    raise ValueError("视频生成不能同时指定首帧 (initial_frame) 和参考图 (refs)。")
                register_file("ref", str(ref))

        job_id = f"ext-{uuid.uuid4().hex[:8]}"
        job = ExtensionJob(
            id=job_id,
            kind=kind,
            summary=f"{kind} (Chrome后台): {prompt.strip()[:80]}",
            out_file=out_file.strip(),
            out_dir=out_dir.strip(),
            input_files=input_files,
        )
        job.append_log("已派发到 Chrome 后台标签页（不抢焦点）")
        self._jobs[job_id] = job

        payload = {
            "job_id": job_id,
            "kind": kind,
            "prompt": prompt.strip(),
            "model": model.strip(),
            "aspect": aspect.strip() or "9:16",
            "duration": int(duration) if duration is not None else None,
            "resolution": resolution.strip(),
            "count": max(1, min(int(count or 1), 4)),
            "project": project.strip(),
            "max_credits": int(max_credits) if (max_credits is not None and max_credits > 0) else None,
            "inputs": input_descriptors,
            "bridge_http_url": f"http://127.0.0.1:{self._bound_port or self._get_port()}",
        }
        await self._ws.send_text(json.dumps({"type": "run_task", "payload": payload}))
        return job

    async def wait_for_job(self, job_id: str, timeout: float = 300.0) -> Optional[dict[str, Any]]:
        job = self._jobs.get(job_id)
        if not job:
            return None
        if job.status == "running":
            try:
                await asyncio.wait_for(job._done_event.wait(), timeout=timeout)
            except asyncio.TimeoutError:
                pass
        return job.to_dict()

    async def cancel_job(self, job_id: str) -> dict[str, Any]:
        job = self._jobs.get(job_id)
        if not job:
            return {"ok": False, "error": f"Extension job not found: {job_id}"}
        if job.status != "running":
            return {"ok": True, "job": job.to_dict(), "message": f"Job already {job.status}"}
        job.status = "cancelled"
        job.stage = "cancelled"
        job.error = "Cancelled by user"
        job.finished_at = time.time()
        job.append_log("用户中止任务")
        job._done_event.set()
        if self._ws is not None:
            try:
                await self._ws.send_text(json.dumps({"type": "cancel_task", "job_id": job_id}))
            except Exception:
                pass
        if self._on_job_finished is not None:
            try:
                self._on_job_finished(job.to_dict())
            except Exception:
                pass
        return {"ok": True, "job": job.to_dict()}

    def get_job(self, job_id: str) -> Optional[dict[str, Any]]:
        job = self._jobs.get(job_id)
        return job.to_dict() if job else None

    def list_jobs(self) -> list[dict[str, Any]]:
        return [
            j.to_dict()
            for j in sorted(self._jobs.values(), key=lambda item: item.started_at, reverse=True)
        ]

    def known_output_paths(self) -> set[str]:
        out: set[str] = set()
        for j in self._jobs.values():
            for p in j.output_paths:
                try:
                    out.add(str(Path(p).resolve()))
                except OSError:
                    pass
        return out
