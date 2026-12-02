"""Palm-Aware Anisotropic 3D/2D Distal-Pad Hand Geometry for services/spatial-tracker.

Pure Python stdlib (zero pip dependencies) — mirrors `@spatial-tracker/sdk`'s
`hand-anatomy.ts` so every backend hand runner (Apple Vision ANE, Python MediaPipe,
RTMW3D, WiLoR-mini) emits consistent, monocular-Z-resistant `pinchRatio`,
4-finger `pinchDistances`, and `palmFacing` directly over HTTP, SSE, and WebSocket.
"""
from __future__ import annotations

import math
from typing import Any


def _clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else (hi if v > hi else v)


def _dist3(a: tuple[float, float, float], b: tuple[float, float, float]) -> float:
    return math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)


def _lerp3(
    a: tuple[float, float, float],
    b: tuple[float, float, float],
    t: float,
) -> tuple[float, float, float]:
    return (
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    )


def _pt_to_seg_weighted(
    p: tuple[float, float, float],
    s0: tuple[float, float, float],
    s1: tuple[float, float, float],
    z_weight: float,
) -> float:
    vx = s1[0] - s0[0]
    vy = s1[1] - s0[1]
    vz = (s1[2] - s0[2]) * z_weight
    wx = p[0] - s0[0]
    wy = p[1] - s0[1]
    wz = (p[2] - s0[2]) * z_weight
    denom = vx * vx + vy * vy + vz * vz
    t = _clamp((wx * vx + wy * vy + wz * vz) / denom, 0.0, 1.0) if denom > 1e-10 else 1.0
    dx = wx - vx * t
    dy = wy - vy * t
    dz = wz - vz * t
    return math.sqrt(dx * dx + dy * dy + dz * dz)


def _seg_to_seg_weighted(
    a0: tuple[float, float, float],
    a1: tuple[float, float, float],
    b0: tuple[float, float, float],
    b1: tuple[float, float, float],
    z_weight: float,
) -> float:
    a_mid = _lerp3(a0, a1, 0.5)
    b_mid = _lerp3(b0, b1, 0.5)
    return min(
        _pt_to_seg_weighted(a1, b0, b1, z_weight),
        _pt_to_seg_weighted(b1, a0, a1, z_weight),
        _pt_to_seg_weighted(a0, b0, b1, z_weight),
        _pt_to_seg_weighted(b0, a0, a1, z_weight),
        _pt_to_seg_weighted(a_mid, b0, b1, z_weight),
        _pt_to_seg_weighted(b_mid, a0, a1, z_weight),
    )


def _joint_visible(lm: dict[str, Any] | None) -> bool:
    if not isinstance(lm, dict):
        return False
    vis = lm.get("visibility")
    if vis is None:
        return True
    try:
        return float(vis) > 0.05
    except (TypeError, ValueError):
        return True


def compute_palm_facing(hand: dict[str, Any], aspect_ratio: float = 16.0 / 9.0, mirrored: bool = True) -> float:
    lms = hand.get("landmarks")
    if not isinstance(lms, list) or len(lms) < 21:
        return 0.5
    handed = str(hand.get("handedness") or "Unknown")
    if handed not in ("Left", "Right"):
        return 0.5
    phys_right = handed == "Right"
    ar = aspect_ratio if aspect_ratio > 0.2 else (16.0 / 9.0)
    w, idx, pnk = lms[0], lms[5], lms[17]
    v1x = (float(idx.get("x", 0.5)) - float(w.get("x", 0.5))) * ar
    v1y = float(idx.get("y", 0.5)) - float(w.get("y", 0.5))
    v2x = (float(pnk.get("x", 0.5)) - float(w.get("x", 0.5))) * ar
    v2y = float(pnk.get("y", 0.5)) - float(w.get("y", 0.5))
    l1 = math.hypot(v1x, v1y)
    l2 = math.hypot(v2x, v2y)
    if l1 < 1e-4 or l2 < 1e-4:
        return 0.5
    sin_signed = (v1x * v2y - v1y * v2x) / (l1 * l2)
    expected_sign = (1.0 if phys_right else -1.0) * (1.0 if mirrored else -1.0)
    return round(_clamp((sin_signed * expected_sign) / 0.55, -1.0, 1.0), 3)


