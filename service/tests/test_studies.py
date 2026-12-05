"""QA studies: footage recorded into a study, its gold status, the blind gold pass and the growing pages.

Walks one clip through the hub API in a throwaway vault: record → INCOMPLETE → labels drafted →
confirmed and locked → promoted (VALID) → experiment logged → labels edited behind the hub's back
(INVALID). At each step the Python status (hub, pages) must match the Node status (scoring tools).
"""
from __future__ import annotations

import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest

SERVICE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SERVICE_DIR.parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from blackmagic import TrackerBlackmagicIngest
from datasets.clip_status import clip_status
from datasets.rubric import evaluate_rubric
from datasets.studies import create_study, study_dir
from datasets.vault import DatasetVault
from router.engine_router import PerceptionRouter
from server import TrackerThreadingServer, make_handler

from test_datasets import _make_synthetic_mp4

RESOLVER = REPO_ROOT / "scripts" / "lib" / "vault-resolver.mjs"
NODE_STATUS_JS = (
    f"import {{ resolveDatasetRef, computeClipStatus }} from {json.dumps(str(RESOLVER))};"
    "const r = resolveDatasetRef(process.argv[1], { vaultDir: process.argv[2] });"
    "console.log(JSON.stringify({ ...computeClipStatus(r), study: r.study }));"
)


def node_status(vault_dir: Path, clip_id: str) -> dict:
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", NODE_STATUS_JS, clip_id, str(vault_dir)],
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    if proc.returncode != 0:
        raise AssertionError(proc.stderr)
    return json.loads(proc.stdout)


def multipart(fields: list[tuple[str, str, str, bytes]]) -> tuple[bytes, str]:
    boundary = "----StudyBoundary7"
    parts = [
        f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{fn}"\r\nContent-Type: {ct}\r\n\r\n'.encode() + data
        for name, fn, ct, data in fields
    ]
    return b"\r\n".join(parts) + f"\r\n--{boundary}--\r\n".encode(), f"multipart/form-data; boundary={boundary}"


