import {
  BROWSER_ENGINE_CATALOG,
  type SpatialOpticsState,
} from "../../protocol";
import type {
  BrowserEnginePlugin,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginContext,
} from "../../core/plugin-types";

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:canvas-light-probe")!;

/**
 * Pure-TS <1ms spherical room illumination vector, Kelvin white-balance,
 * Laplacian focus sharpness, and haze/lens-smudge estimator on 160x90 RGBA.
 */
export function analyzeRgbaLightProbe(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  mirrorX = true,
  engineId = DESCRIPTOR.id,
): SpatialOpticsState {
  const n = w * h;
  const luma = new Float32Array(n);
  let sumR = 0;
  let sumB = 0;
  let sumL = 0;
  let weightedX = 0;
  let weightedY = 0;
  let weightTotal = 0;
  let minL = 255;
  let maxL = 0;

  for (let y = 0; y < h; y++) {
    const ny = 1 - (y / Math.max(1, h - 1)) * 2; // +1 top, -1 bottom
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      luma[y * w + x] = l;
      sumR += r;
      sumB += b;
      sumL += l;
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;

      // Emphasize highlights (l^2) so bright windows/lamps pull the light vector cleanly
      const hl = (l / 255) * (l / 255);
      const rawNx = (x / Math.max(1, w - 1)) * 2 - 1;
      const nx = mirrorX ? -rawNx : rawNx;
      weightedX += nx * hl;
      weightedY += ny * hl;
      weightTotal += hl;
    }
  }

  const lxRaw = weightTotal > 1e-4 ? (weightedX / weightTotal) * 1.8 : 0;
  const lyRaw = weightTotal > 1e-4 ? (weightedY / weightTotal) * 1.8 : 0.35;
  const lzRaw = 0.85;
  const mag = Math.hypot(lxRaw, lyRaw, lzRaw) || 1;

  // Correlated Color Temperature approximation from mean R/B balance
  const meanR = sumR / Math.max(1, n);
  const meanB = Math.max(1, sumB / Math.max(1, n));
  const rbRatio = meanR / meanB;
  // rbRatio ~ 1.0 -> 5600K daylight; > 1.3 -> warm tungsten 3200K; < 0.8 -> cool shade 7600K
  const kelvin = Math.round(Math.max(2500, Math.min(9000, 5600 / Math.pow(Math.max(0.55, Math.min(2.2, rbRatio)), 1.15))));

  // 4-neighbor Laplacian variance for sharpness
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const c = y * w + x;
      const lap = 4 * luma[c] - luma[c - 1] - luma[c + 1] - luma[c - w] - luma[c + w];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount += 1;
    }
  }
  const lapMean = lapSum / Math.max(1, lapCount);
  const lapVar = Math.max(0, lapSqSum / Math.max(1, lapCount) - lapMean * lapMean);
  const sharpness = Number(Math.max(0, Math.min(1, Math.sqrt(lapVar) / 32)).toFixed(2));

  // Haze / lens smudge proxy: elevated floor brightness + low local dynamic range + soft Laplacian
  const contrastSpan = Math.max(0, maxL - minL) / 255;
  const meanLNorm = sumL / Math.max(1, n) / 255;
  const smudgeRaw =
    (1 - sharpness) * 0.55 +
    Math.max(0, 1 - contrastSpan * 1.35) * 0.3 +
    Math.max(0, meanLNorm > 0.35 ? (minL / 255) * 0.7 : 0) * 0.15;
  const smudgeScore = Number(Math.max(0, Math.min(1, smudgeRaw)).toFixed(2));

  return {
    lightDir: {
      x: Number((lxRaw / mag).toFixed(3)),
      y: Number((lyRaw / mag).toFixed(3)),
      z: Number((lzRaw / mag).toFixed(3)),
    },
    kelvin,
    sharpness,
    smudgeScore,
    aestheticsScore: null,
    engineId,
  };
}

export class CanvasLightProbePlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "optics" as const;
  readonly needsRgba = true;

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
    const optics = analyzeRgbaLightProbe(rgba, 160, 90, input.calibration.mirrorX, this.descriptor.id);
    const dt = performance.now() - t0;
    ctx.setStatus(
      this.descriptor.id,
      "active",
      `Live · ${optics.kelvin}K · Sharp ${Math.round(optics.sharpness * 100)}% (${dt.toFixed(1)}ms)`,
      dt,
    );

    return {
      optics,
      activeEngines: { optics: this.descriptor.id },
      timingsMs: { [this.descriptor.id]: Number(dt.toFixed(2)) },
      routingStatus: {
        optics: {
          requestedModelId: this.descriptor.id,
          actualModelId: this.descriptor.id,
          runtimeTag: this.descriptor.runtimeTag ?? "TS CPU",
          state: "live",
          epoch: 0,
          latencyMs: Number(dt.toFixed(2)),
          framesFromModel: 1,
          signature: this.descriptor.signature,
          detectionsCount: 1,
          appliedParams: { kelvin: optics.kelvin, sharpness: optics.sharpness },
        },
      },
    };
  }

  dispose(): void {
    // stateless
  }
}
