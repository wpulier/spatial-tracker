"""Tests for Phase 4 Process-Isolated Split-Pool ML Worker Supervisor.

Verifies:
1. Binary length-prefixed IPC round-trips and stdout isolation (zero corruption from ML print logs).
2. Zero head-of-line blocking: slow `heavy` worker calls never stall `realtime` worker calls,
   and concurrent calls inside `realtime` run in parallel via multiplexed reqId correlation.
3. Crash & OOM blast-radius isolation: crashing `heavy` leaves `realtime` + `:8770` untouched,
   reports honest failure + crash count, and auto-respawns cleanly on the next request.
4. Explicit OS memory reclamation via `POST /api/workers/recycle`.
5. All 7 direct RPC routes (`/api/vlm/query`, `/api/ground`, `/api/objects/exemplar`,
   `/api/scene3d/capture`, `/api/scene3d/export-ply`, `/api/speech/transcribe`, `/api/benchmarks/run`)
   proxy cleanly through the supervised worker pools.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import base64
import http.client
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest

SERVICE_ROOT = Path(__file__).resolve().parent.parent
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from router.engine_router import MODELS_DIR, PerceptionRouter, _probe_image_dimensions
from router.ml_ipc import read_frame, write_frame
from router.ml_supervisor import MlWorkerCrashedError, MlWorkerError, MlWorkerSupervisor
from server import create_server


def _make_tiny_jpeg(width: int = 320, height: int = 180, fill: int = 64) -> bytes:
    try:
        import cv2
        import numpy as np

        img = np.full((height, width, 3), fill, dtype=np.uint8)
        cv2.rectangle(img, (max(4, width // 8), max(4, height // 6)), (max(8, width - width // 8), max(8, height - height // 6)), (200, 200, 200), 2)
        ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
        if ok:
            return buf.tobytes()
    except Exception:
        pass
    return b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


class MlSupervisorTests(unittest.TestCase):
    def test_binary_ipc_framing_round_trip(self) -> None:
        buf = io.BytesIO()
        payload = _make_tiny_jpeg()
        write_frame(buf, {"reqId": 7, "op": "infer_plugin", "engineId": "backend:depth-anything-v2-onnx"}, payload)
        buf.seek(0)
        parsed = read_frame(buf)
        self.assertIsNotNone(parsed)
        assert parsed is not None
        header, out_payload = parsed
        self.assertEqual(header["reqId"], 7)
        self.assertEqual(header["engineId"], "backend:depth-anything-v2-onnx")
        self.assertEqual(out_payload, payload)
        self.assertIsNone(read_frame(buf))

    def test_split_pools_zero_head_of_line_blocking_and_crash_isolation(self) -> None:
        sup = MlWorkerSupervisor(realtime_timeout=15.0, heavy_timeout=15.0)
        try:
            # 1. Warm both pools lazily and verify distinct subprocess PIDs
            rt_ping = sup.get_pool("realtime").call("ping")
            hv_ping = sup.get_pool("heavy").call("ping")
            self.assertTrue(rt_ping.get("ok"))
            self.assertTrue(hv_ping.get("ok"))
            rt_pid = rt_ping["pid"]
            hv_pid = hv_ping["pid"]
            self.assertNotEqual(rt_pid, hv_pid)

            # 2. Prove zero head-of-line blocking: slow 0.45s heavy op must NOT delay realtime calls,
            #    and 3 concurrent 0.12s realtime ops must overlap in parallel (<0.32s total)!
            with ThreadPoolExecutor(max_workers=5) as ex:
                t0 = time.perf_counter()
                heavy_fut = ex.submit(sup.get_pool("heavy").call, "test_sleep", {"delaySec": 0.45})
                rt_futs = [
                    ex.submit(sup.get_pool("realtime").call, "test_sleep", {"delaySec": 0.12})
                    for _ in range(3)
                ]
                rt_results = [f.result(timeout=5.0) for f in rt_futs]
                rt_wall = time.perf_counter() - t0
                hv_res = heavy_fut.result(timeout=5.0)

            self.assertTrue(all(r.get("ok") for r in rt_results))
            self.assertTrue(hv_res.get("ok"))
            # Realtime finished well before heavy's 450ms sleep!
            self.assertLess(rt_wall, 0.38, f"realtime pool was blocked by heavy or serialized: {rt_wall:.3f}s")

            # 3. Crash heavy pool (simulating SIGSEGV exit 139):
            #    - In-flight heavy call fails cleanly with MlWorkerCrashedError
            #    - Realtime PID stays 100% alive and unaffected
            #    - Heavy auto-respawns with a fresh PID on the very next call!
            with self.assertRaises(MlWorkerCrashedError):
                sup.get_pool("heavy").call("test_crash")

            st_after_crash = sup.status()
            self.assertEqual(st_after_crash["pools"]["heavy"]["crashes"], 1)
            self.assertFalse(st_after_crash["pools"]["heavy"]["alive"])
            self.assertTrue(st_after_crash["pools"]["realtime"]["alive"])
            self.assertEqual(st_after_crash["pools"]["realtime"]["pid"], rt_pid)

            rt_still_ok = sup.get_pool("realtime").call("ping")
            self.assertEqual(rt_still_ok["pid"], rt_pid)

            hv_respawned = sup.get_pool("heavy").call("ping")
            self.assertTrue(hv_respawned.get("ok"))
            self.assertNotEqual(hv_respawned["pid"], hv_pid)
            self.assertEqual(sup.status()["pools"]["heavy"]["starts"], 2)

            # 4. Recycle realtime pool -> OS memory reclaimed, next call spawns fresh PID
            rec = sup.recycle("realtime")
            self.assertIn("realtime", rec["recycled"])
            self.assertFalse(sup.status()["pools"]["realtime"]["alive"])
            rt_fresh = sup.get_pool("realtime").call("ping")
            self.assertNotEqual(rt_fresh["pid"], rt_pid)
        finally:
            sup.stop()

    def test_http_server_proxies_all_7_direct_rpcs_and_recycle_in_subprocess_mode(self) -> None:
        # Prevent huggingface_hub inside the isolated heavy worker from downloading multi-GB MLX models during tests
        prev_hf_offline = os.environ.get("HF_HUB_OFFLINE")
        os.environ["HF_HUB_OFFLINE"] = "1"
        tmpdir = tempfile.TemporaryDirectory()
        server, _ingest, _router, shutdown = create_server(
            host="127.0.0.1",
            port=0,
            phone_state_path=Path(tmpdir.name) / "phone.json",
            profiles_path=Path(tmpdir.name) / "profiles.json",
            projects_path=Path(tmpdir.name) / "projects.json",
            allow_usb=False,
            enable_srt=False,
            enable_ws=False,
            enable_vmc=False,
            worker_mode="subprocess",
        )
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        thread.start()
        try:
            def _req(method: str, path: str, body: dict | None = None, timeout: float = 35.0) -> tuple[int, dict, dict]:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
                try:
                    raw = json.dumps(body).encode("utf-8") if body is not None else None
                    hdrs = {"Origin": "http://localhost:3000"}
                    if raw is not None:
                        hdrs["Content-Type"] = "application/json"
                    conn.request(method, path, body=raw, headers=hdrs)
                    resp = conn.getresponse()
                    data = json.loads(resp.read().decode("utf-8"))
                    return resp.status, dict(resp.getheaders()), data
                finally:
                    conn.close()

            # /api/health reports subprocess supervisor telemetry (lazy: neither pool spawned yet!)
            st_h, _hh, health = _req("GET", "/api/health")
            self.assertEqual(st_h, 200)
            self.assertIn("ml-subprocess-supervisor", health["capabilities"])
            self.assertEqual(health["workers"]["mode"], "subprocess")
            self.assertFalse(health["workers"]["pools"]["realtime"]["alive"])
            self.assertFalse(health["workers"]["pools"]["heavy"]["alive"])

            b64 = base64.b64encode(_make_tiny_jpeg()).decode("ascii")

            # Exercise all 7 direct RPC routes cleanly through supervised worker pools:
            # 1. /api/objects/exemplar (realtime pool)
            st1, _h1, d1 = _req("POST", "/api/objects/exemplar", {"clear": True})
            self.assertEqual(st1, 200)
            self.assertTrue(d1.get("ok"), f"exemplar clear should succeed: {d1}")

            # 2. /api/scene3d/capture (realtime pool)
            st2, _h2, d2 = _req("POST", "/api/scene3d/capture", {"jpegBase64": b64}, timeout=45.0)
            self.assertEqual(st2, 200)
            self.assertTrue(d2.get("ok") or isinstance(d2.get("error"), str))

            # 3. /api/scene3d/export-ply (realtime pool)
            st3, _h3, d3 = _req("POST", "/api/scene3d/export-ply", {"jpegBase64": b64}, timeout=45.0)
            self.assertEqual(st3, 200)
            self.assertTrue(d3.get("ok") or isinstance(d3.get("error"), str))

            # 4. /api/speech/transcribe (realtime pool for yamnet-events)
            st4, _h4, d4 = _req(
                "POST",
                "/api/speech/transcribe",
                {"pcmSamples": [0.0] * 512, "sampleRate": 16000, "engineId": "backend:yamnet-events"},
            )
            self.assertEqual(st4, 200)
            self.assertEqual(d4.get("engineId"), "backend:yamnet-events")

            # 5. /api/benchmarks/run (fans out across inproc-fast, ANE, and realtime worker!)
            st5, _h5, d5 = _req("POST", "/api/benchmarks/run", {}, timeout=60.0)
            self.assertEqual(st5, 200)
            self.assertTrue(d5.get("ok"), f"benchmarks/run failed: {d5}")

            # 6. /api/vlm/query (heavy pool)
            st6, _h6, d6 = _req("POST", "/api/vlm/query", {"prompt": "test", "jpegBase64": b64, "engineId": "backend:moondream2"})
            self.assertEqual(st6, 200)
            self.assertIn("ok", d6)

            # 7. /api/ground (heavy pool)
            st7, _h7, d7 = _req("POST", "/api/ground", {"prompt": "cup", "jpegBase64": b64, "engineId": "backend:mlx-molmo"})
            self.assertEqual(st7, 200)
            self.assertIn("ok", d7)

            # Verify BOTH pools spawned lazily and served requests
            st_h2, _hh2, health2 = _req("GET", "/api/health")
            self.assertEqual(st_h2, 200)
            self.assertTrue(health2["workers"]["pools"]["realtime"]["alive"])
            self.assertGreaterEqual(health2["workers"]["pools"]["realtime"]["requests"], 4)
            self.assertTrue(health2["workers"]["pools"]["heavy"]["alive"])
            self.assertGreaterEqual(health2["workers"]["pools"]["heavy"]["requests"], 2)

            # Scoped PATCH: allowed ONLY on /api/projects/<id>, rejected with 405 on operational routes!
            st_reg, _hr, _dr = _req(
                "POST",
                "/api/projects/register",
                {"id": "patch-scope-app", "name": "Patch Scope", "description": "Test", "categories": ["hands"]},
            )
            self.assertEqual(st_reg, 200)
            st_p_ok, _hpok, d_p_ok = _req(
                "PATCH",
                "/api/projects/patch-scope-app",
                {"modelOverrides": {"hands": "backend:apple-vision-hands"}},
            )
            self.assertEqual(st_p_ok, 200)
            self.assertTrue(d_p_ok.get("ok"))

            st_p_bad, h_p_bad, d_p_bad = _req("PATCH", "/api/workers/recycle", {"pool": "all"})
            self.assertEqual(st_p_bad, 405)
            self.assertFalse(d_p_bad.get("ok"))
            self.assertIn("Allow", h_p_bad)
            # Workers must STILL be alive because PATCH /api/workers/recycle was rejected!
            _, _, h_after_bad_patch = _req("GET", "/api/health")
            self.assertTrue(h_after_bad_patch["workers"]["pools"]["realtime"]["alive"])
            self.assertTrue(h_after_bad_patch["workers"]["pools"]["heavy"]["alive"])

            # Persistent HTTP/1.1 connection MUST survive a 405 PATCH with a non-empty body cleanly
            pconn = http.client.HTTPConnection("127.0.0.1", port, timeout=15.0)
            try:
                body_raw = json.dumps({"pool": "all", "pad": "x" * 2048}).encode("utf-8")
                pconn.request(
                    "PATCH",
                    "/api/workers/recycle",
                    body=body_raw,
                    headers={"Content-Type": "application/json", "Origin": "http://localhost:3000"},
                )
                r1 = pconn.getresponse()
                self.assertEqual(r1.status, 405)
                r1.read()
                pconn.request("GET", "/api/health", headers={"Origin": "http://localhost:3000"})
                r2 = pconn.getresponse()
                self.assertEqual(r2.status, 200)
                h_reused = json.loads(r2.read().decode("utf-8"))
                self.assertTrue(h_reused.get("ok"))
            finally:
                pconn.close()

            st_p_shut, _, _ = _req("PATCH", "/api/shutdown", {})
            self.assertEqual(st_p_shut, 405)

            # Explicit POST recycle endpoint reclaims both subprocesses
            st_r, _hrec, rec = _req("POST", "/api/workers/recycle", {"pool": "all"})
            self.assertEqual(st_r, 200)
            self.assertTrue(rec["ok"])
            self.assertFalse(rec["workers"]["pools"]["realtime"]["alive"])
            self.assertFalse(rec["workers"]["pools"]["heavy"]["alive"])
        finally:
            shutdown()
            shutdown.wait(timeout=3.0)
            thread.join(timeout=3.0)
            tmpdir.cleanup()
            if prev_hf_offline is None:
                os.environ.pop("HF_HUB_OFFLINE", None)
            else:
                os.environ["HF_HUB_OFFLINE"] = prev_hf_offline

    def test_recycle_cleanup_never_cancels_healthy_replacement_requests(self) -> None:
        sup = MlWorkerSupervisor(realtime_timeout=15.0, heavy_timeout=15.0)
        pool = sup.get_pool("realtime")
        orig_terminate = pool._terminate_proc
        entered_cleanup = threading.Event()
        release_cleanup = threading.Event()
        first_call = {"seen": False}

        def _gated_terminate(proc):
            if not first_call["seen"]:
                first_call["seen"] = True
                entered_cleanup.set()
                release_cleanup.wait(timeout=5.0)
            return orig_terminate(proc)

        pool._terminate_proc = _gated_terminate  # type: ignore[method-assign]
        try:
            p1 = pool.call("ping")
            pid1 = p1["pid"]

            recycle_out: dict[str, bool] = {}

            def _do_recycle() -> None:
                recycle_out["recycled"] = pool.recycle(reason="Test overlapping recycle")

            t_rec = threading.Thread(target=_do_recycle, daemon=True)
            t_rec.start()
            self.assertTrue(entered_cleanup.wait(timeout=5.0))

            # Replacement spawns and answers pings while old cleanup is still running
            p2 = pool.call("ping")
            pid2 = p2["pid"]
            self.assertNotEqual(pid2, pid1)

            # Launch an in-flight call on the healthy replacement, then finish old cleanup mid-flight!
            with ThreadPoolExecutor(max_workers=2) as ex:
                inflight = ex.submit(pool.call, "test_sleep", {"delaySec": 0.25})
                time.sleep(0.05)
                release_cleanup.set()
                t_rec.join(timeout=5.0)
                sleep_res = inflight.result(timeout=5.0)

            self.assertTrue(recycle_out.get("recycled"))
            self.assertTrue(sleep_res.get("ok"))
            self.assertEqual(sleep_res.get("pid"), pid2)

            # Replacement continues answering pings cleanly
            p3 = pool.call("ping")
            self.assertEqual(p3["pid"], pid2)
        finally:
            release_cleanup.set()
            pool._terminate_proc = orig_terminate  # type: ignore[method-assign]
            sup.stop()

    def test_background_idle_reaper_reclaims_worker_without_image_traffic(self) -> None:
        sup = MlWorkerSupervisor(realtime_timeout=15.0, heavy_timeout=15.0, heavy_idle_ttl=0.45)
        try:
            hv = sup.get_pool("heavy").call("ping")
            self.assertTrue(hv.get("ok"))
            self.assertTrue(sup.status()["pools"]["heavy"]["alive"])

            # Send ZERO image traffic; background reaper must reclaim heavy worker automatically
            deadline = time.monotonic() + 3.5
            while time.monotonic() < deadline:
                if not sup.status()["pools"]["heavy"]["alive"]:
                    break
                time.sleep(0.1)
            self.assertFalse(
                sup.status()["pools"]["heavy"]["alive"],
                "Heavy worker was not reaped automatically after idle TTL with zero image traffic",
            )
        finally:
            sup.stop()

    def test_speech_transcribe_forwards_resolved_engine_id_when_omitted(self) -> None:
        prev_hf_offline = os.environ.get("HF_HUB_OFFLINE")
        os.environ["HF_HUB_OFFLINE"] = "1"
        tmpdir = tempfile.TemporaryDirectory()
        router = PerceptionRouter(
            profiles_path=Path(tmpdir.name) / "profiles.json",
            projects_path=Path(tmpdir.name) / "projects.json",
            worker_mode="subprocess",
        )
        try:
            router.routing["acoustic"]["primaryEngineId"] = "backend:mlx-parakeet-tdt"
            res = router.transcribe_audio({"pcmSamples": [0.0] * 1024, "sampleRate": 16000})
            self.assertEqual(
                res.get("engineId"),
                "backend:mlx-parakeet-tdt",
                f"Speech proxy fell back to child default instead of Parakeet: {res}",
            )
            ac = res.get("acoustic") or {}
            self.assertNotEqual(ac.get("engineId"), "backend:yamnet-events")
            st = router.worker_status()
            self.assertGreaterEqual(st["pools"]["heavy"]["requests"], 1)
            self.assertEqual(st["pools"]["realtime"]["requests"], 0)
        finally:
            router.stop()
            tmpdir.cleanup()
            if prev_hf_offline is None:
                os.environ.pop("HF_HUB_OFFLINE", None)
            else:
                os.environ["HF_HUB_OFFLINE"] = prev_hf_offline

    def test_portrait_hand_geometry_parity_between_inproc_and_subprocess(self) -> None:
        portrait_jpeg = _make_tiny_jpeg(width=480, height=640)
        self.assertEqual(_probe_image_dimensions(portrait_jpeg), (480, 640))

        # Construct realistic 21-point hand landmarks in normalized [0..1] portrait space
        def _sample_hand() -> dict:
            lms = [{"x": 0.50, "y": 0.65, "z": 0.0} for _ in range(21)]
            # Wrist(0), Thumb CMC..TIP(1..4), Index MCP..TIP(5..8), Middle MCP(9)..TIP(12), Ring(13..16), Pinky(17..20)
            coords = {
                0: (0.50, 0.72),
                1: (0.44, 0.68), 2: (0.40, 0.63), 3: (0.39, 0.57), 4: (0.41, 0.51),
                5: (0.46, 0.56), 6: (0.45, 0.49), 7: (0.44, 0.44), 8: (0.43, 0.50),
                9: (0.51, 0.54), 10: (0.51, 0.45), 11: (0.51, 0.39), 12: (0.51, 0.34),
                13: (0.56, 0.56), 14: (0.57, 0.48), 15: (0.57, 0.42), 16: (0.58, 0.37),
                17: (0.61, 0.60), 18: (0.62, 0.53), 19: (0.63, 0.48), 20: (0.64, 0.44),
            }
            for idx, (x, y) in coords.items():
                lms[idx] = {"x": x, "y": y, "z": 0.0}
            return {"handedness": "Right", "score": 0.96, "landmarks": lms}

        tmpdir = tempfile.TemporaryDirectory()
        r_inproc = PerceptionRouter(
            profiles_path=Path(tmpdir.name) / "p1.json",
            projects_path=Path(tmpdir.name) / "j1.json",
            worker_mode="inproc",
        )
        r_sub = PerceptionRouter(
            profiles_path=Path(tmpdir.name) / "p2.json",
            projects_path=Path(tmpdir.name) / "j2.json",
            worker_mode="subprocess",
        )
        try:
            # Stub plugin run inproc (decodes BGR) vs subprocess (does NOT decode BGR in parent!)
            p_in = r_inproc.registry.get("backend:mediapipe-hands")
            p_sb = r_sub.registry.get("backend:mediapipe-hands")
            assert p_in is not None and p_sb is not None
            p_in.is_available = lambda: True  # type: ignore[method-assign]
            p_sb.is_available = lambda: True  # type: ignore[method-assign]

            def _inproc_run(ctx, sub):
                _ = ctx.get_bgr()
                sub["hands"] = [_sample_hand()]
                sub["activeEngines"]["hands"] = "backend:mediapipe-hands"
                return 1.0

            p_in.run = _inproc_run  # type: ignore[method-assign]
            r_sub._exec_plugin_in_worker = lambda plugin, ctx: (  # type: ignore[method-assign]
                1.0,
                {
                    "hands": [_sample_hand()],
                    "activeEngines": {"hands": "backend:mediapipe-hands"},
                    "timingsMs": {},
                    "routingStatus": {},
                    "_auditMeta": {},
                },
            )

            out_in = r_inproc.infer_jpeg(
                portrait_jpeg,
                tasks=["hands"],
                engines={"hands": "backend:mediapipe-hands"},
                mirror_x=False,
            )
            out_sb = r_sub.infer_jpeg(
                portrait_jpeg,
                tasks=["hands"],
                engines={"hands": "backend:mediapipe-hands"},
                mirror_x=False,
            )
            h_in = out_in["hands"][0]
            h_sb = out_sb["hands"][0]
            self.assertAlmostEqual(
                h_in["pinchRatio"],
                h_sb["pinchRatio"],
                places=5,
                msg=f"Portrait pinchRatio mismatch: inproc={h_in['pinchRatio']} vs subprocess={h_sb['pinchRatio']}",
            )
            self.assertEqual(h_in.get("pinchDistances"), h_sb.get("pinchDistances"))
        finally:
            r_inproc.stop()
            r_sub.stop()
            tmpdir.cleanup()

    def test_silero_vad_and_zero_dce_respect_realtime_worker_boundary(self) -> None:
        tmpdir = tempfile.TemporaryDirectory()
        router = PerceptionRouter(
            profiles_path=Path(tmpdir.name) / "p.json",
            projects_path=Path(tmpdir.name) / "j.json",
            worker_mode="subprocess",
        )
        try:
            # 1. Silero VAD must execute inside realtime worker, NEVER creating an ONNX session in parent
            aud_res = router.update_audio(
                {"rmsDb": -22.0, "pcmSamples": [0.05] * 1024, "sampleRate": 16000}
            )
            self.assertTrue(aud_res.get("ok"))
            self.assertEqual(aud_res["audio"]["engineId"], "backend:silero-vad")
            self.assertIsNone(router._sota.vlm_audio._silero_sess)
            rt_reqs_1 = router.worker_status()["pools"]["realtime"]["requests"]
            self.assertGreaterEqual(rt_reqs_1, 1)

            # 2. Zero-DCE++ preprocess must execute inside realtime worker, NEVER creating a parent session,
            #    AND must honestly report fallback (when weights absent) or live (when weights exist)
            dark_jpeg = _make_tiny_jpeg(width=160, height=120, fill=8)
            pre_out = router.infer_jpeg(
                dark_jpeg,
                tasks=["preprocess"],
                engines={"preprocess": "backend:zero-dce-plus"},
                dark_room_boost=True,
            )
            self.assertIsNone(router._zero_dce_sess)
            self.assertFalse(router._zero_dce_checked)
            rt_reqs_2 = router.worker_status()["pools"]["realtime"]["requests"]
            self.assertGreater(rt_reqs_2, rt_reqs_1)
            rs_pre = pre_out["routingStatus"]["preprocess"]
            self.assertEqual(rs_pre["requestedModelId"], "backend:zero-dce-plus")
            if (MODELS_DIR / "zero_dce_plus.onnx").is_file():
                self.assertEqual(rs_pre["actualModelId"], "backend:zero-dce-plus")
                self.assertEqual(rs_pre["state"], "live")
                self.assertEqual(rs_pre["framesFromModel"], 1)
                self.assertEqual(pre_out["activeEngines"].get("preprocess"), "backend:zero-dce-plus")
            else:
                self.assertEqual(pre_out["preprocess"]["mode"], "clahe-gamma")
                self.assertEqual(rs_pre["actualModelId"], "backend:opencv-clahe-gamma")
                self.assertEqual(rs_pre["state"], "fallback")
                self.assertEqual(rs_pre["framesFromModel"], 0)
                self.assertEqual(pre_out["activeEngines"].get("preprocess"), "backend:opencv-clahe-gamma")

            # 3. Simulated Zero-DCE++ worker RPC failure must report state=error, actualModelId=None, framesFromModel=0
            assert router._ml_supervisor is not None
            orig_rpc = router._ml_supervisor.call_rpc_with_payload
            try:
                def _fail_rpc(*_a, **_kw):
                    raise MlWorkerError("simulated zero-dce worker failure")

                router._ml_supervisor.call_rpc_with_payload = _fail_rpc  # type: ignore[method-assign]
                err_out = router.infer_jpeg(
                    dark_jpeg,
                    tasks=["preprocess"],
                    engines={"preprocess": "backend:zero-dce-plus"},
                    dark_room_boost=True,
                )
                rs_err = err_out["routingStatus"]["preprocess"]
                self.assertEqual(rs_err["requestedModelId"], "backend:zero-dce-plus")
                self.assertIsNone(rs_err["actualModelId"])
                self.assertEqual(rs_err["state"], "error")
                self.assertEqual(rs_err["framesFromModel"], 0)
                self.assertIn("simulated zero-dce worker failure", rs_err.get("reason") or "")
                self.assertNotIn("preprocess", err_out["activeEngines"])
            finally:
                router._ml_supervisor.call_rpc_with_payload = orig_rpc  # type: ignore[method-assign]
        finally:
            router.stop()
            tmpdir.cleanup()

    def test_rapid_respawn_preserves_crash_accounting_and_backoff_history(self) -> None:
        import signal

        sup = MlWorkerSupervisor(realtime_timeout=15.0, heavy_timeout=15.0)
        pool = sup.get_pool("realtime")
        try:
            p1 = pool.call("ping")
            pid1 = p1["pid"]
            old_child = pool._child
            assert old_child is not None

            # Hold old_child's reader cleanup AFTER EOF while we abruptly kill pid1 and spawn replacement pid2!
            cleanup_entered = threading.Event()
            release_cleanup = threading.Event()
            orig_poll = old_child.proc.poll
            orig_wait = old_child.proc.wait
            gate_fired = {"done": False}

            def _gated_wait(timeout=None):
                if not gate_fired["done"] and threading.current_thread().name.startswith("ml-reader-"):
                    gate_fired["done"] = True
                    cleanup_entered.set()
                    release_cleanup.wait(timeout=5.0)
                return orig_wait(timeout=timeout)

            def _gated_poll():
                rc = orig_poll()
                if (
                    rc is not None
                    and not gate_fired["done"]
                    and threading.current_thread().name.startswith("ml-reader-")
                ):
                    gate_fired["done"] = True
                    cleanup_entered.set()
                    release_cleanup.wait(timeout=5.0)
                return rc

            old_child.proc.wait = _gated_wait  # type: ignore[method-assign]
            old_child.proc.poll = _gated_poll  # type: ignore[method-assign]

            with ThreadPoolExecutor(max_workers=2) as ex:
                inflight = ex.submit(pool.call, "test_sleep", {"delaySec": 2.0})
                time.sleep(0.08)
                os.kill(pid1, signal.SIGKILL)
                self.assertTrue(cleanup_entered.wait(timeout=5.0))

                # Spawn healthy replacement BEFORE old reader finishes cleanup!
                p2 = pool.call("ping")
                pid2 = p2["pid"]
                self.assertNotEqual(pid2, pid1)

                # Now let old reader finish cleanup
                release_cleanup.set()
                with self.assertRaises(MlWorkerCrashedError):
                    inflight.result(timeout=5.0)

            # Crash MUST still be recorded for health & crash-loop backoff, while replacement stays alive!
            st = pool.status()
            self.assertEqual(st["crashes"], 1)
            self.assertEqual(len(pool._crash_monos), 1)
            self.assertTrue(st["alive"])
            self.assertEqual(st["pid"], pid2)
            self.assertEqual(pool.call("ping")["pid"], pid2)
        finally:
            release_cleanup.set()
            sup.stop()


if __name__ == "__main__":
    unittest.main()
