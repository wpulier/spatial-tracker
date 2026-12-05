/**
 * Canonical Per-Project Defaults Store for @spatial-tracker/sdk.
 *
 * Establishes a crisp 2-level hierarchy:
 *   Level 1 · Tracker Global Defaults (`defaults-store.ts`) — best model per category globally
 *   Level 2 · Powered Project Records (`projects-store.ts`) — isolated per-project model pins
 *             (inheriting Level 1 unless pinned) + only the gesture actions that project declares.
 *
 * 100% domain-agnostic: zero hardcoded project IDs or host routes.
 */

import {
  ALL_MODALITIES,
  DEFAULT_CALIBRATION,
  DEFAULT_ROUTER_CONFIG,
  type CategoryId,
  type ExperienceActionId,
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
  stackToUxProfile,
  type SpatialDefaultsState,
  type StackActionBinding,
  type StackInteractionConfig,
} from "./defaults-store";
import { getAllCategoryIds, getCategory, getGesturePrimitive } from "./registry";
import { hasCustomBrowserBundle, isBackendEngineId } from "./engine-id";
import type { SpatialProjectRecipe } from "./spatial-recipe";
import type { SpatialCoordinateGraph } from "./spatial-transforms";
import {
  DEFAULT_ACTION_SHAPERS,
  mergeActionShapers,
  type ActionShapersConfig,
  type ModelParamsMap,
} from "./serving-controls";

export interface SpatialProjectManifest {
  /** Stable lowercase kebab-case slug, e.g. "sky-viewer" or "motion-lab" */
  id: string;
  /** Human-readable display name shown in Tracker's Powering tab */
  name: string;
  /** Concise 1-line description */
  description: string;
  /** Optional full project URL (overrides `launchPath` and `window.location`) */
  url?: string;
  /** Optional canonical path on the host origin (e.g. "/motor?tracker=1") so sub-routes never overwrite the launch URL */
  launchPath?: string;
  /** Categories this project consumes (e.g. ["hands"]) */
  categories: CategoryId[];
  /** Optional recommended per-category model pins (omitted categories inherit Tracker Global Defaults) */
  recommendedModels?: Partial<Record<CategoryId, string>>;
  /** Optional explicit browser model per category for standalone web builds (`null` = disable on web) */
  productionModels?: Partial<Record<CategoryId, string | null>>;
  /** Optional per-model or per-category serving parameter overrides bundled with the project */
  defaultModelParams?: ModelParamsMap;
  /** Deterministic fingerprint of the bundled defaults file (supersedes stale localStorage on redeploy) */
  bundledHash?: string;
  /** Gesture actions this project consumes (empty array `[]` for telemetry-only projects) */
  actions?: ExperienceActionId[];
  /** Default gesture bindings for declared actions */
  defaultActionBindings?: Partial<Record<ExperienceActionId, StackActionBinding>>;
  /** Optional reusable Stack preset ID to seed or reference */
  defaultStackId?: string | null;
  /** Optional interaction comfort-box / mapping defaults */
  defaultInteractionConfig?: Partial<StackInteractionConfig>;
  /** Optional calibration overrides */
  defaultCalibration?: Partial<SpatialCalibrationConfig>;
  /** Optional ergonomic action shapers (e.g., progressive zoom curve) */
  defaultActionShapers?: Partial<ActionShapersConfig>;
  /** Optional declarative Spatial Recipe (2D/3D zones, SignalBus chains, conditional router gates) */
  defaultRecipe?: SpatialProjectRecipe | null;
  /** Optional bundled physical coordinate-space graph for 3D surface zones and standalone web installs */
  defaultCoordinateGraph?: SpatialCoordinateGraph | null;
  /** Optional local workspace folder path for developer tooling & upstream proposals */
  repoPath?: string | null;
  /** Optional relative path to single-home defaults JSON (e.g. "src/tracker-project.defaults.json") */
  defaultsPath?: string | null;
  /** Optional relative path to QA studies/goal directory (e.g. "qa") */
  qaDir?: string | null;
  /** Optional declared app surfaces (e.g. ["main"] or ["motor"]) */
  surfaces?: string[];
}

