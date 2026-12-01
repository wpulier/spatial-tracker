import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  classifyTransportError,
  isTransportUnreachableError,
  SpatialTrackerServiceClient,
  TrackerTransportError,
  type TrackerServiceHealth,
  type TrackerTransportEvent,
} from "../sources/backend-client";
import {
  ServiceConnectionMonitor,
  SpatialServiceBridge,
  type ServiceConnectionState,
} from "./service-bridge";

function makeHealth(overrides?: Partial<TrackerServiceHealth>): TrackerServiceHealth {
  return {
    ok: true,
    owner: "tracker",
    version: 2,
    port: 8770,
    srtPort: 9720,
    settingsPort: 8772,
    capabilities: ["apple-vision-ane"],
    cameraState: "waiting",
    cameraLive: false,
    frameCount: 0,
    fps: 0,
    ...overrides,
  };
}

function makeJsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  } as Response;
}

describe("SpatialTrackerServiceClient typed transport error & telemetry contract", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("classifies network TypeError as unreachable, emits transport event, and avoids leaking raw 'Failed to fetch'", async () => {
    const events: TrackerTransportEvent[] = [];
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    client.setTransportEventListener((ev) => events.push(ev));

    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));

    const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" });
    await expect(
      client.inferFrameBinary(blob, {
        tasks: ["body3d"],
        engines: { pose: "backend:apple-vision-body3d" },
        mirrorX: true,
        edgeThreshold: 50,
      }),
    ).rejects.toMatchObject({
      name: "TrackerTransportError",
      kind: "unreachable",
      message: "Local Router (:8770) unreachable",
      pathname: "/api/infer-bin",
    });

    expect(events).toEqual([{ ok: false, kind: "unreachable", pathname: "/api/infer-bin" }]);
    expect(isTransportUnreachableError(new TypeError("Failed to fetch"))).toBe(true);
    expect(classifyTransportError(new TypeError("Failed to fetch")).kind).toBe("unreachable");
  });

  it("distinguishes internal timeout from caller abort without triggering unreachable offline events", async () => {
    vi.useFakeTimers();
    const events: TrackerTransportEvent[] = [];
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    client.setTransportEventListener((ev) => events.push(ev));

    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    );

    // 1. Caller abort -> kind === "aborted"
    const externalCtrl = new AbortController();
    const pAbort = client.inferFrame(
      { tasks: ["body3d"], mirrorX: true, edgeThreshold: 50, useLatestFrame: true },
      { signal: externalCtrl.signal, timeoutMs: 5000 },
    );
    externalCtrl.abort();
    await expect(pAbort).rejects.toMatchObject({ kind: "aborted" });

    // 2. Internal timeout -> kind === "timeout"
    const pTimeout = client.inferFrame(
      { tasks: ["body3d"], mirrorX: true, edgeThreshold: 50, useLatestFrame: true },
      { timeoutMs: 2000 },
    );
    const timeoutExpectation = expect(pTimeout).rejects.toMatchObject({
      kind: "timeout",
      message: "Timed out after 2s",
    });
    await vi.advanceTimersByTimeAsync(2100);
    await timeoutExpectation;

    // Neither caller abort nor timeout should emit an unreachable outage event
    expect(events).toEqual([]);
  });

  it("treats HTTP 500 JSON error as reachable server error (not router-offline) and skips telemetry on /api/health", async () => {
    const events: TrackerTransportEvent[] = [];
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    client.setTransportEventListener((ev) => events.push(ev));

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/health")) {
        throw new TypeError("Failed to fetch");
      }
      return makeJsonResponse({ ok: false, error: "Router internal error: RuntimeError: boom" }, 500);
    });

    await expect(client.health()).rejects.toBeInstanceOf(TrackerTransportError);
    expect(events).toEqual([]);

    await expect(client.queryVlm({ prompt: "hello" })).rejects.toMatchObject({
      kind: "http",
      status: 500,
      message: "Router internal error: RuntimeError: boom",
    });
    expect(events).toEqual([{ ok: true, pathname: "/api/vlm/query", status: 500 }]);
  });

  it("keeps HTTP 200 { ok: false } responses non-throwing for setPhoneHost & discoverPhone while emitting telemetry", async () => {
    const events: TrackerTransportEvent[] = [];
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    client.setTransportEventListener((ev) => events.push(ev));

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      makeJsonResponse({ ok: false, phone: { reachable: false, error: "Phone not on Wi-Fi" } }, 200),
    );

    const hostRes = await client.setPhoneHost("192.168.1.40");
    expect(hostRes.ok).toBe(false);
    expect(hostRes.phone?.reachable).toBe(false);

    const discRes = await client.discoverPhone();
    expect(discRes.ok).toBe(false);

    expect(events).toEqual([
      { ok: true, pathname: "/api/phone-host", status: 200 },
      { ok: true, pathname: "/api/discover", status: 200 },
    ]);
  });
});

