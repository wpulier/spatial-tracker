import type { SpatialStreamChannel } from "../../channel";
import type { SpatialDefaultsState, StackedSituationDefault } from "../../core/defaults-store";
import type { SpatialProjectConfigRecord, SpatialProjectManifest } from "../../core/projects-store";
import type { SpatialProjectRecipe } from "../../core/spatial-recipe";
import type { ReadoutFrame } from "../../core/readout";
import type { LabSessionState, SessionDirtyDiff } from "../../core/session-store";
import type { ActionShapersConfig, ServingQualityPreset } from "../../core/serving-controls";
import type { DynamicCompareSuite } from "../../processors/abc-benchmark";
import type { BrowserRouterAssetOptions } from "../../processors/browser-router";
import {
  createEmptyMetricsMap,
  type AbcMethodMetrics,
  type AbcMethodProfile,
  type AbcSlotId,
  type AbcSuiteId,
  type ArenaHitContext,
  type BackendAuditReport,
  type CategoryId,
  type ExperienceActionId,
  type GesturePrimitiveId,
  type ModalityGroupId,
  type OperatorLockMode,
  type RecordedScenarioId,
  type RouterEngineDescriptor,
  type RouterSlotConfig,
  type SpatialCalibrationConfig,
  type SpatialLayerVisibility,
  type SpatialProductProfile,
  type SpatialTrackerConfig,
  type TrackerSourceKind,
  type UxProfileConfig,
} from "../../protocol";
import type {
  BackendModelSlot,
  SpawnProjectRequest,
  SpawnProjectResult,
  TrackerBlackmagicDoctor,
  TrackerServiceHealth,
  WriteProjectDefaultsResult,
} from "../../sources/backend-client";
import type { TrackerPhoneQrSnapshot } from "../../sources/phone-qr-source";
import type { WebcamDeviceOption } from "../../sources/webcam-source";
import type {
  DomainCoverageEntry,
  MisfireFlightSnapshot,
  SpatialTrackerTelemetrySummary,
} from "../frame-pipeline";
import type { HubControlEvent, HubControlTransportKind } from "../hub-control-client";
import type { ServiceConnectionState } from "../service-bridge";

export interface BackendHardwareBenchResult {
  modality: string;
  engineId: string;
  avgLatencyMs: number;
  fps: number;
  active: boolean;
}

export interface TrackerStoreOptions {
  project?: SpatialProjectManifest;
  signalingUrl?: string;
  phoneJoinPath?: string;
  /** Hub base URL (default `http://127.0.0.1:8770`). Pass `null` for standalone browser-only mode with zero localhost probing. */
  serviceUrl?: string | null;
  bridgeLifecycleUrl?: string;
  assets?: BrowserRouterAssetOptions;
}

export const EMPTY_PHONE_QR: TrackerPhoneQrSnapshot = Object.freeze({
  roomCode: null,
  joinUrl: null,
  qrSvgUri: null,
  state: "idle",
  label: null,
  error: null,
  stream: null,
});

/**
 * Lightweight SSR-safe initial A/B/C defaults (matches `DEFAULT_ABC_METHODS` in `abc-benchmark.ts`)
 * so consumer-only apps never eagerly bundle the 2,000-line A/B/C benchmark engine.
 */
