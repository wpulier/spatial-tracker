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
from .vault import DatasetVault, utc_now_iso

MAX_INGEST_BYTES = 512 * 1024 * 1024  # 512 MB cap for raw+overlay dual video capture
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
    ) -> None:
        self.vault = vault or DatasetVault()
        self._broadcast = broadcast_event
        self._log = log_event
        self._jobs_lock = threading.Lock()
        self._jobs: dict[str, dict[str, Any]] = {}
        self._hub_identity = _probe_hub_git_identity()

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

    def handle_get(self, handler: Any, path: str, query: dict[str, list[str]]) -> bool:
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
            self._serve_file_with_range(handler, target)
            return True

        handler._send_json({"ok": False, "error": "Unknown dataset route"}, HTTPStatus.NOT_FOUND)
        return True

    def handle_post(self, handler: Any, path: str, query: dict[str, list[str]]) -> bool:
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

                    trace_txt = None
                    if "live_trace" in fields and fields["live_trace"][1]:
                        trace_txt = fields["live_trace"][1].decode("utf-8", "replace")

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
                        live_trace_text=trace_txt,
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

        if action == "meta":
            body = handler._read_json_body()
            res = self.vault.update_meta(dataset_id, body)
            if res.get("ok"):
                self._emit_event("datasets_updated", {"datasetId": dataset_id, "action": "meta_updated"})
            handler._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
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
