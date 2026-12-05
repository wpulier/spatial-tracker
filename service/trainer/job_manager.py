"""Single-concurrency isolated subprocess manager for custom model training jobs.

Strictly stdlib-only (ZERO torch/onnx/ultralytics imports in the `:8770` Hub parent).
Broadcasts `trainer.started`, `trainer.progress`, `trainer.completed`, and `trainer.failed`
events over `:8771/?channel=control`, supports deterministic SIGTERM->SIGKILL cancellation,
and hot-syncs custom models into live `ml_worker.py` pools on completion.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, Callable
import uuid

SERVICE_ROOT = Path(__file__).resolve().parent.parent
WORKER_SCRIPT = SERVICE_ROOT / "trainer" / "worker.py"


class TrainerJobManager:
    def __init__(
        self,
        *,
        broadcast_cb: Callable[[dict[str, Any]], None] | None = None,
        on_models_changed_cb: Callable[[], None] | None = None,
        data_dir: Path | None = None,
        python_executable: str | None = None,
    ) -> None:
        self._broadcast_cb = broadcast_cb
        self._on_models_changed_cb = on_models_changed_cb
        self._data_dir = data_dir
        self._python = python_executable or sys.executable
        self._lock = threading.Lock()
        self._jobs: dict[str, dict[str, Any]] = {}
        self._active_job_id: str | None = None
        self._active_proc: subprocess.Popen[str] | None = None

    def _broadcast(self, event: dict[str, Any]) -> None:
        if self._broadcast_cb is not None:
            try:
                self._broadcast_cb(event)
            except Exception:
                pass

    def list_jobs(self) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(j) for j in reversed(list(self._jobs.values()))]

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            j = self._jobs.get(job_id)
            return dict(j) if j is not None else None

    def start_job(self, kind: str, spec: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            if self._active_job_id is not None:
                return {
                    "ok": False,
                    "status": 409,
                    "error": f"Training job '{self._active_job_id}' is already running (max 1 concurrent trainer)",
                    "activeJobId": self._active_job_id,
                }
            job_id = f"train-{kind}-{uuid.uuid4().hex[:8]}"
            now_ms = int(time.time() * 1000)
            job: dict[str, Any] = {
                "jobId": job_id,
                "kind": kind,
                "status": "running",
                "progress": 0.0,
                "epoch": 0,
                "totalEpochs": int(spec.get("epochs") or 25),
                "loss": None,
                "valF1": None,
                "valAcc": None,
                "projectId": spec.get("projectId"),
                "modelName": spec.get("modelName"),
                "startedAtMs": now_ms,
                "updatedAtMs": now_ms,
                "result": None,
                "error": None,
            }
            self._jobs[job_id] = job
            self._active_job_id = job_id

        job_payload = dict(spec)
        job_payload["jobId"] = job_id
        job_payload["kind"] = kind
        if self._data_dir is not None:
            job_payload["dataDir"] = str(self._data_dir)

        tf = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", prefix=f"st-{job_id}-", suffix=".json", delete=False)
        try:
            tf.write(json.dumps(job_payload))
            tf.flush()
            spec_path = Path(tf.name)
        finally:
            tf.close()

        env = dict(os.environ)
        env["PYTHONUNBUFFERED"] = "1"
        if self._data_dir is not None:
            env["SPATIAL_TRACKER_DATA_DIR"] = str(self._data_dir)

        try:
            proc = subprocess.Popen(
                [self._python, str(WORKER_SCRIPT), "--job-file", str(spec_path)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
                env=env,
            )
        except Exception as exc:
            try:
                spec_path.unlink(missing_ok=True)
            except OSError:
                pass
            with self._lock:
                j = self._jobs.get(job_id)
                if j is not None:
                    j["status"] = "failed"
                    j["error"] = f"Failed to spawn trainer worker: {exc}"
                    j["updatedAtMs"] = int(time.time() * 1000)
                if self._active_job_id == job_id:
                    self._active_job_id = None
                    self._active_proc = None
            return {"ok": False, "status": 500, "error": f"Failed to spawn trainer worker: {exc}"}

        cancel_immediately = False
        with self._lock:
            j = self._jobs.get(job_id)
            if j is not None and j["status"] == "cancelled":
                cancel_immediately = True
            else:
                self._active_proc = proc

        if cancel_immediately:
            try:
                proc.terminate()
                proc.wait(timeout=2.0)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
            try:
                spec_path.unlink(missing_ok=True)
            except OSError:
                pass
            with self._lock:
                if self._active_job_id == job_id:
                    self._active_job_id = None
                    self._active_proc = None
            return {"ok": True, "status": 200, "job": dict(self._jobs[job_id])}

        self._broadcast(
            {
                "type": "trainer.started",
                "jobId": job_id,
                "kind": kind,
                "projectId": spec.get("projectId"),
                "modelName": spec.get("modelName"),
                "updatedAtMs": now_ms,
            }
        )

        threading.Thread(
            target=self._watch_worker,
            args=(job_id, proc, spec_path),
            daemon=True,
            name=f"trainer-watch-{job_id}",
        ).start()

        return {"ok": True, "status": 202, "job": dict(job)}

    def _watch_worker(self, job_id: str, proc: subprocess.Popen[str], spec_path: Path) -> None:
        final_event_seen = False
        stderr_chunks: list[str] = []

        # Drain stderr concurrently so verbose PyTorch/MPS/Ultralytics logs >64 KB can never deadlock the pipe!
        def _drain_stderr() -> None:
            if proc.stderr is None:
                return
            try:
                for line in proc.stderr:
                    stderr_chunks.append(line)
                    if len(stderr_chunks) > 120:
                        del stderr_chunks[:60]
            except Exception:
                pass

        stderr_thread = threading.Thread(target=_drain_stderr, daemon=True, name=f"trainer-stderr-{job_id}")
        stderr_thread.start()
        try:
            if proc.stdout is not None:
                for raw_line in proc.stdout:
                    line = raw_line.strip()
                    if not line:
                        continue
                    try:
                        msg = json.loads(line)
                    except ValueError:
                        continue
                    if not isinstance(msg, dict):
                        continue
                    ev = msg.get("event")
                    now_ms = int(time.time() * 1000)
                    if ev == "progress":
                        with self._lock:
                            j = self._jobs.get(job_id)
                            if j is not None and j["status"] == "running":
                                j["epoch"] = msg.get("epoch", j["epoch"])
                                j["totalEpochs"] = msg.get("totalEpochs", msg.get("epochs", j["totalEpochs"]))
                                j["progress"] = msg.get("progress", j["progress"])
                                if "phase" in msg:
                                    j["phase"] = msg.get("phase")
                                j["loss"] = msg.get("loss")
                                j["valF1"] = msg.get("valF1")
                                j["valAcc"] = msg.get("valAcc", msg.get("accuracy"))
                                j["updatedAtMs"] = now_ms
                        self._broadcast(
                            {
                                "type": "trainer.progress",
                                "jobId": job_id,
                                "phase": msg.get("phase"),
                                "epoch": msg.get("epoch"),
                                "totalEpochs": msg.get("totalEpochs", msg.get("epochs")),
                                "progress": msg.get("progress"),
                                "loss": msg.get("loss"),
                                "valF1": msg.get("valF1"),
                                "valAcc": msg.get("valAcc", msg.get("accuracy")),
                                "updatedAtMs": now_ms,
                            }
                        )
                    elif ev == "completed":
                        final_event_seen = True
                        result = msg.get("result")
                        should_emit = False
                        with self._lock:
                            j = self._jobs.get(job_id)
                            if j is not None and j["status"] != "cancelled":
                                j["status"] = "completed"
                                j["progress"] = 1.0
                                j["result"] = result
                                j["updatedAtMs"] = now_ms
                                should_emit = True
                        if should_emit:
                            if self._on_models_changed_cb is not None:
                                try:
                                    self._on_models_changed_cb()
                                except Exception:
                                    pass
                            self._broadcast(
                                {
                                    "type": "trainer.completed",
                                    "jobId": job_id,
                                    "result": result,
                                    "updatedAtMs": now_ms,
                                }
                            )
                    elif ev == "failed":
                        final_event_seen = True
                        err = str(msg.get("error") or "Training failed")
                        should_emit = False
                        with self._lock:
                            j = self._jobs.get(job_id)
                            if j is not None and j["status"] != "cancelled":
                                j["status"] = "failed"
                                j["error"] = err
                                j["updatedAtMs"] = now_ms
                                should_emit = True
                        if should_emit:
                            self._broadcast(
                                {
                                    "type": "trainer.failed",
                                    "jobId": job_id,
                                    "error": err,
                                    "updatedAtMs": now_ms,
                                }
                            )

            rc = proc.wait(timeout=5.0)
            stderr_thread.join(timeout=1.5)
            stderr_tail = "".join(stderr_chunks)[-800:]
            if not final_event_seen:
                now_ms = int(time.time() * 1000)
                with self._lock:
                    j = self._jobs.get(job_id)
                    if j is not None and j["status"] == "running":
                        j["status"] = "failed"
                        j["error"] = stderr_tail.strip() or f"Trainer worker exited with code {rc}"
                        j["updatedAtMs"] = now_ms
                        err_msg = j["error"]
                    else:
                        err_msg = None
                if err_msg:
                    self._broadcast(
                        {
                            "type": "trainer.failed",
                            "jobId": job_id,
                            "error": err_msg,
                            "updatedAtMs": now_ms,
                        }
                    )
        finally:
            for stream in (proc.stdout, proc.stderr):
                if stream is not None:
                    try:
                        stream.close()
                    except Exception:
                        pass
            try:
                spec_path.unlink(missing_ok=True)
            except OSError:
                pass
            with self._lock:
                if self._active_job_id == job_id:
                    self._active_job_id = None
                    self._active_proc = None

    def cancel_job(self, job_id: str) -> dict[str, Any]:
        with self._lock:
            j = self._jobs.get(job_id)
            if j is None:
                return {"ok": False, "status": 404, "error": f"Unknown jobId: {job_id}"}
            if j["status"] != "running":
                return {"ok": True, "status": 200, "job": dict(j)}
            j["status"] = "cancelled"
            j["error"] = "Cancelled by user"
            j["updatedAtMs"] = int(time.time() * 1000)
            proc = self._active_proc if self._active_job_id == job_id else None
            if proc is None:
                return {"ok": True, "status": 200, "job": dict(j)}

        try:
            proc.send_signal(signal.SIGTERM)
            try:
                proc.wait(timeout=2.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2.0)
        except Exception:
            pass

        self._broadcast(
            {
                "type": "trainer.failed",
                "jobId": job_id,
                "error": "Cancelled by user",
                "cancelled": True,
                "updatedAtMs": int(time.time() * 1000),
            }
        )
        return {"ok": True, "status": 200, "job": self.get_job(job_id)}

    def stop(self) -> None:
        with self._lock:
            jid = self._active_job_id
        if jid is not None:
            self.cancel_job(jid)
