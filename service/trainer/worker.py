#!/usr/bin/env python3
"""Ephemeral isolated training worker subprocess (`service/trainer/worker.py`).

Spawned on demand by `TrainerJobManager` and terminated cleanly on completion or cancel so
PyTorch MPS/CPU RAM is reclaimed 100% by the OS and the `:8770` Hub parent stays ML-free.
Streams newline-delimited JSON events (`progress`, `completed`, `failed`) on stdout.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import traceback
from typing import Any

SERVICE_ROOT = Path(__file__).resolve().parent.parent
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))


def _emit(event: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> int:
    parser = argparse.ArgumentParser(description="Isolated Spatial Tracker Trainer Worker")
    parser.add_argument("--job-file", required=True, help="Path to JSON job spec")
    args = parser.parse_args()

    try:
        spec = json.loads(Path(args.job_file).read_text(encoding="utf-8"))
        kind = str(spec.get("kind") or "temporal").strip().lower()
        job_id = str(spec.get("jobId") or "")
        data_dir = Path(spec["dataDir"]) if spec.get("dataDir") else None

        def on_progress(p: dict[str, Any]) -> None:
            _emit({"event": "progress", "jobId": job_id, **p})

        if kind == "temporal":
            from trainer.temporal_trainer import train_temporal_model

            result = train_temporal_model(
                study_dir=Path(spec["studyDir"]),
                model_name=str(spec.get("modelName") or "Custom Gesture"),
                project_id=str(spec.get("projectId") or "studio"),
                feature_profile=str(spec.get("featureProfile") or "hand-v1"),
                train_clip_ids=spec.get("trainClipIds"),
                eval_clip_ids=spec.get("evalClipIds"),
                classes=spec.get("classes"),
                window_size=int(spec.get("windowSize") or 24),
                stride=int(spec.get("stride") or 2),
                epochs=int(spec.get("epochs") or 25),
                batch_size=int(spec.get("batchSize") or 32),
                learning_rate=float(spec.get("learningRate") or 2.5e-3),
                data_dir=data_dir,
                progress_cb=on_progress,
            )
            _emit({"event": "completed", "jobId": job_id, "result": result})
            return 0

        if kind == "fewshot":
            from trainer.fewshot_trainer import train_fewshot_classifier

            result = train_fewshot_classifier(
                project_id=str(spec.get("projectId") or "studio"),
                model_name=str(spec.get("modelName") or "Custom Classifier"),
                samples=list(spec.get("samples") or []),
                epochs=int(spec.get("epochs") or 20),
                data_dir=data_dir,
                progress_cb=on_progress,
            )
            _emit({"event": "completed", "jobId": job_id, "result": result})
            return 0

        if kind == "detector":
            from trainer.detector_trainer import train_custom_detector

            result = train_custom_detector(
                study_dir=Path(spec["studyDir"]),
                model_name=str(spec.get("modelName") or "Custom Detector"),
                project_id=str(spec.get("projectId") or "studio"),
                engine=str(spec.get("engine") or "yolo26n"),
                train_clip_ids=spec.get("trainClipIds"),
                eval_clip_ids=spec.get("evalClipIds"),
                epochs=int(spec.get("epochs") or 15),
                imgsz=int(spec.get("imgsz") or 416),
                data_dir=data_dir,
                progress_cb=on_progress,
            )
            _emit({"event": "completed", "jobId": job_id, "result": result})
            return 0

        raise ValueError(f"Unsupported trainer job kind: {kind!r}")
    except Exception as exc:
        _emit(
            {
                "event": "failed",
                "error": str(exc),
                "traceback": traceback.format_exc()[-2000:],
            }
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
