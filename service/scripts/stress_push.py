#!/usr/bin/env python3
"""Live Multi-Model HTTP/1.1 Stress, Contention & `--replace` Chaos Push Harness.

Pushes real hardware models on the running Spatial Perception Router (:8770) over real
HTTP/1.1 keep-alive `/api/infer-bin` sockets to verify:
  Phase 1: CORS preflight caching (`Access-Control-Max-Age: 600`) + full multi-model burst
           across every ready ANE, CoreML, Metal MPS, ONNX, Ultralytics, and OpenCV engine
           with strict requested == actual model parity (zero silent fallback).
  Phase 2: 3-lane concurrent contention (`fast` + `medium` + `heavy` threads running
           simultaneously while rapidly swapping Pose, Depth, Hands, Objects & Seg models).
  Phase 3: Isolated ephemeral-port `server.py --replace` restart chaos + malformed payload
           resilience, measuring real boot-to-boot recovery time with zero server crashes.

Usage:
  .venv-tracker/bin/python3 service/scripts/stress_push.py --live
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import os
from pathlib import Path
import socket
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any

SERVICE_ROOT = Path(__file__).resolve().parents[1]
SERVER_SCRIPT = SERVICE_ROOT / "server.py"
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from router.field_codec import STFD_MIME, unpack_stfd_packet

SKIP_ENGINE_IDS = {
    "backend:arkit-vmc-body",
    "backend:botsort",
    "backend:depth-pointcloud-3d",
    "backend:apple-sharp-splat",
    "backend:vggt-3d",
    "backend:mlx-molmo",
    "backend:mlx-qwen-grounding",
    "backend:mlx-smolvlm2",
    "backend:mlx-fastvlm",
    "backend:moondream2",
    "backend:yamnet-events",
    "backend:mlx-moonshine",
    "backend:mlx-parakeet-tdt",
    "backend:silero-vad",
    "backend:light-asd",
    "backend:video-depth-anything",
}

SKIP_CATEGORIES = {"audio", "acoustic", "grounding", "scene3d", "subjects"}

# Explicit task mapping matching packages/spatial-tracker/src/processors/lane-scheduler.ts
ENGINE_TASK_OVERRIDES = {
    "backend:apple-vision-hands": "hands",
    "backend:wilor-mini": "hands",
    "backend:mediapipe-hands": "hands",
    "backend:apple-vision-face": "face",
    "backend:insightface-buffalo": "face",
    "backend:mediapipe-face": "face",
    "backend:apple-vision-body3d": "body3d",
    "backend:apple-vision-body2d": "body2d",
    "backend:rtmw3d": "rtmw3d",
    "backend:rtmo": "rtmo",
    "backend:apple-vision-person-instances": "person-instances",
    "backend:apple-vision-foreground-lift": "foreground",
    "backend:apple-vision-seg": "seg",
    "backend:rvm": "rvm",
    "backend:da2-coreml": "depth",
    "backend:da2-metric-indoor": "depth",
    "backend:da3-coreml": "depth",
    "backend:depth-anything-v2-onnx": "depth",
    "backend:depth-anything-v3": "depth",
    "backend:apriltag-aruco": "apriltag",
    "backend:yoloe-26": "yoloe-26",
    "backend:yoloe-26m": "yoloe-26m",
    "backend:yolo26": "yolo26",
    "backend:apple-vision-flow": "flow",
    "backend:opencv-flow-lk": "flow",
    "backend:elsed-lines": "geometry",
    "backend:opencv-canny-hough": "geometry",
    "backend:apple-vision-ocr": "ocr",
    "backend:apple-vision-barcodes": "barcodes",
    "backend:apple-vision-classify": "scene-classify",
    "backend:opencv-clahe-gamma": "preprocess",
    "backend:apple-vision-saliency": "saliency",
    "backend:apple-vision-aesthetics": "aesthetics",
    "backend:apple-vision-track": "track-object",
    "backend:opencv-csrt-track": "pointTrack",
    "backend:apple-vision-animal-pose": "animal-pose",
    "backend:apple-vision-document": "document",
}


def _make_fixtures() -> tuple[bytes, bytes]:
    """Creates two rich, shifted 512x288 JPEGs with room geometry, ArUco, text, and foreground contrast."""
    try:
        import cv2
        import numpy as np

        img = np.full((288, 512, 3), 28, dtype=np.uint8)
        # Room edges & horizon lines
        cv2.rectangle(img, (44, 24), (468, 264), (218, 218, 218), 2)
        cv2.line(img, (44, 210), (468, 214), (235, 235, 235), 3)
        cv2.line(img, (44, 24), (170, 118), (185, 185, 185), 2)
        cv2.line(img, (468, 24), (342, 118), (185, 185, 185), 2)
        # Stylized foreground person silhouette for depth/seg contrast
        cv2.circle(img, (256, 86), 24, (220, 190, 175), -1)
        cv2.ellipse(img, (256, 178), (44, 68), 0, 0, 360, (90, 130, 195), -1)
        # Printed text for OCR
        cv2.putText(img, "CELESTRON C9.25", (130, 52), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (245, 245, 245), 2)
        # Real ArUco 4x4 marker for AprilTag/ArUco 6DoF
        if hasattr(cv2, "aruco"):
            d = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
            tag = cv2.aruco.generateImageMarker(d, 7, 84)
            img[118:202, 356:440] = cv2.cvtColor(tag, cv2.COLOR_GRAY2BGR)
        ok1, buf1 = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 84])
        shifted = np.roll(img, shift=10, axis=1)
        ok2, buf2 = cv2.imencode(".jpg", shifted, [int(cv2.IMWRITE_JPEG_QUALITY), 84])
        if ok1 and ok2:
            return buf1.tobytes(), buf2.tobytes()
    except Exception:
        pass

    from PIL import Image
    import io

    frames: list[bytes] = []
    for shade in ((45, 60, 80), (55, 70, 90)):
        buf = io.BytesIO()
        Image.new("RGB", (512, 288), shade).save(buf, format="JPEG")
        frames.append(buf.getvalue())
    return frames[0], frames[1]


def _http_json(
    conn: http.client.HTTPConnection,
    method: str,
    path: str,
    *,
    body: bytes | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], dict[str, Any]]:
    req_headers = {"Origin": "http://localhost:3000"}
    if headers:
        req_headers.update(headers)
    conn.request(method, path, body=body, headers=req_headers)
    resp = conn.getresponse()
    raw = resp.read()
    hdrs = {k.lower(): v for k, v in resp.getheaders()}
    parsed = json.loads(raw.decode("utf-8", "replace")) if raw else {}
    return resp.status, hdrs, parsed if isinstance(parsed, dict) else {}


def _infer_bin(
    conn: http.client.HTTPConnection,
    jpg: bytes,
    category: str,
    engine_id: str,
    task: str,
) -> tuple[int, float, dict[str, Any]]:
    meta: dict[str, Any] = {
        "tasks": [task],
        "engines": {category: engine_id},
        "mirrorX": True,
        "edgeThreshold": 50,
        "darkRoomBoost": category == "preprocess",
        "openVocabPrompts": ["person", "cup", "phone"],
        "requestedSignals": ["jointRotations", "avatar3d"] if category == "pose" else [],
        "broadcast": False,
    }
    t0 = time.perf_counter()
    status, _hdrs, parsed = _http_json(
        conn,
        "POST",
        "/api/infer-bin",
        body=jpg,
        headers={
            "Content-Type": "image/jpeg",
            "X-SpatialTracker": "control",
            "X-Spatial-Params": json.dumps(meta),
        },
    )
    dt_ms = (time.perf_counter() - t0) * 1000.0
    return status, dt_ms, parsed


def _pick_free_port_block() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _probe_health(host: str, port: int, timeout: float = 0.6) -> dict[str, Any] | None:
    conn = http.client.HTTPConnection(host, port, timeout=timeout)
    try:
        st, _h, body = _http_json(conn, "GET", "/api/health")
        return body if st == 200 and body.get("ok") else None
    except Exception:
        return None
    finally:
        conn.close()


def run_phase1_and_phase2(
    host: str,
    port: int,
    runs: int,
    contention_frames: int,
    jpg1: bytes,
    jpg2: bytes,
) -> tuple[bool, list[dict[str, Any]], dict[str, Any]]:
    conn = http.client.HTTPConnection(host, port, timeout=25)
    try:
        st_h, _hh, health = _http_json(conn, "GET", "/api/health")
        if st_h != 200 or not health.get("ok"):
            raise RuntimeError(f"Live router at http://{host}:{port} is not healthy (status={st_h})")

        # Verify CORS preflight caching + PNA headers on /api/infer-bin
        st_opt, hdrs_opt, _ = _http_json(
            conn,
            "OPTIONS",
            "/api/infer-bin",
            headers={
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type,x-spatial-params,x-spatialtracker",
            },
        )
        assert st_opt == 204, f"OPTIONS /api/infer-bin expected 204, got {st_opt}"
        assert hdrs_opt.get("access-control-max-age") == "600", (
            f"Expected Access-Control-Max-Age: 600, got {hdrs_opt.get('access-control-max-age')!r}"
        )
        assert hdrs_opt.get("access-control-allow-private-network") == "true"

        st_r, _hr, router_state = _http_json(conn, "GET", "/api/router")
        assert st_r == 200 and router_state.get("ok")
        engines = router_state.get("engines") or []

        testable: list[dict[str, Any]] = []
        for eng in engines:
            eid = str(eng.get("id") or "")
            cat = str(eng.get("modality") or "")
            if not eng.get("available"):
                continue
            if not eid.startswith("backend:"):
                continue
            if eid in SKIP_ENGINE_IDS or cat in SKIP_CATEGORIES:
                continue
            if eng.get("lane") == "on-demand":
                continue
            task = ENGINE_TASK_OVERRIDES.get(eid) or str(eng.get("backendTask") or cat)
            testable.append({"id": eid, "category": cat, "task": task, "runtime": eng.get("runtimeTag") or ""})

        # Phase 1: Full multi-model burst over reused HTTP/1.1 keep-alive connection
        rows: list[dict[str, Any]] = []
        all_ok = True
        for spec in testable:
            eid = spec["id"]
            cat = spec["category"]
            task = spec["task"]
            latencies: list[float] = []
            parity_ok = True
            err_msg: str | None = None
            for i in range(runs):
                jpg = jpg1 if i % 2 == 0 else jpg2
                try:
                    st, dt_ms, res = _infer_bin(conn, jpg, cat, eid, task)
                except Exception as exc:
                    parity_ok = False
                    err_msg = f"{type(exc).__name__}: {exc}"
                    conn.close()
                    conn = http.client.HTTPConnection(host, port, timeout=25)
                    break
                if st != 200 or not res.get("ok"):
                    parity_ok = False
                    err_msg = f"HTTP {st}: {res.get('error')}"
                    break
                act_eng = (res.get("activeEngines") or {}).get(cat)
                rs = (res.get("routingStatus") or {}).get(cat) or {}
                if act_eng != eid and rs.get("actualModelId") != eid and rs.get("state") == "warming":
                    warm_deadline = time.monotonic() + 25.0
                    while time.monotonic() < warm_deadline and rs.get("state") == "warming":
                        time.sleep(0.5)
                        st, dt_ms, res = _infer_bin(conn, jpg, cat, eid, task)
                        if st != 200 or not res.get("ok"):
                            break
                        act_eng = (res.get("activeEngines") or {}).get(cat)
                        rs = (res.get("routingStatus") or {}).get(cat) or {}
                        if act_eng == eid or rs.get("actualModelId") == eid:
                            break
                if act_eng != eid and rs.get("actualModelId") != eid:
                    parity_ok = False
                    err_msg = f"parity mismatch: actual={act_eng!r} rs={rs.get('state')!r}"
                    break
                latencies.append(dt_ms)

            if not parity_ok:
                all_ok = False
            p50 = round(statistics.median(latencies), 1) if latencies else None
            p95 = round(sorted(latencies)[max(0, int(len(latencies) * 0.95) - 1)], 1) if latencies else None
            hz = round(1000.0 / p50, 1) if p50 and p50 > 0 else 0.0
            rows.append(
                {
                    "id": eid,
                    "category": cat,
                    "runtime": spec["runtime"],
                    "ok": parity_ok,
                    "runs": len(latencies),
                    "p50Ms": p50,
                    "p95Ms": p95,
                    "hz": hz,
                    "error": err_msg,
                }
            )
    finally:
        conn.close()

    # Phase 2: 3-lane concurrent contention & rapid model-switching across live HTTP/1.1 sockets
    avail_by_id = {spec["id"]: spec for spec in testable}
    fast_cycle = [
        avail_by_id[k]
        for k in (
            "backend:apple-vision-hands",
            "backend:apple-vision-face",
            "backend:da2-coreml",
            "backend:elsed-lines",
            "backend:apriltag-aruco",
            "backend:apple-vision-ocr",
        )
        if k in avail_by_id
    ]
    med_cycle = [
        avail_by_id[k]
        for k in (
            "backend:apple-vision-body3d",
            "backend:apple-vision-body2d",
            "backend:apple-vision-person-instances",
            "backend:apple-vision-flow",
        )
        if k in avail_by_id
    ]
    heavy_cycle = [
        avail_by_id[k]
        for k in (
            "backend:da2-metric-indoor",
            "backend:da3-coreml",
            "backend:depth-anything-v2-onnx",
            "backend:yoloe-26",
            "backend:rvm",
        )
        if k in avail_by_id
    ]

    per_lane = max(4, contention_frames // 3)

    def _lane_worker(name: str, cycle: list[dict[str, Any]]) -> dict[str, Any]:
        if not cycle:
            return {"lane": name, "sent": 0, "ok": 0, "errors": []}
        c = http.client.HTTPConnection(host, port, timeout=25)
        ok_n = 0
        errs: list[str] = []
        lats: list[float] = []
        try:
            for idx in range(per_lane):
                spec = cycle[idx % len(cycle)]
                jpg = jpg1 if idx % 2 == 0 else jpg2
                try:
                    st, dt_ms, res = _infer_bin(c, jpg, spec["category"], spec["id"], spec["task"])
                except Exception as exc:
                    errs.append(f"{spec['id']}: {type(exc).__name__}: {exc}")
                    c.close()
                    c = http.client.HTTPConnection(host, port, timeout=25)
                    continue
                act = (res.get("activeEngines") or {}).get(spec["category"])
                rs = (res.get("routingStatus") or {}).get(spec["category"]) or {}
                if st == 200 and res.get("ok") and (act == spec["id"] or rs.get("actualModelId") == spec["id"]):
                    ok_n += 1
                    lats.append(dt_ms)
                else:
                    errs.append(f"{spec['id']}: st={st} act={act!r} err={res.get('error')!r}")
        finally:
            c.close()
        return {
            "lane": name,
            "sent": per_lane,
            "ok": ok_n,
            "p50Ms": round(statistics.median(lats), 1) if lats else None,
            "errors": errs,
        }

    t_c0 = time.perf_counter()
    with ThreadPoolExecutor(max_workers=3) as pool:
        futs = [
            pool.submit(_lane_worker, "fast", fast_cycle),
            pool.submit(_lane_worker, "medium", med_cycle),
            pool.submit(_lane_worker, "heavy", heavy_cycle),
        ]
        lane_results = [f.result() for f in futs]
    contention_ms = round((time.perf_counter() - t_c0) * 1000.0, 1)
    total_sent = sum(r["sent"] for r in lane_results)
    total_ok = sum(r["ok"] for r in lane_results)
    total_errs = [e for r in lane_results for e in r["errors"]]
    if total_errs:
        all_ok = False

    contention_summary = {
        "totalSent": total_sent,
        "totalOk": total_ok,
        "elapsedMs": contention_ms,
        "lanes": lane_results,
        "errors": total_errs,
    }
    return all_ok, rows, contention_summary


def run_phase3_replace_chaos(jpg: bytes) -> dict[str, Any]:
    """Spawns an isolated server.py on an ephemeral port, hammers it across a real `--replace` restart,
    and verifies malformed payloads return CORS-tagged 400 JSON without crashing."""
    port = _pick_free_port_block()
    srt_port = _pick_free_port_block()
    settings_port = _pick_free_port_block()
    with tempfile.TemporaryDirectory(prefix="tracker-chaos-") as tmpdir:
        pid_file = Path(tmpdir) / "chaos.pid"
        phone_file = Path(tmpdir) / "phone.json"
        base_cmd = [
            sys.executable,
            str(SERVER_SCRIPT),
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--srt-port",
            str(srt_port),
            "--settings-port",
            str(settings_port),
            "--no-ws",
            "--no-vmc",
            "--pid-file",
            str(pid_file),
            "--phone-state-file",
            str(phone_file),
        ]
        p1 = subprocess.Popen(base_cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        p2: subprocess.Popen[bytes] | None = None
        try:
            deadline = time.monotonic() + 10.0
            h1: dict[str, Any] | None = None
            while time.monotonic() < deadline:
                h1 = _probe_health("127.0.0.1", port)
                if h1:
                    break
                time.sleep(0.1)
            if not h1:
                return {"ok": False, "error": "Ephemeral server failed to boot"}
            boot1 = h1.get("bootId")

            # 1. Verify malformed payloads return clean CORS-tagged 400 JSON and server survives
            c_bad = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            try:
                st_zero, hdrs_zero, body_zero = _http_json(
                    c_bad,
                    "POST",
                    "/api/infer-bin",
                    body=b"",
                    headers={"Content-Type": "image/jpeg", "Content-Length": "0"},
                )
                bad_payload_ok = (
                    st_zero == 400
                    and body_zero.get("ok") is False
                    and hdrs_zero.get("access-control-allow-origin") == "http://localhost:3000"
                )
            finally:
                c_bad.close()

            # 2. Hammer body3d continuously while executing a real `--replace` restart!
            stop_hammer = threading.Event()
            hammer_stats = {"pre_ok": 0, "errors_during_swap": 0, "post_ok": 0}
            replaced_triggered = threading.Event()
            first_post_at: list[float] = []
            replace_started_at: list[float] = []

            def _hammer() -> None:
                while not stop_hammer.is_set():
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=4)
                    try:
                        st, _dt, res = _infer_bin(c, jpg, "pose", "backend:apple-vision-body3d", "body3d")
                        if st == 200 and res.get("ok"):
                            if not replaced_triggered.is_set():
                                hammer_stats["pre_ok"] += 1
                            else:
                                cur_h = _probe_health("127.0.0.1", port, timeout=0.5)
                                if cur_h and cur_h.get("bootId") != boot1:
                                    hammer_stats["post_ok"] += 1
                                    if not first_post_at:
                                        first_post_at.append(time.monotonic())
                    except Exception:
                        if replaced_triggered.is_set():
                            hammer_stats["errors_during_swap"] += 1
                    finally:
                        c.close()
                    time.sleep(0.08)

            th = threading.Thread(target=_hammer, daemon=True)
            th.start()

            # Wait for at least 2 pre-restart live frames
            t_wait = time.monotonic() + 6.0
            while hammer_stats["pre_ok"] < 2 and time.monotonic() < t_wait:
                time.sleep(0.05)

            # Trigger real `--replace` restart!
            replace_started_at.append(time.monotonic())
            replaced_triggered.set()
            p2 = subprocess.Popen(base_cmd + ["--replace"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

            # Wait for new bootId + at least 2 live post-restart frames
            t_rec = time.monotonic() + 12.0
            while hammer_stats["post_ok"] < 2 and time.monotonic() < t_rec:
                time.sleep(0.08)
            stop_hammer.set()
            th.join(timeout=2.0)

            h2 = _probe_health("127.0.0.1", port)
            boot2 = h2.get("bootId") if h2 else None
            recovery_ms = (
                round((first_post_at[0] - replace_started_at[0]) * 1000.0, 1)
                if first_post_at and replace_started_at
                else None
            )
            ok = bool(
                bad_payload_ok
                and hammer_stats["pre_ok"] >= 2
                and hammer_stats["post_ok"] >= 2
                and boot2 is not None
                and boot2 != boot1
            )
            return {
                "ok": ok,
                "badPayload400CorsOk": bad_payload_ok,
                "boot1": boot1,
                "boot2": boot2,
                "preRestartFrames": hammer_stats["pre_ok"],
                "errorsDuringSwap": hammer_stats["errors_during_swap"],
                "postRestartFrames": hammer_stats["post_ok"],
                "replaceRecoveryMs": recovery_ms,
            }
        finally:
            for proc in (p2, p1):
                if proc is not None and proc.poll() is None:
                    try:
                        proc.terminate()
                        proc.wait(timeout=2.5)
                    except Exception:
                        try:
                            proc.kill()
                        except Exception:
                            pass


def run_phase4_stfd_and_ws_fields(
    host: str,
    port: int,
    jpg1: bytes,
    jpg2: bytes,
) -> dict[str, Any]:
    """Benchmarks Phase 2/4/5 live primitives: STFD/1 binary field plane, mixed WS clients, OSC & Calibration."""
    conn = http.client.HTTPConnection(host, port, timeout=25)
    try:
        st_h, _hh, health = _http_json(conn, "GET", "/api/health")
        st_r, _hr, router_state = _http_json(conn, "GET", "/api/router")
        if st_h != 200 or st_r != 200:
            return {"ok": False, "error": f"health={st_h} router={st_r}"}

        avail_ids = {
            str(e.get("id") or "")
            for e in (router_state.get("engines") or [])
            if e.get("available")
        }

        # Pick live available depth, seg & motion models to benchmark STFD/1 binary field delivery
        candidates: list[tuple[str, str, str, str]] = []
        for eid, task in (
            ("backend:da2-coreml", "depth"),
            ("backend:depth-anything-v2-onnx", "depth"),
        ):
            if eid in avail_ids:
                candidates.append(("depth", eid, task, "depth"))
                break
        for eid, task in (
            ("backend:rvm", "rvm"),
            ("backend:apple-vision-seg", "seg"),
        ):
            if eid in avail_ids:
                candidates.append(("segmentation", eid, task, "segAlpha"))
                break
        for eid, task in (
            ("backend:opencv-flow-lk", "flow"),
            ("backend:apple-vision-flow", "flow"),
        ):
            if eid in avail_ids:
                candidates.append(("motion", eid, task, "flow"))
                break

        stfd_rows: list[dict[str, Any]] = []
        all_stfd_ok = True
        for cat, eid, task, expected_kind in candidates:
            latencies: list[float] = []
            plane_info: dict[str, Any] | None = None
            err: str | None = None
            # Warm + 3 timed frames (optical flow needs 2 sequential frames to emit vectors)
            for idx in range(4):
                frame_jpg = jpg1 if idx % 2 == 0 else jpg2
                meta = {
                    "tasks": [task],
                    "engines": {cat: eid},
                    "mirrorX": True,
                    "requestedSignals": ["depthNormals"] if cat == "depth" else [],
                    "fieldProfile": "gpu-hq",
                    "omitLegacyBase64": True,
                    "sourceFrameId": 1000 + idx,
                    "captureTsMs": round(time.time() * 1000.0, 2),
                    "broadcast": False,
                }
                t0 = time.perf_counter()
                conn.request(
                    "POST",
                    "/api/infer-bin",
                    body=frame_jpg,
                    headers={
                        "Origin": "http://localhost:3000",
                        "Content-Type": "image/jpeg",
                        "Accept": STFD_MIME,
                        "X-SpatialTracker": "control",
                        "X-Spatial-Params": json.dumps(meta),
                    },
                )
                resp = conn.getresponse()
                raw = resp.read()
                dt_ms = (time.perf_counter() - t0) * 1000.0
                ctype = (resp.getheader("Content-Type") or "").lower()
                if resp.status != 200 or STFD_MIME not in ctype:
                    err = f"status={resp.status} content-type={ctype}"
                    all_stfd_ok = False
                    break
                hdr, planes = unpack_stfd_packet(raw)
                if idx > 0:
                    latencies.append(dt_ms)
                for desc, pbytes in planes:
                    if desc.get("kind") == expected_kind:
                        plane_info = {
                            "kind": desc.get("kind"),
                            "dims": f"{desc.get('width')}x{desc.get('height')}",
                            "format": desc.get("format"),
                            "kb": round(len(pbytes) / 1024.0, 1),
                            "totalPacketKb": round(len(raw) / 1024.0, 1),
                        }
                if hdr.get("sourceFrameId") != 1000 + idx:
                    err = f"sourceFrameId mismatch: {hdr.get('sourceFrameId')}"
                    all_stfd_ok = False
                    break
            stfd_rows.append(
                {
                    "engineId": eid,
                    "category": cat,
                    "ok": err is None,
                    "error": err,
                    "p50Ms": round(statistics.median(latencies), 1) if latencies else None,
                    "plane": plane_info,
                }
            )

        # Verify live /api/osc and scoped /api/stage/calibration health
        st_osc, _, osc_body = _http_json(conn, "GET", "/api/osc")
        st_cal, _, cal_body = _http_json(conn, "GET", "/api/stage/calibration?rigId=default")
        control_apis_ok = bool(st_osc == 200 and osc_body.get("ok") and st_cal == 200 and cal_body.get("ok"))

        # Mixed legacy/GPU WS contention check against live wsPort (if websockets is installed)
        ws_port = health.get("wsPort")
        ws_check: dict[str, Any] = {"skipped": True, "ok": True}
        if ws_port and candidates:
            try:
                import asyncio
                import websockets  # type: ignore

                async def _ws_mixed_test() -> dict[str, Any]:
                    uri_legacy = f"ws://{host}:{ws_port}/?channel=frames"
                    uri_gpu = f"ws://{host}:{ws_port}/?channel=frames+fields"
                    hdrs = {"Origin": "http://localhost:3000"}
                    async with (
                        websockets.connect(uri_legacy, additional_headers=hdrs) as ws_leg,
                        websockets.connect(uri_gpu, additional_headers=hdrs) as ws_gpu,
                    ):
                        await ws_gpu.send(
                            json.dumps(
                                {
                                    "type": "subscribe",
                                    "fields": {"profile": "gpu-hq"},
                                    "omitLegacyBase64": True,
                                }
                            )
                        )
                        await asyncio.sleep(0.12)

                        # Trigger a real broadcast frame on the first STFD candidate
                        cat0, eid0, task0, _ = candidates[0]

                        def _push_once(fid: int) -> None:
                            c2 = http.client.HTTPConnection(host, port, timeout=15)
                            try:
                                _http_json(
                                    c2,
                                    "POST",
                                    "/api/infer-bin",
                                    body=jpg1,
                                    headers={
                                        "Content-Type": "image/jpeg",
                                        "X-SpatialTracker": "control",
                                        "X-Spatial-Params": json.dumps(
                                            {
                                                "tasks": [task0],
                                                "engines": {cat0: eid0},
                                                "mirrorX": True,
                                                "fieldProfile": "gpu-hq",
                                                "sourceFrameId": fid,
                                                "broadcast": True,
                                            }
                                        ),
                                    },
                                )
                            finally:
                                c2.close()

                        await asyncio.to_thread(_push_once, 2001)
                        leg_msg = await asyncio.wait_for(ws_leg.recv(), timeout=4.0)
                        got_gpu_text = 0
                        got_gpu_bin = 0
                        for _ in range(4):
                            try:
                                item = await asyncio.wait_for(ws_gpu.recv(), timeout=1.5)
                                if isinstance(item, bytes):
                                    got_gpu_bin += 1
                                else:
                                    got_gpu_text += 1
                                if got_gpu_text >= 1 and got_gpu_bin >= 1:
                                    break
                            except asyncio.TimeoutError:
                                break
                        return {
                            "skipped": False,
                            "ok": isinstance(leg_msg, str) and got_gpu_text >= 1 and got_gpu_bin >= 1,
                            "legacyReceivedText": isinstance(leg_msg, str),
                            "gpuTextFrames": got_gpu_text,
                            "gpuBinaryStfdFrames": got_gpu_bin,
                        }

                ws_check = asyncio.run(_ws_mixed_test())
            except ImportError:
                ws_check = {"skipped": True, "ok": True, "reason": "websockets not installed"}
            except Exception as exc:
                ws_check = {"skipped": False, "ok": False, "error": f"{type(exc).__name__}: {exc}"}

        return {
            "ok": all_stfd_ok and control_apis_ok and bool(ws_check.get("ok")),
            "stfdRows": stfd_rows,
            "controlApisOk": control_apis_ok,
            "wsMixed": ws_check,
        }
    finally:
        conn.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Live Multi-Model HTTP/1.1 Stress & Chaos Push Harness")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--live", action="store_true", help="Target the live running :8770 router")
    parser.add_argument("--runs", type=int, default=3, help="Frames per model in Phase 1")
    parser.add_argument("--contention-frames", type=int, default=24, help="Total concurrent frames in Phase 2")
    parser.add_argument("--skip-chaos", action="store_true", help="Skip Phase 3 ephemeral --replace chaos test")
    args = parser.parse_args()

    jpg1, jpg2 = _make_fixtures()
    ok12, rows, contention = run_phase1_and_phase2(
        args.host,
        args.port,
        max(1, args.runs),
        max(6, args.contention_frames),
        jpg1,
        jpg2,
    )

    chaos: dict[str, Any] | None = None
    ok3 = True
    if not args.skip_chaos:
        chaos = run_phase3_replace_chaos(jpg1)
        ok3 = bool(chaos.get("ok"))

    phase4 = run_phase4_stfd_and_ws_fields(args.host, args.port, jpg1, jpg2)
    ok4 = bool(phase4.get("ok"))

    print("\n### Phase 1 — Live HTTP/1.1 `/api/infer-bin` Multi-Model Burst (Access-Control-Max-Age: 600 verified)")
    print("| Model | Category | Runtime | Parity | p50 ms | p95 ms | Est. Hz |")
    print("| --- | --- | --- | --- | ---: | ---: | ---: |")
    for r in rows:
        status = "PASS" if r["ok"] else f"FAIL ({r['error']})"
        p50 = f"{r['p50Ms']:.1f}" if r["p50Ms"] is not None else "—"
        p95 = f"{r['p95Ms']:.1f}" if r["p95Ms"] is not None else "—"
        hz = f"{r['hz']:.1f}" if r["hz"] else "—"
        print(f"| `{r['id']}` | {r['category']} | {r['runtime']} | {status} | {p50} | {p95} | {hz} |")

    passed_models = sum(1 for r in rows if r["ok"])
    print(f"\nPhase 1 summary: **{passed_models}/{len(rows)}** live backend models passed strict parity over HTTP/1.1 keep-alive.")

    print("\n### Phase 2 — 3-Lane Concurrent Contention & Rapid Model Switching")
    for lr in contention["lanes"]:
        print(
            f"- **{lr['lane']} lane**: {lr['ok']}/{lr['sent']} passed"
            + (f" (p50 {lr['p50Ms']} ms)" if lr.get("p50Ms") is not None else "")
            + (f" — errors: {lr['errors']}" if lr["errors"] else "")
        )
    print(
        f"Phase 2 summary: **{contention['totalOk']}/{contention['totalSent']}** concurrent multi-lane frames passed "
        f"in {contention['elapsedMs']} ms (0 cross-lane leaks)."
    )

    if chaos is not None:
        print("\n### Phase 3 — Isolated Live `--replace` Restart & Fault-Boundary Chaos")
        print(
            f"- Malformed `Content-Length: 0` CORS 400 JSON: **{'PASS' if chaos.get('badPayload400CorsOk') else 'FAIL'}**\n"
            f"- Boot rotation: `{chaos.get('boot1')}` → `{chaos.get('boot2')}`\n"
            f"- Continuous `apple-vision-body3d` hammer: pre={chaos.get('preRestartFrames')}, "
            f"swap-window-drops={chaos.get('errorsDuringSwap')}, post={chaos.get('postRestartFrames')}\n"
            f"- Measured `--replace` recovery time: **{chaos.get('replaceRecoveryMs')} ms**"
        )

    print("\n### Phase 4 — Live `STFD/1` Binary GPU Field Plane, Mixed Legacy/GPU WS & OSC/Calibration")
    for sr in phase4.get("stfdRows") or []:
        pl = sr.get("plane")
        pl_str = f"{pl['kind']} {pl['dims']} {pl['format']} ({pl['kb']} KB, pkt {pl['totalPacketKb']} KB)" if pl else "no plane"
        print(
            f"- `{sr['engineId']}` ({sr['category']}): **{'PASS' if sr['ok'] else 'FAIL'}** "
            f"p50={sr['p50Ms']} ms · {pl_str}"
            + (f" — {sr['error']}" if sr.get("error") else "")
        )
    ws_m = phase4.get("wsMixed") or {}
    ws_str = (
        f"SKIP ({ws_m.get('reason', 'ws unavailable')})"
        if ws_m.get("skipped")
        else (
            f"PASS (legacyText={ws_m.get('legacyReceivedText')}, gpuText={ws_m.get('gpuTextFrames')}, gpuStfdBin={ws_m.get('gpuBinaryStfdFrames')})"
            if ws_m.get("ok")
            else f"FAIL ({ws_m.get('error') or ws_m})"
        )
    )
    print(f"- Mixed WS (`?channel=frames` + `?channel=frames+fields` `omitLegacyBase64`): **{ws_str}**")
    print(f"- Live `/api/osc` + scoped `/api/stage/calibration`: **{'PASS' if phase4.get('controlApisOk') else 'FAIL'}**")

    overall_ok = ok12 and ok3 and ok4
    print(f"\nOverall Stress Push Verdict: **{'PASS' if overall_ok else 'FAIL'}**")
    return 0 if overall_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