export interface SpatialProjectManifestDefaultsSnapshot {
  categories: CategoryId[];
  recommendedModels: Partial<Record<CategoryId, string>>;
  productionModels?: Partial<Record<CategoryId, string | null>>;
  defaultModelParams?: ModelParamsMap | null;
  bundledHash?: string | null;
  actions: ExperienceActionId[];
  defaultActionBindings: Record<string, StackActionBinding>;
  defaultStackId?: string | null;
  defaultCalibration?: Partial<SpatialCalibrationConfig> | null;
  defaultActionShapers?: Partial<ActionShapersConfig> | null;
  defaultInteractionConfig?: Partial<StackInteractionConfig> | null;
  defaultRecipe?: SpatialProjectRecipe | null;
  defaultCoordinateGraph?: SpatialCoordinateGraph | null;
}

export interface SpatialProjectConfigRecord {
  id: string;
  name: string;
  description: string;
  url?: string | null;
  categories: CategoryId[];
  /** Explicitly pinned per-project models; omitted categories inherit Tracker Global Defaults */
  modelOverrides: Partial<Record<CategoryId, string>>;
  /** Explicit browser model overrides for standalone web deploys (`null` = off on web) */
  productionModels?: Partial<Record<CategoryId, string | null>>;
  modelParamOverrides?: ModelParamsMap;
  /** Fingerprint of the bundled defaults that seeded this record */
  bundledHash?: string | null;
  /** Only the actions this project declares (empty `[]` for pure telemetry projects) */
  actions: ExperienceActionId[];
  actionBindings: Record<string, StackActionBinding>;
  interactionConfig?: Partial<StackInteractionConfig> | null;
  calibrationOverrides?: Partial<SpatialCalibrationConfig> | null;
  actionShapers?: Partial<ActionShapersConfig> | null;
  recipe?: SpatialProjectRecipe | null;
  coordinateGraph?: SpatialCoordinateGraph | null;
  activeStackId?: string | null;
  manifestDefaults?: SpatialProjectManifestDefaultsSnapshot;
  repoPath?: string | null;
  defaultsPath?: string | null;
  qaDir?: string | null;
  surfaces?: string[];
  lastSeenAtMs?: number;
  updatedAtMs: number;
}

export interface ResolvedProjectModel {
  modelId: string;
  source: "project-override" | "tracker-default" | "production-override";
}

export interface ResolvedProjectRuntime {
  project: SpatialProjectConfigRecord;
  effectiveCategories: CategoryId[];
  router: RouterConfigMap;
  layers: SpatialLayerVisibility;
  uxProfile: UxProfileConfig;
  calibration: SpatialCalibrationConfig;
  resolvedModels: Record<string, ResolvedProjectModel>;
}

// ---------------------------------------------------------------------------
// Pure Project Record Constructors & Mutators
// ---------------------------------------------------------------------------

function normalizeBindings(
  actions: readonly ExperienceActionId[],
  raw: Partial<Record<string, StackActionBinding>> | undefined,
): Record<string, StackActionBinding> {
  const out: Record<string, StackActionBinding> = {};
  for (const act of actions) {
    const existing = raw?.[act];
    if (existing && typeof existing.primitiveId === "string") {
      out[act] = { enabled: Boolean(existing.enabled), primitiveId: existing.primitiveId };
    } else {
      // Sensible fallback binding if a project declared an action without specifying a primitive
      const fallbackByAction: Record<string, string> = {
        aim: "palm-center",
        select: "pinch-release",
        pan: "pinch-drag",
        zoom: "two-hand-pinch",
        grabThrow: "pinch-grab",
        close: "swipe-away",
        walkDepth: "proxemic-scale",
      };
      out[act] = {
        enabled: true,
        primitiveId: fallbackByAction[act] ?? "pinch-down",
      };
    }
  }
  return out;
}

