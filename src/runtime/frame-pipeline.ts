import type { MutableSpatialStreamChannel } from "../channel";
import { EngineTapeRecorder } from "./engine-tape";
import {
  ALL_MODALITIES,
  SPATIAL_SCHEMA_VERSION,
  type AbcMethodMetrics,
  type AbcMethodProfile,
  type AbcSlotId,
  type AbcSuiteId,
  type ArenaHitContext,
  type CategoryId,
  type CategoryRoutingStatus,
  type CustomCategoryOutput,
  type EngineCompareSnapshot,
  type FingerCurlVector,
  type GestureFsmState,
  type ModalityFrameTiming,
  type ModalityId,
  type RecordedScenarioId,
  type RouterConfigMap,
  type RouterEngineDescriptor,
  type RoutingUnavailableKind,
  type SpatialFrame,
  type SpatialFrameTiming,
  type SpatialGestureKind,
  type SpatialTrackerConfig,
  type UxProfileConfig,
} from "../protocol";
import { getGesturePrimitives, getModelRuntimeTag } from "../core/registry";
import { hasCustomBrowserBundle, isBackendEngineId } from "../core/engine-id";
import { resolveEffectiveModelParams } from "../core/serving-controls";
import type { BrowserPerceptionRouter, BrowserRouterAssetOptions } from "../processors/browser-router";
import type { CustomBrowserOnnxManager } from "../processors/custom-browser-onnx-manager";
import {
  getRecipeGatedModalities,
  SpatialRecipeRunner,
  type OnDemandGateTarget,
  type SpatialProjectRecipe,
} from "../core/spatial-recipe";
import {
  coordinateGraphFromProjectorCalibration,
  type SpatialCoordinateGraph,
} from "../core/spatial-transforms";
import { SpatialBodyActionEngine } from "../processors/action-engine";
import { SpatialAvatarSolver } from "../processors/avatar-solver";
import { SpatialGestureEngine } from "../processors/gesture-engine";
import { KinematicPoseSmoother } from "../processors/kinematics";
import {
  BACKEND_LANE_IDS,
  BackendModalityCache,
  classifyBackendLane,
  classifyBackendTasksByLane,
  type BackendLaneId,
} from "../processors/lane-scheduler";
import { MultiSubjectTracker } from "../processors/subject-tracker";
import { classifyTransportError, type SpatialTrackerServiceClient } from "../sources/backend-client";
import {
  BUILTIN_RECORDED_SCENARIOS,
  renderProceduralScenarioFrame,
} from "../sources/recorded-video-source";
import type { SyntheticSpatialGenerator } from "../sources/synthetic-source";
import { WebAudioVadSource } from "../sources/webaudio-vad-source";
import { classifyBackendError, ModelSwitchController } from "./model-switch-controller";
import type { ServiceConnectionState } from "./service-bridge";

export interface FlightRecorderSample {
  t: number;
  gesture: SpatialGestureKind;
  rawPose: SpatialGestureKind;
  fsmState: GestureFsmState;
  blockReason: string | null;
  fingerCurls: FingerCurlVector | null;
  pinchRatio: number | null;
  palmFacing: number | null;
  proxemicRatio: number;
  depthNorm: number | null;
  gazeX: number | null;
  gazeY: number | null;
}

export interface MisfireFlightSnapshot {
  id: string;
  capturedAtIso: string;
  note: string;
  profileId: string;
  profileName: string;
  diagnosis: string;
  samples: FlightRecorderSample[];
}

export interface DomainCoverageEntry {
  tested: boolean;
  lastSeenAtMs: number | null;
  engineId: string | null;
}

export interface SpatialSubjectSummaryPill {
  trackId: string;
  displayName?: string | null;
  accentColor: string;
  isPrimaryOperator: boolean;
  speaking: boolean;
}

export interface SpatialTrackerTelemetrySummary {
  fps: number;
  frameSeq: number;
  gesture: SpatialFrame["controls"]["gesture"];
  pinchStrength: number;
  handsCount: number;
  hasFace: boolean;
  hasPose: boolean;
  hasDepth: boolean;
  linesCount: number;
  subjectsCount: number;
  primarySubjectId: string | null;
  subjectsPreview: SpatialSubjectSummaryPill[];
  objectsCount: number;
  ocrCount: number;
  vlmCaption: string | null;
  darkRoomActive: boolean;
  meanLuma: number | null;
  activeEngines: Record<string, string | undefined>;
  routingStatus: Record<string, CategoryRoutingStatus>;
  timingsMs: Record<string, number>;
  compare: EngineCompareSnapshot | null;
}

export const EMPTY_TELEMETRY_SUMMARY: SpatialTrackerTelemetrySummary = {
  fps: 0,
  frameSeq: 0,
  gesture: "idle",
  pinchStrength: 0,
  handsCount: 0,
  hasFace: false,
  hasPose: false,
  hasDepth: false,
  linesCount: 0,
  subjectsCount: 0,
  primarySubjectId: null,
  subjectsPreview: [],
  objectsCount: 0,
  ocrCount: 0,
  vlmCaption: null,
  darkRoomActive: false,
  meanLuma: null,
  activeEngines: {},
  routingStatus: {},
  timingsMs: {},
  compare: null,
};

export function buildTelemetrySummary(frame: SpatialFrame): SpatialTrackerTelemetrySummary {
  const subs = frame.subjects ?? [];
  return {
    fps: frame.source.fps,
    frameSeq: frame.frameSeq,
    gesture: frame.controls.gesture,
    pinchStrength: frame.controls.pinchStrength,
    handsCount: frame.hands.length,
    hasFace: Boolean(frame.face),
    hasPose: Boolean(frame.pose),
    hasDepth: Boolean(frame.depth),
    linesCount: frame.lines.length,
    subjectsCount: subs.length,
    primarySubjectId: frame.primarySubjectId ?? null,
    subjectsPreview: subs.slice(0, 6).map((s) => ({
      trackId: s.trackId,
      displayName: s.displayName ?? null,
      accentColor: s.accentColor,
      isPrimaryOperator: s.isPrimaryOperator,
      speaking: Boolean(s.speaking?.active),
    })),
    objectsCount: frame.objects?.length ?? 0,
    ocrCount: frame.semantics?.ocrBlocks?.length ?? 0,
    vlmCaption: frame.semantics?.vlmAnswer ?? frame.semantics?.caption ?? null,
    darkRoomActive: Boolean(frame.preprocess?.boostApplied),
    meanLuma: frame.preprocess?.meanLuma ?? null,
    activeEngines: frame.activeEngines,
    routingStatus: frame.routingStatus ?? {},
    timingsMs: frame.timingsMs,
    compare: frame.compare ?? null,
  };
}

