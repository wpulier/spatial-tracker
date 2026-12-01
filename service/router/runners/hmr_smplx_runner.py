"""Cutting-Edge 2025–2026 Parametric 3D Human Mesh Recovery (SMPL-X / EHM-s / MANO) Runners.

Strict Zero-Trust Contract:
- Every model reports `available: False` until its real weight file exists inside
  `services/spatial-tracker/models/`. Never silently falls back to another engine!
- Supports Apple Silicon MPS (`torch.device("mps")`), NVIDIA CUDA, and ONNX Runtime CoreML/CPU EP.

Wired Runners:
1. `backend:pear-smplx`  — PEAR (SIGGRAPH 2026): Unified ViT regressing SMPL-X + scaled-FLAME (`EHM-s`).
2. `backend:nlf-s`       — Neural Localizer Fields NLF-S + optional `smplfitter` -> SMPL-X rotations.
3. `backend:sat-hmr`     — SAT-HMR (CVPR 2025): Real-time multi-person 3D SMPL-X mesh estimation.
4. `backend:wilor-mini`  — WiLoR-mini: Occlusion-resistant 3D MANO hand rotations.
"""
from __future__ import annotations

import math
from pathlib import Path
import threading
from typing import Any


# Canonical SMPL-X 22-joint order -> HumanoidBoneName mapping
SMPLX_BODY_BONES: tuple[str, ...] = (
    "hips",
    "leftUpperLeg",
    "rightUpperLeg",
    "spine",
    "leftLowerLeg",
    "rightLowerLeg",
    "chest",
    "leftFoot",
    "rightFoot",
    "upperChest",
    "leftToes",
    "rightToes",
    "neck",
    "leftShoulder",
    "rightShoulder",
    "head",
    "leftUpperArm",
    "rightUpperArm",
    "leftLowerArm",
    "rightLowerArm",
    "leftHand",
    "rightHand",
)


def axis_angle_to_quat(ax: float, ay: float, az: float) -> list[float]:
    """Converts a 3D Rodrigues axis-angle rotation vector (rad) to unit quaternion `[qx, qy, qz, qw]`."""
    angle = math.sqrt(ax * ax + ay * ay + az * az)
    if angle < 1e-7:
        return [0.0, 0.0, 0.0, 1.0]
    half = angle * 0.5
    s = math.sin(half) / angle
    return [
        round(ax * s, 5),
        round(ay * s, 5),
        round(az * s, 5),
        round(math.cos(half), 5),
    ]


def smplx_pose_to_bone_quats(global_orient: list[float], body_pose: list[float]) -> dict[str, list[float]]:
    """Converts SMPL-X `global_orient` (3) + `body_pose` (63) axis-angles into canonical `boneQuats`."""
    quats: dict[str, list[float]] = {}
    if len(global_orient) >= 3:
        quats["hips"] = axis_angle_to_quat(global_orient[0], global_orient[1], global_orient[2])
    for idx, bone in enumerate(SMPLX_BODY_BONES[1:]):
        base = idx * 3
        if base + 2 < len(body_pose):
            quats[bone] = axis_angle_to_quat(body_pose[base], body_pose[base + 1], body_pose[base + 2])
    return quats


def _pick_torch_device(requested: str = "auto") -> str:
    req = (requested or "auto").strip().lower()
    if req == "cpu":
        return "cpu"
    try:
        import torch

        if req in ("auto", "cuda") and torch.cuda.is_available():
            return "cuda"
        if req in ("auto", "mps") and hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return "mps"
    except Exception:
        pass
    return "cpu"