function extractManifestModelParams(
  defaultModelParams?: ModelParamsMap | null,
  defaultCalibration?: Partial<SpatialCalibrationConfig> | null,
): ModelParamsMap {
  const out: ModelParamsMap = {};
  for (const [k, v] of Object.entries(defaultCalibration?.modelParams ?? {})) {
    if (v && typeof v === "object") out[k] = { ...v };
  }
  for (const [k, v] of Object.entries(defaultModelParams ?? {})) {
    if (v && typeof v === "object") out[k] = { ...(out[k] ?? {}), ...v };
  }
  return out;
}

export function manifestToProjectRecord(
  manifest: SpatialProjectManifest,
  existing?: SpatialProjectConfigRecord | null,
  nowMs = Date.now(),
): SpatialProjectConfigRecord {
  const id = manifest.id.trim().toLowerCase();
  const declaredCats = Array.from(new Set(manifest.categories.length > 0 ? manifest.categories : (["hands"] as CategoryId[])));
  const declaredActions = Array.from(new Set(manifest.actions ?? []));
  const defaultBindings = normalizeBindings(declaredActions, manifest.defaultActionBindings);
  const bundledModelParams = extractManifestModelParams(
    manifest.defaultModelParams,
    manifest.defaultCalibration,
  );
  const manifestSnapshot: SpatialProjectManifestDefaultsSnapshot = {
    categories: [...declaredCats],
    recommendedModels: { ...(manifest.recommendedModels ?? {}) },
    ...(manifest.productionModels && Object.keys(manifest.productionModels).length > 0
      ? { productionModels: { ...manifest.productionModels } }
      : {}),
    defaultModelParams: Object.keys(bundledModelParams).length > 0 ? bundledModelParams : null,
    bundledHash: manifest.bundledHash ?? null,
    actions: [...declaredActions],
    defaultActionBindings: Object.fromEntries(
      Object.entries(defaultBindings).map(([k, v]) => [k, { ...v }]),
    ),
    defaultStackId: manifest.defaultStackId ?? null,
    defaultCalibration: manifest.defaultCalibration ? { ...manifest.defaultCalibration } : null,
    defaultActionShapers: manifest.defaultActionShapers ? { ...manifest.defaultActionShapers } : null,
    defaultInteractionConfig: manifest.defaultInteractionConfig ? { ...manifest.defaultInteractionConfig } : null,
    defaultRecipe: manifest.defaultRecipe ?? null,
    defaultCoordinateGraph: manifest.defaultCoordinateGraph ?? null,
  };

  const bundledChanged = Boolean(
    existing &&
      manifest.bundledHash &&
      existing.bundledHash &&
      existing.bundledHash !== manifest.bundledHash,
  );

  if (!existing || bundledChanged) {
    return {
      id,
      name: manifest.name,
      description: manifest.description,
      url: manifest.url ?? existing?.url ?? null,
      categories: [...declaredCats],
      modelOverrides: { ...(manifest.recommendedModels ?? {}) },
      ...(manifest.productionModels && Object.keys(manifest.productionModels).length > 0
        ? { productionModels: { ...manifest.productionModels } }
        : {}),
      modelParamOverrides: Object.fromEntries(
        Object.entries(bundledModelParams).map(([k, v]) => [k, { ...v }]),
      ),
      ...(manifest.bundledHash ? { bundledHash: manifest.bundledHash } : {}),
      actions: [...declaredActions],
      actionBindings: defaultBindings,
      interactionConfig: manifest.defaultInteractionConfig ? { ...manifest.defaultInteractionConfig } : null,
      calibrationOverrides: manifest.defaultCalibration ? { ...manifest.defaultCalibration } : null,
      actionShapers: manifest.defaultActionShapers ? { ...manifest.defaultActionShapers } : null,
      ...(manifest.defaultRecipe ? { recipe: manifest.defaultRecipe } : {}),
      ...(manifest.defaultCoordinateGraph ? { coordinateGraph: manifest.defaultCoordinateGraph } : {}),
      activeStackId: manifest.defaultStackId ?? null,
      manifestDefaults: manifestSnapshot,
      ...(manifest.repoPath ? { repoPath: manifest.repoPath } : {}),
      ...(manifest.defaultsPath ? { defaultsPath: manifest.defaultsPath } : {}),
      ...(manifest.qaDir ? { qaDir: manifest.qaDir } : {}),
      ...(manifest.surfaces && manifest.surfaces.length > 0 ? { surfaces: [...manifest.surfaces] } : {}),
      lastSeenAtMs: nowMs,
      updatedAtMs: bundledChanged ? Math.max(nowMs, (existing?.updatedAtMs || 0) + 1) : nowMs,
    };
  }

  // Idempotent merge: refresh metadata & newly declared actions/categories while keeping all user overrides!
  const mergedCats = Array.from(new Set([...existing.categories, ...declaredCats]));
  const mergedActions = Array.from(new Set([...existing.actions, ...declaredActions]));
  const mergedBindings: Record<string, StackActionBinding> = {};
  for (const act of mergedActions) {
    const saved = existing.actionBindings?.[act];
    mergedBindings[act] = saved ? { ...saved } : { ...(defaultBindings[act] ?? { enabled: false, primitiveId: "pinch-down" }) };
  }
  // Backfill any newly bundled modelParamOverrides without clobbering existing user overrides
  const mergedModelParamOverrides: ModelParamsMap = {};
  for (const [k, v] of Object.entries(bundledModelParams)) {
    mergedModelParamOverrides[k] = { ...v };
  }
  for (const [k, v] of Object.entries(existing.modelParamOverrides ?? {})) {
    mergedModelParamOverrides[k] = { ...(mergedModelParamOverrides[k] ?? {}), ...v };
  }

  const mergedProductionModels: Partial<Record<CategoryId, string | null>> = {
    ...(manifest.productionModels ?? {}),
    ...(existing.productionModels ?? {}),
  };

  return {
    ...existing,
    id,
    name: manifest.name || existing.name,
    description: manifest.description ?? existing.description,
    url: manifest.url ?? existing.url ?? null,
    categories: mergedCats,
    ...(Object.keys(mergedProductionModels).length > 0
      ? { productionModels: mergedProductionModels }
      : {}),
    modelParamOverrides: mergedModelParamOverrides,
    ...(manifest.bundledHash ? { bundledHash: manifest.bundledHash } : {}),
    actions: mergedActions,
    actionBindings: mergedBindings,
    ...(!existing.recipe && manifest.defaultRecipe ? { recipe: manifest.defaultRecipe } : {}),
    ...(!existing.coordinateGraph && manifest.defaultCoordinateGraph
      ? { coordinateGraph: manifest.defaultCoordinateGraph }
      : {}),
    manifestDefaults: manifestSnapshot,
    repoPath: manifest.repoPath ?? existing.repoPath ?? null,
    defaultsPath: manifest.defaultsPath ?? existing.defaultsPath ?? null,
    qaDir: manifest.qaDir ?? existing.qaDir ?? null,
    surfaces:
      manifest.surfaces && manifest.surfaces.length > 0
        ? Array.from(new Set(manifest.surfaces))
        : existing.surfaces,
    lastSeenAtMs: nowMs,
  };
}

