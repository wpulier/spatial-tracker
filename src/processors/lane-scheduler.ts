import {
  ALL_MODALITIES,
  type CategoryId,
  type CategoryRoutingStatus,
  type CustomCategoryOutput,
  type EngineLane,
  type ModalityFrameTiming,
  type RouterEngineDescriptor,
  type SpatialFrame,
  type SpatialTrackerConfig,
} from "../protocol";
import { getModelById } from "../core/registry";
import { isBackendEngineId } from "../core/engine-id";
import {
  getModelUpstreamRequirements,
  getPreferredInputWidthForModel,
} from "../core/serving-controls";
import type { BackendInferResponse } from "../sources/backend-client";

export type BackendLaneId = "fast" | "medium" | "heavy";

export const BACKEND_LANE_IDS: readonly BackendLaneId[] = ["fast", "medium", "heavy"] as const;

/**
 * Backend plugins that are strictly on-demand (triggered by explicit user endpoints like
 * `/api/grounding`, `/api/scene3d/capture`) or audio-only (`/api/audio`, `/api/audio/transcribe`).
 * Never waste HTTP video-frame polling on them!
 */
export const NON_VIDEO_POLL_BACKEND_IDS: ReadonlySet<string> = new Set([
  "backend:mlx-molmo",
  "backend:mlx-qwen-grounding",
  "backend:apple-sharp-splat",
  "backend:vggt-3d",
  "backend:yamnet-events",
  "backend:mlx-moonshine",
  "backend:mlx-parakeet-tdt",
  "backend:silero-vad",
  "backend:light-asd",
]);

export const BACKEND_LANE_CONFIG: Record<
  BackendLaneId,
  { minIntervalMs: number; ttlMs: number; maxWidth: number; maxHeight: number; jpegQuality: number }
> = {
  // Fast lane unlocked to 60Hz (16ms in-flight gated — latest-frame-wins backpressure!)
  fast: { minIntervalMs: 16, ttlMs: 1200, maxWidth: 512, maxHeight: 288, jpegQuality: 0.78 },
  medium: { minIntervalMs: 40, ttlMs: 2200, maxWidth: 512, maxHeight: 288, jpegQuality: 0.8 },
  heavy: { minIntervalMs: 140, ttlMs: 4200, maxWidth: 640, maxHeight: 360, jpegQuality: 0.82 },
};

export interface BackendLanePlan {
  lane: BackendLaneId;
  tasks: string[];
  modalities: CategoryId[];
  /** Internal upstream helper categories scheduled purely to feed consumer models like `subjects` */
  helperModalities: CategoryId[];
  engines: Record<string, string>;
  minIntervalMs: number;
  ttlMs: number;
  /** Adaptive optimal capture width requested by the highest-precision model in this lane */
  targetWidth: number;
  targetHeight: number;
  jpegQuality: number;
}

const NATIVE_ANE_ENGINE_TO_TASK: Record<string, string> = {
  "backend:apple-vision-hands": "hands",
  "backend:apple-vision-face": "face",
  "backend:apple-vision-body2d": "body2d",
  "backend:apple-vision-body3d": "body3d",
  "backend:apple-vision-seg": "seg",
  "backend:apple-vision-person-instances": "person-instances",
  "backend:apple-vision-foreground-lift": "foreground",
  "backend:apple-vision-flow": "flow",
  "backend:apple-vision-ocr": "ocr",
  "backend:apple-vision-saliency": "saliency",
  "backend:apple-vision-aesthetics": "aesthetics",
  "backend:apple-vision-animal-pose": "animal-pose",
  "backend:apple-vision-document": "document",
  "backend:apple-vision-track": "track-object",
  "backend:apple-vision-barcodes": "barcodes",
  "backend:apple-vision-classify": "scene-classify",
  "backend:da2-coreml": "coreml-depth-v2",
  "backend:da3-coreml": "coreml-depth",
  "backend:apple-depth-pro": "coreml-depth-pro",
};

function mapDescriptorLane(lane?: EngineLane): BackendLaneId {
  if (lane === "fast-60hz") return "fast";
  if (lane === "slow-3hz" || lane === "on-demand") return "heavy";
  return "medium";
}

/**
 * Returns the exact Apple Vision ANE `--tasks` list for `apple-vision-worker --camera`
 * based on currently enabled ANE modalities in `cfg.router`.
 */
