import type { MutableSpatialStreamChannel } from "../../channel";
import { captureSandboxDraft, getActiveSessionCategories } from "../../core/session-store";
import {
  ABC_SUITES,
  AbcBenchmarkCollector,
  applyMethodToConfig,
  buildEvaluationScorecardMarkdown,
  buildSandboxStackCompareSuite,
  buildSoloCompareSuite,
  buildStackCompareSuite,
  createEmptyMetricsMap,
  DEFAULT_ABC_METHODS,
  pickAbcWinner,
  type DynamicCompareSuite,
} from "../../processors/abc-benchmark";
import type {
  AbcMethodMetrics,
  AbcMethodProfile,
  AbcSlotId,
  AbcSuiteId,
  CategoryId,
  ModalityId,
  RouterEngineDescriptor,
  SpatialProductProfile,
} from "../../protocol";
import type { SpatialTrackerServiceClient } from "../../sources/backend-client";
import { BUILTIN_RECORDED_SCENARIOS } from "../../sources/recorded-video-source";
import {
  diagnoseFlightSamples,
  type MisfireFlightSnapshot,
  type SpatialRuntimePipeline,
} from "../frame-pipeline";
import type { CameraSourceController } from "./camera-source-controller";
import type { ConnectionController } from "./connection-controller";
import {
  stackToLegacyProductProfile,
  type ProjectsDefaultsController,
} from "./projects-defaults-controller";
import type { BackendHardwareBenchResult } from "./types";

export interface LabBenchmarkHost {
  readonly channel: MutableSpatialStreamChannel;
  readonly serviceClient: SpatialTrackerServiceClient;
  readonly projectsDefaults: ProjectsDefaultsController;
  readonly connection: ConnectionController;
  readonly cameraSource: CameraSourceController;
  getPipeline: () => SpatialRuntimePipeline;
  getEngines: () => readonly RouterEngineDescriptor[];
  notify: () => void;
}

export interface LabStateSnapshot {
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
  vlmAnswer: string | null;
  vlmEngineId: string | null;
  vlmLatencyMs: number | null;
  vlmLoading: boolean;
  groundingLoading: boolean;
  scene3dLoading: boolean;
  frontierError: string | null;
  backendBenchResults: BackendHardwareBenchResult[];
  backendBenchRunning: boolean;
  backendBenchAtMs: number | null;
  misfireSnapshots: MisfireFlightSnapshot[];
}

/**
 * Lazily imported Lab / Compare / Frontier / Hardware Benchmark controller.
 *
 * Only loaded via dynamic `import()` when a Studio/Lab mode or frontier/benchmark action
 * is used — lightweight consumer apps never download or parse the 2,000-line `abc-benchmark` module.
 */
export class LabBenchmarkController {
  public readonly abcCollector = new AbcBenchmarkCollector();

  public activeSuiteId: AbcSuiteId = "hands";
  public activeDynamicSuite: DynamicCompareSuite | null = null;
  public activeMethodId: AbcSlotId = "A";
  public abcMethods: Record<AbcSlotId, AbcMethodProfile> = DEFAULT_ABC_METHODS;
  public abcMetrics: Record<AbcSlotId, AbcMethodMetrics> = createEmptyMetricsMap("hands");
  public abcWinner: { winnerId: AbcSlotId; reason: string } | null = null;
  public abcBenchmarkRunning = false;
  public abcBenchmarkStage: AbcSlotId | null = null;
  public abcBenchmarkPhase: "warming" | "measuring" | null = null;
  public ghostCompareEnabled = false;

  public vlmAnswer: string | null = null;
  public vlmEngineId: string | null = null;
  public vlmLatencyMs: number | null = null;
  public vlmLoading = false;
  public groundingLoading = false;
  public scene3dLoading = false;
  public frontierError: string | null = null;

