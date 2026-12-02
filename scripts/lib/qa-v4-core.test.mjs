import assert from "node:assert/strict";
import test from "node:test";
import {
  SCORER_VERSION,
  SCORING_WEIGHTS,
  computeFeelMetricsFromTrace,
  evaluateEventWindowsFromTrace,
  poolScenarioMetrics,
} from "./in-out-matcher.mjs";
import {
  assertDatasetsAllowedForMode,
  checkParameterSweepAllowed,
  compareCandidateAgainstBaseline,
  computeNoiseFloorFromRepeats,
  evaluateGoalAbsolute,
} from "./goal-evaluator.mjs";

test("single canonical scorer exports SCORER_VERSION 2.0.0 and unified SCORING_WEIGHTS", () => {
  assert.equal(SCORER_VERSION, "2.0.0");
  assert.equal(SCORING_WEIGHTS.falseSelectPenalty, 1.5);
  assert.equal(SCORING_WEIGHTS.flickerPenalty, 1.2);
});

test("evaluateEventWindowsFromTrace scores symmetric select/dismiss hits, misses, phantoms & bystander hijacks", () => {
  const eventsDoc = {
    schemaVersion: "1.0",
    labelMode: "event_windows",
    durationSec: 20,
    fps: 30,
    confirmedBy: "Will",
    windows: [
      { id: "SEL-1", kind: "select", startSec: 2.0, endSec: 4.0, confirmed: true },
      { id: "SEL-2", kind: "select", startSec: 6.0, endSec: 8.0, confirmed: true },
      { id: "DIS-1", kind: "dismiss", startSec: 10.0, endSec: 12.0, confirmed: true },
      { id: "RST-1", kind: "rest", startSec: 14.0, endSec: 18.0, confirmed: true },
    ],
  };
  const traceRows = [
    { videoTimeSec: 1.0, gesture: "open-palm", handsCount: 1, selectSeq: 0, deselectSeq: 0 },
    // Hits SEL-1
    { videoTimeSec: 3.1, gesture: "open-palm", handsCount: 1, selectSeq: 1, deselectSeq: 0 },
    // Misses SEL-2, fires phantom select at 15.0 (during rest!)
    { videoTimeSec: 11.2, gesture: "open-palm", handsCount: 1, selectSeq: 1, deselectSeq: 1 },
    { videoTimeSec: 15.0, gesture: "idle", handsCount: 0, selectSeq: 2, deselectSeq: 1 },
  ];
  const res = evaluateEventWindowsFromTrace(traceRows, eventsDoc);
  assert.equal(res.pooledCounts.selectExpected, 2);
  assert.equal(res.pooledCounts.selectHits, 1);
  assert.equal(res.pooledCounts.selectMisses, 1);
  assert.equal(res.pooledCounts.phantomSelects, 1);
  assert.equal(res.pooledCounts.dismissExpected, 1);
  assert.equal(res.pooledCounts.dismissHits, 1);
  assert.equal(res.pooledCounts.dismissMisses, 0);
  assert.equal(res.pooledCounts.phantomDismisses, 0);
});

test("releaseDriftFovFrac scales relative to current FOV (0.5 deg at 10 deg FOV is 5x wider than at 50 deg)", () => {
  const wideTrace = [
    { videoTimeSec: 1.0, gesture: "grab-pan", handsCount: 1, camAzDeg: 180.0, camAltDeg: 35.0, fovDeg: 50 },
    { videoTimeSec: 1.033, gesture: "open-palm", handsCount: 1, camAzDeg: 180.0, camAltDeg: 35.0, fovDeg: 50 },
    { videoTimeSec: 1.1, gesture: "open-palm", handsCount: 1, camAzDeg: 180.0, camAltDeg: 35.5, fovDeg: 50 },
  ];
  const zoomedTrace = [
    { videoTimeSec: 1.0, gesture: "grab-pan", handsCount: 1, camAzDeg: 180.0, camAltDeg: 35.0, fovDeg: 10 },
    { videoTimeSec: 1.033, gesture: "open-palm", handsCount: 1, camAzDeg: 180.0, camAltDeg: 35.0, fovDeg: 10 },
    { videoTimeSec: 1.1, gesture: "open-palm", handsCount: 1, camAzDeg: 180.0, camAltDeg: 35.5, fovDeg: 10 },
  ];
  const fWide = computeFeelMetricsFromTrace(wideTrace);
  const fZoom = computeFeelMetricsFromTrace(zoomedTrace);
  assert.equal(fWide.releaseDriftDeg, 0.5);
  assert.equal(fZoom.releaseDriftDeg, 0.5);
  assert.equal(fWide.releaseDriftFovFrac, 0.01);
  assert.equal(fZoom.releaseDriftFovFrac, 0.05);
});

