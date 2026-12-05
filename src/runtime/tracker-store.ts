import { MutableSpatialStreamChannel } from "../channel";
import { mergeModelCatalog } from "../core/registry";
import { isBackendEngineId } from "../core/engine-id";
import type { SpatialProjectManifest } from "../core/projects-store";
import {
  DEFAULT_TRACKER_SERVICE_URL,
  type AbcMethodMetrics,
  type AbcSlotId,
  type CategoryId,
  type RouterEngineDescriptor,
} from "../protocol";
import { SpatialTrackerServiceClient } from "../sources/backend-client";
import {
  diagnoseFlightSamples,
  EMPTY_TELEMETRY_SUMMARY,
  SpatialRuntimePipeline,
  type MisfireFlightSnapshot,
} from "./frame-pipeline";
import { SpatialServiceBridge } from "./service-bridge";
import { CameraSourceController } from "./controllers/camera-source-controller";
import { ConnectionController } from "./controllers/connection-controller";
import type {
  LabBenchmarkController,
  LabStateSnapshot,
} from "./controllers/lab-benchmark-controller";
import { ProjectsDefaultsController } from "./controllers/projects-defaults-controller";
import {
  EMPTY_PHONE_QR,
  INITIAL_ABC_METHODS,
  INITIAL_ABC_METRICS,
  type TrackerStoreActions,
  type TrackerStoreOptions,
  type TrackerStoreState,
} from "./controllers/types";

const INITIAL_LAB_SNAPSHOT: LabStateSnapshot = Object.freeze({
  activeSuiteId: "hands",
  activeDynamicSuite: null,
  activeMethodId: "A",
  abcMethods: INITIAL_ABC_METHODS,
  abcMetrics: INITIAL_ABC_METRICS,
  abcWinner: null,
  abcBenchmarkRunning: false,
  abcBenchmarkStage: null,
  abcBenchmarkPhase: null,
  ghostCompareEnabled: false,
  vlmAnswer: null,
  vlmEngineId: null,
  vlmLatencyMs: null,
  vlmLoading: false,
  groundingLoading: false,
  scene3dLoading: false,
  frontierError: null,
  backendBenchResults: [],
  backendBenchRunning: false,
  backendBenchAtMs: null,
  misfireSnapshots: [],
});

/**
 * Headless, zero-React Spatial Tracker store (`subscribe` / `getState` / `getServerState` / `actions`).
 *
 * Designed for:
 * - React 19 + Next.js 16 `useSyncExternalStore` with a strictly referentially stable `getServerState()`.
 * - Stable, frozen `actions` decoupled from 5Hz telemetry ticks (components consuming only actions
 *   never re-render on frame updates).
 * - Lazy dynamic `import()` of `LabBenchmarkController` (+ the 2,000-line `abc-benchmark` engine) so
 *   lightweight consumer host apps never download or parse Studio/Lab code.
 * - Direct headless execution in Node/TypeScript tests, workers, or non-React hosts.
 */
export class TrackerStore {
  public readonly channel: MutableSpatialStreamChannel;
  public readonly isStandalone: boolean;
  public readonly serviceUrl: string;
  public readonly serviceClient: SpatialTrackerServiceClient;
  public readonly serviceBridge: SpatialServiceBridge;
  public readonly projectsDefaults: ProjectsDefaultsController;
  public readonly connection: ConnectionController;
  public readonly cameraSource: CameraSourceController;
  public readonly actions: TrackerStoreActions;

  private readonly assets?: TrackerStoreOptions["assets"];
  private pipeline: SpatialRuntimePipeline | null = null;
  private labController: LabBenchmarkController | null = null;
  private labControllerPromise: Promise<LabBenchmarkController | null> | null = null;
  private preLabMisfireSnapshots: MisfireFlightSnapshot[] = [];

  private listeners = new Set<() => void>();
  private mounted = false;
  private unmounted = false;
  private disposed = false;
  private lifeEpoch = 0;

  // Cached catalog merge so engines array stays referentially stable when inputs don't change
  private lastBackendEnginesRef: RouterEngineDescriptor[] | null = null;
  private lastBrowserStatusesRef: CameraSourceController["browserRuntimeStatuses"] | null = null;
  private lastRegistryVersion = -1;
  private cachedEngines: RouterEngineDescriptor[] = [];

  // Strictly referentially stable SSR snapshot (frozen once per initial store options)
  private readonly serverSnapshot: TrackerStoreState;
  // Current client snapshot (replaced ONLY when notify() runs)
  private stateSnapshot: TrackerStoreState;

