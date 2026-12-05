import { describe, expect, it } from "vitest";
import { createDefaultProjectorCalibration } from "../processors/projector-calibration";
import { HOMOGRAPHY_WARP_FRAG_GLSL } from "../gpu";
import {
  IDENTITY_MAT3,
  applyHomographyUv,
  cameraUvToWorldRay,
  coordinateGraphFromProjectorCalibration,
  createDefaultCoordinateGraph,
  intersectRayWithSurface,
  invertMat3x3,
  mat3RowMajorToGlColMajor,
  projectWorldToSurfaceUv,
  projectorCalibrationFromCoordinateGraph,
  solveHomography2D,
  undistortCameraUv,
} from "./spatial-transforms";

describe("Phase 5: Unified Physical Coordinate-Space Transform Graph", () => {
  it("solves 4-corner projective homography and its inverse to < 1e-5 round-trip error", () => {
    const src: [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    // Perspective keystone quad
    const dst: [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }] = [
      { x: 0.12, y: 0.08 },
      { x: 0.89, y: 0.14 },
      { x: 0.94, y: 0.91 },
      { x: 0.06, y: 0.86 },
    ];

    const H = solveHomography2D(src, dst);
    expect(H).not.toBeNull();
    const Hinv = invertMat3x3(H!);
    expect(Hinv).not.toBeNull();

    for (let i = 0; i < 4; i++) {
      const mapped = applyHomographyUv(H!, src[i]);
      expect(mapped.x).toBeCloseTo(dst[i].x, 5);
      expect(mapped.y).toBeCloseTo(dst[i].y, 5);
      const back = applyHomographyUv(Hinv!, mapped);
      expect(back.x).toBeCloseTo(src[i].x, 5);
      expect(back.y).toBeCloseTo(src[i].y, 5);
    }

    // Also verify interior point round-trip
    const mid = { x: 0.37, y: 0.64 };
    const midRoundTrip = applyHomographyUv(Hinv!, applyHomographyUv(H!, mid));
    expect(midRoundTrip.x).toBeCloseTo(mid.x, 5);
    expect(midRoundTrip.y).toBeCloseTo(mid.y, 5);

    const glMat = mat3RowMajorToGlColMajor(IDENTITY_MAT3);
    expect(Array.from(glMat)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });

  it("undistorts radial lens distortion (k1, k2) and casts accurate rays to multi-wall surfaces", () => {
    const intr = { fxNorm: 1.0, fyNorm: 1.0, cxNorm: 0.5, cyNorm: 0.5, k1: -0.18, k2: 0.04 };
    const trueUv = { x: 0.78, y: 0.24 };
    // Forward Brown-Conrady distortion
    const xu = (trueUv.x - 0.5) / intr.fxNorm;
    const yu = (trueUv.y - 0.5) / intr.fyNorm;
    const r2 = xu * xu + yu * yu;
    const radial = 1 + intr.k1 * r2 + intr.k2 * r2 * r2;
    const distortedUv = { x: xu * radial + 0.5, y: yu * radial + 0.5 };

    const recovered = undistortCameraUv(distortedUv, intr);
    expect(recovered.x).toBeCloseTo(trueUv.x, 4);
    expect(recovered.y).toBeCloseTo(trueUv.y, 4);

    // Center camera ray intersects default wall plane cleanly at UV (0.5, 0.5), distance = 2.2m
    const graph = createDefaultCoordinateGraph("studio-rig", false);
    const centerRay = cameraUvToWorldRay({ x: 0.5, y: 0.5 }, graph);
    const hit = intersectRayWithSurface(centerRay.originM, centerRay.dirM, graph.surfaces["wall-main"]);
    expect(hit).not.toBeNull();
    expect(hit!.inBounds).toBe(true);
    expect(hit!.u).toBeCloseTo(0.5, 4);
    expect(hit!.v).toBeCloseTo(0.5, 4);
    expect(hit!.distanceM).toBeCloseTo(2.2, 3);

    // World point orthogonal projection onto main wall
    const proj = projectWorldToSurfaceUv({ x: 0.65, y: 1.35, z: 1.0 }, graph.surfaces["wall-main"]);
    expect(proj.u).toBeCloseTo(0.75, 4);
    expect(proj.v).toBeCloseTo(0.5, 4);
    expect(proj.signedDistanceM).toBeCloseTo(1.0, 4);
    expect(proj.inBounds).toBe(true);
  });

  it("performs lossless bidirectional conversion with ProjectorStageCalibration and exposes warp GLSL", () => {
    const legacy = createDefaultProjectorCalibration(true);
    legacy.calibratedAtMs = 99999;
    legacy.source = "apriltag-4corner";
    legacy.wallPlane.widthM = 3.1;
    legacy.wallPlane.heightM = 1.75;

    const graph = coordinateGraphFromProjectorCalibration(legacy, {
      rigId: "room-west",
      projectId: "tabletop-app",
    });
    expect(graph.version).toBe(1);
    expect(graph.rigId).toBe("room-west");
    expect(graph.projectId).toBe("tabletop-app");
    expect(graph.surfaces["wall-main"].widthM).toBeCloseTo(3.1);

    const roundTripped = projectorCalibrationFromCoordinateGraph(graph);
    expect(roundTripped).toEqual(legacy);

    expect(HOMOGRAPHY_WARP_FRAG_GLSL).toContain("uInvHomography");
    expect(HOMOGRAPHY_WARP_FRAG_GLSL).toContain("cosineRamp");
  });
});