export function extractNativeAneCameraTasks(cfg: SpatialTrackerConfig): {
  tasks: string[];
  signature: string;
} {
  const tasks: string[] = [];
  for (const [mod, slot] of Object.entries(cfg.router)) {
    if (!slot?.enabled) continue;
    const mapped = NATIVE_ANE_ENGINE_TO_TASK[slot.primaryEngineId];
    if (mapped && !tasks.includes(mapped)) {
      tasks.push(mapped);
    }
    void mod;
  }
  // Keep Stage-0 single-operator isolation alive when `subjects` is enabled on native-ane
  if (cfg.router.subjects?.enabled) {
    for (const isoTask of ["person-instances", "body2d"] as const) {
      if (!tasks.includes(isoTask)) {
        tasks.push(isoTask);
      }
    }
  }
  const sorted = [...tasks].sort();
  return { tasks: sorted, signature: sorted.join(",") };
}

function classifySingleCategory(
  cat: CategoryId,
  engineId: string,
  extraCatalog?: readonly RouterEngineDescriptor[],
): { lane: BackendLaneId; task: string } | null {
  if (!isBackendEngineId(engineId)) return null;
  if (NON_VIDEO_POLL_BACKEND_IDS.has(engineId)) return null;

  // Dynamic plugin metadata check first (handles custom categories & self-describing models!)
  const desc = getModelById(engineId, extraCatalog);
  if (desc?.lane === "on-demand") return null;
  if (desc?.backendTask) {
    return {
      lane: mapDescriptorLane(desc.lane),
      task: desc.backendTask,
    };
  }

  switch (cat) {
    case "preprocess":
      return engineId === "backend:zero-dce-plus"
        ? { lane: "medium", task: "preprocess" }
        : { lane: "fast", task: "preprocess" };

    case "hands":
      if (engineId === "backend:mediapipe-hands") return { lane: "fast", task: "mediapipe-hands" };
      if (engineId === "backend:wilor-mini") return { lane: "medium", task: "wilor-mini" };
      if (engineId === "backend:hamba") return { lane: "medium", task: "hands" };
      return { lane: "fast", task: "hands" };

    case "face":
      if (engineId === "backend:insightface-reid") return { lane: "heavy", task: "insightface" };
      if (
        engineId === "backend:unigaze" ||
        engineId === "backend:l2cs-gaze" ||
        engineId === "backend:gaze-lle" ||
        engineId === "backend:3ddfa-v3"
      ) {
        return { lane: "medium", task: "gaze" };
      }
      return { lane: "fast", task: "face" };

    case "pose":
      if (engineId === "backend:arkit-vmc-body") return { lane: "fast", task: "arkit-vmc" };
      if (engineId === "backend:pear-smplx") return { lane: "medium", task: "pear-smplx" };
      if (engineId === "backend:nlf-s") return { lane: "medium", task: "nlf-s" };
      if (engineId === "backend:sat-hmr") return { lane: "medium", task: "sat-hmr" };
      if (engineId === "backend:rtmw3d") return { lane: "medium", task: "rtmw3d" };
      if (engineId === "backend:rtmo") return { lane: "medium", task: "rtmo" };
      if (engineId === "backend:apple-vision-body2d") return { lane: "fast", task: "body2d" };
      return { lane: "medium", task: "body3d" };

    case "segmentation":
      if (engineId === "backend:apple-vision-person-instances") return { lane: "fast", task: "person-instances" };
      if (engineId === "backend:apple-vision-foreground-lift") return { lane: "fast", task: "foreground" };
      if (engineId === "backend:apple-vision-seg") return { lane: "fast", task: "seg" };
      if (engineId === "backend:rvm") return { lane: "medium", task: "rvm" };
      if (engineId === "backend:birefnet-lite") return { lane: "heavy", task: "birefnet" };
      if (engineId === "backend:sapiens-parts") return { lane: "heavy", task: "sapiens-parts" };
      return { lane: "heavy", task: "seg" };

    case "depth":
      if (engineId === "backend:da2-coreml" || engineId === "backend:da2-metric-indoor") {
        return { lane: "fast", task: "depth" };
      }
      return { lane: "medium", task: "depth" };

    case "objects":
      if (engineId === "backend:apriltag-aruco") return { lane: "fast", task: "apriltag" };
      if (engineId === "backend:yoloe-26") return { lane: "heavy", task: "yoloe-26" };
      if (engineId === "backend:yoloe-26m") return { lane: "heavy", task: "yoloe-26m" };
      if (engineId === "backend:yolo26") return { lane: "medium", task: "yolo26" };
      return { lane: "medium", task: "objects" };

    case "motion":
      if (engineId === "backend:apple-vision-flow" || engineId === "backend:neuflow-v2") {
        return { lane: "medium", task: "flow" };
      }
      return { lane: "fast", task: "flow" };

    case "geometry":
      if (engineId === "backend:neuflow-v2") return { lane: "medium", task: "flow" };
      if (engineId === "backend:dsine-normals") return { lane: "medium", task: "geometry" };
      return { lane: "fast", task: "geometry" };

    case "semantics":
      if (engineId === "backend:apple-vision-ocr") return { lane: "fast", task: "ocr" };
      if (engineId === "backend:apple-vision-barcodes") return { lane: "fast", task: "barcodes" };
      if (engineId === "backend:apple-vision-classify") return { lane: "fast", task: "scene-classify" };
      return { lane: "heavy", task: "vlm" };

    case "subjects":
    case "audio":
    case "acoustic":
    case "grounding":
    case "scene3d":
      return null;

    case "affect":
      return { lane: "medium", task: "affect" };

    case "biometrics":
      return { lane: "medium", task: "biometrics" };

    case "optics":
      if (engineId === "backend:apple-vision-saliency") return { lane: "fast", task: "saliency" };
      if (engineId === "backend:apple-vision-aesthetics") return { lane: "medium", task: "aesthetics" };
      return { lane: "fast", task: "optics" };

    case "pointTrack":
      if (engineId === "backend:apple-vision-track") return { lane: "fast", task: "track-object" };
      if (engineId === "backend:opencv-csrt-track") return { lane: "fast", task: "pointTrack" };
      return { lane: "medium", task: "pointTrack" };

    case "wildlifeDocs":
      if (engineId === "backend:apple-vision-animal-pose") return { lane: "fast", task: "animal-pose" };
      if (engineId === "backend:apple-vision-document") return { lane: "medium", task: "document" };
      return { lane: "medium", task: "wildlifeDocs" };

    default:
      // Any custom backend category auto-routes cleanly to its descriptor lane + task = categoryId!
      return {
        lane: mapDescriptorLane(desc?.lane),
        task: cat,
      };
  }
}

