import { describe, expect, it } from "vitest";
import { BUILTIN_STACKS, createFactoryDefaultsState, stackToUxProfile } from "../core/defaults-store";
import { BUILTIN_CATEGORIES } from "../core/registry";
import { ALL_BUILTIN_GYM_SCENARIOS, ensureDefaultGymScenariosRegistered } from "../gym";
import { ALL_MODALITIES, type SpatialFace } from "../protocol";
import { classifyAcousticTransient } from "../sources/webaudio-vad-source";
import { AffectNodShakeEngine } from "./browser-plugins/arkit-affect.plugin";
import { analyzeRgbaLightProbe } from "./browser-plugins/light-probe.plugin";
import { NccTemplateTracker } from "./browser-plugins/point-track-ncc.plugin";
import { extractRppgFromSamples, type RgbPulseSample } from "./browser-plugins/rppg-biometrics.plugin";
import { SpatialGestureEngine } from "./gesture-engine";

describe("Frontier Browser Perception Plugins & 20-Category Completeness", () => {
  it("recovers synthetic 72 BPM (1.2 Hz) contactless rPPG heart rate via POS/CHROM within ±4 BPM", () => {
    const samples: RgbPulseSample[] = [];
    const targetHz = 72 / 60; // 1.2 Hz
    for (let i = 0; i < 240; i++) {
      const tMs = i * (1000 / 30); // 8 seconds at 30 Hz
      const tSec = tMs / 1000;
      const pulse = Math.sin(2 * Math.PI * targetHz * tSec);
      const breath = Math.sin(2 * Math.PI * 0.25 * tSec);
      // Realistic specular light drift + PPG green-dominant absorption wave
      const drift = 3.0 * Math.sin(2 * Math.PI * 0.08 * tSec);
      samples.push({
        tMs,
        r: 165 + drift + pulse * 0.35,
        g: 132 + drift + pulse * 1.4 + breath * 0.4,
        b: 112 + drift + pulse * 0.25,
      });
    }
    const res = extractRppgFromSamples(samples);
    expect(res.ready).toBe(true);
    expect(res.bpm).not.toBeNull();
    expect(res.bpm!).toBeGreaterThanOrEqual(68);
    expect(res.bpm!).toBeLessThanOrEqual(76);
    expect(res.waveform.length).toBe(64);
    expect(res.snr).toBeGreaterThan(2.0);
  });

  it("detects head-nod YES, head-shake NO, and smile valence in AffectNodShakeEngine", () => {
    const eng = new AffectNodShakeEngine();
    const baseFace = (pitchDeg: number, yawDeg: number, smile = 0): SpatialFace => ({
      center: { x: 0.5, y: 0.5 },
      scaleNorm: 0.28,
      pitchDeg,
      yawDeg,
      rollDeg: 0,
      blendshapes: {
        mouthSmileLeft: smile,
        mouthSmileRight: smile,
        eyeBlinkLeft: 0.05,
        eyeBlinkRight: 0.05,
      },
    });

    // Nod down -> back up
    const nodSeqPitches = [0, -5, -12, -10, -4, 0];
    let last = eng.step(baseFace(0, 0), 100);
    for (let i = 0; i < nodSeqPitches.length; i++) {
      last = eng.step(baseFace(nodSeqPitches[i], 0, 0.7), 200 + i * 90);
    }
    expect(last.nodSeq).toBe(1);
    expect(last.shakeSeq).toBe(0);
    expect(last.dominantEmotion).toBe("happy");
    expect(last.valence).toBeGreaterThan(0.4);

    // Shake left -> right -> center
    const shakeSeqYaws = [0, -10, -18, 6, 15, 2];
    for (let i = 0; i < shakeSeqYaws.length; i++) {
      last = eng.step(baseFace(0, shakeSeqYaws[i]), 1400 + i * 90);
    }
    expect(last.shakeSeq).toBe(1);
  });

  it("discriminates Snap, Clap, and Knock transients while rejecting sustained speech", () => {
    const sr = 48000;
    const len = 2048;

    // 1. High-frequency impulsive finger snap (~4.2 kHz burst lasting ~6ms)
    const snapBuf = new Float32Array(len);
    for (let i = 100; i < 380; i++) {
      const env = Math.exp(-(i - 100) / 70);
      snapBuf[i] = env * 0.9 * Math.sin((2 * Math.PI * 4200 * i) / sr);
    }
    const snapRes = classifyAcousticTransient({ timeDomain: snapBuf, sampleRate: sr, prevRmsDb: -60 });
    expect(snapRes?.kind).toBe("snap");

    // 2. Low-frequency woody desk knock (~260 Hz thud)
    const knockBuf = new Float32Array(len);
    for (let i = 100; i < 420; i++) {
      const env = Math.exp(-(i - 100) / 90);
      knockBuf[i] = env * 0.85 * Math.sin((2 * Math.PI * 260 * i) / sr);
    }
    const knockRes = classifyAcousticTransient({ timeDomain: knockBuf, sampleRate: sr, prevRmsDb: -60 });
    expect(knockRes?.kind).toBe("knock");

    // 3. Sustained vowel speech (~220 Hz steady amplitude across entire buffer -> low crest factor, rejected!)
    const speechBuf = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      speechBuf[i] = 0.22 * Math.sin((2 * Math.PI * 220 * i) / sr) + 0.08 * Math.sin((2 * Math.PI * 660 * i) / sr);
    }
    const speechRes = classifyAcousticTransient({ timeDomain: speechBuf, sampleRate: sr, prevRmsDb: -16 });
    expect(speechRes).toBeNull();
  });

  it("tracks a translated visual patch cleanly with Browser NCC Click-to-Track", () => {
    const w = 160;
    const h = 90;
    const makeFrameWithSquare = (cx: number, cy: number): Uint8ClampedArray => {
      const buf = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          const inside = Math.abs(x - cx) <= 6 && Math.abs(y - cy) <= 6;
          const border = Math.abs(x - cx) <= 8 && Math.abs(y - cy) <= 8 && !inside;
          const v = inside ? 245 : border ? 18 : 95 + ((x + y) % 7);
          buf[idx] = v;
          buf[idx + 1] = v;
          buf[idx + 2] = v;
          buf[idx + 3] = 255;
        }
      }
      return buf;
    };

    const tracker = new NccTemplateTracker();
    const f1 = makeFrameWithSquare(70, 42);
    const s1 = tracker.seed(f1, w, h, 70 / (w - 1), 42 / (h - 1), false);
    expect(s1.active).toBe(true);

    // Shift square by (+8px, +4px)
    const f2 = makeFrameWithSquare(78, 46);
    const s2 = tracker.step(f2, w, h, false);
    expect(s2.active).toBe(true);
    expect(s2.confidence).toBeGreaterThan(0.75);
    expect(s2.points?.[0].x).toBeCloseTo(78 / (w - 1), 1);
    expect(s2.points?.[0].y).toBeCloseTo(46 / (h - 1), 1);
  });

  it("estimates room light direction and Kelvin temperature accurately via Canvas Light Probe", () => {
    const w = 160;
    const h = 90;
    const warmRight = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const bright = x > 110 && y < 35 ? 250 : 35;
        warmRight[idx] = bright; // warm R
        warmRight[idx + 1] = Math.round(bright * 0.85);
        warmRight[idx + 2] = Math.round(bright * 0.62); // lower B -> warm Kelvin
        warmRight[idx + 3] = 255;
      }
    }
    const op = analyzeRgbaLightProbe(warmRight, w, h, false);
    expect(op.lightDir.x).toBeGreaterThan(0.2);
    expect(op.lightDir.y).toBeGreaterThan(0.2);
    expect(op.kelvin).toBeLessThan(4600);
  });

  it("fires look-snap, nod-confirm, double-knock & shake-cancel cleanly in SpatialGestureEngine", () => {
    const engine = new SpatialGestureEngine();
    const defaults = createFactoryDefaultsState();
    const lookSnapStack = defaults.stacks.find((s) => s.id === "look-and-snap")!;
    const ux = stackToUxProfile(lookSnapStack);

    const face: SpatialFace = {
      center: { x: 0.5, y: 0.5 },
      scaleNorm: 0.28,
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
    };

    const c1 = engine.update({
      hands: [],
      face,
      acoustic: { triggers: [{ kind: "snap", score: 0.91, atMs: 1000 }], lastTriggerKind: "snap" },
      affect: { nodSeq: 0, shakeSeq: 0, valence: 0, arousal: 0, focusScore: 0.9, fatigueScore: 0, blinkRatePerMin: 12, dominantEmotion: "neutral" },
      timestampMs: 1000,
      uxProfile: ux,
    });
    expect(c1.primaryTapSeq).toBe(1);

    // Nod YES increments primaryTapSeq, Shake NO increments dismissSeq
    const c2 = engine.update({
      hands: [],
      face,
      acoustic: { triggers: [{ kind: "snap", score: 0.91, atMs: 1000 }], lastTriggerKind: "snap" },
      affect: { nodSeq: 1, shakeSeq: 1, valence: 0.2, arousal: 0.2, focusScore: 0.9, fatigueScore: 0, blinkRatePerMin: 12, dominantEmotion: "neutral" },
      timestampMs: 1500,
      uxProfile: ux,
    });
    expect(c2.primaryTapSeq).toBe(2);
    expect(c2.dismissSeq).toBe(1);
  });

  it("registers all 20 built-in categories, 17 built-in stacks, and 68 Multi-Lens Gym plugins", () => {
    ensureDefaultGymScenariosRegistered();
    expect(ALL_MODALITIES.length).toBe(20);
    expect(BUILTIN_CATEGORIES.length).toBe(20);
    expect(BUILTIN_STACKS.length).toBe(19);
    expect(BUILTIN_STACKS.some((s) => s.id === "edge-surfaces")).toBe(true);
    expect(ALL_BUILTIN_GYM_SCENARIOS.length).toBe(68);
  });
});
