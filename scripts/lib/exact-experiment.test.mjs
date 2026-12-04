import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { applyToRecipe, exactReference, judge, liveFidelity, longestPauseMs, outputsDiffer, recipeDiff, replayConfig, scoreHalf, splitHalves, windowsInside, windowsWithFrames } from "./exact-experiment.mjs";
import { loadTapeSdk } from "./load-sdk.mjs";
import * as drag from "./scorers/drag.mjs";

/** A right hand (display space) that pinches when pinchDist is small; same builder as tape-replay.test.mjs. */
function makeHand(sdk, cx, cy, pinchDist) {
  const s = 0.12;
  const sign = -1;
  const pts = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  pts[0] = { x: cx, y: cy + s, z: 0 };
  for (const [idx, xOff] of [[5, sign * 0.32], [9, sign * 0.08], [13, -sign * 0.14], [17, -sign * 0.34]]) {
    const mx = cx + xOff * s;
    pts[idx] = { x: mx, y: cy, z: 0 };
    pts[idx + 1] = { x: mx, y: cy - s * 0.36, z: 0 };
    pts[idx + 2] = { x: mx, y: cy - s * 0.65, z: 0 };
    pts[idx + 3] = { x: mx, y: cy - s * 0.95, z: 0 };
  }
  pts[1] = { x: cx + sign * s * 0.35, y: cy + s * 0.55, z: 0 };
  pts[2] = { x: cx + sign * s * 0.5, y: cy + s * 0.3, z: 0 };
  pts[3] = { x: cx + sign * s * 0.52, y: cy + s * 0.06, z: 0 };
  pts[4] = { x: pts[8].x + sign * pinchDist * 0.56, y: pts[8].y, z: 0 };
  return sdk.buildSpatialHandFromLandmarks({ id: "h1", handedness: "Right", score: 0.96, landmarks: pts, mirrorX: false, aspectRatio: 16 / 9, engineId: "browser:mediapipe-hands" });
}

const RECIPE = { calibrationOverrides: { pinchThreshold: 0.055, mirrorX: true }, interactionConfig: {}, modelOverrides: { hands: "browser:mediapipe-hands" } };

/**
 * A recorded sim-live run on disk: 12 s at 50 fps, a pinch every 2 s whose finger gap (0.05) only counts
 * as a pinch with a threshold above it, so the current defaults (0.055) take hold and a stricter one doesn't.
 */
async function recordClip() {
  const sdk = await loadTapeSdk();
  const engine = new sdk.SpatialGestureEngine();
  const lines = [];
  const rec = new sdk.EngineTapeRecorder(engine, (l) => lines.push(l));
  rec.start({ test: true });
  const rows = [];
  const windows = [];
  for (let n = 0; n < 600; n++) {
    const t = n / 50;
    const phase = t % 2;
    const pinch = phase >= 1 && phase < 1.6;
    const hand = makeHand(sdk, 0.5 + 0.1 * Math.sin(t), 0.5, pinch ? 0.03 : 0.12);
    const calibration = { ...sdk.DEFAULT_CALIBRATION, pinchThreshold: 0.055 };
    const controls = engine.update({ hands: [hand], timestampMs: 1000 + n * 20, calibration, mirrored: true, aspectRatio: 16 / 9 });
    const row = sdk.serializeFrameToTraceRow({ frameSeq: n, timestampMs: 1000 + n * 20, source: { fps: 50 }, hands: [hand], controls }, n * 20, false);
    row.videoTimeSec = t;
    row.engineTick = rec.lastUpdateTimestampMs === 1000 + n * 20 ? rec.lastUpdateIndex : null;
    rows.push(row);
  }
  rec.stop();
  for (let k = 0; k < 6; k++) {
    windows.push({ kind: "aim", startSec: k * 2, endSec: k * 2 + 1 }, { kind: "grab", startSec: k * 2 + 1, endSec: k * 2 + 1.6 }, { kind: "aim", startSec: k * 2 + 1.6, endSec: k * 2 + 2 });
  }
  const clipDir = fs.mkdtempSync(path.join(os.tmpdir(), "exact-exp-"));
  const runDir = path.join(clipDir, "runs", "sim-live-1");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "trace.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  fs.writeFileSync(path.join(runDir, "engine_tape.jsonl.gz"), zlib.gzipSync(lines.join("\n") + "\n"));
  fs.writeFileSync(path.join(runDir, "run.json"), JSON.stringify({ id: "sim-live-1", kind: "sim-live", trace: "trace.jsonl", tape: "engine_tape.jsonl.gz", createdAt: "2026-12-03T00:00:00Z", config: { recipe: RECIPE } }));
  return { clipDir, events: { windows } };
}

