/**
 * Unified Hub Control-Plane Client (`:8771/?channel=control` WebSocket + `/api/events` SSE fallback).
 *
 * Both transports feed the EXACT same `HubControlEvent` union so consumers never maintain two
 * parallel control state machines:
 * - Primary (`ws`): persistent localhost WebSocket on `:8771/?channel=control` receiving an
 *   immediate `hub.snapshot` on connect, live `hub.blackmagic` / `defaults_updated` /
 *   `projects_updated` / `models_updated` / `router_updated` pushes, and <50ms disconnect
 *   detection via `ws.onclose`.
 * - Fallback (`sse`): zero-video-frame `/api/events` EventSource if `websockets` is not
 *   installed in a stdlib-only Python runtime or the WS handshake fails/times out.
 */
import type { SpatialProjectConfigRecord } from "../core/projects-store";
import type { ReadoutFrame } from "../core/readout";
import type { RouterEngineDescriptor } from "../protocol";
import type {
  BackendModelSlot,
  SpatialTrackerServiceClient,
  TrackerBlackmagicDoctor,
  TrackerServiceHealth,
} from "../sources/backend-client";

export type HubControlTransportKind = "ws" | "sse" | "none";

export type HubControlEvent =
  | {
      type: "hub.snapshot";
      bootId?: string;
      updatedAtMs?: number;
      health?: TrackerServiceHealth;
      doctor?: TrackerBlackmagicDoctor;
      engines?: RouterEngineDescriptor[];
      models?: BackendModelSlot[];
      defaults?: Record<string, unknown> | null;
      projects?: SpatialProjectConfigRecord[];
    }
  | {
      type: "hub.blackmagic";
      bootId?: string;
      updatedAtMs?: number;
      health?: TrackerServiceHealth;
      doctor?: TrackerBlackmagicDoctor;
    }
  | {
      type: "defaults_updated";
      updatedAtMs?: number;
    }
  | {
      type: "projects_updated";
      projectId?: string;
      deleted?: boolean;
      updatedAtMs?: number;
    }
  | {
      type: "models_updated";
      key?: string;
      updatedAtMs?: number;
    }
  | {
      type: "router_updated";
      updatedAtMs?: number;
    }
  | {
      /** QA studies or vault clips changed (docs/QA_STUDIES.md): footage, labels, runs, experiments. */
      type: "studies_updated" | "datasets_updated";
      updatedAtMs?: number;
    }
  | {
      type: "osc_updated";
      osc?: Record<string, unknown>;
      updatedAtMs?: number;
    }
  | {
      type: "stage_calibration_updated";
      rigId?: string;
      projectId?: string | null;
      updatedAtMs?: number;
    }
  | {
      type: "project_defaults_synced";
      projectId?: string;
      bundledHash?: string;
      defaultsPath?: string;
      reloaded?: boolean;
      updatedAtMs?: number;
    }
  | {
      type: "project_readout";
      projectId?: string;
      readout?: ReadoutFrame;
      updatedAtMs?: number;
    }
  | {
      type: "trainer.started" | "trainer.progress" | "trainer.completed" | "trainer.failed" | "trainer.cancelled";
      jobId?: string;
      kind?: string;
      projectId?: string;
      phase?: string;
      progress?: number;
      epoch?: number;
      totalEpochs?: number;
      loss?: number | null;
      valF1?: number | null;
      valAcc?: number | null;
      modelId?: string;
      result?: Record<string, unknown>;
      error?: string;
      updatedAtMs?: number;
    };

export interface HubControlSocketLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  close: () => void;
}

export interface HubControlClientOptions {
  wsConnectTimeoutMs?: number;
  webSocketFactory?: (url: string) => HubControlSocketLike;
  eventSourceFactory?: (url: string) => HubControlSocketLike;
  onEvent: (event: HubControlEvent) => void;
  onTransportChange?: (transport: HubControlTransportKind) => void;
  onDisconnect?: (fromTransport: HubControlTransportKind) => void;
}

