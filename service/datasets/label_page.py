"""The gold pass for event windows: mark and confirm IN/OUT from the original video only.

Served by the hub at /api/datasets/<id>/label. It plays raw.* (or playback.mp4, the same footage
re-encoded) and never loads the overlay, the live trace or any score. An agent may have drafted the
windows already (confirmed: false); a person ticks each one after checking it against the video and
then confirms, which locks the exact labels file (vault.save_events).
"""
from __future__ import annotations

import html
import json
from typing import Any

TEMPLATE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Label __TITLE__</title>
<style>
:root{--bg:#f7f7f5;--panel:#fff;--border:#e3e2de;--text:#1c1c1a;--dim:#6b6a65;--accent:#2b59c3;--ok:#1f9d6b;--warn:#c98a06;--bad:#d64545}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--panel:#161a21;--border:#2a2f3a;--text:#e8e9ec;--dim:#9aa0ab;--accent:#7aa2ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 ui-sans-serif,-apple-system,system-ui,sans-serif}
.wrap{max-width:1600px;margin:0 auto;padding:20px 16px 60px;display:grid;gap:14px}
.card{background:var(--panel);border:1px solid var(--border);border-radius:12px;padding:14px}
.dim{color:var(--dim)}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
.stage{display:grid;grid-template-columns:1fr;gap:14px}
video{width:100%;max-height:68vh;object-fit:contain;border-radius:10px;background:#000;display:block}
.rowsWrap{max-height:56vh;overflow:auto}tr.cur td{background:rgba(43,89,195,.12)}
button{font:inherit;border:1px solid var(--border);background:var(--panel);color:var(--text);border-radius:8px;padding:6px 10px;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}button:disabled{opacity:.45;cursor:not-allowed}
input,select{font:inherit;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:5px 7px}
input.t{width:84px}table{width:100%;border-collapse:collapse}td,th{padding:6px;border-top:1px solid var(--border);text-align:left}
th{border-top:none;font-size:12px;color:var(--dim)}.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.rule{border-left:3px solid var(--warn);padding:6px 10px;background:rgba(201,138,6,.08);border-radius:4px}
#msg.ok{color:var(--ok)}#msg.bad{color:var(--bad)}
.vwrap{position:relative}
.flash{position:absolute;inset:0;pointer-events:none;border:5px solid transparent;border-radius:10px}
.flash.on{border-color:var(--k)}.flash .tag{display:none;position:absolute;left:10px;top:10px;padding:4px 9px;border-radius:7px;background:var(--k);color:#fff;font-weight:700;font-size:15px}
.flash.on .tag{display:block}.flash.edge{animation:blink .18s 3}@keyframes blink{50%{border-color:transparent}}
.tl{position:relative;height:34px;background:var(--bg);border:1px solid var(--border);border-radius:7px;margin-top:8px;cursor:pointer;overflow:hidden}
.tl .w{position:absolute;top:3px;bottom:3px;border-radius:4px;opacity:.9;color:#fff;font-size:10.5px;line-height:22px;padding-left:4px;white-space:nowrap;overflow:hidden}
.tl .w.draft{background-image:repeating-linear-gradient(45deg,rgba(255,255,255,.38) 0 4px,transparent 4px 8px)}
.tl .ph{position:absolute;top:0;bottom:0;width:2px;background:var(--text)}
.tl.reviewing .w{opacity:.28}.tl.reviewing .w.cur{opacity:1;outline:3px solid var(--text);outline-offset:-1px;z-index:2}
.review{display:none;margin-top:10px;border:2px solid var(--accent);border-radius:10px;padding:10px}.review.on{display:block}
.ctx td,.ctx th{border-top:none;padding:3px 6px;vertical-align:top}.ctx th{width:200px}
.miss{color:var(--bad);font-weight:600}textarea{font:inherit;width:100%;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:5px 7px}
.crumbs{font-size:13px;margin:0 0 10px}
</style></head><body><main class="wrap">__NAV__
<div class="card"><div class="row" style="justify-content:space-between"><div><b>Gold pass:</b> __TITLE__ <span class="mono dim">__ID__</span></div>
<div class="dim">status: <b id="status">__STATUS__</b>__PAGELINK__</div></div>
<ul id="reasons" class="dim" style="margin:8px 0 0;font-size:12.5px"></ul>
<p class="rule" style="margin:10px 0 0">Original video only. The overlay, the live trace and every score stay hidden until you lock these labels, so the gold standard isn't shaped by what the system did.</p>
<p class="dim" style="margin:8px 0 0">__HOWTO__</p>__NOTICE__</div>
<div class="card" id="ctxCard"><div class="row" style="justify-content:space-between"><b>What this footage is for</b>
<span class="dim" style="font-size:12.5px">The person's own words. Missing answers are asked for, never guessed.</span></div>
<table class="ctx" id="ctx" style="margin-top:6px"></table><div class="row" id="ctxEdit" style="margin-top:6px"></div></div>
<div class="stage">
<div class="card"><div class="vwrap"><video id="v" src="__VIDEO__" controls playsinline preload="auto"></video>
<div id="flash" class="flash"><span class="tag" id="flashTag"></span></div></div>
<div id="tl" class="tl" title="Suggested windows (striped: not checked yet). Click to jump."><div id="ph" class="ph"></div></div>
<div class="row" style="margin-top:8px"><label class="dim"><input type="checkbox" id="flashOn" checked> Flash windows over the video</label>
<button id="reviewBtn" class="primary">Review drafts</button><span class="dim" id="reviewCount"></span></div>
<div class="review" id="review"><div id="reviewQ" style="font-weight:600"></div>
<div class="row" style="margin-top:8px"><button id="rvYes" class="primary">✓ Pass (Y)</button>
<button id="rvIn">IN here (I)</button><button id="rvOut">OUT here (O)</button><button id="rvNo">✕ <span id="rvNoLabel">Not there</span> (X)</button>
<button id="rvReplay">↺ From the start (R)</button><button id="rvStop">Stop review</button></div>
<div class="row" id="rvKinds" style="margin-top:6px"></div>
<div class="dim" style="font-size:12.5px;margin-top:6px">The window loops exactly from its IN to its OUT until you pass it (Y), then the next one starts. While it loops: space pauses, ←/→ step a frame, I / O move IN / OUT to the playhead (the neighbouring window moves with it), a number changes the kind. Progress is kept in this browser if you reload.</div></div>
<p class="dim" id="gapsMsg" style="margin:6px 0 0;font-size:12.5px"></p>
<div class="row" style="margin-top:10px">
<button data-step="-1">−1 frame</button><button data-step="1">+1 frame</button>
<button data-rate="0.25">¼×</button><button data-rate="0.5">½×</button><button data-rate="1">1×</button>
<span class="mono" id="tc">0.000 s</span></div>
<div class="row" style="margin-top:10px"><b>New window:</b>
<button id="markIn" title="Key I">IN at playhead</button><button id="markOut" title="Key O">OUT at playhead</button>
<span class="mono dim" id="pending">—</span><span id="kindBtns" class="row"></span></div>
<p class="dim" style="margin:8px 0 0;font-size:12.5px">Keys: space play/pause · ←/→ one frame · I / O mark IN / OUT · then pick the kind.</p></div>
<div class="card"><div class="rowsWrap"><table><thead><tr><th>✓</th><th>Kind</th><th>IN (s)</th><th>OUT (s)</th><th></th></tr></thead><tbody id="rows"></tbody></table></div>
<p class="dim" style="font-size:12.5px">Tick ✓ only after you have played that window and it matches what happened in the video.</p>
<div style="margin-top:10px"><div class="dim" style="font-size:12.5px">How many of each did the person on camera actually do (from the script or the request, not from this list)? Free-form take with no script: leave these empty.</div>
<div class="row" id="counts" style="margin-top:4px"></div></div>
<div class="row" style="margin-top:8px"><label class="dim">Drafted from <input id="drafted" style="width:220px"></label></div>
<div class="row" style="margin-top:8px"><label class="dim">Your name <input id="who" style="width:160px" placeholder="person, not an agent"></label></div>
<div class="row" style="margin-top:10px"><button id="save">Save draft</button><button class="primary" id="confirm" disabled>Confirm all &amp; lock</button>
<button id="none" title="A person watched the whole clip and nothing in it should trigger anything (negative control)">Nothing happens in this clip</button>
<button id="promote" style="display:none">Promote to gold</button></div>
<p id="msg" style="margin:8px 0 0"></p></div></div>
</main>
<script>
const D = __DATA__;
const FPS = D.fps || 30;
const v = document.getElementById('v');
let windows = (D.events.windows || []).map(w => ({...w, checked: false}));
let pendingIn = null;
const $ = id => document.getElementById(id);
$('drafted').value = (D.events.draftedFrom || [D.rawFile]).join(', ');
const scripted = {...D.expectedCounts, ...(D.events.scriptedCounts || {})};
D.kinds.forEach(k => { const l = document.createElement('label'); l.className = 'dim';
  l.innerHTML = `${k} <input type="number" min="0" style="width:64px" data-count="${k}" value="${scripted[k] ?? ''}">`; $('counts').appendChild(l); });
try { $('who').value = localStorage.getItem('gold-labeller') || ''; } catch (e) {}
function fmt(t){ return (Math.round(t*1000)/1000).toFixed(3); }
// The study's per-window attributes (e.g. hand, nearFace): set on any row, including windows added here.
function attrControls(w){
  const spec = D.attributes || {};
  const names = Object.keys(spec);
  if (!names.length) {
    const shown = ['hand', 'nearFace'].filter(a => w[a] !== undefined && w[a] !== false);
    return shown.length ? `<div style="font-size:11.5px">${shown.map(a => a === 'nearFace' ? 'near face' : esc(w[a]) + ' ' + a).join(' · ')}</div>` : '';
  }
  return '<div class="row" style="gap:6px;margin-top:3px">' + names.map(a => spec[a] === 'boolean'
    ? `<label class="dim" style="font-size:11.5px"><input type="checkbox" data-attr="${esc(a)}" ${w[a] ? 'checked' : ''}> ${esc(a)}</label>`
    : `<select data-attr="${esc(a)}" style="font-size:11.5px;padding:2px 4px"><option value="">${esc(a)}?</option>${spec[a].map(o => `<option ${w[a] === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
  ).join('') + '</div>';
}
function esc(x){ return String(x ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
const PALETTE = ['#2b59c3','#1f9d6b','#c0392b','#8e44ad','#c98a06','#16a085','#d35400'];
function colorOf(kind){ const i = Math.max(0, D.kinds.indexOf(kind)); return PALETTE[(i < 0 ? D.kinds.length : i) % PALETTE.length]; }
function dur(){ return isFinite(v.duration) && v.duration > 0 ? v.duration : (D.durationSec || 1); }
function drawTimeline(){
  const tl = $('tl'); tl.querySelectorAll('.w').forEach(n => n.remove());
  const T = dur();
  tl.classList.toggle('reviewing', Boolean(review));
  windows.forEach(w => { const d = document.createElement('div'); d.className = 'w' + (w.checked ? '' : ' draft') + (review && review.w === w ? ' cur' : '');
    d.style.left = (100 * w.startSec / T) + '%'; d.style.width = Math.max(0.4, 100 * (w.endSec - w.startSec) / T) + '%';
    d.style.background = colorOf(w.kind); d.textContent = w.kind; d.title = `${w.kind} ${fmt(w.startSec)}–${fmt(w.endSec)} s (click to loop it)`;
    d.onclick = e => { e.stopPropagation(); reviewAt(w); }; tl.appendChild(d); });
  const left = windows.filter(w => !w.checked).length;
  $('reviewCount').textContent = windows.length ? `${left} of ${windows.length} not checked yet` : 'No suggested windows yet';
  $('reviewBtn').disabled = !left;
}
$('tl').onclick = e => { const r = $('tl').getBoundingClientRect(); v.currentTime = dur() * (e.clientX - r.left) / r.width; };
// Flash the suggested window over the video while it's playing (and pulse at its IN and OUT).
function tick(){
  const t = v.currentTime; $('ph').style.left = (100 * t / dur()) + '%';
  const f = $('flash'); const on = $('flashOn').checked;
  // In review, only the window under review flashes (its lead-in and tail overlap its neighbours).
  const pool = review ? [review.w] : windows;
  // Loop exactly IN → OUT (and snap back in if IN just moved past the playhead).
  if (review && !v.paused && (t >= review.w.endSec || t < review.w.startSec - 0.04)) loopFrom();
  const w = on ? pool.find(x => t >= x.startSec && t <= x.endSec) : null;
  if (w) {
    const edge = Math.abs(t - w.startSec) < 0.12 ? 'IN' : Math.abs(t - w.endSec) < 0.12 ? 'OUT' : '';
    f.style.setProperty('--k', colorOf(w.kind)); f.classList.add('on');
    $('flashTag').textContent = w.kind.toUpperCase() + (edge ? ' · ' + edge : '') + (w.checked ? '' : ' (suggested)');
    if (edge && !f.classList.contains('edge')) { f.classList.add('edge'); setTimeout(() => f.classList.remove('edge'), 600); }
  } else f.classList.remove('on');
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
v.addEventListener('loadedmetadata', drawTimeline);
// Contiguous labelling (study labels.contiguous): every second has exactly one label, each OUT is the
// next window's IN, and moving a boundary moves the neighbour with it.
const CONTIG = Boolean(D.contiguous);
const EPS = 0.06;
const UNCLEAR = D.kinds.includes('unclear') ? 'unclear' : null;
function ordered(){ return [...windows].sort((a, b) => a.startSec - b.startSec); }
function neighbours(w){ const o = ordered(); const i = o.indexOf(w); return {prev: o[i - 1], next: o[i + 1]}; }
function setEdge(w, which, t){
  t = +fmt(Math.max(0, Math.min(dur(), t)));
  const {prev, next} = neighbours(w);
  if (which === 'in') {
    if (t >= w.endSec - 0.02) { msg('IN has to stay before OUT.', 'bad'); return render(); }
    if (CONTIG && prev && Math.abs(prev.endSec - w.startSec) <= EPS) {
      if (t <= prev.startSec + 0.02) { msg('That would swallow the window before it: change its kind instead.', 'bad'); return render(); }
      prev.endSec = t; prev.checked = false;
    }
    w.startSec = t;
  } else {
    if (t <= w.startSec + 0.02) { msg('OUT has to stay after IN.', 'bad'); return render(); }
    if (CONTIG && next && Math.abs(next.startSec - w.endSec) <= EPS) {
      if (t >= next.endSec - 0.02) { msg('That would swallow the window after it: change its kind instead.', 'bad'); return render(); }
      next.startSec = t; next.checked = false;
    }
    w.endSec = t;
  }
  render();
}
// A new window in a contiguous labelling takes its time from whatever was there (splitting it if needed).
function insertTiled(nw){
  if (CONTIG) {
    for (const x of ordered()) {
      if (x.endSec <= nw.startSec || x.startSec >= nw.endSec) continue;
      x.checked = false;
      if (x.startSec < nw.startSec && x.endSec > nw.endSec) {
        const tail = {...x, startSec: nw.endSec}; x.endSec = nw.startSec; windows.push(tail);
      } else if (x.startSec < nw.startSec) x.endSec = nw.startSec;
      else if (x.endSec > nw.endSec) x.startSec = nw.endSec;
      else windows.splice(windows.indexOf(x), 1);
    }
  }
  windows.push(nw);
}
function gaps(){
  if (!CONTIG) return [];
  const out = []; let t = 0;
  for (const w of ordered()) {
    if (w.startSec - t > EPS) out.push(`gap ${fmt(t)}–${fmt(w.startSec)} s`);
    else if (t - w.startSec > EPS) out.push(`overlap at ${fmt(w.startSec)} s`);
    t = Math.max(t, w.endSec);
  }
  if (isFinite(v.duration) && v.duration - t > 0.15) out.push(`gap ${fmt(t)}–${fmt(v.duration)} s`);
  return out;
}
// Review: each unchecked window loops until it's passed; boundaries and kind can change while it loops.
let review = null;
function loopFrom(){ if (!review) return; v.currentTime = review.w.startSec; v.play(); }
function showReview(){
  const w = review.w; $('review').classList.add('on'); drawTimeline();
  const pos = ordered().indexOf(w) + 1;
  $('reviewQ').textContent = `${pos} of ${windows.length} · ${w.kind.toUpperCase()} ${fmt(w.startSec)} → ${fmt(w.endSec)} s (${fmt(w.endSec - w.startSec)} s) · loops IN → OUT until you pass it` +
    (w.note ? ` · ${w.note}` : '');
  $('rvKinds').innerHTML = D.kinds.map((k, i) => `<button data-k="${esc(k)}" ${k === w.kind ? 'class="primary"' : ''}>${i + 1} ${esc(k)}</button>`).join('');
  $('rvKinds').querySelectorAll('[data-k]').forEach(b => b.onclick = () => setKind(b.dataset.k));
  $('rvNoLabel').textContent = CONTIG && UNCLEAR ? 'Unclear' : 'Not there';
}
function setKind(k){ if (!review) return; review.w.kind = k; render(); showReview(); }
function reviewAt(w){ review = {w}; showReview(); loopFrom(); render(); }
function reviewNext(){
  const o = ordered();
  const from = review ? o.indexOf(review.w) : -1;
  const after = o.slice(from + 1).filter(w => !w.checked);
  const left = after.length ? after : o.filter(w => !w.checked);
  if (!left.length) { endReview('All windows checked. Confirm all & lock when you are sure.'); return; }
  reviewAt(left[0]);
}
function endReview(text){ review = null; $('review').classList.remove('on'); v.pause(); drawTimeline(); if (text) msg(text, 'ok'); }
// Review progress survives a reload (this browser only): windows passed, by kind and exact IN/OUT.
const PROGRESS_KEY = 'gold-review-' + D.clipId;
const wkey = w => `${w.kind}|${fmt(w.startSec)}|${fmt(w.endSec)}`;
function saveProgress(){ try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(windows.filter(w => w.checked).map(wkey))); } catch (e) {} }
function restoreProgress(){
  try { const done = new Set(JSON.parse(localStorage.getItem(PROGRESS_KEY) || '[]')); windows.forEach(w => { if (done.has(wkey(w))) w.checked = true; }); } catch (e) {}
}
$('reviewBtn').onclick = () => { v.playbackRate = Math.min(v.playbackRate || 1, 1); review = null; reviewNext(); };
$('rvYes').onclick = () => { if (!review) return; review.w.checked = true; saveProgress(); render(); reviewNext(); };
$('rvNo').onclick = () => {
  if (!review) return;
  if (CONTIG && UNCLEAR) { review.w.kind = UNCLEAR; review.w.checked = true; }
  else if (CONTIG) { msg('In a contiguous labelling every second keeps a label: pick its kind instead.', 'bad'); return; }
  else windows.splice(windows.indexOf(review.w), 1);
  saveProgress(); render(); reviewNext();
};
$('rvIn').onclick = () => { if (review) { setEdge(review.w, 'in', v.currentTime); showReview(); } };
$('rvOut').onclick = () => { if (review) { setEdge(review.w, 'out', v.currentTime); showReview(); } };
$('rvReplay').onclick = () => loopFrom();
$('rvStop').onclick = () => endReview('');
function render(){
  const tb = $('rows'); tb.innerHTML = '';
  windows.sort((a,b) => a.startSec - b.startSec).forEach((w, i) => {
    const tr = document.createElement('tr');
    const kinds = D.kinds.includes(w.kind) ? D.kinds : D.kinds.concat([w.kind]);
    tr.innerHTML = `<td><input type="checkbox" ${w.checked ? 'checked' : ''}></td>
      <td><select>${kinds.map(k => `<option ${k===w.kind?'selected':''}>${k}</option>`).join('')}</select>
        ${attrControls(w)}
        ${w.draftedBy ? `<div class="dim" style="font-size:11.5px">drafted by ${esc(w.draftedBy)}${w.agentCheck ? ` · ${w.agentCheck.ok ? 'agent-checked ✓' : 'agent unsure'}${w.agentCheck.note ? ': ' + esc(w.agentCheck.note) : ''}` : ''}</div>` : ''}</td>
      <td><input class="t mono" value="${fmt(w.startSec)}"> <button title="set to playhead">⤓</button></td>
      <td><input class="t mono" value="${fmt(w.endSec)}"> <button title="set to playhead">⤓</button></td>
      <td><button title="Loop this window">▶</button> <button>✕</button></td>`;
    const [chk] = tr.querySelectorAll('input[type=checkbox]');
    tr.querySelectorAll('[data-attr]').forEach(el => { el.onchange = () => {
      const a = el.dataset.attr; const v = el.type === 'checkbox' ? el.checked : el.value;
      if (v === '' || v === undefined) delete w[a]; else w[a] = v; }; });
    const [sel] = tr.querySelectorAll('select');
    const [inS, inE] = tr.querySelectorAll('input.t');
    const btns = tr.querySelectorAll('button');
    chk.onchange = () => { w.checked = chk.checked; sync(); };
    sel.onchange = () => { w.kind = sel.value; w.checked = false; render(); };
    inS.onchange = () => { w.checked = false; setEdge(w, 'in', +inS.value); };
    inE.onchange = () => { w.checked = false; setEdge(w, 'out', +inE.value); };
    btns[0].onclick = () => { w.checked = false; setEdge(w, 'in', v.currentTime); };
    btns[1].onclick = () => { w.checked = false; setEdge(w, 'out', v.currentTime); };
    btns[2].onclick = () => reviewAt(w);
    if (review && review.w === w) { tr.className = 'cur'; requestAnimationFrame(() => tr.scrollIntoView({block: 'nearest'})); }
    btns[3].onclick = () => {
      if (CONTIG && UNCLEAR) { w.kind = UNCLEAR; w.checked = false; }
      else if (CONTIG) { msg('In a contiguous labelling every second keeps a label: pick its kind instead.', 'bad'); return; }
      else windows.splice(windows.indexOf(w), 1);
      render();
    };
    tb.appendChild(tr);
  });
  if (!windows.length) tb.innerHTML = '<tr><td colspan="5" class="dim">No windows yet. Mark IN and OUT on the video.</td></tr>';
  sync();
  drawTimeline();
}
function sync(){
  const g = gaps();
  $('gapsMsg').textContent = CONTIG ? (g.length ? `Every second needs a label: ${g.slice(0, 4).join(', ')}${g.length > 4 ? ` (+${g.length - 4} more)` : ''}` : 'Every second is labelled.') : '';
  $('confirm').disabled = !windows.length || g.length > 0 || !windows.every(w => w.checked && w.endSec > w.startSec);
  $('none').style.display = windows.length ? 'none' : '';
}
let stopAt = null;
function playWindow(w, pad = 0.5){ v.currentTime = Math.max(0, w.startSec - pad); stopAt = w.endSec + pad; v.play(); }
v.addEventListener('timeupdate', () => { $('tc').textContent = fmt(v.currentTime) + ' s';
  if (!review && stopAt !== null && v.currentTime >= stopAt) { v.pause(); stopAt = null; } });
document.querySelectorAll('[data-step]').forEach(b => b.onclick = () => { v.pause(); v.currentTime = Math.max(0, v.currentTime + (+b.dataset.step)/FPS); });
document.querySelectorAll('[data-rate]').forEach(b => b.onclick = () => { v.playbackRate = +b.dataset.rate; });
function showPending(){ $('pending').textContent = pendingIn === null ? '—' : 'IN ' + fmt(pendingIn) + ' s → mark OUT'; }
$('markIn').onclick = () => { pendingIn = v.currentTime; showPending(); };
$('markOut').onclick = () => {
  if (pendingIn === null || v.currentTime <= pendingIn) { msg('Mark IN first, then OUT later in the video.', 'bad'); return; }
  const out = v.currentTime; const kb = $('kindBtns'); kb.innerHTML = '';
  D.kinds.forEach(k => { const b = document.createElement('button'); b.textContent = k; b.onclick = () => {
    insertTiled({kind: k, startSec: +fmt(pendingIn), endSec: +fmt(out), confirmed: false, checked: false});
    pendingIn = null; kb.innerHTML = ''; showPending(); render(); }; kb.appendChild(b); });
};
document.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) || e.target.isContentEditable) return;
  if (e.key === ' ') { e.preventDefault(); v.paused ? v.play() : v.pause(); }
  else if (e.key === 'ArrowLeft') { v.pause(); v.currentTime = Math.max(0, v.currentTime - 1/FPS); }
  else if (e.key === 'ArrowRight') { v.pause(); v.currentTime += 1/FPS; }
  else if (review && (e.key === 'y' || e.key === 'Y')) $('rvYes').click();
  else if (review && (e.key === 'x' || e.key === 'X')) $('rvNo').click();
  else if (review && (e.key === 'r' || e.key === 'R')) $('rvReplay').click();
  else if (review && (e.key === 'i' || e.key === 'I')) $('rvIn').click();
  else if (review && (e.key === 'o' || e.key === 'O')) $('rvOut').click();
  else if (review && /^[1-9]$/.test(e.key) && D.kinds[+e.key - 1]) setKind(D.kinds[+e.key - 1]);
  else if (e.key === 'i' || e.key === 'I') $('markIn').click();
  else if (e.key === 'o' || e.key === 'O') $('markOut').click();
});
function msg(t, cls){ const m = $('msg'); m.textContent = t; m.className = cls || ''; }
if ($('pageLink')) $('pageLink').href = D.pageUrl;
let locked = D.locked, unlockArmed = false;
function showStatus(status, reasons){
  $('status').textContent = status;
  $('reasons').innerHTML = (reasons || []).map(r => '<li>' + r.replace(/</g, '&lt;') + '</li>').join('');
  // Promote once the only things missing are the rubric run and promotion itself.
  const onlyPromote = status === 'INCOMPLETE' && (reasons || []).length > 0 &&
    reasons.every(r => r.startsWith('still in ') || r.startsWith("the label rubric hasn't run") || r.startsWith('label rubric failed'));
  $('promote').style.display = onlyPromote ? '' : 'none';
  $('save').textContent = locked ? 'Save edits (unlocks gold)' : 'Save draft';
}
showStatus(D.status, D.reasons);
$('promote').onclick = async () => {
  const res = await fetch(D.promoteUrl, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'});
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) {
    const failed = ((body.rubricReport || {}).checks || []).filter(c => !c.passed).map(c => c.detail || c.name);
    msg('Not promoted: ' + (failed.join('; ') || body.error || ('HTTP ' + res.status)), 'bad');
  } else msg('Promoted.', 'ok');
  const st = body.summary && body.summary.clipStatus;
  if (st) showStatus(st.status, st.reasons);
  else { const r = await fetch(D.pageUrl.replace(/page$/, 'record')).then(x => x.json()).catch(() => null);
         if (r && r.clip) showStatus(r.clip.status.status, r.clip.status.reasons); }
};
async function save(confirmAll, noEvents = false){
  const who = $('who').value.trim();
  if (!confirmAll && locked && !unlockArmed) { unlockArmed = true; msg('These labels are locked (gold). Saving edits unlocks them until a person confirms again. Click again to save.', 'bad'); return; }
  unlockArmed = false;
  if (confirmAll && (!who || ['agent','auto','ai'].includes(who.toLowerCase()))) { msg('Enter your name. Only a person can confirm gold labels.', 'bad'); return; }
  try { localStorage.setItem('gold-labeller', who); } catch (e) {}
  const drafted = $('drafted').value.split(',').map(s => s.trim()).filter(Boolean);
  const doc = {...D.events, draftedFrom: drafted, durationSec: isFinite(v.duration) && v.duration > 0 ? +v.duration.toFixed(3) : (D.durationSec || D.events.durationSec),
    windows: windows.map(({checked, ...w}) => confirmAll ? {...w, confirmed: true, confirmedBy: who} : {...w, confirmed: false, confirmedBy: undefined})};
  if (confirmAll) doc.confirmedBy = who; else delete doc.confirmedBy;
  if (noEvents) { doc.windows = []; doc.confirmedNoEvents = true; } else delete doc.confirmedNoEvents;
  const counts = {}; document.querySelectorAll('[data-count]').forEach(i => { if (i.value !== '') counts[i.dataset.count] = +i.value; });
  if (noEvents) D.kinds.forEach(k => { counts[k] = 0; });
  if (Object.keys(counts).length) doc.scriptedCounts = counts; else delete doc.scriptedCounts;
  const res = await fetch(D.saveUrl, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(doc)});
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) { msg(body.error || ('Save failed (HTTP ' + res.status + ')'), 'bad'); return; }
  const st = body.summary && body.summary.clipStatus;
  locked = Boolean(st && st.labelsLocked);
  if (st) showStatus(st.status, st.reasons);
  msg(confirmAll ? 'Confirmed and locked.' : 'Draft saved (not confirmed).', 'ok');
}
// What this footage is for: the study's goal and the person's words about this recording.
const WORDS = {goal: 'What they were trying to do', feelsWrong: 'What felt wrong', expected: 'What they expected instead'};
function renderCtx(){
  const c = D.context || {}, st = D.study || null, rows = [];
  if (st) {
    rows.push(`<tr><th>Study question</th><td>${st.missing.includes('goal') ? '<span class="miss">Not written yet.</span> ' + esc(st.ask[0] || '') : esc(st.question)}</td></tr>`);
    rows.push(`<tr><th>What good looks like</th><td>${st.success ? esc(st.success) : '<span class="miss">Not written yet.</span>'}</td></tr>`);
  }
  for (const k of ['goal', 'feelsWrong', 'expected']) {
    if (c[k]) rows.push(`<tr><th>${WORDS[k]}</th><td>${esc(c[k])}</td></tr>`);
    else if ((c.missing || []).includes(k)) rows.push(`<tr><th>${WORDS[k]}</th><td><span class="miss">Not given.</span></td></tr>`);
  }
  $('ctx').innerHTML = rows.join('');
  const need = [];
  if (st && st.missing.includes('goal')) need.push(['q', 'What should this study find out? (one question)']);
  if (st && !st.success) need.push(['s', 'What does good look like? (what would make you say it is fixed)']);
  for (const k of (c.missing || [])) need.push([k, (D.asks || {})[k] || WORDS[k]]);
  $('ctxEdit').innerHTML = need.length ? need.map(([id, q]) => `<label style="flex:1 1 280px" class="dim">${esc(q)}<textarea rows="2" data-ctx="${id}"></textarea></label>`).join('') +
    '<button id="ctxSave">Save these</button>' : '';
  if (need.length) $('ctxSave').onclick = saveCtx;
}
async function saveCtx(){
  const val = id => (document.querySelector(`[data-ctx="${id}"]`) || {}).value?.trim() || '';
  const who = $('who').value.trim() || 'person (labelling page)';
  const clip = {}; for (const k of ['goal', 'feelsWrong']) if (val(k)) clip[k] = val(k);
  if (Object.keys(clip).length) {
    const r = await fetch(D.contextUrl, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({...clip, by: who})}).then(x => x.json()).catch(() => ({}));
    if (!r.ok) { msg(r.error || 'Could not save', 'bad'); return; } D.context = r.context;
  }
  const def = {}; if (val('q')) def.question = val('q'); if (val('s')) def.success = val('s');
  if (D.study && Object.keys(def).length) {
    const r = await fetch(D.study.definitionUrl, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({...def, by: who})}).then(x => x.json()).catch(() => ({}));
    if (!r.ok) { msg(r.error || 'Could not save the study goal', 'bad'); return; }
    if (def.question) { D.study.question = def.question; D.study.missing = D.study.missing.filter(m => m !== 'goal'); }
    if (def.success) D.study.success = def.success;
  }
  renderCtx(); msg('Saved in your words.', 'ok');
}
renderCtx();
restoreProgress();
$('save').onclick = () => save(false);
$('confirm').onclick = () => save(true);
$('none').onclick = () => save(true, true);
render();
</script></body></html>
"""


def render_label_page(
    *,
    clip_id: str,
    title: str,
    video_url: str,
    raw_file: str,
    kinds: list[str],
    events_doc: dict[str, Any] | None,
    how_to: str | None,
    status: str,
    fps: float | None,
    reasons: list[str] | None = None,
    locked: bool = False,
    duration_sec: float | None = None,
    expected_counts: dict[str, int] | None = None,
    notice: str | None = None,
    context: dict[str, Any] | None = None,
    study: dict[str, Any] | None = None,
    attributes: dict[str, Any] | None = None,
    contiguous: bool = False,
    nav_html: str | None = None,
) -> str:
    events = dict(events_doc or {})
    events.setdefault("windows", [])
    data = {
        "clipId": clip_id,
        "rawFile": raw_file,
        "kinds": kinds or ["select", "dismiss"],
        "events": events,
        "fps": fps or 30,
        "durationSec": duration_sec,
        "expectedCounts": expected_counts or {},
        "saveUrl": f"/api/datasets/{clip_id}/events",
        "promoteUrl": f"/api/datasets/{clip_id}/promote",
        "pageUrl": f"/api/datasets/{clip_id}/page",
        "status": status,
        "reasons": reasons or [],
        "locked": locked,
        # Context is not use data: it says what the footage is for, so it shows during the blind pass.
        "context": context or {},
        "asks": {"goal": "What were you trying to do in this recording?", "feelsWrong": "What felt wrong while you did it? (\"nothing\" is a fine answer)"},
        "contextUrl": f"/api/datasets/{clip_id}/context",
        "study": study,
        "attributes": attributes or {},
        "contiguous": bool(contiguous),
    }
    replacements = {
        "__TITLE__": html.escape(title),
        "__ID__": html.escape(clip_id),
        "__STATUS__": html.escape(status),
        "__HOWTO__": html.escape(how_to or "Mark each window from where the action starts (IN) to where it ends (OUT)."),
        "__VIDEO__": html.escape(video_url),
        # In a study, the shared link bar replaces the lone "recording page" link.
        "__NAV__": nav_html or "",
        "__PAGELINK__": "" if nav_html else ' · <a id="pageLink" href="#">recording page</a>',
        "__NOTICE__": f'<p class="rule" style="margin:8px 0 0">{html.escape(notice)}</p>' if notice else "",
        "__DATA__": json.dumps(data).replace("</", "<\\/"),
    }
    out = TEMPLATE
    for k, v in replacements.items():
        out = out.replace(k, v)
    return out