export function resolveModelForProject(
  defaults: SpatialDefaultsState,
  project: SpatialProjectConfigRecord,
  categoryId: CategoryId,
): ResolvedProjectModel {
  const pinned = project.modelOverrides?.[categoryId];
  if (pinned) {
    return { modelId: pinned, source: "project-override" };
  }
  const trackerDefault =
    defaults.categoryDefaults[categoryId] ??
    getCategory(categoryId)?.defaultModelId ??
    DEFAULT_ROUTER_CONFIG[categoryId as keyof typeof DEFAULT_ROUTER_CONFIG]?.primaryEngineId ??
    "browser:mediapipe-hands";
  return { modelId: trackerDefault, source: "tracker-default" };
}

export function getProjectEffectiveCategories(project: SpatialProjectConfigRecord): CategoryId[] {
  const cats = new Set<CategoryId>(project.categories.length > 0 ? project.categories : ["hands"]);
  for (const act of project.actions) {
    const binding = project.actionBindings?.[act];
    if (!binding?.enabled) continue;
    const prim = getGesturePrimitive(binding.primitiveId);
    if (prim && prim.id !== "dwell-hold") {
      for (const req of prim.requiredCategories) {
        cats.add(req);
      }
    }
  }
  return Array.from(cats);
}

/**
 * Resolves a Powered Project record against Tracker Global Defaults into a concrete runtime
 * `RouterConfigMap`, `SpatialLayerVisibility`, `UxProfileConfig`, and `SpatialCalibrationConfig`.
 */
