"""Generic Custom ONNX Object Detector Runner (`CustomDetectorOnnxRunner`).

Executes inside the isolated `realtime` ML worker pool (`ml_worker.py`) via ONNX Runtime
(`CoreMLExecutionProvider` -> `CPUExecutionProvider` fallback on macOS).

Supports 3 standard detector output contracts:
  - `yolo-e2e` : `[1, N, 6]` or `[N, 6]` NMS-free `[x1, y1, x2, y2, score, cls]` (YOLO26)
  - `yolo-v8`  : `[1, 4+C, N]` or `[1, N, 4+C]` `[cx, cy, w, h, cls_scores...]` + class-aware NMS
  - `rf-detr`  : dual outputs `pred_boxes [1, N, 4]` (norm cxcywh) + `pred_logits [1, N, C]`
"""
from __future__ import annotations

from pathlib import Path
import sys
import threading
import time
from typing import Any

import cv2
import numpy as np


def letterbox_bgr(img_bgr: np.ndarray, target_size: int = 640) -> tuple[np.ndarray, dict[str, float]]:
    """Resizes & pads BGR image into a square `(target_size, target_size)` NCHW float32 tensor in `[0, 1]`."""
    orig_h, orig_w = img_bgr.shape[:2]
    side = max(64, int(target_size))
    scale = min(float(side) / max(1.0, float(orig_w)), float(side) / max(1.0, float(orig_h)))
    new_w = max(1, int(round(orig_w * scale)))
    new_h = max(1, int(round(orig_h * scale)))
    pad_x = (side - new_w) // 2
    pad_y = (side - new_h) // 2

    resized = cv2.resize(img_bgr, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
    canvas = np.full((side, side, 3), 114, dtype=np.uint8)
    canvas[pad_y : pad_y + new_h, pad_x : pad_x + new_w] = resized
    rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    tensor = np.transpose(rgb, (2, 0, 1))[None, ...].astype(np.float32)
    meta = {
        "scale": float(scale),
        "padX": float(pad_x),
        "padY": float(pad_y),
        "origW": float(orig_w),
        "origH": float(orig_h),
        "targetSize": float(side),
    }
    return tensor, meta


def _unmap_xyxy_to_norm(
    x1: float,
    y1: float,
    x2: float,
    y2: float,
    meta: dict[str, float],
) -> dict[str, float] | None:
    scale = max(1e-6, meta["scale"])
    pad_x = meta["padX"]
    pad_y = meta["padY"]
    orig_w = max(1.0, meta["origW"])
    orig_h = max(1.0, meta["origH"])

    ox1 = max(0.0, min(orig_w, (x1 - pad_x) / scale))
    oy1 = max(0.0, min(orig_h, (y1 - pad_y) / scale))
    ox2 = max(0.0, min(orig_w, (x2 - pad_x) / scale))
    oy2 = max(0.0, min(orig_h, (y2 - pad_y) / scale))
    if ox2 <= ox1 + 1.0 or oy2 <= oy1 + 1.0:
        return None
    nx = max(0.0, min(1.0, ox1 / orig_w))
    ny = max(0.0, min(1.0, oy1 / orig_h))
    nw = max(0.005, min(1.0 - nx, (ox2 - ox1) / orig_w))
    nh = max(0.005, min(1.0 - ny, (oy2 - oy1) / orig_h))
    return {"x": round(nx, 4), "y": round(ny, 4), "w": round(nw, 4), "h": round(nh, 4)}


def nms_numpy(
    boxes_xyxy: np.ndarray,
    scores: np.ndarray,
    cls_ids: np.ndarray,
    iou_thresh: float = 0.45,
    max_det: int = 32,
) -> list[int]:
    """Class-aware pure-numpy greedy Non-Maximum Suppression."""
    if len(scores) == 0:
        return []
    order = np.argsort(-scores)
    keep: list[int] = []
    while len(order) > 0 and len(keep) < max_det:
        i = int(order[0])
        keep.append(i)
        if len(order) == 1:
            break
        rest = order[1:]
        same_cls = cls_ids[rest] == cls_ids[i]
        xx1 = np.maximum(boxes_xyxy[i, 0], boxes_xyxy[rest, 0])
        yy1 = np.maximum(boxes_xyxy[i, 1], boxes_xyxy[rest, 1])
        xx2 = np.minimum(boxes_xyxy[i, 2], boxes_xyxy[rest, 2])
        yy2 = np.minimum(boxes_xyxy[i, 3], boxes_xyxy[rest, 3])
        inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
        area_i = max(0.0, boxes_xyxy[i, 2] - boxes_xyxy[i, 0]) * max(0.0, boxes_xyxy[i, 3] - boxes_xyxy[i, 1])
        area_r = np.maximum(0.0, boxes_xyxy[rest, 2] - boxes_xyxy[rest, 0]) * np.maximum(
            0.0, boxes_xyxy[rest, 3] - boxes_xyxy[rest, 1]
        )
        iou = inter / np.maximum(1e-6, area_i + area_r - inter)
        suppress = same_cls & (iou > iou_thresh)
        order = rest[~suppress]
    return keep


def decode_detector_outputs(
    raw_outputs: list[np.ndarray],
    *,
    output_format: str,
    classes: list[str],
    letterbox_meta: dict[str, float],
    conf_thresh: float = 0.25,
    iou_thresh: float = 0.45,
    engine_id: str = "custom-detector",
    max_det: int = 32,
) -> list[dict[str, Any]]:
    """Decodes ONNX detector tensors into standard normalized `SpatialObject[]`."""
    if not raw_outputs:
        return []
    fmt = (output_format or "yolo-e2e").strip().lower()
    side = float(letterbox_meta.get("targetSize") or 640.0)
    objs: list[dict[str, Any]] = []

    if fmt == "rf-detr" and len(raw_outputs) >= 2:
        # Convention: boxes [1, N, 4] (norm cx, cy, w, h) & logits [1, N, C]
        # Strip ONLY batch axis 0 (never np.squeeze, which collapses N=1 queries to 1D!)
        a0 = np.asarray(raw_outputs[0], dtype=np.float32)
        a1 = np.asarray(raw_outputs[1], dtype=np.float32)
        if a0.ndim == 3 and a0.shape[0] == 1:
            a0 = a0[0]
        if a1.ndim == 3 and a1.shape[0] == 1:
            a1 = a1[0]
        if a0.ndim == 2 and a0.shape[-1] == 4:
            boxes_raw, logits_raw = a0, a1
        else:
            boxes_raw, logits_raw = a1, a0
        if boxes_raw.ndim != 2 or logits_raw.ndim != 2:
            return []
        probs = 1.0 / (1.0 + np.exp(-np.clip(logits_raw.astype(np.float32), -20.0, 20.0)))
        best_cls = np.argmax(probs, axis=-1)
        best_sc = np.max(probs, axis=-1)
        order = np.argsort(-best_sc)
        for bi, idx in enumerate(order[:max_det]):
            sc = float(best_sc[idx])
            if sc < conf_thresh:
                break
            cx, cy, bw, bh = [float(v) for v in boxes_raw[idx, :4]]
            x1 = (cx - bw * 0.5) * side
            y1 = (cy - bh * 0.5) * side
            x2 = (cx + bw * 0.5) * side
            y2 = (cy + bh * 0.5) * side
            bb = _unmap_xyxy_to_norm(x1, y1, x2, y2, letterbox_meta)
            if bb is None:
                continue
            cid = int(best_cls[idx])
            lbl = classes[cid] if 0 <= cid < len(classes) else f"class-{cid}"
            objs.append(
                {
                    "trackId": f"cdet-{cid}-{bi}",
                    "label": lbl,
                    "score": round(sc, 4),
                    "bbox": bb,
                    "promptSource": "closed-set",
                    "engineId": engine_id,
                }
            )
        return objs

    arr = np.asarray(raw_outputs[0], dtype=np.float32)
    if arr.ndim == 3 and arr.shape[0] == 1:
        arr = arr[0]
    if arr.ndim != 2 or arr.size == 0:
        return []

    # Auto-detect `yolo-e2e` ([N, 6]) vs `yolo-v8` ([4+C, N] or [N, 4+C])
    if fmt == "yolo-e2e" or (fmt == "auto" and arr.shape[-1] == 6):
        if arr.shape[-1] < 6:
            return []
        # Detect whether coords are normalized [0..1] or letterbox pixel coords [0..side]
        max_coord = float(np.max(arr[:, :4])) if len(arr) > 0 else 0.0
        coord_scale = side if max_coord <= 1.5 else 1.0
        order = np.argsort(-arr[:, 4])
        for bi, idx in enumerate(order[:max_det]):
            row = arr[idx]
            sc = float(row[4])
            if sc < conf_thresh:
                continue
            x1, y1, x2, y2 = [float(v) * coord_scale for v in row[:4]]
            bb = _unmap_xyxy_to_norm(x1, y1, x2, y2, letterbox_meta)
            if bb is None:
                continue
            cid = int(round(float(row[5])))
            lbl = classes[cid] if 0 <= cid < len(classes) else f"class-{cid}"
            objs.append(
                {
                    "trackId": f"cdet-{cid}-{bi}",
                    "label": lbl,
                    "score": round(sc, 4),
                    "bbox": bb,
                    "promptSource": "closed-set",
                    "engineId": engine_id,
                }
            )
        return objs

    # `yolo-v8` / `yolo11` format: usually `[4 + C, N]`; transpose to `[N, 4 + C]`
    num_cls = max(1, len(classes))
    if arr.shape[0] == 4 + num_cls and arr.shape[1] != 4 + num_cls:
        preds = arr.T
    elif arr.shape[1] == 4 + num_cls:
        preds = arr
    elif arr.shape[0] < arr.shape[1] and arr.shape[0] >= 5:
        preds = arr.T
    else:
        preds = arr

    if preds.shape[1] < 5:
        return []
    cls_scores = preds[:, 4:]
    cls_ids = np.argmax(cls_scores, axis=1)
    scores = cls_scores[np.arange(len(preds)), cls_ids]
    mask = scores >= conf_thresh
    if not np.any(mask):
        return []
    preds = preds[mask]
    scores = scores[mask]
    cls_ids = cls_ids[mask]

    cx = preds[:, 0]
    cy = preds[:, 1]
    bw = preds[:, 2]
    bh = preds[:, 3]
    coord_scale = side if float(np.max(preds[:, :4])) <= 1.5 else 1.0
    xyxy = np.stack(
        [
            (cx - bw * 0.5) * coord_scale,
            (cy - bh * 0.5) * coord_scale,
            (cx + bw * 0.5) * coord_scale,
            (cy + bh * 0.5) * coord_scale,
        ],
        axis=1,
    )
    keep = nms_numpy(xyxy, scores, cls_ids, iou_thresh=iou_thresh, max_det=max_det)
    for bi, idx in enumerate(keep):
        bb = _unmap_xyxy_to_norm(
            float(xyxy[idx, 0]),
            float(xyxy[idx, 1]),
            float(xyxy[idx, 2]),
            float(xyxy[idx, 3]),
            letterbox_meta,
        )
        if bb is None:
            continue
        cid = int(cls_ids[idx])
        lbl = classes[cid] if 0 <= cid < len(classes) else f"class-{cid}"
        objs.append(
            {
                "trackId": f"cdet-{cid}-{bi}",
                "label": lbl,
                "score": round(float(scores[idx]), 4),
                "bbox": bb,
                "promptSource": "closed-set",
                "engineId": engine_id,
            }
        )
    return objs


class CustomDetectorOnnxRunner:
    """Executes a registered `custom-detector:<id>` ONNX model using ORT (`CoreMLExecutionProvider` -> CPU)."""

    def __init__(self, entry: dict[str, Any]) -> None:
        self.entry = dict(entry)
        self.model_id = str(entry.get("id") or "custom-detector")
        self.onnx_path = Path(str(entry.get("onnxPath") or ""))
        self.classes = [str(c) for c in (entry.get("classes") or [])]
        self.input_size = int(entry.get("inputSize") or 640)
        self.output_format = str(entry.get("outputFormat") or "yolo-e2e")
        self.default_conf = float(entry.get("confThreshold") or 0.25)
        self._lock = threading.Lock()
        self._sess: Any = None
        self._input_name: str = "images"
        self._provider_used: str = "CPUExecutionProvider"
        self._load_error: str | None = None

    def _ensure_session(self) -> Any:
        if self._sess is not None:
            return self._sess
        if not self.onnx_path.is_file():
            self._load_error = f"ONNX file missing: {self.onnx_path}"
            return None
        with self._lock:
            if self._sess is not None:
                return self._sess
            try:
                import onnxruntime as ort

                avail = set(ort.get_available_providers())
                preferred: list[str] = []
                if sys.platform == "darwin" and "CoreMLExecutionProvider" in avail:
                    preferred.append("CoreMLExecutionProvider")
                preferred.append("CPUExecutionProvider")

                so = ort.SessionOptions()
                so.intra_op_num_threads = 4
                try:
                    sess = ort.InferenceSession(str(self.onnx_path), sess_options=so, providers=preferred)
                except Exception:
                    sess = ort.InferenceSession(
                        str(self.onnx_path),
                        sess_options=so,
                        providers=["CPUExecutionProvider"],
                    )
                inp = sess.get_inputs()[0]
                self._input_name = inp.name
                if len(inp.shape) == 4 and isinstance(inp.shape[2], int) and inp.shape[2] >= 64:
                    self.input_size = int(inp.shape[2])
                active_provs = sess.get_providers()
                self._provider_used = active_provs[0] if active_provs else "CPUExecutionProvider"
                self._sess = sess
                return sess
            except Exception as exc:
                self._load_error = f"{type(exc).__name__}: {exc}"
                return None

    def infer_bgr(self, img_bgr: np.ndarray, *, conf: float | None = None) -> dict[str, Any]:
        sess = self._ensure_session()
        if sess is None:
            return {"ok": False, "error": self._load_error or "Detector session unavailable", "objects": []}
        t0 = time.perf_counter()
        tensor, lb_meta = letterbox_bgr(img_bgr, self.input_size)
        raw_outs = sess.run(None, {self._input_name: tensor})
        objs = decode_detector_outputs(
            [np.asarray(o) for o in raw_outs],
            output_format=self.output_format,
            classes=self.classes,
            letterbox_meta=lb_meta,
            conf_thresh=self.default_conf if conf is None else float(conf),
            engine_id=self.model_id,
        )
        dt_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "ok": True,
            "objects": objs,
            "latencyMs": dt_ms,
            "provider": self._provider_used,
            "engineId": self.model_id,
        }