export function classifyBackendLane(
  cat: CategoryId,
  engineId: string,
  extraCatalog?: readonly RouterEngineDescriptor[],
): BackendLaneId | null {
  if (cat === "subjects" && isBackendEngineId(engineId)) return "fast";
  return classifySingleCategory(cat, engineId, extraCatalog)?.lane ?? null;
}

/**
 * Splits active `backend:*` categories (both 20 built-ins and custom registered categories)
 * into 3 decoupled concurrent execution lanes (`fast`, `medium`, `heavy`), automatically
 * attaching declared internal upstream helpers (e.g., person/face detectors for solo `subjects`)
 * without leaking helper overlays or telemetry into disabled user categories.
 */
export function classifyBackendTasksByLane(
  cfg: SpatialTrackerConfig,
  opts?: {
    ghostHandsBackendEngineId?: string | null;
    excludeNativeAneEngines?: boolean;
    excludeCategories?: ReadonlySet<CategoryId>;
    /** Modalities currently sleeping at 0% GPU because a Spatial Recipe gate hasn't woken them */
    gatedSleepCategories?: ReadonlySet<CategoryId>;
    /** Modalities temporarily woken by a Spatial Recipe `enableModalities` gate (even if slot starts OFF) */
    gatedWakeCategories?: ReadonlySet<CategoryId>;
    extraCatalog?: readonly RouterEngineDescriptor[];
    availableBackendIds?: ReadonlySet<string>;
  },
): Record<BackendLaneId, BackendLanePlan> {
  const mkPlan = (lane: BackendLaneId): BackendLanePlan => ({
    lane,
    tasks: [],
    modalities: [],
    helperModalities: [],
    engines: {},
    minIntervalMs: BACKEND_LANE_CONFIG[lane].minIntervalMs,
    ttlMs: BACKEND_LANE_CONFIG[lane].ttlMs,
    targetWidth: 0,
    targetHeight: 0,
    jpegQuality: BACKEND_LANE_CONFIG[lane].jpegQuality,
  });

  const plans: Record<BackendLaneId, BackendLanePlan> = {
    fast: mkPlan("fast"),
    medium: mkPlan("medium"),
    heavy: mkPlan("heavy"),
  };

  // Iterate all router keys (built-ins + any custom registered categories)
  const seenCats = new Set<string>(ALL_MODALITIES);
  const allCats: CategoryId[] = [...ALL_MODALITIES];
  for (const key of Object.keys(cfg.router)) {
    if (!seenCats.has(key)) {
      seenCats.add(key);
      allCats.push(key);
    }
  }

  for (const cat of allCats) {
    if (opts?.excludeCategories?.has(cat)) continue;
    if (opts?.gatedSleepCategories?.has(cat)) continue;
    const slot = cfg.router[cat];
    const forcePreprocess = cat === "preprocess" && cfg.calibration.darkRoomBoost;
    const gateWoken = Boolean(opts?.gatedWakeCategories?.has(cat));
    if (!slot?.enabled && !forcePreprocess && !gateWoken) continue;

    const engId =
      forcePreprocess && !slot?.enabled
        ? "backend:opencv-clahe-gamma"
        : slot?.primaryEngineId ?? "";

    if (!isBackendEngineId(engId)) continue;
    if (opts?.excludeNativeAneEngines && NATIVE_ANE_ENGINE_TO_TASK[engId]) {
      continue;
    }

    const classified = classifySingleCategory(cat, engId, opts?.extraCatalog);
    if (!classified) continue;

    const bucket = plans[classified.lane];
    if (!bucket.tasks.includes(classified.task)) {
      bucket.tasks.push(classified.task);
    }
    if (!bucket.modalities.includes(cat)) {
      bucket.modalities.push(cat);
    }
    bucket.engines[cat] = engId;
    const prefW = getPreferredInputWidthForModel(cat, engId, cfg.calibration.modelParams);
    if (prefW > bucket.targetWidth) {
      bucket.targetWidth = prefW;
      bucket.targetHeight = Math.max(180, Math.round((prefW * 9) / 16));
      bucket.jpegQuality = prefW >= 768 ? 0.86 : prefW >= 640 ? 0.82 : 0.78;
    }
  }

  if (
    opts?.ghostHandsBackendEngineId &&
    isBackendEngineId(opts.ghostHandsBackendEngineId) &&
    !plans.fast.modalities.includes("hands") &&
    !plans.medium.modalities.includes("hands")
  ) {
    const c = classifySingleCategory("hands", opts.ghostHandsBackendEngineId, opts.extraCatalog);
    if (c) {
      if (!plans[c.lane].tasks.includes(c.task)) plans[c.lane].tasks.push(c.task);
      plans[c.lane].modalities.push("hands");
      plans[c.lane].engines.hands = opts.ghostHandsBackendEngineId;
    }
  }

  // Declarative backend helper resolution for consumer/fusion categories (e.g., Solo Multi-Person Lock!)
  const hasAvailFilter = Boolean(opts?.availableBackendIds && opts.availableBackendIds.size > 0);
  const isBackendReady = (id: string) => !hasAvailFilter || opts!.availableBackendIds!.has(id);

  if (
    (cfg.router.subjects?.enabled || opts?.gatedWakeCategories?.has("subjects")) &&
    isBackendEngineId(cfg.router.subjects?.primaryEngineId) &&
    !opts?.excludeCategories?.has("subjects") &&
    !opts?.gatedSleepCategories?.has("subjects")
  ) {
    const subjEng = cfg.router.subjects.primaryEngineId;
    const req = getModelUpstreamRequirements("subjects", subjEng);
    const anyUpstreamActive = Boolean(
      req?.satisfiedByCategories.some((upCat) => {
        const s = cfg.router[upCat];
        return Boolean(s?.enabled && isBackendEngineId(s.primaryEngineId));
      }),
    );

    if (req?.backendHelpers && !anyUpstreamActive) {
      for (const helper of req.backendHelpers) {
        // Never overwrite an explicitly user-enabled category or already-scheduled engine
        const userSlot = cfg.router[helper.category];
        if (userSlot?.enabled && isBackendEngineId(userSlot.primaryEngineId)) continue;

        let chosenEng = helper.engineId;
        let chosenTask = helper.task;
        if (!isBackendReady(chosenEng)) {
          if (helper.fallbackEngineId && helper.fallbackTask && isBackendReady(helper.fallbackEngineId)) {
            chosenEng = helper.fallbackEngineId;
            chosenTask = helper.fallbackTask;
          } else if (helper.optional) {
            continue;
          }
        }
        if (opts?.excludeNativeAneEngines && NATIVE_ANE_ENGINE_TO_TASK[chosenEng]) continue;

        const targetLane: BackendLaneId =
          chosenEng === "backend:yolo26" ? "medium" : helper.lane;
        const bucket = plans[targetLane];
        if (bucket.engines[helper.category]) continue;
        if (!bucket.tasks.includes(chosenTask)) bucket.tasks.push(chosenTask);
        bucket.engines[helper.category] = chosenEng;
        if (!bucket.helperModalities.includes(helper.category)) {
          bucket.helperModalities.push(helper.category);
        }
        const prefW = getPreferredInputWidthForModel(helper.category, chosenEng, cfg.calibration.modelParams);
        if (prefW > bucket.targetWidth) {
          bucket.targetWidth = prefW;
          bucket.targetHeight = Math.max(180, Math.round((prefW * 9) / 16));
        }
      }
    }

    // Attach `subjects` to every active backend lane carrying person/face/seg tasks (or fast lane if solo)
    let attached = false;
    for (const laneId of BACKEND_LANE_IDS) {
      if (plans[laneId].tasks.length > 0) {
        if (!plans[laneId].tasks.includes("subjects")) plans[laneId].tasks.push("subjects");
        if (!plans[laneId].modalities.includes("subjects")) plans[laneId].modalities.push("subjects");
        plans[laneId].engines.subjects = subjEng;
        attached = true;
      }
    }
    if (!attached) {
      plans.fast.tasks.push("subjects");
      plans.fast.modalities.push("subjects");
      plans.fast.engines.subjects = subjEng;
    }
  }

  for (const laneId of BACKEND_LANE_IDS) {
    const p = plans[laneId];
    if (p.targetWidth === 0) {
      p.targetWidth = BACKEND_LANE_CONFIG[laneId].maxWidth;
      p.targetHeight = BACKEND_LANE_CONFIG[laneId].maxHeight;
    }
  }

  return plans;
}

