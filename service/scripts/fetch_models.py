#!/usr/bin/env python3
"""On-demand SOTA model weight catalog & downloader for service/models/.

Used both as a CLI (`python3 scripts/fetch_models.py --list | --model <key>`) and
programmatically by `server.py` (`GET /api/models`, `POST /api/models/install`).
"""
from __future__ import annotations

import argparse
from pathlib import Path
from typing import Any
import urllib.request

MODELS_DIR = Path(__file__).resolve().parent.parent / "models"

CATALOG: dict[str, dict[str, Any]] = {
    # DEPTH (Real distinct models: Apple CoreML ANE, Metric Indoor MPS, FP16 ONNX, DA3 ONNX, MoGe-2, Depth Pro)
    "da2-coreml": {
        "filename": "DepthAnythingV2SmallF16.mlpackage",
        "modality": "depth",
        "engineId": "backend:da2-coreml",
        "size": "~48 MB FP16 .mlpackage (ANE)",
        "url": "",
        "hfRepo": "apple/coreml-depth-anything-v2-small",
        "hfPattern": "DepthAnythingV2SmallF16.mlpackage/**",
        "notes": "Official Apple FP16 CoreML Depth Anything V2 Small running natively on Apple Neural Engine (~26ms @ 518×392).",
    },
    "da2-metric-indoor": {
        "filename": "da2-metric-indoor-small",
        "modality": "depth",
        "engineId": "backend:da2-metric-indoor",
        "size": "~95 MB FP16 (MPS Meters)",
        "url": "",
        "hfRepo": "depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf",
        "hfPattern": "*",
        "notes": "True metric indoor depth in meters on Apple Silicon Metal GPU (~22ms @ 378px) — zero auto-exposure pumping.",
    },
    "da3-small": {
        "filename": "depth-anything-v2-small-fp16.onnx",
        "modality": "depth",
        "engineId": "backend:depth-anything-v2-onnx",
        "size": "~47 MB FP16 ONNX",
        "url": "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model_fp16.onnx",
        "notes": "Clean FP16 Depth Anything V2 Small ONNX (zero INT8 flicker) with motion-adaptive temporal smoothing.",
    },
    "da3-onnx": {
        "filename": "da3-small-onnx",
        "modality": "depth",
        "engineId": "backend:depth-anything-v3",
        "size": "~100 MB FP32 ONNX",
        "url": "",
        "hfRepo": "onnx-community/depth-anything-v3-small",
        "hfPattern": "onnx/*",
        "notes": "Real Depth Anything V3 Small ONNX (5D architecture) with depth->closeness inversion & anti-flicker filter.",
    },
    "da3-coreml": {
        "filename": "DepthAnything3Small.mlpackage",
        "modality": "depth",
        "engineId": "backend:da3-coreml",
        "size": "~66 MB FP16 .mlpackage (ANE)",
        "url": "",
        "hfRepo": "mlboydaisuke/Depth-Anything-3-Small-CoreML",
        "hfPattern": "DepthAnythingV3_small_504.mlpackage/**",
        "notes": "Depth Anything V3 Small CoreML .mlpackage running natively on Apple Neural Engine (~50ms @ 504×504).",
    },
    "moge-2": {
        "filename": "moge2.onnx",
        "modality": "depth",
        "engineId": "backend:moge2",
        "size": "~95 MB ONNX",
        "url": "",
        "notes": "Export MoGe-2 metric geometry + surface normals ONNX to models/moge2.onnx.",
    },
    "depth-pro-2": {
        "filename": "DepthPro2.mlpackage",
        "modality": "depth",
        "engineId": "backend:apple-depth-pro",
        "size": "CoreML .mlpackage",
        "url": "",
        "notes": "Place Apple Depth Pro / Depth Pro 2 CoreML package at models/DepthPro2.mlpackage.",
    },
    # SEGMENTATION & MATTING
    "rvm-mobilenetv3": {
        "filename": "rvm_mobilenetv3_fp32.onnx",
        "modality": "segmentation",
        "engineId": "backend:rvm",
        "size": "~15 MB FP32 ONNX",
        "url": "https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx",
        "notes": "Recurrent temporal video alpha matting (hair-strand edges with persistent r1..r4 hidden state).",
    },
    "birefnet-lite": {
        "filename": "birefnet-lite.onnx",
        "modality": "segmentation",
        "engineId": "backend:birefnet-lite",
        "size": "~95 MB FP16/ONNX",
        "url": "",
        "notes": "Export BiRefNet-lite ONNX to models/birefnet-lite.onnx for dichotomous high-resolution cutouts.",
    },
    "sapiens-parts": {
        "filename": "sapiens-0.3b-seg.onnx",
        "modality": "segmentation",
        "engineId": "backend:sapiens-parts",
        "size": "~180 MB ONNX",
        "url": "",
        "notes": "Export Meta Sapiens-0.3B 28-class human body-part parser ONNX to models/sapiens-0.3b-seg.onnx.",
    },
    "efficienttam": {
        "filename": "efficienttam.onnx",
        "modality": "segmentation",
        "engineId": "backend:efficienttam",
        "size": "~38 MB ONNX",
        "url": "",
        "notes": "Export EfficientTAM Ti-512 modular video tracking ONNX to models/efficienttam.onnx.",
    },
    "edgetam": {
        "filename": "edgetam.onnx",
        "modality": "segmentation",
        "engineId": "backend:edgetam",
        "size": "~42 MB ONNX",
        "url": "",
        "notes": "Export EdgeTAM (RepViT + 2D Spatial Perceiver) to models/edgetam.onnx.",
    },
    # OBJECTS & OPEN-VOCABULARY ID
    "yolo26n": {
        "filename": "yolo26n.onnx",
        "modality": "objects",
        "engineId": "backend:yolo26",
        "size": "~10 MB ONNX",
        "url": "",
        "notes": "Export Ultralytics YOLO26n/YOLO11n NMS-free ONNX (`yolo export model=yolo11n.pt format=onnx`) to models/yolo26n.onnx, or install `ultralytics`.",
    },
    "yoloe26": {
        "filename": "yoloe-26s.onnx",
        "modality": "objects",
        "engineId": "backend:yoloe-26",
        "size": "~28 MB ONNX",
        "url": "",
        "notes": "Install `ultralytics` (`pip install ultralytics`) for live zero-shot text-prompted open-vocabulary object detection.",
    },
    "rf-detr": {
        "filename": "rf-detr-nano.onnx",
        "modality": "objects",
        "engineId": "backend:rf-detr",
        "size": "~45 MB ONNX",
        "url": "",
        "notes": "Export Roboflow RF-DETR-Nano ONNX to models/rf-detr-nano.onnx.",
    },
    "dfine-seg": {
        "filename": "dfine-seg.onnx",
        "modality": "objects",
        "engineId": "backend:dfine-seg",
        "size": "~42 MB ONNX",
        "url": "",
        "notes": "Export D-FINE segmentation ONNX to models/dfine-seg.onnx.",
    },
    # HANDS, FACE & GAZE
    "wilor-mini": {
        "filename": "wilor-mini.onnx",
        "modality": "hands",
        "engineId": "backend:wilor-mini",
        "size": "~95 MB ONNX",
        "url": "",
        "notes": "Export WiLoR-mini 3D MANO hands ONNX to models/wilor-mini.onnx.",
    },
    "hamba": {
        "filename": "hamba.onnx",
        "modality": "hands",
        "engineId": "backend:hamba",
        "size": "~75 MB ONNX",
        "url": "",
        "notes": "Export Hamba Graph-Mamba 3D Hands ONNX to models/hamba.onnx.",
    },
    "unigaze": {
        "filename": "unigaze.onnx",
        "modality": "face",
        "engineId": "backend:unigaze",
        "size": "~45 MB ONNX",
        "url": "",
        "notes": "Export UniGaze (WACV self-supervised MAE gaze) to models/unigaze.onnx for low-light eye gaze.",
    },
    "gaze-lle": {
        "filename": "gaze_lle.onnx",
        "modality": "face",
        "engineId": "backend:gaze-lle",
        "size": "~65 MB ONNX",
        "url": "",
        "notes": "Export Gaze-LLE (CVPR 2025 DINOv2 screen-target gaze heatmap) to models/gaze_lle.onnx.",
    },
    "3ddfa-v3": {
        "filename": "3ddfa_v3.onnx",
        "modality": "face",
        "engineId": "backend:3ddfa-v3",
        "size": "~52 MB ONNX",
        "url": "",
        "notes": "Export 3DDFA-V3 (CVPR) to models/3ddfa_v3.onnx for wide-angle 3-wall head tracking.",
    },
    "l2cs-gaze": {
        "filename": "l2cs_gaze.onnx",
        "modality": "face",
        "engineId": "backend:l2cs-gaze",
        "size": "~45 MB ONNX",
        "url": "",
        "notes": "Export L2CS-Net / MobileGaze ONNX to models/l2cs_gaze.onnx for 2-stage eye gaze.",
    },
    # WHOLE-BODY 3D MOCAP & AVATAR (SMPL-X / EHM-s / Causal Actions)
    "pear-smplx": {
        "filename": "pear_ehms.onnx",
        "modality": "pose",
        "engineId": "backend:pear-smplx",
        "size": "~160 MB ONNX / TorchScript",
        "url": "",
        "notes": "Export PEAR (SIGGRAPH 2026, Pixel-Talk/PEAR) unified SMPL-X + scaled-FLAME model to models/pear_ehms.onnx (or models/pear_ehms.pt for M3 Max MPS).",
    },
    "nlf-s": {
        "filename": "nlf-s.onnx",
        "modality": "pose",
        "engineId": "backend:nlf-s",
        "size": "~88 MB ONNX / TorchScript",
        "url": "",
        "notes": "Export Neural Localizer Fields NLF-S (sarandi/nlf + smplfitter) to models/nlf-s.onnx (or models/nlf_s.pt) for continuous 3D body + SMPL-X rotations.",
    },
    "sat-hmr": {
        "filename": "sat_hmr.onnx",
        "modality": "pose",
        "engineId": "backend:sat-hmr",
        "size": "~190 MB ONNX / TorchScript",
        "url": "",
        "notes": "Export SAT-HMR (CVPR 2025) scale-adaptive multi-person SMPL-X estimator to models/sat_hmr.onnx (or models/sat_hmr.pt).",
    },
    "skateformer-online": {
        "filename": "skateformer_online.onnx",
        "modality": "pose",
        "engineId": "backend:skateformer-online",
        "size": "~12 MB ONNX",
        "url": "",
        "notes": "Export causal rolling-window SkateFormer (T=32, V=25, C=3) skeleton action classifier to models/skateformer_online.onnx.",
    },
    # MOTION & GEOMETRY
    "neuflow-v2": {
        "filename": "neuflow_v2.onnx",
        "modality": "motion",
        "engineId": "backend:neuflow-v2",
        "size": "~18 MB ONNX",
        "url": "",
        "notes": "Place neuflow_mixed.onnx at models/neuflow_v2.onnx for neural dense optical flow.",
    },
    "dsine": {
        "filename": "dsine.onnx",
        "modality": "geometry",
        "engineId": "backend:dsine-normals",
        "size": "~60 MB ONNX",
        "url": "",
        "notes": "Place exported DSINE ONNX at models/dsine.onnx for per-pixel surface normals.",
    },
    "mlsd-lines": {
        "filename": "mlsd_large_512.onnx",
        "modality": "geometry",
        "engineId": "backend:mlsd-lines",
        "size": "~6 MB ONNX (CoreML EP)",
        "url": "https://raw.githubusercontent.com/hpc203/M-LSD-onnxrun-cpp-py/main/weights/model_512x512_large.onnx",
        "notes": "M-LSD Large 512x512 structural wireframe line detector (~27ms CoreML) — isolates physical ledges, shelves & walls while ignoring flat texture.",
    },
    "teed-edges": {
        "filename": "teed.onnx",
        "modality": "geometry",
        "engineId": "backend:teed-edges",
        "size": "~243 KB ONNX (MIT)",
        "url": "https://huggingface.co/Shaboomi/teed-onnx/resolve/main/teed.onnx",
        "notes": "TEED (ICCV 2023, 58K params) neural structural edge & contour detector (~11ms CPU SIMD) — thin continuous boundaries for straight & curved surfaces.",
    },
    "deeplsd-lines": {
        "filename": "deeplsd_wireframe.onnx",
        "modality": "geometry",
        "engineId": "backend:deeplsd-lines",
        "size": "~33 MB ONNX (CoreML EP)",
        "url": "https://huggingface.co/ShaderError/luxtractor-deeplsd/resolve/main/deeplsd_wireframe.onnx",
        "notes": "ETH Zurich DeepLSD neural line attraction-field detector — highest geometric precision for scan & edge-lock.",
    },
    # AUDIO & PREPROCESS
    "silero-vad": {
        "filename": "silero_vad.onnx",
        "modality": "audio",
        "engineId": "backend:silero-vad",
        "size": "~2 MB ONNX",
        "url": "https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx",
        "notes": "Ultra-lightweight <1ms neural Voice Activity Detector (Silero VAD ONNX).",
    },
    "zero-dce-plus": {
        "filename": "zero_dce_plus.onnx",
        "modality": "preprocess",
        "engineId": "backend:zero-dce-plus",
        "size": "~1 MB ONNX",
        "url": "",
        "notes": "Export Zero-DCE++ neural low-light curve estimator ONNX to models/zero_dce_plus.onnx.",
    },
    # BIO, ACOUSTIC & SPATIAL FRONTIER
    "yamnet": {
        "filename": "yamnet.tflite",
        "modality": "acoustic",
        "engineId": "backend:yamnet-events",
        "size": "~4 MB TFLite",
        "url": "https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite",
        "notes": "521-class AudioSet sound event classifier (finger snaps, claps, knocks, bells, speech).",
    },
    "yoloe26m": {
        "filename": "yoloe-26m-seg.pt",
        "modality": "objects",
        "engineId": "backend:yoloe-26m",
        "size": "~52 MB PyTorch/MPS",
        "url": "",
        "notes": "Place models/yoloe-26m-seg.pt for higher-recall open-vocabulary detection on M3 Max MPS.",
    },
    "rmbg-2": {
        "filename": "rmbg-2.0.onnx",
        "modality": "segmentation",
        "engineId": "backend:rmbg-2",
        "size": "~180 MB ONNX",
        "url": "",
        "notes": "Export briaai/RMBG-2.0 ONNX to models/rmbg-2.0.onnx for studio object & hair cutouts.",
    },
    "hsemotion": {
        "filename": "hsemotion.onnx",
        "modality": "affect",
        "engineId": "backend:hsemotion",
        "size": "~16 MB ONNX",
        "url": "",
        "notes": "Export HSEmotion (enet_b0_8_best_afew) ONNX to models/hsemotion.onnx.",
    },
    "rhythmformer": {
        "filename": "rhythmformer.onnx",
        "modality": "biometrics",
        "engineId": "backend:rhythmformer-rppg",
        "size": "~32 MB ONNX",
        "url": "",
        "notes": "Export RhythmFormer temporal transformer rPPG ONNX to models/rhythmformer.onnx.",
    },
    "cotracker3": {
        "filename": "cotracker3.onnx",
        "modality": "pointTrack",
        "engineId": "backend:cotracker3",
        "size": "~95 MB ONNX",
        "url": "",
        "notes": "Export Meta CoTracker3 online point tracker to models/cotracker3.onnx.",
    },
    "geocalib": {
        "filename": "geocalib.onnx",
        "modality": "geometry",
        "engineId": "backend:geocalib",
        "size": "~65 MB ONNX",
        "url": "",
        "notes": "Export ETH GeoCalib single-image gravity & FoV ONNX to models/geocalib.onnx.",
    },
    "apple-sharp": {
        "filename": "sharp_installed.marker",
        "modality": "scene3d",
        "engineId": "backend:apple-sharp-splat",
        "size": "PyTorch MPS package",
        "url": "",
        "notes": "Install via `.venv-tracker/bin/pip install git+https://github.com/apple/ml-sharp.git` for <1s 3D Gaussian Splats.",
    },
    "vggt-3d": {
        "filename": "vggt-1b.pt",
        "modality": "scene3d",
        "engineId": "backend:vggt-3d",
        "size": "~2.0 GB MPS",
        "url": "",
        "notes": "Download Facebook VGGT-1B weights to models/vggt-1b.pt for multi-view 3D scene capture.",
    },
}