describe("SpatialServiceBridge & ServiceConnectionMonitor state machine", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("accepts both `localSupported` and `supported` keys from the lifecycle endpoint", async () => {
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    const bridge = new SpatialServiceBridge(client, "/api/tracker/camera-bridge");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/tracker/camera-bridge") {
        return makeJsonResponse({ localSupported: true, running: false }, 200);
      }
      throw new TypeError("Failed to fetch");
    });

    const r1 = await bridge.probe({ silent: true });
    expect(r1.localSupported).toBe(true);
    expect(r1.health).toBeNull();

    fetchSpy.mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/tracker/camera-bridge") {
        return makeJsonResponse({ supported: true, running: false }, 200);
      }
      throw new TypeError("Failed to fetch");
    });

    const r2 = await bridge.probe({ silent: true });
    expect(r2.localSupported).toBe(true);
  });

  it("deduplicates concurrent probes (single-flight) and recovers cleanly during a brief restart via reconnecting grace window", async () => {
    let healthCalls = 0;
    let routerOnline = true;

    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    const bridge = new SpatialServiceBridge(client, "/api/tracker/camera-bridge");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/tracker/camera-bridge") {
        return makeJsonResponse({ localSupported: true, running: routerOnline }, 200);
      }
      if (url.endsWith("/api/health")) {
        healthCalls += 1;
        if (!routerOnline) throw new TypeError("Failed to fetch");
        return makeJsonResponse(makeHealth(), 200);
      }
      if (url.endsWith("/api/router")) {
        return makeJsonResponse({ ok: true, engines: [], routing: {}, activeModalities: [] }, 200);
      }
      if (url.endsWith("/api/models")) {
        return makeJsonResponse({ ok: true, models: [] }, 200);
      }
      return makeJsonResponse({}, 404);
    });

    const transitions: ServiceConnectionState[] = [];
    let recoveredCount = 0;
    const monitor = new ServiceConnectionMonitor(bridge, {
      fastRetryDelayMs: 800,
      backoffStepsMs: [3000, 6000],
      allowBackgroundPolling: true,
      onChange: (snap) => transitions.push(snap.state),
      onRecovered: () => {
        recoveredCount += 1;
      },
    });

    // Concurrent mount probes share 1 single-flight /api/health call
    await Promise.all([monitor.probe({ silent: true }), monitor.probe({ silent: true })]);
    expect(healthCalls).toBe(1);
    expect(monitor.getSnapshot().state).toBe("online");

    // Router restarts: brief outage fails fast probe #1, then comes back before fast probe #2
    routerOnline = false;
    monitor.reportUnreachable();
    monitor.reportUnreachable(); // duplicate bursts ignored while reconnecting
    expect(monitor.getSnapshot().state).toBe("reconnecting");

    // Flush fast probe #1 (fails while still in grace window -> stays "reconnecting", never flashes "offline")
    await vi.advanceTimersByTimeAsync(10);
    expect(monitor.getSnapshot().state).toBe("reconnecting");

    // Server comes back up before fast probe #2 at 800ms
    routerOnline = true;
    await vi.advanceTimersByTimeAsync(850);
    expect(monitor.getSnapshot().state).toBe("online");
    expect(recoveredCount).toBe(1);
    expect(transitions).not.toContain("offline");

    monitor.dispose();
  });

  it("transitions online -> reconnecting -> offline after 2 failed fast probes and uses exponential backoff + focus recovery", async () => {
    let healthCalls = 0;
    let routerOnline = true;

    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    const bridge = new SpatialServiceBridge(client, "/api/tracker/camera-bridge");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/tracker/camera-bridge") {
        return makeJsonResponse({ localSupported: true, running: routerOnline }, 200);
      }
      if (url.endsWith("/api/health")) {
        healthCalls += 1;
        if (!routerOnline) throw new TypeError("Failed to fetch");
        return makeJsonResponse(makeHealth(), 200);
      }
      if (url.endsWith("/api/router")) {
        return makeJsonResponse({ ok: true, engines: [], routing: {}, activeModalities: [] }, 200);
      }
      if (url.endsWith("/api/models")) {
        return makeJsonResponse({ ok: true, models: [] }, 200);
      }
      return makeJsonResponse({}, 404);
    });

    let recoveredCount = 0;
    const monitor = new ServiceConnectionMonitor(bridge, {
      fastRetryDelayMs: 500,
      backoffStepsMs: [3000, 6000, 12000],
      allowBackgroundPolling: true,
      isPageVisible: () => true,
      onRecovered: () => {
        recoveredCount += 1;
      },
    });

    await monitor.probe({ silent: true });
    expect(monitor.getSnapshot().state).toBe("online");
    expect(healthCalls).toBe(1);

    // Router goes down permanently
    routerOnline = false;
    monitor.reportUnreachable();
    await vi.advanceTimersByTimeAsync(10); // fast probe #1 -> call #2
    expect(monitor.getSnapshot().state).toBe("reconnecting");
    expect(healthCalls).toBe(2);

    await vi.advanceTimersByTimeAsync(520); // fast probe #2 -> call #3 -> offline
    expect(monitor.getSnapshot().state).toBe("offline");
    expect(monitor.getSnapshot().health).toBeNull();
    expect(healthCalls).toBe(3);

    // Exponential backoff step 1: 3000ms
    await vi.advanceTimersByTimeAsync(2900);
    expect(healthCalls).toBe(3);
    await vi.advanceTimersByTimeAsync(200);
    expect(healthCalls).toBe(4);

    // Exponential backoff step 2: 6000ms (nothing at +3s)
    await vi.advanceTimersByTimeAsync(3100);
    expect(healthCalls).toBe(4);

    // User starts router in terminal and focuses tab -> instant recovery!
    routerOnline = true;
    monitor.notifyPageActive();
    await vi.advanceTimersByTimeAsync(10);
    expect(monitor.getSnapshot().state).toBe("online");
    expect(recoveredCount).toBe(1);

    monitor.dispose();
  });

  it("performs zero background polling when localSupported is false and router was never connected (Vercel/CI safe)", async () => {
    let healthCalls = 0;
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    const bridge = new SpatialServiceBridge(client, "/api/tracker/camera-bridge");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/tracker/camera-bridge") {
        return makeJsonResponse({ localSupported: false, running: false }, 200);
      }
      if (url.endsWith("/api/health")) {
        healthCalls += 1;
        throw new TypeError("Failed to fetch");
      }
      return makeJsonResponse({}, 404);
    });

    const monitor = new ServiceConnectionMonitor(bridge, {
      backoffStepsMs: [1000, 2000],
      allowBackgroundPolling: true,
      isPageVisible: () => true,
    });

    await monitor.probe({ silent: true });
    expect(monitor.getSnapshot().state).toBe("offline");
    expect(healthCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(30_000);
    monitor.notifyPageActive();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(healthCalls).toBe(1);

    monitor.dispose();
  });

  it("surfaces launcher error in startAndConnect and suppresses background polling after explicit stopAndMarkOffline", async () => {
    let healthCalls = 0;
    const client = new SpatialTrackerServiceClient("http://127.0.0.1:8770");
    const bridge = new SpatialServiceBridge(client, "/api/tracker/camera-bridge");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/tracker/camera-bridge" && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as { action?: string };
        if (body.action === "start") {
          return makeJsonResponse({ ok: false, localSupported: false, error: "Local-only router" }, 400);
        }
        return makeJsonResponse({ ok: true, running: false }, 200);
      }
      if (url === "/api/tracker/camera-bridge") {
        return makeJsonResponse({ localSupported: true, running: true }, 200);
      }
      if (url.endsWith("/api/health")) {
        healthCalls += 1;
        return makeJsonResponse(makeHealth(), 200);
      }
      return makeJsonResponse({ ok: true, engines: [], models: [] }, 200);
    });

    const monitor = new ServiceConnectionMonitor(bridge, {
      backoffStepsMs: [1000],
      allowBackgroundPolling: true,
      isPageVisible: () => true,
    });

    await monitor.probe({ silent: true });
    expect(monitor.getSnapshot().state).toBe("online");
    expect(healthCalls).toBe(1);

    // Explicit stop should keep offline and NOT auto-poll behind the user's back
    await monitor.stopAndMarkOffline();
    expect(monitor.getSnapshot().state).toBe("offline");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(healthCalls).toBe(1);

    // Non-local start returns error immediately without useless polling
    const startRes = await monitor.startAndConnect();
    expect(startRes.ok).toBe(false);
    expect(startRes.error).toBe("Local-only router");
    expect(healthCalls).toBe(1);

    monitor.dispose();
  });
});
