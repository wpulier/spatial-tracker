import { describe, expect, it } from "vitest";
import type { SpatialAvatarPose, Vec3 } from "../protocol";
import { SpatialBodyActionEngine } from "./action-engine";
import { createDefaultProjectorCalibration } from "./projector-calibration";

function makeAvatar(overrides?: {
  hips?: Vec3;
  head?: Vec3;
  leftHand?: Vec3;
  rightHand?: Vec3;
  leftFoot?: Vec3;
  rightFoot?: Vec3;
  turnYawDeg?: number;
  stageZone?: "inside" | "entering" | "outside";
  presenceAlpha?: number;
}): SpatialAvatarPose {
  const hips = overrides?.hips ?? { x: 0, y: 0.94, z: 2.0 };
  const chest = { x: hips.x, y: hips.y + 0.42, z: hips.z };
  const head = overrides?.head ?? { x: chest.x, y: chest.y + 0.28, z: chest.z };
  const leftShoulder = { x: chest.x + 0.18, y: chest.y, z: chest.z };
  const rightShoulder = { x: chest.x - 0.18, y: chest.y, z: chest.z };
  const leftHand = overrides?.leftHand ?? { x: leftShoulder.x + 0.15, y: hips.y + 0.05, z: hips.z };
  const rightHand = overrides?.rightHand ?? { x: rightShoulder.x - 0.15, y: hips.y + 0.05, z: hips.z };
  const leftElbow = {
    x: (leftShoulder.x + leftHand.x) * 0.5,
    y: (leftShoulder.y + leftHand.y) * 0.5,
    z: (leftShoulder.z + leftHand.z) * 0.5,
  };
  const rightElbow = {
    x: (rightShoulder.x + rightHand.x) * 0.5,
    y: (rightShoulder.y + rightHand.y) * 0.5,
    z: (rightShoulder.z + rightHand.z) * 0.5,
  };

  return {
    subjectTrackId: "sub-1",
    sourceRig: "arkit-91",
    engineId: "backend:arkit-vmc-body",
    rootPositionM: hips,
    rootRotationQuat: [0, 0, 0, 1],
    bones: {},
    worldJointsM: {
      hips,
      chest,
      head,
      leftUpperArm: leftShoulder,
      rightUpperArm: rightShoulder,
      leftLowerArm: leftElbow,
      rightLowerArm: rightElbow,
      leftHand,
      rightHand,
      leftFoot: overrides?.leftFoot ?? { x: hips.x + 0.1, y: 0.01, z: hips.z },
      rightFoot: overrides?.rightFoot ?? { x: hips.x - 0.1, y: 0.01, z: hips.z },
    },
    scaleHeightM: 1.72,
    presenceAlpha: overrides?.presenceAlpha ?? 1,
    facingCamera: true,
    turnYawDeg: overrides?.turnYawDeg ?? 0,
    hasNativeRotations: true,
    footLock: {
      left: { locked: true, weight: 1, anchorM: { x: 0.1, y: 0, z: 2.0 }, contactSpeedMs: 0 },
      right: { locked: true, weight: 1, anchorM: { x: -0.1, y: 0, z: 2.0 }, contactSpeedMs: 0 },
    },
    footSkateMmPerSec: 0,
    stageZone: overrides?.stageZone ?? "inside",
  };
}

