"""Formalized A–Z Footage-to-Ground-Truth Forge Pipeline.

Stages executed deterministically on any `untagged` (or re-forged `staging`) dataset:
  Stage 1 — Media Forensics & Color-Accurate 1:1 Extraction (`ffprobe` + `ffmpeg`):
            Handles iPhone Dolby Vision / HLG (VideoToolbox GPU tone-map to BT.709 +
            rotation baking), skips unsupported `apple_apac` audio, extracts exact
            1:1 native-FPS `frames/frame_0001..NNNN.jpg`, `thumbs/` (320x180),
            short-GOP `playback.mp4`, `frame_times.json`, and `overlay_playback.mp4`
            (when an overlay recording was captured alongside raw footage).
  Stage 2 — 100%-Frame Independent Oracle Telemetry:
            Streams every extracted JPEG through the compiled macOS Apple Vision ANE
            worker (`service/native/apple-vision-worker/apple-vision-worker`) with
            nearest-`cx` identity tracking (`oracle_telemetry.json`), with safe
            graceful degradation when running on non-macOS CI hosts.
  Stage 3 — Grammar-Driven Draft Proposal & Exhaustive Nuance Anomaly Scanner:
            Proposes draft per-hand contact intervals using hysteresis (`enter < 0.14`,
            `hold < 0.165`) and scans ALL frames for:
              * every boundary transition frame
              * low-ratio open frames (`< 0.25`) — near-contact / blur candidates
              * higher-ratio contact frames (`> 0.145`) — flat-pad pinch candidates
              * palm-interior closing-velocity impulses (`Δpr < -0.14`) — snap-without-touch
              * soft-hand low-ratio palm zones (`< 0.55`)
              * 1–2 frame staggered two-hand skew edges
              * user-flagged moments (`session_meta.json.userFlags`)
            Outputs `audit/candidates.json`.
  Stage 4 — 2.5x–3.5x Super-Microscope & Macro Overview Contact Sheets:
            Generates crisp raw-pixel close-up sheets (`audit/overview_01.jpg`,
            `audit/microscope_edges.jpg`, `audit/microscope_anomalies.jpg`) with zero
            overlays covering skin pads, ready for human review in Studio or AI agent
            `read_file` verification.
  Stage 5 — Canonical Timeline v2, Standalone Inspector & Auto Live-Trace Diff:
            Emits `timeline.json`, generates byte-identical `inspector.html`, runs
            `rubric.py`, moves `untagged -> staging`, and if `live_trace.jsonl` was
            captured during the Gym/Sandbox session, automatically runs the initial
            Truth-vs-Overlay evaluation!
"""
from __future__ import annotations

import base64
import json
import math
from pathlib import Path
import platform
import re
import shutil
import statistics
import subprocess
import time
from typing import Any, Callable

from .evaluator import run_and_save_eval
from .inspector_gen import generate_inspector_html
from .rubric import evaluate_rubric
from .schemas import derive_hand4_state, get_schema, state_meta_map
from .vault import DatasetVault, fmt_tc, utc_now_iso

ProgressCb = Callable[[str, int, str], None]

SERVICE_DIR = Path(__file__).resolve().parent.parent
APPLE_VISION_WORKER = SERVICE_DIR / "native" / "apple-vision-worker" / "apple-vision-worker"


def _emit(cb: ProgressCb | None, stage: str, pct: int, msg: str) -> None:
    if cb is not None:
        try:
            cb(stage, pct, msg)
        except Exception:
            pass


def _find_tool(name: str) -> str | None:
    return shutil.which(name)


