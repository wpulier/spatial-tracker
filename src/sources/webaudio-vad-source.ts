import type {
  AcousticTriggerKind,
  SpatialAcousticState,
  SpatialAcousticTrigger,
  SpatialAudioState,
  SpatialFace,
} from "../protocol";

/**
 * Linearly resamples a float PCM buffer (e.g. 2048 samples @ 48kHz) down to a 512-sample
 * 16kHz window matching Silero VAD v5's native input contract (`[1, 512]` float32 @ 16kHz).
 */
export function resampleTo16kPcm512(
  input: ArrayLike<number>,
  inputSampleRate: number,
  targetSamples = 512,
  targetRate = 16000,
): number[] {
  const n = input.length;
  if (n === 0) return new Array<number>(targetSamples).fill(0);
  const srcRate = Number.isFinite(inputSampleRate) && inputSampleRate > 0 ? inputSampleRate : targetRate;
  const ratio = srcRate / targetRate;
  const maxSpan = Math.min(n, Math.ceil(targetSamples * ratio));
  const startOffset = Math.max(0, n - maxSpan);
  const out = new Array<number>(targetSamples);
  for (let i = 0; i < targetSamples; i++) {
    const srcPos = startOffset + i * ratio;
    const idx0 = Math.min(n - 1, Math.floor(srcPos));
    const idx1 = Math.min(n - 1, idx0 + 1);
    const frac = srcPos - idx0;
    const v = input[idx0] * (1 - frac) + input[idx1] * frac;
    out[i] = Math.round(Math.max(-1, Math.min(1, v)) * 10000) / 10000;
  }
  return out;
}

/**
 * Computes normalized RMS dB (-70..0 dB) from a time-domain float PCM buffer (-1..1).
 */
export function computeRmsDbFromSamples(samples: ArrayLike<number>): number {
  const n = samples.length;
  if (n === 0) return -70;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / n);
  if (rms <= 1e-4) return -70;
  return Number(Math.max(-70, Math.min(0, 20 * Math.log10(rms))).toFixed(1));
}

/**
 * Fuses live microphone speech activity (`vadActive` + `rmsDb`) with multi-face
 * `jawOpen` / mouth blendshapes to score which tracked person (`S1`, `S2`, ...) is
 * actively speaking (Audio-Visual Active Speaker Detection / Lip-Sync!).
 */
export function scoreActiveSpeakersFromAudioAndFaces(params: {
  rmsDb: number;
  vadActive: boolean;
  faces: readonly SpatialFace[];
  engineId?: string;
}): SpatialAudioState {
  const { rmsDb, vadActive, faces, engineId = "browser:webaudio-vad" } = params;
  const speakerScores: Record<string, number> = {};
  let bestId: string | null = null;
  let bestScore = 0;

  // Map RMS energy (-44 dB .. -14 dB) -> 0..1 vocal energy factor
  const voiceEnergy = Math.max(0, Math.min(1, (rmsDb + 44) / 30));

  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const key = f.subjectTrackId || f.id || `S${i + 1}`;
    const bs = f.blendshapes ?? {};
    const jaw = bs.jawOpen ?? 0;
    const lipActivity = Math.max(
      jaw,
      ((bs.mouthFunnel ?? 0) + (bs.mouthPucker ?? 0) + (bs.mouthStretchLeft ?? 0) + (bs.mouthStretchRight ?? 0)) * 0.45,
    );
    // When mic hears voice AND lips are moving, score surges cleanly; if only 1 face is in frame during speech, attribute moderately
    let score = 0;
    if (vadActive) {
      if (faces.length === 1) {
        score = Math.min(1, voiceEnergy * 0.65 + Math.min(1, lipActivity * 2.4) * 0.35);
      } else {
        score = Math.min(1, voiceEnergy * 0.25 + Math.min(1, lipActivity * 3.1) * 0.75);
      }
    } else {
      score = Math.min(0.25, lipActivity * 0.25);
    }
    const rounded = Number(score.toFixed(2));
    speakerScores[key] = rounded;
    if (vadActive && rounded > bestScore && rounded >= 0.42) {
      bestScore = rounded;
      bestId = key;
    }
  }

  return {
    vadActive,
    rmsDb: Number(rmsDb.toFixed(1)),
    activeSpeakerTrackId: bestId,
    speakerScores,
    engineId,
  };
}

/**
 * Spectral transient classifier for Finger Snap, Hand Clap, and Desk Knock.
 *
 * Uses time-domain crest factor (peak / RMS) + 3-band spectral energy ratios:
 *  - Low band (100–750 Hz): dominant on woody Desk Knocks
 *  - Mid band (750–2400 Hz): strong on Claps & Speech
 *  - High band (2400–7500 Hz): dominant & razor-sharp on Finger Snaps
 *
 * Rejects sustained speech by requiring sharp impulsive crest factor AND spectral flux
 * rise relative to the rolling baseline energy.
 */