interface ModalityCacheSlot {
  epoch: number;
  atMs: number;
  ttlMs: number;
  engineId: string | null;
  framesFromModel: number;
  routingStatus?: CategoryRoutingStatus;
  timingsMs: Record<string, number>;
  hands?: SpatialFrame["hands"];
  face?: SpatialFrame["face"];
  faces?: SpatialFrame["faces"];
  pose?: SpatialFrame["pose"];
  poses?: SpatialFrame["poses"];
  subjects?: SpatialFrame["subjects"];
  primarySubjectId?: SpatialFrame["primarySubjectId"];
  depth?: SpatialFrame["depth"];
  normals?: SpatialFrame["normals"];
  segmentation?: SpatialFrame["segmentation"];
  instanceMasks?: SpatialFrame["instanceMasks"];
  bodyParts?: SpatialFrame["bodyParts"];
  edges?: SpatialFrame["edges"];
  lines?: SpatialFrame["lines"];
  objects?: SpatialFrame["objects"];
  motionFlow?: SpatialFrame["motionFlow"];
  trackedPoints?: SpatialFrame["trackedPoints"];
  semantics?: SpatialFrame["semantics"];
  audio?: SpatialFrame["audio"];
  calibration3d?: SpatialFrame["calibration3d"];
  preprocess?: SpatialFrame["preprocess"];
  acoustic?: SpatialFrame["acoustic"];
  affect?: SpatialFrame["affect"];
  biometrics?: SpatialFrame["biometrics"];
  optics?: SpatialFrame["optics"];
  pointTrack?: SpatialFrame["pointTrack"];
  grounding?: SpatialFrame["grounding"];
  scene3d?: SpatialFrame["scene3d"];
  wildlifeDocs?: SpatialFrame["wildlifeDocs"];
  customOutput?: CustomCategoryOutput;
  sourceFrameId?: number;
  captureTsMs?: number;
  latencyMs?: number;
}

