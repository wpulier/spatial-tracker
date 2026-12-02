"""A study's defaults home: where a winning run's settings go when it is promoted.

App studies (an app's own screens) promote into the app's own defaults file through its goal
file (scripts/study-experiment.mjs --goal). Studies recorded in the Studio Gym promote into the hub's
defaults document (`~/.spatial-tracker/tracker-defaults.json`, the same document Studio saves), at the
place that Gym scenario reads its settings from:

    {"kind": "gym-stack", "stackId": "expert-sky-solo", "scenarioId": "stack-sky-nav"}
        stacks[<stackId>]: modelOverrides, modelParamOverrides, actionBindings, interactionConfig,
        calibrationOverrides, actionShapers
    {"kind": "gym-solo", "categoryId": "hands", "scenarioId": "solo-hands"}
        categoryDefaults[<categoryId>] (the model), modelParams[<model>] (its serving params), and
        gymScenarioOverrides[<scenarioId>]: actionBindings, calibrationOverrides, actionShapers

A setting with no home there is never dropped silently: promotion refuses and names it.

The study's *current defaults* (the baseline every experiment is compared against) are the scenario's
saved defaults as the newest recording stamped them (`savedRecipe`: what the Gym runs on a fresh entry,
without anything tuned live during that session), with the hub's saved values laid over them so a
promotion made since counts. Recordings that predate `savedRecipe` fall back to their live settings.
"""
from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

from .clip_status import read_json

SECTIONS = (
    "modelOverrides",
    "modelParamOverrides",
    "actionBindings",
    "interactionConfig",
    "calibrationOverrides",
    "actionShapers",
    "zoomCurvePreset",
    "activeStackId",
)
# Camera facts, not tuning: a promotion never carries them.
NEVER_PROMOTED = {"calibrationOverrides.mirrorX"}
TARGET_KINDS = ("gym-stack", "gym-solo")


def valid_target(t: Any) -> dict[str, str] | None:
    if not isinstance(t, dict) or t.get("kind") not in TARGET_KINDS:
        return None
    if t["kind"] == "gym-stack" and isinstance(t.get("stackId"), str) and t["stackId"]:
        return {"kind": "gym-stack", "stackId": t["stackId"], "scenarioId": str(t.get("scenarioId") or "")}
    if t["kind"] == "gym-solo" and isinstance(t.get("categoryId"), str) and isinstance(t.get("scenarioId"), str):
        return {"kind": "gym-solo", "categoryId": t["categoryId"], "scenarioId": t["scenarioId"]}
    return None


def describe(target: dict[str, str]) -> str:
    if target["kind"] == "gym-stack":
        return f"Gym stack '{target['stackId']}'"
    return f"Gym solo scenario '{target['scenarioId']}' ({target['categoryId']})"


def _obj(v: Any) -> dict[str, Any]:
    return v if isinstance(v, dict) else {}


def _merge(base: Any, over: Any) -> Any:
    if isinstance(base, dict) and isinstance(over, dict):
        out = dict(base)
        for k, v in over.items():
            out[k] = _merge(base.get(k), v)
        return out
    return copy.deepcopy(over) if over is not None else copy.deepcopy(base)


def recorded_recipe(study_d: Path, *, live: bool = False) -> tuple[dict[str, Any], str | None]:
    """The scenario's saved defaults as the newest recording stamped them (or, with live=True, what was
    actually live in that session), and which clip they came from."""
    best: tuple[str, dict[str, Any], str] | None = None
    footage = study_d / "footage"
    if not footage.is_dir():
        return {}, None
    for cd in footage.iterdir():
        if cd.is_symlink() or not cd.is_dir():
            continue
        run = read_json(cd / "runs" / "as-recorded" / "run.json") or {}
        cfg = _obj(run.get("config"))
        recipe = _obj(cfg.get("recipe")) if live else (_obj(cfg.get("savedRecipe")) or _obj(cfg.get("recipe")))
        if not recipe:
            continue
        at = str(run.get("createdAt") or "")
        if best is None or at > best[0]:
            best = (at, recipe, cd.name)
    return (copy.deepcopy(best[1]), best[2]) if best else ({}, None)


