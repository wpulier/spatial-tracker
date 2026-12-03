import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createEmptySpatialFrame, DEFAULT_LAYERS } from "../../protocol";
import { biometricsBadgeOverlayPlugin } from "./biometrics-badge-overlay";
import { customCategoryOverlayPlugin } from "./custom-category-overlay";
import { geometryOverlayPlugin } from "./geometry-overlay";
import { gestureConnectionOverlayPlugin } from "./gesture-connection-overlay";
import { groundingPinsOverlayPlugin } from "./grounding-pins-overlay";
import { computeCoverRect, resolveCoverRect } from "./heatmap-helpers";
import { objectsSemanticsOverlayPlugin } from "./objects-semantics-overlay";
import { opticsSaliencyOverlayPlugin } from "./optics-saliency-overlay";
import { pointTrackOverlayPlugin } from "./point-track-overlay";
import { wildlifeDocsOverlayPlugin } from "./wildlife-docs-overlay";

function makeRecordingCtx() {
  const arcs: Array<{ x: number; y: number; r: number }> = [];
  const moves: Array<{ x: number; y: number }> = [];
  const lines: Array<{ x: number; y: number }> = [];
  const strokeRects: Array<{ x: number; y: number; w: number; h: number }> = [];
  const fillRects: Array<{ x: number; y: number; w: number; h: number }> = [];
  const drawImages: Array<{ x: number; y: number; w: number; h: number }> = [];

  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    stroke() {},
    fill() {},
    clip() {},
    setLineDash() {},
    roundRect() {},
    quadraticCurveTo() {},
    fillText() {},
    measureText: () => ({ width: 40 }),
    moveTo(x: number, y: number) {
      moves.push({ x, y });
    },
    lineTo(x: number, y: number) {
      lines.push({ x, y });
    },
    arc(x: number, y: number, r: number) {
      arcs.push({ x, y, r });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      strokeRects.push({ x, y, w, h });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      fillRects.push({ x, y, w, h });
    },
    drawImage(_src: unknown, x: number, y: number, w: number, h: number) {
      drawImages.push({ x, y, w, h });
    },
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    font: "",
    globalAlpha: 1,
    shadowColor: "",
    shadowBlur: 0,
    textAlign: "left",
    textBaseline: "alphabetic",
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high",
  } as unknown as CanvasRenderingContext2D;

  return { ctx, arcs, moves, lines, strokeRects, fillRects, drawImages };
}

function makeOffscreenCanvas(): HTMLCanvasElement {
  const octx = {
    createImageData(w: number, h: number) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData() {},
  };
  return {
    width: 0,
    height: 0,
    getContext: () => octx,
  } as unknown as HTMLCanvasElement;
}

// 16:9 camera (1600x900) inside a taller 1000x900 stage -> horizontal crop: x=-300, y=0, w=1600, h=900
const TALL_STAGE = { width: 1000, height: 900 };
const TALL_COVER = { x: -300, y: 0, width: 1600, height: 900 };

// 16:9 camera (1600x900) inside an ultra-wide 1600x600 stage -> vertical crop: x=0, y=-150, w=1600, h=900
const WIDE_STAGE = { width: 1600, height: 600 };
const WIDE_COVER = { x: 0, y: -150, width: 1600, height: 900 };

describe("coverRect math helpers", () => {
  it("computes exact CSS object-cover draw rectangles for tall, wide, matching, and zero-dim sources", () => {
    expect(computeCoverRect(1000, 900, 1600, 900)).toEqual(TALL_COVER);
    expect(computeCoverRect(1600, 600, 1600, 900)).toEqual(WIDE_COVER);
    expect(computeCoverRect(1280, 720, 1920, 1080)).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
    expect(computeCoverRect(1000, 900, 0, 0)).toEqual({ x: 0, y: 0, width: 1000, height: 900 });
    expect(resolveCoverRect(undefined, 800, 600)).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    expect(resolveCoverRect(TALL_COVER, 1000, 900)).toEqual(TALL_COVER);
  });
});

