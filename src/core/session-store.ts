/**
 * Ephemeral Lab Session Store & Cross-Tab Handoff Rules for @spatial-tracker/sdk.
 *
 * Strictly separates temporary experimentation in Gym / Sandbox / Compare from
 * persistent Defaults (`defaults-store.ts`) so experimenting NEVER silently
 * corrupts saved Category Defaults, Stacked Situations, or consumer apps!
 */

import {
  ALL_ACTION_CHANNELS,
  ALL_MODALITIES,
  DEFAULT_CALIBRATION,
  DEFAULT_ROUTER_CONFIG,
  type CategoryId,
  type ExperienceActionId,
  type GesturePrimitiveId,
  type RouterConfigMap,
  type RouterEngineDescriptor,
  type SpatialCalibrationConfig,
  type SpatialLayerVisibility,
  type UxProfileConfig,
} from "../protocol";
import {
  buildLayersForCategories,
  DEFAULT_INTERACTION_CONFIG,
  findStack,
  getActiveConsumerStack,
  resolveModelForStack,
  resolveStackRuntime,
  stackToUxProfile,
  type SpatialDefaultsState,
  type StackActionBinding,
  type StackInteractionConfig,
} from "./defaults-store";
import { getAllCategoryIds, getCategory, getGesturePrimitive } from "./registry";
import {
  DEFAULT_ACTION_SHAPERS,
  mergeActionShapers,
  type ActionShapersConfig,
  type ModelParamsMap,
} from "./serving-controls";

export type SessionMode = "gym-solo" | "gym-stack" | "sandbox" | "compare" | "consumer";

export interface SandboxDraftSnapshot {
  categories: CategoryId[];
  selectedModels: Partial<Record<CategoryId, string>>;
  layers: SpatialLayerVisibility;
}

export interface LabSessionState {
  mode: SessionMode;
  /** Active category when mode === "gym-solo" */
  soloCategoryId: CategoryId | null;
  /** Active stack ID when mode === "gym-stack" | "consumer" | "compare" (null for custom sandbox stack) */
  activeStackId: string | null;
  /** Active router config currently driving the runtime pipeline */
  router: RouterConfigMap;
  /** Active overlay layer visibility */
  layers: SpatialLayerVisibility;
  /** Active ephemeral gesture bindings (never mutates Defaults until Save!) */
  actionBindings: Record<string, StackActionBinding>;
  interactionConfig: StackInteractionConfig;
  calibration: SpatialCalibrationConfig;
  /** Preserved free-form Sandbox composition across tab switches */
  sandboxDraft: SandboxDraftSnapshot | null;
  /** Monotonic per-category swap epoch — bumped synchronously on every model switch */
  categoryEpochs: Record<string, number>;
  /** Global monotonic swap counter */
  swapSeq: number;
}

export interface SessionDirtyModelDiff {
  categoryId: CategoryId;
  categoryName: string;
  testingModelId: string;
  defaultModelId: string;
}

export interface SessionDirtyGestureDiff {
  actionId: ExperienceActionId;
  testingEnabled: boolean;
  defaultEnabled: boolean;
  testingPrimitiveId: GesturePrimitiveId;
  defaultPrimitiveId: GesturePrimitiveId;
}

export interface SessionDirtyDiff {
  isDirty: boolean;
  scope: "solo-category" | "stack" | "sandbox-custom";
  targetId: string;
  targetName: string;
  changedModels: SessionDirtyModelDiff[];
  changedGestures: SessionDirtyGestureDiff[];
  categoriesChanged: boolean;
  /** True when serving knobs (`modelParams`) or response curves (`actionShapers`) differ from saved Defaults */
  tuningChanged?: boolean;
}