  constructor(options: TrackerStoreOptions = {}) {
    this.isStandalone = options.serviceUrl === null;
    this.serviceUrl = this.isStandalone
      ? ""
      : (options.serviceUrl ?? DEFAULT_TRACKER_SERVICE_URL);
    const signalingUrl = options.signalingUrl ?? "/api/tracker/camera-room";
    const phoneJoinPath = options.phoneJoinPath ?? "/tracker/phone";
    const bridgeLifecycleUrl = options.bridgeLifecycleUrl ?? "/api/tracker/camera-bridge";
    this.assets = options.assets;

    this.channel = new MutableSpatialStreamChannel();
    this.serviceClient = new SpatialTrackerServiceClient(this.serviceUrl);
    this.serviceBridge = new SpatialServiceBridge(this.serviceClient, bridgeLifecycleUrl);

    const notify = () => this.notify();

    this.projectsDefaults = new ProjectsDefaultsController(
      {
        isStandalone: this.isStandalone,
        serviceUrl: this.serviceUrl,
        serviceClient: this.serviceClient,
        serviceBridge: this.serviceBridge,
        getPipeline: () => this.getPipeline(),
        isServiceOnline: () => this.connection.isServiceOnline(),
        isRunning: () => this.cameraSource.running,
        getEngines: () => this.getEngines(),
        probeServiceSilent: () => {
          void this.connection.probeService({ silent: true });
        },
        scheduleNativeAneReconfig: () => this.cameraSource.scheduleNativeAneReconfig(),
        onEnterLabMode: () => this.preloadLabController(),
        notify,
      },
      options.project,
      false,
    );

    this.connection = new ConnectionController({
      isStandalone: this.isStandalone,
      serviceClient: this.serviceClient,
      serviceBridge: this.serviceBridge,
      getPipeline: () => this.getPipeline(),
      getConfig: () => this.projectsDefaults.config,
      isRunning: () => this.cameraSource.running,
      getProjectManifest: () => this.projectsDefaults.getProjectManifest(),
      resolveProjectUrl: () => this.projectsDefaults.resolveProjectUrl(),
      applyRemoteDefaults: (d) => this.projectsDefaults.applyRemoteDefaults(d),
      applyRemoteProjects: (p) => this.projectsDefaults.applyRemoteProjects(p),
      setSourceLabel: (label) => this.cameraSource.setSourceLabel(label),
      setError: (err) => this.cameraSource.setError(err),
      scheduleNativeAneReconfig: () => this.cameraSource.scheduleNativeAneReconfig(),
      reconcileHeadlessBlackmagicImage: () => this.cameraSource.reconcileHeadlessBlackmagicImage(),
      notify,
    });

    this.cameraSource = new CameraSourceController({
      channel: this.channel,
      serviceClient: this.serviceClient,
      signalingUrl,
      phoneJoinPath,
      projectsDefaults: this.projectsDefaults,
      connection: this.connection,
      getPipeline: () => this.getPipeline(),
      onStopLabCleanup: () => {
        this.labController?.abortBenchmarkOnStop();
      },
      onAbcMetricsFromPipeline: (metrics) => {
        this.labController?.handlePipelineAbcMetrics(metrics);
      },
      notify,
    });

    // Build deterministic, strictly referentially stable SSR snapshot once
    this.serverSnapshot = this.buildServerSnapshot(options.project);
    this.stateSnapshot = this.buildStateSnapshot();
    this.actions = this.buildStableActions();
  }

  private buildServerSnapshot(project?: SpatialProjectManifest): TrackerStoreState {
    const serverPd = new ProjectsDefaultsController(
      {
        isStandalone: this.isStandalone,
        serviceUrl: this.serviceUrl,
        serviceClient: this.serviceClient,
        serviceBridge: this.serviceBridge,
        getPipeline: () => this.getPipeline(),
        isServiceOnline: () => false,
        isRunning: () => false,
        getEngines: () => [],
        probeServiceSilent: () => {},
        scheduleNativeAneReconfig: () => {},
        onEnterLabMode: () => {},
        notify: () => {},
      },
      project,
      true,
    );
    const serverEngines = mergeModelCatalog([], {});
    const snap: TrackerStoreState = {
      running: false,
      videoStream: null,
      mjpegUrl: null,
      previewSource: null,
      sourceLabel: null,
      error: null,
      channel: this.channel,
      config: serverPd.config,
      webcamDevices: [],
      selectedWebcamId: "",
      phoneQr: EMPTY_PHONE_QR,
      serviceHealth: null,
      serviceConnected: false,
      qaRevision: 0,
      latestProjectReadouts: Object.freeze({}),
      latestTrainerEvent: null,
      serviceState: this.isStandalone ? "offline" : "checking",
      sseConnected: false,
      controlTransport: "none",
      bridgeStarting: false,
      bridgeLocalSupported: false,
      blackmagicDoctor: null,
      blackmagicLive: false,
      blackmagicBusy: false,
      blackmagicNote: null,
      blackmagicError: null,
      blackmagicSettingsQrUrl: this.isStandalone ? "" : this.serviceClient.settingsQrUrl(0),
      engines: serverEngines,
      summary: EMPTY_TELEMETRY_SUMMARY,
      recordingClip: false,
      recordedFramesCount: 0,
      replayingClip: false,
      projects: serverPd.projects,
      activeProject: serverPd.activeProject,
      activeRecipe: serverPd.activeRecipe,
      studioUrl: this.isStandalone
        ? ""
        : this.serviceClient.studioUrl(
            serverPd.activeProject
              ? { tab: "powering", project: serverPd.activeProject.id }
              : { tab: "powering" },
          ),
      defaults: serverPd.defaults,
      activeConsumerStack: serverPd.activeConsumerStack,
      session: serverPd.session,
      sessionDirtyDiff: serverPd.sessionDirtyDiff,
      recordedScenario: "viewport-navigation",
      playbackPlaying: true,
      playbackTimeSec: 0,
      playbackDurationSec: 12,
      playbackSpeed: 1,
      playbackLoop: true,
      videoEnded: false,
      recordedPhaseLabel: null,
      uploadedVideoName: null,
      activeVaultClipId: null,
      activeVaultTraceUrl: null,
      capturedClipReady: false,
      capturingVideoClip: false,
      activeSuiteId: INITIAL_LAB_SNAPSHOT.activeSuiteId,
      activeDynamicSuite: INITIAL_LAB_SNAPSHOT.activeDynamicSuite,
      activeMethodId: INITIAL_LAB_SNAPSHOT.activeMethodId,
      abcMethods: INITIAL_LAB_SNAPSHOT.abcMethods,
      abcMetrics: INITIAL_LAB_SNAPSHOT.abcMetrics,
      abcWinner: INITIAL_LAB_SNAPSHOT.abcWinner,
      abcBenchmarkRunning: INITIAL_LAB_SNAPSHOT.abcBenchmarkRunning,
      abcBenchmarkStage: INITIAL_LAB_SNAPSHOT.abcBenchmarkStage,
      abcBenchmarkPhase: INITIAL_LAB_SNAPSHOT.abcBenchmarkPhase,
      ghostCompareEnabled: INITIAL_LAB_SNAPSHOT.ghostCompareEnabled,
      splitWipeEnabled: serverPd.config.calibration.splitWipeEnabled,
      splitWipeX: serverPd.config.calibration.splitWipeX,
      productProfiles: serverPd.productProfiles,
      activeProductProfile: serverPd.activeProductProfile,
      backendModels: [],
      installingModelKey: null,
      vlmAnswer: null,
      vlmEngineId: null,
      vlmLatencyMs: null,
      vlmLoading: false,
      groundingLoading: false,
      scene3dLoading: false,
      frontierError: null,
      requestedSignals: [],
      manualRequestedSignals: [],
      audioVadActive: false,
      audioVadError: null,
      backendBenchResults: [],
      backendBenchRunning: false,
      backendBenchAtMs: null,
      testedDomains: {},
      uxProfiles: serverPd.uxProfiles,
      activeUxProfile: serverPd.activeUxProfile,
      neutralCalibrating: false,
      neutralCalibrated: false,
      neutralCalibrationProgress: 0,
      misfireSnapshots: [],
      isStandalone: this.isStandalone,
      serviceUrl: this.serviceUrl,
    };
    return Object.freeze(snap);
  }