export function resolveProjectRuntime(
  defaults: SpatialDefaultsState,
  project: SpatialProjectConfigRecord,
  catalog: readonly RouterEngineDescriptor[] = [],
  opts?: {
    baseCalibration?: SpatialCalibrationConfig;
    consumerClean?: boolean;
    allowOfflineFallback?: boolean;
    /** True in standalone browser-only builds (`serviceUrl: null`): honors `productionModels` and disables Hub-only categories with no browser engine */
    standalone?: boolean;
  },
): ResolvedProjectRuntime {
  const effectiveCategories = getProjectEffectiveCategories(project);
  const enabledCats = new Set<CategoryId>(effectiveCategories);
  const isStandalone = Boolean(opts?.standalone);

  const router: RouterConfigMap = {} as RouterConfigMap;
  const resolvedModels: Record<string, ResolvedProjectModel> = {};
  const allCatIds = new Set<CategoryId>([...ALL_MODALITIES, ...getAllCategoryIds(), ...enabledCats]);

  for (const catId of allCatIds) {
    const resolved = resolveModelForProject(defaults, project, catId);
    let primaryId = resolved.modelId;
    let modelSource: ResolvedProjectModel["source"] = resolved.source;
    const baseSlot = DEFAULT_ROUTER_CONFIG[catId as keyof typeof DEFAULT_ROUTER_CONFIG];
    let fallbackId: string | null = baseSlot?.fallbackEngineId ?? null;
    let enabled = enabledCats.has(catId);

    if (isStandalone) {
      const prodMap = project.productionModels;
      const hasProdPin = Boolean(prodMap && Object.prototype.hasOwnProperty.call(prodMap, catId));
      const prodVal = hasProdPin ? prodMap![catId] : undefined;
      if (hasProdPin && prodVal === null) {
        enabled = false;
        enabledCats.delete(catId);
      } else if (typeof prodVal === "string" && prodVal.trim()) {
        const cleanProd = prodVal.trim();
        const isBrowserCapable =
          cleanProd.startsWith("browser:") ||
          catalog.some((e) => e.id === cleanProd && e.location === "browser");
        if (isBrowserCapable) {
          primaryId = cleanProd;
          modelSource = "production-override";
        } else if (fallbackId && fallbackId.startsWith("browser:")) {
          primaryId = fallbackId;
        } else {
          const readyBrowser = catalog.find(
            (e) => e.modality === catId && e.available && e.location === "browser",
          );
          if (readyBrowser) {
            fallbackId = readyBrowser.id;
            primaryId = readyBrowser.id;
          } else {
            enabled = false;
            enabledCats.delete(catId);
          }
        }
      } else if (isBackendEngineId(primaryId)) {
        if (hasCustomBrowserBundle(primaryId, project.modelParamOverrides)) {
          // Promoted custom ONNX model ships its own standalone WebGPU/WASM bundleUrl!
          modelSource = "project-override";
        } else if (fallbackId && fallbackId.startsWith("browser:")) {
          primaryId = fallbackId;
        } else {
          const readyBrowser = catalog.find(
            (e) => e.modality === catId && e.available && e.location === "browser",
          );
          if (readyBrowser) {
            fallbackId = readyBrowser.id;
            primaryId = readyBrowser.id;
          } else {
            enabled = false;
            enabledCats.delete(catId);
          }
        }
      }
    } else if (opts?.allowOfflineFallback && catalog.length > 0) {
      const desc = catalog.find((e) => e.id === primaryId);
      const isUnavailable =
        !hasCustomBrowserBundle(primaryId, project.modelParamOverrides) &&
        (desc ? !desc.available : isBackendEngineId(primaryId));
      if (isUnavailable) {
        const readyBrowser = catalog.find(
          (e) => e.modality === catId && e.available && e.location === "browser",
        );
        if (readyBrowser) {
          fallbackId = readyBrowser.id;
          primaryId = readyBrowser.id;
        }
      }
    }

    resolvedModels[catId] = { modelId: primaryId, source: modelSource };
    router[catId] = {
      enabled,
      primaryEngineId: primaryId,
      fallbackEngineId: fallbackId,
      compareEngineId: null,
    };
  }

  // Only declared actions are enabled in uxProfile; undeclared actions stay strictly disabled
  const declaredSet = new Set<string>(project.actions);
  const scopedBindings: Record<string, StackActionBinding> = {};
  for (const act of project.actions) {
    const b = project.actionBindings?.[act];
    if (b) scopedBindings[act] = { ...b };
  }
  const uxProfile = stackToUxProfile({
    id: `project:${project.id}`,
    name: project.name,
    tagline: project.description,
    actionBindings: scopedBindings,
    interactionConfig: {
      ...DEFAULT_INTERACTION_CONFIG,
      ...(project.interactionConfig ?? {}),
    },
  });
  // Strictly disable any channel not declared by this project
  for (const key of Object.keys(uxProfile.enabledChannels) as Array<keyof typeof uxProfile.enabledChannels>) {
    if (!declaredSet.has(key)) {
      uxProfile.enabledChannels[key] = false;
    }
  }

  const baseCal = opts?.baseCalibration ?? DEFAULT_CALIBRATION;
  const mergedModelParams: ModelParamsMap = {};
  for (const [k, v] of Object.entries(defaults.modelParams ?? {})) {
    mergedModelParams[k] = { ...v };
  }
  for (const [k, v] of Object.entries(project.calibrationOverrides?.modelParams ?? {})) {
    mergedModelParams[k] = { ...(mergedModelParams[k] ?? {}), ...v };
  }
  for (const [k, v] of Object.entries(project.modelParamOverrides ?? {})) {
    mergedModelParams[k] = { ...(mergedModelParams[k] ?? {}), ...v };
  }
  const mergedShapers = mergeActionShapers(
    DEFAULT_ACTION_SHAPERS,
    project.actionShapers ?? project.calibrationOverrides?.actionShapers,
  );
  const calibration: SpatialCalibrationConfig = {
    ...baseCal,
    ...(project.calibrationOverrides ?? {}),
    mirrorX: baseCal.mirrorX,
    modelParams: mergedModelParams,
    actionShapers: mergedShapers,
  };

  const layers = buildLayersForCategories(enabledCats, { consumerClean: opts?.consumerClean });
  if (enabledCats.has("face") && uxProfile.enabledChannels.aim && uxProfile.bindings.aim === "eye-gaze") {
    layers.gazeTarget = true;
  }

  return {
    project,
    effectiveCategories: Array.from(enabledCats),
    router,
    layers,
    uxProfile,
    calibration,
    resolvedModels,
  };
}

