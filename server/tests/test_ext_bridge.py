"""End-to-end tests for the loopback Chrome Extension WebSocket/HTTP bridge."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from ext_bridge import ExtensionBridge


def _make_bridge(tmp_path: Path, token: str = "secret-test-token-123"):
    finished: list[dict] = []
    bridge = ExtensionBridge(
        get_token=lambda: token,
        get_port=lambda: 19420,
        on_job_finished=lambda entry: finished.append(entry),
    )
    return bridge, finished


def test_bridge_http_auth_and_origin_guards(tmp_path: Path):
    bridge, _ = _make_bridge(tmp_path)
    client = TestClient(bridge.app)

    # Missing token -> 401
    assert client.get("/api/health").status_code == 401
    # Wrong token -> 401
    assert client.get("/api/health", headers={"X-Bridge-Token": "wrong"}).status_code == 401
    # Disallowed Origin -> 403
    assert (
        client.get(
            "/api/health",
            headers={
                "X-Bridge-Token": "secret-test-token-123",
                "Origin": "https://evil.example.com",
            },
        ).status_code
        == 403
    )
    # Valid token + Chrome extension Origin -> 200
    ok = client.get(
        "/api/health",
        headers={
            "X-Bridge-Token": "secret-test-token-123",
            "Origin": "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        },
    )
    assert ok.status_code == 200
    assert ok.json()["ok"] is True


def test_bridge_ws_auth_rejection(tmp_path: Path):
    bridge, _ = _make_bridge(tmp_path)
    client = TestClient(bridge.app)

    with pytest.raises(Exception):
        with client.websocket_connect("/ws?token=wrong"):
            pass


def test_bridge_ws_full_job_input_and_artifact_roundtrip(tmp_path: Path):
    bridge, finished = _make_bridge(tmp_path)
    client = TestClient(bridge.app)

    ref_img = tmp_path / "ref_input.png"
    ref_img.write_bytes(b"\x89PNG\r\n\x1a\ninput-bytes")
    out_dir = tmp_path / "outputs"

    with client.websocket_connect("/ws?token=secret-test-token-123") as ws:
        ws.send_json(
            {
                "type": "hello",
                "extension_version": "0.2.0",
                "platform": "Win32",
                "flow_tab": {"tabId": 7, "url": "https://flow.google.com/project/demo", "active": False},
            }
        )
        welcome = ws.receive_json()
        assert welcome["type"] == "welcome"
        assert bridge.is_connected

        # Kick off an extension generation job from the server side
        loop = asyncio.new_event_loop()
        try:
            job = loop.run_until_complete(
                bridge.start_generation_job(
                    kind="video",
                    prompt="sunrise over calm ocean",
                    model="omni-1.2-flash",
                    aspect="9:16",
                    duration=8,
                    initial_frame=str(ref_img),
                    out_dir=str(out_dir),
                    max_credits=60,
                )
            )
        finally:
            loop.close()

        msg = ws.receive_json()
        assert msg["type"] == "run_task"
        payload = msg["payload"]
        assert payload["job_id"] == job.id
        assert len(payload["inputs"]) == 1
        assert payload["inputs"][0]["role"] == "initial_frame"

        # Extension fetches input image over 127.0.0.1
        inp_resp = client.get(
            f"/api/jobs/{job.id}/input/0",
            headers={"X-Bridge-Token": "secret-test-token-123"},
        )
        assert inp_resp.status_code == 200
        assert inp_resp.content == b"\x89PNG\r\n\x1a\ninput-bytes"

        # Extension streams progress log
        ws.send_json(
            {
                "type": "job_log",
                "job_id": job.id,
                "stage": "quote",
                "quoted_credits": 20,
                "message": "Flow 预估报价: 20 积分",
            }
        )

        # Extension uploads finished video artifact back to local disk
        art_resp = client.post(
            f"/api/jobs/{job.id}/artifact?filename=demo_clip.mp4&media_id=12345678-1234-1234-1234-1234567890ab",
            headers={"X-Bridge-Token": "secret-test-token-123", "Content-Type": "video/mp4"},
            content=b"FAKE_MP4_BINARY_DATA",
        )
        assert art_resp.status_code == 200
        saved_path = Path(art_resp.json()["saved_path"])
        assert saved_path.is_file()
        assert saved_path.read_bytes() == b"FAKE_MP4_BINARY_DATA"

        # Extension marks job complete
        ws.send_json(
            {
                "type": "job_complete",
                "job_id": job.id,
                "ok": True,
                "quoted_credits": 20,
                "media_ids": ["12345678-1234-1234-1234-1234567890ab"],
                "message": "完成",
            }
        )
        # Send ping to ensure server processed job_complete before reading state
        ws.send_json({"type": "ping"})
        assert ws.receive_json()["type"] == "pong"

        final_job = bridge.get_job(job.id)
        assert final_job is not None
        assert final_job["status"] == "succeeded"
        assert final_job["quoted_credits"] == 20
        assert str(saved_path) in final_job["output_paths"]
        assert len(finished) == 1
