"""Quiet, keyboard-first HTML keyframe box & polygon labeler (`/api/datasets/<id>/label-boxes`).

Matches `label_page.py` aesthetics (uses shared `qa_css()`) and enforces human-confirmed SHA-256
locks (`audit/boxes_lock.json`) before clips can serve as Gear 3 held-out eval gold.

Shortcuts:
  ← / → : Previous / next keyframe
  Y     : Accept/confirm current frame & advance
  B     : Box draw mode
  P     : Polygon draw mode (Enter or double-click closes polygon)
  1–9   : Pick class label
  X     : Delete selected box/polygon
"""
from __future__ import annotations

import html
import json
from pathlib import Path
import urllib.parse

from .frame_annotations import load_boxes
from .study_pages import qa_css


_TEMPLATE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Box Labeler — __TITLE__</title>
<style>
__QA_CSS__
.wrap{max-width:1120px;margin:0 auto;padding:24px 20px 64px}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:14px 0}
.canvasWrap{position:relative;width:100%;max-width:920px;margin:0 auto;background:#090b10;border-radius:14px;overflow:hidden;border:1px solid rgba(255,255,255,.12)}
.canvasWrap img{display:block;width:100%;height:auto;user-select:none;-webkit-user-drag:none}
.canvasWrap svg{position:absolute;inset:0;width:100%;height:100%;cursor:crosshair}
.emptyStage{padding:52px 24px;text-align:center;color:rgba(255,255,255,.78);font-size:14px;display:flex;flex-direction:column;align-items:center;gap:12px}
.stepStrip{display:flex;flex-wrap:wrap;gap:14px;margin:10px 0 4px;font-size:12.5px;color:var(--graphite)}
.stepStrip b{color:var(--ink)}
button.toolOn{border-color:#ff7a2c!important;background:rgba(255,122,44,.16)!important;font-weight:600}
button:disabled{opacity:.4;cursor:not-allowed}
.chip{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;border:1px solid rgba(128,128,128,.35);font-size:13px;cursor:pointer}
.chip.on{border-color:#30d158;background:rgba(48,209,88,.14);font-weight:600}
.statusBadge{display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600}
.statusBadge.locked{background:rgba(48,209,88,.16);color:#30d158}
.statusBadge.draft{background:rgba(255,159,10,.16);color:#ff9f0a}
.statusBadge.tampered{background:rgba(255,55,95,.18);color:#ff375f}
.meta{font-size:13px;color:var(--graphite)}
.kbdRow kbd{padding:2px 6px;border-radius:4px;border:1px solid rgba(128,128,128,.4);font-size:12px}
.boxList{margin-top:12px;display:flex;flex-wrap:wrap;gap:6px}
.boxTag{display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border-radius:8px;border:1px solid rgba(128,128,128,.3);font-size:12.5px}
.boxTag.sel{border-color:#ff9f0a;background:rgba(255,159,10,.12)}
</style></head><body>
<div class="wrap">
  <header class="hero compact">
    <div class="bar" style="margin:0 0 8px">
      <a href="/studio/?tab=studies" class="meta" style="text-decoration:none">← Back to Studio Studies</a>
    </div>
    <h1>Keyframe Boxes — __TITLE__</h1>
    <div class="stepStrip">
      <span><b>1.</b> Extract diverse frames</span>
      <span>→ <b>2.</b> Add class names &amp; drag boxes</span>
      <span>→ <b>3.</b> Accept frames &amp; Lock Gold</span>
    </div>
    <div class="bar">
      <span id="lockBadge" class="statusBadge draft">Draft</span>
      <span id="progressTxt" class="meta"></span>
      <button id="assistBtn" type="button">Extract Keyframes</button>
    </div>
    <p class="meta kbdRow">Shortcuts: <kbd>←</kbd>/<kbd>→</kbd> step frame · <kbd>Y</kbd> accept frame · <kbd>B</kbd> box · <kbd>P</kbd> polygon · <kbd>1–9</kbd> pick class · <kbd>X</kbd> delete selected.</p>
  </header>

  <div class="bar">
    <button id="prevBtn" type="button">← Prev</button>
    <button id="nextBtn" type="button">Next →</button>
    <button id="acceptBtn" type="button" class="primary">Accept Frame (Y)</button>
    <button id="modeBox" type="button" class="toolOn">Box (B)</button>
    <button id="modePoly" type="button">Polygon (P)</button>
    <span style="flex:1"></span>
    <input id="newClass" type="text" placeholder="Add class (e.g. mug)…" style="width:170px">
    <button id="addClassBtn" type="button">+ Class</button>
  </div>

  <div id="classBar" class="bar"></div>

  <div class="canvasWrap" id="stage">
    <div id="emptyStage" class="emptyStage">
      <div>No keyframes extracted yet for this clip.</div>
      <button id="emptyExtractBtn" type="button" class="primary">Extract Diverse Keyframes (~30 frames)</button>
    </div>
    <img id="frameImg" alt="Keyframe" style="display:none" />
    <svg id="overlay" style="display:none"></svg>
  </div>

  <div id="boxList" class="boxList"></div>

  <section class="section" style="margin-top:24px">
    <h2>Save &amp; Lock Keyframe Gold</h2>
    <div class="bar">
      <label class="meta">Your name <input id="who" type="text" placeholder="human reviewer" style="width:180px"></label>
      <button id="saveDraftBtn" type="button">Save Draft</button>
      <button id="confirmLockBtn" type="button" class="primary">Confirm &amp; Lock (SHA-256)</button>
      <span id="msg" class="meta"></span>
    </div>
  </section>
</div>
<script>
const INIT = __DATA__;
const BASE = INIT.datasetUrl;
const PALETTE = ['#30d158','#ff9f0a','#32ade6','#bf5af2','#ff375f','#ffd60a','#64d2ff'];
let frames = (INIT.boxes.frames || []).map(f => ({...f, boxes: (f.boxes || []).map(b => ({...b}))}));
let classes = Array.from(new Set([...(INIT.boxes.classes || [])]));
if (!classes.length) classes = ['object'];
let curIdx = 0;
let activeClass = classes[0];
let tool = 'box';
let selBoxId = null;
let dragStart = null;
let draftRect = null;
let polyPts = [];

const $ = id => document.getElementById(id);
try { $('who').value = localStorage.getItem('gold-labeller') || ''; } catch (e) {}

function classColor(lbl) {
  const i = classes.indexOf(lbl);
  return PALETTE[(i < 0 ? 0 : i) % PALETTE.length];
}

function updateBadge(locked, tampered) {
  const b = $('lockBadge');
  b.className = 'statusBadge ' + (tampered ? 'tampered' : locked ? 'locked' : 'draft');
  b.textContent = tampered ? 'TAMPERED (re-confirm)' : locked ? 'LOCKED GOLD' : 'Draft';
}
updateBadge(INIT.locked, INIT.tampered);

function escHtml(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function renderClasses() {
  const bar = $('classBar');
  bar.innerHTML = '';
  classes.forEach((c, i) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'chip' + (c === activeClass ? ' on' : '');
    el.innerHTML = `<span style="width:8px;height:8px;border-radius:50%;background:${classColor(c)}"></span><span>${i+1}. ${escHtml(c)}</span>`;
    el.onclick = () => { activeClass = c; renderClasses(); };
    bar.appendChild(el);
  });
}

function updateToolButtons() {
  $('modeBox').classList.toggle('toolOn', tool === 'box');
  $('modePoly').classList.toggle('toolOn', tool === 'poly');
}

function renderFrame() {
  const done = frames.filter(f => f.confirmed).length;
  $('progressTxt').textContent = frames.length ? `Frame ${curIdx+1}/${frames.length} · ${done} confirmed` : 'Step 1: Extract diverse keyframes to begin drawing boxes.';
  $('prevBtn').disabled = !frames.length || curIdx <= 0;
  $('nextBtn').disabled = !frames.length || curIdx >= frames.length - 1;
  $('acceptBtn').disabled = !frames.length;
  const img = $('frameImg');
  const svg = $('overlay');
  const emptyEl = $('emptyStage');
  svg.innerHTML = '';
  $('boxList').innerHTML = '';
  if (!frames.length) {
    img.removeAttribute('src');
    img.style.display = 'none';
    svg.style.display = 'none';
    if (emptyEl) emptyEl.style.display = 'flex';
    return;
  }
  if (emptyEl) emptyEl.style.display = 'none';
  img.style.display = 'block';
  svg.style.display = 'block';
  const fr = frames[curIdx];
  img.src = `${BASE}/files/keyframes/${encodeURIComponent(fr.file)}`;
  const ns = 'http://www.w3.org/2000/svg';
  const rect = svg.getBoundingClientRect();
  const W = rect.width || 800, H = rect.height || 450;

  (fr.boxes || []).forEach(b => {
    const col = classColor(b.label);
    const isSel = b.id === selBoxId;
    if (b.polygonNorm && b.polygonNorm.length >= 3) {
      const p = document.createElementNS(ns, 'polygon');
      p.setAttribute('points', b.polygonNorm.map(pt => `${pt[0]*W},${pt[1]*H}`).join(' '));
      p.setAttribute('fill', col + '26');
      p.setAttribute('stroke', isSel ? '#fff' : col);
      p.setAttribute('stroke-width', isSel ? '3' : '2');
      p.onclick = (ev) => { ev.stopPropagation(); selBoxId = b.id; renderFrame(); };
      svg.appendChild(p);
    } else if (b.bboxNorm) {
      const r = document.createElementNS(ns, 'rect');
      r.setAttribute('x', b.bboxNorm.x * W);
      r.setAttribute('y', b.bboxNorm.y * H);
      r.setAttribute('width', b.bboxNorm.w * W);
      r.setAttribute('height', b.bboxNorm.h * H);
      r.setAttribute('fill', col + '22');
      r.setAttribute('stroke', isSel ? '#fff' : col);
      r.setAttribute('stroke-width', isSel ? '3' : '2');
      r.onclick = (ev) => { ev.stopPropagation(); selBoxId = b.id; renderFrame(); };
      svg.appendChild(r);
    }
    const tag = document.createElement('span');
    tag.className = 'boxTag' + (isSel ? ' sel' : '');
    tag.innerHTML = `<span>${escHtml(b.label)}</span><button type="button">×</button>`;
    tag.onclick = () => { selBoxId = b.id; renderFrame(); };
    tag.querySelector('button').onclick = (ev) => { ev.stopPropagation(); fr.boxes = fr.boxes.filter(x => x.id !== b.id); renderFrame(); };
    $('boxList').appendChild(tag);
  });

  if (draftRect) {
    const r = document.createElementNS(ns, 'rect');
    r.setAttribute('x', draftRect.x * W); r.setAttribute('y', draftRect.y * H);
    r.setAttribute('width', draftRect.w * W); r.setAttribute('height', draftRect.h * H);
    r.setAttribute('fill', 'rgba(255,159,10,.2)'); r.setAttribute('stroke', '#ff9f0a'); r.setAttribute('stroke-dasharray', '4 3');
    svg.appendChild(r);
  }
  if (polyPts.length) {
    const pl = document.createElementNS(ns, 'polyline');
    pl.setAttribute('points', polyPts.map(pt => `${pt[0]*W},${pt[1]*H}`).join(' '));
    pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', '#32ade6'); pl.setAttribute('stroke-width', '2');
    svg.appendChild(pl);
  }
}

function normPt(ev) {
  const r = $('overlay').getBoundingClientRect();
  return [Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width))),
          Math.max(0, Math.min(1, (ev.clientY - r.top) / Math.max(1, r.height)))];
}

$('overlay').addEventListener('pointerdown', (ev) => {
  if (!frames.length) return;
  const pt = normPt(ev);
  if (tool === 'poly') {
    polyPts.push(pt);
    renderFrame();
    return;
  }
  dragStart = pt;
  draftRect = {x: pt[0], y: pt[1], w: 0.01, h: 0.01};
});
$('overlay').addEventListener('pointermove', (ev) => {
  if (!dragStart) return;
  const pt = normPt(ev);
  draftRect = {x: Math.min(dragStart[0], pt[0]), y: Math.min(dragStart[1], pt[1]),
               w: Math.max(0.01, Math.abs(pt[0] - dragStart[0])), h: Math.max(0.01, Math.abs(pt[1] - dragStart[1]))};
  renderFrame();
});
$('overlay').addEventListener('pointerup', () => {
  if (!dragStart || !draftRect || !frames.length) return;
  const fr = frames[curIdx];
  const id = 'b-' + Math.random().toString(36).slice(2, 8);
  fr.boxes.push({id, label: activeClass, bboxNorm: draftRect, confirmed: false, source: 'human'});
  selBoxId = id;
  dragStart = null; draftRect = null;
  renderFrame();
});

function closePolygon() {
  if (polyPts.length < 3 || !frames.length) { polyPts = []; renderFrame(); return; }
  const xs = polyPts.map(p => p[0]), ys = polyPts.map(p => p[1]);
  const bb = {x: Math.min(...xs), y: Math.min(...ys), w: Math.max(0.01, Math.max(...xs)-Math.min(...xs)), h: Math.max(0.01, Math.max(...ys)-Math.min(...ys))};
  const id = 'p-' + Math.random().toString(36).slice(2, 8);
  frames[curIdx].boxes.push({id, label: activeClass, bboxNorm: bb, polygonNorm: polyPts, confirmed: false, source: 'human'});
  selBoxId = id; polyPts = [];
  renderFrame();
}
$('overlay').addEventListener('dblclick', closePolygon);

async function persist(confirm) {
  const who = $('who').value.trim();
  if (who) try { localStorage.setItem('gold-labeller', who); } catch (e) {}
  $('msg').textContent = confirm ? 'Locking…' : 'Saving…';
  const res = await fetch(`${BASE}/boxes`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-SpatialTracker': 'control'},
    body: JSON.stringify({classes, frames, confirm, confirmedBy: who}),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) { $('msg').textContent = data.error || 'Save failed'; return; }
  updateBadge(data.locked, data.tampered);
  $('msg').textContent = data.locked ? `Locked (${data.boxesSha256.slice(0,10)})` : 'Draft saved';
}

$('prevBtn').onclick = () => { if (curIdx > 0) { curIdx--; selBoxId = null; renderFrame(); } };
$('nextBtn').onclick = () => { if (curIdx < frames.length - 1) { curIdx++; selBoxId = null; renderFrame(); } };
$('acceptBtn').onclick = () => { if (!frames.length) return; frames[curIdx].confirmed = true; if (curIdx < frames.length - 1) curIdx++; renderFrame(); };
$('modeBox').onclick = () => { tool = 'box'; polyPts = []; updateToolButtons(); };
$('modePoly').onclick = () => { tool = 'poly'; updateToolButtons(); };
$('addClassBtn').onclick = () => { const v = $('newClass').value.trim(); if (v && !classes.includes(v)) { classes.push(v); activeClass = v; $('newClass').value = ''; renderClasses(); } };
$('newClass').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); $('addClassBtn').click(); } });
$('saveDraftBtn').onclick = () => persist(false);
$('confirmLockBtn').onclick = () => persist(true);
async function runAssistExtract() {
  $('msg').textContent = 'Extracting diverse keyframes…';
  $('assistBtn').disabled = true;
  if ($('emptyExtractBtn')) $('emptyExtractBtn').disabled = true;
  try {
    const res = await fetch(`${BASE}/keyframes/assist`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-SpatialTracker': 'control'},
      body: JSON.stringify({maxFrames: 30, prompts: classes}),
    });
    const data = await res.json();
    if (data.ok && data.boxes) {
      frames = data.boxes.frames || [];
      classes = Array.from(new Set([...classes, ...(data.boxes.classes || [])]));
      curIdx = 0; renderClasses(); renderFrame();
      updateBadge(Boolean(data.locked), Boolean(data.tampered));
      $('msg').textContent = data.preservedLock
        ? `Gold lock preserved (${frames.length} keyframes)`
        : `Extracted ${frames.length} keyframes (${data.draftedBoxCount || 0} draft boxes)`;
    } else {
      $('msg').textContent = data.error || 'Assist failed';
    }
  } finally {
    $('assistBtn').disabled = false;
    if ($('emptyExtractBtn')) $('emptyExtractBtn').disabled = false;
  }
}
$('assistBtn').onclick = runAssistExtract;
if ($('emptyExtractBtn')) $('emptyExtractBtn').onclick = runAssistExtract;
window.addEventListener('resize', renderFrame);

