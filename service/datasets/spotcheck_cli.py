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

from datasets.clip_status import _is_person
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
    if not _is_person(reviewer):
        raise ValueError("reviewedBy must be a named human reviewer (not 'agent'/'auto'/'ai' or 'agent:<name>').")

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


SPOTCHECK_TEMPLATE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Spot-check · __TITLE__</title>
<style>
__QA_CSS__
.sc { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); gap: 28px; align-items: start; }
@media (max-width: 900px) { .sc { grid-template-columns: 1fr; } }
.sc img { display: block; width: 100%; max-height: calc(100vh - 260px); object-fit: contain; border-radius: 14px; background: #000; cursor: crosshair; }
.sc canvas { display: block; width: 100%; aspect-ratio: 4 / 3; border-radius: 14px; background: #000; }
.meta { display: flex; justify-content: space-between; gap: 12px; margin: 0 0 12px; font-size: 13px; font-variant-numeric: tabular-nums; }
.choices { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-top: 16px; }
@media (max-width: 700px) { .choices { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.choices button { padding: 14px 12px; font-size: 15px; gap: 10px; }
.swatch { display: inline-block; width: 10px; height: 10px; border-radius: 3px; flex: none; }
.rules { display: grid; gap: 12px; margin: 18px 0 0; font-size: 14px; }
.rules dt { display: flex; align-items: center; gap: 8px; font-weight: 600; }
.rules dd { margin: 2px 0 0 18px; color: var(--stage-dim); }
.finish { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.finish input { width: 220px; }
.verdict { margin: 0 0 6px; font-size: 26px; font-weight: 600; letter-spacing: -0.022em; }
</style>
</head>
<body>
__NAV__
<div class="page">
  <header class="hero compact">
    <h1>Spot-check: __TITLE__</h1>
    <p class="next"><span class="state wait" id="state">Not checked yet</span><span class="muted"><span id="prog">0</span> of __COUNT__ answered</span></p>
    <p class="muted" style="margin:16px 0 0;max-width:44em">Say what the hand is doing in each frame. You won't see the labels or any model output. 90% agreement passes; one frame either side of a change counts as agreeing.</p>
  </header>
</div>

<section class="stage">
  <div class="stage-in">
    <div class="sc">
      <figure style="margin:0">
        <div class="meta"><span id="frameMeta"></span><span class="muted">Click the picture to move the magnifier</span></div>
        <img id="fullImg" alt="Frame to check" />
        <div class="choices" id="btnRow">
          <button data-state="rest"><span class="swatch" style="background:#8e8e93"></span>Rest <kbd>R</kbd></button>
          <button data-state="palm"><span class="swatch" style="background:#32ade6"></span>Palm <kbd>P</kbd></button>
          <button data-state="pinch"><span class="swatch" style="background:#ff9f0a"></span>Pinch <kbd>1</kbd></button>
          <button data-state="double_pinch"><span class="swatch" style="background:#bf5af2"></span>Double pinch <kbd>2</kbd></button>
        </div>
        <p class="muted small" style="margin:12px 0 0"><kbd>←</kbd> <kbd>→</kbd> previous and next frame</p>
      </figure>
      <div>
        <div class="meta"><span>Magnified 3.5×</span></div>
        <canvas id="loupe" width="520" height="390"></canvas>
        <dl class="rules">
          <div><dt><span class="swatch" style="background:#32ade6"></span>Palm</dt><dd>One or two hands up, a clear gap between thumb and index.</dd></div>
          <div><dt><span class="swatch" style="background:#ff9f0a"></span>Pinch</dt><dd>One hand's thumb and index touching, skin to skin, even if the other palm is up.</dd></div>
          <div><dt><span class="swatch" style="background:#bf5af2"></span>Double pinch</dt><dd>Both hands pinching.</dd></div>
          <div><dt><span class="swatch" style="background:#8e8e93"></span>Rest</dt><dd>No hand raised.</dd></div>
        </dl>
      </div>
    </div>
  </div>
</section>

<div class="page">
  <section class="section">
    <h2>Finish</h2>
    <div class="finish">
      <input id="reviewer" placeholder="Your name" autocomplete="name" />
      <button id="submitBtn" class="primary" disabled>Score my answers</button>
      <span id="msg" class="muted"></span>
    </div>
  </section>
  <section class="section" id="resultBox" hidden></section>
</div>
<script id="spotcheck-data" type="application/json">__DATA__</script>
<script>
const DATA = JSON.parse(document.getElementById('spotcheck-data').textContent);
const ITEMS = DATA.items || [];
const ANSWERS = new Map();
const NAMES = { rest: 'Rest', palm: 'Palm', pinch: 'Pinch', double_pinch: 'Double pinch' };
let idx = 0;
let focusX = 0.5, focusY = 0.62;

const $ = (id) => document.getElementById(id);
const fullImg = $('fullImg');
const loupe = $('loupe');
const lctx = loupe.getContext('2d');
const submitBtn = $('submitBtn');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
try { $('reviewer').value = localStorage.getItem('gold-labeller') || ''; } catch (e) {}

function drawLoupe() {
  if (!fullImg.naturalWidth) return;
  const sw = fullImg.naturalWidth / 3.5;
  const sh = sw * (loupe.height / loupe.width);
  const sx = Math.max(0, Math.min(fullImg.naturalWidth - sw, focusX * fullImg.naturalWidth - sw / 2));
  const sy = Math.max(0, Math.min(fullImg.naturalHeight - sh, focusY * fullImg.naturalHeight - sh / 2));
  lctx.clearRect(0, 0, loupe.width, loupe.height);
  lctx.drawImage(fullImg, sx, sy, sw, sh, 0, 0, loupe.width, loupe.height);
}

function render() {
  const it = ITEMS[idx];
  if (!it) return;
  $('frameMeta').textContent = `${idx + 1} of ${ITEMS.length} · frame ${it.frame} · ${it.timecode}`;
  fullImg.src = `/api/datasets/${encodeURIComponent(DATA.datasetId)}/files/${it.imageRel}`;
  const cur = ANSWERS.get(it.frame);
  document.querySelectorAll('#btnRow button').forEach((b) => b.classList.toggle('active', b.dataset.state === cur));
  $('prog').textContent = String(ANSWERS.size);
  submitBtn.disabled = ANSWERS.size < ITEMS.length;
}

fullImg.onload = drawLoupe;
fullImg.addEventListener('click', (e) => {
  const r = fullImg.getBoundingClientRect();
  focusX = (e.clientX - r.left) / r.width;
  focusY = (e.clientY - r.top) / r.height;
  drawLoupe();
});

function choose(st) {
  const it = ITEMS[idx];
  if (!it) return;
  ANSWERS.set(it.frame, st);
  if (idx + 1 < ITEMS.length) idx++;
  render();
}

document.querySelectorAll('#btnRow button').forEach((b) => b.addEventListener('click', () => choose(b.dataset.state)));

window.addEventListener('keydown', (e) => {
  if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (k === 'r') choose('rest');
  else if (k === 'p') choose('palm');
  else if (k === '1') choose('pinch');
  else if (k === '2') choose('double_pinch');
  else if (e.key === 'ArrowLeft' && idx > 0) { idx--; render(); }
  else if (e.key === 'ArrowRight' && idx + 1 < ITEMS.length) { idx++; render(); }
});

submitBtn.addEventListener('click', async () => {
  const reviewedBy = ($('reviewer').value || '').trim();
  if (!reviewedBy) { $('msg').textContent = 'Add your name first.'; $('reviewer').focus(); return; }
  try { localStorage.setItem('gold-labeller', reviewedBy); } catch (e) {}
  submitBtn.disabled = true;
  $('msg').textContent = 'Scoring…';
  const answers = ITEMS.map((it) => ({ frame: it.frame, state: ANSWERS.get(it.frame) }));
  let data;
  try {
    const res = await fetch(`/api/datasets/${encodeURIComponent(DATA.datasetId)}/spotcheck`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SpatialTracker': 'control' },
      body: JSON.stringify({ reviewedBy, answers }),
    });
    data = await res.json();
  } catch (e) {
    data = { ok: false, error: String(e) };
  }
  const box = $('resultBox');
  box.hidden = false;
  if (!data.ok) {
    $('msg').textContent = '';
    submitBtn.disabled = false;
    box.innerHTML = `<p class="bad">Couldn't score the answers: ${esc(data.error)}</p>`;
    return;
  }
  $('msg').textContent = 'Saved.';
  const r = data.spotCheck;
  $('state').className = 'state ' + (r.passed ? 'ok' : 'bad');
  $('state').textContent = r.passed ? 'Passed' : 'Not passed';
  const rows = (r.disagreements || []).map((d) =>
    `<tr><td class="num">${d.frame}</td><td class="num">${d.ptsSec.toFixed(2)} s</td><td>${esc(NAMES[d.humanState] || d.humanState)}</td><td>${esc(NAMES[d.labelState] || d.labelState)}</td></tr>`
  ).join('');
  box.innerHTML = `
    <p class="verdict ${r.passed ? 'ok' : 'bad'}">${r.passed ? 'Passed' : 'Not passed'}: ${r.agreementPct}% agreement</p>
    <p class="muted">${r.boundaryTolerantAgreements} of ${r.totalChecked} agree (${r.exactAgreementPct}% on the exact frame). ${esc(r.recommendation)} Saved to <code>audit/human_spotcheck.json</code>.</p>
    ${rows
      ? `<h3>Where you and the labels differ</h3><table><thead><tr><th class="num">Frame</th><th class="num">Time</th><th>You said</th><th>Labels say</th></tr></thead><tbody>${rows}</tbody></table>`
      : '<p class="ok">No disagreements beyond one frame at a change.</p>'}`;
});

render();
</script>
</body>
</html>
"""


def render_spotcheck_html(dataset_id: str, title: str, items: list[dict[str, Any]], nav_html: str | None = None) -> str:
    """The blind frame-by-frame spot-check (no dependencies), in the QA pages' design."""
    from datasets.study_pages import nav_bar, qa_css

    payload_json = json.dumps({"datasetId": dataset_id, "items": items}).replace("</", "<\\/")
    nav = nav_html or nav_bar([(title, None)])
    return (
        SPOTCHECK_TEMPLATE.replace("__QA_CSS__", qa_css())
        .replace("__NAV__", nav)
        .replace("__TITLE__", html.escape(title))
        .replace("__COUNT__", str(len(items)))
        .replace("__DATA__", payload_json)
    )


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
