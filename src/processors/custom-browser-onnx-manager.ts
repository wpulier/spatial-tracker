/**
 * Lazy, Zero-Bloat Browser ONNX Manager for Custom Trained Models (`custom-detector:*`,
 * `custom-fewshot:*`, `custom-temporal:*`).
 *
 * Dynamically imported ONLY by `FramePipeline` when an active project/session declares at least
 * one `custom-*:` model with a `bundleUrl` in `cfg.calibration.modelParams`. Apps without custom
 * models NEVER download this module or `onnxruntime-web`.
 *
 * Non-blocking single-in-flight scheduling ensures 60Hz rendering never stalls while WebGPU/WASM
 * runs asynchronously.
 */

import type {
  CategoryRoutingStatus,
  CustomCategoryOutput,
  SpatialFrame,
  SpatialObject,
  SpatialTrackerConfig,
} from "../protocol";
import type {
  CustomDetectorModelMeta,
  CustomDetectorOnnxBrowserRunner,
  CustomDetectorOutputFormat,
} from "./browser-plugins/custom-detector-onnx.plugin";
import type {
  CustomFewShotModelMeta,
  CustomFewShotOnnxBrowserRunner,
} from "./browser-plugins/custom-fewshot-onnx.plugin";
import type {
  CustomTemporalModelMeta,
  CustomTemporalOnnxBrowserRunner,
} from "./browser-plugins/custom-temporal-onnx.plugin";
import type { TemporalFeatureProfile } from "../core/temporal-features";

export interface CustomBrowserVisualSnapshot {
  objects: SpatialObject[];
  customOutputs: Record<string, CustomCategoryOutput>;
  activeEngineId: string | null;
  routingStatus: CategoryRoutingStatus | null;
  timingsMs: Record<string, number>;
}

interface VisualEntryState {
  modelId: string;
  bundleUrl: string;
  kind: "custom-detector" | "custom-fewshot";
  state: "loading" | "ready" | "error";
  error?: string;
  provider?: "webgpu" | "wasm";
  detector?: CustomDetectorOnnxBrowserRunner;
  fewshot?: CustomFewShotOnnxBrowserRunner;
  inFlight: boolean;
  lastRunMs: number;
  lastLatencyMs: number;
  framesCompleted: number;
  objects: SpatialObject[];
  customOutput?: CustomCategoryOutput;
}

interface TemporalEntryState {
  modelId: string;
  bundleUrl: string;
  state: "loading" | "ready" | "error";
  error?: string;
  runner?: CustomTemporalOnnxBrowserRunner;
  inFlight: boolean;
  lastLatencyMs: number;
  lastOutput?: CustomCategoryOutput;
}

function asStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((v) => String(v ?? "").trim()).filter(Boolean);
}