  public backendBenchResults: BackendHardwareBenchResult[] = [];
  public backendBenchRunning = false;
  public backendBenchAtMs: number | null = null;
  public misfireSnapshots: MisfireFlightSnapshot[] = [];

  private abcBenchmarkAbort = false;
  private abcMetricsSig = "";

  constructor(
    private readonly host: LabBenchmarkHost,
    initialMisfireSnapshots: MisfireFlightSnapshot[] = [],
  ) {
    this.misfireSnapshots = initialMisfireSnapshots;
    this.host.getPipeline().abcCollector = this.abcCollector;
  }

  getSnapshot(): LabStateSnapshot {
    return {
      activeSuiteId: this.activeSuiteId,
      activeDynamicSuite: this.activeDynamicSuite,
      activeMethodId: this.activeMethodId,
      abcMethods: this.abcMethods,
      abcMetrics: this.abcMetrics,
      abcWinner: this.abcWinner,
      abcBenchmarkRunning: this.abcBenchmarkRunning,
      abcBenchmarkStage: this.abcBenchmarkStage,
      abcBenchmarkPhase: this.abcBenchmarkPhase,
      ghostCompareEnabled: this.ghostCompareEnabled,
      vlmAnswer: this.vlmAnswer,
      vlmEngineId: this.vlmEngineId,
      vlmLatencyMs: this.vlmLatencyMs,
      vlmLoading: this.vlmLoading,
      groundingLoading: this.groundingLoading,
      scene3dLoading: this.scene3dLoading,
      frontierError: this.frontierError,
      backendBenchResults: this.backendBenchResults,
      backendBenchRunning: this.backendBenchRunning,
      backendBenchAtMs: this.backendBenchAtMs,
      misfireSnapshots: this.misfireSnapshots,
    };
  }

  private recomputeWinner(): void {
    this.abcWinner = pickAbcWinner(
      this.abcMetrics,
      this.activeDynamicSuite?.targetDimensionId ?? null,
    );
  }

  handlePipelineAbcMetrics(metrics: Record<AbcSlotId, AbcMethodMetrics> | null): void {
    if (!metrics) return;
    const abcSig = (["A", "B", "C"] as const)
      .map((k) => {
        const m = metrics[k];
        return m ? `${k}:${m.frames}:${m.avgFps}:${m.avgLatencyMs}:${m.score}` : k;
      })
      .join("|");
    if (abcSig === this.abcMetricsSig) return;
    this.abcMetricsSig = abcSig;
    this.abcMetrics = metrics;
    this.recomputeWinner();
  }

  abortBenchmarkOnStop(): void {
    this.abcBenchmarkAbort = true;
    this.abcBenchmarkRunning = false;
    this.abcBenchmarkStage = null;
    this.abcBenchmarkPhase = null;
  }

  selectMethod(id: AbcSlotId): void {
    this.activeMethodId = id;
    const method = this.abcMethods[id];
    if (!method) {
      this.host.notify();
      return;
    }
    const availIds = new Set(
      this.host.connection.backendEngines.filter((e) => e.available).map((e) => e.id),
    );
    const pd = this.host.projectsDefaults;
    const applied = applyMethodToConfig(pd.config, method, availIds, { isolate: true });
    if (pd.session.mode !== "consumer") {
      const prev = pd.session;
      const preservedDraft =
        prev.mode === "sandbox" ? captureSandboxDraft(prev) : prev.sandboxDraft;
      pd.commitSession({
        ...prev,
        mode: "compare",
        sandboxDraft: preservedDraft,
        router: applied.router,
        layers: applied.layers,
        calibration: applied.calibration,
      });
    } else {
      pd.persistStoredConfig(() => applied);
    }
    this.host.getPipeline().flushAllCategories(applied.router);
    this.host.cameraSource.scheduleNativeAneReconfig();
    this.host.notify();
  }

