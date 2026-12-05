import { describe, expect, it } from "vitest";
import { createFactoryDefaultsState } from "./defaults-store";
import {
  computeProjectDefaultsHash,
  manifestFromDefaults,
  type ProjectDefaultsFile,
} from "./project-defaults";
import {
  manifestToProjectRecord,
  resetProjectRecordPure,
  resolveProjectRuntime,
  setProjectModelOverridePure,
} from "./projects-store";
import { mergeModelCatalog } from "./registry";

describe("manifestFromDefaults", () => {
  it("builds a pure-telemetry manifest from a single-home defaults file", () => {
    const defaults: ProjectDefaultsFile = {
      schemaVersion: "1.0",
      id: "motion-lab-defaults",
      projectId: "motion-lab",
      categories: ["hands", "pose"],
      modelOverrides: {
        hands: "backend:apple-vision-hands",
        pose: "backend:apple-vision-body3d",
      },
      modelParamOverrides: {
        hands: { minConfidence: 0.55 },
      },
      actions: [],
      calibrationOverrides: {
        kinematicFilter: "one-euro",
        minCutoffHz: 1.8,
      },
    };

    const manifest = manifestFromDefaults(defaults, {
      name: "Motion Lab",
      description: "Hands + 3D MOCAP workspace",
      launchPath: "/",
      repoPath: "/tmp/motion-lab",
      defaultsPath: "src/tracker-project.defaults.json",
      qaDir: "qa",
      surfaces: ["main"],
    });

    expect(manifest.id).toBe("motion-lab");
    expect(manifest.categories).toEqual(["hands", "pose"]);
    expect(manifest.recommendedModels).toEqual({
      hands: "backend:apple-vision-hands",
      pose: "backend:apple-vision-body3d",
    });
    expect(manifest.actions).toEqual([]);
    expect(manifest.defaultCalibration?.minCutoffHz).toBe(1.8);
    expect(manifest.defaultCalibration?.modelParams).toEqual({
      hands: { minConfidence: 0.55 },
    });
    expect(manifest.repoPath).toBe("/tmp/motion-lab");
    expect(manifest.defaultsPath).toBe("src/tracker-project.defaults.json");
    expect(manifest.qaDir).toBe("qa");
    expect(manifest.surfaces).toEqual(["main"]);

    const record = manifestToProjectRecord(manifest, null, 1000);
    expect(record.repoPath).toBe("/tmp/motion-lab");
    expect(record.defaultsPath).toBe("src/tracker-project.defaults.json");
    expect(record.qaDir).toBe("qa");
    expect(record.surfaces).toEqual(["main"]);
  });

  it("expands zoomCurvePreset and actionBindings cleanly", () => {
    const defaults: ProjectDefaultsFile = {
      schemaVersion: "1.0",
      id: "steer-defaults",
      projectId: "steer-app",
      modelOverrides: {
        hands: "backend:mediapipe-hands",
        depth: "backend:da2-coreml",
      },
      actionBindings: {
        aim: { enabled: true, primitiveId: "palm-center" },
        select: { enabled: true, primitiveId: "depth-poke" },
      },
      zoomCurvePreset: "sky-telescope",
      actionShapers: {
        depthPokeTrigger: 0.12,
        zoom: { deadzoneUnits: 0.04 },
      },
    };

    const manifest = manifestFromDefaults(defaults, {
      name: "Steer App",
      description: "Gesture steering",
    });

    expect(manifest.categories).toEqual(["hands", "depth"]);
    expect(manifest.actions).toEqual(["aim", "select"]);
    expect(manifest.defaultActionShapers?.depthPokeTrigger).toBe(0.12);
    expect(manifest.defaultActionShapers?.zoom?.deadzoneUnits).toBe(0.04);
    expect(manifest.defaultActionShapers?.zoom?.presetId).toBe("sky-telescope");
  });

  it("propagates bundled modelParamOverrides offline into resolveProjectRuntime and supersedes stale caches when bundledHash changes", () => {
    const v1Defaults: ProjectDefaultsFile = {
      schemaVersion: "1.0",
      id: "portable-v1",
      projectId: "portable-app",
      categories: ["hands", "face"],
      modelOverrides: {
        hands: "browser:mediapipe-hands",
        face: "backend:apple-vision-face",
      },
      modelParamOverrides: {
        hands: { minConfidence: 0.62, maxHands: 2 },
        "browser:mediapipe-hands": { delegate: "GPU" },
      },
      actions: [],
    };

    // Hash is deterministic regardless of object key order
    const h1 = computeProjectDefaultsHash(v1Defaults);
    const h1Reordered = computeProjectDefaultsHash({
      actions: [],
      modelParamOverrides: {
        "browser:mediapipe-hands": { delegate: "GPU" },
        hands: { maxHands: 2, minConfidence: 0.62 },
      },
      modelOverrides: {
        face: "backend:apple-vision-face",
        hands: "browser:mediapipe-hands",
      },
      categories: ["hands", "face"],
      projectId: "portable-app",
      id: "portable-v1",
      schemaVersion: "1.0",
    });
    expect(h1).toBe(h1Reordered);

    const manifestV1 = manifestFromDefaults(v1Defaults, {
      name: "Portable App",
      description: "Standalone browser app",
    });
    expect(manifestV1.bundledHash).toBe(h1);
    expect(manifestV1.defaultModelParams).toEqual({
      hands: { minConfidence: 0.62, maxHands: 2 },
      "browser:mediapipe-hands": { delegate: "GPU" },
    });

    const defaultsState = createFactoryDefaultsState();
    const recV1 = manifestToProjectRecord(manifestV1, null, 1000);
    expect(recV1.bundledHash).toBe(h1);
    expect(recV1.modelParamOverrides).toEqual({
      hands: { minConfidence: 0.62, maxHands: 2 },
      "browser:mediapipe-hands": { delegate: "GPU" },
    });

    // Offline runtime resolution preserves bundled modelParamOverrides AND falls back backend:* to browser engines
    const browserCatalog = mergeModelCatalog([], {});
    const resolvedOffline = resolveProjectRuntime(defaultsState, recV1, browserCatalog, {
      consumerClean: true,
      allowOfflineFallback: true,
    });
    expect(resolvedOffline.calibration.modelParams?.hands).toMatchObject({
      minConfidence: 0.62,
      maxHands: 2,
    });
    expect(resolvedOffline.calibration.modelParams?.["browser:mediapipe-hands"]).toMatchObject({
      delegate: "GPU",
    });
    expect(resolvedOffline.router.hands.primaryEngineId).toBe("browser:mediapipe-hands");
    expect(resolvedOffline.router.face.primaryEngineId).toBe("browser:mediapipe-face");

    // Re-registering with the SAME bundledHash preserves local user overrides
    const userTweaked = setProjectModelOverridePure(
      recV1,
      defaultsState,
      "hands",
      "browser:mediapipe-gesture",
      1500,
    );
    const sameHashMerge = manifestToProjectRecord(manifestV1, userTweaked, 2000);
    expect(sameHashMerge.modelOverrides.hands).toBe("browser:mediapipe-gesture");

    // Redeploying with a CHANGED bundledHash replaces stale overrides & drops removed categories cleanly
    const v2Defaults: ProjectDefaultsFile = {
      ...v1Defaults,
      categories: ["hands"],
      modelOverrides: { hands: "browser:mediapipe-hands" },
      modelParamOverrides: { hands: { minConfidence: 0.75 } },
    };
    const manifestV2 = manifestFromDefaults(v2Defaults, {
      name: "Portable App",
      description: "Standalone browser app v2",
    });
    expect(manifestV2.bundledHash).not.toBe(h1);
    const redeployed = manifestToProjectRecord(manifestV2, userTweaked, 3000);
    expect(redeployed.bundledHash).toBe(manifestV2.bundledHash);
    expect(redeployed.categories).toEqual(["hands"]);
    expect(redeployed.modelOverrides.hands).toBe("browser:mediapipe-hands");
    expect(redeployed.modelParamOverrides).toEqual({ hands: { minConfidence: 0.75 } });

    // Resetting restores bundled modelParamOverrides cleanly
    const reset = resetProjectRecordPure(
      { ...redeployed, modelParamOverrides: { hands: { minConfidence: 0.1 } } },
      null,
      4000,
    );
    expect(reset.modelParamOverrides).toEqual({ hands: { minConfidence: 0.75 } });
  });
});
