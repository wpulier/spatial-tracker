"""HTML pages and the agent brief for QA studies (no dependencies, open from disk or from the hub).

Pages are rebuilt from the files every time the hub serves them and after every change, so the
status they show is never older than the last write. Links are relative, so the same page works
from disk (`file://`) and under `/api/studies/<project>/<surface>/...` on the hub.

Blind gold pass: until a person locks a clip's labels, its pages show what the labelling still
needs, never what the system did on it (overlay, trace, scores, experiment numbers).
"""
from __future__ import annotations

import html
import json
import os
import urllib.parse
from pathlib import Path
from typing import Any

from .clip_status import read_json
from .studies import (
    clip_record,
    list_studies,
    load_study,
    projects_root,
    read_log,
    study_of_clip,
    study_record,
    utc_now,
)

# Absolute links on pages opened from disk point at the hub (override when it runs elsewhere).
HUB = os.environ.get("SPATIAL_TRACKER_URL", "http://127.0.0.1:8770").rstrip("/")
WORKSTATION_TEMPLATE = Path(__file__).resolve().parents[2] / "scripts" / "lib" / "review-workstation.html"
STATUS_SHORT = {"VALID": "Gold", "INCOMPLETE": "Not gold yet", "INVALID": "Trust broken"}
STATUS_CLASS = {"VALID": "ok", "INCOMPLETE": "wait", "INVALID": "bad"}
STATUS_WORDS = {
    "VALID": "Gold: counts for QA",
    "INCOMPLETE": "Not gold yet: results on it are exploratory",
    "INVALID": "Trust broken: excluded until redone",
}
HIDDEN = '<span class="muted">hidden until a person locks this clip\'s labels</span>'
READINESS_CLASS = {"ready": "ok", "needs-baseline": "wait", "needs-gold": "wait", "empty": "muted", "needs-context": "bad"}
CONTEXT_WORDS = {"goal": "What they were trying to do", "feelsWrong": "What felt wrong", "expected": "What they expected instead"}
# One design for the study, recording and labelling pages (and the review workstation).
QA_STYLE = Path(__file__).resolve().parents[2] / "scripts" / "lib" / "qa-pages.css"


def qa_css() -> str:
    try:
        return QA_STYLE.read_text(encoding="utf-8")
    except OSError:
        return ""


def esc(v: Any) -> str:
    return html.escape("" if v is None else str(v))


def plural(n: Any, word: str, many: str | None = None) -> str:
    n = int(n or 0)
    return f"{n} {word if n == 1 else (many or word + 's')}"


def sentence(text: Any) -> str:
    s = str(text or "")
    return s[:1].upper() + s[1:]


def when(iso: Any) -> str:
    """2026-12-02T23:47:36Z → 2 Dec 2026, 23:47 UTC (anything else as given)."""
    s = str(iso or "")
    try:
        from datetime import datetime

        t = datetime.strptime(s[:19], "%Y-%m-%dT%H:%M:%S")
        return f"{t.day} {t:%b %Y, %H:%M} UTC"
    except ValueError:
        return s


def linkify(text: Any) -> str:
    """Escape text and turn the hub URLs in it into links (blocker fixes name the page to open)."""
    import re

    out = []
    for k, piece in enumerate(re.split(r"(https?://[^\s,;()]*[^\s,;().])", str(text or ""))):
        out.append('<a href="' + esc(piece) + '">' + esc(piece) + "</a>" if k % 2 else esc(piece))
    return "".join(out)


def state(cls: str, text: str) -> str:
    return '<span class="state ' + esc(cls) + '">' + esc(text) + "</span>"


def badge(status: str, gold_by: str | None = None) -> str:
    text = STATUS_SHORT.get(status, status)
    if status == "VALID" and gold_by == "agent":
        text += " (checked by AI)"
    return state(STATUS_CLASS.get(status, "muted"), text)


def readiness_pill(r: dict[str, Any] | None) -> str:
    if not r:
        return ""
    return state(READINESS_CLASS.get(str(r.get("state")), "muted"), str(r.get("label") or ""))


def context_section(ctx: dict[str, Any] | None, cid: str) -> str:
    """The person's own words about a recording. Missing answers say so; nobody guesses them."""
    ctx = ctx or {}
    items = []
    for k, label in CONTEXT_WORDS.items():
        v = ctx.get(k)
        if v:
            items.append("<div><dt>" + esc(label) + "</dt><dd>" + esc(v) + "</dd></div>")
        elif k in (ctx.get("missing") or []):
            items.append("<div><dt>" + esc(label) + '</dt><dd class="missing">Not given yet. Ask the person; don\'t guess.</dd></div>')
    if not items:
        return ""
    out = '<section class="section"><h2>In their own words</h2><dl class="words">' + "".join(items) + "</dl>"
    if ctx.get("missing"):
        out += (
            '<p class="muted small" style="margin-top:20px">Add them on the labelling page, or <code>POST ' + esc(HUB) + "/api/datasets/"
            + esc(cid) + '/context {"goal": "...", "feelsWrong": "..."}</code>.</p>'
        )
    elif ctx.get("by") or ctx.get("updatedAt"):
        out += '<p class="muted small" style="margin-top:20px">' + esc(" ".join(x for x in (str(ctx.get("by") or ""), when(ctx.get("updatedAt"))) if x)) + "</p>"
    return out + "</section>"


def arena_section(items: list[dict[str, Any]] | None) -> str:
    """Is this a good arena for QA? Required items gate experiments; recommended ones make results trustworthy."""
    if not items:
        return ""
    ready = all(i["ok"] for i in items if i["required"])
    first = next((i for i in items if not i["ok"] and i["required"]), None)
    rows = []
    for i in items:
        cls = "done" if i["ok"] else ("now" if i is first else ("todo required" if i["required"] else "todo"))
        extra = "" if i["required"] or i["ok"] else ' <span class="muted small">recommended</span>'
        then = '<div class="then">' + esc(i["next"]) + "</div>" if not i["ok"] and i.get("next") else ""
        rows.append('<li class="' + cls + '"><span class="mark">' + ("✓" if i["ok"] else "") + "</span><div>" + esc(i["label"]) + extra + "</div>" + then + "</li>")
    head = "Ready. Results here count." if ready else "Not yet. Until the required steps are done, results here would be guesses."
    return '<section class="section"><h2>Ready for QA?</h2><p class="intro">' + esc(head) + '</p><ol class="steps">' + "".join(rows) + "</ol></section>"


def grade_text(g: dict[str, Any] | None) -> str:
    return f"{g['grade']} ({g['mean']})" if g and g.get("grade") else "—"


def replay_check(rec: dict[str, Any]) -> tuple[str, str] | None:
    """Does the recording's own engine tape replay to its live trace byte for byte (docs/REPLAY_FIDELITY.md)?
    (css class, sentence), or None for a clip with no live session (imported footage)."""
    live = next((r for r in rec.get("runs") or [] if r.get("kind") == "as-recorded"), None)
    if live is None:
        return None
    if not live.get("tape"):
        return ("muted", "No engine tape: recorded before tapes existed. Sim-live it once (Studio › Gym) to get an exact reference for experiments.")
    p = live.get("parity")
    if not p:
        return ("muted", "Replay = live not checked yet (it runs when a recording lands). Run: node scripts/tape-replay.mjs check --clip " + str(rec["id"]) + " --write")
    if p.get("status") == "exact":
        return ("ok", f"Replays exactly like live: {p.get('rowsIdentical')} of {p.get('rowsFromEngine')} trace rows byte-identical (checked {when(p.get('checkedAt'))}).")
    if p.get("status") == "error":
        return ("bad", "Couldn't replay this recording's engine tape, so replay = live is unproven: " + str(p.get("error") or "").strip()[-200:] + ". Experiments can't use it until that's fixed.")
    fd = p.get("firstDiff") or {}
    where = f" First difference at {fd.get('videoTimeSec')} s, field {fd.get('field')}." if fd else ""
    return ("bad", f"Replay doesn't match live ({p.get('status')}): {p.get('rowsIdentical')} of {p.get('rowsFromEngine')} rows identical.{where} Experiments can't use this recording until that's fixed.")


WIN_STATE = {
    "none": ("wait", "Not stated yet"),
    "draft": ("wait", "Drafted, not locked yet"),
    "confirmed": ("ok", "Locked"),
    "changed": ("bad", "Changed since it was locked"),
}


def _post_script(btn: str, url: str, build: str, ok: str) -> str:
    """A small form posting JSON to the hub: `build` is a JS expression for the body (or null to stop), `ok` runs on success."""
    return (
        "<script>(function(){var b=document.getElementById(" + json.dumps(btn) + ");if(!b)return;"
        + "try{var w=document.querySelector('[data-who]');if(w&&!w.value)w.value=localStorage.getItem('gold-labeller')||'';}catch(e){}"
        + "b.onclick=async function(){var m=document.getElementById(" + json.dumps(btn + "Msg") + ");var body=(function(){" + build + "})();if(!body)return;"
        + "try{var r=await fetch(" + json.dumps(url) + ",{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});var j=await r.json();"
        + "if(j.ok){try{if(body.by&&!/^agent:/.test(body.by))localStorage.setItem('gold-labeller',body.by);}catch(e){}" + ok + "}else{m.textContent=j.error||'Not saved.';}}"
        + "catch(e){m.textContent='The hub is not answering: '+e;}};})();</script>"
    )


