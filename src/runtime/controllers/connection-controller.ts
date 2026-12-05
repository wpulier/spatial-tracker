import type { SpatialProjectConfigRecord, SpatialProjectManifest } from "../../core/projects-store";
import { upsertStoredProject } from "../../core/projects-store";
import { isBackendEngineId } from "../../core/engine-id";
import { freshReadouts, type ReadoutFrame } from "../../core/readout";
import type {
  BackendAuditReport,
  CategoryId,
  ModalityGroupId,
  RouterEngineDescriptor,
  SpatialTrackerConfig,
} from "../../protocol";
import {
  isTransportUnreachableError,
  SpatialTrackerServiceClient,
  type BackendModelSlot,
  type TrackerBlackmagicDoctor,
  type TrackerServiceHealth,
} from "../../sources/backend-client";
import type { SpatialRuntimePipeline } from "../frame-pipeline";
import {
  HubControlClient,
  type HubControlEvent,
  type HubControlTransportKind,
} from "../hub-control-client";
import {
  ServiceConnectionMonitor,
  SpatialServiceBridge,
  type ServiceConnectionState,
} from "../service-bridge";
import { deriveBlackmagicSourceLabel } from "./types";

export interface ConnectionControllerHost {
  readonly isStandalone?: boolean;
  readonly serviceClient: SpatialTrackerServiceClient;
  readonly serviceBridge: SpatialServiceBridge;
  getPipeline: () => SpatialRuntimePipeline;
  getConfig: () => SpatialTrackerConfig;
  isRunning: () => boolean;
  getProjectManifest: () => SpatialProjectManifest | null;
  resolveProjectUrl: () => string | undefined;
  applyRemoteDefaults: (remoteDefaults: Record<string, unknown> | null | undefined) => void;
  applyRemoteProjects: (remoteList: SpatialProjectConfigRecord[] | null | undefined) => void;
  setSourceLabel: (label: string | null) => void;
  setError: (err: string | null) => void;
  scheduleNativeAneReconfig: () => void;
  reconcileHeadlessBlackmagicImage: () => void;
  notify: () => void;
}

/**
 * Headless controller owning `:8770` health monitoring, `:8771/?channel=control` WS
 * (+ `/api/events` SSE fallback), local router lifecycle, Blackmagic SRT connection/doctor,
 * backend model catalog, and debounced router config synchronization.
 */
export class ConnectionController {
  public readonly standalone: boolean;
  public serviceState: ServiceConnectionState = "checking";
  public serviceHealth: TrackerServiceHealth | null = null;
  public sseConnected = false;
  public controlTransport: HubControlTransportKind = "none";
  public bridgeStarting = false;
  public bridgeLocalSupported = false;
  public backendEngines: RouterEngineDescriptor[] = [];
  /** Bumped whenever the hub reports QA studies or vault clips changed; views refetch on change. */
  public qaRevision = 0;
  /** Latest Hub-relayed cross-tab Readout frames keyed by projectId. */
  public latestProjectReadouts: Record<string, ReadoutFrame> = {};
  /** Latest Hub-pushed trainer job lifecycle event (`trainer.*`). */
  public latestTrainerEvent: Extract<
    HubControlEvent,
    { type: "trainer.started" | "trainer.progress" | "trainer.completed" | "trainer.failed" | "trainer.cancelled" }
  > | null = null;
  public backendModels: BackendModelSlot[] = [];
  public installingModelKey: string | null = null;

  public blackmagicDoctor: TrackerBlackmagicDoctor | null = null;
  public blackmagicBusy = false;
  public blackmagicNote: string | null = null;
  public blackmagicError: string | null = null;
  public mjpegNonce = 0;

  private mounted = false;
  private monitor: ServiceConnectionMonitor | null = null;
  private controlClient: HubControlClient | null = null;
  private controlPlaneActive = false;
  private controlPlaneGen = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readoutRelayTimer: ReturnType<typeof setInterval> | null = null;
  private lastRelayedReadoutKey = "";

  private bmPollCleanup: (() => void) | null = null;
  private bmPollKey = "";

