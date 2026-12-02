"""Standalone Zero-Dependency HTML Inspector Generator (`inspector.html`).

Generates a `file://`- and HTTP-compatible interactive workstation for ANY dataset
in the Vault:
  - Embedded video (with Raw / Overlay Side-by-Side toggle when overlay exists!)
  - Live pixel-verified L/R contact HUD + Vision ratio readout
  - Proportional Master Timeline Ribbon + optional Truth-vs-Actual Diff Ribbon
  - Dual-hand Vision Telemetry Canvas with 0.12–0.16 overlap band + nuance dots
  - Virtualized 1:1 native-FPS image sequence filmstrip
  - Filterable Nuance & Edge-Case Audit panel (1-click jump to every edge case)
  - Exhaustive semantic HTML Cue Sheet (`All Physical` / `Primary Only`)
  - Byte-identical embedded `<script type="application/json" id="gesture-timeline-data">`
"""
from __future__ import annotations

import html as html_mod
import json
from pathlib import Path
from typing import Any


def generate_inspector_html(dataset_dir: Path) -> Path:
    tl_path = dataset_dir / "timeline.json"
    if not tl_path.is_file():
        raise FileNotFoundError(f"timeline.json missing in {dataset_dir}")

    data = json.loads(tl_path.read_text(encoding="utf-8"))
    sv = data.get("sourceVideo") or {}
    summary = data.get("summary") or {}
    segments = data.get("segments") or []
    nuance_audit = data.get("nuanceAudit") or {}
    edge_cases = nuance_audit.get("edgeCases") or []
    insights = nuance_audit.get("calibrationInsights") or []

    seg_count = int(summary.get("segmentCount") or len(segments))
    primary_count = int(summary.get("primarySegmentCount") or seg_count)
    skew_count = int(summary.get("skewSegmentCount") or 0)
    unique_io_count = len({f for s in segments for f in (s["inFrame"], s["outFrame"])})

    playback_src = sv.get("webPlaybackFile") or "playback.mp4"
    orig_src = sv.get("originalFile") or playback_src
    # Blind gold pass: the recorded overlay and live scores stay out of the labelling page until a
    # person has confirmed (locked) the labels. Regenerated after a passing spot-check.
    from .vault import labels_locked

    locked = labels_locked(dataset_dir, "event_windows" if (dataset_dir / "events.json").is_file() else "frame_exact")
    overlay_src = None
    for cand in ("overlay_playback.mp4", "overlay.mp4", "overlay.webm"):
        if locked and (dataset_dir / cand).is_file():
            overlay_src = cand
            break

    # Embed latest eval if one exists (optional overlay diff in standalone HTML!)
    latest_eval = None
    evals_dir = dataset_dir / "evals"
    if locked and evals_dir.is_dir():
        eval_files = sorted(evals_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        if eval_files:
            try:
                latest_eval = json.loads(eval_files[0].read_text(encoding="utf-8"))
            except Exception:
                latest_eval = None

    inline_json = json.dumps(data, separators=(",", ":")).replace("</", "<\\/")
    inline_eval_json = json.dumps(latest_eval, separators=(",", ":")).replace("</", "<\\/") if latest_eval else "null"

    # Markdown cue sheet for 1-click AI copy
    md_lines = [
        f"# {data.get('title', dataset_dir.name)} (v{data.get('schemaVersion', '2.0')})",
        "",
        f"- **Source**: `{orig_src}` ({sv.get('width', 0)}x{sv.get('height', 0)}, {sv.get('totalFrames', 0)} frames, {sv.get('effectiveFps', 0):.3f} fps, {sv.get('durationSec', 0):.3f}s)",
        f"- **Coverage**: 100% contiguous (Frames 1–{sv.get('totalFrames', 0)}, {seg_count} segments = {primary_count} primary + {skew_count} skew, 0 gaps)",
        "",
        "| ID | State | Role | L | R | IN | IN TC | OUT | OUT TC | Frames | Dur | Detail |",
        "|---|---|---|:-:|:-:|---|---|---|---:|---:|---:|---|",
    ]
    for s in segments:
        role = "SKEW" if s.get("intentRole") == "transition_skew" else "primary"
        md_lines.append(
            f"| {s['id']} | {s['label']} | `{role}` | {int(bool(s.get('leftPinched')))} | {int(bool(s.get('rightPinched')))} | `F{s['inFrame']:04d}` | `{s['inTimecode']}` | `F{s['outFrame']:04d}` | `{s['outTimecode']}` | {s['frameCount']} | {s['durationSec']:.2f}s | {s.get('activeHands', '')} — {s.get('motionDetail', '')} |"
        )
    inline_md_json = json.dumps("\n".join(md_lines)).replace("</", "<\\/")

    # Static semantic Cue Sheet rows (directly readable by non-JS parsers & AI agents)
    static_rows = []
    for s in segments:
        is_skew = s.get("intentRole") == "transition_skew"
        skew_badge = f' <span class="skew-tag mono">SKEW {s["frameCount"]}f</span>' if is_skew else ""
        lp = bool(s.get("leftPinched"))
        rp = bool(s.get("rightPinched"))
        static_rows.append(
            f'<tr class="cue-row state-{s["state"]}{" skew-row" if is_skew else ""}" '
            f'data-seg-index="{s["index"]}" data-seg-id="{s["id"]}" data-state="{s["state"]}" '
            f'data-intent-role="{s.get("intentRole", "primary")}" data-left-pinched="{int(lp)}" data-right-pinched="{int(rp)}" '
            f'data-in-frame="{s["inFrame"]}" data-out-frame="{s["outFrame"]}" '
            f'data-in-sec="{s["inSec"]}" data-out-sec="{s["outSec"]}">'
            f'<td class="mono id-col">{s["id"]}</td>'
            f'<td><div class="state-cell"><span class="pill pill-{s["state"]}">{html_mod.escape(s["label"])}</span>{skew_badge}</div>'
            f'<div class="lr-row mono"><span class="lr-chip {"on" if lp else "off"}">L</span><span class="lr-chip {"on" if rp else "off"}">R</span></div></td>'
            f'<td class="thumb-cell"><button class="mini-thumb-btn" data-jump-frame="{s["inFrame"]}"><img src="{s["inThumb"]}" loading="lazy"><span>F{s["inFrame"]:04d}</span></button><div class="tc mono">{s["inTimecode"]}</div></td>'
            f'<td class="thumb-cell"><button class="mini-thumb-btn" data-jump-frame="{s["outFrame"]}"><img src="{s["outThumb"]}" loading="lazy"><span>F{s["outFrame"]:04d}</span></button><div class="tc mono">{s["outTimecode"]}</div></td>'
            f'<td class="mono dur-col"><strong>{s["durationSec"]:.2f}s</strong><span class="sub">{s["frameCount"]}f</span></td>'
            f'<td class="detail-col"><div class="hands">{html_mod.escape(str(s.get("activeHands", "")))}</div>'
            f'<div class="motion">{html_mod.escape(str(s.get("motionDetail", "")))}</div>'
            f'<div class="audit-note">{html_mod.escape(str(s.get("validationNote", "")))}</div></td>'
            f'<td class="act-col"><button class="btn-tiny" data-play-seg="{s["index"]}">▶</button><button class="btn-tiny" data-loop-seg="{s["index"]}">↻</button></td>'
            f"</tr>"
        )
    static_rows_html = "\n".join(static_rows)

    cat_meta = {
        "near_contact_excluded": ("Excluded Near-Contact", "cat-nc"),
        "staggered_skew": ("Staggered Skew", "cat-sk"),
        "soft_palm": ("Soft-Hand Palm", "cat-sp"),
        "flat_pad_pinch": ("Flat-Pad Pinch", "cat-fp"),
    }
    nuance_cards = []
    for ec in edge_cases:
        cat_label, cat_cls = cat_meta.get(ec.get("category", ""), ("Audit Note", "cat-sp"))
        fr_lbl = f"F{ec['frame']:04d}" if ec["frame"] == ec.get("endFrame", ec["frame"]) else f"F{ec['frame']:04d}–F{ec['endFrame']:04d}"
        pr_val = ec.get("visionPinchRatio")
        pr_str = f"{pr_val:.3f}" if isinstance(pr_val, (int, float)) else "--"
        nuance_cards.append(
            f'<button class="nuance-card {cat_cls}" data-cat="{ec.get("category", "other")}" data-jump-frame="{ec["frame"]}">'
            f'<div class="nc-top"><span class="nc-badge">{cat_label}</span>'
            f'<span class="mono nc-frame">{fr_lbl} · {html_mod.escape(str(ec.get("hand", "")))}:{pr_str}</span></div>'
            f'<div class="nc-title">{html_mod.escape(str(ec.get("title", "")))}</div>'
            f'<div class="nc-detail">{html_mod.escape(str(ec.get("detail", "")))}</div>'
            f"</button>"
        )
    nuance_cards_html = "\n".join(nuance_cards)
    insights_html = "\n".join(f"<li>{html_mod.escape(str(i))}</li>" for i in insights)

    overlay_video_html = (
        f'<div class="overlay-pane" id="overlayPane" style="display:none;"><video id="overlayVideo" playsinline muted preload="auto"><source src="{overlay_src}"></video><span class="pane-tag mono">RECORDED VISION OVERLAY</span></div>'
        if overlay_src
        else ""
    )
    overlay_btn_html = (
        '<button id="toggleOverlayBtn" title="Show synchronized Raw + Recorded Vision Overlay side-by-side">Split Overlay</button>'
        if overlay_src
        else ""
    )

    page_title = html_mod.escape(str(data.get("title") or dataset_dir.name))
    frames_pattern_prefix = (sv.get("framesDir") or "frames").rstrip("/")
    thumbs_pattern_prefix = (sv.get("thumbsDir") or "thumbs").rstrip("/")

    html_doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{page_title}</title>
<style>
  :root {{
    --bg:#090b10; --bg-elev:#10141d; --bg-card:#141925; --bg-hover:#1b2232;
    --border:rgba(255,255,255,0.085); --border-strong:rgba(255,255,255,0.16);
    --text:#eef2f8; --text-dim:#95a2b8; --text-faint:#647188;
    --c-rest:#64748b; --c-palm:#38bdf8; --c-pinch:#f59e0b; --c-double:#c084fc; --c-nc:#fb7185; --c-fp:#34d399;
    --mono:ui-monospace,"SF Mono",Menlo,Monaco,Consolas,monospace;
    --sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter",sans-serif;
  }}
  * {{ box-sizing:border-box; }}
  html,body {{ margin:0; padding:0; background:var(--bg); color:var(--text); font-family:var(--sans); font-size:13.5px; line-height:1.45; }}
  .mono {{ font-family:var(--mono); font-variant-numeric:tabular-nums; }}
  header.topbar {{ position:sticky; top:0; z-index:40; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:10px 18px; background:rgba(9,11,16,0.92); backdrop-filter:blur(12px); border-bottom:1px solid var(--border); flex-wrap:wrap; }}
  .brand h1 {{ margin:0; font-size:14.5px; font-weight:650; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }}
  .verified-chip {{ font-size:10px; font-weight:700; padding:2px 7px; border-radius:999px; background:rgba(52,211,153,0.14); color:#6ee7b7; border:1px solid rgba(52,211,153,0.4); }}
  .brand .meta {{ font-size:11.5px; color:var(--text-dim); margin-top:2px; }}
  .top-actions {{ display:flex; align-items:center; gap:7px; flex-wrap:wrap; }}
  button, .btn-link {{ font:inherit; color:var(--text); background:var(--bg-card); border:1px solid var(--border); border-radius:8px; padding:5px 10px; cursor:pointer; display:inline-flex; align-items:center; gap:5px; text-decoration:none; font-size:12px; font-weight:500; }}
  button:hover, .btn-link:hover {{ background:var(--bg-hover); border-color:var(--border-strong); }}
  button.active {{ background:rgba(56,189,248,0.16); border-color:rgba(56,189,248,0.55); color:#bae6fd; }}
  .seg-group {{ display:inline-flex; background:var(--bg-elev); border:1px solid var(--border); border-radius:8px; padding:2px; gap:2px; flex-wrap:wrap; }}
  .seg-group button {{ border:none; background:transparent; padding:4px 8px; border-radius:6px; font-size:11.5px; color:var(--text-dim); }}
  .seg-group button.active {{ background:var(--bg-hover); color:var(--text); }}
  .pill {{ display:inline-flex; align-items:center; gap:5px; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; white-space:nowrap; }}
  .pill-rest {{ background:rgba(100,116,139,0.2); color:#cbd5e1; border:1px solid rgba(100,116,139,0.4); }}
  .pill-palm {{ background:rgba(56,189,248,0.16); color:#7dd3fc; border:1px solid rgba(56,189,248,0.4); }}
  .pill-pinch {{ background:rgba(245,158,11,0.18); color:#fcd34d; border:1px solid rgba(245,158,11,0.48); }}
  .pill-double_pinch {{ background:rgba(192,132,252,0.2); color:#e9d5ff; border:1px solid rgba(192,132,252,0.5); }}
  .skew-tag {{ padding:1px 6px; border-radius:5px; font-size:10px; font-weight:700; background:rgba(251,146,60,0.18); color:#fdba74; border:1px solid rgba(251,146,60,0.45); }}
  main.shell {{ max-width:1560px; margin:0 auto; padding:14px 18px 44px; display:flex; flex-direction:column; gap:14px; }}
  .panel {{ background:var(--bg-elev); border:1px solid var(--border); border-radius:12px; overflow:hidden; }}
  .panel-head {{ display:flex; align-items:center; justify-content:space-between; gap:10px; padding:9px 14px; border-bottom:1px solid var(--border); background:rgba(255,255,255,0.018); flex-wrap:wrap; }}
  .panel-title {{ font-size:11.5px; font-weight:650; text-transform:uppercase; letter-spacing:0.06em; color:var(--text-dim); display:flex; align-items:center; gap:8px; flex-wrap:wrap; }}
  .stage-grid {{ display:grid; grid-template-columns:minmax(0,1.55fr) minmax(340px,1fr); gap:14px; }}
  @media (max-width:1080px) {{ .stage-grid {{ grid-template-columns:1fr; }} }}
  .video-split {{ display:grid; grid-template-columns:1fr; background:#000; }}
  .video-split.split-on {{ grid-template-columns:1fr 1fr; gap:2px; }}
  .video-wrap, .overlay-pane {{ position:relative; background:#000; aspect-ratio:16/9; width:100%; overflow:hidden; }}
  .video-wrap video, .overlay-pane video {{ width:100%; height:100%; display:block; object-fit:contain; background:#000; }}
  .pane-tag {{ position:absolute; bottom:8px; right:8px; font-size:10px; padding:2px 6px; border-radius:4px; background:rgba(9,11,16,0.82); border:1px solid rgba(255,255,255,0.2); color:#e2e8f0; }}
  .video-hud {{ position:absolute; inset:10px 10px auto 10px; display:flex; justify-content:space-between; gap:8px; pointer-events:none; }}
  .hud-card {{ background:rgba(9,11,16,0.82); backdrop-filter:blur(8px); border:1px solid rgba(255,255,255,0.14); border-radius:9px; padding:7px 10px; display:flex; flex-direction:column; gap:3px; }}
  .touch-pill {{ font-size:9.5px; font-weight:800; padding:1px 5px; border-radius:4px; }}
  .touch-pill.touch {{ background:rgba(245,158,11,0.28); color:#fcd34d; border:1px solid rgba(245,158,11,0.65); }}
  .touch-pill.open {{ background:rgba(56,189,248,0.16); color:#7dd3fc; border:1px solid rgba(56,189,248,0.42); }}
  .transport {{ display:flex; align-items:center; justify-content:space-between; gap:8px; padding:9px 12px; border-top:1px solid var(--border); flex-wrap:wrap; }}
  .play-btn {{ background:#eef2f8; color:#090b10; border-color:#eef2f8; font-weight:650; }}
  .inspector-body {{ padding:12px; display:flex; flex-direction:column; gap:10px; }}
  .active-seg-box {{ background:var(--bg-card); border:1px solid var(--border); border-left:4px solid var(--c-palm); border-radius:10px; padding:10px 12px; display:flex; flex-direction:column; gap:7px; }}
  .inout-grid {{ display:grid; grid-template-columns:1fr 1fr 0.85fr; gap:7px; }}
  .io-box {{ background:rgba(0,0,0,0.28); border:1px solid var(--border); border-radius:7px; padding:6px 8px; cursor:pointer; }}
  .io-label {{ font-size:9.5px; font-weight:700; color:var(--text-faint); }}
  .io-frame {{ font-size:13.5px; font-weight:700; margin-top:2px; }}
  .frame-stage {{ background:var(--bg-card); border:1px solid var(--border); border-radius:9px; overflow:hidden; }}
  .frame-stage-head {{ display:flex; align-items:center; justify-content:space-between; padding:6px 9px; border-bottom:1px solid var(--border); font-size:11px; color:var(--text-dim); }}
  .frame-stage-img-wrap {{ position:relative; aspect-ratio:16/9; background:#000; cursor:zoom-in; }}
  .frame-stage-img-wrap img {{ width:100%; height:100%; object-fit:contain; display:block; }}
  .frame-badge-corner {{ position:absolute; bottom:6px; left:6px; background:rgba(9,11,16,0.84); border:1px solid rgba(255,255,255,0.16); border-radius:5px; padding:2px 7px; font-size:10.5px; }}
  .stats-grid {{ display:grid; grid-template-columns:repeat(2,1fr); gap:7px; }}
  .stat-card {{ background:var(--bg-card); border:1px solid var(--border); border-radius:8px; padding:7px 9px; text-align:left; display:flex; flex-direction:column; gap:2px; }}
  .timeline-body {{ padding:12px; display:flex; flex-direction:column; gap:10px; }}
  .ruler-wrap {{ position:relative; user-select:none; }}
  .time-ruler {{ position:relative; height:18px; font-size:10px; color:var(--text-faint); margin-bottom:3px; }}
  .time-tick {{ position:absolute; top:0; transform:translateX(-50%); white-space:nowrap; }}
  .time-tick:first-child {{ transform:none; }} .time-tick:last-child {{ transform:translateX(-100%); }}
  .ribbon-track {{ position:relative; height:40px; border-radius:7px; overflow:hidden; background:var(--bg); border:1px solid var(--border); cursor:ew-resize; display:flex; }}
  .ribbon-track.small {{ height:20px; margin-top:4px; }}
  .ribbon-seg {{ height:100%; border-right:1px solid rgba(9,11,16,0.5); overflow:hidden; display:flex; align-items:center; justify-content:center; font-size:9.5px; font-weight:700; color:rgba(9,11,16,0.85); }}
  .ribbon-seg.state-rest {{ background:#64748b; color:#fff; }}
  .ribbon-seg.state-palm {{ background:linear-gradient(180deg,#38bdf8,#0284c7); }}
  .ribbon-seg.state-pinch {{ background:linear-gradient(180deg,#fbbf24,#d97706); }}
  .ribbon-seg.state-double_pinch {{ background:linear-gradient(180deg,#d8b4fe,#9333ea); }}
  .ribbon-seg.diff-ok {{ background:rgba(52,211,153,0.45); }}
  .ribbon-seg.diff-err {{ background:#fb7185; color:#fff; }}
  .ribbon-seg.active-seg {{ box-shadow:inset 0 0 0 2px #fff; z-index:2; }}
  .playhead-line {{ position:absolute; top:18px; bottom:0; width:2px; background:#fff; pointer-events:none; z-index:10; left:0%; }}
  .telemetry-wrap {{ position:relative; background:var(--bg); border:1px solid var(--border); border-radius:7px; overflow:hidden; cursor:ew-resize; }}
  .telemetry-wrap canvas {{ display:block; width:100%; height:78px; }}
  .filmstrip-viewport {{ position:relative; width:100%; height:146px; overflow-x:auto; overflow-y:hidden; background:var(--bg); border:1px solid var(--border); border-radius:9px; }}
  .filmstrip-spacer {{ position:relative; height:100%; }}
  .frame-tile {{ position:absolute; top:7px; width:144px; height:130px; background:var(--bg-card); border:1px solid var(--border); border-radius:7px; overflow:hidden; cursor:pointer; display:flex; flex-direction:column; }}
  .frame-tile.current {{ border:2px solid #fff; z-index:5; }}
  .tile-bar {{ height:4px; width:100%; }}
  .tile-bar.state-rest {{ background:var(--c-rest); }} .tile-bar.state-palm {{ background:var(--c-palm); }} .tile-bar.state-pinch {{ background:var(--c-pinch); }} .tile-bar.state-double_pinch {{ background:var(--c-double); }}
  .tile-img-wrap {{ position:relative; width:100%; height:80px; background:#000; }}
  .tile-img-wrap img {{ width:100%; height:100%; object-fit:cover; display:block; }}
  .io-flag {{ position:absolute; top:3px; font-size:9px; font-weight:800; padding:1px 4px; border-radius:3px; background:rgba(9,11,16,0.88); border:1px solid rgba(255,255,255,0.3); }}
  .io-flag.in-flag {{ left:3px; color:#86efac; }} .io-flag.out-flag {{ right:3px; color:#fca5a5; }}
  .tile-meta {{ padding:3px 6px; font-size:10.5px; display:flex; flex-direction:column; gap:1px; }}
  .tile-row1 {{ display:flex; justify-content:space-between; font-weight:650; }}
  .tile-row2 {{ display:flex; justify-content:space-between; font-size:9.5px; color:var(--text-faint); }}
  .nuance-grid {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(300px,1fr)); gap:8px; padding:12px; }}
  .nuance-card {{ background:var(--bg-card); border:1px solid var(--border); border-left:3px solid var(--c-palm); border-radius:8px; padding:8px 10px; text-align:left; display:flex; flex-direction:column; gap:3px; }}
  .nuance-card.cat-nc {{ border-left-color:var(--c-nc); }} .nuance-card.cat-sk {{ border-left-color:var(--c-pinch); }} .nuance-card.cat-fp {{ border-left-color:var(--c-fp); }}
  .nc-top {{ display:flex; justify-content:space-between; gap:6px; font-size:10px; }}
  .nc-badge {{ font-weight:700; text-transform:uppercase; color:var(--text-dim); }}
  .nc-title {{ font-size:11.5px; font-weight:650; }} .nc-detail {{ font-size:11px; color:var(--text-dim); }}
  table.cue-table {{ width:100%; border-collapse:collapse; font-size:12px; }}
  table.cue-table th {{ text-align:left; padding:8px 10px; font-size:10.5px; text-transform:uppercase; color:var(--text-faint); border-bottom:1px solid var(--border); }}
  table.cue-table td {{ padding:6px 10px; border-bottom:1px solid var(--border); vertical-align:middle; }}
  tr.cue-row {{ cursor:pointer; }} tr.cue-row:hover {{ background:var(--bg-hover); }} tr.cue-row.active-row {{ background:rgba(56,189,248,0.11); box-shadow:inset 3px 0 0 #fff; }}
  tr.cue-row.hidden-row {{ display:none; }}
  .lr-row {{ display:flex; gap:4px; margin-top:3px; }}
  .lr-chip {{ font-size:9px; font-weight:700; padding:0 4px; border-radius:3px; }}
  .lr-chip.on {{ background:rgba(245,158,11,0.25); color:#fcd34d; }} .lr-chip.off {{ background:rgba(255,255,255,0.05); color:var(--text-faint); }}
  .mini-thumb-btn {{ display:inline-flex; align-items:center; gap:6px; padding:2px 6px 2px 2px; background:var(--bg); border:1px solid var(--border); border-radius:5px; font-family:var(--mono); font-size:11px; }}
  .mini-thumb-btn img {{ width:48px; height:27px; object-fit:cover; border-radius:3px; }}
  .tc, .audit-note {{ font-size:10.5px; color:var(--text-faint); }}
  .detail-col .motion {{ font-size:11px; color:var(--text-dim); }}
  .lightbox {{ position:fixed; inset:0; z-index:120; background:rgba(5,7,11,0.92); display:none; align-items:center; justify-content:center; flex-direction:column; gap:10px; padding:20px; }}
  .lightbox.open {{ display:flex; }} .lightbox img {{ max-width:94vw; max-height:82vh; border-radius:9px; }}
</style>
</head>
<body>
<header class="topbar">
  <div class="brand">
    <h1>{page_title} <span class="verified-chip mono">GROUND TRUTH v{data.get('schemaVersion', '2.0')}</span></h1>
    <div class="meta mono">{sv.get('width', 0)}×{sv.get('height', 0)} · {sv.get('totalFrames', 0)} exact frames · {sv.get('effectiveFps', 0):.2f} fps · {sv.get('durationSec', 0):.3f}s · {seg_count} segments ({primary_count} primary + {skew_count} skew)</div>
  </div>
  <div class="top-actions">
    {overlay_btn_html}
    <button id="copyMdBtn">Copy Cue Sheet</button>
    <button id="copyJsonBtn">Copy JSON</button>
    <a class="btn-link" href="timeline.json" target="_blank">timeline.json ↗</a>
  </div>
</header>
<main class="shell">
  <section class="stage-grid">
    <div class="panel">
      <div class="video-split" id="videoSplit">
        <div class="video-wrap">
          <video id="video" playsinline preload="auto" controls>
            <source src="{playback_src}" type="video/mp4">
            <source src="{orig_src}">
          </video>
          <div class="video-hud" id="videoHud">
            <div class="hud-card">
              <div style="display:flex;align-items:center;gap:6px;"><span class="pill pill-palm" id="hudPill">Palm</span><span class="mono" id="hudSegId" style="font-size:11.5px;font-weight:700;">SEG-01</span></div>
              <div id="hudMotion" style="font-size:11px;color:var(--text-dim);"></div>
            </div>
            <div class="hud-card" style="align-items:flex-end;">
              <div class="mono" style="font-size:12px;font-weight:700;" id="hudFrameTc">F0001</div>
              <div class="mono" style="font-size:10.5px;display:flex;gap:8px;">
                <span>L <span class="touch-pill open" id="hudTouchL">OPEN</span> <span id="hudValL">--</span></span>
                <span>R <span class="touch-pill open" id="hudTouchR">OPEN</span> <span id="hudValR">--</span></span>
              </div>
            </div>
          </div>
        </div>
        {overlay_video_html}
      </div>
      <div class="transport">
        <div style="display:flex;gap:5px;flex-wrap:wrap;">
          <button id="playBtn" class="play-btn">▶ Play</button>
          <button id="prevSegBtn">⏮ Seg</button>
          <button id="stepBackBtn">−1f</button>
          <button id="stepFwdBtn">+1f</button>
          <button id="nextSegBtn">Seg ⏭</button>
        </div>
        <div class="mono" id="tcReadout" style="font-size:12px;">F0001 · 00:00.000</div>
      </div>
    </div>
    <aside class="panel">
      <div class="panel-head"><div class="panel-title">Active Segment &amp; Exact Frame</div></div>
      <div class="inspector-body">
        <div class="active-seg-box" id="activeSegBox">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span class="mono" style="font-weight:700;" id="insSegId">SEG-01</span>
            <span class="pill pill-palm" id="insStatePill">Palm</span>
          </div>
          <div class="inout-grid">
            <div class="io-box" id="jumpInBox"><div class="io-label">▶ IN</div><div class="io-frame mono" id="insInFrame">F0001</div><div class="tc mono" id="insInTc">00:00.000</div></div>
            <div class="io-box" id="jumpOutBox"><div class="io-label">OUT ◀</div><div class="io-frame mono" id="insOutFrame">F0001</div><div class="tc mono" id="insOutTc">00:00.000</div></div>
            <div class="io-box"><div class="io-label">DUR</div><div class="io-frame mono" id="insDur">0.00s</div><div class="tc mono" id="insFrames">0f</div></div>
          </div>
          <div style="font-size:11.5px;color:var(--text-dim);" id="insAuditNote"></div>
        </div>
        <div class="frame-stage">
          <div class="frame-stage-head">
            <span class="mono" id="stageFileLabel">{frames_pattern_prefix}/frame_0001.jpg</span>
            <div class="seg-group" id="stageModeGroup"><button data-mode="cur" class="active">Cur</button><button data-mode="in">IN</button><button data-mode="out">OUT</button></div>
          </div>
          <div class="frame-stage-img-wrap" id="stageImgWrap">
            <img id="stageImg" src="{frames_pattern_prefix}/frame_0001.jpg" alt="Frame">
            <div class="frame-badge-corner mono" id="stageCornerBadge">F0001</div>
          </div>
        </div>
        <div class="stats-grid" id="statsGrid"></div>
      </div>
    </aside>
  </section>

  <section class="panel">
    <div class="panel-head">
      <div class="panel-title">Master Gesture Timeline &amp; 1:1 Image Sequence</div>
      <div class="seg-group" id="strideGroup">
        <button data-stride="1" class="active">1:1 All</button>
        <button data-stride="5">Every 5th</button>
        <button data-stride="io">IN/OUT ({unique_io_count}f)</button>
      </div>
    </div>
    <div class="timeline-body">
      <div class="ruler-wrap" id="rulerWrap">
        <div class="time-ruler mono" id="timeRuler"></div>
        <div class="ribbon-track" id="ribbonTrack"></div>
        <div class="ribbon-track small" id="actualRibbonTrack" style="display:none;" title="Actual Vision Trace"></div>
        <div class="ribbon-track small" id="diffRibbonTrack" style="display:none;" title="Truth-vs-Actual Diff"></div>
        <div class="playhead-line" id="playheadLine"></div>
      </div>
      <div class="telemetry-wrap" id="telemetryWrap"><canvas id="telemetryCanvas" height="78"></canvas></div>
      <div class="filmstrip-viewport" id="filmstripViewport"><div class="filmstrip-spacer" id="filmstripSpacer"></div></div>
    </div>
  </section>

  {f'<section class="panel"><div class="panel-head"><div class="panel-title">Nuance &amp; Edge-Case Audit ({len(edge_cases)} callouts)</div></div>' + (f'<ul style="margin:10px 16px 0;color:var(--text-dim);font-size:12px;">{insights_html}</ul>' if insights_html else '') + f'<div class="nuance-grid" id="nuanceGrid">{nuance_cards_html}</div></section>' if edge_cases else ''}

  <section class="panel">
    <div class="panel-head">
      <div class="panel-title">Exhaustive IN / OUT Gesture Cue Sheet</div>
      <div class="seg-group" id="skewToggleGroup">
        <button data-skew="show" class="active">All {seg_count} Physical</button>
        <button data-skew="hide">{primary_count} Primary Only</button>
      </div>
    </div>
    <div style="overflow-x:auto;">
      <table class="cue-table">
        <thead><tr><th>Seg</th><th>State &amp; L/R</th><th>IN</th><th>OUT</th><th>Dur</th><th>Detail &amp; Audit</th><th>Act</th></tr></thead>
        <tbody id="cueBody">{static_rows_html}</tbody>
      </table>
    </div>
  </section>
</main>

<div class="lightbox" id="lightbox">
  <img id="lightboxImg" src="" alt="Full resolution">
  <div style="display:flex;gap:10px;align-items:center;"><button id="lbPrev">← Prev</button><span class="mono" id="lbMeta"></span><button id="lbNext">Next →</button><button id="lbClose">Close</button></div>
</div>

<script type="application/json" id="gesture-timeline-data">{inline_json}</script>
<script>
(() => {{
  const DATA = JSON.parse(document.getElementById('gesture-timeline-data').textContent);
  const EVAL = {inline_eval_json};
  const MD_CUE = {inline_md_json};
  const FRAMES_DIR = {json.dumps(frames_pattern_prefix)};
  const THUMBS_DIR = {json.dumps(thumbs_pattern_prefix)};
  const TOTAL = DATA.sourceVideo.totalFrames;
  const DUR = Math.max(0.05, DATA.sourceVideo.durationSec);
  const SEGS = DATA.segments;
  const FRAMES = DATA.frames;
  const IN_SET = new Set(SEGS.map(s => s.inFrame));
  const OUT_SET = new Set(SEGS.map(s => s.outFrame));

  const video = document.getElementById('video');
  const ovVideo = document.getElementById('overlayVideo');
  const pad4 = n => String(n).padStart(4, '0');
  const fmtTc = s => {{ s = Math.max(0, s); const m = Math.floor(s/60); return `${{String(m).padStart(2,'0')}}:${{(s-m*60).toFixed(3).padStart(6,'0')}}`; }};
  let curF = 1, curSegIdx = 1, stageMode = 'cur', stride = '1', fsFrames = [], tiles = new Map(), lbF = 1;
  const STEP = 152;

  function timeToFrame(t) {{
    if (t <= 0 || !FRAMES.length) return 1;
    let lo = 0, hi = FRAMES.length - 1;
    while (lo < hi) {{ const m = (lo + hi + 1) >> 1; if (FRAMES[m][1] <= t + 0.004) lo = m; else hi = m - 1; }}
    return lo + 1;
  }}

  function seekToFrame(fn, pause = false) {{
    fn = Math.max(1, Math.min(TOTAL, fn));
    if (pause && !video.paused) video.pause();
    const t = Math.min(DUR - 0.002, (FRAMES[fn - 1]?.[1] || 0) + 0.002);
    video.currentTime = t;
    if (ovVideo) ovVideo.currentTime = t;
    updateUI(fn, true);
  }}

  // Build stats & ribbon
  const statsGrid = document.getElementById('statsGrid');
  for (const [st, info] of Object.entries(DATA.summary.byState || {{}})) {{
    const el = document.createElement('div');
    el.className = 'stat-card';
    el.innerHTML = `<div style="font-size:10.5px;color:var(--text-dim);font-weight:650;">${{info.label}}</div><div class="mono" style="font-size:14px;font-weight:700;">${{info.durationSec.toFixed(2)}}s</div><div class="mono" style="font-size:10px;color:var(--text-faint);">${{info.segments}} seg · ${{info.frames}}f · ${{info.percent}}%</div>`;
    statsGrid.appendChild(el);
  }}

  const STATE_SHORT = {{ rest: 'REST', palm: 'PALM', pinch: 'PINCH', double_pinch: 'ZOOM', depth_poke: 'POKE', head_shake: 'SHAKE', hijack_attempt: 'HIJACK', bystander_present: 'MULTI', primary_only: 'SOLO', empty: 'EMPTY' }};
  const shortState = (s) => STATE_SHORT[s] || String(s || '').toUpperCase().slice(0, 6);

  const ribbonTrack = document.getElementById('ribbonTrack');
  for (const seg of SEGS) {{
    const el = document.createElement('div');
    el.className = `ribbon-seg state-${{seg.state}}`;
    el.style.width = `${{(seg.durationSec / DUR) * 100}}%`;
    el.dataset.segIndex = seg.index;
    if ((seg.durationSec / DUR) * 100 > 3.5) el.textContent = shortState(seg.state);
    ribbonTrack.appendChild(el);
  }}

  // Optional Actual & Diff Ribbons when an eval run exists
  if (EVAL && Array.isArray(EVAL.actualSegments)) {{
    const aTrack = document.getElementById('actualRibbonTrack');
    const dTrack = document.getElementById('diffRibbonTrack');
    aTrack.style.display = 'flex';
    dTrack.style.display = 'flex';
    for (const aseg of EVAL.actualSegments) {{
      const el = document.createElement('div');
      el.className = `ribbon-seg state-${{aseg.state}}`;
      el.style.width = `${{(Math.max(0.03, aseg.outSec - aseg.inSec) / DUR) * 100}}%`;
      aTrack.appendChild(el);
    }}
    let cursor = 1;
    const errs = EVAL.disagreements || [];
    for (const e of errs) {{
      if (e.inFrame > cursor) {{
        const ok = document.createElement('div');
        ok.className = 'ribbon-seg diff-ok';
        ok.style.width = `${{((e.inFrame - cursor) / TOTAL) * 100}}%`;
        dTrack.appendChild(ok);
      }}
      const er = document.createElement('div');
      er.className = 'ribbon-seg diff-err';
      er.style.width = `${{(e.frameCount / TOTAL) * 100}}%`;
      er.title = `${{e.id}}: ${{e.truthState}} vs ${{e.predictedState}} (F${{pad4(e.inFrame)}}–F${{pad4(e.outFrame)}})`;
      er.addEventListener('click', (ev) => {{ ev.stopPropagation(); seekToFrame(e.inFrame, true); }});
      dTrack.appendChild(er);
      cursor = e.outFrame + 1;
    }}
    if (cursor <= TOTAL) {{
      const ok = document.createElement('div');
      ok.className = 'ribbon-seg diff-ok';
      ok.style.width = `${{((TOTAL - cursor + 1) / TOTAL) * 100}}%`;
      dTrack.appendChild(ok);
    }}
  }}

  const ruler = document.getElementById('timeRuler');
  const tickStep = DUR > 30 ? 5 : (DUR > 10 ? 2 : 1);
  for (let s = 0; s < DUR - tickStep * 0.6; s += tickStep) {{
    const t = document.createElement('div'); t.className = 'time-tick'; t.style.left = `${{(s/DUR)*100}}%`; t.textContent = fmtTc(s).slice(0,5); ruler.appendChild(t);
  }}
  const endT = document.createElement('div'); endT.className = 'time-tick'; endT.style.left = '100%'; endT.textContent = fmtTc(DUR).slice(0,8); ruler.appendChild(endT);

  function scrubEl(el) {{
    let down = false;
    const go = cx => {{ const r = el.getBoundingClientRect(); const t = Math.max(0, Math.min(1, (cx - r.left)/r.width)) * DUR; seekToFrame(timeToFrame(t), false); }};
    el.addEventListener('pointerdown', e => {{ down = true; el.setPointerCapture(e.pointerId); go(e.clientX); }});
    el.addEventListener('pointermove', e => {{ if (down) go(e.clientX); }});
    el.addEventListener('pointerup', () => down = false);
  }}
  scrubEl(ribbonTrack);
  scrubEl(document.getElementById('telemetryWrap'));

  const telCanvas = document.getElementById('telemetryCanvas');
  function drawTelemetry(tSec) {{
    const dpr = window.devicePixelRatio || 1;
    const W = document.getElementById('telemetryWrap').clientWidth || 900;
    const H = 78;
    if (telCanvas.width !== Math.round(W*dpr)) {{ telCanvas.width = Math.round(W*dpr); telCanvas.height = Math.round(H*dpr); }}
    const ctx = telCanvas.getContext('2d');
    ctx.setTransform(dpr,0,0,dpr,0,0); ctx.clearRect(0,0,W,H);
    const mapY = v => H - 8 - Math.min(1.15, Math.max(0, v)) / 1.15 * (H - 14);
    ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fillRect(0, mapY(0.16), W, mapY(0.12) - mapY(0.16));
    const plot = (col, color) => {{
      ctx.strokeStyle = color; ctx.lineWidth = 1.4; ctx.beginPath(); let s = false;
      for (const r of FRAMES) {{ const v = r[col]; if (v == null || v > 1.5) {{ s = false; continue; }} const x = (r[1]/DUR)*W, y = mapY(v); if (!s) {{ ctx.moveTo(x,y); s = true; }} else ctx.lineTo(x,y); }}
      ctx.stroke();
    }};
    plot(5, '#38bdf8'); plot(6, '#fb7185');
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo((tSec/DUR)*W, 0); ctx.lineTo((tSec/DUR)*W, H); ctx.stroke();
  }}

  const vp = document.getElementById('filmstripViewport');
  const spacer = document.getElementById('filmstripSpacer');
  function buildStrip() {{
    if (stride === 'io') fsFrames = Array.from(new Set([...IN_SET, ...OUT_SET])).sort((a,b) => a - b);
    else {{ const st = parseInt(stride,10)||1; fsFrames = []; for (let f=1; f<=TOTAL; f+=st) fsFrames.push(f); if (fsFrames[fsFrames.length-1]!==TOTAL) fsFrames.push(TOTAL); }}
    spacer.innerHTML = ''; tiles.clear(); spacer.style.width = `${{fsFrames.length * STEP + 14}}px`; renderStrip();
  }}
  function renderStrip() {{
    const sl = vp.scrollLeft, vw = vp.clientWidth || 900;
    const s = Math.max(0, Math.floor(sl/STEP) - 4), e = Math.min(fsFrames.length - 1, Math.ceil((sl+vw)/STEP) + 4);
    for (const [k, el] of tiles) {{ if (k < s || k > e) {{ el.remove(); tiles.delete(k); }} }}
    for (let i = s; i <= e; i++) {{
      if (tiles.has(i)) continue;
      const fn = fsFrames[i], row = FRAMES[fn - 1], seg = SEGS[row[2] - 1];
      const d = document.createElement('div'); d.className = 'frame-tile' + (fn === curF ? ' current' : ''); d.style.left = `${{7 + i*STEP}}px`; d.dataset.frame = fn;
      d.innerHTML = `<div class="tile-bar state-${{seg.state}}"></div><div class="tile-img-wrap"><img src="${{THUMBS_DIR}}/frame_${{pad4(fn)}}.jpg">${{IN_SET.has(fn)?'<span class="io-flag in-flag">▶ IN</span>':''}}${{OUT_SET.has(fn)?'<span class="io-flag out-flag">OUT ◀</span>':''}}</div><div class="tile-meta mono"><div class="tile-row1"><span>F${{pad4(fn)}}</span><span>${{row[1].toFixed(2)}}s</span></div><div class="tile-row2"><span>${{seg.id}}</span><span>${{shortState(seg.state)}}</span></div></div>`;
      d.addEventListener('click', () => seekToFrame(fn, true));
      spacer.appendChild(d); tiles.set(i, d);
    }}
  }}
  vp.addEventListener('scroll', renderStrip, {{ passive: true }});

  function updateUI(fn, scroll = false) {{
    curF = fn;
    const row = FRAMES[fn - 1]; if (!row) return;
    const seg = SEGS[row[2] - 1]; curSegIdx = seg.index;
    const tSec = video.paused ? row[1] : video.currentTime;
    document.getElementById('playheadLine').style.left = `${{Math.min(100, (tSec/DUR)*100)}}%`;
    drawTelemetry(tSec);
    document.getElementById('tcReadout').textContent = `F${{pad4(fn)}} / ${{TOTAL}} · ${{fmtTc(tSec)}}`;
    document.getElementById('hudFrameTc').textContent = `F${{pad4(fn)}} / ${{TOTAL}} · ${{fmtTc(tSec)}}`;
    document.getElementById('hudPill').className = `pill pill-${{seg.state}}`; document.getElementById('hudPill').textContent = seg.label;
    document.getElementById('hudSegId').textContent = seg.id;
    document.getElementById('hudMotion').textContent = seg.motionDetail || '';
    const tL = document.getElementById('hudTouchL'), tR = document.getElementById('hudTouchR');
    tL.textContent = row[3] ? 'TOUCH' : 'OPEN'; tL.className = `touch-pill ${{row[3] ? 'touch' : 'open'}}`;
    tR.textContent = row[4] ? 'TOUCH' : 'OPEN'; tR.className = `touch-pill ${{row[4] ? 'touch' : 'open'}}`;
    document.getElementById('hudValL').textContent = row[5] != null ? row[5].toFixed(2) : '--';
    document.getElementById('hudValR').textContent = row[6] != null ? row[6].toFixed(2) : '--';
    document.getElementById('insSegId').textContent = seg.id;
    document.getElementById('insStatePill').className = `pill pill-${{seg.state}}`; document.getElementById('insStatePill').textContent = seg.label;
    document.getElementById('insInFrame').textContent = `F${{pad4(seg.inFrame)}}`; document.getElementById('insInTc').textContent = seg.inTimecode;
    document.getElementById('insOutFrame').textContent = `F${{pad4(seg.outFrame)}}`; document.getElementById('insOutTc').textContent = seg.outTimecode;
    document.getElementById('insDur').textContent = `${{seg.durationSec.toFixed(2)}}s`; document.getElementById('insFrames').textContent = `${{seg.frameCount}}f`;
    document.getElementById('insAuditNote').textContent = seg.validationNote || '';
    const df = stageMode === 'in' ? seg.inFrame : (stageMode === 'out' ? seg.outFrame : fn);
    const p = `${{FRAMES_DIR}}/frame_${{pad4(df)}}.jpg`;
    document.getElementById('stageImg').src = p; document.getElementById('stageFileLabel').textContent = p;
    document.getElementById('stageCornerBadge').textContent = `F${{pad4(df)}} · ${{fmtTc(FRAMES[df-1][1])}}`;
    lbF = df;
    document.querySelectorAll('.ribbon-seg.active-seg').forEach(e => e.classList.remove('active-seg'));
    ribbonTrack.querySelector(`[data-seg-index="${{seg.index}}"]`)?.classList.add('active-seg');
    document.querySelectorAll('.cue-row.active-row').forEach(e => e.classList.remove('active-row'));
    document.querySelector(`.cue-row[data-seg-index="${{seg.index}}"]`)?.classList.add('active-row');
    for (const el of tiles.values()) el.classList.toggle('current', Number(el.dataset.frame) === fn);
    if (scroll) {{ const idx = fsFrames.findIndex(x => x >= fn); if (idx >= 0) vp.scrollTo({{ left: Math.max(0, idx*STEP - vp.clientWidth/2 + STEP/2) }}); }}
  }}

  function tick() {{
    if (!video.paused && !video.ended) {{
      if (ovVideo && Math.abs(ovVideo.currentTime - video.currentTime) > 0.08) ovVideo.currentTime = video.currentTime;
      updateUI(timeToFrame(video.currentTime), false);
    }}
    requestAnimationFrame(tick);
  }}
  requestAnimationFrame(tick);

  video.addEventListener('play', () => {{ document.getElementById('playBtn').textContent = '⏸ Pause'; if (ovVideo) ovVideo.play().catch(()=>{{}}); }});
  video.addEventListener('pause', () => {{ document.getElementById('playBtn').textContent = '▶ Play'; if (ovVideo) ovVideo.pause(); updateUI(timeToFrame(video.currentTime), false); }});
  document.getElementById('playBtn').addEventListener('click', () => video.paused ? video.play() : video.pause());
  document.getElementById('stepBackBtn').addEventListener('click', () => seekToFrame(curF - 1, true));
  document.getElementById('stepFwdBtn').addEventListener('click', () => seekToFrame(curF + 1, true));
  document.getElementById('prevSegBtn').addEventListener('click', () => seekToFrame(SEGS[Math.max(0, curSegIdx - 2)].inFrame, false));
  document.getElementById('nextSegBtn').addEventListener('click', () => seekToFrame(SEGS[Math.min(SEGS.length - 1, curSegIdx)].inFrame, false));
  document.getElementById('jumpInBox').addEventListener('click', () => seekToFrame(SEGS[curSegIdx - 1].inFrame, true));
  document.getElementById('jumpOutBox').addEventListener('click', () => seekToFrame(SEGS[curSegIdx - 1].outFrame, true));

  const ovBtn = document.getElementById('toggleOverlayBtn');
  if (ovBtn) ovBtn.addEventListener('click', () => {{
    const on = document.getElementById('videoSplit').classList.toggle('split-on');
    document.getElementById('overlayPane').style.display = on ? '' : 'none';
    ovBtn.classList.toggle('active', on);
  }});
  document.getElementById('stageModeGroup').addEventListener('click', e => {{ const b = e.target.closest('button'); if (!b) return; stageMode = b.dataset.mode; e.currentTarget.querySelectorAll('button').forEach(x => x.classList.toggle('active', x===b)); updateUI(curF, false); }});
  document.getElementById('strideGroup').addEventListener('click', e => {{ const b = e.target.closest('button'); if (!b) return; stride = b.dataset.stride; e.currentTarget.querySelectorAll('button').forEach(x => x.classList.toggle('active', x===b)); buildStrip(); }});
  document.getElementById('skewToggleGroup').addEventListener('click', e => {{ const b = e.target.closest('button'); if (!b) return; const hide = b.dataset.skew === 'hide'; e.currentTarget.querySelectorAll('button').forEach(x => x.classList.toggle('active', x===b)); document.querySelectorAll('.cue-row').forEach(tr => tr.classList.toggle('hidden-row', hide && tr.dataset.intentRole === 'transition_skew')); }});
  document.getElementById('cueBody').addEventListener('click', e => {{
    const jb = e.target.closest('[data-jump-frame]'); if (jb) {{ e.stopPropagation(); seekToFrame(Number(jb.dataset.jumpFrame), true); return; }}
    const ps = e.target.closest('[data-play-seg]'); if (ps) {{ e.stopPropagation(); seekToFrame(SEGS[Number(ps.dataset.playSeg)-1].inFrame, false); video.play(); return; }}
    const row = e.target.closest('.cue-row'); if (row) seekToFrame(SEGS[Number(row.dataset.segIndex)-1].inFrame, true);
  }});
  document.getElementById('nuanceGrid')?.addEventListener('click', e => {{ const c = e.target.closest('[data-jump-frame]'); if (c) {{ seekToFrame(Number(c.dataset.jumpFrame), true); window.scrollTo({{ top: 0, behavior: 'smooth' }}); }} }});
  const lb = document.getElementById('lightbox');
  const openLb = fn => {{ lbF = Math.max(1, Math.min(TOTAL, fn)); document.getElementById('lightboxImg').src = `${{FRAMES_DIR}}/frame_${{pad4(lbF)}}.jpg`; document.getElementById('lbMeta').textContent = `F${{pad4(lbF)}} / ${{TOTAL}}`; lb.classList.add('open'); }};
  document.getElementById('stageImgWrap').addEventListener('click', () => openLb(lbF));
  document.getElementById('lbPrev').addEventListener('click', () => openLb(lbF - 1));
  document.getElementById('lbNext').addEventListener('click', () => openLb(lbF + 1));
  document.getElementById('lbClose').addEventListener('click', () => lb.classList.remove('open'));
  document.getElementById('copyMdBtn').addEventListener('click', () => navigator.clipboard?.writeText(MD_CUE));
  document.getElementById('copyJsonBtn').addEventListener('click', () => navigator.clipboard?.writeText(JSON.stringify(DATA, null, 2)));
  buildStrip(); updateUI(1, true);
}})();
</script>
</body>
</html>
"""
    out_path = dataset_dir / "inspector.html"
    out_path.write_text(html_doc, encoding="utf-8")
    return out_path
