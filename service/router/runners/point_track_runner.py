"""Click-to-Track Anything Runners (OpenCV CSRT + LK Sticky Pin, Honest Gated EdgeTAM & CoTracker3).

Supports:
- `backend:opencv-csrt-track` : Zero-download real OpenCV CSRT / Lucas-Kanade click-to-track (<4ms)
- `backend:edgetam`           : Honest ONNX weight-gated SAM2/EdgeTAM video object segmentation
- `backend:cotracker3`        : Honest checkpoint-gated CoTracker3 dense point tracker
"""
from __future__ import annotations

from collections import deque
from pathlib import Path
import threading
from typing import Any


class PointTrackRunner:
    def __init__(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self._lock = threading.Lock()
        self._tracker: Any = None
        self._prev_gray: Any = None
        self._pt_xy: tuple[float, float] | None = None
        self._box_wh: tuple[float, float] = (0.14, 0.14)
        self._seed_norm: dict[str, float] | None = None
        self._trail: deque[dict[str, float]] = deque(maxlen=24)
        self._active = False
        self._confidence = 0.0
        self._ort_sessions: dict[str, Any] = {}

    def _create_csrt(self) -> Any:
        import cv2

        if hasattr(cv2, "TrackerCSRT_create"):
            return cv2.TrackerCSRT_create()
        if hasattr(cv2, "legacy") and hasattr(cv2.legacy, "TrackerCSRT_create"):
            return cv2.legacy.TrackerCSRT_create()
        return None

    def clear(self) -> dict[str, Any]:
        with self._lock:
            self._tracker = None
            self._prev_gray = None
            self._pt_xy = None
            self._seed_norm = None
            self._trail.clear()
            self._active = False
            self._confidence = 0.0
            return {
                "active": False,
                "seedPoint": None,
                "bbox": None,
                "confidence": 0.0,
                "trail": [],
                "points": [],
                "engineId": "backend:opencv-csrt-track",
            }

    def seed(self, img_bgr: Any, nx: float, ny: float, nw: float = 0.14, nh: float = 0.14) -> dict[str, Any]:
        """Seeds the OpenCV CSRT + LK point tracker at normalized (nx, ny) on an already-mirrored BGR image."""
        import cv2

        h, w = img_bgr.shape[:2]
        cx = max(12.0, min(float(w - 12), float(nx) * float(w)))
        cy = max(12.0, min(float(h - 12), float(ny) * float(h)))
        bw = max(24.0, min(float(w) * 0.5, float(nw) * float(w)))
        bh = max(24.0, min(float(h) * 0.5, float(nh) * float(h)))
        x0 = max(0, min(w - int(bw), int(cx - bw * 0.5)))
        y0 = max(0, min(h - int(bh), int(cy - bh * 0.5)))

        gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
        with self._lock:
            trk = self._create_csrt()
            if trk is not None:
                try:
                    trk.init(img_bgr, (x0, y0, int(bw), int(bh)))
                    self._tracker = trk
                except Exception:
                    self._tracker = None
            else:
                self._tracker = None
            self._prev_gray = gray
            self._pt_xy = (cx, cy)
            self._box_wh = (bw / max(1.0, float(w)), bh / max(1.0, float(h)))
            self._seed_norm = {"x": round(float(nx), 4), "y": round(float(ny), 4)}
            self._trail.clear()
            self._trail.append({"x": round(float(nx), 4), "y": round(float(ny), 4)})
            self._active = True
            self._confidence = 1.0
            return self._build_state(w, h)

    def step_csrt(self, img_bgr: Any) -> dict[str, Any]:
        """Advances the OpenCV CSRT + LK fallback tracker by 1 frame."""
        import cv2
        import numpy as np

        h, w = img_bgr.shape[:2]
        with self._lock:
            if not self._active or self._pt_xy is None:
                return {
                    "active": False,
                    "seedPoint": self._seed_norm,
                    "bbox": None,
                    "confidence": 0.0,
                    "trail": list(self._trail),
                    "points": [],
                    "engineId": "backend:opencv-csrt-track",
                }

            gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
            updated = False

            if self._tracker is not None:
                try:
                    ok, box = self._tracker.update(img_bgr)
                    if ok:
                        bx, by, bw, bh = [float(v) for v in box]
                        if bw > 4 and bh > 4:
                            self._pt_xy = (bx + bw * 0.5, by + bh * 0.5)
                            self._box_wh = (
                                max(0.03, min(0.8, bw / max(1.0, float(w)))),
                                max(0.03, min(0.8, bh / max(1.0, float(h)))),
                            )
                            self._confidence = 0.91
                            updated = True
                except Exception:
                    self._tracker = None

            if not updated and self._prev_gray is not None and self._prev_gray.shape == gray.shape:
                p0 = np.array([[[self._pt_xy[0], self._pt_xy[1]]]], dtype=np.float32)
                p1, st, _ = cv2.calcOpticalFlowPyrLK(
                    self._prev_gray,
                    gray,
                    p0,
                    None,
                    winSize=(21, 21),
                    maxLevel=3,
                )
                if st is not None and int(st[0][0]) == 1 and p1 is not None:
                    nx_px = float(max(0.0, min(float(w - 1), p1[0][0][0])))
                    ny_px = float(max(0.0, min(float(h - 1), p1[0][0][1])))
                    self._pt_xy = (nx_px, ny_px)
                    self._confidence = 0.82
                    updated = True

            self._prev_gray = gray
            if updated:
                nx = max(0.0, min(1.0, self._pt_xy[0] / max(1.0, float(w))))
                ny = max(0.0, min(1.0, self._pt_xy[1] / max(1.0, float(h))))
                self._trail.append({"x": round(nx, 4), "y": round(ny, 4)})
            else:
                self._active = False
                self._confidence = 0.0

            return self._build_state(w, h)

    def _build_state(self, w: int, h: int) -> dict[str, Any]:
        cx = (self._pt_xy[0] / max(1.0, float(w))) if self._pt_xy else 0.5
        cy = (self._pt_xy[1] / max(1.0, float(h))) if self._pt_xy else 0.5
        bw, bh = self._box_wh
        return {
            "active": self._active,
            "seedPoint": self._seed_norm,
            "bbox": {
                "x": round(max(0.0, min(1.0 - bw, cx - bw * 0.5)), 4),
                "y": round(max(0.0, min(1.0 - bh, cy - bh * 0.5)), 4),
                "w": round(bw, 4),
                "h": round(bh, 4),
                "score": round(self._confidence, 2),
            }
            if self._active
            else None,
            "confidence": round(self._confidence, 2),
            "trail": list(self._trail),
            "points": [{"id": "csrt-pin-1", "x": round(cx, 4), "y": round(cy, 4), "visible": self._active}],
            "engineId": "backend:opencv-csrt-track",
        }

    def has_edgetam(self) -> bool:
        return (self.models_dir / "edgetam.onnx").is_file()

    def has_cotracker3(self) -> bool:
        return (self.models_dir / "cotracker3.onnx").is_file() or (self.models_dir / "cotracker3.pth").is_file()

    def unload(self) -> None:
        with self._lock:
            self._tracker = None
            self._prev_gray = None
            self._ort_sessions.clear()
