import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { diagnose, pool, score, toWorkstation } from "./scorers/drag.mjs";

/** 30 fps trace: grabbing where `active(t)`, refused as `block(t)`, pointer jitter `jit` while holding. */
function trace(active, block = () => null, jit = () => 0, hands = () => 1) {
  const rows = [];
  for (let i = 0; i <= 600; i++) {
    const t = i / 30;
    const a = active(t);
    rows.push({
      tMs: Math.round(t * 1000),
      handsCount: hands(t),
      blockReason: a ? null : block(t),
      pointerNorm: { x: 0.5 + jit(t) * (i % 2 ? 1 : -1), y: 0.5 },
      controls: { pinchActive: a },
    });
  }
  return rows;
}

const gold = {
  windows: [
    { kind: "grab", startSec: 1, endSec: 3, hand: "right" },
    { kind: "hold", startSec: 2, endSec: 3 },
    { kind: "grab", startSec: 5, endSec: 7, hand: "left", nearFace: true },
    { kind: "grab", startSec: 9, endSec: 11, hand: "right" },
    { kind: "rest", startSec: 13, endSec: 16 },
  ],
};

describe("drag scorer", () => {
  it("counts grabs taken, misses near the face with their refusal reason, drops and jitter", () => {
    const rows = trace(
      (t) => (t >= 1.2 && t <= 3) || (t >= 9.1 && t <= 9.8) || (t >= 10.2 && t <= 11),
      (t) => (t >= 5 && t <= 7 ? "face-occlusion" : null),
      (t) => (t >= 2 && t <= 3 ? 0.004 : 0),
    );
    const r = score({ traceRows: rows, eventsJson: gold });
    assert.equal(r.metrics.grabsExpected, 3);
    assert.equal(r.metrics.grabsTaken, 2);
    assert.equal(r.metrics.missedGrabs, 1);
    assert.equal(r.metrics.medianTakeHoldMs, 200);
    assert.equal(r.metrics.drops, 1, "the 9.8–10.2 s gap is a drop");
    assert.ok(r.metrics.holdJitterMilli > 5);
    assert.deepEqual(Object.keys(r.metrics.blockReasons), ["face-occlusion"]);
    assert.equal(r.metrics.byCondition["nearFace:yes"].takeHoldRate, 0);
    // The hand × nearFace cell separates "left hand" from "near the face".
    assert.deepEqual(r.metrics.byCondition["hand:left & nearFace:yes"], { grabs: 1, taken: 0, drops: 0, takeHoldRate: 0 });
    assert.equal(r.metrics.byCondition["hand:right & nearFace:no"].grabs, 2);
    assert.equal(r.metrics.falseGrabs, 0);
    const verdicts = r.rows.filter((x) => x.kind === "grab").map((x) => x.verdict);
    assert.deepEqual(verdicts, ["MATCH", "MISSED", "DROPPED"]);
    const layers = r.diagnosis.map((d) => d.layer);
    assert.ok(layers.includes("logic"), JSON.stringify(r.diagnosis));
    assert.match(r.diagnosis.find((d) => d.layer === "logic").evidence, /face-occlusion/);
    assert.ok(layers.includes("signal"), "jitter while held still");
    assert.ok(["A", "B", "C", "D", "F"].includes(r.grade));
    const ws = toWorkstation(r, rows);
    assert.ok(ws.lanes[0].segments.some((s) => s.kind === "refused: face-occlusion"));
    assert.equal(pool([r, r]).grabsExpected, 6);
  });

  it("a perfect run grades A and a lost hand reads as perception", () => {
    const perfect = score({ traceRows: trace((t) => (t >= 1.1 && t <= 3) || (t >= 5.1 && t <= 7) || (t >= 9.1 && t <= 11)), eventsJson: gold });
    assert.equal(perfect.grade, "A");
    assert.deepEqual(perfect.diagnosis, []);
    const lost = score({ traceRows: trace((t) => t >= 1.1 && t <= 3, () => null, () => 0, (t) => (t >= 5 && t <= 11 ? 0 : 1)), eventsJson: gold });
    assert.equal(lost.diagnosis[0].layer, "perception");
    assert.equal(diagnose({ metrics: {} }).length, 0);
  });

  it("grabs during rest are false grabs, but a release still settling as the rest begins isn't", () => {
    const r = score({ traceRows: trace((t) => t >= 14 && t <= 14.5), eventsJson: gold });
    assert.equal(r.metrics.falseGrabs, 1);
    const settling = score({ traceRows: trace((t) => t >= 12.5 && t <= 13.2), eventsJson: gold });
    assert.equal(settling.metrics.falseGrabs, 0);
  });

  it("a grab taken a frame or two before the labelled touch and held into it is that grab, early; one that lets go isn't", () => {
    // The drag clip at 83.69 / 90.71 s: the fingers touch one or two frames before the labelled IN (83.74 / 90.74 s).
    const g = { windows: [{ kind: "aim", startSec: 2, endSec: 6 }, { kind: "grab", startSec: 6, endSec: 8, hand: "right" }] };
    const early = score({ traceRows: trace((t) => t >= 5.94 && t <= 8), eventsJson: g });
    assert.equal(early.metrics.falseGrabs, 0);
    assert.equal(early.metrics.earlyTakes, 1);
    assert.equal(early.metrics.grabsTaken, 1);
    // Too early (0.5 s before), or let go before the grab: still a false grab.
    assert.equal(score({ traceRows: trace((t) => t >= 5.5 && t <= 8), eventsJson: g }).metrics.falseGrabs, 1);
    assert.equal(score({ traceRows: trace((t) => (t >= 5.8 && t <= 5.9) || (t >= 6.1 && t <= 8)), eventsJson: g }).metrics.falseGrabs, 1);
    assert.match(early.scorerVersion, /\+drag\.2$/);
  });

  it("aiming is its own kind: grabs and closes fired while aiming are the app misfiring", () => {
    const aimGold = { windows: [{ kind: "aim", startSec: 2, endSec: 6 }, { kind: "grab", startSec: 7, endSec: 9 }] };
    const rows = trace((t) => (t >= 4 && t <= 4.4) || (t >= 7.1 && t <= 9));
    rows.forEach((r) => (r.deselectSeq = r.tMs >= 5000 ? 1 : 0)); // a close fires at 5 s, mid-aim
    const r = score({ traceRows: rows, eventsJson: aimGold });
    assert.equal(r.metrics.falseGrabsAim, 1);
    assert.equal(r.metrics.falseGrabsRest, 0);
    assert.equal(r.metrics.unintendedCloses, 1);
    assert.ok(r.diagnosis.some((d) => /open-palm hold/.test(d.try)));
  });

  it("a contiguous labelling (grab | hold | grab side by side) is one pinch, same as a hold nested in a grab", () => {
    const nested = { windows: [{ kind: "aim", startSec: 0, endSec: 1 }, { kind: "grab", startSec: 1, endSec: 3, hand: "right" }, { kind: "hold", startSec: 2, endSec: 2.6 }, { kind: "aim", startSec: 3, endSec: 4 }] };
    const tiled = {
      windows: [
        { kind: "aim", startSec: 0, endSec: 1 },
        { kind: "grab", startSec: 1, endSec: 2, hand: "right" },
        { kind: "hold", startSec: 2, endSec: 2.6 },
        { kind: "grab", startSec: 2.6, endSec: 3 },
        { kind: "aim", startSec: 3, endSec: 4 },
        { kind: "unclear", startSec: 4, endSec: 5 },
      ],
    };
    const rows = trace((t) => t >= 1.1 && t <= 3);
    const a = score({ traceRows: rows, eventsJson: nested });
    const b = score({ traceRows: rows, eventsJson: tiled });
    assert.equal(b.metrics.grabsExpected, 1);
    assert.equal(b.metrics.drops, 0);
    assert.equal(b.metrics.byCondition["hand:right"].grabs, 1);
    assert.deepEqual({ ...b.metrics }, { ...a.metrics });
  });

  it("one odd hold doesn't swing the hold numbers (median), and the worst is still shown", () => {
    const holds = {
      windows: [
        { kind: "grab", startSec: 1, endSec: 12 },
        { kind: "hold", startSec: 2, endSec: 3 },
        { kind: "hold", startSec: 5, endSec: 6 },
        { kind: "hold", startSec: 8, endSec: 9 },
      ],
    };
    const r = score({ traceRows: trace((t) => t >= 1 && t <= 12, () => null, (t) => (t >= 8 && t <= 9 ? 0.02 : 0.0005)), eventsJson: holds });
    assert.ok(r.metrics.holdJitterMilli < 2, String(r.metrics.holdJitterMilli));
    assert.ok(r.metrics.holdJitterMaxMilli > 20);
  });
});
