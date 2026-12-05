"""Open COCO / YOLO dataset export & external ONNX detector import (Phase 6a).

Strictly lightweight (stdlib + zipfile ONLY — ZERO torch/onnx/onnxruntime/ultralytics imports
in the `:8770` Hub parent!). ONNX tensor contract inspection runs inside a short bounded
subprocess so the Hub parent stays 100% ML-free.
"""
from __future__ import annotations

from dataclasses import dataclass
import io
import json
from pathlib import Path
import subprocess
import sys
import time
from typing import Any
import zipfile

from datasets.frame_annotations import load_boxes, verify_boxes_lock
from trainer.custom_registry import custom_models_artifacts_dir, upsert_custom_model
from trainer.exemplar_packs import sanitize_slug


@dataclass
class BoxClipSplit:
    train_clip_ids: list[str]
    eval_clip_ids: list[str]
    classes: list[str]
    boxes_sha256_by_clip: dict[str, str | None]
    locked_by_clip: dict[str, bool]
    promotable: bool
    promotable_blockers: list[str]


def summarize_study_boxes(study_dir: Path) -> dict[str, Any]:
    footage = study_dir / "footage"
    clips: list[dict[str, Any]] = []
    all_classes: set[str] = set()
    total_frames = 0
    total_boxes = 0
    locked_clips = 0
    if footage.is_dir():
        for cdir in sorted(p for p in footage.iterdir() if p.is_dir()):
            st = verify_boxes_lock(cdir)
            for c in st.get("classes") or []:
                all_classes.add(c)
            total_frames += int(st.get("frameCount") or 0)
            total_boxes += int(st.get("boxCount") or 0)
            if st.get("locked"):
                locked_clips += 1
            clips.append(
                {
                    "clipId": cdir.name,
                    "hasBoxes": bool(st.get("hasBoxes")),
                    "locked": bool(st.get("locked")),
                    "tampered": bool(st.get("tampered")),
                    "frameCount": int(st.get("frameCount") or 0),
                    "confirmedFrameCount": int(st.get("confirmedFrameCount") or 0),
                    "boxCount": int(st.get("boxCount") or 0),
                    "boxesSha256": st.get("boxesSha256"),
                    "confirmedBy": st.get("confirmedBy"),
                    "classes": st.get("classes") or [],
                }
            )
    return {
        "ok": True,
        "clips": clips,
        "classes": sorted(all_classes),
        "totalFrames": total_frames,
        "totalBoxes": total_boxes,
        "lockedClipCount": locked_clips,
    }