export const INITIAL_ABC_METHODS: Record<AbcSlotId, AbcMethodProfile> = Object.freeze({
  A: Object.freeze({
    id: "A" as const,
    suiteId: "hands" as const,
    name: "Balanced WebGPU",
    tagline: "MediaPipe Hands + Adaptive One-Euro (Default)",
    handEngineId: "browser:mediapipe-hands",
    poseEngineId: "browser:mediapipe-holistic",
    geometryEngineId: "browser:sobel-hough",
    engines: Object.freeze({ hands: "browser:mediapipe-hands" }),
    smoothingProfile: "balanced" as const,
    kinematicFilter: "one-euro" as const,
    minCutoffHz: 1.4,
    betaSpeed: 0.08,
    deadzone: 0.06,
    pinchThreshold: 0.055,
    edgeThreshold: 44,
    panGain: 1.05,
    zoomGain: 1.05,
  }),
  B: Object.freeze({
    id: "B" as const,
    suiteId: "hands" as const,
    name: "Apple ANE / Snappy",
    tagline: "macOS Neural Engine (:8770) + ELSED Lines + Snappy Filter",
    handEngineId: "backend:apple-vision-hands",
    poseEngineId: "backend:apple-vision-body3d",
    geometryEngineId: "backend:elsed-lines",
    engines: Object.freeze({
      hands: "backend:apple-vision-hands",
      pose: "backend:apple-vision-body3d",
      geometry: "backend:elsed-lines",
    }),
    smoothingProfile: "snappy" as const,
    kinematicFilter: "kalman-ca-predictive" as const,
    minCutoffHz: 2.8,
    betaSpeed: 0.24,
    deadzone: 0.035,
    pinchThreshold: 0.06,
    edgeThreshold: 32,
    panGain: 1.25,
    zoomGain: 1.2,
  }),
  C: Object.freeze({
    id: "C" as const,
    suiteId: "hands" as const,
    name: "Cinema Precision",
    tagline: "RTMW3D 133-pt / WebGPU + Ultra-Steady Hover Smoothing",
    handEngineId: "browser:mediapipe-hands",
    poseEngineId: "backend:rtmw3d",
    geometryEngineId: "backend:opencv-canny-hough",
    engines: Object.freeze({
      hands: "browser:mediapipe-hands",
      pose: "backend:rtmw3d",
      geometry: "backend:opencv-canny-hough",
    }),
    smoothingProfile: "cinema" as const,
    kinematicFilter: "one-euro" as const,
    minCutoffHz: 0.65,
    betaSpeed: 0.025,
    deadzone: 0.085,
    pinchThreshold: 0.05,
    edgeThreshold: 62,
    panGain: 0.88,
    zoomGain: 0.9,
  }),
});

const INITIAL_ABC_METRICS_RAW = createEmptyMetricsMap("hands");
export const INITIAL_ABC_METRICS: Record<AbcSlotId, AbcMethodMetrics> = Object.freeze({
  A: Object.freeze({ ...INITIAL_ABC_METRICS_RAW.A, domainMetrics: Object.freeze({}) }),
  B: Object.freeze({ ...INITIAL_ABC_METRICS_RAW.B, domainMetrics: Object.freeze({}) }),
  C: Object.freeze({ ...INITIAL_ABC_METRICS_RAW.C, domainMetrics: Object.freeze({}) }),
});

export function deriveBlackmagicSourceLabel(
  health: TrackerServiceHealth | null,
  doctor: TrackerBlackmagicDoctor | null,
): string {
  if (!health?.ok) return "Blackmagic · Offline";
  const phone = doctor?.phone ?? health.phone;
  if (health.cameraLive || doctor?.live) {
    return phone?.via === "usb" ? "Blackmagic · USB" : "Blackmagic · Wi-Fi";
  }
  if (doctor?.ffmpegAvailable === false || health.ffmpegAvailable === false) {
    return "Blackmagic · Setup needed";
  }
  if (doctor?.needsSettings || phone?.needsSettings) {
    return "Blackmagic · 1-Time QR";
  }
  if (phone?.reachable) {
    return "Blackmagic · Starting…";
  }
  return "Blackmagic · Open App";
}

export interface TrackerStoreState {
  running: boolean;
  videoStream: MediaStream | null;
  mjpegUrl: string | null;
  previewSource: HTMLVideoElement | HTMLCanvasElement | null;
  sourceLabel: string | null;
  error: string | null;
  channel: SpatialStreamChannel;
  /** Effective runtime config (ephemeral Lab session when in Studio, or resolved Consumer Stack on host apps) */
  config: SpatialTrackerConfig;
  webcamDevices: WebcamDeviceOption[];
  selectedWebcamId: string;
  phoneQr: TrackerPhoneQrSnapshot;
  serviceHealth: TrackerServiceHealth | null;
  serviceConnected: boolean;
  /** Changes whenever the hub reports QA studies or vault clips changed (docs/QA_STUDIES.md). */
  qaRevision: number;
  /** Latest Hub-relayed cross-tab Readout frames keyed by projectId. */
  latestProjectReadouts: Record<string, ReadoutFrame>;
  /** Latest Hub-pushed trainer job lifecycle event (instant WS/SSE progress for TrainStudioPanel). */
  latestTrainerEvent: Extract<
    HubControlEvent,
    { type: "trainer.started" | "trainer.progress" | "trainer.completed" | "trainer.failed" | "trainer.cancelled" }
  > | null;
  serviceState: ServiceConnectionState;
  sseConnected: boolean;
  controlTransport: HubControlTransportKind;
  bridgeStarting: boolean;
  bridgeLocalSupported: boolean;
  blackmagicDoctor: TrackerBlackmagicDoctor | null;
  blackmagicLive: boolean;
  blackmagicBusy: boolean;
  blackmagicNote: string | null;
  blackmagicError: string | null;
  blackmagicSettingsQrUrl: string;
  engines: RouterEngineDescriptor[];
  summary: SpatialTrackerTelemetrySummary;
  recordingClip: boolean;
  recordedFramesCount: number;
  replayingClip: boolean;

