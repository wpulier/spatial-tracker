"""Is a study a good arena for QA: human context kept explicit, the arena checklist, and Gym promotion."""
from __future__ import annotations

import copy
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

from blackmagic import TrackerBlackmagicIngest
from datasets.context import clip_context
from datasets.scenario_defaults import current_defaults, hub_sections, promote_into
from datasets.studies import _label_kinds, append_log, study_dir
from router.engine_router import PerceptionRouter
from server import TrackerThreadingServer, make_handler

from test_datasets import _make_synthetic_mp4
from test_runs import trace_rows
from test_studies import multipart

GYM = "/api/studies/tracker/gym/solo-hands"
SOLO_TARGET = {"kind": "gym-solo", "categoryId": "hands", "scenarioId": "solo-hands"}
STACK_TARGET = {"kind": "gym-stack", "stackId": "expert-sky-solo", "scenarioId": "stack-sky-nav"}
RECIPE = {
    "modelOverrides": {"hands": "browser:mediapipe-hands"},
    "actionBindings": {"aim": {"enabled": True, "primitiveId": "relaxed-hand"}, "select": {"enabled": True, "primitiveId": "pinch-down"}},
    "interactionConfig": {"bimanualGraceMs": 48},
    "calibrationOverrides": {"pinchThreshold": 0.055, "mirrorX": True},
    "actionShapers": {},
}
HUB_DOC = {
    "schemaVersion": 4,
    "categoryDefaults": {"hands": "browser:mediapipe-hands", "face": "browser:mediapipe-face"},
    "modelParams": {},
    "stacks": [
        {
            "id": "expert-sky-solo",
            "categories": ["hands", "face"],
            "modelOverrides": {"face": "backend:apple-vision-face"},
            "actionBindings": {"select": {"enabled": True, "primitiveId": "depth-poke"}},
            "interactionConfig": {"bimanualGraceMs": 48},
            "calibrationOverrides": {"pinchThreshold": 0.055},
        }
    ],
    "activeConsumerStackId": "sky-navigation",
}


class TestScenarioDefaults(unittest.TestCase):
    """Pure: where a promoted setting lives for each kind of Gym study, and what can't be promoted."""

    def test_stack_sections_and_promotion(self) -> None:
        hub = hub_sections(HUB_DOC, STACK_TARGET, {})
        self.assertEqual(hub["modelOverrides"], {"hands": "browser:mediapipe-hands", "face": "backend:apple-vision-face"})
        self.assertEqual(hub["actionBindings"]["select"]["primitiveId"], "depth-poke")
        current = {**RECIPE, **hub}
        run = copy.deepcopy(current)
        run["calibrationOverrides"]["pinchThreshold"] = 0.07
        run["actionBindings"]["select"]["primitiveId"] = "pinch-release"
        run["modelOverrides"]["face"] = "browser:mediapipe-face"  # back to the category default: the pin goes
        res = promote_into(copy.deepcopy(HUB_DOC), STACK_TARGET, current, run, note="test")
        self.assertTrue(res["ok"], res)
        stack = res["defaults"]["stacks"][0]
        self.assertEqual(stack["calibrationOverrides"]["pinchThreshold"], 0.07)
        self.assertEqual(stack["actionBindings"]["select"]["primitiveId"], "pinch-release")
        self.assertNotIn("face", stack["modelOverrides"])
        self.assertEqual(stack["promotedBenchmarkNote"], "test")
        self.assertEqual(HUB_DOC["stacks"][0]["calibrationOverrides"]["pinchThreshold"], 0.055, "input document untouched")

    def test_solo_promotion_homes_and_refusals(self) -> None:
        current = copy.deepcopy(RECIPE)
        run = copy.deepcopy(RECIPE)
        run["actionBindings"]["select"]["primitiveId"] = "pinch-release"
        run["modelOverrides"]["hands"] = "backend:apple-vision-hands"
        run["calibrationOverrides"]["pinchThreshold"] = 0.06
        res = promote_into(copy.deepcopy(HUB_DOC), SOLO_TARGET, current, run, note="n")
        self.assertTrue(res["ok"], res)
        d = res["defaults"]
        self.assertEqual(d["categoryDefaults"]["hands"], "backend:apple-vision-hands")
        ov = d["gymScenarioOverrides"]["solo-hands"]
        self.assertEqual(ov["actionBindings"]["select"]["primitiveId"], "pinch-release")
        self.assertEqual(ov["calibrationOverrides"], {"pinchThreshold": 0.06}, "only the changed key, never mirrorX")

        # A setting with no home in solo Gym refuses the whole promotion, naming it.
        run2 = copy.deepcopy(RECIPE)
        run2["interactionConfig"]["bimanualGraceMs"] = 72
        res2 = promote_into(copy.deepcopy(HUB_DOC), SOLO_TARGET, current, run2, note="n")
        self.assertFalse(res2["ok"])
        self.assertIn("interactionConfig.bimanualGraceMs", res2["error"])

        # Camera facts never travel.
        run3 = copy.deepcopy(RECIPE)
        run3["calibrationOverrides"]["mirrorX"] = False
        self.assertFalse(promote_into(copy.deepcopy(HUB_DOC), SOLO_TARGET, current, run3, note="n")["ok"])
        self.assertFalse(promote_into(copy.deepcopy(HUB_DOC), SOLO_TARGET, current, copy.deepcopy(RECIPE), note="n")["ok"], "no change")

    def test_frame_exact_label_kinds_come_from_segments(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "timeline.json").write_text(json.dumps({"segments": [{"state": "palm"}, {"state": "pinch"}, {"state": "palm"}]}))
            self.assertEqual(_label_kinds(d, "frame_exact", None), ["palm", "pinch"])
            self.assertEqual(_label_kinds(d, "event_windows", [{"kind": "select"}, {"kind": "rest"}]), ["rest", "select"])


