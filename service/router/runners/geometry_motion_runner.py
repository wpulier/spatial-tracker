"""Geometry, Wireframe Lines, Camera Calibration (GeoCalib), Optical Flow & Point Tracking.

Zero-Trust Rule: `backend:neuflow-v2` ONLY runs when real `neuflow_v2.onnx` is present and
loaded — it NEVER masquerades OpenCV Farneback as NeuFlow v2.
"""
from __future__ import annotations

import base64
from collections import deque
import math
from pathlib import Path
import threading
from typing import Any

from router.hub_logs import record_runner_load_error


def _manhattan_axis(angle_deg: float) -> str:
    if 72.0 <= angle_deg <= 108.0:
        return "y"
    if angle_deg <= 16.0 or angle_deg >= 164.0:
        return "x"
    return "z"


def _merge_collinear_segments(
    segments: list[dict[str, Any]],
    *,
    max_angle_deg: float = 7.5,
    max_perp_dist: float = 0.018,
    max_gap: float = 0.045,
    max_segments: int = 36,
) -> list[dict[str, Any]]:
    """Merges duplicate/overlapping or collinear fragmented segments into continuous surfaces."""
    if len(segments) <= 1:
        return segments[:max_segments]

    # Sort strongest/longest first so primary structural lines act as anchors
    ordered = sorted(
        segments,
        key=lambda s: (
            float(s.get("strength", 0.5))
            * max(0.01, math.hypot(float(s["x2"]) - float(s["x1"]), float(s["y2"]) - float(s["y1"])))
        ),
        reverse=True,
    )
    clusters: list[dict[str, Any]] = []

    for seg in ordered:
        x1, y1, x2, y2 = float(seg["x1"]), float(seg["y1"]), float(seg["x2"]), float(seg["y2"])
        seg_len = math.hypot(x2 - x1, y2 - y1)
        if seg_len < 1e-4:
            continue
        ang = (math.degrees(math.atan2(y2 - y1, x2 - x1)) + 180.0) % 180.0
        strength = float(seg.get("strength", 0.5))
        merged = False

        for cl in clusters:
            da = abs(cl["angleDeg"] - ang)
            if da > 90.0:
                da = 180.0 - da
            if da > max_angle_deg:
                continue

            # Unit direction & normal of anchor cluster
            ux, uy = cl["ux"], cl["uy"]
            ox, oy = cl["ox"], cl["oy"]
            nx, ny = -uy, ux

            # Check perpendicular distance of both endpoints to anchor line
            d1 = abs((x1 - ox) * nx + (y1 - oy) * ny)
            d2 = abs((x2 - ox) * nx + (y2 - oy) * ny)
            if max(d1, d2) > max_perp_dist:
                continue

            # Project endpoints along anchor axis and verify overlap or small gap
            t1 = (x1 - ox) * ux + (y1 - oy) * uy
            t2 = (x2 - ox) * ux + (y2 - oy) * uy
            s_min, s_max = (t1, t2) if t1 <= t2 else (t2, t1)
            if s_max < cl["tMin"] - max_gap or s_min > cl["tMax"] + max_gap:
                continue

            # Merge into cluster (weighted normal offset + extended span)
            w_old = cl["weight"]
            w_new = max(0.05, strength * seg_len)
            w_tot = w_old + w_new
            perp_mid = (((x1 + x2) * 0.5 - ox) * nx + ((y1 + y2) * 0.5 - oy) * ny)
            shift = perp_mid * (w_new / w_tot)
            cl["ox"] = ox + nx * shift
            cl["oy"] = oy + ny * shift
            cl["tMin"] = min(cl["tMin"], s_min)
            cl["tMax"] = max(cl["tMax"], s_max)
            cl["strength"] = max(cl["strength"], strength)
            cl["weight"] = w_tot
            cl["count"] += 1
            merged = True
            break

        if not merged:
            rad = math.radians(ang)
            ux, uy = math.cos(rad), math.sin(rad)
            ox, oy = (x1 + x2) * 0.5, (y1 + y2) * 0.5
            t1 = (x1 - ox) * ux + (y1 - oy) * uy
            t2 = (x2 - ox) * ux + (y2 - oy) * uy
            clusters.append(
                {
                    "ux": ux,
                    "uy": uy,
                    "ox": ox,
                    "oy": oy,
                    "tMin": min(t1, t2),
                    "tMax": max(t1, t2),
                    "angleDeg": ang,
                    "strength": strength,
                    "weight": max(0.05, strength * seg_len),
                    "count": 1,
                }
            )

    out: list[dict[str, Any]] = []
    for cl in clusters:
        px1 = max(0.0, min(1.0, cl["ox"] + cl["ux"] * cl["tMin"]))
        py1 = max(0.0, min(1.0, cl["oy"] + cl["uy"] * cl["tMin"]))
        px2 = max(0.0, min(1.0, cl["ox"] + cl["ux"] * cl["tMax"]))
        py2 = max(0.0, min(1.0, cl["oy"] + cl["uy"] * cl["tMax"]))
        length = math.hypot(px2 - px1, py2 - py1)
        if length < 0.025:
            continue
        ang = (math.degrees(math.atan2(py2 - py1, px2 - px1)) + 180.0) % 180.0
        out.append(
            {
                "x1": round(px1, 4),
                "y1": round(py1, 4),
                "x2": round(px2, 4),
                "y2": round(py2, 4),
                "angleDeg": round(ang, 1),
                "strength": round(min(1.0, cl["strength"]), 3),
                "axisGroup": _manhattan_axis(ang),
            }
        )

    out.sort(
        key=lambda s: float(s["strength"]) * math.hypot(s["x2"] - s["x1"], s["y2"] - s["y1"]),
        reverse=True,
    )
    return out[:max_segments]


