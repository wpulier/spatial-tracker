/**
 * Experiments as matrices (docs/QA_STUDIES.md §4): expand a study experiment's axes into configs,
 * decide which footage can judge each config, and compare gesture variants fairly.
 *
 *   {
 *     "id": "select-gesture", "hypothesis": "selectMisses", "mode": "one-at-a-time" | "grid",
 *     "engine": "replay" | "sim-live", "topK": 3, "maxConfigs": 40,
 *     "axes": {
 *       "models":   { "hands": ["backend:mediapipe-hands", "backend:apple-vision-hands"] },
 *       "settings": { "calibrationOverrides.pinchThreshold": [0.045, 0.055, 0.065] },
 *       "bindings": { "select": ["depth-poke", "pinch-down"] }
 *     }
 *   }
 */

import { createHash } from "node:crypto";

const clone = (v) => JSON.parse(JSON.stringify(v ?? {}));

export function getDotted(obj, dotted) {
  return String(dotted)
    .split(".")
    .reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), obj);
}

export function setDotted(obj, dotted, value) {
  const keys = String(dotted).split(".");
  let o = obj;
  for (const k of keys.slice(0, -1)) {
    if (!o[k] || typeof o[k] !== "object") o[k] = {};
    o = o[k];
  }
  o[keys.at(-1)] = value;
  return obj;
}

/** Every axis entry as a recipe path with its candidate values. */
export function axisEntries(spec) {
  const axes = spec?.axes || {};
  const out = [];
  for (const [cat, values] of Object.entries(axes.models || {})) out.push({ axis: "models", path: `modelOverrides.${cat}`, values });
  for (const [p, values] of Object.entries(axes.settings || {})) out.push({ axis: "settings", path: p, values });
  for (const [action, values] of Object.entries(axes.bindings || {})) {
    out.push({ axis: "bindings", action, path: `actionBindings.${action}.primitiveId`, values });
  }
  for (const e of out) {
    if (!Array.isArray(e.values) || e.values.length === 0) throw new Error(`Experiment axis ${e.path} needs a non-empty list of values`);
  }
  return out;
}

