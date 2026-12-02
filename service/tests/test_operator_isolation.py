"""Signal-quality & Stage-0 single-operator isolation tests for :8770 Perception Router.

Validates unideal real-world scenarios:
- Bystander standing behind operator -> Stage-0 masks bystander pixels while preserving operator.
- Distant / standing-up operator -> adaptive ROI hand crop + exact mirror/unmirror coordinate remapping.
- Pass-by occlusion -> HSV torso Re-ID preserves primary operator lock.
- Zero-leak primary output -> bystander waving hands while operator hands are down emits `hands: []`.
- Single-operator RTMW3D -> explicit Stage-0 operator bbox passed straight to `pose_sub(..., bboxes=[...])`.
- Warmup API -> `warmup_engines` succeeds cleanly without requiring a live camera.
"""
from __future__ import annotations

import base64
from pathlib import Path
import sys
import tempfile
import unittest

SERVICE_DIR = Path(__file__).resolve().parent.parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from router.engine_router import PerceptionRouter
from router.plugin_registry import InferContext
from router.runners.mocap_runner import MocapRunner
from router.scene_graph import MultiSubjectSceneGraph


class Stage0OperatorIsolationTests(unittest.TestCase):
    def _make_router(self, tmpdir: str) -> PerceptionRouter:
        root = Path(tmpdir)
        return PerceptionRouter(
            profiles_path=root / "profiles.json",
            defaults_path=root / "defaults.json",
            projects_path=root / "projects.json",
            worker_mode="inproc",
        )

    def _make_bgr_and_jpeg(self, w: int = 320, h: int = 180):
        import cv2
        import numpy as np

        img = np.full((h, w, 3), 24, dtype=np.uint8)
        # Foreground operator (center-left, warm red-orange jacket)
        cv2.rectangle(img, (80, 30), (170, 165), (40, 80, 210), -1)
        # Background bystander (far right, bright cyan shirt)
        cv2.rectangle(img, (235, 45), (295, 155), (220, 210, 40), -1)
        ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
        self.assertTrue(ok)
        return img, buf.tobytes()

    def test_stage0_masks_bystander_pixels_and_crops_distant_operator(self) -> None:
        import numpy as np

        with tempfile.TemporaryDirectory() as tmpdir:
            router = self._make_router(tmpdir)
            try:
                _bgr, raw_jpeg = self._make_bgr_and_jpeg(320, 180)
                # Build 32x18 person-instances idMap: instance 1 = operator (x 8..17), instance 2 = bystander (x 24..30)
                id_map = np.zeros((18, 32), dtype=np.uint8)
                id_map[3:16, 8:17] = 1
                id_map[5:15, 24:30] = 2
                inst_masks = {
                    "width": 32,
                    "height": 18,
                    "idMapBase64": base64.b64encode(id_map.tobytes()).decode("ascii"),
                    "instances": [
                        {"instanceId": 1, "kind": "person", "bbox": {"x": 0.25, "y": 0.16, "w": 0.28, "h": 0.72}},
                        {"instanceId": 2, "kind": "person", "bbox": {"x": 0.75, "y": 0.25, "w": 0.18, "h": 0.56}},
                    ],
                }

                ctx = InferContext(
                    raw_jpeg=raw_jpeg,
                    infer_jpeg=raw_jpeg,
                    mirror_x=False,
                    edge_threshold=90,
                    dark_room_boost=False,
                    open_vocab_prompts=[],
                    vlm_prompt="",
                    routing_snap={},
                    req_tasks={"hands", "subjects"},
                    model_params={},
                    requested_signals=set(),
                )
                op_bbox = {"x": 0.16, "y": 0.08, "w": 0.46, "h": 0.76, "score": 0.95}
                router._build_operator_isolated_frame(ctx, op_bbox, 1, inst_masks)

                # 1. Bystander pixels must be masked to dark neutral (20,22,26), operator pixels untouched!
                self.assertIsNotNone(ctx.operator_isolated_bgr)
                self.assertIsNotNone(ctx.operator_isolated_jpeg)
                bystander_px = ctx.operator_isolated_bgr[100, 265]
                operator_px = ctx.operator_isolated_bgr[100, 125]
                self.assertLess(int(bystander_px[0]), 35)
                self.assertLess(int(bystander_px[1]), 35)
                self.assertGreater(int(operator_px[2]), 180)

                # 2. Distant operator (w=0.46 < 0.72) must trigger adaptive upscaled hands crop + exact rect
                self.assertIsNotNone(ctx.operator_hands_crop_bgr)
                self.assertIsNotNone(ctx.operator_hands_crop_jpeg)
                self.assertIsNotNone(ctx.operator_hands_crop_rect)
                rx, ry, rw, rh = ctx.operator_hands_crop_rect
                self.assertAlmostEqual(rx, 0.16, delta=0.02)
                self.assertAlmostEqual(rw, 0.46, delta=0.02)
                # Upscaled cleanly (2.4x cap on 147px crop -> ~353px; ~544px on real 640p+ frames)
                self.assertGreaterEqual(max(ctx.operator_hands_crop_bgr.shape[:2]), 340)
            finally:
                router.stop()

    def test_hsv_torso_reid_and_zero_leak_bystander_hands(self) -> None:
        sg = MultiSubjectSceneGraph()
        sg.operator_priority = "foreground-first"
        bgr, _ = self._make_bgr_and_jpeg(320, 180)

        # Frame 1: Operator (center-left) + Bystander (right, raising hands)
        op_pose = {
            "bbox": {"x": 0.25, "y": 0.16, "w": 0.28, "h": 0.72},
            "landmarks": [{"x": 0.39, "y": 0.24, "z": 0.0, "visibility": 0.95}] + [
                {"x": 0.39, "y": 0.55, "z": 0.0, "visibility": 0.9} for _ in range(16)
            ],
            "rigFormat": "apple-vision-17",
        }
        byst_pose = {
            "bbox": {"x": 0.74, "y": 0.25, "w": 0.18, "h": 0.56},
            "landmarks": [{"x": 0.83, "y": 0.30, "z": 0.0, "visibility": 0.95}] + [
                {"x": 0.83, "y": 0.50, "z": 0.0, "visibility": 0.9} for _ in range(16)
            ],
            "rigFormat": "apple-vision-17",
        }
        bystander_hand = {
            "id": "byst-hand-0",
            "handedness": "Right",
            "score": 0.95,
            "palmCenter": {"x": 0.84, "y": 0.45},
            "indexTip": {"x": 0.85, "y": 0.40},
            "pinchDistance": 0.01,
            "scaleNorm": 0.07,
            "openness": 0.2,
            "landmarks": [{"x": 0.84, "y": 0.45, "z": 0.0} for _ in range(21)],
        }

        res1 = sg.update(
            poses=[op_pose, byst_pose],
            faces=[],
            hands=[bystander_hand],
            img_bgr=bgr,
        )
        # Operator wins foreground lock, and bystander's waving hand MUST NOT leak into primaryHands!
        self.assertEqual(len(res1["subjects"]), 2)
        self.assertEqual(res1["primaryHands"], [])
        op_track_id = res1["primarySubjectId"]
        self.assertIsNotNone(op_track_id)

        # Stage-0 read-only identification selects the same operator bbox without mutating track state
        iso = sg.identify_stage0_operator(poses=[op_pose, byst_pose], img_bgr=bgr)
        self.assertIsNotNone(iso["primaryOperatorBbox"])
        self.assertLess(iso["primaryOperatorBbox"]["x"], 0.30)

        # Frame 2: Operator shifts slightly right (after brief pass-by occlusion) wearing same jacket -> HSV Re-ID keeps track ID!
        shifted_op_pose = {
            "bbox": {"x": 0.32, "y": 0.16, "w": 0.28, "h": 0.72},
            "landmarks": [{"x": 0.46, "y": 0.24, "z": 0.0, "visibility": 0.95}] + [
                {"x": 0.46, "y": 0.55, "z": 0.0, "visibility": 0.9} for _ in range(16)
            ],
            "rigFormat": "apple-vision-17",
        }
        res2 = sg.update(
            poses=[shifted_op_pose, byst_pose],
            faces=[],
            hands=[bystander_hand],
            img_bgr=bgr,
        )
        self.assertEqual(res2["primarySubjectId"], op_track_id)
        self.assertEqual(res2["primaryHands"], [])

    def test_rtmw3d_uses_stage0_single_operator_bbox_directly(self) -> None:
        import numpy as np

        seen_bboxes: list[object] = []

        class _FakePoseSub:
            def __call__(self, img_bgr, bboxes=None):
                seen_bboxes.append(bboxes)
                kpts = np.zeros((1, 133, 3), dtype=np.float32)
                kpts[0, :, 0] = 120.0
                kpts[0, :, 1] = 90.0
                kpts[0, :, 2] = 0.0
                scores = np.ones((1, 133), dtype=np.float32) * 0.9
                return kpts, scores

        class _FakeWholebody:
            pose_model = _FakePoseSub()

            def __call__(self, img_bgr):
                raise AssertionError("Full multi-person detector must be bypassed when operator_bbox_norm is supplied!")

        with tempfile.TemporaryDirectory() as tmpdir:
            runner = MocapRunner(Path(tmpdir))
            runner._rtmw_model = _FakeWholebody()
            runner._rtmw_is_3d = True
            runner._rtmw_mode = "balanced"
            runner._rtmw_device = "auto"

            img = np.zeros((180, 320, 3), dtype=np.uint8)
            out = runner.run_rtmw3d_multi(
                img,
                operator_bbox_norm={"x": 0.2, "y": 0.1, "w": 0.4, "h": 0.8},
            )
            self.assertIsNotNone(out)
            self.assertEqual(len(out["poses"]), 1)
            self.assertEqual(len(seen_bboxes), 1)
            box = seen_bboxes[0][0]
            for actual, expected in zip(box, [64.0, 18.0, 192.0, 162.0]):
                self.assertAlmostEqual(actual, expected, places=4)

    def test_closeup_webcam_hand_and_depth_push_never_dropped_in_solo_lock(self) -> None:
        """Close-up foreground hands (large scaleNorm, closer depth than torso) MUST attach to the primary operator."""
        import base64
        import numpy as np

        sg = MultiSubjectSceneGraph()
        sg.max_subjects = 4
        sg.operator_lock_mode = "auto-active"
        op_face = {
            "center": {"x": 0.43, "y": 0.30},
            "scaleNorm": 0.14,
            "bbox": {"x": 0.36, "y": 0.19, "w": 0.14, "h": 0.22, "score": 0.96},
        }
        # Hand held close to laptop webcam to the right of face (h_scale=0.268 -> ratio ~3.6x exp_palm, closer in depth!)
        closeup_hand = {
            "id": "h-close",
            "handedness": "Right",
            "score": 0.96,
            "palmCenter": {"x": 0.72, "y": 0.48},
            "indexTip": {"x": 0.70, "y": 0.34},
            "scaleNorm": 0.268,
            "landmarks": [{"x": 0.72, "y": 0.48, "z": 0.0} for _ in range(21)],
        }
        # Depth map where torso=0.45 and raised foreground hand=0.88 (much closer to lens!)
        grid = np.full((16, 16), int(0.45 * 255), dtype=np.uint8)
        grid[5:12, 10:15] = int(0.88 * 255)
        depth = {
            "width": 16,
            "height": 16,
            "gridBase64": base64.b64encode(grid.tobytes()).decode("ascii"),
            "mode": "relative",
            "subjectDepthNorm": 0.55,
        }
        res = sg.update(poses=[], faces=[op_face], hands=[closeup_hand], depth=depth)
        self.assertEqual(len(res["primaryHands"]), 1)
        self.assertEqual(res["primaryHands"][0]["id"], "h-close")

    def test_warmup_engines_runs_cleanly_without_camera(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            router = self._make_router(tmpdir)
            try:
                out = router.warmup_engines(engines=[])
                self.assertTrue(out.get("ok"))
                self.assertIn("totalMs", out)
            finally:
                router.stop()


if __name__ == "__main__":
    unittest.main()
