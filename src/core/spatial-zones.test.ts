import { describe, expect, it } from "vitest";
import {
  createEmptySpatialFrame,
  type SpatialFrame,
  type SpatialHand,
} from "../protocol";
import { createDefaultCoordinateGraph } from "./spatial-transforms";
import {
  detectSegmentCrossing2D,
  pointInPolygon2D,
  SpatialZoneEvaluator,
  type SpatialZoneDefinition,
} from "./spatial-zones";

function makeFrame(overrides: Partial<SpatialFrame> = {}): SpatialFrame {
  return {
    ...createEmptySpatialFrame(),
    frameSeq: 1,
    timestampMs: 1000,
    source: { kind: "synthetic", width: 1280, height: 720, fps: 60, mirrored: true },
    ...overrides,
  };
}

function makeHandAt(x: number, y: number, worldM?: { x: number; y: number; z: number }): SpatialHand {
  const lms = Array.from({ length: 21 }, () => ({ x, y, z: 0 }));
  const worldLandmarks = worldM
    ? Array.from({ length: 21 }, () => ({ ...worldM }))
    : undefined;
  return {
    id: "hand-r",
    handedness: "Right",
    score: 0.98,
    landmarks: lms,
    worldLandmarks,
    indexTip: { x, y },
    palmCenter: { x, y },
    pinchDistance: 0.08,
    openness: 0.85,
    scaleNorm: 0.15,
  };
}

