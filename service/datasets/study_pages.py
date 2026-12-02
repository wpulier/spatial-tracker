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
from pathlib import Path
from typing import Any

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
STATUS_COLORS = {"VALID": "#1f9d6b", "INCOMPLETE": "#c98a06", "INVALID": "#d64545"}
STATUS_WORDS = {
    "VALID": "Gold: counts for QA",
    "INCOMPLETE": "Not gold yet: results on it are exploratory",
    "INVALID": "Trust broken: excluded until redone",
}
HIDDEN = '<span class="dim">hidden until a person locks this clip\'s labels</span>'
READINESS_COLORS = {"ready": "#1f9d6b", "needs-baseline": "#2b59c3", "needs-gold": "#c98a06", "empty": "#888"}


def readiness_pill(r: dict[str, Any] | None) -> str:
    if not r:
        return ""
    color = READINESS_COLORS.get(r.get("state"), "#888")
    return '<span class="badge" style="color:' + color + '">' + esc(r.get("label")) + "</span>"


def grade_text(g: dict[str, Any] | None) -> str:
    return f"{g['grade']} ({g['mean']})" if g and g.get("grade") else "—"

CSS = """
:root{--bg:#f7f7f5;--panel:#fff;--border:#e3e2de;--text:#1c1c1a;--dim:#6b6a65;--accent:#2b59c3}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--panel:#161a21;--border:#2a2f3a;--text:#e8e9ec;--dim:#9aa0ab;--accent:#7aa2ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 ui-sans-serif,-apple-system,system-ui,sans-serif}
.wrap{max-width:1100px;margin:0 auto;padding:24px 16px 64px;display:grid;gap:16px}
h1{font-size:22px;margin:0}h2{font-size:15px;margin:0 0 10px}a{color:var(--accent)}
.card{background:var(--panel);border:1px solid var(--border);border-radius:12px;padding:16px;overflow-x:auto}
.dim{color:var(--dim)}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
.badge{display:inline-block;border-radius:999px;padding:1px 9px;font-weight:700;font-size:12px;border:1px solid currentColor}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:7px 8px;border-top:1px solid var(--border);vertical-align:top}
th{font-size:12px;color:var(--dim);font-weight:600;border-top:none}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:16px}@media(max-width:760px){.grid2{grid-template-columns:1fr}}
ul{margin:6px 0;padding-left:20px}li{margin:4px 0}.crumbs{font-size:13px}
.note{border:1px dashed var(--border);border-radius:8px;padding:8px 10px;color:var(--dim);font-size:13px}
.small{font-size:12px}
"""


def esc(v: Any) -> str:
    return html.escape("" if v is None else str(v))


def badge(status: str) -> str:
    color = STATUS_COLORS.get(status, "#888")
    return '<span class="badge" style="color:' + color + '">' + esc(status) + "</span>"


def page(title: str, body: str, data: Any) -> str:
    payload = json.dumps(data, default=str).replace("</", "<\\/")
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        "<title>" + esc(title) + "</title><style>" + CSS + "</style></head><body>"
        '<main class="wrap">' + body + "</main>"
        '<script type="application/json" id="record">' + payload + "</script></body></html>"
    )


def link(href: str, text: str) -> str:
    return '<a href="' + esc(href) + '">' + esc(text) + "</a>"


def dim(text: str) -> str:
    return '<span class="dim">' + esc(text) + "</span>"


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
    return "<br>".join('<span class="mono">' + esc(k) + ": " + esc(v) + "</span>" for k, v in items)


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
    out = '<div class="dim small">' + esc(tag) + "</div>" + fmt_metrics(run_clip.get("metrics"))
    base = run_clip.get("baselineMetrics")
    if base:
        out += '<div class="dim small" style="margin-top:4px">baseline</div>' + fmt_metrics(base)
    return out