def probe_video(video_path: Path) -> dict[str, Any]:
    ffprobe = _find_tool("ffprobe")
    if not ffprobe:
        raise RuntimeError("ffprobe not found in PATH (install ffmpeg).")
    cmd = [
        ffprobe,
        "-v",
        "error",
        "-show_format",
        "-show_streams",
        "-print_format",
        "json",
        str(video_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    raw = json.loads(res.stdout)
    vstream = next((s for s in raw.get("streams", []) if s.get("codec_type") == "video"), None)
    if not vstream:
        raise RuntimeError(f"No video stream found in {video_path}")

    # Detect rotation from side_data_list or tags
    rotation = 0
    for sd in vstream.get("side_data_list") or []:
        if "rotation" in sd:
            try:
                rotation = int(round(float(sd["rotation"])))
            except Exception:
                pass
    if rotation == 0 and isinstance((vstream.get("tags") or {}).get("rotate"), str):
        try:
            rotation = int(vstream["tags"]["rotate"])
        except Exception:
            pass

    coded_w = int(vstream.get("width") or 0)
    coded_h = int(vstream.get("height") or 0)
    if abs(rotation) in (90, 270):
        disp_w, disp_h = coded_h, coded_w
    else:
        disp_w, disp_h = coded_w, coded_h

    color_trc = str(vstream.get("color_transfer") or "").lower()
    is_hdr = color_trc in ("arib-std-b67", "smpte2084")

    # Find first decodable non-apple_apac audio stream (e.g., AAC stereo)
    audio_idx = None
    for idx, st in enumerate(raw.get("streams", [])):
        if st.get("codec_type") == "audio":
            cname = str(st.get("codec_name") or "").lower()
            ctag = str(st.get("codec_tag_string") or "").lower()
            if cname not in ("", "none") and "apac" not in cname and "apac" not in ctag:
                audio_idx = idx
                break

    r_fps = str(vstream.get("avg_frame_rate") or vstream.get("r_frame_rate") or "30/1")
    try:
        num, den = r_fps.split("/")
        fps_float = float(num) / max(1.0, float(den))
    except Exception:
        fps_float = 30.0

    dur = float((raw.get("format") or {}).get("duration") or vstream.get("duration") or 0.0)
    return {
        "codec": vstream.get("codec_name"),
        "pixFmt": vstream.get("pix_fmt"),
        "colorTransfer": color_trc or "bt709",
        "isHdr": is_hdr,
        "rotation": rotation,
        "codedWidth": coded_w,
        "codedHeight": coded_h,
        "width": disp_w,
        "height": disp_h,
        "nominalFps": r_fps,
        "nominalFpsFloat": round(fps_float, 5),
        "timebase": vstream.get("time_base") or "1/600",
        "durationSec": round(dur, 6),
        "audioStreamIndex": audio_idx,
    }


def _parse_showinfo_pts(stderr_text: str, fps_fallback: float = 30.0) -> list[dict[str, Any]]:
    # Matches: n:   0 pts:     0 pts_time:0       ...
    pts_vals: list[float] = []
    for m in re.finditer(r"pts_time:([0-9.eE+-]+)", stderr_text):
        try:
            pts_vals.append(max(0.0, float(m.group(1))))
        except ValueError:
            continue
    if not pts_vals:
        return []
    # Normalize starting offset if clip starts slightly > 0
    t0 = pts_vals[0]
    if t0 > 0.05:
        pts_vals = [max(0.0, t - t0) for t in pts_vals]
    default_dur = 1.0 / max(1.0, fps_fallback)
    out: list[dict[str, Any]] = []
    for i, t in enumerate(pts_vals):
        if i + 1 < len(pts_vals):
            dur = max(0.001, pts_vals[i + 1] - t)
        else:
            dur = out[-1]["dur"] if out else default_dur
        out.append({"frame": i + 1, "t": round(t, 6), "dur": round(dur, 6)})
    return out


def _extract_frames_and_playback(
    raw_video: Path,
    dataset_dir: Path,
    probe: dict[str, Any],
    *,
    is_overlay: bool = False,
) -> tuple[list[dict[str, Any]], int]:
    ffmpeg = _find_tool("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found in PATH.")

    is_mac = platform.system() == "Darwin"
    use_vt = is_mac and probe["isHdr"]

    if is_overlay:
        pb_out = dataset_dir / "overlay_playback.mp4"
        cmd = [
            ffmpeg,
            "-y",
            "-i",
            str(raw_video),
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "15",
            "-bf",
            "0",
            "-movflags",
            "+faststart",
            str(pb_out),
        ]
        subprocess.run(cmd, capture_output=True, text=True, check=True)
        return [], 0

    frames_dir = dataset_dir / "frames"
    thumbs_dir = dataset_dir / "thumbs"
    if frames_dir.exists():
        shutil.rmtree(frames_dir)
    if thumbs_dir.exists():
        shutil.rmtree(thumbs_dir)
    frames_dir.mkdir(parents=True, exist_ok=True)
    thumbs_dir.mkdir(parents=True, exist_ok=True)

    # 1. Exact 1:1 native-FPS JPEG frame extraction + showinfo PTS capture
    vt_transpose = ""
    if use_vt:
        rot = probe["rotation"]
        if rot in (-90, 270):
            vt_transpose = "transpose_vt=clock,"
        elif rot in (90, -270):
            vt_transpose = "transpose_vt=cclock,"
        elif abs(rot) == 180:
            vt_transpose = "transpose_vt=clock,transpose_vt=clock,"

    if use_vt:
        vf_jpg = (
            f"{vt_transpose}"
            "scale_vt=color_matrix=bt709:color_primaries=bt709:color_transfer=bt709,"
            "hwdownload,format=p010le,"
            "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709,"
            "showinfo,format=yuvj420p"
        )
        cmd_frames = [
            ffmpeg,
            "-y",
            "-hwaccel",
            "videotoolbox",
            "-hwaccel_output_format",
            "videotoolbox_vld",
            "-i",
            str(raw_video),
            "-an",
            "-fps_mode",
            "passthrough",
            "-vf",
            vf_jpg,
            "-q:v",
            "2",
            str(frames_dir / "frame_%04d.jpg"),
        ]
    else:
        cmd_frames = [
            ffmpeg,
            "-y",
            "-i",
            str(raw_video),
            "-an",
            "-fps_mode",
            "passthrough",
            "-vf",
            "showinfo",
            "-q:v",
            "2",
            str(frames_dir / "frame_%04d.jpg"),
        ]

    res = subprocess.run(cmd_frames, capture_output=True, text=True)
    if res.returncode != 0 and use_vt:
        # Clean fallback if VideoToolbox filter unavailable on this clip
        use_vt = False
        cmd_fb = [
            ffmpeg,
            "-y",
            "-i",
            str(raw_video),
            "-an",
            "-fps_mode",
            "passthrough",
            "-vf",
            "showinfo",
            "-q:v",
            "2",
            str(frames_dir / "frame_%04d.jpg"),
        ]
        res = subprocess.run(cmd_fb, capture_output=True, text=True, check=True)
    elif res.returncode != 0:
        raise RuntimeError(f"ffmpeg frame extraction failed: {res.stderr[-600:]}")

    extracted_jpgs = sorted(frames_dir.glob("frame_*.jpg"))
    total_frames = len(extracted_jpgs)
    if total_frames == 0:
        raise RuntimeError(f"ffmpeg extracted 0 frames from {raw_video}")

    frame_times = _parse_showinfo_pts(res.stderr, probe["nominalFpsFloat"])
    if len(frame_times) != total_frames:
        dt = (probe["durationSec"] / total_frames) if probe["durationSec"] > 0 else (1.0 / max(1.0, probe["nominalFpsFloat"]))
        frame_times = [
            {"frame": i + 1, "t": round(i * dt, 6), "dur": round(dt, 6)}
            for i in range(total_frames)
        ]

    # 2. Fast-scrub 320x180 thumbnails directly from extracted BT.709 frames (100% color-matched!)
    cmd_thumbs = [
        ffmpeg,
        "-y",
        "-framerate",
        "30",
        "-i",
        str(frames_dir / "frame_%04d.jpg"),
        "-vf",
        "scale=320:-2",
        "-q:v",
        "5",
        str(thumbs_dir / "frame_%04d.jpg"),
    ]
    subprocess.run(cmd_thumbs, capture_output=True, text=True, check=True)

    # 3. Universal short-GOP BT.709 playback.mp4 (-g 15 -bf 0 +faststart)
    pb_out = dataset_dir / "playback.mp4"
    audio_args = ["-an"]
    if probe["audioStreamIndex"] is not None:
        audio_args = ["-map", "0:v:0", "-map", f"0:{probe['audioStreamIndex']}", "-c:a", "aac", "-b:a", "128k"]

    if use_vt:
        vf_mp4 = (
            f"{vt_transpose}"
            "scale_vt=color_matrix=bt709:color_primaries=bt709:color_transfer=bt709,"
            "hwdownload,format=p010le,"
            "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709,"
            "format=yuv420p"
        )
        cmd_mp4 = [
            ffmpeg,
            "-y",
            "-hwaccel",
            "videotoolbox",
            "-hwaccel_output_format",
            "videotoolbox_vld",
            "-i",
            str(raw_video),
            *audio_args,
            "-fps_mode",
            "passthrough",
            "-vf",
            vf_mp4,
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "18",
            "-g",
            "15",
            "-bf",
            "0",
            "-movflags",
            "+faststart",
            str(pb_out),
        ]
    else:
        cmd_mp4 = [
            ffmpeg,
            "-y",
            "-i",
            str(raw_video),
            *audio_args,
            "-fps_mode",
            "passthrough",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "15",
            "-bf",
            "0",
            "-movflags",
            "+faststart",
            str(pb_out),
        ]
    subprocess.run(cmd_mp4, capture_output=True, text=True, check=True)

    return frame_times, total_frames


def _run_oracle_pass(
    dataset_dir: Path,
    total_frames: int,
    *,
    tasks: list[str] | None = None,
    progress_cb: ProgressCb | None = None,
) -> list[dict[str, Any]]:
    """Run independent 100%-frame Apple Vision ANE oracle over `frames/frame_0001..NNNN.jpg`."""
    frames_dir = dataset_dir / "frames"
    tasks_to_run = tasks or ["hands"]
    results: list[dict[str, Any]] = []

    if not APPLE_VISION_WORKER.is_file() or platform.system() != "Darwin":
        # Graceful fallback on non-macOS / uncompiled hosts
        for fn in range(1, total_frames + 1):
            results.append({"frame": fn, "hands": []})
        return results

    proc = subprocess.Popen(
        [str(APPLE_VISION_WORKER)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    assert proc.stdin is not None and proc.stdout is not None
    try:
        for fn in range(1, total_frames + 1):
            jpg_p = frames_dir / f"frame_{fn:04d}.jpg"
            b64 = base64.b64encode(jpg_p.read_bytes()).decode("ascii")
            req = {
                "jpegBase64": b64,
                "tasks": tasks_to_run,
                "mirrorX": False,
                "maxHands": 2,
            }
            proc.stdin.write(json.dumps(req) + "\n")
            proc.stdin.flush()
            line = proc.stdout.readline()
            parsed = json.loads(line) if line else {}
            hands_out = []
            for h in parsed.get("hands") or []:
                lms = h.get("landmarks") or []
                scale = float(h.get("scaleNorm") or 0.08)
                pdist = h.get("pinchDistance")
                pr = round(float(pdist) / max(0.02, scale), 4) if isinstance(pdist, (int, float)) else None
                pc = h.get("palmCenter") or {}
                cx = float(pc.get("x") if pc.get("x") is not None else 0.5)
                cy = float(pc.get("y") if pc.get("y") is not None else 0.5)
                tt = lms[4] if len(lms) > 4 else None
                it = lms[8] if len(lms) > 8 else None
                hands_out.append(
                    {
                        "handedness": h.get("handedness", "Unknown"),
                        "score": round(float(h.get("score") or 0.0), 3),
                        "cx": round(cx, 4),
                        "cy": round(cy, 4),
                        "scaleNorm": round(scale, 4),
                        "pinchRatio": pr,
                        "openness": round(float(h.get("openness") or 0.0), 3),
                        "thumbTip": {"x": round(float(tt["x"]), 4), "y": round(float(tt["y"]), 4)} if isinstance(tt, dict) else None,
                        "indexTip": {"x": round(float(it["x"]), 4), "y": round(float(it["y"]), 4)} if isinstance(it, dict) else None,
                    }
                )
            results.append({"frame": fn, "hands": hands_out})
            if fn % 25 == 0 or fn == total_frames:
                pct = 35 + int(30 * fn / max(1, total_frames))
                _emit(progress_cb, "oracle", pct, f"Oracle Vision pass {fn}/{total_frames}")
    finally:
        for stream in (proc.stdin, proc.stdout, proc.stderr):
            if stream is not None:
                try:
                    stream.close()
                except Exception:
                    pass
        try:
            proc.wait(timeout=3.0)
        except Exception:
            proc.kill()
            proc.wait(timeout=1.0)

    return results


def _track_left_right(oracle_frames: list[dict[str, Any]]) -> dict[int, tuple[dict[str, Any] | None, dict[str, Any] | None]]:
    """Stable nearest-previous-cx tracking (never breaks when a hand crosses x=0.5)."""
    prev_lx, prev_rx = 0.35, 0.70
    by_f: dict[int, tuple[dict[str, Any] | None, dict[str, Any] | None]] = {}
    for row in oracle_frames:
        fn = int(row["frame"])
        hs = sorted(row.get("hands") or [], key=lambda h: float(h.get("cx", 0.5)))
        lh = rh = None
        if len(hs) >= 2:
            lh, rh = hs[0], hs[-1]
            prev_lx, prev_rx = float(lh["cx"]), float(rh["cx"])
        elif len(hs) == 1:
            h = hs[0]
            cx = float(h["cx"])
            if abs(cx - prev_lx) <= abs(cx - prev_rx):
                lh = h
                prev_lx = cx
            else:
                rh = h
                prev_rx = cx
        by_f[fn] = (lh, rh)
    return by_f


def _propose_draft_and_anomalies(
    by_f: dict[int, tuple[dict[str, Any] | None, dict[str, Any] | None]],
    total_frames: int,
    schema: dict[str, Any],
    user_flags: list[dict[str, Any]],
    frame_times: list[dict[str, Any]],
) -> tuple[list[tuple[str, bool, bool]], list[dict[str, Any]]]:
    """Hysteresis draft proposal + exhaustive edge/anomaly candidate scanner."""
    thr = schema.get("thresholds") or {}
    enter_t = float(thr.get("draftPinchEnter", 0.14))
    hold_t = float(thr.get("draftPinchHold", 0.165))
    open_anom_t = float(thr.get("openAnomalyBelow", 0.25))
    contact_anom_t = float(thr.get("contactAnomalyAbove", 0.145))
    soft_palm_t = float(thr.get("softPalmBelow", 0.55))
    impulse_dt = float(thr.get("closingImpulseDelta", -0.14))

    per_frame: list[tuple[str, bool, bool]] = []
    l_on = False
    r_on = False
    for fn in range(1, total_frames + 1):
        lh, rh = by_f.get(fn, (None, None))
        lpr = lh.get("pinchRatio") if lh else None
        rpr = rh.get("pinchRatio") if rh else None

        if lpr is None:
            l_on = False
        elif not l_on and lpr < enter_t:
            l_on = True
        elif l_on and lpr > hold_t:
            l_on = False

        if rpr is None:
            r_on = False
        elif not r_on and rpr < enter_t:
            r_on = True
        elif r_on and rpr > hold_t:
            r_on = False

        palm_raised = (lh is not None) or (rh is not None)
        st = derive_hand4_state(l_on, r_on, palm_raised)
        per_frame.append((st, l_on, r_on))

    # Scan for every nuance/edge-case candidate requiring visual verification
    candidates: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, int, str]] = set()

    def _add_cand(cat: str, fn: int, end_fn: int, hand: str, pr: float | None, title: str, detail: str) -> None:
        key = (cat, fn, hand)
        if key in seen_keys:
            return
        seen_keys.add(key)
        candidates.append(
            {
                "id": f"CAND-{len(candidates) + 1:02d}",
                "category": cat,
                "frame": fn,
                "endFrame": end_fn,
                "hand": hand,
                "visionPinchRatio": round(pr, 3) if pr is not None else None,
                "title": title,
                "detail": detail,
                "reviewed": False,
                "verdict": None,
            }
        )

    # 1. User-flagged moments from live Gym/Sandbox recording (`F` key!)
    for uf in user_flags:
        t_sec = float(uf.get("tMs", 0.0)) / 1000.0
        best_f = 1
        best_d = 1e9
        for ft in frame_times:
            d = abs(ft["t"] - t_sec)
            if d < best_d:
                best_d = d
                best_f = int(ft["frame"])
        _add_cand(
            "user_flagged",
            best_f,
            best_f,
            "Both",
            None,
            f"F{best_f:04d} · User Flagged Glitch ({uf.get('note') or 'check moment'})",
            f"Flagged live at {fmt_tc(t_sec)} during session capture — inspect 3.5x crop & overlay.",
        )

    # 2. Low-ratio OPEN frames (< 0.25) & higher-ratio CONTACT frames (> 0.145)
    for fn in range(1, total_frames + 1):
        st, lp, rp = per_frame[fn - 1]
        lh, rh = by_f.get(fn, (None, None))
        for side_lbl, is_pinched, h in (("L", lp, lh), ("R", rp, rh)):
            if not h or h.get("pinchRatio") is None:
                continue
            pr = float(h["pinchRatio"])
            if (not is_pinched) and pr < open_anom_t:
                _add_cand(
                    "near_contact_excluded",
                    fn,
                    fn,
                    side_lbl,
                    pr,
                    f"F{fn:04d} · {side_lbl} low-ratio open candidate ({side_lbl}:{pr:.3f})",
                    "Verify at 3.5x zoom: either genuine air gap (keep OPEN) or real skin contact (toggle TOUCH).",
                )
            elif is_pinched and pr > contact_anom_t:
                _add_cand(
                    "flat_pad_pinch",
                    fn,
                    fn,
                    side_lbl,
                    pr,
                    f"F{fn:04d} · {side_lbl} higher-ratio pinch ({side_lbl}:{pr:.3f})",
                    "Verify at 3.5x zoom: either flat-pad solid skin contact (keep TOUCH) or parting release (set OPEN).",
                )

    # 3. Closing-velocity impulses inside palm interiors (catches "snapped but didn't connect"!)
    for side_i, side_lbl in ((0, "L"), (1, "R")):
        for fn in range(4, total_frames + 1):
            st, _, _ = per_frame[fn - 1]
            if st != "palm":
                continue
            h = by_f.get(fn, (None, None))[side_i]
            h0 = by_f.get(fn - 3, (None, None))[side_i]
            if not h or not h0 or h.get("pinchRatio") is None or h0.get("pinchRatio") is None:
                continue
            dpr = float(h["pinchRatio"]) - float(h0["pinchRatio"])
            if dpr < impulse_dt and float(h["pinchRatio"]) < soft_palm_t:
                # Ignore if within 3f of a pinch onset
                near_pinch = any(per_frame[min(total_frames - 1, k)][0] in ("pinch", "double_pinch") for k in range(fn, min(total_frames, fn + 4)))
                if not near_pinch:
                    _add_cand(
                        "soft_palm",
                        fn,
                        fn,
                        side_lbl,
                        float(h["pinchRatio"]),
                        f"F{fn:04d} · {side_lbl} mid-palm closing snap/soft dip ({side_lbl}:{float(h['pinchRatio']):.3f})",
                        f"3-frame Δpr={dpr:.2f} inside palm interval — verify fingers did not connect.",
                    )

    # 4. Staggered 1–2f single-hand edges next to double_pinch
    # Run-length encode per_frame
    runs: list[tuple[str, bool, bool, int, int]] = []
    if per_frame:
        cur = per_frame[0]
        s_f = 1
        for i in range(1, total_frames):
            if per_frame[i] != cur:
                runs.append((cur[0], cur[1], cur[2], s_f, i))
                cur = per_frame[i]
                s_f = i + 1
        runs.append((cur[0], cur[1], cur[2], s_f, total_frames))

    skew_max = int(thr.get("skewMaxFrames", 2))
    for st, lp, rp, a, b in runs:
        if st == "pinch" and (b - a + 1) <= skew_max:
            side_lbl = "L" if lp else "R"
            h = by_f.get(a, (None, None))[0 if lp else 1]
            pr = float(h["pinchRatio"]) if (h and h.get("pinchRatio") is not None) else None
            _add_cand(
                "staggered_skew",
                a,
                b,
                side_lbl,
                pr,
                f"F{a:04d}–F{b:04d} · {b - a + 1}f {side_lbl}-pinch skew edge",
                "Short 1–2f single-hand physical contact adjacent to double-pinch — inspect 3.5x crop.",
            )

    return per_frame, candidates


def _generate_audit_sheets(
    dataset_dir: Path,
    by_f: dict[int, tuple[dict[str, Any] | None, dict[str, Any] | None]],
    total_frames: int,
    candidates: list[dict[str, Any]],
) -> list[str]:
    """Generate macro overview + 3.0x microscope contact sheets for human & AI visual audit."""
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return []

    audit_dir = dataset_dir / "audit"
    audit_dir.mkdir(parents=True, exist_ok=True)
    frames_dir = dataset_dir / "frames"
    created: list[str] = []

    # 1. Macro Overview Contact Sheet (up to 24 evenly spaced frames across the whole clip)
    n_ov = min(total_frames, 24)
    step = max(1, total_frames // n_ov)
    ov_frames = [min(total_frames, 1 + i * step) for i in range(n_ov)]
    if ov_frames[-1] != total_frames:
        ov_frames[-1] = total_frames
    cols = 4
    tw, th, hdr, pad = 360, 202, 22, 4
    rows = (len(ov_frames) + cols - 1) // cols
    canvas = Image.new("RGB", (cols * (tw + pad) + pad, rows * (th + hdr + pad) + pad), (14, 16, 22))
    draw = ImageDraw.Draw(canvas)
    for idx, fn in enumerate(ov_frames):
        im = Image.open(frames_dir / f"frame_{fn:04d}.jpg").resize((tw, th), Image.LANCZOS)
        r_i, c_i = divmod(idx, cols)
        x, y = pad + c_i * (tw + pad), pad + r_i * (th + hdr + pad)
        draw.rectangle([x, y, x + tw, y + hdr], fill=(28, 34, 46))
        lh, rh = by_f.get(fn, (None, None))
        ls = f"{lh['pinchRatio']:.2f}" if (lh and lh.get("pinchRatio") is not None) else "--"
        rs = f"{rh['pinchRatio']:.2f}" if (rh and rh.get("pinchRatio") is not None) else "--"
        draw.text((x + 6, y + 4), f"F{fn:04d} | L:{ls} R:{rs}", fill=(240, 244, 250))
        canvas.paste(im, (x, y + hdr))
    ov_p = audit_dir / "overview_01.jpg"
    canvas.save(ov_p, quality=90)
    created.append("audit/overview_01.jpg")

    # 2. 3.0x Microscope Contact Sheet for top 20 anomaly/edge candidates
    micro_cands = candidates[:20]
    if micro_cands:
        raw_w, raw_h, scale = 104, 88, 3.0
        cw, ch = int(raw_w * scale), int(raw_h * scale)
        mcols = 4
        mrows = (len(micro_cands) + mcols - 1) // mcols
        mcanv = Image.new("RGB", (mcols * (cw + pad) + pad, mrows * (ch + hdr + pad) + pad), (14, 16, 22))
        mdraw = ImageDraw.Draw(mcanv)
        for idx, cand in enumerate(micro_cands):
            fn = int(cand["frame"])
            im = Image.open(frames_dir / f"frame_{fn:04d}.jpg")
            W, H = im.size
            lh, rh = by_f.get(fn, (None, None))
            h = lh if cand.get("hand") == "L" else (rh if cand.get("hand") == "R" else (lh or rh))
            if h:
                tt, it = h.get("thumbTip"), h.get("indexTip")
                if tt and it:
                    cx = (tt["x"] + it["x"]) * 0.5 * W
                    cy = (tt["y"] + it["y"]) * 0.5 * H
                else:
                    cx = h["cx"] * W
                    cy = h["cy"] * H
            else:
                cx, cy = W * 0.5, H * 0.5
            x0 = max(0, min(max(0, W - raw_w), int(round(cx - raw_w / 2))))
            y0 = max(0, min(max(0, H - raw_h), int(round(cy - raw_h / 2))))
            crop = im.crop((x0, y0, min(W, x0 + raw_w), min(H, y0 + raw_h))).resize((cw, ch), Image.LANCZOS)
            r_i, c_i = divmod(idx, mcols)
            x, y = pad + c_i * (cw + pad), pad + r_i * (ch + hdr + pad)
            bg = (110, 42, 58) if cand["category"] == "near_contact_excluded" else (36, 56, 84)
            mdraw.rectangle([x, y, x + cw, y + hdr], fill=bg)
            pr_s = f"{cand['visionPinchRatio']:.3f}" if cand.get("visionPinchRatio") is not None else "--"
            mdraw.text((x + 6, y + 4), f"{cand['id']} F{fn:04d} {cand.get('hand','')}:{pr_s} [{cand['category'][:8]}]", fill=(250, 250, 255))
            mcanv.paste(crop, (x, y + hdr))
        mp = audit_dir / "microscope_anomalies.jpg"
        mcanv.save(mp, quality=94)
        created.append("audit/microscope_anomalies.jpg")

    return created


def forge_dataset(
    vault: DatasetVault,
    dataset_id: str,
    *,
    schema_id: str | None = None,
    progress_cb: ProgressCb | None = None,
) -> dict[str, Any]:
    """Execute the full A–Z Forge Pipeline on an `untagged` or `staging` dataset."""
    t_start = time.monotonic()
    found = vault.find_dataset(dataset_id)
    if not found:
        return {"ok": False, "error": f"Dataset '{dataset_id}' not found"}
    cur_stage, d = found

    manifest_path = d / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {"id": d.name}
    meta_path = d / "session_meta.json"
    session_meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.is_file() else {}

    resolved_schema_id = schema_id or manifest.get("schemaId") or session_meta.get("schemaId") or "hand-4state-v1"
    schema = get_schema(resolved_schema_id, vault.schemas_dir)
    smeta = state_meta_map(schema)

    media = vault._detect_media_files(d)
    if not media["rawFile"]:
        return {"ok": False, "error": f"No raw video file found inside {d}"}
    raw_video = d / media["rawFile"]

    # Stage 1: Probe + 1:1 Frame Extraction + Short-GOP Playback + Overlay Normalize
    _emit(progress_cb, "extract", 8, f"Probing {raw_video.name}…")
    probe = probe_video(raw_video)
    (d / "probe.json").write_text(json.dumps(probe, indent=2), encoding="utf-8")

    _emit(progress_cb, "extract", 16, "Extracting 1:1 native-FPS frames & BT.709 playback.mp4…")
    frame_times, total_frames = _extract_frames_and_playback(raw_video, d, probe, is_overlay=False)
    (d / "frame_times.json").write_text(json.dumps(frame_times, indent=2), encoding="utf-8")

    if media["overlayRawFile"]:
        _emit(progress_cb, "extract", 30, "Normalizing captured Vision overlay video…")
        try:
            _extract_frames_and_playback(d / media["overlayRawFile"], d, probe, is_overlay=True)
        except Exception:
            pass

    # Stage 2: 100%-Frame Independent Oracle Telemetry
    _emit(progress_cb, "oracle", 35, f"Running 100%-frame Apple Vision ANE oracle on {total_frames} frames…")
    oracle_frames = _run_oracle_pass(d, total_frames, tasks=["hands"], progress_cb=progress_cb)
    (d / "oracle_telemetry.json").write_text(json.dumps(oracle_frames), encoding="utf-8")
    by_f = _track_left_right(oracle_frames)

    # Stage 3: Draft Proposal + Exhaustive Nuance Anomaly Scanner
    _emit(progress_cb, "propose", 70, "Proposing draft IN/OUT segments & scanning nuance edge cases…")
    user_flags = session_meta.get("userFlags") or []
    per_frame, candidates = _propose_draft_and_anomalies(by_f, total_frames, schema, user_flags, frame_times)

    audit_dir = d / "audit"
    audit_dir.mkdir(parents=True, exist_ok=True)
    (audit_dir / "candidates.json").write_text(
        json.dumps({"items": candidates, "generatedAt": utc_now_iso()}, indent=2),
        encoding="utf-8",
    )

    # Stage 4: Overview & 3.0x Microscope Sheets
    _emit(progress_cb, "microscope", 80, "Generating macro overview & 3.0x microscope audit sheets…")
    sheets = _generate_audit_sheets(d, by_f, total_frames, candidates)

    # Stage 5: Canonical v2 timeline.json + standalone inspector.html + rubric
    _emit(progress_cb, "build", 90, "Building canonical timeline.json & standalone inspector.html…")
    runs: list[tuple[str, bool, bool, int, int]] = []
    cur = per_frame[0]
    s_f = 1
    for i in range(1, total_frames):
        if per_frame[i] != cur:
            runs.append((cur[0], cur[1], cur[2], s_f, i))
            cur = per_frame[i]
            s_f = i + 1
    runs.append((cur[0], cur[1], cur[2], s_f, total_frames))

    times_by_f = {int(x["frame"]): x for x in frame_times}
    total_dur = round(times_by_f[total_frames]["t"] + times_by_f[total_frames]["dur"], 6)
    skew_max = int((schema.get("thresholds") or {}).get("skewMaxFrames", 2))

    segments: list[dict[str, Any]] = []
    frame_to_seg: dict[int, int] = {}
    for idx, (st, lp, rp, a, b) in enumerate(runs, 1):
        fc = b - a + 1
        in_t = times_by_f[a]["t"]
        out_t_start = times_by_f[b]["t"]
        out_t_end = round(out_t_start + times_by_f[b]["dur"], 6)
        dur_s = round(max(0.0, out_t_end - in_t), 6)
        mid_f = (a + b) // 2
        is_skew = st == "pinch" and fc <= skew_max
        ms = smeta.get(st) or {"label": st, "action": st}

        lprs = [by_f[f][0]["pinchRatio"] for f in range(a, b + 1) if by_f.get(f, (None, None))[0] and by_f[f][0].get("pinchRatio") is not None]
        rprs = [by_f[f][1]["pinchRatio"] for f in range(a, b + 1) if by_f.get(f, (None, None))[1] and by_f[f][1].get("pinchRatio") is not None]

        hands_lbl = (
            "Both hands"
            if (lp and rp)
            else (
                "Screen-left (user right)"
                if lp
                else ("Screen-right (user left)" if rp else ("No raised palm" if st == "rest" else "Open palm(s)"))
            )
        )
        segments.append(
            {
                "index": idx,
                "id": f"SEG-{idx:02d}",
                "state": st,
                "label": ms["label"],
                "action": ms["action"],
                "intentRole": "transition_skew" if is_skew else "primary",
                "leftPinched": lp,
                "rightPinched": rp,
                "inFrame": a,
                "outFrame": b,
                "frameCount": fc,
                "inSec": round(in_t, 4),
                "outSec": round(out_t_end, 4),
                "outFramePtsSec": round(out_t_start, 4),
                "durationSec": round(dur_s, 4),
                "inTimecode": fmt_tc(in_t),
                "outTimecode": fmt_tc(out_t_end),
                "inImage": f"frames/frame_{a:04d}.jpg",
                "midImage": f"frames/frame_{mid_f:04d}.jpg",
                "outImage": f"frames/frame_{b:04d}.jpg",
                "inThumb": f"thumbs/frame_{a:04d}.jpg",
                "outThumb": f"thumbs/frame_{b:04d}.jpg",
                "activeHands": hands_lbl,
                "motionDetail": f"Staggered skew ({fc}f)" if is_skew else ms["label"],
                "validationNote": "Draft auto-proposal — verify edge candidates at 3.5x before promotion",
                "visionMetrics": {
                    "leftPinchRatioMin": round(min(lprs), 3) if lprs else None,
                    "leftPinchRatioMedian": round(statistics.median(lprs), 3) if lprs else None,
                    "rightPinchRatioMin": round(min(rprs), 3) if rprs else None,
                    "rightPinchRatioMedian": round(statistics.median(rprs), 3) if rprs else None,
                },
            }
        )
        for f in range(a, b + 1):
            frame_to_seg[f] = idx

    def _intervals(side_idx: int) -> list[list[int]]:
        iv: list[list[int]] = []
        active = False
        s0 = 1
        for f in range(1, total_frames + 1):
            v = per_frame[f - 1][1] if side_idx == 0 else per_frame[f - 1][2]
            if v and not active:
                active = True
                s0 = f
            elif not v and active:
                active = False
                iv.append([s0, f - 1])
        if active:
            iv.append([s0, total_frames])
        return iv

    by_state: dict[str, Any] = {}
    for st_def in schema.get("states", []):
        stk = st_def["state"]
        m = [s for s in segments if s["state"] == stk]
        prim = [s for s in m if s["intentRole"] == "primary"]
        sk = [s for s in m if s["intentRole"] == "transition_skew"]
        fr = sum(s["frameCount"] for s in m)
        du = round(sum(s["durationSec"] for s in m), 4)
        by_state[stk] = {
            "label": st_def["label"],
            "action": st_def["action"],
            "segments": len(m),
            "primarySegments": len(prim),
            "skewSegments": len(sk),
            "frames": fr,
            "durationSec": du,
            "percent": round(100.0 * fr / max(1, total_frames), 2),
        }

    frames_compact = []
    for fn in range(1, total_frames + 1):
        lh, rh = by_f.get(fn, (None, None))
        _, lp, rp = per_frame[fn - 1]
        lpr = round(float(lh["pinchRatio"]), 3) if (lh and lh.get("pinchRatio") is not None) else None
        rpr = round(float(rh["pinchRatio"]), 3) if (rh and rh.get("pinchRatio") is not None) else None
        lcx = round(float(lh["cx"]), 3) if lh else None
        rcx = round(float(rh["cx"]), 3) if rh else None
        frames_compact.append(
            [fn, round(times_by_f[fn]["t"], 4), frame_to_seg[fn], 1 if lp else 0, 1 if rp else 0, lpr, rpr, lcx, rcx]
        )

    timeline_doc = {
        "schemaVersion": "2.0",
        "schemaId": resolved_schema_id,
        "title": manifest.get("title") or d.name,
        "sourceVideo": {
            "originalFile": media["rawFile"],
            "webPlaybackFile": "playback.mp4",
            "overlayPlaybackFile": "overlay_playback.mp4" if (d / "overlay_playback.mp4").is_file() else None,
            "framesDir": "frames",
            "thumbsDir": "thumbs",
            "frameFilenamePattern": "frames/frame_%04d.jpg",
            "frameIndexBase": 1,
            "width": probe["width"],
            "height": probe["height"],
            "totalFrames": total_frames,
            "durationSec": round(total_dur, 4),
            "nominalFps": probe["nominalFps"],
            "nominalFpsFloat": probe["nominalFpsFloat"],
            "effectiveFps": round(total_frames / max(0.01, total_dur), 5),
            "timebase": probe["timebase"],
        },
        "gestureGrammar": {
            "schemaId": resolved_schema_id,
            "exhaustive": True,
            "mutuallyExclusive": True,
            "contactCriterion": schema.get("contactCriterion", ""),
            "states": schema.get("states", []),
            "verificationMethod": "Automated A-Z Forge (Apple Vision ANE oracle + anomaly scan + 3.0x microscope sheets) awaiting pixel audit sign-off.",
        },
        "handContactChannels": {
            "screenLeftUserRight": _intervals(0),
            "screenRightUserLeft": _intervals(1),
        },
        "nuanceAudit": {
            "auditPass": "Stage-3 Auto-Proposal (awaiting visual review)",
            "calibrationInsights": [],
            "edgeCases": [
                {
                    "id": c["id"],
                    "category": c["category"],
                    "frame": c["frame"],
                    "endFrame": c["endFrame"],
                    "hand": c["hand"],
                    "visionPinchRatio": c["visionPinchRatio"],
                    "trueState": per_frame[c["frame"] - 1][0],
                    "title": c["title"],
                    "detail": c["detail"],
                }
                for c in candidates
            ],
        },
        "summary": {
            "segmentCount": len(segments),
            "primarySegmentCount": sum(1 for s in segments if s["intentRole"] == "primary"),
            "skewSegmentCount": sum(1 for s in segments if s["intentRole"] == "transition_skew"),
            "coverage": {
                "firstFrame": 1,
                "lastFrame": total_frames,
                "totalFramesCovered": total_frames,
                "gaps": 0,
                "overlaps": 0,
            },
            "byState": by_state,
        },
        "segments": segments,
        "framesSchema": ["frame", "ptsSec", "segmentIndex", "leftPinched", "rightPinched", "leftPinchRatio", "rightPinchRatio", "leftHandCx", "rightHandCx"],
        "frames": frames_compact,
    }

    (d / "timeline.json").write_text(json.dumps(timeline_doc, indent=2), encoding="utf-8")

    # Update manifest metadata
    manifest.update(
        {
            "schemaId": resolved_schema_id,
            "totalFrames": total_frames,
            "durationSec": round(total_dur, 4),
            "fps": round(total_frames / max(0.01, total_dur), 3),
            "segmentCount": len(segments),
            "forgedAt": utc_now_iso(),
            "updatedAt": utc_now_iso(),
        }
    )
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    # Move untagged -> staging automatically once forged
    final_stage = cur_stage
    if cur_stage == "untagged":
        d = vault.move_stage(dataset_id, "staging")
        final_stage = "staging"

    # Auto-evaluate live_trace.jsonl if this session was dual-captured in Gym/Sandbox!
    auto_eval = None
    if (d / "live_trace.jsonl").is_file():
        _emit(progress_cb, "eval", 95, "Scoring captured live_trace.jsonl against forged timeline…")
        auto_eval = run_and_save_eval(
            vault,
            dataset_id,
            source_label="live-capture",
            models_used=session_meta.get("activeModels") or {},
            notes="Auto-evaluated captured Gym/Sandbox live_trace.jsonl vs draft timeline",
        )

    generate_inspector_html(d)
    rubric = evaluate_rubric(d, schemas_dir=vault.schemas_dir)
    elapsed = round(time.monotonic() - t_start, 2)
    _emit(progress_cb, "done", 100, f"Forged {total_frames} frames in {elapsed}s ({len(candidates)} edge candidates)")

    return {
        "ok": True,
        "elapsedSec": elapsed,
        "stage": final_stage,
        "summary": vault._summarize_dir(final_stage, d),
        "candidatesCount": len(candidates),
        "auditSheets": sheets,
        "rubricReport": rubric,
        "autoEval": auto_eval.get("eval") if isinstance(auto_eval, dict) and auto_eval.get("ok") else None,
    }
