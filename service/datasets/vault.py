"""Canonical Machine-Wide Dataset Vault (`~/.spatial-tracker/datasets/`).

Organizes all test footage across three explicit lifecycle stages:
  - untagged/  : Fresh Gym/Sandbox dual-captures (raw + overlay + live_trace) & dropped clips
  - staging/   : Forged (1:1 frames + oracle telemetry + microscope audit sheets + draft timeline)
  - verified/  : Quality-rubric-gated Golden Benchmark Test Sets (versioned, immutable audit trail)

QA studies (docs/QA_STUDIES.md) keep their recordings in `projects/<project>/<surface>/<study>/footage/<clip>/`
instead; those clips never move, and their stage is the manifest's `stage` field.
"""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import statistics
import threading
import time
from typing import Any

from router.engine_router import resolve_tracker_data_dir

from .clip_status import _is_person, clip_status, events_gold_by, labels_of
from .rubric import evaluate_rubric
from .context import CLIP_FIELDS, clip_context, save_clip_context
from .runs import ensure_as_recorded_run
from .studies import (
    _write_study_doc,
    append_log,
    attach_clip,
    clip_stage,
    create_study,
    ensure_start,
    find_study_clip,
    iter_study_clip_dirs,
    load_study,
    slug,
    study_dir,
    study_of_clip,
)
from .study_pages import refresh_for_clip, refresh_study
from .schemas import derive_hand4_state, get_schema, list_schemas, state_meta_map

STAGES = ("untagged", "staging", "verified")
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")


def resolve_datasets_dir(override: Path | None = None) -> Path:
    if override is not None:
        return Path(override).expanduser().resolve()
    env_override = os.environ.get("SPATIAL_TRACKER_DATASETS_DIR", "").strip()
    if env_override:
        return Path(env_override).expanduser().resolve()
    return (resolve_tracker_data_dir() / "datasets").resolve()


def sanitize_slug(raw: str, fallback: str = "session") -> str:
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", (raw or "").strip()).strip("-._")
    if not slug:
        slug = fallback
    return slug[:72]


