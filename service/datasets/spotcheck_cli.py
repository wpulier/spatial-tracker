"""Lightweight Blind 50-Frame Human Spot-Checker for Frame-Exact Datasets.

Designed to answer one question cleanly (~3 minutes in Chrome or CLI):
  "Do a human's blind judgements of ~50 frames near gesture changes agree >= 90% with `timeline.json`?"

Rules (v4.1 Build Note #5):
  - Strictly blind: displays raw frame + 3.5x crops with ZERO model/Apple-Vision ratios shown.
  - Still-frame keys ONLY: R (Rest), P (Palm), 1 (Pinch), 2 (Double Pinch). No S/D hotkeys.
  - A +/-1-frame difference at a gesture boundary counts as agreement, but most sampled frames sit
    1-2 frames inside a boundary, where that tolerance cannot apply, so boundaries labeled 2+ frames
    early or late are caught.
  - Pass bar: >= 90.0% agreement. Fail -> relabel boundaries (do not build extra tooling).
"""
from __future__ import annotations

import argparse
import html
import json
from pathlib import Path
import sys
from typing import Any

SERVICE_DIR = Path(__file__).resolve().parent.parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from datasets.rubric import evaluate_rubric
from datasets.vault import DatasetVault, fmt_tc, sha256_full, utc_now_iso

VALID_STILL_STATES = ("rest", "palm", "pinch", "double_pinch")


def _even_pick(pool: list[int], k: int) -> list[int]:
    """Deterministically take k items spread evenly across pool (order preserved)."""
    if k <= 0 or not pool:
        return []
    if len(pool) <= k:
        return list(pool)
    step = len(pool) / float(k)
    return [pool[min(len(pool) - 1, int(i * step))] for i in range(k)]


def build_spotcheck_sample(dataset_dir: Path, count: int = 50) -> list[dict[str, Any]]:
    """Deterministically select ~50 frames that can actually catch label errors.

    Mix (for count=50):
      - ~60% "inside boundary" frames: 1-2 frames inside each side of every labeled state
        change. Both neighbours share the label there, so the +/-1 tolerance cannot apply and
        a boundary labeled 2+ frames early or late shows up as a disagreement.
      - ~25% flagged edge cases from audit/candidates.json and timeline nuanceAudit.
      - ~15% exact boundary frames (where +/-1 tolerance applies).

    Returns blind items (NO truth state or oracle ratios) so the UI cannot leak the answer key.
    """
    tl_path = dataset_dir / "timeline.json"
    if not tl_path.is_file():
        raise FileNotFoundError(f"timeline.json not found in {dataset_dir}")
    tl = json.loads(tl_path.read_text(encoding="utf-8"))
    frames = tl.get("frames") or []
    seg_by_idx = {int(s["index"]): s for s in (tl.get("segments") or []) if "index" in s}
    n = len(frames)
    if n == 0:
        return []

    def _state(fn: int) -> str | None:
        if fn < 1 or fn > n:
            return None
        row = frames[fn - 1]
        seg = seg_by_idx.get(int(row[2])) if len(row) > 2 else None
        return str(seg.get("state")) if seg else None

    # Labeled state changes: frame b where state(b) != state(b-1)
    boundaries = [fn for fn in range(2, n + 1) if _state(fn) != _state(fn - 1)]

    inside: list[int] = []
    for b in boundaries:
        for fn in (b - 2, b + 1):  # 2 frames before the change, 1 frame after it
            if 1 < fn < n and _state(fn - 1) == _state(fn) == _state(fn + 1) and fn not in inside:
                inside.append(fn)

    flagged: list[int] = []
    cand_path = dataset_dir / "audit" / "candidates.json"
    if cand_path.is_file():
        try:
            cand_doc = json.loads(cand_path.read_text(encoding="utf-8"))
            items = cand_doc.get("items") if isinstance(cand_doc, dict) else cand_doc
            for it in items or []:
                f0 = int(it.get("frame") or 0)
                f1 = int(it.get("endFrame") or f0)
                fn = (f0 + f1) // 2
                if 1 <= fn <= n and fn not in flagged:
                    flagged.append(fn)
        except (ValueError, TypeError, json.JSONDecodeError):
            pass
    for ec in (tl.get("nuanceAudit") or {}).get("edgeCases") or []:
        fn = (int(ec.get("frame") or 1) + int(ec.get("endFrame") or ec.get("frame") or 1)) // 2
        if 1 <= fn <= n and fn not in flagged:
            flagged.append(fn)

    target = min(count, n)
    want_flagged = min(len(flagged), round(target * 0.25))
    want_exact = min(len(boundaries), round(target * 0.15))
    want_inside = target - want_flagged - want_exact

    picked: list[int] = []
    for fn in _even_pick(inside, want_inside) + _even_pick(flagged, want_flagged) + _even_pick(boundaries, want_exact):
        if fn not in picked:
            picked.append(fn)
    # Top up (collisions or short pools) from the remaining candidates, then segment midpoints.
    fallback = [fn for fn in inside + flagged + boundaries if fn not in picked]
    fallback += [
        (int(s.get("inFrame") or 1) + int(s.get("outFrame") or 1)) // 2 for s in (tl.get("segments") or [])
    ]
    for fn in fallback:
        if len(picked) >= target:
            break
        if 1 <= fn <= n and fn not in picked:
            picked.append(fn)
    picked.sort()

    # Deterministic interleave order (not chronological) so each frame is judged independently
    interleaved: list[int] = []
    stride = 7
    used: set[int] = set()
    cur = 0
    while len(interleaved) < len(picked):
        while picked[cur] in used:
            cur = (cur + 1) % len(picked)
        interleaved.append(picked[cur])
        used.add(picked[cur])
        cur = (cur + stride) % len(picked)

    items: list[dict[str, Any]] = []
    for order_idx, fn in enumerate(interleaved, start=1):
        row = frames[fn - 1]
        pts = float(row[1]) if len(row) > 1 else 0.0
        items.append(
            {
                "index": order_idx,
                "frame": fn,
                "ptsSec": round(pts, 4),
                "timecode": fmt_tc(pts),
                "imageRel": f"frames/frame_{fn:04d}.jpg",
            }
        )
    return items


