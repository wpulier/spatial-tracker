"""Zero-dependency VMC / OSC 1.0 UDP Bridge for 60Hz ARKit & External Avatar I/O.

- Pure Python stdlib OSC binary decoder & encoder (supports single messages + `#bundle`).
- Inbound UDP listener (default :39539): ingests VMC Protocol (`/VMC/Ext/Root/Pos`,
  `/VMC/Ext/Bone/Pos`, `/VMC/Ext/Blend/Val`, `/VMC/Ext/Blend/Apply`) plus extended
  `/SpatialTracker/LiDAR/Floor` and `/SpatialTracker/IMU/Gravity` from our iOS ARKit
  companion sender or any App Store ARKit VMC app (Waidayo, MocapForStreamer, VMC, etc.).
- Converts Unity/VMC Left-Handed (+X right, +Y up, +Z forward) to Right-Handed Three.js/VRM
  (+X right, +Y up, +Z toward viewer):
    pos_rh  = (x, y, -z)
    quat_rh = (-qx, -qy, qz, qw)
- Outbound UDP relay: broadcasts any solved SpatialTracker pose/blendshapes in standard VMC
  format to Unity, Unreal Engine (VMC4UE), Warudo, VSeeFace, or Blender.
"""
from __future__ import annotations

import math
import socket
import struct
import threading
import time
from typing import Any, Callable


# ---------------------------------------------------------------------------
# Pure Python OSC 1.0 Binary Codec (Zero pip dependencies)
# ---------------------------------------------------------------------------

def _pad4(n: int) -> int:
    return (n + 3) & ~3


def _read_osc_string(buf: bytes, offset: int) -> tuple[str, int]:
    end = buf.find(b"\x00", offset)
    if end == -1:
        return buf[offset:].decode("utf-8", "replace"), len(buf)
    s = buf[offset:end].decode("utf-8", "replace")
    next_off = _pad4(end + 1)
    return s, min(len(buf), next_off)


def _encode_osc_string(s: str) -> bytes:
    raw = s.encode("utf-8") + b"\x00"
    pad = _pad4(len(raw)) - len(raw)
    return raw + (b"\x00" * pad)


def encode_osc_message(address: str, *args: Any) -> bytes:
    """Encodes a single OSC 1.0 message (`s`, `f`, `i`, `T`/`F`)."""
    tags = [","]
    payload = bytearray()
    for a in args:
        if isinstance(a, bool):
            tags.append("T" if a else "F")
        elif isinstance(a, int):
            tags.append("i")
            payload.extend(struct.pack(">i", a))
        elif isinstance(a, float):
            tags.append("f")
            payload.extend(struct.pack(">f", a))
        elif isinstance(a, str):
            tags.append("s")
            payload.extend(_encode_osc_string(a))
        else:
            tags.append("s")
            payload.extend(_encode_osc_string(str(a)))
    return _encode_osc_string(address) + _encode_osc_string("".join(tags)) + bytes(payload)


def encode_osc_bundle(messages: list[bytes], timetag: int = 1) -> bytes:
    """Wraps encoded OSC messages in a single `#bundle` packet."""
    out = bytearray(b"#bundle\x00")
    out.extend(struct.pack(">Q", timetag))
    for m in messages:
        out.extend(struct.pack(">i", len(m)))
        out.extend(m)
    return bytes(out)


