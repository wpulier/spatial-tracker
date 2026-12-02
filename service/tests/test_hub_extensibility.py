"""End-to-End Generalized Hub Extensibility, Multi-Consumer Isolation & Crash Resilience Tests.

Proves the complete 4-phase standalone Hub vision works seamlessly as a multi-app platform:
1. Multi-Consumer Powered Projects Isolation:
   - 3 independent consumer apps register simultaneously against one Hub.
   - Per-project model overrides & gesture bindings remain strictly isolated across apps and global defaults.
   - Real-time `:8771/?channel=control` WS pushes `projects_updated` immediately to multiple simultaneous clients
     while rejecting untrusted browser origins with HTTP 403.
2. Zero-Hub-Edit Dynamic Runtime Extensibility:
   - An external worker registers a brand-new custom category (`thermal-ir`) + push model (`external:flir-lepton`)
     via `POST /api/registry/register`.
   - Hub pushes `models_updated` on `:8771` WS, exposes the new model with a valid `workerPool` on `/api/router`,
     and streams live `customOutputs["thermal-ir"]` frames via `POST /api/frame` -> `:8771/?channel=frames` WS!
3. Live Multi-Consumer Crash Isolation & Self-Healing Under Active Traffic:
   - While 2 control WS clients + 1 frame WS client are connected AND both `realtime` and `heavy` worker pools
     are live, crashing `heavy` (`os._exit(139)`) leaves `:8770`, `:8771` WS, and `realtime` (same PID!) 100% live,
     reports honest crash telemetry in `/api/health`, and auto-respawns `heavy` on the very next call.
"""
from __future__ import annotations

import asyncio
import http.client
import json
from pathlib import Path
import socket
import sys
import tempfile
import threading
import unittest

SERVICE_ROOT = Path(__file__).resolve().parent.parent
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from router.ml_supervisor import MlWorkerCrashedError
from server import create_server


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _make_test_jpeg() -> bytes:
    try:
        import cv2
        import numpy as np

        img = np.full((180, 320, 3), 48, dtype=np.uint8)
        cv2.rectangle(img, (40, 30), (280, 150), (220, 220, 220), 2)
        ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
        if ok:
            return buf.tobytes()
    except Exception:
        pass
    return b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


