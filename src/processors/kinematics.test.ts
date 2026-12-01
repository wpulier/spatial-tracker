import { describe, expect, it } from "vitest";
import {
  KalmanFilter2D,
  KinematicPoseSmoother,
  PredictiveKalman2D,
  extractFootPoints,
  extractPoseBoneLengths,
} from "./kinematics";
import type { SpatialPose } from "../protocol";

describe("Kinematic Filters & Bone-Length IK Smoother", () => {
  it("smooths stationary noise in KalmanFilter2D and leads motion in PredictiveKalman2D", () => {
    const kf = new KalmanFilter2D();
    let out = { x: 0, y: 0 };
    for (let i = 0; i < 20; i++) {
      const jitter = (i % 2 === 0 ? 1 : -1) * 0.01;
      out = kf.filter(0.5 + jitter, 0.5 - jitter, 100 + i * 16.67);
    }
    expect(Math.abs(out.x - 0.5)).toBeLessThan(0.008);

    const pred = new PredictiveKalman2D(25);
    let pOut = { x: 0, y: 0 };
    for (let i = 0; i < 20; i++) {
      const x = 0.2 + i * 0.025;
      pOut = pred.filter(x, 0.5, 100 + i * 16.67);
    }
    // Predictive filter leads or stays right on rapid linear sweep
    expect(pOut.x).toBeGreaterThan(0.64);
  });

  it("clamps sudden 1-frame limb stretching spikes with ik-bone-constrained pose smoothing", () => {
    const smoother = new KinematicPoseSmoother();
    const makePose = (wristY: number): SpatialPose => ({
      rigFormat: "rtmw-133",
      score: 0.96,
      landmarks: Array.from({ length: 23 }, (_, idx) => {
        if (idx === 5) return { x: 0.4, y: 0.3, z: 0, visibility: 0.98 };
        if (idx === 7) return { x: 0.4, y: 0.45, z: 0, visibility: 0.98 };
        if (idx === 9) return { x: 0.4, y: wristY, z: 0, visibility: 0.98 };
        if (idx === 15) return { x: 0.44, y: 0.88, z: 0, visibility: 0.98 };
        if (idx === 17) return { x: 0.42, y: 0.91, z: 0, visibility: 0.98 };
        return { x: 0.5, y: 0.5, z: 0, visibility: 0.9 };
      }),
    });

    // Establish rest bone length (~0.15)
    for (let i = 0; i < 10; i++) {
      smoother.smoothPose(makePose(0.6), 100 + i * 33, "ik-bone-constrained");
    }
    // Inject extreme 1-frame outlier wrist stretch (0.60 -> 0.95)
    const clamped = smoother.smoothPose(makePose(0.95), 500, "ik-bone-constrained");
    expect(clamped.landmarks[9].y).toBeLessThan(0.75);

    const bones = extractPoseBoneLengths(clamped);
    expect(bones["7-9"]).toBeGreaterThan(0.1);
    const feet = extractFootPoints(clamped);
    expect(feet.length).toBeGreaterThanOrEqual(2);
  });
});