describe("SpatialZoneEvaluator (2D Polygons, Oriented Tripwires & 3D Surface Slabs)", () => {
  it("computes pointInPolygon2D and tracks enter, dwellMs, and exit transitions", () => {
    const square = [
      { x: 0.2, y: 0.2 },
      { x: 0.6, y: 0.2 },
      { x: 0.6, y: 0.6 },
      { x: 0.2, y: 0.6 },
    ];
    expect(pointInPolygon2D({ x: 0.4, y: 0.4 }, square)).toBe(true);
    expect(pointInPolygon2D({ x: 0.1, y: 0.4 }, square)).toBe(false);

    const evaluator = new SpatialZoneEvaluator();
    const zones: SpatialZoneDefinition[] = [
      {
        id: "desk-box",
        label: "Desk Box",
        kind: "polygon-2d",
        points: square,
        targets: ["hand-index"],
      },
    ];

    // Outside
    const s0 = evaluator.evaluate(zones, makeFrame({ timestampMs: 100, hands: [makeHandAt(0.1, 0.4)] }), 0.1);
    expect(s0["desk-box"].inside).toBe(false);
    expect(s0["desk-box"].entered).toBe(false);
    expect(s0["desk-box"].dwellMs).toBe(0);

    // Enter
    const s1 = evaluator.evaluate(zones, makeFrame({ timestampMs: 200, hands: [makeHandAt(0.4, 0.4)] }), 0.1);
    expect(s1["desk-box"].inside).toBe(true);
    expect(s1["desk-box"].entered).toBe(true);
    expect(s1["desk-box"].exited).toBe(false);
    expect(s1["desk-box"].dwellMs).toBe(100);

    // Dwell accumulates
    const s2 = evaluator.evaluate(zones, makeFrame({ timestampMs: 350, hands: [makeHandAt(0.42, 0.41)] }), 0.15);
    expect(s2["desk-box"].inside).toBe(true);
    expect(s2["desk-box"].entered).toBe(false);
    expect(s2["desk-box"].dwellMs).toBe(250);

    // Exit resets dwell
    const s3 = evaluator.evaluate(zones, makeFrame({ timestampMs: 450, hands: [makeHandAt(0.9, 0.9)] }), 0.1);
    expect(s3["desk-box"].inside).toBe(false);
    expect(s3["desk-box"].exited).toBe(true);
    expect(s3["desk-box"].dwellMs).toBe(0);
  });

  it("detects oriented tripwire crossings with anti-double-count cooldown and object label filtering", () => {
    // Vertical line at x = 0.5 from y = 0.2 to y = 0.8
    const a = { x: 0.5, y: 0.2 };
    const b = { x: 0.5, y: 0.8 };
    const dirLR = detectSegmentCrossing2D({ x: 0.4, y: 0.5 }, { x: 0.6, y: 0.5 }, a, b);
    const dirRL = detectSegmentCrossing2D({ x: 0.6, y: 0.5 }, { x: 0.4, y: 0.5 }, a, b);
    expect(dirLR).not.toBeNull();
    expect(dirRL).not.toBeNull();
    expect(dirLR).not.toBe(dirRL);

    const evaluator = new SpatialZoneEvaluator();
    const zones: SpatialZoneDefinition[] = [
      {
        id: "gate-line",
        label: "Counter Line",
        kind: "line-2d",
        a,
        b,
        direction: dirLR!,
        targets: ["hand-index"],
        cooldownMs: 300,
      },
    ];

    // Frame 1: left of line
    evaluator.evaluate(zones, makeFrame({ timestampMs: 1000, hands: [makeHandAt(0.4, 0.5)] }), 0.05);
    // Frame 2: crosses left -> right (matching direction) -> counts #1
    const c1 = evaluator.evaluate(zones, makeFrame({ timestampMs: 1050, hands: [makeHandAt(0.6, 0.5)] }), 0.05);
    expect(c1["gate-line"].crossedThisFrame).toBe(dirLR);
    expect(c1["gate-line"].crossCount).toBe(1);

    // Frame 3: bounces back right -> left (opposite direction, ignored)
    const c2 = evaluator.evaluate(zones, makeFrame({ timestampMs: 1100, hands: [makeHandAt(0.4, 0.5)] }), 0.05);
    expect(c2["gate-line"].crossedThisFrame).toBeNull();
    expect(c2["gate-line"].crossCount).toBe(1);

    // Frame 4: crosses again within 300ms cooldown -> suppressed!
    const c3 = evaluator.evaluate(zones, makeFrame({ timestampMs: 1150, hands: [makeHandAt(0.6, 0.5)] }), 0.05);
    expect(c3["gate-line"].crossedThisFrame).toBeNull();
    expect(c3["gate-line"].crossCount).toBe(1);

    // Frame 5-6: after cooldown expires -> counts #2
    evaluator.evaluate(zones, makeFrame({ timestampMs: 1400, hands: [makeHandAt(0.4, 0.5)] }), 0.05);
    const c4 = evaluator.evaluate(zones, makeFrame({ timestampMs: 1460, hands: [makeHandAt(0.6, 0.5)] }), 0.05);
    expect(c4["gate-line"].crossedThisFrame).toBe(dirLR);
    expect(c4["gate-line"].crossCount).toBe(2);
  });

  it("evaluates 3D calibrated-surface proximity slabs using SpatialCoordinateGraph", () => {
    const graph = createDefaultCoordinateGraph("rig-1");
    // Default wall-main is at origin (0, 1.35, 0) with normal (0, 0, +1), width 2.6m, height 1.46m
    const evaluator = new SpatialZoneEvaluator();
    const zones: SpatialZoneDefinition[] = [
      {
        id: "wall-touch",
        label: "Wall Touch Slab",
        kind: "surface-3d",
        surfaceId: "wall-main",
        minDistM: 0.0,
        maxDistM: 0.25,
        targets: ["hand-index"],
      },
    ];

    // 1.0m in front of wall -> outside slab
    const far = evaluator.evaluate(
      zones,
      makeFrame({ timestampMs: 100, hands: [makeHandAt(0.5, 0.5, { x: 0, y: 1.35, z: 1.0 })] }),
      0.05,
      graph,
    );
    expect(far["wall-touch"].inside).toBe(false);

    // 0.12m in front of wall center -> inside slab!
    const near = evaluator.evaluate(
      zones,
      makeFrame({ timestampMs: 150, hands: [makeHandAt(0.5, 0.5, { x: 0.1, y: 1.35, z: 0.12 })] }),
      0.05,
      graph,
    );
    expect(near["wall-touch"].inside).toBe(true);
    expect(near["wall-touch"].entered).toBe(true);
  });
});