export interface MergedBackendSnapshot {
  hands?: SpatialFrame["hands"];
  face?: SpatialFrame["face"];
  faces?: SpatialFrame["faces"];
  pose?: SpatialFrame["pose"];
  poses?: SpatialFrame["poses"];
  subjects?: SpatialFrame["subjects"];
  primarySubjectId?: SpatialFrame["primarySubjectId"];
  depth?: SpatialFrame["depth"];
  normals?: SpatialFrame["normals"];
  segmentation?: SpatialFrame["segmentation"];
  instanceMasks?: SpatialFrame["instanceMasks"];
  bodyParts?: SpatialFrame["bodyParts"];
  edges?: SpatialFrame["edges"];
  lines?: SpatialFrame["lines"];
  objects?: SpatialFrame["objects"];
  motionFlow?: SpatialFrame["motionFlow"];
  trackedPoints?: SpatialFrame["trackedPoints"];
  semantics?: SpatialFrame["semantics"];
  audio?: SpatialFrame["audio"];
  calibration3d?: SpatialFrame["calibration3d"];
  preprocess?: SpatialFrame["preprocess"];
  acoustic?: SpatialFrame["acoustic"];
  affect?: SpatialFrame["affect"];
  biometrics?: SpatialFrame["biometrics"];
  optics?: SpatialFrame["optics"];
  pointTrack?: SpatialFrame["pointTrack"];
  grounding?: SpatialFrame["grounding"];
  scene3d?: SpatialFrame["scene3d"];
  wildlifeDocs?: SpatialFrame["wildlifeDocs"];
  customOutputs?: Record<string, CustomCategoryOutput>;
  routingStatus: Record<string, CategoryRoutingStatus>;
  activeEngines: Record<string, string>;
  timingsMs: Record<string, number>;
  modalityFrames?: Partial<Record<CategoryId, ModalityFrameTiming>>;
}