def win_section(doc: dict[str, Any], w: dict[str, Any] | None, step: dict[str, Any] | None = None) -> str:
    """How we'll know it's better: each thing the person said, and what the agent measures for it. The agent locks
    the measurements before any result; the person can say they're not what they meant. The exact rules fold away."""
    w = w or {"status": "none", "plain": "Not stated yet.", "rows": [], "judging": [], "facts": [], "notJudged": [], "byPain": []}
    head = '<section class="section step" id="win">' + step_head(step, "How we'll know it's better", "What the agent measures for each thing you said. It's locked before any result, so it can't be moved to fit one.")
    if w["status"] == "none":
        return head + '<p class="muted">Once you\'ve said what it should feel like and what\'s wrong now, the agent turns your words into measurements here.</p></section>'
    groups = []
    for g in w.get("byPain") or []:
        if g.get("unlinked"):
            said = '<p class="said muted">Not from anything you said yet</p>'
        elif g.get("fromIdeal"):
            said = '<p class="said"><span class="muted">You said it should feel like:</span> “' + esc(g["said"]) + "”</p>"
        elif g.get("fromQuestion"):
            said = '<p class="said"><span class="muted">From the study\'s question:</span> “' + esc(g["said"]) + "”</p>"
        else:
            said = '<p class="said"><span class="muted">You said:</span> “' + esc(g["said"]) + "”</p>"
        ms = "".join("<li>" + esc(m) + "</li>" for m in g["measures"]) or '<li class="muted">Nothing measured for this yet.</li>'
        groups.append('<div class="map">' + said + '<ul class="measures">' + ms + "</ul></div>")
    out = head + "".join(groups)
    if w.get("kept"):
        out += '<p class="kept">And none of these may get worse: ' + esc(", ".join(w["kept"])) + ".</p>"
    fb = w.get("openFeedback") or []
    if w["status"] == "confirmed" and not fb:
        c = w.get("confirmed") or {}
        out += '<p class="small"><span class="state ok">Locked</span> <span class="muted">by ' + esc(c.get("by")) + ", " + esc(when(c.get("at"))) + ", before any result.</span></p>"
    elif fb:
        out += '<p class="small"><span class="state wait">Being redrafted</span> <span class="muted">You said: “' + esc(fb[-1]["text"]) + "”</span></p>"
    else:
        out += '<p class="small"><span class="state wait">Not locked yet</span> <span class="muted">The agent locks these before the experiment runs.</span></p>'
    ref = doc["projectId"] + "/" + doc["surface"] + "/" + doc["id"]
    out += (
        '<details class="fold"><summary>Not what you meant? Tell the agent</summary><div class="form">'
        + '<textarea id="fbText" rows="2" placeholder="What matters to you that this misses, or gets wrong"></textarea>'
        + '<div class="confirm-row"><input data-who id="fbWho" placeholder="Your name" aria-label="Your name"><button id="fb">Send</button><span class="muted small" id="fbMsg"></span></div></div></details>'
        + _post_script(
            "fb",
            HUB + "/api/studies/" + ref + "/win/feedback",
            "var t=document.getElementById('fbText').value.trim(),who=document.getElementById('fbWho').value.trim();"
            "if(!t){document.getElementById('fbMsg').textContent='Say what isn\\'t right first.';return null;}"
            "if(!who){document.getElementById('fbMsg').textContent='Type your name first.';return null;}return {text:t,by:who};",
            "location.reload();",
        )
    )
    rows = "".join(
        "<tr><td>" + ("Must get better" if r["role"] == "target" else "Must not get worse") + "</td><td><b>" + esc(r["label"]) + "</b>"
        + ('<div class="muted small">' + esc(r.get("means") or "") + "</div>" if r.get("means") else "")
        + "</td><td>" + esc(r["rule"].split(": ", 1)[-1]) + ('<div class="muted small">and no worse than: ' + esc(r["alsoGuard"].split(": ", 1)[-1]) + "</div>" if r.get("alsoGuard") else "")
        + "</td></tr>"
        for r in w["rows"]
    )
    judging = "".join("<li>" + esc(x) + "</li>" for x in (w.get("judging") or []) + (w.get("facts") or []))
    out += '<details class="fold"><summary>The exact rules (for agents)</summary><p class="muted small">' + esc(w["plain"]) + "</p>"
    if w.get("why"):
        out += '<p class="muted small">Why: ' + esc(w["why"]) + "</p>"
    out += "<table><tr><th>Role</th><th>Measurement</th><th>Counts as</th></tr>" + rows + '</table><ul class="plain" style="margin-top:14px">' + judging + "</ul>"
    out += ('<p class="muted small">Measured but not judged: ' + esc(", ".join(w.get("notJudged") or [])) + ".</p>" if w.get("notJudged") else "")
    out += ('<p class="muted small">Fingerprint ' + esc(w.get("sha")) + "</p>" if w.get("sha") else "") + "</details>"
    return out + "</section>"


def goal_section(rec: dict[str, Any], step: dict[str, Any] | None) -> str:
    """The question, and what's wrong now in the person's words (quoted from what they said; never asked up front)."""
    from .studies import pain_notes

    doc = rec["study"]
    out = '<section class="section step" id="goal">' + step_head(step, "Goal") + '<p class="goal-q">' + esc(doc["question"]) + "</p>"
    notes = pain_notes(rec)
    if notes:
        out += "<h3>What's wrong now, in your words</h3>" + '<ul class="plain">' + "".join("<li>“" + esc(n) + "”</li>" for n in notes) + "</ul>"
    else:
        out += '<p class="muted">What felt wrong is asked after you record.</p>'
    return out + "</section>"


def page(title: str, body: str, data: Any) -> str:
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        "<title>" + esc(title) + "</title><style>" + qa_css() + "</style></head><body>"
        + body + _record_script(data) + "</body></html>"
    )


def link(href: str, text: str) -> str:
    return '<a href="' + esc(href) + '">' + esc(text) + "</a>"


def label_url(study: dict[str, Any], cid: str) -> str:
    """A recording's labelling page. The hub serves it beside clip.html, in the study's footage/<clip>/ folder."""
    ref = "/".join(urllib.parse.quote(str(study[k])) for k in ("projectId", "surface", "id"))
    return HUB + "/api/studies/" + ref + "/footage/" + urllib.parse.quote(cid) + "/label.html"


def nav_bar(crumbs: list[tuple[str, str | None]], right: str = "") -> str:
    """The bar on every QA page: where you are, and (on a recording) its other page."""
    parts = [link(href, text) if href else '<span class="here">' + esc(text) + "</span>" for text, href in crumbs]
    return (
        '<nav class="bar" aria-label="QA pages"><div class="bar-in"><div class="crumbs">'
        + '<span class="sep">›</span>'.join(parts) + "</div>" + right + "</div></nav>"
    )


def clip_nav(study: dict[str, Any], cid: str, current: str, label_href: str, clip_title: str | None = None, loop: list[dict[str, Any]] | None = None) -> str:
    """The bar shared by a recording's page and its labelling page (both live in <study>/footage/<clip>/): the
    crumbs, this recording's two pages, and the study's loop (each step links back to the study page)."""

    def item(key: str, href: str, text: str) -> str:
        return '<a aria-current="page">' + esc(text) + "</a>" if key == current else link(href, text)

    crumbs: list[tuple[str, str | None]] = [
        (study["projectId"] + " / " + study["surface"], "../../../index.html"),
        (study.get("title") or study["id"], "../../index.html"),
        (clip_title or cid, None),
    ]
    switch = '<div class="switch">' + item("clip", "clip.html", "Recording") + item("label", label_href, "Labelling") + "</div>"
    return loop_bar(crumbs, loop, base="../../", active="labels" if current == "label" else "footage", right=switch)


WHOSE = {"you": "Your turn", "agent": "The agent's turn", "done": "Done", "waiting": "Waiting on an earlier step"}


def _step_url(href: str, base: str) -> str:
    """A step's link, from a page `base` away from the study page ("" on the study page, "../../" on a recording's pages)."""
    if not base or href.startswith(("/", "http:", "https:")):
        return href
    return base + ("index.html" + href if href.startswith("#") else href)


def loop_track(loop: list[dict[str, Any]] | None, base: str = "", active: str | None = None) -> str:
    """The QA loop as a track: every step, whose turn it is, and where you are. Each step links to its section."""
    if not loop:
        return ""
    items = []
    for s in loop:
        cls = s["state"] + (" here" if s["current"] else "") + (" on" if active == s["id"] else "")
        tip = WHOSE[s["state"]] + (": " + str(s.get("todo")) if s.get("todo") else ": " + str(s.get("detail")) if s.get("detail") and s["state"] == "waiting" else "")
        aria = ' aria-current="step"' if s["current"] else ""
        node = "✓" if s["state"] == "done" else str(s["n"])
        items.append(
            '<li class="' + cls + '"><a href="' + esc(_step_url(s["href"] if s["state"] != "done" else "#" + s["id"], base)) + '" title="' + esc(tip) + '"' + aria + ">"
            + '<span class="node" aria-hidden="true">' + node + '</span><span class="name">' + esc(s["label"]) + "</span>"
            + '<span class="sr">, ' + esc(WHOSE[s["state"]].lower()) + "</span></a></li>"
        )
    return '<ol class="loop" aria-label="Where this study is">' + "".join(items) + "</ol>"


