#!/usr/bin/env python3
"""Generates and verifies the canonical cross-language Spatial Tracker manifest:

  1. `manifest/spatial-tracker-manifest.json` (read directly by Python & tooling)
  2. `src/core/generated-manifest.ts` (zero-dep typed TS constant module)

Run `python3 service/scripts/export_manifest.py` to regenerate, or
`python3 service/scripts/export_manifest.py --check` in CI to fail on any drift.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Any

SERVICE_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = SERVICE_ROOT.parent
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from router.engine_router import PerceptionRouter
from router.manifest_loader import (
    MANIFEST_LEGACY_ALIASES,
    MANIFEST_MODALITIES,
    MANIFEST_PATH,
    classify_worker_pool,
)
from scripts.fetch_models import CATALOG

TS_OUT_PATH = REPO_ROOT / "src" / "core" / "generated-manifest.ts"

# Canonical per-model dimension support matrix (previously duplicated in src/core/dimensions.ts)
CANONICAL_BACKEND_DIMENSION_SUPPORT: dict[str, dict[str, str]] = {
    "backend:apple-vision-hands": {
        "hands:cursor": "native",
        "hands:chords": "native",
        "hands:signs": "derived",
        "hands:skeleton-3d": "derived",
    },
    "backend:mediapipe-hands": {
        "hands:cursor": "native",
        "hands:chords": "native",
        "hands:signs": "derived",
        "hands:skeleton-3d": "native",
    },
    "backend:apple-vision-face": {
        "face:eye-gaze": "native",
        "face:expressions-52": "derived",
        "face:head-6dof": "native",
        "face:mesh-478": "derived",
        "face:metric-ipd": "derived",
        "face:visemes": "derived",
        "face:identity-reid": "unsupported",
        "face:bio-quality": "native",
    },
    "backend:insightface-reid": {
        "face:eye-gaze": "unsupported",
        "face:expressions-52": "derived",
        "face:head-6dof": "native",
        "face:mesh-478": "derived",
        "face:metric-ipd": "derived",
        "face:visemes": "derived",
        "face:identity-reid": "native",
        "face:bio-quality": "native",
    },
    "backend:arkit-vmc-body": {
        "pose:walk-corridor": "native",
        "pose:biomechanics": "native",
        "pose:avatar-3d": "native",
    },
    "backend:pear-smplx": {
        "pose:walk-corridor": "native",
        "pose:biomechanics": "native",
        "pose:avatar-3d": "native",
    },
    "backend:nlf-s": {
        "pose:walk-corridor": "native",
        "pose:biomechanics": "native",
        "pose:avatar-3d": "native",
    },
    "backend:sat-hmr": {
        "pose:walk-corridor": "native",
        "pose:biomechanics": "native",
        "pose:avatar-3d": "native",
    },
    "backend:apple-vision-body3d": {
        "pose:walk-corridor": "native",
        "pose:biomechanics": "native",
        "pose:avatar-3d": "native",
    },
    "backend:apple-vision-body2d": {
        "pose:walk-corridor": "native",
        "pose:biomechanics": "derived",
        "pose:avatar-3d": "unsupported",
    },
    "backend:rtmw3d": {
        "pose:walk-corridor": "native",
        "pose:biomechanics": "native",
        "pose:avatar-3d": "derived",
    },
    "backend:rtmo": {
        "pose:walk-corridor": "native",
        "pose:biomechanics": "native",
        "pose:avatar-3d": "unsupported",
    },
    "backend:botsort": {
        "subjects:operator-lock": "native",
        "subjects:room-radar": "native",
    },
    "backend:botsort-reid": {
        "subjects:operator-lock": "native",
        "subjects:room-radar": "native",
    },
    "backend:bytetrack": {
        "subjects:operator-lock": "native",
        "subjects:room-radar": "derived",
    },
    "backend:da2-metric-indoor": {
        "depth:rangefinder": "native",
        "depth:slice-normals": "native",
    },
    "backend:da2-coreml": {
        "depth:rangefinder": "native",
        "depth:slice-normals": "native",
    },
    "backend:da3-coreml": {
        "depth:rangefinder": "native",
        "depth:slice-normals": "native",
    },
    "backend:depth-anything-v2-onnx": {
        "depth:rangefinder": "native",
        "depth:slice-normals": "native",
    },
    "backend:depth-anything-v3": {
        "depth:rangefinder": "native",
        "depth:slice-normals": "native",
    },
    "backend:moge2": {
        "depth:rangefinder": "native",
        "depth:slice-normals": "native",
    },
    "backend:apple-depth-pro": {
        "depth:rangefinder": "native",
        "depth:slice-normals": "native",
    },
    "backend:rvm": {
        "segmentation:cutout": "native",
        "segmentation:alpha-fx": "native",
    },
    "backend:apple-vision-person-instances": {
        "segmentation:cutout": "native",
        "segmentation:alpha-fx": "native",
    },
    "backend:apple-vision-foreground-lift": {
        "segmentation:cutout": "native",
        "segmentation:alpha-fx": "native",
    },
    "backend:apple-vision-seg": {
        "segmentation:cutout": "native",
        "segmentation:alpha-fx": "derived",
    },
    "backend:yoloe-26": {
        "objects:detect": "native",
        "objects:6dof-wand": "native",
    },
    "backend:yolo26": {
        "objects:detect": "native",
        "objects:6dof-wand": "derived",
    },
    "backend:apriltag-aruco": {
        "objects:detect": "derived",
        "objects:6dof-wand": "native",
    },
    "backend:apple-vision-barcodes": {
        "objects:detect": "derived",
        "objects:6dof-wand": "native",
    },
    "backend:opencv-flow-lk": {
        "motion:flow": "native",
        "motion:physics": "native",
    },
    "backend:apple-vision-flow": {
        "motion:flow": "native",
        "motion:physics": "native",
    },
    "backend:elsed-lines": {
        "geometry:lines-horizon": "native",
        "geometry:manhattan-vp": "native",
    },
    "backend:opencv-canny-hough": {
        "geometry:lines-horizon": "native",
        "geometry:manhattan-vp": "native",
    },
    "backend:mlsd-lines": {
        "geometry:lines-horizon": "native",
        "geometry:manhattan-vp": "native",
    },
    "backend:teed-edges": {
        "geometry:lines-horizon": "native",
        "geometry:manhattan-vp": "native",
    },
    "backend:deeplsd-lines": {
        "geometry:lines-horizon": "native",
        "geometry:manhattan-vp": "native",
    },
    "backend:apple-vision-ocr": {
        "semantics:ocr-vlm": "native",
        "semantics:scene-desk": "native",
    },
    "backend:apple-vision-classify": {
        "semantics:ocr-vlm": "derived",
        "semantics:scene-desk": "native",
    },
    "backend:mlx-smolvlm2": {
        "semantics:ocr-vlm": "native",
        "semantics:scene-desk": "native",
    },
    "backend:mlx-fastvlm": {
        "semantics:ocr-vlm": "native",
        "semantics:scene-desk": "native",
    },
    "backend:mlx-qwen3-vl": {
        "semantics:ocr-vlm": "native",
        "semantics:scene-desk": "native",
    },
    "backend:silero-vad": {
        "audio:vad-gate": "native",
        "audio:speech-pitch": "native",
    },
    "backend:light-asd": {
        "audio:vad-gate": "derived",
        "audio:speech-pitch": "native",
    },
    "backend:opencv-clahe-gamma": {
        "preprocess:dark-boost": "native",
        "preprocess:exposure-scope": "native",
    },
    "backend:yamnet-events": {
        "acoustic:transients": "native",
        "acoustic:yamnet-521": "native",
    },
    "backend:mlx-moonshine": {
        "acoustic:transients": "derived",
        "acoustic:yamnet-521": "unsupported",
    },
    "backend:mlx-parakeet-tdt": {
        "acoustic:transients": "derived",
        "acoustic:yamnet-521": "unsupported",
    },
    "backend:opencv-light-probe": {
        "optics:light-probe": "native",
        "optics:saliency-studio": "derived",
    },
    "backend:apple-vision-saliency": {
        "optics:light-probe": "derived",
        "optics:saliency-studio": "native",
    },
    "backend:apple-vision-aesthetics": {
        "optics:light-probe": "native",
        "optics:saliency-studio": "native",
    },
    "backend:apple-vision-track": {
        "pointTrack:sticky-pin": "native",
        "pointTrack:ruler-speed": "native",
    },
    "backend:opencv-csrt-track": {
        "pointTrack:sticky-pin": "native",
        "pointTrack:ruler-speed": "native",
    },
    "backend:mlx-molmo": {
        "grounding:phrase-locate": "native",
        "grounding:click-ask-loop": "native",
    },
    "backend:mlx-qwen-grounding": {
        "grounding:phrase-locate": "native",
        "grounding:click-ask-loop": "native",
    },
    "backend:depth-pointcloud-3d": {
        "scene3d:freeze-orbit": "native",
        "scene3d:live-relief": "native",
    },
    "backend:apple-vision-document": {
        "wildlifeDocs:scanner": "native",
        "wildlifeDocs:table-pet-lab": "native",
    },
    "backend:apple-vision-animal-pose": {
        "wildlifeDocs:scanner": "native",
        "wildlifeDocs:table-pet-lab": "native",
    },
}


def build_manifest_payload() -> dict[str, Any]:
    # MUST disable manifest hydration & subprocess workers here so editing/deleting a capability
    # in Python source is never overwritten by the previously generated manifest JSON!
    router = PerceptionRouter(worker_mode="inproc", hydrate_from_manifest=False)
    try:
        with router.registry._lock:
            plugins = [
                router.registry._plugins[pid]
                for pid in router.registry._plugin_order
                if pid in router.registry._plugins
            ]

        backend_models: list[dict[str, Any]] = []
        for p in plugins:
            merged_dims: dict[str, str] = {}
            if p.id in CANONICAL_BACKEND_DIMENSION_SUPPORT:
                merged_dims.update(CANONICAL_BACKEND_DIMENSION_SUPPORT[p.id])
            if p.dimension_support:
                merged_dims.update(p.dimension_support)

            pool = classify_worker_pool(p.id, p.runtime, ane_task=p.ane_task, lane=p.lane)
            entry: dict[str, Any] = {
                "id": p.id,
                "category": p.category,
                "label": p.label,
                "shortLabel": p.short_label,
                "runtime": p.runtime,
                "runtimeTag": p.runtime_tag,
                "lane": p.lane,
                "tier": p.tier,
                "backendTask": p.backend_task,
                "extraTasks": list(p.extra_tasks),
                "aneTask": p.ane_task,
                "downloadKey": p.download_key,
                "multiSubject": bool(p.multi_subject),
                "workerPool": pool,
            }
            if merged_dims:
                entry["dimensionSupport"] = merged_dims
            backend_models.append(entry)

        download_keys: dict[str, dict[str, Any]] = {}
        for key, meta in CATALOG.items():
            download_keys[key] = {
                "filename": str(meta.get("filename") or ""),
                "modality": str(meta.get("modality") or ""),
                "engineId": str(meta.get("engineId") or ""),
                "size": str(meta.get("size") or ""),
                "downloadable": bool(meta.get("url") or meta.get("hfRepo")),
            }

        return {
            "version": 1,
            "modalities": list(MANIFEST_MODALITIES),
            "legacyEngineAliases": dict(MANIFEST_LEGACY_ALIASES),
            "downloadKeys": download_keys,
            "backendModels": backend_models,
        }
    finally:
        router.stop()


def render_ts_module(manifest: dict[str, Any]) -> str:
    dim_map: dict[str, dict[str, str]] = {}
    for m in manifest["backendModels"]:
        ds = m.get("dimensionSupport")
        if isinstance(ds, dict) and ds:
            dim_map[m["id"]] = ds
    # Preserve alias dimension support lookup transparently
    for alias_id, canonical_id in manifest["legacyEngineAliases"].items():
        if canonical_id in dim_map and alias_id not in dim_map:
            dim_map[alias_id] = dim_map[canonical_id]

    lines = [
        "/**",
        " * AUTO-GENERATED from `manifest/spatial-tracker-manifest.json` via `make manifest-sync`.",
        " * Do NOT hand-edit — update Python plugins / manifest generator and re-run `make manifest-sync`.",
        " */",
        "",
        'import type { DimensionSupportLevel, ModalityId } from "../protocol";',
        "",
        'export type BackendWorkerPool = "ane" | "inproc-fast" | "worker-onnx" | "worker-heavy";',
        "",
        "export interface BackendModelManifestEntry {",
        "  readonly id: string;",
        "  readonly category: ModalityId;",
        "  readonly label: string;",
        "  readonly shortLabel: string;",
        "  readonly runtime: string;",
        "  readonly runtimeTag: string;",
        "  readonly lane: string;",
        "  readonly tier: string;",
        "  readonly backendTask: string;",
        "  readonly extraTasks: readonly string[];",
        "  readonly aneTask: string | null;",
        "  readonly downloadKey: string | null;",
        "  readonly multiSubject: boolean;",
        "  readonly workerPool: BackendWorkerPool;",
        "  readonly dimensionSupport?: Readonly<Record<string, DimensionSupportLevel>>;",
        "}",
        "",
        "export interface DownloadKeyManifestEntry {",
        "  readonly filename: string;",
        "  readonly modality: string;",
        "  readonly engineId: string;",
        "  readonly size: string;",
        "  readonly downloadable: boolean;",
        "}",
        "",
        f"export const MANIFEST_VERSION = {manifest['version']} as const;",
        "",
        f"export const MANIFEST_MODALITIES: readonly ModalityId[] = {json.dumps(manifest['modalities'], indent=2)} as const;",
        "",
        f"export const MANIFEST_LEGACY_ENGINE_ALIASES: Readonly<Record<string, string>> = {json.dumps(manifest['legacyEngineAliases'], indent=2)} as const;",
        "",
        f"export const MANIFEST_DOWNLOAD_KEYS: Readonly<Record<string, DownloadKeyManifestEntry>> = {json.dumps(manifest['downloadKeys'], indent=2)};",
        "",
        f"export const MANIFEST_BACKEND_MODELS: readonly BackendModelManifestEntry[] = {json.dumps(manifest['backendModels'], indent=2)};",
        "",
        f"export const MANIFEST_BACKEND_DIMENSION_SUPPORT: Readonly<Record<string, Readonly<Record<string, DimensionSupportLevel>>>> = {json.dumps(dim_map, indent=2)};",
        "",
    ]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export or verify canonical Spatial Tracker manifest.")
    parser.add_argument("--check", action="store_true", help="Exit non-zero if manifest files are out of sync.")
    args = parser.parse_args(argv)

    manifest = build_manifest_payload()
    json_text = json.dumps(manifest, indent=2, ensure_ascii=False) + "\n"
    ts_text = render_ts_module(manifest)

    if args.check:
        ok = True
        if not MANIFEST_PATH.is_file() or MANIFEST_PATH.read_text(encoding="utf-8") != json_text:
            print(f"DRIFT: {MANIFEST_PATH} is out of date. Run `make manifest-sync`.", file=sys.stderr)
            ok = False
        if not TS_OUT_PATH.is_file() or TS_OUT_PATH.read_text(encoding="utf-8") != ts_text:
            print(f"DRIFT: {TS_OUT_PATH} is out of date. Run `make manifest-sync`.", file=sys.stderr)
            ok = False
        if ok:
            print(
                f"Manifest OK (v{manifest['version']}: {len(manifest['modalities'])} modalities, "
                f"{len(manifest['backendModels'])} backend models, {len(manifest['downloadKeys'])} download keys)."
            )
            return 0
        return 1

    MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_text(json_text, encoding="utf-8")
    TS_OUT_PATH.write_text(ts_text, encoding="utf-8")
    print(
        f"Synced {MANIFEST_PATH.relative_to(REPO_ROOT)} & {TS_OUT_PATH.relative_to(REPO_ROOT)} "
        f"({len(manifest['modalities'])} modalities, {len(manifest['backendModels'])} backend models, "
        f"{len(manifest['downloadKeys'])} download keys)."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
