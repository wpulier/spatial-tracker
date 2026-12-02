"""Process-isolated, split-pool ML Worker Supervisor for Spatial Tracker Hub.

Runs heavy ML runtimes out-of-process in TWO strictly independent subprocess pools:
  1. `realtime` (`service/ml_worker.py --pool realtime`) -> ONNX, MediaPipe Tasks, RTMLib,
     RVM, YOLOE-26, InsightFace, Depth ONNX, Silero VAD, YAMNet.
  2. `heavy` (`service/ml_worker.py --pool heavy`) -> MLX VLMs/STT/Grounding, PyTorch MPS
     metric depth, 3D HMR/SMPL-X, BiRefNet, Sapiens, CoTracker3, Apple SHARP / VGGT-3D.

Why split pools + multiplexed reqId IPC:
- ZERO head-of-line blocking: slow MLX/PyTorch inference in `heavy` NEVER stalls medium/fast
  ONNX inference in `realtime`, and concurrent requests inside `realtime` execute in parallel!
- Crash & OOM blast-radius isolation: a SIGSEGV/OOM inside `heavy` leaves `:8770`, SRT,
  `:8771` WS control plane, Apple Vision ANE, and `realtime` 100% online.
- True OS memory reclamation: recycling an idle `heavy` subprocess returns 100% of Metal/PyTorch
  RSS back to macOS (impossible with in-process Python `gc.collect()`).
- Lazy on-demand startup: zero subprocess boot cost until a pool's model is actually called.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
from typing import Any

from router.ml_ipc import read_frame, write_frame

SERVICE_ROOT = Path(__file__).resolve().parent.parent
WORKER_SCRIPT = SERVICE_ROOT / "ml_worker.py"


class MlWorkerError(RuntimeError):
    """Base error for supervised ML worker calls."""


class MlWorkerCrashedError(MlWorkerError):
    """Raised when a supervised ML worker dies unexpectedly mid-request."""


class MlWorkerTimeoutError(MlWorkerError):
    """Raised when a supervised ML worker exceeds the per-request timeout."""


@dataclass
class _PendingCall:
    event: threading.Event = field(default_factory=threading.Event)
    response: dict[str, Any] | None = None
    error: Exception | None = None


class _ManagedWorkerPool:
    """Supervises one isolated `ml_worker.py` subprocess with multiplexed reqId IPC."""

    def __init__(
        self,
        pool_name: str,
        *,
        default_timeout: float,
        idle_ttl_sec: float,
        max_workers: int,
        python_executable: str | None = None,
    ) -> None:
        self.pool_name = pool_name
        self.default_timeout = default_timeout
        self.idle_ttl_sec = idle_ttl_sec
        self.max_workers = max_workers
        self.python_executable = python_executable or sys.executable

        self._lifecycle_lock = threading.Lock()
        self._write_lock = threading.Lock()
        self._pending_lock = threading.Lock()

        self._proc: subprocess.Popen[bytes] | None = None
        self._reader_thread: threading.Thread | None = None
        self._stderr_thread: threading.Thread | None = None
        self._ready_event = threading.Event()
        self._stopped = False

        self._next_req_id = 1
        self._pending: dict[int, _PendingCall] = {}
        self._stderr_tail: deque[str] = deque(maxlen=25)
        self._crash_monos: deque[float] = deque(maxlen=8)

        # Telemetry
        self.starts = 0
        self.crashes = 0
        self.requests = 0
        self.last_used_mono: float | None = None
        self.last_error: str | None = None
        self.last_crash_at_ms: int | None = None

    def _is_alive_locked(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def _fail_all_pending(self, exc: Exception) -> None:
        with self._pending_lock:
            items = list(self._pending.values())
            self._pending.clear()
        for pending in items:
            pending.error = exc
            pending.event.set()

    def _stderr_loop(self, proc: subprocess.Popen[bytes]) -> None:
        stream = proc.stderr
        if stream is None:
            return
        try:
            for raw_line in stream:
                line = raw_line.decode("utf-8", "replace").rstrip()
                if line:
                    self._stderr_tail.append(line)
        except Exception:
            pass

    def _reader_loop(self, proc: subprocess.Popen[bytes]) -> None:
        stream = proc.stdout
        if stream is None:
            return
        unexpected_reason: str | None = None
        try:
            while True:
                frame = read_frame(stream)
                if frame is None:
                    break
                header, _payload = frame
                if header.get("type") == "ready":
                    self._ready_event.set()
                    continue
                req_id = header.get("reqId")
                if isinstance(req_id, int):
                    with self._pending_lock:
                        pending = self._pending.pop(req_id, None)
                    if pending is not None:
                        pending.response = header
                        pending.event.set()
        except Exception as exc:
            unexpected_reason = f"{type(exc).__name__}: {exc}"
        finally:
            self._ready_event.set()
            rc = proc.poll()
            if rc is None:
                try:
                    rc = proc.wait(timeout=0.4)
                except Exception:
                    rc = proc.poll()

            is_expected_stop = False
            with self._lifecycle_lock:
                if self._proc is proc:
                    self._proc = None
                else:
                    is_expected_stop = True
                if self._stopped:
                    is_expected_stop = True

            # Always close pipes on dead child so Python never emits ResourceWarning
            for pipe in (proc.stdin, proc.stdout, proc.stderr):
                if pipe is not None:
                    try:
                        pipe.close()
                    except Exception:
                        pass

            if not is_expected_stop:
                tail = " | ".join(list(self._stderr_tail)[-3:])
                msg = (
                    f"ML worker pool '{self.pool_name}' exited unexpectedly (code={rc})"
                    + (f": {unexpected_reason}" if unexpected_reason else "")
                    + (f" [{tail}]" if tail else "")
                )
                self.crashes += 1
                self.last_error = msg
                self.last_crash_at_ms = int(time.time() * 1000)
                self._crash_monos.append(time.monotonic())
                self._fail_all_pending(MlWorkerCrashedError(msg))
            else:
                self._fail_all_pending(MlWorkerError(f"ML worker pool '{self.pool_name}' stopped"))

    def ensure_started(self, ready_timeout: float = 12.0) -> subprocess.Popen[bytes]:
        with self._lifecycle_lock:
            if self._stopped:
                raise MlWorkerError(f"ML worker pool '{self.pool_name}' has been stopped")
            if self._is_alive_locked():
                assert self._proc is not None
                return self._proc

            # Circuit-breaker against tight crash loops (>5 crashes within 10s)
            now = time.monotonic()
            recent_crashes = [t for t in self._crash_monos if (now - t) < 10.0]
            if len(recent_crashes) >= 5:
                raise MlWorkerCrashedError(
                    f"ML worker pool '{self.pool_name}' crash-loop backoff active ({len(recent_crashes)} crashes in 10s)"
                )

            self._ready_event.clear()
            self._stderr_tail.clear()
            env = dict(os.environ)
            env["PYTHONUNBUFFERED"] = "1"
            env["SPATIAL_TRACKER_WORKER_MODE"] = "inproc"

            proc = subprocess.Popen(
                [
                    self.python_executable,
                    str(WORKER_SCRIPT),
                    "--pool",
                    self.pool_name,
                    "--max-workers",
                    str(self.max_workers),
                ],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=env,
            )
            self._proc = proc
            self.starts += 1
            self.last_used_mono = time.monotonic()

            self._stderr_thread = threading.Thread(
                target=self._stderr_loop,
                args=(proc,),
                daemon=True,
                name=f"ml-stderr-{self.pool_name}",
            )
            self._stderr_thread.start()

            self._reader_thread = threading.Thread(
                target=self._reader_loop,
                args=(proc,),
                daemon=True,
                name=f"ml-reader-{self.pool_name}",
            )
            self._reader_thread.start()

        if not self._ready_event.wait(timeout=ready_timeout):
            self.recycle(reason="Startup handshake timed out")
            raise MlWorkerTimeoutError(f"ML worker pool '{self.pool_name}' startup timed out after {ready_timeout:.1f}s")

        with self._lifecycle_lock:
            if self._proc is not proc or proc.poll() is not None:
                raise MlWorkerCrashedError(
                    self.last_error or f"ML worker pool '{self.pool_name}' exited during startup"
                )
        return proc

    def call(
        self,
        op: str,
        params: dict[str, Any] | None = None,
        *,
        payload: bytes = b"",
        timeout: float | None = None,
    ) -> dict[str, Any]:
        eff_timeout = self.default_timeout if timeout is None else float(timeout)
        proc = self.ensure_started()
        stdin = proc.stdin
        if stdin is None:
            raise MlWorkerCrashedError(f"ML worker pool '{self.pool_name}' stdin closed")

        pending = _PendingCall()
        with self._pending_lock:
            req_id = self._next_req_id
            self._next_req_id += 1
            self._pending[req_id] = pending

        header = dict(params or {})
        header["reqId"] = req_id
        header["op"] = op
        self.requests += 1
        self.last_used_mono = time.monotonic()

        try:
            with self._write_lock:
                write_frame(stdin, header, payload)
        except (BrokenPipeError, OSError) as exc:
            with self._pending_lock:
                self._pending.pop(req_id, None)
            self.recycle(reason=f"Write pipe error: {exc}")
            raise MlWorkerCrashedError(f"ML worker pool '{self.pool_name}' write failed: {exc}") from exc

        if not pending.event.wait(timeout=eff_timeout):
            with self._pending_lock:
                self._pending.pop(req_id, None)
            self.last_error = f"Op '{op}' timed out after {eff_timeout:.1f}s"
            # Recycle wedged worker so future frames recover cleanly
            self.recycle(reason=self.last_error)
            raise MlWorkerTimeoutError(f"ML worker pool '{self.pool_name}' op '{op}' timed out after {eff_timeout:.1f}s")

        if pending.error is not None:
            raise pending.error
        if pending.response is None:
            raise MlWorkerCrashedError(f"ML worker pool '{self.pool_name}' returned empty response")
        self.last_used_mono = time.monotonic()
        return pending.response

    def sweep_if_idle(self, now_mono: float | None = None) -> bool:
        now = time.monotonic() if now_mono is None else now_mono
        with self._lifecycle_lock:
            if not self._is_alive_locked():
                return False
            if self.last_used_mono is None or (now - self.last_used_mono) < self.idle_ttl_sec:
                return False
        with self._pending_lock:
            if self._pending:
                return False
        self.recycle(reason=f"Idle >{int(self.idle_ttl_sec)}s OS memory reclaim")
        return True

    def recycle(self, *, reason: str | None = None) -> bool:
        """Cleanly stops the child process (returning 100% of its RSS to macOS) so it respawns fresh on next call."""
        with self._lifecycle_lock:
            proc = self._proc
            self._proc = None
        if proc is None:
            return False
        self._terminate_proc(proc)
        self._fail_all_pending(MlWorkerError(reason or f"ML worker pool '{self.pool_name}' recycled"))
        return True

    def stop(self) -> None:
        with self._lifecycle_lock:
            self._stopped = True
            proc = self._proc
            self._proc = None
        if proc is not None:
            self._terminate_proc(proc)
        self._fail_all_pending(MlWorkerError(f"ML worker pool '{self.pool_name}' stopped"))

    @staticmethod
    def _terminate_proc(proc: subprocess.Popen[bytes]) -> None:
        try:
            if proc.stdin is not None:
                proc.stdin.close()
        except Exception:
            pass
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=0.35)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=0.5)
                except Exception:
                    pass
        for stream in (proc.stdout, proc.stderr):
            if stream is not None:
                try:
                    stream.close()
                except Exception:
                    pass

    def status(self) -> dict[str, Any]:
        with self._lifecycle_lock:
            alive = self._is_alive_locked()
            pid = proc.pid if (alive and (proc := self._proc) is not None) else None
        with self._pending_lock:
            inflight = len(self._pending)
        age = round(time.monotonic() - self.last_used_mono, 1) if self.last_used_mono is not None else None
        return {
            "alive": alive,
            "pid": pid,
            "starts": self.starts,
            "crashes": self.crashes,
            "inflight": inflight,
            "requests": self.requests,
            "idleTtlSec": self.idle_ttl_sec,
            "lastUsedAgeSec": age,
            "lastError": self.last_error,
            "lastCrashAtMs": self.last_crash_at_ms,
        }


class MlWorkerSupervisor:
    """Coordinates isolated `realtime` (ONNX/RTMLib/MediaPipe) and `heavy` (MLX/PyTorch/VLM) worker pools."""

    def __init__(
        self,
        *,
        realtime_timeout: float = 18.0,
        heavy_timeout: float = 45.0,
        realtime_idle_ttl: float = 240.0,
        heavy_idle_ttl: float = 120.0,
    ) -> None:
        self.pools: dict[str, _ManagedWorkerPool] = {
            "realtime": _ManagedWorkerPool(
                "realtime",
                default_timeout=realtime_timeout,
                idle_ttl_sec=realtime_idle_ttl,
                max_workers=4,
            ),
            "heavy": _ManagedWorkerPool(
                "heavy",
                default_timeout=heavy_timeout,
                idle_ttl_sec=heavy_idle_ttl,
                max_workers=2,
            ),
        }

    @staticmethod
    def resolve_pool_name(manifest_pool: str | None) -> str | None:
        if manifest_pool == "worker-onnx":
            return "realtime"
        if manifest_pool == "worker-heavy":
            return "heavy"
        return None

    def get_pool(self, pool_name: str) -> _ManagedWorkerPool:
        if pool_name not in self.pools:
            raise ValueError(f"Unknown ML worker pool: {pool_name}")
        return self.pools[pool_name]

    def infer_plugin(
        self,
        *,
        pool_name: str,
        engine_id: str,
        jpeg_bytes: bytes,
        mirror_x: bool,
        edge_threshold: int,
        dark_room_boost: bool,
        open_vocab_prompts: list[str],
        vlm_prompt: str,
        routing_snap: dict[str, dict[str, Any]],
        req_tasks: set[str],
        model_params: dict[str, dict[str, Any]],
        requested_signals: set[str],
    ) -> dict[str, Any]:
        return self.get_pool(pool_name).call(
            "infer_plugin",
            {
                "engineId": engine_id,
                "mirrorX": mirror_x,
                "edgeThreshold": edge_threshold,
                "darkRoomBoost": dark_room_boost,
                "openVocabPrompts": list(open_vocab_prompts),
                "vlmPrompt": vlm_prompt,
                "routingSnap": routing_snap,
                "reqTasks": sorted(req_tasks),
                "modelParams": model_params,
                "requestedSignals": sorted(requested_signals),
            },
            payload=jpeg_bytes,
        )

    def call_rpc(
        self,
        pool_name: str,
        op: str,
        params: dict[str, Any] | None = None,
        *,
        payload: bytes = b"",
        timeout: float | None = None,
    ) -> dict[str, Any]:
        resp = self.get_pool(pool_name).call(op, params, payload=payload, timeout=timeout)
        if not resp.get("ok"):
            return {"ok": False, "error": str(resp.get("error") or f"Worker op '{op}' failed")}
        result = resp.get("result")
        return result if isinstance(result, dict) else {"ok": True, "result": result}

    def sweep_idle(self, now_mono: float | None = None) -> list[str]:
        reclaimed: list[str] = []
        for name, pool in self.pools.items():
            if pool.sweep_if_idle(now_mono):
                reclaimed.append(name)
        return reclaimed

    def recycle(self, pool_name: str | None = None) -> dict[str, Any]:
        targets = list(self.pools.keys()) if (not pool_name or pool_name == "all") else [pool_name]
        recycled: list[str] = []
        for name in targets:
            if name in self.pools and self.pools[name].recycle(reason="Explicit recycle requested"):
                recycled.append(name)
        return {"ok": True, "recycled": recycled, "workers": self.status()}

    def status(self) -> dict[str, Any]:
        return {
            "mode": "subprocess",
            "pools": {name: pool.status() for name, pool in self.pools.items()},
        }

    def stop(self) -> None:
        # Stop both worker pools concurrently so `--replace` teardown never adds serial latency
        threads = [
            threading.Thread(target=pool.stop, daemon=True, name=f"ml-stop-{name}")
            for name, pool in self.pools.items()
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=1.0)
