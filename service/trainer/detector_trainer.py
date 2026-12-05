"""Gear 3: Local Apple Silicon MPS Custom Object/Mask Detector Fine-Tuning Trainer.

Executes EXCLUSIVELY inside the isolated `service/trainer/worker.py` subprocess so PyTorch /
Ultralytics / RF-DETR are NEVER imported into the `:8770` Hub parent.

Engines:
  - Default (installed): Ultralytics `yolo26n`, `yolo11n`, `yolo26n-seg`, `yolo11n-seg`
    trained on Apple Silicon `mps` with automatic `cpu` fallback.
  - Optional (Apache-2.0): `rf-detr-nano` / `rf-detr-small` auto-detected via `find_spec("rfdetr")`.
  - Fast synthetic/offline fallback (`tiny-onnx`): compact PyTorch detector exporting standard
    `yolo-e2e` `[1, K, 6]` ONNX via `dynamo=False` for deterministic CI/offline smoke validation.
"""
from __future__ import annotations

import importlib.util
import io
import json
from pathlib import Path
import shutil
import sys
import tempfile
import time
from typing import Any, Callable
import zipfile

import cv2
import numpy as np

from datasets.frame_annotations import load_boxes
from datasets.runs import add_run
from router.runners.custom_detector_runner import CustomDetectorOnnxRunner
from trainer.custom_registry import custom_models_artifacts_dir, upsert_custom_model
from trainer.dataset_interop import export_study_boxes_zip, split_box_clips
from trainer.exemplar_packs import sanitize_slug

SERVICE_MODELS_DIR = Path(__file__).resolve().parents[1] / "models"


def list_available_detector_engines() -> list[dict[str, Any]]:
    """Reports installed Gear 3 detector training engines without importing heavy packages."""
    has_ultra = importlib.util.find_spec("ultralytics") is not None
    has_rfdetr = importlib.util.find_spec("rfdetr") is not None
    has_torch = importlib.util.find_spec("torch") is not None
    return [
        {
            "id": "yolo26n",
            "label": "YOLO26n (Local MPS · NMS-free ONNX)",
            "available": has_ultra,
            "hasMasks": False,
            "default": True,
        },
        {
            "id": "yolo11n",
            "label": "YOLO11n (Local MPS · ONNX)",
            "available": has_ultra,
            "hasMasks": False,
        },
        {
            "id": "yolo26n-seg",
            "label": "YOLO26n-Seg (Boxes + Instance Masks)",
            "available": has_ultra,
            "hasMasks": True,
        },
        {
            "id": "rf-detr-nano",
            "label": "RF-DETR Nano (Optional Apache-2.0)",
            "available": has_rfdetr,
            "hasMasks": False,
            "optional": True,
        },
        {
            "id": "tiny-onnx",
            "label": "Tiny Local Detector (Fast Offline Test)",
            "available": has_torch,
            "hasMasks": False,
        },
    ]


def _box_iou_xywh(a: dict[str, float], b: dict[str, float]) -> float:
    ax1, ay1 = float(a.get("x", 0.0)), float(a.get("y", 0.0))
    ax2, ay2 = ax1 + float(a.get("w", 0.0)), ay1 + float(a.get("h", 0.0))
    bx1, by1 = float(b.get("x", 0.0)), float(b.get("y", 0.0))
    bx2, by2 = bx1 + float(b.get("w", 0.0)), by1 + float(b.get("h", 0.0))
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    area_a = max(0.0, ax2 - ax1) * max(0.0, ay2 - ay1)
    area_b = max(0.0, bx2 - bx1) * max(0.0, by2 - by1)
    return inter / max(1e-6, area_a + area_b - inter)