function buildRouterWithAllCategories(
  defaults: SpatialDefaultsState,
  enabledCats: ReadonlySet<CategoryId>,
  overrides: Partial<Record<CategoryId, string>> = {},
): RouterConfigMap {
  const router: RouterConfigMap = {} as RouterConfigMap;
  const allCats = new Set<CategoryId>([...ALL_MODALITIES, ...getAllCategoryIds(), ...enabledCats]);
  for (const cat of allCats) {
    const baseSlot = DEFAULT_ROUTER_CONFIG[cat as keyof typeof DEFAULT_ROUTER_CONFIG];
    const primary =
      overrides[cat] ??
      defaults.categoryDefaults[cat] ??
      getCategory(cat)?.defaultModelId ??
      baseSlot?.primaryEngineId ??
      "browser:mediapipe-hands";
    router[cat] = {
      enabled: enabledCats.has(cat),
      primaryEngineId: primary,
      fallbackEngineId: baseSlot?.fallbackEngineId ?? null,
      compareEngineId: null,
    };
  }
  return router;
}

function bumpEpochs(
  prev: Record<string, number>,
  cats: Iterable<CategoryId>,
): Record<string, number> {
  const next = { ...prev };
  for (const c of cats) {
    next[c] = (next[c] ?? 0) + 1;
  }
  return next;
}

export function createInitialLabSession(
  defaults: SpatialDefaultsState,
  catalog: readonly RouterEngineDescriptor[] = [],
  initialMode: SessionMode = "consumer",
): LabSessionState {
  const resolved = resolveStackRuntime(defaults, defaults.activeConsumerStackId, catalog, {
    consumerClean: initialMode === "consumer",
    allowOfflineFallback: initialMode === "consumer",
  });
  const epochs: Record<string, number> = {};
  for (const c of getAllCategoryIds()) epochs[c] = 1;
  return {
    mode: initialMode,
    soloCategoryId: null,
    activeStackId: resolved.stack.id,
    router: resolved.router,
    layers: resolved.layers,
    actionBindings: Object.fromEntries(
      Object.entries(resolved.stack.actionBindings).map(([k, v]) => [k, { ...v }]),
    ),
    interactionConfig: { ...resolved.stack.interactionConfig },
    calibration: resolved.calibration,
    sandboxDraft: null,
    categoryEpochs: epochs,
    swapSeq: 1,
  };
}

export function getSessionUxProfile(session: LabSessionState): UxProfileConfig {
  return stackToUxProfile({
    id: session.activeStackId ?? "session-preview",
    name: session.activeStackId ?? "Session Preview",
    tagline: "Active ephemeral session",
    actionBindings: session.actionBindings,
    interactionConfig: session.interactionConfig,
  });
}

export function captureSandboxDraft(session: LabSessionState): SandboxDraftSnapshot {
  const categories: CategoryId[] = [];
  const selectedModels: Partial<Record<CategoryId, string>> = {};
  for (const [cat, slot] of Object.entries(session.router)) {
    if (slot?.enabled) {
      categories.push(cat);
      selectedModels[cat] = slot.primaryEngineId;
    }
  }
  return {
    categories,
    selectedModels,
    layers: { ...session.layers },
  };
}

/**
 * Enters Solo Category Gym: cleanly isolates ONLY `categoryId` loaded with its Tier-1 Default.
 */
