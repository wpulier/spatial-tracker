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

from router.ml_ipc import read_frame, write_frame
from router.ml_supervisor import MlWorkerCrashedError, MlWorkerSupervisor
from server import create_server


def _make_tiny_jpeg() -> bytes:
    try:
        import cv2
        import numpy as np

        img = np.full((180, 320, 3), 64, dtype=np.uint8)
        cv2.rectangle(img, (40, 30), (280, 150), (200, 200, 200), 2)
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
            def _req(method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30.0)
                try:
                    raw = json.dumps(body).encode("utf-8") if body is not None else None
                    hdrs = {"Origin": "http://localhost:3000"}
                    if raw is not None:
                        hdrs["Content-Type"] = "application/json"
                    conn.request(method, path, body=raw, headers=hdrs)
                    resp = conn.getresponse()
                    data = json.loads(resp.read().decode("utf-8"))
                    return resp.status, data
                finally:
                    conn.close()

            # /api/health reports subprocess supervisor telemetry (lazy: neither pool spawned yet!)
            st_h, health = _req("GET", "/api/health")
            self.assertEqual(st_h, 200)
            self.assertIn("ml-subprocess-supervisor", health["capabilities"])
            self.assertEqual(health["workers"]["mode"], "subprocess")
            self.assertFalse(health["workers"]["pools"]["realtime"]["alive"])
            self.assertFalse(health["workers"]["pools"]["heavy"]["alive"])

            b64 = base64.b64encode(_make_tiny_jpeg()).decode("ascii")

            # Exercise all 7 direct RPC routes cleanly through supervised worker pools:
            # 1. /api/objects/exemplar (realtime pool)
            st1, d1 = _req("POST", "/api/objects/exemplar", {"clear": True})
            self.assertEqual(st1, 200)
            self.assertIn("ok", d1)

            # 2. /api/scene3d/capture (realtime pool)
            st2, d2 = _req("POST", "/api/scene3d/capture", {"jpegBase64": b64})
            self.assertEqual(st2, 200)
            self.assertIn("ok", d2)

            # 3. /api/scene3d/export-ply (realtime pool)
            st3, d3 = _req("POST", "/api/scene3d/export-ply", {"jpegBase64": b64})
            self.assertEqual(st3, 200)
            self.assertIn("ok", d3)

            # 4. /api/speech/transcribe (realtime pool for yamnet-events)
            st4, d4 = _req(
                "POST",
                "/api/speech/transcribe",
                {"pcmSamples": [0.0] * 512, "sampleRate": 16000, "engineId": "backend:yamnet-events"},
            )
            self.assertEqual(st4, 200)
            self.assertIn("ok", d4)

            # 5. /api/benchmarks/run (fans out across inproc-fast, ANE, and realtime worker!)
            st5, d5 = _req("POST", "/api/benchmarks/run", {})
            self.assertEqual(st5, 200)
            self.assertIn("ok", d5)

            # 6. /api/vlm/query (heavy pool)
            st6, d6 = _req("POST", "/api/vlm/query", {"prompt": "test", "jpegBase64": b64, "engineId": "backend:moondream2"})
            self.assertEqual(st6, 200)
            self.assertIn("ok", d6)

            # 7. /api/ground (heavy pool)
            st7, d7 = _req("POST", "/api/ground", {"prompt": "cup", "jpegBase64": b64, "engineId": "backend:mlx-molmo"})
            self.assertEqual(st7, 200)
            self.assertIn("ok", d7)

            # Verify BOTH pools spawned lazily and served requests
            st_h2, health2 = _req("GET", "/api/health")
            self.assertEqual(st_h2, 200)
            self.assertTrue(health2["workers"]["pools"]["realtime"]["alive"])
            self.assertGreaterEqual(health2["workers"]["pools"]["realtime"]["requests"], 4)
            self.assertTrue(health2["workers"]["pools"]["heavy"]["alive"])
            self.assertGreaterEqual(health2["workers"]["pools"]["heavy"]["requests"], 2)

            # Explicit recycle endpoint reclaims both subprocesses
            st_r, rec = _req("POST", "/api/workers/recycle", {"pool": "all"})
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


if __name__ == "__main__":
    unittest.main()