def turn_button(loop: list[dict[str, Any]] | None, base: str = "") -> str:
    """The one thing the person should do next, as a button (or what the agent is on, when nothing needs them)."""
    mine = [s for s in loop or [] if s["state"] == "you"]
    if mine:
        s = mine[0]
        return '<a class="btn primary turn" href="' + esc(_step_url(s["href"], base)) + '">' + esc(s.get("short") or s.get("todo") or s["label"]) + "</a>"
    agent = next((s for s in loop or [] if s["state"] == "agent"), None)
    if agent:
        return '<span class="turn-wait">The agent is on it: ' + esc(str(agent.get("todo") or "").lower()) + "</span>"
    return '<span class="turn-wait">Nothing needs you right now</span>' if loop else ""


def loop_bar(crumbs: list[tuple[str, str | None]], loop: list[dict[str, Any]] | None, *, base: str = "", active: str | None = None, right: str | None = None) -> str:
    """The top of every study page, recording page and labelling page: where you are, the loop, and your next step."""
    parts = [link(href, text) if href else '<span class="here">' + esc(text) + "</span>" for text, href in crumbs]
    return (
        '<nav class="bar loopbar" aria-label="QA pages"><div class="bar-in"><div class="crumbs">'
        + '<span class="sep">›</span>'.join(parts) + "</div>" + (right if right is not None else turn_button(loop, base)) + "</div>"
        + ('<div class="loop-in">' + loop_track(loop, base, active) + "</div>" if loop else "")
        + "</nav>"
    )


def step_head(step: dict[str, Any] | None, title: str, note: str = "") -> str:
    """A study page section's heading, numbered like its step on the track."""
    state = (step or {}).get("state", "waiting")
    n = "✓" if state == "done" else str((step or {}).get("n", ""))
    return (
        '<div class="step-head"><span class="step-n ' + state + '" aria-hidden="true">' + n + "</span><h2>" + esc(title) + "</h2>"
        + ('<span class="step-whose ' + state + '">' + esc(WHOSE[state]) + "</span>" if step else "")
        + ("</div>" if not note else '</div><p class="step-note">' + esc(note) + "</p>")
    )


def dim(text: str) -> str:
    return '<span class="muted">' + esc(text) + "</span>"


def fmt_bytes(n: Any) -> str:
    try:
        x = float(n)
    except (TypeError, ValueError):
        return ""
    for unit in ("B", "KB", "MB", "GB"):
        if x < 1024 or unit == "GB":
            return f"{x:.0f} {unit}" if unit == "B" else f"{x:.1f} {unit}"
        x /= 1024
    return ""


def fmt_metrics(m: dict[str, Any] | None, limit: int = 8) -> str:
    if not m:
        return dim("no numbers")
    items = [(k, v) for k, v in m.items() if v is None or isinstance(v, (int, float, str, bool))][:limit]
    return "<br>".join('<span class="small">' + esc(k) + ": " + esc(v) + "</span>" for k, v in items)


def result_cell(run_clip: dict[str, Any], current: dict[str, Any] | None) -> str:
    """One clip's numbers in one experiment, shown only when they can be trusted and can't bias labelling."""
    if current is None:
        return dim("clip no longer in the study")
    st = current["status"]
    if st.get("status") == "INVALID":
        return dim("clip is INVALID now (" + (st["reasons"][0] if st.get("reasons") else "trust broken") + "); result not trusted")
    if not st.get("labelsLocked"):
        return HIDDEN
    if run_clip.get("labelsSha256") != st.get("labelsSha256"):
        if not run_clip.get("labelsSha256"):
            return dim("not comparable: scored before these labels existed")
        return dim("superseded: scored against an older version of the labels")
    if run_clip.get("status") == "VALID":
        tag = "official"
    else:
        tag = "exploratory (clip was " + str(run_clip.get("status")) + " then)"
    out = '<div class="muted small">' + esc(tag) + "</div>" + fmt_metrics(run_clip.get("metrics"))
    base = run_clip.get("baselineMetrics")
    if base:
        out += '<div class="muted small" style="margin-top:4px">baseline</div>' + fmt_metrics(base)
    return out


def run_is_open(ex: dict[str, Any], clips_by_id: dict[str, dict[str, Any]]) -> bool:
    """A run's verdict, summary and thesis result can be read once every clip it scored has locked labels."""
    ids = [c.get("id") for c in ex.get("clips") or []]
    return all(i in clips_by_id and clips_by_id[i]["status"].get("labelsLocked") for i in ids)


HIDDEN_VERDICT = '<span class="muted">verdict hidden until every clip in this run has locked labels</span>'


def _short_fields(e: dict[str, Any]) -> str:
    skip = {"at", "event"}
    return ", ".join(f"{k}={v}" for k, v in e.items() if k not in skip and not isinstance(v, (dict, list)))[:240]


def _candidate_text(ex: dict[str, Any]) -> str:
    c = ex.get("candidate")
    if isinstance(c, dict):
        return str(c.get("desc") or c.get("label") or c.get("kind") or "")
    return str(c or "")


def _thesis_id(ex: dict[str, Any]) -> str:
    t = ex.get("thesis")
    return str(t.get("id") or "") if isinstance(t, dict) else ""


def _thesis_text(ex: dict[str, Any]) -> str:
    t = ex.get("thesis")
    if isinstance(t, dict):
        return str(t.get("id") or "") + " → " + str(t.get("verdict") or "")
    return str(t or "")


# ── review workstation (shared with consumer QA runners: scripts/lib/review-workstation.html) ─────


def render_workstation(data: dict[str, Any], header_html: str, footer_html: str = "") -> str:
    template = WORKSTATION_TEMPLATE.read_text(encoding="utf-8")
    payload = json.dumps(data, default=str).replace("<", "\\u003c")
    return (
        template.replace("/*__QA_PAGES_CSS__*/", qa_css(), 1)
        .replace("/*__WORKSTATION_DATA__*/null", payload, 1)
        .replace("<!--__WORKSTATION_HEADER__-->", header_html, 1)
        .replace("<!--__WORKSTATION_FOOTER__-->", footer_html, 1)
    )


def _gold_segments(clip_dir: Path, label_mode: str) -> list[dict[str, Any]]:
    from .clip_status import read_json as _rj

    if label_mode == "event_windows":
        doc = _rj(clip_dir / "events.json") or {}
        return [
            {"state": str(w.get("kind")), "idealInSec": float(w["startSec"]), "idealOutSec": float(w["endSec"])}
            for w in doc.get("windows") or []
            if isinstance(w, dict) and isinstance(w.get("startSec"), (int, float)) and isinstance(w.get("endSec"), (int, float))
        ]
    if label_mode == "frame_exact":
        doc = _rj(clip_dir / "timeline.json") or {}
        return [
            {"state": str(sg.get("state")), "idealInSec": float(sg.get("inSec") or 0), "idealOutSec": float(sg.get("outSec") or 0)}
            for sg in doc.get("segments") or []
            if isinstance(sg, dict) and sg.get("intentRole") != "transition_skew"
        ]
    return []


def _clip_video(clip_dir: Path) -> str | None:
    for name in ("playback.mp4", "raw.mp4", "raw.webm", "raw.mov", "raw.mkv"):
        if (clip_dir / name).is_file():
            return name
    return None


def _run_video(clip_dir: Path, run: dict[str, Any]) -> str | None:
    if run.get("kind") == "as-recorded":
        # What the person saw beats the overlay when the recorder captured their screen.
        for name in ("screen_playback.mp4", "screen.mp4", "screen.webm", "overlay_playback.mp4", "overlay.mp4", "overlay.webm", "overlay.mov"):
            if (clip_dir / name).is_file():
                return name
        return None
    ov = run.get("overlay")
    if ov and (clip_dir / "runs" / run["id"] / ov).is_file():
        return f"runs/{run['id']}/{ov}"
    return None


def workstation_scenario(clip: dict[str, Any], base: str) -> dict[str, Any]:
    """One clip as a workstation scenario. Blind until a person locks its labels."""
    from .clip_status import read_json as _rj

    d = Path(clip["dir"])
    st = clip["status"]
    locked = bool(st.get("labelsLocked"))
    video = _clip_video(d)
    manifest = _rj(d / "manifest.json") or {}
    probe = _rj(d / "probe.json") or {}
    duration = float(manifest.get("durationSec") or probe.get("durationSec") or 0) or None
    sc: dict[str, Any] = {
        "id": clip["id"],
        "label": clip["title"],
        "durationSec": duration or 60,
        "durationGuessed": not duration,
        "originalVideoRel": base + video if video else None,
        "gold": {"locked": locked},
        "idealSegments": [],
        "runs": [],
    }
    if not locked:
        label_url = HUB + "/api/datasets/" + clip["id"] + "/label"
        sc["gold"]["noteHtml"] = (
            "<b>Not gold yet (" + esc(st["status"]) + ").</b> Only the original footage is shown, so the gold pass isn't "
            "shaped by what the system did. " + esc("; ".join(st["reasons"][:3])) + '. <a href="' + esc(label_url) + '">Labelling page</a>.'
        )
        return sc
    sc["idealSegments"] = _gold_segments(d, st["labelMode"])
    if not duration and sc["idealSegments"]:
        sc["durationSec"] = max(x["idealOutSec"] for x in sc["idealSegments"]) + 1
    runs = []
    for r in clip.get("runs") or []:
        score = (r.get("score") or {})
        ws = read_json(d / "runs" / r["id"] / "score.json") if score else None
        ws = (ws or {}).get("workstation") or {}
        superseded = bool(score.get("superseded"))
        video_rel = _run_video(d, r)
        runs.append(
            {
                "modelId": r.get("label") or r["id"],
                "recipeSummary": f"{r.get('kind')} · {r['id']}" + (" · superseded: scored against older labels" if superseded else "") + ("" if score else " · not scored yet"),
                "grade": None if superseded else score.get("grade"),
                "compositeScore": None if superseded else score.get("composite"),
                "videoRel": base + video_rel if video_rel else None,
                "actualSegments": [
                    {"state": str(x.get("kind")), "actualInSec": x.get("start"), "actualOutSec": x.get("end")}
                    for lane in (ws.get("lanes") or [])[:1]
                    for x in lane.get("segments") or []
                    if x.get("start") is not None and x.get("end") is not None
                ],
                "inOutRows": [
                    {
                        "segId": row.get("segId"),
                        "state": row.get("kind"),
                        "isActiveEvent": True,
                        "idealInSec": row.get("idealInSec"),
                        "idealOutSec": row.get("idealOutSec"),
                        "actualInSec": row.get("actualInSec"),
                        "actualOutSec": row.get("actualOutSec"),
                        "inDeltaMs": row.get("inDeltaMs"),
                        "outDeltaMs": row.get("outDeltaMs"),
                        "iouOverlap": None,
                        "flickerCount": None,
                        "verdict": row.get("verdict"),
                        "note": row.get("note"),
                    }
                    for row in ws.get("rows") or []
                ],
                "spuriousSegments": [],
                "selectEvents": [],
                "ticks": ws.get("ticks") or [],
                "curves": ws.get("curves") or [],
                "feel": None,
            }
        )
    runs.sort(key=lambda x: -(x["compositeScore"] if x["compositeScore"] is not None else -1))
    for i, r in enumerate(runs):
        r["rank"] = i + 1
    sc["runs"] = runs
    return sc


