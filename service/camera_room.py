"""Lightweight in-memory WebRTC camera-room signaling store for Spatial Tracker Hub.

Gives every consumer app (Vite, Next.js, Electron, static HTML, Python) out-of-the-box
Phone QR WebRTC signaling via `GET/POST /api/camera-room` without per-app API routes.
Wire-compatible with `TrackerPhoneQrReceiver` and `SpatialTrackerPhoneSender`.
"""

from __future__ import annotations

import secrets
import threading
import time
from typing import Any

ROOM_TTL_SECONDS = 15 * 60
MAX_CANDIDATES_PER_ROLE = 64
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _normalize_code(raw: str | None) -> str:
    if not raw or not isinstance(raw, str):
        return ""
    cleaned = "".join(ch for ch in raw.upper() if ch.isalnum())
    return cleaned[:16]


def _generate_code(length: int = 6) -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(length))


def _sanitize_candidates(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    for item in raw[:32]:
        if not isinstance(item, dict):
            continue
        cand = item.get("candidate")
        if not isinstance(cand, str) or not cand or len(cand) > 2048:
            continue
        entry: dict[str, Any] = {"candidate": cand}
        sdp_mid = item.get("sdpMid")
        if isinstance(sdp_mid, str) and len(sdp_mid) <= 128:
            entry["sdpMid"] = sdp_mid
        elif sdp_mid is None:
            entry["sdpMid"] = None
        mline = item.get("sdpMLineIndex")
        if isinstance(mline, int) and 0 <= mline <= 32:
            entry["sdpMLineIndex"] = mline
        elif mline is None:
            entry["sdpMLineIndex"] = None
        out.append(entry)
    return out


class CameraRoomStore:
    """Thread-safe ephemeral signaling room store with TTL pruning."""

    def __init__(self, ttl_seconds: float = ROOM_TTL_SECONDS) -> None:
        self._ttl = float(ttl_seconds)
        self._lock = threading.Lock()
        self._rooms: dict[str, dict[str, Any]] = {}

    def _prune_unlocked(self, now: float) -> None:
        expired = [code for code, room in self._rooms.items() if now - float(room.get("_updatedMono", 0.0)) > self._ttl]
        for code in expired:
            self._rooms.pop(code, None)

    @staticmethod
    def _public_room(room: dict[str, Any]) -> dict[str, Any]:
        return {
            "roomCode": room["roomCode"],
            "role": "tracker",
            "createdAtMs": room["createdAtMs"],
            "updatedAtMs": room["updatedAtMs"],
            "senderId": room["senderId"],
            "senderLabel": room["senderLabel"],
            "offerSdp": room["offerSdp"],
            "answerSdp": room["answerSdp"],
            "senderCandidates": list(room["senderCandidates"]),
            "viewerCandidates": list(room["viewerCandidates"]),
        }

    def get_room(self, room_code: str) -> dict[str, Any] | None:
        code = _normalize_code(room_code)
        if len(code) < 4:
            return None
        now = time.monotonic()
        with self._lock:
            self._prune_unlocked(now)
            room = self._rooms.get(code)
            return self._public_room(room) if room else None

    def create_room(self, requested_code: str | None = None) -> dict[str, Any]:
        now = time.monotonic()
        now_ms = int(time.time() * 1000)
        with self._lock:
            self._prune_unlocked(now)
            code = _normalize_code(requested_code)
            if len(code) < 4:
                code = _generate_code(6)
                while code in self._rooms:
                    code = _generate_code(6)
            existing = self._rooms.get(code)
            if existing is not None:
                existing["updatedAtMs"] = now_ms
                existing["_updatedMono"] = now
                return self._public_room(existing)
            room = {
                "roomCode": code,
                "createdAtMs": now_ms,
                "updatedAtMs": now_ms,
                "_updatedMono": now,
                "senderId": None,
                "senderLabel": None,
                "offerSdp": None,
                "answerSdp": None,
                "senderCandidates": [],
                "viewerCandidates": [],
            }
            self._rooms[code] = room
            return self._public_room(room)

    def handle_post(self, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        if not isinstance(body, dict):
            return 400, {"ok": False, "error": "Invalid signaling payload"}
        action = str(body.get("action") or "").strip().lower()

        if action == "create":
            room = self.create_room(body.get("roomCode") if isinstance(body.get("roomCode"), str) else None)
            return 200, {"ok": True, "room": room}

        code = _normalize_code(body.get("roomCode") if isinstance(body.get("roomCode"), str) else None)
        if len(code) < 4:
            return 400, {"ok": False, "error": "Missing or invalid roomCode"}

        now = time.monotonic()
        now_ms = int(time.time() * 1000)

        with self._lock:
            self._prune_unlocked(now)
            if action == "offer":
                sender_id = str(body.get("senderId") or "").strip()[:64]
                offer_sdp = body.get("offerSdp")
                if len(sender_id) < 2 or not isinstance(offer_sdp, str) or not (20 <= len(offer_sdp) <= 40_000):
                    return 400, {"ok": False, "error": "Invalid offer payload"}
                room = self._rooms.get(code)
                if room is None:
                    room = {
                        "roomCode": code,
                        "createdAtMs": now_ms,
                        "updatedAtMs": now_ms,
                        "_updatedMono": now,
                        "senderId": None,
                        "senderLabel": None,
                        "offerSdp": None,
                        "answerSdp": None,
                        "senderCandidates": [],
                        "viewerCandidates": [],
                    }
                    self._rooms[code] = room
                room["senderId"] = sender_id
                room["senderLabel"] = str(body.get("senderLabel") or "Phone Camera").strip()[:80]
                room["offerSdp"] = offer_sdp
                room["answerSdp"] = None
                room["senderCandidates"] = []
                room["viewerCandidates"] = []
                room["updatedAtMs"] = now_ms
                room["_updatedMono"] = now
                return 200, {"ok": True, "room": self._public_room(room)}

            room = self._rooms.get(code)
            if action == "reset":
                if room is None:
                    room = {
                        "roomCode": code,
                        "createdAtMs": now_ms,
                        "updatedAtMs": now_ms,
                        "_updatedMono": now,
                        "senderId": None,
                        "senderLabel": None,
                        "offerSdp": None,
                        "answerSdp": None,
                        "senderCandidates": [],
                        "viewerCandidates": [],
                    }
                    self._rooms[code] = room
                else:
                    room["senderId"] = None
                    room["senderLabel"] = None
                    room["offerSdp"] = None
                    room["answerSdp"] = None
                    room["senderCandidates"] = []
                    room["viewerCandidates"] = []
                    room["updatedAtMs"] = now_ms
                    room["_updatedMono"] = now
                return 200, {"ok": True, "room": self._public_room(room)}

            if room is None:
                return 404, {"ok": False, "error": "Tracker room not found"}

            if action == "answer":
                answer_sdp = body.get("answerSdp")
                if not isinstance(answer_sdp, str) or not (20 <= len(answer_sdp) <= 40_000):
                    return 400, {"ok": False, "error": "Invalid answerSdp"}
                room["answerSdp"] = answer_sdp
                room["updatedAtMs"] = now_ms
                room["_updatedMono"] = now
                return 200, {"ok": True, "room": self._public_room(room)}

            if action == "candidate":
                role = str(body.get("role") or "").strip().lower()
                if role not in ("sender", "viewer"):
                    return 400, {"ok": False, "error": "Invalid candidate role"}
                cands = _sanitize_candidates(body.get("candidates"))
                if not cands:
                    return 400, {"ok": False, "error": "Missing candidates"}
                key = "senderCandidates" if role == "sender" else "viewerCandidates"
                merged = (room[key] + cands)[-MAX_CANDIDATES_PER_ROLE:]
                room[key] = merged
                room["updatedAtMs"] = now_ms
                room["_updatedMono"] = now
                return 200, {"ok": True, "room": self._public_room(room)}

        return 400, {"ok": False, "error": f"Unsupported signaling action '{action}'"}