def list_models(models_dir: Path = MODELS_DIR) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    alt_files: dict[str, tuple[str, ...]] = {
        "yolo26n": ("yolo26n.pt", "yolo11n.pt", "yolov8n.pt"),
        "yoloe26": ("yoloe-26s-seg.pt", "yoloe-11s-seg.pt", "yoloe-v8s-seg.pt"),
    }
    for key, meta in CATALOG.items():
        target = models_dir / meta["filename"]
        installed = target.exists()
        resolved = target
        if not installed and key in alt_files:
            for alt in alt_files[key]:
                cand = models_dir / alt
                if cand.exists():
                    installed = True
                    resolved = cand
                    break
        size_bytes = resolved.stat().st_size if resolved.is_file() else None
        items.append(
            {
                "key": key,
                "filename": resolved.name if installed else meta["filename"],
                "modality": meta["modality"],
                "engineId": meta["engineId"],
                "size": meta["size"],
                "installed": installed,
                "sizeBytes": size_bytes,
                "downloadable": bool(meta.get("url") or meta.get("hfRepo")),
                "notes": meta["notes"],
            }
        )
    return items


def download_model(key: str, models_dir: Path = MODELS_DIR) -> dict[str, Any]:
    meta = CATALOG.get(key)
    if not meta:
        return {"ok": False, "key": key, "error": f"Unknown model key '{key}'."}
    target = models_dir / meta["filename"]
    if target.exists():
        return {
            "ok": True,
            "key": key,
            "installed": True,
            "alreadyInstalled": True,
            "path": str(target),
        }
    hf_repo = str(meta.get("hfRepo") or "").strip()
    url = str(meta.get("url") or "").strip()
    if hf_repo and not url:
        models_dir.mkdir(parents=True, exist_ok=True)
        try:
            import shutil
            from huggingface_hub import snapshot_download

            pattern = str(meta.get("hfPattern") or "*")
            if meta["filename"].endswith(".mlpackage"):
                snapshot_download(hf_repo, allow_patterns=[pattern], local_dir=str(models_dir))
                if not target.exists():
                    # Rename extracted *.mlpackage subdir if repo used a different folder name
                    for cand in models_dir.glob("*.mlpackage"):
                        if cand.name.lower().startswith("depthanythingv3") and key == "da3-coreml":
                            shutil.move(str(cand), str(target))
                            break
            else:
                snapshot_download(hf_repo, allow_patterns=[pattern], local_dir=str(target))
            return {
                "ok": target.exists(),
                "key": key,
                "installed": target.exists(),
                "path": str(target),
            }
        except Exception as exc:
            return {"ok": False, "key": key, "installed": False, "error": str(exc)}
    if not url:
        return {
            "ok": False,
            "key": key,
            "installed": False,
            "manualExportRequired": True,
            "targetPath": str(target),
            "error": meta["notes"],
        }
    models_dir.mkdir(parents=True, exist_ok=True)
    tmp_path = target.with_suffix(target.suffix + ".part")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "SpatialTracker/2.0"})
        with urllib.request.urlopen(req, timeout=60) as resp, open(tmp_path, "wb") as out_f:
            while True:
                chunk = resp.read(1024 * 256)
                if not chunk:
                    break
                out_f.write(chunk)
        tmp_path.replace(target)
        return {
            "ok": True,
            "key": key,
            "installed": True,
            "path": str(target),
            "sizeBytes": target.stat().st_size,
        }
    except Exception as exc:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass
        return {"ok": False, "key": key, "installed": False, "error": f"Download failed: {exc}"}


