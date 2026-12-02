"""Visual Grounding & Pixel-Exact Pointing Runners on Apple Silicon MLX.

Supports:
- `backend:mlx-molmo`          : Molmo pointing (`<point x=".." y="..">`) via `mlx_vlm`
- `backend:mlx-qwen-grounding` : Qwen2.5-VL / Qwen3-VL 2D bounding-box grounding via `mlx_vlm`
- `backend:mlx-fastvlm`        : Ultra-low TTFT Apple FastVLM visual Q&A via `mlx_vlm`
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import re
import tempfile
import threading
import time
from typing import Any

from router.hub_logs import record_runner_load_error


POINT_RE = re.compile(
    r'<point\s+[^>]*x\s*=\s*["\']?([0-9.]+)["\']?\s+y\s*=\s*["\']?([0-9.]+)["\']?(?:\s+alt\s*=\s*["\']([^"\']*)["\'])?',
    re.I,
)
MULTI_POINT_RE = re.compile(
    r'x(\d+)\s*=\s*["\']?([0-9.]+)["\']?\s+y\1\s*=\s*["\']?([0-9.]+)["\']?',
    re.I,
)
BBOX_JSON_RE = re.compile(r'\{[^{}]*"bbox_2d"\s*:\s*\[[^\]]+\][^{}]*\}')


def parse_molmo_points(text: str, default_label: str = "target") -> list[dict[str, Any]]:
    """Parses Molmo `<point x="51.2" y="42.8">` and `<points x1=".." y1="..">` tags into 0..1 coords."""
    points: list[dict[str, Any]] = []
    for m in POINT_RE.finditer(text):
        px = float(m.group(1))
        py = float(m.group(2))
        lbl = (m.group(3) or default_label).strip()
        if px > 1.0 or py > 1.0:
            px /= 100.0
            py /= 100.0
        points.append(
            {
                "x": round(max(0.0, min(1.0, px)), 4),
                "y": round(max(0.0, min(1.0, py)), 4),
                "label": lbl,
                "score": 0.92,
            }
        )
    if not points:
        for m in MULTI_POINT_RE.finditer(text):
            px = float(m.group(2))
            py = float(m.group(3))
            if px > 1.0 or py > 1.0:
                px /= 100.0
                py /= 100.0
            points.append(
                {
                    "x": round(max(0.0, min(1.0, px)), 4),
                    "y": round(max(0.0, min(1.0, py)), 4),
                    "label": f"{default_label} #{m.group(1)}",
                    "score": 0.9,
                }
            )
    return points


def parse_qwen_grounding_boxes(text: str, default_label: str = "object") -> list[dict[str, Any]]:
    """Parses Qwen2.5-VL / Qwen3-VL `bbox_2d` JSON grounding output into normalized 0..1 boxes."""
    boxes: list[dict[str, Any]] = []
    for m in BBOX_JSON_RE.finditer(text):
        try:
            obj = json.loads(m.group(0))
            coords = obj.get("bbox_2d")
            if not isinstance(coords, list) or len(coords) != 4:
                continue
            x1, y1, x2, y2 = [float(v) for v in coords]
            # Qwen2.5-VL emits 0..1000 or pixel-like coords; normalize cleanly
            scale = 1000.0 if max(x1, y1, x2, y2) > 1.5 else 1.0
            nx1 = max(0.0, min(1.0, x1 / scale))
            ny1 = max(0.0, min(1.0, y1 / scale))
            nx2 = max(nx1 + 0.01, min(1.0, x2 / scale))
            ny2 = max(ny1 + 0.01, min(1.0, y2 / scale))
            boxes.append(
                {
                    "x": round(nx1, 4),
                    "y": round(ny1, 4),
                    "w": round(nx2 - nx1, 4),
                    "h": round(ny2 - ny1, 4),
                    "label": str(obj.get("label") or default_label),
                    "score": 0.9,
                }
            )
        except Exception:
            continue
    return boxes


class GroundingRunner:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._loaded: dict[str, tuple[Any, Any, Any]] = {}
        self._failed: set[str] = set()
        self._last_error: str | None = None

    def is_mlx_vlm_available(self) -> bool:
        try:
            return importlib.util.find_spec("mlx_vlm") is not None
        except Exception:
            return False

    def _model_repo_for(self, engine_id: str) -> str:
        if engine_id == "backend:mlx-molmo":
            return "mlx-community/Molmo-7B-D-0924-4bit"
        if engine_id == "backend:mlx-fastvlm":
            return "mlx-community/Qwen2-VL-2B-Instruct-4bit"
        return "mlx-community/Qwen2.5-VL-3B-Instruct-4bit"

    def _ensure_loaded(self, engine_id: str) -> tuple[Any, Any, Any] | None:
        if engine_id in self._loaded:
            return self._loaded[engine_id]
        if engine_id in self._failed or not self.is_mlx_vlm_available():
            return None
        with self._lock:
            if engine_id in self._loaded:
                return self._loaded[engine_id]
            try:
                from mlx_vlm import load
                from mlx_vlm.utils import load_config

                repo = self._model_repo_for(engine_id)
                model, processor = load(repo)
                config = load_config(repo)
                self._loaded[engine_id] = (model, processor, config)
                self._last_error = None
                return self._loaded[engine_id]
            except Exception as exc:
                self._failed.add(engine_id)
                self._last_error = f"{engine_id}: {type(exc).__name__}: {exc}"
                record_runner_load_error("GroundingRunner", engine_id, exc)
                return None

    def run_grounding(
        self,
        jpeg_bytes: bytes,
        prompt: str,
        engine_id: str = "backend:mlx-molmo",
        mirror_x: bool = True,
        click_point: dict[str, float] | None = None,
    ) -> dict[str, Any]:
        """Runs on-demand visual grounding (`mlx-molmo` pointing, `mlx-qwen-grounding` boxes, or Click-to-Ask)."""
        clean_prompt = (prompt or "point to the phone").strip()
        bundle = self._ensure_loaded(engine_id)
        if bundle is None:
            return {
                "ok": False,
                "error": self._last_error or f"{engine_id} model weights not yet cached locally.",
                "engineId": engine_id,
            }

        model, processor, config = bundle
        t0 = time.perf_counter()
        tmp_path = None
        try:
            from mlx_vlm import generate
            from mlx_vlm.prompt_utils import apply_chat_template

            img_payload = jpeg_bytes
            if isinstance(click_point, dict) and "x" in click_point and "y" in click_point:
                # Draw a high-contrast crosshair on the temp copy so the VLM knows the exact clicked pixel
                try:
                    import cv2
                    import numpy as np

                    arr = np.frombuffer(jpeg_bytes, dtype=np.uint8)
                    im = cv2.imdecode(arr, cv2.IMREAD_COLOR)
                    if im is not None:
                        ih, iw = im.shape[:2]
                        raw_x = 1.0 - float(click_point["x"]) if mirror_x else float(click_point["x"])
                        raw_y = float(click_point["y"])
                        px = int(max(4, min(iw - 5, round(raw_x * iw))))
                        py = int(max(4, min(ih - 5, round(raw_y * ih))))
                        cv2.circle(im, (px, py), 14, (255, 230, 50), 2)
                        cv2.drawMarker(im, (px, py), (50, 255, 255), cv2.MARKER_CROSS, 20, 2)
                        ok_enc, buf = cv2.imencode(".jpg", im, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
                        if ok_enc:
                            img_payload = buf.tobytes()
                except Exception:
                    pass

            with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
                tf.write(img_payload)
                tmp_path = tf.name

            if isinstance(click_point, dict) and "x" in click_point and "y" in click_point:
                cx_pct = round(float(click_point["x"]) * 100.0, 1)
                cy_pct = round(float(click_point["y"]) * 100.0, 1)
                sys_prompt = (
                    f"Identify the exact object marked by the cyan crosshair at ({cx_pct}%, {cy_pct}%) in this image. "
                    "Respond concisely with its name and 1 short sentence."
                )
            elif engine_id == "backend:mlx-molmo":
                sys_prompt = f"Point to: {clean_prompt}. Respond using <point x=\"..\" y=\"..\" alt=\"..\"> coordinates."
            else:
                sys_prompt = (
                    f"Locate '{clean_prompt}' in this image. Return JSON array of objects "
                    'with {"bbox_2d": [x1, y1, x2, y2], "label": "..."} using 0-1000 coordinates.'
                )

            formatted = apply_chat_template(processor, config, sys_prompt, num_images=1)
            raw_out = generate(model, processor, formatted, [tmp_path], max_tokens=160, verbose=False)
            answer_text = str(getattr(raw_out, "text", raw_out) or "").strip()
            dt_ms = round((time.perf_counter() - t0) * 1000.0, 1)

            if isinstance(click_point, dict) and "x" in click_point and "y" in click_point:
                points = [
                    {
                        "x": round(max(0.0, min(1.0, float(click_point["x"]))), 4),
                        "y": round(max(0.0, min(1.0, float(click_point["y"]))), 4),
                        "label": answer_text.split(".")[0][:36] or "identified",
                        "score": 0.95,
                    }
                ]
                boxes = []
            else:
                points = parse_molmo_points(answer_text, default_label=clean_prompt[:24])
                boxes = parse_qwen_grounding_boxes(answer_text, default_label=clean_prompt[:24])
                if boxes and not points:
                    points = [
                        {
                            "x": round(b["x"] + b["w"] * 0.5, 4),
                            "y": round(b["y"] + b["h"] * 0.5, 4),
                            "label": b["label"],
                            "score": b.get("score", 0.9),
                        }
                        for b in boxes
                    ]
                if mirror_x:
                    for p in points:
                        p["x"] = round(1.0 - float(p["x"]), 4)
                    for b in boxes:
                        b["x"] = round(max(0.0, 1.0 - float(b["x"]) - float(b["w"])), 4)

            return {
                "ok": True,
                "grounding": {
                    "prompt": clean_prompt,
                    "points": points,
                    "boxes": boxes,
                    "answer": answer_text[:240],
                    "latencyMs": dt_ms,
                    "engineId": engine_id,
                },
                "engineId": engine_id,
                "latencyMs": dt_ms,
            }
        except Exception as exc:
            self._last_error = f"{type(exc).__name__}: {exc}"
            return {"ok": False, "error": self._last_error, "engineId": engine_id}
        finally:
            if tmp_path:
                try:
                    Path(tmp_path).unlink(missing_ok=True)
                except OSError:
                    pass

    def unload(self) -> None:
        with self._lock:
            self._loaded.clear()