export function classifyAcousticTransient(params: {
  timeDomain: ArrayLike<number>;
  freqDb?: ArrayLike<number>;
  sampleRate: number;
  prevRmsDb?: number;
}): { kind: AcousticTriggerKind; score: number } | null {
  const { timeDomain, freqDb, sampleRate, prevRmsDb = -58 } = params;
  const n = timeDomain.length;
  if (n < 64) return null;

  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(timeDomain[i]);
    if (a > peak) peak = a;
    sumSq += a * a;
  }
  const rms = Math.sqrt(sumSq / n);
  if (rms < 0.012 || peak < 0.08) return null;

  const rmsDb = 20 * Math.log10(Math.max(1e-4, rms));
  const crestFactor = peak / Math.max(1e-4, rms);
  const riseDb = rmsDb - prevRmsDb;

  // Sustained speech typically has crestFactor 2.2..3.6 and gradual energy rise;
  // impulsive snaps/claps/knocks spike cleanly with crest >= 4.2 or steep onset.
  if (crestFactor < 3.9 && riseDb < 11) {
    return null;
  }

  let lowE = 0;
  let midE = 0;
  let highE = 0;

  if (freqDb && freqDb.length >= 32) {
    const bins = freqDb.length;
    const nyquist = sampleRate * 0.5;
    for (let b = 1; b < bins; b++) {
      const hz = (b / bins) * nyquist;
      const lin = Math.pow(10, Math.max(-100, freqDb[b]) / 20);
      if (hz >= 100 && hz < 750) lowE += lin;
      else if (hz >= 750 && hz < 2400) midE += lin;
      else if (hz >= 2400 && hz <= 7800) highE += lin;
    }
  } else {
    // Pure time-domain zero-crossing & 1st-difference spectral proxy across ACTIVE burst samples
    // (counting only samples above 8% of peak avoids underestimating frequency on short <8ms snaps!)
    const activeThresh = peak * 0.08;
    let zcr = 0;
    let activeCount = 0;
    let diffEnergy = 0;
    let activeSq = 0;
    for (let i = 1; i < n; i++) {
      const a = timeDomain[i - 1];
      const b = timeDomain[i];
      if (Math.abs(a) >= activeThresh || Math.abs(b) >= activeThresh) {
        activeCount += 1;
        if ((b >= 0) !== (a >= 0)) zcr += 1;
        const d = b - a;
        diffEnergy += d * d;
        activeSq += b * b;
      }
    }
    const estHz = activeCount > 4 ? (zcr * 0.5 * sampleRate) / activeCount : 0;
    const hfRatio = activeSq > 1e-6 ? Math.sqrt(diffEnergy / activeSq) : 0;
    if (estHz >= 2200 || hfRatio > 0.45) {
      highE = 1.0;
      midE = 0.22;
      lowE = 0.08;
    } else if (estHz >= 800 || hfRatio > 0.22) {
      midE = 0.85;
      highE = 0.65;
      lowE = 0.25;
    } else {
      lowE = 1.0;
      midE = 0.2;
      highE = 0.08;
    }
  }

  const total = Math.max(1e-6, lowE + midE + highE);
  const lowR = lowE / total;
  const midR = midE / total;
  const highR = highE / total;
  const strength = Math.max(0.45, Math.min(0.99, (crestFactor - 3.0) * 0.16 + Math.min(0.35, Math.max(0, riseDb) * 0.02)));

  // High-frequency sharp spike -> Finger Snap
  if (highR >= 0.44 && lowR < 0.32 && crestFactor >= 4.2) {
    return { kind: "snap", score: Number(Math.min(0.99, strength + highR * 0.2).toFixed(2)) };
  }
  // Low-frequency woody thud -> Desk Knock
  if (lowR >= 0.52 && highR < 0.26) {
    return { kind: "knock", score: Number(Math.min(0.99, strength + lowR * 0.18).toFixed(2)) };
  }
  // Broadband mid+high crack -> Hand Clap
  if (midR + highR >= 0.66 && crestFactor >= 4.0) {
    return { kind: "clap", score: Number(Math.min(0.99, strength + 0.12).toFixed(2)) };
  }
  return null;
}

/**
 * Opt-in Browser WebAudio VAD + Spectral Acoustic Trigger driver (`browser:webaudio-vad` + `browser:webaudio-acoustic`).
 *
 * Strictly requests microphone permission ONLY when explicitly enabled by the user.
 * Uses `AudioContext` + `AnalyserNode` with hysteresis so speech bursts hold smoothly
 * without chattering between syllables, plus FFT transient detection for Snap/Clap/Knock/Double-Knock.
 */
