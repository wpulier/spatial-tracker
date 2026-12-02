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
.wrap{max-width:1180px;margin:0 auto;padding:20px 16px 60px;display:grid;gap:14px}
.card{background:var(--panel);border:1px solid var(--border);border-radius:12px;padding:14px}
.dim{color:var(--dim)}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
.stage{display:grid;grid-template-columns:1.4fr 1fr;gap:14px}@media(max-width:900px){.stage{grid-template-columns:1fr}}
video{width:100%;border-radius:10px;background:#000;display:block}
button{font:inherit;border:1px solid var(--border);background:var(--panel);color:var(--text);border-radius:8px;padding:6px 10px;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}button:disabled{opacity:.45;cursor:not-allowed}
input,select{font:inherit;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:5px 7px}
input.t{width:84px}table{width:100%;border-collapse:collapse}td,th{padding:6px;border-top:1px solid var(--border);text-align:left}
th{border-top:none;font-size:12px;color:var(--dim)}.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.rule{border-left:3px solid var(--warn);padding:6px 10px;background:rgba(201,138,6,.08);border-radius:4px}
#msg.ok{color:var(--ok)}#msg.bad{color:var(--bad)}
</style></head><body><main class="wrap">
<div class="card"><div class="row" style="justify-content:space-between"><div><b>Gold pass:</b> __TITLE__ <span class="mono dim">__ID__</span></div>
<div class="dim">status: <b id="status">__STATUS__</b> · <a id="pageLink" href="#">recording page</a></div></div>
<ul id="reasons" class="dim" style="margin:8px 0 0;font-size:12.5px"></ul>
<p class="rule" style="margin:10px 0 0">Original video only. The overlay, the live trace and every score stay hidden until you lock these labels, so the gold standard isn't shaped by what the system did.</p>
<p class="dim" style="margin:8px 0 0">__HOWTO__</p>__NOTICE__</div>
<div class="stage">
<div class="card"><video id="v" src="__VIDEO__" controls playsinline preload="auto"></video>
<div class="row" style="margin-top:10px">
<button data-step="-1">−1 frame</button><button data-step="1">+1 frame</button>
<button data-rate="0.25">¼×</button><button data-rate="0.5">½×</button><button data-rate="1">1×</button>
<span class="mono" id="tc">0.000 s</span></div>
<div class="row" style="margin-top:10px"><b>New window:</b>
<button id="markIn" title="Key I">IN at playhead</button><button id="markOut" title="Key O">OUT at playhead</button>
<span class="mono dim" id="pending">—</span><span id="kindBtns" class="row"></span></div>
<p class="dim" style="margin:8px 0 0;font-size:12.5px">Keys: space play/pause · ←/→ one frame · I / O mark IN / OUT · then pick the kind.</p></div>
<div class="card"><table><thead><tr><th>✓</th><th>Kind</th><th>IN (s)</th><th>OUT (s)</th><th></th></tr></thead><tbody id="rows"></tbody></table>
<p class="dim" style="font-size:12.5px">Tick ✓ only after you have played that window and it matches what happened in the video.</p>
<div style="margin-top:10px"><div class="dim" style="font-size:12.5px">How many of each did the person on camera actually do (from the script or the request, not from this list)?</div>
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
function render(){
  const tb = $('rows'); tb.innerHTML = '';
  windows.sort((a,b) => a.startSec - b.startSec).forEach((w, i) => {
    const tr = document.createElement('tr');
    const kinds = D.kinds.includes(w.kind) ? D.kinds : D.kinds.concat([w.kind]);
    tr.innerHTML = `<td><input type="checkbox" ${w.checked ? 'checked' : ''}></td>
      <td><select>${kinds.map(k => `<option ${k===w.kind?'selected':''}>${k}</option>`).join('')}</select></td>
      <td><input class="t mono" value="${fmt(w.startSec)}"> <button title="set to playhead">⤓</button></td>
      <td><input class="t mono" value="${fmt(w.endSec)}"> <button title="set to playhead">⤓</button></td>
      <td><button>▶</button> <button>✕</button></td>`;
    const [chk] = tr.querySelectorAll('input[type=checkbox]');
    const [sel] = tr.querySelectorAll('select');
    const [inS, inE] = tr.querySelectorAll('input.t');
    const btns = tr.querySelectorAll('button');
    chk.onchange = () => { w.checked = chk.checked; sync(); };
    sel.onchange = () => { w.kind = sel.value; w.checked = false; render(); };
    inS.onchange = () => { w.startSec = +inS.value; w.checked = false; render(); };
    inE.onchange = () => { w.endSec = +inE.value; w.checked = false; render(); };
    btns[0].onclick = () => { w.startSec = v.currentTime; w.checked = false; render(); };
    btns[1].onclick = () => { w.endSec = v.currentTime; w.checked = false; render(); };
    btns[2].onclick = () => playWindow(w);
    btns[3].onclick = () => { windows.splice(windows.indexOf(w), 1); render(); };
    tb.appendChild(tr);
  });
  if (!windows.length) tb.innerHTML = '<tr><td colspan="5" class="dim">No windows yet. Mark IN and OUT on the video.</td></tr>';
  sync();
}
function sync(){
  $('confirm').disabled = !windows.length || !windows.every(w => w.checked && w.endSec > w.startSec);
  $('none').style.display = windows.length ? 'none' : '';
}
let stopAt = null;
function playWindow(w){ v.currentTime = Math.max(0, w.startSec - 0.5); stopAt = w.endSec + 0.5; v.play(); }
v.addEventListener('timeupdate', () => { $('tc').textContent = fmt(v.currentTime) + ' s'; if (stopAt !== null && v.currentTime >= stopAt) { v.pause(); stopAt = null; } });
document.querySelectorAll('[data-step]').forEach(b => b.onclick = () => { v.pause(); v.currentTime = Math.max(0, v.currentTime + (+b.dataset.step)/FPS); });
document.querySelectorAll('[data-rate]').forEach(b => b.onclick = () => { v.playbackRate = +b.dataset.rate; });
function showPending(){ $('pending').textContent = pendingIn === null ? '—' : 'IN ' + fmt(pendingIn) + ' s → mark OUT'; }
$('markIn').onclick = () => { pendingIn = v.currentTime; showPending(); };
$('markOut').onclick = () => {
  if (pendingIn === null || v.currentTime <= pendingIn) { msg('Mark IN first, then OUT later in the video.', 'bad'); return; }
  const out = v.currentTime; const kb = $('kindBtns'); kb.innerHTML = '';
  D.kinds.forEach(k => { const b = document.createElement('button'); b.textContent = k; b.onclick = () => {
    windows.push({kind: k, startSec: +fmt(pendingIn), endSec: +fmt(out), confirmed: false, checked: false});
    pendingIn = null; kb.innerHTML = ''; showPending(); render(); }; kb.appendChild(b); });
};
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.key === ' ') { e.preventDefault(); v.paused ? v.play() : v.pause(); }
  else if (e.key === 'ArrowLeft') { v.pause(); v.currentTime = Math.max(0, v.currentTime - 1/FPS); }
  else if (e.key === 'ArrowRight') { v.pause(); v.currentTime += 1/FPS; }
  else if (e.key === 'i' || e.key === 'I') $('markIn').click();
  else if (e.key === 'o' || e.key === 'O') $('markOut').click();
});
function msg(t, cls){ const m = $('msg'); m.textContent = t; m.className = cls || ''; }
$('pageLink').href = D.pageUrl;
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
    }
    replacements = {
        "__TITLE__": html.escape(title),
        "__ID__": html.escape(clip_id),
        "__STATUS__": html.escape(status),
        "__HOWTO__": html.escape(how_to or "Mark each window from where the action starts (IN) to where it ends (OUT)."),
        "__VIDEO__": html.escape(video_url),
        "__NOTICE__": f'<p class="rule" style="margin:8px 0 0">{html.escape(notice)}</p>' if notice else "",
        "__DATA__": json.dumps(data).replace("</", "<\\/"),
    }
    out = TEMPLATE
    for k, v in replacements.items():
        out = out.replace(k, v)
    return out
