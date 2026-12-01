import {
  ALL_MODALITIES,
  type CategoryId,
  type ModalityGroupId,
  type RouterEngineDescriptor,
  type SpatialTrackerConfig,
} from "../protocol";
import {
  SpatialTrackerServiceClient,
  type BackendModelSlot,
  type TrackerServiceHealth,
} from "../sources/backend-client";
import { registerCategory, registerModel } from "../core/registry";

export interface ServiceProbeResult {
  health: TrackerServiceHealth | null;
  engines: RouterEngineDescriptor[];
  models: BackendModelSlot[];
  localSupported: boolean;
}

export interface ServiceActionResult {
  ok: boolean;
  error?: string;
  localSupported?: boolean;
}

export type ServiceConnectionState = "checking" | "online" | "reconnecting" | "offline";

export interface ServiceConnectionSnapshot {
  state: ServiceConnectionState;
  health: TrackerServiceHealth | null;
  engines: RouterEngineDescriptor[];
  models: BackendModelSlot[];
  localSupported: boolean;
  wasEverConnected: boolean;
  lastError: string | null;
}

export interface ServiceConnectionMonitorOptions {
  fastRetryDelayMs?: number;
  backoffStepsMs?: readonly number[];
  startPollAttempts?: number;
  startPollDelayMs?: number;
  allowBackgroundPolling?: boolean;
  isPageVisible?: () => boolean;
  shouldPollWhileOffline?: () => boolean;
  onChange?: (snapshot: ServiceConnectionSnapshot, prevState: ServiceConnectionState) => void;
  onRecovered?: (snapshot: ServiceConnectionSnapshot) => void;
}

/**
 * Clean service bridge encapsulating `:8770` health probing, catalog/model discovery,
 * dynamic custom category/model registration, hardware probe benchmarks, and `/api/defaults` sync.
 */
export class SpatialServiceBridge {
  constructor(
    public readonly client: SpatialTrackerServiceClient,
    private readonly bridgeLifecycleUrl: string,
  ) {}

  async probe(opts?: { silent?: boolean }): Promise<ServiceProbeResult> {
    let localSupported = false;
    try {
      const lifeRes = await fetch(this.bridgeLifecycleUrl, { cache: "no-store" });
      if (lifeRes.ok) {
        const lifeJson = (await lifeRes.json()) as { localSupported?: boolean; supported?: boolean };
        localSupported = Boolean(lifeJson.localSupported ?? lifeJson.supported);
      }
    } catch {
      // ignore on static hosts without local lifecycle route
    }

    try {
      const health = await this.client.health();
      if (!health?.ok) {
        return { health: null, engines: [], models: [], localSupported };
      }

      const [routerRes, modelsRes] = await Promise.all([
        this.client.router().catch(() => null),
        this.client.getModels().catch(() => null),
      ]);

      const engines = Array.isArray(routerRes?.engines) ? routerRes.engines : [];
      const models = Array.isArray(modelsRes?.models) ? modelsRes.models : [];

      // Hydrate any custom categories registered on the backend into the browser Registry
      const rawCats = (routerRes as { categories?: Array<Record<string, unknown>> } | null)?.categories;
      if (Array.isArray(rawCats)) {
        for (const c of rawCats) {
          if (typeof c?.id === "string" && c.id) {
            registerCategory({
              id: c.id,
              name: typeof c.name === "string" ? c.name : c.id,
              shortName: typeof c.shortName === "string" ? c.shortName : c.id,
              group: (c.group as ModalityGroupId) ?? "custom",
              tagline: typeof c.tagline === "string" ? c.tagline : "Custom backend category",
              accentClass: "text-teal-300",
              visualLayers: [],
              defaultModelId: engines.find((e) => e.modality === c.id)?.id ?? `external:${c.id}`,
              soloGymId: `solo-custom:${c.id}`,
              recommendedClip: "viewport-navigation",
              builtIn: false,
            });
          }
        }
      }

      return { health, engines, models, localSupported };
    } catch (err) {
      if (!opts?.silent) {
        console.debug("[spatial-tracker] Local service (:8770) offline", err);
      }
      return { health: null, engines: [], models: [], localSupported };
    }
  }

