import {
  BROWSER_ENGINE_CATALOG,
  DEFAULT_MEDIAPIPE_WASM_BASE_URL,
  type CategoryId,
  type CategoryRoutingStatus,
  type CustomCategoryOutput,
  type EngineStatus,
  type RouterConfigMap,
  type SpatialAcousticState,
  type SpatialAffectState,
  type SpatialBiometricsState,
  type SpatialCalibrationConfig,
  type SpatialDepthField,
  type SpatialEdgeField,
  type SpatialFace,
  type SpatialGroundingState,
  type SpatialHand,
  type SpatialLineSegment,
  type SpatialMaskField,
  type SpatialNormalField,
  type SpatialObject,
  type SpatialOpticsState,
  type SpatialPointTrackState,
  type SpatialPose,
  type SpatialPreprocessMeta,
  type SpatialScene3DState,
  type SpatialWildlifeDocsState,
} from "../protocol";
import type { SpatialBinaryFieldEntry } from "../runtime/binary-field-codec";
import type {
  BrowserEnginePlugin,
  BrowserEngineRuntimeInfo,
  BrowserFramePatch,
  BrowserPluginAssetOptions,
  BrowserPluginContext,
} from "../core/plugin-types";
import {
  getModelUpstreamRequirements,
  resolveEffectiveModelParams,
} from "../core/serving-controls";
import { isBackendEngineId } from "../core/engine-id";
import { createDefaultBrowserPlugins } from "./browser-plugins";
import {
  recordBrowserDiagnosticEvent,
  summarizeMediaPipeError,
} from "./browser-plugins/mediapipe-runtime-guard";

export type BrowserRouterAssetOptions = BrowserPluginAssetOptions;
export type { BrowserEngineRuntimeInfo };

export interface BrowserFrameResult {
  hands?: SpatialHand[];
  face?: SpatialFace | null;
  faces?: SpatialFace[];
  pose?: SpatialPose | null;
  poses?: SpatialPose[];
  /** Internal upstream helper detections (e.g., pose/face feeding solo People Lock) — never leak into user overlays/status */
  helperPoses?: SpatialPose[];
  helperFaces?: SpatialFace[];
  helperHands?: SpatialHand[];
  depth?: SpatialDepthField | null;
  normals?: SpatialNormalField | null;
  edges?: SpatialEdgeField | null;
  lines?: SpatialLineSegment[];
  segmentation?: SpatialMaskField | null;
  objects?: SpatialObject[];
  preprocess?: SpatialPreprocessMeta | null;
  acoustic?: SpatialAcousticState | null;
  affect?: SpatialAffectState | null;
  biometrics?: SpatialBiometricsState | null;
  optics?: SpatialOpticsState | null;
  pointTrack?: SpatialPointTrackState | null;
  grounding?: SpatialGroundingState | null;
  scene3d?: SpatialScene3DState | null;
  wildlifeDocs?: SpatialWildlifeDocsState | null;
  customOutputs?: Record<string, CustomCategoryOutput>;
  activeEngines: Partial<Record<CategoryId, string>>;
  routingStatus: Record<string, CategoryRoutingStatus>;
  timingsMs: Record<string, number>;
  binaryFields?: SpatialBinaryFieldEntry[];
}

type TasksVisionMod = typeof import("@mediapipe/tasks-vision");

const BENIGN_MEDIAPIPE_STDERR_RE =
  /^(?:INFO:|WARNING: All log messages before absl::InitializeLog|I\d{4}\s|W\d{4}\s)|Created TensorFlow Lite XNNPACK delegate|Feedback manager requires a model|OpenGL error checking is disabled|gl_context\.cc|Successfully destroyed WebGL|\[[WI]:onnxruntime:|VerifyEachNodeIsAssignedToAnEp/i;

let mpFilterDepth = 0;
let originalConsoleError: typeof console.error | null = null;

function enterMediaPipeLogGuard(): void {
  if (typeof console === "undefined") return;
  mpFilterDepth += 1;
  if (mpFilterDepth === 1 && !originalConsoleError) {
    originalConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      const first = typeof args[0] === "string" ? args[0] : "";
      if (first && BENIGN_MEDIAPIPE_STDERR_RE.test(first)) {
        console.debug(...args);
        return;
      }
      originalConsoleError?.apply(console, args);
    };
  }
}

