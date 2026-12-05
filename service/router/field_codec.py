"""Binary GPU Field Wire Codec (`STFD/1`) for Spatial Tracker Hub.

Wire layout (big-endian):
    [4 bytes: magic b"STFD"]
    [4 bytes: header_len uint32]
    [4 bytes: payload_len uint32]
    [header_len bytes: UTF-8 JSON header]
    [payload_len bytes: 8-byte-aligned concatenated raw binary field planes]

Shared cleanly across:
- `:8771/?channel=fields` and `?channel=frames+fields` WebSocket binary broadcasts
- `POST /api/infer-bin` (`Accept: application/x-stfd`) combined JSON patch + binary planes
- `ml_worker.py` <-> `ml_supervisor.py` binary IPC return payloads (zero base64 inside IPC!)
"""
from __future__ import annotations

import json
import struct
from typing import Any

STFD_MAGIC = b"STFD"
STFD_MIME = "application/x-stfd"
_PREFIX_STRUCT = struct.Struct(">4sII")
MAX_STFD_HEADER_BYTES = 16 * 1024 * 1024
MAX_STFD_PAYLOAD_BYTES = 64 * 1024 * 1024

VALID_FIELD_KINDS = frozenset(
    {"depth", "normals", "segAlpha", "segFgr", "flow", "edges", "instanceIds"}
)
VALID_FIELD_FORMATS = frozenset({"r8", "r16u", "r16f", "rg16f", "rgb8", "rgba8"})


class StfdCodecError(ValueError):
    """Raised when an STFD binary field packet is malformed."""


def _align8(n: int) -> int:
    return (n + 7) & ~7


def pack_planes_aligned(
    planes: list[tuple[dict[str, Any], bytes]],
) -> tuple[list[dict[str, Any]], bytes]:
    """Concatenates raw binary field planes with 8-byte alignment and updates offsets."""
    descriptors: list[dict[str, Any]] = []
    chunks: list[bytes] = []
    cursor = 0
    for meta, raw in planes:
        data = bytes(raw or b"")
        pad = _align8(cursor) - cursor
        if pad > 0:
            chunks.append(b"\x00" * pad)
            cursor += pad
        desc = dict(meta)
        desc["offset"] = cursor
        desc["byteLength"] = len(data)
        descriptors.append(desc)
        if data:
            chunks.append(data)
            cursor += len(data)
    return descriptors, b"".join(chunks)


def unpack_planes_aligned(
    descriptors: list[dict[str, Any]],
    payload: bytes,
) -> list[tuple[dict[str, Any], bytes]]:
    """Extracts `(descriptor, raw_bytes)` pairs from a packed 8-byte-aligned payload."""
    out: list[tuple[dict[str, Any], bytes]] = []
    total = len(payload)
    for raw_desc in descriptors:
        if not isinstance(raw_desc, dict):
            continue
        off = int(raw_desc.get("offset", 0))
        blen = int(raw_desc.get("byteLength", 0))
        if off < 0 or blen < 0 or off + blen > total:
            raise StfdCodecError(f"Field slice out of bounds: offset={off}, byteLength={blen}, total={total}")
        out.append((dict(raw_desc), payload[off : off + blen]))
    return out


def pack_stfd_packet(
    planes: list[tuple[dict[str, Any], bytes]],
    *,
    frame_seq: int = 0,
    source_frame_id: int = 0,
    capture_ts_ms: float = 0.0,
    patch: dict[str, Any] | None = None,
) -> bytes:
    """Packs binary field planes (and optional JSON inference `patch`) into an `STFD/1` binary frame."""
    descriptors, payload = pack_planes_aligned(planes)
    header_obj: dict[str, Any] = {
        "v": 1,
        "frameSeq": int(frame_seq),
        "sourceFrameId": int(source_frame_id),
        "captureTsMs": float(capture_ts_ms),
        "fields": descriptors,
    }
    if patch is not None:
        header_obj["patch"] = patch
    header_bytes = json.dumps(header_obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    if len(header_bytes) > MAX_STFD_HEADER_BYTES:
        raise StfdCodecError(f"STFD header too large ({len(header_bytes)} bytes)")
    if len(payload) > MAX_STFD_PAYLOAD_BYTES:
        raise StfdCodecError(f"STFD payload too large ({len(payload)} bytes)")
    prefix = _PREFIX_STRUCT.pack(STFD_MAGIC, len(header_bytes), len(payload))
    return prefix + header_bytes + payload


def unpack_stfd_packet(raw: bytes) -> tuple[dict[str, Any], list[tuple[dict[str, Any], bytes]]]:
    """Decodes an `STFD/1` binary frame into `(header_dict, [(descriptor, bytes), ...])`."""
    if len(raw) < _PREFIX_STRUCT.size:
        raise StfdCodecError(f"STFD packet truncated ({len(raw)} bytes)")
    magic, header_len, payload_len = _PREFIX_STRUCT.unpack_from(raw, 0)
    if magic != STFD_MAGIC:
        raise StfdCodecError(f"Invalid STFD magic: {magic!r}")
    if header_len == 0 or header_len > MAX_STFD_HEADER_BYTES:
        raise StfdCodecError(f"Invalid STFD header length: {header_len}")
    if payload_len > MAX_STFD_PAYLOAD_BYTES:
        raise StfdCodecError(f"Invalid STFD payload length: {payload_len}")
    expected_len = _PREFIX_STRUCT.size + header_len + payload_len
    if len(raw) != expected_len:
        raise StfdCodecError(f"STFD packet length mismatch: expected {expected_len}, got {len(raw)}")
    h_start = _PREFIX_STRUCT.size
    h_end = h_start + header_len
    try:
        header = json.loads(raw[h_start:h_end].decode("utf-8"))
    except Exception as exc:
        raise StfdCodecError(f"Malformed STFD JSON header: {exc}") from exc
    if not isinstance(header, dict):
        raise StfdCodecError("STFD header must be a JSON object")
    payload = raw[h_end : h_end + payload_len]
    fields = header.get("fields")
    if not isinstance(fields, list):
        fields = []
    planes = unpack_planes_aligned(fields, payload)
    return header, planes


_DENSE_BASE64_KEYS: dict[str, tuple[str, ...]] = {
    "depth": ("gridBase64",),
    "normals": ("rgbBase64",),
    "segmentation": ("gridBase64", "foregroundRgbBase64"),
    "edges": ("gridBase64",),
    "instanceMasks": ("idMapBase64", "alphaBase64"),
    "bodyParts": ("classMapBase64",),
}


def strip_dense_base64(frame: dict[str, Any]) -> dict[str, Any]:
    """Returns a shallow copy of `frame` with dense `*Base64` pixel strings omitted.

    Used for mixed-client WS broadcasts (`omitLegacyBase64: true`) so GPU subscribers
    reading raw planes on `?channel=fields` never pay JSON/base64 bandwidth or decode overhead.
    """
    out = dict(frame)
    for field_name, b64_keys in _DENSE_BASE64_KEYS.items():
        val = out.get(field_name)
        if not isinstance(val, dict):
            continue
        if any(k in val for k in b64_keys):
            trimmed = dict(val)
            for k in b64_keys:
                trimmed.pop(k, None)
            out[field_name] = trimmed
    return out
