"""Acoustic Sound-Event Classification (YAMNet 521-class) & Local Apple MLX Speech (Moonshine / Parakeet).

Supports:
- `backend:yamnet-events`    : MediaPipe AudioClassifier (`models/yamnet.tflite`, 521 AudioSet classes!)
- `backend:mlx-moonshine`    : Apple Silicon MLX `mlx-audio` Moonshine STT + spatial command parser
- `backend:mlx-parakeet-tdt` : Apple Silicon MLX `mlx-audio` Parakeet TDT ASR
"""
from __future__ import annotations

import importlib.util
from pathlib import Path
import re
import threading
import time
from typing import Any

from router.hub_logs import record_runner_load_error


COMMAND_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("select", re.compile(r"\b(select|click|pick|confirm|yes|shoot|fire|go)\b", re.I)),
    ("clear", re.compile(r"\b(clear|close|cancel|dismiss|back|no|reset)\b", re.I)),
    ("zoom-in", re.compile(r"\b(zoom in|closer|magnify)\b", re.I)),
    ("zoom-out", re.compile(r"\b(zoom out|wider|back up)\b", re.I)),
    ("lock", re.compile(r"\b(lock|track|pin|follow)\b", re.I)),
    ("capture", re.compile(r"\b(capture|scan|freeze|snap)\b", re.I)),
)


def parse_spatial_command(transcript: str | None) -> str | None:
    if not transcript:
        return None
    for cmd, pat in COMMAND_PATTERNS:
        if pat.search(transcript):
            return cmd
    return None


def _map_audioset_to_trigger(label: str) -> str | None:
    low = label.lower()
    if "finger snapping" in low or "snap" in low:
        return "snap"
    if "clap" in low or "applause" in low:
        return "clap"
    if "knock" in low or "tap" in low or "thump" in low or "wood" in low:
        return "knock"
    if "whistl" in low:
        return "whistle"
    if "speech" in low or "voice" in low or "narration" in low:
        return "speech"
    return None


