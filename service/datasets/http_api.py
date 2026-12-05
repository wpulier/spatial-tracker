"""HTTP + Range Streaming + Async Forge Job Controller for `/api/datasets/*` on `:8770`.

Kept completely decoupled from `server.py` so `server.py` only delegates `/api/datasets*`
paths here with ~15 lines of glue and zero bloat.
"""
from __future__ import annotations

from email.parser import BytesParser
from email.policy import default as email_default_policy
from http import HTTPStatus
import json
import mimetypes
from pathlib import Path
import re
import subprocess
import threading
import time
from typing import Any, Callable
import urllib.parse

from .evaluator import run_and_save_eval
from .forge import forge_dataset
from .schemas import list_schemas
from .spotcheck_cli import build_spotcheck_sample, render_spotcheck_html, score_spotcheck_answers
from .box_label_page import render_box_label_page
from .clip_status import read_json
from .context import clip_context, study_context
from .frame_annotations import assist_keyframe_boxes, load_boxes, save_boxes
from .label_page import render_label_page
from .prepare import prepare_frames
from .runs import add_run, check_tape_parity, list_runs, score_all_runs, score_run, valid_run_id
from .scenario_defaults import current_defaults, describe, promote_into, valid_target
from .studies import (
    add_request,
    exclude_from_request,
    edit_request,
    save_feel,
    win_feedback,
    confirm_win,
    save_win,
    attach_to_request,
    append_log,
    close_request,
    create_study,
    list_studies,
    load_study,
    log_experiment,
    log_insight,
    log_withdrawal,
    update_study_definition,
    projects_root,
    read_log,
    slug,
    study_dir,
    study_of_clip,
    withdrawal_of,
    study_record,
)
from .study_pages import (
    _redact_clip,
    clip_nav,
    _redact_study,
    build_clip_page,
    refresh_study,
    render_surface_page,
)
from .vault import DatasetVault, utc_now_iso

MAX_INGEST_BYTES = 1024 * 1024 * 1024  # 1 GB cap: raw + overlay + screen videos of a several-minute take
RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


def _probe_hub_git_identity() -> dict[str, Any]:
    """The tracker code this hub is running, stamped onto every live recording at ingest."""
    repo = Path(__file__).resolve().parents[2]

    def _git(*args: str) -> str | None:
        try:
            r = subprocess.run(["git", *args], cwd=str(repo), capture_output=True, text=True, timeout=2, check=False)
            return r.stdout.strip() if r.returncode == 0 else None
        except Exception:
            return None

    commit = _git("rev-parse", "HEAD")
    status = _git("status", "--porcelain")
    return {"gitCommit": commit[:12] if commit else None, "gitDirty": bool(status) if status is not None else None}


def _probe_duration(video: Path) -> float | None:
    """Container duration in seconds via ffprobe (browser WebM recordings often report none)."""
    import shutil

    probe = shutil.which("ffprobe")
    if not probe or not video.is_file():
        return None
    try:
        out = subprocess.run(
            [probe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(video)],
            capture_output=True, text=True, timeout=15,
        ).stdout.strip()
        val = float(out)
        return val if val > 0 else None
    except (ValueError, subprocess.SubprocessError, OSError):
        return None


def parse_multipart_form(content_type: str, body: bytes) -> dict[str, tuple[str | None, bytes]]:
    """Stdlib Python 3.11–3.13+ multipart/form-data parser (no deprecated `cgi`)."""
    header = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin-1")
    msg = BytesParser(policy=email_default_policy).parsebytes(header + body)
    out: dict[str, tuple[str | None, bytes]] = {}
    if not msg.is_multipart():
        return out
    for part in msg.iter_parts():
        cd = part.get("Content-Disposition") or ""
        m_name = re.search(r'name="([^"]+)"', cd)
        if not m_name:
            continue
        field_name = m_name.group(1)
        filename = part.get_filename()
        payload = part.get_payload(decode=True) or b""
        out[field_name] = (filename, payload)
    return out