  getEngines(): RouterEngineDescriptor[] {
    if (!this.connection || !this.cameraSource || !this.projectsDefaults) {
      return mergeModelCatalog([], {});
    }
    const be = this.connection.backendEngines;
    const bs = this.cameraSource.browserRuntimeStatuses;
    const rv = this.projectsDefaults.registryVersion;
    if (
      be !== this.lastBackendEnginesRef ||
      bs !== this.lastBrowserStatusesRef ||
      rv !== this.lastRegistryVersion
    ) {
      this.lastBackendEnginesRef = be;
      this.lastBrowserStatusesRef = bs;
      this.lastRegistryVersion = rv;
      this.cachedEngines = mergeModelCatalog(be, bs);
    }
    return this.cachedEngines;
  }

  getPipeline(): SpatialRuntimePipeline {
    if (!this.pipeline) {
      this.pipeline = new SpatialRuntimePipeline(
        this.channel,
        this.serviceClient,
        {
          getConfig: () => this.projectsDefaults.config,
          getUxProfile: () => this.projectsDefaults.activeUxProfile,
          // Zero-Trust Rule: Lab modes NEVER silently fall back; only Consumer mode allows fallback!
          getAllowFallback: () => this.projectsDefaults.session.mode === "consumer",
          getServiceOnline: () => this.connection.isServiceOnline(),
          getServiceState: () => this.connection.serviceState,
          getFieldsWsPort: () =>
            this.isStandalone ? null : (this.connection.serviceHealth?.wsPort ?? null),
          getBackendEngines: () => this.connection.backendEngines,
          getAllEngines: () => this.getEngines(),
          getActiveRecipe: () => this.projectsDefaults.activeRecipe,
          getCoordinateGraph: () => this.projectsDefaults.activeCoordinateGraph,
          onTriggerOnDemandGate: async (target) => {
            if (target === "grounding") {
              const gEng = this.projectsDefaults.config.router.grounding?.primaryEngineId;
              const isBrowserGrounding = gEng === "browser:florence2-webgpu";
              if (this.isStandalone && !isBrowserGrounding) return;
              if (!isBrowserGrounding && !this.connection.isServiceOnline()) return;
              await this.actions.queryGrounding();
              return;
            }
            if (this.isStandalone || !this.connection.isServiceOnline()) return;
            if (target === "vlm") {
              await this.actions.queryVlm(undefined, undefined, { onDemandOnly: true });
            } else if (target === "scene3d") {
              await this.actions.captureScene3d();
            }
          },
          getAbcState: () => ({
            activeMethodId: this.labController?.activeMethodId ?? INITIAL_LAB_SNAPSHOT.activeMethodId,
            methods: this.labController?.abcMethods ?? INITIAL_LAB_SNAPSHOT.abcMethods,
            ghostCompare: this.labController?.ghostCompareEnabled ?? false,
          }),
          onSseStateChange: (connected) => this.connection.setSseConnected(connected),
          onBackendUnreachable: () => this.connection.reportBackendUnreachable(),
          onTelemetry: (u) => this.cameraSource.handleTelemetry(u),
        },
        this.assets,
      );
      if (this.labController) {
        this.pipeline.abcCollector = this.labController.abcCollector;
      }
    }
    return this.pipeline;
  }