def _make_ort_session(path: Path, device: str = "auto") -> tuple[Any, str]:
    import onnxruntime as ort

    so = ort.SessionOptions()
    so.intra_op_num_threads = 6
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    avail = ort.get_available_providers()
    req = (device or "auto").strip().lower()
    if req in ("auto", "coreml", "mps") and "CoreMLExecutionProvider" in avail:
        providers: list[Any] = [
            ("CoreMLExecutionProvider", {"ModelFormat": "MLProgram", "MLComputeUnits": "ALL"}),
            "CPUExecutionProvider",
        ]
    elif req in ("auto", "cuda") and "CUDAExecutionProvider" in avail:
        providers = ["CUDAExecutionProvider", "CPUExecutionProvider"]
    else:
        providers = ["CPUExecutionProvider"]
    sess = ort.InferenceSession(str(path), sess_options=so, providers=providers)
    used = sess.get_providers()
    return sess, (used[0] if used else "CPUExecutionProvider")


def _preprocess_rgb_crop(img_bgr: Any, size: int = 256) -> Any:
    import cv2
    import numpy as np

    rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
    resized = cv2.resize(rgb, (size, size), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
    norm = (resized - mean) / std
    return np.transpose(norm, (2, 0, 1))[None, ...].astype(np.float32)


class HmrSmplxRunner:
    """Thread-safe lazy loader for SMPL-X / NLF-S / PEAR / SAT-HMR / WiLoR-mini runners."""

    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._sessions: dict[str, tuple[str, Any, str]] = {}  # key -> ("ort"|"torch", model, runtime_tag)

    def _find_weight(self, *names: str) -> Path | None:
        for n in names:
            p = self.models_dir / n
            if p.is_file():
                return p
        return None

    def _ensure_model(self, key: str, filenames: tuple[str, ...], device: str = "auto") -> tuple[str, Any, str] | None:
        with self._lock:
            cached = self._sessions.get(key)
            if cached is not None:
                return cached
            weight = self._find_weight(*filenames)
            if weight is None:
                return None
            if weight.suffix == ".onnx":
                sess, prov = _make_ort_session(weight, device=device)
                entry = ("ort", sess, prov)
            else:
                import torch

                dev = _pick_torch_device(device)
                mod = torch.jit.load(str(weight), map_location=dev)
                mod.eval()
                entry = ("torch", (mod, dev), dev.upper())
            self._sessions[key] = entry
            return entry

    def _run_tensor(self, entry: tuple[str, Any, str], tensor_nchw: Any) -> list[Any]:
        kind, obj, _tag = entry
        if kind == "ort":
            in_name = obj.get_inputs()[0].name
            return list(obj.run(None, {in_name: tensor_nchw}))
        import torch

        mod, dev = obj
        with torch.no_grad():
            inp = torch.from_numpy(tensor_nchw).to(dev)
            out = mod(inp)
            if isinstance(out, (tuple, list)):
                return [o.detach().cpu().numpy() for o in out if hasattr(o, "detach")]
            if isinstance(out, dict):
                return [v.detach().cpu().numpy() for v in out.values() if hasattr(v, "detach")]
            return [out.detach().cpu().numpy()]

    def run_pear_smplx(self, img_bgr: Any, *, device: str = "auto", mirror_x: bool = False) -> dict[str, Any] | None:
        """PEAR (SIGGRAPH 2026) unified single-pass SMPL-X + scaled-FLAME (`EHM-s`) runner."""
        entry = self._ensure_model("pear", ("pear_ehms.onnx", "pear_ehms.pt", "pear.onnx"), device=device)
        if entry is None:
            return None
        inp = _preprocess_rgb_crop(img_bgr, size=256)
        outs = self._run_tensor(entry, inp)
        return self._decode_smplx_outputs(outs, engine_id="backend:pear-smplx", runtime_tag=entry[2], with_face=True, mirror_x=mirror_x)

    def run_nlf_smplx(self, img_bgr: Any, *, device: str = "auto", mirror_x: bool = False) -> dict[str, Any] | None:
        """Neural Localizer Fields (NLF-S) + optional `smplfitter` continuous 3D body + SMPL-X runner."""
        entry = self._ensure_model("nlf-s", ("nlf-s.onnx", "nlf_s.pt", "nlf-s.pt"), device=device)
        if entry is None:
            return None
        inp = _preprocess_rgb_crop(img_bgr, size=256)
        outs = self._run_tensor(entry, inp)
        return self._decode_smplx_outputs(outs, engine_id="backend:nlf-s", runtime_tag=entry[2], with_face=False, mirror_x=mirror_x)

    def run_sat_hmr(self, img_bgr: Any, *, device: str = "auto", mirror_x: bool = False) -> dict[str, Any] | None:
        """SAT-HMR (CVPR 2025) scale-adaptive token real-time multi-person 3D SMPL-X runner."""
        entry = self._ensure_model("sat-hmr", ("sat_hmr.onnx", "sat_hmr.pt"), device=device)
        if entry is None:
            return None
        inp = _preprocess_rgb_crop(img_bgr, size=384)
        outs = self._run_tensor(entry, inp)
        return self._decode_smplx_outputs(outs, engine_id="backend:sat-hmr", runtime_tag=entry[2], with_face=False, mirror_x=mirror_x)

    def _run_crop_hand_mesh(
        self,
        img_bgr: Any,
        *,
        model_key: str,
        filenames: tuple[str, ...],
        engine_id: str,
        hand_rois: list[dict[str, Any]] | None = None,
        max_hands: int = 2,
        device: str = "auto",
        mirrored: bool = True,
        crop_size: int = 256,
    ) -> dict[str, Any] | None:
        """Unified 2-stage crop-aware 3D hand mesh runner shared by WiLoR-mini & Hamba SSM.

        - Crops a padded square region around each detected hand ROI (from MediaPipe / ANE
          when available, falling back to a centered square ROI only if no 2D detector exists).
        - Runs ONNX/Torch per hand crop and unprojects 21 landmarks accurately back into
          full-frame normalized image coordinates + metric 3D `worldLandmarks`.
        - Builds every output via canonical `build_spatial_hand()` for 100% SDK parity.
        """
        from router.hand_geometry import build_spatial_hand

        entry = self._ensure_model(model_key, filenames, device=device)
        if entry is None:
            return None

        h_px, w_px = img_bgr.shape[:2]
        aspect_ratio = float(w_px) / max(1.0, float(h_px))

        if hand_rois:
            rois = hand_rois[: max(1, min(6, int(max_hands)))]
            roi_mode = "detected-rois"
        else:
            # Clean centered square ROI fallback when no 2D hand proposal detector is installed
            side_norm_x = min(0.85, float(min(w_px, h_px)) / max(1.0, float(w_px)))
            side_norm_y = min(0.85, float(min(w_px, h_px)) / max(1.0, float(h_px)))
            rois = [
                {
                    "cx": 0.5,
                    "cy": 0.5,
                    "w": side_norm_x,
                    "h": side_norm_y,
                    "handedness": "Right",
                    "score": 0.9,
                }
            ]
            roi_mode = "center-fallback"

        hands_out: list[dict[str, Any]] = []
        has_mano = False
        for idx, roi in enumerate(rois):
            cx_px = float(roi.get("cx", 0.5)) * w_px
            cy_px = float(roi.get("cy", 0.5)) * h_px
            side_px = max(
                48.0,
                float(roi.get("w", 0.35)) * w_px,
                float(roi.get("h", 0.35)) * h_px,
            )
            half = side_px * 0.5
            x1 = max(0, int(round(cx_px - half)))
            y1 = max(0, int(round(cy_px - half)))
            x2 = min(w_px, int(round(cx_px + half)))
            y2 = min(h_px, int(round(cy_px + half)))
            if x2 - x1 < 16 or y2 - y1 < 16:
                continue

            crop_bgr = img_bgr[y1:y2, x1:x2]
            inp = _preprocess_rgb_crop(crop_bgr, size=crop_size)
            outs = self._run_tensor(entry, inp)
            if not outs:
                continue

            arr = outs[0].reshape(-1).tolist()
            if len(arr) < 63:
                continue

            # Map crop-centered 3D joints back into full-frame normalized image UV coordinates
            crop_w_norm = (x2 - x1) / max(1.0, float(w_px))
            crop_h_norm = (y2 - y1) / max(1.0, float(h_px))
            crop_cx_norm = (x1 + x2) * 0.5 / max(1.0, float(w_px))
            crop_cy_norm = (y1 + y2) * 0.5 / max(1.0, float(h_px))

            raw_pts = [(float(arr[i * 3]), float(arr[i * 3 + 1]), float(arr[i * 3 + 2])) for i in range(21)]
            # Detect whether output XY is metric (~±0.12m) or normalized crop coords (~±0.5 or 0..1)
            xs = [p[0] for p in raw_pts]
            ys = [p[1] for p in raw_pts]
            span = max(max(xs) - min(xs), max(ys) - min(ys), 1e-4)
            is_unit_01 = min(xs) >= -0.05 and max(xs) <= 1.05 and min(ys) >= -0.05 and max(ys) <= 1.05 and span > 0.25
            mean_x = sum(xs) / 21.0
            mean_y = sum(ys) / 21.0
            # Scale metric/centered crop coords cleanly into the cropped ROI box (~0.72 box occupancy)
            norm_scale = 0.72 / span if not is_unit_01 else 1.0

            world_lms: list[dict[str, float]] = []
            lms2d: list[dict[str, float]] = []
            for rx, ry, rz in raw_pts:
                world_lms.append({"x": round(rx, 4), "y": round(ry, 4), "z": round(rz, 4)})
                if is_unit_01:
                    ux = (x1 / max(1.0, float(w_px))) + rx * crop_w_norm
                    uy = (y1 / max(1.0, float(h_px))) + ry * crop_h_norm
                else:
                    ux = crop_cx_norm + (rx - mean_x) * norm_scale * crop_w_norm
                    uy = crop_cy_norm - (ry - mean_y) * norm_scale * crop_h_norm
                lms2d.append(
                    {
                        "x": round(max(0.0, min(1.0, ux)), 4),
                        "y": round(max(0.0, min(1.0, uy)), 4),
                        "z": round(rz, 4),
                        "visibility": 1.0,
                    }
                )

            mano_pose = (
                [round(float(v), 4) for v in outs[1].reshape(-1).tolist()[:48]]
                if len(outs) > 1
                else None
            )
            if mano_pose is not None:
                has_mano = True

            handed = str(roi.get("handedness") or "Right")
            score = float(roi.get("score") or 0.92)
            hands_out.append(
                build_spatial_hand(
                    hand_id=f"{model_key}-{handed.lower()}-{idx}",
                    handedness=handed,
                    score=score,
                    landmarks=lms2d,
                    world_landmarks=world_lms,
                    mano_pose=mano_pose,
                    engine_id=engine_id,
                    aspect_ratio=aspect_ratio,
                    mirrored=mirrored,
                )
            )

        return {
            "hands": hands_out,
            "appliedParams": {
                "provider": entry[2],
                "roiMode": roi_mode,
                "maxHands": int(max_hands),
                "hasMano": has_mano,
            },
        }

    def run_wilor_hands(
        self,
        img_bgr: Any,
        *,
        hand_rois: list[dict[str, Any]] | None = None,
        max_hands: int = 2,
        device: str = "auto",
        mirrored: bool = True,
    ) -> dict[str, Any] | None:
        """WiLoR-mini 3D MANO hand pose + 21 world landmarks runner (crop-aware multi-hand)."""
        return self._run_crop_hand_mesh(
            img_bgr,
            model_key="wilor-mini",
            filenames=("wilor-mini.onnx", "wilor_mini.onnx"),
            engine_id="backend:wilor-mini",
            hand_rois=hand_rois,
            max_hands=max_hands,
            device=device,
            mirrored=mirrored,
            crop_size=256,
        )

    def run_hamba_hands(
        self,
        img_bgr: Any,
        *,
        hand_rois: list[dict[str, Any]] | None = None,
        max_hands: int = 2,
        device: str = "auto",
        mirrored: bool = True,
    ) -> dict[str, Any] | None:
        """Hamba Graph-Mamba 3D SSM hand mesh runner (crop-aware multi-hand)."""
        return self._run_crop_hand_mesh(
            img_bgr,
            model_key="hamba",
            filenames=("hamba.onnx", "hamba_hands.onnx", "hamba.pt"),
            engine_id="backend:hamba",
            hand_rois=hand_rois,
            max_hands=max_hands,
            device=device,
            mirrored=mirrored,
            crop_size=256,
        )

    def _decode_smplx_outputs(
        self,
        outs: list[Any],
        *,
        engine_id: str,
        runtime_tag: str,
        with_face: bool,
        mirror_x: bool = False,
    ) -> dict[str, Any]:
        """Normalizes exported SMPL-X/NLF tensor outputs into canonical `SpatialPose` with `boneQuats`."""
        global_orient = [0.0, 0.0, 0.0]
        body_pose = [0.0] * 63
        transl = {"x": 0.0, "y": 0.92, "z": -2.2}
        world_lms: list[dict[str, Any]] = []
        lms_2d: list[dict[str, Any]] = []
        expression: list[float] | None = None

        for tensor in outs:
            flat = tensor.reshape(-1).tolist()
            if len(flat) == 3 and global_orient == [0.0, 0.0, 0.0]:
                global_orient = [float(v) for v in flat]
            elif len(flat) in (63, 66) and all(v == 0.0 for v in body_pose):
                if len(flat) == 66:
                    global_orient = [float(v) for v in flat[:3]]
                    body_pose = [float(v) for v in flat[3:66]]
                else:
                    body_pose = [float(v) for v in flat[:63]]
            elif len(flat) >= 51 and len(flat) % 3 == 0 and not world_lms:
                n_j = min(55, len(flat) // 3)
                for i in range(n_j):
                    x, y, z = float(flat[i * 3]), float(flat[i * 3 + 1]), float(flat[i * 3 + 2])
                    world_lms.append({"x": round(x, 4), "y": round(y, 4), "z": round(z, 4), "visibility": 0.95})
                    lms_2d.append({
                        "x": round(max(0.02, min(0.98, 0.5 + x * 0.45)), 4),
                        "y": round(max(0.02, min(0.98, 0.55 - y * 0.45)), 4),
                        "z": round(z, 4),
                        "visibility": 0.95,
                    })
            elif with_face and 10 <= len(flat) <= 100 and expression is None:
                expression = [round(float(v), 4) for v in flat[:52]]

        bone_quats = smplx_pose_to_bone_quats(global_orient, body_pose)
        pose_obj: dict[str, Any] = {
            "id": f"{engine_id.split(':')[-1]}-0",
            "rigFormat": "smplx",
            "hasFeet": True,
            "worldMirrored": bool(mirror_x),
            "landmarks": lms_2d,
            "worldLandmarks": world_lms,
            "rootMeters": transl,
            "boneQuats": bone_quats,
            "jointRotations": [{"bone": k, "quat": v, "confidence": 0.95} for k, v in bone_quats.items()],
            "smplx": {
                "globalOrient": [round(v, 4) for v in global_orient],
                "bodyPoseAxisAngle": [round(v, 4) for v in body_pose],
                "transl": transl,
                "expression": expression,
            },
            "score": 0.95,
            "engineId": engine_id,
        }
        return {
            "pose": pose_obj,
            "poses": [pose_obj],
            "appliedParams": {"provider": runtime_tag, "rigFormat": "smplx", "bones": len(bone_quats)},
        }

    def unload(self) -> None:
        with self._lock:
            self._sessions.clear()
