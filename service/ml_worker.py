#!/usr/bin/env python3
"""Isolated, multiplexed ML inference worker subprocess for Spatial Tracker Hub.

Spawned lazily by `MlWorkerSupervisor` (`service/router/ml_supervisor.py`) into two
strictly separated pools:
  - `--pool realtime`: fast/medium ONNX, MediaPipe Tasks, RTMLib, RVM, YOLOE, Depth ONNX, YAMNet
  - `--pool heavy`: MLX VLMs/STT/Grounding, PyTorch MPS metric depth, 3D HMR/SMPL-X, BiRefNet/Sapiens

Key invariants:
1. Calls `isolate_ipc_stdout()` BEFORE importing any ML libraries so stray C/Python
   stdout output from rtmlib/LiteRT/PyTorch/MLX redirects cleanly to stderr and NEVER
   corrupts the length-prefixed binary IPC stream.
2. Multiplexes concurrent requests over a `ThreadPoolExecutor` correlated by `reqId`
   (zero head-of-line blocking within a pool!).
3. Exits immediately on stdin EOF or SIGTERM so no orphaned child processes linger.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import signal
import sys
import threading
import time
from typing import Any

SERVICE_ROOT = Path(__file__).resolve().parent
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from router.field_codec import pack_planes_aligned
from router.ml_ipc import isolate_ipc_stdout, read_frame, write_frame


def main() -> int:
    # MUST isolate fd 1 BEFORE importing PerceptionRouter or any ML packages!
    ipc_out = isolate_ipc_stdout()
    ipc_in = sys.stdin.buffer

    parser = argparse.ArgumentParser(description="Spatial Tracker isolated ML worker")
    parser.add_argument("--pool", choices=("realtime", "heavy"), default="realtime")
    parser.add_argument("--max-workers", type=int, default=0)
    args = parser.parse_args()

    pool_name: str = args.pool
    max_workers = args.max_workers or (4 if pool_name == "realtime" else 2)

    from router.engine_router import PerceptionRouter
    from router.plugin_registry import InferContext

    router = PerceptionRouter(worker_mode="inproc")
    write_lock = threading.Lock()
    stop_event = threading.Event()

    def _send(header: dict[str, Any], payload: bytes = b"") -> None:
        with write_lock:
            try:
                write_frame(ipc_out, header, payload)
            except (BrokenPipeError, OSError):
                stop_event.set()

    def _handle_request(req: dict[str, Any], payload: bytes) -> None:
        req_id = req.get("reqId")
        op = str(req.get("op") or "")
        t0 = time.perf_counter()
        try:
            if op == "ping":
                _send({"reqId": req_id, "ok": True, "pool": pool_name, "pid": os.getpid()})
                return

            if op == "infer_plugin":
                engine_id = str(req.get("engineId") or "")
                plugin = router.registry.get(engine_id)
                if plugin is None or plugin.run is None:
                    _send({"reqId": req_id, "ok": False, "error": f"Unknown runnable plugin: {engine_id}"})
                    return
                if not plugin.is_available():
                    _send(
                        {
                            "reqId": req_id,
                            "ok": True,
                            "available": False,
                            "dtMs": None,
                            "reason": plugin.status_detail(False),
                            "sub": {"activeEngines": {}, "timingsMs": {}, "routingStatus": {}, "_auditMeta": {}},
                        }
                    )
                    return

                ctx = InferContext(
                    raw_jpeg=payload,
                    infer_jpeg=payload,
                    mirror_x=bool(req.get("mirrorX", True)),
                    edge_threshold=int(req.get("edgeThreshold", 44)),
                    dark_room_boost=bool(req.get("darkRoomBoost", False)),
                    open_vocab_prompts=list(req.get("openVocabPrompts") or []),
                    vlm_prompt=str(req.get("vlmPrompt") or ""),
                    routing_snap=dict(req.get("routingSnap") or {}),
                    req_tasks=set(req.get("reqTasks") or []),
                    model_params=dict(req.get("modelParams") or {}),
                    requested_signals=set(req.get("requestedSignals") or []),
                    field_profile=str(req.get("fieldProfile") or "legacy"),
                )
                sub: dict[str, Any] = {
                    "activeEngines": {},
                    "timingsMs": {},
                    "routingStatus": {},
                    "_auditMeta": {},
                }
                dt_ms = plugin.run(ctx, sub)
                img_dims: list[int] | None = None
                if ctx._bgr_image is not None:
                    img_dims = [int(ctx._bgr_image.shape[1]), int(ctx._bgr_image.shape[0])]
                raw_planes = sub.pop("_binaryPlanes", None)
                bin_descriptors: list[dict[str, Any]] = []
                bin_payload = b""
                if isinstance(raw_planes, list) and raw_planes:
                    bin_descriptors, bin_payload = pack_planes_aligned(raw_planes)
                _send(
                    {
                        "reqId": req_id,
                        "ok": True,
                        "available": True,
                        "dtMs": dt_ms,
                        "imageDims": img_dims,
                        "sub": sub,
                        **({"binaryDescriptors": bin_descriptors} if bin_descriptors else {}),
                    },
                    payload=bin_payload,
                )
                return

            if op == "query_vlm":
                res = router.query_vlm(
                    prompt=str(req.get("prompt") or ""),
                    jpeg_bytes=payload or None,
                    engine_id=req.get("engineId"),
                )
                _send({"reqId": req_id, "ok": True, "result": res})
                return

            if op == "query_grounding":
                res = router.query_grounding(
                    prompt=str(req.get("prompt") or ""),
                    jpeg_bytes=payload or None,
                    engine_id=req.get("engineId"),
                    mirror_x=req.get("mirrorX"),
                    click_point=req.get("clickPoint"),
                )
                _send({"reqId": req_id, "ok": True, "result": res})
                return

            if op == "set_object_exemplar":
                res = router.set_object_exemplar(
                    bbox=req.get("bbox"),
                    label=str(req.get("label") or "exemplar"),
                    clear=bool(req.get("clear", False)),
                    jpeg_bytes=payload or None,
                    engine_id=req.get("engineId"),
                    mirror_x=req.get("mirrorX"),
                )
                _send({"reqId": req_id, "ok": True, "result": res})
                return

            if op == "capture_scene3d":
                res = router.capture_scene3d(
                    jpeg_bytes=payload or None,
                    engine_id=req.get("engineId"),
                    mirror_x=req.get("mirrorX"),
                )
                _send({"reqId": req_id, "ok": True, "result": res})
                return

            if op == "export_scene3d_ply":
                res = router.export_scene3d_ply(
                    jpeg_bytes=payload or None,
                    mirror_x=req.get("mirrorX"),
                )
                _send({"reqId": req_id, "ok": True, "result": res})
                return

            if op == "transcribe_audio":
                res = router.transcribe_audio(dict(req.get("payload") or {}))
                _send({"reqId": req_id, "ok": True, "result": res})
                return

            if op == "update_audio":
                res = router.update_audio(dict(req.get("payload") or {}))
                _send({"reqId": req_id, "ok": True, "result": res})
                return

            if op == "preprocess_jpeg":
                out_bytes, pre_meta = router._run_preprocess_inproc(
                    payload,
                    engine_id=str(req.get("engineId") or "backend:zero-dce-plus"),
                    force_boost=bool(req.get("forceBoost", False)),
                    trigger_luma=req.get("triggerLuma"),
                    clahe_clip_limit=req.get("claheClipLimit"),
                    gamma_floor=req.get("gammaFloor"),
                    include_histogram=bool(req.get("includeHistogram", False)),
                )
                _send({"reqId": req_id, "ok": True, "result": {"ok": True, "meta": pre_meta}}, out_bytes)
                return

            if op == "unload_idle":
                active_ids = set(req.get("activeIds") or [])
                unloaded = router.registry.sweep_idle_runners(time.monotonic(), active_ids)
                _send({"reqId": req_id, "ok": True, "unloaded": unloaded})
                return

            if op == "sync_custom_models":
                dd = req.get("dataDir")
                res = router.sync_custom_models(Path(dd) if isinstance(dd, str) and dd else None)
                _send({"reqId": req_id, "ok": True, "result": res})
                return

            if op == "infer_custom_temporal":
                res = router.infer_custom_temporal(
                    str(req.get("modelId") or ""),
                    dict(req.get("frame") or {}),
                )
                _send({"reqId": req_id, "ok": True, "result": res})
                return

            if op == "infer_custom_detector":
                res = router.infer_custom_detector_onnx(
                    str(req.get("modelId") or ""),
                    payload,
                    mirror_x=bool(req.get("mirrorX", True)),
                    conf=req.get("conf"),
                    iou=req.get("iou"),
                    max_det=req.get("maxDet"),
                )
                _send({"reqId": req_id, "ok": True, "result": res})
                return

            if op == "load_exemplar_pack":
                dd = req.get("dataDir")
                res = router.load_exemplar_pack(
                    req.get("projectId"),
                    clear=bool(req.get("clear", False)),
                    engine_id=req.get("engineId"),
                    data_dir=Path(dd) if isinstance(dd, str) and dd else None,
                    persist_active=False,
                )
                _send({"reqId": req_id, "ok": True, "result": res})
                return

            if op == "test_crash":
                # Deterministic test hook used only by unit tests to verify supervisor crash recovery
                os._exit(139)

            if op == "test_sleep":
                delay_sec = max(0.0, min(5.0, float(req.get("delaySec") or 0.05)))
                time.sleep(delay_sec)
                _send(
                    {
                        "reqId": req_id,
                        "ok": True,
                        "pool": pool_name,
                        "pid": os.getpid(),
                        "elapsedMs": round((time.perf_counter() - t0) * 1000.0, 2),
                    }
                )
                return

            _send({"reqId": req_id, "ok": False, "error": f"Unknown worker op: {op}"})
        except Exception as exc:
            _send({"reqId": req_id, "ok": False, "error": f"{type(exc).__name__}: {exc}"})

    def _on_signal(_signum=None, _frame=None) -> None:
        stop_event.set()
        os._exit(0)

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)

    # Emit initial ready handshake immediately
    _send({"type": "ready", "pool": pool_name, "pid": os.getpid()})

    executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix=f"ml-{pool_name}")
    try:
        while not stop_event.is_set():
            try:
                frame = read_frame(ipc_in)
            except (EOFError, OSError):
                break
            if frame is None:
                break
            header, payload = frame
            if header.get("op") == "shutdown":
                _send({"reqId": header.get("reqId"), "ok": True})
                break
            executor.submit(_handle_request, header, payload)
    finally:
        stop_event.set()
        executor.shutdown(wait=False, cancel_futures=True)
        try:
            router.stop()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
