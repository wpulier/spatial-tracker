import { describe, expect, it } from "vitest";
import type { SpatialFiducial } from "../protocol";
import {
  classifyStageZone3D,
  pointRayToWallUv,
  solveProjectorCalibrationFromTags,
} from "./projector-calibration";
import { vec3Dot, vec3Len } from "./kinematics-3d";

function makeTag(id: number, cx: number, cy: number, posM: { x: number; y: number; z: number }): SpatialFiducial {
  return {
    family: "36h11",
    id,
    center: { x: cx, y: cy },
    corners: [
      { x: cx - 0.04, y: cy - 0.04 },
      { x: cx + 0.04, y: cy - 0.04 },
      { x: cx + 0.04, y: cy + 0.04 },
      { x: cx - 0.04, y: cy + 0.04 },
    ],
    pose6DoF: {
      positionM: posM,
      rotationQuat: [0, 0, 0, 1],
    },
  };
}

describe("Projector 4-corner AprilTag calibration & 3D wall raycasting", () => {
  it("solves an orthonormal wall plane and intersects center & corner rays with exact (u, v)", () => {
    // 2.4m x 1.2m wall at Z = 0, centered at (0, 1.4, 0)
    const tags: SpatialFiducial[] = [
      makeTag(0, 0.1, 0.1, { x: -1.2, y: 2.0, z: 0 }), // TL
      makeTag(1, 0.9, 0.1, { x: 1.2, y: 2.0, z: 0 }), // TR
      makeTag(2, 0.9, 0.9, { x: 1.2, y: 0.8, z: 0 }), // BR
      makeTag(3, 0.1, 0.9, { x: -1.2, y: 0.8, z: 0 }), // BL
    ];

    const res = solveProjectorCalibrationFromTags(tags, { nowMs: 123456 });
    expect(res.ok).toBe(true);
    expect(res.usedMetricPnP).toBe(true);
    expect(res.matchedTagIds).toEqual([0, 1, 2, 3]);

    const cal = res.calibration!;
    expect(cal.wallPlane.widthM).toBeCloseTo(2.4, 2);
    expect(cal.wallPlane.heightM).toBeCloseTo(1.2, 2);
    expect(cal.wallPlane.originM.x).toBeCloseTo(0, 3);
    expect(cal.wallPlane.originM.y).toBeCloseTo(1.4, 3);
    expect(cal.wallPlane.originM.z).toBeCloseTo(0, 3);

    // Orthonormal basis check
    expect(vec3Len(cal.wallPlane.rightAxis)).toBeCloseTo(1, 5);
    expect(vec3Len(cal.wallPlane.upAxis)).toBeCloseTo(1, 5);
    expect(vec3Len(cal.wallPlane.normal)).toBeCloseTo(1, 5);
    expect(Math.abs(vec3Dot(cal.wallPlane.rightAxis, cal.wallPlane.upAxis))).toBeLessThan(1e-5);
    expect(Math.abs(vec3Dot(cal.wallPlane.rightAxis, cal.wallPlane.normal))).toBeLessThan(1e-5);
    expect(Math.abs(vec3Dot(cal.wallPlane.upAxis, cal.wallPlane.normal))).toBeLessThan(1e-5);

    // Center ray -> (0.5, 0.5)
    const centerHit = pointRayToWallUv({ x: 0, y: 1.4, z: 2.0 }, { x: 0, y: 0, z: -1 }, cal);
    expect(centerHit).not.toBeNull();
    expect(centerHit!.inBounds).toBe(true);
    expect(centerHit!.u).toBeCloseTo(0.5, 3);
    expect(centerHit!.v).toBeCloseTo(0.5, 3);
    expect(centerHit!.distanceM).toBeCloseTo(2.0, 2);

    // Top-right corner ray -> (1.0, 0.0)
    const trHit = pointRayToWallUv({ x: 1.2, y: 2.0, z: 1.5 }, { x: 0, y: 0, z: -1 }, cal);
    expect(trHit).not.toBeNull();
    expect(trHit!.u).toBeCloseTo(1.0, 3);
    expect(trHit!.v).toBeCloseTo(0.0, 3);

    // Stage box gating
    expect(classifyStageZone3D({ x: 0, y: 0.9, z: 2.0 }, cal)).toBe("inside");
    expect(classifyStageZone3D({ x: 3.5, y: 0.9, z: 2.0 }, cal)).toBe("outside");
  });
});
