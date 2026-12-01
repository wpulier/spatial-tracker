import {
  BROWSER_ENGINE_CATALOG,
  type SpatialPointTrackState,
  type Vec2,
} from "../../protocol";
import type {
  BrowserEnginePlugin,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginContext,
} from "../../core/plugin-types";

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:point-track-ncc")!;

/**
 * Pure-TS Zero-Download Normalized Cross-Correlation (NCC) Click-to-Track Template Tracker.
 * Operates on 160x90 grayscale frames in <1.5ms with a 24-point smooth motion trail.
 */
export class NccTemplateTracker {
  private readonly patchR = 7; // 15x15 template
  private readonly patchSize = 15;
  private template: Float32Array | null = null;
  private curX = 0; // raw pixel coords in [0..w-1]
  private curY = 0; // raw pixel coords in [0..h-1]
  private seedNorm: Vec2 | null = null;
  private trail: Vec2[] = [];
  private active = false;
  private confidence = 0;

  reset(): void {
    this.template = null;
    this.seedNorm = null;
    this.trail = [];
    this.active = false;
    this.confidence = 0;
  }

  private extractLuma(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
    const out = new Float32Array(w * h);
    for (let i = 0, p = 0; i < out.length; i++, p += 4) {
      out[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    }
    return out;
  }

  private samplePatch(luma: Float32Array, w: number, h: number, cx: number, cy: number): Float32Array {
    const r = this.patchR;
    const sz = this.patchSize;
    const patch = new Float32Array(sz * sz);
    let mean = 0;
    for (let dy = -r; dy <= r; dy++) {
      const py = Math.max(0, Math.min(h - 1, cy + dy));
      for (let dx = -r; dx <= r; dx++) {
        const px = Math.max(0, Math.min(w - 1, cx + dx));
        const v = luma[py * w + px];
        patch[(dy + r) * sz + (dx + r)] = v;
        mean += v;
      }
    }
    mean /= patch.length;
    let normSq = 0;
    for (let i = 0; i < patch.length; i++) {
      patch[i] -= mean;
      normSq += patch[i] * patch[i];
    }
    const inv = normSq > 1e-4 ? 1 / Math.sqrt(normSq) : 0;
    for (let i = 0; i < patch.length; i++) patch[i] *= inv;
    return patch;
  }

  seed(rgba: Uint8ClampedArray, w: number, h: number, normX: number, normY: number, mirrorX: boolean): SpatialPointTrackState {
    const luma = this.extractLuma(rgba, w, h);
    const rawNormX = mirrorX ? 1 - normX : normX;
    this.curX = Math.max(this.patchR, Math.min(w - 1 - this.patchR, Math.round(rawNormX * (w - 1))));
    this.curY = Math.max(this.patchR, Math.min(h - 1 - this.patchR, Math.round(normY * (h - 1))));
    this.template = this.samplePatch(luma, w, h, this.curX, this.curY);
    this.seedNorm = { x: normX, y: normY };
    this.trail = [{ x: normX, y: normY }];
    this.active = true;
    this.confidence = 1.0;
    return this.buildState(w, h, mirrorX);
  }

  step(rgba: Uint8ClampedArray, w: number, h: number, mirrorX: boolean): SpatialPointTrackState {
    if (!this.template) {
      return {
        active: false,
        seedPoint: this.seedNorm,
        bbox: null,
        confidence: 0,
        trail: [],
        engineId: DESCRIPTOR.id,
      };
    }

    const luma = this.extractLuma(rgba, w, h);
    const r = this.patchR;
    const sz = this.patchSize;
    const searchR = 16;

    // Coarse 2px stride search followed by 1px local refinement
    let bestX = this.curX;
    let bestY = this.curY;
    let bestScore = -2;

    const evalAt = (cx: number, cy: number): number => {
      if (cx < r || cy < r || cx >= w - r || cy >= h - r) return -2;
      let sum = 0;
      let sq = 0;
      let dot = 0;
      const tpl = this.template!;
      let k = 0;
      for (let dy = -r; dy <= r; dy++) {
        const row = (cy + dy) * w;
        for (let dx = -r; dx <= r; dx++) {
          const v = luma[row + (cx + dx)];
          sum += v;
          sq += v * v;
          dot += v * tpl[k++];
        }
      }
      const n = sz * sz;
      const mean = sum / n;
      const variance = Math.max(0, sq - n * mean * mean);
      if (variance < 1e-3) return 0;
      // Since tpl is already zero-mean unit-norm, dot(v - mean, tpl) == dot(v, tpl)
      return dot / Math.sqrt(variance);
    };

    for (let dy = -searchR; dy <= searchR; dy += 2) {
      for (let dx = -searchR; dx <= searchR; dx += 2) {
        const sc = evalAt(this.curX + dx, this.curY + dy);
        if (sc > bestScore) {
          bestScore = sc;
          bestX = this.curX + dx;
          bestY = this.curY + dy;
        }
      }
    }

    const refCx = bestX;
    const refCy = bestY;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const sc = evalAt(refCx + dx, refCy + dy);
        if (sc > bestScore) {
          bestScore = sc;
          bestX = refCx + dx;
          bestY = refCy + dy;
        }
      }
    }

