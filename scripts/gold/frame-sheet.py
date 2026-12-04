#!/usr/bin/env python3
"""Contact sheet of every real video frame in [t0, t1], stamped with its real presentation time.

  .venv-tracker/bin/python3 scripts/gold/frame-sheet.py VIDEO T0 T1 OUT.jpg [--crop x,y,w,h] [--tile 300] [--cols 6] [--every 1]

For checking gold label edges by eye (docs/QA_STUDIES.md › Checking labels when the owner asks). Recordings are
variable frame rate (MediaRecorder drops frames), so a sheet sampled at a fixed fps can land between real frames
and put an edge a frame off. This one tiles the real frames, each stamped F<index> <seconds>s in the timebase the
labelling page plays. Use it on playback.mp4 (the file the labelling page plays), never on the overlay.
--crop is in source pixels; --every 2 shows every second frame. Needs OpenCV and Pillow (.venv-tracker has both).
"""
import argparse
import cv2
from PIL import Image, ImageDraw, ImageFont

ap = argparse.ArgumentParser()
ap.add_argument("video")
ap.add_argument("t0", type=float)
ap.add_argument("t1", type=float)
ap.add_argument("out")
ap.add_argument("--crop", default=None)
ap.add_argument("--tile", type=int, default=300)
ap.add_argument("--cols", type=int, default=6)
ap.add_argument("--every", type=int, default=1)
a = ap.parse_args()

cap = cv2.VideoCapture(a.video)
cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, a.t0 - 1.0) * 1000)
frames = []
idx_guess = None
while True:
    ok = cap.grab()
    if not ok:
        break
    t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000.0
    n = int(cap.get(cv2.CAP_PROP_POS_FRAMES)) - 1
    if t < a.t0 - 1e-4:
        continue
    if t > a.t1 + 1e-4:
        break
    ok, img = cap.retrieve()
    if not ok:
        break
    frames.append((n, t, img))
frames = frames[:: max(1, a.every)]
if not frames:
    raise SystemExit("no frames in range")

crop = [int(v) for v in a.crop.split(",")] if a.crop else None
tiles = []
for n, t, img in frames:
    if crop:
        x, y, w, h = crop
        img = img[max(0, y) : y + h, max(0, x) : x + w]
    im = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    scale = a.tile / max(im.width, im.height)
    im = im.resize((max(1, int(im.width * scale)), max(1, int(im.height * scale))))
    d = ImageDraw.Draw(im)
    label = f"F{n} {t:.3f}s"
    d.rectangle([0, 0, 8 * len(label) + 6, 16], fill=(0, 0, 0))
    d.text((3, 2), label, fill=(255, 255, 0))
    tiles.append(im)

cols = min(a.cols, len(tiles))
rows = (len(tiles) + cols - 1) // cols
tw = max(t.width for t in tiles)
th = max(t.height for t in tiles)
sheet = Image.new("RGB", (cols * tw + (cols - 1) * 2, rows * th + (rows - 1) * 2), (40, 40, 40))
for i, t in enumerate(tiles):
    sheet.paste(t, ((i % cols) * (tw + 2), (i // cols) * (th + 2)))
sheet.save(a.out, quality=88)
print(f"{len(tiles)} frames {frames[0][1]:.3f}-{frames[-1][1]:.3f}s -> {a.out} ({sheet.width}x{sheet.height})")
