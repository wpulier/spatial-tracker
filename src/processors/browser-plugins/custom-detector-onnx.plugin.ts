/**
 * Standalone Browser ONNX Runner for Gear 3 `custom-detector:<id>` object detectors.
 *
 * Strictly lazy-imports `onnxruntime-web` ONLY when `load()` is invoked so apps without
 * custom detectors pay 0 bytes of ONNX runtime overhead.
 * Attempts `webgpu` first, cleanly falling back to `wasm`.
 */

import type { SpatialObject } from "../../protocol";
import type { OnnxRuntimeLike, OnnxSessionLike } from "./custom-temporal-onnx.plugin";

export type CustomDetectorOutputFormat = "yolo-e2e" | "yolo-v8" | "rf-detr";

export interface CustomDetectorModelMeta {
  id: string;
  name?: string;
  classes: string[];
  inputSize: number;
  outputFormat: CustomDetectorOutputFormat;
  confThreshold?: number;
  iouThreshold?: number;
}

export interface LetterboxMeta {
  scale: number;
  padX: number;
  padY: number;
  origW: number;
  origH: number;
  targetSize: number;
}

export interface RawDetectorOutputTensor {
  data: ArrayLike<number>;
  dims: readonly number[];
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export function computeLetterboxMeta(origW: number, origH: number, targetSize: number): LetterboxMeta {
  const side = Math.max(64, Math.round(targetSize));
  const safeW = Math.max(1, origW);
  const safeH = Math.max(1, origH);
  const scale = Math.min(side / safeW, side / safeH);
  const newW = Math.max(1, Math.round(safeW * scale));
  const newH = Math.max(1, Math.round(safeH * scale));
  const padX = Math.floor((side - newW) / 2);
  const padY = Math.floor((side - newH) / 2);
  return { scale, padX, padY, origW: safeW, origH: safeH, targetSize: side };
}

export function unmapLetterboxXyxyToNorm(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  meta: LetterboxMeta,
): { x: number; y: number; w: number; h: number } | null {
  const scale = Math.max(1e-6, meta.scale);
  const ox1 = Math.max(0, Math.min(meta.origW, (x1 - meta.padX) / scale));
  const oy1 = Math.max(0, Math.min(meta.origH, (y1 - meta.padY) / scale));
  const ox2 = Math.max(0, Math.min(meta.origW, (x2 - meta.padX) / scale));
  const oy2 = Math.max(0, Math.min(meta.origH, (y2 - meta.padY) / scale));
  if (ox2 <= ox1 + 1 || oy2 <= oy1 + 1) return null;
  const nx = clamp01(ox1 / meta.origW);
  const ny = clamp01(oy1 / meta.origH);
  const nw = Math.max(0.005, Math.min(1 - nx, (ox2 - ox1) / meta.origW));
  const nh = Math.max(0.005, Math.min(1 - ny, (oy2 - oy1) / meta.origH));
  return {
    x: Math.round(nx * 10000) / 10000,
    y: Math.round(ny * 10000) / 10000,
    w: Math.round(nw * 10000) / 10000,
    h: Math.round(nh * 10000) / 10000,
  };
}

interface CandidateBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score: number;
  clsId: number;
}

function boxIou(a: CandidateBox, b: CandidateBox): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  return inter / Math.max(1e-6, areaA + areaB - inter);
}

function classAwareNms(cands: CandidateBox[], iouThresh: number, maxDet: number): CandidateBox[] {
  const sorted = [...cands].sort((a, b) => b.score - a.score);
  const kept: CandidateBox[] = [];
  for (const c of sorted) {
    if (kept.length >= maxDet) break;
    let suppressed = false;
    for (const k of kept) {
      if (k.clsId === c.clsId && boxIou(k, c) > iouThresh) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) kept.push(c);
  }
  return kept;
}

/**
 * Pure decoder matching `service/router/runners/custom_detector_runner.py` 1:1.
 */