  projects: SpatialProjectConfigRecord[];
  activeProject: SpatialProjectConfigRecord | null;
  /** Active declarative Spatial Recipe (project recipe or ephemeral Studio Sandbox recipe) */
  activeRecipe: SpatialProjectRecipe | null;
  studioUrl: string;

  defaults: SpatialDefaultsState;
  activeConsumerStack: StackedSituationDefault;
  session: LabSessionState;
  sessionDirtyDiff: SessionDirtyDiff;

  recordedScenario: RecordedScenarioId;
  playbackPlaying: boolean;
  playbackTimeSec: number;
  playbackDurationSec: number;
  playbackSpeed: 0.5 | 1 | 1.5;
  playbackLoop: boolean;
  videoEnded: boolean;
  recordedPhaseLabel: string | null;
  uploadedVideoName: string | null;
  activeVaultClipId: string | null;
  activeVaultTraceUrl: string | null;
  capturedClipReady: boolean;
  capturingVideoClip: boolean;

  activeSuiteId: AbcSuiteId;
  activeDynamicSuite: DynamicCompareSuite | null;
  activeMethodId: AbcSlotId;
  abcMethods: Record<AbcSlotId, AbcMethodProfile>;
  abcMetrics: Record<AbcSlotId, AbcMethodMetrics>;
  abcWinner: { winnerId: AbcSlotId; reason: string } | null;
  abcBenchmarkRunning: boolean;
  abcBenchmarkStage: AbcSlotId | null;
  abcBenchmarkPhase: "warming" | "measuring" | null;
  ghostCompareEnabled: boolean;
  splitWipeEnabled: boolean;
  splitWipeX: number;

  productProfiles: SpatialProductProfile[];
  activeProductProfile: SpatialProductProfile | null;
  backendModels: BackendModelSlot[];
  installingModelKey: string | null;
  vlmAnswer: string | null;
  vlmEngineId: string | null;
  vlmLatencyMs: number | null;
  vlmLoading: boolean;
  groundingLoading: boolean;
  scene3dLoading: boolean;
  frontierError: string | null;

  requestedSignals: readonly string[];
  manualRequestedSignals: readonly string[];
  audioVadActive: boolean;
  audioVadError: string | null;

  backendBenchResults: BackendHardwareBenchResult[];
  backendBenchRunning: boolean;
  backendBenchAtMs: number | null;
  testedDomains: Record<string, DomainCoverageEntry>;

  uxProfiles: UxProfileConfig[];
  activeUxProfile: UxProfileConfig;

  neutralCalibrating: boolean;
  neutralCalibrated: boolean;
  neutralCalibrationProgress: number;
  misfireSnapshots: MisfireFlightSnapshot[];
  /** True when explicitly configured in standalone browser-only mode (`serviceUrl: null`), skipping all `:8770` Hub network traffic */
  isStandalone: boolean;
  serviceUrl: string;
}

export interface TrackerStoreActions {
  refreshProjects: () => Promise<void>;
  setProjectModelOverride: (projectId: string, categoryId: CategoryId, modelId: string | null) => void;
  setProjectProductionModel: (
    projectId: string,
    categoryId: CategoryId,
    modelId: string | null | "__auto__",
  ) => void;
  setProjectRecipe: (projectId: string, recipe: SpatialProjectRecipe | null) => void;
  setActiveRecipe: (recipe: SpatialProjectRecipe | null) => void;
  writeProjectDefaultsToRepo: (
    projectId: string,
    opts?: {
      expectedBundledHash?: string | null;
      force?: boolean;
      patch?: Partial<SpatialProjectConfigRecord>;
    },
  ) => Promise<WriteProjectDefaultsResult>;
  reloadProjectDefaultsFromRepo: (projectId: string) => Promise<WriteProjectDefaultsResult>;
  spawnProject: (payload: SpawnProjectRequest) => Promise<SpawnProjectResult>;
  enterProjectSandbox: (projectId: string) => void;
  applySessionToProject: (projectId: string) => void;
  setProjectGestureBinding: (projectId: string, actionId: ExperienceActionId, primitiveId: GesturePrimitiveId) => void;
  setProjectGestureEnabled: (projectId: string, actionId: ExperienceActionId, enabled: boolean) => void;
  setProjectPresetStack: (projectId: string, stackId: string) => void;
  resetProjectDefaults: (projectId: string) => void;
  removeProject: (projectId: string) => void;

