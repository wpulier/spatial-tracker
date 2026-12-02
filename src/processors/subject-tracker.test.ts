import { describe, expect, it } from "vitest";
import { DEFAULT_CALIBRATION, type SpatialFace, type SpatialHand, type SpatialPose } from "../protocol";
import { buildSpatialHandFromLandmarks } from "./gesture-engine";
import { MultiSubjectTracker } from "./subject-tracker";

function makeSimpleHand(id: string, cx: number, cy: number): SpatialHand {
  const lms = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  lms[0] = { x: cx, y: cy + 0.1, z: 0 };
  lms[5] = { x: cx - 0.02, y: cy + 0.01, z: 0 };
  lms[8] = { x: cx - 0.02, y: cy - 0.1, z: 0 };
  lms[4] = { x: cx - 0.1, y: cy - 0.04, z: 0 };
  lms[9] = { x: cx, y: cy + 0.01, z: 0 };
  lms[12] = { x: cx, y: cy - 0.01, z: 0 };
  lms[13] = { x: cx + 0.02, y: cy + 0.01, z: 0 };
  lms[16] = { x: cx + 0.02, y: cy - 0.01, z: 0 };
  lms[17] = { x: cx + 0.04, y: cy + 0.02, z: 0 };
  lms[20] = { x: cx + 0.04, y: cy, z: 0 };
  return buildSpatialHandFromLandmarks({ id, handedness: "Right", score: 0.96, landmarks: lms });
}

function makePose(cx: number): SpatialPose {
  return {
    rigFormat: "rtmw-133",
    score: 0.95,
    bbox: { x: cx - 0.12, y: 0.15, w: 0.24, h: 0.72 },
    landmarks: Array.from({ length: 23 }, (_, i) => {
      if (i === 0) return { x: cx, y: 0.22, z: 0, visibility: 0.98 };
      if (i === 10) return { x: cx + 0.08, y: 0.45, z: 0, visibility: 0.98 };
      return { x: cx, y: 0.5, z: 0, visibility: 0.9 };
    }),
  };
}

describe("MultiSubjectTracker & Anti-Hijack Operator Lock", () => {
  it("tracks 2 distinct subjects, binds hands to owners, and prevents bystander hijack when pinned", () => {
    const tracker = new MultiSubjectTracker();
    const f1: SpatialFace = { center: { x: 0.3, y: 0.22 }, scaleNorm: 0.14, yawDeg: 2, pitchDeg: 0, rollDeg: 0 };
    const f2: SpatialFace = { center: { x: 0.75, y: 0.24 }, scaleNorm: 0.14, yawDeg: 30, pitchDeg: 0, rollDeg: 0 };

    const r0 = tracker.update({
      poses: [makePose(0.3), makePose(0.75)],
      faces: [f1, f2],
      hands: [makeSimpleHand("h1", 0.36, 0.45), makeSimpleHand("h2", 0.81, 0.45)],
      timestampMs: 100,
      calibration: DEFAULT_CALIBRATION,
    });
    expect(r0.subjects.length).toBe(2);

    // Advance past 35ms aim arming dwell so active pointer engages cleanly
    const r1 = tracker.update({
      poses: [makePose(0.3), makePose(0.75)],
      faces: [f1, f2],
      hands: [makeSimpleHand("h1", 0.36, 0.45), makeSimpleHand("h2", 0.81, 0.45)],
      timestampMs: 165,
      calibration: DEFAULT_CALIBRATION,
    });

    expect(r1.subjects.length).toBe(2);
    expect(r1.primarySubjectId).toBe("S1");
    expect(r1.subjects[0].hands.length).toBe(1);
    expect(r1.subjects[1].hands.length).toBe(1);
    expect(r1.primaryControls.pointer?.x).toBeLessThan(0.5);

    // Bystander S2 starts speaking & turns straight ahead, while S1 is pinned -> S1 retains exclusive control!
    const r2 = tracker.update({
      poses: [makePose(0.31), makePose(0.74)],
      faces: [f1, { ...f2, yawDeg: 0 }],
      hands: [makeSimpleHand("h1", 0.37, 0.44), makeSimpleHand("h2", 0.8, 0.4)],
      audio: { vadActive: true, rmsDb: -14, activeSpeakerTrackId: "S2", speakerScores: { S2: 0.95 } },
      timestampMs: 220,
      calibration: { ...DEFAULT_CALIBRATION, operatorLockMode: "pinned-subject", pinnedSubjectId: "S1" },
    });

    expect(r2.primarySubjectId).toBe("S1");
    expect(r2.primaryControls.pointer?.x).toBeLessThan(0.5);
  });

  it("isolates the foreground Main Person over a smaller background bystander even when the bystander waves", () => {
    const tracker = new MultiSubjectTracker();
    const mainPose: SpatialPose = {
      ...makePose(0.5),
      bbox: { x: 0.3, y: 0.1, w: 0.4, h: 0.8 },
    };
    const bystanderPose: SpatialPose = {
      ...makePose(0.84),
      bbox: { x: 0.78, y: 0.25, w: 0.12, h: 0.36 },
    };
    const mainFace: SpatialFace = { center: { x: 0.5, y: 0.22 }, scaleNorm: 0.22, yawDeg: 4, pitchDeg: 0, rollDeg: 0 };
    const bystanderFace: SpatialFace = { center: { x: 0.84, y: 0.3 }, scaleNorm: 0.09, yawDeg: 18, pitchDeg: 0, rollDeg: 0 };

    const res = tracker.update({
      poses: [mainPose, bystanderPose],
      faces: [mainFace, bystanderFace],
      hands: [makeSimpleHand("bystander-wave", 0.85, 0.42)],
      timestampMs: 500,
      calibration: DEFAULT_CALIBRATION,
    });

    expect(res.subjects.length).toBe(2);
    expect(res.primarySubjectId).toBe("S1");
    expect(res.subjects.find((s) => s.trackId === "S1")?.isPrimaryOperator).toBe(true);
    expect(res.subjects.find((s) => s.trackId === "S2")?.isPrimaryOperator).toBe(false);
    // Strict zero-leak: bystander waving behind must NEVER leak into primaryHands or primaryFace!
    expect(res.primaryHands).toEqual([]);
    expect(res.primaryFace?.center.x).toBeCloseTo(0.5, 2);

    // Distant tiny bystander hand directly behind operator's shoulder (scaleNorm 0.05 vs operator face 0.22)
    // is rejected by the 3-factor anthropometric scale gate and NEVER attaches to the operator!
    const tinyBehindHand = {
      ...makeSimpleHand("tiny-bg-hand", 0.52, 0.35),
      scaleNorm: 0.05,
    };
    const res2 = tracker.update({
      poses: [mainPose],
      faces: [mainFace],
      hands: [tinyBehindHand],
      timestampMs: 560,
      calibration: DEFAULT_CALIBRATION,
    });
    expect(res2.primarySubjectId).toBe("S1");
    expect(res2.primaryHands).toEqual([]);
  });
});