def parse_osc_packet(data: bytes) -> list[tuple[str, list[Any]]]:
    """Parses a raw OSC message or nested `#bundle` into `[(address, [args...]), ...]`."""
    out: list[tuple[str, list[Any]]] = []
    if not data:
        return out
    if data.startswith(b"#bundle\x00"):
        off = 16  # 8-byte header + 8-byte timetag
        n = len(data)
        while off + 4 <= n:
            elem_len = struct.unpack_from(">i", data, off)[0]
            off += 4
            if elem_len <= 0 or off + elem_len > n:
                break
            out.extend(parse_osc_packet(data[off : off + elem_len]))
            off += elem_len
        return out

    address, off = _read_osc_string(data, 0)
    if not address.startswith("/") or off >= len(data):
        return out
    typetags, off = _read_osc_string(data, off)
    if not typetags.startswith(","):
        return out

    args: list[Any] = []
    for tag in typetags[1:]:
        if tag == "f":
            if off + 4 > len(data):
                break
            args.append(struct.unpack_from(">f", data, off)[0])
            off += 4
        elif tag == "i":
            if off + 4 > len(data):
                break
            args.append(struct.unpack_from(">i", data, off)[0])
            off += 4
        elif tag == "d":
            if off + 8 > len(data):
                break
            args.append(struct.unpack_from(">d", data, off)[0])
            off += 8
        elif tag == "s":
            val, off = _read_osc_string(data, off)
            args.append(val)
        elif tag == "T":
            args.append(True)
        elif tag == "F":
            args.append(False)
        elif tag == "N":
            args.append(None)
        elif tag == "b":
            if off + 4 > len(data):
                break
            blen = struct.unpack_from(">i", data, off)[0]
            off += 4
            args.append(data[off : off + blen])
            off = _pad4(off + blen)
    out.append((address, args))
    return out


# ---------------------------------------------------------------------------
# Handedness Conversion & Bone Name Normalization (VMC/ARKit -> HumanoidBoneName)
# ---------------------------------------------------------------------------

def lh_pos_to_rh(x: float, y: float, z: float) -> dict[str, float]:
    """Unity/VMC Left-Handed (+X right, +Y up, +Z forward) -> Right-Handed Three.js (+Z toward viewer)."""
    return {"x": round(float(x), 4), "y": round(float(y), 4), "z": round(float(-z), 4)}


def lh_quat_to_rh(qx: float, qy: float, qz: float, qw: float) -> list[float]:
    """Unity/VMC Left-Handed quaternion -> Right-Handed unit quaternion `[-qx, -qy, qz, qw]`."""
    nx, ny, nz, nw = -float(qx), -float(qy), float(qz), float(qw)
    norm = math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw)
    if norm < 1e-8:
        return [0.0, 0.0, 0.0, 1.0]
    inv = 1.0 / norm
    return [round(nx * inv, 5), round(ny * inv, 5), round(nz * inv, 5), round(nw * inv, 5)]


def rh_quat_to_lh(quat: list[float]) -> tuple[float, float, float, float]:
    """Inverse involution: Right-Handed Three.js quat -> Unity/VMC Left-Handed quat."""
    qx, qy, qz, qw = lh_quat_to_rh(quat[0], quat[1], quat[2], quat[3])
    return (qx, qy, qz, qw)