def enrich_hand_geometry(
    hand: dict[str, Any],
    *,
    aspect_ratio: float = 16.0 / 9.0,
    mirrored: bool = True,
) -> dict[str, Any]:
    """Enriches a 21-point backend hand dict in-place with fused distal-pad pinch metrics."""
    lms = hand.get("landmarks")
    if not isinstance(lms, list) or len(lms) < 21:
        return hand

    ar = aspect_ratio if aspect_ratio > 0.2 else (16.0 / 9.0)
    palm_facing = compute_palm_facing(hand, aspect_ratio=ar, mirrored=mirrored)

    pts2d: list[tuple[float, float, float]] = [
        (float(p.get("x", 0.5)) * ar, float(p.get("y", 0.5)), 0.0)
        for p in lms[:21]
    ]
    scale2d = max(0.035, _dist3(pts2d[0], pts2d[9]), _dist3(pts2d[5], pts2d[17]) * 1.12)

    world_raw = hand.get("worldLandmarks")
    use_3d = isinstance(world_raw, list) and len(world_raw) >= 21
    if use_3d:
        pts: list[tuple[float, float, float]] = [
            (float(p.get("x", 0.0)), float(p.get("y", 0.0)), float(p.get("z", 0.0)))
            for p in world_raw[:21]
        ]
        hand_scale = max(0.03, _dist3(pts[0], pts[9]), _dist3(pts[5], pts[17]) * 1.12)
        facing_norm = _clamp((abs(palm_facing) - 0.12) / 0.65, 0.0, 1.0)
        base_z_weight = _clamp(0.84 - facing_norm * 0.34, 0.50, 0.84)
    else:
        pts = pts2d
        hand_scale = scale2d
        base_z_weight = 0.5

    inv_scale = 1.0 / max(0.03, hand_scale)
    thumb_ok = _joint_visible(lms[3]) and _joint_visible(lms[4])

    def _finger_ratio(dip_idx: int, tip_idx: int) -> float:
        finger_ok = _joint_visible(lms[dip_idx]) and _joint_visible(lms[tip_idx])
        # Distal 35% of terminal phalanx (0.65..1.0) — 100% parity with hand-anatomy.ts
        sa0 = _lerp3(pts2d[3], pts2d[4], 0.65) if thumb_ok else pts2d[4]
        sa1 = pts2d[4]
        sb0 = _lerp3(pts2d[dip_idx], pts2d[tip_idx], 0.65) if finger_ok else pts2d[tip_idx]
        sb1 = pts2d[tip_idx]
        ratio2d = _seg_to_seg_weighted(sa0, sa1, sb0, sb1, 0.0) / scale2d

        if not use_3d:
            return round(ratio2d, 3)

        dz_norm = abs(pts[4][2] - pts[tip_idx][2]) * inv_scale
        mcp_idx = max(0, dip_idx - 2)
        finger_project_z = (pts[mcp_idx][2] - pts[tip_idx][2]) * inv_scale
        finger_straightness = _dist3(pts[0], pts[tip_idx]) / max(0.02, _dist3(pts[0], pts[mcp_idx]))
        is_foreshortened_point = dz_norm > 0.82 or (
            finger_straightness > 1.55 and finger_project_z > 0.45 and dz_norm > 0.52
        )

        if (
            not is_foreshortened_point
            and abs(palm_facing) >= 0.30
            and _joint_visible(lms[4])
            and _joint_visible(lms[tip_idx])
        ):
            return round(ratio2d, 3)

        depth_trust = _clamp((dz_norm - 0.34) / 0.16, 0.0, 1.0)
        z_weight = base_z_weight + (0.86 - base_z_weight) * depth_trust
        a0 = _lerp3(pts[3], pts[4], 0.65) if thumb_ok else pts[4]
        a1 = pts[4]
        b0 = _lerp3(pts[dip_idx], pts[tip_idx], 0.65) if finger_ok else pts[tip_idx]
        b1 = pts[tip_idx]
        ratio3d = _seg_to_seg_weighted(a0, a1, b0, b1, z_weight) * inv_scale

        if is_foreshortened_point:
            return round(max(ratio3d, ratio2d), 3)

        if (
            abs(palm_facing) >= 0.12
            and dz_norm < 0.38
            and ratio2d < 0.30
            and _joint_visible(lms[4])
            and _joint_visible(lms[tip_idx])
        ):
            fused2d = ratio2d * 1.08 + max(0.0, dz_norm - 0.16) * 0.24
            return round(min(ratio3d, fused2d), 3)

        return round(max(ratio3d, ratio2d * 0.92), 3)

    pinch_distances = {
        "index": _finger_ratio(7, 8),
        "middle": _finger_ratio(11, 12),
        "ring": _finger_ratio(15, 16),
        "pinky": _finger_ratio(19, 20),
    }
    hand["pinchRatio"] = pinch_distances["index"]
    hand["pinchDistances"] = pinch_distances
    hand["palmFacing"] = palm_facing
    return hand


def enrich_hands_list(
    hands: Any,
    *,
    aspect_ratio: float = 16.0 / 9.0,
    mirrored: bool = True,
) -> None:
    if not isinstance(hands, list):
        return
    for h in hands:
        if isinstance(h, dict):
            enrich_hand_geometry(h, aspect_ratio=aspect_ratio, mirrored=mirrored)


