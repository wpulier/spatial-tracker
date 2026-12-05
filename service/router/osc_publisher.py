"""Zero-dependency Split-Namespace OSC 1.0 UDP Publisher for Spatial Tracker Hub.

Prevents Hub-vs-Client split-brain by cleanly separating OSC address namespaces:
- `/st/raw/<channel>`: Hub-side raw perception channels published directly from `PerceptionRouter`
  (hand/pose/face/blendshapes/depth/optics/audio/biometrics/motion/timing).
- `/st/bus/<channel>`: Client-pushed filtered `SignalBus` & `controls.*` channels relayed from
  `POST /api/osc/publish` or WebSocket `{"type": "osc.publish", "channels": {...}}`.

Reuses `encode_osc_message` / `encode_osc_bundle` from `router.vmc_bridge` (zero pip deps).
Canonical channel names mirror `manifest/canonical-signals.json` 1:1.
"""
from __future__ import annotations

import math
import socket
import threading
import time
from typing import Any

from router.vmc_bridge import encode_osc_bundle, encode_osc_message

OSC_RAW_NAMESPACE = "/st/raw"
OSC_BUS_NAMESPACE = "/st/bus"

CANONICAL_RAW_SIGNAL_KEYS: tuple[str, ...] = (
    "hand.left.x",
    "hand.left.y",
    "hand.left.z",
    "hand.left.pinch",
    "hand.left.palmFacing",
    "hand.right.x",
    "hand.right.y",
    "hand.right.z",
    "hand.right.pinch",
    "hand.right.palmFacing",
    "pose.nose.x",
    "pose.nose.y",
    "pose.nose.z",
    "pose.leftShoulder.x",
    "pose.leftShoulder.y",
    "pose.rightShoulder.x",
    "pose.rightShoulder.y",
    "pose.hipCenter.x",
    "pose.hipCenter.y",
    "face.yawDeg",
    "face.pitchDeg",
    "face.rollDeg",
    "depth.subjectNorm",
    "depth.subjectM",
    "optics.kelvin",
    "optics.sharpness",
    "audio.rmsDb",
    "audio.vad",
    "biometrics.breathBpm",
    "biometrics.hrBpm",
    "motion.magnitude",
    "motion.meanVx",
    "motion.meanVy",
    "motion.divergence",
    "motion.curl",
    "timing.sourceFrameId",
)


def _finite_float(val: Any) -> float | None:
    if isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        f = float(val)
        return f if math.isfinite(f) else None
    return None


