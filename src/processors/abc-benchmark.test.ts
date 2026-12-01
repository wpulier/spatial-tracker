import { describe, expect, it } from "vitest";
import { createFactoryDefaultsState } from "../core/defaults-store";
import { mergeModelCatalog, registerCategory, registerModel } from "../core/registry";
import { createEmptySpatialFrame, DEFAULT_TRACKER_CONFIG, encodeUint8Base64 } from "../protocol";
import {
  ABC_SUITES,
  ALL_ABC_SUITE_IDS,
  AbcBenchmarkCollector,
  applyMethodToConfig,
  buildEvaluationScorecardMarkdown,
  buildSandboxStackCompareSuite,
  buildSoloCompareSuite,
  DEFAULT_ABC_METHODS,
  pickAbcWinner,
} from "./abc-benchmark";

describe("A/B/C method benchmarker", () => {
  it("measures lower pointer jitter and higher composite score for smooth trajectories vs noisy raw ones", () => {
    const collector = new AbcBenchmarkCollector();

    for (let i = 0; i < 45; i++) {
      const tMs = 1000 + i * 33.3;
      const baseX = 0.25 + (i / 45) * 0.45;
      const baseY = 0.5 + Math.sin(i * 0.15) * 0.08;

      // Method A: smooth trajectory, low latency
      const frameA = createEmptySpatialFrame("recorded-video", true);
      frameA.timestampMs = tMs;
      frameA.hands = [{ id: "h", handedness: "Right", score: 0.98, landmarks: [], pinchDistance: 0.1, openness: 0.5, palmCenter: { x: baseX, y: baseY }, indexTip: { x: baseX, y: baseY }, scaleNorm: 0.15 }];
      frameA.controls.active = true;
      frameA.controls.pointer = { x: baseX, y: baseY, confidence: 0.98 };
      frameA.activeEngines = { hands: "browser:mediapipe-hands" };
      collector.recordFrame("A", frameA, 5.2);

      // Method B: high-frequency jitter noise + slower latency
      const jitter = (i % 2 === 0 ? 1 : -1) * 0.014;
      const frameB = createEmptySpatialFrame("recorded-video", true);
      frameB.timestampMs = tMs;
      frameB.hands = frameA.hands;
      frameB.controls.active = true;
      frameB.controls.pointer = { x: baseX + jitter, y: baseY - jitter * 0.8, confidence: 0.92 };
      frameB.activeEngines = { hands: "backend:apple-vision-hands" };
      collector.recordFrame("B", frameB, 18.4);
    }

    const snap = collector.snapshot();
    expect(snap.A.frames).toBe(45);
    expect(snap.B.frames).toBe(45);
    expect(snap.A.detectionRatePct).toBe(100);
    expect(snap.A.pointerJitterPx).toBeLessThan(snap.B.pointerJitterPx);
    expect(snap.A.score).toBeGreaterThan(snap.B.score);

    const winner = pickAbcWinner(snap);
    expect(winner?.winnerId).toBe("A");
  });

  it("maps A/B/C method profiles cleanly onto router & calibration config", () => {
    const cfg = applyMethodToConfig(DEFAULT_TRACKER_CONFIG, DEFAULT_ABC_METHODS.C);
    expect(cfg.calibration.minCutoffHz).toBeCloseTo(DEFAULT_ABC_METHODS.C.minCutoffHz);
    expect(cfg.calibration.deadzone).toBeCloseTo(DEFAULT_ABC_METHODS.C.deadzone);
    expect(cfg.router.hands.enabled).toBe(true);
    expect(cfg.router.hands.primaryEngineId).toBe(DEFAULT_ABC_METHODS.C.handEngineId);
  });

  it("evaluates depth temporal flicker and exports a complete Markdown scorecard across all 21 suites", () => {
    expect(ALL_ABC_SUITE_IDS.length).toBe(21);
    const collector = new AbcBenchmarkCollector();
    collector.setSuite("depth");

    for (let i = 0; i < 20; i++) {
      const smoothBytes = new Uint8Array(64 * 36).fill(120 + (i % 2));
      const flickerBytes = new Uint8Array(64 * 36).fill(i % 2 === 0 ? 40 : 210);

      const fSmooth = createEmptySpatialFrame("recorded-video", true);
      fSmooth.timestampMs = 1000 + i * 33;
      fSmooth.depth = {
        width: 64,
        height: 36,
        gridBase64: encodeUint8Base64(smoothBytes),
        mode: "metric",
        subjectDepthNorm: 0.6,
        subjectDepthM: 1.4,
      };
      fSmooth.activeEngines = { depth: "backend:da3-coreml" };
      collector.recordFrame("B", fSmooth, 12);

      const fFlicker = createEmptySpatialFrame("recorded-video", true);
      fFlicker.timestampMs = 1000 + i * 33;
      fFlicker.depth = {
        width: 64,
        height: 36,
        gridBase64: encodeUint8Base64(flickerBytes),
        mode: "relative",
        subjectDepthNorm: 0.5,
      };
      fFlicker.activeEngines = { depth: "browser:depth-proxy" };
      collector.recordFrame("A", fFlicker, 12);
    }

    const snap = collector.snapshot();
    expect(snap.B.domainMetrics?.depthTemporalFlicker).toBeLessThan(
      snap.A.domainMetrics?.depthTemporalFlicker ?? 999,
    );
    expect(snap.B.score).toBeGreaterThan(snap.A.score);

    const md = buildEvaluationScorecardMarkdown({
      suiteId: "depth",
      scenarioLabel: "Room Geometry",
      methods: ABC_SUITES.depth.methods,
      metrics: snap,
    });
    expect(md).toContain("Monocular, Video & Metric 3D Depth");
    expect(md).toContain("Winner");
  });

  it("isolates Solo/Custom Compare runs from Sandbox bleed and builds editable Sandbox Stack suites", () => {
    // 1. Solo Depth isolation disables unrelated Sandbox categories (hands, objects, geometry)
    const noisySandboxCfg = {
      ...DEFAULT_TRACKER_CONFIG,
      router: {
        ...DEFAULT_TRACKER_CONFIG.router,
        hands: { ...DEFAULT_TRACKER_CONFIG.router.hands, enabled: true },
        objects: { ...DEFAULT_TRACKER_CONFIG.router.objects, enabled: true },
        geometry: { ...DEFAULT_TRACKER_CONFIG.router.geometry, enabled: true },
      },
    };
    const isolatedDepth = applyMethodToConfig(noisySandboxCfg, ABC_SUITES.depth.methods.A, undefined, {
      isolate: true,
    });
    expect(isolatedDepth.router.depth.enabled).toBe(true);
    expect(isolatedDepth.router.hands.enabled).toBe(false);
    expect(isolatedDepth.router.objects.enabled).toBe(false);
    expect(isolatedDepth.router.geometry.enabled).toBe(false);

    // 2. Newly registered custom category routes cleanly in Compare without enabling hands
    registerCategory({
      id: "thermal-test",
      name: "Thermal Test",
      shortName: "Thermal",
      group: "custom",
      tagline: "Thermal sensor",
      accentClass: "text-teal-300",
      visualLayers: [],
      defaultModelId: "external:thermal-v1",
      soloGymId: "solo-custom:thermal-test",
      recommendedClip: "viewport-navigation",
      builtIn: false,
    });
    registerModel({
      id: "external:thermal-v1",
      modality: "thermal-test",
      label: "Thermal v1",
      shortLabel: "Thermal v1",
      runtime: "external",
      location: "external",
      available: true,
      status: "ready",
      statusDetail: "Ready",
      tier: "ready",
      lane: "fast-60hz",
      notes: "Custom thermal worker",
    });

    const catalog = mergeModelCatalog();
    const customSuite = buildSoloCompareSuite("thermal-test", catalog);
    const customCfg = applyMethodToConfig(noisySandboxCfg, customSuite.methods.A, undefined, {
      isolate: true,
    });
    expect(customCfg.router["thermal-test"]?.enabled).toBe(true);
    expect(customCfg.router["thermal-test"]?.primaryEngineId).toBe("external:thermal-v1");
    expect(customCfg.router.hands.enabled).toBe(false);

    const collector = new AbcBenchmarkCollector();
    collector.setSuite(customSuite.suiteId, ["thermal-test"]);
    for (let i = 0; i < 12; i++) {
      const f = createEmptySpatialFrame("webcam", true);
      f.timestampMs = 1000 + i * 33;
      f.activeEngines = { "thermal-test": "external:thermal-v1" };
      f.customOutputs = { "thermal-test": { scalar: 36.8, scalarUnit: "C" } };
      collector.recordFrame("A", f, 8);
    }
    const customSnap = collector.snapshot();
    expect(customSnap.A.detectionRatePct).toBe(100);
    expect(customSnap.A.score).toBeGreaterThan(50);

    // 3. Live Sandbox stack comparison preserves exact user categories + models in Slot A
    const sandboxSuite = buildSandboxStackCompareSuite({
      categories: ["hands", "depth", "objects"],
      selectedModels: {
        hands: "browser:mediapipe-hands",
        depth: "browser:depth-anything-webgpu",
        objects: "backend:yolo26",
      },
      defaults: createFactoryDefaultsState(),
      catalog,
    });
    expect(sandboxSuite.targetStackId).toBe("__sandbox__");
    expect(sandboxSuite.methods.A.engines).toEqual({
      hands: "browser:mediapipe-hands",
      depth: "browser:depth-anything-webgpu",
      objects: "backend:yolo26",
    });
  });

  it("scores contenders per target dimension (52/52 ARKit wins face:expressions-52; crisp binocular gaze wins face:eye-gaze)", () => {
    const exprCollector = new AbcBenchmarkCollector();
    exprCollector.setSuite("face", ["face"], "face:expressions-52");

    const all52 = Array.from({ length: 52 }, (_, k) => `m${k}`);
    const proxy10 = all52.slice(0, 10);

    for (let i = 0; i < 12; i++) {
      // Slot A: 52/52 native ARKit blendshapes
      const fA = createEmptySpatialFrame("webcam", true);
      fA.timestampMs = 1000 + i * 33;
      fA.face = {
        center: { x: 0.5, y: 0.45 },
        scaleNorm: 0.3,
        yawDeg: 2,
        pitchDeg: 1,
        rollDeg: 0,
        blendshapes: Object.fromEntries(all52.map((k) => [k, 0.2])),
        supportedBlendshapes: all52,
        expressionSource: "arkit-52",
      };
      exprCollector.recordFrame("A", fA, 11);

      // Slot B: 10/52 proxy model (even if faster!)
      const fB = createEmptySpatialFrame("webcam", true);
      fB.timestampMs = 1000 + i * 33;
      fB.face = {
        center: { x: 0.5, y: 0.45 },
        scaleNorm: 0.3,
        yawDeg: 2,
        pitchDeg: 1,
        rollDeg: 0,
        blendshapes: Object.fromEntries(proxy10.map((k) => [k, 0.2])),
        supportedBlendshapes: proxy10,
        expressionSource: "vision-76",
      };
      exprCollector.recordFrame("B", fB, 5);
    }

    const exprSnap = exprCollector.snapshot();
    expect(exprSnap.A.domainMetrics?.blendshapeCount).toBe(52);
    expect(exprSnap.B.domainMetrics?.blendshapeCount).toBe(10);
    expect(exprSnap.A.score).toBeGreaterThan(exprSnap.B.score + 25);
    const exprWin = pickAbcWinner(exprSnap, "face:expressions-52");
    expect(exprWin?.winnerId).toBe("A");
    expect(exprWin?.reason).toContain("52/52 blendshapes");

    // Now test `face:eye-gaze`: ultra-steady 0-blendshape gaze tracker beats jittery 52-blendshape model!
    const gazeCollector = new AbcBenchmarkCollector();
    gazeCollector.setSuite("face", ["face"], "face:eye-gaze");
    for (let i = 0; i < 12; i++) {
      const fA = createEmptySpatialFrame("webcam", true);
      fA.timestampMs = 1000 + i * 33;
      fA.face = {
        center: { x: 0.5, y: 0.45 },
        scaleNorm: 0.3,
        yawDeg: 0,
        pitchDeg: 0,
        rollDeg: 0,
        gaze: { yawDeg: (i % 2 === 0 ? 1 : -1) * 6, pitchDeg: 0, screenNorm: { x: 0.5, y: 0.5 }, confidence: 0.85 },
        supportedBlendshapes: all52,
      };
      gazeCollector.recordFrame("A", fA, 12);

      const fB = createEmptySpatialFrame("webcam", true);
      fB.timestampMs = 1000 + i * 33;
      fB.face = {
        center: { x: 0.5, y: 0.45 },
        scaleNorm: 0.3,
        yawDeg: 0,
        pitchDeg: 0,
        rollDeg: 0,
        gaze: { yawDeg: 0.1 * (i % 2), pitchDeg: 0, screenNorm: { x: 0.5, y: 0.5 }, confidence: 0.92 },
      };
      gazeCollector.recordFrame("B", fB, 6);
    }
    const gazeSnap = gazeCollector.snapshot();
    expect(gazeSnap.B.score).toBeGreaterThan(gazeSnap.A.score + 15);
    expect(pickAbcWinner(gazeSnap, "face:eye-gaze")?.winnerId).toBe("B");
  });

  it("scores pose:avatar-3d by footSkateMmPerSec and native 6DoF rotation support", () => {
    const collector = new AbcBenchmarkCollector();
    collector.setSuite("pose", ["pose"], "pose:avatar-3d");

    for (let i = 0; i < 15; i++) {
      // Method A: native 6DoF rotations + rock-solid 1.2 mm/s planted feet
      const fA = createEmptySpatialFrame("backend-stream", true);
      fA.timestampMs = 1000 + i * 16.6;
      fA.activeEngines = { pose: "backend:arkit-vmc-body" };
      fA.pose = {
        rigFormat: "arkit-91",
        landmarks: Array.from({ length: 17 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 })),
        score: 0.99,
      };
      fA.avatar = {
        subjectTrackId: "s1",
        sourceRig: "arkit-91",
        engineId: "backend:arkit-vmc-body",
        rootPositionM: { x: 0, y: 0.94, z: 2.0 },
        rootRotationQuat: [0, 0, 0, 1],
        bones: { hips: [0, 0, 0, 1] },
        worldJointsM: {},
        scaleHeightM: 1.75,
        presenceAlpha: 1,
        facingCamera: true,
        turnYawDeg: 0,
        hasNativeRotations: true,
        footLock: {
          left: { locked: true, weight: 1, anchorM: { x: 0.1, y: 0, z: 2 }, contactSpeedMs: 0 },
          right: { locked: true, weight: 1, anchorM: { x: -0.1, y: 0, z: 2 }, contactSpeedMs: 0 },
        },
        footSkateMmPerSec: 1.2,
        stageZone: "inside",
      };
      collector.recordFrame("A", fA, 6);

      // Method B: analytical IK (no native rotations) + severe 48 mm/s foot skating
      const fB = createEmptySpatialFrame("webcam", true);
      fB.timestampMs = 1000 + i * 33.3;
      fB.activeEngines = { pose: "browser:mediapipe-holistic" };
      fB.pose = {
        rigFormat: "mediapipe-33",
        landmarks: Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.9 })),
        score: 0.92,
      };
      fB.avatar = {
        ...fA.avatar,
        sourceRig: "mediapipe-33",
        engineId: "browser:mediapipe-holistic",
        hasNativeRotations: false,
        footSkateMmPerSec: 48.0,
      };
      collector.recordFrame("B", fB, 28);
    }

    const snap = collector.snapshot();
    expect(snap.A.domainMetrics?.hasNativeRotations).toBe(true);
    expect(snap.B.domainMetrics?.hasNativeRotations).toBe(false);
    expect(snap.A.domainMetrics?.footSkateMmPerSec).toBeCloseTo(1.2, 1);
    expect(snap.B.domainMetrics?.footSkateMmPerSec).toBeCloseTo(48.0, 1);
    expect(snap.A.score).toBeGreaterThan(snap.B.score + 20);
    const win = pickAbcWinner(snap, "pose:avatar-3d");
    expect(win?.winnerId).toBe("A");
    expect(win?.reason).toContain("foot skate 1.2 mm/s");
    expect(win?.reason).toContain("native 6DoF quats");
  });
});
