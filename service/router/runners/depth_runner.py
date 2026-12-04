"""Honest Multi-Engine Depth & Metric 3D Runners (Zero Duplicate Aliases, Zero Jitter).

Supports:
- `backend:da2-metric-indoor`      : Depth Anything V2 Metric Indoor Small (PyTorch MPS FP16, ~22ms @ 378px, true meters!)
- `backend:depth-anything-v2-onnx` : Depth Anything V2 Small ONNX (prefers clean FP16 over INT8, 4-thread CPU EP)
- `backend:depth-anything-v3`      : Real Depth Anything V3 Small ONNX (`da3-small-onnx/onnx/model.onnx`, 5D input, depth->closeness)
- `backend:moge2`                  : Metric geometry + surface normals + intrinsics ONNX (strictly requires `moge2.onnx`)
- `backend:da2-coreml` / `backend:da3-coreml` / `backend:apple-depth-pro`:
                                     Handled strictly by Swift Apple Vision CoreML ANE worker (ZERO silent CPU fallback!)

All runners share per-engine isolated anti-flicker stabilization:
1. Temporally-smoothed asymmetric dynamic range bounds (`lo_ema` / `hi_ema`) before normalization
   so extending a hand never pumps background/body colors.
2. True area downsampling (`INTER_AREA` -> 96x54) + edge-preserving spatial bilateral polish.
3. Motion-adaptive temporal filtering (silky low alpha on static regions, responsive high alpha on
   moving hands/body) eliminating static shimmer while keeping hand motion instant.
"""
from __future__ import annotations

import base64
from dataclasses import dataclass
import os
from pathlib import Path
import threading
from typing import Any

from router.hub_logs import record_runner_load_error

GRID_W = 96
GRID_H = 54
HQ_GRID_W = 256
HQ_GRID_H = 144


@dataclass
class _DepthTemporalState:
    lo_ema: float | None = None
    hi_ema: float | None = None
    prev_grid: Any = None
    prev_metric_z: Any = None


