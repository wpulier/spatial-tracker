"""Gear 2: Generic ONNX Runtime runner for custom few-shot crop/frame classifiers (`custom-fewshot:*`).

Executes strictly inside the `realtime` (`worker-onnx`) subprocess pool (or inproc test mode) —
never imported into the `:8770` Hub parent.

Supports classifying either the full frame or normalized crop ROIs (e.g. from upstream object
detections) with `CoreMLExecutionProvider` -> `CPUExecutionProvider` fallback.
"""
from __future__ import annotations

import json
from pathlib import Path
import time
from typing import Any

import cv2
import numpy as np


def _softmax(logits: np.ndarray) -> np.ndarray:
    shifted = logits - np.max(logits, axis=-1, keepdims=True)
    exps = np.exp(shifted)
    return exps / np.maximum(np.sum(exps, axis=-1, keepdims=True), 1e-8)


class CustomFewShotOnnxRunner:
    """Runs a Gear 2 `custom-fewshot:<slug>` ONNX image classifier via ONNX Runtime."""

    def __init__(self, entry: dict[str, Any]) -> None:
        self.entry = dict(entry)
        self.model_id = str(entry.get("id") or "custom-fewshot:unknown")
        self.onnx_path = Path(str(entry.get("onnxPath") or ""))
        self.meta_path = Path(str(entry.get("metaPath") or ""))

        meta = dict(entry)
        if self.meta_path.is_file():
            try:
                disk_meta = json.loads(self.meta_path.read_text(encoding="utf-8"))
                if isinstance(disk_meta, dict):
                    meta.update(disk_meta)
            except Exception:
                pass

        self.classes: list[str] = [str(c) for c in (meta.get("classes") or ["background"])]
        self.input_size: int = max(32, min(512, int(meta.get("inputSize") or 96)))
        self.default_conf: float = float(meta.get("confThreshold") or 0.45)
        self._session: Any = None
        self._input_name: str = "image"
        self._provider_used: str = "CPUExecutionProvider"
        self._load_error: str | None = None

    def _ensure_session(self) -> Any:
        if self._session is not None:
            return self._session
        if not self.onnx_path.is_file():
            self._load_error = f"ONNX file missing: {self.onnx_path}"
            return None
        try:
            import onnxruntime as ort

            avail = set(ort.get_available_providers())
            providers = [p for p in ("CoreMLExecutionProvider", "CPUExecutionProvider") if p in avail]
            if not providers:
                providers = ["CPUExecutionProvider"]
            sess_opts = ort.SessionOptions()
            sess_opts.intra_op_num_threads = 2
            sess = ort.InferenceSession(str(self.onnx_path), sess_options=sess_opts, providers=providers)
            self._session = sess
            self._input_name = sess.get_inputs()[0].name
            active = sess.get_providers()
            self._provider_used = active[0] if active else "CPUExecutionProvider"
            self._load_error = None
            return sess
        except Exception as exc:
            self._load_error = f"{type(exc).__name__}: {exc}"
            return None

    def _prep_crop(self, img_bgr: np.ndarray, bbox_norm: dict[str, float] | None = None) -> np.ndarray:
        h, w = img_bgr.shape[:2]
        if isinstance(bbox_norm, dict):
            x1 = max(0, min(w - 2, int(round(float(bbox_norm.get("x", 0.0)) * w))))
            y1 = max(0, min(h - 2, int(round(float(bbox_norm.get("y", 0.0)) * h))))
            x2 = max(x1 + 2, min(w, int(round((float(bbox_norm.get("x", 0.0)) + float(bbox_norm.get("w", 1.0))) * w))))
            y2 = max(y1 + 2, min(h, int(round((float(bbox_norm.get("y", 0.0)) + float(bbox_norm.get("h", 1.0))) * h))))
            crop = img_bgr[y1:y2, x1:x2]
        else:
            crop = img_bgr
        if crop.size == 0:
            crop = img_bgr
        rgb = cv2.cvtColor(
            cv2.resize(crop, (self.input_size, self.input_size), interpolation=cv2.INTER_AREA),
            cv2.COLOR_BGR2RGB,
        )
        chw = np.transpose(rgb.astype(np.float32) / 255.0, (2, 0, 1))
        return chw

    def classify_bgr(
        self,
        img_bgr: np.ndarray,
        *,
        bbox_norm: dict[str, float] | None = None,
        conf_threshold: float | None = None,
    ) -> dict[str, Any]:
        sess = self._ensure_session()
        if sess is None:
            return {"ok": False, "error": self._load_error or "ORT session unavailable"}
        t0 = time.perf_counter()
        tensor = self._prep_crop(img_bgr, bbox_norm)[None, :, :, :]
        logits = np.asarray(sess.run(None, {self._input_name: tensor})[0], dtype=np.float32)
        probs = _softmax(logits)[0]
        top_idx = int(np.argmax(probs))
        top_prob = float(probs[top_idx])
        top_class = self.classes[top_idx] if top_idx < len(self.classes) else f"class-{top_idx}"
        th = float(conf_threshold if conf_threshold is not None else self.default_conf)
        active_event = None if (top_class == "background" or top_prob < th) else top_class
        prob_map = {
            (self.classes[i] if i < len(self.classes) else f"class-{i}"): round(float(probs[i]), 4)
            for i in range(len(probs))
        }
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "ok": True,
            "modelId": self.model_id,
            "topClass": top_class,
            "confidence": round(top_prob, 4),
            "probs": prob_map,
            "activeEvent": active_event,
            "provider": self._provider_used,
            "latencyMs": latency_ms,
        }