VMC_BONE_MAP: dict[str, str] = {
    # Unity HumanBodyBones / VMC PascalCase
    "Hips": "hips",
    "Spine": "spine",
    "Chest": "chest",
    "UpperChest": "upperChest",
    "Neck": "neck",
    "Head": "head",
    "LeftShoulder": "leftShoulder",
    "LeftUpperArm": "leftUpperArm",
    "LeftLowerArm": "leftLowerArm",
    "LeftHand": "leftHand",
    "RightShoulder": "rightShoulder",
    "RightUpperArm": "rightUpperArm",
    "RightLowerArm": "rightLowerArm",
    "RightHand": "rightHand",
    "LeftUpperLeg": "leftUpperLeg",
    "LeftLowerLeg": "leftLowerLeg",
    "LeftFoot": "leftFoot",
    "LeftToes": "leftToes",
    "RightUpperLeg": "rightUpperLeg",
    "RightLowerLeg": "rightLowerLeg",
    "RightFoot": "rightFoot",
    "RightToes": "rightToes",
    # Fingers
    "LeftThumbProximal": "leftThumbMetacarpal",
    "LeftThumbIntermediate": "leftThumbProximal",
    "LeftThumbDistal": "leftThumbDistal",
    "LeftIndexProximal": "leftIndexProximal",
    "LeftIndexIntermediate": "leftIndexIntermediate",
    "LeftIndexDistal": "leftIndexDistal",
    "LeftMiddleProximal": "leftMiddleProximal",
    "LeftMiddleIntermediate": "leftMiddleIntermediate",
    "LeftMiddleDistal": "leftMiddleDistal",
    "LeftRingProximal": "leftRingProximal",
    "LeftRingIntermediate": "leftRingIntermediate",
    "LeftRingDistal": "leftRingDistal",
    "LeftLittleProximal": "leftLittleProximal",
    "LeftLittleIntermediate": "leftLittleIntermediate",
    "LeftLittleDistal": "leftLittleDistal",
    "RightThumbProximal": "rightThumbMetacarpal",
    "RightThumbIntermediate": "rightThumbProximal",
    "RightThumbDistal": "rightThumbDistal",
    "RightIndexProximal": "rightIndexProximal",
    "RightIndexIntermediate": "rightIndexIntermediate",
    "RightIndexDistal": "rightIndexDistal",
    "RightMiddleProximal": "rightMiddleProximal",
    "RightMiddleIntermediate": "rightMiddleIntermediate",
    "RightMiddleDistal": "rightMiddleDistal",
    "RightRingProximal": "rightRingProximal",
    "RightRingIntermediate": "rightRingIntermediate",
    "RightRingDistal": "rightRingDistal",
    "RightLittleProximal": "rightLittleProximal",
    "RightLittleIntermediate": "rightLittleIntermediate",
    "RightLittleDistal": "rightLittleDistal",
    # Apple ARKit ARSkeleton.JointName aliases
    "hips_joint": "hips",
    "spine_2_joint": "spine",
    "spine_5_joint": "chest",
    "spine_7_joint": "upperChest",
    "neck_1_joint": "neck",
    "head_joint": "head",
    "left_shoulder_1_joint": "leftShoulder",
    "left_arm_joint": "leftUpperArm",
    "left_forearm_joint": "leftLowerArm",
    "left_hand_joint": "leftHand",
    "right_shoulder_1_joint": "rightShoulder",
    "right_arm_joint": "rightUpperArm",
    "right_forearm_joint": "rightLowerArm",
    "right_hand_joint": "rightHand",
    "left_upLeg_joint": "leftUpperLeg",
    "left_leg_joint": "leftLowerLeg",
    "left_foot_joint": "leftFoot",
    "left_toes_joint": "leftToes",
    "right_upLeg_joint": "rightUpperLeg",
    "right_leg_joint": "rightLowerLeg",
    "right_foot_joint": "rightFoot",
    "right_toes_joint": "rightToes",
}

CANONICAL_TO_VMC_BONE: dict[str, str] = {
    v: k for k, v in VMC_BONE_MAP.items() if not k.endswith("_joint")
}

# Ordered 17-joint projection for backward-compatible 2D/3D overlays (matches apple-vision-17 layout)
_PROJECTED_ORDER = (
    "head", "neck", "leftUpperArm", "rightUpperArm",
    "leftLowerArm", "rightLowerArm", "leftHand", "rightHand",
    "leftUpperLeg", "rightUpperLeg", "hips", "spine", "chest",
    "leftLowerLeg", "rightLowerLeg", "leftFoot", "rightFoot",
)

