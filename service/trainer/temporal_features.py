"""Exact Python mirror of `src/core/temporal-features.ts` (<1e-5 numerical parity).

Explicit versioned per-modality feature profiles:
- `hand-v1` (D=76)
- `pose-v1` (D=42)
- `hand+pose-v1` (D=118)
- `face-bs-v1` (D=58)
"""
from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

import numpy as np

ARKIT_52_BLENDSHAPES: tuple[str, ...] = (
    "browDownLeft",
    "browDownRight",
    "browInnerUp",
    "browOuterUpLeft",
    "browOuterUpRight",
    "cheekPuff",
    "cheekSquintLeft",
    "cheekSquintRight",
    "eyeBlinkLeft",
    "eyeBlinkRight",
    "eyeLookDownLeft",
    "eyeLookDownRight",
    "eyeLookInLeft",
    "eyeLookInRight",
    "eyeLookOutLeft",
    "eyeLookOutRight",
    "eyeLookUpLeft",
    "eyeLookUpRight",
    "eyeSquintLeft",
    "eyeSquintRight",
    "eyeWideLeft",
    "eyeWideRight",
    "jawForward",
    "jawLeft",
    "jawOpen",
    "jawRight",
    "mouthClose",
    "mouthDimpleLeft",
    "mouthDimpleRight",
    "mouthFrownLeft",
    "mouthFrownRight",
    "mouthFunnel",
    "mouthLeft",
    "mouthLowerDownLeft",
    "mouthLowerDownRight",
    "mouthPressLeft",
    "mouthPressRight",
    "mouthPucker",
    "mouthRight",
    "mouthRollLower",
    "mouthRollUpper",
    "mouthShrugLower",
    "mouthShrugUpper",
    "mouthSmileLeft",
    "mouthSmileRight",
    "mouthStretchLeft",
    "mouthStretchRight",
    "mouthUpperUpLeft",
    "mouthUpperUpRight",
    "noseSneerLeft",
    "noseSneerRight",
    "tongueOut",
)

TEMPORAL_FEATURE_DIMS: dict[str, int] = {
    "hand-v1": 76,
    "pose-v1": 42,
    "hand+pose-v1": 118,
    "face-bs-v1": 58,
}


@dataclass
class TemporalFeatureState:
    prev_wrist: tuple[float, float] | None = None
    prev_index: tuple[float, float] | None = None
    prev_pose_wrists: tuple[float, float, float, float, float, float] | None = None
    prev_face_euler: tuple[float, float, float] | None = None


def _safe_num(v: Any, fallback: float = 0.0) -> float:
    if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v)):
        return float(v)
    return fallback