describe("all camera-space overlays project through coverRect", () => {
  it("objectsSemanticsOverlayPlugin projects object boxes, fiducial corners, and OCR quads into coverRect", () => {
    const frame = createEmptySpatialFrame("webcam");
    frame.objects = [
      {
        trackId: "obj-1",
        label: "ball",
        score: 0.94,
        bbox: { x: 0.25, y: 0.5, w: 0.1, h: 0.2 },
      },
    ];
    frame.semantics = {
      updatedAtMs: 1,
      fiducials: [
        {
          family: "tag36h11",
          id: 7,
          center: { x: 0.5, y: 0.5 },
          corners: [
            { x: 0.25, y: 0.25 },
            { x: 0.75, y: 0.25 },
            { x: 0.75, y: 0.75 },
            { x: 0.25, y: 0.75 },
          ],
        },
      ],
      ocrBlocks: [
        {
          text: "HI",
          confidence: 0.99,
          bbox: { x: 0.5, y: 0.5, w: 0.2, h: 0.1 },
          quad: [
            { x: 0.5, y: 0.5 },
            { x: 0.75, y: 0.5 },
            { x: 0.75, y: 0.6 },
            { x: 0.5, y: 0.6 },
          ],
        },
      ],
    };

    const { ctx, strokeRects, moves, lines } = makeRecordingCtx();
    objectsSemanticsOverlayPlugin.draw({
      ctx,
      offscreen: makeOffscreenCanvas(),
      frame,
      layers: { ...DEFAULT_LAYERS, objects: true, fiducials: true, ocr: true },
      ...TALL_STAGE,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect: TALL_COVER,
    });

    // Object bbox (0.25, 0.5, 0.1, 0.2) -> x = -300 + 400 = 100, y = 450, w = 160, h = 180
    expect(strokeRects).toContainEqual({ x: 100, y: 450, w: 160, h: 180 });
    // Fiducial corner (0.25, 0.25) -> x = 100, y = 225; (0.75, 0.25) -> x = 900, y = 225
    expect(moves).toContainEqual({ x: 100, y: 225 });
    expect(lines).toContainEqual({ x: 900, y: 225 });
    // OCR quad (0.75, 0.5) -> x = 900, y = 450
    expect(lines).toContainEqual({ x: 900, y: 450 });
  });

  it("pointTrackOverlayPlugin projects trail, bbox, and pin crosshair into coverRect", () => {
    const frame = createEmptySpatialFrame("webcam");
    frame.pointTrack = {
      active: true,
      seedPoint: { x: 0.25, y: 0.5 },
      bbox: { x: 0.25, y: 0.5, w: 0.1, h: 0.2 },
      confidence: 0.95,
      trail: [
        { x: 0.25, y: 0.25 },
        { x: 0.75, y: 0.5 },
      ],
    };

    const { ctx, moves, lines, strokeRects, arcs } = makeRecordingCtx();
    pointTrackOverlayPlugin.draw({
      ctx,
      offscreen: makeOffscreenCanvas(),
      frame,
      layers: { ...DEFAULT_LAYERS, pointTrack: true },
      ...TALL_STAGE,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect: TALL_COVER,
    });

    expect(moves).toContainEqual({ x: 100, y: 225 });
    expect(lines).toContainEqual({ x: 900, y: 450 });
    expect(strokeRects).toContainEqual({ x: 100, y: 450, w: 160, h: 180 });
    // Center of bbox: (100 + 80, 450 + 90) = (180, 540)
    expect(arcs.some((a) => Math.abs(a.x - 180) < 0.01 && Math.abs(a.y - 540) < 0.01)).toBe(true);
  });

  it("groundingPinsOverlayPlugin projects grounding boxes and point pins into coverRect", () => {
    const frame = createEmptySpatialFrame("webcam");
    frame.grounding = {
      prompt: "target",
      boxes: [{ x: 0.25, y: 0.5, w: 0.1, h: 0.1, label: "cup", score: 0.9 }],
      points: [{ x: 0.75, y: 0.25, label: "handle" }],
    };

    const { ctx, strokeRects, arcs } = makeRecordingCtx();
    groundingPinsOverlayPlugin.draw({
      ctx,
      offscreen: makeOffscreenCanvas(),
      frame,
      layers: { ...DEFAULT_LAYERS, grounding: true },
      ...TALL_STAGE,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect: TALL_COVER,
    });

    expect(strokeRects).toContainEqual({ x: 100, y: 450, w: 160, h: 90 });
    expect(arcs.some((a) => Math.abs(a.x - 900) < 0.01 && Math.abs(a.y - 225) < 0.01)).toBe(true);
  });

  it("opticsSaliencyOverlayPlugin draws saliency heatmap and salientBoxes into coverRect", () => {
    const frame = createEmptySpatialFrame("webcam");
    const grid = new Uint8Array(16).fill(200);
    frame.optics = {
      lightDir: { x: 0, y: 1, z: 0 },
      kelvin: 5500,
      sharpness: 0.9,
      smudgeScore: 0.05,
      aestheticsScore: 0.5,
      saliencyGridBase64: Buffer.from(grid).toString("base64"),
      saliencyWidth: 4,
      saliencyHeight: 4,
      salientBoxes: [{ x: 0.25, y: 0.5, w: 0.1, h: 0.2 }],
    };

    const { ctx, drawImages, strokeRects } = makeRecordingCtx();
    opticsSaliencyOverlayPlugin.draw({
      ctx,
      offscreen: makeOffscreenCanvas(),
      frame,
      layers: { ...DEFAULT_LAYERS, saliency: true },
      ...TALL_STAGE,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect: TALL_COVER,
    });

    expect(drawImages).toContainEqual({ x: -300, y: 0, w: 1600, h: 900 });
    expect(strokeRects).toContainEqual({ x: 100, y: 450, w: 160, h: 180 });
  });

  it("wildlifeDocsOverlayPlugin projects documentQuad, animal bbox, and animal joints into coverRect", () => {
    const frame = createEmptySpatialFrame("webcam");
    frame.wildlifeDocs = {
      documentQuad: [
        { x: 0.25, y: 0.25 },
        { x: 0.75, y: 0.25 },
        { x: 0.75, y: 0.75 },
        { x: 0.25, y: 0.75 },
      ],
      animals: [
        {
          species: "dog",
          score: 0.92,
          bbox: { x: 0.25, y: 0.5, w: 0.1, h: 0.2 },
          joints: [{ name: "nose", x: 0.75, y: 0.5, confidence: 0.95 }],
        },
      ],
    };

    const { ctx, moves, strokeRects, arcs } = makeRecordingCtx();
    wildlifeDocsOverlayPlugin.draw({
      ctx,
      offscreen: makeOffscreenCanvas(),
      frame,
      layers: { ...DEFAULT_LAYERS, wildlifeDocs: true },
      ...TALL_STAGE,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect: TALL_COVER,
    });

    expect(moves).toContainEqual({ x: 100, y: 225 });
    expect(strokeRects).toContainEqual({ x: 100, y: 450, w: 160, h: 180 });
    expect(arcs.some((a) => Math.abs(a.x - 900) < 0.01 && Math.abs(a.y - 450) < 0.01)).toBe(true);
  });

  it("geometryOverlayPlugin projects line segments and 3D horizon into coverRect", () => {
    const frame = createEmptySpatialFrame("webcam");
    frame.lines = [{ x1: 0.25, y1: 0.5, x2: 0.75, y2: 0.5, strength: 0.9, angleDeg: 0 }];
    frame.calibration3d = {
      fxNorm: 1,
      fyNorm: 1,
      rollDeg: 0,
      pitchDeg: 0,
      gravityVec: { x: 0, y: -1, z: 0 },
      horizonYNorm: 0.5,
    };

    // Vertical crop: coverRect y=-150, h=900 -> y=0.5 maps to -150 + 450 = 300;
    // test with horizonYNorm=0.25 so coverRect differs from viewport: -150 + 0.25*900 = 75 (NOT 0.25*600 = 150!)
    frame.calibration3d.horizonYNorm = 0.25;
    const { ctx, moves, lines } = makeRecordingCtx();
    geometryOverlayPlugin.draw({
      ctx,
      offscreen: makeOffscreenCanvas(),
      frame,
      layers: { ...DEFAULT_LAYERS, lines: true, horizon3d: true },
      ...WIDE_STAGE,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect: WIDE_COVER,
    });

    // Line (0.25, 0.5) -> (400, 300) and (0.75, 0.5) -> (1200, 300)
    expect(moves).toContainEqual({ x: 400, y: 300 });
    expect(lines).toContainEqual({ x: 1200, y: 300 });
    // Horizon at rollDeg=0, horizonYNorm=0.25 -> y = 75 (NOT 150!)
    expect(moves.some((m) => Math.abs(m.y - 75) < 0.01)).toBe(true);
    expect(lines.some((l) => Math.abs(l.y - 75) < 0.01)).toBe(true);
  });

  it("customCategoryOverlayPlugin projects boxes/points into coverRect while keeping scalar HUD in viewport", () => {
    const frame = createEmptySpatialFrame("webcam");
    frame.customOutputs = {
      "ball-tracker": {
        label: "Speed",
        scalar: 42,
        scalarUnit: "mph",
        boxes: [{ x: 0.25, y: 0.5, w: 0.1, h: 0.2, label: "ball" }],
        points: [{ x: 0.75, y: 0.25, label: "apex" }],
      },
    };

    const { ctx, strokeRects, fillRects, arcs } = makeRecordingCtx();
    customCategoryOverlayPlugin.draw({
      ctx,
      offscreen: makeOffscreenCanvas(),
      frame,
      layers: DEFAULT_LAYERS,
      ...TALL_STAGE,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect: TALL_COVER,
    });

    expect(strokeRects).toContainEqual({ x: 100, y: 450, w: 160, h: 180 });
    expect(arcs.some((a) => Math.abs(a.x - 900) < 0.01 && Math.abs(a.y - 225) < 0.01)).toBe(true);
    // Scalar HUD stays pinned to viewport top-left x=10 (NOT coverRect.x = -300)
    expect(fillRects.some((r) => r.x === 10 && r.y === 12)).toBe(true);
  });

  it("biometricsBadgeOverlayPlugin projects forehead roiBox into coverRect", () => {
    const frame = createEmptySpatialFrame("webcam");
    frame.biometrics = {
      bpm: 72,
      hrvMs: 44,
      breathingRpm: 14,
      snr: 12,
      waveform: [0.5],
      roiBox: { x: 0.25, y: 0.25, w: 0.1, h: 0.1 },
      ready: true,
    };

    const { ctx, strokeRects } = makeRecordingCtx();
    biometricsBadgeOverlayPlugin.draw({
      ctx,
      offscreen: makeOffscreenCanvas(),
      frame,
      layers: DEFAULT_LAYERS,
      ...TALL_STAGE,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect: TALL_COVER,
    });

    expect(strokeRects).toContainEqual({ x: 100, y: 225, w: 160, h: 90 });
  });

  it("gestureConnectionOverlayPlugin projects camera-space connections into coverRect and leaves viewport-space in viewport", () => {
    const camFrame = createEmptySpatialFrame("webcam");
    camFrame.controls.connection = {
      channel: "zoom",
      primitiveId: "two-hand-span",
      topology: "span",
      phase: "locked",
      coordSpace: "camera",
      pointA: { x: 0.25, y: 0.5 },
      pointB: { x: 0.75, y: 0.5 },
      label: "ZOOM",
    };

    const camRec = makeRecordingCtx();
    gestureConnectionOverlayPlugin.draw({
      ctx: camRec.ctx,
      offscreen: makeOffscreenCanvas(),
      frame: camFrame,
      layers: DEFAULT_LAYERS,
      ...TALL_STAGE,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect: TALL_COVER,
    });

    // Camera-space endpoints (0.25, 0.5) -> (100, 450) and (0.75, 0.5) -> (900, 450)
    expect(camRec.arcs.some((a) => Math.abs(a.x - 100) < 0.01 && Math.abs(a.y - 450) < 0.01)).toBe(true);
    expect(camRec.arcs.some((a) => Math.abs(a.x - 900) < 0.01 && Math.abs(a.y - 450) < 0.01)).toBe(true);

    const vpFrame = createEmptySpatialFrame("webcam");
    vpFrame.controls.connection = {
      channel: "select",
      primitiveId: "pinch-down",
      topology: "point",
      phase: "locked",
      coordSpace: "viewport",
      pointA: { x: 0.25, y: 0.5 },
      label: "SELECT",
    };

    const vpRec = makeRecordingCtx();
    gestureConnectionOverlayPlugin.draw({
      ctx: vpRec.ctx,
      offscreen: makeOffscreenCanvas(),
      frame: vpFrame,
      layers: DEFAULT_LAYERS,
      ...TALL_STAGE,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect: TALL_COVER,
    });

    // Viewport-space point (0.25, 0.5) stays at 0.25 * 1000 = 250, 0.5 * 900 = 450
    expect(vpRec.arcs.some((a) => Math.abs(a.x - 250) < 0.01 && Math.abs(a.y - 450) < 0.01)).toBe(true);
  });

  it("guardrail: every camera-space overlay plugin file in src/react/overlays/ consumes coverRect", () => {
    const overlaysDir = path.resolve(__dirname);
    const viewportOnlyFiles = new Set(["reticle-wipe-overlay.ts"]);
    const overlayFiles = fs
      .readdirSync(overlaysDir)
      .filter((f) => f.endsWith("-overlay.ts") && !viewportOnlyFiles.has(f));

    expect(overlayFiles.length).toBeGreaterThanOrEqual(12);
    for (const file of overlayFiles) {
      const src = fs.readFileSync(path.join(overlaysDir, file), "utf8");
      expect(src, `${file} must project camera-space coords through coverRect`).toContain("coverRect");
    }
  });
});