  async startLocalService(): Promise<ServiceActionResult> {
    try {
      const res = await fetch(this.bridgeLifecycleUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start" }),
      });
      const parsed = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        localSupported?: boolean;
      };
      const ok = res.ok && parsed.ok !== false;
      return {
        ok,
        error: ok ? undefined : parsed.error || `Failed to start local service (HTTP ${res.status})`,
        localSupported: typeof parsed.localSupported === "boolean" ? parsed.localSupported : undefined,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Could not reach local service launcher",
      };
    }
  }

  async stopLocalService(): Promise<ServiceActionResult> {
    try {
      const res = await fetch(this.bridgeLifecycleUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop" }),
      });
      const parsed = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      const ok = res.ok && parsed.ok !== false;
      return {
        ok,
        error: ok ? undefined : parsed.error || `Failed to stop local service (HTTP ${res.status})`,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Could not reach local service launcher",
      };
    }
  }

  async syncRouterConfig(cfg: SpatialTrackerConfig): Promise<RouterEngineDescriptor[] | null> {
    const routingPatch: Record<string, { enabled: boolean; primaryEngineId: string }> = {};
    for (const [cat, slot] of Object.entries(cfg.router)) {
      if (!slot) continue;
      routingPatch[cat] = {
        enabled: slot.enabled,
        primaryEngineId: slot.primaryEngineId,
      };
    }
    try {
      const res = await this.client.updateRouter({
        routing: routingPatch,
        mirrorX: cfg.calibration.mirrorX,
        edgeThreshold: cfg.calibration.edgeThreshold,
        darkRoomBoost: cfg.calibration.darkRoomBoost,
        openVocabPrompts: cfg.calibration.openVocabPrompts,
        vlmPrompt: cfg.calibration.vlmPrompt,
        operatorLockMode: cfg.calibration.operatorLockMode,
        pinnedSubjectId: cfg.calibration.pinnedSubjectId,
      });
      return Array.isArray(res.engines) ? res.engines : null;
    } catch {
      return null;
    }
  }

  async registerCustomModel(payload: {
    category?: { id: CategoryId; name: string; group?: ModalityGroupId; tagline?: string };
    model: {
      id: string;
      modality: CategoryId;
      label: string;
      shortLabel?: string;
      runtimeTag?: string;
      notes?: string;
    };
    serviceOnline: boolean;
  }): Promise<RouterEngineDescriptor[] | null> {
    if (payload.category) {
      registerCategory({
        id: payload.category.id,
        name: payload.category.name,
        shortName: payload.category.name.slice(0, 14),
        group: payload.category.group ?? "custom",
        tagline: payload.category.tagline ?? `Custom ${payload.category.name} detector`,
        accentClass: "text-teal-300",
        visualLayers: [],
        defaultModelId: payload.model.id,
        soloGymId: `solo-custom:${payload.category.id}`,
        recommendedClip: "viewport-navigation",
        builtIn: false,
      });
    }

    const desc: RouterEngineDescriptor = {
      id: payload.model.id,
      modality: payload.model.modality,
      label: payload.model.label,
      shortLabel: payload.model.shortLabel ?? payload.model.label.slice(0, 18),
      displayName: payload.model.shortLabel ?? payload.model.label,
      runtime: payload.model.id.startsWith("external:") ? "external" : "onnx",
      runtimeTag: payload.model.runtimeTag ?? (payload.model.id.startsWith("external:") ? "Push" : "Local"),
      location: payload.model.id.startsWith("external:") ? "external" : "backend",
      available: true,
      status: "ready",
      statusDetail: "Registered custom model",
      tier: "ready",
      lane: "medium-25hz",
      notes: payload.model.notes ?? "Custom perception model registered via Tracker Studio.",
    };
    registerModel(desc);

    if (payload.serviceOnline) {
      try {
        const res = await this.client.registerExternalModel({
          category: payload.category,
          model: {
            ...desc,
            shortLabel: desc.shortLabel,
          },
        });
        return Array.isArray(res.engines) ? res.engines : null;
      } catch {
        return null;
      }
    }
    return null;
  }

  static hasBuiltInModality(cat: string): boolean {
    return (ALL_MODALITIES as readonly string[]).includes(cat);
  }
}

const DEFAULT_BACKOFF_STEPS_MS: readonly number[] = [3000, 6000, 12000, 20000];

function defaultAllowBackgroundPolling(): boolean {
  if (typeof window === "undefined") return false;
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  return !/happy-dom|jsdom/i.test(ua);
}

/**
 * Single-flight `:8770` connection state machine (`checking` → `online` ↔ `reconnecting` ↔ `offline`).
 *
 * - Deduplicates concurrent health probes so burst failures across lanes never race.
 * - Absorbs brief `:8770` restarts (`make`, `--replace`) inside a calm `reconnecting` grace window
 *   (2 fast probes before dropping to `offline`) and fires `onRecovered` on reconnect.
 * - Uses visibility-aware exponential backoff while offline on localhost (zero spam on Vercel / CI).
 */