def _dist3(ax: float, ay: float, az: float, bx: float, by: float, bz: float) -> float:
    return math.sqrt((ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2)


def _lm_xyz(lms: list[Any], idx: int) -> tuple[float, float, float]:
    p = lms[idx] if 0 <= idx < len(lms) else None
    if isinstance(p, dict):
        return _safe_num(p.get("x")), _safe_num(p.get("y")), _safe_num(p.get("z"))
    if isinstance(p, (list, tuple)) and len(p) >= 2:
        return _safe_num(p[0]), _safe_num(p[1]), _safe_num(p[2] if len(p) >= 3 else 0.0)
    return 0.0, 0.0, 0.0


def extract_hand_v1(hand: dict[str, Any] | None, state: TemporalFeatureState | None = None) -> np.ndarray:
    out = np.zeros(76, dtype=np.float32)
    lms = hand.get("landmarks") if isinstance(hand, dict) else None
    if not isinstance(lms, list) or len(lms) < 21:
        if state is not None:
            state.prev_wrist = None
            state.prev_index = None
        return out

    wx, wy, wz = _lm_xyz(lms, 0)
    m9x, m9y, m9z = _lm_xyz(lms, 9)
    scale = max(0.02, _dist3(wx, wy, wz, m9x, m9y, m9z))

    for i in range(21):
        px, py, pz = _lm_xyz(lms, i)
        out[i * 3 + 0] = (px - wx) / scale
        out[i * 3 + 1] = (py - wy) / scale
        out[i * 3 + 2] = (pz - wz) / scale

    finger_pairs = ((2, 4), (5, 8), (9, 12), (13, 16), (17, 20))
    for f_idx, (mcp_idx, tip_idx) in enumerate(finger_pairs):
        mx, my, mz = _lm_xyz(lms, mcp_idx)
        tx, ty, tz = _lm_xyz(lms, tip_idx)
        d_mcp = max(0.01, _dist3(wx, wy, wz, mx, my, mz))
        d_tip = _dist3(wx, wy, wz, tx, ty, tz)
        ratio = d_tip / d_mcp
        out[63 + f_idx] = max(0.0, min(1.0, (2.0 - ratio) / 1.2))

    t4x, t4y, t4z = _lm_xyz(lms, 4)
    i8x, i8y, i8z = _lm_xyz(lms, 8)
    pinch_dist = _dist3(t4x, t4y, t4z, i8x, i8y, i8z)
    out[68] = max(0.0, min(3.0, pinch_dist / scale))

    p5x, p5y, p5z = _lm_xyz(lms, 5)
    p17x, p17y, p17z = _lm_xyz(lms, 17)
    ux, uy, uz = p5x - wx, p5y - wy, p5z - wz
    vx, vy, vz = p17x - wx, p17y - wy, p17z - wz
    nx = uy * vz - uz * vy
    ny = uz * vx - ux * vz
    nz = ux * vy - uy * vx
    n_len = math.sqrt(nx * nx + ny * ny + nz * nz)
    if n_len > 1e-6:
        out[69] = nx / n_len
        out[70] = ny / n_len
        out[71] = nz / n_len

    if state is not None and state.prev_wrist is not None and state.prev_index is not None:
        out[72] = max(-1.0, min(1.0, (wx - state.prev_wrist[0]) / scale))
        out[73] = max(-1.0, min(1.0, (wy - state.prev_wrist[1]) / scale))
        out[74] = max(-1.0, min(1.0, (i8x - state.prev_index[0]) / scale))
        out[75] = max(-1.0, min(1.0, (i8y - state.prev_index[1]) / scale))
    if state is not None:
        state.prev_wrist = (wx, wy)
        state.prev_index = (i8x, i8y)
    return out


def extract_pose_v1(pose: dict[str, Any] | None, state: TemporalFeatureState | None = None) -> np.ndarray:
    out = np.zeros(42, dtype=np.float32)
    lms = pose.get("landmarks") if isinstance(pose, dict) else None
    if not isinstance(lms, list) or len(lms) < 13:
        if state is not None:
            state.prev_pose_wrists = None
        return out

    is_blaze = len(lms) >= 25
    idx_map = (0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26) if is_blaze else (0, 5, 2, 6, 3, 7, 4, 11, 8, 12, 9)
    lsx, lsy, lsz = _lm_xyz(lms, idx_map[1])
    rsx, rsy, rsz = _lm_xyz(lms, idx_map[2])
    cx, cy, cz = (lsx + rsx) * 0.5, (lsy + rsy) * 0.5, (lsz + rsz) * 0.5
    shoulder_span = max(0.04, _dist3(lsx, lsy, lsz, rsx, rsy, rsz))

    for i, j_idx in enumerate(idx_map):
        px, py, pz = _lm_xyz(lms, j_idx)
        out[i * 3 + 0] = (px - cx) / shoulder_span
        out[i * 3 + 1] = (py - cy) / shoulder_span
        out[i * 3 + 2] = (pz - cz) / shoulder_span

    lhx, lhy, lhz = _lm_xyz(lms, idx_map[7])
    rhx, rhy, rhz = _lm_xyz(lms, idx_map[8])
    out[33] = ((lhx + rhx) * 0.5 - cx) / shoulder_span
    out[34] = ((lhy + rhy) * 0.5 - cy) / shoulder_span
    out[35] = ((lhz + rhz) * 0.5 - cz) / shoulder_span

    cur = (
        float(out[5 * 3 + 0]),
        float(out[5 * 3 + 1]),
        float(out[5 * 3 + 2]),
        float(out[6 * 3 + 0]),
        float(out[6 * 3 + 1]),
        float(out[6 * 3 + 2]),
    )
    if state is not None and state.prev_pose_wrists is not None:
        for k in range(6):
            out[36 + k] = max(-2.0, min(2.0, cur[k] - state.prev_pose_wrists[k]))
    if state is not None:
        state.prev_pose_wrists = cur
    return out


def extract_face_bs_v1(face: dict[str, Any] | None, state: TemporalFeatureState | None = None) -> np.ndarray:
    out = np.zeros(58, dtype=np.float32)
    if not isinstance(face, dict):
        if state is not None:
            state.prev_face_euler = None
        return out
    bs = face.get("blendshapes") if isinstance(face.get("blendshapes"), dict) else {}
    for i, key in enumerate(ARKIT_52_BLENDSHAPES):
        out[i] = _safe_num(bs.get(key))
    y = max(-1.0, min(1.0, _safe_num(face.get("yawDeg")) / 90.0))
    p = max(-1.0, min(1.0, _safe_num(face.get("pitchDeg")) / 90.0))
    r = max(-1.0, min(1.0, _safe_num(face.get("rollDeg")) / 90.0))
    out[52] = y
    out[53] = p
    out[54] = r
    if state is not None and state.prev_face_euler is not None:
        out[55] = max(-1.0, min(1.0, y - state.prev_face_euler[0]))
        out[56] = max(-1.0, min(1.0, p - state.prev_face_euler[1]))
        out[57] = max(-1.0, min(1.0, r - state.prev_face_euler[2]))
    if state is not None:
        state.prev_face_euler = (y, p, r)
    return out


def extract_temporal_frame_features(
    frame: dict[str, Any],
    profile: str = "hand-v1",
    state: TemporalFeatureState | None = None,
) -> np.ndarray:
    hands = frame.get("hands") if isinstance(frame.get("hands"), list) else []
    primary_hand = hands[0] if hands and isinstance(hands[0], dict) else None
    poses = frame.get("poses") if isinstance(frame.get("poses"), list) else []
    primary_pose = frame.get("pose") if isinstance(frame.get("pose"), dict) else (poses[0] if poses and isinstance(poses[0], dict) else None)
    faces = frame.get("faces") if isinstance(frame.get("faces"), list) else []
    primary_face = frame.get("face") if isinstance(frame.get("face"), dict) else (faces[0] if faces and isinstance(faces[0], dict) else None)

    if profile == "hand-v1":
        return extract_hand_v1(primary_hand, state)
    if profile == "pose-v1":
        return extract_pose_v1(primary_pose, state)
    if profile == "hand+pose-v1":
        h = extract_hand_v1(primary_hand, state)
        p = extract_pose_v1(primary_pose, state)
        return np.concatenate([h, p], axis=0)
    if profile == "face-bs-v1":
        return extract_face_bs_v1(primary_face, state)
    raise ValueError(f"Unknown temporal feature profile: {profile!r}")