def build_spatial_hand(
    *,
    hand_id: str,
    handedness: str,
    score: float,
    landmarks: list[dict[str, float]],
    engine_id: str,
    world_landmarks: list[dict[str, float]] | None = None,
    mano_pose: list[float] | None = None,
    aspect_ratio: float = 16.0 / 9.0,
    mirrored: bool = True,
) -> dict[str, Any]:
    """Single canonical SpatialHand builder shared by all Python backend hand runners.

    Guarantees 100% parity with `@spatial-tracker/sdk`'s `buildSpatialHandFromLandmarks`:
    - 5-point anatomical palm centroid `(wrist + idxMcp + midMcp + ringMcp + pnkMcp) / 5`
    - Consistent `scaleNorm`, `pinchDistance`, `openness`, and `indexTip`
    - Immediate palm-aware 3D/2D fused `pinchRatio`, 4-finger `pinchDistances`, and `palmFacing`
    """
    lms = landmarks[:21]
    wrist = lms[0]
    thumb = lms[4]
    idx_mcp = lms[5]
    idx_tip = lms[8]
    mid_mcp = lms[9]
    ring_mcp = lms[13]
    pnk_mcp = lms[17]

    palm_x = (wrist["x"] + idx_mcp["x"] + mid_mcp["x"] + ring_mcp["x"] + pnk_mcp["x"]) / 5.0
    palm_y = (wrist["y"] + idx_mcp["y"] + mid_mcp["y"] + ring_mcp["y"] + pnk_mcp["y"]) / 5.0
    scale_norm = max(0.035, math.hypot(wrist["x"] - mid_mcp["x"], wrist["y"] - mid_mcp["y"]))
    pinch_dist = math.hypot(thumb["x"] - idx_tip["x"], thumb["y"] - idx_tip["y"])
    ext_sum = sum(
        math.hypot(lms[ti]["x"] - wrist["x"], lms[ti]["y"] - wrist["y"]) / scale_norm
        for ti in (8, 12, 16, 20)
    )
    openness = _clamp(((ext_sum / 4.0) - 1.08) / 0.92, 0.0, 1.0)
    norm_handed = "Left" if str(handedness).lower().startswith("l") else (
        "Right" if str(handedness).lower().startswith("r") else "Unknown"
    )

    hand: dict[str, Any] = {
        "id": hand_id,
        "handedness": norm_handed,
        "score": round(_clamp(float(score), 0.0, 1.0), 3),
        "landmarks": lms,
        "pinchDistance": round(pinch_dist, 4),
        "openness": round(openness, 4),
        "palmCenter": {"x": round(palm_x, 4), "y": round(palm_y, 4)},
        "indexTip": {"x": round(idx_tip["x"], 4), "y": round(idx_tip["y"], 4)},
        "scaleNorm": round(scale_norm, 4),
        "engineId": engine_id,
    }
    if world_landmarks and len(world_landmarks) >= 21:
        hand["worldLandmarks"] = world_landmarks[:21]
    if mano_pose is not None:
        hand["manoPose"] = mano_pose
    return enrich_hand_geometry(hand, aspect_ratio=aspect_ratio, mirrored=mirrored)


def extract_hand_rois(
    hands: list[dict[str, Any]] | None,
    *,
    max_hands: int = 2,
    pad_scale: float = 1.45,
) -> list[dict[str, Any]]:
    """Extracts tight padded normalized hand ROIs from any 21-pt hand list for 2-stage 3D mesh models."""
    if not hands:
        return []
    rois: list[dict[str, Any]] = []
    for h in hands[: max(1, min(6, int(max_hands)))]:
        lms = h.get("landmarks")
        if not isinstance(lms, list) or len(lms) < 21:
            continue
        xs = [float(p.get("x", 0.5)) for p in lms[:21] if _joint_visible(p)]
        ys = [float(p.get("y", 0.5)) for p in lms[:21] if _joint_visible(p)]
        if not xs or not ys:
            continue
        x1, x2 = min(xs), max(xs)
        y1, y2 = min(ys), max(ys)
        cx = (x1 + x2) * 0.5
        cy = (y1 + y2) * 0.5
        bw = max(0.06, (x2 - x1) * pad_scale)
        bh = max(0.08, (y2 - y1) * pad_scale)
        rois.append(
            {
                "cx": _clamp(cx, 0.02, 0.98),
                "cy": _clamp(cy, 0.02, 0.98),
                "w": _clamp(bw, 0.08, 0.96),
                "h": _clamp(bh, 0.10, 0.96),
                "handedness": str(h.get("handedness") or "Right"),
                "score": float(h.get("score") or 0.9),
            }
        )
    return rois