export function enterSoloGymSession(
  prev: LabSessionState,
  defaults: SpatialDefaultsState,
  categoryId: CategoryId,
): LabSessionState {
  const nextDraft = prev.mode === "sandbox" ? captureSandboxDraft(prev) : prev.sandboxDraft;
  const enabled = new Set<CategoryId>([categoryId]);
  const router = buildRouterWithAllCategories(defaults, enabled);
  const layers = buildLayersForCategories(enabled);
  const defaultStack = getActiveConsumerStack(defaults);
  const soloBindings: Record<string, StackActionBinding> = Object.fromEntries(
    Object.entries(defaultStack.actionBindings).map(([k, v]) => [k, { ...v }]),
  );
  // In Solo Hands or Solo Face, tune ephemeral actions cleanly for that solo category
  if (categoryId === "hands") {
    soloBindings.aim = { enabled: true, primitiveId: "relaxed-hand" };
    soloBindings.select = { enabled: true, primitiveId: "pinch-down" };
    soloBindings.pan = { enabled: false, primitiveId: "fist-drag" };
    soloBindings.zoom = { enabled: false, primitiveId: "two-hand-pinch" };
    soloBindings.grabThrow = { enabled: false, primitiveId: "pinch-grab" };
    soloBindings.close = { enabled: false, primitiveId: "open-palm-hold" };
    soloBindings.walkDepth = { enabled: false, primitiveId: "proxemic-scale" };
  } else if (categoryId === "face") {
    soloBindings.aim = { enabled: true, primitiveId: "head-steer" };
    soloBindings.select = { enabled: true, primitiveId: "wink" };
    soloBindings.pan = { enabled: false, primitiveId: "fist-drag" };
    soloBindings.zoom = { enabled: false, primitiveId: "two-hand-pinch" };
    soloBindings.grabThrow = { enabled: false, primitiveId: "pinch-grab" };
    soloBindings.close = { enabled: false, primitiveId: "open-palm-hold" };
    soloBindings.walkDepth = { enabled: false, primitiveId: "proxemic-scale" };
  } else if (categoryId === "pose") {
    soloBindings.walkDepth = { enabled: true, primitiveId: "proxemic-scale" };
  }

  return {
    ...prev,
    mode: "gym-solo",
    soloCategoryId: categoryId,
    activeStackId: null,
    router,
    layers,
    actionBindings: soloBindings,
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    calibration: {
      ...prev.calibration,
      darkRoomBoost: categoryId === "preprocess",
      modelParams: defaults.modelParams ? { ...defaults.modelParams } : {},
      actionShapers: mergeActionShapers(
        DEFAULT_ACTION_SHAPERS,
        defaultStack.actionShapers,
      ),
    },
    sandboxDraft: nextDraft,
    categoryEpochs: bumpEpochs(prev.categoryEpochs, Object.keys(router)),
    swapSeq: prev.swapSeq + 1,
  };
}

/**
 * Enters Stacked Situation Gym: loads the Tier-2 Resolved Stack non-destructively.
 */
export function enterStackGymSession(
  prev: LabSessionState,
  defaults: SpatialDefaultsState,
  stackId: string,
  catalog: readonly RouterEngineDescriptor[] = [],
): LabSessionState {
  const nextDraft = prev.mode === "sandbox" ? captureSandboxDraft(prev) : prev.sandboxDraft;
  const resolved = resolveStackRuntime(defaults, stackId, catalog, {
    baseCalibration: prev.calibration,
    consumerClean: false,
    allowOfflineFallback: false,
  });
  return {
    ...prev,
    mode: "gym-stack",
    soloCategoryId: null,
    activeStackId: resolved.stack.id,
    router: resolved.router,
    layers: resolved.layers,
    actionBindings: Object.fromEntries(
      Object.entries(resolved.stack.actionBindings).map(([k, v]) => [k, { ...v }]),
    ),
    interactionConfig: { ...resolved.stack.interactionConfig },
    calibration: resolved.calibration,
    sandboxDraft: nextDraft,
    categoryEpochs: bumpEpochs(prev.categoryEpochs, Object.keys(resolved.router)),
    swapSeq: prev.swapSeq + 1,
  };
}

/**
 * Enters Sandbox: restores the user's preserved Sandbox draft, OR seeds directly
 * from `seedStackId` when explicitly requested (e.g. "Load Stack into Sandbox").
 */