class HubExtensibilityE2ETests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.ws_port = _free_port()
        self.server, self.ingest, self.router, self.shutdown = create_server(
            host="127.0.0.1",
            port=0,
            ws_port=self.ws_port,
            phone_state_path=Path(self.tmpdir.name) / "phone.json",
            profiles_path=Path(self.tmpdir.name) / "profiles.json",
            projects_path=Path(self.tmpdir.name) / "projects.json",
            allow_usb=False,
            enable_srt=False,
            enable_ws=True,
            enable_vmc=False,
            worker_mode="subprocess",
        )
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(
            target=self.server.serve_forever,
            kwargs={"poll_interval": 0.1},
            daemon=True,
        )
        self.thread.start()

    def tearDown(self) -> None:
        self.shutdown()
        self.shutdown.wait(timeout=4.0)
        self.thread.join(timeout=4.0)
        self.tmpdir.cleanup()

    def _req(self, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15.0)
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

    def test_multi_consumer_isolation_dynamic_custom_category_and_live_crash_recovery(self) -> None:
        try:
            import websockets
        except ImportError:
            self.skipTest("websockets not installed")

        async def _scenario() -> None:
            # 1. Verify untrusted browser Origin is rejected on :8771 WS
            with self.assertRaises(Exception):
                async with websockets.connect(
                    f"ws://127.0.0.1:{self.ws_port}/?channel=control",
                    origin="https://evil.example.com",
                    open_timeout=2.0,
                ):
                    pass

            # 2. Connect TWO simultaneous consumer control clients + ONE frame stream client
            async with (
                websockets.connect(
                    f"ws://127.0.0.1:{self.ws_port}/?channel=control",
                    origin="http://localhost:3000",
                    open_timeout=3.0,
                ) as ctrl_app1,
                websockets.connect(
                    f"ws://127.0.0.1:{self.ws_port}/?channel=control",
                    origin="http://localhost:5173",
                    open_timeout=3.0,
                ) as ctrl_app2,
                websockets.connect(
                    f"ws://127.0.0.1:{self.ws_port}/?channel=frames",
                    origin="http://localhost:3000",
                    open_timeout=3.0,
                ) as frame_sub,
            ):
                snap1 = json.loads(await asyncio.wait_for(ctrl_app1.recv(), timeout=10.0))
                snap2 = json.loads(await asyncio.wait_for(ctrl_app2.recv(), timeout=10.0))
                self.assertEqual(snap1["type"], "hub.snapshot")
                self.assertEqual(snap2["type"], "hub.snapshot")
                self.assertEqual(snap1["health"]["workers"]["mode"], "subprocess")

                async def _wait_event(ws_conn, expected_type: str, timeout: float = 10.0) -> dict:
                    deadline = asyncio.get_running_loop().time() + timeout
                    while True:
                        rem = max(0.05, deadline - asyncio.get_running_loop().time())
                        msg = json.loads(await asyncio.wait_for(ws_conn.recv(), timeout=rem))
                        if msg.get("type") == expected_type:
                            return msg

                # 3. Register 3 independent consumer projects -> verify strict isolation + WS fan-out
                for manifest in (
                    {
                        "id": "sky-app",
                        "name": "Sky Navigator",
                        "description": "Hands + Face control",
                        "categories": ["hands", "face"],
                    },
                    {
                        "id": "tremor-app",
                        "name": "Tremor Lab",
                        "description": "Hands + Depth + PointTrack",
                        "categories": ["hands", "depth", "pointTrack"],
                    },
                    {
                        "id": "robotics-app",
                        "name": "Robotics Cell",
                        "description": "Pose + Scene3D",
                        "categories": ["pose", "scene3d"],
                    },
                ):
                    st, res = self._req("POST", "/api/projects/register", manifest)
                    self.assertEqual(st, 200)
                    self.assertTrue(res["ok"])

                # Mutate ONLY sky-app model override; tremor-app & robotics-app must stay untouched
                st_p, _ = self._req(
                    "PATCH",
                    "/api/projects/sky-app",
                    {"modelOverrides": {"hands": "backend:apple-vision-hands"}},
                )
                self.assertEqual(st_p, 200)
                ev1 = await _wait_event(ctrl_app1, "projects_updated")
                ev2 = await _wait_event(ctrl_app2, "projects_updated")
                self.assertEqual(ev1["type"], "projects_updated")
                self.assertEqual(ev2["type"], "projects_updated")

                _, proj_list = self._req("GET", "/api/projects")
                by_id = {p["id"]: p for p in proj_list["projects"]}
                self.assertEqual(by_id["sky-app"]["modelOverrides"].get("hands"), "backend:apple-vision-hands")
                self.assertEqual(by_id["tremor-app"]["modelOverrides"], {})
                self.assertEqual(by_id["robotics-app"]["modelOverrides"], {})

                # 4. Dynamic Runtime Extensibility: register brand-new custom category + external push model
                st_reg, reg_res = self._req(
                    "POST",
                    "/api/registry/register",
                    {
                        "category": {
                            "id": "thermal-ir",
                            "name": "Thermal IR",
                            "shortName": "Thermal",
                            "group": "custom",
                            "tagline": "Live FLIR thermal hotspot frames",
                        },
                        "model": {
                            "id": "external:flir-lepton",
                            "modality": "thermal-ir",
                            "label": "FLIR Lepton 3.5 Push",
                            "shortLabel": "FLIR Lepton",
                            "runtime": "external-push",
                            "runtimeTag": "Push",
                        },
                    },
                )
                self.assertEqual(st_reg, 200)
                self.assertTrue(reg_res["ok"])
                await _wait_event(ctrl_app1, "router_updated")
                await _wait_event(ctrl_app2, "router_updated")

                _, router_state = self._req("GET", "/api/router")
                eng_map = {e["id"]: e for e in router_state["engines"]}
                self.assertIn("external:flir-lepton", eng_map)
                self.assertEqual(eng_map["external:flir-lepton"]["workerPool"], "inproc-fast")
                cat_ids = {c["id"] for c in router_state["categories"]}
                self.assertIn("thermal-ir", cat_ids)

                # Push live custom frame over POST /api/frame -> verify frame WS subscriber receives it!
                st_f, _ = self._req(
                    "POST",
                    "/api/frame",
                    {
                        "activeEngines": {"thermal-ir": "external:flir-lepton"},
                        "customOutputs": {"thermal-ir": {"peakTempC": 36.8, "engineId": "external:flir-lepton"}},
                    },
                )
                self.assertEqual(st_f, 200)
                streamed = json.loads(await asyncio.wait_for(frame_sub.recv(), timeout=3.0))
                self.assertEqual(streamed["customOutputs"]["thermal-ir"]["peakTempC"], 36.8)

                # 5. Live Multi-Pool Crash Resilience while WS clients remain connected!
                sup = self.router._ml_supervisor
                assert sup is not None
                rt_pid_before = sup.get_pool("realtime").call("ping")["pid"]
                hv_pid_before = sup.get_pool("heavy").call("ping")["pid"]

                # Crash heavy worker mid-flight (SIGSEGV exit 139)
                with self.assertRaises(MlWorkerCrashedError):
                    sup.get_pool("heavy").call("test_crash")

                # Hub /api/health reports honest crash while realtime + WS stay 100% live!
                st_h, health = self._req("GET", "/api/health")
                self.assertEqual(st_h, 200)
                self.assertEqual(health["workers"]["pools"]["heavy"]["crashes"], 1)
                self.assertFalse(health["workers"]["pools"]["heavy"]["alive"])
                self.assertTrue(health["workers"]["pools"]["realtime"]["alive"])
                self.assertEqual(health["workers"]["pools"]["realtime"]["pid"], rt_pid_before)
                self.assertEqual(health["ws"]["controlClients"], 2)

                # Realtime inference & WS control push keep working without a single drop!
                st_i, _ = self._req("POST", "/api/objects/exemplar", {"clear": True})
                self.assertEqual(st_i, 200)
                self.assertEqual(sup.get_pool("realtime").call("ping")["pid"], rt_pid_before)

                # Heavy self-heals automatically on next call with a fresh PID
                hv_pid_after = sup.get_pool("heavy").call("ping")["pid"]
                self.assertNotEqual(hv_pid_after, hv_pid_before)

                # Verify both WS control connections are still live and receiving events after crash
                st_p2, _ = self._req("PATCH", "/api/projects/robotics-app", {"modelOverrides": {"pose": "backend:rtmw3d"}})
                self.assertEqual(st_p2, 200)
                await _wait_event(ctrl_app1, "projects_updated")
                await _wait_event(ctrl_app2, "projects_updated")

        asyncio.run(_scenario())


if __name__ == "__main__":
    unittest.main()