function exitMediaPipeLogGuard(): void {
  if (mpFilterDepth <= 0) return;
  mpFilterDepth -= 1;
  if (mpFilterDepth === 0 && originalConsoleError) {
    console.error = originalConsoleError;
    originalConsoleError = null;
  }
}

function runSyncWithMediaPipeGuard<T>(fn: () => T): T {
  enterMediaPipeLogGuard();
  try {
    return fn();
  } finally {
    exitMediaPipeLogGuard();
  }
}

async function runAsyncWithMediaPipeGuard<T>(fn: () => Promise<T>): Promise<T> {
  enterMediaPipeLogGuard();
  try {
    return await fn();
  } finally {
    exitMediaPipeLogGuard();
  }
}

/**
 * Pluggable Browser Perception Engine Router.
 *
 * - Dispatches purely via registered `BrowserEnginePlugin` instances (zero hardcoded if/elif!).
 * - Lazily dynamic-imports `@mediapipe/tasks-vision` & `onnxruntime-web` ONLY when active.
 * - Enforces Zero-Trust Model Switching:
 *   - `allowFallback = false` (Lab default) NEVER silently substitutes a fallback model!
 *   - `flushCategory(catId)` clears cached plugin outputs synchronously on model switch.
 *   - `sweepIdlePlugins(nowMs)` disposes heavy unused WASM/WebGPU plugins after `idleTtlMs`.
 */
export class BrowserPerceptionRouter {
  private visionPromise: Promise<unknown> | null = null;
  private mpModPromise: Promise<TasksVisionMod> | null = null;

  private analysisCanvas: HTMLCanvasElement | null = null;
  private analysisCtx: CanvasRenderingContext2D | null = null;

  private plugins = new Map<string, BrowserEnginePlugin>();
  private lastUsedAtMs = new Map<string, number>();
  private engineStatus = new Map<string, BrowserEngineRuntimeInfo>();
  private pluginCtx: BrowserPluginContext;

  constructor(
    private readonly assets: BrowserRouterAssetOptions = {},
    initialPlugins?: BrowserEnginePlugin[],
  ) {
    // Seed statuses for browser catalog entries (including non-plugin pure-TS entries like iou-tracker / webaudio-vad)
    for (const desc of BROWSER_ENGINE_CATALOG) {
      this.engineStatus.set(desc.id, {
        status: desc.status,
        detail: desc.statusDetail,
        avgLatencyMs: desc.avgLatencyMs ?? null,
      });
    }

    this.pluginCtx = {
      assets: this.assets,
      setStatus: (id, status, detail, latencyMs) => this.setStatus(id, status, detail, latencyMs),
      loadVisionFileset: () => this.loadVisionFileset(),
      runSyncGuarded: runSyncWithMediaPipeGuard,
      runAsyncGuarded: runAsyncWithMediaPipeGuard,
    };

    const list = initialPlugins ?? createDefaultBrowserPlugins();
    for (const plugin of list) {
      this.registerPlugin(plugin);
    }
  }

  registerPlugin(plugin: BrowserEnginePlugin): void {
    this.plugins.set(plugin.descriptor.id, plugin);
    if (!this.engineStatus.has(plugin.descriptor.id)) {
      this.engineStatus.set(plugin.descriptor.id, {
        status: plugin.descriptor.status,
        detail: plugin.descriptor.statusDetail,
        avgLatencyMs: plugin.descriptor.avgLatencyMs ?? null,
      });
    }
  }

  unregisterPlugin(id: string): void {
    const existing = this.plugins.get(id);
    if (existing) {
      existing.dispose();
      this.plugins.delete(id);
      this.lastUsedAtMs.delete(id);
    }
  }

  getPlugin(id: string): BrowserEnginePlugin | undefined {
    return this.plugins.get(id);
  }

  getRuntimeStatuses(): Record<string, BrowserEngineRuntimeInfo> {
    return Object.fromEntries(this.engineStatus.entries());
  }