export function setProjectRecipePure(
  project: SpatialProjectConfigRecord,
  recipe: SpatialProjectRecipe | null,
  nowMs = Date.now(),
): SpatialProjectConfigRecord {
  const hasContent = Boolean(
    recipe &&
      ((recipe.zones?.length ?? 0) > 0 ||
        (recipe.signalChains?.length ?? 0) > 0 ||
        (recipe.routerGates?.length ?? 0) > 0),
  );
  return {
    ...project,
    recipe: hasContent ? recipe : null,
    updatedAtMs: Math.max(nowMs, (project.updatedAtMs || 0) + 1),
  };
}

export function setProjectProductionModelPure(
  project: SpatialProjectConfigRecord,
  categoryId: CategoryId,
  modelId: string | null | "__auto__",
  nowMs = Date.now(),
): SpatialProjectConfigRecord {
  const nextProd: Partial<Record<CategoryId, string | null>> = {
    ...(project.productionModels ?? {}),
  };
  if (modelId === "__auto__") {
    delete nextProd[categoryId];
  } else {
    nextProd[categoryId] = modelId;
  }
  return {
    ...project,
    productionModels: Object.keys(nextProd).length > 0 ? nextProd : undefined,
    updatedAtMs: Math.max(nowMs, (project.updatedAtMs || 0) + 1),
  };
}