  /**
   * True once `LabBenchmarkController` has been dynamically imported & initialized.
   * Useful for diagnostics and verifying consumer apps never eagerly load Lab code.
   */
  isLabControllerLoaded(): boolean {
    return this.labController !== null;
  }

  /**
   * True if the runtime frame pipeline is currently instantiated (diagnostic for teardown tests).
   */
  hasPipelineInstance(): boolean {
    return this.pipeline !== null;
  }

  preloadLabController(): void {
    if (this.labController || this.labControllerPromise || this.disposed || this.unmounted) return;
    void this.ensureLabController();
  }

  async ensureLabController(): Promise<LabBenchmarkController | null> {
    if (this.disposed || this.unmounted) return null;
    if (this.labController) return this.labController;
    if (!this.labControllerPromise) {
      const epoch = this.lifeEpoch;
      const pending = import("./controllers/lab-benchmark-controller")
        .then(({ LabBenchmarkController: LabCtor }) => {
          // Guard BEFORE constructing LabBenchmarkController so an unmounted/disposed store
          // never allocates a controller or recreates the pipeline on a late import resolution.
          if (this.disposed || this.unmounted || epoch !== this.lifeEpoch) {
            if (this.labControllerPromise === pending) {
              this.labControllerPromise = null;
            }
            return null;
          }
          const ctrl = new LabCtor(
            {
              channel: this.channel,
              serviceClient: this.serviceClient,
              projectsDefaults: this.projectsDefaults,
              connection: this.connection,
              cameraSource: this.cameraSource,
              getPipeline: () => this.getPipeline(),
              getEngines: () => this.getEngines(),
              notify: () => this.notify(),
            },
            this.preLabMisfireSnapshots,
          );
          this.labController = ctrl;
          this.preLabMisfireSnapshots = [];
          this.notify();
          return ctrl;
        })
        .catch(() => {
          if (this.labControllerPromise === pending) {
            this.labControllerPromise = null;
          }
          return null;
        });
      this.labControllerPromise = pending;
    }
    return this.labControllerPromise;
  }

  private buildStateSnapshot(): TrackerStoreState {
    const pd = this.projectsDefaults;
    const conn = this.connection;
    const cam = this.cameraSource;
    const lab = this.labController ? this.labController.getSnapshot() : INITIAL_LAB_SNAPSHOT;
    const blackmagicLive = conn.getBlackmagicLive();
    const mjpegUrl =
      cam.running &&
      (pd.config.sourceKind === "native-ane" ||
        (pd.config.sourceKind === "blackmagic" && blackmagicLive))
        ? this.serviceClient.videoStreamUrl(conn.mjpegNonce, "view")
        : null;

    return {
      running: cam.running,
      videoStream: cam.videoStream,
      mjpegUrl,
      previewSource: cam.previewSource,
      sourceLabel: cam.sourceLabel,
      error: cam.error,
      channel: this.channel,
      config: pd.config,
      webcamDevices: cam.webcamDevices,
      selectedWebcamId: cam.selectedWebcamId,
      phoneQr: cam.phoneQr,
      serviceHealth: conn.serviceHealth,
      serviceConnected: conn.isServiceOnline(),
      qaRevision: conn.qaRevision,
      latestProjectReadouts: conn.latestProjectReadouts,
      latestTrainerEvent: conn.latestTrainerEvent,
      serviceState: conn.serviceState,
      sseConnected: conn.sseConnected,
      controlTransport: conn.controlTransport,
      bridgeStarting: conn.bridgeStarting,
      bridgeLocalSupported: conn.bridgeLocalSupported,
      blackmagicDoctor: conn.blackmagicDoctor,
      blackmagicLive,
      blackmagicBusy: conn.blackmagicBusy,
      blackmagicNote: conn.blackmagicNote,
      blackmagicError: conn.blackmagicError,
      blackmagicSettingsQrUrl: this.isStandalone ? "" : this.serviceClient.settingsQrUrl(conn.mjpegNonce),
      engines: this.getEngines(),
      summary: cam.summary,
      recordingClip: cam.recordingClip,
      recordedFramesCount: cam.recordedFramesCount,
      replayingClip: cam.replayingClip,
      projects: pd.projects,
      activeProject: pd.activeProject,
      activeRecipe: pd.activeRecipe,
      studioUrl: this.isStandalone
        ? ""
        : this.serviceClient.studioUrl(
            pd.activeProject
              ? { tab: "powering", project: pd.activeProject.id }
              : { tab: "powering" },
          ),
      defaults: pd.defaults,
      activeConsumerStack: pd.activeConsumerStack,
      session: pd.session,
      sessionDirtyDiff: pd.sessionDirtyDiff,
      recordedScenario: cam.recordedScenario,
      playbackPlaying: cam.playbackPlaying,
      playbackTimeSec: cam.playbackTimeSec,
      playbackDurationSec: cam.playbackDurationSec,
      playbackSpeed: cam.playbackSpeed,
      playbackLoop: cam.playbackLoop,
      videoEnded: cam.videoEnded,
      recordedPhaseLabel: cam.recordedPhaseLabel,
      uploadedVideoName: cam.uploadedVideoName,
      activeVaultClipId: cam.activeVaultClipId,
      activeVaultTraceUrl: cam.activeVaultTraceUrl,
      capturedClipReady: cam.capturedClipReady,
      capturingVideoClip: cam.capturingVideoClip,
      activeSuiteId: lab.activeSuiteId,
      activeDynamicSuite: lab.activeDynamicSuite,
      activeMethodId: lab.activeMethodId,
      abcMethods: lab.abcMethods,
      abcMetrics: lab.abcMetrics,
      abcWinner: lab.abcWinner,
      abcBenchmarkRunning: lab.abcBenchmarkRunning,
      abcBenchmarkStage: lab.abcBenchmarkStage,
      abcBenchmarkPhase: lab.abcBenchmarkPhase,
      ghostCompareEnabled: lab.ghostCompareEnabled,
      splitWipeEnabled: pd.config.calibration.splitWipeEnabled,
      splitWipeX: pd.config.calibration.splitWipeX,
      productProfiles: pd.productProfiles,
      activeProductProfile: pd.activeProductProfile,
      backendModels: conn.backendModels,
      installingModelKey: conn.installingModelKey,
      vlmAnswer: lab.vlmAnswer,
      vlmEngineId: lab.vlmEngineId,
      vlmLatencyMs: lab.vlmLatencyMs,
      vlmLoading: lab.vlmLoading,
      groundingLoading: lab.groundingLoading,
      scene3dLoading: lab.scene3dLoading,
      frontierError: lab.frontierError,
      requestedSignals: cam.requestedSignals,
      manualRequestedSignals: cam.manualRequestedSignals,
      audioVadActive: cam.audioVadActive,
      audioVadError: cam.audioVadError,
      backendBenchResults: lab.backendBenchResults,
      backendBenchRunning: lab.backendBenchRunning,
      backendBenchAtMs: lab.backendBenchAtMs,
      testedDomains: cam.testedDomains,
      uxProfiles: pd.uxProfiles,
      activeUxProfile: pd.activeUxProfile,
      neutralCalibrating: cam.neutralCalibrating,
      neutralCalibrated: cam.neutralCalibrated,
      neutralCalibrationProgress: cam.neutralCalibrationProgress,
      misfireSnapshots: this.labController
        ? lab.misfireSnapshots
        : this.preLabMisfireSnapshots,
      isStandalone: this.isStandalone,
      serviceUrl: this.serviceUrl,
    };
  }

