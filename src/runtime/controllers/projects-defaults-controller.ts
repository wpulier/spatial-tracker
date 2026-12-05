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
} from "../../core/defaults-store";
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
  setProjectProductionModelPure,
  setProjectRecipePure,
  subscribeStoredProjects,
  upsertStoredProject,
  writeStoredProjects,
  type SpatialProjectConfigRecord,
  type SpatialProjectManifest,
} from "../../core/projects-store";
import { getRegistryVersion, mergeModelCatalog, subscribeRegistry } from "../../core/registry";
import { isBackendEngineId } from "../../core/engine-id";
import {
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
} from "../../core/session-store";
import {
  buildServingPresetPatch,
  type ActionShapersConfig,
  type ServingQualityPreset,
} from "../../core/serving-controls";
import {
  BUILTIN_UX_PROFILES,
  type CategoryId,
  type ExperienceActionId,
  type GesturePrimitiveId,
  type ModalityId,
  type RouterEngineDescriptor,
  type RouterSlotConfig,
  type SpatialProductProfile,
  type SpatialTrackerConfig,
  type UxProfileConfig,
} from "../../protocol";
import type { SpatialProjectRecipe } from "../../core/spatial-recipe";
import type { SpatialCoordinateGraph } from "../../core/spatial-transforms";
import type {
  SpatialTrackerServiceClient,
  SpawnProjectRequest,
  SpawnProjectResult,
  WriteProjectDefaultsResult,
} from "../../sources/backend-client";
import {
  getClientConfig,
  getServerConfig,
  subscribeStoredConfig,
  writeStoredConfig,
} from "../config-storage";
import type { SpatialRuntimePipeline } from "../frame-pipeline";
import type { SpatialServiceBridge } from "../service-bridge";

