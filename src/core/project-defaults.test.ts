import { describe, expect, it } from "vitest";
import { manifestFromDefaults, type ProjectDefaultsFile } from "./project-defaults";
import { manifestToProjectRecord } from "./projects-store";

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
});
