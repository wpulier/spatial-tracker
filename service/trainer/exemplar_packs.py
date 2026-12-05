"""Persistent multi-label visual exemplar packs per project.

Strictly lightweight (stdlib + numpy ONLY — zero torch/onnx/ultralytics imports) so the
`:8770` Hub parent can manage exemplar manifests, reference images, and active-pack pointers
without ever importing heavy ML libraries.

Directory layout under `<data_dir>/projects/<projectId>/exemplars/`:
  - `manifest.json`         : canonical item list (id, label, imageFile, bboxNorm, threshold, ...)
  - `ref_<id>.jpg` / `.png` : saved reference frames for each exemplar
  - `vpe_<weight_stem>.npz` : checkpoint-keyed visual prompt embedding cache, invalidated
                              automatically whenever `manifestHash` or YOLOE checkpoint changes.

Active pack pointer under `<data_dir>/active-exemplar-pack.json`:
  - Auto-hydrated by freshly spawned or idle-recycled `ml_worker.py` subprocesses.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import time
from typing import Any
import uuid

import numpy as np

DEFAULT_DATA_DIR = Path.home() / ".spatial-tracker"
ACTIVE_PACK_FILENAME = "active-exemplar-pack.json"

_SAFE_ID_RE = re.compile(r"[^a-z0-9_-]+")


def sanitize_slug(value: str, fallback: str = "studio") -> str:
    cleaned = _SAFE_ID_RE.sub("-", str(value or "").strip().lower()).strip("-_")
    return cleaned[:64] or fallback


def sanitize_weight_stem(weight_stem: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "_", str(weight_stem or "yoloe").strip()).strip("._-")
    return cleaned[:80] or "yoloe"


def resolve_data_dir(data_dir: Path | None = None) -> Path:
    return Path(data_dir).expanduser().resolve() if data_dir is not None else DEFAULT_DATA_DIR


def exemplar_pack_dir(project_id: str, data_dir: Path | None = None) -> Path:
    root = resolve_data_dir(data_dir)
    pid = sanitize_slug(project_id, "studio")
    target = (root / "projects" / pid / "exemplars").resolve()
    target.relative_to(root.resolve())
    return target


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}.{time.time_ns()}")
    tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, float(v)))


def normalize_bbox(bbox: dict[str, Any] | list[float] | tuple[float, ...]) -> dict[str, float]:
    """Normalizes either `{x,y,w,h}` or `[x1,y1,x2,y2]` into clamped `{x, y, w, h}` in `[0, 1]`."""
    if isinstance(bbox, (list, tuple)) and len(bbox) >= 4:
        x1 = _clamp01(float(bbox[0]))
        y1 = _clamp01(float(bbox[1]))
        x2 = _clamp01(float(bbox[2]))
        y2 = _clamp01(float(bbox[3]))
        x = min(x1, x2)
        y = min(y1, y2)
        w = max(0.01, min(1.0 - x, abs(x2 - x1)))
        h = max(0.01, min(1.0 - y, abs(y2 - y1)))
        return {"x": round(x, 4), "y": round(y, 4), "w": round(w, 4), "h": round(h, 4)}
    if isinstance(bbox, dict):
        x = _clamp01(float(bbox.get("x", 0.25)))
        y = _clamp01(float(bbox.get("y", 0.25)))
        w = max(0.01, min(1.0 - x, float(bbox.get("w", 0.25))))
        h = max(0.01, min(1.0 - y, float(bbox.get("h", 0.25))))
        return {"x": round(x, 4), "y": round(y, 4), "w": round(w, 4), "h": round(h, 4)}
    raise ValueError("Invalid bbox: expected {x, y, w, h} dict or [x1, y1, x2, y2] list")


def compute_pack_manifest_hash(items: list[dict[str, Any]]) -> str:
    """Deterministic SHA-256 hash over exemplar visual identity (id, label, imageFile, bboxNorm).

    Note: threshold tweaks intentionally do NOT alter the VPE hash because threshold filtering
    happens post-inference without re-encoding visual prompt embeddings!
    """
    canonical = [
        {
            "id": str(it.get("id") or ""),
            "label": str(it.get("label") or ""),
            "imageFile": str(it.get("imageFile") or ""),
            "bboxNorm": it.get("bboxNorm") or {},
        }
        for it in items
    ]
    raw = json.dumps(canonical, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:24]


def _load_manifest_raw(pack_dir: Path, project_id: str) -> dict[str, Any]:
    mpath = pack_dir / "manifest.json"
    if not mpath.is_file():
        return {
            "schemaVersion": 1,
            "projectId": sanitize_slug(project_id, "studio"),
            "updatedAtMs": 0,
            "items": [],
        }
    try:
        doc = json.loads(mpath.read_text(encoding="utf-8"))
        if isinstance(doc, dict) and isinstance(doc.get("items"), list):
            return doc
    except Exception:
        pass
    return {
        "schemaVersion": 1,
        "projectId": sanitize_slug(project_id, "studio"),
        "updatedAtMs": 0,
        "items": [],
    }


def invalidate_vpe_caches(project_id: str, data_dir: Path | None = None) -> int:
    pack_dir = exemplar_pack_dir(project_id, data_dir)
    if not pack_dir.is_dir():
        return 0
    removed = 0
    for f in pack_dir.glob("vpe_*.npz"):
        try:
            f.unlink()
            removed += 1
        except OSError:
            pass
    return removed


def vpe_cache_path(project_id: str, weight_stem: str, data_dir: Path | None = None) -> Path:
    pack_dir = exemplar_pack_dir(project_id, data_dir)
    return pack_dir / f"vpe_{sanitize_weight_stem(weight_stem)}.npz"


def load_cached_vpe(
    project_id: str,
    weight_stem: str,
    expected_manifest_hash: str,
    data_dir: Path | None = None,
) -> tuple[np.ndarray, list[str]] | None:
    """Loads a checkpoint-keyed `.npz` VPE cache if present and matching `expected_manifest_hash`."""
    path = vpe_cache_path(project_id, weight_stem, data_dir)
    if not path.is_file():
        return None
    try:
        with np.load(str(path), allow_pickle=False) as data:
            cached_hash = str(data["manifest_hash"].item()) if "manifest_hash" in data else ""
            cached_stem = str(data["weight_stem"].item()) if "weight_stem" in data else ""
            if cached_hash != expected_manifest_hash or cached_stem != sanitize_weight_stem(weight_stem):
                return None
            vpe = np.array(data["vpe"], dtype=np.float32)
            labels_json = str(data["labels_json"].item())
            labels = json.loads(labels_json)
            if not isinstance(labels, list) or not labels:
                return None
            return vpe, [str(x) for x in labels]
    except Exception:
        return None


def save_cached_vpe(
    project_id: str,
    weight_stem: str,
    manifest_hash: str,
    vpe_np: np.ndarray,
    labels: list[str],
    data_dir: Path | None = None,
) -> Path:
    """Atomically saves a checkpoint-keyed `.npz` VPE cache alongside the exemplar manifest."""
    path = vpe_cache_path(project_id, weight_stem, data_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    # Note: np.savez appends `.npz` if suffix isn't `.npz`, so keep `.npz` at the end of tmp name!
    tmp = path.parent / f".tmp_{os.getpid()}_{time.time_ns()}_{path.name}"
    np.savez(
        str(tmp),
        vpe=np.asarray(vpe_np, dtype=np.float32),
        labels_json=np.array(json.dumps([str(x) for x in labels]), dtype=np.str_),
        manifest_hash=np.array(str(manifest_hash), dtype=np.str_),
        weight_stem=np.array(sanitize_weight_stem(weight_stem), dtype=np.str_),
    )
    os.replace(tmp, path)
    return path


def get_active_exemplar_pack(data_dir: Path | None = None) -> dict[str, Any] | None:
    path = resolve_data_dir(data_dir) / ACTIVE_PACK_FILENAME
    if not path.is_file():
        return None
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(doc, dict) and doc.get("projectId"):
            return {
                "projectId": sanitize_slug(str(doc["projectId"]), "studio"),
                "engineId": str(doc.get("engineId") or "backend:yoloe-26"),
                "updatedAtMs": int(doc.get("updatedAtMs") or 0),
            }
    except Exception:
        pass
    return None


def set_active_exemplar_pack(
    project_id: str | None,
    *,
    engine_id: str = "backend:yoloe-26",
    data_dir: Path | None = None,
) -> dict[str, Any]:
    path = resolve_data_dir(data_dir) / ACTIVE_PACK_FILENAME
    now_ms = int(time.time() * 1000)
    payload: dict[str, Any] = {
        "projectId": sanitize_slug(project_id, "studio") if project_id else None,
        "engineId": str(engine_id or "backend:yoloe-26"),
        "updatedAtMs": now_ms,
    }
    _atomic_write_json(path, payload)
    return payload


def list_exemplars(project_id: str, data_dir: Path | None = None) -> dict[str, Any]:
    pid = sanitize_slug(project_id, "studio")
    pack_dir = exemplar_pack_dir(pid, data_dir)
    doc = _load_manifest_raw(pack_dir, pid)
    items = [it for it in doc.get("items", []) if isinstance(it, dict)]
    active_info = get_active_exemplar_pack(data_dir)
    is_active = bool(active_info and active_info.get("projectId") == pid and len(items) > 0)
    vpe_caches = sorted(p.name for p in pack_dir.glob("vpe_*.npz")) if pack_dir.is_dir() else []
    enriched = []
    for it in items:
        ex_id = str(it.get("id") or "")
        enriched.append(
            {
                **it,
                "imageUrl": f"/api/projects/{pid}/exemplars/{ex_id}/image",
            }
        )
    return {
        "ok": True,
        "projectId": pid,
        "packDir": str(pack_dir),
        "active": is_active,
        "activeEngineId": active_info.get("engineId") if is_active and active_info else None,
        "manifestHash": compute_pack_manifest_hash(items),
        "updatedAtMs": int(doc.get("updatedAtMs") or 0),
        "vpeCaches": vpe_caches,
        "items": enriched,
    }


def _detect_image_ext(image_bytes: bytes) -> str:
    if image_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    return ".jpg"


def add_exemplar(
    project_id: str,
    *,
    image_bytes: bytes,
    bbox_norm: dict[str, Any] | list[float],
    label: str,
    threshold: float = 0.30,
    source_clip_id: str | None = None,
    time_sec: float | None = None,
    data_dir: Path | None = None,
) -> dict[str, Any]:
    if not image_bytes or len(image_bytes) < 16:
        raise ValueError("Reference image bytes are empty or invalid")
    clean_label = str(label or "").strip()[:64]
    if not clean_label:
        raise ValueError("Exemplar label is required")

    pid = sanitize_slug(project_id, "studio")
    pack_dir = exemplar_pack_dir(pid, data_dir)
    pack_dir.mkdir(parents=True, exist_ok=True)
    doc = _load_manifest_raw(pack_dir, pid)
    items = [it for it in doc.get("items", []) if isinstance(it, dict)]

    norm_box = normalize_bbox(bbox_norm)
    eff_thresh = round(max(0.08, min(0.95, float(threshold))), 3)
    ex_id = f"ex-{uuid.uuid4().hex[:10]}"
    ext = _detect_image_ext(image_bytes)
    img_filename = f"ref_{ex_id}{ext}"
    img_path = (pack_dir / img_filename).resolve()
    img_path.relative_to(pack_dir.resolve())
    img_path.write_bytes(image_bytes)

    now_ms = int(time.time() * 1000)
    entry: dict[str, Any] = {
        "id": ex_id,
        "label": clean_label,
        "imageFile": img_filename,
        "bboxNorm": norm_box,
        "threshold": eff_thresh,
        "sourceClipId": str(source_clip_id).strip() if source_clip_id else None,
        "timeSec": round(float(time_sec), 3) if time_sec is not None else None,
        "createdAtMs": now_ms,
    }
    items.append(entry)
    doc["projectId"] = pid
    doc["updatedAtMs"] = now_ms
    doc["items"] = items
    _atomic_write_json(pack_dir / "manifest.json", doc)
    invalidate_vpe_caches(pid, data_dir)
    return {
        **entry,
        "imageUrl": f"/api/projects/{pid}/exemplars/{ex_id}/image",
        "manifestHash": compute_pack_manifest_hash(items),
    }


def update_exemplar(
    project_id: str,
    ex_id: str,
    *,
    label: str | None = None,
    threshold: float | None = None,
    data_dir: Path | None = None,
) -> dict[str, Any] | None:
    pid = sanitize_slug(project_id, "studio")
    pack_dir = exemplar_pack_dir(pid, data_dir)
    doc = _load_manifest_raw(pack_dir, pid)
    items = [it for it in doc.get("items", []) if isinstance(it, dict)]
    target = None
    label_changed = False
    for it in items:
        if str(it.get("id")) == ex_id:
            if label is not None:
                clean = str(label).strip()[:64]
                if clean and clean != it.get("label"):
                    it["label"] = clean
                    label_changed = True
            if threshold is not None:
                it["threshold"] = round(max(0.08, min(0.95, float(threshold))), 3)
            target = it
            break
    if target is None:
        return None
    doc["updatedAtMs"] = int(time.time() * 1000)
    doc["items"] = items
    _atomic_write_json(pack_dir / "manifest.json", doc)
    if label_changed:
        invalidate_vpe_caches(pid, data_dir)
    return {
        **target,
        "imageUrl": f"/api/projects/{pid}/exemplars/{ex_id}/image",
        "manifestHash": compute_pack_manifest_hash(items),
    }


def delete_exemplar(project_id: str, ex_id: str, data_dir: Path | None = None) -> bool:
    pid = sanitize_slug(project_id, "studio")
    pack_dir = exemplar_pack_dir(pid, data_dir)
    doc = _load_manifest_raw(pack_dir, pid)
    items = [it for it in doc.get("items", []) if isinstance(it, dict)]
    kept = []
    removed_item = None
    for it in items:
        if str(it.get("id")) == ex_id:
            removed_item = it
        else:
            kept.append(it)
    if removed_item is None:
        return False

    img_file = str(removed_item.get("imageFile") or "")
    if img_file:
        try:
            p = (pack_dir / img_file).resolve()
            p.relative_to(pack_dir.resolve())
            if p.is_file():
                p.unlink()
        except Exception:
            pass

    doc["updatedAtMs"] = int(time.time() * 1000)
    doc["items"] = kept
    _atomic_write_json(pack_dir / "manifest.json", doc)
    invalidate_vpe_caches(pid, data_dir)

    # Clear active pointer if this pack became empty while active
    active = get_active_exemplar_pack(data_dir)
    if active and active.get("projectId") == pid and not kept:
        set_active_exemplar_pack(None, data_dir=data_dir)
    return True


def get_exemplar_image_path(project_id: str, ex_id: str, data_dir: Path | None = None) -> Path | None:
    pid = sanitize_slug(project_id, "studio")
    pack_dir = exemplar_pack_dir(pid, data_dir)
    doc = _load_manifest_raw(pack_dir, pid)
    for it in doc.get("items", []):
        if isinstance(it, dict) and str(it.get("id")) == ex_id:
            img_file = str(it.get("imageFile") or "")
            if not img_file:
                return None
            p = (pack_dir / img_file).resolve()
            try:
                p.relative_to(pack_dir.resolve())
            except ValueError:
                return None
            return p if p.is_file() else None
    return None
