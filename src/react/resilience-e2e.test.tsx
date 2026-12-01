// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlackmagicConnectCard } from "./BlackmagicConnectCard";
import { ModelTransitionOverlay } from "./ModelTransitionOverlay";
import { SpatialTrackerProvider, useSpatialTracker, type SpatialTrackerContextValue } from "./provider";
import { StudioTopBar } from "./StudioTopBar";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeNoopCanvasCtx(): CanvasRenderingContext2D {
  return new Proxy(
    {
      canvas: { width: 640, height: 360 },
      measureText: () => ({ width: 24 }),
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      }),
    },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
        return () => {};
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

const BODY3D_ENGINE = {
  id: "backend:apple-vision-body3d",
  modality: "pose",
  label: "Apple Vision 3D Body Pose (17 Metric Joints · ANE)",
  shortLabel: "Apple Vision 3D",
  displayName: "Apple Vision 3D",
  runtime: "apple-vision-ane",
  runtimeTag: "ANE",
  location: "backend",
  available: true,
  status: "ready",
  statusDetail: "Metric 3D body joints in meters on ANE LIVE",
  tier: "ready",
  lane: "medium-25hz",
  backendTask: "body3d",
  signature: "17 metric 3D joints · ANE",
  notes: "Zero-download macOS VNDetectHumanBodyPose3DRequest returning metric 3D joints.",
};

const MOCK_HEALTH = {
  ok: true,
  owner: "tracker",
  version: 2,
  bootId: "boot-e2e-1",
  port: 8770,
  srtPort: 9720,
  settingsPort: 8772,
  capabilities: ["apple-vision-ane", "perception-router"],
  cameraState: "waiting",
  cameraLive: false,
  frameCount: 0,
  fps: 0,
};

async function waitUntil(
  predicate: () => boolean,
  describeState: () => string,
  timeoutMs = 4500,
  stepMs = 30,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, stepMs));
    });
  }
  expect(predicate(), describeState()).toBe(true);
}