# Default standing T-pose offsets (meters relative to hips) for fallback projection when bone pos is omitted
_DEFAULT_OFFSETS_M: dict[str, tuple[float, float, float]] = {
    "hips": (0.0, 0.0, 0.0),
    "spine": (0.0, 0.16, 0.0),
    "chest": (0.0, 0.34, 0.0),
    "upperChest": (0.0, 0.44, 0.0),
    "neck": (0.0, 0.52, 0.0),
    "head": (0.0, 0.68, 0.0),
    "leftShoulder": (-0.08, 0.46, 0.0),
    "leftUpperArm": (-0.18, 0.46, 0.0),
    "leftLowerArm": (-0.44, 0.46, 0.0),
    "leftHand": (-0.68, 0.46, 0.0),
    "rightShoulder": (0.08, 0.46, 0.0),
    "rightUpperArm": (0.18, 0.46, 0.0),
    "rightLowerArm": (0.44, 0.46, 0.0),
    "rightHand": (0.68, 0.46, 0.0),
    "leftUpperLeg": (-0.10, -0.04, 0.0),
    "leftLowerLeg": (-0.10, -0.46, 0.0),
    "leftFoot": (-0.10, -0.88, 0.0),
    "rightUpperLeg": (0.10, -0.04, 0.0),
    "rightLowerLeg": (0.10, -0.46, 0.0),
    "rightFoot": (0.10, -0.88, 0.0),
}


def normalize_vmc_bone(name: str) -> str | None:
    if name in VMC_BONE_MAP:
        return VMC_BONE_MAP[name]
    low = name[:1].lower() + name[1:] if name else ""
    if low in CANONICAL_TO_VMC_BONE:
        return low
    return None