export function decodeCustomDetectorOutputs(
  outputs: readonly RawDetectorOutputTensor[],
  opts: {
    outputFormat: CustomDetectorOutputFormat;
    classes: readonly string[];
    letterbox: LetterboxMeta;
    confThreshold?: number;
    iouThreshold?: number;
    engineId: string;
    maxDet?: number;
  },
): SpatialObject[] {
  if (outputs.length === 0) return [];
  const conf = opts.confThreshold ?? 0.25;
  const iou = opts.iouThreshold ?? 0.45;
  const maxDet = opts.maxDet ?? 32;
  const side = opts.letterbox.targetSize;

  const toObjects = (kept: CandidateBox[]): SpatialObject[] => {
    const res: SpatialObject[] = [];
    for (let i = 0; i < kept.length; i++) {
      const c = kept[i];
      const bb = unmapLetterboxXyxyToNorm(c.x1, c.y1, c.x2, c.y2, opts.letterbox);
      if (!bb) continue;
      res.push({
        trackId: `cdet-${c.clsId}-${i}`,
        label: opts.classes[c.clsId] ?? `class-${c.clsId}`,
        score: Math.round(c.score * 10000) / 10000,
        bbox: bb,
        promptSource: "closed-set",
        engineId: opts.engineId,
      });
    }
    return res;
  };

  if (opts.outputFormat === "rf-detr" && outputs.length >= 2) {
    const t0 = outputs[0];
    const t1 = outputs[1];
    const boxesT = t0.dims[t0.dims.length - 1] === 4 ? t0 : t1;
    const logitsT = boxesT === t0 ? t1 : t0;
    const numQ = boxesT.dims[boxesT.dims.length - 2] ?? 0;
    const numC = logitsT.dims[logitsT.dims.length - 1] ?? 0;
    const cands: CandidateBox[] = [];
    for (let q = 0; q < numQ; q++) {
      let bestC = 0;
      let bestP = 0;
      for (let c = 0; c < numC; c++) {
        const logit = Number(logitsT.data[q * numC + c] ?? -20);
        const p = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, logit))));
        if (p > bestP) {
          bestP = p;
          bestC = c;
        }
      }
      if (bestP < conf) continue;
      const cx = Number(boxesT.data[q * 4 + 0] ?? 0);
      const cy = Number(boxesT.data[q * 4 + 1] ?? 0);
      const bw = Number(boxesT.data[q * 4 + 2] ?? 0);
      const bh = Number(boxesT.data[q * 4 + 3] ?? 0);
      cands.push({
        x1: (cx - bw * 0.5) * side,
        y1: (cy - bh * 0.5) * side,
        x2: (cx + bw * 0.5) * side,
        y2: (cy + bh * 0.5) * side,
        score: bestP,
        clsId: bestC,
      });
    }
    return toObjects(cands.sort((a, b) => b.score - a.score).slice(0, maxDet));
  }

  const out0 = outputs[0];
  const dims = out0.dims;
  const data = out0.data;
  if (dims.length < 2) return [];

  if (opts.outputFormat === "yolo-e2e") {
    const stride = dims[dims.length - 1] ?? 6;
    if (stride < 6) return [];
    const count = dims[dims.length - 2] ?? Math.floor(data.length / stride);
    let maxCoord = 0;
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 4; k++) {
        const v = Number(data[i * stride + k] ?? 0);
        if (v > maxCoord) maxCoord = v;
      }
    }
    const coordScale = maxCoord <= 1.5 ? side : 1;
    const cands: CandidateBox[] = [];
    for (let i = 0; i < count; i++) {
      const sc = Number(data[i * stride + 4] ?? 0);
      if (sc < conf) continue;
      cands.push({
        x1: Number(data[i * stride + 0] ?? 0) * coordScale,
        y1: Number(data[i * stride + 1] ?? 0) * coordScale,
        x2: Number(data[i * stride + 2] ?? 0) * coordScale,
        y2: Number(data[i * stride + 3] ?? 0) * coordScale,
        score: sc,
        clsId: Math.round(Number(data[i * stride + 5] ?? 0)),
      });
    }
    return toObjects(cands.sort((a, b) => b.score - a.score).slice(0, maxDet));
  }

  // `yolo-v8` / `yolo11` / `yolo-seg`: `[1, 4+C(+32), N]` (channel-first) or `[1, N, 4+C(+32)]` (row-major)
  const d1 = dims[dims.length - 2] ?? 0;
  const d2 = dims[dims.length - 1] ?? 0;
  const hasSegProtos = outputs.length >= 2 && outputs[1].dims.length === 4;
  const expectedAttr = 4 + Math.max(1, opts.classes.length) + (hasSegProtos ? 32 : 0);
  const channelFirst = d1 === expectedAttr && d2 !== expectedAttr ? true : d2 === expectedAttr ? false : d1 < d2;
  const numBoxes = channelFirst ? d2 : d1;
  const numAttrs = channelFirst ? d1 : d2;
  if (numAttrs < 5 || numBoxes <= 0) return [];
  const rawClassAttrs = hasSegProtos && numAttrs > 36 ? numAttrs - 4 - 32 : numAttrs - 4;
  const numCls = opts.classes.length > 0 ? Math.min(opts.classes.length, rawClassAttrs) : rawClassAttrs;
  if (numCls <= 0) return [];

  const readVal = (boxIdx: number, attrIdx: number): number =>
    channelFirst ? Number(data[attrIdx * numBoxes + boxIdx] ?? 0) : Number(data[boxIdx * numAttrs + attrIdx] ?? 0);

  let maxCoord = 0;
  for (let i = 0; i < numBoxes; i++) {
    for (let k = 0; k < 4; k++) {
      const v = readVal(i, k);
      if (v > maxCoord) maxCoord = v;
    }
  }
  const coordScale = maxCoord <= 1.5 ? side : 1;

  const cands: CandidateBox[] = [];
  for (let i = 0; i < numBoxes; i++) {
    let bestC = 0;
    let bestS = -1;
    for (let c = 4; c < 4 + numCls; c++) {
      const sc = readVal(i, c);
      if (sc > bestS) {
        bestS = sc;
        bestC = c - 4;
      }
    }
    if (bestS < conf) continue;
    const cx = readVal(i, 0) * coordScale;
    const cy = readVal(i, 1) * coordScale;
    const bw = readVal(i, 2) * coordScale;
    const bh = readVal(i, 3) * coordScale;
    cands.push({
      x1: cx - bw * 0.5,
      y1: cy - bh * 0.5,
      x2: cx + bw * 0.5,
      y2: cy + bh * 0.5,
      score: bestS,
      clsId: bestC,
    });
  }
  return toObjects(classAwareNms(cands, iou, maxDet));
}