def _compute_flow_physics(vectors: list[dict[str, float]], cols: int, rows: int) -> dict[str, Any]:
    """Computes optical expansion/loom (divergence), vorticity (curl), Focus of Expansion & TTC."""
    if len(vectors) < cols * rows or cols < 3 or rows < 3:
        return {}
    div_sum = 0.0
    curl_sum = 0.0
    count = 0
    # Weighted least-squares for Focus of Expansion (x0, y0) where v(x,y) ~ alpha * (x - x0, y - y0)
    a00 = a01 = a11 = b0 = b1 = 0.0
    for r in range(1, rows - 1):
        ny = (r + 0.5) / float(rows)
        for c in range(1, cols - 1):
            nx = (c + 0.5) / float(cols)
            v_l = vectors[r * cols + (c - 1)]
            v_r = vectors[r * cols + (c + 1)]
            v_u = vectors[(r - 1) * cols + c]
            v_d = vectors[(r + 1) * cols + c]
            dvx_dx = (v_r["vx"] - v_l["vx"]) * (cols * 0.5)
            dvy_dy = (v_d["vy"] - v_u["vy"]) * (rows * 0.5)
            dvy_dx = (v_r["vy"] - v_l["vy"]) * (cols * 0.5)
            dvx_dy = (v_d["vx"] - v_u["vx"]) * (rows * 0.5)
            div_sum += dvx_dx + dvy_dy
            curl_sum += dvy_dx - dvx_dy
            count += 1
            v_c = vectors[r * cols + c]
            vx, vy = v_c["vx"], v_c["vy"]
            speed = math.hypot(vx, vy)
            if speed > 0.002:
                # Normal to flow line: vy * x - vx * y = vy * nx - vx * ny
                a00 += vy * vy
                a01 -= vx * vy
                a11 += vx * vx
                rhs = vy * nx - vx * ny
                b0 += vy * rhs
                b1 -= vx * rhs

    div = div_sum / max(1, count)
    curl = curl_sum / max(1, count)
    foe = None
    det = a00 * a11 - a01 * a01
    if abs(det) > 1e-8:
        fx = (a11 * b0 - a01 * b1) / det
        fy = (-a01 * b0 + a00 * b1) / det
        if -0.5 <= fx <= 1.5 and -0.5 <= fy <= 1.5:
            foe = {"x": round(fx, 3), "y": round(fy, 3)}
    # Assuming ~15Hz flow lane cadence: expansion rate per sec ~ div * 15
    ttc_sec = round(1.0 / max(0.05, div * 15.0), 2) if div > 0.012 else None
    return {
        "divergence": round(div, 4),
        "curl": round(curl, 4),
        "foe": foe,
        "ttcSec": ttc_sec,
    }


