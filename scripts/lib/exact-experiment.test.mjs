import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { applyToRecipe, exactReference, judge, liveFidelity, longestPauseMs, outputsDiffer, recipeDiff, replayConfig, scoreHalf, seenClips, selectFootage, specFingerprint, splitHalves, windowsInside, windowsWithFrames, withdrawalOf } from "./exact-experiment.mjs";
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

test("the reference is the sim-live run that can judge the most gold windows, not the newest", async () => {
  const { clipDir, events } = await recordClip();
  fs.writeFileSync(path.join(clipDir, "events.json"), JSON.stringify(events));
  const one = path.join(clipDir, "runs", "sim-live-1");
  const rows = fs.readFileSync(path.join(one, "trace.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  fs.writeFileSync(path.join(clipDir, "live_trace.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  // A newer sim-live that has no rows through two pinches (it starved there). Its tape still replays exactly
  // and it agrees with live on the frames it has, so only the window check tells the two apart.
  const two = path.join(clipDir, "runs", "sim-live-2");
  fs.mkdirSync(two, { recursive: true });
  const thin = rows.filter((r) => !((r.videoTimeSec > 0.6 && r.videoTimeSec < 1.7) || (r.videoTimeSec > 2.6 && r.videoTimeSec < 3.7)));
  fs.writeFileSync(path.join(two, "trace.jsonl"), thin.map((r) => JSON.stringify(r)).join("\n") + "\n");
  fs.copyFileSync(path.join(one, "engine_tape.jsonl.gz"), path.join(two, "engine_tape.jsonl.gz"));
  fs.writeFileSync(path.join(two, "run.json"), JSON.stringify({ id: "sim-live-2", kind: "sim-live", trace: "trace.jsonl", tape: "engine_tape.jsonl.gz", createdAt: "2026-12-04T00:00:00Z", config: { recipe: RECIPE } }));
  const ref = await exactReference(clipDir);
  assert.equal(ref.runId, "sim-live-1");
  const parity2 = JSON.parse(fs.readFileSync(path.join(two, "parity.json"), "utf8"));
  assert.equal(parity2.status, "exact");
  assert.ok(parity2.live.coverage >= 0.6, "the starved run passes the block check: only windows tell them apart");
});

test("an experiment runs on the footage its spec names, and refuses footage that isn't gold", () => {
  const gold = [{ id: "dev-clip" }, { id: "take-1" }, { id: "take-2" }];
  const study = { requests: [{ id: "r1", clips: [] }, { id: "r2", clips: ["take-1", "take-2"] }] };
  assert.deepEqual(selectFootage(gold, {}, study).map((c) => c.id), ["dev-clip", "take-1", "take-2"]);
  assert.deepEqual(selectFootage(gold, { footage: { requests: ["r2"] } }, study).map((c) => c.id), ["take-1", "take-2"]);
  assert.deepEqual(selectFootage(gold, { footage: { clips: ["take-2"] } }, study).map((c) => c.id), ["take-2"]);
  assert.throws(() => selectFootage(gold, { footage: { requests: ["r1"] } }, study), /no recordings yet/);
  assert.throws(() => selectFootage(gold, { footage: { clips: ["take-3"] } }, study), /Not gold yet.*take-3/);
  assert.throws(() => selectFootage(gold, { footage: { requests: ["r9"] } }, study), /doesn't have/);
});

test("footage an earlier experiment used is seen; a re-run of the same frozen spec doesn't count", () => {
  const spec = { id: "confirm", footage: { requests: ["r2"] } };
  const sha = specFingerprint(spec);
  assert.equal(sha, specFingerprint(JSON.parse(JSON.stringify(spec))));
  assert.notEqual(sha, specFingerprint({ ...spec, targets: ["drops"] }));
  const log = [
    { event: "experiment", experimentId: "first-pass", clips: [{ id: "dev-clip" }] },
    { event: "note", text: "anything" },
    { event: "experiment", experimentId: "confirm", specSha: sha, clips: [{ id: "take-1" }] },
  ];
  const seen = seenClips(log, { experimentId: "confirm", specSha: sha });
  assert.deepEqual([...seen.keys()], ["dev-clip"]);
  assert.deepEqual([...seen.get("dev-clip")], ["first-pass"]);
  // The same experiment id with a changed spec: its earlier results were looked at.
  assert.deepEqual([...seenClips(log, { experimentId: "confirm", specSha: "changed" }).keys()].sort(), ["dev-clip", "take-1"]);
});

test("a withdrawal covers that experiment's results in its time range, logged before it", () => {
  const a = { event: "experiment", experimentId: "vis", at: "2026-12-04T13:53:06Z" };
  const b = { event: "experiment", experimentId: "vis", at: "2026-12-04T13:57:39Z" };
  const w = { event: "withdrawal", experimentId: "vis", from: "2026-12-04T13:53:00Z", to: "2026-12-04T13:53:59Z", reason: "starved reference", at: "2026-12-04T15:00:00Z" };
  const log = [a, b, w];
  assert.equal(withdrawalOf(a, log)?.reason, "starved reference");
  assert.equal(withdrawalOf(b, log), null);
  assert.equal(withdrawalOf({ ...a, experimentId: "other" }, log), null);
  // A withdrawal can't reach forward to results logged after it.
  const later = { event: "experiment", experimentId: "vis", at: "2026-12-04T16:00:00Z" };
  assert.equal(withdrawalOf(later, [...log, later]), null);
  assert.equal(withdrawalOf(later, [{ ...w, from: null, to: null }, later]), null);
});

test("splitHalves and scoreHalf keep select/drag release transitions intact without boundary phantom selects", async () => {
  const { getScorer } = await import("./scorers/index.mjs");
  const ge = getScorer("gesture-events");
  const events = {
    fps: 50,
    windows: [
      { kind: "aim", startSec: 0, endSec: 1 },
      { kind: "select", startSec: 1, endSec: 1.3 },
      { kind: "aim", startSec: 1.3, endSec: 2.5 },
      { kind: "drag", startSec: 2.5, endSec: 3.5 },
      { kind: "aim", startSec: 3.5, endSec: 4.5 },
      { kind: "select", startSec: 4.5, endSec: 4.8 },
      { kind: "aim", startSec: 4.8, endSec: 6.0 },
      { kind: "drag", startSec: 6.0, endSec: 7.0 },
      { kind: "aim", startSec: 7.0, endSec: 8.0 },
    ],
  };
  const halves = splitHalves(events.windows, 8);
  // 4 active gestures -> first 2 end at 3.5, trailing aim ends at 4.5 -> cut cleanly at 4.5!
  assert.deepEqual(halves, { tune: [0, 4.5], check: [4.5, 8], cutSec: 4.5 });

  // Fire clean selects at 1.32 and 4.82 (right inside check half, within tune's +0.8 s trace buffer!)
  const rows = [];
  let selectSeq = 0;
  for (let n = 0; n <= 400; n++) {
    const t = Number((n / 50).toFixed(3));
    if (Math.abs(t - 1.32) < 0.005 || Math.abs(t - 4.82) < 0.005) selectSeq++;
    const inPan = (t >= 2.56 && t < 3.5) || (t >= 6.06 && t < 7.0);
    rows.push({
      videoTimeSec: t,
      gesture: inPan ? "grab-pan" : "point",
      activeChannel: inPan ? "pan" : "aim",
      handsCount: 1,
      selectSeq,
      deselectSeq: 0,
      pointerNorm: { x: 0.5, y: 0.5 },
      controls: { gesture: inPan ? "grab-pan" : "point", activeChannel: inPan ? "pan" : "aim", pinchActive: inPan },
    });
  }

  const tune = scoreHalf(ge, rows, events, halves.tune);
  const check = scoreHalf(ge, rows, events, halves.check);
  assert.equal(tune.metrics.selectMisses, 0);
  assert.equal(tune.metrics.phantomSelects, 0, "select at 4.82 in second half must not leak into first half as phantom");
  assert.equal(tune.metrics.dragMisses, 0);
  assert.equal(check.metrics.selectMisses, 0);
  assert.equal(check.metrics.phantomSelects, 0);
  assert.equal(check.metrics.dragMisses, 0);
});