export function stackToLegacyProductProfile(
  stack: StackedSituationDefault,
  defaults: SpatialDefaultsState,
): SpatialProductProfile {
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

export function computeEffectiveRuntime(
  session: LabSessionState,
  defaults: SpatialDefaultsState,
  storedConfig: SpatialTrackerConfig,
  activeProject: SpatialProjectConfigRecord | null = null,
  catalog: readonly RouterEngineDescriptor[] = [],
  opts?: { standalone?: boolean },
): { config: SpatialTrackerConfig; uxProfile: UxProfileConfig } {
  if (session.mode === "consumer") {
    if (activeProject) {
      const resolved = resolveProjectRuntime(defaults, activeProject, catalog, {
        consumerClean: true,
        allowOfflineFallback: true,
        standalone: opts?.standalone,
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

export interface ProjectsDefaultsHost {
  readonly isStandalone?: boolean;
  readonly serviceUrl: string;
  readonly serviceClient: SpatialTrackerServiceClient;
  readonly serviceBridge: SpatialServiceBridge;
  getPipeline: () => SpatialRuntimePipeline;
  isServiceOnline: () => boolean;
  isRunning: () => boolean;
  getEngines: () => readonly RouterEngineDescriptor[];
  probeServiceSilent: () => void;
  scheduleNativeAneReconfig: () => void;
  onEnterLabMode: () => void;
  notify: () => void;
}

export interface DerivedProjectsDefaults {
  defaults: SpatialDefaultsState;
  storedConfig: SpatialTrackerConfig;
  storedProjects: SpatialProjectConfigRecord[];
  projects: SpatialProjectConfigRecord[];
  activeProject: SpatialProjectConfigRecord | null;
  session: LabSessionState;
  activeConsumerStack: StackedSituationDefault;
  sessionDirtyDiff: SessionDirtyDiff;
  config: SpatialTrackerConfig;
  activeUxProfile: UxProfileConfig;
  productProfiles: SpatialProductProfile[];
  activeProductProfile: SpatialProductProfile | null;
  uxProfiles: UxProfileConfig[];
  registryVersion: number;
}

/**
 * Headless controller for 3-tier defaults, stored config, Powered Projects registry,
 * and ephemeral non-destructive Lab sessions (zero React dependencies, zero duplicate refs).
 */
export class ProjectsDefaultsController {
  private readonly standalone: boolean;
  private projectManifest: SpatialProjectManifest | null;
  private fallbackProjectRecord: SpatialProjectConfigRecord | null;
  private standaloneProjectRecord: SpatialProjectConfigRecord | null;

  public defaults: SpatialDefaultsState;
  public storedProjects: SpatialProjectConfigRecord[];
  public storedConfig: SpatialTrackerConfig;
  private ephemeralRecipe: SpatialProjectRecipe | null = null;
  private sandboxProjectId: string | null = null;
  public registryVersion: number;
  public session: LabSessionState;

  // Derived cached view
  public projects: SpatialProjectConfigRecord[] = [];
  public activeProject: SpatialProjectConfigRecord | null = null;
  public activeConsumerStack!: StackedSituationDefault;
  public sessionDirtyDiff!: SessionDirtyDiff;
  public config!: SpatialTrackerConfig;
  public activeUxProfile!: UxProfileConfig;
  public productProfiles: SpatialProductProfile[] = [];
  public activeProductProfile: SpatialProductProfile | null = null;
  public uxProfiles: UxProfileConfig[] = [];

  private lastDefaultsRef: SpatialDefaultsState | null = null;
  private unsubscribers: Array<() => void> = [];
  private disposed = false;

  constructor(
    private readonly host: ProjectsDefaultsHost,
    initialProject?: SpatialProjectManifest,
    useServerSeeds = false,
  ) {
    this.standalone = Boolean(host.isStandalone);
    this.projectManifest = initialProject ?? null;
    this.fallbackProjectRecord = initialProject
      ? manifestToProjectRecord(initialProject, null, 0)
      : null;
    this.standaloneProjectRecord = this.standalone ? this.fallbackProjectRecord : null;

    if (this.standalone) {
      this.defaults = createFactoryDefaultsState();
      this.storedProjects = [];
      this.storedConfig = getServerConfig();
    } else {
      this.defaults = useServerSeeds ? getServerDefaults() : getClientDefaults();
      this.storedProjects = useServerSeeds ? getServerProjects() : getClientProjects();
      this.storedConfig = useServerSeeds ? getServerConfig() : getClientConfig();
    }
    this.registryVersion = useServerSeeds ? 0 : getRegistryVersion();
    this.session = createInitialLabSession(this.defaults, [], "consumer");

    this.recomputeDerived();
  }

  getProjectManifest(): SpatialProjectManifest | null {
    return this.projectManifest;
  }

  resolveProjectUrl(): string | undefined {
    const project = this.projectManifest;
    if (!project) return undefined;
    if (project.url) return project.url;
    if (typeof window === "undefined") return undefined;
    if (project.launchPath) {
      return `${window.location.origin}${project.launchPath.startsWith("/") ? project.launchPath : `/${project.launchPath}`}`;
    }
    return `${window.location.origin}${window.location.pathname}`;
  }

  seedLocalProjectRecord(): void {
    if (this.standalone) return;
    const project = this.projectManifest;
    if (!project) return;
    const pid = project.id.trim().toLowerCase();
    const existing = getClientProjects().find((p) => p.id === pid) ?? null;
    const merged = manifestToProjectRecord({ ...project, url: this.resolveProjectUrl() }, existing);
    upsertStoredProject(merged);
  }

  subscribeExternalStores(): void {
    this.disposed = false;
    if (this.unsubscribers.length > 0) return;

    if (this.standalone) {
      this.unsubscribers.push(
        subscribeRegistry(() => {
          const next = getRegistryVersion();
          if (next !== this.registryVersion) {
            this.registryVersion = next;
            this.host.notify();
          }
        }),
      );
      const clientReg = getRegistryVersion();
      if (clientReg !== this.registryVersion) {
        this.registryVersion = clientReg;
        this.recomputeDerived();
        this.host.notify();
      }
      return;
    }

    this.unsubscribers.push(
      subscribeStoredDefaults(() => {
        const next = getClientDefaults();
        if (next !== this.defaults) {
          this.defaults = next;
          this.recomputeDerived();
          this.host.notify();
        }
      }),
      subscribeStoredProjects(() => {
        const next = getClientProjects();
        if (next !== this.storedProjects) {
          this.storedProjects = next;
          this.recomputeDerived();
          this.host.notify();
        }
      }),
      subscribeStoredConfig(() => {
        const next = getClientConfig();
        if (next !== this.storedConfig) {
          this.storedConfig = next;
          this.recomputeDerived();
          this.host.notify();
        }
      }),
      subscribeRegistry(() => {
        const next = getRegistryVersion();
        if (next !== this.registryVersion) {
          this.registryVersion = next;
          this.host.notify();
        }
      }),
    );

    // Hydrate from client storage if constructed before client localStorage became readable
    const clientDefaults = getClientDefaults();
    const clientProjects = getClientProjects();
    const clientConfig = getClientConfig();
    const clientReg = getRegistryVersion();
    if (
      clientDefaults !== this.defaults ||
      clientProjects !== this.storedProjects ||
      clientConfig !== this.storedConfig ||
      clientReg !== this.registryVersion
    ) {
      this.defaults = clientDefaults;
      this.storedProjects = clientProjects;
      this.storedConfig = clientConfig;
      this.registryVersion = clientReg;
      this.recomputeDerived();
      this.host.notify();
    }

    this.seedLocalProjectRecord();
  }

  updateProjectManifest(nextProject?: SpatialProjectManifest): boolean {
    const next = nextProject ?? null;
    const prev = this.projectManifest;
    if (prev === next) return false;
    const prevKey = prev ? JSON.stringify(prev) : "";
    const nextKey = next ? JSON.stringify(next) : "";
    if (prevKey === nextKey) return false;

    this.projectManifest = next;
    this.fallbackProjectRecord = next ? manifestToProjectRecord(next, null, 0) : null;
    if (this.standalone) {
      this.standaloneProjectRecord = this.fallbackProjectRecord;
    }
    this.recomputeDerived();
    if (!this.standalone && next && typeof window !== "undefined") {
      this.seedLocalProjectRecord();
    }
    this.host.notify();
    return true;
  }

  dispose(): void {
    this.disposed = true;
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
  }

  private recomputeDerived(): void {
    if (!this.projectManifest) {
      this.activeProject = null;
      this.projects = this.storedProjects;
    } else if (this.standalone) {
      this.activeProject = this.standaloneProjectRecord ?? this.fallbackProjectRecord;
      this.projects = this.activeProject ? [this.activeProject] : [];
    } else {
      const pid = this.projectManifest.id.trim().toLowerCase();
      const saved = this.storedProjects.find((p) => p.id === pid);
      this.activeProject = saved ?? this.fallbackProjectRecord;
      this.projects =
        this.activeProject && !this.storedProjects.some((p) => p.id === this.activeProject!.id)
          ? [this.activeProject, ...this.storedProjects]
          : this.storedProjects;
    }

    if (this.lastDefaultsRef !== this.defaults) {
      this.lastDefaultsRef = this.defaults;
      this.activeConsumerStack = getActiveConsumerStack(this.defaults);
      this.productProfiles = this.defaults.stacks.map((s) =>
        stackToLegacyProductProfile(s, this.defaults),
      );
      this.activeProductProfile =
        this.productProfiles.find((p) => p.id === this.defaults.activeConsumerStackId) ??
        this.productProfiles[0] ??
        null;

      const seen = new Set<string>();
      const uxList: UxProfileConfig[] = [];
      for (const p of [
        ...this.defaults.stacks.map((s) => stackToUxProfile(s)),
        ...BUILTIN_UX_PROFILES,
      ]) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        uxList.push(p);
      }
      this.uxProfiles = uxList;
    }

    this.sessionDirtyDiff = computeSessionDirtyDiff(this.session, this.defaults);
    const catalog = this.standalone
      ? mergeModelCatalog([], {})
      : this.host.getEngines();
    const eff = computeEffectiveRuntime(
      this.session,
      this.defaults,
      this.storedConfig,
      this.activeProject,
      catalog,
      { standalone: this.standalone },
    );
    this.config = eff.config;
    this.activeUxProfile = eff.uxProfile;
  }

  commitSession(next: LabSessionState): void {
    this.session = next;
    this.recomputeDerived();
    this.host.notify();
  }

  persistStoredConfig(updater: (prev: SpatialTrackerConfig) => SpatialTrackerConfig): SpatialTrackerConfig {
    const base = this.standalone ? this.storedConfig : getClientConfig();
    const next = updater(base);
    this.storedConfig = next;
    this.recomputeDerived();
    if (!this.standalone) {
      writeStoredConfig(next);
    }
    this.host.notify();
    return next;
  }

  persistDefaults(updater: (prev: SpatialDefaultsState) => SpatialDefaultsState): SpatialDefaultsState {
    const base = this.standalone ? this.defaults : getClientDefaults();
    const next = updater(base);
    this.defaults = next;
    this.recomputeDerived();
    if (!this.standalone) {
      writeStoredDefaults(next);
      if (this.host.isServiceOnline()) {
        void this.host.serviceClient
          .saveDefaults(next as unknown as Record<string, unknown>)
          .catch(() => {});
      }
    }
    this.host.notify();
    return next;
  }

  applyRemoteDefaults(remoteDefaults: Record<string, unknown> | null | undefined): void {
    if (!remoteDefaults || typeof remoteDefaults !== "object") return;
    const normalized = normalizeLoadedDefaults(remoteDefaults as Partial<SpatialDefaultsState>);
    this.defaults = normalized;
    this.recomputeDerived();
    writeStoredDefaults(normalized);
    if (this.session.mode === "consumer" && this.host.isRunning()) {
      this.host.getPipeline().flushAllCategories();
      this.host.scheduleNativeAneReconfig();
    }
    this.host.notify();
  }

  applyRemoteProjects(remoteList: SpatialProjectConfigRecord[] | null | undefined): void {
    if (!Array.isArray(remoteList)) return;
    const prevActive = this.activeProject;
    this.storedProjects = remoteList;
    this.recomputeDerived();
    if (this.sandboxProjectId) {
      const updatedSandboxProj = this.projects.find((p) => p.id === this.sandboxProjectId);
      if (updatedSandboxProj) {
        this.ephemeralRecipe = updatedSandboxProj.recipe ?? null;
      }
    }
    writeStoredProjects(remoteList);
    if (
      this.session.mode === "consumer" &&
      this.host.isRunning() &&
      this.activeProject &&
      (!prevActive || this.activeProject.updatedAtMs !== prevActive.updatedAtMs)
    ) {
      this.host.getPipeline().flushAllCategories();
      this.host.scheduleNativeAneReconfig();
    }
    this.host.notify();
  }

  async refreshProjects(): Promise<void> {
    if (!this.host.isServiceOnline()) return;
    try {
      const res = await this.host.serviceClient.listProjects();
      if (res.ok) {
        if (res.defaults) this.applyRemoteDefaults(res.defaults);
        if (Array.isArray(res.projects)) this.applyRemoteProjects(res.projects);
      }
    } catch {
      // ignore offline probe failure
    }
  }

  private mutateProject(
    projectId: string,
    updater: (prev: SpatialProjectConfigRecord) => SpatialProjectConfigRecord,
    opts?: { flushCategory?: CategoryId | "all"; resetRemote?: boolean },
  ): void {
    const pid = projectId.trim().toLowerCase();
    const current = this.projects.find((p) => p.id === pid);
    if (!current) return;
    const nextRec = updater(current);
    if (this.standalone) {
      this.standaloneProjectRecord = nextRec;
    } else {
      const nextList = upsertStoredProject(nextRec);
      this.storedProjects = nextList;
    }
    this.recomputeDerived();

    if (this.activeProject?.id === pid && this.session.mode === "consumer") {
      if (opts?.flushCategory === "all") {
        this.host.getPipeline().flushAllCategories();
      } else if (opts?.flushCategory) {
        const nextModel =
          nextRec.modelOverrides[opts.flushCategory] ??
          this.defaults.categoryDefaults[opts.flushCategory] ??
          "";
        this.host.getPipeline().flushAndSwitchCategory(opts.flushCategory, nextModel);
      }
      this.host.scheduleNativeAneReconfig();
    }

    if (this.host.isServiceOnline()) {
      const patch: Partial<SpatialProjectConfigRecord> & { reset?: boolean } = opts?.resetRemote
        ? { reset: true }
        : {
            categories: nextRec.categories,
            modelOverrides: nextRec.modelOverrides,
            productionModels: nextRec.productionModels ?? {},
            modelParamOverrides: nextRec.modelParamOverrides,
            actions: nextRec.actions,
            actionBindings: nextRec.actionBindings,
            interactionConfig: nextRec.interactionConfig,
            calibrationOverrides: nextRec.calibrationOverrides,
            actionShapers: nextRec.actionShapers,
            recipe: nextRec.recipe ?? null,
            activeStackId: nextRec.activeStackId,
          };
      void this.host.serviceClient.updateProject(pid, patch).catch(() => {});
    }
    this.host.notify();
  }

  get activeRecipe(): SpatialProjectRecipe | null {
    return this.ephemeralRecipe ?? this.activeProject?.recipe ?? null;
  }

  get activeCoordinateGraph(): SpatialCoordinateGraph | null {
    if (this.sandboxProjectId) {
      const sp = this.projects.find((p) => p.id === this.sandboxProjectId);
      if (sp?.coordinateGraph) return sp.coordinateGraph;
    }
    return this.activeProject?.coordinateGraph ?? null;
  }

  setActiveRecipe(recipe: SpatialProjectRecipe | null): void {
    this.ephemeralRecipe = recipe;
    this.host.notify();
  }

  setProjectRecipe(projectId: string, recipe: SpatialProjectRecipe | null): void {
    this.sandboxProjectId = projectId.trim().toLowerCase();
    this.ephemeralRecipe = recipe;
    this.mutateProject(
      projectId,
      (prev) => setProjectRecipePure(prev, recipe),
    );
  }

  setProjectModelOverride(projectId: string, categoryId: CategoryId, modelId: string | null): void {
    this.mutateProject(
      projectId,
      (prev) => setProjectModelOverridePure(prev, this.defaults, categoryId, modelId),
      { flushCategory: categoryId },
    );
  }

  setProjectProductionModel(
    projectId: string,
    categoryId: CategoryId,
    modelId: string | null | "__auto__",
  ): void {
    this.mutateProject(
      projectId,
      (prev) => setProjectProductionModelPure(prev, categoryId, modelId),
      { flushCategory: this.standalone ? categoryId : undefined },
    );
  }

  async writeProjectDefaultsToRepo(
    projectId: string,
    opts?: {
      expectedBundledHash?: string | null;
      force?: boolean;
      patch?: Partial<SpatialProjectConfigRecord>;
    },
  ): Promise<WriteProjectDefaultsResult> {
    if (this.standalone || !this.host.isServiceOnline()) {
      return { ok: false, error: "Local Spatial Hub (:8770) is offline." };
    }
    const res = await this.host.serviceClient.writeProjectDefaultsToRepo(projectId, opts);
    if (res.ok && Array.isArray(res.projects)) {
      this.applyRemoteProjects(res.projects);
    }
    return res;
  }

  async reloadProjectDefaultsFromRepo(projectId: string): Promise<WriteProjectDefaultsResult> {
    if (this.standalone || !this.host.isServiceOnline()) {
      return { ok: false, error: "Local Spatial Hub (:8770) is offline." };
    }
    const res = await this.host.serviceClient.reloadProjectDefaultsFromRepo(projectId);
    if (res.ok && Array.isArray(res.projects)) {
      this.applyRemoteProjects(res.projects);
    }
    return res;
  }

  async spawnProject(payload: SpawnProjectRequest): Promise<SpawnProjectResult> {
    if (this.standalone || !this.host.isServiceOnline()) {
      return { ok: false, error: "Local Spatial Hub (:8770) is offline." };
    }
    const res = await this.host.serviceClient.spawnProject(payload);
    if (res.ok && Array.isArray(res.projects)) {
      this.applyRemoteProjects(res.projects);
    }
    return res;
  }

  /** Loads a registered project's effective categories, models, params & calibration into a Sandbox session. */
  enterProjectSandbox(projectId: string): void {
    const pid = projectId.trim().toLowerCase();
    const project = this.projects.find((p) => p.id === pid);
    if (!project) {
      this.enterSandbox();
      return;
    }
    this.host.onEnterLabMode();
    const resolved = resolveProjectRuntime(this.defaults, project, this.host.getEngines(), {
      baseCalibration: this.storedConfig.calibration,
      consumerClean: false,
      allowOfflineFallback: false,
    });
    const baseSession = enterSandboxSession(
      this.session,
      this.defaults,
      project.activeStackId ?? undefined,
      this.host.getEngines(),
    );
    const nextSession: LabSessionState = {
      ...baseSession,
      router: resolved.router,
      layers: resolved.layers,
      calibration: resolved.calibration,
      actionBindings: { ...project.actionBindings },
      interactionConfig: {
        ...this.session.interactionConfig,
        ...(project.interactionConfig ?? {}),
      },
      activeStackId: project.activeStackId ?? null,
    };
    this.sandboxProjectId = pid;
    this.ephemeralRecipe = project.recipe ?? null;
    this.syncSessionRouterImmediate(nextSession);
  }

  /** Copies the active Sandbox session's enabled categories, model pins & serving params onto a project record. */
  applySessionToProject(projectId: string): void {
    const pid = projectId.trim().toLowerCase();
    const activeCats = getActiveSessionCategories(this.session);
    const categories: CategoryId[] = activeCats.length > 0 ? activeCats : ["hands"];
    this.mutateProject(
      pid,
      (prev) => {
        const nextOverrides: Partial<Record<CategoryId, string>> = {};
        for (const cat of categories) {
          const eng = this.session.router[cat]?.primaryEngineId;
          if (eng && eng !== this.defaults.categoryDefaults[cat]) {
            nextOverrides[cat] = eng;
          }
        }
        return {
          ...prev,
          categories,
          modelOverrides: nextOverrides,
          modelParamOverrides: { ...(this.session.calibration.modelParams ?? {}) },
          calibrationOverrides: {
            ...(prev.calibrationOverrides ?? {}),
            minCutoffHz: this.session.calibration.minCutoffHz,
            betaSpeed: this.session.calibration.betaSpeed,
            deadzone: this.session.calibration.deadzone,
            pinchThreshold: this.session.calibration.pinchThreshold,
            kinematicFilter: this.session.calibration.kinematicFilter,
            darkRoomBoost: this.session.calibration.darkRoomBoost,
            openVocabPrompts: [...this.session.calibration.openVocabPrompts],
          },
          actionShapers: this.session.calibration.actionShapers
            ? { ...this.session.calibration.actionShapers }
            : prev.actionShapers,
          recipe: this.ephemeralRecipe ?? null,
          updatedAtMs: Math.max(Date.now(), (prev.updatedAtMs || 0) + 1),
        };
      },
      { flushCategory: "all" },
    );
  }

  setProjectGestureBinding(
    projectId: string,
    actionId: ExperienceActionId,
    primitiveId: GesturePrimitiveId,
  ): void {
    this.mutateProject(
      projectId,
      (prev) => setProjectGestureBindingPure(prev, actionId, { enabled: true, primitiveId }),
      { flushCategory: "all" },
    );
  }

  setProjectGestureEnabled(projectId: string, actionId: ExperienceActionId, enabled: boolean): void {
    this.mutateProject(
      projectId,
      (prev) => setProjectGestureBindingPure(prev, actionId, { enabled }),
      { flushCategory: "all" },
    );
  }

  setProjectPresetStack(projectId: string, stackId: string): void {
    this.mutateProject(
      projectId,
      (prev) => applyStackPresetToProjectPure(prev, this.defaults, stackId),
      { flushCategory: "all" },
    );
  }

  resetProjectDefaults(projectId: string): void {
    const manifest =
      this.projectManifest?.id.trim().toLowerCase() === projectId.trim().toLowerCase()
        ? this.projectManifest
        : null;
    this.mutateProject(projectId, (prev) => resetProjectRecordPure(prev, manifest), {
      flushCategory: "all",
      resetRemote: true,
    });
  }

  removeProject(projectId: string): void {
    const pid = projectId.trim().toLowerCase();
    this.storedProjects = removeStoredProject(pid);
    this.recomputeDerived();
    if (this.host.isServiceOnline()) {
      void this.host.serviceClient.deleteProject(pid).catch(() => {});
    }
    this.host.notify();
  }

  // Canonical 3-Tier Defaults Actions
  setCategoryDefault(categoryId: CategoryId, modelId: string): void {
    this.persistDefaults((prev) => setCategoryDefaultPure(prev, categoryId, modelId));
    this.host.getPipeline().flushAndSwitchCategory(categoryId, modelId);
    this.host.scheduleNativeAneReconfig();
  }

  setActiveConsumerStack(stackId: string): void {
    this.persistDefaults((prev) => setActiveConsumerStackPure(prev, stackId));
    if (this.session.mode === "consumer") {
      this.host.getPipeline().flushAllCategories();
      this.host.scheduleNativeAneReconfig();
    }
  }

  saveStack(stack: StackedSituationDefault): void {
    this.persistDefaults((prev) => ({
      ...prev,
      stacks: prev.stacks.some((s) => s.id === stack.id)
        ? prev.stacks.map((s) => (s.id === stack.id ? stack : s))
        : [...prev.stacks, stack],
    }));
  }

  deleteStack(stackId: string): void {
    this.persistDefaults((prev) => deleteCustomStack(prev, stackId));
  }

  pinStackModel(stackId: string, categoryId: CategoryId, modelId: string): void {
    this.persistDefaults((prev) => setStackModelOverridePure(prev, stackId, categoryId, modelId));
    if (this.session.mode !== "consumer" && this.session.activeStackId === stackId) {
      this.commitSession(switchSessionModelPure(this.session, categoryId, modelId));
    }
    this.host.getPipeline().flushAndSwitchCategory(categoryId, modelId);
  }

  unpinStackModel(stackId: string, categoryId: CategoryId): void {
    const next = this.persistDefaults((prev) =>
      setStackModelOverridePure(prev, stackId, categoryId, null),
    );
    const inherited = next.categoryDefaults[categoryId];
    if (inherited && this.session.mode !== "consumer" && this.session.activeStackId === stackId) {
      this.commitSession(switchSessionModelPure(this.session, categoryId, inherited));
    }
    if (inherited) this.host.getPipeline().flushAndSwitchCategory(categoryId, inherited);
  }

  setStackGestureBinding(
    stackId: string,
    actionId: ExperienceActionId,
    gestureId: GesturePrimitiveId,
  ): void {
    const nextDefaults = this.persistDefaults((prev) =>
      setStackActionBindingPure(prev, stackId, actionId, { primitiveId: gestureId, enabled: true }),
    );
    if (this.session.mode !== "consumer" && this.session.activeStackId === stackId) {
      this.commitSession(
        flipSessionGesturePure(this.session, nextDefaults, actionId, {
          primitiveId: gestureId,
          enabled: true,
        }),
      );
    }
  }

  setStackGestureEnabled(stackId: string, actionId: ExperienceActionId, enabled: boolean): void {
    const nextDefaults = this.persistDefaults((prev) =>
      setStackActionBindingPure(prev, stackId, actionId, { enabled }),
    );
    if (this.session.mode !== "consumer" && this.session.activeStackId === stackId) {
      this.commitSession(
        flipSessionGesturePure(this.session, nextDefaults, actionId, { enabled }),
      );
    }
  }

  setDefaultModelParams(targetId: string, patch: Record<string, unknown>): void {
    this.persistDefaults((prev) => setModelParamsPure(prev, targetId, patch));
    this.host.scheduleNativeAneReconfig();
  }

  setDefaultStackActionShapers(stackId: string, patch: Partial<ActionShapersConfig>): void {
    this.persistDefaults((prev) => setStackActionShapersPure(prev, stackId, patch));
  }

  setDefaultStackModelParamOverride(
    stackId: string,
    targetId: string,
    patch: Record<string, unknown> | null,
  ): void {
    this.persistDefaults((prev) => setStackModelParamOverridePure(prev, stackId, targetId, patch));
    this.host.scheduleNativeAneReconfig();
  }

  resetDefaults(): void {
    this.persistDefaults(() => createFactoryDefaultsState());
    this.host.getPipeline().flushAllCategories();
  }

  // Ephemeral Non-Destructive Lab Session Actions
  private syncSessionRouterImmediate(next: LabSessionState): void {
    this.commitSession(next);
    this.host.getPipeline().flushAllCategories(next.router);
    this.host.scheduleNativeAneReconfig();
    if (this.host.isServiceOnline()) {
      void this.host.serviceBridge.syncRouterConfig({ ...this.config, router: next.router });
    } else if (
      Object.values(next.router).some(
        (slot) => slot?.enabled && isBackendEngineId(slot.primaryEngineId),
      )
    ) {
      this.host.probeServiceSilent();
    }
  }

  enterSoloGym(categoryId: CategoryId): void {
    this.host.onEnterLabMode();
    const next = enterSoloGymSession(this.session, this.defaults, categoryId);
    this.syncSessionRouterImmediate(next);
  }

  enterStackGym(stackId: string): void {
    this.host.onEnterLabMode();
    const next = enterStackGymSession(this.session, this.defaults, stackId, this.host.getEngines());
    this.syncSessionRouterImmediate(next);
  }

  enterSandbox(fromStackId?: string): void {
    this.host.onEnterLabMode();
    const next = enterSandboxSession(
      this.session,
      this.defaults,
      fromStackId,
      this.host.getEngines(),
    );
    this.syncSessionRouterImmediate(next);
  }

  soloSessionCategory(categoryId: CategoryId): void {
    if (this.session.mode === "consumer") return;
    const next = soloSandboxCategoryPure(this.session, this.defaults, categoryId);
    this.syncSessionRouterImmediate(next);
  }

  clearSessionCategories(): void {
    if (this.session.mode === "consumer") return;
    const next = clearSandboxCategoriesPure(this.session, this.defaults);
    this.syncSessionRouterImmediate(next);
  }

  handoffSandboxToGym(): void {
    this.host.onEnterLabMode();
    const next = handoffSandboxToGymSession(this.session, this.defaults);
    this.syncSessionRouterImmediate(next);
  }

  exitLabSession(): void {
    const next = createInitialLabSession(this.defaults, this.host.getEngines(), "consumer");
    this.syncSessionRouterImmediate(next);
  }

  switchSessionModel(categoryId: CategoryId, modelId: string): void {
    if (this.session.mode === "consumer") {
      this.setCategoryDefault(categoryId, modelId);
      return;
    }
    const next = switchSessionModelPure(this.session, categoryId, modelId);
    this.commitSession(next);
    this.host.getPipeline().flushAndSwitchCategory(categoryId, modelId);
    this.host.scheduleNativeAneReconfig();
    if (this.host.isServiceOnline()) {
      void this.host.serviceBridge.syncRouterConfig({ ...this.config, router: next.router });
    } else if (isBackendEngineId(modelId)) {
      this.host.probeServiceSilent();
    }
  }

  toggleSessionCategory(categoryId: CategoryId, enabled?: boolean): void {
    if (this.session.mode === "consumer") return;
    const desired = enabled ?? !Boolean(this.session.router[categoryId]?.enabled);
    const next = toggleSessionCategoryPure(this.session, this.defaults, categoryId, desired);
    this.commitSession(next);
    if (desired) {
      this.host
        .getPipeline()
        .flushAndSwitchCategory(categoryId, next.router[categoryId]?.primaryEngineId ?? "");
    } else {
      this.host.getPipeline().flushAndDisableCategory(categoryId);
    }
    this.host.scheduleNativeAneReconfig();
    if (this.host.isServiceOnline()) {
      void this.host.serviceBridge.syncRouterConfig({ ...this.config, router: next.router });
    } else if (desired && isBackendEngineId(next.router[categoryId]?.primaryEngineId)) {
      this.host.probeServiceSilent();
    }
  }

  flipSessionGesture(actionId: ExperienceActionId, gestureId: GesturePrimitiveId): void {
    if (this.session.mode === "consumer") {
      this.setStackGestureBinding(this.defaults.activeConsumerStackId, actionId, gestureId);
      return;
    }
    const next = flipSessionGesturePure(this.session, this.defaults, actionId, {
      primitiveId: gestureId,
      enabled: true,
    });
    this.commitSession(next);
  }

  toggleSessionGesture(actionId: ExperienceActionId, enabled: boolean): void {
    if (this.session.mode === "consumer") {
      this.setStackGestureEnabled(this.defaults.activeConsumerStackId, actionId, enabled);
      return;
    }
    const next = flipSessionGesturePure(this.session, this.defaults, actionId, { enabled });
    this.commitSession(next);
  }

  updateSessionModelParams(targetId: string, patch: Record<string, unknown>): void {
    if (this.session.mode === "consumer") {
      this.setDefaultModelParams(targetId, patch);
      return;
    }
    const next = updateSessionModelParamsPure(this.session, targetId, patch);
    this.commitSession(next);
    for (const [cat, slot] of Object.entries(next.router)) {
      if (slot?.enabled && (cat === targetId || slot.primaryEngineId === targetId)) {
        this.host.getPipeline().flushCategoryForConfigChange(cat);
      }
    }
    this.host.scheduleNativeAneReconfig();
  }

  updateSessionActionShapers(patch: Partial<ActionShapersConfig>): void {
    if (this.session.mode === "consumer") {
      this.setDefaultStackActionShapers(this.defaults.activeConsumerStackId, patch);
      return;
    }
    const next = updateSessionActionShapersPure(this.session, patch);
    this.commitSession(next);
  }

  applyServingPreset(
    categoryId: CategoryId,
    modelId: string,
    preset: ServingQualityPreset,
    scope: "session" | "defaults" = "session",
  ): void {
    const patch = buildServingPresetPatch(categoryId, modelId, preset);
    if (Object.keys(patch).length === 0) return;
    if (scope === "defaults" || this.session.mode === "consumer") {
      this.setDefaultModelParams(modelId, patch);
    } else {
      this.updateSessionModelParams(modelId, patch);
    }
  }

  revertSession(): void {
    const cur = this.session;
    const engines = this.host.getEngines();
    const next =
      cur.mode === "gym-solo" && cur.soloCategoryId
        ? enterSoloGymSession(cur, this.defaults, cur.soloCategoryId)
        : cur.activeStackId
          ? enterStackGymSession(cur, this.defaults, cur.activeStackId, engines)
          : enterSandboxSession(
              createInitialLabSession(this.defaults, engines, "consumer"),
              this.defaults,
            );
    this.commitSession(next);
    this.host.getPipeline().flushAllCategories(next.router);
    this.host.scheduleNativeAneReconfig();
  }

  saveSessionAsCategoryDefault(categoryId: CategoryId): void {
    const cur = this.session;
    const modelId = cur.router[categoryId]?.primaryEngineId;
    if (!modelId) return;
    const tunedParams = cur.calibration.modelParams?.[modelId];
    const liveShapers = cur.calibration.actionShapers;
    this.persistDefaults((prev) => {
      let next = setCategoryDefaultPure(prev, categoryId, modelId);
      if (tunedParams && Object.keys(tunedParams).length > 0) {
        next = setModelParamsPure(next, modelId, tunedParams);
      }
      if (liveShapers) {
        next = setStackActionShapersPure(next, next.activeConsumerStackId, liveShapers);
      }
      return next;
    });
    this.host.getPipeline().flushAndSwitchCategory(categoryId, modelId);
    this.host.scheduleNativeAneReconfig();
  }

  saveSessionToStack(targetStackId?: string, newStackName?: string): StackedSituationDefault {
    const cur = this.session;
    const curDefs = this.defaults;
    const categories = getActiveSessionCategories(cur);
    const selectedModels: Partial<Record<CategoryId, string>> = {};
    for (const cat of categories) {
      if (cur.router[cat]?.primaryEngineId) selectedModels[cat] = cur.router[cat]!.primaryEngineId;
    }

    if (newStackName?.trim()) {
      let created!: StackedSituationDefault;
      this.persistDefaults((prev) => {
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
    const nextState = this.persistDefaults((prev) =>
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
  }

  applyProductProfileById(profileId: string): void {
    if (this.session.mode !== "consumer") {
      this.enterStackGym(profileId);
    } else {
      this.setActiveConsumerStack(profileId);
    }
  }

  exportFullStackRecipe(profileId?: string): string {
    return exportStackRecipe(
      this.defaults,
      profileId ?? this.defaults.activeConsumerStackId,
      [...this.host.getEngines()],
      this.host.serviceUrl,
    );
  }

  selectUxProfile(id: string): void {
    const stackMatch = this.defaults.stacks.find((s) => s.id === id);
    if (stackMatch) {
      this.applyProductProfileById(stackMatch.id);
      return;
    }
    const builtin = BUILTIN_UX_PROFILES.find((p) => p.id === id);
    if (!builtin) return;
    for (const [action, prim] of Object.entries(builtin.bindings)) {
      this.flipSessionGesture(action as ExperienceActionId, prim as GesturePrimitiveId);
    }
    for (const [action, en] of Object.entries(builtin.enabledChannels)) {
      this.toggleSessionGesture(action as ExperienceActionId, en);
    }
  }

  updateActiveUxProfile(updater: (prev: UxProfileConfig) => UxProfileConfig): void {
    const prevProfile = this.activeUxProfile;
    const updated = updater(prevProfile);
    for (const [action, prim] of Object.entries(updated.bindings)) {
      if (prim !== prevProfile.bindings[action as keyof UxProfileConfig["bindings"]]) {
        this.flipSessionGesture(action as ExperienceActionId, prim as GesturePrimitiveId);
      }
    }
    for (const [action, en] of Object.entries(updated.enabledChannels)) {
      if (en !== prevProfile.enabledChannels[action as keyof UxProfileConfig["enabledChannels"]]) {
        this.toggleSessionGesture(action as ExperienceActionId, en);
      }
    }
  }

  saveUxProfileAs(name: string): UxProfileConfig {
    const saved = this.saveSessionToStack(undefined, name);
    return stackToUxProfile(saved);
  }

  exportUxProfileJson(): string {
    return JSON.stringify(this.activeUxProfile, null, 2);
  }

  importUxProfileJson(jsonText: string): { ok: boolean; error?: string } {
    try {
      const parsed = JSON.parse(jsonText) as Partial<UxProfileConfig>;
      if (!parsed.bindings || !parsed.enabledChannels) {
        return { ok: false, error: "Invalid profile JSON" };
      }
      this.updateActiveUxProfile((prev) => ({
        ...prev,
        bindings: { ...prev.bindings, ...parsed.bindings },
        enabledChannels: { ...prev.enabledChannels, ...parsed.enabledChannels },
      }));
      return { ok: true };
    } catch {
      return { ok: false, error: "Could not parse JSON" };
    }
  }
}
