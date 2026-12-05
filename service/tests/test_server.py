"""Unit tests for the standalone 12-Domain Spatial Perception Router service (:8770).

Runs cleanly with Python 3 stdlib only (and exercises OpenCV/ONNX/ANE SOTA runners
when installed):
- Isolated owner=="tracker", default ports (:8770, SRT :9720, XML :8772)
- Chrome Private Network Access (Access-Control-Allow-Private-Network: true) + CORS
  + OPTIONS preflight across all endpoints (including v2 /api/profiles, /api/models, /api/audio, /api/vlm/query)
- GET /api/stream SSE headers, immediate `: connected` flush, and live POST /api/frame broadcast
- 12-domain engine catalog, Product Experience Profiles save/apply, Model catalog
- Dark-room CLAHE+Gamma boost, AprilTag/ArUco 6DoF solvePnP, ELSED + GeoCalib horizon,
  Optical Flow + LK point trails, Multi-Subject Scene Graph MOT & anti-hijack lock,
  and fast Video Depth Anything ONNX (verifying zero CoreML EP partition stall!).
"""
from __future__ import annotations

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

from router.scene_graph import MultiSubjectSceneGraph
from server import create_server


class TrackerRouterServerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.server, self.ingest, self.router, self.shutdown = create_server(
            host="127.0.0.1",
            port=0,
            srt_port=9720,
            settings_port=8772,
            ws_port=0,
            vmc_port=0,
            phone_state_path=Path(self.tmpdir.name) / "tracker-phone.json",
            profiles_path=Path(self.tmpdir.name) / "tracker-profiles.json",
            allow_usb=False,
            excluded_hosts={"192.168.1.99"},
            enable_srt=False,
            enable_ws=False,
            enable_vmc=False,
        )
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.shutdown()
        self.server.server_close()
        self.tmpdir.cleanup()

    def _req(
        self,
        method: str,
        path: str,
        body: dict | None = None,
        origin: str = "https://telescope-mu.vercel.app",
        timeout: float = 30.0,
    ):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        try:
            headers = {"Origin": origin}
            raw = None
            if body is not None:
                headers["Content-Type"] = "application/json"
                raw = json.dumps(body).encode("utf-8")
            conn.request(method, path, body=raw, headers=headers)
            resp = conn.getresponse()
            data = resp.read()
            hdrs = dict(resp.getheaders())
            return resp.status, hdrs, data
        finally:
            conn.close()

    def test_health_and_cors_pna_headers(self) -> None:
        status, hdrs, data = self._req("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(hdrs.get("Access-Control-Allow-Private-Network"), "true")
        self.assertEqual(hdrs.get("Access-Control-Allow-Origin"), "https://telescope-mu.vercel.app")
        body = json.loads(data.decode("utf-8"))
        self.assertEqual(body["owner"], "tracker")
        self.assertEqual(body["srtPort"], 9720)
        self.assertEqual(body["settingsPort"], 8772)
        self.assertIn("sse-stream", body["capabilities"])
        self.assertIn("perception-router", body["capabilities"])
        self.assertIn("multi-subject-mot", body["capabilities"])

    def test_options_preflight_on_all_routes(self) -> None:
        routes = (
            "/api/health",
            "/api/logs",
            "/api/router",
            "/api/profiles",
            "/api/profiles/apply",
            "/api/defaults",
            "/api/registry/register",
            "/api/models",
            "/api/models/install",
            "/api/vlm/query",
            "/api/audio",
            "/api/benchmarks/run",
            "/api/stream",
            "/api/frame",
            "/api/infer",
            "/api/vmc/status",
            "/api/vmc/output",
            "/api/camera/projector-preset",
            "/api/stage/calibration",
            "/api/video.mjpeg",
            "/api/snapshot.jpg",
        )
        for route in routes:
            status, hdrs, _ = self._req("OPTIONS", route)
            self.assertEqual(status, 204, route)
            self.assertEqual(hdrs.get("Access-Control-Allow-Private-Network"), "true", route)
            self.assertIn("POST", hdrs.get("Access-Control-Allow-Methods", ""), route)

    def test_universal_infer_endpoint_validation_and_headers(self) -> None:
        import base64

        status_bad, hdrs_bad, _ = self._req("POST", "/api/infer", {})
        self.assertEqual(status_bad, 400)
        self.assertEqual(hdrs_bad.get("Access-Control-Allow-Private-Network"), "true")

        tiny_jpeg = base64.b64encode(b"\xff\xd8\xff\xe0TEST\xff\xd9").decode("ascii")
        status_ok, hdrs_ok, data_ok = self._req(
            "POST",
            "/api/infer",
            {"jpegBase64": f"data:image/jpeg;base64,{tiny_jpeg}", "tasks": ["hands"], "mirrorX": True},
        )
        self.assertEqual(status_ok, 200)
        self.assertEqual(hdrs_ok.get("Access-Control-Allow-Private-Network"), "true")
        parsed = json.loads(data_ok.decode("utf-8"))
        self.assertTrue(parsed["ok"])
        self.assertIn("activeEngines", parsed)
        self.assertIn("timingsMs", parsed)

    def test_12_domain_router_catalog_profiles_models_and_audio(self) -> None:
        status, _, data = self._req("GET", "/api/router")
        self.assertEqual(status, 200)
        body = json.loads(data.decode("utf-8"))
        ids = {e["id"] for e in body["engines"]}
        modalities_present = {e["modality"] for e in body["engines"]}
        for expected_mod in (
            "hands", "face", "pose", "subjects", "segmentation", "depth",
            "objects", "motion", "geometry", "semantics", "audio", "preprocess",
        ):
            self.assertIn(expected_mod, modalities_present)

        for expected_id in (
            "backend:apple-vision-hands",
            "backend:apple-vision-body3d",
            "backend:apple-vision-body2d",
            "backend:apple-vision-person-instances",
            "backend:apple-vision-foreground-lift",
            "backend:apple-vision-ocr",
            "backend:apple-vision-flow",
            "backend:botsort",
            "backend:botsort-reid",
            "backend:rvm",
            "backend:birefnet-lite",
            "backend:sapiens-parts",
            "backend:apriltag-aruco",
            "backend:yolo26",
            "backend:yoloe-26",
            "backend:rf-detr",
            "backend:depth-anything-v2-onnx",
            "backend:da3-coreml",
            "backend:moge2",
            "backend:rtmw3d",
            "backend:rtmo",
            "backend:elsed-lines",
            "backend:opencv-flow-lk",
            "backend:opencv-clahe-gamma",
            "backend:mlx-smolvlm2",
            "backend:silero-vad",
        ):
            self.assertIn(expected_id, ids)

        # Zero fake duplicate depth aliases in catalog; all real distinct depth models are registered!
        self.assertNotIn("backend:video-depth-anything", ids)
        for real_depth_id in (
            "backend:da2-coreml",
            "backend:da2-metric-indoor",
            "backend:da3-coreml",
            "backend:depth-anything-v2-onnx",
            "backend:depth-anything-v3",
        ):
            self.assertIn(real_depth_id, ids)

        # Zero fake availability for uninstalled weights (da3-coreml & neuflow-v2)
        eng_map = {e["id"]: e for e in body["engines"]}
        models_dir = SERVICE_DIR / "models"
        if not (models_dir / "DepthAnything3Small.mlpackage").exists():
            self.assertFalse(eng_map["backend:da3-coreml"]["available"])
        if not (models_dir / "neuflow_v2.onnx").is_file():
            self.assertFalse(eng_map["backend:neuflow-v2"]["available"])

        # Canonical /api/defaults GET + POST round-trip
        st_d0, _, d_d0 = self._req("GET", "/api/defaults")
        self.assertEqual(st_d0, 200)
        self.assertTrue(json.loads(d_d0.decode("utf-8"))["ok"])

        st_d1, _, d_d1 = self._req(
            "POST",
            "/api/defaults",
            {
                "version": 1,
                "activeConsumerStackId": "sky-navigation",
                "categoryDefaults": {"hands": "backend:apple-vision-hands", "depth": "backend:depth-anything-v2-onnx"},
            },
        )
        self.assertEqual(st_d1, 200)
        self.assertEqual(json.loads(d_d1.decode("utf-8"))["defaults"]["activeConsumerStackId"], "sky-navigation")

        # Dynamic custom category + external model registration (`POST /api/registry/register`)
        st_reg, _, d_reg = self._req(
            "POST",
            "/api/registry/register",
            {
                "category": {"id": "thermal", "name": "Thermal Cam", "group": "spatial"},
                "model": {
                    "id": "external:flir-lepton",
                    "modality": "thermal",
                    "label": "FLIR Lepton Thermal",
                    "shortLabel": "FLIR",
                },
            },
        )
        self.assertEqual(st_reg, 200)
        reg_body = json.loads(d_reg.decode("utf-8"))
        self.assertTrue(reg_body["ok"])
        self.assertIn("external:flir-lepton", {e["id"] for e in reg_body["engines"]})

        # Legacy Profiles SAVE / GET / APPLY compat
        st_s, _, d_s = self._req(
            "POST",
            "/api/profiles",
            {
                "id": "custom-lab-default",
                "name": "Custom Lab Default",
                "purpose": "Promoted A/B/C Winner",
                "enabledModalities": ["hands", "geometry"],
                "routerOverrides": {"geometry": {"enabled": True, "primaryEngineId": "backend:elsed-lines"}},
                "calibrationOverrides": {"darkRoomBoost": True},
            },
        )
        self.assertEqual(st_s, 200)
        self.assertTrue(json.loads(d_s.decode("utf-8"))["ok"])

        st_a, _, d_a = self._req("POST", "/api/profiles/apply", {"profileId": "custom-lab-default"})
        self.assertEqual(st_a, 200)
        applied = json.loads(d_a.decode("utf-8"))
        self.assertEqual(applied["activeProfileId"], "custom-lab-default")
        self.assertTrue(applied["darkRoomBoost"])

        # Models catalog
        st_m, _, d_m = self._req("GET", "/api/models")
        self.assertEqual(st_m, 200)
        m_keys = {m["key"] for m in json.loads(d_m.decode("utf-8"))["models"]}
        self.assertIn("da3-small", m_keys)
        self.assertIn("rvm-mobilenetv3", m_keys)
        self.assertIn("silero-vad", m_keys)

        # Audio update
        st_au, _, d_au = self._req(
            "POST",
            "/api/audio",
            {"rmsDb": -22.5, "vadActive": True, "activeSpeakerTrackId": "S1", "speakerScores": {"S1": 0.91}},
        )
        self.assertEqual(st_au, 200)
        au = json.loads(d_au.decode("utf-8"))["audio"]
        self.assertTrue(au["vadActive"])
        self.assertEqual(au["activeSpeakerTrackId"], "S1")

    def test_multi_subject_scene_graph_and_operator_lock(self) -> None:
        sg = MultiSubjectSceneGraph()
        pose1 = {
            "rigFormat": "apple-vision-19",
            "landmarks": [{"x": 0.25, "y": 0.3, "z": 0.0}, {"x": 0.28, "y": 0.75, "z": 0.0}],
            "bbox": {"x": 0.18, "y": 0.2, "w": 0.18, "h": 0.65, "score": 0.95},
            "score": 0.95,
        }
        pose2 = {
            "rigFormat": "apple-vision-19",
            "landmarks": [{"x": 0.72, "y": 0.3, "z": 0.0}, {"x": 0.75, "y": 0.75, "z": 0.0}],
            "bbox": {"x": 0.64, "y": 0.2, "w": 0.18, "h": 0.65, "score": 0.92},
            "score": 0.92,
        }
        hand_on_s1 = {"palmCenter": {"x": 0.26, "y": 0.48}, "score": 0.94}
        g1 = sg.update(poses=[pose1, pose2], faces=[], hands=[hand_on_s1])
        self.assertEqual(len(g1["subjects"]), 2)
        self.assertEqual(g1["primarySubjectId"], "S1")

        # Pin S2 and ensure Primary Operator Lock holds S2 even when S1 raises hand
        sg.operator_lock_mode = "pinned-subject"
        sg.pinned_subject_id = "S2"
        g2 = sg.update(poses=[pose1, pose2], faces=[], hands=[hand_on_s1])
        self.assertEqual(g2["primarySubjectId"], "S2")

    def test_sota_runners_when_cv_installed(self) -> None:
        import base64
        import importlib.util

        if importlib.util.find_spec("cv2") is None or importlib.util.find_spec("numpy") is None:
            return
        import cv2
        import numpy as np

        canvas = np.full((360, 640, 3), 20, dtype=np.uint8)
        cv2.rectangle(canvas, (70, 40), (570, 320), (240, 240, 240), 3)
        cv2.line(canvas, (0, 0), (639, 359), (200, 200, 200), 2)
        if hasattr(cv2, "aruco"):
            d = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
            tag = cv2.aruco.generateImageMarker(d, 7, 100)
            canvas[130:230, 270:370] = cv2.cvtColor(tag, cv2.COLOR_GRAY2BGR)
        ok, buf = cv2.imencode(".jpg", canvas)
        self.assertTrue(ok)
        b64 = base64.b64encode(buf.tobytes()).decode("ascii")

        # 1. ELSED / LSD sub-pixel wireframe lines + GeoCalib horizon
        self._req("POST", "/api/router", {"routing": {"geometry": {"enabled": True, "primaryEngineId": "backend:elsed-lines"}}})
        st1, _, d1 = self._req("POST", "/api/infer", {"jpegBase64": b64, "tasks": ["geometry"]})
        self.assertEqual(st1, 200)
        p1 = json.loads(d1.decode("utf-8"))
        self.assertEqual(p1["activeEngines"].get("geometry"), "backend:elsed-lines")
        self.assertGreater(len(p1.get("lines", [])), 0)
        self.assertIn("calibration3d", p1)

        # 1b. Classic OpenCV Canny + HoughLinesP
        self._req("POST", "/api/router", {"routing": {"geometry": {"enabled": True, "primaryEngineId": "backend:opencv-canny-hough"}}})
        st1b, _, d1b = self._req("POST", "/api/infer", {"jpegBase64": b64, "tasks": ["geometry"]})
        self.assertEqual(st1b, 200)
        p1b = json.loads(d1b.decode("utf-8"))
        self.assertEqual(p1b["activeEngines"].get("geometry"), "backend:opencv-canny-hough")
        self.assertGreater(len(p1b.get("lines", [])), 0)

        # 2. Dark-Room CLAHE+Gamma pre-processing on dim frame
        dark = np.clip(canvas.astype(np.float32) * 0.12, 0, 255).astype(np.uint8)
        _, dbuf = cv2.imencode(".jpg", dark)
        dark_b64 = base64.b64encode(dbuf.tobytes()).decode("ascii")
        st_dr, _, d_dr = self._req("POST", "/api/infer", {"jpegBase64": dark_b64, "tasks": ["preprocess"], "darkRoomBoost": True})
        self.assertEqual(st_dr, 200)
        p_dr = json.loads(d_dr.decode("utf-8"))
        self.assertTrue(p_dr["preprocess"]["boostApplied"])
        self.assertLess(p_dr["preprocess"]["meanLuma"], 65.0)

        # 3. AprilTag / ArUco 6DoF solvePnP (<2ms)
        if hasattr(cv2, "aruco"):
            st_tag, _, d_tag = self._req("POST", "/api/infer", {"jpegBase64": b64, "tasks": ["apriltag"], "mirrorX": False})
            self.assertEqual(st_tag, 200)
            p_tag = json.loads(d_tag.decode("utf-8"))
            self.assertGreaterEqual(len(p_tag.get("objects", [])), 1)
            self.assertIsNotNone(p_tag["objects"][0].get("pose6DoF"))

        # 4. Optical flow + tracked points with 16x9 vector grid
        self._req("POST", "/api/router", {"routing": {"motion": {"enabled": True, "primaryEngineId": "backend:opencv-flow-lk"}}})
        st2a, _, _ = self._req("POST", "/api/infer", {"jpegBase64": b64, "tasks": ["flow"]})
        self.assertEqual(st2a, 200)
        st2b, _, d2b = self._req("POST", "/api/infer", {"jpegBase64": b64, "tasks": ["flow"]})
        self.assertEqual(st2b, 200)
        p2 = json.loads(d2b.decode("utf-8"))
        self.assertIn("motionFlow", p2)
        self.assertIn("trackedPoints", p2)
        self.assertEqual(p2["motionFlow"]["gridCols"], 16)

        # 5. Honest Multi-Engine Neural Depth (FP16 V2 ONNX, Real DA3 ONNX, Metric Indoor MPS, Apple CoreML ANE)
        #    + zero silent fallback for missing models (`backend:moge2`)
        models_dir = SERVICE_DIR / "models"
        if importlib.util.find_spec("onnxruntime") is not None and (
            (models_dir / "depth-anything-v2-small-fp16.onnx").is_file()
            or (models_dir / "depth-anything-v3-small.onnx").is_file()
        ):
            self._req("POST", "/api/router", {"routing": {"depth": {"enabled": True, "primaryEngineId": "backend:depth-anything-v2-onnx"}}})
            st3, _, d3 = self._req("POST", "/api/infer", {"jpegBase64": b64, "tasks": ["depth"]})
            self.assertEqual(st3, 200)
            p3 = json.loads(d3.decode("utf-8"))
            self.assertEqual(p3["activeEngines"].get("depth"), "backend:depth-anything-v2-onnx")
            self.assertEqual(p3["routingStatus"]["depth"]["state"], "live")
            self.assertEqual(p3["depth"]["width"], 96)
            self.assertEqual(p3["depth"]["height"], 54)

            if not (models_dir / "moge2.onnx").exists():
                st3b, _, d3b = self._req(
                    "POST",
                    "/api/infer",
                    {"jpegBase64": b64, "tasks": ["depth"], "engines": {"depth": "backend:moge2"}},
                )
                self.assertEqual(st3b, 200)
                p3b = json.loads(d3b.decode("utf-8"))
                self.assertIsNone(p3b.get("depth"))
                self.assertEqual(p3b["routingStatus"]["depth"]["state"], "unavailable")

            if (models_dir / "da3-small-onnx" / "onnx" / "model.onnx").is_file():
                st3c, _, d3c = self._req(
                    "POST",
                    "/api/infer",
                    {"jpegBase64": b64, "tasks": ["depth"], "engines": {"depth": "backend:depth-anything-v3"}},
                )
                self.assertEqual(st3c, 200)
                p3c = json.loads(d3c.decode("utf-8"))
                self.assertEqual(p3c["activeEngines"].get("depth"), "backend:depth-anything-v3")
                self.assertEqual(p3c["routingStatus"]["depth"]["state"], "live")
                self.assertEqual(p3c["depth"]["width"], 96)

            if (models_dir / "da2-metric-indoor-small" / "model.safetensors").is_file() and importlib.util.find_spec("torch") is not None:
                st3d, _, d3d = self._req(
                    "POST",
                    "/api/infer",
                    {"jpegBase64": b64, "tasks": ["depth"], "engines": {"depth": "backend:da2-metric-indoor"}},
                    timeout=50.0,
                )
                self.assertEqual(st3d, 200)
                p3d = json.loads(d3d.decode("utf-8"))
                self.assertEqual(p3d["activeEngines"].get("depth"), "backend:da2-metric-indoor")
                self.assertEqual(p3d["depth"]["mode"], "metric")
                self.assertIsNotNone(p3d["depth"].get("subjectDepthM"))

            if (models_dir / "DepthAnythingV2SmallF16.mlpackage").exists():
                st3e, _, d3e = self._req(
                    "POST",
                    "/api/infer",
                    {
                        "jpegBase64": b64,
                        "tasks": ["depth"],
                        "engines": {"depth": "backend:da2-coreml"},
                        "requestedSignals": ["depthNormals"],
                    },
                )
                self.assertEqual(st3e, 200)
                p3e = json.loads(d3e.decode("utf-8"))
                self.assertEqual(p3e["activeEngines"].get("depth"), "backend:da2-coreml")
                self.assertEqual(p3e["routingStatus"]["depth"]["state"], "live")
                self.assertEqual(p3e["depth"]["width"], 96)
                self.assertIsNotNone(p3e.get("normals"))

        # 5b. Real Silero VAD ONNX inference when silero_vad.onnx + onnxruntime are installed
        if importlib.util.find_spec("onnxruntime") is not None and (models_dir / "silero_vad.onnx").is_file():
            pcm_silent = [0.0] * 512
            st_sv, _, d_sv = self._req("POST", "/api/audio", {"rmsDb": -55.0, "pcmSamples": pcm_silent, "sampleRate": 16000})
            self.assertEqual(st_sv, 200)
            au_sv = json.loads(d_sv.decode("utf-8"))["audio"]
            self.assertIsNotNone(au_sv.get("vadProb"))
            self.assertLess(au_sv["vadProb"], 0.5)

        # 6. Native camera stop endpoint always succeeds cleanly
        st4, _, d4 = self._req("POST", "/api/native-camera", {"action": "stop"})
        self.assertEqual(st4, 200)
        self.assertFalse(json.loads(d4.decode("utf-8"))["active"])

        # 7. Per-request explicit `engines` override (race-free switching without POST /api/router!) + `useLatestFrame`
        st5a, _, d5a = self._req(
            "POST",
            "/api/infer",
            {
                "jpegBase64": b64,
                "tasks": ["geometry"],
                "engines": {"geometry": "backend:opencv-canny-hough"},
            },
        )
        self.assertEqual(st5a, 200)
        self.assertEqual(json.loads(d5a.decode("utf-8"))["activeEngines"].get("geometry"), "backend:opencv-canny-hough")

        st5b, _, d5b = self._req(
            "POST",
            "/api/infer",
            {
                "useLatestFrame": True,
                "tasks": ["geometry"],
                "engines": {"geometry": "backend:elsed-lines"},
            },
        )
        self.assertEqual(st5b, 200)
        self.assertEqual(json.loads(d5b.decode("utf-8"))["activeEngines"].get("geometry"), "backend:elsed-lines")

        # 8. Explicit `backend:mediapipe-hands` routing (must NOT silently fall into Apple Vision ANE)
        if importlib.util.find_spec("mediapipe") is not None and (models_dir / "hand_landmarker.task").is_file():
            st_mp, _, d_mp = self._req(
                "POST",
                "/api/infer",
                {
                    "useLatestFrame": True,
                    "tasks": ["mediapipe-hands"],
                    "engines": {"hands": "backend:mediapipe-hands"},
                },
            )
            self.assertEqual(st_mp, 200)
            self.assertEqual(json.loads(d_mp.decode("utf-8"))["activeEngines"].get("hands"), "backend:mediapipe-hands")

    def test_sse_handshake_and_external_frame_broadcast(self) -> None:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=4.0)
        conn.request("GET", "/api/stream", headers={"Origin": "https://telescope-mu.vercel.app"})
        resp = conn.getresponse()
        self.assertEqual(resp.status, 200)
        self.assertEqual(resp.getheader("Cache-Control"), "no-cache")
        self.assertEqual(resp.getheader("X-Accel-Buffering"), "no")
        self.assertEqual(resp.getheader("Access-Control-Allow-Private-Network"), "true")

        first_line = resp.fp.readline().decode("utf-8")
        self.assertEqual(first_line.strip(), ": connected")
        _blank = resp.fp.readline()

        post_status, _, _ = self._req(
            "POST",
            "/api/frame",
            {
                "activeEngines": {"depth": "external:ingest", "thermal": "external:flir-lepton"},
                "depth": {
                    "width": 64,
                    "height": 36,
                    "gridBase64": "",
                    "mode": "metric",
                    "subjectDepthNorm": 0.81,
                    "subjectDepthM": 1.15,
                    "engineId": "external:ingest",
                },
                "customOutputs": {
                    "thermal": {
                        "categoryId": "thermal",
                        "engineId": "external:flir-lepton",
                        "updatedAtMs": 999,
                        "scalar": {"label": "Peak", "value": 37.4, "unit": "C"},
                    }
                },
            },
        )
        self.assertEqual(post_status, 200)

        data_line = resp.fp.readline().decode("utf-8")
        self.assertTrue(data_line.startswith("data: "))
        parsed = json.loads(data_line[len("data: ") :])
        self.assertEqual(parsed["schemaVersion"], 1)
        self.assertEqual(parsed["depth"]["subjectDepthM"], 1.15)
        self.assertEqual(parsed["activeEngines"]["depth"], "external:ingest")
        self.assertEqual(parsed["customOutputs"]["thermal"]["scalar"]["value"], 37.4)
        conn.close()

    def test_snapshot_cors_and_anti_hijack_exclusion(self) -> None:
        self.ingest.push_jpeg_frame(b"\xff\xd8\xff\xe0TESTJPEG\xff\xd9")
        status, hdrs, data = self._req("GET", "/api/snapshot.jpg")
        self.assertEqual(status, 200)
        self.assertEqual(hdrs.get("Access-Control-Allow-Private-Network"), "true")
        self.assertTrue(data.startswith(b"\xff\xd8"))

        res = self.ingest.probe_phone("192.168.1.99")
        self.assertFalse(res["reachable"])
        self.assertIn("excluded", str(res.get("error", "")).lower())

    def test_audit_endpoint_and_no_sticky_preprocess_leak(self) -> None:
        import base64
        import importlib.util

        # Enable darkRoomBoost on router state, then send a scoped tasks=["apriltag"] request with darkRoomBoost=False
        self._req("POST", "/api/router", {"darkRoomBoost": True})
        if importlib.util.find_spec("cv2") is not None and importlib.util.find_spec("numpy") is not None:
            import cv2
            import numpy as np

            img = np.full((180, 320, 3), 80, dtype=np.uint8)
            _, buf = cv2.imencode(".jpg", img)
            b64 = base64.b64encode(buf.tobytes()).decode("ascii")
            st_i, _, d_i = self._req(
                "POST",
                "/api/infer",
                {
                    "jpegBase64": b64,
                    "tasks": ["apriltag"],
                    "engines": {"objects": "backend:apriltag-aruco"},
                    "darkRoomBoost": False,
                    "openVocabPrompts": ["phone", "pillow"],
                },
            )
            self.assertEqual(st_i, 200)
            inf = json.loads(d_i.decode("utf-8"))
            self.assertNotIn("preprocess", inf.get("activeEngines", {}))
            rs_obj = (inf.get("routingStatus") or {}).get("objects") or {}
            self.assertIn("openVocabPrompts", rs_obj.get("ignoredParams") or [])

        st_a, hdrs_a, d_a = self._req("GET", "/api/audit")
        self.assertEqual(st_a, 200)
        self.assertEqual(hdrs_a.get("Access-Control-Allow-Private-Network"), "true")
        rep = json.loads(d_a.decode("utf-8"))
        self.assertTrue(rep["ok"])
        self.assertIsInstance(rep["models"], list)
        self.assertGreater(len(rep["models"]), 10)

    def test_binary_infer_endpoint_model_params_parallel_and_vad_hangover(self) -> None:
        import importlib.util

        # OPTIONS preflight on /api/infer-bin allows X-Spatial-Params header
        st_opt, hdrs_opt, _ = self._req("OPTIONS", "/api/infer-bin")
        self.assertEqual(st_opt, 204)
        self.assertIn("X-Spatial-Params", hdrs_opt.get("Access-Control-Allow-Headers", ""))

        if importlib.util.find_spec("cv2") is not None and importlib.util.find_spec("numpy") is not None:
            import cv2
            import numpy as np

            img = np.full((360, 640, 3), 24, dtype=np.uint8)
            cv2.rectangle(img, (80, 50), (560, 310), (235, 235, 235), 3)
            ok, buf = cv2.imencode(".jpg", img)
            self.assertTrue(ok)
            jpeg_bytes = buf.tobytes()

            meta = {
                "tasks": ["geometry", "flow", "apriltag"],
                "engines": {
                    "geometry": "backend:elsed-lines",
                    "motion": "backend:opencv-flow-lk",
                    "objects": "backend:apriltag-aruco",
                },
                "mirrorX": True,
                "modelParams": {
                    "backend:elsed-lines": {"edgeThreshold": 36, "minLineLength": 22},
                    "backend:opencv-flow-lk": {"maxPoints": 24},
                    "backend:apriltag-aruco": {"tagSizeM": 0.15},
                },
            }

            conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5.0)
            conn.request(
                "POST",
                "/api/infer-bin",
                body=jpeg_bytes,
                headers={
                    "Origin": "http://localhost:3000",
                    "Content-Type": "image/jpeg",
                    "X-Spatial-Params": json.dumps(meta),
                },
            )
            resp = conn.getresponse()
            raw = resp.read()
            hdrs = dict(resp.getheaders())
            conn.close()

            self.assertEqual(resp.status, 200)
            self.assertEqual(hdrs.get("Access-Control-Allow-Private-Network"), "true")
            res = json.loads(raw.decode("utf-8"))
            self.assertTrue(res["ok"])
            self.assertEqual(res["activeEngines"].get("geometry"), "backend:elsed-lines")
            self.assertEqual(res["activeEngines"].get("motion"), "backend:opencv-flow-lk")
            # Verify appliedParams contract echoed cleanly from serving modelParams
            rs_geom = (res.get("routingStatus") or {}).get("geometry") or {}
            self.assertEqual((rs_geom.get("appliedParams") or {}).get("minLineLength"), 22)
            rs_obj = (res.get("routingStatus") or {}).get("objects") or {}
            self.assertAlmostEqual(float((rs_obj.get("appliedParams") or {}).get("tagSizeM", 0)), 0.15, places=2)

        # Verify Silero/audio VAD hangover holds active speech across a brief silent dip
        st1, _, d1 = self._req(
            "POST",
            "/api/audio",
            {"rmsDb": -18.0, "vadActive": True, "vadThreshold": 0.45, "hangoverMs": 400},
        )
        self.assertEqual(st1, 200)
        self.assertTrue(json.loads(d1.decode("utf-8"))["audio"]["vadActive"])

        st2, _, d2 = self._req(
            "POST",
            "/api/audio",
            {"rmsDb": -58.0, "vadActive": False, "vadThreshold": 0.45, "hangoverMs": 400},
        )
        self.assertEqual(st2, 200)
        # Still held active within the 400ms hangover window!
        self.assertTrue(json.loads(d2.decode("utf-8"))["audio"]["vadActive"])

    def test_frontier_20_category_endpoints_and_ane_tasks(self) -> None:
        import base64
        import importlib.util
        import math

        # Verify /api/audit reports all 20 categories and new frontier models
        st_a, _, d_a = self._req("GET", "/api/audit")
        self.assertEqual(st_a, 200)
        models = json.loads(d_a.decode("utf-8"))["models"]
        ids = {m["id"] for m in models}
        for expected_id in (
            "backend:apple-vision-saliency",
            "backend:apple-vision-aesthetics",
            "backend:apple-vision-document",
            "backend:apple-vision-animal-pose",
            "backend:apple-vision-track",
            "backend:opencv-light-probe",
            "backend:opencv-csrt-track",
            "backend:depth-pointcloud-3d",
            "backend:yamnet-events",
            "backend:mlx-molmo",
        ):
            self.assertIn(expected_id, ids)

        # OPTIONS preflight on all 4 new endpoints
        for route in ("/api/ground", "/api/track/seed", "/api/scene3d/capture", "/api/speech/transcribe"):
            st_o, hdrs_o, _ = self._req("OPTIONS", route)
            self.assertEqual(st_o, 204)
            self.assertEqual(hdrs_o.get("Access-Control-Allow-Private-Network"), "true")

        if importlib.util.find_spec("cv2") is not None and importlib.util.find_spec("numpy") is not None:
            import cv2
            import numpy as np

            img = np.full((240, 320, 3), 50, dtype=np.uint8)
            cv2.rectangle(img, (110, 70), (210, 170), (235, 220, 180), -1)
            cv2.putText(img, "SCAN TEST", (118, 128), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (20, 20, 20), 2)
            _, buf = cv2.imencode(".jpg", img)
            b64 = base64.b64encode(buf.tobytes()).decode("ascii")

            # OpenCV Light Probe
            st_l, _, d_l = self._req(
                "POST", "/api/infer",
                {"jpegBase64": b64, "tasks": ["optics"], "engines": {"optics": "backend:opencv-light-probe"}},
            )
            self.assertEqual(st_l, 200)
            op = json.loads(d_l.decode("utf-8")).get("optics") or {}
            self.assertGreaterEqual(op.get("kelvin", 0), 2500)

            # Seed & step OpenCV CSRT Point Tracker
            st_s, _, d_s = self._req(
                "POST", "/api/track/seed",
                {"jpegBase64": b64, "x": 0.5, "y": 0.5, "engineId": "backend:opencv-csrt-track", "mirrorX": False},
            )
            self.assertEqual(st_s, 200)
            self.assertTrue(json.loads(d_s.decode("utf-8"))["pointTrack"]["active"])

            # Depth -> 3D Point Cloud capture when depth ONNX exists
            models_dir = Path(__file__).resolve().parents[1] / "models"
            if importlib.util.find_spec("onnxruntime") is not None and (models_dir / "depth-anything-v3-small.onnx").is_file():
                st_3d, _, d_3d = self._req(
                    "POST", "/api/scene3d/capture",
                    {"jpegBase64": b64, "engineId": "backend:depth-pointcloud-3d", "mirrorX": False},
                    timeout=50.0,
                )
                self.assertEqual(st_3d, 200)
                c3d = json.loads(d_3d.decode("utf-8"))
                self.assertTrue(c3d["ok"])
                self.assertGreater(len(c3d["scene3d"]["points"]), 500)

            # Real YAMNet 521-class audio event inference when yamnet.tflite exists
            if importlib.util.find_spec("mediapipe") is not None and (models_dir / "yamnet.tflite").is_file():
                pcm = [0.4 * math.sin(2.0 * math.pi * 1000.0 * i / 16000.0) for i in range(4096)]
                st_y, _, d_y = self._req(
                    "POST", "/api/speech/transcribe",
                    {"pcmSamples": pcm, "sampleRate": 16000, "engineId": "backend:yamnet-events"},
                )
                self.assertEqual(st_y, 200)
                y_out = json.loads(d_y.decode("utf-8"))
                self.assertTrue(y_out["ok"])
                self.assertGreaterEqual(len(y_out["acoustic"]["topClasses"]), 1)

    def test_wave2_signal_unlocks_and_bug_fixes(self):
        """Verifies Shepperd 4-branch quaternion fix, demand-gated wire signals, pitch F0 & .PLY export."""
        import importlib.util
        import math
        import numpy as np
        from router.runners.objects_hoi_runner import _rotmat_to_quat, _rotmat_to_euler_deg
        from router.preprocess import DarkRoomPreprocessor
        from router.runners.geometry_motion_runner import GeometryMotionRunner
        from router.runners.vlm_audio_runner import VlmAudioRunner
        from router.runners.depth_runner import DepthRunner
        from router.runners.scene3d_runner import Scene3DRunner

        # 1. Shepperd 4-branch quaternion MUST handle trace(R) <= 0 (180-deg facing camera!)
        for axis_rot in (
            np.diag([1.0, -1.0, -1.0]),   # 180 deg around X -> tr = -1
            np.diag([-1.0, 1.0, -1.0]),   # 180 deg around Y -> tr = -1
            np.diag([-1.0, -1.0, 1.0]),   # 180 deg around Z -> tr = -1
        ):
            q = _rotmat_to_quat(axis_rot)
            norm = math.sqrt(sum(c * c for c in q))
            self.assertAlmostEqual(norm, 1.0, places=3)
            self.assertNotEqual(q, [0.0, 0.0, 0.0, 1.0], "180-deg rotation must NEVER fall back to identity!")
        eul = _rotmat_to_euler_deg(np.eye(3))
        self.assertEqual(eul, {"x": 0.0, "y": 0.0, "z": 0.0})

        # 2. Preprocess exposure scopes + demand-gated 32-bin lumaHistogram
        import cv2
        img = np.full((90, 160, 3), 38, dtype=np.uint8)
        cv2.rectangle(img, (20, 15), (140, 75), (210, 190, 170), 3)
        ok_enc, buf = cv2.imencode(".jpg", img)
        self.assertTrue(ok_enc)
        jpeg = buf.tobytes()

        pre = DarkRoomPreprocessor()
        _, meta_off = pre.process_jpeg(jpeg, force_boost=True, include_histogram=False)
        self.assertNotIn("lumaHistogram", meta_off)
        self.assertIn("appliedGamma", meta_off)
        self.assertIn("contrastLift", meta_off)
        self.assertIn("sharpness", meta_off)
        self.assertIn("kelvin", meta_off)
        _, meta_on = pre.process_jpeg(jpeg, force_boost=True, include_histogram=True)
        self.assertIn("lumaHistogram", meta_on)
        self.assertEqual(len(meta_on["lumaHistogram"]), 32)

        # 3. Geometry Manhattan VP + demand-gated Flow Physics (divergence/curl/FOE)
        models_dir = Path(__file__).resolve().parents[1] / "models"
        gm = GeometryMotionRunner(models_dir)
        _, lines = gm.run_elsed_lines(img, 40)
        cal = gm.estimate_geocalib_horizon(lines)
        self.assertIn("vanishingPoints", cal)
        self.assertIn("vfovDeg", cal)
        # Seed prev frame then step with shifted frame
        gm.run_optical_flow_and_points(img, include_physics=False)
        img2 = np.roll(img, 4, axis=1)
        flow_off, _ = gm.run_optical_flow_and_points(img2, include_physics=False)
        self.assertIsNotNone(flow_off)
        self.assertNotIn("divergence", flow_off)
        flow_on, _ = gm.run_optical_flow_and_points(img, include_physics=True)
        self.assertIsNotNone(flow_on)
        self.assertIn("divergence", flow_on)
        self.assertIn("curl", flow_on)

        # 4. Vocal Pitch F0 (200 Hz pure sine wave -> 185..215 Hz) + 3-band energy
        sr = 16000
        pcm_200 = [0.45 * math.sin(2.0 * math.pi * 200.0 * i / sr) for i in range(2048)]
        pitch_hz, centroid_hz, bands = VlmAudioRunner.analyze_pcm_spectrum(pcm_200, sample_rate=sr)
        self.assertIsNotNone(pitch_hz)
        self.assertGreaterEqual(pitch_hz, 185.0)
        self.assertLessEqual(pitch_hz, 215.0)
        self.assertIsNotNone(centroid_hz)
        self.assertIsNotNone(bands)
        self.assertIn("voice", bands)

        # 5. Depth Normals demand gating + Scene3D ASCII .PLY export when depth ONNX exists
        if importlib.util.find_spec("onnxruntime") is not None and (
            (models_dir / "depth-anything-v3-small.onnx").is_file()
            or (models_dir / "depth-anything-v2-small.onnx").is_file()
        ):
            dr = DepthRunner(models_dir)
            d_off = dr.run_depth(img, "backend:depth-anything-v2-onnx", include_normals=False)
            self.assertIsNotNone(d_off)
            self.assertIsNone(dr._last_normals)
            d_on = dr.run_depth(img, "backend:depth-anything-v2-onnx", include_normals=True)
            self.assertIsNotNone(d_on)
            self.assertIsNotNone(dr._last_normals)
            self.assertEqual(dr._last_normals["width"], 96)

            s3d = Scene3DRunner(models_dir, dr)
            ply_res = s3d.export_ply_ascii(img, grid_w=16, grid_h=9)
            self.assertTrue(ply_res["ok"])
            self.assertTrue(ply_res["ply"].startswith("ply\nformat ascii 1.0\n"))
            self.assertEqual(ply_res["pointCount"], 144)

    def test_vmc_osc_lh_to_rh_handedness_stage_calibration_and_box_gating(self) -> None:
        import math
        from router.vmc_bridge import (
            VmcOscBridge,
            encode_osc_bundle,
            encode_osc_message,
            lh_pos_to_rh,
            lh_quat_to_rh,
            parse_osc_packet,
            rh_quat_to_lh,
        )

        # 1. Exact LH -> RH involution check across X/Y/Z axes
        s45 = math.sin(math.pi / 4.0)
        c45 = math.cos(math.pi / 4.0)
        q_pitch_rh = lh_quat_to_rh(s45, 0.0, 0.0, c45)
        self.assertAlmostEqual(q_pitch_rh[0], -s45, places=4)
        self.assertAlmostEqual(q_pitch_rh[3], c45, places=4)
        q_yaw_rh = lh_quat_to_rh(0.0, s45, 0.0, c45)
        self.assertAlmostEqual(q_yaw_rh[1], -s45, places=4)
        q_roll_rh = lh_quat_to_rh(0.0, 0.0, s45, c45)
        self.assertAlmostEqual(q_roll_rh[2], s45, places=4)
        back = rh_quat_to_lh(q_pitch_rh)
        self.assertAlmostEqual(back[0], s45, places=4)
        p_rh = lh_pos_to_rh(0.4, 1.1, 2.5)
        self.assertEqual(p_rh, {"x": 0.4, "y": 1.1, "z": -2.5})

        # 2. OSC bundle encode/decode + live VmcOscBridge ingest -> SpatialFrame
        received: list[dict] = []
        bridge = VmcOscBridge(listen_port=0, on_frame_cb=received.append)
        pkt = encode_osc_bundle([
            encode_osc_message("/VMC/Ext/Root/Pos", "root", 0.1, 0.95, 2.0, s45, 0.0, 0.0, c45),
            encode_osc_message("/VMC/Ext/Bone/Pos", "LeftUpperArm", -0.2, 1.4, 2.0, 0.0, s45, 0.0, c45),
            encode_osc_message("/VMC/Ext/Blend/Val", "jawOpen", 0.65),
            encode_osc_message("/SpatialTracker/LiDAR/Floor", 0.0, 1.0, 0.0, 0.02),
            encode_osc_message("/VMC/Ext/Blend/Apply"),
        ])
        parsed = parse_osc_packet(pkt)
        self.assertEqual(len(parsed), 5)
        self.assertTrue(bridge.handle_packet_bytes(pkt))
        self.assertEqual(len(received), 1)
        pose = received[0]["pose"]
        self.assertEqual(pose["rigFormat"], "arkit-91")
        self.assertAlmostEqual(pose["rootMeters"]["z"], -2.0, places=3)
        self.assertAlmostEqual(pose["boneQuats"]["hips"][0], -s45, places=4)
        self.assertAlmostEqual(pose["boneQuats"]["leftUpperArm"][1], -s45, places=4)
        self.assertAlmostEqual(received[0]["face"]["blendshapes"]["jawOpen"], 0.65, places=3)

        # 3. Stage calibration endpoint + 3D stage-box bystander rejection
        cal_payload = {
            "calibratedAtMs": 123456,
            "source": "apriltag-4corner",
            "wallPlane": {
                "originM": {"x": 0, "y": 1.2, "z": 0},
                "normal": {"x": 0, "y": 0, "z": 1},
                "rightAxis": {"x": 1, "y": 0, "z": 0},
                "upAxis": {"x": 0, "y": 1, "z": 0},
                "widthM": 2.8,
                "heightM": 1.6,
            },
            "floorPlane": {"normal": {"x": 0, "y": 1, "z": 0}, "yOffsetM": 0.0},
            "stageBoxM": {"minX": -1.2, "maxX": 1.2, "minZ": 0.8, "maxZ": 3.5},
            "mirrorMode": True,
        }
        st_post, _, d_post = self._req("POST", "/api/stage/calibration", cal_payload)
        self.assertEqual(st_post, 200)
        self.assertTrue(json.loads(d_post)["ok"])
        st_get, _, d_get = self._req("GET", "/api/stage/calibration")
        self.assertEqual(st_get, 200)
        self.assertEqual(json.loads(d_get)["calibration"]["source"], "apriltag-4corner")

        sg = MultiSubjectSceneGraph()
        sg.set_stage_box({"minX": -1.2, "maxX": 1.2, "minZ": 0.8, "maxZ": 3.5})
        res_sg = sg.update(
            poses=[
                {"id": "bystander", "rootMeters": {"x": 2.8, "y": 0.9, "z": -5.0}, "bbox": {"x": 0.45, "y": 0.2, "w": 0.2, "h": 0.6, "score": 0.95}, "landmarks": []},
                {"id": "performer", "rootMeters": {"x": 0.1, "y": 0.9, "z": -2.0}, "bbox": {"x": 0.35, "y": 0.2, "w": 0.2, "h": 0.6, "score": 0.95}, "landmarks": []},
            ],
            faces=[],
            hands=[],
        )
        self.assertEqual(res_sg["primaryPose"]["id"], "performer")
        self.assertEqual(res_sg["primaryPose"]["stageZone"], "inside")

        # 4. Strict Zero-Trust: uninstalled SOTA HMR weights must report available == False
        _, _, r_data = self._req("GET", "/api/router")
        eng_by_id = {e["id"]: e for e in json.loads(r_data)["engines"]}
        self.assertIn("backend:pear-smplx", eng_by_id)
        self.assertIn("backend:nlf-s", eng_by_id)
        self.assertIn("backend:sat-hmr", eng_by_id)
        self.assertIn("backend:arkit-vmc-body", eng_by_id)
        self.assertFalse(eng_by_id["backend:pear-smplx"]["available"])
        self.assertFalse(eng_by_id["backend:sat-hmr"]["available"])

        # 5. Ephemeral WebSocket transport hooked into _broadcast() (no duplicate ingest loops!)
        srv2, _, router2, stop2 = create_server(
            host="127.0.0.1",
            port=0,
            ws_port=0,
            vmc_port=0,
            phone_state_path=Path(self.tmpdir.name) / "p2.json",
            profiles_path=Path(self.tmpdir.name) / "pr2.json",
            enable_srt=False,
            enable_ws=True,
            enable_vmc=True,
        )
        try:
            self.assertIn("vmc-osc-60hz", router2.capabilities())
            if router2._broadcast_listeners:
                self.assertIn("ws-stream", router2.capabilities())
        finally:
            stop2()
            srv2.server_close()

    def test_zero_detection_ane_live_and_null_runner_unavailable(self):
        from router.plugin_registry import BackendPluginRegistry, InferContext, ModelRunnerPlugin

        reg = BackendPluginRegistry()
        reg.register_runner(
            ModelRunnerPlugin(
                id="backend:apple-vision-document",
                category="wildlifeDocs",
                label="Apple Vision Document Scanner",
                short_label="Vision Docs",
                runtime="apple-vision-ane",
                runtime_tag="ANE",
                lane="medium-25hz",
                tier="ready",
                notes="test",
                backend_task="document",
                ane_task="document",
                signature="ANE doc",
                is_available=lambda: True,
                status_detail=lambda ok: "ok",
            )
        )
        reg.register_runner(
            ModelRunnerPlugin(
                id="backend:mock-null-runner",
                category="depth",
                label="Mock Failing Depth",
                short_label="Mock Depth",
                runtime="onnx",
                runtime_tag="ONNX",
                lane="medium-25hz",
                tier="ready",
                notes="test",
                backend_task="depth",
                signature="mock",
                is_available=lambda: True,
                status_detail=lambda ok: "ok",
                run=lambda _ctx, _patch: None,
            )
        )

        ctx = InferContext(
            raw_jpeg=b"\xff\xd8\xff\xd9",
            infer_jpeg=b"\xff\xd8\xff\xd9",
            mirror_x=True,
            edge_threshold=44,
            dark_room_boost=False,
            open_vocab_prompts=[],
            vlm_prompt="",
            routing_snap={
                "wildlifeDocs": {"enabled": True, "primaryEngineId": "backend:apple-vision-document"},
                "depth": {"enabled": True, "primaryEngineId": "backend:mock-null-runner"},
            },
            req_tasks={"document", "depth"},
        )
        patch: dict = {"activeEngines": {}, "timingsMs": {}, "routingStatus": {}}

        # ANE runs in 4.2ms and detects 0 documents (does not populate activeEngines["wildlifeDocs"])
        reg.dispatch_infer(
            ctx,
            patch,
            apple_vision_batch_fn=lambda _tasks, _c, _sub: 4.2,
            record_latency_fn=lambda _eid, _ms: None,
        )

        # Zero-detection ANE task MUST report state == "live" (never stuck warming!)
        self.assertEqual(patch["routingStatus"]["wildlifeDocs"]["state"], "live")
        self.assertEqual(patch["routingStatus"]["wildlifeDocs"]["detectionsCount"], 0)
        self.assertEqual(patch["activeEngines"]["wildlifeDocs"], "backend:apple-vision-document")

        # Runner returning None MUST report honest "unavailable" (never stuck warming!)
        self.assertEqual(patch["routingStatus"]["depth"]["state"], "unavailable")
        self.assertIsNone(patch["routingStatus"]["depth"]["actualModelId"])

    def test_solo_subjects_helper_isolation_and_vlm_warming_and_foreground_lock(self) -> None:
        from router.plugin_registry import BackendPluginRegistry, InferContext, ModelRunnerPlugin
        from router.runners.objects_hoi_runner import ObjectsHoiRunner
        from router.runners.vlm_audio_runner import VlmAudioRunner
        from router.scene_graph import MultiSubjectSceneGraph

        # 1. Foreground Main Person priority beats a small background bystander raising a hand
        sg = MultiSubjectSceneGraph()
        main_pose = {
            "rigFormat": "apple-vision-17",
            "bbox": {"x": 0.28, "y": 0.08, "w": 0.44, "h": 0.84},
            "landmarks": [{"x": 0.5, "y": 0.22, "z": 0.0}],
        }
        bg_pose = {
            "rigFormat": "apple-vision-17",
            "bbox": {"x": 0.8, "y": 0.28, "w": 0.12, "h": 0.34},
            "landmarks": [{"x": 0.86, "y": 0.34, "z": 0.0}],
        }
        bg_hand = {"palmCenter": {"x": 0.86, "y": 0.44}, "score": 0.95}
        g = sg.update(poses=[main_pose, bg_pose], faces=[], hands=[bg_hand])
        self.assertEqual(len(g["subjects"]), 2)
        self.assertEqual(g["primarySubjectId"], "S1")

        # 2. Solo `subjects` request with helperModalities returns live subjects AND strips helper leaks
        import base64
        st_s, _, d_s = self._req(
            "POST",
            "/api/infer",
            {
                "jpegBase64": base64.b64encode(b"\xff\xd8\xff\xd9").decode("ascii"),
                "tasks": ["subjects"],
                "engines": {"subjects": "backend:botsort"},
                "helperModalities": ["pose", "face", "segmentation"],
            },
        )
        self.assertEqual(st_s, 200)
        ps = json.loads(d_s.decode("utf-8"))
        self.assertEqual(ps["activeEngines"].get("subjects"), "backend:botsort")
        self.assertEqual(ps["routingStatus"]["subjects"]["state"], "live")
        self.assertNotIn("pose", ps["activeEngines"])
        self.assertNotIn("face", ps["activeEngines"])

        # 3. ObjectsHoiRunner supports per-engine prompt status for both yoloe-26 and yoloe-26m
        ohr = ObjectsHoiRunner(SERVICE_DIR / "models")
        self.assertTrue(ohr.get_prompt_status("backend:yoloe-26")["supportsCustomPrompts"])
        self.assertTrue(ohr.get_prompt_status("backend:yoloe-26m")["supportsCustomPrompts"])
        self.assertFalse(ohr.get_prompt_status("backend:yolo26")["supportsCustomPrompts"])

        # 4. Async VLM preserves explicit `state: "warming"` in BackendPluginRegistry
        reg = BackendPluginRegistry()

        def _warming_vlm(_ctx: InferContext, sub: dict) -> float | None:
            sub["routingStatus"]["semantics"] = {
                "requestedModelId": "backend:mlx-fastvlm",
                "actualModelId": None,
                "runtimeTag": "MLX",
                "state": "warming",
                "epoch": 0,
                "latencyMs": None,
                "framesFromModel": 0,
                "reason": "Warming mlx-fastvlm on Apple Silicon MLX…",
            }
            return None

        reg.register_runner(
            ModelRunnerPlugin(
                id="backend:mlx-fastvlm",
                category="semantics",
                label="FastVLM",
                short_label="FastVLM",
                runtime="mlx",
                runtime_tag="MLX",
                lane="slow-3hz",
                tier="downloadable",
                notes="test",
                backend_task="vlm",
                signature="mlx",
                is_available=lambda: True,
                status_detail=lambda _ok: "ok",
                run=_warming_vlm,
            )
        )
        ctx = InferContext(
            raw_jpeg=b"\xff\xd8\xff\xd9",
            infer_jpeg=b"\xff\xd8\xff\xd9",
            mirror_x=True,
            edge_threshold=44,
            dark_room_boost=False,
            open_vocab_prompts=[],
            vlm_prompt="",
            routing_snap={"semantics": {"enabled": True, "primaryEngineId": "backend:mlx-fastvlm"}},
            req_tasks={"vlm"},
        )
        vpatch: dict = {"activeEngines": {}, "timingsMs": {}, "routingStatus": {}}
        reg.dispatch_infer(ctx, vpatch, lambda _t, _c, _s: None, lambda _e, _m: None)
        self.assertEqual(vpatch["routingStatus"]["semantics"]["state"], "warming")

        # 5. VlmAudioRunner clears stale caption when switching engines
        import time as _t
        va = VlmAudioRunner(SERVICE_DIR / "models")
        va._latest_vlm = {"caption": "old smolvlm", "engineId": "backend:mlx-smolvlm2", "updatedAtMs": int(_t.time() * 1000)}
        va._vlm_busy = True
        va.schedule_async_vlm(b"\xff\xd8\xff\xd9", "backend:mlx-fastvlm", "describe")
        self.assertIsNone(va.latest_vlm().get("caption"))

    def test_hand_geometry_monocular_z_fusion_and_foreshortening_guard(self) -> None:
        from router.hand_geometry import enrich_hand_geometry

        def _make_hand(z_bias: float, z_foreshorten: float = 0.0) -> dict:
            lms = [{"x": 0.5, "y": 0.5, "z": 0.0} for _ in range(21)]
            lms[0] = {"x": 0.5, "y": 0.62, "z": 0.0}
            lms[5] = {"x": 0.46, "y": 0.50, "z": 0.0}
            lms[9] = {"x": 0.49, "y": 0.49, "z": 0.0}
            lms[17] = {"x": 0.54, "y": 0.51, "z": 0.0}
            lms[7] = {"x": 0.46, "y": 0.42, "z": 0.0}
            lms[8] = {"x": 0.46, "y": 0.39, "z": 0.0}
            lms[3] = {"x": 0.44, "y": 0.42, "z": 0.0}
            lms[4] = {"x": 0.455, "y": 0.395, "z": 0.0}
            world = [{"x": (p["x"] - 0.5) * 0.68, "y": (p["y"] - 0.5) * 0.68, "z": 0.0} for p in lms]
            world[8]["z"] = -z_foreshorten
            world[7]["z"] = -z_foreshorten * 0.72
            world[4]["x"] = world[8]["x"] + 0.016
            world[4]["y"] = world[8]["y"] + 0.006
            world[4]["z"] = world[8]["z"] + z_bias
            return {
                "id": "test-py-hand",
                "handedness": "Right",
                "score": 0.96,
                "landmarks": lms,
                "worldLandmarks": world,
                "pinchDistance": 0.01,
                "openness": 0.5,
                "palmCenter": {"x": 0.5, "y": 0.52},
                "indexTip": {"x": 0.46, "y": 0.39},
                "scaleNorm": 0.12,
                "engineId": "backend:mediapipe-hands",
            }

        # 1. Real touching pinch with +3.0cm phantom monocular Z bias fuses below 0.36
        pinched = _make_hand(z_bias=0.03)
        enrich_hand_geometry(pinched, aspect_ratio=16.0 / 9.0, mirrored=True)
        self.assertLess(pinched["pinchRatio"], 0.36)
        self.assertGreater(pinched["palmFacing"], 0.3)

        # 2. Foreshortened straight-at-camera pointing (~8.5cm real Z gap) must NOT false-pinch
        pointing = _make_hand(z_bias=0.085, z_foreshorten=0.085)
        enrich_hand_geometry(pointing, aspect_ratio=16.0 / 9.0, mirrored=True)
        self.assertGreater(pointing["pinchRatio"], 0.42)

    def test_hands_category_core_contracts_and_no_dead_stubs(self) -> None:
        from router.hand_geometry import build_spatial_hand, extract_hand_rois
        from router.runners.face_gaze_hands_runner import FaceGazeHandsRunner

        # 1. Every backend `hands` plugin MUST have an executable runner (or ANE task) — zero dead stubs!
        hands_plugins = self.router.registry.plugins_for_category("hands")
        self.assertGreaterEqual(len(hands_plugins), 4)
        for plugin in hands_plugins:
            self.assertTrue(
                plugin.ane_task is not None or plugin.run is not None,
                f"Hands plugin {plugin.id} has neither ane_task nor run callable!",
            )

        # 2. Canonical build_spatial_hand emits 5-point palm centroid + fused pinchRatio + ROI extraction
        lms = [{"x": 0.5, "y": 0.5, "z": 0.0, "visibility": 1.0} for _ in range(21)]
        lms[0] = {"x": 0.5, "y": 0.62, "z": 0.0, "visibility": 1.0}
        lms[5] = {"x": 0.44, "y": 0.50, "z": 0.0, "visibility": 1.0}
        lms[9] = {"x": 0.49, "y": 0.49, "z": 0.0, "visibility": 1.0}
        lms[13] = {"x": 0.53, "y": 0.50, "z": 0.0, "visibility": 1.0}
        lms[17] = {"x": 0.57, "y": 0.52, "z": 0.0, "visibility": 1.0}
        lms[4] = {"x": 0.45, "y": 0.40, "z": 0.0, "visibility": 1.0}
        lms[8] = {"x": 0.455, "y": 0.402, "z": 0.0, "visibility": 1.0}
        built = build_spatial_hand(
            hand_id="canonical-0",
            handedness="Right",
            score=0.95,
            landmarks=lms,
            engine_id="backend:wilor-mini",
        )
        expected_palm_x = round((0.5 + 0.44 + 0.49 + 0.53 + 0.57) / 5.0, 4)
        self.assertAlmostEqual(built["palmCenter"]["x"], expected_palm_x, places=3)
        self.assertIn("pinchRatio", built)
        self.assertIn("pinchDistances", built)
        rois = extract_hand_rois([built], max_hands=2)
        self.assertEqual(len(rois), 1)
        self.assertEqual(rois[0]["handedness"], "Right")

        # 3. Missing hand_landmarker.task does NOT permanently latch _mp_hands_failed = True
        with tempfile.TemporaryDirectory() as empty_dir:
            runner = FaceGazeHandsRunner(Path(empty_dir))
            self.assertIsNone(runner._ensure_mediapipe_hands(max_hands=2, min_conf=0.5))
            self.assertFalse(runner._mp_hands_failed)

    def test_blackmagic_srt_xml_qr_doctor_and_active_lease(self) -> None:
        from blackmagic import (
            PLATFORM_NAME,
            STREAM_QUALITY,
            TrackerPhone,
            TrackerPhoneError,
            build_tracker_platform_xml,
            find_srt_ffmpeg,
        )

        # 1. Clean Blackmagic Camera 3.5+ XML (clean srt:// URLs, Standard quality, USB hosts, keyframe-interval)
        xml = build_tracker_platform_xml({"wifi": "srt://192.168.82.115:9720", "usb": None}, srt_port=9720)
        self.assertIn(f"<name>{PLATFORM_NAME}</name>", xml)
        self.assertIn(f"<name>{STREAM_QUALITY}</name>", xml)
        self.assertIn("<url>srt://192.168.82.115:9720</url>", xml)
        self.assertIn("<url>srt://172.20.10.2:9720</url>", xml)
        self.assertIn("<keyframe-interval>1</keyframe-interval>", xml)
        self.assertNotIn("?mode=caller", xml)

        # 2. Low-delay FFmpeg flags include probesize/analyzeduration/flush_packets/passthrough
        cmd = self.ingest._ffmpeg_cmd("/usr/local/bin/ffmpeg")
        for flag in ("-nostdin", "-probesize", "-analyzeduration", "-fps_mode", "-flush_packets", "nobuffer+discardcorrupt"):
            self.assertIn(flag, cmd)

        # 3. Pure-Python QR SVG generator produces valid compact vector markup
        import qr as qr_svg

        svg = qr_svg.svg("http://192.168.82.115:8772/00-Tracker-82-115.xml")
        self.assertTrue(svg.startswith("<svg"))
        self.assertIn("</svg>", svg)

        # 4. Unsafe quality guardrail refuses crash-prone qualities
        phone = TrackerPhone("https://192.168.82.114:4444", "iPhone", via="wifi")
        with self.assertRaises(TrackerPhoneError):
            phone._refuse_unsafe_quality("Microscope")
        phone._refuse_unsafe_quality("Standard")

        # 4. Platform server matcher matches exact IP:port and rejects wrong port (:9710)
        servers = {
            "Other Mac": "srt://192.168.82.115:9710",
            "Tracker Mac (Wi-Fi)": "srt://192.168.82.115:9720",
        }
        self.assertEqual(
            TrackerPhone._match_server(servers, "srt://192.168.82.115:9720"),
            "Tracker Mac (Wi-Fi)",
        )
        self.assertIsNone(TrackerPhone._match_server({"Other": "srt://192.168.82.115:9710"}, "srt://192.168.82.115:9720"))

        # 5. On-demand active lease: passive by default, activates via /api/blackmagic/mode, releases cleanly
        self.assertFalse(self.ingest.is_control_active())
        st_on, hdrs_on, d_on = self._req("POST", "/api/blackmagic/mode", {"active": True})
        self.assertEqual(st_on, 200)
        self.assertEqual(hdrs_on.get("Access-Control-Allow-Private-Network"), "true")
        self.assertTrue(json.loads(d_on.decode("utf-8"))["active"])
        self.assertTrue(self.ingest.is_control_active())

        st_off, _, d_off = self._req("POST", "/api/blackmagic/mode", {"active": False})
        self.assertEqual(st_off, 200)
        self.assertFalse(json.loads(d_off.decode("utf-8"))["active"])
        self.assertFalse(self.ingest.is_control_active())

        # 6. Structured /api/doctor returns rich diagnostics + quiet=1 does NOT activate control lease
        st_doc, hdrs_doc, d_doc = self._req("GET", "/api/doctor?quiet=1")
        self.assertEqual(st_doc, 200)
        self.assertEqual(hdrs_doc.get("Access-Control-Allow-Private-Network"), "true")
        doc = json.loads(d_doc.decode("utf-8"))
        self.assertIn("headline", doc)
        self.assertIn("items", doc)
        self.assertEqual(len(doc["items"]), 3)
        self.assertFalse(self.ingest.is_control_active())

        # 7. /api/settings.xml & /api/settings-qr.svg endpoints work with CORS + PNA headers
        st_xml, hdrs_xml, raw_xml = self._req("GET", "/api/settings.xml")
        self.assertEqual(st_xml, 200)
        self.assertEqual(hdrs_xml.get("Access-Control-Allow-Private-Network"), "true")
        self.assertIn(b"<streaming>", raw_xml)

        if doc.get("settingsUrl"):
            st_qr, hdrs_qr, raw_qr = self._req("GET", "/api/settings-qr.svg")
            self.assertEqual(st_qr, 200)
            self.assertEqual(hdrs_qr.get("Access-Control-Allow-Private-Network"), "true")
            self.assertIn(b"<svg", raw_qr)

        # 8. OPTIONS preflight works on Blackmagic routes including /api/phone
        for route in ("/api/blackmagic/mode", "/api/settings-qr.svg", "/api/doctor", "/api/discover", "/api/restart", "/api/phone"):
            st_o, hdrs_o, _ = self._req("OPTIONS", route)
            self.assertEqual(st_o, 204, route)
            self.assertEqual(hdrs_o.get("Access-Control-Allow-Private-Network"), "true", route)

        # 9. /api/phone validation & mocked live lens / lock-tracking / auto controls
        import blackmagic as bm_mod

        st_bad, _, d_bad = self._req("POST", "/api/phone", {})
        self.assertEqual(st_bad, 400)
        self.assertFalse(json.loads(d_bad.decode("utf-8"))["ok"])

        orig_find = bm_mod.find_tracker_phone
        bm_mod.find_tracker_phone = lambda **_kw: None  # type: ignore[assignment]
        try:
            st_off_act, _, d_off_act = self._req("POST", "/api/phone", {"action": "lens", "value": 24})
            self.assertEqual(st_off_act, 503)
            self.assertFalse(json.loads(d_off_act.decode("utf-8"))["ok"])
        finally:
            bm_mod.find_tracker_phone = orig_find

        recorded_calls: list[tuple[str, object]] = []

        class MockLivePhone:
            def set_lens(self, mm: float) -> None:
                recorded_calls.append(("lens", mm))

            def set_autofocus(self, on: bool) -> None:
                recorded_calls.append(("autofocus", on))

            def set_auto_exposure(self, on: bool) -> None:
                recorded_calls.append(("autoExposure", on))

            def set_stabilization(self, on: bool) -> None:
                recorded_calls.append(("stabilization", on))

            def set_shutter(self, denom: int) -> None:
                recorded_calls.append(("shutter", denom))

            def set_iso(self, iso: int) -> None:
                recorded_calls.append(("iso", iso))

            def set_white_balance(self, kelvin: int) -> None:
                recorded_calls.append(("whiteBalance", kelvin))

            def status(self, full: bool = False) -> dict:
                return {
                    "reachable": True,
                    "model": "iPhone 17 Pro",
                    "via": "wifi",
                    "focalLength": 24.0,
                    "autoExposure": "Off",
                    "shutter": 120,
                    "iso": 1600,
                }

        orig_phone = self.ingest.phone
        self.ingest.phone = MockLivePhone()  # type: ignore[assignment]
        try:
            st_lens, _, d_lens = self._req("POST", "/api/phone", {"action": "lens", "value": 24})
            self.assertEqual(st_lens, 200)
            self.assertTrue(json.loads(d_lens.decode("utf-8"))["ok"])
            self.assertEqual(recorded_calls[-1], ("lens", 24))

            st_lock, _, d_lock = self._req("POST", "/api/phone", {"action": "lock-tracking"})
            self.assertEqual(st_lock, 200)
            self.assertTrue(json.loads(d_lock.decode("utf-8"))["ok"])
            self.assertIn(("shutter", 120), recorded_calls)
            self.assertIn(("iso", 1600), recorded_calls)
            self.assertIn(("stabilization", False), recorded_calls)

            st_auto, _, d_auto = self._req("POST", "/api/phone", {"action": "auto"})
            self.assertEqual(st_auto, 200)
            self.assertTrue(json.loads(d_auto.decode("utf-8"))["ok"])
            self.assertIn(("autoExposure", True), recorded_calls)
            self.assertIn(("autofocus", True), recorded_calls)

            st_unk, _, _ = self._req("POST", "/api/phone", {"action": "nonexistent-action"})
            self.assertEqual(st_unk, 400)
        finally:
            self.ingest.phone = orig_phone

        # 10. Smoke check find_srt_ffmpeg returns None or an executable path string without crashing
        ff = find_srt_ffmpeg()
        self.assertTrue(ff is None or isinstance(ff, str))

    def test_cors_preflight_cache_and_http_error_boundaries(self) -> None:
        # 1. OPTIONS /api/infer-bin caches CORS preflights via Access-Control-Max-Age
        st_opt, hdrs_opt, _ = self._req("OPTIONS", "/api/infer-bin")
        self.assertEqual(st_opt, 204)
        self.assertEqual(hdrs_opt.get("Access-Control-Max-Age"), "600")
        self.assertEqual(hdrs_opt.get("Access-Control-Allow-Private-Network"), "true")
        self.assertIn("X-Spatial-Params", hdrs_opt.get("Access-Control-Allow-Headers", ""))

        # 2. Invalid Content-Length on /api/infer-bin returns a clean CORS-tagged 400 JSON error
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(
                "POST",
                "/api/infer-bin",
                body=b"",
                headers={
                    "Origin": "http://localhost:3000",
                    "Content-Type": "image/jpeg",
                    "Content-Length": "0",
                },
            )
            resp = conn.getresponse()
            raw = resp.read()
            self.assertEqual(resp.status, 400)
            self.assertEqual(resp.getheader("Access-Control-Allow-Origin"), "http://localhost:3000")
            parsed = json.loads(raw.decode("utf-8"))
            self.assertFalse(parsed["ok"])
            self.assertIn("length", parsed["error"].lower())
        finally:
            conn.close()

        # 3. Unexpected exception inside router.infer_jpeg returns CORS-tagged 500 JSON (never drops socket!)
        orig_infer = self.router.infer_jpeg

        def _boom(*_args, **_kwargs):
            raise RuntimeError("simulated worker fault")

        self.router.infer_jpeg = _boom  # type: ignore[method-assign]
        try:
            conn2 = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
            try:
                conn2.request(
                    "POST",
                    "/api/infer-bin",
                    body=b"\xff\xd8\xff\xd9",
                    headers={
                        "Origin": "http://localhost:3000",
                        "Content-Type": "image/jpeg",
                        "X-SpatialTracker": "control",
                        "X-Spatial-Params": json.dumps({"tasks": ["body3d"]}),
                    },
                )
                resp2 = conn2.getresponse()
                raw2 = resp2.read()
                self.assertEqual(resp2.status, 500)
                self.assertEqual(resp2.getheader("Access-Control-Allow-Origin"), "http://localhost:3000")
                self.assertEqual(resp2.getheader("Access-Control-Allow-Private-Network"), "true")
                parsed2 = json.loads(raw2.decode("utf-8"))
                self.assertFalse(parsed2["ok"])
                self.assertIn("simulated worker fault", parsed2["error"])
            finally:
                conn2.close()
        finally:
            self.router.infer_jpeg = orig_infer  # type: ignore[method-assign]

        # 4. /api/health normalizes empty lastError to None and /api/video.mjpeg renews active lease with Connection: close
        st_h, _, raw_h = self._req("GET", "/api/health")
        self.assertEqual(st_h, 200)
        health_json = json.loads(raw_h.decode("utf-8"))
        self.assertIsNone(health_json["lastError"])

        self._req("POST", "/api/blackmagic/mode", {"active": False})
        self.assertFalse(self.ingest.is_control_active())
        conn3 = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn3.request("GET", "/api/video.mjpeg?t=1&role=view", headers={"Origin": "http://localhost:3000"})
            resp3 = conn3.getresponse()
            self.assertEqual(resp3.status, 200)
            self.assertEqual(resp3.getheader("Connection"), "close")
            self.assertEqual(resp3.getheader("Access-Control-Allow-Private-Network"), "true")
            self.assertTrue(self.ingest.is_control_active())
        finally:
            conn3.close()
            self._req("POST", "/api/blackmagic/mode", {"active": False})

    def test_projects_registry_crud_and_override_preservation(self) -> None:
        def _j(raw: bytes) -> dict:
            return json.loads(raw.decode("utf-8"))

        # Register Project A (telemetry-only) and Project B (interactive gestures)
        status, _, raw = self._req(
            "POST",
            "/api/projects/register",
            body={
                "id": "demo-alpha",
                "name": "Demo Alpha",
                "description": "3D hand telemetry demo",
                "url": "http://localhost:5174",
                "categories": ["hands"],
                "recommendedModels": {"hands": "browser:mediapipe-hands"},
                "actions": [],
            },
            origin="http://localhost:5174",
        )
        body = _j(raw)
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(body["project"]["id"], "demo-alpha")
        self.assertEqual(body["project"]["modelOverrides"]["hands"], "browser:mediapipe-hands")

        status2, _, raw2 = self._req(
            "POST",
            "/api/projects/register",
            body={
                "id": "demo-beta",
                "name": "Demo Beta",
                "description": "Interactive viewport demo",
                "url": "http://localhost:3000",
                "categories": ["hands"],
                "actions": ["aim", "pan", "zoom"],
                "defaultActionBindings": {
                    "pan": {"enabled": True, "primitiveId": "pinch-drag"},
                },
            },
            origin="http://localhost:3000",
        )
        body2 = _j(raw2)
        self.assertEqual(status2, 200)
        self.assertEqual(len(body2["projects"]), 2)

        # User pins a model on demo-alpha & flips a gesture on demo-beta
        status_u1, _, raw_u1 = self._req(
            "POST",
            "/api/projects/demo-alpha",
            body={"modelOverrides": {"hands": "backend:wilor-mini"}},
        )
        u1 = _j(raw_u1)
        self.assertEqual(status_u1, 200)
        self.assertEqual(u1["project"]["modelOverrides"]["hands"], "backend:wilor-mini")

        status_u2, _, raw_u2 = self._req(
            "POST",
            "/api/projects/demo-beta",
            body={"actionBindings": {"pan": {"enabled": True, "primitiveId": "fist-drag"}}},
        )
        u2 = _j(raw_u2)
        self.assertEqual(status_u2, 200)
        self.assertEqual(u2["project"]["actionBindings"]["pan"]["primitiveId"], "fist-drag")

        # Re-registering demo-alpha preserves the user's pinned override while refreshing metadata
        status_rr, _, raw_rr = self._req(
            "POST",
            "/api/projects/register",
            body={
                "id": "demo-alpha",
                "name": "Demo Alpha v2",
                "description": "Updated description",
                "url": "http://localhost:5174/live",
                "categories": ["hands"],
                "recommendedModels": {"hands": "browser:mediapipe-hands"},
                "actions": [],
            },
        )
        rr = _j(raw_rr)
        self.assertEqual(status_rr, 200)
        self.assertEqual(rr["project"]["name"], "Demo Alpha v2")
        self.assertEqual(rr["project"]["modelOverrides"]["hands"], "backend:wilor-mini")

        # Reset restores manifest defaults cleanly
        status_rst, _, raw_rst = self._req("POST", "/api/projects/demo-alpha", body={"reset": True})
        rst = _j(raw_rst)
        self.assertEqual(status_rst, 200)
        self.assertEqual(rst["project"]["modelOverrides"]["hands"], "browser:mediapipe-hands")

        # Heartbeat updates lastSeenAtMs
        status_hb, _, raw_hb = self._req("POST", "/api/projects/demo-alpha/heartbeat", body={"url": "http://localhost:5174"})
        hb = _j(raw_hb)
        self.assertEqual(status_hb, 200)
        self.assertTrue(hb["ok"])

        # CORS preflight advertises DELETE and DELETE removes retired project cleanly
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("OPTIONS", "/api/projects/demo-alpha", headers={"Origin": "http://localhost:5174"})
            opt_resp = conn.getresponse()
            opt_resp.read()
            self.assertEqual(opt_resp.status, 204)
            self.assertIn("DELETE", opt_resp.getheader("Access-Control-Allow-Methods") or "")
        finally:
            conn.close()

        status_del, _, raw_del = self._req("DELETE", "/api/projects/demo-alpha")
        deleted = _j(raw_del)
        self.assertEqual(status_del, 200)
        self.assertEqual(deleted["deletedId"], "demo-alpha")
        self.assertEqual(len(deleted["projects"]), 1)
        self.assertEqual(deleted["projects"][0]["id"], "demo-beta")

    def test_control_plane_sse_events_deliver_project_and_default_updates(self) -> None:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET", "/api/events", headers={"Origin": "http://localhost:5174"})
            resp = conn.getresponse()
            self.assertEqual(resp.status, 200)
            self.assertIn("text/event-stream", resp.getheader("Content-Type") or "")
            self.assertEqual(resp.getheader("Access-Control-Allow-Origin"), "http://localhost:5174")
            self.assertEqual(resp.getheader("Access-Control-Allow-Private-Network"), "true")

            first_line = resp.fp.readline().decode("utf-8")
            self.assertEqual(first_line, ": connected\n")
            resp.fp.readline()  # blank line

            # Trigger both defaults_updated and projects_updated from another client
            self._req("POST", "/api/defaults", body={"schemaVersion": 4, "categoryDefaults": {"hands": "browser:mediapipe-hands"}})
            self._req(
                "POST",
                "/api/projects/register",
                body={"id": "sse-proj", "name": "SSE Project", "categories": ["hands"], "actions": []},
            )

            events = []
            for _ in range(2):
                data_line = resp.fp.readline().decode("utf-8")
                while data_line and not data_line.startswith("data: "):
                    data_line = resp.fp.readline().decode("utf-8")
                events.append(json.loads(data_line[len("data: "):]))
            types = [e["type"] for e in events]
            self.assertEqual(types, ["defaults_updated", "projects_updated"])
            self.assertEqual(events[1]["projectId"], "sse-proj")
        finally:
            conn.close()

    def test_static_studio_serving_and_traversal_guard(self) -> None:
        studio_dir = Path(self.tmpdir.name) / "studio-dist"
        (studio_dir / "assets").mkdir(parents=True, exist_ok=True)
        (studio_dir / "index.html").write_text("<html><body>Studio OK</body></html>", encoding="utf-8")
        (studio_dir / "assets" / "app.js").write_text("console.log('studio');", encoding="utf-8")

        srv, _ing, _rtr, shut = create_server(
            host="127.0.0.1",
            port=0,
            srt_port=9720,
            settings_port=8772,
            ws_port=0,
            vmc_port=0,
            phone_state_path=Path(self.tmpdir.name) / "p2.json",
            profiles_path=Path(self.tmpdir.name) / "prof2.json",
            studio_dist_dir=studio_dir,
            enable_srt=False,
            enable_ws=False,
            enable_vmc=False,
        )
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        p = srv.server_address[1]
        try:
            conn = http.client.HTTPConnection("127.0.0.1", p, timeout=5)
            try:
                conn.request("GET", "/studio?tab=powering")
                r_redir = conn.getresponse()
                r_redir.read()
                self.assertEqual(r_redir.status, 301)
                self.assertEqual(r_redir.getheader("Location"), "/studio/?tab=powering")

                conn.request("GET", "/studio/?tab=powering")
                r_idx = conn.getresponse()
                html = r_idx.read().decode("utf-8")
                self.assertEqual(r_idx.status, 200)
                self.assertIn("Studio OK", html)

                conn.request("GET", "/studio/assets/app.js")
                r_js = conn.getresponse()
                js = r_js.read().decode("utf-8")
                self.assertEqual(r_js.status, 200)
                self.assertIn("javascript", r_js.getheader("Content-Type") or "")
                self.assertIn("console.log", js)

                conn.request("GET", "/studio/../prof2.json")
                r_trav = conn.getresponse()
                r_trav.read()
                self.assertEqual(r_trav.status, 403)
            finally:
                conn.close()
        finally:
            shut()
            srv.server_close()

    def test_ws_control_plane_origin_guard_snapshot_and_push_events(self) -> None:
        import os

        try:
            import asyncio
            import websockets
            from websockets.exceptions import InvalidStatus
        except Exception:
            self.skipTest("websockets not installed in this Python runtime")

        srv, ingest, router, shut = create_server(
            host="127.0.0.1",
            port=0,
            ws_port=0,
            phone_state_path=Path(self.tmpdir.name) / "ws-phone.json",
            profiles_path=Path(self.tmpdir.name) / "ws-prof.json",
            projects_path=Path(self.tmpdir.name) / "ws-proj.json",
            enable_srt=False,
            enable_ws=True,
            enable_vmc=False,
        )
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        http_port = srv.server_address[1]
        try:
            conn = http.client.HTTPConnection("127.0.0.1", http_port, timeout=5)
            try:
                conn.request("GET", "/api/health")
                resp = conn.getresponse()
                health = json.loads(resp.read().decode("utf-8"))
            finally:
                conn.close()

            self.assertTrue(health["ok"])
            self.assertEqual(health["pid"], os.getpid())
            self.assertEqual(health["controlWsChannel"], "control")
            ws_port = health["wsPort"]
            self.assertIsInstance(ws_port, int)
            self.assertGreater(ws_port, 0)

            async def _exercise() -> tuple[int, dict, list[dict]]:
                # 1. Untrusted browser Origin must be rejected with HTTP 403
                rejected_status = 0
                try:
                    async with websockets.connect(
                        f"ws://127.0.0.1:{ws_port}/?channel=control",
                        origin="https://evil.example",
                    ):
                        pass
                except InvalidStatus as exc:
                    rejected_status = int(exc.response.status_code)

                # 2. Allowed localhost Origin receives immediate hub.snapshot + live push events
                pushed: list[dict] = []
                async with websockets.connect(
                    f"ws://127.0.0.1:{ws_port}/?channel=control",
                    origin="http://localhost:3000",
                ) as sock:
                    first_raw = await asyncio.wait_for(sock.recv(), timeout=3.0)
                    snap = json.loads(first_raw)

                    # Trigger live defaults_updated + hub.blackmagic pushes
                    router.save_defaults({"schemaVersion": 2, "categoryDefaults": {"hands": "browser:mediapipe-hands"}})
                    ingest.set_active(True)
                    ingest.set_active(False)

                    deadline = asyncio.get_running_loop().time() + 3.0
                    while asyncio.get_running_loop().time() < deadline and len(pushed) < 2:
                        try:
                            raw_ev = await asyncio.wait_for(sock.recv(), timeout=0.6)
                            ev = json.loads(raw_ev)
                            if ev.get("type") in ("defaults_updated", "hub.blackmagic"):
                                pushed.append(ev)
                        except asyncio.TimeoutError:
                            break
                return rejected_status, snap, pushed

            rejected_status, snap, pushed = asyncio.run(_exercise())
            self.assertEqual(rejected_status, 403)
            self.assertEqual(snap.get("type"), "hub.snapshot")
            self.assertTrue(snap.get("health", {}).get("ok"))
            self.assertIn("doctor", snap)
            self.assertIsInstance(snap.get("engines"), list)
            self.assertIsInstance(snap.get("projects"), list)
            pushed_types = {ev.get("type") for ev in pushed}
            self.assertIn("defaults_updated", pushed_types)
            self.assertIn("hub.blackmagic", pushed_types)
        finally:
            shut()
            srv.server_close()

    def test_ws_control_snapshot_always_precedes_concurrent_updates(self) -> None:
        import asyncio
        import importlib.util
        import threading

        if importlib.util.find_spec("websockets") is None:
            self.skipTest("websockets package not installed")
        import websockets
        from router.ws_transport import WsTransport

        snap_entered = threading.Event()
        allow_snap_finish = threading.Event()

        def _slow_snapshot() -> dict:
            snap_entered.set()
            allow_snap_finish.wait(timeout=5.0)
            return {"type": "hub.snapshot", "bootId": "order-test", "projects": []}

        ws_srv = WsTransport(
            host="127.0.0.1",
            port=0,
            on_control_connect_cb=_slow_snapshot,
        )
        self.assertTrue(ws_srv.start())
        try:
            async def _exercise() -> list[str]:
                async with websockets.connect(
                    f"ws://127.0.0.1:{ws_srv.bound_port}/?channel=control",
                    open_timeout=5.0,
                ) as ws:
                    # Wait until server is mid-way through snapshot construction
                    await asyncio.to_thread(snap_entered.wait, 5.0)
                    # Broadcast a live control update BEFORE snapshot completes
                    ws_srv.broadcast_control_serialized(
                        json.dumps({"type": "projects_updated", "projectId": "race-app"})
                    )
                    # Give event loop a tick to enqueue the update into ctrl_q
                    await asyncio.sleep(0.05)
                    # Now release snapshot construction
                    allow_snap_finish.set()

                    first = json.loads(await asyncio.wait_for(ws.recv(), timeout=5.0))
                    second = json.loads(await asyncio.wait_for(ws.recv(), timeout=5.0))
                    return [str(first.get("type")), str(second.get("type"))]

            order = asyncio.run(_exercise())
            self.assertEqual(order, ["hub.snapshot", "projects_updated"])
        finally:
            allow_snap_finish.set()
            ws_srv.stop()

    def test_clean_replace_teardown_across_http_ws_and_xml_ports(self) -> None:
        import socket
        import subprocess
        import sys
        import time

        def _free_port() -> int:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.bind(("127.0.0.1", 0))
                return int(s.getsockname()[1])

        http_p = _free_port()
        ws_p = _free_port()
        xml_p = _free_port()
        srt_p = _free_port()
        pid_file = Path(self.tmpdir.name) / "replace-test.pid"
        phone_file = Path(self.tmpdir.name) / "replace-phone.json"
        server_py = Path(__file__).resolve().parents[1] / "server.py"

        def _spawn(*extra: str) -> subprocess.Popen:
            return subprocess.Popen(
                [
                    sys.executable,
                    str(server_py),
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(http_p),
                    "--ws-port",
                    str(ws_p),
                    "--settings-port",
                    str(xml_p),
                    "--srt-port",
                    str(srt_p),
                    "--no-vmc",
                    "--no-usb",
                    "--pid-file",
                    str(pid_file),
                    "--phone-state-file",
                    str(phone_file),
                    *extra,
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )

        def _wait_health(expected_not_boot: str | None = None, timeout: float = 8.0) -> dict:
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                try:
                    c = http.client.HTTPConnection("127.0.0.1", http_p, timeout=0.5)
                    c.request("GET", "/api/health")
                    r = c.getresponse()
                    raw = r.read()
                    c.close()
                    if r.status == 200:
                        data = json.loads(raw.decode("utf-8"))
                        if data.get("ok") and (expected_not_boot is None or data.get("bootId") != expected_not_boot):
                            return data
                except Exception:
                    pass
                time.sleep(0.1)
            self.fail("Timed out waiting for ephemeral server.py /api/health")

        p1 = _spawn()
        p2: subprocess.Popen | None = None
        try:
            h1 = _wait_health()
            boot1 = h1["bootId"]
            pid1 = h1["pid"]

            # Immediately replace on the exact same HTTP + WS + XML ports -> zero Errno 48!
            p2 = _spawn("--replace")
            h2 = _wait_health(expected_not_boot=boot1)
            self.assertNotEqual(h2["bootId"], boot1)
            self.assertNotEqual(h2["pid"], pid1)
            self.assertTrue(h2["settingsServerReady"])
            self.assertEqual(h2["settingsPort"], xml_p)
            p1.wait(timeout=5.0)
            self.assertIsNotNone(p1.returncode)
        finally:
            for proc in (p2, p1):
                if proc is not None and proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=4.0)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=2.0)
                if proc is not None and proc.stderr is not None:
                    proc.stderr.close()

    def test_manifest_single_source_of_truth_parity(self) -> None:
        from router.manifest_loader import VALID_WORKER_POOLS, validate_registry_parity
        from scripts.fetch_models import CATALOG

        errors = validate_registry_parity(self.router.registry, CATALOG)
        self.assertEqual(errors, [], f"Manifest parity errors: {errors}")

        # Verify /api/router exposes workerPool + manifest-hydrated dimensionSupport
        st, _hdrs, raw = self._req("GET", "/api/router")
        self.assertEqual(st, 200)
        data = json.loads(raw.decode("utf-8"))
        engines = data.get("engines") or []
        self.assertGreaterEqual(len(engines), 60)
        by_id = {e["id"]: e for e in engines}
        for e in engines:
            self.assertIn(e.get("workerPool"), VALID_WORKER_POOLS, f"Invalid workerPool for {e['id']}")
        self.assertEqual(by_id["backend:apple-vision-hands"]["workerPool"], "ane")
        self.assertEqual(by_id["backend:opencv-clahe-gamma"]["workerPool"], "inproc-fast")
        self.assertEqual(by_id["backend:depth-anything-v2-onnx"]["workerPool"], "worker-onnx")
        self.assertEqual(by_id["backend:mlx-smolvlm2"]["workerPool"], "worker-heavy")
        self.assertEqual(
            by_id["backend:apple-vision-hands"].get("dimensionSupport", {}).get("hands:cursor"),
            "native",
        )

        # Verify unhydrated drift detection: mutating OR deleting a capability MUST fail manifest --check!
        import contextlib
        import io
        from scripts import export_manifest

        orig_caps = dict(export_manifest.CANONICAL_BACKEND_DIMENSION_SUPPORT["backend:apple-vision-hands"])
        try:
            # 1. Mutation must fail --check (exit 1)
            export_manifest.CANONICAL_BACKEND_DIMENSION_SUPPORT["backend:apple-vision-hands"]["hands:cursor"] = "unsupported"
            mutated_payload = export_manifest.build_manifest_payload()
            mutated_by_id = {m["id"]: m for m in mutated_payload["backendModels"]}
            self.assertEqual(
                mutated_by_id["backend:apple-vision-hands"]["dimensionSupport"]["hands:cursor"],
                "unsupported",
            )
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(export_manifest.main(["--check"]), 1)

            # 2. Deletion must ALSO fail --check (never silently restored from old manifest JSON)
            del export_manifest.CANONICAL_BACKEND_DIMENSION_SUPPORT["backend:apple-vision-hands"]["hands:cursor"]
            deleted_payload = export_manifest.build_manifest_payload()
            deleted_by_id = {m["id"]: m for m in deleted_payload["backendModels"]}
            self.assertNotIn(
                "hands:cursor",
                deleted_by_id["backend:apple-vision-hands"].get("dimensionSupport") or {},
            )
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(export_manifest.main(["--check"]), 1)
        finally:
            export_manifest.CANONICAL_BACKEND_DIMENSION_SUPPORT["backend:apple-vision-hands"] = orig_caps

        # Restored state passes --check (exit 0)
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(export_manifest.main(["--check"]), 0)

    def test_hub_log_ring_dedup_rotation_and_query(self) -> None:
        from router.hub_logs import HubLogRing

        with tempfile.TemporaryDirectory() as tmp:
            log_dir = Path(tmp) / "logs"
            ring = HubLogRing(log_dir, max_entries=20, max_file_bytes=4096, dedup_window_s=5.0)
            e1 = ring.record("warn", "ane", "ane_stderr", "CoreML fallback notice")
            e2 = ring.record("warn", "ane", "ane_stderr", "CoreML fallback notice")
            self.assertEqual(e1["seq"], e2["seq"])
            self.assertEqual(e2.get("repeatCount"), 2)

            e3 = ring.record("error", "worker", "worker_crash", "Worker exited", detail="Traceback line 1")
            self.assertEqual(e3["seq"], e1["seq"] + 1)

            # Level & source filters
            self.assertEqual(len(ring.query(level="error")), 1)
            self.assertEqual(len(ring.query(level="issues")), 2)
            self.assertEqual(len(ring.query(source="ane")), 1)
            self.assertEqual(len(ring.query(since_seq=e1["seq"])), 1)

            # Rotation test: write enough distinct entries to exceed 4096 bytes
            for idx in range(60):
                ring.record("info", "server", f"ev_{idx}", f"payload {'x' * 90} {idx}")
            log_path = log_dir / "hub.jsonl"
            rotated_path = log_dir / "hub.jsonl.1"
            self.assertTrue(log_path.is_file())
            self.assertTrue(rotated_path.is_file())
            self.assertEqual(len(ring.query(limit=50)), 20)

    def test_api_logs_endpoint_health_summary_and_error_capture(self) -> None:
        # 1. /api/health exposes logSummary isolated inside tmpdir (never polluting ~/.spatial-tracker)
        st_h, _hdrs_h, raw_h = self._req("GET", "/api/health")
        self.assertEqual(st_h, 200)
        health = json.loads(raw_h.decode("utf-8"))
        summary = health.get("logSummary")
        self.assertIsInstance(summary, dict)
        self.assertGreaterEqual(summary["total"], 1)
        self.assertTrue(str(summary.get("logPath", "")).startswith(self.tmpdir.name))

        # 2. Trigger a 404 warn + control-plane info + 500 internal error capture
        st_404, _h404, _d404 = self._req("GET", "/api/does-not-exist-obs")
        self.assertEqual(st_404, 404)

        st_rec, _hrec, _drec = self._req("POST", "/api/workers/recycle", {"pool": "realtime"})
        self.assertEqual(st_rec, 200)

        orig_audit = self.router.get_audit_report
        try:
            def _boom():
                raise RuntimeError("simulated observability crash")

            self.router.get_audit_report = _boom  # type: ignore[assignment]
            st_500, _h500, d500 = self._req("GET", "/api/audit")
            self.assertEqual(st_500, 500)
            self.assertIn("simulated observability crash", json.loads(d500.decode("utf-8")).get("error", ""))
        finally:
            self.router.get_audit_report = orig_audit  # type: ignore[assignment]

        # 3. Query /api/logs with CORS/PNA + filters
        st_l, hdrs_l, raw_l = self._req("GET", "/api/logs?limit=50")
        self.assertEqual(st_l, 200)
        self.assertEqual(hdrs_l.get("Access-Control-Allow-Private-Network"), "true")
        payload = json.loads(raw_l.decode("utf-8"))
        self.assertTrue(payload["ok"])
        events = [e["event"] for e in payload["entries"]]
        self.assertIn("boot", events)
        self.assertIn("http_404", events)
        self.assertIn("workers_recycle", events)
        self.assertIn("internal_error", events)

        # Verify traceback detail captured on 500
        st_err, _he, raw_err = self._req("GET", "/api/logs?level=error&source=http")
        self.assertEqual(st_err, 200)
        err_entries = json.loads(raw_err.decode("utf-8"))["entries"]
        self.assertTrue(any("simulated observability crash" in e.get("message", "") for e in err_entries))
        self.assertTrue(any("Traceback" in (e.get("detail") or "") for e in err_entries))

        # Verify JSONL persisted on disk in tmpdir
        log_file = Path(payload["logPath"])
        self.assertTrue(log_file.is_file())
        lines = log_file.read_text(encoding="utf-8").splitlines()
        self.assertGreaterEqual(len(lines), 4)

    def test_runner_load_error_and_plugin_exception_logged_to_hub_logs(self) -> None:
        from router.hub_logs import record_runner_load_error
        from router.plugin_registry import ModelRunnerPlugin

        # 1. One-shot runner load error helper writes cleanly into HubLogRing
        record_runner_load_error("DepthRunner", "depth_anything_v2.onnx", ValueError("corrupt onnx header"))

        # 2. Plugin runtime exception during infer_jpeg logs to HubLogRing without killing the router
        def _exploding_run(_ctx, _sub):
            raise RuntimeError("boom in custom plugin")

        bad_plugin = ModelRunnerPlugin(
            id="backend:test-exploding-plugin",
            category="optics",
            label="Exploding Test Plugin",
            short_label="Exploding",
            runtime="backend",
            runtime_tag="Test",
            lane="fast",
            tier="standard",
            notes="Test plugin for error logging",
            backend_task="optics",
            signature="test-exploding",
            worker_pool="inproc-fast",
            is_available=lambda: True,
            status_detail=lambda _ok: "ok",
            run=_exploding_run,
        )
        self.router.registry.register_runner(bad_plugin)
        try:
            res = self.router.infer_jpeg(
                b"\xff\xd8\xff\xe0TEST\xff\xd9",
                tasks=["optics"],
                engines={"optics": "backend:test-exploding-plugin"},
            )
            self.assertEqual(res["routingStatus"]["optics"]["state"], "unavailable")
        finally:
            self.router.registry._plugins.pop("backend:test-exploding-plugin", None)

        st, _hdrs, raw = self._req("GET", "/api/logs?level=error&limit=50")
        self.assertEqual(st, 200)
        entries = json.loads(raw.decode("utf-8"))["entries"]
        self.assertTrue(any(e["event"] == "model_load_failed" and "corrupt onnx header" in e["message"] for e in entries))
        self.assertTrue(any(e["event"] == "plugin_error" and "boom in custom plugin" in e["message"] for e in entries))

    def test_motion_flow_ane_merge_and_physics_parity(self) -> None:
        from router.plugin_registry import merge_motion_flow_dicts

        cols, rows = 16, 9
        # Radial outward flow field -> positive divergence, finite TTC, FOE near center (0.5, 0.5)
        expanding_vecs = []
        for r in range(rows):
            ny = (r + 0.5) / float(rows)
            for c in range(cols):
                nx = (c + 0.5) / float(cols)
                expanding_vecs.append({"vx": round((nx - 0.5) * 0.08, 4), "vy": round((ny - 0.5) * 0.08, 4)})

        # 1. merge_motion_flow_dicts preserves ANE homographyDelta + trajectories alongside OpenCV vectors/physics in both orders
        ane_aux = {
            "width": 160,
            "height": 90,
            "meanVx": 0.0,
            "meanVy": 0.0,
            "magnitude": 0.0,
            "engineId": "backend:apple-vision-flow",
            "homographyDelta": {"dx": 0.012, "dy": -0.004, "scale": 1.002, "rotDeg": 0.4},
            "trajectories": [{"points": [{"x": 0.2, "y": 0.8}, {"x": 0.5, "y": 0.3}], "confidence": 0.91}],
        }
        cv_dense = {
            "width": 160,
            "height": 90,
            "meanVx": 0.001,
            "meanVy": -0.002,
            "magnitude": 0.24,
            "gridCols": cols,
            "gridRows": rows,
            "vectors": expanding_vecs,
            "divergence": 0.16,
            "curl": 0.001,
            "foe": {"x": 0.5, "y": 0.5},
            "ttcSec": 0.42,
            "engineId": "backend:opencv-flow-lk",
        }
        for merged in (merge_motion_flow_dicts(ane_aux, cv_dense), merge_motion_flow_dicts(cv_dense, ane_aux)):
            self.assertEqual(merged["engineId"], "backend:opencv-flow-lk")
            self.assertEqual(len(merged["vectors"]), cols * rows)
            self.assertEqual(merged["divergence"], 0.16)
            self.assertEqual(merged["homographyDelta"]["rotDeg"], 0.4)
            self.assertEqual(len(merged["trajectories"]), 1)

        # 2. Apple Vision Flow computes divergence/curl/foe/ttcSec when flowPhysics is requested (and omits when not)
        av_res = {
            "motionFlow": {
                "width": 320,
                "height": 180,
                "meanVx": 0.0,
                "meanVy": 0.0,
                "magnitude": 0.25,
                "gridCols": cols,
                "gridRows": rows,
                "vectors": expanding_vecs,
                "engineId": "backend:apple-vision-flow",
            },
            "homographyMatrix": [1.0, 0.01, 0.0, -0.01, 1.0, 0.0, 0.02, -0.01, 1.0],
        }
        patch_off: dict[str, Any] = {"activeEngines": {}, "timingsMs": {}}
        self.router._apply_apple_vision_result(av_res, 6.0, patch_off, ["flow"], requested_signals=set())
        self.assertNotIn("divergence", patch_off["motionFlow"])
        self.assertIn("homographyDelta", patch_off["motionFlow"])

        patch_on: dict[str, Any] = {"activeEngines": {}, "timingsMs": {}}
        self.router._apply_apple_vision_result(
            av_res, 6.0, patch_on, ["flow"], requested_signals={"flowPhysics", "homography"}
        )
        mf_on = patch_on["motionFlow"]
        self.assertEqual(mf_on["engineId"], "backend:apple-vision-flow")
        self.assertGreater(mf_on["divergence"], 0.05)
        self.assertIsNotNone(mf_on["ttcSec"])
        self.assertIsNotNone(mf_on["foe"])
        self.assertIn("homographyDelta", mf_on)

    def test_frame_correlation_timing_in_infer_endpoints(self) -> None:
        """Verifies Phase 1 sourceFrameId/captureTsMs correlation echoes cleanly on /api/infer and /api/infer-bin."""
        import base64
        import urllib.request

        # Tiny valid 1x1 JPEG bytes
        tiny_jpg = base64.b64decode(
            "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////"
            "//////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAA"
            "AAAAAAAAAAAAAAAAAP/aAAgBAQABPxA="
        )
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/infer-bin",
            data=tiny_jpg,
            headers={
                "Content-Type": "image/jpeg",
                "X-SpatialTracker": "control",
                "X-Spatial-Params": json.dumps(
                    {
                        "tasks": ["preprocess"],
                        "sourceFrameId": 42,
                        "captureTsMs": 123456.5,
                    }
                ),
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        self.assertTrue(data.get("ok"))
        self.assertEqual(data.get("sourceFrameId"), 42)
        self.assertAlmostEqual(float(data.get("captureTsMs")), 123456.5, places=1)
        timing = data.get("timing")
        self.assertIsInstance(timing, dict)
        self.assertEqual(timing["sourceFrameId"], 42)
        self.assertTrue(timing["videoFrameIndexed"])

    def test_stage_calibration_rig_project_scoping_and_control_broadcast(self) -> None:
        """Verifies Phase 5 /api/stage/calibration rig/project scoping, fallback inheritance, and control push."""
        control_events: list[dict] = []
        listener = lambda raw: control_events.append(json.loads(raw))
        self.router.add_control_listener(listener)
        try:
            # 1) Save shared room rig calibration ("studio-east") with a coordinateGraph
            rig_graph = {
                "version": 1,
                "rigId": "studio-east",
                "primarySurfaceId": "wall-main",
                "stageBoxM": {"minX": -1.5, "maxX": 1.5, "minZ": 0.5, "maxZ": 3.8},
                "surfaces": {"wall-main": {"id": "wall-main", "widthM": 2.8, "heightM": 1.6}},
            }
            st, _, raw = self._req(
                "POST",
                "/api/stage/calibration?rigId=studio-east",
                {"coordinateGraph": rig_graph},
            )
            self.assertEqual(st, 200)
            res = json.loads(raw)
            self.assertEqual(res["rigId"], "studio-east")
            self.assertEqual(res["coordinateGraph"]["surfaces"]["wall-main"]["widthM"], 2.8)
            self.assertIn("studio-east", res["availableRigs"])
            self.assertTrue(
                any(
                    ev.get("type") == "stage_calibration_updated" and ev.get("rigId") == "studio-east"
                    for ev in control_events
                )
            )

            # 2) Query project under same rig with no override -> inherits shared rig calibration cleanly
            st2, _, raw2 = self._req("GET", "/api/stage/calibration?rigId=studio-east&projectId=app-a")
            self.assertEqual(st2, 200)
            res2 = json.loads(raw2)
            self.assertTrue(res2["inheritedFromRig"])
            self.assertEqual(res2["coordinateGraph"]["surfaces"]["wall-main"]["widthM"], 2.8)

            # 3) Save project-specific override -> overrides rig without mutating rig base
            proj_graph = {
                "version": 1,
                "rigId": "studio-east",
                "projectId": "app-a",
                "primarySurfaceId": "desk-1",
                "surfaces": {"desk-1": {"id": "desk-1", "widthM": 1.2, "heightM": 0.7}},
            }
            st3, _, raw3 = self._req(
                "POST",
                "/api/stage/calibration?rigId=studio-east&projectId=app-a",
                {"coordinateGraph": proj_graph},
            )
            self.assertEqual(st3, 200)
            self.assertTrue(
                any(
                    ev.get("type") == "stage_calibration_updated"
                    and ev.get("rigId") == "studio-east"
                    and ev.get("projectId") == "app-a"
                    for ev in control_events
                )
            )

            st4, _, raw4 = self._req("GET", "/api/stage/calibration?rigId=studio-east&projectId=app-a")
            res4 = json.loads(raw4)
            self.assertFalse(res4["inheritedFromRig"])
            self.assertEqual(res4["coordinateGraph"]["primarySurfaceId"], "desk-1")

            st5, _, raw5 = self._req("GET", "/api/stage/calibration?rigId=studio-east")
            res5 = json.loads(raw5)
            self.assertEqual(res5["coordinateGraph"]["primarySurfaceId"], "wall-main")
        finally:
            self.router.remove_control_listener(listener)


if __name__ == "__main__":
    unittest.main()
