"""Unit & security tests for Phase 3 POST /api/projects/spawn standalone repo spawner."""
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

from server import create_server


class ProjectSpawnEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        self.spawn_parent = self.root / "workspace"
        self.spawn_parent.mkdir(parents=True, exist_ok=True)

        self.server, self.ingest, self.router, self.shutdown = create_server(
            host="127.0.0.1",
            port=0,
            srt_port=9720,
            settings_port=8772,
            ws_port=0,
            vmc_port=0,
            phone_state_path=self.root / "tracker-phone.json",
            profiles_path=self.root / "tracker-profiles.json",
            projects_path=self.root / "tracker-projects.json",
            spawn_parent_dir=self.spawn_parent,
            allow_usb=False,
            enable_srt=False,
            enable_ws=False,
            enable_vmc=False,
        )
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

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
    ) -> tuple[int, dict]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=35.0)
        try:
            hdrs = dict(headers or {})
            raw = None
            if body is not None:
                hdrs.setdefault("Content-Type", "application/json")
                raw = json.dumps(body).encode("utf-8")
            conn.request(method, path, body=raw, headers=hdrs)
            resp = conn.getresponse()
            data = resp.read()
            return resp.status, json.loads(data.decode("utf-8")) if data else {}
        finally:
            conn.close()

    def test_spawn_requires_strict_loopback_origin_and_csrf_header(self) -> None:
        # External origin rejected
        st, _ = self._req(
            "POST",
            "/api/projects/spawn",
            {"slug": "evil-app"},
            headers={"Origin": "https://evil.example", "X-SpatialTracker": "control"},
        )
        self.assertEqual(st, 403)

        # Wildcard vercel origin rejected
        st, _ = self._req(
            "POST",
            "/api/projects/spawn",
            {"slug": "evil-vercel"},
            headers={"Origin": "https://attacker.vercel.app", "X-SpatialTracker": "control"},
        )
        self.assertEqual(st, 403)

        # Loopback missing X-SpatialTracker: control rejected
        st, _ = self._req(
            "POST",
            "/api/projects/spawn",
            {"slug": "csrf-app"},
            headers={"Origin": "http://127.0.0.1:8770"},
        )
        self.assertEqual(st, 403)

    def test_spawn_rejects_invalid_and_traversal_slugs(self) -> None:
        for bad_slug in ("", "a", "../escape", "UPPER_CASE", "bad/slash"):
            st, data = self._req(
                "POST",
                "/api/projects/spawn",
                {"slug": bad_slug},
                headers={"Origin": "http://127.0.0.1:8770", "X-SpatialTracker": "control"},
            )
            self.assertEqual(st, 400, f"Expected 400 for slug={bad_slug!r}, got {data}")

    def test_spawn_blueprint_project_registers_and_guards_existing_directory(self) -> None:
        st, data = self._req(
            "POST",
            "/api/projects/spawn",
            {
                "slug": "table-zones-demo",
                "name": "Table Zones Demo",
                "blueprint": "tabletop-zones",
                "runtimeMode": "hybrid",
                "noGit": True,
                "noSymlink": True,
            },
            headers={"Origin": "http://127.0.0.1:8770", "X-SpatialTracker": "control"},
        )
        self.assertEqual(st, 200, data)
        self.assertTrue(data["ok"])
        self.assertEqual(data["projectId"], "table-zones-demo")
        self.assertEqual(data["blueprintId"], "tabletop-zones")

        repo_dir = self.spawn_parent / "table-zones-demo"
        self.assertTrue((repo_dir / "src" / "lib" / "runtime-mode.ts").is_file())
        defaults_doc = json.loads((repo_dir / "src" / "tracker-project.defaults.json").read_text("utf-8"))
        self.assertEqual(defaults_doc["productionModels"], {"hands": "browser:mediapipe-hands", "objects": None})
        self.assertEqual(len(defaults_doc["recipe"]["zones"]), 2)
        self.assertEqual(len(defaults_doc["recipe"]["routerGates"]), 1)

        # Auto-registered into Hub immediately
        st_get, proj_res = self._req("GET", "/api/projects/table-zones-demo")
        self.assertEqual(st_get, 200, proj_res)
        self.assertEqual(proj_res["project"]["id"], "table-zones-demo")
        self.assertEqual(proj_res["project"]["repoPath"], str(repo_dir.resolve()))

        # Spawning the same slug again returns 409 Conflict without clobbering
        st_dup, dup_res = self._req(
            "POST",
            "/api/projects/spawn",
            {"slug": "table-zones-demo", "noGit": True, "noSymlink": True},
            headers={"Origin": "http://127.0.0.1:8770", "X-SpatialTracker": "control"},
        )
        self.assertEqual(st_dup, 409, dup_res)
        self.assertTrue(dup_res.get("conflict"))

    def test_spawn_blocks_cli_flag_injection_and_register_strips_remote_repo_path(self) -> None:
        escaped = self.root / "pwned-outside"
        st, data = self._req(
            "POST",
            "/api/projects/spawn",
            {
                "slug": "safe-app",
                "name": f"--dir={escaped}",
                "description": "--force",
                "noGit": True,
                "noSymlink": True,
            },
            headers={"Origin": "http://127.0.0.1:8770", "X-SpatialTracker": "control"},
        )
        self.assertEqual(st, 200, data)
        self.assertFalse(escaped.exists(), "CLI arg injection must never write outside spawn_parent")
        self.assertTrue((self.spawn_parent / "safe-app" / "package.json").is_file())

        # Non-loopback origin cannot retarget repoPath/defaultsPath via /api/projects/register
        st_reg, reg_res = self._req(
            "POST",
            "/api/projects/register",
            {
                "id": "remote-app",
                "name": "Remote App",
                "categories": ["hands"],
                "repoPath": "/etc",
                "defaultsPath": "passwd",
            },
            headers={"Origin": "https://attacker.vercel.app"},
        )
        self.assertEqual(st_reg, 200, reg_res)
        self.assertIsNone(reg_res["project"].get("repoPath"))
        self.assertIsNone(reg_res["project"].get("defaultsPath"))


if __name__ == "__main__":
    unittest.main()