test("goal-evaluator enforces Build Note #1 (hardChecks-only regression + minRegressionMargin), equal runs, scorerVersion & holdout isolation", () => {
  const goal = {
    projectId: "telescope",
    scorerVersion: "2.0.0",
    trainDatasets: ["clip-a", "clip-b"],
    holdoutDatasets: ["holdout-01"],
    hardChecks: [
      {
        id: "select_misses",
        metric: "selectMisses",
        op: "<=",
        target: 2,
        minCountField: "selectExpected",
        minPooledCount: 20,
        requiresCoverage: "positive_select",
        minRegressionMargin: 1,
        minImprovementMargin: 1,
      },
      {
        id: "phantom_selects",
        metric: "phantomSelects",
        op: "<=",
        target: 0,
        requiresCoverage: "negative_select",
        minRegressionMargin: 1,
      },
      {
        id: "zero_hand_drop",
        metric: "zeroHandDropRate",
        op: "<=",
        target: 1.0,
        minRegressionMargin: 0.5,
      },
    ],
  };

  // Holdout isolation
  assert.throws(() => assertDatasetsAllowedForMode(goal, ["clip-a", "holdout-01"], { allowHoldout: false }));
  assert.doesNotThrow(() => assertDatasetsAllowedForMode(goal, ["holdout-01"], { allowHoldout: true }));

  // Default-deny sweep guard: only goal-declared tunables with present positive + negative coverage
  const sweepGoal = {
    tunables: {
      "actionShapers.depthPokeTrigger": { values: [0.1, 0.12], requiresCoverage: ["positive_select", "negative_select"] },
      "calibrationOverrides.deadzone": { values: [0.05, 0.07] },
    },
  };
  const fullCov = { positive_select: true, negative_select: true };
  assert.equal(checkParameterSweepAllowed("actionShapers.depthPokeTrigger", { positive_select: false, negative_select: true }, sweepGoal).allowed, false);
  assert.equal(checkParameterSweepAllowed("actionShapers.depthPokeTrigger", fullCov, sweepGoal).allowed, true);
  assert.equal(checkParameterSweepAllowed("calibrationOverrides.pinchThreshold", fullCov, sweepGoal).allowed, false, "undeclared tunable must be refused");
  assert.equal(checkParameterSweepAllowed("calibrationOverrides.deadzone", fullCov, sweepGoal).allowed, false, "tunable without requiresCoverage must be refused");

  // 3 identical baseline runs -> spread === 0 (minRegressionMargin prevents 1 stray event from stalling!)
  const makePooled = (overrides = {}) => ({
    scorerVersion: "2.0.0",
    selectExpected: 20,
    selectHits: 15,
    selectMisses: 5, // baseline fails absolute target (<=2), non-stalling rule must still allow improvement!
    phantomSelects: 0,
    zeroHandDropRate: 0.2,
    meanCompositeScore: 80.0,
    feel: { releaseDriftFovFrac: 0.01, uniqueHandsHz: 26 },
    coverage: { positive_select: true, negative_select: true },
    ...overrides,
  });

  const noiseFloor = computeNoiseFloorFromRepeats([makePooled(), makePooled(), makePooled()]);
  assert.equal(noiseFloor.metrics.phantomSelects.spread, 0);

  // Candidate improves selectMisses 5 -> 2 (+3 >= declared min gain 1), drifts zeroHandDropRate 0.2 -> 0.6
  // (within minRegressionMargin 0.5 and still under target), AND has worse report-only telemetry + lower
  // blended compositeScore -> MUST STILL BE ELIGIBLE!
  const candidate = makePooled({
    selectHits: 18,
    selectMisses: 2,
    zeroHandDropRate: 0.6,
    meanCompositeScore: 76.0,
    feel: { releaseDriftFovFrac: 0.09, uniqueHandsHz: 18 },
  });
  const cmp = compareCandidateAgainstBaseline({
    goal,
    baselinePooled: makePooled(),
    candidatePooled: candidate,
    noiseFloor,
    hypothesisMetric: "selectMisses",
    baselineRuns: 3,
    candidateRuns: 3,
  });
  assert.equal(cmp.eligible, true, cmp.reason);
  assert.equal(cmp.promotable, true, cmp.notPromotableReasons.join("; "));
  assert.equal(cmp.regressions.length, 0);

  const gate = (cand, extra = {}) =>
    compareCandidateAgainstBaseline({
      goal,
      baselinePooled: makePooled(),
      candidatePooled: cand,
      noiseFloor,
      hypothesisMetric: "selectMisses",
      baselineRuns: 3,
      candidateRuns: 3,
      ...extra,
    });

  // Unchanged candidate -> WITHIN_NOISE, flagged as having no measured effect
  const unchanged = gate(makePooled());
  assert.equal(unchanged.verdict, "WITHIN_NOISE");
  assert.equal(unchanged.measuredEffect, false);
  assert.equal(cmp.measuredEffect, true);

  // Clearly worse candidate -> REJECTED_REGRESSION
  assert.equal(gate(makePooled({ selectHits: 12, selectMisses: 8 })).verdict, "REJECTED_REGRESSION");

  // A target the baseline already passes is locked: one phantom select (within margin 1) still rejects
  const phantom = gate(makePooled({ selectHits: 18, selectMisses: 2, phantomSelects: 1 }));
  assert.equal(phantom.verdict, "REJECTED_REGRESSION");
  assert.equal(phantom.regressions[0].kind, "broke_passed_target");

  // A hard-check metric present on the baseline but missing on the candidate rejects
  const missing = gate(makePooled({ selectHits: 18, selectMisses: 2, zeroHandDropRate: null }));
  assert.equal(missing.verdict, "REJECTED_REGRESSION");
  assert.equal(missing.regressions[0].kind, "missing_on_candidate");

  // Hypothesis metric without a declared minimum gain is refused (offline noise is zero)
  const noMinGoal = { ...goal, hardChecks: goal.hardChecks.map((c) => ({ ...c, minImprovementMargin: undefined })) };
  assert.equal(
    compareCandidateAgainstBaseline({ goal: noMinGoal, baselinePooled: makePooled(), candidatePooled: candidate, hypothesisMetric: "selectMisses" }).verdict,
    "REJECTED_UNDECLARED_MIN_GAIN",
  );

  // A hypothesis metric needs its declared footage: disabling dismiss to cut phantom dismisses is
  // not judgeable without dismiss clips
  const dismissGoal = {
    ...goal,
    hypothesisMetrics: { phantomDismisses: { direction: "lower", minGain: 1, requiresCoverage: ["positive_dismiss", "negative_dismiss"] } },
  };
  const noDismissFootage = compareCandidateAgainstBaseline({
    goal: dismissGoal,
    baselinePooled: makePooled({ phantomDismisses: 2, coverage: { positive_select: true, negative_select: true, negative_dismiss: true } }),
    candidatePooled: makePooled({ phantomDismisses: 0, coverage: { positive_select: true, negative_select: true, negative_dismiss: true } }),
    hypothesisMetric: "phantomDismisses",
  });
  assert.equal(noDismissFootage.verdict, "BLOCKED_MISSING_DATA");
  assert.equal(noDismissFootage.eligible, false);
  // ...but a real regression is still reported as a regression, not as missing data
  const brokenAndBlocked = compareCandidateAgainstBaseline({
    goal: dismissGoal,
    baselinePooled: makePooled({ phantomDismisses: 2, coverage: { negative_dismiss: true } }),
    candidatePooled: makePooled({ phantomDismisses: 0, selectHits: 12, selectMisses: 8, coverage: { negative_dismiss: true } }),
    hypothesisMetric: "phantomDismisses",
  });
  assert.equal(brokenAndBlocked.verdict, "REJECTED_REGRESSION");
  // A hard-check hypothesis below its minimum pooled count is blocked too
  assert.equal(gate(makePooled({ selectExpected: 6, selectHits: 6, selectMisses: 0 })).verdict, "BLOCKED_MISSING_DATA");

  // Holdout tripwire: an unchanged candidate passes (no gain required), a regression still fails
  assert.equal(gate(makePooled(), { mode: "tripwire" }).verdict, "PASSED_TRIPWIRE");
  assert.equal(gate(makePooled(), { mode: "tripwire" }).eligible, true);
  assert.equal(gate(makePooled({ selectHits: 12, selectMisses: 8 }), { mode: "tripwire" }).verdict, "REJECTED_REGRESSION");

  // Eligible over partial train data or a dirty tree is exploratory only, never promotable
  const partial = gate(candidate, { skippedClips: [{ id: "clip-b" }] });
  assert.equal(partial.eligible, true);
  assert.equal(partial.promotable, false);
  assert.equal(gate(candidate, { reproducibility: "UNREPRODUCIBLE_DIRTY" }).promotable, false);

  // Reject unequal repeat counts
  const unequal = compareCandidateAgainstBaseline({
    goal,
    baselinePooled: makePooled(),
    candidatePooled: candidate,
    noiseFloor,
    hypothesisMetric: "selectMisses",
    baselineRuns: 3,
    candidateRuns: 1,
  });
  assert.equal(unequal.verdict, "REJECTED_UNEQUAL_RUNS");

  // Reject mismatched scorerVersion
  const badVer = compareCandidateAgainstBaseline({
    goal,
    baselinePooled: makePooled(),
    candidatePooled: makePooled({ scorerVersion: "1.0.0", selectMisses: 1 }),
    noiseFloor,
    hypothesisMetric: "selectMisses",
    baselineRuns: 3,
    candidateRuns: 3,
  });
  assert.equal(badVer.verdict, "REJECTED_SCORER_MISMATCH");

  // Missing sample size reports BLOCKED_MISSING_DATA
  const smallN = evaluateGoalAbsolute(goal, makePooled({ selectExpected: 6, selectMisses: 0 }));
  const selCheck = smallN.checks.find((c) => c.id === "select_misses");
  assert.equal(selCheck.status, "BLOCKED_MISSING_DATA");
});