def validate_dataset_id(dataset_id: str) -> str:
    cleaned = (dataset_id or "").strip()
    if not SAFE_ID_RE.match(cleaned) or ".." in cleaned or "/" in cleaned or "\\" in cleaned:
        raise ValueError(f"Invalid dataset id: {dataset_id!r}")
    return cleaned


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def fmt_tc(sec: float) -> str:
    s = max(0.0, float(sec))
    m = int(s // 60)
    rem = s - m * 60
    return f"{m:02d}:{rem:06.3f}"


def sha256_full(path: Path) -> str:
    """Full-file sha256 (hex). Locks confirmed labels and fingerprints new recordings end to end."""
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _json_or_none(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None
    except Exception:
        return None


def labels_locked(d: Path, label_mode: str) -> bool:
    """True when a person confirmed the labels that get scored and the file hasn't changed since.

    Frame-exact clips lock through the passed spot-check (`audit/human_spotcheck.json`); event-window
    clips lock when every window is confirmed (`audit/labels_lock.json`). Studio keeps the live overlay
    and trace hidden until this is true, so the gold pass is never shaped by what the system did.
    """
    if label_mode == "event_windows":
        lock, labels = _json_or_none(d / "audit" / "labels_lock.json"), d / "events.json"
    elif label_mode == "frame_exact":
        lock, labels = _json_or_none(d / "audit" / "human_spotcheck.json"), d / "timeline.json"
        if not (isinstance(lock, dict) and lock.get("passed")):
            return False
    else:
        return False
    sha = lock.get("labelsSha256") if isinstance(lock, dict) else None
    return bool(sha) and labels.is_file() and sha256_full(labels) == sha


def events_confirmed_by_person(ev_doc: dict[str, Any]) -> bool:
    """Every window confirmed: by a person, or by an agent a named person asked (clip_status.events_gold_by)."""
    return events_gold_by(ev_doc) is not None


def sha256_file(path: Path, max_bytes: int = 8_000_000) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        rem = max_bytes
        while rem > 0:
            chunk = f.read(min(65536, rem))
            if not chunk:
                break
            h.update(chunk)
            rem -= len(chunk)
    return h.hexdigest()[:16]


def _status_summary(d: Path, stage: str) -> dict[str, Any]:
    try:
        st = clip_status(d, stage)
    except Exception as exc:  # an unreadable clip must still list
        return {"status": "INCOMPLETE", "reasons": [f"status unavailable: {exc}"], "blockers": [], "labelsSha256": None, "labelsLocked": False}
    return {k: st[k] for k in ("status", "reasons", "blockers", "notes", "labelMode", "labelsFile", "labelsSha256", "labelsLocked")}


GOLD_EVENTS = {"labels_locked", "promoted_verified", "spotcheck"}


def _is_seekable_h264(video: Path) -> bool:
    probe = shutil.which("ffprobe")
    if not probe or video.suffix.lower() != ".mp4":
        return False
    try:
        import subprocess

        out = subprocess.run(
            [probe, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", str(video)],
            capture_output=True, text=True, timeout=15,
        ).stdout.strip()
        return out == "h264"
    except Exception:
        return False


def _start_playback_copy(d: Path, src: Path, out_name: str) -> None:
    """Browser recordings (WebM) and phone footage (HEVC .mov) often can't be stepped frame by frame
    in a browser. Make a seekable H.264 copy of the same footage in the background, keeping the
    original timestamps. The original file is never touched; frame prep may redo the copy."""
    if (d / out_name).exists():
        return
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return

    def run() -> None:
        if _is_seekable_h264(src):
            return
        tmp = d / (out_name + ".tmp.mp4")
        try:
            import subprocess

            res = subprocess.run(
                [ffmpeg, "-y", "-loglevel", "error", "-i", str(src), "-an", "-fps_mode", "passthrough",
                 "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-g", "15", "-bf", "0",
                 "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(tmp)],
                capture_output=True,
                timeout=900,
            )
            if res.returncode == 0 and tmp.is_file() and tmp.stat().st_size > 0 and not (d / out_name).exists():
                tmp.replace(d / out_name)
        except Exception:
            pass
        finally:
            if tmp.exists():
                tmp.unlink(missing_ok=True)

    threading.Thread(target=run, name=f"playback-copy-{d.name}-{out_name}", daemon=True).start()


class DatasetVault:
    """Thread-safe manager for ~/.spatial-tracker/datasets/."""

    gold_listeners: list[Any]
    recording_listeners: list[Any]

    def __init__(self, root: Path | None = None) -> None:
        self.root = resolve_datasets_dir(root)
        self._lock = threading.RLock()
        self.gold_listeners = []
        # A recording just landed: whoever checks tapes (the hub's background jobs) replays it against its trace.
        self.recording_listeners = []
        self.ensure_layout()

    @property
    def schemas_dir(self) -> Path:
        return self.root / "schemas"

    def stage_dir(self, stage: str) -> Path:
        if stage not in STAGES:
            raise ValueError(f"Unknown dataset stage: {stage}")
        return self.root / stage

    def ensure_layout(self) -> None:
        with self._lock:
            self.root.mkdir(parents=True, exist_ok=True)
            self.schemas_dir.mkdir(parents=True, exist_ok=True)
            for st in STAGES:
                (self.root / st).mkdir(parents=True, exist_ok=True)

    def find_dataset(self, dataset_id: str) -> tuple[str, Path] | None:
        cid = validate_dataset_id(dataset_id)
        with self._lock:
            for st in STAGES:
                cand = self.root / st / cid
                if cand.is_symlink():
                    # Alias left where a clip used to live before it was adopted into a study.
                    real = cand.resolve()
                    if real.is_dir():
                        return clip_stage(real), real
                    continue
                if cand.is_dir():
                    return st, cand
            in_study = find_study_clip(self.root, cid)
            if in_study is not None:
                return clip_stage(in_study), in_study
        return None

    def _changed(self, d: Path, stage: str, event: str | None = None, **fields: Any) -> None:
        """Log a change to the clip's gold history and rebuild its pages (and its study's)."""
        try:
            if event:
                append_log(d, event, **fields)
            refresh_for_clip(self.root, d, stage)
        except Exception:
            pass
        # Gold just changed: whoever scores runs (the hub's background jobs) rescores this clip.
        if event in GOLD_EVENTS:
            for listener in list(self.gold_listeners):
                try:
                    listener(d, stage)
                except Exception:
                    pass

    def _detect_media_files(self, d: Path) -> dict[str, str | None]:
        raw_file = None
        for name in ("raw.mov", "raw.mp4", "raw.webm", "raw.mkv"):
            if (d / name).is_file():
                raw_file = name
                break
        if raw_file is None:
            for p in sorted(d.iterdir()):
                if p.is_file() and p.suffix.lower() in (".mov", ".mp4", ".webm") and p.name not in (
                    "playback.mp4",
                    "overlay.mp4",
                    "overlay.webm",
                    "overlay_playback.mp4",
                ):
                    raw_file = p.name
                    break

        overlay_raw = None
        for name in ("overlay.webm", "overlay.mp4", "overlay.mov"):
            if (d / name).is_file():
                overlay_raw = name
                break

        overlay_play = "overlay_playback.mp4" if (d / "overlay_playback.mp4").is_file() else (
            "overlay.mp4" if (d / "overlay.mp4").is_file() else overlay_raw
        )
        playback = "playback.mp4" if (d / "playback.mp4").is_file() else raw_file

        return {
            "rawFile": raw_file,
            "playbackFile": playback,
            "overlayRawFile": overlay_raw,
            "overlayPlaybackFile": overlay_play,
        }

    def _summarize_dir(self, stage: str, d: Path) -> dict[str, Any]:
        cid = d.name
        manifest_path = d / "manifest.json"
        meta_path = d / "session_meta.json"
        timeline_path = d / "timeline.json"
        rubric_path = d / "audit" / "rubric_report.json"

        manifest: dict[str, Any] = {}
        if manifest_path.is_file():
            try:
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            except Exception:
                manifest = {}

        session_meta: dict[str, Any] = {}
        if meta_path.is_file():
            try:
                session_meta = json.loads(meta_path.read_text(encoding="utf-8"))
            except Exception:
                session_meta = {}

        media = self._detect_media_files(d)
        has_live_trace = (d / "live_trace.jsonl").is_file()
        has_timeline = timeline_path.is_file()
        events_path = d / "events.json"
        has_events = events_path.is_file()
        has_inspector = (d / "inspector.html").is_file()
        # Human-confirmed events.json wins over a timeline.json, which Forge drafts from a
        # model oracle for every new clip.
        label_mode = (
            "event_windows"
            if has_events
            else ("frame_exact" if has_timeline else "unlabeled")
        )

        total_frames = int(manifest.get("totalFrames") or 0)
        duration_sec = float(manifest.get("durationSec") or 0.0)
        fps = float(manifest.get("fps") or 0.0)
        segment_count = int(manifest.get("segmentCount") or 0)
        by_state: dict[str, Any] | None = None
        nuance_count = 0
        event_window_count = 0
        event_windows_confirmed = False

        if has_timeline:
            try:
                tl = json.loads(timeline_path.read_text(encoding="utf-8"))
                sv = tl.get("sourceVideo") or {}
                total_frames = int(sv.get("totalFrames") or total_frames)
                duration_sec = float(sv.get("durationSec") or duration_sec)
                fps = float(sv.get("effectiveFps") or sv.get("nominalFpsFloat") or fps)
                summ = tl.get("summary") or {}
                segment_count = int(summ.get("segmentCount") or len(tl.get("segments") or []))
                by_state = summ.get("byState")
                nuance_count = len((tl.get("nuanceAudit") or {}).get("edgeCases") or [])
            except Exception:
                pass
        elif has_events:
            try:
                ev_doc = json.loads(events_path.read_text(encoding="utf-8"))
                duration_sec = float(ev_doc.get("durationSec") or duration_sec)
                wins = ev_doc.get("windows") if isinstance(ev_doc.get("windows"), list) else []
                event_window_count = len(wins)
                segment_count = event_window_count
                event_windows_confirmed = bool(wins) and events_gold_by(ev_doc) is not None
            except Exception:
                pass

        rubric_summary = None
        if rubric_path.is_file():
            try:
                rr = json.loads(rubric_path.read_text(encoding="utf-8"))
                rubric_summary = {
                    "passed": bool(rr.get("passed")),
                    "score": rr.get("score", 0),
                    "passedCount": rr.get("passedCount", 0),
                    "totalChecks": rr.get("totalChecks", 0),
                    "labelMode": rr.get("labelMode") or label_mode,
                    "humanVerified": bool(rr.get("humanVerified")),
                }
            except Exception:
                pass

        # Human spot-check provenance
        human_spotcheck = None
        spotcheck_path = d / "audit" / "human_spotcheck.json"
        if spotcheck_path.is_file():
            try:
                sc = json.loads(spotcheck_path.read_text(encoding="utf-8"))
                rev = str(sc.get("reviewedBy") or "").strip()
                pct = float(sc.get("agreementPct") or 0.0)
                tot = int(sc.get("totalChecked") or 0)
                ok_sc = bool(sc.get("passed")) and bool(rev) and _is_person(rev) and pct >= 90.0 and tot > 0
                human_spotcheck = {
                    "reviewedBy": rev,
                    "reviewedAt": sc.get("reviewedAt"),
                    "totalChecked": tot,
                    "agreementPct": round(pct, 2),
                    "passed": ok_sc,
                }
            except Exception:
                human_spotcheck = None
        # A person must have checked the labels that are actually scored: the spot-check covers
        # timeline.json; event-window clips are confirmed window by window.
        human_verified = bool(
            (label_mode == "frame_exact" and human_spotcheck and human_spotcheck["passed"])
            or (label_mode == "event_windows" and event_windows_confirmed)
        )
        labels_are_locked = human_verified and labels_locked(d, label_mode)

        # Latest & Best eval summary (bestEval prevents last alphabetical low-scoring run from hijacking Vault card!)
        evals_dir = d / "evals"
        eval_count = 0
        latest_eval = None
        best_eval = None
        if evals_dir.is_dir():
            eval_files = sorted(evals_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
            eval_count = len(eval_files)
            parsed_evals: list[dict[str, Any]] = []
            for ef in eval_files:
                try:
                    ev = json.loads(ef.read_text(encoding="utf-8"))
                    m = ev.get("metrics") or {}
                    parsed_evals.append(
                        {
                            "id": ev.get("id") or ef.stem,
                            "source": ev.get("source"),
                            "createdAt": ev.get("createdAt"),
                            "scorerVersion": ev.get("scorerVersion"),
                            "compositeScore": ev.get("compositeScore") if ev.get("compositeScore") is not None else m.get("compositeScore"),
                            "macroF1": m.get("macroF1"),
                            "debouncedMacroF1": m.get("debouncedMacroF1"),
                            "frameAccuracy": m.get("frameAccuracy"),
                            "disagreementCount": len(ev.get("disagreements") or []),
                        }
                    )
                except Exception:
                    continue
            if parsed_evals:
                latest_eval = parsed_evals[0]
                best_eval = max(
                    parsed_evals,
                    key=lambda x: (
                        float(x["compositeScore"]) if x.get("compositeScore") is not None else -1.0,
                        float(x["debouncedMacroF1"]) if x.get("debouncedMacroF1") is not None else -1.0,
                        float(x["macroF1"]) if x.get("macroF1") is not None else -1.0,
                    ),
                )

        default_mirror = 0 if cid == "telescope-hand-gestures-01" else 1
        raw_eval_defaults = manifest.get("evalDefaults") if isinstance(manifest.get("evalDefaults"), dict) else {}
        eval_defaults = {
            "mirror": 0 if int(raw_eval_defaults.get("mirror", default_mirror)) == 0 else 1,
            "scenarioTag": raw_eval_defaults.get("scenarioTag") or ("seated-desk" if cid == "telescope-hand-gestures-01" else None),
        }
        dataset_split = str(manifest.get("datasetSplit") or "train").strip().lower()
        if dataset_split not in ("train", "holdout"):
            dataset_split = "train"

        thumb_rel = None
        if (d / "thumbs" / "frame_0001.jpg").is_file():
            # Pick a representative mid-frame thumb if available
            mid = max(1, total_frames // 3) if total_frames > 3 else 1
            thumb_rel = (
                f"thumbs/frame_{mid:04d}.jpg"
                if (d / "thumbs" / f"frame_{mid:04d}.jpg").is_file()
                else "thumbs/frame_0001.jpg"
            )

        candidates_unreviewed = 0
        cand_path = d / "audit" / "candidates.json"
        if cand_path.is_file():
            try:
                cd = json.loads(cand_path.read_text(encoding="utf-8"))
                candidates_unreviewed = sum(1 for it in (cd.get("items") or []) if not it.get("reviewed"))
            except Exception:
                pass

        return {
            "id": cid,
            "stage": stage,
            "title": manifest.get("title") or session_meta.get("title") or cid,
            "description": manifest.get("description") or session_meta.get("notes") or "",
            "schemaId": manifest.get("schemaId") or session_meta.get("schemaId") or "hand-4state-v1",
            "sourceOrigin": manifest.get("sourceOrigin") or session_meta.get("origin") or "external",
            "scenarioId": manifest.get("scenarioId") or session_meta.get("scenarioId"),
            "tags": manifest.get("tags") or session_meta.get("tags") or [],
            "revision": int(manifest.get("revision") or 1),
            "createdAt": manifest.get("createdAt") or session_meta.get("createdAt") or utc_now_iso(),
            "updatedAt": manifest.get("updatedAt") or manifest.get("createdAt") or utc_now_iso(),
            "totalFrames": total_frames,
            "durationSec": round(duration_sec, 3),
            "fps": round(fps, 3),
            "segmentCount": segment_count,
            "nuanceCount": nuance_count,
            "byState": by_state,
            "media": media,
            "hasOverlay": bool(media["overlayRawFile"] or media["overlayPlaybackFile"]),
            "hasLiveTrace": has_live_trace,
            "hasTimeline": has_timeline,
            "hasEvents": has_events,
            "hasInspector": has_inspector,
            "labelMode": label_mode,
            "datasetSplit": dataset_split,
            "evalDefaults": eval_defaults,
            "humanVerified": human_verified,
            "labelsLocked": labels_are_locked,
            "humanSpotCheck": human_spotcheck,
            "eventWindowCount": event_window_count,
            "thumbRel": thumb_rel,
            "rubric": rubric_summary,
            "candidatesUnreviewed": candidates_unreviewed,
            "evalCount": eval_count,
            "latestEval": latest_eval,
            "bestEval": best_eval,
            "userFlagsCount": len(session_meta.get("userFlags") or []),
            "dirPath": str(d),
            "clipStatus": _status_summary(d, stage),
            "study": manifest.get("study") if isinstance(manifest.get("study"), dict) else None,
            "pageUrl": f"/api/datasets/{cid}/page",
        }

    def list_datasets(self) -> dict[str, Any]:
        with self._lock:
            by_stage: dict[str, list[dict[str, Any]]] = {st: [] for st in STAGES}
            all_items: list[dict[str, Any]] = []
            for st in STAGES:
                sdir = self.root / st
                if not sdir.is_dir():
                    continue
                dirs = [p for p in sdir.iterdir() if p.is_dir() and not p.is_symlink() and not p.name.startswith(".")]
                dirs.sort(key=lambda p: p.stat().st_mtime, reverse=True)
                for d in dirs:
                    item = self._summarize_dir(st, d)
                    by_stage[st].append(item)
                    all_items.append(item)
            for d in iter_study_clip_dirs(self.root):
                st = clip_stage(d)
                item = self._summarize_dir(st, d)
                by_stage[st].append(item)
                all_items.append(item)
            catalog = {
                "ok": True,
                "vaultDir": str(self.root),
                "counts": {st: len(by_stage[st]) for st in STAGES},
                "datasets": all_items,
                "byStage": by_stage,
                "schemas": list_schemas(self.schemas_dir),
                "updatedAt": utc_now_iso(),
            }
            try:
                (self.root / "index.json").write_text(json.dumps(catalog, indent=2), encoding="utf-8")
            except OSError:
                pass
            return catalog

    def get_dataset_detail(self, dataset_id: str) -> dict[str, Any] | None:
        found = self.find_dataset(dataset_id)
        if not found:
            return None
        stage, d = found
        summary = self._summarize_dir(stage, d)

        def _read_json(p: Path) -> Any:
            if not p.is_file():
                return None
            try:
                return json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                return None

        audit_sheets: list[str] = []
        audit_dir = d / "audit"
        if audit_dir.is_dir():
            audit_sheets = [
                f"audit/{p.name}"
                for p in sorted(audit_dir.iterdir())
                if p.is_file() and p.suffix.lower() in (".jpg", ".jpeg", ".png")
            ]

        evals: list[dict[str, Any]] = []
        evals_dir = d / "evals"
        if evals_dir.is_dir():
            for p in sorted(evals_dir.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
                ev = _read_json(p)
                if isinstance(ev, dict):
                    evals.append(ev)

        return {
            "ok": True,
            "summary": summary,
            "manifest": _read_json(d / "manifest.json"),
            "sessionMeta": _read_json(d / "session_meta.json"),
            "timeline": _read_json(d / "timeline.json"),
            "events": _read_json(d / "events.json"),
            "humanSpotCheck": _read_json(d / "audit" / "human_spotcheck.json"),
            "candidates": _read_json(d / "audit" / "candidates.json"),
            "rubricReport": _read_json(d / "audit" / "rubric_report.json"),
            "auditSheets": audit_sheets,
            "evals": evals,
        }

    def ingest_untagged(
        self,
        *,
        dataset_id: str | None = None,
        title: str | None = None,
        schema_id: str = "hand-4state-v1",
        raw_bytes: bytes | None = None,
        raw_path: Path | None = None,
        raw_ext: str = ".webm",
        overlay_bytes: bytes | None = None,
        screen: tuple[str, bytes] | None = None,
        overlay_path: Path | None = None,
        overlay_ext: str = ".webm",
        live_trace_text: str | None = None,
        live_trace_path: Path | None = None,
        engine_tape: tuple[str, bytes] | None = None,
        session_meta: dict[str, Any] | None = None,
        tags: list[str] | None = None,
        source_origin: str = "gym-capture",
    ) -> dict[str, Any]:
        with self._lock:
            ts = datetime.now().strftime("%Y%m%d_%H%M%S")
            sm = session_meta or {}
            # Recorded into a QA study: the clip lives in that study's footage/ folder for good.
            study_d: Path | None = None
            study_ref: dict[str, str] | None = None
            request_counts: dict[str, int] | None = None
            request_id: str | None = None
            request_text: str | None = None
            if sm.get("study"):
                study_ref = {
                    "projectId": slug(sm.get("projectId"), "projectId"),
                    "surface": slug(sm.get("surface"), "surface"),
                    "id": slug(sm.get("study"), "study"),
                }
                study_d = study_dir(self.root, study_ref["projectId"], study_ref["surface"], study_ref["id"])
                if load_study(study_d) is None:
                    labels = sm.get("studyLabels") if isinstance(sm.get("studyLabels"), dict) else None
                    create_study(
                        self.root,
                        {
                            **study_ref,
                            "title": sm.get("studyTitle"),
                            "question": sm.get("studyQuestion") or "Not written yet: what should this footage answer?",
                            **({"labels": labels} if labels else {}),
                            **({"defaultsTarget": sm["defaultsTarget"]} if isinstance(sm.get("defaultsTarget"), dict) else {}),
                        },
                        by=str(sm.get("recordedBy") or "recorder"),
                    )
                else:
                    # A study started from a goal (no recording yet) learns where its defaults live from
                    # its first Gym recording; an existing target is never replaced.
                    from .scenario_defaults import valid_target
                    from .studies import _write_study_doc

                    existing = load_study(study_d) or {}
                    target = valid_target(sm.get("defaultsTarget"))
                    if target and not existing.get("defaultsTarget"):
                        existing["defaultsTarget"] = target
                        _write_study_doc(study_d, existing)
                        append_log(study_d, "definition_updated", fields="defaultsTarget", by=str(sm.get("recordedBy") or "recorder"))
                wanted = str(sm.get("studyRequest") or "").strip()
                request_counts = None
                for r in (load_study(study_d) or {}).get("requests") or []:
                    if wanted and r.get("id") == wanted:
                        request_id, request_text = wanted, f"{wanted}: {r.get('ask')}"
                        request_counts = r.get("expectedCounts")
            base_slug = sanitize_slug(dataset_id or title or source_origin, "session")
            if dataset_id:
                cid = validate_dataset_id(sanitize_slug(dataset_id))
            elif study_ref:
                cid = validate_dataset_id(f"{study_ref['id']}-{datetime.now().strftime('%Y%m%d-%H%M%S')}")
            else:
                cid = f"{ts}_{base_slug}"
            # Avoid collision across all stages
            if self.find_dataset(cid) is not None:
                cid = f"{cid}_{int(time.time() * 1000) % 10000:04d}"

            target = (study_d / "footage" / cid) if study_d is not None else (self.root / "untagged" / cid)
            target.mkdir(parents=True, exist_ok=True)

            raw_ext_clean = raw_ext if raw_ext.startswith(".") else f".{raw_ext}"
            if raw_ext_clean.lower() not in (".webm", ".mp4", ".mov", ".mkv"):
                raw_ext_clean = ".webm"
            raw_dest = target / f"raw{raw_ext_clean.lower()}"
            if raw_path is not None:
                shutil.copy2(raw_path, raw_dest)
            elif raw_bytes is not None:
                raw_dest.write_bytes(raw_bytes)
            else:
                raise ValueError("Either raw_bytes or raw_path must be provided")

            ov_dest = None
            if overlay_path is not None or overlay_bytes is not None:
                ov_ext_clean = overlay_ext if overlay_ext.startswith(".") else f".{overlay_ext}"
                if ov_ext_clean.lower() not in (".webm", ".mp4", ".mov", ".mkv"):
                    ov_ext_clean = ".webm"
                ov_dest = target / f"overlay{ov_ext_clean.lower()}"
                if overlay_path is not None:
                    shutil.copy2(overlay_path, ov_dest)
                elif overlay_bytes is not None:
                    ov_dest.write_bytes(overlay_bytes)

            # The screen the person was looking at (use data, like the overlay: hidden while labelling).
            sc_dest = None
            if screen is not None and screen[1]:
                sc_ext = screen[0] if screen[0].startswith(".") else f".{screen[0]}"
                if sc_ext.lower() not in (".webm", ".mp4", ".mov", ".mkv"):
                    sc_ext = ".webm"
                sc_dest = target / f"screen{sc_ext.lower()}"
                sc_dest.write_bytes(screen[1])

            if live_trace_path is not None and live_trace_path.is_file():
                shutil.copy2(live_trace_path, target / "live_trace.jsonl")
            elif live_trace_text is not None and live_trace_text.strip():
                (target / "live_trace.jsonl").write_text(live_trace_text, encoding="utf-8")
            if engine_tape is not None and engine_tape[1]:
                (target / f"engine_tape{engine_tape[0] if engine_tape[0] in ('.jsonl', '.jsonl.gz') else '.jsonl.gz'}").write_bytes(engine_tape[1])

            now_iso = utc_now_iso()
            meta_doc = dict(session_meta or {})
            meta_doc.setdefault("title", title or cid)
            meta_doc.setdefault("schemaId", schema_id)
            meta_doc.setdefault("origin", source_origin)
            meta_doc.setdefault("createdAt", now_iso)
            meta_doc.setdefault("tags", tags or [])
            (target / "session_meta.json").write_text(json.dumps(meta_doc, indent=2), encoding="utf-8")

            manifest = {
                "id": cid,
                "stage": "untagged",
                "title": title or meta_doc.get("title") or cid,
                "description": meta_doc.get("notes") or "",
                "schemaId": schema_id,
                "sourceOrigin": source_origin,
                "scenarioId": meta_doc.get("scenarioId"),
                "tags": tags if tags is not None else meta_doc.get("tags", []),
                "revision": 1,
                "rawSha256": sha256_file(raw_dest),
                "rawSha256Full": sha256_full(raw_dest),
                "hasOverlay": ov_dest is not None,
                "hasScreen": sc_dest is not None,
                "hasLiveTrace": (target / "live_trace.jsonl").is_file(),
                "createdAt": now_iso,
                "updatedAt": now_iso,
            }
            # Replay must mirror exactly as the live session did; recorded clips carry it, never a guess.
            cal = meta_doc.get("calibration") if isinstance(meta_doc.get("calibration"), dict) else {}
            mirror_x = meta_doc.get("mirrorX") if isinstance(meta_doc.get("mirrorX"), bool) else cal.get("mirrorX")
            if isinstance(mirror_x, bool):
                manifest["evalDefaults"] = {"mirror": 1 if mirror_x else 0, "mirrorSource": "recorded"}
            capture = {
                k: meta_doc.get(k)
                for k in ("projectId", "surface", "study", "app", "scriptId", "recipe", "trackerHub", "recordedFrom")
                if meta_doc.get(k) is not None
            }
            if capture:
                manifest["capture"] = capture
            if study_ref:
                manifest["study"] = study_ref
            # What the person performed (e.g. {"select": "pinch-down"}): gesture A/B tests score each
            # variant only on footage where that gesture was actually performed.
            performed = meta_doc.get("performed")
            if isinstance(performed, dict) and performed:
                manifest["performed"] = {str(k): str(v) for k, v in performed.items()}
            if request_text:
                manifest["studyRequest"] = request_text
                if study_ref and request_counts:
                    manifest["studyRequestCounts"] = request_counts
            split = str(meta_doc.get("datasetSplit") or "").lower()
            if split in ("train", "holdout"):
                manifest["datasetSplit"] = split
            (target / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
            append_log(
                target,
                "recorded",
                origin=source_origin,
                rawFile=raw_dest.name,
                rawSha256Full=manifest["rawSha256Full"],
                useData=[
                    n
                    for n in ("overlay" + (ov_dest.suffix if ov_dest else ""), "screen" + (sc_dest.suffix if sc_dest else ""), "live_trace.jsonl", "engine_tape.jsonl.gz", "engine_tape.jsonl", "session_meta.json")
                    if (target / n).is_file()
                ],
                request=request_id,
            )
            if study_d is not None:
                attach_clip(study_d, cid, request_id=request_id, by=str(sm.get("recordedBy") or ""))
            # What the person was trying to do and what felt wrong, if they said; absent stays absent.
            if isinstance(meta_doc.get("context"), dict):
                save_clip_context(target, meta_doc["context"], by=str(sm.get("recordedBy") or "recorder"))
            if ensure_as_recorded_run(target):
                for listener in list(self.recording_listeners):
                    try:
                        listener(target, "untagged")
                    except Exception:
                        pass
            _start_playback_copy(target, raw_dest, "playback.mp4")
            if ov_dest is not None:
                _start_playback_copy(target, ov_dest, "overlay_playback.mp4")
            if sc_dest is not None:
                _start_playback_copy(target, sc_dest, "screen_playback.mp4")
            self._changed(target, "untagged")
            return self._summarize_dir("untagged", target)

    def move_stage(self, dataset_id: str, dest_stage: str) -> Path:
        if dest_stage not in STAGES:
            raise ValueError(f"Invalid target stage: {dest_stage}")
        with self._lock:
            found = self.find_dataset(dataset_id)
            if not found:
                raise FileNotFoundError(f"Dataset not found: {dataset_id}")
            cur_stage, cur_dir = found
            if study_of_clip(cur_dir, self.root):
                dest_dir = cur_dir  # study clips stay in their study; only the recorded stage changes
            else:
                dest_dir = self.root / dest_stage / cur_dir.name
                if cur_stage != dest_stage:
                    if dest_dir.exists():
                        raise FileExistsError(f"Target already exists: {dest_dir}")
                    shutil.move(str(cur_dir), str(dest_dir))
            manifest_path = dest_dir / "manifest.json"
            manifest = {}
            if manifest_path.is_file():
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["stage"] = dest_stage
            manifest["updatedAt"] = utc_now_iso()
            manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
            if cur_stage != dest_stage:
                self._changed(dest_dir, dest_stage, "stage_changed", fromStage=cur_stage, toStage=dest_stage)
            return dest_dir

    def adopt_into_study(self, dataset_id: str, study_d: Path, *, by: str = "") -> dict[str, Any]:
        """Move an existing vault clip into a study's footage/ folder (e.g. footage recorded before studies)."""
        with self._lock:
            found = self.find_dataset(dataset_id)
            if not found:
                raise FileNotFoundError(f"Dataset '{dataset_id}' not found")
            stage, d = found
            if study_of_clip(d, self.root):
                raise ValueError(f"'{dataset_id}' already belongs to a study")
            doc = load_study(study_d)
            if doc is None:
                raise FileNotFoundError(f"No study at {study_d}")
            dest = study_d / "footage" / d.name
            if dest.exists():
                raise FileExistsError(f"{dest} already exists")
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(d), str(dest))
            # Leave an alias at the old path so links made before the move (QA ledger media,
            # review pages, scripts that build paths) keep working. Listings skip aliases.
            try:
                os.symlink(dest, d, target_is_directory=True)
            except OSError:
                pass
            manifest_path = dest / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {"id": dest.name}
            manifest["stage"] = stage
            manifest["study"] = {"projectId": doc["projectId"], "surface": doc["surface"], "id": doc["id"]}
            manifest["updatedAt"] = utc_now_iso()
            manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
            append_log(dest, "adopted_into_study", fromStage=stage, study=f"{doc['projectId']}/{doc['surface']}/{doc['id']}", by=by or None)
            attach_clip(study_d, dest.name, by=by)
            self._changed(dest, stage)
            return self._summarize_dir(stage, dest)

    def move_between_studies(
        self,
        dataset_id: str,
        dest_study_d: Path,
        *,
        reason: str = "",
        by: str = "",
    ) -> dict[str, Any]:
        """Move an unlabelled clip from one QA study into another, logging both studies and the clip.

        Refuses if the clip already has labels (events.json or timeline.json), because each study
        defines its own label kinds and rules.
        """
        with self._lock:
            found = self.find_dataset(dataset_id)
            if not found:
                raise FileNotFoundError(f"Dataset '{dataset_id}' not found")
            stage, d = found
            src_tuple = study_of_clip(d, self.root)
            if src_tuple is None:
                raise ValueError(f"'{dataset_id}' doesn't belong to a study yet; use adopt instead")
            src_study_d = d.parent.parent
            if src_study_d.resolve() == dest_study_d.resolve():
                raise ValueError(f"'{dataset_id}' is already in {'/'.join(src_tuple)}")
            dest_doc = load_study(dest_study_d)
            if dest_doc is None:
                raise FileNotFoundError(f"No study at {dest_study_d}")
            _, labels_file = labels_of(d)
            if labels_file is not None:
                raise ValueError(
                    f"'{dataset_id}' already has labels ({labels_file.name}); moving a labelled clip between studies is refused"
                )
            dest = dest_study_d / "footage" / d.name
            if dest.exists() or dest.is_symlink():
                raise FileExistsError(f"{dest} already exists")

            src_ref = "/".join(src_tuple)
            dest_ref = f"{dest_doc['projectId']}/{dest_doc['surface']}/{dest_doc['id']}"
            reason_clean = str(reason or "").strip()

            # Remove the clip from any active request in the source study (keep excluded history).
            src_doc = load_study(src_study_d)
            if isinstance(src_doc, dict):
                changed_src = False
                for r in src_doc.get("requests") or []:
                    clips = r.get("clips") or []
                    if d.name in clips:
                        r["clips"] = [c for c in clips if c != d.name]
                        changed_src = True
                if changed_src:
                    _write_study_doc(src_study_d, src_doc)

            dest.parent.mkdir(parents=True, exist_ok=True)
            old_resolved = d.resolve()
            # Move cleanly with no symlink left in src_study_d/footage/ (footage/* listings follow symlinks).
            shutil.move(str(d), str(dest))

            # If a legacy top-level stage alias pointed at the old location, repoint it.
            for st in STAGES:
                alias = self.root / st / dest.name
                if alias.is_symlink():
                    try:
                        if alias.resolve() == old_resolved or os.readlink(alias) == str(d):
                            alias.unlink()
                            os.symlink(dest, alias, target_is_directory=True)
                    except OSError:
                        pass

            manifest_path = dest / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {"id": dest.name}
            manifest["stage"] = stage
            manifest["study"] = {
                "projectId": dest_doc["projectId"],
                "surface": dest_doc["surface"],
                "id": dest_doc["id"],
            }
            # Clear stale request binding from the source study so it can attach cleanly to the new study.
            manifest.pop("studyRequest", None)
            manifest.pop("studyRequestCounts", None)
            manifest["updatedAt"] = utc_now_iso()
            manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

            append_log(
                src_study_d,
                "footage_moved_out",
                clip=dest.name,
                to=dest_ref,
                reason=reason_clean or None,
                by=by or None,
            )
            append_log(
                dest_study_d,
                "footage_moved_in",
                clip=dest.name,
                **{"from": src_ref},
                reason=reason_clean or None,
                by=by or None,
            )
            append_log(
                dest,
                "moved_between_studies",
                **{"from": src_ref},
                to=dest_ref,
                reason=reason_clean or None,
                by=by or None,
            )
            ensure_start(dest_study_d)
            refresh_study(self.root, src_study_d)
            self._changed(dest, stage)
            return {
                "summary": self._summarize_dir(stage, dest),
                "from": src_ref,
                "to": dest_ref,
            }

    def delete_dataset(self, dataset_id: str) -> bool:
        with self._lock:
            found = self.find_dataset(dataset_id)
            if not found:
                return False
            _, d = found
            in_study = study_of_clip(d, self.root)
            shutil.rmtree(d)
            if in_study:
                append_log(d.parent.parent, "footage_removed", clip=d.name)
                refresh_study(self.root, d.parent.parent)
            return True

    def promote_to_verified(self, dataset_id: str, *, force: bool = False) -> dict[str, Any]:
        with self._lock:
            found = self.find_dataset(dataset_id)
            if not found:
                return {"ok": False, "error": f"Dataset '{dataset_id}' not found"}
            stage, d = found
            report = evaluate_rubric(
                d,
                schemas_dir=self.schemas_dir,
                require_all_candidates_reviewed=not force,
            )
            if not report["passed"]:
                failed = [c.get("id") for c in report.get("checks") or [] if isinstance(c, dict) and c.get("passed") is False]
                self._changed(d, stage, "promote_refused", failedChecks=", ".join(str(f) for f in failed) or None)
                return {
                    "ok": False,
                    "error": "Quality Rubric Gate failed — review failing checks before promoting to Verified.",
                    "rubricReport": report,
                }
            if stage != "verified":
                d = self.move_stage(dataset_id, "verified")
            self._changed(d, "verified", "promoted_verified", fromStage=stage, score=report["score"])
            return {
                "ok": True,
                "summary": self._summarize_dir("verified", d),
                "rubricReport": report,
            }

    def patch_timeline(
        self,
        dataset_id: str,
        patch: dict[str, Any],
        *,
        regenerate_inspector: bool = True,
    ) -> dict[str, Any]:
        """Apply exact pixel-truth edits to a dataset's timeline and re-derive contiguous segments.

        Supported patch operations:
          - `frameOverrides`: list of `{ inFrame, outFrame, leftPinched?, rightPinched?, state? }`
          - `reviewCandidates`: list of `{ id, reviewed: true, verdict?, note? }` (or `reviewAll: true`)
          - `addEdgeCase`: dict to append to `nuanceAudit.edgeCases[]`
          - `removeEdgeCaseId`: string id to remove from `nuanceAudit.edgeCases[]`
          - `title` / `description` / `tags`: metadata updates
        """
        from .inspector_gen import generate_inspector_html

        with self._lock:
            found = self.find_dataset(dataset_id)
            if not found:
                return {"ok": False, "error": f"Dataset '{dataset_id}' not found"}
            stage, d = found
            tl_path = d / "timeline.json"
            ft_path = d / "frame_times.json"
            if not tl_path.is_file():
                return {"ok": False, "error": "Dataset has no timeline.json yet — run Forge first."}

            tl = json.loads(tl_path.read_text(encoding="utf-8"))
            frame_times = (
                json.loads(ft_path.read_text(encoding="utf-8")) if ft_path.is_file() else []
            )
            times_by_f = {int(x["frame"]): x for x in frame_times}
            schema_id = str(tl.get("schemaId") or "hand-4state-v1")
            schema = get_schema(schema_id, self.schemas_dir)
            smeta = state_meta_map(schema)
            frames = tl.get("frames") or []
            total_frames = len(frames)

            # Build mutable per-frame map from current frames
            # frames schema: [frame, ptsSec, segIdx, leftPinched, rightPinched, lPr, rPr, lCx, rCx]
            seg_by_idx = {int(s["index"]): s for s in (tl.get("segments") or [])}
            per_frame: list[dict[str, Any]] = []
            for row in frames:
                fn = int(row[0])
                seg = seg_by_idx.get(int(row[2])) or {}
                per_frame.append(
                    {
                        "frame": fn,
                        "pts": float(row[1]),
                        "lp": bool(row[3]),
                        "rp": bool(row[4]),
                        "state": str(seg.get("state") or derive_hand4_state(bool(row[3]), bool(row[4]))),
                        "lpr": row[5] if len(row) > 5 else None,
                        "rpr": row[6] if len(row) > 6 else None,
                        "lcx": row[7] if len(row) > 7 else None,
                        "rcx": row[8] if len(row) > 8 else None,
                    }
                )

            # Apply frameOverrides
            overrides = patch.get("frameOverrides") or []
            for ov in overrides:
                a = max(1, int(ov.get("inFrame", 1)))
                b = min(total_frames, int(ov.get("outFrame", a)))
                for f in range(a, b + 1):
                    pf = per_frame[f - 1]
                    if "leftPinched" in ov and ov["leftPinched"] is not None:
                        pf["lp"] = bool(ov["leftPinched"])
                    if "rightPinched" in ov and ov["rightPinched"] is not None:
                        pf["rp"] = bool(ov["rightPinched"])
                    if schema_id == "hand-4state-v1":
                        explicit_st = ov.get("state")
                        if explicit_st == "rest":
                            pf["lp"] = False
                            pf["rp"] = False
                            pf["state"] = "rest"
                        elif explicit_st == "palm":
                            pf["lp"] = False
                            pf["rp"] = False
                            pf["state"] = "palm"
                        else:
                            palm_raised = pf["state"] != "rest" or pf["lp"] or pf["rp"]
                            pf["state"] = derive_hand4_state(pf["lp"], pf["rp"], palm_raised)
                    elif isinstance(ov.get("state"), str):
                        pf["state"] = ov["state"]

            # Re-derive contiguous segments cleanly
            if overrides:
                runs: list[tuple[str, bool, bool, int, int]] = []
                cur = (per_frame[0]["state"], per_frame[0]["lp"], per_frame[0]["rp"])
                start = 1
                for pf in per_frame[1:]:
                    nxt = (pf["state"], pf["lp"], pf["rp"])
                    if nxt != cur:
                        runs.append((cur[0], cur[1], cur[2], start, pf["frame"] - 1))
                        cur = nxt
                        start = pf["frame"]
                runs.append((cur[0], cur[1], cur[2], start, total_frames))

                # Preserve existing descriptions/notes where ranges still match
                old_by_range = {
                    (int(s["inFrame"]), int(s["outFrame"]), s["state"]): s
                    for s in (tl.get("segments") or [])
                }
                skew_max = int((schema.get("thresholds") or {}).get("skewMaxFrames", 2))
                new_segs: list[dict[str, Any]] = []
                frame_to_seg: dict[int, int] = {}
                for idx, (st, lp, rp, a, b) in enumerate(runs, 1):
                    fc = b - a + 1
                    in_t = times_by_f[a]["t"] if a in times_by_f else per_frame[a - 1]["pts"]
                    out_t_start = times_by_f[b]["t"] if b in times_by_f else per_frame[b - 1]["pts"]
                    out_dur = times_by_f[b]["dur"] if b in times_by_f else (1.0 / 30.0)
                    out_t_end = round(out_t_start + out_dur, 6)
                    dur_s = round(max(0.0, out_t_end - in_t), 6)
                    mid_f = (a + b) // 2

                    prev_seg = old_by_range.get((a, b, st))
                    is_skew = st == "pinch" and fc <= skew_max
                    meta_st = smeta.get(st) or {"label": st, "action": st}
                    lprs = [per_frame[f - 1]["lpr"] for f in range(a, b + 1) if per_frame[f - 1]["lpr"] is not None]
                    rprs = [per_frame[f - 1]["rpr"] for f in range(a, b + 1) if per_frame[f - 1]["rpr"] is not None]

                    default_hands = (
                        "Both hands"
                        if (lp and rp)
                        else (
                            "Screen-left (user right)"
                            if lp
                            else ("Screen-right (user left)" if rp else ("No raised palm" if st == "rest" else "Open palm(s)"))
                        )
                    )
                    default_motion = (
                        f"Staggered double-pinch skew ({fc}f)"
                        if is_skew
                        else (prev_seg.get("motionDetail") if prev_seg else meta_st["label"])
                    )
                    seg_doc = {
                        "index": idx,
                        "id": f"SEG-{idx:02d}",
                        "state": st,
                        "label": meta_st["label"],
                        "action": meta_st["action"],
                        "intentRole": "transition_skew" if is_skew else "primary",
                        "leftPinched": lp,
                        "rightPinched": rp,
                        "inFrame": a,
                        "outFrame": b,
                        "frameCount": fc,
                        "inSec": round(in_t, 4),
                        "outSec": round(out_t_end, 4),
                        "outFramePtsSec": round(out_t_start, 4),
                        "durationSec": round(dur_s, 4),
                        "inTimecode": fmt_tc(in_t),
                        "outTimecode": fmt_tc(out_t_end),
                        "inImage": f"frames/frame_{a:04d}.jpg",
                        "midImage": f"frames/frame_{mid_f:04d}.jpg",
                        "outImage": f"frames/frame_{b:04d}.jpg",
                        "inThumb": f"thumbs/frame_{a:04d}.jpg",
                        "outThumb": f"thumbs/frame_{b:04d}.jpg",
                        "activeHands": prev_seg.get("activeHands") if prev_seg else default_hands,
                        "motionDetail": default_motion,
                        "validationNote": (
                            prev_seg.get("validationNote")
                            if prev_seg
                            else "Pixel-audited boundary edit"
                        ),
                        "visionMetrics": {
                            "leftPinchRatioMin": round(min(lprs), 3) if lprs else None,
                            "leftPinchRatioMedian": round(statistics.median(lprs), 3) if lprs else None,
                            "rightPinchRatioMin": round(min(rprs), 3) if rprs else None,
                            "rightPinchRatioMedian": round(statistics.median(rprs), 3) if rprs else None,
                        },
                    }
                    new_segs.append(seg_doc)
                    for f in range(a, b + 1):
                        frame_to_seg[f] = idx

                # Recompute per-hand contact intervals
                def _extract_intervals(key: str) -> list[list[int]]:
                    out_iv: list[list[int]] = []
                    in_iv = False
                    s_f = 1
                    for pf in per_frame:
                        v = bool(pf[key])
                        if v and not in_iv:
                            in_iv = True
                            s_f = pf["frame"]
                        elif not v and in_iv:
                            in_iv = False
                            out_iv.append([s_f, pf["frame"] - 1])
                    if in_iv:
                        out_iv.append([s_f, total_frames])
                    return out_iv

                tl["handContactChannels"] = {
                    "screenLeftUserRight": _extract_intervals("lp"),
                    "screenRightUserLeft": _extract_intervals("rp"),
                }
                tl["segments"] = new_segs
                tl["frames"] = [
                    [
                        pf["frame"],
                        round(pf["pts"], 4),
                        frame_to_seg[pf["frame"]],
                        1 if pf["lp"] else 0,
                        1 if pf["rp"] else 0,
                        pf["lpr"],
                        pf["rpr"],
                        pf["lcx"],
                        pf["rcx"],
                    ]
                    for pf in per_frame
                ]

                by_state: dict[str, Any] = {}
                for st_def in schema.get("states", []):
                    st_k = st_def["state"]
                    matching = [s for s in new_segs if s["state"] == st_k]
                    prim = [s for s in matching if s["intentRole"] == "primary"]
                    sk = [s for s in matching if s["intentRole"] == "transition_skew"]
                    fr = sum(s["frameCount"] for s in matching)
                    dur = round(sum(s["durationSec"] for s in matching), 4)
                    by_state[st_k] = {
                        "label": st_def["label"],
                        "action": st_def["action"],
                        "segments": len(matching),
                        "primarySegments": len(prim),
                        "skewSegments": len(sk),
                        "frames": fr,
                        "durationSec": dur,
                        "percent": round(100.0 * fr / max(1, total_frames), 2),
                    }
                tl["summary"] = {
                    "segmentCount": len(new_segs),
                    "primarySegmentCount": sum(1 for s in new_segs if s["intentRole"] == "primary"),
                    "skewSegmentCount": sum(1 for s in new_segs if s["intentRole"] == "transition_skew"),
                    "coverage": {
                        "firstFrame": 1,
                        "lastFrame": total_frames,
                        "totalFramesCovered": total_frames,
                        "gaps": 0,
                        "overlaps": 0,
                    },
                    "byState": by_state,
                }

            # Apply nuanceAudit edge-case additions/removals
            na = tl.setdefault("nuanceAudit", {"auditPass": "Interactive Pixel Audit", "edgeCases": [], "calibrationInsights": []})
            edge_cases: list[dict[str, Any]] = list(na.get("edgeCases") or [])
            if isinstance(patch.get("addEdgeCase"), dict):
                ec = dict(patch["addEdgeCase"])
                ec.setdefault("id", f"EC-{len(edge_cases) + 1:02d}")
                edge_cases.append(ec)
            if isinstance(patch.get("removeEdgeCaseId"), str):
                rem_id = patch["removeEdgeCaseId"]
                edge_cases = [e for e in edge_cases if e.get("id") != rem_id]
            na["edgeCases"] = edge_cases

            # Apply candidate review sign-offs
            cand_path = d / "audit" / "candidates.json"
            if cand_path.is_file() and (patch.get("reviewCandidates") or patch.get("reviewAll")):
                cand_doc = json.loads(cand_path.read_text(encoding="utf-8"))
                items = cand_doc.get("items") or []
                if patch.get("reviewAll"):
                    for it in items:
                        it["reviewed"] = True
                        it.setdefault("verdict", "confirmed")
                        it["reviewedAt"] = utc_now_iso()
                for rc in patch.get("reviewCandidates") or []:
                    rid = rc.get("id")
                    for it in items:
                        if it.get("id") == rid:
                            it["reviewed"] = bool(rc.get("reviewed", True))
                            if "verdict" in rc:
                                it["verdict"] = rc["verdict"]
                            if "note" in rc:
                                it["note"] = rc["note"]
                            it["reviewedAt"] = utc_now_iso()
                cand_path.write_text(json.dumps(cand_doc, indent=2), encoding="utf-8")

            # Metadata updates & revision bump
            manifest_path = d / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {"id": d.name, "stage": stage}
            if isinstance(patch.get("title"), str) and patch["title"].strip():
                manifest["title"] = patch["title"].strip()
                tl["title"] = manifest["title"]
            if isinstance(patch.get("description"), str):
                manifest["description"] = patch["description"].strip()
            if isinstance(patch.get("tags"), list):
                manifest["tags"] = [str(t).strip() for t in patch["tags"] if str(t).strip()]
            if stage == "verified" and (overrides or patch.get("addEdgeCase") or patch.get("removeEdgeCaseId")):
                manifest["revision"] = int(manifest.get("revision") or 1) + 1
                with (d / "audit" / "changelog.jsonl").open("a", encoding="utf-8") as logf:
                    logf.write(
                        json.dumps(
                            {
                                "at": utc_now_iso(),
                                "event": "timeline_patched",
                                "revision": manifest["revision"],
                                "overrideCount": len(overrides),
                            }
                        )
                        + "\n"
                    )
            manifest["updatedAt"] = utc_now_iso()
            manifest["segmentCount"] = len(tl.get("segments") or [])
            manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

            tl_path.write_text(json.dumps(tl, indent=2), encoding="utf-8")
            if regenerate_inspector:
                generate_inspector_html(d)
            rubric = evaluate_rubric(d, schemas_dir=self.schemas_dir)
            self._changed(d, stage)
            return {
                "ok": True,
                "summary": self._summarize_dir(stage, d),
                "timeline": tl,
                "rubricReport": rubric,
            }

    def get_context(self, dataset_id: str) -> dict[str, Any]:
        found = self.find_dataset(dataset_id)
        if not found:
            return {"ok": False, "error": f"Dataset '{dataset_id}' not found"}
        return {"ok": True, "datasetId": dataset_id, "context": clip_context(found[1])}

    def set_context(self, dataset_id: str, patch: dict[str, Any], *, by: str = "") -> dict[str, Any]:
        """The person's own words about a recording: what they were trying to do, what felt wrong."""
        if not isinstance(patch, dict) or not any(k in patch for k in CLIP_FIELDS):
            return {"ok": False, "error": f"Send one or more of: {', '.join(CLIP_FIELDS)}"}
        with self._lock:
            found = self.find_dataset(dataset_id)
            if not found:
                return {"ok": False, "error": f"Dataset '{dataset_id}' not found"}
            stage, d = found
            ctx = save_clip_context(d, patch, by=by)
            self._changed(d, stage)
            return {"ok": True, "datasetId": dataset_id, "context": ctx}

    def update_meta(self, dataset_id: str, patch: dict[str, Any]) -> dict[str, Any]:
        """Update dataset metadata (`title`, `description`, `tags`, `datasetSplit`, `evalDefaults`)."""
        with self._lock:
            found = self.find_dataset(dataset_id)
            if not found:
                return {"ok": False, "error": f"Dataset '{dataset_id}' not found"}
            stage, d = found
            manifest_path = d / "manifest.json"
            manifest = (
                json.loads(manifest_path.read_text(encoding="utf-8"))
                if manifest_path.is_file()
                else {"id": d.name, "stage": stage}
            )
            if isinstance(patch.get("title"), str) and patch["title"].strip():
                manifest["title"] = patch["title"].strip()
            if isinstance(patch.get("description"), str):
                manifest["description"] = patch["description"].strip()
            if isinstance(patch.get("tags"), list):
                manifest["tags"] = [str(t).strip() for t in patch["tags"] if str(t).strip()]
            if isinstance(patch.get("datasetSplit"), str):
                sp = patch["datasetSplit"].strip().lower()
                if sp not in ("train", "holdout"):
                    return {"ok": False, "error": "datasetSplit must be 'train' or 'holdout'"}
                manifest["datasetSplit"] = sp
            if isinstance(patch.get("evalDefaults"), dict):
                cur_ed = dict(manifest.get("evalDefaults") or {})
                ed = patch["evalDefaults"]
                if "mirror" in ed:
                    cur_ed["mirror"] = 0 if int(ed["mirror"]) == 0 else 1
                if "scenarioTag" in ed:
                    tag = str(ed["scenarioTag"] or "").strip()
                    cur_ed["scenarioTag"] = tag or None
                manifest["evalDefaults"] = cur_ed
            manifest["updatedAt"] = utc_now_iso()
            manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
            changed = ", ".join(k for k in ("title", "description", "tags", "datasetSplit", "evalDefaults") if k in patch)
            self._changed(d, stage, "meta_changed", fields=changed or None, evalDefaults=json.dumps(manifest.get("evalDefaults")) if "evalDefaults" in patch else None)
            return {"ok": True, "summary": self._summarize_dir(stage, d)}

    def save_events(self, dataset_id: str, events_doc: dict[str, Any]) -> dict[str, Any]:
        """Save or confirm `events.json` (lightweight start/end event windows for new clips)."""
        with self._lock:
            found = self.find_dataset(dataset_id)
            if not found:
                return {"ok": False, "error": f"Dataset '{dataset_id}' not found"}
            stage, d = found
            if not isinstance(events_doc, dict) or not isinstance(events_doc.get("windows"), list):
                return {"ok": False, "error": "events_doc must contain a 'windows' array"}
            doc = dict(events_doc)
            doc.setdefault("schemaVersion", "1.0")
            doc.setdefault("labelMode", "event_windows")
            # Re-saving identical labels keeps identical bytes (and fingerprint), so results scored
            # against them aren't marked superseded for nothing.
            prev = _json_or_none(d / "events.json")
            strip = lambda x: {k: v for k, v in x.items() if k != "updatedAt"}  # noqa: E731
            if isinstance(prev, dict) and prev.get("updatedAt") and strip(prev) == strip(doc):
                doc["updatedAt"] = prev["updatedAt"]
            else:
                doc["updatedAt"] = utc_now_iso()
            (d / "events.json").write_text(json.dumps(doc, indent=2, sort_keys=True), encoding="utf-8")

            manifest_path = d / "manifest.json"
            manifest = (
                json.loads(manifest_path.read_text(encoding="utf-8"))
                if manifest_path.is_file()
                else {"id": d.name, "stage": stage}
            )
            manifest["labelMode"] = "event_windows"
            if isinstance(doc.get("durationSec"), (int, float)) and doc["durationSec"] > 0:
                manifest["durationSec"] = round(float(doc["durationSec"]), 4)
            manifest["updatedAt"] = utc_now_iso()
            manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

            # Lock the exact bytes a person confirmed; any later edit shows up as INVALID until re-confirmed.
            lock_path = d / "audit" / "labels_lock.json"
            was_locked = lock_path.is_file()
            if events_confirmed_by_person(doc):
                reviewers = sorted(
                    {str(w.get("confirmedBy") or doc.get("confirmedBy") or "").strip() for w in doc["windows"] if isinstance(w, dict)}
                )
                lock_path.parent.mkdir(parents=True, exist_ok=True)
                lock_path.write_text(
                    json.dumps(
                        {
                            "file": "events.json",
                            "labelsSha256": sha256_full(d / "events.json"),
                            "lockedAt": utc_now_iso(),
                            "lockedBy": [r for r in reviewers if r],
                            "goldBy": events_gold_by(doc),
                            "delegatedBy": doc.get("delegatedBy") or None,
                        },
                        indent=2,
                    ),
                    encoding="utf-8",
                )
            elif lock_path.is_file():
                lock_path.unlink()
            rubric = evaluate_rubric(d, schemas_dir=self.schemas_dir)
            wins = [w for w in doc["windows"] if isinstance(w, dict)]
            confirmed = events_confirmed_by_person(doc)
            self._changed(
                d,
                stage,
                "labels_locked" if confirmed else ("labels_unlocked" if was_locked else "labels_saved"),
                windows=len(wins),
                confirmed=sum(1 for w in wins if w.get("confirmed")),
                by=str(doc.get("confirmedBy") or "") or None,
                draftedFrom=", ".join(str(x) for x in (doc.get("draftedFrom") if isinstance(doc.get("draftedFrom"), list) else [doc.get("draftedFrom")] if doc.get("draftedFrom") else [])) or None,
                labelsSha256=sha256_full(d / "events.json"),
            )
            return {
                "ok": True,
                "summary": self._summarize_dir(stage, d),
                "events": doc,
                "rubricReport": rubric,
            }

    def seed_from_reference_dir(
        self,
        ref_dir: Path,
        *,
        dataset_id: str = "telescope-hand-gestures-01",
        title: str = "IMG_7850 — Hand Gestures Golden Benchmark #1",
        symlink_frames: bool = False,
    ) -> dict[str, Any]:
        """Non-destructively import a pre-validated external reference directory
        (such as `/Users/willpulier/Desktop/telescopemotorref`) directly into `verified/`.
        """
        from .inspector_gen import generate_inspector_html

        ref_dir = Path(ref_dir).expanduser().resolve()
        gt_path = ref_dir / "gesture_timeline.json"
        if not gt_path.is_file():
            raise FileNotFoundError(f"Expected gesture_timeline.json in {ref_dir}")

        with self._lock:
            cid = validate_dataset_id(dataset_id)
            existing = self.find_dataset(cid)
            if existing is not None:
                return {"ok": True, "alreadySeeded": True, "summary": self._summarize_dir(existing[0], existing[1])}

            dest = self.root / "verified" / cid
            dest.mkdir(parents=True, exist_ok=True)
            (dest / "frames").mkdir(exist_ok=True)
            (dest / "thumbs").mkdir(exist_ok=True)
            (dest / "audit").mkdir(exist_ok=True)
            (dest / "evals").mkdir(exist_ok=True)

            raw_src = ref_dir / "IMG_7850.mov"
            if raw_src.is_file():
                shutil.copy2(raw_src, dest / "raw.mov")

            frames_src = ref_dir / "IMG_7850_frames"
            pb_src = frames_src / "_playback.mp4"
            if pb_src.is_file():
                shutil.copy2(pb_src, dest / "playback.mp4")

            # Copy (or symlink) 1:1 frames & thumbs cleanly into standard layout
            for p in sorted(frames_src.glob("frame_*.jpg")):
                dst_p = dest / "frames" / p.name
                if symlink_frames:
                    os.symlink(p, dst_p)
                else:
                    shutil.copy2(p, dst_p)
            thumbs_src = frames_src / "thumbs"
            if thumbs_src.is_dir():
                for p in sorted(thumbs_src.glob("frame_*.jpg")):
                    dst_p = dest / "thumbs" / p.name
                    if symlink_frames:
                        os.symlink(p, dst_p)
                    else:
                        shutil.copy2(p, dst_p)

            gt = json.loads(gt_path.read_text(encoding="utf-8"))
            # Rewrite image paths cleanly to canonical vault-relative `frames/` and `thumbs/`
            sv = dict(gt.get("sourceVideo") or {})
            sv["originalFile"] = "raw.mov"
            sv["webPlaybackFile"] = "playback.mp4"
            sv["framesDir"] = "frames"
            sv["thumbsDir"] = "thumbs"
            sv["frameFilenamePattern"] = "frames/frame_%04d.jpg"
            gt["sourceVideo"] = sv
            gt["schemaVersion"] = "2.0"
            gt["schemaId"] = "hand-4state-v1"
            gt["title"] = title

            for seg in gt.get("segments") or []:
                for k in ("inImage", "midImage", "outImage"):
                    if isinstance(seg.get(k), str):
                        seg[k] = seg[k].replace("IMG_7850_frames/", "frames/")
                for k in ("inThumb", "outThumb"):
                    if isinstance(seg.get(k), str):
                        seg[k] = seg[k].replace("IMG_7850_frames/thumbs/", "thumbs/")

            # Reconstruct exact frame_times.json from frames[] pts
            frames_rows = gt.get("frames") or []
            total_dur = float(sv.get("durationSec") or 56.8133)
            ft_list = []
            for i, row in enumerate(frames_rows):
                t0 = float(row[1])
                t1 = float(frames_rows[i + 1][1]) if i + 1 < len(frames_rows) else total_dur
                ft_list.append({"frame": int(row[0]), "t": round(t0, 6), "dur": round(max(0.001, t1 - t0), 6)})
            (dest / "frame_times.json").write_text(json.dumps(ft_list, indent=2), encoding="utf-8")
            (dest / "timeline.json").write_text(json.dumps(gt, indent=2), encoding="utf-8")

            # Mark pre-validated nuance edge cases as reviewed candidates for full auditability
            cand_items = []
            for ec in (gt.get("nuanceAudit") or {}).get("edgeCases") or []:
                cand_items.append(
                    {
                        "id": ec["id"],
                        "category": ec["category"],
                        "frame": ec["frame"],
                        "endFrame": ec.get("endFrame", ec["frame"]),
                        "hand": ec.get("hand"),
                        "visionPinchRatio": ec.get("visionPinchRatio"),
                        "title": ec["title"],
                        "detail": ec["detail"],
                        "reviewed": True,
                        "verdict": "verified_3.5x",
                        "reviewedAt": utc_now_iso(),
                    }
                )
            (dest / "audit" / "candidates.json").write_text(
                json.dumps({"items": cand_items, "auditedAt": utc_now_iso()}, indent=2),
                encoding="utf-8",
            )

            now_iso = utc_now_iso()
            manifest = {
                "id": cid,
                "stage": "verified",
                "title": title,
                "description": (
                    "3.5x super-microscope pixel-validated 4-state hand gesture reference benchmark "
                    "(1,704 exact 29.97fps frames, 43 contiguous segments: 37 primary + 6 staggered skew edges, "
                    "10 excluded near-contact frames, 3 soft-palm zones, 3 flat-pad exceptions)."
                ),
                "schemaId": "hand-4state-v1",
                "sourceOrigin": "reference-import",
                "tags": ["hands", "golden-benchmark", "4-state", "soft-palm", "3.5x-verified"],
                "revision": 1,
                "totalFrames": len(frames_rows),
                "durationSec": round(total_dur, 4),
                "fps": float(sv.get("effectiveFps") or 29.993),
                "segmentCount": len(gt.get("segments") or []),
                "rawSha256": sha256_file(dest / "raw.mov") if (dest / "raw.mov").is_file() else "",
                "hasOverlay": False,
                "hasLiveTrace": False,
                "createdAt": now_iso,
                "updatedAt": now_iso,
            }
            (dest / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

            generate_inspector_html(dest)
            rubric = evaluate_rubric(dest, schemas_dir=self.schemas_dir)
            return {
                "ok": True,
                "alreadySeeded": False,
                "summary": self._summarize_dir("verified", dest),
                "rubricReport": rubric,
            }
