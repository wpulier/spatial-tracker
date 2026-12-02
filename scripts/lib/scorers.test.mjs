import assert from "node:assert/strict";
import test from "node:test";
import { gradeOf } from "./in-out-matcher.mjs";
import { getScorer, listScorers } from "./scorers/index.mjs";

test("grade bands: A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60, F below; no number, no grade", () => {
  assert.deepEqual([95, 90, 89.99, 80, 70, 60, 59.9, 0].map(gradeOf), ["A", "A", "B", "B", "C", "D", "F", "F"]);
  assert.equal(gradeOf(null), null);
  assert.equal(gradeOf("x"), null);
});

test("gesture-events is the default scorer and the only one until others register", () => {
  assert.equal(getScorer().id, "gesture-events");
  assert.ok(listScorers().includes("gesture-events"));
  assert.throws(() => getScorer("nope"), /Unknown study scorer/);
});

// 30 fps rows; selectSeq rises at the given frames.
function trace(selectFrames, dismissFrames = [], n = 150) {
  let s = 0;
  let d = 0;
  const rows = [];
  for (let f = 0; f < n; f++) {
    if (selectFrames.includes(f)) s++;
    if (dismissFrames.includes(f)) d++;
    rows.push({ videoTimeSec: f / 30, gesture: "palm", handsCount: 1, selectSeq: s, deselectSeq: d });
  }
  return rows;
}

test("gesture-events grades a run and gives the workstation matched, missed and phantom rows", () => {
  const scorer = getScorer("gesture-events");
  const eventsJson = {
    windows: [
      { kind: "select", startSec: 1.0, endSec: 1.4 },
      { kind: "select", startSec: 3.0, endSec: 3.4 },
      { kind: "dismiss", startSec: 4.0, endSec: 4.3 },
    ],
  };
  // one select lands in the first window, one phantom at 2.2 s; the second select and the dismiss are missed
  const rows = trace([33, 66]);
  const res = scorer.score({ traceRows: rows, eventsJson });
  assert.equal(res.scorer, "gesture-events");
  assert.equal(res.metrics.selectMisses, 1);
  assert.equal(res.metrics.phantomSelects, 1);
  assert.equal(res.metrics.dismissMisses, 1);
  assert.equal(res.grade, gradeOf(res.composite));
  const ws = scorer.toWorkstation(res, rows, { eventsJson });
  const verdicts = ws.rows.map((r) => `${r.kind}:${r.verdict}`);
  assert.deepEqual(verdicts, ["select:MATCH", "select:PHANTOM", "select:MISSED", "dismiss:MISSED"]);
  assert.deepEqual(ws.ticks.map((t) => t.kind), ["select", "select"]);
  assert.equal(ws.lanes[0].id, "actual");
});

test("hold-stability: coverage, dropouts, jitter and phantom hands from the trace's palm positions", () => {
  const scorer = getScorer("hold-stability");
  const eventsJson = { windows: [{ kind: "hold_still", startSec: 0, endSec: 2 }, { kind: "no_hand", startSec: 2.1, endSec: 3 }] };
  const rows = [];
  for (let f = 0; f < 90; f++) {
    const t = f / 30;
    const dropped = f >= 30 && f < 33;
    const phantom = f === 75 || f === 80;
    const inHold = t <= 2;
    const hands = (inHold && !dropped) || phantom ? [{ handedness: "Left", cx: 0.5 + (f % 2) * 0.001, cy: 0.5 }] : [];
    rows.push({ videoTimeSec: t, handsCount: hands.length, hands });
  }
  const res = scorer.score({ traceRows: rows, eventsJson });
  assert.equal(res.metrics.holdFrames, 61);
  assert.equal(res.metrics.holdDropoutFrames, 3);
  assert.equal(res.metrics.phantomHandFrames, 2);
  assert.ok(Math.abs(res.metrics.holdJitterMilli - 1) < 0.01, "1 milli-unit of frame-to-frame palm movement");
  assert.equal(res.grade, gradeOf(res.composite));
  const ws = scorer.toWorkstation(res, rows, { eventsJson });
  assert.deepEqual(ws.rows.map((r) => r.verdict), ["PARTIAL", "PARTIAL"]);
  assert.ok(ws.lanes[0].segments.some((s) => s.kind === "hold_still"), "tracked frames in a hold read as the gold kind");
  assert.equal(scorer.pool([res, res]).holdDropoutFrames, 6);
});