  private prevBmBootId: string | undefined;
  private prevBmLive = false;
  private lastMjpegRefreshMs = 0;
  private mjpegRetryTimer: ReturnType<typeof setTimeout> | null = null;

  private backendSyncSig = "";
  private backendSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private onPageActiveListener: (() => void) | null = null;

  constructor(private readonly host: ConnectionControllerHost) {
    this.standalone = Boolean(host.isStandalone);
    if (this.standalone) {
      this.serviceState = "offline";
    }
  }

  isServiceOnline(): boolean {
    return !this.standalone && this.serviceState === "online" && Boolean(this.serviceHealth?.ok);
  }

  getBlackmagicLive(): boolean {
    return Boolean(
      this.serviceState === "online" &&
        this.serviceHealth?.ok &&
        (this.serviceHealth.cameraLive || this.blackmagicDoctor?.live),
    );
  }

  setSseConnected(connected: boolean): void {
    if (this.sseConnected === connected) return;
    this.sseConnected = connected;
    this.host.notify();
  }

  reportBackendUnreachable(): void {
    this.monitor?.reportUnreachable();
  }

  bumpMjpegNonce(): void {
    this.mjpegNonce = Date.now();
    this.host.reconcileHeadlessBlackmagicImage();
    this.host.notify();
  }

  setBlackmagicBusy(busy: boolean): void {
    if (this.blackmagicBusy === busy) return;
    this.blackmagicBusy = busy;
    this.host.notify();
  }

  setBlackmagicError(err: string | null): void {
    if (this.blackmagicError === err) return;
    this.blackmagicError = err;
    this.host.notify();
  }

  setBlackmagicNote(note: string | null): void {
    if (this.blackmagicNote === note) return;
    this.blackmagicNote = note;
    this.host.notify();
  }

  setBlackmagicDoctor(doctor: TrackerBlackmagicDoctor | null): void {
    this.blackmagicDoctor = doctor;
    this.host.reconcileHeadlessBlackmagicImage();
    this.host.notify();
  }

