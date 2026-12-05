"""Unit & integration tests for Phase 6a Gear 3 Custom Detector Runner, mAP@50, Training, and External ONNX Import.

Kept strictly CI-safe (stdlib + numpy + cv2 only at top level; PyTorch/ONNX/ORT training tests
guarded with `@unittest.skipUnless`).
"""
from __future__ import annotations

import base64
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest

import cv2
import numpy as np

SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from datasets.frame_annotations import save_boxes
from datasets.runs import list_runs
from datasets.studies import create_study, study_dir
from router.engine_router import PerceptionRouter
from router.runners.custom_detector_runner import (
    CustomDetectorOnnxRunner,
    decode_detector_outputs,
    letterbox_bgr,
)
from trainer.custom_registry import load_custom_models
from trainer.dataset_interop import import_external_onnx_detector
from trainer.detector_trainer import compute_map50

_HAS_TORCH = importlib.util.find_spec("torch") is not None
_HAS_ONNX = importlib.util.find_spec("onnx") is not None
_HAS_ORT = importlib.util.find_spec("onnxruntime") is not None
_HAS_TORCH_ONNX_ORT = _HAS_TORCH and _HAS_ONNX and _HAS_ORT


def _seed_color_box_clip(clip_dir: Path, label: str, bgr_color: tuple[int, int, int], box_norm: dict[str, float]) -> None:
    clip_dir.mkdir(parents=True, exist_ok=True)
    kf_dir = clip_dir / "keyframes"
    kf_dir.mkdir(parents=True, exist_ok=True)
    frames = []
    w, h = 160, 120
    for i in range(2):
        fname = f"kf_{i:04d}.jpg"
        img = np.full((h, w, 3), 25 + i * 10, dtype=np.uint8)
        x1 = int(box_norm["x"] * w)
        y1 = int(box_norm["y"] * h)
        x2 = int((box_norm["x"] + box_norm["w"]) * w)
        y2 = int((box_norm["y"] + box_norm["h"]) * h)
        cv2.rectangle(img, (x1, y1), (x2, y2), bgr_color, -1)
        cv2.imwrite(str(kf_dir / fname), img)
        frames.append(
            {
                "file": fname,
                "frameIdx": i * 4,
                "timeSec": i * 0.2,
                "width": w,
                "height": h,
                "confirmed": True,
                "boxes": [
                    {
                        "id": f"b-{i}",
                        "label": label,
                        "bboxNorm": box_norm,
                        "confirmed": True,
                        "source": "human",
                    }
                ],
            }
        )
    (kf_dir / "keyframes.json").write_text(
        json.dumps({"schemaVersion": 1, "videoFile": "playback.mp4", "fps": 15.0, "width": w, "height": h, "frames": frames}),
        encoding="utf-8",
    )
    save_boxes(clip_dir, {"classes": [label], "frames": frames}, confirm=True, confirmed_by="alice")


