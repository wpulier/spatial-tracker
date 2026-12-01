import {
  BROWSER_ENGINE_CATALOG,
  type NormBBox,
  type SpatialBiometricsState,
} from "../../protocol";
import type {
  BrowserEnginePlugin,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginContext,
} from "../../core/plugin-types";

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:rppg-pos-chrom")!;

export interface RgbPulseSample {
  tMs: number;
  r: number;
  g: number;
  b: number;
}

export interface RppgAnalysisResult {
  bpm: number | null;
  hrvMs: number | null;
  breathingRpm: number | null;
  snr: number;
  waveform: number[];
  ready: boolean;
}

/**
 * Pure-TS Plane-Orthogonal-to-Skin (POS) + CHROM contactless rPPG estimator.
 *
 * Accepts timestamped forehead/cheek RGB means (6..10s window), linearly resamples
 * onto a uniform 30 Hz grid, projects orthogonal to specular skin illumination
 * changes, and runs a fine-resolution DFT over 0.75..3.2 Hz (45..192 BPM) plus
 * a respiratory band DFT over 0.16..0.42 Hz (10..25 RPM).
 */
export function extractRppgFromSamples(samples: readonly RgbPulseSample[]): RppgAnalysisResult {
  if (samples.length < 24) {
    return { bpm: null, hrvMs: null, breathingRpm: null, snr: 0, waveform: [], ready: false };
  }
  const tStart = samples[0].tMs;
  const tEnd = samples[samples.length - 1].tMs;
  const spanSec = (tEnd - tStart) / 1000;
  if (spanSec < 1.5) {
    return { bpm: null, hrvMs: null, breathingRpm: null, snr: 0, waveform: [], ready: false };
  }

  // Resample onto uniform fs = 30 Hz grid
  const fs = 30;
  const n = Math.min(300, Math.max(45, Math.floor(spanSec * fs)));
  const rArr = new Float64Array(n);
  const gArr = new Float64Array(n);
  const bArr = new Float64Array(n);

  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = tStart + (i / (n - 1)) * (tEnd - tStart);
    while (j + 1 < samples.length - 1 && samples[j + 1].tMs < t) j++;
    const a = samples[j];
    const b = samples[Math.min(samples.length - 1, j + 1)];
    const dt = Math.max(1e-3, b.tMs - a.tMs);
    const frac = Math.max(0, Math.min(1, (t - a.tMs) / dt));
    rArr[i] = a.r + (b.r - a.r) * frac;
    gArr[i] = a.g + (b.g - a.g) * frac;
    bArr[i] = a.b + (b.b - a.b) * frac;
  }

  let meanR = 0;
  let meanG = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanR += rArr[i];
    meanG += gArr[i];
    meanB += bArr[i];
  }
  meanR = Math.max(1e-3, meanR / n);
  meanG = Math.max(1e-3, meanG / n);
  meanB = Math.max(1e-3, meanB / n);

  // POS projection: S1 = Gn - Bn, S2 = Gn + Bn - 2*Rn
  const s1 = new Float64Array(n);
  const s2 = new Float64Array(n);
  let meanS1 = 0;
  let meanS2 = 0;
  for (let i = 0; i < n; i++) {
    const rn = rArr[i] / meanR - 1;
    const gn = gArr[i] / meanG - 1;
    const bn = bArr[i] / meanB - 1;
    s1[i] = gn - bn;
    s2[i] = gn + bn - 2 * rn;
    meanS1 += s1[i];
    meanS2 += s2[i];
  }
  meanS1 /= n;
  meanS2 /= n;

  let varS1 = 0;
  let varS2 = 0;
  for (let i = 0; i < n; i++) {
    s1[i] -= meanS1;
    s2[i] -= meanS2;
    varS1 += s1[i] * s1[i];
    varS2 += s2[i] * s2[i];
  }
  const stdS1 = Math.sqrt(varS1 / n);
  const stdS2 = Math.sqrt(varS2 / n);
  const alpha = stdS2 > 1e-6 ? stdS1 / stdS2 : 0;

  // Combine + linear detrend to remove slow lighting drift
  const pulse = new Float64Array(n);
  let pMean = 0;
  for (let i = 0; i < n; i++) {
    pulse[i] = s1[i] + alpha * s2[i];
    pMean += pulse[i];
  }
  pMean /= n;
  let slopeNum = 0;
  let slopeDen = 0;
  const mid = (n - 1) * 0.5;
  for (let i = 0; i < n; i++) {
    const dx = i - mid;
    slopeNum += dx * (pulse[i] - pMean);
    slopeDen += dx * dx;
  }
  const slope = slopeDen > 0 ? slopeNum / slopeDen : 0;
  let minP = Infinity;
  let maxP = -Infinity;
  for (let i = 0; i < n; i++) {
    pulse[i] = pulse[i] - pMean - slope * (i - mid);
    if (pulse[i] < minP) minP = pulse[i];
    if (pulse[i] > maxP) maxP = pulse[i];
  }

  // Normalized 64-pt display waveform from the most recent ~3 seconds
  const waveCount = Math.min(64, n);
  const waveStart = n - waveCount;
  const pRange = Math.max(1e-6, maxP - minP);
  const waveform: number[] = [];
  for (let i = waveStart; i < n; i++) {
    waveform.push(Number(((pulse[i] - minP) / pRange).toFixed(3)));
  }

  if (spanSec < 4.0) {
    return { bpm: null, hrvMs: null, breathingRpm: null, snr: 0, waveform, ready: false };
  }

  // Hanning-windowed fine DFT across 45..192 BPM (0.75..3.2 Hz in 0.025 Hz steps)
  const freqs: number[] = [];
  const powers: number[] = [];
  for (let hz = 0.75; hz <= 3.201; hz += 0.025) {
    let re = 0;
    let im = 0;
    const wFreq = (2 * Math.PI * hz) / fs;
    for (let i = 0; i < n; i++) {
      const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      const v = pulse[i] * win;
      re += v * Math.cos(wFreq * i);
      im -= v * Math.sin(wFreq * i);
    }
    freqs.push(hz);
    powers.push(re * re + im * im);
  }

  let peakIdx = 0;
  let peakPow = -1;
  for (let i = 0; i < powers.length; i++) {
    if (powers[i] > peakPow) {
      peakPow = powers[i];
      peakIdx = i;
    }
  }
  const sortedPowers = [...powers].sort((a, b) => a - b);
  const medianPow = Math.max(1e-12, sortedPowers[Math.floor(sortedPowers.length * 0.5)]);
  const snr = Number(Math.min(25, peakPow / medianPow).toFixed(2));
  const bpm = Number((freqs[peakIdx] * 60).toFixed(1));

  // Estimate HRV (RMSSD) from local peaks in the smoothed pulse waveform
  const smooth = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = pulse[Math.max(0, i - 1)];
    const b = pulse[i];
    const c = pulse[Math.min(n - 1, i + 1)];
    smooth[i] = (a + 2 * b + c) * 0.25;
  }
  const minPeakDist = Math.max(8, Math.round((fs * 60) / Math.min(200, bpm * 1.35)));
  const peakIdxList: number[] = [];
  for (let i = 2; i < n - 2; i++) {
    if (smooth[i] > smooth[i - 1] && smooth[i] >= smooth[i + 1] && smooth[i] > 0) {
      const last = peakIdxList[peakIdxList.length - 1];
      if (last === undefined || i - last >= minPeakDist) {
        peakIdxList.push(i);
      } else if (smooth[i] > smooth[last]) {
        peakIdxList[peakIdxList.length - 1] = i;
      }
    }
  }
  let hrvMs: number | null = null;
  if (peakIdxList.length >= 4) {
    const ibis: number[] = [];
    for (let i = 1; i < peakIdxList.length; i++) {
      const ms = ((peakIdxList[i] - peakIdxList[i - 1]) / fs) * 1000;
      if (ms >= 320 && ms <= 1400) ibis.push(ms);
    }
    if (ibis.length >= 3) {
      let sqDiff = 0;
      for (let i = 1; i < ibis.length; i++) {
        const d = ibis[i] - ibis[i - 1];
        sqDiff += d * d;
      }
      hrvMs = Number(Math.min(180, Math.sqrt(sqDiff / (ibis.length - 1))).toFixed(1));
    }
  }

  // Estimate respiratory rate from green channel low-frequency envelope (0.16..0.42 Hz)
  let breathingRpm: number | null = null;
  if (spanSec >= 6.0) {
    let bestRespHz = 0.24;
    let bestRespPow = -1;
    for (let hz = 0.16; hz <= 0.421; hz += 0.015) {
      let re = 0;
      let im = 0;
      const wFreq = (2 * Math.PI * hz) / fs;
      for (let i = 0; i < n; i++) {
        const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
        const v = (gArr[i] - meanG) * win;
        re += v * Math.cos(wFreq * i);
        im -= v * Math.sin(wFreq * i);
      }
      const p = re * re + im * im;
      if (p > bestRespPow) {
        bestRespPow = p;
        bestRespHz = hz;
      }
    }
    breathingRpm = Number((bestRespHz * 60).toFixed(1));
  }

  return {
    bpm,
    hrvMs,
    breathingRpm,
    snr,
    waveform,
    ready: snr >= 1.8 && bpm >= 45 && bpm <= 190,
  };
}

