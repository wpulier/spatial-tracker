"""Runs: what the app did on a clip, kept apart from the clip's gold labels (docs/QA_STUDIES.md).

    footage/<clip>/runs/<runId>/
        run.json     kind (as-recorded | replay | sim-live), config, approach, experiment, commits
        trace.jsonl  the run's trace (as-recorded points at the recording's live_trace.jsonl instead)
        overlay.*    optional overlay / sim recording
        score.json   the study scorer's result against gold, with the labels fingerprint it used
        parity.json  does the run's engine tape replay to its trace byte for byte (docs/REPLAY_FIDELITY.md)

Runs are the single home for results. They never feed gold: labels come from the original video,
and runs are only scored once a person has locked the labels. A run scored against labels that
changed since reads "superseded" until it is rescored.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

from .clip_status import clip_status, labels_of, read_json
from .studies import utc_now

RUN_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,79}$")
RUN_KINDS = ("as-recorded", "replay", "sim-live", "tape-replay", "model-eval")
VIDEO_EXTS = (".webm", ".mp4", ".mov", ".mkv")
REPO_ROOT = Path(__file__).resolve().parents[2]
SCORE_SCRIPT = REPO_ROOT / "scripts" / "lib" / "score-trace.mjs"
TAPE_SCRIPT = REPO_ROOT / "scripts" / "tape-replay.mjs"


def runs_dir(clip_dir: Path) -> Path:
    return clip_dir / "runs"


def valid_run_id(run_id: Any) -> str:
    rid = str(run_id or "").strip().lower()
    if not RUN_ID_RE.match(rid):
        raise ValueError(f"runId must be lowercase letters, digits, '.', '_' or '-' (got {run_id!r})")
    return rid


def _run_file(run_d: Path, name: str | None) -> Path | None:
    """A file a run.json names, resolved inside the clip folder only."""
    if not name:
        return None
    clip_d = run_d.parent.parent
    p = (run_d / name).resolve()
    try:
        p.relative_to(clip_d.resolve())
    except ValueError:
        return None
    return p if p.is_file() else None


def ensure_as_recorded_run(clip_dir: Path) -> bool:
    """The live session that produced the footage becomes run `as-recorded` (files stay where they are)."""
    if not (clip_dir / "live_trace.jsonl").is_file():
        return False
    run_d = runs_dir(clip_dir) / "as-recorded"
    if (run_d / "run.json").is_file():
        return False
    meta = read_json(clip_dir / "session_meta.json") or {}
    overlay = next((f"../../overlay{e}" for e in VIDEO_EXTS if (clip_dir / f"overlay{e}").is_file()), None)
    run_d.mkdir(parents=True, exist_ok=True)
    doc = {
        "id": "as-recorded",
        "kind": "as-recorded",
        "label": "As recorded",
        "trace": "../../live_trace.jsonl",
        "overlay": overlay,
        # What the gesture engine was given live, for an exact replay (docs/REPLAY_FIDELITY.md).
        "tape": next((f"../../{n}" for n in ("engine_tape.jsonl.gz", "engine_tape.jsonl") if (clip_dir / n).is_file()), None),
        "config": {
            "models": meta.get("activeModels") or {},
            "recipeId": (meta.get("recipe") or {}).get("id") if isinstance(meta.get("recipe"), dict) else None,
            "mirrorX": (meta.get("calibration") or {}).get("mirrorX", meta.get("mirrorX")),
            "app": meta.get("app"),
            # The full settings that were live (recipe sections), when the recorder stamped them:
            # the study's baseline and what a promotion is compared against.
            **({"recipe": meta["recipe"]} if isinstance(meta.get("recipe"), dict) and meta["recipe"] else {}),
            # Studio Gym: the scenario's saved defaults at record time (nothing tuned live): the baseline.
            **({"savedRecipe": meta["savedRecipe"]} if isinstance(meta.get("savedRecipe"), dict) and meta["savedRecipe"] else {}),
        },
        "createdAt": meta.get("createdAt") or utc_now(),
    }
    (run_d / "run.json").write_text(json.dumps(doc, indent=2), encoding="utf-8")
    return True


def add_run(
    clip_dir: Path,
    spec: dict[str, Any],
    *,
    trace_text: str | None = None,
    overlay: tuple[str, bytes] | None = None,
    tape: bytes | None = None,
) -> dict[str, Any]:
    """Store a run. The trace arrives inline (rows or JSONL text); an overlay only as uploaded bytes.

    Never reads a path the caller names, so a request can't copy arbitrary local files into the vault.
    """
    rid = valid_run_id(spec.get("runId") or spec.get("id"))
    if rid == "as-recorded":
        raise ValueError("'as-recorded' is reserved for the recording's own live session")
    kind = str(spec.get("kind") or "replay")
    if kind not in RUN_KINDS:
        raise ValueError(f"kind must be one of {', '.join(RUN_KINDS)}")
    rows = spec.get("trace")
    if trace_text is None:
        if not isinstance(rows, list) or not rows:
            raise ValueError("A run needs its trace: 'trace' as a list of rows (or a trace.jsonl upload)")
        trace_text = "\n".join(json.dumps(r) for r in rows if isinstance(r, dict)) + "\n"
    if not trace_text.strip():
        raise ValueError("The run's trace is empty")
    run_d = runs_dir(clip_dir) / rid
    if run_d.exists():
        shutil.rmtree(run_d)  # a re-run of the same config replaces the old one
    run_d.mkdir(parents=True)
    (run_d / "trace.jsonl").write_text(trace_text, encoding="utf-8")
    overlay_name = None
    if overlay is not None:
        fname, data = overlay
        ext = Path(fname or "overlay.mp4").suffix.lower()
        if ext not in VIDEO_EXTS:
            raise ValueError(f"overlay must be one of {', '.join(VIDEO_EXTS)}")
        overlay_name = f"overlay{ext}"
        (run_d / overlay_name).write_bytes(data)
    tape_name = None
    if tape:
        # An engine tape of the run (sim-live records one, like a live recording): docs/REPLAY_FIDELITY.md.
        tape_name = "engine_tape.jsonl.gz" if tape[:2] == b"\x1f\x8b" else "engine_tape.jsonl"
        (run_d / tape_name).write_bytes(tape)
    doc = {
        "id": rid,
        "kind": kind,
        "label": str(spec.get("label") or spec.get("approach") or rid),
        "trace": "trace.jsonl",
        "overlay": overlay_name,
        "tape": tape_name,
        "config": spec.get("config") if isinstance(spec.get("config"), dict) else {},
        "approach": spec.get("approach"),
        "experimentId": spec.get("experimentId"),
        # How close to live this run is (docs/REPLAY_FIDELITY.md): exact | as-if-live | approximate.
        "fidelity": spec.get("fidelity") if spec.get("fidelity") in ("exact", "as-if-live", "approximate") else None,
        "from": spec.get("from") if isinstance(spec.get("from"), str) else None,
        "commits": spec.get("commits") if isinstance(spec.get("commits"), dict) else None,
        "createdAt": utc_now(),
    }
    (run_d / "run.json").write_text(json.dumps(doc, indent=2), encoding="utf-8")
    return doc


def study_scorer(clip_dir: Path) -> str:
    if clip_dir.parent.name == "footage":
        doc = read_json(clip_dir.parent.parent / "study.json") or {}
        if doc.get("scorer"):
            return str(doc["scorer"])
    return "gesture-events"


def study_scorer_options(clip_dir: Path) -> dict[str, Any]:
    """The study's options for its scorer (e.g. the readout scorer's `expect` map), if any."""
    if clip_dir.parent.name == "footage":
        doc = read_json(clip_dir.parent.parent / "study.json") or {}
        if isinstance(doc.get("scorerOptions"), dict):
            return doc["scorerOptions"]
    return {}


def score_run(clip_dir: Path, run_id: str, stage: str, *, timeout: float = 120.0) -> dict[str, Any]:
    """Score one run against the clip's gold with the study's scorer; writes score.json."""
    run_d = runs_dir(clip_dir) / valid_run_id(run_id)
    doc = read_json(run_d / "run.json")
    if not isinstance(doc, dict):
        return {"ok": False, "error": f"No run {run_id}"}
    st = clip_status(clip_dir, stage)
    if not st["labelsLocked"]:
        return {"ok": False, "error": "Labels aren't locked yet; runs are scored once a person confirms gold."}
    trace = _run_file(run_d, doc.get("trace"))
    if trace is None:
        return {"ok": False, "error": "The run's trace file is missing"}
    mode, labels_file = labels_of(clip_dir)
    args = ["node", str(SCORE_SCRIPT), "--scorer", study_scorer(clip_dir), "--trace", str(trace), "--source", f"run:{doc['id']}"]
    args += ["--events" if mode == "event_windows" else "--timeline", str(labels_file)]
    ed = (read_json(clip_dir / "manifest.json") or {}).get("evalDefaults") or {}
    args += ["--mirror", "0" if ed.get("mirror") == 0 else "1"]
    if isinstance(doc.get("config"), dict) and doc["config"].get("models"):
        args += ["--models-json", json.dumps(doc["config"]["models"])]
    opts = study_scorer_options(clip_dir)
    if opts:
        args += ["--options-json", json.dumps(opts)]
    try:
        res = subprocess.run(args, capture_output=True, text=True, timeout=timeout, cwd=str(REPO_ROOT), check=False)
    except (subprocess.SubprocessError, OSError) as exc:
        return {"ok": False, "error": f"Scorer failed to run: {exc}"}
    if res.returncode != 0:
        return {"ok": False, "error": (res.stderr or res.stdout)[-800:]}
    try:
        out = json.loads(res.stdout)
    except ValueError:
        return {"ok": False, "error": "Scorer returned no JSON"}
    out.update({"runId": doc["id"], "labelsSha256": st["labelsSha256"], "clipStatusAtScore": st["status"], "scoredAt": utc_now()})
    (run_d / "score.json").write_text(json.dumps(out), encoding="utf-8")
    return {"ok": True, "runId": doc["id"], "grade": out.get("grade"), "composite": out.get("composite")}


def score_all_runs(clip_dir: Path, stage: str) -> list[dict[str, Any]]:
    out = []
    for r in list_runs(clip_dir, stage, include_score=False):
        out.append(score_run(clip_dir, r["id"], stage))
    return out


def list_runs(clip_dir: Path, stage: str | None = None, *, include_score: bool = True) -> list[dict[str, Any]]:
    """Runs on a clip, each with its grade and whether its score still matches the current labels."""
    rd = runs_dir(clip_dir)
    if not rd.is_dir():
        return []
    current_sha = None
    current_scorer = study_scorer(clip_dir)
    if include_score:
        _, labels_file = labels_of(clip_dir)
        if labels_file is not None:
            from .clip_status import file_hash

            current_sha = file_hash(labels_file)
    runs = []
    for run_d in sorted(p for p in rd.iterdir() if p.is_dir()):
        doc = read_json(run_d / "run.json")
        if not isinstance(doc, dict):
            continue
        item = {
            "id": doc.get("id") or run_d.name,
            "kind": doc.get("kind"),
            "label": doc.get("label") or run_d.name,
            "approach": doc.get("approach"),
            "experimentId": doc.get("experimentId"),
            "config": doc.get("config") or {},
            "createdAt": doc.get("createdAt"),
            "trace": doc.get("trace"),
            "overlay": doc.get("overlay"),
            "tape": doc.get("tape"),
            "dir": str(run_d),
        }
        # Replay = live: says nothing about gold, so it shows before the labels lock too.
        item["parity"] = parity_summary(run_d)
        if include_score:
            score = read_json(run_d / "score.json")
            if isinstance(score, dict):
                item["score"] = {
                    "grade": score.get("grade"),
                    "composite": score.get("composite"),
                    "metrics": score.get("metrics") or {},
                    "labelsSha256": score.get("labelsSha256"),
                    "clipStatusAtScore": score.get("clipStatusAtScore"),
                    "scoredAt": score.get("scoredAt"),
                    # Stale if the labels changed since, or the study now uses a different scorer.
                    "superseded": (bool(current_sha) and score.get("labelsSha256") != current_sha)
                    or (bool(score.get("scorer")) and score.get("scorer") != current_scorer),
                }
            else:
                item["score"] = None
        runs.append(item)
    order = {"as-recorded": 0, "replay": 1, "sim-live": 2}
    runs.sort(key=lambda r: (order.get(str(r["kind"]), 9), str(r["id"])))
    return runs


def parity_summary(run_d: Path) -> dict[str, Any] | None:
    """The run's last tape check (tape-replay.mjs check --write), or None if it has never been checked."""
    doc = read_json(run_d / "parity.json")
    if not isinstance(doc, dict):
        return None
    return {
        "status": doc.get("status"),
        "rowsIdentical": doc.get("rowsIdentical"),
        "rowsFromEngine": doc.get("rowsFromEngine"),
        "outputMismatches": doc.get("outputMismatches"),
        "firstDiff": doc.get("firstDiff"),
        "checkedAt": doc.get("checkedAt"),
        "error": doc.get("error"),
    }