    const conf = Math.max(0, Math.min(1, bestScore));
    this.confidence = Number(conf.toFixed(2));
    if (conf >= 0.42) {
      this.curX = bestX;
      this.curY = bestY;
      this.active = true;
      // Slow adaptive template update under strong lock so lighting changes don't break lock
      if (conf >= 0.78) {
        const fresh = this.samplePatch(luma, w, h, bestX, bestY);
        let normSq = 0;
        for (let i = 0; i < this.template.length; i++) {
          this.template[i] = this.template[i] * 0.92 + fresh[i] * 0.08;
          normSq += this.template[i] * this.template[i];
        }
        const inv = normSq > 1e-4 ? 1 / Math.sqrt(normSq) : 1;
        for (let i = 0; i < this.template.length; i++) this.template[i] *= inv;
      }
      const normX = mirrorX ? 1 - this.curX / (w - 1) : this.curX / (w - 1);
      const normY = this.curY / (h - 1);
      this.trail.push({ x: Number(normX.toFixed(4)), y: Number(normY.toFixed(4)) });
      if (this.trail.length > 24) this.trail.shift();
    } else {
      this.active = false;
    }

    return this.buildState(w, h, mirrorX);
  }

  private buildState(w: number, h: number, mirrorX: boolean): SpatialPointTrackState {
    const rawNx = this.curX / Math.max(1, w - 1);
    const nx = mirrorX ? 1 - rawNx : rawNx;
    const ny = this.curY / Math.max(1, h - 1);
    const bw = (this.patchSize * 1.4) / w;
    const bh = (this.patchSize * 1.4) / h;
    return {
      active: this.active,
      seedPoint: this.seedNorm,
      bbox: {
        x: Math.max(0, Math.min(1 - bw, nx - bw * 0.5)),
        y: Math.max(0, Math.min(1 - bh, ny - bh * 0.5)),
        w: bw,
        h: bh,
        score: this.confidence,
      },
      confidence: this.confidence,
      trail: [...this.trail],
      points: [{ id: "pin-1", x: nx, y: ny, visible: this.active }],
      engineId: DESCRIPTOR.id,
    };
  }
}

export class PointTrackNccPlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "pointTrack" as const;
  readonly needsRgba = true;

  private tracker = new NccTemplateTracker();
  private lastSeedKey = "";

  isLoaded(): boolean {
    return true;
  }

  isWarming(): boolean {
    return false;
  }

  runFrame(input: BrowserFrameInput, ctx: BrowserPluginContext): BrowserFramePatch | null {
    const rgba = input.rgba160;
    if (!rgba || rgba.length < 160 * 90 * 4) return null;

    const t0 = performance.now();
    const seed = input.calibration.trackSeedPoint ?? null;
    const seedKey = seed ? `${seed.x.toFixed(4)},${seed.y.toFixed(4)}` : "";

    let state: SpatialPointTrackState;
    if (!seed) {
      if (this.lastSeedKey) {
        this.tracker.reset();
        this.lastSeedKey = "";
      }
      state = {
        active: false,
        seedPoint: null,
        bbox: null,
        confidence: 0,
        trail: [],
        engineId: this.descriptor.id,
      };
    } else if (seedKey !== this.lastSeedKey) {
      this.lastSeedKey = seedKey;
      state = this.tracker.seed(rgba, 160, 90, seed.x, seed.y, input.calibration.mirrorX);
    } else {
      state = this.tracker.step(rgba, 160, 90, input.calibration.mirrorX);
    }

    const dt = performance.now() - t0;
    ctx.setStatus(
      this.descriptor.id,
      "active",
      state.active
        ? `Locked · ${Math.round(state.confidence * 100)}% (${dt.toFixed(1)}ms)`
        : "Ready · Click video to pin",
      dt,
    );

    return {
      pointTrack: state,
      activeEngines: { pointTrack: this.descriptor.id },
      timingsMs: { [this.descriptor.id]: Number(dt.toFixed(2)) },
      routingStatus: {
        pointTrack: {
          requestedModelId: this.descriptor.id,
          actualModelId: this.descriptor.id,
          runtimeTag: this.descriptor.runtimeTag ?? "TS CPU",
          state: "live",
          epoch: 0,
          latencyMs: Number(dt.toFixed(2)),
          framesFromModel: 1,
          signature: this.descriptor.signature,
          detectionsCount: state.active ? 1 : 0,
          appliedParams: seed ? { seedX: Number(seed.x.toFixed(3)), seedY: Number(seed.y.toFixed(3)) } : {},
        },
      },
    };
  }

  flush(): void {
    this.tracker.reset();
    this.lastSeedKey = "";
  }

  dispose(): void {
    this.flush();
  }
}
