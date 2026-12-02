// @vitest-environment happy-dom

import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SpatialTrackerProvider,
  useSpatialTracker,
  useSpatialTrackerActions,
  type TrackerStoreActions,
} from "../react/provider";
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
});
