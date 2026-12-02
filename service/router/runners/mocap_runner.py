"""Multi-Person Whole-Body 3D Mocap & Feet Runners (Accelerated CoreML/MPS + CPU).

Upgrades:
- Supports configurable accelerator (`auto`, `coreml`, `mps`, `cpu`) and mode (`lightweight`,
  `balanced`, `performance`) from `modelParams`, benchmarking CoreML EP safely against CPU EP
  so Apple Silicon never suffers ONNX CoreML graph-partition stalls.
- Returns ALL people in frame with 133 keypoints (17 body + 6 feet + 68 face + 42 hands),
  extracted 21-pt hands, foot-contact hints, and honest `appliedParams` audit metadata.
"""
from __future__ import annotations

import math
from pathlib import Path
import threading
import time
from typing import Any


def hand_from_21(
    pts_xy: list[tuple[float, float]],
    scores: list[float],
    w: float,
    h: float,
    hand_id: str,
    handedness: str,
    engine_id: str,
    world_pts: list[tuple[float, float, float]] | None = None,
) -> dict[str, Any] | None:
    if len(pts_xy) < 21:
        return None
    valid = [s for s in scores[:21] if s > 0.25]
    if len(valid) < 8:
        return None
    avg_score = sum(valid) / max(1, len(valid))
    from router.hand_geometry import build_spatial_hand

    lms: list[dict[str, float]] = []
    for i in range(21):
        x = max(0.0, min(1.0, float(pts_xy[i][0]) / max(1.0, w)))
        y = max(0.0, min(1.0, float(pts_xy[i][1]) / max(1.0, h)))
        z = float(world_pts[i][2]) if world_pts and i < len(world_pts) else 0.0
        vis = round(max(0.0, min(1.0, float(scores[i]))), 3) if i < len(scores) else 1.0
        lms.append({"x": round(x, 4), "y": round(y, 4), "z": round(z, 4), "visibility": vis})

    world_lms = (
        [
            {"x": round(float(p[0]), 4), "y": round(float(p[1]), 4), "z": round(float(p[2]), 4)}
            for p in world_pts[:21]
        ]
        if world_pts and len(world_pts) >= 21
        else None
    )
    return build_spatial_hand(
        hand_id=hand_id,
        handedness=handedness,
        score=float(avg_score),
        landmarks=lms,
        world_landmarks=world_lms,
        engine_id=engine_id,
        aspect_ratio=float(w) / max(1.0, float(h)),
    )


def _resolve_ort_device(requested_device: str) -> tuple[str, str]:
    """Resolves `rtmlib` device + human-readable provider tag cleanly."""
    req = (requested_device or "auto").strip().lower()
    if req == "cpu":
        return "cpu", "CPUExecutionProvider"
    try:
        import onnxruntime as ort

        avail = ort.get_available_providers()
        if req in ("auto", "coreml") and "CoreMLExecutionProvider" in avail:
            # rtmlib accepts device='cpu' with CoreML EP patched on its ORT sessions, or 'cuda' on NVIDIA
            return "coreml", "CoreMLExecutionProvider"
        if "CUDAExecutionProvider" in avail and req in ("auto", "cuda"):
            return "cuda", "CUDAExecutionProvider"
        if req == "mps" and "CoreMLExecutionProvider" in avail:
            return "coreml", "CoreMLExecutionProvider"
    except Exception:
        pass
    return "cpu", "CPUExecutionProvider"