/**
 * Per-category epoch-guarded cache enabling independent multi-lane stacking and
 * zero-trust instant model switching:
 * - Switching or turning OFF one category clears ONLY that category's slot and bumps its epoch.
 * - Stale in-flight responses from the previous model are discarded immediately.
 * - Tracks `framesFromModel` per epoch so callers can verify genuine output from the new model.
 */
export class BackendModalityCache {
  private epochs: Record<string, number> = {};
  private slots: Record<string, ModalityCacheSlot> = {};
  private customOutputSlots: Record<
    string,
    { output: CustomCategoryOutput; atMs: number; ttlMs: number; latencyMs?: number }
  > = {};

  constructor() {
    for (const m of ALL_MODALITIES) {
      this.epochs[m] = 0;
    }
  }

  getEpoch(cat: CategoryId): number {
    return this.epochs[cat] ?? 0;
  }

  bumpCategory(cat: CategoryId): number {
    this.epochs[cat] = (this.epochs[cat] ?? 0) + 1;
    delete this.slots[cat];
    return this.epochs[cat];
  }

  /** Backward-compatible alias for `bumpCategory`. */
  bumpModality(mod: CategoryId): number {
    return this.bumpCategory(mod);
  }

  bumpAll(): void {
    const keys = new Set<string>([...ALL_MODALITIES, ...Object.keys(this.epochs), ...Object.keys(this.slots)]);
    for (const k of keys) {
      this.epochs[k] = (this.epochs[k] ?? 0) + 1;
    }
    this.slots = {};
    this.customOutputSlots = {};
  }

  snapshotEpochs(categories: readonly CategoryId[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const c of categories) {
      out[c] = this.epochs[c] ?? 0;
    }
    out.subjects = this.epochs.subjects ?? 0;
    return out;
  }

