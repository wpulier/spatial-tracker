"""Thin Vault Storage & Markdown Renderer over the Single Canonical JS Scorer.

Per v4.1 architecture: there is strictly ONE canonical versioned scorer across the
entire project (`scripts/lib/in-out-matcher.mjs`, invoked via `scripts/lib/score-trace.mjs`,
`SCORER_VERSION = "2.0.0"`). Python NEVER duplicates F1, IN/OUT, or feel math—it either:
  1. Delegates scoring directly to `node scripts/lib/score-trace.mjs`, or
  2. Persists a pre-scored canonical `evaluation` payload produced by the JS scorer.
"""
from __future__ import annotations

import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from typing import Any

from .vault import DatasetVault

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SCORE_TRACE_CLI = REPO_ROOT / "scripts" / "lib" / "score-trace.mjs"


def load_trace_rows(trace_path: Path | None = None, trace_payload: Any = None) -> list[dict[str, Any]]:
    """Parse JSONL (`live_trace.jsonl`), JSON array, or `{ trace: [...] }` payloads."""
    if trace_payload is not None:
        if isinstance(trace_payload, list):
            return [r for r in trace_payload if isinstance(r, dict)]
        if isinstance(trace_payload, dict):
            if isinstance(trace_payload.get("trace"), list):
                return [r for r in trace_payload["trace"] if isinstance(r, dict)]
            if isinstance(trace_payload.get("rows"), list):
                return [r for r in trace_payload["rows"] if isinstance(r, dict)]
        if isinstance(trace_payload, str):
            text = trace_payload.strip()
            if not text:
                return []
            try:
                return load_trace_rows(trace_payload=json.loads(text))
            except ValueError:
                rows: list[dict[str, Any]] = []
                for line in text.splitlines():
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        obj = json.loads(line)
                        if isinstance(obj, dict):
                            rows.append(obj)
                    except ValueError:
                        continue
                return rows
        return []

    if trace_path is None or not trace_path.is_file():
        return []
    text = trace_path.read_text(encoding="utf-8", errors="replace").strip()
    if not text:
        return []
    if trace_path.suffix.lower() != ".jsonl":
        try:
            return load_trace_rows(trace_payload=json.loads(text))
        except ValueError:
            pass
    rows = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
            if isinstance(obj, dict):
                rows.append(obj)
        except ValueError:
            continue
    return rows


def _invoke_canonical_js_scorer(
    *,
    timeline_path: Path | None = None,
    events_path: Path | None = None,
    trace_path: Path | None = None,
    trace_rows: list[dict[str, Any]] | None = None,
    source_label: str = "external-eval",
    models_used: dict[str, Any] | None = None,
    notes: str = "",
    run_id: str | None = None,
) -> dict[str, Any]:
    node_bin = shutil.which("node")
    if not node_bin:
        raise RuntimeError("Node.js (>=20) is required to run the canonical scorer (scripts/lib/score-trace.mjs).")
    if not SCORE_TRACE_CLI.is_file():
        raise FileNotFoundError(f"Canonical scorer CLI missing at {SCORE_TRACE_CLI}")

    cmd = [node_bin, str(SCORE_TRACE_CLI), "--source", source_label, "--notes", notes]
    if timeline_path and timeline_path.is_file():
        cmd.extend(["--timeline", str(timeline_path)])
    if events_path and events_path.is_file():
        cmd.extend(["--events", str(events_path)])
    if trace_path and trace_path.is_file():
        cmd.extend(["--trace", str(trace_path)])
    if models_used:
        cmd.extend(["--models-json", json.dumps(models_used)])
    if run_id:
        cmd.extend(["--run-id", run_id])

    stdin_bytes = None
    if not (trace_path and trace_path.is_file()):
        stdin_bytes = json.dumps(trace_rows or []).encode("utf-8")

    proc = subprocess.run(
        cmd,
        input=stdin_bytes,
        capture_output=True,
        timeout=30,
        check=False,
    )
    if proc.returncode != 0:
        err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"Canonical JS scorer failed (exit {proc.returncode}): {err_msg}")
    return json.loads(proc.stdout.decode("utf-8"))


