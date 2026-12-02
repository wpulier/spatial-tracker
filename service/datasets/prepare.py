"""Frames-only prep for study footage: what replay and the review workstation need, and nothing else.

Runs Forge's first stage only:
- probe.json
- 1:1 frames/ + thumbs/ + frame_times.json
- a seekable playback.mp4 of the original
- overlay_playback.mp4 when there is an overlay

It never drafts timeline.json (Forge's model-oracle labels) and never auto-scores the live trace
against those drafts, so on a study clip nothing model-made can pose as labels. It does not change
the clip's stage.
"""
from __future__ import annotations

import json
from typing import Any

from .forge import _extract_frames_and_playback, probe_video
from .vault import DatasetVault, utc_now_iso


def prepare_frames(vault: DatasetVault, dataset_id: str) -> dict[str, Any]:
    found = vault.find_dataset(dataset_id)
    if not found:
        return {"ok": False, "error": f"Dataset '{dataset_id}' not found"}
    stage, d = found
    media = vault._detect_media_files(d)
    if not media["rawFile"]:
        return {"ok": False, "error": f"No original video in {d}"}
    raw = d / media["rawFile"]
    try:
        probe = probe_video(raw)
        (d / "probe.json").write_text(json.dumps(probe, indent=2), encoding="utf-8")
        frame_times, total = _extract_frames_and_playback(raw, d, probe, is_overlay=False)
        (d / "frame_times.json").write_text(json.dumps(frame_times, indent=2), encoding="utf-8")
        if media["overlayRawFile"]:
            try:
                _extract_frames_and_playback(d / media["overlayRawFile"], d, probe, is_overlay=True)
            except Exception:
                pass  # the overlay is use data; replay and labelling don't depend on it
    except Exception as exc:
        return {"ok": False, "error": f"Frame extraction failed: {exc}"}

    manifest_path = d / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {"id": d.name}
    manifest.setdefault("totalFrames", total)
    if probe.get("durationSec"):
        manifest.setdefault("durationSec", probe["durationSec"])
    if probe.get("nominalFpsFloat"):
        manifest.setdefault("fps", probe["nominalFpsFloat"])
    manifest["framesPreparedAt"] = utc_now_iso()
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    vault._changed(d, stage, "frames_prepared", frames=total, durationSec=probe.get("durationSec"))
    return {"ok": True, "datasetId": dataset_id, "frames": total, "durationSec": probe.get("durationSec")}
