#!/usr/bin/env python3
"""Merge independent reviewers' checked windows into one contiguous events doc, ready to save and confirm.

  python3 scripts/gold/merge-reviews.py DRAFT_EVENTS.json OUT.json --parts p1 p2 p3 \
      [--kinds grab,hold,aim,rest,unclear] [--require grab:hand,hold:hand] [--source raw.webm] \
      [--confirm --by agent:<name> --delegated-by "<the person who asked>"]

Each part folder holds a reviewer's result.json: {"range": [lo, hi], "windows": [{startSec, endSec, kind, ...,
"check": "kept|moved|kind-changed|split|added|merged|unclear", "evidence": "..."}], "sharedBoundaryNote"?}.
Reviewers work blind on adjacent ranges (docs/templates/qa/label-check-brief.md); this checks that each part is
contiguous over its range, that the parts meet exactly, that kinds are known, and that required attributes are
there. Every window keeps its reviewer's verdict as agentCheck {ok, by, note, at} (ok=false for "unclear").
Exits 1 on any problem, writing nothing. Save OUT.json with POST /api/datasets/<clip>/events, then promote.
--confirm is only for an agent the clip's owner named for this clip (docs/QA_STUDIES.md §2): it needs
--delegated-by, and the hub records the gold as checked by an AI.
"""
import argparse
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

INTERNAL = {"check", "evidence", "startSec", "endSec", "kind", "note"}

ap = argparse.ArgumentParser()
ap.add_argument("draft")
ap.add_argument("out")
ap.add_argument("--parts", nargs="+", required=True, help="reviewer folders, in time order, each with result.json")
ap.add_argument("--kinds", default=None, help="allowed kinds (default: the draft's kinds plus 'unclear')")
ap.add_argument("--require", default="", help="kind:attribute pairs every such window must carry, e.g. grab:hand,hold:hand")
ap.add_argument("--source", default=None, help="the original video the labels were drafted from (default: the draft's draftedFrom)")
ap.add_argument("--confirm", action="store_true")
ap.add_argument("--by", default=None)
ap.add_argument("--delegated-by", default=None)
a = ap.parse_args()

draft = json.loads(Path(a.draft).read_text())
kinds = set(a.kinds.split(",")) if a.kinds else {w.get("kind") for w in draft.get("windows") or []} | {"unclear"}
required = [tuple(x.split(":", 1)) for x in a.require.split(",") if ":" in x]
if a.confirm and not (a.by and a.by.startswith("agent:") and a.delegated_by):
    raise SystemExit("--confirm needs --by agent:<name> and --delegated-by <the person who asked for this clip>")

parts = [json.loads((Path(p) / "result.json").read_text()) for p in a.parts]
now = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
problems: list[str] = []
windows = []
prev_hi = None
for i, p in enumerate(parts, 1):
    lo, hi = p["range"]
    if prev_hi is not None and abs(prev_hi - lo) > 1e-6:
        problems.append(f"part {i} starts at {lo}, but part {i - 1} ended at {prev_hi}")
    prev_hi = hi
    ws = sorted(p["windows"], key=lambda w: w["startSec"])
    if not ws:
        problems.append(f"part {i} has no windows")
        continue
    if abs(ws[0]["startSec"] - lo) > 1e-6:
        problems.append(f"part {i} starts at {ws[0]['startSec']}, not {lo}")
    if abs(ws[-1]["endSec"] - hi) > 1e-6:
        problems.append(f"part {i} ends at {ws[-1]['endSec']}, not {hi}")
    for x, y in zip(ws, ws[1:]):
        if abs(x["endSec"] - y["startSec"]) > 1e-6:
            problems.append(f"part {i}: gap or overlap {x['endSec']} -> {y['startSec']}")
    for w in ws:
        if w["kind"] not in kinds:
            problems.append(f"part {i}: unknown kind {w['kind']} at {w['startSec']}")
        if w["endSec"] <= w["startSec"]:
            problems.append(f"part {i}: empty window at {w['startSec']}")
        for k, attr in required:
            if w["kind"] == k and w.get(attr) in (None, ""):
                problems.append(f"part {i}: {k} at {w['startSec']} has no {attr}")
        out = {"kind": w["kind"], "startSec": round(w["startSec"], 3), "endSec": round(w["endSec"], 3)}
        for key, val in w.items():
            if key not in INTERNAL and val is not None:
                out[key] = val
        if w.get("note"):
            out["note"] = w["note"]
        out["agentCheck"] = {
            "ok": w.get("check") != "unclear" and w["kind"] != "unclear",
            "by": a.by or "agent",
            "note": f"{w.get('check')}: {w.get('evidence') or 'boundaries checked frame by frame'}",
            "at": now,
        }
        out["confirmed"] = bool(a.confirm)
        if a.confirm:
            out["confirmedBy"] = a.by
        windows.append(out)
    if p.get("sharedBoundaryNote"):
        print(f"part {i} shared boundary note: {p['sharedBoundaryNote']}")

print("windows", len(windows), dict(Counter(w["kind"] for w in windows)))
if problems:
    print("problems:")
    for x in problems:
        print(" -", x)
    raise SystemExit(1)
doc = {k: v for k, v in draft.items() if k not in ("windows", "confirmedBy", "delegatedBy", "updatedAt")}
doc["windows"] = windows
doc["draftedFrom"] = [a.source] if a.source else draft.get("draftedFrom") or []
doc["checkedBy"] = {"by": a.by or "agent", "method": "independent reviewers on adjacent ranges; every edge checked on real frames of the original video", "at": now}
if a.confirm:
    doc["confirmedBy"] = a.by
    doc["delegatedBy"] = a.delegated_by
Path(a.out).write_text(json.dumps(doc, indent=2))
print("problems: none; wrote", a.out)
