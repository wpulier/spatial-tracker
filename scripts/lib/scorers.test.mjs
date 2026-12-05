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

test("gesture-events tells real pan (grab-pan) from held pinch (pinch-tap) and measures select/drag/cursor-return", () => {
  const scorer = getScorer("gesture-events");
  const eventsJson = {
    fps: 50,
    windows: [
      { kind: "aim", startSec: 0.0, endSec: 1.0 },
      // Select 1 (1.0–1.3): fires cleanly on release, never pans; cursor returns after 140 ms cooldown
      { kind: "select", startSec: 1.0, endSec: 1.3 },
      { kind: "aim", startSec: 1.3, endSec: 2.0 },
      // Select 2 (2.0–2.3): slips into grab-pan and fires no select -> missed select + selectThatPanned
      { kind: "select", startSec: 2.0, endSec: 2.3 },
      { kind: "aim", startSec: 2.3, endSec: 3.0 },
      // Drag 1 (3.0–4.0): real grab-pan starts at 3.06 (60 ms take-hold), wrongly fires select at release (4.04)
      { kind: "drag", startSec: 3.0, endSec: 4.0 },
      { kind: "aim", startSec: 4.0, endSec: 5.0 },
      // Drag 2 (5.0–6.0): held pinch (pinch-tap) only, NEVER enters grab-pan -> dragMisses += 1!
      { kind: "drag", startSec: 5.0, endSec: 6.0 },
      { kind: "aim", startSec: 6.0, endSec: 7.0 },
      // Zoom (7.0–8.0): two-hand-scale engages cleanly
      { kind: "zoom", startSec: 7.0, endSec: 8.0 },
      { kind: "aim", startSec: 8.0, endSec: 9.0 },
    ],
  };

  const rows = [];
  let selectSeq = 0;
  for (let n = 0; n <= 450; n++) {
    const t = Number((n / 50).toFixed(3));
    let gesture = "point";
    let activeChannel = "aim";
    let pointerNorm = { x: 0.5, y: 0.5 };
    let pinchActive = false;
    let twoHandScaleActive = false;

    if (t >= 1.02 && t < 1.3) {
      gesture = "pinch-tap";
      activeChannel = "select";
      pinchActive = true;
    } else if (Math.abs(t - 1.3) < 0.005) {
      selectSeq++;
      gesture = "pinch-tap";
      activeChannel = "select";
    } else if (t > 1.3 && t < 1.44) {
      // Cooldown hides cursor (140 ms return latency)
      gesture = "idle";
      activeChannel = null;
      pointerNorm = null;
    } else if (t >= 2.02 && t < 2.3) {
      gesture = "grab-pan";
      activeChannel = "pan";
      pinchActive = true;
    } else if (t >= 2.3 && t < 2.36) {
      // 60 ms cursor return after select 2
      gesture = "idle";
      activeChannel = null;
      pointerNorm = null;
    } else if (t >= 3.0 && t < 3.06) {
      gesture = "pinch-tap";
      activeChannel = "select";
      pinchActive = true;
    } else if (t >= 3.06 && t < 4.0) {
      gesture = "grab-pan";
      activeChannel = "pan";
      pinchActive = true;
    } else if (Math.abs(t - 4.04) < 0.005) {
      // Erroneous select fired on drag release!
      selectSeq++;
      gesture = "idle";
      activeChannel = null;
      pointerNorm = null;
    } else if (t >= 4.0 && t < 4.2) {
      // 200 ms cursor return after drag 1
      gesture = "idle";
      activeChannel = null;
      pointerNorm = null;
    } else if (t >= 5.02 && t < 5.98) {
      // Held pinch only — NEVER enters grab-pan!
      gesture = "pinch-tap";
      activeChannel = "select";
      pinchActive = true;
    } else if (t >= 6.0 && t < 6.08) {
      // 80 ms cursor return after drag 2
      gesture = "idle";
      activeChannel = null;
      pointerNorm = null;
    } else if (t >= 6.45 && t < 6.65) {
      // Spurious pan during aim -> falsePans += 1
      gesture = "grab-pan";
      activeChannel = "pan";
      pinchActive = true;
    } else if (t >= 7.05 && t < 7.95) {
      gesture = "two-hand-scale";
      activeChannel = "zoom";
      twoHandScaleActive = true;
    }

    rows.push({
      videoTimeSec: t,
      gesture,
      activeChannel,
      handsCount: twoHandScaleActive ? 2 : 1,
      selectSeq,
      deselectSeq: 0,
      pointerNorm,
      controls: {
        gesture,
        activeChannel,
        pinchActive,
        twoHandScaleActive,
        pointerX: pointerNorm ? pointerNorm.x : 0.5,
        pointerY: pointerNorm ? pointerNorm.y : 0.5,
      },
    });
  }

  const res = scorer.score({ traceRows: rows, eventsJson });
  assert.equal(res.metrics.selectExpected, 2);
  assert.equal(res.metrics.selectMisses, 1, "select 2 missed");
  assert.equal(res.metrics.selectsThatPanned, 1, "select 2 slipped into grab-pan");
  assert.equal(res.metrics.selectsDuringDrags, 1, "drag 1 fired select on release");
  assert.equal(res.metrics.phantomSelects, 1, "unmatched drag release select is also a phantom");
  assert.equal(res.metrics.dragExpected, 2);
  assert.equal(res.metrics.dragHits, 1, "only drag 1 entered real grab-pan");
  assert.equal(res.metrics.dragMisses, 1, "drag 2 stayed pinch-tap and never panned");
  assert.equal(res.metrics.medianDragTakeHoldMs, 60, "drag 1 started panning 60 ms after touch");
  assert.equal(res.metrics.zoomExpected, 1);
  assert.equal(res.metrics.zoomMisses, 0);
  assert.equal(res.metrics.falsePans, 1, "spurious grab-pan during aim");
  // Cursor returns: [140, 60, 200, 80] sorted -> [60, 80, 140, 200], p50 index floor(0.5*3)=1 -> 80 ms
  assert.equal(res.metrics.cursorReturnCount, 4);
  assert.equal(res.metrics.medianCursorReturnMs, 80);

  const pooled = scorer.pool([res]);
  assert.equal(pooled.dragMisses, 1);
  assert.equal(pooled.selectsDuringDrags, 1);
  assert.equal(pooled.selectsThatPanned, 1);
  assert.equal(pooled.medianDragTakeHoldMs, 60);
  assert.equal(pooled.medianCursorReturnMs, 80);
  assert.equal(pooled.coverage.drag, true);
  assert.equal(pooled.coverage.zoom, true);
  assert.equal(pooled.coverage.cursor_return, true);

  const ws = scorer.toWorkstation(res, rows, { eventsJson });
  assert.ok(ws.lanes[0].segments.some((s) => s.kind === "drag"), "detailed lane draws real pan as drag");
  assert.ok(ws.lanes[0].segments.some((s) => s.kind === "pinch-hold"), "detailed lane draws held pinch as pinch-hold");
});

