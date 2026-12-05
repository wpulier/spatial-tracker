import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpatialTrackerServiceClient } from "../sources/backend-client";
import {
  HubControlClient,
  parseHubControlEvent,
  type HubControlEvent,
  type HubControlSocketLike,
  type HubControlTransportKind,
} from "./hub-control-client";

class FakeSocket implements HubControlSocketLike {
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  closed = false;

  constructor(public readonly url: string) {}

  close(): void {
    this.closed = true;
  }

  emitOpen(): void {
    this.onopen?.({});
  }

  emitMessage(payload: unknown): void {
    this.onmessage?.({ data: typeof payload === "string" ? payload : JSON.stringify(payload) });
  }

  emitError(): void {
    this.onerror?.({});
  }

  emitClose(): void {
    this.onclose?.({});
  }
}

describe("HubControlClient (unified :8771 WS + /api/events SSE adapter)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("parses hub.snapshot, hub.blackmagic, defaults_updated, projects_updated, models_updated, and router_updated", () => {
    expect(
      parseHubControlEvent(
        JSON.stringify({
          type: "hub.snapshot",
          bootId: "b1",
          health: { ok: true, owner: "tracker", version: 3, port: 8770, srtPort: 9720, settingsPort: 8772, capabilities: [], cameraState: "waiting", cameraLive: false, frameCount: 0, fps: 0 },
          engines: [],
          projects: [],
        }),
      )?.type,
    ).toBe("hub.snapshot");
    expect(parseHubControlEvent({ type: "hub.blackmagic", bootId: "b1" })?.type).toBe("hub.blackmagic");
    expect(parseHubControlEvent({ type: "defaults_updated", updatedAtMs: 123 })?.type).toBe("defaults_updated");
    expect(parseHubControlEvent({ type: "projects_updated", projectId: "telescope" })?.type).toBe("projects_updated");
    expect(
      parseHubControlEvent({
        type: "project_defaults_synced",
        projectId: "telescope",
        bundledHash: "fnv1a-deadbeef",
        defaultsPath: "src/tracker-project.defaults.json",
        updatedAtMs: 456,
      }),
    ).toMatchObject({
      type: "project_defaults_synced",
      projectId: "telescope",
      bundledHash: "fnv1a-deadbeef",
    });
    expect(
      parseHubControlEvent({
        type: "project_readout",
        projectId: "telescope",
        readout: { id: "motor", state: "zooming", verdict: "Zooming 1.4x" },
        updatedAtMs: 789,
      }),
    ).toMatchObject({
      type: "project_readout",
      projectId: "telescope",
      readout: { id: "motor", state: "zooming", verdict: "Zooming 1.4x" },
    });
    // Malformed project_readout without projectId/readout is dropped safely
    expect(parseHubControlEvent({ type: "project_readout", projectId: "telescope" })).toBeNull();
    // QA studies / vault clips changed: views watching tracker.qaRevision refetch.
    expect(parseHubControlEvent({ type: "studies_updated", study: "telescope/motor/a" })?.type).toBe("studies_updated");
    expect(parseHubControlEvent({ type: "datasets_updated", datasetId: "x" })?.type).toBe("datasets_updated");
    expect(parseHubControlEvent({ type: "models_updated", key: "da2-coreml" })?.type).toBe("models_updated");
    expect(parseHubControlEvent({ type: "router_updated" })?.type).toBe("router_updated");
    expect(parseHubControlEvent({ type: "pong" })).toBeNull();
    expect(parseHubControlEvent("not-json")).toBeNull();
  });

  it("connects to :8771/?channel=control, streams unified HubControlEvents, and signals instant disconnect on ws.onclose", () => {
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    const wsCreated: FakeSocket[] = [];
    const sseCreated: FakeSocket[] = [];
    const events: HubControlEvent[] = [];
    const transports: HubControlTransportKind[] = [];
    const disconnects: HubControlTransportKind[] = [];

    const control = new HubControlClient(client, {
      webSocketFactory: (url) => {
        const s = new FakeSocket(url);
        wsCreated.push(s);
        return s;
      },
      eventSourceFactory: (url) => {
        const s = new FakeSocket(url);
        sseCreated.push(s);
        return s;
      },
      onEvent: (ev) => events.push(ev),
      onTransportChange: (t) => transports.push(t),
      onDisconnect: (from) => disconnects.push(from),
    });

    control.connect({ wsPort: 8771 });
    expect(wsCreated).toHaveLength(1);
    expect(wsCreated[0].url).toBe("ws://127.0.0.1:8771/?channel=control");
    expect(sseCreated).toHaveLength(0);

    // Socket open alone does NOT prove control-channel support (legacy v0.1.0 hub opens :8771 as frame stream)
    wsCreated[0].emitOpen();
    expect(control.getTransport()).toBe("none");
    expect(control.isWebSocketActive()).toBe(false);

    // First valid control event (hub.snapshot) confirms WS control support and cancels SSE fallback
    wsCreated[0].emitMessage({ type: "hub.snapshot", bootId: "boot-1", projects: [], engines: [] });
    expect(control.getTransport()).toBe("ws");
    expect(control.isWebSocketActive()).toBe(true);
    expect(transports).toEqual(["ws"]);

    wsCreated[0].emitMessage({ type: "hub.blackmagic", bootId: "boot-1" });
    wsCreated[0].emitMessage({ type: "projects_updated", projectId: "telescope" });
    wsCreated[0].emitMessage({
      type: "project_defaults_synced",
      projectId: "telescope",
      bundledHash: "fnv1a-12345678",
    });
    wsCreated[0].emitMessage({
      type: "project_readout",
      projectId: "telescope",
      readout: { id: "motor", state: "idle", verdict: "Ready" },
    });
    expect(events.map((e) => e.type)).toEqual([
      "hub.snapshot",
      "hub.blackmagic",
      "projects_updated",
      "project_defaults_synced",
      "project_readout",
    ]);

    // Instant <50ms disconnect notification when `:8771` closes mid-session
    wsCreated[0].emitClose();
    expect(control.getTransport()).toBe("none");
    expect(disconnects).toEqual(["ws"]);
    expect(sseCreated).toHaveLength(0);

    control.disconnect();
  });

  it("falls back cleanly to /api/events SSE using the exact same HubControlEvent adapter when WS fails or times out", () => {
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    const wsCreated: FakeSocket[] = [];
    const sseCreated: FakeSocket[] = [];
    const events: HubControlEvent[] = [];
    const transports: HubControlTransportKind[] = [];
    const disconnects: HubControlTransportKind[] = [];

    const control = new HubControlClient(client, {
      wsConnectTimeoutMs: 500,
      webSocketFactory: (url) => {
        const s = new FakeSocket(url);
        wsCreated.push(s);
        return s;
      },
      eventSourceFactory: (url) => {
        const s = new FakeSocket(url);
        sseCreated.push(s);
        return s;
      },
      onEvent: (ev) => events.push(ev),
      onTransportChange: (t) => transports.push(t),
      onDisconnect: (from) => disconnects.push(from),
    });

    control.connect({ wsPort: 8771 });
    expect(wsCreated).toHaveLength(1);
    expect(sseCreated).toHaveLength(0);

    // WS never opens within 500ms -> closes WS and falls back to `/api/events` SSE
    vi.advanceTimersByTime(500);
    expect(wsCreated[0].closed).toBe(true);
    expect(sseCreated).toHaveLength(1);
    expect(sseCreated[0].url).toBe("http://127.0.0.1:8770/api/events");

    sseCreated[0].emitOpen();
    expect(control.getTransport()).toBe("sse");
    expect(transports).toEqual(["sse"]);

    sseCreated[0].emitMessage({ type: "hub.blackmagic", bootId: "boot-sse" });
    sseCreated[0].emitMessage({ type: "defaults_updated", updatedAtMs: 999 });
    expect(events.map((e) => e.type)).toEqual(["hub.blackmagic", "defaults_updated"]);

    // Established SSE drop reports disconnect cleanly
    sseCreated[0].emitError();
    expect(control.getTransport()).toBe("none");
    expect(disconnects).toEqual(["sse"]);

    control.disconnect();
    expect(sseCreated[0].closed).toBe(true);
  });

  it("skips WS immediately when wsPort is null (stdlib-only Python) and connects directly to SSE fallback", () => {
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    const wsCreated: FakeSocket[] = [];
    const sseCreated: FakeSocket[] = [];

    const control = new HubControlClient(client, {
      webSocketFactory: (url) => {
        const s = new FakeSocket(url);
        wsCreated.push(s);
        return s;
      },
      eventSourceFactory: (url) => {
        const s = new FakeSocket(url);
        sseCreated.push(s);
        return s;
      },
      onEvent: () => {},
    });

    control.connect({ wsPort: null });
    expect(wsCreated).toHaveLength(0);
    expect(sseCreated).toHaveLength(1);
    control.disconnect();
  });

  it("falls back to SSE when connected to a legacy v0.1.0 WS frame socket that opens cleanly but never emits control events", () => {
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    const wsCreated: FakeSocket[] = [];
    const sseCreated: FakeSocket[] = [];
    const events: HubControlEvent[] = [];
    const transports: HubControlTransportKind[] = [];

    const control = new HubControlClient(client, {
      wsConnectTimeoutMs: 300,
      webSocketFactory: (url) => {
        const s = new FakeSocket(url);
        wsCreated.push(s);
        return s;
      },
      eventSourceFactory: (url) => {
        const s = new FakeSocket(url);
        sseCreated.push(s);
        return s;
      },
      onEvent: (ev) => events.push(ev),
      onTransportChange: (t) => transports.push(t),
    });

    control.connect({ wsPort: 8771 });
    expect(wsCreated).toHaveLength(1);

    // Legacy v0.1.0 hub accepts the socket and only streams frame payloads (no hub.snapshot)
    wsCreated[0].emitOpen();
    wsCreated[0].emitMessage({ hands: [], fps: 30 });
    expect(control.getTransport()).toBe("none");
    expect(sseCreated).toHaveLength(0);

    // After handshake timeout without a control frame, legacy WS is closed and SSE fallback takes over
    vi.advanceTimersByTime(300);
    expect(wsCreated[0].closed).toBe(true);
    expect(sseCreated).toHaveLength(1);
    sseCreated[0].emitOpen();
    expect(control.getTransport()).toBe("sse");
    expect(transports).toEqual(["sse"]);

    sseCreated[0].emitMessage({ type: "projects_updated", projectId: "legacy-app" });
    expect(events.map((e) => e.type)).toEqual(["projects_updated"]);
    control.disconnect();
  });

  it("skips WS immediately when health reports controlWsSupported=false (legacy v0.1.0 capability check)", () => {
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    const wsCreated: FakeSocket[] = [];
    const sseCreated: FakeSocket[] = [];

    const control = new HubControlClient(client, {
      webSocketFactory: (url) => {
        const s = new FakeSocket(url);
        wsCreated.push(s);
        return s;
      },
      eventSourceFactory: (url) => {
        const s = new FakeSocket(url);
        sseCreated.push(s);
        return s;
      },
      onEvent: () => {},
    });

    control.connect({ wsPort: 8771, controlWsSupported: false });
    expect(wsCreated).toHaveLength(0);
    expect(sseCreated).toHaveLength(1);
    control.disconnect();
  });
});
