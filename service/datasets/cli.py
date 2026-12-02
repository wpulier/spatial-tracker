#!/usr/bin/env python3
"""CLI for Spatial Tracker Ground-Truth Dataset Vault, A-Z Forge & Truth-vs-Actual Evaluator.

Examples:
  python3 -m datasets.cli list
  python3 -m datasets.cli import --raw /path/to/clip.mov [--overlay /path/to/ov.webm] [--schema hand-4state-v1]
  python3 -m datasets.cli forge <dataset-id>
  python3 -m datasets.cli verify <dataset-id> [--force]
  python3 -m datasets.cli eval <dataset-id> [--trace /path/to/trace.json] [--source telescope-motor]
  python3 -m datasets.cli seed-ref --dir /Users/willpulier/Desktop/telescopemotorref
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

SERVICE_DIR = Path(__file__).resolve().parent.parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from datasets.evaluator import run_and_save_eval
from datasets.forge import forge_dataset
from datasets.vault import DatasetVault


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Spatial Tracker Ground-Truth Dataset Vault CLI")
    parser.add_argument("--vault", type=Path, default=None, help="Override datasets vault directory")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("list", help="List all datasets across untagged / staging / verified")

    p_imp = sub.add_parser("import", help="Import raw footage (+ optional overlay/trace) into untagged/")
    p_imp.add_argument("--raw", required=True, type=Path, help="Path to raw video (.mov/.mp4/.webm)")
    p_imp.add_argument("--overlay", type=Path, default=None, help="Optional paired overlay recording")
    p_imp.add_argument("--trace", type=Path, default=None, help="Optional live_trace.jsonl")
    p_imp.add_argument("--id", dest="dataset_id", default=None, help="Optional explicit dataset slug")
    p_imp.add_argument("--title", default=None, help="Human-readable title")
    p_imp.add_argument("--schema", default="hand-4state-v1", help="Label grammar schema ID")
    p_imp.add_argument("--tags", default="", help="Comma-separated tags")

    p_forge = sub.add_parser("forge", help="Run full A-Z Forge pipeline (frames + oracle + microscope + timeline)")
    p_forge.add_argument("dataset_id", help="Dataset ID in untagged/ or staging/")
    p_forge.add_argument("--schema", default=None, help="Override label grammar schema ID")

    p_ver = sub.add_parser("verify", help="Run Quality Rubric gate and promote staging -> verified")
    p_ver.add_argument("dataset_id", help="Dataset ID")
    p_ver.add_argument("--force", action="store_true", help="Skip unreviewed-candidates check")

    p_eval = sub.add_parser("eval", help="Score captured live_trace or external trace.json vs Ground Truth")
    p_eval.add_argument("dataset_id", help="Dataset ID")
    p_eval.add_argument("--trace", type=Path, default=None, help="Path to trace.json / live_trace.jsonl (defaults to captured live_trace.jsonl)")
    p_eval.add_argument("--source", default="external-eval", help="Eval source label (e.g. telescope-motor-sim)")
    p_eval.add_argument("--notes", default="", help="Optional notes")

    p_seed = sub.add_parser("seed-ref", help="Seed a pre-validated reference directory (e.g. IMG_7850) into verified/")
    p_seed.add_argument("--dir", required=True, type=Path, help="Reference directory containing gesture_timeline.json")
    p_seed.add_argument("--id", dest="dataset_id", default="telescope-hand-gestures-01")
    p_seed.add_argument("--title", default="IMG_7850 — Hand Gestures Golden Benchmark #1")

    args = parser.parse_args(argv)
    vault = DatasetVault(args.vault)

    if args.cmd == "list":
        cat = vault.list_datasets()
        print(f"Vault: {cat['vaultDir']}")
        print(f"Counts: untagged={cat['counts']['untagged']} | staging={cat['counts']['staging']} | verified={cat['counts']['verified']}")
        for st in ("verified", "staging", "untagged"):
            items = cat["byStage"][st]
            if not items:
                continue
            print(f"\n[{st.upper()}]")
            for it in items:
                ev = it.get("latestEval")
                ev_s = f" | F1={ev['macroF1']}%" if ev and ev.get("macroF1") is not None else ""
                print(
                    f"  {it['id']:34s} | {it['totalFrames']:4d}f ({it['durationSec']:5.2f}s) | {it['segmentCount']:2d} segs | {it['schemaId']}{ev_s}"
                )
        return 0

    if args.cmd == "import":
        tags = [t.strip() for t in args.tags.split(",") if t.strip()]
        res = vault.ingest_untagged(
            dataset_id=args.dataset_id,
            title=args.title or args.raw.stem,
            schema_id=args.schema,
            raw_path=args.raw,
            raw_ext=args.raw.suffix or ".mov",
            overlay_path=args.overlay,
            overlay_ext=args.overlay.suffix if args.overlay else ".webm",
            live_trace_path=args.trace,
            tags=tags,
            source_origin="cli-import",
        )
        print(json.dumps(res, indent=2))
        return 0

    if args.cmd == "forge":
        def _cb(stage: str, pct: int, msg: str) -> None:
            print(f"[{pct:3d}%] ({stage}) {msg}", flush=True)

        res = forge_dataset(vault, args.dataset_id, schema_id=args.schema, progress_cb=_cb)
        if not res.get("ok"):
            print(f"ERROR: {res.get('error')}", file=sys.stderr)
            return 1
        s = res["summary"]
        print(f"\nForged {s['id']} -> {s['stage']}/ ({s['totalFrames']}f, {s['segmentCount']} segs, {res['candidatesCount']} edge candidates)")
        print(f"Rubric: {res['rubricReport']['passedCount']}/{res['rubricReport']['totalChecks']} passed")
        return 0

    if args.cmd == "verify":
        res = vault.promote_to_verified(args.dataset_id, force=args.force)
        print(json.dumps(res, indent=2))
        return 0 if res.get("ok") else 1

    if args.cmd == "eval":
        res = run_and_save_eval(
            vault,
            args.dataset_id,
            trace_path=args.trace,
            source_label=args.source,
            notes=args.notes,
        )
        if not res.get("ok"):
            print(f"ERROR: {res.get('error')}", file=sys.stderr)
            return 1
        print(res["eval"]["markdownReport"])
        print(f"\nSaved eval JSON -> {res['path']}")
        return 0

    if args.cmd == "seed-ref":
        res = vault.seed_from_reference_dir(args.dir, dataset_id=args.dataset_id, title=args.title)
        print(json.dumps(res, indent=2))
        return 0 if res.get("ok") else 1

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
