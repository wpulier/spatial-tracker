import { describe, expect, it } from "vitest";
import {
  ARKIT_52_BLENDSHAPES,
  extractTemporalFrameFeatures,
  TEMPORAL_FEATURE_DIMS,
  TemporalFeatureRing,
  type TemporalFeatureState,
} from "./temporal-features";

function sampleHand(dx = 0) {
  const landmarks = Array.from({ length: 21 }, (_, i) => ({
    x: 0.4 + dx + (i % 5) * 0.025,
    y: 0.5 - Math.floor(i / 5) * 0.04,
    z: -0.01 * (i % 4),
  }));
  return { landmarks };
}

function samplePose(dx = 0) {
  const landmarks = Array.from({ length: 33 }, (_, i) => ({
    x: 0.5 + dx + ((i % 2 === 0 ? -1 : 1) * 0.1) + i * 0.004,
    y: 0.2 + i * 0.02,
    z: -0.02 * (i % 3),
  }));
  return { landmarks };
}

function sampleFace(yawDeg = 12, pitchDeg = -6, rollDeg = 3) {
  const blendshapes: Record<string, number> = {};
  for (let i = 0; i < ARKIT_52_BLENDSHAPES.length; i++) {
    blendshapes[ARKIT_52_BLENDSHAPES[i]] = Number(((i % 7) * 0.12).toFixed(3));
  }
  return { blendshapes, yawDeg, pitchDeg, rollDeg };
}

describe("Temporal Feature Extractor (hand-v1, pose-v1, hand+pose-v1, face-bs-v1)", () => {
  it("extracts exact expected dimensions and finite values across all 4 profiles", () => {
    const state: TemporalFeatureState = {};
    const frame0 = {
      hands: [sampleHand(0) as never],
      pose: samplePose(0) as never,
      poses: [],
      face: sampleFace(10, -5, 2) as never,
      faces: [],
    };
    const frame1 = {
      hands: [sampleHand(0.03) as never],
      pose: samplePose(0.02) as never,
      poses: [],
      face: sampleFace(19, -2, 5) as never,
      faces: [],
    };

    for (const profile of ["hand-v1", "pose-v1", "hand+pose-v1", "face-bs-v1"] as const) {
      const f0 = extractTemporalFrameFeatures(frame0, profile, {});
      expect(f0.length).toBe(TEMPORAL_FEATURE_DIMS[profile]);
      expect(Array.from(f0).every((v) => Number.isFinite(v))).toBe(true);
    }

    // Velocity deltas are 0 on first frame and non-zero on second frame
    const h0 = extractTemporalFrameFeatures(frame0, "hand-v1", state);
    const h1 = extractTemporalFrameFeatures(frame1, "hand-v1", state);
    expect(h0[72]).toBe(0);
    expect(h1[72]).toBeGreaterThan(0);

    // Missing modalities produce clean zero vectors (hand-only clips never crash on pose/face!)
    const empty = extractTemporalFrameFeatures(
      { hands: [], pose: null, poses: [], face: null, faces: [] },
      "hand+pose-v1",
      {},
    );
    expect(empty.length).toBe(118);
    expect(Array.from(empty).every((v) => v === 0)).toBe(true);
  });

  it("packs channel-first [1, D, T] tensors cleanly in TemporalFeatureRing with standardization", () => {
    const ring = new TemporalFeatureRing(4, 6);
    expect(ring.isReady()).toBe(false);
    for (let t = 0; t < 6; t++) {
      ring.push(new Float32Array([t, t * 2, 10, -5]));
    }
    expect(ring.isReady()).toBe(true);
    const tensor = ring.toChannelFirstTensor([0, 0, 10, 0], [1, 2, 1, 5]);
    expect(tensor.length).toBe(4 * 6);
    // Channel 0: [0,1,2,3,4,5]
    expect(Array.from(tensor.subarray(0, 6))).toEqual([0, 1, 2, 3, 4, 5]);
    // Channel 1 divided by std=2: [0,1,2,3,4,5]
    expect(Array.from(tensor.subarray(6, 12))).toEqual([0, 1, 2, 3, 4, 5]);
    // Channel 2 minus mean=10: all 0
    expect(Array.from(tensor.subarray(12, 18))).toEqual([0, 0, 0, 0, 0, 0]);
    // Channel 3 (-5 / 5): all -1
    expect(Array.from(tensor.subarray(18, 24))).toEqual([-1, -1, -1, -1, -1, -1]);
  });
});
