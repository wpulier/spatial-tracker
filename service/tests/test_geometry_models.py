from __future__ import annotations

from pathlib import Path
import sys
import tempfile
import unittest

SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from router.engine_router import PerceptionRouter
from router.runners.geometry_motion_runner import GeometryMotionRunner, _merge_collinear_segments


class TestGeometryNeuralModels(unittest.TestCase):
    def test_merge_collinear_segments_collapses_overlapping_shards(self) -> None:
        raw = [
            {"x1": 0.1, "y1": 0.66, "x2": 0.55, "y2": 0.661, "angleDeg": 0.1, "strength": 0.85},
            {"x1": 0.45, "y1": 0.662, "x2": 0.92, "y2": 0.66, "angleDeg": 179.8, "strength": 0.72},
            {"x1": 0.3, "y1": 0.1, "x2": 0.302, "y2": 0.62, "angleDeg": 89.8, "strength": 0.9},
        ]
        merged = _merge_collinear_segments(raw)
        self.assertEqual(len(merged), 2)
        horiz = [s for s in merged if s["axisGroup"] == "x"]
        self.assertEqual(len(horiz), 1)
        xs = sorted([horiz[0]["x1"], horiz[0]["x2"]])
        self.assertAlmostEqual(xs[0], 0.1, delta=0.02)
        self.assertAlmostEqual(xs[1], 0.92, delta=0.02)

    def test_zero_trust_unavailable_when_weights_absent(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            runner = GeometryMotionRunner(Path(td))
            import numpy as np

            dummy = np.zeros((180, 320, 3), dtype=np.uint8)
            ef_m, lines_m = runner.run_mlsd_lines(dummy)
            self.assertIsNone(ef_m)
            self.assertEqual(lines_m, [])

            ef_t, lines_t, contours_t = runner.run_teed_edges(dummy)
            self.assertIsNone(ef_t)
            self.assertEqual(lines_t, [])
            self.assertEqual(contours_t, [])

            ef_d, lines_d = runner.run_deeplsd_lines(dummy)
            self.assertIsNone(ef_d)
            self.assertEqual(lines_d, [])

    def test_plugins_registered_in_worker_onnx_pool_and_infer_when_weights_present(self) -> None:
        router = PerceptionRouter(worker_mode="inproc")
        mlsd = router.registry.get("backend:mlsd-lines")
        teed = router.registry.get("backend:teed-edges")
        deeplsd = router.registry.get("backend:deeplsd-lines")
        self.assertIsNotNone(mlsd)
        self.assertIsNotNone(teed)
        self.assertIsNotNone(deeplsd)
        assert mlsd is not None and teed is not None and deeplsd is not None
        self.assertEqual(mlsd.category, "geometry")
        self.assertEqual(teed.category, "geometry")
        self.assertEqual(deeplsd.category, "geometry")
        self.assertEqual(mlsd.worker_pool, "worker-onnx")
        self.assertEqual(teed.worker_pool, "worker-onnx")
        self.assertEqual(deeplsd.worker_pool, "worker-onnx")

        try:
            import cv2
            import numpy as np
        except Exception:
            return

        img = np.full((360, 640, 3), 180, dtype=np.uint8)
        cv2.rectangle(img, (60, 240), (580, 355), (60, 45, 35), -1)
        cv2.line(img, (60, 240), (580, 240), (20, 15, 10), 4)
        _, jpg = cv2.imencode(".jpg", img)
        jpeg_bytes = jpg.tobytes()

        if mlsd.is_available():
            router.update_router({"routing": {"geometry": {"enabled": True, "primaryEngineId": "backend:mlsd-lines"}}})
            patch = router.infer_jpeg(jpeg_bytes, tasks=["geometry"])
            self.assertEqual(patch["activeEngines"].get("geometry"), "backend:mlsd-lines")
            self.assertIsNotNone(patch.get("edges"))
            self.assertGreater(len(patch.get("lines") or []), 0)

        if teed.is_available():
            router.update_router({"routing": {"geometry": {"enabled": True, "primaryEngineId": "backend:teed-edges"}}})
            patch = router.infer_jpeg(jpeg_bytes, tasks=["geometry"])
            self.assertEqual(patch["activeEngines"].get("geometry"), "backend:teed-edges")
            self.assertIsNotNone(patch.get("edges"))
            self.assertGreater(len(patch.get("lines") or []), 0)

        if deeplsd.is_available():
            router.update_router({"routing": {"geometry": {"enabled": True, "primaryEngineId": "backend:deeplsd-lines"}}})
            patch = router.infer_jpeg(jpeg_bytes, tasks=["geometry"])
            self.assertEqual(patch["activeEngines"].get("geometry"), "backend:deeplsd-lines")
            self.assertIsNotNone(patch.get("edges"))
            self.assertGreater(len(patch.get("lines") or []), 0)


if __name__ == "__main__":
    unittest.main()
