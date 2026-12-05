import { describe, expect, it } from "vitest";
import { DEFAULT_CALIBRATION, DEFAULT_UX_PROFILE, type SpatialHand, type SpatialLandmark, type UxProfileConfig } from "../protocol";
import { buildSpatialHandFromLandmarks, SpatialGestureEngine, type GestureEngineUpdateParams } from "../processors/gesture-engine";
import {
  applyRecipeChanges,
  controlsHash,
  decodeTapeValue,
  encodeTapeValue,
  EngineTapeRecorder,
  parseEngineTape,
  replayEngineTape,
  tapeReplayableChange,
} from "./engine-tape";

/** A hand in display space; pinchDist 0.02 pinches, 0.11 is open (same construction as gesture-engine.test.ts). */
function makeHand(cx: number, cy: number, pinchDist: number, handedness: "Left" | "Right" = "Right", id = "h1"): SpatialHand {
  const s = 0.12;
  const palmSign = handedness === "Right" ? -1 : 1;
  const pts: SpatialLandmark[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  pts[0] = { x: cx, y: cy + s, z: 0 };
  for (const f of [
    { idx: 5, xOff: palmSign * 0.32 },
    { idx: 9, xOff: palmSign * 0.08 },
    { idx: 13, xOff: -palmSign * 0.14 },
    { idx: 17, xOff: -palmSign * 0.34 },
  ]) {
    const mx = cx + f.xOff * s;
    pts[f.idx] = { x: mx, y: cy, z: 0 };
    pts[f.idx + 1] = { x: mx, y: cy - s * 0.36, z: 0 };
    pts[f.idx + 2] = { x: mx, y: cy - s * 0.65, z: 0 };
    pts[f.idx + 3] = { x: mx, y: cy - s * 0.95, z: 0 };
  }
  pts[1] = { x: cx + palmSign * s * 0.35, y: cy + s * 0.55, z: 0 };
  pts[2] = { x: cx + palmSign * s * 0.5, y: cy + s * 0.3, z: 0 };
  pts[3] = { x: cx + palmSign * s * 0.52, y: cy + s * 0.06, z: 0 };
  pts[4] = { x: pts[8].x + palmSign * pinchDist * 0.56, y: pts[8].y, z: 0 };
  return buildSpatialHandFromLandmarks({ id, handedness, score: 0.96, landmarks: pts, mirrorX: false, aspectRatio: 16 / 9, engineId: "browser:mediapipe-hands" });
}

const UX: UxProfileConfig = {
  ...DEFAULT_UX_PROFILE,
  enabledChannels: { ...DEFAULT_UX_PROFILE.enabledChannels, aim: true, select: true, pan: true, zoom: true, grabThrow: true, close: true },
  bindings: { ...DEFAULT_UX_PROFILE.bindings, aim: "index-ray", select: "pinch-release", pan: "pinch-drag", grabThrow: "pinch-grab" },
};

/**
 * A busy synthetic session, as the pipeline would call the engine: aiming, pinch-drags, a hover over a
 * grabbable, two hands zooming, a hand dropping out, a reset and a recalibration from outside update().
 */
function* session(fromMs = 0, ticks = 600): Generator<{ call: "update"; params: GestureEngineUpdateParams } | { call: "reset" | "recal" | "rct" }> {
  for (let n = 0; n < ticks; n++) {
    const t = fromMs + n * 20;
    const phase = Math.floor(n / 40) % 6;
    const x = 0.3 + 0.4 * Math.sin(n / 30);
    const y = 0.45 + 0.1 * Math.cos(n / 23);
    if (n === 250) yield { call: "reset" };
    if (n === 330) yield { call: "rct" };
    if (n === 410) yield { call: "recal" };
    let hands: SpatialHand[];
    if (phase === 0) hands = [makeHand(x, y, 0.11)];
    else if (phase === 1) hands = [makeHand(x, y, n % 40 < 25 ? 0.02 : 0.11)];
    else if (phase === 2) hands = [makeHand(x, y, 0.02), makeHand(1 - x, y, n % 40 < 10 ? 0.11 : 0.02, "Left", "h2")];
    else if (phase === 3) hands = n % 7 === 0 ? [] : [makeHand(x, y, 0.11, "Left", "h2")];
    else if (phase === 4) hands = [makeHand(x, y, n % 9 < 5 ? 0.02 : 0.11)];
    else hands = [makeHand(x, y, 0.11), makeHand(1 - x, 0.5, 0.11, "Left", "h2")];
    yield {
      call: "update",
      params: {
        hands,
        timestampMs: t,
        calibration: { ...DEFAULT_CALIBRATION, mirrorX: true },
        uxProfile: UX,
        aspectRatio: 16 / 9,
        mirrored: true,
        // A new object every frame, like the Gym scene sets it.
        hitContext: { hoveringGrabbable: phase === 4, hoveredObjectId: phase === 4 ? "circle" : null },
      },
    };
  }
}

function drive(engine: SpatialGestureEngine, steps: Iterable<ReturnType<typeof session> extends Generator<infer S> ? S : never>): string[] {
  const hashes: string[] = [];
  for (const s of steps) {
    if (s.call === "update") hashes.push(controlsHash(engine.update(s.params)));
    else if (s.call === "reset") engine.reset();
    else if (s.call === "rct") engine.resetCategoryTransients("hands");
    else engine.startNeutralCalibration(8000, 2000, 0);
  }
  return hashes;
}

function record(engine: SpatialGestureEngine, run: () => void): string {
  const lines: string[] = [];
  const rec = new EngineTapeRecorder(engine, (l) => lines.push(l));
  rec.start({ test: true });
  run();
  rec.stop();
  return lines.join("\n");
}

describe("engine tape", () => {
  it("replays a recorded session through a fresh engine with every output identical", () => {
    const live = new SpatialGestureEngine();
    let liveHashes: string[] = [];
    const tape = record(live, () => {
      liveHashes = drive(live, session());
    });
    const replayed: string[] = [];
    const res = replayEngineTape(parseEngineTape(tape), { onTick: (t) => replayed.push(controlsHash(t.controls)) });
    expect(res.updates).toBe(600);
    expect(res.events).toBe(3);
    expect(res.mismatches).toBe(0);
    expect(replayed).toEqual(liveHashes);
    // The session isn't trivially idle: several distinct outputs.
    expect(new Set(liveHashes).size).toBeGreaterThan(50);
  });

  it("starts exactly from an engine that has been running for a while (state snapshot)", () => {
    const live = new SpatialGestureEngine();
    drive(live, session(0, 333)); // mid-gesture when recording starts
    let liveHashes: string[] = [];
    const tape = record(live, () => {
      liveHashes = drive(live, session(333 * 20, 500));
    });
    const res = replayEngineTape(parseEngineTape(tape));
    expect(res.mismatches).toBe(0);
    expect(res.updates).toBe(liveHashes.length);
    // A fresh engine without the snapshot would not match: the snapshot is doing the work.
    const cold = new SpatialGestureEngine();
    expect(drive(cold, session(333 * 20, 500))).not.toEqual(liveHashes);
  });

  it("restores state recorded by a build that minified the class names", () => {
    const live = new SpatialGestureEngine();
    drive(live, session(0, 200));
    let liveHashes: string[] = [];
    const tape = record(live, () => {
      liveHashes = drive(live, session(200 * 20, 300));
    });
    const lines = parseEngineTape(tape);
    const header = JSON.parse(JSON.stringify(lines[0]).replace(/"c":"[A-Za-z0-9_$]+"/g, '"c":"zz"'));
    expect(JSON.stringify(header)).not.toContain("OneEuroFilter");
    const res = replayEngineTape([header, ...lines.slice(1)]);
    expect(res.mismatches).toBe(0);
    expect(res.updates).toBe(liveHashes.length);
  });

  it("records arguments before the engine writes into the hands it's given", () => {
    const live = new SpatialGestureEngine();
    const hand = makeHand(0.5, 0.5, 0.11);
    delete (hand as Partial<SpatialHand>).pinchDistances;
    const tape = record(live, () => {
      live.update({ hands: [hand], timestampMs: 100, uxProfile: UX });
    });
    expect(hand.pinchDistances).toBeTruthy(); // the engine filled it in live
    const update = parseEngineTape(tape)[1] as { a: { hands: Record<string, unknown>[] } };
    expect("pinchDistances" in update.a.hands[0]).toBe(false); // the tape kept what was passed in
  });

  it("only stores arguments that changed since the previous update", () => {
    const live = new SpatialGestureEngine();
    const tape = record(live, () => drive(live, session(0, 50)));
    const updates = parseEngineTape(tape).filter((l) => l.k === "u") as { a: Record<string, unknown> }[];
    expect(Object.keys(updates[0].a).sort()).toEqual(["aspectRatio", "calibration", "hands", "hitContext", "mirrored", "timestampMs", "uxProfile"]);
    expect(Object.keys(updates[1].a)).not.toContain("calibration");
  });

  it("keeps values JSON can't: NaN, ±Infinity, -0, undefined keys, typed arrays, Map, Set", () => {
    const v = { a: NaN, b: Infinity, c: -Infinity, d: -0, e: undefined, f: new Float32Array([0.1, -2.5]), g: new Map([["k", 1]]), h: new Set([1, 2]), i: [undefined, 1] };
    const back = decodeTapeValue(encodeTapeValue(v)) as typeof v;
    expect(Number.isNaN(back.a)).toBe(true);
    expect(back.b).toBe(Infinity);
    expect(back.c).toBe(-Infinity);
    expect(Object.is(back.d, -0)).toBe(true);
    expect("e" in back && back.e === undefined).toBe(true);
    expect(back.f).toBeInstanceOf(Float32Array);
    expect(Array.from(back.f)).toEqual(Array.from(v.f));
    expect(back.g.get("k")).toBe(1);
    expect([...back.h]).toEqual([1, 2]);
    expect(back.i).toEqual([undefined, 1]);
  });

  it("replays a settings change the way the live app applies it", () => {
    const live = new SpatialGestureEngine();
    const tape = parseEngineTape(record(live, () => drive(live, session())));
    const changes = [
      { path: "calibrationOverrides.pinchThreshold", value: 0.03 },
      { path: "actionBindings.grabThrow.enabled", value: false },
      { path: "interactionConfig.bimanualGraceMs", value: 40 },
    ];
    const p = applyRecipeChanges({ hands: [], timestampMs: 0, calibration: DEFAULT_CALIBRATION, uxProfile: UX }, changes);
    expect(p.calibration?.pinchThreshold).toBe(0.03);
    expect(p.uxProfile?.enabledChannels.grabThrow).toBe(false);
    expect(p.uxProfile?.bimanualGraceMs).toBe(40);
    expect(DEFAULT_CALIBRATION.pinchThreshold).not.toBe(0.03); // inputs untouched
    expect(UX.enabledChannels.grabThrow).toBe(true);

    const base: string[] = [];
    replayEngineTape(tape, { onTick: (t) => base.push(controlsHash(t.controls)) });
    const changed: string[] = [];
    replayEngineTape(tape, { patch: (q) => applyRecipeChanges(q, changes.slice(0, 1)), onTick: (t) => changed.push(controlsHash(t.controls)) });
    expect(changed).not.toEqual(base);
    const noop: string[] = [];
    replayEngineTape(tape, {
      patch: (q) => applyRecipeChanges(q, [{ path: "calibrationOverrides.pinchThreshold", value: q.calibration?.pinchThreshold }]),
      onTick: (t) => noop.push(controlsHash(t.controls)),
    });
    expect(noop).toEqual(base);
  });

  it("refuses changes upstream of the engine (models, model params, mirror)", () => {
    expect(tapeReplayableChange("modelOverrides.hands")).toBe(false);
    expect(tapeReplayableChange("modelParamOverrides.browser:mediapipe-hands.minConfidence")).toBe(false);
    expect(tapeReplayableChange("calibrationOverrides.mirrorX")).toBe(false);
    expect(tapeReplayableChange("calibrationOverrides.modelParams.x")).toBe(false);
    expect(tapeReplayableChange("calibrationOverrides.minCutoffHz")).toBe(true);
    expect(() => applyRecipeChanges({ hands: [], timestampMs: 0 }, [{ path: "modelOverrides.hands", value: "x" }])).toThrow(/sim-live/);
  });

  it("refuses calibration the app reads before the engine (preprocessing, which subject's hands reach it)", () => {
    for (const key of ["darkRoomBoost", "operatorLockMode", "maxSubjects", "pinnedSubjectId", "openVocabPrompts", "edgeThreshold"]) {
      expect(tapeReplayableChange(`calibrationOverrides.${key}`)).toBe(false);
    }
    expect(tapeReplayableChange("calibrationOverrides.pinchThreshold")).toBe(true);
    expect(tapeReplayableChange("calibrationOverrides.deadzone")).toBe(true);
    // Read only inside engine.update() (the hand builder upstream ignores it), so a tape replays it.
    expect(tapeReplayableChange("calibrationOverrides.ignoreAllZeroVisibility")).toBe(true);
    expect(tapeReplayableChange("calibrationOverrides.pointingNeedsStraightFinger")).toBe(true);
    expect(tapeReplayableChange("calibrationOverrides.palmAnchoredDragClutch")).toBe(true);
    expect(tapeReplayableChange("calibrationOverrides.immediateAimAfterRelease")).toBe(true);
    expect(tapeReplayableChange("calibrationOverrides.ignoreUnboundFistHandSwitch")).toBe(true);
    expect(tapeReplayableChange("calibrationOverrides.allowMovingPinchEntry")).toBe(true);
  });

  it("replays pose-smoothing settings only on updates without a body pose", () => {
    const change = [{ path: "calibrationOverrides.minCutoffHz", value: 0.8 }];
    expect(applyRecipeChanges({ hands: [], pose: null, timestampMs: 0 }, change).calibration?.minCutoffHz).toBe(0.8);
    const withPose = { hands: [], pose: { landmarks: [] } as never, timestampMs: 0 };
    expect(() => applyRecipeChanges(withPose, change)).toThrow(/smooths body pose.*sim-live/);
    expect(() => applyRecipeChanges(withPose, [{ path: "calibrationOverrides.kinematicFilter", value: "raw" }])).toThrow(/sim-live/);
    expect(applyRecipeChanges(withPose, [{ path: "calibrationOverrides.pinchThreshold", value: 0.06 }]).calibration?.pinchThreshold).toBe(0.06);
  });

  it("stops recording cleanly and leaves the engine untapped", () => {
    const live = new SpatialGestureEngine();
    const lines: string[] = [];
    const rec = new EngineTapeRecorder(live, (l) => lines.push(l));
    rec.start();
    live.update({ hands: [], timestampMs: 1 });
    rec.stop();
    live.update({ hands: [], timestampMs: 2 });
    live.reset();
    expect(lines).toHaveLength(2);
    expect(rec.updateCount).toBe(1);
  });
});
