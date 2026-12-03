"""Platform Extensibility Tests: Hub Camera Room Signaling, Workspace Project Metadata & Upstream Proposals Inbox."""
from __future__ import annotations

import http.client
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest

SERVICE_ROOT = Path(__file__).resolve().parent.parent
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from server import create_server


class PlatformExtensibilityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        base = Path(self.tmpdir.name)
        self.server, self.ingest, self.router, self.shutdown = create_server(
            host="127.0.0.1",
            port=0,
            phone_state_path=base / "phone.json",
            profiles_path=base / "profiles.json",
            projects_path=base / "projects.json",
            proposals_dir=base / "proposals",
            enable_srt=False,
            enable_ws=False,
            enable_vmc=False,
            worker_mode="inproc",
            log_dir=base / "logs",
        )
        self.port = int(self.server.server_address[1])
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.shutdown()
        self.shutdown.wait(timeout=3.0)
        self.thread.join(timeout=3.0)
        self.tmpdir.cleanup()

    def _req(self, method: str, path: str, payload: dict | None = None) -> tuple[int, dict]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5.0)
        try:
            body = json.dumps(payload).encode("utf-8") if payload is not None else None
            headers = {"Content-Type": "application/json"} if body is not None else {}
            conn.request(method, path, body=body, headers=headers)
            res = conn.getresponse()
            raw = res.read().decode("utf-8")
            return res.status, json.loads(raw) if raw else {}
        finally:
            conn.close()

    def test_camera_room_signaling_lifecycle(self) -> None:
        st, created = self._req("POST", "/api/camera-room", {"action": "create"})
        self.assertEqual(st, 200)
        self.assertTrue(created.get("ok"))
        code = created["room"]["roomCode"]
        self.assertEqual(len(code), 6)

        st, fetched = self._req("GET", f"/api/camera-room?room={code}")
        self.assertEqual(st, 200)
        self.assertEqual(fetched["room"]["roomCode"], code)

        st, offered = self._req(
            "POST",
            "/api/camera-room",
            {
                "action": "offer",
                "roomCode": code,
                "senderId": "iphone-01",
                "senderLabel": "iPhone Rear",
                "offerSdp": "v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\ns=offer\r\n",
            },
        )
        self.assertEqual(st, 200)
        self.assertEqual(offered["room"]["senderId"], "iphone-01")

        st, answered = self._req(
            "POST",
            "/api/camera-room",
            {
                "action": "answer",
                "roomCode": code,
                "answerSdp": "v=0\r\no=- 99999 2 IN IP4 127.0.0.1\r\ns=answer\r\n",
            },
        )
        self.assertEqual(st, 200)
        self.assertIn("s=answer", answered["room"]["answerSdp"])

        st, cand = self._req(
            "POST",
            "/api/camera-room",
            {
                "action": "candidate",
                "roomCode": code,
                "role": "sender",
                "candidates": [{"candidate": "candidate:1 1 udp 2122260223 192.168.1.2 50000 typ host"}],
            },
        )
        self.assertEqual(st, 200)
        self.assertEqual(len(cand["room"]["senderCandidates"]), 1)

        st, reset = self._req("POST", "/api/camera-room", {"action": "reset", "roomCode": code})
        self.assertEqual(st, 200)
        self.assertIsNone(reset["room"]["offerSdp"])
        self.assertEqual(reset["room"]["senderCandidates"], [])

    def test_project_registration_preserves_workspace_metadata_and_overrides(self) -> None:
        st, reg = self._req(
            "POST",
            "/api/projects/register",
            {
                "id": "mocap-bench",
                "name": "Mocap Bench",
                "description": "Hands + 3D Pose starter",
                "url": "http://127.0.0.1:5179/",
                "categories": ["hands", "pose"],
                "recommendedModels": {"pose": "backend:apple-vision-body3d"},
                "actions": [],
                "repoPath": "/tmp/mocap-bench",
                "defaultsPath": "src/tracker-project.defaults.json",
                "qaDir": "qa",
                "surfaces": ["main"],
            },
        )
        self.assertEqual(st, 200)
        self.assertTrue(reg.get("ok"))
        proj = reg["project"]
        self.assertEqual(proj["repoPath"], "/tmp/mocap-bench")
        self.assertEqual(proj["defaultsPath"], "src/tracker-project.defaults.json")
        self.assertEqual(proj["qaDir"], "qa")
        self.assertEqual(proj["surfaces"], ["main"])

        # User overrides pose model via PATCH /api/projects/<id>
        st_p, patched = self._req(
            "PATCH",
            "/api/projects/mocap-bench",
            {"modelOverrides": {"pose": "backend:rtmw3d"}},
        )
        self.assertEqual(st_p, 200)
        self.assertEqual(patched["project"]["modelOverrides"]["pose"], "backend:rtmw3d")

        # Re-registering preserves user model override while keeping workspace metadata
        st2, reg2 = self._req(
            "POST",
            "/api/projects/register",
            {
                "id": "mocap-bench",
                "name": "Mocap Bench",
                "description": "Hands + 3D Pose starter",
                "url": "http://127.0.0.1:5179/",
                "categories": ["hands", "pose"],
                "recommendedModels": {"pose": "backend:apple-vision-body3d"},
                "actions": [],
                "repoPath": "/tmp/mocap-bench",
                "defaultsPath": "src/tracker-project.defaults.json",
                "qaDir": "qa",
                "surfaces": ["main", "replay"],
            },
        )
        self.assertEqual(st2, 200)
        self.assertEqual(reg2["project"]["modelOverrides"]["pose"], "backend:rtmw3d")
        self.assertEqual(reg2["project"]["surfaces"], ["main", "replay"])

    def test_upstream_proposals_inbox_crud_validation_and_patch_guard(self) -> None:
        # Reject invalid kind
        st_bad, _ = self._req(
            "POST",
            "/api/proposals",
            {"kind": "invalid-kind", "title": "Nope", "sourceProject": "demo"},
        )
        self.assertEqual(st_bad, 400)

        # Reject new-model missing proposedModelId
        st_bad2, _ = self._req(
            "POST",
            "/api/proposals",
            {
                "kind": "new-model",
                "title": "Add fast 3D pose model",
                "sourceProject": "demo",
                "payload": {"category": "pose"},
            },
        )
        self.assertEqual(st_bad2, 400)

        # Create valid new-model proposal
        st_ok, created = self._req(
            "POST",
            "/api/proposals",
            {
                "kind": "new-model",
                "title": "Add fast sports pose estimator",
                "sourceProject": "demo-app",
                "summary": "Tracks fast arm swings at 60fps on CoreML.",
                "payload": {
                    "proposedModelId": "backend:fast-swing-pose",
                    "category": "pose",
                    "runtime": "coreml",
                    "workerPool": "worker-onnx",
                    "dimensionSupport": {"pose:biomechanics": "native"},
                },
            },
        )
        self.assertEqual(st_ok, 201)
        pid = created["proposal"]["id"]
        self.assertEqual(created["proposal"]["status"], "open")

        # List with filter
        st_list, listed = self._req("GET", "/api/proposals?project=demo-app&kind=new-model")
        self.assertEqual(st_list, 200)
        self.assertEqual(listed["count"], 1)
        self.assertEqual(listed["proposals"][0]["id"], pid)

        # Path-traversal guard
        st_trav, _ = self._req("GET", "/api/proposals/..%2Fprojects")
        self.assertEqual(st_trav, 404)

        # Strict Hub invariant: PATCH stays 405 on /api/proposals/*
        st_patch, _ = self._req("PATCH", f"/api/proposals/{pid}", {"status": "triaged"})
        self.assertEqual(st_patch, 405)

        # Update via POST /api/proposals/<id>
        st_upd, updated = self._req(
            "POST",
            f"/api/proposals/{pid}",
            {
                "status": "shipped",
                "trackerPr": "https://github.com/wpulier/spatial-tracker/pull/99",
                "note": "Benchmarked in Gym and merged.",
                "by": "tracker-maintainer",
            },
        )
        self.assertEqual(st_upd, 200)
        self.assertEqual(updated["proposal"]["status"], "shipped")
        self.assertEqual(len(updated["proposal"]["triage"]["notes"]), 1)


if __name__ == "__main__":
    unittest.main()