def run_is_open(ex: dict[str, Any], clips_by_id: dict[str, dict[str, Any]]) -> bool:
    """A run's verdict, summary and thesis result can be read once every clip it scored has locked labels."""
    ids = [c.get("id") for c in ex.get("clips") or []]
    return all(i in clips_by_id and clips_by_id[i]["status"].get("labelsLocked") for i in ids)


HIDDEN_VERDICT = '<span class="dim">verdict hidden until every clip in this run has locked labels</span>'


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
    parts: list[str] = []

    if study:
        parts.append(
            '<div class="crumbs dim">'
            + link("../../../index.html", study["projectId"] + " / " + study["surface"])
            + " · "
            + link("../../index.html", study.get("title") or study["id"])
            + "</div>"
        )

    head = '<div class="card"><h1>' + esc(rec["title"]) + "</h1>"
    head += '<div class="mono dim">' + esc(cid) + " · " + esc(st["stage"]) + " · labels " + esc(st["labelsFile"] or "none")
    head += " " + esc((st["labelsSha256"] or "")[:12]) + "</div>"
    head += '<p style="margin:10px 0 0">' + badge(st["status"]) + " <b>" + esc(STATUS_WORDS[st["status"]]) + "</b></p>"
    if rec.get("request"):
        head += '<p class="dim" style="margin:6px 0 0">Recorded for: ' + esc(rec["request"]) + "</p>"
    parts.append(head + "</div>")

    blockers = "".join(
        "<li><b>" + esc(b["reason"]) + '</b><br><span class="dim">Next: ' + esc(b["fix"]) + "</span></li>" for b in st["blockers"]
    )
    gold = '<div class="card"><h2>Path to gold</h2>'
    gold += "<ul>" + blockers + "</ul>" if blockers else "<p>Nothing missing. This recording is gold and counts for QA.</p>"
    gold += '<p class="dim" style="margin:8px 0 0">Mark and confirm IN/OUT windows from the original video on the '
    gold += link(HUB + "/api/datasets/" + cid + "/label", "labelling page")
    gold += ". Gold labels never come from the overlay, the trace or any score.</p></div>"
    parts.append(gold)

    raw = rec.get("raw")
    raw_html = link(raw["file"], raw["file"]) + " " + dim(fmt_bytes(raw["bytes"])) if raw else dim("missing")
    cap = rec.get("capture") or {}
    app = cap.get("app") or {}
    prov = ["Recorded " + str(rec.get("createdAt") or "?"), "from " + str(cap.get("recordedFrom") or "?")]
    if app:
        prov.append(
            "app " + str(app.get("name") or "?") + " @ " + str(app.get("commit") or "?") + (" (uncommitted changes)" if app.get("dirty") else "")
        )
    hub = cap.get("trackerHub") or {}
    if hub:
        prov.append("hub @ " + str(hub.get("gitCommit") or hub.get("commit") or "?"))
    windows = rec.get("windows")
    if windows:
        kinds_txt = ", ".join(str(k) + " ×" + str(v) for k, v in windows["byKind"].items())
        labels_txt = f"{windows['confirmed']} of {windows['total']} windows confirmed by a person" + (" · " + kinds_txt if kinds_txt else "")
    else:
        labels_txt = st["labelMode"]
    left = '<div class="card"><h2>Original video (gold source)</h2><p>' + raw_html + "</p>"
    left += '<p class="dim">' + esc(" · ".join(prov)) + '</p><p class="dim">Labels: ' + esc(labels_txt) + "</p></div>"

    use_rows = []
    for f in rec["useData"]:
        name = f["file"]
        if locked or name == "session_meta.json":
            item = link(name, name)
        else:
            item = esc(name) + " " + dim("(hidden until labels are locked)")
        use_rows.append("<li>" + item + " " + dim(fmt_bytes(f["bytes"])) + "</li>")
    right = '<div class="card"><h2>What the system did (use data)</h2><ul>'
    right += "".join(use_rows) or '<li class="dim">none recorded</li>'
    right += "</ul>"
    if rec["flags"]:
        right += '<p class="dim">' + str(len(rec["flags"])) + " moment(s) flagged during recording.</p>"
    right += "</div>"
    parts.append('<div class="grid2">' + left + right + "</div>")

    runs = []
    for ex in reversed(experiments):
        mine = next((c for c in ex.get("clips") or [] if c.get("id") == cid), None)
        if not mine:
            continue
        verdict = esc(ex.get("verdict") or "") if run_is_open(ex, clips_by_id or {cid: rec}) else HIDDEN_VERDICT
        runs.append(
            '<tr><td class="mono">' + esc(ex.get("at")) + "</td><td>" + esc(ex.get("approach") or ex.get("change") or "")
            + '<div class="dim">' + esc(_candidate_text(ex)) + "</div></td><td>" + verdict
            + "</td><td>" + result_cell(mine, rec) + "</td></tr>"
        )
    evals = []
    for ev in rec["evals"]:
        if not ev.get("labelsSha256"):
            lab = "labels version unknown"
        elif ev.get("labelsSha256") == st.get("labelsSha256"):
            lab = "current labels"
        else:
            lab = "older labels (superseded)"
        nums = fmt_metrics({"macroF1": ev.get("macroF1"), "frameAccuracy": ev.get("frameAccuracy")}) if locked else HIDDEN
        evals.append(
            '<tr><td class="mono">' + esc(ev.get("createdAt")) + "</td><td>" + esc(ev.get("source")) + "</td><td>"
            + esc(lab) + "</td><td>" + nums + "</td></tr>"
        )
    run_rows = []
    for r in rec.get("runs") or []:
        sc = r.get("score") or {}
        if not locked:
            cell = HIDDEN
        elif not sc:
            cell = dim("not scored yet")
        elif sc.get("superseded"):
            cell = dim("superseded: scored against older labels")
        else:
            cell = "<b>" + esc(sc.get("grade")) + "</b> " + esc(sc.get("composite")) + "<br>" + fmt_metrics(sc.get("metrics"), 6)
        run_rows.append(
            "<tr><td><b>" + esc(r.get("label")) + '</b><div class="mono dim">' + esc(r["id"]) + " · " + esc(r.get("kind")) + "</div></td><td>" + cell + "</td></tr>"
        )
    parts.append(
        '<div class="card"><h2>Runs: what the app did, graded against gold</h2>'
        + ("<table><tr><th>Run</th><th>Against gold</th></tr>" + "".join(run_rows) + "</table>" if run_rows else '<p class="dim">No runs yet. Footage recorded outside the app gets one from a baseline replay.</p>')
        + "</div>"
    )
    qa = '<div class="card"><h2>QA results on this recording</h2>'
    if not runs and not evals:
        qa += '<p class="dim">No experiments have used this recording yet.</p>'
    elif not locked:
        qa += (
            '<div class="note">' + str(len(runs) + len(evals)) + " result(s) recorded. They stay hidden until a person locks this "
            "clip's labels, so the gold pass isn't steered by what the system did.</div>"
        )
    else:
        if runs:
            qa += "<table><tr><th>When</th><th>Approach / candidate</th><th>Verdict</th><th>This clip</th></tr>" + "".join(runs) + "</table>"
        if evals:
            qa += '<h2 style="margin-top:14px">Scored runs</h2><table><tr><th>When</th><th>Source</th><th>Labels</th><th>Numbers</th></tr>'
            qa += "".join(evals) + "</table>"
    parts.append(qa + "</div>")

    gold_rows = "".join(
        '<tr><td class="mono">' + esc(e.get("at")) + "</td><td>" + esc(e.get("event")) + '</td><td class="mono">'
        + esc(_short_fields(e)) + "</td></tr>"
        for e in reversed(rec["goldLog"])
    ) or '<tr><td colspan="3" class="dim">Nothing yet.</td></tr>'
    parts.append('<div class="card"><h2>Gold history</h2><table><tr><th>When</th><th>Event</th><th>Details</th></tr>' + gold_rows + "</table></div>")
    parts.append(
        '<p class="dim small">Built ' + esc(rec.get("builtAt") or "") + " from the clip's files. Live: "
        + esc(HUB + "/api/datasets/" + cid + "/page") + "</p>"
    )
    return page(rec["title"], "".join(parts), {"clip": _redact_clip(rec)})


