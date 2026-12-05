"""Pluggable Python Backend Model Runner Registry for services/spatial-tracker.

Eliminates hardcoded if/elif dispatch inside `engine_router.py`:
- Every built-in and custom model registers a `ModelRunnerPlugin` with availability check,
  runner callable (or Apple Vision ANE batch task name), signature, and optional `unload()`.
- Batches all active Apple Vision ANE tasks into a single stdin/stdout IPC round-trip.
- Emits honest `routingStatus` per requested category (`verified` vs `unavailable`, ZERO silent swaps!).
- Supports runtime registration of external push models & custom categories via `POST /api/registry/register`.
- Sweeps idle heavy ONNX/MLX/YOLO runners after `idle_ttl_sec` (60s) + `gc.collect()`.
"""
from __future__ import annotations

from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
import gc
import threading
import time
from typing import Any, Callable


from router.hub_logs import get_hub_logs
from router.manifest_loader import (
    MANIFEST_LEGACY_ALIASES,
    get_dimension_support,
    get_worker_pool,
)


LEGACY_ENGINE_ALIASES: dict[str, str] = dict(MANIFEST_LEGACY_ALIASES)


@dataclass
class InferContext:
    raw_jpeg: bytes
    infer_jpeg: bytes
    mirror_x: bool
    edge_threshold: int
    dark_room_boost: bool
    open_vocab_prompts: list[str]
    vlm_prompt: str
    routing_snap: dict[str, dict[str, Any]]
    req_tasks: set[str]
    model_params: dict[str, dict[str, Any]] = field(default_factory=dict)
    requested_signals: set[str] = field(default_factory=set)
    field_profile: str = "legacy"
    _bgr_lock: threading.Lock = field(default_factory=threading.Lock, repr=False)
    _bgr_decoded: bool = field(default=False, repr=False)
    _bgr_image: Any = field(default=None, repr=False)
    _image_dims: tuple[int, int] | None = field(default=None, repr=False)
    # Stage-0 upstream operator isolation payloads (never leak bystander pixels into Hands/Face/Mocap!)
    operator_isolated_jpeg: bytes | None = field(default=None, repr=False)
    operator_isolated_bgr: Any = field(default=None, repr=False)
    operator_hands_crop_jpeg: bytes | None = field(default=None, repr=False)
    operator_hands_crop_bgr: Any = field(default=None, repr=False)
    operator_hands_crop_rect: tuple[float, float, float, float] | None = field(default=None, repr=False)
    operator_bbox_norm: dict[str, float] | None = field(default=None, repr=False)
    stage0_ane_done: set[str] = field(default_factory=set, repr=False)

    def params_for(self, engine_id: str, category: str = "") -> dict[str, Any]:
        out: dict[str, Any] = {}
        if category and isinstance(self.model_params.get(category), dict):
            out.update(self.model_params[category])
        if engine_id and isinstance(self.model_params.get(engine_id), dict):
            out.update(self.model_params[engine_id])
        return out

    def get_operator_bgr(self) -> Any:
        return self.operator_isolated_bgr if self.operator_isolated_bgr is not None else self.get_bgr()

    def get_operator_hands_bgr(self) -> Any:
        if self.operator_hands_crop_bgr is not None:
            return self.operator_hands_crop_bgr
        return self.get_operator_bgr()

    def get_bgr(self) -> Any:
        """Decodes & mirrors `infer_jpeg` ONCE per request across all parallel stack runners."""
        if self._bgr_decoded:
            return self._bgr_image
        with self._bgr_lock:
            if self._bgr_decoded:
                return self._bgr_image
            try:
                import cv2
                import numpy as np

                arr = np.frombuffer(self.infer_jpeg, dtype=np.uint8)
                img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
                if img is not None and self.mirror_x:
                    img = cv2.flip(img, 1)
                self._bgr_image = img
            except Exception:
                self._bgr_image = None
            self._bgr_decoded = True
            return self._bgr_image