def compute_map50(
    gt_by_frame: dict[str, list[dict[str, Any]]],
    pred_by_frame: dict[str, list[dict[str, Any]]],
    classes: list[str],
    iou_thresh: float = 0.5,
) -> dict[str, Any]:
    """Computes pure-numpy mAP@50 and per-class Precision/Recall on held-out frames."""
    per_class: dict[str, dict[str, Any]] = {}
    aps: list[float] = []

    for cls in classes:
        gt_map: dict[str, list[dict[str, float]]] = {}
        total_gt = 0
        for fid, gts in gt_by_frame.items():
            c_gts = [g["bboxNorm"] for g in gts if str(g.get("label")) == cls and isinstance(g.get("bboxNorm"), dict)]
            gt_map[fid] = c_gts
            total_gt += len(c_gts)

        preds: list[tuple[float, str, dict[str, float]]] = []
        for fid, ps in pred_by_frame.items():
            for p in ps:
                if str(p.get("label")) == cls and isinstance(p.get("bbox"), dict):
                    preds.append((float(p.get("score") or 0.0), fid, p["bbox"]))
        preds.sort(key=lambda t: -t[0])

        matched: dict[str, list[bool]] = {fid: [False] * len(lst) for fid, lst in gt_map.items()}
        tp = np.zeros(len(preds), dtype=np.float32)
        fp = np.zeros(len(preds), dtype=np.float32)

        for pi, (_sc, fid, pbox) in enumerate(preds):
            cands = gt_map.get(fid) or []
            best_iou = 0.0
            best_j = -1
            for j, gbox in enumerate(cands):
                if matched[fid][j]:
                    continue
                iou = _box_iou_xywh(pbox, gbox)
                if iou > best_iou:
                    best_iou = iou
                    best_j = j
            if best_j >= 0 and best_iou >= iou_thresh:
                matched[fid][best_j] = True
                tp[pi] = 1.0
            else:
                fp[pi] = 1.0

        cum_tp = np.cumsum(tp)
        cum_fp = np.cumsum(fp)
        recalls = cum_tp / max(1.0, float(total_gt)) if len(preds) > 0 else np.zeros(0, dtype=np.float32)
        precisions = cum_tp / np.maximum(1e-6, cum_tp + cum_fp) if len(preds) > 0 else np.zeros(0, dtype=np.float32)

        # 11-point / monotonic envelope AP
        ap = 0.0
        if total_gt > 0 and len(preds) > 0:
            mrec = np.concatenate(([0.0], recalls, [1.0]))
            mpre = np.concatenate(([0.0], precisions, [0.0]))
            for i in range(len(mpre) - 2, -1, -1):
                mpre[i] = max(mpre[i], mpre[i + 1])
            idx = np.where(mrec[1:] != mrec[:-1])[0]
            ap = float(np.sum((mrec[idx + 1] - mrec[idx]) * mpre[idx + 1]))

        final_p = float(precisions[-1]) if len(precisions) > 0 else 0.0
        final_r = float(recalls[-1]) if len(recalls) > 0 else 0.0
        if total_gt > 0:
            aps.append(ap)
        per_class[cls] = {
            "ap50": round(ap, 4),
            "precision": round(final_p, 4),
            "recall": round(final_r, 4),
            "gtCount": total_gt,
            "predCount": len(preds),
        }

    map50 = float(np.mean(aps)) if aps else 0.0
    return {"map50": round(map50, 4), "perClass": per_class}