export function diagnoseFlightSamples(samples: FlightRecorderSample[]): string {
  if (samples.length === 0) return "No live tracking samples captured in the last 1.5s.";
  const last = samples[samples.length - 1];
  const recent = samples.slice(-24);
  const blockCounts = new Map<string, number>();
  let fistFlashes = 0;
  let palmBlocks = 0;
  for (const s of recent) {
    if (s.blockReason) blockCounts.set(s.blockReason, (blockCounts.get(s.blockReason) ?? 0) + 1);
    if (s.rawPose === "grab-pan" && s.pinchRatio !== null && s.pinchRatio < 0.52) fistFlashes++;
    if (s.palmFacing !== null && s.palmFacing < 0.1) palmBlocks++;
  }
  if (fistFlashes >= 2) {
    return "Thumb-index approach overlapped with curled fingers — try Relaxed-Hand Aim or Gaze-Pinch.";
  }
  if (palmBlocks >= 10 && last.rawPose === "idle") {
    return `Palm facing read ${last.palmFacing?.toFixed(2) ?? "low"} — turn palm toward camera or disable Palm Facing guard.`;
  }
  const topBlock = [...blockCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (topBlock) {
    return `Most frequent guard: "${topBlock[0]}" (${topBlock[1]} frames). Final raw pose: ${last.rawPose}.`;
  }
  return `Last state: ${last.fsmState} (${last.gesture}, raw=${last.rawPose}), pinchRatio=${last.pinchRatio ?? "—"}.`;
}

export interface AbcCollectorLike {
  setSuite(
    suiteId: AbcSuiteId,
    focusCategories?: readonly CategoryId[],
    dimensionId?: string | null,
  ): void;
  getDimensionId(): string | null;
  reset(slot?: AbcSlotId): void;
  recordFrame(slot: AbcSlotId, frame: SpatialFrame, procMs: number): void;
  snapshot(): Record<AbcSlotId, AbcMethodMetrics>;
}

export interface PipelineTelemetryUpdate {
  summary: SpatialTrackerTelemetrySummary;
  browserStatuses: Record<string, { status: RouterEngineDescriptor["status"]; detail: string; avgLatencyMs: number | null }>;
  playbackTimeSec: number;
  playbackDurationSec: number;
  recordedPhaseLabel: string | null;
  abcMetrics: Record<AbcSlotId, AbcMethodMetrics> | null;
  testedDomains?: Record<string, DomainCoverageEntry>;
  neutralCalibrating: boolean;
  neutralCalibrated: boolean;
  neutralCalibrationProgress: number;
  recordingClipFinishedCount?: number;
}

export interface PipelineCallbacks {
  getConfig: () => SpatialTrackerConfig;
  getUxProfile: () => UxProfileConfig;
  getAllowFallback: () => boolean;
  getServiceOnline: () => boolean;
  getServiceState?: () => ServiceConnectionState;
  getFieldsWsPort?: () => number | null;
  getBackendEngines: () => readonly RouterEngineDescriptor[];
  getAllEngines: () => readonly RouterEngineDescriptor[];
  getActiveRecipe?: () => SpatialProjectRecipe | null;
  getCoordinateGraph?: () => SpatialCoordinateGraph | null;
  onTriggerOnDemandGate?: (target: OnDemandGateTarget) => Promise<void>;
  getAbcState: () => {
    activeMethodId: AbcSlotId;
    methods: Record<AbcSlotId, AbcMethodProfile>;
    ghostCompare: boolean;
  };
  onTelemetry: (update: PipelineTelemetryUpdate) => void;
  onSseStateChange: (connected: boolean) => void;
  /** Fired (throttled) when a backend inference call fails with a transport/connection refusal error */
  onBackendUnreachable?: () => void;
}

/**
 * Standalone, zero-React 60fps Spatial Perception Pipeline.
 * Owns frame acquisition, decoupled 3-lane backend inference, SSE bridge,
 * BrowserPerceptionRouter (lazily imported), Zero-Trust ModelSwitchController,
 * Gesture FSM, Multi-Subject Tracker, Flight Recorder, and A/B/C Collector.
 */
const LANE_TIMEOUT_MS: Record<BackendLaneId, number> = {
  fast: 3500,
  medium: 9000,
  heavy: 16000,
};

const PROCEDURAL_SYNTH_CATS: ReadonlySet<CategoryId> = new Set(["hands", "face", "pose"]);

export class SpatialRuntimePipeline {
  public browserRouter: BrowserPerceptionRouter | null = null;
  public syntheticGen: SyntheticSpatialGenerator | null = null;
  public readonly gestureEngine = new SpatialGestureEngine();
  public readonly ghostGestureEngine = new SpatialGestureEngine();
  public readonly poseSmoother = new KinematicPoseSmoother();
  public readonly avatarSolver = new SpatialAvatarSolver();
  public readonly bodyActionEngine = new SpatialBodyActionEngine();
  public readonly subjectTracker = new MultiSubjectTracker();
  public readonly backendCache = new BackendModalityCache();
  public readonly switchController = new ModelSwitchController();
  public readonly recipeRunner = new SpatialRecipeRunner();
  private lastRecipeRef: SpatialProjectRecipe | null = null;
  private lastRecipeStepMs = 0;
  private readonly gatedWakeUntilMs = new Map<CategoryId, number>();
  private readonly gateLastFiredAtMs = new Map<string, number>();
  private readonly onDemandGateInFlight = new Set<OnDemandGateTarget>();
  public abcCollector: AbcCollectorLike | null = null;
  public audioVad: WebAudioVadSource | null = null;

  public headlessVideo: HTMLVideoElement | null = null;
  public headlessImg: HTMLImageElement | null = null;
  public recordedCanvas: HTMLCanvasElement | null = null;
  public recordedVideoEl: HTMLVideoElement | null = null;

  public recordedScenario: RecordedScenarioId = "viewport-navigation";
  public playbackPlaying = true;
  public playbackTimeSec = 0;
  public playbackDurationSec = 12;
  public playbackSpeed: 0.5 | 1 | 1.5 = 1;
  public playbackLoop = true;
  /** Forces one re-evaluation of the current recorded-video frame after an explicit seek while paused */
  public forceNextRecordedFrame = false;
  /** Monotonic decoded-frame counter driven by HTMLVideoElement.requestVideoFrameCallback when supported */
  public recordedVideoFrameSeq = 0;
  private lastRecordedVideoFrameSeq = -1;
  /** Monotonic source-frame counter stamped per pixel frame processed by this pipeline */
  private sourceFrameCounter = 0;
  public arenaHitContext: ArenaHitContext = {};

  public recordingClip = false;
  public recordedClip: SpatialFrame[] = [];
  public replayingClip = false;
  public replayIndex = 0;
  public requestedSignals = new Set<string>();

  public setRequestedSignals(signals: Iterable<string>): void {
    this.requestedSignals = new Set(signals);
  }

  private running = false;
  private rafId: number | null = null;
  private seq = 0;
  private lastVideoTime = -1;
  private lastMjpegProcessMs = 0;
  private lastPlaybackTickMs = 0;
  private lastSummaryPushMs = 0;
  private lastIdleSweepMs = 0;
  private lastAudioPostMs = 0;
  private lastAcousticPostMs = 0;
  private latestGrounding: SpatialFrame["grounding"] = null;
  private latestScene3d: SpatialFrame["scene3d"] = null;
  private latestSemantics: SpatialFrame["semantics"] = null;
  private latestBackendAcoustic: { acoustic: NonNullable<SpatialFrame["acoustic"]>; atMs: number; latencyMs: number } | null = null;
  private fpsCounter = { frames: 0, sinceMs: 0, fps: 0 };

  private inferCanvases = new Map<string, HTMLCanvasElement>();
  private laneInFlight: Record<BackendLaneId, boolean> = { fast: false, medium: false, heavy: false };
  private laneLastSent: Record<BackendLaneId, number> = { fast: 0, medium: 0, heavy: 0 };
  private laneCooldownUntil: Record<BackendLaneId, number> = { fast: 0, medium: 0, heavy: 0 };
  private laneAbortControllers: Record<BackendLaneId, AbortController | null> = {
    fast: null,
    medium: null,
    heavy: null,
  };
  private laneErrors = new Map<
    CategoryId,
    {
      modelId: string;
      message: string;
      kind: RoutingUnavailableKind;
      remediationHint?: string;
      atMs: number;
    }
  >();
  private lastUnreachableNotifyMs = 0;
  private sseWasOpen = false;

  private getResolvedServiceState(): ServiceConnectionState {
    return this.callbacks.getServiceState?.() ?? (this.callbacks.getServiceOnline() ? "online" : "offline");
  }

  public clearLaneErrors(): void {
    this.laneErrors.clear();
  }

  public setSemanticsResult(result: SpatialFrame["semantics"]): void {
    this.latestSemantics = result;
  }

  /**
   * Synchronizes backend lane dispatch & error state with `:8770` connection transitions:
   * - `reconnecting` / `offline`: abort lingering lanes & clear stale transport errors.
   * - `online`: clear lane errors & reset lane throttles so waiting models dispatch within 1 frame.
   */
  public handleServiceStateTransition(nextState: ServiceConnectionState): void {
    if (nextState === "reconnecting" || nextState === "offline") {
      this.abortAllBackendLanes();
      this.backendCache.bumpAll();
      this.reconcileFieldsStream();
      for (const [cat, entry] of this.laneErrors.entries()) {
        if (entry.kind === "router-offline") {
          this.laneErrors.delete(cat);
        }
      }
      return;
    }
    if (nextState === "online") {
      this.laneErrors.clear();
      this.laneLastSent = { fast: 0, medium: 0, heavy: 0 };
      this.laneCooldownUntil = { fast: 0, medium: 0, heavy: 0 };
      this.backendCache.bumpAll();
      this.reconcileFieldsStream();
    }
  }

  private recordLaneFailure(
    modalities: readonly CategoryId[],
    engines: Record<string, string>,
    laneId: BackendLaneId,
    err: unknown,
  ): void {
    const timeoutMs = LANE_TIMEOUT_MS[laneId];
    const transport = classifyTransportError(err, { timeoutMs });
    if (transport.kind === "aborted") {
      return;
    }

    const errAt = performance.now();
    if (transport.kind === "unreachable") {
      if (errAt - this.lastUnreachableNotifyMs >= 1000) {
        this.lastUnreachableNotifyMs = errAt;
        this.callbacks.onBackendUnreachable?.();
      }
      if (this.getResolvedServiceState() === "reconnecting") {
        // Calm `reconnecting` grace window renders a warming shimmer instead of an error flash
        return;
      }
      for (const mod of modalities) {
        this.laneErrors.set(mod, {
          modelId: engines[mod] ?? "",
          message: "Local Router (:8770) is not running",
          kind: "router-offline",
          remediationHint: "Run `make` or click Start :8770",
          atMs: errAt,
        });
      }
      return;
    }

    if (transport.kind === "timeout") {
      this.laneCooldownUntil[laneId] = errAt + 1500;
      for (const mod of modalities) {
        this.backendCache.bumpCategory(mod);
        this.laneErrors.set(mod, {
          modelId: engines[mod] ?? "",
          message: transport.message,
          kind: "error",
          atMs: errAt,
        });
      }
      return;
    }

    const classified = classifyBackendError(transport.message, Math.round(timeoutMs / 1000));
    for (const mod of modalities) {
      this.backendCache.bumpCategory(mod);
      this.laneErrors.set(mod, {
        modelId: engines[mod] ?? "",
        message: classified.message,
        kind: classified.kind,
        remediationHint: classified.remediationHint,
        atMs: errAt,
      });
    }
  }
  private lastRoutingStateSig = "";
  private lastTransitionHeartbeatMs = 0;
  private sseClose: (() => void) | null = null;
  private fieldsWsClose: (() => void) | null = null;
  private fieldsWsPortOpen: number | null = null;
  private unsubFieldDemand: (() => void) | null = null;
  private latestBackendFrame: SpatialFrame | null = null;
  private latestBackendAudio: {
    audio: NonNullable<SpatialFrame["audio"]>;
    atMs: number;
    latencyMs: number;
  } | null = null;
  private lastProcessedBackendSeq = -1;

  private flightBuffer: FlightRecorderSample[] = [];
  private testedDomains: Record<string, DomainCoverageEntry> = {};
  private testedDomainsDirty = false;
  private latestRecordedPhase: string | null = null;
  private customOnnxManager: CustomBrowserOnnxManager | null = null;
  private customOnnxLoading = false;
  private pipelineDisposed = false;

  constructor(
    private readonly channel: MutableSpatialStreamChannel,
    private readonly serviceClient: SpatialTrackerServiceClient,
    private readonly callbacks: PipelineCallbacks,
    private readonly assets?: BrowserRouterAssetOptions,
  ) {
    // Recorders tape the engine that drives this channel (docs/REPLAY_FIDELITY.md).
    channel.setEngineTapeOpener((onLine, meta) => {
      const rec = new EngineTapeRecorder(this.gestureEngine, onLine);
      rec.start(meta);
      return rec;
    });
    this.unsubFieldDemand = channel.getFieldBank().onDemandChange(() => {
      this.reconcileFieldsStream();
    });
  }

  async ensureBrowserRouterLoaded(): Promise<BrowserPerceptionRouter> {
    if (!this.browserRouter) {
      const { BrowserPerceptionRouter: RouterCtor } = await import("../processors/browser-router");
      if (this.pipelineDisposed) throw new Error("Pipeline disposed during browser initialization");
      this.browserRouter ??= new RouterCtor(this.assets);
    }
    return this.browserRouter;
  }

  /** Pre-warms active browser WASM/WebGPU plugins ahead of live camera start. */
  async preloadActiveModels(cfg: SpatialTrackerConfig): Promise<void> {
    try {
      const router = await this.ensureBrowserRouterLoaded();
      router.preloadActiveModels(cfg.router, cfg.calibration);
    } catch {
      // silent best-effort warmup
    }
  }

  async ensureSyntheticLoaded(): Promise<SyntheticSpatialGenerator> {
    if (!this.syntheticGen) {
      const { SyntheticSpatialGenerator: GenCtor } = await import("../sources/synthetic-source");
      this.syntheticGen = new GenCtor();
    }
    return this.syntheticGen;
  }

  connectSse(): void {
    if (this.sseClose) return;
    this.sseWasOpen = false;
    this.sseClose = this.serviceClient.openEventStream({
      onOpen: () => {
        this.sseWasOpen = true;
        this.callbacks.onSseStateChange(true);
      },
      onError: () => {
        const hadOpenStream = this.sseWasOpen;
        this.sseWasOpen = false;
        this.callbacks.onSseStateChange(false);
        if (hadOpenStream) {
          this.callbacks.onBackendUnreachable?.();
        }
      },
      onFrame: (frame) => {
        this.latestBackendFrame = { ...frame, timestampMs: performance.now() };
      },
    });
    this.reconcileFieldsStream();
  }

  reconcileFieldsStream(): void {
    const wantsFields =
      this.channel.getFieldBank().listenerCount() > 0 || this.requestedSignals.has("gpuFields");
    const wsPort = this.callbacks.getFieldsWsPort?.() ?? null;
    const shouldBeOpen =
      Boolean(this.sseClose) &&
      wantsFields &&
      wsPort !== null &&
      wsPort > 0 &&
      this.getResolvedServiceState() === "online";

    if (!shouldBeOpen) {
      if (this.fieldsWsClose) {
        this.fieldsWsClose();
        this.fieldsWsClose = null;
        this.fieldsWsPortOpen = null;
      }
      return;
    }
    if (this.fieldsWsClose && this.fieldsWsPortOpen === wsPort) {
      return;
    }
    if (this.fieldsWsClose) {
      this.fieldsWsClose();
      this.fieldsWsClose = null;
    }
    this.fieldsWsPortOpen = wsPort;
    this.fieldsWsClose = this.serviceClient.openFieldsStream({
      wsPort,
      subscribe: { fields: { profile: "gpu-hq" } },
      onPacket: (pkt) => {
        if (pkt.fields.length > 0) {
          this.channel.getFieldBank().putPacket(pkt, performance.now());
        }
      },
      onClose: () => {
        if (this.fieldsWsPortOpen === wsPort) {
          this.fieldsWsClose = null;
          this.fieldsWsPortOpen = null;
        }
      },
    });
  }

  disconnectSse(): void {
    if (this.sseClose) {
      this.sseClose();
      this.sseClose = null;
    }
    if (this.fieldsWsClose) {
      this.fieldsWsClose();
      this.fieldsWsClose = null;
      this.fieldsWsPortOpen = null;
    }
    this.sseWasOpen = false;
    this.latestBackendFrame = null;
    this.lastProcessedBackendSeq = -1;
    this.callbacks.onSseStateChange(false);
  }

  /**
   * Clears cached SSE fields for ONE specific category immediately upon model swap
   * so stale frames from the previous model NEVER leak through SSE!
   */
  clearSseCategory(categoryId: CategoryId): void {
    const f = this.latestBackendFrame;
    if (!f) return;
    const copy: SpatialFrame = {
      ...f,
      activeEngines: { ...f.activeEngines },
      routingStatus: f.routingStatus ? { ...f.routingStatus } : undefined,
      customOutputs: f.customOutputs ? { ...f.customOutputs } : undefined,
    };
    delete copy.activeEngines[categoryId];
    if (copy.routingStatus) delete copy.routingStatus[categoryId];
    switch (categoryId) {
      case "hands":
        copy.hands = [];
        break;
      case "face":
        copy.face = null;
        copy.faces = [];
        break;
      case "pose":
        copy.pose = null;
        copy.poses = [];
        copy.avatar = null;
        copy.avatars = [];
        copy.bodyActions = null;
        break;
      case "depth":
        copy.depth = null;
        copy.normals = null;
        break;
      case "segmentation":
        copy.segmentation = null;
        copy.instanceMasks = null;
        copy.bodyParts = null;
        break;
      case "geometry":
        copy.edges = null;
        copy.lines = [];
        copy.normals = null;
        copy.calibration3d = null;
        break;
      case "objects":
        copy.objects = [];
        break;
      case "motion":
        copy.motionFlow = null;
        copy.trackedPoints = [];
        break;
      case "semantics":
        copy.semantics = null;
        break;
      case "subjects":
        copy.subjects = [];
        copy.primarySubjectId = null;
        break;
      case "audio":
        copy.audio = null;
        break;
      case "preprocess":
        copy.preprocess = null;
        break;
      case "acoustic":
        copy.acoustic = null;
        break;
      case "affect":
        copy.affect = null;
        break;
      case "biometrics":
        copy.biometrics = null;
        break;
      case "optics":
        copy.optics = null;
        break;
      case "pointTrack":
        copy.pointTrack = null;
        break;
      case "grounding":
        copy.grounding = null;
        break;
      case "scene3d":
        copy.scene3d = null;
        break;
      case "wildlifeDocs":
        copy.wildlifeDocs = null;
        break;
      default:
        if (copy.customOutputs) delete copy.customOutputs[categoryId];
        break;
    }
    this.latestBackendFrame = copy;
  }

  private abortBackendLane(laneId: BackendLaneId): void {
    const ctrl = this.laneAbortControllers[laneId];
    this.laneAbortControllers[laneId] = null;
    if (ctrl) {
      try {
        ctrl.abort();
      } catch {
        // ignore abort error
      }
    }
    this.laneInFlight[laneId] = false;
    this.laneLastSent[laneId] = 0;
    this.laneCooldownUntil[laneId] = 0;
  }

  private abortAllBackendLanes(): void {
    for (const laneId of BACKEND_LANE_IDS) {
      this.abortBackendLane(laneId);
    }
  }

  private buildRoutingSig(rs: Record<string, CategoryRoutingStatus> | undefined): string {
    if (!rs) return "";
    const parts: string[] = [];
    for (const [cat, st] of Object.entries(rs)) {
      if (!st) continue;
      parts.push(`${cat}:${st.requestedModelId}:${st.state}:${st.actualModelId ?? ""}:${st.epoch}`);
    }
    parts.sort();
    return parts.join("|");
  }

  private clearFrameCategoryFields(cleared: SpatialFrame, categoryId: CategoryId): void {
    if (categoryId === "hands") cleared.hands = [];
    else if (categoryId === "face") {
      cleared.face = null;
      cleared.faces = [];
    } else if (categoryId === "pose") {
      cleared.pose = null;
      cleared.poses = [];
      cleared.avatar = null;
      cleared.avatars = [];
      cleared.bodyActions = null;
    } else if (categoryId === "subjects") {
      cleared.subjects = [];
      cleared.primarySubjectId = null;
    } else if (categoryId === "depth") {
      cleared.depth = null;
      cleared.normals = null;
    } else if (categoryId === "segmentation") {
      cleared.segmentation = null;
      cleared.instanceMasks = null;
      cleared.bodyParts = null;
    } else if (categoryId === "geometry") {
      cleared.edges = null;
      cleared.lines = [];
      cleared.normals = null;
      cleared.calibration3d = null;
    } else if (categoryId === "objects") cleared.objects = [];
    else if (categoryId === "motion") {
      cleared.motionFlow = null;
      cleared.trackedPoints = [];
    } else if (categoryId === "semantics") cleared.semantics = null;
    else if (categoryId === "audio") {
      cleared.audio = null;
      this.latestBackendAudio = null;
    } else if (categoryId === "preprocess") cleared.preprocess = null;
    else if (categoryId === "acoustic") {
      cleared.acoustic = null;
      this.latestBackendAcoustic = null;
    } else if (categoryId === "affect") cleared.affect = null;
    else if (categoryId === "biometrics") cleared.biometrics = null;
    else if (categoryId === "optics") cleared.optics = null;
    else if (categoryId === "pointTrack") cleared.pointTrack = null;
    else if (categoryId === "grounding") {
      cleared.grounding = null;
      this.latestGrounding = null;
    } else if (categoryId === "scene3d") {
      cleared.scene3d = null;
      this.latestScene3d = null;
    } else if (categoryId === "wildlifeDocs") cleared.wildlifeDocs = null;
    else if (cleared.customOutputs) {
      cleared.customOutputs = { ...cleared.customOutputs };
      delete cleared.customOutputs[categoryId];
    }
  }

  /**
   * Executes the Zero-Trust Atomic Model Switch for `categoryId`:
   * aborts any abandoned in-flight backend lane request, flushes backend lane cache,
   * SSE buffer, browser plugin state, and gesture smoother, and immediately pushes
   * `state: "switching"` to React at 0ms.
   */
  flushAndSwitchCategory(categoryId: CategoryId, nextModelId: string): CategoryRoutingStatus {
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    const allEngines = this.callbacks.getAllEngines();
    const prevModelId = this.callbacks.getConfig().router[categoryId]?.primaryEngineId ?? "";
    const lanesToAbort = new Set<BackendLaneId>();
    const prevLane = prevModelId ? classifyBackendLane(categoryId, prevModelId, allEngines) : null;
    const nextLane = nextModelId ? classifyBackendLane(categoryId, nextModelId, allEngines) : null;
    if (prevLane) lanesToAbort.add(prevLane);
    if (nextLane) lanesToAbort.add(nextLane);
    for (const laneId of lanesToAbort) {
      this.abortBackendLane(laneId);
    }
    this.laneErrors.delete(categoryId);

    const status = this.switchController.switchModel(
      categoryId,
      nextModelId,
      nowMs,
      {
        flushBackendCache: (c) => this.backendCache.bumpCategory(c),
        flushSseCategory: (c) => this.clearSseCategory(c),
        flushBrowserCategory: (c) => this.browserRouter?.flushCategory(c),
        resetGestureCategory: (c) => {
          this.gestureEngine.resetCategoryTransients(c);
          if (c === "pose") {
            this.poseSmoother.reset();
            this.avatarSolver.reset();
            this.bodyActionEngine.reset();
          } else if (c === "subjects") {
            this.subjectTracker.reset();
          }
        },
      },
      allEngines,
    );

    if (this.running) {
      const prev = this.channel.getLatestFrame();
      const cleared: SpatialFrame = {
        ...prev,
        frameSeq: ++this.seq,
        timestampMs: nowMs,
        activeEngines: { ...prev.activeEngines },
        routingStatus: { ...(prev.routingStatus ?? {}), [categoryId]: status },
      };
      delete cleared.activeEngines[categoryId];
      this.clearFrameCategoryFields(cleared, categoryId);
      this.channel.publish(cleared);
      this.lastSummaryPushMs = nowMs;
      this.lastRoutingStateSig = this.buildRoutingSig(cleared.routingStatus);
      this.pushTelemetry(cleared, nowMs);
    }

    return status;
  }

  /**
   * Cleanly disables a category without emitting a phantom `"switching"` badge:
   * aborts its lane (resetting `laneLastSent` so surviving siblings re-dispatch in <16ms),
   * clears caches & switch-controller track, and immediately removes its data & status.
   */
  flushAndDisableCategory(categoryId: CategoryId): void {
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    const allEngines = this.callbacks.getAllEngines();
    const prevModelId = this.callbacks.getConfig().router[categoryId]?.primaryEngineId ?? "";
    const prevLane = prevModelId ? classifyBackendLane(categoryId, prevModelId, allEngines) : null;
    if (prevLane) {
      this.abortBackendLane(prevLane);
    }
    this.laneErrors.delete(categoryId);
    this.switchController.clearCategory(categoryId);
    this.backendCache.bumpCategory(categoryId);
    this.clearSseCategory(categoryId);
    this.browserRouter?.flushCategory(categoryId);
    this.gestureEngine.resetCategoryTransients(categoryId);
    if (categoryId === "pose") {
      this.poseSmoother.reset();
      this.avatarSolver.reset();
      this.bodyActionEngine.reset();
    } else if (categoryId === "subjects") {
      this.subjectTracker.reset();
    }

    if (this.running) {
      const prev = this.channel.getLatestFrame();
      const nextActive = { ...prev.activeEngines };
      const nextStatus = { ...(prev.routingStatus ?? {}) };
      delete nextActive[categoryId];
      delete nextStatus[categoryId];
      const cleared: SpatialFrame = {
        ...prev,
        frameSeq: ++this.seq,
        timestampMs: nowMs,
        activeEngines: nextActive,
        routingStatus: nextStatus,
      };
      this.clearFrameCategoryFields(cleared, categoryId);
      this.channel.publish(cleared);
      this.lastSummaryPushMs = nowMs;
      this.lastRoutingStateSig = this.buildRoutingSig(cleared.routingStatus);
      this.pushTelemetry(cleared, nowMs);
    }
  }

  /**
   * Flushes a live category immediately when its runtime configuration changes
   * (e.g., editing `openVocabPrompts` on YOLOE-26 or changing serving knobs) so stale
   * boxes/masks disappear at 0ms and the fresh config dispatches on the very next frame.
   */
  flushCategoryForConfigChange(categoryId: CategoryId, reason = "Applying updated settings…"): void {
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    const cfg = this.callbacks.getConfig();
    const slot = cfg.router[categoryId];
    if (!slot?.enabled) return;
    const allEngines = this.callbacks.getAllEngines();
    const lane = classifyBackendLane(categoryId, slot.primaryEngineId, allEngines);
    if (lane) {
      this.abortBackendLane(lane);
    }
    this.laneErrors.delete(categoryId);
    this.backendCache.bumpCategory(categoryId);
    this.clearSseCategory(categoryId);
    this.browserRouter?.flushCategory(categoryId);

    if (this.running) {
      const prev = this.channel.getLatestFrame();
      const nextEpoch = this.switchController.getEpoch(categoryId);
      const status: CategoryRoutingStatus = {
        requestedModelId: slot.primaryEngineId,
        actualModelId: null,
        runtimeTag: getModelRuntimeTag(slot.primaryEngineId, allEngines),
        state: "warming",
        epoch: nextEpoch,
        framesFromModel: 0,
        latencyMs: null,
        reason,
      };
      const cleared: SpatialFrame = {
        ...prev,
        frameSeq: ++this.seq,
        timestampMs: nowMs,
        activeEngines: { ...prev.activeEngines },
        routingStatus: { ...(prev.routingStatus ?? {}), [categoryId]: status },
      };
      delete cleared.activeEngines[categoryId];
      this.clearFrameCategoryFields(cleared, categoryId);
      this.channel.publish(cleared);
      this.lastSummaryPushMs = nowMs;
      this.lastRoutingStateSig = this.buildRoutingSig(cleared.routingStatus);
      this.pushTelemetry(cleared, nowMs);
    }
  }

  flushAllCategories(nextRouter?: RouterConfigMap): void {
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    this.abortAllBackendLanes();
    this.laneErrors.clear();
    this.backendCache.bumpAll();
    this.switchController.resetAll();
    this.latestBackendFrame = null;
    this.latestBackendAudio = null;
    this.latestBackendAcoustic = null;
    this.latestGrounding = null;
    this.latestScene3d = null;
    this.latestSemantics = null;
    this.lastRoutingStateSig = "";
    this.gestureEngine.reset();
    this.ghostGestureEngine.reset();
    this.poseSmoother.reset();
    this.avatarSolver.reset();
    this.bodyActionEngine.reset();
    this.subjectTracker.reset();
    for (const mod of ALL_MODALITIES) {
      this.browserRouter?.flushCategory(mod);
    }

    if (this.running) {
      const prev = this.channel.getLatestFrame();
      const allEngines = this.callbacks.getAllEngines();
      const targetRouter = nextRouter ?? this.callbacks.getConfig().router;
      const nextStatus: Record<string, CategoryRoutingStatus> = {};
      for (const [cat, slot] of Object.entries(targetRouter)) {
        if (!slot?.enabled) continue;
        const desc = allEngines.find((e) => e.id === slot.primaryEngineId);
        const isOnDemand =
          desc?.lane === "on-demand" ||
          cat === "grounding" ||
          cat === "scene3d" ||
          ((cat === "audio" || cat === "acoustic") && !this.audioVad?.isActive());
        nextStatus[cat] = {
          requestedModelId: slot.primaryEngineId,
          actualModelId: null,
          runtimeTag: getModelRuntimeTag(slot.primaryEngineId, allEngines),
          state: isOnDemand ? "on-demand" : "switching",
          epoch: 1,
          framesFromModel: 0,
          latencyMs: null,
          reason: isOnDemand ? "Ready — trigger on demand" : "Switching model…",
        };
      }
      const cleared: SpatialFrame = {
        ...prev,
        frameSeq: ++this.seq,
        timestampMs: nowMs,
        hands: [],
        face: null,
        faces: [],
        pose: null,
        poses: [],
        avatar: null,
        avatars: [],
        bodyActions: null,
        subjects: [],
        primarySubjectId: null,
        depth: null,
        normals: null,
        edges: null,
        lines: [],
        calibration3d: null,
        segmentation: null,
        instanceMasks: null,
        bodyParts: null,
        objects: [],
        motionFlow: null,
        trackedPoints: [],
        semantics: null,
        audio: null,
        preprocess: null,
        acoustic: null,
        affect: null,
        biometrics: null,
        optics: null,
        pointTrack: null,
        grounding: null,
        scene3d: null,
        wildlifeDocs: null,
        customOutputs: undefined,
        activeEngines: {},
        routingStatus: nextStatus,
        timingsMs: {},
      };
      this.channel.publish(cleared);
      this.lastSummaryPushMs = nowMs;
      this.lastRoutingStateSig = this.buildRoutingSig(cleared.routingStatus);
      this.pushTelemetry(cleared, nowMs);
    }
  }

  getFlightSamples(): FlightRecorderSample[] {
    return [...this.flightBuffer];
  }

  getActiveSnapshotElement(sourceKind: SpatialTrackerConfig["sourceKind"]): HTMLVideoElement | HTMLCanvasElement | HTMLImageElement | null {
    if (sourceKind === "recorded-video") {
      return this.recordedScenario === "uploaded" || this.recordedScenario === "captured"
        ? this.recordedVideoEl
        : this.recordedCanvas;
    }
    if (sourceKind === "webcam" || sourceKind === "phone-qr") return this.headlessVideo;
    if (sourceKind === "blackmagic") return this.headlessImg;
    return null;
  }

  startLoop(): void {
    this.stopLoop();
    if (typeof window === "undefined") return;
    this.running = true;
    const now = performance.now();
    this.fpsCounter = { frames: 0, sinceMs: now, fps: 0 };
    this.lastVideoTime = -1;
    this.lastPlaybackTickMs = now;
    this.lastIdleSweepMs = now;
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  stopLoop(): void {
    this.running = false;
    this.abortAllBackendLanes();
    if (this.rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  dispose(): void {
    this.pipelineDisposed = true;
    this.stopLoop();
    this.disconnectSse();
    this.unsubFieldDemand?.();
    this.unsubFieldDemand = null;
    this.audioVad?.stop();
    this.browserRouter?.dispose();
    this.browserRouter = null;
    this.customOnnxManager?.dispose();
    this.customOnnxManager = null;
    this.channel.reset();
  }

  private hasCustomBrowserBundleConfigured(cfg: SpatialTrackerConfig): boolean {
    const mp = cfg.calibration.modelParams;
    if (!mp) return false;
    const objId = cfg.router.objects?.enabled ? cfg.router.objects.primaryEngineId : null;
    if (hasCustomBrowserBundle(objId, mp)) return true;
    for (const [mid, val] of Object.entries(mp)) {
      if (
        mid.startsWith("custom-temporal:") &&
        val &&
        typeof val === "object" &&
        val.enabled !== false &&
        typeof val.bundleUrl === "string" &&
        val.bundleUrl.trim().length > 0
      ) {
        return true;
      }
    }
    return false;
  }

  private getOrLoadCustomOnnxManager(cfg: SpatialTrackerConfig): CustomBrowserOnnxManager | null {
    if (this.pipelineDisposed) return null;
    if (this.customOnnxManager) return this.customOnnxManager;
    if (!this.hasCustomBrowserBundleConfigured(cfg)) return null;
    if (!this.customOnnxLoading) {
      this.customOnnxLoading = true;
      void import("../processors/custom-browser-onnx-manager")
        .then((mod) => {
          if (this.pipelineDisposed) return;
          this.customOnnxManager = new mod.CustomBrowserOnnxManager();
        })
        .catch(() => {})
        .finally(() => {
          this.customOnnxLoading = false;
        });
    }
    return null;
  }

  private scheduleBackendInfer(
    sourceEl: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null,
    cfg: SpatialTrackerConfig,
    nowMs: number,
    opts?: {
      useLatestFrame?: boolean;
      excludeNativeAneEngines?: boolean;
      excludeCategories?: ReadonlySet<CategoryId>;
      sourceFrameId?: number;
      captureTsMs?: number;
    },
  ): void {
    if (this.getResolvedServiceState() !== "online") return;
    const { ghostCompare, methods } = this.callbacks.getAbcState();
    const ghostBackendHands =
      ghostCompare && methods.B.handEngineId.startsWith("backend:") ? methods.B.handEngineId : null;

    const availableBackendIds = new Set(
      this.callbacks
        .getBackendEngines()
        .filter((e) => e.available)
        .map((e) => e.id),
    );
    const plans = classifyBackendTasksByLane(cfg, {
      ghostHandsBackendEngineId: ghostBackendHands,
      excludeNativeAneEngines: opts?.excludeNativeAneEngines,
      excludeCategories: opts?.excludeCategories,
      gatedSleepCategories: this.getGatedSleepCategories(nowMs),
      gatedWakeCategories: this.getGatedWakeCategories(nowMs),
      extraCatalog: this.callbacks.getAllEngines(),
      availableBackendIds,
    });

    const readyLanes: BackendLaneId[] = [];
    for (const laneId of BACKEND_LANE_IDS) {
      const plan = plans[laneId];
      if (plan.tasks.length === 0) continue;
      if (this.laneInFlight[laneId]) continue;
      if (nowMs < this.laneCooldownUntil[laneId]) continue;
      if (nowMs - this.laneLastSent[laneId] < plan.minIntervalMs) continue;
      readyLanes.push(laneId);
    }
    if (readyLanes.length === 0) return;

    // Collect effective per-model serving params ONLY for the active lanes' models
    const buildLaneModelParams = (plan: (typeof plans)[BackendLaneId]): Record<string, Record<string, unknown>> => {
      const out: Record<string, Record<string, unknown>> = {};
      for (const [cat, engId] of Object.entries(plan.engines)) {
        out[engId] = resolveEffectiveModelParams(cat, engId, cfg.calibration.modelParams);
      }
      if (cfg.calibration.darkRoomBoost || cfg.router.preprocess?.enabled) {
        const preEng = cfg.router.preprocess?.primaryEngineId ?? "backend:opencv-clahe-gamma";
        out[preEng] = resolveEffectiveModelParams("preprocess", preEng, cfg.calibration.modelParams);
      }
      // Forward active Gear 1 `custom-temporal:*` sidecar configs on landmark lanes so the Hub
      // executes them right after Stage-1 landmarks without a second HTTP round-trip!
      if (
        cfg.calibration.modelParams &&
        plan.modalities.some((m) => m === "hands" || m === "pose" || m === "face")
      ) {
        for (const [mid, mpVal] of Object.entries(cfg.calibration.modelParams)) {
          if (mid.startsWith("custom-temporal:") && mpVal && typeof mpVal === "object" && mpVal.enabled !== false) {
            out[mid] = { ...mpVal };
          }
        }
      }
      return out;
    };

    const activeRequestedSignals =
      this.requestedSignals.size > 0
        ? Array.from(this.requestedSignals)
        : cfg.calibration.requestedSignals && cfg.calibration.requestedSignals.length > 0
          ? cfg.calibration.requestedSignals
          : undefined;

    if (opts?.useLatestFrame) {
      for (const laneId of readyLanes) {
        const plan = plans[laneId];
        const ctrl = new AbortController();
        this.laneAbortControllers[laneId] = ctrl;
        this.laneLastSent[laneId] = nowMs;
        this.laneInFlight[laneId] = true;
        const sentEpochs = this.backendCache.snapshotEpochs(plan.modalities);
        void this.serviceClient
          .inferFrame(
            {
              useLatestFrame: true,
              tasks: plan.tasks,
              engines: plan.engines,
              mirrorX: cfg.calibration.mirrorX,
              edgeThreshold: cfg.calibration.edgeThreshold,
              darkRoomBoost: cfg.calibration.darkRoomBoost,
              openVocabPrompts: cfg.calibration.openVocabPrompts,
              modelParams: buildLaneModelParams(plan),
              requestedSignals: activeRequestedSignals,
              helperModalities: plan.helperModalities.length > 0 ? plan.helperModalities : undefined,
              sourceFrameId: opts?.sourceFrameId,
              captureTsMs: opts?.captureTsMs ?? nowMs,
              broadcast: false,
            },
            { signal: ctrl.signal, timeoutMs: LANE_TIMEOUT_MS[laneId] },
          )
          .then((res) => {
            if (!ctrl.signal.aborted && res && res.ok) {
              for (const mod of plan.modalities) {
                this.laneErrors.delete(mod);
              }
              this.backendCache.applyLaneResponse(
                plan.modalities,
                sentEpochs,
                plan.ttlMs,
                res,
                performance.now(),
                { sourceFrameId: opts?.sourceFrameId, captureTsMs: opts?.captureTsMs ?? nowMs },
              );
            }
          })
          .catch((err) => {
            if (ctrl.signal.aborted) return;
            this.recordLaneFailure(plan.modalities, plan.engines, laneId, err);
          })
          .finally(() => {
            if (this.laneAbortControllers[laneId] === ctrl) {
              this.laneAbortControllers[laneId] = null;
              this.laneInFlight[laneId] = false;
            }
          });
      }
      return;
    }

    if (!sourceEl || typeof document === "undefined") return;
    const srcW =
      typeof HTMLVideoElement !== "undefined" && sourceEl instanceof HTMLVideoElement
        ? sourceEl.videoWidth
        : typeof HTMLImageElement !== "undefined" && sourceEl instanceof HTMLImageElement
          ? sourceEl.naturalWidth
          : (sourceEl as HTMLCanvasElement).width;
    const srcH =
      typeof HTMLVideoElement !== "undefined" && sourceEl instanceof HTMLVideoElement
        ? sourceEl.videoHeight
        : typeof HTMLImageElement !== "undefined" && sourceEl instanceof HTMLImageElement
          ? sourceEl.naturalHeight
          : (sourceEl as HTMLCanvasElement).height;
    if (srcW <= 0 || srcH <= 0) return;

    // Group ready lanes by their own optimal targetWidth so fast 60Hz Hands (512px) is NEVER
    // bloated by heavy OCR/YOLO (896px), while lanes sharing the same width share 1 JPEG Blob!
    type ReservedLane = {
      laneId: BackendLaneId;
      plan: (typeof plans)[BackendLaneId];
      ctrl: AbortController;
      sentEpochs: Record<string, number>;
      modelParams: Record<string, Record<string, unknown>>;
    };
    const groups = new Map<
      string,
      { targetW: number; targetH: number; jpegQuality: number; items: ReservedLane[] }
    >();

    for (const laneId of readyLanes) {
      const plan = plans[laneId];
      const targetW = Math.min(Math.max(256, plan.targetWidth), srcW);
      const targetH = Math.max(144, Math.round((targetW * srcH) / srcW));
      const key = `${targetW}x${targetH}`;
      const ctrl = new AbortController();
      this.laneAbortControllers[laneId] = ctrl;
      this.laneLastSent[laneId] = nowMs;
      this.laneInFlight[laneId] = true;
      const item: ReservedLane = {
        laneId,
        plan,
        ctrl,
        sentEpochs: this.backendCache.snapshotEpochs(plan.modalities),
        modelParams: buildLaneModelParams(plan),
      };
      const existing = groups.get(key);
      if (existing) {
        existing.jpegQuality = Math.max(existing.jpegQuality, plan.jpegQuality);
        existing.items.push(item);
      } else {
        groups.set(key, { targetW, targetH, jpegQuality: plan.jpegQuality, items: [item] });
      }
    }

    for (const [key, grp] of groups.entries()) {
      let c = this.inferCanvases.get(key);
      if (!c) {
        c = document.createElement("canvas");
        c.width = grp.targetW;
        c.height = grp.targetH;
        this.inferCanvases.set(key, c);
      } else if (c.width !== grp.targetW || c.height !== grp.targetH) {
        c.width = grp.targetW;
        c.height = grp.targetH;
      }
      const ctx = c.getContext("2d");
      let drawn = false;
      if (ctx) {
        try {
          ctx.drawImage(sourceEl, 0, 0, c.width, c.height);
          drawn = true;
        } catch {
          drawn = false;
        }
      }
      if (!drawn) {
        for (const item of grp.items) {
          if (this.laneAbortControllers[item.laneId] === item.ctrl) {
            this.laneAbortControllers[item.laneId] = null;
            this.laneInFlight[item.laneId] = false;
          }
        }
        continue;
      }

      const dispatchGroup = (blob: Blob | null, fallbackDataUrl?: string) => {
        for (const item of grp.items) {
          if (item.ctrl.signal.aborted) {
            if (this.laneAbortControllers[item.laneId] === item.ctrl) {
              this.laneAbortControllers[item.laneId] = null;
              this.laneInFlight[item.laneId] = false;
            }
            continue;
          }
          const wantsGpuFields =
            this.channel.getFieldBank().listenerCount() > 0 ||
            this.requestedSignals.has("gpuFields");
          const meta = {
            tasks: item.plan.tasks,
            engines: item.plan.engines,
            mirrorX: cfg.calibration.mirrorX,
            edgeThreshold: cfg.calibration.edgeThreshold,
            darkRoomBoost: cfg.calibration.darkRoomBoost,
            openVocabPrompts: cfg.calibration.openVocabPrompts,
            modelParams: item.modelParams,
            requestedSignals: activeRequestedSignals,
            helperModalities:
              item.plan.helperModalities.length > 0 ? item.plan.helperModalities : undefined,
            sourceFrameId: opts?.sourceFrameId,
            captureTsMs: opts?.captureTsMs ?? nowMs,
            ...(wantsGpuFields ? { fieldProfile: "gpu-hq" as const } : {}),
            broadcast: false,
          };
          const reqOpts = {
            signal: item.ctrl.signal,
            timeoutMs: LANE_TIMEOUT_MS[item.laneId],
            acceptStfd: wantsGpuFields,
          };
          const reqPromise = blob
            ? this.serviceClient.inferFrameBinary(blob, meta, reqOpts)
            : fallbackDataUrl
              ? this.serviceClient.inferFrame({ jpegBase64: fallbackDataUrl, ...meta }, reqOpts)
              : Promise.resolve(null);
          void reqPromise
            .then((res) => {
              if (!item.ctrl.signal.aborted && res && res.ok) {
                for (const mod of item.plan.modalities) {
                  this.laneErrors.delete(mod);
                }
                if (res.binaryFields && res.binaryFields.length > 0) {
                  this.channel.getFieldBank().putMany(res.binaryFields, performance.now());
                }
                this.backendCache.applyLaneResponse(
                  item.plan.modalities,
                  item.sentEpochs,
                  item.plan.ttlMs,
                  res,
                  performance.now(),
                  { sourceFrameId: opts?.sourceFrameId, captureTsMs: opts?.captureTsMs ?? nowMs },
                );
              }
            })
            .catch((err) => {
              if (item.ctrl.signal.aborted) return;
              this.recordLaneFailure(item.plan.modalities, item.plan.engines, item.laneId, err);
            })
            .finally(() => {
              if (this.laneAbortControllers[item.laneId] === item.ctrl) {
                this.laneAbortControllers[item.laneId] = null;
                this.laneInFlight[item.laneId] = false;
              }
            });
        }
      };

      if (typeof c.toBlob === "function") {
        const canvasRef = c;
        c.toBlob(
          (blob) => {
            if (blob && blob.size > 0) {
              dispatchGroup(blob);
            } else {
              let fallback: string | undefined;
              try {
                fallback = canvasRef.toDataURL("image/jpeg", grp.jpegQuality);
              } catch {
                fallback = undefined;
              }
              dispatchGroup(null, fallback);
            }
          },
          "image/jpeg",
          grp.jpegQuality,
        );
      } else {
        let fallback: string | undefined;
        try {
          fallback = c.toDataURL("image/jpeg", grp.jpegQuality);
        } catch {
          fallback = undefined;
        }
        dispatchGroup(null, fallback);
      }
    }
  }

  private sampleLiveMicAudio(
    faces: SpatialFrame["faces"],
    nowMs: number,
    cfg: SpatialTrackerConfig,
  ): SpatialFrame["audio"] {
    if (!cfg.router.audio?.enabled && !cfg.router.subjects?.enabled) return null;
    if (!this.audioVad || !this.audioVad.isActive()) return null;
    const live = this.audioVad.sample(faces ?? [], nowMs);
    const requestedAudioId = cfg.router.audio?.primaryEngineId ?? "browser:webaudio-vad";
    const wantsBackendAudio = requestedAudioId.startsWith("backend:");
    const postIntervalMs = wantsBackendAudio ? 120 : 260;

    if (live && this.callbacks.getServiceOnline() && nowMs - this.lastAudioPostMs >= postIntervalMs) {
      this.lastAudioPostMs = nowMs;
      const pcm = this.audioVad.getLatestPcmChunk();
      const audioParams = resolveEffectiveModelParams(
        "audio",
        requestedAudioId,
        cfg.calibration.modelParams,
      );
      const postT0 = performance.now();
      void this.serviceClient
        .postAudio({
          rmsDb: live.rmsDb,
          vadActive: live.vadActive,
          activeSpeakerTrackId: live.activeSpeakerTrackId ?? null,
          speakerScores: live.speakerScores,
          pcmSamples: pcm?.pcmSamples,
          sampleRate: pcm?.sampleRate,
          vadThreshold: typeof audioParams.vadThreshold === "number" ? audioParams.vadThreshold : undefined,
          hangoverMs: typeof audioParams.hangoverMs === "number" ? audioParams.hangoverMs : undefined,
        })
        .then((res) => {
          if (res?.ok && res.audio) {
            this.latestBackendAudio = {
              audio: res.audio,
              atMs: performance.now(),
              latencyMs: Number((performance.now() - postT0).toFixed(1)),
            };
          }
        })
        .catch(() => {});
    }

    if (wantsBackendAudio) {
      if (this.latestBackendAudio && nowMs - this.latestBackendAudio.atMs < 1500) {
        return {
          ...this.latestBackendAudio.audio,
          // Keep requested backend model tag when Silero/Light-ASD genuinely ran on :8770
          engineId:
            requestedAudioId === "backend:silero-vad"
              ? "backend:silero-vad"
              : (this.latestBackendAudio.audio.engineId ?? requestedAudioId),
        };
      }
      return null;
    }

    return live;
  }

  public setGroundingResult(result: SpatialFrame["grounding"]): void {
    this.latestGrounding = result;
  }

  public setScene3dResult(result: SpatialFrame["scene3d"]): void {
    this.latestScene3d = result;
  }

  public setAcousticTranscript(transcript: string | null, command: string | null, engineId?: string): void {
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    this.latestBackendAcoustic = {
      acoustic: {
        triggers: command
          ? [{ kind: "speech", score: 0.92, atMs: Math.round(nowMs), label: command }]
          : [],
        transcript,
        command,
        lastTriggerKind: command ? "speech" : null,
        lastTriggerAtMs: command ? Math.round(nowMs) : null,
        engineId: engineId ?? "backend:mlx-moonshine",
      },
      atMs: nowMs,
      latencyMs: 12,
    };
  }

  private sampleLiveAcoustic(
    nowMs: number,
    cfg: SpatialTrackerConfig,
  ): SpatialFrame["acoustic"] {
    if (!cfg.router.acoustic?.enabled) return null;
    const requestedId = cfg.router.acoustic.primaryEngineId ?? "browser:webaudio-acoustic";
    const live = this.audioVad && this.audioVad.isActive() ? this.audioVad.sampleAcoustic(nowMs) : null;

    if (
      requestedId.startsWith("backend:") &&
      this.audioVad &&
      this.audioVad.isActive() &&
      this.callbacks.getServiceOnline() &&
      nowMs - this.lastAcousticPostMs >= 260
    ) {
      this.lastAcousticPostMs = nowMs;
      const pcm = this.audioVad.getLatestPcmChunk(requestedId === "backend:yamnet-events" ? 4096 : 8000);
      if (pcm && pcm.pcmSamples.length > 0) {
        const t0 = performance.now();
        void this.serviceClient
          .transcribeAudio({
            pcmSamples: pcm.pcmSamples,
            sampleRate: pcm.sampleRate,
            engineId: requestedId,
            customClasses: cfg.calibration.customYamnetClasses,
            requestedSignals: this.requestedSignals.size > 0 ? Array.from(this.requestedSignals) : undefined,
          })
          .then((res) => {
            if (res?.ok && res.acoustic) {
              this.latestBackendAcoustic = {
                acoustic: res.acoustic,
                atMs: performance.now(),
                latencyMs: Number((res.latencyMs ?? performance.now() - t0).toFixed(1)),
              };
            }
          })
          .catch(() => {});
      }
    }

    if (requestedId.startsWith("backend:")) {
      if (this.latestBackendAcoustic && nowMs - this.latestBackendAcoustic.atMs < 4000) {
        return this.latestBackendAcoustic.acoustic;
      }
      return null;
    }

    if (this.latestBackendAcoustic && nowMs - this.latestBackendAcoustic.atMs < 4000 && requestedId === "browser:moonshine-webgpu") {
      return this.latestBackendAcoustic.acoustic;
    }

    return live;
  }

  private customGestureState: Record<string, unknown> = {};

  private attachAvatarAndBodyActions(frame: SpatialFrame, cfg: SpatialTrackerConfig): void {
    const wantsAvatar =
      Boolean(cfg.router.pose?.enabled) ||
      Boolean(frame.pose) ||
      this.requestedSignals.has("avatar3d") ||
      this.requestedSignals.has("bodyActions");
    if (!wantsAvatar) return;

    const stageCalibration = cfg.calibration.stageCalibration ?? frame.stageCalibration ?? null;
    if (stageCalibration) {
      frame.stageCalibration = stageCalibration;
    }

    const srcAspect =
      frame.source.width > 0 && frame.source.height > 0
        ? frame.source.width / frame.source.height
        : 16 / 9;
    const avatar =
      frame.avatar ??
      this.avatarSolver.update({
        pose: frame.pose,
        hands: frame.hands,
        face: frame.face,
        subjectDepthM: frame.depth?.subjectDepthM ?? null,
        stageCalibration,
        mirrorX: cfg.calibration.mirrorX,
        aspectRatio: srcAspect,
        timestampMs: frame.timestampMs,
      });

    frame.avatar = avatar;
    if (avatar && (!frame.avatars || frame.avatars.length === 0)) {
      frame.avatars = [avatar];
    }

    const neuralAction = frame.bodyActions?.neuralAction ?? null;
    frame.bodyActions = this.bodyActionEngine.update({
      avatar,
      objects: frame.objects,
      stageCalibration,
      neuralAction,
      timestampMs: frame.timestampMs,
    });
  }

  private attachCustomGestureActions(frame: SpatialFrame): void {
    const customPrims = getGesturePrimitives().filter((p) => typeof p.evaluate === "function");
    if (customPrims.length === 0) return;
    const customActions: Record<string, { active: boolean; value?: number; triggered?: boolean }> = {};
    for (const prim of customPrims) {
      try {
        const res = prim.evaluate!(frame, this.customGestureState);
        if (res) customActions[prim.id] = res;
      } catch {
        // ignore faulty user custom hook
      }
    }
    if (Object.keys(customActions).length > 0) {
      frame.controls = { ...frame.controls, customActions };
    }
  }

  /**
   * Returns the set of modalities currently gated asleep by the active Spatial Recipe
   * whose keep-alive window has expired (so they consume 0% GPU until their gate fires).
   */
  public getGatedSleepCategories(nowMs: number): Set<CategoryId> {
    const recipe = this.callbacks.getActiveRecipe?.() ?? this.recipeRunner.getRecipe();
    const gatedAll = getRecipeGatedModalities(recipe);
    const sleeping = new Set<CategoryId>();
    for (const cat of gatedAll) {
      const wakeUntil = this.gatedWakeUntilMs.get(cat) ?? 0;
      if (nowMs >= wakeUntil) {
        sleeping.add(cat);
      }
    }
    return sleeping;
  }

  /**
   * Returns the set of modalities currently woken by a Spatial Recipe `enableModalities` gate
   * within their active keep-alive window.
   */
  public getGatedWakeCategories(nowMs: number): Set<CategoryId> {
    const woken = new Set<CategoryId>();
    for (const [cat, wakeUntil] of this.gatedWakeUntilMs.entries()) {
      if (nowMs < wakeUntil) {
        woken.add(cat);
      }
    }
    return woken;
  }

  /**
   * Executes the pure `SpatialRecipeRunner.step()` downstream of `SpatialGestureEngine.update()`,
   * attaches `frame.zones` / `frame.recipeSignals`, extends `enableModalities` keep-alive windows,
   * and enforces strict per-rule cooldowns (>=500ms) + single-in-flight guards on `triggerOnDemand`.
   */
  public applySpatialRecipe(frame: SpatialFrame, nowMs: number): void {
    const recipe = this.callbacks.getActiveRecipe?.() ?? null;
    if (recipe !== this.lastRecipeRef) {
      this.lastRecipeRef = recipe;
      this.recipeRunner.setRecipe(recipe);
      this.gatedWakeUntilMs.clear();
      this.gateLastFiredAtMs.clear();
    }
    if (!recipe) {
      this.lastRecipeStepMs = nowMs;
      return;
    }

    const dtSec =
      this.lastRecipeStepMs > 0 && nowMs > this.lastRecipeStepMs
        ? Math.min(0.25, Math.max(0.001, (nowMs - this.lastRecipeStepMs) / 1000))
        : 1 / 60;
    this.lastRecipeStepMs = nowMs;

    let coordGraph = this.callbacks.getCoordinateGraph?.() ?? null;
    if (!coordGraph && frame.stageCalibration) {
      coordGraph = coordinateGraphFromProjectorCalibration(frame.stageCalibration);
    }

    const stepOut = this.recipeRunner.step(frame, dtSec, coordGraph);
    if (Object.keys(stepOut.zones).length > 0) {
      frame.zones = stepOut.zones;
    }
    if (Object.keys(stepOut.signals).length > 0) {
      frame.recipeSignals = stepOut.signals;
    }

    for (const req of stepOut.gateRequests) {
      if (req.enableModalities) {
        const wakeUntil = nowMs + req.keepAliveMs;
        for (const cat of req.enableModalities) {
          const prevUntil = this.gatedWakeUntilMs.get(cat) ?? 0;
          if (wakeUntil > prevUntil) {
            this.gatedWakeUntilMs.set(cat, wakeUntil);
          }
        }
      }

      if (req.triggerOnDemand && this.callbacks.onTriggerOnDemandGate) {
        const target = req.triggerOnDemand;
        const cooldownMs = Math.max(500, req.cooldownMs || 2000);
        const lastFired = this.gateLastFiredAtMs.get(req.ruleId) ?? -Infinity;
        if (nowMs - lastFired < cooldownMs) continue;
        if (this.onDemandGateInFlight.has(target)) continue;

        this.gateLastFiredAtMs.set(req.ruleId, nowMs);
        this.onDemandGateInFlight.add(target);
        void Promise.resolve(this.callbacks.onTriggerOnDemandGate(target))
          .catch(() => {})
          .finally(() => {
            this.onDemandGateInFlight.delete(target);
          });
      }
    }
  }

  private tick = (): void => {
    if (!this.running) return;
    // Background-tab hibernation: ~0% CPU/GPU drain while user is viewing another tab
    if (typeof document !== "undefined" && document.hidden) {
      this.rafId = window.requestAnimationFrame(this.tick);
      return;
    }
    const nowMs = performance.now();
    const cfg = this.callbacks.getConfig();
    const uxProfile = this.callbacks.getUxProfile();
    const allowFallback = this.callbacks.getAllowFallback();
    const serviceOnline = this.callbacks.getServiceOnline();
    const backendEngines = this.callbacks.getBackendEngines();
    const allEngines = this.callbacks.getAllEngines();
    const backendAvailableSet = new Set(backendEngines.filter((e) => e.available).map((e) => e.id));
    const { activeMethodId, methods, ghostCompare } = this.callbacks.getAbcState();

    // Legacy JSON Clip Replay mode
    if (this.replayingClip && this.recordedClip.length > 0) {
      const sample = this.recordedClip[this.replayIndex % this.recordedClip.length];
      this.replayIndex = (this.replayIndex + 1) % this.recordedClip.length;
      const replayed: SpatialFrame = { ...sample, frameSeq: ++this.seq, timestampMs: nowMs };
      this.channel.publish(replayed);
      if (nowMs - this.lastSummaryPushMs >= 220) {
        this.lastSummaryPushMs = nowMs;
        this.pushTelemetry(replayed, nowMs);
      }
      this.rafId = window.requestAnimationFrame(this.tick);
      return;
    }

    // Idle browser plugin reclamation every 10s
    if (this.browserRouter && nowMs - this.lastIdleSweepMs >= 10_000) {
      this.lastIdleSweepMs = nowMs;
      const activeIds = new Set(
        Object.values(cfg.router)
          .filter((s) => s?.enabled)
          .map((s) => s!.primaryEngineId),
      );
      this.browserRouter.sweepIdlePlugins(nowMs, activeIds);
    }

    const tickT0 = performance.now();
    let frame: SpatialFrame | null = null;
    let frameProcMs = 0;

    if (cfg.sourceKind === "synthetic") {
      if (this.syntheticGen) {
        frame = this.syntheticGen.nextFrame(nowMs, cfg.calibration);
        frame.routingStatus = this.switchController.reconcile({
          router: cfg.router,
          activeEngines: frame.activeEngines,
          timingsMs: frame.timingsMs,
          nowMs,
          allowFallback,
          simulatedCategories: new Set(Object.keys(cfg.router)),
          catalog: allEngines,
          backendOnline: serviceOnline,
          backendAvailableIds: backendAvailableSet,
        });
        frameProcMs = performance.now() - tickT0;
      }
    } else if (cfg.sourceKind === "recorded-video") {
      const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - this.lastPlaybackTickMs) / 1000));
      this.lastPlaybackTickMs = nowMs;
      const isFileClip = this.recordedScenario === "uploaded" || this.recordedScenario === "captured";

      if (isFileClip) {
        const vid = this.recordedVideoEl;
        if (vid && vid.readyState >= 2 && vid.videoWidth > 0) {
          this.playbackTimeSec = vid.currentTime;
          if (Number.isFinite(vid.duration) && vid.duration > 0) this.playbackDurationSec = vid.duration;
          // 100% live-webcam real-time parity: prefer requestVideoFrameCallback's exact decoded frame
          // counter (strictly 30Hz on 30fps footage even on 120Hz ProMotion screens!), falling back to
          // currentTime in headless/test environments without RVFC.
          const hasRvfcCounter = this.recordedVideoFrameSeq > 0;
          const isNewRecordedFrame = this.forceNextRecordedFrame
            ? true
            : hasRvfcCounter
              ? this.recordedVideoFrameSeq !== this.lastRecordedVideoFrameSeq
              : vid.currentTime !== this.lastVideoTime;
          if (isNewRecordedFrame) {
            this.lastVideoTime = vid.currentTime;
            if (hasRvfcCounter) this.lastRecordedVideoFrameSeq = this.recordedVideoFrameSeq;
            this.forceNextRecordedFrame = false;
            this.bumpFps(nowMs, 700);
            const res = this.processPixelSource({
              sourceEl: vid,
              width: vid.videoWidth,
              height: vid.videoHeight,
              sourceKind: "recorded-video",
              cfg,
              uxProfile,
              allowFallback,
              serviceOnline,
              backendAvailableSet,
              allEngines,
              activeMethodId,
              methods,
              ghostCompare,
              nowMs,
              tickT0,
            });
            frame = res.frame;
            frameProcMs = res.procMs;
          }
        }
      } else {
        this.bumpFps(nowMs, 700);
        // Built-in procedural demo clip: honestly marks synthetic skeleton/face/pose as `simulated`,
        // while keeping genuine pixel-processed outputs (Sobel/Hough, ELSED, Depth ONNX, AprilTag) `live`!
        const meta = BUILTIN_RECORDED_SCENARIOS.find((s) => s.id === this.recordedScenario) ?? BUILTIN_RECORDED_SCENARIOS[0];
        this.playbackDurationSec = meta.durationSec;
        if (this.playbackPlaying) {
          let nextT = this.playbackTimeSec + dtSec * this.playbackSpeed;
          if (nextT >= meta.durationSec) nextT = this.playbackLoop ? nextT % meta.durationSec : meta.durationSec;
          this.playbackTimeSec = nextT;
        }
        if (!this.recordedCanvas && typeof document !== "undefined") {
          this.recordedCanvas = document.createElement("canvas");
        }
        const canvasEl = this.recordedCanvas;
        const sample = renderProceduralScenarioFrame({
          scenarioId: meta.id,
          timeSec: this.playbackTimeSec,
          canvas: canvasEl,
          calibration: cfg.calibration,
          engineLabel: cfg.router.hands.primaryEngineId,
        });
        this.latestRecordedPhase = sample.phaseLabel;

        if (canvasEl) {
          this.scheduleBackendInfer(canvasEl, cfg, nowMs, {
            excludeCategories: PROCEDURAL_SYNTH_CATS,
          });
        }
        const backendInfer = this.backendCache.buildMergedSnapshot(cfg, nowMs);
        const browserRes =
          canvasEl && this.browserRouter
            ? this.browserRouter.processFrame({
                source: canvasEl,
                timestampMs: nowMs,
                router: cfg.router,
                calibration: cfg.calibration,
                backendAvailableIds: backendAvailableSet,
                skipMediaPipe: true,
                allowFallback,
                requestedSignals: this.requestedSignals,
              })
            : null;

        const simulatedCats = new Set<CategoryId>();
        if (cfg.router.hands.enabled) simulatedCats.add("hands");
        if (cfg.router.face.enabled) simulatedCats.add("face");
        if (cfg.router.pose.enabled) simulatedCats.add("pose");
        const segReq = cfg.router.segmentation.primaryEngineId;
        const segBackendPending =
          serviceOnline && isBackendEngineId(segReq) && backendAvailableSet.has(segReq);
        if (
          cfg.router.segmentation.enabled &&
          !backendInfer?.activeEngines.segmentation &&
          !segBackendPending
        ) {
          simulatedCats.add("segmentation");
        }
        const objReq = cfg.router.objects.primaryEngineId;
        const objBackendPending =
          serviceOnline && isBackendEngineId(objReq) && backendAvailableSet.has(objReq);
        if (
          cfg.router.objects.enabled &&
          !backendInfer?.activeEngines.objects &&
          !objBackendPending
        ) {
          simulatedCats.add("objects");
        }

        const edges =
          cfg.router.geometry.enabled && !cfg.router.geometry.primaryEngineId.startsWith("browser:") && backendInfer?.edges
            ? backendInfer.edges
            : (browserRes?.edges ?? null);
        const lines =
          cfg.router.geometry.enabled && !cfg.router.geometry.primaryEngineId.startsWith("browser:") && backendInfer?.lines
            ? backendInfer.lines
            : (browserRes?.lines ?? []);
        const scenDepth =
          cfg.router.depth.enabled && !cfg.router.depth.primaryEngineId.startsWith("browser:")
            ? (backendInfer?.depth ?? (allowFallback ? (browserRes?.depth ?? null) : null))
            : (browserRes?.depth ?? null);

        const activeEngines: Record<string, string | undefined> = {};
        for (const cat of Object.keys(cfg.router)) {
          const slot = cfg.router[cat];
          if (!slot?.enabled) continue;
          const prefersBrowser = slot.primaryEngineId.startsWith("browser:");
          if (!prefersBrowser && backendInfer?.activeEngines[cat]) {
            activeEngines[cat] = backendInfer.activeEngines[cat];
          } else if (browserRes?.activeEngines[cat]) {
            activeEngines[cat] = browserRes.activeEngines[cat];
          } else if (backendInfer?.activeEngines[cat]) {
            activeEngines[cat] = backendInfer.activeEngines[cat];
          }
        }

        const scenPoses = cfg.router.pose.enabled || sample.poses.length > 1 ? sample.poses : [];
        const scenFaces = cfg.router.face.enabled || sample.faces.length > 1 ? sample.faces : [];
        const liveMic = this.sampleLiveMicAudio(scenFaces, nowMs, cfg);
        const scenAudio = liveMic ?? backendInfer?.audio ?? sample.audio ?? null;
        if (liveMic) activeEngines.audio = liveMic.engineId ?? "browser:webaudio-vad";

        const gatedHands = cfg.router.hands.enabled ? sample.hands : [];
        const multiRes = cfg.router.subjects.enabled
          ? this.subjectTracker.update({
              poses: scenPoses,
              faces: scenFaces,
              hands: gatedHands,
              instanceMasks: sample.instanceMasks ?? null,
              audio: scenAudio,
              timestampMs: nowMs,
              calibration: cfg.calibration,
            })
          : null;
        if (multiRes && !activeEngines.subjects) activeEngines.subjects = "browser:iou-tracker";

        const controls = this.gestureEngine.update({
          hands: multiRes ? multiRes.primaryHands : gatedHands,
          face: multiRes ? multiRes.primaryFace : cfg.router.face.enabled ? sample.face : null,
          pose: multiRes ? multiRes.primaryPose : cfg.router.pose.enabled ? sample.pose : null,
          depth: scenDepth,
          timestampMs: nowMs,
          calibration: cfg.calibration,
          uxProfile,
          aspectRatio: 16 / 9,
          mirrored: cfg.calibration.mirrorX,
          hitContext: this.arenaHitContext,
        });

        let ghostPointer: SpatialFrame["ghostPointer"] = null;
        if (ghostCompare) {
          const altId: AbcSlotId = activeMethodId === "A" ? "B" : "A";
          const altM = methods[altId];
          const gCtrl = this.ghostGestureEngine.update({
            hands: sample.hands,
            face: null,
            pose: null,
            timestampMs: nowMs,
            calibration: { ...cfg.calibration, minCutoffHz: altM.minCutoffHz, betaSpeed: altM.betaSpeed, deadzone: altM.deadzone },
          });
          if (gCtrl.active && gCtrl.pointer) ghostPointer = { x: gCtrl.pointer.x, y: gCtrl.pointer.y, label: altId };
        }

        const timingsMs: Record<string, number> = {
          ...(browserRes?.timingsMs ?? {}),
          ...(backendInfer?.timingsMs ?? {}),
        };
        frameProcMs = Math.max(0.4, performance.now() - tickT0);

        const scenAcoustic = this.sampleLiveAcoustic(nowMs, cfg) ?? backendInfer?.acoustic ?? null;
        const scenGrounding = this.latestGrounding ?? backendInfer?.grounding ?? browserRes?.grounding ?? null;
        const scenScene3d = this.latestScene3d ?? backendInfer?.scene3d ?? null;
        const mergedRecordedBackendStatus = this.buildAugmentedBackendStatus(
          cfg,
          backendInfer?.routingStatus,
          {
            audio: liveMic ?? backendInfer?.audio ?? null,
            acoustic: scenAcoustic,
            grounding: scenGrounding,
            scene3d: scenScene3d,
          },
          allEngines,
          nowMs,
        );

        const routingStatus = this.switchController.reconcile({
          router: cfg.router,
          activeEngines,
          browserStatus: browserRes?.routingStatus,
          backendStatus: mergedRecordedBackendStatus,
          timingsMs,
          nowMs,
          allowFallback,
          simulatedCategories: simulatedCats,
          catalog: allEngines,
          backendOnline: serviceOnline,
          backendAvailableIds: backendAvailableSet,
        });

        frame = {
          schemaVersion: SPATIAL_SCHEMA_VERSION,
          frameSeq: ++this.seq,
          timestampMs: nowMs,
          source: {
            kind: "recorded-video",
            width: canvasEl?.width || 640,
            height: canvasEl?.height || 360,
            fps: this.fpsCounter.fps || 30,
            mirrored: cfg.calibration.mirrorX,
          },
          hands: cfg.router.hands.enabled ? (multiRes ? multiRes.annotatedHands : sample.hands) : [],
          face: multiRes ? multiRes.primaryFace : cfg.router.face.enabled ? sample.face : null,
          pose: multiRes ? multiRes.primaryPose : cfg.router.pose.enabled ? sample.pose : null,
          depth: scenDepth,
          edges,
          lines,
          segmentation: backendInfer?.segmentation ?? (sample.instanceMasks ? {
            width: sample.instanceMasks.width,
            height: sample.instanceMasks.height,
            gridBase64: sample.instanceMasks.alphaBase64 ?? sample.instanceMasks.idMapBase64,
            instanceCount: sample.instanceMasks.instances.length,
            coverage: 0.28,
            isAlphaMatte: true,
            engineId: sample.instanceMasks.engineId,
          } : null),
          trackedPoints: backendInfer?.trackedPoints ?? [],
          motionFlow: backendInfer?.motionFlow ?? null,
          normals: backendInfer?.normals ?? browserRes?.normals ?? null,
          subjects: multiRes?.subjects,
          primarySubjectId: multiRes?.primarySubjectId ?? null,
          faces: scenFaces,
          poses: scenPoses,
          objects: backendInfer?.objects?.length ? backendInfer.objects : (sample.objects ?? []),
          instanceMasks: backendInfer?.instanceMasks ?? sample.instanceMasks ?? null,
          bodyParts: backendInfer?.bodyParts ?? null,
          semantics: sample.ocrBlocks?.length || sample.fiducials?.length || backendInfer?.semantics ? {
            updatedAtMs: Math.round(nowMs),
            ...(backendInfer?.semantics ?? {}),
            ocrBlocks: backendInfer?.semantics?.ocrBlocks ?? sample.ocrBlocks,
            fiducials: backendInfer?.semantics?.fiducials ?? sample.fiducials,
          } : null,
          audio: scenAudio,
          calibration3d: backendInfer?.calibration3d ?? sample.calibration3d ?? null,
          preprocess: backendInfer?.preprocess ?? browserRes?.preprocess ?? null,
          acoustic: this.sampleLiveAcoustic(nowMs, cfg) ?? backendInfer?.acoustic ?? null,
          affect: backendInfer?.affect ?? browserRes?.affect ?? null,
          biometrics: backendInfer?.biometrics ?? browserRes?.biometrics ?? null,
          optics: backendInfer?.optics ?? browserRes?.optics ?? null,
          pointTrack: backendInfer?.pointTrack ?? browserRes?.pointTrack ?? null,
          grounding: this.latestGrounding ?? backendInfer?.grounding ?? browserRes?.grounding ?? null,
          scene3d: this.latestScene3d ?? backendInfer?.scene3d ?? null,
          wildlifeDocs: backendInfer?.wildlifeDocs ?? null,
          customOutputs: { ...(browserRes?.customOutputs ?? {}), ...(backendInfer?.customOutputs ?? {}) },
          routingStatus,
          controls,
          activeEngines,
          compare: null,
          ghostHands: ghostCompare ? sample.hands : undefined,
          ghostPointer,
          compareVisual: cfg.calibration.splitWipeEnabled ? {
            mode: "split-wipe",
            splitX: cfg.calibration.splitWipeX,
            labelA: methods.A.name.slice(0, 12),
            labelB: methods.B.name.slice(0, 12),
            altDepth: browserRes?.depth ?? null,
            altMask: null,
          } : null,
          timingsMs,
        };
      }
    } else if (cfg.sourceKind === "backend-stream" || cfg.sourceKind === "native-ane") {
      if (cfg.sourceKind === "native-ane") {
        this.scheduleBackendInfer(null, cfg, nowMs, { useLatestFrame: true, excludeNativeAneEngines: true });
      }
      const bFrame = this.latestBackendFrame;
      if (bFrame && nowMs - bFrame.timestampMs < 4000 && bFrame.frameSeq !== this.lastProcessedBackendSeq) {
        this.lastProcessedBackendSeq = bFrame.frameSeq;
        const extra = cfg.sourceKind === "native-ane" ? this.backendCache.buildMergedSnapshot(cfg, nowMs) : null;
        const srcW = bFrame.source.width || 1280;
        const srcH = bFrame.source.height || 720;

        const rawHands = cfg.router.hands.enabled ? (extra?.activeEngines.hands ? (extra.hands ?? []) : bFrame.hands) : [];
        const rawFace = cfg.router.face.enabled ? (extra?.activeEngines.face ? (extra.face ?? null) : bFrame.face) : null;
        const rawFaces = cfg.router.face.enabled ? (extra?.activeEngines.face ? (extra.faces ?? (rawFace ? [rawFace] : [])) : (bFrame.faces?.length ? bFrame.faces : rawFace ? [rawFace] : [])) : [];
        const rawPose = cfg.router.pose.enabled ? (extra?.activeEngines.pose ? (extra.pose ?? null) : bFrame.pose) : null;
        const rawPoses = cfg.router.pose.enabled ? (extra?.activeEngines.pose ? (extra.poses ?? (rawPose ? [rawPose] : [])) : (bFrame.poses?.length ? bFrame.poses : rawPose ? [rawPose] : [])) : [];
        const mergedDepth = cfg.router.depth.enabled ? (extra?.depth ?? bFrame.depth ?? null) : null;
        const mergedSeg = cfg.router.segmentation.enabled ? (extra?.segmentation ?? bFrame.segmentation ?? null) : null;
        const mergedInst = cfg.router.segmentation.enabled ? (extra?.instanceMasks ?? bFrame.instanceMasks ?? null) : null;
        const liveMic = this.sampleLiveMicAudio(rawFaces, nowMs, cfg);
        const mergedAudio = liveMic ?? extra?.audio ?? bFrame.audio ?? null;

        const multiRes = cfg.router.subjects.enabled
          ? this.subjectTracker.update({
              poses: rawPoses,
              faces: rawFaces,
              hands: rawHands,
              instanceMasks: mergedInst,
              backendSubjects: extra?.subjects ?? bFrame.subjects,
              audio: mergedAudio,
              timestampMs: nowMs,
              calibration: cfg.calibration,
            })
          : null;

        const rawPoseFinal = multiRes ? multiRes.primaryPose : rawPose;
        const smoothedPose =
          rawPoseFinal && cfg.router.pose.enabled
            ? this.poseSmoother.smoothPose(
                rawPoseFinal,
                nowMs,
                cfg.calibration.modelParams?.pose?.ikSmoothing === false
                  ? "one-euro"
                  : cfg.calibration.kinematicFilter === "raw"
                    ? "raw"
                    : "ik-bone-constrained",
                cfg.calibration.minCutoffHz,
                cfg.calibration.betaSpeed,
              )
            : rawPoseFinal;

        const controls =
          bFrame.controls?.active && cfg.sourceKind === "backend-stream"
            ? bFrame.controls
            : this.gestureEngine.update({
                hands: multiRes ? multiRes.primaryHands : rawHands,
                face: multiRes ? multiRes.primaryFace : rawFace,
                pose: smoothedPose,
                depth: mergedDepth,
                timestampMs: nowMs,
                calibration: cfg.calibration,
                uxProfile,
                aspectRatio: srcW / Math.max(1, srcH),
                mirrored: bFrame.source.mirrored ?? cfg.calibration.mirrorX,
                hitContext: this.arenaHitContext,
              });

        const activeEngines: Record<string, string | undefined> = {};
        for (const cat of Object.keys(cfg.router)) {
          if (!cfg.router[cat]?.enabled && !(cat === "preprocess" && cfg.calibration.darkRoomBoost)) continue;
          const eId = extra?.activeEngines[cat] ?? bFrame.activeEngines[cat];
          if (eId) activeEngines[cat] = eId;
        }
        if (liveMic) activeEngines.audio = liveMic.engineId ?? "browser:webaudio-vad";
        if (multiRes && !activeEngines.subjects) activeEngines.subjects = "browser:iou-tracker";

        const timingsMs: Record<string, number> = { ...bFrame.timingsMs, ...(extra?.timingsMs ?? {}) };
        const mergedAneStatus = this.buildAugmentedBackendStatus(
          cfg,
          { ...(bFrame.routingStatus ?? {}), ...(extra?.routingStatus ?? {}) },
          {
            audio: mergedAudio,
            acoustic: cfg.router.acoustic?.enabled ? (this.sampleLiveAcoustic(nowMs, cfg) ?? extra?.acoustic ?? bFrame.acoustic ?? null) : null,
            grounding: cfg.router.grounding?.enabled ? (this.latestGrounding ?? extra?.grounding ?? bFrame.grounding ?? null) : null,
            scene3d: cfg.router.scene3d?.enabled ? (this.latestScene3d ?? extra?.scene3d ?? bFrame.scene3d ?? null) : null,
          },
          allEngines,
          nowMs,
        );
        const routingStatus = this.switchController.reconcile({
          router: cfg.router,
          activeEngines,
          backendStatus: mergedAneStatus,
          timingsMs,
          nowMs,
          allowFallback,
          catalog: allEngines,
          backendOnline: serviceOnline,
          backendAvailableIds: backendAvailableSet,
        });

        frame = {
          ...bFrame,
          frameSeq: ++this.seq,
          timestampMs: nowMs,
          hands: multiRes ? multiRes.annotatedHands : rawHands,
          face: multiRes ? multiRes.primaryFace : rawFace,
          faces: rawFaces,
          pose: smoothedPose,
          poses: rawPoses,
          depth: mergedDepth,
          normals: cfg.router.depth.enabled || cfg.router.geometry.enabled ? (extra?.normals ?? bFrame.normals ?? null) : null,
          segmentation: mergedSeg,
          instanceMasks: mergedInst,
          bodyParts: cfg.router.segmentation.enabled ? (extra?.bodyParts ?? bFrame.bodyParts ?? null) : null,
          edges: cfg.router.geometry.enabled ? (extra?.edges ?? bFrame.edges ?? null) : null,
          lines: cfg.router.geometry.enabled ? (extra?.lines ?? bFrame.lines ?? []) : [],
          calibration3d: cfg.router.geometry.enabled ? (extra?.calibration3d ?? bFrame.calibration3d ?? null) : null,
          objects: cfg.router.objects.enabled ? (extra?.objects ?? bFrame.objects ?? []) : [],
          motionFlow: cfg.router.motion.enabled ? (extra?.motionFlow ?? bFrame.motionFlow ?? null) : null,
          trackedPoints: cfg.router.motion.enabled ? (extra?.trackedPoints ?? bFrame.trackedPoints ?? []) : [],
          semantics: cfg.router.semantics.enabled || cfg.router.objects.enabled ? (extra?.semantics ?? bFrame.semantics ?? null) : null,
          preprocess: cfg.router.preprocess.enabled || cfg.calibration.darkRoomBoost ? (extra?.preprocess ?? bFrame.preprocess ?? null) : null,
          subjects: cfg.router.subjects.enabled ? (multiRes?.subjects ?? bFrame.subjects) : [],
          primarySubjectId: cfg.router.subjects.enabled ? (multiRes?.primarySubjectId ?? bFrame.primarySubjectId ?? null) : null,
          audio: mergedAudio,
          acoustic: cfg.router.acoustic?.enabled ? (this.sampleLiveAcoustic(nowMs, cfg) ?? extra?.acoustic ?? bFrame.acoustic ?? null) : null,
          affect: cfg.router.affect?.enabled ? (extra?.affect ?? bFrame.affect ?? null) : null,
          biometrics: cfg.router.biometrics?.enabled ? (extra?.biometrics ?? bFrame.biometrics ?? null) : null,
          optics: cfg.router.optics?.enabled ? (extra?.optics ?? bFrame.optics ?? null) : null,
          pointTrack: cfg.router.pointTrack?.enabled ? (extra?.pointTrack ?? bFrame.pointTrack ?? null) : null,
          grounding: cfg.router.grounding?.enabled ? (this.latestGrounding ?? extra?.grounding ?? bFrame.grounding ?? null) : null,
          scene3d: cfg.router.scene3d?.enabled ? (this.latestScene3d ?? extra?.scene3d ?? bFrame.scene3d ?? null) : null,
          wildlifeDocs: cfg.router.wildlifeDocs?.enabled ? (extra?.wildlifeDocs ?? bFrame.wildlifeDocs ?? null) : null,
          customOutputs: { ...(bFrame.customOutputs ?? {}), ...(extra?.customOutputs ?? {}) },
          routingStatus,
          activeEngines,
          timingsMs,
          controls,
        };
        frameProcMs = Object.values(timingsMs).reduce((s, v) => s + v, 0);
      }
    } else {
      // Live Webcam, Phone QR, or Blackmagic MJPEG (:8770)
      const mediaEl: HTMLVideoElement | HTMLImageElement | null =
        cfg.sourceKind === "blackmagic" ? this.headlessImg : this.headlessVideo;
      const isVideo = typeof HTMLVideoElement !== "undefined" && mediaEl instanceof HTMLVideoElement;
      // Note: Do NOT gate live multipart MJPEG <img> on `img.complete` (can be false while stream is open!)
      const ready = isVideo
        ? mediaEl.readyState >= 2 && mediaEl.videoWidth > 0
        : Boolean(
            mediaEl &&
              (mediaEl as HTMLImageElement).naturalWidth > 0 &&
              (mediaEl as HTMLImageElement).naturalHeight > 0,
          );
      // Pace live MJPEG browser inference cleanly (~33Hz max) so 60-120Hz displays don't waste GPU on identical 30fps frames
      const isNewFrame = isVideo
        ? mediaEl.currentTime !== this.lastVideoTime
        : nowMs - this.lastMjpegProcessMs >= 28;

      if (ready && mediaEl && isNewFrame) {
        if (isVideo) this.lastVideoTime = mediaEl.currentTime;
        else this.lastMjpegProcessMs = nowMs;
        this.bumpFps(nowMs, 750);
        const res = this.processPixelSource({
          sourceEl: mediaEl,
          width: isVideo ? mediaEl.videoWidth : (mediaEl as HTMLImageElement).naturalWidth,
          height: isVideo ? mediaEl.videoHeight : (mediaEl as HTMLImageElement).naturalHeight,
          sourceKind: cfg.sourceKind,
          cfg,
          uxProfile,
          allowFallback,
          serviceOnline,
          backendAvailableSet,
          allEngines,
          activeMethodId,
          methods,
          ghostCompare,
          nowMs,
          tickT0,
        });
        frame = res.frame;
        frameProcMs = res.procMs;
      }
    }

    if (frame) {
      this.attachAvatarAndBodyActions(frame, cfg);
      this.attachCustomGestureActions(frame);
      this.getOrLoadCustomOnnxManager(cfg)?.stepTemporalModels(frame, cfg);
      this.applySpatialRecipe(frame, nowMs);
      this.abcCollector?.recordFrame(activeMethodId, frame, frameProcMs);
      this.channel.publish(frame);

      const diag = frame.controls.diagnostics;
      this.flightBuffer.push({
        t: Math.round(nowMs),
        gesture: frame.controls.gesture,
        rawPose: diag?.rawPose ?? frame.controls.gesture,
        fsmState: diag?.fsmState ?? "idle",
        blockReason: diag?.blockReason ?? null,
        fingerCurls: diag?.primaryHandAnatomy?.fingerCurls ?? null,
        pinchRatio: diag?.primaryHandAnatomy?.pinchRatio ?? null,
        palmFacing: diag?.primaryHandAnatomy?.palmFacing ?? null,
        proxemicRatio: diag?.proxemicRatio ?? 1,
        depthNorm: frame.depth?.subjectDepthNorm ?? null,
        gazeX: frame.face?.gaze?.screenNorm?.x ?? null,
        gazeY: frame.face?.gaze?.screenNorm?.y ?? null,
      });
      if (this.flightBuffer.length > 95) this.flightBuffer.shift();

      let finishedClipCount: number | undefined;
      if (this.recordingClip) {
        this.recordedClip.push(frame);
        if (this.recordedClip.length >= 150) {
          this.recordingClip = false;
          finishedClipCount = this.recordedClip.length;
        }
      }

      const nextRoutingSig = this.buildRoutingSig(frame.routingStatus);
      const routingTransitioned = nextRoutingSig !== this.lastRoutingStateSig;
      if (routingTransitioned) {
        this.lastRoutingStateSig = nextRoutingSig;
      }

      if (
        finishedClipCount !== undefined ||
        routingTransitioned ||
        nowMs - this.lastSummaryPushMs >= 220
      ) {
        this.lastSummaryPushMs = nowMs;
        this.recordDomainCoverage(frame);
        this.pushTelemetry(frame, nowMs, finishedClipCount);
      }
    } else if (
      (cfg.sourceKind === "native-ane" || cfg.sourceKind === "backend-stream") &&
      nowMs - this.lastTransitionHeartbeatMs >= 160
    ) {
      // Keep switching/warming status alive during native ANE subprocess restarts (~500ms)
      this.lastTransitionHeartbeatMs = nowMs;
      const latest = this.channel.getLatestFrame();
      const heartbeatBackend = this.buildAugmentedBackendStatus(
        cfg,
        undefined,
        {
          audio: latest.audio,
          acoustic: latest.acoustic,
          grounding: this.latestGrounding ?? latest.grounding,
          scene3d: this.latestScene3d ?? latest.scene3d,
        },
        allEngines,
        nowMs,
      );
      const heartbeatStatus = this.switchController.reconcile({
        router: cfg.router,
        activeEngines: {},
        backendStatus: heartbeatBackend,
        timingsMs: {},
        nowMs,
        allowFallback,
        catalog: allEngines,
        backendOnline: serviceOnline,
        backendAvailableIds: backendAvailableSet,
      });
      const sig = this.buildRoutingSig(heartbeatStatus);
      const hasBusy = Object.values(heartbeatStatus).some(
        (s) => s.state === "switching" || s.state === "warming" || s.state === "unavailable",
      );
      if (hasBusy && (sig !== this.lastRoutingStateSig || nowMs - this.lastSummaryPushMs >= 400)) {
        this.lastRoutingStateSig = sig;
        this.lastSummaryPushMs = nowMs;
        this.pushTelemetry({ ...latest, routingStatus: heartbeatStatus }, nowMs);
      }
    }

    this.rafId = window.requestAnimationFrame(this.tick);
  };

  private buildAugmentedBackendStatus(
    cfg: SpatialTrackerConfig,
    baseBackendStatus: Record<string, CategoryRoutingStatus> | undefined,
    outputs: {
      audio?: SpatialFrame["audio"];
      acoustic?: SpatialFrame["acoustic"];
      grounding?: SpatialFrame["grounding"];
      scene3d?: SpatialFrame["scene3d"];
    },
    allEngines: readonly RouterEngineDescriptor[],
    nowMs: number,
  ): Record<string, CategoryRoutingStatus> {
    const merged: Record<string, CategoryRoutingStatus> = { ...(baseBackendStatus ?? {}) };
    const serviceState = this.getResolvedServiceState();

    // During a brief `:8770` restart grace window, report a calm warming status on active backend categories
    if (serviceState === "reconnecting") {
      const micActiveForReconnect = Boolean(this.audioVad?.isActive());
      for (const [cat, slot] of Object.entries(cfg.router)) {
        if (!slot?.enabled || !isBackendEngineId(slot.primaryEngineId)) continue;
        if (cat === "grounding" || cat === "scene3d") continue;
        if ((cat === "audio" || cat === "acoustic") && !micActiveForReconnect) continue;
        const desc = allEngines.find((e) => e.id === slot.primaryEngineId);
        if (desc?.lane === "on-demand") continue;
        if (!merged[cat] || merged[cat].state !== "live") {
          merged[cat] = {
            requestedModelId: slot.primaryEngineId,
            actualModelId: null,
            runtimeTag: getModelRuntimeTag(slot.primaryEngineId, allEngines),
            state: "warming",
            epoch: this.switchController.getEpoch(cat),
            framesFromModel: 0,
            latencyMs: null,
            reason: "Reconnecting to Local Router (:8770)…",
          };
        }
      }
    }

    // Overlay recent backend transport/timeout errors so failed lanes never spin forever on "warming"
    for (const [cat, err] of this.laneErrors.entries()) {
      const slot = cfg.router[cat];
      if (!slot?.enabled || slot.primaryEngineId !== err.modelId) {
        this.laneErrors.delete(cat);
        continue;
      }
      if (nowMs - err.atMs > 12_000) {
        this.laneErrors.delete(cat);
        continue;
      }
      if (!merged[cat] || merged[cat].state !== "live") {
        merged[cat] = {
          requestedModelId: slot.primaryEngineId,
          actualModelId: null,
          runtimeTag: getModelRuntimeTag(slot.primaryEngineId, allEngines),
          state: "unavailable",
          unavailableKind: err.kind,
          epoch: this.switchController.getEpoch(cat),
          framesFromModel: 0,
          latencyMs: null,
          reason: err.message,
          remediationHint: err.remediationHint,
          lastError: err.kind === "error" ? err.message : null,
        };
      }
    }

    // Honest standby (`on-demand`) for mic-gated & button-triggered categories before user triggers them
    const micActive = Boolean(this.audioVad?.isActive());
    if (cfg.router.audio?.enabled && !outputs.audio && !micActive && !merged.audio) {
      merged.audio = {
        requestedModelId: cfg.router.audio.primaryEngineId,
        actualModelId: null,
        runtimeTag: getModelRuntimeTag(cfg.router.audio.primaryEngineId, allEngines),
        state: "on-demand",
        epoch: this.switchController.getEpoch("audio"),
        framesFromModel: 0,
        latencyMs: null,
        reason: "Click Enable Mic to start",
      };
    }
    if (cfg.router.acoustic?.enabled && !outputs.acoustic && !micActive && !merged.acoustic) {
      merged.acoustic = {
        requestedModelId: cfg.router.acoustic.primaryEngineId,
        actualModelId: null,
        runtimeTag: getModelRuntimeTag(cfg.router.acoustic.primaryEngineId, allEngines),
        state: "on-demand",
        epoch: this.switchController.getEpoch("acoustic"),
        framesFromModel: 0,
        latencyMs: null,
        reason: "Click Enable Mic to start",
      };
    }
    if (cfg.router.grounding?.enabled && !outputs.grounding && !merged.grounding) {
      merged.grounding = {
        requestedModelId: cfg.router.grounding.primaryEngineId,
        actualModelId: null,
        runtimeTag: getModelRuntimeTag(cfg.router.grounding.primaryEngineId, allEngines),
        state: "on-demand",
        epoch: this.switchController.getEpoch("grounding"),
        framesFromModel: 0,
        latencyMs: null,
        reason: "Enter a phrase and click Locate",
      };
    }
    if (cfg.router.scene3d?.enabled && !outputs.scene3d && !merged.scene3d) {
      merged.scene3d = {
        requestedModelId: cfg.router.scene3d.primaryEngineId,
        actualModelId: null,
        runtimeTag: getModelRuntimeTag(cfg.router.scene3d.primaryEngineId, allEngines),
        state: "on-demand",
        epoch: this.switchController.getEpoch("scene3d"),
        framesFromModel: 0,
        latencyMs: null,
        reason: "Click Capture 3D to reconstruct",
      };
    }

    return merged;
  }

  private processPixelSource(params: {
    sourceEl: HTMLVideoElement | HTMLImageElement;
    width: number;
    height: number;
    sourceKind: SpatialTrackerConfig["sourceKind"];
    cfg: SpatialTrackerConfig;
    uxProfile: UxProfileConfig;
    allowFallback: boolean;
    serviceOnline: boolean;
    backendAvailableSet: Set<string>;
    allEngines: readonly RouterEngineDescriptor[];
    activeMethodId: AbcSlotId;
    methods: Record<AbcSlotId, AbcMethodProfile>;
    ghostCompare: boolean;
    nowMs: number;
    tickT0: number;
  }): { frame: SpatialFrame; procMs: number } {
    const {
      sourceEl,
      width,
      height,
      sourceKind,
      cfg,
      uxProfile,
      allowFallback,
      serviceOnline,
      backendAvailableSet,
      allEngines,
      activeMethodId,
      methods,
      ghostCompare,
      nowMs,
      tickT0,
    } = params;

    const sourceFrameId = ++this.sourceFrameCounter;
    const captureTsMs = nowMs;
    const videoFrameIndexed =
      sourceKind === "webcam" || sourceKind === "recorded-video" || sourceKind === "phone-qr";

    if (sourceKind === "blackmagic") {
      // Zero-upload 3-lane inference directly on the newest SRT JPEG already in :8770 RAM!
      this.scheduleBackendInfer(null, cfg, nowMs, {
        useLatestFrame: true,
        sourceFrameId,
        captureTsMs,
      });
    } else {
      this.scheduleBackendInfer(sourceEl, cfg, nowMs, { sourceFrameId, captureTsMs });
    }

    const sseFrame = this.latestBackendFrame;
    const sseFresh = sseFrame !== null && sseFrame.frameSeq > 0 && nowMs - sseFrame.timestampMs < 1200;
    const backendInfer = this.backendCache.buildMergedSnapshot(cfg, nowMs);
    const backendSource = backendInfer ?? (sseFresh ? sseFrame : null);

    // Strictly report ONLY backend engines actually installed/available on :8770
    const availIds = new Set<string>(backendAvailableSet);
    if (backendSource) {
      for (const id of Object.values(backendSource.activeEngines)) {
        if (id) availIds.add(id);
      }
    }

    const gatedSleepCats = this.getGatedSleepCategories(nowMs);
    const gatedWakeCats = this.getGatedWakeCategories(nowMs);
    const browserRes = this.browserRouter?.processFrame({
      source: sourceEl,
      timestampMs: nowMs,
      router: cfg.router,
      calibration: cfg.calibration,
      backendAvailableIds: availIds,
      allowFallback,
      requestedSignals: this.requestedSignals,
      externalHands: backendSource?.hands,
      externalFace: backendSource?.face,
      gatedSleepCategories: gatedSleepCats,
      gatedWakeCategories: gatedWakeCats,
    });
    if (browserRes?.binaryFields && browserRes.binaryFields.length > 0) {
      this.channel.getFieldBank().putMany(
        browserRes.binaryFields.map((bf) => ({
          ...bf,
          sourceFrameId: bf.sourceFrameId ?? sourceFrameId,
          captureTsMs: bf.captureTsMs ?? captureTsMs,
        })),
        nowMs,
      );
    }

    const isCatActive = (cat: CategoryId): boolean =>
      Boolean(cfg.router[cat]?.enabled || gatedWakeCats.has(cat));
    const backendEnginesMap = (backendSource?.activeEngines ?? {}) as Record<string, string | undefined>;
    const pickBackend = (cat: CategoryId): boolean => {
      const slot = cfg.router[cat];
      if ((!slot?.enabled && !gatedWakeCats.has(cat)) || !backendSource) return false;
      if (slot?.primaryEngineId.startsWith("browser:")) return false;
      const bEng = backendEnginesMap[cat];
      if (!bEng) return false;
      return (
        slot?.primaryEngineId === "external:ingest" ||
        bEng === slot?.primaryEngineId ||
        (slot?.primaryEngineId === "backend:video-depth-anything" &&
          bEng === "backend:depth-anything-v2-onnx")
      );
    };

    const rawHands = isCatActive("hands") ? (pickBackend("hands") ? (backendSource!.hands ?? []) : (browserRes?.hands ?? [])) : [];
    const rawFace = isCatActive("face") ? (pickBackend("face") ? (backendSource!.face ?? null) : (browserRes?.face ?? null)) : null;
    const rawFaces = isCatActive("face") ? (pickBackend("face") ? (backendSource!.faces ?? (rawFace ? [rawFace] : [])) : (browserRes?.faces ?? (rawFace ? [rawFace] : []))) : [];
    const rawPose = isCatActive("pose") ? (pickBackend("pose") ? (backendSource!.pose ?? null) : (browserRes?.pose ?? null)) : null;
    const rawPoses = isCatActive("pose") ? (pickBackend("pose") ? (backendSource!.poses ?? (rawPose ? [rawPose] : [])) : (browserRes?.poses ?? (rawPose ? [rawPose] : []))) : [];
    const depth = isCatActive("depth") ? (pickBackend("depth") ? (backendSource?.depth ?? null) : (browserRes?.depth ?? null)) : null;
    const edges = isCatActive("geometry") ? (pickBackend("geometry") ? (backendSource!.edges ?? null) : (browserRes?.edges ?? null)) : null;
    const lines = isCatActive("geometry") ? (pickBackend("geometry") ? (backendSource!.lines ?? []) : (browserRes?.lines ?? [])) : [];
    const segmentation = isCatActive("segmentation") ? (pickBackend("segmentation") ? (backendSource!.segmentation ?? null) : (browserRes?.segmentation ?? null)) : null;
    const instanceMasks = isCatActive("segmentation") || isCatActive("objects") ? (backendSource?.instanceMasks ?? null) : null;
    const normals = isCatActive("depth") || isCatActive("geometry") ? (backendSource?.normals ?? browserRes?.normals ?? null) : null;
    const bodyParts = isCatActive("segmentation") ? (backendSource?.bodyParts ?? null) : null;
    const customObjSnap =
      isCatActive("objects") &&
      !pickBackend("objects") &&
      hasCustomBrowserBundle(cfg.router.objects?.primaryEngineId, cfg.calibration.modelParams)
        ? this.getOrLoadCustomOnnxManager(cfg)?.stepVisualObjectModel(
            sourceEl instanceof HTMLImageElement ? null : sourceEl,
            cfg,
            nowMs,
          ) ?? null
        : null;
    const objects = isCatActive("objects")
      ? (pickBackend("objects")
          ? (backendSource?.objects ?? [])
          : (customObjSnap?.objects ?? browserRes?.objects ?? backendSource?.objects ?? []))
      : [];
    const semantics =
      isCatActive("semantics") || isCatActive("objects")
        ? (backendSource?.semantics ?? this.latestSemantics ?? null)
        : this.latestSemantics;
    const liveMic = this.sampleLiveMicAudio(rawFaces, nowMs, cfg);
    const audio = liveMic ?? (isCatActive("audio") ? (backendSource?.audio ?? null) : null);
    const liveAcoustic = this.sampleLiveAcoustic(nowMs, cfg);
    const acoustic = isCatActive("acoustic") ? (liveAcoustic ?? backendSource?.acoustic ?? browserRes?.acoustic ?? null) : null;
    const affect = isCatActive("affect") ? (pickBackend("affect") ? (backendSource?.affect ?? null) : (browserRes?.affect ?? null)) : null;
    const biometrics = isCatActive("biometrics") ? (pickBackend("biometrics") ? (backendSource?.biometrics ?? null) : (browserRes?.biometrics ?? null)) : null;
    const optics = isCatActive("optics") ? (pickBackend("optics") ? (backendSource?.optics ?? null) : (browserRes?.optics ?? null)) : null;
    const pointTrack = isCatActive("pointTrack") ? (pickBackend("pointTrack") ? (backendSource?.pointTrack ?? null) : (browserRes?.pointTrack ?? null)) : null;
    const grounding = isCatActive("grounding")
      ? (this.latestGrounding ?? (pickBackend("grounding") ? (backendSource?.grounding ?? null) : (browserRes?.grounding ?? null)))
      : this.latestGrounding;
    const scene3d = isCatActive("scene3d") ? (this.latestScene3d ?? backendSource?.scene3d ?? null) : this.latestScene3d;
    const wildlifeDocs = cfg.router.wildlifeDocs?.enabled ? (backendSource?.wildlifeDocs ?? null) : null;
    const calibration3d = cfg.router.geometry.enabled ? (backendSource?.calibration3d ?? null) : null;
    const preprocess = cfg.router.preprocess.enabled || cfg.calibration.darkRoomBoost ? (backendSource?.preprocess ?? browserRes?.preprocess ?? null) : null;

    const subjPoses = rawPoses.length > 0 ? rawPoses : (browserRes?.helperPoses ?? []);
    const subjFaces = rawFaces.length > 0 ? rawFaces : (browserRes?.helperFaces ?? []);
    const subjHands = rawHands.length > 0 ? rawHands : (browserRes?.helperHands ?? []);

    const multiRes = cfg.router.subjects.enabled
      ? this.subjectTracker.update({
          poses: subjPoses,
          faces: subjFaces,
          hands: subjHands,
          depth,
          instanceMasks,
          backendSubjects: backendSource?.subjects,
          audio,
          timestampMs: nowMs,
          calibration: cfg.calibration,
        })
      : null;

    const hands = cfg.router.hands.enabled ? (multiRes ? multiRes.primaryHands : rawHands) : [];
    const face = cfg.router.face.enabled ? (multiRes ? multiRes.primaryFace : rawFace) : null;
    const rawPosePrimary = cfg.router.pose.enabled ? (multiRes ? multiRes.primaryPose : rawPose) : null;
    const pose =
      rawPosePrimary && cfg.router.pose.enabled
        ? this.poseSmoother.smoothPose(
            rawPosePrimary,
            nowMs,
            cfg.calibration.modelParams?.pose?.ikSmoothing === false
              ? "one-euro"
              : cfg.calibration.kinematicFilter === "raw"
                ? "raw"
                : "ik-bone-constrained",
            cfg.calibration.minCutoffHz,
            cfg.calibration.betaSpeed,
          )
        : rawPosePrimary;

    const activeEngines: Record<string, string | undefined> = {};
    for (const cat of Object.keys(cfg.router)) {
      if (!cfg.router[cat]?.enabled && !(cat === "preprocess" && cfg.calibration.darkRoomBoost)) continue;
      if (pickBackend(cat) && backendEnginesMap[cat]) {
        activeEngines[cat] = backendEnginesMap[cat];
      } else if (browserRes?.activeEngines[cat]) {
        activeEngines[cat] = browserRes.activeEngines[cat];
      } else if (cat === "objects" && customObjSnap?.activeEngineId) {
        activeEngines.objects = customObjSnap.activeEngineId;
      } else if (cat === "subjects" && multiRes) {
        activeEngines.subjects = backendEnginesMap.subjects ?? "browser:iou-tracker";
      } else if (cat === "audio" && liveMic) {
        activeEngines.audio = liveMic.engineId ?? "browser:webaudio-vad";
      } else if (cat === "acoustic" && acoustic) {
        activeEngines.acoustic = acoustic.engineId ?? cfg.router.acoustic?.primaryEngineId ?? "browser:webaudio-acoustic";
      } else if (cat === "grounding" && grounding) {
        activeEngines.grounding = grounding.engineId ?? cfg.router.grounding?.primaryEngineId;
      } else if (cat === "scene3d" && scene3d) {
        activeEngines.scene3d = scene3d.engineId ?? cfg.router.scene3d?.primaryEngineId;
      }
    }
    if (liveMic && !activeEngines.audio) {
      activeEngines.audio = liveMic.engineId ?? "browser:webaudio-vad";
    }

    const timingsMs: Record<string, number> = {
      ...(backendSource?.timingsMs ?? {}),
      ...(browserRes?.timingsMs ?? {}),
      ...(customObjSnap?.timingsMs ?? {}),
      ...(this.latestBackendAudio && activeEngines.audio?.startsWith("backend:")
        ? { [activeEngines.audio]: this.latestBackendAudio.latencyMs }
        : {}),
    };

    const customOutputs: Record<string, CustomCategoryOutput> = {
      ...(browserRes?.customOutputs ?? {}),
      ...(customObjSnap?.customOutputs ?? {}),
      ...(backendSource?.customOutputs ?? {}),
    };

    const mergedBrowserStatus = customObjSnap?.routingStatus
      ? { ...(browserRes?.routingStatus ?? {}), objects: customObjSnap.routingStatus }
      : browserRes?.routingStatus;

    const mergedBackendStatus = this.buildAugmentedBackendStatus(
      cfg,
      backendSource?.routingStatus,
      { audio, acoustic, grounding, scene3d },
      allEngines,
      nowMs,
    );

    const routingStatus = this.switchController.reconcile({
      router: cfg.router,
      activeEngines,
      browserStatus: mergedBrowserStatus,
      backendStatus: mergedBackendStatus,
      timingsMs,
      nowMs,
      allowFallback,
      catalog: allEngines,
      backendOnline: serviceOnline,
      backendAvailableIds: availIds,
      gatedSleepCategories: gatedSleepCats,
      modelParams: cfg.calibration.modelParams,
    });

    const motionFlow = cfg.router.motion.enabled ? (backendInfer?.motionFlow ?? (sseFresh ? sseFrame!.motionFlow : null)) : null;
    const aspectRatio = width > 0 && height > 0 ? width / height : 16 / 9;
    const controls = this.gestureEngine.update({
      hands,
      face,
      pose,
      depth,
      motionFlow,
      acoustic,
      affect,
      timestampMs: nowMs,
      calibration: cfg.calibration,
      uxProfile,
      aspectRatio,
      mirrored: cfg.calibration.mirrorX,
      hitContext: this.arenaHitContext,
    });

    let ghostHands: SpatialFrame["ghostHands"];
    let ghostPointer: SpatialFrame["ghostPointer"] = null;
    if (ghostCompare) {
      const altId: AbcSlotId = activeMethodId === "A" ? "B" : "A";
      const altM = methods[altId];
      const altHands = backendInfer?.hands && activeEngines.hands !== "backend:apple-vision-hands" ? backendInfer.hands : hands;
      const gCtrl = this.ghostGestureEngine.update({
        hands: altHands,
        face,
        pose,
        timestampMs: nowMs,
        calibration: { ...cfg.calibration, minCutoffHz: altM.minCutoffHz, betaSpeed: altM.betaSpeed, deadzone: altM.deadzone },
      });
      ghostHands = altHands;
      if (gCtrl.active && gCtrl.pointer) ghostPointer = { x: gCtrl.pointer.x, y: gCtrl.pointer.y, label: altId };
    }

    const compareVisual = cfg.calibration.splitWipeEnabled
      ? {
          mode: "split-wipe" as const,
          splitX: cfg.calibration.splitWipeX,
          labelA: methods.A.name.slice(0, 12),
          labelB: methods.B.name.slice(0, 12),
          altDepth: browserRes?.depth && depth !== browserRes.depth ? browserRes.depth : backendSource?.depth ?? null,
          altMask: browserRes?.segmentation && segmentation !== browserRes.segmentation ? browserRes.segmentation : backendSource?.segmentation ?? null,
        }
      : null;

    const procMs = Object.values(timingsMs).reduce((s, v) => s + v, 0) || performance.now() - tickT0;

    const modalityFrames: Partial<Record<CategoryId, ModalityFrameTiming>> = {};
    for (const [cat, engId] of Object.entries(activeEngines)) {
      if (!engId) continue;
      const catId = cat as CategoryId;
      const fromBackend = backendInfer?.modalityFrames?.[catId];
      if (fromBackend && isBackendEngineId(engId)) {
        modalityFrames[catId] = fromBackend;
      } else {
        const lat = typeof timingsMs[engId] === "number" ? timingsMs[engId] : Math.max(0, performance.now() - tickT0);
        modalityFrames[catId] = {
          sourceFrameId,
          captureTsMs,
          latencyMs: Math.round(lat * 10) / 10,
        };
      }
    }
    const timing: SpatialFrameTiming = {
      sourceFrameId,
      captureTsMs,
      videoFrameIndexed,
      modalityFrames,
    };

    return {
      procMs,
      frame: {
        schemaVersion: SPATIAL_SCHEMA_VERSION,
        frameSeq: ++this.seq,
        timestampMs: nowMs,
        timing,
        source: { kind: sourceKind, width, height, fps: this.fpsCounter.fps || 30, mirrored: cfg.calibration.mirrorX },
        hands: cfg.router.hands.enabled ? (multiRes ? multiRes.annotatedHands : hands) : [],
        face,
        pose,
        depth,
        edges,
        lines,
        segmentation,
        trackedPoints: cfg.router.motion.enabled ? (backendInfer?.trackedPoints ?? (sseFresh ? sseFrame!.trackedPoints : [])) : [],
        motionFlow: cfg.router.motion.enabled ? (backendInfer?.motionFlow ?? (sseFresh ? sseFrame!.motionFlow : null)) : null,
        normals: cfg.router.depth.enabled || cfg.router.geometry.enabled ? (normals ?? (sseFresh ? sseFrame!.normals : null)) : null,
        subjects: multiRes?.subjects,
        primarySubjectId: multiRes?.primarySubjectId ?? null,
        faces: rawFaces,
        poses: rawPoses,
        objects,
        instanceMasks,
        bodyParts,
        semantics,
        audio,
        calibration3d,
        preprocess,
        acoustic,
        affect,
        biometrics,
        optics,
        pointTrack,
        grounding,
        scene3d,
        wildlifeDocs,
        customOutputs: Object.keys(customOutputs).length > 0 ? customOutputs : undefined,
        routingStatus,
        controls,
        activeEngines,
        compare: null,
        ghostHands,
        ghostPointer,
        compareVisual,
        timingsMs,
      },
    };
  }

  private bumpFps(nowMs: number, windowMs: number): void {
    this.fpsCounter.frames += 1;
    const elapsed = nowMs - this.fpsCounter.sinceMs;
    if (elapsed >= windowMs) {
      this.fpsCounter.fps = Math.round((this.fpsCounter.frames * 1000) / elapsed);
      this.fpsCounter.frames = 0;
      this.fpsCounter.sinceMs = nowMs;
    }
  }

  private recordDomainCoverage(frame: SpatialFrame): void {
    const activeChecks: Record<string, boolean> = {
      hands: frame.hands.length > 0,
      face: Boolean(frame.face || (frame.faces && frame.faces.length > 0)),
      pose: Boolean(frame.pose || (frame.poses && frame.poses.length > 0)),
      subjects: Boolean(frame.subjects && frame.subjects.length > 0),
      segmentation: Boolean(frame.segmentation || frame.instanceMasks || frame.bodyParts),
      depth: Boolean(frame.depth),
      objects: Boolean((frame.objects && frame.objects.length > 0) || (frame.semantics?.fiducials && frame.semantics.fiducials.length > 0)),
      motion: Boolean(frame.motionFlow || frame.trackedPoints.length > 0),
      geometry: Boolean(frame.lines.length > 0 || frame.edges || frame.calibration3d),
      semantics: Boolean(frame.semantics && ((frame.semantics.ocrBlocks?.length ?? 0) > 0 || frame.semantics.vlmAnswer || frame.semantics.caption)),
      audio: Boolean(frame.audio),
      preprocess: Boolean(frame.preprocess),
      acoustic: Boolean(frame.acoustic && (frame.acoustic.triggers.length > 0 || frame.acoustic.transcript || frame.acoustic.lastTriggerKind)),
      affect: Boolean(frame.affect),
      biometrics: Boolean(frame.biometrics && (frame.biometrics.waveform.length > 0 || frame.biometrics.bpm !== null)),
      optics: Boolean(frame.optics),
      pointTrack: Boolean(frame.pointTrack && (frame.pointTrack.active || frame.pointTrack.bbox)),
      grounding: Boolean(frame.grounding && (frame.grounding.points.length > 0 || frame.grounding.boxes.length > 0)),
      scene3d: Boolean(frame.scene3d && frame.scene3d.points.length > 0),
      wildlifeDocs: Boolean(frame.wildlifeDocs && (frame.wildlifeDocs.animals.length > 0 || (frame.wildlifeDocs.documentQuad?.length ?? 0) >= 4)),
    };
    if (frame.customOutputs) {
      for (const cat of Object.keys(frame.customOutputs)) {
        activeChecks[cat] = true;
      }
    }
    const wallNow = Date.now();
    for (const [cat, isActive] of Object.entries(activeChecks)) {
      if (!isActive) continue;
      const prev = this.testedDomains[cat];
      const eng = frame.activeEngines[cat] ?? prev?.engineId ?? null;
      if (!prev?.tested || prev.engineId !== eng) {
        this.testedDomains[cat] = { tested: true, lastSeenAtMs: wallNow, engineId: eng };
        this.testedDomainsDirty = true;
      }
    }
  }

  private pushTelemetry(frame: SpatialFrame, nowMs: number, recordingClipFinishedCount?: number): void {
    const tested = this.testedDomainsDirty ? { ...this.testedDomains } : undefined;
    this.testedDomainsDirty = false;
    this.callbacks.onTelemetry({
      summary: buildTelemetrySummary(frame),
      browserStatuses: this.browserRouter ? this.browserRouter.getRuntimeStatuses() : {},
      playbackTimeSec: Number(this.playbackTimeSec.toFixed(2)),
      playbackDurationSec: Number(this.playbackDurationSec.toFixed(2)),
      recordedPhaseLabel: this.latestRecordedPhase,
      abcMetrics: this.abcCollector ? this.abcCollector.snapshot() : null,
      testedDomains: tested,
      neutralCalibrating: this.gestureEngine.isCalibratingNeutral(),
      neutralCalibrated: this.gestureEngine.getNeutralBaseline().calibrated,
      neutralCalibrationProgress: this.gestureEngine.getNeutralCalibrationProgress(nowMs),
      recordingClipFinishedCount,
    });
  }

  markTestedDomainsFromBench(rows: Array<{ modality: string; engineId: string; active: boolean }>): Record<string, DomainCoverageEntry> {
    const wallNow = Date.now();
    for (const r of rows) {
      if (r.active) {
        this.testedDomains[r.modality] = { tested: true, lastSeenAtMs: wallNow, engineId: r.engineId };
      }
    }
    return { ...this.testedDomains };
  }
}

export function isBuiltInModality(id: string): id is ModalityId {
  return (ALL_MODALITIES as readonly string[]).includes(id);
}
