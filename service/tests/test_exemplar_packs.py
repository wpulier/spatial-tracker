"""Unit & integration tests for Phase 5: Persistent Multi-Label Visual Exemplar Packs & Few-Shot Classifiers.

Kept strictly compatible with CI (stdlib + numpy + cv2 only at top level; PyTorch/ONNX tests
guarded with `@unittest.skipUnless`).
"""
from __future__ import annotations

import base64
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

import cv2
import numpy as np

SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from router.engine_router import PerceptionRouter
from router.runners.objects_hoi_runner import ObjectsHoiRunner
from server import create_server
from trainer.custom_registry import load_custom_models
from trainer.exemplar_packs import (
    add_exemplar,
    delete_exemplar,
    get_active_exemplar_pack,
    list_exemplars,
    load_cached_vpe,
    save_cached_vpe,
    set_active_exemplar_pack,
    update_exemplar,
    vpe_cache_path,
)

_HAS_TORCH = importlib.util.find_spec("torch") is not None
_HAS_ONNX = importlib.util.find_spec("onnx") is not None
_HAS_ORT = importlib.util.find_spec("onnxruntime") is not None
_HAS_TORCH_ONNX_ORT = _HAS_TORCH and _HAS_ONNX and _HAS_ORT


def _make_jpeg_bytes(bgr_color: tuple[int, int, int], size: tuple[int, int] = (128, 96)) -> bytes:
    img = np.zeros((size[1], size[0], 3), dtype=np.uint8)
    img[:, :] = bgr_color
    cv2.rectangle(img, (24, 20), (96, 72), (255 - bgr_color[0], 255 - bgr_color[1], 255 - bgr_color[2]), -1)
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
    assert ok
    return bytes(buf)


class _FakeYoloeModel:
    """Deterministic fake YOLOE model verifying multi-frame get_visual_pe + set_classes + checkpoint dims."""

    def __init__(self, embed_dim: int = 16, *, use_torch: bool = False) -> None:
        self.embed_dim = embed_dim
        self.use_torch = use_torch
        self.visual_pe_calls = 0
        self.text_pe_calls = 0
        self.set_classes_history: list[tuple[list[str], tuple[int, ...] | None]] = []
        self.predictor = None

    def get_visual_pe(self, img_bgr: np.ndarray, visual: dict) -> object:
        self.visual_pe_calls += 1
        mean_val = float(np.mean(img_bgr)) / 255.0
        vec = np.full((1, 1, self.embed_dim), mean_val + 0.01 * self.visual_pe_calls, dtype=np.float32)
        if self.use_torch:
            import torch

            return torch.from_numpy(vec)
        return vec

    def get_text_pe(self, names: list[str]) -> object:
        self.text_pe_calls += 1
        return np.zeros((1, len(names), self.embed_dim), dtype=np.float32)

    def set_classes(self, names: list[str], pe: object | None = None) -> None:
        shape = tuple(pe.shape) if pe is not None and hasattr(pe, "shape") else None
        self.set_classes_history.append((list(names), shape))

    def predict(self, img_bgr, imgsz=512, conf=0.32, device="cpu", verbose=False):
        return []