  private setStatus(id: string, status: EngineStatus, detail: string, latencyMs?: number): void {
    const prev = this.engineStatus.get(id);
    const nextAvg =
      typeof latencyMs === "number"
        ? prev?.avgLatencyMs != null
          ? prev.avgLatencyMs * 0.8 + latencyMs * 0.2
          : latencyMs
        : prev?.avgLatencyMs ?? null;
    this.engineStatus.set(id, { status, detail, avgLatencyMs: nextAvg });
  }

  private async loadVisionFileset(): Promise<{ mp: TasksVisionMod; fileset: unknown }> {
    if (!this.mpModPromise) {
      this.mpModPromise = import("@mediapipe/tasks-vision");
    }
    const mp = await this.mpModPromise;
    if (!this.visionPromise) {
      const wasmBase = this.assets.wasmBaseUrl ?? DEFAULT_MEDIAPIPE_WASM_BASE_URL;
      this.visionPromise = mp.FilesetResolver.forVisionTasks(wasmBase).catch((err) => {
        this.visionPromise = null;
        throw err;
      });
    }
    const fileset = await this.visionPromise;
    return { mp, fileset };
  }

  private sampleDownscaledRgba(
    source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
    w = 160,
    h = 90,
  ): Uint8ClampedArray | null {
    if (typeof document === "undefined") return null;
    if (!this.analysisCanvas) {
      this.analysisCanvas = document.createElement("canvas");
      this.analysisCtx = this.analysisCanvas.getContext("2d", { willReadFrequently: true });
    }
    if (!this.analysisCtx) return null;
    if (this.analysisCanvas.width !== w || this.analysisCanvas.height !== h) {
      this.analysisCanvas.width = w;
      this.analysisCanvas.height = h;
    }
    try {
      this.analysisCtx.drawImage(source, 0, 0, w, h);
      return this.analysisCtx.getImageData(0, 0, w, h).data;
    } catch {
      return null;
    }
  }

  /**
   * Synchronously flushes any cached outputs / temporal buffers for plugins serving `categoryId`.
   * Called immediately when a user switches models in any zone so zero stale frames survive.
   */
  flushCategory(categoryId: CategoryId): void {
    for (const plugin of this.plugins.values()) {
      const serves =
        plugin.categoryId === categoryId ||
        Boolean(plugin.producesCategories?.includes(categoryId));
      if (serves) {
        plugin.flush?.();
      }
    }
  }

  /**
   * Disposes heavy browser plugins (MediaPipe WASM / WebGPU ONNX) idle longer than `idleTtlMs`
   * so switching models rapidly in Lab never leaks WebGL/WebGPU memory.
   */
  sweepIdlePlugins(nowMs: number, activeModelIds?: ReadonlySet<string>): string[] {
    const disposed: string[] = [];
    for (const [id, plugin] of this.plugins.entries()) {
      if (!plugin.idleTtlMs || !plugin.isLoaded()) continue;
      if (activeModelIds?.has(id)) continue;
      const lastUsed = this.lastUsedAtMs.get(id);
      if (lastUsed !== undefined && nowMs - lastUsed > plugin.idleTtlMs) {
        plugin.dispose();
        this.lastUsedAtMs.delete(id);
        this.setStatus(id, "lazy", "Unloaded after idle (reloads on demand)");
        disposed.push(id);
      }
    }
    return disposed;
  }