@dataclass
class ModelRunnerPlugin:
    id: str
    category: str
    label: str
    short_label: str
    runtime: str
    runtime_tag: str
    lane: str
    tier: str
    notes: str
    backend_task: str
    signature: str
    is_available: Callable[[], bool]
    status_detail: Callable[[bool], str]
    ane_task: str | None = None
    location: str = "backend"
    download_key: str | None = None
    setup_cmd: str | None = None
    multi_subject: bool = False
    idle_ttl_sec: float = 60.0
    missing_weights: Callable[[], bool] | None = None
    run: Callable[[InferContext, dict[str, Any]], float | None] | None = None
    unload: Callable[[], None] | None = None
    extra_tasks: tuple[str, ...] = field(default_factory=tuple)
    dimension_support: dict[str, str] | None = None
    worker_pool: str | None = None


@dataclass
class ModelAuditStats:
    runs: int = 0
    non_empty_runs: int = 0
    errors: int = 0
    last_error: str | None = None
    last_ms: float | None = None
    last_detections: int | None = None
    applied_params: dict[str, Any] = field(default_factory=dict)
    ignored_params: list[str] = field(default_factory=list)
    latencies: deque[float] = field(default_factory=lambda: deque(maxlen=40))
    run_monos: deque[float] = field(default_factory=lambda: deque(maxlen=30))


def _count_detections(category: str, patch: dict[str, Any]) -> int:
    if category == "hands":
        return len(patch.get("hands") or [])
    if category == "face":
        faces = patch.get("faces") or ([] if not patch.get("face") else [patch["face"]])
        return len(faces)
    if category == "pose":
        poses = patch.get("poses") or ([] if not patch.get("pose") else [patch["pose"]])
        return len(poses)
    if category == "subjects":
        return len(patch.get("subjects") or [])
    if category == "depth":
        return 1 if patch.get("depth") else 0
    if category == "segmentation":
        return 1 if (patch.get("segmentation") or patch.get("instanceMasks") or patch.get("bodyParts")) else 0
    if category == "objects":
        objs = len(patch.get("objects") or [])
        fids = len(((patch.get("semantics") or {}).get("fiducials")) or [])
        return max(objs, fids)
    if category == "motion":
        pts = len(patch.get("trackedPoints") or [])
        return pts if pts > 0 else (1 if patch.get("motionFlow") else 0)
    if category == "geometry":
        lines = len(patch.get("lines") or [])
        return lines if lines > 0 else (1 if patch.get("edges") else 0)
    if category == "semantics":
        sem = patch.get("semantics") or {}
        ocr = len(sem.get("ocrBlocks") or [])
        return ocr if ocr > 0 else (1 if (sem.get("caption") or sem.get("vlmAnswer")) else 0)
    if category == "audio":
        aud = patch.get("audio") or {}
        return 1 if aud.get("vadActive") else 0
    if category == "preprocess":
        pre = patch.get("preprocess") or {}
        return 1 if pre.get("boostApplied") else 0
    if category == "acoustic":
        ac = patch.get("acoustic") or {}
        return len(ac.get("triggers") or []) + (1 if ac.get("transcript") else 0)
    if category == "affect":
        return 1 if patch.get("affect") else 0
    if category == "biometrics":
        bio = patch.get("biometrics") or {}
        return 1 if bio.get("ready") or bio.get("bpm") is not None else 0
    if category == "optics":
        op = patch.get("optics") or {}
        if not op:
            return 0
        return max(1, len(op.get("salientBoxes") or []))
    if category == "pointTrack":
        pt = patch.get("pointTrack") or {}
        return 1 if pt.get("active") else 0
    if category == "grounding":
        gr = patch.get("grounding") or {}
        return len(gr.get("points") or []) + len(gr.get("boxes") or [])
    if category == "scene3d":
        s3 = patch.get("scene3d") or {}
        return len(s3.get("points") or [])
    if category == "wildlifeDocs":
        wd = patch.get("wildlifeDocs") or {}
        return len(wd.get("animals") or []) + (1 if wd.get("documentQuad") else 0) + len(wd.get("paragraphs") or [])
    custom = (patch.get("customOutputs") or {}).get(category)
    return 1 if custom else 0