def _train_tiny_onnx_detector(
    *,
    dataset_root: Path,
    classes: list[str],
    onnx_out: Path,
    imgsz: int = 160,
    epochs: int = 8,
    progress_cb: Callable[[dict[str, Any]], None] | None = None,
) -> str:
    """Fast self-contained PyTorch detector exporting standard `yolo-e2e` `[1, 1, 6]` ONNX (`dynamo=False`)."""
    import torch
    import torch.nn as nn

    train_imgs = sorted((dataset_root / "images" / "train").glob("*.*"))
    xs: list[np.ndarray] = []
    targets: list[np.ndarray] = []
    cls_targets: list[int] = []
    side = max(96, min(320, int(imgsz)))

    from router.runners.custom_detector_runner import letterbox_bgr

    for ip in train_imgs:
        bgr = cv2.imread(str(ip), cv2.IMREAD_COLOR)
        if bgr is None:
            continue
        tensor, lb = letterbox_bgr(bgr, side)
        lbl_p = dataset_root / "labels" / "train" / f"{ip.stem}.txt"
        lines = [ln.strip() for ln in lbl_p.read_text(encoding="utf-8").splitlines() if ln.strip()] if lbl_p.is_file() else []
        if lines:
            parts = lines[0].split()
            cid = int(parts[0])
            cx, cy, bw, bh = [float(v) for v in parts[1:5]]
            orig_w, orig_h = float(lb["origW"]), float(lb["origH"])
            sc, px, py = float(lb["scale"]), float(lb["padX"]), float(lb["padY"])
            x1_px = max(0.0, cx - bw * 0.5) * orig_w * sc + px
            y1_px = max(0.0, cy - bh * 0.5) * orig_h * sc + py
            x2_px = min(1.0, cx + bw * 0.5) * orig_w * sc + px
            y2_px = min(1.0, cy + bh * 0.5) * orig_h * sc + py
            xs.append(tensor[0])
            targets.append(
                np.array(
                    [
                        max(0.0, min(1.0, x1_px / side)),
                        max(0.0, min(1.0, y1_px / side)),
                        max(0.0, min(1.0, x2_px / side)),
                        max(0.0, min(1.0, y2_px / side)),
                    ],
                    dtype=np.float32,
                )
            )
            cls_targets.append(min(len(classes) - 1, max(0, cid)))

    if not xs:
        raise ValueError("No labeled training images found for detector training")

    class TinyE2EDetector(nn.Module):
        def __init__(self, n_cls: int) -> None:
            super().__init__()
            self.feat = nn.Sequential(
                nn.Conv2d(3, 16, 3, stride=2, padding=1),
                nn.ReLU(inplace=True),
                nn.Conv2d(16, 32, 3, stride=2, padding=1),
                nn.ReLU(inplace=True),
                nn.Conv2d(32, 48, 3, stride=2, padding=1),
                nn.ReLU(inplace=True),
                nn.AdaptiveAvgPool2d(1),
            )
            self.box_head = nn.Linear(48, 4)
            self.cls_head = nn.Linear(48, max(1, n_cls))

        def forward(self, x):
            h = self.feat(x).flatten(1)
            box = torch.sigmoid(self.box_head(h))  # [B, 4] in [0, 1]
            x1 = torch.minimum(box[:, 0:1], box[:, 2:3])
            y1 = torch.minimum(box[:, 1:2], box[:, 3:4])
            x2 = torch.maximum(box[:, 0:1], box[:, 2:3])
            y2 = torch.maximum(box[:, 1:2], box[:, 3:4])
            probs = torch.softmax(self.cls_head(h), dim=1)
            score, cid = torch.max(probs, dim=1, keepdim=True)
            out = torch.cat([x1, y1, x2, y2, score, cid.float()], dim=1)  # [B, 6]
            return out.unsqueeze(1)  # [B, 1, 6] yolo-e2e contract!

    torch.manual_seed(7)
    model = TinyE2EDetector(len(classes))
    opt = torch.optim.Adam(model.parameters(), lr=5e-3)
    X_t = torch.from_numpy(np.stack(xs, axis=0))
    B_t = torch.from_numpy(np.stack(targets, axis=0))
    C_t = torch.tensor(cls_targets, dtype=torch.long)

    eff_ep = max(4, min(30, int(epochs)))
    for ep in range(1, eff_ep + 1):
        opt.zero_grad()
        h = model.feat(X_t).flatten(1)
        box_pred = torch.sigmoid(model.box_head(h))
        cls_logits = model.cls_head(h)
        loss = nn.functional.smooth_l1_loss(box_pred, B_t) + nn.functional.cross_entropy(cls_logits, C_t)
        loss.backward()
        opt.step()
        if progress_cb:
            progress_cb({"phase": "training", "progress": round(0.2 + 0.6 * (ep / eff_ep), 3), "epoch": ep, "totalEpochs": eff_ep, "loss": round(float(loss.item()), 4)})

    model.eval()
    dummy = torch.zeros((1, 3, side, side), dtype=torch.float32)
    torch.onnx.export(
        model,
        dummy,
        str(onnx_out),
        export_params=True,
        opset_version=17,
        input_names=["images"],
        output_names=["detections"],
        dynamo=False,
    )
    return "yolo-e2e"


