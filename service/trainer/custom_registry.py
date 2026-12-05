"""Persisted machine-local Custom ONNX Model Registry (`~/.spatial-tracker/custom-models.json`).

Strictly separated from `manifest/spatial-tracker-manifest.json` so `make manifest-check`
stays 100% machine-independent while BOTH the `:8770` Hub parent catalog AND any freshly
spawned (or post-`idleTtlSec` recycled) `ml_worker.py` subprocess auto-hydrate every
registered `custom-temporal:<id>` and `custom-detector:<id>` model.

Stdlib-only (zero heavy ML imports — safe in `:8770` Hub parent).
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import tempfile
import threading
import time
from typing import Any

MODEL_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._:-]{1,96}$")
_registry_lock = threading.Lock()


def resolve_data_dir(explicit: Path | None = None) -> Path:
    if explicit is not None:
        return explicit.expanduser().resolve()
    env = os.environ.get("SPATIAL_TRACKER_DATA_DIR", "").strip()
    if env:
        return Path(env).expanduser().resolve()
    return (Path.home() / ".spatial-tracker").resolve()


def custom_models_registry_path(data_dir: Path | None = None) -> Path:
    return resolve_data_dir(data_dir) / "custom-models.json"


def custom_models_artifacts_dir(data_dir: Path | None = None) -> Path:
    return resolve_data_dir(data_dir) / "custom-models"


def load_custom_models(data_dir: Path | None = None) -> list[dict[str, Any]]:
    path = custom_models_registry_path(data_dir)
    with _registry_lock:
        if not path.is_file():
            return []
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return []
    entries = raw.get("models") if isinstance(raw, dict) else raw
    if not isinstance(entries, list):
        return []
    out: list[dict[str, Any]] = []
    for item in entries:
        if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip():
            out.append(dict(item))
    return out


def save_custom_models(models: list[dict[str, Any]], data_dir: Path | None = None) -> None:
    path = custom_models_registry_path(data_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = {
        "schemaVersion": 1,
        "updatedAtMs": int(time.time() * 1000),
        "models": models,
    }
    tmp_path: Path | None = None
    with _registry_lock:
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=str(path.parent),
                prefix=".custom-models.",
                suffix=".tmp",
                delete=False,
            ) as tf:
                tf.write(json.dumps(doc, indent=2, ensure_ascii=False) + "\n")
                tf.flush()
                os.fsync(tf.fileno())
                tmp_path = Path(tf.name)
            os.replace(str(tmp_path), str(path))
            tmp_path = None
        finally:
            if tmp_path is not None:
                try:
                    tmp_path.unlink()
                except OSError:
                    pass


def upsert_custom_model(entry: dict[str, Any], data_dir: Path | None = None) -> dict[str, Any]:
    mid = str(entry.get("id") or "").strip().lower()
    if not MODEL_ID_RE.match(mid):
        raise ValueError(f"Invalid custom model id: {mid!r}")
    clean = dict(entry)
    clean["id"] = mid
    clean.setdefault("updatedAtMs", int(time.time() * 1000))
    cur = load_custom_models(data_dir)
    next_list = [m for m in cur if str(m.get("id") or "").lower() != mid]
    next_list.insert(0, clean)
    save_custom_models(next_list, data_dir)
    return clean


def get_custom_model(model_id: str, data_dir: Path | None = None) -> dict[str, Any] | None:
    mid = model_id.strip().lower()
    for m in load_custom_models(data_dir):
        if str(m.get("id") or "").lower() == mid:
            return m
    return None


def delete_custom_model(model_id: str, data_dir: Path | None = None) -> bool:
    import shutil

    mid = model_id.strip().lower()
    cur = load_custom_models(data_dir)
    removed = [m for m in cur if str(m.get("id") or "").lower() == mid]
    next_list = [m for m in cur if str(m.get("id") or "").lower() != mid]
    if len(next_list) == len(cur):
        return False
    save_custom_models(next_list, data_dir)
    # Purge artifact directory safely inside `<data_dir>/custom-models/` so deleted models leave zero orphans
    artifacts_root = custom_models_artifacts_dir(data_dir).resolve()
    for entry in removed:
        slug = str(entry.get("slug") or mid.split(":")[-1]).strip()
        if not slug or "/" in slug or "\\" in slug or ".." in slug:
            continue
        art_dir = (artifacts_root / slug).resolve()
        try:
            art_dir.relative_to(artifacts_root)
            if art_dir != artifacts_root and art_dir.is_dir():
                shutil.rmtree(art_dir, ignore_errors=True)
        except ValueError:
            pass
    return True
