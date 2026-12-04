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

from .study_pages import qa_css

TEMPLATE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Label __TITLE__</title>
<style>
__QA_CSS__
/* The labelling page, on the shared QA design (scripts/lib/qa-pages.css). */
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.stage{scroll-margin-top:52px}.stage video{max-height:max(320px,calc(100vh - 400px))}
.vwrap{position:relative;width:fit-content;max-width:100%;margin:0 auto}.vwrap video{width:auto;max-width:100%}
.flash{position:absolute;inset:0;pointer-events:none;border:4px solid transparent;border-radius:14px}
.flash.on{border-color:var(--k)}
.flash .tag{display:none;position:absolute;left:16px;top:16px;padding:6px 13px;border-radius:999px;background:var(--k);color:#000;font-weight:600;font-size:15px;letter-spacing:-.01em}
.flash.on .tag{display:block}.flash.edge{animation:blink .18s 3}@keyframes blink{50%{border-color:transparent}}
.tl{position:relative;height:48px;margin-top:18px;background:var(--stage-raise);border-radius:12px;cursor:pointer;overflow:hidden}
.tl .w{position:absolute;top:5px;bottom:5px;border-radius:6px;color:rgba(0,0,0,.78);font-size:11px;font-weight:600;line-height:38px;padding-left:5px;white-space:nowrap;overflow:hidden}
.tl .w.draft{background-image:repeating-linear-gradient(135deg,rgba(0,0,0,.22) 0 3px,transparent 3px 7px)}
.tl .ph{position:absolute;top:0;bottom:0;width:2px;background:#fff;z-index:3;box-shadow:0 0 0 1px rgba(0,0,0,.45)}
.tl .cut{position:absolute;top:0;bottom:0;z-index:2;pointer-events:none;background:repeating-linear-gradient(135deg,rgba(0,0,0,.55) 0 5px,rgba(0,0,0,.3) 5px 10px)}
.tl.reviewing .w{opacity:.26}.tl.reviewing .w.cur{opacity:1;box-shadow:inset 0 0 0 2px #fff;z-index:2}
.transport{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:16px}
.transport .grow{flex:1}.transport label{color:var(--stage-dim);font-size:13px}
#tc{min-width:84px;text-align:right;font-size:15px;font-weight:600}
.review{display:none;margin-top:18px;padding:20px 22px;border-radius:18px;background:var(--stage-raise)}.review.on{display:block}
#reviewQ{font-size:21px;font-weight:600;letter-spacing:-.018em}
#reviewNote{margin-top:4px;color:var(--stage-dim);max-width:60em}
.review .row{margin-top:16px}
.review .help{margin:16px 0 0;font-size:13px;color:var(--stage-dim);max-width:60em}
.stage .note{margin:14px 0 0;font-size:13px;color:var(--stage-dim)}
.swatch{display:inline-block;width:10px;height:10px;border-radius:3px;flex:none}
.rowsWrap{max-height:62vh;overflow:auto}
tr.cur td{background:color-mix(in srgb,var(--blue) 8%,transparent)}
td{padding-top:10px;padding-bottom:10px}td button{padding:5px 10px;font-size:13px}
td .kind{display:flex;align-items:center;gap:8px}
input.t{width:92px}
.add{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:22px}
.lock{display:grid;gap:18px;max-width:780px}
#msg.ok{color:var(--ok)}#msg.bad{color:var(--bad)}
.miss{color:var(--bad)}
.ctx th{width:230px;padding:9px 18px 9px 0;border:0;font-size:13px;font-weight:500;color:var(--graphite);white-space:normal;vertical-align:top}
.ctx td{padding:9px 0;border:0;font-size:16px}
#reasons{margin:12px 0 0;padding:0;list-style:none;font-size:13px;color:var(--graphite)}
#reasons li{display:inline}#reasons li+li::before{content:"; "}
.rule{margin:8px 0 0;font-size:13px;color:var(--graphite);max-width:60em}
</style></head><body>
__NAV__
<div class="page"><header class="hero compact">
<h1>__TITLE__</h1>
<div class="next"><span class="state wait" id="statusState"><span id="status">__STATUS__</span></span><span class="muted" id="reviewCount"></span></div>
<ul id="reasons"></ul>
<p class="rule">Original video only. The overlay, the live trace and every score stay hidden until you lock these labels, so the gold standard isn't shaped by what the system did.</p>
</header></div>
<section class="stage"><div class="stage-in">
<div class="vwrap"><video id="v" src="__VIDEO__" controls playsinline preload="auto"></video>
<div id="flash" class="flash"><span class="tag" id="flashTag"></span></div></div>
<div id="tl" class="tl" title="Every window. Striped: not checked yet. Click one to loop it."><div id="ph" class="ph"></div></div>
<div class="transport">
<button id="reviewBtn" class="primary">Review drafts</button>
<label><input type="checkbox" id="flashOn" checked> Flash windows</label>
<span class="row" style="gap:6px" title="Only the usable footage is labelled and judged: trim the lead-in (reaching for Record, getting into place) and the lead-out (reaching for Stop). Nothing is cut from the video."><button id="useFrom">Usable from here <kbd>[</kbd></button><button id="useTo">to here <kbd>]</kbd></button><button id="useAll">Whole video</button><span class="muted small" id="usableTxt"></span></span>
<span class="grow"></span>
<button data-step="-1" title="Back one frame (←)">−1 frame</button><button data-step="1" title="Forward one frame (→)">+1 frame</button>
<button data-rate="0.25">¼×</button><button data-rate="0.5">½×</button><button data-rate="1">1×</button>
<span id="tc">0.000 s</span></div>
<div class="review" id="review"><div id="reviewQ"></div><div id="reviewNote"></div>
<div class="row"><button id="rvYes" class="primary">Pass <kbd>Y</kbd></button>
<button id="rvIn">IN here <kbd>I</kbd></button><button id="rvOut">OUT here <kbd>O</kbd></button>
<button id="rvNo"><span id="rvNoLabel">Not there</span> <kbd>X</kbd></button>
<button id="rvReplay">From the start <kbd>R</kbd></button><button id="rvStop">Stop</button></div>
<div class="row" id="rvKinds"></div>
<p class="help">The window loops exactly from its IN to its OUT until you pass it (Y), then the next one starts. While it loops: space pauses, ←/→ step a frame, I / O move IN / OUT to the playhead (the neighbouring window moves with it), a number changes the kind. Progress is kept in this browser if you reload.</p></div>
<p class="note" id="gapsMsg"></p>
</div></section>
<div class="page">
<section class="section"><div class="section-head"><h2>Windows</h2><span class="muted small">Tick a window only after you've played it and it matches the video.</span></div>
<div class="rowsWrap"><table><thead><tr><th></th><th>Kind</th><th>IN (s)</th><th>OUT (s)</th><th></th></tr></thead><tbody id="rows"></tbody></table></div>
<div class="add"><b>New window</b>
<button id="markIn" title="Key I">IN at playhead</button><button id="markOut" title="Key O">OUT at playhead</button>
<span class="muted" id="pending">—</span><span id="kindBtns" class="row"></span></div>
<p class="muted small" style="margin-top:10px">Keys: space plays and pauses, ←/→ step one frame, I and O mark IN and OUT, then pick the kind.</p>
</section>
<section class="section"><h2>Lock the labels</h2><div class="lock">
<div><p class="muted small">How many of each did the person on camera actually do (from the script or the request, not from this list)? Free-form take with no script: leave these empty.</p>
<div class="row" id="counts"></div></div>
<div class="row"><label class="muted small">Drafted from <input id="drafted" style="width:240px"></label>
<label class="muted small">Your name <input id="who" style="width:180px" placeholder="a person, not an agent"></label></div>
<div class="row"><button class="primary" id="confirm" disabled>Confirm all &amp; lock</button><button id="save">Save draft</button>
<button id="none" title="A person watched the whole clip and nothing in it should trigger anything (negative control)">Nothing happens in this clip</button>
<button id="promote" style="display:none">Promote to gold</button></div>
<p id="msg"></p></div></section>
<section class="section" id="ctxCard"><div class="section-head"><h2>What this footage is for</h2><span class="muted small">The person's own words. Missing answers are asked for, never guessed.</span></div>
<table class="ctx" id="ctx"></table><div class="add" id="ctxEdit"></div></section>
<section class="section"><h2>How to label</h2><p class="prose muted">__HOWTO__</p>__NOTICE__</section>
</div>
<script>
const D = __DATA__;
const FPS = D.fps || 30;
const v = document.getElementById('v');
let windows = (D.events.windows || []).map(w => ({...w, checked: false}));
let pendingIn = null;
const $ = id => document.getElementById(id);
$('drafted').value = (D.events.draftedFrom || [D.rawFile]).join(', ');
const scripted = {...D.expectedCounts, ...(D.events.scriptedCounts || {})};
D.kinds.forEach(k => { const l = document.createElement('label'); l.className = 'muted small';
  l.innerHTML = `${k} <input type="number" min="0" style="width:64px" data-count="${k}" value="${scripted[k] ?? ''}">`; $('counts').appendChild(l); });
try { $('who').value = localStorage.getItem('gold-labeller') || ''; } catch (e) {}
function fmt(t){ return (Math.round(t*1000)/1000).toFixed(3); }
// The study's per-window attributes (e.g. hand, nearFace): set on any row, including windows added here.
function attrControls(w){
  const spec = D.attributes || {};
  const names = Object.keys(spec);
  if (!names.length) {
    const shown = ['hand', 'nearFace'].filter(a => w[a] !== undefined && w[a] !== false);
    return shown.length ? `<div class="muted small">${shown.map(a => a === 'nearFace' ? 'near face' : esc(w[a]) + ' ' + a).join(' · ')}</div>` : '';
  }
  return '<div class="row" style="gap:6px;margin-top:3px">' + names.map(a => spec[a] === 'boolean'
    ? `<label class="muted small"><input type="checkbox" data-attr="${esc(a)}" ${w[a] ? 'checked' : ''}> ${esc(a)}</label>`
    : `<select data-attr="${esc(a)}" style="font-size:13px;padding:4px 8px"><option value="">${esc(a)}?</option>${spec[a].map(o => `<option ${w[a] === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
  ).join('') + '</div>';
}
function esc(x){ return String(x ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
// Same colours as the review workstation (scripts/lib/review-workstation.html KIND_COLORS).
const KIND_COLORS = {grab: '#ff9f0a', hold: '#ff375f', aim: '#32ade6', rest: '#8e8e93', unclear: '#c7c7cc', select: '#ff375f', dismiss: '#ff9f0a', negative_select: '#8e8e93', negative_dismiss: '#8e8e93', hold_still: '#30d158', hand_moving: '#ff9f0a', no_hand: '#8e8e93'};
const PALETTE = ['#ff9f0a', '#bf5af2', '#32ade6', '#30d158', '#ff375f', '#ffd60a', '#64d2ff'];
function colorOf(kind){ if (KIND_COLORS[kind]) return KIND_COLORS[kind]; const i = D.kinds.indexOf(kind); return PALETTE[(i < 0 ? D.kinds.length : i) % PALETTE.length]; }
const cap = s => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
function dur(){ return isFinite(v.duration) && v.duration > 0 ? v.duration : (D.durationSec || 1); }
function drawTimeline(){
  const tl = $('tl'); tl.querySelectorAll('.w, .cut').forEach(n => n.remove());
  const T = dur();
  if (usable) for (const [a, b] of [[0, usable.startSec], [usable.endSec, T]]) if (b > a) {
    const c = document.createElement('div'); c.className = 'cut'; c.title = 'Not judged (outside the usable footage)';
    c.style.left = (100 * a / T) + '%'; c.style.width = (100 * (b - a) / T) + '%'; tl.appendChild(c); }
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
    $('flashTag').textContent = cap(w.kind) + (edge ? ' ' + edge : '') + (w.checked ? '' : ' (suggested)');
    if (edge && !f.classList.contains('edge')) { f.classList.add('edge'); setTimeout(() => f.classList.remove('edge'), 600); }
  } else f.classList.remove('on');
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
v.addEventListener('loadedmetadata', drawTimeline);
// The usable footage (events.json "usable"): labelled and judged; the lead-in and lead-out are not. Nothing is
// cut from the video, the trace or the engine tape, so replays stay exact.
let usable = D.events.usable && typeof D.events.usable.startSec === 'number' ? {...D.events.usable} : null;
const uStart = () => usable ? usable.startSec : 0;
const uEnd = () => usable ? usable.endSec : dur();
function setUsable(which, t){
  if (which === 'all') { usable = null; return render(); }
  t = +fmt(Math.max(0, Math.min(dur(), t)));
  const next = {startSec: uStart(), endSec: +fmt(uEnd())};
  next[which === 'from' ? 'startSec' : 'endSec'] = t;
  if (next.endSec - next.startSec < 1) { msg('The usable footage has to be at least a second long.', 'bad'); return; }
  usable = next;
  // Labels live inside it: clip windows at the new edges and drop the ones wholly outside.
  windows = windows.filter(w => w.endSec > usable.startSec + 0.02 && w.startSec < usable.endSec - 0.02);
  windows.forEach(w => {
    if (w.startSec < usable.startSec) { w.startSec = usable.startSec; w.checked = false; }
    if (w.endSec > usable.endSec) { w.endSec = usable.endSec; w.checked = false; }
  });
  render();
}
$('useFrom').onclick = () => setUsable('from', v.currentTime);
$('useTo').onclick = () => setUsable('to', v.currentTime);
$('useAll').onclick = () => setUsable('all');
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
  const out = windows.filter(w => w.startSec < uStart() - 0.02 || w.endSec > uEnd() + 0.02).map(w => `${w.kind} at ${fmt(w.startSec)} s is outside the usable footage`);
  if (!CONTIG) return out;
  let t = uStart();
  for (const w of ordered()) {
    if (w.startSec - t > EPS) out.push(`gap ${fmt(t)}–${fmt(w.startSec)} s`);
    else if (t - w.startSec > EPS) out.push(`overlap at ${fmt(w.startSec)} s`);
    t = Math.max(t, w.endSec);
  }
  if (isFinite(v.duration) && uEnd() - t > 0.15) out.push(`gap ${fmt(t)}–${fmt(uEnd())} s`);
  return out;
}
// Review: each unchecked window loops until it's passed; boundaries and kind can change while it loops.
let review = null;
function loopFrom(){ if (!review) return; v.currentTime = review.w.startSec; v.play(); }
function showReview(){
  const w = review.w; $('review').classList.add('on'); drawTimeline();
  const pos = ordered().indexOf(w) + 1;
  $('reviewQ').textContent = `${pos} of ${windows.length}: ${cap(w.kind)}, ${fmt(w.startSec)} to ${fmt(w.endSec)} s (${fmt(w.endSec - w.startSec)} s)`;
  const ac = w.agentCheck ? (w.agentCheck.ok ? 'AI checked' : 'AI unsure') + (w.agentCheck.note ? ': ' + w.agentCheck.note : '') : '';
  $('reviewNote').textContent = [w.note, ac].filter(Boolean).join(' · ');
  $('rvKinds').innerHTML = D.kinds.map((k, i) => `<button data-k="${esc(k)}" ${k === w.kind ? 'class="active"' : ''}><span class="swatch" style="background:${colorOf(k)}"></span>${esc(k)} <kbd>${i + 1}</kbd></button>`).join('');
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
$('reviewBtn').onclick = () => { v.playbackRate = Math.min(v.playbackRate || 1, 1); review = null; reviewNext();
  document.querySelector('.stage').scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start'}); };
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
      <td><div class="kind"><span class="swatch" style="background:${colorOf(w.kind)}"></span><select>${kinds.map(k => `<option ${k===w.kind?'selected':''}>${k}</option>`).join('')}</select></div>
        ${attrControls(w)}
        ${w.draftedBy ? `<div class="muted small" style="margin-top:4px">drafted by ${esc(w.draftedBy)}${w.agentCheck ? ` · ${w.agentCheck.ok ? 'agent-checked ✓' : 'agent unsure'}${w.agentCheck.note ? ': ' + esc(w.agentCheck.note) : ''}` : ''}</div>` : ''}</td>
      <td><input class="t" value="${fmt(w.startSec)}"> <button title="set to playhead">⤓</button></td>
      <td><input class="t" value="${fmt(w.endSec)}"> <button title="set to playhead">⤓</button></td>
      <td><button title="Loop this window">▶</button> <button>✕</button></td>`;
    const [chk] = tr.querySelectorAll('input[type=checkbox]');
    tr.querySelectorAll('[data-attr]').forEach(el => { el.onchange = () => {
      const a = el.dataset.attr; const v = el.type === 'checkbox' ? el.checked : el.value;
      if (v === '' || v === undefined) delete w[a]; else w[a] = v; }; });
    const [sel] = tr.querySelectorAll('select');
    const [inS, inE] = tr.querySelectorAll('input.t');
    const btns = tr.querySelectorAll('button');
    chk.onchange = () => { w.checked = chk.checked; saveProgress(); drawTimeline(); sync(); };
    sel.onchange = () => { w.kind = sel.value; w.checked = false; render(); };
    inS.onchange = () => { w.checked = false; setEdge(w, 'in', +inS.value); };
    inE.onchange = () => { w.checked = false; setEdge(w, 'out', +inE.value); };
    btns[0].onclick = () => { w.checked = false; setEdge(w, 'in', v.currentTime); };
    btns[1].onclick = () => { w.checked = false; setEdge(w, 'out', v.currentTime); };
    btns[2].onclick = () => reviewAt(w);
    if (review && review.w === w) { tr.className = 'cur'; requestAnimationFrame(() => keepInList(tr)); }
    btns[3].onclick = () => {
      if (CONTIG && UNCLEAR) { w.kind = UNCLEAR; w.checked = false; }
      else if (CONTIG) { msg('In a contiguous labelling every second keeps a label: pick its kind instead.', 'bad'); return; }
      else windows.splice(windows.indexOf(w), 1);
      render();
    };
    tb.appendChild(tr);
  });
  if (!windows.length) tb.innerHTML = '<tr><td colspan="5" class="muted">No windows yet. Mark IN and OUT on the video.</td></tr>';
  sync();
  drawTimeline();
}
// Keep the row under review visible inside the list, without moving the page away from the video.
function keepInList(tr){
  const box = tr.closest('.rowsWrap'); if (!box) return;
  const b = box.getBoundingClientRect(), r = tr.getBoundingClientRect();
  if (r.top < b.top + 32) box.scrollTop += r.top - b.top - 32;
  else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
}
function sync(){
  const g = gaps();
  $('gapsMsg').textContent = g.length ? `${CONTIG ? 'Every second of the usable footage needs a label' : 'Fix first'}: ${g.slice(0, 4).join(', ')}${g.length > 4 ? ` (+${g.length - 4} more)` : ''}` : CONTIG ? 'Every second of the usable footage is labelled.' : '';
  $('usableTxt').textContent = usable ? `Judged ${fmt(usable.startSec)}–${fmt(usable.endSec)} s` : 'Judged: the whole video';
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
  else if (!review && e.key === '[') $('useFrom').click();
  else if (!review && e.key === ']') $('useTo').click();
  else if (e.key === 'i' || e.key === 'I') $('markIn').click();
  else if (e.key === 'o' || e.key === 'O') $('markOut').click();
});
function msg(t, cls){ const m = $('msg'); m.textContent = t; m.className = cls || ''; }
if ($('pageLink')) $('pageLink').href = D.pageUrl;
let locked = D.locked, unlockArmed = false;
const STATUS_WORDS = {VALID: ['ok', 'Gold'], INCOMPLETE: ['wait', 'Not gold yet'], INVALID: ['bad', 'Trust broken']};
function showStatus(status, reasons, goldBy){
  const [cls, word] = STATUS_WORDS[status] || ['muted', status];
  $('status').textContent = word + (status === 'VALID' && goldBy === 'agent' ? ' (checked by AI)' : ''); $('status').title = status; $('statusState').className = 'state ' + cls;
  $('reasons').innerHTML = (reasons || []).map(r => '<li>' + r.replace(/</g, '&lt;') + '</li>').join('');
  // Promote once the only things missing are the rubric run and promotion itself.
  const onlyPromote = status === 'INCOMPLETE' && (reasons || []).length > 0 &&
    reasons.every(r => r.startsWith('still in ') || r.startsWith("the label rubric hasn't run") || r.startsWith('label rubric failed'));
  $('promote').style.display = onlyPromote ? '' : 'none';
  $('save').textContent = locked ? 'Save edits (unlocks gold)' : 'Save draft';
}
showStatus(D.status, D.reasons, D.goldBy);
$('promote').onclick = async () => {
  const res = await fetch(D.promoteUrl, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'});
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) {
    const failed = ((body.rubricReport || {}).checks || []).filter(c => !c.passed).map(c => c.detail || c.name);
    msg('Not promoted: ' + (failed.join('; ') || body.error || ('HTTP ' + res.status)), 'bad');
  } else msg('Promoted.', 'ok');
  const st = body.summary && body.summary.clipStatus;
  if (st) showStatus(st.status, st.reasons, st.goldBy);
  else { const r = await fetch(D.pageUrl.replace(/page$/, 'record')).then(x => x.json()).catch(() => null);
         if (r && r.clip) showStatus(r.clip.status.status, r.clip.status.reasons, r.clip.status.goldBy); }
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
  if (usable) doc.usable = {startSec: usable.startSec, endSec: usable.endSec}; else delete doc.usable;
  const counts = {}; document.querySelectorAll('[data-count]').forEach(i => { if (i.value !== '') counts[i.dataset.count] = +i.value; });
  if (noEvents) D.kinds.forEach(k => { counts[k] = 0; });
  if (Object.keys(counts).length) doc.scriptedCounts = counts; else delete doc.scriptedCounts;
  const res = await fetch(D.saveUrl, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(doc)});
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) { msg(body.error || ('Save failed (HTTP ' + res.status + ')'), 'bad'); return; }
  const st = body.summary && body.summary.clipStatus;
  locked = Boolean(st && st.labelsLocked);
  if (st) showStatus(st.status, st.reasons, st.goldBy);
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
  $('ctxEdit').innerHTML = need.length ? need.map(([id, q]) => `<label style="flex:1 1 280px" class="muted small">${esc(q)}<textarea rows="2" data-ctx="${id}"></textarea></label>`).join('') +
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
    gold_by: str | None = None,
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
        "goldBy": gold_by,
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
        "__QA_CSS__": qa_css(),
        "__NAV__": nav_html
        or '<nav class="bar"><div class="bar-in"><div class="crumbs"><span class="here">' + html.escape(title) + "</span></div>"
        '<div class="switch"><a id="pageLink" href="#">Recording</a><a aria-current="page">Labelling</a></div></div></nav>',
        "__NOTICE__": f'<p class="rule">{html.escape(notice)}</p>' if notice else "",
        "__DATA__": json.dumps(data).replace("</", "<\\/"),
    }
    out = TEMPLATE
    for k, v in replacements.items():
        out = out.replace(k, v)
    return out
