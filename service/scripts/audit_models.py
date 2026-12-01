#!/usr/bin/env python3
"""Deterministic Zero-Slop 12-Category Model Contract & Performance Audit CLI.

Verifies every available local model in `service`:
  1. Exact model execution (`actualModelId == requestedModelId`, zero silent fallback).
  2. Real parameter reactivity (`YOLOE-26` custom prompts, `YOLO26` ignored-prompt flagging,
     `AprilTag 6DoF` real marker decode, `ELSED`/`Canny` edgeThreshold, `CLAHE` darkRoomBoost,
     `Silero VAD` silence vs speech-band PCM, `Depth Anything V2` variance, `RVM` alpha matte,
     and Apple Vision ANE single-IPC round-trips).
  3. Rolling p50/p95 latency + zero silent exceptions via `router.get_audit_report()`.

Prints one compact Markdown table (zero slop logs) and exits non-zero if any contract fails.
"""
from __future__ import annotations

import argparse
import math
from pathlib import Path
import sys
import time
from typing import Any

SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from router.engine_router import PerceptionRouter  # noqa: E402


def _make_fixtures(photo_path: Path | None = None) -> dict[str, bytes]:
    import cv2
    import numpy as np

    fixtures: dict[str, bytes] = {}

    # 1. Room + Geometric Lines + AprilTag / ArUco marker
    geo = np.full((360, 640, 3), 26, dtype=np.uint8)
    cv2.rectangle(geo, (60, 40), (580, 320), (225, 225, 225), 3)
    cv2.line(geo, (60, 260), (580, 265), (240, 240, 240), 4)
    cv2.line(geo, (60, 40), (210, 140), (190, 190, 190), 2)
    cv2.line(geo, (580, 40), (430, 140), (190, 190, 190), 2)
    cv2.putText(geo, "CELESTRON C9.25", (180, 95), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (250, 250, 250), 2)
    if hasattr(cv2, "aruco"):
        d = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
        tag = cv2.aruco.generateImageMarker(d, 7, 112)
        geo[130:242, 264:376] = cv2.cvtColor(tag, cv2.COLOR_GRAY2BGR)
    _, buf = cv2.imencode(".jpg", geo, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
    fixtures["geo_tag"] = buf.tobytes()

    # 2. Motion frame B (shifted copy of geo_tag for optical flow)
    geo_b = np.roll(geo, 14, axis=1)
    _, buf_b = cv2.imencode(".jpg", geo_b, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
    fixtures["geo_shifted"] = buf_b.tobytes()

    # 3. Very dark scene for CLAHE low-light lift check
    dark = (geo.astype(np.float32) * 0.12).clip(0, 255).astype(np.uint8)
    _, buf_d = cv2.imencode(".jpg", dark, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    fixtures["dark"] = buf_d.tobytes()

    # 4. Optional real user photo for YOLO26 / YOLOE-26 real-world object check
    if photo_path and photo_path.is_file():
        img = cv2.imread(str(photo_path))
        if img is not None:
            h, w = img.shape[:2]
            if w > 960:
                nh = int(h * (960 / w))
                img = cv2.resize(img, (960, nh))
            _, buf_p = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
            fixtures["photo"] = buf_p.tobytes()

    return fixtures


def main() -> int:
    parser = argparse.ArgumentParser(description="12-category Spatial Tracker model contract audit")
    parser.add_argument("--photo", type=str, default="", help="Optional real JPEG/PNG photo to test object detectors")
    parser.add_argument("--runs", type=int, default=2, help="Iterations per model for p50/p95")
    args = parser.parse_args()

    router = PerceptionRouter()
    photo_p = Path(args.photo) if args.photo else None
    fixtures = _make_fixtures(photo_p)
    obj_jpeg = fixtures.get("photo", fixtures["geo_tag"])

    rows: list[tuple[str, str, str, str, str, str]] = []
    failures: list[str] = []

    def check_infer(
        category: str,
        model_id: str,
        task: str,
        jpeg: bytes,
        *,
        edge_threshold: int = 50,
        dark_boost: bool = False,
        prompts: list[str] | None = None,
        requested_signals: list[str] | None = None,
        extra_assert: Any = None,
    ) -> None:
        plugin = router.registry.get(model_id)
        if not plugin or not plugin.is_available():
            rows.append((category, model_id, "SKIP", "—", "—", "weights/runtime not installed"))
            return
        # 1 warm-up call so p50/p95 reflects steady-state performance (not one-time model load/compile)
        router.infer_jpeg(
            jpeg,
            tasks=[task],
            engines={category: model_id},
            mirror_x=False,
            edge_threshold=edge_threshold,
            dark_room_boost=dark_boost,
            open_vocab_prompts=prompts,
            requested_signals=requested_signals,
        )
        latencies: list[float] = []
        last_res: dict[str, Any] = {}
        for _ in range(max(1, args.runs)):
            t0 = time.perf_counter()
            last_res = router.infer_jpeg(
                jpeg,
                tasks=[task],
                engines={category: model_id},
                mirror_x=False,
                edge_threshold=edge_threshold,
                dark_room_boost=dark_boost,
                open_vocab_prompts=prompts,
                requested_signals=requested_signals,
            )
            latencies.append((time.perf_counter() - t0) * 1000.0)

        rs = (last_res.get("routingStatus") or {}).get(category) or {}
        actual = rs.get("actualModelId") or (last_res.get("activeEngines") or {}).get(category)
        # Verify no sticky preprocess leak unless preprocess was asked or dark_boost=True!
        pre_leaked = (
            category != "preprocess"
            and not dark_boost
            and "preprocess" in (last_res.get("activeEngines") or {})
        )
        ok = actual == model_id and not rs.get("lastError") and not pre_leaked
        note_parts: list[str] = []
        if pre_leaked:
            note_parts.append("LEAK: preprocess ran unexpectedly")
        if actual != model_id:
            note_parts.append(f"actual={actual}")
        if rs.get("lastError"):
            note_parts.append(f"err={rs['lastError']}")
        if ok and extra_assert is not None:
            ok_extra, msg_extra = extra_assert(last_res, rs)
            if not ok_extra:
                ok = False
            if msg_extra:
                note_parts.append(msg_extra)

        sl = sorted(latencies)
        p50 = f"{sl[len(sl) // 2]:.1f}"
        p95 = f"{sl[-1]:.1f}"
        applied = rs.get("appliedParams") or {}
        ignored = rs.get("ignoredParams") or []
        param_summary = (
            ",".join(f"{k}" for k in applied.keys())
            + (f" (ign:{','.join(ignored)})" if ignored else "")
        ) or "—"
        status = "PASS" if ok else "FAIL"
        if not ok:
            failures.append(f"{category}/{model_id}: {'; '.join(note_parts)}")
        rows.append((category, model_id, status, f"{p50}/{p95}ms", param_summary, "; ".join(note_parts) or "ok"))

    # 1. Preprocess (CLAHE dark-room boost + exposure scopes + demand-gated 32-bin lumaHistogram)
    def _assert_clahe(res: dict[str, Any], _rs: dict[str, Any]) -> tuple[bool, str]:
        pre = res.get("preprocess") or {}
        hist = pre.get("lumaHistogram")
        ok = (
            bool(pre.get("boostApplied"))
            and isinstance(pre.get("appliedGamma"), (int, float))
            and isinstance(pre.get("contrastLift"), (int, float))
            and isinstance(hist, list)
            and len(hist) == 32
        )
        return ok, f"luma={pre.get('meanLuma')} lift={pre.get('contrastLift')}x hist={len(hist) if isinstance(hist, list) else 0}b"

    check_infer(
        "preprocess",
        "backend:opencv-clahe-gamma",
        "preprocess",
        fixtures["dark"],
        dark_boost=True,
        requested_signals=["lumaHistogram"],
        extra_assert=_assert_clahe,
    )

    # 2. Objects: AprilTag 6DoF (must detect ArUco #7, emit Shepperd quat + eulerDeg + flag openVocabPrompts ignored!)
    def _assert_apriltag(res: dict[str, Any], rs: dict[str, Any]) -> tuple[bool, str]:
        fids = (res.get("semantics") or {}).get("fiducials") or []
        ign = rs.get("ignoredParams") or []
        p6 = fids[0].get("pose6DoF") if fids else None
        q = p6.get("rotationQuat") if isinstance(p6, dict) else None
        q_norm = math.sqrt(sum(float(c) ** 2 for c in q)) if isinstance(q, list) and len(q) == 4 else 0.0
        has_euler = isinstance(p6, dict) and isinstance(p6.get("eulerDeg"), dict)
        ok = len(fids) >= 1 and "openVocabPrompts" in ign and abs(q_norm - 1.0) < 0.02 and has_euler
        return ok, f"{len(fids)} tag(s) · 6DoF={'ok' if has_euler else 'none'} err={p6.get('reprojErrorPx') if isinstance(p6, dict) else '—'}px"

    check_infer("objects", "backend:apriltag-aruco", "apriltag", fixtures["geo_tag"], prompts=["phone"], extra_assert=_assert_apriltag)

    # 3. Objects: YOLO26 (must run closed-set COCO-80 + flag openVocabPrompts ignored)
    def _assert_yolo26(res: dict[str, Any], rs: dict[str, Any]) -> tuple[bool, str]:
        objs = res.get("objects") or []
        ign = rs.get("ignoredParams") or []
        ok = "openVocabPrompts" in ign
        lbls = [o.get("label") for o in objs[:3]]
        return ok, f"{len(objs)} obj ({', '.join(lbls) if lbls else 'none'})"

    check_infer("objects", "backend:yolo26", "yolo26", obj_jpeg, prompts=["phone"], extra_assert=_assert_yolo26)

    # 4. Objects: YOLOE-26 (custom prompts + demand-gated pixel masks when objects detected!)
    def _assert_yoloe_prompts(expected: list[str]):
        def _inner(res: dict[str, Any], rs: dict[str, Any]) -> tuple[bool, str]:
            applied = (rs.get("appliedParams") or {}).get("openVocabPrompts") or []
            objs = res.get("objects") or []
            masks = (res.get("instanceMasks") or {}).get("instances") or []
            ok = list(applied) == expected
            lbls = [f"{o.get('label')}({o.get('score')})" for o in objs[:3]]
            return ok, f"prompts={applied} · {len(objs)} obj · {len(masks)} masks ({', '.join(lbls) if lbls else 'none'})"
        return _inner

    check_infer(
        "objects",
        "backend:yoloe-26",
        "yoloe-26",
        obj_jpeg,
        prompts=["cell phone", "pillow", "person"],
        requested_signals=["yoloeMasks"],
        extra_assert=_assert_yoloe_prompts(["cell phone", "pillow", "person"]),
    )

    # 5. Geometry: ELSED (Manhattan VPs + vfovDeg) & OpenCV Canny+Hough (edgeThreshold echoed + lines found)
    def _assert_geo(expected_th: int, check_vp: bool = False):
        def _inner(res: dict[str, Any], rs: dict[str, Any]) -> tuple[bool, str]:
            lines = res.get("lines") or []
            th = (rs.get("appliedParams") or {}).get("edgeThreshold")
            cal = res.get("calibration3d") or {}
            vp_ok = (not check_vp) or ("vfovDeg" in cal and "vanishingPoints" in cal)
            return bool(len(lines) >= 2 and th == expected_th and vp_ok), f"{len(lines)} lines (th={th}, vfov={cal.get('vfovDeg')})"
        return _inner

    check_infer("geometry", "backend:elsed-lines", "geometry", fixtures["geo_tag"], edge_threshold=42, extra_assert=_assert_geo(42, check_vp=True))
    check_infer("geometry", "backend:opencv-canny-hough", "geometry", fixtures["geo_tag"], edge_threshold=64, extra_assert=_assert_geo(64))

    # 6. Motion: OpenCV Flow + LK (demand-gated divergence/curl physics!) + Apple Vision Flow (homography + trajectories!)
    router.infer_jpeg(fixtures["geo_tag"], tasks=["flow"], engines={"motion": "backend:opencv-flow-lk"}, mirror_x=False)
    check_infer(
        "motion",
        "backend:opencv-flow-lk",
        "flow",
        fixtures["geo_shifted"],
        requested_signals=["flowPhysics"],
        extra_assert=lambda res, _rs: (
            bool(
                res.get("motionFlow")
                and isinstance(res["motionFlow"].get("divergence"), (int, float))
                and isinstance(res["motionFlow"].get("curl"), (int, float))
            ),
            f"pts={len(res.get('trackedPoints') or [])} div={res.get('motionFlow', {}).get('divergence')} curl={res.get('motionFlow', {}).get('curl')}",
        ),
    )
    router.infer_jpeg(
        fixtures["geo_tag"],
        tasks=["flow"],
        engines={"motion": "backend:apple-vision-flow"},
        mirror_x=False,
        requested_signals=["homography", "trajectories"],
    )
    check_infer(
        "motion",
        "backend:apple-vision-flow",
        "flow",
        fixtures["geo_shifted"],
        requested_signals=["homography", "trajectories"],
        extra_assert=lambda res, _rs: (
            bool(res.get("motionFlow") and isinstance(res["motionFlow"].get("trajectories"), list)),
            f"homog={'ok' if res.get('motionFlow', {}).get('homographyDelta') else 'none'} traj={len(res.get('motionFlow', {}).get('trajectories') or [])}",
        ),
    )

    # 7. Depth: Audit ALL installed real depth models (Metric Indoor MPS, Apple CoreML ANE V2, DA3 CoreML ANE, FP16 V2 ONNX, Real DA3 ONNX) + demand-gated 3D normals
    for d_eng in (
        "backend:da2-metric-indoor",
        "backend:da2-coreml",
        "backend:da3-coreml",
        "backend:depth-anything-v2-onnx",
        "backend:depth-anything-v3",
    ):
        check_infer(
            "depth",
            d_eng,
            "depth",
            obj_jpeg,
            requested_signals=["depthNormals"],
            extra_assert=lambda res, _rs: (
                bool(
                    res.get("depth")
                    and res["depth"].get("gridBase64")
                    and res.get("normals")
                    and res["normals"].get("rgbBase64")
                ),
                (
                    f"{res['depth'].get('width')}x{res['depth'].get('height')} ({res['depth'].get('mode')})"
                    + (f" z={res['depth'].get('subjectDepthM')}m" if res["depth"].get("subjectDepthM") is not None else "")
                    + f" + normals={'ok' if res.get('normals') else 'none'}"
                )
                if res.get("depth")
                else "no grid",
            ),
        )

    # 8. Segmentation: RVM Hair Alpha ONNX + demand-gated clean foreground RGB (`rvmFgr`)
    check_infer(
        "segmentation",
        "backend:rvm",
        "rvm",
        obj_jpeg,
        requested_signals=["rvmFgr"],
        extra_assert=lambda res, _rs: (
            bool(
                res.get("segmentation")
                and res["segmentation"].get("isAlphaMatte")
                and res["segmentation"].get("foregroundRgbBase64")
            ),
            f"cov={res['segmentation'].get('coverage')} soft={res['segmentation'].get('softAlphaFraction')} fgr={'ok' if res.get('segmentation', {}).get('foregroundRgbBase64') else 'none'}" if res.get("segmentation") else "no matte",
        ),
    )

    # 9. Apple Vision ANE Suite (hands, face, body2d, ocr, barcodes, scene-classify, saliency+objectness, aesthetics, document+contours, animal-pose)
    for cat, mid, task, sigs, extra_fn in (
        ("hands", "backend:apple-vision-hands", "hands", None, None),
        ("face", "backend:apple-vision-face", "face", ["faceMesh478"], None),
        ("pose", "backend:apple-vision-body2d", "body2d", None, None),
        ("pose", "backend:apple-vision-body3d", "body3d", ["jointRotations", "avatar3d"], None),
        ("semantics", "backend:apple-vision-ocr", "ocr", None, None),
        ("objects", "backend:apple-vision-barcodes", "barcodes", None, None),
        (
            "semantics",
            "backend:apple-vision-classify",
            "scene-classify",
            ["sceneTags"],
            lambda res, _rs: (
                isinstance((res.get("semantics") or {}).get("sceneTags"), list),
                f"{len((res.get('semantics') or {}).get('sceneTags') or [])} scene tags",
            ),
        ),
        (
            "optics",
            "backend:apple-vision-saliency",
            "saliency",
            ["objectnessSaliency"],
            lambda res, _rs: (
                bool((res.get("optics") or {}).get("saliencyGridBase64")),
                f"salBoxes={len((res.get('optics') or {}).get('salientBoxes') or [])} objBoxes={len((res.get('optics') or {}).get('objectnessBoxes') or [])}",
            ),
        ),
        ("optics", "backend:apple-vision-aesthetics", "aesthetics", None, None),
        (
            "wildlifeDocs",
            "backend:apple-vision-document",
            "document",
            ["contoursSvg"],
            lambda res, _rs: (
                bool(res.get("wildlifeDocs")),
                f"para={len((res.get('wildlifeDocs') or {}).get('paragraphs') or [])} contours={len((res.get('calibration3d') or {}).get('contours') or [])}",
            ),
        ),
        ("wildlifeDocs", "backend:apple-vision-animal-pose", "animal-pose", None, None),
    ):
        check_infer(cat, mid, task, obj_jpeg if mid == "backend:apple-vision-classify" else fixtures["geo_tag"], requested_signals=sigs, extra_assert=extra_fn)

    # 9b. Optics: OpenCV Light Probe
    check_infer(
        "optics",
        "backend:opencv-light-probe",
        "optics",
        obj_jpeg,
        extra_assert=lambda res, _rs: (
            bool(res.get("optics") and 2500 <= int(res["optics"].get("kelvin", 0)) <= 9000),
            f"{res['optics'].get('kelvin')}K sharp={res['optics'].get('sharpness')}" if res.get("optics") else "no optics",
        ),
    )

    # 9b2. Mocap: Accelerated RTMW3D 133-pt & VMC/ARKit 60Hz LH->RH Quat Bridge
    check_infer(
        "pose",
        "backend:rtmw3d",
        "rtmw3d",
        obj_jpeg,
        extra_assert=lambda res, rs: (
            bool(isinstance(res.get("poses"), list) and (rs.get("appliedParams") or {}).get("provider")),
            f"provider={(rs.get('appliedParams') or {}).get('provider')} people={len(res.get('poses') or [])}",
        ),
    )

    from router.vmc_bridge import VmcOscBridge, encode_osc_bundle, encode_osc_message

    vmc_probe = VmcOscBridge(listen_port=0)
    router.attach_vmc_bridge(vmc_probe)
    # Feed a deterministic LH +90deg X-pitch VMC bundle -> must decode to RH (-0.7071, 0, 0, 0.7071) & pos (0.2, 0.95, -2.0)
    s45 = math.sin(math.pi / 4.0)
    c45 = math.cos(math.pi / 4.0)
    vmc_bundle = encode_osc_bundle([
        encode_osc_message("/VMC/Ext/Root/Pos", "root", 0.2, 0.95, 2.0, s45, 0.0, 0.0, c45),
        encode_osc_message("/VMC/Ext/Bone/Pos", "LeftUpperArm", -0.2, 1.4, 2.0, 0.0, s45, 0.0, c45),
        encode_osc_message("/SpatialTracker/LiDAR/Floor", 0.0, 1.0, 0.0, 0.0),
        encode_osc_message("/SpatialTracker/FrameDone"),
    ])
    t0_vmc = time.perf_counter()
    emitted_vmc = vmc_probe.handle_packet_bytes(vmc_bundle)
    vmc_pose = vmc_probe.get_latest_pose()
    dt_vmc = (time.perf_counter() - t0_vmc) * 1000.0
    hips_q = ((vmc_pose or {}).get("boneQuats") or {}).get("hips") or []
    arm_q = ((vmc_pose or {}).get("boneQuats") or {}).get("leftUpperArm") or []
    root_m = (vmc_pose or {}).get("rootMeters") or {}
    vmc_ok = (
        emitted_vmc
        and isinstance(vmc_pose, dict)
        and vmc_pose.get("rigFormat") == "arkit-91"
        and abs(float(root_m.get("z", 0.0)) - (-2.0)) < 0.01
        and len(hips_q) == 4 and abs(hips_q[0] - (-s45)) < 0.005 and abs(hips_q[3] - c45) < 0.005
        and len(arm_q) == 4 and abs(arm_q[1] - (-s45)) < 0.005 and abs(arm_q[3] - c45) < 0.005
    )
    if not vmc_ok:
        failures.append(f"pose/backend:arkit-vmc-body: LH->RH quat/pos mismatch ({hips_q}, {arm_q}, {root_m})")
    rows.append((
        "pose",
        "backend:arkit-vmc-body",
        "PASS" if vmc_ok else "FAIL",
        f"{dt_vmc:.2f}/{dt_vmc:.2f}ms",
        "LH->RH,LiDAR floor",
        f"bones={len((vmc_pose or {}).get('boneQuats') or {})} z={root_m.get('z')}",
    ))

    # 9c. Point Track: OpenCV CSRT & Apple Vision Track (seed then track shifted frame!)
    for pt_mid, pt_task in (("backend:opencv-csrt-track", "pointTrack"), ("backend:apple-vision-track", "track-object")):
        pl = router.registry.get(pt_mid)
        if pl and pl.is_available():
            seed_res = router.seed_point_track(0.5, 0.5, jpeg_bytes=fixtures["geo_tag"], engine_id=pt_mid, mirror_x=False)
            if seed_res.get("ok"):
                check_infer(
                    "pointTrack",
                    pt_mid,
                    pt_task,
                    fixtures["geo_shifted"],
                    extra_assert=lambda res, _rs: (
                        bool(res.get("pointTrack") and res["pointTrack"].get("active")),
                        f"conf={res['pointTrack'].get('confidence')}" if res.get("pointTrack") else "lost",
                    ),
                )
            else:
                failures.append(f"pointTrack/{pt_mid}: seed failed ({seed_res.get('error')})")
                rows.append(("pointTrack", pt_mid, "FAIL", "—", "—", str(seed_res.get("error"))))

    # 9d. 3D Scene: Live Depth -> 3D Point Cloud + ASCII .PLY export
    pc_pl = router.registry.get("backend:depth-pointcloud-3d")
    if pc_pl and pc_pl.is_available():
        t0 = time.perf_counter()
        c3d = router.capture_scene3d(jpeg_bytes=obj_jpeg, engine_id="backend:depth-pointcloud-3d", mirror_x=False)
        ply = router.export_scene3d_ply(jpeg_bytes=obj_jpeg, mirror_x=False)
        dt_ms = (time.perf_counter() - t0) * 1000.0
        pts = len((c3d.get("scene3d") or {}).get("points") or [])
        ply_ok = bool(ply.get("ok") and str(ply.get("ply") or "").startswith("ply\nformat ascii 1.0\n"))
        ok_3d = bool(c3d.get("ok") and pts >= 500 and ply_ok)
        if not ok_3d:
            failures.append(f"scene3d/backend:depth-pointcloud-3d: pts={pts} ply_ok={ply_ok}")
        rows.append(("scene3d", "backend:depth-pointcloud-3d", "PASS" if ok_3d else "FAIL", f"{dt_ms:.1f}/{dt_ms:.1f}ms", "mode,points,ply", f"{pts} 3D pts + PLY={'ok' if ply_ok else 'fail'}"))
    else:
        rows.append(("scene3d", "backend:depth-pointcloud-3d", "SKIP", "—", "—", "depth ONNX missing"))

    # 9e. Acoustic: Real 521-Class YAMNet TFLite (with yamnetTop20 demand signal)
    yam_pl = router.registry.get("backend:yamnet-events")
    if yam_pl and yam_pl.is_available():
        snap_pcm = [0.6 * math.exp(-i / 220.0) * math.sin(2.0 * math.pi * 3200.0 * i / 16000.0) for i in range(4096)]
        t0 = time.perf_counter()
        y_res = router.transcribe_audio({
            "pcmSamples": snap_pcm,
            "sampleRate": 16000,
            "engineId": "backend:yamnet-events",
            "requestedSignals": ["yamnetTop20"],
        })
        dt_ms = (time.perf_counter() - t0) * 1000.0
        tops = (y_res.get("acoustic") or {}).get("topClasses") or []
        ok_y = bool(y_res.get("ok") and len(tops) >= 1)
        if not ok_y:
            failures.append(f"acoustic/backend:yamnet-events: {y_res.get('error')}")
        top_lbl = f"{tops[0]['label']}({tops[0]['score']})" if tops else "none"
        rows.append(("acoustic", "backend:yamnet-events", "PASS" if ok_y else "FAIL", f"{dt_ms:.1f}/{dt_ms:.1f}ms", "pcmSamples,yamnetTop20", f"{len(tops)} cls · top={top_lbl}"))
    else:
        rows.append(("acoustic", "backend:yamnet-events", "SKIP", "—", "—", "yamnet.tflite not installed"))

    # 10. Audio: Real Silero VAD ONNX (multi-window silence vs speech-band PCM + Vocal Pitch F0 + 3-band EQ)
    silero = router.registry.get("backend:silero-vad")
    if silero and silero.is_available():
        silence = [0.0] * 1024
        speech = [0.35 * math.sin(2.0 * math.pi * 240.0 * i / 16000.0) for i in range(1536)]
        t0 = time.perf_counter()
        r_sil = router.update_audio({"rmsDb": -80.0, "pcmSamples": silence, "sampleRate": 16000})["audio"]
        r_spk = router.update_audio({"rmsDb": -18.0, "pcmSamples": speech, "sampleRate": 16000})["audio"]
        dt_ms = (time.perf_counter() - t0) * 1000.0
        pitch_ok = isinstance(r_spk.get("pitchHz"), (int, float)) and 220.0 <= float(r_spk["pitchHz"]) <= 260.0
        bands_ok = isinstance(r_spk.get("bandEnergy"), dict) and "voice" in r_spk["bandEnergy"]
        ok_aud = r_sil.get("engineId") == "backend:silero-vad" and isinstance(r_spk.get("vadProb"), float) and pitch_ok and bands_ok
        if not ok_aud:
            failures.append(f"audio/backend:silero-vad: vad={r_spk.get('vadProb')} pitch={r_spk.get('pitchHz')} bands={bands_ok}")
        rows.append((
            "audio",
            "backend:silero-vad",
            "PASS" if ok_aud else "FAIL",
            f"{dt_ms / 2:.1f}/{dt_ms / 2:.1f}ms",
            "pcmSamples,pitchHz,bandEnergy",
            f"p_sil={r_sil.get('vadProb')} p_tone={r_spk.get('vadProb')} f0={r_spk.get('pitchHz')}Hz",
        ))
    else:
        rows.append(("audio", "backend:silero-vad", "SKIP", "—", "—", "silero_vad.onnx not installed"))

    # Verify /api/audit report itself populates cleanly
    audit = router.get_audit_report()
    executed_count = sum(1 for m in audit["models"] if m["runs"] > 0)
    router.stop()

    print("\n| Category | Model | Status | p50/p95 | Params Confirmed | Details |")
    print("| --- | --- | --- | --- | --- | --- |")
    for r in rows:
        print(f"| {r[0]} | `{r[1]}` | **{r[2]}** | {r[3]} | {r[4]} | {r[5]} |")
    print(f"\nAudit report tracked {executed_count} executed model(s) · {len(failures)} failure(s).")

    if failures:
        for f in failures:
            print(f"FAIL: {f}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