  applyLaneResponse(
    categories: readonly CategoryId[],
    sentEpochs: Record<string, number | undefined>,
    ttlMs: number,
    res: BackendInferResponse,
    nowMs: number,
    correlation?: { sourceFrameId?: number; captureTsMs?: number },
  ): void {
    const allTimings = res.timingsMs ?? {};
    const activeEng = (res.activeEngines ?? {}) as Record<string, string | undefined>;
    const respStatus = res.routingStatus ?? {};
    const corrFrameId = correlation?.sourceFrameId ?? res.sourceFrameId;
    const corrCaptureTs = correlation?.captureTsMs ?? res.captureTsMs;
    const endToEndLatencyMs =
      typeof corrCaptureTs === "number" && Number.isFinite(corrCaptureTs)
        ? Math.max(0, Math.round((nowMs - corrCaptureTs) * 10) / 10)
        : undefined;

    for (const cat of categories) {
      const sentEp = sentEpochs[cat];
      if (sentEp === undefined || sentEp !== (this.epochs[cat] ?? 0)) {
        continue;
      }

      const prevSlot = this.slots[cat];
      const engId = activeEng[cat] ?? null;
      const prevFrames =
        prevSlot && prevSlot.epoch === sentEp && prevSlot.engineId === engId
          ? prevSlot.framesFromModel
          : 0;
      const nextFrames = engId ? prevFrames + 1 : prevFrames;

      const slotTimings: Record<string, number> = {};
      if (engId && typeof allTimings[engId] === "number") {
        slotTimings[engId] = allTimings[engId];
      }

      const serverRs = respStatus[cat];
      const routingStatus: CategoryRoutingStatus | undefined = serverRs
        ? { ...serverRs, epoch: sentEp, framesFromModel: nextFrames }
        : engId
          ? {
              requestedModelId: engId,
              actualModelId: engId,
              runtimeTag: engId.includes("apple-vision") ? "ANE" : "Local",
              state: "live",
              epoch: sentEp,
              latencyMs: slotTimings[engId] ?? null,
              framesFromModel: nextFrames,
            }
          : undefined;

      const entry: ModalityCacheSlot = {
        epoch: sentEp,
        atMs: nowMs,
        ttlMs,
        engineId: engId,
        framesFromModel: nextFrames,
        routingStatus,
        timingsMs: slotTimings,
        sourceFrameId: corrFrameId,
        captureTsMs: corrCaptureTs,
        latencyMs:
          endToEndLatencyMs ??
          (engId && typeof slotTimings[engId] === "number" ? slotTimings[engId] : undefined),
      };

      switch (cat) {
        case "hands":
          entry.hands = res.hands;
          break;
        case "face":
          entry.face = res.face;
          entry.faces = res.faces;
          break;
        case "pose":
          entry.pose = res.pose;
          entry.poses = res.poses;
          break;
        case "segmentation":
          entry.segmentation = res.segmentation;
          entry.instanceMasks = res.instanceMasks;
          entry.bodyParts = res.bodyParts;
          break;
        case "depth":
          entry.depth = res.depth;
          if (res.normals) entry.normals = res.normals;
          break;
        case "objects":
          entry.objects = res.objects;
          if (res.instanceMasks) entry.instanceMasks = res.instanceMasks;
          if (res.semantics?.fiducials) {
            entry.semantics = {
              updatedAtMs: res.semantics.updatedAtMs ?? Math.round(nowMs),
              fiducials: res.semantics.fiducials,
            };
          }
          break;
        case "motion":
          entry.motionFlow = res.motionFlow;
          entry.trackedPoints = res.trackedPoints;
          break;
        case "geometry":
          entry.edges = res.edges;
          entry.lines = res.lines;
          entry.calibration3d = res.calibration3d;
          if (res.normals) entry.normals = res.normals;
          break;
        case "semantics":
          entry.semantics = res.semantics;
          break;
        case "preprocess":
          entry.preprocess = res.preprocess;
          break;
        case "audio":
          entry.audio = res.audio;
          break;
        case "subjects":
          entry.subjects = res.subjects;
          entry.primarySubjectId = res.primarySubjectId;
          break;
        case "acoustic":
          entry.acoustic = res.acoustic;
          break;
        case "affect":
          entry.affect = res.affect;
          break;
        case "biometrics":
          entry.biometrics = res.biometrics;
          break;
        case "optics":
          entry.optics = res.optics;
          break;
        case "pointTrack":
          entry.pointTrack = res.pointTrack;
          break;
        case "grounding":
          entry.grounding = res.grounding;
          break;
        case "scene3d":
          entry.scene3d = res.scene3d;
          break;
        case "wildlifeDocs":
          entry.wildlifeDocs = res.wildlifeDocs;
          break;
        default:
          if (res.customOutputs?.[cat]) {
            entry.customOutput = res.customOutputs[cat];
          }
          break;
      }

      this.slots[cat] = entry;
    }

    if (
      res.subjects &&
      sentEpochs.subjects !== undefined &&
      sentEpochs.subjects === (this.epochs.subjects ?? 0)
    ) {
      const subEng = activeEng.subjects ?? null;
      const prevSub = this.slots.subjects;
      const frames =
        prevSub && prevSub.epoch === sentEpochs.subjects && prevSub.engineId === subEng
          ? prevSub.framesFromModel + 1
          : 1;
      this.slots.subjects = {
        epoch: sentEpochs.subjects,
        atMs: nowMs,
        ttlMs,
        engineId: subEng,
        framesFromModel: frames,
        routingStatus: subEng
          ? {
              requestedModelId: subEng,
              actualModelId: subEng,
              runtimeTag: "Python",
              state: "live",
              epoch: sentEpochs.subjects,
              latencyMs: subEng && typeof allTimings[subEng] === "number" ? allTimings[subEng] : null,
              framesFromModel: frames,
            }
          : undefined,
        timingsMs: subEng && typeof allTimings[subEng] === "number" ? { [subEng]: allTimings[subEng] } : {},
        sourceFrameId: corrFrameId,
        captureTsMs: corrCaptureTs,
        latencyMs: endToEndLatencyMs,
        subjects: res.subjects,
        primarySubjectId: res.primarySubjectId,
      };
    }

    // Preserve ALL sidecar `res.customOutputs` entries (e.g. `custom-temporal:*`, `custom-fewshot:*`)
    // even when they ride alongside built-in categories like `hands`, `pose`, `face`, or `objects`!
    if (res.customOutputs && typeof res.customOutputs === "object") {
      for (const [cid, co] of Object.entries(res.customOutputs)) {
        if (!cid || !co) continue;
        this.customOutputSlots[cid] = {
          output: co,
          atMs: nowMs,
          ttlMs: Math.max(ttlMs, 1500),
          latencyMs: typeof allTimings[cid] === "number" ? allTimings[cid] : undefined,
        };
      }
    }
  }