def evaluate_trace_against_timeline(
    timeline: dict[str, Any],
    trace_rows: list[dict[str, Any]],
    *,
    source_label: str = "live-capture",
    models_used: dict[str, Any] | None = None,
    notes: str = "",
    run_id: str | None = None,
    schemas_dir: Path | None = None,
) -> dict[str, Any]:
    """Score any trace against an in-memory `timeline` dict via the single canonical JS scorer."""
    _ = schemas_dir  # Kept for signature compatibility
    with tempfile.TemporaryDirectory(prefix="st-eval-") as td:
        tl_p = Path(td) / "timeline.json"
        tl_p.write_text(json.dumps(timeline), encoding="utf-8")
        ev = _invoke_canonical_js_scorer(
            timeline_path=tl_p,
            trace_rows=trace_rows,
            source_label=source_label,
            models_used=models_used,
            notes=notes,
            run_id=run_id,
        )
        ev["markdownReport"] = render_eval_markdown(ev, dataset_title=str(timeline.get("title") or ""))
        return ev


def render_eval_markdown(eval_doc: dict[str, Any], dataset_title: str = "") -> str:
    m = eval_doc.get("metrics") or {}
    nu = m.get("nuance") or {}
    lat = m.get("latencies") or {}
    pc = eval_doc.get("pooledCounts") or {}
    feel = eval_doc.get("feel") or {}
    lines = [
        f"# Truth-vs-Actual Evaluation Scorecard — {dataset_title or eval_doc.get('id', 'dataset')}",
        "",
        f"- **Run ID**: `{eval_doc.get('id')}` · **Scorer**: `v{eval_doc.get('scorerVersion', '2.0.0')}` · **Mode**: `{eval_doc.get('labelMode', 'frame_exact')}`",
        f"- **Source**: `{eval_doc.get('source')}` · **Trace Rows**: `{eval_doc.get('traceRowCount', 0)}` · **Composite (Tie-Breaker)**: `{eval_doc.get('compositeScore', '—')}`",
    ]
    if eval_doc.get("modelsUsed"):
        lines.append(f"- **Models**: `{json.dumps(eval_doc['modelsUsed'])}`")
    if eval_doc.get("notes"):
        lines.append(f"- **Notes**: {eval_doc['notes']}")

    lines.extend(
        [
            "",
            "## Core Metrics",
            "",
            "| Metric | Value |",
            "| :--- | ---: |",
        ]
    )
    if m.get("debouncedMacroF1") is not None:
        lines.append(f"| **Debounced Macro F1** | **{m['debouncedMacroF1']}%** |")
        lines.append(f"| Strict Macro F1 | {m.get('macroF1')}% |")
        lines.append(f"| Lag-Aligned Macro F1 | {m.get('lagAlignedMacroF1')}% (+{m.get('lagMs', 0)}ms) |")
    if pc:
        lines.append(
            f"| Active Event Match | {pc.get('activeEventHits', 0)}/{pc.get('activeEventExpected', 0)} ({pc.get('eventMatchRate', '—')}%) |"
        )
        lines.append(f"| Mid-Event Flickers | {pc.get('totalFlickers', 0)} |")
        lines.append(f"| Select Hits / Misses / Phantoms | {pc.get('selectHits', 0)} / {pc.get('selectMisses', 0)} / {pc.get('phantomSelects', 0)} |")
        lines.append(f"| Dismiss Hits / Misses / Phantoms | {pc.get('dismissHits', 0)} / {pc.get('dismissMisses', 0)} / {pc.get('phantomDismisses', 0)} |")
        lines.append(f"| 0H Dropout Rate | {pc.get('zeroHandDropRate', 0)}% |")
    if nu.get("softPalmRejectionRate") is not None:
        lines.append(f"| Soft-Palm Rejection | {nu['softPalmRejectionRate']}% |")
    if nu.get("nearContactRejectionRate") is not None:
        lines.append(f"| Near-Contact Rejection | {nu['nearContactRejectionRate']}% |")
    if nu.get("flatPadRecallRate") is not None:
        lines.append(f"| Flat-Pad Pinch Recall | {nu['flatPadRecallRate']}% |")
    if nu.get("skewStabilityScore") is not None:
        lines.append(f"| 2H Skew Stability | {nu['skewStabilityScore']}% |")
    if lat.get("onsetMedianMs") is not None or lat.get("releaseMedianMs") is not None:
        lines.append(f"| Median IN / OUT Δ | {lat.get('onsetMedianMs', '—')}ms / {lat.get('releaseMedianMs', '—')}ms |")

    # Report-only Feel Telemetry
    feel_bits = []
    if feel.get("uniqueHandsHz") is not None:
        feel_bits.append(f"uniqueHandsHz={feel['uniqueHandsHz']} Hz")
    if feel.get("releaseDriftFovFrac") is not None:
        feel_bits.append(
            f"releaseDrift={feel.get('releaseDriftDeg', '—')}° ({round(feel['releaseDriftFovFrac'] * 100, 2)}% FOV, report-only)"
        )
    if feel.get("zoomStaircaseMaxLog") is not None:
        feel_bits.append(f"zoomStaircaseMaxLog={feel['zoomStaircaseMaxLog']}")
    if feel.get("aimJitterNorm") is not None:
        feel_bits.append(f"aimJitterNorm={feel['aimJitterNorm']}")
    if feel_bits:
        lines.extend(["", f"- **Report-Only Telemetry**: {' · '.join(feel_bits)}"])

    dis = eval_doc.get("disagreements") or []
    lines.extend(["", f"## Disagreements ({len(dis)})", ""])
    if not dis:
        lines.append("_0 disagreements!_")
    else:
        lines.extend(
            [
                "| ID | Kind | Frames | Timecode | Truth | Actual |",
                "| :--- | :--- | :--- | :--- | :--- | :--- |",
            ]
        )
        for d in dis[:40]:
            lines.append(
                f"| `{d.get('id')}` | `{d.get('kind')}` | `F{int(d.get('inFrame') or 1):04d}–F{int(d.get('outFrame') or 1):04d}` | `{d.get('inTimecode')}–{d.get('outTimecode')}` | `{d.get('truthState')}` | `{d.get('predictedState')}` |"
            )
    return "\n".join(lines) + "\n"


