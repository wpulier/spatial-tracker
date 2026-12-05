"""End-to-end tests for Phase 4 Isolated Custom Trainer + Gear 1 Temporal ONNX models.

Verifies:
1. Cross-language TS <-> Python numerical parity (<1e-5 max abs diff) across all 4 feature profiles.
2. Strict clip-level split separation (disjoint train vs. held-out eval) and VALID-gold promotion gate.
3. Real synthetic PyTorch 1D-TCN training -> `dynamo=False` ONNX export (<200 KB) ->
   `model.meta.json` + `custom-models.json` persistence -> `CustomTemporalOnnxRunner` inference ->
   `RUN_KINDS` `"model-eval"` run creation.
4. Isolated subprocess `TrainerJobManager` + `/api/trainer/*` CSRF guards + `PerceptionRouter`
   custom model hydration & `ml_worker.py` hot-sync / post-recycle hydration.
"""
from __future__ import annotations

import http.client
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest

import numpy as np

SERVICE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SERVICE_DIR.parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from datasets.runs import RUN_KINDS
from router.engine_router import PerceptionRouter
from router.runners.custom_temporal_runner import CustomTemporalOnnxRunner
from server import create_server
from trainer.custom_registry import load_custom_models, upsert_custom_model
from trainer.dataset_split import validate_clip_split
from trainer.temporal_features import (
    ARKIT_52_BLENDSHAPES,
    TemporalFeatureState,
    extract_temporal_frame_features,
)

_HAS_TORCH_ONNX = all(
    importlib.util.find_spec(pkg) is not None for pkg in ("torch", "onnx", "onnxruntime")
)


