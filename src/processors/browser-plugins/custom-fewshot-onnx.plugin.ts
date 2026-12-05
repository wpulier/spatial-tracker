/**
 * Gear 2: Lazy Browser ONNX Few-Shot Classifier Plugin (`custom-fewshot:*`).
 *
 * Strictly zero static imports of `onnxruntime-web` — loads ONLY when a standalone app
 * declares a promoted `custom-fewshot` bundle URL in `tracker-project.defaults.json`.
 * Mirrors `service/router/runners/custom_fewshot_runner.py` 1:1 with `webgpu` -> `wasm` fallback.
 */

import type { CustomCategoryOutput, SpatialObject } from "../../protocol";
import type { OnnxRuntimeLike, OnnxSessionLike } from "./custom-temporal-onnx.plugin";

export interface CustomFewShotModelMeta {
  id: string;
  name?: string;
  classes: string[];
  inputSize?: number;
  confThreshold?: number;
}

export interface CustomFewShotInferenceResult {
  modelId: string;
  topClass: string;
  confidence: number;
  probs: Record<string, number>;
  activeEvent: string | null;
  provider: "webgpu" | "wasm" | "custom";
  latencyMs: number;
}

function softmax(logits: ArrayLike<number>): Float32Array {
  let maxV = -Infinity;
  for (let i = 0; i < logits.length; i++) {
    if (logits[i] > maxV) maxV = logits[i];
  }
  const out = new Float32Array(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    const e = Math.exp(logits[i] - maxV);
    out[i] = e;
    sum += e;
  }
  const inv = sum > 1e-8 ? 1 / sum : 1;
  for (let i = 0; i < out.length; i++) out[i] *= inv;
  return out;
}

export function preprocessRgbaForFewShot(
  rgba: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  inputSize: number,
  mirrorX = false,
): Float32Array {
  const side = Math.max(16, Math.round(inputSize));
  const area = side * side;
  const tensor = new Float32Array(3 * area);
  const scaleX = srcWidth / side;
  const scaleY = srcHeight / side;

  for (let dy = 0; dy < side; dy++) {
    const sy = Math.min(srcHeight - 1, Math.floor((dy + 0.5) * scaleY));
    for (let dx = 0; dx < side; dx++) {
      const rawSx = Math.min(srcWidth - 1, Math.floor((dx + 0.5) * scaleX));
      const sx = mirrorX ? srcWidth - 1 - rawSx : rawSx;
      const off = (sy * srcWidth + sx) * 4;
      const outIdx = dy * side + dx;
      tensor[outIdx] = rgba[off] / 255;
      tensor[area + outIdx] = rgba[off + 1] / 255;
      tensor[2 * area + outIdx] = rgba[off + 2] / 255;
    }
  }
  return tensor;
}

export class CustomFewShotOnnxBrowserRunner {
  readonly meta: CustomFewShotModelMeta;
  private readonly inputSize: number;
  private readonly confThreshold: number;
  private ort: OnnxRuntimeLike | null = null;
  private session: OnnxSessionLike | null = null;
  private provider: "webgpu" | "wasm" | "custom" = "wasm";
  private inputName = "image";
  private scratchCanvas: HTMLCanvasElement | null = null;
  private scratchCtx: CanvasRenderingContext2D | null = null;

  constructor(meta: CustomFewShotModelMeta) {
    this.meta = meta;
    this.inputSize = Math.max(32, Math.min(512, Math.round(meta.inputSize ?? 96)));
    this.confThreshold = Math.max(0.05, Math.min(0.95, meta.confThreshold ?? 0.45));
  }

  isLoaded(): boolean {
    return this.session !== null;
  }