  /**
   * Pre-warms active browser WASM/WebGPU plugins (and browser fallbacks when backend is offline)
   * silently ahead of live camera start so Hands/Face are ready on Frame 0.
   */
  preloadActiveModels(
    router: RouterConfigMap,
    calibration?: SpatialCalibrationConfig,
  ): void {
    const targets = new Set<string>();
    for (const [rawCat, slot] of Object.entries(router)) {
      if (!slot) continue;
      const forcePreprocess = rawCat === "preprocess" && Boolean(calibration?.darkRoomBoost);
      if (!slot.enabled && !forcePreprocess) continue;
      if (slot.primaryEngineId.startsWith("browser:") && this.plugins.has(slot.primaryEngineId)) {
        targets.add(slot.primaryEngineId);
      } else if (slot.fallbackEngineId?.startsWith("browser:") && this.plugins.has(slot.fallbackEngineId)) {
        targets.add(slot.fallbackEngineId);
      }
    }
    // Always pre-warm MediaPipe Hands when hands are enabled (even as instant fallback)
    if (router.hands?.enabled && this.plugins.has("browser:mediapipe-hands")) {
      targets.add("browser:mediapipe-hands");
    }
    for (const pluginId of targets) {
      const plugin = this.plugins.get(pluginId);
      if (plugin && !plugin.isLoaded() && !plugin.isWarming()) {
        try {
          plugin.warmup?.(this.pluginCtx);
        } catch {
          // best-effort silent preload
        }
      }
    }
  }