def extract_raw_signals_from_frame(frame: dict[str, Any] | None) -> dict[str, float]:
    """Extracts canonical Hub-side raw perception scalars from a SpatialFrame dict.

    1:1 cross-language parity with `extractRawCanonicalSignals()` in `src/processors/signal-bus.ts`
    and `manifest/canonical-signals.json`.
    """
    out: dict[str, float] = {}
    if not isinstance(frame, dict):
        return out

    # Hands (Left / Right)
    hands = frame.get("hands")
    if isinstance(hands, list):
        for h in hands:
            if not isinstance(h, dict):
                continue
            handed = h.get("handedness")
            side = "left" if handed == "Left" else "right" if handed == "Right" else None
            if not side:
                continue
            lms = h.get("landmarks") if isinstance(h.get("landmarks"), list) else []
            lm8 = lms[8] if len(lms) > 8 and isinstance(lms[8], dict) else None
            tip = h.get("indexTip") or lm8 or h.get("palmCenter")
            if isinstance(tip, dict):
                for axis in ("x", "y"):
                    v = _finite_float(tip.get(axis))
                    if v is not None:
                        out[f"hand.{side}.{axis}"] = v
            z_val = _finite_float(lm8.get("z")) if lm8 else _finite_float(h.get("scaleNorm"))
            if z_val is not None:
                out[f"hand.{side}.z"] = z_val
            pr = _finite_float(h.get("pinchRatio"))
            if pr is not None:
                out[f"hand.{side}.pinch"] = max(0.0, min(1.0, 1.0 - pr))
            else:
                pd = _finite_float(h.get("pinchDistance"))
                if pd is not None:
                    out[f"hand.{side}.pinch"] = max(0.0, min(1.0, 1.0 - pd / 0.12))
            pf = _finite_float(h.get("palmFacing"))
            if pf is not None:
                out[f"hand.{side}.palmFacing"] = pf

    # Pose (MediaPipe 33 or Apple Vision 17/19)
    pose = frame.get("pose")
    if not isinstance(pose, dict):
        poses = frame.get("poses")
        pose = poses[0] if isinstance(poses, list) and poses and isinstance(poses[0], dict) else None
    if isinstance(pose, dict):
        lms = pose.get("landmarks")
        if isinstance(lms, list) and len(lms) > 0:
            nose = lms[0] if isinstance(lms[0], dict) else None
            if nose:
                nx, ny, nz = _finite_float(nose.get("x")), _finite_float(nose.get("y")), _finite_float(nose.get("z"))
                if nx is not None and ny is not None:
                    out["pose.nose.x"] = nx
                    out["pose.nose.y"] = ny
                    if nz is not None:
                        out["pose.nose.z"] = nz
            is_blaze = len(lms) >= 25
            l_sh_idx, r_sh_idx = (11, 12) if is_blaze else (5, 2)
            l_hip_idx, r_hip_idx = (23, 24) if is_blaze else (11, 8)
            if l_sh_idx < len(lms) and isinstance(lms[l_sh_idx], dict):
                x, y = _finite_float(lms[l_sh_idx].get("x")), _finite_float(lms[l_sh_idx].get("y"))
                if x is not None and y is not None:
                    out["pose.leftShoulder.x"] = x
                    out["pose.leftShoulder.y"] = y
            if r_sh_idx < len(lms) and isinstance(lms[r_sh_idx], dict):
                x, y = _finite_float(lms[r_sh_idx].get("x")), _finite_float(lms[r_sh_idx].get("y"))
                if x is not None and y is not None:
                    out["pose.rightShoulder.x"] = x
                    out["pose.rightShoulder.y"] = y
            if (
                l_hip_idx < len(lms)
                and r_hip_idx < len(lms)
                and isinstance(lms[l_hip_idx], dict)
                and isinstance(lms[r_hip_idx], dict)
            ):
                lx, ly = _finite_float(lms[l_hip_idx].get("x")), _finite_float(lms[l_hip_idx].get("y"))
                rx, ry = _finite_float(lms[r_hip_idx].get("x")), _finite_float(lms[r_hip_idx].get("y"))
                if lx is not None and ly is not None and rx is not None and ry is not None:
                    out["pose.hipCenter.x"] = (lx + rx) * 0.5
                    out["pose.hipCenter.y"] = (ly + ry) * 0.5

    # Face (head Euler angles + ARKit blendshapes)
    face = frame.get("face")
    if not isinstance(face, dict):
        faces = frame.get("faces")
        face = faces[0] if isinstance(faces, list) and faces and isinstance(faces[0], dict) else None
    if isinstance(face, dict):
        for k in ("yawDeg", "pitchDeg", "rollDeg"):
            v = _finite_float(face.get(k))
            if v is not None:
                out[f"face.{k}"] = v
        bs = face.get("blendshapes")
        if isinstance(bs, dict):
            for bk, bv in bs.items():
                v = _finite_float(bv)
                if v is not None and isinstance(bk, str) and bk:
                    out[f"face.bs.{bk}"] = v

    # Depth
    depth = frame.get("depth")
    if isinstance(depth, dict):
        v = _finite_float(depth.get("subjectDepthNorm"))
        if v is not None:
            out["depth.subjectNorm"] = v
        vm = _finite_float(depth.get("subjectDepthM"))
        if vm is not None:
            out["depth.subjectM"] = vm

    # Optics
    optics = frame.get("optics")
    if isinstance(optics, dict):
        kv = _finite_float(optics.get("kelvin"))
        if kv is not None:
            out["optics.kelvin"] = kv
        sv = _finite_float(optics.get("sharpness"))
        if sv is not None:
            out["optics.sharpness"] = sv

    # Audio
    audio = frame.get("audio")
    if isinstance(audio, dict):
        rms = _finite_float(audio.get("rmsDb"))
        if rms is not None:
            out["audio.rmsDb"] = rms
        vp = _finite_float(audio.get("vadProb"))
        if vp is not None:
            out["audio.vad"] = vp
        elif isinstance(audio.get("vadActive"), bool):
            out["audio.vad"] = 1.0 if audio["vadActive"] else 0.0

    # Biometrics
    bio = frame.get("biometrics")
    if isinstance(bio, dict):
        br = _finite_float(bio.get("breathingRpm"))
        if br is not None:
            out["biometrics.breathBpm"] = br
        hr = _finite_float(bio.get("bpm"))
        if hr is not None:
            out["biometrics.hrBpm"] = hr

    # Motion Flow
    mf = frame.get("motionFlow")
    if isinstance(mf, dict):
        for k in ("magnitude", "meanVx", "meanVy", "divergence", "curl"):
            v = _finite_float(mf.get(k))
            if v is not None:
                out[f"motion.{k}"] = v

    # Timing provenance
    timing = frame.get("timing")
    if isinstance(timing, dict):
        fid = _finite_float(timing.get("sourceFrameId"))
        if fid is not None:
            out["timing.sourceFrameId"] = fid

    # Custom trained / external category outputs (`custom.<slug>.*`)
    custom_outputs = frame.get("customOutputs")
    if isinstance(custom_outputs, dict):
        for cid, co in custom_outputs.items():
            if not isinstance(cid, str) or not cid or not isinstance(co, dict):
                continue
            slug = cid.split(":", 1)[1] if ":" in cid else cid
            slug = slug.strip()
            if not slug:
                continue
            sc = _finite_float(co.get("scalar"))
            if sc is not None:
                out[f"custom.{slug}.confidence"] = sc
            raw = co.get("raw") if isinstance(co.get("raw"), dict) else None
            if raw is not None:
                probs = raw.get("probs") if isinstance(raw.get("probs"), dict) else raw.get("probabilities")
                if isinstance(probs, dict):
                    for cls_name, pv in probs.items():
                        fv = _finite_float(pv)
                        if fv is not None and isinstance(cls_name, str) and cls_name.strip():
                            out[f"custom.{slug}.{cls_name.strip()}"] = fv
                conf = _finite_float(raw.get("confidence"))
                if conf is not None:
                    out[f"custom.{slug}.confidence"] = conf
                active_ev = raw.get("activeEvent")
                out[f"custom.{slug}.active"] = 1.0 if active_ev else 0.0
                ev_seq = _finite_float(raw.get("eventSeq"))
                if ev_seq is not None:
                    out[f"custom.{slug}.eventSeq"] = ev_seq

    return out


