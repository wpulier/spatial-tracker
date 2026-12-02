"""The human context around a recording, kept explicit so its absence is never mistaken for an answer.

Per recording (`<clip>/context.json`):
    goal        what the person was trying to do in this recording
    feelsWrong  what felt wrong while doing it, in their words ("nothing" is an answer; empty is not)
    expected    what they expected the app to do instead (optional)

Per study (`study.json`): `question` (the goal) and `success` (what good looks like). A study created
by a recording starts with a placeholder question, which counts as missing.

Empty fields stay empty on purpose: pages, briefs and the API list what's missing and what to ask the
person, so no one (agent or human) works from a guessed goal or an imagined complaint.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .clip_status import read_json
from .studies import append_log, utc_now

PLACEHOLDER_PREFIX = "Not written yet"
CLIP_FIELDS = ("goal", "feelsWrong", "expected")
ASK = {
    "goal": "What were you trying to do in this recording?",
    "feelsWrong": "What felt wrong while you did it? (\"nothing\" is a fine answer)",
}


def _clean(v: Any) -> str | None:
    s = str(v or "").strip()
    return s or None


def is_placeholder(text: Any) -> bool:
    s = str(text or "").strip()
    return not s or s.startswith(PLACEHOLDER_PREFIX)


def clip_context(clip_dir: Path) -> dict[str, Any]:
    doc = read_json(clip_dir / "context.json") or {}
    ctx = {k: _clean(doc.get(k)) for k in CLIP_FIELDS}
    missing = [k for k in ("goal", "feelsWrong") if not ctx[k]]
    return {
        **ctx,
        "by": doc.get("by"),
        "updatedAt": doc.get("updatedAt"),
        "missing": missing,
        "ask": [ASK[k] for k in missing],
    }


def save_clip_context(clip_dir: Path, patch: dict[str, Any], *, by: str = "") -> dict[str, Any]:
    """Merge the person's answers into context.json; only the fields given change."""
    doc = read_json(clip_dir / "context.json") or {}
    changed = []
    for k in CLIP_FIELDS:
        if k in patch:
            v = _clean(patch.get(k))
            if v != _clean(doc.get(k)):
                doc[k] = v
                changed.append(k)
    if changed:
        doc["by"] = by or doc.get("by")
        doc["updatedAt"] = utc_now()
        (clip_dir / "context.json").write_text(json.dumps(doc, indent=2), encoding="utf-8")
        append_log(clip_dir, "context_updated", fields=", ".join(changed), by=by or None)
    return clip_context(clip_dir)


def study_context(doc: dict[str, Any]) -> dict[str, Any]:
    missing = []
    if is_placeholder(doc.get("question")):
        missing.append("goal")
    if not _clean(doc.get("success")):
        missing.append("success")
    ask = {
        "goal": "What should this study find out? (one question)",
        "success": "What does good look like here? (what would make you say it's fixed)",
    }
    return {"missing": missing, "ask": [ask[m] for m in missing]}
