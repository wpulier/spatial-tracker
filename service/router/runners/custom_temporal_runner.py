"""Runtime ONNX runner for Gear 1 `custom-temporal:<id>` models inside `realtime` worker pool.

Maintains a per-model sliding feature ring buffer (`T` frames) using `temporal_features.py`
and evaluates the `<200 KB` 1D-TCN ONNX via `onnxruntime` (<1ms/frame), emitting
`{ topClass, confidence, probs, activeEvent, eventSeq }` under `customOutputs[modelId]`.
"""
from __future__ import annotations

from collections import deque
import json
from pathlib import Path
import time
from typing import Any

import numpy as np

from trainer.temporal_features import (
    TEMPORAL_FEATURE_DIMS,
    TemporalFeatureState,
    extract_temporal_frame_features,
)


class CustomTemporalOnnxRunner:
    def __init__(self, entry: dict[str, Any]) -> None:
        self.model_id = str(entry.get("id") or "")
        self.onnx_path = Path(str(entry.get("onnxPath") or ""))
        self.meta_path = Path(str(entry.get("metaPath") or ""))
        self._meta: dict[str, Any] = {}
        self._session: Any = None
        self._input_name: str = "features"
        self._feature_profile: str = str(entry.get("featureProfile") or "hand-v1")
        self._window_size: int = 24
        self._classes: list[str] = list(entry.get("classes") or ["idle"])
        self._mean: np.ndarray | None = None
        self._std: np.ndarray | None = None
        self._enter_thr: float = 0.65
        self._exit_thr: float = 0.40

        self._feat_state = TemporalFeatureState()
        self._ring: deque[np.ndarray] = deque(maxlen=self._window_size)
        self._active_event: str | None = None
        self._event_seq: int = 0
        self._load_meta()

    def _load_meta(self) -> None:
        if self.meta_path.is_file():
            try:
                doc = json.loads(self.meta_path.read_text(encoding="utf-8"))
                if isinstance(doc, dict):
                    self._meta = doc
                    self._feature_profile = str(doc.get("featureProfile") or self._feature_profile)
                    self._window_size = max(4, int(doc.get("windowSize") or 24))
                    self._ring = deque(maxlen=self._window_size)
                    if isinstance(doc.get("classes"), list) and doc["classes"]:
                        self._classes = [str(c) for c in doc["classes"]]
                    if isinstance(doc.get("mean"), list) and doc["mean"]:
                        self._mean = np.array(doc["mean"], dtype=np.float32)
                    if isinstance(doc.get("std"), list) and doc["std"]:
                        self._std = np.maximum(1e-4, np.array(doc["std"], dtype=np.float32))
                    thrs = doc.get("thresholds")
                    if isinstance(thrs, dict):
                        self._enter_thr = float(thrs.get("enter", 0.65))
                        self._exit_thr = float(thrs.get("exit", 0.40))
            except Exception:
                pass

    def is_available(self) -> bool:
        return self.onnx_path.is_file()

    def _ensure_session(self) -> bool:
        if self._session is not None:
            return True
        if not self.onnx_path.is_file():
            return False
        import onnxruntime as ort

        self._session = ort.InferenceSession(
            str(self.onnx_path),
            providers=["CPUExecutionProvider"],
        )
        self._input_name = self._session.get_inputs()[0].name
        return True

    def reset(self) -> None:
        self._feat_state = TemporalFeatureState()
        self._ring.clear()
        self._active_event = None

    def step_frame(self, frame: dict[str, Any]) -> dict[str, Any]:
        """Pushes one frame's perception payload and runs `<1ms` 1D-TCN ONNX inference."""
        t0 = time.perf_counter()
        if not self._ensure_session():
            return {
                "ok": False,
                "modelId": self.model_id,
                "topClass": "idle",
                "confidence": 0.0,
                "probs": {},
                "activeEvent": None,
                "eventSeq": self._event_seq,
            }

        vec = extract_temporal_frame_features(frame, self._feature_profile, self._feat_state)
        self._ring.append(vec)

        dim = TEMPORAL_FEATURE_DIMS[self._feature_profile]
        rows = list(self._ring)
        if len(rows) < self._window_size:
            # Causal left-padding with oldest frame [A, A, A, B] matching TS TemporalFeatureRing 1:1
            pad_row = rows[0] if rows else np.zeros(dim, dtype=np.float32)
            rows = [pad_row] * (self._window_size - len(rows)) + rows

        mat = np.stack(rows, axis=1).astype(np.float32)  # [D, T]
        if self._mean is not None and self._std is not None and len(self._mean) == dim:
            mat = (mat - self._mean[:, None]) / self._std[:, None]

        logits = self._session.run(None, {self._input_name: mat[None, :, :]})[0][0]
        shifted = logits - np.max(logits)
        exps = np.exp(shifted)
        probs_arr = exps / np.maximum(1e-8, np.sum(exps))

        top_idx = int(np.argmax(probs_arr))
        top_class = self._classes[top_idx] if top_idx < len(self._classes) else str(top_idx)
        confidence = float(probs_arr[top_idx])
        probs_map = {
            (self._classes[i] if i < len(self._classes) else str(i)): round(float(probs_arr[i]), 4)
            for i in range(len(probs_arr))
        }

        # Hysteresis event tracker
        if self._active_event is None:
            if top_class != "idle" and confidence >= self._enter_thr:
                self._active_event = top_class
                self._event_seq += 1
        else:
            cur_prob = probs_map.get(self._active_event, 0.0)
            if cur_prob < self._exit_thr:
                if top_class != "idle" and top_class != self._active_event and confidence >= self._enter_thr:
                    self._active_event = top_class
                    self._event_seq += 1
                else:
                    self._active_event = None

        dt_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        return {
            "ok": True,
            "modelId": self.model_id,
            "topClass": top_class,
            "confidence": round(confidence, 4),
            "probs": probs_map,
            "activeEvent": self._active_event,
            "eventSeq": self._event_seq,
            "latencyMs": dt_ms,
        }