def merge_motion_flow_dicts(existing: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    """Merges dense optical flow (`vectors`, physics) with auxiliary ANE motion signals (`homographyDelta`, `trajectories`)."""
    existing_has_vectors = bool(existing.get("vectors"))
    incoming_has_vectors = bool(incoming.get("vectors"))
    aux_keys = ("homographyDelta", "trajectories", "divergence", "curl", "foe", "ttcSec")
    if incoming_has_vectors and not existing_has_vectors:
        merged = dict(existing)
        merged.update(incoming)
        for aux_k in aux_keys:
            if aux_k in existing and existing[aux_k] is not None and merged.get(aux_k) is None:
                merged[aux_k] = existing[aux_k]
        return merged
    if existing_has_vectors and not incoming_has_vectors:
        merged = dict(existing)
        for aux_k in aux_keys:
            if aux_k in incoming and incoming[aux_k] is not None:
                merged[aux_k] = incoming[aux_k]
        return merged
    merged = dict(existing)
    merged.update(incoming)
    for aux_k in aux_keys:
        if aux_k in existing and existing[aux_k] is not None and merged.get(aux_k) is None:
            merged[aux_k] = existing[aux_k]
    return merged


class BackendPluginRegistry:
    """Thread-safe registry for perception categories and executable backend model plugins."""

    def __init__(self, *, hydrate_from_manifest: bool = True) -> None:
        self._hydrate_from_manifest = bool(hydrate_from_manifest)
        self._lock = threading.Lock()
        self._plugins: dict[str, ModelRunnerPlugin] = {}
        self._plugin_order: list[str] = []
        self._custom_categories: dict[str, dict[str, Any]] = {}
        self._last_used: dict[str, float] = {}
        self._audit: dict[str, ModelAuditStats] = {}
        self._executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="spatial-runner")

    def record_direct_run(
        self,
        plugin_id: str,
        latency_ms: float | None,
        detections: int = 0,
        *,
        applied_params: dict[str, Any] | None = None,
        ignored_params: list[str] | None = None,
        error: str | None = None,
    ) -> None:
        """Records a lightweight, zero-log-spam execution telemetry sample for any plugin."""
        now_mono = time.monotonic()
        pid = self.resolve_id(plugin_id)
        with self._lock:
            st = self._audit.setdefault(pid, ModelAuditStats())
            st.runs += 1
            if detections > 0:
                st.non_empty_runs += 1
            st.last_detections = int(detections)
            st.run_monos.append(now_mono)
            if latency_ms is not None:
                st.last_ms = round(float(latency_ms), 2)
                st.latencies.append(float(latency_ms))
            if applied_params is not None:
                st.applied_params = dict(applied_params)
            if ignored_params is not None:
                st.ignored_params = list(ignored_params)
            if error:
                st.errors += 1
                st.last_error = str(error)[:240]
            elif error == "":
                st.last_error = None

    def build_audit_report(self) -> dict[str, Any]:
        """Returns a compact, scannable contract + performance report for all registered models."""
        with self._lock:
            ordered = [self._plugins[pid] for pid in self._plugin_order if pid in self._plugins]
            audit_snap = {k: v for k, v in self._audit.items()}
        models_out: list[dict[str, Any]] = []
        for p in ordered:
            avail = bool(p.is_available())
            st = audit_snap.get(p.id)
            p50_ms: float | None = None
            p95_ms: float | None = None
            eff_hz: float | None = None
            if st and st.latencies:
                sl = sorted(st.latencies)
                p50_ms = round(sl[len(sl) // 2], 1)
                p95_ms = round(sl[min(len(sl) - 1, int(len(sl) * 0.95))], 1)
            if st and len(st.run_monos) >= 2:
                span = st.run_monos[-1] - st.run_monos[0]
                if span > 0.05:
                    eff_hz = round((len(st.run_monos) - 1) / span, 1)
            models_out.append(
                {
                    "id": p.id,
                    "category": p.category,
                    "shortLabel": p.short_label,
                    "runtimeTag": p.runtime_tag,
                    "available": avail,
                    "runs": st.runs if st else 0,
                    "nonEmptyRuns": st.non_empty_runs if st else 0,
                    "errors": st.errors if st else 0,
                    "lastError": st.last_error if st else None,
                    "p50Ms": p50_ms,
                    "p95Ms": p95_ms,
                    "lastMs": st.last_ms if st else None,
                    "effectiveHz": eff_hz,
                    "lastDetections": st.last_detections if st else None,
                    "appliedParams": dict(st.applied_params) if st else {},
                    "ignoredParams": list(st.ignored_params) if st else [],
                    "contractOk": bool(avail and (st is None or st.errors == 0)),
                }
            )
        return {
            "ok": True,
            "generatedAtMs": int(time.time() * 1000),
            "models": models_out,
        }

    def register_category(self, category: dict[str, Any]) -> None:
        cid = str(category.get("id") or "").strip()
        if not cid:
            return
        with self._lock:
            self._custom_categories[cid] = {
                "id": cid,
                "name": str(category.get("name") or cid),
                "shortName": str(category.get("shortName") or category.get("name") or cid),
                "group": str(category.get("group") or "spatial"),
                "tagline": str(category.get("tagline") or f"Custom {cid} detector"),
                "builtIn": False,
            }

    def register_runner(self, plugin: ModelRunnerPlugin) -> None:
        if self._hydrate_from_manifest:
            if not plugin.worker_pool:
                plugin.worker_pool = get_worker_pool(
                    plugin.id,
                    plugin.runtime,
                    ane_task=plugin.ane_task,
                    lane=plugin.lane,
                )
            manifest_dims = get_dimension_support(plugin.id)
            if manifest_dims:
                merged_dims = dict(manifest_dims)
                if plugin.dimension_support:
                    merged_dims.update(plugin.dimension_support)
                plugin.dimension_support = merged_dims
        with self._lock:
            if plugin.id not in self._plugins:
                self._plugin_order.append(plugin.id)
            self._plugins[plugin.id] = plugin

    def unregister_runner(self, plugin_id: str) -> bool:
        """Removes a dynamically registered plugin (e.g. deleted custom ONNX model) from the live catalog."""
        pid = str(plugin_id or "").strip()
        with self._lock:
            removed = self._plugins.pop(pid, None)
            if pid in self._plugin_order:
                self._plugin_order.remove(pid)
            self._last_used.pop(pid, None)
            self._audit.pop(pid, None)
        if removed is not None and removed.unload is not None:
            try:
                removed.unload()
            except Exception:
                pass
        return removed is not None

    def register_external(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Handles `POST /api/registry/register` for dynamic custom models & categories."""
        cat = payload.get("category")
        if isinstance(cat, dict) and cat.get("id"):
            self.register_category(cat)

        model = payload.get("model")
        if not isinstance(model, dict) or not model.get("id") or not model.get("modality"):
            return {"ok": False, "error": "Registration requires model.id and model.modality"}

        mid = str(model["id"]).strip()
        mod = str(model["modality"]).strip()
        label = str(model.get("label") or mid)
        short = str(model.get("shortLabel") or label[:18])
        runtime = str(model.get("runtime") or "external-push")
        runtime_tag = str(model.get("runtimeTag") or "Push")
        lane = str(model.get("lane") or "medium-25hz")
        notes = str(model.get("notes") or f"External model pushing `{mod}` frames via POST /api/frame.")
        signature = str(model.get("signature") or "External push worker")

        plugin = ModelRunnerPlugin(
            id=mid,
            category=mod,
            label=label,
            short_label=short,
            runtime=runtime,
            runtime_tag=runtime_tag,
            lane=lane,
            tier="ready",
            notes=notes,
            backend_task=str(model.get("backendTask") or mod),
            signature=signature,
            location="external" if mid.startswith("external:") else "backend",
            is_available=lambda: True,
            status_detail=lambda _avail: "Registered external push worker (POST /api/frame)",
            run=None,
        )
        self.register_runner(plugin)
        return {"ok": True, "registeredId": mid, "category": mod}

    def resolve_id(self, engine_id: str) -> str:
        return LEGACY_ENGINE_ALIASES.get(engine_id, engine_id)

    def get(self, engine_id: str) -> ModelRunnerPlugin | None:
        resolved = self.resolve_id(engine_id)
        with self._lock:
            return self._plugins.get(resolved)

    def list_categories(self) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(c) for c in self._custom_categories.values()]

    def list_engines(
        self,
        routing: dict[str, dict[str, Any]],
        latency_fn: Callable[[str], tuple[float | None, float | None]],
    ) -> list[dict[str, Any]]:
        with self._lock:
            ordered = [self._plugins[pid] for pid in self._plugin_order if pid in self._plugins]
        out: list[dict[str, Any]] = []
        for p in ordered:
            avail = bool(p.is_available())
            miss_w = bool(p.missing_weights()) if p.missing_weights else False
            avg_ms, p95_ms = latency_fn(p.id)
            slot = routing.get(p.category) or {}
            primary_resolved = self.resolve_id(str(slot.get("primaryEngineId") or ""))
            is_active = bool(slot.get("enabled") and primary_resolved == p.id and avail)
            status = (
                "active"
                if is_active
                else "ready"
                if avail
                else "missing-weights"
                if miss_w
                else "needs-setup"
            )
            eff_tier = "ready" if avail else p.tier
            out.append(
                {
                    "id": p.id,
                    "modality": p.category,
                    "label": p.label,
                    "shortLabel": p.short_label,
                    "displayName": p.short_label,
                    "runtime": p.runtime,
                    "runtimeTag": p.runtime_tag,
                    "location": p.location,
                    "available": avail,
                    "status": status,
                    "statusDetail": p.status_detail(avail),
                    "tier": eff_tier,
                    "lane": p.lane,
                    "backendTask": p.backend_task,
                    "signature": p.signature,
                    "downloadKey": p.download_key,
                    "multiSubject": p.multi_subject,
                    "setupCommand": p.setup_cmd,
                    "avgLatencyMs": avg_ms,
                    "p95LatencyMs": p95_ms,
                    "fps": round(1000.0 / avg_ms, 1) if avg_ms and avg_ms > 0.1 else None,
                    "notes": p.notes,
                    **({"workerPool": p.worker_pool} if p.worker_pool else {}),
                    **({"dimensionSupport": dict(p.dimension_support)} if p.dimension_support else {}),
                }
            )
        return out

    def plugins_for_category(self, category: str) -> list[ModelRunnerPlugin]:
        with self._lock:
            return [self._plugins[pid] for pid in self._plugin_order if self._plugins[pid].category == category]

    def _matches_task(self, plugin: ModelRunnerPlugin, req_tasks: set[str], primary_for_cat: str) -> bool:
        generic_tasks = (
            "hands", "face", "pose", "depth", "geometry", "flow", "objects",
            "vlm", "preprocess", "seg", "segmentation", "optics", "pointtrack",
            "grounding", "scene3d", "wildlifedocs", "acoustic", "affect", "biometrics",
        )
        bt = plugin.backend_task.lower()
        cat = plugin.category.lower()
        if bt in req_tasks:
            if bt == cat or bt in generic_tasks:
                return primary_for_cat == plugin.id
            return True
        if cat in req_tasks and primary_for_cat == plugin.id:
            return True
        for extra in plugin.extra_tasks:
            ex = extra.lower()
            if ex in req_tasks and (primary_for_cat == plugin.id or (ex != cat and ex not in generic_tasks)):
                return True
        return False

    def dispatch_infer(
        self,
        ctx: InferContext,
        patch: dict[str, Any],
        apple_vision_batch_fn: Callable[[list[str], InferContext, dict[str, Any]], float | None],
        record_latency_fn: Callable[[str, float], None],
        worker_executor_fn: Callable[[ModelRunnerPlugin, InferContext], tuple[float | None, dict[str, Any]]] | None = None,
    ) -> None:
        now_mono = time.monotonic()
        routing_status: dict[str, dict[str, Any]] = patch.setdefault("routingStatus", {})

        with self._lock:
            ordered = [self._plugins[pid] for pid in self._plugin_order if pid in self._plugins]

        # Determine primary model per category (resolving legacy aliases cleanly)
        primary_by_cat: dict[str, str] = {}
        for cat, slot in ctx.routing_snap.items():
            raw_id = str(slot.get("primaryEngineId") or "")
            if raw_id:
                primary_by_cat[cat] = self.resolve_id(raw_id)

        # Select plugins to execute for this request (excluding preprocess which already ran on infer_jpeg)
        ane_plugins: list[ModelRunnerPlugin] = []
        run_plugins: list[ModelRunnerPlugin] = []
        unavailable_selected: list[tuple[ModelRunnerPlugin, str]] = []

        # Track categories explicitly requested via task names so we can report honest unavailability
        for p in ordered:
            if p.category == "preprocess" or p.category == "subjects" or p.category == "audio":
                continue
            primary_id = primary_by_cat.get(p.category, "")
            if not self._matches_task(p, ctx.req_tasks, primary_id):
                continue
            if not p.is_available():
                raw_req = str((ctx.routing_snap.get(p.category) or {}).get("primaryEngineId") or p.id)
                unavailable_selected.append((p, raw_req))
                continue
            if p.ane_task:
                if p.ane_task in ctx.stage0_ane_done:
                    continue
                ane_plugins.append(p)
            elif p.run is not None:
                run_plugins.append(p)

        # Report honest unavailability (ZERO silent fallback!)
        for p, raw_req in unavailable_selected:
            routing_status[p.category] = {
                "requestedModelId": raw_req,
                "actualModelId": None,
                "runtimeTag": p.runtime_tag,
                "state": "unavailable",
                "epoch": 0,
                "latencyMs": None,
                "reason": p.status_detail(False),
                "framesFromModel": 0,
                "signature": p.signature,
            }

        # Helper: merge an isolated runner sub-patch safely into the shared response patch
        def _merge_subpatch(target: dict[str, Any], sub: dict[str, Any]) -> None:
            for k, v in sub.items():
                if k in ("activeEngines", "timingsMs", "routingStatus", "customOutputs", "_auditMeta"):
                    if isinstance(v, dict):
                        target.setdefault(k, {}).update(v)
                elif k == "_binaryPlanes" and isinstance(v, list):
                    existing_bp = list(target.get("_binaryPlanes") or [])
                    existing_bp.extend(v)
                    target["_binaryPlanes"] = existing_bp
                elif k == "objects" and isinstance(v, list):
                    existing = list(target.get("objects") or [])
                    existing.extend(v)
                    target["objects"] = existing
                elif k == "semantics" and isinstance(v, dict):
                    sem = dict(target.get("semantics") or {})
                    if "fiducials" in v and "fiducials" in sem:
                        merged_fids = list(sem.get("fiducials") or []) + list(v.get("fiducials") or [])
                        sem.update(v)
                        sem["fiducials"] = merged_fids
                    else:
                        sem.update(v)
                    target["semantics"] = sem
                elif k == "motionFlow" and isinstance(v, dict):
                    existing_mf = target.get("motionFlow")
                    target["motionFlow"] = (
                        merge_motion_flow_dicts(existing_mf, v)
                        if isinstance(existing_mf, dict)
                        else dict(v)
                    )
                else:
                    target[k] = v

        def _exec_ane() -> dict[str, Any]:
            sub: dict[str, Any] = {"activeEngines": {}, "timingsMs": {}, "routingStatus": {}}
            ane_tasks: list[str] = []
            for p in ane_plugins:
                if p.ane_task and p.ane_task not in ane_tasks:
                    ane_tasks.append(p.ane_task)
            if "barcodes" in ctx.req_tasks or "apriltag" in ctx.req_tasks:
                if "barcodes" not in ane_tasks:
                    ane_tasks.append("barcodes")
            if "sceneTags" in ctx.requested_signals and "scene-classify" not in ane_tasks:
                ane_tasks.append("scene-classify")
            if "rectangles" in ctx.requested_signals and "rectangles" not in ane_tasks:
                ane_tasks.append("rectangles")
            if "contoursSvg" in ctx.requested_signals and "contours" not in ane_tasks:
                ane_tasks.append("contours")
            if "objectnessSaliency" in ctx.requested_signals and "objectness-saliency" not in ane_tasks:
                ane_tasks.append("objectness-saliency")
            if "homography" in ctx.requested_signals and "homography" not in ane_tasks:
                ane_tasks.append("homography")
            if "trajectories" in ctx.requested_signals and "trajectories" not in ane_tasks:
                ane_tasks.append("trajectories")
            if ("geometry" in ctx.req_tasks or "lines" in ctx.req_tasks) and "horizon" not in ane_tasks:
                if "contoursSvg" in ctx.requested_signals or "rectangles" in ctx.requested_signals:
                    ane_tasks.append("horizon")
            dt_ane = apple_vision_batch_fn(ane_tasks, ctx, sub)
            for p in ane_plugins:
                self._last_used[p.id] = now_mono
                actual = (sub.get("activeEngines") or {}).get(p.category)
                raw_req = str((ctx.routing_snap.get(p.category) or {}).get("primaryEngineId") or p.id)
                ane_meta = (sub.get("_auditMeta") or {}).get(p.category) or {}
                ane_failed = bool(ane_meta.get("aneFailed"))
                if (actual or dt_ane is not None) and not (ane_failed and not actual):
                    eff_actual = actual or p.id
                    eff_runtime_tag = str(ane_meta.get("runtimeTagOverride") or p.runtime_tag)
                    sub.setdefault("activeEngines", {}).setdefault(p.category, eff_actual)
                    if dt_ane is not None:
                        sub.setdefault("timingsMs", {}).setdefault(eff_actual, round(dt_ane, 2))
                    det_count = _count_detections(p.category, sub)
                    applied: dict[str, Any] = {"mirrorX": ctx.mirror_x}
                    p_params = ctx.params_for(p.id, p.category)
                    for k in ("maxHands", "ocrLevel", "ocrLangCorrection", "segQuality", "confThreshold"):
                        if k in p_params:
                            applied[k] = p_params[k]
                    fb_reason = ane_meta.get("fallbackReason")
                    self.record_direct_run(p.id, dt_ane, det_count, applied_params=applied, ignored_params=[], error="")
                    rs_entry: dict[str, Any] = {
                        "requestedModelId": raw_req,
                        "actualModelId": eff_actual,
                        "runtimeTag": eff_runtime_tag,
                        "state": "fallback" if fb_reason else "live",
                        "epoch": 0,
                        "latencyMs": round(dt_ane, 2) if dt_ane is not None else None,
                        "framesFromModel": 1,
                        "signature": p.signature,
                        "detectionsCount": det_count,
                        "appliedParams": applied,
                    }
                    if fb_reason:
                        rs_entry["reason"] = str(fb_reason)
                    sub["routingStatus"][p.category] = rs_entry
                else:
                    err_msg = str(ane_meta.get("lastError") or "Apple Vision ANE worker returned no frame")
                    self.record_direct_run(p.id, None, 0, error=err_msg)
                    sub["routingStatus"][p.category] = {
                        "requestedModelId": raw_req,
                        "actualModelId": None,
                        "runtimeTag": p.runtime_tag,
                        "state": "unavailable",
                        "epoch": 0,
                        "latencyMs": None,
                        "framesFromModel": 0,
                        "signature": p.signature,
                        "reason": err_msg,
                        "lastError": err_msg,
                    }
            return sub

        def _exec_plugin(p: ModelRunnerPlugin) -> dict[str, Any]:
            sub: dict[str, Any] = {"activeEngines": {}, "timingsMs": {}, "routingStatus": {}, "_auditMeta": {}}
            if p.run is None:
                return sub
            self._last_used[p.id] = now_mono
            raw_req = str((ctx.routing_snap.get(p.category) or {}).get("primaryEngineId") or p.id)
            try:
                if worker_executor_fn is not None and p.worker_pool in ("worker-onnx", "worker-heavy"):
                    dt_ms, remote_sub = worker_executor_fn(p, ctx)
                    if isinstance(remote_sub, dict):
                        _merge_subpatch(sub, remote_sub)
                else:
                    dt_ms = p.run(ctx, sub)
            except Exception as exc:
                err_msg = f"{type(exc).__name__}: {exc}"
                self.record_direct_run(p.id, None, 0, error=err_msg)
                get_hub_logs().record("error", "plugin", "plugin_error", f"{p.id}: {err_msg}")
                sub["routingStatus"][p.category] = {
                    "requestedModelId": raw_req,
                    "actualModelId": None,
                    "runtimeTag": p.runtime_tag,
                    "state": "unavailable",
                    "epoch": 0,
                    "latencyMs": None,
                    "framesFromModel": 0,
                    "signature": p.signature,
                    "reason": err_msg,
                    "lastError": err_msg,
                }
                return sub
            if dt_ms is not None:
                record_latency_fn(p.id, dt_ms)
                actual = (sub.get("activeEngines") or {}).get(p.category) or p.id
                det_count = _count_detections(p.category, sub)
                meta = (sub.get("_auditMeta") or {}).get(p.category) or {}
                applied = dict(meta.get("appliedParams") or {})
                ignored = list(meta.get("ignoredParams") or [])
                last_err = meta.get("lastError")
                self.record_direct_run(
                    p.id,
                    dt_ms,
                    det_count,
                    applied_params=applied,
                    ignored_params=ignored,
                    error=last_err if last_err else "",
                )
                rs_entry: dict[str, Any] = {
                    "requestedModelId": raw_req,
                    "actualModelId": actual,
                    "runtimeTag": p.runtime_tag,
                    "state": "live",
                    "epoch": 0,
                    "latencyMs": round(dt_ms, 2),
                    "framesFromModel": 1,
                    "signature": p.signature,
                    "detectionsCount": det_count,
                }
                if applied:
                    rs_entry["appliedParams"] = applied
                if ignored:
                    rs_entry["ignoredParams"] = ignored
                if last_err:
                    rs_entry["lastError"] = last_err
                sub["routingStatus"][p.category] = rs_entry
            elif p.category in sub["routingStatus"]:
                # Preserve explicit honest status emitted by async runners (e.g. MLX VLM state="warming")
                pass
            else:
                meta = (sub.get("_auditMeta") or {}).get(p.category) or {}
                reason = str(meta.get("lastError") or f"{p.short_label} returned no output (check weights/runtime)")
                self.record_direct_run(p.id, None, 0, error=reason)
                sub["routingStatus"][p.category] = {
                    "requestedModelId": raw_req,
                    "actualModelId": None,
                    "runtimeTag": p.runtime_tag,
                    "state": "unavailable",
                    "epoch": 0,
                    "latencyMs": None,
                    "framesFromModel": 0,
                    "signature": p.signature,
                    "reason": reason,
                    "lastError": reason,
                }
            return sub

        # Parallel multi-model stack dispatch: ANE + ONNX/MPS/OpenCV release GIL and execute concurrently!
        extra_ane_needed = bool(
            ctx.requested_signals.intersection(
                {"sceneTags", "rectangles", "contoursSvg", "objectnessSaliency", "homography", "trajectories"}
            )
        )
        run_ane = bool(ane_plugins or extra_ane_needed)
        total_units = (1 if run_ane else 0) + len(run_plugins)
        if total_units <= 1:
            if run_ane:
                _merge_subpatch(patch, _exec_ane())
            for p in run_plugins:
                _merge_subpatch(patch, _exec_plugin(p))
        else:
            # Warm the single shared BGR decode ONLY when at least one in-process plugin needs it
            needs_local_bgr = any(
                worker_executor_fn is None or p.worker_pool not in ("worker-onnx", "worker-heavy")
                for p in run_plugins
            )
            if needs_local_bgr:
                ctx.get_bgr()
            futures = []
            if run_ane:
                futures.append(self._executor.submit(_exec_ane))
            for p in run_plugins:
                futures.append(self._executor.submit(_exec_plugin, p))
            for fut in futures:
                try:
                    sub = fut.result(timeout=45.0)
                    _merge_subpatch(patch, sub)
                except Exception as exc:
                    get_hub_logs().record(
                        "error",
                        "router",
                        "parallel_future_error",
                        f"Parallel inference task failed: {type(exc).__name__}: {exc}",
                    )
        patch.pop("_auditMeta", None)

    def sweep_idle_runners(self, now_mono: float | None = None, active_ids: set[str] | None = None) -> list[str]:
        """Unloads heavy runners that have not been invoked for > `idle_ttl_sec` (default 60s)."""
        now = time.monotonic() if now_mono is None else now_mono
        active = active_ids or set()
        unloaded: list[str] = []
        with self._lock:
            items = list(self._plugins.items())
        for pid, plugin in items:
            if pid in active or plugin.unload is None:
                continue
            last = self._last_used.get(pid)
            if last is not None and (now - last) > plugin.idle_ttl_sec:
                try:
                    plugin.unload()
                    unloaded.append(pid)
                except Exception:
                    pass
                self._last_used.pop(pid, None)
        if unloaded:
            gc.collect()
        return unloaded
