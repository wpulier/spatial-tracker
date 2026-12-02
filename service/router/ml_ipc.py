"""Binary length-prefixed IPC framing for Spatial Tracker ML worker subprocesses.

Wire format (big-endian):
    [4 bytes: header_len uint32][4 bytes: payload_len uint32][header JSON UTF-8][raw payload bytes]

Advantages over JSON-lines + base64:
- Zero base64 encoding/decoding overhead (~33% smaller JPEG payloads).
- Immune to embedded newlines or non-UTF8 bytes.
- Combined with `isolate_ipc_stdout()`, C/C++/Python stdout chatter from
  onnxruntime / rtmlib / PyTorch / MLX can NEVER corrupt the IPC stream.
"""
from __future__ import annotations

import json
import os
import struct
from typing import Any, BinaryIO

_HEADER_STRUCT = struct.Struct(">II")
MAX_HEADER_BYTES = 16 * 1024 * 1024
MAX_PAYLOAD_BYTES = 32 * 1024 * 1024


class IpcFrameError(RuntimeError):
    """Raised when an IPC frame is malformed or exceeds size bounds."""


def isolate_ipc_stdout() -> BinaryIO:
    """Duplicates fd 1 for pure binary IPC and redirects fd 1 -> fd 2 (stderr).

    Must be called BEFORE importing any ML library so stray `print()` / C `printf()`
    logs from rtmlib, ultralytics, LiteRT, or PyTorch go safely to stderr instead of
    corrupting the binary IPC pipe.
    """
    ipc_fd = os.dup(1)
    os.dup2(2, 1)
    return os.fdopen(ipc_fd, "wb", buffering=0)


def _read_exact(stream: BinaryIO, n: int) -> bytes | None:
    if n == 0:
        return b""
    buf = bytearray()
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            if len(buf) == 0:
                return None
            raise EOFError(f"Truncated IPC frame: expected {n} bytes, got {len(buf)}")
        buf.extend(chunk)
    return bytes(buf)


def write_frame(stream: BinaryIO, header: dict[str, Any], payload: bytes = b"") -> None:
    header_bytes = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    payload_bytes = payload or b""
    if len(header_bytes) > MAX_HEADER_BYTES:
        raise IpcFrameError(f"IPC header too large ({len(header_bytes)} bytes)")
    if len(payload_bytes) > MAX_PAYLOAD_BYTES:
        raise IpcFrameError(f"IPC payload too large ({len(payload_bytes)} bytes)")
    prefix = _HEADER_STRUCT.pack(len(header_bytes), len(payload_bytes))
    stream.write(prefix)
    stream.write(header_bytes)
    if payload_bytes:
        stream.write(payload_bytes)
    stream.flush()


def read_frame(stream: BinaryIO) -> tuple[dict[str, Any], bytes] | None:
    prefix = _read_exact(stream, _HEADER_STRUCT.size)
    if prefix is None:
        return None
    header_len, payload_len = _HEADER_STRUCT.unpack(prefix)
    if header_len == 0 or header_len > MAX_HEADER_BYTES:
        raise IpcFrameError(f"Invalid IPC header length: {header_len}")
    if payload_len > MAX_PAYLOAD_BYTES:
        raise IpcFrameError(f"Invalid IPC payload length: {payload_len}")
    header_bytes = _read_exact(stream, header_len)
    if header_bytes is None:
        raise EOFError("Unexpected EOF reading IPC header")
    payload_bytes = _read_exact(stream, payload_len)
    if payload_bytes is None:
        raise EOFError("Unexpected EOF reading IPC payload")
    try:
        header = json.loads(header_bytes.decode("utf-8"))
    except Exception as exc:
        raise IpcFrameError(f"Malformed IPC JSON header: {exc}") from exc
    if not isinstance(header, dict):
        raise IpcFrameError("IPC header must be a JSON object")
    return header, payload_bytes
