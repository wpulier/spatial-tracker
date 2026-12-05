/**
 * Standalone Browser ONNX Runner for Gear 1 `custom-temporal:<id>` models.
 *
 * Strictly lazy-imports `onnxruntime-web` ONLY when `load()` is invoked so apps without
 * custom temporal models pay 0 bytes of ONNX runtime overhead. Uses the exact same
 * `src/core/temporal-features.ts` feature extractor (<1e-5 parity with Python).
 */

import {
  extractTemporalFrameFeatures,
  TEMPORAL_FEATURE_DIMS,
  TemporalFeatureRing,
  type TemporalFeatureProfile,
  type TemporalFeatureState,
} from "../../core/temporal-features";
import type { SpatialFrame } from "../../protocol";

export interface CustomTemporalModelMeta {
  id: string;
  name?: string;
  featureProfile: TemporalFeatureProfile;
  windowSize: number;
  classes: string[];
  mean?: number[];
  std?: number[];
  thresholds?: { enter?: number; exit?: number };
}

export interface CustomTemporalInferenceResult {
  modelId: string;
  topClass: string;
  confidence: number;
  probs: Record<string, number>;
  activeEvent: string | null;
  eventSeq: number;
  latencyMs: number;
}

export interface OnnxSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: ArrayLike<number> }>>;
  release?: () => Promise<void> | void;
}

export interface OnnxRuntimeLike {
  InferenceSession: {
    create(
      uriOrBuffer: string | Uint8Array,
      options?: { executionProviders?: string[] },
    ): Promise<OnnxSessionLike>;
  };
  Tensor: new (type: string, data: Float32Array, dims: readonly number[]) => unknown;
}

export class CustomTemporalOnnxBrowserRunner {
  public readonly meta: CustomTemporalModelMeta;
  private readonly ring: TemporalFeatureRing;
  private readonly featState: TemporalFeatureState = {};
  private session: OnnxSessionLike | null = null;
  private ort: OnnxRuntimeLike | null = null;
  private activeEvent: string | null = null;
  private eventSeq = 0;

  constructor(meta: CustomTemporalModelMeta) {
    this.meta = meta;
    const dim = TEMPORAL_FEATURE_DIMS[meta.featureProfile] ?? 76;
    this.ring = new TemporalFeatureRing(dim, Math.max(4, meta.windowSize || 24));
  }

  /**
   * Loads the `<200 KB` ONNX artifact via lazy `onnxruntime-web` (or injected `ortOverride` for tests).
   */
  async load(
    onnxSource: string | Uint8Array,
    ortOverride?: OnnxRuntimeLike,
  ): Promise<void> {
    if (ortOverride) {
      this.ort = ortOverride;
    } else if (!this.ort) {
      const mod = (await import("onnxruntime-web")) as unknown as OnnxRuntimeLike;
      this.ort = mod;
    }
    this.session = await this.ort.InferenceSession.create(onnxSource, {
      executionProviders: ["wasm"],
    });
  }

  isLoaded(): boolean {
    return this.session !== null && this.ort !== null;
  }

  reset(): void {
    this.ring.reset();
    this.featState.prevWrist = undefined;
    this.featState.prevIndex = undefined;
    this.featState.prevPoseWrists = undefined;
    this.featState.prevFaceEuler = undefined;
    this.activeEvent = null;
  }

  async stepFrame(
    frame: Pick<SpatialFrame, "hands" | "pose" | "poses" | "face" | "faces">,
  ): Promise<CustomTemporalInferenceResult | null> {
    if (!this.session || !this.ort) return null;
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();

    const vec = extractTemporalFrameFeatures(frame, this.meta.featureProfile, this.featState);
    this.ring.push(vec);
    const tensorData = this.ring.toChannelFirstTensor(this.meta.mean, this.meta.std);
    const inputName = this.session.inputNames[0] ?? "features";
    const outputName = this.session.outputNames[0] ?? "logits";
    const inputTensor = new this.ort.Tensor("float32", tensorData, [
      1,
      this.ring.dim,
      this.ring.windowSize,
    ]);

    const outputs = await this.session.run({ [inputName]: inputTensor });
    const rawLogits = outputs[outputName]?.data;
    if (!rawLogits || rawLogits.length === 0) return null;

    // Numerically stable softmax
    let maxVal = -Infinity;
    for (let i = 0; i < rawLogits.length; i++) {
      if (rawLogits[i] > maxVal) maxVal = rawLogits[i];
    }
    const exps = new Float32Array(rawLogits.length);
    let sumExp = 0;
    for (let i = 0; i < rawLogits.length; i++) {
      const e = Math.exp(rawLogits[i] - maxVal);
      exps[i] = e;
      sumExp += e;
    }

    let topIdx = 0;
    let topProb = -1;
    const probs: Record<string, number> = {};
    for (let i = 0; i < exps.length; i++) {
      const p = sumExp > 0 ? exps[i] / sumExp : 0;
      const cls = this.meta.classes[i] ?? String(i);
      probs[cls] = Math.round(p * 10000) / 10000;
      if (p > topProb) {
        topProb = p;
        topIdx = i;
      }
    }

    const topClass = this.meta.classes[topIdx] ?? String(topIdx);
    const enterThr = this.meta.thresholds?.enter ?? 0.65;
    const exitThr = this.meta.thresholds?.exit ?? 0.4;

    if (this.activeEvent === null) {
      if (topClass !== "idle" && topProb >= enterThr) {
        this.activeEvent = topClass;
        this.eventSeq += 1;
      }
    } else {
      const curProb = probs[this.activeEvent] ?? 0;
      if (curProb < exitThr) {
        if (topClass !== "idle" && topClass !== this.activeEvent && topProb >= enterThr) {
          this.activeEvent = topClass;
          this.eventSeq += 1;
        } else {
          this.activeEvent = null;
        }
      }
    }

    const dtMs =
      Math.round(((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0) * 100) /
      100;

    return {
      modelId: this.meta.id,
      topClass,
      confidence: Math.round(topProb * 10000) / 10000,
      probs,
      activeEvent: this.activeEvent,
      eventSeq: this.eventSeq,
      latencyMs: dtMs,
    };
  }

  async dispose(): Promise<void> {
    try {
      await this.session?.release?.();
    } catch {
      // ignore teardown errors
    }
    this.session = null;
  }
}