def hub_sections(doc: dict[str, Any] | None, target: dict[str, str], recorded: dict[str, Any]) -> dict[str, Any]:
    """What the hub's defaults document currently says for this target, as recipe sections."""
    doc = doc or {}
    cat_defaults = _obj(doc.get("categoryDefaults"))
    model_params = _obj(doc.get("modelParams"))
    out: dict[str, Any] = {}
    if target["kind"] == "gym-stack":
        stack = next((s for s in doc.get("stacks") or [] if isinstance(s, dict) and s.get("id") == target["stackId"]), None)
        if stack is None:
            return {}
        cats = [c for c in stack.get("categories") or [] if isinstance(c, str)]
        models = {c: cat_defaults[c] for c in cats if c in cat_defaults}
        models.update(_obj(stack.get("modelOverrides")))
        if models:
            out["modelOverrides"] = models
        for k in ("actionBindings", "interactionConfig", "calibrationOverrides", "modelParamOverrides", "actionShapers"):
            if _obj(stack.get(k)):
                out[k] = copy.deepcopy(stack[k])
        return out
    cat = target["categoryId"]
    if cat in cat_defaults:
        out["modelOverrides"] = {cat: cat_defaults[cat]}
        mp = model_params.get(cat_defaults[cat])
        if isinstance(mp, dict) and mp:
            out["modelParamOverrides"] = {cat_defaults[cat]: copy.deepcopy(mp)}
    ov = _obj(_obj(doc.get("gymScenarioOverrides")).get(target["scenarioId"]))
    for k in ("actionBindings", "calibrationOverrides", "actionShapers"):
        if _obj(ov.get(k)):
            out[k] = copy.deepcopy(ov[k])
    return out


def current_defaults(study_d: Path, doc: dict[str, Any] | None, target: dict[str, str]) -> dict[str, Any]:
    recorded, clip = recorded_recipe(study_d)
    live, _ = recorded_recipe(study_d, live=True)
    hub = hub_sections(doc, target, recorded)
    recipe = dict(recorded)
    for k, v in hub.items():
        # The hub's saved values are laid over the recording's, leaf by leaf: a solo scenario's overrides
        # hold only what was promoted (e.g. one binding's primitiveId), so replacing a whole section would
        # drop the rest of what was live.
        recipe[k] = _merge(recorded.get(k), v)
    return {
        "target": target,
        "label": describe(target),
        "recipe": recipe,
        "sha": recipe_sha(recipe),
        "recordedFrom": clip,
        # What that session ran with that isn't saved (tuned live): context for its as-recorded grade.
        "liveUnsaved": [c["path"] for c in diff_leaves(recorded, live)] if live and live is not recorded else [],
        "fromHub": sorted(hub),
        "hubHasTarget": bool(hub) or target["kind"] == "gym-solo" and bool(doc),
    }


