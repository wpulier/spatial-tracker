import { describe, expect, it } from "vitest";
import { type SpatialFace, type SpatialPose } from "../protocol";
import { FaceBodyGestureEvaluator } from "./face-body-gestures";

function makeFace(opts: {
  yawDeg?: number;
  pitchDeg?: number;
  scaleNorm?: number;
  blendshapes?: Record<string, number>;
  engineId?: string;
} = {}): SpatialFace {
  return {
    center: { x: 0.5, y: 0.45 },
    scaleNorm: opts.scaleNorm ?? 0.24,
    yawDeg: opts.yawDeg ?? 0,
    pitchDeg: opts.pitchDeg ?? 0,
    rollDeg: 0,
    blendshapes: opts.blendshapes,
    engineId: opts.engineId ?? "browser:mediapipe-face",
  };
}

function makePose(shoulderSpan: number): SpatialPose {
  const lms = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  lms[11] = { x: 0.5 - shoulderSpan * 0.5, y: 0.5, z: 0 };
  lms[12] = { x: 0.5 + shoulderSpan * 0.5, y: 0.5, z: 0 };
  lms[15] = { x: 0.4, y: 0.8, z: 0 };
  lms[16] = { x: 0.6, y: 0.8, z: 0 };
  return {
    rigFormat: "mediapipe-33",
    landmarks: lms,
    score: 0.95,
    engineId: "browser:mediapipe-holistic",
  };
}