class TestDetectorRunnerAndTrainer(unittest.TestCase):
    def test_letterbox_and_decode_yolo_e2e_v8_and_rfdetr(self) -> None:
        img = np.zeros((360, 640, 3), dtype=np.uint8)
        tensor, meta = letterbox_bgr(img, target_size=640)
        self.assertEqual(tensor.shape, (1, 3, 640, 640))
        self.assertEqual(meta["padX"], 0.0)
        self.assertEqual(meta["padY"], 140.0)

        # 1. yolo-e2e [1, 2, 6]
        e2e_raw = np.array(
            [[[160.0, 230.0, 480.0, 410.0, 0.91, 0.0], [10.0, 10.0, 40.0, 40.0, 0.1, 1.0]]],
            dtype=np.float32,
        )
        objs = decode_detector_outputs(
            [e2e_raw],
            output_format="yolo-e2e",
            classes=["mug", "wand"],
            letterbox_meta=meta,
            conf_thresh=0.25,
            engine_id="custom-detector:desk",
        )
        self.assertEqual(len(objs), 1)
        self.assertEqual(objs[0]["label"], "mug")
        self.assertAlmostEqual(objs[0]["bbox"]["x"], 0.25, places=2)
        self.assertAlmostEqual(objs[0]["bbox"]["y"], 0.25, places=2)
        self.assertAlmostEqual(objs[0]["bbox"]["w"], 0.50, places=2)
        self.assertAlmostEqual(objs[0]["bbox"]["h"], 0.50, places=2)

        # 2. yolo-v8 [1, 4+C, N] with overlapping duplicate suppressed by NMS
        v8_raw = np.array(
            [
                [
                    [320.0, 322.0, 100.0],  # cx
                    [320.0, 321.0, 320.0],  # cy
                    [200.0, 198.0, 80.0],   # w
                    [180.0, 178.0, 100.0],  # h
                    [0.92, 0.78, 0.05],     # cls 0
                    [0.02, 0.03, 0.87],     # cls 1
                ]
            ],
            dtype=np.float32,
        )
        objs_v8 = decode_detector_outputs(
            [v8_raw],
            output_format="yolo-v8",
            classes=["mug", "wand"],
            letterbox_meta=meta,
            conf_thresh=0.3,
            iou_thresh=0.45,
        )
        self.assertEqual([o["label"] for o in objs_v8], ["mug", "wand"])

        # 3. rf-detr dual outputs
        rf_boxes = np.array([[[0.5, 0.5, 0.5, 0.28125]]], dtype=np.float32)
        rf_logits = np.array([[[-4.0, 3.0]]], dtype=np.float32)
        objs_rf = decode_detector_outputs(
            [rf_boxes, rf_logits],
            output_format="rf-detr",
            classes=["mug", "wand"],
            letterbox_meta=meta,
            conf_thresh=0.5,
        )
        self.assertEqual(len(objs_rf), 1)
        self.assertEqual(objs_rf[0]["label"], "wand")

    def test_compute_map50_exact_match_and_miss(self) -> None:
        gt = {
            "f1": [{"label": "mug", "bboxNorm": {"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3}}],
            "f2": [{"label": "wand", "bboxNorm": {"x": 0.5, "y": 0.5, "w": 0.2, "h": 0.2}}],
        }
        pred_perfect = {
            "f1": [{"label": "mug", "score": 0.95, "bbox": {"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3}}],
            "f2": [{"label": "wand", "score": 0.90, "bbox": {"x": 0.5, "y": 0.5, "w": 0.2, "h": 0.2}}],
        }
        res_ok = compute_map50(gt, pred_perfect, ["mug", "wand"])
        self.assertAlmostEqual(res_ok["map50"], 1.0, places=3)

        res_miss = compute_map50(gt, {"f1": [], "f2": []}, ["mug", "wand"])
        self.assertAlmostEqual(res_miss["map50"], 0.0, places=3)

    @unittest.skipUnless(_HAS_TORCH_ONNX_ORT, "Requires torch + onnx + onnxruntime")
    def test_synthetic_detector_train_export_ort_runner_router_hydration_and_external_import(self) -> None:
        from trainer.detector_trainer import train_custom_detector

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data_dir = root / "data"
            vault = root / "vault"
            create_study(
                vault,
                {"projectId": "desk", "surface": "main", "id": "props", "title": "Props", "question": "Find props", "kinds": ["mug", "wand"]},
            )
            sdir = study_dir(vault, "desk", "main", "props")
            footage = sdir / "footage"

            _seed_color_box_clip(footage / "clip-tr-1", "mug", (20, 20, 230), {"x": 0.15, "y": 0.2, "w": 0.35, "h": 0.45})
            _seed_color_box_clip(footage / "clip-tr-2", "wand", (230, 30, 20), {"x": 0.45, "y": 0.25, "w": 0.35, "h": 0.45})
            _seed_color_box_clip(footage / "clip-ev-1", "mug", (20, 25, 225), {"x": 0.15, "y": 0.2, "w": 0.35, "h": 0.45})

            res = train_custom_detector(
                study_dir=sdir,
                model_name="Desk Props",
                project_id="desk",
                engine="tiny-onnx",
                train_clip_ids=["clip-tr-1", "clip-tr-2"],
                eval_clip_ids=["clip-ev-1"],
                epochs=8,
                imgsz=128,
                data_dir=data_dir,
            )
            self.assertTrue(res["ok"])
            meta = res["model"]
            self.assertTrue(meta["promotable"])
            onnx_path = Path(meta["onnxPath"])
            self.assertTrue(onnx_path.is_file())

            # Official model-eval run written to held-out eval clip
            eval_runs = list_runs(footage / "clip-ev-1")
            self.assertTrue(any(r.get("kind") == "model-eval" for r in eval_runs))

            # Direct ORT execution via CustomDetectorOnnxRunner
            runner = CustomDetectorOnnxRunner(meta)
            sample_bgr = cv2.imread(str(footage / "clip-ev-1" / "keyframes" / "kf_0000.jpg"))
            out = runner.infer_bgr(sample_bgr, conf=0.1)
            self.assertTrue(out["ok"])
            self.assertIsInstance(out["objects"], list)

            # Router auto-hydrates custom-detector from custom-models.json!
            router = PerceptionRouter(
                profiles_path=data_dir / "profiles.json",
                projects_path=data_dir / "projects.json",
                worker_mode="inproc",
                hydrate_from_manifest=True,
            )
            try:
                plugin = router.registry.get(meta["id"])
                self.assertIsNotNone(plugin)
                self.assertTrue(plugin.is_available())
            finally:
                router.stop()

            # External ONNX import (Roboflow / Colab handoff) validates contract in isolated subprocess!
            imp = import_external_onnx_detector(
                onnx_bytes=onnx_path.read_bytes(),
                model_name="Roboflow Export",
                project_id="desk",
                classes=["mug", "wand"],
                output_format="auto",
                data_dir=data_dir,
            )
            self.assertTrue(imp["ok"])
            self.assertEqual(imp["model"]["outputFormat"], "yolo-e2e")
            self.assertEqual(imp["model"]["inputSize"], 128)
            self.assertTrue(any(m["id"] == imp["modelId"] for m in load_custom_models(data_dir)))

            # Verify HTTP POST /api/trainer/models/import + CSRF 403 guard
            import threading
            import urllib.error
            import urllib.request
            from server import create_server

            srv, _ing, _rtr, shutdown = create_server(
                host="127.0.0.1",
                port=0,
                projects_path=data_dir / "projects.json",
                profiles_path=data_dir / "profiles.json",
                phone_state_path=data_dir / "phone.json",
                datasets_dir=vault,
                log_dir=root / "logs",
                proposals_dir=root / "proposals",
                enable_srt=False,
                enable_ws=False,
                enable_vmc=False,
                worker_mode="inproc",
            )
            th = threading.Thread(target=srv.serve_forever, daemon=True)
            th.start()
            port = srv.server_address[1]
            try:
                b64_onnx = base64.b64encode(onnx_path.read_bytes()).decode("ascii")
                payload = json.dumps(
                    {
                        "projectId": "desk",
                        "modelName": "HTTP Imported Det",
                        "classes": "mug, wand",
                        "onnxBase64": b64_onnx,
                    }
                ).encode("utf-8")
                # Untrusted Origin -> 403
                bad_req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/trainer/models/import",
                    data=payload,
                    method="POST",
                    headers={"Content-Type": "application/json", "Origin": "https://evil.example.com", "X-SpatialTracker": "control"},
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx_err:
                    urllib.request.urlopen(bad_req, timeout=5)
                self.assertEqual(ctx_err.exception.code, 403)

                # Trusted loopback + X-SpatialTracker: control -> 200
                ok_req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/trainer/models/import",
                    data=payload,
                    method="POST",
                    headers={"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{port}", "X-SpatialTracker": "control"},
                )
                with urllib.request.urlopen(ok_req, timeout=15) as resp:
                    self.assertEqual(resp.status, 200)
                    body = json.loads(resp.read())
                    self.assertTrue(body["ok"])
                    self.assertEqual(body["model"]["outputFormat"], "yolo-e2e")

                # Raw binary `application/octet-stream` ONNX upload -> 200 & live PerceptionRouter infer + DELETE cleanup!
                bin_req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/trainer/models/import?projectId=desk&modelName=Binary+Det&classes=mug,wand&outputFormat=auto",
                    data=onnx_path.read_bytes(),
                    method="POST",
                    headers={"Content-Type": "application/octet-stream", "Origin": f"http://127.0.0.1:{port}", "X-SpatialTracker": "control"},
                )
                with urllib.request.urlopen(bin_req, timeout=15) as resp:
                    self.assertEqual(resp.status, 200)
                    bbody = json.loads(resp.read())
                    self.assertTrue(bbody["ok"])
                    bin_mid = bbody["modelId"]
                    self.assertEqual(bin_mid, "custom-detector:desk-binary-det")
                    bin_onnx_file = Path(bbody["model"]["onnxPath"])
                    self.assertTrue(bin_onnx_file.is_file())

                # Dispatch custom-detector end-to-end through PerceptionRouter.infer_jpeg()!
                ok_jpg, jpg_buf = cv2.imencode(".jpg", sample_bgr)
                self.assertTrue(ok_jpg)
                infer_patch = _rtr.infer_jpeg(
                    jpg_buf.tobytes(),
                    tasks=["objects"],
                    engines={"objects": bin_mid},
                    model_params={bin_mid: {"confThreshold": 0.1, "iouThreshold": 0.45, "maxDet": 12}},
                )
                self.assertEqual(infer_patch["activeEngines"].get("objects"), bin_mid)
                self.assertEqual(infer_patch["routingStatus"]["objects"]["state"], "live")

                # DELETE unregisters plugin from live PerceptionRouter & cleans up disk artifacts
                del_req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/trainer/models/{bin_mid}",
                    method="DELETE",
                    headers={"Origin": f"http://127.0.0.1:{port}", "X-SpatialTracker": "control"},
                )
                with urllib.request.urlopen(del_req, timeout=10) as dresp:
                    self.assertEqual(dresp.status, 200)
                self.assertIsNone(_rtr.registry.get(bin_mid))
                self.assertFalse(bin_onnx_file.exists())
            finally:
                srv.shutdown()
                srv.server_close()
                shutdown()

    def test_yolo_seg_mask_polygon_decode_and_gold_lock_preservation(self) -> None:
        from datasets.frame_annotations import assist_keyframe_boxes, save_boxes, verify_boxes_lock

        # 1. Verify YOLO-seg mask prototype decoding produces a normalized maskPolygon
        dets = np.zeros((1, 2, 38), dtype=np.float32)
        dets[0, 0, :6] = [100.0, 100.0, 300.0, 300.0, 0.92, 0.0]
        dets[0, 0, 6:] = 1.0  # positive coeffs
        protos = np.full((1, 32, 32, 32), -4.0, dtype=np.float32)
        protos[0, :, 8:24, 8:24] = 4.0  # bright mask interior
        objs = decode_detector_outputs(
            [dets, protos],
            output_format="yolo-e2e",
            classes=["mug"],
            letterbox_meta={
                "origW": 640.0,
                "origH": 480.0,
                "targetSize": 640.0,
                "scale": 1.0,
                "padX": 0.0,
                "padY": 80.0,
            },
            conf_thresh=0.5,
            engine_id="custom-detector:seg-test",
        )
        self.assertEqual(len(objs), 1)
        self.assertIn("polygon", objs[0])
        self.assertGreaterEqual(len(objs[0]["polygon"]), 3)

        # 2. Verify human-only gold confirmation & assist_keyframe_boxes preserving locked gold
        with tempfile.TemporaryDirectory() as td:
            cdir = Path(td) / "clip-lock"
            kf_dir = cdir / "keyframes"
            kf_dir.mkdir(parents=True)
            img = np.full((120, 160, 3), 40, dtype=np.uint8)
            cv2.imwrite(str(kf_dir / "kf_0000.jpg"), img)
            # Agent reviewer cannot confirm gold
            with self.assertRaises(ValueError):
                save_boxes(
                    cdir,
                    {
                        "classes": ["mug"],
                        "frames": [{"file": "kf_0000.jpg", "tSec": 0.0, "width": 160, "height": 120, "confirmed": True, "boxes": []}],
                    },
                    confirm=True,
                    confirmed_by="agent:claude",
                )
            # Human confirmation writes tamper-evident boxes_lock.json
            save_boxes(
                cdir,
                {
                    "classes": ["mug"],
                    "frames": [
                        {
                            "file": "kf_0000.jpg",
                            "tSec": 0.0,
                            "width": 160,
                            "height": 120,
                            "confirmed": True,
                            "boxes": [{"label": "mug", "x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3}],
                        }
                    ],
                },
                confirm=True,
                confirmed_by="will",
            )
            self.assertTrue(verify_boxes_lock(cdir)["locked"])
            # Assist preserves locked gold untouched unless unlock=True
            assist_res = assist_keyframe_boxes(cdir, max_frames=4)
            self.assertTrue(assist_res.get("preservedLock"))
            self.assertEqual(assist_res.get("draftedBoxCount"), 0)
            self.assertTrue(verify_boxes_lock(cdir)["locked"])

    def test_phase6b_native_ane_coreml_detector_dual_routing_and_dispatch(self) -> None:
        from unittest.mock import patch
        from trainer.custom_registry import upsert_custom_model

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data_dir = root / "data"
            art_dir = data_dir / "custom-models" / "ane-mug"
            art_dir.mkdir(parents=True)
            onnx_file = art_dir / "ane-mug.onnx"
            onnx_file.write_bytes(b"fake-onnx")
            mlpkg_dir = art_dir / "ane-mug.mlpackage"
            mlpkg_dir.mkdir()
            (mlpkg_dir / "Manifest.json").write_text('{"fileFormatVersion": "1.0.0"}', encoding="utf-8")

            upsert_custom_model(
                {
                    "id": "custom-detector:ane-mug",
                    "slug": "ane-mug",
                    "kind": "custom-detector",
                    "modality": "objects",
                    "name": "ANE Mug",
                    "projectId": "desk",
                    "classes": ["mug", "wand"],
                    "inputSize": 416,
                    "outputFormat": "yolo-e2e",
                    "onnxPath": str(onnx_file),
                    "coremlPath": str(mlpkg_dir),
                    "confThreshold": 0.35,
                },
                data_dir,
            )

            router = PerceptionRouter(
                profiles_path=data_dir / "profiles.json",
                projects_path=data_dir / "projects.json",
                worker_mode="inproc",
                hydrate_from_manifest=True,
            )
            try:
                # Force darwin + available Apple Vision worker to verify dual-runtime routing on every OS!
                with patch("router.engine_router.sys.platform", "darwin"), patch.object(
                    router._apple_vision, "available", return_value=True
                ):
                    router._hydrate_custom_models_from_disk(data_dir)
                    plug = router.registry.get("custom-detector:ane-mug")
                    self.assertIsNotNone(plug)
                    self.assertEqual(plug.runtime, "coreml-ane")
                    self.assertEqual(plug.runtime_tag, "ANE CoreML")
                    self.assertEqual(plug.ane_task, "coreml-objects")
                    self.assertEqual(plug.worker_pool, "native-ane")

                    captured_kwargs: dict[str, Any] = {}

                    def _fake_infer(jpeg_bytes, tasks, mirror_x, **kwargs):
                        captured_kwargs.update({"tasks": tasks, "mirror_x": mirror_x, **kwargs})
                        return {
                            "ok": True,
                            "coremlObjects": [
                                {
                                    "trackId": "ane-cdet-0",
                                    "label": "mug",
                                    "score": 0.91,
                                    "bbox": {"x": 0.2, "y": 0.3, "w": 0.25, "h": 0.3},
                                    "promptSource": "closed-set",
                                    "engineId": "custom-detector:ane-mug",
                                }
                            ],
                            "coremlObjectsEngineId": "custom-detector:ane-mug",
                        }

                    img = np.full((120, 160, 3), 64, dtype=np.uint8)
                    ok_jpg, jpg_buf = cv2.imencode(".jpg", img)
                    self.assertTrue(ok_jpg)
                    with patch.object(router._apple_vision, "infer", side_effect=_fake_infer):
                        res = router.infer_jpeg(
                            jpg_buf.tobytes(),
                            tasks=["objects"],
                            engines={"objects": "custom-detector:ane-mug"},
                            model_params={"custom-detector:ane-mug": {"confThreshold": 0.42}},
                        )
                    self.assertIn("coreml-objects", captured_kwargs["tasks"])
                    self.assertEqual(captured_kwargs["custom_detector_path"], str(mlpkg_dir))
                    self.assertEqual(captured_kwargs["custom_detector_id"], "custom-detector:ane-mug")
                    self.assertAlmostEqual(captured_kwargs["custom_detector_conf"], 0.42, places=3)
                    self.assertEqual(captured_kwargs["custom_detector_labels"], ["mug", "wand"])
                    self.assertEqual(res["activeEngines"].get("objects"), "custom-detector:ane-mug")
                    self.assertEqual(res["routingStatus"]["objects"]["state"], "live")
                    self.assertEqual(len(res.get("objects") or []), 1)
                    self.assertEqual(res["objects"][0]["label"], "mug")

                    # When ANE reports coremlObjectsError (e.g. non-NMS CoreML model), transparently fall back
                    # to sibling `.onnx` ORT CoreML if available, reporting honest fallback status!
                    def _fake_infer_ane_error(jpeg_bytes, tasks, mirror_x, **kwargs):
                        return {
                            "ok": True,
                            "coremlObjectsError": "CoreML model did not emit VNRecognizedObjectObservation",
                            "coremlObjectsEngineId": "custom-detector:ane-mug",
                        }

                    with patch.object(router._apple_vision, "infer", side_effect=_fake_infer_ane_error), patch.object(
                        router,
                        "infer_custom_detector_onnx",
                        return_value={
                            "ok": True,
                            "objects": [
                                {
                                    "trackId": "cdet-0-0",
                                    "label": "wand",
                                    "score": 0.84,
                                    "bbox": {"x": 0.4, "y": 0.4, "w": 0.2, "h": 0.2},
                                    "promptSource": "closed-set",
                                    "engineId": "custom-detector:ane-mug",
                                }
                            ],
                            "latencyMs": 9.5,
                        },
                    ):
                        res_fb = router.infer_jpeg(
                            jpg_buf.tobytes(),
                            tasks=["objects"],
                            engines={"objects": "custom-detector:ane-mug"},
                        )
                    self.assertEqual(res_fb["routingStatus"]["objects"]["state"], "fallback")
                    self.assertIn("ORT CoreML", res_fb["routingStatus"]["objects"]["runtimeTag"])
                    self.assertEqual(res_fb["objects"][0]["label"], "wand")

                    # If sibling ONNX fallback ALSO fails, MUST report honest unavailable (NEVER false live!)
                    with patch.object(router._apple_vision, "infer", side_effect=_fake_infer_ane_error), patch.object(
                        router,
                        "infer_custom_detector_onnx",
                        return_value={"ok": False, "error": "ONNX unreadable", "objects": []},
                    ):
                        res_unavail = router.infer_jpeg(
                            jpg_buf.tobytes(),
                            tasks=["objects"],
                            engines={"objects": "custom-detector:ane-mug"},
                        )
                    self.assertEqual(res_unavail["routingStatus"]["objects"]["state"], "unavailable")
                    self.assertIn("VNRecognizedObjectObservation", res_unavail["routingStatus"]["objects"]["lastError"])

                # When Apple Vision worker is unavailable (e.g. Linux / non-macOS), seamlessly falls back to ORT!
                with patch.object(router._apple_vision, "available", return_value=False):
                    router._hydrate_custom_models_from_disk(data_dir)
                    plug_fb = router.registry.get("custom-detector:ane-mug")
                    self.assertIsNotNone(plug_fb)
                    self.assertEqual(plug_fb.runtime, "onnx-coreml")
                    self.assertIsNone(plug_fb.ane_task)

                # On macOS hardware with compiled apple-vision-worker, smoke-verify live binary emits honest coremlObjectsError
                if sys.platform == "darwin" and router._apple_vision.available():
                    live_res = router._apple_vision.infer(
                        jpg_buf.tobytes(),
                        ["coreml-objects"],
                        True,
                        custom_detector_path=str(root / "nonexistent.mlpackage"),
                        custom_detector_id="custom-detector:ane-mug",
                        custom_detector_conf=0.35,
                        custom_detector_labels=["mug", "wand"],
                    )
                    self.assertIsInstance(live_res, dict)
                    self.assertTrue(live_res.get("ok"))
                    self.assertIn("coremlObjectsError", live_res)
                    self.assertNotIn("coremlObjects", live_res)
            finally:
                router.stop()

    def test_oversized_onnx_import_returns_413_with_connection_close(self) -> None:
        import http.client
        import threading
        from server import create_server

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            srv, _ing, _rtr, shutdown = create_server(
                host="127.0.0.1",
                port=0,
                projects_path=root / "projects.json",
                profiles_path=root / "profiles.json",
                phone_state_path=root / "phone.json",
                datasets_dir=root / "datasets",
                log_dir=root / "logs",
                proposals_dir=root / "proposals",
                enable_srt=False,
                enable_ws=False,
                enable_vmc=False,
                worker_mode="inproc",
            )
            th = threading.Thread(target=srv.serve_forever, daemon=True)
            th.start()
            port = srv.server_address[1]
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                conn.putrequest("POST", "/api/trainer/models/import?projectId=desk&classes=mug")
                conn.putheader("Origin", f"http://127.0.0.1:{port}")
                conn.putheader("X-SpatialTracker", "control")
                conn.putheader("Content-Type", "application/octet-stream")
                # Claim 300 MB (>256 MB cap) without needing to send 300 MB
                conn.putheader("Content-Length", str(300 * 1024 * 1024))
                conn.endheaders()
                resp = conn.getresponse()
                self.assertEqual(resp.status, 413)
                self.assertEqual((resp.getheader("Connection") or "").lower(), "close")
                conn.close()
            finally:
                srv.shutdown()
                srv.server_close()
                shutdown()


if __name__ == "__main__":
    unittest.main()
