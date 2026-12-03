"""Persistent Upstream Proposals Inbox for Spatial Tracker Hub (`~/.spatial-tracker/proposals/`).

Allows strictly separate consumer repos (any project powered by `@spatial-tracker/sdk`) to
submit validated, evidence-backed improvement packets back to `spatial-tracker` when they
discover better model configurations, reusable stacks, new models not yet in Tracker, SDK
primitives, or reproducible bugs — without ever coupling repos together.
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PROPOSAL_KINDS = ("config-tuning", "new-stack", "new-model", "sdk-feature", "bug")
PROPOSAL_STATUSES = ("open", "triaged", "in-progress", "shipped", "declined")
PROPOSAL_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{2,96}$")
SLUG_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")


def resolve_proposals_dir(explicit_dir: Path | None = None) -> Path:
    if explicit_dir is not None:
        return explicit_dir
    env_dir = os.environ.get("SPATIAL_TRACKER_PROPOSALS_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser()
    data_env = os.environ.get("SPATIAL_TRACKER_DATA_DIR", "").strip()
    base = Path(data_env).expanduser() if data_env else (Path.home() / ".spatial-tracker")
    return base / "proposals"


def _slugify(text: str, max_len: int = 42) -> str:
    slug = SLUG_NON_ALNUM_RE.sub("-", text.lower()).strip("-")
    return (slug[:max_len].strip("-")) or "proposal"


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _today_prefix() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


class ProposalsInbox:
    """Thread-safe file-backed store for downstream-to-Tracker improvement proposals."""

    def __init__(self, proposals_dir: Path | None = None) -> None:
        self._dir = resolve_proposals_dir(proposals_dir)
        self._lock = threading.Lock()

    @property
    def proposals_dir(self) -> Path:
        return self._dir

    def _safe_path(self, proposal_id: str) -> Path | None:
        pid = str(proposal_id or "").strip().lower()
        if not PROPOSAL_ID_RE.match(pid):
            return None
        candidate = (self._dir / f"{pid}.json").resolve()
        root = self._dir.resolve()
        if candidate.parent != root:
            return None
        return candidate

    def _validate_kind_payload(self, kind: str, payload: dict[str, Any]) -> str | None:
        if not isinstance(payload, dict):
            return "payload must be a JSON object"
        if kind == "new-model":
            if not str(payload.get("proposedModelId") or "").strip():
                return "new-model proposals require payload.proposedModelId (e.g. 'backend:my-model')"
            if not str(payload.get("category") or "").strip():
                return "new-model proposals require payload.category (e.g. 'pose', 'hands', 'objects')"
        elif kind == "new-stack":
            if not str(payload.get("stackId") or "").strip():
                return "new-stack proposals require payload.stackId (kebab-case generic stack id)"
            cats = payload.get("categories")
            if not isinstance(cats, list) or not cats:
                return "new-stack proposals require a non-empty payload.categories array"
        elif kind == "config-tuning":
            has_diff = bool(payload.get("defaultsDiff") or payload.get("modelParamOverrides") or payload.get("calibrationOverrides") or payload.get("modelOverrides"))
            if not has_diff:
                return "config-tuning proposals require defaultsDiff, modelOverrides, modelParamOverrides, or calibrationOverrides in payload"
        return None

    def create_proposal(self, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        if not isinstance(body, dict):
            return 400, {"ok": False, "error": "Proposal body must be a JSON object"}

        kind = str(body.get("kind") or "").strip().lower()
        if kind not in PROPOSAL_KINDS:
            return 400, {"ok": False, "error": f"Invalid kind '{kind}'. Expected one of: {', '.join(PROPOSAL_KINDS)}"}

        title = str(body.get("title") or "").strip()[:160]
        if len(title) < 4:
            return 400, {"ok": False, "error": "Proposal title must be at least 4 characters"}

        source_project = str(body.get("sourceProject") or "").strip().lower()[:64]
        if not source_project or not re.match(r"^[a-z0-9][a-z0-9_-]{0,63}$", source_project):
            return 400, {"ok": False, "error": "Proposal requires a valid kebab-case sourceProject"}

        summary = str(body.get("summary") or "").strip()[:2000]
        payload = body.get("payload") if isinstance(body.get("payload"), dict) else {}
        payload_err = self._validate_kind_payload(kind, payload)
        if payload_err:
            return 400, {"ok": False, "error": payload_err}

        requested_id = str(body.get("id") or "").strip().lower()
        base_id = requested_id if PROPOSAL_ID_RE.match(requested_id) else f"{_today_prefix()}-{source_project}-{_slugify(title)}"
        now_iso = _now_iso()
        now_ms = int(time.time() * 1000)

        with self._lock:
            self._dir.mkdir(parents=True, exist_ok=True)
            pid = base_id[:96]
            path = self._safe_path(pid)
            if path is None:
                return 400, {"ok": False, "error": "Invalid proposal id"}
            suffix = 2
            while path.exists():
                pid = f"{base_id[:88]}-{suffix}"
                path = self._safe_path(pid)
                suffix += 1
                if path is None:
                    return 400, {"ok": False, "error": "Could not allocate proposal id"}

            record: dict[str, Any] = {
                "schemaVersion": 1,
                "id": pid,
                "kind": kind,
                "status": "open",
                "title": title,
                "summary": summary,
                "sourceProject": source_project,
                "sourceRepoPath": str(body.get("sourceRepoPath") or "").strip()[:300] or None,
                "sourceCommit": str(body.get("sourceCommit") or "").strip()[:64] or None,
                "proposedBy": str(body.get("proposedBy") or "project-dev").strip()[:80],
                "qaEvidence": body.get("qaEvidence") if isinstance(body.get("qaEvidence"), dict) else None,
                "payload": payload,
                "triage": {
                    "trackerPr": None,
                    "trackerCommit": None,
                    "notes": [],
                },
                "createdAt": now_iso,
                "updatedAt": now_iso,
                "updatedAtMs": now_ms,
            }
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
            tmp.replace(path)
            return 201, {"ok": True, "proposal": record}

    def list_proposals(
        self,
        *,
        source_project: str | None = None,
        kind: str | None = None,
        status: str | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            items: list[dict[str, Any]] = []
            if self._dir.exists():
                for p in sorted(self._dir.glob("*.json")):
                    try:
                        rec = json.loads(p.read_text(encoding="utf-8"))
                    except Exception:
                        continue
                    if not isinstance(rec, dict) or not rec.get("id"):
                        continue
                    if source_project and str(rec.get("sourceProject") or "").lower() != source_project.lower():
                        continue
                    if kind and str(rec.get("kind") or "").lower() != kind.lower():
                        continue
                    if status and str(rec.get("status") or "").lower() != status.lower():
                        continue
                    items.append(rec)
            items.sort(key=lambda r: (-(int(r.get("updatedAtMs") or 0)), str(r.get("id") or "")))
            return {
                "ok": True,
                "proposalsDir": str(self._dir),
                "count": len(items),
                "proposals": items,
            }

    def get_proposal(self, proposal_id: str) -> tuple[int, dict[str, Any]]:
        with self._lock:
            path = self._safe_path(proposal_id)
            if path is None or not path.exists():
                return 404, {"ok": False, "error": f"Proposal '{proposal_id}' not found"}
            try:
                rec = json.loads(path.read_text(encoding="utf-8"))
            except Exception as exc:
                return 500, {"ok": False, "error": f"Failed to read proposal: {exc}"}
            return 200, {"ok": True, "proposal": rec}

    def update_proposal(self, proposal_id: str, patch: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        if not isinstance(patch, dict):
            return 400, {"ok": False, "error": "Update body must be a JSON object"}
        with self._lock:
            path = self._safe_path(proposal_id)
            if path is None or not path.exists():
                return 404, {"ok": False, "error": f"Proposal '{proposal_id}' not found"}
            rec = json.loads(path.read_text(encoding="utf-8"))

            if "status" in patch:
                new_status = str(patch.get("status") or "").strip().lower()
                if new_status not in PROPOSAL_STATUSES:
                    return 400, {"ok": False, "error": f"Invalid status '{new_status}'. Expected one of: {', '.join(PROPOSAL_STATUSES)}"}
                rec["status"] = new_status

            triage = rec.get("triage") if isinstance(rec.get("triage"), dict) else {"trackerPr": None, "trackerCommit": None, "notes": []}
            if "trackerPr" in patch:
                triage["trackerPr"] = str(patch.get("trackerPr") or "").strip()[:260] or None
            if "trackerCommit" in patch:
                triage["trackerCommit"] = str(patch.get("trackerCommit") or "").strip()[:64] or None
            note = str(patch.get("note") or "").strip()[:1000]
            if note:
                notes = list(triage.get("notes") or [])
                notes.append(
                    {
                        "at": _now_iso(),
                        "by": str(patch.get("by") or "tracker-dev").strip()[:80],
                        "text": note,
                    }
                )
                triage["notes"] = notes
            rec["triage"] = triage
            rec["updatedAt"] = _now_iso()
            rec["updatedAtMs"] = int(time.time() * 1000)

            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(rec, indent=2) + "\n", encoding="utf-8")
            tmp.replace(path)
            return 200, {"ok": True, "proposal": rec}
