import { describe, expect, it } from "vitest";
import {
  createEmptySpatialFrame,
  DEFAULT_UX_PROFILE,
  encodeUint8Base64,
  sampleDepthGridAt,
} from "../protocol";
import {
  analyzeProfileConflicts,
  createDarkRoomAudioState,
  createDepthBrushState,
  createFittsRingState,
  createMattingCutoutState,
  createMocapFlowState,
  createMultiPersonLockState,
  createNavMasteryState,
  createObjects6DoFAiState,
  createRoomGeometryFlowState,
  createSunOrbState,
  createTabletopArenaState,
  detectTableEdgeY,
  stepDarkRoomAudio,
  stepDepthBrush,
  stepFittsRing,
  stepMattingCutout,
  stepMocapFlow,
  stepMultiPersonLock,
  stepNavMastery,
  stepObjects6DoFAi,
  stepRoomGeometryFlow,
  stepSunOrb,
  stepTabletopArena,
  VALIDATION_SCENARIOS,
} from "./scenarios-multimodal";

function makeGradientDepthGrid(w = 16, h = 9) {
  const bytes = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Left side far (20), right side near (240)
      bytes[y * w + x] = Math.round(20 + (x / (w - 1)) * 220);
    }
  }
  return {
    width: w,
    height: h,
    gridBase64: encodeUint8Base64(bytes),
    mode: "relative" as const,
    subjectDepthNorm: 0.5,
  };
}