export class CustomDetectorOnnxBrowserRunner {
  public readonly meta: CustomDetectorModelMeta;
  private session: OnnxSessionLike | null = null;
  private ort: OnnxRuntimeLike | null = null;
  private providerUsed: "webgpu" | "wasm" = "wasm";
  private scratchCanvas: HTMLCanvasElement | null = null;

  constructor(meta: CustomDetectorModelMeta) {
    this.meta = meta;
  }

  get activeProvider(): "webgpu" | "wasm" {
    return this.providerUsed;
  }

  isLoaded(): boolean {
    return this.session !== null && this.ort !== null;
  }

  /**
   * Lazy-imports `onnxruntime-web` and tries `webgpu` first before gracefully falling back to `wasm`.
   */
  async load(onnxSource: string | Uint8Array, ortOverride?: OnnxRuntimeLike): Promise<void> {
    if (ortOverride) {
      this.ort = ortOverride;
    } else if (!this.ort) {
      const mod = (await import("onnxruntime-web")) as unknown as OnnxRuntimeLike;
      this.ort = mod;
    }

    const canWebGpu =
      typeof navigator !== "undefined" && typeof (navigator as unknown as { gpu?: unknown }).gpu !== "undefined";
    if (canWebGpu || ortOverride) {
      try {
        this.session = await this.ort.InferenceSession.create(onnxSource, {
          executionProviders: ["webgpu"],
        });
        this.providerUsed = "webgpu";
        return;
      } catch {
        // Cleanly fall through to WASM
      }
    }
    this.session = await this.ort.InferenceSession.create(onnxSource, {
      executionProviders: ["wasm"],
    });
    this.providerUsed = "wasm";
  }

