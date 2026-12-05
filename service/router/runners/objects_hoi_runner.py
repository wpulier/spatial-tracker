"""Real-Time Object ID, Open-Vocabulary Detection, 6DoF Fiducials & HOI Runners.

Supports:
- `backend:apriltag-aruco` : Zero-download OpenCV ArUco + AprilTag 36h11 with solvePnP 6DoF (<2ms!)
- `backend:yolo26`         : End-to-end NMS-free 80-class YOLO26 detection + segmentation (ONNX/Ultralytics)
- `backend:yoloe-26`       : Open-vocabulary text-prompted / prompt-free YOLOE-26 (Ultralytics/ONNX)
- `backend:rf-detr`        : ICLR 2026 Apache 2.0 real-time DETR (rfdetr / ONNX)
- `backend:dfine-seg`      : D-FINE dense transformer detector/seg ONNX
"""
from __future__ import annotations

import base64
import math
import os
from pathlib import Path
import threading
import time
from typing import Any

from router.hub_logs import record_runner_load_error

COCO_80 = (
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat",
    "traffic light", "fire hydrant", "stop sign", "parking meter", "bench", "bird", "cat",
    "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe", "backpack",
    "umbrella", "handbag", "tie", "suitcase", "frisbee", "skis", "snowboard", "sports ball",
    "kite", "baseball bat", "baseball glove", "skateboard", "surfboard", "tennis racket",
    "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple",
    "sandwich", "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair",
    "couch", "potted plant", "bed", "dining table", "toilet", "tv", "laptop", "mouse",
    "remote", "keyboard", "cell phone", "microwave", "oven", "toaster", "sink", "refrigerator",
    "book", "clock", "vase", "scissors", "teddy bear", "hair drier", "toothbrush",
)


def _rotmat_to_quat(r: Any) -> list[float]:
    """Full 4-branch Shepperd's method converting a 3x3 rotation matrix to unit [x, y, z, w]."""
    m00, m01, m02 = float(r[0, 0]), float(r[0, 1]), float(r[0, 2])
    m10, m11, m12 = float(r[1, 0]), float(r[1, 1]), float(r[1, 2])
    m20, m21, m22 = float(r[2, 0]), float(r[2, 1]), float(r[2, 2])
    tr = m00 + m11 + m22
    if tr > 0.0:
        s = math.sqrt(max(1e-12, tr + 1.0)) * 2.0
        qw = 0.25 * s
        qx = (m21 - m12) / s
        qy = (m02 - m20) / s
        qz = (m10 - m01) / s
    elif m00 > m11 and m00 > m22:
        s = math.sqrt(max(1e-12, 1.0 + m00 - m11 - m22)) * 2.0
        qw = (m21 - m12) / s
        qx = 0.25 * s
        qy = (m01 + m10) / s
        qz = (m02 + m20) / s
    elif m11 > m22:
        s = math.sqrt(max(1e-12, 1.0 + m11 - m00 - m22)) * 2.0
        qw = (m02 - m20) / s
        qx = (m01 + m10) / s
        qy = 0.25 * s
        qz = (m12 + m21) / s
    else:
        s = math.sqrt(max(1e-12, 1.0 + m22 - m00 - m11)) * 2.0
        qw = (m10 - m01) / s
        qx = (m02 + m20) / s
        qy = (m12 + m21) / s
        qz = 0.25 * s
    norm = math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
    if norm > 1e-9:
        qx, qy, qz, qw = qx / norm, qy / norm, qz / norm, qw / norm
    else:
        qx, qy, qz, qw = 0.0, 0.0, 0.0, 1.0
    return [round(qx, 4), round(qy, 4), round(qz, 4), round(qw, 4)]


def _rotmat_to_euler_deg(r: Any) -> dict[str, float]:
    """Converts 3x3 rotation matrix to XYZ Euler angles in degrees {x: roll, y: pitch, z: yaw}."""
    sy = math.sqrt(float(r[0, 0]) ** 2 + float(r[1, 0]) ** 2)
    singular = sy < 1e-6
    if not singular:
        roll = math.atan2(float(r[2, 1]), float(r[2, 2]))
        pitch = math.atan2(-float(r[2, 0]), sy)
        yaw = math.atan2(float(r[1, 0]), float(r[0, 0]))
    else:
        roll = math.atan2(-float(r[1, 2]), float(r[1, 1]))
        pitch = math.atan2(-float(r[2, 0]), sy)
        yaw = 0.0
    return {
        "x": round(math.degrees(roll), 2),
        "y": round(math.degrees(pitch), 2),
        "z": round(math.degrees(yaw), 2),
    }


_CWD_LOCK = threading.Lock()