test("aim-hand: flips inside a window, deliberate handover latency, and the handedness convention", () => {
  const scorer = getScorer("aim-hand");
  const eventsJson = { windows: [{ kind: "aim_left", startSec: 0, endSec: 2 }, { kind: "aim_right", startSec: 2, endSec: 4 }] };
  const rows = [];
  for (let f = 0; f < 120; f++) {
    const t = f / 30;
    // the cursor follows the hand at x=0.3, flips to the other hand for 1.0–1.2 s, then hands over at 2.2 s
    const onRight = (t >= 1.0 && t < 1.2) || t >= 2.2;
    rows.push({
      videoTimeSec: t,
      pointerNorm: { x: onRight ? 0.7 : 0.3, y: 0.5 },
      hands: [
        { handedness: "Left", cx: 0.3, cy: 0.5 },
        { handedness: "Right", cx: 0.7, cy: 0.5 },
      ],
    });
  }
  const res = scorer.score({ traceRows: rows, eventsJson, mirror: 1 });
  assert.equal(res.metrics.unintendedHandovers, 2, "away and back inside aim_left");
  assert.equal(res.metrics.expectedHandovers, 1);
  assert.equal(res.metrics.handoverMisses, 0);
  assert.equal(res.metrics.medianHandoverMs, 200);
  assert.equal(res.metrics.labelledHandPct, 100);
  assert.equal(scorer.score({ traceRows: rows, eventsJson, mirror: 0 }).metrics.labelledHandPct, 0, "unmirrored footage swaps handedness");
  const ws = scorer.toWorkstation(res, rows, { eventsJson });
  assert.deepEqual(ws.rows.map((r) => r.verdict), ["FLICKER", "MATCH"]);
  assert.ok(ws.lanes[0].segments.some((s) => s.kind === "flipped"));
});

test("the goal gate judges a non-gesture study's metrics through its scorer's pool()", async () => {
  const { compareCandidateAgainstBaseline } = await import("./goal-evaluator.mjs");
  const scorer = getScorer("hold-stability");
  const goal = {
    hardChecks: [
      { id: "hold_tracked", label: "held hand tracked", metric: "holdCoveragePct", op: ">=", target: 98, requiresCoverage: "hold", minRegressionMargin: 0 },
      { id: "no_phantom_hands", label: "no phantom hands", metric: "phantomHandFrames", op: "<=", target: 0, requiresCoverage: "no_hand", minRegressionMargin: 0 },
    ],
    hypothesisMetrics: { holdDropoutFrames: { direction: "lower", minGain: 1, requiresCoverage: ["hold"] } },
  };
  const eventsJson = { windows: [{ kind: "hold_still", startSec: 0, endSec: 3 }, { kind: "no_hand", startSec: 3.1, endSec: 4 }] };
  const run = (dropFrom, dropTo) => {
    const rows = [];
    for (let f = 0; f < 120; f++) {
      const t = f / 30;
      const hand = t <= 3 && !(f >= dropFrom && f < dropTo);
      rows.push({ videoTimeSec: t, handsCount: hand ? 1 : 0, hands: hand ? [{ cx: 0.5, cy: 0.5 }] : [] });
    }
    return scorer.score({ traceRows: rows, eventsJson });
  };
  const baselinePooled = scorer.pool([run(10, 20)]); // 10 dropped frames during the hold
  const candidatePooled = scorer.pool([run(0, 0)]);
  const v = compareCandidateAgainstBaseline({ goal, baselinePooled, candidatePooled, hypothesisMetric: "holdDropoutFrames", reproducibility: "CLEAN_COMMIT" });
  assert.equal(v.hypothesisCheck?.improvement, 10, JSON.stringify(v));
  assert.ok(v.eligible, `${v.verdict}: ${v.reason}`);
  const worse = compareCandidateAgainstBaseline({ goal, baselinePooled: candidatePooled, candidatePooled: baselinePooled, hypothesisMetric: "holdDropoutFrames", reproducibility: "CLEAN_COMMIT" });
  assert.ok(!worse.eligible, "a config that drops frames is not eligible");
});