def _tune_rtmlib_sessions(model: Any, *, prefer_coreml: bool) -> str:
    """Upgrades rtmlib ONNX sessions safely:
    - `det_model` (YOLOX) stays on tuned 6-thread CPU EP because its dynamic-shape NMS output
      (`{0}` elements when no person is in frame) crashes CoreMLExecutionProvider.
    - `pose_model` (RTMW3D-x / RTMPose) has static tensor shapes (510/513 nodes on CoreML) and
      runs cleanly on CoreML EP when `prefer_coreml=True`!
    """
    try:
        import onnxruntime as ort

        avail = ort.get_available_providers()
    except Exception:
        return "CPUExecutionProvider"

    active_provider = "CPUExecutionProvider"
    for attr in ("det_model", "pose_model"):
        sub = getattr(model, attr, None)
        if sub is None:
            continue
        sess = getattr(sub, "session", None)
        model_path = getattr(sub, "onnx_model", None)
        if sess is None or not model_path:
            continue
        use_coreml = bool(prefer_coreml and attr == "pose_model" and "CoreMLExecutionProvider" in avail)
        try:
            so = ort.SessionOptions()
            so.intra_op_num_threads = 6
            so.inter_op_num_threads = 2
            so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            providers: list[Any]
            if use_coreml:
                providers = [
                    ("CoreMLExecutionProvider", {"ModelFormat": "MLProgram", "MLComputeUnits": "ALL"}),
                    "CPUExecutionProvider",
                ]
            else:
                providers = ["CPUExecutionProvider"]
            new_sess = ort.InferenceSession(str(model_path), sess_options=so, providers=providers)
            sub.session = new_sess
            used = new_sess.get_providers()
            if attr == "pose_model" and used and used[0] == "CoreMLExecutionProvider":
                active_provider = "CoreMLExecutionProvider"
        except Exception:
            pass
    return active_provider


