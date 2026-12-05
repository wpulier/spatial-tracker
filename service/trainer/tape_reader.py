"""Exact Python decoder for Spatial Tracker `engine_tape.jsonl(.gz)` delta files.

Matches `src/runtime/engine-tape.ts` (`toTapeData` / `fromTapeData` / delta updates `{k:"u", a:{...}, d?:[...]}`).
Stdlib + numpy only (zero heavy ML imports — safe in both Hub parent and isolated worker).
"""
from __future__ import annotations

import gzip
import json
import math
from pathlib import Path
from typing import Any, Iterator

TAG = "$tape"


def from_tape_data(data: Any) -> Any:
    """Inverse of TypeScript `toTapeData()` in `src/runtime/engine-tape.ts`."""
    if data is None or isinstance(data, (bool, int, float, str)):
        return data
    if isinstance(data, list):
        return [from_tape_data(v) for v in data]
    if isinstance(data, dict):
        tag = data.get(TAG)
        if isinstance(tag, str):
            if tag == "u":
                return None
            if tag == "n":
                v = data.get("v")
                if v == "NaN":
                    return math.nan
                if v == "Infinity":
                    return math.inf
                if v == "-Infinity":
                    return -math.inf
                if v == "-0":
                    return -0.0
                return 0.0
            if tag == "ta":
                raw_d = data.get("d")
                if isinstance(raw_d, list):
                    return [from_tape_data(x) for x in raw_d]
                return []
            if tag == "map":
                raw_d = data.get("d")
                if isinstance(raw_d, list):
                    return [[from_tape_data(k), from_tape_data(v)] for k, v in raw_d]
                return []
            if tag == "set":
                raw_d = data.get("d")
                if isinstance(raw_d, list):
                    return [from_tape_data(x) for x in raw_d]
                return []
            if tag == "o":
                fields = data.get("f")
                return from_tape_data(fields) if isinstance(fields, dict) else {}
            if tag == "fn":
                return None
        return {k: from_tape_data(v) for k, v in data.items()}
    return data


def _load_trace_tick_to_video_sec(clip_dir: Path) -> dict[int, float]:
    """Builds `engineTick -> videoTimeSec` lookup from `live_trace.jsonl` (mirrors `tape-replay.mjs`)."""
    trace_p = clip_dir / "live_trace.jsonl"
    if not trace_p.is_file():
        return {}
    mapping: dict[int, float] = {}
    for raw_line in trace_p.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict):
            continue
        tick = row.get("engineTick")
        vt = row.get("videoTimeSec")
        if isinstance(tick, int) and isinstance(vt, (int, float)) and math.isfinite(vt):
            mapping[tick] = float(vt)
    return mapping


def iter_engine_tape_frames(
    tape_path: Path,
    *,
    tick_to_video_sec: dict[int, float] | None = None,
) -> Iterator[dict[str, Any]]:
    """Streams reconstructed per-frame update argument dicts from `engine_tape.jsonl(.gz)`.

    Yields `{ "index": i, "videoTimeSec": float|None, "timestampMs": float, "hands": ..., "pose": ..., "face": ... }`.

    Note: `EngineTapeRecorder` writes `"t": params.timestampMs` (milliseconds, e.g. `performance.now()`
    or epoch ms). When `tick_to_video_sec` from `live_trace.jsonl` is provided we join exact video time;
    otherwise millisecond `"t"` values (matching `timestampMs` or >= 1000.0) are converted to relative
    seconds `(t - first_t) / 1000.0`, while small synthetic second timestamps are preserved cleanly.
    """
    opener = gzip.open if tape_path.suffix == ".gz" else open
    state: dict[str, Any] = {}
    first_ts: float | None = None
    first_t_ms: float | None = None

    with opener(tape_path, "rt", encoding="utf-8") as f:
        for raw_line in f:
            line = raw_line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if not isinstance(rec, dict):
                continue
            if rec.get("k") != "u":
                continue

            added = rec.get("a")
            if isinstance(added, dict):
                for k, v in added.items():
                    state[k] = from_tape_data(v)
            removed = rec.get("d")
            if isinstance(removed, list):
                for k in removed:
                    if isinstance(k, str):
                        state.pop(k, None)

            idx = int(rec.get("i", 0))
            ts_raw = state.get("timestampMs")
            ts_ms = float(ts_raw) if isinstance(ts_raw, (int, float)) and math.isfinite(ts_raw) else 0.0
            if first_ts is None and ts_ms > 0:
                first_ts = ts_ms

            vt_raw = rec.get("t")
            video_t: float | None
            if tick_to_video_sec is not None and idx in tick_to_video_sec:
                video_t = tick_to_video_sec[idx]
            elif isinstance(vt_raw, (int, float)) and math.isfinite(vt_raw):
                t_val = float(vt_raw)
                # Real EngineTapeRecorder writes `t = params.timestampMs` (milliseconds)
                is_ms_unit = (ts_ms > 0 and abs(t_val - ts_ms) < 1.0 and t_val > 10.0) or t_val >= 1000.0
                if is_ms_unit:
                    if first_t_ms is None:
                        first_t_ms = t_val
                    video_t = max(0.0, (t_val - first_t_ms) / 1000.0)
                else:
                    video_t = t_val
            elif first_ts is not None and ts_ms >= first_ts:
                video_t = (ts_ms - first_ts) / 1000.0
            else:
                video_t = None

            out = dict(state)
            out["index"] = idx
            out["timestampMs"] = ts_ms
            out["videoTimeSec"] = video_t
            yield out


def load_clip_sequence(clip_dir: Path) -> list[dict[str, Any]]:
    """Loads reconstructed temporal frames from a Vault clip (`engine_tape.jsonl.gz` -> `.jsonl` -> `live_trace.jsonl`)."""
    tick_map = _load_trace_tick_to_video_sec(clip_dir)
    for name in ("engine_tape.jsonl.gz", "engine_tape.jsonl"):
        p = clip_dir / name
        if p.is_file():
            frames = list(iter_engine_tape_frames(p, tick_to_video_sec=tick_map or None))
            if frames:
                return frames

    # Fallback: read minimal frame records from `live_trace.jsonl` when no engine tape was recorded
    trace_p = clip_dir / "live_trace.jsonl"
    if trace_p.is_file():
        out: list[dict[str, Any]] = []
        for idx, raw_line in enumerate(trace_p.read_text(encoding="utf-8", errors="replace").splitlines()):
            line = raw_line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict):
                continue
            vt = row.get("videoTimeSec")
            if not isinstance(vt, (int, float)):
                t_ms = row.get("tMs")
                vt = float(t_ms) / 1000.0 if isinstance(t_ms, (int, float)) else idx / 30.0
            out.append(
                {
                    "index": idx,
                    "timestampMs": float(row.get("tMs") or (vt * 1000.0)),
                    "videoTimeSec": float(vt),
                    "hands": row.get("hands") if isinstance(row.get("hands"), list) else [],
                    "pose": row.get("pose") if isinstance(row.get("pose"), dict) else None,
                    "face": row.get("face") if isinstance(row.get("face"), dict) else None,
                }
            )
        return out
    return []