def train_custom_detector(
    *,
    study_dir: Path,
    model_name: str,
    project_id: str,
    engine: str = "yolo26n",
    train_clip_ids: list[str] | None = None,
    eval_clip_ids: list[str] | None = None,
    epochs: int = 15,
    imgsz: int = 416,
    data_dir: Path | None = None,
    progress_cb: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    """Fine-tunes a local object/mask detector in isolated `worker.py`, exports ONNX, and grades held-out clips."""
    t0 = time.perf_counter()

    def _report(phase: str, progress: float, **extra: Any) -> None:
        if progress_cb is not None:
            progress_cb({"phase": phase, "progress": round(progress, 3), **extra})

    _report("preparing-dataset", 0.05)
    split = split_box_clips(study_dir, train_clip_ids, eval_clip_ids)
    classes = list(split.classes)
    if not classes:
        raise ValueError("Study boxes.json annotations contain zero object classes")

    eff_engine = str(engine or "yolo26n").strip().lower()
    export_fmt = "coco" if eff_engine.startswith("rf-detr") else "yolo"
    zip_bytes, export_info = export_study_boxes_zip(
        study_dir,
        fmt=export_fmt,
        train_clip_ids=split.train_clip_ids,
        eval_clip_ids=split.eval_clip_ids,
    )

    pid = sanitize_slug(project_id, "studio")
    slug = sanitize_slug(f"{pid}-{model_name}", "detector")[:48]
    model_id = f"custom-detector:{slug}"
    out_dir = custom_models_artifacts_dir(data_dir) / slug
    out_dir.mkdir(parents=True, exist_ok=True)
    onnx_path = out_dir / f"{slug}.onnx"
    coreml_path: Path | None = None
    meta_path = out_dir / "model.meta.json"

    eff_imgsz = max(128, min(640, int(imgsz)))
    output_format = "yolo-e2e"
    has_masks = eff_engine.endswith("-seg")
    device_used = "cpu"

    with tempfile.TemporaryDirectory(prefix="spatial-det-train-") as work_td:
        work_root = Path(work_td)
        ds_dir = work_root / "dataset"
        ds_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(io.BytesIO(zip_bytes), mode="r") as zf:
            zf.extractall(ds_dir)

        data_yaml = ds_dir / "data.yaml"
        # Rewrite path in data.yaml to absolute so Ultralytics resolves reliably regardless of CWD
        names_yaml = "\n".join(f"  {i}: {json.dumps(c)}" for i, c in enumerate(classes))
        data_yaml.write_text(
            f"path: {ds_dir}\n"
            "train: images/train\n"
            "val: images/val\n"
            f"nc: {len(classes)}\n"
            "names:\n"
            f"{names_yaml}\n",
            encoding="utf-8",
        )

        if eff_engine == "tiny-onnx":
            output_format = _train_tiny_onnx_detector(
                dataset_root=ds_dir,
                classes=classes,
                onnx_out=onnx_path,
                imgsz=min(eff_imgsz, 224),
                epochs=epochs,
                progress_cb=progress_cb,
            )
            eff_imgsz = min(eff_imgsz, 224)
        elif eff_engine.startswith("rf-detr"):
            if importlib.util.find_spec("rfdetr") is None:
                raise RuntimeError("Optional 'rfdetr' package is not installed; select YOLO26n or install rfdetr.")
            import rfdetr  # type: ignore

            # Roboflow COCO layout expects `valid/` alongside `train/`
            valid_dir = ds_dir / "valid"
            eval_dir = ds_dir / "eval"
            if not valid_dir.exists() and eval_dir.is_dir():
                shutil.copytree(eval_dir, valid_dir)
            elif not valid_dir.exists() and (ds_dir / "train").is_dir():
                shutil.copytree(ds_dir / "train", valid_dir)
            test_dir = ds_dir / "test"
            if not test_dir.exists() and valid_dir.is_dir():
                shutil.copytree(valid_dir, test_dir)

            _report("training", 0.25, engine=eff_engine)
            cls_cls = getattr(rfdetr, "RFDETRNano", None) or getattr(rfdetr, "RFDETRBase")
            det = cls_cls()
            det.train(dataset_dir=str(ds_dir), epochs=max(1, int(epochs)), output_dir=str(work_root / "rfdetr_run"))
            export_dir = work_root / "rfdetr_export"
            export_dir.mkdir(parents=True, exist_ok=True)
            ret = det.export(output_dir=str(export_dir))
            if isinstance(ret, (str, Path)) and Path(ret).is_file():
                exported = Path(ret)
            else:
                onnx_candidates = sorted(export_dir.rglob("*.onnx"))
                if not onnx_candidates:
                    raise RuntimeError("RF-DETR export completed without writing an .onnx file")
                exported = onnx_candidates[0]
            shutil.copy2(exported, onnx_path)
            output_format = "rf-detr"
        else:
            import torch
            import ultralytics

            device_used = "mps" if (hasattr(torch.backends, "mps") and torch.backends.mps.is_available()) else "cpu"
            local_weight = SERVICE_MODELS_DIR / f"{eff_engine}.pt"
            weight_spec = str(local_weight) if local_weight.is_file() else f"{eff_engine}.pt"

            _report("loading-weights", 0.12, engine=eff_engine, device=device_used)
            model = ultralytics.YOLO(weight_spec)

            def _on_ep_end(trainer_obj: Any) -> None:
                cur_ep = int(getattr(trainer_obj, "epoch", 0)) + 1
                tot_ep = max(1, int(getattr(trainer_obj, "epochs", epochs)))
                _report(
                    "training",
                    0.15 + 0.65 * (cur_ep / tot_ep),
                    epoch=cur_ep,
                    totalEpochs=tot_ep,
                    engine=eff_engine,
                )

            if hasattr(model, "add_callback"):
                model.add_callback("on_fit_epoch_end", _on_ep_end)

            try:
                model.train(
                    data=str(data_yaml),
                    epochs=max(1, int(epochs)),
                    imgsz=eff_imgsz,
                    batch=min(8, max(2, export_info["trainImages"])),
                    device=device_used,
                    project=str(work_root / "runs"),
                    name="train",
                    exist_ok=True,
                    verbose=False,
                    plots=False,
                    workers=0,
                )
            except Exception:
                # Automatic CPU fallback if MPS raises on unsupported op
                device_used = "cpu"
                model.train(
                    data=str(data_yaml),
                    epochs=max(1, int(epochs)),
                    imgsz=eff_imgsz,
                    batch=min(8, max(2, export_info["trainImages"])),
                    device="cpu",
                    project=str(work_root / "runs"),
                    name="train",
                    exist_ok=True,
                    verbose=False,
                    plots=False,
                    workers=0,
                )

            _report("exporting-onnx", 0.84)
            best_pt = work_root / "runs" / "train" / "weights" / "best.pt"
            export_model = ultralytics.YOLO(str(best_pt)) if best_pt.is_file() else model
            export_kwargs: dict[str, Any] = {
                "format": "onnx",
                "imgsz": eff_imgsz,
                "opset": 17,
                "simplify": False,
                "dynamic": False,
            }
            # CRITICAL for Ultralytics >=8.4 YOLO26: `nms=False` is REQUIRED to preserve end2end [1, 300, 6/38] layout!
            if "26" in eff_engine:
                export_kwargs["nms"] = False
            exported_file = Path(str(export_model.export(**export_kwargs)))
            shutil.copy2(exported_file, onnx_path)
            # Inspect actual exported tensor shapes rather than guessing layout from engine name!
            from trainer.dataset_interop import inspect_onnx_contract_isolated

            try:
                contract = inspect_onnx_contract_isolated(onnx_path)
                output_format = str(contract.get("inferredOutputFormat") or ("yolo-e2e" if "26" in eff_engine else "yolo-v8"))
                if contract.get("hasMasks"):
                    has_masks = True
            except Exception:
                output_format = "yolo-e2e" if "26" in eff_engine else "yolo-v8"

            # Phase 6b (Optional): Export companion Apple Neural Engine `.mlpackage` when `coremltools`
            # is installed on macOS so `apple-vision-worker` can run the detector natively on ANE!
            if sys.platform == "darwin" and not has_masks and importlib.util.find_spec("coremltools") is not None:
                _report("exporting-coreml", 0.87)
                try:
                    coreml_exported = Path(
                        str(
                            export_model.export(
                                format="coreml",
                                imgsz=eff_imgsz,
                                nms=True,
                                half=True,
                            )
                        )
                    )
                    if coreml_exported.exists():
                        dest_mlpkg = out_dir / f"{slug}.mlpackage"
                        if dest_mlpkg.exists():
                            shutil.rmtree(dest_mlpkg, ignore_errors=True)
                        if coreml_exported.is_dir():
                            shutil.copytree(coreml_exported, dest_mlpkg)
                        else:
                            shutil.copy2(coreml_exported, dest_mlpkg)
                        coreml_path = dest_mlpkg
                except Exception:
                    # CoreML companion export is strictly optional; ONNX remains authoritative!
                    coreml_path = None

    # Held-out evaluation strictly on `eval_clip_ids` via CustomDetectorOnnxRunner!
    _report("evaluating", 0.90)
    eval_clip_list = split.eval_clip_ids
    gt_by_frame: dict[str, list[dict[str, Any]]] = {}
    pred_by_frame: dict[str, list[dict[str, Any]]] = {}
    latencies: list[float] = []
    provider_used = "CPUExecutionProvider"

    eval_entry = {
        "id": model_id,
        "onnxPath": str(onnx_path),
        "classes": classes,
        "inputSize": eff_imgsz,
        "outputFormat": output_format,
        "confThreshold": 0.2,
    }
    runner = CustomDetectorOnnxRunner(eval_entry)
    footage_dir = study_dir / "footage"

    for cid in eval_clip_list:
        cdir = footage_dir / cid
        bstate = load_boxes(cdir).get("boxes") or {}
        for fr in bstate.get("frames") or []:
            fname = str(fr.get("file") or "")
            ip = cdir / "keyframes" / fname
            if not ip.is_file():
                continue
            bgr = cv2.imread(str(ip), cv2.IMREAD_COLOR)
            if bgr is None:
                continue
            fkey = f"{cid}/{fname}"
            gt_by_frame[fkey] = list(fr.get("boxes") or [])
            res = runner.infer_bgr(bgr, conf=0.2)
            pred_by_frame[fkey] = list(res.get("objects") or [])
            if res.get("ok"):
                latencies.append(float(res.get("latencyMs") or 0.0))
                provider_used = str(res.get("provider") or provider_used)

    eval_metrics = compute_map50(gt_by_frame, pred_by_frame, classes)
    mean_ms = round(float(np.mean(latencies)), 2) if latencies else 0.0
    elapsed_sec = round(time.perf_counter() - t0, 2)
    size_bytes = onnx_path.stat().st_size if onnx_path.is_file() else 0

    meta: dict[str, Any] = {
        "schemaVersion": 1,
        "id": model_id,
        "slug": slug,
        "kind": "custom-detector",
        "modality": "objects",
        "name": model_name,
        "projectId": pid,
        "engine": eff_engine,
        "classes": classes,
        "inputSize": eff_imgsz,
        "outputFormat": output_format,
        "hasMasks": has_masks,
        "onnxPath": str(onnx_path),
        **({"coremlPath": str(coreml_path), "aneCoremlAvailable": True} if coreml_path is not None else {}),
        "metaPath": str(meta_path),
        "sizeBytes": size_bytes,
        "onnxSizeKb": round(size_bytes / 1024.0, 1),
        "device": device_used,
        "ortProvider": provider_used,
        "trainClipIds": split.train_clip_ids,
        "evalClipIds": split.eval_clip_ids,
        "boxesSha256ByClip": split.boxes_sha256_by_clip,
        "promotable": split.promotable,
        "promotableBlockers": split.promotable_blockers,
        "metrics": {
            "map50": eval_metrics["map50"],
            "perClass": eval_metrics["perClass"],
            "msPerFrame": mean_ms,
            "evalFrames": len(gt_by_frame),
            "durationSec": elapsed_sec,
        },
        "createdAtMs": int(time.time() * 1000),
    }
    meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    upsert_custom_model(meta, data_dir)

    # Record official `model-eval` run in the study on each held-out eval clip
    for cid in eval_clip_list:
        cdir = footage_dir / cid
        if cdir.is_dir():
            try:
                run_id = sanitize_slug(f"eval-{slug}", "eval-detector")[:72]
                trace_rows = [
                    {
                        "frame": fkey,
                        "objects": pred_by_frame.get(fkey) or [],
                        "modelId": model_id,
                    }
                    for fkey in sorted(gt_by_frame.keys())
                    if fkey.startswith(f"{cid}/")
                ]
                add_run(
                    cdir,
                    {
                        "id": run_id,
                        "kind": "model-eval",
                        "label": f"Gear 3 Eval: {model_name}",
                        "config": {
                            "modelId": model_id,
                            "engine": eff_engine,
                            "map50": eval_metrics["map50"],
                            "msPerFrame": mean_ms,
                            "promotable": split.promotable,
                            "boxesSha256": split.boxes_sha256_by_clip.get(cid),
                        },
                        "trace": trace_rows or [{"modelId": model_id, "map50": eval_metrics["map50"]}],
                    },
                )
            except Exception:
                pass

    _report("completed", 1.0, modelId=model_id, map50=eval_metrics["map50"])
    return {
        "ok": True,
        "modelId": model_id,
        "model": meta,
        "metrics": meta["metrics"],
    }
