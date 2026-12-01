"""Optional Causal 3D Skeleton Action Classifier Runner (SkateFormer / InfoGCN ONNX).

Strict Zero-Trust Contract:
- Reports `available: False` until `models/skateformer_online.onnx` is installed.
- Consumes a rolling causal window `(T=32, V=25, C=3)` of root-relative 3D skeleton joints
  and returns top predicted action label + softmax confidence (<5ms on CoreML / CPU EP).
"""
from __future__ import annotations

import math
from pathlib import Path
import threading
from typing import Any


NTU_ACTION_LABELS: tuple[str, ...] = (
    "drink water", "eat meal", "brush teeth", "brush hair", "drop", "pick up",
    "throw", "sit down", "stand up", "clapping", "reading", "writing",
    "tear up paper", "put on jacket", "take off jacket", "put on shoe",
    "take off shoe", "put on glasses", "take off glasses", "put on hat",
    "take off hat", "cheer up", "hand waving", "kicking", "reach into pocket",
    "hopping", "jump up", "phone call", "play with phone", "typing",
    "pointing", "taking a selfie", "check time", "rub two hands", "nod head",
    "shake head", "wipe face", "salute", "put palms together", "cross hands",
    "sneeze/cough", "staggering", "falling down", "headache", "chest pain",
    "back pain", "neck pain", "nausea", "fan self", "punch/slap",
    "kicking person", "pushing", "pat on back", "point finger", "hugging",
    "giving object", "touch pocket", "shaking hands", "walking towards", "walking apart",
)


class SkeletonActionRunner:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._sess: Any = None
        self._provider: str = "CPUExecutionProvider"

    def available(self) -> bool:
        return (self.models_dir / "skateformer_online.onnx").is_file()

    def _ensure_session(self) -> Any:
        if self._sess is not None:
            return self._sess
        with self._lock:
            if self._sess is not None:
                return self._sess
            p = self.models_dir / "skateformer_online.onnx"
            if not p.is_file():
                return None
            import onnxruntime as ort

            so = ort.SessionOptions()
            so.intra_op_num_threads = 4
            avail = ort.get_available_providers()
            provs: list[Any] = (
                ["CoreMLExecutionProvider", "CPUExecutionProvider"]
                if "CoreMLExecutionProvider" in avail
                else ["CPUExecutionProvider"]
            )
            self._sess = ort.InferenceSession(str(p), sess_options=so, providers=provs)
            used = self._sess.get_providers()
            self._provider = used[0] if used else "CPUExecutionProvider"
            return self._sess

    def classify_window(self, joints_t_v_3: list[list[list[float]]]) -> dict[str, Any] | None:
        sess = self._ensure_session()
        if sess is None or not joints_t_v_3:
            return None
        import numpy as np

        arr = np.asarray(joints_t_v_3, dtype=np.float32)  # (T, V, 3)
        if arr.ndim != 3 or arr.shape[2] != 3:
            return None
        # Standard SkateFormer / GCN tensor layout: (1, 3, T, V, 1)
        x = np.transpose(arr, (2, 0, 1))[None, ..., None]
        in_name = sess.get_inputs()[0].name
        logits = sess.run(None, {in_name: x})[0].reshape(-1)
        if logits.size == 0:
            return None
        max_v = float(np.max(logits))
        exps = [math.exp(float(v) - max_v) for v in logits]
        s = sum(exps) or 1.0
        probs = [e / s for e in exps]
        best_idx = max(range(len(probs)), key=lambda i: probs[i])
        label = NTU_ACTION_LABELS[best_idx] if best_idx < len(NTU_ACTION_LABELS) else f"action-{best_idx}"
        return {
            "label": label,
            "confidence": round(probs[best_idx], 4),
            "engineId": "backend:skateformer-online",
            "provider": self._provider,
        }

    def unload(self) -> None:
        with self._lock:
            self._sess = None
