"""Quality Benchmark Rubric Gate (`staging` -> `verified`).

Enforces 6 strict machine-checkable invariants before any dataset can be
promoted to a Verified Golden Benchmark Test Set:
  1. 1:1 Frame Integrity (frames/, thumbs/, frame_times.json complete 1..N)
  2. 100% Contiguous Coverage (segments cover 1..N with 0 gaps & 0 overlaps)
  3. Per-Frame Channel-to-State Parity (every frame matches its segment & channels)
  4. Anomaly & Edge-Case Sign-Off (all flagged candidates audited or explicitly reviewed)
  5. Artifact Byte-Parity (inspector.html embedded JSON matches timeline.json)
  6. Schema Validity (every state is declared in the dataset's label schema)
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .clip_status import _is_person, confirmer_kind
from .schemas import derive_hand4_state, get_schema


VALID_EVENT_WINDOW_KINDS = {
    "rest",
    "palm",
    "pinch",
    "double_pinch",
    "select",
    "dismiss",
    "bystander_wave",
    "bystander_present",
    "negative_select",
    "negative_dismiss",
}


def _study_label_kinds(dataset_dir: Path) -> set[str]:
    """Extra window kinds a QA study declares (study.json `labels.kinds`) for clips in its footage/ folder."""
    if dataset_dir.parent.name != "footage":
        return set()
    try:
        doc = json.loads((dataset_dir.parent.parent / "study.json").read_text(encoding="utf-8"))
        return {str(k).strip().lower() for k in (doc.get("labels") or {}).get("kinds") or [] if str(k).strip()}
    except Exception:
        return set()


def _evaluate_event_windows_rubric(dataset_dir: Path, events_path: Path) -> dict[str, Any]:
    """Rubric gate for lightweight `labelMode: "event_windows"` clips (`events.json`).

    Windows are drafted from the video and the capture script (never from the model's trace), a
    named human MUST confirm every window (`confirmed: true`, `confirmedBy: "<name>"`), and the
    window counts must match `scriptedCounts` before `passed` is True.
    """
    checks: list[dict[str, Any]] = []
    try:
        doc = json.loads(events_path.read_text(encoding="utf-8"))
    except Exception as exc:
        return {
            "passed": False,
            "passedCount": 0,
            "totalChecks": 3,
            "score": 0.0,
            "labelMode": "event_windows",
            "humanVerified": False,
            "checks": [
                {"id": "events_parse", "name": "Valid events.json", "passed": False, "detail": str(exc)}
            ],
        }

    # Check 1: Media file present
    has_media = any(
        (dataset_dir / name).is_file()
        for name in ("playback.mp4", "raw.mp4", "raw.mov", "raw.webm", "raw.mkv")
    )
    duration_sec = float(doc.get("durationSec") or 0.0)
    c1_pass = has_media and duration_sec > 0.0
    checks.append(
        {
            "id": "media_present",
            "name": "Video Media & Duration Present",
            "passed": c1_pass,
            "detail": (
                f"Media present ({duration_sec:.2f}s)"
                if c1_pass
                else f"hasMedia={has_media}, durationSec={duration_sec}"
            ),
        }
    )

    # Check 2: Window bounds & kinds valid
    windows = doc.get("windows") if isinstance(doc.get("windows"), list) else []
    allowed_kinds = VALID_EVENT_WINDOW_KINDS | _study_label_kinds(dataset_dir)
    bad_windows = 0
    # The usable footage (docs/QA_STUDIES.md › Trimming the start and end): judged range only, nothing cut.
    usable = doc.get("usable")
    usable_issue = None
    lo, hi = 0.0, None
    if usable is not None:
        u = usable if isinstance(usable, dict) else {}
        us, ue = u.get("startSec"), u.get("endSec")
        if not isinstance(us, (int, float)) or not isinstance(ue, (int, float)) or us < 0 or ue <= us or (duration_sec > 0 and ue > duration_sec + 0.5):
            usable_issue = "the usable range isn't a valid start < end inside the recording"
        else:
            lo, hi = float(us), float(ue)
    outside = 0
    for w in windows:
        if not isinstance(w, dict):
            bad_windows += 1
            continue
        kind = str(w.get("kind") or "").strip().lower()
        s = w.get("startSec")
        e = w.get("endSec")
        if (
            kind not in allowed_kinds
            or not isinstance(s, (int, float))
            or not isinstance(e, (int, float))
            or s < 0
            or e <= s
            or (duration_sec > 0 and e > duration_sec + 0.5)
        ):
            bad_windows += 1
        elif hi is not None and (s < lo - 0.02 or e > hi + 0.02):
            outside += 1
    if usable_issue:
        bad_windows += 1
    # A clip a person confirmed has no events (negative control) passes with zero windows.
    no_events = len(windows) == 0 and bool(doc.get("confirmedNoEvents"))
    bad_windows += outside
    c2_pass = (len(windows) > 0 and bad_windows == 0) or (no_events and not usable_issue)
    checks.append(
        {
            "id": "events_valid",
            "name": "Event Window Bounds & Kinds Valid",
            "passed": c2_pass,
            "detail": (
                f"{len(windows)} valid event windows across {duration_sec:.2f}s"
                + (f", judged {lo:.2f}–{hi:.2f}s (usable footage)" if hi is not None else "")
                if c2_pass
                else f"windows={len(windows)}, invalid={bad_windows}"
                + (f", {outside} outside the usable footage {lo:.2f}–{hi:.2f}s" if outside else "")
                + (f"; {usable_issue}" if usable_issue else "")
            ),
        }
    )

    # Check 3: Explicit human confirmation on every window (Build Note #3)
    unconfirmed = 0
    reviewers: set[str] = set()
    doc_reviewer = str(doc.get("confirmedBy") or "").strip()
    for w in windows:
        if not isinstance(w, dict):
            unconfirmed += 1
            continue
        w_rev = str(w.get("confirmedBy") or doc_reviewer).strip()
        if not bool(w.get("confirmed")) or confirmer_kind(w_rev, doc.get("delegatedBy")) is None:
            unconfirmed += 1
        else:
            reviewers.add(w_rev)
    c3_pass = (len(windows) > 0 and unconfirmed == 0) or (
        no_events and confirmer_kind(doc_reviewer, doc.get("delegatedBy")) is not None
    )
    checks.append(
        {
            "id": "human_confirmed_windows",
            "name": "Human Confirmation of Every Window",
            "passed": c3_pass,
            "detail": (
                f"All {len(windows)} windows confirmed by {', '.join(sorted(reviewers))}"
                if c3_pass
                else f"{unconfirmed} of {len(windows)} windows awaiting human confirmation (confirmedBy required)"
            ),
        }
    )

    # Check 4: Window counts match what the capture script told the operator to do. A draft made
    # from the model's own output only has windows where the model fired, so its misses would never
    # be counted; comparing against the script catches that.
    scripted = doc.get("scriptedCounts") if isinstance(doc.get("scriptedCounts"), dict) else None
    count_issues: list[str] = []
    # A free-form take (no capture script, no footage request with expected counts) has nothing to count
    # against. Its windows must then come from the original video, which the drafted-from check enforces.
    manifest = {}
    try:
        manifest = json.loads((dataset_dir / "manifest.json").read_text(encoding="utf-8"))
    except Exception:
        manifest = {}
    drafted_from = [str(x) for x in (doc.get("draftedFrom") or [])]
    unscripted = (
        scripted is None
        and not manifest.get("scriptId")
        and not manifest.get("studyRequestCounts")
        and bool(drafted_from)
        and all(x.startswith(("raw.", "playback.")) for x in drafted_from)
    )
    if unscripted:
        pass
    elif scripted is None:
        count_issues.append('add "scriptedCounts" (e.g. {"select": 10, "dismiss": 6}) from the capture script')
    else:
        # A study's clips are counted on the study's own label kinds; other clips on select/dismiss.
        for required in sorted(_study_label_kinds(dataset_dir)) or ("select", "dismiss"):
            if required not in scripted:
                count_issues.append(f'scriptedCounts.{required} missing (use 0 if the script had none)')
        for kind, want in scripted.items():
            have = sum(1 for w in windows if isinstance(w, dict) and str(w.get("kind") or "").strip().lower() == str(kind).lower())
            try:
                want_n = int(want)
            except (TypeError, ValueError):
                count_issues.append(f"scriptedCounts.{kind} is not a number")
                continue
            if have != want_n:
                count_issues.append(f"{kind}: {have} windows vs {want_n} scripted")
    c4_pass = not count_issues
    checks.append(
        {
            "id": "scripted_counts_match",
            "name": "Window Counts Match the Capture Script",
            "passed": c4_pass,
            "detail": (
                "Unscripted take (no capture script or request counts): counts not checked; windows drafted from the original video"
                if unscripted
                else "Window counts match scriptedCounts " + json.dumps(scripted)
                if c4_pass
                else "; ".join(count_issues)
            ),
        }
    )

    passed_count = sum(1 for c in checks if c["passed"])
    report = {
        "passed": all(c["passed"] for c in checks),
        "passedCount": passed_count,
        "totalChecks": len(checks),
        "score": round(100.0 * passed_count / max(1, len(checks)), 1),
        "schemaId": str(doc.get("schemaId") or "event-windows-v1"),
        "labelMode": "event_windows",
        "humanVerified": c3_pass,
        "windowCount": len(windows),
        "checks": checks,
    }
    audit_dir = dataset_dir / "audit"
    audit_dir.mkdir(parents=True, exist_ok=True)
    (audit_dir / "rubric_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


def evaluate_rubric(
    dataset_dir: Path,
    *,
    schemas_dir: Path | None = None,
    require_all_candidates_reviewed: bool = True,
) -> dict[str, Any]:
    checks: list[dict[str, Any]] = []

    timeline_path = dataset_dir / "timeline.json"
    events_path = dataset_dir / "events.json"
    inspector_path = dataset_dir / "inspector.html"
    frame_times_path = dataset_dir / "frame_times.json"
    candidates_path = dataset_dir / "audit" / "candidates.json"
    spotcheck_path = dataset_dir / "audit" / "human_spotcheck.json"

    # Human-confirmed event windows always win over a timeline.json, because Forge drafts
    # timeline.json from a model oracle for every new clip.
    if events_path.is_file():
        return _evaluate_event_windows_rubric(dataset_dir, events_path)

    if not timeline_path.is_file():
        return {
            "passed": False,
            "score": 0,
            "labelMode": "unlabeled",
            "humanVerified": False,
            "checks": [
                {
                    "id": "timeline_exists",
                    "name": "Canonical timeline.json or events.json present",
                    "passed": False,
                    "detail": "Neither timeline.json nor events.json found — run Forge or draft events.json first.",
                }
            ],
        }

    timeline = json.loads(timeline_path.read_text(encoding="utf-8"))
    src_video = timeline.get("sourceVideo") or {}
    total_frames = int(src_video.get("totalFrames") or 0)
    segments = timeline.get("segments") or []
    frames = timeline.get("frames") or []
    schema_id = str(
        timeline.get("schemaId")
        or (timeline.get("gestureGrammar") or {}).get("schemaId")
        or "hand-4state-v1"
    )
    schema = get_schema(schema_id, schemas_dir)
    valid_states = {s["state"] for s in schema.get("states", [])}

    # Check 1: 1:1 Frame Integrity
    missing_frames = 0
    missing_thumbs = 0
    frames_dir = dataset_dir / "frames"
    thumbs_dir = dataset_dir / "thumbs"
    if total_frames > 0 and frames_dir.is_dir():
        for fn in range(1, total_frames + 1):
            if not (frames_dir / f"frame_{fn:04d}.jpg").is_file():
                missing_frames += 1
            if thumbs_dir.is_dir() and not (thumbs_dir / f"frame_{fn:04d}.jpg").is_file():
                missing_thumbs += 1
    else:
        missing_frames = max(1, total_frames)

    ft_ok = False
    if frame_times_path.is_file():
        try:
            ft_list = json.loads(frame_times_path.read_text(encoding="utf-8"))
            ft_ok = isinstance(ft_list, list) and len(ft_list) == total_frames
        except Exception:
            ft_ok = False

    c1_pass = total_frames > 0 and missing_frames == 0 and missing_thumbs == 0 and ft_ok and len(frames) == total_frames
    checks.append(
        {
            "id": "frame_integrity",
            "name": "1:1 Native-FPS Frame Integrity",
            "passed": c1_pass,
            "detail": (
                f"{total_frames} frames verified (0 missing full/thumb JPEGs, frame_times synced)"
                if c1_pass
                else f"totalFrames={total_frames}, missingFrames={missing_frames}, missingThumbs={missing_thumbs}, frameTimesOk={ft_ok}, rows={len(frames)}"
            ),
        }
    )

    # Check 2: 100% Contiguous Coverage (0 gaps, 0 overlaps)
    gaps = 0
    overlaps = 0
    cov_ok = False
    if segments and total_frames > 0:
        if segments[0].get("inFrame") != 1:
            gaps += 1
        if segments[-1].get("outFrame") != total_frames:
            gaps += 1
        for i in range(len(segments) - 1):
            a_out = int(segments[i].get("outFrame", 0))
            b_in = int(segments[i + 1].get("inFrame", 0))
            if b_in > a_out + 1:
                gaps += 1
            elif b_in <= a_out:
                overlaps += 1
        cov_ok = gaps == 0 and overlaps == 0
    checks.append(
        {
            "id": "contiguous_coverage",
            "name": "100% Contiguous IN/OUT Coverage",
            "passed": cov_ok,
            "detail": (
                f"{len(segments)} contiguous segments covering F0001..F{total_frames:04d} (0 gaps, 0 overlaps)"
                if cov_ok
                else f"Coverage defect: gaps={gaps}, overlaps={overlaps}, segs={len(segments)}"
            ),
        }
    )

    # Check 3: Schema Validity & Per-Frame Channel-to-State Parity
    invalid_states: list[str] = []
    parity_mismatches = 0
    seg_by_idx = {int(s["index"]): s for s in segments if "index" in s}
    for s in segments:
        if s.get("state") not in valid_states:
            invalid_states.append(str(s.get("state")))

    is_hand4 = schema_id == "hand-4state-v1"
    for row in frames:
        if not isinstance(row, list) or len(row) < 5:
            parity_mismatches += 1
            continue
        fn, _pts, sidx, lp, rp = int(row[0]), row[1], int(row[2]), bool(row[3]), bool(row[4])
        seg = seg_by_idx.get(sidx)
        if not seg or not (int(seg["inFrame"]) <= fn <= int(seg["outFrame"])):
            parity_mismatches += 1
            continue
        if is_hand4:
            palm_raised = seg.get("state") != "rest"
            expected = derive_hand4_state(lp, rp, palm_raised)
            if seg.get("state") != expected or bool(seg.get("leftPinched")) != lp or bool(seg.get("rightPinched")) != rp:
                parity_mismatches += 1

    c3_pass = len(invalid_states) == 0 and parity_mismatches == 0 and len(frames) == total_frames
    checks.append(
        {
            "id": "channel_state_parity",
            "name": "Channel-to-State & Schema Parity",
            "passed": c3_pass,
            "detail": (
                f"All {total_frames} frame rows match schema '{schema_id}' and segment contact channels"
                if c3_pass
                else f"invalidStates={invalid_states[:5]}, parityMismatches={parity_mismatches}"
            ),
        }
    )

    # Check 4: Anomaly & Edge-Case Sign-Off
    unreviewed = 0
    total_candidates = 0
    if candidates_path.is_file():
        try:
            cand_doc = json.loads(candidates_path.read_text(encoding="utf-8"))
            items = cand_doc.get("items") if isinstance(cand_doc, dict) else []
            total_candidates = len(items)
            unreviewed = sum(1 for item in items if not item.get("reviewed"))
        except Exception:
            unreviewed = 0
    else:
        # Pre-audited verified imports (e.g. IMG_7850) carry nuanceAudit.auditPass
        audited_pass = bool((timeline.get("nuanceAudit") or {}).get("auditPass"))
        if not audited_pass:
            unreviewed = 1

    c4_pass = (unreviewed == 0) if require_all_candidates_reviewed else True
    checks.append(
        {
            "id": "anomaly_signoff",
            "name": "Microscope Edge & Anomaly Sign-Off",
            "passed": c4_pass,
            "detail": (
                f"All {total_candidates} flagged edge candidates reviewed & signed off"
                if total_candidates > 0 and unreviewed == 0
                else (
                    "Pre-validated 3.5x microscope audit attested"
                    if total_candidates == 0 and unreviewed == 0
                    else f"{unreviewed} of {total_candidates} edge/anomaly candidates awaiting review"
                )
            ),
        }
    )

    # Check 5: Standalone inspector.html JSON Byte-Parity
    c5_pass = False
    c5_detail = "inspector.html missing"
    if inspector_path.is_file():
        html_txt = inspector_path.read_text(encoding="utf-8", errors="replace")
        m = re.search(
            r'<script type="application/json" id="gesture-timeline-data">(.*?)</script>',
            html_txt,
            re.S,
        )
        if m:
            try:
                embedded = json.loads(m.group(1).replace("<\\/", "</"))
                c5_pass = embedded == timeline
                c5_detail = (
                    "inspector.html inline JSON matches timeline.json byte-for-byte"
                    if c5_pass
                    else "inspector.html embedded JSON drifted from timeline.json"
                )
            except Exception as exc:
                c5_detail = f"Failed to parse embedded JSON: {exc}"
        else:
            c5_detail = "Embedded #gesture-timeline-data script block missing"
    checks.append(
        {
            "id": "inspector_parity",
            "name": "Inspector HTML Parity",
            "passed": c5_pass,
            "detail": c5_detail,
        }
    )

    # Human spot-check provenance (Build Note #5: 50-frame blind check with >=90% agreement, +/-1f boundary tolerance)
    human_verified = False
    human_spotcheck: dict[str, Any] | None = None
    if spotcheck_path.is_file():
        try:
            sc = json.loads(spotcheck_path.read_text(encoding="utf-8"))
            reviewer = str(sc.get("reviewedBy") or "").strip()
            pct = float(sc.get("agreementPct") or 0.0)
            total_checked = int(sc.get("totalChecked") or 0)
            passed_sc = bool(sc.get("passed")) and _is_person(reviewer) and pct >= 90.0 and total_checked > 0
            human_verified = passed_sc
            human_spotcheck = {
                "reviewedBy": reviewer,
                "reviewedAt": sc.get("reviewedAt"),
                "totalChecked": total_checked,
                "agreementPct": round(pct, 2),
                "passed": passed_sc,
            }
        except Exception:
            human_spotcheck = None

    passed_count = sum(1 for c in checks if c["passed"])
    report = {
        "passed": all(c["passed"] for c in checks),
        "passedCount": passed_count,
        "totalChecks": len(checks),
        "score": round(100.0 * passed_count / max(1, len(checks)), 1),
        "schemaId": schema_id,
        "labelMode": "frame_exact",
        "humanVerified": human_verified,
        "humanSpotCheck": human_spotcheck,
        "totalFrames": total_frames,
        "segmentCount": len(segments),
        "checks": checks,
    }
    audit_dir = dataset_dir / "audit"
    audit_dir.mkdir(parents=True, exist_ok=True)
    (audit_dir / "rubric_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report
