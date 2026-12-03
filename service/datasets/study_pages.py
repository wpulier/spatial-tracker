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
STATUS_COLORS = {"VALID": "#1f9d6b", "INCOMPLETE": "#c98a06", "INVALID": "#d64545"}
STATUS_WORDS = {
    "VALID": "Gold: counts for QA",
    "INCOMPLETE": "Not gold yet: results on it are exploratory",
    "INVALID": "Trust broken: excluded until redone",
}
HIDDEN = '<span class="dim">hidden until a person locks this clip\'s labels</span>'
READINESS_COLORS = {"ready": "#1f9d6b", "needs-baseline": "#2b59c3", "needs-gold": "#c98a06", "empty": "#888", "needs-context": "#c0392b"}
CONTEXT_WORDS = {"goal": "What they were trying to do", "feelsWrong": "What felt wrong", "expected": "What they expected instead"}


def readiness_pill(r: dict[str, Any] | None) -> str:
    if not r:
        return ""
    color = READINESS_COLORS.get(r.get("state"), "#888")
    return '<span class="badge" style="color:' + color + '">' + esc(r.get("label")) + "</span>"


def context_card(ctx: dict[str, Any] | None, cid: str) -> str:
    """The person's own words about a recording. Missing answers say so and give the question to ask."""
    ctx = ctx or {}
    rows = []
    for k, label in CONTEXT_WORDS.items():
        v = ctx.get(k)
        if v:
            rows.append("<tr><th>" + esc(label) + "</th><td>" + esc(v) + "</td></tr>")
        elif k in (ctx.get("missing") or []):
            rows.append('<tr><th>' + esc(label) + '</th><td><span class="badge" style="color:#c0392b">not given</span> '
                        + dim("Ask the person, don't guess.") + "</td></tr>")
    out = '<div class="card"><h2>In the person\'s words</h2><table>' + "".join(rows) + "</table>"
    if ctx.get("missing"):
        out += ('<p class="dim" style="margin:8px 0 0">Fill in with <span class="mono">POST ' + esc(HUB) + "/api/datasets/" + esc(cid)
                + '/context {"goal": "...", "feelsWrong": "..."}</span>.</p>')
    elif ctx.get("by") or ctx.get("updatedAt"):
        out += '<p class="dim" style="margin:8px 0 0">' + esc(str(ctx.get("by") or "") + " " + str(ctx.get("updatedAt") or "")) + "</p>"
    return out + "</div>"


def arena_card(items: list[dict[str, Any]] | None) -> str:
    """Is this a good arena for QA? Required items gate experiments; recommended ones make results trustworthy."""
    if not items:
        return ""
    rows = []
    for i in items:
        mark = '<b style="color:#1f9d6b">✓</b>' if i["ok"] else ('<b style="color:#c0392b">✗</b>' if i["required"] else '<b style="color:#c98a06">!</b>')
        rows.append(
            "<tr><td>" + mark + "</td><td>" + esc(i["label"]) + (" " + dim("(required)") if i["required"] else "")
            + ("<br>" + dim("Next: " + str(i["next"])) if not i["ok"] and i.get("next") else "") + "</td></tr>"
        )
    ready = all(i["ok"] for i in items if i["required"])
    head = "Ready to experiment on." if ready else "Not ready to experiment on yet: results here would be guesses."
    return '<div class="card"><h2>Is this a good arena for QA?</h2><p>' + esc(head) + "</p><table>" + "".join(rows) + "</table></div>"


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


def label_url(study: dict[str, Any], cid: str) -> str:
    """A recording's labelling page. The hub serves it beside clip.html, in the study's footage/<clip>/ folder."""
    ref = "/".join(urllib.parse.quote(str(study[k])) for k in ("projectId", "surface", "id"))
    return HUB + "/api/studies/" + ref + "/footage/" + urllib.parse.quote(cid) + "/label.html"