export class ServiceConnectionMonitor {
  private snapshot: ServiceConnectionSnapshot = {
    state: "checking",
    health: null,
    engines: [],
    models: [],
    localSupported: false,
    wasEverConnected: false,
    lastError: null,
  };

  private readonly fastRetryDelayMs: number;
  private readonly backoffStepsMs: readonly number[];
  private readonly startPollAttempts: number;
  private readonly startPollDelayMs: number;
  private readonly allowBackgroundPolling: boolean;
  private readonly isPageVisible: () => boolean;
  private readonly shouldPollWhileOffline?: () => boolean;
  private readonly onChange?: (
    snapshot: ServiceConnectionSnapshot,
    prevState: ServiceConnectionState,
  ) => void;
  private readonly onRecovered?: (snapshot: ServiceConnectionSnapshot) => void;

  private inFlightProbe: Promise<ServiceProbeResult> | null = null;
  private fastRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffIdx = 0;
  private reconnectAttempt: 0 | 1 | 2 = 0;
  private userStopped = false;
  private disposed = false;

  constructor(
    public readonly bridge: SpatialServiceBridge,
    opts?: ServiceConnectionMonitorOptions,
  ) {
    this.fastRetryDelayMs = opts?.fastRetryDelayMs ?? 800;
    this.backoffStepsMs = opts?.backoffStepsMs ?? DEFAULT_BACKOFF_STEPS_MS;
    this.startPollAttempts = opts?.startPollAttempts ?? 6;
    this.startPollDelayMs = opts?.startPollDelayMs ?? 550;
    this.allowBackgroundPolling = opts?.allowBackgroundPolling ?? defaultAllowBackgroundPolling();
    this.isPageVisible =
      opts?.isPageVisible ??
      (() => typeof document === "undefined" || document.visibilityState !== "hidden");
    this.shouldPollWhileOffline = opts?.shouldPollWhileOffline;
    this.onChange = opts?.onChange;
    this.onRecovered = opts?.onRecovered;
  }

  getSnapshot(): ServiceConnectionSnapshot {
    return this.snapshot;
  }

  private clearTimers(): void {
    if (this.fastRetryTimer !== null) {
      clearTimeout(this.fastRetryTimer);
      this.fastRetryTimer = null;
    }
    if (this.backoffTimer !== null) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
  }

  private commit(next: ServiceConnectionSnapshot, notifyRecovery = false): void {
    if (this.disposed) return;
    const prevState = this.snapshot.state;
    this.snapshot = next;
    this.onChange?.(next, prevState);
    if (notifyRecovery && next.state === "online") {
      this.onRecovered?.(next);
    }
  }

  private canBackgroundPoll(): boolean {
    if (this.disposed || !this.allowBackgroundPolling || this.userStopped) return false;
    if (this.snapshot.state !== "offline") return false;
    return (
      this.snapshot.localSupported ||
      this.snapshot.wasEverConnected ||
      Boolean(this.shouldPollWhileOffline?.())
    );
  }

  private scheduleOfflineBackoff(): void {
    if (this.backoffTimer !== null) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
    if (!this.canBackgroundPoll()) return;
    const stepIdx = Math.min(this.backoffIdx, this.backoffStepsMs.length - 1);
    const delayMs = this.backoffStepsMs[stepIdx] ?? 3000;
    this.backoffTimer = setTimeout(() => {
      this.backoffTimer = null;
      if (!this.canBackgroundPoll()) return;
      if (!this.isPageVisible()) return;
      this.backoffIdx = Math.min(this.backoffIdx + 1, this.backoffStepsMs.length - 1);
      void this.probe({ silent: true });
    }, delayMs);
  }

  /**
   * Single-flight `/api/health` + catalog probe. Concurrent callers share the active request.
   */
  probe(opts?: { silent?: boolean; clearUserStop?: boolean }): Promise<ServiceProbeResult> {
    if (opts?.clearUserStop) {
      this.userStopped = false;
    }
    if (this.inFlightProbe) {
      return this.inFlightProbe;
    }
    const run = this.executeProbe(Boolean(opts?.silent));
    this.inFlightProbe = run;
    void run.finally(() => {
      if (this.inFlightProbe === run) {
        this.inFlightProbe = null;
      }
    });
    return run;
  }

