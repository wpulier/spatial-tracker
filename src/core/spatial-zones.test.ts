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

  it("handles face.center fallback, rig-aware pose wrists, local-centered worldLandmarks, and duplicate untracked objects", () => {
    const evaluator = new SpatialZoneEvaluator();
    const box = [
      { x: 0.3, y: 0.3 },
      { x: 0.7, y: 0.3 },
      { x: 0.7, y: 0.7 },
      { x: 0.3, y: 0.7 },
    ];

    // 1. Face without bbox (browser:mediapipe-face emits center only)
    const faceZones: SpatialZoneDefinition[] = [
      { id: "face-box", label: "Face Box", kind: "polygon-2d", points: box, targets: ["face"] },
    ];
    const fRes = evaluator.evaluate(
      faceZones,
      makeFrame({
        timestampMs: 200,
        face: {
          center: { x: 0.5, y: 0.5 },
          scaleNorm: 0.25,
          yawDeg: 0,
          pitchDeg: 0,
          rollDeg: 0,
        },
      }),
      0.03,
    );
    expect(fRes["face-box"].inside).toBe(true);

    // 2. apple-vision-17 pose wrists live at indices 6 and 7 (NOT 9 and 10, which are hips/root)
    const av17Lms = Array.from({ length: 17 }, () => ({ x: 0.05, y: 0.05, z: 0 }));
    av17Lms[6] = { x: 0.5, y: 0.5, z: 0 }; // leftWrist
    const poseZones: SpatialZoneDefinition[] = [
      { id: "wrist-box", label: "Wrist Box", kind: "polygon-2d", points: box, targets: ["pose-wrist"] },
    ];
    const pRes = evaluator.evaluate(
      poseZones,
      makeFrame({
        timestampMs: 250,
        pose: { rigFormat: "apple-vision-17", score: 0.9, landmarks: av17Lms },
      }),
      0.03,
    );
    expect(pRes["wrist-box"].inside).toBe(true);

    // 3. Duplicate untracked objects with the same label never trigger phantom same-frame tripwire crossings
    const lineZones: SpatialZoneDefinition[] = [
      {
        id: "dup-line",
        label: "Dup Line",
        kind: "line-2d",
        a: { x: 0.5, y: 0.1 },
        b: { x: 0.5, y: 0.9 },
        direction: "both",
        targets: ["object"],
        cooldownMs: 200,
      },
    ];
    const twoCupsFrame = makeFrame({
      timestampMs: 300,
      objects: [
        { trackId: "", label: "cup", score: 0.9, bbox: { x: 0.2, y: 0.45, w: 0.1, h: 0.1 } },
        { trackId: "", label: "cup", score: 0.88, bbox: { x: 0.7, y: 0.45, w: 0.1, h: 0.1 } },
      ],
    });
    const d1 = evaluator.evaluate(lineZones, twoCupsFrame, 0.03);
    const d2 = evaluator.evaluate(lineZones, { ...twoCupsFrame, timestampMs: 350 }, 0.03);
    expect(d1["dup-line"].crossCount).toBe(0);
    expect(d2["dup-line"].crossCount).toBe(0);

    // 4. Local-centered MediaPipe hand worldLandmarks fall back to approxWorldFromNorm2D on calibrated walls
    const graph = createDefaultCoordinateGraph("rig-1");
    const wallZone: SpatialZoneDefinition[] = [
      {
        id: "wall-slab",
        label: "Wall Slab",
        kind: "surface-3d",
        surfaceId: "wall-main",
        minDistM: 0,
        maxDistM: 0.3,
        targets: ["hand-index"],
      },
    ];
    const localWorldHand = makeHandAt(0.5, 0.5, { x: 0.01, y: -0.02, z: 0.01 });
    const sRes = evaluator.evaluate(
      wallZone,
      makeFrame({
        timestampMs: 400,
        hands: [localWorldHand],
        depth: {
          width: 4,
          height: 4,
          gridBase64: "",
          mode: "metric",
          subjectDepthNorm: 0.6,
          subjectDepthM: 2.05,
        },
      }),
      0.03,
      graph,
    );
    // Camera is at z=2.2m, subjectDepthM=2.05m -> hand world z = 2.2 - 2.05 = 0.15m in front of wall (inside [0, 0.3])
    expect(sRes["wall-slab"].inside).toBe(true);
  });
});