class TestArena(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.vault_dir = self.tmp / "datasets"
        self.clip = self.tmp / "take.mp4"
        if not _make_synthetic_mp4(self.clip, duration_sec=3.0, fps=30):
            self.skipTest("ffmpeg unavailable")
        self.router = PerceptionRouter(worker_mode="inproc", profiles_path=self.tmp / "tracker-profiles.json")
        self.router.save_defaults(copy.deepcopy(HUB_DOC))

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _serve(self) -> int:
        ingest = TrackerBlackmagicIngest(srt_port=0, settings_port=0, phone_state_path=self.tmp / "phone.json")
        srv = TrackerThreadingServer(("127.0.0.1", 0), make_handler(ingest, self.router, port=0, datasets_dir=self.vault_dir))
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        return srv.server_address[1]

    def _call(self, port: int, method: str, path: str, body: object | None = None, raw: bytes | None = None, ctype: str = "application/json"):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        conn.request(method, path, body=data, headers={"Content-Type": ctype} if data is not None else {})
        resp = conn.getresponse()
        text = resp.read().decode()
        conn.close()
        try:
            out = json.loads(text or "{}")
        except ValueError:
            out = {"text": text}
        out["_status"] = resp.status
        return out

    def _label_page(self, port: int, cid: str) -> str:
        """The labelling page, through the old address's redirect into the study's folder."""
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
        conn.request("GET", f"/api/datasets/{cid}/label")
        resp = conn.getresponse()
        resp.read()
        conn.close()
        self.assertEqual(resp.status, 302)
        loc = resp.getheader("Location")
        self.assertTrue(loc.endswith(f"/footage/{cid}/label.html"), loc)
        return self._call(port, "GET", loc)["text"]

    def _record_gym(self, port: int, context: dict | None = None, extra: dict | None = None) -> str:
        meta = {
            "origin": "gym-capture",
            "projectId": "tracker",
            "surface": "gym",
            "study": "solo-hands",
            "studyTitle": "Gym · Hands",
            "studyLabels": {"kinds": ["select", "rest"]},
            "defaultsTarget": SOLO_TARGET,
            "scenarioId": "solo-hands",
            "mirrorX": True,
            "recipe": RECIPE,
            "activeModels": {"hands": "browser:mediapipe-hands"},
            **({"context": context} if context else {}),
            **(extra or {}),
        }
        body, ctype = multipart([
            ("meta", "session_meta.json", "application/json", json.dumps(meta).encode()),
            ("raw", "raw.mp4", "video/mp4", self.clip.read_bytes()),
            ("live_trace", "live_trace.jsonl", "application/x-ndjson", trace_rows()),
        ])
        res = self._call(port, "POST", "/api/datasets/ingest", raw=body, ctype=ctype)
        self.assertEqual(res["_status"], 201, res)
        return res["summary"]["id"]

    def test_gym_recording_lands_with_explicit_empty_context_then_fills_in(self) -> None:
        port = self._serve()
        cid = self._record_gym(port)
        rec = self._call(port, "GET", f"{GYM}/record.json")
        self.assertEqual(rec["study"]["labels"]["kinds"], ["select", "rest"])
        self.assertEqual(rec["study"]["defaultsTarget"], SOLO_TARGET)
        # No goal yet: the study says so before anything else, and the asks are listed.
        self.assertEqual(rec["readiness"]["state"], "needs-context")
        self.assertFalse(rec["readiness"]["arenaReady"])
        arena = {i["id"]: i for i in rec["arena"]}
        self.assertFalse(arena["goal"]["ok"])
        self.assertTrue(arena["footage"]["ok"])
        self.assertFalse(arena["subjective"]["ok"])
        self.assertIn("What were you trying to do", arena["subjective"]["next"])
        self.assertEqual(rec["clips"][0]["context"]["missing"], ["goal", "feelsWrong"])

        readme = self._call(port, "GET", f"{GYM}/README.md")["text"]
        self.assertIn("Missing context: ask the person, never guess", readme)
        self.assertIn("What should this study find out?", readme)

        # The person answers; the clip and the study pick it up.
        res = self._call(port, "POST", f"/api/datasets/{cid}/context", {"goal": "Click the orb", "feelsWrong": "Clicks land late", "by": "Will"})
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["context"]["missing"], [])
        self.assertEqual(self._call(port, "GET", f"/api/datasets/{cid}/context")["context"]["feelsWrong"], "Clicks land late")
        self.assertTrue(self._call(port, "POST", f"{GYM}/definition", {"question": "Do clicks land when I pinch?", "success": "Every pinch clicks once"})["ok"])
        rec = self._call(port, "GET", f"{GYM}/record.json")
        self.assertEqual(rec["readiness"]["state"], "needs-gold")
        arena = {i["id"]: i for i in rec["arena"]}
        self.assertTrue(arena["goal"]["ok"] and arena["subjective"]["ok"])
        self.assertFalse(arena["gold"]["ok"])
        self.assertIn("Draft IN/OUT windows", arena["gold"]["next"])

        page = self._call(port, "GET", f"/api/studies/tracker/gym/solo-hands/footage/{cid}/clip.html")["text"]
        self.assertIn("Clicks land late", page)

    def test_context_given_at_record_time(self) -> None:
        port = self._serve()
        cid = self._record_gym(port, context={"goal": "Pinch to click", "feelsWrong": "nothing"})
        d = study_dir(self.vault_dir, "tracker", "gym", "solo-hands") / "footage" / cid
        ctx = clip_context(d)
        self.assertEqual((ctx["goal"], ctx["feelsWrong"], ctx["missing"]), ("Pinch to click", "nothing", []))

    def test_promote_into_gym_defaults_is_gated_then_writes_the_hub_document(self) -> None:
        port = self._serve()
        cid = self._record_gym(port)
        sd = study_dir(self.vault_dir, "tracker", "gym", "solo-hands")
        cur = self._call(port, "GET", f"{GYM}/defaults")
        self.assertTrue(cur["ok"], cur)
        self.assertEqual(cur["recipe"]["actionBindings"]["select"]["primitiveId"], "pinch-down")
        self.assertEqual(cur["recordedFrom"], cid)

        run = copy.deepcopy(cur["recipe"])
        run["actionBindings"]["select"]["primitiveId"] = "pinch-release"
        res = self._call(port, "POST", f"/api/datasets/{cid}/runs", {"runId": "exp-release", "kind": "replay", "config": {"recipe": run}, "trace": [json.loads(x) for x in trace_rows().decode().splitlines()]})
        self.assertEqual(res["_status"], 201, res)

        refused = self._call(port, "POST", f"{GYM}/promote", {"runId": "exp-release"})
        self.assertEqual(refused["_status"], 409)
        self.assertIn("isn't a promotable winner", refused["error"])
        self.assertIn("isn't a good arena", refused["error"])
        self.assertNotIn("gymScenarioOverrides", self.router.get_defaults()["defaults"])

        append_log(sd, "experiment", candidate={"runId": "exp-release"}, verdict="PROMOTABLE", promotable=True)
        still = self._call(port, "POST", f"{GYM}/promote", {"runId": "exp-release"})
        self.assertEqual(still["_status"], 409, "a winner on a study with no goal or gold is still refused")
        forced = self._call(port, "POST", f"{GYM}/promote", {"runId": "exp-release", "force": True, "by": "test"})
        self.assertTrue(forced["ok"], forced)
        self.assertEqual([c["path"] for c in forced["changes"]], ["actionBindings.select.primitiveId"])
        saved = json.loads((self.tmp / "tracker-defaults.json").read_text())
        self.assertEqual(saved["gymScenarioOverrides"]["solo-hands"]["actionBindings"]["select"]["primitiveId"], "pinch-release")
        # The study's current defaults now read the promoted value; promoting again is a no-op refusal.
        self.assertEqual(self._call(port, "GET", f"{GYM}/defaults")["recipe"]["actionBindings"]["select"]["primitiveId"], "pinch-release")
        again = self._call(port, "POST", f"{GYM}/promote", {"runId": "exp-release", "force": True})
        self.assertIn("already match", again["error"])
        log = (sd / "log.jsonl").read_text()
        self.assertIn("Promoted run exp-release into Gym solo scenario 'solo-hands'", log)
        # The study keeps where it started (its first recording's saved defaults) and every promoted change.
        j = self._call(port, "GET", f"{GYM}/record.json")["journey"]
        self.assertEqual(j["start"]["fromRecording"], cid)
        self.assertEqual(j["startGestures"]["select"], "pinch-down")
        self.assertEqual([(c["path"], c["from"], c["to"]) for c in j["changes"]], [("actionBindings.select.primitiveId", "pinch-down", "pinch-release")])
        self.assertEqual(j["diff"], [{"path": "actionBindings.select.primitiveId", "start": "pinch-down", "now": "pinch-release"}])
        self.assertFalse(j["same"])
        self.assertIn("Where we started, where we are", (sd / "index.html").read_text())

    def _get_bytes(self, port: int, path: str) -> tuple[int, str, bytes]:
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
        conn.request("GET", path)
        resp = conn.getresponse()
        body = resp.read()
        conn.close()
        return resp.status, resp.getheader("Content-Type") or "", body

    def test_frame_sheets_from_the_original_video_and_the_label_page_context(self) -> None:
        port = self._serve()
        cid = self._record_gym(port)
        status, ctype, body = self._get_bytes(port, f"/api/datasets/{cid}/sheet?from=0&to=2&fps=2")
        self.assertEqual((status, ctype), (200, "image/jpeg"))
        self.assertEqual(body[:2], b"\xff\xd8")
        times = self._call(port, "GET", f"/api/datasets/{cid}/sheet?from=0&to=2&fps=2&format=json")
        self.assertEqual(times["times"], [0.0, 0.5, 1.0, 1.5, 2.0])
        self.assertTrue(times["source"].startswith(("playback", "raw")))

        # An agent drafts one window; its IN/OUT strip is 2 rows of 2k+1 frames around each boundary.
        saved = self._call(port, "POST", f"/api/datasets/{cid}/events", {"windows": [{"kind": "select", "startSec": 1.0, "endSec": 1.5, "confirmed": False, "draftedBy": "agent-x"}]})
        self.assertTrue(saved["ok"], saved)
        strip = self._call(port, "GET", f"/api/datasets/{cid}/sheet?window=1&fps=10&pad=0.3&format=json")
        self.assertEqual(len(strip["times"]), 14)
        self.assertEqual(strip["times"][3], 1.0)
        self.assertEqual(self._call(port, "GET", f"/api/datasets/{cid}/sheet?window=2")["_status"], 400)

        # The labelling page shows the goal (missing here) and who drafted each window.
        page = self._label_page(port, cid)
        data = json.loads(page.split("const D = ", 1)[1].split(";\nconst FPS", 1)[0])
        self.assertEqual(data["study"]["missing"], ["goal", "success"])
        self.assertEqual(data["context"]["missing"], ["goal", "feelsWrong"])
        self.assertEqual(data["events"]["windows"][0]["draftedBy"], "agent-x")
        self.assertIn("Review drafts", page)

    def test_promotion_refuses_when_the_defaults_moved_since_the_experiment(self) -> None:
        port = self._serve()
        cid = self._record_gym(port)
        sd = study_dir(self.vault_dir, "tracker", "gym", "solo-hands")
        cur = self._call(port, "GET", f"{GYM}/defaults")
        run = copy.deepcopy(cur["recipe"])
        run["actionBindings"]["select"]["primitiveId"] = "pinch-release"
        self._call(port, "POST", f"/api/datasets/{cid}/runs", {"runId": "exp-a", "kind": "replay", "config": {"recipe": run}, "trace": [json.loads(x) for x in trace_rows().decode().splitlines()]})
        append_log(sd, "experiment", candidate={"runId": "exp-a"}, verdict="PROMOTABLE", promotable=True, baselineSha="0000000000000000")
        stale = self._call(port, "POST", f"{GYM}/promote", {"runId": "exp-a"})
        self.assertEqual(stale["_status"], 409)
        self.assertIn("changed since this experiment ran", stale["error"])
        append_log(sd, "experiment", candidate={"runId": "exp-a"}, verdict="PROMOTABLE", promotable=True, baselineSha=cur["sha"])
        fresh = self._call(port, "POST", f"{GYM}/promote", {"runId": "exp-a"})
        self.assertNotIn("changed since", fresh["error"], "same defaults as the experiment saw: only the arena blocks it")

    def test_every_page_shows_the_loop_and_the_one_thing_the_person_should_do_next(self) -> None:
        port = self._serve()
        cid = self._record_gym(port)
        sd = study_dir(self.vault_dir, "tracker", "gym", "solo-hands")

        def steps() -> dict:
            return {x["id"]: x for x in self._call(port, "GET", f"{GYM}/record.json")["loop"]}

        st = steps()
        self.assertEqual([x for x in st], ["goal", "win", "footage", "labels", "results", "ship"])
        self.assertEqual((st["goal"]["state"], st["goal"]["current"]), ("you", True), "no goal yet: that's the person's first step")
        self.assertEqual(st["win"]["state"], "waiting", "the measurements come from the person's words, so they wait for them")
        self.assertEqual(st["footage"]["state"], "done")
        self.assertEqual(st["labels"]["state"], "agent", "nothing labelled yet: the agent drafts and checks first")
        self.assertEqual(st["results"]["state"], "waiting")

        self._call(port, "POST", f"{GYM}/definition", {"question": "Do clicks land when I pinch?", "success": "Every pinch clicks once"})
        st = steps()
        self.assertEqual(st["goal"]["state"], "waiting", "nothing is asked up front: what felt wrong is asked after recording")
        page = self._call(port, "GET", f"{GYM}/index.html")["text"]
        self.assertIn('<ol class="loop"', page)
        self.assertIn('aria-current="step"', page)
        self.assertNotIn("<textarea id=\"ideal\"", page, "no up-front forms for the person")
        self.assertNotIn("Confirm this win", page, "a person is never asked to confirm measurements")
        # Their note after recording is what's wrong now, in their words.
        self.assertTrue(self._call(port, "POST", f"/api/datasets/{cid}/context", {"goal": "Click the orb", "feelsWrong": "It clicks when my hand is just resting", "by": "Will"})["ok"])
        st = steps()
        self.assertEqual(st["goal"]["state"], "done")
        self.assertTrue(self._call(port, "POST", f"{GYM}/feel", {"pains": [{"text": "It clicks when my hand is just resting", "source": "note after recording"}], "by": "agent:test", "saidBy": "Will"})["ok"])
        st = steps()
        self.assertEqual((st["goal"]["state"], st["win"]["state"], st["win"]["todo"]), ("done", "agent", "Turn your words into measurements"))
        self._call(port, "POST", f"{GYM}/win", {"targets": [{"metric": "phantomSelects", "pain": "p1"}], "by": "agent:test"})
        st = steps()
        self.assertEqual((st["win"]["state"], st["win"]["todo"]), ("agent", "Lock the measurements before any result"))
        page = self._call(port, "GET", f"{GYM}/index.html")["text"]
        self.assertIn("You said:</span> “It clicks when my hand is just resting”", page)
        self.assertIn("selects you didn&#x27;t make, at least 1 fewer", page)
        you, system = page.split('data-panel="you"', 1)[1].split('data-panel="system"', 1)
        self.assertIn('data-panel="system" hidden', page, "the agents' material is a separate tab, hidden by default")
        self.assertIn("It clicks when my hand is just resting", you, "the person's tab: goal, issues, footage")
        self.assertNotIn("You said:", you)
        self.assertNotIn('<ol class="loop"', you)
        self.assertIn("You said:", system)
        # A drafted label asks the person to confirm it, on its labelling page.
        self._call(port, "POST", f"/api/datasets/{cid}/events", {"draftedFrom": ["raw.mp4"], "windows": [{"kind": "select", "startSec": 1.0, "endSec": 1.4, "confirmed": False, "draftedBy": "agent:test"}]})
        st = steps()
        self.assertEqual((st["labels"]["state"], st["labels"]["href"]), ("you", f"footage/{cid}/label.html"))
        # The recording's two pages carry the same loop, each step linking back to the study page.
        clip = (sd / "footage" / cid / "clip.html").read_text()
        self.assertIn('<ol class="loop"', clip)
        self.assertIn('href="../../index.html#win"', clip)
        label = self._call(port, "GET", f"{GYM}/footage/{cid}/label.html")["text"]
        self.assertIn('<ol class="loop"', label)
        # The screen's index puts the studies waiting on the person first, with their next step.
        index = self._call(port, "GET", "/api/studies/tracker/gym/index.html")["text"]
        self.assertIn("1 of 1 study needs you", index)
        self.assertIn(f'href="solo-hands/footage/{cid}/label.html">Confirm labels<', index)

    def test_the_person_says_what_it_should_feel_like_and_the_agent_locks_measurements_from_their_words(self) -> None:
        port = self._serve()
        self._record_gym(port)
        sd = study_dir(self.vault_dir, "tracker", "gym", "solo-hands")
        # An agent may only quote the person, word for word, saying where they said it.
        self.assertEqual(self._call(port, "POST", f"{GYM}/feel", {"pains": ["It double clicks"], "by": "agent:test"})["_status"], 400)
        self.assertEqual(self._call(port, "POST", f"{GYM}/feel", {"pains": ["It double clicks"], "by": "agent:test", "saidBy": "Will"})["_status"], 400)
        quoted = self._call(port, "POST", f"{GYM}/feel", {"pains": [{"text": "It double clicks", "source": "chat, 4 Dec"}], "by": "agent:test", "saidBy": "Will"})
        self.assertTrue(quoted["ok"], quoted)
        self.assertEqual((quoted["feel"]["by"], quoted["feel"]["via"], quoted["feel"]["pains"][0]["id"]), ("Will", "agent:test", "p1"))
        # The person adds the ideal and a second pain point; ids stay stable.
        mine = self._call(port, "POST", f"{GYM}/feel", {"ideal": "One pinch, one click", "pains": [{"id": "p1", "text": "It double clicks", "bothers": "a lot", "source": "chat, 4 Dec"}, {"text": "Resting hands click"}], "by": "Will"})
        self.assertEqual([(p["id"], p["bothers"]) for p in mine["feel"]["pains"]], [("p1", "a lot"), ("p2", None)])
        # Measurements must come from those words before the agent can lock them.
        self.assertIn("hasn't given", self._call(port, "POST", f"{GYM}/win", {"targets": [{"metric": "phantomSelects", "pain": "p9"}], "by": "agent:test"})["error"])
        self._call(port, "POST", f"{GYM}/win", {"targets": [{"metric": "phantomSelects"}], "by": "agent:test"})
        sha = self._call(port, "GET", f"{GYM}/win")["sha"]
        self.assertIn("must come from the person's words", self._call(port, "POST", f"{GYM}/win/lock", {"by": "agent:test", "sha": sha})["error"])
        self._call(port, "POST", f"{GYM}/win", {"targets": [{"metric": "phantomSelects", "pain": "p2"}, {"metric": "selectMisses", "from": "question"}], "by": "agent:test"})
        w = self._call(port, "GET", f"{GYM}/win")
        self.assertEqual([g["measures"] for g in w["byPain"]], [[], ["selects you didn't make, at least 1 fewer"], ["missed selects, at least 1 fewer"]])
        locked = self._call(port, "POST", f"{GYM}/win/lock", {"by": "agent:test", "sha": w["sha"]})
        self.assertTrue(locked["ok"], locked)
        self.assertEqual(self._call(port, "GET", f"{GYM}/record.json")["loop"][1]["state"], "done")
        # "That's not what I meant" unlocks it: the agent redrafts and locks again; promotion waits.
        self.assertTrue(self._call(port, "POST", f"{GYM}/win/feedback", {"text": "Double clicks matter more than misses", "by": "Will"})["ok"])
        rec = self._call(port, "GET", f"{GYM}/record.json")
        self.assertEqual((rec["loop"][1]["state"], rec["loop"][1]["todo"]), ("agent", "Redraft the measurements: you said they aren't what you meant"))
        self.assertIn("redraft them first", self._call(port, "POST", f"{GYM}/win/lock", {"by": "agent:test", "sha": w["sha"]})["error"])
        self._call(port, "POST", f"{GYM}/win", {"targets": [{"metric": "phantomSelects", "pain": "p1"}], "by": "agent:test"})
        w = self._call(port, "GET", f"{GYM}/win")
        self.assertEqual(w["openFeedback"], [])
        self.assertTrue(self._call(port, "POST", f"{GYM}/win/lock", {"by": "agent:test", "sha": w["sha"]})["ok"])
        log = (sd / "log.jsonl").read_text()
        for ev in ("feel_saved", "win_feedback", "win_confirmed"):
            self.assertIn(f'"event": "{ev}"', log)

    def test_what_counts_as_a_win_is_drafted_by_an_agent_confirmed_by_a_person_and_gates_promotion(self) -> None:
        port = self._serve()
        cid = self._record_gym(port)
        sd = study_dir(self.vault_dir, "tracker", "gym", "solo-hands")
        w = self._call(port, "GET", f"{GYM}/win")
        self.assertEqual((w["status"], w["plain"]), ("none", "Not stated yet."))
        arena = {i["id"]: i for i in self._call(port, "GET", f"{GYM}/record.json")["arena"]}
        self.assertFalse(arena["win"]["ok"])
        self.assertTrue(arena["win"]["required"])

        bad = self._call(port, "POST", f"{GYM}/win", {"targets": [{"metric": "notAMetric"}], "by": "agent:test"})
        self.assertEqual(bad["_status"], 400)
        self.assertIn("unknown metric", bad["error"])
        self.assertEqual(self._call(port, "POST", f"{GYM}/win", {"targets": [], "guards": [{"metric": "selectMisses"}]})["_status"], 400)
        drafted = self._call(port, "POST", f"{GYM}/win", {"targets": [{"metric": "phantomSelects"}], "guards": [{"metric": "selectMisses"}], "why": "the person said resting hands click", "by": "agent:test"})
        self.assertTrue(drafted["ok"], drafted)
        self.assertEqual(drafted["win"]["targets"], [{"metric": "phantomSelects", "minGain": 1, "margin": 0}], "amounts come from the scorer's suggestions")
        w = self._call(port, "GET", f"{GYM}/win")
        self.assertEqual(w["status"], "draft")
        self.assertIn("selects you didn't make: at least 1 fewer", w["plain"])
        self.assertIn("missed selects: no worse", w["plain"])
        page = (sd / "index.html").read_text()
        self.assertIn("How we&#x27;ll know it&#x27;s better", page)
        self.assertNotIn("Confirm this win", page, "people aren't asked to confirm measurements")

        # Only a person confirms, and only the win they were shown.
        self.assertIn("hasn't said what's wrong", self._call(port, "POST", f"{GYM}/win/confirm", {"by": "agent:test", "sha": w["sha"]})["error"], "an agent locks only measurements built from the person's words")
        self.assertIn("changed since", self._call(port, "POST", f"{GYM}/win/confirm", {"by": "Will", "sha": "0" * 16})["error"])
        ok = self._call(port, "POST", f"{GYM}/win/confirm", {"by": "Will", "sha": w["sha"]})
        self.assertTrue(ok["ok"], ok)
        w = self._call(port, "GET", f"{GYM}/win")
        self.assertEqual((w["status"], w["confirmed"]["by"]), ("confirmed", "Will"))
        arena = {i["id"]: i for i in self._call(port, "GET", f"{GYM}/record.json")["arena"]}
        self.assertTrue(arena["win"]["ok"])
        # New wording, same targets and guards: still confirmed. Different targets: a person confirms again.
        self.assertEqual(self._call(port, "POST", f"{GYM}/win", {"targets": [{"metric": "phantomSelects"}], "guards": [{"metric": "selectMisses"}], "why": "reworded", "by": "agent:test"})["win"]["confirmed"]["by"], "Will")
        self._call(port, "POST", f"{GYM}/win", {"targets": [{"metric": "phantomSelects", "minGain": 2}], "guards": [{"metric": "selectMisses"}], "by": "agent:test"})
        self.assertEqual(self._call(port, "GET", f"{GYM}/win")["status"], "draft")
        log = (sd / "log.jsonl").read_text()
        self.assertIn('"event": "win_confirmed"', log)
        self.assertIn('"previousSha"', log)

        # Promotion: only a result judged by the current confirmed win.
        w = self._call(port, "GET", f"{GYM}/win")
        self._call(port, "POST", f"{GYM}/win/confirm", {"by": "Will", "sha": w["sha"]})
        cur = self._call(port, "GET", f"{GYM}/defaults")
        run = copy.deepcopy(cur["recipe"])
        run["actionBindings"]["select"]["primitiveId"] = "pinch-release"
        self._call(port, "POST", f"/api/datasets/{cid}/runs", {"runId": "exp-w", "kind": "replay", "config": {"recipe": run}, "trace": [json.loads(x) for x in trace_rows().decode().splitlines()]})
        append_log(sd, "experiment", experimentId="x", candidate={"runId": "exp-w"}, verdict="PROVEN_BETTER", promotable=True, baselineSha=cur["sha"], winSha="0" * 16, winConfirmed=True)
        refused = self._call(port, "POST", f"{GYM}/promote", {"runId": "exp-w"})
        self.assertIn("wasn't judged by the study's current confirmed win", refused["error"])
        append_log(sd, "experiment", experimentId="x", candidate={"runId": "exp-w"}, verdict="PROVEN_BETTER", promotable=True, baselineSha=cur["sha"], winSha=w["sha"], winConfirmed=True)
        refused = self._call(port, "POST", f"{GYM}/promote", {"runId": "exp-w"})
        self.assertNotIn("confirmed win", refused.get("error") or "", "judged by the current win: only the arena can block it now")

    def test_a_withdrawn_result_is_marked_on_the_page_and_never_promotes(self) -> None:
        port = self._serve()
        cid = self._record_gym(port)
        sd = study_dir(self.vault_dir, "tracker", "gym", "solo-hands")
        cur = self._call(port, "GET", f"{GYM}/defaults")
        run = copy.deepcopy(cur["recipe"])
        run["actionBindings"]["select"]["primitiveId"] = "pinch-release"
        self._call(port, "POST", f"/api/datasets/{cid}/runs", {"runId": "exp-a", "kind": "replay", "config": {"recipe": run}, "trace": [json.loads(x) for x in trace_rows().decode().splitlines()]})
        entry = append_log(sd, "experiment", experimentId="vis", candidate={"runId": "exp-a"}, verdict="PROVEN_BETTER", promotable=True, baselineSha=cur["sha"])
        nothing = self._call(port, "POST", f"{GYM}/log", {"event": "withdrawal", "experimentId": "other", "reason": "x"})
        self.assertEqual(nothing["_status"], 400, nothing)
        res = self._call(port, "POST", f"{GYM}/log", {"event": "withdrawal", "experimentId": "vis", "from": entry["at"], "to": entry["at"], "reason": "its reference starved inside the pinches", "by": "agent:test"})
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["entry"]["entries"], 1)
        rec = self._call(port, "GET", f"{GYM}/record.json")
        self.assertEqual(rec["experiments"][-1]["withdrawn"]["reason"], "its reference starved inside the pinches")
        refused = self._call(port, "POST", f"{GYM}/promote", {"runId": "exp-a"})
        self.assertEqual(refused["_status"], 409)
        self.assertIn("withdrawn (its reference starved inside the pinches)", refused["error"])
        page = (sd / "index.html").read_text()
        self.assertIn("Withdrawn", page)
        self.assertIn("<s class=\"muted\">PROVEN_BETTER</s>", page)
        self.assertIn('"event": "experiment"', (sd / "log.jsonl").read_text(), "the result stays in the log")

    def test_a_study_started_from_a_goal_learns_its_defaults_home_from_its_first_gym_recording(self) -> None:
        port = self._serve()
        made = self._call(port, "POST", "/api/studies", {"projectId": "tracker", "surface": "gym", "id": "solo-hands", "question": "Does a resting hand click?"})
        self.assertTrue(made["ok"], made)
        self.assertFalse(made["study"].get("defaultsTarget"))
        self._record_gym(port)
        rec = self._call(port, "GET", f"{GYM}/record.json")
        self.assertEqual(rec["study"]["defaultsTarget"], SOLO_TARGET)
        self.assertEqual(rec["study"]["question"], "Does a resting hand click?", "the person's goal stays")
        row = next(s for s in self._call(port, "GET", "/api/studies?projectId=tracker")["studies"] if s["id"] == "solo-hands")
        self.assertEqual(row["defaultsTarget"], SOLO_TARGET)

    def test_the_baseline_is_the_saved_defaults_not_what_was_tuned_live(self) -> None:
        port = self._serve()
        live = copy.deepcopy(RECIPE)
        live["calibrationOverrides"]["pinchThreshold"] = 0.07  # tuned live during the take, never saved
        self._record_gym(port, extra={"recipe": live, "savedRecipe": copy.deepcopy(RECIPE)})
        first = self._call(port, "GET", f"{GYM}/defaults")
        self.assertEqual(first["recipe"]["calibrationOverrides"]["pinchThreshold"], 0.055)
        self.assertEqual(first["liveUnsaved"], ["calibrationOverrides.pinchThreshold"])
        live2 = copy.deepcopy(RECIPE)
        live2["actionBindings"]["select"]["primitiveId"] = "pinch-release"
        self._record_gym(port, extra={"recipe": live2, "savedRecipe": copy.deepcopy(RECIPE)})
        second = self._call(port, "GET", f"{GYM}/defaults")
        self.assertEqual(second["sha"], first["sha"], "a new take with different live tuning doesn't move the baseline")

    def test_saving_defaults_from_an_older_client_keeps_promoted_overrides(self) -> None:
        doc = copy.deepcopy(HUB_DOC)
        doc["gymScenarioOverrides"] = {"solo-hands": {"actionBindings": {"select": {"primitiveId": "pinch-release"}}}}
        self.router.save_defaults(doc)
        self.router.save_defaults(copy.deepcopy(HUB_DOC))  # a client that doesn't know the key
        kept = self.router.get_defaults()["defaults"]["gymScenarioOverrides"]
        self.assertEqual(kept["solo-hands"]["actionBindings"]["select"]["primitiveId"], "pinch-release")

    def test_the_screen_the_person_saw_is_stored_and_shown_as_the_as_recorded_video(self) -> None:
        port = self._serve()
        meta = {"origin": "gym-capture", "schemaId": "hand-4state-v1", "projectId": "tracker", "surface": "gym", "study": "solo-hands",
                "defaultsTarget": SOLO_TARGET, "mirrorX": True, "recipe": RECIPE, "screenCaptured": True, "screenStartOffsetMs": 40}
        body, ctype = multipart([
            ("meta", "session_meta.json", "application/json", json.dumps(meta).encode()),
            ("raw", "raw.mp4", "video/mp4", self.clip.read_bytes()),
            ("screen", "screen.mp4", "video/mp4", self.clip.read_bytes()),
            ("live_trace", "live_trace.jsonl", "application/x-ndjson", trace_rows()),
        ])
        res = self._call(port, "POST", "/api/datasets/ingest", raw=body, ctype=ctype)
        self.assertEqual(res["_status"], 201, res)
        cid = res["summary"]["id"]
        d = study_dir(self.vault_dir, "tracker", "gym", "solo-hands") / "footage" / cid
        self.assertTrue((d / "screen.mp4").is_file())
        self.assertTrue(json.loads((d / "manifest.json").read_text())["hasScreen"])
        from datasets.studies import clip_record
        from datasets.study_pages import _run_video

        self.assertIn("screen.mp4", [f["file"] for f in clip_record(d)["useData"]])
        self.assertEqual(_run_video(d, {"id": "as-recorded", "kind": "as-recorded"}), "screen.mp4")
        # Like the overlay, it's use data: the labelling page never loads it.
        self.assertNotIn("screen", self._label_page(port, cid).split("const D = ")[1].split("const FPS")[0])

    def test_label_attributes_are_declared_on_the_study_and_editable_on_the_labelling_page(self) -> None:
        port = self._serve()
        cid = self._record_gym(port)
        attrs = {"hand": ["left", "right"], "nearFace": "boolean"}
        res = self._call(port, "POST", f"{GYM}/definition", {"labels": {"kinds": ["grab", "hold", "rest"], "attributes": attrs}})
        self.assertTrue(res["ok"], res)
        rec = self._call(port, "GET", f"{GYM}/record.json")
        self.assertEqual(rec["study"]["labels"]["attributes"], attrs)
        page = self._label_page(port, cid)
        data = json.loads(page.split("const D = ", 1)[1].split(";\nconst FPS", 1)[0])
        self.assertEqual(data["attributes"], attrs)
        self.assertIn("data-attr", page)
        bad = self._call(port, "POST", f"{GYM}/definition", {"labels": {"attributes": {"hand": 3}}})
        self.assertFalse(bad.get("ok"))
        # Contiguous labelling: every second gets exactly one label, and the page enforces it.
        self.assertTrue(self._call(port, "POST", f"{GYM}/definition", {"labels": {"contiguous": True, "kinds": ["grab", "hold", "aim", "rest", "unclear"]}})["ok"])
        page = self._label_page(port, cid)
        data = json.loads(page.split("const D = ", 1)[1].split(";\nconst FPS", 1)[0])
        self.assertTrue(data["contiguous"])
        self.assertEqual(data["attributes"], attrs, "a partial labels update keeps the attributes")
        self.assertIn("loops exactly from its IN to its OUT", page)

    def test_app_studies_have_no_hub_defaults(self) -> None:
        port = self._serve()
        self._call(port, "POST", "/api/studies", {"projectId": "telescope", "surface": "motor", "id": "select-dismiss", "question": "Q?"})
        res = self._call(port, "GET", "/api/studies/telescope/motor/select-dismiss/defaults")
        self.assertEqual(res["_status"], 409)
        self.assertIn("--goal", res["error"])

    def test_win_supports_multi_pain_and_ideal_links(self) -> None:
        port = self._serve()
        self._record_gym(port)
        self._call(
            port,
            "POST",
            f"{GYM}/feel",
            {
                "ideal": "Immediate cursor return is critical",
                "idealSource": "recording note, 4 Dec",
                "pains": [
                    {"text": "select isn't working", "source": "chat, 4 Dec"},
                    {"text": "deselecting never worked", "source": "recording note, 4 Dec"},
                ],
                "by": "agent:test",
                "saidBy": "Will",
            },
        )
        drafted = self._call(
            port,
            "POST",
            f"{GYM}/win",
            {
                "targets": [
                    {"metric": "selectMisses", "minGainPct": 50, "minGainFloor": 1, "pains": ["p1", "p2"]},
                    {"metric": "phantomSelects", "from": "ideal"},
                ],
                "by": "agent:test",
            },
        )
        self.assertTrue(drafted["ok"], drafted)
        w = self._call(port, "GET", f"{GYM}/win")
        self.assertEqual(len(w["byPain"]), 3)
        self.assertEqual(w["byPain"][0]["measures"], ["missed selects, at least 50% lower"])
        self.assertEqual(w["byPain"][1]["measures"], ["missed selects, at least 50% lower"])
        self.assertTrue(w["byPain"][2]["fromIdeal"])
        self.assertEqual(w["byPain"][2]["measures"], ["selects you didn't make, at least 1 fewer"])
        locked = self._call(port, "POST", f"{GYM}/win/lock", {"by": "agent:test", "sha": w["sha"]})
        self.assertTrue(locked["ok"], locked)
        sd = study_dir(self.vault_dir, "tracker", "gym", "solo-hands")
        page = (sd / "index.html").read_text()
        self.assertIn("You said it should feel like:", page)
        self.assertNotIn("Nothing measured for this yet.", page)


if __name__ == "__main__":
    unittest.main()
