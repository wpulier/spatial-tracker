"""Pluggable 12-Domain+ Real-Time Spatial Perception Router for service.

Delegates model catalog, availability probing, single-IPC Apple Vision ANE batching,
inference execution, honest routingStatus reporting, custom model/category registration,
and idle model unloading to `BackendPluginRegistry` (`router/plugin_registry.py`).

Works cleanly with Python 3 stdlib only (0 pip installs required), auto-probing optional
native Apple Vision Swift worker + OpenCV/ONNX/rtmlib/MLX/Ultralytics plugins.
"""
from __future__ import annotations

import base64
from collections import deque
import importlib.util
import json
import math
import os
from pathlib import Path
import queue
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any

from router.builtin_plugins import register_builtin_plugins
from router.field_codec import STFD_MAGIC, pack_stfd_packet, strip_dense_base64, unpack_stfd_packet
from router.hand_geometry import enrich_hands_list
from router.hub_logs import get_hub_logs
from router.manifest_loader import MANIFEST_MODALITIES
from router.ml_supervisor import MlWorkerError, MlWorkerSupervisor
from router.osc_publisher import OscPublisher
from router.plugin_registry import BackendPluginRegistry, InferContext, ModelRunnerPlugin
from router.preprocess import DarkRoomPreprocessor
from router.runners.geometry_motion_runner import _compute_flow_physics
from router.scene_graph import MultiSubjectSceneGraph
from router.sota_runners import SotaRunnerPool

SERVICE_ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = SERVICE_ROOT / "models"
APPLE_VISION_BIN = SERVICE_ROOT / "native" / "apple-vision-worker" / "apple-vision-worker"
LEGACY_LOCAL_DATA_DIR = SERVICE_ROOT.parent.parent / ".local-data"
PROJECT_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")


def _normalize_js_json(value: Any) -> Any:
    """Normalizes Python values to match JS `JSON.stringify` (e.g. `1.0` -> `1`)."""
    if isinstance(value, bool) or value is None or isinstance(value, str):
        return value
    if isinstance(value, float):
        if math.isfinite(value) and value.is_integer():
            return int(value)
        return value
    if isinstance(value, list):
        return [_normalize_js_json(item) for item in value]
    if isinstance(value, dict):
        return {str(k): _normalize_js_json(v) for k, v in value.items()}
    return value


def compute_project_defaults_hash(defaults: dict[str, Any]) -> str:
    """Deterministic FNV-1a content fingerprint matching TS `computeProjectDefaultsHash()` 1:1."""
    rest = {str(k): v for k, v in defaults.items() if k != "bundledHash"}
    serialized = json.dumps(
        _normalize_js_json(rest),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    raw_u16 = serialized.encode("utf-16-le")
    h = 0x811C9DC5
    for i in range(0, len(raw_u16), 2):
        code_unit = raw_u16[i] | (raw_u16[i + 1] << 8)
        h ^= code_unit
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"fnv1a-{h:08x}"


def _clean_production_models(raw: Any) -> dict[str, str | None]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, str | None] = {}
    for k, v in raw.items():
        if not isinstance(k, str) or not k.strip():
            continue
        ck = k.strip()
        if v is None:
            out[ck] = None
        elif isinstance(v, str) and v.strip():
            out[ck] = v.strip()
    return out


