"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { MutableSpatialStreamChannel, type SpatialStreamChannel } from "../channel";
import {
  ABC_SUITES,
  applyMethodToConfig,
  buildEvaluationScorecardMarkdown,
  buildSandboxStackCompareSuite,
  buildSoloCompareSuite,
  buildStackCompareSuite,
  createEmptyMetricsMap,
  DEFAULT_ABC_METHODS,
  pickAbcWinner,
  type DynamicCompareSuite,
} from "../processors/abc-benchmark";
import { extractNativeAneCameraTasks } from "../processors/lane-scheduler";
import {
  createFactoryDefaultsState,
  deleteCustomStack,
  exportStackRecipe,
  getActiveConsumerStack,
  getClientDefaults,
  getServerDefaults,
  normalizeLoadedDefaults,
  resolveStackRuntime,
  saveSessionAsNewStack,
  setActiveConsumerStack as setActiveConsumerStackPure,
  setCategoryDefault as setCategoryDefaultPure,
  setModelParams as setModelParamsPure,
  setStackActionBinding as setStackActionBindingPure,
  setStackActionShapers as setStackActionShapersPure,
  setStackModelOverride as setStackModelOverridePure,
  setStackModelParamOverride as setStackModelParamOverridePure,
  stackToUxProfile,
  subscribeStoredDefaults,
  updateStackFromSession,
  writeStoredDefaults,
  type SpatialDefaultsState,
  type StackedSituationDefault,
} from "../core/defaults-store";
import {
  applyStackPresetToProjectPure,
  getClientProjects,
  getServerProjects,
  manifestToProjectRecord,
  removeStoredProject,
  resetProjectRecordPure,
  resolveProjectRuntime,
  setProjectGestureBindingPure,
  setProjectModelOverridePure,
  subscribeStoredProjects,
  upsertStoredProject,
  writeStoredProjects,
  type SpatialProjectConfigRecord,
  type SpatialProjectManifest,
} from "../core/projects-store";
import {
  buildServingPresetPatch,
  type ActionShapersConfig,
  type ServingQualityPreset,
} from "../core/serving-controls";
import {
  getRegistryVersion,
  mergeModelCatalog,
  subscribeRegistry,
} from "../core/registry";
import {
  captureSandboxDraft,
  clearSandboxCategories as clearSandboxCategoriesPure,
  computeSessionDirtyDiff,
  createInitialLabSession,
  enterSandboxSession,
  enterSoloGymSession,
  enterStackGymSession,
  flipSessionGesture as flipSessionGesturePure,
  getActiveSessionCategories,
  getSessionUxProfile,
  handoffSandboxToGymSession,
  soloSandboxCategory as soloSandboxCategoryPure,
  switchSessionModel as switchSessionModelPure,
  toggleSessionCategory as toggleSessionCategoryPure,
  updateSessionActionShapers as updateSessionActionShapersPure,
  updateSessionModelParams as updateSessionModelParamsPure,
  type LabSessionState,
  type SessionDirtyDiff,
} from "../core/session-store";
import {
  BUILTIN_UX_PROFILES,
  DEFAULT_TRACKER_CONFIG,
  DEFAULT_TRACKER_SERVICE_URL,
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
  type ModalityId,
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
} from "../protocol";
import {
  isTransportUnreachableError,
  SpatialTrackerServiceClient,
  type BackendModelSlot,
  type TrackerBlackmagicDoctor,
  type TrackerServiceHealth,
} from "../sources/backend-client";
import {
  TrackerPhoneQrReceiver,
  type TrackerPhoneQrSnapshot,
} from "../sources/phone-qr-source";
import {
  BUILTIN_RECORDED_SCENARIOS,
  recordWebcamVideoClip,
} from "../sources/recorded-video-source";
import {
  listVideoInputDevices,
  startWebcamStream,
  stopMediaStream,
  type WebcamDeviceOption,
} from "../sources/webcam-source";
import { WebAudioVadSource } from "../sources/webaudio-vad-source";
import type { BrowserRouterAssetOptions } from "../processors/browser-router";
import {
  getClientConfig,
  getServerConfig,
  subscribeStoredConfig,
  writeStoredConfig,
} from "../runtime/config-storage";
import {
  diagnoseFlightSamples,
  EMPTY_TELEMETRY_SUMMARY,
  SpatialRuntimePipeline,
  type DomainCoverageEntry,
  type FlightRecorderSample,
  type MisfireFlightSnapshot,
  type SpatialSubjectSummaryPill,
  type SpatialTrackerTelemetrySummary,
} from "../runtime/frame-pipeline";
import {
  HubControlClient,
  type HubControlEvent,
  type HubControlTransportKind,
} from "../runtime/hub-control-client";
import {
  ServiceConnectionMonitor,
  SpatialServiceBridge,
  type ServiceConnectionState,
} from "../runtime/service-bridge";

export type {
  DomainCoverageEntry,
  FlightRecorderSample,
  HubControlEvent,
  HubControlTransportKind,
  MisfireFlightSnapshot,
  ServiceConnectionState,
  SpatialSubjectSummaryPill,
  SpatialTrackerTelemetrySummary,
};

export interface BackendHardwareBenchResult {
  modality: string;
  engineId: string;
  avgLatencyMs: number;
  fps: number;
  active: boolean;
}

export interface SpatialTrackerContextValue {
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
  serviceState: ServiceConnectionState;
  sseConnected: boolean;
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

  // Powered Projects Registry (Per-Project Defaults, strictly isolated across host apps)
  projects: SpatialProjectConfigRecord[];
  activeProject: SpatialProjectConfigRecord | null;
  studioUrl: string;
  refreshProjects: () => Promise<void>;
  setProjectModelOverride: (projectId: string, categoryId: CategoryId, modelId: string | null) => void;
  setProjectGestureBinding: (projectId: string, actionId: ExperienceActionId, primitiveId: GesturePrimitiveId) => void;
  setProjectGestureEnabled: (projectId: string, actionId: ExperienceActionId, enabled: boolean) => void;
  setProjectPresetStack: (projectId: string, stackId: string) => void;
  resetProjectDefaults: (projectId: string) => void;
  removeProject: (projectId: string) => void;

  // Canonical 3-Tier Defaults + Ephemeral Non-Destructive Lab Session
  defaults: SpatialDefaultsState;
  activeConsumerStack: StackedSituationDefault;
  session: LabSessionState;
  sessionDirtyDiff: SessionDirtyDiff;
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

  // Pre-Recorded Footage Deck
  recordedScenario: RecordedScenarioId;
  playbackPlaying: boolean;
  playbackTimeSec: number;
  playbackDurationSec: number;
  playbackSpeed: 0.5 | 1 | 1.5;
  playbackLoop: boolean;
  recordedPhaseLabel: string | null;
  uploadedVideoName: string | null;
  capturedClipReady: boolean;
  capturingVideoClip: boolean;

  // Solo + Stacked A/B/C Method Comparison Lab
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

  // Legacy-compat & Auxiliary Tools
  productProfiles: SpatialProductProfile[];
  activeProductProfile: SpatialProductProfile | null;
  backendModels: BackendModelSlot[];
  installingModelKey: string | null;
  vlmAnswer: string | null;
  vlmEngineId: string | null;
  vlmLatencyMs: number | null;
  vlmLoading: boolean;

  start: (overrideSource?: TrackerSourceKind) => Promise<void>;
  smartStart: () => Promise<void>;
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
  captureWebcamVideoClip: (durationMs?: number) => Promise<void>;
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
  queryVlm: (prompt?: string, explicitEngineId?: string) => Promise<void>;
  groundingLoading: boolean;
  scene3dLoading: boolean;
  frontierError: string | null;
  queryGrounding: (prompt?: string, explicitEngineId?: string) => Promise<void>;
  reverseGroundAt: (nx: number, ny: number, explicitEngineId?: string) => Promise<void>;
  setObjectExemplar: (bbox: [number, number, number, number] | null, label?: string) => Promise<boolean>;
  exportScene3dPly: () => Promise<{ ok: boolean; ply?: string; filename?: string; pointCount?: number; error?: string }>;
  requestedSignals: readonly string[];
  manualRequestedSignals: readonly string[];
  setRequestedSignals: (signals: readonly string[]) => void;
  setAutoRequestedSignals: (scopeKey: string, signals: readonly string[]) => void;
  toggleManualRequestedSignal: (signalKey: string) => void;
  seedPointTrack: (nx: number, ny: number, opts?: { clear?: boolean }) => Promise<void>;
  captureScene3d: (explicitEngineId?: string) => Promise<void>;
  audioVadActive: boolean;
  audioVadError: string | null;
  startAudioVad: () => Promise<void>;
  stopAudioVad: () => void;
  backendBenchResults: BackendHardwareBenchResult[];
  backendBenchRunning: boolean;
  backendBenchAtMs: number | null;
  runBackendHardwareBenchmark: () => Promise<BackendHardwareBenchResult[]>;
  fetchBackendAudit: () => Promise<BackendAuditReport | null>;
  testedDomains: Record<string, DomainCoverageEntry>;
  uxProfiles: UxProfileConfig[];
  activeUxProfile: UxProfileConfig;
  selectUxProfile: (id: string) => void;
  updateActiveUxProfile: (updater: (prev: UxProfileConfig) => UxProfileConfig) => void;
  saveUxProfileAs: (name: string, description?: string) => UxProfileConfig;
  deleteUxProfile: (id: string) => void;
  resetActiveUxProfile: () => void;
  exportUxProfileJson: () => string;
  importUxProfileJson: (jsonText: string) => { ok: boolean; error?: string };
  calibrateNeutral: (durationMs?: number) => void;
  neutralCalibrating: boolean;
  neutralCalibrated: boolean;
  neutralCalibrationProgress: number;
  setArenaHitContext: (ctx: ArenaHitContext) => void;
  misfireSnapshots: MisfireFlightSnapshot[];
  captureMisfireSnapshot: (note?: string) => MisfireFlightSnapshot;
  clearMisfireSnapshots: () => void;
  serviceUrl: string;
}

const SpatialTrackerContext = createContext<SpatialTrackerContextValue | null>(null);

export interface SpatialTrackerProviderProps {
  children: ReactNode;
  /** Optional declarative manifest identifying this host project to Tracker's Powering hub */
  project?: SpatialProjectManifest;
  signalingUrl?: string;
  phoneJoinPath?: string;
  serviceUrl?: string;
  bridgeLifecycleUrl?: string;
  assets?: BrowserRouterAssetOptions;
}

const EMPTY_PHONE_QR: TrackerPhoneQrSnapshot = {
  roomCode: null,
  joinUrl: null,
  qrSvgUri: null,
  state: "idle",
  label: null,
  error: null,
  stream: null,
};

function stackToLegacyProductProfile(stack: StackedSituationDefault, defaults: SpatialDefaultsState): SpatialProductProfile {
  const { router, layers } = resolveStackRuntime(defaults, stack.id);
  return {
    id: stack.id,
    name: stack.name,
    purpose: stack.purpose,
    tagline: stack.tagline,
    category: "interaction",
    enabledModalities: stack.categories as ModalityId[],
    routerOverrides: router as Partial<Record<ModalityId, Partial<RouterSlotConfig>>>,
    layerOverrides: layers,
    calibrationOverrides: stack.calibrationOverrides ?? {},
    builtIn: stack.builtIn,
  };
}

function computeEffectiveRuntime(
  session: LabSessionState,
  defaults: SpatialDefaultsState,
  storedConfig: SpatialTrackerConfig,
  activeProject: SpatialProjectConfigRecord | null = null,
  catalog: readonly RouterEngineDescriptor[] = [],
): { config: SpatialTrackerConfig; uxProfile: UxProfileConfig } {
  if (session.mode === "consumer") {
    if (activeProject) {
      const resolved = resolveProjectRuntime(defaults, activeProject, catalog, {
        consumerClean: true,
        allowOfflineFallback: true,
      });
      const cfg: SpatialTrackerConfig = {
        ...storedConfig,
        router: resolved.router,
        layers: { ...storedConfig.layers, ...resolved.layers },
        calibration: { ...storedConfig.calibration, ...resolved.calibration },
        activeProfileId: activeProject.activeStackId ?? `project:${activeProject.id}`,
      };
      return { config: cfg, uxProfile: resolved.uxProfile };
    }
    const resolved = resolveStackRuntime(defaults, defaults.activeConsumerStackId, catalog, {
      consumerClean: true,
      allowOfflineFallback: true,
    });
    const cfg: SpatialTrackerConfig = {
      ...storedConfig,
      router: resolved.router,
      layers: { ...storedConfig.layers, ...resolved.layers },
      calibration: { ...storedConfig.calibration, ...resolved.calibration },
      activeProfileId: resolved.stack.id,
    };
    return { config: cfg, uxProfile: resolved.uxProfile };
  }
  const cfg: SpatialTrackerConfig = {
    ...storedConfig,
    router: session.router,
    layers: { ...storedConfig.layers, ...session.layers },
    calibration: { ...storedConfig.calibration, ...session.calibration },
    activeProfileId: session.activeStackId ?? defaults.activeConsumerStackId,
  };
  return { config: cfg, uxProfile: getSessionUxProfile(session) };
}