def workstation_data(title: str, subtitle: str, clips: list[dict[str, Any]], base_for: Any, board: list[dict[str, Any]]) -> dict[str, Any]:
    scenarios = [workstation_scenario(c, base_for(c)) for c in clips]
    return {
        "name": title,
        "subtitle": subtitle,
        "generatedAt": utc_now(),
        "topK": max([len(s["runs"]) for s in scenarios] + [1]),
        "goldLabel": "GOLD (confirmed by a person)",
        "overlayLabel": "Run recording",
        "leaderboardNote": plural(len(board), "run config") + " across gold clips, mean and worst-case floor",
        "emptyLeaderboardNote": "No scored runs on gold footage yet.",
        "leaderboard": [
            {"rank": i + 1, "modelId": r.get("label") or r["runId"], "recipeSummary": f"{r.get('kind')}, {r['runId']}, " + plural(r["clipCount"], "clip"),
             "grade": r.get("grade"), "meanCompositeScore": r.get("mean"), "minCompositeScore": r.get("floor")}
            for i, r in enumerate(board)
        ],
        "scenarios": scenarios,
    }


# ── clip page ───────────────────────────────────────────────────────────────────────────────────


def render_clip_page(
    rec: dict[str, Any],
    study: dict[str, Any] | None,
    experiments: list[dict[str, Any]],
    clips_by_id: dict[str, dict[str, Any]] | None = None,
) -> str:
    st = rec["status"]
    cid = rec["id"]
    locked = bool(st.get("labelsLocked"))
    lab = label_url(study, cid) if study else HUB + "/api/datasets/" + cid + "/label"

    # Top: where this is, what state it's in, and the one thing to do next. The footage follows on the stage.
    if study:
        top = clip_nav(study, cid, "clip", lab, rec["title"], loop=rec.get("studyLoop"))
    else:
        top = nav_bar([(rec["title"], None)], '<a class="bar-link" href="' + esc(lab) + '">Labelling</a>')
    explain = sentence(STATUS_WORDS[st["status"]].split(": ", 1)[-1]) + "."
    action = '<a class="btn" href="' + esc(lab) + '">Open the labels</a>' if locked else '<a class="btn primary" href="' + esc(lab) + '">Label this recording</a>'
    top += '<div class="page"><header class="hero compact"><h1>' + esc(rec["title"]) + "</h1>"
    if rec.get("request"):
        top += '<p class="lead">Recorded for: ' + esc(rec["request"]) + "</p>"
    rc = replay_check(rec)
    if rc:
        top += '<p class="' + rc[0] + ' small" style="margin-top:10px">' + esc(rc[1]) + "</p>"
    top += '<div class="next">' + badge(st["status"], st.get("goldBy")) + '<span class="muted">' + esc(explain) + "</span>" + action + "</div></header></div>"

    parts: list[str] = [context_section(rec.get("context"), cid)]

    if st["blockers"]:
        steps = "".join(
            '<li class="' + ("now" if i == 0 else "todo") + '"><span class="mark"></span><div>' + esc(sentence(b["reason"])) + "</div>"
            + '<div class="then">' + linkify(b["fix"]) + "</div></li>"
            for i, b in enumerate(st["blockers"])
        )
        gold = '<ol class="steps">' + steps + "</ol>"
    else:
        gold = "<p>Nothing missing. This recording is gold and counts for QA.</p>"
    parts.append(
        '<section class="section"><h2>Path to gold</h2><p class="intro">Labels come from the original video only, '
        "never from the overlay, the trace or a score.</p>" + gold + "</section>"
    )

    runs = []
    for ex in reversed(experiments):
        mine = next((c for c in ex.get("clips") or [] if c.get("id") == cid), None)
        if not mine:
            continue
        verdict = esc(ex.get("verdict") or "") if run_is_open(ex, clips_by_id or {cid: rec}) else HIDDEN_VERDICT
        runs.append(
            "<tr><td>" + esc(when(ex.get("at"))) + "</td><td>" + esc(ex.get("approach") or ex.get("change") or "")
            + '<div class="muted small">' + esc(_candidate_text(ex)) + "</div></td><td>" + verdict
            + "</td><td>" + result_cell(mine, rec) + "</td></tr>"
        )
    evals = []
    for ev in rec["evals"]:
        if not ev.get("labelsSha256"):
            lab_v = "labels version unknown"
        elif ev.get("labelsSha256") == st.get("labelsSha256"):
            lab_v = "current labels"
        else:
            lab_v = "older labels (superseded)"
        nums = fmt_metrics({"macroF1": ev.get("macroF1"), "frameAccuracy": ev.get("frameAccuracy")}) if locked else HIDDEN
        evals.append("<tr><td>" + esc(when(ev.get("createdAt"))) + "</td><td>" + esc(ev.get("source")) + "</td><td>" + esc(lab_v) + "</td><td>" + nums + "</td></tr>")
    qa = '<section class="section"><h2>Results</h2>'
    if not runs and not evals:
        qa += '<p class="muted">No experiments have used this recording yet.</p>'
    elif not locked:
        qa += (
            "<p>" + plural(len(runs) + len(evals), "result") + " recorded.</p><p class=\"muted\">They stay hidden until a person locks this "
            "clip's labels, so the labels aren't steered by what the system did.</p>"
        )
    else:
        if runs:
            qa += "<table><tr><th>When</th><th>Approach</th><th>Verdict</th><th>This recording</th></tr>" + "".join(runs) + "</table>"
        if evals:
            qa += "<h3>Scored runs</h3><table><tr><th>When</th><th>Source</th><th>Labels</th><th>Numbers</th></tr>" + "".join(evals) + "</table>"
    parts.append(qa + "</section>")

    raw = rec.get("raw")
    raw_html = link(raw["file"], raw["file"]) + " " + dim(fmt_bytes(raw["bytes"])) if raw else dim("missing")
    cap = rec.get("capture") or {}
    app = cap.get("app") or {}
    prov = ["Recorded " + when(rec.get("createdAt") or "?"), "from " + str(cap.get("recordedFrom") or "?")]
    if app:
        prov.append(
            "app " + str(app.get("name") or "?") + " at " + str(app.get("commit") or "?") + (" (uncommitted changes)" if app.get("dirty") else "")
        )
    hub = cap.get("trackerHub") or {}
    if hub:
        prov.append("hub at " + str(hub.get("gitCommit") or hub.get("commit") or "?"))
    windows = rec.get("windows")
    if windows:
        kinds_txt = ", ".join(str(k) + " " + str(v) for k, v in windows["byKind"].items())
        labels_txt = f"{windows['confirmed']} of {windows['total']} windows confirmed by a person" + (" (" + kinds_txt + ")" if kinds_txt else "")
    else:
        labels_txt = st["labelMode"]
    use_rows = []
    for f in rec["useData"]:
        name = f["file"]
        if locked or name == "session_meta.json":
            item = link(name, name)
        else:
            item = esc(name) + " " + dim("hidden until the labels are locked")
        use_rows.append("<li>" + item + " " + dim(fmt_bytes(f["bytes"])) + "</li>")
    flags = '<p class="muted small" style="margin-top:12px">' + plural(len(rec["flags"]), "moment") + " flagged while recording.</p>" if rec["flags"] else ""
    parts.append(
        '<section class="section"><h2>Files</h2><div class="cols">'
        + "<div><h3>Original video</h3><p>" + raw_html + '</p><p class="muted small">' + esc(", ".join(prov)) + "."
        + '</p><p class="muted small">Labels: ' + esc(labels_txt) + ".</p></div>"
        + '<div><h3>What the system recorded</h3><ul class="plain">' + ("".join(use_rows) or '<li class="muted">Nothing recorded.</li>') + "</ul>" + flags + "</div>"
        + "</div></section>"
    )

    gold_rows = "".join(
        "<tr><td>" + esc(when(e.get("at"))) + "</td><td>" + esc(e.get("event")) + '</td><td class="muted small">' + esc(_short_fields(e)) + "</td></tr>"
        for e in reversed(rec["goldLog"])
    )
    parts.append(
        '<section class="section"><details><summary>Label history (' + str(len(rec["goldLog"])) + ")</summary>"
        + ("<table><tr><th>When</th><th>What</th><th>Details</th></tr>" + gold_rows + "</table>" if gold_rows else '<p class="muted">Nothing yet.</p>')
        + "</details></section>"
    )
    parts.append(
        '<p class="foot">Built ' + esc(when(rec.get("builtAt"))) + " from the recording's files. "
        + link(HUB + "/api/datasets/" + cid + "/page", "Live page") + "</p>"
    )
    parts.append(_record_script({"clip": _redact_clip(rec)}))
    from .studies import plain_change

    gone = set(rec.get("withdrawnRuns") or [])
    shown = {**rec, "runs": [{**r, "label": plain_change(r.get("label"))} for r in rec.get("runs") or [] if r.get("id") not in gone]}
    data = workstation_data(
        rec["title"],
        f"{cid}: the original video beside each run, graded against gold",
        [shown],
        lambda c: "",
        _clip_board(shown),
    )
    return render_workstation(data, top, '<div class="page">' + "".join(parts) + "</div>")


