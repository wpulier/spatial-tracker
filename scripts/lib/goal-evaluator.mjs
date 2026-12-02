/**
 * Per-project goal file (`goal.json`) evaluator and promotion gate.
 *
 * Rules:
 *   1. Hard checks are written in user terms (pooled k-of-N misses, phantom triggers,
 *      bystander hijacks, dropouts). Telemetry and the blended composite never gate.
 *   2. A check without the footage it needs reports `BLOCKED_MISSING_DATA` instead of passing.
 *   3. Sweeps and training runs refuse any dataset listed in `holdoutDatasets`.
 *   4. A setting can only be swept when `goal.tunables` declares it, with the footage that
 *      exercises it, and that footage is present in the train clips.
 *   5. Promotion gate (candidate vs the project's current defaults):
 *        - Same scorer version and equal run counts on both sides.
 *        - No hard check gets worse by more than max(noise spread, minRegressionMargin).
 *        - A target the baseline already passes is locked: failing it is a regression.
 *        - A metric present on the baseline but missing on the candidate is a regression.
 *        - The declared hypothesis metric improves by more than max(noise spread, declared
 *          minimum gain). A hypothesis metric without a declared minimum gain is refused,
 *          because offline replay has zero noise and any 0.01 change would otherwise pass.
 *        - `promotable` additionally requires zero skipped train clips and clean commits.
 */
import { SCORER_VERSION, poolScenarioMetrics } from "./in-out-matcher.mjs";

const OP_DIRECTION = { "<=": "lower", "<": "lower", ">=": "higher", ">": "higher", "==": "target" };

export function assertDatasetsAllowedForMode(goal, datasetIds, { allowHoldout = false } = {}) {
  const holdoutSet = new Set((goal?.holdoutDatasets || []).map(String));
  if (allowHoldout) return;
  const leaked = (datasetIds || []).filter((id) => holdoutSet.has(String(id)));
  if (leaked.length > 0) {
    throw new Error(
      `Holdout isolation violation: dataset(s) [${leaked.join(", ")}] are listed in holdoutDatasets and cannot be used during training/sweeping. Pass --eval-holdout strictly for final candidate verification.`,
    );
  }
}

/**
 * Default-deny sweep guard. A setting may be swept only when `goal.tunables[path]` declares it
 * with a non-empty `requiresCoverage` list and every listed coverage flag is present in the
 * pooled train coverage.
 */
export function checkParameterSweepAllowed(paramPath, coverage, goal) {
  const decl = goal?.tunables?.[paramPath];
  if (!decl) {
    return {
      allowed: false,
      reason: `Cannot tune '${paramPath}': it is not declared in goal.tunables. Declare its values and the footage (requiresCoverage) that exercises it.`,
    };
  }
  const required = Array.isArray(decl.requiresCoverage)
    ? decl.requiresCoverage
    : decl.requiresCoverage
      ? [decl.requiresCoverage]
      : [];
  if (required.length === 0) {
    return {
      allowed: false,
      reason: `Cannot tune '${paramPath}': goal.tunables entry has no requiresCoverage. Name the positive and negative footage it needs.`,
    };
  }
  const missing = required.filter((k) => !coverage?.[k]);
  if (missing.length > 0) {
    return {
      allowed: false,
      reason: `Cannot tune '${paramPath}': train clips are missing required coverage [${missing.join(", ")}].`,
    };
  }
  return { allowed: true, reason: null };
}

function readPooledMetric(pooled, metricName) {
  if (!pooled || !metricName) return null;
  if (typeof pooled[metricName] === "number" && Number.isFinite(pooled[metricName])) {
    return pooled[metricName];
  }
  if (pooled.feel && typeof pooled.feel[metricName] === "number" && Number.isFinite(pooled.feel[metricName])) {
    return pooled.feel[metricName];
  }
  return null;
}

function evalOp(actual, op, target) {
  if (actual === null || actual === undefined) return false;
  switch (op) {
    case "<=": return actual <= target;
    case "<": return actual < target;
    case ">=": return actual >= target;
    case ">": return actual > target;
    case "==": return actual === target;
    default: return false;
  }
}

/** Larger = worse, for any hard-check direction (including `==` target checks). */
function badness(value, check) {
  const dir = OP_DIRECTION[check.op];
  if (dir === "higher") return -value;
  if (dir === "target") return Math.abs(value - Number(check.target));
  return value;
}

