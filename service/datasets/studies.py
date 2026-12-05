"""QA studies: one folder per question an app wants answered with real footage.

    <vault>/projects/<projectId>/<surface>/<study>/
        study.json          the question, what success looks like, approaches to compare, label kinds,
                            footage requests (what the study still needs someone to record)
        log.jsonl           append-only: footage added, requests, experiments, verdicts, insights
        index.html          the study page (regenerated on every change; the hub serves it fresh)
        README.md           brief for whoever works the study next (person or agent)
        footage/<clip>/     one recording each: raw.* (gold source) kept apart from overlay/trace/meta
                            (use data), labels, audit/ (gold history), clip.html

A recording joins a study when it is recorded into it (the recorder sends projectId + surface + study)
or adopted later. Each clip's gold status is derived from its files (clip_status.py), never stored.
See docs/QA_STUDIES.md.
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .clip_status import clip_status, labels_of, read_json

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
_log_lock = threading.Lock()


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def slug(raw: Any, what: str) -> str:
    s = str(raw or "").strip().lower()
    if not SLUG_RE.match(s):
        raise ValueError(f"{what} must be lowercase letters, digits and dashes (got {raw!r})")
    return s


def projects_root(vault_root: Path) -> Path:
    return vault_root / "projects"


def study_dir(vault_root: Path, project: str, surface: str, study: str) -> Path:
    return projects_root(vault_root) / slug(project, "projectId") / slug(surface, "surface") / slug(study, "study")


def study_of_clip(clip_dir: Path, vault_root: Path) -> tuple[str, str, str] | None:
    """(project, surface, study) when the clip lives in a study's footage/ folder."""
    try:
        rel = clip_dir.resolve().relative_to(projects_root(vault_root).resolve())
    except ValueError:
        return None
    parts = rel.parts
    if len(parts) == 5 and parts[3] == "footage":
        return parts[0], parts[1], parts[2]
    return None


def iter_study_clip_dirs(vault_root: Path) -> list[Path]:
    root = projects_root(vault_root)
    if not root.is_dir():
        return []
    return sorted(p for p in root.glob("*/*/*/footage/*") if p.is_dir() and not p.name.startswith("."))


def find_study_clip(vault_root: Path, clip_id: str) -> Path | None:
    root = projects_root(vault_root)
    if not root.is_dir():
        return None
    for p in root.glob(f"*/*/*/footage/{clip_id}"):
        if p.is_dir():
            return p
    return None


def clip_stage(clip_dir: Path) -> str:
    st = str((read_json(clip_dir / "manifest.json") or {}).get("stage") or "untagged")
    return st if st in ("untagged", "staging", "verified") else "untagged"


# ── study.json + log.jsonl ──────────────────────────────────────────────────────────────────────


def append_log(d: Path, event: str, **fields: Any) -> dict[str, Any]:
    """Append one event to a study's log.jsonl or a clip's audit/changelog.jsonl (never rewritten)."""
    entry = {"at": utc_now(), "event": event, **{k: v for k, v in fields.items() if v is not None}}
    target = d / "log.jsonl" if (d / "study.json").is_file() else d / "audit" / "changelog.jsonl"
    target.parent.mkdir(parents=True, exist_ok=True)
    with _log_lock, target.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\n")
    return entry


