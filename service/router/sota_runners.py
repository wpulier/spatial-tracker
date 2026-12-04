"""Unified SOTA Runner Pool facade composing all 7 modular domain runners.

Preserves 100% backward compatibility with existing callers while cleanly delegating
each perception domain to its dedicated module under `router/runners/`.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from router.runners.acoustic_speech_runner import AcousticSpeechRunner
from router.runners.action_runner import SkeletonActionRunner
from router.runners.bio_affect_optics_runner import BioAffectOpticsRunner
from router.runners.depth_runner import DepthRunner
from router.runners.face_gaze_hands_runner import FaceGazeHandsRunner
from router.runners.geometry_motion_runner import GeometryMotionRunner
from router.runners.grounding_runner import GroundingRunner
from router.runners.hmr_smplx_runner import HmrSmplxRunner
from router.runners.mocap_runner import MocapRunner
from router.runners.objects_hoi_runner import ObjectsHoiRunner
from router.runners.point_track_runner import PointTrackRunner
from router.runners.scene3d_runner import Scene3DRunner
from router.runners.segmentation_runner import SegmentationRunner
from router.runners.vlm_audio_runner import VlmAudioRunner


class SotaRunnerPool:
    """Thread-safe pool of lazily initialized local SOTA inference runners."""

    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self.depth = DepthRunner(models_dir)
        self.mocap = MocapRunner(models_dir)
        self.hmr = HmrSmplxRunner(models_dir)
        self.actions = SkeletonActionRunner(models_dir)
        self.segmentation = SegmentationRunner(models_dir)
        self.objects = ObjectsHoiRunner(models_dir)
        self.face_gaze = FaceGazeHandsRunner(models_dir)
        self.geometry = GeometryMotionRunner(models_dir)
        self.vlm_audio = VlmAudioRunner(models_dir)
        self.acoustic_speech = AcousticSpeechRunner(models_dir)
        self.grounding = GroundingRunner(models_dir)
        self.point_track = PointTrackRunner(models_dir)
        self.scene3d = Scene3DRunner(models_dir, self.depth)
        self.bio_optics = BioAffectOpticsRunner(models_dir)

    @staticmethod
    def decode_bgr(jpeg_bytes: bytes, mirror_x: bool) -> Any:
        import cv2
        import numpy as np

        arr = np.frombuffer(jpeg_bytes, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None:
            return None
        if mirror_x:
            img = cv2.flip(img, 1)
        return img

    def run_rtmw3d(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        max_people: int = 6,
        *,
        img_bgr: Any = None,
        mode: str = "balanced",
        device: str = "auto",
        operator_bbox_norm: dict[str, float] | None = None,
    ) -> dict[str, Any] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.mocap.run_rtmw3d_multi(
                img,
                max_people=max_people,
                mode=mode,
                device=device,
                mirror_x=mirror_x,
                operator_bbox_norm=operator_bbox_norm,
            )
            if img is not None
            else None
        )

    def run_rtmo(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        max_people: int = 8,
        *,
        img_bgr: Any = None,
        mode: str = "lightweight",
        device: str = "auto",
    ) -> dict[str, Any] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.mocap.run_rtmo_multi(img, max_people=max_people, mode=mode, device=device, mirror_x=mirror_x)
            if img is not None
            else None
        )

    def run_pear_smplx(self, jpeg_bytes: bytes, mirror_x: bool, *, img_bgr: Any = None, device: str = "auto") -> dict[str, Any] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return self.hmr.run_pear_smplx(img, device=device, mirror_x=mirror_x) if img is not None else None

    def run_nlf_smplx(self, jpeg_bytes: bytes, mirror_x: bool, *, img_bgr: Any = None, device: str = "auto") -> dict[str, Any] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return self.hmr.run_nlf_smplx(img, device=device, mirror_x=mirror_x) if img is not None else None

    def run_sat_hmr(self, jpeg_bytes: bytes, mirror_x: bool, *, img_bgr: Any = None, device: str = "auto") -> dict[str, Any] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return self.hmr.run_sat_hmr(img, device=device, mirror_x=mirror_x) if img is not None else None

    def run_wilor_hands(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        *,
        img_bgr: Any = None,
        hand_rois: list[dict[str, Any]] | None = None,
        max_hands: int = 2,
        device: str = "auto",
    ) -> dict[str, Any] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.hmr.run_wilor_hands(
                img,
                hand_rois=hand_rois,
                max_hands=max_hands,
                device=device,
                mirrored=mirror_x,
            )
            if img is not None
            else None
        )

    def run_hamba_hands(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        *,
        img_bgr: Any = None,
        hand_rois: list[dict[str, Any]] | None = None,
        max_hands: int = 2,
        device: str = "auto",
    ) -> dict[str, Any] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.hmr.run_hamba_hands(
                img,
                hand_rois=hand_rois,
                max_hands=max_hands,
                device=device,
                mirrored=mirror_x,
            )
            if img is not None
            else None
        )

    def run_onnx_depth(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        engine_id: str,
        *,
        img_bgr: Any = None,
        temporal_alpha: float = 0.42,
        near_percentile: float = 2.0,
        far_percentile: float = 98.0,
        input_size: int | None = None,
        include_normals: bool = False,
        emit_binary: bool = False,
    ) -> dict[str, Any] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.depth.run_depth(
                img,
                engine_id,
                temporal_alpha=temporal_alpha,
                near_percentile=near_percentile,
                far_percentile=far_percentile,
                input_size=input_size,
                include_normals=include_normals,
                emit_binary=emit_binary,
            )
            if img is not None
            else None
        )

    def run_onnx_gaze(
        self, jpeg_bytes: bytes, mirror_x: bool, engine_id: str, face_hint: dict[str, Any] | None = None, *, img_bgr: Any = None
    ) -> dict[str, Any] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return self.face_gaze.run_onnx_gaze(img, engine_id, face_hint) if img is not None else None

    def run_insightface(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        *,
        img_bgr: Any = None,
        include_dense_landmarks: bool = False,
    ) -> list[dict[str, Any]] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.face_gaze.run_insightface_reid(img, include_dense_landmarks=include_dense_landmarks)
            if img is not None
            else None
        )

    def run_mediapipe_hands(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        *,
        img_bgr: Any = None,
        max_hands: int = 2,
        min_conf: float = 0.5,
    ) -> list[dict[str, Any]] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.face_gaze.run_mediapipe_hands(
                img,
                max_hands=max_hands,
                min_conf=min_conf,
                mirrored=mirror_x,
            )
            if img is not None
            else None
        )

    def run_matting(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        engine_id: str,
        *,
        img_bgr: Any = None,
        rvm_downsample: float = 0.5,
        include_fgr: bool = False,
        emit_binary: bool = False,
    ) -> dict[str, Any] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        if img is None:
            return None
        if engine_id == "backend:birefnet-lite":
            return self.segmentation.run_birefnet(img)
        return self.segmentation.run_rvm(
            img,
            downsample_ratio=rvm_downsample,
            include_fgr=include_fgr,
            emit_binary=emit_binary,
        )

    def run_sapiens_parts(self, jpeg_bytes: bytes, mirror_x: bool, *, img_bgr: Any = None) -> dict[str, Any] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return self.segmentation.run_sapiens_parts(img) if img is not None else None

    def run_apriltag_aruco(
        self, jpeg_bytes: bytes, mirror_x: bool, *, img_bgr: Any = None, tag_size_m: float = 0.12
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return self.objects.run_apriltag_aruco(img, tag_size_m=tag_size_m) if img is not None else ([], [])

    def run_objects(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        engine_id: str,
        prompts: list[str] | None = None,
        *,
        img_bgr: Any = None,
        conf: float = 0.32,
        imgsz: int = 512,
        device: str = "auto",
        return_masks: bool = False,
    ) -> list[dict[str, Any]] | None:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.objects.run_objects(
                img,
                engine_id,
                prompts,
                conf=conf,
                imgsz=imgsz,
                device=device,
                return_masks=return_masks,
            )
            if img is not None
            else None
        )

    def run_canny_hough(
        self, jpeg_bytes: bytes, mirror_x: bool, edge_threshold: int, *, img_bgr: Any = None, min_line_length: int = 18
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.geometry.run_canny_hough(img, edge_threshold, min_line_length=min_line_length)
            if img is not None
            else (None, [])
        )

    def run_elsed_lines(
        self, jpeg_bytes: bytes, mirror_x: bool, edge_threshold: int, *, img_bgr: Any = None, min_line_length: int = 18
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.geometry.run_elsed_lines(img, edge_threshold, min_line_length=min_line_length)
            if img is not None
            else (None, [])
        )

    def run_mlsd_lines(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        *,
        img_bgr: Any = None,
        score_threshold: float = 0.22,
        min_line_length: int = 18,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.geometry.run_mlsd_lines(
                img, score_threshold=score_threshold, min_line_length=min_line_length
            )
            if img is not None
            else (None, [])
        )

    def run_teed_edges(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        edge_threshold: int = 44,
        *,
        img_bgr: Any = None,
        min_line_length: int = 18,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]], list[dict[str, Any]]]:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.geometry.run_teed_edges(
                img, edge_threshold=edge_threshold, min_line_length=min_line_length
            )
            if img is not None
            else (None, [], [])
        )

    def run_deeplsd_lines(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        *,
        img_bgr: Any = None,
        min_line_length: int = 18,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.geometry.run_deeplsd_lines(img, min_line_length=min_line_length)
            if img is not None
            else (None, [])
        )

    def run_optical_flow_and_points(
        self,
        jpeg_bytes: bytes,
        mirror_x: bool,
        engine_id: str = "backend:opencv-flow-lk",
        *,
        img_bgr: Any = None,
        max_points: int = 20,
        include_physics: bool = False,
        emit_binary: bool = False,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        img = img_bgr if img_bgr is not None else self.decode_bgr(jpeg_bytes, mirror_x)
        return (
            self.geometry.run_optical_flow_and_points(
                img,
                engine_id=engine_id,
                max_points=max_points,
                include_physics=include_physics,
                emit_binary=emit_binary,
            )
            if img is not None
            else (None, [])
        )

    def unload_category(self, category: str) -> None:
        if category == "depth":
            self.depth.unload()
        elif category == "pose":
            self.mocap.unload()
            self.hmr.unload()
            self.actions.unload()
        elif category == "segmentation":
            self.segmentation.unload()
        elif category == "objects":
            self.objects.unload()
        elif category in ("face", "hands"):
            self.face_gaze.unload()
        elif category in ("motion", "geometry"):
            self.geometry.unload()
        elif category in ("semantics", "audio"):
            self.vlm_audio.unload()

    def unload_all(self) -> None:
        for runner in (
            self.depth,
            self.mocap,
            self.hmr,
            self.actions,
            self.segmentation,
            self.objects,
            self.face_gaze,
            self.geometry,
            self.vlm_audio,
        ):
            runner.unload()