/**
 * Resolves a hypothesis metric's direction and declared minimum gain from the goal file.
 * Sources, in order: `goal.hypothesisMetrics[metric]`, then the hard check on that metric.
 */
export function resolveHypothesisSpec(goal, metric, minHypothesisMargin = 0) {
  const decl = goal?.hypothesisMetrics?.[metric] || null;
  const check = (goal?.hardChecks || []).find((c) => c.metric === metric) || null;
  let direction = decl?.direction || null;
  if (!direction && check) {
    direction = OP_DIRECTION[check.op] === "higher" ? "higher" : "lower";
  }
  const minGain = Math.max(
    Number(decl?.minGain ?? 0),
    Number(check?.minImprovementMargin ?? 0),
    Number(minHypothesisMargin || 0),
  );
  const rawCov = decl?.requiresCoverage ?? check?.requiresCoverage ?? [];
  const requiresCoverage = Array.isArray(rawCov) ? rawCov : [rawCov];
  return {
    metric,
    direction,
    minGain,
    requiresCoverage: requiresCoverage.filter(Boolean),
    minCountField: check?.minCountField || null,
    minPooledCount: Number(check?.minPooledCount || 0),
  };
}

/**
 * Evaluates pooled metrics against every hard check in `goal.json`.
 * Checks lacking required coverage or minimum sample count report `BLOCKED_MISSING_DATA`.
 */
export function evaluateGoalAbsolute(goal, scenarioEvalsOrPooled) {
  const pooled =
    Array.isArray(scenarioEvalsOrPooled)
      ? poolScenarioMetrics(scenarioEvalsOrPooled)
      : scenarioEvalsOrPooled;

  if (goal?.scorerVersion && pooled?.scorerVersion && goal.scorerVersion !== pooled.scorerVersion) {
    throw new Error(
      `Scorer version mismatch: goal expects v${goal.scorerVersion}, evaluation used v${pooled.scorerVersion}.`,
    );
  }

  const results = [];
  for (const check of goal?.hardChecks || []) {
    const reqCov = check.requiresCoverage;
    const covOk = !reqCov || Boolean(pooled?.coverage?.[reqCov]);
    const countField = check.minCountField || null;
    const minCount = Number(check.minPooledCount || 0);
    const actualCount = countField ? Number(pooled?.[countField] || 0) : null;
    const countOk = !countField || (actualCount !== null && actualCount >= minCount);
    const val = readPooledMetric(pooled, check.metric);

    let status;
    let detail;
    if (!covOk) {
      status = "BLOCKED_MISSING_DATA";
      detail = `Missing required footage coverage '${reqCov}'`;
    } else if (!countOk) {
      status = "BLOCKED_MISSING_DATA";
      detail = `Sample size too small (${countField}=${actualCount} < min ${minCount})`;
    } else if (val === null) {
      status = "BLOCKED_MISSING_DATA";
      detail = `Metric '${check.metric}' unavailable in this run`;
    } else {
      const ok = evalOp(val, check.op, check.target);
      status = ok ? "PASS" : "IN_PROGRESS";
      detail = `${check.metric}=${val}${countField ? ` (N=${actualCount})` : ""} vs target ${check.op} ${check.target}`;
    }

    results.push({
      id: check.id,
      label: check.label || check.id,
      metric: check.metric,
      op: check.op,
      target: check.target,
      minRegressionMargin: Number(check.minRegressionMargin ?? 0),
      actual: val,
      sampleCount: actualCount,
      status,
      detail,
    });
  }

  const applicable = results.filter((r) => r.status !== "BLOCKED_MISSING_DATA");
  const blocked = results.filter((r) => r.status === "BLOCKED_MISSING_DATA");
  const passed = applicable.filter((r) => r.status === "PASS");
  return {
    scorerVersion: pooled?.scorerVersion || SCORER_VERSION,
    projectId: goal?.projectId || "unknown",
    allAbsoluteTargetsMet: blocked.length === 0 && applicable.length > 0 && passed.length === applicable.length,
    passedCount: passed.length,
    applicableCount: applicable.length,
    blockedCount: blocked.length,
    checks: results,
    pooled,
    reportOnlyTelemetry: {
      compositeScore: pooled?.meanCompositeScore ?? null,
      feel: pooled?.feel || {},
    },
  };
}