def check_tape_parity(clip_dir: Path, run_id: str = "as-recorded", timeout: int = 600) -> dict[str, Any]:
    """Replay the run's engine tape with this checkout's engine and compare every trace row with the recorded
    one (scripts/tape-replay.mjs check --write). Writes runs/<run>/parity.json; a failure to run is written
    there too, so the page never shows an unchecked recording as fine."""
    rid = valid_run_id(run_id)
    run_d = runs_dir(clip_dir) / rid
    doc = read_json(run_d / "run.json")
    if not isinstance(doc, dict) or not _run_file(run_d, doc.get("tape")):
        return {"ok": False, "status": "no-tape", "runId": rid}
    args = ["node", str(TAPE_SCRIPT), "check", "--clip-dir", str(clip_dir), "--run", rid, "--write"]
    (run_d / "parity.json").unlink(missing_ok=True)
    try:
        res = subprocess.run(args, capture_output=True, text=True, timeout=timeout, cwd=str(REPO_ROOT), check=False)
        out = (res.stdout or "") + (res.stderr or "")
    except (subprocess.SubprocessError, OSError) as exc:
        out = f"The tape check failed to run: {exc}"
    summary = parity_summary(run_d)
    if summary is None or not summary.get("checkedAt"):
        (run_d / "parity.json").write_text(json.dumps({"status": "error", "run": rid, "error": out[-800:], "checkedAt": utc_now()}, indent=2), encoding="utf-8")
        summary = parity_summary(run_d)
    return {"ok": summary.get("status") == "exact", "runId": rid, **(summary or {})}


def run_workstation(clip_dir: Path, run_id: str) -> dict[str, Any] | None:
    """The scorer's lanes / ticks / rows for one run (None until it has been scored)."""
    score = read_json(runs_dir(clip_dir) / valid_run_id(run_id) / "score.json")
    return score.get("workstation") if isinstance(score, dict) else None
