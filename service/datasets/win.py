"""What counts as a win in a study (docs/QA_STUDIES.md › What counts as a win).

A study's `win` says which measurements must get better (targets) and which must not get worse (guards), with
how much counts, in the scorer's own plain words (scripts/lib/scorers/metrics/<scorer>.json). An agent drafts
it from the study's goal; a person confirms it on the study page, the same way they confirm gold labels.
Experiments are judged by the confirmed win and log its fingerprint; a result judged under a win that wasn't
confirmed, or has changed since, never promotes.

    "win": {
      "targets": [{"metric": "missedGrabs", "minGain": 1, "margin": 0}, {"metric": "holdJitterMilli", "minGainPct": 15, "minGainFloor": 0.05, "marginPct": 10}],
      "guards":  [{"metric": "falseGrabs", "margin": 0}, {"metric": "medianTakeHoldMs", "margin": 60, "limit": 300}],
      "why": "...", "draftedBy": "agent:claude", "draftedAt": "...", "sha": "<16 hex>",
      "confirmed": {"by": "<person>", "at": "...", "sha": "<the sha they confirmed>"} | null
    }
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
CATALOG_DIR = REPO_ROOT / "scripts" / "lib" / "scorers" / "metrics"

# How every exact experiment is judged, whatever the study (scripts/study-experiment.mjs). Shown with each win.
JUDGING = [
    "Each config is an exact replay of every recording's own engine tape, so it's what the app would have done live on the same hand motion.",
    "The judged footage is split into two halves with half the labelled events each. A change wins only if it wins on both halves, on footage no earlier experiment used.",
    "On a half, a change wins when at least one target gets better by its amount and nothing listed here (targets included) gets worse by more than its allowance. The two halves may be won on different targets.",
    "A half with nothing to improve on a target (for example, no missed pinches with the current defaults) can't be won on that target.",
    "Percentages are of the current defaults' value on that half.",
]

_NUM_KEYS = ("minGain", "minGainPct", "minGainFloor", "margin", "marginPct", "limit")


def catalog(scorer: str | None) -> dict[str, Any] | None:
    f = CATALOG_DIR / f"{scorer or 'gesture-events'}.json"
    try:
        return json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _num(v: Any, what: str) -> float:
    try:
        x = float(v)
    except (TypeError, ValueError):
        raise ValueError(f"{what} must be a number") from None
    if x < 0:
        raise ValueError(f"{what} can't be negative")
    return int(x) if x == int(x) else x


def normalize(body: dict[str, Any], cat: dict[str, Any] | None) -> dict[str, Any]:
    """The judged content of a win (targets and guards), checked against the scorer's metrics and filled in
    with the scorer's suggested amounts where none is given. Raises ValueError on anything unclear."""
    metrics = (cat or {}).get("metrics") or {}
    out: dict[str, list[dict[str, Any]]] = {"targets": [], "guards": []}
    seen: set[str] = set()
    for role in ("targets", "guards"):
        for raw in body.get(role) or []:
            item = {"metric": raw} if isinstance(raw, str) else dict(raw or {})
            m = str(item.get("metric") or "").strip()
            if not m:
                raise ValueError(f"every {role[:-1]} needs a metric")
            if metrics and m not in metrics:
                raise ValueError(f"unknown metric '{m}' for this study's scorer (known: {', '.join(sorted(metrics))})")
            if m in seen:
                raise ValueError(f"'{m}' is listed twice (a target is already guarded: it may not get worse)")
            seen.add(m)
            sug = (metrics.get(m) or {}).get("suggest") or {}
            clean: dict[str, Any] = {"metric": m}
            if role == "targets":
                if "minGain" not in item and "minGainPct" not in item:
                    item.update({k: sug[k] for k in ("minGain", "minGainPct", "minGainFloor") if k in sug})
                if "minGain" not in item and "minGainPct" not in item:
                    raise ValueError(f"target '{m}' needs an amount: minGain (absolute) or minGainPct (percent of the defaults)")
            if "margin" not in item and "marginPct" not in item:
                item.update({k: sug[k] for k in ("margin", "marginPct") if k in sug})
                if "margin" not in item and "marginPct" not in item:
                    item["margin"] = 0
            for k in _NUM_KEYS:
                if k in item and item[k] is not None:
                    clean[k] = _num(item[k], f"{m}.{k}")
            # Where it comes from in the person's words: pain point id(s), or the study's ideal / question / success line.
            if item.get("pain"):
                clean["pain"] = str(item["pain"]).strip()
            if isinstance(item.get("pains"), list):
                pids = list(dict.fromkeys(str(x).strip() for x in item["pains"] if str(x).strip()))
                if len(pids) == 1 and "pain" not in clean:
                    clean["pain"] = pids[0]
                elif pids:
                    clean["pains"] = pids
            if item.get("from") in ("question", "success", "ideal"):
                clean["from"] = item["from"]
            out[role].append(clean)
    if not out["targets"]:
        raise ValueError("a win needs at least one target: something that must get better")
    return out