/**
 * Per-metric noise spread `{ mean, min, max, stddev, spread }` from N >= 2 repeat runs of
 * unchanged defaults. Covers every metric named by a hard check or hypothesis declaration.
 */
export function computeNoiseFloorFromRepeats(repeatPooledList, opts = {}) {
  const runs = Array.isArray(repeatPooledList) ? repeatPooledList : [];
  if (runs.length < 2) {
    throw new Error("computeNoiseFloorFromRepeats requires at least 2 unchanged repeat runs (recommended 3-5).");
  }
  const versions = new Set(runs.map((r) => r.scorerVersion || SCORER_VERSION));
  if (versions.size > 1) {
    throw new Error(`Cannot compute noise floor across mixed scorer versions: ${[...versions].join(", ")}`);
  }

  const metricKeys = new Set([
    "selectMisses",
    "phantomSelects",
    "dismissMisses",
    "phantomDismisses",
    "activeEventMisses",
    "totalFlickers",
    "bystanderHijackFrames",
    "zeroHandDropRate",
    "eventMatchRate",
    "debouncedMacroF1",
    "softPalmRejectionRate",
    "meanCompositeScore",
  ]);
  for (const check of opts.goal?.hardChecks || []) metricKeys.add(check.metric);
  for (const metric of Object.keys(opts.goal?.hypothesisMetrics || {})) metricKeys.add(metric);
  for (const extra of opts.extraMetrics || []) metricKeys.add(extra);

  const metrics = {};
  for (const key of metricKeys) {
    const vals = runs.map((r) => readPooledMetric(r, key)).filter((v) => typeof v === "number" && Number.isFinite(v));
    if (!vals.length) continue;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length;
    const stddev = Math.sqrt(variance);
    metrics[key] = {
      mean: Number(mean.toFixed(4)),
      min: Number(min.toFixed(4)),
      max: Number(max.toFixed(4)),
      stddev: Number(stddev.toFixed(4)),
      spread: Number((max - min).toFixed(4)),
    };
  }

  return {
    scorerVersion: runs[0].scorerVersion || SCORER_VERSION,
    repeatCount: runs.length,
    createdAt: new Date().toISOString(),
    metrics,
  };
}

function rejected(verdict, reason) {
  return {
    eligible: false,
    promotable: false,
    notPromotableReasons: [reason],
    verdict,
    reason,
    regressions: [],
    hypothesisCheck: null,
  };
}

/**
 * Candidate vs baseline (the project's current defaults) promotion gate.
 *
 * `noiseFloor` may be null for deterministic offline replay (zero spread); the declared
 * margins in the goal file then carry the whole decision.
 */
