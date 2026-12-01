#!/usr/bin/env python3
"""Headless 12-Domain Perception Benchmark Harness for service.

Runs deterministic synthetic multi-domain frames through every ready backend engine
(Apple Vision ANE, OpenCV Canny/Hough, ELSED/LSD + GeoCalib, Farneback+LK Flow,
AprilTag 36h11 / ArUco 4x4 6DoF, Dark-Room CLAHE+Gamma, Video Depth Anything ONNX,
RVM Hair Alpha, RTMW3D 133-pt) and outputs a ranked JSON + Markdown scorecard!

Usage:
  .venv-tracker/bin/python3 service/scripts/benchmark_suite.py
  .venv-tracker/bin/python3 service/scripts/benchmark_suite.py --runs 8 --json
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import time
from typing import Any

SERVICE_DIR = Path(__file__).resolve().parent.parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from router.engine_router import PerceptionRouter


def _make_synthetic_frames() -> tuple[bytes, bytes, bytes]:
    import cv2
    import numpy as np

    # 1. Room geometry + AprilTag/ArUco + printed text frame (640x360)
    f1 = np.full((360, 640, 3), 26, dtype=np.uint8)
    cv2.rectangle(f1, (64, 36), (576, 324), (225, 225, 225), 3)
    cv2.line(f1, (64, 36), (200, 140), (190, 190, 190), 2)
    cv2.line(f1, (576, 36), (440, 140), (190, 190, 190), 2)
    cv2.putText(f1, "SPATIAL LAB 3D", (90, 86), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (240, 240, 240), 2)
    if hasattr(cv2, "aruco"):
        d = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
        tag = cv2.aruco.generateImageMarker(d, 7, 104)
        f1[128:232, 268:372] = cv2.cvtColor(tag, cv2.COLOR_GRAY2BGR)

    # 2. Shifted motion frame for Optical Flow + LK tracking
    f2 = np.roll(f1, shift=12, axis=1)

    # 3. Very dark room frame (mean luma ~18) for Dark-Room CLAHE+Gamma lift test
    f_dark = np.clip((f1.astype(np.float32) * 0.14), 0, 255).astype(np.uint8)

    ok1, b1 = cv2.imencode(".jpg", f1, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    ok2, b2 = cv2.imencode(".jpg", f2, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    ok3, b3 = cv2.imencode(".jpg", f_dark, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    if not (ok1 and ok2 and ok3):
        raise RuntimeError("Failed to encode synthetic benchmark frames")
    return b1.tobytes(), b2.tobytes(), b3.tobytes()


def run_benchmark(runs: int = 5) -> dict[str, Any]:
    router = PerceptionRouter()
    try:
        f1, f2, f_dark = _make_synthetic_frames()
        catalog = {e["id"]: e for e in router.engine_catalog()}
        benchmarks: list[dict[str, Any]] = []

        plan: list[tuple[str, str, list[str], str]] = [
            ("preprocess", "backend:opencv-clahe-gamma", ["preprocess"], "dark"),
            ("geometry", "backend:opencv-canny-hough", ["geometry"], "room"),
            ("geometry", "backend:elsed-lines", ["geometry"], "room"),
            ("motion", "backend:opencv-flow-lk", ["flow"], "motion"),
            ("motion", "backend:apple-vision-flow", ["flow"], "motion"),
            ("objects", "backend:apriltag-aruco", ["apriltag"], "room"),
            ("hands", "backend:apple-vision-hands", ["hands"], "room"),
            ("face", "backend:apple-vision-face", ["face"], "room"),
            ("pose", "backend:apple-vision-body2d", ["body2d"], "room"),
            ("pose", "backend:apple-vision-body3d", ["body3d"], "room"),
            ("segmentation", "backend:apple-vision-person-instances", ["person-instances"], "room"),
            ("segmentation", "backend:apple-vision-foreground-lift", ["foreground"], "room"),
            ("segmentation", "backend:rvm", ["rvm"], "room"),
            ("depth", "backend:da2-metric-indoor", ["depth"], "room"),
            ("depth", "backend:da2-coreml", ["depth"], "room"),
            ("depth", "backend:da3-coreml", ["depth"], "room"),
            ("depth", "backend:depth-anything-v2-onnx", ["depth"], "room"),
            ("depth", "backend:depth-anything-v3", ["depth"], "room"),
            ("semantics", "backend:apple-vision-ocr", ["ocr"], "room"),
        ]

        for mod, eng_id, tasks, frame_kind in plan:
            meta = catalog.get(eng_id)
            if not meta or not meta.get("available"):
                benchmarks.append(
                    {
                        "modality": mod,
                        "engineId": eng_id,
                        "label": meta["shortLabel"] if meta else eng_id,
                        "status": "skipped",
                        "tier": meta.get("tier") if meta else "unknown",
                        "reason": meta.get("statusDetail") if meta else "unavailable",
                    }
                )
                continue

            router.routing[mod]["primaryEngineId"] = eng_id
            router.routing[mod]["enabled"] = True

            # Warmup (2 frames for inter-frame motion/flow engines so ANE/LK initializes cleanly)
            warm_img = f_dark if frame_kind == "dark" else f1
            router.infer_jpeg(warm_img, tasks=tasks, mirror_x=False, dark_room_boost=(frame_kind == "dark"))
            if frame_kind == "motion":
                router.infer_jpeg(f2, tasks=tasks, mirror_x=False, dark_room_boost=False)

            times_ms: list[float] = []
            detail = ""
            for i in range(max(1, runs)):
                img = f_dark if frame_kind == "dark" else (f2 if frame_kind == "motion" and i % 2 == 1 else f1)
                t0 = time.perf_counter()
                out = router.infer_jpeg(img, tasks=tasks, mirror_x=False, dark_room_boost=(frame_kind == "dark"))
                times_ms.append((time.perf_counter() - t0) * 1000.0)
                if i == runs - 1:
                    if mod == "geometry":
                        detail = f"{len(out.get('lines') or [])} lines"
                    elif mod == "motion":
                        detail = f"{len(out.get('trackedPoints') or [])} pts, flow={((out.get('motionFlow') or {}).get('magnitude', 0)):.3f}"
                    elif mod == "objects":
                        detail = f"{len(out.get('objects') or [])} objects/tags"
                    elif mod == "depth" and out.get("depth"):
                        detail = f"{out['depth']['width']}x{out['depth']['height']} ({out['depth']['mode']})"
                    elif mod == "preprocess" and out.get("preprocess"):
                        detail = f"luma={out['preprocess']['meanLuma']} boost={out['preprocess']['boostApplied']}"
                    elif mod == "semantics" and out.get("semantics"):
                        detail = f"{len(out['semantics'].get('ocrBlocks') or [])} OCR blocks"
                    else:
                        detail = "ok"

            times_ms.sort()
            avg_ms = sum(times_ms) / len(times_ms)
            p95_ms = times_ms[min(len(times_ms) - 1, int(len(times_ms) * 0.95))]
            benchmarks.append(
                {
                    "modality": mod,
                    "engineId": eng_id,
                    "label": meta["shortLabel"],
                    "status": "ok",
                    "avgLatencyMs": round(avg_ms, 2),
                    "p95LatencyMs": round(p95_ms, 2),
                    "fps": round(1000.0 / max(0.5, avg_ms), 1),
                    "detail": detail,
                }
            )

        return {
            "ok": True,
            "capabilities": router.capabilities(),
            "runsPerEngine": runs,
            "benchmarks": benchmarks,
        }
    finally:
        router.stop()


def format_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# Spatial Tracker 12-Domain Backend Benchmark Scorecard",
        "",
        f"Capabilities: `{', '.join(report.get('capabilities') or [])}`",
        "",
        "| Domain | Engine | Status | Avg ms | P95 ms | Est FPS | Detail |",
        "| --- | --- | --- | ---: | ---: | ---: | --- |",
    ]
    for row in report.get("benchmarks") or []:
        if row["status"] != "ok":
            lines.append(
                f"| `{row['modality']}` | {row['label']} (`{row['engineId']}`) | skipped ({row.get('tier', '')}) | — | — | — | {row.get('reason', '')} |"
            )
        else:
            lines.append(
                f"| `{row['modality']}` | {row['label']} (`{row['engineId']}`) | **OK** | {row['avgLatencyMs']:.2f} | {row['p95LatencyMs']:.2f} | {row['fps']:.1f} | {row['detail']} |"
            )
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description="Headless 12-Domain Spatial Tracker Benchmark Suite")
    parser.add_argument("--runs", type=int, default=4, help="Timed inference runs per engine")
    parser.add_argument("--json", action="store_true", help="Emit raw JSON instead of Markdown")
    args = parser.parse_args()
    report = run_benchmark(runs=args.runs)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(format_markdown(report))


if __name__ == "__main__":
    main()