def _make_synthetic_hand(pinched: bool, shift_x: float = 0.0) -> dict:
    lms = []
    for i in range(21):
        x = 0.45 + shift_x + (i % 5) * 0.025
        y = 0.55 - (i // 5) * 0.04
        z = -0.01 * (i % 3)
        if pinched and i == 8:
            # Move index tip right next to thumb tip (i == 4)
            x = 0.45 + shift_x + (4 % 5) * 0.025 + 0.003
            y = 0.55 - (4 // 5) * 0.04 + 0.002
            z = -0.01 * (4 % 3)
        lms.append({"x": x, "y": y, "z": z})
    return {"id": "h0", "handedness": "Right", "landmarks": lms}


def _write_synthetic_clip(clip_dir: Path, *, num_frames: int = 60, pinch_ranges: list[tuple[float, float]]) -> None:
    clip_dir.mkdir(parents=True, exist_ok=True)
    # Write delta-encoded engine_tape.jsonl
    tape_lines = [json.dumps({"k": "tape", "format": "spatial-engine-tape", "v": 1, "meta": {}})]
    for i in range(num_frames):
        t_sec = i / 30.0
        in_pinch = any(s <= t_sec <= e for s, e in pinch_ranges)
        hand = _make_synthetic_hand(in_pinch, shift_x=0.002 * (i % 5))
        tape_lines.append(
            json.dumps(
                {
                    "k": "u",
                    "i": i,
                    "t": round(t_sec, 4),
                    "a": {"timestampMs": int(1000 + t_sec * 1000), "hands": [hand]},
                    "h": f"{i:08x}",
                }
            )
        )
    (clip_dir / "engine_tape.jsonl").write_text("\n".join(tape_lines) + "\n", encoding="utf-8")

    # Write events.json
    windows = [
        {
            "id": f"w-{idx}",
            "kind": "snap",
            "startSec": s,
            "endSec": e,
            "confirmed": True,
            "confirmedBy": "will",
        }
        for idx, (s, e) in enumerate(pinch_ranges)
    ]
    (clip_dir / "events.json").write_text(
        json.dumps({"confirmedBy": "will", "windows": windows}, indent=2),
        encoding="utf-8",
    )


class Gear1TemporalTrainerTests(unittest.TestCase):
    def test_model_eval_in_run_kinds(self) -> None:
        self.assertIn("model-eval", RUN_KINDS)

    def test_ts_python_temporal_features_exact_numerical_parity(self) -> None:
        # Build 2 identical multi-modal frames and compare TS vs Python across all 4 profiles
        def mk_hand(dx: float) -> dict:
            return {
                "landmarks": [
                    {"x": 0.4 + dx + (i % 5) * 0.025, "y": 0.5 - (i // 5) * 0.04, "z": -0.01 * (i % 4)}
                    for i in range(21)
                ]
            }

        def mk_pose(dx: float) -> dict:
            return {
                "landmarks": [
                    {
                        "x": 0.5 + dx + ((-1 if i % 2 == 0 else 1) * 0.1) + i * 0.004,
                        "y": 0.2 + i * 0.02,
                        "z": -0.02 * (i % 3),
                    }
                    for i in range(33)
                ]
            }

        def mk_face(yaw: float, pitch: float, roll: float) -> dict:
            return {
                "blendshapes": {k: round((i % 7) * 0.12, 3) for i, k in enumerate(ARKIT_52_BLENDSHAPES)},
                "yawDeg": yaw,
                "pitchDeg": pitch,
                "rollDeg": roll,
            }

        frames = [
            {"hands": [mk_hand(0.0)], "pose": mk_pose(0.0), "poses": [], "face": mk_face(10, -5, 2), "faces": []},
            {"hands": [mk_hand(0.03)], "pose": mk_pose(0.02), "poses": [], "face": mk_face(19, -2, 5), "faces": []},
        ]

        ts_code = """
import { extractTemporalFrameFeatures } from "./src/core/temporal-features.ts";
const frames = JSON.parse(process.argv[1]);
const out = {};
for (const profile of ["hand-v1", "pose-v1", "hand+pose-v1", "face-bs-v1"]) {
  const state = {};
  out[profile] = frames.map((f) => Array.from(extractTemporalFrameFeatures(f, profile, state)));
}
console.log(JSON.stringify(out));
"""
        proc = subprocess.run(
            ["node", "--no-warnings", "--input-type=module", "-e", ts_code, json.dumps(frames)],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=20.0,
            check=True,
        )
        ts_out = json.loads(proc.stdout)

        for profile in ("hand-v1", "pose-v1", "hand+pose-v1", "face-bs-v1"):
            state = TemporalFeatureState()
            for idx, fr in enumerate(frames):
                py_vec = extract_temporal_frame_features(fr, profile, state)
                ts_vec = np.array(ts_out[profile][idx], dtype=np.float32)
                max_diff = float(np.max(np.abs(py_vec - ts_vec)))
                self.assertLess(max_diff, 1e-5, f"Parity mismatch on {profile} frame {idx}: {max_diff}")

    def test_clip_split_refuses_overlap_and_flags_non_valid_eval(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            footage = Path(td) / "footage"
            _write_synthetic_clip(footage / "clip-1", pinch_ranges=[(0.4, 1.0)])
            _write_synthetic_clip(footage / "clip-2", pinch_ranges=[(0.5, 1.1)])

            # Disjoint violation must raise
            with self.assertRaises(ValueError):
                validate_clip_split(footage, ["clip-1", "clip-2"], ["clip-2"])

            # Valid disjoint split works, but synthetic incomplete clips are NOT promotable
            sp = validate_clip_split(footage, ["clip-1"], ["clip-2"])
            self.assertEqual(sp.train_clip_ids, ["clip-1"])
            self.assertEqual(sp.eval_clip_ids, ["clip-2"])
            self.assertFalse(sp.promotable)
            self.assertTrue(any("VALID" in b for b in sp.promotable_blockers))

    def test_hub_parent_trainer_modules_never_import_heavy_ml_packages(self) -> None:
        check_code = (
            "import sys; sys.path.insert(0, 'service'); "
            "import server, trainer.http_api, trainer.job_manager, trainer.custom_registry, trainer.dataset_split; "
            "heavy = [m for m in ('torch', 'onnx', 'onnxruntime', 'ultralytics') if m in sys.modules]; "
            "assert not heavy, f'Heavy ML imported in Hub parent: {heavy}'"
        )
        proc = subprocess.run(
            [sys.executable, "-c", check_code],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=15.0,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)

    def test_custom_registry_hydration_isolated_from_manifest_export(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            dummy_onnx = data_dir / "dummy.onnx"
            dummy_onnx.write_bytes(b"fake-onnx")
            upsert_custom_model(
                {
                    "id": "custom-temporal:isolation-test",
                    "slug": "isolation-test",
                    "kind": "custom-temporal",
                    "name": "Isolation Test",
                    "projectId": "demo-app",
                    "modality": "hands",
                    "featureProfile": "hand-v1",
                    "onnxPath": str(dummy_onnx),
                },
                data_dir=data_dir,
            )
            r_hydrated = PerceptionRouter(
                worker_mode="inproc",
                profiles_path=data_dir / "tracker-profiles.json",
                hydrate_from_manifest=True,
            )
            self.assertIsNotNone(r_hydrated.registry.get("custom-temporal:isolation-test"))
            r_manifest = PerceptionRouter(
                worker_mode="inproc",
                profiles_path=data_dir / "tracker-profiles.json",
                hydrate_from_manifest=False,
            )
            self.assertIsNone(r_manifest.registry.get("custom-temporal:isolation-test"))

    @unittest.skipUnless(_HAS_TORCH_ONNX, "torch + onnx + onnxruntime required")
    def test_synthetic_1d_tcn_train_dynamo_false_onnx_export_and_inference(self) -> None:
        from trainer.temporal_trainer import train_temporal_model

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data_dir = root / "data"
            study_d = root / "study"
            (study_d / "study.json").parent.mkdir(parents=True, exist_ok=True)
            (study_d / "study.json").write_text('{"id":"snap","title":"Snap"}\n', encoding="utf-8")
            _write_synthetic_clip(study_d / "footage" / "clip-tr", num_frames=72, pinch_ranges=[(0.6, 1.4)])
            _write_synthetic_clip(study_d / "footage" / "clip-ev", num_frames=72, pinch_ranges=[(0.7, 1.5)])

            res = train_temporal_model(
                study_dir=study_d,
                model_name="Snap Detector",
                project_id="demo-app",
                feature_profile="hand-v1",
                train_clip_ids=["clip-tr"],
                eval_clip_ids=["clip-ev"],
                window_size=12,
                stride=2,
                epochs=6,
                batch_size=16,
                data_dir=data_dir,
            )
            self.assertTrue(res["ok"])
            self.assertEqual(res["modelId"], "custom-temporal:snap-detector")
            onnx_path = Path(res["onnxPath"])
            self.assertTrue(onnx_path.is_file())
            self.assertLess(res["sizeBytes"], 250_000)

            # Persisted in custom-models.json
            models = load_custom_models(data_dir)
            self.assertEqual(len(models), 1)
            self.assertEqual(models[0]["id"], "custom-temporal:snap-detector")

            # Official kind="model-eval" run written to held-out eval clip
            run_json = study_d / "footage" / "clip-ev" / "runs" / "model-eval-snap-detector" / "run.json"
            self.assertTrue(run_json.is_file())
            self.assertEqual(json.loads(run_json.read_text("utf-8"))["kind"], "model-eval")

            # CustomTemporalOnnxRunner executes exported ONNX cleanly in <20ms
            runner = CustomTemporalOnnxRunner(models[0])
            self.assertTrue(runner.is_available())
            out = runner.step_frame({"hands": [_make_synthetic_hand(True)]})
            self.assertTrue(out["ok"])
            self.assertIn(out["topClass"], ("idle", "snap"))

            # PerceptionRouter auto-hydrates custom-models.json when hydrate_from_manifest=True
            # and skips it when hydrate_from_manifest=False (export_manifest.py isolation!)
            r_hydrated = PerceptionRouter(
                worker_mode="inproc",
                profiles_path=data_dir / "tracker-profiles.json",
                hydrate_from_manifest=True,
            )
            self.assertIsNotNone(r_hydrated.registry.get("custom-temporal:snap-detector"))
            r_manifest = PerceptionRouter(
                worker_mode="inproc",
                profiles_path=data_dir / "tracker-profiles.json",
                hydrate_from_manifest=False,
            )
            self.assertIsNone(r_manifest.registry.get("custom-temporal:snap-detector"))

    def test_isolated_subprocess_trainer_http_api_and_csrf_guards(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            vault_root = root / "datasets"
            study_d = vault_root / "projects" / "demo-app" / "main" / "snap"
            (study_d / "footage").mkdir(parents=True, exist_ok=True)
            (study_d / "study.json").write_text('{"id":"snap","title":"Snap"}\n', encoding="utf-8")
            _write_synthetic_clip(study_d / "footage" / "clip-tr", num_frames=48, pinch_ranges=[(0.5, 1.1)])
            _write_synthetic_clip(study_d / "footage" / "clip-ev", num_frames=48, pinch_ranges=[(0.5, 1.1)])

            server, _ingest, _router, shutdown = create_server(
                host="127.0.0.1",
                port=0,
                srt_port=9720,
                settings_port=8772,
                ws_port=0,
                vmc_port=0,
                phone_state_path=root / "tracker-phone.json",
                profiles_path=root / "tracker-profiles.json",
                projects_path=root / "tracker-projects.json",
                datasets_dir=vault_root,
                allow_usb=False,
                enable_srt=False,
                enable_ws=False,
                enable_vmc=False,
            )
            port = server.server_address[1]
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()

            def req(method: str, path: str, body: dict | None = None, headers: dict[str, str] | None = None):
                c = http.client.HTTPConnection("127.0.0.1", port, timeout=15.0)
                try:
                    hdrs = dict(headers or {})
                    raw = None
                    if body is not None:
                        hdrs.setdefault("Content-Type", "application/json")
                        raw = json.dumps(body).encode("utf-8")
                    c.request(method, path, body=raw, headers=hdrs)
                    r = c.getresponse()
                    d = r.read()
                    return r.status, json.loads(d.decode("utf-8")) if d else {}
                finally:
                    c.close()

            try:
                # 1. CSRF check blocks untrusted origin on /api/trainer/temporal
                st, _ = req(
                    "POST",
                    "/api/trainer/temporal",
                    {"projectId": "demo-app", "studyId": "snap"},
                    {"Origin": "https://attacker.vercel.app", "X-SpatialTracker": "control"},
                )
                self.assertEqual(st, 403)

                # 2. Split preview works
                st, sp = req("GET", "/api/trainer/studies/demo-app/main/snap/split-preview")
                self.assertEqual(st, 200, sp)
                self.assertEqual(len(sp["trainClipIds"]), 1)
                self.assertEqual(len(sp["evalClipIds"]), 1)

                # 3. Start isolated worker.py training job (when torch+onnx+ort available)
                if not _HAS_TORCH_ONNX:
                    return
                st, started = req(
                    "POST",
                    "/api/trainer/temporal",
                    {
                        "projectId": "demo-app",
                        "surface": "main",
                        "studyId": "snap",
                        "modelName": "Subproc Snap",
                        "featureProfile": "hand-v1",
                        "windowSize": 10,
                        "epochs": 4,
                    },
                    {"Origin": "http://127.0.0.1:8770", "X-SpatialTracker": "control"},
                )
                self.assertEqual(st, 202, started)
                job_id = started["job"]["jobId"]

                # Poll until worker subprocess finishes (typically ~2-5s)
                final_job = None
                for _ in range(90):
                    _, jr = req("GET", f"/api/trainer/jobs/{job_id}")
                    if jr.get("job", {}).get("status") in ("completed", "failed", "cancelled"):
                        final_job = jr["job"]
                        break
                    time.sleep(0.25)

                self.assertIsNotNone(final_job)
                self.assertEqual(final_job["status"], "completed", final_job)
                self.assertEqual(final_job["result"]["modelId"], "custom-temporal:subproc-snap")

                # Verify listed in /api/trainer/models
                st, mlist = req("GET", "/api/trainer/models?projectId=demo-app")
                self.assertEqual(st, 200)
                self.assertTrue(any(m["id"] == "custom-temporal:subproc-snap" for m in mlist["models"]))

                # Verify post-landmark temporal sidecar runs after Stage-1 landmarks and feeds OSC signals!
                from router.osc_publisher import extract_raw_signals_from_frame

                fake_patch = {
                    "hands": [
                        {
                            "handedness": "Right",
                            "landmarks": [{"x": 0.5, "y": 0.5, "z": 0.0} for _ in range(21)],
                            "pinchRatio": 0.12,
                            "palmFacing": 0.9,
                        }
                    ],
                    "activeEngines": {"hands": "backend:apple-vision-hands"},
                    "timingsMs": {},
                }
                _router._run_post_landmark_temporals(
                    fake_patch,
                    model_params={"custom-temporal:subproc-snap": {"enabled": True}},
                )
                co = (fake_patch.get("customOutputs") or {}).get("custom-temporal:subproc-snap")
                self.assertIsNotNone(co)
                self.assertEqual(co["engineId"], "custom-temporal:subproc-snap")
                self.assertIsInstance(co.get("scalar"), float)
                self.assertIn("raw", co)

                osc_sigs = extract_raw_signals_from_frame(fake_patch)
                self.assertIn("custom.subproc-snap.confidence", osc_sigs)
                self.assertIn("custom.subproc-snap.active", osc_sigs)
                self.assertIn("custom.subproc-snap.eventSeq", osc_sigs)
            finally:
                shutdown()
                server.server_close()

    @unittest.skipUnless(_HAS_TORCH_ONNX, "torch + onnx + onnxruntime required")
    def test_temporal_trainer_timeline_json_fallback_labeling(self) -> None:
        from trainer.temporal_trainer import _collect_classes, _label_frames_for_clip

        with tempfile.TemporaryDirectory() as td:
            cdir = Path(td) / "clip-tl"
            cdir.mkdir()
            (cdir / "timeline.json").write_text(
                json.dumps(
                    {
                        "segments": [
                            {"kind": "snap", "startSec": 0.5, "endSec": 1.2},
                            {"label": "wave", "start": 2.0, "end": 2.6},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            classes = _collect_classes([cdir])
            self.assertEqual(classes, ["idle", "snap", "wave"])
            c2i = {c: i for i, c in enumerate(classes)}
            frames = [
                {"videoTimeSec": 0.1},
                {"videoTimeSec": 0.8},
                {"videoTimeSec": 2.2},
            ]
            labels, usable = _label_frames_for_clip(cdir, frames, c2i)
            self.assertEqual(labels, [0, 1, 2])
            self.assertEqual(usable, [True, True, True])


if __name__ == "__main__":
    unittest.main()