describe("SpatialBodyActionEngine", () => {
  it("detects walk-in, jump, squat, wave-right, clap, spin-360, and calibrated wall pointing", () => {
    const engine = new SpatialBodyActionEngine();
    const cal = createDefaultProjectorCalibration(true);
    let t = 1000;

    // 1. Walk-in & baseline calibration
    let state = engine.update({ avatar: makeAvatar(), stageCalibration: cal, timestampMs: t });
    expect(state.events.some((e) => e.kind === "walk-in")).toBe(true);
    for (let i = 0; i < 8; i++) {
      t += 33;
      state = engine.update({ avatar: makeAvatar(), stageCalibration: cal, timestampMs: t });
    }
    expect(state.locomotion).toBe("idle");

    // 2. Jump
    t += 33;
    state = engine.update({
      avatar: makeAvatar({
        hips: { x: 0, y: 1.24, z: 2.0 },
        leftFoot: { x: 0.1, y: 0.3, z: 2.0 },
        rightFoot: { x: -0.1, y: 0.3, z: 2.0 },
      }),
      stageCalibration: cal,
      timestampMs: t,
    });
    expect(state.activeActions).toContain("jump");
    expect(state.events.some((e) => e.kind === "jump")).toBe(true);

    // Return to ground
    for (let i = 0; i < 4; i++) {
      t += 40;
      engine.update({ avatar: makeAvatar(), stageCalibration: cal, timestampMs: t });
    }

    // 3. Squat (held > 100ms)
    for (let i = 0; i < 5; i++) {
      t += 40;
      state = engine.update({
        avatar: makeAvatar({ hips: { x: 0, y: 0.62, z: 2.0 } }),
        stageCalibration: cal,
        timestampMs: t,
      });
    }
    expect(state.activeActions).toContain("squat");
    expect(state.events.some((e) => e.kind === "squat")).toBe(true);

    // Stand back up
    t += 50;
    engine.update({ avatar: makeAvatar(), stageCalibration: cal, timestampMs: t });

    // 4. Wave right hand above shoulder with multiple X reversals
    const waveXs = [-0.2, -0.5, -0.15, -0.52, -0.15, -0.5, -0.18, -0.48];
    for (const wx of waveXs) {
      t += 60;
      state = engine.update({
        avatar: makeAvatar({ rightHand: { x: wx, y: 1.68, z: 1.9 } }),
        stageCalibration: cal,
        timestampMs: t,
      });
    }
    expect(state.events.some((e) => e.kind === "wave-right")).toBe(true);

    // 5. Clap (hands rapidly converge in front of chest)
    for (let i = 0; i < 3; i++) {
      t += 35;
      engine.update({
        avatar: makeAvatar({
          leftHand: { x: 0.32, y: 1.32, z: 1.7 },
          rightHand: { x: -0.32, y: 1.32, z: 1.7 },
        }),
        stageCalibration: cal,
        timestampMs: t,
      });
    }
    t += 35;
    state = engine.update({
      avatar: makeAvatar({
        leftHand: { x: 0.03, y: 1.32, z: 1.7 },
        rightHand: { x: -0.03, y: 1.32, z: 1.7 },
      }),
      stageCalibration: cal,
      timestampMs: t,
    });
    expect(state.events.some((e) => e.kind === "clap")).toBe(true);

    // 6. Spin 360
    for (let deg = 0; deg <= 340; deg += 40) {
      t += 60;
      state = engine.update({
        avatar: makeAvatar({ turnYawDeg: deg }),
        stageCalibration: cal,
        timestampMs: t,
      });
    }
    expect(state.events.some((e) => e.kind === "spin-360")).toBe(true);

    // 7. Point straight toward projector wall center (wall at z=0, centered at (0, 1.35, 0))
    t += 50;
    state = engine.update({
      avatar: makeAvatar({
        rightHand: { x: -0.18, y: 1.35, z: 1.45 }, // extended straight along -Z from right shoulder (-0.18, 1.36, 2.0)
      }),
      stageCalibration: cal,
      timestampMs: t,
    });
    expect(state.wallCursor).not.toBeNull();
    expect(state.wallCursor!.u).toBeGreaterThan(0.35);
    expect(state.wallCursor!.u).toBeLessThan(0.5);
    expect(state.wallCursor!.v).toBeCloseTo(0.5, 1);
    expect(state.activeActions).toContain("point-at-wall");
  });

  it("suppresses false squat/crouch/jump/kick when lowerBodyTracked=false while preserving upper-body actions", () => {
    const engine = new SpatialBodyActionEngine();
    const cal = createDefaultProjectorCalibration(true);
    let t = 1000;

    // Even if hips were low or feet drifted while seated at a desk, never fire squat/crouch/jump/kick
    for (let i = 0; i < 6; i++) {
      t += 40;
      const seated = {
        ...makeAvatar({ hips: { x: 0, y: 0.55, z: 1.4 } }),
        lowerBodyTracked: false,
      };
      const st = engine.update({ avatar: seated, stageCalibration: cal, timestampMs: t });
      expect(st.locomotion).toBe("idle");
      expect(st.activeActions).not.toContain("squat");
      expect(st.activeActions).not.toContain("jump");
      expect(st.activeActions).not.toContain("kick");
    }

    // Upper-body raise-both-hands STILL works cleanly in seated mode!
    let finalSt = engine.update({
      avatar: {
        ...makeAvatar({
          leftHand: { x: 0.25, y: 1.85, z: 1.8 },
          rightHand: { x: -0.25, y: 1.85, z: 1.8 },
        }),
        lowerBodyTracked: false,
      },
      stageCalibration: cal,
      timestampMs: (t += 150),
    });
    finalSt = engine.update({
      avatar: {
        ...makeAvatar({
          leftHand: { x: 0.25, y: 1.85, z: 1.8 },
          rightHand: { x: -0.25, y: 1.85, z: 1.8 },
        }),
        lowerBodyTracked: false,
      },
      stageCalibration: cal,
      timestampMs: (t += 160),
    });
    expect(finalSt.activeActions).toContain("raise-both-hands");
  });
});