def _record_script(obj: Any) -> str:
    """The same facts as JSON for agents (same blind rules as the page)."""
    return '<script type="application/json" id="record">' + json.dumps(obj, default=str).replace("</", "<\\/") + "</script>"


def _clip_board(rec: dict[str, Any]) -> list[dict[str, Any]]:
    if rec["status"]["status"] != "VALID":
        return []
    out = []
    for r in rec.get("runs") or []:
        sc = r.get("score") or {}
        if sc.get("composite") is None or sc.get("superseded"):
            continue
        out.append({"runId": r["id"], "label": r.get("label"), "kind": r.get("kind"), "mean": sc["composite"], "floor": sc["composite"], "grade": sc.get("grade"), "clipCount": 1})
    out.sort(key=lambda x: -x["mean"])
    return out


def _redact_clip(rec: dict[str, Any]) -> dict[str, Any]:
    """The embedded JSON follows the same blind rule as the visible page."""
    if rec["status"].get("labelsLocked"):
        return rec
    out = dict(rec)
    out["evals"] = [{"id": e.get("id"), "source": e.get("source"), "createdAt": e.get("createdAt")} for e in rec.get("evals") or []]
    out["runs"] = [{"id": r.get("id"), "kind": r.get("kind"), "label": r.get("label"), "tape": r.get("tape"), "parity": r.get("parity")} for r in rec.get("runs") or []]
    return out


# ── study page ──────────────────────────────────────────────────────────────────────────────────


def _result_section(rec: dict[str, Any], step: dict[str, Any] | None, clips_by_id: dict[str, dict[str, Any]]) -> str:
    """What the latest experiment says, in plain words (the workstation with the videos follows it)."""
    from .studies import latest_result

    out = '<section class="section step" id="results">' + step_head(step, "Results")
    res = latest_result(rec)
    if not res:
        return out + '<p class="muted">No experiment yet. It runs once the win is confirmed and the footage is gold.</p></section>'
    last = next((e for e in reversed(rec["experiments"]) if not e.get("withdrawn")), {})
    if not run_is_open(last, clips_by_id):
        return out + '<p class="muted">The latest result is hidden until every recording in it has locked labels, so the labels can\'t be shaped by it.</p></section>'
    how = []
    how.append("judged by your confirmed win" if res["judgedByWin"] else "not judged by a confirmed win, so it's exploratory")
    if res["fresh"] is False:
        how.append("on footage earlier experiments already used, so it can suggest but not prove")
    elif res["fresh"]:
        how.append("on fresh footage")
    out += '<p class="step-note">Latest: ' + esc(res["experimentId"]) + ", " + esc(when(res["at"])) + ", " + esc("; ".join(how)) + ".</p>"
    rows = "".join(
        '<li class="verdict ' + esc(str(c["verdict"]).lower()) + '"><span class="v">' + esc(c["words"]) + '</span><span class="what">' + esc(c["label"]) + "</span></li>"
        for c in res["configs"]
        if c["verdict"] != "BASELINE"
    ) or '<li class="muted">Only the current defaults were run.</li>'
    out += '<ul class="verdicts">' + rows + "</ul>"
    insights = "".join(
        "<li>" + esc(i.get("text")) + '<div class="muted small">' + esc(", ".join(x for x in (str(i.get("by") or ""), when(i.get("at"))) if x)) + "</div></li>"
        for i in reversed(rec["insights"])
    )
    if insights:
        out += '<h3 style="margin-top:28px">What we\'ve learned</h3><ul class="plain">' + insights + "</ul>"
    out += '<p class="muted small" style="margin-top:22px">Every run with its video, graded against the labels: on each recording\'s page.</p>'
    return out + "</section>"


def journey_section(rec: dict[str, Any]) -> str:
    """Where the study started, what changed since, where it is now: the before and after it exists for."""
    j = rec.get("journey")
    out = '<section class="section" id="journey"><h2>Where we started, where we are</h2>'
    if not j:
        return out + '<p class="muted">Starts with the first recording.</p></section>'
    st = j["start"]
    out += '<p class="small">Started ' + esc(when(st.get("at"))) + " from recording " + esc(st.get("fromRecording")) + " (" + esc("its saved defaults" if st.get("source") == "savedRecipe" else "its live settings") + "), fingerprint " + esc(st.get("sha")) + ".</p>"
    if j.get("startGestures"):
        out += '<p class="small muted">Gestures at the start: ' + esc(", ".join(f"{k} = {v}" for k, v in j["startGestures"].items())) + ".</p>"
    if j["changes"]:
        out += "<table><tr><th>When</th><th>Setting</th><th>Was</th><th>Now</th><th>From run</th></tr>" + "".join(
            "<tr><td>" + esc(when(c["at"])) + "</td><td>" + esc(c["path"]) + "</td><td>" + esc(json.dumps(c["from"])) + "</td><td>" + esc(json.dumps(c["to"])) + '</td><td class="small">' + esc(c.get("runId")) + "</td></tr>"
            for c in j["changes"]
        ) + "</table>"
    out += "<p>" + ("Nothing has changed since the start." if j["same"] else esc(f"{len(j['diff'])} setting(s) differ from the start.")) + "</p>"
    return out + "</section>"


def _agent_details(rec: dict[str, Any], clips_by_id: dict[str, dict[str, Any]]) -> str:
    """Everything an agent needs and a person rarely does: the arena checklist, every experiment, notes, approaches."""
    doc = rec["study"]
    exp_rows = []
    for ex in reversed(rec["experiments"]):
        cells = "".join(
            '<div style="margin-bottom:8px"><div class="muted small">' + esc(c.get("id")) + "</div>"
            + result_cell(c, clips_by_id.get(c.get("id"))) + "</div>"
            for c in ex.get("clips") or []
        )
        exploratory = any(c.get("status") != "VALID" for c in ex.get("clips") or [])
        is_open = run_is_open(ex, clips_by_id)
        what = "<b>" + esc(ex.get("approach") or ex.get("change") or "") + "</b>" + '<div class="muted small">' + esc(_candidate_text(ex)) + "</div>"
        if ex.get("thesis"):
            what += '<div class="muted small">Thesis: ' + (esc(_thesis_text(ex)) if is_open else esc(_thesis_id(ex)) + " (hidden)") + "</div>"
        verdict = (esc(ex.get("verdict") or "") if is_open else HIDDEN_VERDICT) + ('<div class="muted small">exploratory</div>' if exploratory else "")
        if ex.get("withdrawn"):
            reason = esc(ex["withdrawn"].get("reason")) if is_open else "reason hidden until every clip in it is locked"
            verdict = '<s class="muted">' + (esc(ex.get("verdict") or "") if is_open else HIDDEN_VERDICT) + '</s><div class="bad small">Withdrawn ' + esc(when(ex["withdrawn"].get("at"))) + ": " + reason + "</div>"
        cur_win = rec.get("win") or {}
        if ex.get("fidelity") == "exact" and ex.get("verdict") != "BASELINE":
            if not ex.get("winSha") or not ex.get("winConfirmed"):
                verdict += '<div class="muted small">Judged without a confirmed win: exploratory.</div>'
            elif not (cur_win.get("status") == "confirmed" and cur_win.get("sha") == ex.get("winSha")):
                verdict += '<div class="muted small">Judged under an earlier win (' + esc(str(ex["winSha"])[:8]) + ").</div>"
        seen = [f for f in ex.get("footage") or [] if isinstance(f, dict) and not f.get("fresh")]
        if seen and not ex.get("withdrawn"):
            verdict += '<div class="muted small">On footage earlier experiments used: suggests, doesn\'t prove.</div>'
        if ex.get("summary") and is_open:
            verdict += "<div>" + esc(ex["summary"]) + "</div>"
        exp_rows.append("<tr><td>" + esc(when(ex.get("at"))) + "</td><td>" + what + "</td><td>" + verdict + "</td><td>" + cells + "</td></tr>")
    notes = "".join(
        "<li>" + esc(n.get("text")) + '<div class="muted small">' + esc(", ".join(x for x in (str(n.get("by") or ""), when(n.get("at"))) if x)) + "</div></li>"
        for n in reversed([e for e in rec.get("log") or [] if e.get("event") == "note"])
    )
    approaches = "".join(
        "<li><b>" + esc(a["label"]) + "</b>" + (" " + dim("(" + str(a["change"]) + ")") if a.get("change") else "")
        + ('<div class="muted small">' + esc(a["notes"]) + "</div>" if a.get("notes") else "") + "</li>"
        for a in doc.get("approaches") or []
    )
    labels = doc.get("labels") or {}
    req_rows = "".join(
        "<tr><td>" + esc(r["id"]) + "</td><td>" + esc(r["ask"]) + ('<div class="muted small">' + esc(r["why"]) + "</div>" if r.get("why") else "")
        + "</td><td>" + esc(r["state"]) + '</td><td class="muted small">' + esc(", ".join(r.get("clips") or [])) + "</td></tr>"
        for r in rec["requests"]
    )
    out = '<section class="section agents" id="details"><h2>Details for agents</h2><p class="muted small">The working record. '
    out += link("README.md", "The brief for agents") + " says how to pick the study up.</p>"
    out += arena_section(rec.get("arena")).replace('<section class="section">', '<details class="fold"><summary>Is this a good arena for QA?</summary><div>', 1).replace("</section>", "</div></details>") if rec.get("arena") else ""
    out += '<details class="fold"><summary>Every experiment (' + str(len(exp_rows)) + ")</summary>" + (
        "<table><tr><th>When</th><th>Approach</th><th>Verdict</th><th>Per recording</th></tr>" + "".join(exp_rows) + "</table>" if exp_rows else '<p class="muted">None yet.</p>'
    ) + "</details>"
    out += '<details class="fold"><summary>Notes (' + str(notes.count("<li>")) + ')</summary><ul class="plain">' + (notes or '<li class="muted">None.</li>') + "</ul></details>"
    out += '<details class="fold"><summary>Every footage request (' + str(len(rec["requests"])) + ")</summary>" + (
        "<table><tr><th></th><th>Record this</th><th>State</th><th>Recordings</th></tr>" + req_rows + "</table>" if req_rows else '<p class="muted">None.</p>'
    ) + "</details>"
    out += '<details class="fold"><summary>How recordings are labelled, and approaches to compare</summary><div class="cols">'
    out += "<div><h3>How recordings are labelled</h3><p>Kinds: " + esc(", ".join(labels.get("kinds") or [])) + '</p><p class="muted small">' + esc(labels.get("howTo") or "Mark each IN/OUT from the original video only.") + "</p></div>"
    out += '<div><h3>Approaches to compare</h3><ul class="plain">' + (approaches or '<li class="muted">None written down yet.</li>') + "</ul></div></div></details>"
    return out + "</section>"