export function parseHubControlEvent(raw: unknown): HubControlEvent | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") return null;
  const rec = obj as Record<string, unknown>;
  const t = rec.type;
  if (typeof t !== "string") return null;

  switch (t) {
    case "hub.snapshot":
      return {
        type: "hub.snapshot",
        bootId: typeof rec.bootId === "string" ? rec.bootId : undefined,
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
        health: rec.health && typeof rec.health === "object" ? (rec.health as TrackerServiceHealth) : undefined,
        doctor: rec.doctor && typeof rec.doctor === "object" ? (rec.doctor as TrackerBlackmagicDoctor) : undefined,
        engines: Array.isArray(rec.engines) ? (rec.engines as RouterEngineDescriptor[]) : undefined,
        models: Array.isArray(rec.models) ? (rec.models as BackendModelSlot[]) : undefined,
        defaults:
          rec.defaults === null || (rec.defaults && typeof rec.defaults === "object")
            ? (rec.defaults as Record<string, unknown> | null)
            : undefined,
        projects: Array.isArray(rec.projects) ? (rec.projects as SpatialProjectConfigRecord[]) : undefined,
      };
    case "hub.blackmagic":
      return {
        type: "hub.blackmagic",
        bootId: typeof rec.bootId === "string" ? rec.bootId : undefined,
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
        health: rec.health && typeof rec.health === "object" ? (rec.health as TrackerServiceHealth) : undefined,
        doctor: rec.doctor && typeof rec.doctor === "object" ? (rec.doctor as TrackerBlackmagicDoctor) : undefined,
      };
    case "defaults_updated":
      return {
        type: "defaults_updated",
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
      };
    case "projects_updated":
      return {
        type: "projects_updated",
        projectId: typeof rec.projectId === "string" ? rec.projectId : undefined,
        deleted: typeof rec.deleted === "boolean" ? rec.deleted : undefined,
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
      };
    case "models_updated":
      return {
        type: "models_updated",
        key: typeof rec.key === "string" ? rec.key : undefined,
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
      };
    case "router_updated":
      return {
        type: "router_updated",
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
      };
    case "studies_updated":
    case "datasets_updated":
      return {
        type: rec.type === "studies_updated" ? "studies_updated" : "datasets_updated",
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
      };
    case "osc_updated":
      return {
        type: "osc_updated",
        osc: rec.osc && typeof rec.osc === "object" ? (rec.osc as Record<string, unknown>) : undefined,
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
      };
    case "stage_calibration_updated":
      return {
        type: "stage_calibration_updated",
        rigId: typeof rec.rigId === "string" ? rec.rigId : undefined,
        projectId: typeof rec.projectId === "string" ? rec.projectId : null,
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
      };
    case "project_defaults_synced":
      return {
        type: "project_defaults_synced",
        projectId: typeof rec.projectId === "string" ? rec.projectId : undefined,
        bundledHash: typeof rec.bundledHash === "string" ? rec.bundledHash : undefined,
        defaultsPath: typeof rec.defaultsPath === "string" ? rec.defaultsPath : undefined,
        reloaded: typeof rec.reloaded === "boolean" ? rec.reloaded : undefined,
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
      };
    case "project_readout": {
      const pid = typeof rec.projectId === "string" ? rec.projectId.trim() : "";
      const ro =
        rec.readout &&
        typeof rec.readout === "object" &&
        typeof (rec.readout as { verdict?: unknown }).verdict === "string"
          ? (rec.readout as ReadoutFrame)
          : null;
      if (!pid || !ro) return null;
      return {
        type: "project_readout",
        projectId: pid,
        readout: ro,
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
      };
    }
    case "trainer.started":
    case "trainer.progress":
    case "trainer.completed":
    case "trainer.failed":
      return {
        type: t,
        jobId: typeof rec.jobId === "string" ? rec.jobId : undefined,
        kind: typeof rec.kind === "string" ? rec.kind : undefined,
        projectId: typeof rec.projectId === "string" ? rec.projectId : undefined,
        progress: typeof rec.progress === "number" ? rec.progress : undefined,
        epoch: typeof rec.epoch === "number" ? rec.epoch : undefined,
        totalEpochs: typeof rec.totalEpochs === "number" ? rec.totalEpochs : undefined,
        loss: typeof rec.loss === "number" ? rec.loss : null,
        valF1: typeof rec.valF1 === "number" ? rec.valF1 : null,
        valAcc: typeof rec.valAcc === "number" ? rec.valAcc : null,
        result: rec.result && typeof rec.result === "object" ? (rec.result as Record<string, unknown>) : undefined,
        error: typeof rec.error === "string" ? rec.error : undefined,
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : undefined,
      };
    default:
      return null;
  }
}

function isHeadlessTestDom(): boolean {
  return /happy-dom|jsdom/i.test(typeof navigator !== "undefined" ? navigator.userAgent : "");
}

export class HubControlClient {
  private transport: HubControlTransportKind = "none";
  private closed = true;
  private ws: HubControlSocketLike | null = null;
  private es: HubControlSocketLike | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly wsConnectTimeoutMs: number;

  constructor(
    private readonly serviceClient: SpatialTrackerServiceClient,
    private readonly options: HubControlClientOptions,
  ) {
    this.wsConnectTimeoutMs = options.wsConnectTimeoutMs ?? 1200;
  }

  getTransport(): HubControlTransportKind {
    return this.transport;
  }

  isWebSocketActive(): boolean {
    return this.transport === "ws";
  }