def _clean_model_params_map(raw: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for k, v in raw.items():
        if isinstance(k, str) and k.strip() and isinstance(v, dict) and v:
            out[k.strip()] = dict(v)
    return out


def _is_backend_executable_engine_id(eng_id: str) -> bool:
    return bool(eng_id) and eng_id.startswith(
        ("backend:", "custom-detector:", "custom-fewshot:", "custom-temporal:")
    )

_JPEG_SOF_MARKERS = frozenset({
    0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
    0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF,
})


def _probe_image_dimensions(img_bytes: bytes) -> tuple[int, int] | None:
    """Zero-decode (width, height) header reader for JPEG & PNG so portrait/landscape aspect ratios stay exact."""
    n = len(img_bytes)
    if n < 24:
        return None
    # PNG IHDR
    if img_bytes[:8] == b"\x89PNG\r\n\x1a\n" and img_bytes[12:16] == b"IHDR":
        w, h = struct.unpack(">II", img_bytes[16:24])
        return (int(w), int(h)) if (w > 0 and h > 0) else None
    # JPEG SOF marker scan
    if img_bytes[0] == 0xFF and img_bytes[1] == 0xD8:
        i = 2
        while i + 3 < n:
            if img_bytes[i] != 0xFF:
                i += 1
                continue
            while i < n and img_bytes[i] == 0xFF:
                i += 1
            if i >= n:
                break
            marker = img_bytes[i]
            i += 1
            if marker in (0xD8, 0x01) or (0xD0 <= marker <= 0xD7):
                continue
            if marker in (0xD9, 0xDA):
                break
            if i + 2 > n:
                break
            seg_len = struct.unpack(">H", img_bytes[i : i + 2])[0]
            if seg_len < 2 or i + seg_len > n:
                break
            if marker in _JPEG_SOF_MARKERS and seg_len >= 7:
                h, w = struct.unpack(">HH", img_bytes[i + 3 : i + 7])
                return (int(w), int(h)) if (w > 0 and h > 0) else None
            i += seg_len
    return None


def resolve_tracker_data_dir() -> Path:
    """Machine-wide data directory (`~/.spatial-tracker` by default, or `SPATIAL_TRACKER_DATA_DIR`).

    Keeps Spatial Tracker state independent of any single host repository on disk.
    """
    override = os.environ.get("SPATIAL_TRACKER_DATA_DIR", "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".spatial-tracker"


def _migrate_legacy_file_if_needed(target: Path, legacy_filename: str) -> None:
    """One-time non-destructive migration from legacy repo `.local-data/` into `~/.spatial-tracker/`."""
    if target.is_file():
        return
    if os.environ.get("SPATIAL_TRACKER_DATA_DIR", "").strip():
        return
    legacy = LEGACY_LOCAL_DATA_DIR / legacy_filename
    if not legacy.is_file():
        return
    try:
        if legacy.resolve() == target.resolve():
            return
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(legacy, target)
    except OSError:
        pass


DEFAULT_PROFILES_FILE = resolve_tracker_data_dir() / "tracker-profiles.json"
DEFAULT_DEFAULTS_FILE = resolve_tracker_data_dir() / "tracker-defaults.json"
DEFAULT_STAGE_CALIBRATION_FILE = resolve_tracker_data_dir() / "tracker-stage-calibration.json"
DEFAULT_PROJECTS_FILE = resolve_tracker_data_dir() / "tracker-projects.json"

MODALITIES = MANIFEST_MODALITIES


def _has_module(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def _pipe_stderr_to_hub_logs(proc: subprocess.Popen[Any], source: str, event: str = "stderr") -> None:
    """Drain a subprocess stderr stream in a daemon thread into the bounded HubLogRing."""
    stream = proc.stderr
    if stream is None:
        return

    def _drain() -> None:
        try:
            for raw_line in stream:
                if isinstance(raw_line, (bytes, bytearray)):
                    line = raw_line.decode("utf-8", errors="replace").strip()
                else:
                    line = str(raw_line).strip()
                if line:
                    get_hub_logs().record("warn", source, event, line)
        except Exception:
            pass

    threading.Thread(
        target=_drain,
        daemon=True,
        name=f"{source}-stderr-{proc.pid}",
    ).start()


def _read_exact(stream: Any, n: int) -> bytes:
    """Read exactly `n` bytes from a binary stream, returning shorter only on EOF."""
    chunks: list[bytes] = []
    remaining = n
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


class _AppleVisionBridge:
    """Persistent stdin/stdout wrapper around compiled Swift Apple Vision ANE + CoreML worker.

    Launches with `--binary-stdout` so high-res GPU planes (`256x144` `r16u` depth,
    `256x144` `rgb8` normals, `384x216` `r8` person/foreground alpha, `128x72` `rg16f` flow)
    return over `STFD/1` framing with zero base64 overhead, while transparently falling back
    to legacy JSON-lines stdout if an older un-recompiled binary answers with `{...}`.
    """

    def __init__(self, binary_path: Path, models_dir: Path) -> None:
        self.binary_path = binary_path
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[bytes] | None = None

    def available(self) -> bool:
        return self.binary_path.is_file() and os.access(self.binary_path, os.X_OK)

    def _ensure_started(self) -> subprocess.Popen[bytes] | None:
        if not self.available():
            return None
        if self._proc is None or self._proc.poll() is not None:
            self._proc = subprocess.Popen(
                [str(self.binary_path), "--binary-stdout"],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=False,
                bufsize=0,
            )
            _pipe_stderr_to_hub_logs(self._proc, "ane", "ane_stderr")
            get_hub_logs().record(
                "info",
                "ane",
                "ane_spawn",
                f"Started Apple Vision ANE worker (pid={self._proc.pid}, binary-stdout)",
            )
        return self._proc

    def infer(
        self,
        jpeg_bytes: bytes,
        tasks: list[str],
        mirror_x: bool,
        *,
        max_hands: int | None = None,
        ocr_level: str | None = None,
        ocr_lang_correction: bool | None = None,
        seg_quality: str | None = None,
        track_seed: dict[str, float] | None = None,
        track_clear: bool = False,
        requested_signals: list[str] | None = None,
        depth_temporal_alpha: float | None = None,
        depth_near_percentile: float | None = None,
        depth_far_percentile: float | None = None,
        field_profile: str = "legacy",
        custom_detector_path: str | None = None,
        custom_detector_id: str | None = None,
        custom_detector_conf: float | None = None,
        custom_detector_labels: list[str] | None = None,
    ) -> dict[str, Any] | None:
        with self._lock:
            proc = self._ensure_started()
            if not proc or not proc.stdin or not proc.stdout:
                return None
            payload: dict[str, Any] = {
                "jpegBase64": base64.b64encode(jpeg_bytes).decode("ascii"),
                "tasks": tasks,
                "mirrorX": mirror_x,
                "modelsDir": str(self.models_dir),
                "fieldProfile": str(field_profile or "legacy"),
                "binaryMode": True,
            }
            if max_hands is not None:
                payload["maxHands"] = int(max(1, min(6, max_hands)))
            if ocr_level:
                payload["ocrLevel"] = str(ocr_level)
            if ocr_lang_correction is not None:
                payload["ocrLangCorrection"] = bool(ocr_lang_correction)
            if seg_quality:
                payload["segQuality"] = str(seg_quality)
            if track_seed is not None:
                payload["trackSeed"] = track_seed
            if track_clear:
                payload["trackClear"] = True
            if requested_signals:
                payload["requestedSignals"] = list(requested_signals)
            if depth_temporal_alpha is not None:
                payload["depthTemporalAlpha"] = float(depth_temporal_alpha)
            if depth_near_percentile is not None:
                payload["depthNearPercentile"] = float(depth_near_percentile)
            if depth_far_percentile is not None:
                payload["depthFarPercentile"] = float(depth_far_percentile)
            if custom_detector_path:
                payload["customDetectorPath"] = str(custom_detector_path)
            if custom_detector_id:
                payload["customDetectorId"] = str(custom_detector_id)
            if custom_detector_conf is not None:
                payload["customDetectorConf"] = float(custom_detector_conf)
            if custom_detector_labels:
                payload["customDetectorLabels"] = [str(x) for x in custom_detector_labels]
            req_bytes = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
            try:
                proc.stdin.write(req_bytes)
                proc.stdin.flush()
                lead = _read_exact(proc.stdout, 4)
                if len(lead) < 4:
                    get_hub_logs().record("warn", "ane", "ane_eof", "Apple Vision ANE worker closed stdout unexpectedly")
                    return None
                if lead == STFD_MAGIC:
                    lens = _read_exact(proc.stdout, 8)
                    if len(lens) < 8:
                        get_hub_logs().record("warn", "ane", "ane_eof", "Apple Vision ANE STFD prefix truncated")
                        return None
                    header_len, payload_len = struct.unpack(">II", lens)
                    body = _read_exact(proc.stdout, header_len + payload_len)
                    if len(body) < header_len + payload_len:
                        get_hub_logs().record("warn", "ane", "ane_eof", "Apple Vision ANE STFD body truncated")
                        return None
                    header, planes = unpack_stfd_packet(lead + lens + body)
                    patch_obj = header.get("patch")
                    if not isinstance(patch_obj, dict):
                        return None
                    if planes:
                        patch_obj["_binaryPlanes"] = planes
                    return patch_obj
                # Legacy JSON-lines fallback (e.g. un-recompiled binary)
                rest = proc.stdout.readline()
                line_bytes = lead + (rest or b"")
                parsed = json.loads(line_bytes.decode("utf-8"))
                return parsed if isinstance(parsed, dict) else None
            except Exception as exc:
                get_hub_logs().record(
                    "error",
                    "ane",
                    "ane_infer_error",
                    f"Apple Vision ANE bridge error: {type(exc).__name__}: {exc}",
                )
                self.stop()
                return None

    def stop(self) -> None:
        if self._proc is not None:
            proc = self._proc
            self._proc = None
            for action in (
                lambda: proc.stdin.close() if proc.stdin else None,
                lambda: (proc.terminate(), proc.wait(timeout=1.0)),
                lambda: proc.stdout.close() if proc.stdout else None,
                lambda: proc.stderr.close() if proc.stderr else None,
            ):
                try:
                    action()
                except Exception:
                    pass


class _NativeAneCameraBridge:
    """Runs `apple-vision-worker --camera` for locked 60 FPS macOS AVFoundation -> ANE tracking."""

    def __init__(self, binary_path: Path, models_dir: Path, on_frame_cb, on_preview_jpeg_cb=None) -> None:
        self.binary_path = binary_path
        self.models_dir = models_dir
        self._on_frame_cb = on_frame_cb
        self._on_preview_jpeg_cb = on_preview_jpeg_cb
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None
        self._thread: threading.Thread | None = None
        self.active = False
        self.device_name: str | None = None
        self.last_error: str | None = None
        self.requested_signals: set[str] = set()

    def available(self) -> bool:
        return self.binary_path.is_file() and os.access(self.binary_path, os.X_OK)

    def start(
        self,
        tasks: list[str] | None = None,
        mirror_x: bool = True,
        requested_signals: list[str] | None = None,
        max_hands: int | None = None,
    ) -> dict[str, Any]:
        if not self.available():
            self.last_error = "Apple Vision ANE binary not compiled (run make setup-apple)."
            return {"ok": False, "active": False, "error": self.last_error}
        with self._lock:
            self.stop_unlocked()
            req_tasks = tasks or ["hands", "face", "body3d", "person-instances"]
            cmd = [
                str(self.binary_path),
                "--camera",
                "--tasks",
                ",".join(req_tasks),
                "--models-dir",
                str(self.models_dir),
            ]
            if max_hands is not None:
                cmd.extend(["--max-hands", str(max(1, min(6, int(max_hands))))])
            if requested_signals:
                cmd.extend(["--requested-signals", ",".join(requested_signals)])
            if not mirror_x:
                cmd.append("--no-mirror")
            self.last_error = None
            self.device_name = None
            self.requested_signals = {
                str(s).strip() for s in (requested_signals or []) if isinstance(s, str) and s.strip()
            }
            self._proc = subprocess.Popen(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
            )
            _pipe_stderr_to_hub_logs(self._proc, "ane", "ane_camera_stderr")
            self.active = True
            self._thread = threading.Thread(target=self._reader_loop, args=(self._proc,), daemon=True)
            self._thread.start()
        deadline = time.monotonic() + 0.65
        while time.monotonic() < deadline and self.active and self.device_name is None and self.last_error is None:
            time.sleep(0.03)
        return {
            "ok": self.active and self.last_error is None,
            "active": self.active,
            "deviceName": self.device_name,
            "error": self.last_error,
        }

    def _reader_loop(self, proc: subprocess.Popen[str]) -> None:
        try:
            assert proc.stdout is not None
            for line in proc.stdout:
                if not line.strip():
                    continue
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(msg, dict):
                    continue
                if msg.get("ok") is False:
                    self.last_error = str(msg.get("error") or "Native ANE camera error")
                    get_hub_logs().record("error", "ane", "ane_camera_error", self.last_error)
                    self.active = False
                    break
                if msg.get("event") == "camera-started":
                    self.device_name = str(msg.get("deviceName") or "Mac Built-in Camera")
                    get_hub_logs().record("info", "ane", "ane_camera_started", f"Native ANE camera started ({self.device_name})")
                    continue
                preview_b64 = msg.pop("previewJpegBase64", None)
                if preview_b64 and self._on_preview_jpeg_cb:
                    try:
                        self._on_preview_jpeg_cb(base64.b64decode(preview_b64))
                    except Exception:
                        pass
                self._on_frame_cb(msg)
        finally:
            self.active = False

    def stop_unlocked(self) -> None:
        self.active = False
        if self._proc is not None:
            proc = self._proc
            self._proc = None
            for action in (
                lambda: (proc.terminate(), proc.wait(timeout=1.0)),
                lambda: proc.stdout.close() if proc.stdout else None,
                lambda: proc.stderr.close() if proc.stderr else None,
            ):
                try:
                    action()
                except Exception:
                    pass

    def stop(self) -> None:
        with self._lock:
            self.stop_unlocked()


class PerceptionRouter:
    """Thread-safe pluggable perception router + SSE broadcaster."""

    def __init__(
        self,
        frame_provider=None,
        profiles_path: Path | None = None,
        defaults_path: Path | None = None,
        projects_path: Path | None = None,
        worker_mode: str | None = None,
        *,
        hydrate_from_manifest: bool = True,
    ) -> None:
        raw_worker_mode = (worker_mode or os.environ.get("SPATIAL_TRACKER_WORKER_MODE") or "subprocess").strip().lower()
        self.worker_mode = "inproc" if raw_worker_mode == "inproc" else "subprocess"
        self._frame_provider = frame_provider
        self._hydrate_from_manifest = bool(hydrate_from_manifest)
        data_dir = resolve_tracker_data_dir()
        using_default_dir = profiles_path is None and defaults_path is None and projects_path is None
        self._custom_models_data_dir = profiles_path.parent if profiles_path is not None else data_dir
        self._ml_supervisor: MlWorkerSupervisor | None = (
            MlWorkerSupervisor(data_dir=self._custom_models_data_dir) if self.worker_mode == "subprocess" else None
        )
        self._custom_temporal_runners: dict[str, Any] = {}
        self._custom_detector_runners: dict[str, Any] = {}
        self._custom_fewshot_runners: dict[str, Any] = {}
        self._custom_model_revisions: dict[str, str] = {}
        self._custom_temporal_entries: dict[str, dict[str, Any]] = {}
        self._custom_detector_coreml_entries: dict[str, dict[str, Any]] = {}
        self._hydrated_custom_ids: set[str] = set()
        self._profiles_path = profiles_path or (data_dir / "tracker-profiles.json")
        self._defaults_path = defaults_path or (
            profiles_path.with_name("tracker-defaults.json") if profiles_path else (data_dir / "tracker-defaults.json")
        )
        self._stage_cal_path = (
            profiles_path.with_name("tracker-stage-calibration.json")
            if profiles_path
            else (data_dir / "tracker-stage-calibration.json")
        )
        self._projects_path = projects_path or (
            profiles_path.with_name("tracker-projects.json") if profiles_path else (data_dir / "tracker-projects.json")
        )
        if using_default_dir:
            _migrate_legacy_file_if_needed(self._defaults_path, "tracker-defaults.json")
            _migrate_legacy_file_if_needed(self._profiles_path, "tracker-profiles.json")
            _migrate_legacy_file_if_needed(self._stage_cal_path, "tracker-stage-calibration.json")
        self._lock = threading.Lock()
        self._sg_lock = threading.Lock()
        self._stop_event = threading.Event()
        self._worker_thread: threading.Thread | None = None
        self._vmc_bridge: Any = None
        self._broadcast_listeners: list[Any] = []
        self._frame_variant_listeners: list[Any] = []
        self._binary_field_listeners: list[Any] = []
        self._project_readouts: dict[str, dict[str, Any]] = {}
        self._project_readout_emit_state: dict[str, tuple[float, str]] = {}
        self._ws_sub_summary: dict[str, Any] = {
            "wantsBinaryFields": False,
            "fieldsClients": 0,
            "anyOmitLegacyBase64": False,
            "anyFullJsonFrames": True,
            "fieldSpecs": {},
        }
        self._apple_vision = _AppleVisionBridge(APPLE_VISION_BIN, MODELS_DIR)
        # Dedicated CoreML depth worker so medium-lane da2-coreml (34ms) never holds
        # self._apple_vision._lock behind fast-lane apple-vision-hands (16ms)!
        self._apple_depth_vision = _AppleVisionBridge(APPLE_VISION_BIN, MODELS_DIR)
        self._stage0_solo_cache: dict[str, Any] | None = None
        self._native_cam = _NativeAneCameraBridge(
            APPLE_VISION_BIN,
            MODELS_DIR,
            on_frame_cb=self._on_native_ane_frame,
            on_preview_jpeg_cb=frame_provider.push_jpeg_frame if frame_provider else None,
        )
        self._sota = SotaRunnerPool(MODELS_DIR)
        self._latest_audio_cache: dict[str, Any] | None = None
        self._preprocess = DarkRoomPreprocessor()
        self._scene_graph = MultiSubjectSceneGraph()

        self._has_cv2 = _has_module("cv2")
        self._has_numpy = _has_module("numpy")
        self._has_mediapipe = _has_module("mediapipe")
        self._has_ort = _has_module("onnxruntime")
        self._has_rtmlib = _has_module("rtmlib")
        self._has_mlx = _has_module("mlx")
        self._has_mlx_vlm = _has_module("mlx_vlm")
        self._has_ultralytics = _has_module("ultralytics")
        self._has_insightface = _has_module("insightface")
        self._has_elsed = _has_module("pyelsed")

        self.mirror_x = True
        self.edge_threshold = 44
        self.dark_room_boost = False
        self.open_vocab_prompts: list[str] = ["person", "cup", "phone", "laptop", "controller", "book"]
        self.vlm_prompt: str = "Briefly describe the people, actions, and key objects visible in this scene."
        self.active_profile_id: str | None = "sky-navigation"
        self._custom_profiles: dict[str, dict[str, Any]] = self._load_custom_profiles()
        self._defaults_state: dict[str, Any] | None = self._load_defaults_state()
        self._projects: dict[str, dict[str, Any]] = self._load_projects()
        self._stage_calibration: dict[str, Any] | None = self._load_stage_calibration()
        if isinstance(self._stage_calibration, dict):
            self._scene_graph.set_stage_box(self._stage_calibration.get("stageBoxM"))

        self.routing: dict[str, dict[str, Any]] = {
            "hands": {"enabled": False, "primaryEngineId": "backend:apple-vision-hands", "fallbackEngineId": "browser:mediapipe-hands", "compareEngineId": None},
            "face": {"enabled": False, "primaryEngineId": "backend:apple-vision-face", "fallbackEngineId": "browser:mediapipe-face", "compareEngineId": None},
            "pose": {"enabled": False, "primaryEngineId": "backend:apple-vision-body3d", "fallbackEngineId": "browser:mediapipe-holistic", "compareEngineId": None},
            "subjects": {"enabled": False, "primaryEngineId": "backend:botsort", "fallbackEngineId": "browser:iou-tracker", "compareEngineId": None},
            "segmentation": {"enabled": False, "primaryEngineId": "backend:apple-vision-person-instances", "fallbackEngineId": "browser:mediapipe-holistic", "compareEngineId": None},
            "depth": {"enabled": False, "primaryEngineId": "backend:depth-anything-v2-onnx", "fallbackEngineId": "browser:depth-proxy", "compareEngineId": None},
            "objects": {"enabled": False, "primaryEngineId": "backend:apriltag-aruco", "fallbackEngineId": None, "compareEngineId": None},
            "motion": {"enabled": False, "primaryEngineId": "backend:opencv-flow-lk", "fallbackEngineId": None, "compareEngineId": None},
            "geometry": {"enabled": False, "primaryEngineId": "backend:elsed-lines", "fallbackEngineId": "browser:sobel-hough", "compareEngineId": None},
            "semantics": {"enabled": False, "primaryEngineId": "backend:apple-vision-ocr", "fallbackEngineId": None, "compareEngineId": None},
            "audio": {"enabled": False, "primaryEngineId": "backend:silero-vad", "fallbackEngineId": "browser:webaudio-vad", "compareEngineId": None},
            "preprocess": {"enabled": False, "primaryEngineId": "backend:opencv-clahe-gamma", "fallbackEngineId": "browser:canvas-clahe-gamma", "compareEngineId": None},
            "acoustic": {"enabled": False, "primaryEngineId": "backend:yamnet-events", "fallbackEngineId": "browser:webaudio-acoustic", "compareEngineId": None},
            "affect": {"enabled": False, "primaryEngineId": "browser:arkit-affect-52", "fallbackEngineId": "browser:arkit-affect-52", "compareEngineId": None},
            "biometrics": {"enabled": False, "primaryEngineId": "browser:rppg-pos-chrom", "fallbackEngineId": "browser:rppg-pos-chrom", "compareEngineId": None},
            "optics": {"enabled": False, "primaryEngineId": "backend:apple-vision-saliency", "fallbackEngineId": "browser:canvas-light-probe", "compareEngineId": None},
            "pointTrack": {"enabled": False, "primaryEngineId": "backend:opencv-csrt-track", "fallbackEngineId": "browser:point-track-ncc", "compareEngineId": None},
            "grounding": {"enabled": False, "primaryEngineId": "backend:mlx-molmo", "fallbackEngineId": "browser:florence2-webgpu", "compareEngineId": None},
            "scene3d": {"enabled": False, "primaryEngineId": "backend:depth-pointcloud-3d", "fallbackEngineId": None, "compareEngineId": None},
            "wildlifeDocs": {"enabled": False, "primaryEngineId": "backend:apple-vision-document", "fallbackEngineId": None, "compareEngineId": None},
        }

        self.registry = BackendPluginRegistry(hydrate_from_manifest=self._hydrate_from_manifest)
        register_builtin_plugins(self.registry, self, MODELS_DIR)
        if self._hydrate_from_manifest:
            self._hydrate_custom_models_from_disk()
            self._hydrate_active_exemplar_pack_from_disk()

        self._latencies: dict[str, deque[float]] = {}
        self._seq = 0
        self._latest_frame: dict[str, Any] = self._empty_frame()
        self._last_jpeg: bytes | None = None
        self._last_http_infer_at: float = 0.0
        self._subscribers: set[queue.Queue[str]] = set()
        self._control_subscribers: set[queue.Queue[str]] = set()
        self._control_listeners: list[Any] = []
        self.osc_publisher = OscPublisher()
        self._zero_dce_sess: Any = None
        self._zero_dce_checked = False
        self._last_sweep_mono = time.monotonic()

    # ------------------------------------------------------------------
    # Persistence: Canonical Defaults + Legacy Profiles Compat
    # ------------------------------------------------------------------
    def _load_defaults_state(self) -> dict[str, Any] | None:
        try:
            if self._defaults_path.is_file():
                parsed = json.loads(self._defaults_path.read_text(encoding="utf-8"))
                return parsed if isinstance(parsed, dict) else None
        except (OSError, ValueError):
            pass
        return None

    def get_defaults(self) -> dict[str, Any]:
        with self._lock:
            return {"ok": True, "defaults": dict(self._defaults_state) if self._defaults_state else None}

    def save_defaults(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            return {"ok": False, "error": "Defaults payload must be a JSON object"}
        with self._lock:
            incoming = dict(payload)
            # QA promotions write per-scenario Gym overrides on the hub. A client that predates them (an
            # older Studio tab, an app on an older SDK) saves the whole document without that key: keep it.
            prev = self._defaults_state or {}
            if "gymScenarioOverrides" not in incoming and isinstance(prev.get("gymScenarioOverrides"), dict):
                incoming["gymScenarioOverrides"] = prev["gymScenarioOverrides"]
            self._defaults_state = incoming
            try:
                self._defaults_path.parent.mkdir(parents=True, exist_ok=True)
                self._defaults_path.write_text(json.dumps(self._defaults_state, indent=2), encoding="utf-8")
            except OSError:
                pass
            saved = dict(self._defaults_state)
        self.broadcast_control_event({"type": "defaults_updated", "updatedAtMs": int(time.time() * 1000)})
        return {"ok": True, "defaults": saved}

    def update_defaults(self, mutate: Any) -> dict[str, Any]:
        """Change the saved defaults in place (read, change, write under one lock), then tell every client.

        `mutate(doc)` gets a copy of the current document and returns {"ok": True, "defaults": new_doc, ...}
        or an error dict; nothing is written unless it says ok. Used by QA promotion, so a promoted
        setting and a Studio save can't overwrite each other halfway.
        """
        with self._lock:
            # No saved document yet means Studio runs on its factory defaults: start from an empty one.
            # Studio lays a partial document over its factory defaults when it loads it.
            current = json.loads(json.dumps(self._defaults_state)) if self._defaults_state else {"schemaVersion": 4}
            res = mutate(current)
            if not isinstance(res, dict) or not res.get("ok") or not isinstance(res.get("defaults"), dict):
                return res if isinstance(res, dict) else {"ok": False, "error": "Defaults change failed"}
            self._defaults_state = dict(res["defaults"])
            try:
                self._defaults_path.parent.mkdir(parents=True, exist_ok=True)
                self._defaults_path.write_text(json.dumps(self._defaults_state, indent=2), encoding="utf-8")
            except OSError as exc:
                return {"ok": False, "error": f"Couldn't write the defaults file: {exc}"}
        self.broadcast_control_event({"type": "defaults_updated", "updatedAtMs": int(time.time() * 1000)})
        return res

    # ------------------------------------------------------------------
    # Control-Plane SSE Subscribers (Zero video frames; works in webcam mode!)
    # ------------------------------------------------------------------
    def subscribe_control(self) -> queue.Queue[str]:
        q: queue.Queue[str] = queue.Queue(maxsize=32)
        with self._lock:
            self._control_subscribers.add(q)
        return q

    def unsubscribe_control(self, q: queue.Queue[str]) -> None:
        with self._lock:
            self._control_subscribers.discard(q)

    def add_control_listener(self, fn: Any) -> None:
        with self._lock:
            if fn not in self._control_listeners:
                self._control_listeners.append(fn)

    def remove_control_listener(self, fn: Any) -> None:
        with self._lock:
            if fn in self._control_listeners:
                self._control_listeners.remove(fn)

    def broadcast_control_event(self, event: dict[str, Any]) -> None:
        serialized = json.dumps(event)
        with self._lock:
            subs = list(self._control_subscribers)
            listeners = list(self._control_listeners)
        for q in subs:
            try:
                q.put_nowait(serialized)
            except queue.Full:
                try:
                    q.get_nowait()
                except queue.Empty:
                    pass
                try:
                    q.put_nowait(serialized)
                except queue.Full:
                    pass
        for fn in listeners:
            try:
                fn(serialized)
            except Exception:
                pass

    # ------------------------------------------------------------------
    # Persistence: Independent Powered Projects Registry (`tracker-projects.json`)
    # ------------------------------------------------------------------
    def _load_projects(self) -> dict[str, dict[str, Any]]:
        try:
            if self._projects_path.is_file():
                parsed = json.loads(self._projects_path.read_text(encoding="utf-8"))
                if isinstance(parsed, dict):
                    raw_items = parsed.get("projects") if isinstance(parsed.get("projects"), list) else []
                    out: dict[str, dict[str, Any]] = {}
                    for item in raw_items:
                        if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip():
                            out[item["id"].strip()] = item
                    return out
        except (OSError, ValueError):
            pass
        return {}

    def _persist_projects_unlocked(self) -> None:
        try:
            self._projects_path.parent.mkdir(parents=True, exist_ok=True)
            ordered = sorted(
                self._projects.values(),
                key=lambda p: (-(int(p.get("lastSeenAtMs") or 0)), str(p.get("id") or "")),
            )
            payload = {"schemaVersion": 1, "projects": ordered}
            self._projects_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        except OSError:
            pass

    def project_count(self) -> int:
        with self._lock:
            return len(self._projects)

    def list_projects(self) -> dict[str, Any]:
        with self._lock:
            ordered = sorted(
                (dict(p) for p in self._projects.values()),
                key=lambda p: (-(int(p.get("lastSeenAtMs") or 0)), str(p.get("id") or "")),
            )
            return {
                "ok": True,
                "projects": ordered,
                "defaults": dict(self._defaults_state) if self._defaults_state else None,
            }

    def get_project(self, project_id: str) -> dict[str, Any]:
        pid = project_id.strip().lower()
        with self._lock:
            rec = self._projects.get(pid)
            if not rec:
                return {"ok": False, "error": f"Project '{pid}' not found"}
            return {
                "ok": True,
                "project": dict(rec),
                "defaults": dict(self._defaults_state) if self._defaults_state else None,
            }

    def register_project(self, manifest: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(manifest, dict):
            return {"ok": False, "error": "Project manifest must be a JSON object"}
        pid = str(manifest.get("id") or "").strip().lower()
        if not pid or not PROJECT_ID_RE.match(pid):
            return {"ok": False, "error": "Invalid project id (expected lowercase kebab-case slug)"}

        now_ms = int(time.time() * 1000)
        raw_cats = manifest.get("categories")
        declared_cats = [str(c).strip() for c in raw_cats if isinstance(c, str) and c.strip()] if isinstance(raw_cats, list) else ["hands"]
        if not declared_cats:
            declared_cats = ["hands"]
        raw_actions = manifest.get("actions")
        declared_actions = [str(a).strip() for a in raw_actions if isinstance(a, str) and a.strip()] if isinstance(raw_actions, list) else []

        rec_models = manifest.get("recommendedModels") if isinstance(manifest.get("recommendedModels"), dict) else {}
        prod_models = _clean_production_models(manifest.get("productionModels"))
        default_model_params = _clean_model_params_map(manifest.get("defaultModelParams"))
        if isinstance(manifest.get("defaultCalibration"), dict):
            cal_mp = _clean_model_params_map(manifest["defaultCalibration"].get("modelParams"))
            for mk, mv in cal_mp.items():
                default_model_params.setdefault(mk, {}).update(mv)
        bundled_hash = str(manifest.get("bundledHash") or "").strip()[:80] or None
        default_bindings = manifest.get("defaultActionBindings") if isinstance(manifest.get("defaultActionBindings"), dict) else {}
        repo_path = str(manifest.get("repoPath") or "").strip()[:300] or None
        defaults_path = str(manifest.get("defaultsPath") or "").strip()[:200] or None
        qa_dir = str(manifest.get("qaDir") or "").strip()[:120] or None
        raw_surfaces = manifest.get("surfaces")
        surfaces = (
            list(dict.fromkeys(str(s).strip()[:64] for s in raw_surfaces if isinstance(s, str) and s.strip()))
            if isinstance(raw_surfaces, list)
            else None
        )

        manifest_snapshot: dict[str, Any] = {
            "categories": list(dict.fromkeys(declared_cats)),
            "recommendedModels": {str(k): str(v) for k, v in rec_models.items() if isinstance(k, str) and isinstance(v, str) and v},
            "actions": list(dict.fromkeys(declared_actions)),
            "defaultActionBindings": dict(default_bindings),
            "defaultStackId": manifest.get("defaultStackId") if isinstance(manifest.get("defaultStackId"), str) else None,
            "defaultCalibration": manifest.get("defaultCalibration") if isinstance(manifest.get("defaultCalibration"), dict) else None,
            "defaultActionShapers": manifest.get("defaultActionShapers") if isinstance(manifest.get("defaultActionShapers"), dict) else None,
            "defaultInteractionConfig": manifest.get("defaultInteractionConfig") if isinstance(manifest.get("defaultInteractionConfig"), dict) else None,
            "defaultRecipe": manifest.get("defaultRecipe") if isinstance(manifest.get("defaultRecipe"), dict) else None,
        }
        if prod_models:
            manifest_snapshot["productionModels"] = dict(prod_models)
        if default_model_params:
            manifest_snapshot["defaultModelParams"] = {k: dict(v) for k, v in default_model_params.items()}
        if bundled_hash:
            manifest_snapshot["bundledHash"] = bundled_hash

        with self._lock:
            existing = self._projects.get(pid)
            bundled_changed = bool(
                existing is not None
                and bundled_hash
                and existing.get("bundledHash")
                and str(existing.get("bundledHash")) != bundled_hash
            )
            if existing is None or bundled_changed:
                prev_updated = int(existing.get("updatedAtMs") or 0) if existing is not None else 0
                record: dict[str, Any] = {
                    "id": pid,
                    "name": str(manifest.get("name") or (existing.get("name") if existing else pid)).strip()[:80],
                    "description": str(manifest.get("description") or "").strip()[:240],
                    "url": (str(manifest.get("url") or "").strip()[:260] or (existing.get("url") if existing else None)),
                    "categories": list(dict.fromkeys(declared_cats)),
                    "modelOverrides": {str(k): str(v) for k, v in rec_models.items() if isinstance(k, str) and isinstance(v, str) and v},
                    "modelParamOverrides": {k: dict(v) for k, v in default_model_params.items()},
                    "actions": list(dict.fromkeys(declared_actions)),
                    "actionBindings": dict(default_bindings),
                    "interactionConfig": manifest.get("defaultInteractionConfig") if isinstance(manifest.get("defaultInteractionConfig"), dict) else None,
                    "calibrationOverrides": manifest.get("defaultCalibration") if isinstance(manifest.get("defaultCalibration"), dict) else None,
                    "actionShapers": manifest.get("defaultActionShapers") if isinstance(manifest.get("defaultActionShapers"), dict) else None,
                    "activeStackId": manifest.get("defaultStackId") if isinstance(manifest.get("defaultStackId"), str) else None,
                    "manifestDefaults": manifest_snapshot,
                    "lastSeenAtMs": now_ms,
                    "updatedAtMs": max(now_ms, prev_updated + 1) if bundled_changed else now_ms,
                }
                if prod_models:
                    record["productionModels"] = dict(prod_models)
                if isinstance(manifest.get("defaultRecipe"), dict):
                    record["recipe"] = dict(manifest["defaultRecipe"])
                if bundled_hash:
                    record["bundledHash"] = bundled_hash
                eff_repo = repo_path or (existing.get("repoPath") if existing else None)
                eff_defaults = defaults_path or (existing.get("defaultsPath") if existing else None)
                eff_qa = qa_dir or (existing.get("qaDir") if existing else None)
                eff_surfaces = surfaces or (existing.get("surfaces") if existing else None)
                if eff_repo:
                    record["repoPath"] = eff_repo
                if eff_defaults:
                    record["defaultsPath"] = eff_defaults
                if eff_qa:
                    record["qaDir"] = eff_qa
                if eff_surfaces:
                    record["surfaces"] = eff_surfaces
                self._projects[pid] = record
                changed_persisted = True
            else:
                # Idempotent re-registration: refresh metadata & lastSeenAtMs while strictly preserving user overrides!
                updated = dict(existing)
                prev_url = updated.get("url")
                prev_name = updated.get("name")
                prev_desc = updated.get("description")
                prev_repo = updated.get("repoPath")
                prev_defaults_path = updated.get("defaultsPath")
                prev_qa_dir = updated.get("qaDir")
                prev_surfaces = updated.get("surfaces")
                prev_hash = updated.get("bundledHash")
                prev_prod = updated.get("productionModels")
                if isinstance(manifest.get("name"), str) and manifest["name"].strip():
                    updated["name"] = manifest["name"].strip()[:80]
                if isinstance(manifest.get("description"), str):
                    updated["description"] = manifest["description"].strip()[:240]
                if isinstance(manifest.get("url"), str) and manifest["url"].strip():
                    updated["url"] = manifest["url"].strip()[:260]
                if repo_path:
                    updated["repoPath"] = repo_path
                if defaults_path:
                    updated["defaultsPath"] = defaults_path
                if qa_dir:
                    updated["qaDir"] = qa_dir
                if surfaces:
                    updated["surfaces"] = surfaces
                if bundled_hash and not updated.get("bundledHash"):
                    updated["bundledHash"] = bundled_hash
                # Merge any newly declared categories or actions without clobbering existing pins/bindings
                merged_cats = list(dict.fromkeys([*(updated.get("categories") or []), *declared_cats]))
                merged_actions = list(dict.fromkeys([*(updated.get("actions") or []), *declared_actions]))
                merged_bindings = dict(updated.get("actionBindings") or {})
                for aid, bind in default_bindings.items():
                    if aid not in merged_bindings and isinstance(bind, dict):
                        merged_bindings[aid] = bind
                merged_prod = dict(prod_models)
                merged_prod.update(_clean_production_models(updated.get("productionModels")))
                merged_mp = {k: dict(v) for k, v in default_model_params.items()}
                for mk, mv in _clean_model_params_map(updated.get("modelParamOverrides")).items():
                    merged_mp.setdefault(mk, {}).update(mv)
                updated["categories"] = merged_cats
                updated["actions"] = merged_actions
                updated["actionBindings"] = merged_bindings
                updated["modelParamOverrides"] = merged_mp
                if merged_prod:
                    updated["productionModels"] = merged_prod
                if not updated.get("recipe") and isinstance(manifest.get("defaultRecipe"), dict):
                    updated["recipe"] = dict(manifest["defaultRecipe"])
                if not updated.get("coordinateGraph") and isinstance(manifest.get("defaultCoordinateGraph"), dict):
                    updated["coordinateGraph"] = dict(manifest["defaultCoordinateGraph"])
                updated["manifestDefaults"] = manifest_snapshot
                updated["lastSeenAtMs"] = now_ms
                changed_persisted = (
                    updated.get("url") != prev_url
                    or updated.get("name") != prev_name
                    or updated.get("description") != prev_desc
                    or updated.get("repoPath") != prev_repo
                    or updated.get("defaultsPath") != prev_defaults_path
                    or updated.get("qaDir") != prev_qa_dir
                    or updated.get("surfaces") != prev_surfaces
                    or updated.get("bundledHash") != prev_hash
                    or updated.get("productionModels") != prev_prod
                    or updated["categories"] != (existing.get("categories") or [])
                    or updated["actions"] != (existing.get("actions") or [])
                )
                self._projects[pid] = updated
                record = updated

            if changed_persisted:
                self._persist_projects_unlocked()
            out_record = dict(record)
            out_defaults = dict(self._defaults_state) if self._defaults_state else None
            out_all = sorted(
                (dict(p) for p in self._projects.values()),
                key=lambda p: (-(int(p.get("lastSeenAtMs") or 0)), str(p.get("id") or "")),
            )

        self.broadcast_control_event({"type": "projects_updated", "projectId": pid, "updatedAtMs": out_record["updatedAtMs"]})
        return {"ok": True, "project": out_record, "projects": out_all, "defaults": out_defaults}

    def update_project(self, project_id: str, patch: dict[str, Any]) -> dict[str, Any]:
        pid = project_id.strip().lower()
        if not isinstance(patch, dict):
            return {"ok": False, "error": "Project update patch must be a JSON object"}
        now_ms = int(time.time() * 1000)
        with self._lock:
            existing = self._projects.get(pid)
            if existing is None:
                return {"ok": False, "error": f"Project '{pid}' not found"}
            updated = dict(existing)
            if patch.get("reset") is True and isinstance(existing.get("manifestDefaults"), dict):
                md = existing["manifestDefaults"]
                updated["categories"] = list(md.get("categories") or ["hands"])
                updated["modelOverrides"] = dict(md.get("recommendedModels") or {})
                if isinstance(md.get("productionModels"), dict) and md["productionModels"]:
                    updated["productionModels"] = _clean_production_models(md["productionModels"])
                else:
                    updated.pop("productionModels", None)
                updated["modelParamOverrides"] = _clean_model_params_map(md.get("defaultModelParams"))
                if md.get("bundledHash"):
                    updated["bundledHash"] = md["bundledHash"]
                updated["actions"] = list(md.get("actions") or [])
                updated["actionBindings"] = dict(md.get("defaultActionBindings") or {})
                updated["activeStackId"] = md.get("defaultStackId")
                updated["calibrationOverrides"] = md.get("defaultCalibration")
                updated["actionShapers"] = md.get("defaultActionShapers")
                updated["interactionConfig"] = md.get("defaultInteractionConfig")
                if isinstance(md.get("defaultRecipe"), dict):
                    updated["recipe"] = dict(md["defaultRecipe"])
                else:
                    updated.pop("recipe", None)
            else:
                for key in (
                    "name",
                    "description",
                    "url",
                    "categories",
                    "modelOverrides",
                    "productionModels",
                    "modelParamOverrides",
                    "bundledHash",
                    "actions",
                    "actionBindings",
                    "interactionConfig",
                    "calibrationOverrides",
                    "actionShapers",
                    "recipe",
                    "activeStackId",
                ):
                    if key in patch:
                        if key == "productionModels":
                            cleaned_pm = _clean_production_models(patch[key])
                            if cleaned_pm:
                                updated["productionModels"] = cleaned_pm
                            else:
                                updated.pop("productionModels", None)
                        else:
                            updated[key] = patch[key]
            updated["updatedAtMs"] = max(now_ms, int(existing.get("updatedAtMs") or 0) + 1)
            self._projects[pid] = updated
            self._persist_projects_unlocked()
            out_record = dict(updated)
            out_all = sorted(
                (dict(p) for p in self._projects.values()),
                key=lambda p: (-(int(p.get("lastSeenAtMs") or 0)), str(p.get("id") or "")),
            )
        self.broadcast_control_event({"type": "projects_updated", "projectId": pid, "updatedAtMs": out_record["updatedAtMs"]})
        return {"ok": True, "project": out_record, "projects": out_all}

    def _resolve_project_defaults_file(self, project: dict[str, Any]) -> tuple[Path | None, str | None]:
        repo_raw = str(project.get("repoPath") or "").strip()
        defaults_raw = str(project.get("defaultsPath") or "").strip()
        if not repo_raw or not defaults_raw:
            return None, "Project does not declare both repoPath and defaultsPath"
        if Path(defaults_raw).is_absolute():
            return None, "defaultsPath must be relative to repoPath"
        repo_root = Path(repo_raw).expanduser().resolve()
        if not repo_root.is_dir():
            return None, f"Project repoPath does not exist: {repo_root}"
        target = (repo_root / defaults_raw).resolve()
        try:
            target.relative_to(repo_root)
        except ValueError:
            return None, "defaultsPath escapes project repoPath"
        if target == repo_root or target.suffix.lower() != ".json":
            return None, "defaultsPath must point to a .json file inside repoPath"
        return target, None

    def write_project_defaults_to_repo(
        self,
        project_id: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Atomically writes a project's Studio-tuned settings back to `tracker-project.defaults.json`.

        Enforces path containment inside `repoPath` and optimistic concurrency via
        `expectedBundledHash` (returning `status=409, conflict=True` if disk changed).
        """
        pid = project_id.strip().lower()
        body = payload if isinstance(payload, dict) else {}
        expected_hash = str(body.get("expectedBundledHash") or "").strip() or None
        force = bool(body.get("force", False))
        override_patch = body.get("patch") if isinstance(body.get("patch"), dict) else None
        now_ms = int(time.time() * 1000)

        with self._lock:
            existing = self._projects.get(pid)
            if existing is None:
                return {"ok": False, "status": 404, "error": f"Project '{pid}' not found"}
            project_snap = dict(existing)

        target, err = self._resolve_project_defaults_file(project_snap)
        if err or target is None:
            return {"ok": False, "status": 400, "error": err or "Invalid defaults path"}

        disk_doc: dict[str, Any] | None = None
        disk_hash: str | None = None
        if target.is_file():
            try:
                parsed = json.loads(target.read_text(encoding="utf-8"))
                if isinstance(parsed, dict):
                    disk_doc = parsed
                    disk_hash = compute_project_defaults_hash(disk_doc)
            except Exception as exc:
                return {"ok": False, "status": 400, "error": f"Could not parse existing defaults file: {exc}"}

        if disk_doc is not None and expected_hash and not force and disk_hash != expected_hash:
            return {
                "ok": False,
                "status": 409,
                "conflict": True,
                "error": "Defaults file on disk changed since last sync; reload from disk or force overwrite.",
                "diskBundledHash": disk_hash,
                "expectedBundledHash": expected_hash,
                "diskDefaults": disk_doc,
            }

        # Apply optional inline patch to the snapshot before serializing
        merged_proj = dict(project_snap)
        if override_patch:
            for key in (
                "categories",
                "modelOverrides",
                "productionModels",
                "modelParamOverrides",
                "actions",
                "actionBindings",
                "interactionConfig",
                "calibrationOverrides",
                "actionShapers",
                "recipe",
                "coordinateGraph",
                "activeStackId",
            ):
                if key in override_patch:
                    if key == "productionModels":
                        pm = _clean_production_models(override_patch[key])
                        if pm:
                            merged_proj["productionModels"] = pm
                        else:
                            merged_proj.pop("productionModels", None)
                    else:
                        merged_proj[key] = override_patch[key]

        # Start from existing disk doc to preserve app-only keys (e.g. coordinateGraph, zoomCurvePreset, recipe)
        out_doc: dict[str, Any] = dict(disk_doc) if disk_doc is not None else {}
        out_doc.setdefault("schemaVersion", "1.0")
        out_doc.setdefault("id", f"{pid}-defaults")
        out_doc.setdefault("label", f"{merged_proj.get('name') or pid} project defaults")
        out_doc["projectId"] = pid
        out_doc["categories"] = list(merged_proj.get("categories") or ["hands"])
        out_doc["modelOverrides"] = {
            str(k): str(v)
            for k, v in (merged_proj.get("modelOverrides") or {}).items()
            if isinstance(k, str) and isinstance(v, str) and v.strip()
        }
        clean_pm = _clean_production_models(merged_proj.get("productionModels"))
        if clean_pm:
            out_doc["productionModels"] = clean_pm
        else:
            out_doc.pop("productionModels", None)
        out_doc["modelParamOverrides"] = _clean_model_params_map(merged_proj.get("modelParamOverrides"))
        out_doc["actions"] = list(merged_proj.get("actions") or [])
        out_doc["actionBindings"] = dict(merged_proj.get("actionBindings") or {})
        out_doc["activeStackId"] = merged_proj.get("activeStackId")
        if isinstance(merged_proj.get("interactionConfig"), dict):
            out_doc["interactionConfig"] = dict(merged_proj["interactionConfig"])
        elif "interactionConfig" in merged_proj and merged_proj["interactionConfig"] is None:
            out_doc.pop("interactionConfig", None)
        if isinstance(merged_proj.get("calibrationOverrides"), dict):
            out_doc["calibrationOverrides"] = dict(merged_proj["calibrationOverrides"])
        elif "calibrationOverrides" in merged_proj and merged_proj["calibrationOverrides"] is None:
            out_doc.pop("calibrationOverrides", None)
        if isinstance(merged_proj.get("actionShapers"), dict):
            out_doc["actionShapers"] = dict(merged_proj["actionShapers"])
        elif "actionShapers" in merged_proj and merged_proj["actionShapers"] is None:
            out_doc.pop("actionShapers", None)
        if isinstance(merged_proj.get("coordinateGraph"), dict):
            out_doc["coordinateGraph"] = dict(merged_proj["coordinateGraph"])
        elif "coordinateGraph" in merged_proj and merged_proj["coordinateGraph"] is None:
            out_doc.pop("coordinateGraph", None)
        if isinstance(merged_proj.get("recipe"), dict):
            out_doc["recipe"] = dict(merged_proj["recipe"])
        elif "recipe" in merged_proj and merged_proj["recipe"] is None:
            out_doc.pop("recipe", None)

        new_hash = compute_project_defaults_hash(out_doc)
        out_doc["bundledHash"] = new_hash

        # Atomic write via temp file in the target directory
        tmp_path: Path | None = None
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=str(target.parent),
                prefix=f".{target.name}.",
                suffix=".tmp",
                delete=False,
            ) as tf:
                tf.write(json.dumps(out_doc, indent=2, ensure_ascii=False) + "\n")
                tf.flush()
                os.fsync(tf.fileno())
                tmp_path = Path(tf.name)
            os.replace(str(tmp_path), str(target))
            tmp_path = None
        except OSError as exc:
            if tmp_path is not None:
                try:
                    tmp_path.unlink()
                except OSError:
                    pass
            return {"ok": False, "status": 500, "error": f"Failed writing defaults file: {exc}"}

        with self._lock:
            cur = self._projects.get(pid)
            if cur is not None:
                updated = dict(cur)
                for key in (
                    "categories",
                    "modelOverrides",
                    "modelParamOverrides",
                    "actions",
                    "actionBindings",
                    "interactionConfig",
                    "calibrationOverrides",
                    "actionShapers",
                    "recipe",
                    "activeStackId",
                ):
                    if key in merged_proj:
                        updated[key] = merged_proj[key]
                if clean_pm:
                    updated["productionModels"] = clean_pm
                else:
                    updated.pop("productionModels", None)
                updated["bundledHash"] = new_hash
                updated["updatedAtMs"] = max(now_ms, int(cur.get("updatedAtMs") or 0) + 1)
                self._projects[pid] = updated
                self._persist_projects_unlocked()
                out_record = dict(updated)
            else:
                out_record = dict(merged_proj, bundledHash=new_hash, updatedAtMs=now_ms)
            out_all = sorted(
                (dict(p) for p in self._projects.values()),
                key=lambda p: (-(int(p.get("lastSeenAtMs") or 0)), str(p.get("id") or "")),
            )

        self.broadcast_control_event(
            {
                "type": "project_defaults_synced",
                "projectId": pid,
                "bundledHash": new_hash,
                "defaultsPath": str(project_snap.get("defaultsPath") or ""),
                "updatedAtMs": out_record["updatedAtMs"],
            }
        )
        self.broadcast_control_event(
            {"type": "projects_updated", "projectId": pid, "updatedAtMs": out_record["updatedAtMs"]}
        )
        return {
            "ok": True,
            "status": 200,
            "projectId": pid,
            "bundledHash": new_hash,
            "defaultsPath": str(target),
            "defaults": out_doc,
            "project": out_record,
            "projects": out_all,
        }

    def reload_project_defaults_from_repo(self, project_id: str) -> dict[str, Any]:
        """Reloads a project's on-disk `tracker-project.defaults.json` cleanly into the Hub."""
        pid = project_id.strip().lower()
        now_ms = int(time.time() * 1000)
        with self._lock:
            existing = self._projects.get(pid)
            if existing is None:
                return {"ok": False, "status": 404, "error": f"Project '{pid}' not found"}
            project_snap = dict(existing)

        target, err = self._resolve_project_defaults_file(project_snap)
        if err or target is None:
            return {"ok": False, "status": 400, "error": err or "Invalid defaults path"}
        if not target.is_file():
            return {"ok": False, "status": 404, "error": f"Defaults file not found: {target}"}

        try:
            disk_doc = json.loads(target.read_text(encoding="utf-8"))
            if not isinstance(disk_doc, dict):
                return {"ok": False, "status": 400, "error": "Defaults file must contain a JSON object"}
        except Exception as exc:
            return {"ok": False, "status": 400, "error": f"Could not parse defaults file: {exc}"}

        disk_hash = compute_project_defaults_hash(disk_doc)
        cats = [str(c).strip() for c in (disk_doc.get("categories") or []) if isinstance(c, str) and c.strip()]
        if not cats:
            cats = list((disk_doc.get("modelOverrides") or {}).keys()) or ["hands"]
        overrides = {
            str(k): str(v)
            for k, v in (disk_doc.get("modelOverrides") or {}).items()
            if isinstance(k, str) and isinstance(v, str) and v.strip()
        }
        prod_models = _clean_production_models(disk_doc.get("productionModels"))
        model_params = _clean_model_params_map(disk_doc.get("modelParamOverrides"))
        actions = [str(a).strip() for a in (disk_doc.get("actions") or []) if isinstance(a, str) and a.strip()]
        bindings = dict(disk_doc.get("actionBindings") or {}) if isinstance(disk_doc.get("actionBindings"), dict) else {}

        with self._lock:
            cur = self._projects.get(pid)
            if cur is None:
                return {"ok": False, "status": 404, "error": f"Project '{pid}' not found"}
            updated = dict(cur)
            updated["categories"] = list(dict.fromkeys(cats))
            updated["modelOverrides"] = overrides
            if prod_models:
                updated["productionModels"] = prod_models
            else:
                updated.pop("productionModels", None)
            updated["modelParamOverrides"] = model_params
            updated["actions"] = list(dict.fromkeys(actions))
            updated["actionBindings"] = bindings
            updated["activeStackId"] = disk_doc.get("activeStackId") if isinstance(disk_doc.get("activeStackId"), str) else None
            updated["interactionConfig"] = disk_doc.get("interactionConfig") if isinstance(disk_doc.get("interactionConfig"), dict) else None
            updated["calibrationOverrides"] = disk_doc.get("calibrationOverrides") if isinstance(disk_doc.get("calibrationOverrides"), dict) else None
            updated["actionShapers"] = disk_doc.get("actionShapers") if isinstance(disk_doc.get("actionShapers"), dict) else None
            if isinstance(disk_doc.get("coordinateGraph"), dict):
                updated["coordinateGraph"] = dict(disk_doc["coordinateGraph"])
            else:
                updated.pop("coordinateGraph", None)
            if isinstance(disk_doc.get("recipe"), dict):
                updated["recipe"] = dict(disk_doc["recipe"])
            else:
                updated.pop("recipe", None)
            updated["bundledHash"] = disk_hash
            updated["updatedAtMs"] = max(now_ms, int(cur.get("updatedAtMs") or 0) + 1)
            self._projects[pid] = updated
            self._persist_projects_unlocked()
            out_record = dict(updated)
            out_all = sorted(
                (dict(p) for p in self._projects.values()),
                key=lambda p: (-(int(p.get("lastSeenAtMs") or 0)), str(p.get("id") or "")),
            )

        self.broadcast_control_event(
            {
                "type": "project_defaults_synced",
                "projectId": pid,
                "bundledHash": disk_hash,
                "defaultsPath": str(project_snap.get("defaultsPath") or ""),
                "reloaded": True,
                "updatedAtMs": out_record["updatedAtMs"],
            }
        )
        self.broadcast_control_event(
            {"type": "projects_updated", "projectId": pid, "updatedAtMs": out_record["updatedAtMs"]}
        )
        return {
            "ok": True,
            "status": 200,
            "projectId": pid,
            "bundledHash": disk_hash,
            "defaults": disk_doc,
            "project": out_record,
            "projects": out_all,
        }

    def relay_project_readout(self, project_id: str, readout: dict[str, Any] | None) -> dict[str, Any]:
        """Latest-wins ~10Hz cross-tab Readout relay (strictly silent in hub logs)."""
        pid = project_id.strip().lower()
        if not pid or not PROJECT_ID_RE.match(pid):
            return {"ok": False, "error": "Invalid projectId"}
        if not isinstance(readout, dict) or not isinstance(readout.get("verdict"), str):
            return {"ok": False, "error": "Readout payload must be an object with a verdict string"}
        now_ms = int(time.time() * 1000)
        now_mono = time.monotonic()
        clean_readout = dict(readout)
        clean_readout.setdefault("id", pid)
        sig = f"{clean_readout.get('id')}|{clean_readout.get('state')}|{clean_readout.get('verdict')}|{clean_readout.get('reason')}"
        should_emit = False
        with self._lock:
            self._project_readouts[pid] = clean_readout
            last_mono, last_sig = self._project_readout_emit_state.get(pid, (0.0, ""))
            if sig != last_sig or (now_mono - last_mono) >= 0.10:
                self._project_readout_emit_state[pid] = (now_mono, sig)
                should_emit = True
        if should_emit:
            self.broadcast_control_event(
                {
                    "type": "project_readout",
                    "projectId": pid,
                    "readout": clean_readout,
                    "updatedAtMs": now_ms,
                }
            )
        return {"ok": True, "projectId": pid, "relayed": should_emit}

    def get_project_readout(self, project_id: str) -> dict[str, Any]:
        pid = project_id.strip().lower()
        with self._lock:
            ro = self._project_readouts.get(pid)
            return {"ok": True, "projectId": pid, "readout": dict(ro) if isinstance(ro, dict) else None}

    # ------------------------------------------------------------------
    # Persisted Custom ONNX Model Hydration & Worker IPC Hot-Sync (Phases 4-6a)
    # ------------------------------------------------------------------
    def _hydrate_custom_models_from_disk(self, data_dir: Path | None = None) -> int:
        from router.plugin_registry import ModelRunnerPlugin
        from trainer.custom_registry import load_custom_models

        target_dir = data_dir or self._custom_models_data_dir
        entries = load_custom_models(target_dir)
        active_ids: set[str] = set()
        next_temporal_entries: dict[str, dict[str, Any]] = {}
        next_coreml_det_entries: dict[str, dict[str, Any]] = {}

        for entry in entries:
            mid = str(entry.get("id") or "").strip().lower()
            if not mid:
                continue
            active_ids.add(mid)
            kind = str(entry.get("kind") or "custom-temporal")
            modality = str(entry.get("modality") or ("objects" if kind == "custom-detector" else "hands"))
            name = str(entry.get("name") or mid)
            onnx_path = Path(str(entry.get("onnxPath") or ""))
            raw_coreml = str(entry.get("coremlPath") or "").strip()
            coreml_path: Path | None = Path(raw_coreml) if raw_coreml else None
            if coreml_path is None and onnx_path.name:
                for ext in (".mlpackage", ".mlmodelc"):
                    cand = onnx_path.with_suffix(ext)
                    if cand.exists():
                        coreml_path = cand
                        break
            try:
                mtime_ns = onnx_path.stat().st_mtime_ns if onnx_path.is_file() else 0
            except OSError:
                mtime_ns = 0
            try:
                coreml_mtime_ns = coreml_path.stat().st_mtime_ns if (coreml_path and coreml_path.exists()) else 0
            except OSError:
                coreml_mtime_ns = 0
            rev_key = (
                f"{onnx_path}:{mtime_ns}:{coreml_path}:{coreml_mtime_ns}:"
                f"{entry.get('updatedAtMs') or entry.get('createdAtMs') or 0}:"
                f"{entry.get('classes')}:{entry.get('outputFormat')}:{entry.get('inputSize')}"
            )
            if self._custom_model_revisions.get(mid) != rev_key:
                self._custom_model_revisions[mid] = rev_key
                self._custom_detector_runners.pop(mid, None)
                self._custom_fewshot_runners.pop(mid, None)
                self._custom_temporal_runners.pop(mid, None)

            if kind == "custom-detector":
                use_native_ane_coreml = bool(
                    sys.platform == "darwin"
                    and coreml_path is not None
                    and coreml_path.exists()
                    and self._apple_vision.available()
                )
                if use_native_ane_coreml and coreml_path is not None:
                    next_coreml_det_entries[mid] = {
                        "coremlPath": str(coreml_path),
                        "onnxPath": str(onnx_path) if onnx_path.is_file() else "",
                        "entry": dict(entry),
                        "classes": [str(c) for c in (entry.get("classes") or [])],
                        "confThreshold": float(entry.get("confThreshold") or 0.25),
                    }
                    self.registry.register_runner(
                        ModelRunnerPlugin(
                            id=mid,
                            category=modality,
                            label=f"{name} (Custom ANE CoreML)",
                            short_label=name[:22],
                            runtime="coreml-ane",
                            runtime_tag="ANE CoreML",
                            lane="fast-60hz",
                            tier="custom",
                            notes=f"Native Apple Neural Engine .mlpackage detector ({len(entry.get('classes') or [])} classes)",
                            backend_task=modality,
                            ane_task="coreml-objects",
                            signature=f"{mid}:coreml-v1",
                            worker_pool="native-ane",
                            is_available=lambda p=coreml_path: p.exists() and self._apple_vision.available(),
                            status_detail=lambda avail, p=coreml_path: "Ready (Native ANE CoreML Detector)" if avail else f"Missing CoreML package: {p.name}",
                            run=None,
                        )
                    )
                    continue

                def _make_det_runner(m_id: str, e_doc: dict[str, Any]):
                    def _run_det(ctx: Any, sub: dict[str, Any]) -> float | None:
                        runner = self._custom_detector_runners.get(m_id)
                        if runner is None:
                            from router.runners.custom_detector_runner import CustomDetectorOnnxRunner

                            runner = CustomDetectorOnnxRunner(e_doc)
                            self._custom_detector_runners[m_id] = runner
                        bgr = ctx.get_bgr()
                        if bgr is None:
                            return None
                        params = ctx.params_for(m_id, "objects") if hasattr(ctx, "params_for") else {}
                        conf_th = float(params["confThreshold"]) if isinstance(params.get("confThreshold"), (int, float)) else None
                        iou_th = float(params["iouThreshold"]) if isinstance(params.get("iouThreshold"), (int, float)) else None
                        max_det = int(params["maxDet"]) if isinstance(params.get("maxDet"), (int, float)) else None
                        res = runner.infer_bgr(
                            bgr,
                            conf=conf_th,
                            iou=iou_th,
                            max_det=max_det,
                        )
                        if not res.get("ok"):
                            sub.setdefault("_auditMeta", {})["objects"] = {
                                "lastError": str(res.get("error") or f"{m_id} inference failed"),
                            }
                            return None
                        sub["objects"] = res.get("objects") or []
                        sub["activeEngines"]["objects"] = m_id
                        sub["timingsMs"][m_id] = res.get("latencyMs", 0.0)
                        sub.setdefault("_auditMeta", {})["objects"] = {
                            "appliedParams": {
                                "confThreshold": conf_th if conf_th is not None else runner.default_conf,
                                "iouThreshold": iou_th if iou_th is not None else runner.default_iou,
                                "maxDet": max_det if max_det is not None else 32,
                            },
                            "ignoredParams": [],
                        }
                        return float(res.get("latencyMs", 0.0))

                    return _run_det

                self.registry.register_runner(
                    ModelRunnerPlugin(
                        id=mid,
                        category=modality,
                        label=f"{name} (Custom Detector)",
                        short_label=name[:22],
                        runtime="onnx-coreml",
                        runtime_tag="ORT CoreML",
                        lane="fast-60hz",
                        tier="custom",
                        notes=f"Custom trained ONNX object detector ({len(entry.get('classes') or [])} classes)",
                        backend_task=modality,
                        signature=f"{mid}:v1",
                        worker_pool="worker-onnx",
                        is_available=lambda p=onnx_path: p.is_file(),
                        status_detail=lambda avail, p=onnx_path: "Ready (Custom ONNX Detector)" if avail else f"Missing ONNX: {p.name}",
                        run=_make_det_runner(mid, dict(entry)),
                    )
                )
            elif kind == "custom-fewshot":
                def _make_fs_runner(m_id: str, e_doc: dict[str, Any]):
                    def _run_fs(ctx: Any, sub: dict[str, Any]) -> float | None:
                        runner = self._custom_fewshot_runners.get(m_id)
                        if runner is None:
                            from router.runners.custom_fewshot_runner import CustomFewShotOnnxRunner

                            runner = CustomFewShotOnnxRunner(e_doc)
                            self._custom_fewshot_runners[m_id] = runner
                        bgr = ctx.get_bgr()
                        if bgr is None:
                            return None
                        params = ctx.params_for(m_id, "objects") if hasattr(ctx, "params_for") else {}
                        conf_th = float(params["confThreshold"]) if isinstance(params.get("confThreshold"), (int, float)) else None
                        res = runner.classify_bgr(bgr, conf_threshold=conf_th)
                        if not res.get("ok"):
                            sub.setdefault("_auditMeta", {})["objects"] = {
                                "lastError": str(res.get("error") or f"{m_id} few-shot inference failed"),
                            }
                            return None
                        top_cls = str(res.get("topClass") or "")
                        conf = float(res.get("confidence") or 0.0)
                        active_ev = res.get("activeEvent")
                        sub.setdefault("customOutputs", {})[m_id] = {
                            "engineId": m_id,
                            "label": top_cls,
                            "scalar": conf,
                            "labels": [active_ev] if active_ev else [],
                            "raw": res,
                        }
                        if active_ev:
                            sub["objects"] = [
                                {
                                    "trackId": f"fs-{m_id}",
                                    "label": str(active_ev),
                                    "score": round(conf, 3),
                                    "bbox": {"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8},
                                    "promptSource": "visual-exemplar",
                                    "engineId": m_id,
                                }
                            ]
                        else:
                            sub["objects"] = []
                        sub["activeEngines"]["objects"] = m_id
                        sub["timingsMs"][m_id] = res.get("latencyMs", 0.0)
                        return float(res.get("latencyMs", 0.0))

                    return _run_fs

                self.registry.register_runner(
                    ModelRunnerPlugin(
                        id=mid,
                        category=modality,
                        label=f"{name} (Few-Shot ONNX)",
                        short_label=name[:22],
                        runtime="onnx-coreml",
                        runtime_tag="ORT Few-Shot",
                        lane="fast-60hz",
                        tier="custom",
                        notes=f"Custom trained few-shot visual classifier ({len(entry.get('classes') or [])} classes)",
                        backend_task=modality,
                        signature=f"{mid}:v1",
                        worker_pool="worker-onnx",
                        is_available=lambda p=onnx_path: p.is_file(),
                        status_detail=lambda avail, p=onnx_path: "Ready (Few-Shot ONNX)" if avail else f"Missing ONNX: {p.name}",
                        run=_make_fs_runner(mid, dict(entry)),
                    )
                )
            else:
                # Gear 1 temporal classifiers execute as post-landmark sidecars AFTER Stage-1
                # hands/pose/face detection + enrichment so they receive real landmarks without
                # ever evicting the primary landmark detector.
                next_temporal_entries[mid] = dict(entry)
                self.registry.register_runner(
                    ModelRunnerPlugin(
                        id=mid,
                        category=modality,
                        label=f"{name} (Custom Temporal)",
                        short_label=name[:22],
                        runtime="onnx-cpu",
                        runtime_tag="ONNX <1ms",
                        lane="fast-60hz",
                        tier="custom",
                        notes=f"Custom trained 1D-TCN temporal classifier ({entry.get('featureProfile') or 'hand-v1'})",
                        backend_task=mid,
                        signature=f"{mid}:v1",
                        worker_pool="worker-onnx",
                        is_available=lambda p=onnx_path: p.is_file(),
                        status_detail=lambda avail, p=onnx_path: "Ready (Custom Temporal ONNX)" if avail else f"Missing ONNX: {p.name}",
                        run=None,
                    )
                )

        self._custom_temporal_entries = next_temporal_entries
        self._custom_detector_coreml_entries = next_coreml_det_entries

        # Unregister deleted custom plugins from the live catalog & prune runner caches
        stale_ids = (
            (self._hydrated_custom_ids - active_ids)
            | (set(self._custom_temporal_runners.keys()) - active_ids)
            | (set(self._custom_detector_runners.keys()) - active_ids)
            | (set(self._custom_fewshot_runners.keys()) - active_ids)
        )
        for stale in stale_ids:
            self.registry.unregister_runner(stale)
            self._custom_temporal_runners.pop(stale, None)
            self._custom_detector_runners.pop(stale, None)
            self._custom_fewshot_runners.pop(stale, None)
            self._custom_model_revisions.pop(stale, None)
        self._hydrated_custom_ids = set(active_ids)
        return len(active_ids)

    def _hydrate_active_exemplar_pack_from_disk(self, data_dir: Path | None = None) -> str | None:
        """Restores any persisted active project exemplar pack without importing torch eagerly at boot.

        When running in `ml_worker.py` (inproc), stages the pack so the very first `run_objects()`
        call after spawn or idle recycle auto-binds from the checkpoint-keyed `.npz` cache.
        """
        from trainer.exemplar_packs import get_active_exemplar_pack

        target_dir = data_dir or self._custom_models_data_dir
        active = get_active_exemplar_pack(target_dir)
        if active and active.get("projectId"):
            pid = str(active["projectId"])
            eng = str(active.get("engineId") or "backend:yoloe-26")
            self._sota.objects.stage_exemplar_pack_for_hydration(
                pid,
                engine_id=eng,
                data_dir=target_dir,
            )
            return pid
        return None

    def load_exemplar_pack(
        self,
        project_id: str | None,
        *,
        clear: bool = False,
        engine_id: str | None = None,
        data_dir: Path | None = None,
        persist_active: bool = True,
    ) -> dict[str, Any]:
        """Activates (or clears) a persistent multi-label project exemplar pack across router & ML workers."""
        from trainer.exemplar_packs import set_active_exemplar_pack

        target_dir = Path(data_dir) if data_dir is not None else self._custom_models_data_dir
        cur_eng = str((self.routing.get("objects") or {}).get("primaryEngineId") or "backend:yoloe-26")
        eng = engine_id or (cur_eng if cur_eng in ("backend:yoloe-26", "backend:yoloe-26m") else "backend:yoloe-26")

        if persist_active:
            set_active_exemplar_pack(None if clear else project_id, engine_id=eng, data_dir=target_dir)

        if self._ml_supervisor is not None and self.worker_mode == "subprocess":
            # Always keep local lightweight state staged + hot-sync BOTH live realtime & heavy pools
            self._sota.objects.stage_exemplar_pack_for_hydration(
                None if clear else project_id,
                engine_id=eng,
                data_dir=target_dir,
            )
            primary_pool = "heavy" if eng == "backend:yoloe-26m" else "realtime"
            other_pool = "realtime" if primary_pool == "heavy" else "heavy"
            worker_synced = False
            worker_res: dict[str, Any] = {}
            any_worker_error: str | None = None
            for pool_name in (primary_pool, other_pool):
                pool = self._ml_supervisor.get_pool(pool_name)
                if not pool._is_child_alive(pool._child):
                    continue
                pool_eng = "backend:yoloe-26m" if pool_name == "heavy" else "backend:yoloe-26"
                try:
                    res = self._ml_supervisor.call_rpc(
                        pool_name,
                        "load_exemplar_pack",
                        {
                            "projectId": None if clear else project_id,
                            "clear": bool(clear),
                            "engineId": pool_eng,
                            "dataDir": str(target_dir),
                        },
                        timeout=20.0,
                    )
                    if pool_name == primary_pool:
                        worker_res = res
                        worker_synced = bool(res.get("ok"))
                    if not res.get("ok") and res.get("error"):
                        any_worker_error = str(res["error"])
                except Exception as exc:
                    if pool_name == primary_pool:
                        worker_res = {"ok": False, "error": str(exc)}
                    any_worker_error = str(exc)

            overall_ok = (any_worker_error is None) and (worker_res.get("ok", True) if worker_res else True)
            return {
                "ok": overall_ok,
                "projectId": None if clear else project_id,
                "cleared": bool(clear),
                "engineId": eng,
                "workerSynced": worker_synced,
                **({"error": any_worker_error} if any_worker_error else {}),
                **({k: v for k, v in worker_res.items() if k not in ("ok", "projectId", "engineId", "error")} if isinstance(worker_res, dict) else {}),
            }

        return self._sota.objects.load_exemplar_pack(
            None if clear else project_id,
            data_dir=target_dir,
            engine_id=eng,
            clear=clear,
        )

    def _run_custom_temporal_inproc(
        self,
        model_id: str,
        entry: dict[str, Any],
        frame: dict[str, Any],
    ) -> dict[str, Any] | None:
        runner = self._custom_temporal_runners.get(model_id)
        if runner is None:
            from router.runners.custom_temporal_runner import CustomTemporalOnnxRunner

            runner = CustomTemporalOnnxRunner(entry)
            self._custom_temporal_runners[model_id] = runner
        return runner.step_frame(frame)

    def infer_custom_temporal(self, model_id: str, frame: dict[str, Any]) -> dict[str, Any]:
        """Executes a `custom-temporal:<id>` ONNX model in the `realtime` worker pool (or inproc)."""
        mid = model_id.strip().lower()
        if self._ml_supervisor is not None and self.worker_mode == "subprocess":
            return self._ml_supervisor.call_rpc(
                "realtime",
                "infer_custom_temporal",
                {"modelId": mid, "frame": frame},
            )
        from trainer.custom_registry import get_custom_model

        entry = get_custom_model(mid, self._custom_models_data_dir)
        if entry is None:
            return {"ok": False, "error": f"Unknown custom temporal model: {mid}"}
        out = self._run_custom_temporal_inproc(mid, entry, frame)
        return out if isinstance(out, dict) else {"ok": False, "error": "Temporal inference failed"}

    def infer_custom_detector_onnx(
        self,
        model_id: str,
        jpeg_bytes: bytes,
        *,
        mirror_x: bool = True,
        conf: float | None = None,
        iou: float | None = None,
        max_det: int | None = None,
    ) -> dict[str, Any]:
        """Executes a `custom-detector:<id>` sibling ONNX model in the `realtime` worker (or inproc).

        Used both directly and as a transparent ANE -> ORT CoreML fallback without ever importing
        `onnxruntime` into the `:8770` Hub parent.
        """
        mid = model_id.strip().lower()
        if self._ml_supervisor is not None and self.worker_mode == "subprocess":
            try:
                return self._ml_supervisor.call_rpc(
                    "realtime",
                    "infer_custom_detector",
                    {
                        "modelId": mid,
                        "mirrorX": bool(mirror_x),
                        "conf": conf,
                        "iou": iou,
                        "maxDet": max_det,
                    },
                    payload=jpeg_bytes,
                )
            except Exception as exc:
                return {"ok": False, "error": str(exc), "objects": []}

        from trainer.custom_registry import get_custom_model

        entry = get_custom_model(mid, self._custom_models_data_dir)
        if entry is None:
            coreml_meta = self._custom_detector_coreml_entries.get(mid)
            entry = coreml_meta.get("entry") if isinstance(coreml_meta, dict) else None
        if not isinstance(entry, dict):
            return {"ok": False, "error": f"Unknown custom detector model: {mid}", "objects": []}
        bgr = self._sota.decode_bgr(jpeg_bytes, bool(mirror_x))
        if bgr is None:
            return {"ok": False, "error": "Failed to decode JPEG for custom detector", "objects": []}
        runner = self._custom_detector_runners.get(mid)
        if runner is None:
            from router.runners.custom_detector_runner import CustomDetectorOnnxRunner

            runner = CustomDetectorOnnxRunner(entry)
            self._custom_detector_runners[mid] = runner
        return runner.infer_bgr(bgr, conf=conf, iou=iou, max_det=max_det)

    def _run_post_landmark_temporals(
        self,
        patch: dict[str, Any],
        *,
        routing_snap: dict[str, Any] | None = None,
        model_params: dict[str, Any] | None = None,
        req_tasks: set[str] | None = None,
    ) -> None:
        """Executes active Gear 1 `custom-temporal:*` ONNX classifiers AFTER Stage-1 landmarks."""
        if not self._custom_temporal_entries:
            return
        targets: list[str] = []
        mp = model_params if isinstance(model_params, dict) else {}
        rt = routing_snap if isinstance(routing_snap, dict) else {}
        for mid in self._custom_temporal_entries:
            explicit_task = bool(req_tasks and mid in req_tasks)
            mp_cfg = mp.get(mid)
            enabled_via_params = isinstance(mp_cfg, dict) and mp_cfg.get("enabled", True) is not False
            enabled_via_routing = any(
                isinstance(slot, dict)
                and slot.get("enabled")
                and str(slot.get("primaryEngineId") or "").strip().lower() == mid
                for slot in rt.values()
            )
            if not (explicit_task or enabled_via_params or enabled_via_routing):
                continue
            entry = self._custom_temporal_entries[mid]
            profile = str(entry.get("featureProfile") or "hand-v1")
            has_landmarks = bool(
                explicit_task
                or ("hands" in patch and profile.startswith("hand"))
                or ("pose" in patch and profile.startswith("pose"))
                or ("face" in patch and profile.startswith("face"))
                or (profile == "holistic-v1" and ("hands" in patch or "pose" in patch or "face" in patch))
            )
            if has_landmarks:
                targets.append(mid)

        if not targets:
            return

        # Pass only lightweight landmark/frame fields over IPC (never raw base64 depth/masks!)
        slim_frame: dict[str, Any] = {}
        for key in ("hands", "pose", "poses", "face", "faces", "timestampMs", "frameSeq"):
            if key in patch:
                slim_frame[key] = patch[key]

        for mid in targets:
            try:
                out = self.infer_custom_temporal(mid, slim_frame)
            except Exception as exc:
                self.registry.record_direct_run(mid, None, 0, error=str(exc))
                continue
            if not isinstance(out, dict) or not out.get("ok"):
                err = str(out.get("error") if isinstance(out, dict) else "Temporal inference failed")
                self.registry.record_direct_run(mid, None, 0, error=err)
                continue
            top_cls = str(out.get("topClass") or "")
            conf = float(out.get("confidence") or 0.0)
            active_ev = out.get("activeEvent")
            lat_ms = float(out.get("latencyMs") or 0.0)
            patch.setdefault("customOutputs", {})[mid] = {
                "engineId": mid,
                "label": top_cls,
                "scalar": conf,
                "labels": [str(active_ev)] if active_ev else [],
                "raw": out,
            }
            patch.setdefault("timingsMs", {})[mid] = round(lat_ms, 2)
            self._record_latency(mid, lat_ms)
            self.registry.record_direct_run(
                mid,
                lat_ms,
                1 if active_ev else 0,
                applied_params={"featureProfile": out.get("featureProfile")},
                ignored_params=[],
                error="",
            )

    def sync_custom_models(self, data_dir: Path | None = None) -> dict[str, Any]:
        """Re-hydrates custom models from disk and hot-syncs any live `realtime` ml_worker subprocess."""
        if data_dir is not None:
            self._custom_models_data_dir = Path(data_dir)
        count = self._hydrate_custom_models_from_disk(self._custom_models_data_dir)
        worker_synced = False
        if self._ml_supervisor is not None:
            pool = self._ml_supervisor.get_pool("realtime")
            if pool._is_child_alive(pool._child):
                try:
                    self._ml_supervisor.call_rpc(
                        "realtime",
                        "sync_custom_models",
                        {"dataDir": str(self._custom_models_data_dir)},
                        timeout=5.0,
                    )
                    worker_synced = True
                except Exception:
                    worker_synced = False
        self.broadcast_control_event(
            {"type": "models_updated", "key": "custom-models", "count": count, "updatedAtMs": int(time.time() * 1000)}
        )
        return {"ok": True, "count": count, "workerSynced": worker_synced}

    def heartbeat_project(self, project_id: str, url: str | None = None) -> dict[str, Any]:
        pid = project_id.strip().lower()
        now_ms = int(time.time() * 1000)
        with self._lock:
            existing = self._projects.get(pid)
            if existing is None:
                return {"ok": False, "error": f"Project '{pid}' not found"}
            existing["lastSeenAtMs"] = now_ms
            if url and isinstance(url, str) and url.strip():
                existing["url"] = url.strip()[:260]
            return {"ok": True, "projectId": pid, "lastSeenAtMs": now_ms, "updatedAtMs": existing.get("updatedAtMs")}

    def delete_project(self, project_id: str) -> dict[str, Any]:
        pid = project_id.strip().lower()
        with self._lock:
            removed = self._projects.pop(pid, None)
            if removed is None:
                return {"ok": False, "error": f"Project '{pid}' not found"}
            self._persist_projects_unlocked()
            out_all = sorted(
                (dict(p) for p in self._projects.values()),
                key=lambda p: (-(int(p.get("lastSeenAtMs") or 0)), str(p.get("id") or "")),
            )
        self.broadcast_control_event({"type": "projects_updated", "projectId": pid, "deleted": True, "updatedAtMs": int(time.time() * 1000)})
        return {"ok": True, "deletedId": pid, "projects": out_all}

    @staticmethod
    def _sanitize_scope_token(raw: str | None, default: str) -> str:
        tok = re.sub(r"[^a-zA-Z0-9._-]+", "-", str(raw or "").strip()).strip("-.")[:64]
        return tok or default

    def _stage_cal_scoped_path(self, rig_id: str, project_id: str | None) -> Path:
        norm_rig = self._sanitize_scope_token(rig_id, "default")
        norm_proj = self._sanitize_scope_token(project_id, "") if project_id else None
        if norm_rig == "default" and not norm_proj:
            return self._stage_cal_path
        cal_dir = self._stage_cal_path.parent / "stage-calibrations"
        fname = f"{norm_rig}__{norm_proj}.json" if norm_proj else f"{norm_rig}.json"
        return cal_dir / fname

    def _load_stage_calibration_from(self, path: Path) -> dict[str, Any] | None:
        try:
            if path.is_file():
                parsed = json.loads(path.read_text(encoding="utf-8"))
                return parsed if isinstance(parsed, dict) else None
        except (OSError, ValueError):
            pass
        return None

    def _load_stage_calibration(self) -> dict[str, Any] | None:
        return self._load_stage_calibration_from(self._stage_cal_path)

    def _list_calibration_rigs_unlocked(self) -> list[str]:
        rigs = {"default"}
        cal_dir = self._stage_cal_path.parent / "stage-calibrations"
        try:
            if cal_dir.is_dir():
                for f in cal_dir.glob("*.json"):
                    stem = f.stem
                    rigs.add(stem.split("__", 1)[0])
        except OSError:
            pass
        return sorted(rigs)

    def get_stage_calibration(
        self,
        *,
        rig_id: str | None = None,
        project_id: str | None = None,
    ) -> dict[str, Any]:
        norm_rig = self._sanitize_scope_token(rig_id, "default")
        norm_proj = self._sanitize_scope_token(project_id, "") if project_id else None
        with self._lock:
            inherited = False
            if norm_rig == "default" and not norm_proj:
                doc = dict(self._stage_calibration) if self._stage_calibration else None
            else:
                doc = self._load_stage_calibration_from(self._stage_cal_scoped_path(norm_rig, norm_proj))
                if doc is None and norm_proj:
                    # Fall back cleanly to the shared physical rig calibration if project has no override
                    rig_path = self._stage_cal_scoped_path(norm_rig, None)
                    doc = (
                        dict(self._stage_calibration)
                        if norm_rig == "default" and self._stage_calibration
                        else self._load_stage_calibration_from(rig_path)
                    )
                    if doc is not None:
                        inherited = True
            coord_graph = doc.get("coordinateGraph") if isinstance(doc, dict) else None
            return {
                "ok": True,
                "rigId": norm_rig,
                "projectId": norm_proj,
                "inheritedFromRig": inherited,
                "calibration": doc,
                "coordinateGraph": coord_graph if isinstance(coord_graph, dict) else None,
                "availableRigs": self._list_calibration_rigs_unlocked(),
            }

    def save_stage_calibration(
        self,
        payload: dict[str, Any] | None,
        *,
        rig_id: str | None = None,
        project_id: str | None = None,
    ) -> dict[str, Any]:
        raw_rig = rig_id or (payload.get("rigId") if isinstance(payload, dict) else None)
        raw_proj = project_id if project_id is not None else (payload.get("projectId") if isinstance(payload, dict) else None)
        norm_rig = self._sanitize_scope_token(raw_rig, "default")
        norm_proj = self._sanitize_scope_token(raw_proj, "") if raw_proj else None
        target_path = self._stage_cal_scoped_path(norm_rig, norm_proj)
        is_default_scope = norm_rig == "default" and not norm_proj

        with self._lock:
            if payload is None or payload.get("clear") is True or (
                isinstance(payload, dict)
                and "calibration" in payload
                and payload.get("calibration") is None
                and payload.get("coordinateGraph") is None
            ):
                if is_default_scope:
                    self._stage_calibration = None
                    self._scene_graph.set_stage_box(None)
                try:
                    if target_path.is_file():
                        target_path.unlink()
                except OSError:
                    pass
                rigs = self._list_calibration_rigs_unlocked()
                saved_doc = None
            else:
                cal = payload.get("calibration") if isinstance(payload.get("calibration"), dict) else None
                graph = payload.get("coordinateGraph") if isinstance(payload.get("coordinateGraph"), dict) else None
                if cal is not None:
                    saved_doc = dict(cal)
                    if graph is not None:
                        saved_doc["coordinateGraph"] = dict(graph)
                elif graph is not None:
                    saved_doc = {
                        "rigId": norm_rig,
                        "projectId": norm_proj,
                        "stageBoxM": graph.get("stageBoxM"),
                        "coordinateGraph": dict(graph),
                    }
                else:
                    saved_doc = dict(payload)
                if is_default_scope:
                    self._stage_calibration = dict(saved_doc)
                    self._scene_graph.set_stage_box(saved_doc.get("stageBoxM"))
                try:
                    target_path.parent.mkdir(parents=True, exist_ok=True)
                    target_path.write_text(json.dumps(saved_doc, indent=2), encoding="utf-8")
                except OSError:
                    pass
                rigs = self._list_calibration_rigs_unlocked()

        self.broadcast_control_event(
            {
                "type": "stage_calibration_updated",
                "rigId": norm_rig,
                "projectId": norm_proj,
                "updatedAtMs": int(time.time() * 1000),
            }
        )
        return {
            "ok": True,
            "rigId": norm_rig,
            "projectId": norm_proj,
            "calibration": dict(saved_doc) if isinstance(saved_doc, dict) else None,
            "coordinateGraph": (
                dict(saved_doc["coordinateGraph"])
                if isinstance(saved_doc, dict) and isinstance(saved_doc.get("coordinateGraph"), dict)
                else None
            ),
            "availableRigs": rigs,
        }

    def attach_vmc_bridge(self, bridge: Any) -> None:
        self._vmc_bridge = bridge

    def add_broadcast_listener(self, cb: Any) -> None:
        with self._lock:
            if cb not in self._broadcast_listeners:
                self._broadcast_listeners.append(cb)

    def remove_broadcast_listener(self, cb: Any) -> None:
        with self._lock:
            if cb in self._broadcast_listeners:
                self._broadcast_listeners.remove(cb)

    def _load_custom_profiles(self) -> dict[str, dict[str, Any]]:
        try:
            if self._profiles_path.is_file():
                raw = json.loads(self._profiles_path.read_text(encoding="utf-8"))
                if isinstance(raw, list):
                    return {str(p["id"]): p for p in raw if isinstance(p, dict) and p.get("id")}
                if isinstance(raw, dict):
                    return {str(k): v for k, v in raw.items() if isinstance(v, dict)}
        except (OSError, ValueError):
            pass
        return {}

    def _save_custom_profiles(self) -> None:
        try:
            self._profiles_path.parent.mkdir(parents=True, exist_ok=True)
            self._profiles_path.write_text(
                json.dumps(list(self._custom_profiles.values()), indent=2),
                encoding="utf-8",
            )
        except OSError:
            pass

    def get_profiles(self) -> dict[str, Any]:
        with self._lock:
            return {
                "ok": True,
                "activeProfileId": self.active_profile_id,
                "profiles": [dict(p) for p in self._custom_profiles.values()],
            }

    def save_profile(self, profile: dict[str, Any]) -> dict[str, Any]:
        pid = str(profile.get("id") or "").strip()
        if not pid:
            return {"ok": False, "error": "Profile requires non-empty id"}
        with self._lock:
            self._custom_profiles[pid] = dict(profile)
            self._save_custom_profiles()
        return {"ok": True, "profile": profile, "profiles": self.get_profiles()["profiles"]}

    def apply_profile(self, profile_id: str) -> dict[str, Any]:
        with self._lock:
            prof = self._custom_profiles.get(profile_id)
        if not prof:
            return {"ok": False, "error": f"Unknown profileId '{profile_id}'"}
        enabled = set(prof.get("enabledModalities") or [])
        overrides = prof.get("routerOverrides") or {}
        cal = prof.get("calibrationOverrides") or {}
        with self._lock:
            for mod in self.routing:
                ov = overrides.get(mod) or {}
                self.routing[mod]["enabled"] = bool(ov.get("enabled", mod in enabled))
                if ov.get("primaryEngineId"):
                    self.routing[mod]["primaryEngineId"] = self.registry.resolve_id(str(ov["primaryEngineId"]))
                if "fallbackEngineId" in ov:
                    self.routing[mod]["fallbackEngineId"] = ov["fallbackEngineId"]
            if isinstance(cal.get("darkRoomBoost"), bool):
                self.dark_room_boost = cal["darkRoomBoost"]
            if isinstance(cal.get("operatorLockMode"), str):
                self._scene_graph.operator_lock_mode = cal["operatorLockMode"]
            if isinstance(cal.get("maxSubjects"), int):
                self._scene_graph.max_subjects = max(1, min(12, cal["maxSubjects"]))
            if isinstance(cal.get("openVocabPrompts"), list):
                self.open_vocab_prompts = [str(p) for p in cal["openVocabPrompts"] if str(p).strip()]
            self.active_profile_id = profile_id
        state = self.get_router_state()
        state["appliedProfile"] = prof
        return state

    # ------------------------------------------------------------------
    # Dynamic Registry Endpoint (`POST /api/registry/register`)
    # ------------------------------------------------------------------
    def register_external(self, payload: dict[str, Any]) -> dict[str, Any]:
        res = self.registry.register_external(payload)
        if res.get("ok"):
            cat = str(res["category"])
            mid = str(res["registeredId"])
            with self._lock:
                if cat not in self.routing:
                    self.routing[cat] = {
                        "enabled": False,
                        "primaryEngineId": mid,
                        "fallbackEngineId": None,
                        "compareEngineId": None,
                    }
            res["engines"] = self.engine_catalog()
            res["categories"] = self.registry.list_categories()
        return res

    # ------------------------------------------------------------------
    # Empty Frame & Metrics
    # ------------------------------------------------------------------
    @staticmethod
    def _empty_frame() -> dict[str, Any]:
        return {
            "schemaVersion": 1,
            "frameSeq": 0,
            "timestampMs": int(time.time() * 1000),
            "source": {"kind": "backend-stream", "width": 0, "height": 0, "fps": 0, "mirrored": True},
            "hands": [],
            "face": None,
            "pose": None,
            "depth": None,
            "edges": None,
            "lines": [],
            "segmentation": None,
            "trackedPoints": [],
            "motionFlow": None,
            "normals": None,
            "subjects": [],
            "primarySubjectId": None,
            "faces": [],
            "poses": [],
            "objects": [],
            "instanceMasks": None,
            "bodyParts": None,
            "semantics": None,
            "audio": None,
            "calibration3d": None,
            "preprocess": None,
            "customOutputs": {},
            "routingStatus": {},
            "controls": {
                "active": False,
                "pointer": None,
                "panVelocity": {"x": 0, "y": 0},
                "scaleVelocity": 0,
                "headParallax": {"x": 0, "y": 0, "z": 0},
                "gesture": "idle",
                "pinchStrength": 0,
                "primaryTapSeq": 0,
                "dismissSeq": 0,
                "resetViewSeq": 0,
            },
            "activeEngines": {},
            "compare": None,
            "timingsMs": {},
        }

    def _record_latency(self, engine_id: str, ms: float) -> None:
        buf = self._latencies.setdefault(engine_id, deque(maxlen=40))
        buf.append(ms)

    def _latency_stats(self, engine_id: str) -> tuple[float | None, float | None]:
        buf = self._latencies.get(engine_id)
        if not buf:
            return None, None
        vals = sorted(buf)
        avg = sum(vals) / len(vals)
        p95 = vals[min(len(vals) - 1, int(len(vals) * 0.95))]
        return round(avg, 2), round(p95, 2)

    def capabilities(self) -> list[str]:
        caps = [
            "blackmagic-srt",
            "sse-stream",
            "external-ingest",
            "perception-router",
            "plugin-registry-v3",
            "multi-subject-mot",
            "defaults-v3",
            "projects-v1",
            "control-events",
            "studio-static",
            "projector-calibration",
            "vmc-osc-60hz",
        ]
        if self._broadcast_listeners or self._frame_variant_listeners:
            caps.append("ws-stream")
        if self._binary_field_listeners:
            caps.append("stfd-binary-fields")
        caps.append("osc-publisher")
        if self._apple_vision.available():
            caps.extend(["apple-vision-ane", "native-ane-60fps", "ane-4person-instances", "ane-ocr-barcodes", "ane-optical-flow"])
        if self._has_cv2 and self._has_numpy:
            caps.extend(["opencv-geometry", "optical-flow-lk", "apriltag-6dof", "dark-room-clahe"])
        if self._has_mediapipe:
            caps.append("mediapipe-python")
        if self._has_ort:
            caps.append("onnx-runtime")
        if self._has_rtmlib:
            caps.append("rtmw3d-133pt")
        if self._has_mlx:
            caps.append("apple-mlx")
        if self._has_mlx_vlm:
            caps.append("mlx-vlm")
        if self._has_ultralytics:
            caps.append("ultralytics-yoloe")
        if self._has_insightface:
            caps.append("insightface-reid")
        if (
            (MODELS_DIR / "depth-anything-v2-small-fp16.onnx").is_file()
            or (MODELS_DIR / "depth-anything-v3-small.onnx").is_file()
            or (MODELS_DIR / "depth-anything-v2-small.onnx").is_file()
            or (MODELS_DIR / "da3-small-onnx" / "onnx" / "model.onnx").is_file()
        ):
            caps.append("neural-video-depth")
        if (MODELS_DIR / "DepthAnythingV2SmallF16.mlpackage").exists() or (
            MODELS_DIR / "DepthAnything3Small.mlpackage"
        ).exists():
            caps.append("coreml-ane-depth")
        if (MODELS_DIR / "da2-metric-indoor-small" / "model.safetensors").is_file():
            caps.append("metric-indoor-depth")
        if (MODELS_DIR / "rvm_mobilenetv3_fp32.onnx").is_file() or (MODELS_DIR / "rvm_mobilenetv3_fp16.onnx").is_file():
            caps.append("rvm-hair-matting")
        if (MODELS_DIR / "silero_vad.onnx").is_file():
            caps.append("silero-vad-onnx")
        if self._ml_supervisor is not None:
            caps.append("ml-subprocess-supervisor")
        return caps

    def worker_status(self) -> dict[str, Any]:
        if self._ml_supervisor is not None:
            return self._ml_supervisor.status()
        return {"mode": "inproc", "pools": {}}

    def recycle_workers(self, pool_name: str | None = None) -> dict[str, Any]:
        if self._ml_supervisor is not None:
            return self._ml_supervisor.recycle(pool_name)
        self._sota.unload_all()
        return {"ok": True, "recycled": [], "workers": self.worker_status()}

    def _exec_plugin_in_worker(
        self,
        plugin: ModelRunnerPlugin,
        ctx: InferContext,
    ) -> tuple[float | None, dict[str, Any]]:
        assert self._ml_supervisor is not None
        pool_name = MlWorkerSupervisor.resolve_pool_name(plugin.worker_pool)
        if not pool_name:
            sub: dict[str, Any] = {"activeEngines": {}, "timingsMs": {}, "routingStatus": {}, "_auditMeta": {}}
            dt = plugin.run(ctx, sub) if plugin.run is not None else None
            return dt, sub
        # Route operator-isolated frame / distant-operator hand crop cleanly across worker process boundaries!
        worker_jpeg = ctx.infer_jpeg
        worker_model_params = ctx.model_params
        if plugin.category == "hands" and (ctx.operator_hands_crop_jpeg or ctx.operator_isolated_jpeg):
            worker_jpeg = ctx.operator_hands_crop_jpeg or ctx.operator_isolated_jpeg or ctx.infer_jpeg
            if ctx.operator_hands_crop_rect is not None:
                worker_model_params = {k: dict(v) for k, v in ctx.model_params.items()}
                worker_model_params.setdefault("hands", {})["_operatorCropRect"] = list(ctx.operator_hands_crop_rect)
        elif plugin.category in ("face", "pose") and ctx.operator_isolated_jpeg is not None:
            worker_jpeg = ctx.operator_isolated_jpeg
            if plugin.category == "pose" and ctx.operator_bbox_norm is not None:
                worker_model_params = {k: dict(v) for k, v in ctx.model_params.items()}
                worker_model_params.setdefault("pose", {})["_operatorBboxNorm"] = dict(ctx.operator_bbox_norm)

        resp = self._ml_supervisor.infer_plugin(
            pool_name=pool_name,
            engine_id=plugin.id,
            jpeg_bytes=worker_jpeg,
            mirror_x=ctx.mirror_x,
            edge_threshold=ctx.edge_threshold,
            dark_room_boost=ctx.dark_room_boost,
            open_vocab_prompts=ctx.open_vocab_prompts,
            vlm_prompt=ctx.vlm_prompt,
            routing_snap=ctx.routing_snap,
            req_tasks=ctx.req_tasks,
            model_params=worker_model_params,
            requested_signals=ctx.requested_signals,
            field_profile=ctx.field_profile,
        )
        if not resp.get("ok"):
            raise MlWorkerError(str(resp.get("error") or f"Worker inference failed for {plugin.id}"))
        raw_dims = resp.get("imageDims")
        if (
            isinstance(raw_dims, list)
            and len(raw_dims) == 2
            and isinstance(raw_dims[0], (int, float))
            and isinstance(raw_dims[1], (int, float))
            and raw_dims[0] > 0
            and raw_dims[1] > 0
        ):
            ctx._image_dims = (int(raw_dims[0]), int(raw_dims[1]))
        raw_dt = resp.get("dtMs")
        dt_ms = float(raw_dt) if isinstance(raw_dt, (int, float)) else None
        sub = resp.get("sub")
        return dt_ms, (sub if isinstance(sub, dict) else {})

    def engine_catalog(self) -> list[dict[str, Any]]:
        return self.registry.list_engines(self.routing, self._latency_stats)

    def get_router_state(self) -> dict[str, Any]:
        with self._lock:
            active_mods = [m for m, cfg in self.routing.items() if cfg.get("enabled")]
            return {
                "ok": True,
                "engines": self.engine_catalog(),
                "categories": self.registry.list_categories(),
                "routing": {k: dict(v) for k, v in self.routing.items()},
                "activeModalities": active_mods,
                "activeProfileId": self.active_profile_id,
                "mirrorX": self.mirror_x,
                "edgeThreshold": self.edge_threshold,
                "darkRoomBoost": self.dark_room_boost,
                "openVocabPrompts": list(self.open_vocab_prompts),
                "vlmPrompt": self.vlm_prompt,
                "operatorLockMode": self._scene_graph.operator_lock_mode,
                "pinnedSubjectId": self._scene_graph.pinned_subject_id,
            }

    def update_router(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            routing_patch = payload.get("routing")
            if isinstance(routing_patch, dict):
                for mod, patch in routing_patch.items():
                    if not isinstance(patch, dict):
                        continue
                    if mod not in self.routing:
                        self.routing[mod] = {
                            "enabled": False,
                            "primaryEngineId": "",
                            "fallbackEngineId": None,
                            "compareEngineId": None,
                        }
                    for key in ("enabled", "primaryEngineId", "fallbackEngineId", "compareEngineId"):
                        if key in patch:
                            val = patch[key]
                            if key == "primaryEngineId" and isinstance(val, str):
                                val = self.registry.resolve_id(val)
                            self.routing[mod][key] = val
            if isinstance(payload.get("mirrorX"), bool):
                self.mirror_x = payload["mirrorX"]
            if isinstance(payload.get("edgeThreshold"), (int, float)):
                self.edge_threshold = max(10, min(180, int(payload["edgeThreshold"])))
            if isinstance(payload.get("darkRoomBoost"), bool):
                self.dark_room_boost = payload["darkRoomBoost"]
            if isinstance(payload.get("openVocabPrompts"), list):
                self.open_vocab_prompts = [str(p).strip() for p in payload["openVocabPrompts"] if str(p).strip()]
            if isinstance(payload.get("vlmPrompt"), str) and payload["vlmPrompt"].strip():
                self.vlm_prompt = payload["vlmPrompt"].strip()
            if isinstance(payload.get("operatorLockMode"), str):
                self._scene_graph.operator_lock_mode = payload["operatorLockMode"]
            if "pinnedSubjectId" in payload:
                val = payload["pinnedSubjectId"]
                self._scene_graph.pinned_subject_id = str(val) if val else None
        return self.get_router_state()

    # ------------------------------------------------------------------
    # Native Camera, Apple Vision Batch Application & Scene Graph Fusion
    # ------------------------------------------------------------------
    def native_camera_status(self) -> dict[str, Any]:
        return {
            "available": self._native_cam.available(),
            "active": self._native_cam.active,
            "deviceName": self._native_cam.device_name,
            "lastError": self._native_cam.last_error,
        }

    def start_native_camera(
        self,
        tasks: list[str] | None = None,
        mirror_x: bool | None = None,
        requested_signals: list[str] | None = None,
        max_hands: int | None = None,
    ) -> dict[str, Any]:
        eff_mirror = self.mirror_x if mirror_x is None else bool(mirror_x)
        return self._native_cam.start(
            tasks=tasks,
            mirror_x=eff_mirror,
            requested_signals=requested_signals,
            max_hands=max_hands,
        )

    def stop_native_camera(self) -> dict[str, Any]:
        self._native_cam.stop()
        return {"ok": True, "active": False}

    def _on_native_ane_frame(self, av_res: dict[str, Any]) -> None:
        dt_ms = float(av_res.get("latencyMs") or 0.0)
        patch: dict[str, Any] = {
            "source": {
                "kind": "native-ane",
                "width": int(av_res.get("width") or 1280),
                "height": int(av_res.get("height") or 720),
                "fps": round(1000.0 / max(16.0, dt_ms), 1) if dt_ms > 0 else 60,
                "mirrored": self.mirror_x,
            },
            "activeEngines": {},
            "timingsMs": {},
            "routingStatus": {},
        }
        src = patch.get("source") if isinstance(patch.get("source"), dict) else {}
        src_dims = (
            (int(src["width"]), int(src["height"]))
            if isinstance(src.get("width"), (int, float))
            and isinstance(src.get("height"), (int, float))
            and src["width"] > 0
            and src["height"] > 0
            else None
        )
        self._apply_apple_vision_result(
            av_res,
            dt_ms,
            patch,
            requested_signals=self._native_cam.requested_signals,
            img_dims=src_dims,
            mirror_x=self._native_cam.mirror_x,
        )
        src_w = float(patch["source"]["width"] or 1280)
        src_h = float(patch["source"]["height"] or 720)
        enrich_hands_list(
            patch.get("hands"),
            aspect_ratio=src_w / max(1.0, src_h),
            mirrored=self.mirror_x,
        )
        for cat, eng_id in patch["activeEngines"].items():
            patch["routingStatus"][cat] = {
                "requestedModelId": eng_id,
                "actualModelId": eng_id,
                "runtimeTag": "ANE",
                "state": "live",
                "epoch": 0,
                "latencyMs": round(dt_ms, 2),
                "framesFromModel": 1,
            }
        self._fuse_subjects_into_patch(patch)
        with self._lock:
            rt_snap = {k: dict(v) for k, v in self.routing.items()}
        self._run_post_landmark_temporals(patch, routing_snap=rt_snap)
        self.ingest_external_frame(patch, _temporals_ran=True)

    def _apply_apple_vision_result(
        self,
        av_res: dict[str, Any],
        dt_ms: float,
        patch: dict[str, Any],
        av_tasks: list[str] | None = None,
        requested_signals: set[str] | None = None,
        img_dims: tuple[int, int] | None = None,
        mirror_x: bool = True,
    ) -> None:
        tasks_set = set(av_tasks or [])
        if isinstance(av_res.get("_binaryPlanes"), list) and av_res["_binaryPlanes"]:
            patch.setdefault("_binaryPlanes", []).extend(av_res["_binaryPlanes"])
        if "hands" in av_res:
            patch["hands"] = av_res["hands"]
            patch["activeEngines"]["hands"] = "backend:apple-vision-hands"
            patch["timingsMs"]["backend:apple-vision-hands"] = round(dt_ms, 2)
            self._record_latency("backend:apple-vision-hands", dt_ms)
        if "faces" in av_res:
            patch["faces"] = av_res["faces"]
        if "face" in av_res:
            patch["face"] = av_res["face"]
            patch["activeEngines"]["face"] = "backend:apple-vision-face"
            patch["timingsMs"]["backend:apple-vision-face"] = round(dt_ms, 2)
            self._record_latency("backend:apple-vision-face", dt_ms)
        if "poses" in av_res:
            patch["poses"] = av_res["poses"]
        if "pose" in av_res:
            patch["pose"] = av_res["pose"]
            default_pose_eng = (
                "backend:apple-vision-body2d"
                if "body2d" in tasks_set and "body3d" not in tasks_set
                else "backend:apple-vision-body3d"
            )
            pose_eng = (av_res.get("pose") or {}).get("engineId") or default_pose_eng
            patch["activeEngines"]["pose"] = pose_eng
            patch["timingsMs"][pose_eng] = round(dt_ms, 2)
            self._record_latency(pose_eng, dt_ms)
        if "instanceMasks" in av_res and av_res["instanceMasks"] is not None:
            patch["instanceMasks"] = av_res["instanceMasks"]
            seg_eng = av_res["instanceMasks"].get("engineId") or "backend:apple-vision-person-instances"
            patch["activeEngines"]["segmentation"] = seg_eng
            patch["timingsMs"][seg_eng] = round(dt_ms, 2)
            self._record_latency(seg_eng, dt_ms)
        if "segmentation" in av_res:
            patch["segmentation"] = av_res["segmentation"]
            default_seg_eng = (
                "backend:apple-vision-foreground-lift"
                if "foreground" in tasks_set
                else "backend:apple-vision-person-instances"
                if "person-instances" in tasks_set
                else "backend:apple-vision-seg"
            )
            seg_eng = (av_res.get("segmentation") or {}).get("engineId") or default_seg_eng
            patch["activeEngines"].setdefault("segmentation", seg_eng)
            patch["timingsMs"].setdefault(seg_eng, round(dt_ms, 2))
            self._record_latency(seg_eng, dt_ms)
        if "motionFlow" in av_res and av_res["motionFlow"] is not None:
            mf = dict(av_res["motionFlow"])
            if requested_signals and "flowPhysics" in requested_signals:
                vecs = mf.get("vectors")
                cols = int(mf.get("gridCols") or 0)
                rows = int(mf.get("gridRows") or 0)
                if isinstance(vecs, list) and cols >= 3 and rows >= 3 and len(vecs) >= cols * rows:
                    mf.update(_compute_flow_physics(vecs, cols, rows))
            patch["motionFlow"] = mf
            patch["activeEngines"]["motion"] = "backend:apple-vision-flow"
            patch["timingsMs"]["backend:apple-vision-flow"] = round(dt_ms, 2)
            self._record_latency("backend:apple-vision-flow", dt_ms)
        if "ocrBlocks" in av_res:
            sem = dict(patch.get("semantics") or {"updatedAtMs": int(time.time() * 1000)})
            sem["ocrBlocks"] = av_res["ocrBlocks"]
            sem["engineId"] = "backend:apple-vision-ocr"
            patch["semantics"] = sem
            patch["activeEngines"]["semantics"] = "backend:apple-vision-ocr"
            patch["timingsMs"]["backend:apple-vision-ocr"] = round(dt_ms, 2)
            self._record_latency("backend:apple-vision-ocr", dt_ms)
        if "barcodes" in av_res:
            sem = dict(patch.get("semantics") or {"updatedAtMs": int(time.time() * 1000)})
            sem["fiducials"] = list(sem.get("fiducials") or []) + list(av_res["barcodes"])
            sem.setdefault("engineId", "backend:apple-vision-barcodes")
            patch["semantics"] = sem
            if "barcodes" in tasks_set:
                patch["activeEngines"].setdefault("objects", "backend:apple-vision-barcodes")
            patch["activeEngines"].setdefault("semantics", "backend:apple-vision-barcodes")
            patch["timingsMs"]["backend:apple-vision-barcodes"] = round(dt_ms, 2)
            self._record_latency("backend:apple-vision-barcodes", dt_ms)
        if "sceneTags" in av_res and isinstance(av_res["sceneTags"], list):
            sem = dict(patch.get("semantics") or {"updatedAtMs": int(time.time() * 1000)})
            sem["sceneTags"] = [
                {
                    "label": str(t.get("label") or ""),
                    "score": round(float(t.get("score", t.get("confidence", 0.0))), 3),
                }
                for t in av_res["sceneTags"]
                if isinstance(t, dict) and t.get("label")
            ]
            sem.setdefault("engineId", "backend:apple-vision-classify")
            patch["semantics"] = sem
            if "scene-classify" in tasks_set:
                patch["activeEngines"]["semantics"] = "backend:apple-vision-classify"
            else:
                patch["activeEngines"].setdefault("semantics", "backend:apple-vision-classify")
            patch["timingsMs"]["backend:apple-vision-classify"] = round(dt_ms, 2)
            self._record_latency("backend:apple-vision-classify", dt_ms)
        if "depth" in av_res and av_res["depth"] is not None:
            patch["depth"] = av_res["depth"]
            d_eng = av_res["depth"].get("engineId") or (
                "backend:da2-coreml"
                if "coreml-depth-v2" in tasks_set
                else "backend:apple-depth-pro"
                if "coreml-depth-pro" in tasks_set
                else "backend:da3-coreml"
            )
            patch["activeEngines"]["depth"] = d_eng
            patch["timingsMs"][d_eng] = round(dt_ms, 2)
            self._record_latency(d_eng, dt_ms)
        if "normals" in av_res and av_res["normals"] is not None:
            patch["normals"] = av_res["normals"]
        if "saliency" in av_res and av_res["saliency"] is not None:
            sal = av_res["saliency"]
            op = dict(
                patch.get("optics")
                or {
                    "lightDir": {"x": 0.0, "y": 0.35, "z": 0.93},
                    "kelvin": 5400,
                    "sharpness": 0.8,
                    "smudgeScore": 0.0,
                    "aestheticsScore": None,
                }
            )
            op["saliencyGridBase64"] = sal.get("saliencyGridBase64")
            op["saliencyWidth"] = sal.get("saliencyWidth", 32)
            op["saliencyHeight"] = sal.get("saliencyHeight", 18)
            op["salientBoxes"] = sal.get("salientBoxes") or []
            op["engineId"] = "backend:apple-vision-saliency"
            patch["optics"] = op
            patch["activeEngines"]["optics"] = "backend:apple-vision-saliency"
            patch["timingsMs"]["backend:apple-vision-saliency"] = round(dt_ms, 2)
            self._record_latency("backend:apple-vision-saliency", dt_ms)
        if "aesthetics" in av_res and av_res["aesthetics"] is not None:
            ae = av_res["aesthetics"]
            op = dict(
                patch.get("optics")
                or {
                    "lightDir": {"x": 0.0, "y": 0.35, "z": 0.93},
                    "kelvin": 5400,
                    "sharpness": 0.85,
                    "smudgeScore": 0.0,
                    "aestheticsScore": None,
                }
            )
            op["aestheticsScore"] = ae.get("aestheticsScore")
            op["smudgeScore"] = ae.get("smudgeScore", 0.0)
            op["engineId"] = "backend:apple-vision-aesthetics"
            patch["optics"] = op
            patch["activeEngines"]["optics"] = "backend:apple-vision-aesthetics"
            patch["timingsMs"]["backend:apple-vision-aesthetics"] = round(dt_ms, 2)
            self._record_latency("backend:apple-vision-aesthetics", dt_ms)
        if "animals" in av_res:
            wd = dict(patch.get("wildlifeDocs") or {"animals": []})
            wd["animals"] = av_res["animals"]
            wd["engineId"] = "backend:apple-vision-animal-pose"
            patch["wildlifeDocs"] = wd
            patch["activeEngines"]["wildlifeDocs"] = "backend:apple-vision-animal-pose"
            patch["timingsMs"]["backend:apple-vision-animal-pose"] = round(dt_ms, 2)
            self._record_latency("backend:apple-vision-animal-pose", dt_ms)
        if "document" in av_res and av_res["document"] is not None:
            doc = av_res["document"]
            wd = dict(patch.get("wildlifeDocs") or {"animals": []})
            wd["documentQuad"] = doc.get("documentQuad")
            wd["paragraphs"] = doc.get("paragraphs") or []
            if isinstance(doc.get("documentTables"), list):
                wd["tables"] = doc["documentTables"]
            wd["engineId"] = "backend:apple-vision-document"
            patch["wildlifeDocs"] = wd
            patch["activeEngines"]["wildlifeDocs"] = "backend:apple-vision-document"
            patch["timingsMs"]["backend:apple-vision-document"] = round(dt_ms, 2)
            self._record_latency("backend:apple-vision-document", dt_ms)
        if "coremlObjects" in av_res and isinstance(av_res["coremlObjects"], list):
            det_eng = str(av_res.get("coremlObjectsEngineId") or "custom-detector:ane")
            patch["objects"] = av_res["coremlObjects"]
            patch["activeEngines"]["objects"] = det_eng
            patch["timingsMs"][det_eng] = round(dt_ms, 2)
            self._record_latency(det_eng, dt_ms)
        elif "coremlObjectsError" in av_res and av_res["coremlObjectsError"]:
            patch.setdefault("_auditMeta", {})["objects"] = {
                "aneFailed": True,
                "lastError": str(av_res["coremlObjectsError"]),
            }
        if "objectnessBoxes" in av_res and isinstance(av_res["objectnessBoxes"], list):
            op = dict(
                patch.get("optics")
                or {
                    "lightDir": {"x": 0.0, "y": 0.35, "z": 0.93},
                    "kelvin": 5400,
                    "sharpness": 0.8,
                    "smudgeScore": 0.0,
                    "aestheticsScore": None,
                }
            )
            op["objectnessBoxes"] = av_res["objectnessBoxes"]
            patch["optics"] = op
        if (
            "rectangles" in av_res
            or "contoursPaths" in av_res
            or "horizonAngleDeg" in av_res
        ):
            cal = dict(
                patch.get("calibration3d")
                or {
                    "fxNorm": 0.92,
                    "fyNorm": 1.63,
                    "rollDeg": 0.0,
                    "pitchDeg": 0.0,
                    "gravityVec": {"x": 0.0, "y": 1.0, "z": 0.0},
                    "horizonYNorm": 0.5,
                    "engineId": "backend:apple-vision-geometry",
                }
            )
            if isinstance(av_res.get("horizonAngleDeg"), (int, float)):
                h_deg = round(float(av_res["horizonAngleDeg"]), 2)
                cal["rollDeg"] = h_deg
                r_rad = math.radians(h_deg)
                cal["gravityVec"] = {"x": round(math.sin(r_rad), 4), "y": round(math.cos(r_rad), 4), "z": 0.0}
            if isinstance(av_res.get("rectangles"), list):
                cal["rectangles"] = [
                    {"corners": rect, "confidence": 0.9}
                    for rect in av_res["rectangles"]
                    if isinstance(rect, list) and len(rect) >= 4
                ]
            if isinstance(av_res.get("contoursPaths"), list):
                cal["contours"] = [
                    {
                        "points": [
                            {"x": float(pt[0]), "y": float(pt[1])}
                            for pt in poly
                            if isinstance(pt, (list, tuple)) and len(pt) >= 2
                        ]
                    }
                    for poly in av_res["contoursPaths"]
                    if isinstance(poly, list) and len(poly) >= 3
                ]
            patch["calibration3d"] = cal
        if isinstance(av_res.get("homographyMatrix"), list) and len(av_res["homographyMatrix"]) == 9:
            hm = [float(v) for v in av_res["homographyMatrix"]]
            # Column-major simd_float3x3: c0=(hm[0..2]), c1=(hm[3..5]), c2=(hm[6..8])
            # VNHomographicImageRegistrationRequest returns pixel-space warpTransform (bottom-up Y)
            rot_deg = round(math.degrees(math.atan2(hm[1], hm[0])), 2)
            scale = round(math.hypot(hm[0], hm[1]), 4)
            if img_dims is not None and img_dims[0] > 0 and img_dims[1] > 0:
                iw, ih = float(img_dims[0]), float(img_dims[1])
                raw_dx = -hm[6] / iw
                dx = round(-raw_dx if mirror_x else raw_dx, 4)
                dy = round(hm[7] / ih, 4)
            else:
                dx = round(hm[6], 4)
                dy = round(hm[7], 4)
            mf = dict(
                patch.get("motionFlow")
                or {
                    "width": 160,
                    "height": 90,
                    "meanVx": 0.0,
                    "meanVy": 0.0,
                    "magnitude": 0.0,
                    "engineId": "backend:apple-vision-flow",
                }
            )
            mf["homographyDelta"] = {"dx": dx, "dy": dy, "scale": scale, "rotDeg": rot_deg}
            patch["motionFlow"] = mf
        if isinstance(av_res.get("trajectories"), list):
            mf = dict(
                patch.get("motionFlow")
                or {
                    "width": 160,
                    "height": 90,
                    "meanVx": 0.0,
                    "meanVy": 0.0,
                    "magnitude": 0.0,
                    "engineId": "backend:apple-vision-flow",
                }
            )
            mf["trajectories"] = [
                {
                    "points": [
                        {"x": float(p.get("x", 0.0)), "y": float(p.get("y", 0.0))}
                        for p in (tr.get("points") or [])
                        if isinstance(p, dict)
                    ],
                    "confidence": round(float(tr.get("confidence", 0.5)), 3),
                }
                for tr in av_res["trajectories"]
                if isinstance(tr, dict) and isinstance(tr.get("points"), list)
            ]
            patch["motionFlow"] = mf
        if "pointTrack" in av_res and av_res["pointTrack"] is not None:
            patch["pointTrack"] = av_res["pointTrack"]
            patch["activeEngines"]["pointTrack"] = "backend:apple-vision-track"
            patch["timingsMs"]["backend:apple-vision-track"] = round(dt_ms, 2)
            self._record_latency("backend:apple-vision-track", dt_ms)

        # Zero-detection live truth: every ANE task that executed cleanly in this batch proves
        # its model is live even when 0 hands/documents/people/seeds are currently in frame.
        if av_res.get("ok") is not False and tasks_set:
            _ane_task_map: dict[str, tuple[str, str]] = {
                "hands": ("hands", "backend:apple-vision-hands"),
                "face": ("face", "backend:apple-vision-face"),
                "body2d": ("pose", "backend:apple-vision-body2d"),
                "body3d": ("pose", "backend:apple-vision-body3d"),
                "seg": ("segmentation", "backend:apple-vision-seg"),
                "person-instances": ("segmentation", "backend:apple-vision-person-instances"),
                "foreground": ("segmentation", "backend:apple-vision-foreground-lift"),
                "flow": ("motion", "backend:apple-vision-flow"),
                "ocr": ("semantics", "backend:apple-vision-ocr"),
                "barcodes": ("objects", "backend:apple-vision-barcodes"),
                "scene-classify": ("semantics", "backend:apple-vision-classify"),
                "saliency": ("optics", "backend:apple-vision-saliency"),
                "aesthetics": ("optics", "backend:apple-vision-aesthetics"),
                "animal-pose": ("wildlifeDocs", "backend:apple-vision-animal-pose"),
                "document": ("wildlifeDocs", "backend:apple-vision-document"),
                "track-object": ("pointTrack", "backend:apple-vision-track"),
            }
            for task_name in tasks_set:
                mapped = _ane_task_map.get(task_name)
                if not mapped:
                    continue
                cat, eng_id = mapped
                if cat not in patch["activeEngines"]:
                    patch["activeEngines"][cat] = eng_id
                    patch["timingsMs"].setdefault(eng_id, round(dt_ms, 2))
                    self._record_latency(eng_id, dt_ms)

    def _fuse_subjects_into_patch(
        self,
        patch: dict[str, Any],
        *,
        force_subjects: bool = False,
        routing_snap: dict[str, dict[str, Any]] | None = None,
        img_bgr: Any = None,
    ) -> dict[str, Any] | None:
        poses = list(patch.get("poses") or ([] if not patch.get("pose") else [patch["pose"]]))
        faces = list(patch.get("faces") or ([] if not patch.get("face") else [patch["face"]]))
        hands = list(patch.get("hands") or [])
        inst_masks = patch.get("instanceMasks")
        objects = patch.get("objects")
        if not force_subjects and not (poses or faces or hands or inst_masks):
            return None
        r_map = routing_snap if routing_snap is not None else self.routing
        subj_eng = str((r_map.get("subjects") or {}).get("primaryEngineId") or "backend:botsort")
        mode = "botsort-reid" if subj_eng == "backend:botsort-reid" else "bytetrack" if subj_eng == "backend:bytetrack" else "botsort"
        t0 = time.perf_counter()
        audio_state = self._get_latest_audio()
        graph = self._scene_graph.update(
            poses=poses,
            faces=faces,
            hands=hands,
            instance_masks=inst_masks,
            audio=audio_state if audio_state.get("vadActive") or audio_state.get("speakerScores") else None,
            objects=objects,
            mode=mode,
            img_bgr=img_bgr,
            depth=patch.get("depth"),
        )
        dt_ms = (time.perf_counter() - t0) * 1000.0
        patch["subjects"] = graph["subjects"]
        patch["primarySubjectId"] = graph["primarySubjectId"]
        strict_single = self._scene_graph.operator_lock_mode != "multi-user"
        if strict_single and graph["subjects"]:
            # Zero-leak single-operator projection: ALWAYS overwrite hands/face/pose even when []/None
            # so bystander detections NEVER bleed through when the primary operator's hands are down!
            patch["pose"] = graph["primaryPose"]
            patch["face"] = graph["primaryFace"]
            patch["hands"] = graph["primaryHands"]
            if "poses" in patch:
                patch["poses"] = [graph["primaryPose"]] if graph["primaryPose"] is not None else []
            if "faces" in patch:
                patch["faces"] = [graph["primaryFace"]] if graph["primaryFace"] is not None else []
        else:
            if graph["primaryPose"] is not None:
                patch["pose"] = graph["primaryPose"]
            if graph["primaryFace"] is not None:
                patch["face"] = graph["primaryFace"]
            if graph["primaryHands"]:
                patch["hands"] = graph["primaryHands"]
        eff_eng = subj_eng if subj_eng.startswith("backend:") else "backend:botsort"
        patch["activeEngines"]["subjects"] = eff_eng
        patch["timingsMs"][eff_eng] = round(dt_ms, 2)
        subj_applied = {
            "mode": mode,
            "operatorPriority": self._scene_graph.operator_priority,
            "maxSubjects": self._scene_graph.max_subjects,
            "strictSingleOperator": strict_single,
        }
        patch.setdefault("routingStatus", {})["subjects"] = {
            "requestedModelId": eff_eng,
            "actualModelId": eff_eng,
            "runtimeTag": "Python",
            "state": "live",
            "epoch": 0,
            "latencyMs": round(dt_ms, 2),
            "framesFromModel": 1,
            "detectionsCount": len(graph["subjects"]),
            "appliedParams": subj_applied,
        }
        self.registry.record_direct_run(
            eff_eng,
            dt_ms,
            len(graph["subjects"]),
            applied_params=subj_applied,
            ignored_params=[],
            error="",
        )
        self._record_latency(eff_eng, dt_ms)
        return graph

    # ------------------------------------------------------------------
    # VLM, Audio (Real Silero VAD ONNX), SSE & External Ingest
    # ------------------------------------------------------------------
    def query_vlm(self, prompt: str, jpeg_bytes: bytes | None = None, engine_id: str | None = None) -> dict[str, Any]:
        img_bytes = jpeg_bytes or self.get_latest_jpeg()
        if not img_bytes:
            return {"ok": False, "error": "No frame available yet for VLM query."}
        eng = engine_id or str((self.routing.get("semantics") or {}).get("primaryEngineId") or "backend:mlx-smolvlm2")
        if not eng.startswith("backend:mlx-") and eng != "backend:moondream2":
            eng = "backend:mlx-smolvlm2"
        if self._ml_supervisor is not None:
            try:
                return self._ml_supervisor.call_rpc(
                    "heavy",
                    "query_vlm",
                    {"prompt": prompt or self.vlm_prompt, "engineId": eng},
                    payload=img_bytes,
                )
            except MlWorkerError as exc:
                return {"ok": False, "error": str(exc), "engineId": eng}
        return self._sota.vlm_audio.query_vlm(img_bytes, eng, prompt or self.vlm_prompt)

    def query_grounding(
        self,
        prompt: str,
        jpeg_bytes: bytes | None = None,
        engine_id: str | None = None,
        mirror_x: bool | None = None,
        click_point: dict[str, float] | None = None,
    ) -> dict[str, Any]:
        img_bytes = jpeg_bytes or self.get_latest_jpeg()
        if not img_bytes:
            return {"ok": False, "error": "No frame available yet for visual grounding."}
        eng = engine_id or str((self.routing.get("grounding") or {}).get("primaryEngineId") or "backend:mlx-molmo")
        eff_mirror = self.mirror_x if mirror_x is None else bool(mirror_x)
        t0 = time.perf_counter()
        if self._ml_supervisor is not None:
            try:
                res = self._ml_supervisor.call_rpc(
                    "heavy",
                    "query_grounding",
                    {
                        "prompt": prompt,
                        "engineId": eng,
                        "mirrorX": eff_mirror,
                        "clickPoint": click_point,
                    },
                    payload=img_bytes,
                )
            except MlWorkerError as exc:
                res = {"ok": False, "error": str(exc), "engineId": eng}
        else:
            res = self._sota.grounding.run_grounding(
                img_bytes, prompt, engine_id=eng, mirror_x=eff_mirror, click_point=click_point
            )
        dt_ms = (time.perf_counter() - t0) * 1000.0
        gr = res.get("grounding") or {}
        hits = len(gr.get("points") or []) + len(gr.get("boxes") or [])
        self.registry.record_direct_run(
            eng,
            dt_ms,
            hits,
            applied_params={"prompt": prompt},
            ignored_params=[],
            error="" if res.get("ok") else str(res.get("error") or ""),
        )
        return res

    def seed_point_track(
        self,
        x: float,
        y: float,
        w: float = 0.14,
        h: float = 0.14,
        *,
        clear: bool = False,
        jpeg_bytes: bytes | None = None,
        engine_id: str | None = None,
        mirror_x: bool | None = None,
    ) -> dict[str, Any]:
        eng = engine_id or str((self.routing.get("pointTrack") or {}).get("primaryEngineId") or "backend:opencv-csrt-track")
        eff_mirror = self.mirror_x if mirror_x is None else bool(mirror_x)
        img_bytes = jpeg_bytes or self.get_latest_jpeg()

        if clear:
            st = self._sota.point_track.clear()
            if img_bytes and self._apple_vision.available():
                self._apple_vision.infer(img_bytes, ["track-object"], eff_mirror, track_clear=True)
            return {"ok": True, "pointTrack": st, "engineId": eng}

        if not img_bytes:
            return {"ok": False, "error": "No frame available yet to seed point tracker."}

        t0 = time.perf_counter()
        if eng == "backend:apple-vision-track" and self._apple_vision.available():
            av_res = self._apple_vision.infer(
                img_bytes,
                ["track-object"],
                eff_mirror,
                track_seed={"x": float(x), "y": float(y), "w": float(w), "h": float(h)},
            )
            dt_ms = (time.perf_counter() - t0) * 1000.0
            pt = (av_res or {}).get("pointTrack")
            if pt:
                self.registry.record_direct_run(
                    eng, dt_ms, 1 if pt.get("active") else 0,
                    applied_params={"seedX": round(float(x), 3), "seedY": round(float(y), 3)},
                )
                return {"ok": True, "pointTrack": pt, "engineId": eng}

        bgr = self._sota.decode_bgr(img_bytes, eff_mirror)
        if bgr is None:
            return {"ok": False, "error": "Failed to decode frame for point track seed."}
        pt = self._sota.point_track.seed(bgr, x, y, w, h)
        dt_ms = (time.perf_counter() - t0) * 1000.0
        self.registry.record_direct_run(
            "backend:opencv-csrt-track",
            dt_ms,
            1 if pt.get("active") else 0,
            applied_params={"seedX": round(float(x), 3), "seedY": round(float(y), 3)},
        )
        return {"ok": True, "pointTrack": pt, "engineId": "backend:opencv-csrt-track"}

    def capture_scene3d(
        self,
        jpeg_bytes: bytes | None = None,
        engine_id: str | None = None,
        mirror_x: bool | None = None,
    ) -> dict[str, Any]:
        img_bytes = jpeg_bytes or self.get_latest_jpeg()
        if not img_bytes:
            return {"ok": False, "error": "No frame available yet for 3D capture."}
        eng = engine_id or str((self.routing.get("scene3d") or {}).get("primaryEngineId") or "backend:depth-pointcloud-3d")
        eff_mirror = self.mirror_x if mirror_x is None else bool(mirror_x)

        if eng in ("backend:apple-sharp-splat", "backend:vggt-3d"):
            plugin = self.registry.get(eng)
            if not plugin or not plugin.is_available():
                return {"ok": False, "error": f"{eng} is not installed yet.", "engineId": eng}

        if self._ml_supervisor is not None:
            pool_name = "heavy" if eng in ("backend:apple-sharp-splat", "backend:vggt-3d") else "realtime"
            t0 = time.perf_counter()
            try:
                res = self._ml_supervisor.call_rpc(
                    pool_name,
                    "capture_scene3d",
                    {"engineId": eng, "mirrorX": eff_mirror},
                    payload=img_bytes,
                )
            except MlWorkerError as exc:
                return {"ok": False, "error": str(exc), "engineId": eng}
            dt_ms = (time.perf_counter() - t0) * 1000.0
            cloud = res.get("scene3d") if isinstance(res, dict) else None
            if isinstance(cloud, dict):
                self.registry.record_direct_run(
                    "backend:depth-pointcloud-3d",
                    dt_ms,
                    len(cloud.get("points") or []),
                    applied_params={"mode": cloud.get("mode"), "points": len(cloud.get("points") or [])},
                )
            return res

        bgr = self._sota.decode_bgr(img_bytes, eff_mirror)
        if bgr is None:
            return {"ok": False, "error": "Failed to decode JPEG for 3D scene capture."}
        t0 = time.perf_counter()
        cloud = self._sota.scene3d.capture_depth_pointcloud(bgr)
        dt_ms = (time.perf_counter() - t0) * 1000.0
        if cloud is None:
            return {"ok": False, "error": "Depth Anything V2 ONNX weights required for 3D point cloud.", "engineId": eng}
        self.registry.record_direct_run(
            "backend:depth-pointcloud-3d",
            dt_ms,
            len(cloud.get("points") or []),
            applied_params={"mode": cloud.get("mode"), "points": len(cloud.get("points") or [])},
        )
        return {"ok": True, "scene3d": cloud, "engineId": "backend:depth-pointcloud-3d", "latencyMs": round(dt_ms, 1)}

    def export_scene3d_ply(
        self,
        jpeg_bytes: bytes | None = None,
        mirror_x: bool | None = None,
    ) -> dict[str, Any]:
        img_bytes = jpeg_bytes or self.get_latest_jpeg()
        if not img_bytes:
            return {"ok": False, "error": "No frame available yet for .PLY export."}
        eff_mirror = self.mirror_x if mirror_x is None else bool(mirror_x)
        if self._ml_supervisor is not None:
            try:
                return self._ml_supervisor.call_rpc(
                    "realtime",
                    "export_scene3d_ply",
                    {"mirrorX": eff_mirror},
                    payload=img_bytes,
                )
            except MlWorkerError as exc:
                return {"ok": False, "error": str(exc)}
        bgr = self._sota.decode_bgr(img_bytes, eff_mirror)
        if bgr is None:
            return {"ok": False, "error": "Failed to decode JPEG for .PLY export."}
        return self._sota.scene3d.export_ply_ascii(bgr)

    def set_object_exemplar(
        self,
        bbox: dict[str, float] | None = None,
        label: str = "exemplar",
        *,
        clear: bool = False,
        jpeg_bytes: bytes | None = None,
        engine_id: str | None = None,
        mirror_x: bool | None = None,
    ) -> dict[str, Any]:
        eng = engine_id or str((self.routing.get("objects") or {}).get("primaryEngineId") or "backend:yoloe-26")
        if self._ml_supervisor is not None:
            img_bytes = b"" if clear else (jpeg_bytes or self.get_latest_jpeg() or b"")
            if not clear and not img_bytes:
                return {"ok": False, "error": "No frame available yet for visual exemplar."}
            eff_mirror = self.mirror_x if mirror_x is None else bool(mirror_x)
            pool_name = "heavy" if eng == "backend:yoloe-26m" else "realtime"
            try:
                return self._ml_supervisor.call_rpc(
                    pool_name,
                    "set_object_exemplar",
                    {
                        "bbox": bbox,
                        "label": label,
                        "clear": clear,
                        "engineId": eng,
                        "mirrorX": eff_mirror,
                    },
                    payload=img_bytes,
                )
            except MlWorkerError as exc:
                return {"ok": False, "error": str(exc), "engineId": eng}
        if clear:
            return self._sota.objects.set_visual_exemplar(None, None, label, clear=True, engine_id=eng)
        img_bytes = jpeg_bytes or self.get_latest_jpeg()
        if not img_bytes:
            return {"ok": False, "error": "No frame available yet for visual exemplar."}
        eff_mirror = self.mirror_x if mirror_x is None else bool(mirror_x)
        bgr = self._sota.decode_bgr(img_bytes, eff_mirror)
        return self._sota.objects.set_visual_exemplar(bgr, bbox, label, clear=False, engine_id=eng)

    def transcribe_audio(self, payload: dict[str, Any]) -> dict[str, Any]:
        pcm_raw = payload.get("pcmSamples")
        if not isinstance(pcm_raw, list) or len(pcm_raw) < 128:
            return {"ok": False, "error": "Missing pcmSamples float array"}
        sr = int(payload.get("sampleRate") or 16000)
        eng = str(payload.get("engineId") or (self.routing.get("acoustic") or {}).get("primaryEngineId") or "backend:yamnet-events")
        if self._ml_supervisor is not None:
            pool_name = "realtime" if eng == "backend:yamnet-events" else "heavy"
            forwarded_payload = dict(payload)
            forwarded_payload["engineId"] = eng
            t0 = time.perf_counter()
            try:
                res = self._ml_supervisor.call_rpc(
                    pool_name,
                    "transcribe_audio",
                    {"payload": forwarded_payload},
                )
            except MlWorkerError as exc:
                return {"ok": False, "error": str(exc), "engineId": eng}
            dt_ms = (time.perf_counter() - t0) * 1000.0
            if res.get("ok"):
                ac = res.get("acoustic") or {}
                det = len(ac.get("topClasses") or []) if eng == "backend:yamnet-events" else (1 if ac.get("transcript") else 0)
                self.registry.record_direct_run(
                    eng,
                    dt_ms,
                    det,
                    applied_params={"sampleRate": sr, "pcmLen": len(pcm_raw)},
                )
            return res
        req_sigs = payload.get("requestedSignals")
        sig_set = {str(s) for s in req_sigs} if isinstance(req_sigs, list) else set()
        custom_raw = payload.get("customClasses")
        custom_cls = [str(c) for c in custom_raw if str(c).strip()] if isinstance(custom_raw, list) else None
        t0 = time.perf_counter()
        if eng == "backend:yamnet-events":
            ac = self._sota.acoustic_speech.run_yamnet(
                pcm_raw,
                sample_rate=sr,
                top20=("yamnetTop20" in sig_set),
                custom_classes=custom_cls,
            )
            dt_ms = (time.perf_counter() - t0) * 1000.0
            if ac is None:
                return {"ok": False, "error": "YAMNet weights not installed (download yamnet.tflite ~4 MB).", "engineId": eng}
            self.registry.record_direct_run(
                eng,
                dt_ms,
                len(ac.get("topClasses") or []),
                applied_params={"sampleRate": sr, "pcmLen": len(pcm_raw)},
            )
            return {"ok": True, "acoustic": ac, "engineId": eng, "latencyMs": round(dt_ms, 1)}

        ac = self._sota.acoustic_speech.run_mlx_stt(pcm_raw, sample_rate=sr, engine_id=eng)
        dt_ms = (time.perf_counter() - t0) * 1000.0
        if ac is None:
            return {"ok": False, "error": self._sota.acoustic_speech._last_error or f"{eng} unavailable", "engineId": eng}
        self.registry.record_direct_run(
            eng,
            dt_ms,
            1 if ac.get("transcript") else 0,
            applied_params={"sampleRate": sr, "pcmLen": len(pcm_raw)},
        )
        return {
            "ok": True,
            "acoustic": ac,
            "transcript": ac.get("transcript"),
            "command": ac.get("command"),
            "engineId": eng,
            "latencyMs": round(dt_ms, 1),
        }

    def _get_latest_audio(self) -> dict[str, Any]:
        if self._ml_supervisor is not None:
            with self._lock:
                if self._latest_audio_cache is not None:
                    return dict(self._latest_audio_cache)
        return self._sota.vlm_audio.latest_audio()

    def update_audio(self, payload: dict[str, Any]) -> dict[str, Any]:
        rms_db = float(payload.get("rmsDb", -60.0))
        vad = payload.get("vadActive")
        scores = payload.get("speakerScores") if isinstance(payload.get("speakerScores"), dict) else None
        active_id = payload.get("activeSpeakerTrackId")
        transcript = payload.get("lastTranscript")
        pcm_raw = payload.get("pcmSamples")
        pcm = [float(v) for v in pcm_raw] if isinstance(pcm_raw, list) else None
        sr = int(payload.get("sampleRate") or 16000)
        vad_thresh = payload.get("vadThreshold")
        hangover_ms = payload.get("hangoverMs")
        t0 = time.perf_counter()
        if self._ml_supervisor is not None:
            try:
                res = self._ml_supervisor.call_rpc(
                    "realtime",
                    "update_audio",
                    {"payload": payload},
                )
            except MlWorkerError as exc:
                return {"ok": False, "error": str(exc)}
            if not res.get("ok") or not isinstance(res.get("audio"), dict):
                return res
            audio = dict(res["audio"])
            with self._lock:
                self._latest_audio_cache = dict(audio)
        else:
            audio = self._sota.vlm_audio.update_audio_frame(
                rms_db=rms_db,
                vad_active=bool(vad) if isinstance(vad, bool) else None,
                speaker_scores={str(k): float(v) for k, v in scores.items()} if scores else None,
                active_speaker_id=str(active_id) if active_id else None,
                transcript=str(transcript) if transcript else None,
                pcm_samples=pcm,
                sample_rate=sr,
                vad_threshold=float(vad_thresh) if isinstance(vad_thresh, (int, float)) else None,
                hangover_ms=float(hangover_ms) if isinstance(hangover_ms, (int, float)) else None,
            )
        dt_ms = (time.perf_counter() - t0) * 1000.0
        eng_id = str(audio.get("engineId") or "backend:silero-vad")
        if eng_id.startswith("backend:"):
            self.registry.record_direct_run(
                eng_id,
                dt_ms,
                1 if audio.get("vadActive") else 0,
                applied_params={
                    "sampleRate": sr,
                    "pcmLen": len(pcm) if pcm else 0,
                    "vadProb": audio.get("vadProb"),
                    "vadThreshold": float(vad_thresh) if isinstance(vad_thresh, (int, float)) else 0.45,
                    "hangoverMs": float(hangover_ms) if isinstance(hangover_ms, (int, float)) else 280.0,
                },
                ignored_params=[],
                error="",
            )
        return {"ok": True, "audio": audio}

    def get_audit_report(self) -> dict[str, Any]:
        return self.registry.build_audit_report()

    def subscribe(self) -> queue.Queue[str]:
        q: queue.Queue[str] = queue.Queue(maxsize=4)
        with self._lock:
            self._subscribers.add(q)
        return q

    def unsubscribe(self, q: queue.Queue[str]) -> None:
        with self._lock:
            self._subscribers.discard(q)

    def add_frame_variant_listener(self, cb: Any) -> None:
        with self._lock:
            if cb not in self._frame_variant_listeners:
                self._frame_variant_listeners.append(cb)

    def remove_frame_variant_listener(self, cb: Any) -> None:
        with self._lock:
            if cb in self._frame_variant_listeners:
                self._frame_variant_listeners.remove(cb)

    def add_binary_field_listener(self, cb: Any) -> None:
        with self._lock:
            if cb not in self._binary_field_listeners:
                self._binary_field_listeners.append(cb)

    def remove_binary_field_listener(self, cb: Any) -> None:
        with self._lock:
            if cb in self._binary_field_listeners:
                self._binary_field_listeners.remove(cb)

    def update_ws_subscriptions(self, summary: dict[str, Any]) -> None:
        if not isinstance(summary, dict):
            return
        with self._lock:
            self._ws_sub_summary = dict(summary)

    def get_active_field_profile(self) -> str:
        with self._lock:
            return "gpu-hq" if self._ws_sub_summary.get("wantsBinaryFields") else "legacy"

    def get_osc_status(self) -> dict[str, Any]:
        return self.osc_publisher.status()

    def configure_osc(self, payload: dict[str, Any]) -> dict[str, Any]:
        status = self.osc_publisher.configure(payload if isinstance(payload, dict) else {})
        self.broadcast_control_event(
            {
                "type": "osc_updated",
                "osc": status,
                "updatedAtMs": int(time.time() * 1000),
            }
        )
        return status

    def publish_osc_bus(self, channels: dict[str, Any]) -> dict[str, Any]:
        sent = self.osc_publisher.publish_bus_channels(channels)
        return {"ok": True, "sent": sent, "status": self.osc_publisher.status()}

    def _broadcast(
        self,
        frame: dict[str, Any],
        binary_planes: list[tuple[dict[str, Any], bytes]] | None = None,
    ) -> None:
        with self._lock:
            self._latest_frame = frame
            subs = list(self._subscribers)
            listeners = list(self._broadcast_listeners)
            variant_listeners = list(self._frame_variant_listeners)
            field_listeners = list(self._binary_field_listeners)
            sub_summary = dict(self._ws_sub_summary)

        any_omit_b64 = bool(sub_summary.get("anyOmitLegacyBase64"))
        serialized = json.dumps(frame, separators=(",", ":"))
        lean_serialized = (
            json.dumps(strip_dense_base64(frame), separators=(",", ":"))
            if any_omit_b64 and variant_listeners
            else None
        )
        for q in subs:
            try:
                if q.full():
                    try:
                        q.get_nowait()
                    except queue.Empty:
                        pass
                q.put_nowait(serialized)
            except Exception:
                pass
        for cb in listeners:
            try:
                cb(serialized)
            except Exception:
                pass
        for vcb in variant_listeners:
            try:
                vcb(serialized, lean_serialized)
            except Exception:
                pass
        try:
            self.osc_publisher.publish_raw_frame(frame)
        except Exception:
            pass
        if binary_planes and field_listeners:
            timing = frame.get("timing") if isinstance(frame.get("timing"), dict) else {}
            try:
                stfd_bytes = pack_stfd_packet(
                    binary_planes,
                    frame_seq=int(frame.get("frameSeq") or 0),
                    source_frame_id=int(timing.get("sourceFrameId") or 0),
                    capture_ts_ms=float(timing.get("captureTsMs") or frame.get("timestampMs") or 0),
                )
            except Exception:
                stfd_bytes = b""
            if stfd_bytes:
                for fcb in field_listeners:
                    try:
                        fcb(stfd_bytes)
                    except Exception:
                        pass

    def ingest_external_frame(
        self,
        patch: dict[str, Any],
        *,
        binary_planes: list[tuple[dict[str, Any], bytes]] | None = None,
        _temporals_ran: bool = False,
    ) -> dict[str, Any]:
        """Merges any SpatialFrame patch (POST /api/frame), including `customOutputs` & `routingStatus`."""
        with self._lock:
            self._seq += 1
            base = dict(self._latest_frame)
            base["schemaVersion"] = 1
            base["frameSeq"] = self._seq
            base["timestampMs"] = int(time.time() * 1000)
            for key in (
                "source", "hands", "face", "pose", "depth", "edges", "lines",
                "segmentation", "trackedPoints", "motionFlow", "normals",
                "subjects", "primarySubjectId", "faces", "poses", "objects",
                "instanceMasks", "bodyParts", "semantics", "audio",
                "calibration3d", "preprocess", "acoustic", "affect", "biometrics",
                "optics", "pointTrack", "grounding", "scene3d", "wildlifeDocs",
                "avatar", "avatars", "bodyActions", "stageCalibration",
                "timing", "controls", "compare",
            ):
                if key in patch:
                    base[key] = patch[key]
            if isinstance(patch.get("customOutputs"), dict):
                merged_custom = dict(base.get("customOutputs") or {})
                merged_custom.update(patch["customOutputs"])
                base["customOutputs"] = merged_custom
            if isinstance(patch.get("routingStatus"), dict):
                merged_rs = dict(base.get("routingStatus") or {})
                merged_rs.update(patch["routingStatus"])
                base["routingStatus"] = merged_rs
            if isinstance(patch.get("activeEngines"), dict):
                merged_eng = dict(base.get("activeEngines") or {})
                merged_eng.update(patch["activeEngines"])
                base["activeEngines"] = merged_eng
            if isinstance(patch.get("timingsMs"), dict):
                merged_t = dict(base.get("timingsMs") or {})
                merged_t.update(patch["timingsMs"])
                base["timingsMs"] = merged_t
            rt_snap = {k: dict(v) for k, v in self.routing.items()}
        if not _temporals_ran and any(k in patch for k in ("hands", "pose", "face")):
            self._run_post_landmark_temporals(base, routing_snap=rt_snap)
        self._broadcast(base, binary_planes=binary_planes)
        return {"ok": True, "frameSeq": base["frameSeq"]}

    def _ensure_zero_dce(self) -> Any:
        if self._zero_dce_checked:
            return self._zero_dce_sess
        self._zero_dce_checked = True
        p = MODELS_DIR / "zero_dce_plus.onnx"
        if self._has_ort and p.is_file():
            try:
                import onnxruntime as ort

                so = ort.SessionOptions()
                so.intra_op_num_threads = 4
                self._zero_dce_sess = ort.InferenceSession(str(p), sess_options=so, providers=["CPUExecutionProvider"])
            except Exception:
                self._zero_dce_sess = None
        return self._zero_dce_sess

    def get_latest_jpeg(self) -> bytes | None:
        if self._frame_provider:
            _seq, fb, _at = self._frame_provider.get_latest_frame()
            if fb:
                return fb
        return self._last_jpeg

    # ------------------------------------------------------------------
    # Stage-0 Upstream Single-Operator Isolation + Engine Pre-Warming
    # ------------------------------------------------------------------
    def _build_operator_isolated_frame(
        self,
        ctx: InferContext,
        primary_bbox: dict[str, float] | None,
        primary_inst_id: int | None,
        instance_masks: dict[str, Any] | None,
    ) -> None:
        """Mask bystander person pixels out of downstream frames & adaptively crop distant operators."""
        if primary_bbox is not None:
            ctx.operator_bbox_norm = dict(primary_bbox)
        if not (self._has_cv2 and self._has_numpy):
            return
        bgr = ctx.get_bgr()
        if bgr is None:
            return
        try:
            import cv2
            import numpy as np

            h, w = bgr.shape[:2]
            if h < 16 or w < 16:
                return

            isolated = bgr
            masked_any = False

            # 1. Pixel-level bystander suppression via Apple Vision person-instances idMap
            if isinstance(instance_masks, dict) and instance_masks.get("idMapBase64"):
                mw = int(instance_masks.get("width") or 0)
                mh = int(instance_masks.get("height") or 0)
                raw = base64.b64decode(str(instance_masks["idMapBase64"]))
                if mw > 0 and mh > 0 and len(raw) >= mw * mh:
                    id_map = np.frombuffer(raw[: mw * mh], dtype=np.uint8).reshape((mh, mw))
                    bystander_ids: set[int] = set()
                    instances = instance_masks.get("instances") or []
                    for inst in instances:
                        if not isinstance(inst, dict) or inst.get("kind") != "person":
                            continue
                        iid = int(inst.get("instanceId") or 0)
                        if iid <= 0:
                            continue
                        if primary_inst_id is not None:
                            if iid != int(primary_inst_id):
                                bystander_ids.add(iid)
                        elif primary_bbox is not None and isinstance(inst.get("bbox"), dict):
                            ib = inst["bbox"]
                            x1 = max(float(primary_bbox["x"]), float(ib.get("x", 0.0)))
                            y1 = max(float(primary_bbox["y"]), float(ib.get("y", 0.0)))
                            x2 = min(
                                float(primary_bbox["x"]) + float(primary_bbox["w"]),
                                float(ib.get("x", 0.0)) + float(ib.get("w", 0.0)),
                            )
                            y2 = min(
                                float(primary_bbox["y"]) + float(primary_bbox["h"]),
                                float(ib.get("y", 0.0)) + float(ib.get("h", 0.0)),
                            )
                            inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
                            i_area = max(1e-6, float(ib.get("w", 0.0)) * float(ib.get("h", 0.0)))
                            if inter / i_area < 0.25:
                                bystander_ids.add(iid)

                    if bystander_ids:
                        bystander_mask = np.isin(id_map, list(bystander_ids)).astype(np.uint8)
                        if int(bystander_mask.sum()) > 0:
                            full_mask = cv2.resize(bystander_mask, (w, h), interpolation=cv2.INTER_NEAREST)
                            kernel = np.ones((5, 5), dtype=np.uint8)
                            full_mask = cv2.dilate(full_mask, kernel, iterations=1)
                            # Never erase pixels belonging to the primary operator mask itself
                            if primary_inst_id is not None:
                                op_mask = (id_map == int(primary_inst_id)).astype(np.uint8)
                                op_full = cv2.resize(op_mask, (w, h), interpolation=cv2.INTER_NEAREST)
                                full_mask = np.where(op_full > 0, 0, full_mask)
                            isolated = bgr.copy()
                            isolated[full_mask > 0] = (20, 22, 26)
                            masked_any = True

            if masked_any:
                ctx.operator_isolated_bgr = isolated
                enc_src = cv2.flip(isolated, 1) if ctx.mirror_x else isolated
                ok_enc, enc_buf = cv2.imencode(".jpg", enc_src, [int(cv2.IMWRITE_JPEG_QUALITY), 84])
                if ok_enc:
                    ctx.operator_isolated_jpeg = enc_buf.tobytes()

            # 2. Adaptive hands ROI crop + upscale ONLY when operator is genuinely distant/standing
            #    across the room (bw < 0.46 and bh < 0.78) OR when a bystander was masked — never crop
            #    normal solo close-up/seated desk users whose outstretched hands reach past their torso!
            if primary_bbox is not None:
                bx = max(0.0, min(0.95, float(primary_bbox.get("x", 0.0))))
                by = max(0.0, min(0.95, float(primary_bbox.get("y", 0.0))))
                bw = max(0.08, min(1.0 - bx, float(primary_bbox.get("w", 1.0))))
                bh = max(0.10, min(1.0 - by, float(primary_bbox.get("h", 1.0))))
                if (bw < 0.46 and bh < 0.78) or (masked_any and (bw < 0.68 or bh < 0.80)):
                    x0 = max(0, min(w - 64, int(round(bx * w))))
                    y0 = max(0, min(h - 64, int(round(by * h))))
                    x1 = max(x0 + 64, min(w, int(round((bx + bw) * w))))
                    y1 = max(y0 + 64, min(h, int(round((by + bh) * h))))
                    crop_bgr = isolated[y0:y1, x0:x1]
                    ch, cw = crop_bgr.shape[:2]
                    if ch >= 32 and cw >= 32:
                        # Upscale distant operators so MediaPipe Hands gets crisp finger pixels
                        longest = max(cw, ch)
                        if longest < 512:
                            scale = min(2.4, 544.0 / float(longest))
                            crop_bgr = cv2.resize(
                                crop_bgr,
                                (max(64, int(round(cw * scale))), max(64, int(round(ch * scale)))),
                                interpolation=cv2.INTER_LINEAR,
                            )
                        ctx.operator_hands_crop_bgr = crop_bgr
                        ctx.operator_hands_crop_rect = (
                            float(x0) / float(w),
                            float(y0) / float(h),
                            float(x1 - x0) / float(w),
                            float(y1 - y0) / float(h),
                        )
                        enc_crop = cv2.flip(crop_bgr, 1) if ctx.mirror_x else crop_bgr
                        ok_c, buf_c = cv2.imencode(".jpg", enc_crop, [int(cv2.IMWRITE_JPEG_QUALITY), 86])
                        if ok_c:
                            ctx.operator_hands_crop_jpeg = buf_c.tobytes()
        except Exception:
            pass

    def _run_stage0_operator_isolation(
        self,
        ctx: InferContext,
        patch: dict[str, Any],
        routing_snap: dict[str, Any],
        eff_model_params: dict[str, Any],
        helper_modalities: set[str] | None = None,
    ) -> list[str]:
        """Stage-0: Run ANE person-instances + body2d first, identify single operator, mask bystanders."""
        subj_slot = routing_snap.get("subjects") or {}
        subjects_active = bool(subj_slot.get("enabled")) or ("subjects" in ctx.req_tasks)
        if not subjects_active or not self._apple_vision.available():
            return []
        with self._sg_lock:
            if self._scene_graph.operator_lock_mode == "multi-user":
                return []

        # Only run Stage-0 if a person-centric Stage-1 modality is active
        person_mods = ("hands", "face", "pose", "subjects")
        has_person_work = any(
            bool((routing_snap.get(m) or {}).get("enabled")) or (m in ctx.req_tasks)
            for m in person_mods
        )
        if not has_person_work:
            return []

        stage0_tasks = ["person-instances", "body2d"]
        seg_slot = routing_snap.get("segmentation") or {}
        pose_slot = routing_snap.get("pose") or {}
        pose_primary = str(pose_slot.get("primaryEngineId") or "")

        # Fast-lane solo-operator Stage-0 cache (180ms TTL):
        # When running 60Hz hands and a fresh (<180ms) Stage-0 check confirmed 0 bystanders
        # in the same scene (no explicit user pose/segmentation enabled), reuse the cached
        # Stage-0 operator detections so fast-lane hands runs in ~16ms instead of ~46ms!
        # Any bystander presence immediately clears the cache so multi-person masking runs every frame.
        helper_cats: list[str] = []
        if not seg_slot.get("enabled") and "segmentation" not in ctx.req_tasks and "person-instances" not in ctx.req_tasks:
            helper_cats.append("segmentation")
        if not pose_slot.get("enabled") and "pose" not in ctx.req_tasks and "body2d" not in ctx.req_tasks:
            helper_cats.append("pose")

        now_mono = time.monotonic()
        cache = self._stage0_solo_cache
        jpeg_len = len(ctx.infer_jpeg)
        h_mods = helper_modalities or set()
        user_wants_seg = bool(seg_slot.get("enabled")) and ("segmentation" not in h_mods) and bool((self.routing.get("segmentation") or {}).get("enabled"))
        user_wants_pose = bool(pose_slot.get("enabled")) and ("pose" not in h_mods) and bool((self.routing.get("pose") or {}).get("enabled"))
        can_reuse_solo = (
            cache is not None
            and "hands" in ctx.req_tasks
            and not user_wants_seg
            and not user_wants_pose
            and (now_mono - float(cache.get("at", 0.0))) < 0.18
            and bool(cache.get("mirror_x")) == bool(ctx.mirror_x)
            and abs(jpeg_len - int(cache.get("jpeg_len", 0))) <= max(6000, int(cache.get("jpeg_len", 1) * 0.35))
        )
        if can_reuse_solo:
            cached_poses = cache.get("poses") or []
            cached_masks = cache.get("inst_masks")
            if cached_poses:
                patch["poses"] = cached_poses
                patch["pose"] = cached_poses[0]
            if cached_masks is not None:
                patch["instanceMasks"] = cached_masks
            ctx.stage0_ane_done.update(stage0_tasks)
            return helper_cats

        t0 = time.perf_counter()
        av_res = self._apple_vision.infer(
            ctx.infer_jpeg,
            stage0_tasks,
            ctx.mirror_x,
        )
        dt_ms = (time.perf_counter() - t0) * 1000.0
        if not av_res:
            return []

        # Apply Stage-0 ANE detections into patch
        self._apply_apple_vision_result(av_res, dt_ms, patch, stage0_tasks)
        ctx.stage0_ane_done.update(stage0_tasks)

        if pose_slot.get("enabled") and pose_primary and pose_primary != "backend:apple-vision-body2d":
            # Keep Stage-0 body2d purely for bbox discovery; Stage-1 pose engine (e.g. rtmw3d) owns patch["pose"]
            patch.get("activeEngines", {}).pop("pose", None)

        # Identify primary operator (read-only against scene_graph tracks so velocity isn't double-stepped)
        poses = patch.get("poses") or ([patch["pose"]] if patch.get("pose") else [])
        inst_masks = patch.get("instanceMasks")
        inst_list = (inst_masks.get("instances") or []) if isinstance(inst_masks, dict) else []
        with self._sg_lock:
            subj_eng_req = str(subj_slot.get("primaryEngineId") or "backend:botsort")
            subj_params = dict(eff_model_params.get("subjects") or {})
            subj_params.update(eff_model_params.get(subj_eng_req) or {})
            if isinstance(subj_params.get("operatorPriority"), str):
                self._scene_graph.operator_priority = str(subj_params["operatorPriority"])
            iso = self._scene_graph.identify_stage0_operator(
                poses=poses,
                instance_masks=inst_masks,
                img_bgr=ctx.get_bgr(),
            )

        if len(poses) <= 1 and len(inst_list) <= 1:
            self._stage0_solo_cache = {
                "at": now_mono,
                "mirror_x": bool(ctx.mirror_x),
                "jpeg_len": jpeg_len,
                "poses": poses,
                "inst_masks": inst_masks,
            }
        else:
            self._stage0_solo_cache = None

        self._build_operator_isolated_frame(
            ctx,
            iso.get("primaryOperatorBbox"),
            iso.get("primaryInstanceId"),
            inst_masks,
        )
        return helper_cats

    def warmup_engines(self, engines: list[str] | None = None) -> dict[str, Any]:
        """Pre-warm ANE worker, CoreML depth, and Python MediaPipe Hands so first user frame is instant."""
        t_start = time.perf_counter()
        warmed: list[dict[str, Any]] = []
        skipped: list[str] = []

        # Create a small valid synthetic JPEG in memory (zero camera dependency)
        dummy_jpeg: bytes | None = None
        if self._has_cv2 and self._has_numpy:
            try:
                import cv2
                import numpy as np

                img = np.full((180, 320, 3), 36, dtype=np.uint8)
                cv2.circle(img, (160, 90), 34, (140, 120, 110), -1)
                ok_enc, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 80])
                if ok_enc:
                    dummy_jpeg = buf.tobytes()
            except Exception:
                dummy_jpeg = None

        if dummy_jpeg is None:
            return {
                "ok": True,
                "warmed": [],
                "skipped": ["no-cv2-jpeg-encoder"],
                "totalMs": round((time.perf_counter() - t_start) * 1000.0, 1),
            }

        req_set = {str(e).strip() for e in (engines or []) if str(e).strip()}

        # 1. Warm Apple Vision ANE worker + CoreML depth in one batched IPC call
        if self._apple_vision.available():
            ane_tasks: list[str] = []
            if not req_set:
                ane_tasks = ["person-instances", "body2d", "face"]
                da2_plug = self.registry.get("backend:da2-coreml")
                if da2_plug and da2_plug.is_available():
                    ane_tasks.append("coreml-depth")
            else:
                ane_map = {
                    "backend:apple-vision-person-instances": "person-instances",
                    "backend:apple-vision-body2d": "body2d",
                    "backend:apple-vision-face": "face",
                    "backend:apple-vision-hands": "hands",
                    "backend:da2-coreml": "coreml-depth",
                    "backend:da2-coreml-small": "coreml-depth-small",
                }
                for eid in req_set:
                    if eid in ane_map and ane_map[eid] not in ane_tasks:
                        ane_tasks.append(ane_map[eid])
            if ane_tasks:
                t0 = time.perf_counter()
                try:
                    res = self._apple_vision.infer(dummy_jpeg, ane_tasks, True)
                    dt = round((time.perf_counter() - t0) * 1000.0, 1)
                    warmed.append({"engine": "apple-vision-ane", "tasks": ane_tasks, "ms": dt, "ok": bool(res)})
                except Exception as exc:
                    skipped.append(f"apple-vision-ane:{exc}")
        else:
            skipped.append("apple-vision-ane:unavailable")

        # 2. Warm Python 3D MediaPipe Hands (in subprocess worker or in-process)
        want_mp_hands = (not req_set) or ("backend:mediapipe-hands" in req_set)
        mp_plug = self.registry.get("backend:mediapipe-hands")
        if want_mp_hands and mp_plug is not None and mp_plug.is_available():
            t0 = time.perf_counter()
            try:
                dummy_ctx = InferContext(
                    raw_jpeg=dummy_jpeg,
                    infer_jpeg=dummy_jpeg,
                    mirror_x=True,
                    edge_threshold=90,
                    dark_room_boost=False,
                    open_vocab_prompts=[],
                    vlm_prompt="",
                    routing_snap={},
                    req_tasks={"hands"},
                    model_params={},
                    requested_signals=set(),
                )
                if (
                    self._ml_supervisor is not None
                    and mp_plug.worker_pool in ("worker-onnx", "worker-heavy")
                ):
                    self._exec_plugin_in_worker(mp_plug, dummy_ctx)
                elif mp_plug.infer_fn is not None:
                    mp_plug.infer_fn(dummy_ctx, {})
                dt = round((time.perf_counter() - t0) * 1000.0, 1)
                warmed.append({"engine": "backend:mediapipe-hands", "ms": dt, "ok": True})
            except Exception as exc:
                skipped.append(f"backend:mediapipe-hands:{exc}")
        elif want_mp_hands:
            skipped.append("backend:mediapipe-hands:unavailable")

        return {
            "ok": True,
            "warmed": warmed,
            "skipped": skipped,
            "totalMs": round((time.perf_counter() - t_start) * 1000.0, 1),
        }

    # ------------------------------------------------------------------
    # Pluggable Inference Dispatch (Zero Hardcoded if/elif!)
    # ------------------------------------------------------------------
    def _run_apple_vision_batch(self, av_tasks: list[str], ctx: InferContext, patch: dict[str, Any]) -> float | None:
        if not av_tasks or not self._apple_vision.available():
            return None
        hands_p = ctx.params_for("backend:apple-vision-hands", "hands")
        ocr_p = ctx.params_for("backend:apple-vision-ocr", "semantics")
        seg_p = ctx.params_for("backend:apple-vision-seg", "segmentation")
        depth_primary = str((ctx.routing_snap.get("depth") or {}).get("primaryEngineId") or "backend:da2-coreml")
        depth_p = ctx.params_for(depth_primary, "depth")
        obj_primary = self.registry.resolve_id(str((ctx.routing_snap.get("objects") or {}).get("primaryEngineId") or ""))
        coreml_det_meta = self._custom_detector_coreml_entries.get(obj_primary) if obj_primary else None
        obj_p = ctx.params_for(obj_primary, "objects") if obj_primary else {}
        coreml_det_conf = (
            float(obj_p["confThreshold"])
            if isinstance(obj_p.get("confThreshold"), (int, float))
            else (float(coreml_det_meta["confThreshold"]) if coreml_det_meta else None)
        )

        def _invoke(jpeg_payload: bytes, task_subset: list[str]) -> float | None:
            if not task_subset:
                return None
            depth_only = all(t.startswith("coreml-depth") for t in task_subset)
            worker = self._apple_depth_vision if depth_only else self._apple_vision
            wants_coreml_obj = "coreml-objects" in task_subset and coreml_det_meta is not None
            t0 = time.perf_counter()
            av_res = worker.infer(
                jpeg_payload,
                task_subset,
                ctx.mirror_x,
                max_hands=int(hands_p["maxHands"]) if isinstance(hands_p.get("maxHands"), (int, float)) else None,
                ocr_level=str(ocr_p["ocrLevel"]) if isinstance(ocr_p.get("ocrLevel"), str) else None,
                ocr_lang_correction=(
                    bool(ocr_p["ocrLangCorrection"]) if isinstance(ocr_p.get("ocrLangCorrection"), bool) else None
                ),
                seg_quality=str(seg_p["segQuality"]) if isinstance(seg_p.get("segQuality"), str) else None,
                requested_signals=sorted(ctx.requested_signals) if ctx.requested_signals else None,
                depth_temporal_alpha=(
                    float(depth_p["temporalAlpha"]) if isinstance(depth_p.get("temporalAlpha"), (int, float)) else None
                ),
                depth_near_percentile=(
                    float(depth_p["nearPercentile"]) if isinstance(depth_p.get("nearPercentile"), (int, float)) else None
                ),
                depth_far_percentile=(
                    float(depth_p["farPercentile"]) if isinstance(depth_p.get("farPercentile"), (int, float)) else None
                ),
                field_profile=ctx.field_profile,
                custom_detector_path=coreml_det_meta["coremlPath"] if wants_coreml_obj else None,
                custom_detector_id=obj_primary if wants_coreml_obj else None,
                custom_detector_conf=coreml_det_conf if wants_coreml_obj else None,
                custom_detector_labels=coreml_det_meta["classes"] if wants_coreml_obj else None,
            )
            dt_ms = (time.perf_counter() - t0) * 1000.0
            if av_res:
                self._apply_apple_vision_result(
                    av_res,
                    dt_ms,
                    patch,
                    task_subset,
                    requested_signals=ctx.requested_signals,
                    img_dims=_probe_image_dimensions(ctx.infer_jpeg),
                    mirror_x=ctx.mirror_x,
                )
                if av_res.get("depth") is not None:
                    patch.setdefault("_auditMeta", {})["depth"] = {
                        "appliedParams": {
                            "temporalAlpha": float(depth_p.get("temporalAlpha", 0.36)),
                            "nearPercentile": float(depth_p.get("nearPercentile", 2.0)),
                            "farPercentile": float(depth_p.get("farPercentile", 98.0)),
                            "aneTask": next((t for t in task_subset if t.startswith("coreml-depth")), "coreml-depth"),
                        },
                        "ignoredParams": [],
                    }
                # Transparent ANE -> ORT CoreML fallback when a custom CoreML detector fails on ANE
                # (e.g. corrupt .mlpackage or non-NMS raw-tensor export), keeping Hub parent ML-free!
                obj_audit = (patch.get("_auditMeta") or {}).get("objects") or {}
                if (
                    wants_coreml_obj
                    and obj_audit.get("aneFailed")
                    and coreml_det_meta is not None
                    and coreml_det_meta.get("onnxPath")
                    and Path(str(coreml_det_meta["onnxPath"])).is_file()
                ):
                    ane_err = str(obj_audit.get("lastError") or "ANE CoreML detector failed")
                    iou_val = float(obj_p["iouThreshold"]) if isinstance(obj_p.get("iouThreshold"), (int, float)) else None
                    max_det_val = int(obj_p["maxDet"]) if isinstance(obj_p.get("maxDet"), (int, float)) else None
                    fb_res = self.infer_custom_detector_onnx(
                        obj_primary,
                        jpeg_payload,
                        mirror_x=ctx.mirror_x,
                        conf=coreml_det_conf,
                        iou=iou_val,
                        max_det=max_det_val,
                    )
                    if fb_res.get("ok"):
                        fb_ms = float(fb_res.get("latencyMs") or dt_ms)
                        patch["objects"] = fb_res.get("objects") or []
                        patch["activeEngines"]["objects"] = obj_primary
                        patch["timingsMs"][obj_primary] = round(fb_ms, 2)
                        self._record_latency(obj_primary, fb_ms)
                        patch.setdefault("_auditMeta", {})["objects"] = {
                            "aneFailed": False,
                            "runtimeTagOverride": "ORT CoreML (ANE fallback)",
                            "fallbackReason": ane_err,
                        }
                return dt_ms
            return None

        # When Stage-0 masked out bystanders, run operator-centric ANE tasks (face/hands/body)
        # on the bystander-masked image and keep scene-level tasks (CoreML depth, flow, OCR) on full frame.
        if ctx.operator_isolated_jpeg is not None:
            iso_task_names = {"face", "hands", "body2d", "body3d"}
            iso_tasks = [t for t in av_tasks if t in iso_task_names]
            scene_tasks = [t for t in av_tasks if t not in iso_task_names]
            total_dt = 0.0
            got_any = False
            if scene_tasks:
                d1 = _invoke(ctx.infer_jpeg, scene_tasks)
                if d1 is not None:
                    total_dt += d1
                    got_any = True
            if iso_tasks:
                d2 = _invoke(ctx.operator_isolated_jpeg, iso_tasks)
                if d2 is not None:
                    total_dt += d2
                    got_any = True
            return total_dt if got_any else None

        return _invoke(ctx.infer_jpeg, av_tasks)

    def _run_preprocess_inproc(
        self,
        jpeg_bytes: bytes,
        *,
        engine_id: str,
        force_boost: bool,
        trigger_luma: float | None = None,
        clahe_clip_limit: float | None = None,
        gamma_floor: float | None = None,
        include_histogram: bool = False,
    ) -> tuple[bytes, dict[str, Any]]:
        zd_sess = self._ensure_zero_dce() if engine_id == "backend:zero-dce-plus" else None
        return self._preprocess.process_jpeg(
            jpeg_bytes,
            engine_id=engine_id,
            force_boost=force_boost,
            zero_dce_session=zd_sess,
            trigger_luma=float(trigger_luma) if isinstance(trigger_luma, (int, float)) else None,
            clahe_clip_limit=float(clahe_clip_limit) if isinstance(clahe_clip_limit, (int, float)) else None,
            gamma_floor=float(gamma_floor) if isinstance(gamma_floor, (int, float)) else None,
            include_histogram=include_histogram,
        )

    def infer_jpeg(
        self,
        jpeg_bytes: bytes,
        tasks: list[str] | None = None,
        engines: dict[str, str] | None = None,
        mirror_x: bool | None = None,
        edge_threshold: int | None = None,
        broadcast: bool = False,
        dark_room_boost: bool | None = None,
        open_vocab_prompts: list[str] | None = None,
        model_params: dict[str, dict[str, Any]] | None = None,
        requested_signals: list[str] | None = None,
        helper_modalities: list[str] | None = None,
        source_frame_id: int | None = None,
        capture_ts_ms: float | None = None,
        video_frame_indexed: bool | None = None,
        field_profile: str | None = None,
    ) -> dict[str, Any]:
        patch, _planes = self.infer_jpeg_with_planes(
            jpeg_bytes,
            tasks=tasks,
            engines=engines,
            mirror_x=mirror_x,
            edge_threshold=edge_threshold,
            broadcast=broadcast,
            dark_room_boost=dark_room_boost,
            open_vocab_prompts=open_vocab_prompts,
            model_params=model_params,
            requested_signals=requested_signals,
            helper_modalities=helper_modalities,
            source_frame_id=source_frame_id,
            capture_ts_ms=capture_ts_ms,
            video_frame_indexed=video_frame_indexed,
            field_profile=field_profile,
        )
        return patch

    def infer_jpeg_with_planes(
        self,
        jpeg_bytes: bytes,
        tasks: list[str] | None = None,
        engines: dict[str, str] | None = None,
        mirror_x: bool | None = None,
        edge_threshold: int | None = None,
        broadcast: bool = False,
        dark_room_boost: bool | None = None,
        open_vocab_prompts: list[str] | None = None,
        model_params: dict[str, dict[str, Any]] | None = None,
        requested_signals: list[str] | None = None,
        helper_modalities: list[str] | None = None,
        source_frame_id: int | None = None,
        capture_ts_ms: float | None = None,
        video_frame_indexed: bool | None = None,
        field_profile: str | None = None,
    ) -> tuple[dict[str, Any], list[tuple[dict[str, Any], bytes]]]:
        """Synchronously runs requested perception plugins and returns `(json_patch, binary_planes)`."""
        t0_infer_wall = time.perf_counter()
        self._last_jpeg = jpeg_bytes
        if not broadcast:
            self._last_http_infer_at = time.monotonic()
        with self._lock:
            routing_snap = {k: dict(v) for k, v in self.routing.items()}
            if engines:
                for mod_key, eng_id in engines.items():
                    if eng_id:
                        routing_snap.setdefault(mod_key, {"enabled": True, "primaryEngineId": eng_id})
                        routing_snap[mod_key]["primaryEngineId"] = self.registry.resolve_id(eng_id)
                        routing_snap[mod_key]["enabled"] = True
            eff_mirror = self.mirror_x if mirror_x is None else bool(mirror_x)
            eff_edge_thresh = self.edge_threshold if edge_threshold is None else max(10, min(180, int(edge_threshold)))
            eff_dark = self.dark_room_boost if dark_room_boost is None else bool(dark_room_boost)
            eff_prompts = list(open_vocab_prompts) if open_vocab_prompts else list(self.open_vocab_prompts)
            eff_vlm_prompt = self.vlm_prompt

        if tasks is not None:
            req_tasks = {str(t).strip().lower() for t in tasks if str(t).strip()}
        else:
            req_tasks = set()
            for cat, slot in routing_snap.items():
                if not slot.get("enabled"):
                    continue
                eng_id = str(slot.get("primaryEngineId") or "")
                if not _is_backend_executable_engine_id(eng_id):
                    continue
                plugin = self.registry.get(eng_id)
                req_tasks.add(plugin.backend_task if plugin else cat)
            if eff_dark:
                req_tasks.add("preprocess")

        patch: dict[str, Any] = {
            "ok": True,
            "activeEngines": {},
            "routingStatus": {},
            "timingsMs": {},
            "capabilities": self.capabilities(),
        }

        eff_model_params = dict(model_params) if isinstance(model_params, dict) else {}
        eff_requested_signals = {
            str(s).strip() for s in (requested_signals or []) if isinstance(s, str) and s.strip()
        }

        # 0. Dark-room pre-processing (mutates inference copy only; never leak sticky dark boost into scoped lane calls!)
        infer_bytes = jpeg_bytes
        should_preprocess = (
            ("preprocess" in req_tasks or bool(dark_room_boost))
            if tasks is not None
            else ("preprocess" in req_tasks or eff_dark)
        )
        if should_preprocess and self._has_cv2 and self._has_numpy:
            pre_eng = str((routing_snap.get("preprocess") or {}).get("primaryEngineId") or "backend:opencv-clahe-gamma")
            if not pre_eng.startswith("backend:"):
                pre_eng = "backend:opencv-clahe-gamma"
            pre_params = dict(eff_model_params.get("preprocess") or {})
            pre_params.update(eff_model_params.get(pre_eng) or {})
            trig_luma = float(pre_params["triggerLuma"]) if isinstance(pre_params.get("triggerLuma"), (int, float)) else None
            clahe_clip = float(pre_params["claheClipLimit"]) if isinstance(pre_params.get("claheClipLimit"), (int, float)) else None
            g_floor = float(pre_params["gammaFloor"]) if isinstance(pre_params.get("gammaFloor"), (int, float)) else None
            inc_hist = "lumaHistogram" in eff_requested_signals

            pre_worker_err: str | None = None
            if pre_eng == "backend:zero-dce-plus" and self._ml_supervisor is not None:
                # Honor worker-onnx process boundary: Zero-DCE++ ONNX runs inside the realtime worker!
                t0_pre = time.perf_counter()
                try:
                    pre_res, out_jpeg = self._ml_supervisor.call_rpc_with_payload(
                        "realtime",
                        "preprocess_jpeg",
                        {
                            "engineId": pre_eng,
                            "forceBoost": eff_dark,
                            "triggerLuma": trig_luma,
                            "claheClipLimit": clahe_clip,
                            "gammaFloor": g_floor,
                            "includeHistogram": inc_hist,
                        },
                        payload=jpeg_bytes,
                    )
                    if pre_res.get("ok") and isinstance(pre_res.get("meta"), dict):
                        infer_bytes = out_jpeg or jpeg_bytes
                        pre_meta = dict(pre_res["meta"])
                    else:
                        raise MlWorkerError(str(pre_res.get("error") or "Zero-DCE++ worker preprocess failed"))
                except MlWorkerError as exc:
                    pre_worker_err = str(exc)
                    infer_bytes = jpeg_bytes
                    pre_meta = {
                        "mode": "passthrough",
                        "meanLuma": 100.0,
                        "boostApplied": False,
                        "addedLatencyMs": round((time.perf_counter() - t0_pre) * 1000.0, 2),
                        "engineId": pre_eng,
                        "error": pre_worker_err,
                        "triggerLuma": trig_luma if trig_luma is not None else 65.0,
                        "claheClipLimit": clahe_clip if clahe_clip is not None else 2.6,
                        "gammaFloor": g_floor if g_floor is not None else 0.42,
                    }
            else:
                infer_bytes, pre_meta = self._run_preprocess_inproc(
                    jpeg_bytes,
                    engine_id=pre_eng,
                    force_boost=eff_dark,
                    trigger_luma=trig_luma,
                    clahe_clip_limit=clahe_clip,
                    gamma_floor=g_floor,
                    include_histogram=inc_hist,
                )

            # Honest model attribution: never credit Zero-DCE++ with CLAHE fallback or failed passthrough
            pre_mode = str(pre_meta.get("mode") or "")
            if pre_worker_err is not None:
                actual_pre_eng: str | None = None
                pre_state = "error"
                pre_frames = 0
                pre_reason: str | None = pre_worker_err
                pre_runtime_tag = "ONNX" if pre_eng == "backend:zero-dce-plus" else "OpenCV"
            elif pre_eng == "backend:zero-dce-plus" and pre_mode != "zero-dce-plus":
                if pre_mode == "clahe-gamma":
                    actual_pre_eng = "backend:opencv-clahe-gamma"
                    pre_state = "fallback"
                    pre_frames = 0
                    pre_reason = "Zero-DCE++ ONNX weights unavailable; ran OpenCV CLAHE+Gamma fallback"
                    pre_runtime_tag = "OpenCV"
                elif pre_mode == "auto-standby":
                    has_zd_weights = (MODELS_DIR / "zero_dce_plus.onnx").is_file()
                    actual_pre_eng = pre_eng if has_zd_weights else "backend:opencv-clahe-gamma"
                    pre_state = "live" if has_zd_weights else "fallback"
                    pre_frames = 1 if has_zd_weights else 0
                    pre_reason = None if has_zd_weights else "Zero-DCE++ ONNX weights unavailable; standing by on OpenCV"
                    pre_runtime_tag = "ONNX" if has_zd_weights else "OpenCV"
                else:
                    actual_pre_eng = None
                    pre_state = "unavailable"
                    pre_frames = 0
                    pre_reason = "Zero-DCE++ ONNX preprocessing unavailable"
                    pre_runtime_tag = "ONNX"
            else:
                actual_pre_eng = pre_eng
                pre_state = "live"
                pre_frames = 1
                pre_reason = None
                pre_runtime_tag = "ONNX" if actual_pre_eng == "backend:zero-dce-plus" else "OpenCV"

            if actual_pre_eng != pre_eng:
                pre_meta["requestedEngineId"] = pre_eng
                pre_meta["engineId"] = actual_pre_eng
            patch["preprocess"] = pre_meta
            if actual_pre_eng is not None:
                patch["activeEngines"]["preprocess"] = actual_pre_eng
                patch["timingsMs"][actual_pre_eng] = pre_meta["addedLatencyMs"]
            pre_applied = {
                "darkRoomBoost": eff_dark,
                "meanLuma": pre_meta.get("meanLuma"),
                "boostApplied": bool(pre_meta.get("boostApplied")),
                "triggerLuma": pre_meta.get("triggerLuma"),
                "claheClipLimit": pre_meta.get("claheClipLimit"),
                "gammaFloor": pre_meta.get("gammaFloor"),
            }
            pre_routing_entry: dict[str, Any] = {
                "requestedModelId": pre_eng,
                "actualModelId": actual_pre_eng,
                "runtimeTag": pre_runtime_tag,
                "state": pre_state,
                "epoch": 0,
                "latencyMs": pre_meta["addedLatencyMs"],
                "framesFromModel": pre_frames,
                "detectionsCount": 1 if (pre_meta.get("boostApplied") and pre_frames > 0) else 0,
                "appliedParams": pre_applied,
            }
            if pre_reason:
                pre_routing_entry["reason"] = pre_reason
            patch["routingStatus"]["preprocess"] = pre_routing_entry
            if pre_worker_err is not None:
                self.registry.record_direct_run(
                    pre_eng,
                    float(pre_meta["addedLatencyMs"]),
                    0,
                    applied_params=pre_applied,
                    ignored_params=[],
                    error=pre_worker_err,
                )
            elif actual_pre_eng is not None:
                self.registry.record_direct_run(
                    actual_pre_eng,
                    float(pre_meta["addedLatencyMs"]),
                    1 if pre_meta.get("boostApplied") else 0,
                    applied_params=pre_applied,
                    ignored_params=[],
                    error="",
                )
                self._record_latency(actual_pre_eng, float(pre_meta["addedLatencyMs"]))

        # 1. Stage-0 upstream operator isolation (runs ANE person-instances + body2d FIRST, masks bystanders!)
        helper_set_in = {str(m).strip() for m in (helper_modalities or []) if isinstance(m, str) and m.strip()}
        eff_field_profile = (
            str(field_profile).strip().lower()
            if isinstance(field_profile, str) and field_profile.strip()
            else self.get_active_field_profile()
        )
        ctx = InferContext(
            raw_jpeg=jpeg_bytes,
            infer_jpeg=infer_bytes,
            mirror_x=eff_mirror,
            edge_threshold=eff_edge_thresh,
            dark_room_boost=eff_dark,
            open_vocab_prompts=eff_prompts,
            vlm_prompt=eff_vlm_prompt,
            routing_snap=routing_snap,
            req_tasks=req_tasks,
            model_params=eff_model_params,
            requested_signals=eff_requested_signals,
            field_profile=eff_field_profile,
        )
        stage0_internal_helpers = self._run_stage0_operator_isolation(
            ctx,
            patch,
            routing_snap,
            eff_model_params,
            helper_modalities=helper_set_in,
        )
        # 1b. Dispatch remaining active Stage-1 registered plugins
        self.registry.dispatch_infer(
            ctx,
            patch,
            self._run_apple_vision_batch,
            self._record_latency,
            worker_executor_fn=self._exec_plugin_in_worker if self._ml_supervisor is not None else None,
        )
        if patch.get("hands"):
            bgr = ctx._bgr_image
            if bgr is not None:
                ar = float(bgr.shape[1]) / max(1.0, float(bgr.shape[0]))
            elif ctx._image_dims is not None:
                ar = float(ctx._image_dims[0]) / max(1.0, float(ctx._image_dims[1]))
            else:
                dims = _probe_image_dimensions(infer_bytes) or _probe_image_dimensions(jpeg_bytes)
                ar = (float(dims[0]) / max(1.0, float(dims[1]))) if dims else (16.0 / 9.0)
            enrich_hands_list(patch.get("hands"), aspect_ratio=ar, mirrored=eff_mirror)

        # 2. Audio attachment
        audio_state = self._get_latest_audio()
        if "audio" in req_tasks or audio_state.get("vadActive") or audio_state.get("speakerScores"):
            patch["audio"] = audio_state

        # 3. Multi-subject scene graph fusion (applying per-request operatorPriority / maxSubjects)
        subj_eng_req = str((routing_snap.get("subjects") or {}).get("primaryEngineId") or "backend:botsort")
        subj_params = dict(eff_model_params.get("subjects") or {})
        subj_params.update(eff_model_params.get(subj_eng_req) or {})
        force_subjects = "subjects" in req_tasks
        with self._sg_lock:
            if isinstance(subj_params.get("operatorPriority"), str):
                self._scene_graph.operator_priority = str(subj_params["operatorPriority"])
            if isinstance(subj_params.get("maxSubjects"), (int, float)):
                self._scene_graph.max_subjects = max(1, min(12, int(subj_params["maxSubjects"])))
            self._fuse_subjects_into_patch(
                patch,
                force_subjects=force_subjects,
                routing_snap=routing_snap,
                img_bgr=ctx._bgr_image,
            )

        # 3b. Post-landmark Gear 1 custom temporal classifiers (runs on enriched hands/pose/face)
        self._run_post_landmark_temporals(
            patch,
            routing_snap=routing_snap,
            model_params=eff_model_params,
            req_tasks=req_tasks,
        )

        # Strip internal helper-only categories from response status/overlays so disabled user
        # categories stay clean while consumer models (like Solo People Lock) get rich detections.
        all_helpers = list(helper_modalities or [])
        for sh in stage0_internal_helpers:
            if sh not in all_helpers:
                all_helpers.append(sh)
        if all_helpers:
            helper_set = {str(m).strip() for m in all_helpers if isinstance(m, str) and m.strip()}
            for hm in helper_set:
                patch["activeEngines"].pop(hm, None)
                patch["routingStatus"].pop(hm, None)
                if hm == "pose":
                    patch.pop("pose", None)
                    patch.pop("poses", None)
                elif hm == "face":
                    patch.pop("face", None)
                    patch.pop("faces", None)
                elif hm == "segmentation":
                    patch.pop("segmentation", None)
                    patch.pop("instanceMasks", None)
                    patch.pop("bodyParts", None)
                elif hm == "objects":
                    patch.pop("objects", None)

        # 4. Periodic idle runner memory reclamation (>60s unused)
        now_mono = time.monotonic()
        if now_mono - self._last_sweep_mono > 20.0:
            self._last_sweep_mono = now_mono
            active_ids = {
                self.registry.resolve_id(str(s.get("primaryEngineId") or ""))
                for s in routing_snap.values()
                if s.get("enabled")
            }
            self.registry.sweep_idle_runners(now_mono, active_ids)
            if self._ml_supervisor is not None:
                self._ml_supervisor.sweep_idle(now_mono)

        if source_frame_id is not None:
            patch["sourceFrameId"] = int(source_frame_id)
        if capture_ts_ms is not None:
            patch["captureTsMs"] = float(capture_ts_ms)
        if source_frame_id is not None or capture_ts_ms is not None:
            infer_total_ms = round((time.perf_counter() - t0_infer_wall) * 1000.0, 2)
            sfid = int(source_frame_id) if source_frame_id is not None else 0
            cts = float(capture_ts_ms) if capture_ts_ms is not None else float(int(time.time() * 1000))
            mod_frames: dict[str, dict[str, Any]] = {}
            for cat, eng_id in (patch.get("activeEngines") or {}).items():
                lat = patch.get("timingsMs", {}).get(eng_id) if isinstance(eng_id, str) else None
                mod_frames[str(cat)] = {
                    "sourceFrameId": sfid,
                    "captureTsMs": cts,
                    "latencyMs": round(float(lat), 2) if isinstance(lat, (int, float)) else infer_total_ms,
                }
            patch["timing"] = {
                "sourceFrameId": sfid,
                "captureTsMs": cts,
                "videoFrameIndexed": bool(video_frame_indexed) if video_frame_indexed is not None else True,
                "modalityFrames": mod_frames,
            }

        raw_binary_planes = patch.pop("_binaryPlanes", None)
        binary_planes: list[tuple[dict[str, Any], bytes]] = (
            raw_binary_planes if isinstance(raw_binary_planes, list) else []
        )
        if binary_planes and (source_frame_id is not None or capture_ts_ms is not None):
            enriched_planes: list[tuple[dict[str, Any], bytes]] = []
            for p_desc, p_bytes in binary_planes:
                d = dict(p_desc)
                if source_frame_id is not None:
                    d.setdefault("sourceFrameId", int(source_frame_id))
                if capture_ts_ms is not None:
                    d.setdefault("captureTsMs", float(capture_ts_ms))
                enriched_planes.append((d, p_bytes))
            binary_planes = enriched_planes

        if broadcast and (patch["activeEngines"] or patch.get("customOutputs")):
            self.ingest_external_frame(
                patch,
                binary_planes=binary_planes or None,
                _temporals_ran=True,
            )

        return patch, binary_planes

    def run_quick_benchmark(self) -> dict[str, Any]:
        """Runs a fast synthetic multi-domain self-benchmark across ready local plugins."""
        if not (self._has_cv2 and self._has_numpy):
            return {"ok": False, "error": "OpenCV + NumPy required for server benchmark"}
        import cv2
        import numpy as np

        canvas = np.full((360, 640, 3), 24, dtype=np.uint8)
        cv2.rectangle(canvas, (70, 40), (570, 320), (210, 210, 210), 3)
        cv2.line(canvas, (70, 40), (200, 140), (180, 180, 180), 2)
        cv2.line(canvas, (570, 40), (440, 140), (180, 180, 180), 2)
        if hasattr(cv2, "aruco"):
            d = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
            tag = cv2.aruco.generateImageMarker(d, 7, 96)
            canvas[132:228, 272:368] = cv2.cvtColor(tag, cv2.COLOR_GRAY2BGR)
        ok, buf = cv2.imencode(".jpg", canvas, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        if not ok:
            return {"ok": False, "error": "Could not encode synthetic benchmark frame"}
        jpeg = buf.tobytes()

        tests = [
            ("preprocess", "backend:opencv-clahe-gamma", ["preprocess"]),
            ("geometry", "backend:opencv-canny-hough", ["geometry"]),
            ("geometry", "backend:elsed-lines", ["geometry"]),
            ("motion", "backend:opencv-flow-lk", ["flow"]),
            ("objects", "backend:apriltag-aruco", ["apriltag"]),
        ]
        if self._apple_vision.available():
            tests.extend([
                ("hands", "backend:apple-vision-hands", ["hands"]),
                ("segmentation", "backend:apple-vision-person-instances", ["person-instances"]),
                ("semantics", "backend:apple-vision-ocr", ["ocr"]),
            ])
        da2 = self.registry.get("backend:depth-anything-v2-onnx")
        if da2 and da2.is_available():
            tests.append(("depth", "backend:depth-anything-v2-onnx", ["depth"]))

        results: list[dict[str, Any]] = []
        for mod, eng_id, tasks in tests:
            self.infer_jpeg(jpeg, tasks=tasks, engines={mod: eng_id}, dark_room_boost=(mod == "preprocess"))
            times = []
            last_out: dict[str, Any] = {}
            for _ in range(3):
                t0 = time.perf_counter()
                last_out = self.infer_jpeg(jpeg, tasks=tasks, engines={mod: eng_id}, dark_room_boost=(mod == "preprocess"))
                times.append((time.perf_counter() - t0) * 1000.0)
            avg_ms = sum(times) / len(times)
            results.append(
                {
                    "modality": mod,
                    "engineId": eng_id,
                    "avgLatencyMs": round(avg_ms, 2),
                    "fps": round(1000.0 / max(0.5, avg_ms), 1),
                    "active": eng_id in (last_out.get("activeEngines") or {}).values(),
                }
            )
        return {"ok": True, "timestampMs": int(time.time() * 1000), "results": results}

    def _has_active_backend_tasks(self) -> bool:
        with self._lock:
            if self.dark_room_boost:
                return True
            for slot in self.routing.values():
                if not slot.get("enabled"):
                    continue
                if _is_backend_executable_engine_id(str(slot.get("primaryEngineId") or "")):
                    return True
            return False

    def _worker_loop(self) -> None:
        last_seq = 0
        while not self._stop_event.is_set():
            if not self._frame_provider:
                time.sleep(0.2)
                continue
            seq, jpeg_bytes, _at = self._frame_provider.wait_for_frame(last_seq, timeout=0.5)
            if not jpeg_bytes or seq == last_seq:
                continue
            last_seq = seq
            self._last_jpeg = jpeg_bytes
            # Avoid duplicate inference when native ANE camera is already broadcasting or
            # when the browser's 3-lane `useLatestFrame` pipeline is driving inference directly.
            if self._native_cam.active:
                continue
            if (time.monotonic() - self._last_http_infer_at) < 2.0:
                continue
            if not self._has_active_backend_tasks():
                continue
            self.infer_jpeg(
                jpeg_bytes,
                tasks=None,
                broadcast=True,
                source_frame_id=int(seq),
                capture_ts_ms=float(int(time.time() * 1000)),
                video_frame_indexed=False,
            )

    def start(self) -> None:
        self._stop_event.clear()
        self._worker_thread = threading.Thread(target=self._worker_loop, daemon=True)
        self._worker_thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        self._native_cam.stop()
        self._apple_vision.stop()
        self._apple_depth_vision.stop()
        self.osc_publisher.close()
        if self._ml_supervisor is not None:
            self._ml_supervisor.stop()
        self._sota.unload_all()
