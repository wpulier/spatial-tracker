import { describe, expect, it, vi } from "vitest";
import { DEFAULT_TRACKER_CONFIG, type RouterEngineDescriptor, type SpatialTrackerConfig } from "../protocol";
import type { BrowserEnginePlugin, BrowserFramePatch } from "../core/plugin-types";
import { BrowserPerceptionRouter } from "./browser-router";
import { DepthAnythingWebGpuPlugin } from "./browser-plugins/depth-anything-webgpu.plugin";
import { DepthProxyPlugin } from "./browser-plugins/depth-proxy.plugin";

function cloneDefaultConfig(): SpatialTrackerConfig {
  return {
    ...DEFAULT_TRACKER_CONFIG,
    router: { ...DEFAULT_TRACKER_CONFIG.router },
    calibration: { ...DEFAULT_TRACKER_CONFIG.calibration },
    layers: { ...DEFAULT_TRACKER_CONFIG.layers },
  };
}

function makeCustomPlugin(id: string, categoryId: string, idleTtlMs = 5_000): BrowserEnginePlugin & {
  flushedCount: number;
  disposedCount: number;
  loaded: boolean;
} {
  const descriptor: RouterEngineDescriptor = {
    id,
    modality: categoryId,
    label: `Custom ${id}`,
    shortLabel: id,
    runtime: "browser-webgpu",
    location: "browser",
    available: true,
    status: "ready",
    statusDetail: "Ready",
    notes: "Test custom browser plugin",
    runtimeTag: "WebGPU",
    idleTtlMs,
  };
  return {
    descriptor,
    categoryId,
    idleTtlMs,
    flushedCount: 0,
    disposedCount: 0,
    loaded: true,
    isLoaded() {
      return this.loaded;
    },
    isWarming: () => false,
    runFrame(): BrowserFramePatch {
      return {
        customOutputs: {
          [categoryId]: {
            engineId: id,
            label: "Temp",
            scalar: 36.5,
            scalarUnit: "C",
          },
        },
        activeEngines: { [categoryId]: id },
        routingStatus: {
          [categoryId]: {
            requestedModelId: id,
            actualModelId: id,
            runtimeTag: "WebGPU",
            state: "live",
            epoch: 0,
            latencyMs: 4.2,
            framesFromModel: 1,
          },
        },
      };
    },
    flush() {
      this.flushedCount += 1;
    },
    dispose() {
      this.loaded = false;
      this.disposedCount += 1;
    },
  };
}

const DUMMY_SOURCE = { width: 160, height: 90 } as unknown as HTMLCanvasElement;