export function setProjectModelOverridePure(
  project: SpatialProjectConfigRecord,
  defaults: SpatialDefaultsState,
  categoryId: CategoryId,
  modelId: string | null,
  nowMs = Date.now(),
): SpatialProjectConfigRecord {
  const nextOverrides = { ...project.modelOverrides };
  if (modelId === null || modelId === "__inherit__" || modelId === defaults.categoryDefaults[categoryId]) {
    delete nextOverrides[categoryId];
  } else {
    nextOverrides[categoryId] = modelId;
  }
  return {
    ...project,
    modelOverrides: nextOverrides,
    updatedAtMs: Math.max(nowMs, (project.updatedAtMs || 0) + 1),
  };
}

export function setProjectGestureBindingPure(
  project: SpatialProjectConfigRecord,
  actionId: ExperienceActionId,
  patch: Partial<StackActionBinding>,
  nowMs = Date.now(),
): SpatialProjectConfigRecord {
  const prev = project.actionBindings[actionId] ?? { enabled: true, primitiveId: "pinch-down" };
  const nextBinding: StackActionBinding = { ...prev, ...patch };
  const nextActions = project.actions.includes(actionId)
    ? project.actions
    : [...project.actions, actionId];
  return {
    ...project,
    activeStackId: null,
    actions: nextActions,
    actionBindings: {
      ...project.actionBindings,
      [actionId]: nextBinding,
    },
    updatedAtMs: Math.max(nowMs, (project.updatedAtMs || 0) + 1),
  };
}

export function applyStackPresetToProjectPure(
  project: SpatialProjectConfigRecord,
  defaults: SpatialDefaultsState,
  stackId: string,
  nowMs = Date.now(),
): SpatialProjectConfigRecord {
  const stack = findStack(defaults, stackId);
  if (!stack) return project;
  const nextBindings: Record<string, StackActionBinding> = { ...project.actionBindings };
  for (const act of project.actions) {
    if (stack.actionBindings[act]) {
      nextBindings[act] = { ...stack.actionBindings[act] };
    }
  }
  return {
    ...project,
    activeStackId: stack.id,
    categories: Array.from(new Set([...(project.manifestDefaults?.categories ?? project.categories), ...stack.categories])),
    actionBindings: nextBindings,
    interactionConfig: { ...stack.interactionConfig },
    calibrationOverrides: stack.calibrationOverrides
      ? { ...(project.calibrationOverrides ?? {}), ...stack.calibrationOverrides }
      : project.calibrationOverrides,
    actionShapers: stack.actionShapers
      ? mergeActionShapers(
          mergeActionShapers(DEFAULT_ACTION_SHAPERS, project.actionShapers ?? undefined),
          stack.actionShapers,
        )
      : project.actionShapers,
    updatedAtMs: Math.max(nowMs, (project.updatedAtMs || 0) + 1),
  };
}

