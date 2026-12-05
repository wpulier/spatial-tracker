"""Process-isolated, split-pool ML Worker Supervisor for Spatial Tracker Hub.

Runs heavy ML runtimes out-of-process in TWO strictly independent subprocess pools:
  1. `realtime` (`service/ml_worker.py --pool realtime`) -> ONNX, MediaPipe Tasks, RTMLib,
     RVM, YOLOE-26, InsightFace, Depth ONNX, Silero VAD, Zero-DCE++, YAMNet.
  2. `heavy` (`service/ml_worker.py --pool heavy`) -> MLX VLMs/STT/Grounding, PyTorch MPS
     metric depth, 3D HMR/SMPL-X, BiRefNet, Sapiens, CoTracker3, Apple SHARP / VGGT-3D.

Key invariants:
- ZERO head-of-line blocking: slow MLX/PyTorch inference in `heavy` NEVER stalls medium/fast
  ONNX inference in `realtime`, and concurrent requests inside `realtime` execute in parallel!
- Per-child ownership: each spawned subprocess owns its own pending-call map, ready event,
  write lock, stderr ring buffer, and teardown lifecycle. Recycling or crashing an old child
  can NEVER cancel or fail in-flight requests on its healthy replacement.
- Crash & OOM blast-radius isolation: a SIGSEGV/OOM inside `heavy` leaves `:8770`, SRT,
  `:8771` WS control plane, Apple Vision ANE, and `realtime` 100% online.
- True OS memory reclamation: a lightweight background reaper thread reclaims idle worker
  subprocesses independently of incoming image traffic (safely guarding against concurrent
  new calls arriving at the TTL boundary).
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

from router.field_codec import unpack_planes_aligned
from router.hub_logs import RUNNER_LOAD_ERR_PREFIX, get_hub_logs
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
    payload: bytes = b""
    error: Exception | None = None


class _ChildWorker:
    """Owns all per-process state (pipes, pending calls, ready event, stderr) for ONE child PID."""

    def __init__(self, proc: subprocess.Popen[bytes]) -> None:
        self.proc = proc
        self.pid = proc.pid
        self.ready_event = threading.Event()
        self.write_lock = threading.Lock()
        self.pending_lock = threading.Lock()
        self.pending: dict[int, _PendingCall] = {}
        self.stderr_tail: deque[str] = deque(maxlen=25)
        self.expected_stop = False
        self.accepting = True

    def register_pending(self, req_id: int, pending: _PendingCall) -> bool:
        with self.pending_lock:
            if not self.accepting:
                return False
            self.pending[req_id] = pending
            return True

    def pop_pending(self, req_id: int) -> _PendingCall | None:
        with self.pending_lock:
            return self.pending.pop(req_id, None)

    def inflight_count(self) -> int:
        with self.pending_lock:
            return len(self.pending)

    def try_close_if_idle(self) -> bool:
        with self.pending_lock:
            if self.pending:
                return False
            self.accepting = False
            self.expected_stop = True
            return True

    def fail_pending(self, exc: Exception) -> None:
        with self.pending_lock:
            self.accepting = False
            items = list(self.pending.values())
            self.pending.clear()
        for pending in items:
            if pending.error is None and pending.response is None:
                pending.error = exc
                pending.event.set()


class _ManagedWorkerPool:
    """Supervises one isolated `ml_worker.py` subprocess slot with per-child ownership."""

    def __init__(
        self,
        pool_name: str,
        *,
        default_timeout: float,
        idle_ttl_sec: float,
        max_workers: int,
        python_executable: str | None = None,
        data_dir: Path | None = None,
    ) -> None:
        self.pool_name = pool_name
        self.default_timeout = default_timeout
        self.idle_ttl_sec = idle_ttl_sec
        self.max_workers = max_workers
        self.python_executable = python_executable or sys.executable
        self.data_dir = Path(data_dir).expanduser().resolve() if data_dir is not None else None

        self._lifecycle_lock = threading.Lock()
        self._req_id_lock = threading.Lock()

        self._child: _ChildWorker | None = None
        self._stopped = False

        self._next_req_id = 1
        self._crash_monos: deque[float] = deque(maxlen=8)

        # Telemetry
        self.starts = 0
        self.crashes = 0
        self.requests = 0
        self.last_used_mono: float | None = None
        self.last_error: str | None = None
        self.last_crash_at_ms: int | None = None

    def _is_child_alive(self, child: _ChildWorker | None) -> bool:
        return child is not None and child.proc.poll() is None

    def _next_id(self) -> int:
        with self._req_id_lock:
            rid = self._next_req_id
            self._next_req_id += 1
            return rid

    def _stderr_loop(self, child: _ChildWorker) -> None:
        stream = child.proc.stderr
        if stream is None:
            return
        try:
            for raw_line in stream:
                line = raw_line.decode("utf-8", "replace").rstrip()
                if line:
                    child.stderr_tail.append(line)
                    if line.startswith(RUNNER_LOAD_ERR_PREFIX):
                        get_hub_logs().record(
                            "error",
                            "runner",
                            "model_load_failed",
                            line[len(RUNNER_LOAD_ERR_PREFIX) :],
                        )
        except Exception:
            pass

    def _reader_loop(self, child: _ChildWorker) -> None:
        proc = child.proc
        stream = proc.stdout
        if stream is None:
            return
        unexpected_reason: str | None = None
        try:
            while True:
                frame = read_frame(stream)
                if frame is None:
                    break
                header, payload = frame
                if header.get("type") == "ready":
                    child.ready_event.set()
                    continue
                req_id = header.get("reqId")
                if isinstance(req_id, int):
                    pending = child.pop_pending(req_id)
                    if pending is not None:
                        pending.response = header
                        pending.payload = payload
                        pending.event.set()
        except Exception as exc:
            unexpected_reason = f"{type(exc).__name__}: {exc}"
        finally:
            child.ready_event.set()
            rc = proc.poll()
            if rc is None:
                try:
                    rc = proc.wait(timeout=0.4)
                except Exception:
                    rc = proc.poll()

            crash_msg: str | None = None
            with self._lifecycle_lock:
                if self._child is child:
                    self._child = None
                # Classify strictly by THIS retiring child's own expected_stop flag (and pool shutdown),
                # never by whether a healthy replacement has already taken over `self._child`.
                is_expected_stop = bool(child.expected_stop or self._stopped)
                if not is_expected_stop:
                    tail = " | ".join(list(child.stderr_tail)[-3:])
                    crash_msg = (
                        f"ML worker pool '{self.pool_name}' exited unexpectedly (code={rc})"
                        + (f": {unexpected_reason}" if unexpected_reason else "")
                        + (f" [{tail}]" if tail else "")
                    )
                    self.crashes += 1
                    self.last_error = crash_msg
                    self.last_crash_at_ms = int(time.time() * 1000)
                    self._crash_monos.append(time.monotonic())

            # Always close pipes on dead child so Python never emits ResourceWarning
            for pipe in (proc.stdin, proc.stdout, proc.stderr):
                if pipe is not None:
                    try:
                        pipe.close()
                    except Exception:
                        pass

            # Strictly fail ONLY this child's pending calls — NEVER touch a replacement child!
            if crash_msg is not None:
                stderr_detail = "\n".join(list(child.stderr_tail)[-5:]) or None
                get_hub_logs().record("error", "worker", "worker_crash", crash_msg, detail=stderr_detail)
                child.fail_pending(MlWorkerCrashedError(crash_msg))
            else:
                child.fail_pending(MlWorkerError(f"ML worker pool '{self.pool_name}' stopped"))

    def ensure_started(self, ready_timeout: float = 15.0) -> _ChildWorker:
        with self._lifecycle_lock:
            if self._stopped:
                raise MlWorkerError(f"ML worker pool '{self.pool_name}' has been stopped")
            if self._is_child_alive(self._child) and self._child is not None and self._child.accepting:
                child = self._child
                spawned = False
            else:
                # Circuit-breaker against tight crash loops (>5 crashes within 10s)
                now = time.monotonic()
                recent_crashes = [t for t in self._crash_monos if (now - t) < 10.0]
                if len(recent_crashes) >= 5:
                    msg = (
                        f"ML worker pool '{self.pool_name}' crash-loop backoff active "
                        f"({len(recent_crashes)} crashes in 10s)"
                    )
                    get_hub_logs().record("error", "worker", "worker_backoff", msg)
                    raise MlWorkerCrashedError(msg)

                env = dict(os.environ)
                env["PYTHONUNBUFFERED"] = "1"
                env["SPATIAL_TRACKER_WORKER_MODE"] = "inproc"
                env["SPATIAL_TRACKER_WORKER_SUBPROCESS"] = "1"
                if self.data_dir is not None:
                    env["SPATIAL_TRACKER_DATA_DIR"] = str(self.data_dir)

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
                child = _ChildWorker(proc)
                self._child = child
                self.starts += 1
                self.last_used_mono = time.monotonic()
                spawned = True
                get_hub_logs().record(
                    "info",
                    "worker",
                    "worker_spawn",
                    f"Spawned ML worker pool '{self.pool_name}' (pid={child.pid}, maxWorkers={self.max_workers})",
                )

                threading.Thread(
                    target=self._stderr_loop,
                    args=(child,),
                    daemon=True,
                    name=f"ml-stderr-{self.pool_name}-{child.pid}",
                ).start()

                threading.Thread(
                    target=self._reader_loop,
                    args=(child,),
                    daemon=True,
                    name=f"ml-reader-{self.pool_name}-{child.pid}",
                ).start()

        if not child.ready_event.wait(timeout=ready_timeout):
            msg = f"ML worker pool '{self.pool_name}' startup timed out after {ready_timeout:.1f}s"
            get_hub_logs().record("error", "worker", "worker_timeout", msg)
            self.recycle(reason="Startup handshake timed out", expected_child=child)
            raise MlWorkerTimeoutError(msg)

        with self._lifecycle_lock:
            if spawned and (self._child is not child or child.proc.poll() is not None):
                raise MlWorkerCrashedError(
                    self.last_error or f"ML worker pool '{self.pool_name}' exited during startup"
                )
            if child.proc.poll() is not None:
                raise MlWorkerCrashedError(
                    self.last_error or f"ML worker pool '{self.pool_name}' exited unexpectedly"
                )
        return child

    def call_with_payload(
        self,
        op: str,
        params: dict[str, Any] | None = None,
        *,
        payload: bytes = b"",
        timeout: float | None = None,
    ) -> tuple[dict[str, Any], bytes]:
        eff_timeout = self.default_timeout if timeout is None else float(timeout)
        req_id = self._next_id()
        pending = _PendingCall()

        # Retry registration once if the slot was atomically closed by an idle sweep before we wrote
        child: _ChildWorker | None = None
        for _attempt in range(2):
            candidate = self.ensure_started()
            if candidate.register_pending(req_id, pending):
                child = candidate
                break
        if child is None:
            raise MlWorkerCrashedError(f"ML worker pool '{self.pool_name}' closed before dispatch")

        stdin = child.proc.stdin
        if stdin is None:
            child.pop_pending(req_id)
            raise MlWorkerCrashedError(f"ML worker pool '{self.pool_name}' stdin closed")

        header = dict(params or {})
        header["reqId"] = req_id
        header["op"] = op
        self.requests += 1
        self.last_used_mono = time.monotonic()

        try:
            with child.write_lock:
                write_frame(stdin, header, payload)
        except (BrokenPipeError, OSError) as exc:
            child.pop_pending(req_id)
            self.recycle(reason=f"Write pipe error: {exc}", expected_child=child)
            raise MlWorkerCrashedError(f"ML worker pool '{self.pool_name}' write failed: {exc}") from exc

        if not pending.event.wait(timeout=eff_timeout):
            child.pop_pending(req_id)
            self.last_error = f"Op '{op}' timed out after {eff_timeout:.1f}s"
            get_hub_logs().record(
                "error",
                "worker",
                "worker_timeout",
                f"ML worker pool '{self.pool_name}' op '{op}' timed out after {eff_timeout:.1f}s",
            )
            # Recycle ONLY the wedged child so any newer replacement is untouched
            self.recycle(reason=self.last_error, expected_child=child)
            raise MlWorkerTimeoutError(
                f"ML worker pool '{self.pool_name}' op '{op}' timed out after {eff_timeout:.1f}s"
            )

        if pending.error is not None:
            raise pending.error
        if pending.response is None:
            raise MlWorkerCrashedError(f"ML worker pool '{self.pool_name}' returned empty response")
        self.last_used_mono = time.monotonic()
        return pending.response, pending.payload

    def call(
        self,
        op: str,
        params: dict[str, Any] | None = None,
        *,
        payload: bytes = b"",
        timeout: float | None = None,
    ) -> dict[str, Any]:
        header, _payload = self.call_with_payload(op, params, payload=payload, timeout=timeout)
        return header

    def sweep_if_idle(self, now_mono: float | None = None) -> bool:
        now = time.monotonic() if now_mono is None else now_mono
        with self._lifecycle_lock:
            child = self._child
            if not self._is_child_alive(child) or child is None:
                return False
            if self.last_used_mono is None or (now - self.last_used_mono) < self.idle_ttl_sec:
                return False
            # Atomically refuse new calls and abort sweep if any call is currently inflight
            if not child.try_close_if_idle():
                return False
            self._child = None

        self._terminate_proc(child.proc)
        get_hub_logs().record(
            "info",
            "worker",
            "worker_idle_reclaim",
            f"Reclaimed idle ML worker pool '{self.pool_name}' (pid={child.pid}) after {self.idle_ttl_sec:.0f}s",
        )
        child.fail_pending(MlWorkerError(f"ML worker pool '{self.pool_name}' idle reclaimed"))
        return True

    def recycle(
        self,
        *,
        reason: str | None = None,
        expected_child: _ChildWorker | None = None,
    ) -> bool:
        """Cleanly stops ONE child process (returning 100% of its RSS to macOS) without affecting replacements."""
        with self._lifecycle_lock:
            child = self._child
            if child is None:
                return False
            if expected_child is not None and child is not expected_child:
                return False
            child.expected_stop = True
            with child.pending_lock:
                child.accepting = False
            self._child = None

        self._terminate_proc(child.proc)
        get_hub_logs().record(
            "info",
            "worker",
            "worker_recycle",
            f"Recycled ML worker pool '{self.pool_name}' (pid={child.pid})"
            + (f": {reason}" if reason else ""),
        )
        child.fail_pending(MlWorkerError(reason or f"ML worker pool '{self.pool_name}' recycled"))
        return True

    def stop(self) -> None:
        with self._lifecycle_lock:
            self._stopped = True
            child = self._child
            if child is not None:
                child.expected_stop = True
                with child.pending_lock:
                    child.accepting = False
            self._child = None
        if child is not None:
            self._terminate_proc(child.proc)
            child.fail_pending(MlWorkerError(f"ML worker pool '{self.pool_name}' stopped"))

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
            child = self._child
            alive = self._is_child_alive(child)
            pid = child.pid if (alive and child is not None) else None
            inflight = child.inflight_count() if child is not None else 0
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
        realtime_timeout: float = 25.0,
        heavy_timeout: float = 45.0,
        realtime_idle_ttl: float = 240.0,
        heavy_idle_ttl: float = 120.0,
        data_dir: Path | None = None,
    ) -> None:
        self.data_dir = Path(data_dir).expanduser().resolve() if data_dir is not None else None
        self.pools: dict[str, _ManagedWorkerPool] = {
            "realtime": _ManagedWorkerPool(
                "realtime",
                default_timeout=realtime_timeout,
                idle_ttl_sec=realtime_idle_ttl,
                max_workers=4,
                data_dir=self.data_dir,
            ),
            "heavy": _ManagedWorkerPool(
                "heavy",
                default_timeout=heavy_timeout,
                idle_ttl_sec=heavy_idle_ttl,
                max_workers=2,
                data_dir=self.data_dir,
            ),
        }
        self._reaper_stop = threading.Event()
        self._reaper_thread = threading.Thread(
            target=self._idle_reaper_loop,
            daemon=True,
            name="ml-idle-reaper",
        )
        self._reaper_thread.start()

    def _idle_reaper_loop(self) -> None:
        """Background OS-memory reaper running independently of incoming image frames."""
        while not self._reaper_stop.is_set():
            min_ttl = min((p.idle_ttl_sec for p in self.pools.values()), default=60.0)
            wait_s = max(0.15, min(2.0, float(min_ttl) * 0.5))
            if self._reaper_stop.wait(timeout=wait_s):
                break
            try:
                self.sweep_idle()
            except Exception:
                pass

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
        field_profile: str = "legacy",
    ) -> dict[str, Any]:
        resp, raw_payload = self.get_pool(pool_name).call_with_payload(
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
                "fieldProfile": field_profile,
            },
            payload=jpeg_bytes,
        )
        bin_descs = resp.get("binaryDescriptors")
        if isinstance(bin_descs, list) and bin_descs and raw_payload:
            planes = unpack_planes_aligned(bin_descs, raw_payload)
            sub = resp.get("sub")
            if isinstance(sub, dict):
                sub.setdefault("_binaryPlanes", []).extend(planes)
        return resp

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

    def call_rpc_with_payload(
        self,
        pool_name: str,
        op: str,
        params: dict[str, Any] | None = None,
        *,
        payload: bytes = b"",
        timeout: float | None = None,
    ) -> tuple[dict[str, Any], bytes]:
        resp, out_payload = self.get_pool(pool_name).call_with_payload(
            op, params, payload=payload, timeout=timeout
        )
        if not resp.get("ok"):
            return {"ok": False, "error": str(resp.get("error") or f"Worker op '{op}' failed")}, b""
        result = resp.get("result")
        return (result if isinstance(result, dict) else {"ok": True, "result": result}), out_payload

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
        self._reaper_stop.set()
        self._reaper_thread.join(timeout=1.0)
        # Stop both worker pools concurrently so `--replace` teardown never adds serial latency
        threads = [
            threading.Thread(target=pool.stop, daemon=True, name=f"ml-stop-{name}")
            for name, pool in self.pools.items()
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=1.0)