def _result_line(rec: dict[str, Any], clips_by_id: dict[str, dict[str, Any]]) -> str:
    """The latest result in one line per change (hidden while any recording in it is still being labelled)."""
    from .studies import latest_result

    res = latest_result(rec)
    if not res:
        return ""
    last = next((e for e in reversed(rec["experiments"]) if not e.get("withdrawn")), {})
    if not run_is_open(last, clips_by_id):
        return '<p class="result muted">Latest result: hidden until its labels are locked.</p>'
    rows = [c for c in res["configs"] if c["verdict"] not in ("BASELINE", "NO_EFFECT")]
    if not rows:
        return ""
    if not res["judgedByWin"] or res["fresh"] is False:
        # Exploratory results (no locked measurements, or footage already used) don't count: one line, details folded.
        return '<p class="result muted">No result that counts yet. Earlier runs were exploratory (in Details).</p>'
    return '<div class="result"><h2>Latest result</h2><ul class="verdicts">' + "".join(
        '<li class="verdict ' + esc(str(c["verdict"]).lower()) + '"><span class="v">' + esc(c["words"]) + '</span><span class="what">' + esc(c["label"]) + "</span></li>"
        for c in rows[:4]
    ) + "</ul></div>"


def render_study_page(rec: dict[str, Any]) -> str:
    """Two tabs. You: the goal, the issues in the person's words, and the footage. That's all. System: everything
    the agents work from (the loop, measurements, requests, labels, results, experiments), out of the way."""
    from .studies import pain_notes

    doc = rec["study"]
    clips_by_id = {c["id"]: c for c in rec["clips"]}
    loop = rec.get("loop") or []
    step = {s["id"]: s for s in loop}
    crumbs = '<a href="../index.html">' + esc(doc["projectId"] + " / " + doc["surface"]) + '</a><span class="sep">›</span><span class="here">' + esc(doc.get("title") or doc["id"]) + "</span>"
    bar = (
        '<nav class="bar" aria-label="Study"><div class="bar-in"><div class="crumbs">' + crumbs + "</div>"
        + '<div class="switch" role="tablist"><a href="#you" role="tab" data-tab="you">You</a><a href="#system" role="tab" data-tab="system">System</a></div></div></nav>'
    )

    # You: goal, issues, footage.
    you = '<div class="page you" data-panel="you"><h1 class="you-title">' + esc(doc["title"]) + "</h1>"
    you += '<section class="h-sec"><h2>Goal</h2><p class="goal-q">' + esc(doc["question"]) + "</p></section>"
    notes = pain_notes(rec)
    you += '<section class="h-sec"><h2>Issues</h2>' + (
        '<ul class="issues">' + "".join("<li>" + esc(n) + "</li>" for n in notes) + "</ul>" if notes else '<p class="muted">You\'re asked after each recording.</p>'
    ) + "</section>"
    gym = bool(doc.get("defaultsTarget"))
    def _take_line(r: dict[str, Any]) -> str:
        want, got = int(r.get("takes") or 1), len(r.get("clips") or [])
        return f": take {got + 1} of {want}" if want > 1 else ""

    needed = "".join(
        '<div class="needed"><div><b>Record ' + esc(r["id"]) + esc(_take_line(r)) + "</b><p>" + esc(r["ask"]) + "</p></div>"
        + ('<a class="btn primary" href="' + esc(f"/studio/?tab=gym&study={doc['projectId']}/{doc['surface']}/{doc['id']}&request={r['id']}") + '">Open Studio</a>' if gym else "") + "</div>"
        for r in rec["requests"]
        if r["state"] != "closed" and len(r.get("clips") or []) < int(r.get("takes") or 1)
    )
    left_out = {x["clip"]: x["reason"] for r in rec["requests"] for x in r.get("excluded") or []}
    clips = []
    for c in rec["clips"]:
        video = _clip_video(Path(c["dir"])) if c.get("dir") else None
        st = c["status"]
        lab = step.get("labels") or {}
        act = (
            '<a class="btn primary" href="' + esc(label_url(doc, c["id"])) + '">Check labels</a>'
            if lab.get("state") == "you" and c["id"] in str(lab.get("href") or "")
            else ""
        )
        clips.append(
            '<figure class="clip">' + ('<video src="footage/' + c["id"] + "/" + esc(video) + '" controls preload="metadata" playsinline></video>' if video else "")
            + '<figcaption><a href="footage/' + c["id"] + '/clip.html">' + esc(c["title"]) + "</a> "
            + ('<span class="muted small">Not used: ' + esc(left_out[c["id"]]) + "</span>" if c["id"] in left_out else badge(st["status"], st.get("goldBy")) + act)
            + "</figcaption></figure>"
        )
    you += '<section class="h-sec"><h2>Footage</h2>' + needed + ('<div class="clips">' + "".join(clips) + "</div>" if clips else "") + "</section></div>"

    # System: the agents' working material.
    sysp = '<div class="page sys" data-panel="system" hidden><div class="sys-loop">' + loop_track(loop) + "</div>"
    sysp += goal_section(rec, step.get("goal")) + win_section(doc, rec.get("win"), step.get("win"))
    sysp += '<section class="section step" id="footage">' + step_head(step.get("footage"), "Footage") + "".join(
        '<div class="ask"><div class="ask-id">' + esc(r["id"]) + '</div><div><p class="ask-text">' + esc(r["ask"]) + "</p>"
        + ('<p class="muted small">' + esc(r["why"]) + "</p>" if r.get("why") else "")
        + '<p class="small">' + ("Not recorded yet." if not r.get("clips") else esc(f"{len(r['clips'])} recording(s): " + ", ".join(clips_by_id[x]["title"] if x in clips_by_id else x for x in r["clips"]))) + "</p></div></div>"
        for r in rec["requests"]
        if r["state"] != "closed"
    ) + "".join(
        '<p class="small"><a href="footage/' + c["id"] + '/clip.html">' + esc(c["title"]) + "</a>" + (lambda rc: ' <span class="' + rc[0] + '">' + esc(rc[1]) + "</span>" if rc else "")(replay_check(c)) + "</p>"
        for c in rec["clips"]
    ) + "</section>"
    sysp += '<section class="section step" id="labels">' + step_head(step.get("labels"), "Labels") + "".join(
        '<p class="small"><a href="' + esc(label_url(doc, c["id"])) + '">' + esc(c["title"]) + "</a> " + badge(c["status"]["status"], c["status"].get("goldBy"))
        + ' <span class="muted">' + esc(sentence(c["status"]["reasons"][0]) + "." if c["status"]["reasons"] else "Nothing missing.") + "</span></p>"
        for c in rec["clips"]
    ) + "</section>"
    sysp += _result_section(rec, step.get("results"), clips_by_id)
    sh = step.get("ship") or {}
    sysp += '<section class="section step" id="ship">' + step_head(sh or None, "Ship") + "<p>" + esc(sh.get("todo") or sh.get("detail") or "Once a change is proven better, the person decides whether it becomes the default.") + "</p></section>"
    sysp += journey_section(rec)
    sysp += _agent_details(rec, clips_by_id)
    live = HUB + "/api/studies/" + doc["projectId"] + "/" + doc["surface"] + "/" + doc["id"] + "/index.html"
    sysp += '<p class="foot">Built ' + esc(when(rec["generatedAt"])) + " from the study's files. " + link(live, "Live page") + "</p></div>"

    # One tab at a time; any link into the system tab (#win, #labels, #details...) opens it.
    script = (
        "<script>(function(){var P={you:document.querySelector('[data-panel=you]'),system:document.querySelector('[data-panel=system]')};"
        "function show(){var h=location.hash.slice(1)||'you';var t=P[h]?h:(document.getElementById(h)&&P.system.contains(document.getElementById(h))?'system':'you');"
        "P.you.hidden=t!=='you';P.system.hidden=t!=='system';"
        "document.querySelectorAll('[data-tab]').forEach(function(a){if(a.dataset.tab===t)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});"
        "if(!P[h]&&document.getElementById(h))document.getElementById(h).scrollIntoView();else window.scrollTo(0,0);}"
        "window.addEventListener('hashchange',show);show();})();</script>"
    )
    return page(doc.get("title") or doc["id"], bar + you + sysp + script, _redact_study(rec))