def win_sha(content: dict[str, Any]) -> str:
    """Fingerprint of what's judged (targets and guards only; wording and names don't change it)."""
    core = {"targets": content.get("targets") or [], "guards": content.get("guards") or []}
    return hashlib.sha256(json.dumps(core, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:16]


def status(win: dict[str, Any] | None) -> str:
    """none | draft (never confirmed) | confirmed | changed (edited since a person confirmed it)."""
    if not isinstance(win, dict) or not win.get("targets"):
        return "none"
    conf = win.get("confirmed") or {}
    if not conf:
        return "draft"
    return "confirmed" if conf.get("sha") == win_sha(win) else "changed"


def _fmt(x: Any) -> str:
    return f"{x:g}" if isinstance(x, (int, float)) else str(x)


def _label(m: str, cat: dict[str, Any] | None) -> tuple[str, str, str]:
    meta = ((cat or {}).get("metrics") or {}).get(m) or {}
    return meta.get("label") or m, meta.get("better") or "lower", meta.get("unit") or ""


def _is_count(unit: str) -> bool:
    """Plain counts ("pinches", "frames") read without their unit: "at least 1 fewer"."""
    return bool(unit) and unit.isalpha() and unit.islower() and unit not in ("ms", "points")


def target_text(t: dict[str, Any], cat: dict[str, Any] | None) -> str:
    label, better, unit = _label(t["metric"], cat)
    if "minGainPct" in t:
        amt = f"at least {_fmt(t['minGainPct'])}% {'lower' if better == 'lower' else 'higher'}"
        if t.get("minGainFloor"):
            amt += f" (and by at least {_fmt(t['minGainFloor'])}{'' if _is_count(unit) else ' ' + unit})"
    elif _is_count(unit) or not unit:
        amt = f"at least {_fmt(t.get('minGain', 0))} {'fewer' if better == 'lower' else 'more'}"
    else:
        amt = f"at least {_fmt(t.get('minGain', 0))} {unit} {'lower' if better == 'lower' else 'higher'}"
    return f"{label}: {amt}"


def guard_text(g: dict[str, Any], cat: dict[str, Any] | None) -> str:
    label, better, unit = _label(g["metric"], cat)
    if "marginPct" in g:
        allow = f"at most {_fmt(g['marginPct'])}% worse"
    elif not g.get("margin"):
        allow = "no worse"
    elif _is_count(unit) or not unit:
        allow = f"at most {_fmt(g['margin'])} {'more' if better == 'lower' else 'fewer'}"
    else:
        allow = f"at most {_fmt(g['margin'])} {unit} worse"
    if g.get("limit") is not None:
        # An absolute bound: if the defaults are within it, the change must stay within it too.
        bound = f"{_fmt(g['limit'])}{'' if _is_count(unit) else ' ' + unit}"
        allow += f", and stays at or {'below' if better == 'lower' else 'above'} {bound}"
    return f"{label}: {allow}"


def plain(win: dict[str, Any] | None, cat: dict[str, Any] | None) -> str:
    """The win in one sentence, generated from the block (never written by hand)."""
    if not isinstance(win, dict) or not win.get("targets"):
        return "Not stated yet."
    targets = "; ".join(target_text(t, cat) for t in win["targets"])
    guards = [guard_text(t, cat) for t in win["targets"]] + [guard_text(g, cat) for g in win.get("guards") or []]
    return (
        f"A change wins if at least one of these gets better ({targets}) and none of these gets worse ({'; '.join(guards)}), "
        "on both halves of footage no earlier experiment used."
    )


def human_text(t: dict[str, Any], cat: dict[str, Any] | None) -> str:
    """A target as a person would say it ("missed pinches, at least 1 fewer"), without the agent's fine print."""
    label, better, unit = _label(t["metric"], cat)
    if "minGainPct" in t:
        return f"{label}, at least {_fmt(t['minGainPct'])}% {'lower' if better == 'lower' else 'higher'}"
    if _is_count(unit) or not unit:
        return f"{label}, at least {_fmt(t.get('minGain', 0))} {'fewer' if better == 'lower' else 'more'}"
    return f"{label}, at least {_fmt(t.get('minGain', 0))} {unit} {'lower' if better == 'lower' else 'higher'}"


def _target_pains(t: dict[str, Any]) -> list[str]:
    out = [str(x).strip() for x in (t.get("pains") or []) if str(x).strip()]
    if t.get("pain") and str(t["pain"]).strip() not in out:
        out.append(str(t["pain"]).strip())
    return out


def by_pain(win: dict[str, Any] | None, cat: dict[str, Any] | None, feel: dict[str, Any] | None, question: str | None = None) -> list[dict[str, Any]]:
    """The measurements grouped under the person's own words: each pain point (and the ideal / question) with what is
    measured for it. What a person reads; the rules behind it are the agent's."""
    if not isinstance(win, dict):
        return []
    targets = win.get("targets") or []
    groups: list[dict[str, Any]] = []
    for p in (feel or {}).get("pains") or []:
        ms = [t for t in targets if p.get("id") in _target_pains(t)]
        groups.append({"said": p.get("text"), "pain": p.get("id"), "bothers": p.get("bothers"), "source": p.get("source"), "measures": [human_text(t, cat) for t in ms]})
    from_ideal = [t for t in targets if t.get("from") == "ideal"]
    if from_ideal:
        groups.append({"said": (feel or {}).get("ideal") or "your ideal interaction", "pain": None, "fromIdeal": True, "measures": [human_text(t, cat) for t in from_ideal]})
    from_q = [t for t in targets if not _target_pains(t) and t.get("from") in ("question", "success")]
    if from_q:
        groups.append({"said": question or "the study's question", "pain": None, "fromQuestion": True, "measures": [human_text(t, cat) for t in from_q]})
    loose = [t for t in targets if not _target_pains(t) and t.get("from") not in ("question", "success", "ideal")]
    if loose:
        groups.append({"said": None, "pain": None, "unlinked": True, "measures": [human_text(t, cat) for t in loose]})
    return groups


def summary(win: dict[str, Any] | None, scorer: str | None, feel: dict[str, Any] | None = None, question: str | None = None) -> dict[str, Any]:
    """Everything a page, the agent brief or the experiment runner needs about the study's win."""
    cat = catalog(scorer)
    st = status(win)
    rows = []
    if isinstance(win, dict):
        for role, items in (("target", win.get("targets") or []), ("guard", win.get("guards") or [])):
            for it in items:
                meta = ((cat or {}).get("metrics") or {}).get(it["metric"]) or {}
                rows.append(
                    {
                        "role": role,
                        "metric": it["metric"],
                        "label": meta.get("label") or it["metric"],
                        "means": meta.get("means"),
                        "better": meta.get("better"),
                        "rule": target_text(it, cat) if role == "target" else guard_text(it, cat),
                        **({"alsoGuard": guard_text(it, cat)} if role == "target" else {}),
                    }
                )
    return {
        "status": st,
        "sha": win_sha(win) if st != "none" else None,
        "plain": plain(win, cat),
        "rows": rows,
        "judging": JUDGING,
        "facts": (cat or {}).get("facts") or [],
        "notJudged": sorted(set(((cat or {}).get("metrics") or {})) - {r["metric"] for r in rows}) if rows else [],
        "why": (win or {}).get("why") if isinstance(win, dict) else None,
        "draftedBy": (win or {}).get("draftedBy") if isinstance(win, dict) else None,
        "draftedAt": (win or {}).get("draftedAt") if isinstance(win, dict) else None,
        "confirmed": (win or {}).get("confirmed") if isinstance(win, dict) else None,
        "win": win if isinstance(win, dict) else None,
        "byPain": by_pain(win, cat, feel, question),
        "kept": [_label(g["metric"], cat)[0] for g in (win or {}).get("guards") or []] if isinstance(win, dict) else [],
        "catalog": cat,
    }
