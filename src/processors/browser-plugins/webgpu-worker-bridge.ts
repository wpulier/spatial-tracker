import {
  BROWSER_ENGINE_CATALOG,
  encodeUint8Base64,
  type SpatialGroundingState,
  type SpatialMaskField,
} from "../../protocol";
import type {
  BrowserEnginePlugin,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginContext,
} from "../../core/plugin-types";
import {
  recordBrowserDiagnosticEvent,
  summarizeMediaPipeError,
} from "./mediapipe-runtime-guard";

interface WorkerResponse {
  id: number;
  ok: boolean;
  task?: string;
  maskData?: Uint8Array;
  width?: number;
  height?: number;
  prompt?: string;
  boxes?: Array<{ x: number; y: number; w: number; h: number; label: string; score?: number }>;
  points?: Array<{ x: number; y: number; label: string; score?: number }>;
  transcript?: string;
  latencyMs?: number;
  error?: string;
}

class TransformersWebGpuBridge {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (r: WorkerResponse) => void; reject: (e: Error) => void }>();

  private ensureWorker(): Worker {
    if (typeof Worker === "undefined") {
      throw new Error("Web Workers are not available in this environment");
    }
    if (!this.worker) {
      this.worker = new Worker(new URL("./transformers-webgpu.worker.ts", import.meta.url), {
        type: "module",
      });
      this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const res = ev.data;
        const entry = this.pending.get(res.id);
        if (entry) {
          this.pending.delete(res.id);
          entry.resolve(res);
        }
      };
      this.worker.onerror = (err) => {
        const msg = summarizeMediaPipeError(err.message || "WebGPU Worker crashed");
        const e = new Error(msg);
        recordBrowserDiagnosticEvent({
          level: "error",
          source: "browser:webgpu-worker",
          event: "worker_error",
          message: `Transformers WebGPU worker terminated: ${msg}`,
        });
        try {
          this.worker?.terminate();
        } catch {
          // ignore
        }
        this.worker = null;
        for (const p of this.pending.values()) p.reject(e);
        this.pending.clear();
      };
    }
    return this.worker;
  }

  run(payload: Record<string, unknown>): Promise<WorkerResponse> {
    const w = this.ensureWorker();
    const id = ++this.seq;
    return new Promise<WorkerResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ ...payload, id });
    });
  }

  dispose(): void {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
    for (const p of this.pending.values()) {
      p.reject(new Error("Worker disposed"));
    }
    this.pending.clear();
  }
}

let sharedBridge: TransformersWebGpuBridge | null = null;

function getWebGpuBridge(): TransformersWebGpuBridge {
  if (!sharedBridge) sharedBridge = new TransformersWebGpuBridge();
  return sharedBridge;
}

export async function runWebGpuGroundingQuery(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  prompt: string;
  mirrorX?: boolean;
}): Promise<SpatialGroundingState> {
  const res = await getWebGpuBridge().run({
    task: "florence2",
    rgba: params.rgba,
    width: params.width,
    height: params.height,
    prompt: params.prompt,
  });
  if (!res.ok) throw new Error(res.error || "WebGPU grounding failed");
  const mirror = Boolean(params.mirrorX);
  const boxes = (res.boxes ?? []).map((b) => ({
    ...b,
    x: mirror ? Math.max(0, 1 - b.x - b.w) : b.x,
  }));
  const points = (res.points ?? []).map((p) => ({
    ...p,
    x: mirror ? 1 - p.x : p.x,
  }));
  return {
    prompt: params.prompt,
    boxes,
    points,
    answer: boxes.length > 0 ? `Located ${boxes.length} match(es) via WebGPU Worker` : "No matching regions found",
    latencyMs: res.latencyMs ? Number(res.latencyMs.toFixed(1)) : undefined,
    engineId: "browser:florence2-webgpu",
  };
}

export async function runWebGpuMoonshineStt(pcm: Float32Array): Promise<{ transcript: string; latencyMs: number }> {
  const res = await getWebGpuBridge().run({ task: "moonshine", pcm });
  if (!res.ok) throw new Error(res.error || "WebGPU Moonshine failed");
  return {
    transcript: res.transcript ?? "",
    latencyMs: res.latencyMs ?? 0,
  };
}

const RMBG_DESC = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:rmbg-webgpu")!;
const FLORENCE_DESC = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:florence2-webgpu")!;

export class RmbgWebGpuPlugin implements BrowserEnginePlugin {
  readonly descriptor = RMBG_DESC;
  readonly categoryId = "segmentation" as const;
  readonly needsRgba = true;
  readonly idleTtlMs = RMBG_DESC.idleTtlMs ?? 45_000;

  private inFlight = false;
  private ready = false;
  private lastSentMs = 0;
  private lastMask: SpatialMaskField | null = null;
  private lastLatencyMs: number | null = null;
  private lastError: string | null = null;
  private runEpoch = 0;

  isLoaded(): boolean {
    return this.ready;
  }

  isWarming(): boolean {
    return this.inFlight && !this.ready;
  }