test("recipe diffs are leaf paths, and applying them gives the target recipe", () => {
  const to = applyToRecipe(RECIPE, [{ path: "calibrationOverrides.pinchThreshold", value: 0.07 }, { path: "interactionConfig.deadzone", value: 0.1 }]);
  assert.deepEqual(recipeDiff(RECIPE, to), [
    { path: "calibrationOverrides.pinchThreshold", value: 0.07, removed: false },
    { path: "interactionConfig.deadzone", value: 0.1, removed: false },
  ]);
  assert.deepEqual(recipeDiff(RECIPE, RECIPE), []);
  // An experiment config's recipe carries its id and label: names, not settings.
  assert.deepEqual(recipeDiff(RECIPE, { ...RECIPE, id: "exp:baseline", label: "Current defaults" }), []);
});

test("halves split at the window boundary that puts half the grabs on each side", () => {
  const ws = [0, 1, 2, 3].flatMap((k) => [{ kind: "aim", startSec: k * 2, endSec: k * 2 + 1 }, { kind: "grab", startSec: k * 2 + 1, endSec: k * 2 + 2 }]);
  assert.deepEqual(splitHalves(ws, 8), { tune: [0, 4], check: [4, 8], cutSec: 4 });
});

test("an exact reference is proven first, and settings replay from it; models and mirror need sim-live", async () => {
  const { clipDir, events } = await recordClip();
  const ref = await exactReference(clipDir);
  assert.equal(ref.runId, "sim-live-1", ref.reason);
  assert.equal(JSON.parse(fs.readFileSync(path.join(clipDir, "runs", "sim-live-1", "parity.json"), "utf8")).status, "exact");

  const base = await replayConfig(ref, RECIPE);
  assert.equal(base.changes.length, 0);
  assert.equal(base.changedVsReference, 0, "the current defaults replay to the recorded outputs");

  const strict = await replayConfig(ref, applyToRecipe(RECIPE, [{ path: "calibrationOverrides.pinchThreshold", value: 0.02 }]));
  assert.ok(outputsDiffer(strict.outputHashes, base.outputHashes) > 0);
  const halves = splitHalves(events.windows, 12);
  const gate = { targets: drag.defaultGate.targets, goal: drag.defaultGate.goal };
  const b = drag.pool([scoreHalf(drag, base.rows, events, halves.tune)]);
  const c = drag.pool([scoreHalf(drag, strict.rows, events, halves.tune)]);
  assert.ok(c.missedGrabs > b.missedGrabs, "a threshold below the finger gap misses the pinches");
  assert.equal(judge(gate, b, c, "CLEAN_COMMIT").verdict, "WORSE");
  assert.equal(judge(gate, b, b, "CLEAN_COMMIT").verdict, "NOT_BETTER");

  for (const p of ["modelOverrides.hands", "calibrationOverrides.mirrorX", "calibrationOverrides.operatorLockMode"]) {
    const value = p.endsWith("hands") ? "backend:apple-vision-hands" : p.endsWith("mirrorX") ? false : "off";
    const r = await replayConfig(ref, applyToRecipe(RECIPE, [{ path: p, value }]));
    assert.deepEqual(r.needsSimLive, [p]);
  }
});

test("no exact reference, no experiment: a tape that doesn't reproduce its trace is refused", async () => {
  const { clipDir } = await recordClip();
  const f = path.join(clipDir, "runs", "sim-live-1", "trace.jsonl");
  const rows = fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const k = rows.findIndex((r) => r.gesture !== "idle");
  rows[k].gesture = "tampered";
  fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const ref = await exactReference(clipDir);
  assert.equal(ref.runId, null);
  assert.match(ref.reason, /no run is an exact, live-like reference \(sim-live-1: diverged\)/);
});