  private async executeProbe(silent: boolean): Promise<ServiceProbeResult> {
    const res = await this.bridge.probe({ silent });
    if (this.disposed) return res;

    const prev = this.snapshot;
    if (res.health?.ok) {
      this.clearTimers();
      this.reconnectAttempt = 0;
      this.userStopped = false;
      this.backoffIdx = 0;
      const recovered = prev.state === "reconnecting" || prev.state === "offline";
      this.commit(
        {
          state: "online",
          health: res.health,
          engines: res.engines,
          models: res.models,
          localSupported: res.localSupported,
          wasEverConnected: true,
          lastError: null,
        },
        recovered,
      );
      return res;
    }

    if (this.reconnectAttempt === 1) {
      this.reconnectAttempt = 2;
      this.commit({
        ...prev,
        state: "reconnecting",
        health: null,
        localSupported: res.localSupported,
      });
      this.fastRetryTimer = setTimeout(() => {
        this.fastRetryTimer = null;
        if (this.disposed || this.reconnectAttempt !== 2) return;
        void this.probe({ silent: true });
      }, this.fastRetryDelayMs);
      return res;
    }

    this.reconnectAttempt = 0;
    this.commit({
      state: "offline",
      health: null,
      engines: prev.engines,
      models: prev.models,
      localSupported: res.localSupported,
      wasEverConnected: prev.wasEverConnected,
      lastError: prev.lastError,
    });
    this.scheduleOfflineBackoff();
    return res;
  }

  /**
   * Called by `SpatialTrackerServiceClient` or WS/SSE on a network/connection-refused failure.
   * Enters a calm `reconnecting` grace window (2 fast probes) before flipping to `offline`.
   */
  reportUnreachable(): void {
    if (this.disposed || this.userStopped) return;
    if (this.reconnectAttempt !== 0) return;
    if (this.snapshot.state === "offline") return;

    this.clearTimers();
    this.reconnectAttempt = 1;
    const prev = this.snapshot;
    this.commit({
      ...prev,
      state: "reconnecting",
      health: null,
    });
    void this.probe({ silent: true });
  }

  /**
   * Nudges immediate recovery when returning to the tab (e.g., after starting `make` in a terminal).
   */
  notifyPageActive(): void {
    if (this.disposed || !this.isPageVisible()) return;
    if (this.snapshot.state !== "offline") return;
    if (this.userStopped) return;
    if (
      !this.snapshot.localSupported &&
      !this.snapshot.wasEverConnected &&
      !this.shouldPollWhileOffline?.()
    ) {
      return;
    }
    this.backoffIdx = 0;
    if (this.backoffTimer !== null) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
    void this.probe({ silent: true });
  }

  /**
   * Starts the local `:8770` router via the lifecycle endpoint and polls until healthy.
   */
  async startAndConnect(): Promise<ServiceActionResult> {
    this.userStopped = false;
    this.clearTimers();
    this.reconnectAttempt = 0;
    this.backoffIdx = 0;

    const startRes = await this.bridge.startLocalService();
    if (!startRes.ok && startRes.localSupported === false) {
      this.commit({
        ...this.snapshot,
        state: "offline",
        localSupported: false,
        lastError: startRes.error ?? "Local router cannot be started from this host",
      });
      return startRes;
    }

    for (let attempt = 0; attempt < this.startPollAttempts; attempt++) {
      if (this.disposed) return { ok: false, error: "Monitor disposed" };
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, this.startPollDelayMs));
      }
      const probeRes = await this.probe({ silent: attempt < this.startPollAttempts - 1 });
      if (probeRes.health?.ok) {
        return { ok: true };
      }
    }

    const errMsg =
      startRes.error ||
      "Local Router (:8770) started but did not respond yet. Check .local-data/tracker-bridge.log.";
    this.commit({
      ...this.snapshot,
      state: "offline",
      health: null,
      lastError: errMsg,
    });
    return { ok: false, error: errMsg };
  }

  /**
   * Explicitly stops the local `:8770` router and suppresses background reconnect until manual action.
   */
  async stopAndMarkOffline(): Promise<ServiceActionResult> {
    this.userStopped = true;
    this.reconnectAttempt = 0;
    this.clearTimers();
    const res = await this.bridge.stopLocalService();
    this.commit({
      state: "offline",
      health: null,
      engines: [],
      models: this.snapshot.models,
      localSupported: this.snapshot.localSupported,
      wasEverConnected: this.snapshot.wasEverConnected,
      lastError: res.ok ? null : (res.error ?? null),
    });
    return res;
  }

  dispose(): void {
    this.disposed = true;
    this.reconnectAttempt = 0;
    this.clearTimers();
  }
}