export function compareCandidateAgainstBaseline({
  goal,
  baselinePooled,
  candidatePooled,
  noiseFloor = null,
  hypothesisMetric,
  baselineRuns = 1,
  candidateRuns = 1,
  minHypothesisMargin = 0,
  skippedClips = [],
  unverifiedLabelClips = [],
  incompleteClips = [],
  reproducibility = null,
  mode = "promotion",
}) {
  const bVer = baselinePooled?.scorerVersion || SCORER_VERSION;
  const cVer = candidatePooled?.scorerVersion || SCORER_VERSION;
  const nVer = noiseFloor?.scorerVersion || bVer;
  if (bVer !== cVer || bVer !== nVer) {
    return rejected(
      "REJECTED_SCORER_MISMATCH",
      `Scorer version mismatch (baseline=${bVer}, candidate=${cVer}, noiseFloor=${nVer}). Re-score with one pinned scorer.`,
    );
  }
  if (Number(candidateRuns) !== Number(baselineRuns)) {
    return rejected(
      "REJECTED_UNEQUAL_RUNS",
      `Equal run counts required (baseline=${baselineRuns}, candidate=${candidateRuns}) so noise margins stay apples-to-apples.`,
    );
  }
  if (!hypothesisMetric || hypothesisMetric === "compositeScore" || hypothesisMetric === "meanCompositeScore") {
    return rejected(
      "REJECTED_BLENDED_HYPOTHESIS",
      "hypothesisMetric must be a concrete user-facing metric (e.g. 'selectMisses', 'eventMatchRate'), not the blended compositeScore.",
    );
  }
  if (Number(candidatePooled?.clipCount ?? 1) === 0 || Number(baselinePooled?.clipCount ?? 1) === 0) {
    return rejected("NO_CLIPS_SCORED", "No clips in this split could be scored, so there is nothing to compare.");
  }
  const hSpec = resolveHypothesisSpec(goal, hypothesisMetric, minHypothesisMargin);
  if (!hSpec.direction) {
    return rejected(
      "REJECTED_UNDECLARED_HYPOTHESIS",
      `'${hypothesisMetric}' has no direction. Declare it in goal.hypothesisMetrics (direction + minGain) or as a hard check.`,
    );
  }
  if (!(hSpec.minGain > 0)) {
    return rejected(
      "REJECTED_UNDECLARED_MIN_GAIN",
      `'${hypothesisMetric}' has no declared minimum gain. Set goal.hypothesisMetrics.${hypothesisMetric}.minGain (or the hard check's minImprovementMargin).`,
    );
  }

  // The hypothesis metric must be measurable on this data: e.g. cutting phantom dismisses only
  // counts when dismiss footage exists to show the change didn't also kill real dismisses.
  const missingCov = hSpec.requiresCoverage.filter(
    (k) => !baselinePooled?.coverage?.[k] || !candidatePooled?.coverage?.[k],
  );
  let hypothesisBlocked = null;
  if (missingCov.length > 0) {
    hypothesisBlocked = `'${hypothesisMetric}' needs footage with [${missingCov.join(", ")}] before a change to it can be judged.`;
  } else if (hSpec.minCountField && Number(candidatePooled?.[hSpec.minCountField] || 0) < hSpec.minPooledCount) {
    hypothesisBlocked = `'${hypothesisMetric}' needs ${hSpec.minCountField} >= ${hSpec.minPooledCount}; this run has ${Number(candidatePooled?.[hSpec.minCountField] || 0)}.`;
  }

  const baseAbs = evaluateGoalAbsolute(goal, baselinePooled);
  const candAbs = evaluateGoalAbsolute(goal, candidatePooled);

  // 1. Regressions, on goal.hardChecks only.
  const regressions = [];
  for (const check of goal?.hardChecks || []) {
    const bVal = readPooledMetric(baselinePooled, check.metric);
    const cVal = readPooledMetric(candidatePooled, check.metric);
    if (bVal === null && cVal === null) continue;
    if (bVal === null) continue; // New metric on the candidate side cannot regress.
    if (cVal === null) {
      regressions.push({
        checkId: check.id,
        metric: check.metric,
        kind: "missing_on_candidate",
        baseline: bVal,
        candidate: null,
        deltaWorse: null,
        allowedSlack: null,
        brokePassedTarget: false,
      });
      continue;
    }

    const noiseSpread = Number(noiseFloor?.metrics?.[check.metric]?.spread ?? 0);
    const allowedSlack = Math.max(noiseSpread, Number(check.minRegressionMargin ?? 0));
    const deltaWorse = badness(cVal, check) - badness(bVal, check);
    const brokePassedTarget = evalOp(bVal, check.op, check.target) && !evalOp(cVal, check.op, check.target);

    if (deltaWorse > allowedSlack || brokePassedTarget) {
      regressions.push({
        checkId: check.id,
        metric: check.metric,
        kind: brokePassedTarget ? "broke_passed_target" : "worse_beyond_margin",
        baseline: bVal,
        candidate: cVal,
        deltaWorse: Number(deltaWorse.toFixed(4)),
        allowedSlack: Number(allowedSlack.toFixed(4)),
        brokePassedTarget,
      });
    }
  }

  // 2. Hypothesis metric must improve by more than max(noise spread, declared minimum gain).
  const bH = readPooledMetric(baselinePooled, hypothesisMetric);
  const cH = readPooledMetric(candidatePooled, hypothesisMetric);
  const hSpread = Number(noiseFloor?.metrics?.[hypothesisMetric]?.spread ?? 0);
  const reqGain = Math.max(hSpread, hSpec.minGain);
  const hImprovement =
    bH !== null && cH !== null
      ? Number((hSpec.direction === "lower" ? bH - cH : cH - bH).toFixed(4))
      : null;
  const beatsNoise = hImprovement !== null && hImprovement >= reqGain && hImprovement > hSpread;

  // Holdout is a regression tripwire: too few events to prove a gain, enough to catch a break.
  const tripwire = mode === "tripwire";
  let verdict = tripwire ? "PASSED_TRIPWIRE" : "ELIGIBLE_FOR_HOLDOUT_AND_LIVE_CHECK";
  let reason = tripwire
    ? `No hard-check regressions on the holdout ('${hypothesisMetric}' ${hImprovement ?? "n/a"}; gains are not required here).`
    : `No hard-check regressions and '${hypothesisMetric}' improved by ${hImprovement} (required >= ${reqGain}).`;
  if (regressions.length > 0) {
    verdict = "REJECTED_REGRESSION";
    reason = `Regressed on ${regressions
      .map((r) =>
        r.kind === "missing_on_candidate"
          ? `${r.metric} (missing on candidate)`
          : `${r.metric} (${r.baseline} -> ${r.candidate}, ${r.kind === "broke_passed_target" ? "broke a target the baseline passes" : `slack ${r.allowedSlack}`})`,
      )
      .join(", ")}.`;
  } else if (hypothesisBlocked && !tripwire) {
    // A regression is reported first; otherwise an unmeasurable hypothesis blocks the verdict.
    verdict = "BLOCKED_MISSING_DATA";
    reason = hypothesisBlocked;
  } else if (!beatsNoise && !tripwire) {
    verdict = "WITHIN_NOISE";
    reason = `'${hypothesisMetric}' change (${hImprovement ?? "null"}) did not reach the required gain (${reqGain}).`;
  }

  // Did anything the goal measures move at all? If not, the goal cannot see this change on the
  // current clips, which is different from "it made things slightly better or worse".
  const watched = new Set([...(goal?.hardChecks || []).map((c) => c.metric), hypothesisMetric]);
  const measuredEffect = [...watched].some(
    (m) => JSON.stringify(readPooledMetric(baselinePooled, m)) !== JSON.stringify(readPooledMetric(candidatePooled, m)),
  );
  if (!measuredEffect && regressions.length === 0 && !tripwire && !hypothesisBlocked) {
    reason = `No metric in the goal changed: the current clips can't measure this change. Judge it in the live check, or add a clip or metric that exercises it.`;
  }

  const eligible = regressions.length === 0 && (tripwire || (beatsNoise && !hypothesisBlocked));
  const notPromotableReasons = [];
  if (!eligible) notPromotableReasons.push(reason);
  if (Array.isArray(skippedClips) && skippedClips.length > 0) {
    notPromotableReasons.push(
      `${skippedClips.length} clip(s) in this split were skipped (${skippedClips.map((s) => s.id || s).join(", ")}); a verdict over partial data is exploratory only.`,
    );
  }
  if (Array.isArray(unverifiedLabelClips) && unverifiedLabelClips.length > 0) {
    notPromotableReasons.push(
      `Labels on ${unverifiedLabelClips.join(", ")} are not human-verified yet (spot-check or confirmed event windows).`,
    );
  }
  // Clip status (vault-resolver computeClipStatus): any INCOMPLETE clip makes the verdict exploratory.
  for (const c of Array.isArray(incompleteClips) ? incompleteClips : []) {
    notPromotableReasons.push(`Clip ${c.id} is INCOMPLETE: ${(c.reasons || []).join("; ") || "see clip status"}.`);
  }
  if (reproducibility && reproducibility !== "CLEAN_COMMIT") {
    notPromotableReasons.push(`Not an official run (${reproducibility}); commit cleanly and re-run for an official verdict.`);
  }

  return {
    eligible,
    promotable: eligible && notPromotableReasons.length === 0,
    notPromotableReasons,
    verdict,
    reason,
    measuredEffect,
    scorerVersion: cVer,
    repeatCount: candidateRuns,
    regressions,
    hypothesisCheck: {
      metric: hypothesisMetric,
      direction: hSpec.direction,
      baseline: bH,
      candidate: cH,
      improvement: hImprovement,
      requiredMargin: reqGain,
      beatsNoise,
    },
    baselineAbsolute: baseAbs,
    candidateAbsolute: candAbs,
    reportOnlyTelemetry: {
      baselineComposite: baselinePooled?.meanCompositeScore ?? null,
      candidateComposite: candidatePooled?.meanCompositeScore ?? null,
      candidateFeel: candidatePooled?.feel || {},
    },
  };
}
