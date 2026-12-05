"""Unit tests for gflow_bridge command builders, JSONL parser, preview sandbox, and JobManager."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from gflow_bridge import (
    JobManager,
    build_generation_args,
    load_safe_image_preview,
    normalize_image_model,
    normalize_video_model,
    parse_json_or_jsonl,
)


def test_parse_json_and_jsonl():
    assert parse_json_or_jsonl('{"ok": true, "n": 2}') == {"ok": True, "n": 2}
    jsonl = (
        '{"media_id": "aaa-111", "aspect": "9:16"}\n'
        'Some non-json notice line\n'
        '{"media_id": "bbb-222", "aspect": "16:9"}\n'
    )
    parsed = parse_json_or_jsonl(jsonl)
    assert isinstance(parsed, list)
    assert len(parsed) == 2
    assert parsed[0]["media_id"] == "aaa-111"
    assert parsed[1]["media_id"] == "bbb-222"


def test_model_normalization():
    assert normalize_image_model("NARWHAL") == "nano2.1"
    assert normalize_image_model("GEM_PIX_2") == "nano-pro"
    assert normalize_video_model("omni_1_2_flash") == "omni-1.2-flash"
    assert normalize_video_model("veo_3_1_quality") == "veo-quality"


def test_build_image_gen_args_and_ref_cap():
    args, target = build_generation_args(
        kind="image",
        prompt="cinematic neon street",
        model="NARWHAL",
        aspect="16:9",
        refs=["/tmp/a.png", "/tmp/b.png"],
        out_file="/tmp/out.png",
    )
    assert args[:4] == ["image", "gen", "cinematic neon street", "--json"]
    assert "--model" in args and "nano2.1" in args
    assert args.count("--ref") == 2
    assert target == "/tmp/out.png"

    with pytest.raises(ValueError, match="at most 3"):
        build_generation_args(
            kind="image",
            prompt="test",
            model="nano2-lite",
            refs=["1.png", "2.png", "3.png", "4.png"],
        )


def test_build_video_gen_guardrails():
    # Reject combining initial_frame + refs
    with pytest.raises(ValueError, match="Cannot combine"):
        build_generation_args(
            kind="video",
            prompt="walk",
            initial_frame="/tmp/a.png",
            refs=["/tmp/b.png"],
        )

    # Reject end_frame without initial_frame
    with pytest.raises(ValueError, match="requires initial_frame"):
        build_generation_args(kind="video", prompt="walk", end_frame="/tmp/b.png")

    # Reject R2V on veo-quality
    with pytest.raises(ValueError, match="does not support reference-to-video"):
        build_generation_args(
            kind="video",
            prompt="walk",
            model="veo_3_1_quality",
            refs=["/tmp/ref.png"],
        )

    # Reject invalid duration on veo-lite
    with pytest.raises(ValueError, match="supports durations"):
        build_generation_args(kind="video", prompt="walk", model="veo-lite", duration=12)

    # Valid I2V with credit cap
    args, _ = build_generation_args(
        kind="video",
        prompt="slow pan",
        model="omni_1_2_flash",
        aspect="9:16",
        duration=8,
        resolution="720p",
        initial_frame="/tmp/start.png",
        end_frame="/tmp/end.png",
        max_credits=50,
    )
    assert "--max-credits" in args and "50" in args
    assert "--initial-frame" in args and "--end-frame" in args
    assert "--duration" in args and "8" in args


def test_build_video_edit_and_upscale():
    args, _ = build_generation_args(
        kind="video_edit",
        source="/tmp/in.mp4",
        prompt="make it rainy",
        model="omni-1.2",
        refs=["/tmp/style.png"],
        max_credits=40,
    )
    assert args[:4] == ["video", "edit", "/tmp/in.mp4", "make it rainy"]
    assert "--max-credits" in args

    up_args, _ = build_generation_args(
        kind="video_upscale",
        media_id="12dbbc0f-462f-4add-a5d7-1186c02627c2",
        scale="1080p",
        out_dir="/tmp/upscaled",
    )
    assert up_args[:5] == [
        "video",
        "upscale",
        "12dbbc0f-462f-4add-a5d7-1186c02627c2",
        "--scale",
        "1080p",
    ]


def test_safe_image_preview_allowlist(tmp_path: Path):
    allowed_dir = tmp_path / "allowed"
    allowed_dir.mkdir()
    outside = tmp_path / "secret.png"
    outside.write_bytes(b"\x89PNG\r\n\x1a\nfake")

    inside = allowed_dir / "ok.png"
    inside.write_bytes(b"\x89PNG\r\n\x1a\nfake")

    # Outside path rejected
    bad = load_safe_image_preview(str(outside), set(), [allowed_dir])
    assert not bad["ok"]
    assert "allowlist" in bad["error"]

    # Inside allowed dir succeeds
    good = load_safe_image_preview(str(inside), set(), [allowed_dir])
    assert good["ok"]
    assert good["data_uri"].startswith("data:image/png;base64,")

    # Exact allowlist also works
    exact = load_safe_image_preview(str(outside), {str(outside.resolve())}, [])
    assert exact["ok"]


@pytest.mark.asyncio
async def test_job_manager_runs_and_extracts_output(tmp_path: Path):
    saved: list[dict] = []
    mgr = JobManager(on_finished=lambda d: saved.append(d))
    out_file = tmp_path / "demo.mp4"
    out_file.write_bytes(b"mp4")

    script = (
        f'import json; print(json.dumps({{"media_id": "12345678-1234-1234-1234-1234567890ab", '
        f'"local_path": {str(out_file)!r}}}))'
    )
    job = await mgr.start_job(
        gflow_bin=sys.executable,
        kind="video",
        summary="test video",
        args=["-c", script],
        out_target=str(out_file),
    )
    final = await mgr.wait_for_job(job.id, timeout=10.0)
    assert final is not None
    assert final["status"] == "succeeded"
    assert final["media_ids"] == ["12345678-1234-1234-1234-1234567890ab"]
    assert str(out_file) in final["output_paths"]
    assert len(saved) == 1