export class RppgBiometricsPlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "biometrics" as const;
  readonly needsRgba = true;

  private samples: RgbPulseSample[] = [];
  private smoothBpm: number | null = null;
  private lastComputeMs = 0;
  private cached: SpatialBiometricsState | null = null;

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
    const w = 160;
    const h = 90;
    const face = input.faceSoFar ?? input.facesSoFar?.[0] ?? null;

    // Forehead ROI box in normalized coordinates
    const roiBox: NormBBox = face?.bbox
      ? {
          x: Math.max(0.02, face.bbox.x + face.bbox.w * 0.24),
          y: Math.max(0.02, face.bbox.y + face.bbox.h * 0.08),
          w: Math.min(0.6, face.bbox.w * 0.52),
          h: Math.min(0.4, face.bbox.h * 0.24),
        }
      : { x: 0.41, y: 0.24, w: 0.18, h: 0.14 };

    // Convert normalized ROI (mirror-aware) to raw RGBA pixel coords
    const rawX0 = input.calibration.mirrorX ? 1 - (roiBox.x + roiBox.w) : roiBox.x;
    const px0 = Math.max(0, Math.min(w - 2, Math.floor(rawX0 * w)));
    const py0 = Math.max(0, Math.min(h - 2, Math.floor(roiBox.y * h)));
    const px1 = Math.max(px0 + 1, Math.min(w, Math.ceil((rawX0 + roiBox.w) * w)));
    const py1 = Math.max(py0 + 1, Math.min(h, Math.ceil((roiBox.y + roiBox.h) * h)));

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let count = 0;
    for (let y = py0; y < py1; y++) {
      for (let x = px0; x < px1; x++) {
        const idx = (y * w + x) * 4;
        sumR += rgba[idx];
        sumG += rgba[idx + 1];
        sumB += rgba[idx + 2];
        count += 1;
      }
    }
    if (count > 0) {
      this.samples.push({
        tMs: input.timestampMs,
        r: sumR / count,
        g: sumG / count,
        b: sumB / count,
      });
      // Keep rolling 9-second window
      const cutoff = input.timestampMs - 9000;
      while (this.samples.length > 0 && this.samples[0].tMs < cutoff) {
        this.samples.shift();
      }
    }

    if (!this.cached || input.timestampMs - this.lastComputeMs >= 200) {
      this.lastComputeMs = input.timestampMs;
      const res = extractRppgFromSamples(this.samples);
      if (res.bpm !== null && res.ready) {
        this.smoothBpm =
          this.smoothBpm === null
            ? res.bpm
            : Number((this.smoothBpm * 0.78 + res.bpm * 0.22).toFixed(1));
      }
      this.cached = {
        bpm: this.smoothBpm ?? res.bpm,
        hrvMs: res.hrvMs,
        breathingRpm: res.breathingRpm,
        snr: res.snr,
        waveform: res.waveform,
        roiBox,
        ready: res.ready,
        engineId: this.descriptor.id,
      };
    } else if (this.cached) {
      this.cached = { ...this.cached, roiBox };
    }

    const dt = performance.now() - t0;
    ctx.setStatus(
      this.descriptor.id,
      "active",
      this.cached.ready && this.cached.bpm
        ? `Live · ${Math.round(this.cached.bpm)} BPM (${dt.toFixed(1)}ms)`
        : `Calibrating · ${this.samples.length} samples`,
      dt,
    );

    return {
      biometrics: this.cached,
      activeEngines: { biometrics: this.descriptor.id },
      timingsMs: { [this.descriptor.id]: Number(dt.toFixed(2)) },
      routingStatus: {
        biometrics: {
          requestedModelId: this.descriptor.id,
          actualModelId: this.descriptor.id,
          runtimeTag: this.descriptor.runtimeTag ?? "TS DSP",
          state: "live",
          epoch: 0,
          latencyMs: Number(dt.toFixed(2)),
          framesFromModel: 1,
          signature: this.descriptor.signature,
          detectionsCount: this.cached.ready ? 1 : 0,
          appliedParams: { windowSec: 9, samples: this.samples.length, snr: this.cached.snr },
        },
      },
    };
  }

  flush(): void {
    this.samples = [];
    this.smoothBpm = null;
    this.cached = null;
    this.lastComputeMs = 0;
  }

  dispose(): void {
    this.flush();
  }
}