  mount(): void {
    if (this.mounted) return;
    this.mounted = true;

    if (this.standalone) {
      this.serviceState = "offline";
      this.serviceHealth = null;
      this.controlTransport = "none";
      this.bridgeLocalSupported = false;
      return;
    }

    const monitor = new ServiceConnectionMonitor(this.host.serviceBridge, {
      shouldPollWhileOffline: () => {
        const cfg = this.host.getConfig();
        return (
          this.host.isRunning() &&
          (cfg.sourceKind === "blackmagic" ||
            cfg.sourceKind === "native-ane" ||
            cfg.sourceKind === "backend-stream" ||
            Object.values(cfg.router).some((slot) =>
              Boolean(slot?.enabled && isBackendEngineId(slot.primaryEngineId)),
            ))
        );
      },
      onChange: (snap, prevState) => {
        if (!this.mounted) return;
        this.serviceState = snap.state;
        this.serviceHealth = snap.health;
        this.bridgeLocalSupported = snap.localSupported;
        if (snap.health?.ok) {
          this.backendEngines = snap.engines;
          this.backendModels = snap.models;
        } else if (snap.state === "offline" && snap.engines.length === 0) {
          this.backendEngines = [];
        }
        if (snap.state !== prevState) {
          this.host.getPipeline().handleServiceStateTransition(snap.state);
          if (this.host.isRunning() && this.host.getConfig().sourceKind === "blackmagic") {
            if (snap.state === "reconnecting") {
              this.prevBmLive = false;
              this.host.setSourceLabel("Blackmagic · Reconnecting…");
            } else if (snap.state === "offline") {
              this.prevBmLive = false;
              this.blackmagicDoctor = null;
              this.host.setSourceLabel("Blackmagic · Offline");
            }
          }
        }
        this.reconcileControlPlane();
        this.reconcileBlackmagicPolling();
        this.scheduleRouterConfigSync();
        this.host.reconcileHeadlessBlackmagicImage();
        this.host.notify();
      },
      onRecovered: () => {
        if (!this.mounted) return;
        this.host.getPipeline().handleServiceStateTransition("online");
        void this.host.serviceBridge.syncRouterConfig(this.host.getConfig());
        this.host.scheduleNativeAneReconfig();
        if (this.host.isRunning() && this.host.getConfig().sourceKind === "blackmagic") {
          void this.host.serviceClient.setBlackmagicActive(true).catch(() => {});
          this.mjpegNonce = Date.now();
          this.host.reconcileHeadlessBlackmagicImage();
          this.host.notify();
        }
      },
    });
    this.monitor = monitor;

    this.host.serviceClient.setTransportEventListener((ev) => {
      if (!ev.ok && ev.kind === "unreachable") {
        monitor.reportUnreachable();
      }
    });

    void monitor.probe({ silent: true });

    const onPageActive = () => monitor.notifyPageActive();
    this.onPageActiveListener = onPageActive;
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onPageActive);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onPageActive);
    }
  }

  onProjectManifestChanged(): void {
    if (!this.mounted || this.standalone) return;
    if (this.controlPlaneActive) {
      this.teardownControlPlane();
      this.reconcileControlPlane();
    }
  }

  syncRuntimeSideEffects(): void {
    if (!this.mounted || this.standalone) return;
    this.reconcileBlackmagicPolling();
    this.scheduleRouterConfigSync();
    this.host.reconcileHeadlessBlackmagicImage();
  }

  private applyBlackmagicPush(
    gen: number,
    h: TrackerServiceHealth | undefined,
    d: TrackerBlackmagicDoctor | undefined,
  ): void {
    if (!this.mounted || gen !== this.controlPlaneGen) return;
    const nextHealth = h ?? this.serviceHealth;
    const isLiveNow = Boolean(nextHealth?.ok && (nextHealth.cameraLive || d?.live));
    if (
      (nextHealth?.bootId && this.prevBmBootId && nextHealth.bootId !== this.prevBmBootId) ||
      (isLiveNow && !this.prevBmLive)
    ) {
      this.mjpegNonce = Date.now();
    }
    if (nextHealth?.bootId) this.prevBmBootId = nextHealth.bootId;
    this.prevBmLive = isLiveNow;
    if (h) {
      this.serviceHealth = h;
    }
    if (d) {
      this.blackmagicDoctor = d;
    }
    if (this.host.getConfig().sourceKind === "blackmagic") {
      this.host.setSourceLabel(deriveBlackmagicSourceLabel(nextHealth, d ?? null));
    }
    this.host.reconcileHeadlessBlackmagicImage();
    this.host.notify();
  }

  private teardownControlPlane(): void {
    this.controlPlaneGen += 1;
    this.controlPlaneActive = false;
    this.controlClient?.disconnect();
    this.controlClient = null;
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.readoutRelayTimer !== null) {
      clearInterval(this.readoutRelayTimer);
      this.readoutRelayTimer = null;
    }
    this.lastRelayedReadoutKey = "";
    if (this.controlTransport !== "none") {
      this.controlTransport = "none";
    }
  }

  private reconcileControlPlane(): void {
    if (this.standalone || !this.mounted || this.serviceState !== "online") {
      if (this.controlPlaneActive || this.controlTransport !== "none") {
        this.teardownControlPlane();
        this.reconcileBlackmagicPolling();
      }
      return;
    }
    if (this.controlPlaneActive) return;

    this.controlPlaneActive = true;
    const gen = ++this.controlPlaneGen;
    const project = this.host.getProjectManifest();
    const resolvedUrl = this.host.resolveProjectUrl();

    const hydrateAndRegister = async () => {
      try {
        if (project) {
          const res = await this.host.serviceClient.registerProject({
            ...project,
            url: resolvedUrl,
          });
          if (!this.mounted || gen !== this.controlPlaneGen) return;
          if (res.ok) {
            if (res.defaults) this.host.applyRemoteDefaults(res.defaults);
            if (Array.isArray(res.projects)) this.host.applyRemoteProjects(res.projects);
            else if (res.project) upsertStoredProject(res.project);
          }
        } else {
          const res = await this.host.serviceClient.listProjects();
          if (!this.mounted || gen !== this.controlPlaneGen) return;
          if (res.ok) {
            if (res.defaults) this.host.applyRemoteDefaults(res.defaults);
            if (Array.isArray(res.projects)) this.host.applyRemoteProjects(res.projects);
          }
        }
      } catch {
        // silent offline resilience
      }
    };
    void hydrateAndRegister();

    const controlClient = new HubControlClient(this.host.serviceClient, {
      onTransportChange: (next) => {
        if (!this.mounted || gen !== this.controlPlaneGen) return;
        if (this.controlTransport !== next) {
          this.controlTransport = next;
          this.reconcileBlackmagicPolling();
          this.host.notify();
        }
      },
      onDisconnect: () => {
        if (this.mounted && gen === this.controlPlaneGen) {
          this.monitor?.reportUnreachable();
        }
      },
      onEvent: (ev: HubControlEvent) => {
        if (!this.mounted || gen !== this.controlPlaneGen) return;
        switch (ev.type) {
          case "hub.snapshot":
            if (ev.health || ev.doctor) this.applyBlackmagicPush(gen, ev.health, ev.doctor);
            if (Array.isArray(ev.engines)) this.backendEngines = ev.engines;
            if (Array.isArray(ev.models)) this.backendModels = ev.models;
            if (ev.defaults) this.host.applyRemoteDefaults(ev.defaults);
            if (Array.isArray(ev.projects)) this.host.applyRemoteProjects(ev.projects);
            this.host.notify();
            break;
          case "hub.blackmagic":
            this.applyBlackmagicPush(gen, ev.health, ev.doctor);
            break;
          case "defaults_updated":
            void this.host.serviceClient
              .getDefaults()
              .then((res) => {
                if (this.mounted && gen === this.controlPlaneGen && res.ok && res.defaults) {
                  this.host.applyRemoteDefaults(res.defaults);
                }
              })
              .catch(() => {});
            break;
          case "studies_updated":
          case "datasets_updated":
            this.qaRevision += 1;
            this.host.notify();
            break;
          case "projects_updated":
          case "project_defaults_synced":
            void this.host.serviceClient
              .listProjects()
              .then((res) => {
                if (this.mounted && gen === this.controlPlaneGen && res.ok && Array.isArray(res.projects)) {
                  this.host.applyRemoteProjects(res.projects);
                }
              })
              .catch(() => {});
            break;
          case "project_readout":
            if (ev.projectId && ev.readout) {
              this.latestProjectReadouts = {
                ...this.latestProjectReadouts,
                [ev.projectId]: ev.readout,
              };
              this.host.notify();
            }
            break;
          case "models_updated":
          case "router_updated":
            void this.probeService({ silent: true });
            break;
          case "trainer.started":
          case "trainer.progress":
          case "trainer.completed":
          case "trainer.failed":
          case "trainer.cancelled":
            this.latestTrainerEvent = ev;
            if (ev.type === "trainer.completed") {
              void this.probeService({ silent: true });
            }
            this.host.notify();
            break;
        }
      },
    });
    this.controlClient = controlClient;
    const curHealth = this.serviceHealth;
    const controlWsSupported = curHealth
      ? Boolean(curHealth.controlWsChannel === "control" || curHealth.ws?.controlChannel === "control")
      : undefined;
    controlClient.connect({
      wsPort: curHealth?.wsPort ?? null,
      controlWsSupported,
    });

    if (project && typeof window !== "undefined") {
      this.heartbeatTimer = setInterval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        void this.host.serviceClient.heartbeatProject(project.id, resolvedUrl).catch(() => {});
      }, 25_000);

      // Opt-in cross-tab Readout relay (bypassed completely in standalone mode):
      // forwards only fresh readout frames pushed via `createReadout()` at <=6.5Hz.
      this.readoutRelayTimer = setInterval(() => {
        if (this.standalone || !this.mounted || gen !== this.controlPlaneGen) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        const fresh = freshReadouts(typeof performance !== "undefined" ? performance.now() : Date.now(), 600);
        if (fresh.length === 0) return;
        const latest = fresh[fresh.length - 1];
        const key = `${latest.id}:${latest.seq ?? 0}:${latest.verdict}:${latest.reason ?? ""}`;
        if (key === this.lastRelayedReadoutKey) return;
        this.lastRelayedReadoutKey = key;
        void this.host.serviceClient.relayProjectReadout(project.id, latest).catch(() => {});
      }, 150);
    }
  }

  private reconcileBlackmagicPolling(): void {
    if (this.standalone) return;
    const cfg = this.host.getConfig();
    const shouldPoll =
      this.mounted &&
      this.host.isRunning() &&
      cfg.sourceKind === "blackmagic" &&
      this.serviceState === "online";

    const nextKey = shouldPoll ? `on:${this.controlTransport}` : "";
    if (nextKey === this.bmPollKey) return;

    this.bmPollCleanup?.();
    this.bmPollCleanup = null;
    this.bmPollKey = nextKey;

    if (!shouldPoll) return;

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
          this.host.serviceClient.health(),
          this.host.serviceClient.doctor(false).catch(() => null),
        ]);
        if (!active || !this.mounted) return;
        consecutiveFailures = 0;
        isLiveNow = Boolean(h.ok && (h.cameraLive || d?.live));
        if (
          (h.bootId && this.prevBmBootId && h.bootId !== this.prevBmBootId) ||
          (isLiveNow && !this.prevBmLive)
        ) {
          this.mjpegNonce = Date.now();
        }
        this.prevBmBootId = h.bootId;
        this.prevBmLive = isLiveNow;
        this.serviceHealth = h;
        if (d) this.blackmagicDoctor = d;
        if (this.host.getConfig().sourceKind === "blackmagic") {
          this.host.setSourceLabel(deriveBlackmagicSourceLabel(h, d));
        }
        this.host.reconcileHeadlessBlackmagicImage();
        this.host.notify();
      } catch (err) {
        if (!active || !this.mounted) return;
        if (isTransportUnreachableError(err)) {
          this.prevBmLive = false;
          this.monitor?.reportUnreachable();
          return;
        }
        consecutiveFailures += 1;
        if (consecutiveFailures >= 3) {
          this.prevBmLive = false;
          this.blackmagicDoctor = null;
          if (this.host.getConfig().sourceKind === "blackmagic") {
            this.host.setSourceLabel("Blackmagic · Offline");
          }
          this.host.reconcileHeadlessBlackmagicImage();
          this.host.notify();
          this.monitor?.reportUnreachable();
          return;
        }
      } finally {
        inFlight = false;
      }
      if (active && this.controlTransport !== "ws") {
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

    this.bmPollCleanup = () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      if (typeof window !== "undefined") window.removeEventListener("focus", onWake);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onWake);
    };
  }

  scheduleRouterConfigSync(): void {
    if (this.standalone || !this.serviceHealth?.ok || typeof window === "undefined") return;
    const config = this.host.getConfig();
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
    if (sig === this.backendSyncSig) return;
    if (this.backendSyncTimer !== null) clearTimeout(this.backendSyncTimer);
    this.backendSyncTimer = setTimeout(() => {
      this.backendSyncTimer = null;
      this.backendSyncSig = sig;
      void this.host.serviceBridge.syncRouterConfig(this.host.getConfig());
    }, 80);
  }

  async probeService(opts?: { silent?: boolean }): Promise<TrackerServiceHealth | null> {
    if (this.standalone) return null;
    if (this.monitor) {
      const res = await this.monitor.probe({ silent: opts?.silent, clearUserStop: true });
      return res.health;
    }
    const res = await this.host.serviceBridge.probe(opts);
    this.bridgeLocalSupported = res.localSupported;
    this.serviceHealth = res.health;
    this.serviceState = res.health?.ok ? "online" : "offline";
    if (res.health?.ok) {
      this.backendEngines = res.engines;
      this.backendModels = res.models;
    }
    this.host.notify();
    return res.health;
  }

  async startLocalServiceAndProbe(): Promise<TrackerServiceHealth | null> {
    if (this.standalone) return null;
    this.bridgeStarting = true;
    this.host.setError(null);
    this.blackmagicError = null;
    this.host.notify();
    try {
      if (this.monitor) {
        const res = await this.monitor.startAndConnect();
        if (!res.ok && res.error) {
          this.host.setError(res.error);
          this.blackmagicError = res.error;
        }
        const snap = this.monitor.getSnapshot();
        if (snap.health?.ok) {
          this.host.getPipeline().handleServiceStateTransition("online");
          return snap.health;
        }
        return null;
      }
      const startRes = await this.host.serviceBridge.startLocalService();
      if (!startRes.ok && startRes.error) {
        this.host.setError(startRes.error);
        this.blackmagicError = startRes.error;
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        await new Promise((r) => setTimeout(r, attempt === 0 ? 450 : 400));
        const health = await this.probeService({ silent: attempt < 7 });
        if (health?.ok) {
          this.host.getPipeline().handleServiceStateTransition("online");
          return health;
        }
      }
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not start local service";
      this.host.setError(msg);
      this.blackmagicError = msg;
      return null;
    } finally {
      this.bridgeStarting = false;
      this.host.notify();
    }
  }

  async startLocalService(): Promise<void> {
    await this.startLocalServiceAndProbe();
  }

  async stopLocalService(): Promise<void> {
    if (this.standalone) return;
    this.bridgeStarting = true;
    this.host.notify();
    try {
      this.host.getPipeline().disconnectSse();
      if (this.monitor) {
        await this.monitor.stopAndMarkOffline();
      } else {
        await this.host.serviceBridge.stopLocalService();
        this.serviceHealth = null;
        this.serviceState = "offline";
        this.backendEngines = [];
      }
      this.blackmagicDoctor = null;
    } finally {
      this.bridgeStarting = false;
      this.host.reconcileHeadlessBlackmagicImage();
      this.host.notify();
    }
  }

  refreshBlackmagicStream(): void {
    const now = Date.now();
    const elapsed = now - this.lastMjpegRefreshMs;
    if (elapsed >= 1800) {
      if (this.mjpegRetryTimer !== null) {
        clearTimeout(this.mjpegRetryTimer);
        this.mjpegRetryTimer = null;
      }
      this.lastMjpegRefreshMs = now;
      this.mjpegNonce = now;
      this.host.reconcileHeadlessBlackmagicImage();
      this.host.notify();
      return;
    }
    if (this.mjpegRetryTimer === null) {
      this.mjpegRetryTimer = setTimeout(() => {
        this.mjpegRetryTimer = null;
        if (!this.mounted) return;
        const ts = Date.now();
        this.lastMjpegRefreshMs = ts;
        this.mjpegNonce = ts;
        this.host.reconcileHeadlessBlackmagicImage();
        this.host.notify();
      }, Math.max(400, 1850 - elapsed));
    }
  }

  async connectBlackmagic(): Promise<void> {
    if (this.standalone) return;
    this.blackmagicBusy = true;
    this.blackmagicError = null;
    this.blackmagicNote = null;
    this.host.notify();
    try {
      let health = this.serviceHealth?.ok ? this.serviceHealth : await this.probeService();
      if (!health?.ok) {
        const snap = this.monitor?.getSnapshot();
        if (snap?.localSupported) {
          health = await this.startLocalServiceAndProbe();
        }
      }
      if (!health?.ok) {
        this.blackmagicError = "Local Router (:8770) is offline. Run `make` or click Start Router.";
        this.host.notify();
        return;
      }
      await this.host.serviceClient.setBlackmagicActive(true).catch(() => {});
      const disc = await this.host.serviceClient.discoverPhone();
      if (!this.mounted) return;
      if (disc.doctor) this.blackmagicDoctor = disc.doctor;
      const freshHealth = await this.host.serviceClient.health().catch(() => health);
      if (!this.mounted) return;
      if (freshHealth?.ok) {
        this.serviceHealth = freshHealth;
        this.host.setSourceLabel(deriveBlackmagicSourceLabel(freshHealth, disc.doctor ?? null));
        if (freshHealth.cameraLive || disc.doctor?.live) {
          this.mjpegNonce = Date.now();
        }
      }
      if (disc.doctor?.needsSettings) {
        this.blackmagicNote = "Scan the 1-time QR code below to add Tracker SRT on your iPhone.";
      } else if (disc.phone?.reachable) {
        this.blackmagicNote = `Connected to ${disc.phone.model || disc.phone.name || "iPhone"} — starting SRT video…`;
      } else if (disc.phone?.discoveryIssue || disc.phone?.error) {
        this.blackmagicError = disc.phone.discoveryIssue || disc.phone.error || null;
      }
    } catch (err) {
      if (this.mounted) {
        this.blackmagicError =
          err instanceof Error ? err.message : "Could not connect Blackmagic Camera";
      }
    } finally {
      if (this.mounted) {
        this.blackmagicBusy = false;
        this.host.reconcileHeadlessBlackmagicImage();
        this.host.notify();
      }
    }
  }

  async restartBlackmagic(resetPhoneStream = true): Promise<void> {
    if (this.standalone) return;
    this.blackmagicBusy = true;
    this.blackmagicError = null;
    this.blackmagicNote = null;
    this.host.notify();
    try {
      const res = await this.host.serviceClient.restartCamera(resetPhoneStream);
      if (!this.mounted) return;
      if (res.doctor) this.blackmagicDoctor = res.doctor;
      this.mjpegNonce = Date.now();
      this.blackmagicNote = resetPhoneStream
        ? "Restarted Blackmagic SRT stream"
        : "Reconnected SRT listener";
    } catch (err) {
      if (this.mounted) {
        this.blackmagicError = err instanceof Error ? err.message : "Restart failed";
      }
    } finally {
      if (this.mounted) {
        this.blackmagicBusy = false;
        this.host.reconcileHeadlessBlackmagicImage();
        this.host.notify();
      }
    }
  }

  async setBlackmagicPhoneHost(host: string): Promise<void> {
    if (this.standalone) return;
    this.blackmagicBusy = true;
    this.blackmagicError = null;
    this.blackmagicNote = null;
    this.host.notify();
    try {
      const res = await this.host.serviceClient.setPhoneHost(host);
      if (!this.mounted) return;
      if (res.doctor) this.blackmagicDoctor = res.doctor;
      const freshHealth = await this.host.serviceClient.health().catch(() => null);
      if (freshHealth?.ok && this.mounted) {
        this.serviceHealth = freshHealth;
        this.host.setSourceLabel(deriveBlackmagicSourceLabel(freshHealth, res.doctor ?? null));
      }
      if (host.trim() && !res.phone?.reachable) {
        this.blackmagicError =
          res.phone?.error || `Could not reach Blackmagic Camera at ${host.trim()}.`;
      } else if (host.trim() && res.phone?.reachable) {
        this.blackmagicNote = `Pinned iPhone at ${host.trim()} — starting SRT stream…`;
      } else {
        this.blackmagicNote = "Cleared pinned IP — auto-discovery enabled.";
      }
    } catch (err) {
      if (this.mounted) {
        this.blackmagicError = err instanceof Error ? err.message : "Failed to connect to IP";
      }
    } finally {
      if (this.mounted) {
        this.blackmagicBusy = false;
        this.host.reconcileHeadlessBlackmagicImage();
        this.host.notify();
      }
    }
  }

  async applyBlackmagicProjectorPreset(): Promise<void> {
    if (this.standalone) return;
    this.blackmagicBusy = true;
    this.blackmagicError = null;
    this.blackmagicNote = null;
    this.host.notify();
    try {
      const res = await this.host.serviceClient.applyProjectorCameraPreset({
        shutterDenom: 120,
        iso: 1600,
        wbKelvin: 5000,
      });
      if (!this.mounted) return;
      if (res.ok) {
        this.blackmagicNote = "Locked crisp motion shutter (1/120s · ISO 1600 · 5000K).";
      } else {
        this.blackmagicError = res.error || "Could not lock camera exposure.";
      }
    } catch (err) {
      if (this.mounted) {
        this.blackmagicError =
          err instanceof Error ? err.message : "Could not apply camera preset.";
      }
    } finally {
      if (this.mounted) {
        this.blackmagicBusy = false;
        this.host.notify();
      }
    }
  }

  async actBlackmagicPhone(action: string, value?: string | number): Promise<void> {
    if (this.standalone) return;
    this.blackmagicBusy = true;
    this.blackmagicError = null;
    this.blackmagicNote = null;
    this.host.notify();
    try {
      const res = await this.host.serviceClient.actPhone(action, value);
      if (!this.mounted) return;
      if (res.doctor) this.blackmagicDoctor = res.doctor;
      if (res.phone && this.serviceHealth) {
        this.serviceHealth = { ...this.serviceHealth, phone: res.phone };
      }
      if (res.ok) {
        if (action === "lens" && value !== undefined) {
          this.blackmagicNote = `Switched iPhone lens to ${value}mm.`;
        } else if (action === "lock-tracking") {
          this.blackmagicNote = "Locked crisp 1/120s motion shutter (ISO 1600 · 5000K).";
        } else if (action === "auto") {
          this.blackmagicNote = "Restored Auto exposure & continuous autofocus.";
        } else if (action === "focus-once") {
          this.blackmagicNote = "Triggered one-shot autofocus.";
        } else {
          this.blackmagicNote = "Updated Blackmagic Camera settings.";
        }
      } else {
        this.blackmagicError = res.error || res.phone?.error || "Could not update camera control.";
      }
    } catch (err) {
      if (this.mounted) {
        this.blackmagicError = err instanceof Error ? err.message : "Camera control failed.";
      }
    } finally {
      if (this.mounted) {
        this.blackmagicBusy = false;
        this.host.reconcileHeadlessBlackmagicImage();
        this.host.notify();
      }
    }
  }

  async installBackendModel(key: string): Promise<{ ok: boolean; error?: string }> {
    if (this.standalone || !this.serviceHealth?.ok) {
      return { ok: false, error: "Start Local Router (:8770) first to download weights." };
    }
    this.installingModelKey = key;
    this.host.notify();
    try {
      const res = await this.host.serviceClient.installModel(key);
      if (res.models) this.backendModels = res.models;
      if (res.engines) this.backendEngines = res.engines;
      return { ok: Boolean(res.ok), error: res.error };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Download failed" };
    } finally {
      this.installingModelKey = null;
      this.host.notify();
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
  }): Promise<void> {
    const updatedEngines = await this.host.serviceBridge.registerCustomModel({
      ...payload,
      serviceOnline: Boolean(this.serviceHealth?.ok),
    });
    if (updatedEngines) {
      this.backendEngines = updatedEngines;
      this.host.notify();
    }
  }

  async fetchBackendAudit(): Promise<BackendAuditReport | null> {
    if (this.standalone || !this.serviceHealth?.ok) return null;
    try {
      return await this.host.serviceClient.getAudit();
    } catch {
      return null;
    }
  }

  getMonitorLocalSupported(): boolean {
    return Boolean(this.monitor?.getSnapshot().localSupported ?? this.bridgeLocalSupported);
  }

  isMounted(): boolean {
    return this.mounted;
  }

  dispose(): void {
    this.mounted = false;
    this.teardownControlPlane();
    this.bmPollCleanup?.();
    this.bmPollCleanup = null;
    this.bmPollKey = "";

    if (this.mjpegRetryTimer !== null) {
      clearTimeout(this.mjpegRetryTimer);
      this.mjpegRetryTimer = null;
    }
    if (this.backendSyncTimer !== null) {
      clearTimeout(this.backendSyncTimer);
      this.backendSyncTimer = null;
    }
    if (this.onPageActiveListener) {
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", this.onPageActiveListener);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", this.onPageActiveListener);
      }
      this.onPageActiveListener = null;
    }
    this.host.serviceClient.setTransportEventListener(null);
    this.monitor?.dispose();
    this.monitor = null;
  }
}