class TestExemplarPacks(unittest.TestCase):
    def test_pack_crud_and_cache_invalidation_rules(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            jpg1 = _make_jpeg_bytes((20, 40, 220))
            jpg2 = _make_jpeg_bytes((20, 210, 40))

            ex1 = add_exemplar(
                "demo-proj",
                image_bytes=jpg1,
                bbox_norm={"x": 0.2, "y": 0.2, "w": 0.4, "h": 0.5},
                label="red-mug",
                threshold=0.32,
                data_dir=data_dir,
            )
            ex2 = add_exemplar(
                "demo-proj",
                image_bytes=jpg2,
                bbox_norm={"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.4},
                label="green-cube",
                threshold=0.45,
                data_dir=data_dir,
            )
            pack = list_exemplars("demo-proj", data_dir)
            self.assertEqual(len(pack["items"]), 2)
            h_before = pack["manifestHash"]

            # Save a checkpoint-keyed VPE cache
            fake_vpe = np.ones((1, 2, 16), dtype=np.float32)
            save_cached_vpe("demo-proj", "yoloe-26s-seg", h_before, fake_vpe, ["red-mug", "green-cube"], data_dir)
            self.assertIsNotNone(load_cached_vpe("demo-proj", "yoloe-26s-seg", h_before, data_dir))

            # Threshold update MUST NOT invalidate VPE cache
            update_exemplar("demo-proj", ex1["id"], threshold=0.60, data_dir=data_dir)
            pack_after_th = list_exemplars("demo-proj", data_dir)
            self.assertEqual(pack_after_th["manifestHash"], h_before)
            self.assertIsNotNone(load_cached_vpe("demo-proj", "yoloe-26s-seg", h_before, data_dir))

            # Label update MUST change manifestHash and invalidate VPE cache
            update_exemplar("demo-proj", ex1["id"], label="crimson-mug", data_dir=data_dir)
            pack_after_lbl = list_exemplars("demo-proj", data_dir)
            self.assertNotEqual(pack_after_lbl["manifestHash"], h_before)
            self.assertFalse(vpe_cache_path("demo-proj", "yoloe-26s-seg", data_dir).exists())

            # Deleting an item cleans up image & manifest
            self.assertTrue(delete_exemplar("demo-proj", ex2["id"], data_dir))
            self.assertEqual(len(list_exemplars("demo-proj", data_dir)["items"]), 1)

    def test_multi_frame_vpe_combination_and_checkpoint_keyed_cache_switch(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            models_dir = Path(td) / "models"
            models_dir.mkdir()
            # Two items across two distinct frames + a second angle of "controller"
            add_exemplar(
                "tabletop",
                image_bytes=_make_jpeg_bytes((20, 30, 230)),
                bbox_norm={"x": 0.1, "y": 0.1, "w": 0.4, "h": 0.4},
                label="controller",
                threshold=0.35,
                data_dir=data_dir,
            )
            add_exemplar(
                "tabletop",
                image_bytes=_make_jpeg_bytes((40, 50, 210)),
                bbox_norm={"x": 0.2, "y": 0.2, "w": 0.4, "h": 0.4},
                label="controller",
                threshold=0.25,
                data_dir=data_dir,
            )
            add_exemplar(
                "tabletop",
                image_bytes=_make_jpeg_bytes((220, 40, 30)),
                bbox_norm={"x": 0.3, "y": 0.3, "w": 0.3, "h": 0.4},
                label="mug",
                threshold=0.40,
                data_dir=data_dir,
            )

            runner = ObjectsHoiRunner(models_dir)
            model_s = _FakeYoloeModel(embed_dim=16, use_torch=_HAS_TORCH)
            model_m = _FakeYoloeModel(embed_dim=32, use_torch=_HAS_TORCH)

            # First load on yoloe-26s-seg: cache miss -> extracts all 3 reference frames, merges into 2 unique classes!
            res1 = runner.load_exemplar_pack(
                "tabletop",
                data_dir=data_dir,
                engine_id="backend:yoloe-26",
                model_override=model_s,
                weight_stem_override="yoloe-26s-seg",
            )
            self.assertTrue(res1["ok"])
            self.assertFalse(res1["cacheHit"])
            self.assertEqual(res1["labels"], ["controller", "mug"])
            self.assertEqual(model_s.visual_pe_calls, 3)
            self.assertEqual(model_s.set_classes_history[-1], (["controller", "mug"], (1, 2, 16)))

            # Second load on same checkpoint: cache HIT -> zero get_visual_pe calls!
            res2 = runner.load_exemplar_pack(
                "tabletop",
                data_dir=data_dir,
                engine_id="backend:yoloe-26",
                model_override=model_s,
                weight_stem_override="yoloe-26s-seg",
            )
            self.assertTrue(res2["ok"])
            self.assertTrue(res2["cacheHit"])
            self.assertEqual(model_s.visual_pe_calls, 3)

            # Switch to yoloe-26m-seg (different dim 32): misses yoloe-26m cache, transparently re-extracts!
            res3 = runner.load_exemplar_pack(
                "tabletop",
                data_dir=data_dir,
                engine_id="backend:yoloe-26m",
                model_override=model_m,
                weight_stem_override="yoloe-26m-seg",
            )
            self.assertTrue(res3["ok"])
            self.assertFalse(res3["cacheHit"])
            self.assertEqual(model_m.visual_pe_calls, 3)
            self.assertEqual(model_m.set_classes_history[-1], (["controller", "mug"], (1, 2, 32)))
            # Both checkpoint-keyed caches now coexist cleanly on disk
            self.assertTrue(vpe_cache_path("tabletop", "yoloe-26s-seg", data_dir).is_file())
            self.assertTrue(vpe_cache_path("tabletop", "yoloe-26m-seg", data_dir).is_file())

    def test_active_pack_immune_to_global_open_vocab_prompts(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            models_dir = Path(td) / "models"
            models_dir.mkdir()
            # Create dummy weight marker so run_objects enters YOLOE branch with injected model
            (models_dir / "yoloe-26s-seg.pt").write_bytes(b"stub")

            add_exemplar(
                "desk-ar",
                image_bytes=_make_jpeg_bytes((20, 200, 200)),
                bbox_norm={"x": 0.2, "y": 0.2, "w": 0.4, "h": 0.4},
                label="custom-wand",
                threshold=0.35,
                data_dir=data_dir,
            )

            runner = ObjectsHoiRunner(models_dir)
            fake_model = _FakeYoloeModel(embed_dim=16, use_torch=False)
            runner._yolo_models["yoloe-26"] = fake_model

            load_res = runner.load_exemplar_pack(
                "desk-ar",
                data_dir=data_dir,
                engine_id="backend:yoloe-26",
                model_override=fake_model,
                weight_stem_override="yoloe-26s-seg",
            )
            self.assertTrue(load_res["ok"])
            calls_before = len(fake_model.set_classes_history)

            # Now run objects with different global text prompts: active pack MUST NOT be wiped!
            frame = np.zeros((96, 128, 3), dtype=np.uint8)
            runner.run_objects(frame, "backend:yoloe-26", open_vocab_prompts=["phone", "bottle", "chair"])
            self.assertEqual(runner._active_exemplar_pack_id, "desk-ar")
            self.assertEqual(fake_model.text_pe_calls, 0)
            self.assertEqual(len(fake_model.set_classes_history), calls_before)

            # Explicitly clearing the pack re-enables global open_vocab_prompts
            runner.load_exemplar_pack(None, clear=True, engine_id="backend:yoloe-26")
            self.assertIsNone(runner._active_exemplar_pack_id)
            runner.run_objects(frame, "backend:yoloe-26", open_vocab_prompts=["phone", "bottle"])
            self.assertEqual(fake_model.text_pe_calls, 1)

    def test_router_respawn_auto_hydrates_active_exemplar_pack(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            projects_path = data_dir / "projects.json"
            profiles_path = data_dir / "profiles.json"

            add_exemplar(
                "respawn-proj",
                image_bytes=_make_jpeg_bytes((180, 90, 20)),
                bbox_norm={"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3},
                label="prop-a",
                data_dir=data_dir,
            )
            set_active_exemplar_pack("respawn-proj", engine_id="backend:yoloe-26", data_dir=data_dir)

            # Simulate a freshly spawned or idle-recycled ml_worker PerceptionRouter
            fresh_router = PerceptionRouter(
                profiles_path=profiles_path,
                projects_path=projects_path,
                worker_mode="inproc",
                hydrate_from_manifest=True,
            )
            try:
                self.assertEqual(fresh_router._sota.objects._active_exemplar_pack_id, "respawn-proj")
                self.assertTrue(fresh_router._sota.objects._pending_pack_hydration)
                self.assertEqual(get_active_exemplar_pack(data_dir)["projectId"], "respawn-proj")
            finally:
                fresh_router.stop()

    def test_http_exemplar_endpoints_and_csrf_guards(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            srv, _ingest, _router, shutdown = create_server(
                host="127.0.0.1",
                port=0,
                projects_path=data_dir / "projects.json",
                profiles_path=data_dir / "profiles.json",
                phone_state_path=data_dir / "phone.json",
                datasets_dir=data_dir / "datasets",
                log_dir=data_dir / "logs",
                proposals_dir=data_dir / "proposals",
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

                b64_img = base64.b64encode(_make_jpeg_bytes((30, 120, 220))).decode("ascii")

                # 1. Untrusted Origin MUST be blocked with 403
                st_csrf, _, _ = req(
                    "POST",
                    "/api/projects/studio/exemplars",
                    {"label": "evil", "bboxNorm": {"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2}, "imageBase64": b64_img},
                    headers={"Origin": "https://evil.example.com", "X-SpatialTracker": "control"},
                )
                self.assertEqual(st_csrf, 403)

                # 2. Missing X-SpatialTracker header when Origin present MUST be 403
                st_nohdr, _, _ = req(
                    "POST",
                    "/api/projects/studio/exemplars",
                    {"label": "evil", "bboxNorm": {"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2}, "imageBase64": b64_img},
                    headers={"Origin": f"http://127.0.0.1:{port}"},
                )
                self.assertEqual(st_nohdr, 403)

                # 3. Trusted POST saves exemplar + activates pack
                st_add, _, raw_add = req(
                    "POST",
                    "/api/projects/studio/exemplars",
                    {
                        "label": "blue-cup",
                        "bboxNorm": {"x": 0.2, "y": 0.2, "w": 0.4, "h": 0.4},
                        "threshold": 0.35,
                        "imageBase64": b64_img,
                    },
                    headers={"Origin": f"http://127.0.0.1:{port}", "X-SpatialTracker": "control"},
                )
                self.assertEqual(st_add, 200)
                doc_add = json.loads(raw_add)
                self.assertTrue(doc_add["ok"])
                ex_id = doc_add["item"]["id"]

                # 4. GET pack & GET image thumbnail succeed
                st_list, _, raw_list = req("GET", "/api/projects/studio/exemplars")
                self.assertEqual(st_list, 200)
                self.assertEqual(len(json.loads(raw_list)["items"]), 1)

                st_img, ctype, raw_img = req("GET", f"/api/projects/studio/exemplars/{ex_id}/image")
                self.assertEqual(st_img, 200)
                self.assertIn("image/jpeg", ctype)
                self.assertGreater(len(raw_img), 100)

                # 5. Update threshold & deactivate & delete
                st_upd, _, raw_upd = req(
                    "POST",
                    f"/api/projects/studio/exemplars/{ex_id}",
                    {"threshold": 0.55},
                    headers={"X-SpatialTracker": "control"},
                )
                self.assertEqual(st_upd, 200)
                self.assertAlmostEqual(json.loads(raw_upd)["item"]["threshold"], 0.55, places=2)

                st_deact, _, raw_deact = req(
                    "POST",
                    "/api/projects/studio/exemplars/activate",
                    {"active": False},
                    headers={"X-SpatialTracker": "control"},
                )
                self.assertEqual(st_deact, 200)
                self.assertFalse(json.loads(raw_deact)["pack"]["active"])

                st_del, _, raw_del = req(
                    "DELETE",
                    f"/api/projects/studio/exemplars/{ex_id}",
                    headers={"X-SpatialTracker": "control"},
                )
                self.assertEqual(st_del, 200)
                self.assertEqual(len(json.loads(raw_del)["pack"]["items"]), 0)
            finally:
                srv.shutdown()
                srv.server_close()
                shutdown()

    @unittest.skipUnless(_HAS_TORCH_ONNX_ORT, "Requires torch + onnx + onnxruntime")
    def test_fewshot_trainer_exports_dynamo_false_onnx_and_runs_in_ort(self) -> None:
        import onnxruntime as ort
        from trainer.fewshot_trainer import train_fewshot_classifier

        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            # Create 2 distinct colored prop exemplar classes
            for _ in range(2):
                add_exemplar(
                    "desk-props",
                    image_bytes=_make_jpeg_bytes((15, 25, 240)),
                    bbox_norm={"x": 0.15, "y": 0.15, "w": 0.7, "h": 0.7},
                    label="red-card",
                    data_dir=data_dir,
                )
                add_exemplar(
                    "desk-props",
                    image_bytes=_make_jpeg_bytes((240, 30, 15)),
                    bbox_norm={"x": 0.15, "y": 0.15, "w": 0.7, "h": 0.7},
                    label="blue-card",
                    data_dir=data_dir,
                )

            res = train_fewshot_classifier(
                project_id="desk-props",
                model_name="Color Cards",
                epochs=12,
                input_size=64,
                data_dir=data_dir,
            )
            self.assertTrue(res["ok"])
            meta = res["model"]
            onnx_path = Path(meta["onnxPath"])
            self.assertTrue(onnx_path.is_file())
            self.assertLess(meta["onnxSizeKb"], 300.0)
            self.assertEqual(meta["classes"], ["blue-card", "red-card"])

            # Verify ORT runs exported ONNX cleanly
            sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
            inp_name = sess.get_inputs()[0].name
            red_sample = np.zeros((1, 3, 64, 64), dtype=np.float32)
            red_sample[:, 0, :, :] = 0.95  # RGB red
            out = sess.run(None, {inp_name: red_sample})[0]
            self.assertEqual(out.shape, (1, 2))

            # Registered in custom-models.json & honestly marked exploratory (not VALID gold)
            self.assertFalse(meta["promotable"])
            self.assertGreater(len(meta["promotableBlockers"]), 0)
            models = load_custom_models(data_dir)
            self.assertTrue(any(m["id"] == meta["id"] for m in models))

            # Verify CustomFewShotOnnxRunner executes end-to-end & PerceptionRouter hydrates kind="custom-fewshot" properly
            from router.runners.custom_fewshot_runner import CustomFewShotOnnxRunner

            fs_runner = CustomFewShotOnnxRunner(meta)
            red_bgr = np.zeros((120, 120, 3), dtype=np.uint8)
            red_bgr[:, :] = (10, 20, 240)
            cls_res = fs_runner.classify_bgr(red_bgr)
            self.assertTrue(cls_res["ok"], cls_res)
            self.assertEqual(cls_res["topClass"], "red-card")

            router = PerceptionRouter(
                profiles_path=data_dir / "profiles.json",
                projects_path=data_dir / "projects.json",
                worker_mode="inproc",
                hydrate_from_manifest=True,
            )
            try:
                cat_entry = next((e for e in router.engine_catalog() if e["id"] == meta["id"]), None)
                self.assertIsNotNone(cat_entry)
                self.assertIn("Few-Shot", cat_entry["label"])
                self.assertNotIn("Temporal", cat_entry["label"])
            finally:
                router.stop()

    @unittest.skipUnless(_HAS_TORCH_ONNX_ORT, "Requires torch + onnx + onnxruntime")
    def test_fewshot_trainer_mines_background_negatives_for_small_bboxes(self) -> None:
        from trainer.fewshot_trainer import train_fewshot_classifier

        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            # Object sits cleanly in center 24%x24%, leaving corners open for background mining
            img_r = np.full((120, 120, 3), (40, 40, 40), dtype=np.uint8)
            img_r[46:74, 46:74] = (20, 30, 240)
            ok1, buf1 = cv2.imencode(".jpg", img_r)
            self.assertTrue(ok1)
            add_exemplar(
                "bg-mine",
                image_bytes=buf1.tobytes(),
                bbox_norm={"x": 0.38, "y": 0.38, "w": 0.24, "h": 0.24},
                label="red-dot",
                data_dir=data_dir,
            )
            img_b = np.full((120, 120, 3), (40, 40, 40), dtype=np.uint8)
            img_b[46:74, 46:74] = (240, 30, 20)
            ok2, buf2 = cv2.imencode(".jpg", img_b)
            self.assertTrue(ok2)
            add_exemplar(
                "bg-mine",
                image_bytes=buf2.tobytes(),
                bbox_norm={"x": 0.38, "y": 0.38, "w": 0.24, "h": 0.24},
                label="blue-dot",
                data_dir=data_dir,
            )
            res = train_fewshot_classifier(
                project_id="bg-mine",
                model_name="BG Mined",
                epochs=8,
                input_size=64,
                data_dir=data_dir,
            )
            self.assertTrue(res["ok"])
            self.assertIn("background", res["model"]["classes"])
            self.assertTrue(res["model"]["metrics"]["backgroundNegativeMined"])

    def test_real_ultralytics_yoloe_vpe_extraction_and_l2_norm_when_weights_present(self) -> None:
        yoloe_pt = SERVICE_ROOT / "models" / "yoloe-26s-seg.pt"
        if not yoloe_pt.is_file():
            self.skipTest("yoloe-26s-seg.pt not installed locally")
        try:
            import torch  # noqa: F401
            import ultralytics  # noqa: F401
        except Exception:
            self.skipTest("ultralytics/torch not installed")

        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            img = np.zeros((240, 320, 3), dtype=np.uint8)
            img[60:180, 100:220] = (40, 180, 240)
            ok_enc, buf = cv2.imencode(".jpg", img)
            self.assertTrue(ok_enc)
            add_exemplar(
                "live-yoloe",
                image_bytes=buf.tobytes(),
                bbox_norm={"x": 0.3125, "y": 0.25, "w": 0.375, "h": 0.5},
                label="orange-card",
                threshold=0.15,
                data_dir=data_dir,
            )
            add_exemplar(
                "live-yoloe",
                image_bytes=buf.tobytes(),
                bbox_norm={"x": 0.32, "y": 0.26, "w": 0.36, "h": 0.48},
                label="orange-card",
                threshold=0.15,
                data_dir=data_dir,
            )
            runner = ObjectsHoiRunner(SERVICE_ROOT / "models")
            load_res = runner.load_exemplar_pack("live-yoloe", data_dir=data_dir, engine_id="backend:yoloe-26")
            self.assertTrue(load_res.get("ok"), load_res)
            self.assertEqual(load_res.get("labels"), ["orange-card"])
            # Threshold-only fast path without re-encoding
            fast_res = runner.load_exemplar_pack("live-yoloe", data_dir=data_dir, engine_id="backend:yoloe-26")
            self.assertTrue(fast_res.get("thresholdsOnly"), fast_res)
            objs = runner.run_objects(img, "backend:yoloe-26", conf=0.10, imgsz=320, device="cpu")
            self.assertIsNotNone(objs)
            self.assertTrue(any(o.get("label") == "orange-card" and o.get("promptSource") == "visual-exemplar" for o in (objs or [])), objs)

    def test_exemplar_packs_module_never_imports_heavy_ml_packages(self) -> None:
        import subprocess

        code = (
            "import sys; sys.path.insert(0, 'service'); "
            "import trainer.exemplar_packs; "
            "heavy = [m for m in ('torch', 'torchvision', 'onnx', 'onnxruntime', 'ultralytics') if m in sys.modules]; "
            "assert not heavy, f'Unexpected heavy imports: {heavy}'"
        )
        proc = subprocess.run([sys.executable, "-c", code], cwd=str(SERVICE_ROOT.parent), capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0, proc.stderr)


if __name__ == "__main__":
    unittest.main()
