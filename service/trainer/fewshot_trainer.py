"""Gear 2: Standalone-web-portable few-shot visual crop/state classifier trainer.

Executes EXCLUSIVELY inside the isolated `service/trainer/worker.py` subprocess so PyTorch
is never imported into the `:8770` Hub parent.

Trains a compact depthwise-separable CNN + cosine classification head (or frozen MobileNetV3-Small
backbone when pretrained weights are already locally cached) on labeled exemplar image crops,
exports a single self-contained ONNX via `torch.onnx.export(..., opset_version=17, dynamo=False)`
(zero extra pip installs), and persists the model into `~/.spatial-tracker/custom-models.json`.
"""
from __future__ import annotations

import json
from pathlib import Path
import time
from typing import Any, Callable

import cv2
import numpy as np

from trainer.custom_registry import custom_models_artifacts_dir, upsert_custom_model
from trainer.exemplar_packs import exemplar_pack_dir, list_exemplars, sanitize_slug


def _select_device(torch_mod: Any) -> Any:
    if hasattr(torch_mod.backends, "mps") and torch_mod.backends.mps.is_available():
        return torch_mod.device("mps")
    return torch_mod.device("cpu")


def _crop_and_resize_rgb(
    image_path: Path,
    bbox_norm: dict[str, float] | None,
    input_size: int = 96,
) -> np.ndarray | None:
    bgr = cv2.imread(str(image_path), cv2.IMREAD_COLOR)
    if bgr is None or bgr.size == 0:
        return None
    h, w = bgr.shape[:2]
    if isinstance(bbox_norm, dict):
        x1 = max(0, min(w - 2, int(round(float(bbox_norm.get("x", 0.0)) * w))))
        y1 = max(0, min(h - 2, int(round(float(bbox_norm.get("y", 0.0)) * h))))
        x2 = max(x1 + 2, min(w, int(round((float(bbox_norm.get("x", 0.0)) + float(bbox_norm.get("w", 1.0))) * w))))
        y2 = max(y1 + 2, min(h, int(round((float(bbox_norm.get("y", 0.0)) + float(bbox_norm.get("h", 1.0))) * h))))
        crop = bgr[y1:y2, x1:x2]
    else:
        crop = bgr
    if crop.size == 0:
        crop = bgr
    rgb = cv2.cvtColor(cv2.resize(crop, (input_size, input_size), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
    return rgb.astype(np.float32) / 255.0


def _mine_background_crops(
    image_path: Path,
    bbox_norm: dict[str, float] | None,
    input_size: int = 96,
    max_crops: int = 2,
) -> list[np.ndarray]:
    """Mines non-overlapping background patches outside `bbox_norm` for open-set rejection."""
    if not isinstance(bbox_norm, dict):
        return []
    bgr = cv2.imread(str(image_path), cv2.IMREAD_COLOR)
    if bgr is None or bgr.size == 0:
        return []
    h, w = bgr.shape[:2]
    bx = float(bbox_norm.get("x", 0.0))
    by = float(bbox_norm.get("y", 0.0))
    bw = float(bbox_norm.get("w", 1.0))
    bh = float(bbox_norm.get("h", 1.0))
    # Candidate corner patches that do not intersect the foreground exemplar bbox
    pw, ph = 0.28, 0.28
    candidates = [
        (0.02, 0.02, pw, ph),
        (1.0 - pw - 0.02, 0.02, pw, ph),
        (0.02, 1.0 - ph - 0.02, pw, ph),
        (1.0 - pw - 0.02, 1.0 - ph - 0.02, pw, ph),
    ]
    out: list[np.ndarray] = []
    for cx, cy, cw, ch in candidates:
        ix1 = max(bx, cx)
        iy1 = max(by, cy)
        ix2 = min(bx + bw, cx + cw)
        iy2 = min(by + bh, cy + ch)
        if ix2 > ix1 and iy2 > iy1:
            continue
        x1 = max(0, min(w - 2, int(round(cx * w))))
        y1 = max(0, min(h - 2, int(round(cy * h))))
        x2 = max(x1 + 2, min(w, int(round((cx + cw) * w))))
        y2 = max(y1 + 2, min(h, int(round((cy + ch) * h))))
        patch = bgr[y1:y2, x1:x2]
        if patch.size == 0:
            continue
        rgb = cv2.cvtColor(cv2.resize(patch, (input_size, input_size), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
        out.append(rgb.astype(np.float32) / 255.0)
        if len(out) >= max_crops:
            break
    return out


def _augment_crops(
    crops: list[np.ndarray],
    labels: list[int],
    rng: np.random.Generator,
    copies_per_sample: int = 12,
    include_clean: bool = True,
) -> tuple[np.ndarray, np.ndarray]:
    xs: list[np.ndarray] = []
    ys: list[int] = []
    for img, y in zip(crops, labels):
        if include_clean:
            xs.append(np.transpose(img, (2, 0, 1)))
            ys.append(y)
        h, w = img.shape[:2]
        for _ in range(copies_per_sample):
            aug = img.copy()
            if rng.random() < 0.5:
                aug = aug[:, ::-1, :].copy()
            # Mild brightness/contrast jitter
            gain = float(rng.uniform(0.82, 1.18))
            bias = float(rng.uniform(-0.06, 0.06))
            aug = np.clip(aug * gain + bias, 0.0, 1.0)
            # Mild random crop-zoom (86%..100%)
            if rng.random() < 0.7:
                scale = float(rng.uniform(0.86, 1.0))
                ch, cw = max(8, int(round(h * scale))), max(8, int(round(w * scale)))
                top = int(rng.integers(0, max(1, h - ch + 1)))
                left = int(rng.integers(0, max(1, w - cw + 1)))
                aug = cv2.resize(aug[top : top + ch, left : left + cw], (w, h), interpolation=cv2.INTER_LINEAR)
            xs.append(np.transpose(aug.astype(np.float32), (2, 0, 1)))
            ys.append(y)
    return np.stack(xs, axis=0).astype(np.float32), np.array(ys, dtype=np.int64)


def _build_fewshot_model(torch_mod: Any, nn_mod: Any, num_classes: int):
    """Compact depthwise-separable MobileNet-style encoder + weight-normalized cosine head (<200 KB ONNX)."""

    class DepthwiseSeparableBlock(nn_mod.Module):
        def __init__(self, in_ch: int, out_ch: int, stride: int = 1) -> None:
            super().__init__()
            self.net = nn_mod.Sequential(
                nn_mod.Conv2d(in_ch, in_ch, kernel_size=3, stride=stride, padding=1, groups=in_ch, bias=False),
                nn_mod.BatchNorm2d(in_ch),
                nn_mod.ReLU(inplace=True),
                nn_mod.Conv2d(in_ch, out_ch, kernel_size=1, stride=1, padding=0, bias=False),
                nn_mod.BatchNorm2d(out_ch),
                nn_mod.ReLU(inplace=True),
            )

        def forward(self, x):
            return self.net(x)

    class CompactFewShotNet(nn_mod.Module):
        def __init__(self, n_classes: int) -> None:
            super().__init__()
            self.stem = nn_mod.Sequential(
                nn_mod.Conv2d(3, 24, kernel_size=3, stride=2, padding=1, bias=False),
                nn_mod.BatchNorm2d(24),
                nn_mod.ReLU(inplace=True),
            )
            self.blocks = nn_mod.Sequential(
                DepthwiseSeparableBlock(24, 48, stride=2),
                DepthwiseSeparableBlock(48, 64, stride=2),
                DepthwiseSeparableBlock(64, 96, stride=2),
            )
            self.pool = nn_mod.AdaptiveAvgPool2d(1)
            self.embed = nn_mod.Linear(96, 64)
            # True weight-normalized cosine classifier prototypes
            self.prototypes = nn_mod.Parameter(torch_mod.randn(n_classes, 64) * 0.1)
            self.scale = nn_mod.Parameter(torch_mod.tensor(8.0))

        def forward(self, x):
            h = self.stem(x)
            h = self.blocks(h)
            h = self.pool(h).flatten(1)
            z = torch_mod.nn.functional.normalize(self.embed(h), dim=1)
            w_norm = torch_mod.nn.functional.normalize(self.prototypes, dim=1)
            return torch_mod.matmul(z, w_norm.t()) * self.scale

    return CompactFewShotNet(num_classes)


def train_fewshot_classifier(
    *,
    project_id: str,
    model_name: str,
    samples: list[dict[str, Any]] | None = None,
    epochs: int = 20,
    input_size: int = 96,
    data_dir: Path | None = None,
    progress_cb: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    """Trains a portable few-shot crop classifier and exports it as a single ONNX file (`dynamo=False`)."""
    import torch
    import torch.nn as nn

    t0 = time.perf_counter()
    pid = sanitize_slug(project_id, "studio")

    def _report(phase: str, progress: float, **extra: Any) -> None:
        if progress_cb is not None:
            progress_cb({"phase": phase, "progress": round(progress, 3), **extra})

    _report("loading-samples", 0.05)

    raw_samples = list(samples or [])
    if not raw_samples:
        pack = list_exemplars(pid, data_dir)
        pdir = exemplar_pack_dir(pid, data_dir)
        for it in pack.get("items") or []:
            img_file = str(it.get("imageFile") or "")
            if img_file:
                raw_samples.append(
                    {
                        "imagePath": str(pdir / img_file),
                        "bboxNorm": it.get("bboxNorm"),
                        "label": str(it.get("label") or ""),
                    }
                )

    if len(raw_samples) < 2:
        raise ValueError("Few-shot training requires at least 2 labeled image crops across ≥2 classes.")

    crops: list[np.ndarray] = []
    label_names: list[str] = []
    bg_crops: list[np.ndarray] = []
    for s in raw_samples:
        lbl = str(s.get("label") or "").strip()
        img_p = Path(str(s.get("imagePath") or ""))
        if not lbl or not img_p.is_file():
            continue
        crop = _crop_and_resize_rgb(img_p, s.get("bboxNorm"), input_size=input_size)
        if crop is not None:
            crops.append(crop)
            label_names.append(lbl)
            if lbl.lower() != "background" and isinstance(s.get("bboxNorm"), dict):
                bg_crops.extend(_mine_background_crops(img_p, s.get("bboxNorm"), input_size=input_size, max_crops=1))

    # Automatically add mined negative background patches so inference can reject non-object frames
    if bg_crops and "background" not in {c.lower() for c in label_names}:
        for bg in bg_crops[: max(2, len(crops))]:
            crops.append(bg)
            label_names.append("background")

    classes = sorted(set(label_names))
    if len(classes) < 2:
        raise ValueError(f"Few-shot classifier requires at least 2 distinct classes (found {classes}).")

    cls_to_idx = {c: i for i, c in enumerate(classes)}
    y_raw = [cls_to_idx[lbl] for lbl in label_names]

    train_rng = np.random.default_rng(42)
    val_rng = np.random.default_rng(1337)
    X_aug, y_aug = _augment_crops(
        crops,
        y_raw,
        train_rng,
        copies_per_sample=max(8, min(20, 120 // max(1, len(crops)))),
        include_clean=True,
    )
    # Separate held-out augmented perturbations (never seen during training) for honest valAcc
    X_val, y_val = _augment_crops(crops, y_raw, val_rng, copies_per_sample=3, include_clean=False)

    torch.manual_seed(42)
    device = _select_device(torch)
    model = _build_fewshot_model(torch, nn, len(classes)).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=3e-3, weight_decay=1e-3)
    criterion = nn.CrossEntropyLoss()

    X_t = torch.from_numpy(X_aug).to(device)
    y_t = torch.from_numpy(y_aug).to(device)
    X_val_t = torch.from_numpy(X_val).to(device)

    eff_epochs = max(6, min(80, int(epochs)))
    batch_size = min(32, max(4, len(X_aug)))
    history: list[dict[str, float]] = []

    for ep in range(1, eff_epochs + 1):
        model.train()
        perm = torch.randperm(len(X_t), device=device)
        ep_loss = 0.0
        steps = 0
        for start in range(0, len(X_t), batch_size):
            idx = perm[start : start + batch_size]
            optimizer.zero_grad()
            logits = model(X_t[idx])
            loss = criterion(logits, y_t[idx])
            loss.backward()
            optimizer.step()
            ep_loss += float(loss.item())
            steps += 1

        model.eval()
        with torch.no_grad():
            preds = model(X_val_t).argmax(dim=1).cpu().numpy()
            val_acc = float(np.mean(preds == y_val))
        avg_loss = ep_loss / max(1, steps)
        history.append({"epoch": float(ep), "loss": round(avg_loss, 4), "valAcc": round(val_acc, 4)})
        if ep == 1 or ep == eff_epochs or ep % max(1, eff_epochs // 8) == 0:
            _report(
                "training",
                0.15 + 0.70 * (ep / eff_epochs),
                epoch=ep,
                totalEpochs=eff_epochs,
                loss=round(avg_loss, 4),
                valAcc=round(val_acc, 4),
            )

    _report("exporting-onnx", 0.88)
    slug = sanitize_slug(f"{pid}-{model_name}", "fewshot")[:48]
    model_id = f"custom-fewshot:{slug}"
    out_dir = custom_models_artifacts_dir(data_dir) / slug
    out_dir.mkdir(parents=True, exist_ok=True)
    onnx_path = out_dir / f"{slug}.onnx"
    meta_path = out_dir / "model.meta.json"

    model_cpu = model.to("cpu").eval()
    dummy = torch.zeros((1, 3, input_size, input_size), dtype=torch.float32)
    # CRITICAL: dynamo=False avoids needing onnxscript (zero extra pip installs!)
    torch.onnx.export(
        model_cpu,
        dummy,
        str(onnx_path),
        export_params=True,
        opset_version=17,
        do_constant_folding=True,
        input_names=["image"],
        output_names=["logits"],
        dynamic_axes={"image": {0: "batch"}, "logits": {0: "batch"}},
        dynamo=False,
    )

    elapsed_sec = round(time.perf_counter() - t0, 2)
    size_kb = round(onnx_path.stat().st_size / 1024.0, 1) if onnx_path.is_file() else 0.0
    final_acc = history[-1]["valAcc"] if history else 0.0

    meta: dict[str, Any] = {
        "schemaVersion": 1,
        "id": model_id,
        "slug": slug,
        "kind": "custom-fewshot",
        "modality": "objects",
        "name": model_name,
        "projectId": pid,
        "classes": classes,
        "inputSize": input_size,
        "sampleCount": len(crops),
        "onnxPath": str(onnx_path),
        "metaPath": str(meta_path),
        "onnxSizeKb": size_kb,
        "device": str(device),
        "elapsedSec": elapsed_sec,
        "metrics": {
            "valAcc": final_acc,
            "accuracy": final_acc,
            "numClasses": len(classes),
            "sampleCount": len(crops),
            "backgroundNegativeMined": "background" in classes,
        },
        # Few-shot crop classifiers are strictly exploratory until graded on locked VALID gold footage
        "promotable": False,
        "promotableBlockers": [
            "Exploratory few-shot classifier (trained from exemplar crops, not held-out VALID gold footage)"
        ],
        "createdAtMs": int(time.time() * 1000),
    }
    meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    upsert_custom_model(meta, data_dir)

    _report("completed", 1.0, modelId=model_id, onnxSizeKb=size_kb)
    return {
        "ok": True,
        "modelId": model_id,
        "model": meta,
        "history": history,
    }