def run_and_save_eval(
    vault: DatasetVault,
    dataset_id: str,
    *,
    trace_path: Path | None = None,
    trace_payload: Any = None,
    precomputed_eval: dict[str, Any] | None = None,
    source_label: str = "live-capture",
    models_used: dict[str, Any] | None = None,
    notes: str = "",
) -> dict[str, Any]:
    """Score a trace via the single canonical JS scorer (or store a pre-scored eval) into `evals/`."""
    found = vault.find_dataset(dataset_id)
    if not found:
        return {"ok": False, "error": f"Dataset '{dataset_id}' not found"}
    stage, d = found

    tl_path = d / "timeline.json"
    ev_path = d / "events.json"
    if not tl_path.is_file() and not ev_path.is_file():
        return {"ok": False, "error": "Dataset has neither timeline.json nor events.json — run Forge or save events.json first."}

    if precomputed_eval is not None and isinstance(precomputed_eval, dict):
        eval_doc = dict(precomputed_eval)
    else:
        resolved_trace = trace_path
        trace_rows: list[dict[str, Any]] | None = None
        if trace_payload is not None:
            trace_rows = load_trace_rows(trace_payload=trace_payload)
        elif resolved_trace is None:
            default_lt = d / "live_trace.jsonl"
            if default_lt.is_file():
                resolved_trace = default_lt
        if resolved_trace is None and not trace_rows:
            return {"ok": False, "error": "No trace rows found to evaluate (missing live_trace.jsonl or trace payload)."}
        if resolved_trace is not None and not resolved_trace.is_file():
            return {"ok": False, "error": f"Trace file not found: {resolved_trace}"}

        eval_doc = _invoke_canonical_js_scorer(
            # Human-confirmed events.json wins over a Forge-drafted (model oracle) timeline.json.
            timeline_path=tl_path if (tl_path.is_file() and not ev_path.is_file()) else None,
            events_path=ev_path if ev_path.is_file() else None,
            trace_path=resolved_trace if trace_rows is None else None,
            trace_rows=trace_rows,
            source_label=source_label,
            models_used=models_used,
            notes=notes,
        )

    # Which labels (and what kind of clip) this score stood on, so pages can mark it official,
    # exploratory, or superseded once the labels change.
    from .clip_status import clip_status

    st = clip_status(d, stage)
    eval_doc.setdefault("labelsSha256", st["labelsSha256"])
    eval_doc.setdefault("clipStatusAtScore", st["status"])

    evals_dir = d / "evals"
    evals_dir.mkdir(parents=True, exist_ok=True)
    safe_id = str(eval_doc.get("id") or "eval").replace("/", "_").replace("..", "_")
    eval_doc["id"] = safe_id
    (evals_dir / f"{safe_id}.json").write_text(json.dumps(eval_doc, indent=2), encoding="utf-8")
    vault._changed(d, stage, "scored", source=eval_doc.get("source"), evalId=safe_id, clipStatus=st["status"], labelsSha256=st["labelsSha256"])

    title = d.name
    if (d / "manifest.json").is_file():
        try:
            title = json.loads((d / "manifest.json").read_text(encoding="utf-8")).get("title") or title
        except Exception:
            pass
    md = render_eval_markdown(eval_doc, dataset_title=title)
    (evals_dir / f"{safe_id}.md").write_text(md, encoding="utf-8")

    return {
        "ok": True,
        "eval": eval_doc,
        "markdown": md,
        "summary": vault._summarize_dir(stage, d),
    }
