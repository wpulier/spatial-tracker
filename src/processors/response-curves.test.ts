import { describe, expect, it } from "vitest";
import {
  buildServingPresetPatch,
  DEFAULT_ACTION_SHAPERS,
  getServingControlsForModel,
  PAN_CURVE_PRESETS,
  resolveEffectiveModelParams,
  ZOOM_CURVE_PRESETS,
} from "../core/serving-controls";
import type { SpatialFace, SpatialHand, SpatialPose } from "../protocol";
import {
  evaluateNonLinearAxis,
  evaluatePanAcceleration,
  evaluateZoomCurveLog,
  FixationSaccadeFilter2D,
  resolveBodyScaleReference,
  sampleZoomCurvePoints,
  ZOOM_LANDMARKS_HEAD_UNITS,
} from "./response-curves";

function makeMinimalHand(scaleNorm: number): SpatialHand {
  return {
    id: "h1",
    handedness: "Right",
    score: 0.95,
    landmarks: Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 })),
    pinchDistance: 0.02,
    openness: 0.6,
    palmCenter: { x: 0.5, y: 0.5 },
    indexTip: { x: 0.5, y: 0.4 },
    scaleNorm,
  };
}

describe("Response Curves & Anthropometric Body-Scale Resolver", () => {
  it("hits exact Small (10x), Head (30x), Shoulders (100x), and Wide (300x) zoom landmarks with strict monotonicity and odd reverse symmetry", () => {
    const cfg = ZOOM_CURVE_PRESETS["sky-telescope"];

    // Deadzone returns neutral 1x
    const dz = evaluateZoomCurveLog(0.03, cfg, 1.0);
    expect(dz.multiplier).toBe(1);
    expect(dz.logMultiplier).toBe(0);
    expect(dz.activeBand).toBe("deadzone");

    // Exact anthropometric landmark targets
    const small = evaluateZoomCurveLog(ZOOM_LANDMARKS_HEAD_UNITS.smallPull, cfg, 1.0);
    const head = evaluateZoomCurveLog(ZOOM_LANDMARKS_HEAD_UNITS.headWidth, cfg, 1.0);
    const shoulders = evaluateZoomCurveLog(ZOOM_LANDMARKS_HEAD_UNITS.shoulderWidth, cfg, 1.0);
    const wide = evaluateZoomCurveLog(ZOOM_LANDMARKS_HEAD_UNITS.wideArms, cfg, 1.0);

    expect(small.multiplier).toBeCloseTo(10, 2);
    expect(head.multiplier).toBeCloseTo(30, 2);
    expect(shoulders.multiplier).toBeCloseTo(100, 2);
    expect(wide.multiplier).toBeCloseTo(300, 1);

    // Odd symmetry: squeezing inward by the same head-width gives exact reciprocal (1/10x, 1/30x, 1/100x)
    const revHead = evaluateZoomCurveLog(-ZOOM_LANDMARKS_HEAD_UNITS.headWidth, cfg, 1.0);
    const revShoulders = evaluateZoomCurveLog(-ZOOM_LANDMARKS_HEAD_UNITS.shoulderWidth, cfg, 1.0);
    expect(revHead.multiplier).toBeCloseTo(1 / 30, 4);
    expect(revShoulders.multiplier).toBeCloseTo(1 / 100, 4);
    expect(revHead.logMultiplier).toBeCloseTo(-head.logMultiplier, 5);

    // Strictly monotone with zero PCHIP overshoot across 100 dense samples
    const pts = sampleZoomCurvePoints(cfg, 100, 3.2);
    for (let i = 1; i < pts.length; i++) {
      expect(pts[i].multiplier).toBeGreaterThanOrEqual(pts[i - 1].multiplier);
      expect(pts[i].logMultiplier).toBeGreaterThanOrEqual(pts[i - 1].logMultiplier);
    }
  });

  it("keeps zoom magnification distance-invariant across near (60cm) vs far (2m) camera distances via body-scale reference", () => {
    const cfg = ZOOM_CURVE_PRESETS["sky-telescope"];

    // Sitting near camera: head is 0.28 of viewport width; pulling hands 1 shoulder-width (2.2 * 0.28 = 0.616)
    const nearFace: SpatialFace = {
      center: { x: 0.5, y: 0.45 },
      scaleNorm: 0.28,
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
    };
    const nearRef = resolveBodyScaleReference({ face: nearFace });
    expect(nearRef.source).toBe("face");
    const nearPullUnits = (0.28 * ZOOM_LANDMARKS_HEAD_UNITS.shoulderWidth) / nearRef.headWidthNorm;
    const nearZoom = evaluateZoomCurveLog(nearPullUnits, cfg, 1.0);

    // Standing far from camera: head is 0.11 of viewport width; pulling hands 1 shoulder-width (2.2 * 0.11 = 0.242)
    const farFace: SpatialFace = {
      center: { x: 0.5, y: 0.45 },
      scaleNorm: 0.11,
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
    };
    const farRef = resolveBodyScaleReference({ face: farFace });
    const farPullUnits = (0.11 * ZOOM_LANDMARKS_HEAD_UNITS.shoulderWidth) / farRef.headWidthNorm;
    const farZoom = evaluateZoomCurveLog(farPullUnits, cfg, 1.0);

    expect(nearZoom.multiplier).toBeCloseTo(100, 1);
    expect(farZoom.multiplier).toBeCloseTo(100, 1);

    // Hands-only solo fallback estimates head ≈ 1.9 * palmScaleNorm cleanly
    const handsRef = resolveBodyScaleReference({ hands: [makeMinimalHand(0.10)] });
    expect(handsRef.source).toBe("hand-estimate");
    expect(handsRef.headWidthNorm).toBeCloseTo(0.19, 2);

    // Face + Pose fuses both directly
    const pose: SpatialPose = {
      rigFormat: "mediapipe-33",
      landmarks: Array.from({ length: 15 }, (_, idx) => {
        if (idx === 11) return { x: 0.3, y: 0.5, z: 0, visibility: 0.95 };
        if (idx === 12) return { x: 0.72, y: 0.5, z: 0, visibility: 0.95 };
        return { x: 0.5, y: 0.5, z: 0, visibility: 0.95 };
      }),
      score: 0.95,
    };
    const fusedRef = resolveBodyScaleReference({ face: nearFace, pose });
    expect(fusedRef.source).toBe("face+pose");
    expect(fusedRef.shoulderWidthNorm).toBeCloseTo(0.42, 2);
  });

  it("scales slow pan drags with surgical precision while accelerating brisk sweeps smoothly", () => {
    const cfg = PAN_CURVE_PRESETS["precision-accel"];
    const dt = 1 / 60;

    // Below deadzone -> exact zero
    expect(evaluatePanAcceleration({ x: 0.0005, y: 0 }, dt, cfg)).toEqual({ x: 0, y: 0 });

    // Slow drag: stays near baseGain (~0.92x)
    const slow = evaluatePanAcceleration({ x: 0.004, y: 0 }, dt, cfg);
    // Brisk sweep (8x faster raw delta): gets clear velocity boost (> 1.4x slow ratio)
    const fast = evaluatePanAcceleration({ x: 0.032, y: 0 }, dt, cfg);
    expect(slow.x).toBeGreaterThan(0);
    expect(fast.x / slow.x).toBeGreaterThan(10);

    // Linear preset stays strictly proportional (zero velocity boost — exact (0.04-dz)/(0.01-dz) = 4.75)
    const lin = PAN_CURVE_PRESETS.linear;
    const lSlow = evaluatePanAcceleration({ x: 0.01, y: 0 }, dt, lin);
    const lFast = evaluatePanAcceleration({ x: 0.04, y: 0 }, dt, lin);
    expect(lFast.x / lSlow.x).toBeCloseTo(4.75, 2);
  });

  it("rejects 1-frame iris noise spikes while smoothly locking onto sustained real saccades", () => {
    const filter = new FixationSaccadeFilter2D();
    const p0 = filter.filter(0.5, 0.5, 0, { enabled: true, saccadeJumpThreshold: 0.09 });
    expect(p0.x).toBeCloseTo(0.5, 4);

    // Micro-jitter of 0.015 around (0.5, 0.5) stays tightly locked (fixating)
    const p1 = filter.filter(0.515, 0.492, 16, { enabled: true, saccadeJumpThreshold: 0.09 });
    expect(filter.fixating).toBe(true);
    expect(Math.abs(p1.x - 0.5)).toBeLessThan(0.008);

    // Single-frame landmark glitch spike to (0.78, 0.25) MUST NOT teleport cursor!
    const pSpike = filter.filter(0.78, 0.25, 32, { enabled: true, saccadeJumpThreshold: 0.09 });
    expect(filter.fixating).toBe(true);
    expect(Math.abs(pSpike.x - 0.5)).toBeLessThan(0.01);
    const pRecover = filter.filter(0.504, 0.498, 48, { enabled: true, saccadeJumpThreshold: 0.09 });
    expect(Math.abs(pRecover.x - 0.5)).toBeLessThan(0.01);

    // Real sustained saccade (2+ consecutive frames at 0.82, 0.28) breaks fixation cleanly!
    filter.filter(0.82, 0.28, 64, { enabled: true, saccadeJumpThreshold: 0.09 });
    const pSaccade = filter.filter(0.82, 0.28, 80, { enabled: true, saccadeJumpThreshold: 0.09 });
    expect(filter.fixating).toBe(false);
    expect(pSaccade.x).toBeCloseTo(0.82, 1);
    expect(pSaccade.y).toBeCloseTo(0.28, 1);
  });

  it("shapes non-linear head-steer / walk axes and resolves declarative serving presets per model", () => {
    expect(evaluateNonLinearAxis(0.05, 0.1, 1.4)).toBe(0);
    expect(evaluateNonLinearAxis(-1, 0.1, 1.4)).toBeCloseTo(-1, 4);
    expect(Math.abs(evaluateNonLinearAxis(0.5, 0.1, 1.8))).toBeLessThan(0.5);

    const yoloSpecs = getServingControlsForModel("objects", "backend:yolo26");
    expect(yoloSpecs.map((s) => s.key)).toContain("device");
    expect(yoloSpecs.map((s) => s.key)).toContain("conf");
    expect(yoloSpecs.map((s) => s.key)).toContain("imgsz");

    const speedPatch = buildServingPresetPatch("objects", "backend:yolo26", "speed");
    const precisionPatch = buildServingPresetPatch("objects", "backend:yolo26", "precision");
    expect(Number(speedPatch.imgsz)).toBeLessThan(Number(precisionPatch.imgsz));

    const effective = resolveEffectiveModelParams(
      "hands",
      "backend:apple-vision-hands",
      { "backend:apple-vision-hands": { maxHands: 4 } },
      { "backend:apple-vision-hands": { inputWidth: 640 } },
    );
    expect(effective.maxHands).toBe(4);
    expect(effective.inputWidth).toBe(640);
    expect(DEFAULT_ACTION_SHAPERS.zoom.shoulderWidthMult).toBe(100);
  });
});
