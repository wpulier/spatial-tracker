"""Frame sheets from the ORIGINAL video: how an agent drafts and checks a benchmark without watching video.

    GET /api/datasets/<id>/sheet?from=2&to=8&fps=4          a contact sheet (JPEG), every tile stamped with its time
    GET /api/datasets/<id>/sheet?window=3&pad=0.5&fps=10    the IN and OUT boundaries of drafted window 3, side by side

Tiles come from the original footage only (playback.mp4, the same footage re-encoded, or raw.*): never the
overlay, the trace or a score, so a drafted benchmark can't be shaped by what the system did. In a strip the
tile nearest the window's IN (or OUT) is outlined, so an agent can see whether the boundary sits on the frame
where the gesture actually starts (or ends) and nudge it before a person reviews it.
"""
from __future__ import annotations

import io
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

MAX_TILES = 60
SOURCES = ("playback.mp4", "raw.mp4", "raw.mov", "raw.webm", "raw.mkv")


def original_video(clip_dir: Path) -> Path | None:
    return next((clip_dir / n for n in SOURCES if (clip_dir / n).is_file()), None)


def _pil() -> Any:
    try:
        from PIL import Image, ImageDraw, ImageFont  # noqa: F401

        import PIL

        return PIL
    except ImportError as exc:
        raise RuntimeError("Frame sheets need Pillow: .venv-tracker/bin/pip install -r service/requirements-cv.txt") from exc


def _grab(video: Path, times: list[float], width: int) -> list[Any]:
    """One frame per time (nearest decodable frame at or after it), scaled to `width`."""
    _pil()
    from PIL import Image

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found in PATH (install ffmpeg)")
    out = []
    with tempfile.TemporaryDirectory() as tmp:
        for i, t in enumerate(times):
            if t < 0:  # before the clip starts: a blank tile, not a repeat of the first frame
                out.append(None)
                continue
            dest = Path(tmp) / f"{i:03d}.jpg"
            subprocess.run(
                [ffmpeg, "-v", "error", "-ss", f"{max(0.0, t):.3f}", "-i", str(video), "-frames:v", "1",
                 "-vf", f"scale={width}:-2", "-q:v", "3", "-y", str(dest)],
                capture_output=True, timeout=30, check=False,
            )
            out.append(Image.open(dest).convert("RGB") if dest.is_file() else None)
    return out


def _compose(tiles: list[Any], labels: list[str], cols: int, width: int, title: str, marks: set[int] | None = None) -> bytes:
    from PIL import Image, ImageDraw, ImageFont

    h = next((t.height for t in tiles if t is not None), int(width * 9 / 16))
    rows = max(1, -(-len(tiles) // cols))
    head = 30
    sheet = Image.new("RGB", (cols * width, head + rows * (h + 20)), (18, 20, 26))
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.load_default(size=14)
        small = ImageFont.load_default(size=13)
    except TypeError:  # very old Pillow
        font = small = ImageFont.load_default()
    draw.text((8, 7), title, fill=(235, 235, 240), font=font)
    for i, (tile, label) in enumerate(zip(tiles, labels)):
        x, y = (i % cols) * width, head + (i // cols) * (h + 20)
        if tile is not None:
            sheet.paste(tile, (x, y))
        else:
            draw.rectangle([x, y, x + width - 1, y + h - 1], outline=(90, 90, 90))
        if marks and i in marks:
            draw.rectangle([x + 1, y + 1, x + width - 2, y + h - 2], outline=(255, 196, 0), width=4)
        draw.text((x + 6, y + h + 2), label, fill=(255, 196, 0) if marks and i in marks else (200, 200, 205), font=small)
    buf = io.BytesIO()
    sheet.save(buf, "JPEG", quality=85)
    return buf.getvalue()


def contact_sheet(clip_dir: Path, *, start: float, end: float, fps: float = 2.0, cols: int = 6, width: int = 240, duration: float | None = None) -> dict[str, Any]:
    video = original_video(clip_dir)
    if video is None:
        return {"ok": False, "error": "No original video in this clip"}
    if duration:
        end = min(end, max(0.0, duration - 0.05))  # the last decodable frame, not the end of the file
    if end <= start:
        return {"ok": False, "error": "'to' must be after 'from'"}
    step = 1.0 / max(0.1, fps)
    n = int((end - start) / step) + 1
    if n > MAX_TILES:
        step = (end - start) / (MAX_TILES - 1)
        n = MAX_TILES
    times = [round(start + i * step, 3) for i in range(n)]
    tiles = _grab(video, times, width)
    title = f"{clip_dir.name} · original video ({video.name}) · {start:.2f} to {end:.2f} s, every {step:.2f} s"
    return {"ok": True, "jpeg": _compose(tiles, [f"{t:.2f} s" for t in times], cols, width, title), "times": times, "source": video.name}


def boundary_strips(clip_dir: Path, window: dict[str, Any], *, index: int, pad: float = 0.5, fps: float = 10.0, width: int = 200) -> dict[str, Any]:
    """Frames around a drafted window's IN and OUT, the boundary tile outlined in each row."""
    video = original_video(clip_dir)
    if video is None:
        return {"ok": False, "error": "No original video in this clip"}
    try:
        t_in, t_out = float(window["startSec"]), float(window["endSec"])
    except (KeyError, TypeError, ValueError):
        return {"ok": False, "error": f"Window {index} has no startSec/endSec"}
    step = 1.0 / max(1.0, fps)
    k = max(1, int(round(pad / step)))
    cols = 2 * k + 1
    times = [round(t_in + (i - k) * step, 3) for i in range(cols)] + [round(t_out + (i - k) * step, 3) for i in range(cols)]
    tiles = _grab(video, times, width)
    labels = [("IN " if i == k else "") + (f"{t:.2f} s" if t >= 0 else "before start") for i, t in enumerate(times[:cols])]
    labels += [("OUT " if i == k else "") + f"{t:.2f} s" for i, t in enumerate(times[cols:])]
    title = (
        f"{clip_dir.name} · window {index} '{window.get('kind')}' {t_in:.2f} to {t_out:.2f} s · top: IN, bottom: OUT · "
        f"original video ({video.name}) · {step * 1000:.0f} ms apart"
    )
    return {"ok": True, "jpeg": _compose(tiles, labels, cols, width, title, marks={k, cols + k}), "times": times, "source": video.name}