  /**
   * Executes whichever categories are routed to browser plugins for this frame.
   */
  processFrame(params: {
    source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;
    timestampMs: number;
    router: RouterConfigMap;
    calibration: SpatialCalibrationConfig;
    backendAvailableIds: Set<string>;
    skipMediaPipe?: boolean;
    /**
     * When `false` (Lab modes: Gym, Sandbox, Compare), NEVER silently substitute a browser
     * fallback when a `backend:*` primary is unavailable — emit honest `unavailable` status instead.
     * Defaults to `true` only for legacy consumer callers that don't pass it.
     */
    allowFallback?: boolean;
    /** Optional pre-sampled RGBA buffer for headless tests */
    rgbaOverride?: Uint8ClampedArray | null;
    /** Demand-driven heavy signal subscriptions */
    requestedSignals?: ReadonlySet<string>;
    /** Optional backend hands/face already available this tick (feeds browser:depth-proxy in hybrid stacks!) */
    externalHands?: SpatialHand[];
    externalFace?: SpatialFace | null;
    /** Modalities currently sleeping at 0% GPU because a Spatial Recipe gate hasn't woken them */
    gatedSleepCategories?: ReadonlySet<CategoryId>;
    /** Modalities temporarily woken by a Spatial Recipe `enableModalities` gate */
    gatedWakeCategories?: ReadonlySet<CategoryId>;
  }): BrowserFrameResult {
    const {
      source,
      timestampMs,
      router,
      calibration,
      backendAvailableIds,
      skipMediaPipe = false,
      allowFallback = true,
      rgbaOverride,
      requestedSignals,
      externalHands,
      externalFace,
      gatedSleepCategories,
      gatedWakeCategories,
    } = params;

    const out: BrowserFrameResult = {
      activeEngines: {},
      routingStatus: {},
      timingsMs: {},
    };

    const srcW =
      typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement
        ? source.videoWidth
        : typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement
          ? source.naturalWidth
          : (source as { width?: number }).width ?? 0;
    const srcH =
      typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement
        ? source.videoHeight
        : typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement
          ? source.naturalHeight
          : (source as { height?: number }).height ?? 0;
    const aspectRatio = srcW > 0 && srcH > 0 ? srcW / srcH : 16 / 9;

    // Resolve desired browser plugin ID per enabled category
    const requestedByCategory = new Map<
      CategoryId,
      { primaryId: string; resolvedId: string; isFallback: boolean }
    >();

    for (const [rawCat, slot] of Object.entries(router)) {
      if (!slot) continue;
      const cat = rawCat as CategoryId;
      if (gatedSleepCategories?.has(cat)) continue;
      const forcePreprocess = cat === "preprocess" && Boolean(calibration.darkRoomBoost);
      const gateWoken = Boolean(gatedWakeCategories?.has(cat));
      if (!slot.enabled && !forcePreprocess && !gateWoken) continue;

      const primaryId =
        forcePreprocess && !slot.primaryEngineId.startsWith("browser:") && !backendAvailableIds.has(slot.primaryEngineId)
          ? "browser:canvas-clahe-gamma"
          : slot.primaryEngineId;

      if (primaryId.startsWith("browser:")) {
        if (this.plugins.has(primaryId)) {
          requestedByCategory.set(cat, { primaryId, resolvedId: primaryId, isFallback: false });
        }
        continue;
      }

      if (!backendAvailableIds.has(primaryId)) {
        if (allowFallback && slot.fallbackEngineId?.startsWith("browser:") && this.plugins.has(slot.fallbackEngineId)) {
          requestedByCategory.set(cat, {
            primaryId,
            resolvedId: slot.fallbackEngineId,
            isFallback: true,
          });
        } else if (!allowFallback) {
          out.routingStatus[cat] = {
            requestedModelId: primaryId,
            actualModelId: null,
            runtimeTag: "Local",
            state: "unavailable",
            epoch: 0,
            latencyMs: null,
            reason: "Selected local model is unavailable (fallback blocked in Lab)",
            framesFromModel: 0,
          };
        }
      }
    }

    // Declarative Upstream Helper Resolution (zero UI/overlay/status leak!):
    // Consumer categories like `subjects`, `affect`, and `biometrics` declare upstream signals
    // they require when their upstream categories are disabled.
    const helperOnlyCats = new Set<CategoryId>();
    const addBrowserHelper = (cat: CategoryId, pluginId: string) => {
      if (requestedByCategory.has(cat)) return;
      if (router[cat]?.enabled && isBackendEngineId(router[cat].primaryEngineId) && backendAvailableIds.has(router[cat].primaryEngineId)) {
        return;
      }
      if (!this.plugins.has(pluginId)) return;
      requestedByCategory.set(cat, {
        primaryId: pluginId,
        resolvedId: pluginId,
        isFallback: false,
      });
      helperOnlyCats.add(cat);
    };

    for (const [cat, slot] of Object.entries(router)) {
      if (!slot?.enabled) continue;
      const resolvedBrowser = requestedByCategory.get(cat)?.resolvedId;
      const isPureTsSubjects =
        cat === "subjects" &&
        (slot.primaryEngineId === "browser:iou-tracker" ||
          (!backendAvailableIds.has(slot.primaryEngineId) && allowFallback));
      const effectiveModelId = resolvedBrowser ?? (isPureTsSubjects ? "browser:iou-tracker" : null);
      if (!effectiveModelId) continue;

      const req = getModelUpstreamRequirements(cat, effectiveModelId);
      if (!req?.browserHelpers || req.browserHelpers.length === 0) continue;
      const alreadySatisfied =
        req.satisfiedByCategories.length > 0 &&
        req.satisfiedByCategories.some((upCat) => {
          const upSlot = router[upCat];
          if (!upSlot?.enabled) return false;
          if (upSlot.primaryEngineId.startsWith("browser:")) return true;
          return backendAvailableIds.has(upSlot.primaryEngineId);
        });
      if (alreadySatisfied) continue;
      for (const h of req.browserHelpers) {
        addBrowserHelper(h.category, h.pluginId);
      }
    }

    // Group categories by unique plugin ID (preserves single-pass Holistic, ensures preprocess runs first)
    const executionOrder: Array<{ plugin: BrowserEnginePlugin; categories: CategoryId[] }> = [];
    const grouped = new Map<string, CategoryId[]>();
    for (const [cat, info] of requestedByCategory.entries()) {
      const list = grouped.get(info.resolvedId) ?? [];
      list.push(cat);
      grouped.set(info.resolvedId, list);
    }

    // Sort: preprocess first (mutates shared rgba160), then hands/face/pose, then geometry/depth, then affect/biometrics/optics/pointTrack
    const priorityOf = (p: BrowserEnginePlugin): number => {
      if (p.categoryId === "preprocess") return 0;
      if (p.categoryId === "hands" || p.categoryId === "face" || p.categoryId === "pose") return 10;
      if (p.categoryId === "geometry") return 20;
      if (p.categoryId === "depth") return 30;
      if (p.categoryId === "affect" || p.categoryId === "biometrics") return 35;
      return 40;
    };

    for (const [pluginId, categories] of grouped.entries()) {
      const plugin = this.plugins.get(pluginId);
      if (!plugin) continue;
      if (skipMediaPipe && plugin.skipOnProceduralCanvas) continue;
      executionOrder.push({ plugin, categories });
    }
    executionOrder.sort((a, b) => priorityOf(a.plugin) - priorityOf(b.plugin));

    const needsRgba = executionOrder.some(({ plugin }) => Boolean(plugin.needsRgba));
    const rgba160 = needsRgba
      ? rgbaOverride !== undefined
        ? rgbaOverride
        : this.sampleDownscaledRgba(source, 160, 90)
      : null;

    const isolateSingleOperator =
      Boolean(router.subjects?.enabled) && calibration.operatorLockMode !== "multi-user";

    for (const { plugin, categories } of executionOrder) {
      this.lastUsedAtMs.set(plugin.descriptor.id, timestampMs);
      const rawModelParams = resolveEffectiveModelParams(
        plugin.categoryId,
        plugin.descriptor.id,
        calibration.modelParams,
      );
      // When isolating a single operator in browser fallback mode, ensure MediaPipe Hands/Face
      // inspect up to 4 slots so background bystanders never steal the top-2 slots before MultiSubjectTracker filters.
      const modelParams =
        isolateSingleOperator && plugin.descriptor.id === "browser:mediapipe-hands"
          ? {
              ...rawModelParams,
              maxHands: Math.max(4, Number(rawModelParams?.maxHands ?? 2)),
            }
          : isolateSingleOperator && plugin.descriptor.id === "browser:mediapipe-face"
            ? {
                ...rawModelParams,
                maxFaces: Math.max(4, Number(rawModelParams?.maxFaces ?? 2)),
              }
            : rawModelParams;
      let patch: BrowserFramePatch | null = null;
      try {
        patch = plugin.runFrame(
          {
            source,
            timestampMs,
            calibration,
            aspectRatio,
            rgba160,
            skipMediaPipe,
            handsSoFar:
              out.hands && out.hands.length > 0
                ? out.hands
                : out.helperHands && out.helperHands.length > 0
                  ? out.helperHands
                  : externalHands,
            faceSoFar: out.face ?? out.helperFaces?.[0] ?? externalFace ?? null,
            facesSoFar: out.faces ?? out.helperFaces ?? (externalFace ? [externalFace] : undefined),
            modelParams,
            requestedCategories: new Set(categories),
            requestedSignals,
          },
          this.pluginCtx,
        );
      } catch (err) {
        const reason = summarizeMediaPipeError(err);
        recordBrowserDiagnosticEvent({
          level: "error",
          source: plugin.descriptor.id,
          event: "plugin_exception",
          message: `Uncaught plugin error in ${plugin.descriptor.id}: ${reason}`,
        });
        this.pluginCtx.setStatus(plugin.descriptor.id, "error", reason);
        const routingStatus: Record<string, CategoryRoutingStatus> = {};
        for (const cat of categories) {
          routingStatus[cat] = {
            requestedModelId: plugin.descriptor.id,
            actualModelId: null,
            runtimeTag: plugin.descriptor.runtimeTag ?? "Browser",
            state: "unavailable",
            epoch: 0,
            latencyMs: null,
            reason,
            framesFromModel: 0,
            signature: plugin.descriptor.signature,
          };
        }
        patch = { routingStatus };
      }
      if (!patch) continue;
      this.mergePatchForCategories(out, patch, categories, requestedByCategory, helperOnlyCats);
    }

    return out;
  }

