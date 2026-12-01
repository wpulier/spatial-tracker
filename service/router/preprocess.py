"""Real-time Dark-Room Pre-Processing & Low-Light Sensor Conditioning.

Enhances ONLY the inference copy of incoming frames (keeping user preview calm
and dark in 3-wall projector rooms / nighttime settings):
- `backend:opencv-clahe-gamma`: Adaptive LAB-space CLAHE + luminance-guided gamma (<1.5ms)
- `backend:zero-dce-plus`: Optional Zero-DCE++ ONNX curve estimation (<3ms)
"""
from __future__ import annotations

import time
from typing import Any


class DarkRoomPreprocessor:
    def __init__(self) -> None:
        self._clahe: Any = None
        self._gamma_lut_cache: dict[int, Any] = {}

    def _get_gamma_lut(self, gamma_bucket: int) -> Any:
        import numpy as np

        lut = self._gamma_lut_cache.get(gamma_bucket)
        if lut is None:
            gamma = max(0.32, min(1.0, gamma_bucket / 100.0))
            table = np.array([((i / 255.0) ** gamma) * 255.0 for i in range(256)], dtype=np.uint8)
            self._gamma_lut_cache[gamma_bucket] = table
            return table
        return lut

    def process_jpeg(
        self,
        jpeg_bytes: bytes,
        engine_id: str = "backend:opencv-clahe-gamma",
        force_boost: bool = False,
        zero_dce_session: Any = None,
        trigger_luma: float | None = None,
        clahe_clip_limit: float | None = None,
        gamma_floor: float | None = None,
        include_histogram: bool = False,
    ) -> tuple[bytes, dict[str, Any]]:
        t0 = time.perf_counter()
        eff_trigger_luma = max(15.0, min(160.0, float(trigger_luma))) if trigger_luma is not None else 65.0
        eff_clip = max(1.0, min(8.0, float(clahe_clip_limit))) if clahe_clip_limit is not None else 2.6
        eff_gamma_floor = max(0.22, min(0.9, float(gamma_floor))) if gamma_floor is not None else 0.42
        try:
            import cv2
            import numpy as np
        except ImportError:
            return jpeg_bytes, {
                "mode": "passthrough",
                "meanLuma": 100.0,
                "boostApplied": False,
                "addedLatencyMs": 0.0,
                "engineId": engine_id,
                "triggerLuma": eff_trigger_luma,
                "claheClipLimit": eff_clip,
                "gammaFloor": eff_gamma_floor,
            }

        arr = np.frombuffer(jpeg_bytes, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None:
            return jpeg_bytes, {
                "mode": "passthrough",
                "meanLuma": 100.0,
                "boostApplied": False,
                "addedLatencyMs": 0.0,
                "engineId": engine_id,
                "triggerLuma": eff_trigger_luma,
                "claheClipLimit": eff_clip,
                "gammaFloor": eff_gamma_floor,
            }

        # Measure fast downsampled luminance, exposure clip, sharpness & white-balance Kelvin
        tiny = cv2.resize(img, (64, 36), interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(tiny, cv2.COLOR_BGR2GRAY)
        mean_luma = float(np.mean(gray))
        raw_std = max(1.0, float(np.std(gray)))
        shadow_clip_pct = round(float(np.count_nonzero(gray < 8)) / float(gray.size) * 100.0, 2)
        highlight_clip_pct = round(float(np.count_nonzero(gray > 247)) / float(gray.size) * 100.0, 2)
        lap_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
        sharpness = round(min(1.0, lap_var / 900.0), 3)
        mean_b = max(1.0, float(np.mean(tiny[..., 0])))
        mean_r = max(1.0, float(np.mean(tiny[..., 2])))
        rb_ratio = mean_r / mean_b
        # Warmer (higher R/B) => lower Kelvin, cooler (lower R/B) => higher Kelvin
        kelvin = int(max(2500, min(9000, round(6500.0 - (rb_ratio - 1.0) * 2600.0))))

        def _compute_hist(g: Any) -> list[float]:
            hist = cv2.calcHist([g], [0], None, [32], [0, 256]).flatten()
            peak = max(1.0, float(np.max(hist)))
            return [round(float(v) / peak, 3) for v in hist]

        should_boost = force_boost or mean_luma < eff_trigger_luma
        if not should_boost:
            dt = (time.perf_counter() - t0) * 1000.0
            meta_standby: dict[str, Any] = {
                "mode": "auto-standby",
                "meanLuma": round(mean_luma, 1),
                "enhancedMeanLuma": round(mean_luma, 1),
                "appliedGamma": 1.0,
                "contrastLift": 1.0,
                "shadowClipPct": shadow_clip_pct,
                "highlightClipPct": highlight_clip_pct,
                "sharpness": sharpness,
                "kelvin": kelvin,
                "boostApplied": False,
                "addedLatencyMs": round(dt, 2),
                "engineId": engine_id,
                "triggerLuma": eff_trigger_luma,
                "claheClipLimit": eff_clip,
                "gammaFloor": eff_gamma_floor,
            }
            if include_histogram:
                meta_standby["lumaHistogram"] = _compute_hist(gray)
            return jpeg_bytes, meta_standby

        enhanced = img
        used_mode = "clahe-gamma"
        applied_gamma = 1.0
        if engine_id == "backend:zero-dce-plus" and zero_dce_session is not None:
            try:
                inp = zero_dce_session.get_inputs()[0]
                rgb = cv2.cvtColor(cv2.resize(img, (256, 256)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
                tensor = np.transpose(rgb, (2, 0, 1))[None, ...]
                out = zero_dce_session.run(None, {inp.name: tensor})[0]
                out_img = np.squeeze(out)
                if out_img.ndim == 3 and out_img.shape[0] == 3:
                    out_img = np.transpose(out_img, (1, 2, 0))
                out_u8 = np.clip(out_img * 255.0, 0, 255).astype(np.uint8)
                enhanced = cv2.resize(cv2.cvtColor(out_u8, cv2.COLOR_RGB2BGR), (img.shape[1], img.shape[0]))
                used_mode = "zero-dce-plus"
                applied_gamma = round(max(eff_gamma_floor, min(0.95, 0.55)), 2)
            except Exception:
                used_mode = "clahe-gamma"

        if used_mode == "clahe-gamma":
            if self._clahe is None or abs(float(self._clahe.getClipLimit()) - eff_clip) > 0.05:
                self._clahe = cv2.createCLAHE(clipLimit=eff_clip, tileGridSize=(8, 8))
            # Adaptive gamma proportional to darkness
            gamma = max(eff_gamma_floor, min(0.85, (eff_gamma_floor - 0.07) + (mean_luma / 145.0)))
            applied_gamma = round(gamma, 3)
            lut = self._get_gamma_lut(int(round(gamma * 100)))
            lifted = cv2.LUT(img, lut)
            lab = cv2.cvtColor(lifted, cv2.COLOR_BGR2LAB)
            l_ch, a_ch, b_ch = cv2.split(lab)
            l_eq = self._clahe.apply(l_ch)
            enhanced = cv2.cvtColor(cv2.merge((l_eq, a_ch, b_ch)), cv2.COLOR_LAB2BGR)

        enh_gray = cv2.cvtColor(cv2.resize(enhanced, (64, 36), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        enh_mean = float(np.mean(enh_gray))
        enh_std = float(np.std(enh_gray))
        contrast_lift = round(enh_std / raw_std, 2)

        ok, buf = cv2.imencode(".jpg", enhanced, [int(cv2.IMWRITE_JPEG_QUALITY), 82])
        dt = (time.perf_counter() - t0) * 1000.0
        meta_boost: dict[str, Any] = {
            "mode": used_mode,
            "meanLuma": round(mean_luma, 1),
            "enhancedMeanLuma": round(enh_mean, 1),
            "appliedGamma": applied_gamma,
            "contrastLift": contrast_lift,
            "shadowClipPct": shadow_clip_pct,
            "highlightClipPct": highlight_clip_pct,
            "sharpness": sharpness,
            "kelvin": kelvin,
            "boostApplied": True,
            "addedLatencyMs": round(dt, 2),
            "engineId": engine_id,
            "triggerLuma": eff_trigger_luma,
            "claheClipLimit": eff_clip,
            "gammaFloor": eff_gamma_floor,
        }
        if include_histogram:
            meta_boost["lumaHistogram"] = _compute_hist(enh_gray)
        return (buf.tobytes() if ok else jpeg_bytes), meta_boost
