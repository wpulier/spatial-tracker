"""Gear 1 Local Temporal Gesture / Behavior Classifier Trainer (PyTorch 1D-TCN -> ONNX).

Executes ONLY inside isolated `service/trainer/worker.py` subprocesses (NEVER imported
in the `:8770` Hub parent!). Exports `<200 KB` ONNX with `dynamo=False` (zero extra pip
packages required beyond existing `torch` + `onnx` in `.venv-tracker`) so the exact same
model runs in `realtime` Hub workers AND standalone browsers (`onnxruntime-web`).
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import time
from typing import Any, Callable

import numpy as np
import torch
import torch.nn as nn

from datasets.runs import add_run
from datasets.studies import append_log, utc_now
from trainer.custom_registry import custom_models_artifacts_dir, upsert_custom_model
from trainer.dataset_split import validate_clip_split
from trainer.tape_reader import load_clip_sequence
from trainer.temporal_features import (
    TEMPORAL_FEATURE_DIMS,
    TemporalFeatureState,
    extract_temporal_frame_features,
)


class DepthwiseSeparableTCNBlock(nn.Module):
    def __init__(self, channels: int, kernel_size: int = 3, dilation: int = 1, dropout: float = 0.15) -> None:
        super().__init__()
        pad = (kernel_size - 1) * dilation // 2
        self.dw = nn.Conv1d(
            channels,
            channels,
            kernel_size=kernel_size,
            padding=pad,
            dilation=dilation,
            groups=channels,
        )
        self.pw = nn.Conv1d(channels, channels, kernel_size=1)
        self.norm = nn.BatchNorm1d(channels)
        self.act = nn.GELU()
        self.drop = nn.Dropout(dropout)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out = self.dw(x)
        out = self.pw(out)
        out = self.norm(out)
        out = self.act(out)
        out = self.drop(out)
        return x + out


class CompactTemporalTCN(nn.Module):
    """~35K-param Depthwise-Separable 1D-TCN: `[B, D, T]` -> `[B, num_classes]` logits."""

    def __init__(self, in_dim: int, num_classes: int, hidden: int = 48) -> None:
        super().__init__()
        self.stem = nn.Sequential(
            nn.Conv1d(in_dim, hidden, kernel_size=1),
            nn.BatchNorm1d(hidden),
            nn.GELU(),
        )
        self.block1 = DepthwiseSeparableTCNBlock(hidden, kernel_size=3, dilation=1, dropout=0.12)
        self.block2 = DepthwiseSeparableTCNBlock(hidden, kernel_size=3, dilation=2, dropout=0.12)
        self.block3 = DepthwiseSeparableTCNBlock(hidden, kernel_size=3, dilation=4, dropout=0.12)
        self.head = nn.Linear(hidden, num_classes)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.stem(x)
        h = self.block1(h)
        h = self.block2(h)
        h = self.block3(h)
        pooled = h.mean(dim=-1)
        return self.head(pooled)


def _load_timeline_doc(clip_dir: Path) -> dict[str, Any] | None:
    for name in ("timeline.json", "gesture_timeline.json"):
        p = clip_dir / name
        if p.is_file():
            try:
                raw = json.loads(p.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    return raw
            except Exception:
                pass
    return None


def _timeline_label_at_time(timeline_doc: dict[str, Any], t_sec: float) -> str | None:
    """Reads per-frame/segment class name from `timeline.json` (`segments`/`frames`/`events`)."""
    for key in ("segments", "windows"):
        items = timeline_doc.get(key)
        if isinstance(items, list):
            for seg in items:
                if not isinstance(seg, dict):
                    continue
                ws = seg.get("startSec", seg.get("start"))
                we = seg.get("endSec", seg.get("end"))
                lbl = str(seg.get("kind") or seg.get("label") or seg.get("class") or seg.get("gesture") or "").strip()
                if lbl and isinstance(ws, (int, float)) and isinstance(we, (int, float)) and ws <= t_sec <= we:
                    return lbl
    t_frames = timeline_doc.get("frames")
    if isinstance(t_frames, list) and t_frames:
        best_lbl: str | None = None
        best_dt = 0.08
        for item in t_frames:
            if not isinstance(item, dict):
                continue
            ft = item.get("videoTimeSec", item.get("t"))
            if not isinstance(ft, (int, float)):
                continue
            dt = abs(float(ft) - t_sec)
            if dt <= best_dt:
                lbl = str(item.get("label") or item.get("kind") or item.get("gesture") or "").strip()
                if lbl:
                    best_dt = dt
                    best_lbl = lbl
        return best_lbl
    return None


def _label_frames_for_clip(
    clip_dir: Path,
    frames: list[dict[str, Any]],
    class_to_idx: dict[str, int],
) -> tuple[list[int], list[bool]]:
    """Assigns per-frame class labels from `events.json` or fallback `timeline.json` (respecting `usable` range)."""
    ev_path = clip_dir / "events.json"
    doc: dict[str, Any] = {}
    if ev_path.is_file():
        try:
            raw = json.loads(ev_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                doc = raw
        except Exception:
            doc = {}
    timeline_doc = None if doc else _load_timeline_doc(clip_dir)

    windows = doc.get("windows") if isinstance(doc.get("windows"), list) else []
    usable = doc.get("usable") if isinstance(doc.get("usable"), dict) else None
    u_start = float(usable.get("startSec")) if usable and isinstance(usable.get("startSec"), (int, float)) else None
    u_end = float(usable.get("endSec")) if usable and isinstance(usable.get("endSec"), (int, float)) else None

    labels: list[int] = []
    usable_mask: list[bool] = []
    for idx, fr in enumerate(frames):
        t = fr.get("videoTimeSec")
        t_sec = float(t) if isinstance(t, (int, float)) and math.isfinite(float(t)) else idx / 30.0
        in_usable = True
        if u_start is not None and t_sec < u_start:
            in_usable = False
        if u_end is not None and t_sec > u_end:
            in_usable = False
        usable_mask.append(in_usable)

        lbl_idx = 0  # idle / background
        if windows:
            for w in windows:
                if not isinstance(w, dict):
                    continue
                kind = str(w.get("kind") or "").strip()
                if kind not in class_to_idx:
                    continue
                ws = w.get("startSec")
                we = w.get("endSec")
                if isinstance(ws, (int, float)) and isinstance(we, (int, float)) and ws <= t_sec <= we:
                    lbl_idx = class_to_idx[kind]
                    break
        elif timeline_doc is not None:
            tl_lbl = _timeline_label_at_time(timeline_doc, t_sec)
            if tl_lbl and tl_lbl in class_to_idx:
                lbl_idx = class_to_idx[tl_lbl]
        labels.append(lbl_idx)
    return labels, usable_mask


def _collect_classes(clip_dirs: list[Path], explicit_classes: list[str] | None = None) -> list[str]:
    if explicit_classes:
        cleaned = [str(c).strip() for c in explicit_classes if str(c).strip() and str(c).strip() != "idle"]
        return ["idle", *dict.fromkeys(cleaned)]
    found: list[str] = []
    for cdir in clip_dirs:
        ev_path = cdir / "events.json"
        if ev_path.is_file():
            try:
                doc = json.loads(ev_path.read_text(encoding="utf-8"))
            except Exception:
                doc = None
            for w in (doc.get("windows") or []) if isinstance(doc, dict) else []:
                if isinstance(w, dict):
                    k = str(w.get("kind") or "").strip()
                    if k and k != "idle" and k not in found:
                        found.append(k)
            continue
        tl = _load_timeline_doc(cdir)
        if tl is not None:
            for key in ("segments", "windows", "frames"):
                for item in (tl.get(key) or []) if isinstance(tl.get(key), list) else []:
                    if isinstance(item, dict):
                        k = str(item.get("kind") or item.get("label") or item.get("class") or item.get("gesture") or "").strip()
                        if k and k != "idle" and k not in found:
                            found.append(k)
    return ["idle", *found]


def _build_windows_for_clip(
    clip_dir: Path,
    profile: str,
    window_size: int,
    stride: int,
    class_to_idx: dict[str, int],
) -> tuple[np.ndarray, np.ndarray, list[float]]:
    frames = load_clip_sequence(clip_dir)
    dim = TEMPORAL_FEATURE_DIMS[profile]
    if not frames:
        return np.zeros((0, dim, window_size), dtype=np.float32), np.zeros((0,), dtype=np.int64), []

    state = TemporalFeatureState()
    feat_rows = np.stack(
        [extract_temporal_frame_features(fr, profile, state) for fr in frames],
        axis=0,
    )  # [N, D]
    frame_labels, usable_mask = _label_frames_for_clip(clip_dir, frames, class_to_idx)

    xs: list[np.ndarray] = []
    ys: list[int] = []
    ts: list[float] = []
    n = len(frames)
    if n < window_size:
        pad = np.repeat(feat_rows[-1:, :], window_size - n, axis=0)
        feat_rows = np.concatenate([feat_rows, pad], axis=0)
        frame_labels = frame_labels + [frame_labels[-1]] * (window_size - n)
        usable_mask = usable_mask + [usable_mask[-1]] * (window_size - n)
        n = window_size

    step = max(1, stride)
    for end_idx in range(window_size - 1, n, step):
        if not usable_mask[end_idx]:
            continue
        start_idx = end_idx - window_size + 1
        win = feat_rows[start_idx : end_idx + 1].T  # [D, T]
        xs.append(win)
        ys.append(frame_labels[end_idx])
        fr = frames[min(end_idx, len(frames) - 1)]
        vt = fr.get("videoTimeSec")
        ts.append(float(vt) if isinstance(vt, (int, float)) else end_idx / 30.0)

    if not xs:
        return np.zeros((0, dim, window_size), dtype=np.float32), np.zeros((0,), dtype=np.int64), []
    return np.stack(xs, axis=0).astype(np.float32), np.array(ys, dtype=np.int64), ts


def _macro_f1(y_true: np.ndarray, y_pred: np.ndarray, num_classes: int) -> tuple[float, dict[str, dict[str, float]]]:
    f1s: list[float] = []
    per_class: dict[str, dict[str, float]] = {}
    for c in range(num_classes):
        tp = int(np.sum((y_true == c) & (y_pred == c)))
        fp = int(np.sum((y_true != c) & (y_pred == c)))
        fn = int(np.sum((y_true == c) & (y_pred != c)))
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        support = int(np.sum(y_true == c))
        per_class[str(c)] = {
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1": round(f1, 4),
            "support": support,
        }
        if support > 0:
            f1s.append(f1)
    return (float(np.mean(f1s)) if f1s else 0.0), per_class


def train_temporal_model(
    *,
    study_dir: Path,
    model_name: str,
    project_id: str,
    feature_profile: str = "hand-v1",
    train_clip_ids: list[str] | None = None,
    eval_clip_ids: list[str] | None = None,
    classes: list[str] | None = None,
    window_size: int = 24,
    stride: int = 2,
    epochs: int = 25,
    batch_size: int = 32,
    learning_rate: float = 2.5e-3,
    data_dir: Path | None = None,
    progress_cb: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    if feature_profile not in TEMPORAL_FEATURE_DIMS:
        raise ValueError(f"Unsupported feature_profile: {feature_profile}")

    footage_dir = study_dir / "footage"
    split = validate_clip_split(footage_dir, train_clip_ids, eval_clip_ids)
    all_classes = _collect_classes([*split.train_dirs, *split.eval_dirs], classes)
    if len(all_classes) < 2:
        raise ValueError("Need at least 1 labeled event class in events.json (in addition to idle)")
    class_to_idx = {c: i for i, c in enumerate(all_classes)}

    train_xs, train_ys = [], []
    for cdir in split.train_dirs:
        x, y, _ = _build_windows_for_clip(cdir, feature_profile, window_size, stride, class_to_idx)
        if len(x) > 0:
            train_xs.append(x)
            train_ys.append(y)
    if not train_xs:
        raise ValueError("No training windows could be extracted from train clips (missing engine_tape / live_trace)")

    X_train = np.concatenate(train_xs, axis=0)  # [N, D, T]
    y_train = np.concatenate(train_ys, axis=0)  # [N]

    eval_by_clip: list[tuple[Path, np.ndarray, np.ndarray, list[float]]] = []
    eval_xs, eval_ys = [], []
    for cdir in split.eval_dirs:
        x, y, ts = _build_windows_for_clip(cdir, feature_profile, window_size, stride, class_to_idx)
        if len(x) > 0:
            eval_by_clip.append((cdir, x, y, ts))
            eval_xs.append(x)
            eval_ys.append(y)

    X_eval = np.concatenate(eval_xs, axis=0) if eval_xs else np.zeros((0, X_train.shape[1], window_size), dtype=np.float32)
    y_eval = np.concatenate(eval_ys, axis=0) if eval_ys else np.zeros((0,), dtype=np.int64)

    # Standardization stats computed strictly on TRAIN set only (zero eval leakage!)
    mean = X_train.mean(axis=(0, 2)).astype(np.float32)  # [D]
    std = np.maximum(1e-4, X_train.std(axis=(0, 2))).astype(np.float32)  # [D]
    X_train_n = (X_train - mean[None, :, None]) / std[None, :, None]
    X_eval_n = (X_eval - mean[None, :, None]) / std[None, :, None] if len(X_eval) > 0 else X_eval

    # Balanced class weights so rare gesture windows aren't drowned by idle frames
    counts = np.bincount(y_train, minlength=len(all_classes)).astype(np.float32)
    weights = np.where(counts > 0, len(y_train) / (len(all_classes) * np.maximum(1.0, counts)), 1.0)
    weights = np.clip(weights, 0.25, 10.0)

    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    torch.manual_seed(42)
    np.random.seed(42)

    model = CompactTemporalTCN(
        in_dim=TEMPORAL_FEATURE_DIMS[feature_profile],
        num_classes=len(all_classes),
        hidden=48,
    ).to(device)
    criterion = nn.CrossEntropyLoss(weight=torch.tensor(weights, dtype=torch.float32, device=device))
    optimizer = torch.optim.AdamW(model.parameters(), lr=learning_rate, weight_decay=1e-3)

    x_tr_t = torch.tensor(X_train_n, dtype=torch.float32)
    y_tr_t = torch.tensor(y_train, dtype=torch.long)
    x_ev_t = torch.tensor(X_eval_n, dtype=torch.float32) if len(X_eval_n) > 0 else None

    history: list[dict[str, float]] = []
    n_train = len(X_train_n)
    eff_bs = max(4, min(batch_size, n_train))

    for epoch in range(1, max(1, epochs) + 1):
        model.train()
        perm = torch.randperm(n_train)
        epoch_loss = 0.0
        batches = 0
        for start in range(0, n_train, eff_bs):
            idx = perm[start : start + eff_bs]
            xb = x_tr_t[idx].to(device)
            yb = y_tr_t[idx].to(device)
            # Lightweight scale + Gaussian jitter augmentation
            if n_train >= 8:
                scale_aug = 1.0 + (torch.rand((xb.shape[0], 1, 1), device=device) - 0.5) * 0.10
                xb = xb * scale_aug + torch.randn_like(xb) * 0.02
            optimizer.zero_grad(set_to_none=True)
            logits = model(xb)
            loss = criterion(logits, yb)
            loss.backward()
            optimizer.step()
            epoch_loss += float(loss.item())
            batches += 1

        avg_loss = epoch_loss / max(1, batches)
        val_f1 = 0.0
        val_acc = 0.0
        if x_ev_t is not None and len(y_eval) > 0:
            model.eval()
            with torch.no_grad():
                ev_logits = model(x_ev_t.to(device)).cpu().numpy()
            preds = np.argmax(ev_logits, axis=1)
            val_acc = float(np.mean(preds == y_eval))
            val_f1, _ = _macro_f1(y_eval, preds, len(all_classes))
        else:
            model.eval()
            with torch.no_grad():
                tr_logits = model(x_tr_t.to(device)).cpu().numpy()
            preds = np.argmax(tr_logits, axis=1)
            val_acc = float(np.mean(preds == y_train))
            val_f1, _ = _macro_f1(y_train, preds, len(all_classes))

        pt = {"epoch": epoch, "loss": round(avg_loss, 4), "valF1": round(val_f1, 4), "valAcc": round(val_acc, 4)}
        history.append(pt)
        if progress_cb is not None:
            progress_cb(
                {
                    "epoch": epoch,
                    "totalEpochs": max(1, epochs),
                    "progress": round(epoch / max(1, epochs), 4),
                    "loss": pt["loss"],
                    "valF1": pt["valF1"],
                    "valAcc": pt["valAcc"],
                }
            )

    # Final held-out evaluation on CPU (same precision as ONNX export)
    model_cpu = model.to("cpu").eval()
    eval_macro_f1 = 0.0
    eval_acc = 0.0
    per_class_metrics: dict[str, dict[str, float]] = {}
    if len(X_eval_n) > 0:
        with torch.no_grad():
            ev_logits = model_cpu(torch.tensor(X_eval_n, dtype=torch.float32)).numpy()
        ev_preds = np.argmax(ev_logits, axis=1)
        eval_acc = float(np.mean(ev_preds == y_eval))
        eval_macro_f1, raw_pc = _macro_f1(y_eval, ev_preds, len(all_classes))
        per_class_metrics = {all_classes[int(k)]: v for k, v in raw_pc.items()}

    # Export portable ONNX strictly with `dynamo=False` (zero extra pip installs!)
    slug = "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in model_name.strip().lower()).strip("-_") or "temporal-model"
    model_id = f"custom-temporal:{slug}"
    out_dir = custom_models_artifacts_dir(data_dir) / slug
    out_dir.mkdir(parents=True, exist_ok=True)
    onnx_path = out_dir / f"{slug}.onnx"
    meta_path = out_dir / "model.meta.json"

    dummy = torch.zeros((1, TEMPORAL_FEATURE_DIMS[feature_profile], window_size), dtype=torch.float32)
    torch.onnx.export(
        model_cpu,
        dummy,
        str(onnx_path),
        input_names=["features"],
        output_names=["logits"],
        dynamic_axes={"features": {0: "batch"}, "logits": {0: "batch"}},
        opset_version=17,
        dynamo=False,
    )

    duration_sec = round(time.perf_counter() - t0, 2)
    size_bytes = onnx_path.stat().st_size if onnx_path.is_file() else 0

    meta_doc: dict[str, Any] = {
        "schemaVersion": 1,
        "id": model_id,
        "slug": slug,
        "kind": "custom-temporal",
        "name": model_name,
        "projectId": project_id,
        "studyDir": str(study_dir),
        "onnxFile": onnx_path.name,
        "onnxPath": str(onnx_path),
        "metaPath": str(meta_path),
        "sizeBytes": size_bytes,
        "featureProfile": feature_profile,
        "featureDim": TEMPORAL_FEATURE_DIMS[feature_profile],
        "windowSize": window_size,
        "stride": stride,
        "classes": all_classes,
        "mean": [round(float(v), 6) for v in mean.tolist()],
        "std": [round(float(v), 6) for v in std.tolist()],
        "thresholds": {"enter": 0.65, "exit": 0.40},
        "trainClipIds": split.train_clip_ids,
        "evalClipIds": split.eval_clip_ids,
        "clipStatuses": split.clip_statuses,
        "labelsSha256": split.labels_sha256,
        "promotable": split.promotable,
        "promotableBlockers": split.promotable_blockers,
        "metrics": {
            "evalMacroF1": round(eval_macro_f1, 4),
            "evalAccuracy": round(eval_acc, 4),
            "perClass": per_class_metrics,
            "trainWindows": int(len(X_train)),
            "evalWindows": int(len(X_eval)),
            "durationSec": duration_sec,
            "device": str(device),
        },
        "history": history,
        "createdAt": utc_now(),
    }
    meta_path.write_text(json.dumps(meta_doc, indent=2) + "\n", encoding="utf-8")

    # Record official `kind: "model-eval"` runs on held-out eval clips + append study log
    eval_run_ids: list[str] = []
    for cdir, cx, cy, cts in eval_by_clip:
        cx_n = (cx - mean[None, :, None]) / std[None, :, None]
        with torch.no_grad():
            probs = torch.softmax(model_cpu(torch.tensor(cx_n, dtype=torch.float32)), dim=-1).numpy()
        preds = np.argmax(probs, axis=1)
        trace_rows = [
            {
                "videoTimeSec": round(float(cts[i]), 4),
                "topClass": all_classes[int(preds[i])],
                "confidence": round(float(probs[i, preds[i]]), 4),
                "expectedClass": all_classes[int(cy[i])],
            }
            for i in range(len(preds))
        ]
        if trace_rows:
            run_id = f"model-eval-{slug[:40]}"
            try:
                add_run(
                    cdir,
                    {
                        "runId": run_id,
                        "kind": "model-eval",
                        "label": f"Temporal Model Eval ({model_name})",
                        "trace": trace_rows,
                        "config": {
                            "modelId": model_id,
                            "featureProfile": feature_profile,
                            "promotable": split.promotable,
                            "evalMacroF1": round(eval_macro_f1, 4),
                            "labelsSha256": split.labels_sha256.get(cdir.name),
                        },
                    },
                )
                eval_run_ids.append(run_id)
            except Exception:
                pass

    if (study_dir / "study.json").is_file():
        append_log(
            study_dir,
            "model_trained",
            modelId=model_id,
            kind="custom-temporal",
            promotable=split.promotable,
            evalMacroF1=round(eval_macro_f1, 4),
            evalAccuracy=round(eval_acc, 4),
            trainClipIds=split.train_clip_ids,
            evalClipIds=split.eval_clip_ids,
        )

    # Persist into machine-local custom-models.json
    upsert_custom_model(
        {
            "id": model_id,
            "slug": slug,
            "kind": "custom-temporal",
            "name": model_name,
            "projectId": project_id,
            "modality": "hands" if "hand" in feature_profile else ("pose" if "pose" in feature_profile else "face"),
            "featureProfile": feature_profile,
            "onnxPath": str(onnx_path),
            "metaPath": str(meta_path),
            "sizeBytes": size_bytes,
            "classes": all_classes,
            "promotable": split.promotable,
            "promotableBlockers": split.promotable_blockers,
            "metrics": meta_doc["metrics"],
            "createdAt": meta_doc["createdAt"],
        },
        data_dir=data_dir,
    )

    return {
        "ok": True,
        "modelId": model_id,
        "onnxPath": str(onnx_path),
        "metaPath": str(meta_path),
        "sizeBytes": size_bytes,
        "promotable": split.promotable,
        "promotableBlockers": split.promotable_blockers,
        "metrics": meta_doc["metrics"],
        "evalRunIds": eval_run_ids,
        "meta": meta_doc,
    }