  private mergePatchForCategories(
    out: BrowserFrameResult,
    patch: BrowserFramePatch,
    categories: CategoryId[],
    requestedByCategory: Map<CategoryId, { primaryId: string; resolvedId: string; isFallback: boolean }>,
    helperOnlyCats: ReadonlySet<CategoryId>,
  ): void {
    const userCats = new Set<CategoryId>(categories.filter((c) => !helperOnlyCats.has(c)));
    const allCatSet = new Set<CategoryId>(categories);

    // Internal helper detections feed downstream consumer categories (subjects, affect, biometrics)
    // without leaking into disabled user overlays, activeEngines, or routingStatus.
    if (allCatSet.has("hands") && helperOnlyCats.has("hands") && patch.hands) {
      out.helperHands = patch.hands;
    }
    if (allCatSet.has("face") && helperOnlyCats.has("face")) {
      const hf = patch.faces ?? (patch.face ? [patch.face] : undefined);
      if (hf) out.helperFaces = hf;
    }
    if (allCatSet.has("pose") && helperOnlyCats.has("pose")) {
      const hp = patch.poses ?? (patch.pose ? [patch.pose] : undefined);
      if (hp) out.helperPoses = hp;
    }

    if (patch.hands !== undefined && userCats.has("hands")) out.hands = patch.hands;
    if (patch.face !== undefined && userCats.has("face")) out.face = patch.face;
    if (patch.faces !== undefined && userCats.has("face")) out.faces = patch.faces;
    if (patch.pose !== undefined && userCats.has("pose")) out.pose = patch.pose;
    if (patch.poses !== undefined && userCats.has("pose")) out.poses = patch.poses;
    if (patch.depth !== undefined && userCats.has("depth")) out.depth = patch.depth;
    if (patch.normals !== undefined && (userCats.has("depth") || userCats.has("geometry"))) out.normals = patch.normals;
    if (patch.edges !== undefined && userCats.has("geometry")) out.edges = patch.edges;
    if (patch.lines !== undefined && userCats.has("geometry")) out.lines = patch.lines;
    if (patch.segmentation !== undefined && userCats.has("segmentation")) out.segmentation = patch.segmentation;
    if (patch.objects !== undefined && userCats.has("objects")) out.objects = patch.objects;
    if (patch.preprocess !== undefined && userCats.has("preprocess")) out.preprocess = patch.preprocess;
    if (patch.acoustic !== undefined && userCats.has("acoustic")) out.acoustic = patch.acoustic;
    if (patch.affect !== undefined && userCats.has("affect")) out.affect = patch.affect;
    if (patch.biometrics !== undefined && userCats.has("biometrics")) out.biometrics = patch.biometrics;
    if (patch.optics !== undefined && userCats.has("optics")) out.optics = patch.optics;
    if (patch.pointTrack !== undefined && userCats.has("pointTrack")) out.pointTrack = patch.pointTrack;
    if (patch.grounding !== undefined && userCats.has("grounding")) out.grounding = patch.grounding;
    if (patch.scene3d !== undefined && userCats.has("scene3d")) out.scene3d = patch.scene3d;
    if (patch.wildlifeDocs !== undefined && userCats.has("wildlifeDocs")) out.wildlifeDocs = patch.wildlifeDocs;
    if (patch.customOutputs) {
      out.customOutputs = { ...(out.customOutputs ?? {}), ...patch.customOutputs };
    }
    if (patch.timingsMs) {
      for (const [engId, ms] of Object.entries(patch.timingsMs)) {
        const isOnlyHelper = categories.every((c) => helperOnlyCats.has(c));
        if (!isOnlyHelper) out.timingsMs[engId] = ms;
      }
    }
    if (patch.binaryFields && patch.binaryFields.length > 0) {
      const isOnlyHelper = categories.every((c) => helperOnlyCats.has(c));
      if (!isOnlyHelper) {
        if (!out.binaryFields) out.binaryFields = [];
        out.binaryFields.push(...patch.binaryFields);
      }
    }

    for (const cat of userCats) {
      const req = requestedByCategory.get(cat);
      const activeEng = patch.activeEngines?.[cat];
      if (activeEng) {
        out.activeEngines[cat] = activeEng;
      }
      const status = patch.routingStatus?.[cat];
      if (status) {
        out.routingStatus[cat] = req?.isFallback
          ? {
              ...status,
              requestedModelId: req.primaryId,
              state: status.state === "live" ? "fallback" : status.state,
              reason: `Fallback active (${req.primaryId} offline)`,
            }
          : status;
      }
    }
  }

  dispose(): void {
    runSyncWithMediaPipeGuard(() => {
      for (const plugin of this.plugins.values()) {
        try {
          plugin.dispose();
        } catch {
          // ignore
        }
      }
    });
    this.lastUsedAtMs.clear();
  }
}