export function enterSandboxSession(
  prev: LabSessionState,
  defaults: SpatialDefaultsState,
  seedStackId?: string,
  catalog: readonly RouterEngineDescriptor[] = [],
): LabSessionState {
  if (seedStackId) {
    const resolved = resolveStackRuntime(defaults, seedStackId, catalog, {
      baseCalibration: prev.calibration,
      consumerClean: false,
      allowOfflineFallback: false,
    });
    const draft = captureSandboxDraft({
      ...prev,
      router: resolved.router,
      layers: resolved.layers,
    });
    return {
      ...prev,
      mode: "sandbox",
      soloCategoryId: null,
      activeStackId: null,
      router: resolved.router,
      layers: resolved.layers,
      actionBindings: Object.fromEntries(
        Object.entries(resolved.stack.actionBindings).map(([k, v]) => [k, { ...v }]),
      ),
      interactionConfig: { ...resolved.stack.interactionConfig },
      calibration: resolved.calibration,
      sandboxDraft: draft,
      categoryEpochs: bumpEpochs(prev.categoryEpochs, Object.keys(resolved.router)),
      swapSeq: prev.swapSeq + 1,
    };
  }
  if (prev.mode === "sandbox") return prev;
  if (prev.sandboxDraft) {
    const enabled = new Set<CategoryId>(prev.sandboxDraft.categories);
    const router = buildRouterWithAllCategories(
      defaults,
      enabled,
      prev.sandboxDraft.selectedModels,
    );
    return {
      ...prev,
      mode: "sandbox",
      soloCategoryId: null,
      activeStackId: null,
      router,
      layers: { ...prev.sandboxDraft.layers },
      categoryEpochs: bumpEpochs(prev.categoryEpochs, Object.keys(router)),
      swapSeq: prev.swapSeq + 1,
    };
  }
  const enabled = new Set<CategoryId>(["hands"]);
  const router = buildRouterWithAllCategories(defaults, enabled);
  const layers = buildLayersForCategories(enabled);
  const draft = captureSandboxDraft({ ...prev, router, layers });
  return {
    ...prev,
    mode: "sandbox",
    soloCategoryId: null,
    activeStackId: null,
    router,
    layers,
    sandboxDraft: draft,
    categoryEpochs: bumpEpochs(prev.categoryEpochs, Object.keys(router)),
    swapSeq: prev.swapSeq + 1,
  };
}

/**
 * Sandbox Solo: enables ONLY `categoryId` (with its active/default model) and turns OFF all others.
 */
export function soloSandboxCategory(
  prev: LabSessionState,
  defaults: SpatialDefaultsState,
  categoryId: CategoryId,
): LabSessionState {
  const existingModel = prev.router[categoryId]?.primaryEngineId;
  const overrides: Partial<Record<CategoryId, string>> = existingModel
    ? { [categoryId]: existingModel }
    : {};
  const enabled = new Set<CategoryId>([categoryId]);
  const router = buildRouterWithAllCategories(defaults, enabled, overrides);
  const layers = buildLayersForCategories(enabled);
  const next: LabSessionState = {
    ...prev,
    mode: prev.mode === "consumer" ? "sandbox" : prev.mode,
    router,
    layers,
    calibration: {
      ...prev.calibration,
      darkRoomBoost: categoryId === "preprocess",
    },
    categoryEpochs: bumpEpochs(prev.categoryEpochs, Object.keys(router)),
    swapSeq: prev.swapSeq + 1,
  };
  return {
    ...next,
    sandboxDraft: next.mode === "sandbox" ? captureSandboxDraft(next) : prev.sandboxDraft,
  };
}

/**
 * Sandbox All Off: cleanly disables every category & resets visual overlays to camera-only.
 */
export function clearSandboxCategories(
  prev: LabSessionState,
  defaults: SpatialDefaultsState,
): LabSessionState {
  const empty = new Set<CategoryId>();
  const router = buildRouterWithAllCategories(defaults, empty);
  const layers = buildLayersForCategories(empty);
  const next: LabSessionState = {
    ...prev,
    mode: prev.mode === "consumer" ? "sandbox" : prev.mode,
    router,
    layers,
    calibration: {
      ...prev.calibration,
      darkRoomBoost: false,
    },
    categoryEpochs: bumpEpochs(prev.categoryEpochs, Object.keys(router)),
    swapSeq: prev.swapSeq + 1,
  };
  return {
    ...next,
    sandboxDraft: next.mode === "sandbox" ? captureSandboxDraft(next) : prev.sandboxDraft,
  };
}

/**
 * Explicit Cross-Tab Handoff: carries the exact active Sandbox stack into `Gym -> Stacks -> Custom Stack`!
 */
export function handoffSandboxToGymSession(
  prev: LabSessionState,
  defaults: SpatialDefaultsState,
): LabSessionState {
  const draft = prev.mode === "sandbox" ? captureSandboxDraft(prev) : prev.sandboxDraft;
  const activeCats = draft && draft.categories.length > 0 ? draft.categories : (["hands"] as CategoryId[]);
  const enabled = new Set<CategoryId>(activeCats);
  const router = buildRouterWithAllCategories(defaults, enabled, draft?.selectedModels ?? {});
  const defaultStack = getActiveConsumerStack(defaults);
  return {
    ...prev,
    mode: "gym-stack",
    soloCategoryId: null,
    activeStackId: null, // Custom Sandbox Stack
    router,
    layers: draft ? { ...draft.layers } : buildLayersForCategories(enabled),
    actionBindings: Object.fromEntries(
      Object.entries(defaultStack.actionBindings).map(([k, v]) => [k, { ...v }]),
    ),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    sandboxDraft: draft,
    categoryEpochs: bumpEpochs(prev.categoryEpochs, Object.keys(router)),
    swapSeq: prev.swapSeq + 1,
  };
}