class MocapRunner:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._rtmw_model: Any = None
        self._rtmw_is_3d = False
        self._rtmw_failed = False
        self._rtmw_mode = "balanced"
        self._rtmw_device = "auto"
        self._rtmw_provider = "CPUExecutionProvider"
        self._rtmo_model: Any = None
        self._rtmo_failed = False
        self._rtmo_provider = "CPUExecutionProvider"
        self._prev_foot_y: dict[str, tuple[float, float]] = {}
        self._rtmw_tracked_bboxes: list[list[float]] = []
        self._rtmw_det_frame_idx: int = 0
        self._rtmw_last_det_mono: float = 0.0
        self._rtmw_last_shape: tuple[int, int] = (0, 0)

    def _ensure_rtmw(self, mode: str = "balanced", device: str = "auto") -> Any:
        norm_mode = mode if mode in ("lightweight", "balanced", "performance") else "balanced"
        norm_dev = (device or "auto").strip().lower()
        if (
            self._rtmw_model is not None
            and self._rtmw_mode == norm_mode
            and self._rtmw_device == norm_dev
        ):
            return self._rtmw_model
        if self._rtmw_failed and self._rtmw_mode == norm_mode and self._rtmw_device == norm_dev:
            return None
        with self._lock:
            if (
                self._rtmw_model is not None
                and self._rtmw_mode == norm_mode
                and self._rtmw_device == norm_dev
            ):
                return self._rtmw_model
            self._rtmw_model = None
            self._rtmw_failed = False
            self._rtmw_mode = norm_mode
            self._rtmw_device = norm_dev
            resolved_dev, _ = _resolve_ort_device(norm_dev)
            rtm_dev = "cuda" if resolved_dev == "cuda" else "cpu"
            try:
                import rtmlib

                if hasattr(rtmlib, "Wholebody3d"):
                    modes = getattr(rtmlib.Wholebody3d, "MODE", {"balanced": {}})
                    pick_mode = norm_mode if norm_mode in modes else ("balanced" if "balanced" in modes else next(iter(modes.keys()), "balanced"))
                    model = rtmlib.Wholebody3d(mode=pick_mode, backend="onnxruntime", device=rtm_dev)
                    self._rtmw_is_3d = True
                elif hasattr(rtmlib, "Wholebody"):
                    model = rtmlib.Wholebody(mode=norm_mode, backend="onnxruntime", device=rtm_dev)
                    self._rtmw_is_3d = False
                else:
                    self._rtmw_failed = True
                    return None

                # Prefer CoreML EP on Apple Silicon for static pose_model; benchmark pose_model directly
                # (avoid passing an empty black image through YOLOX det_model!)
                prefer_coreml = resolved_dev == "coreml"
                self._rtmw_provider = _tune_rtmlib_sessions(model, prefer_coreml=prefer_coreml)
                if prefer_coreml and self._rtmw_provider == "CoreMLExecutionProvider":
                    try:
                        import numpy as np

                        probe = np.zeros((288, 512, 3), dtype=np.uint8)
                        pose_sub = getattr(model, "pose_model", None)
                        if pose_sub is not None:
                            pose_sub(probe, bboxes=[[64, 16, 448, 272]])  # warmup compile
                            t0 = time.perf_counter()
                            pose_sub(probe, bboxes=[[64, 16, 448, 272]])
                            coreml_ms = (time.perf_counter() - t0) * 1000.0
                            if coreml_ms > 220.0:
                                self._rtmw_provider = _tune_rtmlib_sessions(model, prefer_coreml=False)
                    except Exception:
                        self._rtmw_provider = _tune_rtmlib_sessions(model, prefer_coreml=False)
                self._rtmw_model = model
            except Exception:
                self._rtmw_failed = True
            return self._rtmw_model

    def _ensure_rtmo(self, mode: str = "lightweight", device: str = "auto") -> Any:
        if self._rtmo_model is not None or self._rtmo_failed:
            return self._rtmo_model
        with self._lock:
            if self._rtmo_model is not None or self._rtmo_failed:
                return self._rtmo_model
            resolved_dev, _ = _resolve_ort_device(device)
            rtm_dev = "cuda" if resolved_dev == "cuda" else "cpu"
            try:
                import rtmlib

                if hasattr(rtmlib, "BodyWithFeet"):
                    model = rtmlib.BodyWithFeet(mode=mode if mode in ("lightweight", "balanced", "performance") else "lightweight", backend="onnxruntime", device=rtm_dev)
                elif hasattr(rtmlib, "Body"):
                    model = rtmlib.Body(mode="lightweight", backend="onnxruntime", device=rtm_dev)
                else:
                    self._rtmo_failed = True
                    return None
                self._rtmo_provider = _tune_rtmlib_sessions(model, prefer_coreml=False)
                self._rtmo_model = model
            except Exception:
                self._rtmo_failed = True
            return self._rtmo_model

    def run_rtmw3d_multi(
        self,
        img_bgr: Any,
        max_people: int = 6,
        *,
        mode: str = "balanced",
        device: str = "auto",
        mirror_x: bool = False,
        operator_bbox_norm: dict[str, float] | None = None,
    ) -> dict[str, Any] | None:
        """Multi-person (or strict single-operator ROI) 133-pt Whole-Body 3D (body + 6 feet + 68 face + 42 hands)."""
        model = self._ensure_rtmw(mode=mode, device=device)
        if model is None:
            return None
        h, w = img_bgr.shape[:2]
        # Keypoint-guided tracking between periodic YOLOX refreshes:
        # `pose_model` (RTMW3D-x) runs in ~48ms on CoreML, whereas `yolox_m` CPU detection takes ~550ms.
        # When Stage-0 Single-Operator Isolation supplies `operator_bbox_norm`, pass it directly to
        # `pose_sub` so mocap runs STRICTLY on the locked operator and ignores all bystanders!
        now_mono = time.monotonic()
        pose_sub = getattr(model, "pose_model", None)
        det_sub = getattr(model, "det_model", None)
        explicit_op_bbox: list[list[float]] | None = None
        if isinstance(operator_bbox_norm, dict) and pose_sub is not None:
            ox = max(0.0, min(0.95, float(operator_bbox_norm.get("x", 0.0))))
            oy = max(0.0, min(0.95, float(operator_bbox_norm.get("y", 0.0))))
            ow = max(0.08, min(1.0 - ox, float(operator_bbox_norm.get("w", 0.5))))
            oh = max(0.10, min(1.0 - oy, float(operator_bbox_norm.get("h", 0.6))))
            explicit_op_bbox = [[ox * w, oy * h, (ox + ow) * w, (oy + oh) * h]]

        need_det = (
            explicit_op_bbox is None
            and (
                pose_sub is None
                or det_sub is None
                or not self._rtmw_tracked_bboxes
                or self._rtmw_last_shape != (h, w)
                or self._rtmw_det_frame_idx >= 24
                or (now_mono - self._rtmw_last_det_mono) >= 2.5
            )
        )
        used_tracked_bbox = False
        if explicit_op_bbox is not None and pose_sub is not None:
            res = pose_sub(img_bgr, bboxes=explicit_op_bbox)
            self._rtmw_tracked_bboxes = explicit_op_bbox
            self._rtmw_last_shape = (h, w)
            used_tracked_bbox = True
        elif not need_det and pose_sub is not None:
            res = pose_sub(img_bgr, bboxes=self._rtmw_tracked_bboxes)
            self._rtmw_det_frame_idx += 1
            used_tracked_bbox = True
        else:
            res = model(img_bgr)
            self._rtmw_det_frame_idx = 0
            self._rtmw_last_det_mono = time.monotonic()
            self._rtmw_last_shape = (h, w)
        if not isinstance(res, tuple) or len(res) < 2:
            self._rtmw_tracked_bboxes = []
            return None

        if self._rtmw_is_3d and len(res) >= 4:
            kpts_3d, scores, _simcc, kpts_2d = res[0], res[1], res[2], res[3]
        else:
            kpts_2d, scores = res[0], res[1]
            kpts_3d = None

        # If keypoint-tracked crop lost the person (mean body score dropped), invalidate immediately
        # and re-run full YOLOX detector so empty rooms never ghost.
        if used_tracked_bbox and kpts_2d is not None and len(kpts_2d) > 0:
            best_sc = max(
                (float(sum(float(v) for v in scores[i][:17]) / max(1, min(17, len(scores[i])))) for i in range(len(kpts_2d))),
                default=0.0,
            )
            if best_sc < 0.30:
                self._rtmw_tracked_bboxes = []
                res = model(img_bgr)
                self._rtmw_det_frame_idx = 0
                self._rtmw_last_det_mono = now_mono
                if not isinstance(res, tuple) or len(res) < 2:
                    return None
                if self._rtmw_is_3d and len(res) >= 4:
                    kpts_3d, scores, _simcc, kpts_2d = res[0], res[1], res[2], res[3]
                else:
                    kpts_2d, scores = res[0], res[1]
                    kpts_3d = None

        meta = {
            "mode": self._rtmw_mode,
            "device": self._rtmw_device,
            "provider": self._rtmw_provider,
            "is3D": self._rtmw_is_3d,
            "trackedCrop": used_tracked_bbox,
        }

        if kpts_2d is None or len(kpts_2d) == 0:
            self._rtmw_tracked_bboxes = []
            return {"pose": None, "poses": [], "hands": [], "appliedParams": meta}

        # Update next-frame padded tracking bboxes from confident 2D keypoints
        next_bboxes: list[list[float]] = []
        for pi in range(min(max_people, len(kpts_2d))):
            pts_i = kpts_2d[pi]
            sc_i = scores[pi]
            xs_p = [float(pts_i[j][0]) for j in range(min(23, len(pts_i))) if j < len(sc_i) and float(sc_i[j]) > 0.28]
            ys_p = [float(pts_i[j][1]) for j in range(min(23, len(pts_i))) if j < len(sc_i) and float(sc_i[j]) > 0.28]
            if len(xs_p) >= 4:
                x1, x2 = min(xs_p), max(xs_p)
                y1, y2 = min(ys_p), max(ys_p)
                pad_x = max(24.0, (x2 - x1) * 0.28)
                pad_y = max(24.0, (y2 - y1) * 0.28)
                next_bboxes.append([
                    max(0.0, x1 - pad_x),
                    max(0.0, y1 - pad_y),
                    min(float(w), x2 + pad_x),
                    min(float(h), y2 + pad_y),
                ])
        self._rtmw_tracked_bboxes = next_bboxes

        poses: list[dict[str, Any]] = []
        all_hands: list[dict[str, Any]] = []

        for person_idx in range(min(max_people, len(kpts_2d))):
            p2d = kpts_2d[person_idx]
            sc = scores[person_idx]
            p3d = kpts_3d[person_idx] if (kpts_3d is not None and person_idx < len(kpts_3d)) else None

            # Convert RTMPose3d SimCC coordinates (x_crop in 0..288, y_crop in 0..384 +Y down, z_m in meters -Z near)
            # into root-relative metric 3D meters in right-handed Three.js space (+X right, +Y up, +Z toward camera).
            px_per_m = 175.0
            root_cx = 144.0
            root_cy = 240.0
            root_cz = 0.0
            if p3d is not None and len(p3d) >= 13:
                sc_lsh = float(sc[5]) if len(sc) > 5 else 0.0
                sc_rsh = float(sc[6]) if len(sc) > 6 else 0.0
                sc_lhip = float(sc[11]) if len(sc) > 11 else 0.0
                sc_rhip = float(sc[12]) if len(sc) > 12 else 0.0
                sh_ok = sc_lsh > 0.3 and sc_rsh > 0.3
                hip_ok = sc_lhip > 0.3 and sc_rhip > 0.3
                sh_cx = (float(p3d[5][0]) + float(p3d[6][0])) * 0.5
                sh_cy = (float(p3d[5][1]) + float(p3d[6][1])) * 0.5
                sh_cz = (float(p3d[5][2]) + float(p3d[6][2])) * 0.5
                sh_span_crop = math.hypot(float(p3d[5][0]) - float(p3d[6][0]), float(p3d[5][1]) - float(p3d[6][1]))
                if sh_ok and hip_ok:
                    hip_cx = (float(p3d[11][0]) + float(p3d[12][0])) * 0.5
                    hip_cy = (float(p3d[11][1]) + float(p3d[12][1])) * 0.5
                    hip_cz = (float(p3d[11][2]) + float(p3d[12][2])) * 0.5
                    torso_crop = math.hypot(hip_cx - sh_cx, hip_cy - sh_cy)
                    est_torso = torso_crop / 0.48 if torso_crop > 18.0 else 0.0
                    est_sh = sh_span_crop / 0.39 if sh_span_crop > 16.0 else 0.0
                    if est_torso > 40.0 and est_sh > 40.0:
                        px_per_m = est_torso * 0.65 + est_sh * 0.35
                    elif est_torso > 40.0:
                        px_per_m = est_torso
                    elif est_sh > 40.0:
                        px_per_m = est_sh
                    root_cx, root_cy, root_cz = hip_cx, hip_cy, hip_cz
                elif sh_ok and sh_span_crop > 16.0:
                    px_per_m = max(60.0, min(500.0, sh_span_crop / 0.39))
                    root_cx = sh_cx
                    root_cy = sh_cy + 0.48 * px_per_m
                    root_cz = sh_cz
                px_per_m = max(60.0, min(500.0, px_per_m))

            lms2d = []
            world3d = []
            min_x, max_x, min_y, max_y = 1.0, 0.0, 1.0, 0.0
            for i in range(len(p2d)):
                raw_x = float(p2d[i][0]) / max(1.0, float(w))
                raw_y = float(p2d[i][1]) / max(1.0, float(h))
                x = max(0.0, min(1.0, raw_x))
                y = max(0.0, min(1.0, raw_y))
                vis = float(sc[i]) if i < len(sc) else 0.5
                if raw_x < -0.02 or raw_x > 1.02 or raw_y < -0.02 or raw_y > 1.02:
                    vis = min(vis, 0.12)
                if i < 23 and vis > 0.25:
                    min_x = min(min_x, x); max_x = max(max_x, x)
                    min_y = min(min_y, y); max_y = max(max_y, y)
                if p3d is not None and i < len(p3d):
                    wx = (float(p3d[i][0]) - root_cx) / px_per_m
                    wy = -(float(p3d[i][1]) - root_cy) / px_per_m
                    wz = -(float(p3d[i][2]) - root_cz)
                    world3d.append({
                        "x": round(wx, 4),
                        "y": round(wy, 4),
                        "z": round(wz, 4),
                        "visibility": round(vis, 3),
                    })
                    z_out = wz
                else:
                    z_out = 0.0
                lms2d.append({"x": round(x, 4), "y": round(y, 4), "z": round(z_out, 4), "visibility": round(vis, 3)})

            mean_sc = float(sum(float(v) for v in sc[:17]) / max(1, min(17, len(sc))))
            # Foot ground-contact hint from ankle/toe stability (only when ankles are actually visible in-frame!)
            pid = f"rtmw-{person_idx}"
            l_ank_vis = lms2d[15]["visibility"] if len(lms2d) > 15 else 0.0
            r_ank_vis = lms2d[16]["visibility"] if len(lms2d) > 16 else 0.0
            l_foot_y = lms2d[15]["y"] if len(lms2d) > 15 else 0.9
            r_foot_y = lms2d[16]["y"] if len(lms2d) > 16 else 0.9
            prev_fy = self._prev_foot_y.get(pid)
            if l_ank_vis < 0.3 and r_ank_vis < 0.3:
                l_contact = False
                r_contact = False
            elif prev_fy is not None:
                l_contact = l_ank_vis >= 0.3 and abs(l_foot_y - prev_fy[0]) < 0.018 and l_foot_y >= max_y - 0.07
                r_contact = r_ank_vis >= 0.3 and abs(r_foot_y - prev_fy[1]) < 0.018 and r_foot_y >= max_y - 0.07
            else:
                l_contact = l_ank_vis >= 0.3
                r_contact = r_ank_vis >= 0.3
            self._prev_foot_y[pid] = (l_foot_y, r_foot_y)

            pose_obj: dict[str, Any] = {
                "id": pid,
                "rigFormat": "rtmw-133",
                "hasFeet": len(p2d) >= 23,
                "worldMirrored": bool(mirror_x),
                "footContact": {"left": bool(l_contact), "right": bool(r_contact)},
                "landmarks": lms2d,
                "bbox": {
                    "x": round(max(0.0, min_x - 0.04), 4),
                    "y": round(max(0.0, min_y - 0.04), 4),
                    "w": round(max(0.08, min(1.0, (max_x - min_x) + 0.08)), 4),
                    "h": round(max(0.12, min(1.0, (max_y - min_y) + 0.08)), 4),
                    "score": round(min(1.0, mean_sc), 3),
                },
                "score": round(min(1.0, mean_sc), 3),
                "engineId": "backend:rtmw3d",
            }
            if world3d:
                pose_obj["worldLandmarks"] = world3d
                # Estimate metric root position in camera-stage coordinates from 2D shoulder/hip framing
                sh_span_norm = (
                    math.hypot(lms2d[5]["x"] - lms2d[6]["x"], lms2d[5]["y"] - lms2d[6]["y"])
                    if len(lms2d) > 6
                    else 0.22
                )
                est_z = max(0.6, min(4.8, 0.36 / max(0.07, sh_span_norm)))
                center_x_norm = (
                    (lms2d[11]["x"] + lms2d[12]["x"]) * 0.5
                    if len(lms2d) > 12 and lms2d[11]["visibility"] > 0.3 and lms2d[12]["visibility"] > 0.3
                    else ((lms2d[5]["x"] + lms2d[6]["x"]) * 0.5 if len(lms2d) > 6 else 0.5)
                )
                pose_obj["rootMeters"] = {
                    "x": round((center_x_norm - 0.5) * est_z * 1.15, 3),
                    "y": 0.94,
                    "z": round(est_z, 3),
                }
            poses.append(pose_obj)

            if len(p2d) >= 133:
                left_pts = [(float(p2d[i][0]), float(p2d[i][1])) for i in range(91, 112)]
                left_sc = [float(sc[i]) for i in range(91, 112)]
                left_w = [(world3d[i]["x"], world3d[i]["y"], world3d[i]["z"]) for i in range(91, 112)] if len(world3d) >= 133 else None
                lh = hand_from_21(left_pts, left_sc, float(w), float(h), f"rtmw-p{person_idx}-left", "Left", "backend:rtmw3d", left_w)
                if lh:
                    all_hands.append(lh)

                right_pts = [(float(p2d[i][0]), float(p2d[i][1])) for i in range(112, 133)]
                right_sc = [float(sc[i]) for i in range(112, 133)]
                right_w = [(world3d[i]["x"], world3d[i]["y"], world3d[i]["z"]) for i in range(112, 133)] if len(world3d) >= 133 else None
                rh = hand_from_21(right_pts, right_sc, float(w), float(h), f"rtmw-p{person_idx}-right", "Right", "backend:rtmw3d", right_w)
                if rh:
                    all_hands.append(rh)

        return {"pose": poses[0] if poses else None, "poses": poses, "hands": all_hands, "appliedParams": meta}

    def run_rtmo_multi(
        self,
        img_bgr: Any,
        max_people: int = 8,
        *,
        mode: str = "lightweight",
        device: str = "auto",
        mirror_x: bool = False,
    ) -> dict[str, Any] | None:
        """One-stage real-time multi-person body pose via rtmlib RTMO / Body."""
        model = self._ensure_rtmo(mode=mode, device=device)
        if model is None:
            return None
        h, w = img_bgr.shape[:2]
        res = model(img_bgr)
        if not isinstance(res, tuple) or len(res) < 2:
            return None
        kpts_2d, scores = res[0], res[1]
        meta = {"mode": mode, "device": device, "provider": self._rtmo_provider}
        if kpts_2d is None or len(kpts_2d) == 0:
            return {"pose": None, "poses": [], "appliedParams": meta}

        poses: list[dict[str, Any]] = []
        for pi in range(min(max_people, len(kpts_2d))):
            p2d = kpts_2d[pi]
            sc = scores[pi]
            lms = []
            min_x, max_x, min_y, max_y = 1.0, 0.0, 1.0, 0.0
            for i in range(len(p2d)):
                x = max(0.0, min(1.0, float(p2d[i][0]) / max(1.0, float(w))))
                y = max(0.0, min(1.0, float(p2d[i][1]) / max(1.0, float(h))))
                vis = float(sc[i]) if i < len(sc) else 0.5
                if vis > 0.25:
                    min_x = min(min_x, x); max_x = max(max_x, x)
                    min_y = min(min_y, y); max_y = max(max_y, y)
                lms.append({"x": round(x, 4), "y": round(y, 4), "z": 0.0, "visibility": round(vis, 3)})
            mean_sc = float(sum(float(v) for v in sc[:17]) / max(1, min(17, len(sc))))
            poses.append(
                {
                    "id": f"rtmo-{pi}",
                    "rigFormat": "halpe-26" if len(p2d) >= 23 else "rtmw-133",
                    "hasFeet": len(p2d) >= 23,
                    "worldMirrored": bool(mirror_x),
                    "landmarks": lms,
                    "bbox": {
                        "x": round(max(0.0, min_x - 0.04), 4),
                        "y": round(max(0.0, min_y - 0.04), 4),
                        "w": round(max(0.08, min(1.0, (max_x - min_x) + 0.08)), 4),
                        "h": round(max(0.12, min(1.0, (max_y - min_y) + 0.08)), 4),
                        "score": round(min(1.0, mean_sc), 3),
                    },
                    "score": round(min(1.0, mean_sc), 3),
                    "engineId": "backend:rtmo",
                }
            )
        return {"pose": poses[0] if poses else None, "poses": poses, "appliedParams": meta}

    def unload(self) -> None:
        with self._lock:
            self._rtmw_model = None
            self._rtmo_model = None
            self._prev_foot_y.clear()
            self._rtmw_tracked_bboxes = []
            self._rtmw_det_frame_idx = 0
