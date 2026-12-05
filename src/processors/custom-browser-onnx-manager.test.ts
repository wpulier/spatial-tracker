import { describe, expect, it, vi } from "vitest";
import { DEFAULT_TRACKER_CONFIG, type SpatialObject, type SpatialTrackerConfig } from "../protocol";
import { CustomBrowserOnnxManager } from "./custom-browser-onnx-manager";

function makeCustomDetectorConfig(modelId: string, bundleUrl: string): SpatialTrackerConfig {
  const cfg: SpatialTrackerConfig = {
    ...DEFAULT_TRACKER_CONFIG,
    router: {
      ...DEFAULT_TRACKER_CONFIG.router,
      objects: {
        enabled: true,
        primaryEngineId: modelId,
        fallbackEngineId: null,
        compareEngineId: null,
      },
    },
    calibration: {
      ...DEFAULT_TRACKER_CONFIG.calibration,
      modelParams: {
        ...(DEFAULT_TRACKER_CONFIG.calibration.modelParams ?? {}),
        [modelId]: {
          bundleUrl,
          classes: ["mug", "wand"],
          outputFormat: "yolo-e2e",
          inputSize: 128,
        },
      },
    },
  };
  return cfg;
}

describe("CustomBrowserOnnxManager resilience & honest telemetry", () => {
  it("reports warming until first inference finishes, then increments framesFromModel honestly", async () => {
    const mgr = new CustomBrowserOnnxManager();
    const modelId = "custom-detector:desk";
    const cfg = makeCustomDetectorConfig(modelId, "/tracker-models/desk.onnx");

    let resolveInfer!: (val: { objects: SpatialObject[]; latencyMs: number; provider: "webgpu" | "wasm" }) => void;
    const inferPromise = new Promise<{ objects: SpatialObject[]; latencyMs: number; provider: "webgpu" | "wasm" }>(
      (resolve) => {
        resolveInfer = resolve;
      },
    );

    const fakeDetector = {
      activeProvider: "wasm" as const,
      detectFromVideoOrCanvas: vi.fn(() => inferPromise),
      dispose: vi.fn(async () => {}),
    };

    // Inject a ready entry directly so we test stepVisualObjectModel state machine without network/ORT
    const entries = (mgr as unknown as { visualEntries: Map<string, Record<string, unknown>> }).visualEntries;
    entries.set(modelId, {
      modelId,
      bundleUrl: "/tracker-models/desk.onnx",
      kind: "custom-detector",
      state: "ready",
      provider: "wasm",
      detector: fakeDetector,
      inFlight: false,
      lastRunMs: 0,
      lastLatencyMs: 0,
      framesCompleted: 0,
      objects: [],
    });

    const fakeCanvas = {} as HTMLCanvasElement;
    // Before first inference completes: MUST report warming (not live!) and framesFromModel=0
    const snap1 = mgr.stepVisualObjectModel(fakeCanvas, cfg, 1000);
    expect(snap1).not.toBeNull();
    expect(snap1!.routingStatus?.state).toBe("warming");
    expect(snap1!.routingStatus?.framesFromModel).toBe(0);
    expect(snap1!.activeEngineId).toBeNull();
    expect(fakeDetector.detectFromVideoOrCanvas).toHaveBeenCalledTimes(1);

    resolveInfer({
      objects: [
        {
          trackId: "cdet-0-0",
          label: "mug",
          score: 0.91,
          bbox: { x: 0.1, y: 0.2, w: 0.3, h: 0.3 },
          promptSource: "closed-set",
          engineId: modelId,
        },
      ],
      latencyMs: 12.4,
      provider: "wasm",
    });
    await inferPromise;
    await Promise.resolve();

    // After first inference completes: transitions to live with framesFromModel=1
    const snap2 = mgr.stepVisualObjectModel(fakeCanvas, cfg, 1020);
    expect(snap2!.routingStatus?.state).toBe("live");
    expect(snap2!.routingStatus?.framesFromModel).toBe(1);
    expect(snap2!.activeEngineId).toBe(modelId);
    expect(snap2!.objects).toHaveLength(1);
    expect(snap2!.objects[0].label).toBe("mug");

    mgr.dispose();
  });

  it("catches visual inference rejections without leaking unhandled rejections and transitions to unavailable", async () => {
    const mgr = new CustomBrowserOnnxManager();
    const modelId = "custom-detector:broken";
    const cfg = makeCustomDetectorConfig(modelId, "/tracker-models/broken.onnx");

    const fakeDetector = {
      activeProvider: "webgpu" as const,
      detectFromVideoOrCanvas: vi.fn(async () => {
        throw new Error("WebGPU device lost during shader execution");
      }),
      dispose: vi.fn(async () => {}),
    };

    const entries = (mgr as unknown as { visualEntries: Map<string, Record<string, unknown>> }).visualEntries;
    entries.set(modelId, {
      modelId,
      bundleUrl: "/tracker-models/broken.onnx",
      kind: "custom-detector",
      state: "ready",
      provider: "webgpu",
      detector: fakeDetector,
      inFlight: false,
      lastRunMs: 0,
      lastLatencyMs: 0,
      framesCompleted: 1,
      objects: [
        {
          trackId: "stale-0",
          label: "mug",
          score: 0.9,
          bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
          promptSource: "closed-set",
          engineId: modelId,
        },
      ],
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      mgr.stepVisualObjectModel({} as HTMLCanvasElement, cfg, 2000);
      // Let rejected promise settle cleanly through .catch() and .finally()
      await new Promise((r) => setTimeout(r, 20));

      expect(unhandled).toHaveLength(0);
      const snapErr = mgr.stepVisualObjectModel({} as HTMLCanvasElement, cfg, 2100);
      expect(snapErr!.routingStatus?.state).toBe("unavailable");
      expect(snapErr!.routingStatus?.lastError).toContain("WebGPU device lost");
      expect(snapErr!.objects).toEqual([]);
      expect(snapErr!.activeEngineId).toBeNull();
    } finally {
      process.off("unhandledRejection", onUnhandled);
      mgr.dispose();
    }
  });
});