/**
 * Atomic Model Switch inside the ephemeral session:
 * enables the category (if needed), updates its model, and bumps ONLY that category's epoch!
 */
export function switchSessionModel(
  prev: LabSessionState,
  categoryId: CategoryId,
  modelId: string,
  enable = true,
): LabSessionState {
  const baseSlot = prev.router[categoryId] ?? {
    enabled: false,
    primaryEngineId: modelId,
    fallbackEngineId: null,
    compareEngineId: null,
  };
  const nextRouter: RouterConfigMap = {
    ...prev.router,
    [categoryId]: {
      ...baseSlot,
      enabled: enable,
      primaryEngineId: modelId,
    },
  };
  const nextLayers = { ...prev.layers };
  const cat = getCategory(categoryId);
  if (enable && cat) {
    for (const lk of cat.visualLayers) nextLayers[lk] = true;
  }
  const next: LabSessionState = {
    ...prev,
    router: nextRouter,
    layers: nextLayers,
    calibration:
      categoryId === "preprocess"
        ? { ...prev.calibration, darkRoomBoost: enable }
        : prev.calibration,
    categoryEpochs: bumpEpochs(prev.categoryEpochs, [categoryId]),
    swapSeq: prev.swapSeq + 1,
  };
  return {
    ...next,
    sandboxDraft: next.mode === "sandbox" ? captureSandboxDraft(next) : prev.sandboxDraft,
  };
}

export function toggleSessionCategory(
  prev: LabSessionState,
  defaults: SpatialDefaultsState,
  categoryId: CategoryId,
  enabled: boolean,
): LabSessionState {
  const cur = prev.router[categoryId];
  const fallbackModel =
    cur?.primaryEngineId ??
    defaults.categoryDefaults[categoryId] ??
    getCategory(categoryId)?.defaultModelId ??
    "browser:mediapipe-hands";
  const nextRouter: RouterConfigMap = {
    ...prev.router,
    [categoryId]: {
      enabled,
      primaryEngineId: fallbackModel,
      fallbackEngineId: cur?.fallbackEngineId ?? null,
      compareEngineId: cur?.compareEngineId ?? null,
    },
  };
  const nextLayers = { ...prev.layers };
  const cat = getCategory(categoryId);
  if (cat) {
    for (const lk of cat.visualLayers) nextLayers[lk] = enabled;
  }
  const next: LabSessionState = {
    ...prev,
    router: nextRouter,
    layers: nextLayers,
    calibration:
      categoryId === "preprocess"
        ? { ...prev.calibration, darkRoomBoost: enabled }
        : prev.calibration,
    categoryEpochs: bumpEpochs(prev.categoryEpochs, [categoryId]),
    swapSeq: prev.swapSeq + 1,
  };
  return {
    ...next,
    sandboxDraft: next.mode === "sandbox" ? captureSandboxDraft(next) : prev.sandboxDraft,
  };
}

export interface SoloScenarioBindingOps {
  flips: Array<{ actionId: ExperienceActionId; primitiveId: GesturePrimitiveId }>;
  disables: ExperienceActionId[];
}

/**
 * Pure diff helper for declarative `GymScenarioPlugin.soloActionBindings`:
 * - When a Solo Experiment declares bindings (e.g. `Pan & Zoom`, `Head Tilt & Wink`, `Yes / No Prompts`),
 *   enables ONLY those declared bindings with their exact primitives and disables all other channels.
 * - When switching to a sibling raw-output pill without `soloActionBindings` (e.g. `Chords & Signs`,
 *   `3D & Tremor`, `52 Expressions`, `Nod & Affect`), cleanly disables all channels so zero sticky
 *   bindings leak across sibling pills.
 * - Emits only genuine diffs (preventing redundant writes) and guarantees `disables` run AFTER `flips`.
 */