  setCategoryDefault: (categoryId: CategoryId, modelId: string) => void;
  setActiveConsumerStack: (stackId: string) => void;
  saveStack: (stack: StackedSituationDefault) => void;
  deleteStack: (stackId: string) => void;
  pinStackModel: (stackId: string, categoryId: CategoryId, modelId: string) => void;
  unpinStackModel: (stackId: string, categoryId: CategoryId) => void;
  setStackGestureBinding: (stackId: string, actionId: ExperienceActionId, gestureId: GesturePrimitiveId) => void;
  setStackGestureEnabled: (stackId: string, actionId: ExperienceActionId, enabled: boolean) => void;
  setDefaultModelParams: (targetId: string, patch: Record<string, unknown>) => void;
  setDefaultStackActionShapers: (stackId: string, patch: Partial<ActionShapersConfig>) => void;
  setDefaultStackModelParamOverride: (
    stackId: string,
    targetId: string,
    patch: Record<string, unknown> | null,
  ) => void;
  resetDefaults: () => void;

  enterSoloGym: (categoryId: CategoryId) => void;
  enterStackGym: (stackId: string) => void;
  enterSandbox: (fromStackId?: string) => void;
  soloSessionCategory: (categoryId: CategoryId) => void;
  clearSessionCategories: () => void;
  handoffSandboxToGym: () => void;
  exitLabSession: () => void;
  switchSessionModel: (categoryId: CategoryId, modelId: string) => void;
  retryCategoryModel: (categoryId: CategoryId, modelId: string) => Promise<void>;
  toggleSessionCategory: (categoryId: CategoryId, enabled?: boolean) => void;
  flipSessionGesture: (actionId: ExperienceActionId, gestureId: GesturePrimitiveId) => void;
  toggleSessionGesture: (actionId: ExperienceActionId, enabled: boolean) => void;
  updateSessionModelParams: (targetId: string, patch: Record<string, unknown>) => void;
  updateSessionActionShapers: (patch: Partial<ActionShapersConfig>) => void;
  applyServingPreset: (
    categoryId: CategoryId,
    modelId: string,
    preset: ServingQualityPreset,
    scope?: "session" | "defaults",
  ) => void;
  revertSession: () => void;
  saveSessionAsCategoryDefault: (categoryId: CategoryId) => void;
  saveSessionToStack: (targetStackId?: string, newStackName?: string) => StackedSituationDefault;
  registerCustomModel: (payload: {
    category?: { id: CategoryId; name: string; group?: ModalityGroupId; tagline?: string };
    model: { id: string; modality: CategoryId; label: string; shortLabel?: string; runtimeTag?: string; notes?: string };
  }) => Promise<void>;

  start: (overrideSource?: TrackerSourceKind) => Promise<void>;
  smartStart: () => Promise<void>;
  /** Silently pre-warms active browser WASM/WebGPU plugins AND :8770 backend engines before live start */
  preloadModels: () => Promise<void>;
  stop: () => void;
  setSourceKind: (next: TrackerSourceKind) => Promise<void>;
  selectWebcamDevice: (deviceId: string) => Promise<void>;
  refreshWebcamDevices: () => Promise<void>;
  startPhoneQrRoom: (forceNew?: boolean) => Promise<void>;

  updateSlot: (modality: CategoryId, patch: Partial<RouterSlotConfig>) => void;
  updateRouterBatch: (routingPatch: Record<string, Partial<RouterSlotConfig> | undefined>) => void;
  updateLayers: (patch: Partial<SpatialLayerVisibility>) => void;
  toggleLayer: (layer: keyof SpatialLayerVisibility) => void;
  updateCalibration: (patch: Partial<SpatialCalibrationConfig>) => void;
  resetConfig: () => void;

  probeService: (opts?: { silent?: boolean }) => Promise<TrackerServiceHealth | null>;
  startLocalService: () => Promise<void>;
  stopLocalService: () => Promise<void>;
  connectBlackmagic: () => Promise<void>;
  restartBlackmagic: (resetPhoneStream?: boolean) => Promise<void>;
  setBlackmagicPhoneHost: (host: string) => Promise<void>;
  discoverBlackmagicPhone: () => Promise<void>;
  applyBlackmagicProjectorPreset: () => Promise<void>;
  actBlackmagicPhone: (action: string, value?: string | number) => Promise<void>;
  refreshBlackmagicStream: () => void;

