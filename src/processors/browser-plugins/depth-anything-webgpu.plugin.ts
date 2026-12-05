import {
  BROWSER_ENGINE_CATALOG,
  DEFAULT_MEDIAPIPE_MODELS,
  encodeUint8Base64,
  type SpatialDepthField,
  type SpatialNormalField,
} from "../../protocol";
import type {
  BrowserEnginePlugin,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginContext,
} from "../../core/plugin-types";
import type { SpatialBinaryFieldEntry } from "../../runtime/binary-field-codec";
import {
  recordBrowserDiagnosticEvent,
  summarizeMediaPipeError,
} from "./mediapipe-runtime-guard";

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:depth-anything-webgpu")!;
const OUT_W = 96;
const OUT_H = 54;

/**
 * Honest Browser Neural Depth (Depth Anything V2 Small FP16 via WebGPU / WASM ONNX).
 *
 * Anti-jitter upgrades:
 * - Uses clean FP16 weights (zero INT8 DynamicQuantizeLinear flicker + clean WebGPU support)
 * - Area box-averaging into 96x54 (eliminates nearest-neighbor edge shimmer)
 * - Asymmetric smoothed running percentile range (`loEma`/`hiEma`) before normalization
 * - 3x3 edge-preserving spatial bilateral polish + motion-adaptive temporal filtering
 * - Demand-gated 3D surface normals (`depthNormals`)
 */
export class DepthAnythingWebGpuPlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "depth" as const;
  readonly needsRgba = true;
  readonly idleTtlMs = DESCRIPTOR.idleTtlMs ?? 25_000;

  private session: unknown = null;
  private loading: Promise<void> | null = null;
  private ortModule: unknown = null;
  private busy = false;
  private prevSmooth: Float32Array | null = null;
  private loEma: number | null = null;
  private hiEma: number | null = null;
  private latestDepth: SpatialDepthField | null = null;
  private latestNormals: SpatialNormalField | null = null;
  private latestBinaryFields: SpatialBinaryFieldEntry[] = [];
  private binaryFieldsSeq = 0;
  private emittedBinaryFieldsSeq = 0;
  private lastLatencyMs: number | undefined;
  private lastError: string | null = null;
  private providerTag = "WebGPU";
  private forceWasm = false;
  private triedWasmFallback = false;
  private cachedBytes: Uint8Array | null = null;
  private runEpoch = 0;
  private sampleCanvas: HTMLCanvasElement | null = null;
  private sampleCtx: CanvasRenderingContext2D | null = null;
  private lastAppliedParams: Record<string, unknown> = {};

  isLoaded(): boolean {
    return this.session !== null;
  }

  isWarming(): boolean {
    return this.loading !== null || (this.session !== null && this.latestDepth === null && !this.lastError);
  }

  warmup(ctx: BrowserPluginContext): void {
    if (this.session || this.loading || this.lastError) return;
    ctx.setStatus(
      this.descriptor.id,
      "loading",
      this.forceWasm
        ? "Loading FP16 Depth Anything V2 Small (WASM)…"
        : "Downloading FP16 Depth Anything V2 Small (WebGPU)…",
    );
    this.loading = (async () => {
      try {
        const hasWebGpu = !this.forceWasm && typeof navigator !== "undefined" && "gpu" in navigator;
        const ort = hasWebGpu
          ? await import("onnxruntime-web/webgpu").catch(() => import("onnxruntime-web/wasm"))
          : await import("onnxruntime-web/wasm");
        this.ortModule = ort;
        ort.env.logLevel = "error";
        ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
        let bytes = this.cachedBytes;
        if (!bytes) {
          const modelUrl = ctx.assets.depthOnnxUrl ?? DEFAULT_MEDIAPIPE_MODELS.depthOnnx;
          const resp = await fetch(modelUrl);
          if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ONNX depth model`);
          bytes = new Uint8Array(await resp.arrayBuffer());
          this.cachedBytes = bytes;
        }
        let providerLabel = "WASM";
        await ctx.runAsyncGuarded(async () => {
          if (hasWebGpu) {
            try {
              this.session = await ort.InferenceSession.create(bytes, {
                executionProviders: ["webgpu", "wasm"],
                logSeverityLevel: 3,
              });
              providerLabel = "WebGPU";
              return;
            } catch (gpuErr) {
              this.forceWasm = true;
              this.triedWasmFallback = true;
              recordBrowserDiagnosticEvent({
                level: "warn",
                source: this.descriptor.id,
                event: "webgpu_fallback_wasm",
                message: `WebGPU session init failed (${summarizeMediaPipeError(gpuErr)}); falling back to WASM`,
              });
            }
          }
          this.session = await ort.InferenceSession.create(bytes, {
            executionProviders: ["wasm"],
            logSeverityLevel: 3,
          });
          providerLabel = "WASM";
        });
        this.providerTag = providerLabel;
        ctx.setStatus(this.descriptor.id, "active", `Live · Depth Anything V2 FP16 (${providerLabel})`);
      } catch (err) {
        const msg = summarizeMediaPipeError(err);
        this.lastError = msg;
        recordBrowserDiagnosticEvent({
          level: "error",
          source: this.descriptor.id,
          event: "warmup_failed",
          message: `Depth Anything load failed: ${msg}`,
        });
        ctx.setStatus(this.descriptor.id, "error", `Unavailable: ${msg}`);
      } finally {
        this.loading = null;
      }
    })();
  }

  private sampleDirectRgba(
    source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
    size: number,
  ): Uint8ClampedArray | null {
    if (typeof document === "undefined") return null;
    if (!this.sampleCanvas) {
      this.sampleCanvas = document.createElement("canvas");
      this.sampleCtx = this.sampleCanvas.getContext("2d", { willReadFrequently: true });
    }
    if (!this.sampleCtx) return null;
    if (this.sampleCanvas.width !== size || this.sampleCanvas.height !== size) {
      this.sampleCanvas.width = size;
      this.sampleCanvas.height = size;
    }
    try {
      this.sampleCtx.drawImage(source, 0, 0, size, size);
      return this.sampleCtx.getImageData(0, 0, size, size).data;
    } catch {
      return null;
    }
  }

  private scheduleInference(
    source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
    fallbackRgba160: Uint8ClampedArray | null | undefined,
    mirrorX: boolean,
    modelParams: Record<string, unknown> | undefined,
    wantNormals: boolean,
    ctx: BrowserPluginContext,
  ): void {
    if (!this.session || this.busy || this.lastError) return;
    const rawSize = Number(modelParams?.inputSize ?? 252);
    // Align cleanly to ViT patch size 14 (196 / 252 / 378)
    const size = rawSize >= 320 ? 378 : rawSize <= 210 ? 196 : 252;
    const temporalAlpha = Math.max(0.12, Math.min(0.95, Number(modelParams?.temporalAlpha ?? 0.36)));
    const nearPct = Math.max(0, Math.min(45, Number(modelParams?.nearPercentile ?? 2)));
    const farPct = Math.max(nearPct + 10, Math.min(100, Number(modelParams?.farPercentile ?? 98)));

    // Prefer full-resolution direct draw from video/canvas (eliminates 160x90 upscaling blur!)
    const direct = this.sampleDirectRgba(source, size);
    const srcRgba = direct ?? fallbackRgba160;
    if (!srcRgba) return;
    const srcW = direct ? size : 160;
    const srcH = direct ? size : 90;

    this.busy = true;
    const epochAtLaunch = this.runEpoch;
    const t0 = performance.now();
    this.lastAppliedParams = {
      inputSize: size,
      temporalAlpha,
      nearPercentile: nearPct,
      farPercentile: farPct,
      provider: this.providerTag,
      directFullRes: Boolean(direct),
    };
    void (async () => {
      try {
        const ort = (this.ortModule ?? (await import("onnxruntime-web/wasm"))) as typeof import("onnxruntime-web/wasm");
        const input = new Float32Array(3 * size * size);
        const mean = [0.485, 0.456, 0.406];
        const std = [0.229, 0.224, 0.225];
        for (let y = 0; y < size; y++) {
          const sy = direct ? y : Math.min(srcH - 1, Math.floor((y / size) * srcH));
          for (let x = 0; x < size; x++) {
            const sxRaw = direct ? x : Math.min(srcW - 1, Math.floor((x / size) * srcW));
            const sx = mirrorX ? srcW - 1 - sxRaw : sxRaw;
            const off = (sy * srcW + sx) * 4;
            const p = y * size + x;
            input[p] = (srcRgba[off] / 255 - mean[0]) / std[0];
            input[size * size + p] = (srcRgba[off + 1] / 255 - mean[1]) / std[1];
            input[2 * size * size + p] = (srcRgba[off + 2] / 255 - mean[2]) / std[2];
          }
        }
        const session = this.session as import("onnxruntime-web/wasm").InferenceSession;
        const inputName = session.inputNames[0] ?? "pixel_values";
        const tensor = new ort.Tensor("float32", input, [1, 3, size, size]);
        const outputs = await ctx.runAsyncGuarded(() => session.run({ [inputName]: tensor }));
        if (epochAtLaunch !== this.runEpoch) return;
        const firstOut = outputs[session.outputNames[0]];
        const raw = firstOut?.data as Float32Array | undefined;
        if (!raw || raw.length === 0) return;

        const outSide = Math.round(Math.sqrt(raw.length));
        const n = OUT_W * OUT_H;

        // 1. Area box-averaging into 96x54 (eliminates nearest-neighbor spatial shimmer!)
        const disp = new Float32Array(n);
        for (let y = 0; y < OUT_H; y++) {
          const sy0 = Math.floor((y * outSide) / OUT_H);
          const sy1 = Math.max(sy0 + 1, Math.min(outSide, Math.floor(((y + 1) * outSide) / OUT_H)));
          for (let x = 0; x < OUT_W; x++) {
            const sx0 = Math.floor((x * outSide) / OUT_W);
            const sx1 = Math.max(sx0 + 1, Math.min(outSide, Math.floor(((x + 1) * outSide) / OUT_W)));
            let acc = 0;
            let cnt = 0;
            for (let sy = sy0; sy < sy1; sy++) {
              const row = sy * outSide;
              for (let sx = sx0; sx < sx1; sx++) {
                acc += raw[row + sx];
                cnt++;
              }
            }
            disp[y * OUT_W + x] = cnt > 0 ? acc / cnt : 0;
          }
        }

        // 2. Body-anchored foreground-headroom percentile range + calm EMA
        // Keeps sitting torso around ~60-66% so pushing a hand forward surges cleanly into 85-100%.
        const sorted = Array.from(disp).sort((a, b) => a - b);
        const loIdx = Math.min(n - 1, Math.floor((nearPct / 100) * (n - 1)));
        const hiIdx = Math.min(n - 1, Math.floor((farPct / 100) * (n - 1)));
        const bodyIdx = Math.min(hiIdx, Math.max(loIdx, Math.floor(0.88 * (n - 1))));
        const peakIdx = Math.min(n - 1, Math.max(hiIdx, Math.floor(0.996 * (n - 1))));
        const rawLo = sorted[loIdx] ?? 0;
        const hiVal = sorted[hiIdx] ?? 1;
        const defaultHeadroom = farPct >= 95;
        const nearPeak = defaultHeadroom ? Math.max(hiVal, sorted[peakIdx] ?? hiVal) : hiVal;
        const bodyVal = sorted[bodyIdx] ?? hiVal;
        const headroomHi = defaultHeadroom ? rawLo + Math.max(1e-4, bodyVal - rawLo) * 1.55 : nearPeak;
        const rawHi = Math.max(nearPeak, headroomHi);
        if (this.loEma !== null && this.hiEma !== null) {
          const loA = 0.05;
          const hiA = rawHi > this.hiEma ? 0.05 : 0.03;
          this.loEma = loA * rawLo + (1 - loA) * this.loEma;
          this.hiEma = hiA * rawHi + (1 - hiA) * this.hiEma;
        } else {
          this.loEma = rawLo;
          this.hiEma = rawHi;
        }
        const span = Math.max(1e-5, this.hiEma - this.loEma);

        const normArr = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          normArr[i] = Math.max(0, Math.min(1, (disp[i] - this.loEma) / span));
        }

        // 3. Edge-preserving 3x3 spatial bilateral polish (kills ViT patch grain, keeps crisp hands)
        const polished = new Float32Array(normArr);
        const sigmaSq = 0.055 * 0.055 * 2;
        for (let y = 1; y < OUT_H - 1; y++) {
          for (let x = 1; x < OUT_W - 1; x++) {
            const cIdx = y * OUT_W + x;
            const cVal = normArr[cIdx];
            let wSum = 1;
            let vSum = cVal;
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nb = normArr[(y + dy) * OUT_W + (x + dx)];
                const dc = nb - cVal;
                const wSp = dx === 0 || dy === 0 ? 0.65 : 0.35;
                const w = wSp * Math.exp(-(dc * dc) / sigmaSq);
                wSum += w;
                vSum += nb * w;
              }
            }
            polished[cIdx] = vSum / wSum;
          }
        }

        // 4. Motion-adaptive temporal filtering (silky still areas, instant hand motion)
        const prev = this.prevSmooth && this.prevSmooth.length === n ? this.prevSmooth : null;
        const smooth = prev ?? new Float32Array(n);
        const staticA = Math.max(0.08, Math.min(0.62, temporalAlpha * 0.42));
        const motionA = Math.max(staticA + 0.18, Math.min(0.92, temporalAlpha * 1.65 + 0.18));

        const grid = new Uint8Array(n);
        const depth16 = new Uint16Array(n);
        const cy0 = Math.floor(OUT_H * 0.28);
        const cy1 = Math.floor(OUT_H * 0.72);
        const cx0 = Math.floor(OUT_W * 0.31);
        const cx1 = Math.floor(OUT_W * 0.69);
        let centerSum = 0;
        let centerCount = 0;
        for (let y = 0; y < OUT_H; y++) {
          for (let x = 0; x < OUT_W; x++) {
            const idx = y * OUT_W + x;
            const v = polished[idx];
            if (prev) {
              const diff = Math.abs(v - prev[idx]);
              const mw = Math.max(0, Math.min(1, (diff - 0.014) / 0.085));
              const a = staticA + (motionA - staticA) * mw;
              smooth[idx] = prev[idx] * (1 - a) + v * a;
            } else {
              smooth[idx] = v;
            }
            grid[idx] = Math.round(smooth[idx] * 255);
            depth16[idx] = Math.round(smooth[idx] * 65535);
            if (x >= cx0 && x < cx1 && y >= cy0 && y < cy1) {
              centerSum += smooth[idx];
              centerCount++;
            }
          }
        }
        this.prevSmooth = smooth;

        const nextBinaryFields: SpatialBinaryFieldEntry[] = [
          {
            kind: "depth",
            width: OUT_W,
            height: OUT_H,
            format: "r16u",
            data: depth16,
            engineId: this.descriptor.id,
            meta: { mode: "relative" },
          },
        ];

        if (wantNormals) {
          const rgb = new Uint8Array(n * 3);
          for (let y = 0; y < OUT_H; y++) {
            const ym = Math.max(0, y - 1);
            const yp = Math.min(OUT_H - 1, y + 1);
            for (let x = 0; x < OUT_W; x++) {
              const xm = Math.max(0, x - 1);
              const xp = Math.min(OUT_W - 1, x + 1);
              const gx = (smooth[y * OUT_W + xp] - smooth[y * OUT_W + xm]) * 1.9;
              const gy = (smooth[yp * OUT_W + x] - smooth[ym * OUT_W + x]) * 1.9;
              const nx = -gx * 3.8;
              const ny = -gy * 3.8;
              const nz = 1;
              const mag = Math.hypot(nx, ny, nz) + 1e-6;
              const o = (y * OUT_W + x) * 3;
              rgb[o] = Math.round(((nx / mag) * 0.5 + 0.5) * 255);
              rgb[o + 1] = Math.round(((ny / mag) * 0.5 + 0.5) * 255);
              rgb[o + 2] = Math.round(((nz / mag) * 0.5 + 0.5) * 255);
            }
          }
          nextBinaryFields.push({
            kind: "normals",
            width: OUT_W,
            height: OUT_H,
            format: "rgb8",
            data: rgb,
            engineId: this.descriptor.id,
          });
          this.latestNormals = {
            width: OUT_W,
            height: OUT_H,
            rgbBase64: encodeUint8Base64(rgb),
            engineId: this.descriptor.id,
          };
        } else {
          this.latestNormals = null;
        }
        this.latestBinaryFields = nextBinaryFields;
        this.binaryFieldsSeq += 1;

        const dt = performance.now() - t0;
        this.lastLatencyMs = Number(dt.toFixed(2));
        ctx.setStatus(
          this.descriptor.id,
          "active",
          `Live · ${dt.toFixed(0)}ms FP16 ${size}px (${this.providerTag})`,
          dt,
        );
        this.latestDepth = {
          width: OUT_W,
          height: OUT_H,
          gridBase64: encodeUint8Base64(grid),
          mode: "relative",
          subjectDepthNorm: centerCount > 0 ? Number((centerSum / centerCount).toFixed(4)) : 0.5,
          engineId: this.descriptor.id,
        };
      } catch (err) {
        const msg = summarizeMediaPipeError(err);
        const failedSess = this.session as { release?: () => Promise<void> } | null;
        this.session = null;
        if (failedSess && typeof failedSess.release === "function") {
          void failedSess.release().catch(() => {});
        }
        if (this.providerTag === "WebGPU" && !this.triedWasmFallback) {
          this.triedWasmFallback = true;
          this.forceWasm = true;
          this.lastError = null;
          recordBrowserDiagnosticEvent({
            level: "warn",
            source: this.descriptor.id,
            event: "webgpu_fallback_wasm",
            message: `WebGPU depth inference failed (${msg}); switching to WASM`,
          });
          ctx.setStatus(this.descriptor.id, "loading", "WebGPU depth failed — switching to WASM…");
          this.warmup(ctx);
        } else {
          this.lastError = msg;
          recordBrowserDiagnosticEvent({
            level: "error",
            source: this.descriptor.id,
            event: "circuit_breaker",
            message: `Depth Anything halted after runtime failure: ${msg}`,
          });
          ctx.setStatus(this.descriptor.id, "error", msg);
        }
      } finally {
        this.busy = false;
      }
    })();
  }

  runFrame(input: BrowserFrameInput, ctx: BrowserPluginContext): BrowserFramePatch | null {
    if (!this.session) {
      if (!this.lastError) {
        this.warmup(ctx);
      }
      return {
        depth: null,
        routingStatus: {
          depth: {
            requestedModelId: this.descriptor.id,
            actualModelId: null,
            runtimeTag: this.providerTag,
            state: this.lastError ? "unavailable" : "warming",
            epoch: this.runEpoch,
            latencyMs: null,
            reason: this.lastError ?? "Loading FP16 Depth Anything V2 ONNX…",
            framesFromModel: 0,
            signature: this.descriptor.signature,
          },
        },
      };
    }

    this.scheduleInference(
      input.source,
      input.rgba160,
      input.calibration.mirrorX,
      input.modelParams,
      Boolean(input.requestedSignals?.has("depthNormals")),
      ctx,
    );

    if (!this.latestDepth) {
      return {
        depth: null,
        routingStatus: {
          depth: {
            requestedModelId: this.descriptor.id,
            actualModelId: null,
            runtimeTag: this.providerTag,
            state: this.lastError ? "unavailable" : "warming",
            epoch: this.runEpoch,
            latencyMs: null,
            reason: this.lastError ?? "Running first ONNX depth pass…",
            framesFromModel: 0,
            signature: this.descriptor.signature,
          },
        },
      };
    }

    let binaryFields: SpatialBinaryFieldEntry[] | undefined;
    if (this.binaryFieldsSeq !== this.emittedBinaryFieldsSeq && this.latestBinaryFields.length > 0) {
      this.emittedBinaryFieldsSeq = this.binaryFieldsSeq;
      binaryFields = this.latestBinaryFields;
    }

    return {
      depth: this.latestDepth,
      ...(this.latestNormals ? { normals: this.latestNormals } : {}),
      ...(binaryFields ? { binaryFields } : {}),
      activeEngines: { depth: this.descriptor.id },
      timingsMs: this.lastLatencyMs != null ? { [this.descriptor.id]: this.lastLatencyMs } : undefined,
      routingStatus: {
        depth: {
          requestedModelId: this.descriptor.id,
          actualModelId: this.descriptor.id,
          runtimeTag: this.providerTag,
          state: "live",
          epoch: this.runEpoch,
          latencyMs: this.lastLatencyMs ?? null,
          framesFromModel: 1,
          signature: this.descriptor.signature,
          appliedParams: this.lastAppliedParams,
        },
      },
    };
  }

  flush(): void {
    this.runEpoch += 1;
    this.prevSmooth = null;
    this.loEma = null;
    this.hiEma = null;
    this.latestDepth = null;
    this.latestNormals = null;
    this.latestBinaryFields = [];
    this.binaryFieldsSeq = 0;
    this.emittedBinaryFieldsSeq = 0;
    this.lastError = null;
  }

  dispose(): void {
    this.flush();
    const sess = this.session as { release?: () => Promise<void> } | null;
    if (sess && typeof sess.release === "function") {
      void sess.release().catch(() => {});
    }
    this.session = null;
    this.loading = null;
    this.ortModule = null;
    this.cachedBytes = null;
  }
}