test("gesture-events leaves events inside unclear windows out of phantomSelects and phantomDismisses", () => {
  const scorer = getScorer("gesture-events");
  const eventsJson = {
    fps: 50,
    durationSec: 4,
    windows: [
      { startSec: 0, endSec: 1.0, kind: "aim" },
      { startSec: 1.0, endSec: 2.5, kind: "unclear" },
      { startSec: 2.5, endSec: 4.0, kind: "aim" },
    ],
  };
  const rows = [];
  let selectSeq = 0;
  let deselectSeq = 0;
  for (let i = 0; i <= 200; i++) {
    const t = Number((i * 0.02).toFixed(3));
    if (Math.abs(t - 1.5) < 0.005) selectSeq++; // inside unclear -> NOT a phantom
    if (Math.abs(t - 2.0) < 0.005) deselectSeq++; // inside unclear -> NOT a phantom
    if (Math.abs(t - 3.2) < 0.005) selectSeq++; // inside aim -> IS a phantom
    rows.push({
      videoTimeSec: t,
      gesture: "point",
      activeChannel: "aim",
      handsCount: 1,
      selectSeq,
      deselectSeq,
      pointerNorm: { x: 0.5, y: 0.5 },
      controls: { gesture: "point", activeChannel: "aim", pinchActive: false, twoHandScaleActive: false },
    });
  }
  const res = scorer.score({ traceRows: rows, eventsJson });
  assert.equal(res.metrics.phantomSelects, 1, "only the aim-window select counts as phantom");
  assert.equal(res.metrics.phantomDismisses, 0, "unclear-window dismiss is excluded");
  const ws = scorer.toWorkstation(res, rows, { eventsJson });
  const phantoms = ws.rows.filter((r) => r.verdict === "PHANTOM");
  assert.equal(phantoms.length, 1);
  assert.equal(phantoms[0].actualInSec, 3.2);
});