class DatasetHttpApi:
    """Delegates all `/api/datasets*` GET/POST/DELETE requests for the :8770 Hub."""

    def __init__(
        self,
        vault: DatasetVault | None = None,
        *,
        broadcast_event: Callable[[str, dict[str, Any]], None] | None = None,
        log_event: Callable[[str, str, str, str], None] | None = None,
        defaults_store: Any = None,
    ) -> None:
        self.vault = vault or DatasetVault()
        # The hub's saved defaults (engine_router): Gym studies promote into them.
        self._defaults = defaults_store
        self._broadcast = broadcast_event
        self._log = log_event
        self._jobs_lock = threading.Lock()
        self._jobs: dict[str, dict[str, Any]] = {}
        self._hub_identity = _probe_hub_git_identity()
        self._scoring: dict[str, str] = {}
        self._scoring_lock = threading.Lock()
        # Gold locked or promoted: score every run on that clip in the background (node, outside the vault lock).
        self.vault.gold_listeners.append(lambda d, stage: self._schedule_scoring(d, stage))
        # A recording landed: prove its engine tape replays to its live trace byte for byte (replay = live).
        self.vault.recording_listeners.append(lambda d, stage: self._schedule_parity(d, stage))

    def _emit_event(self, event: str, payload: dict[str, Any]) -> None:
        if self._broadcast is not None:
            try:
                self._broadcast(event, payload)
            except Exception:
                pass

    def _emit_log(self, level: str, event: str, message: str) -> None:
        if self._log is not None:
            try:
                self._log(level, "datasets", event, message)
            except Exception:
                pass

    def get_jobs_snapshot(self) -> dict[str, dict[str, Any]]:
        with self._jobs_lock:
            return {k: dict(v) for k, v in self._jobs.items()}

    def _start_forge_job(self, dataset_id: str, schema_id: str | None = None, sync: bool = False) -> dict[str, Any]:
        found = self.vault.find_dataset(dataset_id)
        if not found:
            return {"ok": False, "error": f"Dataset '{dataset_id}' not found"}

        with self._jobs_lock:
            existing = self._jobs.get(dataset_id)
            if existing and existing.get("status") == "running":
                return {"ok": True, "alreadyRunning": True, "job": dict(existing)}
            job = {
                "datasetId": dataset_id,
                "status": "running",
                "stage": "starting",
                "percent": 2,
                "message": "Queued A-Z Forge pipeline…",
                "startedAt": utc_now_iso(),
                "finishedAt": None,
                "error": None,
            }
            self._jobs[dataset_id] = job

        def _on_progress(stage: str, pct: int, msg: str) -> None:
            with self._jobs_lock:
                j = self._jobs.get(dataset_id)
                if j is not None:
                    j["stage"] = stage
                    j["percent"] = pct
                    j["message"] = msg
                    snap = dict(j)
                else:
                    snap = {"datasetId": dataset_id, "stage": stage, "percent": pct, "message": msg}
            self._emit_event("dataset_forge_progress", snap)

        def _runner() -> dict[str, Any]:
            try:
                res = forge_dataset(self.vault, dataset_id, schema_id=schema_id, progress_cb=_on_progress)
                with self._jobs_lock:
                    j = self._jobs[dataset_id]
                    if res.get("ok"):
                        try:
                            found = self.vault.find_dataset(dataset_id)
                            if found:
                                self.vault._changed(
                                    found[1],
                                    found[0],
                                    "forged",
                                    note="timeline.json drafted by the model oracle; model labels until a person spot-checks them",
                                )
                        except Exception:
                            pass
                        j["status"] = "done"
                        j["stage"] = "done"
                        j["percent"] = 100
                        j["message"] = f"Forged {res['summary']['totalFrames']}f in {res['elapsedSec']}s"
                        j["finishedAt"] = utc_now_iso()
                    else:
                        j["status"] = "error"
                        j["error"] = res.get("error") or "Forge failed"
                        j["finishedAt"] = utc_now_iso()
                    snap = dict(j)
                self._emit_event("dataset_forge_progress", snap)
                self._emit_event("datasets_updated", {"datasetId": dataset_id, "action": "forged"})
                self._emit_log("info", "forge_done", f"Forged dataset '{dataset_id}' ({snap['status']})")
                return res
            except Exception as exc:
                with self._jobs_lock:
                    j = self._jobs[dataset_id]
                    j["status"] = "error"
                    j["error"] = f"{type(exc).__name__}: {exc}"
                    j["finishedAt"] = utc_now_iso()
                    snap = dict(j)
                self._emit_event("dataset_forge_progress", snap)
                self._emit_log("error", "forge_error", f"Forge failed for '{dataset_id}': {exc}")
                return {"ok": False, "error": str(exc)}

        if sync:
            return _runner()

        t = threading.Thread(target=_runner, name=f"dataset-forge-{dataset_id[:20]}", daemon=True)
        t.start()
        return {"ok": True, "started": True, "job": self.get_jobs_snapshot()[dataset_id]}

    def _serve_file_with_range(self, handler: Any, file_path: Path) -> None:
        if not file_path.is_file():
            handler._send_json({"ok": False, "error": "File not found"}, HTTPStatus.NOT_FOUND)
            return
        size = file_path.stat().st_size
        ctype, _ = mimetypes.guess_type(str(file_path))
        if not ctype:
            ext = file_path.suffix.lower()
            ctype = {
                ".mp4": "video/mp4",
                ".webm": "video/webm",
                ".mov": "video/quicktime",
                ".jsonl": "application/x-ndjson; charset=utf-8",
                ".json": "application/json; charset=utf-8",
                ".jpg": "image/jpeg",
                ".jpeg": "image/jpeg",
                ".png": "image/png",
                ".html": "text/html; charset=utf-8",
                ".md": "text/markdown; charset=utf-8",
            }.get(ext, "application/octet-stream")

        range_hdr = (handler.headers.get("Range") or "").strip()
        start = 0
        end = max(0, size - 1)
        is_partial = False
        if range_hdr and size > 0:
            m = RANGE_RE.match(range_hdr)
            if not m:
                handler.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                handler._send_cors_pna()
                handler.send_header("Content-Range", f"bytes */{size}")
                handler.send_header("Content-Length", "0")
                handler.end_headers()
                return
            s_str, e_str = m.group(1), m.group(2)
            if s_str and e_str:
                start, end = int(s_str), min(size - 1, int(e_str))
            elif s_str:
                start, end = int(s_str), size - 1
            elif e_str:
                suffix = int(e_str)
                start, end = max(0, size - suffix), size - 1
            if start > end or start >= size:
                handler.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                handler._send_cors_pna()
                handler.send_header("Content-Range", f"bytes */{size}")
                handler.send_header("Content-Length", "0")
                handler.end_headers()
                return
            is_partial = True

        length = (end - start + 1) if size > 0 else 0
        handler.send_response(HTTPStatus.PARTIAL_CONTENT if is_partial else HTTPStatus.OK)
        handler._send_cors_pna()
        handler.send_header("Content-Type", ctype)
        handler.send_header("Accept-Ranges", "bytes")
        handler.send_header("Cache-Control", "no-store")
        if is_partial:
            handler.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        handler.send_header("Content-Length", str(length))
        handler.end_headers()

        if length == 0:
            return
        with file_path.open("rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(262144, remaining))
                if not chunk:
                    break
                handler.wfile.write(chunk)
                remaining -= len(chunk)

    # ── Runs (docs/QA_STUDIES.md): what the app did on a clip, scored against its gold ────────────

    def _score_clip_now(self, d: Path, stage: str, run_id: str | None = None) -> list[dict[str, Any]]:
        results = [score_run(d, run_id, stage)] if run_id else score_all_runs(d, stage)
        graded = ", ".join(f"{r['runId']}={r.get('grade')}" for r in results if r.get("ok"))
        self.vault._changed(d, stage, "runs_scored" if graded else None, grades=graded or None)
        self._emit_event("datasets_updated", {"datasetId": d.name, "action": "runs_scored"})
        return results

    def _schedule_scoring(self, d: Path, stage: str, run_id: str | None = None) -> str:
        key = d.name
        with self._scoring_lock:
            if self._scoring.get(key) == "running" and not run_id:
                return "already scoring"
            self._scoring[key] = "running"

        def work() -> None:
            try:
                self._score_clip_now(d, stage, run_id)
            finally:
                with self._scoring_lock:
                    self._scoring[key] = "done"

        threading.Thread(target=work, name=f"score-runs-{key}", daemon=True).start()
        return "queued"

    def _schedule_parity(self, d: Path, stage: str, run_id: str = "as-recorded") -> str:
        """Check a run's tape in the background (node, outside the vault lock) and log the verdict to the clip."""

        def work() -> None:
            res = check_tape_parity(d, run_id)
            if res.get("status") == "no-tape":
                return
            verdict = str(res.get("status") or "error").upper()
            detail = f"{res.get('rowsIdentical')}/{res.get('rowsFromEngine')} rows" if res.get("rowsFromEngine") else (res.get("error") or "")[-200:]
            self.vault._changed(d, stage, "tape_checked", run=run_id, parity=verdict, detail=detail)
            self._emit_event("datasets_updated", {"datasetId": d.name, "action": "tape_checked", "parity": verdict})
            if verdict != "EXACT":
                self._emit_log("warning", "tape_parity", f"{d.name} {run_id}: replay doesn't match live ({verdict}: {detail})")

        threading.Thread(target=work, name=f"tape-parity-{d.name}", daemon=True).start()
        return "queued"

    def _runs_get(self, handler: Any, stage: str, d: Path) -> None:
        from .clip_status import clip_status

        locked = clip_status(d, stage)["labelsLocked"]
        runs = list_runs(d, stage)
        if not locked:  # blind gold pass: no scores until a person locks the labels
            runs = [{k: r.get(k) for k in ("id", "kind", "label", "approach", "createdAt", "parity")} for r in runs]
        handler._send_json({"ok": True, "labelsLocked": locked, "scoring": self._scoring.get(d.name), "runs": runs})

    def _runs_post(self, handler: Any, stage: str, d: Path, parts: list[str], query: dict[str, list[str]]) -> None:
        from .clip_status import clip_status

        wait = (query.get("wait") or ["0"])[0] in ("1", "true")
        if len(parts) == 3 and parts[2] == "score":
            if not clip_status(d, stage)["labelsLocked"]:
                handler._send_json({"ok": False, "error": "Labels aren't locked yet; runs are scored once a person confirms gold."}, HTTPStatus.CONFLICT)
                return
            if wait:
                handler._send_json({"ok": True, "results": self._score_clip_now(d, stage)})
            else:
                handler._send_json({"ok": True, "scoring": self._schedule_scoring(d, stage)})
            return
        if len(parts) == 4 and parts[3] == "parity":
            # Re-check that a run's engine tape replays to its trace (e.g. after an engine change).
            rid = valid_run_id(parts[2])
            if wait:
                res = check_tape_parity(d, rid)
                self.vault._changed(d, stage, "tape_checked", run=rid, parity=str(res.get("status") or "error").upper())
                handler._send_json({"ok": True, "parity": res})
            else:
                handler._send_json({"ok": True, "parity": self._schedule_parity(d, stage, rid)})
            return
        ctype = (handler.headers.get("Content-Type") or "").lower()
        try:
            if ctype.startswith("multipart/form-data"):
                clen = int(handler.headers.get("Content-Length") or "0")
                if clen <= 0 or clen > MAX_INGEST_BYTES:
                    raise ValueError(f"Invalid upload size ({clen} bytes)")
                fields = parse_multipart_form(handler.headers.get("Content-Type") or "", handler.rfile.read(clen))
                spec = json.loads(fields["run"][1].decode("utf-8", "replace")) if "run" in fields else {}
                trace_text = fields["trace"][1].decode("utf-8", "replace") if "trace" in fields else None
                overlay = (fields["overlay"][0] or "overlay.mp4", fields["overlay"][1]) if "overlay" in fields and fields["overlay"][1] else None
                tape = fields["engine_tape"][1] if "engine_tape" in fields and fields["engine_tape"][1] else None
                doc = add_run(d, spec, trace_text=trace_text, overlay=overlay, tape=tape)
            else:
                clen = int(handler.headers.get("Content-Length") or "0")
                raw_b = handler.rfile.read(min(max(0, clen), 64_000_000)) if clen > 0 else b"{}"
                body = json.loads(raw_b.decode("utf-8", "replace") or "{}")
                doc = add_run(d, body if isinstance(body, dict) else {})
        except (ValueError, KeyError) as exc:
            handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return
        self.vault._changed(d, stage, "run_added", run=doc["id"], kind=doc["kind"], approach=doc.get("approach"))
        if doc.get("tape"):
            self._schedule_parity(d, stage, doc["id"])
        if not clip_status(d, stage)["labelsLocked"]:
            scoring = "waiting for gold labels"
        elif wait:
            self._score_clip_now(d, stage, doc["id"])
            scoring = "scored"
        else:
            scoring = self._schedule_scoring(d, stage, doc["id"])
        handler._send_json({"ok": True, "run": doc, "scoring": scoring}, HTTPStatus.CREATED)

    # ── QA studies (docs/QA_STUDIES.md) ─────────────────────────────────────────────────────────

    def _send_html(self, handler: Any, doc: str, ctype: str = "text/html; charset=utf-8") -> None:
        body = doc.encode("utf-8")
        handler.send_response(HTTPStatus.OK)
        handler._send_cors_pna()
        handler.send_header("Content-Type", ctype)
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Content-Length", str(len(body)))
        handler.end_headers()
        handler.wfile.write(body)

    def _study_loop(self, clip_dir: Path) -> list[dict[str, Any]] | None:
        """The QA loop of the study a recording belongs to, for the bar on its pages."""
        study_d = clip_dir.parent.parent
        if not (study_d / "study.json").is_file():
            return None
        try:
            return study_record(study_d)["loop"]
        except Exception:
            return None

    def _label_page(self, dataset_id: str, stage: str, d: Path) -> str:
        from .clip_status import clip_status

        st = clip_status(d, stage)
        manifest = read_json(d / "manifest.json") or {}
        raw = next((n for n in ("raw.webm", "raw.mp4", "raw.mov", "raw.mkv") if (d / n).is_file()), "raw")
        # playback.mp4 is the same original footage re-encoded so it can be stepped frame by frame.
        video = "playback.mp4" if (d / "playback.mp4").is_file() else raw
        where = study_of_clip(d, self.vault.root)
        study = load_study(d.parent.parent) if where else None
        labels = (study or {}).get("labels") or {}
        kinds = list(labels.get("kinds") or ["select", "dismiss", "negative_select", "negative_dismiss"])
        fps = manifest.get("fps") or None
        meta = read_json(d / "session_meta.json") or {}
        duration = (
            manifest.get("durationSec")
            or _probe_duration(d / video)
            or _probe_duration(d / raw)
            or (float(meta["durationMs"]) / 1000.0 if isinstance(meta.get("durationMs"), (int, float)) and meta["durationMs"] > 0 else None)
        )
        return render_label_page(
            clip_id=dataset_id,
            title=str(manifest.get("title") or dataset_id),
            video_url=f"/api/datasets/{urllib.parse.quote(dataset_id)}/files/{video}",
            raw_file=raw,
            kinds=kinds,
            events_doc=read_json(d / "events.json"),
            how_to=labels.get("howTo") or ((study or {}).get("question") and f"Study question: {study['question']}"),
            expected_counts=manifest.get("studyRequestCounts") if isinstance(manifest.get("studyRequestCounts"), dict) else None,
            notice=(
                "This clip has frame-by-frame labels (timeline.json). Windows confirmed here replace them as gold; "
                "to keep the frame labels, pass the spot-check instead: /api/datasets/" + dataset_id + "/spotcheck"
            )
            if (d / "timeline.json").is_file() and not (d / "events.json").is_file()
            else None,
            status=st["status"],
            reasons=st["reasons"],
            locked=bool(st["labelsLocked"]),
            gold_by=st.get("goldBy"),
            fps=float(fps) if fps else None,
            duration_sec=float(duration) if duration else None,
            context=clip_context(d),
            study=self._label_study_info(study),
            attributes=labels.get("attributes") if isinstance(labels.get("attributes"), dict) else None,
            contiguous=bool(labels.get("contiguous")),
            # Served from <study>/footage/<clip>/label.html, so the bar's links are relative to that folder.
            nav_html=clip_nav(study, d.name, "label", "label.html", str(manifest.get("title") or dataset_id), loop=self._study_loop(d)) if study else None,
        )

    @staticmethod
    def _found(handler: Any, loc: str) -> None:
        handler.send_response(HTTPStatus.FOUND)
        handler._send_cors_pna()
        handler.send_header("Location", loc)
        handler.send_header("Content-Length", "0")
        handler.end_headers()

    def _label_or_spotcheck(self, handler: Any, dataset_id: str, stage: str, d: Path) -> None:
        """The labelling page, or the spot-check for a study that labels frame by frame."""
        where = study_of_clip(d, self.vault.root)
        study = load_study(d.parent.parent) if where else None
        if ((study or {}).get("labels") or {}).get("mode") == "frame_exact":
            # Frame-by-frame gold comes from the blind spot-check, not from windows. It is this clip's labelling page.
            try:
                items = build_spotcheck_sample(d, count=50)
            except FileNotFoundError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return
            title = str(self.vault._summarize_dir(stage, d).get("title") or dataset_id)
            self._send_html(handler, render_spotcheck_html(dataset_id, title, items, nav_html=clip_nav(study, d.name, "label", "label.html", title, loop=self._study_loop(d))))
            return
        self._send_html(handler, self._label_page(dataset_id, stage, d))

    def _sheet(self, handler: Any, dataset_id: str, query: dict[str, list[str]]) -> None:
        """Frames from the original video for drafting and checking a benchmark (service/datasets/frame_sheets.py)."""
        from .frame_sheets import boundary_strips, contact_sheet

        try:
            found = self.vault.find_dataset(dataset_id)
        except ValueError as exc:
            handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return
        if not found:
            handler._send_json({"ok": False, "error": f"Dataset '{dataset_id}' not found"}, HTTPStatus.NOT_FOUND)
            return
        _, d = found

        def num(name: str, default: float) -> float:
            try:
                return float(query.get(name, [default])[0])
            except (TypeError, ValueError):
                return default

        try:
            if "window" in query:
                idx = int(num("window", 1))
                doc = read_json(d / "events.json") or {}
                wins = sorted((w for w in doc.get("windows") or [] if isinstance(w, dict)), key=lambda w: float(w.get("startSec") or 0))
                if not 1 <= idx <= len(wins):
                    handler._send_json({"ok": False, "error": f"No window {idx} (this clip has {len(wins)}; numbered from 1 in time order)"}, HTTPStatus.BAD_REQUEST)
                    return
                res = boundary_strips(d, wins[idx - 1], index=idx, pad=num("pad", 0.5), fps=num("fps", 10.0), width=int(num("width", 200)))
            else:
                duration = _probe_duration(d / "playback.mp4") or next((_probe_duration(d / n) for n in ("raw.mp4", "raw.mov", "raw.webm", "raw.mkv") if (d / n).is_file()), None)
                res = contact_sheet(
                    d, start=num("from", 0.0), end=num("to", duration or 10.0), fps=num("fps", 2.0),
                    cols=int(num("cols", 6)), width=int(num("width", 240)), duration=duration,
                )
        except Exception as exc:  # ffmpeg/PIL trouble: say what happened
            res = {"ok": False, "error": f"Couldn't build the sheet: {exc}"}
        if not res.get("ok"):
            handler._send_json(res, HTTPStatus.BAD_REQUEST)
            return
        if (query.get("format", [""])[0] or "").lower() == "json":
            handler._send_json({"ok": True, "times": res["times"], "source": res["source"]})
            return
        body = res["jpeg"]
        handler.send_response(HTTPStatus.OK)
        handler._send_cors_pna()
        handler.send_header("Content-Type", "image/jpeg")
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Content-Length", str(len(body)))
        handler.end_headers()
        handler.wfile.write(body)

    @staticmethod
    def _label_study_info(study: dict[str, Any] | None) -> dict[str, Any] | None:
        """The study's goal for the labelling page (shown, and fillable there when it's missing)."""
        if not study:
            return None
        sc = study_context(study)
        ref = f"{study['projectId']}/{study['surface']}/{study['id']}"
        return {
            "ref": ref,
            "question": study.get("question"),
            "success": study.get("success"),
            "missing": sc["missing"],
            "ask": sc["ask"],
            "definitionUrl": f"/api/studies/{ref}/definition",
        }

    def _study_from_parts(self, parts: list[str]) -> Path:
        return study_dir(self.vault.root, parts[0], parts[1], parts[2])

    def _get_studies(self, handler: Any, path: str, query: dict[str, list[str]]) -> bool:
        root = self.vault.root
        parts = [urllib.parse.unquote(p) for p in path[len("/api/studies"):].split("/") if p]
        if not parts:
            items = list_studies(root)
            for key in ("projectId", "surface"):
                want = (query.get(key) or [""])[0]
                if want:
                    items = [s for s in items if s[key] == want]
            handler._send_json({"ok": True, "studies": items})
            return True
        try:
            project, surface = slug(parts[0], "projectId"), slug(parts[1] if len(parts) > 1 else "", "surface")
        except ValueError as exc:
            handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return True
        sd = projects_root(root) / project / surface
        rel = parts[2:]
        if any(p in ("", ".", "..") or "\\" in p for p in rel):
            handler._send_json({"ok": False, "error": "Invalid path"}, HTTPStatus.BAD_REQUEST)
            return True
        # Folder URLs need their trailing slash so the pages' relative links resolve.
        is_folder = not rel or (len(rel) == 1 and rel[0] != "index.html") or (len(rel) == 3 and rel[1] == "footage")
        if not path.endswith("/") and is_folder:
            handler.send_response(HTTPStatus.MOVED_PERMANENTLY)
            handler._send_cors_pna()
            handler.send_header("Location", path + "/")
            handler.send_header("Content-Length", "0")
            handler.end_headers()
            return True
        if not rel or rel == ["index.html"]:
            studies = [s for s in list_studies(root) if s["projectId"] == project and s["surface"] == surface]
            self._send_html(handler, render_surface_page(project, surface, studies))
            return True
        d = sd / rel[0]
        if not (d / "study.json").is_file():
            handler._send_json({"ok": False, "error": f"No study {project}/{surface}/{rel[0]}"}, HTTPStatus.NOT_FOUND)
            return True
        tail = rel[1:]
        if tail in ([], ["index.html"], ["README.md"]):
            refresh_study(root, d)  # rebuilt from the files on every view
            name = "README.md" if tail == ["README.md"] else "index.html"
            ctype = "text/markdown; charset=utf-8" if name == "README.md" else "text/html; charset=utf-8"
            self._send_html(handler, (d / name).read_text(encoding="utf-8"), ctype)
            return True
        if tail == ["record.json"]:
            handler._send_json({"ok": True, **_redact_study(study_record(d))})
            return True
        if tail == ["win"]:
            from .win import summary as win_summary

            from .studies import open_win_feedback

            doc = load_study(d) or {}
            handler._send_json({"ok": True, **win_summary(doc.get("win"), doc.get("scorer"), doc.get("feel"), doc.get("question")), "openFeedback": open_win_feedback(doc.get("win"))})
            return True
        if tail == ["defaults"]:
            res = self._study_defaults(d)
            handler._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.CONFLICT)
            return True
        if len(tail) == 3 and tail[0] == "footage" and tail[2] in ("label.html", "label"):
            try:
                found = self.vault.find_dataset(tail[1]) if (d / "footage" / tail[1]).is_dir() else None
            except ValueError:
                found = None
            if not found or found[1].resolve() != (d / "footage" / tail[1]).resolve():
                handler._send_json({"ok": False, "error": "No such recording"}, HTTPStatus.NOT_FOUND)
                return True
            if tail[2] == "label":
                self._found(handler, "label.html")
                return True
            self._label_or_spotcheck(handler, tail[1], found[0], found[1])
            return True
        if len(tail) in (2, 3) and tail[0] == "footage" and (len(tail) == 2 or tail[2] == "clip.html"):
            cd = d / "footage" / tail[1]
            if not cd.is_dir():
                handler._send_json({"ok": False, "error": "No such recording"}, HTTPStatus.NOT_FOUND)
                return True
            self._send_html(handler, build_clip_page(root, cd))
            return True
        target = (d / Path(*tail)).resolve()
        try:
            target.relative_to(d.resolve())
        except ValueError:
            handler._send_json({"ok": False, "error": "Path traversal blocked"}, HTTPStatus.FORBIDDEN)
            return True
        self._serve_file_with_range(handler, target)
        return True

    def _post_studies(self, handler: Any, path: str) -> bool:
        root = self.vault.root
        parts = [urllib.parse.unquote(p) for p in path[len("/api/studies"):].split("/") if p]
        body = handler._read_json_body()
        if not isinstance(body, dict):
            body = {}
        by = str(body.get("by") or "").strip()
        try:
            if not parts:
                doc = create_study(root, body, by=by)
                d = study_dir(root, doc["projectId"], doc["surface"], doc["id"])
                refresh_study(root, d)
                self._emit_event("studies_updated", {"study": f"{doc['projectId']}/{doc['surface']}/{doc['id']}", "action": "created"})
                handler._send_json({"ok": True, "study": doc}, HTTPStatus.CREATED)
                return True
            if len(parts) < 4:
                handler._send_json({"ok": False, "error": "Use /api/studies/<project>/<surface>/<study>/<action>"}, HTTPStatus.BAD_REQUEST)
                return True
            d = self._study_from_parts(parts)
            if load_study(d) is None:
                handler._send_json({"ok": False, "error": "No such study"}, HTTPStatus.NOT_FOUND)
                return True
            action = parts[3]
            result: dict[str, Any]
            if action == "feel" and len(parts) == 4:
                result = {"feel": save_feel(d, body, by=by)}
            elif action == "win" and len(parts) == 5 and parts[4] == "feedback":
                result = {"feedback": win_feedback(d, text=str(body.get("text") or ""), by=by)}
            elif action == "win" and len(parts) == 5 and parts[4] == "lock":
                result = {"win": confirm_win(d, by=by, sha=str(body.get("sha") or ""))}
            elif action == "win" and len(parts) == 4:
                result = {"win": save_win(d, body, by=by)}
            elif action == "win" and len(parts) == 5 and parts[4] == "confirm":
                result = {"win": confirm_win(d, by=str(body.get("by") or ""), sha=str(body.get("sha") or ""))}
            elif action == "requests" and len(parts) == 4:
                result = {"request": add_request(d, body, by=by)}
            elif action == "requests" and len(parts) == 6 and parts[5] == "exclude":
                result = {"request": exclude_from_request(d, parts[4], str(body.get("clipId") or "").strip(), reason=str(body.get("reason") or ""), by=by)}
            elif action == "requests" and len(parts) == 6 and parts[5] == "edit":
                result = {"request": edit_request(d, parts[4], body, by=by)}
            elif action == "requests" and len(parts) == 6 and parts[5] == "attach":
                result = {"request": attach_to_request(d, parts[4], str(body.get("clipId") or "").strip(), by=by)}
            elif action == "requests" and len(parts) == 6 and parts[5] == "close":
                result = {"request": close_request(d, parts[4], by=by, reason=str(body.get("reason") or ""))}
            elif action == "log":
                event = str(body.get("event") or "").strip()
                if event == "experiment":
                    result = {"entry": log_experiment(d, body)}
                elif event == "withdrawal":
                    result = {"entry": log_withdrawal(d, {**body, "by": by or body.get("by")})}
                elif event == "insight":
                    ev = body.get("evidence")
                    result = {
                        "entry": log_insight(
                            d,
                            str(body.get("text") or ""),
                            by=by,
                            evidence=[str(x) for x in ev] if isinstance(ev, list) else None,
                            approach=str(body.get("approach") or "") or None,
                        )
                    }
                elif event == "note":
                    text = str(body.get("text") or "").strip()
                    if not text:
                        raise ValueError("A note needs text")
                    result = {"entry": append_log(d, "note", text=text, by=by or None)}
                else:
                    raise ValueError("event must be 'experiment', 'insight' or 'note'")
            elif action == "definition":
                result = update_study_definition(d, body, by=by)
            elif action == "promote":
                res = self._promote_run(d, str(body.get("runId") or ""), force=bool(body.get("force")), by=by)
                if not res.get("ok"):
                    handler._send_json(res, HTTPStatus.CONFLICT)
                    return True
                result = {k: v for k, v in res.items() if k not in ("ok", "defaults")}
            elif action == "adopt":
                result = {"summary": self.vault.adopt_into_study(str(body.get("clipId") or ""), d, by=by)}
            elif action == "move":
                clip_id = str(body.get("clipId") or "").strip()
                moved = self.vault.move_between_studies(
                    clip_id,
                    d,
                    reason=str(body.get("reason") or ""),
                    by=by,
                )
                req_id = str(body.get("requestId") or "").strip()
                if req_id:
                    moved["request"] = attach_to_request(d, req_id, clip_id, by=by)
                self._emit_event("studies_updated", {"study": moved["from"], "action": "move_out"})
                result = moved
            else:
                handler._send_json({"ok": False, "error": f"Unknown study action '{action}'"}, HTTPStatus.NOT_FOUND)
                return True
        except FileExistsError as exc:
            handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.CONFLICT)
            return True
        except (ValueError, KeyError, FileNotFoundError) as exc:
            handler._send_json({"ok": False, "error": str(exc).strip("'\"")}, HTTPStatus.BAD_REQUEST)
            return True
        refresh_study(root, d)
        self._emit_event("studies_updated", {"study": "/".join(parts[:3]), "action": parts[3]})
        handler._send_json({"ok": True, **result})
        return True

    def _hub_defaults_doc(self) -> dict[str, Any] | None:
        if self._defaults is None:
            return None
        try:
            return (self._defaults.get_defaults() or {}).get("defaults")
        except Exception:
            return None

    def _study_defaults(self, d: Path) -> dict[str, Any]:
        """The study's current defaults: what experiments are compared against and promotions change."""
        doc = load_study(d) or {}
        target = valid_target(doc.get("defaultsTarget"))
        if target is None:
            return {
                "ok": False,
                "error": "This study promotes into its app's own defaults file: pass --goal <app>/qa/<surface>.goal.json.",
            }
        cur = current_defaults(d, self._hub_defaults_doc(), target)
        if not cur["recipe"]:
            return {"ok": False, "error": "No recording in this study has its settings stamped yet (record one from the Gym).", **cur}
        return {"ok": True, **cur}

    def _promote_run(self, d: Path, run_id: str, *, force: bool, by: str) -> dict[str, Any]:
        """Put a winning run's settings into the study's defaults home (Gym studies: the hub's defaults).

        Refuses unless the run won its experiment and the study is a good arena (gold, a goal, a
        baseline), or `force`. Every change must have a home; none is dropped silently.
        """
        doc = load_study(d) or {}
        target = valid_target(doc.get("defaultsTarget"))
        if target is None:
            return {"ok": False, "error": "This study promotes into its app's defaults file: use scripts/study-experiment.mjs --promote-run with --goal."}
        if self._defaults is None:
            return {"ok": False, "error": "This hub can't change defaults."}
        run_id = valid_run_id(run_id)
        run = None
        for cd in sorted((d / "footage").glob("*/runs/" + run_id + "/run.json")):
            run = read_json(cd) or None
            if run:
                break
        recipe = ((run or {}).get("config") or {}).get("recipe")
        if not isinstance(recipe, dict) or not recipe:
            return {"ok": False, "error": f"No run '{run_id}' with settings (a recipe) in this study."}
        log = read_log(d / "log.jsonl")
        entry = next((e for e in reversed(log) if e.get("event") == "experiment" and (e.get("candidate") or {}).get("runId") == run_id), None)
        rec = study_record(d)
        blockers = []
        if not (entry or {}).get("promotable"):
            blockers.append(f"run {run_id} isn't a promotable winner (verdict: {(entry or {}).get('verdict') or 'not logged'})")
        withdrawn = withdrawal_of(entry, log) if entry else None
        if withdrawn:
            blockers.append(f"that result was withdrawn ({withdrawn.get('reason')})")
        # Judged by the win a person confirmed, and the same win still stands.
        cur_win = rec.get("win") or {}
        if cur_win.get("status") != "confirmed" or cur_win.get("openFeedback"):
            blockers.append("the study's measurements (what counts as better) aren't locked, or the person said they aren't what they meant")
        elif not (entry or {}).get("winConfirmed") or (entry or {}).get("winSha") != cur_win.get("sha"):
            blockers.append("this result wasn't judged by the study's current confirmed win; re-run the experiment")
        if not rec["readiness"].get("arenaReady"):
            blockers.append("the study isn't a good arena yet (" + "; ".join(rec["readiness"].get("missing") or []) + ")")
        # The experiment compared against the defaults as they were then: if they moved since (a Studio
        # save, another promotion), its verdict no longer says this run beats what's live.
        logged_sha = (entry or {}).get("baselineSha")
        live_sha = current_defaults(d, self._hub_defaults_doc(), target)["sha"]
        if logged_sha and logged_sha != live_sha:
            blockers.append("the scenario's defaults changed since this experiment ran; re-run it against the current defaults")
        if blockers and not force:
            return {"ok": False, "error": "Not promoted: " + "; ".join(blockers) + ". Pass force to promote anyway.", "blockers": blockers}
        note = f"Promoted from study {doc['projectId']}/{doc['surface']}/{doc['id']} run {run_id}" + (" (forced)" if blockers else "") + (f" by {by}" if by else "")
        res = self._defaults.update_defaults(
            lambda hub_doc: promote_into(hub_doc, target, current_defaults(d, hub_doc, target)["recipe"], recipe, note=note)
        )
        if not res.get("ok"):
            return res
        what = "; ".join(f"{c['path']}: {json.dumps(c['from'])} → {json.dumps(c['to'])}" for c in res["changes"])
        append_log(d, "note", text=f"Promoted run {run_id} into {describe(target)}: {what}." + (" Forced past: " + "; ".join(blockers) if blockers else ""), by=by or "promote")
        # Structured too: the study's journey (where it started, where it is now) is built from these.
        append_log(d, "promoted", runId=run_id, target=describe(target), changes=[{"path": c["path"], "from": c["from"], "to": c["to"]} for c in res["changes"]], forced=bool(blockers), by=by or "promote")
        self._emit_log("info", "promoted", f"{describe(target)} ← {run_id}: {what}")
        return {"ok": True, "target": target, "label": describe(target), "changes": res["changes"], "forcedPast": blockers}

    def handle_get(self, handler: Any, path: str, query: dict[str, list[str]]) -> bool:
        if path == "/api/studies" or path.startswith("/api/studies/"):
            return self._get_studies(handler, path, query)
        if not path.startswith("/api/datasets"):
            return False

        if path in ("/api/datasets", "/api/datasets/"):
            cat = self.vault.list_datasets()
            cat["jobs"] = self.get_jobs_snapshot()
            handler._send_json(cat)
            return True

        if path == "/api/datasets/schemas":
            handler._send_json({"ok": True, "schemas": list_schemas(self.vault.schemas_dir)})
            return True

        if path == "/api/datasets/jobs":
            handler._send_json({"ok": True, "jobs": self.get_jobs_snapshot()})
            return True

        # /api/datasets/<id>/files/<relpath>
        rest = path[len("/api/datasets/"):]
        parts = [urllib.parse.unquote(p) for p in rest.split("/") if p]
        if not parts:
            handler._send_json({"ok": False, "error": "Dataset ID required"}, HTTPStatus.BAD_REQUEST)
            return True

        dataset_id = parts[0]
        if len(parts) == 1:
            try:
                detail = self.vault.get_dataset_detail(dataset_id)
            except ValueError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            if not detail:
                handler._send_json({"ok": False, "error": f"Dataset '{dataset_id}' not found"}, HTTPStatus.NOT_FOUND)
                return True
            detail["job"] = self.get_jobs_snapshot().get(dataset_id)
            handler._send_json(detail)
            return True

        if len(parts) == 2 and parts[1] == "spotcheck":
            try:
                found = self.vault.find_dataset(dataset_id)
            except ValueError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            if not found:
                handler._send_json({"ok": False, "error": f"Dataset '{dataset_id}' not found"}, HTTPStatus.NOT_FOUND)
                return True
            stage, d = found
            try:
                count = max(1, min(200, int(query.get("count", ["50"])[0])))
            except ValueError:
                count = 50
            try:
                items = build_spotcheck_sample(d, count=count)
            except FileNotFoundError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            fmt = (query.get("format", ["html"])[0] or "html").strip().lower()
            if fmt == "json":
                handler._send_json({"ok": True, "datasetId": dataset_id, "count": len(items), "items": items})
                return True
            where = study_of_clip(d, self.vault.root)
            if where:
                # A study clip's spot-check is its labelling page, beside its clip.html.
                ref = "/".join(urllib.parse.quote(x) for x in where)
                self._found(handler, f"/api/studies/{ref}/footage/{urllib.parse.quote(d.name)}/label.html")
                return True
            summary = self.vault._summarize_dir(stage, d)
            html_doc = render_spotcheck_html(dataset_id, str(summary.get("title") or dataset_id), items).encode("utf-8")
            handler.send_response(HTTPStatus.OK)
            handler._send_cors_pna()
            handler.send_header("Content-Type", "text/html; charset=utf-8")
            handler.send_header("Cache-Control", "no-store")
            handler.send_header("Content-Length", str(len(html_doc)))
            handler.end_headers()
            handler.wfile.write(html_doc)
            return True

        if len(parts) == 2 and parts[1] == "sheet":
            self._sheet(handler, dataset_id, query)
            return True

        if len(parts) == 2 and parts[1] == "context":
            try:
                res = self.vault.get_context(dataset_id)
            except ValueError as exc:
                res = {"ok": False, "error": str(exc)}
            handler._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.NOT_FOUND)
            return True

        if len(parts) == 2 and parts[1] == "runs":
            try:
                found = self.vault.find_dataset(dataset_id)
            except ValueError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            if not found:
                handler._send_json({"ok": False, "error": f"Dataset '{dataset_id}' not found"}, HTTPStatus.NOT_FOUND)
                return True
            self._runs_get(handler, found[0], found[1])
            return True

        if len(parts) == 2 and parts[1] in ("boxes", "label-boxes"):
            try:
                found = self.vault.find_dataset(dataset_id)
            except ValueError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            if not found:
                handler._send_json({"ok": False, "error": f"Dataset '{dataset_id}' not found"}, HTTPStatus.NOT_FOUND)
                return True
            _, d = found
            if parts[1] == "boxes":
                handler._send_json(load_boxes(d))
                return True
            self._send_html(handler, render_box_label_page(dataset_id, d))
            return True

        if len(parts) == 2 and parts[1] in ("page", "label", "record"):
            try:
                found = self.vault.find_dataset(dataset_id)
            except ValueError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            if not found:
                handler._send_json({"ok": False, "error": f"Dataset '{dataset_id}' not found"}, HTTPStatus.NOT_FOUND)
                return True
            stage, d = found
            if parts[1] == "page":
                where = study_of_clip(d, self.vault.root)
                if where:
                    loc = "/api/studies/{}/{}/{}/footage/{}/clip.html".format(*where, urllib.parse.quote(d.name))
                else:
                    loc = f"/api/datasets/{urllib.parse.quote(dataset_id)}/files/clip.html"
                handler.send_response(HTTPStatus.FOUND)
                handler._send_cors_pna()
                handler.send_header("Location", loc)
                handler.send_header("Content-Length", "0")
                handler.end_headers()
                return True
            if parts[1] == "record":
                from .studies import clip_record

                handler._send_json({"ok": True, "clip": _redact_clip(clip_record(d, stage))})
                return True
            where = study_of_clip(d, self.vault.root)
            if where:
                # A study's pages all live in its folder: the labelling page sits beside the recording's clip.html.
                ref = "/".join(urllib.parse.quote(x) for x in where)
                self._found(handler, f"/api/studies/{ref}/footage/{urllib.parse.quote(d.name)}/label.html")
                return True
            self._label_or_spotcheck(handler, dataset_id, stage, d)
            return True

        if len(parts) >= 3 and parts[1] == "files":
            try:
                found = self.vault.find_dataset(dataset_id)
            except ValueError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            if not found:
                handler._send_json({"ok": False, "error": "Dataset not found"}, HTTPStatus.NOT_FOUND)
                return True
            _, d = found
            rel_parts = parts[2:]
            if any(p in ("", ".", "..") or "\\" in p for p in rel_parts):
                handler._send_json({"ok": False, "error": "Invalid file path"}, HTTPStatus.BAD_REQUEST)
                return True
            target = (d / Path(*rel_parts)).resolve()
            try:
                target.relative_to(d.resolve())
            except ValueError:
                handler._send_json({"ok": False, "error": "Path traversal blocked"}, HTTPStatus.FORBIDDEN)
                return True
            if rel_parts == ["clip.html"]:
                # Always rebuilt from the files, so the status on it is current.
                self._send_html(handler, build_clip_page(self.vault.root, d))
                return True
            self._serve_file_with_range(handler, target)
            return True

        handler._send_json({"ok": False, "error": "Unknown dataset route"}, HTTPStatus.NOT_FOUND)
        return True

    def handle_post(self, handler: Any, path: str, query: dict[str, list[str]]) -> bool:
        if path == "/api/studies" or path.startswith("/api/studies/"):
            return self._post_studies(handler, path)
        if not path.startswith("/api/datasets"):
            return False

        # POST /api/datasets/ingest (multipart FormData OR JSON path import)
        if path in ("/api/datasets/ingest", "/api/datasets/ingest/"):
            ctype = (handler.headers.get("Content-Type") or "").strip()
            try:
                content_len = int(handler.headers.get("Content-Length") or "0")
            except ValueError:
                content_len = 0
            if content_len <= 0 or content_len > MAX_INGEST_BYTES:
                handler._send_json(
                    {"ok": False, "error": f"Invalid upload size ({content_len} bytes; max {MAX_INGEST_BYTES})"},
                    HTTPStatus.BAD_REQUEST,
                )
                return True
            body = handler.rfile.read(content_len)

            try:
                if ctype.lower().startswith("multipart/form-data"):
                    fields = parse_multipart_form(ctype, body)
                    if "raw" not in fields:
                        handler._send_json({"ok": False, "error": "Missing 'raw' video part"}, HTTPStatus.BAD_REQUEST)
                        return True
                    raw_fn, raw_bytes = fields["raw"]
                    raw_ext = Path(raw_fn or "raw.webm").suffix or ".webm"

                    ov_bytes = None
                    ov_ext = ".webm"
                    if "overlay" in fields and fields["overlay"][1]:
                        ov_fn, ov_bytes = fields["overlay"]
                        ov_ext = Path(ov_fn or "overlay.webm").suffix or ".webm"

                    # What the person actually saw (the tab/screen), when the recorder captured it.
                    screen = None
                    if "screen" in fields and fields["screen"][1]:
                        sc_fn, sc_bytes = fields["screen"]
                        screen = (Path(sc_fn or "screen.webm").suffix or ".webm", sc_bytes)

                    trace_txt = None
                    if "live_trace" in fields and fields["live_trace"][1]:
                        trace_txt = fields["live_trace"][1].decode("utf-8", "replace")

                    # Everything the gesture engine was given live (docs/REPLAY_FIDELITY.md): kept as uploaded.
                    engine_tape = None
                    if "engine_tape" in fields and fields["engine_tape"][1]:
                        tape_fn, tape_bytes = fields["engine_tape"]
                        engine_tape = (".jsonl.gz" if str(tape_fn or "").endswith(".gz") or tape_bytes[:2] == b"\x1f\x8b" else ".jsonl", tape_bytes)

                    meta: dict[str, Any] = {}
                    if "meta" in fields and fields["meta"][1]:
                        meta = json.loads(fields["meta"][1].decode("utf-8", "replace"))
                    meta.setdefault("trackerHub", self._hub_identity)

                    summary = self.vault.ingest_untagged(
                        dataset_id=meta.get("datasetId") or None,
                        title=meta.get("title") or (Path(raw_fn).stem if raw_fn else None),
                        schema_id=meta.get("schemaId") or "hand-4state-v1",
                        raw_bytes=raw_bytes,
                        raw_ext=raw_ext,
                        overlay_bytes=ov_bytes,
                        overlay_ext=ov_ext,
                        screen=screen,
                        live_trace_text=trace_txt,
                        engine_tape=engine_tape,
                        session_meta=meta,
                        tags=meta.get("tags") if isinstance(meta.get("tags"), list) else [],
                        source_origin=meta.get("origin") or "studio-capture",
                    )
                else:
                    payload = json.loads(body.decode("utf-8", "replace"))
                    raw_p = Path(str(payload.get("rawPath") or "")).expanduser()
                    if not raw_p.is_file():
                        handler._send_json({"ok": False, "error": f"rawPath not found: {raw_p}"}, HTTPStatus.BAD_REQUEST)
                        return True
                    ov_p = Path(str(payload["overlayPath"])).expanduser() if payload.get("overlayPath") else None
                    tr_p = Path(str(payload["liveTracePath"])).expanduser() if payload.get("liveTracePath") else None
                    summary = self.vault.ingest_untagged(
                        dataset_id=payload.get("datasetId") or None,
                        title=payload.get("title") or raw_p.stem,
                        schema_id=payload.get("schemaId") or "hand-4state-v1",
                        raw_path=raw_p,
                        raw_ext=raw_p.suffix or ".mov",
                        overlay_path=ov_p if (ov_p and ov_p.is_file()) else None,
                        overlay_ext=ov_p.suffix if ov_p else ".webm",
                        live_trace_path=tr_p if (tr_p and tr_p.is_file()) else None,
                        session_meta=payload.get("sessionMeta") if isinstance(payload.get("sessionMeta"), dict) else {},
                        tags=payload.get("tags") if isinstance(payload.get("tags"), list) else [],
                        source_origin=payload.get("origin") or "local-import",
                    )
            except Exception as exc:
                handler._send_json({"ok": False, "error": f"Ingest failed: {exc}"}, HTTPStatus.BAD_REQUEST)
                return True

            self._emit_event("datasets_updated", {"datasetId": summary["id"], "action": "ingested"})
            self._emit_log("info", "ingested", f"Ingested untagged dataset '{summary['id']}' (overlay={summary['hasOverlay']}, trace={summary['hasLiveTrace']})")
            handler._send_json({"ok": True, "summary": summary}, HTTPStatus.CREATED)
            return True

        # POST /api/datasets/seed-ref
        if path == "/api/datasets/seed-ref":
            body = handler._read_json_body()
            ref_dir = Path(str(body.get("refDir") or "")).expanduser()
            if not ref_dir.is_dir():
                handler._send_json({"ok": False, "error": f"Reference directory not found: {ref_dir}"}, HTTPStatus.BAD_REQUEST)
                return True
            res = self.vault.seed_from_reference_dir(
                ref_dir,
                dataset_id=str(body.get("datasetId") or "telescope-hand-gestures-01"),
                title=str(body.get("title") or "IMG_7850 — Hand Gestures Golden Benchmark #1"),
            )
            self._emit_event("datasets_updated", {"datasetId": res["summary"]["id"], "action": "seeded"})
            handler._send_json(res)
            return True

        rest = path[len("/api/datasets/"):]
        parts = [urllib.parse.unquote(p) for p in rest.split("/") if p]
        if (len(parts) in (2, 3) or (len(parts) == 4 and parts[3] == "parity")) and parts[1] == "runs":
            try:
                found = self.vault.find_dataset(parts[0])
            except ValueError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            if not found:
                handler._send_json({"ok": False, "error": f"Dataset '{parts[0]}' not found"}, HTTPStatus.NOT_FOUND)
                return True
            self._runs_post(handler, found[0], found[1], parts, query)
            return True
        if len(parts) == 3 and parts[1] == "keyframes" and parts[2] == "assist":
            if not handler._require_trusted_control_request():
                return True
            body = handler._read_json_body()
            try:
                found = self.vault.find_dataset(parts[0])
            except ValueError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            if not found:
                handler._send_json({"ok": False, "error": f"Dataset '{parts[0]}' not found"}, HTTPStatus.NOT_FOUND)
                return True
            _, d = found
            prompts_raw = body.get("prompts")
            prompts = [str(x).strip() for x in prompts_raw if str(x).strip()] if isinstance(prompts_raw, list) else None
            unlock_flag = bool(body.get("unlock", False))

            # Delegate optional pre-labeling through `router.infer_jpeg()` -> `realtime` worker pool
            # (strictly zero heavy ML imports in `:8770` Hub parent!)
            detector_fn = None
            drafted_src = "keyframes-diverse"
            router_ref = self.defaults_store
            if router_ref is not None and hasattr(router_ref, "infer_jpeg") and body.get("runDetector", True) is not False:
                import cv2

                preferred_eng = "backend:yoloe-26" if prompts else "backend:yolo26"
                drafted_src = preferred_eng

                def _router_detector(bgr: Any, pr: list[str] | None) -> list[dict[str, Any]]:
                    ok_enc, buf = cv2.imencode(".jpg", bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
                    if not ok_enc:
                        return []
                    eng = "backend:yoloe-26" if pr else "backend:yolo26"
                    task = "yoloe-26" if pr else "yolo26"
                    res_inf = router_ref.infer_jpeg(
                        buf.tobytes(),
                        tasks=[task],
                        engines={"objects": eng},
                        mirror_x=False,
                        broadcast=False,
                        open_vocab_prompts=pr,
                    )
                    if isinstance(res_inf, dict) and isinstance(res_inf.get("objects"), list):
                        return res_inf["objects"]
                    return []

                detector_fn = _router_detector

            try:
                res = assist_keyframe_boxes(
                    d,
                    max_frames=int(body.get("maxFrames") or 30),
                    prompts=prompts,
                    detector_fn=detector_fn,
                    drafted_from=drafted_src,
                    unlock=unlock_flag,
                )
            except Exception as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            self._emit_event("datasets_updated", {"datasetId": parts[0], "action": "keyframes_assisted"})
            handler._send_json(res)
            return True
        if len(parts) == 2 and parts[1] == "prepare":
            res = prepare_frames(self.vault, parts[0])
            handler._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
            return True
        if len(parts) != 2:
            handler._send_json({"ok": False, "error": "Unknown dataset POST route"}, HTTPStatus.NOT_FOUND)
            return True
        dataset_id, action = parts[0], parts[1]

        if action == "forge":
            body = handler._read_json_body()
            sync = (query.get("sync", ["0"])[0] in ("1", "true")) or bool(body.get("sync"))
            res = self._start_forge_job(dataset_id, schema_id=body.get("schemaId"), sync=sync)
            handler._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.NOT_FOUND)
            return True

        if action == "context":
            body = handler._read_json_body()
            try:
                res = self.vault.set_context(dataset_id, body, by=str(body.get("by") or ""))
            except ValueError as exc:
                res = {"ok": False, "error": str(exc)}
            if res.get("ok"):
                self._emit_event("datasets_updated", {"datasetId": dataset_id, "action": "context_updated"})
                self._emit_event("studies_updated", {"datasetId": dataset_id, "action": "context_updated"})
            handler._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
            return True

        if action == "meta":
            body = handler._read_json_body()
            res = self.vault.update_meta(dataset_id, body)
            if res.get("ok"):
                self._emit_event("datasets_updated", {"datasetId": dataset_id, "action": "meta_updated"})
            handler._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
            return True

        if action == "boxes":
            if not handler._require_trusted_control_request():
                return True
            body = handler._read_json_body()
            try:
                found = self.vault.find_dataset(dataset_id)
            except ValueError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            if not found:
                handler._send_json({"ok": False, "error": f"Dataset '{dataset_id}' not found"}, HTTPStatus.NOT_FOUND)
                return True
            _, d = found
            try:
                res = save_boxes(
                    d,
                    body,
                    confirm=bool(body.get("confirm", False)),
                    confirmed_by=str(body.get("confirmedBy") or "").strip() or None,
                )
            except ValueError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            self._emit_event("datasets_updated", {"datasetId": dataset_id, "action": "boxes_saved"})
            handler._send_json(res)
            return True

        if action == "events":
            body = handler._read_json_body()
            res = self.vault.save_events(dataset_id, body)
            if res.get("ok"):
                self._emit_event("datasets_updated", {"datasetId": dataset_id, "action": "events_saved"})
            handler._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
            return True

        if action == "spotcheck":
            body = handler._read_json_body()
            try:
                found = self.vault.find_dataset(dataset_id)
            except ValueError as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            if not found:
                handler._send_json({"ok": False, "error": f"Dataset '{dataset_id}' not found"}, HTTPStatus.NOT_FOUND)
                return True
            stage, d = found
            try:
                sc_report = score_spotcheck_answers(
                    d,
                    reviewed_by=str(body.get("reviewedBy") or ""),
                    answers=body.get("answers") if isinstance(body.get("answers"), list) else [],
                    pass_bar_pct=float(body.get("passBarPct") or 90.0),
                )
            except Exception as exc:
                handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return True
            self.vault._changed(
                d,
                stage,
                "spotcheck",
                by=sc_report.get("reviewedBy"),
                agreementPct=sc_report.get("agreementPct"),
                passed=sc_report.get("passed"),
                labelsSha256=sc_report.get("labelsSha256"),
            )
            self._emit_event("datasets_updated", {"datasetId": dataset_id, "action": "spotchecked"})
            self._emit_log(
                "info",
                "spotcheck",
                f"Human spot-check by {sc_report['reviewedBy']} on '{dataset_id}': {sc_report['agreementPct']}% ({'PASS' if sc_report['passed'] else 'FAIL'})",
            )
            handler._send_json({"ok": True, "spotCheck": sc_report, "summary": self.vault._summarize_dir(stage, d)})
            return True

        if action == "timeline":
            body = handler._read_json_body()
            res = self.vault.patch_timeline(dataset_id, body)
            if res.get("ok"):
                self._emit_event("datasets_updated", {"datasetId": dataset_id, "action": "patched"})
            handler._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
            return True

        if action == "promote":
            body = handler._read_json_body()
            res = self.vault.promote_to_verified(dataset_id, force=bool(body.get("force")))
            if res.get("ok"):
                self._emit_event("datasets_updated", {"datasetId": dataset_id, "action": "promoted"})
                self._emit_log("info", "promoted", f"Promoted dataset '{dataset_id}' to verified/")
            handler._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.UNPROCESSABLE_ENTITY)
            return True

        if action == "evals":
            # Read larger JSON body (up to 32 MB for long per-frame traces)
            try:
                clen = int(handler.headers.get("Content-Length") or "0")
            except ValueError:
                clen = 0
            raw_b = handler.rfile.read(min(max(0, clen), 32_000_000)) if clen > 0 else b"{}"
            try:
                body = json.loads(raw_b.decode("utf-8", "replace")) if raw_b.strip() else {}
            except ValueError:
                body = {}
            trace_payload = body.get("trace")
            precomputed_eval = body.get("evaluation") if isinstance(body.get("evaluation"), dict) else None
            trace_path = Path(str(body["tracePath"])).expanduser() if body.get("tracePath") else None
            res = run_and_save_eval(
                self.vault,
                dataset_id,
                trace_path=trace_path,
                trace_payload=trace_payload,
                precomputed_eval=precomputed_eval,
                source_label=str(body.get("source") or ("live-capture" if trace_payload is None and trace_path is None else "external-eval")),
                models_used=body.get("modelsUsed") if isinstance(body.get("modelsUsed"), dict) else None,
                notes=str(body.get("notes") or ""),
            )
            if res.get("ok"):
                self._emit_event("datasets_updated", {"datasetId": dataset_id, "action": "evaluated"})
            handler._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
            return True

        handler._send_json({"ok": False, "error": f"Unknown dataset action '{action}'"}, HTTPStatus.NOT_FOUND)
        return True

    def handle_delete(self, handler: Any, path: str) -> bool:
        if not path.startswith("/api/datasets/"):
            return False
        dataset_id = urllib.parse.unquote(path[len("/api/datasets/"):]).strip("/")
        if not dataset_id or "/" in dataset_id:
            handler._send_json({"ok": False, "error": "Invalid dataset ID"}, HTTPStatus.BAD_REQUEST)
            return True
        try:
            deleted = self.vault.delete_dataset(dataset_id)
        except ValueError as exc:
            handler._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return True
        if deleted:
            self._emit_event("datasets_updated", {"datasetId": dataset_id, "action": "deleted"})
            self._emit_log("info", "deleted", f"Deleted dataset '{dataset_id}'")
            handler._send_json({"ok": True, "deleted": dataset_id})
        else:
            handler._send_json({"ok": False, "error": f"Dataset '{dataset_id}' not found"}, HTTPStatus.NOT_FOUND)
        return True
