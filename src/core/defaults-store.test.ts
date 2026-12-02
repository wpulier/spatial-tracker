import { describe, expect, it } from "vitest";
import {
  BUILTIN_STACKS,
  createFactoryDefaultsState,
  deleteCustomStack,
  exportStackRecipe,
  getStackGroupId,
  normalizeLoadedDefaults,
  resolveModelForStack,
  resolveStackRuntime,
  saveSessionAsNewStack,
  setActiveConsumerStack,
  setCategoryDefault,
  setModelParams,
  setStackActionBinding,
  setStackActionShapers,
  setStackModelOverride,
  STACK_GROUPS,
  updateStackFromSession,
} from "./defaults-store";
import {
  clearSandboxCategories,
  computeSessionDirtyDiff,
  createInitialLabSession,
  enterSandboxSession,
  enterSoloGymSession,
  enterStackGymSession,
  flipSessionGesture,
  handoffSandboxToGymSession,
  resolveSoloScenarioBindingOps,
  soloSandboxCategory,
  switchSessionModel,
  toggleSessionCategory,
  updateSessionActionShapers,
  updateSessionModelParams,
} from "./session-store";
import { findNativeModelsForDimension, getModelDimensionSupport } from "./dimensions";
import { ZOOM_CURVE_PRESETS } from "./serving-controls";
import { MANIFEST_BACKEND_MODELS, mergeModelCatalog } from "./registry";
import type { RouterEngineDescriptor } from "../protocol";