  buildMergedSnapshot(
    cfg: SpatialTrackerConfig,
    nowMs: number,
  ): MergedBackendSnapshot | null {
    const out: MergedBackendSnapshot = {
      activeEngines: {},
      routingStatus: {},
      timingsMs: {},
    };
    let hasAny = false;

    const getFresh = (cat: CategoryId): ModalityCacheSlot | null => {
      const forcePreprocess = cat === "preprocess" && cfg.calibration.darkRoomBoost;
      if (!cfg.router[cat]?.enabled && !forcePreprocess) return null;
      const slot = this.slots[cat];
      if (!slot) return null;
      if (slot.epoch !== (this.epochs[cat] ?? 0)) return null;
      if (nowMs - slot.atMs > slot.ttlMs) return null;
      return slot;
    };

    const allCats = new Set<string>([...ALL_MODALITIES, ...Object.keys(cfg.router)]);
    for (const cat of allCats) {
      const s = getFresh(cat);
      if (!s) continue;
      hasAny = true;
      if (s.engineId) out.activeEngines[cat] = s.engineId;
      if (s.routingStatus) out.routingStatus[cat] = s.routingStatus;
      Object.assign(out.timingsMs, s.timingsMs);
      if (typeof s.sourceFrameId === "number") {
        if (!out.modalityFrames) out.modalityFrames = {};
        out.modalityFrames[cat] = {
          sourceFrameId: s.sourceFrameId,
          captureTsMs: s.captureTsMs ?? s.atMs,
          latencyMs: s.latencyMs ?? Math.max(0, Math.round((nowMs - (s.captureTsMs ?? s.atMs)) * 10) / 10),
        };
      }

      switch (cat) {
        case "hands":
          out.hands = s.hands;
          break;
        case "face":
          out.face = s.face;
          out.faces = s.faces;
          break;
        case "pose":
          out.pose = s.pose;
          out.poses = s.poses;
          break;
        case "segmentation":
          out.segmentation = s.segmentation;
          out.instanceMasks = s.instanceMasks;
          out.bodyParts = s.bodyParts;
          break;
        case "depth":
          out.depth = s.depth;
          if (s.normals) out.normals = s.normals;
          break;
        case "objects":
          out.objects = s.objects;
          if (s.instanceMasks && !out.instanceMasks) out.instanceMasks = s.instanceMasks;
          if (s.semantics?.fiducials) {
            out.semantics = {
              ...(out.semantics ?? { updatedAtMs: Math.round(nowMs) }),
              fiducials: s.semantics.fiducials,
            };
          }
          break;
        case "motion":
          out.motionFlow = s.motionFlow;
          out.trackedPoints = s.trackedPoints;
          break;
        case "geometry":
          out.edges = s.edges;
          out.lines = s.lines;
          out.calibration3d = s.calibration3d;
          if (s.normals) out.normals = s.normals;
          break;
        case "semantics":
          if (s.semantics) {
            out.semantics = {
              ...(out.semantics ?? { updatedAtMs: Math.round(nowMs) }),
              ...s.semantics,
              fiducials: s.semantics.fiducials ?? out.semantics?.fiducials,
            };
          }
          break;
        case "preprocess":
          out.preprocess = s.preprocess;
          break;
        case "subjects":
          out.subjects = s.subjects;
          out.primarySubjectId = s.primarySubjectId;
          break;
        case "audio":
          out.audio = s.audio;
          break;
        case "acoustic":
          out.acoustic = s.acoustic;
          break;
        case "affect":
          out.affect = s.affect;
          break;
        case "biometrics":
          out.biometrics = s.biometrics;
          break;
        case "optics":
          out.optics = s.optics;
          break;
        case "pointTrack":
          out.pointTrack = s.pointTrack;
          break;
        case "grounding":
          out.grounding = s.grounding;
          break;
        case "scene3d":
          out.scene3d = s.scene3d;
          break;
        case "wildlifeDocs":
          out.wildlifeDocs = s.wildlifeDocs;
          break;
        default:
          if (s.customOutput) {
            out.customOutputs = { ...(out.customOutputs ?? {}), [cat]: s.customOutput };
          }
          break;
      }
    }

    for (const [cid, slot] of Object.entries(this.customOutputSlots)) {
      if (nowMs - slot.atMs > slot.ttlMs) {
        delete this.customOutputSlots[cid];
        continue;
      }
      hasAny = true;
      out.customOutputs = { ...(out.customOutputs ?? {}), [cid]: slot.output };
      if (typeof slot.latencyMs === "number") {
        out.timingsMs[cid] = slot.latencyMs;
      }
    }

    return hasAny ? out : null;
  }
}
