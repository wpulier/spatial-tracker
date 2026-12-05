"""Unit tests for Phase 1 Project Context two-way defaults sync, CSRF guards & silent readout relay."""
from __future__ import annotations

import http.client
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest

SERVICE_DIR = Path(__file__).resolve().parent.parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from router.engine_router import compute_project_defaults_hash
from server import create_server


class ProjectSyncAndReadoutRelayTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        self.repo_dir = self.root / "sample-consumer-repo"
        (self.repo_dir / "src").mkdir(parents=True, exist_ok=True)
        self.defaults_file = self.repo_dir / "src" / "tracker-project.defaults.json"

        self.server, self.ingest, self.router, self.shutdown = create_server(
            host="127.0.0.1",
            port=0,
            srt_port=9720,
            settings_port=8772,
            ws_port=0,
            vmc_port=0,
            phone_state_path=self.root / "tracker-phone.json",
            profiles_path=self.root / "tracker-profiles.json",
            allow_usb=False,
            enable_srt=False,
            enable_ws=False,
            enable_vmc=False,
        )
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

        self.control_events: list[dict] = []
        self.router.add_control_listener(
            lambda raw: self.control_events.append(json.loads(raw) if isinstance(raw, str) else dict(raw))
        )

    def tearDown(self) -> None:
        self.shutdown()
        self.server.server_close()
        self.tmpdir.cleanup()

    def _req(
        self,
        method: str,
        path: str,
        body: dict | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], dict]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15.0)
        try:
            hdrs = dict(headers or {})
            raw = None
            if body is not None:
                hdrs.setdefault("Content-Type", "application/json")
                raw = json.dumps(body).encode("utf-8")
            conn.request(method, path, body=raw, headers=hdrs)
            resp = conn.getresponse()
            data = resp.read()
            parsed = json.loads(data.decode("utf-8")) if data else {}
            return resp.status, dict(resp.getheaders()), parsed
        finally:
            conn.close()

    def _register_sample_project(
        self,
        project_id: str = "demo-app",
        defaults_path: str = "src/tracker-project.defaults.json",
        bundled_hash: str | None = None,
        categories: list[str] | None = None,
        recommended_models: dict[str, str] | None = None,
        production_models: dict[str, str | None] | None = None,
    ) -> dict:
        payload = {
            "id": project_id,
            "name": "Demo Consumer App",
            "description": "Test project for two-way sync",
            "categories": categories if categories is not None else ["hands", "objects"],
            "recommendedModels": recommended_models
            if recommended_models is not None
            else {"hands": "backend:apple-vision-hands", "objects": "backend:yoloe-26s"},
            "productionModels": production_models
            if production_models is not None
            else {"hands": "browser:mediapipe-hands", "objects": None},
            "repoPath": str(self.repo_dir),
            "defaultsPath": defaults_path,
        }
        if bundled_hash is not None:
            payload["bundledHash"] = bundled_hash
        status, _, data = self._req("POST", "/api/projects/register", payload)
        self.assertEqual(status, 200, data)
        return data

    def test_ts_python_defaults_hash_exact_parity(self) -> None:
        vec = {
            "schemaVersion": "1.0",
            "id": "golden-app-defaults",
            "label": "Golden — Café",
            "projectId": "golden-app",
            "bundledHash": "fnv1a-ignored00",
            "categories": ["hands", "objects"],
            "modelOverrides": {
                "hands": "backend:apple-vision-hands",
                "objects": "backend:yoloe-26s",
            },
            "productionModels": {"hands": "browser:mediapipe-hands", "objects": None},
            "modelParamOverrides": {"hands": {"minConfidence": 0.68, "maxHands": 2.0}},
            "calibrationOverrides": {"minCutoffHz": 1.0, "betaSpeed": 0.05},
            "zoomCurvePreset": "precision",
        }
        # Exact cross-language vector computed by TS computeProjectDefaultsHash()
        self.assertEqual(compute_project_defaults_hash(vec), "fnv1a-c0136fd7")
        # Changing only bundledHash does not alter the fingerprint
        vec2 = dict(vec, bundledHash="fnv1a-99999999")
        self.assertEqual(compute_project_defaults_hash(vec2), "fnv1a-c0136fd7")

    def test_csrf_and_strict_loopback_origin_guards_on_disk_mutating_routes(self) -> None:
        self._register_sample_project("csrf-app")
        for endpoint in ("/api/projects/csrf-app/write-defaults", "/api/projects/csrf-app/reload-defaults"):
            # 1. Untrusted external origin is blocked even with X-SpatialTracker: control
            status, _, data = self._req(
                "POST",
                endpoint,
                {},
                headers={"Origin": "https://evil.example", "X-SpatialTracker": "control"},
            )
            self.assertEqual(status, 403, f"{endpoint} should reject evil origin: {data}")

            # 2. Wildcard *.vercel.app origin is ALSO blocked on disk-mutating control routes
            status, _, data = self._req(
                "POST",
                endpoint,
                {},
                headers={"Origin": "https://attacker-123.vercel.app", "X-SpatialTracker": "control"},
            )
            self.assertEqual(status, 403, f"{endpoint} must reject wildcard vercel origin: {data}")

            # 3. Loopback origin WITHOUT X-SpatialTracker: control header is rejected (CSRF)
            status, _, data = self._req(
                "POST",
                endpoint,
                {},
                headers={"Origin": "http://127.0.0.1:8770"},
            )
            self.assertEqual(status, 403, f"{endpoint} must require X-SpatialTracker header: {data}")

        # 4. Loopback origin WITH X-SpatialTracker: control succeeds
        status, _, data = self._req(
            "POST",
            "/api/projects/csrf-app/write-defaults",
            {},
            headers={"Origin": "http://127.0.0.1:8770", "X-SpatialTracker": "control"},
        )
        self.assertEqual(status, 200, data)
        self.assertTrue(data["ok"])

        # 5. Local CLI request (no Origin header) succeeds
        status, _, data = self._req("POST", "/api/projects/csrf-app/reload-defaults", {})
        self.assertEqual(status, 200, data)
        self.assertTrue(data["ok"])

    def test_path_containment_rejects_traversal_absolute_and_symlink_escapes(self) -> None:
        # Relative traversal escape
        self._register_sample_project("escape-rel", defaults_path="../escape.json")
        status, _, data = self._req("POST", "/api/projects/escape-rel/write-defaults", {})
        self.assertEqual(status, 400, data)
        self.assertFalse(data["ok"])

        # Absolute path outside repo
        outside = self.root / "outside.json"
        self._register_sample_project("escape-abs", defaults_path=str(outside))
        status, _, data = self._req("POST", "/api/projects/escape-abs/write-defaults", {})
        self.assertEqual(status, 400, data)
        self.assertFalse(outside.exists())

        # Symlink inside repo pointing outside repo
        outside_target = self.root / "symlink-target.json"
        outside_target.write_text('{"projectId":"escape-sym"}\n', encoding="utf-8")
        sym_path = self.repo_dir / "src" / "evil-link.json"
        sym_path.symlink_to(outside_target)
        self._register_sample_project("escape-sym", defaults_path="src/evil-link.json")
        status, _, data = self._req("POST", "/api/projects/escape-sym/write-defaults", {})
        self.assertEqual(status, 400, data)
        self.assertIn("escapes", str(data.get("error", "")).lower())

    def test_two_way_write_defaults_conflict_409_force_and_reload(self) -> None:
        # Seed disk defaults with an app-specific extra field ("zoomCurvePreset")
        initial_disk = {
            "schemaVersion": "1.0",
            "id": "demo-app-defaults",
            "projectId": "demo-app",
            "categories": ["hands", "objects"],
            "modelOverrides": {"hands": "backend:apple-vision-hands", "objects": "backend:yoloe-26s"},
            "productionModels": {"hands": "browser:mediapipe-hands", "objects": None},
            "zoomCurvePreset": "precision",
        }
        initial_hash = compute_project_defaults_hash(initial_disk)
        initial_disk["bundledHash"] = initial_hash
        self.defaults_file.write_text(json.dumps(initial_disk, indent=2) + "\n", encoding="utf-8")

        self._register_sample_project("demo-app", bundled_hash=initial_hash)

        # Update project in Studio (e.g. change hands model & productionModels)
        status, _, upd = self._req(
            "POST",
            "/api/projects/demo-app",
            {
                "modelOverrides": {"hands": "backend:wilor-mini", "objects": "backend:yoloe-26s"},
                "productionModels": {"hands": "browser:mediapipe-hands", "objects": None},
            },
        )
        self.assertEqual(status, 200, upd)

        # Clean Save to Repo with matching expectedBundledHash succeeds and preserves zoomCurvePreset
        self.control_events.clear()
        status, _, write_res = self._req(
            "POST",
            "/api/projects/demo-app/write-defaults",
            {"expectedBundledHash": initial_hash},
            headers={"Origin": "http://127.0.0.1:8770", "X-SpatialTracker": "control"},
        )
        self.assertEqual(status, 200, write_res)
        self.assertTrue(write_res["ok"])
        saved_hash = write_res["bundledHash"]
        self.assertNotEqual(saved_hash, initial_hash)

        on_disk = json.loads(self.defaults_file.read_text(encoding="utf-8"))
        self.assertEqual(on_disk["modelOverrides"]["hands"], "backend:wilor-mini")
        self.assertEqual(on_disk["productionModels"], {"hands": "browser:mediapipe-hands", "objects": None})
        self.assertEqual(on_disk["zoomCurvePreset"], "precision")
        self.assertEqual(on_disk["bundledHash"], saved_hash)
        self.assertEqual(compute_project_defaults_hash(on_disk), saved_hash)
        self.assertTrue(
            any(
                ev.get("type") == "project_defaults_synced" and ev.get("projectId") == "demo-app"
                for ev in self.control_events
            )
        )

        # Simulate a manual git edit on disk -> stale expectedBundledHash returns HTTP 409 Conflict!
        manual_disk = dict(on_disk)
        manual_disk["categories"] = ["hands", "pose"]
        manual_disk["modelOverrides"] = {"hands": "browser:mediapipe-hands", "pose": "backend:rtmw3d"}
        manual_disk["productionModels"] = {"hands": "browser:mediapipe-hands", "pose": "browser:mediapipe-holistic"}
        manual_hash = compute_project_defaults_hash(manual_disk)
        manual_disk["bundledHash"] = manual_hash
        self.defaults_file.write_text(json.dumps(manual_disk, indent=2) + "\n", encoding="utf-8")

        status, _, conflict_res = self._req(
            "POST",
            "/api/projects/demo-app/write-defaults",
            {"expectedBundledHash": saved_hash},
            headers={"Origin": "http://127.0.0.1:8770", "X-SpatialTracker": "control"},
        )
        self.assertEqual(status, 409, conflict_res)
        self.assertFalse(conflict_res["ok"])
        self.assertTrue(conflict_res["conflict"])
        self.assertEqual(conflict_res["diskBundledHash"], manual_hash)
        self.assertEqual(conflict_res["diskDefaults"]["categories"], ["hands", "pose"])

        # Disk was NOT clobbered
        still_on_disk = json.loads(self.defaults_file.read_text(encoding="utf-8"))
        self.assertEqual(still_on_disk["categories"], ["hands", "pose"])

        # Reload from Disk pulls manual edits cleanly into Hub state
        status, _, reload_res = self._req(
            "POST",
            "/api/projects/demo-app/reload-defaults",
            {},
            headers={"Origin": "http://127.0.0.1:8770", "X-SpatialTracker": "control"},
        )
        self.assertEqual(status, 200, reload_res)
        self.assertEqual(reload_res["bundledHash"], manual_hash)
        self.assertEqual(reload_res["project"]["categories"], ["hands", "pose"])
        self.assertEqual(reload_res["project"]["modelOverrides"]["pose"], "backend:rtmw3d")
        self.assertEqual(
            reload_res["project"]["productionModels"],
            {"hands": "browser:mediapipe-hands", "pose": "browser:mediapipe-holistic"},
        )

        # Force overwrite succeeds even with stale expectedBundledHash
        status, _, force_res = self._req(
            "POST",
            "/api/projects/demo-app/write-defaults",
            {"expectedBundledHash": "fnv1a-stale000", "force": True},
            headers={"Origin": "http://127.0.0.1:8770", "X-SpatialTracker": "control"},
        )
        self.assertEqual(status, 200, force_res)
        self.assertTrue(force_res["ok"])

    def test_register_project_deterministic_bundled_hash_reconciliation(self) -> None:
        # Initial registration with hash-v1
        self._register_sample_project(
            "reconcile-app",
            bundled_hash="fnv1a-00000001",
            categories=["hands", "objects"],
            recommended_models={"hands": "backend:apple-vision-hands", "objects": "backend:yoloe-26s"},
            production_models={"hands": "browser:mediapipe-hands", "objects": None},
        )
        # User customizes hands model in Studio
        status, _, _ = self._req(
            "POST",
            "/api/projects/reconcile-app",
            {"modelOverrides": {"hands": "backend:wilor-mini", "objects": "backend:yoloe-26s"}},
        )
        self.assertEqual(status, 200)

        # Re-register with SAME bundledHash preserves Studio override
        same_res = self._register_sample_project(
            "reconcile-app",
            bundled_hash="fnv1a-00000001",
            categories=["hands", "objects"],
            recommended_models={"hands": "backend:apple-vision-hands", "objects": "backend:yoloe-26s"},
        )
        self.assertEqual(same_res["project"]["modelOverrides"]["hands"], "backend:wilor-mini")

        # Re-register with NEW bundledHash cleanly adopts updated categories (dropping objects!) & productionModels
        new_res = self._register_sample_project(
            "reconcile-app",
            bundled_hash="fnv1a-00000002",
            categories=["hands", "face"],
            recommended_models={"hands": "browser:mediapipe-hands", "face": "browser:mediapipe-facemesh"},
            production_models={"hands": "browser:mediapipe-hands", "face": "browser:mediapipe-facemesh"},
        )
        proj = new_res["project"]
        self.assertEqual(proj["bundledHash"], "fnv1a-00000002")
        self.assertEqual(proj["categories"], ["hands", "face"])
        self.assertNotIn("objects", proj["categories"])
        self.assertEqual(proj["modelOverrides"]["hands"], "browser:mediapipe-hands")
        self.assertEqual(proj["productionModels"]["face"], "browser:mediapipe-facemesh")

    def test_silent_readout_relay_broadcasts_and_never_spams_hub_logs(self) -> None:
        _, _, logs_before = self._req("GET", "/api/logs")
        count_before = len(logs_before.get("entries", []))

        self.control_events.clear()
        status, _, post1 = self._req(
            "POST",
            "/api/projects/demo-app/readout",
            {"readout": {"id": "guided", "state": "running/capture", "verdict": "GREEN", "reason": "ok"}},
        )
        self.assertEqual(status, 200, post1)
        self.assertTrue(post1["ok"])
        self.assertTrue(post1["relayed"])

        # Immediate duplicate within 100ms is throttled (relayed=False), while verdict change relays immediately
        status, _, post2 = self._req(
            "POST",
            "/api/projects/demo-app/readout",
            {"readout": {"id": "guided", "state": "running/capture", "verdict": "GREEN", "reason": "ok"}},
        )
        self.assertEqual(status, 200)
        self.assertFalse(post2["relayed"])

        status, _, post3 = self._req(
            "POST",
            "/api/projects/demo-app/readout",
            {"readout": {"id": "guided", "state": "running/capture", "verdict": "YELLOW", "reason": "turned"}},
        )
        self.assertEqual(status, 200)
        self.assertTrue(post3["relayed"])

        readout_events = [ev for ev in self.control_events if ev.get("type") == "project_readout"]
        self.assertEqual(len(readout_events), 2)
        self.assertEqual(readout_events[-1]["readout"]["verdict"], "YELLOW")

        # GET returns the latest relayed readout
        status, _, get_res = self._req("GET", "/api/projects/demo-app/readout")
        self.assertEqual(status, 200)
        self.assertEqual(get_res["readout"]["verdict"], "YELLOW")
        self.assertEqual(get_res["readout"]["reason"], "turned")

        # Verify ZERO log spam in HubLogRing even after bad/good readout requests!
        self._req("POST", "/api/projects/demo-app/readout", {"invalid": True})
        _, _, logs_after = self._req("GET", "/api/logs")
        count_after = len(logs_after.get("entries", []))
        self.assertEqual(count_after, count_before, "Readout relay must remain 100% silent in hub.jsonl")


if __name__ == "__main__":
    unittest.main()