function deriveBlackmagicSourceLabel(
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

export function SpatialTrackerProvider({
  children,
  project,
  signalingUrl = "/api/tracker/camera-room",
  phoneJoinPath = "/tracker/phone",
  serviceUrl = DEFAULT_TRACKER_SERVICE_URL,
  bridgeLifecycleUrl = "/api/tracker/camera-bridge",
  assets,
}: SpatialTrackerProviderProps) {
  const [channel] = useState(() => new MutableSpatialStreamChannel());
  const serviceClient = useMemo(() => new SpatialTrackerServiceClient(serviceUrl), [serviceUrl]);
  const serviceBridge = useMemo(
    () => new SpatialServiceBridge(serviceClient, bridgeLifecycleUrl),
    [serviceClient, bridgeLifecycleUrl],
  );

  // Canonical 3-Tier Defaults Store + Powered Projects Store + Reactive Registry version
  const defaults = useSyncExternalStore(subscribeStoredDefaults, getClientDefaults, getServerDefaults);
  const storedProjects = useSyncExternalStore(subscribeStoredProjects, getClientProjects, getServerProjects);
  const storedConfig = useSyncExternalStore(subscribeStoredConfig, getClientConfig, getServerConfig);
  const registryVersion = useSyncExternalStore(subscribeRegistry, getRegistryVersion, () => 0);

  // Deterministic initial project record (hydration-safe; merges saved overrides when present)
  const fallbackProjectRecord = useMemo(
    () => (project ? manifestToProjectRecord(project, null, 0) : null),
    [project],
  );
  const activeProject = useMemo<SpatialProjectConfigRecord | null>(() => {
    if (!project) return null;
    const pid = project.id.trim().toLowerCase();
    const saved = storedProjects.find((p) => p.id === pid);
    return saved ?? fallbackProjectRecord;
  }, [project, storedProjects, fallbackProjectRecord]);

  const projects = useMemo<SpatialProjectConfigRecord[]>(() => {
    if (!activeProject) return storedProjects;
    if (storedProjects.some((p) => p.id === activeProject.id)) return storedProjects;
    return [activeProject, ...storedProjects];
  }, [storedProjects, activeProject]);

  // Ephemeral Non-Destructive Lab Session (defaults to `consumer` mode so host apps are 100% insulated!)
  const [session, setSession] = useState<LabSessionState>(() => createInitialLabSession(defaults, [], "consumer"));

  const defaultsRef = useRef(defaults);
  const projectsRef = useRef(projects);
  const activeProjectRef = useRef(activeProject);
  const projectManifestRef = useRef(project ?? null);
  const storedConfigRef = useRef(storedConfig);
  const sessionRef = useRef(session);
  useEffect(() => {
    defaultsRef.current = defaults;
  }, [defaults]);
  useEffect(() => {
    projectsRef.current = projects;
    activeProjectRef.current = activeProject;
  }, [projects, activeProject]);
  useEffect(() => {
    projectManifestRef.current = project ?? null;
  }, [project]);
  useEffect(() => {
    storedConfigRef.current = storedConfig;
  }, [storedConfig]);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const activeConsumerStack = useMemo(() => getActiveConsumerStack(defaults), [defaults]);

  const sessionDirtyDiff = useMemo(
    () => computeSessionDirtyDiff(session, defaults),
    [session, defaults],
  );

  // Resolve effective runtime config + UX gesture profile cleanly from Powered Project OR Consumer Stack OR Lab Session
  const effectiveRuntime = useMemo(
    () => computeEffectiveRuntime(session, defaults, storedConfig, activeProject),
    [session, defaults, storedConfig, activeProject],
  );

  const config = effectiveRuntime.config;
  const activeUxProfile = effectiveRuntime.uxProfile;
  const configRef = useRef(config);
  const uxProfileRef = useRef(activeUxProfile);
  useEffect(() => {
    configRef.current = config;
    uxProfileRef.current = activeUxProfile;
  }, [config, activeUxProfile]);

  const syncEffectiveRefs = useCallback(
    (
      nextSession: LabSessionState = sessionRef.current,
      nextDefaults: SpatialDefaultsState = defaultsRef.current,
      nextStored: SpatialTrackerConfig = storedConfigRef.current,
      nextActiveProject: SpatialProjectConfigRecord | null = activeProjectRef.current,
    ) => {
      const eff = computeEffectiveRuntime(nextSession, nextDefaults, nextStored, nextActiveProject);
      configRef.current = eff.config;
      uxProfileRef.current = eff.uxProfile;
    },
    [],
  );

  const commitSession = useCallback(
    (next: LabSessionState) => {
      sessionRef.current = next;
      syncEffectiveRefs(next, defaultsRef.current, storedConfigRef.current);
      setSession(next);
    },
    [syncEffectiveRefs],
  );

  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const [videoStream, setVideoStream] = useState<MediaStream | null>(null);
  const videoStreamRef = useRef<MediaStream | null>(null);
  const [previewSource, setPreviewSource] = useState<HTMLVideoElement | HTMLCanvasElement | null>(null);
  const [mjpegNonce, setMjpegNonce] = useState<number>(() => Date.now());
  const [sourceLabel, setSourceLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [webcamDevices, setWebcamDevices] = useState<WebcamDeviceOption[]>([]);
  const [selectedWebcamId, setSelectedWebcamId] = useState("");
  const [phoneQr, setPhoneQr] = useState<TrackerPhoneQrSnapshot>(EMPTY_PHONE_QR);
  const phoneQrReceiverRef = useRef<TrackerPhoneQrReceiver | null>(null);

  const [serviceState, setServiceState] = useState<ServiceConnectionState>("checking");
  const serviceStateRef = useRef<ServiceConnectionState>("checking");
  const [serviceHealth, setServiceHealth] = useState<TrackerServiceHealth | null>(null);
  const serviceHealthRef = useRef<TrackerServiceHealth | null>(null);
  const connectionMonitorRef = useRef<ServiceConnectionMonitor | null>(null);
  const probeServiceRef = useRef<((opts?: { silent?: boolean }) => Promise<TrackerServiceHealth | null>) | null>(null);
  const [blackmagicDoctor, setBlackmagicDoctor] = useState<TrackerBlackmagicDoctor | null>(null);
  const [blackmagicBusy, setBlackmagicBusy] = useState(false);
  const [blackmagicNote, setBlackmagicNote] = useState<string | null>(null);
  const [blackmagicError, setBlackmagicError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const prevBmBootIdRef = useRef<string | undefined>(undefined);
  const prevBmLiveRef = useRef(false);
  const lastMjpegRefreshRef = useRef(0);
  const mjpegRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [backendEngines, setBackendEngines] = useState<RouterEngineDescriptor[]>([]);
  const backendEnginesRef = useRef<RouterEngineDescriptor[]>([]);
  const [sseConnected, setSseConnected] = useState(false);
  const [controlTransport, setControlTransport] = useState<HubControlTransportKind>("none");
  const [bridgeStarting, setBridgeStarting] = useState(false);
  const [bridgeLocalSupported, setBridgeLocalSupported] = useState(false);
  const [backendModels, setBackendModels] = useState<BackendModelSlot[]>([]);
  const [installingModelKey, setInstallingModelKey] = useState<string | null>(null);
  const [vlmAnswer, setVlmAnswer] = useState<string | null>(null);
  const [vlmEngineId, setVlmEngineId] = useState<string | null>(null);
  const [vlmLatencyMs, setVlmLatencyMs] = useState<number | null>(null);
  const [vlmLoading, setVlmLoading] = useState(false);

  const [browserRuntimeStatuses, setBrowserRuntimeStatuses] = useState<
    Record<string, { status: RouterEngineDescriptor["status"]; detail: string; avgLatencyMs: number | null }>
  >({});
  const [summary, setSummary] = useState<SpatialTrackerTelemetrySummary>(EMPTY_TELEMETRY_SUMMARY);
  const [recordingClip, setRecordingClip] = useState(false);
  const [recordedFramesCount, setRecordedFramesCount] = useState(0);
  const [replayingClip, setReplayingClip] = useState(false);

  const [recordedScenario, setRecordedScenario] = useState<RecordedScenarioId>("viewport-navigation");
  const [playbackPlaying, setPlaybackPlayingState] = useState(true);
  const [playbackTimeSec, setPlaybackTimeSec] = useState(0);
  const [playbackDurationSec, setPlaybackDurationSec] = useState(12);
  const [playbackSpeed, setPlaybackSpeedState] = useState<0.5 | 1 | 1.5>(1);
  const [playbackLoop, setPlaybackLoopState] = useState(true);
  const [recordedPhaseLabel, setRecordedPhaseLabel] = useState<string | null>(null);
  const [uploadedVideoName, setUploadedVideoName] = useState<string | null>(null);
  const [capturedClipReady, setCapturedClipReady] = useState(false);
  const [capturingVideoClip, setCapturingVideoClip] = useState(false);
  const uploadedVideoUrlRef = useRef<string | null>(null);
  const capturedVideoUrlRef = useRef<string | null>(null);

  const [activeSuiteId, setActiveSuiteId] = useState<AbcSuiteId>("hands");
  const activeSuiteIdRef = useRef<AbcSuiteId>("hands");
  const [activeDynamicSuite, setActiveDynamicSuite] = useState<DynamicCompareSuite | null>(null);
  const [activeMethodId, setActiveMethodId] = useState<AbcSlotId>("A");
  const activeMethodIdRef = useRef<AbcSlotId>("A");
  const [abcMethods, setAbcMethods] = useState<Record<AbcSlotId, AbcMethodProfile>>(DEFAULT_ABC_METHODS);
  const abcMethodsRef = useRef<Record<AbcSlotId, AbcMethodProfile>>(DEFAULT_ABC_METHODS);
  const [abcMetrics, setAbcMetrics] = useState<Record<AbcSlotId, AbcMethodMetrics>>(createEmptyMetricsMap);
  const [abcBenchmarkRunning, setAbcBenchmarkRunning] = useState(false);
  const [abcBenchmarkStage, setAbcBenchmarkStage] = useState<AbcSlotId | null>(null);
  const [abcBenchmarkPhase, setAbcBenchmarkPhase] = useState<"warming" | "measuring" | null>(null);
  const abcBenchmarkAbortRef = useRef(false);
  const startSeqRef = useRef(0);
  const browserStatusesSigRef = useRef("");
  const abcMetricsSigRef = useRef("");
  const backendSyncSigRef = useRef("");
  const backendSyncTimerRef = useRef<number | null>(null);
  const [ghostCompareEnabled, setGhostCompareEnabledState] = useState(false);
  const ghostCompareRef = useRef(false);

  const [audioVadActive, setAudioVadActive] = useState(false);
  const [audioVadError, setAudioVadError] = useState<string | null>(null);
  const [groundingLoading, setGroundingLoading] = useState(false);
  const [scene3dLoading, setScene3dLoading] = useState(false);
  const [frontierError, setFrontierError] = useState<string | null>(null);
  const [requestedSignals, setRequestedSignalsState] = useState<readonly string[]>([]);
  const requestedSignalsRef = useRef<readonly string[]>([]);
  const [manualRequestedSignals, setManualRequestedSignalsState] = useState<readonly string[]>([]);
  const manualRequestedSignalsRef = useRef<Set<string>>(new Set());
  const autoRequestedSignalsRef = useRef<Map<string, readonly string[]>>(new Map());
  const [backendBenchResults, setBackendBenchResults] = useState<BackendHardwareBenchResult[]>([]);
  const [backendBenchRunning, setBackendBenchRunning] = useState(false);
  const [backendBenchAtMs, setBackendBenchAtMs] = useState<number | null>(null);
  const [testedDomains, setTestedDomains] = useState<Record<string, DomainCoverageEntry>>({});
  const [misfireSnapshots, setMisfireSnapshots] = useState<MisfireFlightSnapshot[]>([]);
  const [neutralCalibrating, setNeutralCalibrating] = useState(false);
  const [neutralCalibrated, setNeutralCalibrated] = useState(false);
  const [neutralCalibrationProgress, setNeutralCalibrationProgress] = useState(0);

  const nativeAneSigRef = useRef("");
  const nativeAneTimerRef = useRef<number | null>(null);

  const engines = useMemo<RouterEngineDescriptor[]>(() => {
    void registryVersion;
    return mergeModelCatalog(backendEngines, browserRuntimeStatuses);
  }, [backendEngines, browserRuntimeStatuses, registryVersion]);

  const enginesRef = useRef(engines);
  useEffect(() => {
    enginesRef.current = engines;
    backendEnginesRef.current = backendEngines;
  }, [engines, backendEngines]);

  useEffect(() => {
    serviceHealthRef.current = serviceHealth;
  }, [serviceHealth]);

  useEffect(() => {
    abcMethodsRef.current = abcMethods;
  }, [abcMethods]);

  const pipelineRef = useRef<SpatialRuntimePipeline | null>(null);
  const getPipeline = useCallback((): SpatialRuntimePipeline => {
    if (!pipelineRef.current) {
      pipelineRef.current = new SpatialRuntimePipeline(
        channel,
        serviceClient,
        {
          getConfig: () => configRef.current,
          getUxProfile: () => uxProfileRef.current,
          // Zero-Trust Rule: Lab modes NEVER silently fall back; only Consumer mode allows fallback!
          getAllowFallback: () => sessionRef.current.mode === "consumer",
          getServiceOnline: () => serviceStateRef.current === "online" && Boolean(serviceHealthRef.current?.ok),
          getServiceState: () => serviceStateRef.current,
          getBackendEngines: () => backendEnginesRef.current,
          getAllEngines: () => enginesRef.current,
          getAbcState: () => ({
            activeMethodId: activeMethodIdRef.current,
            methods: abcMethodsRef.current,
            ghostCompare: ghostCompareRef.current,
          }),
          onSseStateChange: (connected) => setSseConnected(connected),
          onBackendUnreachable: () => {
            connectionMonitorRef.current?.reportUnreachable();
          },
          onTelemetry: (u) => {
            setSummary(u.summary);

            // Diff-guard browser runtime statuses so identical 5Hz objects never re-trigger engines/catalog memos
            const bsSig = Object.entries(u.browserStatuses)
              .map(([id, s]) => `${id}:${s.status}:${s.avgLatencyMs != null ? Math.round(s.avgLatencyMs) : ""}`)
              .join("|");
            if (bsSig !== browserStatusesSigRef.current) {
              browserStatusesSigRef.current = bsSig;
              setBrowserRuntimeStatuses(u.browserStatuses);
            }

            if (configRef.current.sourceKind === "recorded-video") {
              setPlaybackTimeSec((prev) => (prev === u.playbackTimeSec ? prev : u.playbackTimeSec));
              setPlaybackDurationSec((prev) =>
                prev === u.playbackDurationSec ? prev : u.playbackDurationSec,
              );
              if (u.recordedPhaseLabel !== null) {
                setRecordedPhaseLabel((prev) =>
                  prev === u.recordedPhaseLabel ? prev : u.recordedPhaseLabel,
                );
              }
            }

            // Diff-guard A/B/C metrics so non-Compare views skip object churn
            const abcSig = (["A", "B", "C"] as const)
              .map((k) => {
                const m = u.abcMetrics[k];
                return m ? `${k}:${m.frames}:${m.avgFps}:${m.avgLatencyMs}:${m.score}` : k;
              })
              .join("|");
            if (abcSig !== abcMetricsSigRef.current) {
              abcMetricsSigRef.current = abcSig;
              setAbcMetrics(u.abcMetrics);
            }

            if (u.testedDomains) setTestedDomains(u.testedDomains);
            setNeutralCalibrating((prev) => (prev === u.neutralCalibrating ? prev : u.neutralCalibrating));
            setNeutralCalibrated((prev) => (prev === u.neutralCalibrated ? prev : u.neutralCalibrated));
            setNeutralCalibrationProgress((prev) =>
              prev === u.neutralCalibrationProgress ? prev : u.neutralCalibrationProgress,
            );
            if (u.recordingClipFinishedCount !== undefined) {
              setRecordingClip(false);
              setRecordedFramesCount(u.recordingClipFinishedCount);
            }
          },
        },
        assets,
      );
    }
    return pipelineRef.current;
  }, [assets, channel, serviceClient]);

  const scheduleNativeAneReconfig = useCallback(() => {
    if (!runningRef.current || configRef.current.sourceKind !== "native-ane") return;
    if (!serviceHealthRef.current?.ok || typeof window === "undefined") return;
    if (nativeAneTimerRef.current !== null) window.clearTimeout(nativeAneTimerRef.current);
    nativeAneTimerRef.current = window.setTimeout(() => {
      nativeAneTimerRef.current = null;
      const { tasks, signature } = extractNativeAneCameraTasks(configRef.current);
      const sigPart = [...requestedSignalsRef.current].sort().join(",");
      const nextSig = `${signature}|${configRef.current.calibration.mirrorX ? "m1" : "m0"}|${sigPart}`;
      if (nextSig === nativeAneSigRef.current) return;
      nativeAneSigRef.current = nextSig;
      void serviceClient
        .startNativeCamera({
          tasks: tasks.length > 0 ? tasks : ["hands"],
          mirrorX: configRef.current.calibration.mirrorX,
          requestedSignals: [...requestedSignalsRef.current],
        })
        .catch(() => {
          nativeAneSigRef.current = "";
        });
    }, 180);
  }, [serviceClient]);

  // Unified 80ms debounced sync of active router + calibration to :8770 across ALL zones
  // (Gym Solo/Stacks, Sandbox, Compare, Defaults, and /motor Consumer) with zero redundant POSTs!
  useEffect(() => {
    if (!serviceHealth?.ok || typeof window === "undefined") return;
    const sig = JSON.stringify({
      r: Object.entries(config.router)
        .filter(([, s]) => s)
        .map(([k, s]) => [k, Boolean(s.enabled), s.primaryEngineId]),
      m: config.calibration.mirrorX,
      e: config.calibration.edgeThreshold,
      d: config.calibration.darkRoomBoost,
      p: config.calibration.openVocabPrompts,
      l: config.calibration.operatorLockMode,
      pin: config.calibration.pinnedSubjectId,
    });
    if (sig === backendSyncSigRef.current) return;
    if (backendSyncTimerRef.current !== null) window.clearTimeout(backendSyncTimerRef.current);
    backendSyncTimerRef.current = window.setTimeout(() => {
      backendSyncTimerRef.current = null;
      backendSyncSigRef.current = sig;
      void serviceBridge.syncRouterConfig(configRef.current);
    }, 80);
    return () => {
      if (backendSyncTimerRef.current !== null) {
        window.clearTimeout(backendSyncTimerRef.current);
        backendSyncTimerRef.current = null;
      }
    };
  }, [serviceHealth?.ok, config.router, config.calibration, serviceBridge]);

  const persistStoredConfig = useCallback(
    (updater: (prev: SpatialTrackerConfig) => SpatialTrackerConfig) => {
      const next = updater(getClientConfig());
      storedConfigRef.current = next;
      syncEffectiveRefs(sessionRef.current, defaultsRef.current, next);
      writeStoredConfig(next);
    },
    [syncEffectiveRefs],
  );

  const persistDefaults = useCallback(
    (updater: (prev: SpatialDefaultsState) => SpatialDefaultsState) => {
      const next = updater(getClientDefaults());
      defaultsRef.current = next;
      syncEffectiveRefs(sessionRef.current, next, storedConfigRef.current, activeProjectRef.current);
      writeStoredDefaults(next);
      if (serviceHealthRef.current?.ok) {
        void serviceClient.saveDefaults(next as unknown as Record<string, unknown>).catch(() => {});
      }
      return next;
    },
    [serviceClient, syncEffectiveRefs],
  );

  // ------------------------------------------------------------------
  // Powered Projects Registry Actions (Per-Project Isolated Overrides)
  // ------------------------------------------------------------------
  const applyRemoteDefaults = useCallback(
    (remoteDefaults: Record<string, unknown> | null | undefined) => {
      if (!remoteDefaults || typeof remoteDefaults !== "object") return;
      const normalized = normalizeLoadedDefaults(remoteDefaults as Partial<SpatialDefaultsState>);
      defaultsRef.current = normalized;
      syncEffectiveRefs(sessionRef.current, normalized, storedConfigRef.current, activeProjectRef.current);
      writeStoredDefaults(normalized);
      if (sessionRef.current.mode === "consumer" && runningRef.current) {
        getPipeline().flushAllCategories();
        scheduleNativeAneReconfig();
      }
    },
    [getPipeline, scheduleNativeAneReconfig, syncEffectiveRefs],
  );

  const applyRemoteProjects = useCallback(
    (remoteList: SpatialProjectConfigRecord[] | null | undefined) => {
      if (!Array.isArray(remoteList)) return;
      const prevActive = activeProjectRef.current;
      const manifest = projectManifestRef.current;
      const nextActive = manifest
        ? remoteList.find((p) => p.id === manifest.id.trim().toLowerCase()) ?? prevActive
        : null;
      projectsRef.current = remoteList;
      activeProjectRef.current = nextActive;
      syncEffectiveRefs(sessionRef.current, defaultsRef.current, storedConfigRef.current, nextActive);
      writeStoredProjects(remoteList);
      if (
        sessionRef.current.mode === "consumer" &&
        runningRef.current &&
        nextActive &&
        (!prevActive || nextActive.updatedAtMs !== prevActive.updatedAtMs)
      ) {
        getPipeline().flushAllCategories();
        scheduleNativeAneReconfig();
      }
    },
    [getPipeline, scheduleNativeAneReconfig, syncEffectiveRefs],
  );

  const refreshProjects = useCallback(async () => {
    if (!serviceHealthRef.current?.ok) return;
    try {
      const res = await serviceClient.listProjects();
      if (res.ok) {
        if (res.defaults) applyRemoteDefaults(res.defaults);
        if (Array.isArray(res.projects)) applyRemoteProjects(res.projects);
      }
    } catch {
      // ignore offline probe failure
    }
  }, [applyRemoteDefaults, applyRemoteProjects, serviceClient]);

  const mutateProject = useCallback(
    (
      projectId: string,
      updater: (prev: SpatialProjectConfigRecord) => SpatialProjectConfigRecord,
      opts?: { flushCategory?: CategoryId | "all"; resetRemote?: boolean },
    ) => {
      const pid = projectId.trim().toLowerCase();
      const current = projectsRef.current.find((p) => p.id === pid);
      if (!current) return;
      const nextRec = updater(current);
      const nextList = upsertStoredProject(nextRec);
      projectsRef.current = nextList;
      if (activeProjectRef.current?.id === pid) {
        activeProjectRef.current = nextRec;
        syncEffectiveRefs(sessionRef.current, defaultsRef.current, storedConfigRef.current, nextRec);
        if (sessionRef.current.mode === "consumer") {
          if (opts?.flushCategory === "all") {
            getPipeline().flushAllCategories();
          } else if (opts?.flushCategory) {
            const nextModel =
              nextRec.modelOverrides[opts.flushCategory] ??
              defaultsRef.current.categoryDefaults[opts.flushCategory] ??
              "";
            getPipeline().flushAndSwitchCategory(opts.flushCategory, nextModel);
          }
          scheduleNativeAneReconfig();
        }
      }
      if (serviceHealthRef.current?.ok) {
        const patch: Partial<SpatialProjectConfigRecord> & { reset?: boolean } = opts?.resetRemote
          ? { reset: true }
          : {
              categories: nextRec.categories,
              modelOverrides: nextRec.modelOverrides,
              modelParamOverrides: nextRec.modelParamOverrides,
              actions: nextRec.actions,
              actionBindings: nextRec.actionBindings,
              interactionConfig: nextRec.interactionConfig,
              calibrationOverrides: nextRec.calibrationOverrides,
              actionShapers: nextRec.actionShapers,
              activeStackId: nextRec.activeStackId,
            };
        void serviceClient.updateProject(pid, patch).catch(() => {});
      }
    },
    [getPipeline, scheduleNativeAneReconfig, serviceClient, syncEffectiveRefs],
  );

  const setProjectModelOverride = useCallback(
    (projectId: string, categoryId: CategoryId, modelId: string | null) => {
      mutateProject(
        projectId,
        (prev) => setProjectModelOverridePure(prev, defaultsRef.current, categoryId, modelId),
        { flushCategory: categoryId },
      );
    },
    [mutateProject],
  );

  const setProjectGestureBinding = useCallback(
    (projectId: string, actionId: ExperienceActionId, primitiveId: GesturePrimitiveId) => {
      mutateProject(
        projectId,
        (prev) => setProjectGestureBindingPure(prev, actionId, { enabled: true, primitiveId }),
        { flushCategory: "all" },
      );
    },
    [mutateProject],
  );

  const setProjectGestureEnabled = useCallback(
    (projectId: string, actionId: ExperienceActionId, enabled: boolean) => {
      mutateProject(
        projectId,
        (prev) => setProjectGestureBindingPure(prev, actionId, { enabled }),
        { flushCategory: "all" },
      );
    },
    [mutateProject],
  );

  const setProjectPresetStack = useCallback(
    (projectId: string, stackId: string) => {
      mutateProject(
        projectId,
        (prev) => applyStackPresetToProjectPure(prev, defaultsRef.current, stackId),
        { flushCategory: "all" },
      );
    },
    [mutateProject],
  );

  const resetProjectDefaults = useCallback(
    (projectId: string) => {
      const manifest =
        projectManifestRef.current?.id.trim().toLowerCase() === projectId.trim().toLowerCase()
          ? projectManifestRef.current
          : null;
      mutateProject(projectId, (prev) => resetProjectRecordPure(prev, manifest), {
        flushCategory: "all",
        resetRemote: true,
      });
    },
    [mutateProject],
  );

  const removeProject = useCallback(
    (projectId: string) => {
      const pid = projectId.trim().toLowerCase();
      const nextList = removeStoredProject(pid);
      projectsRef.current = nextList;
      if (serviceHealthRef.current?.ok) {
        void serviceClient.deleteProject(pid).catch(() => {});
      }
    },
    [serviceClient],
  );

  // ------------------------------------------------------------------
  // Canonical 3-Tier Defaults Actions
  // ------------------------------------------------------------------
  const setCategoryDefault = useCallback(
    (categoryId: CategoryId, modelId: string) => {
      persistDefaults((prev) => setCategoryDefaultPure(prev, categoryId, modelId));
      getPipeline().flushAndSwitchCategory(categoryId, modelId);
      scheduleNativeAneReconfig();
    },
    [persistDefaults, getPipeline, scheduleNativeAneReconfig],
  );

  const setActiveConsumerStack = useCallback(
    (stackId: string) => {
      persistDefaults((prev) => setActiveConsumerStackPure(prev, stackId));
      if (sessionRef.current.mode === "consumer") {
        getPipeline().flushAllCategories();
        scheduleNativeAneReconfig();
      }
    },
    [persistDefaults, getPipeline, scheduleNativeAneReconfig],
  );

  const saveStack = useCallback(
    (stack: StackedSituationDefault) => {
      persistDefaults((prev) => ({
        ...prev,
        stacks: prev.stacks.some((s) => s.id === stack.id)
          ? prev.stacks.map((s) => (s.id === stack.id ? stack : s))
          : [...prev.stacks, stack],
      }));
    },
    [persistDefaults],
  );

  const deleteStack = useCallback(
    (stackId: string) => {
      persistDefaults((prev) => deleteCustomStack(prev, stackId));
    },
    [persistDefaults],
  );

  const pinStackModel = useCallback(
    (stackId: string, categoryId: CategoryId, modelId: string) => {
      persistDefaults((prev) =>
        setStackModelOverridePure(prev, stackId, categoryId, modelId),
      );
      if (sessionRef.current.mode !== "consumer" && sessionRef.current.activeStackId === stackId) {
        commitSession(switchSessionModelPure(sessionRef.current, categoryId, modelId));
      }
      getPipeline().flushAndSwitchCategory(categoryId, modelId);
    },
    [commitSession, persistDefaults, getPipeline],
  );

  const unpinStackModel = useCallback(
    (stackId: string, categoryId: CategoryId) => {
      const next = persistDefaults((prev) => setStackModelOverridePure(prev, stackId, categoryId, null));
      const inherited = next.categoryDefaults[categoryId];
      if (
        inherited &&
        sessionRef.current.mode !== "consumer" &&
        sessionRef.current.activeStackId === stackId
      ) {
        commitSession(switchSessionModelPure(sessionRef.current, categoryId, inherited));
      }
      if (inherited) getPipeline().flushAndSwitchCategory(categoryId, inherited);
    },
    [commitSession, persistDefaults, getPipeline],
  );

  const setStackGestureBinding = useCallback(
    (stackId: string, actionId: ExperienceActionId, gestureId: GesturePrimitiveId) => {
      const nextDefaults = persistDefaults((prev) =>
        setStackActionBindingPure(prev, stackId, actionId, { primitiveId: gestureId, enabled: true }),
      );
      if (sessionRef.current.mode !== "consumer" && sessionRef.current.activeStackId === stackId) {
        commitSession(
          flipSessionGesturePure(sessionRef.current, nextDefaults, actionId, {
            primitiveId: gestureId,
            enabled: true,
          }),
        );
      }
    },
    [commitSession, persistDefaults],
  );

  const setStackGestureEnabled = useCallback(
    (stackId: string, actionId: ExperienceActionId, enabled: boolean) => {
      const nextDefaults = persistDefaults((prev) =>
        setStackActionBindingPure(prev, stackId, actionId, { enabled }),
      );
      if (sessionRef.current.mode !== "consumer" && sessionRef.current.activeStackId === stackId) {
        commitSession(
          flipSessionGesturePure(sessionRef.current, nextDefaults, actionId, {
            enabled,
          }),
        );
      }
    },
    [commitSession, persistDefaults],
  );

  const setDefaultModelParams = useCallback(
    (targetId: string, patch: Record<string, unknown>) => {
      persistDefaults((prev) => setModelParamsPure(prev, targetId, patch));
      scheduleNativeAneReconfig();
    },
    [persistDefaults, scheduleNativeAneReconfig],
  );

  const setDefaultStackActionShapers = useCallback(
    (stackId: string, patch: Partial<ActionShapersConfig>) => {
      persistDefaults((prev) => setStackActionShapersPure(prev, stackId, patch));
    },
    [persistDefaults],
  );

  const setDefaultStackModelParamOverride = useCallback(
    (stackId: string, targetId: string, patch: Record<string, unknown> | null) => {
      persistDefaults((prev) => setStackModelParamOverridePure(prev, stackId, targetId, patch));
      scheduleNativeAneReconfig();
    },
    [persistDefaults, scheduleNativeAneReconfig],
  );

  const resetDefaults = useCallback(() => {
    persistDefaults(() => createFactoryDefaultsState());
    getPipeline().flushAllCategories();
  }, [persistDefaults, getPipeline]);

  // ------------------------------------------------------------------
  // Ephemeral Non-Destructive Lab Session Actions
  // ------------------------------------------------------------------
  const enterSoloGym = useCallback(
    (categoryId: CategoryId) => {
      const next = enterSoloGymSession(sessionRef.current, defaultsRef.current, categoryId);
      commitSession(next);
      getPipeline().flushAllCategories(next.router);
      scheduleNativeAneReconfig();
      if (serviceHealthRef.current?.ok) {
        void serviceBridge.syncRouterConfig({ ...configRef.current, router: next.router });
      }
    },
    [commitSession, getPipeline, scheduleNativeAneReconfig, serviceBridge],
  );

  const enterStackGym = useCallback(
    (stackId: string) => {
      const next = enterStackGymSession(sessionRef.current, defaultsRef.current, stackId, enginesRef.current);
      commitSession(next);
      getPipeline().flushAllCategories(next.router);
      scheduleNativeAneReconfig();
      if (serviceHealthRef.current?.ok) {
        void serviceBridge.syncRouterConfig({ ...configRef.current, router: next.router });
      }
    },
    [commitSession, getPipeline, scheduleNativeAneReconfig, serviceBridge],
  );

  const enterSandbox = useCallback(
    (fromStackId?: string) => {
      const next = enterSandboxSession(
        sessionRef.current,
        defaultsRef.current,
        fromStackId,
        enginesRef.current,
      );
      commitSession(next);
      getPipeline().flushAllCategories(next.router);
      scheduleNativeAneReconfig();
      if (serviceHealthRef.current?.ok) {
        void serviceBridge.syncRouterConfig({ ...configRef.current, router: next.router });
      }
    },
    [commitSession, getPipeline, scheduleNativeAneReconfig, serviceBridge],
  );

  const soloSessionCategory = useCallback(
    (categoryId: CategoryId) => {
      if (sessionRef.current.mode === "consumer") return;
      const next = soloSandboxCategoryPure(sessionRef.current, defaultsRef.current, categoryId);
      commitSession(next);
      getPipeline().flushAllCategories(next.router);
      scheduleNativeAneReconfig();
      if (serviceHealthRef.current?.ok) {
        void serviceBridge.syncRouterConfig({ ...configRef.current, router: next.router });
      }
    },
    [commitSession, getPipeline, scheduleNativeAneReconfig, serviceBridge],
  );

  const clearSessionCategories = useCallback(() => {
    if (sessionRef.current.mode === "consumer") return;
    const next = clearSandboxCategoriesPure(sessionRef.current, defaultsRef.current);
    commitSession(next);
    getPipeline().flushAllCategories(next.router);
    scheduleNativeAneReconfig();
    if (serviceHealthRef.current?.ok) {
      void serviceBridge.syncRouterConfig({ ...configRef.current, router: next.router });
    }
  }, [commitSession, getPipeline, scheduleNativeAneReconfig, serviceBridge]);

  const handoffSandboxToGym = useCallback(() => {
    const next = handoffSandboxToGymSession(sessionRef.current, defaultsRef.current);
    commitSession(next);
    getPipeline().flushAllCategories(next.router);
    scheduleNativeAneReconfig();
    if (serviceHealthRef.current?.ok) {
      void serviceBridge.syncRouterConfig({ ...configRef.current, router: next.router });
    }
  }, [commitSession, getPipeline, scheduleNativeAneReconfig, serviceBridge]);

  const exitLabSession = useCallback(() => {
    const next = createInitialLabSession(defaultsRef.current, enginesRef.current, "consumer");
    commitSession(next);
    getPipeline().flushAllCategories(next.router);
    scheduleNativeAneReconfig();
    if (serviceHealthRef.current?.ok) {
      void serviceBridge.syncRouterConfig({ ...configRef.current, router: next.router });
    }
  }, [commitSession, getPipeline, scheduleNativeAneReconfig, serviceBridge]);

  const switchSessionModel = useCallback(
    (categoryId: CategoryId, modelId: string) => {
      if (sessionRef.current.mode === "consumer") {
        setCategoryDefault(categoryId, modelId);
        return;
      }
      const next = switchSessionModelPure(sessionRef.current, categoryId, modelId);
      commitSession(next);
      getPipeline().flushAndSwitchCategory(categoryId, modelId);
      scheduleNativeAneReconfig();
      if (serviceHealthRef.current?.ok) {
        void serviceBridge.syncRouterConfig({ ...configRef.current, router: next.router });
      } else if (modelId.startsWith("backend:")) {
        // Re-check :8770 immediately in case the user just started `make` in terminal
        void probeServiceRef.current?.({ silent: true });
      }
    },
    [commitSession, getPipeline, scheduleNativeAneReconfig, serviceBridge, setCategoryDefault],
  );

  const toggleSessionCategory = useCallback(
    (categoryId: CategoryId, enabled?: boolean) => {
      if (sessionRef.current.mode === "consumer") return;
      const desired = enabled ?? !Boolean(sessionRef.current.router[categoryId]?.enabled);
      const next = toggleSessionCategoryPure(sessionRef.current, defaultsRef.current, categoryId, desired);
      commitSession(next);
      if (desired) {
        getPipeline().flushAndSwitchCategory(categoryId, next.router[categoryId]?.primaryEngineId ?? "");
      } else {
        getPipeline().flushAndDisableCategory(categoryId);
      }
      scheduleNativeAneReconfig();
      if (serviceHealthRef.current?.ok) {
        void serviceBridge.syncRouterConfig({ ...configRef.current, router: next.router });
      }
    },
    [commitSession, getPipeline, scheduleNativeAneReconfig, serviceBridge],
  );

  const flipSessionGesture = useCallback(
    (actionId: ExperienceActionId, gestureId: GesturePrimitiveId) => {
      if (sessionRef.current.mode === "consumer") {
        setStackGestureBinding(defaultsRef.current.activeConsumerStackId, actionId, gestureId);
        return;
      }
      const next = flipSessionGesturePure(sessionRef.current, defaultsRef.current, actionId, {
        primitiveId: gestureId,
        enabled: true,
      });
      commitSession(next);
    },
    [commitSession, setStackGestureBinding],
  );

  const toggleSessionGesture = useCallback(
    (actionId: ExperienceActionId, enabled: boolean) => {
      if (sessionRef.current.mode === "consumer") {
        setStackGestureEnabled(defaultsRef.current.activeConsumerStackId, actionId, enabled);
        return;
      }
      const next = flipSessionGesturePure(sessionRef.current, defaultsRef.current, actionId, { enabled });
      commitSession(next);
    },
    [commitSession, setStackGestureEnabled],
  );

  const updateSessionModelParams = useCallback(
    (targetId: string, patch: Record<string, unknown>) => {
      if (sessionRef.current.mode === "consumer") {
        setDefaultModelParams(targetId, patch);
        return;
      }
      const next = updateSessionModelParamsPure(sessionRef.current, targetId, patch);
      commitSession(next);
      for (const [cat, slot] of Object.entries(next.router)) {
        if (slot?.enabled && (cat === targetId || slot.primaryEngineId === targetId)) {
          getPipeline().flushCategoryForConfigChange(cat);
        }
      }
      scheduleNativeAneReconfig();
    },
    [commitSession, setDefaultModelParams, getPipeline, scheduleNativeAneReconfig],
  );

  const updateSessionActionShapers = useCallback(
    (patch: Partial<ActionShapersConfig>) => {
      if (sessionRef.current.mode === "consumer") {
        setDefaultStackActionShapers(defaultsRef.current.activeConsumerStackId, patch);
        return;
      }
      const next = updateSessionActionShapersPure(sessionRef.current, patch);
      commitSession(next);
    },
    [commitSession, setDefaultStackActionShapers],
  );

  const applyServingPreset = useCallback(
    (
      categoryId: CategoryId,
      modelId: string,
      preset: ServingQualityPreset,
      scope: "session" | "defaults" = "session",
    ) => {
      const patch = buildServingPresetPatch(categoryId, modelId, preset);
      if (Object.keys(patch).length === 0) return;
      if (scope === "defaults" || sessionRef.current.mode === "consumer") {
        setDefaultModelParams(modelId, patch);
      } else {
        updateSessionModelParams(modelId, patch);
      }
    },
    [setDefaultModelParams, updateSessionModelParams],
  );

  const revertSession = useCallback(() => {
    const cur = sessionRef.current;
    const next =
      cur.mode === "gym-solo" && cur.soloCategoryId
        ? enterSoloGymSession(cur, defaultsRef.current, cur.soloCategoryId)
        : cur.activeStackId
          ? enterStackGymSession(cur, defaultsRef.current, cur.activeStackId, enginesRef.current)
          : enterSandboxSession(createInitialLabSession(defaultsRef.current, enginesRef.current, "consumer"), defaultsRef.current);
    commitSession(next);
    getPipeline().flushAllCategories(next.router);
    scheduleNativeAneReconfig();
  }, [commitSession, getPipeline, scheduleNativeAneReconfig]);

  const saveSessionAsCategoryDefault = useCallback(
    (categoryId: CategoryId) => {
      const cur = sessionRef.current;
      const modelId = cur.router[categoryId]?.primaryEngineId;
      if (!modelId) return;
      const tunedParams = cur.calibration.modelParams?.[modelId];
      const liveShapers = cur.calibration.actionShapers;
      persistDefaults((prev) => {
        let next = setCategoryDefaultPure(prev, categoryId, modelId);
        if (tunedParams && Object.keys(tunedParams).length > 0) {
          next = setModelParamsPure(next, modelId, tunedParams);
        }
        if (liveShapers) {
          next = setStackActionShapersPure(next, next.activeConsumerStackId, liveShapers);
        }
        return next;
      });
      getPipeline().flushAndSwitchCategory(categoryId, modelId);
      scheduleNativeAneReconfig();
    },
    [persistDefaults, getPipeline, scheduleNativeAneReconfig],
  );

  const saveSessionToStack = useCallback(
    (targetStackId?: string, newStackName?: string): StackedSituationDefault => {
      const cur = sessionRef.current;
      const curDefs = defaultsRef.current;
      const categories = getActiveSessionCategories(cur);
      const selectedModels: Partial<Record<CategoryId, string>> = {};
      for (const cat of categories) {
        if (cur.router[cat]?.primaryEngineId) selectedModels[cat] = cur.router[cat]!.primaryEngineId;
      }

      if (newStackName?.trim()) {
        let created!: StackedSituationDefault;
        persistDefaults((prev) => {
          const res = saveSessionAsNewStack(prev, {
            name: newStackName.trim(),
            categories: categories.length > 0 ? categories : ["hands"],
            selectedModels,
            actionBindings: cur.actionBindings,
            interactionConfig: cur.interactionConfig,
            calibrationOverrides: cur.calibration,
            modelParamOverrides: cur.calibration.modelParams,
            actionShapers: cur.calibration.actionShapers,
          });
          created = res.created;
          return res.nextState;
        });
        return created;
      }

      const stackId = targetStackId ?? cur.activeStackId ?? curDefs.activeConsumerStackId;
      const nextState = persistDefaults((prev) =>
        updateStackFromSession(prev, stackId, {
          categories: categories.length > 0 ? categories : ["hands"],
          selectedModels,
          actionBindings: cur.actionBindings,
          interactionConfig: cur.interactionConfig,
          calibrationOverrides: cur.calibration,
          modelParamOverrides: cur.calibration.modelParams,
          actionShapers: cur.calibration.actionShapers,
        }),
      );
      return nextState.stacks.find((s) => s.id === stackId) ?? nextState.stacks[0];
    },
    [persistDefaults],
  );

  const registerCustomModel = useCallback(
    async (payload: {
      category?: { id: CategoryId; name: string; group?: ModalityGroupId; tagline?: string };
      model: { id: string; modality: CategoryId; label: string; shortLabel?: string; runtimeTag?: string; notes?: string };
    }) => {
      const updatedEngines = await serviceBridge.registerCustomModel({
        ...payload,
        serviceOnline: Boolean(serviceHealthRef.current?.ok),
      });
      if (updatedEngines) setBackendEngines(updatedEngines);
    },
    [serviceBridge],
  );

  // ------------------------------------------------------------------
  // Service Probe, Local Router Lifecycle & Hardware Actions
  // ------------------------------------------------------------------
  const probeService = useCallback(
    async (opts?: { silent?: boolean }): Promise<TrackerServiceHealth | null> => {
      const monitor = connectionMonitorRef.current;
      if (monitor) {
        const res = await monitor.probe({ silent: opts?.silent, clearUserStop: true });
        return res.health;
      }
      const res = await serviceBridge.probe(opts);
      setBridgeLocalSupported(res.localSupported);
      serviceHealthRef.current = res.health;
      setServiceHealth(res.health);
      const nextState: ServiceConnectionState = res.health?.ok ? "online" : "offline";
      serviceStateRef.current = nextState;
      setServiceState(nextState);
      if (res.health?.ok) {
        setBackendEngines(res.engines);
        setBackendModels(res.models);
      }
      return res.health;
    },
    [serviceBridge],
  );

  useEffect(() => {
    probeServiceRef.current = probeService;
  }, [probeService]);

  const retryCategoryModel = useCallback(
    async (categoryId: CategoryId, modelId: string): Promise<void> => {
      if (modelId.startsWith("backend:")) {
        const health = await probeService({ silent: false });
        if (health?.ok) {
          getPipeline().handleServiceStateTransition("online");
        }
      }
      switchSessionModel(categoryId, modelId);
    },
    [getPipeline, probeService, switchSessionModel],
  );

  // Unified single-flight `:8770` connection state machine + transport telemetry wiring
  useEffect(() => {
    const monitor = new ServiceConnectionMonitor(serviceBridge, {
      shouldPollWhileOffline: () =>
        runningRef.current &&
        (configRef.current.sourceKind === "blackmagic" ||
          configRef.current.sourceKind === "native-ane" ||
          configRef.current.sourceKind === "backend-stream" ||
          Object.values(configRef.current.router).some((slot) =>
            Boolean(slot?.enabled && slot.primaryEngineId.startsWith("backend:")),
          )),
      onChange: (snap, prevState) => {
        serviceStateRef.current = snap.state;
        setServiceState(snap.state);
        serviceHealthRef.current = snap.health;
        setServiceHealth(snap.health);
        setBridgeLocalSupported(snap.localSupported);
        if (snap.health?.ok) {
          setBackendEngines(snap.engines);
          setBackendModels(snap.models);
        } else if (snap.state === "offline" && snap.engines.length === 0) {
          setBackendEngines([]);
        }
        if (snap.state !== prevState) {
          getPipeline().handleServiceStateTransition(snap.state);
          if (runningRef.current && configRef.current.sourceKind === "blackmagic") {
            if (snap.state === "reconnecting") {
              prevBmLiveRef.current = false;
              setSourceLabel("Blackmagic · Reconnecting…");
            } else if (snap.state === "offline") {
              prevBmLiveRef.current = false;
              setBlackmagicDoctor(null);
              setSourceLabel("Blackmagic · Offline");
            }
          }
        }
      },
      onRecovered: () => {
        getPipeline().handleServiceStateTransition("online");
        void serviceBridge.syncRouterConfig(configRef.current);
        scheduleNativeAneReconfig();
        if (runningRef.current && configRef.current.sourceKind === "blackmagic") {
          void serviceClient.setBlackmagicActive(true).catch(() => {});
          setMjpegNonce(Date.now());
        }
      },
    });
    connectionMonitorRef.current = monitor;
    serviceClient.setTransportEventListener((ev) => {
      if (!ev.ok && ev.kind === "unreachable") {
        monitor.reportUnreachable();
      }
    });

    void monitor.probe({ silent: true });

    const onPageActive = () => monitor.notifyPageActive();
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onPageActive);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onPageActive);
    }

    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onPageActive);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onPageActive);
      }
      serviceClient.setTransportEventListener(null);
      monitor.dispose();
      if (connectionMonitorRef.current === monitor) {
        connectionMonitorRef.current = null;
      }
    };
  }, [getPipeline, scheduleNativeAneReconfig, serviceBridge, serviceClient]);

  // Seed local project record immediately on mount (offline-first fallback)
  useEffect(() => {
    if (!project) return;
    const pid = project.id.trim().toLowerCase();
    const existing = getClientProjects().find((p) => p.id === pid) ?? null;
    const resolvedUrl =
      project.url ??
      (typeof window !== "undefined"
        ? project.launchPath
          ? `${window.location.origin}${project.launchPath.startsWith("/") ? project.launchPath : `/${project.launchPath}`}`
          : `${window.location.origin}${window.location.pathname}`
        : undefined);
    const merged = manifestToProjectRecord({ ...project, url: resolvedUrl }, existing);
    upsertStoredProject(merged);
  }, [project]);

  // Unified Control-Plane Sync (`:8771/?channel=control` WS + `/api/events` SSE fallback)
  // Stays open whenever `:8770` is online — works in ALL camera modes including browser webcam!
  useEffect(() => {
    if (serviceState !== "online") {
      setControlTransport("none");
      return;
    }
    let cancelled = false;

    const resolvedUrl =
      project?.url ??
      (typeof window !== "undefined"
        ? project?.launchPath
          ? `${window.location.origin}${project.launchPath.startsWith("/") ? project.launchPath : `/${project.launchPath}`}`
          : `${window.location.origin}${window.location.pathname}`
        : undefined);

    const applyBlackmagicPush = (
      h: TrackerServiceHealth | undefined,
      d: TrackerBlackmagicDoctor | undefined,
    ) => {
      if (cancelled || !mountedRef.current) return;
      const nextHealth = h ?? serviceHealthRef.current;
      const isLiveNow = Boolean(nextHealth?.ok && (nextHealth.cameraLive || d?.live));
      if (
        (nextHealth?.bootId && prevBmBootIdRef.current && nextHealth.bootId !== prevBmBootIdRef.current) ||
        (isLiveNow && !prevBmLiveRef.current)
      ) {
        setMjpegNonce(Date.now());
      }
      if (nextHealth?.bootId) prevBmBootIdRef.current = nextHealth.bootId;
      prevBmLiveRef.current = isLiveNow;
      if (h) {
        serviceHealthRef.current = h;
        setServiceHealth(h);
      }
      if (d) {
        setBlackmagicDoctor(d);
      }
      if (configRef.current.sourceKind === "blackmagic") {
        setSourceLabel(deriveBlackmagicSourceLabel(nextHealth, d ?? null));
      }
    };

    const hydrateAndRegister = async () => {
      try {
        if (project) {
          const res = await serviceClient.registerProject({
            ...project,
            url: resolvedUrl,
          });
          if (cancelled) return;
          if (res.ok) {
            if (res.defaults) applyRemoteDefaults(res.defaults);
            if (Array.isArray(res.projects)) applyRemoteProjects(res.projects);
            else if (res.project) upsertStoredProject(res.project);
          }
        } else {
          const res = await serviceClient.listProjects();
          if (cancelled) return;
          if (res.ok) {
            if (res.defaults) applyRemoteDefaults(res.defaults);
            if (Array.isArray(res.projects)) applyRemoteProjects(res.projects);
          }
        }
      } catch {
        // silent offline resilience
      }
    };

    void hydrateAndRegister();

    const controlClient = new HubControlClient(serviceClient, {
      onTransportChange: (next) => {
        if (!cancelled && mountedRef.current) {
          setControlTransport(next);
        }
      },
      onDisconnect: () => {
        if (!cancelled) {
          connectionMonitorRef.current?.reportUnreachable();
        }
      },
      onEvent: (ev: HubControlEvent) => {
        if (cancelled) return;
        switch (ev.type) {
          case "hub.snapshot":
            if (ev.health || ev.doctor) applyBlackmagicPush(ev.health, ev.doctor);
            if (Array.isArray(ev.engines)) setBackendEngines(ev.engines);
            if (Array.isArray(ev.models)) setBackendModels(ev.models);
            if (ev.defaults) applyRemoteDefaults(ev.defaults);
            if (Array.isArray(ev.projects)) applyRemoteProjects(ev.projects);
            break;
          case "hub.blackmagic":
            applyBlackmagicPush(ev.health, ev.doctor);
            break;
          case "defaults_updated":
            void serviceClient
              .getDefaults()
              .then((res) => {
                if (!cancelled && res.ok && res.defaults) applyRemoteDefaults(res.defaults);
              })
              .catch(() => {});
            break;
          case "projects_updated":
            void serviceClient
              .listProjects()
              .then((res) => {
                if (!cancelled && res.ok && Array.isArray(res.projects)) {
                  applyRemoteProjects(res.projects);
                }
              })
              .catch(() => {});
            break;
          case "models_updated":
          case "router_updated":
            void probeServiceRef.current?.({ silent: true });
            break;
        }
      },
    });
    const curHealth = serviceHealthRef.current;
    const controlWsSupported = curHealth
      ? Boolean(curHealth.controlWsChannel === "control" || curHealth.ws?.controlChannel === "control")
      : undefined;
    controlClient.connect({
      wsPort: curHealth?.wsPort ?? null,
      controlWsSupported,
    });

    const heartbeatTimer =
      project && typeof window !== "undefined"
        ? window.setInterval(() => {
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            void serviceClient.heartbeatProject(project.id, resolvedUrl).catch(() => {});
          }, 25_000)
        : null;

    return () => {
      cancelled = true;
      controlClient.disconnect();
      setControlTransport("none");
      if (heartbeatTimer !== null && typeof window !== "undefined") {
        window.clearInterval(heartbeatTimer);
      }
    };
  }, [serviceState, project, serviceClient, applyRemoteDefaults, applyRemoteProjects]);

  const startLocalServiceAndProbe = useCallback(async (): Promise<TrackerServiceHealth | null> => {
    setBridgeStarting(true);
    setError(null);
    setBlackmagicError(null);
    try {
      const monitor = connectionMonitorRef.current;
      if (monitor) {
        const res = await monitor.startAndConnect();
        if (!res.ok && res.error) {
          setError(res.error);
          setBlackmagicError(res.error);
        }
        const snap = monitor.getSnapshot();
        if (snap.health?.ok) {
          getPipeline().handleServiceStateTransition("online");
          return snap.health;
        }
        return null;
      }
      const startRes = await serviceBridge.startLocalService();
      if (!startRes.ok && startRes.error) {
        setError(startRes.error);
        setBlackmagicError(startRes.error);
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        await new Promise((r) => setTimeout(r, attempt === 0 ? 450 : 400));
        const health = await probeService({ silent: attempt < 7 });
        if (health?.ok) {
          getPipeline().handleServiceStateTransition("online");
          return health;
        }
      }
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not start local service";
      setError(msg);
      setBlackmagicError(msg);
      return null;
    } finally {
      setBridgeStarting(false);
    }
  }, [getPipeline, probeService, serviceBridge]);

  const startLocalService = useCallback(async () => {
    await startLocalServiceAndProbe();
  }, [startLocalServiceAndProbe]);

  const stopLocalService = useCallback(async () => {
    setBridgeStarting(true);
    try {
      getPipeline().disconnectSse();
      const monitor = connectionMonitorRef.current;
      if (monitor) {
        await monitor.stopAndMarkOffline();
      } else {
        await serviceBridge.stopLocalService();
        serviceHealthRef.current = null;
        setServiceHealth(null);
        serviceStateRef.current = "offline";
        setServiceState("offline");
        setBackendEngines([]);
      }
      setBlackmagicDoctor(null);
    } finally {
      setBridgeStarting(false);
    }
  }, [getPipeline, serviceBridge]);

  const blackmagicLive = Boolean(
    serviceState === "online" &&
      serviceHealth?.ok &&
      (serviceHealth.cameraLive || blackmagicDoctor?.live),
  );

  const refreshBlackmagicStream = useCallback(() => {
    const now = Date.now();
    const elapsed = now - lastMjpegRefreshRef.current;
    if (elapsed >= 1800) {
      if (mjpegRetryTimerRef.current !== null) {
        clearTimeout(mjpegRetryTimerRef.current);
        mjpegRetryTimerRef.current = null;
      }
      lastMjpegRefreshRef.current = now;
      setMjpegNonce(now);
      return;
    }
    if (mjpegRetryTimerRef.current === null) {
      mjpegRetryTimerRef.current = setTimeout(() => {
        mjpegRetryTimerRef.current = null;
        if (!mountedRef.current) return;
        const ts = Date.now();
        lastMjpegRefreshRef.current = ts;
        setMjpegNonce(ts);
      }, Math.max(400, 1850 - elapsed));
    }
  }, []);

  // Poll Blackmagic health & doctor continuously whenever Blackmagic source is active so
  // discovery progress, 1-Time QR requirements, live transitions, and cadence stay accurate.
  // Also re-polls immediately on tab focus / visibility return (e.g. right after iPhone QR import).
  useEffect(() => {
    if (!running || config.sourceKind !== "blackmagic" || serviceState !== "online") return;
    let active = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveFailures = 0;

    const poll = async () => {
      if (!active || inFlight) return;
      inFlight = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      let isLiveNow = false;
      try {
        const [h, d] = await Promise.all([
          serviceClient.health(),
          serviceClient.doctor(false).catch(() => null),
        ]);
        if (!active || !mountedRef.current) return;
        consecutiveFailures = 0;
        isLiveNow = Boolean(h.ok && (h.cameraLive || d?.live));
        if (
          (h.bootId && prevBmBootIdRef.current && h.bootId !== prevBmBootIdRef.current) ||
          (isLiveNow && !prevBmLiveRef.current)
        ) {
          setMjpegNonce(Date.now());
        }
        prevBmBootIdRef.current = h.bootId;
        prevBmLiveRef.current = isLiveNow;
        serviceHealthRef.current = h;
        setServiceHealth(h);
        if (d) setBlackmagicDoctor(d);
        if (configRef.current.sourceKind === "blackmagic") {
          setSourceLabel(deriveBlackmagicSourceLabel(h, d));
        }
      } catch (err) {
        if (!active || !mountedRef.current) return;
        if (isTransportUnreachableError(err)) {
          prevBmLiveRef.current = false;
          connectionMonitorRef.current?.reportUnreachable();
          return;
        }
        consecutiveFailures += 1;
        if (consecutiveFailures >= 3) {
          prevBmLiveRef.current = false;
          setBlackmagicDoctor(null);
          if (configRef.current.sourceKind === "blackmagic") {
            setSourceLabel("Blackmagic · Offline");
          }
          connectionMonitorRef.current?.reportUnreachable();
          return;
        }
      } finally {
        inFlight = false;
      }
      if (active && controlTransport !== "ws") {
        timer = setTimeout(poll, isLiveNow ? 3000 : 1500);
      }
    };

    const onWake = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void poll();
    };
    if (typeof window !== "undefined") window.addEventListener("focus", onWake);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onWake);

    void poll();
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      if (typeof window !== "undefined") window.removeEventListener("focus", onWake);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onWake);
    };
  }, [running, config.sourceKind, serviceState, controlTransport, serviceClient]);

  // Attach/detach headless MJPEG inference image ONLY while Blackmagic video is actually live.
  // Avoids opening dead sockets that time out during iPhone discovery & uses `&role=infer`
  // so Chrome never cache-coalesces it against the visible `&role=view` <img>.
  useEffect(() => {
    const p = getPipeline();
    if (!running || config.sourceKind !== "blackmagic" || !blackmagicLive || typeof Image === "undefined") {
      if (p.headlessImg) {
        p.headlessImg.onerror = null;
        p.headlessImg.src = "";
        p.headlessImg = null;
      }
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onerror = () => {
      refreshBlackmagicStream();
    };
    img.src = serviceClient.videoStreamUrl(mjpegNonce, "infer");
    p.headlessImg = img;
    return () => {
      img.onerror = null;
      img.src = "";
      if (p.headlessImg === img) {
        p.headlessImg = null;
      }
    };
  }, [running, config.sourceKind, blackmagicLive, mjpegNonce, getPipeline, serviceClient, refreshBlackmagicStream]);

  const connectBlackmagic = useCallback(async () => {
    setBlackmagicBusy(true);
    setBlackmagicError(null);
    setBlackmagicNote(null);
    try {
      let health = serviceHealthRef.current?.ok ? serviceHealthRef.current : await probeService();
      if (!health?.ok) {
        const snap = connectionMonitorRef.current?.getSnapshot();
        if (snap?.localSupported) {
          health = await startLocalServiceAndProbe();
        }
      }
      if (!health?.ok) {
        setBlackmagicError("Local Router (:8770) is offline. Run `make` or click Start Router.");
        return;
      }
      await serviceClient.setBlackmagicActive(true).catch(() => {});
      const disc = await serviceClient.discoverPhone();
      if (!mountedRef.current) return;
      if (disc.doctor) setBlackmagicDoctor(disc.doctor);
      const freshHealth = await serviceClient.health().catch(() => health);
      if (!mountedRef.current) return;
      if (freshHealth?.ok) {
        serviceHealthRef.current = freshHealth;
        setServiceHealth(freshHealth);
        setSourceLabel(deriveBlackmagicSourceLabel(freshHealth, disc.doctor ?? null));
        if (freshHealth.cameraLive || disc.doctor?.live) {
          setMjpegNonce(Date.now());
        }
      }
      if (disc.doctor?.needsSettings) {
        setBlackmagicNote("Scan the 1-time QR code below to add Tracker SRT on your iPhone.");
      } else if (disc.phone?.reachable) {
        setBlackmagicNote(
          `Connected to ${disc.phone.model || disc.phone.name || "iPhone"} — starting SRT video…`,
        );
      } else if (disc.phone?.discoveryIssue || disc.phone?.error) {
        setBlackmagicError(disc.phone.discoveryIssue || disc.phone.error || null);
      }
    } catch (err) {
      if (mountedRef.current) {
        setBlackmagicError(err instanceof Error ? err.message : "Could not connect Blackmagic Camera");
      }
    } finally {
      if (mountedRef.current) setBlackmagicBusy(false);
    }
  }, [probeService, serviceClient, startLocalServiceAndProbe]);

  const restartBlackmagic = useCallback(
    async (resetPhoneStream = true) => {
      setBlackmagicBusy(true);
      setBlackmagicError(null);
      setBlackmagicNote(null);
      try {
        const res = await serviceClient.restartCamera(resetPhoneStream);
        if (!mountedRef.current) return;
        if (res.doctor) setBlackmagicDoctor(res.doctor);
        setMjpegNonce(Date.now());
        setBlackmagicNote(
          resetPhoneStream ? "Restarted Blackmagic SRT stream" : "Reconnected SRT listener",
        );
      } catch (err) {
        if (mountedRef.current) {
          setBlackmagicError(err instanceof Error ? err.message : "Restart failed");
        }
      } finally {
        if (mountedRef.current) setBlackmagicBusy(false);
      }
    },
    [serviceClient],
  );

  const setBlackmagicPhoneHostAction = useCallback(
    async (host: string) => {
      setBlackmagicBusy(true);
      setBlackmagicError(null);
      setBlackmagicNote(null);
      try {
        const res = await serviceClient.setPhoneHost(host);
        if (!mountedRef.current) return;
        if (res.doctor) setBlackmagicDoctor(res.doctor);
        const freshHealth = await serviceClient.health().catch(() => null);
        if (freshHealth?.ok && mountedRef.current) {
          serviceHealthRef.current = freshHealth;
          setServiceHealth(freshHealth);
          setSourceLabel(deriveBlackmagicSourceLabel(freshHealth, res.doctor ?? null));
        }
        if (host.trim() && !res.phone?.reachable) {
          setBlackmagicError(
            res.phone?.error || `Could not reach Blackmagic Camera at ${host.trim()}.`,
          );
        } else if (host.trim() && res.phone?.reachable) {
          setBlackmagicNote(`Pinned iPhone at ${host.trim()} — starting SRT stream…`);
        } else {
          setBlackmagicNote("Cleared pinned IP — auto-discovery enabled.");
        }
      } catch (err) {
        if (mountedRef.current) {
          setBlackmagicError(err instanceof Error ? err.message : "Failed to connect to IP");
        }
      } finally {
        if (mountedRef.current) setBlackmagicBusy(false);
      }
    },
    [serviceClient],
  );

  const applyBlackmagicProjectorPreset = useCallback(async () => {
    setBlackmagicBusy(true);
    setBlackmagicError(null);
    setBlackmagicNote(null);
    try {
      const res = await serviceClient.applyProjectorCameraPreset({
        shutterDenom: 120,
        iso: 1600,
        wbKelvin: 5000,
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setBlackmagicNote("Locked crisp motion shutter (1/120s · ISO 1600 · 5000K).");
      } else {
        setBlackmagicError(res.error || "Could not lock camera exposure.");
      }
    } catch (err) {
      if (mountedRef.current) {
        setBlackmagicError(err instanceof Error ? err.message : "Could not apply camera preset.");
      }
    } finally {
      if (mountedRef.current) setBlackmagicBusy(false);
    }
  }, [serviceClient]);

  const actBlackmagicPhone = useCallback(
    async (action: string, value?: string | number) => {
      setBlackmagicBusy(true);
      setBlackmagicError(null);
      setBlackmagicNote(null);
      try {
        const res = await serviceClient.actPhone(action, value);
        if (!mountedRef.current) return;
        if (res.doctor) setBlackmagicDoctor(res.doctor);
        if (res.phone && serviceHealthRef.current) {
          const updated = { ...serviceHealthRef.current, phone: res.phone };
          serviceHealthRef.current = updated;
          setServiceHealth(updated);
        }
        if (res.ok) {
          if (action === "lens" && value !== undefined) {
            setBlackmagicNote(`Switched iPhone lens to ${value}mm.`);
          } else if (action === "lock-tracking") {
            setBlackmagicNote("Locked crisp 1/120s motion shutter (ISO 1600 · 5000K).");
          } else if (action === "auto") {
            setBlackmagicNote("Restored Auto exposure & continuous autofocus.");
          } else if (action === "focus-once") {
            setBlackmagicNote("Triggered one-shot autofocus.");
          } else {
            setBlackmagicNote("Updated Blackmagic Camera settings.");
          }
        } else {
          setBlackmagicError(res.error || res.phone?.error || "Could not update camera control.");
        }
      } catch (err) {
        if (mountedRef.current) {
          setBlackmagicError(err instanceof Error ? err.message : "Camera control failed.");
        }
      } finally {
        if (mountedRef.current) setBlackmagicBusy(false);
      }
    },
    [serviceClient],
  );

  // ------------------------------------------------------------------
  // Media Sources & Start / Stop
  // ------------------------------------------------------------------
  const attachHeadlessStream = useCallback(
    (stream: MediaStream | null) => {
      videoStreamRef.current = stream;
      setVideoStream(stream);
      if (typeof document === "undefined") return;
      const p = getPipeline();
      if (stream) {
        if (!p.headlessVideo) {
          const vid = document.createElement("video");
          vid.muted = true;
          vid.playsInline = true;
          vid.autoplay = true;
          p.headlessVideo = vid;
        }
        p.headlessVideo.srcObject = stream;
        void p.headlessVideo.play().catch(() => {});
      } else if (p.headlessVideo) {
        p.headlessVideo.srcObject = null;
      }
    },
    [getPipeline],
  );

  const pauseRecordedVideo = useCallback(() => {
    try {
      getPipeline().recordedVideoEl?.pause();
    } catch {
      // ignore
    }
  }, [getPipeline]);

  const stop = useCallback(() => {
    startSeqRef.current += 1;
    abcBenchmarkAbortRef.current = true;
    setAbcBenchmarkRunning(false);
    setAbcBenchmarkStage(null);
    setAbcBenchmarkPhase(null);
    runningRef.current = false;
    setRunning(false);
    getPipeline().stopLoop();
    getPipeline().disconnectSse();
    if (configRef.current.sourceKind === "native-ane" && serviceHealthRef.current?.ok) {
      void serviceClient.stopNativeCamera().catch(() => {});
    }
    if (configRef.current.sourceKind === "blackmagic" && serviceHealthRef.current?.ok) {
      void serviceClient.setBlackmagicActive(false).catch(() => {});
    }
    stopMediaStream(videoStreamRef.current);
    attachHeadlessStream(null);
    pauseRecordedVideo();
    setPreviewSource(null);
    phoneQrReceiverRef.current?.stop(false);
    const p = getPipeline();
    if (p.headlessImg) {
      p.headlessImg.src = "";
      p.headlessImg = null;
    }
    getPipeline().replayingClip = false;
    setReplayingClip(false);
    getPipeline().recordingClip = false;
    setRecordingClip(false);
    setSourceLabel(null);
    setRecordedPhaseLabel(null);
    getPipeline().flushAllCategories();
    if (nativeAneTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(nativeAneTimerRef.current);
      nativeAneTimerRef.current = null;
    }
    nativeAneSigRef.current = "";
    getPipeline().audioVad?.stop();
    setAudioVadActive(false);
    channel.reset();
    setSummary(EMPTY_TELEMETRY_SUMMARY);
  }, [attachHeadlessStream, channel, pauseRecordedVideo, getPipeline, serviceClient]);

  const start = useCallback(
    async (overrideSource?: TrackerSourceKind) => {
      const mySeq = ++startSeqRef.current;
      const targetSource = overrideSource ?? configRef.current.sourceKind;
      if (overrideSource && overrideSource !== configRef.current.sourceKind) {
        persistStoredConfig((prev) => ({ ...prev, sourceKind: overrideSource }));
      }
      setError(null);
      getPipeline().stopLoop();

      const router = await getPipeline().ensureBrowserRouterLoaded();
      if (mySeq !== startSeqRef.current) return;
      setBrowserRuntimeStatuses(router.getRuntimeStatuses());

      if (targetSource !== "native-ane" && serviceHealthRef.current?.nativeCamera?.active) {
        void serviceClient.stopNativeCamera().catch(() => {});
      }
      if (targetSource !== "blackmagic" && serviceHealthRef.current?.ok && serviceHealthRef.current?.blackmagicActive) {
        void serviceClient.setBlackmagicActive(false).catch(() => {});
      }

      if (targetSource === "native-ane") {
        stopMediaStream(videoStreamRef.current);
        attachHeadlessStream(null);
        pauseRecordedVideo();
        setPreviewSource(null);
        phoneQrReceiverRef.current?.stop(false);
        const h = await probeService();
        if (mySeq !== startSeqRef.current) return;
        if (!h?.ok) {
          runningRef.current = false;
          setRunning(false);
          setSourceLabel(null);
          setError("Local Spatial Router (:8770) is offline. Run `make` to enable Native 60fps ANE.");
          return;
        }
        const { tasks } = extractNativeAneCameraTasks(configRef.current);
        const activeTasks = tasks.length > 0 ? tasks : ["hands"];
        const sigPart = [...requestedSignalsRef.current].sort().join(",");
        nativeAneSigRef.current = `${activeTasks.join(",")}|${configRef.current.calibration.mirrorX ? "m1" : "m0"}|${sigPart}`;
        try {
          const camRes = await serviceClient.startNativeCamera({
            tasks: activeTasks,
            mirrorX: configRef.current.calibration.mirrorX,
            requestedSignals: [...requestedSignalsRef.current],
          });
          if (mySeq !== startSeqRef.current) {
            void serviceClient.stopNativeCamera().catch(() => {});
            return;
          }
          if (!camRes.ok) throw new Error(camRes.error || "Could not start Native ANE camera.");
          setMjpegNonce(Date.now());
          getPipeline().connectSse();
          setSourceLabel(`Native ANE 60fps · ${camRes.deviceName || "Mac Camera"}`);
          runningRef.current = true;
          setRunning(true);
          getPipeline().startLoop();
        } catch (err) {
          nativeAneSigRef.current = "";
          if (mySeq === startSeqRef.current) {
            runningRef.current = false;
            setRunning(false);
            setSourceLabel(null);
            setError(err instanceof Error ? err.message : "Native ANE camera permission denied.");
          }
        }
        return;
      }

      if (targetSource === "synthetic") {
        stopMediaStream(videoStreamRef.current);
        attachHeadlessStream(null);
        pauseRecordedVideo();
        setPreviewSource(null);
        phoneQrReceiverRef.current?.stop(false);
        const gen = await getPipeline().ensureSyntheticLoaded();
        if (mySeq !== startSeqRef.current) return;
        gen.reset();
        setSourceLabel("Synthetic Multi-Modality Signal");
        runningRef.current = true;
        setRunning(true);
        getPipeline().startLoop();
        return;
      }

      if (targetSource === "recorded-video") {
        stopMediaStream(videoStreamRef.current);
        attachHeadlessStream(null);
        phoneQrReceiverRef.current?.stop(false);
        const scenId = getPipeline().recordedScenario;
        const isFileClip = scenId === "uploaded" || scenId === "captured";
        const clipUrl = scenId === "uploaded" ? uploadedVideoUrlRef.current : capturedVideoUrlRef.current;
        if (isFileClip && clipUrl && typeof document !== "undefined") {
          pauseRecordedVideo();
          const vid = document.createElement("video");
          vid.muted = true;
          vid.playsInline = true;
          vid.loop = getPipeline().playbackLoop;
          vid.playbackRate = getPipeline().playbackSpeed;
          vid.src = clipUrl;
          getPipeline().recordedVideoEl = vid;
          setPreviewSource(vid);
          getPipeline().playbackPlaying = true;
          setPlaybackPlayingState(true);
          await vid.play().catch(() => {});
          if (mySeq !== startSeqRef.current) return;
          setSourceLabel(scenId === "uploaded" ? `Real Clip · ${uploadedVideoName ?? "Uploaded"}` : "Real Webcam Clip (6s)");
        } else {
          pauseRecordedVideo();
          if (isFileClip) {
            getPipeline().recordedScenario = "viewport-navigation";
            setRecordedScenario("viewport-navigation");
          }
          if (!getPipeline().recordedCanvas && typeof document !== "undefined") {
            getPipeline().recordedCanvas = document.createElement("canvas");
          }
          const meta = BUILTIN_RECORDED_SCENARIOS.find((s) => s.id === getPipeline().recordedScenario) ?? BUILTIN_RECORDED_SCENARIOS[0];
          getPipeline().playbackDurationSec = meta.durationSec;
          setPlaybackDurationSec(meta.durationSec);
          getPipeline().playbackPlaying = true;
          setPlaybackPlayingState(true);
          setPreviewSource(getPipeline().recordedCanvas);
          setSourceLabel(`Demo Clip · ${meta.title}`);
        }
        runningRef.current = true;
        setRunning(true);
        getPipeline().startLoop();
        return;
      }

      if (targetSource === "webcam") {
        stopMediaStream(videoStreamRef.current);
        attachHeadlessStream(null);
        pauseRecordedVideo();
        setPreviewSource(null);
        phoneQrReceiverRef.current?.stop(false);
        try {
          const res = await startWebcamStream(selectedWebcamId || undefined);
          if (mySeq !== startSeqRef.current) {
            stopMediaStream(res.stream);
            return;
          }
          attachHeadlessStream(res.stream);
          setWebcamDevices(res.devices);
          setSelectedWebcamId(res.deviceId);
          setSourceLabel(res.label);
          runningRef.current = true;
          setRunning(true);
          getPipeline().startLoop();
        } catch (err) {
          if (mySeq === startSeqRef.current) {
            runningRef.current = false;
            setRunning(false);
            setSourceLabel(null);
            setError(err instanceof Error ? err.message : "Camera permission denied or unavailable.");
          }
        }
        return;
      }

      if (targetSource === "phone-qr") {
        stopMediaStream(videoStreamRef.current);
        attachHeadlessStream(null);
        pauseRecordedVideo();
        setPreviewSource(null);
        if (!phoneQrReceiverRef.current) {
          phoneQrReceiverRef.current = new TrackerPhoneQrReceiver(signalingUrl, phoneJoinPath, (snap) => {
            setPhoneQr(snap);
            if (snap.stream && snap.stream !== videoStreamRef.current) {
              attachHeadlessStream(snap.stream);
              setSourceLabel(snap.label || "Phone Camera QR");
            } else if (!snap.stream && videoStreamRef.current) {
              attachHeadlessStream(null);
            }
            if (snap.error) setError(snap.error);
          });
        }
        await phoneQrReceiverRef.current.start(false);
        if (mySeq !== startSeqRef.current) {
          phoneQrReceiverRef.current?.stop(false);
          return;
        }
        setSourceLabel("Phone Camera QR");
        runningRef.current = true;
        setRunning(true);
        getPipeline().startLoop();
        return;
      }

      if (targetSource === "blackmagic") {
        stopMediaStream(videoStreamRef.current);
        attachHeadlessStream(null);
        pauseRecordedVideo();
        setPreviewSource(null);
        phoneQrReceiverRef.current?.stop(false);
        getPipeline().disconnectSse();
        setBlackmagicError(null);
        setBlackmagicNote(null);
        runningRef.current = true;
        setRunning(true);
        setSourceLabel("Blackmagic · Connecting…");
        getPipeline().startLoop();

        let h = await probeService();
        if (mySeq !== startSeqRef.current) return;
        if (!h?.ok) {
          const snap = connectionMonitorRef.current?.getSnapshot();
          if (snap?.localSupported) {
            h = await startLocalServiceAndProbe();
            if (mySeq !== startSeqRef.current) return;
          }
        }
        if (!h?.ok) {
          setSourceLabel("Blackmagic · Offline");
          return;
        }
        setSourceLabel(deriveBlackmagicSourceLabel(h, null));
        void serviceClient.setBlackmagicActive(true).catch(() => {});
        if (h.cameraLive) {
          setMjpegNonce(Date.now());
        } else {
          setBlackmagicBusy(true);
          void serviceClient
            .discoverPhone()
            .then((disc) => {
              if (!mountedRef.current || mySeq !== startSeqRef.current) return;
              if (disc.doctor) setBlackmagicDoctor(disc.doctor);
              if (disc.doctor?.live) setMjpegNonce(Date.now());
              setSourceLabel(deriveBlackmagicSourceLabel(serviceHealthRef.current, disc.doctor ?? null));
            })
            .catch((err) => {
              if (mountedRef.current && mySeq === startSeqRef.current) {
                setBlackmagicError(err instanceof Error ? err.message : "Discovery error");
              }
            })
            .finally(() => {
              if (mountedRef.current) setBlackmagicBusy(false);
            });
        }
        return;
      }

      if (targetSource === "backend-stream") {
        stopMediaStream(videoStreamRef.current);
        attachHeadlessStream(null);
        pauseRecordedVideo();
        setPreviewSource(null);
        phoneQrReceiverRef.current?.stop(false);
        void probeService();
        getPipeline().connectSse();
        setSourceLabel("Local Router SSE (:8770)");
        runningRef.current = true;
        setRunning(true);
        getPipeline().startLoop();
      }
    },
    [attachHeadlessStream, pauseRecordedVideo, persistStoredConfig, phoneJoinPath, getPipeline, probeService, selectedWebcamId, serviceClient, signalingUrl, startLocalServiceAndProbe, uploadedVideoName],
  );

  const smartStart = useCallback(async () => {
    if (runningRef.current) return;
    const preferred = configRef.current.sourceKind;
    if (
      preferred === "blackmagic" ||
      preferred === "phone-qr" ||
      preferred === "recorded-video" ||
      preferred === "synthetic"
    ) {
      await start(preferred);
      return;
    }
    const h = await probeService();
    if (preferred === "native-ane" && h?.ok) {
      await start("native-ane");
      return;
    }
    if (h?.ok && h.cameraLive) {
      await start("blackmagic");
      return;
    }
    await start("webcam");
  }, [probeService, start]);

  const setSourceKind = useCallback(
    async (next: TrackerSourceKind) => {
      persistStoredConfig((prev) => ({ ...prev, sourceKind: next }));
      if (runningRef.current) await start(next);
    },
    [persistStoredConfig, start],
  );

  const refreshWebcamDevices = useCallback(async () => {
    setWebcamDevices(await listVideoInputDevices());
  }, []);

  const selectWebcamDevice = useCallback(
    async (deviceId: string) => {
      setSelectedWebcamId(deviceId);
      if (runningRef.current && configRef.current.sourceKind === "webcam") {
        try {
          stopMediaStream(videoStreamRef.current);
          const res = await startWebcamStream(deviceId);
          attachHeadlessStream(res.stream);
          setWebcamDevices(res.devices);
          setSourceLabel(res.label);
        } catch (err) {
          setError(err instanceof Error ? err.message : "Could not switch camera.");
        }
      }
    },
    [attachHeadlessStream],
  );

  const startPhoneQrRoom = useCallback(
    async (forceNew = false) => {
      if (!phoneQrReceiverRef.current) {
        phoneQrReceiverRef.current = new TrackerPhoneQrReceiver(signalingUrl, phoneJoinPath, (snap) => {
          setPhoneQr(snap);
          if (snap.stream && snap.stream !== videoStreamRef.current) {
            attachHeadlessStream(snap.stream);
            setSourceLabel(snap.label || "Phone Camera QR");
          }
        });
      }
      await phoneQrReceiverRef.current.start(forceNew);
    },
    [attachHeadlessStream, phoneJoinPath, signalingUrl],
  );

  // ------------------------------------------------------------------
  // Router / Layers / Calibration Compatibility Mutations
  // ------------------------------------------------------------------
  const updateSlot = useCallback(
    (modality: CategoryId, patch: Partial<RouterSlotConfig>) => {
      if (sessionRef.current.mode !== "consumer") {
        const prev = sessionRef.current;
        const curSlot = prev.router[modality] ?? {
          enabled: false,
          primaryEngineId: defaultsRef.current.categoryDefaults[modality] ?? "",
          fallbackEngineId: null,
          compareEngineId: null,
        };
        const nextSlot = { ...curSlot, ...patch };
        commitSession({ ...prev, router: { ...prev.router, [modality]: nextSlot } });
      } else {
        if (patch.primaryEngineId) {
          setCategoryDefault(modality, patch.primaryEngineId);
        }
        persistStoredConfig((prev) => ({
          ...prev,
          router: {
            ...prev.router,
            [modality]: {
              ...(prev.router[modality] ?? { enabled: false, primaryEngineId: "", fallbackEngineId: null, compareEngineId: null }),
              ...patch,
            },
          },
        }));
      }
      if (patch.primaryEngineId || patch.enabled !== undefined) {
        const finalEnabled = patch.enabled ?? configRef.current.router[modality]?.enabled ?? false;
        if (!finalEnabled) {
          getPipeline().flushAndDisableCategory(modality);
        } else {
          getPipeline().flushAndSwitchCategory(
            modality,
            patch.primaryEngineId ?? configRef.current.router[modality]?.primaryEngineId ?? "",
          );
        }
        scheduleNativeAneReconfig();
      }
      if (serviceHealthRef.current?.ok) {
        void serviceClient.updateRouter({ routing: { [modality]: patch } }).catch(() => {});
      }
    },
    [commitSession, persistStoredConfig, getPipeline, scheduleNativeAneReconfig, serviceClient, setCategoryDefault],
  );

  const updateRouterBatch = useCallback(
    (routingPatch: Record<string, Partial<RouterSlotConfig> | undefined>) => {
      if (sessionRef.current.mode !== "consumer") {
        const prev = sessionRef.current;
        const nextRouter = { ...prev.router };
        for (const [cat, p] of Object.entries(routingPatch)) {
          if (!p) continue;
          const cur = nextRouter[cat] ?? {
            enabled: false,
            primaryEngineId: defaultsRef.current.categoryDefaults[cat] ?? "",
            fallbackEngineId: null,
            compareEngineId: null,
          };
          nextRouter[cat] = { ...cur, ...p };
        }
        commitSession({ ...prev, router: nextRouter });
      } else {
        persistStoredConfig((prev) => {
          const nextRouter = { ...prev.router };
          for (const [cat, p] of Object.entries(routingPatch)) {
            if (!p) continue;
            nextRouter[cat] = {
              ...(nextRouter[cat] ?? { enabled: false, primaryEngineId: "", fallbackEngineId: null, compareEngineId: null }),
              ...p,
            };
          }
          return { ...prev, router: nextRouter };
        });
      }
      for (const [cat, p] of Object.entries(routingPatch)) {
        if (!p) continue;
        const finalEnabled = p.enabled ?? configRef.current.router[cat]?.enabled ?? false;
        if (!finalEnabled) {
          getPipeline().flushAndDisableCategory(cat);
        } else {
          getPipeline().flushAndSwitchCategory(
            cat,
            p.primaryEngineId ?? configRef.current.router[cat]?.primaryEngineId ?? "",
          );
        }
      }
      scheduleNativeAneReconfig();
    },
    [commitSession, persistStoredConfig, getPipeline, scheduleNativeAneReconfig],
  );

  const updateLayers = useCallback(
    (patch: Partial<SpatialLayerVisibility>) => {
      if (sessionRef.current.mode !== "consumer") {
        const prev = sessionRef.current;
        commitSession({ ...prev, layers: { ...prev.layers, ...patch } });
      }
      persistStoredConfig((prev) => ({ ...prev, layers: { ...prev.layers, ...patch } }));
    },
    [commitSession, persistStoredConfig],
  );

  const toggleLayer = useCallback(
    (layer: keyof SpatialLayerVisibility) => {
      updateLayers({ [layer]: !configRef.current.layers[layer] });
    },
    [updateLayers],
  );

  const updateCalibration = useCallback(
    (patch: Partial<SpatialCalibrationConfig>) => {
      if (sessionRef.current.mode !== "consumer") {
        const prev = sessionRef.current;
        commitSession({ ...prev, calibration: { ...prev.calibration, ...patch } });
      }
      persistStoredConfig((prev) => ({ ...prev, calibration: { ...prev.calibration, ...patch } }));
      if (patch.openVocabPrompts !== undefined) {
        getPipeline().flushCategoryForConfigChange("objects", "Encoding custom prompts…");
      }
      if (patch.edgeThreshold !== undefined) {
        getPipeline().flushCategoryForConfigChange("geometry");
      }
      if (patch.mirrorX !== undefined) scheduleNativeAneReconfig();
      if (serviceHealthRef.current?.ok) {
        void serviceClient
          .updateRouter({
            mirrorX: patch.mirrorX,
            edgeThreshold: patch.edgeThreshold,
            darkRoomBoost: patch.darkRoomBoost,
            openVocabPrompts: patch.openVocabPrompts,
            vlmPrompt: patch.vlmPrompt,
            operatorLockMode: patch.operatorLockMode,
            pinnedSubjectId: patch.pinnedSubjectId,
          })
          .catch(() => {});
      }
    },
    [commitSession, getPipeline, persistStoredConfig, scheduleNativeAneReconfig, serviceClient],
  );

  const resetConfig = useCallback(() => {
    writeStoredConfig(DEFAULT_TRACKER_CONFIG);
    resetDefaults();
  }, [resetDefaults]);

  // ------------------------------------------------------------------
  // Recorded Video Deck & Clip Recording
  // ------------------------------------------------------------------
  const selectRecordedScenario = useCallback(
    async (id: RecordedScenarioId) => {
      getPipeline().recordedScenario = id;
      setRecordedScenario(id);
      getPipeline().playbackTimeSec = 0;
      setPlaybackTimeSec(0);
      await start("recorded-video");
    },
    [getPipeline, start],
  );

  const setPlaybackPlaying = useCallback(
    (playing: boolean) => {
      const p = getPipeline();
      p.playbackPlaying = playing;
      setPlaybackPlayingState(playing);
      if (p.recordedVideoEl) {
        if (playing) void p.recordedVideoEl.play().catch(() => {});
        else p.recordedVideoEl.pause();
      }
    },
    [getPipeline],
  );

  const seekPlayback = useCallback(
    (timeSec: number) => {
      const p = getPipeline();
      const clamped = Math.max(0, Math.min(p.playbackDurationSec, timeSec));
      p.playbackTimeSec = clamped;
      setPlaybackTimeSec(clamped);
      if (p.recordedVideoEl) {
        try {
          p.recordedVideoEl.currentTime = clamped;
        } catch {
          // ignore
        }
      }
    },
    [getPipeline],
  );

  const restartPlayback = useCallback(() => {
    seekPlayback(0);
    setPlaybackPlaying(true);
  }, [seekPlayback, setPlaybackPlaying]);

  const setPlaybackSpeed = useCallback(
    (speed: 0.5 | 1 | 1.5) => {
      const p = getPipeline();
      p.playbackSpeed = speed;
      setPlaybackSpeedState(speed);
      if (p.recordedVideoEl) p.recordedVideoEl.playbackRate = speed;
    },
    [getPipeline],
  );

  const setPlaybackLoop = useCallback(
    (loop: boolean) => {
      const p = getPipeline();
      p.playbackLoop = loop;
      setPlaybackLoopState(loop);
      if (p.recordedVideoEl) p.recordedVideoEl.loop = loop;
    },
    [getPipeline],
  );

  const loadUploadedVideoFile = useCallback(
    async (file: File) => {
      if (uploadedVideoUrlRef.current) URL.revokeObjectURL(uploadedVideoUrlRef.current);
      uploadedVideoUrlRef.current = URL.createObjectURL(file);
      setUploadedVideoName(file.name);
      await selectRecordedScenario("uploaded");
    },
    [selectRecordedScenario],
  );

  const captureWebcamVideoClip = useCallback(
    async (durationMs = 6000) => {
      setCapturingVideoClip(true);
      setError(null);
      try {
        let stream = videoStreamRef.current;
        let owned = false;
        if (!stream) {
          const res = await startWebcamStream(selectedWebcamId || undefined);
          stream = res.stream;
          owned = true;
        }
        const recorded = await recordWebcamVideoClip(stream, durationMs);
        if (owned) stopMediaStream(stream);
        if (capturedVideoUrlRef.current) URL.revokeObjectURL(capturedVideoUrlRef.current);
        capturedVideoUrlRef.current = recorded.url;
        setCapturedClipReady(true);
        await selectRecordedScenario("captured");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not capture webcam clip.");
      } finally {
        setCapturingVideoClip(false);
      }
    },
    [selectRecordedScenario, selectedWebcamId],
  );

  // ------------------------------------------------------------------
  // Solo & Stacked A/B/C Benchmark Controls
  // ------------------------------------------------------------------
  const selectMethod = useCallback(
    (id: AbcSlotId) => {
      activeMethodIdRef.current = id;
      setActiveMethodId(id);
      const method = abcMethodsRef.current[id];
      if (!method) return;
      const availIds = new Set(backendEnginesRef.current.filter((e) => e.available).map((e) => e.id));
      const applied = applyMethodToConfig(configRef.current, method, availIds, { isolate: true });
      if (sessionRef.current.mode !== "consumer") {
        const prev = sessionRef.current;
        const preservedDraft =
          prev.mode === "sandbox" ? captureSandboxDraft(prev) : prev.sandboxDraft;
        commitSession({
          ...prev,
          mode: "compare",
          sandboxDraft: preservedDraft,
          router: applied.router,
          layers: applied.layers,
          calibration: applied.calibration,
        });
      } else {
        storedConfigRef.current = applied;
        syncEffectiveRefs(sessionRef.current, defaultsRef.current, applied);
        writeStoredConfig(applied);
      }
      getPipeline().flushAllCategories(applied.router);
      scheduleNativeAneReconfig();
    },
    [commitSession, getPipeline, scheduleNativeAneReconfig, syncEffectiveRefs],
  );

  const updateMethod = useCallback(
    (id: AbcSlotId, patch: Partial<AbcMethodProfile>) => {
      setAbcMethods((prev) => {
        const next = { ...prev, [id]: { ...prev[id], ...patch } };
        abcMethodsRef.current = next;
        return next;
      });
      if (activeMethodIdRef.current === id) {
        setTimeout(() => selectMethod(id), 0);
      }
    },
    [selectMethod],
  );

  const selectAbcSuite = useCallback(
    (suiteId: AbcSuiteId, autoLoadScenario = false) => {
      const suite = ABC_SUITES[suiteId];
      if (!suite) return;
      activeSuiteIdRef.current = suiteId;
      setActiveSuiteId(suiteId);
      setActiveDynamicSuite(null);
      abcMethodsRef.current = suite.methods;
      setAbcMethods(suite.methods);
      getPipeline().abcCollector.setSuite(suiteId);
      setAbcMetrics(createEmptyMetricsMap(suiteId));
      selectMethod("A");
      if (autoLoadScenario) void selectRecordedScenario(suite.recommendedScenario);
    },
    [getPipeline, selectMethod, selectRecordedScenario],
  );

  const selectDynamicCompareSuite = useCallback(
    (kind: "solo" | "stacked", targetId: string, dimensionId?: string) => {
      let dyn: DynamicCompareSuite;
      if (kind === "solo") {
        dyn = buildSoloCompareSuite(targetId, enginesRef.current, dimensionId);
      } else if (targetId === "__sandbox__") {
        const cur = sessionRef.current;
        const draft = cur.mode === "sandbox" ? captureSandboxDraft(cur) : cur.sandboxDraft;
        const activeCats =
          draft && draft.categories.length > 0
            ? draft.categories
            : getActiveSessionCategories(cur);
        const selectedModels: Partial<Record<CategoryId, string>> = draft?.selectedModels
          ? { ...draft.selectedModels }
          : {};
        if (!draft) {
          for (const cat of activeCats) {
            const eng = cur.router[cat]?.primaryEngineId;
            if (eng) selectedModels[cat] = eng;
          }
        }
        dyn = buildSandboxStackCompareSuite({
          categories: activeCats,
          selectedModels,
          defaults: defaultsRef.current,
          catalog: enginesRef.current,
        });
      } else {
        const stack =
          defaultsRef.current.stacks.find((s) => s.id === targetId) ?? defaultsRef.current.stacks[0];
        dyn = buildStackCompareSuite(stack, defaultsRef.current, enginesRef.current);
      }
      const focusCats: CategoryId[] =
        kind === "solo"
          ? [targetId]
          : Object.keys(dyn.methods.A.engines ?? {});
      setActiveDynamicSuite(dyn);
      activeSuiteIdRef.current = dyn.suiteId;
      setActiveSuiteId(dyn.suiteId);
      abcMethodsRef.current = dyn.methods;
      setAbcMethods(dyn.methods);
      getPipeline().abcCollector.setSuite(dyn.suiteId, focusCats, dyn.targetDimensionId ?? null);
      setAbcMetrics(createEmptyMetricsMap(dyn.suiteId));
      selectMethod("A");
    },
    [getPipeline, selectMethod],
  );

  const resetAbcMetrics = useCallback(() => {
    getPipeline().abcCollector.reset();
    setAbcMetrics(createEmptyMetricsMap(activeSuiteIdRef.current));
  }, [getPipeline]);

  const cancelAbcBenchmark = useCallback(() => {
    abcBenchmarkAbortRef.current = true;
    setAbcBenchmarkRunning(false);
    setAbcBenchmarkStage(null);
    setAbcBenchmarkPhase(null);
  }, []);

  const waitForActiveModelsReady = useCallback(
    async (maxWaitMs = 4500): Promise<void> => {
      const deadline = Date.now() + maxWaitMs;
      // Allow at least 180ms for React + pipeline switch commit before polling readiness
      await new Promise((r) => setTimeout(r, 180));
      while (!abcBenchmarkAbortRef.current && Date.now() < deadline) {
        const enabledCats = Object.entries(configRef.current.router)
          .filter(([, s]) => Boolean(s?.enabled))
          .map(([c]) => c);
        if (enabledCats.length === 0) return;
        const rs = channel.getLatestFrame().routingStatus ?? {};
        const allSettled = enabledCats.every((cat) => {
          const st = rs[cat]?.state;
          return (
            st === "live" ||
            st === "simulated" ||
            st === "unavailable" ||
            st === "fallback" ||
            st === "on-demand"
          );
        });
        if (allSettled) return;
        await new Promise((r) => setTimeout(r, 90));
      }
    },
    [channel],
  );

  const runAbcBenchmark = useCallback(
    async (opts?: { onSelectSlot?: (slot: AbcSlotId) => void }) => {
      abcBenchmarkAbortRef.current = false;
      setAbcBenchmarkRunning(true);
      if (!runningRef.current) {
        await start("recorded-video");
      }
      const stages: AbcSlotId[] = ["A", "B", "C"];
      const applySlot = opts?.onSelectSlot ?? selectMethod;
      const stageMs = 2800;

      for (const slot of stages) {
        if (abcBenchmarkAbortRef.current) break;
        setAbcBenchmarkStage(slot);
        setAbcBenchmarkPhase("warming");
        applySlot(slot);
        await waitForActiveModelsReady(4500);
        if (abcBenchmarkAbortRef.current) break;
        setAbcBenchmarkPhase("measuring");
        if (configRef.current.sourceKind === "recorded-video") {
          seekPlayback(0);
          setPlaybackPlaying(true);
        }
        getPipeline().abcCollector.reset(slot);
        await new Promise((r) => setTimeout(r, stageMs));
        setAbcMetrics(getPipeline().abcCollector.snapshot());
      }

      setAbcBenchmarkRunning(false);
      setAbcBenchmarkStage(null);
      setAbcBenchmarkPhase(null);
      if (!abcBenchmarkAbortRef.current) {
        const snap = getPipeline().abcCollector.snapshot();
        setAbcMetrics(snap);
        const win = pickAbcWinner(snap, getPipeline().abcCollector.getDimensionId());
        if (win) applySlot(win.winnerId);
      }
    },
    [getPipeline, seekPlayback, selectMethod, setPlaybackPlaying, start, waitForActiveModelsReady],
  );

  const abcWinner = useMemo(
    () => pickAbcWinner(abcMetrics, activeDynamicSuite?.targetDimensionId ?? null),
    [abcMetrics, activeDynamicSuite?.targetDimensionId],
  );
  const applyWinnerMethod = useCallback(() => {
    if (abcWinner) selectMethod(abcWinner.winnerId);
  }, [abcWinner, selectMethod]);

  const setGhostCompareEnabled = useCallback(
    (enabled: boolean) => {
      ghostCompareRef.current = enabled;
      setGhostCompareEnabledState(enabled);
      if (!enabled) getPipeline().ghostGestureEngine.reset();
    },
    [getPipeline],
  );

  const exportScorecardMarkdown = useCallback(() => {
    const scenLabel =
      recordedScenario === "uploaded"
        ? uploadedVideoName ?? "Uploaded Real Video"
        : recordedScenario === "captured"
          ? "Real Webcam Clip (6s)"
          : (BUILTIN_RECORDED_SCENARIOS.find((s) => s.id === recordedScenario)?.title ?? recordedScenario);
    return buildEvaluationScorecardMarkdown({
      suiteId: activeSuiteIdRef.current,
      scenarioLabel: scenLabel,
      methods: abcMethodsRef.current,
      metrics: abcMetrics,
    });
  }, [abcMetrics, recordedScenario, uploadedVideoName]);

  // ------------------------------------------------------------------
  // Auxiliary Tools (Audio VAD, Hardware Probe, VLM, Neutral Cal, Flight Recorder)
  // ------------------------------------------------------------------
  const startAudioVad = useCallback(async () => {
    setAudioVadError(null);
    const p = getPipeline();
    if (!p.audioVad) p.audioVad = new WebAudioVadSource();
    try {
      const startRes = await p.audioVad.start();
      if (!startRes.ok) {
        setAudioVadActive(false);
        setAudioVadError(startRes.error ?? "Microphone permission denied.");
        return;
      }
      setAudioVadActive(true);
      setAudioVadError(null);
      const currentAudioEngine =
        configRef.current.router.audio?.primaryEngineId || "browser:webaudio-vad";
      updateSlot("audio", { enabled: true, primaryEngineId: currentAudioEngine });
      updateCalibration({ enableAudioVad: true });
    } catch (err) {
      setAudioVadActive(false);
      setAudioVadError(err instanceof Error ? err.message : "Microphone permission denied.");
    }
  }, [getPipeline, updateCalibration, updateSlot]);

  const stopAudioVad = useCallback(() => {
    getPipeline().audioVad?.stop();
    setAudioVadActive(false);
    setAudioVadError(null);
    updateCalibration({ enableAudioVad: false });
  }, [getPipeline, updateCalibration]);

  const runBackendHardwareBenchmark = useCallback(async (): Promise<BackendHardwareBenchResult[]> => {
    if (!serviceHealthRef.current?.ok) {
      const h = await probeService();
      if (!h?.ok) return [];
    }
    setBackendBenchRunning(true);
    try {
      const res = await serviceClient.runQuickBenchmark();
      const rows = Array.isArray(res.results) ? res.results : [];
      setBackendBenchResults(rows);
      setBackendBenchAtMs(Date.now());
      setTestedDomains(getPipeline().markTestedDomainsFromBench(rows));
      return rows;
    } catch {
      return [];
    } finally {
      setBackendBenchRunning(false);
    }
  }, [getPipeline, probeService, serviceClient]);

  const installBackendModel = useCallback(
    async (key: string): Promise<{ ok: boolean; error?: string }> => {
      if (!serviceHealthRef.current?.ok) {
        return { ok: false, error: "Start Local Router (:8770) first to download weights." };
      }
      setInstallingModelKey(key);
      try {
        const res = await serviceClient.installModel(key);
        if (res.models) setBackendModels(res.models);
        if (res.engines) setBackendEngines(res.engines);
        return { ok: Boolean(res.ok), error: res.error };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "Download failed" };
      } finally {
        setInstallingModelKey(null);
      }
    },
    [serviceClient],
  );

  const queryVlm = useCallback(
    async (prompt?: string, explicitEngineId?: string) => {
      if (!serviceHealthRef.current?.ok) {
        setVlmAnswer("Local Router (:8770) is offline — start :8770 to run on-device MLX VLM.");
        return;
      }
      const q = prompt?.trim() || configRef.current.calibration.vlmPrompt;
      const semEngine = explicitEngineId || configRef.current.router.semantics.primaryEngineId;
      const engineId = semEngine.startsWith("backend:mlx-") || semEngine === "backend:moondream2" ? semEngine : "backend:mlx-smolvlm2";
      updateSlot("semantics", { enabled: true, primaryEngineId: engineId });
      setVlmEngineId(engineId);
      setVlmLoading(true);
      const t0 = performance.now();
      try {
        let jpegBase64: string | undefined;
        const srcEl = getPipeline().getActiveSnapshotElement(configRef.current.sourceKind);
        if (srcEl && typeof document !== "undefined") {
          const snapCanvas = document.createElement("canvas");
          snapCanvas.width = 512;
          snapCanvas.height = 288;
          const ctx = snapCanvas.getContext("2d");
          if (ctx) {
            try {
              ctx.drawImage(srcEl, 0, 0, 512, 288);
              jpegBase64 = snapCanvas.toDataURL("image/jpeg", 0.82);
            } catch {
              // ignore tainted canvas
            }
          }
        }
        const res = await serviceClient.queryVlm({ prompt: q, jpegBase64, engineId });
        const dtMs = Math.round(typeof res.ttftMs === "number" ? res.ttftMs : performance.now() - t0);
        setVlmEngineId(res.engineId ?? engineId);
        setVlmLatencyMs(dtMs);
        setVlmAnswer(res.vlmAnswer ?? res.caption ?? res.error ?? "No response");
      } catch (err) {
        setVlmAnswer(err instanceof Error ? err.message : "VLM query failed");
      } finally {
        setVlmLoading(false);
      }
    },
    [getPipeline, serviceClient, updateSlot],
  );

  const captureSnapshotData = useCallback(
    (maxW = 640, maxH = 360): { jpegBase64?: string; rgba?: Uint8ClampedArray; width: number; height: number } => {
      const srcEl = getPipeline().getActiveSnapshotElement(configRef.current.sourceKind);
      if (!srcEl || typeof document === "undefined") return { width: 0, height: 0 };
      const snapCanvas = document.createElement("canvas");
      snapCanvas.width = maxW;
      snapCanvas.height = maxH;
      const ctx = snapCanvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return { width: 0, height: 0 };
      try {
        ctx.drawImage(srcEl, 0, 0, maxW, maxH);
        const jpegBase64 = snapCanvas.toDataURL("image/jpeg", 0.84);
        const rgba = ctx.getImageData(0, 0, maxW, maxH).data;
        return { jpegBase64, rgba, width: maxW, height: maxH };
      } catch {
        return { width: 0, height: 0 };
      }
    },
    [getPipeline],
  );

  const queryGrounding = useCallback(
    async (prompt?: string, explicitEngineId?: string) => {
      const q = prompt?.trim() || configRef.current.calibration.groundingPrompt || "point to the phone";
      const engineId = explicitEngineId || configRef.current.router.grounding?.primaryEngineId || "backend:mlx-molmo";
      updateCalibration({ groundingPrompt: q });
      setFrontierError(null);
      setGroundingLoading(true);
      try {
        if (engineId === "browser:florence2-webgpu") {
          const snap = captureSnapshotData(384, 216);
          if (!snap.rgba) throw new Error("No active camera frame available yet");
          const { runWebGpuGroundingQuery } = await import("../processors/browser-plugins/webgpu-worker-bridge");
          const res = await runWebGpuGroundingQuery({
            rgba: snap.rgba,
            width: snap.width,
            height: snap.height,
            prompt: q,
            mirrorX: configRef.current.calibration.mirrorX,
          });
          getPipeline().setGroundingResult(res);
          return;
        }
        if (!serviceHealthRef.current?.ok) {
          throw new Error("Local Router (:8770) is offline — start :8770 or switch to Florence-2 WebGPU.");
        }
        const snap = captureSnapshotData(640, 360);
        const res = await serviceClient.queryGrounding({
          prompt: q,
          jpegBase64: snap.jpegBase64,
          engineId,
          mirrorX: configRef.current.calibration.mirrorX,
        });
        if (!res.ok || !res.grounding) {
          throw new Error(res.error || "Grounding model returned no points");
        }
        getPipeline().setGroundingResult(res.grounding);
      } catch (err) {
        setFrontierError(err instanceof Error ? err.message : "Visual grounding failed");
      } finally {
        setGroundingLoading(false);
      }
    },
    [captureSnapshotData, getPipeline, serviceClient, updateCalibration],
  );

  const seedPointTrack = useCallback(
    async (nx: number, ny: number, opts?: { clear?: boolean }) => {
      const clampedX = Math.max(0.02, Math.min(0.98, nx));
      const clampedY = Math.max(0.02, Math.min(0.98, ny));
      setFrontierError(null);
      updateCalibration({ trackSeedPoint: opts?.clear ? null : { x: clampedX, y: clampedY } });
      const engineId = configRef.current.router.pointTrack?.primaryEngineId || "browser:point-track-ncc";
      if (engineId.startsWith("backend:") && serviceHealthRef.current?.ok) {
        try {
          const snap = opts?.clear ? { jpegBase64: undefined } : captureSnapshotData(640, 360);
          await serviceClient.seedPointTrack({
            x: clampedX,
            y: clampedY,
            clear: Boolean(opts?.clear),
            jpegBase64: snap.jpegBase64,
            engineId,
            mirrorX: configRef.current.calibration.mirrorX,
          });
        } catch (err) {
          setFrontierError(err instanceof Error ? err.message : "Failed to seed backend point tracker");
        }
      }
    },
    [captureSnapshotData, serviceClient, updateCalibration],
  );

  const captureScene3d = useCallback(
    async (explicitEngineId?: string) => {
      if (!serviceHealthRef.current?.ok) {
        setFrontierError("Local Router (:8770) is offline — start :8770 to capture a 3D point cloud.");
        return;
      }
      const engineId = explicitEngineId || configRef.current.router.scene3d?.primaryEngineId || "backend:depth-pointcloud-3d";
      setFrontierError(null);
      setScene3dLoading(true);
      try {
        const snap = captureSnapshotData(512, 288);
        const res = await serviceClient.captureScene3d({
          jpegBase64: snap.jpegBase64,
          engineId,
          mirrorX: configRef.current.calibration.mirrorX,
        });
        if (!res.ok || !res.scene3d) {
          throw new Error(res.error || "3D capture failed");
        }
        getPipeline().setScene3dResult(res.scene3d);
      } catch (err) {
        setFrontierError(err instanceof Error ? err.message : "3D capture failed");
      } finally {
        setScene3dLoading(false);
      }
    },
    [captureSnapshotData, getPipeline, serviceClient],
  );

  const syncMergedRequestedSignals = useCallback(() => {
    const merged = new Set<string>(manualRequestedSignalsRef.current);
    for (const sigs of autoRequestedSignalsRef.current.values()) {
      for (const s of sigs) {
        if (typeof s === "string" && s.length > 0) merged.add(s);
      }
    }
    const unique = Array.from(merged).sort();
    const prev = requestedSignalsRef.current;
    if (prev.length === unique.length && prev.every((v, i) => v === unique[i])) return;
    requestedSignalsRef.current = unique;
    setRequestedSignalsState(unique);
    getPipeline().setRequestedSignals(unique);
    scheduleNativeAneReconfig();
  }, [getPipeline, scheduleNativeAneReconfig]);

  const setRequestedSignals = useCallback(
    (signals: readonly string[]) => {
      const next = new Set(signals.filter((s) => typeof s === "string" && s.length > 0));
      manualRequestedSignalsRef.current = next;
      setManualRequestedSignalsState(Array.from(next).sort());
      syncMergedRequestedSignals();
    },
    [syncMergedRequestedSignals],
  );

  const setAutoRequestedSignals = useCallback(
    (scopeKey: string, signals: readonly string[]) => {
      const clean = signals.filter((s) => typeof s === "string" && s.length > 0);
      if (clean.length === 0) {
        autoRequestedSignalsRef.current.delete(scopeKey);
      } else {
        autoRequestedSignalsRef.current.set(scopeKey, clean);
      }
      syncMergedRequestedSignals();
    },
    [syncMergedRequestedSignals],
  );

  const toggleManualRequestedSignal = useCallback(
    (signalKey: string) => {
      if (!signalKey) return;
      const next = new Set(manualRequestedSignalsRef.current);
      if (next.has(signalKey)) next.delete(signalKey);
      else next.add(signalKey);
      manualRequestedSignalsRef.current = next;
      setManualRequestedSignalsState(Array.from(next).sort());
      syncMergedRequestedSignals();
    },
    [syncMergedRequestedSignals],
  );

  const reverseGroundAt = useCallback(
    async (nx: number, ny: number, explicitEngineId?: string) => {
      const clampedX = Math.max(0.02, Math.min(0.98, nx));
      const clampedY = Math.max(0.02, Math.min(0.98, ny));
      const engineId = explicitEngineId || configRef.current.router.grounding?.primaryEngineId || "backend:mlx-molmo";
      if (!serviceHealthRef.current?.ok) {
        setFrontierError("Local Router (:8770) is offline — start :8770 for click-to-ask reverse grounding.");
        return;
      }
      setFrontierError(null);
      setGroundingLoading(true);
      try {
        const snap = captureSnapshotData(640, 360);
        const prompt = `What is the object at normalized coordinate (${clampedX.toFixed(2)}, ${clampedY.toFixed(2)})?`;
        const res = await serviceClient.queryGrounding({
          prompt,
          jpegBase64: snap.jpegBase64,
          engineId,
          mirrorX: configRef.current.calibration.mirrorX,
          clickPoint: { x: clampedX, y: clampedY },
        });
        if (!res.ok || !res.grounding) {
          throw new Error(res.error || "Reverse grounding returned no match");
        }
        getPipeline().setGroundingResult(res.grounding);
      } catch (err) {
        setFrontierError(err instanceof Error ? err.message : "Reverse grounding failed");
      } finally {
        setGroundingLoading(false);
      }
    },
    [captureSnapshotData, getPipeline, serviceClient],
  );

  const setObjectExemplar = useCallback(
    async (bbox: [number, number, number, number] | null, label = "visual-exemplar"): Promise<boolean> => {
      if (!serviceHealthRef.current?.ok) {
        setFrontierError("Local Router (:8770) is offline — start :8770 for YOLOE-26 visual prompt tracking.");
        return false;
      }
      setFrontierError(null);
      try {
        const snap = bbox ? captureSnapshotData(640, 360) : { jpegBase64: undefined };
        const res = await serviceClient.setObjectExemplar({
          jpegBase64: snap.jpegBase64,
          bbox: bbox ?? undefined,
          label,
          clear: bbox === null,
          mirrorX: configRef.current.calibration.mirrorX,
        });
        return Boolean(res.ok);
      } catch (err) {
        setFrontierError(err instanceof Error ? err.message : "Failed to set visual exemplar");
        return false;
      }
    },
    [captureSnapshotData, serviceClient],
  );

  const exportScene3dPly = useCallback(async () => {
    if (!serviceHealthRef.current?.ok) {
      return { ok: false, error: "Local Router (:8770) is offline — start :8770 to export .PLY." };
    }
    try {
      const snap = captureSnapshotData(512, 288);
      return await serviceClient.exportScene3dPly({
        jpegBase64: snap.jpegBase64,
        mirrorX: configRef.current.calibration.mirrorX,
      });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "PLY export failed" };
    }
  }, [captureSnapshotData, serviceClient]);

  const calibrateNeutral = useCallback(
    (durationMs = 1800) => {
      getPipeline().gestureEngine.startNeutralCalibration(performance.now(), durationMs);
      setNeutralCalibrating(true);
      setNeutralCalibrationProgress(0);
    },
    [getPipeline],
  );

  const setArenaHitContext = useCallback(
    (ctx: ArenaHitContext) => {
      getPipeline().arenaHitContext = ctx;
    },
    [getPipeline],
  );

  const captureMisfireSnapshot = useCallback(
    (note = "Marked misfire"): MisfireFlightSnapshot => {
      const samples = getPipeline().getFlightSamples();
      const snap: MisfireFlightSnapshot = {
        id: `misfire-${Date.now().toString(36)}`,
        capturedAtIso: new Date().toISOString(),
        note,
        profileId: uxProfileRef.current.id,
        profileName: uxProfileRef.current.name,
        diagnosis: diagnoseFlightSamples(samples),
        samples,
      };
      setMisfireSnapshots((prev) => [snap, ...prev].slice(0, 12));
      return snap;
    },
    [getPipeline],
  );

  // Legacy-compatible Product Profile & UX Profile shims mapped cleanly onto `defaults`
  const productProfiles = useMemo(
    () => defaults.stacks.map((s) => stackToLegacyProductProfile(s, defaults)),
    [defaults],
  );
  const activeProductProfile = useMemo(
    () => productProfiles.find((p) => p.id === defaults.activeConsumerStackId) ?? productProfiles[0] ?? null,
    [defaults.activeConsumerStackId, productProfiles],
  );
  const uxProfiles = useMemo(() => {
    const seen = new Set<string>();
    const out: UxProfileConfig[] = [];
    for (const p of [...defaults.stacks.map((s) => stackToUxProfile(s)), ...BUILTIN_UX_PROFILES]) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      out.push(p);
    }
    return out;
  }, [defaults.stacks]);

  const applyProductProfileById = useCallback(
    (profileId: string) => {
      if (sessionRef.current.mode !== "consumer") {
        enterStackGym(profileId);
      } else {
        setActiveConsumerStack(profileId);
      }
    },
    [enterStackGym, setActiveConsumerStack],
  );

  const promoteWinnerToProductProfile = useCallback(
    (targetProfileId?: string): SpatialProductProfile | null => {
      const win = pickAbcWinner(abcMetrics);
      if (!win) return null;
      const winnerMethod = abcMethodsRef.current[win.winnerId];
      if (!winnerMethod) return null;
      if (activeDynamicSuite?.kind === "solo" && activeDynamicSuite.targetCategoryId) {
        const winModel = winnerMethod.engines?.[activeDynamicSuite.targetCategoryId as ModalityId];
        if (winModel) setCategoryDefault(activeDynamicSuite.targetCategoryId, winModel);
      } else if (activeDynamicSuite?.kind === "stacked" && activeDynamicSuite.targetStackId) {
        for (const [cat, mid] of Object.entries(winnerMethod.engines ?? {})) {
          if (mid) pinStackModel(activeDynamicSuite.targetStackId, cat, mid);
        }
      } else {
        const sid = activeSuiteIdRef.current;
        const winModel = winnerMethod.engines?.[sid as ModalityId];
        if (winModel) setCategoryDefault(sid, winModel);
      }
      const stack =
        defaultsRef.current.stacks.find((s) => s.id === (targetProfileId ?? defaultsRef.current.activeConsumerStackId)) ??
        defaultsRef.current.stacks[0];
      return stack ? stackToLegacyProductProfile(stack, defaultsRef.current) : null;
    },
    [abcMetrics, activeDynamicSuite, pinStackModel, setCategoryDefault],
  );

  const exportFullStackRecipe = useCallback(
    (profileId?: string) =>
      exportStackRecipe(
        defaultsRef.current,
        profileId ?? defaultsRef.current.activeConsumerStackId,
        enginesRef.current,
        serviceUrl,
      ),
    [serviceUrl],
  );

  const selectUxProfile = useCallback(
    (id: string) => {
      const stackMatch = defaultsRef.current.stacks.find((s) => s.id === id);
      if (stackMatch) {
        applyProductProfileById(stackMatch.id);
        return;
      }
      const builtin = BUILTIN_UX_PROFILES.find((p) => p.id === id);
      if (!builtin) return;
      for (const [action, prim] of Object.entries(builtin.bindings)) {
        flipSessionGesture(action as ExperienceActionId, prim as GesturePrimitiveId);
      }
      for (const [action, en] of Object.entries(builtin.enabledChannels)) {
        toggleSessionGesture(action as ExperienceActionId, en);
      }
    },
    [applyProductProfileById, flipSessionGesture, toggleSessionGesture],
  );

  const updateActiveUxProfile = useCallback(
    (updater: (prev: UxProfileConfig) => UxProfileConfig) => {
      const updated = updater(uxProfileRef.current);
      for (const [action, prim] of Object.entries(updated.bindings)) {
        if (prim !== uxProfileRef.current.bindings[action as keyof UxProfileConfig["bindings"]]) {
          flipSessionGesture(action as ExperienceActionId, prim as GesturePrimitiveId);
        }
      }
      for (const [action, en] of Object.entries(updated.enabledChannels)) {
        if (en !== uxProfileRef.current.enabledChannels[action as keyof UxProfileConfig["enabledChannels"]]) {
          toggleSessionGesture(action as ExperienceActionId, en);
        }
      }
    },
    [flipSessionGesture, toggleSessionGesture],
  );

  // Full cleanup on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abcBenchmarkAbortRef.current = true;
      runningRef.current = false;
      if (nativeAneTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(nativeAneTimerRef.current);
      }
      if (mjpegRetryTimerRef.current !== null) {
        clearTimeout(mjpegRetryTimerRef.current);
        mjpegRetryTimerRef.current = null;
      }
      if (configRef.current.sourceKind === "blackmagic" && serviceHealthRef.current?.ok) {
        void serviceClient.setBlackmagicActive(false).catch(() => {});
      }
      stopMediaStream(videoStreamRef.current);
      phoneQrReceiverRef.current?.dispose();
      pipelineRef.current?.dispose();
      if (uploadedVideoUrlRef.current) URL.revokeObjectURL(uploadedVideoUrlRef.current);
      if (capturedVideoUrlRef.current) URL.revokeObjectURL(capturedVideoUrlRef.current);
    };
  }, [serviceClient]);

  const mjpegUrl =
    running &&
    (config.sourceKind === "native-ane" ||
      (config.sourceKind === "blackmagic" && blackmagicLive))
      ? serviceClient.videoStreamUrl(mjpegNonce, "view")
      : null;

  const blackmagicSettingsQrUrl = serviceClient.settingsQrUrl(mjpegNonce);

  const value: SpatialTrackerContextValue = {
    running,
    videoStream,
    mjpegUrl,
    previewSource,
    sourceLabel,
    error,
    channel,
    config,
    webcamDevices,
    selectedWebcamId,
    phoneQr,
    serviceHealth,
    serviceConnected: serviceState === "online" && Boolean(serviceHealth?.ok),
    serviceState,
    sseConnected,
    bridgeStarting,
    bridgeLocalSupported,
    blackmagicDoctor,
    blackmagicLive,
    blackmagicBusy,
    blackmagicNote,
    blackmagicError,
    blackmagicSettingsQrUrl,
    engines,
    summary,
    recordingClip,
    recordedFramesCount,
    replayingClip,
    projects,
    activeProject,
    studioUrl: serviceClient.studioUrl(
      activeProject ? { tab: "powering", project: activeProject.id } : { tab: "powering" },
    ),
    refreshProjects,
    setProjectModelOverride,
    setProjectGestureBinding,
    setProjectGestureEnabled,
    setProjectPresetStack,
    resetProjectDefaults,
    removeProject,
    defaults,
    activeConsumerStack,
    session,
    sessionDirtyDiff,
    setCategoryDefault,
    setActiveConsumerStack,
    saveStack,
    deleteStack,
    pinStackModel,
    unpinStackModel,
    setStackGestureBinding,
    setStackGestureEnabled,
    setDefaultModelParams,
    setDefaultStackActionShapers,
    setDefaultStackModelParamOverride,
    resetDefaults,
    enterSoloGym,
    enterStackGym,
    enterSandbox,
    soloSessionCategory,
    clearSessionCategories,
    handoffSandboxToGym,
    exitLabSession,
    switchSessionModel,
    retryCategoryModel,
    toggleSessionCategory,
    flipSessionGesture,
    toggleSessionGesture,
    updateSessionModelParams,
    updateSessionActionShapers,
    applyServingPreset,
    revertSession,
    saveSessionAsCategoryDefault,
    saveSessionToStack,
    registerCustomModel,
    recordedScenario,
    playbackPlaying,
    playbackTimeSec,
    playbackDurationSec,
    playbackSpeed,
    playbackLoop,
    recordedPhaseLabel,
    uploadedVideoName,
    capturedClipReady,
    capturingVideoClip,
    activeSuiteId,
    activeDynamicSuite,
    activeMethodId,
    abcMethods,
    abcMetrics,
    abcWinner,
    abcBenchmarkRunning,
    abcBenchmarkStage,
    abcBenchmarkPhase,
    ghostCompareEnabled,
    splitWipeEnabled: config.calibration.splitWipeEnabled,
    splitWipeX: config.calibration.splitWipeX,
    productProfiles,
    activeProductProfile,
    backendModels,
    installingModelKey,
    vlmAnswer,
    vlmEngineId,
    vlmLatencyMs,
    vlmLoading,
    start,
    smartStart,
    stop,
    setSourceKind,
    selectWebcamDevice,
    refreshWebcamDevices,
    startPhoneQrRoom,
    updateSlot,
    updateRouterBatch,
    updateLayers,
    toggleLayer,
    updateCalibration,
    resetConfig,
    probeService,
    startLocalService,
    stopLocalService,
    connectBlackmagic,
    restartBlackmagic,
    setBlackmagicPhoneHost: setBlackmagicPhoneHostAction,
    discoverBlackmagicPhone: connectBlackmagic,
    applyBlackmagicProjectorPreset,
    actBlackmagicPhone,
    refreshBlackmagicStream,
    startClipRecording: () => {
      getPipeline().recordedClip = [];
      getPipeline().recordingClip = true;
      setRecordingClip(true);
      setRecordedFramesCount(0);
    },
    stopClipRecording: () => {
      getPipeline().recordingClip = false;
      setRecordingClip(false);
      setRecordedFramesCount(getPipeline().recordedClip.length);
    },
    toggleClipReplay: () => {
      if (getPipeline().recordedClip.length === 0) return;
      getPipeline().replayingClip = !getPipeline().replayingClip;
      getPipeline().replayIndex = 0;
      setReplayingClip(getPipeline().replayingClip);
    },
    selectRecordedScenario,
    setPlaybackPlaying,
    seekPlayback,
    restartPlayback,
    setPlaybackSpeed,
    setPlaybackLoop,
    loadUploadedVideoFile,
    captureWebcamVideoClip,
    selectAbcSuite,
    selectDynamicCompareSuite,
    selectMethod,
    updateMethod,
    runAbcBenchmark,
    cancelAbcBenchmark,
    applyWinnerMethod,
    resetAbcMetrics,
    setGhostCompareEnabled,
    setSplitWipeEnabled: (enabled) => updateCalibration({ splitWipeEnabled: enabled }),
    setSplitWipeX: (x) => updateCalibration({ splitWipeX: Math.max(0.08, Math.min(0.92, x)) }),
    exportScorecardMarkdown,
    applyProductProfileById,
    promoteWinnerToProductProfile,
    exportProductProfileSnippet: exportFullStackRecipe,
    exportFullStackRecipe,
    setOperatorLockMode: (mode) =>
      updateCalibration({
        operatorLockMode: mode,
        pinnedSubjectId: mode === "pinned-subject" ? configRef.current.calibration.pinnedSubjectId : null,
      }),
    pinSubject: (trackId) =>
      updateCalibration({
        operatorLockMode: trackId ? "pinned-subject" : "auto-active",
        pinnedSubjectId: trackId,
      }),
    installBackendModel,
    queryVlm,
    groundingLoading,
    scene3dLoading,
    frontierError,
    queryGrounding,
    reverseGroundAt,
    setObjectExemplar,
    exportScene3dPly,
    requestedSignals,
    manualRequestedSignals,
    setRequestedSignals,
    setAutoRequestedSignals,
    toggleManualRequestedSignal,
    seedPointTrack,
    captureScene3d,
    audioVadActive,
    audioVadError,
    startAudioVad,
    stopAudioVad,
    backendBenchResults,
    backendBenchRunning,
    backendBenchAtMs,
    runBackendHardwareBenchmark,
    fetchBackendAudit: async () => {
      if (!serviceHealthRef.current?.ok) return null;
      try {
        return await serviceClient.getAudit();
      } catch {
        return null;
      }
    },
    testedDomains,
    uxProfiles,
    activeUxProfile,
    selectUxProfile,
    updateActiveUxProfile,
    saveUxProfileAs: (name) => {
      const saved = saveSessionToStack(undefined, name);
      return stackToUxProfile(saved);
    },
    deleteUxProfile: deleteStack,
    resetActiveUxProfile: revertSession,
    exportUxProfileJson: () => JSON.stringify(uxProfileRef.current, null, 2),
    importUxProfileJson: (jsonText) => {
      try {
        const parsed = JSON.parse(jsonText) as Partial<UxProfileConfig>;
        if (!parsed.bindings || !parsed.enabledChannels) return { ok: false, error: "Invalid profile JSON" };
        updateActiveUxProfile((prev) => ({
          ...prev,
          bindings: { ...prev.bindings, ...parsed.bindings },
          enabledChannels: { ...prev.enabledChannels, ...parsed.enabledChannels },
        }));
        return { ok: true };
      } catch {
        return { ok: false, error: "Could not parse JSON" };
      }
    },
    calibrateNeutral,
    neutralCalibrating,
    neutralCalibrated,
    neutralCalibrationProgress,
    setArenaHitContext,
    misfireSnapshots,
    captureMisfireSnapshot,
    clearMisfireSnapshots: () => setMisfireSnapshots([]),
    serviceUrl,
  };

  return <SpatialTrackerContext.Provider value={value}>{children}</SpatialTrackerContext.Provider>;
}

export function useSpatialTracker(): SpatialTrackerContextValue {
  const ctx = useContext(SpatialTrackerContext);
  if (!ctx) {
    throw new Error("useSpatialTracker must be used inside <SpatialTrackerProvider />");
  }
  return ctx;
}

export function useOptionalSpatialTracker(): SpatialTrackerContextValue | null {
  return useContext(SpatialTrackerContext);
}
