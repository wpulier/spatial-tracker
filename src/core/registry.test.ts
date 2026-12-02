import { afterEach, describe, expect, it } from "vitest";
import { ALL_MODALITIES, BROWSER_ENGINE_CATALOG, createEmptySpatialFrame } from "../protocol";
import {
  _resetCustomRegistryForTests,
  BUILTIN_CATEGORIES,
  BUILTIN_EXPERIENCE_ACTIONS,
  BUILTIN_GESTURE_PRIMITIVES,
  getAllCategoryIds,
  getCategories,
  getCategory,
  getGesturePrimitive,
  getModelsForCategory,
  mergeModelCatalog,
  registerCategory,
  registerExperienceAction,
  registerGesturePrimitive,
  registerModel,
  resolveActionBindingsTable,
} from "./registry";
import { BUILTIN_STACKS } from "./defaults-store";

describe("PerceptionRegistry — Pluggable Categories, Models & Multi-Category Gestures", () => {
  afterEach(() => {
    _resetCustomRegistryForTests();
  });

  it("declares all 12 built-in categories with valid default models, solo gym IDs, and unique IDs", () => {
    expect(BUILTIN_CATEGORIES.length).toBe(ALL_MODALITIES.length);
    const ids = new Set(BUILTIN_CATEGORIES.map((c) => c.id));
    expect(ids.size).toBe(ALL_MODALITIES.length);
    for (const mod of ALL_MODALITIES) {
      const cat = getCategory(mod);
      expect(cat, `missing category ${mod}`).toBeDefined();
      expect(cat!.defaultModelId).toBeTruthy();
      expect(cat!.soloGymId).toBe(mod === "face" ? "solo-face-head-steer" : `solo-${mod}`);
    }
  });

  it("supports multi-category Gesture Primitives (depth-poke -> hands+depth, gaze-pinch -> face+hands)", () => {
    const depthPoke = getGesturePrimitive("depth-poke");
    expect(depthPoke?.requiredCategories).toEqual(["hands", "depth"]);

    const gazePinch = getGesturePrimitive("gaze-pinch");
    expect(gazePinch?.requiredCategories).toEqual(["face", "hands"]);
    expect(gazePinch?.requiredCapabilities?.face).toContain("iris-gaze");

    const catalog = mergeModelCatalog();
    const table = resolveActionBindingsTable({
      actionBindings: {
        aim: { enabled: true, primitiveId: "palm-center" },
        select: { enabled: true, primitiveId: "depth-poke" },
        pan: { enabled: true, primitiveId: "pinch-drag" },
        zoom: { enabled: true, primitiveId: "two-hand-pinch" },
        grabThrow: { enabled: false, primitiveId: "pinch-grab" },
        close: { enabled: true, primitiveId: "open-palm-hold" },
        walkDepth: { enabled: false, primitiveId: "proxemic-scale" },
      },
      resolveModel: (catId) => ({
        modelId: getCategory(catId)?.defaultModelId ?? "browser:mediapipe-hands",
        source: "category-default",
      }),
      catalog,
    });

    const selectRow = table.find((r) => r.action.id === "select")!;
    expect(selectRow.backingModels.map((b) => b.categoryId)).toEqual(["hands", "depth"]);
    expect(selectRow.conflictWarning).toBeNull();
  });

  it("flags cross-gesture conflicts cleanly (Instant Pinch + Pinch Drag)", () => {
    const catalog = mergeModelCatalog();
    const table = resolveActionBindingsTable({
      actionBindings: {
        aim: { enabled: true, primitiveId: "relaxed-hand" },
        select: { enabled: true, primitiveId: "pinch-down" },
        pan: { enabled: true, primitiveId: "pinch-drag" },
        zoom: { enabled: false, primitiveId: "two-hand-pinch" },
        grabThrow: { enabled: false, primitiveId: "pinch-grab" },
        close: { enabled: false, primitiveId: "open-palm-hold" },
        walkDepth: { enabled: false, primitiveId: "proxemic-scale" },
      },
      resolveModel: (catId) => ({
        modelId: getCategory(catId)?.defaultModelId ?? "browser:mediapipe-hands",
        source: "category-default",
      }),
      catalog,
    });
    const selectRow = table.find((r) => r.action.id === "select")!;
    expect(selectRow.conflictWarning).toContain("conflicts with Pinch Drag");
  });

  it("dynamically registers a brand-new custom category, model, gesture primitive, and experience action", () => {
    registerCategory({
      id: "thermal",
      name: "Thermal Vision",
      shortName: "Thermal",
      group: "custom",
      tagline: "Infrared heat signature hotspots",
      accentClass: "text-rose-300",
      defaultModelId: "external:flir-thermal",
      soloGymId: "solo-custom:thermal",
      visualLayers: [],
      recommendedClip: "room-geometry",
      hasFrameData: (f) => Boolean(f.customOutputs?.thermal),
    });

    registerModel({
      id: "external:flir-thermal",
      modality: "thermal",
      label: "FLIR Thermal Camera",
      shortLabel: "FLIR",
      displayName: "FLIR Thermal",
      runtimeTag: "External",
      runtime: "external",
      location: "external",
      available: true,
      status: "ready",
      statusDetail: "Streaming via POST /api/frame",
      notes: "Custom thermal worker",
    });

    registerGesturePrimitive({
      id: "heat-wave",
      label: "Warm Hand Wave",
      shortLabel: "Heat Wave",
      cue: "Wave warm hand in thermal view",
      signalKind: "trigger",
      requiredCategories: ["hands", "thermal"],
      primaryCategory: "thermal",
    });

    registerExperienceAction({
      id: "mark-hotspot",
      label: "Mark Hotspot",
      shortLabel: "Hotspot",
      acceptsSignalKind: "trigger",
      hint: "Pins a thermal hotspot",
    });

    expect(getAllCategoryIds()).toContain("thermal");
    expect(getCategories().length).toBe(BUILTIN_CATEGORIES.length + 1);
    const catalog = mergeModelCatalog();
    const thermalModels = getModelsForCategory("thermal", catalog);
    expect(thermalModels.map((m) => m.id)).toContain("external:flir-thermal");
    expect(getGesturePrimitive("heat-wave")?.requiredCategories).toEqual(["hands", "thermal"]);

    const frame = createEmptySpatialFrame();
    frame.customOutputs = { thermal: { scalar: 36.7, scalarUnit: "°C" } };
    expect(getCategory("thermal")?.hasFrameData?.(frame)).toBe(true);
  });

  it("ensures every built-in stack references only valid categories and valid gesture primitives", () => {
    const validCats = new Set(BUILTIN_CATEGORIES.map((c) => c.id));
    const validPrims = new Set(BUILTIN_GESTURE_PRIMITIVES.map((p) => p.id));
    const validActions = new Set(BUILTIN_EXPERIENCE_ACTIONS.map((a) => a.id));
    const browserIds = new Set(BROWSER_ENGINE_CATALOG.map((e) => e.id));

    for (const stack of BUILTIN_STACKS) {
      for (const c of stack.categories) {
        expect(validCats.has(c), `invalid category ${c} in stack ${stack.id}`).toBe(true);
      }
      for (const [actId, binding] of Object.entries(stack.actionBindings)) {
        expect(validActions.has(actId), `invalid action ${actId} in stack ${stack.id}`).toBe(true);
        expect(validPrims.has(binding.primitiveId), `invalid primitive ${binding.primitiveId}`).toBe(true);
      }
      for (const mid of Object.values(stack.modelOverrides)) {
        if (mid?.startsWith("browser:")) {
          expect(browserIds.has(mid), `dangling browser model ${mid}`).toBe(true);
        }
      }
    }
  });
});