class OscPublisher:
    """Thread-safe UDP OSC 1.0 bundle publisher with split `/st/raw/*` and `/st/bus/*` namespaces."""

    def __init__(
        self,
        *,
        enabled: bool = False,
        host: str = "127.0.0.1",
        port: int = 9000,
        max_hz: float = 60.0,
        prefixes: list[str] | None = None,
    ) -> None:
        self._lock = threading.Lock()
        self._enabled = bool(enabled)
        self._host = str(host or "127.0.0.1").strip() or "127.0.0.1"
        self._port = int(max(1, min(65535, port)))
        self._max_hz = float(max(1.0, min(240.0, max_hz)))
        self._prefixes: list[str] = [str(p).strip() for p in (prefixes or []) if str(p).strip()]
        self._sock: socket.socket | None = None
        self._last_raw_sent_mono = 0.0
        self._raw_packets_sent = 0
        self._bus_packets_sent = 0
        self._messages_sent = 0
        self._last_error: str | None = None
        self._updated_at_ms = int(time.time() * 1000)

    def _ensure_socket(self) -> socket.socket:
        if self._sock is None:
            self._sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            self._sock.setblocking(False)
        return self._sock

    def configure(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            if isinstance(patch.get("enabled"), bool):
                self._enabled = patch["enabled"]
            if isinstance(patch.get("host"), str) and patch["host"].strip():
                self._host = patch["host"].strip()
            if isinstance(patch.get("port"), (int, float)) and not isinstance(patch.get("port"), bool):
                p = int(patch["port"])
                if 1 <= p <= 65535:
                    self._port = p
            if isinstance(patch.get("maxHz"), (int, float)) and not isinstance(patch.get("maxHz"), bool):
                self._max_hz = float(max(1.0, min(240.0, float(patch["maxHz"]))))
            if isinstance(patch.get("prefixes"), list):
                self._prefixes = [str(x).strip() for x in patch["prefixes"] if str(x).strip()]
            self._last_error = None
            self._updated_at_ms = int(time.time() * 1000)
        return self.status()

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "ok": True,
                "enabled": self._enabled,
                "host": self._host,
                "port": self._port,
                "maxHz": self._max_hz,
                "prefixes": list(self._prefixes),
                "rawNamespace": OSC_RAW_NAMESPACE,
                "busNamespace": OSC_BUS_NAMESPACE,
                "rawPacketsSent": self._raw_packets_sent,
                "busPacketsSent": self._bus_packets_sent,
                "messagesSent": self._messages_sent,
                "lastError": self._last_error,
                "updatedAtMs": self._updated_at_ms,
            }

    @staticmethod
    def _matches_prefixes(channel: str, prefixes: list[str]) -> bool:
        if not prefixes:
            return True
        return any(channel.startswith(p) for p in prefixes)

    def _send_bundle(self, namespace: str, channels: dict[str, float], *, is_bus: bool) -> int:
        with self._lock:
            if not self._enabled or not channels:
                return 0
            host = self._host
            port = self._port
            prefixes = list(self._prefixes)

        msgs: list[bytes] = []
        for ch, val in channels.items():
            fval = _finite_float(val)
            if fval is None or not isinstance(ch, str) or not ch:
                continue
            if not self._matches_prefixes(ch, prefixes):
                continue
            safe_ch = ch.lstrip("/")
            msgs.append(encode_osc_message(f"{namespace}/{safe_ch}", fval))

        if not msgs:
            return 0

        # Chunk into <= 32KB UDP bundles to stay safely under 64KB IPv4 datagram ceiling
        sent_count = 0
        chunk: list[bytes] = []
        chunk_bytes = 16
        packets_sent = 0
        try:
            with self._lock:
                sock = self._ensure_socket()
                for m in msgs:
                    if chunk and chunk_bytes + len(m) + 4 > 32768:
                        sock.sendto(encode_osc_bundle(chunk), (host, port))
                        packets_sent += 1
                        chunk = []
                        chunk_bytes = 16
                    chunk.append(m)
                    chunk_bytes += len(m) + 4
                    sent_count += 1
                if chunk:
                    sock.sendto(encode_osc_bundle(chunk), (host, port))
                    packets_sent += 1
                if is_bus:
                    self._bus_packets_sent += packets_sent
                else:
                    self._raw_packets_sent += packets_sent
                self._messages_sent += sent_count
                self._last_error = None
        except OSError as exc:
            with self._lock:
                self._last_error = str(exc)
            return 0
        return sent_count

    def publish_raw_frame(self, frame: dict[str, Any], *, now_mono: float | None = None) -> int:
        """Extracts canonical raw channels from `frame` and emits a rate-limited `/st/raw/*` bundle."""
        with self._lock:
            if not self._enabled:
                return 0
            now = time.monotonic() if now_mono is None else float(now_mono)
            min_interval = 1.0 / max(1.0, self._max_hz)
            if self._last_raw_sent_mono > 0.0 and (now - self._last_raw_sent_mono) < min_interval:
                return 0
            self._last_raw_sent_mono = now
        signals = extract_raw_signals_from_frame(frame)
        return self._send_bundle(OSC_RAW_NAMESPACE, signals, is_bus=False)

    def publish_bus_channels(self, channels: dict[str, Any]) -> int:
        """Relays client-pushed filtered `SignalBus` & `controls.*` scalars under `/st/bus/*`."""
        if not isinstance(channels, dict) or not channels:
            return 0
        clean: dict[str, float] = {}
        for k, v in channels.items():
            if isinstance(k, str) and k:
                fv = _finite_float(v)
                if fv is not None:
                    clean[k] = fv
        if not clean:
            return 0
        return self._send_bundle(OSC_BUS_NAMESPACE, clean, is_bus=True)

    def close(self) -> None:
        with self._lock:
            if self._sock is not None:
                try:
                    self._sock.close()
                except OSError:
                    pass
                self._sock = None