describe("scenarios-multimodal (Depth Brush, Sun Orb, AR Tabletop Physics, ISO 9241-9 & Nav)", () => {
  it("samples live frame.depth.gridBase64 bilinearly and modulates Depth Brush stroke width", () => {
    const depth = makeGradientDepthGrid();
    const farVal = sampleDepthGridAt(depth, 0.05, 0.5, 0)!;
    const nearVal = sampleDepthGridAt(depth, 0.95, 0.5, 0)!;
    expect(nearVal).toBeGreaterThan(0.82);
    expect(farVal).toBeLessThan(0.2);

    const brush = createDepthBrushState();
    const f1 = createEmptySpatialFrame("webcam", true);
    f1.depth = depth;
    f1.controls.pointer = { x: 0.1, y: 0.5, confidence: 0.95 };
    f1.controls.pinchStrength = 0.9;
    f1.controls.gesture = "pinch-tap";
    stepDepthBrush(brush, f1);
    const farWidth = brush.activeStroke![0].widthPx;

    const f2 = createEmptySpatialFrame("webcam", true);
    f2.depth = depth;
    f2.controls.pointer = { x: 0.92, y: 0.5, confidence: 0.95 };
    f2.controls.pinchStrength = 0.9;
    f2.controls.gesture = "pinch-tap";
    stepDepthBrush(brush, f2);
    const nearWidth = brush.activeStroke![1].widthPx;

    expect(brush.depthSource).toBe("dense-depth");
    expect(nearWidth).toBeGreaterThan(farWidth + 12);
  });

  it("fuses hand depth + dense depth in Luminous Sun Orb so closer = larger corona & brighter glow", () => {
    const orb = createSunOrbState();
    const fFar = createEmptySpatialFrame("webcam", true);
    fFar.depth = makeGradientDepthGrid();
    fFar.controls.pointer = { x: 0.08, y: 0.5, confidence: 0.95 };
    for (let i = 0; i < 10; i++) stepSunOrb(orb, fFar);
    const farRadius = orb.coronaRadiusPx;

    const fNear = createEmptySpatialFrame("webcam", true);
    fNear.depth = makeGradientDepthGrid();
    fNear.controls.pointer = { x: 0.92, y: 0.5, confidence: 0.95 };
    for (let i = 0; i < 10; i++) stepSunOrb(orb, fNear);
    expect(orb.coronaRadiusPx).toBeGreaterThan(farRadius + 40);
    expect(orb.brightness).toBeGreaterThan(0.75);
  });

  it("snaps AR tabletop plane to horizontal ELSED/Hough line and supports soft-drop vs ballistic throw", () => {
    const edgeY = detectTableEdgeY([
      { x1: 0.1, y1: 0.2, x2: 0.12, y2: 0.8, angleDeg: 88, strength: 0.9 }, // vertical wall -> ignored
      { x1: 0.08, y1: 0.72, x2: 0.92, y2: 0.73, angleDeg: 1, strength: 0.95 }, // desk edge!
    ]);
    expect(edgeY).toBeCloseTo(0.725, 2);

    const arena = createTabletopArenaState(0.76);
    const cube = arena.objects[0];
    const fGrab = createEmptySpatialFrame("webcam", true);
    fGrab.controls.pointer = { x: cube.x, y: cube.y, confidence: 0.96 };
    fGrab.controls.grabActive = true;
    stepTabletopArena(arena, fGrab, 0.016, true);
    expect(arena.heldObjectId).toBe(cube.id);

    // Carry over Soft-Drop Bin and release softly -> scores soft drop without flinging!
    const fCarry = createEmptySpatialFrame("webcam", true);
    fCarry.controls.pointer = { x: arena.softDropBin.x + 0.08, y: arena.tableY - 0.06, confidence: 0.96 };
    fCarry.controls.grabActive = true;
    stepTabletopArena(arena, fCarry, 0.016, true);

    const fDrop = createEmptySpatialFrame("webcam", true);
    fDrop.controls.pointer = { x: arena.softDropBin.x + 0.08, y: arena.tableY - 0.06, confidence: 0.96 };
    fDrop.controls.grabActive = false;
    fDrop.controls.throwEvent = {
      seq: 1,
      velocity: { x: 0, y: 0 },
      speed: 0.08,
      isThrow: false,
      origin: { x: 0.8, y: 0.7 },
    };
    for (let i = 0; i < 20; i++) stepTabletopArena(arena, fDrop, 0.02, true);
    expect(arena.lastReleaseKind).toBe("soft-drop");
    expect(arena.softDropsScored).toBe(1);
  });

  it("tracks ISO 9241-9 Fitts ring hits & throughput, anchored nav zoom, and static conflict hints", () => {
    const ring = createFittsRingState();
    const t0 = ring.targets[0];
    const f = createEmptySpatialFrame("webcam", true);
    f.timestampMs = 500;
    f.controls.pointer = { x: t0.x, y: t0.y, confidence: 0.95 };
    f.controls.primaryTapSeq = 1;
    stepFittsRing(ring, f);
    expect(ring.hits).toBe(1);
    expect(ring.throughputBitsPerSec).toBeGreaterThan(0.5);

    const nav = createNavMasteryState();
    const fNav = createEmptySpatialFrame("webcam", true);
    fNav.controls.panDelta = { x: 0.2, y: -0.1 };
    fNav.controls.scaleVelocity = 0.8;
    fNav.controls.pointer = { x: 0.65, y: 0.45, confidence: 0.95 };
    fNav.controls.dismissSeq = 1;
    stepNavMastery(nav, fNav, 0.05);
    expect(nav.zoom).toBeGreaterThan(1.04);
    expect(nav.openCards[0].closed).toBe(true);

    const hints = analyzeProfileConflicts({
      ...DEFAULT_UX_PROFILE,
      bindings: { ...DEFAULT_UX_PROFILE.bindings, aim: "index-ray", pan: "pinch-drag" },
    });
    expect(hints.some((h) => h.severity === "caution")).toBe(true);
  });

  it("exposes all 12 scenarios (7 interaction + 5 SOTA perception) and steps the 5 new SOTA playgrounds cleanly", () => {
    expect(VALIDATION_SCENARIOS).toHaveLength(12);
    expect(VALIDATION_SCENARIOS.filter((s) => s.group === "interaction")).toHaveLength(7);
    expect(VALIDATION_SCENARIOS.filter((s) => s.group === "perception")).toHaveLength(5);

    // 1. Multi-Person Lock tracks subjects, bystander waves blocked & lock stability
    const mp = createMultiPersonLockState();
    const fMp = createEmptySpatialFrame("recorded-video", true);
    fMp.primarySubjectId = "subj-1";
    fMp.subjects = [
      {
        trackId: "subj-1",
        accentColor: "#34d399",
        isPrimaryOperator: true,
        operatorScore: 0.94,
        bbox: { x: 0.1, y: 0.1, w: 0.3, h: 0.7 },
        hands: [],
        controls: fMp.controls,
      },
      {
        trackId: "subj-2",
        accentColor: "#f59e0b",
        isPrimaryOperator: false,
        operatorScore: 0.3,
        bbox: { x: 0.6, y: 0.12, w: 0.3, h: 0.7 },
        hands: [],
        controls: { ...fMp.controls, active: true },
      },
    ];
    stepMultiPersonLock(mp, fMp);
    expect(mp.subjectsCount).toBe(2);
    expect(mp.primaryTrackId).toBe("subj-1");
    expect(mp.bystanderWavesBlocked).toBe(1);
    expect(mp.lockStabilityPct).toBe(100);

    // 2. Matting Cutout computes temporal IoU, edge sharpness & coverage from real alpha mask
    const mat = createMattingCutoutState();
    const maskBytes = new Uint8Array(16 * 9);
    for (let y = 2; y < 7; y++) {
      for (let x = 5; x < 11; x++) maskBytes[y * 16 + x] = 240;
    }
    const fMat = createEmptySpatialFrame("webcam", true);
    fMat.segmentation = {
      width: 16,
      height: 9,
      gridBase64: encodeUint8Base64(maskBytes),
      instanceCount: 2,
      coverage: 0.25,
      isAlphaMatte: true,
      engineId: "backend:rvm",
    };
    stepMattingCutout(mat, fMat);
    stepMattingCutout(mat, fMat);
    expect(mat.instanceCount).toBe(2);
    expect(mat.isAlphaMatte).toBe(true);
    expect(mat.maskTemporalIou).toBeGreaterThan(20);
    expect(mat.coveragePct).toBeGreaterThan(15);

    // 3. Objects + 6DoF Fiducials + HOI + OCR + VLM
    const objState = createObjects6DoFAiState();
    const fObj = createEmptySpatialFrame("webcam", true);
    fObj.objects = [
      {
        trackId: "obj-1",
        label: "cup",
        score: 0.92,
        bbox: { x: 0.4, y: 0.5, w: 0.1, h: 0.15 },
        heldBySubjectId: "subj-1",
        pose6DoF: {
          positionM: { x: 0.1, y: 0.0, z: 0.85 },
          rotationQuat: [0, 0, 0, 1],
        },
      },
    ];
    fObj.semantics = {
      updatedAtMs: 1000,
      ocrBlocks: [{ text: "CELESTRON C9.25", confidence: 0.98, bbox: { x: 0.2, y: 0.2, w: 0.2, h: 0.06 } }],
      vlmAnswer: "A person holding a ceramic cup on a desk.",
    };
    stepObjects6DoFAi(objState, fObj);
    expect(objState.objectsCount).toBe(1);
    expect(objState.heldObjectsCount).toBe(1);
    expect(objState.nearestTagMeters).toBeCloseTo(0.86, 2);
    expect(objState.ocrLineCount).toBe(1);
    expect(objState.latestVlmCaption).toContain("ceramic cup");

    // 4. Room Geometry & Optical Flow
    const geo = createRoomGeometryFlowState();
    const fGeo = createEmptySpatialFrame("recorded-video", true);
    fGeo.lines = [
      { x1: 0.05, y1: 0.72, x2: 0.95, y2: 0.73, angleDeg: 1.1, strength: 0.9 },
      { x1: 0.2, y1: 0.1, x2: 0.2, y2: 0.9, angleDeg: 90, strength: 0.85 },
    ];
    fGeo.calibration3d = {
      fxNorm: 0.9,
      fyNorm: 0.98,
      rollDeg: -1.4,
      pitchDeg: 4.2,
      gravityVec: { x: 0, y: -1, z: 0 },
      horizonYNorm: 0.48,
    };
    fGeo.motionFlow = {
      width: 64,
      height: 36,
      gridCols: 4,
      gridRows: 3,
      vectors: [],
      meanVx: 0.03,
      meanVy: 0.04,
      magnitude: 0.05,
    };
    fGeo.trackedPoints = [
      { id: "p1", x: 0.5, y: 0.5, vx: 0.01, vy: 0, occluded: false, confidence: 0.9, trail: [] },
    ];
    stepRoomGeometryFlow(geo, fGeo);
    expect(geo.linesCount).toBe(2);
    expect(geo.rollDeg).toBe(-1.4);
    expect(geo.flowMagnitude).toBeCloseTo(0.05, 3);
    expect(geo.trackedPointsCount).toBe(1);

    // 5. Dark Room Boost + WebAudio VAD + Enhanced Mocap Flow
    const dark = createDarkRoomAudioState();
    const fDark = createEmptySpatialFrame("webcam", true);
    fDark.preprocess = {
      mode: "clahe-gamma",
      meanLuma: 34.2,
      boostApplied: true,
      addedLatencyMs: 1.85,
    };
    fDark.audio = {
      rmsDb: -24.5,
      vadActive: true,
      activeSpeakerTrackId: "subj-1",
      speakerScores: { "subj-1": 0.92 },
    };
    stepDarkRoomAudio(dark, fDark);
    expect(dark.boostApplied).toBe(true);
    expect(dark.vadActive).toBe(true);
    expect(dark.activeSpeakerTrackId).toBe("subj-1");

    const mocap = createMocapFlowState();
    const fMocap = createEmptySpatialFrame("webcam", true);
    fMocap.pose = {
      rigFormat: "mediapipe-33",
      score: 0.95,
      landmarks: Array.from({ length: 33 }, (_, i) => ({
        x: 0.4 + (i % 5) * 0.05,
        y: 0.15 + Math.floor(i / 5) * 0.12,
        z: 0,
        visibility: 0.95,
      })),
    };
    stepMocapFlow(mocap, fMocap, 0.016);
    expect(mocap.hasFeet).toBe(true);
    expect(mocap.multiPersonCount).toBe(1);
  });
});