export class WebAudioVadSource {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private buffer: Float32Array<ArrayBuffer> | null = null;
  private freqBuffer: Float32Array<ArrayBuffer> | null = null;
  private active = false;
  private vadLatched = false;
  private lastVoiceMs = -Infinity;
  private baselineRmsDb = -58;
  private lastTriggerMs = -Infinity;
  private lastKnockMs = -Infinity;
  private recentTriggers: SpatialAcousticTrigger[] = [];

  isActive(): boolean {
    return this.active;
  }

  async start(): Promise<{ ok: boolean; error?: string }> {
    if (this.active) return { ok: true };
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      return { ok: false, error: "Microphone capture is not supported in this browser." };
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true },
        video: false,
      });
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.25;
      src.connect(analyser);

      this.stream = stream;
      this.ctx = ctx;
      this.analyser = analyser;
      this.buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.freqBuffer = new Float32Array(new ArrayBuffer(analyser.frequencyBinCount * 4));
      this.active = true;
      this.vadLatched = false;
      this.lastVoiceMs = -Infinity;
      this.baselineRmsDb = -58;
      this.lastTriggerMs = -Infinity;
      this.lastKnockMs = -Infinity;
      this.recentTriggers = [];
      return { ok: true };
    } catch (err) {
      this.stop();
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Microphone permission denied.",
      };
    }
  }

  sample(faces: readonly SpatialFace[], nowMs: number): SpatialAudioState | null {
    if (!this.active || !this.analyser || !this.buffer) return null;
    this.analyser.getFloatTimeDomainData(this.buffer);
    const rmsDb = computeRmsDbFromSamples(this.buffer);

    // Schmitt-trigger VAD hysteresis with 280ms syllable hold
    if (rmsDb > -36) {
      this.vadLatched = true;
      this.lastVoiceMs = nowMs;
    } else if (this.vadLatched && (rmsDb < -43 && nowMs - this.lastVoiceMs > 280)) {
      this.vadLatched = false;
    }

    return scoreActiveSpeakersFromAudioAndFaces({
      rmsDb,
      vadActive: this.vadLatched,
      faces,
      engineId: "browser:webaudio-vad",
    });
  }

  /**
   * Real-time spectral Snap / Clap / Knock / Double-Knock trigger sampler (`browser:webaudio-acoustic`).
   */
  sampleAcoustic(nowMs: number): SpatialAcousticState | null {
    if (!this.active || !this.analyser || !this.buffer || !this.freqBuffer || !this.ctx) return null;
    this.analyser.getFloatTimeDomainData(this.buffer);
    this.analyser.getFloatFrequencyData(this.freqBuffer);

    const rmsDb = computeRmsDbFromSamples(this.buffer);
    const detected =
      nowMs - this.lastTriggerMs > 160
        ? classifyAcousticTransient({
            timeDomain: this.buffer,
            freqDb: this.freqBuffer,
            sampleRate: this.ctx.sampleRate,
            prevRmsDb: this.baselineRmsDb,
          })
        : null;

    // Update rolling quiet-floor baseline slowly
    this.baselineRmsDb = this.baselineRmsDb * 0.92 + rmsDb * 0.08;

    if (detected) {
      let finalKind = detected.kind;
      if (detected.kind === "knock") {
        const dtKnock = nowMs - this.lastKnockMs;
        if (dtKnock >= 150 && dtKnock <= 620) {
          finalKind = "double-knock";
          this.lastKnockMs = -Infinity;
        } else {
          this.lastKnockMs = nowMs;
        }
      }
      this.lastTriggerMs = nowMs;
      this.recentTriggers.push({
        kind: finalKind,
        score: detected.score,
        atMs: Math.round(nowMs),
      });
      if (this.recentTriggers.length > 8) this.recentTriggers.shift();
    }

    // Expire triggers older than 4 seconds from active list
    const cutoff = nowMs - 4000;
    const liveTriggers = this.recentTriggers.filter((t) => t.atMs >= cutoff);
    const last = liveTriggers[liveTriggers.length - 1] ?? null;

    return {
      triggers: liveTriggers,
      lastTriggerKind: last?.kind ?? null,
      lastTriggerAtMs: last?.atMs ?? null,
      engineId: "browser:webaudio-acoustic",
    };
  }

  /**
   * Returns a 512-sample 16kHz float32 PCM window from the latest live mic buffer
   * for genuine server-side `silero_vad.onnx` / `yamnet.tflite` neural inference on `:8770/api/audio`.
   */
  getLatestPcmChunk(targetSamples = 512): { pcmSamples: number[]; sampleRate: number } | null {
    if (!this.active || !this.buffer || !this.ctx) return null;
    return {
      pcmSamples: resampleTo16kPcm512(this.buffer, this.ctx.sampleRate, targetSamples, 16000),
      sampleRate: 16000,
    };
  }

  stop(): void {
    this.active = false;
    this.vadLatched = false;
    this.recentTriggers = [];
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
      this.stream = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.analyser = null;
    this.buffer = null;
    this.freqBuffer = null;
  }
}