class ObjectsHoiRunner:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._aruco_detectors: list[tuple[str, Any]] | None = None
        self._yolo_models: dict[str, Any] = {}
        self._yolo_failed: set[str] = set()
        self._ort_sessions: dict[str, Any] = {}
        self._ort_failed: set[str] = set()
        self._last_prompts_by_engine: dict[str, tuple[str, ...]] = {}
        self._last_text_prompts_seen: tuple[str, ...] = ()
        self._last_prompt_encode_ms: float | None = None
        self._last_prompt_error: str | None = None
        self._mps_available: bool | None = None
        self._last_device_used: str = "cpu"
        self._last_conf_used: float = 0.32
        self._last_imgsz_used: int = 512
        self._last_instance_masks: dict[str, Any] | None = None
        self._active_visual_exemplar: str | None = None
        # Phase 5: Persistent Multi-Label Project Exemplar Pack state
        # Strictly decoupled from global `open_vocab_prompts`!
        self._active_exemplar_pack_id: str | None = None
        self._active_exemplar_pack_engine: str | None = None
        self._active_exemplar_pack_bound_engine: str | None = None
        self._active_exemplar_pack_labels: tuple[str, ...] = ()
        self._active_exemplar_pack_thresholds: dict[str, float] = {}
        self._active_exemplar_pack_hash: str | None = None
        self._active_exemplar_pack_data_dir: Path | None = None
        self._pending_pack_hydration: bool = False

    @staticmethod
    def _reset_ultralytics_tracker(model: Any) -> None:
        """Clears cached ByteTrack state after `set_classes()` so stale labels never bleed across prompts."""
        try:
            pred = getattr(model, "predictor", None)
            if pred is not None:
                if hasattr(pred, "trackers"):
                    pred.trackers = []
                model.predictor = None
        except Exception:
            pass

    def _detect_mps_available(self) -> bool:
        if self._mps_available is not None:
            return self._mps_available
        try:
            import torch

            self._mps_available = bool(
                hasattr(torch, "backends")
                and hasattr(torch.backends, "mps")
                and torch.backends.mps.is_available()
            )
        except Exception:
            self._mps_available = False
        return self._mps_available

    def _resolve_device(self, requested: str | None) -> str:
        req = (requested or "auto").strip().lower()
        if req == "cpu":
            return "cpu"
        if req == "mps":
            return "mps" if self._detect_mps_available() else "cpu"
        return "mps" if self._detect_mps_available() else "cpu"

    def get_prompt_status(self, engine_id: str) -> dict[str, Any]:
        if engine_id in ("backend:yoloe-26", "backend:yoloe-26m"):
            return {
                "supportsCustomPrompts": True,
                "appliedPrompts": list(self._last_prompts_by_engine.get(engine_id, ())),
                "encodeMs": self._last_prompt_encode_ms,
                "error": self._last_prompt_error,
                "device": self._last_device_used,
                "conf": self._last_conf_used,
                "imgsz": self._last_imgsz_used,
                "visualExemplar": self._active_visual_exemplar,
                "activeExemplarPackId": self._active_exemplar_pack_id,
                "activeExemplarLabels": list(self._active_exemplar_pack_labels),
                "activeExemplarEngine": self._active_exemplar_pack_bound_engine or self._active_exemplar_pack_engine,
                "exemplarBound": bool(
                    self._active_exemplar_pack_id is not None
                    and self._active_exemplar_pack_bound_engine == engine_id
                    and not self._pending_pack_hydration
                ),
            }
        return {
            "supportsCustomPrompts": False,
            "appliedPrompts": [],
            "encodeMs": None,
            "error": None,
            "device": self._last_device_used,
            "conf": self._last_conf_used,
            "imgsz": self._last_imgsz_used,
        }

    def _ensure_aruco(self) -> list[tuple[str, Any]]:
        if self._aruco_detectors is not None:
            return self._aruco_detectors
        import cv2

        dets: list[tuple[str, Any]] = []
        if hasattr(cv2, "aruco"):
            params = cv2.aruco.DetectorParameters()
            if hasattr(cv2.aruco, "CORNER_REFINE_SUBPIX"):
                params.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
            for name, dict_id in (
                ("AprilTag36h11", cv2.aruco.DICT_APRILTAG_36h11),
                ("ArUco4x4", cv2.aruco.DICT_4X4_50),
            ):
                try:
                    d = cv2.aruco.getPredefinedDictionary(dict_id)
                    dets.append((name, cv2.aruco.ArucoDetector(d, params)))
                except Exception:
                    continue
        self._aruco_detectors = dets
        return dets

    def run_apriltag_aruco(self, img_bgr: Any, tag_size_m: float = 0.12) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Zero-download AprilTag 3 & ArUco marker detector with 6DoF solvePnP poses (<2ms!)."""
        import cv2
        import numpy as np

        h, w = img_bgr.shape[:2]
        gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
        fids: list[dict[str, Any]] = []
        objs: list[dict[str, Any]] = []

        # Approximate pinhole intrinsics for instant 6DoF pose estimation
        fx = float(w) * 0.92
        cam_mat = np.array([[fx, 0.0, w * 0.5], [0.0, fx, h * 0.5], [0.0, 0.0, 1.0]], dtype=np.float64)
        dist = np.zeros((4, 1), dtype=np.float64)
        half = tag_size_m * 0.5
        obj_pts = np.array(
            [[-half, half, 0.0], [half, half, 0.0], [half, -half, 0.0], [-half, -half, 0.0]],
            dtype=np.float64,
        )

        for family, detector in self._ensure_aruco():
            corners_list, ids, _ = detector.detectMarkers(gray)
            if ids is None or len(ids) == 0:
                continue
            for raw_c, raw_id in zip(corners_list, ids.flatten()):
                pts = np.asarray(raw_c, dtype=np.float64).reshape(4, 2)
                xs = pts[:, 0] / max(1.0, float(w))
                ys = pts[:, 1] / max(1.0, float(h))
                cx = float(np.mean(xs))
                cy = float(np.mean(ys))
                pose6d = None
                try:
                    ok, rvec, tvec = cv2.solvePnP(obj_pts, pts, cam_mat, dist, flags=cv2.SOLVEPNP_IPPE_SQUARE)
                    if ok:
                        rmat, _ = cv2.Rodrigues(rvec)
                        proj, _ = cv2.projectPoints(obj_pts, rvec, tvec, cam_mat, dist)
                        reproj_err = float(np.mean(np.linalg.norm(proj.reshape(4, 2) - pts, axis=1)))
                        pose6d = {
                            "positionM": {
                                "x": round(float(tvec[0, 0]), 3),
                                "y": round(float(tvec[1, 0]), 3),
                                "z": round(float(tvec[2, 0]), 3),
                            },
                            "rotationQuat": _rotmat_to_quat(rmat),
                            "eulerDeg": _rotmat_to_euler_deg(rmat),
                            "reprojErrorPx": round(reproj_err, 2),
                        }
                except Exception:
                    pass

                tid = int(raw_id)
                fids.append(
                    {
                        "family": family,
                        "id": tid,
                        "corners": [{"x": round(float(x), 4), "y": round(float(y), 4)} for x, y in zip(xs, ys)],
                        "center": {"x": round(cx, 4), "y": round(cy, 4)},
                        "pose6DoF": pose6d,
                        "payload": f"{family}#{tid}",
                    }
                )
                objs.append(
                    {
                        "trackId": f"tag-{family}-{tid}",
                        "label": f"{family} #{tid}",
                        "score": 0.99,
                        "bbox": {
                            "x": round(max(0.0, float(np.min(xs))), 4),
                            "y": round(max(0.0, float(np.min(ys))), 4),
                            "w": round(max(0.02, float(np.max(xs) - np.min(xs))), 4),
                            "h": round(max(0.02, float(np.max(ys) - np.min(ys))), 4),
                        },
                        "pose6DoF": pose6d,
                        "promptSource": "fiducial",
                        "engineId": "backend:apriltag-aruco",
                    }
                )
        return objs, fids

    def _get_ort(self, filename: str) -> Any:
        if filename in self._ort_failed:
            return None
        sess = self._ort_sessions.get(filename)
        if sess is not None:
            return sess
        path = self.models_dir / filename
        if not path.is_file():
            return None
        with self._lock:
            if filename in self._ort_sessions:
                return self._ort_sessions[filename]
            try:
                import onnxruntime as ort

                so = ort.SessionOptions()
                so.intra_op_num_threads = 4
                sess = ort.InferenceSession(str(path), sess_options=so, providers=["CPUExecutionProvider"])
                self._ort_sessions[filename] = sess
                return sess
            except Exception as exc:
                self._ort_failed.add(filename)
                record_runner_load_error("ObjectsHoiRunner", filename, exc)
                return None

    def _ensure_ultralytics(self, key: str, weight_path: Path) -> Any:
        if key in self._yolo_models or key in self._yolo_failed:
            return self._yolo_models.get(key)
        with self._lock:
            if key in self._yolo_models or key in self._yolo_failed:
                return self._yolo_models.get(key)
            try:
                import ultralytics

                if key in ("yoloe-26", "yoloe-26m") and hasattr(ultralytics, "YOLOE"):
                    model = ultralytics.YOLOE(str(weight_path))
                else:
                    model = ultralytics.YOLO(str(weight_path))
                self._yolo_models[key] = model
                return model
            except Exception as exc:
                self._yolo_failed.add(key)
                record_runner_load_error("ObjectsHoiRunner", key, exc)
                return None

    def _resolve_yoloe_weight(self, engine_id: str) -> Path | None:
        pt_candidates = (
            ("yoloe-26m-seg.pt", "yoloe-11m-seg.pt")
            if engine_id == "backend:yoloe-26m"
            else ("yoloe-26s-seg.pt", "yoloe-11s-seg.pt", "yoloe-v8s-seg.pt")
        )
        return next((self.models_dir / f for f in pt_candidates if (self.models_dir / f).is_file()), None)

    @staticmethod
    def combine_visual_pe_tensors(vpes_with_labels: list[tuple[str, Any]]) -> tuple[list[str], Any, Any]:
        """Combines per-frame YOLOE visual prompt embeddings across distinct labels using `torch.cat(..., dim=1)`.

        Multiple reference frames sharing the same label are averaged into a richer prototype
        while distinct labels are concatenated along class dimension `dim=1`.
        Returns `(unique_labels, combined_tensor_or_none, combined_numpy_float32)`.
        """
        import numpy as np

        grouped_np: dict[str, list[np.ndarray]] = {}
        grouped_t: dict[str, list[Any]] = {}
        order: list[str] = []
        uses_torch = False
        torch_mod = None

        for label, raw_vpe in vpes_with_labels:
            clean = str(label or "").strip()
            if not clean or raw_vpe is None:
                continue
            if hasattr(raw_vpe, "detach") and hasattr(raw_vpe, "cpu"):
                uses_torch = True
                if torch_mod is None:
                    import torch as _torch

                    torch_mod = _torch
                t = raw_vpe.detach().float()
                if t.ndim == 2:
                    t = t.unsqueeze(0)
                elif t.ndim == 1:
                    t = t.unsqueeze(0).unsqueeze(0)
                if clean not in grouped_t:
                    order.append(clean)
                    grouped_t[clean] = []
                grouped_t[clean].append(t)
            else:
                arr = np.asarray(raw_vpe, dtype=np.float32)
                if arr.ndim == 2:
                    arr = arr[None, :, :]
                elif arr.ndim == 1:
                    arr = arr[None, None, :]
                if clean not in grouped_np:
                    order.append(clean)
                    grouped_np[clean] = []
                grouped_np[clean].append(arr)

        if not order:
            raise ValueError("No valid visual prompt embeddings to combine")

        if uses_torch and torch_mod is not None:
            per_label_t = []
            for lbl in order:
                items = grouped_t[lbl]
                if len(items) == 1:
                    avg_t = items[0]
                else:
                    avg_t = torch_mod.stack(items, dim=0).mean(dim=0)
                # Re-L2-normalize to match Ultralytics SAVPE unit-norm embedding space
                per_label_t.append(torch_mod.nn.functional.normalize(avg_t, p=2, dim=-1))
            combined_t = torch_mod.cat(per_label_t, dim=1)
            combined_np = combined_t.detach().cpu().numpy().astype(np.float32)
            return order, combined_t, combined_np

        per_label_np = []
        for lbl in order:
            items = grouped_np[lbl]
            if len(items) == 1:
                avg_np = items[0]
            else:
                avg_np = np.mean(np.stack(items, axis=0), axis=0)
            norms = np.maximum(np.linalg.norm(avg_np, axis=-1, keepdims=True), 1e-8)
            per_label_np.append(avg_np / norms)
        combined_np = np.concatenate(per_label_np, axis=1).astype(np.float32)
        return order, None, combined_np

    @staticmethod
    def _extract_single_visual_pe(model: Any, img_bgr: Any, vp: dict[str, Any]) -> Any:
        """Extracts visual prompt embedding for one `(img_bgr, vp)` pair.

        In Ultralytics >=8.4, `YOLOE.get_visual_pe(img, visual)` expects preprocessed
        4D tensors + prompt mask tensors, whereas `YOLOEVPSegPredictor` /
        `YOLOEVPDetectPredictor.get_vpe(img_bgr)` handles raw BGR numpy arrays +
        `{bboxes, cls}` dicts cleanly on CPU/MPS.
        """
        inner_model = getattr(model, "model", None)
        if inner_model is not None:
            try:
                from ultralytics.models.yolo.yoloe import (
                    YOLOEVPDetectPredictor,
                    YOLOEVPSegPredictor,
                )

                task = str(getattr(inner_model, "task", "") or "").lower()
                pred_cls = YOLOEVPSegPredictor if task == "segment" else YOLOEVPDetectPredictor
                pred = pred_cls()
                pred.setup_model(inner_model, verbose=False)
                pred.set_prompts(vp)
                return pred.get_vpe(img_bgr)
            except ImportError:
                pass
        if hasattr(model, "get_visual_pe"):
            return model.get_visual_pe(img_bgr, visual=vp)
        raise RuntimeError("Active YOLO model does not support visual prompt extraction")

    def stage_exemplar_pack_for_hydration(
        self,
        project_id: str | None,
        *,
        engine_id: str = "backend:yoloe-26",
        data_dir: Path | None = None,
    ) -> None:
        """Stages an active project exemplar pack without loading torch/weights eagerly at boot."""
        with self._lock:
            if not project_id:
                self._active_exemplar_pack_id = None
                self._active_exemplar_pack_engine = None
                self._active_exemplar_pack_bound_engine = None
                self._active_exemplar_pack_labels = ()
                self._active_exemplar_pack_thresholds = {}
                self._active_exemplar_pack_hash = None
                self._active_exemplar_pack_data_dir = data_dir
                self._pending_pack_hydration = False
                return
            self._active_exemplar_pack_id = str(project_id).strip().lower()
            self._active_exemplar_pack_engine = str(engine_id or "backend:yoloe-26")
            self._active_exemplar_pack_bound_engine = None
            self._active_exemplar_pack_data_dir = data_dir
            self._pending_pack_hydration = True

    def load_exemplar_pack(
        self,
        project_id: str | None,
        *,
        data_dir: Path | None = None,
        engine_id: str = "backend:yoloe-26",
        clear: bool = False,
        model_override: Any | None = None,
        weight_stem_override: str | None = None,
    ) -> dict[str, Any]:
        """Loads and binds a persistent multi-label visual exemplar pack for `project_id`.

        - Uses checkpoint-keyed `.npz` cache (`vpe_<weight_stem>.npz`) validated against `manifestHash`.
        - Re-extracts multi-frame VPEs via `torch.cat(..., dim=1)` transparently when switching
          checkpoints (`yoloe-26s` <-> `yoloe-26m`) or after manifest edits.
        - Strictly decoupled from global `open_vocab_prompts`.
        """
        from trainer.exemplar_packs import (
            exemplar_pack_dir,
            list_exemplars,
            load_cached_vpe,
            save_cached_vpe,
        )

        eff_engine = engine_id if engine_id in ("backend:yoloe-26", "backend:yoloe-26m") else "backend:yoloe-26"
        if clear or not project_id:
            with self._lock:
                self._active_exemplar_pack_id = None
                self._active_exemplar_pack_engine = None
                self._active_exemplar_pack_bound_engine = None
                self._active_exemplar_pack_labels = ()
                self._active_exemplar_pack_thresholds = {}
                self._active_exemplar_pack_hash = None
                self._pending_pack_hydration = False
                self._last_prompts_by_engine.clear()
                self._last_prompt_error = None
            return {"ok": True, "cleared": True, "engineId": eff_engine}

        pack = list_exemplars(project_id, data_dir)
        items = pack.get("items") or []
        manifest_hash = str(pack.get("manifestHash") or "")
        pid = str(pack.get("projectId") or project_id)
        pack_dir = exemplar_pack_dir(pid, data_dir)

        if not items:
            with self._lock:
                self._active_exemplar_pack_id = None
                self._active_exemplar_pack_engine = None
                self._active_exemplar_pack_bound_engine = None
                self._active_exemplar_pack_labels = ()
                self._active_exemplar_pack_thresholds = {}
                self._active_exemplar_pack_hash = None
                self._pending_pack_hydration = False
            return {"ok": True, "projectId": pid, "itemCount": 0, "cleared": True, "engineId": eff_engine}

        thresholds: dict[str, float] = {}
        ordered_labels: list[str] = []
        for it in items:
            lbl = str(it.get("label") or "").strip()
            if not lbl:
                continue
            if lbl not in ordered_labels:
                ordered_labels.append(lbl)
            th = max(0.08, min(0.95, float(it.get("threshold") or 0.30)))
            # If multiple exemplars share a label, honor the lower (more sensitive) threshold
            thresholds[lbl] = min(thresholds.get(lbl, th), th)

        # Fast-path: if the exact same pack + visual hash is already bound on this engine,
        # update per-object thresholds in memory without reloading VPEs or resetting ByteTrack!
        with self._lock:
            if (
                model_override is None
                and self._active_exemplar_pack_id == pid
                and self._active_exemplar_pack_bound_engine == eff_engine
                and self._active_exemplar_pack_hash == manifest_hash
                and not self._pending_pack_hydration
            ):
                self._active_exemplar_pack_thresholds = thresholds
                return {
                    "ok": True,
                    "projectId": pid,
                    "engineId": eff_engine,
                    "thresholdsOnly": True,
                    "cacheHit": True,
                    "labels": list(self._active_exemplar_pack_labels),
                    "itemCount": len(items),
                    "manifestHash": manifest_hash,
                }

        model = model_override
        weight_stem = weight_stem_override
        if model is None:
            weight_path = self._resolve_yoloe_weight(eff_engine)
            if weight_path is None:
                with self._lock:
                    self._active_exemplar_pack_id = pid
                    self._active_exemplar_pack_engine = eff_engine
                    self._active_exemplar_pack_bound_engine = None
                    self._active_exemplar_pack_labels = tuple(ordered_labels)
                    self._active_exemplar_pack_thresholds = thresholds
                    self._active_exemplar_pack_hash = manifest_hash
                    self._active_exemplar_pack_data_dir = data_dir
                    self._pending_pack_hydration = True
                return {
                    "ok": True,
                    "deferred": True,
                    "reason": "YOLOE weights not installed on disk",
                    "projectId": pid,
                    "engineId": eff_engine,
                    "labels": ordered_labels,
                    "itemCount": len(items),
                    "manifestHash": manifest_hash,
                }
            weight_stem = weight_path.stem
            model = self._ensure_ultralytics(eff_engine.split(":")[1], weight_path)
            if model is None:
                return {
                    "ok": False,
                    "error": "Ultralytics YOLOE unavailable",
                    "projectId": pid,
                    "engineId": eff_engine,
                }
        if not weight_stem:
            weight_stem = "yoloe-26m-seg" if eff_engine == "backend:yoloe-26m" else "yoloe-26s-seg"

        import cv2
        import numpy as np

        cache_hit = False
        cached = load_cached_vpe(pid, weight_stem, manifest_hash, data_dir)
        combined_vpe: Any = None
        final_labels: list[str] = list(ordered_labels)

        with self._lock:
            with _CWD_LOCK:
                prev_cwd = os.getcwd()
                try:
                    if self.models_dir.is_dir():
                        os.chdir(str(self.models_dir))

                    if cached is not None:
                        vpe_np, cached_labels = cached
                        cache_hit = True
                        final_labels = cached_labels
                        try:
                            import torch

                            combined_vpe = torch.from_numpy(vpe_np)
                        except Exception:
                            combined_vpe = vpe_np
                    elif hasattr(model, "get_visual_pe") or getattr(model, "model", None) is not None:
                        vpes_with_labels: list[tuple[str, Any]] = []
                        for it in items:
                            img_file = str(it.get("imageFile") or "")
                            ref_path = pack_dir / img_file
                            if not ref_path.is_file():
                                continue
                            ref_bgr = cv2.imread(str(ref_path), cv2.IMREAD_COLOR)
                            if ref_bgr is None or ref_bgr.size == 0:
                                continue
                            rh, rw = ref_bgr.shape[:2]
                            bb = it.get("bboxNorm") or {}
                            x1 = max(0.0, min(float(rw - 2), float(bb.get("x", 0.25)) * rw))
                            y1 = max(0.0, min(float(rh - 2), float(bb.get("y", 0.25)) * rh))
                            x2 = max(x1 + 4.0, min(float(rw - 1), (float(bb.get("x", 0.25)) + float(bb.get("w", 0.25))) * rw))
                            y2 = max(y1 + 4.0, min(float(rh - 1), (float(bb.get("y", 0.25)) + float(bb.get("h", 0.25))) * rh))
                            vp = {
                                "bboxes": np.array([[x1, y1, x2, y2]], dtype=np.float32),
                                "cls": np.array([0], dtype=np.int32),
                            }
                            vpe_i = self._extract_single_visual_pe(model, ref_bgr, vp)
                            vpes_with_labels.append((str(it.get("label") or "exemplar"), vpe_i))

                        if not vpes_with_labels:
                            return {
                                "ok": False,
                                "error": "No readable reference frames in exemplar pack",
                                "projectId": pid,
                                "engineId": eff_engine,
                            }
                        final_labels, combined_t, combined_np = self.combine_visual_pe_tensors(vpes_with_labels)
                        combined_vpe = combined_t if combined_t is not None else combined_np
                        save_cached_vpe(pid, weight_stem, manifest_hash, combined_np, final_labels, data_dir)

                    if hasattr(model, "set_classes"):
                        if combined_vpe is not None:
                            model.set_classes(final_labels, combined_vpe)
                        else:
                            model.set_classes(final_labels)
                        self._reset_ultralytics_tracker(model)
                        self._active_exemplar_pack_id = pid
                        self._active_exemplar_pack_engine = eff_engine
                        self._active_exemplar_pack_bound_engine = eff_engine
                        self._active_exemplar_pack_labels = tuple(final_labels)
                        self._active_exemplar_pack_thresholds = thresholds
                        self._active_exemplar_pack_hash = manifest_hash
                        self._active_exemplar_pack_data_dir = data_dir
                        self._pending_pack_hydration = False
                        self._last_prompts_by_engine[eff_engine] = tuple(final_labels)
                        self._last_prompt_error = None
                        return {
                            "ok": True,
                            "projectId": pid,
                            "engineId": eff_engine,
                            "weightStem": weight_stem,
                            "cacheHit": cache_hit,
                            "labels": final_labels,
                            "itemCount": len(items),
                            "manifestHash": manifest_hash,
                        }
                    return {
                        "ok": False,
                        "error": "Active YOLO model does not support visual prompts",
                        "projectId": pid,
                        "engineId": eff_engine,
                    }
                except Exception as exc:
                    self._last_prompt_error = f"{type(exc).__name__}: {exc}"
                    self._active_exemplar_pack_bound_engine = None
                    self._pending_pack_hydration = False
                    return {
                        "ok": False,
                        "error": self._last_prompt_error,
                        "projectId": pid,
                        "engineId": eff_engine,
                    }
                finally:
                    os.chdir(prev_cwd)

    def set_visual_exemplar(
        self,
        img_bgr: Any | None,
        bbox: dict[str, float] | None,
        label: str = "custom-object",
        *,
        clear: bool = False,
        engine_id: str = "backend:yoloe-26",
    ) -> dict[str, Any]:
        """Configures YOLOE-26 visual prompt exemplar from a user-drawn bounding box (or clears it)."""
        if clear:
            with self._lock:
                self._active_visual_exemplar = None
                self._last_prompts_by_engine.pop(engine_id, None)
            return {"ok": True, "cleared": True, "engineId": engine_id}

        if img_bgr is None or not bbox:
            return {"ok": False, "error": "Missing frame or bbox for visual exemplar", "engineId": engine_id}

        pt_candidates = (
            ("yoloe-26m-seg.pt", "yoloe-11m-seg.pt")
            if engine_id == "backend:yoloe-26m"
            else ("yoloe-26s-seg.pt", "yoloe-11s-seg.pt", "yoloe-v8s-seg.pt")
        )
        weight_path = next((self.models_dir / f for f in pt_candidates if (self.models_dir / f).is_file()), None)
        if weight_path is None:
            return {"ok": False, "error": "YOLOE weights not installed on disk", "engineId": engine_id}
        model = self._ensure_ultralytics(engine_id.split(":")[1], weight_path)
        if model is None:
            return {"ok": False, "error": "Ultralytics YOLOE unavailable", "engineId": engine_id}

        import numpy as np

        h, w = img_bgr.shape[:2]
        x1 = max(0.0, min(float(w - 2), float(bbox.get("x", 0.3)) * w))
        y1 = max(0.0, min(float(h - 2), float(bbox.get("y", 0.3)) * h))
        x2 = max(x1 + 4.0, min(float(w - 1), (float(bbox.get("x", 0.3)) + float(bbox.get("w", 0.2))) * w))
        y2 = max(y1 + 4.0, min(float(h - 1), (float(bbox.get("y", 0.3)) + float(bbox.get("h", 0.2))) * h))
        clean_label = (label or "exemplar").strip() or "exemplar"
        visual_prompts = {
            "bboxes": np.array([[x1, y1, x2, y2]], dtype=np.float32),
            "cls": np.array([0], dtype=np.int32),
        }
        with self._lock:
            with _CWD_LOCK:
                prev_cwd = os.getcwd()
                try:
                    os.chdir(str(self.models_dir))
                    if (hasattr(model, "get_visual_pe") or getattr(model, "model", None) is not None) and hasattr(model, "set_classes"):
                        vpe = self._extract_single_visual_pe(model, img_bgr, visual_prompts)
                        model.set_classes([clean_label], vpe)
                        self._reset_ultralytics_tracker(model)
                        self._active_visual_exemplar = clean_label
                        self._last_prompts_by_engine[engine_id] = (clean_label,)
                        self._last_prompt_error = None
                        return {"ok": True, "label": clean_label, "engineId": engine_id}
                    # Fallback to text-prompt class when Ultralytics version lacks get_visual_pe
                    if hasattr(model, "set_classes"):
                        model.set_classes([clean_label])
                        self._reset_ultralytics_tracker(model)
                        self._active_visual_exemplar = clean_label
                        self._last_prompts_by_engine[engine_id] = (clean_label,)
                        return {"ok": True, "label": clean_label, "mode": "text-fallback", "engineId": engine_id}
                    return {"ok": False, "error": "Active YOLO model does not support visual prompts", "engineId": engine_id}
                except Exception as exc:
                    self._last_prompt_error = f"{type(exc).__name__}: {exc}"
                    return {"ok": False, "error": self._last_prompt_error, "engineId": engine_id}
                finally:
                    os.chdir(prev_cwd)

    def run_objects(
        self,
        img_bgr: Any,
        engine_id: str,
        open_vocab_prompts: list[str] | None = None,
        *,
        conf: float = 0.32,
        imgsz: int = 512,
        device: str = "auto",
        return_masks: bool = False,
    ) -> list[dict[str, Any]] | None:
        """Runs YOLO26, YOLOE-26 (open-vocab + visual exemplar + demand-gated pixel masks), RF-DETR, or ONNX."""
        import cv2
        import numpy as np

        self._last_instance_masks = None
        h, w = img_bgr.shape[:2]
        eff_conf = max(0.08, min(0.92, float(conf)))
        eff_imgsz = max(256, min(896, int(imgsz)))
        eff_dev = self._resolve_device(device)
        self._last_conf_used = eff_conf
        self._last_imgsz_used = eff_imgsz
        self._last_device_used = eff_dev

        # 1. Try Ultralytics native YOLOE / YOLO26 when package & weights exist
        if engine_id in ("backend:yoloe-26", "backend:yoloe-26m", "backend:yolo26"):
            # Auto-hydrate or re-bind active project exemplar pack (e.g. after worker respawn or checkpoint switch!)
            if (
                engine_id in ("backend:yoloe-26", "backend:yoloe-26m")
                and self._active_exemplar_pack_id is not None
                and (
                    self._pending_pack_hydration
                    or self._active_exemplar_pack_bound_engine != engine_id
                )
            ):
                self.load_exemplar_pack(
                    self._active_exemplar_pack_id,
                    data_dir=self._active_exemplar_pack_data_dir,
                    engine_id=engine_id,
                )

            pt_candidates = (
                ("yoloe-26m-seg.pt", "yoloe-11m-seg.pt")
                if engine_id == "backend:yoloe-26m"
                else ("yoloe-26s-seg.pt", "yoloe-11s-seg.pt", "yoloe-v8s-seg.pt")
                if engine_id == "backend:yoloe-26"
                else ("yolo26n.pt", "yolo11n.pt", "yolov8n.pt")
            )
            for fname in pt_candidates:
                wp = self.models_dir / fname
                if wp.is_file():
                    model = self._ensure_ultralytics(engine_id.split(":")[1], wp)
                    if model is not None:
                        pack_bound = bool(
                            engine_id in ("backend:yoloe-26", "backend:yoloe-26m")
                            and self._active_exemplar_pack_id is not None
                            and self._active_exemplar_pack_bound_engine == engine_id
                            and not self._pending_pack_hydration
                        )
                        # CRITICAL: When a persistent project exemplar pack is bound, global
                        # `open_vocab_prompts` edits MUST NOT overwrite or wipe the pack!
                        if (
                            engine_id in ("backend:yoloe-26", "backend:yoloe-26m")
                            and not pack_bound
                            and open_vocab_prompts
                        ):
                            ptup = tuple(p.strip() for p in open_vocab_prompts if p.strip())
                            if ptup:
                                # Editing text prompts cleanly supersedes single-shot Sandbox visual exemplar
                                if self._active_visual_exemplar is not None and ptup != self._last_text_prompts_seen:
                                    self._active_visual_exemplar = None
                                self._last_text_prompts_seen = ptup
                                prev_applied = self._last_prompts_by_engine.get(engine_id, ())
                                if (
                                    self._active_visual_exemplar is None
                                    and ptup != prev_applied
                                    and hasattr(model, "set_classes")
                                ):
                                    with self._lock:
                                        if ptup != self._last_prompts_by_engine.get(engine_id, ()):
                                            with _CWD_LOCK:
                                                prev_cwd = os.getcwd()
                                                t_enc = time.perf_counter()
                                                try:
                                                    os.chdir(str(self.models_dir))
                                                    names_list = list(ptup)
                                                    if hasattr(model, "get_text_pe"):
                                                        text_pe = model.get_text_pe(names_list)
                                                        model.set_classes(names_list, text_pe)
                                                    else:
                                                        model.set_classes(names_list)
                                                    self._reset_ultralytics_tracker(model)
                                                    self._last_prompts_by_engine[engine_id] = ptup
                                                    self._last_prompt_encode_ms = round((time.perf_counter() - t_enc) * 1000.0, 1)
                                                    self._last_prompt_error = None
                                                except Exception as exc:
                                                    self._last_prompt_error = f"{type(exc).__name__}: {exc}"
                                                finally:
                                                    os.chdir(prev_cwd)
                        infer_conf = eff_conf
                        if pack_bound and self._active_exemplar_pack_thresholds:
                            infer_conf = min(eff_conf, min(self._active_exemplar_pack_thresholds.values()))

                        def _infer_ultralytics(dev_name: str) -> Any:
                            try:
                                if hasattr(model, "track"):
                                    return model.track(
                                        img_bgr,
                                        persist=True,
                                        imgsz=eff_imgsz,
                                        conf=infer_conf,
                                        device=dev_name,
                                        verbose=False,
                                    )
                            except Exception:
                                pass
                            return model.predict(
                                img_bgr,
                                imgsz=eff_imgsz,
                                conf=infer_conf,
                                device=dev_name,
                                verbose=False,
                            )

                        try:
                            res = _infer_ultralytics(eff_dev)
                        except Exception:
                            eff_dev = "cpu"
                            self._last_device_used = "cpu"
                            res = _infer_ultralytics("cpu")

                        objs: list[dict[str, Any]] = []
                        mw, mh = 64, 36
                        id_map = np.zeros((mh, mw), dtype=np.uint8) if return_masks else None
                        alpha_map = np.zeros((mh, mw), dtype=np.uint8) if return_masks else None
                        mask_entries: list[dict[str, Any]] = []
                        raw_masks = getattr(res[0], "masks", None) if (res and len(res) > 0) else None
                        masks_data = getattr(raw_masks, "data", None) if raw_masks is not None else None

                        if res and len(res) > 0 and res[0].boxes is not None:
                            names = res[0].names or {}
                            for bi, box in enumerate(res[0].boxes):
                                x1, y1, x2, y2 = [float(v) for v in box.xyxy[0].tolist()]
                                cls_id = int(box.cls[0].item())
                                score = float(box.conf[0].item())
                                label = str(names.get(cls_id, COCO_80[cls_id] if cls_id < len(COCO_80) else f"obj-{cls_id}"))
                                # Per-object threshold filtering BEFORE capping at 24 objects!
                                if pack_bound:
                                    req_th = self._active_exemplar_pack_thresholds.get(label, eff_conf)
                                    if score < req_th:
                                        continue
                                if len(objs) >= 24:
                                    break
                                trk_box_id = getattr(box, "id", None)
                                stable_tid = (
                                    f"trk-{int(trk_box_id[0].item())}"
                                    if trk_box_id is not None and len(trk_box_id) > 0
                                    else f"obj-{cls_id}-{bi}"
                                )
                                bbox_norm = {
                                    "x": round(max(0.0, x1 / max(1.0, float(w))), 4),
                                    "y": round(max(0.0, y1 / max(1.0, float(h))), 4),
                                    "w": round(max(0.01, (x2 - x1) / max(1.0, float(w))), 4),
                                    "h": round(max(0.01, (y2 - y1) / max(1.0, float(h))), 4),
                                }
                                inst_mask_id: int | None = None
                                if return_masks and masks_data is not None and bi < len(masks_data) and id_map is not None and alpha_map is not None:
                                    try:
                                        m_np = masks_data[bi].detach().cpu().numpy().astype(np.float32)
                                        m_small = cv2.resize(m_np, (mw, mh), interpolation=cv2.INTER_AREA)
                                        m_u8 = np.clip(np.round(m_small * 255.0), 0, 255).astype(np.uint8)
                                        fg_bool = m_u8 >= 110
                                        cov = float(np.count_nonzero(fg_bool)) / float(mw * mh)
                                        if cov > 0.002:
                                            inst_mask_id = bi + 1
                                            id_map[fg_bool] = inst_mask_id
                                            alpha_map = np.maximum(alpha_map, m_u8)
                                            mask_entries.append(
                                                {
                                                    "instanceId": inst_mask_id,
                                                    "kind": "person" if label.lower() == "person" else "object",
                                                    "objectTrackId": stable_tid,
                                                    "label": label,
                                                    "bbox": bbox_norm,
                                                    "coverage": round(cov, 4),
                                                }
                                            )
                                    except Exception:
                                        inst_mask_id = None

                                prompt_src = (
                                    "visual-exemplar"
                                    if (pack_bound or self._active_visual_exemplar is not None)
                                    else "text-prompt"
                                    if engine_id in ("backend:yoloe-26", "backend:yoloe-26m")
                                    else "closed-set"
                                )
                                obj_entry: dict[str, Any] = {
                                    "trackId": stable_tid,
                                    "label": label,
                                    "score": round(score, 3),
                                    "bbox": bbox_norm,
                                    "instanceMaskId": inst_mask_id,
                                    "promptSource": prompt_src,
                                    "engineId": engine_id,
                                }
                                if pack_bound and self._active_exemplar_pack_id is not None:
                                    obj_entry["exemplarPackId"] = self._active_exemplar_pack_id
                                objs.append(obj_entry)
                        if return_masks and mask_entries and id_map is not None and alpha_map is not None:
                            self._last_instance_masks = {
                                "width": mw,
                                "height": mh,
                                "idMapBase64": base64.b64encode(id_map.tobytes()).decode("ascii"),
                                "alphaBase64": base64.b64encode(alpha_map.tobytes()).decode("ascii"),
                                "instances": mask_entries,
                                "engineId": engine_id,
                            }
                        return objs

        # 2. Try standalone ONNX end-to-end detector (yolo26n.onnx / rf-detr-nano.onnx / dfine.onnx)
        onnx_file = (
            "rf-detr-nano.onnx"
            if engine_id == "backend:rf-detr"
            else "dfine-seg.onnx"
            if engine_id == "backend:dfine-seg"
            else "yoloe-26s.onnx"
            if engine_id == "backend:yoloe-26"
            else "yolo26n.onnx"
        )
        sess = self._get_ort(onnx_file)
        if sess is None:
            return None

        inp = sess.get_inputs()[0]
        side = int(inp.shape[2]) if len(inp.shape) == 4 and isinstance(inp.shape[2], int) and inp.shape[2] >= 320 else 640
        rgb = cv2.cvtColor(cv2.resize(img_bgr, (side, side)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        tensor = np.transpose(rgb, (2, 0, 1))[None, ...]
        outs = sess.run(None, {inp.name: tensor})
        raw = np.squeeze(outs[0])
        objs_out: list[dict[str, Any]] = []
        # End-to-end NMS-free YOLO26 format: [N, 6] => [x1, y1, x2, y2, score, cls]
        if raw.ndim == 2 and raw.shape[-1] == 6:
            for bi, row in enumerate(raw[:24]):
                sc = float(row[4])
                if sc < 0.32:
                    continue
                x1, y1, x2, y2 = [float(v) / float(side) for v in row[:4]]
                cid = int(row[5])
                lbl = COCO_80[cid] if 0 <= cid < len(COCO_80) else f"class-{cid}"
                objs_out.append(
                    {
                        "trackId": f"onnx-{cid}-{bi}",
                        "label": lbl,
                        "score": round(sc, 3),
                        "bbox": {
                            "x": round(max(0.0, x1), 4),
                            "y": round(max(0.0, y1), 4),
                            "w": round(max(0.01, x2 - x1), 4),
                            "h": round(max(0.01, y2 - y1), 4),
                        },
                        "promptSource": "closed-set",
                        "engineId": engine_id,
                    }
                )
        return objs_out

    def unload(self) -> None:
        with self._lock:
            self._yolo_models.clear()
            self._ort_sessions.clear()
            self._last_prompts_by_engine.clear()
            self._last_text_prompts_seen = ()
            self._active_visual_exemplar = None
            # Keep `_active_exemplar_pack_id` staged so next `run_objects` after idle unload re-hydrates from `.npz`!
            self._active_exemplar_pack_bound_engine = None
            if self._active_exemplar_pack_id is not None:
                self._pending_pack_hydration = True
