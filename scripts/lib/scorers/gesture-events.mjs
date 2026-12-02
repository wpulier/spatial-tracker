/**
 * Default study scorer: gesture events (select, dismiss, pinch, zoom...) against gold windows or a
 * frame-exact timeline. Wraps the canonical scorer, so numbers match every other gate.
 */
import {
  SCORER_VERSION,
  evaluateDatasetTraceCanonical,
  extractActualSegmentsFromTrace,
  gradeOf,
  poolScenarioMetrics,
} from "../in-out-matcher.mjs";

export const id = "gesture-events";
const PAD_SEC = 0.35;

const METRIC_KEYS = [
  "selectExpected",
  "selectMisses",
  "phantomSelects",
  "dismissExpected",
  "dismissMisses",
  "phantomDismisses",
  "activeEventExpected",
  "activeEventMisses",
  "eventMatchRate",
  "totalFlickers",
  "bystanderHijackFrames",
  "restFalseActiveFrames",
  "zeroHandDropRate",
];

export function score({ traceRows, eventsJson = null, timelineJson = null, sourceLabel = "run", modelsUsed = {}, recipeSnapshot = null, runId = null }) {
  const evalDoc = evaluateDatasetTraceCanonical({
    traceRows,
    timelineJson: eventsJson ? null : timelineJson,
    eventsJson,
    sourceLabel,
    modelsUsed,
    recipeSnapshot,
    runId,
  });
  const pc = evalDoc.pooledCounts || {};
  const metrics = {};
  for (const k of METRIC_KEYS) if (pc[k] !== undefined) metrics[k] = pc[k];
  if (evalDoc.metrics?.debouncedMacroF1 != null) metrics.debouncedMacroF1 = evalDoc.metrics.debouncedMacroF1;
  return {
    scorer: id,
    scorerVersion: SCORER_VERSION,
    labelMode: evalDoc.labelMode,
    composite: evalDoc.compositeScore,
    grade: evalDoc.grade ?? gradeOf(evalDoc.compositeScore),
    metrics,
    eval: evalDoc,
  };
}

/** Pooled metrics across clips (what goal-evaluator gates on). */
export function pool(results) {
  return poolScenarioMetrics(results.map((r) => r.eval).filter(Boolean));
}

function matchTicks(windows, ticks, kind) {
  const used = new Set();
  const rows = [];
  for (const w of windows) {
    const idx = ticks.findIndex((t, i) => !used.has(i) && t.tSec >= w.startSec - PAD_SEC && t.tSec <= w.endSec + PAD_SEC);
    if (idx >= 0) used.add(idx);
    rows.push({
      segId: w.id || null,
      kind,
      idealInSec: Number(w.startSec),
      idealOutSec: Number(w.endSec),
      actualInSec: idx >= 0 ? ticks[idx].tSec : null,
      actualOutSec: idx >= 0 ? ticks[idx].tSec : null,
      inDeltaMs: idx >= 0 ? Math.round((ticks[idx].tSec - Number(w.startSec)) * 1000) : null,
      outDeltaMs: null,
      verdict: idx >= 0 ? "MATCH" : "MISSED",
    });
  }
  ticks.forEach((t, i) => {
    if (!used.has(i)) {
      rows.push({ segId: null, kind, idealInSec: null, idealOutSec: null, actualInSec: t.tSec, actualOutSec: t.tSec, inDeltaMs: null, outDeltaMs: null, verdict: "PHANTOM" });
    }
  });
  return rows;
}

/** Lanes, ticks and rows the review workstation draws for this run. */
export function toWorkstation(result, traceRows, { eventsJson = null } = {}) {
  const ev = result.eval || {};
  const actual = extractActualSegmentsFromTrace(traceRows, { fps: Number(eventsJson?.fps || 30) });
  const ticks = [
    ...actual.selectEvents.map((e) => ({ tSec: e.tSec, kind: "select" })),
    ...actual.deselectEvents.map((e) => ({ tSec: e.tSec, kind: "dismiss" })),
  ];
  let rows = (ev.inOut?.rows || []).map((r) => ({
    segId: r.segId || null,
    kind: r.state,
    idealInSec: r.idealInSec,
    idealOutSec: r.idealOutSec,
    actualInSec: r.actualInSec,
    actualOutSec: r.actualOutSec,
    inDeltaMs: r.inDeltaMs,
    outDeltaMs: r.outDeltaMs,
    verdict: r.verdict,
  }));
  if (eventsJson && Array.isArray(eventsJson.windows)) {
    const wins = (k) => eventsJson.windows.filter((w) => String(w.kind).toLowerCase() === k);
    rows = rows.concat(
      matchTicks(wins("select"), actual.selectEvents, "select"),
      matchTicks(wins("dismiss"), actual.deselectEvents, "dismiss"),
    );
  }
  rows.sort((a, b) => (a.idealInSec ?? a.actualInSec ?? 0) - (b.idealInSec ?? b.actualInSec ?? 0));
  return {
    lanes: [
      {
        id: "actual",
        label: "What the app did",
        segments: (ev.actualSegments || []).map((s) => ({ start: s.inSec, end: s.outSec, kind: s.state })),
      },
    ],
    ticks,
    curves: [],
    rows,
  };
}