export function resolveSoloScenarioBindingOps(
  currentBindings: Readonly<Record<string, StackActionBinding | undefined>>,
  scenarioBindings?: Readonly<
    Partial<Record<ExperienceActionId, { enabled: boolean; primitiveId: GesturePrimitiveId }>>
  >,
): SoloScenarioBindingOps {
  const flips: Array<{ actionId: ExperienceActionId; primitiveId: GesturePrimitiveId }> = [];
  const disables: ExperienceActionId[] = [];
  const allActionIds = new Set<ExperienceActionId>([
    ...ALL_ACTION_CHANNELS,
    ...Object.keys(currentBindings),
    ...(scenarioBindings ? Object.keys(scenarioBindings) : []),
  ]);

  for (const actionId of allActionIds) {
    const cur = currentBindings[actionId];
    const desired = scenarioBindings?.[actionId];
    if (desired?.enabled) {
      if (!cur?.enabled || cur.primitiveId !== desired.primitiveId) {
        flips.push({ actionId, primitiveId: desired.primitiveId });
      }
    } else if (cur?.enabled) {
      disables.push(actionId);
    }
  }
  return { flips, disables };
}

/**
 * Flips a gesture binding inside the ephemeral session AND automatically enables
 * every required category of the newly chosen multi-category GesturePrimitive!
 */
export function flipSessionGesture(
  prev: LabSessionState,
  defaults: SpatialDefaultsState,
  actionId: ExperienceActionId,
  patch: Partial<StackActionBinding>,
): LabSessionState {
  const existing = prev.actionBindings[actionId] ?? { enabled: false, primitiveId: "pinch-down" };
  const nextBinding: StackActionBinding = { ...existing, ...patch };
  let nextRouter = prev.router;
  let nextLayers = prev.layers;
  const bumped: CategoryId[] = [];

  if (nextBinding.enabled) {
    const prim = getGesturePrimitive(nextBinding.primitiveId);
    if (prim && prim.id !== "dwell-hold") {
      for (const reqCat of prim.requiredCategories) {
        if (!nextRouter[reqCat]?.enabled) {
          const modelId = prev.activeStackId
            ? resolveModelForStack(defaults, prev.activeStackId, reqCat).modelId
            : defaults.categoryDefaults[reqCat] ??
              getCategory(reqCat)?.defaultModelId ??
              "browser:mediapipe-hands";
          nextRouter = {
            ...nextRouter,
            [reqCat]: {
              enabled: true,
              primaryEngineId: modelId,
              fallbackEngineId: nextRouter[reqCat]?.fallbackEngineId ?? null,
              compareEngineId: null,
            },
          };
          const catDef = getCategory(reqCat);
          if (catDef) {
            nextLayers = { ...nextLayers };
            for (const lk of catDef.visualLayers) nextLayers[lk] = true;
          }
          bumped.push(reqCat);
        }
      }
    }
  }

  return {
    ...prev,
    router: nextRouter,
    layers: nextLayers,
    actionBindings: {
      ...prev.actionBindings,
      [actionId]: nextBinding,
    },
    categoryEpochs: bumped.length > 0 ? bumpEpochs(prev.categoryEpochs, bumped) : prev.categoryEpochs,
    swapSeq: bumped.length > 0 ? prev.swapSeq + 1 : prev.swapSeq,
  };
}

/**
 * Updates ephemeral serving parameters for a model or category inside the live session
 * (non-destructive until the user clicks Save Default ★).
 */
export function updateSessionModelParams(
  prev: LabSessionState,
  targetId: string,
  patch: Record<string, unknown>,
): LabSessionState {
  const prevMap: ModelParamsMap = prev.calibration.modelParams ?? {};
  const nextEntry = { ...(prevMap[targetId] ?? {}), ...patch };
  const nextCal: SpatialCalibrationConfig = {
    ...prev.calibration,
    modelParams: {
      ...prevMap,
      [targetId]: nextEntry,
    },
  };
  // Keep top-level calibration fields synced when matching keys are tuned
  if (typeof patch.edgeThreshold === "number") nextCal.edgeThreshold = patch.edgeThreshold;
  if (typeof patch.maxSubjects === "number") nextCal.maxSubjects = patch.maxSubjects;
  if (typeof patch.ikSmoothing === "boolean") {
    nextCal.kinematicFilter = patch.ikSmoothing ? "ik-bone-constrained" : "one-euro";
  }
  return {
    ...prev,
    calibration: nextCal,
  };
}

