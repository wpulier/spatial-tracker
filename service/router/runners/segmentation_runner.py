"""Hair-Strand Video Alpha Matting & Fine-Grained Body-Part Segmentation Runners.

Supports:
- `backend:rvm`           : RobustVideoMatting (recurrent r1..r4 state, 60fps hair-strand alpha!)
- `backend:birefnet-lite` : High-res dichotomous matting ONNX
- `backend:sapiens-parts` : Meta Sapiens-0.3B 28-class body-part segmentation ONNX
"""
from __future__ import annotations

import base64
import os
from pathlib import Path
import threading
from typing import Any

from router.hub_logs import record_runner_load_error

SAPIENS_28_LABELS = [
    "background", "apparel", "face-neck", "hair", "left-foot", "left-hand",
    "left-lower-arm", "left-lower-leg", "left-shoe", "left-sock", "left-upper-arm",
    "left-upper-leg", "lower-clothing", "right-foot", "right-hand", "right-lower-arm",
    "right-lower-leg", "right-shoe", "right-sock", "right-upper-arm", "right-upper-leg",
    "torso", "upper-clothing", "lower-lip", "upper-lip", "lower-teeth", "upper-teeth", "tongue",
]


class SegmentationRunner:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._sessions: dict[str, Any] = {}
        self._failed: set[str] = set()
        # Recurrent hidden states for RobustVideoMatting (r1, r2, r3, r4)
        self._rvm_rec: list[Any] | None = None
        self._rvm_shape_key: tuple[int, int, float, str] | None = None
        self._prev_alpha: Any = None
        self._last_binary_planes: list[tuple[dict[str, Any], bytes]] = []

    def _get_session(self, filename: str) -> Any:
        if filename in self._failed:
            return None
        sess = self._sessions.get(filename)
        if sess is not None:
            return sess
        path = self.models_dir / filename
        if not path.is_file():
            return None
        with self._lock:
            if filename in self._sessions:
                return self._sessions[filename]
            try:
                import onnxruntime as ort

                so = ort.SessionOptions()
                so.intra_op_num_threads = min(8, max(4, (os.cpu_count() or 8) // 2))
                sess = ort.InferenceSession(str(path), sess_options=so, providers=["CPUExecutionProvider"])
                self._sessions[filename] = sess
                return sess
            except Exception as exc:
                self._failed.add(filename)
                record_runner_load_error("SegmentationRunner", filename, exc)
                return None

    def run_rvm(
        self,
        img_bgr: Any,
        *,
        downsample_ratio: float = 0.5,
        include_fgr: bool = False,
        emit_binary: bool = False,
    ) -> dict[str, Any] | None:
        """Runs RobustVideoMatting ONNX with recurrent temporal memory for silky hair-level alpha."""
        self._last_binary_planes = []
        sess = self._get_session("rvm_mobilenetv3_fp32.onnx") or self._get_session("rvm_mobilenetv3_fp16.onnx")
        if sess is None:
            return None
        import cv2
        import numpy as np

        in_w, in_h = 384, 216
        rgb = cv2.cvtColor(cv2.resize(img_bgr, (in_w, in_h), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
        src = np.transpose(rgb.astype(np.float32) / 255.0, (2, 0, 1))[None, ...]
        dtype = np.float16 if "float16" in str(sess.get_inputs()[0].type) else np.float32
        src = src.astype(dtype)

        eff_ds = max(0.2, min(0.75, float(downsample_ratio)))
        shape_key = (in_w, in_h, round(eff_ds, 3), str(dtype))
        if self._rvm_rec is None or self._rvm_shape_key != shape_key:
            self._rvm_rec = [np.zeros((1, 1, 1, 1), dtype=dtype) for _ in range(4)]
            self._rvm_shape_key = shape_key

        downsample = np.array([eff_ds], dtype=np.float32)
        feed: dict[str, Any] = {
            sess.get_inputs()[0].name: src,
            sess.get_inputs()[1].name: self._rvm_rec[0],
            sess.get_inputs()[2].name: self._rvm_rec[1],
            sess.get_inputs()[3].name: self._rvm_rec[2],
            sess.get_inputs()[4].name: self._rvm_rec[3],
        }
        if len(sess.get_inputs()) >= 6:
            feed[sess.get_inputs()[5].name] = downsample

        outs = sess.run(None, feed)
        pha = np.squeeze(outs[1]).astype(np.float32)
        if len(outs) >= 6:
            self._rvm_rec = [outs[2], outs[3], outs[4], outs[5]]

        if emit_binary:
            pha_hq = np.clip(np.round(np.clip(pha, 0.0, 1.0) * 255.0), 0, 255).astype(np.uint8)
            hq_h, hq_w = pha_hq.shape[:2]
            self._last_binary_planes.append(
                (
                    {
                        "kind": "segAlpha",
                        "width": int(hq_w),
                        "height": int(hq_h),
                        "format": "r8",
                        "engineId": "backend:rvm",
                        "meta": {"isAlphaMatte": True},
                    },
                    np.ascontiguousarray(pha_hq).tobytes(),
                )
            )

        small = cv2.resize(np.clip(pha, 0.0, 1.0), (128, 72), interpolation=cv2.INTER_AREA)
        grid = np.clip(np.round(small * 255.0), 0, 255).astype(np.uint8)
        fg = int(np.count_nonzero(grid > 96))
        soft_px = int(np.count_nonzero((grid > 15) & (grid < 240)))
        soft_frac = round(soft_px / float(grid.size), 4)
        motion_delta = 0.0
        if self._prev_alpha is not None and self._prev_alpha.shape == small.shape:
            motion_delta = round(float(np.mean(np.abs(small - self._prev_alpha))), 4)
        self._prev_alpha = small.copy()

        fgr_b64: str | None = None
        if include_fgr and len(outs) >= 1 and outs[0] is not None:
            try:
                fgr = np.squeeze(outs[0]).astype(np.float32)
                if fgr.ndim == 3 and fgr.shape[0] == 3:
                    fgr = np.transpose(fgr, (1, 2, 0))
                fgr_u8 = np.clip(np.round(fgr * 255.0), 0, 255).astype(np.uint8)
                if emit_binary:
                    fh, fw = fgr_u8.shape[:2]
                    self._last_binary_planes.append(
                        (
                            {
                                "kind": "segFgr",
                                "width": int(fw),
                                "height": int(fh),
                                "format": "rgb8",
                                "engineId": "backend:rvm",
                            },
                            np.ascontiguousarray(fgr_u8).tobytes(),
                        )
                    )
                fgr_bgr = cv2.cvtColor(cv2.resize(fgr_u8, (128, 72), interpolation=cv2.INTER_AREA), cv2.COLOR_RGB2BGR)
                ok_enc, buf = cv2.imencode(".jpg", fgr_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 76])
                if ok_enc:
                    fgr_b64 = base64.b64encode(buf.tobytes()).decode("ascii")
            except Exception:
                fgr_b64 = None

        out_seg: dict[str, Any] = {
            "width": 128,
            "height": 72,
            "gridBase64": base64.b64encode(grid.tobytes()).decode("ascii"),
            "instanceCount": 1 if fg > 30 else 0,
            "coverage": round(fg / float(grid.size), 4),
            "isAlphaMatte": True,
            "softAlphaFraction": soft_frac,
            "motionEnergyDelta": motion_delta,
            "engineId": "backend:rvm",
        }
        if fgr_b64 is not None:
            out_seg["foregroundRgbBase64"] = fgr_b64
        return out_seg

    def run_birefnet(self, img_bgr: Any) -> dict[str, Any] | None:
        """Runs BiRefNet-lite ONNX for razor-sharp general dichotomous matting."""
        sess = self._get_session("birefnet-lite.onnx")
        if sess is None:
            return None
        import cv2
        import numpy as np

        inp = sess.get_inputs()[0]
        side = 512
        if len(inp.shape) == 4 and isinstance(inp.shape[2], int) and inp.shape[2] >= 256:
            side = int(inp.shape[2])
        rgb = cv2.cvtColor(cv2.resize(img_bgr, (side, side)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        rgb = (rgb - np.array([0.485, 0.456, 0.406], dtype=np.float32)) / np.array([0.229, 0.224, 0.225], dtype=np.float32)
        tensor = np.transpose(rgb, (2, 0, 1))[None, ...]
        out = sess.run(None, {inp.name: tensor})[0]
        raw = np.squeeze(out).astype(np.float32)
        if raw.ndim != 2:
            return None
        # Sigmoid if logits
        if raw.min() < -0.1 or raw.max() > 1.1:
            raw = 1.0 / (1.0 + np.exp(-np.clip(raw, -20.0, 20.0)))
        small = cv2.resize(np.clip(raw, 0.0, 1.0), (128, 72), interpolation=cv2.INTER_AREA)
        grid = np.clip(np.round(small * 255.0), 0, 255).astype(np.uint8)
        fg = int(np.count_nonzero(grid > 96))
        return {
            "width": 128,
            "height": 72,
            "gridBase64": base64.b64encode(grid.tobytes()).decode("ascii"),
            "instanceCount": 1 if fg > 30 else 0,
            "coverage": round(fg / float(grid.size), 4),
            "isAlphaMatte": True,
            "engineId": "backend:birefnet-lite",
        }

    def run_sapiens_parts(self, img_bgr: Any) -> dict[str, Any] | None:
        """Runs Meta Sapiens-0.3B 28-class body-part segmentation ONNX."""
        sess = self._get_session("sapiens-0.3b-seg.onnx")
        if sess is None:
            return None
        import cv2
        import numpy as np

        inp = sess.get_inputs()[0]
        side_h = int(inp.shape[2]) if len(inp.shape) == 4 and isinstance(inp.shape[2], int) else 512
        side_w = int(inp.shape[3]) if len(inp.shape) == 4 and isinstance(inp.shape[3], int) else 512
        rgb = cv2.cvtColor(cv2.resize(img_bgr, (side_w, side_h)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        tensor = np.transpose(rgb, (2, 0, 1))[None, ...]
        logits = sess.run(None, {inp.name: tensor})[0]
        cls_map = np.argmax(np.squeeze(logits), axis=0).astype(np.uint8)
        small = cv2.resize(cls_map, (96, 54), interpolation=cv2.INTER_NEAREST)
        return {
            "width": 96,
            "height": 54,
            "classMapBase64": base64.b64encode(small.tobytes()).decode("ascii"),
            "classLabels": SAPIENS_28_LABELS,
            "engineId": "backend:sapiens-parts",
        }

    def unload(self) -> None:
        with self._lock:
            self._sessions.clear()
            self._rvm_rec = None
            self._prev_alpha = None
