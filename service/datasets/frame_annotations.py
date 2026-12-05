"""Additive keyframe sampling & SHA-256-locked bounding-box/polygon annotations for Vault clips.

Lives cleanly beside `events.json` inside `<clip_dir>/`:
  - `keyframes/kf_0000.jpg`, ...
  - `keyframes/keyframes.json`
  - `boxes.json`
  - `audit/boxes_lock.json` (identical SHA-256 tamper protection as `audit/labels_lock.json`)

Strictly lightweight (stdlib + numpy + cv2 ONLY — zero torch/onnx/ultralytics imports).
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import time
from typing import Any
import uuid

import cv2
import numpy as np

from .vault import utc_now_iso


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}.{time.time_ns()}")
    tmp.write_text(json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, float(v)))


def _normalize_box_entry(raw: dict[str, Any], idx: int) -> dict[str, Any] | None:
    label = str(raw.get("label") or "").strip()[:64]
    if not label:
        return None
    bb = raw.get("bboxNorm") or raw.get("bbox")
    poly_raw = raw.get("polygonNorm") or raw.get("polygon")
    poly: list[list[float]] | None = None
    if isinstance(poly_raw, list) and len(poly_raw) >= 3:
        pts: list[list[float]] = []
        for p in poly_raw:
            if isinstance(p, (list, tuple)) and len(p) >= 2:
                pts.append([round(_clamp01(float(p[0])), 4), round(_clamp01(float(p[1])), 4)])
            elif isinstance(p, dict) and "x" in p and "y" in p:
                pts.append([round(_clamp01(float(p["x"])), 4), round(_clamp01(float(p["y"])), 4)])
        if len(pts) >= 3:
            poly = pts

    if isinstance(bb, dict):
        x = _clamp01(float(bb.get("x", 0.0)))
        y = _clamp01(float(bb.get("y", 0.0)))
        w = max(0.005, min(1.0 - x, float(bb.get("w", 0.1))))
        h = max(0.005, min(1.0 - y, float(bb.get("h", 0.1))))
        norm_bb = {"x": round(x, 4), "y": round(y, 4), "w": round(w, 4), "h": round(h, 4)}
    elif poly is not None:
        xs = [p[0] for p in poly]
        ys = [p[1] for p in poly]
        x1, y1, x2, y2 = min(xs), min(ys), max(xs), max(ys)
        norm_bb = {
            "x": round(x1, 4),
            "y": round(y1, 4),
            "w": round(max(0.005, x2 - x1), 4),
            "h": round(max(0.005, y2 - y1), 4),
        }
    else:
        return None

    out: dict[str, Any] = {
        "id": str(raw.get("id") or f"b-{idx}-{uuid.uuid4().hex[:6]}"),
        "label": label,
        "bboxNorm": norm_bb,
        "confirmed": bool(raw.get("confirmed", False)),
        "source": str(raw.get("source") or "human"),
    }
    if poly is not None:
        out["polygonNorm"] = poly
    if isinstance(raw.get("score"), (int, float)):
        out["score"] = round(float(raw["score"]), 4)
    return out


def resolve_clip_video_path(clip_dir: Path) -> Path | None:
    for cand in ("playback.mp4", "raw.mp4", "raw.webm", "raw.mov"):
        p = clip_dir / cand
        if p.is_file():
            return p
    return None


def extract_diverse_keyframes(
    clip_dir: Path,
    *,
    max_frames: int = 36,
    min_delta: float = 0.035,
    video_path: Path | None = None,
) -> dict[str, Any]:
    """Samples motion-diverse keyframes from a clip's video into `<clip_dir>/keyframes/`.

    Always includes the first valid frame, then selects subsequent frames whose downsampled
    grayscale L1 + histogram delta exceeds `min_delta` (or evenly spaced fallback if static).
    """
    vpath = video_path or resolve_clip_video_path(clip_dir)
    if vpath is None or not vpath.is_file():
        raise FileNotFoundError(f"No video file found in clip directory {clip_dir}")

    cap = cv2.VideoCapture(str(vpath))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video file {vpath}")

    kf_dir = clip_dir / "keyframes"
    kf_dir.mkdir(parents=True, exist_ok=True)
    max_k = max(2, min(120, int(max_frames)))
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    if not np.isfinite(fps) or fps <= 0.1 or fps > 240.0:
        fps = 30.0
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    # Stride through long videos so sampling stays sub-second
    read_stride = max(1, total_frames // max(max_k * 6, 120)) if total_frames > 0 else 2

    candidates: list[tuple[int, float, float, np.ndarray]] = []
    prev_small: np.ndarray | None = None
    prev_hist: np.ndarray | None = None
    idx = 0
    width = 0
    height = 0

    all_sampled: list[tuple[int, float, float, np.ndarray]] = []
    try:
        while True:
            ok, frame = cap.read()
            if not ok or frame is None:
                break
            if idx % read_stride != 0:
                idx += 1
                continue
            height, width = frame.shape[:2]
            gray = cv2.cvtColor(cv2.resize(frame, (96, 54), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
            hist = cv2.calcHist([gray], [0], None, [32], [0, 256]).flatten()
            hist = hist / max(1.0, float(hist.sum()))
            if prev_small is None or prev_hist is None:
                score = 1.0
            else:
                l1 = float(np.mean(np.abs(gray.astype(np.float32) - prev_small.astype(np.float32)))) / 255.0
                h_diff = 0.5 * float(np.sum(np.abs(hist - prev_hist)))
                score = 0.7 * l1 + 0.3 * h_diff
            entry = (idx, round(idx / fps, 3), round(score, 4), frame.copy())
            if len(all_sampled) < max_k * 4:
                all_sampled.append(entry)
            if prev_small is None or score >= min_delta:
                candidates.append(entry)
                prev_small = gray
                prev_hist = hist
            idx += 1
    finally:
        cap.release()

    if not candidates:
        raise RuntimeError(f"Decoded zero frames from {vpath}")

    # Static-scene fallback: if very few frames exceeded `min_delta`, sample evenly across the clip
    if len(candidates) < min(4, max_k) and len(all_sampled) > len(candidates):
        candidates = all_sampled

    # Uniformly thin candidates if more than `max_k` passed the motion threshold
    if len(candidates) > max_k:
        pick_indices = np.linspace(0, len(candidates) - 1, max_k).round().astype(int).tolist()
        seen: set[int] = set()
        selected = []
        for pi in pick_indices:
            if pi not in seen:
                seen.add(pi)
                selected.append(candidates[pi])
    else:
        selected = candidates

    # Clean stale kf_*.jpg before writing fresh set
    for old in kf_dir.glob("kf_*.jpg"):
        try:
            old.unlink()
        except OSError:
            pass

    frame_meta: list[dict[str, Any]] = []
    for out_i, (f_idx, t_sec, m_score, bgr) in enumerate(selected):
        fname = f"kf_{out_i:04d}.jpg"
        cv2.imwrite(str(kf_dir / fname), bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
        fh, fw = bgr.shape[:2]
        frame_meta.append(
            {
                "index": out_i,
                "file": fname,
                "frameIdx": int(f_idx),
                "timeSec": float(t_sec),
                "width": int(fw),
                "height": int(fh),
                "motionScore": float(m_score),
            }
        )

    manifest = {
        "schemaVersion": 1,
        "videoFile": vpath.name,
        "fps": round(fps, 3),
        "width": int(width),
        "height": int(height),
        "extractedAt": utc_now_iso(),
        "frames": frame_meta,
    }
    _atomic_write_json(kf_dir / "keyframes.json", manifest)
    return manifest


def load_keyframes_manifest(clip_dir: Path) -> dict[str, Any] | None:
    p = clip_dir / "keyframes" / "keyframes.json"
    if not p.is_file():
        return None
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
        return doc if isinstance(doc, dict) else None
    except Exception:
        return None


def verify_boxes_lock(clip_dir: Path) -> dict[str, Any]:
    boxes_path = clip_dir / "boxes.json"
    lock_path = clip_dir / "audit" / "boxes_lock.json"
    if not boxes_path.is_file():
        return {
            "hasBoxes": False,
            "locked": False,
            "tampered": False,
            "boxesSha256": None,
            "lockSha256": None,
            "confirmedBy": None,
            "frameCount": 0,
            "confirmedFrameCount": 0,
            "boxCount": 0,
            "classes": [],
        }

    actual_sha = sha256_file(boxes_path)
    doc = {}
    try:
        parsed = json.loads(boxes_path.read_text(encoding="utf-8"))
        if isinstance(parsed, dict):
            doc = parsed
    except Exception:
        doc = {}

    frames = [f for f in (doc.get("frames") or []) if isinstance(f, dict)]
    confirmed_frames = sum(1 for f in frames if f.get("confirmed"))
    box_count = sum(len(f.get("boxes") or []) for f in frames)
    classes_set: set[str] = set(str(c) for c in (doc.get("classes") or []) if str(c).strip())
    for f in frames:
        for b in f.get("boxes") or []:
            if isinstance(b, dict) and str(b.get("label") or "").strip():
                classes_set.add(str(b["label"]).strip())

    lock_doc = None
    if lock_path.is_file():
        try:
            raw_lock = json.loads(lock_path.read_text(encoding="utf-8"))
            if isinstance(raw_lock, dict):
                lock_doc = raw_lock
        except Exception:
            lock_doc = None

    lock_sha = str(lock_doc.get("boxesSha256") or "") if lock_doc else None
    tampered = bool(lock_doc is not None and lock_sha != actual_sha)
    locked = bool(lock_doc is not None and lock_sha == actual_sha and confirmed_frames > 0)

    return {
        "hasBoxes": True,
        "locked": locked,
        "tampered": tampered,
        "boxesSha256": actual_sha,
        "lockSha256": lock_sha,
        "confirmedBy": (lock_doc.get("lockedBy") if lock_doc else None) or doc.get("confirmedBy"),
        "frameCount": len(frames),
        "confirmedFrameCount": confirmed_frames,
        "boxCount": box_count,
        "classes": sorted(classes_set),
    }


def load_boxes(clip_dir: Path) -> dict[str, Any]:
    kf = load_keyframes_manifest(clip_dir)
    boxes_path = clip_dir / "boxes.json"
    doc: dict[str, Any]
    if boxes_path.is_file():
        try:
            parsed = json.loads(boxes_path.read_text(encoding="utf-8"))
            doc = parsed if isinstance(parsed, dict) else {}
        except Exception:
            doc = {}
    else:
        doc = {
            "schemaVersion": 1,
            "classes": [],
            "draftedFrom": [],
            "confirmedBy": None,
            "frames": [
                {
                    "file": f["file"],
                    "frameIdx": f.get("frameIdx", i),
                    "timeSec": f.get("timeSec", 0.0),
                    "width": f.get("width", 0),
                    "height": f.get("height", 0),
                    "confirmed": False,
                    "boxes": [],
                }
                for i, f in enumerate((kf or {}).get("frames") or [])
            ],
        }

    status = verify_boxes_lock(clip_dir)
    return {
        "ok": True,
        "keyframes": kf,
        "boxes": doc,
        **status,
    }


def save_boxes(
    clip_dir: Path,
    boxes_doc: dict[str, Any],
    *,
    confirm: bool = False,
    confirmed_by: str | None = None,
) -> dict[str, Any]:
    """Saves `boxes.json` and writes/clears SHA-256 `audit/boxes_lock.json`."""
    if not isinstance(boxes_doc, dict) or not isinstance(boxes_doc.get("frames"), list):
        raise ValueError("boxes document must contain a 'frames' list")

    who = str(confirmed_by or boxes_doc.get("confirmedBy") or "").strip()
    if confirm:
        from datasets.clip_status import _is_person

        if not _is_person(who):
            raise ValueError("confirmedBy must be a human reviewer name (not an agent/auto identifier) to lock boxes.json")

    classes_set: set[str] = {str(c).strip() for c in (boxes_doc.get("classes") or []) if str(c).strip()}
    clean_frames: list[dict[str, Any]] = []
    for f_raw in boxes_doc["frames"]:
        if not isinstance(f_raw, dict):
            continue
        fname = str(f_raw.get("file") or "").strip()
        if not fname or "/" in fname or "\\" in fname or ".." in fname:
            continue
        clean_boxes: list[dict[str, Any]] = []
        for bi, b_raw in enumerate(f_raw.get("boxes") or []):
            if not isinstance(b_raw, dict):
                continue
            nb = _normalize_box_entry(b_raw, bi)
            if nb is not None:
                if confirm:
                    nb["confirmed"] = True
                classes_set.add(nb["label"])
                clean_boxes.append(nb)
        frame_confirmed = True if confirm else bool(f_raw.get("confirmed", False))
        clean_frames.append(
            {
                "file": fname,
                "frameIdx": int(f_raw.get("frameIdx") or 0),
                "timeSec": round(float(f_raw.get("timeSec") or 0.0), 3),
                "width": int(f_raw.get("width") or 0),
                "height": int(f_raw.get("height") or 0),
                "confirmed": frame_confirmed,
                "boxes": clean_boxes,
            }
        )

    if confirm and not clean_frames:
        raise ValueError("Cannot confirm & lock boxes.json with zero keyframes")

    drafted_from = boxes_doc.get("draftedFrom")
    if isinstance(drafted_from, str):
        drafted_list = [drafted_from] if drafted_from.strip() else []
    elif isinstance(drafted_from, list):
        drafted_list = [str(x).strip() for x in drafted_from if str(x).strip()]
    else:
        drafted_list = []

    final_doc: dict[str, Any] = {
        "schemaVersion": 1,
        "classes": sorted(classes_set),
        "draftedFrom": drafted_list,
        "confirmedBy": who if confirm else (who or None),
        "frames": clean_frames,
        "updatedAt": utc_now_iso(),
    }

    boxes_path = clip_dir / "boxes.json"
    _atomic_write_json(boxes_path, final_doc)
    boxes_sha = sha256_file(boxes_path)

    lock_path = clip_dir / "audit" / "boxes_lock.json"
    if confirm:
        box_count = sum(len(f["boxes"]) for f in clean_frames)
        _atomic_write_json(
            lock_path,
            {
                "file": "boxes.json",
                "boxesSha256": boxes_sha,
                "lockedAt": utc_now_iso(),
                "lockedBy": who,
                "frameCount": len(clean_frames),
                "boxCount": box_count,
                "draftedFrom": drafted_list,
            },
        )
    elif lock_path.is_file():
        lock_path.unlink()

    status = verify_boxes_lock(clip_dir)
    return {
        "ok": True,
        "boxes": final_doc,
        **status,
    }


def assist_keyframe_boxes(
    clip_dir: Path,
    *,
    max_frames: int = 30,
    prompts: list[str] | None = None,
    detector_fn: Any | None = None,
    drafted_from: str = "keyframes-diverse",
    unlock: bool = False,
) -> dict[str, Any]:
    """Extracts motion-diverse keyframes and optionally pre-populates draft boxes via `detector_fn`.

    Any already-confirmed keyframes in existing `boxes.json` are strictly preserved untouched,
    and an existing valid `audit/boxes_lock.json` gold lock is NEVER silently deleted unless
    `unlock=True` is explicitly passed.
    """
    lock_before = verify_boxes_lock(clip_dir)
    if lock_before.get("locked") and not unlock:
        existing_full = load_boxes(clip_dir)
        return {
            **existing_full,
            "draftedBoxCount": 0,
            "preservedLock": True,
        }

    kf = load_keyframes_manifest(clip_dir)
    if kf is None or not (kf.get("frames") or []):
        kf = extract_diverse_keyframes(clip_dir, max_frames=max_frames)

    existing = load_boxes(clip_dir).get("boxes") or {}
    existing_by_file: dict[str, dict[str, Any]] = {
        str(f.get("file")): f
        for f in (existing.get("frames") or [])
        if isinstance(f, dict) and f.get("file")
    }
    classes_set: set[str] = {str(c).strip() for c in (existing.get("classes") or []) if str(c).strip()}
    if prompts:
        for p in prompts:
            if str(p).strip():
                classes_set.add(str(p).strip())

    out_frames: list[dict[str, Any]] = []
    drafted_count = 0
    for f in kf.get("frames") or []:
        fname = str(f.get("file") or "")
        prev = existing_by_file.get(fname)
        if prev and prev.get("confirmed"):
            out_frames.append(prev)
            continue

        draft_boxes: list[dict[str, Any]] = []
        if detector_fn is not None:
            img_path = clip_dir / "keyframes" / fname
            if img_path.is_file():
                bgr = cv2.imread(str(img_path), cv2.IMREAD_COLOR)
                if bgr is not None:
                    try:
                        raw_dets = detector_fn(bgr, prompts) or []
                        for di, det in enumerate(raw_dets):
                            if not isinstance(det, dict):
                                continue
                            nb = _normalize_box_entry(
                                {
                                    "id": f"draft-{di}-{uuid.uuid4().hex[:5]}",
                                    "label": det.get("label"),
                                    "bboxNorm": det.get("bbox") or det.get("bboxNorm"),
                                    "polygonNorm": det.get("polygonNorm"),
                                    "score": det.get("score"),
                                    "confirmed": False,
                                    "source": drafted_from,
                                },
                                di,
                            )
                            if nb is not None:
                                draft_boxes.append(nb)
                                classes_set.add(nb["label"])
                                drafted_count += 1
                    except Exception:
                        pass

        out_frames.append(
            {
                "file": fname,
                "frameIdx": int(f.get("frameIdx") or 0),
                "timeSec": float(f.get("timeSec") or 0.0),
                "width": int(f.get("width") or 0),
                "height": int(f.get("height") or 0),
                "confirmed": False,
                "boxes": draft_boxes if draft_boxes else list((prev or {}).get("boxes") or []),
            }
        )

    saved = save_boxes(
        clip_dir,
        {
            "classes": sorted(classes_set),
            "draftedFrom": [drafted_from],
            "frames": out_frames,
        },
        confirm=False,
    )
    return {
        **saved,
        "keyframes": kf,
        "draftedBoxCount": drafted_count,
    }