/**
 * Updates ephemeral ergonomic response curves & action shapers (e.g., 10×/30×/100× zoom curve)
 * inside the live session (non-destructive until saved!).
 */
export function updateSessionActionShapers(
  prev: LabSessionState,
  patch: Partial<ActionShapersConfig>,
): LabSessionState {
  const cur = mergeActionShapers(DEFAULT_ACTION_SHAPERS, prev.calibration.actionShapers);
  const next = mergeActionShapers(cur, patch);
  return {
    ...prev,
    calibration: {
      ...prev.calibration,
      actionShapers: next,
    },
  };
}

function stableJson(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const rec = v as Record<string, unknown>;
  const keys = Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(rec[k])}`).join(",")}}`;
}

/**
 * Computes the exact dirty diff between the ephemeral live session and saved Defaults,
 * powering `SessionDirtyBar` with zero noise when clean!
 */
export function computeSessionDirtyDiff(
  session: LabSessionState,
  defaults: SpatialDefaultsState,
): SessionDirtyDiff {
  if (session.mode === "gym-solo" && session.soloCategoryId) {
    const catId = session.soloCategoryId;
    const cat = getCategory(catId);
    const testingModelId = session.router[catId]?.primaryEngineId ?? "";
    const defaultModelId = defaults.categoryDefaults[catId] ?? cat?.defaultModelId ?? "";
    const changedModels: SessionDirtyModelDiff[] =
      testingModelId && testingModelId !== defaultModelId
        ? [
            {
              categoryId: catId,
              categoryName: cat?.shortName ?? String(catId),
              testingModelId,
              defaultModelId,
            },
          ]
        : [];
    const savedCatParams = defaults.modelParams?.[testingModelId] ?? {};
    const liveCatParams = session.calibration.modelParams?.[testingModelId] ?? {};
    const savedShapers = mergeActionShapers(
      DEFAULT_ACTION_SHAPERS,
      getActiveConsumerStack(defaults).actionShapers,
    );
    const liveShapers = mergeActionShapers(
      DEFAULT_ACTION_SHAPERS,
      session.calibration.actionShapers,
    );
    const tuningChanged =
      stableJson(savedCatParams) !== stableJson(liveCatParams) ||
      stableJson(savedShapers) !== stableJson(liveShapers);
    return {
      isDirty: changedModels.length > 0 || tuningChanged,
      scope: "solo-category",
      targetId: catId,
      targetName: cat?.shortName ?? String(catId),
      changedModels,
      changedGestures: [],
      categoriesChanged: false,
      tuningChanged,
    };
  }

  if (session.mode === "gym-stack" && session.activeStackId) {
    const stack = findStack(defaults, session.activeStackId);
    if (stack) {
      const changedModels: SessionDirtyModelDiff[] = [];
      const activeCats = Object.entries(session.router)
        .filter(([, s]) => s?.enabled)
        .map(([c]) => c);
      const savedCats = new Set<CategoryId>(stack.categories);
      const categoriesChanged =
        activeCats.length !== savedCats.size || activeCats.some((c) => !savedCats.has(c));

      for (const catId of activeCats) {
        const testingModelId = session.router[catId]?.primaryEngineId ?? "";
        const resolved = resolveModelForStack(defaults, stack.id, catId);
        if (testingModelId && testingModelId !== resolved.modelId) {
          changedModels.push({
            categoryId: catId,
            categoryName: getCategory(catId)?.shortName ?? String(catId),
            testingModelId,
            defaultModelId: resolved.modelId,
          });
        }
      }

      const changedGestures: SessionDirtyGestureDiff[] = [];
      const allActions = new Set<ExperienceActionId>([
        ...Object.keys(stack.actionBindings),
        ...Object.keys(session.actionBindings),
      ]);
      for (const actionId of allActions) {
        const saved = stack.actionBindings[actionId];
        const cur = session.actionBindings[actionId];
        if (!saved && !cur) continue;
        if (
          Boolean(saved?.enabled) !== Boolean(cur?.enabled) ||
          (saved?.primitiveId ?? "") !== (cur?.primitiveId ?? "")
        ) {
          changedGestures.push({
            actionId,
            testingEnabled: Boolean(cur?.enabled),
            defaultEnabled: Boolean(saved?.enabled),
            testingPrimitiveId: cur?.primitiveId ?? "pinch-down",
            defaultPrimitiveId: saved?.primitiveId ?? "pinch-down",
          });
        }
      }

      const savedShapers = mergeActionShapers(DEFAULT_ACTION_SHAPERS, stack.actionShapers);
      const liveShapers = mergeActionShapers(
        DEFAULT_ACTION_SHAPERS,
        session.calibration.actionShapers,
      );
      const savedParamsMerged: ModelParamsMap = {
        ...(defaults.modelParams ?? {}),
        ...(stack.modelParamOverrides ?? {}),
      };
      const liveParamsMerged: ModelParamsMap = session.calibration.modelParams ?? {};
      const tuningChanged =
        stableJson(savedShapers) !== stableJson(liveShapers) ||
        activeCats.some((catId) => {
          const mid = session.router[catId]?.primaryEngineId ?? "";
          return stableJson(savedParamsMerged[mid] ?? {}) !== stableJson(liveParamsMerged[mid] ?? {});
        });

      return {
        isDirty:
          changedModels.length > 0 ||
          changedGestures.length > 0 ||
          categoriesChanged ||
          tuningChanged,
        scope: "stack",
        targetId: stack.id,
        targetName: stack.name,
        changedModels,
        changedGestures,
        categoriesChanged,
        tuningChanged,
      };
    }
  }

  // Sandbox or Custom Sandbox Stack in Gym:
  // Flag non-default Tier-1 models AND, when testing an unsaved Custom Sandbox Stack in Gym,
  // allow 1-click "Save as New Stack" right from SessionDirtyBar!
  const changedModels: SessionDirtyModelDiff[] = [];
  const activeCats: CategoryId[] = [];
  for (const [catId, slot] of Object.entries(session.router)) {
    if (!slot?.enabled) continue;
    activeCats.push(catId);
    const defaultModelId =
      defaults.categoryDefaults[catId] ?? getCategory(catId)?.defaultModelId ?? "";
    if (defaultModelId && slot.primaryEngineId !== defaultModelId) {
      changedModels.push({
        categoryId: catId,
        categoryName: getCategory(catId)?.shortName ?? String(catId),
        testingModelId: slot.primaryEngineId,
        defaultModelId,
      });
    }
  }
  const isCustomSandboxGym = session.mode === "gym-stack" && session.activeStackId === null;
  const savedShapers = mergeActionShapers(
    DEFAULT_ACTION_SHAPERS,
    getActiveConsumerStack(defaults).actionShapers,
  );
  const liveShapers = mergeActionShapers(
    DEFAULT_ACTION_SHAPERS,
    session.calibration.actionShapers,
  );
  const tuningChanged =
    stableJson(savedShapers) !== stableJson(liveShapers) ||
    activeCats.some((catId) => {
      const mid = session.router[catId]?.primaryEngineId ?? "";
      return (
        stableJson(defaults.modelParams?.[mid] ?? {}) !==
        stableJson(session.calibration.modelParams?.[mid] ?? {})
      );
    });
  return {
    isDirty:
      changedModels.length > 0 || (isCustomSandboxGym && activeCats.length > 0) || tuningChanged,
    scope: "sandbox-custom",
    targetId: "sandbox",
    targetName: "Custom Sandbox Stack",
    changedModels,
    changedGestures: [],
    categoriesChanged: isCustomSandboxGym && activeCats.length > 0,
    tuningChanged,
  };
}

export function getActiveSessionCategories(session: LabSessionState): CategoryId[] {
  return Object.entries(session.router)
    .filter(([, s]) => s?.enabled)
    .map(([cat]) => cat);
}

export function getDefaultCalibration(): SpatialCalibrationConfig {
  return { ...DEFAULT_CALIBRATION };
}