def _redact_clip(rec: dict[str, Any]) -> dict[str, Any]:
    """The embedded JSON follows the same blind rule as the visible page."""
    if rec["status"].get("labelsLocked"):
        return rec
    out = dict(rec)
    out["evals"] = [{"id": e.get("id"), "source": e.get("source"), "createdAt": e.get("createdAt")} for e in rec.get("evals") or []]
    out["runs"] = [{"id": r.get("id"), "kind": r.get("kind"), "label": r.get("label")} for r in rec.get("runs") or []]
    return out


# ── study page ──────────────────────────────────────────────────────────────────────────────────


def render_study_page(rec: dict[str, Any]) -> str:
    doc = rec["study"]
    clips_by_id = {c["id"]: c for c in rec["clips"]}
    counts = rec["counts"]
    parts: list[str] = []
    parts.append(
        '<div class="crumbs dim">' + link("../index.html", doc["projectId"] + " / " + doc["surface"]) + " · "
        + link("README.md", "brief for the next agent") + "</div>"
    )
    head = '<div class="card"><h1>' + esc(doc["title"]) + '</h1><p style="font-size:16px;margin:8px 0 0">' + esc(doc["question"]) + "</p>"
    if doc.get("success"):
        head += '<p class="dim" style="margin:6px 0 0">Success looks like: ' + esc(doc["success"]) + "</p>"
    rd = rec.get("readiness") or {}
    head += (
        '<p style="margin:10px 0 0">' + readiness_pill(rd) + " " + dim(rd.get("next") or "")
        + '</p><p style="margin:6px 0 0">Best: <b>' + esc(grade_text(rd.get("best")))
        + (" · " + esc((rd.get("best") or {}).get("label") or "") if rd.get("best") else "")
        + "</b> &nbsp; As recorded: <b>" + esc(grade_text(rd.get("asRecorded"))) + "</b></p>"
    )
    head += (
        '<p style="margin:10px 0 0">' + badge("VALID") + f" {counts.get('VALID', 0)} &nbsp; " + badge("INCOMPLETE")
        + f" {counts.get('INCOMPLETE', 0)} &nbsp; " + badge("INVALID") + f" {counts.get('INVALID', 0)} &nbsp;"
        + dim(f"· {len(rec['openRequests'])} footage request(s) open · {len(rec['experiments'])} experiment(s)") + "</p></div>"
    )
    parts.append(head)

    insights = "".join(
        "<li>" + esc(i.get("text")) + " " + dim("· " + str(i.get("by") or "") + " " + str(i.get("at") or "")
        + (" · approach " + str(i.get("approach")) if i.get("approach") else "")) + "</li>"
        for i in reversed(rec["insights"])
    ) or '<li class="dim">None yet. Insights get written once experiments on gold footage say something.</li>'
    notes = "".join(
        "<li>" + esc(n.get("text")) + " " + dim("· " + str(n.get("by") or "") + " " + str(n.get("at") or "")) + "</li>"
        for n in reversed([e for e in rec.get("log") or [] if e.get("event") == "note"])
    )
    insight_card = '<div class="card"><h2>Insights</h2><ul>' + insights + "</ul>"
    if notes:
        insight_card += '<h2 style="margin-top:12px">Notes</h2><ul>' + notes + "</ul>"
    parts.append(insight_card + "</div>")
    board_rows = "".join(
        "<tr><td><b>" + esc(r.get("label") or r["runId"]) + '</b><div class="mono dim">' + esc(r["runId"]) + " · " + esc(r.get("kind")) + "</div></td>"
        + "<td><b>" + esc(r.get("grade")) + "</b></td><td>" + esc(r.get("mean")) + "</td><td>" + esc(r.get("floor")) + "</td><td>" + esc(r.get("clipCount")) + "</td></tr>"
        for r in rec.get("leaderboard") or []
    )
    parts.append(
        '<div class="card"><h2>Leaderboard (gold clips only)</h2>'
        + (
            "<table><tr><th>Run / config</th><th>Grade</th><th>Mean</th><th>Floor</th><th>Clips</th></tr>" + board_rows + "</table>"
            if board_rows
            else '<p class="dim">No scored runs on gold footage yet.</p>'
        )
        + "</div>"
    )

    approaches = "".join(
        "<li><b>" + esc(a["label"]) + "</b>" + (" " + dim("(" + str(a["change"]) + ")") if a.get("change") else "")
        + ("<br>" + dim(a["notes"]) if a.get("notes") else "") + "</li>"
        for a in doc.get("approaches") or []
    ) or '<li class="dim">None written down yet.</li>'
    labels = doc.get("labels") or {}
    kinds = ", ".join(labels.get("kinds") or [])
    how = labels.get("howTo") or "Mark each IN/OUT from the original video only."
    parts.append(
        '<div class="grid2"><div class="card"><h2>Approaches to compare</h2><ul>' + approaches + "</ul></div>"
        + '<div class="card"><h2>Gold labels for this study</h2><p>Windows of: <span class="mono">' + esc(kinds) + "</span></p>"
        + '<p class="dim">' + esc(how) + "</p></div></div>"
    )

    req_rows = "".join(
        '<tr><td class="mono">' + esc(r["id"]) + "</td><td>" + esc(r["ask"]) + ("<br>" + dim(r["why"]) if r.get("why") else "")
        + "</td><td>" + esc(r["state"]) + '</td><td class="mono">' + esc(", ".join(r.get("clips") or [])) + "</td></tr>"
        for r in rec["requests"]
    ) or '<tr><td colspan="4" class="dim">No footage requested yet.</td></tr>'
    parts.append(
        '<div class="card"><h2>Footage requests</h2><table><tr><th>#</th><th>Record this</th><th>State</th><th>Clips</th></tr>'
        + req_rows + "</table></div>"
    )

    clip_rows = []
    for c in rec["clips"]:
        reasons = c["status"]["reasons"]
        missing = esc(reasons[0]) if reasons else "nothing: gold"
        if len(reasons) > 1:
            missing += '<div class="dim">+' + str(len(reasons) - 1) + " more</div>"
        clip_rows.append(
            "<tr><td>" + link("footage/" + c["id"] + "/clip.html", c["title"]) + '<div class="mono dim">' + esc(c["id"]) + "</div></td>"
            + "<td>" + badge(c["status"]["status"]) + "</td><td>" + missing + "</td></tr>"
        )
    parts.append(
        '<div class="card"><h2>Footage</h2><table><tr><th>Recording</th><th>Status</th><th>What\'s missing</th></tr>'
        + ("".join(clip_rows) or '<tr><td colspan="3" class="dim">No footage yet. Record into this study from the app, or answer a request above.</td></tr>')
        + "</table></div>"
    )

    exp_rows = []
    for ex in reversed(rec["experiments"]):
        cells = "".join(
            '<div style="margin-bottom:6px"><span class="mono">' + esc(c.get("id")) + "</span><br>"
            + result_cell(c, clips_by_id.get(c.get("id"))) + "</div>"
            for c in ex.get("clips") or []
        )
        exploratory = any(c.get("status") != "VALID" for c in ex.get("clips") or [])
        is_open = run_is_open(ex, clips_by_id)
        what = "<b>" + esc(ex.get("approach") or ex.get("change") or "") + "</b>" + '<div class="dim">' + esc(_candidate_text(ex)) + "</div>"
        if ex.get("thesis"):
            what += '<div class="dim">thesis: ' + (esc(_thesis_text(ex)) if is_open else esc(_thesis_id(ex)) + " → hidden") + "</div>"
        verdict = (esc(ex.get("verdict") or "") if is_open else HIDDEN_VERDICT) + ('<div class="dim">exploratory</div>' if exploratory else "")
        if ex.get("summary") and is_open:
            verdict += "<div>" + esc(ex["summary"]) + "</div>"
        exp_rows.append('<tr><td class="mono">' + esc(ex.get("at")) + "</td><td>" + what + "</td><td>" + verdict + "</td><td>" + cells + "</td></tr>")
    parts.append(
        '<div class="card"><h2>Experiments</h2>'
        + (
            "<table><tr><th>When</th><th>Approach / candidate</th><th>Verdict</th><th>Per clip</th></tr>" + "".join(exp_rows) + "</table>"
            if exp_rows
            else '<p class="dim">None yet.</p>'
        )
        + "</div>"
    )
    live = HUB + "/api/studies/" + doc["projectId"] + "/" + doc["surface"] + "/" + doc["id"] + "/index.html"
    parts.append('<p class="dim small">Built ' + esc(rec["generatedAt"]) + " from the study's files. Live: " + esc(live) + "</p>")
    return page(doc.get("title") or doc["id"], "".join(parts), _redact_study(rec))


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
    rows = []
    for s in studies:
        c = s["counts"]
        rows.append(
            "<tr><td>" + '<a href="' + esc(s["id"]) + '/index.html"><b>' + esc(s["title"]) + "</b></a><div>" + esc(s["question"]) + "</div></td>"
            + "<td>" + badge("VALID") + f" {c.get('VALID', 0)}<br>" + badge("INCOMPLETE") + f" {c.get('INCOMPLETE', 0)}<br>"
            + badge("INVALID") + f" {c.get('INVALID', 0)}</td>"
            + f"<td>{len(s['openRequests'])} open<br>" + dim(f"{s['experimentCount']} experiment(s)") + "</td>"
            + "<td>" + esc(s.get("latestInsight") or "") + "</td></tr>"
        )
    body = (
        '<div class="card"><h1>' + esc(project) + " / " + esc(surface) + ": QA studies</h1>"
        + '<p class="dim" style="margin:6px 0 0">Each study is one question answered with real footage. '
        + "A recording only counts once its labels are gold.</p></div>"
        + '<div class="card"><table><tr><th>Study</th><th>Footage</th><th>Requests</th><th>Latest insight</th></tr>'
        + ("".join(rows) or '<tr><td colspan="4" class="dim">No studies yet.</td></tr>')
        + "</table></div>"
    )
    return page(project + " / " + surface + " studies", body, {"projectId": project, "surface": surface, "studies": studies})


# ── README brief for the next agent ─────────────────────────────────────────────────────────────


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
        "## Rules",
        "",
        "- Gold labels come from the original video (`raw.*`) only: never from `overlay.*`, `live_trace.jsonl` or any score.",
        '  Say where they came from in `events.json` (`"draftedFrom": ["raw.webm"]`).',
        "- While labelling a clip, don't open its overlay, trace, scores or experiment results.",
        "- An agent may draft windows (`confirmed: false`); only a person confirms them, on the labelling page.",
        "  Confirming locks the exact labels file; editing it afterwards makes the clip INVALID until a person confirms again.",
        "- Results on a clip that isn't VALID are exploratory. Say so whenever you report them.",
        "- Need different footage? Ask the person and record the ask as a footage request; it shows next to Record in the app.",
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
        "# draft a clip's windows from its original video (a person then confirms them on the labelling page)",
        f"curl -s -X POST {HUB}/api/datasets/<clip>/events -H 'content-type: application/json' -d @events.json",
        "# score a candidate on this study's footage; the result is logged here as an experiment",
        f"node scripts/eval-footage.mjs --study {ref} --approach <approach id> --candidate <recipe.json> [--thesis <thesis.json>]",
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