const slugPart = (v) => String(v).replace(/^backend:|^browser:/, "").replace(/[^a-zA-Z0-9.]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();

function configFrom(baseline, changes) {
  const recipe = clone(baseline);
  for (const c of changes) setDotted(recipe, c.path, c.value);
  const full = changes.map((c) => `${slugPart(c.path.split(".").slice(-2).join("."))}=${slugPart(c.value)}`).join("+");
  // Long combinations get a short hash so two grid configs never share an id (run ids derive from it).
  const id = !changes.length ? "baseline" : full.length <= 60 ? full : `${full.slice(0, 50)}-${createHash("sha1").update(full).digest("hex").slice(0, 8)}`;
  const label = changes.length ? changes.map((c) => `${c.path} = ${c.value}`).join(", ") : "Current defaults";
  recipe.id = `exp:${id}`;
  recipe.label = label;
  const bindingChanges = {};
  for (const c of changes) if (c.axis === "bindings") bindingChanges[c.action] = c.value;
  return { id, label, changes, recipe, bindingChanges };
}

/**
 * Configs for an experiment: the baseline first, then each variant. `one-at-a-time` changes one
 * entry from the defaults per config; `grid` tries every combination. Values equal to the baseline
 * are skipped (they'd duplicate it).
 */
export function expandExperiment(spec, baselineRecipe) {
  const entries = axisEntries(spec);
  const mode = spec?.mode || "one-at-a-time";
  const configs = [configFrom(baselineRecipe, [])];
  if (mode === "one-at-a-time") {
    for (const e of entries) {
      const base = getDotted(baselineRecipe, e.path);
      for (const v of e.values) {
        if (JSON.stringify(v) === JSON.stringify(base)) continue;
        configs.push(configFrom(baselineRecipe, [{ ...e, value: v }]));
      }
    }
  } else if (mode === "grid") {
    let combos = [[]];
    for (const e of entries) {
      combos = combos.flatMap((prev) => e.values.map((v) => [...prev, { ...e, value: v }]));
    }
    for (const combo of combos) {
      const changes = combo.filter((c) => JSON.stringify(c.value) !== JSON.stringify(getDotted(baselineRecipe, c.path)));
      if (changes.length) configs.push(configFrom(baselineRecipe, changes));
    }
  } else {
    throw new Error(`Experiment mode must be 'one-at-a-time' or 'grid' (got '${mode}')`);
  }
  const max = Number(spec?.maxConfigs ?? 40);
  if (configs.length - 1 > max) {
    throw new Error(`This experiment expands to ${configs.length - 1} configs (> maxConfigs ${max}). Narrow the axes or use one-at-a-time.`);
  }
  const seen = new Set();
  return configs.filter((c) => (seen.has(c.id) ? false : seen.add(c.id)));
}

/**
 * Which gesture a clip shows for an action: the clip's `performed` record (set when it was recorded
 * or added), else the binding the app ran when it was recorded.
 */
export function performedFor(clipManifest, action) {
  const p = clipManifest?.performed?.[action];
  if (p) return String(p);
  const rec = clipManifest?.capture?.recipe?.actionBindings?.[action]?.primitiveId;
  return rec ? String(rec) : null;
}

/**
 * Footage that can judge a config. A gesture variant's misses and latency only count on clips where
 * that gesture was performed; any clip without deliberate actions of that kind (negatives) judges
 * phantoms for every variant alike.
 */
export function clipsForConfig(config, clips) {
  const actions = Object.keys(config.bindingChanges || {});
  if (!actions.length) return { positive: clips.map((c) => c.id), negative: clips.map((c) => c.id), notes: [] };
  const positive = [];
  const negative = [];
  const notes = [];
  for (const c of clips) {
    const kinds = new Set((c.windows || []).map((w) => String(w.kind)));
    const deliberate = actions.some((a) => kinds.has(a));
    if (!deliberate) negative.push(c.id);
    if (actions.every((a) => !kinds.has(a) || performedFor(c.manifest, a) === config.bindingChanges[a])) {
      if (deliberate) positive.push(c.id);
    }
  }
  for (const a of actions) {
    if (!positive.length) notes.push(`no gold footage where '${config.bindingChanges[a]}' was performed for ${a}; record some (footage request) to judge its misses and latency`);
  }
  return { positive, negative, notes };
}

/**
 * Pooled rates for one action across a config's clips, from each clip's score: miss rate, median
 * IN latency and phantoms per minute (phantoms only counted on the shared negative clips).
 */
export function actionRates(action, scoresByClip, { positive, negative }, durationsSec) {
  const key = action === "select" ? "select" : action === "dismiss" ? "dismiss" : action;
  let expected = 0;
  let misses = 0;
  let phantoms = 0;
  let negMinutes = 0;
  const lat = [];
  for (const id of positive) {
    const m = scoresByClip[id]?.metrics || {};
    expected += Number(m[`${key}Expected`] ?? 0);
    misses += Number(m[`${key}Misses`] ?? 0);
    for (const r of scoresByClip[id]?.workstation?.rows || []) {
      if (r.kind === key && r.verdict === "MATCH" && typeof r.inDeltaMs === "number") lat.push(r.inDeltaMs);
    }
  }
  for (const id of negative) {
    const m = scoresByClip[id]?.metrics || {};
    phantoms += Number(m[`phantom${key[0].toUpperCase()}${key.slice(1)}s`] ?? 0);
    negMinutes += Number(durationsSec[id] || 0) / 60;
  }
  lat.sort((a, b) => a - b);
  return {
    expected,
    missRate: expected ? Number((misses / expected).toFixed(4)) : null,
    medianLatencyMs: lat.length ? lat[Math.floor(lat.length / 2)] : null,
    phantomsPerMin: negMinutes > 0 ? Number((phantoms / negMinutes).toFixed(3)) : null,
  };
}

/**
 * Whether a gesture variant may be promoted. Its comparison runs on different footage than the
 * baseline's, outside the goal gate, so it needs its own evidence bar: a clean commit, enough
 * deliberate actions of both gestures, and real negative footage (a missing phantom rate is
 * "unknown", never zero).
 */
export function gestureVariantPromotable({ verdict, candRates, baseRates, reproducibility, minExpected = 10 }) {
  const reasons = [];
  if (verdict !== "BETTER") reasons.push(`verdict ${verdict}`);
  if (reproducibility !== "CLEAN_COMMIT") reasons.push("uncommitted changes (exploratory run)");
  if ((candRates?.expected ?? 0) < minExpected) reasons.push(`only ${candRates?.expected ?? 0} deliberate actions of the new gesture (need ${minExpected})`);
  if ((baseRates?.expected ?? 0) < minExpected) reasons.push(`only ${baseRates?.expected ?? 0} deliberate actions of the current gesture (need ${minExpected})`);
  if (candRates?.phantomsPerMin == null || baseRates?.phantomsPerMin == null) reasons.push("no negative footage, so phantoms are unknown");
  return { promotable: reasons.length === 0, reasons };
}

/**
 * Gesture A vs. B (different clips, so no same-clip gate): better only if it misses less (or no
 * worse) and fires fewer or no more phantoms, with at least one of those strictly better.
 */
export function compareGestureRates(candidate, baseline) {
  if (candidate.missRate === null || baseline.missRate === null) {
    return { verdict: "NO_DATA", reason: "Not enough gold footage of both gestures to compare misses." };
  }
  const missDelta = candidate.missRate - baseline.missRate;
  const ph = candidate.phantomsPerMin ?? 0;
  const bph = baseline.phantomsPerMin ?? 0;
  const phDelta = ph - bph;
  if (missDelta <= 0 && phDelta <= 0 && (missDelta < 0 || phDelta < 0)) {
    return { verdict: "BETTER", reason: `misses ${baseline.missRate}→${candidate.missRate}, phantoms/min ${bph}→${ph}` };
  }
  if (missDelta >= 0 && phDelta >= 0 && (missDelta > 0 || phDelta > 0)) {
    return { verdict: "WORSE", reason: `misses ${baseline.missRate}→${candidate.missRate}, phantoms/min ${bph}→${ph}` };
  }
  if (missDelta === 0 && phDelta === 0) return { verdict: "SAME", reason: "Same miss rate and phantom rate." };
  return { verdict: "MIXED", reason: `misses ${baseline.missRate}→${candidate.missRate}, phantoms/min ${bph}→${ph}` };
}

export const RECIPE_SECTIONS = [
  "modelOverrides",
  "modelParamOverrides",
  "actionBindings",
  "interactionConfig",
  "calibrationOverrides",
  "actionShapers",
  "zoomCurvePreset",
  "activeStackId",
];

/** Leaf-level differences between two recipes, limited to the sections a project's defaults own. */
export function diffRecipeSections(base, cand) {
  const out = [];
  const walk = (a, b, prefix) => {
    const aObj = a && typeof a === "object" && !Array.isArray(a);
    const bObj = b && typeof b === "object" && !Array.isArray(b);
    if (aObj || bObj) {
      for (const k of new Set([...Object.keys(aObj ? a : {}), ...Object.keys(bObj ? b : {})])) {
        walk(aObj ? a[k] : undefined, bObj ? b[k] : undefined, prefix ? `${prefix}.${k}` : k);
      }
      return;
    }
    if (JSON.stringify(a) !== JSON.stringify(b) && b !== undefined) out.push({ path: prefix, from: a ?? null, to: b });
  };
  for (const section of RECIPE_SECTIONS) walk(base?.[section], cand?.[section], section);
  return out;
}

/**
 * Promotion: the project's defaults file with a winning run's changes applied, and the hub project
 * PATCH that brings the running hub in line (so it never keeps serving the old settings).
 */
export function promotedDefaults(defaults, runRecipe) {
  const changes = diffRecipeSections(defaults, runRecipe);
  const next = clone(defaults);
  for (const c of changes) setDotted(next, c.path, c.to);
  const hubPatch = {};
  for (const k of ["modelOverrides", "modelParamOverrides", "actionBindings", "interactionConfig", "calibrationOverrides", "actionShapers", "activeStackId"]) {
    if (next[k] !== undefined) hubPatch[k] = next[k];
  }
  return { changes, defaults: next, hubPatch };
}