def _redact_study(rec: dict[str, Any]) -> dict[str, Any]:
    by_id = {c["id"]: c for c in rec["clips"]}
    locked = {c["id"] for c in rec["clips"] if c["status"].get("labelsLocked")}
    out = {k: v for k, v in rec.items() if k != "log"}
    out["clips"] = [_redact_clip(c) for c in rec["clips"]]
    experiments = []
    for ex in rec["experiments"]:
        red = {**ex, "clips": [c if c.get("id") in locked else {"id": c.get("id"), "status": c.get("status")} for c in ex.get("clips") or []]}
        if not run_is_open(ex, by_id):
            for k in ("verdict", "summary"):
                red.pop(k, None)
            if isinstance(red.get("thesis"), dict):
                red["thesis"] = {"id": red["thesis"].get("id")}
            red["hidden"] = "verdict hidden until every clip in this run has locked labels"
        experiments.append(red)
    out["experiments"] = experiments
    return out


# ── surface page (all studies on one app screen) ────────────────────────────────────────────────


def render_surface_page(project: str, surface: str, studies: list[dict[str, Any]]) -> str:
    """Every study on this screen, the ones waiting on you first: each with its loop and your next step."""

    def needs_you(s: dict[str, Any]) -> bool:
        return any(x["state"] == "you" for x in s.get("loop") or [])

    rows = []
    for s in sorted(studies, key=lambda x: not needs_you(x)):
        c = s["counts"]
        total = sum(int(v or 0) for v in c.values())
        meta = [plural(total, "recording"), f"{c.get('VALID', 0)} gold"]
        if c.get("INVALID"):
            meta.append(f"{c['INVALID']} trust broken")
        base = s["id"] + "/"
        mine = next((x for x in s.get("loop") or [] if x["state"] == "you"), None)
        action = (
            '<a class="btn primary" href="' + esc(_step_url(mine["href"], base)) + '">' + esc(mine.get("short") or "Open") + "</a>"
            if mine
            else '<a class="btn" href="' + esc(base) + 'index.html">Open</a>'
        )
        rows.append(
            '<li class="study-row"><div class="study-main"><a class="title" href="' + esc(base) + 'index.html">' + esc(s["title"]) + "</a>"
            + '<p class="muted small">' + esc(s["question"]) + "</p>"
            + loop_track(s.get("loop"), base)
            + '<p class="muted small">' + esc(", ".join(meta)) + "." + (" Latest: " + esc(s["latestInsight"]) if s.get("latestInsight") else "") + "</p></div>"
            + action + "</li>"
        )
    waiting = sum(1 for s in studies if needs_you(s))
    lead = (
        f"{waiting} of {plural(len(studies), 'study', 'studies')} need{'s' if waiting == 1 else ''} you. Each study asks one question and answers it with real footage."
        if studies
        else "Each study asks one question and answers it with real footage."
    )
    body = (
        nav_bar([(project + " / " + surface, None)])
        + '<div class="page"><header class="hero study-hero"><h1>Studies</h1><p class="lead">' + esc(lead) + "</p></header>"
        + '<section class="section"><ul class="todo studies">' + ("".join(rows) or '<li class="muted">No studies yet.</li>') + "</ul></section></div>"
    )
    return page(project + " / " + surface + " studies", body, {"projectId": project, "surface": surface, "studies": studies})


# ── README brief for the next agent ─────────────────────────────────────────────────────────────


def readme_arena_lines(rec: dict[str, Any], api: str) -> list[str]:
    """README: the arena checklist, then every missing answer with the question to ask the person."""
    from .context import study_context

    lines: list[str] = []
    items = rec.get("arena") or []
    if items:
        ready = all(i["ok"] for i in items if i["required"])
        lines += ["", "## Is this a good arena for QA?", ""]
        lines += ["Ready to experiment on." if ready else "**Not yet.** Don't run experiments or draw conclusions until the required items pass.", ""]
        lines += [
            f"- [{'x' if i['ok'] else ' '}] {i['label']}" + (" (required)" if i["required"] else "")
            + (f". Next: {i['next']}" if not i["ok"] and i.get("next") else "")
            for i in items
        ]
    sc = study_context(rec["study"])
    asks = [(c["id"], c.get("context") or {}) for c in rec["clips"] if (c.get("context") or {}).get("missing")]
    if sc["missing"] or asks:
        lines += ["", "## Missing context: ask the person, never guess", ""]
        lines += [f"- Study: {q}" for q in sc["ask"]]
        lines += [f"- `{cid}`: " + " / ".join(ctx.get("ask") or []) for cid, ctx in asks]
        lines += [
            "",
            "Write the answers down where every agent reads them:",
            "",
            "```bash",
            f"curl -s -X POST {api}/definition -H 'content-type: application/json' -d '{{\"question\": \"...\", \"success\": \"...\"}}'",
            f"curl -s -X POST {HUB}/api/datasets/<clip>/context -H 'content-type: application/json' "
            + "-d '{\"goal\": \"...\", \"feelsWrong\": \"...\", \"by\": \"<who said it>\"}'",
            "```",
        ]
    return lines