def score_spotcheck_answers(
    dataset_dir: Path,
    *,
    reviewed_by: str,
    answers: list[dict[str, Any]],
    pass_bar_pct: float = 90.0,
) -> dict[str, Any]:
    """Score blind human answers against `timeline.json` with +/-1f boundary tolerance."""
    reviewer = (reviewed_by or "").strip()
    if not reviewer or reviewer.lower() in ("agent", "auto", "ai"):
        raise ValueError("reviewedBy must be a named human reviewer (not 'agent'/'auto'/'ai').")

    tl_path = dataset_dir / "timeline.json"
    if not tl_path.is_file():
        raise FileNotFoundError(f"timeline.json not found in {dataset_dir}")
    tl = json.loads(tl_path.read_text(encoding="utf-8"))
    frames = tl.get("frames") or []
    seg_by_idx = {int(s["index"]): s for s in (tl.get("segments") or []) if "index" in s}
    n = len(frames)

    def _truth_at(fn: int) -> str | None:
        if fn < 1 or fn > n:
            return None
        row = frames[fn - 1]
        seg = seg_by_idx.get(int(row[2])) if len(row) > 2 else None
        return str(seg.get("state")) if seg else None

    exact_agreements = 0
    tolerant_agreements = 0
    scored_items: list[dict[str, Any]] = []
    disagreements: list[dict[str, Any]] = []

    for ans in answers:
        fn = int(ans.get("frame") or 0)
        human_state = str(ans.get("state") or "").strip().lower()
        if fn < 1 or fn > n or human_state not in VALID_STILL_STATES:
            continue
        t_cur = _truth_at(fn)
        t_prev = _truth_at(fn - 1)
        t_next = _truth_at(fn + 1)
        is_exact = human_state == t_cur
        # Build Note #5: +/-1-frame difference at a gesture boundary counts as agreement
        is_boundary_match = (not is_exact) and (human_state == t_prev or human_state == t_next)
        agreed = is_exact or is_boundary_match
        if is_exact:
            exact_agreements += 1
        if agreed:
            tolerant_agreements += 1

        entry = {
            "frame": fn,
            "ptsSec": round(float(frames[fn - 1][1]), 4) if len(frames[fn - 1]) > 1 else 0.0,
            "humanState": human_state,
            "labelState": t_cur,
            "neighborStates": [s for s in (t_prev, t_next) if s is not None],
            "matchKind": "exact" if is_exact else ("boundary_1f" if is_boundary_match else "disagree"),
            "agreed": agreed,
        }
        scored_items.append(entry)
        if not agreed:
            disagreements.append(entry)

    total = len(scored_items)
    if total == 0:
        raise ValueError("No valid answers submitted.")

    exact_pct = round(100.0 * exact_agreements / total, 2)
    agree_pct = round(100.0 * tolerant_agreements / total, 2)
    passed = agree_pct >= pass_bar_pct

    report = {
        "schemaVersion": "1.0",
        "reviewedBy": reviewer,
        "reviewedAt": utc_now_iso(),
        "totalChecked": total,
        "exactAgreements": exact_agreements,
        "boundaryTolerantAgreements": tolerant_agreements,
        "exactAgreementPct": exact_pct,
        "agreementPct": agree_pct,
        "passBarPct": pass_bar_pct,
        "boundaryToleranceFrames": 1,
        # Locks the exact labels this check validated; a later edit to timeline.json voids it.
        "labelsFile": "timeline.json",
        "labelsSha256": sha256_full(tl_path),
        "passed": passed,
        "recommendation": (
            "PASS (>=90%): Labels locked. Patching any disagreed frame unlocks them (the clip turns INVALID) until a new spot-check passes."
            if passed
            else "FAIL (<90%): Relabel gesture boundaries, then run a new spot-check."
        ),
        "disagreements": disagreements,
        "items": scored_items,
    }
    audit_dir = dataset_dir / "audit"
    audit_dir.mkdir(parents=True, exist_ok=True)
    (audit_dir / "human_spotcheck.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    if (dataset_dir / "inspector.html").is_file():
        # Labels are locked now (if passed), so the standalone inspector may show the overlay and live scores.
        from datasets.inspector_gen import generate_inspector_html

        generate_inspector_html(dataset_dir)
    evaluate_rubric(dataset_dir)
    return report


def render_spotcheck_html(dataset_id: str, title: str, items: list[dict[str, Any]]) -> str:
    """Self-contained zero-dependency blind 50-frame spot-checker served by :8770."""
    safe_id = html.escape(dataset_id)
    safe_title = html.escape(title)
    payload_json = json.dumps({"datasetId": dataset_id, "items": items}).replace("</", "<\\/")
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Blind 50-Frame Spot-Check · {safe_title}</title>
<style>
  :root {{ --bg:#06080e; --panel:#0d1320; --border:rgba(255,255,255,.12); --text:#f1f5f9; --dim:#94a3b8; }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; background:var(--bg); color:var(--text); font-family:ui-sans-serif,-apple-system,system-ui,sans-serif; }}
  .wrap {{ max-width:1180px; margin:0 auto; padding:20px; display:grid; gap:14px; }}
  .bar {{ display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; background:var(--panel); border:1px solid var(--border); border-radius:14px; padding:12px 16px; }}
  .mono {{ font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }}
  .stage {{ display:grid; grid-template-columns:1.5fr 1fr; gap:14px; background:var(--panel); border:1px solid var(--border); border-radius:14px; padding:14px; }}
  @media (max-width:900px) {{ .stage {{ grid-template-columns:1fr; }} }}
  img.full {{ width:100%; border-radius:10px; border:1px solid var(--border); background:#000; display:block; cursor:crosshair; }}
  canvas.loupe {{ width:100%; aspect-ratio:4/3; border-radius:10px; border:1px solid var(--border); background:#000; display:block; }}
  .btns {{ display:grid; grid-template-columns:repeat(4,1fr); gap:10px; }}
  button.choice {{ padding:14px 10px; border-radius:12px; border:1px solid var(--border); background:#111827; color:var(--text); font-weight:700; font-size:14px; cursor:pointer; }}
  button.choice:hover {{ border-color:#fff; }}
  button.c-rest {{ border-color:rgba(148,163,184,.5); }}
  button.c-palm {{ border-color:rgba(56,189,248,.6); color:#7dd3fc; }}
  button.c-pinch {{ border-color:rgba(245,158,11,.6); color:#fcd34d; }}
  button.c-double {{ border-color:rgba(168,85,247,.6); color:#d8b4fe; }}
  button.active {{ box-shadow:0 0 0 2px #fff inset; }}
  input.rev {{ background:#06080e; border:1px solid var(--border); border-radius:8px; padding:7px 10px; color:#fff; font-size:13px; width:180px; }}
  button.submit {{ padding:9px 16px; border-radius:10px; border:none; background:#10b981; color:#042f2e; font-weight:800; cursor:pointer; }}
  button.submit:disabled {{ opacity:.4; cursor:not-allowed; }}
  .res {{ background:var(--panel); border:1px solid var(--border); border-radius:14px; padding:16px; display:none; }}
  table {{ width:100%; border-collapse:collapse; font-size:12px; margin-top:10px; }}
  th,td {{ padding:6px 8px; border-bottom:1px solid var(--border); text-align:left; }}
</style>
</head>
<body>
<div class="wrap">
  <div class="bar">
    <div>
      <div style="font-weight:700;font-size:15px;">Blind 50-Frame Answer-Key Spot-Check · {safe_title}</div>
      <div style="color:var(--dim);font-size:12px;margin-top:2px;">Strictly blind (zero model numbers shown) · Keys: <span class="mono">R</span> Rest · <span class="mono">P</span> Palm · <span class="mono">1</span> Pinch · <span class="mono">2</span> Double Pinch · <span class="mono">←/→</span> Prev/Next · Click full image to aim 3.5× loupe</div>
    </div>
    <div style="display:flex;align-items:center;gap:10px;">
      <input id="reviewer" class="rev" placeholder="Your name (e.g. Will)" value="Will" />
      <span id="prog" class="mono" style="font-size:13px;color:#7dd3fc;">0 / {len(items)}</span>
      <button id="submitBtn" class="submit" disabled>Finish &amp; Score</button>
    </div>
  </div>

  <div class="stage" id="stage">
    <div>
      <div class="mono" id="frameMeta" style="font-size:12px;color:var(--dim);margin-bottom:6px;"></div>
      <img id="fullImg" class="full" alt="Blind frame" />
    </div>
    <div style="display:flex;flex-direction:column;gap:8px;">
      <div class="mono" style="font-size:11px;color:var(--dim);">3.5× MAGNIFIER (CLICK LEFT IMAGE TO INSPECT FINGERTIPS)</div>
      <canvas id="loupe" class="loupe" width="520" height="390"></canvas>
      <div style="color:var(--dim);font-size:12px;line-height:1.45;">
        <strong>Strict contact rule:</strong><br/>
        • <b>Palm (P)</b>: 1 or 2 hands up, clear gap between thumb &amp; index<br/>
        • <b>Pinch (1)</b>: 1 hand thumb+index skin-to-skin contact (even if other palm is up)<br/>
        • <b>Double Pinch (2)</b>: Both hands touching skin-to-skin<br/>
        • <b>Rest (R)</b>: No hands raised / idle<br/>
        <em>(±1-frame difference at a transition boundary counts as agreement; pass bar = 90%.)</em>
      </div>
    </div>
  </div>

  <div class="btns" id="btnRow">
    <button class="choice c-rest" data-state="rest">R · Rest</button>
    <button class="choice c-palm" data-state="palm">P · Palm / Cursor</button>
    <button class="choice c-pinch" data-state="pinch">1 · Pinch (1H Pan)</button>
    <button class="choice c-double" data-state="double_pinch">2 · Double Pinch (2H Zoom)</button>
  </div>

  <div class="res" id="resultBox"></div>
</div>
<script id="spotcheck-data" type="application/json">{payload_json}</script>
<script>
const DATA = JSON.parse(document.getElementById('spotcheck-data').textContent);
const ITEMS = DATA.items || [];
const ANSWERS = new Map();
let idx = 0;
let focusX = 0.5, focusY = 0.62;

const fullImg = document.getElementById('fullImg');
const loupe = document.getElementById('loupe');
const lctx = loupe.getContext('2d');
const prog = document.getElementById('prog');
const meta = document.getElementById('frameMeta');
const submitBtn = document.getElementById('submitBtn');
const resultBox = document.getElementById('resultBox');

function drawLoupe() {{
  if (!fullImg.naturalWidth) return;
  const sw = fullImg.naturalWidth / 3.5;
  const sh = sw * (loupe.height / loupe.width);
  const sx = Math.max(0, Math.min(fullImg.naturalWidth - sw, focusX * fullImg.naturalWidth - sw / 2));
  const sy = Math.max(0, Math.min(fullImg.naturalHeight - sh, focusY * fullImg.naturalHeight - sh / 2));
  lctx.clearRect(0, 0, loupe.width, loupe.height);
  lctx.drawImage(fullImg, sx, sy, sw, sh, 0, 0, loupe.width, loupe.height);
}}

function render() {{
  const it = ITEMS[idx];
  if (!it) return;
  meta.textContent = `Item ${{idx + 1}} of ${{ITEMS.length}} · Frame F${{String(it.frame).padStart(4,'0')}} · ${{it.timecode}}`;
  fullImg.src = `/api/datasets/${{encodeURIComponent(DATA.datasetId)}}/files/${{it.imageRel}}`;
  const cur = ANSWERS.get(it.frame);
  document.querySelectorAll('button.choice').forEach(b => {{
    b.classList.toggle('active', b.dataset.state === cur);
  }});
  prog.textContent = `${{ANSWERS.size}} / ${{ITEMS.length}}`;
  submitBtn.disabled = ANSWERS.size < ITEMS.length;
}}

fullImg.onload = drawLoupe;
fullImg.addEventListener('click', (e) => {{
  const r = fullImg.getBoundingClientRect();
  focusX = (e.clientX - r.left) / r.width;
  focusY = (e.clientY - r.top) / r.height;
  drawLoupe();
}});

function choose(st) {{
  const it = ITEMS[idx];
  if (!it) return;
  ANSWERS.set(it.frame, st);
  if (idx + 1 < ITEMS.length) idx++;
  render();
}}

document.querySelectorAll('button.choice').forEach(b => {{
  b.addEventListener('click', () => choose(b.dataset.state));
}});

window.addEventListener('keydown', (e) => {{
  if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (k === 'r') choose('rest');
  else if (k === 'p') choose('palm');
  else if (k === '1') choose('pinch');
  else if (k === '2') choose('double_pinch');
  else if (e.key === 'ArrowLeft' && idx > 0) {{ idx--; render(); }}
  else if (e.key === 'ArrowRight' && idx + 1 < ITEMS.length) {{ idx++; render(); }}
}});

submitBtn.addEventListener('click', async () => {{
  const reviewedBy = (document.getElementById('reviewer').value || '').trim();
  if (!reviewedBy) {{ alert('Please enter your name before submitting.'); return; }}
  submitBtn.disabled = true;
  submitBtn.textContent = 'Scoring...';
  const answers = ITEMS.map(it => ({{ frame: it.frame, state: ANSWERS.get(it.frame) }}));
  const res = await fetch(`/api/datasets/${{encodeURIComponent(DATA.datasetId)}}/spotcheck`, {{
    method: 'POST',
    headers: {{ 'Content-Type': 'application/json', 'X-SpatialTracker': 'control' }},
    body: JSON.stringify({{ reviewedBy, answers }}),
  }});
  const data = await res.json();
  submitBtn.textContent = 'Saved';
  resultBox.style.display = 'block';
  if (!data.ok) {{
    resultBox.innerHTML = `<div style="color:#f87171;font-weight:700;">Error: ${{data.error}}</div>`;
    return;
  }}
  const r = data.spotCheck;
  const rows = (r.disagreements || []).map(d =>
    `<tr><td class="mono">F${{String(d.frame).padStart(4,'0')}}</td><td class="mono">${{d.ptsSec.toFixed(2)}}s</td><td>${{d.humanState}}</td><td>${{d.labelState}}</td></tr>`
  ).join('');
  resultBox.innerHTML = `
    <div style="font-size:17px;font-weight:800;color:${{r.passed ? '#34d399' : '#fb7185'}};">
      ${{r.passed ? 'PASS' : 'FAIL'}} · ${{r.agreementPct}}% Agreement (${{r.boundaryTolerantAgreements}}/${{r.totalChecked}}, exact ${{r.exactAgreementPct}}%)
    </div>
    <div style="color:var(--dim);margin-top:4px;">${{r.recommendation}} · Saved to <code>audit/human_spotcheck.json</code></div>
    ${{rows ? `<table><thead><tr><th>Frame</th><th>Time</th><th>Your Call</th><th>Label</th></tr></thead><tbody>${{rows}}</tbody></table>` : '<div style="margin-top:8px;color:#34d399;">Zero disagreements outside +/-1f boundary tolerance!</div>'}}
  `;
}});

render();
</script>
</body>
</html>
"""


def main() -> int:
    parser = argparse.ArgumentParser(description="Blind 50-frame human spot-checker")
    parser.add_argument("dataset_id", help="Vault dataset ID (e.g. telescope-hand-gestures-01)")
    parser.add_argument("--count", type=int, default=50, help="Number of frames to sample (default 50)")
    parser.add_argument("--json", action="store_true", help="Print blind sample JSON")
    args = parser.parse_args()
    vault = DatasetVault()
    found = vault.find_dataset(args.dataset_id)
    if not found:
        print(f"Dataset not found: {args.dataset_id}", file=sys.stderr)
        return 1
    _stage, ds_dir = found
    items = build_spotcheck_sample(ds_dir, count=args.count)
    if args.json:
        print(json.dumps({"ok": True, "datasetId": args.dataset_id, "count": len(items), "items": items}, indent=2))
    else:
        print(f"Open blind 50-frame spot-checker in Chrome:\n  http://127.0.0.1:8770/api/datasets/{args.dataset_id}/spotcheck")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
