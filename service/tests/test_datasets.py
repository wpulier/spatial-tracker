"""Unit & integration tests for Spatial Tracker Ground-Truth Dataset Vault, Forge, Rubric, Evaluator & HTTP API."""
from __future__ import annotations

import http.client
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

SERVICE_DIR = Path(__file__).resolve().parent.parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from blackmagic import TrackerBlackmagicIngest
from datasets.evaluator import evaluate_trace_against_timeline, run_and_save_eval
from datasets.forge import forge_dataset
from datasets.rubric import evaluate_rubric
from datasets.vault import DatasetVault, validate_dataset_id
from router.engine_router import PerceptionRouter
from server import TrackerThreadingServer, make_handler


def _make_synthetic_mp4(dest: Path, duration_sec: float = 1.0, fps: int = 15) -> bool:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return False
    cmd = [
        ffmpeg,
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"testsrc=duration={duration_sec}:size=320x180:rate={fps}",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        str(dest),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    return res.returncode == 0 and dest.is_file()


class TestDatasetVaultAndEvaluator(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.vault_dir = Path(self._tmp.name) / "datasets"
        self.vault = DatasetVault(self.vault_dir)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_slug_validation_blocks_traversal(self) -> None:
        self.assertEqual(validate_dataset_id("valid-set_01.v2"), "valid-set_01.v2")
        for bad in ("../escape", "a/b", "..", "", "foo\\bar"):
            with self.assertRaises(ValueError):
                validate_dataset_id(bad)

    def test_evaluator_strict_debounced_nuance_and_latencies(self) -> None:
        # Build a clean 20-frame ground-truth timeline with:
        #   F01-F05: palm (soft_palm on F02-F03)
        #   F06:     pinch L (1f transition_skew lead-in!)
        #   F07-F12: double_pinch (flat_pad_pinch on F08-F09)
        #   F13:     palm (near_contact_excluded)
        #   F14-F18: pinch R
        #   F19-F20: palm
        dt = 1.0 / 30.0
        segments = [
            {"index": 1, "id": "SEG-01", "state": "palm", "label": "Palm", "action": "cursor", "intentRole": "primary", "leftPinched": False, "rightPinched": False, "inFrame": 1, "outFrame": 5, "frameCount": 5, "inSec": 0.0, "outSec": 5 * dt, "durationSec": 5 * dt, "inTimecode": "00:00.000", "outTimecode": "00:00.167"},
            {"index": 2, "id": "SEG-02", "state": "pinch", "label": "Pinch", "action": "pan_drag", "intentRole": "transition_skew", "leftPinched": True, "rightPinched": False, "inFrame": 6, "outFrame": 6, "frameCount": 1, "inSec": 5 * dt, "outSec": 6 * dt, "durationSec": dt, "inTimecode": "00:00.167", "outTimecode": "00:00.200"},
            {"index": 3, "id": "SEG-03", "state": "double_pinch", "label": "Zoom", "action": "zoom", "intentRole": "primary", "leftPinched": True, "rightPinched": True, "inFrame": 7, "outFrame": 12, "frameCount": 6, "inSec": 6 * dt, "outSec": 12 * dt, "durationSec": 6 * dt, "inTimecode": "00:00.200", "outTimecode": "00:00.400"},
            {"index": 4, "id": "SEG-04", "state": "palm", "label": "Palm", "action": "cursor", "intentRole": "primary", "leftPinched": False, "rightPinched": False, "inFrame": 13, "outFrame": 13, "frameCount": 1, "inSec": 12 * dt, "outSec": 13 * dt, "durationSec": dt, "inTimecode": "00:00.400", "outTimecode": "00:00.433"},
            {"index": 5, "id": "SEG-05", "state": "pinch", "label": "Pinch", "action": "pan_drag", "intentRole": "primary", "leftPinched": False, "rightPinched": True, "inFrame": 14, "outFrame": 18, "frameCount": 5, "inSec": 13 * dt, "outSec": 18 * dt, "durationSec": 5 * dt, "inTimecode": "00:00.433", "outTimecode": "00:00.600"},
            {"index": 6, "id": "SEG-06", "state": "palm", "label": "Palm", "action": "cursor", "intentRole": "primary", "leftPinched": False, "rightPinched": False, "inFrame": 19, "outFrame": 20, "frameCount": 2, "inSec": 18 * dt, "outSec": 20 * dt, "durationSec": 2 * dt, "inTimecode": "00:00.600", "outTimecode": "00:00.667"},
        ]
        frames = []
        for s in segments:
            for f in range(s["inFrame"], s["outFrame"] + 1):
                frames.append([f, round((f - 1) * dt, 4), s["index"], int(s["leftPinched"]), int(s["rightPinched"]), 0.5, 0.5, 0.3, 0.7])

        timeline = {
            "schemaId": "hand-4state-v1",
            "title": "Unit Test Timeline",
            "sourceVideo": {"totalFrames": 20, "durationSec": round(20 * dt, 4)},
            "segments": segments,
            "frames": frames,
            "nuanceAudit": {
                "edgeCases": [
                    {"id": "SP-1", "category": "soft_palm", "frame": 2, "endFrame": 3},
                    {"id": "SK-1", "category": "staggered_skew", "frame": 6, "endFrame": 6},
                    {"id": "FP-1", "category": "flat_pad_pinch", "frame": 8, "endFrame": 9},
                    {"id": "NC-1", "category": "near_contact_excluded", "frame": 13, "endFrame": 13},
                ]
            },
        }

        # Consumer Telescope `sim-footage.mjs`-style trace rows:
        #   - F01-F05: open-palm (100% soft palm rejection!)
        #   - F06:     open-palm (good skew debounce — no spurious pan!)
        #   - F07:     open-palm (1-frame onset lag on Zoom!)
        #   - F08-F12: two-hand-scale (100% flat-pad recall!)
        #   - F13:     grab-pan (false positive on near-contact!)
        #   - F14-F18: grab-pan (exact match!)
        #   - F19-F20: open-palm (exact match!)
        pred_gestures = (
            ["open-palm"] * 7
            + ["two-hand-scale"] * 5
            + ["grab-pan"] * 6
            + ["open-palm"] * 2
        )
        trace_rows = [
            {"seq": i + 1, "videoTimeSec": round(i * dt, 4), "gesture": g, "handsCount": 2}
            for i, g in enumerate(pred_gestures)
        ]

        ev = evaluate_trace_against_timeline(timeline, trace_rows, source_label="telescope-sim")
        m = ev["metrics"]
        self.assertEqual(m["nuance"]["softPalmRejectionRate"], 100.0)
        self.assertEqual(m["nuance"]["flatPadRecallRate"], 100.0)
        self.assertEqual(m["nuance"]["nearContactRejectionRate"], 0.0)
        self.assertEqual(m["nuance"]["skewStabilityScore"], 100.0)
        # Debounced accuracy excludes F06 skew edge -> 17/19 = 89.47% vs strict 17/20 = 85.0%
        self.assertEqual(m["frameAccuracy"], 85.0)
        self.assertGreater(m["debouncedFrameAccuracy"], m["frameAccuracy"])
        self.assertEqual(len(ev["disagreements"]), 3)  # F06 skew, F07 zoom onset lag, F13 false positive
        self.assertIn("Truth-vs-Actual Evaluation Scorecard", ev["markdownReport"])

    def test_end_to_end_forge_patch_promote_and_http_api(self) -> None:
        clip = Path(self._tmp.name) / "smoke.mp4"
        if not _make_synthetic_mp4(clip, duration_sec=0.8, fps=10):
            self.skipTest("ffmpeg unavailable")

        # Boot ephemeral :8770-style HTTP server bound to port 0
        ingest = TrackerBlackmagicIngest(srt_port=0, settings_port=0, phone_state_path=Path(self._tmp.name) / "phone.json")
        router = PerceptionRouter(worker_mode="inproc")
        handler_cls = make_handler(ingest, router, port=0, datasets_dir=self.vault_dir)
        srv = TrackerThreadingServer(("127.0.0.1", 0), handler_cls)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            # 1. Multipart ingest (raw + overlay + live_trace + meta)
            boundary = "----SpatialTrackerBoundary123"
            raw_bytes = clip.read_bytes()
            trace_lines = "\n".join(
                json.dumps({"seq": i + 1, "tMs": i * 100, "gesture": "open-palm", "handsCount": 1})
                for i in range(8)
            ).encode("utf-8")
            meta_bytes = json.dumps(
                {"title": "Smoke Dual Session", "schemaId": "hand-4state-v1", "origin": "gym-capture", "mirrorX": True, "userFlags": [{"tMs": 300, "note": "check"}]}
            ).encode("utf-8")

            parts = [
                f'--{boundary}\r\nContent-Disposition: form-data; name="meta"\r\nContent-Type: application/json\r\n\r\n'.encode() + meta_bytes,
                f'--{boundary}\r\nContent-Disposition: form-data; name="raw"; filename="raw.mp4"\r\nContent-Type: video/mp4\r\n\r\n'.encode() + raw_bytes,
                f'--{boundary}\r\nContent-Disposition: form-data; name="overlay"; filename="overlay.mp4"\r\nContent-Type: video/mp4\r\n\r\n'.encode() + raw_bytes,
                f'--{boundary}\r\nContent-Disposition: form-data; name="live_trace"; filename="live_trace.jsonl"\r\nContent-Type: application/x-ndjson\r\n\r\n'.encode() + trace_lines,
            ]
            body = b"\r\n".join(parts) + f"\r\n--{boundary}--\r\n".encode()

            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
            conn.request("POST", "/api/datasets/ingest", body=body, headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
            resp = conn.getresponse()
            ing_res = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 201)
            self.assertTrue(ing_res["ok"])
            ds_id = ing_res["summary"]["id"]
            self.assertTrue(ing_res["summary"]["hasOverlay"])
            self.assertTrue(ing_res["summary"]["hasLiveTrace"])

            # The hub stamps the tracker code it is running onto every live recording, and
            # fingerprints the whole original video.
            man = json.loads((self.vault_dir / "untagged" / ds_id / "manifest.json").read_text(encoding="utf-8"))
            self.assertIn("gitCommit", man["capture"]["trackerHub"])
            self.assertEqual(len(man["rawSha256Full"]), 64)
            self.assertEqual(man["evalDefaults"], {"mirror": 1, "mirrorSource": "recorded"})

            # The Node scorer's clip status reads INCOMPLETE until the gold pass is done.
            resolver = Path(__file__).resolve().parent.parent.parent / "scripts" / "lib" / "vault-resolver.mjs"
            js = (
                f"import {{ resolveDatasetRef, computeClipStatus }} from {json.dumps(str(resolver))};"
                "console.log(JSON.stringify(computeClipStatus(resolveDatasetRef(process.argv[1], { vaultDir: process.argv[2] }))));"
            )

            def node_clip_status(stage: str) -> dict:
                proc = subprocess.run(
                    ["node", "--input-type=module", "-e", js, str(self.vault_dir / stage / ds_id), str(self.vault_dir)],
                    capture_output=True,
                    text=True,
                    timeout=20,
                    check=False,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                return json.loads(proc.stdout)

            clip_status = node_clip_status("untagged")
            self.assertEqual(clip_status["status"], "INCOMPLETE")
            self.assertTrue(any("no labels" in r for r in clip_status["reasons"]), clip_status["reasons"])

            # 2. Synchronous Forge via API
            conn.request("POST", f"/api/datasets/{ds_id}/forge?sync=1", body=b"{}", headers={"Content-Type": "application/json"})
            resp = conn.getresponse()
            fg_res = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 200)
            self.assertTrue(fg_res["ok"])
            self.assertEqual(fg_res["stage"], "staging")
            self.assertGreaterEqual(fg_res["summary"]["totalFrames"], 6)
            self.assertIsNotNone(fg_res["autoEval"])
            # Forge keeps the recorded mirror, fingerprint and provenance.
            man_forged = json.loads((self.vault_dir / "staging" / ds_id / "manifest.json").read_text(encoding="utf-8"))
            for key in ("evalDefaults", "rawSha256Full", "capture"):
                self.assertEqual(man_forged[key], man[key], key)

            # 3. Range 206 streaming of playback.mp4
            conn.request("GET", f"/api/datasets/{ds_id}/files/playback.mp4", headers={"Range": "bytes=0-127"})
            resp = conn.getresponse()
            chunk = resp.read()
            self.assertEqual(resp.status, 206)
            self.assertEqual(len(chunk), 128)
            self.assertTrue(resp.getheader("Content-Range", "").startswith("bytes 0-127/"))

            # 4. Path traversal blocked
            conn.request("GET", f"/api/datasets/{ds_id}/files/..%2F..%2Findex.json")
            resp = conn.getresponse()
            resp.read()
            self.assertIn(resp.status, (400, 403, 404))

            # 5. PATCH must stay 405 on /api/datasets/* (preserves strict Hub PATCH invariant)
            conn.request("PATCH", f"/api/datasets/{ds_id}", body=b"{}", headers={"Content-Type": "application/json"})
            resp = conn.getresponse()
            resp.read()
            self.assertEqual(resp.status, 405)

            # 6. Patch timeline: toggle L contact on F2..F4 + sign off all candidates -> Promote to verified!
            patch_body = json.dumps(
                {
                    "frameOverrides": [{"inFrame": 2, "outFrame": 4, "leftPinched": True, "rightPinched": False}],
                    "reviewAll": True,
                }
            ).encode("utf-8")
            conn.request("POST", f"/api/datasets/{ds_id}/timeline", body=patch_body, headers={"Content-Type": "application/json"})
            resp = conn.getresponse()
            pt_res = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 200)
            self.assertTrue(pt_res["ok"])
            self.assertTrue(pt_res["rubricReport"]["passed"])

            conn.request("POST", f"/api/datasets/{ds_id}/promote", body=b"{}", headers={"Content-Type": "application/json"})
            resp = conn.getresponse()
            pr_res = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 200)
            self.assertTrue(pr_res["ok"])
            self.assertEqual(pr_res["summary"]["stage"], "verified")
            man_promoted = json.loads((self.vault_dir / "verified" / ds_id / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(man_promoted["evalDefaults"], man["evalDefaults"])

            # 7. External consumer eval POST
            ev_body = json.dumps(
                {
                    "source": "telescope-motor-sim",
                    "trace": [{"seq": 1, "videoTimeSec": 0.0, "gesture": "open-palm", "handsCount": 1}],
                }
            ).encode("utf-8")
            conn.request("POST", f"/api/datasets/{ds_id}/evals", body=ev_body, headers={"Content-Type": "application/json"})
            resp = conn.getresponse()
            ev_res = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 200)
            self.assertTrue(ev_res["ok"])
            self.assertIn("macroF1", ev_res["eval"]["metrics"])

            # 8. Event-windows (`events.json`) human confirmation gate + blind spot-check (+/-1f boundary tolerance) + /api/health gitCommit!
            conn.request("GET", "/api/health")
            resp = conn.getresponse()
            health = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 200)
            self.assertIn("gitCommit", health)
            self.assertIn("gitDirty", health)
            self.assertIn("serviceTreeHash", health)

            # Blind spot-check sample must NOT leak truth state or vision ratios
            conn.request("GET", f"/api/datasets/{ds_id}/spotcheck?format=json&count=4")
            resp = conn.getresponse()
            sc_q = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 200)
            self.assertTrue(sc_q["ok"])
            self.assertGreater(len(sc_q["items"]), 0)
            self.assertNotIn("state", sc_q["items"][0])
            self.assertNotIn("visionPinchRatio", sc_q["items"][0])

            # Submit blind answers with a 1-frame boundary shift on F2 (F1=rest/palm, F2=pinch -> answering F1's state at F2 matches F1 neighbor!)
            tl_segs = {int(s["index"]): s["state"] for s in pt_res["timeline"]["segments"]}
            f_state = {int(fr[0]): tl_segs[int(fr[2])] for fr in pt_res["timeline"]["frames"]}
            self.assertNotEqual(f_state[1], f_state[2])
            sc_answers = [
                {"frame": 1, "state": f_state[1]},
                {"frame": 2, "state": f_state[1]},  # +/-1f boundary tolerance counts as agreement!
                {"frame": 3, "state": f_state[3]},
                {"frame": 5, "state": f_state[5]},
            ]
            conn.request(
                "POST",
                f"/api/datasets/{ds_id}/spotcheck",
                body=json.dumps({"reviewedBy": "Will", "answers": sc_answers}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            resp = conn.getresponse()
            sc_res = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 200)
            self.assertTrue(sc_res["ok"])
            self.assertTrue(sc_res["spotCheck"]["passed"])
            self.assertEqual(sc_res["spotCheck"]["agreementPct"], 100.0)
            self.assertTrue(sc_res["summary"]["humanVerified"])

            # Update meta (datasetSplit + evalDefaults)
            conn.request(
                "POST",
                f"/api/datasets/{ds_id}/meta",
                body=json.dumps({"datasetSplit": "holdout", "evalDefaults": {"mirror": 0, "scenarioTag": "smoke-holdout"}}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            resp = conn.getresponse()
            meta_res = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 200)
            self.assertEqual(meta_res["summary"]["datasetSplit"], "holdout")
            self.assertEqual(meta_res["summary"]["evalDefaults"]["mirror"], 0)

            # A clip made entirely through the pipeline reaches VALID once a person passed the
            # spot-check on the forged labels; editing those labels afterwards makes it INVALID.
            self.assertTrue(meta_res["summary"]["labelsLocked"])
            valid = node_clip_status("verified")
            self.assertEqual(valid["status"], "VALID", valid["reasons"])
            tl_path = self.vault_dir / "verified" / ds_id / "timeline.json"
            tl_path.write_text(tl_path.read_text(encoding="utf-8") + " ", encoding="utf-8")
            broken = node_clip_status("verified")
            self.assertEqual(broken["status"], "INVALID")
            self.assertTrue(any("changed after a person confirmed" in r for r in broken["reasons"]), broken["reasons"])

            # 9. Delete cleans up
            conn.request("DELETE", f"/api/datasets/{ds_id}")
            resp = conn.getresponse()
            del_res = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 200)
            self.assertTrue(del_res["ok"])
            conn.close()
        finally:
            srv.shutdown()
            srv.server_close()
            if hasattr(router, "shutdown"):
                router.shutdown()

    def test_spotcheck_catches_shifted_boundaries(self) -> None:
        """A boundary labeled 4 frames late must show up; labeling every boundary late must fail."""
        from datasets.spotcheck_cli import build_spotcheck_sample, score_spotcheck_answers

        n_frames, seg_len = 600, 30

        def write_timeline(dataset_dir: Path, shift_all: int = 0, shift_one_at: int | None = None) -> None:
            # Truth: palm/pinch alternating every 30 frames. Labeled boundaries may be shifted.
            bounds = list(range(seg_len + 1, n_frames + 1, seg_len))
            labeled = [b + shift_all + (4 if shift_one_at == b else 0) for b in bounds]
            segments, frames = [], []
            starts = [1] + labeled
            for i, a in enumerate(starts):
                b_end = (starts[i + 1] - 1) if i + 1 < len(starts) else n_frames
                segments.append({"index": i + 1, "state": "palm" if i % 2 == 0 else "pinch", "inFrame": a, "outFrame": b_end, "intentRole": "primary"})
                for fn in range(a, b_end + 1):
                    frames.append([fn, round((fn - 1) / 30.0, 4), i + 1, 0, 0, None, None, None, None])
            dataset_dir.mkdir(parents=True, exist_ok=True)
            (dataset_dir / "timeline.json").write_text(json.dumps({"frames": frames, "segments": segments}), encoding="utf-8")

        def truth_state(fn: int) -> str:
            return "palm" if ((fn - 1) // seg_len) % 2 == 0 else "pinch"

        def review(dataset_dir: Path) -> dict:
            items = build_spotcheck_sample(dataset_dir, 50)
            answers = [{"frame": it["frame"], "state": truth_state(it["frame"])} for it in items]
            return score_spotcheck_answers(dataset_dir, reviewed_by="Test Reviewer", answers=answers)

        correct = Path(self._tmp.name) / "spot-correct"
        write_timeline(correct)
        self.assertTrue(review(correct)["passed"])
        self.assertEqual(review(correct)["agreementPct"], 100.0)

        # The passed check locks the exact timeline it validated; editing it afterwards voids the lock.
        from datasets.vault import labels_locked, sha256_full

        sc = json.loads((correct / "audit" / "human_spotcheck.json").read_text(encoding="utf-8"))
        self.assertEqual(sc["labelsSha256"], sha256_full(correct / "timeline.json"))
        self.assertTrue(labels_locked(correct, "frame_exact"))
        tl = json.loads((correct / "timeline.json").read_text(encoding="utf-8"))
        tl["segments"][1]["inFrame"] += 3
        (correct / "timeline.json").write_text(json.dumps(tl), encoding="utf-8")
        self.assertFalse(labels_locked(correct, "frame_exact"))

        late_everywhere = Path(self._tmp.name) / "spot-late"
        write_timeline(late_everywhere, shift_all=4)
        res_late = review(late_everywhere)
        self.assertFalse(res_late["passed"], f"every boundary 4 frames late must fail, got {res_late['agreementPct']}%")

        one_shifted = Path(self._tmp.name) / "spot-one"
        write_timeline(one_shifted, shift_one_at=6 * seg_len + 1)
        res_one = review(one_shifted)
        hit = [d for d in res_one["disagreements"] if 6 * seg_len + 1 <= d["frame"] < 6 * seg_len + 5]
        self.assertTrue(hit, "a single boundary shifted 4 frames must appear among the disagreements")

    def test_event_windows_rubric_requires_human_confirmation_and_node_qa_core_tests_pass(self) -> None:
        from datasets.rubric import evaluate_rubric

        ev_dir = self.vault.root / "staging" / "ev-clip-01"
        ev_dir.mkdir(parents=True, exist_ok=True)
        (ev_dir / "playback.mp4").write_bytes(b"fake-mp4")

        # Agent-drafted unconfirmed window MUST fail human confirmation
        res_unconf = self.vault.save_events(
            "ev-clip-01",
            {
                "durationSec": 20.0,
                "windows": [{"id": "SEL-1", "kind": "select", "startSec": 2.0, "endSec": 4.0, "confirmed": False}],
            },
        )
        self.assertTrue(res_unconf["ok"])
        self.assertFalse(res_unconf["rubricReport"]["passed"])
        self.assertFalse(res_unconf["summary"]["humanVerified"])

        # Confirming every window with a named human passes rubric & sets humanVerified=True
        res_conf = self.vault.save_events(
            "ev-clip-01",
            {
                "durationSec": 20.0,
                "confirmedBy": "Will",
                "scriptedCounts": {"select": 1, "dismiss": 0},
                "windows": [{"id": "SEL-1", "kind": "select", "startSec": 2.0, "endSec": 4.0, "confirmed": True, "confirmedBy": "Will"}],
            },
        )
        self.assertTrue(res_conf["ok"])
        self.assertTrue(res_conf["rubricReport"]["passed"])
        self.assertTrue(res_conf["summary"]["humanVerified"])
        rep = evaluate_rubric(ev_dir)
        self.assertEqual(rep["labelMode"], "event_windows")

        # Confirmed windows that don't match the capture script (a select the model never fired was
        # left out of a trace-drafted file) must fail the rubric.
        res_short = self.vault.save_events(
            "ev-clip-01",
            {
                "durationSec": 20.0,
                "confirmedBy": "Will",
                "scriptedCounts": {"select": 2, "dismiss": 0},
                "windows": [{"id": "SEL-1", "kind": "select", "startSec": 2.0, "endSec": 4.0, "confirmed": True, "confirmedBy": "Will"}],
            },
        )
        self.assertFalse(res_short["rubricReport"]["passed"])
        failed_ids = [c["id"] for c in res_short["rubricReport"]["checks"] if not c["passed"]]
        self.assertEqual(failed_ids, ["scripted_counts_match"])

        # A free-form take (no script, no request counts) drafted from the original video has nothing to
        # count against: the counts check passes and says so. Drafted from anything else, it still fails.
        unscripted = {
            "durationSec": 20.0,
            "confirmedBy": "Will",
            "draftedFrom": ["raw.mp4"],
            "windows": [{"id": "G-1", "kind": "select", "startSec": 2.0, "endSec": 4.0, "confirmed": True, "confirmedBy": "Will"}],
        }
        res_free = self.vault.save_events("ev-clip-01", unscripted)
        counts = next(c for c in res_free["rubricReport"]["checks"] if c["id"] == "scripted_counts_match")
        self.assertTrue(counts["passed"], counts)
        self.assertIn("Unscripted take", counts["detail"])
        res_unsourced = self.vault.save_events("ev-clip-01", {**unscripted, "draftedFrom": ["notes"]})
        self.assertFalse(next(c for c in res_unsourced["rubricReport"]["checks"] if c["id"] == "scripted_counts_match")["passed"])

        # events.json wins over a model-drafted timeline.json in the same folder
        (ev_dir / "timeline.json").write_text(json.dumps({"frames": [], "segments": []}), encoding="utf-8")
        self.assertEqual(evaluate_rubric(ev_dir)["labelMode"], "event_windows")

        # Run canonical Node.js v4.1 QA core test suite (single scorer + goal-evaluator)
        repo_root = Path(__file__).resolve().parent.parent.parent
        proc = subprocess.run(
            [
                "node",
                "--test",
                *(str(repo_root / "scripts" / "lib" / f) for f in ("qa-v4-core.test.mjs", "thesis-check.test.mjs", "clip-status.test.mjs", "infer-spec.test.mjs", "scorers.test.mjs", "review-workstation.test.mjs", "sim-live.test.mjs", "experiment-matrix.test.mjs")),
            ],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"node QA tests failed:\n{proc.stdout}\n{proc.stderr}")

    def test_recorded_clip_keeps_mirror_and_provenance_and_locks_confirmed_labels(self) -> None:
        from datasets.vault import labels_locked, sha256_full

        summary = self.vault.ingest_untagged(
            dataset_id="motor-rec-01",
            raw_bytes=b"raw-video-bytes",
            live_trace_text='{"t":0}\n',
            session_meta={
                "origin": "app-capture",
                "projectId": "telescope",
                "app": {"name": "telescope"},
                "scriptId": "select-dismiss-desk",
                "datasetSplit": "holdout",
                "mirrorX": False,
                "calibration": {"mirrorX": True},
                "trackerHub": {"gitCommit": "abc123", "gitDirty": False},
            },
            source_origin="app-capture",
        )
        d = self.vault.root / "untagged" / summary["id"]
        manifest = json.loads((d / "manifest.json").read_text(encoding="utf-8"))
        # The original video and the separate live metadata land side by side; labels come later.
        self.assertTrue((d / "raw.webm").is_file())
        self.assertTrue((d / "live_trace.jsonl").is_file())
        self.assertTrue((d / "session_meta.json").is_file())
        self.assertEqual(manifest["rawSha256Full"], sha256_full(d / "raw.webm"))
        # Replay mirrors exactly as the live session did, from the recording itself.
        self.assertEqual(manifest["evalDefaults"], {"mirror": 0, "mirrorSource": "recorded"})
        self.assertEqual(summary["evalDefaults"]["mirror"], 0)
        self.assertEqual(manifest["capture"]["projectId"], "telescope")
        self.assertEqual(manifest["capture"]["scriptId"], "select-dismiss-desk")
        self.assertEqual(manifest["capture"]["trackerHub"]["gitCommit"], "abc123")
        self.assertEqual(manifest["datasetSplit"], "holdout")
        self.assertFalse(summary["labelsLocked"])

        # Confirming every window locks the exact bytes; a later hand edit voids the lock.
        win = {"id": "SEL-1", "kind": "select", "startSec": 2.0, "endSec": 4.0, "confirmed": True, "confirmedBy": "Will"}
        res = self.vault.save_events(
            summary["id"],
            {"durationSec": 20.0, "confirmedBy": "Will", "scriptedCounts": {"select": 1, "dismiss": 0}, "windows": [win]},
        )
        lock = json.loads((d / "audit" / "labels_lock.json").read_text(encoding="utf-8"))
        self.assertEqual(lock["labelsSha256"], sha256_full(d / "events.json"))
        self.assertEqual(lock["lockedBy"], ["Will"])
        self.assertTrue(res["summary"]["labelsLocked"])
        ev = json.loads((d / "events.json").read_text(encoding="utf-8"))
        ev["windows"][0]["endSec"] = 5.0
        (d / "events.json").write_text(json.dumps(ev), encoding="utf-8")
        self.assertFalse(labels_locked(d, "event_windows"))

        # Un-confirming a window removes the lock.
        self.vault.save_events(summary["id"], {"durationSec": 20.0, "windows": [{**win, "confirmed": False}]})
        self.assertFalse((d / "audit" / "labels_lock.json").exists())

    def test_timeline_spotcheck_does_not_verify_event_windows(self) -> None:
        d = self.vault.root / "staging" / "mixed-01"
        d.mkdir(parents=True, exist_ok=True)
        (d / "playback.mp4").write_bytes(b"fake-mp4")
        (d / "timeline.json").write_text(json.dumps({"frames": [], "segments": []}), encoding="utf-8")
        (d / "audit").mkdir()
        (d / "audit" / "human_spotcheck.json").write_text(
            json.dumps({"reviewedBy": "Will", "agreementPct": 100.0, "totalChecked": 50, "passed": True}), encoding="utf-8"
        )
        res = self.vault.save_events(
            "mixed-01",
            {"durationSec": 10.0, "windows": [{"id": "D-1", "kind": "dismiss", "startSec": 1.0, "endSec": 2.0, "confirmed": False}]},
        )
        # events.json is what gets scored, so a spot-check of the drafted timeline doesn't verify it.
        self.assertFalse(res["summary"]["humanVerified"])
        self.assertFalse(res["summary"]["labelsLocked"])


if __name__ == "__main__":
    unittest.main()