def clip_nav(study: dict[str, Any], cid: str, current: str, label_href: str) -> str:
    """The link bar shared by a recording's page and its labelling page (both live in <study>/footage/<clip>/)."""

    def item(key: str, href: str, text: str) -> str:
        return "<b>" + esc(text) + "</b>" if key == current else link(href, text)

    return (
        '<div class="crumbs dim">'
        + link("../../../index.html", study["projectId"] + " / " + study["surface"]) + " › "
        + link("../../index.html", study.get("title") or study["id"]) + " › "
        + '<span class="mono">' + esc(cid) + "</span>: "
        + item("clip", "clip.html", "Recording page") + " · " + item("label", label_href, "Labelling page")
        + "</div>"
    )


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


# ── review workstation (shared with consumer QA runners: scripts/lib/review-workstation.html) ─────


def render_workstation(data: dict[str, Any], header_html: str) -> str:
    template = WORKSTATION_TEMPLATE.read_text(encoding="utf-8")
    payload = json.dumps(data, default=str).replace("<", "\\u003c")
    return template.replace("/*__WORKSTATION_DATA__*/null", payload, 1).replace("<!--__WORKSTATION_HEADER__-->", header_html, 1)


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
        "leaderboardNote": f"{len(board)} run config(s) across gold clips · mean and worst-case floor",
        "emptyLeaderboardNote": "No scored runs on gold footage yet.",
        "leaderboard": [
            {"rank": i + 1, "modelId": r.get("label") or r["runId"], "recipeSummary": f"{r.get('kind')} · {r['runId']} · {r['clipCount']} clip(s)",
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
    parts: list[str] = []

    if study:
        parts.append(clip_nav(study, cid, "clip", label_url(study, cid)))

    head = '<div class="card"><h1>' + esc(rec["title"]) + "</h1>"
    head += '<div class="mono dim">' + esc(cid) + " · " + esc(st["stage"]) + " · labels " + esc(st["labelsFile"] or "none")
    head += " " + esc((st["labelsSha256"] or "")[:12]) + "</div>"
    head += '<p style="margin:10px 0 0">' + badge(st["status"]) + " <b>" + esc(STATUS_WORDS[st["status"]]) + "</b></p>"
    if rec.get("request"):
        head += '<p class="dim" style="margin:6px 0 0">Recorded for: ' + esc(rec["request"]) + "</p>"
    parts.append(head + "</div>")
    parts.append(context_card(rec.get("context"), cid))

    blockers = "".join(
        "<li><b>" + esc(b["reason"]) + '</b><br><span class="dim">Next: ' + esc(b["fix"]) + "</span></li>" for b in st["blockers"]
    )
    gold = '<div class="card"><h2>Path to gold</h2>'
    gold += "<ul>" + blockers + "</ul>" if blockers else "<p>Nothing missing. This recording is gold and counts for QA.</p>"
    gold += '<p class="dim" style="margin:8px 0 0">Mark and confirm IN/OUT windows from the original video on the '
    gold += link(label_url(study, cid) if study else HUB + "/api/datasets/" + cid + "/label", "labelling page")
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
    parts.append(_record_script({"clip": _redact_clip(rec)}))
    data = workstation_data(
        rec["title"],
        f"{cid} · {st['status']} · the original video beside each run, graded against gold",
        [rec],
        lambda c: "",
        _clip_board(rec),
    )
    return render_workstation(data, "".join(parts))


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
    parts.append(arena_card(rec.get("arena")))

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
        cm = (c.get("context") or {}).get("missing") or []
        if cm:
            missing += '<div style="color:#c0392b">Not said: ' + esc(" / ".join(CONTEXT_WORDS[k].lower() for k in cm)) + "</div>"
        clip_rows.append(
            "<tr><td>" + link("footage/" + c["id"] + "/clip.html", c["title"]) + '<div class="mono dim">' + esc(c["id"]) + "</div>"
            + '<div class="dim">' + link("footage/" + c["id"] + "/clip.html", "Recording page") + " · " + link(label_url(doc, c["id"]), "Labelling page") + "</div></td>"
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
    parts.append(_record_script(_redact_study(rec)))
    data = workstation_data(
        doc.get("title") or doc["id"],
        doc["question"],
        rec["clips"],
        lambda c: "footage/" + c["id"] + "/",
        rec.get("leaderboard") or [],
    )
    return render_workstation(data, "".join(parts))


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