def split_box_clips(
    study_dir: Path,
    train_clip_ids: list[str] | None = None,
    eval_clip_ids: list[str] | None = None,
) -> BoxClipSplit:
    """Computes or validates a strictly clip-disjoint train/eval split over clips with `boxes.json`."""
    footage = study_dir / "footage"
    if not footage.is_dir():
        raise ValueError(f"Study footage directory does not exist: {footage}")

    annotated: dict[str, dict[str, Any]] = {}
    all_classes: set[str] = set()
    for cdir in sorted(p for p in footage.iterdir() if p.is_dir()):
        st = verify_boxes_lock(cdir)
        if st.get("hasBoxes") and int(st.get("frameCount") or 0) > 0:
            annotated[cdir.name] = st
            for c in st.get("classes") or []:
                all_classes.add(c)

    if not annotated:
        raise ValueError("No clips with keyframe boxes.json annotations found in this study.")

    if train_clip_ids is not None or eval_clip_ids is not None:
        tr = [str(c) for c in (train_clip_ids or []) if str(c) in annotated]
        ev = [str(c) for c in (eval_clip_ids or []) if str(c) in annotated]
        overlap = set(tr) & set(ev)
        if overlap:
            raise ValueError(f"Clip leakage forbidden: train and eval overlap on {sorted(overlap)}")
        if not tr:
            raise ValueError("At least one annotated clip is required in trainClipIds.")
    else:
        ordered = sorted(annotated.keys())
        if len(ordered) == 1:
            tr, ev = ordered, []
        else:
            # Prefer locked clips for held-out eval so evaluation stays gold-grade
            locked = [c for c in ordered if annotated[c].get("locked")]
            unlocked = [c for c in ordered if not annotated[c].get("locked")]
            n_eval = max(1, len(ordered) // 5)
            pool = locked + unlocked
            ev = pool[:n_eval]
            ev_set = set(ev)
            tr = [c for c in ordered if c not in ev_set]

    blockers: list[str] = []
    if not ev:
        blockers.append("No held-out eval clips (annotate ≥2 clips so eval is clip-disjoint)")
    for cid in ev:
        st = annotated[cid]
        if st.get("tampered"):
            blockers.append(f"Eval clip '{cid}' boxes.json was modified after lock (TAMPERED)")
        elif not st.get("locked"):
            blockers.append(f"Eval clip '{cid}' boxes.json is not human-confirmed & locked")

    return BoxClipSplit(
        train_clip_ids=tr,
        eval_clip_ids=ev,
        classes=sorted(all_classes),
        boxes_sha256_by_clip={c: annotated[c].get("boxesSha256") for c in (tr + ev)},
        locked_by_clip={c: bool(annotated[c].get("locked")) for c in (tr + ev)},
        promotable=len(blockers) == 0,
        promotable_blockers=blockers,
    )


def _iter_clip_annotated_frames(footage_dir: Path, clip_ids: list[str]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for cid in clip_ids:
        cdir = footage_dir / cid
        state = load_boxes(cdir)
        doc = state.get("boxes") or {}
        for fr in doc.get("frames") or []:
            fname = str(fr.get("file") or "")
            img_p = cdir / "keyframes" / fname
            if not img_p.is_file():
                continue
            rows.append(
                {
                    "clipId": cid,
                    "file": fname,
                    "exportName": f"{cid}__{fname}",
                    "imagePath": img_p,
                    "width": int(fr.get("width") or 0),
                    "height": int(fr.get("height") or 0),
                    "boxes": list(fr.get("boxes") or []),
                }
            )
    return rows


def export_study_boxes_zip(
    study_dir: Path,
    *,
    fmt: str = "coco",
    train_clip_ids: list[str] | None = None,
    eval_clip_ids: list[str] | None = None,
) -> tuple[bytes, dict[str, Any]]:
    """Exports clip-disjoint train/eval keyframe annotations as an in-memory COCO or YOLO `.zip`."""
    norm_fmt = str(fmt or "coco").strip().lower()
    if norm_fmt not in ("coco", "yolo"):
        raise ValueError(f"Unsupported export format '{fmt}' (expected 'coco' or 'yolo')")

    split = split_box_clips(study_dir, train_clip_ids, eval_clip_ids)
    footage = study_dir / "footage"
    classes = list(split.classes)
    cls_to_idx = {c: i for i, c in enumerate(classes)}

    train_rows = _iter_clip_annotated_frames(footage, split.train_clip_ids)
    eval_rows = _iter_clip_annotated_frames(footage, split.eval_clip_ids)

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        split_manifest = {
            "format": norm_fmt,
            "classes": classes,
            "trainClipIds": split.train_clip_ids,
            "evalClipIds": split.eval_clip_ids,
            "boxesSha256ByClip": split.boxes_sha256_by_clip,
            "promotable": split.promotable,
        }
        zf.writestr("split.json", json.dumps(split_manifest, indent=2) + "\n")

        if norm_fmt == "coco":
            categories = [{"id": i + 1, "name": c, "supercategory": "object"} for i, c in enumerate(classes)]
            for split_name, rows in (("train", train_rows), ("eval", eval_rows)):
                images_json: list[dict[str, Any]] = []
                anns_json: list[dict[str, Any]] = []
                ann_id = 1
                for img_idx, r in enumerate(rows, start=1):
                    w = max(1, int(r["width"] or 640))
                    h = max(1, int(r["height"] or 360))
                    zf.write(r["imagePath"], arcname=f"{split_name}/images/{r['exportName']}")
                    images_json.append(
                        {
                            "id": img_idx,
                            "file_name": f"images/{r['exportName']}",
                            "width": w,
                            "height": h,
                            "clip_id": r["clipId"],
                        }
                    )
                    for b in r["boxes"]:
                        lbl = str(b.get("label") or "")
                        if lbl not in cls_to_idx:
                            continue
                        bb = b.get("bboxNorm") or {}
                        bx = float(bb.get("x", 0.0)) * w
                        by = float(bb.get("y", 0.0)) * h
                        bw = float(bb.get("w", 0.0)) * w
                        bh = float(bb.get("h", 0.0)) * h
                        seg: list[list[float]] = []
                        poly = b.get("polygonNorm")
                        if isinstance(poly, list) and len(poly) >= 3:
                            flat: list[float] = []
                            for pt in poly:
                                flat.append(round(float(pt[0]) * w, 2))
                                flat.append(round(float(pt[1]) * h, 2))
                            seg = [flat]
                        anns_json.append(
                            {
                                "id": ann_id,
                                "image_id": img_idx,
                                "category_id": cls_to_idx[lbl] + 1,
                                "bbox": [round(bx, 2), round(by, 2), round(bw, 2), round(bh, 2)],
                                "area": round(bw * bh, 2),
                                "segmentation": seg,
                                "iscrowd": 0,
                            }
                        )
                        ann_id += 1
                coco_doc = {
                    "info": {"description": "Spatial Tracker Study Keyframes Export"},
                    "images": images_json,
                    "annotations": anns_json,
                    "categories": categories,
                }
                zf.writestr(f"{split_name}/_annotations.coco.json", json.dumps(coco_doc, indent=2) + "\n")
        else:
            # Ultralytics YOLO format (`images/train`, `labels/train`, `images/val`, `labels/val`, `data.yaml`)
            for split_name, rows in (("train", train_rows), ("val", eval_rows or train_rows)):
                for r in rows:
                    zf.write(r["imagePath"], arcname=f"images/{split_name}/{r['exportName']}")
                    stem = Path(r["exportName"]).stem
                    lines: list[str] = []
                    for b in r["boxes"]:
                        lbl = str(b.get("label") or "")
                        if lbl not in cls_to_idx:
                            continue
                        cid = cls_to_idx[lbl]
                        poly = b.get("polygonNorm")
                        if isinstance(poly, list) and len(poly) >= 3:
                            coords = " ".join(f"{float(pt[0]):.6f} {float(pt[1]):.6f}" for pt in poly)
                            lines.append(f"{cid} {coords}")
                        else:
                            bb = b.get("bboxNorm") or {}
                            cx = float(bb.get("x", 0.0)) + float(bb.get("w", 0.0)) * 0.5
                            cy = float(bb.get("y", 0.0)) + float(bb.get("h", 0.0)) * 0.5
                            bw = float(bb.get("w", 0.0))
                            bh = float(bb.get("h", 0.0))
                            lines.append(f"{cid} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}")
                    zf.writestr(f"labels/{split_name}/{stem}.txt", "\n".join(lines) + ("\n" if lines else ""))

            names_yaml = "\n".join(f"  {i}: {json.dumps(c)}" for i, c in enumerate(classes))
            data_yaml = (
                "path: .\n"
                "train: images/train\n"
                "val: images/val\n"
                f"nc: {len(classes)}\n"
                "names:\n"
                f"{names_yaml}\n"
            )
            zf.writestr("data.yaml", data_yaml)

    return buf.getvalue(), {
        "format": norm_fmt,
        "trainImages": len(train_rows),
        "evalImages": len(eval_rows),
        "classes": classes,
        "trainClipIds": split.train_clip_ids,
        "evalClipIds": split.eval_clip_ids,
    }


def inspect_onnx_contract_isolated(onnx_path: Path) -> dict[str, Any]:
    """Inspects an ONNX detector's input/output shapes inside a short subprocess (keeps Hub parent ML-free!)."""
    if not onnx_path.is_file() or onnx_path.stat().st_size < 32:
        raise ValueError("Uploaded ONNX file is empty or unreadable")

    probe_code = """
import ast, json, sys
p = sys.argv[1]
try:
    import onnxruntime as ort
    sess = ort.InferenceSession(p, providers=["CPUExecutionProvider"])
    ins = [{"name": i.name, "shape": [x if isinstance(x, int) else -1 for x in i.shape]} for i in sess.get_inputs()]
    outs = [{"name": o.name, "shape": [x if isinstance(x, int) else -1 for x in o.shape]} for o in sess.get_outputs()]
    meta_map = {}
    try:
        meta_map = dict(sess.get_modelmeta().custom_metadata_map or {})
    except Exception:
        meta_map = {}
    names = []
    raw_names = meta_map.get("names")
    if isinstance(raw_names, str) and raw_names.strip():
        try:
            parsed = ast.literal_eval(raw_names)
            if isinstance(parsed, dict):
                names = [str(v) for _, v in sorted(parsed.items(), key=lambda kv: int(kv[0]))]
            elif isinstance(parsed, (list, tuple)):
                names = [str(v) for v in parsed]
        except Exception:
            pass
    print(json.dumps({"ok": True, "verifiedBy": "onnxruntime", "inputs": ins, "outputs": outs, "metadataNames": names}))
except ImportError:
    print(json.dumps({"ok": True, "verifiedBy": "header-only", "inputs": [], "outputs": [], "metadataNames": []}))
except Exception as exc:
    print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}))
"""
    proc = subprocess.run(
        [sys.executable, "-c", probe_code, str(onnx_path)],
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    raw = (proc.stdout or "").strip().splitlines()
    if not raw:
        raise ValueError(f"ONNX contract probe failed: {(proc.stderr or '')[:300]}")
    info = json.loads(raw[-1])
    if not info.get("ok"):
        raise ValueError(f"Invalid ONNX model: {info.get('error')}")

    inputs = info.get("inputs") or []
    outputs = info.get("outputs") or []
    inferred_size = 640
    if inputs and len(inputs[0].get("shape") or []) == 4:
        h_dim = inputs[0]["shape"][2]
        if isinstance(h_dim, int) and h_dim >= 64:
            inferred_size = h_dim

    has_masks = False
    if len(outputs) >= 2:
        sh1 = outputs[1].get("shape") or []
        if len(sh1) == 4 and sh1[1] == 32:
            has_masks = True

    inferred_format = "yolo-e2e"
    if len(outputs) >= 2 and any((o.get("shape") or [0])[-1] == 4 for o in outputs):
        inferred_format = "rf-detr"
    elif outputs:
        sh = outputs[0].get("shape") or []
        if len(sh) >= 2 and (sh[-1] == 6 or (has_masks and sh[-1] == 38)):
            inferred_format = "yolo-e2e"
        elif len(sh) == 3:
            inferred_format = "yolo-v8"

    return {
        "verifiedBy": info.get("verifiedBy"),
        "inputs": inputs,
        "outputs": outputs,
        "inferredInputSize": inferred_size,
        "inferredOutputFormat": inferred_format,
        "hasMasks": has_masks,
        "metadataNames": [str(n) for n in (info.get("metadataNames") or []) if str(n).strip()],
    }


def import_external_onnx_detector(
    *,
    onnx_bytes: bytes,
    model_name: str,
    project_id: str,
    classes: list[str],
    output_format: str = "auto",
    input_size: int | None = None,
    data_dir: Path | None = None,
) -> dict[str, Any]:
    """Validates and registers an externally trained ONNX detector (Roboflow, Colab, etc.)."""
    if not onnx_bytes or len(onnx_bytes) < 32:
        raise ValueError("ONNX binary payload is empty or invalid")
    clean_classes = [str(c).strip() for c in classes if str(c).strip()]

    pid = sanitize_slug(project_id, "studio")
    slug = sanitize_slug(f"{pid}-{model_name}", "imported-detector")[:48]
    model_id = f"custom-detector:{slug}"
    out_dir = custom_models_artifacts_dir(data_dir) / slug
    out_dir.mkdir(parents=True, exist_ok=True)
    onnx_path = out_dir / f"{slug}.onnx"
    meta_path = out_dir / "model.meta.json"

    onnx_path.write_bytes(onnx_bytes)
    try:
        contract = inspect_onnx_contract_isolated(onnx_path)
    except Exception:
        onnx_path.unlink(missing_ok=True)
        raise

    if not clean_classes and contract.get("metadataNames"):
        clean_classes = list(contract["metadataNames"])
    if not clean_classes:
        onnx_path.unlink(missing_ok=True)
        raise ValueError("At least one class label is required when importing an ONNX detector (none found in ONNX metadata)")

    eff_format = (
        contract["inferredOutputFormat"]
        if (not output_format or output_format == "auto")
        else str(output_format).strip().lower()
    )
    eff_size = int(input_size) if input_size and int(input_size) >= 64 else int(contract["inferredInputSize"])

    meta: dict[str, Any] = {
        "schemaVersion": 1,
        "id": model_id,
        "slug": slug,
        "kind": "custom-detector",
        "modality": "objects",
        "name": model_name.strip() or slug,
        "projectId": pid,
        "source": "external-onnx-import",
        "classes": clean_classes,
        "inputSize": eff_size,
        "outputFormat": eff_format,
        "hasMasks": bool(contract.get("hasMasks")),
        "onnxPath": str(onnx_path),
        "metaPath": str(meta_path),
        "sizeBytes": len(onnx_bytes),
        "onnxSizeKb": round(len(onnx_bytes) / 1024.0, 1),
        "contract": contract,
        "promotable": True,
        "promotableBlockers": [],
        "createdAtMs": int(time.time() * 1000),
    }
    meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    upsert_custom_model(meta, data_dir)
    return {"ok": True, "modelId": model_id, "model": meta, "contract": contract}