class AcousticSpeechRunner:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._yamnet_classifier: Any = None
        self._yamnet_max_results: int = 6
        self._yamnet_failed = False
        self._mlx_models: dict[str, Any] = {}
        self._mlx_failed: set[str] = set()
        self._last_knock_ms: float = -1e9
        self._last_error: str | None = None

    def is_yamnet_available(self) -> bool:
        if not (self.models_dir / "yamnet.tflite").is_file():
            return False
        try:
            return importlib.util.find_spec("mediapipe") is not None
        except Exception:
            return False

    def is_mlx_audio_available(self) -> bool:
        try:
            return importlib.util.find_spec("mlx_audio") is not None
        except Exception:
            return False

    def _ensure_yamnet(self, max_results: int = 6) -> Any:
        desired = max(6, min(20, int(max_results)))
        if self._yamnet_classifier is not None and self._yamnet_max_results == desired:
            return self._yamnet_classifier
        if self._yamnet_failed:
            return None
        model_path = self.models_dir / "yamnet.tflite"
        if not model_path.is_file():
            return None
        with self._lock:
            if self._yamnet_classifier is not None and self._yamnet_max_results == desired:
                return self._yamnet_classifier
            if self._yamnet_failed:
                return None
            try:
                from mediapipe.tasks import python as mp_python
                from mediapipe.tasks.python import audio as mp_audio

                if self._yamnet_classifier is not None:
                    try:
                        self._yamnet_classifier.close()
                    except Exception:
                        pass
                    self._yamnet_classifier = None
                opts = mp_audio.AudioClassifierOptions(
                    base_options=mp_python.BaseOptions(model_asset_path=str(model_path)),
                    max_results=desired,
                    score_threshold=0.08 if desired > 6 else 0.12,
                )
                self._yamnet_classifier = mp_audio.AudioClassifier.create_from_options(opts)
                self._yamnet_max_results = desired
                self._last_error = None
                return self._yamnet_classifier
            except Exception as exc:
                self._yamnet_failed = True
                self._last_error = f"YAMNet init failed: {type(exc).__name__}: {exc}"
                record_runner_load_error("AcousticSpeechRunner", "yamnet", exc)
                return None

    def run_yamnet(
        self,
        pcm_samples: list[float] | Any,
        sample_rate: int = 16000,
        *,
        top20: bool = False,
        custom_classes: list[str] | None = None,
    ) -> dict[str, Any] | None:
        """Runs real 521-class AudioSet YAMNet classification on float32 PCM audio."""
        limit = 20 if top20 else 6
        clf = self._ensure_yamnet(max_results=limit)
        if clf is None:
            return None
        import numpy as np
        from mediapipe.tasks.python.components.containers import audio_data as mp_audio_data

        arr = np.asarray(pcm_samples, dtype=np.float32).flatten()
        if arr.size < 256:
            return None
        # YAMNet prefers ~0.975s (15600 samples @ 16kHz); pad gently if shorter
        if arr.size < 15600:
            padded = np.zeros(15600, dtype=np.float32)
            padded[-arr.size :] = arr
            arr = padded

        ad = mp_audio_data.AudioData.create_from_array(arr, float(sample_rate))
        results = clf.classify(ad)
        now_ms = time.time() * 1000.0
        top_classes: list[dict[str, Any]] = []
        triggers: list[dict[str, Any]] = []
        custom_lower = [c.strip().lower() for c in (custom_classes or []) if c and c.strip()]

        if results and results[0].classifications:
            cats = results[0].classifications[0].categories
            for cat in cats[:limit]:
                name = str(cat.category_name or cat.display_name or "unknown")
                sc = round(float(cat.score), 3)
                top_classes.append({"label": name, "score": sc})
                kind = _map_audioset_to_trigger(name)
                if kind and sc >= 0.22:
                    if kind == "knock":
                        if 150.0 <= (now_ms - self._last_knock_ms) <= 650.0:
                            kind = "double-knock"
                            self._last_knock_ms = -1e9
                        else:
                            self._last_knock_ms = now_ms
                    triggers.append({"kind": kind, "score": sc, "atMs": round(now_ms), "label": name})
                elif custom_lower and sc >= 0.14 and any(tok in name.lower() for tok in custom_lower):
                    triggers.append({"kind": "snap", "score": sc, "atMs": round(now_ms), "label": name})

        last = triggers[0] if triggers else None
        return {
            "triggers": triggers[:6],
            "topClasses": top_classes,
            "lastTriggerKind": last["kind"] if last else None,
            "lastTriggerAtMs": last["atMs"] if last else None,
            "engineId": "backend:yamnet-events",
        }

    def _ensure_mlx_stt(self, engine_id: str) -> Any:
        if engine_id in self._mlx_models or engine_id in self._mlx_failed:
            return self._mlx_models.get(engine_id)
        if not self.is_mlx_audio_available():
            return None
        repo = (
            "mlx-community/parakeet-tdt-0.6b-v2"
            if engine_id == "backend:mlx-parakeet-tdt"
            else "mlx-community/moonshine-tiny-mlx"
        )
        with self._lock:
            if engine_id in self._mlx_models or engine_id in self._mlx_failed:
                return self._mlx_models.get(engine_id)
            try:
                from mlx_audio.stt import load_model

                model = load_model(repo)
                self._mlx_models[engine_id] = model
                self._last_error = None
                return model
            except Exception as exc:
                self._mlx_failed.add(engine_id)
                self._last_error = f"{engine_id} load failed: {type(exc).__name__}: {exc}"
                record_runner_load_error("AcousticSpeechRunner", engine_id, exc)
                return None

    def run_mlx_stt(
        self,
        pcm_samples: list[float] | Any,
        sample_rate: int = 16000,
        engine_id: str = "backend:mlx-moonshine",
    ) -> dict[str, Any] | None:
        """Runs local Apple Silicon MLX speech transcription via `mlx-audio`."""
        model = self._ensure_mlx_stt(engine_id)
        if model is None:
            return None
        import numpy as np

        arr = np.asarray(pcm_samples, dtype=np.float32).flatten()
        if arr.size < 800:
            return None
        t0 = time.perf_counter()
        try:
            if hasattr(model, "generate"):
                res = model.generate(arr)
                text = str(getattr(res, "text", res) or "").strip()
            else:
                text = ""
        except Exception as exc:
            self._last_error = f"{type(exc).__name__}: {exc}"
            return None

        cmd = parse_spatial_command(text)
        now_ms = round(time.time() * 1000.0)
        triggers = [{"kind": "speech", "score": 0.9, "atMs": now_ms, "label": cmd or text[:32]}] if text else []
        return {
            "triggers": triggers,
            "transcript": text or None,
            "command": cmd,
            "lastTriggerKind": "speech" if text else None,
            "lastTriggerAtMs": now_ms if text else None,
            "latencyMs": round((time.perf_counter() - t0) * 1000.0, 1),
            "engineId": engine_id,
        }

    def unload(self) -> None:
        with self._lock:
            if self._yamnet_classifier is not None:
                try:
                    self._yamnet_classifier.close()
                except Exception:
                    pass
                self._yamnet_classifier = None
            self._mlx_models.clear()