  runFrame(input: BrowserFrameInput, ctx: BrowserPluginContext): BrowserFramePatch | null {
    const rgba = input.rgba160;
    if (!rgba || rgba.length < 160 * 90 * 4) return null;

    if (!this.inFlight && !this.lastError && input.timestampMs - this.lastSentMs >= 160) {
      this.inFlight = true;
      this.lastSentMs = input.timestampMs;
      const epochAtLaunch = this.runEpoch;
      const copy = new Uint8ClampedArray(rgba);
      if (!this.ready) {
        ctx.setStatus(this.descriptor.id, "loading", "Warming WebGPU RMBG cutout worker…");
      }
      void getWebGpuBridge()
        .run({ task: "rmbg", rgba: copy, width: 160, height: 90 })
        .then((res) => {
          if (epochAtLaunch !== this.runEpoch) return;
          if (res.ok && res.maskData && res.width && res.height) {
            const mw = 96;
            const mh = 54;
            const down = new Uint8Array(mw * mh);
            let fgCount = 0;
            for (let y = 0; y < mh; y++) {
              const sy = Math.min(res.height - 1, Math.floor((y / mh) * res.height));
              for (let x = 0; x < mw; x++) {
                const rawX = Math.min(res.width - 1, Math.floor((x / mw) * res.width));
                const sx = input.calibration.mirrorX ? res.width - 1 - rawX : rawX;
                const v = res.maskData[sy * res.width + sx] ?? 0;
                down[y * mw + x] = v;
                if (v > 120) fgCount += 1;
              }
            }
            this.lastMask = {
              width: mw,
              height: mh,
              gridBase64: encodeUint8Base64(down),
              instanceCount: fgCount > 40 ? 1 : 0,
              coverage: Number((fgCount / (mw * mh)).toFixed(3)),
              isAlphaMatte: true,
              engineId: this.descriptor.id,
            };
            this.lastLatencyMs = res.latencyMs ? Number(res.latencyMs.toFixed(1)) : null;
            this.ready = true;
            this.lastError = null;
            ctx.setStatus(
              this.descriptor.id,
              "active",
              `Live WebGPU Worker · ${this.lastLatencyMs?.toFixed(0) ?? "?"}ms`,
              this.lastLatencyMs ?? undefined,
            );
          } else {
            this.lastError = summarizeMediaPipeError(res.error ?? "RMBG worker failed");
            recordBrowserDiagnosticEvent({
              level: "error",
              source: this.descriptor.id,
              event: "worker_failed",
              message: `RMBG WebGPU worker failed: ${this.lastError}`,
            });
            ctx.setStatus(this.descriptor.id, "error", this.lastError);
          }
        })
        .catch((err) => {
          if (epochAtLaunch !== this.runEpoch) return;
          this.lastError = summarizeMediaPipeError(err);
          recordBrowserDiagnosticEvent({
            level: "error",
            source: this.descriptor.id,
            event: "worker_failed",
            message: `RMBG WebGPU worker error: ${this.lastError}`,
          });
          ctx.setStatus(this.descriptor.id, "error", this.lastError);
        })
        .finally(() => {
          this.inFlight = false;
        });
    }

    if (!this.lastMask) {
      return {
        routingStatus: {
          segmentation: {
            requestedModelId: this.descriptor.id,
            actualModelId: null,
            runtimeTag: this.descriptor.runtimeTag ?? "WebGPU Worker",
            state: this.lastError ? "unavailable" : "warming",
            epoch: this.runEpoch,
            latencyMs: null,
            framesFromModel: 0,
            reason: this.lastError ?? "Loading RMBG model in WebGPU Worker…",
          },
        },
      };
    }

    return {
      segmentation: this.lastMask,
      activeEngines: { segmentation: this.descriptor.id },
      timingsMs: this.lastLatencyMs ? { [this.descriptor.id]: this.lastLatencyMs } : undefined,
      routingStatus: {
        segmentation: {
          requestedModelId: this.descriptor.id,
          actualModelId: this.descriptor.id,
          runtimeTag: this.descriptor.runtimeTag ?? "WebGPU Worker",
          state: "live",
          epoch: this.runEpoch,
          latencyMs: this.lastLatencyMs,
          framesFromModel: 1,
          signature: this.descriptor.signature,
          detectionsCount: this.lastMask.instanceCount,
        },
      },
    };
  }

  flush(): void {
    this.runEpoch += 1;
    this.lastMask = null;
    this.lastError = null;
  }

  dispose(): void {
    this.flush();
    this.ready = false;
  }
}

export class Florence2WebGpuPlugin implements BrowserEnginePlugin {
  readonly descriptor = FLORENCE_DESC;
  readonly categoryId = "grounding" as const;
  readonly needsRgba = true;
  readonly idleTtlMs = FLORENCE_DESC.idleTtlMs ?? 60_000;

  private lastResult: SpatialGroundingState | null = null;
  private inFlight = false;
  private lastError: string | null = null;

  isLoaded(): boolean {
    return this.lastResult !== null;
  }

  isWarming(): boolean {
    return this.inFlight;
  }

  setResult(result: SpatialGroundingState | null): void {
    this.lastResult = result;
    this.lastError = null;
  }

  runFrame(): BrowserFramePatch | null {
    return {
      grounding: this.lastResult,
      activeEngines: this.lastResult ? { grounding: this.descriptor.id } : undefined,
      routingStatus: {
        grounding: {
          requestedModelId: this.descriptor.id,
          actualModelId: this.lastResult ? this.descriptor.id : null,
          runtimeTag: this.descriptor.runtimeTag ?? "WebGPU Worker",
          state: this.lastError ? "unavailable" : this.lastResult ? "live" : "on-demand",
          epoch: 0,
          latencyMs: this.lastResult?.latencyMs ?? null,
          framesFromModel: this.lastResult ? 1 : 0,
          signature: this.descriptor.signature,
          detectionsCount:
            (this.lastResult?.points.length ?? 0) + (this.lastResult?.boxes.length ?? 0),
          reason: this.lastError ?? (this.lastResult ? undefined : "Click Locate to run WebGPU grounding"),
        },
      },
    };
  }

  flush(): void {
    this.lastResult = null;
    this.lastError = null;
  }

  dispose(): void {
    this.flush();
  }
}

export function disposeSharedWebGpuWorker(): void {
  sharedBridge?.dispose();
  sharedBridge = null;
}
