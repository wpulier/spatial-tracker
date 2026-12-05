// @vitest-environment happy-dom

import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFactoryDefaultsState, setCategoryDefault, writeStoredDefaults } from "../core/defaults-store";
import { manifestFromDefaults } from "../core/project-defaults";
import { createReadout } from "../core/readout";
import { writeStoredProjects } from "../core/projects-store";
import {
  SpatialTrackerProvider,
  useSpatialTracker,
  useSpatialTrackerActions,
  type TrackerStoreActions,
} from "../react/provider";
import { TrackerServiceBadge } from "../react/TrackerServiceBadge";
import { EMPTY_TELEMETRY_SUMMARY } from "./frame-pipeline";
import { TrackerStore } from "./tracker-store";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("TrackerStore headless architecture, SSR stability, StrictMode & lazy Lab loading", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({}),
    } as Response);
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

  it("maintains a strictly referentially stable getServerState() and renders cleanly under SSR renderToString", () => {
    const store = new TrackerStore({
      project: {
        id: "demo-consumer",
        name: "Demo Consumer",
        description: "Test consumer app",
        categories: ["hands"],
      },
    });

    const s1 = store.getServerState();
    const s2 = store.getServerState();
    expect(Object.is(s1, s2)).toBe(true);
    expect(s1.activeProject?.id).toBe("demo-consumer");
    expect(s1.blackmagicSettingsQrUrl).toContain("?t=0");

    // Mutating client store state must NEVER disturb the referentially stable SSR snapshot
    store.actions.toggleLayer("hands");
    expect(Object.is(store.getServerState(), s1)).toBe(true);
    store.dispose();

    // React 19 / Next.js SSR renderToString must succeed with zero errors
    function SsrProbe() {
      const tracker = useSpatialTracker();
      const actions = useSpatialTrackerActions();
      return (
        <div data-project={tracker.activeProject?.id ?? "none"} data-has-start={String(typeof actions.start === "function")}>
          {tracker.serviceState}
        </div>
      );
    }

    const html = renderToString(
      <SpatialTrackerProvider
        project={{ id: "ssr-app", name: "SSR App", description: "SSR test app", categories: ["hands", "pose"] }}
      >
        <SsrProbe />
      </SpatialTrackerProvider>,
    );
    expect(html).toContain('data-project="ssr-app"');
    expect(html).toContain('data-has-start="true"');
    expect(html).toContain("checking");
  });

  it("keeps store.actions frozen and referentially stable, and prevents re-renders in action-only consumers during telemetry updates", async () => {
    const store = new TrackerStore();
    const actionsBefore = store.actions;
    expect(Object.isFrozen(actionsBefore)).toBe(true);

    let notifications = 0;
    const unsub = store.subscribe(() => {
      notifications += 1;
    });

    // Simulate 5Hz telemetry tick
    store.cameraSource.handleTelemetry({
      summary: { ...EMPTY_TELEMETRY_SUMMARY, fps: 59.4, frameSeq: 42 },
      browserStatuses: {},
      playbackTimeSec: 0,
      playbackDurationSec: 12,
      recordedPhaseLabel: null,
      abcMetrics: null,
      neutralCalibrating: false,
      neutralCalibrated: false,
      neutralCalibrationProgress: 0,
    });

    expect(notifications).toBe(1);
    expect(store.getState().summary.frameSeq).toBe(42);
    expect(Object.is(store.actions, actionsBefore)).toBe(true);
    expect(Object.is(store.actions.start, actionsBefore.start)).toBe(true);
    unsub();
    store.dispose();

    // Verify in React that a component using ONLY useSpatialTrackerActions() does NOT re-render on state ticks
    let actionOnlyRenders = 0;
    let stateConsumerRenders = 0;
    let capturedActions: TrackerStoreActions | null = null;

    function ActionOnlyConsumer() {
      actionOnlyRenders += 1;
      capturedActions = useSpatialTrackerActions();
      return <button type="button">actions-only</button>;
    }

    function StateConsumer() {
      stateConsumerRenders += 1;
      const tracker = useSpatialTracker();
      return <span data-testid="layer-val">{String(tracker.config.layers.depth)}</span>;
    }

    await act(async () => {
      root.render(
        <SpatialTrackerProvider>
          <ActionOnlyConsumer />
          <StateConsumer />
        </SpatialTrackerProvider>,
      );
    });

    const initialActionRenders = actionOnlyRenders;
    const initialStateRenders = stateConsumerRenders;
    const firstActionsRef = capturedActions;

    await act(async () => {
      capturedActions!.toggleLayer("depth");
    });
    await act(async () => {
      capturedActions!.toggleLayer("depth");
    });

    expect(stateConsumerRenders).toBeGreaterThan(initialStateRenders);
    expect(actionOnlyRenders).toBe(initialActionRenders);
    expect(Object.is(capturedActions, firstActionsRef)).toBe(true);
  });

  it("stays reactive and cleans up safely under React 19 StrictMode double-mount", async () => {
    let latestState: ReturnType<typeof useSpatialTracker> | null = null;
    function StrictProbe() {
      latestState = useSpatialTracker();
      return <div data-testid="strict-mode-probe">{latestState.session.mode}</div>;
    }

    await act(async () => {
      root.render(
        <StrictMode>
          <SpatialTrackerProvider>
            <StrictProbe />
          </SpatialTrackerProvider>
        </StrictMode>,
      );
    });

    expect(container.querySelector('[data-testid="strict-mode-probe"]')?.textContent).toBe("consumer");

    await act(async () => {
      latestState!.enterSoloGym("depth");
    });

    expect(container.querySelector('[data-testid="strict-mode-probe"]')?.textContent).toBe("gym-solo");
    expect(latestState!.config.router.depth.enabled).toBe(true);
  });

  it("never eagerly loads LabBenchmarkController in consumer mode, and dynamically imports it on entering Lab mode", async () => {
    const store = new TrackerStore({
      project: {
        id: "lightweight-host",
        name: "Lightweight Host",
        description: "Lightweight consumer host",
        categories: ["hands"],
      },
    });
    store.mount();

    // Consumer operations must NEVER trigger the dynamic LabBenchmarkController import
    store.actions.toggleLayer("hands");
    store.actions.setCategoryDefault("hands", "browser:mediapipe-hands");
    await new Promise((r) => setTimeout(r, 20));
    expect(store.isLabControllerLoaded()).toBe(false);

    // Entering Lab mode or invoking Compare triggers lazy dynamic import()
    const unloadedMetrics = store.getState().abcMetrics;
    store.actions.enterSoloGym("hands");
    await store.ensureLabController();
    expect(store.isLabControllerLoaded()).toBe(true);
    // Shared Lab metrics factory guarantees identical public state before & after lazy load
    expect(store.getState().abcMetrics).toEqual(unloadedMetrics);
    expect(store.getState().abcMetrics.A.suiteId).toBe("hands");

    store.actions.selectDynamicCompareSuite("solo", "depth");
    expect(store.getState().activeDynamicSuite?.kind).toBe("solo");
    expect(store.getState().activeDynamicSuite?.targetCategoryId).toBe("depth");
    expect(store.getPipeline().abcCollector).not.toBeNull();

    store.dispose();
  });

  it("cancels pending startup, stops late webcam streams, and aborts in-flight lazy Lab loads on unmount", async () => {
    // 1. Delayed browser-router init completing AFTER unmount must NOT set running=true or schedule rAF
    const store1 = new TrackerStore();
    store1.mount();

    let resolveRouter!: (router: { getRuntimeStatuses: () => Record<string, never> }) => void;
    const pipeline1 = store1.getPipeline();
    vi.spyOn(pipeline1, "ensureBrowserRouterLoaded").mockReturnValue(
      new Promise((resolve) => {
        resolveRouter = resolve as unknown as typeof resolveRouter;
      }) as ReturnType<typeof pipeline1.ensureBrowserRouterLoaded>,
    );
    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockReturnValue(999);

    const startSyntheticPromise = store1.actions.start("synthetic");
    store1.unmount();

    resolveRouter({ getRuntimeStatuses: () => ({}) });
    await startSyntheticPromise;

    expect(store1.getState().running).toBe(false);
    expect(rafSpy).not.toHaveBeenCalled();
    expect(store1.hasPipelineInstance()).toBe(false);
    store1.dispose();

    // 2. Late getUserMedia permission grant resolving AFTER unmount must stop all tracks & stay unattached
    const store2 = new TrackerStore();
    store2.mount();

    const pipeline2 = store2.getPipeline();
    vi.spyOn(pipeline2, "ensureBrowserRouterLoaded").mockResolvedValue({
      getRuntimeStatuses: () => ({}),
    } as unknown as Awaited<ReturnType<typeof pipeline2.ensureBrowserRouterLoaded>>);

    const stopTrackSpy = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrackSpy }],
      getVideoTracks: () => [
        {
          stop: stopTrackSpy,
          label: "Late Webcam",
          getSettings: () => ({ deviceId: "cam-1" }),
        },
      ],
    } as unknown as MediaStream;

    let resolveGUM!: (stream: MediaStream) => void;
    let markGumCalled!: () => void;
    const gumCalled = new Promise<void>((resolve) => {
      markGumCalled = resolve;
    });
    const origMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(() => {
          markGumCalled();
          return new Promise<MediaStream>((resolve) => {
            resolveGUM = resolve;
          });
        }),
        enumerateDevices: vi.fn(async () => []),
      },
    });

    try {
      const startWebcamPromise = store2.actions.start("webcam");
      await gumCalled;
      store2.unmount();

      resolveGUM(fakeStream);
      await startWebcamPromise;

      expect(stopTrackSpy).toHaveBeenCalledTimes(1);
      expect(store2.getState().running).toBe(false);
      expect(store2.getState().videoStream).toBeNull();
    } finally {
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: origMediaDevices,
      });
      store2.dispose();
    }

    // 3. In-flight lazy LabBenchmarkController dynamic import resolving AFTER unmount must NOT instantiate controller or pipeline
    const store3 = new TrackerStore();
    store3.mount();
    const labPromise = store3.ensureLabController();
    store3.unmount();
    const loadedAfterUnmount = await labPromise;
    expect(loadedAfterUnmount).toBeNull();
    expect(store3.isLabControllerLoaded()).toBe(false);
    expect(store3.hasPipelineInstance()).toBe(false);
    store3.dispose();
  });

  it("stops private clip-recording tracks on MediaRecorder failure or unmount (while preserving separate preview streams), and leaves zero phone-QR polling timers on late room response", async () => {
    // 1. Failed clip recording (MediaRecorder unavailable) must stop the privately acquired camera track
    const origMediaDevices = navigator.mediaDevices;
    const origMediaRecorder = (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder;

    const privateStopSpy = vi.fn();
    const privateStream = {
      getTracks: () => [{ stop: privateStopSpy }],
      getVideoTracks: () => [
        { stop: privateStopSpy, label: "Private Clip Cam", getSettings: () => ({ deviceId: "clip-1" }) },
      ],
    } as unknown as MediaStream;

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => privateStream),
        enumerateDevices: vi.fn(async () => []),
      },
    });
    (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder = undefined;

    const store1 = new TrackerStore();
    store1.mount();
    try {
      await store1.actions.captureWebcamVideoClip(3000);
      expect(privateStopSpy).toHaveBeenCalledTimes(1);
      expect(store1.getState().capturingVideoClip).toBe(false);
      expect(store1.getState().error).toContain("MediaRecorder");
    } finally {
      store1.dispose();
    }

    // 2. Unmounting mid-recording immediately cancels MediaRecorder & stops private track,
    //    whereas a separate preview stream is NOT stopped when clip recording completes normally
    const activeStopSpy = vi.fn();
    const activeStream = {
      getTracks: () => [{ stop: activeStopSpy }],
      getVideoTracks: () => [
        { stop: activeStopSpy, label: "Mid-Rec Cam", getSettings: () => ({ deviceId: "clip-2" }) },
      ],
    } as unknown as MediaStream;
    let recorderStopped = false;
    class FakeMediaRecorder {
      static isTypeSupported = () => true;
      state: "inactive" | "recording" = "inactive";
      ondataavailable: ((ev: { data: Blob }) => void) | null = null;
      onerror: (() => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        recorderStopped = true;
        this.onstop?.();
      }
    }
    (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder = FakeMediaRecorder;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => activeStream),
        enumerateDevices: vi.fn(async () => []),
      },
    });

    const store2 = new TrackerStore();
    store2.mount();
    try {
      const recPromise = store2.actions.captureWebcamVideoClip(6000);
      await new Promise((r) => setTimeout(r, 15));
      store2.unmount();
      await recPromise;
      expect(recorderStopped).toBe(true);
      expect(activeStopSpy).toHaveBeenCalled();
    } finally {
      store2.dispose();
    }

    // 3. Separate preview stream owned by videoStream is preserved when clip recording fails
    const previewStopSpy = vi.fn();
    const previewStream = {
      getTracks: () => [{ stop: previewStopSpy }],
      getVideoTracks: () => [
        { stop: previewStopSpy, label: "Preview Cam", getSettings: () => ({ deviceId: "prev-1" }) },
      ],
    } as unknown as MediaStream;
    (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder = undefined;
    const store3 = new TrackerStore();
    store3.mount();
    try {
      store3.cameraSource.videoStream = previewStream;
      await store3.actions.captureWebcamVideoClip(2000);
      expect(previewStopSpy).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: origMediaDevices,
      });
      (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder = origMediaRecorder;
      store3.dispose();
    }

    // 4. Delayed phone-QR room creation resolving AFTER unmount must start ZERO polling intervals
    let resolveRoomFetch!: (res: Response) => void;
    let markRoomFetchCalled!: () => void;
    const roomFetchCalled = new Promise<void>((resolve) => {
      markRoomFetchCalled = resolve;
    });
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/tracker/camera-room")) {
        markRoomFetchCalled();
        return new Promise<Response>((resolve) => {
          resolveRoomFetch = resolve;
        });
      }
      return Promise.resolve({ ok: false, status: 503, json: async () => ({}) } as Response);
    });

    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const store4 = new TrackerStore();
    store4.mount();
    try {
      const roomPromise = store4.actions.startPhoneQrRoom(true);
      await roomFetchCalled;
      setIntervalSpy.mockClear();

      // Unmount while room creation is still in flight
      store4.unmount();

      resolveRoomFetch({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, room: { roomCode: "LATE-ROOM" } }),
      } as Response);
      await roomPromise;

      const phonePollCalls = setIntervalSpy.mock.calls.filter((c) => c[1] === 750);
      expect(phonePollCalls).toHaveLength(0);
    } finally {
      store4.dispose();
    }
  });

  it("loads HTTP simulation video URLs with crossOrigin anonymous, tracks videoEnded, and forces redraw on seek", async () => {
    const store = new TrackerStore();
    store.mount();
    const pipeline = store.getPipeline();
    vi.spyOn(pipeline, "ensureBrowserRouterLoaded").mockResolvedValue({
      getRuntimeStatuses: () => ({}),
      preloadActiveModels: () => {},
    } as never);
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      await store.actions.loadVideoUrl("/api/tracker/sim-footage?file=test.mp4", "test.mp4", {
        loop: false,
        playbackRate: 0.5,
      });
      const vid = pipeline.recordedVideoEl;
      expect(vid).not.toBeNull();
      expect(vid?.crossOrigin).toBe("anonymous");
      expect(vid?.loop).toBe(false);
      expect(vid?.playbackRate).toBe(0.5);
      expect(store.getState().uploadedVideoName).toBe("test.mp4");
      expect(store.getState().videoEnded).toBe(false);

      // Simulate playback end -> sets videoEnded cleanly without revoking HTTP URL
      vid?.onended?.(new Event("ended"));
      expect(store.getState().videoEnded).toBe(true);
      expect(store.getState().playbackPlaying).toBe(false);

      // Seeking clears videoEnded and marks forceNextRecordedFrame for paused scrubbing
      store.actions.seekPlayback(1.2);
      expect(store.getState().videoEnded).toBe(false);
      expect(pipeline.forceNextRecordedFrame).toBe(true);
    } finally {
      store.dispose();
      expect(revokeSpy).not.toHaveBeenCalled();
    }
  });

  it("runs serviceUrl: null in strict standalone browser-only mode with zero localhost network calls, deterministic bundled settings, and clean badge/camera UI", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    fetchSpy.mockClear();

    const wsCtor = vi.fn();
    const esCtor = vi.fn();
    const origWs = globalThis.WebSocket;
    const origEs = globalThis.EventSource;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = wsCtor;
    (globalThis as unknown as { EventSource: unknown }).EventSource = esCtor;

    try {
      // Seed stale Hub-mode localStorage (global defaults + stale project record) that standalone MUST ignore
      const pollutedDefaults = setCategoryDefault(
        createFactoryDefaultsState(),
        "hands",
        "backend:apple-vision-hands",
      );
      writeStoredDefaults(pollutedDefaults);
      writeStoredProjects([
        {
          id: "web-demo",
          name: "Stale Cached Web Demo",
          description: "Old deploy",
          categories: ["hands", "depth", "motion"],
          modelOverrides: { hands: "backend:wilor-mini" },
          modelParamOverrides: { hands: { minConfidence: 0.11 } },
          actions: [],
          actionBindings: {},
          updatedAtMs: 999999,
        },
      ]);

      const manifest = manifestFromDefaults(
        {
          schemaVersion: "1.0",
          id: "web-demo-defaults",
          projectId: "web-demo",
          categories: ["hands", "pose"],
          modelOverrides: {
            hands: "browser:mediapipe-hands",
            pose: "backend:apple-vision-body3d",
          },
          modelParamOverrides: {
            hands: { minConfidence: 0.68 },
          },
          actions: [],
        },
        {
          name: "Web Demo",
          description: "Standalone web app",
        },
      );

      // 1. SSR snapshot starts cleanly in standalone offline state
      const store = new TrackerStore({ serviceUrl: null, project: manifest });
      const ssr = store.getServerState();
      expect(ssr.isStandalone).toBe(true);
      expect(ssr.serviceState).toBe("offline");
      expect(ssr.serviceConnected).toBe(false);
      expect(ssr.serviceUrl).toBe("");
      expect(ssr.studioUrl).toBe("");
      expect(ssr.blackmagicSettingsQrUrl).toBe("");

      // 2. Client mount + window wake + explicit hub action calls make ZERO network requests
      store.mount();
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      await store.actions.probeService({ silent: false });
      await store.actions.startLocalService();
      await store.actions.connectBlackmagic();
      await store.actions.refreshProjects();
      const installRes = await store.actions.installBackendModel("rvm");
      expect(installRes.ok).toBe(false);

      // Hub-only source start fails cleanly without probing localhost
      const pipeline = store.getPipeline();
      vi.spyOn(pipeline, "ensureBrowserRouterLoaded").mockResolvedValue({
        getRuntimeStatuses: () => ({}),
        preloadActiveModels: () => {},
      } as never);
      await store.actions.start("blackmagic");
      expect(store.getState().running).toBe(false);
      expect(store.getState().error).toContain("standalone");

      // Deterministic bundled settings win over polluted localStorage
      const st = store.getState();
      expect(st.isStandalone).toBe(true);
      expect(st.serviceState).toBe("offline");
      expect(st.activeProject?.categories).toEqual(["hands", "pose"]);
      expect(st.config.calibration.modelParams?.hands).toMatchObject({ minConfidence: 0.68 });
      expect(st.config.router.hands.primaryEngineId).toBe("browser:mediapipe-hands");
      expect(st.config.router.pose.primaryEngineId).toBe("browser:mediapipe-holistic");
      expect(st.config.router.depth.enabled).toBe(false);

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(wsCtor).not.toHaveBeenCalled();
      expect(esCtor).not.toHaveBeenCalled();
      store.dispose();

      // 3. SSR renderToString + live React badge/camera UI hides all Hub-only affordances
      const ssrHtml = renderToString(
        <SpatialTrackerProvider serviceUrl={null} project={manifest}>
          <TrackerServiceBadge showCameraControls />
        </SpatialTrackerProvider>,
      );
      expect(ssrHtml).toContain("On-Device");
      expect(ssrHtml).not.toContain(":8770");
      expect(ssrHtml).not.toContain("Tracker Not Live");

      await act(async () => {
        root.render(
          <SpatialTrackerProvider serviceUrl={null} project={manifest}>
            <TrackerServiceBadge showCameraControls />
          </SpatialTrackerProvider>,
        );
      });

      const pillBtn = container.querySelector("button");
      expect(pillBtn?.textContent).toContain("On-Device");
      expect(pillBtn?.textContent).not.toContain(":8770");

      await act(async () => {
        pillBtn?.click();
      });

      const popoverText = container.textContent ?? "";
      expect(popoverText).toContain("On-Device Tracking");
      expect(popoverText).toContain("Webcam");
      expect(popoverText).toContain("Sample Clip");
      expect(popoverText).not.toContain("Mac ANE");
      expect(popoverText).not.toContain("Blackmagic");
      expect(popoverText).not.toContain("Phone QR");
      expect(popoverText).not.toContain("Copy start command");
      expect(popoverText).not.toContain("Start Spatial Tracker");
      expect(popoverText).not.toContain("Open in Spatial Tracker");
      expect(container.querySelector('button[title="Check connection"]')).toBeNull();

      // Dropdown only offers browser models in standalone mode
      const options = Array.from(container.querySelectorAll("option")).map((o) => o.value);
      expect(options.some((v) => v.startsWith("backend:"))).toBe(false);

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(wsCtor).not.toHaveBeenCalled();
      expect(esCtor).not.toHaveBeenCalled();
    } finally {
      (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
      (globalThis as unknown as { EventSource: unknown }).EventSource = origEs;
    }
  });

  it("honors productionModels in standalone mode and strictly bypasses Hub readout relay with zero network traffic", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    fetchSpy.mockClear();
    const wsCtor = vi.fn();
    const esCtor = vi.fn();
    const origWs = globalThis.WebSocket;
    const origEs = globalThis.EventSource;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = wsCtor;
    (globalThis as unknown as { EventSource: unknown }).EventSource = esCtor;

    vi.useFakeTimers();
    try {
      const manifest = manifestFromDefaults(
        {
          schemaVersion: "1.0",
          id: "web-port-test",
          projectId: "web-port-test",
          categories: ["hands", "objects"],
          modelOverrides: {
            hands: "backend:apple-vision-hands",
            objects: "backend:yoloe-26s",
          },
          productionModels: {
            hands: "browser:mediapipe-hands",
            objects: null,
          },
        },
        { name: "Web Port Test", description: "Standalone productionModels & zero readout relay" },
      );

      const store = new TrackerStore({ serviceUrl: null, project: manifest });
      store.mount();

      const st = store.getState();
      expect(st.isStandalone).toBe(true);
      expect(st.config.router.hands.enabled).toBe(true);
      expect(st.config.router.hands.primaryEngineId).toBe("browser:mediapipe-hands");
      expect(st.config.router.objects.enabled).toBe(false);
      expect(st.config.layers.objects).toBe(false);

      // Push live readouts and advance time: standalone mode must NEVER open sockets or POST /readout
      const ro = createReadout({ id: "web-port-test", print: false });
      ro.push({ state: "running", verdict: "GREEN", reason: "ok" });
      vi.advanceTimersByTime(600);

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(wsCtor).not.toHaveBeenCalled();
      expect(esCtor).not.toHaveBeenCalled();
      store.dispose();
    } finally {
      vi.useRealTimers();
      (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
      (globalThis as unknown as { EventSource: unknown }).EventSource = origEs;
    }
  });
});