  updateMethod(id: AbcSlotId, patch: Partial<AbcMethodProfile>): void {
    this.abcMethods = {
      ...this.abcMethods,
      [id]: { ...this.abcMethods[id], ...patch },
    };
    this.host.notify();
    if (this.activeMethodId === id) {
      setTimeout(() => this.selectMethod(id), 0);
    }
  }

  selectAbcSuite(suiteId: AbcSuiteId, autoLoadScenario = false): void {
    const suite = ABC_SUITES[suiteId];
    if (!suite) return;
    this.activeSuiteId = suiteId;
    this.activeDynamicSuite = null;
    this.abcMethods = suite.methods;
    this.abcCollector.setSuite(suiteId);
    this.abcMetricsSig = "";
    this.abcMetrics = createEmptyMetricsMap(suiteId);
    this.recomputeWinner();
    this.selectMethod("A");
    if (autoLoadScenario) {
      void this.host.cameraSource.selectRecordedScenario(suite.recommendedScenario);
    }
  }

  selectDynamicCompareSuite(
    kind: "solo" | "stacked",
    targetId: string,
    dimensionId?: string,
  ): void {
    const pd = this.host.projectsDefaults;
    const engines = [...this.host.getEngines()];
    let dyn: DynamicCompareSuite;
    if (kind === "solo") {
      dyn = buildSoloCompareSuite(targetId, engines, dimensionId);
    } else if (targetId === "__sandbox__") {
      const cur = pd.session;
      const draft = cur.mode === "sandbox" ? captureSandboxDraft(cur) : cur.sandboxDraft;
      const activeCats =
        draft && draft.categories.length > 0 ? draft.categories : getActiveSessionCategories(cur);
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
        defaults: pd.defaults,
        catalog: engines,
      });
    } else {
      const stack =
        pd.defaults.stacks.find((s) => s.id === targetId) ?? pd.defaults.stacks[0];
      dyn = buildStackCompareSuite(stack, pd.defaults, engines);
    }

    const focusCats: CategoryId[] =
      kind === "solo" ? [targetId] : Object.keys(dyn.methods.A.engines ?? {});
    this.activeDynamicSuite = dyn;
    this.activeSuiteId = dyn.suiteId;
    this.abcMethods = dyn.methods;
    this.abcCollector.setSuite(dyn.suiteId, focusCats, dyn.targetDimensionId ?? null);
    this.abcMetricsSig = "";
    this.abcMetrics = createEmptyMetricsMap(dyn.suiteId);
    this.recomputeWinner();
    this.selectMethod("A");
  }

  resetAbcMetrics(): void {
    this.abcCollector.reset();
    this.abcMetricsSig = "";
    this.abcMetrics = createEmptyMetricsMap(this.activeSuiteId);
    this.recomputeWinner();
    this.host.notify();
  }

  cancelAbcBenchmark(): void {
    this.abcBenchmarkAbort = true;
    this.abcBenchmarkRunning = false;
    this.abcBenchmarkStage = null;
    this.abcBenchmarkPhase = null;
    this.host.notify();
  }

  private async waitForActiveModelsReady(maxWaitMs = 4500): Promise<void> {
    const deadline = Date.now() + maxWaitMs;
    await new Promise((r) => setTimeout(r, 180));
    while (!this.abcBenchmarkAbort && Date.now() < deadline) {
      const enabledCats = Object.entries(this.host.projectsDefaults.config.router)
        .filter(([, s]) => Boolean(s?.enabled))
        .map(([c]) => c);
      if (enabledCats.length === 0) return;
      const rs = this.host.channel.getLatestFrame().routingStatus ?? {};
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
  }

  async runAbcBenchmark(opts?: { onSelectSlot?: (slot: AbcSlotId) => void }): Promise<void> {
    this.abcBenchmarkAbort = false;
    this.abcBenchmarkRunning = true;
    this.host.notify();

    if (!this.host.cameraSource.running) {
      await this.host.cameraSource.start("recorded-video");
    }

    const stages: AbcSlotId[] = ["A", "B", "C"];
    const applySlot = opts?.onSelectSlot ?? ((slot: AbcSlotId) => this.selectMethod(slot));
    const stageMs = 2800;

    for (const slot of stages) {
      if (this.abcBenchmarkAbort) break;
      this.abcBenchmarkStage = slot;
      this.abcBenchmarkPhase = "warming";
      this.host.notify();
      applySlot(slot);
      await this.waitForActiveModelsReady(4500);
      if (this.abcBenchmarkAbort) break;
      this.abcBenchmarkPhase = "measuring";
      this.host.notify();
      if (this.host.projectsDefaults.config.sourceKind === "recorded-video") {
        this.host.cameraSource.seekPlayback(0);
        this.host.cameraSource.setPlaybackPlaying(true);
      }
      this.abcCollector.reset(slot);
      await new Promise((r) => setTimeout(r, stageMs));
      this.abcMetrics = this.abcCollector.snapshot();
      this.recomputeWinner();
      this.host.notify();
    }

    this.abcBenchmarkRunning = false;
    this.abcBenchmarkStage = null;
    this.abcBenchmarkPhase = null;
    if (!this.abcBenchmarkAbort) {
      const snap = this.abcCollector.snapshot();
      this.abcMetrics = snap;
      this.recomputeWinner();
      const win = pickAbcWinner(snap, this.abcCollector.getDimensionId());
      if (win) applySlot(win.winnerId);
    }
    this.host.notify();
  }

  applyWinnerMethod(): void {
    if (this.abcWinner) this.selectMethod(this.abcWinner.winnerId);
  }

  setGhostCompareEnabled(enabled: boolean): void {
    this.ghostCompareEnabled = enabled;
    if (!enabled) this.host.getPipeline().ghostGestureEngine.reset();
    this.host.notify();
  }

  exportScorecardMarkdown(): string {
    const rec = this.host.cameraSource.recordedScenario;
    const scenLabel =
      rec === "uploaded"
        ? (this.host.cameraSource.uploadedVideoName ?? "Uploaded Real Video")
        : rec === "captured"
          ? "Real Webcam Clip (6s)"
          : (BUILTIN_RECORDED_SCENARIOS.find((s) => s.id === rec)?.title ?? rec);
    return buildEvaluationScorecardMarkdown({
      suiteId: this.activeSuiteId,
      scenarioLabel: scenLabel,
      methods: this.abcMethods,
      metrics: this.abcMetrics,
    });
  }

  promoteWinnerToProductProfile(targetProfileId?: string): SpatialProductProfile | null {
    const win = pickAbcWinner(this.abcMetrics);
    if (!win) return null;
    const winnerMethod = this.abcMethods[win.winnerId];
    if (!winnerMethod) return null;
    const pd = this.host.projectsDefaults;
    if (this.activeDynamicSuite?.kind === "solo" && this.activeDynamicSuite.targetCategoryId) {
      const winModel = winnerMethod.engines?.[this.activeDynamicSuite.targetCategoryId as ModalityId];
      if (winModel) pd.setCategoryDefault(this.activeDynamicSuite.targetCategoryId, winModel);
    } else if (this.activeDynamicSuite?.kind === "stacked" && this.activeDynamicSuite.targetStackId) {
      for (const [cat, mid] of Object.entries(winnerMethod.engines ?? {})) {
        if (mid) pd.pinStackModel(this.activeDynamicSuite.targetStackId, cat, mid);
      }
    } else {
      const sid = this.activeSuiteId;
      const winModel = winnerMethod.engines?.[sid as ModalityId];
      if (winModel) pd.setCategoryDefault(sid, winModel);
    }
    const stack =
      pd.defaults.stacks.find(
        (s) => s.id === (targetProfileId ?? pd.defaults.activeConsumerStackId),
      ) ?? pd.defaults.stacks[0];
    return stack ? stackToLegacyProductProfile(stack, pd.defaults) : null;
  }

  // Frontier VLM / Grounding / Exemplar / Scene3D / Point Track / Hardware Benchmark
  async runBackendHardwareBenchmark(): Promise<BackendHardwareBenchResult[]> {
    if (!this.host.connection.serviceHealth?.ok) {
      const h = await this.host.connection.probeService();
      if (!h?.ok) return [];
    }
    this.backendBenchRunning = true;
    this.host.notify();
    try {
      const res = await this.host.serviceClient.runQuickBenchmark();
      const rows = Array.isArray(res.results) ? res.results : [];
      this.backendBenchResults = rows;
      this.backendBenchAtMs = Date.now();
      this.host.cameraSource.setTestedDomains(
        this.host.getPipeline().markTestedDomainsFromBench(rows),
      );
      return rows;
    } catch {
      return [];
    } finally {
      this.backendBenchRunning = false;
      this.host.notify();
    }
  }

  async queryVlm(
    prompt?: string,
    explicitEngineId?: string,
    opts?: { onDemandOnly?: boolean },
  ): Promise<void> {
    if (!this.host.connection.serviceHealth?.ok) {
      this.vlmAnswer = "Local Router (:8770) is offline — start :8770 to run on-device MLX VLM.";
      this.host.notify();
      return;
    }
    const cfg = this.host.projectsDefaults.config;
    const q = prompt?.trim() || cfg.calibration.vlmPrompt;
    const semEngine = explicitEngineId || cfg.router.semantics.primaryEngineId;
    const engineId =
      semEngine.startsWith("backend:mlx-") || semEngine === "backend:moondream2"
        ? semEngine
        : "backend:mlx-smolvlm2";
    // When invoked from an on-demand Spatial Recipe gate, do NOT permanently turn on continuous heavy-lane VLM polling.
    if (!opts?.onDemandOnly) {
      this.host.cameraSource.updateSlot("semantics", { enabled: true, primaryEngineId: engineId });
    }
    this.vlmEngineId = engineId;
    this.vlmLoading = true;
    this.host.notify();
    const t0 = performance.now();
    try {
      let jpegBase64: string | undefined;
      const srcEl = this.host.getPipeline().getActiveSnapshotElement(cfg.sourceKind);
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
      const res = await this.host.serviceClient.queryVlm({ prompt: q, jpegBase64, engineId });
      const dtMs = Math.round(typeof res.ttftMs === "number" ? res.ttftMs : performance.now() - t0);
      this.vlmEngineId = res.engineId ?? engineId;
      this.vlmLatencyMs = dtMs;
      this.vlmAnswer = res.vlmAnswer ?? res.caption ?? res.error ?? "No response";
      if (!res.error) {
        this.host.getPipeline().setSemanticsResult({
          updatedAtMs: Date.now(),
          caption: res.caption ?? null,
          vlmPrompt: q,
          vlmAnswer: res.vlmAnswer ?? res.caption ?? null,
          vlmStats: {
            ttftMs: dtMs,
          },
        });
      }
    } catch (err) {
      this.vlmAnswer = err instanceof Error ? err.message : "VLM query failed";
    } finally {
      this.vlmLoading = false;
      this.host.notify();
    }
  }

  async queryGrounding(prompt?: string, explicitEngineId?: string): Promise<void> {
    const cfg = this.host.projectsDefaults.config;
    const q = prompt?.trim() || cfg.calibration.groundingPrompt || "point to the phone";
    const engineId =
      explicitEngineId || cfg.router.grounding?.primaryEngineId || "backend:mlx-molmo";
    this.host.cameraSource.updateCalibration({ groundingPrompt: q });
    this.frontierError = null;
    this.groundingLoading = true;
    this.host.notify();
    try {
      if (engineId === "browser:florence2-webgpu") {
        const snap = this.host.cameraSource.captureSnapshotData(384, 216);
        if (!snap.rgba) throw new Error("No active camera frame available yet");
        const { runWebGpuGroundingQuery } = await import(
          "../../processors/browser-plugins/webgpu-worker-bridge"
        );
        const res = await runWebGpuGroundingQuery({
          rgba: snap.rgba,
          width: snap.width,
          height: snap.height,
          prompt: q,
          mirrorX: this.host.projectsDefaults.config.calibration.mirrorX,
        });
        this.host.getPipeline().setGroundingResult(res);
        return;
      }
      if (!this.host.connection.serviceHealth?.ok) {
        throw new Error(
          "Local Router (:8770) is offline — start :8770 or switch to Florence-2 WebGPU.",
        );
      }
      const snap = this.host.cameraSource.captureSnapshotData(640, 360);
      const res = await this.host.serviceClient.queryGrounding({
        prompt: q,
        jpegBase64: snap.jpegBase64,
        engineId,
        mirrorX: this.host.projectsDefaults.config.calibration.mirrorX,
      });
      if (!res.ok || !res.grounding) {
        throw new Error(res.error || "Grounding model returned no points");
      }
      this.host.getPipeline().setGroundingResult(res.grounding);
    } catch (err) {
      this.frontierError = err instanceof Error ? err.message : "Visual grounding failed";
    } finally {
      this.groundingLoading = false;
      this.host.notify();
    }
  }

  async reverseGroundAt(nx: number, ny: number, explicitEngineId?: string): Promise<void> {
    const clampedX = Math.max(0.02, Math.min(0.98, nx));
    const clampedY = Math.max(0.02, Math.min(0.98, ny));
    const cfg = this.host.projectsDefaults.config;
    const engineId =
      explicitEngineId || cfg.router.grounding?.primaryEngineId || "backend:mlx-molmo";
    if (!this.host.connection.serviceHealth?.ok) {
      this.frontierError =
        "Local Router (:8770) is offline — start :8770 for click-to-ask reverse grounding.";
      this.host.notify();
      return;
    }
    this.frontierError = null;
    this.groundingLoading = true;
    this.host.notify();
    try {
      const snap = this.host.cameraSource.captureSnapshotData(640, 360);
      const prompt = `What is the object at normalized coordinate (${clampedX.toFixed(2)}, ${clampedY.toFixed(2)})?`;
      const res = await this.host.serviceClient.queryGrounding({
        prompt,
        jpegBase64: snap.jpegBase64,
        engineId,
        mirrorX: cfg.calibration.mirrorX,
        clickPoint: { x: clampedX, y: clampedY },
      });
      if (!res.ok || !res.grounding) {
        throw new Error(res.error || "Reverse grounding returned no match");
      }
      this.host.getPipeline().setGroundingResult(res.grounding);
    } catch (err) {
      this.frontierError = err instanceof Error ? err.message : "Reverse grounding failed";
    } finally {
      this.groundingLoading = false;
      this.host.notify();
    }
  }

  async setObjectExemplar(
    bbox: [number, number, number, number] | null,
    label = "visual-exemplar",
  ): Promise<boolean> {
    if (!this.host.connection.serviceHealth?.ok) {
      this.frontierError =
        "Local Router (:8770) is offline — start :8770 for YOLOE-26 visual prompt tracking.";
      this.host.notify();
      return false;
    }
    this.frontierError = null;
    this.host.notify();
    try {
      const snap = bbox
        ? this.host.cameraSource.captureSnapshotData(640, 360)
        : { jpegBase64: undefined };
      const res = await this.host.serviceClient.setObjectExemplar({
        jpegBase64: snap.jpegBase64,
        bbox: bbox ?? undefined,
        label,
        clear: bbox === null,
        mirrorX: this.host.projectsDefaults.config.calibration.mirrorX,
      });
      return Boolean(res.ok);
    } catch (err) {
      this.frontierError = err instanceof Error ? err.message : "Failed to set visual exemplar";
      this.host.notify();
      return false;
    }
  }

  async seedPointTrack(nx: number, ny: number, opts?: { clear?: boolean }): Promise<void> {
    const clampedX = Math.max(0.02, Math.min(0.98, nx));
    const clampedY = Math.max(0.02, Math.min(0.98, ny));
    this.frontierError = null;
    this.host.cameraSource.updateCalibration({
      trackSeedPoint: opts?.clear ? null : { x: clampedX, y: clampedY },
    });
    const cfg = this.host.projectsDefaults.config;
    const engineId = cfg.router.pointTrack?.primaryEngineId || "browser:point-track-ncc";
    if (engineId.startsWith("backend:") && this.host.connection.serviceHealth?.ok) {
      try {
        const snap = opts?.clear
          ? { jpegBase64: undefined }
          : this.host.cameraSource.captureSnapshotData(640, 360);
        await this.host.serviceClient.seedPointTrack({
          x: clampedX,
          y: clampedY,
          clear: Boolean(opts?.clear),
          jpegBase64: snap.jpegBase64,
          engineId,
          mirrorX: cfg.calibration.mirrorX,
        });
      } catch (err) {
        this.frontierError =
          err instanceof Error ? err.message : "Failed to seed backend point tracker";
        this.host.notify();
      }
    }
  }

  async captureScene3d(explicitEngineId?: string): Promise<void> {
    if (!this.host.connection.serviceHealth?.ok) {
      this.frontierError =
        "Local Router (:8770) is offline — start :8770 to capture a 3D point cloud.";
      this.host.notify();
      return;
    }
    const cfg = this.host.projectsDefaults.config;
    const engineId =
      explicitEngineId || cfg.router.scene3d?.primaryEngineId || "backend:depth-pointcloud-3d";
    this.frontierError = null;
    this.scene3dLoading = true;
    this.host.notify();
    try {
      const snap = this.host.cameraSource.captureSnapshotData(512, 288);
      const res = await this.host.serviceClient.captureScene3d({
        jpegBase64: snap.jpegBase64,
        engineId,
        mirrorX: cfg.calibration.mirrorX,
      });
      if (!res.ok || !res.scene3d) {
        throw new Error(res.error || "3D capture failed");
      }
      this.host.getPipeline().setScene3dResult(res.scene3d);
    } catch (err) {
      this.frontierError = err instanceof Error ? err.message : "3D capture failed";
    } finally {
      this.scene3dLoading = false;
      this.host.notify();
    }
  }

  async exportScene3dPly(): Promise<{
    ok: boolean;
    ply?: string;
    filename?: string;
    pointCount?: number;
    error?: string;
  }> {
    if (!this.host.connection.serviceHealth?.ok) {
      return { ok: false, error: "Local Router (:8770) is offline — start :8770 to export .PLY." };
    }
    try {
      const snap = this.host.cameraSource.captureSnapshotData(512, 288);
      return await this.host.serviceClient.exportScene3dPly({
        jpegBase64: snap.jpegBase64,
        mirrorX: this.host.projectsDefaults.config.calibration.mirrorX,
      });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "PLY export failed" };
    }
  }

  captureMisfireSnapshot(note = "Marked misfire"): MisfireFlightSnapshot {
    const samples = this.host.getPipeline().getFlightSamples();
    const ux = this.host.projectsDefaults.activeUxProfile;
    const snap: MisfireFlightSnapshot = {
      id: `misfire-${Date.now().toString(36)}`,
      capturedAtIso: new Date().toISOString(),
      note,
      profileId: ux.id,
      profileName: ux.name,
      diagnosis: diagnoseFlightSamples(samples),
      samples,
    };
    this.misfireSnapshots = [snap, ...this.misfireSnapshots].slice(0, 12);
    this.host.notify();
    return snap;
  }

  clearMisfireSnapshots(): void {
    this.misfireSnapshots = [];
    this.host.notify();
  }

  dispose(): void {
    this.abcBenchmarkAbort = true;
  }
}