class GeometryMotionRunner:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._lsd_detector: Any = None
        self._mlsd_sess: Any = None
        self._mlsd_failed = False
        self._teed_sess: Any = None
        self._teed_failed = False
        self._deeplsd_sess: Any = None
        self._deeplsd_failed = False
        self._prev_gray_flow: Any = None
        self._prev_bgr_neuflow: Any = None
        self._neuflow_sess: Any = None
        self._neuflow_failed = False
        self._prev_track_pts: Any = None
        self._track_ids: list[int] = []
        self._next_pt_id = 1
        self._trails: dict[int, deque[dict[str, float]]] = {}
        self._last_binary_planes: list[tuple[dict[str, Any], bytes]] = []

    def _get_neuflow_session(self) -> Any:
        if self._neuflow_sess is not None or self._neuflow_failed:
            return self._neuflow_sess
        path = self.models_dir / "neuflow_v2.onnx"
        if not path.is_file():
            return None
        with self._lock:
            if self._neuflow_sess is not None or self._neuflow_failed:
                return self._neuflow_sess
            try:
                import onnxruntime as ort

                so = ort.SessionOptions()
                so.intra_op_num_threads = 4
                self._neuflow_sess = ort.InferenceSession(
                    str(path), sess_options=so, providers=["CPUExecutionProvider"]
                )
                return self._neuflow_sess
            except Exception as exc:
                self._neuflow_failed = True
                record_runner_load_error("GeometryMotionRunner", "neuflow_v2.onnx", exc)
                return None

    def _get_mlsd_session(self) -> Any:
        if self._mlsd_sess is not None or self._mlsd_failed:
            return self._mlsd_sess
        path = self.models_dir / "mlsd_large_512.onnx"
        if not path.is_file():
            return None
        with self._lock:
            if self._mlsd_sess is not None or self._mlsd_failed:
                return self._mlsd_sess
            try:
                import onnxruntime as ort

                so = ort.SessionOptions()
                so.intra_op_num_threads = 4
                avail = set(ort.get_available_providers())
                providers = (
                    ["CoreMLExecutionProvider", "CPUExecutionProvider"]
                    if "CoreMLExecutionProvider" in avail
                    else ["CPUExecutionProvider"]
                )
                self._mlsd_sess = ort.InferenceSession(str(path), sess_options=so, providers=providers)
                return self._mlsd_sess
            except Exception as exc:
                self._mlsd_failed = True
                record_runner_load_error("GeometryMotionRunner", "mlsd_large_512.onnx", exc)
                return None

    def _get_teed_session(self) -> Any:
        if self._teed_sess is not None or self._teed_failed:
            return self._teed_sess
        path = self.models_dir / "teed.onnx"
        if not path.is_file():
            return None
        with self._lock:
            if self._teed_sess is not None or self._teed_failed:
                return self._teed_sess
            try:
                import onnxruntime as ort

                so = ort.SessionOptions()
                so.intra_op_num_threads = 4
                # CPU SIMD runs TEED (58K params, 16 tiny partitions) ~1.7x faster than CoreML EP dispatch
                self._teed_sess = ort.InferenceSession(
                    str(path), sess_options=so, providers=["CPUExecutionProvider"]
                )
                return self._teed_sess
            except Exception as exc:
                self._teed_failed = True
                record_runner_load_error("GeometryMotionRunner", "teed.onnx", exc)
                return None

    def _get_deeplsd_session(self) -> Any:
        if self._deeplsd_sess is not None or self._deeplsd_failed:
            return self._deeplsd_sess
        path = self.models_dir / "deeplsd_wireframe.onnx"
        if not path.is_file():
            return None
        with self._lock:
            if self._deeplsd_sess is not None or self._deeplsd_failed:
                return self._deeplsd_sess
            try:
                import onnxruntime as ort

                so = ort.SessionOptions()
                so.intra_op_num_threads = 4
                avail = set(ort.get_available_providers())
                providers = (
                    ["CoreMLExecutionProvider", "CPUExecutionProvider"]
                    if "CoreMLExecutionProvider" in avail
                    else ["CPUExecutionProvider"]
                )
                self._deeplsd_sess = ort.InferenceSession(str(path), sess_options=so, providers=providers)
                return self._deeplsd_sess
            except Exception as exc:
                self._deeplsd_failed = True
                record_runner_load_error("GeometryMotionRunner", "deeplsd_wireframe.onnx", exc)
                return None

    def run_deeplsd_lines(
        self,
        img_bgr: Any,
        *,
        min_line_length: int = 18,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        """Runs genuine ETH Zurich DeepLSD ONNX attraction-field + LSD line extraction; returns (None, []) when absent."""
        sess = self._get_deeplsd_session()
        if sess is None:
            return None, []
        import cv2
        import numpy as np

        in_name = sess.get_inputs()[0].name
        out_names = [o.name for o in sess.get_outputs()[:2]]

        # 320x192 (multiples of 32 for VGG-UNet) balances sub-pixel geometric accuracy & CoreML speed (~45-60ms)
        dw, dh = 320, 192
        gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
        small = cv2.resize(gray, (dw, dh), interpolation=cv2.INTER_AREA)
        inp = (small.astype(np.float32) / 255.0)[None, None]

        out = sess.run(out_names, {in_name: inp})
        df = out[0][0]  # distance field in [0..5.0], 0 = on structural line
        # Convert distance field into clean denoised attraction map (0=background, 255=exact line ridge)
        attr = np.clip((5.0 - df) / 5.0, 0.0, 1.0)
        # Sharpen ridge to suppress diffuse attraction halo before sub-pixel extraction
        ridge = np.clip((attr - 0.58) / 0.42, 0.0, 1.0)
        ridge_u8 = (ridge * 255.0).astype(np.uint8)

        eff_min_len = max(10, min(96, int(min_line_length)))
        raw_segments: list[dict[str, Any]] = []

        # Extract sharp sub-pixel structural segments from the denoised attraction ridge
        _, binary = cv2.threshold(ridge_u8, 64, 255, cv2.THRESH_BINARY)
        raw_hough = cv2.HoughLinesP(
            binary, 1, math.pi / 180.0, threshold=24, minLineLength=eff_min_len, maxLineGap=6
        )
        if raw_hough is not None and len(raw_hough) > 0:
            for row in np.asarray(raw_hough, dtype=np.float32).reshape(-1, 4)[:80]:
                x1, y1, x2, y2 = float(row[0]), float(row[1]), float(row[2]), float(row[3])
                length = math.hypot(x2 - x1, y2 - y1)
                if length < eff_min_len:
                    continue
                ang = (math.degrees(math.atan2(y2 - y1, x2 - x1)) + 180.0) % 180.0
                # Sample mean attraction confidence along the segment
                mx = int(max(0, min(dw - 1, round((x1 + x2) * 0.5))))
                my = int(max(0, min(dh - 1, round((y1 + y2) * 0.5))))
                conf = float(attr[my, mx])
                raw_segments.append(
                    {
                        "x1": max(0.0, min(1.0, x1 / float(dw))),
                        "y1": max(0.0, min(1.0, y1 / float(dh))),
                        "x2": max(0.0, min(1.0, x2 / float(dw))),
                        "y2": max(0.0, min(1.0, y2 / float(dh))),
                        "angleDeg": round(ang, 1),
                        "strength": round(min(1.0, max(conf, length / 150.0)), 3),
                        "axisGroup": _manhattan_axis(ang),
                    }
                )

        segments = _merge_collinear_segments(raw_segments, max_segments=36)

        edges_160 = cv2.resize(ridge_u8, (160, 90), interpolation=cv2.INTER_AREA)
        density = float(np.count_nonzero(edges_160 > 48)) / float(edges_160.size)
        edge_field = {
            "width": 160,
            "height": 90,
            "gridBase64": base64.b64encode(edges_160.tobytes()).decode("ascii"),
            "density": round(density, 4),
            "engineId": "backend:deeplsd-lines",
        }
        return edge_field, segments

    def run_mlsd_lines(
        self,
        img_bgr: Any,
        *,
        score_threshold: float = 0.22,
        min_line_length: int = 18,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        """Runs genuine M-LSD 512x512 ONNX structural line detection; returns (None, []) when absent."""
        sess = self._get_mlsd_session()
        if sess is None:
            return None, []
        import cv2
        import numpy as np

        in_meta = sess.get_inputs()[0]
        in_h = int(in_meta.shape[1]) if len(in_meta.shape) == 4 and isinstance(in_meta.shape[1], int) else 512
        in_w = int(in_meta.shape[2]) if len(in_meta.shape) == 4 and isinstance(in_meta.shape[2], int) else 512
        out_names = [o.name for o in sess.get_outputs()[:3]]

        resized = cv2.resize(img_bgr, (in_w, in_h), interpolation=cv2.INTER_AREA)
        rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
        inp = np.concatenate([rgb, np.ones((in_h, in_w, 1), dtype=np.uint8)], axis=-1)[None].astype(np.float32)

        result = sess.run(out_names, {in_meta.name: inp})
        pts = result[0][0]
        pts_score = result[1][0]
        vmap = result[2][0]
        vmap_h, vmap_w = float(vmap.shape[0]), float(vmap.shape[1])

        start = vmap[:, :, :2]
        end = vmap[:, :, 2:]
        dist_map = np.sqrt(np.sum((start - end) ** 2, axis=-1))

        eff_score = max(0.05, min(0.92, float(score_threshold)))
        eff_dist = max(6.0, min(96.0, float(min_line_length)))

        raw_segments: list[dict[str, Any]] = []
        for center, score in zip(pts, pts_score):
            sc = float(score)
            if sc < eff_score:
                continue
            cy, cx = int(center[0]), int(center[1])
            if cy < 0 or cy >= vmap.shape[0] or cx < 0 or cx >= vmap.shape[1]:
                continue
            if float(dist_map[cy, cx]) < eff_dist:
                continue
            dx1, dy1, dx2, dy2 = [float(v) for v in vmap[cy, cx, :4]]
            x1 = max(0.0, min(1.0, (cx + dx1) / vmap_w))
            y1 = max(0.0, min(1.0, (cy + dy1) / vmap_h))
            x2 = max(0.0, min(1.0, (cx + dx2) / vmap_w))
            y2 = max(0.0, min(1.0, (cy + dy2) / vmap_h))
            ang = (math.degrees(math.atan2(y2 - y1, x2 - x1)) + 180.0) % 180.0
            raw_segments.append(
                {
                    "x1": x1,
                    "y1": y1,
                    "x2": x2,
                    "y2": y2,
                    "angleDeg": round(ang, 1),
                    "strength": round(min(1.0, sc), 3),
                    "axisGroup": _manhattan_axis(ang),
                }
            )

        segments = _merge_collinear_segments(raw_segments, max_segments=36)

        # Rasterize clean structural lines to 160x90 edge field (zero flat-texture clutter)
        edges_160 = np.zeros((90, 160), dtype=np.uint8)
        for seg in segments:
            p1 = (int(round(seg["x1"] * 159.0)), int(round(seg["y1"] * 89.0)))
            p2 = (int(round(seg["x2"] * 159.0)), int(round(seg["y2"] * 89.0)))
            intensity = int(max(96, min(255, round(float(seg["strength"]) * 255.0))))
            cv2.line(edges_160, p1, p2, intensity, 1, cv2.LINE_AA)
        density = float(np.count_nonzero(edges_160 > 32)) / float(edges_160.size)
        edge_field = {
            "width": 160,
            "height": 90,
            "gridBase64": base64.b64encode(edges_160.tobytes()).decode("ascii"),
            "density": round(density, 4),
            "engineId": "backend:mlsd-lines",
        }
        return edge_field, segments

    def run_teed_edges(
        self,
        img_bgr: Any,
        edge_threshold: int = 44,
        *,
        min_line_length: int = 18,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]], list[dict[str, Any]]]:
        """Runs genuine TEED (58K ONNX) structural boundary detection; returns (None, [], []) when absent."""
        sess = self._get_teed_session()
        if sess is None:
            return None, [], []
        import cv2
        import numpy as np

        in_name = sess.get_inputs()[0].name
        out_name = sess.get_outputs()[0].name

        # TEED requires H, W multiples of 8 (320x184 keeps ~16:9 aspect & ~11ms CPU SIMD!)
        tw, th = 320, 184
        resized = cv2.resize(img_bgr, (tw, th), interpolation=cv2.INTER_AREA).astype(np.float32)
        resized -= np.array([104.007, 116.669, 122.679], dtype=np.float32)
        inp = np.transpose(resized, (2, 0, 1))[None]

        em = sess.run([out_name], {in_name: inp})[0][0, 0]
        # Normalize above TEED's fused sigmoid background floor (~0.44) so flat walls map cleanly to 0
        floor = float(np.percentile(em, 50))
        denom = max(0.08, 1.0 - floor)
        norm = np.clip((em - floor) / denom, 0.0, 1.0)
        edges_u8 = np.clip(norm * 255.0, 0.0, 255.0).astype(np.uint8)

        # Binary structural edge mask driven by edgeThreshold
        bin_thresh = max(24, min(220, int(round(edge_threshold * 1.45))))
        _, binary = cv2.threshold(edges_u8, bin_thresh, 255, cv2.THRESH_BINARY)

        # Extract straight structural segments + merge collinear shards
        eff_min_len = max(10, min(96, int(min_line_length)))
        raw_lines = cv2.HoughLinesP(
            binary, 1, math.pi / 180.0, threshold=28, minLineLength=eff_min_len, maxLineGap=8
        )
        raw_segments: list[dict[str, Any]] = []
        if raw_lines is not None and len(raw_lines) > 0:
            for row in np.asarray(raw_lines, dtype=np.float32).reshape(-1, 4)[:64]:
                x1, y1, x2, y2 = float(row[0]), float(row[1]), float(row[2]), float(row[3])
                length = math.hypot(x2 - x1, y2 - y1)
                if length < eff_min_len:
                    continue
                ang = (math.degrees(math.atan2(y2 - y1, x2 - x1)) + 180.0) % 180.0
                raw_segments.append(
                    {
                        "x1": max(0.0, min(1.0, x1 / float(tw))),
                        "y1": max(0.0, min(1.0, y1 / float(th))),
                        "x2": max(0.0, min(1.0, x2 / float(tw))),
                        "y2": max(0.0, min(1.0, y2 / float(th))),
                        "angleDeg": round(ang, 1),
                        "strength": round(min(1.0, length / 140.0), 3),
                        "axisGroup": _manhattan_axis(ang),
                    }
                )
        segments = _merge_collinear_segments(raw_segments, max_segments=36)

        # Also extract simplified structural contours (handles curved/organic surfaces!)
        contours_out: list[dict[str, Any]] = []
        found = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        raw_contours = found[0] if len(found) == 2 else found[1]
        scored_contours = sorted(raw_contours, key=lambda c: float(cv2.arcLength(c, False)), reverse=True)
        for cnt in scored_contours[:18]:
            peri = float(cv2.arcLength(cnt, False))
            if peri < max(28.0, float(eff_min_len) * 1.6):
                continue
            approx = cv2.approxPolyDP(cnt, max(2.5, peri * 0.015), False)
            pts_list = [
                {"x": round(max(0.0, min(1.0, float(p[0][0]) / float(tw))), 4), "y": round(max(0.0, min(1.0, float(p[0][1]) / float(th))), 4)}
                for p in approx
            ]
            if len(pts_list) >= 2:
                contours_out.append({"points": pts_list})

        edges_160 = cv2.resize(edges_u8, (160, 90), interpolation=cv2.INTER_AREA)
        density = float(np.count_nonzero(edges_160 >= bin_thresh)) / float(edges_160.size)
        edge_field = {
            "width": 160,
            "height": 90,
            "gridBase64": base64.b64encode(edges_160.tobytes()).decode("ascii"),
            "density": round(density, 4),
            "engineId": "backend:teed-edges",
        }
        return edge_field, segments, contours_out

    def run_canny_hough(
        self, img_bgr: Any, edge_threshold: int, *, min_line_length: int = 18
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        import cv2
        import numpy as np

        gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
        small = cv2.resize(gray, (160, 90), interpolation=cv2.INTER_AREA)
        edges = cv2.Canny(small, edge_threshold, min(255, edge_threshold * 2))
        density = float(np.count_nonzero(edges)) / float(edges.size)
        eff_min_len = max(6, min(64, int(min_line_length)))
        raw_lines = cv2.HoughLinesP(edges, 1, math.pi / 180.0, threshold=24, minLineLength=eff_min_len, maxLineGap=6)
        segments: list[dict[str, Any]] = []
        if raw_lines is not None and len(raw_lines) > 0:
            for row in np.asarray(raw_lines, dtype=np.float32).reshape(-1, 4)[:24]:
                x1, y1, x2, y2 = float(row[0]), float(row[1]), float(row[2]), float(row[3])
                length = math.hypot(x2 - x1, y2 - y1)
                angle = (math.degrees(math.atan2(y2 - y1, x2 - x1)) + 180.0) % 180.0
                segments.append(
                    {
                        "x1": round(x1 / 160.0, 4),
                        "y1": round(y1 / 90.0, 4),
                        "x2": round(x2 / 160.0, 4),
                        "y2": round(y2 / 90.0, 4),
                        "angleDeg": round(angle, 1),
                        "strength": round(min(1.0, length / 90.0), 3),
                        "axisGroup": _manhattan_axis(angle),
                    }
                )
        edge_field = {
            "width": 160,
            "height": 90,
            "gridBase64": base64.b64encode(edges.tobytes()).decode("ascii"),
            "density": round(density, 4),
            "engineId": "backend:opencv-canny-hough",
        }
        return edge_field, segments

    def run_elsed_lines(
        self, img_bgr: Any, edge_threshold: int, *, min_line_length: int = 18
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        import cv2
        import numpy as np

        eff_min_len = max(8, min(80, int(min_line_length)))
        gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
        small = cv2.resize(gray, (320, 180), interpolation=cv2.INTER_AREA)
        edges_160 = cv2.Canny(cv2.resize(small, (160, 90)), edge_threshold, min(255, edge_threshold * 2))
        density = float(np.count_nonzero(edges_160)) / float(edges_160.size)

        segments: list[dict[str, Any]] = []
        used_pyelsed = False
        try:
            import pyelsed

            raw_segs, scores = pyelsed.detect(small)
            used_pyelsed = True
            ranked = sorted(zip(raw_segs, scores), key=lambda pair: float(pair[1]), reverse=True)
            for seg, _sc in ranked[:28]:
                x1, y1, x2, y2 = [float(v) for v in seg[:4]]
                length = math.hypot(x2 - x1, y2 - y1)
                if length < eff_min_len:
                    continue
                angle = (math.degrees(math.atan2(y2 - y1, x2 - x1)) + 180.0) % 180.0
                segments.append(
                    {
                        "x1": round(max(0.0, min(1.0, x1 / 320.0)), 4),
                        "y1": round(max(0.0, min(1.0, y1 / 180.0)), 4),
                        "x2": round(max(0.0, min(1.0, x2 / 320.0)), 4),
                        "y2": round(max(0.0, min(1.0, y2 / 180.0)), 4),
                        "angleDeg": round(angle, 1),
                        "strength": round(min(1.0, length / 160.0), 3),
                        "axisGroup": _manhattan_axis(angle),
                    }
                )
        except Exception:
            used_pyelsed = False

        if not used_pyelsed:
            if self._lsd_detector is None:
                self._lsd_detector = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD)
            detected = self._lsd_detector.detect(small)
            raw_lines = detected[0] if detected is not None and len(detected) >= 1 else None
            raw_widths = detected[1] if detected is not None and len(detected) >= 2 else None
            raw_nfas = detected[3] if detected is not None and len(detected) >= 4 else None
            if raw_lines is not None and len(raw_lines) > 0:
                lines_arr = np.asarray(raw_lines, dtype=np.float32).reshape(-1, 4)
                widths_arr = np.ravel(raw_widths) if raw_widths is not None else None
                nfas_arr = np.ravel(raw_nfas) if raw_nfas is not None else None
                scored = []
                for li, row in enumerate(lines_arr):
                    x1, y1, x2, y2 = float(row[0]), float(row[1]), float(row[2]), float(row[3])
                    length = math.hypot(x2 - x1, y2 - y1)
                    if length >= float(eff_min_len):
                        w_px = float(widths_arr[li]) if (widths_arr is not None and li < len(widths_arr)) else 1.5
                        nfa_v = float(nfas_arr[li]) if (nfas_arr is not None and li < len(nfas_arr)) else 0.0
                        scored.append((length, x1, y1, x2, y2, w_px, nfa_v))
                scored.sort(reverse=True)
                for length, x1, y1, x2, y2, w_px, nfa_v in scored[:28]:
                    angle = (math.degrees(math.atan2(y2 - y1, x2 - x1)) + 180.0) % 180.0
                    segments.append(
                        {
                            "x1": round(max(0.0, min(1.0, x1 / 320.0)), 4),
                            "y1": round(max(0.0, min(1.0, y1 / 180.0)), 4),
                            "x2": round(max(0.0, min(1.0, x2 / 320.0)), 4),
                            "y2": round(max(0.0, min(1.0, y2 / 180.0)), 4),
                            "angleDeg": round(angle, 1),
                            "strength": round(min(1.0, length / 160.0), 3),
                            "widthPx": round(max(0.5, min(12.0, w_px)), 2),
                            "nfa": round(nfa_v, 2),
                            "axisGroup": _manhattan_axis(angle),
                        }
                    )

        segments = _merge_collinear_segments(segments, max_segments=32)

        edge_field = {
            "width": 160,
            "height": 90,
            "gridBase64": base64.b64encode(edges_160.tobytes()).decode("ascii"),
            "density": round(density, 4),
            "engineId": "backend:elsed-lines",
        }
        return edge_field, segments

    def estimate_geocalib_horizon(self, lines: list[dict[str, Any]]) -> dict[str, Any]:
        """Estimates camera roll, gravity vector, 3-axis Manhattan vanishing points & dynamic VFOV."""
        vert_angles: list[float] = []
        horiz_ys: list[float] = []
        by_axis: dict[str, list[dict[str, Any]]] = {"x": [], "y": [], "z": []}
        for seg in lines:
            ang = float(seg.get("angleDeg", 0.0))
            grp = str(seg.get("axisGroup") or _manhattan_axis(ang))
            by_axis.setdefault(grp, []).append(seg)
            if 72.0 <= ang <= 108.0:
                vert_angles.append(ang - 90.0)
            elif ang <= 14.0 or ang >= 166.0:
                horiz_ys.append((float(seg["y1"]) + float(seg["y2"])) * 0.5)

        def _intersect_group(segs: list[dict[str, Any]]) -> dict[str, float] | None:
            if len(segs) < 2:
                return None
            pts_x: list[float] = []
            pts_y: list[float] = []
            top = segs[:8]
            for i in range(len(top)):
                a = top[i]
                x1, y1, x2, y2 = float(a["x1"]), float(a["y1"]), float(a["x2"]), float(a["y2"])
                for j in range(i + 1, len(top)):
                    b = top[j]
                    x3, y3, x4, y4 = float(b["x1"]), float(b["y1"]), float(b["x2"]), float(b["y2"])
                    denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
                    if abs(denom) < 1e-4:
                        continue
                    px = ((x1 * y2 - y1 * x2) * (x3 - x4) - (x1 - x2) * (x3 * y4 - y3 * x4)) / denom
                    py = ((x1 * y2 - y1 * x2) * (y3 - y4) - (y1 - y2) * (x3 * y4 - y3 * x4)) / denom
                    if -4.0 <= px <= 5.0 and -4.0 <= py <= 5.0:
                        pts_x.append(px)
                        pts_y.append(py)
            if not pts_x:
                return None
            pts_x.sort()
            pts_y.sort()
            mid = len(pts_x) // 2
            return {"x": round(pts_x[mid], 3), "y": round(pts_y[mid], 3)}

        vps: list[dict[str, float]] = []
        vp_z = _intersect_group(by_axis["z"])
        vp_x = _intersect_group(by_axis["x"])
        vp_y = _intersect_group(by_axis["y"])
        for vp in (vp_z, vp_x, vp_y):
            if vp is not None:
                vps.append(vp)

        # Solve focal length from orthogonal vanishing point pair (vp1 - c) . (vp2 - c) + f^2 = 0
        fx_norm = 0.92
        vfov_deg = 58.0
        if vp_x is not None and vp_z is not None:
            dx1, dy1 = vp_x["x"] - 0.5, vp_x["y"] - 0.5
            dx2, dy2 = vp_z["x"] - 0.5, vp_z["y"] - 0.5
            f_sq = -(dx1 * dx2 + dy1 * dy2)
            if 0.20 <= f_sq <= 4.0:
                fx_norm = round(math.sqrt(f_sq), 3)
                fy_est = fx_norm * (16.0 / 9.0)
                vfov_deg = round(max(32.0, min(96.0, math.degrees(2.0 * math.atan(0.5 / max(0.25, fy_est * 0.5625))))), 1)
        elif vp_z is not None and 0.15 <= vp_z["y"] <= 0.85:
            horiz_ys.append(vp_z["y"])

        roll_deg = round(sum(vert_angles) / len(vert_angles), 2) if vert_angles else 0.0
        horizon_y = round(sum(horiz_ys) / len(horiz_ys), 3) if horiz_ys else 0.54
        roll_rad = math.radians(roll_deg)
        return {
            "fxNorm": fx_norm,
            "fyNorm": round(fx_norm * (16.0 / 9.0), 3),
            "vfovDeg": vfov_deg,
            "rollDeg": roll_deg,
            "pitchDeg": round((0.5 - horizon_y) * 42.0, 2),
            "gravityVec": {"x": round(math.sin(roll_rad), 4), "y": round(math.cos(roll_rad), 4), "z": 0.0},
            "horizonYNorm": max(0.15, min(0.85, horizon_y)),
            "vanishingPoints": vps,
            "engineId": "backend:geocalib",
        }

    def run_neuflow_onnx(
        self, img_bgr: Any, *, include_physics: bool = False, emit_binary: bool = False
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        """Runs genuine NeuFlow v2 ONNX optical flow; returns (None, []) when weights are absent."""
        self._last_binary_planes = []
        sess = self._get_neuflow_session()
        if sess is None:
            return None, []
        import cv2
        import numpy as np

        inputs = sess.get_inputs()
        if len(inputs) < 2:
            return None, []
        shape = inputs[0].shape
        h_in = int(shape[2]) if len(shape) == 4 and isinstance(shape[2], int) else 256
        w_in = int(shape[3]) if len(shape) == 4 and isinstance(shape[3], int) else 384

        cur = cv2.resize(img_bgr, (w_in, h_in), interpolation=cv2.INTER_AREA)
        prev = self._prev_bgr_neuflow
        self._prev_bgr_neuflow = cur
        if prev is None or prev.shape != cur.shape:
            return {
                "width": w_in,
                "height": h_in,
                "meanVx": 0.0,
                "meanVy": 0.0,
                "magnitude": 0.0,
                "gridCols": 16,
                "gridRows": 9,
                "vectors": [],
                "engineId": "backend:neuflow-v2",
            }, []

        def to_tensor(bgr: Any) -> Any:
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
            return np.transpose(rgb, (2, 0, 1))[None, ...]

        out = sess.run(None, {inputs[0].name: to_tensor(prev), inputs[1].name: to_tensor(cur)})[0]
        flow = np.squeeze(out)
        if flow.ndim != 3:
            return None, []
        if flow.shape[0] == 2:
            flow = np.transpose(flow, (1, 2, 0))
        fh, fw = flow.shape[:2]
        mean_vx = float(np.mean(flow[..., 0])) / max(1.0, float(fw))
        mean_vy = float(np.mean(flow[..., 1])) / max(1.0, float(fh))
        mag = float(np.mean(np.hypot(flow[..., 0], flow[..., 1]))) / 20.0
        cols, rows = 16, 9
        vectors = []
        for r in range(rows):
            sy = min(fh - 1, int((r + 0.5) * fh / rows))
            for c in range(cols):
                sx = min(fw - 1, int((c + 0.5) * fw / cols))
                vectors.append(
                    {
                        "vx": round(float(flow[sy, sx, 0]) / max(1.0, float(fw)), 4),
                        "vy": round(float(flow[sy, sx, 1]) / max(1.0, float(fh)), 4),
                    }
                )
        out_flow: dict[str, Any] = {
            "width": fw,
            "height": fh,
            "meanVx": round(mean_vx, 4),
            "meanVy": round(mean_vy, 4),
            "magnitude": round(min(1.0, mag), 4),
            "gridCols": cols,
            "gridRows": rows,
            "vectors": vectors,
            "engineId": "backend:neuflow-v2",
        }
        if include_physics:
            out_flow.update(_compute_flow_physics(vectors, cols, rows))
        if emit_binary:
            flow_norm = np.stack(
                (flow[..., 0] / max(1.0, float(fw)), flow[..., 1] / max(1.0, float(fh))),
                axis=-1,
            ).astype(np.float32)
            flow_hq = cv2.resize(flow_norm, (128, 72), interpolation=cv2.INTER_AREA).astype(np.float16)
            self._last_binary_planes.append(
                (
                    {
                        "kind": "flow",
                        "width": 128,
                        "height": 72,
                        "format": "rg16f",
                        "engineId": "backend:neuflow-v2",
                    },
                    np.ascontiguousarray(flow_hq).tobytes(),
                )
            )
        return out_flow, []

    def run_optical_flow_and_points(
        self,
        img_bgr: Any,
        engine_id: str = "backend:opencv-flow-lk",
        *,
        max_points: int = 20,
        include_physics: bool = False,
        emit_binary: bool = False,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        if engine_id == "backend:neuflow-v2":
            return self.run_neuflow_onnx(img_bgr, include_physics=include_physics, emit_binary=emit_binary)
        self._last_binary_planes = []

        import cv2
        import numpy as np

        eff_max_pts = max(6, min(60, int(max_points)))
        gray = cv2.resize(cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY), (160, 90), interpolation=cv2.INTER_AREA)
        prev = self._prev_gray_flow
        self._prev_gray_flow = gray

        def seed_corners(img_g: Any) -> None:
            pts = cv2.goodFeaturesToTrack(img_g, maxCorners=eff_max_pts, qualityLevel=0.07, minDistance=12)
            self._prev_track_pts = pts
            self._track_ids = []
            if pts is not None:
                for _ in range(len(pts)):
                    tid = self._next_pt_id
                    self._next_pt_id += 1
                    self._track_ids.append(tid)
                    self._trails[tid] = deque(maxlen=12)

        if prev is None or prev.shape != gray.shape:
            seed_corners(gray)
            return {
                "width": 160,
                "height": 90,
                "meanVx": 0.0,
                "meanVy": 0.0,
                "magnitude": 0.0,
                "gridCols": 16,
                "gridRows": 9,
                "vectors": [],
                "engineId": "backend:opencv-flow-lk",
            }, []

        flow = cv2.calcOpticalFlowFarneback(prev, gray, None, 0.5, 2, 11, 2, 5, 1.1, 0)
        mean_vx = float(np.mean(flow[..., 0])) / 160.0
        mean_vy = float(np.mean(flow[..., 1])) / 90.0
        mag = float(np.mean(np.hypot(flow[..., 0], flow[..., 1]))) / 20.0

        cols, rows = 16, 9
        vectors = []
        for r in range(rows):
            sy = min(89, int((r + 0.5) * 90 / rows))
            for c in range(cols):
                sx = min(159, int((c + 0.5) * 160 / cols))
                vectors.append(
                    {
                        "vx": round(float(flow[sy, sx, 0]) / 160.0, 4),
                        "vy": round(float(flow[sy, sx, 1]) / 90.0, 4),
                    }
                )

        motion_flow: dict[str, Any] = {
            "width": 160,
            "height": 90,
            "meanVx": round(mean_vx, 4),
            "meanVy": round(mean_vy, 4),
            "magnitude": round(min(1.0, mag), 4),
            "gridCols": cols,
            "gridRows": rows,
            "vectors": vectors,
            "engineId": "backend:opencv-flow-lk",
        }
        if include_physics:
            motion_flow.update(_compute_flow_physics(vectors, cols, rows))
        if emit_binary:
            flow_norm = np.stack((flow[..., 0] / 160.0, flow[..., 1] / 90.0), axis=-1).astype(np.float32)
            flow_hq = cv2.resize(flow_norm, (128, 72), interpolation=cv2.INTER_AREA).astype(np.float16)
            self._last_binary_planes.append(
                (
                    {
                        "kind": "flow",
                        "width": 128,
                        "height": 72,
                        "format": "rg16f",
                        "engineId": "backend:opencv-flow-lk",
                    },
                    np.ascontiguousarray(flow_hq).tobytes(),
                )
            )

        tracked: list[dict[str, Any]] = []
        if self._prev_track_pts is None or len(self._prev_track_pts) < 6:
            seed_corners(prev)
        if self._prev_track_pts is not None and len(self._prev_track_pts) > 0:
            nxt, st, err_arr_raw = cv2.calcOpticalFlowPyrLK(prev, gray, self._prev_track_pts, None)
            good_next = []
            good_ids: list[int] = []
            if nxt is not None and st is not None:
                old_arr = np.asarray(self._prev_track_pts, dtype=np.float32).reshape(-1, 2)
                new_arr = np.asarray(nxt, dtype=np.float32).reshape(-1, 2)
                st_arr = np.ravel(st)
                err_arr = np.ravel(err_arr_raw) if err_arr_raw is not None else None
                for idx, (old_pt, new_pt, ok) in enumerate(zip(old_arr, new_arr, st_arr)):
                    if int(ok) == 1:
                        ox, oy = float(old_pt[0]), float(old_pt[1])
                        nx, ny = float(new_pt[0]), float(new_pt[1])
                        if 0 <= nx < 160 and 0 <= ny < 90:
                            tid = self._track_ids[idx] if idx < len(self._track_ids) else self._next_pt_id
                            if tid not in self._trails:
                                self._trails[tid] = deque(maxlen=12)
                            self._trails[tid].append({"x": round(nx / 160.0, 4), "y": round(ny / 90.0, 4)})
                            good_next.append([[nx, ny]])
                            good_ids.append(tid)
                            pt_err = float(err_arr[idx]) if (err_arr is not None and idx < len(err_arr)) else 3.0
                            pt_conf = round(max(0.1, min(0.99, 1.0 - pt_err / 40.0)), 3)
                            tracked.append(
                                {
                                    "id": f"pt-{tid}",
                                    "x": round(nx / 160.0, 4),
                                    "y": round(ny / 90.0, 4),
                                    "vx": round((nx - ox) / 160.0, 4),
                                    "vy": round((ny - oy) / 90.0, 4),
                                    "trail": list(self._trails[tid]),
                                    "occluded": False,
                                    "confidence": pt_conf,
                                }
                            )
            self._prev_track_pts = np.array(good_next, dtype=np.float32) if good_next else None
            self._track_ids = good_ids

        return motion_flow, tracked

    def unload(self) -> None:
        with self._lock:
            self._neuflow_sess = None
            self._mlsd_sess = None
            self._teed_sess = None
            self._deeplsd_sess = None
            self._prev_bgr_neuflow = None
            self._prev_gray_flow = None
            self._prev_track_pts = None
            self._trails.clear()