def read_log(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            out.append(row)
    return out


def _write_study_doc(d: Path, doc: dict[str, Any]) -> None:
    tmp = d / "study.json.tmp"
    tmp.write_text(json.dumps(doc, indent=2), encoding="utf-8")
    tmp.replace(d / "study.json")


def load_study(d: Path) -> dict[str, Any] | None:
    doc = read_json(d / "study.json")
    return doc if isinstance(doc, dict) else None


def _normalize_definition(spec: dict[str, Any]) -> dict[str, Any]:
    """The definition fields of a study spec, validated (shared by create and update)."""
    sid = slug(spec.get("id"), "study id")
    question = str(spec.get("question") or "").strip()
    if not question:
        raise ValueError("A study needs a question (what are we trying to find out?)")
    approaches = []
    for i, a in enumerate(spec.get("approaches") or []):
        if isinstance(a, str):
            a = {"label": a}
        if not isinstance(a, dict) or not str(a.get("label") or "").strip():
            continue
        approaches.append(
            {
                "id": slug(a.get("id") or re.sub(r"[^a-z0-9]+", "-", str(a["label"]).lower()).strip("-")[:48] or f"a{i + 1}", "approach id"),
                "label": str(a["label"]).strip(),
                "change": str(a.get("change") or "").strip() or None,
                "notes": str(a.get("notes") or "").strip() or None,
            }
        )
    labels = spec.get("labels") if isinstance(spec.get("labels"), dict) else {}
    label_mode = str(labels.get("mode") or "event_windows")
    if label_mode not in ("event_windows", "frame_exact"):
        raise ValueError("labels.mode must be 'event_windows' or 'frame_exact'")
    scorer = str(spec.get("scorer") or "gesture-events")
    if not SLUG_RE.match(scorer):
        raise ValueError(f"scorer must be a scorer id like 'gesture-events' (got {scorer!r})")
    return {
        "title": str(spec.get("title") or sid.replace("-", " ").capitalize()).strip(),
        "question": question,
        "success": str(spec.get("success") or "").strip() or None,
        "approaches": approaches,
        "scorer": scorer,
        "replay": spec.get("replay") if isinstance(spec.get("replay"), dict) else None,
        # e.g. the readout scorer's {"readoutId": "guided", "expect": {"turned": {"reason": "turned"}}}
        "scorerOptions": spec.get("scorerOptions") if isinstance(spec.get("scorerOptions"), dict) else None,
        "labels": {
            "mode": label_mode,
            "kinds": [str(k).strip().lower() for k in (labels.get("kinds") or ["select", "dismiss"]) if str(k).strip()],
            "howTo": str(labels.get("howTo") or "").strip() or None,
            # Per-window attributes the labelling page lets a person set, e.g. {"hand": ["left", "right"], "nearFace": "boolean"}.
            "attributes": _label_attributes(labels.get("attributes")),
            # Every second gets exactly one label, each OUT the next IN (the labelling page enforces it).
            "contiguous": bool(labels.get("contiguous")),
        },
    }


def _label_attributes(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}
    for name, spec in raw.items():
        key = str(name).strip()
        if not re.match(r"^[A-Za-z][A-Za-z0-9_]{0,31}$", key):
            raise ValueError(f"labels.attributes: bad attribute name {name!r}")
        if spec == "boolean":
            out[key] = "boolean"
        elif isinstance(spec, list) and spec and all(isinstance(v, str) and v.strip() for v in spec):
            out[key] = [v.strip() for v in spec][:12]
        else:
            raise ValueError(f'labels.attributes.{key} must be "boolean" or a list of options')
    return out or None


def create_study(vault_root: Path, spec: dict[str, Any], *, by: str = "") -> dict[str, Any]:
    """Create a study folder. Refuses to overwrite one that exists."""
    project = slug(spec.get("projectId"), "projectId")
    surface = slug(spec.get("surface"), "surface")
    sid = slug(spec.get("id"), "study id")
    d = study_dir(vault_root, project, surface, sid)
    if (d / "study.json").is_file():
        raise FileExistsError(f"Study {project}/{surface}/{sid} already exists")
    doc = {**_normalize_definition(spec), "projectId": project, "surface": surface, "id": sid}
    doc = {
        "schemaVersion": 1,
        "projectId": project,
        "surface": surface,
        "id": sid,
        **{k: doc[k] for k in DEFINITION_FIELDS},
        "requests": [],
        "createdAt": utc_now(),
        "createdBy": by or None,
    }
    from .scenario_defaults import valid_target

    target = valid_target(spec.get("defaultsTarget"))
    if target:
        doc["defaultsTarget"] = target  # where promotions go (Gym studies); set once, at creation
    question = doc["question"]
    d.mkdir(parents=True, exist_ok=True)
    (d / "footage").mkdir(exist_ok=True)
    _write_study_doc(d, doc)
    append_log(d, "study_created", by=by or None, question=question)
    for r in spec.get("requests") or []:
        add_request(d, r if isinstance(r, dict) else {"ask": r}, by=by)
    return load_study(d) or doc


DEFINITION_FIELDS = ("title", "question", "success", "scorer", "scorerOptions", "replay", "labels", "approaches")


def update_study_definition(d: Path, spec: dict[str, Any], *, by: str = "") -> dict[str, Any]:
    """Bring an existing study's definition in line with the app's studies file.

    Updates only what the study *is* (title, question, success, scorer, replay, labels, approaches).
    Its footage, requests, log and creation stay as they are. Notes not already in the log are
    appended once. A scorer change leaves old scores in place; they read as superseded until rescored.
    """
    doc = load_study(d)
    if doc is None:
        raise FileNotFoundError(f"No study at {d}")
    # A partial update ({"question", "success"} from a person answering) changes only what it names:
    # everything else is carried over from the study as it stands, then normalized like create_study.
    current = {k: doc.get(k) for k in DEFINITION_FIELDS if doc.get(k) is not None}
    probe = {**current, **{k: v for k, v in spec.items() if k in DEFINITION_FIELDS}}
    if isinstance(spec.get("labels"), dict) and isinstance(doc.get("labels"), dict):
        probe["labels"] = {**doc["labels"], **spec["labels"]}
    probe.update({"projectId": doc["projectId"], "surface": doc["surface"], "id": doc["id"], "question": spec.get("question") or doc["question"]})
    normalized = _normalize_definition(probe)
    changed = [k for k in DEFINITION_FIELDS if k in normalized and normalized[k] != doc.get(k)]
    for k in changed:
        doc[k] = normalized[k]
    if changed:
        _write_study_doc(d, doc)
        append_log(d, "definition_updated", fields=", ".join(changed), by=by or None)
    existing_notes = {e.get("text") for e in read_log(d / "log.jsonl") if e.get("event") == "note"}
    added = []
    for text in spec.get("notes") or []:
        text = str(text).strip()
        if text and text not in existing_notes:
            append_log(d, "note", text=text, by=by or None)
            added.append(text)
    return {"changed": changed, "notesAdded": len(added)}


def exclude_from_request(d: Path, request_id: str, clip_id: str, *, reason: str, by: str = "") -> dict[str, Any]:
    """Leave a take out of a request (a false start, a take that didn't replay exactly): it stays in the study,
    marked, and no longer counts toward the request or a pre-registered experiment that names it. Logged."""
    reason = str(reason or "").strip()
    if not reason:
        raise ValueError("Say why the take is left out")
    doc = load_study(d)
    if doc is None:
        raise KeyError("No such study")
    for r in doc.get("requests") or []:
        if r.get("id") == request_id:
            if clip_id not in (r.get("clips") or []):
                raise KeyError(f"{clip_id} isn't a take for {request_id}")
            r["clips"] = [c for c in r["clips"] if c != clip_id]
            r.setdefault("excluded", []).append({"clip": clip_id, "reason": reason, "by": by or None, "at": utc_now()})
            _write_study_doc(d, doc)
            append_log(d, "footage_excluded", request=request_id, clip=clip_id, reason=reason, by=by or None)
            return r
    raise KeyError(f"No request {request_id}")


def edit_request(d: Path, request_id: str, body: dict[str, Any], *, by: str = "") -> dict[str, Any]:
    """Tighten an open request's wording (`ask`, `why`), say how many takes it wants (`takes`), or clear/update
    `expectedCounts`. What it asks for shouldn't change; the log keeps both."""
    doc = load_study(d)
    if doc is None:
        raise KeyError("No such study")
    for r in doc.get("requests") or []:
        if r.get("id") == request_id:
            if r.get("closed"):
                raise ValueError(f"Request {request_id} is closed")
            keys = ["ask", "why", "takes"] + (["expectedCounts"] if "expectedCounts" in body else [])
            before = {k: r.get(k) for k in keys}
            for k in ("ask", "why"):
                if k in body and str(body.get(k) or "").strip():
                    r[k] = str(body[k]).strip()
            if "takes" in body:
                n = int(body["takes"])
                if n < 1 or n > 20:
                    raise ValueError("takes must be 1 to 20")
                r["takes"] = n
            if "expectedCounts" in body:
                ec = body["expectedCounts"]
                if ec is None:
                    r["expectedCounts"] = None
                elif isinstance(ec, dict):
                    r["expectedCounts"] = {str(k): int(v) for k, v in ec.items() if isinstance(v, (int, float))} or None
                else:
                    raise ValueError("expectedCounts must be a dict or null")
            _write_study_doc(d, doc)
            append_log(d, "request_edited", request=request_id, before=before, after={k: r.get(k) for k in keys}, by=by or None)
            return r
    raise KeyError(f"No request {request_id}")


def add_request(d: Path, req: dict[str, Any], *, by: str = "") -> dict[str, Any]:
    """Ask for footage: what to record, why, and roughly how long. Shown next to Record in the app."""
    doc = load_study(d)
    if doc is None:
        raise FileNotFoundError(f"No study at {d}")
    ask = str(req.get("ask") or "").strip()
    if not ask:
        raise ValueError("A footage request needs 'ask' (what to record)")
    existing = {r.get("id") for r in doc.get("requests") or []}
    n = len(existing) + 1
    while f"r{n}" in existing:
        n += 1
    entry = {
        "id": f"r{n}",
        "ask": ask,
        "why": str(req.get("why") or "").strip() or None,
        "approach": str(req.get("approach") or "").strip() or None,
        "durationSec": req.get("durationSec") if isinstance(req.get("durationSec"), (int, float)) else None,
        # How many of each window kind the person is asked to perform; becomes the clip's scriptedCounts.
        "expectedCounts": {str(k): int(v) for k, v in req["expectedCounts"].items() if isinstance(v, (int, float))}
        if isinstance(req.get("expectedCounts"), dict)
        else None,
        "createdAt": utc_now(),
        "by": by or None,
        "clips": [],
        "closed": False,
    }
    doc.setdefault("requests", []).append(entry)
    _write_study_doc(d, doc)
    append_log(d, "footage_requested", request=entry["id"], ask=ask, why=entry["why"], by=by or None)
    return entry


def close_request(d: Path, request_id: str, *, by: str = "", reason: str = "") -> dict[str, Any]:
    doc = load_study(d)
    if doc is None:
        raise FileNotFoundError(f"No study at {d}")
    for r in doc.get("requests") or []:
        if r.get("id") == request_id:
            r["closed"] = True
            _write_study_doc(d, doc)
            append_log(d, "request_closed", request=request_id, by=by or None, reason=reason or None)
            return r
    raise KeyError(f"No request {request_id}")


def attach_to_request(d: Path, request_id: str, clip_id: str, *, by: str = "") -> dict[str, Any]:
    """Link a recording already in this study to the footage request it answers (e.g. a take recorded
    without picking the request). The clip's manifest gets the request too, as if it had been picked."""
    doc = load_study(d)
    if doc is None:
        raise KeyError("No such study")
    req = next((r for r in doc.get("requests") or [] if r.get("id") == request_id), None)
    if req is None:
        raise KeyError(f"No request {request_id}")
    if req.get("closed"):
        raise ValueError(f"Request {request_id} is closed")
    clip_d = d / "footage" / clip_id
    if not clip_d.is_dir() or clip_d.is_symlink():
        raise KeyError(f"No recording {clip_id} in this study")
    manifest_f = clip_d / "manifest.json"
    manifest = read_json(manifest_f) or {}
    current = str(manifest.get("studyRequest") or "").split(":", 1)[0].strip()
    if current and current != request_id:
        raise ValueError(f"{clip_id} already answers request {current}")
    if clip_id not in req.setdefault("clips", []):
        req["clips"].append(clip_id)
        _write_study_doc(d, doc)
    manifest["studyRequest"] = f"{request_id}: {req.get('ask')}"
    if req.get("expectedCounts"):
        manifest["studyRequestCounts"] = req["expectedCounts"]
    manifest_f.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    append_log(d, "footage_added", clip=clip_id, request=request_id, by=by or None, attached=True)
    return req


# Where the study started and where it is now (docs/QA_STUDIES.md › Where we started, where we ended up).
START_KEYS = ("actionBindings", "calibrationOverrides", "interactionConfig", "actionShapers", "modelOverrides", "modelParamOverrides")


def _recipe_core(recipe: dict[str, Any] | None) -> dict[str, Any]:
    return {k: (recipe or {}).get(k) for k in START_KEYS if (recipe or {}).get(k) not in (None, {}, [])}


def _flat(obj: Any, prefix: str = "") -> dict[str, Any]:
    out: dict[str, Any] = {}
    if isinstance(obj, dict):
        for k, v in obj.items():
            out.update(_flat(v, f"{prefix}.{k}" if prefix else str(k)))
    else:
        out[prefix] = obj
    return out


def ensure_start(d: Path) -> dict[str, Any] | None:
    """The settings the study started from: what its first recording ran with (the saved defaults it was
    recorded on, else its live settings). Written once, kept for good; promotions are logged against it."""
    doc = load_study(d)
    if doc is None:
        return None
    if isinstance(doc.get("start"), dict):
        return doc["start"]
    first = None
    for c in sorted((d / "footage").glob("*/session_meta.json")):
        meta = read_json(c) or {}
        recipe = meta.get("savedRecipe") if isinstance(meta.get("savedRecipe"), dict) else meta.get("recipe")
        if isinstance(recipe, dict) and recipe:
            at = str(meta.get("createdAt") or "")
            if first is None or at < first[0]:
                first = (at, c.parent.name, recipe, "savedRecipe" if isinstance(meta.get("savedRecipe"), dict) else "recipe")
    if first is None:
        return None
    core = _recipe_core(first[2])
    doc["start"] = {
        "at": first[0] or utc_now(),
        "fromRecording": first[1],
        "source": first[3],
        "recipe": core,
        "sha": hashlib.sha256(json.dumps(core, sort_keys=True).encode()).hexdigest()[:16],
    }
    _write_study_doc(d, doc)
    append_log(d, "study_started", fromRecording=first[1], sha=doc["start"]["sha"], by="hub")
    return doc["start"]


def journey(doc: dict[str, Any], log: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Where the study started, every promoted change since (with its old and new value), and where it is now."""
    start = doc.get("start") if isinstance(doc.get("start"), dict) else None
    if not start:
        return None
    now = dict(_flat(start.get("recipe") or {}))
    changes = []
    for e in log:
        if e.get("event") != "promoted":
            continue
        for c in e.get("changes") or []:
            changes.append({"at": e.get("at"), "runId": e.get("runId"), "by": e.get("by"), "path": c.get("path"), "from": c.get("from"), "to": c.get("to")})
            now[str(c.get("path"))] = c.get("to")
    start_flat = _flat(start.get("recipe") or {})
    diff = [{"path": k, "start": start_flat.get(k), "now": now.get(k)} for k in sorted(set(start_flat) | set(now)) if start_flat.get(k) != now.get(k)]
    gestures = {
        k: (v or {}).get("primitiveId")
        for k, v in ((start.get("recipe") or {}).get("actionBindings") or {}).items()
        if isinstance(v, dict) and v.get("enabled")
    }
    return {"start": start, "startGestures": gestures, "changes": changes, "diff": diff, "same": not diff}


def attach_clip(d: Path, clip_id: str, *, request_id: str | None = None, by: str = "") -> None:
    """Record that a clip joined the study (and which footage request it answers, if any)."""
    doc = load_study(d)
    if doc is None:
        return
    if request_id:
        for r in doc.get("requests") or []:
            if r.get("id") == request_id and clip_id not in r.setdefault("clips", []):
                r["clips"].append(clip_id)
                _write_study_doc(d, doc)
                break
        else:
            request_id = None
    append_log(d, "footage_added", clip=clip_id, request=request_id, by=by or None)
    ensure_start(d)


EXPERIMENT_FIELDS = (
    "experimentId",
    "promotable",
    "approach",
    "change",
    "candidate",
    "thesis",
    "verdict",
    "summary",
    "hypothesis",
    "goal",
    "reproducibility",
    "scorerVersion",
    "tool",
    "commits",
    "reportPath",
    "by",
    # Fingerprint of the defaults the experiment compared against (Gym studies): promotion checks it.
    "baselineSha",
    # How close to live the runs were (exact | as-if-live | approximate; docs/REPLAY_FIDELITY.md).
    "fidelity",
    # Who checked the gold it was judged on: "person", or "agent" (an AI, at a named person's request).
    "goldBy",
    # Exact experiments: picked on the first half of the gold, confirmed on the second (verdict per half).
    "halves",
    # Fingerprint of the spec it ran (a re-run of the same frozen spec doesn't make its own footage "seen").
    "specSha",
    # Per clip: fresh (no earlier experiment used it) or seen (development footage, can't prove).
    "footage",
    # What counts as a win when it ran: the study's win fingerprint, and whether a person had confirmed it.
    "winSha",
    "winConfirmed",
    "winPlain",
)


BOTHERS = ("a lot", "some", "a little")


def save_feel(d: Path, body: dict[str, Any], *, by: str = "") -> dict[str, Any]:
    """The person's own words (docs/QA_STUDIES.md › What counts as a win): what the ideal interaction feels like,
    and what's wrong with it now (pain points, with how much each bothers them). The person types them on the
    study page, or an agent quotes them verbatim from something the person said (a recording's "what felt wrong",
    the chat) with `saidBy` and a `source` for each. Nobody writes them for the person. Keys left out keep their
    current value; pain points keep their ids, so measurements that cite them stay linked."""
    from .clip_status import _is_person

    doc = load_study(d)
    if doc is None:
        raise KeyError("No such study")
    person = _is_person(by)
    said_by = str(body.get("saidBy") or "").strip()
    if not person and not (str(by).startswith("agent:") and _is_person(said_by)):
        raise ValueError("The person writes these, or an agent quotes them word for word with saidBy (the person) and a source")
    prev = doc.get("feel") if isinstance(doc.get("feel"), dict) else {}
    feel = dict(prev)
    if "ideal" in body:
        ideal = str(body.get("ideal") or "").strip()
        if ideal and not person and not str(body.get("idealSource") or "").strip():
            raise ValueError("Quoting the person's ideal needs idealSource (where they said it)")
        feel["ideal"] = ideal or None
        feel["idealSource"] = None if person else (str(body.get("idealSource") or "").strip() or None)
    if "pains" in body:
        old_ids = {str(p.get("id")) for p in prev.get("pains") or [] if isinstance(p, dict)}
        used: set[str] = set()
        pains = []
        for raw in body.get("pains") or []:
            item = {"text": raw} if isinstance(raw, str) else dict(raw or {})
            text = str(item.get("text") or "").strip()
            if not text:
                continue
            source = str(item.get("source") or "").strip() or None
            if not person and not source:
                raise ValueError("Quoting the person's pain point needs a source (where they said it)")
            pid = str(item.get("id") or "").strip()
            if not pid or pid in used:
                n = 1
                while f"p{n}" in used or f"p{n}" in old_ids:
                    n += 1
                pid = f"p{n}"
            used.add(pid)
            pains.append({"id": pid, "text": text, "bothers": item.get("bothers") if item.get("bothers") in BOTHERS else None, "source": source})
        feel["pains"] = pains
    feel["by"] = said_by if not person else str(by).strip()
    feel["via"] = None if person else by
    feel["at"] = utc_now()
    doc["feel"] = feel
    _write_study_doc(d, doc)
    append_log(d, "feel_saved", ideal=feel.get("ideal"), pains=[p["text"] for p in feel.get("pains") or []], by=by or None, saidBy=said_by or None)
    return feel


def win_feedback(d: Path, *, text: str, by: str) -> dict[str, Any]:
    """The person says the measurements aren't what they meant. The agent's turn: redraft, then lock again."""
    doc = load_study(d)
    if doc is None:
        raise KeyError("No such study")
    text = str(text or "").strip()
    if not text:
        raise ValueError("Say what isn't right")
    win = doc.get("win")
    if not isinstance(win, dict) or not win.get("targets"):
        raise ValueError("There are no measurements yet: change what you wrote above instead")
    entry = {"text": text, "by": str(by or "").strip() or None, "at": utc_now()}
    win.setdefault("feedback", []).append(entry)
    _write_study_doc(d, doc)
    append_log(d, "win_feedback", text=text, by=entry["by"])
    return entry


def open_win_feedback(win: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Feedback no redraft has answered yet (each redraft answers everything said before it)."""
    if not isinstance(win, dict):
        return []
    return [f for f in win.get("feedback") or [] if not f.get("answeredBy")]


def save_win(d: Path, body: dict[str, Any], *, by: str = "") -> dict[str, Any]:
    """Draft (or redraft) what counts as a win (service/datasets/win.py). Any change needs a person's
    confirmation again; the old and new sentences are both logged."""
    from . import win as W

    doc = load_study(d)
    if doc is None:
        raise KeyError("No such study")
    cat = W.catalog(doc.get("scorer"))
    content = W.normalize(body, cat)
    before = doc.get("win") if isinstance(doc.get("win"), dict) else None
    pains = {str(p.get("id")) for p in (doc.get("feel") or {}).get("pains") or [] if isinstance(p, dict)}
    for item in content["targets"] + content["guards"]:
        cited = list(item.get("pains") or []) + ([item["pain"]] if item.get("pain") else [])
        for pid in cited:
            if pid not in pains:
                raise ValueError(f"'{item['metric']}' cites pain point {pid}, which the person hasn't given")
        if item.get("from") == "ideal" and not str((doc.get("feel") or {}).get("ideal") or "").strip():
            raise ValueError(f"'{item['metric']}' cites the person's ideal, which hasn't been given yet")
    new = {
        **content,
        # A redraft answers everything the person said before it.
        "feedback": [{**f, "answeredBy": f.get("answeredBy") or W.win_sha(content)} for f in (before or {}).get("feedback") or []],
        "why": str(body.get("why") or "").strip() or None,
        "draftedBy": by or None,
        "draftedAt": utc_now(),
        "sha": W.win_sha(content),
        "confirmed": None,
    }
    # Same targets and guards, already confirmed: keep the confirmation (only the wording changed).
    if before and W.status(before) == "confirmed" and W.win_sha(before) == new["sha"]:
        new["confirmed"] = before.get("confirmed")
    doc["win"] = new
    _write_study_doc(d, doc)
    append_log(d, "win_drafted", sha=new["sha"], plain=W.plain(new, cat), previousSha=W.win_sha(before) if before and before.get("targets") else None, by=by or None)
    return new


def confirm_win(d: Path, *, by: str, sha: str) -> dict[str, Any]:
    """Lock the measurements before any result, so they can't be moved after seeing one. The agent locks them
    once they come from the person's own words (every target cites one of their pain points, or the study's
    question) and the person has no open "that's not what I meant"; a person may lock them too."""
    from . import win as W
    from .clip_status import _is_person

    doc = load_study(d)
    if doc is None:
        raise KeyError("No such study")
    cur = doc.get("win")
    if W.status(cur) == "none":
        raise ValueError("There are no measurements to lock yet: draft them first")
    who = str(by or "").strip()
    if not _is_person(who):
        if not who.startswith("agent:") or len(who) <= len("agent:"):
            raise ValueError("Lock as a person's name or as agent:<name>")
        feel = doc.get("feel") or {}
        if not feel.get("pains"):
            raise ValueError("The person hasn't said what's wrong now: ask them before locking the measurements")
        unlinked = [
            t["metric"]
            for t in cur["targets"]
            if not t.get("pain") and not t.get("pains") and t.get("from") not in ("question", "success", "ideal")
        ]
        if unlinked:
            raise ValueError(f"Every target must come from the person's words: cite a pain point (pain) or the question (from) for {', '.join(unlinked)}")
    if open_win_feedback(cur):
        raise ValueError("The person said the measurements aren't what they meant: redraft them first")
    if str(sha or "") != W.win_sha(cur):
        raise ValueError("The measurements changed since this was read: read them again before locking")
    cur["confirmed"] = {"by": who, "at": utc_now(), "sha": W.win_sha(cur)}
    _write_study_doc(d, doc)
    append_log(d, "win_confirmed", sha=cur["confirmed"]["sha"], plain=W.plain(cur, W.catalog(doc.get("scorer"))), by=who)
    return cur


def log_withdrawal(d: Path, body: dict[str, Any]) -> dict[str, Any]:
    """Withdraw an experiment's logged results (they stay in the log, marked): e.g. its reference turned out not
    to be like live. Covers that experiment's entries logged between `from` and `to` (ISO UTC, inclusive), or
    all of its entries before now. The study page shows them withdrawn and promotion refuses them."""
    exp_id = str(body.get("experimentId") or "").strip()
    reason = str(body.get("reason") or "").strip()
    if not exp_id or not reason:
        raise ValueError("A withdrawal needs experimentId and reason")
    log = read_log(d / "log.jsonl")
    lo = str(body.get("from") or "")
    hi = str(body.get("to") or "")
    covered = [e for e in log if e.get("event") == "experiment" and e.get("experimentId") == exp_id and (not lo or str(e.get("at")) >= lo) and (not hi or str(e.get("at")) <= hi)]
    if not covered:
        raise ValueError(f"No logged results of experiment {exp_id} in that time range")
    return append_log(d, "withdrawal", experimentId=exp_id, **{"from": lo or None, "to": hi or None}, reason=reason, entries=len(covered), by=str(body.get("by") or "") or None)


def withdrawal_of(entry: dict[str, Any], log: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The withdrawal that covers this experiment entry, if any (only withdrawals logged after it count)."""
    if entry.get("event") != "experiment":
        return None
    at = str(entry.get("at") or "")
    for w in log:
        if w.get("event") != "withdrawal" or w.get("experimentId") != entry.get("experimentId"):
            continue
        if str(w.get("at") or "") < at:
            continue
        if (w.get("from") and at < str(w["from"])) or (w.get("to") and at > str(w["to"])):
            continue
        return w
    return None


def log_experiment(d: Path, run: dict[str, Any]) -> dict[str, Any]:
    """An experiment = one candidate (tune / swap / stack / gesture change) scored on the study's footage.

    Each clip entry carries the clip's status and labels fingerprint *at run time*, so the page can tell
    official results (VALID) from exploratory ones and spot results scored against labels that changed since.
    """
    clips = []
    for c in run.get("clips") or []:
        if not isinstance(c, dict) or not c.get("id"):
            continue
        clips.append(
            {
                "id": str(c["id"]),
                "runId": str(c["runId"]) if c.get("runId") else None,
                "status": str(c.get("status") or "UNKNOWN"),
                "labelsSha256": c.get("labelsSha256"),
                "metrics": c.get("metrics") if isinstance(c.get("metrics"), dict) else {},
                "baselineMetrics": c.get("baselineMetrics") if isinstance(c.get("baselineMetrics"), dict) else None,
                "goldBy": c.get("goldBy") if c.get("goldBy") in ("person", "agent") else None,
            }
        )
    fields = {k: run.get(k) for k in EXPERIMENT_FIELDS if k != "clips"}
    return append_log(d, "experiment", **fields, clips=clips)


def log_insight(d: Path, text: str, *, by: str = "", evidence: list[str] | None = None, approach: str | None = None) -> dict[str, Any]:
    text = str(text or "").strip()
    if not text:
        raise ValueError("An insight needs text")
    return append_log(d, "insight", text=text, by=by or None, evidence=evidence or None, approach=approach)


# ── computed records (what the pages and the API show) ──────────────────────────────────────────


def _label_kinds(clip_dir: Path, mode: str, windows: list | None) -> list[str]:
    """The label kinds a clip's gold contains (event window kinds, or frame-exact segment states)."""
    if mode == "event_windows":
        return sorted({str(w.get("kind")) for w in windows or [] if isinstance(w, dict) and w.get("kind")})
    if mode == "frame_exact":
        _, f = labels_of(clip_dir)
        doc = read_json(f) if f else None
        segs = doc.get("segments") if isinstance(doc, dict) else None
        return sorted({str(s.get("state") or s.get("kind")) for s in segs or [] if isinstance(s, dict) and (s.get("state") or s.get("kind"))})
    return []


def clip_record(clip_dir: Path, stage: str | None = None) -> dict[str, Any]:
    from .context import clip_context
    from .runs import list_runs

    stage = stage or clip_stage(clip_dir)
    status = clip_status(clip_dir, stage)
    manifest = read_json(clip_dir / "manifest.json") or {}
    meta = read_json(clip_dir / "session_meta.json") or {}

    def finfo(name: str) -> dict[str, Any] | None:
        p = clip_dir / name
        return {"file": name, "bytes": p.stat().st_size} if p.is_file() else None

    raw = next((finfo(n) for n in ("raw.webm", "raw.mp4", "raw.mov", "raw.mkv") if (clip_dir / n).is_file()), None)
    use_data = [
        x
        for x in (
            finfo(n)
            for n in ("overlay.webm", "overlay.mp4", "overlay_playback.mp4", "screen.webm", "screen.mp4", "screen_playback.mp4", "live_trace.jsonl", "session_meta.json")
        )
        if x
    ]
    gold_log = read_log(clip_dir / "audit" / "changelog.jsonl")
    evals = []
    evals_dir = clip_dir / "evals"
    if evals_dir.is_dir():
        for ef in sorted(evals_dir.glob("*.json")):
            ev = read_json(ef) or {}
            m = ev.get("metrics") or {}
            evals.append(
                {
                    "id": ev.get("id") or ef.stem,
                    "source": ev.get("source"),
                    "createdAt": ev.get("createdAt"),
                    "scorerVersion": ev.get("scorerVersion"),
                    "labelsSha256": ev.get("labelsSha256"),
                    "macroF1": m.get("macroF1"),
                    "frameAccuracy": m.get("frameAccuracy"),
                }
            )
    events_doc = read_json(clip_dir / "events.json") if status["labelMode"] == "event_windows" else None
    windows = (events_doc or {}).get("windows") if isinstance(events_doc, dict) else None
    return {
        "id": status["id"],
        "dir": str(clip_dir),
        "title": manifest.get("title") or meta.get("title") or status["id"],
        "createdAt": manifest.get("createdAt") or meta.get("createdAt"),
        "durationSec": manifest.get("durationSec"),
        "status": status,
        "raw": raw,
        "useData": use_data,
        "study": manifest.get("study") or None,
        "capture": manifest.get("capture") or {},
        "request": manifest.get("studyRequest"),
        "flags": meta.get("userFlags") or [],
        "windows": {
            "total": len(windows or []),
            "confirmed": sum(1 for w in windows or [] if isinstance(w, dict) and w.get("confirmed")),
            "byKind": _count_kinds(windows or []),
        }
        if status["labelMode"] == "event_windows"
        else None,
        "goldLog": gold_log,
        "evals": evals,
        "runs": list_runs(clip_dir, stage),
        "context": clip_context(clip_dir),
        "windowKinds": _label_kinds(clip_dir, status["labelMode"], windows),
        "confirmedNoEvents": bool((events_doc or {}).get("confirmedNoEvents")) if isinstance(events_doc, dict) else False,
    }


def leaderboard(clips: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Each run id (a config) across the study's gold clips: mean and floor composite, grade.

    Only scores against the clip's current, locked labels count; superseded or unscored runs don't.
    """
    by_run: dict[str, dict[str, Any]] = {}
    for c in clips:
        if c["status"]["status"] != "VALID":
            continue
        for r in c.get("runs") or []:
            sc = r.get("score")
            if not sc or sc.get("superseded") or sc.get("composite") is None:
                continue
            row = by_run.setdefault(r["id"], {"runId": r["id"], "label": r.get("label"), "kind": r.get("kind"), "clips": []})
            row["clips"].append({"id": c["id"], "composite": sc["composite"], "grade": sc.get("grade")})
    out = []
    for row in by_run.values():
        vals = [float(x["composite"]) for x in row["clips"]]
        mean = round(sum(vals) / len(vals), 2)
        row.update({"mean": mean, "floor": round(min(vals), 2), "grade": _grade(mean), "clipCount": len(vals)})
        out.append(row)
    out.sort(key=lambda r: (-r["mean"], -r["floor"]))
    return out


def _grade(composite: float | None) -> str | None:
    """Same bands as gradeOf in scripts/lib/in-out-matcher.mjs (display only)."""
    if composite is None:
        return None
    return "A" if composite >= 90 else "B" if composite >= 80 else "C" if composite >= 70 else "D" if composite >= 60 else "F"


def arena(doc: dict[str, Any], clips: list[dict[str, Any]], board: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Is this a good arena for QA? Each item: ok, required or recommended, and the next step.

    A study is only worth experimenting on when its goal is known, its footage is gold, the gold
    covers what the goal needs, and something has been graded against it. Missing human context
    (goal, what felt wrong) is listed with the question to ask, never guessed.
    """
    from .context import study_context

    from .win import status as win_status

    sc = study_context(doc)
    win_state = win_status(doc.get("win"))
    feel = doc.get("feel") if isinstance(doc.get("feel"), dict) else {}
    feel_ok = bool(feel.get("pains")) or any((c.get("context") or {}).get("feelsWrong") for c in clips)
    valid = [c for c in clips if c["status"]["status"] == "VALID"]
    drafts = [c for c in clips if c["status"]["status"] != "VALID" and c["status"]["labelMode"] != "unlabeled"]
    unlabeled = [c for c in clips if c["status"]["labelMode"] == "unlabeled"]
    no_context = [c for c in clips if (c.get("context") or {}).get("missing")]
    kinds = [k for k in (doc.get("labels") or {}).get("kinds") or [] if k]
    seen = {k for c in valid for k in c.get("windowKinds") or []}
    positives = [k for k in kinds if not k.startswith("negative_") and not k.startswith("no_") and k not in ("rest", "aim_none")]
    uncovered = [k for k in positives if k not in seen]
    wants_negatives = any(k.startswith("negative_") or k in ("no_hand", "aim_none", "rest") for k in kinds)
    has_negative = any(c.get("confirmedNoEvents") for c in valid) or any(
        k.startswith("negative_") or k in ("no_hand", "aim_none", "rest") for k in seen
    )
    items = [
        {
            "id": "goal",
            "required": True,
            "ok": "goal" not in sc["missing"],
            "label": "The goal is stated",
            "next": None if "goal" not in sc["missing"] else f"Ask the person: {sc['ask'][0]}",
        },
        {
            "id": "success",
            "required": False,
            "ok": "success" not in sc["missing"],
            "label": "What good looks like is stated",
            "next": None if "success" not in sc["missing"] else "Ask the person: What does good look like here?",
        },
        {
            "id": "footage",
            "required": True,
            "ok": bool(clips),
            "label": "There is footage",
            "next": None if clips else "Record into the study, or add footage recorded outside the app.",
        },
        {
            "id": "subjective",
            "required": False,
            "ok": bool(clips) and not no_context,
            "label": "Each recording says what was tried and what felt wrong",
            "next": None
            if clips and not no_context
            else f"Ask the person about {', '.join(c['id'] for c in no_context[:4])}: "
            + " / ".join((no_context[0].get("context") or {}).get("ask") or [])
            if no_context
            else None,
        },
        {
            "id": "gold",
            "required": True,
            "ok": bool(valid),
            "label": "At least one recording has approved gold labels",
            "next": None
            if valid
            else (
                f"A person approves the drafted labels on {', '.join(c['id'] for c in drafts[:4])} (labelling page)."
                if drafts
                else f"Draft IN/OUT windows from the original video for {', '.join(c['id'] for c in unlabeled[:4])} (agent: frame sheets), then a person approves them."
                if unlabeled
                else None
            ),
        },
        {
            "id": "coverage",
            "required": False,
            "ok": bool(valid) and not uncovered and (has_negative or not wants_negatives),
            "label": "The gold footage covers what the goal needs (each kind, and negatives)",
            "next": None
            if valid and not uncovered and (has_negative or not wants_negatives)
            else "Request footage with "
            + ", ".join(uncovered + ([] if has_negative or not wants_negatives else ["a stretch where nothing should happen"]))
            if valid
            else None,
        },
        {
            "id": "feel",
            "required": True,
            "ok": feel_ok,
            "label": "The person said what's wrong now (their note after recording counts)",
            "next": None if feel_ok else "It's asked after each recording (what felt wrong). Quote it into the study's pain points (POST .../feel) when it comes.",
        },
        {
            "id": "win",
            "required": True,
            "ok": win_state == "confirmed",
            "label": "Their words are turned into measurements, locked before any result",
            "next": None
            if win_state == "confirmed"
            else "Draft the measurements from the person's pain points (POST .../win, each target citing one), then lock them (POST .../win/confirm as agent:<name>)."
            if win_state == "none"
            else "Lock the measurements before any result (POST .../win/confirm as agent:<name>)."
            if win_state == "draft"
            else "They changed since they were locked: lock them again before any result.",
        },
        {
            "id": "baseline",
            "required": True,
            "ok": bool(board),
            "label": "Something has been graded against the gold",
            "next": None if board else "Run a baseline (eval-footage --study <ref> --baseline) or a sim-live run.",
        },
    ]
    return items


def readiness(
    clips: list[dict[str, Any]],
    board: list[dict[str, Any]],
    doc: dict[str, Any] | None = None,
    arena_items: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Is the study ready for QA, or still just raw footage? Plus the headline grades."""
    from .context import study_context

    valid = [c for c in clips if c["status"]["status"] == "VALID"]
    goal_missing = doc is not None and "goal" in study_context(doc)["missing"]
    if goal_missing:
        state, label, nxt = "needs-context", "Needs a goal", "Ask the person what this study should find out (and what good looks like)."
    elif not clips:
        state, label, nxt = "empty", "Empty", "Record footage into it, or add footage recorded outside the app."
    elif not valid:
        state, label, nxt = "needs-gold", "Needs gold", "Mark and confirm IN/OUT on each recording's labelling page."
    elif not board:
        state, label, nxt = "needs-baseline", "Needs a baseline", "Run a baseline: eval-footage --study <ref> --baseline (or a sim-live run)."
    else:
        state, label, nxt = "ready", "Ready for QA", "Run experiments against the gold footage."
    as_rec = next((r for r in board if r["runId"] == "as-recorded"), None)
    best = next((r for r in board if r["runId"] != "as-recorded"), None)
    items = arena_items or []
    return {
        "state": state,
        "label": label,
        "next": nxt,
        "arenaReady": bool(items) and all(i["ok"] for i in items if i["required"]),
        "missing": [i["label"] for i in items if not i["ok"]],
        "goldClips": len(valid),
        "best": {"runId": best["runId"], "label": best["label"], "mean": best["mean"], "grade": best["grade"]} if best else None,
        "asRecorded": {"mean": as_rec["mean"], "grade": as_rec["grade"]} if as_rec else None,
    }


def _count_kinds(windows: list[Any]) -> dict[str, int]:
    out: dict[str, int] = {}
    for w in windows:
        if isinstance(w, dict):
            k = str(w.get("kind") or "?")
            out[k] = out.get(k, 0) + 1
    return out


# The QA loop a person walks through (docs/QA_STUDIES.md › The whole loop), as the pages show it.
LOOP = [
    ("goal", "Goal"),
    ("win", "Win"),
    ("footage", "Footage"),
    ("labels", "Labels"),
    ("results", "Results"),
    ("ship", "Ship"),
]

VERDICT_WORDS = {
    "PROVEN_BETTER": "Better, proven on fresh footage",
    "BETTER_ON_SEEN_FOOTAGE": "Better, but only on footage already used",
    "BETTER_FIRST_HALF_ONLY": "Better on one half only",
    "NOT_BETTER": "Not better",
    "WORSE": "Worse",
    "NO_EFFECT": "No effect on this footage",
    "NEEDS_SIM_LIVE": "Needs a live run to judge",
    "BASELINE": "Current defaults",
}


def plain_change(text: Any) -> str:
    """A config's settings without the recipe section prefixes (calibrationOverrides.pinchThreshold → pinchThreshold)."""
    out = str(text or "")
    for prefix in ("calibrationOverrides.", "interactionConfig.", "actionShapers.", "modelOverrides.", "actionBindings."):
        out = out.replace(prefix, "")
    return out


def latest_result(rec: dict[str, Any]) -> dict[str, Any] | None:
    """The most recent experiment run that still stands (not withdrawn): its configs, verdicts, and how it was judged."""
    exps = [e for e in rec.get("experiments") or [] if not e.get("withdrawn")]
    if not exps:
        return None
    last = exps[-1]
    group = [e for e in exps if e.get("experimentId") == last.get("experimentId") and str(e.get("at") or "") >= _minus_seconds(str(last.get("at") or ""), 300)]
    win = rec.get("win") or {}
    configs = [
        {
            "label": plain_change(e.get("approach") or e.get("change")),
            "verdict": e.get("verdict"),
            "words": VERDICT_WORDS.get(str(e.get("verdict")), str(e.get("verdict") or "")),
            "promotable": bool(e.get("promotable")),
            "runId": (e.get("candidate") or {}).get("runId"),
            "metrics": next((c.get("metrics") for c in e.get("clips") or [] if c.get("metrics")), None),
        }
        for e in group
    ]
    fresh = all((f or {}).get("fresh") for f in last.get("footage") or [{}]) if last.get("footage") else None
    judged_by_win = bool(last.get("winConfirmed")) and win.get("status") == "confirmed" and last.get("winSha") == win.get("sha")
    return {
        "experimentId": last.get("experimentId"),
        "at": last.get("at"),
        "configs": configs,
        "fresh": fresh,
        "judgedByWin": judged_by_win,
        "clips": [c.get("id") for c in last.get("clips") or []],
    }


def _minus_seconds(iso: str, sec: int) -> str:
    try:
        t = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return ""
    from datetime import timedelta

    return (t - timedelta(seconds=sec)).astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def pain_notes(rec: dict[str, Any]) -> list[str]:
    """What the person said is wrong: the study's pain points, else their notes after recording ("what felt wrong")."""
    pains = [str(p.get("text")) for p in (rec.get("feel") or {}).get("pains") or [] if p.get("text")]
    if pains:
        return pains
    return [str((c.get("context") or {}).get("feelsWrong")) for c in rec.get("clips") or [] if (c.get("context") or {}).get("feelsWrong")]


def loop_steps(rec: dict[str, Any]) -> list[dict[str, Any]]:
    """Where the study stands in the QA loop, step by step: done, the person's turn ("you"), an agent's turn
    ("agent"), or waiting on an earlier step. Each open step says the one thing to do next, in plain words."""
    from .context import study_context

    doc = rec["study"]
    clips = rec.get("clips") or []
    sc = study_context(doc)
    st: dict[str, dict[str, Any]] = {}

    def put(key: str, state: str, todo: str | None = None, href: str | None = None, detail: str | None = None, short: str | None = None) -> None:
        st[key] = {"state": state, "todo": todo, "href": href or f"#{key}", "detail": detail, "short": short}

    # 1. Goal: the question, and what's wrong now in the person's words. Nothing is asked up front: what felt
    # wrong is asked after each recording (and an agent may quote it into the study's pain points).
    if "goal" in sc["missing"]:
        put("goal", "you", "Say what this study should find out", short="Write the goal")
    elif not pain_notes(rec):
        put("goal", "waiting", detail="Asked after you record: what felt wrong")
    else:
        put("goal", "done", detail=doc.get("question"))
    # 2. Win: the agent turns those words into measurements and locks them before any result.
    w = rec.get("win") or {}
    ws = w.get("status", "none")
    if ws == "confirmed" and not w.get("openFeedback"):
        put("win", "done", detail=w.get("plain"))
    elif st["goal"]["state"] != "done" and ws != "confirmed":
        put("win", "waiting", detail="After you describe it")
    elif w.get("openFeedback"):
        put("win", "agent", "Redraft the measurements: you said they aren't what you meant")
    elif ws == "none":
        put("win", "agent", "Turn your words into measurements")
    else:
        put("win", "agent", "Lock the measurements before any result")
    # 3. Footage
    # A request stays the person's turn until it has the takes it asks for (`takes`, default 1).
    open_reqs = [r for r in rec.get("activeRequests") or [] if len(r.get("clips") or []) < int(r.get("takes") or 1)]
    bad_replay = [
        c for c in clips
        for r in c.get("runs") or []
        if r.get("kind") == "as-recorded" and r.get("tape") and (r.get("parity") or {}).get("status") not in (None, "exact")
    ]
    if open_reqs:
        r = open_reqs[0]
        gym = bool(doc.get("defaultsTarget"))
        link = f"/studio/?tab=gym&study={doc['projectId']}/{doc['surface']}/{doc['id']}&request={r['id']}"
        done_n, want_n = len(r.get("clips") or []), int(r.get("takes") or 1)
        what = f"Record {r['id']}" + (f": take {done_n + 1} of {want_n}" if want_n > 1 else "")
        put("footage", "you", what, link if gym else "#footage", detail=r.get("ask"), short="Open Studio" if gym else "What to record")
    elif not clips:
        put("footage", "you", "Record into this study", short="Record")
    elif bad_replay:
        put("footage", "agent", f"Find out why {bad_replay[0]['title']} doesn't replay exactly")
    else:
        put("footage", "done", detail=f"{len(clips)} recording{'s' if len(clips) != 1 else ''}")
    # 4. Labels
    left_out = {x.get("clip") for r in rec.get("requests") or [] for x in r.get("excluded") or []}
    pending = [c for c in clips if c["status"]["status"] != "VALID" and c["id"] not in left_out]
    if pending:
        c = pending[0]
        w = c.get("windows") or {}
        lab = "footage/" + c["id"] + "/label.html"
        if c["status"]["status"] == "INVALID":
            put("labels", "you", f"Re-confirm the labels for {c['title']}", lab, short="Re-confirm labels")
        elif c["status"]["labelMode"] == "unlabeled" or not w.get("total"):
            put("labels", "agent", f"Draft and check the labels for {c['title']}")
        elif w.get("confirmed", 0) < w.get("total", 0):
            put("labels", "you", f"Review and confirm the labels for {c['title']}", lab, short="Confirm labels")
        else:
            put("labels", "you", f"Promote {c['title']} to gold", lab, detail="; ".join(c["status"]["reasons"][:2]), short="Promote to gold")
    elif st["footage"]["state"] != "done":
        put("labels", "waiting", detail="After the new recordings")
    else:
        put("labels", "done")
    # 5. Results
    res = latest_result(rec)
    ready = all(st[k]["state"] == "done" for k in ("win", "footage", "labels"))
    if not ready:
        put("results", "waiting", detail="Once the win is confirmed and the footage is gold")
    elif res and res["judgedByWin"] and all(cid in {c["id"] for c in clips if c["status"]["status"] == "VALID"} for cid in res["clips"]):
        put("results", "done", detail=", ".join(f"{c['label']}: {c['words']}" for c in res["configs"] if c["verdict"] != "BASELINE"))
    else:
        put("results", "agent", "Run the experiment on the gold footage")
    # 6. Ship
    promoted = [e for e in rec.get("log") or [] if e.get("event") == "note" and str(e.get("text") or "").startswith("Promoted run ")]
    winner = next((c for c in (res or {}).get("configs") or [] if c["promotable"]), None) if st["results"]["state"] == "done" else None
    if winner and not any(f"Promoted run {winner['runId']} " in str(e.get("text")) for e in promoted):
        put("ship", "you", f"Decide whether to promote: {winner['label']}", detail=winner["words"], short="Decide on promoting")
    elif winner:
        put("ship", "done", detail=f"Promoted {winner['label']}")
    elif st["results"]["state"] == "done":
        put("ship", "waiting", detail="Nothing proven better yet, so nothing to promote")
    else:
        put("ship", "waiting")
    out = []
    current_found = False
    for i, (key, label) in enumerate(LOOP, 1):
        s = st[key]
        current = not current_found and s["state"] != "done"
        current_found = current_found or current
        out.append({"id": key, "n": i, "label": label, "current": current, **s})
    return out


def study_record(d: Path) -> dict[str, Any]:
    ensure_start(d)
    rec = _study_record(d)
    rec["journey"] = journey(rec["study"], rec.get("log") or [])
    # The leaderboard leaves out runs whose latest logged result was withdrawn (they stay in the log, marked).
    latest_by_run: dict[str, dict[str, Any]] = {}
    for e in rec["experiments"]:
        rid = (e.get("candidate") or {}).get("runId") or next((c.get("runId") for c in e.get("clips") or [] if c.get("runId")), None)
        if rid:
            latest_by_run[rid] = e
    withdrawn = {rid for rid, e in latest_by_run.items() if e.get("withdrawn")}
    rec["withdrawnRuns"] = sorted(withdrawn)
    if withdrawn:
        rec["leaderboard"] = [b for b in rec.get("leaderboard") or [] if b.get("runId", b.get("id")) not in withdrawn]
    rec["loop"] = loop_steps(rec)
    return rec


def _study_record(d: Path) -> dict[str, Any]:
    doc = load_study(d)
    if doc is None:
        raise FileNotFoundError(f"No study at {d}")
    clips = [clip_record(c) for c in sorted((d / "footage").glob("*")) if c.is_dir() and not c.name.startswith(".")]
    by_id = {c["id"]: c for c in clips}
    log = read_log(d / "log.jsonl")
    counts = {"VALID": 0, "INCOMPLETE": 0, "INVALID": 0}
    for c in clips:
        counts[c["status"]["status"]] = counts.get(c["status"]["status"], 0) + 1
    requests = []
    for r in doc.get("requests") or []:
        statuses = [by_id[c]["status"]["status"] for c in r.get("clips") or [] if c in by_id]
        state = (
            "closed"
            if r.get("closed")
            else "gold"
            if statuses and "VALID" in statuses
            else "recorded"
            if statuses
            else "open"
        )
        requests.append({**r, "state": state})
    from .win import summary as win_summary

    experiments = []
    for e in log:
        if e.get("event") == "experiment":
            w = withdrawal_of(e, log)
            experiments.append({**e, "withdrawn": {"reason": w.get("reason"), "at": w.get("at"), "by": w.get("by")}} if w else e)
    insights = [e for e in log if e.get("event") == "insight"]
    board = leaderboard(clips)
    arena_items = arena(doc, clips, board)
    return {
        "readiness": readiness(clips, board, doc, arena_items),
        "win": {**{k: v for k, v in win_summary(doc.get("win"), doc.get("scorer"), doc.get("feel"), doc.get("question")).items() if k != "catalog"}, "openFeedback": open_win_feedback(doc.get("win"))},
        "feel": doc.get("feel") if isinstance(doc.get("feel"), dict) else None,
        "arena": arena_items,
        "leaderboard": board,
        "study": doc,
        "dir": str(d),
        "clips": clips,
        "counts": counts,
        "requests": requests,
        "openRequests": [r for r in requests if r["state"] == "open"],
        # Requests a new recording can still answer (a request may ask for several takes): not closed.
        "activeRequests": [r for r in requests if r["state"] != "closed"],
        "experiments": experiments,
        "insights": insights,
        "log": log,
        "generatedAt": utc_now(),
    }


def _chip(c: dict[str, Any]) -> str:
    st = c["status"]
    if st["status"] == "VALID":
        return "GOLD"
    if st["status"] == "INVALID":
        return "INVALID"
    if st["labelMode"] == "unlabeled":
        return "RAW"
    return "LABELLING"


def _as_recorded_grade(c: dict[str, Any]) -> str | None:
    """Only shown once the clip's labels are locked (blind rule)."""
    if not c["status"].get("labelsLocked"):
        return None
    r = next((r for r in c.get("runs") or [] if r["id"] == "as-recorded"), None)
    sc = (r or {}).get("score") or {}
    return None if sc.get("superseded") else sc.get("grade")


def list_studies(vault_root: Path) -> list[dict[str, Any]]:
    out = []
    root = projects_root(vault_root)
    if not root.is_dir():
        return out
    for sj in sorted(root.glob("*/*/*/study.json")):
        try:
            rec = study_record(sj.parent)
        except Exception:
            continue
        doc = rec["study"]
        latest = rec["insights"][-1]["text"] if rec["insights"] else None
        out.append(
            {
                "projectId": doc["projectId"],
                "surface": doc["surface"],
                "id": doc["id"],
                "title": doc.get("title"),
                "question": doc.get("question"),
                "counts": rec["counts"],
                "clipCount": len(rec["clips"]),
                "openRequests": rec["openRequests"],
                "activeRequests": rec["activeRequests"],
                "loop": rec.get("loop"),
                "experimentCount": len(rec["experiments"]),
                "latestInsight": latest,
                "labelKinds": (doc.get("labels") or {}).get("kinds") or [],
                "labelMode": (doc.get("labels") or {}).get("mode") or "event_windows",
                "scorer": doc.get("scorer") or "gesture-events",
                "readiness": rec["readiness"],
                "arena": rec["arena"],
                "defaultsTarget": doc.get("defaultsTarget"),
                "clips": [
                    {
                        "id": c["id"],
                        "title": c["title"],
                        "status": c["status"]["status"],
                        "chip": _chip(c),
                        "asRecordedGrade": _as_recorded_grade(c),
                        "contextMissing": (c.get("context") or {}).get("missing") or [],
                    }
                    for c in rec["clips"]
                ],
                "dir": rec["dir"],
            }
        )
    return out
