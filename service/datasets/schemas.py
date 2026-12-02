"""Pluggable ground-truth label grammars & trace-to-state adapters.

100% domain-agnostic: supports the default 4-state hand gesture grammar
(`hand-4state-v1`), extended multi-action grammars (`sky-6action-v1`),
multi-person operator-isolation grammars (`bystander-isolation-v1`), and
arbitrary user-defined JSON grammars stored under `<vault>/schemas/*.json`.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any


BUILTIN_SCHEMAS: dict[str, dict[str, Any]] = {
    "hand-4state-v1": {
        "id": "hand-4state-v1",
        "version": "1.0",
        "name": "4-State Hand Gesture Grammar",
        "description": (
            "Exhaustive mutually-exclusive 4-state hand grammar: "
            "Double Pinch (Zoom) > Pinch (Pan/Drag) > Palm (Cursor) > Rest."
        ),
        "modalities": ["hands"],
        "exhaustive": True,
        "mutuallyExclusive": True,
        "contactCriterion": (
            "A hand is PINCHED on frame f if and only if thumb pad and index finger pad "
            "have actual visible skin-to-skin contact (zero air/background gap), verified "
            "at 2.5x–3.5x native-pixel magnification."
        ),
        "channels": [
            {"id": "leftPinched", "label": "Screen-Left Hand Contact", "short": "L"},
            {"id": "rightPinched", "label": "Screen-Right Hand Contact", "short": "R"},
            {"id": "palmRaised", "label": "Open/Soft Palm Raised", "short": "P", "default": True},
        ],
        "states": [
            {
                "state": "double_pinch",
                "priority": 1,
                "label": "Double Pinch / Zoom",
                "short": "ZOOM",
                "action": "zoom",
                "color": "#c084fc",
                "rule": "Both hands physically pinched simultaneously (L=1 & R=1) -> Zoom in / out.",
            },
            {
                "state": "pinch",
                "priority": 2,
                "label": "Pinch / Pan",
                "short": "PINCH",
                "action": "pan_drag",
                "color": "#f59e0b",
                "rule": "Exactly one hand physically pinched (L=1 ^ R=1), even if opposite palm is up -> Drag / Pan.",
            },
            {
                "state": "palm",
                "priority": 3,
                "label": "Palm / Cursor",
                "short": "PALM",
                "action": "cursor",
                "color": "#38bdf8",
                "rule": "One or two open/soft palms raised with neither hand physically pinched -> Cursor.",
            },
            {
                "state": "rest",
                "priority": 4,
                "label": "Rest",
                "short": "REST",
                "action": "rest",
                "color": "#64748b",
                "rule": "No open palm raised and no pinch active -> Rest / Idle.",
            },
        ],
        "thresholds": {
            "draftPinchEnter": 0.14,
            "draftPinchHold": 0.165,
            "openAnomalyBelow": 0.25,
            "contactAnomalyAbove": 0.145,
            "softPalmBelow": 0.55,
            "closingImpulseDelta": -0.14,
            "skewMaxFrames": 2,
            "recommendedControllerDebounceMs": 80,
        },
    },
    "sky-6action-v1": {
        "id": "sky-6action-v1",
        "version": "1.0",
        "name": "6-Action Spatial Control Grammar",
        "description": (
            "Extends 4-state hand grammar with explicit depth-poke Select and head-shake Deselect events."
        ),
        "modalities": ["hands", "face", "depth"],
        "exhaustive": True,
        "mutuallyExclusive": True,
        "contactCriterion": (
            "Zero-gap skin-to-skin pinch contact for pan/zoom; forward Z-thrust peak for depth_poke; "
            "rapid lateral yaw reversal for head_shake."
        ),
        "channels": [
            {"id": "leftPinched", "label": "Screen-Left Hand Contact", "short": "L"},
            {"id": "rightPinched", "label": "Screen-Right Hand Contact", "short": "R"},
            {"id": "palmRaised", "label": "Open/Soft Palm Raised", "short": "P", "default": True},
            {"id": "depthPoke", "label": "Depth-Poke Select", "short": "Z"},
            {"id": "headShake", "label": "Head-Shake Deselect", "short": "H"},
        ],
        "states": [
            {
                "state": "head_shake",
                "priority": 1,
                "label": "Head Shake / Close",
                "short": "CLOSE",
                "action": "deselect",
                "color": "#fb7185",
                "rule": "Deliberate rapid head-shake gesture -> Deselect / Close.",
            },
            {
                "state": "depth_poke",
                "priority": 2,
                "label": "Depth Poke / Select",
                "short": "SELECT",
                "action": "select",
                "color": "#34d399",
                "rule": "Forward hand/finger depth-push -> Select target.",
            },
            {
                "state": "double_pinch",
                "priority": 3,
                "label": "Double Pinch / Zoom",
                "short": "ZOOM",
                "action": "zoom",
                "color": "#c084fc",
                "rule": "Both hands physically pinched simultaneously -> Zoom.",
            },
            {
                "state": "pinch",
                "priority": 4,
                "label": "Pinch / Pan",
                "short": "PINCH",
                "action": "pan_drag",
                "color": "#f59e0b",
                "rule": "Single-hand physical pinch -> Drag / Pan.",
            },
            {
                "state": "palm",
                "priority": 5,
                "label": "Palm / Cursor",
                "short": "PALM",
                "action": "cursor",
                "color": "#38bdf8",
                "rule": "One or two open palms raised -> Cursor / Aim.",
            },
            {
                "state": "rest",
                "priority": 6,
                "label": "Rest",
                "short": "REST",
                "action": "rest",
                "color": "#64748b",
                "rule": "No active gesture -> Rest.",
            },
        ],
        "thresholds": {
            "draftPinchEnter": 0.14,
            "draftPinchHold": 0.165,
            "openAnomalyBelow": 0.25,
            "contactAnomalyAbove": 0.145,
            "softPalmBelow": 0.55,
            "closingImpulseDelta": -0.14,
            "skewMaxFrames": 2,
            "recommendedControllerDebounceMs": 80,
        },
    },
    "bystander-isolation-v1": {
        "id": "bystander-isolation-v1",
        "version": "1.0",
        "name": "Multi-Person Isolation & Anti-Hijack Grammar",
        "description": (
            "Labels operator-lock robustness when bystanders enter, cross paths, or wave in background."
        ),
        "modalities": ["subjects", "hands", "pose"],
        "exhaustive": True,
        "mutuallyExclusive": True,
        "contactCriterion": "Visual presence & crossing/occlusion of secondary subjects relative to primary operator.",
        "channels": [
            {"id": "primaryPresent", "label": "Primary Operator Visible", "short": "P1", "default": True},
            {"id": "bystanderPresent", "label": "Bystander Visible", "short": "B"},
            {"id": "bystanderGesturing", "label": "Bystander Waving / Hijack Attempt", "short": "H"},
        ],
        "states": [
            {
                "state": "hijack_attempt",
                "priority": 1,
                "label": "Bystander Hijack Attempt",
                "short": "HIJACK",
                "action": "reject_bystander",
                "color": "#fb7185",
                "rule": "Bystander raises hand or waves while primary operator is active.",
            },
            {
                "state": "bystander_present",
                "priority": 2,
                "label": "Bystander Present",
                "short": "MULTI",
                "action": "hold_lock",
                "color": "#f59e0b",
                "rule": "2+ subjects in frame; primary operator lock must stay stable.",
            },
            {
                "state": "primary_only",
                "priority": 3,
                "label": "Primary Operator Only",
                "short": "SOLO",
                "action": "track_primary",
                "color": "#38bdf8",
                "rule": "Single primary operator visible.",
            },
            {
                "state": "empty",
                "priority": 4,
                "label": "Empty Frame",
                "short": "EMPTY",
                "action": "idle",
                "color": "#64748b",
                "rule": "No tracked subjects in frame.",
            },
        ],
        "thresholds": {
            "skewMaxFrames": 2,
            "recommendedControllerDebounceMs": 80,
        },
    },
}


def load_custom_schemas(schemas_dir: Path | None) -> dict[str, dict[str, Any]]:
    custom: dict[str, dict[str, Any]] = {}
    if not schemas_dir or not schemas_dir.is_dir():
        return custom
    for p in sorted(schemas_dir.glob("*.json")):
        try:
            doc = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(doc, dict) and isinstance(doc.get("id"), str) and isinstance(doc.get("states"), list):
                custom[doc["id"]] = doc
        except Exception:
            continue
    return custom


def list_schemas(schemas_dir: Path | None = None) -> list[dict[str, Any]]:
    merged = dict(BUILTIN_SCHEMAS)
    merged.update(load_custom_schemas(schemas_dir))
    return list(merged.values())


def get_schema(schema_id: str, schemas_dir: Path | None = None) -> dict[str, Any]:
    custom = load_custom_schemas(schemas_dir)
    if schema_id in custom:
        return custom[schema_id]
    if schema_id in BUILTIN_SCHEMAS:
        return BUILTIN_SCHEMAS[schema_id]
    return BUILTIN_SCHEMAS["hand-4state-v1"]


def state_meta_map(schema: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {s["state"]: s for s in schema.get("states", [])}


def derive_hand4_state(left_pinched: bool, right_pinched: bool, palm_raised: bool = True) -> str:
    if left_pinched and right_pinched:
        return "double_pinch"
    if left_pinched or right_pinched:
        return "pinch"
    return "palm" if palm_raised else "rest"


def map_trace_row_to_state(row: dict[str, Any], schema_id: str = "hand-4state-v1") -> str:
    """Map either a Spatial Tracker `live_trace.jsonl` row OR a consumer `trace.json` row
    (e.g., Telescope `scripts/sim-footage.mjs`) into the schema's canonical state label.
    """
    if not isinstance(row, dict):
        return "rest" if schema_id != "bystander-isolation-v1" else "empty"

    # Direct pre-labeled override if provided by a custom evaluator
    explicit = row.get("predictedState")
    if isinstance(explicit, str) and explicit:
        return explicit

    if schema_id == "bystander-isolation-v1":
        sc = int(row.get("subjectsCount") or len(row.get("subjects") or []))
        if sc <= 0:
            return "empty"
        if sc >= 2:
            if row.get("bystanderGesturing") or row.get("blockReason"):
                return "hijack_attempt"
            return "bystander_present"
        return "primary_only"

    gesture = str(row.get("gesture") or "").strip().lower()
    active_ch = str(row.get("activeChannel") or "").strip().lower()
    controls = row.get("controls") if isinstance(row.get("controls"), dict) else {}
    if not gesture and isinstance(controls.get("gesture"), str):
        gesture = controls["gesture"].strip().lower()
    if not active_ch and isinstance(controls.get("activeChannel"), str):
        active_ch = controls["activeChannel"].strip().lower()

    if schema_id == "sky-6action-v1":
        if active_ch == "close" or gesture in ("shake-cancel", "swipe-away", "head-shake"):
            return "head_shake"
        if active_ch == "select" or gesture in ("depth-poke", "depth-glass-poke"):
            return "depth_poke"

    # 1. Double Pinch / Zoom
    if (
        gesture in ("two-hand-scale", "two-hand-pinch", "double_pinch", "double-pinch")
        or active_ch == "zoom"
        or bool(controls.get("twoHandScaleActive"))
    ):
        return "double_pinch"

    # 2. Single-Hand Pinch / Pan
    if (
        gesture in ("grab-pan", "pinch-drag", "pinch-tap", "pinch-down", "pinch-grab", "pinch")
        or active_ch in ("pan", "grabthrow")
        or bool(controls.get("pinchActive"))
    ):
        return "pinch"

    # 3. Palm / Cursor (1 or 2 hands active / raised)
    hands_count = row.get("handsCount")
    if hands_count is None and isinstance(row.get("hands"), list):
        hands_count = len(row["hands"])
    hands_count_i = int(hands_count or 0)

    if (
        gesture in ("open-palm", "palm", "point", "relaxed-hand", "aim", "cursor", "hover")
        or active_ch == "aim"
        or (hands_count_i >= 1 and gesture not in ("rest", "hands-rested"))
    ):
        return "palm"

    return "rest"
