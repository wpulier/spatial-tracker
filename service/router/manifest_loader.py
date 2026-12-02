"""Single-source-of-truth loader for `manifest/spatial-tracker-manifest.json`.

Provides canonical modalities, legacy engine aliases, model dimension support,
download key validation, and Phase 4 worker-pool routing metadata shared across
Python (`service/`) and TypeScript (`src/core/generated-manifest.ts`).
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
MANIFEST_PATH = REPO_ROOT / "manifest" / "spatial-tracker-manifest.json"

VALID_WORKER_POOLS = ("ane", "inproc-fast", "worker-onnx", "worker-heavy")

# Explicit heavy-model overrides (PyTorch MPS, MLX, slow 3D mesh/HMR/VLM/STT/SAM models)
HEAVY_POOL_MODEL_IDS: frozenset[str] = frozenset(
    {
        "backend:da2-metric-indoor",
        "backend:apple-sharp-splat",
        "backend:vggt-3d",
        "backend:wilor-mini",
        "backend:hamba",
        "backend:pear-smplx",
        "backend:nlf-s",
        "backend:sat-hmr",
        "backend:birefnet-lite",
        "backend:sapiens-parts",
        "backend:cotracker3",
        "backend:yoloe-26m",
    }
)

_FALLBACK_MODALITIES: tuple[str, ...] = (
    "hands",
    "face",
    "pose",
    "subjects",
    "segmentation",
    "depth",
    "objects",
    "motion",
    "geometry",
    "semantics",
    "audio",
    "preprocess",
    "acoustic",
    "affect",
    "biometrics",
    "optics",
    "pointTrack",
    "grounding",
    "scene3d",
    "wildlifeDocs",
)

_FALLBACK_LEGACY_ALIASES: dict[str, str] = {
    "backend:video-depth-anything": "backend:depth-anything-v2-onnx",
}


def classify_worker_pool(
    model_id: str,
    runtime: str,
    ane_task: str | None = None,
    lane: str = "medium-25hz",
) -> str:
    """Deterministically maps a backend model descriptor to its execution pool."""
    if ane_task:
        return "ane"
    rt = (runtime or "").strip().lower()
    if rt in ("apple-vision-ane", "coreml-ane"):
        return "ane"
    if rt in ("opencv", "python", "external", "external-push"):
        return "inproc-fast"
    if rt in ("mlx", "pytorch-mps", "pytorch", "torch") or model_id in HEAVY_POOL_MODEL_IDS:
        return "worker-heavy"
    if rt in ("onnx", "coreml-ep"):
        return "worker-onnx"
    return "worker-heavy" if lane in ("slow-3hz", "on-demand") else "worker-onnx"


def _load_manifest_raw() -> dict[str, Any]:
    if not MANIFEST_PATH.is_file():
        return {}
    try:
        data = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


_MANIFEST_CACHE: dict[str, Any] = _load_manifest_raw()


def reload_manifest() -> dict[str, Any]:
    global _MANIFEST_CACHE, MANIFEST_VERSION, MANIFEST_MODALITIES, MANIFEST_LEGACY_ALIASES
    global MANIFEST_MODELS_BY_ID, MANIFEST_DOWNLOAD_KEYS
    _MANIFEST_CACHE = _load_manifest_raw()
    MANIFEST_VERSION = int(_MANIFEST_CACHE.get("version") or 1)
    mods = _MANIFEST_CACHE.get("modalities")
    MANIFEST_MODALITIES = tuple(mods) if isinstance(mods, list) and mods else _FALLBACK_MODALITIES
    aliases = _MANIFEST_CACHE.get("legacyEngineAliases")
    MANIFEST_LEGACY_ALIASES = (
        {str(k): str(v) for k, v in aliases.items()}
        if isinstance(aliases, dict) and aliases
        else dict(_FALLBACK_LEGACY_ALIASES)
    )
    models = _MANIFEST_CACHE.get("backendModels")
    MANIFEST_MODELS_BY_ID = (
        {str(m["id"]): dict(m) for m in models if isinstance(m, dict) and m.get("id")}
        if isinstance(models, list)
        else {}
    )
    dl_keys = _MANIFEST_CACHE.get("downloadKeys")
    MANIFEST_DOWNLOAD_KEYS = dict(dl_keys) if isinstance(dl_keys, dict) else {}
    return _MANIFEST_CACHE


MANIFEST_VERSION: int = 1
MANIFEST_MODALITIES: tuple[str, ...] = _FALLBACK_MODALITIES
MANIFEST_LEGACY_ALIASES: dict[str, str] = dict(_FALLBACK_LEGACY_ALIASES)
MANIFEST_MODELS_BY_ID: dict[str, dict[str, Any]] = {}
MANIFEST_DOWNLOAD_KEYS: dict[str, dict[str, Any]] = {}
reload_manifest()


def get_manifest() -> dict[str, Any]:
    return _MANIFEST_CACHE


def get_model_manifest(model_id: str) -> dict[str, Any] | None:
    resolved = MANIFEST_LEGACY_ALIASES.get(model_id, model_id)
    return MANIFEST_MODELS_BY_ID.get(resolved)


def get_worker_pool(
    model_id: str,
    runtime: str = "",
    ane_task: str | None = None,
    lane: str = "medium-25hz",
) -> str:
    entry = get_model_manifest(model_id)
    if entry and entry.get("workerPool") in VALID_WORKER_POOLS:
        return str(entry["workerPool"])
    return classify_worker_pool(model_id, runtime, ane_task=ane_task, lane=lane)


def get_dimension_support(model_id: str) -> dict[str, str] | None:
    entry = get_model_manifest(model_id)
    if not entry:
        return None
    ds = entry.get("dimensionSupport")
    if isinstance(ds, dict) and ds:
        return {str(k): str(v) for k, v in ds.items()}
    return None


def validate_registry_parity(
    registry: Any,
    download_catalog: dict[str, dict[str, Any]],
) -> list[str]:
    """Returns a list of parity errors between live `BackendPluginRegistry`, `fetch_models.CATALOG`,
    and `manifest/spatial-tracker-manifest.json`. Empty list means 100% parity."""
    errors: list[str] = []
    manifest = reload_manifest()
    if not manifest:
        return [f"Missing manifest file at {MANIFEST_PATH}"]

    manifest_models = MANIFEST_MODELS_BY_ID
    manifest_modalities = set(MANIFEST_MODALITIES)

    with registry._lock:
        live_plugins = [registry._plugins[pid] for pid in registry._plugin_order if pid in registry._plugins]

    live_ids = {p.id for p in live_plugins}
    manifest_ids = set(manifest_models.keys())

    missing_in_manifest = sorted(live_ids - manifest_ids)
    extra_in_manifest = sorted(manifest_ids - live_ids)
    if missing_in_manifest:
        errors.append(f"Live plugins missing from manifest: {missing_in_manifest}")
    if extra_in_manifest:
        errors.append(f"Stale models in manifest not registered in Python: {extra_in_manifest}")

    for p in live_plugins:
        if p.category not in manifest_modalities:
            errors.append(f"Plugin {p.id} has unknown category {p.category!r}")
        if p.download_key and p.download_key not in download_catalog:
            errors.append(f"Plugin {p.id} references missing download_key {p.download_key!r}")
        m = manifest_models.get(p.id)
        if not m:
            continue
        for field_name, live_val, man_val in (
            ("category", p.category, m.get("category")),
            ("runtime", p.runtime, m.get("runtime")),
            ("lane", p.lane, m.get("lane")),
            ("backendTask", p.backend_task, m.get("backendTask")),
            ("aneTask", p.ane_task, m.get("aneTask")),
            ("downloadKey", p.download_key, m.get("downloadKey")),
            ("workerPool", p.worker_pool, m.get("workerPool")),
        ):
            if live_val != man_val:
                errors.append(f"Plugin {p.id} field {field_name} drift: live={live_val!r} vs manifest={man_val!r}")

    dl_live_keys = set(download_catalog.keys())
    dl_manifest_keys = set(MANIFEST_DOWNLOAD_KEYS.keys())
    if dl_live_keys != dl_manifest_keys:
        errors.append(
            f"downloadKeys drift: missing={sorted(dl_live_keys - dl_manifest_keys)}, "
            f"extra={sorted(dl_manifest_keys - dl_live_keys)}"
        )

    return errors