describe("3-Tier Defaults Store & Non-Destructive Session Lifecycle", () => {
  it("inherits Tier-1 Category Defaults across stacks unless explicitly overridden", () => {
    let state = createFactoryDefaultsState();
    expect(resolveModelForStack(state, "sky-navigation", "hands")).toEqual({
      modelId: "browser:mediapipe-hands",
      source: "category-default",
    });

    // Upgrading Tier-1 Hands default propagates automatically to ALL inheriting stacks!
    state = setCategoryDefault(state, "hands", "backend:apple-vision-hands");
    expect(resolveModelForStack(state, "sky-navigation", "hands")).toEqual({
      modelId: "backend:apple-vision-hands",
      source: "category-default",
    });
    expect(resolveModelForStack(state, "ar-tabletop", "hands")).toEqual({
      modelId: "backend:apple-vision-hands",
      source: "category-default",
    });

    // Pinning an explicit stack override isolates ONLY that stack!
    state = setStackModelOverride(state, "ar-tabletop", "hands", "browser:mediapipe-hands");
    expect(resolveModelForStack(state, "ar-tabletop", "hands")).toEqual({
      modelId: "browser:mediapipe-hands",
      source: "stack-override",
    });
    expect(resolveModelForStack(state, "sky-navigation", "hands")).toEqual({
      modelId: "backend:apple-vision-hands",
      source: "category-default",
    });

    // Resetting override back to null restores Tier-1 inheritance cleanly
    state = setStackModelOverride(state, "ar-tabletop", "hands", null);
    expect(resolveModelForStack(state, "ar-tabletop", "hands").source).toBe("category-default");
  });

  it("auto-enables multi-category requirements when flipping a stacked gesture binding", () => {
    let state = createFactoryDefaultsState();
    // sky-navigation starts with only ["hands"]
    const before = state.stacks.find((s) => s.id === "sky-navigation")!;
    expect(before.categories).toEqual(["hands"]);

    // Flipping Select -> depth-poke automatically adds "depth" to the stack!
    state = setStackActionBinding(state, "sky-navigation", "select", {
      enabled: true,
      primitiveId: "depth-poke",
    });
    const after = state.stacks.find((s) => s.id === "sky-navigation")!;
    expect(after.categories).toContain("hands");
    expect(after.categories).toContain("depth");
  });

  it("supports creating, updating, activating, exporting, and deleting custom stacked situations", () => {
    let state = createFactoryDefaultsState();
    const { nextState, created } = saveSessionAsNewStack(state, {
      name: "Night Sky + Objects",
      categories: ["hands", "depth", "objects"],
      selectedModels: {
        hands: "browser:mediapipe-hands",
        depth: "browser:depth-anything-webgpu",
        objects: "backend:yolo26",
      },
      actionBindings: BUILTIN_STACKS[0].actionBindings,
    });
    state = nextState;
    expect(created.builtIn).toBe(false);
    expect(created.modelOverrides.depth).toBe("browser:depth-anything-webgpu");
    expect(created.modelOverrides.hands).toBeUndefined(); // matches Tier-1 default -> inherited!

    state = setActiveConsumerStack(state, created.id);
    expect(state.activeConsumerStackId).toBe(created.id);

    const recipe = exportStackRecipe(state, created.id, mergeModelCatalog());
    expect(recipe).toContain("spatial-tracker-stack-recipe");
    expect(recipe).toContain("Night Sky + Objects");
    expect(recipe).toContain("browser:depth-anything-webgpu");

    state = updateStackFromSession(state, created.id, {
      categories: ["hands", "depth"],
      selectedModels: { hands: "browser:mediapipe-hands", depth: "browser:depth-proxy" },
      promotedBenchmarkNote: "Won Stacked A/B/C (94/100)",
    });
    const updated = state.stacks.find((s) => s.id === created.id)!;
    expect(updated.promotedBenchmarkNote).toBe("Won Stacked A/B/C (94/100)");

    state = deleteCustomStack(state, created.id);
    expect(state.stacks.some((s) => s.id === created.id)).toBe(false);
    expect(state.activeConsumerStackId).toBe("sky-navigation");
  });

  it("keeps Lab session previews strictly non-destructive, tracks exact SessionDirtyDiff, and preserves Sandbox -> Gym handoffs", () => {
    const defaults = createFactoryDefaultsState();
    const catalog = mergeModelCatalog();
    let session = createInitialLabSession(defaults, catalog, "consumer");

    // 1. Enter Solo Depth Gym -> isolated ONLY depth, zero dirty diff initially
    session = enterSoloGymSession(session, defaults, "depth");
    expect(session.router.depth.enabled).toBe(true);
    expect(session.router.hands.enabled).toBe(false);
    expect(computeSessionDirtyDiff(session, defaults).isDirty).toBe(false);

    // 2. Switch Depth model in session -> bumps epoch, marks dirty, does NOT mutate defaults!
    const epochBefore = session.categoryEpochs.depth;
    session = switchSessionModel(session, "depth", "browser:depth-anything-webgpu");
    expect(session.categoryEpochs.depth).toBe(epochBefore + 1);
    const diffSolo = computeSessionDirtyDiff(session, defaults);
    expect(diffSolo.isDirty).toBe(true);
    expect(diffSolo.scope).toBe("solo-category");
    expect(diffSolo.changedModels[0]?.testingModelId).toBe("browser:depth-anything-webgpu");
    expect(defaults.categoryDefaults.depth).toBe("browser:depth-proxy"); // untouched!

    // 3. Enter Sandbox, stack Hands + Geometry, leave to Stack Gym, and come back -> Sandbox draft preserved!
    session = enterSandboxSession(session, defaults);
    session = toggleSessionCategory(session, defaults, "geometry", true);
    session = switchSessionModel(session, "geometry", "backend:elsed-lines");
    session = enterStackGymSession(session, defaults, "sky-navigation", catalog);
    expect(session.router.geometry.enabled).toBe(false); // isolated to sky-navigation!

    // Flip gesture in Stack Gym -> auto-enables depth & reports dirty gesture diff
    session = flipSessionGesture(session, defaults, "select", {
      enabled: true,
      primitiveId: "depth-poke",
    });
    expect(session.router.depth.enabled).toBe(true);
    const diffStack = computeSessionDirtyDiff(session, defaults);
    expect(diffStack.isDirty).toBe(true);
    expect(diffStack.changedGestures.some((g) => g.actionId === "select")).toBe(true);

    // Return to Sandbox -> Hands + Geometry (ELSED) draft is still intact!
    session = enterSandboxSession(session, defaults);
    expect(session.router.hands.enabled).toBe(true);
    expect(session.router.geometry.enabled).toBe(true);
    expect(session.router.geometry.primaryEngineId).toBe("backend:elsed-lines");

    // Handoff Sandbox -> Custom Stack Gym carries exact categories + models & stays isolated from /motor!
    session = handoffSandboxToGymSession(session, defaults);
    expect(session.mode).toBe("gym-stack");
    expect(session.activeStackId).toBeNull();
    expect(session.router.hands.enabled).toBe(true);
    expect(session.router.geometry.enabled).toBe(true);
    expect(session.router.geometry.primaryEngineId).toBe("backend:elsed-lines");
    const customGymDiff = computeSessionDirtyDiff(session, defaults);
    expect(customGymDiff.scope).toBe("sandbox-custom");
    expect(customGymDiff.isDirty).toBe(true);

    // Sandbox Solo, All Off & Load Saved Stack seeding
    session = enterSandboxSession(session, defaults, "ar-tabletop", catalog);
    expect(session.mode).toBe("sandbox");
    expect(session.router.hands.enabled).toBe(true);
    expect(session.router.geometry.enabled).toBe(true);
    expect(session.router.depth.enabled).toBe(false);

    session = soloSandboxCategory(session, defaults, "depth");
    expect(session.router.depth.enabled).toBe(true);
    expect(session.router.hands.enabled).toBe(false);
    expect(session.router.geometry.enabled).toBe(false);
    expect(session.sandboxDraft?.categories).toEqual(["depth"]);

    session = clearSandboxCategories(session, defaults);
    expect(Object.values(session.router).some((s) => s.enabled)).toBe(false);
    expect(session.sandboxDraft?.categories).toEqual([]);

    // Consumer runtime always resolves cleanly from defaults without leaking lab state
    const consumerRt = resolveStackRuntime(defaults, defaults.activeConsumerStackId, catalog, {
      consumerClean: true,
      allowOfflineFallback: true,
    });
    expect(consumerRt.stack.id).toBe("sky-navigation");
    expect(consumerRt.router.geometry.enabled).toBe(false);
    expect(consumerRt.layers.depth).toBe(false);
  });

  it("persists modelParams and actionShapers non-destructively across session diff and Defaults promotion", () => {
    let defaults = createFactoryDefaultsState();
    const catalog = mergeModelCatalog();
    expect(defaults.schemaVersion).toBe(4);

    // Tier-1 default modelParams + Tier-2 stack actionShapers resolve into runtime calibration
    defaults = setModelParams(defaults, "backend:yolo26", { imgsz: 640, conf: 0.4 });
    defaults = setStackActionShapers(defaults, "sky-navigation", {
      zoom: { ...ZOOM_CURVE_PRESETS["deep-space"] },
    });
    const resolved = resolveStackRuntime(defaults, "sky-navigation", catalog);
    expect(resolved.calibration.modelParams?.["backend:yolo26"]?.imgsz).toBe(640);
    expect(resolved.calibration.actionShapers?.zoom?.shoulderWidthMult).toBe(300);

    // Ephemeral session tuning sets tuningChanged without mutating defaults
    let session = createInitialLabSession(defaults, catalog, "consumer");
    session = enterStackGymSession(session, defaults, "sky-navigation", catalog);
    expect(computeSessionDirtyDiff(session, defaults).tuningChanged).toBe(false);

    session = updateSessionModelParams(session, "browser:mediapipe-hands", { maxHands: 4 });
    session = updateSessionActionShapers(session, {
      zoom: { ...ZOOM_CURVE_PRESETS.fine },
    });
    const dirty = computeSessionDirtyDiff(session, defaults);
    expect(dirty.isDirty).toBe(true);
    expect(dirty.tuningChanged).toBe(true);
    expect(
      defaults.stacks.find((s) => s.id === "sky-navigation")?.actionShapers?.zoom?.shoulderWidthMult,
    ).toBe(300);
  });

  it("migrates legacy schemaVersion 3 localStorage defaults cleanly to v4 without losing user models or custom stacks", () => {
    const factory = createFactoryDefaultsState();
    const legacyV3 = {
      schemaVersion: 3 as const,
      categoryDefaults: {
        ...factory.categoryDefaults,
        hands: "backend:apple-vision-hands",
        objects: "backend:yolo26",
      },
      modelParams: {
        "backend:yolo26": { imgsz: 640, conf: 0.38 },
      },
      activeConsumerStackId: "sky-navigation",
      stacks: [
        {
          ...factory.stacks.find((s) => s.id === "sky-navigation")!,
          modelOverrides: { hands: "backend:mediapipe-hands" },
          actionBindings: {
            ...factory.stacks.find((s) => s.id === "sky-navigation")!.actionBindings,
            close: { enabled: true, primitiveId: "open-palm-hold" as const },
          },
        },
        {
          ...factory.stacks.find((s) => s.id === "multi-person-room")!,
          actionBindings: {
            ...factory.stacks.find((s) => s.id === "multi-person-room")!.actionBindings,
            select: { enabled: true, primitiveId: "pinch-down" as const },
            pan: { enabled: true, primitiveId: "pinch-drag" as const },
          },
        },
        {
          ...factory.stacks.find((s) => s.id === "hands-free-gaze")!,
          actionBindings: {
            ...factory.stacks.find((s) => s.id === "hands-free-gaze")!.actionBindings,
            zoom: { enabled: true, primitiveId: "walk-depth" as const },
            walkDepth: { enabled: true, primitiveId: "proxemic-scale" as const },
          },
        },
        {
          ...factory.stacks[0],
          id: "custom-user-stack",
          name: "My Custom Studio",
          builtIn: false,
        },
      ],
    };

    const migrated = normalizeLoadedDefaults(legacyV3);
    expect(migrated.schemaVersion).toBe(4);

    // Built-in legacy conflicts are healed automatically
    const sky = migrated.stacks.find((s) => s.id === "sky-navigation")!;
    expect(sky.actionBindings.close.primitiveId).toBe("swipe-away");
    expect(sky.modelOverrides.hands).toBe("backend:mediapipe-hands"); // user pin preserved!

    const room = migrated.stacks.find((s) => s.id === "multi-person-room")!;
    expect(room.actionBindings.select.primitiveId).toBe("pinch-release");

    const gaze = migrated.stacks.find((s) => s.id === "hands-free-gaze")!;
    expect(gaze.actionBindings.walkDepth.enabled).toBe(false);

    // User category defaults, serving params & custom stacks stay 100% intact
    expect(migrated.categoryDefaults.hands).toBe("backend:apple-vision-hands");
    expect(migrated.categoryDefaults.objects).toBe("backend:yolo26");
    expect(migrated.modelParams?.["backend:yolo26"]?.imgsz).toBe(640);
    expect(migrated.stacks.some((s) => s.id === "custom-user-stack")).toBe(true);
  });

  it("assigns every built-in stack to a valid stack group and puts custom stacks in custom", () => {
    const validGroupIds = new Set(STACK_GROUPS.map((g) => g.id));
    for (const s of BUILTIN_STACKS) {
      expect(s.group, `missing group on ${s.id}`).toBeDefined();
      expect(validGroupIds.has(getStackGroupId(s))).toBe(true);
      expect(getStackGroupId(s)).not.toBe("custom");
    }
    const { created } = saveSessionAsNewStack(createFactoryDefaultsState(), {
      name: "My Test Rig",
      categories: ["hands", "face"],
      selectedModels: {},
      actionBindings: BUILTIN_STACKS[0].actionBindings,
    });
    expect(getStackGroupId(created)).toBe("custom");
  });

  it("resolves declarative soloActionBindings cleanly, clears sticky bindings on sibling tabs, and never dirties Solo defaults", () => {
    const defaults = createFactoryDefaultsState();
    const catalog = mergeModelCatalog();
    const origSkyBindings = JSON.stringify(defaults.stacks[0].actionBindings);

    let session = createInitialLabSession(defaults, catalog, "consumer");
    session = enterSoloGymSession(session, defaults, "hands");
    expect(computeSessionDirtyDiff(session, defaults).isDirty).toBe(false);

    // 1. Switch to Pan & Zoom experiment bindings
    const panZoomBindings = {
      aim: { enabled: true, primitiveId: "palm-center" },
      pan: { enabled: true, primitiveId: "pinch-drag" },
      zoom: { enabled: true, primitiveId: "two-hand-pinch" },
      close: { enabled: true, primitiveId: "swipe-away" },
    } as const;
    const opsPanZoom = resolveSoloScenarioBindingOps(session.actionBindings, panZoomBindings);
    expect(opsPanZoom.flips.map((f) => `${f.actionId}:${f.primitiveId}`)).toEqual(
      expect.arrayContaining([
        "aim:palm-center",
        "pan:pinch-drag",
        "zoom:two-hand-pinch",
        "close:swipe-away",
      ]),
    );
    expect(opsPanZoom.disables).toContain("select");

    for (const f of opsPanZoom.flips) {
      session = flipSessionGesture(session, defaults, f.actionId, {
        enabled: true,
        primitiveId: f.primitiveId,
      });
    }
    for (const id of opsPanZoom.disables) {
      session = flipSessionGesture(session, defaults, id, { enabled: false });
    }

    // Idempotent no-op once applied, and NEVER marks Solo dirty or mutates saved defaults!
    expect(resolveSoloScenarioBindingOps(session.actionBindings, panZoomBindings)).toEqual({
      flips: [],
      disables: [],
    });
    expect(computeSessionDirtyDiff(session, defaults).isDirty).toBe(false);
    expect(JSON.stringify(defaults.stacks[0].actionBindings)).toBe(origSkyBindings);

    // 2. Switch to sibling raw-output pill (e.g. Chords & Signs -> soloActionBindings omitted)
    const opsSibling = resolveSoloScenarioBindingOps(session.actionBindings, undefined);
    expect(opsSibling.flips).toEqual([]);
    expect(opsSibling.disables).toEqual(expect.arrayContaining(["aim", "pan", "zoom", "close"]));
    for (const id of opsSibling.disables) {
      session = flipSessionGesture(session, defaults, id, { enabled: false });
    }
    expect(Object.values(session.actionBindings).some((b) => b.enabled)).toBe(false);
    expect(computeSessionDirtyDiff(session, defaults).isDirty).toBe(false);
  });

  it("resolves inheritsSupportFrom inside getModelDimensionSupport with cycle safety for all 8 new Experiment dimensions", () => {
    const liveBackendEngines: RouterEngineDescriptor[] = MANIFEST_BACKEND_MODELS.map((m) => ({
      id: m.id,
      label: m.label,
      shortLabel: m.shortLabel,
      modality: m.category,
      location: "backend",
      runtime: m.runtime as RouterEngineDescriptor["runtime"],
      lane: m.lane as RouterEngineDescriptor["lane"],
      available: true,
      status: "ready",
      statusDetail: "Simulated live :8770",
      notes: "",
      avgLatencyMs: 12,
      dimensionSupport: m.dimensionSupport,
    }));
    const catalog = mergeModelCatalog(liveBackendEngines).map((e) => ({ ...e, available: true }));

    // Inherited support mirrors canonical parent dimensions without duplicating manifest rows
    expect(getModelDimensionSupport("browser:mediapipe-hands", "hands:pan-zoom", catalog)).toBe(
      getModelDimensionSupport("browser:mediapipe-hands", "hands:cursor", catalog),
    );
    expect(getModelDimensionSupport("browser:mediapipe-face", "face:head-steer", catalog)).toBe(
      getModelDimensionSupport("browser:mediapipe-face", "face:head-6dof", catalog),
    );
    expect(getModelDimensionSupport("backend:apple-vision-body3d", "pose:steer-reach", catalog)).toBe(
      getModelDimensionSupport("backend:apple-vision-body3d", "pose:walk-corridor", catalog),
    );
    expect(getModelDimensionSupport("backend:yoloe-26", "objects:show-trigger", catalog)).toBe(
      getModelDimensionSupport("backend:yoloe-26", "objects:detect", catalog),
    );

    // Cycle-guard safety: pre-seeded visited set terminates cleanly instead of recursing infinitely
    expect(
      getModelDimensionSupport(
        "browser:mediapipe-hands",
        "hands:pan-zoom",
        catalog,
        new Set(["hands:cursor"]),
      ),
    ).toBe("derived");

    // findNativeModelsForDimension automatically discovers native live models for all 8 new dimensions
    const newDimensions = [
      "hands:pan-zoom",
      "face:head-steer",
      "pose:steer-reach",
      "depth:push-click",
      "objects:show-trigger",
      "motion:wave-brake",
      "pointTrack:object-slider",
      "affect:yes-no",
    ] as const;
    for (const dimId of newDimensions) {
      const nativeModels = findNativeModelsForDimension(dimId, catalog);
      expect(
        nativeModels.length,
        `Expected >= 1 native model for new Experiment dimension "${dimId}"`,
      ).toBeGreaterThanOrEqual(1);
    }
  });
});