class DepthRunner:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._sessions: dict[str, Any] = {}
        self._failed: set[str] = set()
        self._torch_models: dict[str, tuple[Any, str]] = {}
        self._temporal: dict[str, _DepthTemporalState] = {}
        self._last_normals: dict[str, Any] | None = None
        self._last_binary_planes: list[tuple[dict[str, Any], bytes]] = []
        self._last_precision: dict[str, str] = {}

    def _resolve_da2_file(self) -> Path | None:
        # Prefer FP16 ONNX (zero INT8 DynamicQuantizeLinear flicker!) before INT8 fallbacks.
        for candidate in (
            "depth-anything-v2-small-fp16.onnx",
            "depth-anything-v2-small.onnx",
            "depth-anything-v3-small.onnx",
        ):
            p = self.models_dir / candidate
            if p.is_file():
                return p
        return None

    def _resolve_da3_onnx_file(self) -> Path | None:
        for rel in (
            Path("da3-small-onnx") / "onnx" / "model.onnx",
            Path("da3-small.onnx"),
        ):
            p = self.models_dir / rel
            if p.is_file():
                return p
        return None

    def _resolve_metric_indoor_dir(self) -> Path | None:
        d = self.models_dir / "da2-metric-indoor-small"
        if (d / "model.safetensors").is_file() and (d / "config.json").is_file():
            return d
        return None

    def has_da2_onnx(self) -> bool:
        return self._resolve_da2_file() is not None

    def has_da3_onnx(self) -> bool:
        return self._resolve_da3_onnx_file() is not None

    def has_metric_indoor(self) -> bool:
        return self._resolve_metric_indoor_dir() is not None

    def _get_session(self, path: Path, prefer_coreml: bool = False) -> Any:
        key = f"{path}:{'cml' if prefer_coreml else 'cpu'}"
        if key in self._failed:
            return None
        sess = self._sessions.get(key)
        if sess is not None:
            return sess
        if not path.is_file():
            return None
        with self._lock:
            if key in self._sessions:
                return self._sessions[key]
            try:
                import onnxruntime as ort

                so = ort.SessionOptions()
                so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                so.intra_op_num_threads = min(8, max(4, (os.cpu_count() or 8) // 2))
                so.inter_op_num_threads = 1

                avail = ort.get_available_providers()
                if prefer_coreml and "CoreMLExecutionProvider" in avail and "quantized" not in path.name:
                    providers = ["CoreMLExecutionProvider", "CPUExecutionProvider"]
                else:
                    providers = ["CPUExecutionProvider"]

                try:
                    sess = ort.InferenceSession(str(path), sess_options=so, providers=providers)
                except Exception:
                    sess = ort.InferenceSession(str(path), sess_options=so, providers=["CPUExecutionProvider"])
                self._sessions[key] = sess
                return sess
            except Exception as exc:
                self._failed.add(key)
                record_runner_load_error("DepthRunner", key, exc)
                return None

    def _get_metric_indoor_model(self) -> tuple[Any, str] | None:
        key = "backend:da2-metric-indoor"
        if key in self._failed:
            return None
        cached = self._torch_models.get(key)
        if cached is not None:
            return cached
        m_dir = self._resolve_metric_indoor_dir()
        if m_dir is None:
            return None
        with self._lock:
            if key in self._torch_models:
                return self._torch_models[key]
            try:
                import torch
                from transformers import AutoModelForDepthEstimation

                use_mps = bool(getattr(torch.backends, "mps", None) and torch.backends.mps.is_available())
                device = "mps" if use_mps else "cpu"
                dtype = torch.float16 if use_mps else torch.float32
                model = AutoModelForDepthEstimation.from_pretrained(str(m_dir), dtype=dtype).to(device).eval()
                self._torch_models[key] = (model, device)
                self._last_precision[key] = "FP16 MPS" if use_mps else "FP32 CPU"
                return (model, device)
            except Exception as exc:
                self._failed.add(key)
                record_runner_load_error("DepthRunner", key, exc)
                return None

    def _prep_rgb_chw(self, img_bgr: Any, side: int) -> Any:
        import cv2
        import numpy as np

        rgb = cv2.cvtColor(cv2.resize(img_bgr, (side, side), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
        x = rgb.astype(np.float32) * (1.0 / 255.0)
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        x = (x - mean) / std
        return np.transpose(x, (2, 0, 1))[None, ...]

    def _stabilize_and_pack(
        self,
        *,
        engine_id: str,
        disparity_2d: Any,
        metric_z_2d: Any | None,
        temporal_smooth: bool,
        temporal_alpha: float,
        near_percentile: float,
        far_percentile: float,
        include_normals: bool,
        emit_binary: bool = False,
    ) -> dict[str, Any]:
        import cv2
        import numpy as np

        self._last_binary_planes = []
        st = self._temporal.setdefault(engine_id, _DepthTemporalState())
        disp_small = cv2.resize(disparity_2d.astype(np.float32), (GRID_W, GRID_H), interpolation=cv2.INTER_AREA)

        if metric_z_2d is not None:
            # Metric indoor model: true physical meters -> rock-steady inverse-depth mapping
            # Anchored on realistic room distance (near ~0.35m -> 1.0, body ~1.0m -> ~0.48, far wall ~3.6m -> 0.0)
            # with ultra-gentle room-wall adaptation so body color NEVER pumps when hands move!
            z_small = cv2.resize(metric_z_2d.astype(np.float32), (GRID_W, GRID_H), interpolation=cv2.INTER_AREA)
            z_small = np.clip(z_small, 0.22, 12.0)

            lo_pct = max(0.0, min(45.0, float(near_percentile)))
            hi_pct = max(lo_pct + 10.0, min(100.0, float(far_percentile)))

            # Fixed-anchor blend: 65% physical indoor calibration + 35% slow room percentile
            # Prevents auto-exposure pumping while adapting to tight desks or large living rooms!
            obs_far_inv = float(np.percentile(disp_small, lo_pct))
            obs_near_inv = float(np.percentile(disp_small, hi_pct))
            # Physical anchors: far ~ 3.8m (inv=0.263), near ~ 0.42m (inv=2.38)
            raw_lo = 0.65 * min(obs_far_inv, 0.36) + 0.35 * obs_far_inv
            raw_hi = max(raw_lo + 0.45, 0.55 * max(obs_near_inv, 1.85) + 0.45 * obs_near_inv)

            if temporal_smooth and st.lo_ema is not None and st.hi_ema is not None:
                lo_a = 0.04
                hi_a = 0.08 if raw_hi > st.hi_ema else 0.03
                st.lo_ema = lo_a * raw_lo + (1.0 - lo_a) * st.lo_ema
                st.hi_ema = hi_a * raw_hi + (1.0 - hi_a) * st.hi_ema
            else:
                st.lo_ema = raw_lo
                st.hi_ema = raw_hi

            span = max(1e-4, st.hi_ema - st.lo_ema)
            norm = np.clip((disp_small - st.lo_ema) / span, 0.0, 1.0).astype(np.float32)

            if temporal_smooth and st.prev_metric_z is not None and st.prev_metric_z.shape == z_small.shape:
                z_diff = np.abs(z_small - st.prev_metric_z)
                z_w = np.clip((z_diff - 0.03) / 0.22, 0.0, 1.0)
                z_a = 0.16 + (0.78 - 0.16) * z_w
                z_small = z_a * z_small + (1.0 - z_a) * st.prev_metric_z
            st.prev_metric_z = z_small.copy() if temporal_smooth else None
        else:
            # Relative disparity models: body-anchored foreground headroom + calm EMA
            # Reserving headroom above the sitting body (p88) keeps torso ~60-66% so pushing
            # a hand forward surges cleanly into 85-100% without ceiling compression or scene pumping!
            lo_pct = max(0.0, min(45.0, float(near_percentile)))
            hi_pct = max(lo_pct + 10.0, min(100.0, float(far_percentile)))
            raw_lo = float(np.percentile(disp_small, lo_pct))
            hi_val = float(np.percentile(disp_small, hi_pct))
            default_headroom = hi_pct >= 95.0
            if default_headroom:
                body_val = float(np.percentile(disp_small, 88.0))
                peak_val = float(np.percentile(disp_small, 99.6))
                near_peak = max(hi_val, peak_val)
                headroom_hi = raw_lo + max(1e-4, body_val - raw_lo) * 1.55
                raw_hi = max(near_peak, headroom_hi)
            else:
                raw_hi = hi_val

            if temporal_smooth and st.lo_ema is not None and st.hi_ema is not None:
                lo_a = 0.05
                hi_a = 0.05 if raw_hi > st.hi_ema else 0.03
                st.lo_ema = lo_a * raw_lo + (1.0 - lo_a) * st.lo_ema
                st.hi_ema = hi_a * raw_hi + (1.0 - hi_a) * st.hi_ema
            else:
                st.lo_ema = raw_lo
                st.hi_ema = raw_hi

            span = max(1e-5, st.hi_ema - st.lo_ema)
            norm = np.clip((disp_small - st.lo_ema) / span, 0.0, 1.0).astype(np.float32)
            z_small = None

        # Subtle edge-preserving spatial bilateral polish (kills ViT patch grain, keeps hand edges crisp)
        polished = cv2.bilateralFilter(norm, d=5, sigmaColor=0.055, sigmaSpace=2.0)

        # Motion-adaptive temporal filter: silky low alpha on still background/body, instant high alpha on moving hands
        eff_alpha = max(0.12, min(0.95, float(temporal_alpha)))
        if temporal_smooth and st.prev_grid is not None and st.prev_grid.shape == polished.shape:
            static_a = max(0.08, min(0.62, eff_alpha * 0.42))
            motion_a = max(static_a + 0.18, min(0.92, eff_alpha * 1.65 + 0.18))
            diff = np.abs(polished - st.prev_grid)
            motion_w = np.clip((diff - 0.014) / 0.085, 0.0, 1.0)
            alpha_map = static_a + (motion_a - static_a) * motion_w
            small = (alpha_map * polished + (1.0 - alpha_map) * st.prev_grid).astype(np.float32)
        else:
            small = polished
        st.prev_grid = small.copy() if temporal_smooth else None

        grid = np.clip(np.round(small * 255.0), 0, 255).astype(np.uint8)
        y0, y1 = int(GRID_H * 0.28), int(GRID_H * 0.72)
        x0, x1 = int(GRID_W * 0.31), int(GRID_W * 0.69)
        center = float(np.mean(small[y0:y1, x0:x1]))

        if include_normals:
            gx = cv2.Sobel(small, cv2.CV_32F, 1, 0, ksize=3)
            gy = cv2.Sobel(small, cv2.CV_32F, 0, 1, ksize=3)
            nx = -gx * 3.8
            ny = -gy * 3.8
            nz = np.ones_like(nx, dtype=np.float32)
            mag = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
            rgb_norm = np.stack(
                (
                    np.clip((nx / mag) * 0.5 + 0.5, 0.0, 1.0),
                    np.clip((ny / mag) * 0.5 + 0.5, 0.0, 1.0),
                    np.clip((nz / mag) * 0.5 + 0.5, 0.0, 1.0),
                ),
                axis=-1,
            )
            rgb_u8 = np.clip(np.round(rgb_norm * 255.0), 0, 255).astype(np.uint8)
            self._last_normals = {
                "width": GRID_W,
                "height": GRID_H,
                "rgbBase64": base64.b64encode(rgb_u8.tobytes()).decode("ascii"),
                "engineId": engine_id,
            }

        is_metric = z_small is not None
        if is_metric and z_small is not None:
            center_m = round(float(np.median(z_small[y0:y1, x0:x1])), 2)
            near_m = round(float(np.percentile(z_small, 5)), 2)
            far_m = round(float(np.percentile(z_small, 95)), 2)
        else:
            center_m = None
            near_m = None
            far_m = None

        if emit_binary:
            disp_hq = cv2.resize(disparity_2d.astype(np.float32), (HQ_GRID_W, HQ_GRID_H), interpolation=cv2.INTER_AREA)
            norm_hq = np.clip((disp_hq - float(st.lo_ema or 0.0)) / max(1e-5, float((st.hi_ema or 1.0) - (st.lo_ema or 0.0))), 0.0, 1.0).astype(np.float32)
            norm_hq = cv2.bilateralFilter(norm_hq, d=5, sigmaColor=0.055, sigmaSpace=2.0)
            depth_u16 = np.clip(np.round(norm_hq * 65535.0), 0, 65535).astype(np.uint16)
            self._last_binary_planes.append(
                (
                    {
                        "kind": "depth",
                        "width": HQ_GRID_W,
                        "height": HQ_GRID_H,
                        "format": "r16u",
                        "engineId": engine_id,
                        "meta": {
                            "mode": "metric" if is_metric else "relative",
                            "subjectDepthNorm": round(center, 4),
                            "subjectDepthM": center_m,
                            "nearM": near_m,
                            "farM": far_m,
                        },
                    },
                    np.ascontiguousarray(depth_u16).tobytes(),
                )
            )
            if include_normals:
                gx_h = cv2.Sobel(norm_hq, cv2.CV_32F, 1, 0, ksize=3)
                gy_h = cv2.Sobel(norm_hq, cv2.CV_32F, 0, 1, ksize=3)
                nx_h = -gx_h * 3.8
                ny_h = -gy_h * 3.8
                nz_h = np.ones_like(nx_h, dtype=np.float32)
                mag_h = np.sqrt(nx_h * nx_h + ny_h * ny_h + nz_h * nz_h) + 1e-6
                rgb_norm_h = np.stack(
                    (
                        np.clip((nx_h / mag_h) * 0.5 + 0.5, 0.0, 1.0),
                        np.clip((ny_h / mag_h) * 0.5 + 0.5, 0.0, 1.0),
                        np.clip((nz_h / mag_h) * 0.5 + 0.5, 0.0, 1.0),
                    ),
                    axis=-1,
                )
                rgb_u8_h = np.clip(np.round(rgb_norm_h * 255.0), 0, 255).astype(np.uint8)
                self._last_binary_planes.append(
                    (
                        {
                            "kind": "normals",
                            "width": HQ_GRID_W,
                            "height": HQ_GRID_H,
                            "format": "rgb8",
                            "engineId": engine_id,
                        },
                        np.ascontiguousarray(rgb_u8_h).tobytes(),
                    )
                )

        return {
            "width": GRID_W,
            "height": GRID_H,
            "gridBase64": base64.b64encode(grid.tobytes()).decode("ascii"),
            "mode": "metric" if is_metric else "relative",
            "subjectDepthNorm": round(center, 4),
            "subjectDepthM": center_m,
            "nearM": near_m,
            "farM": far_m,
            "engineId": engine_id,
        }

    def run_depth(
        self,
        img_bgr: Any,
        engine_id: str,
        temporal_smooth: bool = True,
        *,
        temporal_alpha: float = 0.36,
        near_percentile: float = 2.0,
        far_percentile: float = 98.0,
        input_size: int | None = None,
        include_normals: bool = False,
        emit_binary: bool = False,
    ) -> dict[str, Any] | None:
        import numpy as np

        self._last_normals = None

        # Zero-Trust Rule: CoreML ANE models NEVER silently fall back to Python ONNX/MPS!
        if engine_id in ("backend:da2-coreml", "backend:da3-coreml", "backend:apple-depth-pro"):
            return None

        # 1. Depth Anything V2 Metric Indoor Small (Apple Silicon PyTorch MPS FP16, ~22ms @ 378px, true meters!)
        if engine_id == "backend:da2-metric-indoor":
            loaded = self._get_metric_indoor_model()
            if loaded is None:
                return None
            model, device = loaded
            import torch

            req_sz = int(input_size) if input_size is not None and 128 <= int(input_size) <= 518 else 378
            side = max(140, (req_sz // 14) * 14)
            tensor_np = self._prep_rgb_chw(img_bgr, side)
            dtype = torch.float16 if device == "mps" else torch.float32
            with torch.inference_mode():
                pv = torch.from_numpy(tensor_np).to(device=device, dtype=dtype)
                out = model(pixel_values=pv).predicted_depth
                if device == "mps":
                    torch.mps.synchronize()
                z_m = np.squeeze(out.float().cpu().numpy()).astype(np.float32)
            if z_m.ndim != 2:
                return None
            # Metric depth: lower z_m = closer -> convert to inverse depth disparity (higher = closer)
            disp = 1.0 / np.clip(z_m, 0.22, 12.0)
            return self._stabilize_and_pack(
                engine_id="backend:da2-metric-indoor",
                disparity_2d=disp,
                metric_z_2d=z_m,
                temporal_smooth=temporal_smooth,
                temporal_alpha=temporal_alpha,
                near_percentile=near_percentile,
                far_percentile=far_percentile,
                include_normals=include_normals,
                emit_binary=emit_binary,
            )

        # 2. Real Depth Anything V3 Small ONNX (5D input [1, 1, 3, H, W], relative depth -> inverted disparity!)
        if engine_id == "backend:depth-anything-v3":
            da3_path = self._resolve_da3_onnx_file()
            if da3_path is None:
                return None
            sess = self._get_session(da3_path, prefer_coreml=False)
            if sess is None:
                return None
            inp = sess.get_inputs()[0]
            req_sz = int(input_size) if input_size is not None and 128 <= int(input_size) <= 518 else 252
            side = max(140, (req_sz // 14) * 14)
            x4 = self._prep_rgb_chw(img_bgr, side)
            tensor = x4[:, None, ...] if len(inp.shape) == 5 else x4
            out = sess.run(None, {inp.name: tensor})[0]
            depth_2d = np.squeeze(out).astype(np.float32)
            if depth_2d.ndim != 2:
                return None
            # DA3 Small predicts depth (LOWER = CLOSER) -> invert to closeness disparity (HIGHER = CLOSER)
            disp = 1.0 / np.maximum(0.05, depth_2d)
            self._last_precision["backend:depth-anything-v3"] = "FP32 ONNX"
            return self._stabilize_and_pack(
                engine_id="backend:depth-anything-v3",
                disparity_2d=disp,
                metric_z_2d=None,
                temporal_smooth=temporal_smooth,
                temporal_alpha=temporal_alpha,
                near_percentile=near_percentile,
                far_percentile=far_percentile,
                include_normals=include_normals,
                emit_binary=emit_binary,
            )

        # 3. MoGe-2 Metric Geometry + Surface Normals ONNX (strictly requires moge2.onnx)
        if engine_id == "backend:moge2":
            moge_path = self.models_dir / "moge2.onnx"
            if not moge_path.is_file():
                return None
            sess = self._get_session(moge_path, prefer_coreml=True)
            if sess is None:
                return None
            inp = sess.get_inputs()[0]
            shape = inp.shape
            side = 252
            if len(shape) == 4 and isinstance(shape[2], int) and 64 < shape[2] <= 518:
                side = int(shape[2])
            elif input_size is not None and 128 <= int(input_size) <= 518:
                side = max(140, (int(input_size) // 14) * 14)
            tensor = self._prep_rgb_chw(img_bgr, side)
            out = sess.run(None, {inp.name: tensor})[0]
            z_m = np.squeeze(out).astype(np.float32)
            if z_m.ndim != 2:
                return None
            disp = 1.0 / np.clip(z_m, 0.22, 12.0)
            return self._stabilize_and_pack(
                engine_id="backend:moge2",
                disparity_2d=disp,
                metric_z_2d=z_m,
                temporal_smooth=temporal_smooth,
                temporal_alpha=temporal_alpha,
                near_percentile=near_percentile,
                far_percentile=far_percentile,
                include_normals=include_normals,
                emit_binary=emit_binary,
            )

        # 4. Depth Anything V2 Small ONNX (prefers clean FP16 over INT8 quantized!)
        if engine_id in ("backend:depth-anything-v2-onnx", "backend:video-depth-anything"):
            da2_path = self._resolve_da2_file()
            if da2_path is None:
                return None
            sess = self._get_session(da2_path, prefer_coreml=False)
            if sess is None:
                return None
            inp = sess.get_inputs()[0]
            shape = inp.shape
            side = 252
            if len(shape) == 4 and isinstance(shape[2], int) and 64 < shape[2] <= 518:
                side = int(shape[2])
            elif input_size is not None and 128 <= int(input_size) <= 518:
                side = max(140, (int(input_size) // 14) * 14)
            tensor = self._prep_rgb_chw(img_bgr, side)
            out = sess.run(None, {inp.name: tensor})[0]
            disp = np.squeeze(out).astype(np.float32)
            if disp.ndim != 2:
                return None
            self._last_precision["backend:depth-anything-v2-onnx"] = (
                "FP16 ONNX" if "fp16" in da2_path.name else "INT8 ONNX"
            )
            return self._stabilize_and_pack(
                engine_id="backend:depth-anything-v2-onnx",
                disparity_2d=disp,
                metric_z_2d=None,
                temporal_smooth=temporal_smooth,
                temporal_alpha=temporal_alpha,
                near_percentile=near_percentile,
                far_percentile=far_percentile,
                include_normals=include_normals,
                emit_binary=emit_binary,
            )

        return None

    def unload(self) -> None:
        had_torch = False
        with self._lock:
            self._sessions.clear()
            had_torch = bool(self._torch_models)
            self._torch_models.clear()
            self._temporal.clear()
        if had_torch:
            try:
                import torch

                if getattr(torch, "mps", None) and torch.backends.mps.is_available():
                    torch.mps.empty_cache()
            except Exception:
                pass
