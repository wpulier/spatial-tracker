import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserEnginePlugin, BrowserFrameInput, BrowserPluginContext } from "../../core/plugin-types";
import { BROWSER_ENGINE_CATALOG, DEFAULT_CALIBRATION, DEFAULT_ROUTER_CONFIG } from "../../protocol";
import { BrowserPerceptionRouter } from "../browser-router";
import { DepthAnythingWebGpuPlugin } from "./depth-anything-webgpu.plugin";
import { MediaPipeHolisticPlugin } from "./mediapipe-holistic.plugin";
import {
  MediaPipeFailureGuard,
  clearBrowserDiagnosticEvents,
  getBrowserDiagnosticEvents,
  isFatalMediaPipeGraphError,
  recordBrowserDiagnosticEvent,
  summarizeMediaPipeError,
} from "./mediapipe-runtime-guard";

describe("MediaPipe runtime failure guard & browser diagnostic ring", () => {
  beforeEach(() => {
    clearBrowserDiagnosticEvents();
  });

  it("summarizes noisy C++ MediaPipe stack traces into concise single-line reasons", () => {
    const raw = [
      "=== Source Location Trace: ===",
      "third_party/ml_drift/gl30/inference_context.cc:787",
      "blaze-out/opt-ST-572532f09479/genfiles/third_party/mediapipe/calculators/tensor/inference_calculator_ml_drift_webgl_obfuscated.cc:302",
      "UNIMPLEMENTED: CalculatorGraph::Run() failed: No support of const",
    ].join("\n");

    expect(isFatalMediaPipeGraphError(new Error(raw))).toBe(true);
    const summary = summarizeMediaPipeError(new Error(raw));
    expect(summary).toContain("UNIMPLEMENTED");
    expect(summary).not.toContain("third_party/");
    expect(summary).not.toContain("blaze-out/");
  });

  it("deduplicates identical browser diagnostic events within 5 seconds and caps ring size", () => {
    const first = recordBrowserDiagnosticEvent({
      level: "warn",
      source: "browser:mediapipe-holistic",
      event: "gpu_fallback_cpu",
      message: "WebGL delegate failed",
      nowMs: 1_000,
    });
    const dup = recordBrowserDiagnosticEvent({
      level: "warn",
      source: "browser:mediapipe-holistic",
      event: "gpu_fallback_cpu",
      message: "WebGL delegate failed",
      nowMs: 3_500,
    });
    expect(dup.seq).toBe(first.seq);
    expect(dup.repeatCount).toBe(2);
    expect(getBrowserDiagnosticEvents()).toHaveLength(1);

    // Distinct events beyond ring cap (100) evict oldest
    for (let i = 0; i < 120; i += 1) {
      recordBrowserDiagnosticEvent({
        level: "info",
        source: "test",
        event: `ev-${i}`,
        message: `msg-${i}`,
        nowMs: 10_000 + i * 100,
      });
    }
    const events = getBrowserDiagnosticEvents(200);
    expect(events).toHaveLength(100);
    expect(events[events.length - 1]?.event).toBe("ev-119");
  });

  it("performs 1-shot GPU->CPU fallback on fatal WebGL error, then trips circuit breaker if CPU also fails", () => {
    const guard = new MediaPipeFailureGuard();
    const first = guard.onRuntimeError(
      "browser:mediapipe-holistic",
      "GPU",
      new Error("UNIMPLEMENTED: No support of const"),
    );
    expect(first.action).toBe("fallback-cpu");
    expect(guard.forceCpu).toBe(true);

    // resetTransient preserves sticky forceCpu so we never bounce back to broken GPU
    guard.resetTransient();
    expect(guard.forceCpu).toBe(true);

    const second = guard.onRuntimeError(
      "browser:mediapipe-holistic",
      "CPU",
      new Error("Graph has errors: memory access out of bounds"),
    );
    expect(second.action).toBe("trip-breaker");

    const events = getBrowserDiagnosticEvents();
    expect(events.map((e) => e.event)).toEqual(["gpu_fallback_cpu", "circuit_breaker"]);
  });

  it("MediaPipeHolisticPlugin disables blendshapes on GPU and stops the 50fps error loop via CPU fallback", async () => {
    const createdOptions: Array<Record<string, unknown>> = [];
    const gpuClose = vi.fn();
    const cpuClose = vi.fn();
    const gpuDetect = vi.fn(() => {
      throw new Error("UNIMPLEMENTED: Calculator::Open() failed: No support of const");
    });
    const cpuDetect = vi.fn(() => ({
      poseLandmarks: [],
      poseWorldLandmarks: [],
      leftHandLandmarks: [],
      rightHandLandmarks: [],
      faceLandmarks: [],
      faceBlendshapes: [],
      poseSegmentationMasks: [],
    }));

    const createFromOptions = vi.fn(async (_fileset: unknown, opts: Record<string, unknown>) => {
      createdOptions.push(opts);
      const baseOpts = opts.baseOptions as { delegate?: string };
      if (baseOpts?.delegate === "GPU") {
        return { detectForVideo: gpuDetect, close: gpuClose };
      }
      return { detectForVideo: cpuDetect, close: cpuClose };
    });

    const statusCalls: Array<{ id: string; state: string; detail?: string }> = [];
    const ctx: BrowserPluginContext = {
      assets: {},
      setStatus: (id, state, detail) => statusCalls.push({ id, state, detail }),
      loadVisionFileset: async () => ({
        mp: { HolisticLandmarker: { createFromOptions } } as never,
        fileset: {} as never,
      }),
      runSyncGuarded: <T,>(fn: () => T) => fn(),
      runAsyncGuarded: <T,>(fn: () => Promise<T>) => fn(),
    };

    const frameInput: BrowserFrameInput = {
      source: {} as HTMLVideoElement,
      timestampMs: 100,
      aspectRatio: 16 / 9,
      calibration: { ...DEFAULT_CALIBRATION, mirrorX: true },
      modelParams: {},
      requestedCategories: new Set(["pose", "hands"]),
    };

    const plugin = new MediaPipeHolisticPlugin();
    // 1. Trigger warmup on GPU
    const warmPatch = plugin.runFrame(frameInput, ctx);
    expect(warmPatch?.routingStatus?.pose?.state).toBe("warming");
    await vi.waitFor(() => expect(plugin.isLoaded()).toBe(true));

    // Verify Holistic GPU option disables face blendshapes (the WebGL ML-Drift crash trigger)
    expect(createdOptions).toHaveLength(1);
    expect((createdOptions[0]?.baseOptions as { delegate?: string })?.delegate).toBe("GPU");
    expect(createdOptions[0]?.outputFaceBlendshapes).toBe(false);

    // 2. Simulate GPU detectForVideo throwing `No support of const` on frame 1
    const fallbackPatch = plugin.runFrame({ ...frameInput, timestampMs: 120 }, ctx);
    expect(gpuClose).toHaveBeenCalledTimes(1);
    expect(fallbackPatch?.routingStatus?.pose?.state).toBe("warming");
    expect(fallbackPatch?.routingStatus?.pose?.reason).toContain("CPU WASM");

    // 3. Wait for automatic CPU WASM reload and verify next frame succeeds cleanly
    await vi.waitFor(() => expect(createdOptions).toHaveLength(2));
    expect((createdOptions[1]?.baseOptions as { delegate?: string })?.delegate).toBe("CPU");
    expect(createdOptions[1]?.outputFaceBlendshapes).toBe(true);
    await vi.waitFor(() => expect(plugin.isLoaded()).toBe(true));

    const okPatch = plugin.runFrame({ ...frameInput, timestampMs: 140 }, ctx);
    expect(cpuDetect).toHaveBeenCalledTimes(1);
    expect(okPatch?.routingStatus?.pose?.state).toBe("live");

    // Verify exactly 1 gpu_fallback_cpu diagnostic event was recorded (no flood!)
    const diag = getBrowserDiagnosticEvents();
    expect(diag).toHaveLength(1);
    expect(diag[0]?.event).toBe("gpu_fallback_cpu");

    plugin.dispose();
    expect(cpuClose).toHaveBeenCalledTimes(1);
  });

  it("DepthAnythingWebGpuPlugin halts 60fps retry loops and falls back 1-shot from WebGPU to WASM", async () => {
    const plugin = new DepthAnythingWebGpuPlugin();
    const internal = plugin as unknown as {
      session: unknown;
      ortModule: unknown;
      providerTag: string;
      forceWasm: boolean;
      triedWasmFallback: boolean;
      lastError: string | null;
      warmup: (ctx: BrowserPluginContext) => void;
    };

    const webgpuRelease = vi.fn(async () => {});
    const webgpuRun = vi.fn(async () => {
      throw new Error("WebGPU device lost during shader execution");
    });
    const fakeOrt = {
      Tensor: class {
        constructor(
          public readonly type: string,
          public readonly data: Float32Array,
          public readonly dims: number[],
        ) {}
      },
    };
    const warmupSpy = vi.spyOn(plugin, "warmup").mockImplementation(() => {});

    internal.ortModule = fakeOrt;
    internal.providerTag = "WebGPU";
    internal.session = {
      inputNames: ["pixel_values"],
      outputNames: ["predicted_depth"],
      run: webgpuRun,
      release: webgpuRelease,
    };

    const statusCalls: Array<{ id: string; state: string; detail?: string }> = [];
    const ctx: BrowserPluginContext = {
      assets: {},
      setStatus: (id, state, detail) => statusCalls.push({ id, state, detail }),
      loadVisionFileset: async () => ({ mp: {} as never, fileset: {} }),
      runSyncGuarded: <T,>(fn: () => T) => fn(),
      runAsyncGuarded: <T,>(fn: () => Promise<T>) => fn(),
    };
    const rgba160 = new Uint8ClampedArray(160 * 90 * 4);
    const frameInput: BrowserFrameInput = {
      source: {} as HTMLCanvasElement,
      timestampMs: 100,
      aspectRatio: 16 / 9,
      calibration: { ...DEFAULT_CALIBRATION, mirrorX: true },
      rgba160,
      modelParams: {},
    };

    // 1. First pass fails lazily on WebGPU -> releases session, sets forceWasm, triggers 1-shot warmup
    plugin.runFrame(frameInput, ctx);
    await vi.waitFor(() => expect(webgpuRelease).toHaveBeenCalledTimes(1));
    expect(internal.forceWasm).toBe(true);
    expect(internal.triedWasmFallback).toBe(true);
    expect(warmupSpy).toHaveBeenCalledTimes(1);

    // 2. Now simulate WASM session also failing -> circuit breaker latches lastError, no infinite retry!
    const wasmRelease = vi.fn(async () => {});
    const wasmRun = vi.fn(async () => {
      throw new Error("WASM memory access out of bounds");
    });
    internal.providerTag = "WASM";
    internal.session = {
      inputNames: ["pixel_values"],
      outputNames: ["predicted_depth"],
      run: wasmRun,
      release: wasmRelease,
    };

    plugin.runFrame({ ...frameInput, timestampMs: 120 }, ctx);
    await vi.waitFor(() => expect(wasmRelease).toHaveBeenCalledTimes(1));
    expect(internal.lastError).toContain("WASM memory access out of bounds");

    // Subsequent frames must NOT re-trigger warmup or session.run!
    const afterPatch = plugin.runFrame({ ...frameInput, timestampMs: 140 }, ctx);
    expect(afterPatch?.routingStatus?.depth?.state).toBe("unavailable");
    expect(wasmRun).toHaveBeenCalledTimes(1);
    expect(warmupSpy).toHaveBeenCalledTimes(1);

    const events = getBrowserDiagnosticEvents();
    expect(events.map((e) => e.event)).toEqual(["webgpu_fallback_wasm", "circuit_breaker"]);
  });

  it("BrowserPerceptionRouter isolates a throwing plugin so healthy sibling plugins still run", () => {
    const poseDesc = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:mediapipe-holistic")!;
    const depthDesc = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:depth-proxy")!;

    const crashingPlugin: BrowserEnginePlugin = {
      descriptor: poseDesc,
      categoryId: "pose",
      isLoaded: () => true,
      isWarming: () => false,
      runFrame: () => {
        throw new Error("Simulated synchronous plugin crash");
      },
      flush: () => {},
      dispose: () => {},
    };
    const healthyPlugin: BrowserEnginePlugin = {
      descriptor: depthDesc,
      categoryId: "depth",
      isLoaded: () => true,
      isWarming: () => false,
      runFrame: () => ({
        depth: {
          width: 4,
          height: 4,
          gridBase64: "AAAA",
          mode: "relative",
          subjectDepthNorm: 0.5,
          engineId: depthDesc.id,
        },
        activeEngines: { depth: depthDesc.id },
        routingStatus: {
          depth: {
            requestedModelId: depthDesc.id,
            actualModelId: depthDesc.id,
            runtimeTag: "JS",
            state: "live",
            epoch: 0,
            latencyMs: 0.5,
            framesFromModel: 1,
          },
        },
      }),
      flush: () => {},
      dispose: () => {},
    };

    const router = new BrowserPerceptionRouter({}, [crashingPlugin, healthyPlugin]);
    const res = router.processFrame({
      source: { width: 640, height: 360 } as unknown as HTMLCanvasElement,
      timestampMs: 250,
      calibration: DEFAULT_CALIBRATION,
      router: {
        ...DEFAULT_ROUTER_CONFIG,
        pose: { enabled: true, primaryEngineId: poseDesc.id, fallbackEngineId: null, compareEngineId: null },
        depth: { enabled: true, primaryEngineId: depthDesc.id, fallbackEngineId: null, compareEngineId: null },
      },
      backendAvailableIds: new Set(),
      allowFallback: false,
      rgbaOverride: null,
    });

    expect(res.routingStatus.pose?.state).toBe("unavailable");
    expect(res.routingStatus.pose?.reason).toContain("Simulated synchronous plugin crash");
    expect(res.routingStatus.depth?.state).toBe("live");
    expect(res.depth?.engineId).toBe(depthDesc.id);

    const events = getBrowserDiagnosticEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe("plugin_exception");
    expect(events[0]?.source).toBe(poseDesc.id);
  });
});