export function resetProjectRecordPure(
  project: SpatialProjectConfigRecord,
  manifest?: SpatialProjectManifest | null,
  nowMs = Date.now(),
): SpatialProjectConfigRecord {
  if (manifest) {
    return manifestToProjectRecord(manifest, null, nowMs);
  }
  const md = project.manifestDefaults;
  if (!md) {
    return {
      ...project,
      modelOverrides: {},
      modelParamOverrides: {},
      updatedAtMs: Math.max(nowMs, (project.updatedAtMs || 0) + 1),
    };
  }
  const restoredParams = extractManifestModelParams(
    md.defaultModelParams,
    md.defaultCalibration,
  );
  return {
    ...project,
    categories: [...md.categories],
    modelOverrides: { ...md.recommendedModels },
    productionModels: md.productionModels ? { ...md.productionModels } : undefined,
    modelParamOverrides: restoredParams,
    ...(md.bundledHash ? { bundledHash: md.bundledHash } : {}),
    actions: [...md.actions],
    actionBindings: Object.fromEntries(
      Object.entries(md.defaultActionBindings).map(([k, v]) => [k, { ...v }]),
    ),
    activeStackId: md.defaultStackId ?? null,
    calibrationOverrides: md.defaultCalibration ? { ...md.defaultCalibration } : null,
    actionShapers: md.defaultActionShapers ? { ...md.defaultActionShapers } : null,
    interactionConfig: md.defaultInteractionConfig ? { ...md.defaultInteractionConfig } : null,
    recipe: md.defaultRecipe ?? null,
    coordinateGraph: md.defaultCoordinateGraph ?? null,
    updatedAtMs: Math.max(nowMs, (project.updatedAtMs || 0) + 1),
  };
}

export function isProjectLive(project: Pick<SpatialProjectConfigRecord, "lastSeenAtMs">, nowMs = Date.now()): boolean {
  return typeof project.lastSeenAtMs === "number" && nowMs - project.lastSeenAtMs < 65_000;
}

// ---------------------------------------------------------------------------
// Offline Browser Persistence Fallback (`localStorage`)
// ---------------------------------------------------------------------------

const PROJECTS_STORAGE_KEY = "spatial-tracker-projects-v1";
const projectListeners = new Set<() => void>();
const EMPTY_PROJECTS: SpatialProjectConfigRecord[] = [];
let cachedRaw: string | null | undefined;
let cachedProjects: SpatialProjectConfigRecord[] = EMPTY_PROJECTS;

export function subscribeStoredProjects(cb: () => void): () => void {
  projectListeners.add(cb);
  return () => projectListeners.delete(cb);
}

export function getServerProjects(): SpatialProjectConfigRecord[] {
  return EMPTY_PROJECTS;
}

export function getClientProjects(): SpatialProjectConfigRecord[] {
  if (typeof window === "undefined") return EMPTY_PROJECTS;
  try {
    const raw = window.localStorage.getItem(PROJECTS_STORAGE_KEY);
    if (raw === cachedRaw) return cachedProjects;
    cachedRaw = raw;
    if (!raw) {
      cachedProjects = EMPTY_PROJECTS;
      return cachedProjects;
    }
    const parsed = JSON.parse(raw) as unknown;
    cachedProjects = Array.isArray(parsed)
      ? (parsed.filter((p): p is SpatialProjectConfigRecord => Boolean(p && typeof p === "object" && typeof (p as { id?: unknown }).id === "string")))
      : EMPTY_PROJECTS;
    return cachedProjects;
  } catch {
    cachedProjects = EMPTY_PROJECTS;
    return cachedProjects;
  }
}

export function writeStoredProjects(next: SpatialProjectConfigRecord[]): void {
  cachedProjects = next;
  if (typeof window !== "undefined") {
    try {
      const serialized = JSON.stringify(next);
      cachedRaw = serialized;
      window.localStorage.setItem(PROJECTS_STORAGE_KEY, serialized);
    } catch {
      // ignore storage quota errors
    }
  }
  for (const cb of projectListeners) cb();
}

export function upsertStoredProject(record: SpatialProjectConfigRecord): SpatialProjectConfigRecord[] {
  const cur = getClientProjects();
  const exists = cur.some((p) => p.id === record.id);
  const next = exists
    ? cur.map((p) => (p.id === record.id ? record : p))
    : [record, ...cur];
  writeStoredProjects(next);
  return next;
}

export function removeStoredProject(projectId: string): SpatialProjectConfigRecord[] {
  const next = getClientProjects().filter((p) => p.id !== projectId);
  writeStoredProjects(next);
  return next;
}
