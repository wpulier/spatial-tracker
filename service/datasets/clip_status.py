"""Is this recording gold yet? Clip status, worked out from the clip's files on every call.

Mirrors `computeClipStatus` in scripts/lib/vault-resolver.mjs (the scoring tools use that one);
`service/tests/test_studies.py` checks that both give the same answer for the same folder.

  VALID       original video intact, gold labels confirmed by a person and unchanged since,
              mirror recorded, label rubric passed, promoted to verified
  INCOMPLETE  something is still missing; scores on it are exploratory only
  INVALID     trust is broken (video changed, labels changed after confirmation, or labels drafted
              from the system's own output); excluded until redone

Nothing here is stored, so the answer can't go stale. Each blocker also says how to clear it.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path
from typing import Any

RAW_NAMES = ("raw.mov", "raw.mp4", "raw.webm", "raw.mkv")
# Agents confirm as "agent:<name>"; these bare names never count as a person.
AGENT_REVIEWERS = ("agent", "auto", "ai", "claude", "codex", "antigravity", "gemini", "gpt", "chatgpt", "copilot", "cursor")
AGENT_PREFIX = "agent:"
_TAINTED_SOURCE = re.compile(r"trace|overlay|replay|live|eval", re.IGNORECASE)
_hash_memo: dict[tuple[str, int, int, int | None], str] = {}


def file_hash(path: Path, prefix_bytes: int | None = None) -> str:
    """sha256 hex of a file (or of its first `prefix_bytes`, cut to 16 hex like the legacy `rawSha256`).

    Memoized on (path, size, mtime) so listing the vault doesn't re-hash every video on each poll.
    """
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns, prefix_bytes)
    if key in _hash_memo:
        return _hash_memo[key]
    h = hashlib.sha256()
    remaining = prefix_bytes if prefix_bytes is not None else -1
    with path.open("rb") as f:
        while remaining != 0:
            chunk = f.read(1 << 20 if remaining < 0 else min(1 << 20, remaining))
            if not chunk:
                break
            h.update(chunk)
            if remaining > 0:
                remaining -= len(chunk)
    out = h.hexdigest()[:16] if prefix_bytes else h.hexdigest()
    _hash_memo[key] = out
    return out


def read_json(path: Path | None) -> Any:
    if path is None or not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _is_person(name: Any) -> bool:
    rev = str(name or "").strip().lower()
    return bool(rev) and rev not in AGENT_REVIEWERS and not rev.startswith(AGENT_PREFIX)


def confirmer_kind(name: Any, delegated_by: Any = None) -> str | None:
    """Who confirmed: "person"; "agent" for an AI that checked the labels because a named person asked it to
    (recorded as confirmedBy "agent:<name>" with the doc's delegatedBy naming that person); else None."""
    rev = str(name or "").strip()
    if _is_person(rev):
        return "person"
    if rev.lower().startswith(AGENT_PREFIX) and len(rev) > len(AGENT_PREFIX) and _is_person(delegated_by):
        return "agent"
    return None


def events_gold_by(doc: Any) -> str | None:
    """Who confirmed every event window: "person", "agent" (any window an agent checked at a person's
    request), or None when they aren't all confirmed. Gold either way; pages and results say which."""
    if not isinstance(doc, dict):
        return None
    wins = doc.get("windows") if isinstance(doc.get("windows"), list) else []
    doc_rev = doc.get("confirmedBy")
    delegated = doc.get("delegatedBy")
    if not wins:
        # Someone watched the clip and confirmed nothing happens in it (a negative control).
        return confirmer_kind(doc_rev, delegated) if doc.get("confirmedNoEvents") else None
    kinds = set()
    for w in wins:
        if not isinstance(w, dict) or not w.get("confirmed"):
            return None
        k = confirmer_kind(w.get("confirmedBy") or doc_rev, delegated)
        if k is None:
            return None
        kinds.add(k)
    return "agent" if "agent" in kinds else "person"


def labels_of(d: Path) -> tuple[str, Path | None]:
    """(labelMode, labels file). A person-confirmed events.json wins over Forge's model-drafted timeline."""
    if (d / "events.json").is_file():
        return "event_windows", d / "events.json"
    for name in ("timeline.json", "gesture_timeline.json"):
        if (d / name).is_file():
            return "frame_exact", d / name
    return "unlabeled", None


def human_verified(d: Path, label_mode: str, events_doc: Any = None) -> bool:
    """The labels that get scored were checked: a person's passed spot-check, or every window confirmed (by a
    person, or by an agent a named person asked; see events_gold_by)."""
    if label_mode == "frame_exact":
        sc = read_json(d / "audit" / "human_spotcheck.json")
        if not isinstance(sc, dict):
            return False
        try:
            pct = float(sc.get("agreementPct") or 0)
            total = int(sc.get("totalChecked") or 0)
        except (TypeError, ValueError):
            return False
        return bool(sc.get("passed")) and _is_person(sc.get("reviewedBy")) and pct >= 90 and total > 0
    if label_mode == "event_windows":
        doc = events_doc if isinstance(events_doc, dict) else read_json(d / "events.json")
        return events_gold_by(doc) is not None
    return False


def _default_mirror(clip_id: str) -> int:
    return 0 if clip_id == "telescope-hand-gestures-01" else 1


def clip_status(d: Path, stage: str) -> dict[str, Any]:
    """Status, reasons and the next step for each blocker. `reasons` match the JS wording exactly."""
    manifest = read_json(d / "manifest.json") or {}
    clip_id = str(manifest.get("id") or d.name)
    invalid: list[tuple[str, str]] = []
    incomplete: list[tuple[str, str]] = []
    notes: list[str] = []

    raw = next((d / n for n in RAW_NAMES if (d / n).is_file()), None)
    if raw is None:
        incomplete.append(("raw_missing", "no original video (raw.*) in the clip folder"))
    elif manifest.get("rawSha256Full"):
        if file_hash(raw) != manifest["rawSha256Full"]:
            invalid.append(("raw_changed", "the original video changed after it was recorded"))
    elif manifest.get("rawSha256"):
        if file_hash(raw, prefix_bytes=8_000_000) != manifest["rawSha256"]:
            invalid.append(("raw_changed", "the original video changed after it was recorded"))
    else:
        incomplete.append(("raw_unfingerprinted", "the original video has no fingerprint in manifest.json"))

    label_mode, labels_file = labels_of(d)
    events_doc = read_json(d / "events.json") if label_mode == "event_windows" else None
    drafted_raw = (events_doc or {}).get("draftedFrom") if isinstance(events_doc, dict) else None
    drafted = [str(s) for s in (drafted_raw if isinstance(drafted_raw, list) else [drafted_raw] if drafted_raw else [])]
    tainted = [s for s in drafted if _TAINTED_SOURCE.search(s)]
    if tainted:
        invalid.append(
            (
                "labels_tainted",
                f"labels were drafted from the system's own output ({', '.join(tainted)}); gold labels come from the original video only",
            )
        )
    elif label_mode == "event_windows" and not drafted:
        incomplete.append(
            (
                "drafted_from_missing",
                'events.json doesn\'t say what its windows were drafted from (set "draftedFrom", e.g. ["raw.webm", "capture script"])',
            )
        )

    labels_sha = file_hash(labels_file) if labels_file is not None else None
    verified = human_verified(d, label_mode, events_doc)
    gold_by = (events_gold_by(events_doc) if label_mode == "event_windows" else "person") if verified else None
    if gold_by == "agent":
        notes.append(f"gold checked by an AI ({events_doc.get('confirmedBy') or 'agent'}) at {events_doc.get('delegatedBy')}'s request, not by a person")
    locked = False
    if labels_file is None:
        incomplete.append(("no_labels", "no labels yet"))
    elif not verified:
        incomplete.append(
            (
                "not_confirmed",
                "event windows aren't all confirmed by a person yet"
                if label_mode == "event_windows"
                else "labels were drafted by a model and haven't passed a human spot-check yet",
            )
        )
    else:
        lock = read_json(d / "audit" / ("labels_lock.json" if label_mode == "event_windows" else "human_spotcheck.json"))
        locked_sha = lock.get("labelsSha256") if isinstance(lock, dict) else None
        if not locked_sha:
            incomplete.append(
                ("lock_missing", "labels were confirmed before confirmations were locked; confirm them again to lock them")
            )
        elif locked_sha != labels_sha:
            invalid.append(("labels_changed", f"{labels_file.name} changed after a person confirmed it; confirm it again"))
        else:
            locked = True

    ed = manifest.get("evalDefaults") if isinstance(manifest.get("evalDefaults"), dict) else None
    if not ed or ed.get("mirror") is None:
        assumed = "mirrored" if _default_mirror(clip_id) else "unmirrored"
        incomplete.append(("mirror_unknown", f"mirror wasn't recorded (assuming {assumed}); set evalDefaults.mirror"))

    rubric = read_json(d / "audit" / "rubric_report.json")
    rubric_details = ""
    if isinstance(rubric, dict) and rubric.get("passed") is False:
        rubric_details = "; ".join(
            str(c.get("detail") or c.get("name") or c.get("id"))
            for c in rubric.get("checks") or []
            if isinstance(c, dict) and c.get("passed") is False
        )
    if not isinstance(rubric, dict):
        incomplete.append(("rubric_missing", "the label rubric hasn't run on this clip"))
    elif rubric.get("passed") is False:
        failed = [c.get("id") for c in (rubric.get("checks") or []) if isinstance(c, dict) and c.get("passed") is False]
        incomplete.append(("rubric_failed", "label rubric failed" + (f" ({', '.join(str(f) for f in failed)})" if failed else "")))

    if stage != "verified":
        incomplete.append(("not_promoted", f"still in {stage}/ (not promoted to verified)"))

    if not (d / "session_meta.json").is_file():
        notes.append("imported footage: no recording metadata")
    if not (d / "live_trace.jsonl").is_file():
        notes.append("no live trace, so live vs offline can't be compared")

    status = "INVALID" if invalid else "INCOMPLETE" if incomplete else "VALID"
    blockers = [{"code": c, "reason": r, "severity": "invalid"} for c, r in invalid] + [
        {"code": c, "reason": r, "severity": "incomplete"} for c, r in incomplete
    ]
    for b in blockers:
        b["fix"] = fix_for(b["code"], clip_id, label_mode)
        if b["code"] == "rubric_failed" and rubric_details:
            b["fix"] = f"Fix: {rubric_details}. Then promote again (labelling page, or POST .../promote)."
    return {
        "id": clip_id,
        "stage": stage,
        "status": status,
        "reasons": [b["reason"] for b in blockers],
        "blockers": blockers,
        "notes": notes,
        "labelMode": label_mode,
        "labelsFile": labels_file.name if labels_file is not None else None,
        "labelsSha256": labels_sha,
        "labelsLocked": locked,
        "goldBy": gold_by,
    }


def fix_for(code: str, clip_id: str, label_mode: str) -> str:
    """One concrete next step per blocker, phrased for whoever picks the clip up (person or agent)."""
    hub = os.environ.get("SPATIAL_TRACKER_URL", "http://127.0.0.1:8770").rstrip("/")
    api = f"{hub}/api/datasets/{clip_id}"
    return {
        "raw_missing": "Re-record the clip; nothing can be labelled without the original video.",
        "raw_changed": "The original was altered. Re-record (or restore the original file); labels and scores on it no longer count.",
        "raw_unfingerprinted": "Old import. Re-import the original so the vault can fingerprint it.",
        "labels_tainted": "Throw these labels away and mark IN/OUT again from raw.* only (no overlay, no trace).",
        "drafted_from_missing": 'Say where the windows came from: add "draftedFrom": ["raw.webm"] to events.json.',
        "no_labels": f"Mark the IN/OUT windows from the original video: {api}/label",
        "not_confirmed": (
            f"A person checks each window against the original video and confirms it: {api}/label"
            if label_mode == "event_windows"
            else f"A person runs the blind 50-frame spot-check: {api}/spotcheck"
        ),
        "lock_missing": f"Confirm the labels again so the confirmation records their fingerprint: {api}/label",
        "labels_changed": f"The labels were edited after a person confirmed them. A person confirms the new version: {api}/label",
        "mirror_unknown": f'Only if you know how it was filmed: POST {api}/meta {{"evalDefaults": {{"mirror": 0 or 1}}}}',
        "rubric_missing": f"Promote on the labelling page ({api}/label) or POST {api}/promote; it runs the label rubric and lists any problems.",
        "rubric_failed": f"Fix the rubric problems, then promote again: {api}/label",
        "not_promoted": f"Promote once everything above is clear: the Promote button on {api}/label, or POST {api}/promote",
    }.get(code, "")