def recipe_sha(recipe: dict[str, Any]) -> str:
    """Fingerprint of a recipe's sections: an experiment records it, and a promotion refuses if it moved since."""
    import hashlib

    body = json.dumps({k: recipe.get(k) for k in SECTIONS if recipe.get(k) is not None}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(body.encode("utf-8")).hexdigest()[:16]


def diff_leaves(base: dict[str, Any], cand: dict[str, Any]) -> list[dict[str, Any]]:
    """Leaf-level differences in the recipe sections (same rule as scripts/lib/experiment-matrix.mjs)."""
    out: list[dict[str, Any]] = []

    def walk(a: Any, b: Any, prefix: str) -> None:
        if isinstance(a, dict) or isinstance(b, dict):
            a_, b_ = _obj(a), _obj(b)
            for k in sorted(set(a_) | set(b_)):
                walk(a_.get(k), b_.get(k), f"{prefix}.{k}" if prefix else k)
            return
        if b is not None and json.dumps(a, sort_keys=True) != json.dumps(b, sort_keys=True):
            out.append({"path": prefix, "from": a, "to": b})

    for s in SECTIONS:
        walk(base.get(s), cand.get(s), s)
    return out


def _set(obj: dict[str, Any], keys: list[str], value: Any) -> None:
    for k in keys[:-1]:
        nxt = obj.get(k)
        if not isinstance(nxt, dict):
            nxt = {}
            obj[k] = nxt
        obj = nxt
    obj[keys[-1]] = copy.deepcopy(value)


def _home(doc: dict[str, Any], target: dict[str, str], path: str) -> tuple[list[str] | None, str | None]:
    """Where a leaf change lives in the defaults document: (key path, None) or (None, why not)."""
    if path in NEVER_PROMOTED:
        return None, "camera setting, never promoted"
    section, *rest = path.split(".")
    if target["kind"] == "gym-stack":
        idx = next((i for i, s in enumerate(doc.get("stacks") or []) if isinstance(s, dict) and s.get("id") == target["stackId"]), None)
        if idx is None:
            return None, f"stack '{target['stackId']}' isn't saved on the hub yet (in the Studio Gym, open the stack and press Save to Stack once)"
        if section in ("modelOverrides", "modelParamOverrides", "actionBindings", "interactionConfig", "calibrationOverrides", "actionShapers"):
            return ["stacks", str(idx), section, *rest], None
        return None, f"a Gym stack has no saved '{section}'"
    if section == "modelOverrides":
        if rest[:1] == [target["categoryId"]] and len(rest) == 1:
            return ["categoryDefaults", target["categoryId"]], None
        return None, f"solo {target['categoryId']} only saves the {target['categoryId']} model"
    if section == "modelParamOverrides" and rest:
        return ["modelParams", *rest], None
    if section in ("actionBindings", "calibrationOverrides", "actionShapers"):
        return ["gymScenarioOverrides", target["scenarioId"], section, *rest], None
    return None, f"solo Gym scenarios have no saved '{section}' (record into a stack to tune it)"


def promote_into(doc: dict[str, Any], target: dict[str, str], current: dict[str, Any], run_recipe: dict[str, Any], *, note: str) -> dict[str, Any]:
    """Apply a run's changes to a copy of the defaults document. Refuses if any change has no home."""
    changes = diff_leaves(current, run_recipe)
    if not changes:
        return {"ok": False, "error": "That run's settings already match the current defaults.", "changes": []}
    nxt = copy.deepcopy(doc)
    homeless = []
    for c in changes:
        keys, why = _home(nxt, target, c["path"])
        if keys is None:
            homeless.append({**c, "why": why})
            continue
        c["home"] = ".".join(keys)
        if keys[0] == "stacks":
            stack = nxt["stacks"][int(keys[1])]
            # A stack pins only models that differ from the category default.
            if keys[2] == "modelOverrides" and _obj(nxt.get("categoryDefaults")).get(keys[3]) == c["to"]:
                _obj(stack.get("modelOverrides")).pop(keys[3], None)
                continue
            _set(stack, keys[2:], c["to"])
        else:
            _set(nxt, keys, c["to"])
    if homeless:
        return {
            "ok": False,
            "error": "Not promoted: " + "; ".join(f"{h['path']} ({h['why']})" for h in homeless),
            "changes": changes,
            "homeless": homeless,
        }
    if target["kind"] == "gym-stack":
        idx = next(i for i, s in enumerate(nxt["stacks"]) if s.get("id") == target["stackId"])
        nxt["stacks"][idx]["promotedBenchmarkNote"] = note
    else:
        nxt.setdefault("gymScenarioOverrides", {}).setdefault(target["scenarioId"], {})["promotedNote"] = note
    return {"ok": True, "defaults": nxt, "changes": changes}
