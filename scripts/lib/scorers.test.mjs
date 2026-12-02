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