describe("FaceBodyGestureEvaluator neutral calibration & false-positive guards", () => {
  it("rejects bilateral blinking while cleanly detecting a deliberate asymmetric wink", () => {
    const evalr = new FaceBodyGestureEvaluator();

    // Bilateral natural blink (both eyes close together -> MUST stay neutral!)
    for (let t = 0; t <= 400; t += 40) {
      const r = evalr.update({
        face: makeFace({ blendshapes: { eyeBlinkLeft: 0.82, eyeBlinkRight: 0.84, jawOpen: 0.02 } }),
        timestampMs: t,
        isSystemIdle: true,
        adaptiveIdleNeutral: false,
        wantsFaceBlendshapes: true,
        wantsEyeGaze: false,
        walkDepthBinding: "proxemic-scale",
      });
      expect(r.faceGesture).toBe("neutral");
      expect(r.faceSelectTrigger).toBe(false);
    }

    // Deliberate left wink held >= 180ms (left closed, right open) -> fires once!
    let fired = 0;
    for (let t = 500; t <= 820; t += 40) {
      const r = evalr.update({
        face: makeFace({ blendshapes: { eyeBlinkLeft: 0.86, eyeBlinkRight: 0.05, jawOpen: 0.02 } }),
        timestampMs: t,
        isSystemIdle: true,
        adaptiveIdleNeutral: false,
        wantsFaceBlendshapes: true,
        wantsEyeGaze: false,
        walkDepthBinding: "proxemic-scale",
      });
      if (r.faceSelectTrigger) fired++;
    }
    expect(fired).toBe(1);
  });

  it("activates speech-variance lock while talking so jaw oscillations never trigger mouth-open", () => {
    const evalr = new FaceBodyGestureEvaluator();
    let sawSpeechLock = false;
    let sawMouthOpen = false;
    const jawPattern = [0.05, 0.34, 0.12, 0.48, 0.08, 0.56, 0.14, 0.62, 0.1, 0.58, 0.12, 0.6];
    jawPattern.forEach((jaw, idx) => {
      const r = evalr.update({
        face: makeFace({ blendshapes: { jawOpen: jaw, browInnerUp: 0.1 } }),
        timestampMs: 100 + idx * 55,
        isSystemIdle: true,
        adaptiveIdleNeutral: false,
        wantsFaceBlendshapes: false,
        wantsEyeGaze: false,
        walkDepthBinding: "proxemic-scale",
      });
      if (r.faceSpeechLocked) sawSpeechLock = true;
      if (r.faceGesture === "mouth-open") sawMouthOpen = true;
    });
    expect(sawSpeechLock).toBe(true);
    expect(sawMouthOpen).toBe(false);
  });

  it("emits a capability warning when Apple Vision Face (no blendshapes) is used with Wink/Brow Select", () => {
    const evalr = new FaceBodyGestureEvaluator();
    const r = evalr.update({
      face: makeFace({ engineId: "backend:apple-vision-face", blendshapes: undefined }),
      timestampMs: 100,
      isSystemIdle: true,
      adaptiveIdleNeutral: false,
      wantsFaceBlendshapes: true,
      wantsEyeGaze: false,
      walkDepthBinding: "proxemic-scale",
    });
    expect(r.requiredCapabilityWarning).toContain("52 ARKit blendshapes");
  });

  it("enforces ±12% proxemic walk-forward/step-back deadzone with hysteresis after 2s neutral lock", () => {
    const evalr = new FaceBodyGestureEvaluator();
    evalr.startNeutralCalibration(0, 600);
    for (let t = 0; t <= 650; t += 50) {
      evalr.update({
        face: makeFace({ scaleNorm: 0.24 }),
        pose: makePose(0.3),
        timestampMs: t,
        isSystemIdle: true,
        adaptiveIdleNeutral: false,
        wantsFaceBlendshapes: false,
        wantsEyeGaze: false,
        walkDepthBinding: "proxemic-scale",
      });
    }
    expect(evalr.getBaseline().calibrated).toBe(true);

    // Minor breathing/sway (+6%) stays strictly neutral
    const sway = evalr.update({
      face: makeFace({ scaleNorm: 0.252 }),
      pose: makePose(0.318),
      timestampMs: 800,
      isSystemIdle: true,
      adaptiveIdleNeutral: false,
      wantsFaceBlendshapes: false,
      wantsEyeGaze: false,
      walkDepthBinding: "proxemic-scale",
    });
    expect(sway.walkDepthNorm).toBe(0);

    // Deliberate step forward (+28%) activates lean-in cleanly
    let last = sway;
    for (let t = 850; t <= 1250; t += 40) {
      last = evalr.update({
        face: makeFace({ scaleNorm: 0.31 }),
        pose: makePose(0.39),
        timestampMs: t,
        isSystemIdle: true,
        adaptiveIdleNeutral: false,
        wantsFaceBlendshapes: false,
        wantsEyeGaze: false,
        walkDepthBinding: "proxemic-scale",
      });
    }
    expect(last.bodyGesture).toBe("lean-in");
    expect(last.walkDepthNorm).toBeGreaterThan(0.3);
  });

  it("extracts COCO-WholeBody shoulders (5, 6) and wrists (9, 10) accurately for RTMW3D 133-pt rigs", () => {
    const evalr = new FaceBodyGestureEvaluator();
    const lms = Array.from({ length: 23 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
    lms[5] = { x: 0.36, y: 0.4, z: 0 }; // left shoulder
    lms[6] = { x: 0.64, y: 0.4, z: 0 }; // right shoulder (span = 0.28)
    lms[9] = { x: 0.34, y: 0.35, z: 0 }; // left wrist raised above chest
    lms[10] = { x: 0.66, y: 0.35, z: 0 };
    lms[11] = { x: 0.44, y: 0.72, z: 0 }; // hips (narrower: 0.12)
    lms[12] = { x: 0.56, y: 0.72, z: 0 };

    const res = evalr.update({
      pose: { rigFormat: "rtmw-133", landmarks: lms, score: 0.94, engineId: "backend:rtmw3d" },
      timestampMs: 100,
      isSystemIdle: true,
      adaptiveIdleNeutral: false,
      wantsFaceBlendshapes: false,
      wantsEyeGaze: false,
      walkDepthBinding: "proxemic-scale",
    });
    expect(evalr.getBaseline().shoulderSpanNorm).toBeCloseTo(0.28, 2);
    expect(res.bodyGesture).toBe("hands-engaged");
  });
});