  private notify(): void {
    if (this.disposed) return;
    if (this.mounted) {
      this.connection.scheduleRouterConfigSync();
    }
    this.stateSnapshot = this.buildStateSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getState = (): TrackerStoreState => {
    return this.stateSnapshot;
  };

  /**
   * Strictly referentially stable SSR snapshot required by React 19 / Next.js 16 `useSyncExternalStore`.
   */
  getServerState = (): TrackerStoreState => {
    return this.serverSnapshot;
  };

  mount(): void {
    if (this.mounted) return;
    this.disposed = false;
    this.unmounted = false;
    this.mounted = true;
    this.cameraSource.onMount();
    this.projectsDefaults.subscribeExternalStores();
    this.connection.mount();
  }

  updateProjectManifest(nextProject?: SpatialProjectManifest): void {
    if (this.projectsDefaults.updateProjectManifest(nextProject)) {
      this.connection.onProjectManifestChanged();
    }
  }

  /**
   * Reversible teardown for React `useEffect` cleanup (safe under React 19 StrictMode
   * double-mount: preserves `useSyncExternalStore` subscribers and allows clean remount).
   */
  unmount(): void {
    if (!this.mounted) return;
    this.lifeEpoch += 1;
    this.mounted = false;
    this.unmounted = true;
    this.labController?.dispose();
    this.labController = null;
    this.labControllerPromise = null;
    this.cameraSource.dispose();
    this.connection.dispose();
    this.projectsDefaults.dispose();
    this.pipeline?.dispose();
    this.pipeline = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.lifeEpoch += 1;
    this.disposed = true;
    this.unmounted = true;
    this.mounted = false;
    this.labController?.dispose();
    this.labController = null;
    this.labControllerPromise = null;
    this.cameraSource.dispose();
    this.connection.dispose();
    this.projectsDefaults.dispose();
    this.pipeline?.dispose();
    this.pipeline = null;
    this.listeners.clear();
  }

  private buildStableActions(): TrackerStoreActions {
    const pd = this.projectsDefaults;
    const conn = this.connection;
    const cam = this.cameraSource;

    const actions: TrackerStoreActions = {
      // Powered Projects Registry
      refreshProjects: () => pd.refreshProjects(),
      setProjectModelOverride: (projectId, categoryId, modelId) =>
        pd.setProjectModelOverride(projectId, categoryId, modelId),
      setProjectProductionModel: (projectId, categoryId, modelId) =>
        pd.setProjectProductionModel(projectId, categoryId, modelId),
      setProjectRecipe: (projectId, recipe) => pd.setProjectRecipe(projectId, recipe),
      setActiveRecipe: (recipe) => pd.setActiveRecipe(recipe),
      writeProjectDefaultsToRepo: (projectId, opts) =>
        pd.writeProjectDefaultsToRepo(projectId, opts),
      reloadProjectDefaultsFromRepo: (projectId) => pd.reloadProjectDefaultsFromRepo(projectId),
      spawnProject: (payload) => pd.spawnProject(payload),
      enterProjectSandbox: (projectId) => pd.enterProjectSandbox(projectId),
      applySessionToProject: (projectId) => pd.applySessionToProject(projectId),
      setProjectGestureBinding: (projectId, actionId, primitiveId) =>
        pd.setProjectGestureBinding(projectId, actionId, primitiveId),
      setProjectGestureEnabled: (projectId, actionId, enabled) =>
        pd.setProjectGestureEnabled(projectId, actionId, enabled),
      setProjectPresetStack: (projectId, stackId) => pd.setProjectPresetStack(projectId, stackId),
      resetProjectDefaults: (projectId) => pd.resetProjectDefaults(projectId),
      removeProject: (projectId) => pd.removeProject(projectId),

      // Canonical 3-Tier Defaults
      setCategoryDefault: (categoryId, modelId) => pd.setCategoryDefault(categoryId, modelId),
      setActiveConsumerStack: (stackId) => pd.setActiveConsumerStack(stackId),
      saveStack: (stack) => pd.saveStack(stack),
      deleteStack: (stackId) => pd.deleteStack(stackId),
      pinStackModel: (stackId, categoryId, modelId) =>
        pd.pinStackModel(stackId, categoryId, modelId),
      unpinStackModel: (stackId, categoryId) => pd.unpinStackModel(stackId, categoryId),
      setStackGestureBinding: (stackId, actionId, gestureId) =>
        pd.setStackGestureBinding(stackId, actionId, gestureId),
      setStackGestureEnabled: (stackId, actionId, enabled) =>
        pd.setStackGestureEnabled(stackId, actionId, enabled),
      setDefaultModelParams: (targetId, patch) => pd.setDefaultModelParams(targetId, patch),
      setDefaultStackActionShapers: (stackId, patch) =>
        pd.setDefaultStackActionShapers(stackId, patch),
      setDefaultStackModelParamOverride: (stackId, targetId, patch) =>
        pd.setDefaultStackModelParamOverride(stackId, targetId, patch),
      resetDefaults: () => pd.resetDefaults(),

      // Ephemeral Non-Destructive Lab Session
      enterSoloGym: (categoryId) => pd.enterSoloGym(categoryId),
      enterStackGym: (stackId) => pd.enterStackGym(stackId),
      enterSandbox: (fromStackId) => pd.enterSandbox(fromStackId),
      soloSessionCategory: (categoryId) => pd.soloSessionCategory(categoryId),
      clearSessionCategories: () => pd.clearSessionCategories(),
      handoffSandboxToGym: () => pd.handoffSandboxToGym(),
      exitLabSession: () => pd.exitLabSession(),
      switchSessionModel: (categoryId, modelId) => pd.switchSessionModel(categoryId, modelId),
      retryCategoryModel: async (categoryId: CategoryId, modelId: string) => {
        const epoch = this.lifeEpoch;
        if (isBackendEngineId(modelId)) {
          const health = await conn.probeService({ silent: false });
          if (this.disposed || this.unmounted || epoch !== this.lifeEpoch) return;
          if (health?.ok) {
            this.getPipeline().handleServiceStateTransition("online");
          }
        }
        if (this.disposed || this.unmounted || epoch !== this.lifeEpoch) return;
        pd.switchSessionModel(categoryId, modelId);
      },
      toggleSessionCategory: (categoryId, enabled) => pd.toggleSessionCategory(categoryId, enabled),
      flipSessionGesture: (actionId, gestureId) => pd.flipSessionGesture(actionId, gestureId),
      toggleSessionGesture: (actionId, enabled) => pd.toggleSessionGesture(actionId, enabled),
      updateSessionModelParams: (targetId, patch) => pd.updateSessionModelParams(targetId, patch),
      updateSessionActionShapers: (patch) => pd.updateSessionActionShapers(patch),
      applyServingPreset: (categoryId, modelId, preset, scope) =>
        pd.applyServingPreset(categoryId, modelId, preset, scope),
      revertSession: () => pd.revertSession(),
      saveSessionAsCategoryDefault: (categoryId) => pd.saveSessionAsCategoryDefault(categoryId),
      saveSessionToStack: (targetStackId, newStackName) =>
        pd.saveSessionToStack(targetStackId, newStackName),
      registerCustomModel: (payload) => conn.registerCustomModel(payload),

      // Camera & Media Sources
      start: (overrideSource) => cam.start(overrideSource),
      smartStart: () => cam.smartStart(),
      preloadModels: async () => {
        if (this.disposed || this.unmounted) return;
        const cfg = pd.config;
        const tasks: Array<Promise<unknown>> = [
          this.getPipeline().preloadActiveModels(cfg),
        ];
        // Also pre-warm :8770 backend engines (ANE worker, CoreML depth, Python MP hands) if online
        const backendEngines = Object.values(cfg.router)
          .filter((slot) => slot?.enabled && isBackendEngineId(slot.primaryEngineId))
          .map((slot) => slot.primaryEngineId);
        if (backendEngines.length > 0) {
          tasks.push(
            this.serviceClient.warmup(backendEngines).catch(() => null),
          );
        }
        await Promise.allSettled(tasks);
      },
      stop: () => cam.stop(),
      setSourceKind: (next) => cam.setSourceKind(next),
      selectWebcamDevice: (deviceId) => cam.selectWebcamDevice(deviceId),
      refreshWebcamDevices: () => cam.refreshWebcamDevices(),
      startPhoneQrRoom: (forceNew) => cam.startPhoneQrRoom(forceNew),

      // Router / Layers / Calibration
      updateSlot: (modality, patch) => cam.updateSlot(modality, patch),
      updateRouterBatch: (routingPatch) => cam.updateRouterBatch(routingPatch),
      updateLayers: (patch) => cam.updateLayers(patch),
      toggleLayer: (layer) => cam.toggleLayer(layer),
      updateCalibration: (patch) => cam.updateCalibration(patch),
      resetConfig: () => cam.resetConfig(),

      // Local Router & Blackmagic
      probeService: (opts) => conn.probeService(opts),
      startLocalService: () => conn.startLocalService(),
      stopLocalService: () => conn.stopLocalService(),
      connectBlackmagic: () => conn.connectBlackmagic(),
      restartBlackmagic: (resetPhoneStream) => conn.restartBlackmagic(resetPhoneStream),
      setBlackmagicPhoneHost: (host) => conn.setBlackmagicPhoneHost(host),
      discoverBlackmagicPhone: () => conn.connectBlackmagic(),
      applyBlackmagicProjectorPreset: () => conn.applyBlackmagicProjectorPreset(),
      actBlackmagicPhone: (action, value) => conn.actBlackmagicPhone(action, value),
      refreshBlackmagicStream: () => conn.refreshBlackmagicStream(),

      // Recorded Footage & Clip Replay
      startClipRecording: () => cam.startClipRecording(),
      stopClipRecording: () => cam.stopClipRecording(),
      toggleClipReplay: () => cam.toggleClipReplay(),
      selectRecordedScenario: (id) => cam.selectRecordedScenario(id),
      setPlaybackPlaying: (playing) => cam.setPlaybackPlaying(playing),
      seekPlayback: (timeSec) => cam.seekPlayback(timeSec),
      restartPlayback: () => cam.restartPlayback(),
      setPlaybackSpeed: (speed) => cam.setPlaybackSpeed(speed),
      setPlaybackLoop: (loop) => cam.setPlaybackLoop(loop),
      loadUploadedVideoFile: (file) => cam.loadUploadedVideoFile(file),
      loadVideoUrl: (url, name, opts) => cam.loadVideoUrl(url, name, opts),
      loadVaultClip: (opts) => cam.loadVaultClip(opts),
      captureWebcamVideoClip: (durationMs) => cam.captureWebcamVideoClip(durationMs),
      getPlaybackTimeSec: () => this.getPipeline().playbackTimeSec,

      // Lazy Lab / A/B/C Comparison
      selectAbcSuite: (suiteId, autoLoadScenario) => {
        if (this.labController) {
          this.labController.selectAbcSuite(suiteId, autoLoadScenario);
          return;
        }
        void this.ensureLabController().then((ctrl) =>
          ctrl?.selectAbcSuite(suiteId, autoLoadScenario),
        );
      },
      selectDynamicCompareSuite: (kind, targetId, dimensionId) => {
        if (this.labController) {
          this.labController.selectDynamicCompareSuite(kind, targetId, dimensionId);
          return;
        }
        void this.ensureLabController().then((ctrl) =>
          ctrl?.selectDynamicCompareSuite(kind, targetId, dimensionId),
        );
      },
      selectMethod: (id) => {
        if (this.labController) {
          this.labController.selectMethod(id);
          return;
        }
        void this.ensureLabController().then((ctrl) => ctrl?.selectMethod(id));
      },
      updateMethod: (id, patch) => {
        if (this.labController) {
          this.labController.updateMethod(id, patch);
          return;
        }
        void this.ensureLabController().then((ctrl) => ctrl?.updateMethod(id, patch));
      },
      runAbcBenchmark: async (opts) => {
        const ctrl = await this.ensureLabController();
        if (!ctrl) return;
        return ctrl.runAbcBenchmark(opts);
      },
      cancelAbcBenchmark: () => {
        this.labController?.cancelAbcBenchmark();
      },
      applyWinnerMethod: () => {
        if (this.labController) {
          this.labController.applyWinnerMethod();
          return;
        }
        void this.ensureLabController().then((ctrl) => ctrl?.applyWinnerMethod());
      },
      resetAbcMetrics: () => {
        if (this.labController) {
          this.labController.resetAbcMetrics();
          return;
        }
        void this.ensureLabController().then((ctrl) => ctrl?.resetAbcMetrics());
      },
      setGhostCompareEnabled: (enabled) => {
        if (this.labController) {
          this.labController.setGhostCompareEnabled(enabled);
          return;
        }
        void this.ensureLabController().then((ctrl) => ctrl?.setGhostCompareEnabled(enabled));
      },
      setSplitWipeEnabled: (enabled) => cam.updateCalibration({ splitWipeEnabled: enabled }),
      setSplitWipeX: (x) =>
        cam.updateCalibration({ splitWipeX: Math.max(0.08, Math.min(0.92, x)) }),
      exportScorecardMarkdown: () => {
        if (this.labController) {
          return this.labController.exportScorecardMarkdown();
        }
        return "# Spatial Tracker Evaluation Scorecard\n\nNo A/B/C benchmark samples captured yet.";
      },

      // Legacy Product Profile & Stack Recipe
      applyProductProfileById: (profileId) => pd.applyProductProfileById(profileId),
      promoteWinnerToProductProfile: (targetProfileId) =>
        this.labController
          ? this.labController.promoteWinnerToProductProfile(targetProfileId)
          : null,
      exportProductProfileSnippet: (profileId) => pd.exportFullStackRecipe(profileId),
      exportFullStackRecipe: (profileId) => pd.exportFullStackRecipe(profileId),

      // Subject Lock & Backend Models
      setOperatorLockMode: (mode) =>
        cam.updateCalibration({
          operatorLockMode: mode,
          pinnedSubjectId:
            mode === "pinned-subject" ? pd.config.calibration.pinnedSubjectId : null,
        }),
      pinSubject: (trackId) =>
        cam.updateCalibration({
          operatorLockMode: trackId ? "pinned-subject" : "auto-active",
          pinnedSubjectId: trackId,
        }),
      installBackendModel: (key) => conn.installBackendModel(key),

      // Lazy Frontier & Hardware Benchmark Actions
      queryVlm: async (prompt, explicitEngineId, opts) => {
        const ctrl = await this.ensureLabController();
        if (!ctrl) return;
        return ctrl.queryVlm(prompt, explicitEngineId, opts);
      },
      queryGrounding: async (prompt, explicitEngineId) => {
        const ctrl = await this.ensureLabController();
        if (!ctrl) return;
        return ctrl.queryGrounding(prompt, explicitEngineId);
      },
      reverseGroundAt: async (nx, ny, explicitEngineId) => {
        const ctrl = await this.ensureLabController();
        if (!ctrl) return;
        return ctrl.reverseGroundAt(nx, ny, explicitEngineId);
      },
      setObjectExemplar: async (bbox, label) => {
        const ctrl = await this.ensureLabController();
        if (!ctrl) return false;
        return ctrl.setObjectExemplar(bbox, label);
      },
      exportScene3dPly: async () => {
        const ctrl = await this.ensureLabController();
        if (!ctrl) return { ok: false, error: "Tracker store unmounted" };
        return ctrl.exportScene3dPly();
      },
      seedPointTrack: async (nx, ny, opts) => {
        const ctrl = await this.ensureLabController();
        if (!ctrl) return;
        return ctrl.seedPointTrack(nx, ny, opts);
      },
      captureScene3d: async (explicitEngineId) => {
        const ctrl = await this.ensureLabController();
        if (!ctrl) return;
        return ctrl.captureScene3d(explicitEngineId);
      },
      runBackendHardwareBenchmark: async () => {
        const ctrl = await this.ensureLabController();
        if (!ctrl) return [];
        return ctrl.runBackendHardwareBenchmark();
      },
      fetchBackendAudit: () => conn.fetchBackendAudit(),

      // Requested Signals & Audio VAD
      setRequestedSignals: (signals) => cam.setRequestedSignals(signals),
      setAutoRequestedSignals: (scopeKey, signals) =>
        cam.setAutoRequestedSignals(scopeKey, signals),
      toggleManualRequestedSignal: (signalKey) => cam.toggleManualRequestedSignal(signalKey),
      startAudioVad: () => cam.startAudioVad(),
      stopAudioVad: () => cam.stopAudioVad(),

      // UX Profiles
      selectUxProfile: (id) => pd.selectUxProfile(id),
      updateActiveUxProfile: (updater) => pd.updateActiveUxProfile(updater),
      saveUxProfileAs: (name) => pd.saveUxProfileAs(name),
      deleteUxProfile: (id) => pd.deleteStack(id),
      resetActiveUxProfile: () => pd.revertSession(),
      exportUxProfileJson: () => pd.exportUxProfileJson(),
      importUxProfileJson: (jsonText) => pd.importUxProfileJson(jsonText),

      // Calibration & Misfire Flight Recorder
      calibrateNeutral: (durationMs, leadInMs) => cam.calibrateNeutral(durationMs, leadInMs),
      setArenaHitContext: (ctx) => cam.setArenaHitContext(ctx),
      captureMisfireSnapshot: (note = "Marked misfire"): MisfireFlightSnapshot => {
        if (this.labController) {
          return this.labController.captureMisfireSnapshot(note);
        }
        const samples = this.getPipeline().getFlightSamples();
        const ux = pd.activeUxProfile;
        const snap: MisfireFlightSnapshot = {
          id: `misfire-${Date.now().toString(36)}`,
          capturedAtIso: new Date().toISOString(),
          note,
          profileId: ux.id,
          profileName: ux.name,
          diagnosis: diagnoseFlightSamples(samples),
          samples,
        };
        this.preLabMisfireSnapshots = [snap, ...this.preLabMisfireSnapshots].slice(0, 12);
        this.notify();
        return snap;
      },
      clearMisfireSnapshots: () => {
        if (this.labController) {
          this.labController.clearMisfireSnapshots();
          return;
        }
        this.preLabMisfireSnapshots = [];
        this.notify();
      },
    };

    return Object.freeze(actions);
  }
}