describe("BrowserPerceptionRouter (Pluggable Execution & Zero-Trust Switching)", () => {
  it("dispatches dynamically registered custom-category browser plugins with zero hardcoded branches", () => {
    const custom = makeCustomPlugin("browser:thermal-demo", "thermal");
    const router = new BrowserPerceptionRouter({}, [custom]);
    const cfg = cloneDefaultConfig();
    cfg.router.thermal = {
      enabled: true,
      primaryEngineId: "browser:thermal-demo",
      fallbackEngineId: null,
      compareEngineId: null,
    };

    const res = router.processFrame({
      source: DUMMY_SOURCE,
      timestampMs: 1_000,
      router: cfg.router,
      calibration: cfg.calibration,
      backendAvailableIds: new Set(),
      allowFallback: false,
    });

    expect(res.activeEngines.thermal).toBe("browser:thermal-demo");
    expect(res.customOutputs?.thermal?.scalar).toBe(36.5);
    expect(res.routingStatus.thermal?.state).toBe("live");
  });

  it("NEVER silently substitutes depth-proxy while Depth Anything WebGPU is warming up", () => {
    const webgpu = new DepthAnythingWebGpuPlugin();
    // Prevent real network fetch in unit test
    vi.spyOn(webgpu, "warmup").mockImplementation(() => {});
    const proxy = new DepthProxyPlugin();
    const router = new BrowserPerceptionRouter({}, [webgpu, proxy]);

    const cfg = cloneDefaultConfig();
    cfg.router.depth = {
      enabled: true,
      primaryEngineId: "browser:depth-anything-webgpu",
      fallbackEngineId: "browser:depth-proxy",
      compareEngineId: null,
    };

    const res = router.processFrame({
      source: DUMMY_SOURCE,
      timestampMs: 1_000,
      router: cfg.router,
      calibration: cfg.calibration,
      backendAvailableIds: new Set(),
      allowFallback: false,
      rgbaOverride: new Uint8ClampedArray(160 * 90 * 4),
    });

    expect(res.depth).toBeNull();
    expect(res.activeEngines.depth).toBeUndefined();
    expect(res.routingStatus.depth?.state).toBe("warming");
    expect(res.routingStatus.depth?.actualModelId).toBeNull();
  });

  it("blocks silent fallback when allowFallback=false (Lab mode) and reports honest unavailable state", () => {
    const proxy = new DepthProxyPlugin();
    const router = new BrowserPerceptionRouter({}, [proxy]);
    const cfg = cloneDefaultConfig();
    cfg.router.depth = {
      enabled: true,
      primaryEngineId: "backend:depth-anything-v2-onnx",
      fallbackEngineId: "browser:depth-proxy",
      compareEngineId: null,
    };

    const labRes = router.processFrame({
      source: DUMMY_SOURCE,
      timestampMs: 1_000,
      router: cfg.router,
      calibration: cfg.calibration,
      backendAvailableIds: new Set(),
      allowFallback: false,
      rgbaOverride: new Uint8ClampedArray(160 * 90 * 4),
    });
    expect(labRes.depth).toBeUndefined();
    expect(labRes.routingStatus.depth?.state).toBe("unavailable");

    const consumerRes = router.processFrame({
      source: DUMMY_SOURCE,
      timestampMs: 1_100,
      router: cfg.router,
      calibration: cfg.calibration,
      backendAvailableIds: new Set(),
      allowFallback: true,
      rgbaOverride: new Uint8ClampedArray(160 * 90 * 4),
    });
    expect(consumerRes.activeEngines.depth).toBe("browser:depth-proxy");
    expect(consumerRes.routingStatus.depth?.state).toBe("fallback");
    expect(consumerRes.routingStatus.depth?.requestedModelId).toBe("backend:depth-anything-v2-onnx");
  });

  it("flushes category buffers synchronously and disposes idle plugins past TTL", () => {
    const custom = makeCustomPlugin("browser:thermal-demo", "thermal", 2_000);
    const router = new BrowserPerceptionRouter({}, [custom]);
    const cfg = cloneDefaultConfig();
    cfg.router.thermal = {
      enabled: true,
      primaryEngineId: "browser:thermal-demo",
      fallbackEngineId: null,
      compareEngineId: null,
    };

    router.processFrame({
      source: DUMMY_SOURCE,
      timestampMs: 1_000,
      router: cfg.router,
      calibration: cfg.calibration,
      backendAvailableIds: new Set(),
      allowFallback: false,
    });

    router.flushCategory("thermal");
    expect(custom.flushedCount).toBe(1);

    // Not yet idle past 2000ms
    expect(router.sweepIdlePlugins(2_500)).toEqual([]);
    expect(custom.disposedCount).toBe(0);

    // Past 2000ms TTL -> disposed!
    expect(router.sweepIdlePlugins(3_500)).toEqual(["browser:thermal-demo"]);
    expect(custom.disposedCount).toBe(1);
  });

  it("auto-runs silent hand helper for Solo Depth Proxy so hands light up without leaking hand overlays", () => {
    const proxy = new DepthProxyPlugin();
    const mockHandsPlugin: BrowserEnginePlugin = {
      descriptor: {
        id: "browser:mediapipe-hands",
        modality: "hands",
        label: "Mock Hands",
        shortLabel: "Hands",
        runtime: "browser-webgpu",
        location: "browser",
        available: true,
        status: "ready",
        statusDetail: "Ready",
        notes: "Mock hands helper",
      },
      categoryId: "hands",
      isLoaded: () => true,
      isWarming: () => false,
      runFrame(): BrowserFramePatch {
        const lms = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
        return {
          hands: [
            {
              id: "h-solo",
              handedness: "Right",
              score: 0.99,
              landmarks: lms,
              palmCenter: { x: 0.5, y: 0.5 },
              indexTip: { x: 0.5, y: 0.35 },
              pinchDistance: 0.14,
              scaleNorm: 0.22,
              openness: 0.9,
            },
          ],
          activeEngines: { hands: "browser:mediapipe-hands" },
        };
      },
      dispose() {},
    };

    const router = new BrowserPerceptionRouter({}, [mockHandsPlugin, proxy]);
    const cfg = cloneDefaultConfig();
    // Solo Depth Gym: depth ON, hands OFF!
    cfg.router.hands = { ...cfg.router.hands, enabled: false };
    cfg.router.depth = {
      enabled: true,
      primaryEngineId: "browser:depth-proxy",
      fallbackEngineId: "browser:depth-proxy",
      compareEngineId: null,
    };

    const res = router.processFrame({
      source: DUMMY_SOURCE,
      timestampMs: 1_000,
      router: cfg.router,
      calibration: cfg.calibration,
      backendAvailableIds: new Set(),
      allowFallback: false,
      rgbaOverride: new Uint8ClampedArray(160 * 90 * 4),
    });

    // Depth Proxy MUST see the close hand (high subjectDepthNorm!) while hands NEVER leak into user output
    expect(res.activeEngines.depth).toBe("browser:depth-proxy");
    expect(res.depth?.subjectDepthNorm).toBeGreaterThan(0.75);
    expect(res.hands).toBeUndefined();
    expect(res.activeEngines.hands).toBeUndefined();
  });
});
