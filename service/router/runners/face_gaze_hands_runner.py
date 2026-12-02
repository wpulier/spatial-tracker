"""Face Re-ID (InsightFace AdaFace/ArcFace), Eye Gaze (UniGaze/Gaze-LLE/L2CS) & 3D Hands Runners."""
from __future__ import annotations

import math
import os
from pathlib import Path
import threading
import time
from typing import Any

from router.hub_logs import record_runner_load_error


class FaceGazeHandsRunner:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._sessions: dict[str, Any] = {}
        self._failed: set[str] = set()
        self._insight_app: Any = None
        self._insight_failed = False
        self._mp_hands: Any = None
        self._mp_hands_failed = False
        self._mp_hands_lock = threading.Lock()
        self._mp_hands_cfg: tuple[int, float] = (2, 0.5)
        self._mp_last_ts_ms: int = 0

    def _get_session(self, filename: str) -> Any:
        if filename in self._failed:
            return None
        sess = self._sessions.get(filename)
        if sess is not None:
            return sess
        path = self.models_dir / filename
        if not path.is_file():
            return None
        with self._lock:
            if filename in self._sessions:
                return self._sessions[filename]
            try:
                import onnxruntime as ort

                so = ort.SessionOptions()
                so.intra_op_num_threads = min(8, max(4, (os.cpu_count() or 8) // 2))
                sess = ort.InferenceSession(str(path), sess_options=so, providers=["CPUExecutionProvider"])
                self._sessions[filename] = sess
                return sess
            except Exception as exc:
                self._failed.add(filename)
                record_runner_load_error("FaceGazeHandsRunner", filename, exc)
                return None

    def _ensure_insightface(self) -> Any:
        if self._insight_app is not None or self._insight_failed:
            return self._insight_app
        with self._lock:
            if self._insight_app is not None or self._insight_failed:
                return self._insight_app
            try:
                from insightface.app import FaceAnalysis

                app = FaceAnalysis(name="buffalo_s", root=str(self.models_dir), providers=["CPUExecutionProvider"])
                app.prepare(ctx_id=-1, det_size=(320, 320))
                self._insight_app = app
            except Exception as exc:
                self._insight_failed = True
                record_runner_load_error("FaceGazeHandsRunner", "insightface:buffalo_s", exc)
            return self._insight_app

    def run_insightface_reid(
        self, img_bgr: Any, *, include_dense_landmarks: bool = False
    ) -> list[dict[str, Any]] | None:
        """Multi-face detection + 512-d ArcFace Re-ID + age/gender + 106-pt geometry expression proxies."""
        app = self._ensure_insightface()
        if app is None:
            return None
        import numpy as np

        h, w = img_bgr.shape[:2]
        detected = app.get(img_bgr)
        faces: list[dict[str, Any]] = []
        for idx, f in enumerate(detected[:8]):
            x1, y1, x2, y2 = [float(v) for v in f.bbox]
            cx = max(0.0, min(1.0, ((x1 + x2) * 0.5) / max(1.0, float(w))))
            cy = max(0.0, min(1.0, ((y1 + y2) * 0.5) / max(1.0, float(h))))
            bw = max(0.04, (x2 - x1) / max(1.0, float(w)))
            bh = max(0.05, (y2 - y1) / max(1.0, float(h)))
            pose = getattr(f, "pose", None)
            pitch = float(pose[0]) if pose is not None and len(pose) >= 3 else 0.0
            yaw = float(pose[1]) if pose is not None and len(pose) >= 3 else 0.0
            roll = float(pose[2]) if pose is not None and len(pose) >= 3 else 0.0
            emb = getattr(f, "normed_embedding", None)
            raw_emb = getattr(f, "embedding", None)
            age_val = getattr(f, "age", None)
            gender_val = getattr(f, "gender", None)
            det_score = getattr(f, "det_score", None)

            face_dict: dict[str, Any] = {
                "id": f"if-face-{idx}",
                "center": {"x": round(cx, 4), "y": round(cy, 4)},
                "bbox": {
                    "x": round(max(0.0, x1 / max(1.0, float(w))), 4),
                    "y": round(max(0.0, y1 / max(1.0, float(h))), 4),
                    "w": round(bw, 4),
                    "h": round(bh, 4),
                    "score": round(float(det_score), 3) if det_score is not None else 0.95,
                },
                "scaleNorm": round(bw, 4),
                "yawDeg": round(yaw, 1),
                "pitchDeg": round(pitch, 1),
                "rollDeg": round(roll, 1),
                "engineId": "backend:insightface-reid",
            }
            if age_val is not None:
                try:
                    face_dict["age"] = int(round(float(age_val)))
                except Exception:
                    pass
            if gender_val is not None:
                try:
                    face_dict["gender"] = "male" if int(gender_val) == 1 else "female"
                except Exception:
                    pass
            if raw_emb is not None:
                try:
                    face_dict["embeddingNorm"] = round(float(np.linalg.norm(raw_emb)), 3)
                except Exception:
                    pass
            if det_score is not None:
                try:
                    face_dict["captureQuality"] = round(max(0.0, min(1.0, float(det_score))), 3)
                except Exception:
                    pass

            # 106-pt facial landmarks: extract strictly honest geometric muscle proxies + demand-gated dense mesh
            lm106 = getattr(f, "landmark_2d_106", None)
            if lm106 is not None and len(lm106) >= 106:
                pts = np.asarray(lm106, dtype=np.float32)
                face_h = max(12.0, y2 - y1)
                face_w = max(12.0, x2 - x1)
                # InsightFace 106 indices: left eye (35,39,33,40), right eye (89,93,87,94),
                # brows (43..51, 97..105), mouth corners (52, 61), inner lips (66, 62)
                def _dist(a: int, b: int) -> float:
                    return float(math.hypot(float(pts[a, 0] - pts[b, 0]), float(pts[a, 1] - pts[b, 1])))

                l_ear = _dist(40, 33) / max(4.0, _dist(35, 39))
                r_ear = _dist(94, 87) / max(4.0, _dist(89, 93))
                blink_l = max(0.0, min(1.0, (0.28 - l_ear) / 0.16))
                blink_r = max(0.0, min(1.0, (0.28 - r_ear) / 0.16))
                wide_l = max(0.0, min(1.0, (l_ear - 0.30) / 0.18))
                wide_r = max(0.0, min(1.0, (r_ear - 0.30) / 0.18))
                jaw_open = max(0.0, min(1.0, (_dist(62, 66) / face_h - 0.025) / 0.16))
                mouth_w = _dist(52, 61) / face_w
                smile = max(0.0, min(1.0, (mouth_w - 0.36) / 0.18))
                pucker = max(0.0, min(1.0, (0.34 - mouth_w) / 0.14))
                l_brow_h = (float(pts[38, 1]) - float(pts[49, 1])) / face_h
                r_brow_h = (float(pts[88, 1]) - float(pts[102, 1])) / face_h
                brow_l = max(0.0, min(1.0, (l_brow_h - 0.09) / 0.09))
                brow_r = max(0.0, min(1.0, (r_brow_h - 0.09) / 0.09))
                brow_down_l = max(0.0, min(1.0, (0.09 - l_brow_h) / 0.06))
                brow_down_r = max(0.0, min(1.0, (0.09 - r_brow_h) / 0.06))

                bs_proxy = {
                    "eyeBlinkLeft": round(blink_l, 3),
                    "eyeBlinkRight": round(blink_r, 3),
                    "eyeWideLeft": round(wide_l, 3),
                    "eyeWideRight": round(wide_r, 3),
                    "jawOpen": round(jaw_open, 3),
                    "mouthSmileLeft": round(smile, 3),
                    "mouthSmileRight": round(smile, 3),
                    "mouthPucker": round(pucker, 3),
                    "browOuterUpLeft": round(brow_l, 3),
                    "browOuterUpRight": round(brow_r, 3),
                    "browInnerUp": round((brow_l + brow_r) * 0.5, 3),
                    "browDownLeft": round(brow_down_l, 3),
                    "browDownRight": round(brow_down_r, 3),
                }
                face_dict["blendshapes"] = bs_proxy
                face_dict["supportedBlendshapes"] = list(bs_proxy.keys())
                face_dict["expressionSource"] = "geometry-106"

                if include_dense_landmarks:
                    face_dict["landmarks"] = [
                        {
                            "x": round(max(0.0, min(1.0, float(p[0]) / max(1.0, float(w)))), 4),
                            "y": round(max(0.0, min(1.0, float(p[1]) / max(1.0, float(h)))), 4),
                            "z": 0.0,
                        }
                        for p in pts[:106]
                    ]

            if emb is not None:
                face_dict["_embedding"] = [float(v) for v in emb.tolist()]
            faces.append(face_dict)
        return faces

    def run_onnx_gaze(
        self,
        img_bgr: Any,
        engine_id: str,
        face_hint: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        filename = (
            "unigaze.onnx"
            if engine_id == "backend:unigaze"
            else "gaze_lle.onnx"
            if engine_id == "backend:gaze-lle"
            else "l2cs_gaze.onnx"
        )
        sess = self._get_session(filename)
        if sess is None:
            return None
        import cv2
        import numpy as np

        h, w = img_bgr.shape[:2]
        cx = int((face_hint["center"]["x"] if face_hint and "center" in face_hint else 0.5) * w)
        cy = int((face_hint["center"]["y"] if face_hint and "center" in face_hint else 0.38) * h)
        half = int(max(64, (face_hint.get("scaleNorm", 0.35) if face_hint else 0.4) * min(w, h) * 0.9))
        crop = img_bgr[max(0, cy - half) : min(h, cy + half), max(0, cx - half) : min(w, cx + half)]
        if crop.size == 0:
            crop = img_bgr

        inp = sess.get_inputs()[0]
        side = int(inp.shape[2]) if len(inp.shape) == 4 and isinstance(inp.shape[2], int) and inp.shape[2] >= 64 else 224
        rgb = cv2.cvtColor(cv2.resize(crop, (side, side)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        rgb = (rgb - np.array([0.485, 0.456, 0.406], dtype=np.float32)) / np.array([0.229, 0.224, 0.225], dtype=np.float32)
        tensor = np.transpose(rgb, (2, 0, 1))[None, ...]
        outs = sess.run(None, {inp.name: tensor})
        vec = np.ravel(outs[0]).astype(np.float32)
        if vec.size < 2:
            return None
        pitch_rad = float(vec[0])
        yaw_rad = float(vec[1])
        pitch_deg = max(-45.0, min(45.0, math.degrees(pitch_rad) if abs(pitch_rad) <= 2.0 else pitch_rad))
        yaw_deg = max(-55.0, min(55.0, math.degrees(yaw_rad) if abs(yaw_rad) <= 2.0 else yaw_rad))
        screen_x = max(0.0, min(1.0, 0.5 + yaw_deg / 54.0))
        screen_y = max(0.0, min(1.0, 0.5 - pitch_deg / 36.0))
        return {
            "yawDeg": round(yaw_deg, 2),
            "pitchDeg": round(pitch_deg, 2),
            "screenNorm": {"x": round(screen_x, 4), "y": round(screen_y, 4)},
            "inFrameProb": 0.92,
            "confidence": 0.92,
        }

    def _ensure_mediapipe_hands(self, max_hands: int = 2, min_conf: float = 0.5) -> Any:
        desired = (max(1, min(6, int(max_hands))), round(max(0.2, min(0.9, float(min_conf))), 2))
        if self._mp_hands is not None and self._mp_hands_cfg == desired:
            return self._mp_hands
        task_path = self.models_dir / "hand_landmarker.task"
        # Check file existence dynamically without permanently latching failure so newly
        # downloaded weights activate immediately without restarting the service.
        if not task_path.is_file():
            return None
        if self._mp_hands_failed and self._mp_hands_cfg == desired:
            return None
        with self._lock:
            if self._mp_hands is not None and self._mp_hands_cfg == desired:
                return self._mp_hands
            if not task_path.is_file():
                return None
            try:
                from mediapipe.tasks.python import BaseOptions
                from mediapipe.tasks.python.vision import HandLandmarker, HandLandmarkerOptions, RunningMode

                if self._mp_hands is not None:
                    try:
                        self._mp_hands.close()
                    except Exception:
                        pass
                    self._mp_hands = None
                opts = HandLandmarkerOptions(
                    base_options=BaseOptions(model_asset_path=str(task_path)),
                    running_mode=RunningMode.VIDEO,
                    num_hands=desired[0],
                    min_hand_detection_confidence=desired[1],
                    min_hand_presence_confidence=desired[1],
                    min_tracking_confidence=max(0.25, desired[1] - 0.15),
                )
                self._mp_hands = HandLandmarker.create_from_options(opts)
                self._mp_hands_cfg = desired
                self._mp_hands_failed = False
                self._mp_last_ts_ms = 0
            except Exception as exc:
                self._mp_hands_cfg = desired
                self._mp_hands_failed = True
                record_runner_load_error("FaceGazeHandsRunner", "mediapipe:hand_landmarker.task", exc)
            return self._mp_hands

    def run_mediapipe_hands(
        self,
        img_bgr: Any,
        *,
        max_hands: int = 2,
        min_conf: float = 0.5,
        mirrored: bool = True,
    ) -> list[dict[str, Any]] | None:
        """Local Python MediaPipe HandLandmarker in RunningMode.VIDEO (temporal ROI tracking!)."""
        import cv2
        import mediapipe as mp
        from router.hand_geometry import build_spatial_hand

        with self._mp_hands_lock:
            detector = self._ensure_mediapipe_hands(max_hands=max_hands, min_conf=min_conf)
            if detector is None:
                return None
            rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
            now_ms = int(time.monotonic() * 1000.0)
            if now_ms <= self._mp_last_ts_ms:
                now_ms = self._mp_last_ts_ms + 1
            self._mp_last_ts_ms = now_ms
            result = detector.detect_for_video(mp_img, now_ms)

        h_px, w_px = img_bgr.shape[:2]
        aspect_ratio = float(w_px) / max(1.0, float(h_px))

        hands_out: list[dict[str, Any]] = []
        hand_lms_list = getattr(result, "hand_landmarks", None) or []
        world_lms_list = getattr(result, "hand_world_landmarks", None) or []
        handedness_list = getattr(result, "handedness", None) or []

        for idx, raw_lms in enumerate(hand_lms_list[: max(1, min(6, int(max_hands)))]):
            if len(raw_lms) < 21:
                continue
            lms = [
                {
                    "x": round(max(0.0, min(1.0, float(p.x))), 4),
                    "y": round(max(0.0, min(1.0, float(p.y))), 4),
                    "z": round(float(p.z), 4),
                    "visibility": round(float(getattr(p, "visibility", 1.0) or 1.0), 3),
                }
                for p in raw_lms[:21]
            ]
            cat = handedness_list[idx][0] if idx < len(handedness_list) and handedness_list[idx] else None
            raw_label = str(getattr(cat, "category_name", "Right") or "Right")
            is_left = raw_label.lower().startswith("l")
            # MediaPipe HandLandmarker returns true anatomical chirality on unmirrored camera frames
            # (`mirrored=False`: physical Right on screen-left -> "Right") and inverted labels on
            # selfie-mirrored frames (`mirrored=True`: flipped horizontally -> invert Left<->Right)
            # so `backend:mediapipe-hands` ALWAYS emits true anatomical handedness matching Apple Vision ANE.
            anatomical_handed = ("Right" if is_left else "Left") if mirrored else ("Left" if is_left else "Right")
            score = float(getattr(cat, "score", 0.9) or 0.9)
            world_lms = (
                [
                    {"x": round(float(p.x), 4), "y": round(float(p.y), 4), "z": round(float(p.z), 4)}
                    for p in world_lms_list[idx][:21]
                ]
                if idx < len(world_lms_list) and len(world_lms_list[idx]) >= 21
                else None
            )
            hands_out.append(
                build_spatial_hand(
                    hand_id=f"pymp-{anatomical_handed.lower()}-{idx}",
                    handedness=anatomical_handed,
                    score=score,
                    landmarks=lms,
                    world_landmarks=world_lms,
                    engine_id="backend:mediapipe-hands",
                    aspect_ratio=aspect_ratio,
                    mirrored=mirrored,
                )
            )
        return hands_out

    def unload(self) -> None:
        with self._lock:
            self._sessions.clear()
            self._insight_app = None
        with self._mp_hands_lock:
            self._mp_hands_failed = False
            if self._mp_hands is not None:
                try:
                    self._mp_hands.close()
                except Exception:
                    pass
                self._mp_hands = None