  private setTransport(next: HubControlTransportKind): void {
    if (this.transport === next) return;
    this.transport = next;
    this.options.onTransportChange?.(next);
  }

  private clearTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private dispatchRaw(raw: unknown): HubControlEvent | null {
    if (this.closed) return null;
    const ev = parseHubControlEvent(raw);
    if (ev) {
      this.options.onEvent(ev);
    }
    return ev;
  }

  connect(opts?: { wsPort?: number | null; controlWsSupported?: boolean }): void {
    this.disconnect();
    this.closed = false;

    const customWs = this.options.webSocketFactory;
    const customSse = this.options.eventSourceFactory;
    const headless = isHeadlessTestDom();
    if (headless && !customWs && !customSse) {
      return;
    }

    if (opts?.controlWsSupported === false) {
      this.openSseFallback();
      return;
    }

    const wsUrl = this.serviceClient.controlWsUrl(opts?.wsPort);
    const canTryWs = Boolean(
      wsUrl && (customWs || (typeof WebSocket !== "undefined" && typeof window !== "undefined")),
    );

    if (canTryWs && wsUrl) {
      this.openWebSocket(wsUrl);
      return;
    }
    this.openSseFallback();
  }

  private openWebSocket(wsUrl: string): void {
    let confirmed = false;
    let fellBack = false;

    const fallbackToSse = () => {
      if (this.closed || confirmed || fellBack) return;
      fellBack = true;
      this.clearTimer();
      const sock = this.ws;
      this.ws = null;
      if (sock) {
        sock.onopen = null;
        sock.onmessage = null;
        sock.onerror = null;
        sock.onclose = null;
        try {
          sock.close();
        } catch {
          // ignore close errors during fallback
        }
      }
      this.openSseFallback();
    };

    try {
      const sock: HubControlSocketLike = this.options.webSocketFactory
        ? this.options.webSocketFactory(wsUrl)
        : (new WebSocket(wsUrl) as unknown as HubControlSocketLike);
      this.ws = sock;

      // Keep fallback armed until the hub proves control-channel support with a real control frame
      // (a legacy v0.1.0 hub opens the frame socket on :8771 without ever emitting hub.snapshot).
      this.connectTimer = setTimeout(fallbackToSse, this.wsConnectTimeoutMs);

      sock.onopen = () => {
        if (this.closed || this.ws !== sock) return;
        // Intentionally do NOT declare WS active or clear connectTimer here;
        // wait for the first valid HubControlEvent (hub.snapshot / control push).
      };

      sock.onmessage = (ev) => {
        if (this.closed || this.ws !== sock) return;
        const parsed = parseHubControlEvent(ev.data);
        if (!parsed) return;
        if (!confirmed) {
          confirmed = true;
          this.clearTimer();
          this.setTransport("ws");
        }
        if (this.closed || this.ws !== sock) return;
        this.options.onEvent(parsed);
      };

      sock.onerror = () => {
        if (this.closed || this.ws !== sock) return;
        if (!confirmed) {
          fallbackToSse();
        }
      };

      sock.onclose = () => {
        if (this.closed || this.ws !== sock) return;
        this.clearTimer();
        this.ws = null;
        if (!confirmed) {
          fallbackToSse();
          return;
        }
        const prev = this.transport;
        this.setTransport("none");
        this.options.onDisconnect?.(prev);
      };
    } catch {
      fallbackToSse();
    }
  }

  private openSseFallback(): void {
    if (this.closed) return;
    const customSse = this.options.eventSourceFactory;
    if (!customSse && (typeof EventSource === "undefined" || typeof window === "undefined")) {
      return;
    }

    let opened = false;
    try {
      const sseUrl = this.serviceClient.url("/api/events");
      const es: HubControlSocketLike = customSse
        ? customSse(sseUrl)
        : (new EventSource(sseUrl) as unknown as HubControlSocketLike);
      this.es = es;

      es.onopen = () => {
        if (this.closed || this.es !== es) return;
        opened = true;
        this.setTransport("sse");
      };

      es.onmessage = (ev) => {
        if (this.closed || this.es !== es) return;
        this.dispatchRaw(ev.data);
      };

      es.onerror = () => {
        if (this.closed || this.es !== es) return;
        if (opened) {
          opened = false;
          const prev = this.transport;
          this.setTransport("none");
          this.options.onDisconnect?.(prev);
        }
      };
    } catch {
      this.setTransport("none");
    }
  }

  disconnect(): void {
    this.closed = true;
    this.clearTimer();
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close();
      } catch {
        // ignore close error
      }
    }
    if (this.es) {
      const es = this.es;
      this.es = null;
      es.onopen = null;
      es.onmessage = null;
      es.onerror = null;
      es.onclose = null;
      try {
        es.close();
      } catch {
        // ignore close error
      }
    }
    this.setTransport("none");
  }
}
