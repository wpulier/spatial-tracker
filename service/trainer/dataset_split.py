"""QA-Study-faithful clip-level train vs. held-out gold eval split enforcement.

Strictly obeys `docs/QA_STUDIES.md`:
1. `trainClipIds ∩ evalClipIds == ∅` (zero frame leakage between train and held-out eval).
2. A trained model is `promotable=True` ONLY when every held-out eval clip is `VALID`
   (person-confirmed locked gold) and non-empty.
3. Records per-clip `labelsSha256` fingerprints into model provenance so any later label edit
   makes old evals cleanly detectable.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from datasets.clip_status import clip_status, file_hash, labels_of
from datasets.studies import clip_stage


@dataclass
class ClipSplitValidation:
    train_clip_ids: list[str]
    eval_clip_ids: list[str]
    train_dirs: list[Path]
    eval_dirs: list[Path]
    labels_sha256: dict[str, str]
    clip_statuses: dict[str, str]
    promotable: bool
    promotable_blockers: list[str]


def validate_clip_split(
    study_footage_dir: Path,
    train_clip_ids: list[str] | None = None,
    eval_clip_ids: list[str] | None = None,
) -> ClipSplitValidation:
    if not study_footage_dir.is_dir():
        raise ValueError(f"Study footage directory does not exist: {study_footage_dir}")

    available = {
        p.name: p
        for p in sorted(study_footage_dir.iterdir())
        if p.is_dir() and not p.name.startswith(".")
    }
    if not available:
        raise ValueError("Study has no recorded clips to train on")

    # Auto-split if caller didn't pass explicit lists: deterministic 75/25 clip-level split,
    # reserving VALID gold clips for eval first when >=2 clips exist.
    if not train_clip_ids and not eval_clip_ids:
        all_ids = sorted(available.keys())
        if len(all_ids) < 2:
            train_ids = list(all_ids)
            eval_ids: list[str] = []
        else:
            valid_ids = [cid for cid in all_ids if clip_status(available[cid], clip_stage(available[cid])).get("status") == "VALID"]
            eval_count = max(1, len(all_ids) // 4)
            eval_ids = valid_ids[-eval_count:] if valid_ids else all_ids[-eval_count:]
            eval_set = set(eval_ids)
            train_ids = [cid for cid in all_ids if cid not in eval_set]
            if not train_ids and len(eval_ids) > 1:
                train_ids = [eval_ids.pop(0)]
    else:
        train_ids = [str(c).strip() for c in (train_clip_ids or []) if str(c).strip()]
        eval_ids = [str(c).strip() for c in (eval_clip_ids or []) if str(c).strip()]

    if not train_ids:
        raise ValueError("At least one training clip is required")

    overlap = sorted(set(train_ids) & set(eval_ids))
    if overlap:
        raise ValueError(
            f"Train and held-out eval clip sets MUST be disjoint (overlap: {', '.join(overlap)})"
        )

    missing = [cid for cid in (*train_ids, *eval_ids) if cid not in available]
    if missing:
        raise ValueError(f"Unknown clip ID(s) in study: {', '.join(missing)}")

    labels_sha: dict[str, str] = {}
    statuses: dict[str, str] = {}
    for cid in (*train_ids, *eval_ids):
        cdir = available[cid]
        st = clip_status(cdir, clip_stage(cdir))
        statuses[cid] = str(st.get("status") or "INCOMPLETE")
        _, lbl_path = labels_of(cdir)
        if lbl_path is not None and lbl_path.is_file():
            labels_sha[cid] = file_hash(lbl_path)
        elif (cdir / "boxes.json").is_file():
            labels_sha[cid] = file_hash(cdir / "boxes.json")

    blockers: list[str] = []
    if not eval_ids:
        blockers.append("No held-out eval clips (at least 1 VALID gold eval clip required to promote)")
    for cid in eval_ids:
        if statuses.get(cid) != "VALID":
            blockers.append(f"Held-out eval clip '{cid}' is {statuses.get(cid)} (must be VALID gold to promote)")

    return ClipSplitValidation(
        train_clip_ids=train_ids,
        eval_clip_ids=eval_ids,
        train_dirs=[available[cid] for cid in train_ids],
        eval_dirs=[available[cid] for cid in eval_ids],
        labels_sha256=labels_sha,
        clip_statuses=statuses,
        promotable=len(blockers) == 0,
        promotable_blockers=blockers,
    )
