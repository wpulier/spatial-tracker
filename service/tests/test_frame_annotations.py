"""Unit & integration tests for Phase 6a keyframe annotations, SHA-256 box locks, and COCO/YOLO interop.

Kept strictly CI-safe (stdlib + numpy + cv2 + zipfile only — zero torch/onnx/ultralytics imports).
"""
from __future__ import annotations

import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile

import cv2
import numpy as np

SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from datasets.box_label_page import render_box_label_page
from datasets.frame_annotations import (
    assist_keyframe_boxes,
    extract_diverse_keyframes,
    load_boxes,
    save_boxes,
    verify_boxes_lock,
)
from datasets.studies import create_study, study_dir
from server import create_server
from trainer.dataset_interop import export_study_boxes_zip, split_box_clips, summarize_study_boxes


def _write_synthetic_video(path: Path, n_frames: int = 18, w: int = 160, h: int = 120) -> None:
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(path), fourcc, 15.0, (w, h))
    assert writer.isOpened(), f"Failed opening VideoWriter at {path}"
    try:
        for i in range(n_frames):
            img = np.zeros((h, w, 3), dtype=np.uint8)
            img[:, :] = (20, (i * 14) % 255, 40)
            cx = 20 + i * 6
            cv2.rectangle(img, (cx, 30), (min(w - 2, cx + 36), 86), (240, 220, 40), -1)
            writer.write(img)
    finally:
        writer.release()


def _seed_annotated_clip(clip_dir: Path, label: str, *, confirm: bool = False) -> None:
    clip_dir.mkdir(parents=True, exist_ok=True)
    kf_dir = clip_dir / "keyframes"
    kf_dir.mkdir(parents=True, exist_ok=True)
    frames = []
    for i in range(2):
        fname = f"kf_{i:04d}.jpg"
        img = np.full((120, 160, 3), 40 + i * 50, dtype=np.uint8)
        cv2.rectangle(img, (32, 24), (96, 84), (20, 220, 40), -1)
        cv2.imwrite(str(kf_dir / fname), img)
        frames.append(
            {
                "file": fname,
                "frameIdx": i * 5,
                "timeSec": i * 0.2,
                "width": 160,
                "height": 120,
                "confirmed": confirm,
                "boxes": [
                    {
                        "id": f"b-{i}",
                        "label": label,
                        "bboxNorm": {"x": 0.2, "y": 0.2, "w": 0.4, "h": 0.5},
                        "polygonNorm": [[0.2, 0.2], [0.6, 0.2], [0.6, 0.7], [0.2, 0.7]],
                        "confirmed": confirm,
                        "source": "human",
                    }
                ],
            }
        )
    (kf_dir / "keyframes.json").write_text(
        json.dumps({"schemaVersion": 1, "videoFile": "playback.mp4", "fps": 15.0, "width": 160, "height": 120, "frames": frames}),
        encoding="utf-8",
    )
    save_boxes(
        clip_dir,
        {"classes": [label], "frames": frames},
        confirm=confirm,
        confirmed_by="tester" if confirm else None,
    )