describe("SpatialTracker end-to-end `:8770` transport & UI resilience (Apple Vision 3D)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let consoleErrors: string[] = [];
  let fakeVideoTime = 0;

  beforeEach(() => {
    consoleErrors = [];
    fakeVideoTime = 0;
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      consoleErrors.push(args.map((a) => (typeof a === "string" ? a : String(a))).join(" "));
    });

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      (() => makeNoopCanvasCtx()) as unknown as typeof HTMLCanvasElement.prototype.getContext,
    );
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
      configurable: true,
      writable: true,
      value: (cb: BlobCallback) => {
        cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" }));
      },
    });
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,/9j/2Q==");
    vi.spyOn(HTMLVideoElement.prototype, "play").mockResolvedValue(undefined);
    Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", { configurable: true, get: () => 640 });
    Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", { configurable: true, get: () => 360 });
    Object.defineProperty(HTMLVideoElement.prototype, "readyState", { configurable: true, get: () => 4 });
    Object.defineProperty(HTMLVideoElement.prototype, "currentTime", {
      configurable: true,
      get: () => {
        fakeVideoTime += 0.033;
        return fakeVideoTime;
      },
    });

    const fakeTrack = {
      label: "Built-in FaceTime HD Camera",
      stop: vi.fn(),
      getSettings: () => ({ deviceId: "cam-builtin-1" }),
    };
    const fakeStream = new MediaStream();
    Object.defineProperty(fakeStream, "getTracks", { value: () => [fakeTrack] });
    Object.defineProperty(fakeStream, "getVideoTracks", { value: () => [fakeTrack] });

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        enumerateDevices: vi.fn().mockResolvedValue([
          { kind: "videoinput", deviceId: "cam-builtin-1", label: "Built-in FaceTime HD Camera" },
        ]),
        getUserMedia: vi.fn().mockResolvedValue(fakeStream),
      },
    });

    window.localStorage.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("handles mid-stream :8770 restart (calm reconnecting -> auto-resume), full stop (amber Not Live -> Start :8770), and HTTP 500 (red Error -> awaited Retry) with zero 'Failed to fetch' leaks", async () => {
    let routerMode: "live" | "down" | "error500" = "live";
    let startEndpointCalls = 0;
    let healthCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes("/api/tracker/camera-bridge")) {
        if (init?.method === "POST") {
          startEndpointCalls += 1;
          routerMode = "live";
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, running: true, localSupported: true }),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ localSupported: true, running: routerMode !== "down" }),
        } as Response;
      }

      if (url.includes("/api/health")) {
        healthCalls += 1;
        if (routerMode === "down") {
          throw new TypeError("Failed to fetch");
        }
        return { ok: true, status: 200, json: async () => MOCK_HEALTH } as Response;
      }

      if (url.includes("/api/router")) {
        if (routerMode === "down") throw new TypeError("Failed to fetch");
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, engines: [BODY3D_ENGINE], routing: {}, activeModalities: [] }),
        } as Response;
      }

      if (url.includes("/api/models")) {
        if (routerMode === "down") throw new TypeError("Failed to fetch");
        return { ok: true, status: 200, json: async () => ({ ok: true, models: [] }) } as Response;
      }

      if (url.includes("/api/infer-bin") || url.includes("/api/infer")) {
        if (routerMode === "down") {
          throw new TypeError("Failed to fetch");
        }
        if (routerMode === "error500") {
          return {
            ok: false,
            status: 500,
            json: async () => ({
              ok: false,
              error: "Router internal error: RuntimeError: worker fault",
            }),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            pose: null,
            poses: [],
            activeEngines: { pose: "backend:apple-vision-body3d" },
            timingsMs: { "backend:apple-vision-body3d": 14.2 },
            routingStatus: {
              pose: {
                requestedModelId: "backend:apple-vision-body3d",
                actualModelId: "backend:apple-vision-body3d",
                runtimeTag: "ANE",
                state: "live",
                epoch: 0,
                framesFromModel: 1,
                latencyMs: 14.2,
                signature: "17 metric 3D joints · ANE",
              },
            },
          }),
        } as Response;
      }

      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    });

    let trackerRef: SpatialTrackerContextValue | null = null;
    function Harness() {
      const tracker = useSpatialTracker();
      trackerRef = tracker;
      return (
        <div>
          <StudioTopBar
            activeTab="gym"
            onChangeTab={() => {}}
            onOpenHardwareModal={() => {}}
          />
          <div className="relative h-64 w-96">
            <ModelTransitionOverlay categories={["pose"]} />
          </div>
        </div>
      );
    }

    await act(async () => {
      root.render(
        <SpatialTrackerProvider>
          <Harness />
        </SpatialTrackerProvider>,
      );
    });

    const diag = (step: string) => () =>
      `[${step}] running=${trackerRef?.running} state=${trackerRef?.serviceState} error=${trackerRef?.error} pose=${JSON.stringify(trackerRef?.summary.routingStatus.pose)} html=${container.querySelector('[data-testid="model-transition-overlay"]')?.outerHTML ?? "null"}`;

    await waitUntil(() => trackerRef?.serviceState === "online", diag("mount-online"));

    // Enter Solo Pose Gym -> Apple Vision 3D -> start webcam
    await act(async () => {
      trackerRef!.enterSoloGym("pose");
      trackerRef!.switchSessionModel("pose", "backend:apple-vision-body3d");
      await trackerRef!.start("webcam");
    });

    // Wait for Apple Vision 3D to produce verified live frames
    await waitUntil(() => trackerRef?.summary.routingStatus.pose?.state === "live", diag("initial-live"));
    expect(container.textContent).not.toContain("Failed to fetch");

    // --- JOURNEY 1: Brief :8770 restart mid-stream -> calm "Reconnecting" -> automatic recovery ---
    routerMode = "down";
    await waitUntil(() => trackerRef?.serviceState === "reconnecting", diag("j1-reconnecting"));
    await waitUntil(
      () => (container.textContent ?? "").includes("Reconnecting Apple Vision 3D"),
      diag("j1-reconnecting-pill"),
    );
    // Never leaks raw browser "Failed to fetch"
    expect(container.textContent).not.toContain("Failed to fetch");
    expect(container.querySelector("header")?.innerHTML).toContain("Reconnecting to Local Router (:8770)");

    // Router comes back before fast probe #2 (~800ms) -> auto-recovers live with zero manual clicks!
    routerMode = "live";
    await waitUntil(() => trackerRef?.serviceState === "online", diag("j1-recovered-online"));
    await waitUntil(() => trackerRef?.summary.routingStatus.pose?.state === "live", diag("j1-recovered-live"));

    // --- JOURNEY 2: Hard :8770 stop -> honest amber "Not Live" + 1-click "Start :8770" recovery ---
    routerMode = "down";
    await waitUntil(() => trackerRef?.serviceState === "offline", diag("j2-offline"), 4500);
    await waitUntil(
      () => {
        const overlay = container.querySelector('[data-testid="model-transition-overlay"]');
        return overlay?.getAttribute("data-transition-state") === "router-offline";
      },
      diag("j2-router-offline-pill"),
    );
    expect(container.textContent).not.toContain("Failed to fetch");
    const startBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Start :8770"),
    );
    expect(startBtn).toBeTruthy();

    await act(async () => {
      startBtn!.click();
    });
    await waitUntil(() => startEndpointCalls === 1 && trackerRef?.serviceState === "online", diag("j2-started-online"));
    await waitUntil(() => trackerRef?.summary.routingStatus.pose?.state === "live", diag("j2-started-live"));

    // --- JOURNEY 3: HTTP 500 server error while :8770 is online -> red Error + awaited Retry recovery ---
    routerMode = "error500";
    await waitUntil(
      () => {
        const overlay = container.querySelector('[data-testid="model-transition-overlay"]');
        return (
          overlay?.getAttribute("data-transition-state") === "unavailable" &&
          (overlay.textContent ?? "").includes("worker fault")
        );
      },
      diag("j3-http500-pill"),
    );
    // Server stayed online (never misclassified HTTP 500 as router-offline!)
    expect(trackerRef!.serviceState).toBe("online");
    expect(trackerRef!.serviceConnected).toBe(true);

    // Clear backend fault and click Retry -> awaits probeService() + recovers to live!
    routerMode = "live";
    const healthBeforeRetry = healthCalls;
    const retryBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => (b.textContent ?? "").trim() === "Retry",
    );
    expect(retryBtn).toBeTruthy();
    await act(async () => {
      retryBtn!.click();
    });
    await waitUntil(
      () => healthCalls > healthBeforeRetry && trackerRef?.summary.routingStatus.pose?.state === "live",
      diag("j3-retry-live"),
    );

    await act(async () => {
      trackerRef!.stop();
    });
    expect(consoleErrors).toEqual([]);
  }, 15_000);

  it("recovers Blackmagic SRT + browser MediaPipe Hands seamlessly across a :8770 --replace restart", async () => {
    let routerMode: "live" | "down" = "live";
    let bootId = "boot-bm-1";
    let blackmagicActiveCalls = 0;

    const makeBmHealth = () => ({
      ...MOCK_HEALTH,
      bootId,
      cameraState: "live",
      cameraLive: true,
      blackmagicActive: true,
      ffmpegAvailable: true,
      ffmpegRunning: true,
      frameCount: 42,
      fps: 30,
      phone: { reachable: true, via: "wifi", model: "iPhone 16 Pro", streaming: true },
    });

    const makeBmDoctor = () => ({
      ok: true,
      live: true,
      state: "live",
      headline: "Blackmagic SRT Live",
      ffmpegAvailable: true,
      ffmpegRunning: true,
      via: "wifi",
      phone: { reachable: true, via: "wifi", model: "iPhone 16 Pro", streaming: true },
      items: [],
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

        if (url.includes("/api/tracker/camera-bridge")) {
          return new Response(
            JSON.stringify({ ok: true, running: routerMode === "live", localSupported: true }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }

        if (routerMode === "down") {
          throw new TypeError("Failed to fetch");
        }

        if (url.endsWith("/api/health")) {
          return new Response(JSON.stringify(makeBmHealth()), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/api/doctor")) {
          return new Response(JSON.stringify(makeBmDoctor()), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/api/blackmagic/mode")) {
          const parsedBody = init?.body ? (JSON.parse(String(init.body)) as { active?: boolean }) : {};
          if (parsedBody.active) blackmagicActiveCalls += 1;
          return new Response(JSON.stringify({ ok: true, active: Boolean(parsedBody.active) }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.endsWith("/api/router")) {
          return new Response(JSON.stringify({ ok: true, engines: [BODY3D_ENGINE] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.endsWith("/api/models")) {
          return new Response(JSON.stringify({ ok: true, models: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    let trackerRef: SpatialTrackerContextValue | null = null;
    function Harness() {
      const tracker = useSpatialTracker();
      trackerRef = tracker;
      return (
        <div>
          <StudioTopBar
            activeTab="gym"
            onChangeTab={() => {}}
            onOpenHardwareModal={() => {}}
          />
          {tracker.running && tracker.config.sourceKind === "blackmagic" && !tracker.blackmagicLive && (
            <BlackmagicConnectCard variant="stage" />
          )}
        </div>
      );
    }

    await act(async () => {
      root.render(
        <SpatialTrackerProvider bridgeLifecycleUrl="/api/tracker/camera-bridge">
          <Harness />
        </SpatialTrackerProvider>,
      );
    });

    const diag = (step: string) => () =>
      `[${step}] state=${trackerRef?.serviceState} bmLive=${trackerRef?.blackmagicLive} mjpeg=${trackerRef?.mjpegUrl} activeCalls=${blackmagicActiveCalls} text=${JSON.stringify((container.textContent ?? "").slice(0, 260))}`;

    await waitUntil(() => trackerRef?.serviceState === "online", diag("bm-boot-online"));

    // Run Blackmagic SRT with browser-only hands (zero backend:* perception slots)
    await act(async () => {
      trackerRef!.enterSoloGym("hands");
      trackerRef!.switchSessionModel("hands", "browser:mediapipe-hands");
      await trackerRef!.start("blackmagic");
    });

    await waitUntil(
      () =>
        Boolean(trackerRef?.blackmagicLive) &&
        Boolean(trackerRef?.mjpegUrl?.includes("/api/video.mjpeg")) &&
        blackmagicActiveCalls >= 1,
      diag("bm-initial-live"),
    );
    const initialMjpegUrl = trackerRef!.mjpegUrl!;
    const activeCallsBeforeRestart = blackmagicActiveCalls;

    // Simulate `:8770 --replace` restart while Blackmagic SRT is streaming
    routerMode = "down";
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitUntil(() => trackerRef?.serviceState === "reconnecting", diag("bm-reconnecting"));
    expect(trackerRef!.blackmagicLive).toBe(false);
    expect(trackerRef!.mjpegUrl).toBeNull();
    expect(container.textContent).toContain("Reconnecting to Local Router (:8770)");
    expect(container.textContent).not.toContain("Local Router (:8770) Offline");
    expect(container.textContent).not.toContain("Failed to fetch");

    // Router comes back with rotated bootId -> auto-recovers even with zero backend:* perception models!
    bootId = "boot-bm-2";
    routerMode = "live";
    await waitUntil(
      () =>
        trackerRef?.serviceState === "online" &&
        Boolean(trackerRef?.blackmagicLive) &&
        blackmagicActiveCalls > activeCallsBeforeRestart &&
        Boolean(trackerRef?.mjpegUrl) &&
        trackerRef?.mjpegUrl !== initialMjpegUrl,
      diag("bm-recovered-live"),
    );

    await act(async () => {
      trackerRef!.stop();
    });
    expect(consoleErrors).toEqual([]);
  }, 15_000);
});
