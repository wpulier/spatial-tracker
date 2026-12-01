import { describe, expect, it, vi } from "vitest";
import { DEFAULT_TRACKER_CONFIG, type SpatialTrackerConfig } from "../protocol";
import { ModelSwitchController } from "./model-switch-controller";

function makeCfg(handsPrimary: string, depthPrimary = "browser:depth-proxy"): SpatialTrackerConfig {
  return {
    ...DEFAULT_TRACKER_CONFIG,
    router: {
      ...DEFAULT_TRACKER_CONFIG.router,
      hands: {
        enabled: true,
        primaryEngineId: handsPrimary,
        fallbackEngineId: "browser:mediapipe-hands",
        compareEngineId: null,
      },
      depth: {
        enabled: true,
        primaryEngineId: depthPrimary,
        fallbackEngineId: "browser:depth-proxy",
        compareEngineId: null,
      },
    },
  };
}

describe("ModelSwitchController (Zero-Trust Model Switching Contract)", () => {
  it("flushes backend cache, SSE, browser cache, and gesture smoother atomically on swap and resets framesFromModel", () => {
    const ctrl = new ModelSwitchController();
    const hooks = {
      flushBackendCache: vi.fn(),
      flushSseCategory: vi.fn(),
      flushBrowserCategory: vi.fn(),
      resetGestureCategory: vi.fn(),
    };

    const cfg1 = makeCfg("browser:mediapipe-hands");
    const r1 = ctrl.reconcile({
      router: cfg1.router,
      activeEngines: { hands: "browser:mediapipe-hands", depth: "browser:depth-proxy" },
      timingsMs: { "browser:mediapipe-hands": 8.4, "browser:depth-proxy": 0.7 },
      nowMs: 1_000,
      allowFallback: false,
      backendOnline: true,
    });
    expect(r1.hands.state).toBe("live");
    expect(r1.hands.framesFromModel).toBe(1);
    expect(r1.depth.framesFromModel).toBe(1);

    // Switch hands to Apple Vision ANE -> must flush ONLY hands & emit immediate switching state
    const swapStatus = ctrl.switchModel("hands", "backend:apple-vision-hands", 1_100, hooks);
    expect(swapStatus.state).toBe("switching");
    expect(swapStatus.actualModelId).toBeNull();
    expect(swapStatus.framesFromModel).toBe(0);
    expect(hooks.flushBackendCache).toHaveBeenCalledWith("hands");
    expect(hooks.flushSseCategory).toHaveBeenCalledWith("hands");
    expect(hooks.flushBrowserCategory).toHaveBeenCalledWith("hands");
    expect(hooks.resetGestureCategory).toHaveBeenCalledWith("hands");

    // Next frame before ANE responds: hands stays `switching`/`warming`, depth keeps counting!
    const cfg2 = makeCfg("backend:apple-vision-hands");
    const r2 = ctrl.reconcile({
      router: cfg2.router,
      activeEngines: { depth: "browser:depth-proxy" },
      timingsMs: { "browser:depth-proxy": 0.6 },
      nowMs: 1_150,
      allowFallback: false,
      backendOnline: true,
      backendAvailableIds: new Set(["backend:apple-vision-hands"]),
    });
    expect(r2.hands.state).toBe("switching");
    expect(r2.hands.framesFromModel).toBe(0);
    expect(r2.depth.framesFromModel).toBe(2);

    // After >300ms still awaiting first ANE frame -> transitions to `warming`
    const r3 = ctrl.reconcile({
      router: cfg2.router,
      activeEngines: { depth: "browser:depth-proxy" },
      timingsMs: {},
      nowMs: 1_500,
      allowFallback: false,
      backendOnline: true,
      backendAvailableIds: new Set(["backend:apple-vision-hands"]),
    });
    expect(r3.hands.state).toBe("warming");

    // ANE responds -> flips to `live` with framesFromModel === 1 and records verified swap timestamp!
    const r4 = ctrl.reconcile({
      router: cfg2.router,
      activeEngines: { hands: "backend:apple-vision-hands", depth: "browser:depth-proxy" },
      timingsMs: { "backend:apple-vision-hands": 11.2 },
      nowMs: 1_560,
      allowFallback: false,
      backendOnline: true,
      backendAvailableIds: new Set(["backend:apple-vision-hands"]),
    });
    expect(r4.hands.state).toBe("live");
    expect(r4.hands.actualModelId).toBe("backend:apple-vision-hands");
    expect(r4.hands.framesFromModel).toBe(1);
    expect(ctrl.getLastVerifiedSwapAtMs("hands")).toBe(1_560);
  });

  it("blocks silent fallback in Lab mode (allowFallback=false) and honestly reports simulated demo frames", () => {
    const ctrl = new ModelSwitchController();
    const cfg = makeCfg("backend:apple-vision-hands", "backend:da3-coreml");

    const labStatus = ctrl.reconcile({
      router: cfg.router,
      activeEngines: { hands: "browser:mediapipe-hands" },
      timingsMs: { "browser:mediapipe-hands": 9.1 },
      nowMs: 2_000,
      allowFallback: false,
      backendOnline: false,
    });
    expect(labStatus.hands.state).toBe("unavailable");
    expect(labStatus.hands.actualModelId).toBeNull();
    expect(labStatus.depth.state).toBe("unavailable");

    // Procedural demo clip marks simulated categories honestly as `simulated`
    const simStatus = ctrl.reconcile({
      router: cfg.router,
      activeEngines: { hands: "backend:apple-vision-hands" },
      timingsMs: {},
      nowMs: 2_100,
      allowFallback: false,
      simulatedCategories: new Set(["hands"]),
      backendOnline: false,
    });
    expect(simStatus.hands.state).toBe("simulated");
    expect(simStatus.hands.actualModelId).toBeNull();
  });
});