  async loadFromUrl(
    onnxUrl: string,
    opts?: { ortModule?: OnnxRuntimeLike; preferWebGpu?: boolean },
  ): Promise<void> {
    if (this.session) return;
    let ortMod: OnnxRuntimeLike;
    if (opts?.ortModule) {
      ortMod = opts.ortModule;
      this.provider = "custom";
    } else {
      const modName = "onnxruntime-web";
      ortMod = (await import(/* @vite-ignore */ modName)) as unknown as OnnxRuntimeLike;
      const wantGpu = opts?.preferWebGpu !== false && typeof navigator !== "undefined" && "gpu" in navigator;
      const providers = wantGpu ? ["webgpu", "wasm"] : ["wasm"];
      try {
        this.session = await ortMod.InferenceSession.create(onnxUrl, {
          executionProviders: providers,
        });
        this.provider = wantGpu ? "webgpu" : "wasm";
      } catch {
        this.session = await ortMod.InferenceSession.create(onnxUrl, {
          executionProviders: ["wasm"],
        });
        this.provider = "wasm";
      }
      this.ort = ortMod;
      this.inputName = this.session.inputNames?.[0] ?? "image";
      return;
    }

    this.ort = ortMod;
    this.session = await ortMod.InferenceSession.create(onnxUrl, {
      executionProviders: ["wasm"],
    });
    this.inputName = this.session.inputNames?.[0] ?? "image";
  }

  async classifyRgba(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    mirrorX = false,
  ): Promise<CustomFewShotInferenceResult> {
    if (!this.session || !this.ort) {
      throw new Error(`CustomFewShotOnnxBrowserRunner(${this.meta.id}) not loaded`);
    }
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const nchw = preprocessRgbaForFewShot(rgba, width, height, this.inputSize, mirrorX);
    const inputTensor = new this.ort.Tensor("float32", nchw, [1, 3, this.inputSize, this.inputSize]);
    const outputs = await this.session.run({ [this.inputName]: inputTensor });
    const outKey = this.session.outputNames?.[0] ?? Object.keys(outputs)[0];
    const logits = outputs[outKey]?.data ?? new Float32Array(this.meta.classes.length);
    const probsArr = softmax(logits);
    let topIdx = 0;
    let topProb = probsArr[0] ?? 0;
    const probs: Record<string, number> = {};
    for (let i = 0; i < probsArr.length; i++) {
      const lbl = this.meta.classes[i] ?? `class-${i}`;
      const p = Number(probsArr[i].toFixed(4));
      probs[lbl] = p;
      if (probsArr[i] > topProb) {
        topProb = probsArr[i];
        topIdx = i;
      }
    }
    const topClass = this.meta.classes[topIdx] ?? `class-${topIdx}`;
    const activeEvent = topClass === "background" || topProb < this.confThreshold ? null : topClass;
    const latencyMs = Number(
      ((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0).toFixed(2),
    );
    return {
      modelId: this.meta.id,
      topClass,
      confidence: Number(topProb.toFixed(4)),
      probs,
      activeEvent,
      provider: this.provider,
      latencyMs,
    };
  }

  async classifyMediaSource(
    source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
    mirrorX = false,
  ): Promise<CustomFewShotInferenceResult | null> {
    if (typeof document === "undefined") return null;
    if (!this.scratchCanvas) {
      this.scratchCanvas = document.createElement("canvas");
      this.scratchCanvas.width = this.inputSize;
      this.scratchCanvas.height = this.inputSize;
      this.scratchCtx = this.scratchCanvas.getContext("2d", { willReadFrequently: true });
    }
    const ctx = this.scratchCtx;
    if (!ctx) return null;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (mirrorX) {
      ctx.translate(this.inputSize, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(source, 0, 0, this.inputSize, this.inputSize);
    ctx.restore();
    const imgData = ctx.getImageData(0, 0, this.inputSize, this.inputSize);
    return this.classifyRgba(imgData.data, this.inputSize, this.inputSize, false);
  }

  toCustomCategoryOutput(res: CustomFewShotInferenceResult): CustomCategoryOutput {
    return {
      engineId: res.modelId,
      label: res.topClass,
      scalar: res.confidence,
      labels: res.activeEvent ? [res.activeEvent] : [],
      raw: res as unknown as Record<string, unknown>,
    };
  }

  toSpatialObjects(res: CustomFewShotInferenceResult): SpatialObject[] {
    if (!res.activeEvent) return [];
    return [
      {
        trackId: `fs-${res.modelId}`,
        label: res.activeEvent,
        score: Number(res.confidence.toFixed(3)),
        bbox: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
        promptSource: "visual-exemplar",
        engineId: res.modelId,
      },
    ];
  }

  dispose(): void {
    try {
      void this.session?.release?.();
    } catch {
      // ignore
    }
    this.session = null;
    this.ort = null;
    this.scratchCanvas = null;
    this.scratchCtx = null;
  }
}