class TestFrameAnnotationsAndInterop(unittest.TestCase):
    def test_keyframe_extraction_assist_and_sha256_tamper_lock(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            cdir = Path(td) / "clip-01"
            cdir.mkdir()
            vid = cdir / "raw.avi"
            _write_synthetic_video(vid)

            kf = extract_diverse_keyframes(cdir, max_frames=8, min_delta=0.01, video_path=vid)
            self.assertGreaterEqual(len(kf["frames"]), 3)
            self.assertTrue((cdir / "keyframes" / kf["frames"][0]["file"]).is_file())

            # Assist populates draft boxes
            def fake_det(_bgr, _prompts):
                return [{"label": "mug", "bbox": {"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.4}, "score": 0.88}]

            assisted = assist_keyframe_boxes(cdir, prompts=["mug"], detector_fn=fake_det, drafted_from="backend:yoloe-26")
            self.assertTrue(assisted["ok"])
            self.assertFalse(assisted["locked"])
            self.assertGreaterEqual(assisted["draftedBoxCount"], 3)

            # Confirm without confirmedBy MUST fail
            with self.assertRaises(ValueError):
                save_boxes(cdir, assisted["boxes"], confirm=True, confirmed_by="")

            # Confirm & lock writes SHA-256 audit/boxes_lock.json
            locked = save_boxes(cdir, assisted["boxes"], confirm=True, confirmed_by="alice")
            self.assertTrue(locked["locked"])
            self.assertFalse(locked["tampered"])
            self.assertTrue((cdir / "audit" / "boxes_lock.json").is_file())

            # Tampering with boxes.json on disk immediately triggers tampered=True, locked=False!
            bpath = cdir / "boxes.json"
            raw = json.loads(bpath.read_text(encoding="utf-8"))
            raw["frames"][0]["boxes"][0]["label"] = "tampered-label"
            bpath.write_text(json.dumps(raw, indent=2), encoding="utf-8")

            ver = verify_boxes_lock(cdir)
            self.assertTrue(ver["tampered"])
            self.assertFalse(ver["locked"])

            # Keyframe HTML labeler renders cleanly
            html_out = render_box_label_page("clip-01", cdir)
            self.assertIn("Confirm &amp; Lock (SHA-256)", html_out)
            self.assertIn("TAMPERED", html_out)

    def test_clip_disjoint_coco_and_yolo_zip_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            vault = Path(td) / "vault"
            create_study(
                vault,
                {"projectId": "demo", "surface": "main", "id": "props", "title": "Props", "question": "Detect props", "kinds": ["mug", "wand"]},
            )
            sdir = study_dir(vault, "demo", "main", "props")
            footage = sdir / "footage"
            _seed_annotated_clip(footage / "clip-train-1", "mug", confirm=True)
            _seed_annotated_clip(footage / "clip-train-2", "wand", confirm=False)
            _seed_annotated_clip(footage / "clip-eval-1", "mug", confirm=True)

            # Overlap MUST raise ValueError
            with self.assertRaises(ValueError):
                split_box_clips(sdir, ["clip-train-1"], ["clip-train-1"])

            sp = split_box_clips(sdir, ["clip-train-1", "clip-train-2"], ["clip-eval-1"])
            self.assertTrue(sp.promotable)
            self.assertEqual(set(sp.train_clip_ids) & set(sp.eval_clip_ids), set())

            summary = summarize_study_boxes(sdir)
            self.assertEqual(summary["lockedClipCount"], 2)
            self.assertEqual(summary["classes"], ["mug", "wand"])

            # COCO export
            coco_zip, coco_meta = export_study_boxes_zip(
                sdir, fmt="coco", train_clip_ids=["clip-train-1", "clip-train-2"], eval_clip_ids=["clip-eval-1"]
            )
            self.assertEqual(coco_meta["trainImages"], 4)
            self.assertEqual(coco_meta["evalImages"], 2)
            with zipfile.ZipFile(io.BytesIO(coco_zip), "r") as zf:
                names = set(zf.namelist())
                self.assertIn("train/_annotations.coco.json", names)
                self.assertIn("eval/_annotations.coco.json", names)
                train_coco = json.loads(zf.read("train/_annotations.coco.json"))
                eval_coco = json.loads(zf.read("eval/_annotations.coco.json"))
                train_clips = {im["clip_id"] for im in train_coco["images"]}
                eval_clips = {im["clip_id"] for im in eval_coco["images"]}
                self.assertEqual(train_clips & eval_clips, set())
                # Polygon segmentation preserved
                self.assertGreater(len(train_coco["annotations"][0]["segmentation"][0]), 4)

            # YOLO export
            yolo_zip, _ = export_study_boxes_zip(
                sdir, fmt="yolo", train_clip_ids=["clip-train-1", "clip-train-2"], eval_clip_ids=["clip-eval-1"]
            )
            with zipfile.ZipFile(io.BytesIO(yolo_zip), "r") as zf:
                names = set(zf.namelist())
                self.assertIn("data.yaml", names)
                self.assertIn("labels/train/clip-train-1__kf_0000.txt", names)
                self.assertIn("labels/val/clip-eval-1__kf_0000.txt", names)
                yaml_txt = zf.read("data.yaml").decode("utf-8")
                self.assertIn("nc: 2", yaml_txt)

    def test_http_box_routes_export_and_csrf_guards(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            vault_root = root / "datasets"
            create_study(
                vault_root,
                {"projectId": "desk", "surface": "main", "id": "items", "title": "Items", "question": "Boxes", "kinds": ["cup"]},
            )
            sdir = study_dir(vault_root, "desk", "main", "items")
            _seed_annotated_clip(sdir / "footage" / "clip-a", "cup", confirm=True)
            _seed_annotated_clip(sdir / "footage" / "clip-b", "cup", confirm=True)

            srv, _ingest, _router, shutdown = create_server(
                host="127.0.0.1",
                port=0,
                projects_path=root / "projects.json",
                profiles_path=root / "profiles.json",
                phone_state_path=root / "phone.json",
                datasets_dir=vault_root,
                log_dir=root / "logs",
                proposals_dir=root / "proposals",
                enable_srt=False,
                enable_ws=False,
                enable_vmc=False,
                worker_mode="inproc",
            )
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            port = srv.server_address[1]
            base = f"http://127.0.0.1:{port}"
            try:
                def req(method: str, path: str, body: dict | None = None, headers: dict | None = None):
                    raw = json.dumps(body).encode("utf-8") if body is not None else None
                    hdrs = {"Content-Type": "application/json"} if raw is not None else {}
                    if headers:
                        hdrs.update(headers)
                    r = urllib.request.Request(f"{base}{path}", data=raw, method=method, headers=hdrs)
                    try:
                        with urllib.request.urlopen(r, timeout=5) as resp:
                            return resp.status, resp.headers.get("Content-Type", ""), resp.read()
                    except urllib.error.HTTPError as e:
                        return e.code, e.headers.get("Content-Type", ""), e.read()

                # Untrusted Origin blocked on POST /boxes and POST /keyframes/assist
                st_csrf, _, _ = req(
                    "POST",
                    "/api/datasets/clip-a/boxes",
                    {"frames": []},
                    headers={"Origin": "https://evil.example.com", "X-SpatialTracker": "control"},
                )
                self.assertEqual(st_csrf, 403)

                st_assist_csrf, _, _ = req(
                    "POST",
                    "/api/datasets/clip-a/keyframes/assist",
                    {"maxFrames": 4},
                    headers={"Origin": "https://evil.example.com", "X-SpatialTracker": "control"},
                )
                self.assertEqual(st_assist_csrf, 403)

                # Trusted POST /keyframes/assist succeeds (regression for self._defaults vs self.defaults_store)
                st_assist, _, raw_assist = req(
                    "POST",
                    "/api/datasets/clip-a/keyframes/assist",
                    {"maxFrames": 4, "prompts": ["cup"]},
                    headers={"Origin": f"http://127.0.0.1:{port}", "X-SpatialTracker": "control"},
                )
                self.assertEqual(st_assist, 200, raw_assist.decode("utf-8", "replace"))
                assist_doc = json.loads(raw_assist)
                self.assertTrue(assist_doc["ok"])
                # Already-locked clip preserves its human-locked status unless unlock=True
                self.assertTrue(assist_doc["locked"])

                # GET boxes + label-boxes HTML
                st_b, _, raw_b = req("GET", "/api/datasets/clip-a/boxes")
                self.assertEqual(st_b, 200)
                self.assertTrue(json.loads(raw_b)["locked"])

                st_h, ctype_h, raw_h = req("GET", "/api/datasets/clip-a/label-boxes")
                self.assertEqual(st_h, 200)
                self.assertIn("text/html", ctype_h)
                self.assertIn(b"Keyframe Boxes", raw_h)

                # GET engines + boxes-summary + COCO zip export
                st_e, _, raw_e = req("GET", "/api/trainer/engines")
                self.assertEqual(st_e, 200)
                self.assertGreaterEqual(len(json.loads(raw_e)["engines"]), 4)

                st_sum, _, raw_sum = req("GET", "/api/trainer/studies/desk/main/items/boxes-summary")
                self.assertEqual(st_sum, 200)
                self.assertEqual(json.loads(raw_sum)["lockedClipCount"], 2)

                st_zip, ctype_zip, raw_zip = req("GET", "/api/trainer/studies/desk/main/items/export?format=coco")
                self.assertEqual(st_zip, 200)
                self.assertIn("application/zip", ctype_zip)
                with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as zf:
                    self.assertIn("train/_annotations.coco.json", zf.namelist())
            finally:
                srv.shutdown()
                srv.server_close()
                shutdown()

    def test_phase6a_hub_parent_modules_never_import_heavy_ml_packages(self) -> None:
        code = (
            "import sys; sys.path.insert(0, 'service'); "
            "import datasets.frame_annotations, datasets.box_label_page, trainer.dataset_interop, trainer.http_api; "
            "heavy = [m for m in ('torch', 'torchvision', 'onnx', 'onnxruntime', 'ultralytics') if m in sys.modules]; "
            "assert not heavy, f'Unexpected heavy imports: {heavy}'"
        )
        proc = subprocess.run([sys.executable, "-c", code], cwd=str(SERVICE_ROOT.parent), capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0, proc.stderr)


if __name__ == "__main__":
    unittest.main()