async function fetchJsonOptional(url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export class CustomBrowserOnnxManager {
  private readonly visualEntries = new Map<string, VisualEntryState>();
  private readonly temporalEntries = new Map<string, TemporalEntryState>();
  private disposed = false;

  /**
   * Non-blocking tick for active `custom-detector:*` or `custom-fewshot:*` bound to `objects`
   * when the Hub is offline or does not serve the model.
   */
  stepVisualObjectModel(
    source: HTMLVideoElement | HTMLCanvasElement | null,
    cfg: SpatialTrackerConfig,
    nowMs: number,
  ): CustomBrowserVisualSnapshot | null {
    if (this.disposed) return null;
    const objSlot = cfg.router.objects;
    if (!objSlot?.enabled) return null;
    const modelId = objSlot.primaryEngineId;
    if (!modelId.startsWith("custom-detector:") && !modelId.startsWith("custom-fewshot:")) {
      return null;
    }
    const mp = cfg.calibration.modelParams?.[modelId];
    const bundleUrl = typeof mp?.bundleUrl === "string" ? mp.bundleUrl.trim() : "";
    if (!bundleUrl) return null;

    const kind: "custom-detector" | "custom-fewshot" = modelId.startsWith("custom-fewshot:")
      ? "custom-fewshot"
      : "custom-detector";

    let entry = this.visualEntries.get(modelId);
    if (!entry || entry.bundleUrl !== bundleUrl) {
      if (entry) {
        void entry.detector?.dispose();
        void entry.fewshot?.dispose();
      }
      entry = {
        modelId,
        bundleUrl,
        kind,
        state: "loading",
        inFlight: false,
        lastRunMs: 0,
        lastLatencyMs: 0,
        framesCompleted: 0,
        objects: [],
      };
      this.visualEntries.set(modelId, entry);
      void this.loadVisualEntry(entry, mp ?? {});
    }

    if (entry.state === "loading") {
      return {
        objects: [],
        customOutputs: {},
        activeEngineId: null,
        routingStatus: {
          requestedModelId: modelId,
          actualModelId: null,
          runtimeTag: "ONNX Web",
          state: "warming",
          epoch: 0,
          framesFromModel: 0,
          latencyMs: null,
          reason: `Loading ${modelId} ONNX bundle…`,
        },
        timingsMs: {},
      };
    }

    if (entry.state === "error") {
      return {
        objects: [],
        customOutputs: {},
        activeEngineId: null,
        routingStatus: {
          requestedModelId: modelId,
          actualModelId: null,
          runtimeTag: "ONNX Web",
          state: "unavailable",
          unavailableKind: "error",
          epoch: 0,
          framesFromModel: 0,
          latencyMs: null,
          reason: entry.error ?? `Failed to load ${modelId}`,
          lastError: entry.error,
        },
        timingsMs: {},
      };
    }

    // Trigger non-blocking inference (~20Hz max cadence so main thread stays silky)
    const minIntervalMs = kind === "custom-fewshot" ? 65 : 50;
    if (source && !entry.inFlight && nowMs - entry.lastRunMs >= minIntervalMs) {
      entry.inFlight = true;
      entry.lastRunMs = nowMs;
      const confOverride =
        typeof mp?.confThreshold === "number" && Number.isFinite(mp.confThreshold)
          ? mp.confThreshold
          : undefined;
      const mirrorX = Boolean(cfg.calibration.mirrorX);
      const curEntry = entry;
      void this.runVisualInference(curEntry, source, confOverride, mirrorX)
        .catch((err: unknown) => {
          if (this.disposed) return;
          curEntry.state = "error";
          curEntry.error = err instanceof Error ? err.message : String(err);
          curEntry.objects = [];
          curEntry.customOutput = undefined;
        })
        .finally(() => {
          curEntry.inFlight = false;
        });
    }

    const runtimeTag = entry.provider === "webgpu" ? "WebGPU ONNX" : "WASM ONNX";
    const isLive = entry.framesCompleted > 0;
    return {
      objects: entry.objects,
      customOutputs: entry.customOutput ? { [modelId]: entry.customOutput } : {},
      activeEngineId: isLive ? modelId : null,
      routingStatus: {
        requestedModelId: modelId,
        actualModelId: isLive ? modelId : null,
        runtimeTag,
        state: isLive ? "live" : "warming",
        epoch: 0,
        framesFromModel: entry.framesCompleted,
        latencyMs: isLive ? entry.lastLatencyMs : null,
        detectionsCount: entry.objects.length,
        ...(isLive ? {} : { reason: `Warming ${modelId} (${runtimeTag})…` }),
      },
      timingsMs: isLive ? { [modelId]: entry.lastLatencyMs } : {},
    };
  }

  /**
   * Non-blocking step for any active `custom-temporal:*` bundles declared in `cfg.calibration.modelParams`
   * (skipped for any modelId already populated on `frame.customOutputs` by the Hub).
   */
  stepTemporalModels(frame: SpatialFrame, cfg: SpatialTrackerConfig): void {
    if (this.disposed) return;
    const allParams = cfg.calibration.modelParams;
    if (!allParams) return;

    for (const [modelId, rawParams] of Object.entries(allParams)) {
      if (!modelId.startsWith("custom-temporal:")) continue;
      if (!rawParams || typeof rawParams !== "object") continue;
      if (rawParams.enabled === false) continue;
      // Do not duplicate work if Hub already produced this temporal model's output on this frame
      if (frame.customOutputs?.[modelId]) continue;

      const bundleUrl = typeof rawParams.bundleUrl === "string" ? rawParams.bundleUrl.trim() : "";
      if (!bundleUrl) continue;

      let entry = this.temporalEntries.get(modelId);
      if (!entry || entry.bundleUrl !== bundleUrl) {
        if (entry) void entry.runner?.dispose();
        entry = {
          modelId,
          bundleUrl,
          state: "loading",
          inFlight: false,
          lastLatencyMs: 0,
        };
        this.temporalEntries.set(modelId, entry);
        void this.loadTemporalEntry(entry, rawParams);
      }

      if (entry.state === "ready" && entry.runner && !entry.inFlight) {
        entry.inFlight = true;
        const curEntry = entry;
        const runner = entry.runner;
        const frameSnap: SpatialFrame = {
          ...frame,
          hands: frame.hands,
          pose: frame.pose,
          face: frame.face,
        };
        void runner
          .stepFrame(frameSnap)
          .then((res) => {
            if (this.disposed || !res) return;
            curEntry.lastLatencyMs = res.latencyMs;
            curEntry.lastOutput = {
              engineId: modelId,
              label: res.topClass,
              scalar: res.confidence,
              labels: res.activeEvent ? [res.activeEvent] : [],
              raw: res as unknown as Record<string, unknown>,
            };
          })
          .catch(() => {})
          .finally(() => {
            curEntry.inFlight = false;
          });
      }

      if (entry.lastOutput) {
        if (!frame.customOutputs) frame.customOutputs = {};
        frame.customOutputs[modelId] = entry.lastOutput;
        frame.timingsMs[modelId] = entry.lastLatencyMs;
      }
    }
  }

  private async loadVisualEntry(
    entry: VisualEntryState,
    params: Record<string, unknown>,
  ): Promise<void> {
    try {
      const metaUrl = typeof params.metaUrl === "string" ? params.metaUrl.trim() : "";
      const metaJson = metaUrl ? await fetchJsonOptional(metaUrl) : null;
      if (this.disposed) return;

      const classes = asStringArray(params.classes ?? metaJson?.classes);
      const inputSize = Number(params.inputSize ?? metaJson?.inputSize ?? (entry.kind === "custom-fewshot" ? 64 : 640));
      const confThreshold =
        typeof params.confThreshold === "number"
          ? params.confThreshold
          : typeof metaJson?.confThreshold === "number"
            ? metaJson.confThreshold
            : entry.kind === "custom-fewshot"
              ? 0.55
              : 0.25;

      if (entry.kind === "custom-fewshot") {
        const mod = await import("./browser-plugins/custom-fewshot-onnx.plugin");
        if (this.disposed) return;
        const meta: CustomFewShotModelMeta = {
          id: entry.modelId,
          name: typeof metaJson?.name === "string" ? metaJson.name : entry.modelId,
          classes: classes.length > 0 ? classes : ["background"],
          inputSize: Number.isFinite(inputSize) && inputSize >= 16 ? inputSize : 96,
          confThreshold,
        };
        const runner = new mod.CustomFewShotOnnxBrowserRunner(meta);
        await runner.loadFromUrl(entry.bundleUrl);
        if (this.disposed) {
          runner.dispose();
          return;
        }
        entry.fewshot = runner;
        entry.provider = typeof navigator !== "undefined" && "gpu" in navigator ? "webgpu" : "wasm";
        entry.state = "ready";
      } else {
        const mod = await import("./browser-plugins/custom-detector-onnx.plugin");
        if (this.disposed) return;
        const rawFmt = String(params.outputFormat ?? metaJson?.outputFormat ?? "yolo-e2e");
        const outputFormat: CustomDetectorOutputFormat =
          rawFmt === "yolo-v8" || rawFmt === "rf-detr" ? rawFmt : "yolo-e2e";
        const meta: CustomDetectorModelMeta = {
          id: entry.modelId,
          name: typeof metaJson?.name === "string" ? metaJson.name : entry.modelId,
          classes: classes.length > 0 ? classes : ["object"],
          inputSize: Number.isFinite(inputSize) && inputSize >= 64 ? inputSize : 640,
          outputFormat,
          confThreshold,
          iouThreshold:
            typeof params.iouThreshold === "number"
              ? params.iouThreshold
              : typeof metaJson?.iouThreshold === "number"
                ? metaJson.iouThreshold
                : 0.45,
        };
        const runner = new mod.CustomDetectorOnnxBrowserRunner(meta);
        await runner.load(entry.bundleUrl);
        if (this.disposed) {
          await runner.dispose();
          return;
        }
        entry.detector = runner;
        entry.provider = runner.activeProvider;
        entry.state = "ready";
      }
    } catch (err) {
      entry.state = "error";
      entry.error = err instanceof Error ? err.message : String(err);
    }
  }

  private async loadTemporalEntry(
    entry: TemporalEntryState,
    params: Record<string, unknown>,
  ): Promise<void> {
    try {
      const metaUrl = typeof params.metaUrl === "string" ? params.metaUrl.trim() : "";
      const metaJson = metaUrl ? await fetchJsonOptional(metaUrl) : null;
      if (this.disposed) return;

      const mod = await import("./browser-plugins/custom-temporal-onnx.plugin");
      if (this.disposed) return;

      const rawProfile = String(params.featureProfile ?? metaJson?.featureProfile ?? "hand-v1");
      const featureProfile: TemporalFeatureProfile =
        rawProfile === "pose-v1" ||
        rawProfile === "hand+pose-v1" ||
        rawProfile === "face-bs-v1"
          ? rawProfile
          : "hand-v1";
      const classes = asStringArray(params.classes ?? metaJson?.classes);
      const rawThresholds =
        metaJson?.thresholds && typeof metaJson.thresholds === "object"
          ? (metaJson.thresholds as { enter?: number; exit?: number })
          : undefined;
      const meta: CustomTemporalModelMeta = {
        id: entry.modelId,
        name: typeof metaJson?.name === "string" ? metaJson.name : entry.modelId,
        featureProfile,
        windowSize: Number(params.windowSize ?? metaJson?.windowSize ?? 24),
        classes: classes.length > 0 ? classes : ["idle"],
        ...(Array.isArray(metaJson?.mean) ? { mean: metaJson.mean as number[] } : {}),
        ...(Array.isArray(metaJson?.std) ? { std: metaJson.std as number[] } : {}),
        thresholds: {
          enter:
            typeof rawThresholds?.enter === "number"
              ? rawThresholds.enter
              : typeof metaJson?.enterThreshold === "number"
                ? metaJson.enterThreshold
                : 0.65,
          exit:
            typeof rawThresholds?.exit === "number"
              ? rawThresholds.exit
              : typeof metaJson?.exitThreshold === "number"
                ? metaJson.exitThreshold
                : 0.4,
        },
      };
      const runner = new mod.CustomTemporalOnnxBrowserRunner(meta);
      await runner.load(entry.bundleUrl);
      if (this.disposed) {
        await runner.dispose();
        return;
      }
      entry.runner = runner;
      entry.state = "ready";
    } catch (err) {
      entry.state = "error";
      entry.error = err instanceof Error ? err.message : String(err);
    }
  }

  private async runVisualInference(
    entry: VisualEntryState,
    source: HTMLVideoElement | HTMLCanvasElement,
    confOverride: number | undefined,
    mirrorX: boolean,
  ): Promise<void> {
    if (entry.kind === "custom-fewshot" && entry.fewshot) {
      const res = await entry.fewshot.classifyMediaSource(source, mirrorX);
      if (this.disposed || !res) return;
      entry.lastLatencyMs = res.latencyMs;
      entry.framesCompleted += 1;
      entry.provider = res.provider === "webgpu" ? "webgpu" : "wasm";
      entry.customOutput = entry.fewshot.toCustomCategoryOutput(res);
      entry.objects = entry.fewshot.toSpatialObjects(res);
    } else if (entry.detector) {
      const res = await entry.detector.detectFromVideoOrCanvas(source, confOverride, { mirrorX });
      if (this.disposed) return;
      entry.lastLatencyMs = res.latencyMs;
      entry.framesCompleted += 1;
      entry.objects = res.objects;
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.visualEntries.values()) {
      void e.detector?.dispose();
      void e.fewshot?.dispose();
    }
    this.visualEntries.clear();
    for (const e of this.temporalEntries.values()) {
      void e.runner?.dispose();
    }
    this.temporalEntries.clear();
  }
}