  async detectFromRgba(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    confOverride?: number,
  ): Promise<{ objects: SpatialObject[]; latencyMs: number; provider: "webgpu" | "wasm" }> {
    if (!this.session || !this.ort) {
      return { objects: [], latencyMs: 0, provider: this.providerUsed };
    }
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const side = Math.max(64, this.meta.inputSize || 640);
    const lb = computeLetterboxMeta(width, height, side);
    const plane = side * side;
    const tensorData = new Float32Array(3 * plane);
    tensorData.fill(114 / 255);

    const newW = Math.max(1, Math.round(width * lb.scale));
    const newH = Math.max(1, Math.round(height * lb.scale));
    for (let dy = 0; dy < newH; dy++) {
      const sy = Math.min(height - 1, Math.floor(dy / lb.scale));
      const ty = lb.padY + dy;
      for (let dx = 0; dx < newW; dx++) {
        const sx = Math.min(width - 1, Math.floor(dx / lb.scale));
        const tx = lb.padX + dx;
        const srcIdx = (sy * width + sx) * 4;
        const dstIdx = ty * side + tx;
        tensorData[dstIdx] = rgba[srcIdx] / 255;
        tensorData[plane + dstIdx] = rgba[srcIdx + 1] / 255;
        tensorData[2 * plane + dstIdx] = rgba[srcIdx + 2] / 255;
      }
    }

    const inputName = this.session.inputNames[0] ?? "images";
    const inputTensor = new this.ort.Tensor("float32", tensorData, [1, 3, side, side]);
    const rawMap = await this.session.run({ [inputName]: inputTensor });
    const rawList: RawDetectorOutputTensor[] = this.session.outputNames.map((name) => {
      const entry = rawMap[name] as { data: ArrayLike<number>; dims?: readonly number[] } | undefined;
      return {
        data: entry?.data ?? [],
        dims: entry?.dims ?? [1, 0, 6],
      };
    });

    const objects = decodeCustomDetectorOutputs(rawList, {
      outputFormat: this.meta.outputFormat,
      classes: this.meta.classes,
      letterbox: lb,
      confThreshold: confOverride ?? this.meta.confThreshold ?? 0.25,
      iouThreshold: this.meta.iouThreshold ?? 0.45,
      engineId: this.meta.id,
    });
    const dtMs =
      Math.round(((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0) * 100) / 100;
    return { objects, latencyMs: dtMs, provider: this.providerUsed };
  }

  async detectFromVideoOrCanvas(
    source: HTMLVideoElement | HTMLCanvasElement,
    confOverride?: number,
    opts?: { mirrorX?: boolean },
  ): Promise<{ objects: SpatialObject[]; latencyMs: number; provider: "webgpu" | "wasm" }> {
    if (!this.session || !this.ort) {
      return { objects: [], latencyMs: 0, provider: this.providerUsed };
    }
    const w = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
    const h = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
    if (w <= 0 || h <= 0) {
      return { objects: [], latencyMs: 0, provider: this.providerUsed };
    }
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const side = Math.max(64, this.meta.inputSize || 640);
    const lb = computeLetterboxMeta(w, h, side);
    const newW = Math.max(1, Math.round(w * lb.scale));
    const newH = Math.max(1, Math.round(h * lb.scale));

    // Letterbox directly on a compact `side × side` canvas (avoids full-res 1080p getImageData stall)
    if (!this.scratchCanvas) {
      this.scratchCanvas = document.createElement("canvas");
    }
    if (this.scratchCanvas.width !== side || this.scratchCanvas.height !== side) {
      this.scratchCanvas.width = side;
      this.scratchCanvas.height = side;
    }
    const ctx = this.scratchCanvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { objects: [], latencyMs: 0, provider: this.providerUsed };
    ctx.save();
    ctx.fillStyle = "rgb(114,114,114)";
    ctx.fillRect(0, 0, side, side);
    if (opts?.mirrorX) {
      ctx.translate(side, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(source, 0, 0, w, h, lb.padX, lb.padY, newW, newH);
    ctx.restore();

    const imgData = ctx.getImageData(0, 0, side, side).data;
    const plane = side * side;
    const tensorData = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      const si = i * 4;
      tensorData[i] = imgData[si] / 255;
      tensorData[plane + i] = imgData[si + 1] / 255;
      tensorData[2 * plane + i] = imgData[si + 2] / 255;
    }

    const inputName = this.session.inputNames[0] ?? "images";
    const inputTensor = new this.ort.Tensor("float32", tensorData, [1, 3, side, side]);
    const rawMap = await this.session.run({ [inputName]: inputTensor });
    const rawList: RawDetectorOutputTensor[] = this.session.outputNames.map((name) => {
      const entry = rawMap[name] as { data: ArrayLike<number>; dims?: readonly number[] } | undefined;
      return {
        data: entry?.data ?? [],
        dims: entry?.dims ?? [1, 0, 6],
      };
    });

    const objects = decodeCustomDetectorOutputs(rawList, {
      outputFormat: this.meta.outputFormat,
      classes: this.meta.classes,
      letterbox: lb,
      confThreshold: confOverride ?? this.meta.confThreshold ?? 0.25,
      iouThreshold: this.meta.iouThreshold ?? 0.45,
      engineId: this.meta.id,
    });
    const dtMs =
      Math.round(((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0) * 100) / 100;
    return { objects, latencyMs: dtMs, provider: this.providerUsed };
  }

  async dispose(): Promise<void> {
    try {
      await this.session?.release?.();
    } catch {
      // ignore teardown errors
    }
    this.session = null;
    this.scratchCanvas = null;
  }
}