def main() -> None:
    parser = argparse.ArgumentParser(description="Spatial Perception Router SOTA Model Manager")
    parser.add_argument("--list", action="store_true", help="List supported SOTA model slots")
    parser.add_argument("--all", action="store_true", help="Download all auto-downloadable SOTA models (skips installed)")
    parser.add_argument("--model", action="append", default=[], help="Download/inspect one or more model keys")
    args = parser.parse_args()

    if args.all:
        downloadable = [item["key"] for item in list_models() if item["downloadable"]]
        failures: list[str] = []
        for key in downloadable:
            res = download_model(key)
            if res.get("ok"):
                tag = "Already installed" if res.get("alreadyInstalled") else "Downloaded"
                print(f"  ✓ {key:20s} {tag}: {res.get('path')}")
            else:
                print(f"  ✗ {key:20s} {res.get('error')}")
                if not res.get("manualExportRequired"):
                    failures.append(key)
        manual_only = [item["key"] for item in list_models() if not item["downloadable"] and not item["installed"]]
        print(
            f"\nAuto-downloadable SOTA models synced ({len(downloadable) - len(failures)}/{len(downloadable)} ready; "
            f"{len(manual_only)} optional manual-export slots available via --list)."
        )
        if failures:
            raise SystemExit(1)
        return

    if args.list or not args.model:
        print("Supported SOTA model slots in service/models/:\n")
        for item in list_models():
            status = "INSTALLED" if item["installed"] else ("DOWNLOADABLE" if item["downloadable"] else "EXPORT/LOCAL")
            print(f"  {item['key']:20s} [{status:12s}] {item['filename']} ({item['size']}) — {item['notes']}")
        return

    for key in args.model:
        res = download_model(key)
        if res.get("ok"):
            print(f"Ready: {res.get('path')}")
        else:
            print(f"{key}: {res.get('error')}")
            if not res.get("manualExportRequired"):
                raise SystemExit(1)


if __name__ == "__main__":
    main()
