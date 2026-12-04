import assert from "node:assert/strict";
import test from "node:test";
import { judge } from "./exact-experiment.mjs";
import { getScorer } from "./scorers/index.mjs";
import { gateFromWin, loadCatalog } from "./win.mjs";

const cat = loadCatalog("drag");
const win = {
  targets: [{ metric: "missedGrabs", minGain: 1, margin: 0 }, { metric: "holdJitterMilli", minGainPct: 15, minGainFloor: 0.05, marginPct: 10 }],
  guards: [{ metric: "falseGrabs", margin: 0 }, { metric: "medianTakeHoldMs", margin: 60 }],
};

test("every scorer describes its metrics in plain words, with which way is better", () => {
  for (const id of ["drag", "gesture-events", "hold-stability", "aim-hand", "readout"]) {
    const c = loadCatalog(id);
    assert.ok(c?.metrics && Object.keys(c.metrics).length, id);
    for (const [m, meta] of Object.entries(c.metrics)) {
      assert.ok(meta.label && meta.means, `${id}.${m} needs a label and a meaning`);
      assert.ok(["lower", "higher"].includes(meta.better), `${id}.${m} says which way is better`);
      // A target can only be won where the scorer reports the footage covers it.
      const cov = Object.keys(getScorer(id).pool([]).coverage || {});
      for (const k of meta.needs || []) assert.ok(cov.includes(k), `${id}.${m} needs '${k}', which ${id}'s pool doesn't report (${cov.join(", ")})`);
    }
  }
});

test("a win becomes the gate: targets must improve by their amount, and nothing listed may get worse", () => {
  const g = gateFromWin(win, cat);
  assert.deepEqual(g.targets, ["missedGrabs", "holdJitterMilli"]);
  const goal = g.goal({ missedGrabs: 3, holdJitterMilli: 4, falseGrabs: 0, medianTakeHoldMs: 20 });
  assert.equal(goal.hypothesisMetrics.missedGrabs.minGain, 1);
  assert.equal(goal.hypothesisMetrics.holdJitterMilli.minGain, 0.6, "15% of the baseline's 4");
  assert.deepEqual(goal.hypothesisMetrics.missedGrabs.requiresCoverage, ["grab"]);
  assert.deepEqual(goal.hardChecks.map((c) => [c.metric, c.op, c.minRegressionMargin]), [
    ["missedGrabs", "<=", 0],
    ["holdJitterMilli", "<=", 0.4],
    ["falseGrabs", "<=", 0],
    ["medianTakeHoldMs", "<=", 60],
  ]);
  const base = { missedGrabs: 3, holdJitterMilli: 4, falseGrabs: 0, medianTakeHoldMs: 20, coverage: { grab: true, hold: true } };
  const gate = { targets: g.targets, goal: g.goal };
  assert.equal(judge(gate, base, { ...base, missedGrabs: 1 }, "CLEAN_COMMIT").verdict, "BETTER");
  assert.equal(judge(gate, base, { ...base, missedGrabs: 1, falseGrabs: 1 }, "CLEAN_COMMIT").verdict, "WORSE", "a guard got worse");
  assert.equal(judge(gate, base, { ...base, holdJitterMilli: 3.5 }, "CLEAN_COMMIT").verdict, "NOT_BETTER", "0.5 less jitter is under the 0.6 needed");
});

test("a guard's absolute limit holds when the defaults are within it", () => {
  const g = gateFromWin({ targets: [{ metric: "missedGrabs", minGain: 1, margin: 0 }], guards: [{ metric: "medianTakeHoldMs", margin: 200, limit: 300 }] }, cat);
  const base = { missedGrabs: 3, medianTakeHoldMs: 250, coverage: { grab: true, hold: true } };
  const gate = { targets: g.targets, goal: g.goal };
  assert.equal(judge(gate, base, { ...base, missedGrabs: 1, medianTakeHoldMs: 290 }, "CLEAN_COMMIT").verdict, "BETTER");
  assert.equal(judge(gate, base, { ...base, missedGrabs: 1, medianTakeHoldMs: 320 }, "CLEAN_COMMIT").verdict, "WORSE", "within the 200 ms allowance, but past the 300 ms limit the defaults kept");
});
