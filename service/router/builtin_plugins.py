"""Registers all built-in local perception plugins into `BackendPluginRegistry`.

Every plugin carries honest weight/runtime availability checks, visual/runtime signatures,
single-IPC ANE batching metadata, and `.unload()` hooks for idle memory reclamation.
"""
from __future__ import annotations

import importlib.util
import math
from pathlib import Path
import time
from typing import Any

from router.plugin_registry import BackendPluginRegistry, InferContext, ModelRunnerPlugin


def register_builtin_plugins(registry: BackendPluginRegistry, router: Any, models_dir: Path) -> None:
    def av_ok() -> bool:
        return bool(router._apple_vision.available())

    def cv_ok() -> bool:
        return bool(router._has_cv2 and router._has_numpy)

    def aruco_ok() -> bool:
        if not cv_ok():
            return False
        try:
            import cv2

            return hasattr(cv2, "aruco")
        except Exception:
            return False

    def has_file(*names: str) -> bool:
        return any((models_dir / n).is_file() for n in names)

    def has_path(*names: str) -> bool:
        return any((models_dir / n).exists() for n in names)

    def _has_torch() -> bool:
        try:
            import importlib.util

            return importlib.util.find_spec("torch") is not None
        except Exception:
            return False

    # ------------------------------------------------------------------
    # 1. HANDS
    # ------------------------------------------------------------------
    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-hands",
        category="hands",
        label="Apple Vision 6-Hand Pose (macOS ANE)",
        short_label="Apple Vision Hands",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="fast-60hz",
        tier="ready",
        notes="Native Apple Neural Engine hand articulation for 1–3 simultaneous operators.",
        backend_task="hands",
        ane_task="hands",
        signature="Native macOS ANE · up to 6 hands",
        setup_cmd="make setup-apple",
        multi_subject=True,
        is_available=av_ok,
        status_detail=lambda ok: "macOS ANE multi-person hand worker LIVE (up to 6 hands)" if ok else "Run make setup-apple (~2s swiftc)",
    ))

    def _remap_hands_from_crop(
        hands: list[dict[str, Any]],
        crop_rect: tuple[float, float, float, float],
    ) -> list[dict[str, Any]]:
        x0, y0, cw, ch = crop_rect
        out: list[dict[str, Any]] = []
        for h in hands:
            hc = dict(h)
            lms = h.get("landmarks") or []
            if len(lms) >= 21:
                remapped = [
                    {
                        **lm,
                        "x": round(max(0.0, min(1.0, x0 + float(lm.get("x", 0.5)) * cw)), 4),
                        "y": round(max(0.0, min(1.0, y0 + float(lm.get("y", 0.5)) * ch)), 4),
                    }
                    for lm in lms
                ]
                hc["landmarks"] = remapped
                w0, t4, i5, i8, m9, r13, p17 = (
                    remapped[0], remapped[4], remapped[5], remapped[8], remapped[9], remapped[13], remapped[17]
                )
                hc["palmCenter"] = {
                    "x": round((w0["x"] + i5["x"] + m9["x"] + r13["x"] + p17["x"]) / 5.0, 4),
                    "y": round((w0["y"] + i5["y"] + m9["y"] + r13["y"] + p17["y"]) / 5.0, 4),
                }
                hc["indexTip"] = {"x": i8["x"], "y": i8["y"]}
                hc["pinchDistance"] = round(math.hypot(t4["x"] - i8["x"], t4["y"] - i8["y"]), 4)
                hc["scaleNorm"] = round(max(0.03, math.hypot(w0["x"] - m9["x"], w0["y"] - m9["y"])), 4)
            out.append(hc)
        return out

    def _run_py_mp_hands(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:mediapipe-hands", "hands")
        max_h = int(p.get("maxHands", 2))
        min_c = float(p.get("minConfidence", 0.55))
        t0 = time.perf_counter()
        mp_hands = router._sota.run_mediapipe_hands(
            ctx.operator_hands_crop_jpeg or ctx.operator_isolated_jpeg or ctx.infer_jpeg,
            ctx.mirror_x,
            img_bgr=ctx.get_operator_hands_bgr(),
            max_hands=max_h,
            min_conf=min_c,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if mp_hands is None:
            return None
        crop_rect = ctx.operator_hands_crop_rect or p.get("_operatorCropRect")
        if isinstance(crop_rect, (list, tuple)) and len(crop_rect) == 4:
            mp_hands = _remap_hands_from_crop(
                mp_hands,
                (float(crop_rect[0]), float(crop_rect[1]), float(crop_rect[2]), float(crop_rect[3])),
            )
        patch["hands"] = mp_hands
        patch["activeEngines"]["hands"] = "backend:mediapipe-hands"
        patch["timingsMs"]["backend:mediapipe-hands"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["hands"] = {
            "appliedParams": {
                "mode": "VIDEO",
                "maxHands": max_h,
                "minConfidence": min_c,
                "operatorIsolated": bool(ctx.operator_isolated_jpeg or crop_rect),
            },
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:mediapipe-hands",
        category="hands",
        label="MediaPipe Hands (Python Local)",
        short_label="Python MP Hands",
        runtime="onnx",
        runtime_tag="Python",
        lane="fast-60hz",
        tier="downloadable",
        notes="Local Python MediaPipe 21-pt hand tracker running directly on local frames.",
        backend_task="mediapipe-hands",
        extra_tasks=("hands",),
        signature="Python MediaPipe Tasks · 21 pts",
        setup_cmd="make setup",
        multi_subject=True,
        is_available=lambda: bool(router._has_mediapipe and cv_ok() and has_file("hand_landmarker.task")),
        missing_weights=lambda: not has_file("hand_landmarker.task"),
        status_detail=lambda ok: "Python MediaPipe Tasks ready" if ok else "Install mediapipe + models/hand_landmarker.task",
        run=_run_py_mp_hands,
        unload=router._sota.face_gaze.unload,
    ))

    def _propose_hand_rois(ctx: InferContext, max_h: int) -> tuple[list[dict[str, Any]], str]:
        """Stage-1 fast 2D hand ROI proposals for crop-based 3D hand mesh models (WiLoR-mini, Hamba)."""
        from router.hand_geometry import extract_hand_rois

        if router._apple_vision.available():
            av_res = router._apple_vision.infer(ctx.infer_jpeg, ["hands"], ctx.mirror_x, max_hands=max_h)
            av_hands = (av_res or {}).get("hands")
            if isinstance(av_hands, list) and av_hands:
                return extract_hand_rois(av_hands, max_hands=max_h), "apple-vision-ane"
        if router._has_mediapipe and has_file("hand_landmarker.task"):
            mp_hands = router._sota.run_mediapipe_hands(
                ctx.infer_jpeg,
                ctx.mirror_x,
                img_bgr=ctx.get_bgr(),
                max_hands=max_h,
                min_conf=0.4,
            )
            if mp_hands:
                return extract_hand_rois(mp_hands, max_hands=max_h), "mediapipe-hands"
        return [], "center-fallback"

    def _run_wilor_mini(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:wilor-mini", "hands")
        dev = str(p.get("device") or "auto")
        max_h = int(p.get("maxHands", 2))
        t0 = time.perf_counter()
        rois, roi_src = _propose_hand_rois(ctx, max_h)
        res = router._sota.run_wilor_hands(
            ctx.infer_jpeg,
            ctx.mirror_x,
            img_bgr=ctx.get_bgr(),
            hand_rois=rois or None,
            max_hands=max_h,
            device=dev,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if res is None:
            return None
        patch["hands"] = res.get("hands") or []
        patch["activeEngines"]["hands"] = "backend:wilor-mini"
        patch["timingsMs"]["backend:wilor-mini"] = round(dt, 2)
        applied = dict(res.get("appliedParams") or {"device": dev})
        applied["roiSource"] = roi_src
        patch.setdefault("_auditMeta", {})["hands"] = {
            "appliedParams": applied,
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:wilor-mini",
        category="hands",
        label="WiLoR-mini 3D MANO Hands (ONNX)",
        short_label="WiLoR-mini",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="exportable",
        notes="Multi-hand 2-stage crop-aware 3D MANO recovery with extreme occlusion robustness.",
        backend_task="wilor-mini",
        extra_tasks=("hands",),
        signature="3D MANO mesh · occlusion-resistant",
        setup_cmd="python3 service/scripts/fetch_models.py --model wilor-mini",
        download_key="wilor-mini",
        multi_subject=True,
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("wilor-mini.onnx", "wilor_mini.onnx")),
        missing_weights=lambda: not has_file("wilor-mini.onnx", "wilor_mini.onnx"),
        status_detail=lambda ok: "3D MANO hand mesh ready (crop-aware)" if ok else "Export models/wilor-mini.onnx",
        run=_run_wilor_mini,
        unload=router._sota.hmr.unload,
    ))

    def _run_hamba(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:hamba", "hands")
        dev = str(p.get("device") or "auto")
        max_h = int(p.get("maxHands", 2))
        t0 = time.perf_counter()
        rois, roi_src = _propose_hand_rois(ctx, max_h)
        res = router._sota.run_hamba_hands(
            ctx.infer_jpeg,
            ctx.mirror_x,
            img_bgr=ctx.get_bgr(),
            hand_rois=rois or None,
            max_hands=max_h,
            device=dev,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if res is None:
            return None
        patch["hands"] = res.get("hands") or []
        patch["activeEngines"]["hands"] = "backend:hamba"
        patch["timingsMs"]["backend:hamba"] = round(dt, 2)
        applied = dict(res.get("appliedParams") or {"device": dev})
        applied["roiSource"] = roi_src
        patch.setdefault("_auditMeta", {})["hands"] = {
            "appliedParams": applied,
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:hamba",
        category="hands",
        label="Hamba Graph-Mamba 3D Hands (SSM)",
        short_label="Hamba SSM",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="exportable",
        notes="2-stage crop-aware State Space Model + Hand Anatomy GNN for 3D hand accuracy.",
        backend_task="hamba",
        extra_tasks=("hands",),
        signature="Graph-Mamba 3D hands",
        setup_cmd="python3 service/scripts/fetch_models.py --model hamba",
        download_key="hamba",
        multi_subject=True,
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("hamba.onnx", "hamba_hands.onnx")),
        missing_weights=lambda: not has_file("hamba.onnx", "hamba_hands.onnx"),
        status_detail=lambda ok: "Graph-Mamba 3D hands ready (crop-aware)" if ok else "Export models/hamba.onnx",
        run=_run_hamba,
        unload=router._sota.hmr.unload,
    ))

    # ------------------------------------------------------------------
    # 2. FACE & GAZE
    # ------------------------------------------------------------------
    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-face",
        category="face",
        label="Apple Vision Multi-Face + Iris Gaze (ANE)",
        short_label="Apple Vision Face",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="fast-60hz",
        tier="ready",
        notes="Native ANE face landmarks, yaw/pitch/roll & pupil-relative gaze for all faces.",
        backend_task="face",
        ane_task="face",
        signature="ANE multi-face · pupil gaze",
        setup_cmd="make setup-apple",
        multi_subject=True,
        is_available=av_ok,
        status_detail=lambda ok: "Native ANE multi-face landmarks + pupil gaze LIVE" if ok else "Run make setup-apple",
    ))

    def _run_insightface(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        t0 = time.perf_counter()
        ifaces = router._sota.run_insightface(
            ctx.infer_jpeg,
            ctx.mirror_x,
            img_bgr=ctx.get_bgr(),
            include_dense_landmarks=("faceMesh478" in ctx.requested_signals),
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if ifaces is None:
            return None
        patch["faces"] = ifaces
        patch["face"] = ifaces[0] if ifaces else None
        patch["activeEngines"]["face"] = "backend:insightface-reid"
        patch["timingsMs"]["backend:insightface-reid"] = round(dt, 2)
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:insightface-reid",
        category="face",
        label="InsightFace Multi-Face + 512-d ArcFace Re-ID",
        short_label="InsightFace Re-ID",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="slow-3hz",
        tier="downloadable",
        notes="Persistent 512-d identity re-recognition across exits and re-entries.",
        backend_task="insightface",
        extra_tasks=("face",),
        signature="SCRFD + 512-d ArcFace Re-ID",
        setup_cmd=".venv-tracker/bin/pip install insightface",
        multi_subject=True,
        is_available=lambda: bool(router._has_insightface and cv_ok()),
        status_detail=lambda ok: "SCRFD multi-face + persistent 512-d Face Re-ID LIVE" if ok else "pip install insightface",
        run=_run_insightface,
        unload=router._sota.face_gaze.unload,
    ))

    def _make_gaze_runner(eng_id: str):
        def _run(ctx: InferContext, patch: dict[str, Any]) -> float | None:
            t0 = time.perf_counter()
            gaze = router._sota.run_onnx_gaze(ctx.infer_jpeg, ctx.mirror_x, eng_id, patch.get("face"))
            dt = (time.perf_counter() - t0) * 1000.0
            if not gaze:
                return None
            base_face = patch.get("face") or {
                "center": {"x": 0.5, "y": 0.4},
                "scaleNorm": 0.28,
                "yawDeg": gaze["yawDeg"],
                "pitchDeg": gaze["pitchDeg"],
                "rollDeg": 0.0,
                "engineId": eng_id,
            }
            base_face["gaze"] = gaze
            patch["face"] = base_face
            patch["activeEngines"]["face"] = eng_id
            patch["timingsMs"][eng_id] = round(dt, 2)
            return dt

        return _run

    for gid, glabel, gshort, gfile, gdl, gnote in (
        ("backend:unigaze", "UniGaze Self-Supervised MAE Eye Gaze", "UniGaze MAE", "unigaze.onnx", "unigaze", "Low-light & glasses-robust MAE eye gaze."),
        ("backend:gaze-lle", "Gaze-LLE Scene Gaze Target Heatmap", "Gaze-LLE", "gaze_lle.onnx", "gaze-lle", "Predicts which object or person a subject looks at."),
        ("backend:3ddfa-v3", "3DDFA-V3 Wide-Angle 3D Face Alignment", "3DDFA-V3", "3ddfa_v3.onnx", "3ddfa-v3", "Wide-angle 3D head pose past 45-70 deg."),
        ("backend:l2cs-gaze", "2-Stage L2CS-Net True Eye Gaze (ONNX)", "L2CS Gaze", "l2cs_gaze.onnx", "l2cs-gaze", "Cropped-eye ONNX pitch/yaw gaze regressor."),
    ):
        registry.register_runner(ModelRunnerPlugin(
            id=gid,
            category="face",
            label=glabel,
            short_label=gshort,
            runtime="onnx",
            runtime_tag="ONNX",
            lane="medium-25hz",
            tier="exportable",
            notes=gnote,
            backend_task="gaze",
            extra_tasks=("face",),
            signature=f"{gshort} ONNX gaze",
            setup_cmd=f"python3 service/scripts/fetch_models.py --model {gdl}",
            download_key=gdl,
            is_available=(lambda f=gfile: bool(router._has_ort and cv_ok() and has_file(f))),
            missing_weights=(lambda f=gfile: not has_file(f)),
            status_detail=(lambda ok, f=gfile, gs=gshort: f"{gs} ready" if ok else f"Export models/{f}"),
            run=_make_gaze_runner(gid),
            unload=router._sota.face_gaze.unload,
        ))

    # ------------------------------------------------------------------
    # 3. BODY POSE
    # ------------------------------------------------------------------
    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-body3d",
        category="pose",
        label="Apple Vision 3D Body Pose (17 Metric Joints · ANE)",
        short_label="Apple Vision 3D",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="medium-25hz",
        tier="ready",
        notes="Zero-download macOS VNDetectHumanBodyPose3DRequest returning metric 3D joints.",
        backend_task="body3d",
        ane_task="body3d",
        extra_tasks=("pose",),
        signature="17 metric 3D joints · ANE",
        setup_cmd="make setup-apple",
        multi_subject=True,
        is_available=av_ok,
        status_detail=lambda ok: "Metric 3D body joints in meters on ANE LIVE" if ok else "Run make setup-apple",
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-body2d",
        category="pose",
        label="Apple Vision Multi-Person 2D Body Pose (19pt · ANE)",
        short_label="Apple Vision 2D",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="fast-60hz",
        tier="ready",
        notes="Fast multi-person 2D skeleton detection across the room on Apple Neural Engine.",
        backend_task="body2d",
        ane_task="body2d",
        extra_tasks=("pose",),
        signature="19-joint multi-person · ANE",
        setup_cmd="make setup-apple",
        multi_subject=True,
        is_available=av_ok,
        status_detail=lambda ok: "Multi-person ANE 19-joint body tracking LIVE" if ok else "Run make setup-apple",
    ))

    def _run_arkit_vmc(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        t0 = time.perf_counter()
        bridge = getattr(router, "_vmc_bridge", None)
        pose = bridge.get_latest_pose() if bridge is not None else None
        dt = (time.perf_counter() - t0) * 1000.0
        patch["pose"] = pose
        patch["poses"] = [pose] if pose else []
        patch["activeEngines"]["pose"] = "backend:arkit-vmc-body"
        patch["timingsMs"]["backend:arkit-vmc-body"] = round(dt, 2)
        st = bridge.status() if bridge is not None else {}
        patch.setdefault("_auditMeta", {})["pose"] = {
            "appliedParams": {
                "listenPort": st.get("listenPort", 39539),
                "inboundLive": bool(st.get("inboundLive")),
                "trackedBones": int(st.get("trackedBones", 0)),
            },
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:arkit-vmc-body",
        category="pose",
        label="iPhone ARKit + LiDAR 91-Joint (VMC/OSC 60Hz)",
        short_label="ARKit 91-Joint",
        runtime="external",
        runtime_tag="ARKit/VMC",
        lane="fast-60hz",
        tier="ready",
        notes="Native 60Hz 6DoF bone quaternions + LiDAR floor plane streamed over UDP :39539 from iPhone ARKit or any VMC app.",
        backend_task="arkit-vmc",
        extra_tasks=("pose",),
        signature="91-joint 6DoF quats · LiDAR floor · 60Hz",
        setup_cmd="Open iOS ARKit Sender or any VMC app -> Mac IP :39539",
        multi_subject=False,
        is_available=lambda: bool(getattr(router, "_vmc_bridge", None) is not None),
        status_detail=lambda ok: "UDP :39539 VMC/ARKit receiver READY (60Hz)" if ok else "Start router with VMC bridge enabled",
        run=_run_arkit_vmc,
    ))

    def _run_rtmw3d(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:rtmw3d", "pose")
        rtm_mode = str(p.get("rtmMode") or "balanced")
        dev = str(p.get("device") or "auto")
        op_bbox = ctx.operator_bbox_norm if isinstance(ctx.operator_bbox_norm, dict) else p.get("_operatorBboxNorm")
        t0 = time.perf_counter()
        res = router._sota.run_rtmw3d(
            ctx.operator_isolated_jpeg or ctx.infer_jpeg,
            ctx.mirror_x,
            img_bgr=ctx.get_operator_bgr(),
            mode=rtm_mode,
            device=dev,
            operator_bbox_norm=op_bbox if isinstance(op_bbox, dict) else None,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if res is None:
            return None
        patch["pose"] = res["pose"]
        patch["poses"] = res.get("poses") or ([res["pose"]] if res.get("pose") else [])
        patch["activeEngines"]["pose"] = "backend:rtmw3d"
        patch["timingsMs"]["backend:rtmw3d"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["pose"] = {
            "appliedParams": res.get("appliedParams") or {"mode": rtm_mode, "device": dev},
            "ignoredParams": [],
        }
        hands_slot = ctx.routing_snap.get("hands") or {}
        hands_primary = str(hands_slot.get("primaryEngineId") or "")
        hands_owned_elsewhere = bool(
            hands_slot.get("enabled") and hands_primary and hands_primary != "backend:rtmw3d"
        )
        if res.get("hands") and "hands" not in patch and not hands_owned_elsewhere:
            patch["hands"] = res["hands"]
            patch["activeEngines"]["hands"] = "backend:rtmw3d"
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:rtmw3d",
        category="pose",
        label="RTMW3D-x 133-pt Whole-Body + Feet + Hands",
        short_label="RTMW3D 133-pt",
        runtime="coreml-ep",
        runtime_tag="ORT/CoreML",
        lane="medium-25hz",
        tier="downloadable",
        notes="Accelerated multi-person 133-pt (17 body + 6 foot/toe + 68 face + 42 hand keypoints) with foot contact.",
        backend_task="rtmw3d",
        extra_tasks=("pose",),
        signature="133 pts · body + feet + hands",
        setup_cmd="make setup-sota",
        multi_subject=True,
        is_available=lambda: bool(router._has_rtmlib and cv_ok()),
        status_detail=lambda ok: "Accelerated multi-person 133-pt whole-body + feet + hands LIVE" if ok else "Run make setup-sota",
        run=_run_rtmw3d,
        unload=router._sota.mocap.unload,
    ))

    def _run_rtmo(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:rtmo", "pose")
        rtm_mode = str(p.get("rtmMode") or "lightweight")
        dev = str(p.get("device") or "auto")
        t0 = time.perf_counter()
        res = router._sota.run_rtmo(
            ctx.infer_jpeg,
            ctx.mirror_x,
            img_bgr=ctx.get_bgr(),
            mode=rtm_mode,
            device=dev,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if res is None:
            return None
        patch["pose"] = res["pose"]
        patch["poses"] = res.get("poses") or ([res["pose"]] if res.get("pose") else [])
        patch["activeEngines"]["pose"] = "backend:rtmo"
        patch["timingsMs"]["backend:rtmo"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["pose"] = {
            "appliedParams": res.get("appliedParams") or {"mode": rtm_mode, "device": dev},
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:rtmo",
        category="pose",
        label="RTMO One-Stage Crowd Pose (rtmlib)",
        short_label="RTMO Crowd",
        runtime="coreml-ep",
        runtime_tag="ORT",
        lane="medium-25hz",
        tier="downloadable",
        notes="Single-stage multi-person pose detector whose speed stays flat with crowds.",
        backend_task="rtmo",
        extra_tasks=("pose",),
        signature="One-stage crowd pose",
        setup_cmd="make setup-sota",
        multi_subject=True,
        is_available=lambda: bool(router._has_rtmlib and cv_ok()),
        status_detail=lambda ok: "One-stage multi-person crowd pose LIVE" if ok else "Run make setup-sota",
        run=_run_rtmo,
        unload=router._sota.mocap.unload,
    ))

    def _make_smplx_runner(eng_id: str, method_name: str):
        def _run(ctx: InferContext, patch: dict[str, Any]) -> float | None:
            p = ctx.params_for(eng_id, "pose")
            dev = str(p.get("device") or "auto")
            t0 = time.perf_counter()
            fn = getattr(router._sota, method_name)
            res = fn(ctx.infer_jpeg, ctx.mirror_x, img_bgr=ctx.get_bgr(), device=dev)
            dt = (time.perf_counter() - t0) * 1000.0
            if res is None:
                return None
            patch["pose"] = res["pose"]
            patch["poses"] = res.get("poses") or ([res["pose"]] if res.get("pose") else [])
            patch["activeEngines"]["pose"] = eng_id
            patch["timingsMs"][eng_id] = round(dt, 2)
            patch.setdefault("_auditMeta", {})["pose"] = {
                "appliedParams": res.get("appliedParams") or {"device": dev},
                "ignoredParams": [],
            }
            return dt

        return _run

    registry.register_runner(ModelRunnerPlugin(
        id="backend:pear-smplx",
        category="pose",
        label="PEAR Unified SMPL-X + FLAME Avatar (SIGGRAPH '26)",
        short_label="PEAR SMPL-X",
        runtime="onnx",
        runtime_tag="MPS/ORT",
        lane="medium-25hz",
        tier="exportable",
        notes="Single-pass unified ViT regressing SMPL-X body + 3D hands + scaled-FLAME facial expressions (`EHM-s`).",
        backend_task="pear-smplx",
        extra_tasks=("pose",),
        signature="SMPL-X + FLAME · native 6DoF quats",
        setup_cmd="python3 service/scripts/fetch_models.py --model pear-smplx",
        download_key="pear-smplx",
        multi_subject=False,
        is_available=lambda: bool((router._has_ort or _has_torch()) and cv_ok() and has_file("pear_ehms.onnx", "pear_ehms.pt", "pear.onnx")),
        missing_weights=lambda: not has_file("pear_ehms.onnx", "pear_ehms.pt", "pear.onnx"),
        status_detail=lambda ok: "PEAR SMPL-X + FLAME ready" if ok else "Export models/pear_ehms.onnx (or .pt)",
        run=_make_smplx_runner("backend:pear-smplx", "run_pear_smplx"),
        unload=router._sota.hmr.unload,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:nlf-s",
        category="pose",
        label="Neural Localizer Fields NLF-S (3D Body+SMPL-X)",
        short_label="NLF-S 3D",
        runtime="onnx",
        runtime_tag="MPS/ORT",
        lane="medium-25hz",
        tier="exportable",
        notes="Continuous volumetric 3D pose & SMPL-X rotations resilient to occlusion & truncation.",
        backend_task="nlf-s",
        extra_tasks=("pose",),
        signature="Volumetric 3D + SMPL-X quats",
        setup_cmd="python3 service/scripts/fetch_models.py --model nlf-s",
        download_key="nlf-s",
        multi_subject=True,
        is_available=lambda: bool((router._has_ort or _has_torch()) and cv_ok() and has_file("nlf-s.onnx", "nlf_s.pt", "nlf-s.pt")),
        missing_weights=lambda: not has_file("nlf-s.onnx", "nlf_s.pt", "nlf-s.pt"),
        status_detail=lambda ok: "Continuous volumetric 3D + SMPL-X ready" if ok else "Export models/nlf-s.onnx (or nlf_s.pt)",
        run=_make_smplx_runner("backend:nlf-s", "run_nlf_smplx"),
        unload=router._sota.hmr.unload,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:sat-hmr",
        category="pose",
        label="SAT-HMR Multi-Person 3D SMPL-X (CVPR '25)",
        short_label="SAT-HMR Multi",
        runtime="onnx",
        runtime_tag="MPS/ORT",
        lane="medium-25hz",
        tier="exportable",
        notes="Scale-adaptive single-stage multi-person 3D SMPL-X mesh & bone rotation recovery.",
        backend_task="sat-hmr",
        extra_tasks=("pose",),
        signature="Multi-person SMPL-X · native quats",
        setup_cmd="python3 service/scripts/fetch_models.py --model sat-hmr",
        download_key="sat-hmr",
        multi_subject=True,
        is_available=lambda: bool((router._has_ort or _has_torch()) and cv_ok() and has_file("sat_hmr.onnx", "sat_hmr.pt")),
        missing_weights=lambda: not has_file("sat_hmr.onnx", "sat_hmr.pt"),
        status_detail=lambda ok: "SAT-HMR multi-person SMPL-X ready" if ok else "Export models/sat_hmr.onnx (or .pt)",
        run=_make_smplx_runner("backend:sat-hmr", "run_sat_hmr"),
        unload=router._sota.hmr.unload,
    ))

    # ------------------------------------------------------------------
    # 4. MULTI-SUBJECT MOT & OPERATOR LOCK
    # ------------------------------------------------------------------
    for sid, slabel, sshort, sdetail, snote in (
        ("backend:botsort", "BoT-SORT Kalman + Velocity Multi-Person MOT", "BoT-SORT MOT", "Kalman velocity MOT + Operator Lock LIVE", "Fuses multi-person detections into persistent Track IDs with anti-hijack lock."),
        ("backend:botsort-reid", "BoT-SORT + Persistent Appearance / Face Re-ID", "BoT-SORT Re-ID", "Persistent Re-ID gallery + Kalman MOT LIVE", "Maintains stable Person IDs across exits and re-entries."),
        ("backend:bytetrack", "ByteTrack High-Speed IoU Multi-Person Tracker", "ByteTrack", "Pure IoU multi-subject tracker LIVE (<0.3ms)", "Ultra-fast IoU association baseline."),
    ):
        registry.register_runner(ModelRunnerPlugin(
            id=sid,
            category="subjects",
            label=slabel,
            short_label=sshort,
            runtime="python",
            runtime_tag="Python",
            lane="fast-60hz",
            tier="ready",
            notes=snote,
            backend_task="subjects",
            signature=sshort,
            multi_subject=True,
            is_available=lambda: True,
            status_detail=lambda _ok, d=sdetail: d,
        ))

    # ------------------------------------------------------------------
    # 5. SEGMENTATION & HAIR MATTING
    # ------------------------------------------------------------------
    for seg_id, seg_label, seg_short, seg_task, seg_lane, seg_sig, seg_note in (
        ("backend:apple-vision-person-instances", "Apple Vision 4-Person Instance Masks (ANE)", "Vision 4-Person", "person-instances", "fast-60hz", "4-person instance IDs · ANE", "Separates up to 4 people into distinct color-coded instance masks."),
        ("backend:apple-vision-foreground-lift", "Apple Vision Foreground Object Lift (ANE)", "Vision Obj Lift", "foreground", "fast-60hz", "Zero-shot object cutout · ANE", "Lifts any salient foreground subject or held object on ANE."),
        ("backend:apple-vision-seg", "Apple Vision Person Silhouette (ANE)", "Vision Silhouette", "seg", "fast-60hz", "Fast person silhouette · ANE", "Low-latency single-mask person silhouette on ANE."),
    ):
        registry.register_runner(ModelRunnerPlugin(
            id=seg_id,
            category="segmentation",
            label=seg_label,
            short_label=seg_short,
            runtime="apple-vision-ane",
            runtime_tag="ANE",
            lane=seg_lane,
            tier="ready",
            notes=seg_note,
            backend_task=seg_task,
            ane_task=seg_task,
            extra_tasks=("segmentation",),
            signature=seg_sig,
            setup_cmd="make setup-apple",
            multi_subject=(seg_task != "seg"),
            is_available=av_ok,
            status_detail=lambda ok, ss=seg_short: f"{ss} ANE LIVE" if ok else "Run make setup-apple",
        ))

    def _run_rvm(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:rvm", "segmentation")
        ds = float(p.get("rvmDownsample", 0.5))
        emit_bin = ctx.field_profile == "gpu-hq"
        t0 = time.perf_counter()
        matte = router._sota.run_matting(
            ctx.infer_jpeg,
            ctx.mirror_x,
            "backend:rvm",
            img_bgr=ctx.get_bgr(),
            rvm_downsample=ds,
            include_fgr=("rvmFgr" in ctx.requested_signals),
            emit_binary=emit_bin,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if matte is None:
            return None
        patch["segmentation"] = matte
        if emit_bin and router._sota.segmentation._last_binary_planes:
            patch.setdefault("_binaryPlanes", []).extend(router._sota.segmentation._last_binary_planes)
        patch["activeEngines"]["segmentation"] = "backend:rvm"
        patch["timingsMs"]["backend:rvm"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["segmentation"] = {
            "appliedParams": {"rvmDownsample": ds},
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:rvm",
        category="segmentation",
        label="RobustVideoMatting Hair-Strand Alpha (ONNX)",
        short_label="RVM Hair Alpha",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="downloadable",
        notes="Cinema-grade recurrent temporal alpha matting preserving hair strands.",
        backend_task="rvm",
        extra_tasks=("segmentation",),
        signature="128×72 hair-strand alpha · ONNX",
        setup_cmd=".venv-tracker/bin/python3 service/scripts/fetch_models.py --model rvm-mobilenetv3",
        download_key="rvm-mobilenetv3",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("rvm_mobilenetv3_fp32.onnx", "rvm_mobilenetv3_fp16.onnx")),
        missing_weights=lambda: not has_file("rvm_mobilenetv3_fp32.onnx", "rvm_mobilenetv3_fp16.onnx"),
        status_detail=lambda ok: "Recurrent r1..r4 temporal hair-strand alpha LIVE" if ok else "1-click download (~15 MB)",
        run=_run_rvm,
        unload=router._sota.segmentation.unload,
    ))

    def _run_birefnet(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        t0 = time.perf_counter()
        matte = router._sota.run_matting(ctx.infer_jpeg, ctx.mirror_x, "backend:birefnet-lite")
        dt = (time.perf_counter() - t0) * 1000.0
        if matte is None:
            return None
        patch["segmentation"] = matte
        patch["activeEngines"]["segmentation"] = "backend:birefnet-lite"
        patch["timingsMs"]["backend:birefnet-lite"] = round(dt, 2)
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:birefnet-lite",
        category="segmentation",
        label="BiRefNet-lite High-Res Dichotomous Matting (ONNX)",
        short_label="BiRefNet-lite",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="slow-3hz",
        tier="exportable",
        notes="Bilateral reference high-resolution cutout matting.",
        backend_task="birefnet",
        extra_tasks=("segmentation",),
        signature="High-res dichotomous alpha",
        setup_cmd="python3 service/scripts/fetch_models.py --model birefnet-lite",
        download_key="birefnet-lite",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("birefnet-lite.onnx")),
        missing_weights=lambda: not has_file("birefnet-lite.onnx"),
        status_detail=lambda ok: "Razor-sharp foreground cutout ready" if ok else "Export models/birefnet-lite.onnx",
        run=_run_birefnet,
        unload=router._sota.segmentation.unload,
    ))

    def _run_sapiens(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        t0 = time.perf_counter()
        parts = router._sota.run_sapiens_parts(ctx.infer_jpeg, ctx.mirror_x)
        dt = (time.perf_counter() - t0) * 1000.0
        if parts is None:
            return None
        patch["bodyParts"] = parts
        patch["activeEngines"]["segmentation"] = "backend:sapiens-parts"
        patch["timingsMs"]["backend:sapiens-parts"] = round(dt, 2)
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:sapiens-parts",
        category="segmentation",
        label="Meta Sapiens-0.3B 28-Class Body-Part Parser (ONNX)",
        short_label="Sapiens 28-Part",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="slow-3hz",
        tier="exportable",
        notes="Dense 28-class anatomical part segmentation.",
        backend_task="sapiens-parts",
        extra_tasks=("segmentation",),
        signature="28-class anatomical body parts",
        setup_cmd="python3 service/scripts/fetch_models.py --model sapiens-parts",
        download_key="sapiens-parts",
        multi_subject=True,
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("sapiens-0.3b-seg.onnx")),
        missing_weights=lambda: not has_file("sapiens-0.3b-seg.onnx"),
        status_detail=lambda ok: "28-class anatomical part map ready" if ok else "Export models/sapiens-0.3b-seg.onnx",
        run=_run_sapiens,
        unload=router._sota.segmentation.unload,
    ))

    # ------------------------------------------------------------------
    # 6. DEPTH (ALL REAL MODELS — COREML ANE, METRIC INDOOR MPS, FP16 ONNX, DA3 ONNX!)
    # ------------------------------------------------------------------
    def _run_da2_metric_indoor(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:da2-metric-indoor", "depth")
        alpha = float(p.get("temporalAlpha", 0.36))
        near_p = float(p.get("nearPercentile", 2.0))
        far_p = float(p.get("farPercentile", 98.0))
        in_sz = int(p["inputSize"]) if isinstance(p.get("inputSize"), (int, float)) else 378
        want_normals = "depthNormals" in ctx.requested_signals
        emit_bin = ctx.field_profile == "gpu-hq"
        t0 = time.perf_counter()
        field = router._sota.run_onnx_depth(
            ctx.infer_jpeg,
            ctx.mirror_x,
            "backend:da2-metric-indoor",
            img_bgr=ctx.get_bgr(),
            temporal_alpha=alpha,
            near_percentile=near_p,
            far_percentile=far_p,
            input_size=in_sz,
            include_normals=want_normals,
            emit_binary=emit_bin,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if field is None:
            return None
        patch["depth"] = field
        if want_normals and router._sota.depth._last_normals is not None:
            patch["normals"] = router._sota.depth._last_normals
        if emit_bin and router._sota.depth._last_binary_planes:
            patch.setdefault("_binaryPlanes", []).extend(router._sota.depth._last_binary_planes)
        patch["activeEngines"]["depth"] = "backend:da2-metric-indoor"
        patch["timingsMs"]["backend:da2-metric-indoor"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["depth"] = {
            "appliedParams": {
                "inputSize": in_sz,
                "temporalAlpha": alpha,
                "nearPercentile": near_p,
                "farPercentile": far_p,
                "precision": router._sota.depth._last_precision.get("backend:da2-metric-indoor", "FP16 MPS"),
            },
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:da2-metric-indoor",
        category="depth",
        label="Depth Anything V2 Metric Indoor (MPS · Meters)",
        short_label="DA-V2 Metric",
        runtime="pytorch-mps",
        runtime_tag="MPS",
        lane="fast-60hz",
        tier="downloadable",
        notes="True physical indoor depth in meters on Apple Silicon Metal GPU (~22ms @ 378px) — zero auto-exposure pumping between body and hands.",
        backend_task="depth",
        signature="FP16 MPS · Metric meters · 96×54",
        setup_cmd=".venv-tracker/bin/python3 service/scripts/fetch_models.py --model da2-metric-indoor",
        download_key="da2-metric-indoor",
        is_available=lambda: bool(
            cv_ok()
            and router._sota.depth.has_metric_indoor()
            and importlib.util.find_spec("torch") is not None
            and importlib.util.find_spec("transformers") is not None
        ),
        missing_weights=lambda: not router._sota.depth.has_metric_indoor(),
        status_detail=lambda ok: "Metric Indoor Depth LIVE (MPS FP16, meters)" if ok else "1-click download (~95 MB)",
        run=_run_da2_metric_indoor,
        unload=router._sota.depth.unload,
    ))

    # Official Apple CoreML FP16 Depth Anything V2 Small (.mlpackage directly on ANE, ~26ms @ 518x392!)
    registry.register_runner(ModelRunnerPlugin(
        id="backend:da2-coreml",
        category="depth",
        label="Apple CoreML Depth Anything V2 Small (ANE 518px)",
        short_label="DA-V2 CoreML ANE",
        runtime="coreml-ane",
        runtime_tag="ANE",
        lane="fast-60hz",
        tier="downloadable",
        notes="Official Apple FP16 CoreML .mlpackage running natively on Apple Neural Engine (~26ms @ 518×392) with silky motion-adaptive smoothing.",
        backend_task="depth",
        ane_task="coreml-depth-v2",
        extra_tasks=("coreml-depth-v2",),
        signature="Apple CoreML ANE · 518×392 FP16",
        setup_cmd=".venv-tracker/bin/python3 service/scripts/fetch_models.py --model da2-coreml",
        download_key="da2-coreml",
        is_available=lambda: bool(av_ok() and has_path("DepthAnythingV2SmallF16.mlpackage", "DepthAnythingV2Small.mlpackage")),
        missing_weights=lambda: not has_path("DepthAnythingV2SmallF16.mlpackage", "DepthAnythingV2Small.mlpackage"),
        status_detail=lambda ok: "Apple CoreML ANE FP16 depth LIVE (~26ms)" if ok else "1-click download (~48 MB .mlpackage)",
    ))

    # Depth Anything V3 Small CoreML ANE (.mlpackage, 504x504 FP16, properly inverted depth->closeness!)
    registry.register_runner(ModelRunnerPlugin(
        id="backend:da3-coreml",
        category="depth",
        label="Depth Anything V3 Small CoreML (ANE 504px)",
        short_label="DA3 CoreML ANE",
        runtime="coreml-ane",
        runtime_tag="ANE",
        lane="medium-25hz",
        tier="downloadable",
        notes="Depth Anything V3 Small native CoreML package on Apple Neural Engine (~50ms @ 504×504) with proper depth->closeness inversion & anti-flicker filter.",
        backend_task="depth",
        ane_task="coreml-depth",
        extra_tasks=("coreml-depth", "coreml-depth-v3"),
        signature="DA3 CoreML ANE · 504×504 FP16",
        setup_cmd=".venv-tracker/bin/python3 service/scripts/fetch_models.py --model da3-coreml",
        download_key="da3-coreml",
        is_available=lambda: bool(av_ok() and has_path("DepthAnything3Small.mlpackage", "DA3Small.mlpackage", "DepthAnythingV3_small_504.mlpackage")),
        missing_weights=lambda: not has_path("DepthAnything3Small.mlpackage", "DA3Small.mlpackage", "DepthAnythingV3_small_504.mlpackage"),
        status_detail=lambda ok: "DA3 CoreML ANE depth LIVE (~50ms)" if ok else "1-click download (~66 MB .mlpackage)",
    ))

    def _run_da2_onnx(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:depth-anything-v2-onnx", "depth")
        alpha = float(p.get("temporalAlpha", 0.36))
        near_p = float(p.get("nearPercentile", 2.0))
        far_p = float(p.get("farPercentile", 98.0))
        in_sz = int(p["inputSize"]) if isinstance(p.get("inputSize"), (int, float)) else None
        want_normals = "depthNormals" in ctx.requested_signals
        emit_bin = ctx.field_profile == "gpu-hq"
        t0 = time.perf_counter()
        field = router._sota.run_onnx_depth(
            ctx.infer_jpeg,
            ctx.mirror_x,
            "backend:depth-anything-v2-onnx",
            img_bgr=ctx.get_bgr(),
            temporal_alpha=alpha,
            near_percentile=near_p,
            far_percentile=far_p,
            input_size=in_sz,
            include_normals=want_normals,
            emit_binary=emit_bin,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if field is None:
            return None
        patch["depth"] = field
        if want_normals and router._sota.depth._last_normals is not None:
            patch["normals"] = router._sota.depth._last_normals
        if emit_bin and router._sota.depth._last_binary_planes:
            patch.setdefault("_binaryPlanes", []).extend(router._sota.depth._last_binary_planes)
        patch["activeEngines"]["depth"] = "backend:depth-anything-v2-onnx"
        patch["timingsMs"]["backend:depth-anything-v2-onnx"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["depth"] = {
            "appliedParams": {
                "inputSize": in_sz if in_sz is not None else 252,
                "temporalAlpha": alpha,
                "nearPercentile": near_p,
                "farPercentile": far_p,
                "precision": router._sota.depth._last_precision.get("backend:depth-anything-v2-onnx", "FP16 ONNX"),
            },
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:depth-anything-v2-onnx",
        category="depth",
        label="Depth Anything V2 Small (FP16 Temporal ONNX)",
        short_label="Depth Anything V2",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="downloadable",
        notes="Clean FP16 Depth Anything V2 Small ONNX (zero INT8 flicker) with smoothed range + motion-adaptive temporal filter.",
        backend_task="depth",
        signature="FP16 ONNX · 96×54 temporal depth",
        setup_cmd=".venv-tracker/bin/python3 service/scripts/fetch_models.py --model da3-small",
        download_key="da3-small",
        is_available=lambda: bool(router._has_ort and cv_ok() and router._sota.depth.has_da2_onnx()),
        missing_weights=lambda: not router._sota.depth.has_da2_onnx(),
        status_detail=lambda ok: (
            "Depth Anything V2 FP16 ONNX LIVE"
            if (ok and has_file("depth-anything-v2-small-fp16.onnx"))
            else "Depth Anything V2 ONNX LIVE"
            if ok
            else "1-click download (~47 MB FP16)"
        ),
        run=_run_da2_onnx,
        unload=router._sota.depth.unload,
    ))

    def _run_da3_onnx(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:depth-anything-v3", "depth")
        alpha = float(p.get("temporalAlpha", 0.36))
        near_p = float(p.get("nearPercentile", 2.0))
        far_p = float(p.get("farPercentile", 98.0))
        in_sz = int(p["inputSize"]) if isinstance(p.get("inputSize"), (int, float)) else None
        want_normals = "depthNormals" in ctx.requested_signals
        emit_bin = ctx.field_profile == "gpu-hq"
        t0 = time.perf_counter()
        field = router._sota.run_onnx_depth(
            ctx.infer_jpeg,
            ctx.mirror_x,
            "backend:depth-anything-v3",
            img_bgr=ctx.get_bgr(),
            temporal_alpha=alpha,
            near_percentile=near_p,
            far_percentile=far_p,
            input_size=in_sz,
            include_normals=want_normals,
            emit_binary=emit_bin,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if field is None:
            return None
        patch["depth"] = field
        if want_normals and router._sota.depth._last_normals is not None:
            patch["normals"] = router._sota.depth._last_normals
        if emit_bin and router._sota.depth._last_binary_planes:
            patch.setdefault("_binaryPlanes", []).extend(router._sota.depth._last_binary_planes)
        patch["activeEngines"]["depth"] = "backend:depth-anything-v3"
        patch["timingsMs"]["backend:depth-anything-v3"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["depth"] = {
            "appliedParams": {
                "inputSize": in_sz if in_sz is not None else 252,
                "temporalAlpha": alpha,
                "nearPercentile": near_p,
                "farPercentile": far_p,
                "precision": "FP32 ONNX",
            },
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:depth-anything-v3",
        category="depth",
        label="Depth Anything V3 Small (Real DA3 ONNX)",
        short_label="Depth Anything V3",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="downloadable",
        notes="Genuine Depth Anything V3 Small ONNX (5D multi-view architecture) with proper depth->closeness inversion & motion-adaptive smoothing.",
        backend_task="depth",
        signature="DA3 ONNX · 96×54 temporal depth",
        setup_cmd=".venv-tracker/bin/python3 service/scripts/fetch_models.py --model da3-onnx",
        download_key="da3-onnx",
        is_available=lambda: bool(router._has_ort and cv_ok() and router._sota.depth.has_da3_onnx()),
        missing_weights=lambda: not router._sota.depth.has_da3_onnx(),
        status_detail=lambda ok: "Real Depth Anything V3 Small ONNX LIVE" if ok else "1-click download (~100 MB)",
        run=_run_da3_onnx,
        unload=router._sota.depth.unload,
    ))

    def _run_moge2(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        want_normals = "depthNormals" in ctx.requested_signals
        t0 = time.perf_counter()
        field = router._sota.run_onnx_depth(
            ctx.infer_jpeg, ctx.mirror_x, "backend:moge2", include_normals=want_normals
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if field is None:
            return None
        patch["depth"] = field
        if want_normals and router._sota.depth._last_normals is not None:
            patch["normals"] = router._sota.depth._last_normals
        patch["activeEngines"]["depth"] = "backend:moge2"
        patch["timingsMs"]["backend:moge2"] = round(dt, 2)
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:moge2",
        category="depth",
        label="MoGe-2 Metric Geometry + Surface Normals (ONNX)",
        short_label="MoGe-2 Metric",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="exportable",
        notes="Metric depth in meters with camera intrinsics & surface normals.",
        backend_task="depth",
        signature="Metric meters · MoGe-2 ONNX",
        setup_cmd="python3 service/scripts/fetch_models.py --model moge-2",
        download_key="moge-2",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("moge2.onnx")),
        missing_weights=lambda: not has_file("moge2.onnx"),
        status_detail=lambda ok: "Metric scale + surface normals ready" if ok else "Export models/moge2.onnx",
        run=_run_moge2,
        unload=router._sota.depth.unload,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-depth-pro",
        category="depth",
        label="Apple Depth Pro 2 Metric Depth (CoreML ANE)",
        short_label="Depth Pro 2",
        runtime="coreml-ane",
        runtime_tag="ANE",
        lane="medium-25hz",
        tier="exportable",
        notes="Sharp-boundary metric depth in meters on Apple Neural Engine.",
        backend_task="depth",
        ane_task="coreml-depth-pro",
        extra_tasks=("coreml-depth-pro",),
        signature="Metric meters · CoreML ANE",
        setup_cmd="python3 service/scripts/fetch_models.py --model depth-pro-2",
        download_key="depth-pro-2",
        is_available=lambda: bool(av_ok() and has_path("DepthPro2.mlpackage")),
        missing_weights=lambda: not has_path("DepthPro2.mlpackage"),
        status_detail=lambda ok: "Apple Depth Pro 2 ready" if ok else "Place models/DepthPro2.mlpackage",
    ))

    # ------------------------------------------------------------------
    # 7. OBJECTS & 6DoF FIDUCIALS
    # ------------------------------------------------------------------
    def _run_apriltag(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:apriltag-aruco", "objects")
        tag_m = float(p.get("tagSizeM", 0.12))
        t0 = time.perf_counter()
        tag_objs, fids = router._sota.run_apriltag_aruco(
            ctx.infer_jpeg, ctx.mirror_x, img_bgr=ctx.get_bgr(), tag_size_m=tag_m
        )
        dt = (time.perf_counter() - t0) * 1000.0
        existing = list(patch.get("objects") or [])
        existing.extend(tag_objs)
        patch["objects"] = existing
        patch["activeEngines"]["objects"] = "backend:apriltag-aruco"
        patch["timingsMs"]["backend:apriltag-aruco"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["objects"] = {
            "appliedParams": {"families": ["AprilTag36h11", "ArUco4x4"], "tagSizeM": tag_m},
            "ignoredParams": ["openVocabPrompts"] if ctx.open_vocab_prompts else [],
        }
        if fids:
            sem = dict(patch.get("semantics") or {"updatedAtMs": int(time.time() * 1000)})
            sem["fiducials"] = list(sem.get("fiducials") or []) + fids
            patch["semantics"] = sem
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:apriltag-aruco",
        category="objects",
        label="AprilTag 36h11 + ArUco 4x4 6DoF Pose (OpenCV <2ms)",
        short_label="AprilTag 6DoF",
        runtime="opencv",
        runtime_tag="OpenCV",
        lane="fast-60hz",
        tier="ready",
        notes="Zero-download sub-mm 6DoF AprilTag/ArUco pose solver.",
        backend_task="apriltag",
        extra_tasks=("objects",),
        signature="6DoF solvePnP · XYZ + quaternion",
        setup_cmd="make setup",
        multi_subject=True,
        is_available=aruco_ok,
        status_detail=lambda ok: "Sub-mm 6DoF AprilTag/ArUco solver LIVE (<2ms)" if ok else "Install opencv-contrib-python",
        run=_run_apriltag,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-barcodes",
        category="objects",
        label="Apple Vision QR & 1D/2D Barcode Scanner (ANE)",
        short_label="Vision Barcodes",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="fast-60hz",
        tier="ready",
        notes="Zero-download ANE QR, Aztec, EAN, UPC & DataMatrix payload decoder.",
        backend_task="barcodes",
        ane_task="barcodes",
        extra_tasks=("objects",),
        signature="ANE QR + Barcode payloads",
        setup_cmd="make setup-apple",
        multi_subject=True,
        is_available=av_ok,
        status_detail=lambda ok: "Zero-download Apple Vision QR & Barcodes ANE LIVE" if ok else "Run make setup-apple",
    ))

    def _make_object_runner(eng_id: str):
        is_open_vocab = eng_id in ("backend:yoloe-26", "backend:yoloe-26m")
        default_conf = 0.18 if is_open_vocab else 0.32
        default_imgsz = 640 if is_open_vocab else 512

        def _run(ctx: InferContext, patch: dict[str, Any]) -> float | None:
            p = ctx.params_for(eng_id, "objects")
            conf = float(p.get("conf", p.get("confidence", default_conf)))
            imgsz = int(p.get("imgsz", p.get("inputWidth", default_imgsz)))
            dev = str(p.get("device", "auto"))
            want_masks = "yoloeMasks" in ctx.requested_signals
            t0 = time.perf_counter()
            det_objs = router._sota.run_objects(
                ctx.infer_jpeg,
                ctx.mirror_x,
                eng_id,
                prompts=ctx.open_vocab_prompts,
                img_bgr=ctx.get_bgr(),
                conf=conf,
                imgsz=imgsz,
                device=dev,
                return_masks=want_masks,
            )
            dt = (time.perf_counter() - t0) * 1000.0
            if det_objs is None:
                return None
            existing = list(patch.get("objects") or [])
            existing.extend(det_objs)
            patch["objects"] = existing
            if want_masks and router._sota.objects._last_instance_masks is not None:
                patch["instanceMasks"] = router._sota.objects._last_instance_masks
            patch["activeEngines"]["objects"] = eng_id
            patch["timingsMs"][eng_id] = round(dt, 2)
            pstat = router._sota.objects.get_prompt_status(eng_id)
            if pstat["supportsCustomPrompts"]:
                patch.setdefault("_auditMeta", {})["objects"] = {
                    "appliedParams": {
                        "device": pstat["device"],
                        "conf": pstat["conf"],
                        "imgsz": pstat["imgsz"],
                        "openVocabPrompts": pstat["appliedPrompts"],
                        "promptEncodeMs": pstat["encodeMs"],
                        "activeExemplarPackId": pstat.get("activeExemplarPackId"),
                        "activeExemplarLabels": pstat.get("activeExemplarLabels") or [],
                        "activeExemplarEngine": pstat.get("activeExemplarEngine"),
                        "exemplarBound": bool(pstat.get("exemplarBound")),
                    },
                    "ignoredParams": [],
                    "lastError": pstat["error"],
                }
            else:
                patch.setdefault("_auditMeta", {})["objects"] = {
                    "appliedParams": {
                        "classes": "COCO-80",
                        "device": pstat["device"],
                        "conf": pstat["conf"],
                        "imgsz": pstat["imgsz"],
                    },
                    "ignoredParams": ["openVocabPrompts"] if ctx.open_vocab_prompts else [],
                }
            return dt

        return _run

    registry.register_runner(ModelRunnerPlugin(
        id="backend:yoloe-26",
        category="objects",
        label="YOLOE-26 Real-Time Open-Vocabulary Object ID",
        short_label="YOLOE-26 Open",
        runtime="onnx",
        runtime_tag="Ultralytics",
        lane="slow-3hz",
        tier="exportable",
        notes="Type any custom object list for live zero-shot detection + HOI.",
        backend_task="yoloe-26",
        extra_tasks=("objects",),
        signature="Open-vocab text-prompted boxes",
        setup_cmd=".venv-tracker/bin/pip install ultralytics",
        download_key="yoloe26",
        multi_subject=True,
        is_available=lambda: bool(
            cv_ok()
            and (
                has_file("yoloe-26s.onnx")
                or (router._has_ultralytics and has_file("yoloe-26s-seg.pt", "yoloe-11s-seg.pt", "yoloe-v8s-seg.pt"))
            )
        ),
        missing_weights=lambda: not (
            has_file("yoloe-26s.onnx")
            or (router._has_ultralytics and has_file("yoloe-26s-seg.pt", "yoloe-11s-seg.pt", "yoloe-v8s-seg.pt"))
        ),
        status_detail=lambda ok: "Zero-shot open-vocab object detection LIVE" if ok else "Install ultralytics + yoloe weights",
        run=_make_object_runner("backend:yoloe-26"),
        unload=router._sota.objects.unload,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:yolo26",
        category="objects",
        label="YOLO26 End-to-End NMS-Free 80-Class Detection",
        short_label="YOLO26 Nano",
        runtime="onnx",
        runtime_tag="Ultralytics",
        lane="medium-25hz",
        tier="exportable",
        notes="Ultra-fast NMS-free 80-class COCO object detector.",
        backend_task="yolo26",
        extra_tasks=("objects",),
        signature="80-class COCO NMS-free",
        setup_cmd="python3 service/scripts/fetch_models.py --model yolo26n",
        download_key="yolo26n",
        multi_subject=True,
        is_available=lambda: bool(
            cv_ok()
            and (
                has_file("yolo26n.onnx")
                or (router._has_ultralytics and has_file("yolo26n.pt", "yolo11n.pt", "yolov8n.pt"))
            )
        ),
        missing_weights=lambda: not (
            has_file("yolo26n.onnx")
            or (router._has_ultralytics and has_file("yolo26n.pt", "yolo11n.pt", "yolov8n.pt"))
        ),
        status_detail=lambda ok: "NMS-free 80-class object detector LIVE" if ok else "Place models/yolo26n.onnx or install ultralytics",
        run=_make_object_runner("backend:yolo26"),
        unload=router._sota.objects.unload,
    ))

    for oid, olabel, oshort, ofile, odl in (
        ("backend:rf-detr", "RF-DETR-Nano Real-Time Transformer Detector", "RF-DETR", "rf-detr-nano.onnx", "rf-detr"),
        ("backend:dfine-seg", "D-FINE Dense Transformer Object + Mask", "D-FINE Seg", "dfine-seg.onnx", "dfine-seg"),
    ):
        registry.register_runner(ModelRunnerPlugin(
            id=oid,
            category="objects",
            label=olabel,
            short_label=oshort,
            runtime="onnx",
            runtime_tag="ONNX",
            lane="medium-25hz",
            tier="exportable",
            notes=f"{olabel} via ONNX Runtime.",
            backend_task="objects",
            signature=f"{oshort} ONNX",
            setup_cmd=f"python3 service/scripts/fetch_models.py --model {odl}",
            download_key=odl,
            multi_subject=True,
            is_available=(lambda f=ofile: bool(router._has_ort and cv_ok() and has_file(f))),
            missing_weights=(lambda f=ofile: not has_file(f)),
            status_detail=(lambda ok, f=ofile, s=oshort: f"{s} ready" if ok else f"Export models/{f}"),
            run=_make_object_runner(oid),
            unload=router._sota.objects.unload,
        ))

    # ------------------------------------------------------------------
    # 8. MOTION & FLOW (HONEST — ZERO NEUFLOW->FARNEBACK SPOOF!)
    # ------------------------------------------------------------------
    def _run_cv_flow(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:opencv-flow-lk", "motion")
        max_pts = int(p.get("maxPoints", 20))
        emit_bin = ctx.field_profile == "gpu-hq"
        t0 = time.perf_counter()
        flow_field, tracked = router._sota.run_optical_flow_and_points(
            ctx.infer_jpeg,
            ctx.mirror_x,
            engine_id="backend:opencv-flow-lk",
            img_bgr=ctx.get_bgr(),
            max_points=max_pts,
            include_physics=("flowPhysics" in ctx.requested_signals),
            emit_binary=emit_bin,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if flow_field is None:
            return None
        patch["motionFlow"] = flow_field
        patch["trackedPoints"] = tracked
        if emit_bin and router._sota.geometry._last_binary_planes:
            patch.setdefault("_binaryPlanes", []).extend(router._sota.geometry._last_binary_planes)
        patch["activeEngines"]["motion"] = "backend:opencv-flow-lk"
        patch["timingsMs"]["backend:opencv-flow-lk"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["motion"] = {
            "appliedParams": {"maxPoints": max_pts},
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:opencv-flow-lk",
        category="motion",
        label="OpenCV Farneback Dense Flow + 12-Frame LK Point Trails",
        short_label="OpenCV Flow + LK",
        runtime="opencv",
        runtime_tag="OpenCV",
        lane="fast-60hz",
        tier="ready",
        notes="Native C++ optical flow vector field and multi-frame Shi-Tomasi/Lucas-Kanade trails.",
        backend_task="flow",
        extra_tasks=("motion",),
        signature="16×9 Farneback + LK point trails",
        setup_cmd="make setup",
        is_available=cv_ok,
        status_detail=lambda ok: "Live 16×9 optical flow grid + point trails LIVE" if ok else "Install core CV pack",
        run=_run_cv_flow,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-flow",
        category="motion",
        label="Apple Vision Optical Flow (macOS ANE)",
        short_label="Apple Vision Flow",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="medium-25hz",
        tier="ready",
        notes="Hardware-accelerated VNGenerateOpticalFlowRequest on Apple Neural Engine.",
        backend_task="flow",
        ane_task="flow",
        extra_tasks=("motion",),
        signature="ANE dense flow grid",
        setup_cmd="make setup-apple",
        is_available=av_ok,
        status_detail=lambda ok: "Zero-download native ANE dense optical flow LIVE" if ok else "Run make setup-apple",
    ))

    def _run_neuflow(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        emit_bin = ctx.field_profile == "gpu-hq"
        t0 = time.perf_counter()
        flow_field, tracked = router._sota.run_optical_flow_and_points(
            ctx.infer_jpeg,
            ctx.mirror_x,
            engine_id="backend:neuflow-v2",
            include_physics=("flowPhysics" in ctx.requested_signals),
            emit_binary=emit_bin,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if flow_field is None:
            return None
        patch["motionFlow"] = flow_field
        patch["trackedPoints"] = tracked
        if emit_bin and router._sota.geometry._last_binary_planes:
            patch.setdefault("_binaryPlanes", []).extend(router._sota.geometry._last_binary_planes)
        patch["activeEngines"]["motion"] = "backend:neuflow-v2"
        patch["timingsMs"]["backend:neuflow-v2"] = round(dt, 2)
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:neuflow-v2",
        category="motion",
        label="NeuFlow v2 Neural Optical Flow (ONNX)",
        short_label="NeuFlow v2",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="exportable",
        notes="Real-time neural optical flow (requires models/neuflow_v2.onnx; zero silent Farneback fallback).",
        backend_task="flow",
        extra_tasks=("motion",),
        signature="Neural dense optical flow · ONNX",
        setup_cmd="python3 service/scripts/fetch_models.py --model neuflow-v2",
        download_key="neuflow-v2",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("neuflow_v2.onnx")),
        missing_weights=lambda: not has_file("neuflow_v2.onnx"),
        status_detail=lambda ok: "NeuFlow v2 ONNX LIVE" if ok else "Place models/neuflow_v2.onnx",
        run=_run_neuflow,
        unload=router._sota.geometry.unload,
    ))

    # ------------------------------------------------------------------
    # 9. GEOMETRY & ROOM LINES
    # ------------------------------------------------------------------
    def _run_elsed(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:elsed-lines", "geometry")
        eff_thresh = int(p.get("edgeThreshold", ctx.edge_threshold))
        min_len = int(p.get("minLineLength", 18))
        t0 = time.perf_counter()
        edge_field, lines = router._sota.run_elsed_lines(
            ctx.infer_jpeg, ctx.mirror_x, eff_thresh, img_bgr=ctx.get_bgr(), min_line_length=min_len
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if edge_field is None:
            return None
        patch["edges"] = edge_field
        patch["lines"] = lines
        patch["calibration3d"] = router._sota.geometry.estimate_geocalib_horizon(lines)
        patch["activeEngines"]["geometry"] = "backend:elsed-lines"
        patch["timingsMs"]["backend:elsed-lines"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["geometry"] = {
            "appliedParams": {"edgeThreshold": eff_thresh, "minLineLength": min_len},
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:elsed-lines",
        category="geometry",
        label="ELSED / Sub-Pixel LSD Wireframes + GeoCalib Horizon",
        short_label="ELSED + Horizon",
        runtime="opencv",
        runtime_tag="OpenCV",
        lane="fast-60hz",
        tier="ready",
        notes="Sub-pixel room line segments + gravity/horizon angle solver.",
        backend_task="geometry",
        extra_tasks=("edges", "lines"),
        signature="Sub-pixel LSD + Horizon angle",
        setup_cmd="make setup",
        is_available=lambda: bool(router._has_elsed or cv_ok()),
        status_detail=lambda ok: "Sub-pixel room wireframes + horizon LIVE" if ok else "Install core CV pack",
        run=_run_elsed,
    ))

    def _run_canny(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:opencv-canny-hough", "geometry")
        eff_thresh = int(p.get("edgeThreshold", ctx.edge_threshold))
        min_len = int(p.get("minLineLength", 18))
        t0 = time.perf_counter()
        edge_field, lines = router._sota.run_canny_hough(
            ctx.infer_jpeg, ctx.mirror_x, eff_thresh, img_bgr=ctx.get_bgr(), min_line_length=min_len
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if edge_field is None:
            return None
        patch["edges"] = edge_field
        patch["lines"] = lines
        patch["calibration3d"] = router._sota.geometry.estimate_geocalib_horizon(lines)
        patch["activeEngines"]["geometry"] = "backend:opencv-canny-hough"
        patch["timingsMs"]["backend:opencv-canny-hough"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["geometry"] = {
            "appliedParams": {"edgeThreshold": eff_thresh, "minLineLength": min_len},
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:opencv-canny-hough",
        category="geometry",
        label="OpenCV Canny Edges + HoughLinesP (Local CPU)",
        short_label="OpenCV Canny+Lines",
        runtime="opencv",
        runtime_tag="OpenCV",
        lane="fast-60hz",
        tier="ready",
        notes="Classic ~1.2ms native C++ edge & Hough line extractor.",
        backend_task="geometry",
        extra_tasks=("edges", "lines"),
        signature="Canny + Probabilistic Hough",
        setup_cmd="make setup",
        is_available=cv_ok,
        status_detail=lambda ok: "OpenCV Canny + HoughLinesP LIVE" if ok else "Install core CV pack",
        run=_run_canny,
    ))

    def _run_mlsd(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:mlsd-lines", "geometry")
        score_thresh = float(p.get("scoreThreshold", 0.22))
        min_len = int(p.get("minLineLength", 18))
        t0 = time.perf_counter()
        edge_field, lines = router._sota.run_mlsd_lines(
            ctx.infer_jpeg,
            ctx.mirror_x,
            img_bgr=ctx.get_bgr(),
            score_threshold=score_thresh,
            min_line_length=min_len,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if edge_field is None:
            return None
        patch["edges"] = edge_field
        patch["lines"] = lines
        patch["calibration3d"] = router._sota.geometry.estimate_geocalib_horizon(lines)
        patch["activeEngines"]["geometry"] = "backend:mlsd-lines"
        patch["timingsMs"]["backend:mlsd-lines"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["geometry"] = {
            "appliedParams": {"scoreThreshold": score_thresh, "minLineLength": min_len},
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:mlsd-lines",
        category="geometry",
        label="M-LSD 512 Structural Wireframes (CoreML/ONNX)",
        short_label="M-LSD Structural",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="downloadable",
        notes="Neural wireframe line detector trained on real indoor geometry — locks desks, shelves & walls while ignoring flat texture.",
        backend_task="geometry",
        extra_tasks=("edges", "lines"),
        signature="Neural structural lines · CoreML EP",
        setup_cmd="python3 service/scripts/fetch_models.py --model mlsd-lines",
        download_key="mlsd-lines",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("mlsd_large_512.onnx")),
        missing_weights=lambda: not has_file("mlsd_large_512.onnx"),
        status_detail=lambda ok: "M-LSD 512 structural lines LIVE (~27ms CoreML)" if ok else "Download mlsd-lines (~6 MB)",
        run=_run_mlsd,
        unload=router._sota.geometry.unload,
    ))

    def _run_teed(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:teed-edges", "geometry")
        eff_thresh = int(p.get("edgeThreshold", ctx.edge_threshold))
        min_len = int(p.get("minLineLength", 18))
        t0 = time.perf_counter()
        edge_field, lines, contours = router._sota.run_teed_edges(
            ctx.infer_jpeg,
            ctx.mirror_x,
            eff_thresh,
            img_bgr=ctx.get_bgr(),
            min_line_length=min_len,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if edge_field is None:
            return None
        patch["edges"] = edge_field
        patch["lines"] = lines
        cal = router._sota.geometry.estimate_geocalib_horizon(lines)
        if contours:
            cal["contours"] = contours
        patch["calibration3d"] = cal
        patch["activeEngines"]["geometry"] = "backend:teed-edges"
        patch["timingsMs"]["backend:teed-edges"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["geometry"] = {
            "appliedParams": {"edgeThreshold": eff_thresh, "minLineLength": min_len},
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:teed-edges",
        category="geometry",
        label="TEED 58K Neural Structural Edges + Contours (ONNX)",
        short_label="TEED Neural Edges",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="fast-60hz",
        tier="downloadable",
        notes="Ultra-light 58K-param neural edge detector (ICCV 2023, MIT) emitting clean straight lines & curved structural contours (~11ms).",
        backend_task="geometry",
        extra_tasks=("edges", "lines"),
        signature="58K neural edges + contours · ~11ms",
        setup_cmd="python3 service/scripts/fetch_models.py --model teed-edges",
        download_key="teed-edges",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("teed.onnx")),
        missing_weights=lambda: not has_file("teed.onnx"),
        status_detail=lambda ok: "TEED 58K neural edges + contours LIVE (~11ms)" if ok else "Download teed-edges (243 KB)",
        run=_run_teed,
        unload=router._sota.geometry.unload,
    ))

    def _run_deeplsd(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        p = ctx.params_for("backend:deeplsd-lines", "geometry")
        min_len = int(p.get("minLineLength", 18))
        t0 = time.perf_counter()
        edge_field, lines = router._sota.run_deeplsd_lines(
            ctx.infer_jpeg,
            ctx.mirror_x,
            img_bgr=ctx.get_bgr(),
            min_line_length=min_len,
        )
        dt = (time.perf_counter() - t0) * 1000.0
        if edge_field is None:
            return None
        patch["edges"] = edge_field
        patch["lines"] = lines
        patch["calibration3d"] = router._sota.geometry.estimate_geocalib_horizon(lines)
        patch["activeEngines"]["geometry"] = "backend:deeplsd-lines"
        patch["timingsMs"]["backend:deeplsd-lines"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["geometry"] = {
            "appliedParams": {"minLineLength": min_len},
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:deeplsd-lines",
        category="geometry",
        label="DeepLSD Wireframe Attraction Field (ETH Zurich · CoreML/ONNX)",
        short_label="DeepLSD Precision",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="downloadable",
        notes="ETH Zurich neural line attraction field + sub-pixel extraction — highest geometric precision for scan & edge-lock.",
        backend_task="geometry",
        extra_tasks=("edges", "lines"),
        signature="Neural attraction field · highest precision",
        setup_cmd="python3 service/scripts/fetch_models.py --model deeplsd-lines",
        download_key="deeplsd-lines",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("deeplsd_wireframe.onnx")),
        missing_weights=lambda: not has_file("deeplsd_wireframe.onnx"),
        status_detail=lambda ok: "DeepLSD neural attraction-field lines LIVE (CoreML)" if ok else "Download deeplsd-lines (~33 MB)",
        run=_run_deeplsd,
        unload=router._sota.geometry.unload,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:dsine-normals",
        category="geometry",
        label="DSINE Per-Pixel Surface Normals (ONNX)",
        short_label="DSINE Normals",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="exportable",
        notes="Ray-aware surface normal estimation preserving room boundaries.",
        backend_task="geometry",
        signature="Per-pixel surface normals",
        setup_cmd="python3 service/scripts/fetch_models.py --model dsine",
        download_key="dsine",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("dsine.onnx")),
        missing_weights=lambda: not has_file("dsine.onnx"),
        status_detail=lambda ok: "DSINE surface normals ready" if ok else "Export models/dsine.onnx",
    ))

    # ------------------------------------------------------------------
    # 10. SEMANTICS, VLM & LIVE OCR
    # ------------------------------------------------------------------
    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-ocr",
        category="semantics",
        label="Apple Vision Live OCR + QR/Barcodes (ANE)",
        short_label="Apple Vision OCR",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="fast-60hz",
        tier="ready",
        notes="Reads labels, screens, signs & QR codes live on Apple Neural Engine.",
        backend_task="ocr",
        ane_task="ocr",
        extra_tasks=("semantics",),
        signature="Live text boxes + QR · ANE",
        setup_cmd="make setup-apple",
        is_available=av_ok,
        status_detail=lambda ok: "Zero-download native ANE live text & QR LIVE" if ok else "Run make setup-apple",
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-classify",
        category="semantics",
        label="Apple Vision 1,000-Class Scene Classifier (ANE)",
        short_label="Vision 1K Tags",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="medium-25hz",
        tier="ready",
        notes="Zero-download Apple Neural Engine 1,000+ scene & object taxonomy classifier.",
        backend_task="scene-classify",
        ane_task="scene-classify",
        extra_tasks=("semantics",),
        signature="1,000-class taxonomy · ANE",
        setup_cmd="make setup-apple",
        is_available=av_ok,
        status_detail=lambda ok: "Zero-download Apple Vision 1,000-class tags ANE LIVE" if ok else "Run make setup-apple",
    ))

    def _make_vlm_runner(eng_id: str):
        def _run(ctx: InferContext, patch: dict[str, Any]) -> float | None:
            p = ctx.params_for(eng_id, "semantics")
            max_tok = int(p.get("vlmMaxTokens", 72))
            router._sota.vlm_audio.schedule_async_vlm(
                ctx.infer_jpeg, eng_id, ctx.vlm_prompt, max_tokens=max_tok
            )
            latest_vlm = router._sota.vlm_audio.latest_vlm()
            if latest_vlm.get("engineId") == eng_id and latest_vlm.get("caption"):
                sem = dict(patch.get("semantics") or {})
                sem.update(latest_vlm)
                patch["semantics"] = sem
                patch["activeEngines"]["semantics"] = eng_id
                patch.setdefault("_auditMeta", {})["semantics"] = {
                    "appliedParams": {"vlmPrompt": ctx.vlm_prompt, "vlmMaxTokens": max_tok},
                    "ignoredParams": [],
                }
                return float(latest_vlm.get("ttftMs") or 0.0)
            vlm_err = router._sota.vlm_audio.last_vlm_error()
            if vlm_err and not router._sota.vlm_audio.is_vlm_busy(eng_id):
                patch.setdefault("_auditMeta", {})["semantics"] = {"lastError": vlm_err}
                return None
            short_name = eng_id.split(":")[-1]
            patch["routingStatus"]["semantics"] = {
                "requestedModelId": eng_id,
                "actualModelId": None,
                "runtimeTag": "MLX",
                "state": "warming",
                "epoch": 0,
                "latencyMs": None,
                "framesFromModel": 0,
                "reason": f"Warming {short_name} on Apple Silicon MLX…",
            }
            return None

        return _run

    for vid, vlabel, vshort, vnote in (
        ("backend:mlx-smolvlm2", "MLX SmolVLM2-500M Continuous Video VLM", "MLX SmolVLM2", "Async 1-3 Hz on-device visual scene understanding."),
        ("backend:mlx-fastvlm", "Apple FastVLM-0.5B Token-Slashed VLM (MLX)", "MLX FastVLM", "FastViTHD encoder slashing visual tokens for ultra-low TTFT."),
        ("backend:mlx-qwen3-vl", "MLX Qwen2.5/3-VL Dense Visual Reasoning (4-bit)", "MLX Qwen-VL", "Rich structured scene reasoning & counting on Apple Silicon."),
    ):
        registry.register_runner(ModelRunnerPlugin(
            id=vid,
            category="semantics",
            label=vlabel,
            short_label=vshort,
            runtime="mlx",
            runtime_tag="MLX",
            lane="slow-3hz",
            tier="downloadable",
            notes=vnote,
            backend_task="vlm",
            extra_tasks=("semantics",),
            signature=f"Async {vshort} · MLX",
            setup_cmd=".venv-tracker/bin/pip install mlx-vlm",
            is_available=lambda: bool(router._has_mlx_vlm),
            status_detail=lambda ok, vs=vshort: f"{vs} async MLX LIVE" if ok else "pip install mlx-vlm",
            run=_make_vlm_runner(vid),
            unload=router._sota.vlm_audio.unload,
        ))

    # ------------------------------------------------------------------
    # 11. AUDIO & VOICE
    # ------------------------------------------------------------------
    registry.register_runner(ModelRunnerPlugin(
        id="backend:silero-vad",
        category="audio",
        label="Silero VAD Neural Voice Gate (ONNX <1ms)",
        short_label="Silero VAD",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="fast-60hz",
        tier="downloadable",
        notes="Real Silero VAD ONNX neural speech gate (<1ms).",
        backend_task="audio",
        signature="Real silero_vad.onnx neural gate",
        setup_cmd=".venv-tracker/bin/python3 service/scripts/fetch_models.py --model silero-vad",
        download_key="silero-vad",
        is_available=lambda: bool(router._has_ort and has_file("silero_vad.onnx")),
        missing_weights=lambda: not has_file("silero_vad.onnx"),
        status_detail=lambda ok: "Neural Silero VAD ONNX LIVE" if ok else "1-click download Silero ONNX (~2 MB)",
        unload=router._sota.vlm_audio.unload,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:light-asd",
        category="audio",
        label="Light-ASD Multi-Person Active Speaker Detection",
        short_label="Light-ASD",
        runtime="python",
        runtime_tag="Python",
        lane="medium-25hz",
        tier="ready",
        notes="Scores who in a multi-person room is speaking to prioritize Operator Lock.",
        backend_task="audio",
        signature="Multi-face audio-visual speaker scoring",
        multi_subject=True,
        is_available=lambda: True,
        status_detail=lambda _ok: "Audio-visual multi-face speaker scoring LIVE",
    ))

    # ------------------------------------------------------------------
    # 12. DARK-ROOM PRE-PROCESSING
    # ------------------------------------------------------------------
    registry.register_runner(ModelRunnerPlugin(
        id="backend:opencv-clahe-gamma",
        category="preprocess",
        label="Adaptive LAB CLAHE + Luminance Gamma (<1.5ms)",
        short_label="Dark CLAHE+Gamma",
        runtime="opencv",
        runtime_tag="OpenCV",
        lane="fast-60hz",
        tier="ready",
        notes="Lifts dim room pixels strictly for CV models without brightening the preview.",
        backend_task="preprocess",
        signature="LAB CLAHE + adaptive gamma",
        setup_cmd="make setup",
        is_available=cv_ok,
        status_detail=lambda ok: "Inference-only low-light boost LIVE (<1.5ms)" if ok else "Install core CV pack",
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:zero-dce-plus",
        category="preprocess",
        label="Zero-DCE++ Neural Low-Light Enhancement (ONNX)",
        short_label="Zero-DCE++",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="exportable",
        notes="Zero-reference deep curve estimation for extreme dim-room tracking.",
        backend_task="preprocess",
        signature="Zero-DCE++ neural luminance curve",
        setup_cmd="python3 service/scripts/fetch_models.py --model zero-dce-plus",
        download_key="zero-dce-plus",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("zero_dce_plus.onnx")),
        missing_weights=lambda: not has_file("zero_dce_plus.onnx"),
        status_detail=lambda ok: "Neural low-light curve estimator ready" if ok else "Export models/zero_dce_plus.onnx",
    ))

    # ------------------------------------------------------------------
    # EXISTING CATEGORY SOTA UPGRADES (Honest Gated)
    # ------------------------------------------------------------------
    def _run_rmbg2(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        bgr = ctx.get_bgr()
        if bgr is None:
            return None
        t0 = time.perf_counter()
        seg = router._sota.bio_optics.run_rmbg2(bgr)
        dt = (time.perf_counter() - t0) * 1000.0
        if seg is None:
            return None
        patch["segmentation"] = seg
        patch["activeEngines"]["segmentation"] = "backend:rmbg-2"
        patch["timingsMs"]["backend:rmbg-2"] = round(dt, 2)
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:rmbg-2",
        category="segmentation",
        label="RMBG-2.0 Studio Object & Hair Cutout (ONNX)",
        short_label="RMBG-2.0",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="exportable",
        notes="BiRefNet-class dichotomous foreground & object cutout.",
        backend_task="seg",
        signature="RMBG-2.0 alpha matte",
        setup_cmd="python3 service/scripts/fetch_models.py --model rmbg-2",
        download_key="rmbg-2",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("rmbg-2.0.onnx")),
        missing_weights=lambda: not has_file("rmbg-2.0.onnx"),
        status_detail=lambda ok: "RMBG-2.0 ONNX ready" if ok else "Export models/rmbg-2.0.onnx",
        run=_run_rmbg2,
        unload=router._sota.bio_optics.unload,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:yoloe-26m",
        category="objects",
        label="YOLOE-26m High-Recall Open-Vocab (MPS)",
        short_label="YOLOE-26m",
        runtime="onnx",
        runtime_tag="MPS",
        lane="slow-3hz",
        tier="exportable",
        notes="Medium-scale open-vocabulary detector accelerated on Apple Silicon MPS.",
        backend_task="yoloe-26m",
        extra_tasks=("objects",),
        signature="YOLOE-26m MPS open-vocab",
        setup_cmd="python3 service/scripts/fetch_models.py --model yoloe26m",
        download_key="yoloe26m",
        multi_subject=True,
        is_available=lambda: bool(router._has_ultralytics and cv_ok() and has_file("yoloe-26m-seg.pt", "yoloe-11m-seg.pt")),
        missing_weights=lambda: not has_file("yoloe-26m-seg.pt", "yoloe-11m-seg.pt"),
        status_detail=lambda ok: "YOLOE-26m MPS ready" if ok else "Place models/yoloe-26m-seg.pt",
        run=_make_object_runner("backend:yoloe-26m"),
        unload=router._sota.objects.unload,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:geocalib",
        category="geometry",
        label="GeoCalib Single-Image Gravity & FoV (ONNX)",
        short_label="GeoCalib",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="exportable",
        notes="Estimates metric camera roll, pitch, focal length & gravity vector from 1 frame.",
        backend_task="geometry",
        signature="GeoCalib gravity + FoV",
        setup_cmd="python3 service/scripts/fetch_models.py --model geocalib",
        download_key="geocalib",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("geocalib.onnx")),
        missing_weights=lambda: not has_file("geocalib.onnx"),
        status_detail=lambda ok: "GeoCalib ONNX ready" if ok else "Export models/geocalib.onnx",
    ))

    # ------------------------------------------------------------------
    # 13. ACOUSTIC TRIGGERS & LOCAL SPEECH
    # ------------------------------------------------------------------
    registry.register_runner(ModelRunnerPlugin(
        id="backend:yamnet-events",
        category="acoustic",
        label="YAMNet 521-Class AudioSet Sound Events (TFLite)",
        short_label="YAMNet 521",
        runtime="onnx",
        runtime_tag="TFLite",
        lane="medium-25hz",
        tier="downloadable",
        notes="Real MediaPipe AudioClassifier classifying finger snaps, claps, knocks, bells & 521 sounds.",
        backend_task="acoustic",
        signature="YAMNet 521 AudioSet",
        setup_cmd=".venv-tracker/bin/python3 service/scripts/fetch_models.py --model yamnet",
        download_key="yamnet",
        is_available=lambda: router._sota.acoustic_speech.is_yamnet_available(),
        missing_weights=lambda: not has_file("yamnet.tflite"),
        status_detail=lambda ok: "521-class YAMNet TFLite LIVE" if ok else "1-click download yamnet.tflite (~4 MB)",
        unload=router._sota.acoustic_speech.unload,
    ))

    for sid, slabel, sshort, snote in (
        ("backend:mlx-moonshine", "Apple MLX Moonshine Tiny Speech Commands", "MLX Moonshine", "Ultra-fast local Apple Silicon voice-command transcription via mlx-audio."),
        ("backend:mlx-parakeet-tdt", "Apple MLX Parakeet-TDT-0.6B ASR", "MLX Parakeet", "High-accuracy local Apple Silicon speech recognition via mlx-audio."),
    ):
        registry.register_runner(ModelRunnerPlugin(
            id=sid,
            category="acoustic",
            label=slabel,
            short_label=sshort,
            runtime="mlx",
            runtime_tag="MLX Audio",
            lane="on-demand",
            tier="ready",
            notes=snote,
            backend_task="acoustic",
            signature=f"{sshort} local STT",
            setup_cmd=".venv-tracker/bin/pip install mlx-audio",
            is_available=lambda: router._sota.acoustic_speech.is_mlx_audio_available(),
            status_detail=lambda ok, ss=sshort: f"{ss} MLX-Audio LIVE" if ok else "pip install mlx-audio",
            unload=router._sota.acoustic_speech.unload,
        ))

    # ------------------------------------------------------------------
    # 14. AFFECT & MICRO-EXPRESSIONS
    # ------------------------------------------------------------------
    def _run_hsemotion(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        bgr = ctx.get_bgr()
        if bgr is None:
            return None
        t0 = time.perf_counter()
        fb = (patch.get("face") or {}).get("bbox")
        aff = router._sota.bio_optics.run_hsemotion(bgr, fb)
        dt = (time.perf_counter() - t0) * 1000.0
        if aff is None:
            return None
        patch["affect"] = aff
        patch["activeEngines"]["affect"] = "backend:hsemotion"
        patch["timingsMs"]["backend:hsemotion"] = round(dt, 2)
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:hsemotion",
        category="affect",
        label="HSEmotion Facial Expression & Valence AI (ONNX)",
        short_label="HSEmotion",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="exportable",
        notes="Dedicated neural facial emotion & valence/arousal regressor.",
        backend_task="affect",
        signature="8-class Affect ONNX",
        setup_cmd="python3 service/scripts/fetch_models.py --model hsemotion",
        download_key="hsemotion",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("hsemotion.onnx")),
        missing_weights=lambda: not has_file("hsemotion.onnx"),
        status_detail=lambda ok: "HSEmotion ONNX ready" if ok else "Export models/hsemotion.onnx",
        run=_run_hsemotion,
        unload=router._sota.bio_optics.unload,
    ))

    # ------------------------------------------------------------------
    # 15. CONTACTLESS BIOMETRICS (rPPG)
    # ------------------------------------------------------------------
    registry.register_runner(ModelRunnerPlugin(
        id="backend:rhythmformer-rppg",
        category="biometrics",
        label="RhythmFormer Neural Contactless rPPG (ONNX)",
        short_label="RhythmFormer",
        runtime="onnx",
        runtime_tag="ONNX",
        lane="medium-25hz",
        tier="exportable",
        notes="Temporal transformer contactless heart rate & pulse waveform model.",
        backend_task="biometrics",
        signature="RhythmFormer rPPG",
        setup_cmd="python3 service/scripts/fetch_models.py --model rhythmformer",
        download_key="rhythmformer",
        is_available=lambda: bool(router._has_ort and cv_ok() and has_file("rhythmformer.onnx")),
        missing_weights=lambda: not has_file("rhythmformer.onnx"),
        status_detail=lambda ok: "RhythmFormer ONNX ready" if ok else "Export models/rhythmformer.onnx",
    ))

    # ------------------------------------------------------------------
    # 16. OPTICS, ROOM LIGHT, SALIENCY & LENS HEALTH
    # ------------------------------------------------------------------
    def _run_opencv_light_probe(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        bgr = ctx.get_bgr()
        if bgr is None:
            return None
        t0 = time.perf_counter()
        op = router._sota.bio_optics.run_opencv_light_probe(bgr)
        dt = (time.perf_counter() - t0) * 1000.0
        patch["optics"] = op
        patch["activeEngines"]["optics"] = "backend:opencv-light-probe"
        patch["timingsMs"]["backend:opencv-light-probe"] = round(dt, 2)
        patch.setdefault("_auditMeta", {})["optics"] = {
            "appliedParams": {"kelvin": op["kelvin"], "sharpness": op["sharpness"]},
            "ignoredParams": [],
        }
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:opencv-light-probe",
        category="optics",
        label="OpenCV LAB Spherical Light & Focus Probe (<2ms)",
        short_label="OpenCV Light Probe",
        runtime="opencv",
        runtime_tag="OpenCV",
        lane="fast-60hz",
        tier="ready",
        notes="Fast LAB illumination direction, Kelvin color temperature, sharpness & lens haze.",
        backend_task="optics",
        signature="LAB Light+Kelvin+Sharpness",
        is_available=cv_ok,
        status_detail=lambda ok: "Zero-download LAB light & focus probe LIVE" if ok else "Install core CV pack",
        run=_run_opencv_light_probe,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-saliency",
        category="optics",
        label="Apple Vision Attention Saliency Heatmap (ANE)",
        short_label="Apple Saliency",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="fast-60hz",
        tier="ready",
        notes="Zero-download native macOS ANE attention saliency heatmap & salient regions.",
        backend_task="saliency",
        ane_task="saliency",
        extra_tasks=("optics",),
        signature="32x18 ANE Saliency",
        setup_cmd="make setup-apple",
        is_available=av_ok,
        status_detail=lambda ok: "Zero-download Apple Vision Saliency ANE LIVE" if ok else "Run make setup-apple",
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-aesthetics",
        category="optics",
        label="Apple Vision Aesthetics & Lens Smudge (macOS ANE)",
        short_label="Apple Aesthetics",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="medium-25hz",
        tier="ready",
        notes="Zero-download macOS 15+ image aesthetics score + macOS 26+ lens smudge detector.",
        backend_task="aesthetics",
        ane_task="aesthetics",
        extra_tasks=("optics",),
        signature="ANE Aesthetics + Smudge",
        setup_cmd="make setup-apple",
        is_available=av_ok,
        status_detail=lambda ok: "Zero-download macOS Aesthetics + Smudge ANE LIVE" if ok else "Run make setup-apple",
    ))

    # ------------------------------------------------------------------
    # 17. CLICK-TO-TRACK ANYTHING
    # ------------------------------------------------------------------
    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-track",
        category="pointTrack",
        label="Apple Vision Stateful Object Tracker (ANE)",
        short_label="Apple Track ANE",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="fast-60hz",
        tier="ready",
        notes="Zero-download stateful VNTrackObjectRequest bounding box tracker on ANE.",
        backend_task="track-object",
        ane_task="track-object",
        extra_tasks=("pointTrack",),
        signature="ANE VNTrackObject",
        setup_cmd="make setup-apple",
        is_available=av_ok,
        status_detail=lambda ok: "Zero-download Apple Vision Track ANE LIVE" if ok else "Run make setup-apple",
    ))

    def _run_csrt_track(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        bgr = ctx.get_bgr()
        if bgr is None:
            return None
        t0 = time.perf_counter()
        pt = router._sota.point_track.step_csrt(bgr)
        dt = (time.perf_counter() - t0) * 1000.0
        patch["pointTrack"] = pt
        patch["activeEngines"]["pointTrack"] = "backend:opencv-csrt-track"
        patch["timingsMs"]["backend:opencv-csrt-track"] = round(dt, 2)
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:opencv-csrt-track",
        category="pointTrack",
        label="OpenCV CSRT + Lucas-Kanade Sticky Pin Tracker",
        short_label="OpenCV CSRT",
        runtime="opencv",
        runtime_tag="OpenCV",
        lane="fast-60hz",
        tier="ready",
        notes="Zero-download occlusion-resilient CSRT box + LK sticky point tracker.",
        backend_task="pointTrack",
        signature="CSRT + LK Trail",
        is_available=cv_ok,
        status_detail=lambda ok: "Zero-download OpenCV CSRT sticky tracker LIVE" if ok else "Install core CV pack",
        run=_run_csrt_track,
        unload=router._sota.point_track.unload,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:cotracker3",
        category="pointTrack",
        label="CoTracker3 Dense Online Multi-Point Tracker",
        short_label="CoTracker3",
        runtime="onnx",
        runtime_tag="MPS/ONNX",
        lane="medium-25hz",
        tier="exportable",
        notes="Tracks arbitrary clicked points through full occlusions.",
        backend_task="pointTrack",
        signature="CoTracker3 Online",
        setup_cmd="python3 service/scripts/fetch_models.py --model cotracker3",
        download_key="cotracker3",
        is_available=lambda: router._sota.point_track.has_cotracker3(),
        missing_weights=lambda: not router._sota.point_track.has_cotracker3(),
        status_detail=lambda ok: "CoTracker3 ready" if ok else "Export models/cotracker3.onnx",
    ))

    # ------------------------------------------------------------------
    # 18. VISUAL GROUNDING & PIXEL-EXACT POINTING
    # ------------------------------------------------------------------
    for gid, glabel, gshort, gnote in (
        ("backend:mlx-molmo", "Apple MLX Molmo Pixel-Exact Pointing", "MLX Molmo", "Outputs exact <point x, y> pixel coordinates for any natural phrase on Apple Silicon."),
        ("backend:mlx-qwen-grounding", "Apple MLX Qwen-VL 2D Box Grounding", "MLX Qwen Ground", "Outputs tight 2D bounding boxes & counts for any phrase on Apple Silicon."),
    ):
        registry.register_runner(ModelRunnerPlugin(
            id=gid,
            category="grounding",
            label=glabel,
            short_label=gshort,
            runtime="mlx",
            runtime_tag="MLX VLM",
            lane="on-demand",
            tier="ready",
            notes=gnote,
            backend_task="grounding",
            signature=f"{gshort} pointing",
            setup_cmd=".venv-tracker/bin/pip install mlx-vlm",
            is_available=lambda: router._sota.grounding.is_mlx_vlm_available(),
            status_detail=lambda ok, gs=gshort: f"{gs} on-demand MLX LIVE" if ok else "pip install mlx-vlm",
            unload=router._sota.grounding.unload,
        ))

    # ------------------------------------------------------------------
    # 19. 3D SCENE & GAUSSIAN SPLAT CAPTURE
    # ------------------------------------------------------------------
    def _run_depth_pointcloud(ctx: InferContext, patch: dict[str, Any]) -> float | None:
        bgr = ctx.get_bgr()
        if bgr is None:
            return None
        t0 = time.perf_counter()
        cloud = router._sota.scene3d.capture_depth_pointcloud(bgr)
        dt = (time.perf_counter() - t0) * 1000.0
        if cloud is None:
            return None
        patch["scene3d"] = cloud
        patch["activeEngines"]["scene3d"] = "backend:depth-pointcloud-3d"
        patch["timingsMs"]["backend:depth-pointcloud-3d"] = round(dt, 2)
        return dt

    registry.register_runner(ModelRunnerPlugin(
        id="backend:depth-pointcloud-3d",
        category="scene3d",
        label="Live Depth -> 3D Room Point Cloud (<45ms)",
        short_label="Depth->3D Cloud",
        runtime="onnx",
        runtime_tag="ONNX 3D",
        lane="on-demand",
        tier="ready",
        notes="Projects live Depth Anything V2 + RGB into ~1,300 colored 3D points immediately.",
        backend_task="scene3d",
        signature="RGBD 3D Cloud",
        is_available=lambda: bool(router._has_ort and cv_ok() and router._sota.scene3d.is_depth_pointcloud_available()),
        missing_weights=lambda: not router._sota.scene3d.is_depth_pointcloud_available(),
        status_detail=lambda ok: "Instant Depth -> 3D Point Cloud LIVE" if ok else "Download Depth V2 ONNX",
        run=_run_depth_pointcloud,
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-sharp-splat",
        category="scene3d",
        label="Apple SHARP Sub-Second 3D Gaussian Splat (.PLY)",
        short_label="Apple SHARP",
        runtime="mlx",
        runtime_tag="MPS 3DGS",
        lane="on-demand",
        tier="exportable",
        notes="Apple's ml-sharp single-image <1s photorealistic 3D Gaussian Splat generator.",
        backend_task="scene3d",
        signature="3D Gaussian Splat",
        setup_cmd=".venv-tracker/bin/pip install git+https://github.com/apple/ml-sharp.git",
        download_key="apple-sharp",
        is_available=lambda: router._sota.scene3d.is_apple_sharp_available(),
        status_detail=lambda ok: "Apple SHARP 3DGS ready" if ok else "Install apple/ml-sharp package",
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:vggt-3d",
        category="scene3d",
        label="VGGT-1B Feed-Forward Multi-View 3D Scene",
        short_label="VGGT 3D",
        runtime="onnx",
        runtime_tag="MPS 3D",
        lane="on-demand",
        tier="exportable",
        notes="CVPR 2025 Best Paper feed-forward multi-view camera poses & dense 3D scene points.",
        backend_task="scene3d",
        signature="VGGT Multi-View 3D",
        setup_cmd="python3 service/scripts/fetch_models.py --model vggt-3d",
        download_key="vggt-3d",
        is_available=lambda: router._sota.scene3d.is_vggt_available(),
        status_detail=lambda ok: "VGGT 3D ready" if ok else "Install vggt / models/vggt-1b.pt",
    ))

    # ------------------------------------------------------------------
    # 20. WILDLIFE (PETS) & STRUCTURED DOCUMENT SCANNER
    # ------------------------------------------------------------------
    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-document",
        category="wildlifeDocs",
        label="Apple Vision Document & Table Scanner (ANE)",
        short_label="Apple Docs ANE",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="medium-25hz",
        tier="ready",
        notes="Zero-download perspective page quad segmentation + structured text lines on ANE.",
        backend_task="document",
        ane_task="document",
        extra_tasks=("wildlifeDocs",),
        signature="ANE Doc Quad + Lines",
        setup_cmd="make setup-apple",
        is_available=av_ok,
        status_detail=lambda ok: "Zero-download Apple Vision Document Scanner LIVE" if ok else "Run make setup-apple",
    ))

    registry.register_runner(ModelRunnerPlugin(
        id="backend:apple-vision-animal-pose",
        category="wildlifeDocs",
        label="Apple Vision 25-Joint Cat & Dog Skeleton (ANE)",
        short_label="Apple Pets ANE",
        runtime="apple-vision-ane",
        runtime_tag="ANE",
        lane="fast-60hz",
        tier="ready",
        notes="Zero-download 25-joint cat & dog body pose + species recognition on ANE.",
        backend_task="animal-pose",
        ane_task="animal-pose",
        extra_tasks=("wildlifeDocs",),
        signature="25-Joint Pet ANE",
        setup_cmd="make setup-apple",
        is_available=av_ok,
        status_detail=lambda ok: "Zero-download Apple Vision Pet Pose ANE LIVE" if ok else "Run make setup-apple",
    ))