def render_study_readme(rec: dict[str, Any]) -> str:
    doc = rec["study"]
    p, s, sid = doc["projectId"], doc["surface"], doc["id"]
    ref = f"{p}/{s}/{sid}"
    api = f"{HUB}/api/studies/{ref}"
    counts = rec["counts"]
    lines = [f"# Study: {doc.get('title') or sid}", "", f"**Question:** {doc['question']}"]
    if doc.get("success"):
        lines += ["", f"**Success looks like:** {doc['success']}"]
    lines += ["", "**Approaches to compare:**"]
    approaches = [f"- {a['label']}" + (f" ({a['change']})" if a.get("change") else "") for a in doc.get("approaches") or []]
    lines += approaches or ["- none written down yet"]
    lines += [
        "",
        f"**Gold labels:** windows of {', '.join((doc.get('labels') or {}).get('kinds') or [])}."
        + (f" {(doc.get('labels') or {}).get('howTo')}" if (doc.get("labels") or {}).get("howTo") else ""),
        "",
        f"**Footage:** {counts.get('VALID', 0)} gold, {counts.get('INCOMPLETE', 0)} not gold yet, {counts.get('INVALID', 0)} invalid. "
        f"{len(rec['openRequests'])} footage request(s) open, {len(rec['experiments'])} experiment(s) logged.",
    ]
    lines += readme_arena_lines(rec, api)
    lines += [
        "",
        "> This file is a snapshot, rebuilt after every change. For the live answer:",
        f"> `curl -s {api}/record.json` (needs the hub) or `node scripts/eval-footage.mjs --clip-status --study {ref}` in spatial-tracker.",
        "",
        "## What to do next",
        "",
    ]
    for c in rec["clips"]:
        for b in c["status"]["blockers"]:
            lines.append(f"- `{c['id']}`: {b['reason']}. Next: {b['fix']}")
        rc = replay_check(c)
        if rc and rc[0] != "ok":
            lines.append(f"- `{c['id']}`: {rc[1]}")
    rd = rec.get("readiness") or {}
    if rd:
        lines.append(f"- Study: **{rd.get('label')}**. {rd.get('next')}")
    if not rec["clips"]:
        lines.append("- No footage yet. Ask the person for the recordings this study needs (add a footage request, below).")
    elif counts.get("VALID", 0) == 0:
        lines.append("- No gold footage yet, so every result is exploratory. Get at least one clip to VALID before concluding anything.")
    else:
        lines.append("- Score each approach on the gold footage and log it as an experiment, then write an insight once the numbers say something.")
    lines += [
        "",
        "## What counts as a win",
        "",
        f"**{WIN_STATE.get((rec.get('win') or {}).get('status', 'none'), ('', 'Not stated yet'))[1]}.** " + str((rec.get("win") or {}).get("plain") or "Not stated yet."),
        "",
        "Start from the person's words (`feel`: the ideal interaction and their pain points; quote them, never write them).",
        "Turn each pain point into measurements and lock them before any result; the person only pushes back. Experiments",
        "are judged by the locked measurements (fingerprint logged as `winSha`):",
        f"`curl -s -X POST {api}/win -d '{{\"targets\": [{{\"metric\": \"...\", \"pain\": \"p1\"}}], \"guards\": [...], \"why\": \"...\", \"by\": \"agent:<name>\"}}'`, then",
        f"`curl -s -X POST {api}/win/lock -d '{{\"by\": \"agent:<name>\", \"sha\": \"<from GET {api}/win>\"}}'`. Metric meanings: `scripts/lib/scorers/metrics/<scorer>.json`.",
        "",
        "## Rules",
        "",
        "- Gold labels come from the original video (`raw.*`) only: never from `overlay.*`, `live_trace.jsonl` or any score.",
        '  Say where they came from in `events.json` (`"draftedFrom": ["raw.webm"]`).',
        "- While labelling a clip, don't open its overlay, trace, scores or experiment results.",
        "- An agent may draft windows (`confirmed: false`); a person confirms them on the labelling page, or an agent the",
        "  person named for that clip (`confirmedBy: agent:<name>`, `delegatedBy`). Confirming locks the exact labels file;",
        "  editing it afterwards makes the clip INVALID until it is confirmed again.",
        "- Results on a clip that isn't VALID are exploratory. Say so whenever you report them.",
        "- The full checklist is docs/QA_STUDIES.md › Rules that keep results true. In short:",
        "  - Replay = live: each recording's tape is checked when it lands (`tape-replay.mjs check`); never use a DIVERGED one.",
        "  - Write the thesis, the configs, the footage and the gate before any result, and don't change them after.",
        "  - Before naming a cause, measure what the engine did: `node scripts/tape-replay.mjs probe --clip <clip> --from-sec A --to-sec B`.",
        "  - Footage an earlier experiment used suggests but can't prove (BETTER_ON_SEEN_FOOTAGE). Proof is a pre-registered",
        "    experiment on fresh footage (spec `footage`, e.g. the recordings made for a request).",
        "  - A result that turns out wrong gets a `withdrawal` log event (it stays in the log, marked); never edit the log.",
        "- Need different footage? Ask the person and record the ask as a footage request; it shows next to Record in the app.",
        "- Tuning plateaued? Go down the debugging ladder (docs/QA_STUDIES.md §12): benchmark, perception, signal, limit, logic, approach.",
        "  Code changes go on a branch in a worktree with a thesis written first, and run on this same gold footage.",
        "",
        "## Commands (run in spatial-tracker)",
        "",
        "```bash",
        "# what each clip still needs",
        f"node scripts/eval-footage.mjs --clip-status --study {ref}",
        "# give footage without a run a baseline (replay with the project's current defaults; graded once gold locks)",
        f"node scripts/eval-footage.mjs --study {ref} --baseline --goal <app>/qa/<surface>.goal.json",
        "# ask the person for footage (shows up next to Record in the app)",
        f"curl -s -X POST {api}/requests -H 'content-type: application/json' \\",
        "  -d '{\"ask\": \"30 s: ...\", \"why\": \"...\", \"by\": \"<your name>\"}'",
        "# draft a clip's benchmark from its original video (frame sheets, IN/OUT strips); a person approves it on the labelling page",
        "node scripts/draft-gold.mjs brief --clip <clip>    # stops if the goal or the person's notes are missing",
        "node scripts/draft-gold.mjs sheet --clip <clip> --fps 2 --out sheet.jpg",
        "node scripts/draft-gold.mjs save --clip <clip> --windows draft.json --by <your name>",
        "node scripts/draft-gold.mjs strips --clip <clip> --out strips/ && node scripts/draft-gold.mjs check --clip <clip> --window 1 --ok --by <your name>",
        "# score runs against the approved benchmark, or a hypothetical one (draft / your own expectations; never stored)",
        "node scripts/score-clip.mjs --clip <clip> --run as-recorded[,<runId>] [--benchmark gold|draft|expect.json] [--scorer readout] --html out.html",
        "# does a recording's engine tape replay to its live trace byte for byte? what did the engine decide, frame by frame?",
        "node scripts/tape-replay.mjs check --clip <clip> --write",
        "node scripts/tape-replay.mjs probe --clip <clip> --from-sec 80 --to-sec 82 [--changes '[{\"path\":...,\"value\":...}]']",
        "# withdraw a wrong result (stays in the log, marked; promotion refuses it)",
        f"curl -s -X POST {api}/log -H 'content-type: application/json' \\",
        "  -d '{\"event\": \"withdrawal\", \"experimentId\": \"<id>\", \"from\": \"<ISO>\", \"to\": \"<ISO>\", \"reason\": \"...\", \"by\": \"<your name>\"}'",
        "# try configs (models x settings x gesture bindings) on the gold footage; each becomes a graded run",
        f"node scripts/study-experiment.mjs --study {ref} --experiment <experiments/<id>.json> --goal <app>/qa/<surface>.goal.json [--sim-live --top-k 3]",
        "# promote a winning run into the app's defaults (and sync the hub)",
        f"node scripts/study-experiment.mjs --study {ref} --promote-run <runId> --goal <app>/qa/<surface>.goal.json",
        *(
            [
                "# Gym study: the baseline is the scenario's saved defaults on the hub; drive a clip through the Gym as if live;",
                "# promote into the scenario's saved defaults (no --goal needed)",
                "node scripts/gym-sim-live.mjs --clip <clip>",
                f"node scripts/study-experiment.mjs --study {ref} --experiment <spec.json>",
                f"node scripts/study-experiment.mjs --study {ref} --promote-run <runId>",
            ]
            if doc.get("defaultsTarget")
            else []
        ),
        "# or score one candidate recipe / code change against the defaults",
        f"node scripts/eval-footage.mjs --goal <app>/qa/<surface>.goal.json --study {ref} --approach <approach id> --candidate <recipe.json> [--thesis <thesis.json>]",
        "# write down what you learned",
        f"curl -s -X POST {api}/log -H 'content-type: application/json' \\",
        "  -d '{\"event\": \"insight\", \"text\": \"...\", \"by\": \"<your name>\", \"approach\": \"<approach id>\"}'",
        "```",
        "",
        "## Footage requests",
        "",
    ]
    reqs = [
        f"- {r['id']} [{r['state']}] {r['ask']}" + (f" (why: {r['why']})" if r.get("why") else "") + (f" → {', '.join(r['clips'])}" if r.get("clips") else "")
        for r in rec["requests"]
    ]
    lines += reqs or ["- none yet"]
    notes = [e for e in rec.get("log") or [] if e.get("event") == "note"]
    if notes:
        lines += ["", "## Notes", ""] + [f"- {n.get('text')} ({n.get('by') or '?'}, {n.get('at')})" for n in notes]
    lines += ["", "## Insights so far", ""]
    lines += [f"- {i.get('text')} ({i.get('by') or '?'}, {i.get('at')})" for i in rec["insights"]] or ["- none yet"]
    lines += ["", "The whole process: docs/QA_STUDIES.md in spatial-tracker. This study's page: index.html in this folder.", ""]
    return "\n".join(lines)


# ── snapshots on disk ───────────────────────────────────────────────────────────────────────────


def build_clip_page(vault_root: Path, clip_dir: Path, stage: str | None = None) -> str:
    rec = clip_record(clip_dir, stage)
    rec["builtAt"] = utc_now()
    where = study_of_clip(clip_dir, vault_root)
    study_d = clip_dir.parent.parent
    study = load_study(study_d) if where else None
    experiments = [e for e in read_log(study_d / "log.jsonl") if e.get("event") == "experiment"] if where else []
    clips_by_id = {rec["id"]: rec}
    if where:
        for other in sorted((study_d / "footage").glob("*")):
            if other.is_dir() and other.name != clip_dir.name and not other.name.startswith("."):
                o = clip_record(other)
                clips_by_id[o["id"]] = o
    if where:
        from .studies import study_record

        try:
            sr = study_record(study_d)
            rec["studyLoop"] = sr["loop"]
            rec["withdrawnRuns"] = sr.get("withdrawnRuns") or []
        except Exception:
            rec["studyLoop"] = None
    return render_clip_page(rec, study, experiments, clips_by_id)


def refresh_study(vault_root: Path, d: Path) -> None:
    """Rewrite a study's page, brief and clip pages, plus its surface page. Never raises."""
    try:
        rec = study_record(d)
        (d / "index.html").write_text(render_study_page(rec), encoding="utf-8")
        (d / "README.md").write_text(render_study_readme(rec), encoding="utf-8")
        for c in rec["clips"]:
            cd = Path(c["dir"])
            (cd / "clip.html").write_text(build_clip_page(vault_root, cd), encoding="utf-8")
        refresh_surface(vault_root, rec["study"]["projectId"], rec["study"]["surface"])
    except Exception:
        pass


def refresh_surface(vault_root: Path, project: str, surface: str) -> None:
    try:
        studies = [s for s in list_studies(vault_root) if s["projectId"] == project and s["surface"] == surface]
        sd = projects_root(vault_root) / project / surface
        if sd.is_dir():
            (sd / "index.html").write_text(render_surface_page(project, surface, studies), encoding="utf-8")
    except Exception:
        pass


def refresh_for_clip(vault_root: Path, clip_dir: Path, stage: str | None = None) -> None:
    """After any change to a clip: rebuild its page, and its study's pages when it belongs to one."""
    if study_of_clip(clip_dir, vault_root):
        refresh_study(vault_root, clip_dir.parent.parent)
        return
    try:
        (clip_dir / "clip.html").write_text(build_clip_page(vault_root, clip_dir, stage), encoding="utf-8")
    except Exception:
        pass


def refresh_all(vault_root: Path) -> int:
    n = 0
    for sj in sorted(projects_root(vault_root).glob("*/*/*/study.json")):
        refresh_study(vault_root, sj.parent)
        n += 1
    return n