class TestQaStudies(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.vault_dir = Path(self._tmp.name) / "datasets"
        self.vault = DatasetVault(self.vault_dir)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _serve(self):
        ingest = TrackerBlackmagicIngest(srt_port=0, settings_port=0, phone_state_path=Path(self._tmp.name) / "phone.json")
        router = PerceptionRouter(worker_mode="inproc")
        srv = TrackerThreadingServer(("127.0.0.1", 0), make_handler(ingest, router, port=0, datasets_dir=self.vault_dir))
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        return srv.server_address[1]

    def _call(self, port: int, method: str, path: str, body: object | None = None, raw: bytes | None = None, ctype: str = "application/json"):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        conn.request(method, path, body=data, headers={"Content-Type": ctype} if data is not None else {})
        resp = conn.getresponse()
        payload = resp.read()
        headers = dict(resp.getheaders())
        conn.close()
        return resp.status, payload, headers

    def _json(self, port: int, method: str, path: str, body: object | None = None) -> dict:
        status, payload, _ = self._call(port, method, path, body)
        out = json.loads(payload.decode())
        out["_status"] = status
        return out

    def assert_same_status(self, clip_id: str, d: Path, stage: str, expect: str) -> dict:
        py = clip_status(d, stage)
        js = node_status(self.vault_dir, clip_id)
        self.assertEqual(py["status"], expect, py["reasons"])
        self.assertEqual(js["status"], expect, js["reasons"])
        self.assertEqual(py["reasons"], js["reasons"])
        self.assertEqual(py["labelsSha256"], js["labelsSha256"])
        self.assertEqual(py["labelsLocked"], js["labelsLocked"])
        self.assertEqual(py["goldBy"], js["goldBy"])
        self.assertEqual(py["notes"], js["notes"])
        return py

    def test_study_clip_walks_from_recording_to_gold_and_back_to_invalid(self) -> None:
        clip = Path(self._tmp.name) / "take.mp4"
        if not _make_synthetic_mp4(clip, duration_sec=3.0, fps=15):
            self.skipTest("ffmpeg unavailable")
        port = self._serve()

        created = self._json(
            port,
            "POST",
            "/api/studies",
            {
                "projectId": "telescope",
                "surface": "motor",
                "id": "select-dismiss",
                "title": "Nail select and dismiss",
                "question": "Does a deliberate pinch select every time, and does nothing else?",
                "approaches": [{"label": "Current defaults"}, {"label": "Longer dismiss hold", "change": "settings"}],
                "labels": {"kinds": ["select", "dismiss"]},
                "requests": [{"ask": "20 s at the desk: 2 selects, 1 dismiss", "expectedCounts": {"select": 2, "dismiss": 1}}],
                "by": "test-agent",
            },
        )
        self.assertEqual(created["_status"], 201, created)
        listed = self._json(port, "GET", "/api/studies?projectId=telescope&surface=motor")
        self.assertEqual(len(listed["studies"]), 1)
        self.assertEqual(listed["studies"][0]["openRequests"][0]["id"], "r1")

        # Record into the study (what the app's Record button sends).
        meta = {
            "title": "desk take",
            "origin": "app-capture",
            "projectId": "telescope",
            "surface": "motor",
            "study": "select-dismiss",
            "studyRequest": "r1",
            "mirrorX": True,
        }
        trace = b'{"seq":1,"tMs":0,"gesture":"idle"}\n'
        body, ctype = multipart(
            [
                ("meta", "session_meta.json", "application/json", json.dumps(meta).encode()),
                ("raw", "raw.mp4", "video/mp4", clip.read_bytes()),
                ("overlay", "overlay.mp4", "video/mp4", clip.read_bytes()),
                ("live_trace", "live_trace.jsonl", "application/x-ndjson", trace),
            ]
        )
        status, payload, _ = self._call(port, "POST", "/api/datasets/ingest", raw=body, ctype=ctype)
        self.assertEqual(status, 201, payload)
        summary = json.loads(payload)["summary"]
        cid = summary["id"]
        sd = study_dir(self.vault_dir, "telescope", "motor", "select-dismiss")
        d = sd / "footage" / cid
        self.assertTrue((d / "raw.mp4").is_file(), "the recording lives in the study's footage folder")
        self.assertFalse((self.vault_dir / "untagged" / cid).exists())
        self.assertEqual(summary["clipStatus"]["status"], "INCOMPLETE")
        self.assertEqual(summary["study"], {"projectId": "telescope", "surface": "motor", "id": "select-dismiss"})
        st = self.assert_same_status(cid, d, "untagged", "INCOMPLETE")
        self.assertIn("no labels yet", st["reasons"])
        self.assertEqual(node_status(self.vault_dir, cid)["study"], {"projectId": "telescope", "surface": "motor", "id": "select-dismiss"})

        record = self._json(port, "GET", "/api/studies/telescope/motor/select-dismiss/record.json")
        self.assertEqual(record["requests"][0]["state"], "recorded")
        self.assertEqual(record["requests"][0]["clips"], [cid])
        for snap in (sd / "index.html", sd / "README.md", d / "clip.html", sd.parent / "index.html"):
            self.assertTrue(snap.is_file(), snap)
        self.assertIn("/label", (sd / "README.md").read_text())

        # An exploratory result logged before the labels are locked must not show anywhere.
        self._json(
            port,
            "POST",
            "/api/studies/telescope/motor/select-dismiss/log",
            {"event": "experiment", "approach": "current-defaults", "verdict": "NO_CHANGE", "clips": [{"id": cid, "status": "INCOMPLETE", "metrics": {"phantomDismisses": 7}}]},
        )
        for path in (
            "/api/studies/telescope/motor/select-dismiss/index.html",
            f"/api/studies/telescope/motor/select-dismiss/footage/{cid}/clip.html",
            "/api/studies/telescope/motor/select-dismiss/record.json",
        ):
            _, page, _ = self._call(port, "GET", path)
            self.assertNotIn(b"phantomDismisses", page, path)
        # The labelling page lives in the study's folder, beside the recording's page; the old address points there.
        folder = f"/api/studies/telescope/motor/select-dismiss/footage/{cid}/"
        old_status, _, old_headers = self._call(port, "GET", f"/api/datasets/{cid}/label")
        self.assertEqual(old_status, 302)
        self.assertEqual(old_headers.get("Location"), folder + "label.html")
        label_status, label_html, _ = self._call(port, "GET", folder + "label.html")
        self.assertEqual(label_status, 200)
        # The study page, the recording's page and its labelling page all link to each other.
        _, clip_html, _ = self._call(port, "GET", folder + "clip.html")
        _, study_html, _ = self._call(port, "GET", "/api/studies/telescope/motor/select-dismiss/index.html")
        self.assertIn(b'href="../../index.html"', label_html)
        self.assertIn(b'href="clip.html"', label_html)
        self.assertIn(b'href="../../index.html"', clip_html)
        self.assertIn(f'{folder}label.html"'.encode(), clip_html)
        self.assertIn(f'href="footage/{cid}/clip.html"'.encode(), study_html)
        self.assertIn(f'{folder}label.html"'.encode(), study_html)
        self.assertIn(b"Original video only", label_html)
        self.assertNotIn(b"overlay.mp4", label_html)
        self.assertNotIn(b"live_trace", label_html)
        self.assertIn(b'"expectedCounts": {"select": 2, "dismiss": 1}', label_html)

        # An agent drafts windows from the original video; still not gold.
        windows = [
            {"kind": "select", "startSec": 0.4, "endSec": 0.9},
            {"kind": "select", "startSec": 1.2, "endSec": 1.6},
            {"kind": "dismiss", "startSec": 2.0, "endSec": 2.6},
        ]
        draft = {"draftedFrom": ["raw.mp4"], "durationSec": 3.0, "scriptedCounts": {"select": 2, "dismiss": 1}, "windows": [{**w, "confirmed": False} for w in windows]}
        res = self._json(port, "POST", f"/api/datasets/{cid}/events", draft)
        self.assertTrue(res["ok"], res)
        st = self.assert_same_status(cid, d, "untagged", "INCOMPLETE")
        self.assertIn("event windows aren't all confirmed by a person yet", st["reasons"])

        # An AI can't pass as a person: not as a bare agent name, and not as agent:<name> without a person's request.
        for who in ("claude", "agent:claude"):
            as_agent = {**draft, "confirmedBy": who, "windows": [{**w, "confirmed": True, "confirmedBy": who} for w in windows]}
            res = self._json(port, "POST", f"/api/datasets/{cid}/events", as_agent)
            self.assertFalse(res["summary"]["clipStatus"]["labelsLocked"], who)
            st = self.assert_same_status(cid, d, "untagged", "INCOMPLETE")
            self.assertIsNone(st["goldBy"])
        # An AI that checked every window because a named person asked it to: locked, and labelled as such.
        delegated = {**draft, "confirmedBy": "agent:claude", "delegatedBy": "Will", "windows": [{**w, "confirmed": True, "confirmedBy": "agent:claude"} for w in windows]}
        res = self._json(port, "POST", f"/api/datasets/{cid}/events", delegated)
        self.assertTrue(res["summary"]["clipStatus"]["labelsLocked"])
        st = self.assert_same_status(cid, d, "untagged", "INCOMPLETE")
        self.assertEqual(st["goldBy"], "agent")
        self.assertIn("gold checked by an AI (agent:claude) at Will's request, not by a person", st["notes"])
        self.assertTrue(json.loads((d / "audit" / "labels_lock.json").read_text())["lockedBy"])

        # A person confirms every window on the labelling page: locked, then promoted.
        confirmed = {**draft, "confirmedBy": "Will", "windows": [{**w, "confirmed": True, "confirmedBy": "Will"} for w in windows]}
        res = self._json(port, "POST", f"/api/datasets/{cid}/events", confirmed)
        self.assertTrue(res["summary"]["clipStatus"]["labelsLocked"])
        res = self._json(port, "POST", f"/api/datasets/{cid}/promote", {})
        self.assertTrue(res["ok"], res)
        self.assertTrue(d.is_dir(), "promoting a study clip doesn't move it")
        st = self.assert_same_status(cid, d, "verified", "VALID")
        self.assertEqual(st["goldBy"], "person")

        # A gold-footage experiment and an insight grow the study page.
        self._json(
            port,
            "POST",
            "/api/studies/telescope/motor/select-dismiss/log",
            {
                "event": "experiment",
                "approach": "longer-dismiss-hold",
                "change": "settings",
                "verdict": "IMPROVED",
                "clips": [{"id": cid, "status": "VALID", "labelsSha256": st["labelsSha256"], "metrics": {"phantomDismisses": 0}}],
            },
        )
        self._json(port, "POST", "/api/studies/telescope/motor/select-dismiss/log", {"event": "insight", "text": "Longer hold kills phantom dismisses.", "by": "test-agent"})
        _, page, _ = self._call(port, "GET", "/api/studies/telescope/motor/select-dismiss/index.html")
        self.assertIn(b"phantomDismisses: 0", page)
        self.assertIn(b"official", page)
        self.assertNotIn(b"phantomDismisses: 7", page, "the earlier exploratory run stays hidden: it was scored before the lock")
        self.assertIn(b"Longer hold kills phantom dismisses.", page)
        _, surface, _ = self._call(port, "GET", "/api/studies/telescope/motor/")
        self.assertIn(b"Longer hold kills phantom dismisses.", surface)
        status, _, headers = self._call(port, "GET", f"/api/datasets/{cid}/page")
        self.assertEqual(status, 302)
        self.assertTrue(headers["Location"].endswith(f"/footage/{cid}/clip.html"))
        log_events = [json.loads(x)["event"] for x in (d / "audit" / "changelog.jsonl").read_text().splitlines()]
        for ev in ("recorded", "labels_saved", "labels_locked", "stage_changed", "promoted_verified"):
            self.assertIn(ev, log_events)

        # Someone edits the labels outside the hub: the clip turns INVALID everywhere.
        ev_doc = json.loads((d / "events.json").read_text())
        ev_doc["windows"][0]["endSec"] = 1.0
        (d / "events.json").write_text(json.dumps(ev_doc, indent=2))
        self.assert_same_status(cid, d, "verified", "INVALID")
        _, page, _ = self._call(port, "GET", "/api/studies/telescope/motor/select-dismiss/index.html")
        self.assertIn(b"clip is INVALID now", page)
        self.assertNotIn(b"phantomDismisses: 0", page)

        # The scoring CLI lists the study's clips with the same status.
        env = {**os.environ, "SPATIAL_TRACKER_DATASETS_DIR": str(self.vault_dir)}
        proc = subprocess.run(
            ["node", str(REPO_ROOT / "scripts" / "eval-footage.mjs"), "--clip-status", "--study", "telescope/motor/select-dismiss", "--json"],
            capture_output=True,
            text=True,
            env=env,
            timeout=60,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual([c["status"] for c in json.loads(proc.stdout)], ["INVALID"])

    def test_adopting_an_old_clip_and_study_label_kinds(self) -> None:
        clip = Path(self._tmp.name) / "old.mp4"
        if not _make_synthetic_mp4(clip, duration_sec=1.0, fps=10):
            self.skipTest("ffmpeg unavailable")
        port = self._serve()
        self._json(
            port,
            "POST",
            "/api/studies",
            {
                "projectId": "telescope",
                "surface": "motor",
                "id": "two-hands-one-cursor",
                "question": "With two hands up, which hand aims? It flips between them.",
                "labels": {"kinds": ["aim_left", "aim_right"]},
            },
        )
        legacy = self.vault.ingest_untagged(raw_path=clip, raw_ext=".mp4", session_meta={"mirrorX": True})
        res = self._json(port, "POST", "/api/studies/telescope/motor/two-hands-one-cursor/adopt", {"clipId": legacy["id"], "by": "test"})
        self.assertTrue(res["ok"], res)
        found = self.vault.find_dataset(legacy["id"])
        self.assertIsNotNone(found)
        stage, d = found
        self.assertEqual(stage, "untagged")
        self.assertEqual(d.parent.parent.name, "two-hands-one-cursor")
        self.assertTrue((self.vault_dir / "untagged" / legacy["id"]).is_symlink(), "only an alias stays at the old path")
        self.assertIn("adopted_into_study", (d / "audit" / "changelog.jsonl").read_text())

        # The study's own window kinds pass the rubric for its clips, counted on those kinds.
        doc = {
            "draftedFrom": ["raw.mp4"],
            "durationSec": 1.0,
            "scriptedCounts": {"aim_left": 1, "aim_right": 0},
            "windows": [{"kind": "aim_left", "startSec": 0.1, "endSec": 0.8, "confirmed": True, "confirmedBy": "Will"}],
        }
        (d / "events.json").write_text(json.dumps(doc))
        report = evaluate_rubric(d)
        self.assertTrue(report["passed"], report)

        # A clip outside any study still only accepts the standard kinds.
        other = self.vault.ingest_untagged(raw_path=clip, raw_ext=".mp4", session_meta={"mirrorX": True})
        od = self.vault.find_dataset(other["id"])[1]
        (od / "events.json").write_text(json.dumps(doc))
        self.assertFalse(evaluate_rubric(od)["passed"])

    def test_frame_exact_clips_are_spot_checked_beside_their_recording(self) -> None:
        clip = Path(self._tmp.name) / "old.mp4"
        if not _make_synthetic_mp4(clip, duration_sec=1.0, fps=10):
            self.skipTest("ffmpeg unavailable")
        port = self._serve()
        self._json(port, "POST", "/api/studies", {"projectId": "telescope", "surface": "motor", "id": "hand-states", "question": "Do states switch when my hand does?", "labels": {"mode": "frame_exact"}})
        legacy = self.vault.ingest_untagged(raw_path=clip, raw_ext=".mp4", session_meta={"mirrorX": False})
        self.assertTrue(self._json(port, "POST", "/api/studies/telescope/motor/hand-states/adopt", {"clipId": legacy["id"], "by": "test"})["ok"])
        d = self.vault.find_dataset(legacy["id"])[1]
        frames = [[i, round((i - 1) / 10, 3), 0 if i <= 5 else 1] for i in range(1, 11)]
        (d / "timeline.json").write_text(json.dumps({"frames": frames, "segments": [{"index": 0, "state": "palm"}, {"index": 1, "state": "pinch"}]}))
        folder = f"/api/studies/telescope/motor/hand-states/footage/{legacy['id']}/"

        # Every way in lands on the clip's labelling page, which is the spot-check.
        for old in (f"/api/datasets/{legacy['id']}/label", f"/api/datasets/{legacy['id']}/spotcheck"):
            status, _, headers = self._call(port, "GET", old)
            self.assertEqual(status, 302, old)
            self.assertEqual(headers.get("Location"), folder + "label.html", old)
        status, page, _ = self._call(port, "GET", folder + "label.html")
        self.assertEqual(status, 200)
        self.assertIn(b"Spot-check:", page)
        self.assertIn(b'href="clip.html"', page)
        self.assertIn(b'<a aria-current="page">Labelling</a>', page)
        items = json.loads(page.split(b'type="application/json">')[1].split(b"</script>")[0])["items"]
        self.assertTrue(items)
        self.assertFalse(any("state" in it for it in items), "the answer key never reaches the page")
        self.assertNotIn(b"alert(", page)
        self.assertTrue(self._json(port, "GET", f"/api/datasets/{legacy['id']}/spotcheck?format=json&count=4")["ok"])

    def test_parity_on_broken_trust_and_blind_verdicts(self) -> None:
        clip = Path(self._tmp.name) / "c.mp4"
        if not _make_synthetic_mp4(clip, duration_sec=1.0, fps=10):
            self.skipTest("ffmpeg unavailable")
        meta = {"projectId": "telescope", "surface": "motor", "study": "select-dismiss", "studyQuestion": "q?", "mirrorX": True}
        a = self.vault.ingest_untagged(raw_path=clip, raw_ext=".mp4", session_meta=meta)
        b = self.vault.ingest_untagged(raw_path=clip, raw_ext=".mp4", session_meta=meta)
        da, db = self.vault.find_dataset(a["id"])[1], self.vault.find_dataset(b["id"])[1]

        # The original video changes after recording.
        with (da / "raw.mp4").open("ab") as f:
            f.write(b"tampered")
        st = self.assert_same_status(a["id"], da, "untagged", "INVALID")
        self.assertIn("the original video changed after it was recorded", st["reasons"])

        # Labels drafted from the system's own output.
        windows = [{"kind": "select", "startSec": 0.1, "endSec": 0.5, "confirmed": True, "confirmedBy": "Will"}]
        res = self.vault.save_events(b["id"], {"draftedFrom": ["live_trace.jsonl"], "durationSec": 1.0, "windows": windows})
        self.assertTrue(res["ok"])
        st = self.assert_same_status(b["id"], db, "untagged", "INVALID")
        self.assertTrue(any("drafted from the system's own output" in r for r in st["reasons"]))

        # Re-confirming identical labels keeps the same bytes, so earlier results aren't superseded.
        good = {"draftedFrom": ["raw.mp4"], "durationSec": 1.0, "scriptedCounts": {"select": 1, "dismiss": 0}, "windows": windows}
        first = self.vault.save_events(b["id"], good)["summary"]["clipStatus"]["labelsSha256"]
        again = self.vault.save_events(b["id"], json.loads(json.dumps({**good, "updatedAt": "whatever"})))["summary"]["clipStatus"]["labelsSha256"]
        self.assertEqual(first, again)

        # A run that includes an unlocked clip keeps its verdict out of the page and the JSON.
        from datasets.studies import log_experiment, study_record
        from datasets.study_pages import _redact_study, render_study_page

        sd = study_dir(self.vault_dir, "telescope", "motor", "select-dismiss")
        log_experiment(sd, {"verdict": "SECRET_VERDICT", "summary": "SECRET_SUMMARY", "thesis": {"id": "t", "verdict": "SECRET_THESIS"}, "clips": [{"id": a["id"], "status": "INVALID"}, {"id": b["id"], "status": "INCOMPLETE"}]})
        rec = study_record(sd)
        html_doc = render_study_page(rec)
        for secret in ("SECRET_VERDICT", "SECRET_SUMMARY", "SECRET_THESIS"):
            self.assertNotIn(secret, html_doc)
            self.assertNotIn(secret, json.dumps(_redact_study(rec)))

    def test_study_slugs_block_traversal(self) -> None:
        with self.assertRaises(ValueError):
            create_study(self.vault_dir, {"projectId": "../x", "surface": "motor", "id": "a", "question": "q"})
        with self.assertRaises(ValueError):
            create_study(self.vault_dir, {"projectId": "telescope", "surface": "motor", "id": "a"})

    def test_move_clip_between_studies_and_refuse_labelled(self) -> None:
        clip = Path(self._tmp.name) / "clip.mp4"
        if not _make_synthetic_mp4(clip, duration_sec=1.0, fps=10):
            self.skipTest("ffmpeg unavailable")
        port = self._serve()
        self._json(
            port,
            "POST",
            "/api/studies",
            {
                "projectId": "tracker",
                "surface": "gym",
                "id": "sky-navigation",
                "question": "Does dragging work?",
                "requests": [{"ask": "Drag 5 times", "expectedCounts": {"grab": 5}}],
            },
        )
        self._json(
            port,
            "POST",
            "/api/studies",
            {
                "projectId": "tracker",
                "surface": "gym",
                "id": "select-and-drag",
                "question": "Does one pinch select and drag?",
                "labels": {"kinds": ["select", "drag", "aim", "rest"], "contiguous": True},
                "requests": [{"ask": "Mix selects and drags", "expectedCounts": {"select": 7, "drag": 5}}],
            },
        )
        ing = self.vault.ingest_untagged(
            raw_path=clip,
            raw_ext=".mp4",
            session_meta={
                "mirrorX": True,
                "projectId": "tracker",
                "surface": "gym",
                "study": "sky-navigation",
                "studyRequest": "r1",
                "savedRecipe": {"calibrationOverrides": {"pinchThreshold": 0.055}},
            },
        )
        cid = ing["id"]
        src_d = study_dir(self.vault_dir, "tracker", "gym", "sky-navigation")
        dest_d = study_dir(self.vault_dir, "tracker", "gym", "select-and-drag")

        # Clearing expectedCounts on r1 logs before/after and drops the count requirement.
        edited = self._json(
            port,
            "POST",
            "/api/studies/tracker/gym/select-and-drag/requests/r1/edit",
            {"expectedCounts": None, "by": "test"},
        )
        self.assertTrue(edited["ok"], edited)
        self.assertIsNone(edited["request"]["expectedCounts"])

        # Same-study move is refused.
        same = self._json(port, "POST", "/api/studies/tracker/gym/sky-navigation/move", {"clipId": cid, "by": "test"})
        self.assertFalse(same["ok"])
        self.assertIn("already in", same["error"])

        # Moving an unlabelled clip into select-and-drag works cleanly, logs both studies, and clears stale request info.
        moved = self._json(
            port,
            "POST",
            "/api/studies/tracker/gym/select-and-drag/move",
            {"clipId": cid, "reason": "filed under wrong study", "by": "agent:test"},
        )
        self.assertTrue(moved["ok"], moved)
        self.assertEqual((moved["from"], moved["to"]), ("tracker/gym/sky-navigation", "tracker/gym/select-and-drag"))
        self.assertFalse((src_d / "footage" / cid).exists(), "no folder or symlink left in source study")
        self.assertFalse((src_d / "footage" / cid).is_symlink(), "no symlink left in source study")
        self.assertTrue((dest_d / "footage" / cid).is_dir())

        src_rec = self._json(port, "GET", "/api/studies/tracker/gym/sky-navigation/record.json")
        dest_rec = self._json(port, "GET", "/api/studies/tracker/gym/select-and-drag/record.json")
        self.assertEqual([c["id"] for c in src_rec["clips"]], [])
        self.assertEqual([c["id"] for c in dest_rec["clips"]], [cid])
        self.assertEqual(src_rec["requests"][0]["clips"], [], "removed from source request")
        self.assertIsNotNone(dest_rec["study"].get("start"), "destination study records start from moved clip")
        self.assertIn('"event": "footage_moved_out"', (src_d / "log.jsonl").read_text())
        self.assertIn('"event": "footage_moved_in"', (dest_d / "log.jsonl").read_text())
        self.assertIn('"event": "moved_between_studies"', (dest_d / "footage" / cid / "audit" / "changelog.jsonl").read_text())

        # Dataset record exposes the updated study and stale request was cleared so attaching to destination r1 works.
        clip_rec = self._json(port, "GET", f"/api/datasets/{cid}/record")["clip"]
        self.assertEqual(clip_rec["study"]["id"], "select-and-drag")
        self.assertIsNone(clip_rec["request"])
        attached = self._json(
            port,
            "POST",
            "/api/studies/tracker/gym/select-and-drag/requests/r1/attach",
            {"clipId": cid, "by": "agent:test"},
        )
        self.assertTrue(attached["ok"], attached)
        self.assertIn(cid, attached["request"]["clips"])
        manifest = json.loads((dest_d / "footage" / cid / "manifest.json").read_text())
        self.assertNotIn("studyRequestCounts", manifest)

        # Once a clip has any labels (even an unconfirmed draft), moving it between studies is refused.
        (dest_d / "footage" / cid / "events.json").write_text(
            json.dumps({"draftedFrom": ["raw.mp4"], "windows": [{"kind": "aim", "startSec": 0.0, "endSec": 1.0, "confirmed": False}]})
        )
        refused = self._json(
            port,
            "POST",
            "/api/studies/tracker/gym/sky-navigation/move",
            {"clipId": cid, "by": "agent:test"},
        )
        self.assertFalse(refused["ok"])
        self.assertIn("already has labels", refused["error"])
        self.assertTrue((dest_d / "footage" / cid).is_dir(), "refused move leaves clip untouched")

        # A clip outside any study is refused (must use adopt).
        orphan = self.vault.ingest_untagged(raw_path=clip, raw_ext=".mp4", session_meta={"mirrorX": True})
        not_in_study = self._json(
            port,
            "POST",
            "/api/studies/tracker/gym/select-and-drag/move",
            {"clipId": orphan["id"], "by": "agent:test"},
        )
        self.assertFalse(not_in_study["ok"])
        self.assertIn("adopt", not_in_study["error"])


if __name__ == "__main__":
    unittest.main()


class TestStudyDefinitions(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "datasets"

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_definition_updates_keep_footage_and_mark_old_scorer_results_stale(self) -> None:
        from datasets.studies import load_study, read_log, update_study_definition

        create_study(self.root, {"projectId": "telescope", "surface": "motor", "id": "two-hands", "question": "Which hand aims?", "labels": {"kinds": ["aim_left", "aim_right"]}, "requests": [{"ask": "30 s"}]})
        d = study_dir(self.root, "telescope", "motor", "two-hands")
        spec = {"id": "two-hands", "question": "With two hands up, which hand aims?", "scorer": "aim-hand", "labels": {"kinds": ["aim_left", "aim_right", "aim_none"]}, "notes": ["Scored by aim-hand."]}
        res = update_study_definition(d, spec, by="test")
        self.assertEqual(set(res["changed"]), {"question", "scorer", "labels"})
        self.assertEqual(res["notesAdded"], 1)
        doc = load_study(d)
        self.assertEqual(doc["scorer"], "aim-hand")
        self.assertEqual(len(doc["requests"]), 1, "requests are untouched")
        again = update_study_definition(d, spec, by="test")
        self.assertEqual(again, {"changed": [], "notesAdded": 0}, "running it twice changes nothing")
        self.assertEqual([e["event"] for e in read_log(d / "log.jsonl")].count("definition_updated"), 1)

        # A run scored by the old scorer reads as superseded once the study's scorer changes.
        from datasets.runs import list_runs

        run_d = d / "footage" / "clip-a" / "runs" / "replay-defaults"
        run_d.mkdir(parents=True)
        (run_d / "run.json").write_text(json.dumps({"id": "replay-defaults", "kind": "replay", "trace": "trace.jsonl"}))
        (run_d / "score.json").write_text(json.dumps({"scorer": "gesture-events", "grade": "B", "composite": 81}))
        self.assertTrue(list_runs(d / "footage" / "clip-a", "verified")[0]["score"]["superseded"])