test("a sim-live run is like live where it grabs when live grabbed and sees the hand as often", () => {
  const rows = (rate, from, to, { hand = 1, grab = () => false } = {}) =>
    Array.from({ length: Math.round((to - from) * rate) }, (_, i) => {
      const t = from + i / rate;
      return { videoTimeSec: t, handsCount: i % 10 < hand * 10 ? 1 : 0, controls: { pinchActive: grab(t) } };
    });
  const grabs = (t) => t % 4 < 1;
  const live = rows(50, 0, 40, { grab: grabs });
  const slow = liveFidelity(live, rows(12, 0, 40, { grab: grabs }));
  assert.equal(slow.ok, true, "slow but agreeing is like live");
  assert.deepEqual(slow.faithful, [[0, 40]]);
  const drifts = liveFidelity(live, [...rows(28, 0, 30, { grab: grabs }), ...rows(28, 30, 40)]);
  assert.match(drifts.problems[0], /^30–40 s grabs agree with live 80% of the time/);
  assert.deepEqual(drifts.faithful, [[0, 30]]);
  assert.equal(drifts.coverage, 0.75);
  const lost = liveFidelity(live, [...rows(28, 0, 30, { grab: grabs }), ...rows(28, 30, 40, { hand: 0.5, grab: grabs })]);
  assert.match(lost.problems[0], /30–40 s sees a hand 50% of the time vs 100% live/);
  assert.deepEqual(windowsInside([{ startSec: 1, endSec: 2 }, { startSec: 29, endSec: 31 }, { startSec: 35, endSec: 36 }], drifts.faithful), [{ startSec: 1, endSec: 2 }]);
});

test("an exact sim-live reference is refused when it doesn't behave like the live trace", async () => {
  const { clipDir } = await recordClip();
  const sim = fs.readFileSync(path.join(clipDir, "runs", "sim-live-1", "trace.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  // Live grabbed at other moments than this run did: not a stand-in for live.
  const live = sim.map((r) => ({ ...r, controls: { ...r.controls, pinchActive: !r.controls.pinchActive } }));
  fs.writeFileSync(path.join(clipDir, "live_trace.jsonl"), live.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const ref = await exactReference(clipDir);
  assert.equal(ref.runId, null);
  assert.match(ref.reason, /like live in only 0% of the session/);
  fs.writeFileSync(path.join(clipDir, "live_trace.jsonl"), sim.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const ok = await exactReference(clipDir);
  assert.equal(ok.runId, "sim-live-1");
  assert.deepEqual(ok.faithful, [[0, 10]]);
});

test("a window counts only if the reference ran the engine through it about as often as live did", () => {
  const at = (from, to, hz) => Array.from({ length: Math.round((to - from) * hz) }, (_, i) => ({ videoTimeSec: from + i / hz, engineTick: i }));
  const live = at(0, 20, 50);
  const pinch = { kind: "grab", startSec: 10, endSec: 11 };
  // The drag clip's sim-live: 30 updates a second, then a single update across a 1 s pinch.
  const starved = [...at(0, 9.5, 30), { videoTimeSec: 10.4, engineTick: 999 }, ...at(11.2, 20, 30)];
  assert.equal(longestPauseMs(starved, 9.5, 11), 900);
  const { kept, dropped } = windowsWithFrames([pinch], starved, live);
  assert.equal(kept.length, 0);
  assert.equal(dropped[0].pauseMs, 900);
  // Every video frame (30 a second) is enough, even though live updated 50 times a second.
  assert.equal(windowsWithFrames([pinch], at(0, 20, 30), live).kept.length, 1);
  // Where live itself paused as long (no camera frames), the reference isn't blamed for it.
  const liveGap = [...at(0, 9.5, 50), ...at(11.2, 20, 50)];
  assert.equal(windowsWithFrames([pinch], starved, liveGap).kept.length, 1);
});
