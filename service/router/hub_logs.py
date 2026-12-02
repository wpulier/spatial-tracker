"""Zero-dependency structured ring-buffer + rotating JSONL logger for Spatial Tracker Hub (:8770).

Captures ONLY low-frequency lifecycle, error, crash, stderr, and control-plane events —
never 60fps per-frame inference logs — keeping RAM (400 entries) and disk (2 MB x 2 = 4 MB)
strictly bounded.
"""
from __future__ import annotations

from collections import deque
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import threading
import time
from typing import Any

VALID_LEVELS = frozenset({"info", "warn", "error"})
RUNNER_LOAD_ERR_PREFIX = "[runner-load-error] "


def _normalize_level(level: str | None) -> str:
    val = str(level or "info").strip().lower()
    if val == "warning":
        return "warn"
    if val in VALID_LEVELS:
        return val
    return "info"


def _parse_level_filter(raw: str | None) -> set[str] | None:
    if not raw:
        return None
    parts = [p.strip().lower() for p in str(raw).split(",") if p.strip()]
    if not parts:
        return None
    out: set[str] = set()
    for p in parts:
        if p in ("all", "*"):
            return None
        if p in ("issues", "warn+"):
            out.update({"warn", "error"})
        elif p == "warning":
            out.add("warn")
        elif p in VALID_LEVELS:
            out.add(p)
    return out or None


class HubLogRing:
    """Thread-safe bounded in-memory ring + rotating JSONL file logger."""

    def __init__(
        self,
        log_dir: Path | None = None,
        *,
        filename: str = "hub.jsonl",
        max_entries: int = 400,
        max_file_bytes: int = 2 * 1024 * 1024,
        dedup_window_s: float = 5.0,
    ) -> None:
        self.log_dir = Path(log_dir) if log_dir is not None else None
        self.log_path: Path | None = (self.log_dir / filename) if self.log_dir is not None else None
        self.max_entries = max(16, int(max_entries))
        self.max_file_bytes = max(4096, int(max_file_bytes))
        self.dedup_window_s = max(0.0, float(dedup_window_s))

        self._lock = threading.Lock()
        self._entries: deque[dict[str, Any]] = deque(maxlen=self.max_entries)
        self._seq = 0
        self._total_recorded = 0
        self._warnings = 0
        self._errors = 0
        self._last_key: tuple[str, str, str, str] | None = None
        self._last_mono = 0.0

    def _write_disk_line(self, entry: dict[str, Any]) -> None:
        if self.log_path is None or self.log_dir is None:
            return
        try:
            self.log_dir.mkdir(parents=True, exist_ok=True)
            if self.log_path.is_file() and self.log_path.stat().st_size >= self.max_file_bytes:
                rotated = self.log_path.with_name(f"{self.log_path.name}.1")
                try:
                    self.log_path.replace(rotated)
                except OSError:
                    pass
            line = json.dumps(entry, separators=(",", ":"), ensure_ascii=False) + "\n"
            with self.log_path.open("a", encoding="utf-8") as fh:
                fh.write(line)
        except OSError:
            # Never fail a request or worker lifecycle on read-only/full disk.
            return

    def record(
        self,
        level: str,
        source: str,
        event: str,
        message: str,
        *,
        detail: str | None = None,
    ) -> dict[str, Any]:
        norm_level = _normalize_level(level)
        norm_source = (str(source or "hub").strip() or "hub")[:48]
        norm_event = (str(event or "event").strip() or "event")[:64]
        norm_message = " ".join(str(message or "").strip().split())[:600]
        norm_detail = str(detail).strip()[:2000] if detail else None

        now_ms = int(time.time() * 1000)
        now_iso = datetime.fromtimestamp(now_ms / 1000.0, tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        now_mono = time.monotonic()
        dedup_key = (norm_level, norm_source, norm_event, norm_message)

        with self._lock:
            if (
                self.dedup_window_s > 0
                and self._entries
                and self._last_key == dedup_key
                and (now_mono - self._last_mono) <= self.dedup_window_s
            ):
                last = self._entries[-1]
                last["repeatCount"] = int(last.get("repeatCount") or 1) + 1
                last["tsMs"] = now_ms
                last["iso"] = now_iso
                if norm_detail:
                    last["detail"] = norm_detail
                self._last_mono = now_mono
                return dict(last)

            self._seq += 1
            self._total_recorded += 1
            if norm_level == "warn":
                self._warnings += 1
            elif norm_level == "error":
                self._errors += 1

            entry: dict[str, Any] = {
                "seq": self._seq,
                "tsMs": now_ms,
                "iso": now_iso,
                "level": norm_level,
                "source": norm_source,
                "event": norm_event,
                "message": norm_message,
            }
            if norm_detail:
                entry["detail"] = norm_detail

            self._entries.append(entry)
            self._last_key = dedup_key
            self._last_mono = now_mono
            self._write_disk_line(entry)
            return dict(entry)

    def query(
        self,
        *,
        limit: int = 100,
        level: str | None = None,
        source: str | None = None,
        since_seq: int = 0,
    ) -> list[dict[str, Any]]:
        capped_limit = max(1, min(self.max_entries, int(limit)))
        min_seq = max(0, int(since_seq))
        allowed_levels = _parse_level_filter(level)
        allowed_sources: set[str] | None = None
        if source:
            parts = {s.strip().lower() for s in str(source).split(",") if s.strip()}
            if parts and "*" not in parts and "all" not in parts:
                allowed_sources = parts

        with self._lock:
            matched: list[dict[str, Any]] = []
            for entry in self._entries:
                if int(entry["seq"]) <= min_seq:
                    continue
                if allowed_levels is not None and entry["level"] not in allowed_levels:
                    continue
                if allowed_sources is not None and str(entry["source"]).lower() not in allowed_sources:
                    continue
                matched.append(dict(entry))
            return matched[-capped_limit:]

    def summary(self) -> dict[str, Any]:
        with self._lock:
            return {
                "total": self._total_recorded,
                "buffered": len(self._entries),
                "warnings": self._warnings,
                "errors": self._errors,
                "lastSeq": self._seq,
                "logPath": str(self.log_path) if self.log_path is not None else None,
            }


_ACTIVE_LOCK = threading.Lock()
_ACTIVE_HUB_LOGS: HubLogRing = HubLogRing(None)


def get_hub_logs() -> HubLogRing:
    with _ACTIVE_LOCK:
        return _ACTIVE_HUB_LOGS


def set_hub_logs(ring: HubLogRing) -> HubLogRing:
    global _ACTIVE_HUB_LOGS
    with _ACTIVE_LOCK:
        _ACTIVE_HUB_LOGS = ring
        return _ACTIVE_HUB_LOGS


def record_runner_load_error(runner_name: str, model_key: str, exc: Exception) -> None:
    """Record a 1-shot runner model-load failure cleanly into HubLogRing (works across worker subprocesses too)."""
    msg = f"{runner_name} failed to load '{model_key}': {type(exc).__name__}: {exc}"
    if os.environ.get("SPATIAL_TRACKER_WORKER_SUBPROCESS") == "1":
        try:
            sys.stderr.write(f"{RUNNER_LOAD_ERR_PREFIX}{msg}\n")
            sys.stderr.flush()
        except Exception:
            pass
    else:
        get_hub_logs().record("error", "runner", "model_load_failed", msg)

