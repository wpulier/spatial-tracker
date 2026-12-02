import { describe, expect, it } from "vitest";
import {
  computeMediaPipeEyeGaze,
  createMediaPipeEyeGazeState,
} from "./mediapipe-face.plugin";

/**
 * Builds a minimal 478-landmark synthetic face array with orbital corners & iris positions:
 * - Image-left eye (anatomical right eye): outer=33 (x=0.38), inner=133 (x=0.46), top=159, bot=145, iris=468
 * - Image-right eye (anatomical left eye): inner=362 (x=0.54), outer=263 (x=0.62), top=386, bot=374, iris=473
 * Note: irisDx > 0 moves iris toward image-right (user's physical LEFT);
 *       irisDy > 0 moves iris toward image-down (user looking DOWN).
 */
function makeEyeLandmarks(opts: {
  irisDx?: number;
  irisDy?: number;
  rightEyeDx?: number;
  leftEyeAperture?: number;
  rightEyeAperture?: number;
} = {}): Array<{ x: number; y: number; z: number }> {
  const lms = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  const dx = opts.irisDx ?? 0;
  const dy = opts.irisDy ?? 0;
  const rDx = opts.rightEyeDx ?? dx;
  const lAp = opts.leftEyeAperture ?? 0.024;
  const rAp = opts.rightEyeAperture ?? 0.024;

  // Image-left eye (user's anatomical RIGHT eye)
  lms[33] = { x: 0.38, y: 0.42, z: 0 };
  lms[133] = { x: 0.46, y: 0.42, z: 0 };
  lms[159] = { x: 0.42, y: 0.42 - lAp * 0.5, z: 0 };
  lms[145] = { x: 0.42, y: 0.42 + lAp * 0.5, z: 0 };
  lms[468] = { x: 0.42 + dx, y: 0.42 + dy, z: 0 };

  // Image-right eye (user's anatomical LEFT eye)
  lms[362] = { x: 0.54, y: 0.42, z: 0 };
  lms[263] = { x: 0.62, y: 0.42, z: 0 };
  lms[386] = { x: 0.58, y: 0.42 - rAp * 0.5, z: 0 };
  lms[374] = { x: 0.58, y: 0.42 + rAp * 0.5, z: 0 };
  lms[473] = { x: 0.58 + rDx, y: 0.42 + dy, z: 0 };

  return lms;
}

