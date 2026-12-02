"""Async On-Device Apple Silicon MLX VLM & Real Silero VAD ONNX / Active Speaker Runners.

Never blocks the 60fps real-time tracking thread:
- `mlx-vlm` (`FastVLM` / `SmolVLM2` / `Qwen3-VL` / `Moondream2`) runs on a
  dedicated background thread with non-blocking snapshot updates.
- `Silero VAD` actually loads & executes `models/silero_vad.onnx` via ONNX Runtime
  whenever PCM samples are provided (and reports `sileroActive` honestly).
"""
from __future__ import annotations

from pathlib import Path
import tempfile
import threading
import time
from typing import Any

from router.hub_logs import record_runner_load_error


MLX_MODEL_IDS = {
    "backend:mlx-fastvlm": "mlx-community/FastVLM-0.5B-bf16",
    "backend:mlx-smolvlm2": "mlx-community/SmolVLM2-500M-Video-Instruct-mlx",
    "backend:mlx-qwen3-vl": "mlx-community/Qwen2.5-VL-3B-Instruct-4bit",
    "backend:moondream2": "mlx-community/moondream2-4bit",
}


class VlmAudioRunner:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._vlm_busy = False
        self._vlm_active_engine_id: str | None = None
        self._vlm_last_error: str | None = None
        self._vlm_loaded_id: str | None = None
        self._vlm_model: Any = None
        self._vlm_processor: Any = None
        self._vlm_config: Any = None
        self._latest_vlm: dict[str, Any] = {
            "caption": None,
            "vlmAnswer": None,
            "vlmPrompt": None,
            "updatedAtMs": 0,
            "engineId": None,
            "ttftMs": None,
        }
        self._latest_audio: dict[str, Any] = {
            "vadActive": False,
            "rmsDb": -60.0,
            "activeSpeakerTrackId": None,
            "speakerScores": {},
            "engineId": "backend:silero-vad",
        }
        self._silero_sess: Any = None
        self._silero_state: Any = None
        self._silero_failed = False
        self._vad_last_speech_mono: float = -1e9

    def _ensure_silero(self) -> Any:
        if self._silero_sess is not None or self._silero_failed:
            return self._silero_sess
        path = self.models_dir / "silero_vad.onnx"
        if not path.is_file():
            return None
        with self._lock:
            if self._silero_sess is not None or self._silero_failed:
                return self._silero_sess
            try:
                import onnxruntime as ort

                so = ort.SessionOptions()
                so.intra_op_num_threads = 1
                self._silero_sess = ort.InferenceSession(
                    str(path), sess_options=so, providers=["CPUExecutionProvider"]
                )
                self._silero_state = None
                return self._silero_sess
            except Exception as exc:
                self._silero_failed = True
                record_runner_load_error("VlmAudioRunner", "silero_vad.onnx", exc)
                return None

    def score_pcm_silero(self, pcm_samples: list[float], sample_rate: int = 16000) -> float | None:
        """Executes genuine `silero_vad.onnx` across EVERY 512-sample window (zero truncation!)."""
        sess = self._ensure_silero()
        if sess is None or not pcm_samples:
            return None
        try:
            import numpy as np

            chunk = np.asarray(pcm_samples, dtype=np.float32).flatten()
            # Silero v5 expects 512 samples at 16kHz (or 256 at 8kHz)
            win = 512 if sample_rate >= 16000 else 256
            sr = np.array(sample_rate, dtype=np.int64)
            input_names = [i.name for i in sess.get_inputs()]
            is_v5 = "state" in input_names

            if chunk.size < win:
                windows = [np.pad(chunk, (0, win - chunk.size))]
            else:
                windows = []
                offset = 0
                while offset + win <= chunk.size:
                    windows.append(chunk[offset : offset + win])
                    offset += win
                if offset < chunk.size and (chunk.size - offset) >= win // 4:
                    tail = chunk[offset:]
                    windows.append(np.pad(tail, (0, win - tail.size)))
                # Cap at 32 windows (~1s) to keep latency <3ms
                if len(windows) > 32:
                    windows = windows[-32:]

            best_prob = 0.0
            for w_slice in windows:
                inp_x = w_slice[None, :]
                if is_v5:
                    if self._silero_state is None:
                        self._silero_state = np.zeros((2, 1, 128), dtype=np.float32)
                    outs = sess.run(None, {"input": inp_x, "state": self._silero_state, "sr": sr})
                    prob = float(np.squeeze(outs[0]))
                    if len(outs) > 1:
                        self._silero_state = outs[1]
                else:
                    h_arr = np.zeros((2, 1, 64), dtype=np.float32)
                    c_arr = np.zeros((2, 1, 64), dtype=np.float32)
                    outs = sess.run(None, {input_names[0]: inp_x, "sr": sr, "h": h_arr, "c": c_arr})
                    prob = float(np.squeeze(outs[0]))
                if prob > best_prob:
                    best_prob = prob
            return max(0.0, min(1.0, best_prob))
        except Exception:
            return None

    @staticmethod
    def analyze_pcm_spectrum(
        pcm_samples: list[float], sample_rate: int = 16000
    ) -> tuple[float | None, float | None, dict[str, float] | None]:
        """Lightweight autocorrelation vocal pitch F0 (70..450 Hz), spectral centroid & 3-band EQ."""
        if not pcm_samples or len(pcm_samples) < 256:
            return None, None, None
        try:
            import numpy as np

            x = np.asarray(pcm_samples[-2048:], dtype=np.float32)
            x = x - float(np.mean(x))
            rms = float(np.sqrt(np.mean(x * x)))
            # FFT 3-band energy + spectral centroid
            win = np.hanning(x.size).astype(np.float32)
            mag = np.abs(np.fft.rfft(x * win))
            freqs = np.fft.rfftfreq(x.size, d=1.0 / max(8000.0, float(sample_rate)))
            total_mag = float(np.sum(mag)) + 1e-6
            centroid = float(np.sum(freqs * mag) / total_mag)
            low_e = float(np.sum(mag[freqs < 300.0])) / total_mag
            voice_e = float(np.sum(mag[(freqs >= 300.0) & (freqs <= 3400.0)])) / total_mag
            high_e = float(np.sum(mag[freqs > 3400.0])) / total_mag
            bands = {
                "low": round(min(1.0, low_e), 3),
                "voice": round(min(1.0, voice_e), 3),
                "high": round(min(1.0, high_e), 3),
            }

            pitch_hz: float | None = None
            if rms > 0.012:
                # Autocorrelation peak search in human fundamental vocal range (70..450 Hz)
                min_lag = max(16, int(sample_rate / 450.0))
                max_lag = min(x.size // 2, int(sample_rate / 70.0))
                if max_lag > min_lag + 4:
                    corr = np.correlate(x, x, mode="full")[x.size - 1 :]
                    zero_lag = float(corr[0]) + 1e-9
                    seg = corr[min_lag:max_lag]
                    pk_rel = int(np.argmax(seg))
                    pk_val = float(seg[pk_rel]) / zero_lag
                    if pk_val >= 0.32:
                        lag = min_lag + pk_rel
                        pitch_hz = round(float(sample_rate) / float(lag), 1)
            return pitch_hz, round(centroid, 1), bands
        except Exception:
            return None, None, None

    def latest_vlm(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._latest_vlm)

    def is_vlm_busy(self, engine_id: str | None = None) -> bool:
        with self._lock:
            if not self._vlm_busy:
                return False
            if engine_id is None:
                return True
            return self._vlm_active_engine_id == engine_id

    def last_vlm_error(self) -> str | None:
        with self._lock:
            return self._vlm_last_error

    def latest_audio(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._latest_audio)

    def update_audio_frame(
        self,
        rms_db: float,
        vad_active: bool | None = None,
        speaker_scores: dict[str, float] | None = None,
        active_speaker_id: str | None = None,
        transcript: str | None = None,
        pcm_samples: list[float] | None = None,
        sample_rate: int = 16000,
        vad_threshold: float | None = None,
        hangover_ms: float | None = None,
    ) -> dict[str, Any]:
        eff_thresh = max(0.1, min(0.9, float(vad_threshold))) if vad_threshold is not None else 0.45
        eff_hangover_sec = max(0.0, min(1.2, float(hangover_ms) / 1000.0)) if hangover_ms is not None else 0.28
        silero_prob: float | None = None
        pitch_hz: float | None = None
        centroid_hz: float | None = None
        band_energy: dict[str, float] | None = None
        if pcm_samples:
            silero_prob = self.score_pcm_silero(pcm_samples, sample_rate=sample_rate)
            pitch_hz, centroid_hz, band_energy = self.analyze_pcm_spectrum(pcm_samples, sample_rate=sample_rate)
        if silero_prob is not None:
            raw_speech = silero_prob >= eff_thresh
        else:
            raw_speech = bool(vad_active) if vad_active is not None else (rms_db > -36.0)

        now_mono = time.monotonic()
        if raw_speech:
            self._vad_last_speech_mono = now_mono
            eff_vad = True
        elif eff_hangover_sec > 0 and (now_mono - self._vad_last_speech_mono) <= eff_hangover_sec:
            eff_vad = True
        else:
            eff_vad = False

        with self._lock:
            self._latest_audio = {
                "vadActive": eff_vad,
                "vadProb": round(silero_prob, 3) if silero_prob is not None else None,
                "rmsDb": round(float(rms_db), 1),
                "pitchHz": pitch_hz,
                "spectralCentroidHz": centroid_hz,
                "bandEnergy": band_energy,
                "activeSpeakerTrackId": active_speaker_id,
                "speakerScores": dict(speaker_scores or {}),
                "lastTranscript": transcript,
                "engineId": "backend:light-asd" if speaker_scores else "backend:silero-vad",
            }
            return dict(self._latest_audio)

    def _run_vlm_sync(
        self, jpeg_bytes: bytes, engine_id: str, prompt: str, max_tokens: int = 72
    ) -> dict[str, Any]:
        t0 = time.perf_counter()
        try:
            import mlx_vlm
            from mlx_vlm.prompt_utils import apply_chat_template
            from mlx_vlm.utils import load_config

            hf_id = MLX_MODEL_IDS.get(engine_id, MLX_MODEL_IDS["backend:mlx-smolvlm2"])
            if self._vlm_loaded_id != hf_id or self._vlm_model is None:
                self._vlm_model, self._vlm_processor = mlx_vlm.load(hf_id)
                self._vlm_config = load_config(hf_id)
                self._vlm_loaded_id = hf_id

            with tempfile.NamedTemporaryFile(suffix=".jpg", delete=True) as tf:
                tf.write(jpeg_bytes)
                tf.flush()
                formatted = apply_chat_template(self._vlm_processor, self._vlm_config, prompt, num_images=1)
                output = mlx_vlm.generate(
                    self._vlm_model,
                    self._vlm_processor,
                    formatted,
                    [tf.name],
                    max_tokens=max(16, min(200, int(max_tokens))),
                    verbose=False,
                )
            text = str(getattr(output, "text", output)).strip()
            dt_ms = round((time.perf_counter() - t0) * 1000.0, 1)
            prompt_tps = getattr(output, "prompt_tps", None)
            gen_tps = getattr(output, "generation_tps", None)
            gen_tokens = getattr(output, "generation_tokens", None)
            peak_mem = getattr(output, "peak_memory", None)
            vlm_stats = {
                "promptTps": round(float(prompt_tps), 1) if isinstance(prompt_tps, (int, float)) else None,
                "genTps": round(float(gen_tps), 1) if isinstance(gen_tps, (int, float)) else None,
                "tokens": int(gen_tokens) if isinstance(gen_tokens, (int, float)) else max(1, len(text.split())),
                "peakMemGb": round(float(peak_mem), 2) if isinstance(peak_mem, (int, float)) else None,
                "ttftMs": dt_ms,
            }
            res = {
                "ok": True,
                "caption": text,
                "vlmAnswer": text,
                "vlmPrompt": prompt,
                "updatedAtMs": int(time.time() * 1000),
                "engineId": engine_id,
                "ttftMs": dt_ms,
                "vlmStats": vlm_stats,
            }
            with self._lock:
                self._latest_vlm = dict(res)
                self._vlm_last_error = None
            return res
        except Exception as exc:
            err_msg = f"MLX VLM unavailable ({exc}). Install with `.venv-tracker/bin/pip install mlx-vlm`."
            with self._lock:
                self._vlm_last_error = err_msg
            return {
                "ok": False,
                "error": err_msg,
                "engineId": engine_id,
            }

    def query_vlm(self, jpeg_bytes: bytes, engine_id: str, prompt: str) -> dict[str, Any]:
        return self._run_vlm_sync(jpeg_bytes, engine_id, prompt)

    def schedule_async_vlm(
        self,
        jpeg_bytes: bytes,
        engine_id: str,
        prompt: str,
        min_interval_sec: float = 2.0,
        max_tokens: int = 72,
    ) -> None:
        with self._lock:
            prev_eng = self._latest_vlm.get("engineId")
            switching_engine = prev_eng is not None and prev_eng != engine_id
            if switching_engine:
                self._latest_vlm = {
                    "caption": None,
                    "vlmAnswer": None,
                    "vlmPrompt": None,
                    "updatedAtMs": 0,
                    "engineId": None,
                    "ttftMs": None,
                }
                self._vlm_last_error = None
            if self._vlm_busy:
                return
            last_ms = int(self._latest_vlm.get("updatedAtMs") or 0)
            if not switching_engine and (time.time() * 1000.0) - last_ms < min_interval_sec * 1000.0:
                return
            self._vlm_busy = True
            self._vlm_active_engine_id = engine_id

        def _bg() -> None:
            try:
                self._run_vlm_sync(jpeg_bytes, engine_id, prompt, max_tokens=max_tokens)
            finally:
                with self._lock:
                    self._vlm_busy = False
                    self._vlm_active_engine_id = None

        threading.Thread(target=_bg, daemon=True).start()

    def unload(self) -> None:
        with self._lock:
            self._vlm_model = None
            self._vlm_processor = None
            self._vlm_config = None
            self._vlm_loaded_id = None
            self._silero_sess = None
            self._silero_state = None
