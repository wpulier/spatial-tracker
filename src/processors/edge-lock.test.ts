import { describe, expect, it } from "vitest";
import { createEmptySpatialFrame, encodeUint8Base64 } from "../protocol";
import { drawLockedSurfaces } from "../react/overlays/geometry-overlay";
import {
  classifySurfaceKind,
  computeBounceNormal,
  EdgeLockEngine,
  mergeCollinearLines,
  simplifyPolylineRDP,
} from "./edge-lock";

describe("EdgeLockEngine & structural surface pipeline", () => {
  it("stitches collinear fragmented shards into a single continuous ledge", () => {
    const merged = mergeCollinearLines([
      { x1: 0.1, y1: 0.7, x2: 0.35, y2: 0.702, strength: 0.8 },
      { x1: 0.37, y1: 0.701, x2: 0.62, y2: 0.699, strength: 0.9 },
      { x1: 0.64, y1: 0.7, x2: 0.9, y2: 0.701, strength: 0.85 },
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0].x1).toBeCloseTo(0.1, 2);
    expect(merged[0].x2).toBeCloseTo(0.9, 2);
    expect(merged[0].y1).toBeCloseTo(0.7, 2);
  });

  it("enforces temporal consensus hysteresis and EMA stabilizes endpoints", () => {
    const engine = new EdgeLockEngine({ minHits: 3, maskForeground: false });

    // 1-frame transient noise should NEVER promote to a surface
    const noiseFrame = createEmptySpatialFrame("webcam");
    noiseFrame.lines = [{ x1: 0.2, y1: 0.3, x2: 0.7, y2: 0.3, angleDeg: 0, strength: 0.9 }];
    expect(engine.update(noiseFrame).surfaces).toHaveLength(0);

    // Real desk edge repeating across 3 frames promotes cleanly with stable ID
    let stableId = "";
    for (let i = 0; i < 4; i++) {
      const f = createEmptySpatialFrame("webcam");
      const jitter = (i % 2 === 0 ? 1 : -1) * 0.004;
      f.lines = [
        { x1: 0.1, y1: 0.72 + jitter, x2: 0.9, y2: 0.72 - jitter, angleDeg: 0, strength: 0.92 },
      ];
      const st = engine.update(f);
      if (i < 2) {
        expect(st.surfaces).toHaveLength(0);
      } else {
        expect(st.surfaces).toHaveLength(1);
        expect(st.surfaces[0].kind).toBe("ledge");
        expect(st.surfaces[0].normal.y).toBeLessThan(-0.95);
        if (!stableId) stableId = st.surfaces[0].id;
        else expect(st.surfaces[0].id).toBe(stableId);
      }
    }
  });

  it("excludes foreground person segmentation and hand halos from becoming room surfaces", () => {
    const engine = new EdgeLockEngine({ minHits: 1, maskForeground: true });
    // 16x16 segmentation mask: person occupies center columns x in [4..11]
    const mask = new Uint8Array(16 * 16);
    for (let y = 0; y < 16; y++) {
      for (let x = 4; x <= 11; x++) {
        mask[y * 16 + x] = 255;
      }
    }

    const frame = createEmptySpatialFrame("webcam");
    frame.segmentation = {
      width: 16,
      height: 16,
      gridBase64: encodeUint8Base64(mask),
      instanceCount: 1,
      coverage: 0.5,
    };
    frame.lines = [
      // Shirt stripe inside person mask -> rejected!
      { x1: 0.35, y1: 0.4, x2: 0.65, y2: 0.4, angleDeg: 0, strength: 0.95 },
      // Real shelf outside person mask (x in 0.76..0.98) -> kept!
      { x1: 0.76, y1: 0.5, x2: 0.98, y2: 0.5, angleDeg: 0, strength: 0.9 },
    ];

    const st = engine.update(frame);
    expect(st.foregroundMaskedCount).toBe(1);
    expect(st.surfaces).toHaveLength(1);
    expect(st.surfaces[0].points[0].x).toBeGreaterThan(0.7);
  });

  it("scores depth discontinuities and filters flat wall textures when useDepthFilter is enabled", () => {
    // 32x32 depth grid: top half (y < 16) is far wall (40), bottom half (y >= 16) is near desk (220)
    const depth = new Uint8Array(32 * 32);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        depth[y * 32 + x] = y >= 16 ? 220 : 40;
      }
    }

    const engine = new EdgeLockEngine({
      minHits: 1,
      maskForeground: false,
      useDepthFilter: true,
      minDepthContrast: 0.15,
    });
    const frame = createEmptySpatialFrame("webcam");
    frame.depth = {
      width: 32,
      height: 32,
      gridBase64: encodeUint8Base64(depth),
      mode: "relative",
      subjectDepthNorm: 0.86,
    };
    frame.lines = [
      // Painted poster stripe on flat far wall (y=0.2, zero depth contrast) -> filtered out!
      { x1: 0.15, y1: 0.2, x2: 0.85, y2: 0.2, angleDeg: 0, strength: 0.95 },
      // Physical desk ledge at depth jump y=0.5 -> kept with high depthContrast!
      { x1: 0.15, y1: 0.5, x2: 0.85, y2: 0.5, angleDeg: 0, strength: 0.9 },
    ];

    const st = engine.update(frame);
    expect(st.surfaces).toHaveLength(1);
    expect(st.surfaces[0].points[0].y).toBeCloseTo(0.5, 1);
    expect(st.surfaces[0].depthContrast ?? 0).toBeGreaterThan(0.4);
  });

  it("freezes surfaces on lock(), tracks homography drift, and supports manual toggle/add/remove", () => {
    const engine = new EdgeLockEngine({ minHits: 2, maskForeground: false, trackHomography: true });
    for (let i = 0; i < 2; i++) {
      const f = createEmptySpatialFrame("webcam");
      f.lines = [{ x1: 0.2, y1: 0.7, x2: 0.8, y2: 0.7, angleDeg: 0, strength: 0.9 }];
      engine.update(f);
    }

    const locked = engine.lock();
    expect(locked.mode).toBe("locked");
    expect(locked.surfaces).toHaveLength(1);
    expect(locked.surfaces[0].locked).toBe(true);

    // Empty frame with zero lines while locked -> surface stays 100% intact!
    const empty = createEmptySpatialFrame("webcam");
    const held = engine.update(empty);
    expect(held.surfaces).toHaveLength(1);
    expect(held.surfaces[0].points[0].y).toBeCloseTo(0.7, 3);

    // Small camera shift via homographyDelta warps locked surface smoothly
    const shifted = createEmptySpatialFrame("webcam");
    shifted.motionFlow = {
      width: 16,
      height: 9,
      meanVx: 0.02,
      meanVy: -0.03,
      magnitude: 0.036,
      gridCols: 16,
      gridRows: 9,
      vectors: [],
      homographyDelta: { dx: 0.02, dy: -0.03, scale: 1, rotDeg: 0 },
    };
    const warped = engine.update(shifted);
    expect(warped.homographyTracked).toBe(true);
    expect(warped.surfaces[0].points[0].x).toBeCloseTo(0.22, 2);
    expect(warped.surfaces[0].points[0].y).toBeCloseTo(0.67, 2);

    // Repeating the exact same cached motionFlow.homographyDelta object across 60 fps ticks must NOT re-apply!
    const repeated = engine.update(shifted);
    expect(repeated.surfaces[0].points[0].x).toBeCloseTo(0.22, 2);
    expect(repeated.surfaces[0].points[0].y).toBeCloseTo(0.67, 2);

    // Default fixed-camera engine stays bit-for-bit frozen across 30 frames (zero drift!)
    const fixedEngine = new EdgeLockEngine({ minHits: 1, maskForeground: false });
    const seed = createEmptySpatialFrame("webcam");
    seed.lines = [{ x1: 0.2, y1: 0.7, x2: 0.8, y2: 0.7, angleDeg: 0, strength: 0.9 }];
    fixedEngine.update(seed);
    fixedEngine.lock();
    for (let i = 0; i < 30; i++) {
      const f = createEmptySpatialFrame("webcam");
      f.lines = [{ x1: 0.25, y1: 0.72, x2: 0.85, y2: 0.72, angleDeg: 0, strength: 0.9 }];
      f.motionFlow = {
        width: 16,
        height: 9,
        meanVx: 0.03,
        meanVy: -0.02,
        magnitude: 0.04,
        homographyDelta: { dx: 0.03, dy: -0.02, scale: 1, rotDeg: 0 },
      };
      fixedEngine.update(f);
    }
    expect(fixedEngine.getState().surfaces[0].points[0]).toEqual({ x: 0.2, y: 0.7 });

    // Manual surface + toggle + hit-test
    const manual = engine.addManualSurface({ x: 0.1, y: 0.4 }, { x: 0.4, y: 0.55 });
    expect(manual.kind).toBe("ramp");
    expect(engine.getActiveColliders()).toHaveLength(2);
    expect(engine.findNearestSurface({ x: 0.25, y: 0.48 }, 0.03)?.id).toBe(manual.id);

    engine.toggleSurface(manual.id);
    expect(engine.getActiveColliders()).toHaveLength(1);
    engine.removeSurface(manual.id);
    expect(engine.getState().surfaces).toHaveLength(1);
  });

  it("classifies ledges, ramps, walls and projects drawLockedSurfaces through coverRect", () => {
    expect(classifySurfaceKind(5, 0)).toBe("ledge");
    expect(classifySurfaceKind(42, 0)).toBe("ramp");
    expect(classifySurfaceKind(88, 0)).toBe("wall");
    expect(computeBounceNormal({ x: 0.2, y: 0.6 }, { x: 0.8, y: 0.6 }).y).toBeCloseTo(-1, 3);

    const moves: Array<{ x: number; y: number }> = [];
    const lines: Array<{ x: number; y: number }> = [];
    const ctx = {
      save() {},
      restore() {},
      beginPath() {},
      stroke() {},
      fill() {},
      setLineDash() {},
      arc() {},
      moveTo(x: number, y: number) {
        moves.push({ x, y });
      },
      lineTo(x: number, y: number) {
        lines.push({ x, y });
      },
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 1,
      lineCap: "round",
      lineJoin: "round",
      globalAlpha: 1,
    } as unknown as CanvasRenderingContext2D;

    const coverRect = { x: -300, y: 0, width: 1600, height: 900 };
    drawLockedSurfaces(
      ctx,
      [
        {
          id: "surf-1",
          points: [
            { x: 0.25, y: 0.5 },
            { x: 0.75, y: 0.5 },
          ],
          normal: { x: 0, y: -1 },
          angleDeg: 0,
          kind: "ledge",
          lengthNorm: 0.5,
          confidence: 0.95,
          hits: 10,
          locked: true,
        },
      ],
      1000,
      900,
      coverRect,
    );

    // (0.25, 0.5) inside coverRect -> x = -300 + 400 = 100, y = 450
    // (0.75, 0.5) inside coverRect -> x = -300 + 1200 = 900, y = 450
    expect(moves).toContainEqual({ x: 100, y: 450 });
    expect(lines).toContainEqual({ x: 900, y: 450 });
  });

  it("detects crease edges via surface normal angle folds (frame.normals) and simplifies curved contours via RDP", () => {
    // 32x32 normals map: top half faces camera (0, 0, 1) -> RGB(128, 128, 255); bottom half faces up (0, 1, 0) -> RGB(128, 255, 128)
    const rgb = new Uint8Array(32 * 32 * 3);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const off = (y * 32 + x) * 3;
        if (y < 16) {
          rgb[off] = 128;
          rgb[off + 1] = 128;
          rgb[off + 2] = 255;
        } else {
          rgb[off] = 128;
          rgb[off + 1] = 255;
          rgb[off + 2] = 128;
        }
      }
    }

    // Uniform depth (zero occlusion jump) — ONLY the surface normal crease at y=0.5 distinguishes wall from desk!
    const flatDepth = new Uint8Array(32 * 32).fill(140);
    const engine = new EdgeLockEngine({
      minHits: 1,
      maskForeground: false,
      useDepthFilter: true,
      minDepthContrast: 0.1,
      minNormalFoldDeg: 25,
      defaultLedgesOneWay: true,
    });
    const frame = createEmptySpatialFrame("webcam");
    frame.depth = {
      width: 32,
      height: 32,
      gridBase64: encodeUint8Base64(flatDepth),
      mode: "relative",
      subjectDepthNorm: 0.55,
    };
    frame.normals = {
      width: 32,
      height: 32,
      rgbBase64: encodeUint8Base64(rgb),
    };
    frame.lines = [
      // Flat wall stripe at y=0.2 (0 deg normal fold, 0 depth jump) -> rejected!
      { x1: 0.15, y1: 0.2, x2: 0.85, y2: 0.2, angleDeg: 0, strength: 0.9 },
      // Real 90-deg wall-to-desk crease at y=0.5 -> kept!
      { x1: 0.15, y1: 0.5, x2: 0.85, y2: 0.5, angleDeg: 0, strength: 0.9 },
    ];

    const st = engine.update(frame);
    expect(st.surfaces).toHaveLength(1);
    expect(st.surfaces[0].normalFoldDeg ?? 0).toBeGreaterThan(60);
    expect(st.surfaces[0].oneWay).toBe(true);
    engine.toggleOneWay(st.surfaces[0].id);
    expect(engine.getState().surfaces[0].oneWay).toBe(false);

    // RDP simplification preserves curved bowl arc while pruning dense collinear points
    const denseArc = [
      { x: 0.1, y: 0.4 },
      { x: 0.2, y: 0.402 },
      { x: 0.3, y: 0.403 },
      { x: 0.5, y: 0.55 },
      { x: 0.7, y: 0.402 },
      { x: 0.8, y: 0.401 },
      { x: 0.9, y: 0.4 },
    ];
    const simplified = simplifyPolylineRDP(denseArc, 0.015);
    expect(simplified.length).toBeLessThan(denseArc.length);
    expect(simplified.length).toBeGreaterThanOrEqual(3);
  });
});
