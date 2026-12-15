"""Runs against gold, study readiness, frame prep, adoption aliases and negative-control clips."""
from __future__ import annotations

import http.client
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

SERVICE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SERVICE_DIR.parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from blackmagic import TrackerBlackmagicIngest
from datasets.clip_status import clip_status
from datasets.prepare import prepare_frames
from datasets.runs import list_runs
from datasets.studies import create_study, study_dir, study_record
from datasets.vault import DatasetVault
from router.engine_router import PerceptionRouter
from server import TrackerThreadingServer, make_handler

from test_datasets import _make_synthetic_mp4
from test_studies import multipart, node_status

STUDY = "/api/studies/telescope/motor/select-dismiss"


def trace_rows(n: int = 90, select_frames: tuple[int, ...] = (20,)) -> bytes:
    """30 fps live-style rows; selectSeq rises at the given frames."""
    seq = 0
    out = []
    for f in range(n):
        if f in select_frames:
            seq += 1
        out.append(json.dumps({"seq": f, "tMs": f * 33.3, "videoTimeSec": round(f / 30, 4), "gesture": "palm", "handsCount": 1, "selectSeq": seq, "deselectSeq": 0}))
    return ("\n".join(out) + "\n").encode()


class TestRuns(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.vault_dir = Path(self._tmp.name) / "datasets"
        self.vault = DatasetVault(self.vault_dir)
        self.clip = Path(self._tmp.name) / "take.mp4"
        if not _make_synthetic_mp4(self.clip, duration_sec=3.0, fps=30):
            self.skipTest("ffmpeg unavailable")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _serve(self) -> int:
        ingest = TrackerBlackmagicIngest(srt_port=0, settings_port=0, phone_state_path=Path(self._tmp.name) / "phone.json")
        srv = TrackerThreadingServer(("127.0.0.1", 0), make_handler(ingest, PerceptionRouter(worker_mode="inproc"), port=0, datasets_dir=self.vault_dir))
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return srv.server_address[1]

    def _call(self, port: int, method: str, path: str, body: object | None = None, raw: bytes | None = None, ctype: str = "application/json"):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        conn.request(method, path, body=data, headers={"Content-Type": ctype} if data is not None else {})
        resp = conn.getresponse()
        out = json.loads(resp.read().decode() or "{}")
        conn.close()
        out["_status"] = resp.status
        return out

    def _study(self, port: int) -> None:
        self._call(port, "POST", "/api/studies", {"projectId": "telescope", "surface": "motor", "id": "select-dismiss", "question": "Does select land?", "labels": {"kinds": ["select", "dismiss"]}})

    def _record(self, port: int, *, with_trace: bool = True) -> str:
        meta = {"origin": "app-capture", "projectId": "telescope", "surface": "motor", "study": "select-dismiss", "mirrorX": True, "activeModels": {"hands": "backend:mediapipe-hands"}}
        fields = [("meta", "session_meta.json", "application/json", json.dumps(meta).encode()), ("raw", "raw.mp4", "video/mp4", self.clip.read_bytes())]
        if with_trace:
            fields.append(("live_trace", "live_trace.jsonl", "application/x-ndjson", trace_rows()))
        body, ctype = multipart(fields)
        res = self._call(port, "POST", "/api/datasets/ingest", raw=body, ctype=ctype)
        self.assertEqual(res["_status"], 201, res)
        return res["summary"]["id"]

    def _gold(self, port: int, cid: str) -> None:
        doc = {
            "draftedFrom": ["raw.mp4"],
            "durationSec": 3.0,
            "scriptedCounts": {"select": 1, "dismiss": 0},
            "confirmedBy": "Will",
            "windows": [{"kind": "select", "startSec": 0.5, "endSec": 0.9, "confirmed": True, "confirmedBy": "Will"}],
        }
        self.assertTrue(self._call(port, "POST", f"/api/datasets/{cid}/events", doc)["ok"])

    def _wait_scored(self, port: int, cid: str, run_id: str) -> dict:
        for _ in range(240):
            runs = self._call(port, "GET", f"/api/datasets/{cid}/runs")["runs"]
            r = next((r for r in runs if r["id"] == run_id), None)
            if r and r.get("score"):
                return r
            time.sleep(0.25)
        self.fail(f"run {run_id} was never scored")

    def test_as_recorded_run_is_graded_once_gold_locks_and_goes_stale_after_an_edit(self) -> None:
        port = self._serve()
        self._study(port)
        cid = self._record(port)

        runs = self._call(port, "GET", f"/api/datasets/{cid}/runs")
        self.assertFalse(runs["labelsLocked"])
        self.assertEqual([r["id"] for r in runs["runs"]], ["as-recorded"])
        self.assertNotIn("score", runs["runs"][0], "no scores before a person locks the labels")

        self._gold(port, cid)  # confirming locks the labels: the hub scores runs in the background
        run = self._wait_scored(port, cid, "as-recorded")
        self.assertIn(run["score"]["grade"], list("ABCDF"))
        self.assertEqual(run["score"]["metrics"]["selectMisses"], 0)
        self.assertFalse(run["score"]["superseded"])

        self.assertTrue(self._call(port, "POST", f"/api/datasets/{cid}/promote", {})["ok"])
        rec = self._call(port, "GET", f"{STUDY}/record.json")
        self.assertEqual(rec["readiness"]["state"], "ready")
        self.assertEqual(rec["readiness"]["asRecorded"]["grade"], run["score"]["grade"])
        self.assertEqual(rec["leaderboard"][0]["runId"], "as-recorded")

        # A replay run posted inline is scored straight away (wait=1) and joins the leaderboard.
        res = self._call(port, "POST", f"/api/datasets/{cid}/runs?wait=1", {"runId": "replay-defaults", "kind": "replay", "approach": "current defaults", "trace": [json.loads(x) for x in trace_rows(select_frames=(21,)).decode().splitlines()]})
        self.assertEqual(res["_status"], 201, res)
        self.assertEqual(res["scoring"], "scored")
        rec = self._call(port, "GET", f"{STUDY}/record.json")
        self.assertEqual({r["runId"] for r in rec["leaderboard"]}, {"as-recorded", "replay-defaults"})

        # The recording's page is the review workstation: it carries both graded runs.
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        conn.request("GET", f"{STUDY}/footage/{cid}/clip.html")
        page_html = conn.getresponse().read().decode()
        conn.close()
        data = json.loads(page_html.split("const DATA = ", 1)[1].split(";\nlet curScenarioIdx", 1)[0])
        scen = next(s for s in data["scenarios"] if s["id"] == cid)
        self.assertTrue(scen["gold"]["locked"])
        self.assertEqual(scen["idealSegments"][0]["state"], "select")
        self.assertEqual({r["modelId"] for r in scen["runs"]}, {"As recorded", "current defaults"})
        self.assertTrue(all(r["grade"] for r in scen["runs"]))

        # Editing the labels behind the hub's back: clip INVALID, scores superseded, leaderboard empty.
        d = self.vault.find_dataset(cid)[1]
        ev = json.loads((d / "events.json").read_text())
        ev["windows"][0]["endSec"] = 1.0
        (d / "events.json").write_text(json.dumps(ev))
        self.assertTrue(all(r["score"]["superseded"] for r in list_runs(d, "verified")))
        rec = study_record(d.parent.parent)
        self.assertEqual(rec["leaderboard"], [])
        self.assertEqual(rec["readiness"]["state"], "needs-gold")

    def test_run_api_refuses_paths_and_bad_ids(self) -> None:
        port = self._serve()
        self._study(port)
        cid = self._record(port)
        res = self._call(port, "POST", f"/api/datasets/{cid}/runs", {"runId": "x", "kind": "replay", "tracePath": "/etc/passwd"})
        self.assertEqual(res["_status"], 400)
        self.assertIn("needs its trace", res["error"])
        res = self._call(port, "POST", f"/api/datasets/{cid}/runs", {"runId": "../../escape", "kind": "replay", "trace": [{"seq": 1}]})
        self.assertEqual(res["_status"], 400)
        res = self._call(port, "POST", f"/api/datasets/{cid}/runs", {"runId": "as-recorded", "kind": "replay", "trace": [{"seq": 1}]})
        self.assertEqual(res["_status"], 400)
        # An uploaded overlay is accepted; the run lands inside the clip folder only.
        body, ctype = multipart(
            [
                ("run", "run.json", "application/json", json.dumps({"runId": "sim-live-defaults", "kind": "sim-live"}).encode()),
                ("trace", "trace.jsonl", "application/x-ndjson", trace_rows()),
                ("overlay", "simulation.mp4", "video/mp4", self.clip.read_bytes()),
            ]
        )
        res = self._call(port, "POST", f"/api/datasets/{cid}/runs", raw=body, ctype=ctype)
        self.assertEqual(res["_status"], 201, res)
        self.assertEqual(res["scoring"], "waiting for gold labels")
        # Before the lock the workstation shows the original footage only: no runs, no lanes.
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        conn.request("GET", f"{STUDY}/footage/{cid}/clip.html")
        page_html = conn.getresponse().read().decode()
        conn.close()
        data = json.loads(page_html.split("const DATA = ", 1)[1].split(";\nlet curScenarioIdx", 1)[0])
        self.assertEqual(data["scenarios"][0]["runs"], [])
        self.assertFalse(data["scenarios"][0]["gold"]["locked"])
        d = self.vault.find_dataset(cid)[1]
        self.assertTrue((d / "runs" / "sim-live-defaults" / "overlay.mp4").is_file())

    def test_engine_tapes_are_kept_with_the_recording_and_with_runs(self) -> None:
        import gzip

        port = self._serve()
        self._study(port)
        tape = gzip.compress(b'{"k":"tape","format":"spatial-engine-tape","v":1,"meta":{},"state":{}}\n')
        meta = {"origin": "app-capture", "projectId": "telescope", "surface": "motor", "study": "select-dismiss", "mirrorX": True}
        body, ctype = multipart(
            [
                ("meta", "session_meta.json", "application/json", json.dumps(meta).encode()),
                ("raw", "raw.mp4", "video/mp4", self.clip.read_bytes()),
                ("live_trace", "live_trace.jsonl", "application/x-ndjson", trace_rows()),
                ("engine_tape", "engine_tape.jsonl.gz", "application/gzip", tape),
            ]
        )
        res = self._call(port, "POST", "/api/datasets/ingest", raw=body, ctype=ctype)
        self.assertEqual(res["_status"], 201, res)
        cid = res["summary"]["id"]
        d = self.vault.find_dataset(cid)[1]
        self.assertEqual((d / "engine_tape.jsonl.gz").read_bytes(), tape)
        as_rec = json.loads((d / "runs" / "as-recorded" / "run.json").read_text())
        self.assertEqual(as_rec["tape"], "../../engine_tape.jsonl.gz")
        # A sim-live run brings its own tape; its fidelity is recorded, unknown values are dropped.
        body, ctype = multipart(
            [
                ("run", "run.json", "application/json", json.dumps({"runId": "sim-live-tape", "kind": "sim-live", "fidelity": "as-if-live"}).encode()),
                ("trace", "trace.jsonl", "application/x-ndjson", trace_rows()),
                ("engine_tape", "engine_tape.jsonl.gz", "application/gzip", tape),
            ]
        )
        res = self._call(port, "POST", f"/api/datasets/{cid}/runs", raw=body, ctype=ctype)
        self.assertEqual(res["_status"], 201, res)
        self.assertEqual(res["run"]["tape"], "engine_tape.jsonl.gz")
        self.assertEqual(res["run"]["fidelity"], "as-if-live")
        self.assertTrue((d / "runs" / "sim-live-tape" / "engine_tape.jsonl.gz").is_file())
        res = self._call(port, "POST", f"/api/datasets/{cid}/runs", {"runId": "tape-x", "kind": "tape-replay", "fidelity": "perfect", "from": "sim-live-tape", "trace": [{"seq": 1}]})
        self.assertEqual(res["_status"], 201, res)
        self.assertIsNone(res["run"]["fidelity"])
        self.assertEqual(res["run"]["from"], "sim-live-tape")

        # Replay = live is checked in the background for every tape that lands (the recording's and the
        # sim-live run's), before any labels exist. This tape holds no engine state, so neither can replay.
        for run_id in ("as-recorded", "sim-live-tape"):
            parity_file = d / "runs" / run_id / "parity.json"
            for _ in range(240):
                if parity_file.is_file():
                    break
                time.sleep(0.25)
            self.assertTrue(parity_file.is_file(), f"{run_id} was never checked")
            doc = json.loads(parity_file.read_text())
            self.assertEqual(doc["status"], "error")
            self.assertIn("different engine code", doc["error"])
        listing = self._call(port, "GET", f"/api/datasets/{cid}/runs")
        self.assertFalse(listing["labelsLocked"])
        listed = {r["id"]: r for r in listing["runs"]}
        self.assertEqual(listed["as-recorded"]["parity"]["status"], "error", "shown before gold: it says nothing about the labels")
        self.assertIsNone(listed["tape-x"].get("parity"), "a run without a tape isn't checked")
        for _ in range(40):
            page = (d / "clip.html").read_text()
            if "replay = live is unproven" in page:
                break
            time.sleep(0.25)
        self.assertIn("Couldn&#x27;t replay this recording&#x27;s engine tape", page)
        # A re-check on demand.
        again = self._call(port, "POST", f"/api/datasets/{cid}/runs/as-recorded/parity?wait=1", {})
        self.assertEqual(again["parity"]["status"], "error")

    def test_a_take_recorded_without_its_request_can_be_attached_and_requests_stay_recordable(self) -> None:
        port = self._serve()
        self._study(port)
        base = "/api/studies/telescope/motor/select-dismiss"
        rid = self._call(port, "POST", f"{base}/requests", {"ask": "Two takes, about 2 min each", "by": "test"})["request"]["id"]
        cid = self._record(port)
        listed = self._call(port, "GET", "/api/studies?projectId=telescope")["studies"][0]
        self.assertEqual([r["id"] for r in listed["openRequests"]], [rid])
        res = self._call(port, "POST", f"{base}/requests/{rid}/attach", {"clipId": cid, "by": "test"})
        self.assertTrue(res["ok"], res)
        d = self.vault.find_dataset(cid)[1]
        self.assertTrue(json.loads((d / "manifest.json").read_text())["studyRequest"].startswith(f"{rid}: "))
        listed = self._call(port, "GET", "/api/studies?projectId=telescope")["studies"][0]
        self.assertEqual(listed["openRequests"], [], "recorded once, so no longer open")
        self.assertEqual([(r["id"], r["state"], r["clips"]) for r in listed["activeRequests"]], [(rid, "recorded", [cid])], "but a second take can still answer it")
        # Idempotent, and refuses what it can't do.
        self.assertTrue(self._call(port, "POST", f"{base}/requests/{rid}/attach", {"clipId": cid})["ok"])
        self.assertEqual(self._call(port, "POST", f"{base}/requests/{rid}/attach", {"clipId": "nope"})["_status"], 400)
        self.assertEqual(self._call(port, "POST", f"{base}/requests/r9/attach", {"clipId": cid})["_status"], 400)
        log = (self.vault_dir / "projects" / "telescope" / "motor" / "select-dismiss" / "log.jsonl").read_text()
        self.assertIn('"attached": true', log)
        # A request can want several takes; a false start is left out with a reason and stops counting.
        self.assertTrue(self._call(port, "POST", f"{base}/requests/{rid}/edit", {"takes": 2, "by": "test"})["ok"])
        loop = {x["id"]: x for x in self._call(port, "GET", f"{base}/record.json")["loop"]}
        self.assertEqual((loop["footage"]["state"], loop["footage"]["todo"]), ("you", f"Record {rid}: take 2 of 2"))
        self.assertEqual(self._call(port, "POST", f"{base}/requests/{rid}/exclude", {"clipId": cid, "by": "test"})["_status"], 400, "needs a reason")
        out = self._call(port, "POST", f"{base}/requests/{rid}/exclude", {"clipId": cid, "reason": "false start: the app lagged", "by": "test"})
        self.assertEqual((out["request"]["clips"], out["request"]["excluded"][0]["clip"]), ([], cid))
        loop = {x["id"]: x for x in self._call(port, "GET", f"{base}/record.json")["loop"]}
        self.assertEqual(loop["footage"]["todo"], f"Record {rid}: take 1 of 2")
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        conn.request("GET", f"{base}/index.html")
        page = conn.getresponse().read().decode()
        conn.close()
        self.assertIn("Not used: false start: the app lagged", page)

    def test_labels_may_trim_the_recording_to_its_usable_footage(self) -> None:
        port = self._serve()
        self._study(port)
        cid = self._record(port)
        d = self.vault.find_dataset(cid)[1]
        doc = {
            "draftedFrom": ["raw.mp4"],
            "durationSec": 3.0,
            "scriptedCounts": {"select": 1, "dismiss": 0},
            "confirmedBy": "Will",
            "usable": {"startSec": 0.3, "endSec": 2.6},
            "windows": [{"kind": "select", "startSec": 0.5, "endSec": 0.9, "confirmed": True, "confirmedBy": "Will"}],
        }
        self.assertTrue(self._call(port, "POST", f"/api/datasets/{cid}/events", doc)["ok"])
        checks = {c["id"]: c for c in json.loads((d / "audit" / "rubric_report.json").read_text())["checks"]}
        self.assertTrue(checks["events_valid"]["passed"], checks["events_valid"])
        self.assertIn("judged 0.30–2.60s (usable footage)", checks["events_valid"]["detail"])
        # A window outside the usable footage, or a range that isn't one, fails the rubric.
        doc["windows"][0].update(startSec=0.1, endSec=0.4)
        self.assertTrue(self._call(port, "POST", f"/api/datasets/{cid}/events", doc)["ok"])
        checks = {c["id"]: c for c in json.loads((d / "audit" / "rubric_report.json").read_text())["checks"]}
        self.assertFalse(checks["events_valid"]["passed"])
        self.assertIn("1 outside the usable footage", checks["events_valid"]["detail"])
        doc["windows"][0].update(startSec=0.5, endSec=0.9)
        doc["usable"] = {"startSec": 2.0, "endSec": 1.0}
        self.assertTrue(self._call(port, "POST", f"/api/datasets/{cid}/events", doc)["ok"])
        checks = {c["id"]: c for c in json.loads((d / "audit" / "rubric_report.json").read_text())["checks"]}
        self.assertIn("usable range isn't a valid", checks["events_valid"]["detail"])
        # Saving events queues scoring. Keep the temporary vault alive until the worker finishes.
        for _ in range(240):
            if self._call(port, "GET", f"/api/datasets/{cid}/runs").get("scoring") != "running":
                break
            time.sleep(0.25)
        else:
            self.fail("background scoring did not finish before cleanup")

    def test_readiness_moves_from_empty_to_ready(self) -> None:
        port = self._serve()
        self._study(port)
        sd = study_dir(self.vault_dir, "telescope", "motor", "select-dismiss")
        self.assertEqual(study_record(sd)["readiness"]["state"], "empty")
        cid = self._record(port, with_trace=False)  # footage from outside the app: no run of its own
        self.assertEqual(study_record(sd)["readiness"]["state"], "needs-gold")
        self._gold(port, cid)
        self.assertTrue(self._call(port, "POST", f"/api/datasets/{cid}/promote", {})["ok"])
        self.assertEqual(study_record(sd)["readiness"]["state"], "needs-baseline")
        res = self._call(port, "POST", f"/api/datasets/{cid}/runs?wait=1", {"runId": "replay-defaults", "kind": "replay", "trace": [json.loads(x) for x in trace_rows().decode().splitlines()]})
        self.assertEqual(res["scoring"], "scored")
        rec = study_record(sd)
        self.assertEqual(rec["readiness"]["state"], "ready")
        self.assertIsNone(rec["readiness"]["asRecorded"])
        listed = self._call(port, "GET", "/api/studies?projectId=telescope")["studies"][0]
        self.assertEqual(listed["readiness"]["state"], "ready")
        self.assertEqual(listed["clips"][0]["chip"], "GOLD")

    def test_frame_prep_extracts_frames_without_drafting_labels(self) -> None:
        port = self._serve()
        self._study(port)
        cid = self._record(port)
        res = self._call(port, "POST", f"/api/datasets/{cid}/prepare")
        self.assertTrue(res["ok"], res)
        stage, d = self.vault.find_dataset(cid)
        self.assertEqual(stage, "untagged", "prep never moves a clip")
        self.assertTrue((d / "frames").is_dir() and (d / "frame_times.json").is_file() and (d / "playback.mp4").is_file())
        self.assertFalse((d / "timeline.json").exists(), "prep never drafts model labels")
        self.assertIn("no labels yet", clip_status(d, stage)["reasons"])

    def test_timebase_playback_duration_matches_the_trace(self) -> None:
        ffmpeg = shutil.which("ffmpeg")
        webm = Path(self._tmp.name) / "rec.webm"
        r = subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=3:size=320x180:rate=30", "-c:v", "libvpx-vp9", "-b:v", "300k", str(webm)], capture_output=True)
        if r.returncode != 0:
            self.skipTest("ffmpeg without libvpx")
        rows = trace_rows(n=90)
        s = self.vault.ingest_untagged(raw_path=webm, raw_ext=".webm", live_trace_text=rows.decode(), session_meta={"projectId": "telescope", "surface": "motor", "study": "timebase", "studyQuestion": "q?", "mirrorX": True})
        self.assertTrue(prepare_frames(self.vault, s["id"])["ok"])
        d = self.vault.find_dataset(s["id"])[1]
        probe = json.loads((d / "probe.json").read_text())
        frame_times = json.loads((d / "frame_times.json").read_text())
        trace_end = max(json.loads(x)["videoTimeSec"] for x in rows.decode().splitlines())
        self.assertLessEqual(abs(frame_times[0]["t"]), 0.05, "the original video starts at 0, like the trace")
        self.assertLessEqual(abs(float(probe["durationSec"]) - (trace_end + 1 / 30)), 0.15)

    def test_adopted_clip_keeps_its_old_path_working_and_lists_once(self) -> None:
        create_study(self.vault_dir, {"projectId": "telescope", "surface": "motor", "id": "hand-states", "question": "Do states switch when my hand does?", "labels": {"mode": "frame_exact"}})
        old = self.vault.ingest_untagged(raw_path=self.clip, raw_ext=".mp4", session_meta={"mirrorX": False})
        old_path = self.vault_dir / "untagged" / old["id"]
        self.vault.adopt_into_study(old["id"], study_dir(self.vault_dir, "telescope", "motor", "hand-states"))
        self.assertTrue(old_path.is_symlink(), "an alias stays at the old path")
        self.assertTrue((old_path / "raw.mp4").is_file(), "links made before the move still resolve")
        stage, d = self.vault.find_dataset(old["id"])
        self.assertEqual(d.parent.parent.name, "hand-states")
        ids = [x["id"] for x in self.vault.list_datasets()["datasets"]]
        self.assertEqual(ids.count(old["id"]), 1)
        js = node_status(self.vault_dir, old["id"])
        self.assertEqual(js["study"], {"projectId": "telescope", "surface": "motor", "id": "hand-states"})
        env = {**os.environ, "SPATIAL_TRACKER_DATASETS_DIR": str(self.vault_dir)}
        proc = subprocess.run(["node", str(REPO_ROOT / "scripts" / "eval-footage.mjs"), "--clip-status", "--json"], capture_output=True, text=True, env=env, timeout=60, check=False)
        self.assertEqual([c["id"] for c in json.loads(proc.stdout)].count(old["id"]), 1, proc.stderr)

    def test_a_person_can_confirm_that_nothing_happens(self) -> None:
        s = self.vault.ingest_untagged(raw_path=self.clip, raw_ext=".mp4", session_meta={"projectId": "telescope", "surface": "motor", "study": "negatives", "studyQuestion": "Does anything fire on its own?", "mirrorX": True})
        doc = {"draftedFrom": ["raw.mp4"], "durationSec": 3.0, "windows": [], "confirmedNoEvents": True, "confirmedBy": "Will", "scriptedCounts": {"select": 0, "dismiss": 0}}
        self.assertTrue(self.vault.save_events(s["id"], doc)["ok"])
        self.assertTrue(self.vault.promote_to_verified(s["id"])["ok"])
        d = self.vault.find_dataset(s["id"])[1]
        self.assertEqual(clip_status(d, "verified")["status"], "VALID")
        self.assertEqual(node_status(self.vault_dir, s["id"])["status"], "VALID")
        # An agent can't make that call.
        doc_agent = {**doc, "confirmedBy": "agent"}
        self.vault.save_events(s["id"], doc_agent)
        self.assertNotEqual(clip_status(d, "verified")["status"], "VALID")


if __name__ == "__main__":
    unittest.main()