  startClipRecording: () => void;
  stopClipRecording: () => void;
  toggleClipReplay: () => void;
  selectRecordedScenario: (id: RecordedScenarioId) => Promise<void>;
  setPlaybackPlaying: (playing: boolean) => void;
  seekPlayback: (timeSec: number) => void;
  restartPlayback: () => void;
  setPlaybackSpeed: (speed: 0.5 | 1 | 1.5) => void;
  setPlaybackLoop: (loop: boolean) => void;
  loadUploadedVideoFile: (file: File) => Promise<void>;
  loadVideoUrl: (
    url: string,
    name?: string,
    opts?: { loop?: boolean; playbackRate?: 0.5 | 1 | 1.5; autoPlay?: boolean },
  ) => Promise<void>;
  loadVaultClip: (opts: {
    clipId: string;
    videoUrl: string;
    title?: string;
    traceUrl?: string | null;
    loop?: boolean;
    playbackRate?: 0.5 | 1 | 1.5;
    autoPlay?: boolean;
  }) => Promise<void>;
  captureWebcamVideoClip: (durationMs?: number) => Promise<void>;
  /** The loaded clip's current playback time (s), read per frame: sim-live traces stamp rows with it. */
  getPlaybackTimeSec: () => number;

  selectAbcSuite: (suiteId: AbcSuiteId, autoLoadScenario?: boolean) => void;
  selectDynamicCompareSuite: (kind: "solo" | "stacked", targetId: string, dimensionId?: string) => void;
  selectMethod: (id: AbcSlotId) => void;
  updateMethod: (id: AbcSlotId, patch: Partial<AbcMethodProfile>) => void;
  runAbcBenchmark: (opts?: { onSelectSlot?: (slot: AbcSlotId) => void }) => Promise<void>;
  cancelAbcBenchmark: () => void;
  applyWinnerMethod: () => void;
  resetAbcMetrics: () => void;
  setGhostCompareEnabled: (enabled: boolean) => void;
  setSplitWipeEnabled: (enabled: boolean) => void;
  setSplitWipeX: (x: number) => void;
  exportScorecardMarkdown: () => string;

  applyProductProfileById: (profileId: string) => void;
  promoteWinnerToProductProfile: (targetProfileId?: string) => SpatialProductProfile | null;
  exportProductProfileSnippet: (profileId?: string) => string;
  exportFullStackRecipe: (profileId?: string) => string;

  setOperatorLockMode: (mode: OperatorLockMode) => void;
  pinSubject: (trackId: string | null) => void;
  installBackendModel: (key: string) => Promise<{ ok: boolean; error?: string }>;
  queryVlm: (
    prompt?: string,
    explicitEngineId?: string,
    opts?: { onDemandOnly?: boolean },
  ) => Promise<void>;
  queryGrounding: (prompt?: string, explicitEngineId?: string) => Promise<void>;
  reverseGroundAt: (nx: number, ny: number, explicitEngineId?: string) => Promise<void>;
  setObjectExemplar: (bbox: [number, number, number, number] | null, label?: string) => Promise<boolean>;
  exportScene3dPly: () => Promise<{ ok: boolean; ply?: string; filename?: string; pointCount?: number; error?: string }>;

  setRequestedSignals: (signals: readonly string[]) => void;
  setAutoRequestedSignals: (scopeKey: string, signals: readonly string[]) => void;
  toggleManualRequestedSignal: (signalKey: string) => void;
  seedPointTrack: (nx: number, ny: number, opts?: { clear?: boolean }) => Promise<void>;
  captureScene3d: (explicitEngineId?: string) => Promise<void>;

  startAudioVad: () => Promise<void>;
  stopAudioVad: () => void;

  runBackendHardwareBenchmark: () => Promise<BackendHardwareBenchResult[]>;
  fetchBackendAudit: () => Promise<BackendAuditReport | null>;

  selectUxProfile: (id: string) => void;
  updateActiveUxProfile: (updater: (prev: UxProfileConfig) => UxProfileConfig) => void;
  saveUxProfileAs: (name: string, description?: string) => UxProfileConfig;
  deleteUxProfile: (id: string) => void;
  resetActiveUxProfile: () => void;
  exportUxProfileJson: () => string;
  importUxProfileJson: (jsonText: string) => { ok: boolean; error?: string };

  calibrateNeutral: (durationMs?: number, leadInMs?: number) => void;
  setArenaHitContext: (ctx: ArenaHitContext) => void;
  captureMisfireSnapshot: (note?: string) => MisfireFlightSnapshot;
  clearMisfireSnapshots: () => void;
}