class VmcOscBridge:
    """Thread-safe bidirectional VMC/OSC UDP bridge for ARKit iPhone ingest & external avatar relay."""

    def __init__(
        self,
        *,
        listen_host: str = "0.0.0.0",
        listen_port: int = 39539,
        on_frame_cb: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        self.listen_host = listen_host
        self.listen_port = listen_port
        self._on_frame_cb = on_frame_cb
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._sock: socket.socket | None = None
        self._out_sock: socket.socket | None = None
        self._thread: threading.Thread | None = None
        self.bound_port: int = 0
        self.active = False

        # Live inbound accumulator (coalesces bone packets arriving in same frame / 60Hz tick)
        self._root_pos: dict[str, float] = {"x": 0.0, "y": 0.92, "z": -2.2}
        self._root_quat: list[float] = [0.0, 0.0, 0.0, 1.0]
        self._bone_quats: dict[str, list[float]] = {}
        self._bone_positions: dict[str, dict[str, float]] = {}
        self._blendshapes: dict[str, float] = {}
        self._floor_plane: dict[str, Any] | None = None
        self._body_height_m: float | None = None
        self._handedness_mode: str = "lh"  # "lh" for Unity/VMC; "rh" for raw ARKit right-handed senders
        self._last_rx_mono: float = 0.0
        self._last_emit_mono: float = 0.0
        self._rx_packets: int = 0
        self._emitted_frames: int = 0
        self._fps_window_start: float = time.monotonic()
        self._fps_window_frames: int = 0
        self._fps: float = 0.0
        self._latest_pose: dict[str, Any] | None = None

        # Optional outbound VMC relay target (Unity / Unreal / Warudo / Blender)
        self._out_enabled: bool = False
        self._out_host: str = "127.0.0.1"
        self._out_port: int = 39540
        self._tx_frames: int = 0

    def start(self) -> bool:
        if self.active:
            return True
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind((self.listen_host, self.listen_port))
            sock.settimeout(0.25)
            self._sock = sock
            self.bound_port = int(sock.getsockname()[1])
            self._out_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            self._stop_event.clear()
            self.active = True
            self._thread = threading.Thread(target=self._recv_loop, daemon=True)
            self._thread.start()
            return True
        except OSError:
            self.active = False
            self.bound_port = 0
            return False

    def stop(self) -> None:
        self._stop_event.set()
        self.active = False
        for s in (self._sock, self._out_sock):
            if s is not None:
                try:
                    s.close()
                except OSError:
                    pass
        self._sock = None
        self._out_sock = None

    def configure_output(self, *, enabled: bool, host: str | None = None, port: int | None = None) -> dict[str, Any]:
        with self._lock:
            self._out_enabled = bool(enabled)
            if host and host.strip():
                self._out_host = host.strip()
            if isinstance(port, int) and 1024 <= port <= 65535:
                self._out_port = port
        return self.status()

    def status(self) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            live = self._last_rx_mono > 0 and (now - self._last_rx_mono) < 2.0
            return {
                "ok": True,
                "listening": self.active,
                "listenPort": self.bound_port,
                "inboundLive": live,
                "inboundFps": round(self._fps, 1) if live else 0.0,
                "rxPackets": self._rx_packets,
                "emittedFrames": self._emitted_frames,
                "trackedBones": len(self._bone_quats),
                "hasFloorPlane": self._floor_plane is not None,
                "output": {
                    "enabled": self._out_enabled,
                    "host": self._out_host,
                    "port": self._out_port,
                    "txFrames": self._tx_frames,
                },
            }

    def get_latest_pose(self, max_age_sec: float = 1.5) -> dict[str, Any] | None:
        now = time.monotonic()
        with self._lock:
            if self._latest_pose is None or (now - self._last_rx_mono) > max_age_sec:
                return None
            return dict(self._latest_pose)

    def _recv_loop(self) -> None:
        assert self._sock is not None
        while not self._stop_event.is_set():
            try:
                data, _addr = self._sock.recvfrom(65535)
            except socket.timeout:
                continue
            except OSError:
                break
            if not data:
                continue
            self.handle_packet_bytes(data)

    def handle_packet_bytes(self, data: bytes) -> bool:
        """Parses one UDP OSC/VMC packet/bundle and emits a `SpatialFrame` patch when ready."""
        msgs = parse_osc_packet(data)
        if not msgs:
            return False
        now = time.monotonic()
        should_emit = False
        with self._lock:
            self._rx_packets += 1
            self._last_rx_mono = now
            for addr, args in msgs:
                if addr == "/SpatialTracker/Meta" and len(args) >= 1:
                    if str(args[0]).lower() in ("rh", "lh"):
                        self._handedness_mode = str(args[0]).lower()
                    if len(args) >= 2 and isinstance(args[1], (int, float)):
                        self._body_height_m = round(float(args[1]), 3)
                elif addr == "/SpatialTracker/LiDAR/Floor" and len(args) >= 4:
                    self._floor_plane = {
                        "normal": {
                            "x": round(float(args[0]), 4),
                            "y": round(float(args[1]), 4),
                            "z": round(float(args[2]), 4),
                        },
                        "yOffsetM": round(float(args[3]), 4),
                    }
                elif addr == "/VMC/Ext/Root/Pos" and len(args) >= 8:
                    px, py, pz = float(args[1]), float(args[2]), float(args[3])
                    qx, qy, qz, qw = float(args[4]), float(args[5]), float(args[6]), float(args[7])
                    if self._handedness_mode == "lh":
                        self._root_pos = lh_pos_to_rh(px, py, pz)
                        self._root_quat = lh_quat_to_rh(qx, qy, qz, qw)
                    else:
                        self._root_pos = {"x": round(px, 4), "y": round(py, 4), "z": round(pz, 4)}
                        self._root_quat = _normalize_quat(qx, qy, qz, qw)
                    self._bone_quats["hips"] = list(self._root_quat)
                    self._bone_positions["hips"] = dict(self._root_pos)
                    should_emit = True
                elif addr == "/VMC/Ext/Bone/Pos" and len(args) >= 8:
                    canon = normalize_vmc_bone(str(args[0]))
                    if not canon:
                        continue
                    px, py, pz = float(args[1]), float(args[2]), float(args[3])
                    qx, qy, qz, qw = float(args[4]), float(args[5]), float(args[6]), float(args[7])
                    if self._handedness_mode == "lh":
                        pos = lh_pos_to_rh(px, py, pz)
                        quat = lh_quat_to_rh(qx, qy, qz, qw)
                    else:
                        pos = {"x": round(px, 4), "y": round(py, 4), "z": round(pz, 4)}
                        quat = _normalize_quat(qx, qy, qz, qw)
                    self._bone_quats[canon] = quat
                    self._bone_positions[canon] = pos
                    if canon == "hips":
                        self._root_pos = pos
                        self._root_quat = quat
                elif addr == "/VMC/Ext/Blend/Val" and len(args) >= 2:
                    self._blendshapes[str(args[0])] = round(max(0.0, min(1.0, float(args[1]))), 4)
                elif addr in ("/VMC/Ext/Blend/Apply", "/VMC/Ext/OK", "/SpatialTracker/FrameDone"):
                    should_emit = True

            if not should_emit and (now - self._last_emit_mono) >= 0.015 and self._bone_quats:
                should_emit = True

            if not should_emit or not self._bone_quats:
                return False

            self._last_emit_mono = now
            self._emitted_frames += 1
            self._fps_window_frames += 1
            win_dt = now - self._fps_window_start
            if win_dt >= 0.5:
                self._fps = self._fps_window_frames / win_dt
                self._fps_window_frames = 0
                self._fps_window_start = now

            patch = self._build_frame_patch_unlocked()
            self._latest_pose = patch.get("pose")

        if self._on_frame_cb is not None:
            self._on_frame_cb(patch)
        return True

    def _build_frame_patch_unlocked(self) -> dict[str, Any]:
        root = dict(self._root_pos)
        world_lms: list[dict[str, Any]] = []
        lms_2d: list[dict[str, Any]] = []
        z_cam = max(0.8, abs(root.get("z", -2.2)))

        for bone in _PROJECTED_ORDER:
            bp = self._bone_positions.get(bone)
            if bp is not None:
                wx, wy, wz = bp["x"], bp["y"], bp["z"]
            else:
                ox, oy, oz = _DEFAULT_OFFSETS_M.get(bone, (0.0, 0.0, 0.0))
                wx = root["x"] + ox
                wy = root["y"] + oy
                wz = root["z"] + oz
            world_lms.append({"x": round(wx, 4), "y": round(wy, 4), "z": round(wz, 4), "visibility": 0.98})
            nx = max(0.02, min(0.98, 0.5 + (wx / (z_cam * 1.15))))
            ny = max(0.02, min(0.98, 0.85 - (wy / (z_cam * 0.95))))
            lms_2d.append({"x": round(nx, 4), "y": round(ny, 4), "z": round(wz, 4), "visibility": 0.98})

        xs = [p["x"] for p in lms_2d]
        ys = [p["y"] for p in lms_2d]
        bbox = {
            "x": round(max(0.0, min(xs) - 0.05), 4),
            "y": round(max(0.0, min(ys) - 0.05), 4),
            "w": round(max(0.1, min(1.0, max(xs) - min(xs) + 0.1)), 4),
            "h": round(max(0.15, min(1.0, max(ys) - min(ys) + 0.1)), 4),
            "score": 0.98,
        }
        pose_obj: dict[str, Any] = {
            "id": "arkit-vmc-0",
            "rigFormat": "arkit-91",
            "hasFeet": True,
            "landmarks": lms_2d,
            "worldLandmarks": world_lms,
            "rootMeters": root,
            "boneQuats": {k: list(v) for k, v in self._bone_quats.items()},
            "jointRotations": [{"bone": k, "quat": list(v), "confidence": 0.98} for k, v in self._bone_quats.items()],
            "bodyHeightM": self._body_height_m or 1.72,
            "heightEstimation": "measured" if self._body_height_m else "reference",
            "floorPlane": dict(self._floor_plane) if self._floor_plane else None,
            "bbox": bbox,
            "score": 0.98,
            "engineId": "backend:arkit-vmc-body",
        }
        patch: dict[str, Any] = {
            "source": {
                "kind": "backend-stream",
                "width": 1280,
                "height": 720,
                "fps": round(self._fps or 60.0, 1),
                "mirrored": False,
            },
            "pose": pose_obj,
            "poses": [pose_obj],
            "activeEngines": {"pose": "backend:arkit-vmc-body"},
            "timingsMs": {"backend:arkit-vmc-body": 1.2},
            "routingStatus": {
                "pose": {
                    "requestedModelId": "backend:arkit-vmc-body",
                    "actualModelId": "backend:arkit-vmc-body",
                    "runtimeTag": "ARKit/VMC",
                    "state": "live",
                    "epoch": 0,
                    "latencyMs": 1.2,
                    "framesFromModel": self._emitted_frames,
                    "signature": f"60Hz VMC/ARKit · {len(self._bone_quats)} bones",
                    "detectionsCount": len(self._bone_quats),
                }
            },
        }
        if self._blendshapes:
            patch["face"] = {
                "id": "arkit-vmc-face-0",
                "center": {"x": lms_2d[0]["x"], "y": lms_2d[0]["y"]},
                "scaleNorm": 0.16,
                "yawDeg": 0.0,
                "pitchDeg": 0.0,
                "rollDeg": 0.0,
                "blendshapes": dict(self._blendshapes),
                "expressionSource": "arkit-52",
                "engineId": "backend:arkit-vmc-body",
            }
            patch["activeEngines"]["face"] = "backend:arkit-vmc-body"
        return patch

    def send_avatar_vmc(
        self,
        *,
        root_pos: dict[str, float] | None = None,
        root_quat: list[float] | None = None,
        bones: dict[str, list[float]] | None = None,
        blendshapes: dict[str, float] | None = None,
    ) -> bool:
        """Encodes a Right-Handed avatar frame into standard Left-Handed VMC/OSC UDP bundle."""
        with self._lock:
            if not self._out_enabled or self._out_sock is None:
                return False
            target = (self._out_host, self._out_port)
            sock = self._out_sock

        msgs: list[bytes] = []
        if root_pos and root_quat and len(root_quat) == 4:
            qx, qy, qz, qw = rh_quat_to_lh(root_quat)
            msgs.append(
                encode_osc_message(
                    "/VMC/Ext/Root/Pos",
                    "root",
                    float(root_pos.get("x", 0.0)),
                    float(root_pos.get("y", 0.0)),
                    float(-root_pos.get("z", 0.0)),
                    qx,
                    qy,
                    qz,
                    qw,
                )
            )
        if bones:
            for canon, q in bones.items():
                vmc_name = CANONICAL_TO_VMC_BONE.get(canon)
                if not vmc_name or not isinstance(q, list) or len(q) != 4:
                    continue
                qx, qy, qz, qw = rh_quat_to_lh(q)
                msgs.append(
                    encode_osc_message("/VMC/Ext/Bone/Pos", vmc_name, 0.0, 0.0, 0.0, qx, qy, qz, qw)
                )
        if blendshapes:
            for name, val in blendshapes.items():
                msgs.append(encode_osc_message("/VMC/Ext/Blend/Val", str(name), float(val)))
            msgs.append(encode_osc_message("/VMC/Ext/Blend/Apply"))

        if not msgs:
            return False
        bundle = encode_osc_bundle(msgs)
        try:
            sock.sendto(bundle, target)
            with self._lock:
                self._tx_frames += 1
            return True
        except OSError:
            return False


def _normalize_quat(qx: float, qy: float, qz: float, qw: float) -> list[float]:
    n = math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
    if n < 1e-8:
        return [0.0, 0.0, 0.0, 1.0]
    inv = 1.0 / n
    return [round(qx * inv, 5), round(qy * inv, 5), round(qz * inv, 5), round(qw * inv, 5)]