document.addEventListener('keydown', (ev) => {
  if (['INPUT','TEXTAREA'].includes(document.activeElement?.tagName)) return;
  if (ev.key === 'ArrowLeft') $('prevBtn').click();
  else if (ev.key === 'ArrowRight') $('nextBtn').click();
  else if (ev.key === 'y' || ev.key === 'Y') $('acceptBtn').click();
  else if (ev.key === 'b' || ev.key === 'B') { tool = 'box'; polyPts = []; updateToolButtons(); }
  else if (ev.key === 'p' || ev.key === 'P') { tool = 'poly'; updateToolButtons(); }
  else if (ev.key === 'Enter' && tool === 'poly') closePolygon();
  else if ((ev.key === 'x' || ev.key === 'X' || ev.key === 'Backspace') && selBoxId && frames.length) {
    frames[curIdx].boxes = frames[curIdx].boxes.filter(b => b.id !== selBoxId);
    selBoxId = null; renderFrame();
  } else if (/^[1-9]$/.test(ev.key)) {
    const ci = Number(ev.key) - 1;
    if (ci < classes.length) { activeClass = classes[ci]; renderClasses(); }
  }
});

$('frameImg').onload = renderFrame;
renderClasses();
renderFrame();
</script></body></html>
"""


def render_box_label_page(dataset_id: str, clip_dir: Path) -> str:
    state = load_boxes(clip_dir)
    payload = {
        "datasetId": dataset_id,
        "datasetUrl": f"/api/datasets/{urllib.parse.quote(dataset_id)}",
        "boxes": state.get("boxes") or {},
        "locked": bool(state.get("locked")),
        "tampered": bool(state.get("tampered")),
    }
    safe_json = json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")
    return (
        _TEMPLATE.replace("__TITLE__", html.escape(dataset_id))
        .replace("__QA_CSS__", qa_css())
        .replace("__DATA__", safe_json)
    )
