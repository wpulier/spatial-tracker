import assert from "node:assert/strict";
import test from "node:test";
import { loadTapeSdk } from "./load-sdk.mjs";
import { checkParity, probeTape, replayTapeTrace } from "./tape-replay.mjs";

/** A right hand in display space (as in src/runtime/engine-tape.test.ts): pinchDist 0.02 pinches. */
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

/** Record a small session the way the live recorder does: engine tape + one trace row per update. */
async function recordSession() {
  const sdk = await loadTapeSdk();
  const { SpatialGestureEngine } = sdk;
  const engine = new SpatialGestureEngine();
  const lines = [];
  const rec = new sdk.EngineTapeRecorder(engine, (l) => lines.push(l));
  rec.start({ test: true });
  const rows = [];
  for (let n = 0; n < 240; n++) {
    const t = 1000 + n * 20;
    const pinch = n % 60 > 20 && n % 60 < 45;
    const x = 0.5 + 0.2 * Math.sin(n / 17);
    const hand = makeHand(sdk, x, 0.5, pinch ? 0.02 : 0.11);
    const controls = engine.update({ hands: n % 50 === 49 ? [] : [hand], timestampMs: t, mirrored: true, aspectRatio: 16 / 9 });
    const frame = { frameSeq: n, timestampMs: t, source: { fps: 50 }, hands: [hand], controls };
    const row = sdk.serializeFrameToTraceRow(frame, n * 20, false);
    row.engineTick = rec.lastUpdateTimestampMs === frame.timestampMs ? rec.lastUpdateIndex : null;
    rows.push(row);
    if (n === 120) engine.reset();
  }
  rec.stop();
  return { tapeText: lines.join("\n") + "\n", rows };
}

test("a tape reproduces its recorded trace byte for byte", async () => {
  const { tapeText, rows } = await recordSession();
  const p = await checkParity({ tapeText, rows });
  assert.equal(p.status, "exact", JSON.stringify(p.firstDiff));
  assert.equal(p.rowsIdentical, 240);
  assert.equal(p.events, 1);
});

test("a row that doesn't match the replay is reported with its field", async () => {
  const { tapeText, rows } = await recordSession();
  const k = rows.findIndex((r) => r.gesture !== "idle");
  rows[k] = { ...rows[k], gesture: "tampered" };
  const p = await checkParity({ tapeText, rows });
  assert.equal(p.status, "diverged");
  assert.equal(p.firstDiff.row, k);
  assert.equal(p.firstDiff.field, "gesture");
});

test("a settings change that changes nothing says so", async () => {
  const { tapeText, rows } = await recordSession();
  const same = await replayTapeTrace({ tapeText, rows, changes: [{ path: "interactionConfig.someUnusedKnob", value: 1 }] });
  assert.equal(same.changedUpdates, 0);
});

test("a settings replay refuses a recording with rows the browser engine didn't make", async () => {
  const { tapeText, rows } = await recordSession();
  rows[10] = { ...rows[10], engineTick: null };
  await assert.rejects(
    replayTapeTrace({ tapeText, rows, changes: [{ path: "calibrationOverrides.pinchThreshold", value: 0.07 }] }),
    /1 of 240 rows .* can't be exact/,
  );
  // The same-settings check still runs, and keeps that row as recorded.
  const p = await checkParity({ tapeText, rows });
  assert.equal(p.rowsWithoutEngine, 1);
});

test("a probe lists what the engine decided on each update in a stretch, with the pause before it", async () => {
  const { tapeText, rows } = await recordSession();
  const timed = rows.map((r, n) => ({ ...r, videoTimeSec: n * 0.02 }));
  const p = await probeTape({ tapeText, rows: timed, fromSec: 0.5, toSec: 1.0 });
  assert.equal(p.mismatches, 0);
  assert.equal(p.records.length, timed.filter((r) => r.engineTick != null && r.videoTimeSec >= 0.5 && r.videoTimeSec <= 1.0).length);
  assert.ok(p.records.every((x) => x.same && x.gapMs === 20 && typeof x.fsm === "string"));
  assert.ok(p.records.some((x) => typeof x.pinchRatio === "number"));
  // With a change, the same stretch replays under it (and says which outputs no longer match the recording).
  const changed = await probeTape({ tapeText, rows: timed, fromSec: 0.5, toSec: 1.0, changes: [{ path: "calibrationOverrides.pinchThreshold", value: 0.2 }] });
  assert.equal(changed.records.length, p.records.length);
});