describe("MediaPipe Eye Gaze direction polarity, orbital normalization & blink guard", () => {
  it("maps all 4 gaze directions accurately under mirrorX=true AND reinforces with ARKit blendshapes", () => {
    // 1. User looks to their RIGHT -> iris shifts image-LEFT (dx < 0) + eyeLookOutRight/eyeLookInLeft high -> screenX > 0.5
    const lookRight = computeMediaPipeEyeGaze({
      landmarks: makeEyeLandmarks({ irisDx: -0.018 }),
      blendshapes: { eyeLookOutRight: 0.65, eyeLookInLeft: 0.62 },
      hasBlendshapes: true,
      headYawDeg: 0,
      headPitchDeg: 0,
      mirrorX: true,
      timestampMs: 100,
      state: createMediaPipeEyeGazeState(),
    });
    expect(lookRight.gazeYawDeg).toBeGreaterThan(10);
    expect(lookRight.screenNorm.x).toBeGreaterThan(0.75);

    // Iris-only and blendshape-only must agree in sign (never fight each other!)
    const lookRightBsOnly = computeMediaPipeEyeGaze({
      landmarks: [],
      blendshapes: { eyeLookOutRight: 0.65, eyeLookInLeft: 0.62 },
      hasBlendshapes: true,
      headYawDeg: 0,
      headPitchDeg: 0,
      mirrorX: true,
      timestampMs: 100,
      state: createMediaPipeEyeGazeState(),
    });
    expect(lookRightBsOnly.gazeYawDeg).toBeGreaterThan(10);
    expect(lookRightBsOnly.screenNorm.x).toBeGreaterThan(0.75);

    // 2. User looks to their LEFT -> iris shifts image-RIGHT (dx > 0) + eyeLookOutLeft/eyeLookInRight high -> screenX < 0.5
    const lookLeft = computeMediaPipeEyeGaze({
      landmarks: makeEyeLandmarks({ irisDx: 0.018 }),
      blendshapes: { eyeLookOutLeft: 0.65, eyeLookInRight: 0.62 },
      hasBlendshapes: true,
      headYawDeg: 0,
      headPitchDeg: 0,
      mirrorX: true,
      timestampMs: 100,
      state: createMediaPipeEyeGazeState(),
    });
    expect(lookLeft.gazeYawDeg).toBeLessThan(-10);
    expect(lookLeft.screenNorm.x).toBeLessThan(0.25);

    // 3. User looks UP -> iris shifts image-UP (dy < 0) + eyeLookUp high -> gazePitch > 0, screenY < 0.5
    const lookUp = computeMediaPipeEyeGaze({
      landmarks: makeEyeLandmarks({ irisDy: -0.014 }),
      blendshapes: { eyeLookUpLeft: 0.6, eyeLookUpRight: 0.6 },
      hasBlendshapes: true,
      headYawDeg: 0,
      headPitchDeg: 0,
      mirrorX: true,
      timestampMs: 100,
      state: createMediaPipeEyeGazeState(),
    });
    expect(lookUp.gazePitchDeg).toBeGreaterThan(8);
    expect(lookUp.screenNorm.y).toBeLessThan(0.25);

    // 4. User looks DOWN -> iris shifts image-DOWN (dy > 0) + eyeLookDown high -> gazePitch < 0, screenY > 0.5
    const lookDown = computeMediaPipeEyeGaze({
      landmarks: makeEyeLandmarks({ irisDy: 0.014 }),
      blendshapes: { eyeLookDownLeft: 0.6, eyeLookDownRight: 0.6 },
      hasBlendshapes: true,
      headYawDeg: 0,
      headPitchDeg: 0,
      mirrorX: true,
      timestampMs: 100,
      state: createMediaPipeEyeGazeState(),
    });
    expect(lookDown.gazePitchDeg).toBeLessThan(-8);
    expect(lookDown.screenNorm.y).toBeGreaterThan(0.75);
  });

  it("flips horizontal polarity cleanly when mirrorX=false (observer camera view)", () => {
    // Subject looks to their physical RIGHT -> toward image-LEFT -> non-mirrored screenX < 0.5
    const nonMirrored = computeMediaPipeEyeGaze({
      landmarks: makeEyeLandmarks({ irisDx: -0.018 }),
      blendshapes: { eyeLookOutRight: 0.65, eyeLookInLeft: 0.62 },
      hasBlendshapes: true,
      headYawDeg: 0,
      headPitchDeg: 0,
      mirrorX: false,
      timestampMs: 100,
      state: createMediaPipeEyeGazeState(),
    });
    expect(nonMirrored.gazeYawDeg).toBeLessThan(-10);
    expect(nonMirrored.screenNorm.x).toBeLessThan(0.25);
  });

  it("freezes gaze during bilateral blinking instead of spiking vertically when eyelids collapse", () => {
    const state = createMediaPipeEyeGazeState();
    // Steady frame looking slightly right & centered vertically
    const steady = computeMediaPipeEyeGaze({
      landmarks: makeEyeLandmarks({ irisDx: -0.01, irisDy: 0 }),
      blendshapes: { eyeBlinkLeft: 0.04, eyeBlinkRight: 0.04, eyeLookOutRight: 0.35, eyeLookInLeft: 0.35 },
      hasBlendshapes: true,
      headYawDeg: 0,
      headPitchDeg: 0,
      mirrorX: true,
      timestampMs: 100,
      state,
    });
    expect(steady.blinkFrozen).toBe(false);

    // Sudden blink with collapsed eyelid aperture + displaced noisy iris landmark
    const duringBlink = computeMediaPipeEyeGaze({
      landmarks: makeEyeLandmarks({
        irisDx: 0.025,
        irisDy: 0.03,
        leftEyeAperture: 0.002,
        rightEyeAperture: 0.002,
      }),
      blendshapes: { eyeBlinkLeft: 0.88, eyeBlinkRight: 0.86, eyeLookDownLeft: 0.7, eyeLookDownRight: 0.7 },
      hasBlendshapes: true,
      headYawDeg: 0,
      headPitchDeg: 0,
      mirrorX: true,
      timestampMs: 140,
      state,
    });
    expect(duringBlink.blinkFrozen).toBe(true);
    expect(duringBlink.screenNorm.x).toBeCloseTo(steady.screenNorm.x, 3);
    expect(duringBlink.screenNorm.y).toBeCloseTo(steady.screenNorm.y, 3);
  });

  it("falls back to the open eye during a single-eye wink without cursor jump", () => {
    const state = createMediaPipeEyeGazeState();
    // Left eye (image-right) winks shut with noisy iris; right eye (image-left) stays open looking right
    const winkFrame = computeMediaPipeEyeGaze({
      landmarks: makeEyeLandmarks({
        irisDx: -0.016,
        rightEyeDx: 0.03, // corrupted winking eye should be ignored!
        rightEyeAperture: 0.003,
      }),
      blendshapes: { eyeBlinkLeft: 0.85, eyeBlinkRight: 0.05 },
      hasBlendshapes: true,
      headYawDeg: 0,
      headPitchDeg: 0,
      mirrorX: true,
      timestampMs: 100,
      state,
    });
    expect(winkFrame.blinkFrozen).toBe(false);
    expect(winkFrame.gazeYawDeg).toBeGreaterThan(8);
    expect(winkFrame.screenNorm.x).toBeGreaterThan(0.7);
  });
});
