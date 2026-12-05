import { describe, expect, it } from "vitest";
import { createFactoryDefaultsState, setCategoryDefault } from "./defaults-store";
import {
  computeProjectDefaultsHash,
  manifestFromDefaults,
  projectRecordToDefaultsFile,
  type ProjectDefaultsFile,
} from "./project-defaults";
import {
  analyzeProjectPortability,
  getBrowserModelsForCategory,
  resolveWebProductionModel,
} from "./project-portability";
import {
  manifestToProjectRecord,
  resolveProjectRuntime,
  setProjectProductionModelPure,
} from "./projects-store";

describe("Project Portability Analyzer & Standalone Web Production Models", () => {
  it("classifies all 5 portability states across local vs. standalone web categories", () => {
    let defaults = createFactoryDefaultsState();
    defaults = setCategoryDefault(defaults, "hands", "backend:apple-vision-hands");
    defaults = setCategoryDefault(defaults, "pose", "backend:rtmw3d");
    defaults = setCategoryDefault(defaults, "face", "browser:mediapipe-facemesh");
    defaults = setCategoryDefault(defaults, "objects", "backend:yoloe-26s");
    defaults = setCategoryDefault(defaults, "motion", "backend:raft-optical-flow");

    const defaultsFile: ProjectDefaultsFile = {
      schemaVersion: "1.0",
      id: "portability-test",
      projectId: "portability-test",
      categories: ["hands", "pose", "face", "objects", "motion"],
      modelOverrides: {
        hands: "backend:apple-vision-hands",
        pose: "backend:rtmw3d",
        face: "browser:mediapipe-facemesh",
        objects: "backend:yoloe-26s",
        motion: "backend:raft-optical-flow",
      },
      productionModels: {
        hands: "browser:mediapipe-hands",
        objects: null,
      },
    };

    const report = analyzeProjectPortability(defaultsFile, defaults);
    const byCat = Object.fromEntries(report.categories.map((c) => [c.category, c]));

    expect(byCat.face.status).toBe("web-ready");
    expect(byCat.face.webModelId).toBe("browser:mediapipe-facemesh");

    expect(byCat.hands.status).toBe("production-pinned");
    expect(byCat.hands.webModelId).toBe("browser:mediapipe-hands");

    expect(byCat.pose.status).toBe("browser-fallback");
    expect(byCat.pose.webModelId).toMatch(/^browser:/);

    expect(byCat.objects.status).toBe("web-disabled");
    expect(byCat.objects.webModelId).toBeNull();

    // Motion has no browser engine and wasn't explicitly disabled -> hub-only blocker
    expect(byCat.motion.status).toBe("hub-only-no-browser");
    expect(byCat.motion.webModelId).toBeNull();
    expect(report.hubOnlyCount).toBe(1);
    expect(report.readyForWebDeploy).toBe(false);
    expect(report.webReadyCount).toBe(2);
    expect(report.fallbackCount).toBe(1);
    expect(report.disabledOnWebCount).toBe(1);
    expect(report.warnings.length).toBeGreaterThan(0);

    // Explicitly disabling motion on web makes the project deploy-ready
    const deployReady = analyzeProjectPortability(
      { ...defaultsFile, productionModels: { ...defaultsFile.productionModels, motion: null } },
      defaults,
    );
    expect(deployReady.hubOnlyCount).toBe(0);
    expect(deployReady.readyForWebDeploy).toBe(true);
  });

  it("flags invalid non-browser productionModels pins as hub-only warnings", () => {
    const res = resolveWebProductionModel("hands", "backend:apple-vision-hands", {
      hands: "backend:wilor-mini",
    });
    expect(res.status).toBe("hub-only-no-browser");
    expect(res.webModelId).toBeNull();
    expect(res.warning).toContain("non-browser model");
    expect(getBrowserModelsForCategory("hands").some((m) => m.id === "browser:mediapipe-hands")).toBe(
      true,
    );
  });

  it("honors productionModels in resolveProjectRuntime(..., { standalone: true }) while keeping local Hub intact", () => {
    const defaults = createFactoryDefaultsState();
    const defaultsFile: ProjectDefaultsFile = {
      schemaVersion: "1.0",
      id: "dual-runtime-test",
      projectId: "dual-runtime-test",
      categories: ["hands", "pose", "objects"],
      modelOverrides: {
        hands: "backend:apple-vision-hands",
        pose: "backend:rtmw3d",
        objects: "backend:yoloe-26s",
      },
      productionModels: {
        hands: "browser:mediapipe-hands",
        pose: null,
        objects: null,
      },
    };
    const manifest = manifestFromDefaults(defaultsFile, {
      name: "Dual Runtime Test",
      description: "Verifies local Hub vs standalone web runtime resolution",
    });
    const record = manifestToProjectRecord(manifest, null, 1000);

    // Local Hub mode keeps backend models and all 3 categories enabled
    const localRt = resolveProjectRuntime(defaults, record, [], {
      consumerClean: true,
      allowOfflineFallback: false,
      standalone: false,
    });
    expect(localRt.router.hands.enabled).toBe(true);
    expect(localRt.router.hands.primaryEngineId).toBe("backend:apple-vision-hands");
    expect(localRt.router.pose.enabled).toBe(true);
    expect(localRt.router.pose.primaryEngineId).toBe("backend:rtmw3d");
    expect(localRt.router.objects.enabled).toBe(true);

    // Standalone web mode applies productionModels: pins browser hands, disables pose & objects
    const webRt = resolveProjectRuntime(defaults, record, [], {
      consumerClean: true,
      allowOfflineFallback: true,
      standalone: true,
    });
    expect(webRt.router.hands.enabled).toBe(true);
    expect(webRt.router.hands.primaryEngineId).toBe("browser:mediapipe-hands");
    expect(webRt.router.pose.enabled).toBe(false);
    expect(webRt.layers.pose).toBe(false);
    expect(webRt.router.objects.enabled).toBe(false);
    expect(webRt.layers.objects).toBe(false);
  });

  it("mutates productionModels purely and round-trips through projectRecordToDefaultsFile() + deterministic hash", () => {
    const defaults = createFactoryDefaultsState();
    const manifest = manifestFromDefaults(
      {
        schemaVersion: "1.0",
        id: "roundtrip",
        projectId: "roundtrip",
        categories: ["hands", "objects"],
        modelOverrides: { hands: "backend:apple-vision-hands", objects: "backend:yoloe-26s" },
      },
      { name: "Roundtrip", description: "Defaults export test" },
    );
    let record = manifestToProjectRecord(manifest, null, 1000);
    record = setProjectProductionModelPure(record, "hands", "browser:mediapipe-hands", 2000);
    record = setProjectProductionModelPure(record, "objects", null, 2001);

    const exported = projectRecordToDefaultsFile(record, { zoomCurvePreset: "precision" });
    expect(exported.projectId).toBe("roundtrip");
    expect(exported.productionModels).toEqual({
      hands: "browser:mediapipe-hands",
      objects: null,
    });
    expect(exported.zoomCurvePreset).toBe("precision");
    expect(exported.bundledHash).toBe(computeProjectDefaultsHash(exported));

    // Clearing productionModels[objects] back to "__auto__" removes the explicit key
    const cleared = setProjectProductionModelPure(record, "objects", "__auto__", 2002);
    expect(cleared.productionModels).toEqual({ hands: "browser:mediapipe-hands" });
  });

  it("grades promoted custom ONNX detectors with bundleUrl as web-ready and keeps them enabled in standalone mode", () => {
    const defaults = createFactoryDefaultsState();
    const defaultsFile: ProjectDefaultsFile = {
      schemaVersion: "1.0",
      id: "custom-det-app",
      projectId: "custom-det-app",
      categories: ["hands", "objects"],
      modelOverrides: {
        hands: "browser:mediapipe-hands",
        objects: "custom-detector:desk-props",
      },
      modelParamOverrides: {
        "custom-detector:desk-props": {
          bundleUrl: "/tracker-models/desk-props.onnx",
          metaUrl: "/tracker-models/desk-props.meta.json",
          kind: "custom-detector",
          classes: ["mug", "wand"],
          inputSize: 416,
        },
      },
    };
    const report = analyzeProjectPortability(defaultsFile, defaults);
    expect(report.readyForWebDeploy).toBe(true);
    const objRow = report.categories.find((c) => c.category === "objects")!;
    expect(objRow.status).toBe("web-ready");
    expect(objRow.webModelId).toBe("custom-detector:desk-props");

    const manifest = manifestFromDefaults(defaultsFile, { name: "Custom Det", description: "Test" });
    const record = manifestToProjectRecord(manifest, null, 1000);
    const webRt = resolveProjectRuntime(defaults, record, [], {
      consumerClean: true,
      allowOfflineFallback: true,
      standalone: true,
    });
    expect(webRt.router.objects.enabled).toBe(true);
    expect(webRt.router.objects.primaryEngineId).toBe("custom-detector:desk-props");
  });
});
