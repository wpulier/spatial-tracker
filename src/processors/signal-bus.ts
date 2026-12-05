/**
 * Composable Scalar Signal Bus (`CHOP`-style DSP) for `@spatial-tracker/sdk`.
 *
 * Strictly downstream of `SpatialFrame` (never mutates `SpatialGestureEngine` inputs or
 * `engine_tape` recordings). Pure TypeScript with zero React, DOM, or Three.js imports.
 *
 * Channel naming parity with `manifest/canonical-signals.json` and `service/router/osc_publisher.py`:
 * - Hub-side raw perception channels (`/st/raw/<channel>`)
 * - Client-derived `controls.*` & filtered `SignalBus` chains (`/st/bus/<channel>`)
 */

import type { SpatialFrame } from "../protocol";

export const OSC_RAW_NAMESPACE = "/st/raw";
export const OSC_BUS_NAMESPACE = "/st/bus";

export const CANONICAL_RAW_SIGNAL_KEYS = [
  "hand.left.x",
  "hand.left.y",
  "hand.left.z",
  "hand.left.pinch",
  "hand.left.palmFacing",
  "hand.right.x",
  "hand.right.y",
  "hand.right.z",
  "hand.right.pinch",
  "hand.right.palmFacing",
  "pose.nose.x",
  "pose.nose.y",
  "pose.nose.z",
  "pose.leftShoulder.x",
  "pose.leftShoulder.y",
  "pose.rightShoulder.x",
  "pose.rightShoulder.y",
  "pose.hipCenter.x",
  "pose.hipCenter.y",
  "face.yawDeg",
  "face.pitchDeg",
  "face.rollDeg",
  "depth.subjectNorm",
  "depth.subjectM",
  "optics.kelvin",
  "optics.sharpness",
  "audio.rmsDb",
  "audio.vad",
  "biometrics.breathBpm",
  "biometrics.hrBpm",
  "motion.magnitude",
  "motion.meanVx",
  "motion.meanVy",
  "motion.divergence",
  "motion.curl",
  "timing.sourceFrameId",
] as const;

export const CANONICAL_BUS_SIGNAL_KEYS = [
  "controls.pointer.x",
  "controls.pointer.y",
  "controls.pinchStrength",
  "controls.grabActive",
  "controls.walkDepthNorm",
  "controls.scaleRatio",
] as const;

export type CanonicalRawSignalKey = (typeof CANONICAL_RAW_SIGNAL_KEYS)[number];
export type CanonicalBusSignalKey = (typeof CANONICAL_BUS_SIGNAL_KEYS)[number];

/**
 * Extracts all present canonical raw perception scalars from a `SpatialFrame`.
 * Matches `extract_raw_signals_from_frame()` in `service/router/osc_publisher.py` 1:1.
 */
export function extractRawCanonicalSignals(frame: SpatialFrame | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!frame) return out;

  // Hands (Left & Right)
  if (Array.isArray(frame.hands)) {
    for (const h of frame.hands) {
      const side = h.handedness === "Left" ? "left" : h.handedness === "Right" ? "right" : null;
      if (!side) continue;
      const lm8 = h.landmarks?.[8];
      const tip2d = h.indexTip ?? lm8 ?? h.palmCenter;
      if (tip2d) {
        if (Number.isFinite(tip2d.x)) out[`hand.${side}.x`] = tip2d.x;
        if (Number.isFinite(tip2d.y)) out[`hand.${side}.y`] = tip2d.y;
      }
      if (lm8 && Number.isFinite(lm8.z)) {
        out[`hand.${side}.z`] = lm8.z;
      } else if (Number.isFinite(h.scaleNorm)) {
        out[`hand.${side}.z`] = h.scaleNorm;
      }
      if (typeof h.pinchRatio === "number" && Number.isFinite(h.pinchRatio)) {
        out[`hand.${side}.pinch`] = Math.max(0, Math.min(1, 1 - h.pinchRatio));
      } else if (Number.isFinite(h.pinchDistance)) {
        out[`hand.${side}.pinch`] = Math.max(0, Math.min(1, 1 - h.pinchDistance / 0.12));
      }
      if (typeof h.palmFacing === "number" && Number.isFinite(h.palmFacing)) {
        out[`hand.${side}.palmFacing`] = h.palmFacing;
      }
    }
  }

  // Pose (MediaPipe 33 or Apple Vision 17/19)
  const pose = frame.pose ?? frame.poses?.[0];
  if (pose?.landmarks && pose.landmarks.length > 0) {
    const lms = pose.landmarks;
    const nose = lms[0];
    if (nose && Number.isFinite(nose.x) && Number.isFinite(nose.y)) {
      out["pose.nose.x"] = nose.x;
      out["pose.nose.y"] = nose.y;
      if (Number.isFinite(nose.z)) out["pose.nose.z"] = nose.z;
    }
    const isBlaze = lms.length >= 25;
    const lSh = lms[isBlaze ? 11 : 5];
    const rSh = lms[isBlaze ? 12 : 2];
    const lHip = lms[isBlaze ? 23 : 11];
    const rHip = lms[isBlaze ? 24 : 8];
    if (lSh && Number.isFinite(lSh.x) && Number.isFinite(lSh.y)) {
      out["pose.leftShoulder.x"] = lSh.x;
      out["pose.leftShoulder.y"] = lSh.y;
    }
    if (rSh && Number.isFinite(rSh.x) && Number.isFinite(rSh.y)) {
      out["pose.rightShoulder.x"] = rSh.x;
      out["pose.rightShoulder.y"] = rSh.y;
    }
    if (lHip && rHip && Number.isFinite(lHip.x) && Number.isFinite(rHip.x)) {
      out["pose.hipCenter.x"] = (lHip.x + rHip.x) * 0.5;
      out["pose.hipCenter.y"] = (lHip.y + rHip.y) * 0.5;
    }
  }

  // Face (head Euler angles + blendshapes)
  const face = frame.face ?? frame.faces?.[0];
  if (face) {
    if (Number.isFinite(face.yawDeg)) out["face.yawDeg"] = face.yawDeg;
    if (Number.isFinite(face.pitchDeg)) out["face.pitchDeg"] = face.pitchDeg;
    if (Number.isFinite(face.rollDeg)) out["face.rollDeg"] = face.rollDeg;
    if (face.blendshapes && typeof face.blendshapes === "object") {
      for (const [bsKey, bsVal] of Object.entries(face.blendshapes)) {
        if (typeof bsVal === "number" && Number.isFinite(bsVal)) {
          out[`face.bs.${bsKey}`] = bsVal;
        }
      }
    }
  }

  // Depth
  if (frame.depth) {
    if (typeof frame.depth.subjectDepthNorm === "number" && Number.isFinite(frame.depth.subjectDepthNorm)) {
      out["depth.subjectNorm"] = frame.depth.subjectDepthNorm;
    }
    if (typeof frame.depth.subjectDepthM === "number" && Number.isFinite(frame.depth.subjectDepthM)) {
      out["depth.subjectM"] = frame.depth.subjectDepthM;
    }
  }

  // Optics
  if (frame.optics) {
    if (typeof frame.optics.kelvin === "number" && Number.isFinite(frame.optics.kelvin)) {
      out["optics.kelvin"] = frame.optics.kelvin;
    }
    if (typeof frame.optics.sharpness === "number" && Number.isFinite(frame.optics.sharpness)) {
      out["optics.sharpness"] = frame.optics.sharpness;
    }
  }

  // Audio
  if (frame.audio) {
    if (typeof frame.audio.rmsDb === "number" && Number.isFinite(frame.audio.rmsDb)) {
      out["audio.rmsDb"] = frame.audio.rmsDb;
    }
    if (typeof frame.audio.vadProb === "number" && Number.isFinite(frame.audio.vadProb)) {
      out["audio.vad"] = frame.audio.vadProb;
    } else if (typeof frame.audio.vadActive === "boolean") {
      out["audio.vad"] = frame.audio.vadActive ? 1 : 0;
    }
  }

  // Biometrics
  if (frame.biometrics) {
    if (typeof frame.biometrics.breathingRpm === "number" && Number.isFinite(frame.biometrics.breathingRpm)) {
      out["biometrics.breathBpm"] = frame.biometrics.breathingRpm;
    }
    if (typeof frame.biometrics.bpm === "number" && Number.isFinite(frame.biometrics.bpm)) {
      out["biometrics.hrBpm"] = frame.biometrics.bpm;
    }
  }

  // Motion Flow
  if (frame.motionFlow) {
    if (Number.isFinite(frame.motionFlow.magnitude)) out["motion.magnitude"] = frame.motionFlow.magnitude;
    if (Number.isFinite(frame.motionFlow.meanVx)) out["motion.meanVx"] = frame.motionFlow.meanVx;
    if (Number.isFinite(frame.motionFlow.meanVy)) out["motion.meanVy"] = frame.motionFlow.meanVy;
    if (typeof frame.motionFlow.divergence === "number" && Number.isFinite(frame.motionFlow.divergence)) {
      out["motion.divergence"] = frame.motionFlow.divergence;
    }
    if (typeof frame.motionFlow.curl === "number" && Number.isFinite(frame.motionFlow.curl)) {
      out["motion.curl"] = frame.motionFlow.curl;
    }
  }

  // Timing provenance
  if (frame.timing && typeof frame.timing.sourceFrameId === "number" && Number.isFinite(frame.timing.sourceFrameId)) {
    out["timing.sourceFrameId"] = frame.timing.sourceFrameId;
  }

  // Custom trained / external category outputs (`custom.<slug>.*`) — 1:1 parity with Python `osc_publisher.py`
  if (frame.customOutputs) {
    for (const [cid, co] of Object.entries(frame.customOutputs)) {
      if (!cid || !co) continue;
      const slug = (cid.includes(":") ? cid.slice(cid.indexOf(":") + 1) : cid).trim();
      if (!slug) continue;
      if (typeof co.scalar === "number" && Number.isFinite(co.scalar)) {
        out[`custom.${slug}.confidence`] = co.scalar;
      }
      const raw = co.raw;
      if (raw && typeof raw === "object") {
        const rawObj = raw as { probs?: Record<string, unknown>; probabilities?: Record<string, unknown> };
        const probs = rawObj.probs ?? rawObj.probabilities;
        if (probs && typeof probs === "object") {
          for (const [clsName, pv] of Object.entries(probs)) {
            if (clsName.trim() && typeof pv === "number" && Number.isFinite(pv)) {
              out[`custom.${slug}.${clsName.trim()}`] = pv;
            }
          }
        }
        const conf = (raw as { confidence?: unknown }).confidence;
        if (typeof conf === "number" && Number.isFinite(conf)) {
          out[`custom.${slug}.confidence`] = conf;
        }
        const activeEv = (raw as { activeEvent?: unknown }).activeEvent;
        out[`custom.${slug}.active`] = activeEv ? 1 : 0;
        const evSeq = (raw as { eventSeq?: unknown }).eventSeq;
        if (typeof evSeq === "number" && Number.isFinite(evSeq)) {
          out[`custom.${slug}.eventSeq`] = evSeq;
        }
      }
    }
  }

  return out;
}

/**
 * Extracts all canonical signals (Hub raw perception + client-side `controls.*`).
 */
export function extractCanonicalSignals(frame: SpatialFrame | null | undefined): Record<string, number> {
  const out = extractRawCanonicalSignals(frame);
  if (!frame?.controls) return out;
  const c = frame.controls;
  if (c.pointer) {
    if (Number.isFinite(c.pointer.x)) out["controls.pointer.x"] = c.pointer.x;
    if (Number.isFinite(c.pointer.y)) out["controls.pointer.y"] = c.pointer.y;
  }
  if (typeof c.pinchStrength === "number" && Number.isFinite(c.pinchStrength)) {
    out["controls.pinchStrength"] = c.pinchStrength;
  }
  if (typeof c.grabActive === "boolean") {
    out["controls.grabActive"] = c.grabActive ? 1 : 0;
  }
  if (typeof c.walkDepthNorm === "number" && Number.isFinite(c.walkDepthNorm)) {
    out["controls.walkDepthNorm"] = c.walkDepthNorm;
  }
  if (typeof c.zoomTelemetry?.targetMultiplier === "number" && Number.isFinite(c.zoomTelemetry.targetMultiplier)) {
    out["controls.scaleRatio"] = c.zoomTelemetry.targetMultiplier;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Composable CHOP-style DSP Operators
// ---------------------------------------------------------------------------

export type SignalOperatorSpec =
  | { type: "oneEuro"; minCutoff?: number; beta?: number; dCutoff?: number }
  | { type: "ema"; alpha: number }
  | { type: "velocityEma"; minAlpha?: number; maxAlpha?: number; velocityKnee?: number }
  | { type: "lag"; attackSec: number; releaseSec: number }
  | { type: "slope"; scale?: number }
  | { type: "clamp"; min: number; max: number }
  | { type: "remap"; inMin: number; inMax: number; outMin: number; outMax: number; clampOutput?: boolean }
  | { type: "deadzone"; center?: number; radius: number }
  | { type: "hysteresis"; low: number; high: number; initialHigh?: boolean };

interface OperatorRunner {
  spec: SignalOperatorSpec;
  step(x: number, dtSec: number): number;
  reset(): void;
}

function alphaFromCutoff(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * Math.max(0.001, cutoffHz));
  return 1 / (1 + tau / Math.max(1e-4, dtSec));
}

function createOperatorRunner(spec: SignalOperatorSpec): OperatorRunner {
  switch (spec.type) {
    case "oneEuro": {
      const minCutoff = spec.minCutoff ?? 1.2;
      const beta = spec.beta ?? 0.04;
      const dCutoff = spec.dCutoff ?? 1.0;
      let hasPrev = false;
      let prevX = 0;
      let prevDx = 0;
      return {
        spec,
        step(x: number, dtSec: number): number {
          const dt = Math.max(1e-4, dtSec);
          if (!hasPrev) {
            hasPrev = true;
            prevX = x;
            prevDx = 0;
            return x;
          }
          const dx = (x - prevX) / dt;
          const aD = alphaFromCutoff(dCutoff, dt);
          const ed = aD * dx + (1 - aD) * prevDx;
          const cutoff = minCutoff + beta * Math.abs(ed);
          const aX = alphaFromCutoff(cutoff, dt);
          const filtered = aX * x + (1 - aX) * prevX;
          prevX = filtered;
          prevDx = ed;
          return filtered;
        },
        reset(): void {
          hasPrev = false;
          prevX = 0;
          prevDx = 0;
        },
      };
    }

    case "ema": {
      const alpha = Math.max(0.001, Math.min(1, spec.alpha));
      let hasPrev = false;
      let prev = 0;
      return {
        spec,
        step(x: number): number {
          if (!hasPrev) {
            hasPrev = true;
            prev = x;
            return x;
          }
          prev = alpha * x + (1 - alpha) * prev;
          return prev;
        },
        reset(): void {
          hasPrev = false;
          prev = 0;
        },
      };
    }

    case "velocityEma": {
      const minAlpha = Math.max(0.01, Math.min(1, spec.minAlpha ?? 0.12));
      const maxAlpha = Math.max(minAlpha, Math.min(1, spec.maxAlpha ?? 0.85));
      const knee = Math.max(1e-4, spec.velocityKnee ?? 1.2);
      let hasPrev = false;
      let prev = 0;
      return {
        spec,
        step(x: number, dtSec: number): number {
          if (!hasPrev) {
            hasPrev = true;
            prev = x;
            return x;
          }
          const speed = Math.abs(x - prev) / Math.max(1e-4, dtSec);
          const t = Math.min(1, speed / knee);
          const alpha = minAlpha + (maxAlpha - minAlpha) * t;
          prev = alpha * x + (1 - alpha) * prev;
          return prev;
        },
        reset(): void {
          hasPrev = false;
          prev = 0;
        },
      };
    }

    case "lag": {
      const atk = Math.max(0.001, spec.attackSec);
      const rel = Math.max(0.001, spec.releaseSec);
      let hasPrev = false;
      let prev = 0;
      return {
        spec,
        step(x: number, dtSec: number): number {
          if (!hasPrev) {
            hasPrev = true;
            prev = x;
            return x;
          }
          const tau = x >= prev ? atk : rel;
          const alpha = 1 - Math.exp(-Math.max(1e-4, dtSec) / tau);
          prev = prev + (x - prev) * alpha;
          return prev;
        },
        reset(): void {
          hasPrev = false;
          prev = 0;
        },
      };
    }

    case "slope": {
      const scale = spec.scale ?? 1;
      let hasPrev = false;
      let prev = 0;
      return {
        spec,
        step(x: number, dtSec: number): number {
          if (!hasPrev) {
            hasPrev = true;
            prev = x;
            return 0;
          }
          const d = ((x - prev) / Math.max(1e-4, dtSec)) * scale;
          prev = x;
          return d;
        },
        reset(): void {
          hasPrev = false;
          prev = 0;
        },
      };
    }

    case "clamp": {
      const lo = Math.min(spec.min, spec.max);
      const hi = Math.max(spec.min, spec.max);
      return {
        spec,
        step(x: number): number {
          return Math.max(lo, Math.min(hi, x));
        },
        reset(): void {},
      };
    }

    case "remap": {
      const span = spec.inMax - spec.inMin;
      const doClamp = spec.clampOutput !== false;
      return {
        spec,
        step(x: number): number {
          const tRaw = Math.abs(span) < 1e-9 ? 0 : (x - spec.inMin) / span;
          const t = doClamp ? Math.max(0, Math.min(1, tRaw)) : tRaw;
          return spec.outMin + t * (spec.outMax - spec.outMin);
        },
        reset(): void {},
      };
    }

    case "deadzone": {
      const center = spec.center ?? 0;
      const radius = Math.max(0, spec.radius);
      return {
        spec,
        step(x: number): number {
          const diff = x - center;
          if (Math.abs(diff) <= radius) return center;
          return center + Math.sign(diff) * (Math.abs(diff) - radius);
        },
        reset(): void {},
      };
    }

    case "hysteresis": {
      const lo = Math.min(spec.low, spec.high);
      const hi = Math.max(spec.low, spec.high);
      let state = Boolean(spec.initialHigh);
      return {
        spec,
        step(x: number): number {
          if (!state && x >= hi) state = true;
          else if (state && x <= lo) state = false;
          return state ? 1 : 0;
        },
        reset(): void {
          state = Boolean(spec.initialHigh);
        },
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Zero-GC Fixed-Size Float32Array Ring History
// ---------------------------------------------------------------------------

export interface SignalRingSnapshot {
  key: string;
  capacity: number;
  count: number;
  /** Oldest-to-newest chronological copy (or reusable scratch buffer) */
  raw: Float32Array;
  filtered: Float32Array;
  latestRaw: number;
  latestFiltered: number;
}

class SignalRingBuffer {
  readonly capacity: number;
  readonly rawBuf: Float32Array;
  readonly filtBuf: Float32Array;
  head = 0;
  count = 0;
  latestRaw = 0;
  latestFiltered = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.rawBuf = new Float32Array(capacity);
    this.filtBuf = new Float32Array(capacity);
  }

  push(rawVal: number, filteredVal: number): void {
    this.rawBuf[this.head] = rawVal;
    this.filtBuf[this.head] = filteredVal;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count += 1;
    this.latestRaw = rawVal;
    this.latestFiltered = filteredVal;
  }

  readSnapshot(key: string): SignalRingSnapshot {
    const n = this.count;
    const raw = new Float32Array(n);
    const filtered = new Float32Array(n);
    const start = n < this.capacity ? 0 : this.head;
    for (let i = 0; i < n; i++) {
      const idx = (start + i) % this.capacity;
      raw[i] = this.rawBuf[idx];
      filtered[i] = this.filtBuf[idx];
    }
    return {
      key,
      capacity: this.capacity,
      count: n,
      raw,
      filtered,
      latestRaw: this.latestRaw,
      latestFiltered: this.latestFiltered,
    };
  }

  reset(): void {
    this.head = 0;
    this.count = 0;
    this.latestRaw = 0;
    this.latestFiltered = 0;
    this.rawBuf.fill(0);
    this.filtBuf.fill(0);
  }
}

interface SignalChainEntry {
  outputKey: string;
  sourceKey: string;
  runners: OperatorRunner[];
}

export interface SignalBusOptions {
  /** Number of samples retained per channel in fixed-size Float32Array rings (default: 240 = 4s @ 60Hz) */
  historyLength?: number;
}

export class SignalBus {
  private readonly historyLength: number;
  private readonly chains = new Map<string, SignalChainEntry>();
  private readonly rings = new Map<string, SignalRingBuffer>();
  private readonly rawValues = new Map<string, number>();
  private readonly values = new Map<string, number>();
  private lastTimestampMs: number | null = null;

  constructor(options: SignalBusOptions = {}) {
    this.historyLength = Math.max(16, Math.min(2048, Math.floor(options.historyLength ?? 240)));
  }

  /**
   * Defines or replaces a named DSP chain deriving `outputKey` from `sourceKey`.
   * Note: `outputKey` may equal `sourceKey` to filter an existing canonical channel in-place
   * while preserving its raw history alongside the filtered trace.
   */
  defineChain(
    outputKey: string,
    sourceKey: string,
    operators: readonly SignalOperatorSpec[],
  ): void {
    this.chains.set(outputKey, {
      outputKey,
      sourceKey,
      runners: operators.map(createOperatorRunner),
    });
  }

  /** Removes a previously defined DSP chain. */
  removeChain(outputKey: string): void {
    this.chains.delete(outputKey);
  }

  /** Ingests a `SpatialFrame`, extracting canonical channels, running all chains, and recording histories. */
  ingestFrame(frame: SpatialFrame, dtSecOverride?: number): Record<string, number> {
    const nowMs = frame.timestampMs || 0;
    const dtSec =
      typeof dtSecOverride === "number" && Number.isFinite(dtSecOverride) && dtSecOverride > 0
        ? dtSecOverride
        : this.lastTimestampMs !== null && nowMs > this.lastTimestampMs
          ? Math.min(0.25, Math.max(0.001, (nowMs - this.lastTimestampMs) / 1000))
          : 1 / 60;
    if (nowMs > 0) this.lastTimestampMs = nowMs;
    return this.ingestScalars(extractCanonicalSignals(frame), dtSec);
  }

  /** Ingests an arbitrary scalar map (useful in standalone tests or non-SpatialFrame pipelines). */
  ingestScalars(scalars: Record<string, number>, dtSec = 1 / 60): Record<string, number> {
    const dt = Math.max(1e-4, Math.min(0.5, dtSec));
    const updatedKeys = new Set<string>();

    // 1. Update raw channels
    for (const [key, val] of Object.entries(scalars)) {
      if (typeof val !== "number" || !Number.isFinite(val)) continue;
      this.rawValues.set(key, val);
      // If no in-place chain overrides this key, store value & history directly
      if (!this.chains.has(key)) {
        this.values.set(key, val);
        this.getOrCreateRing(key).push(val, val);
      }
      updatedKeys.add(key);
    }

    // 2. Evaluate all registered DSP chains (allowing chain-of-chains in registration order)
    for (const chain of this.chains.values()) {
      const srcVal = this.values.has(chain.sourceKey) && chain.sourceKey !== chain.outputKey
        ? this.values.get(chain.sourceKey)
        : this.rawValues.get(chain.sourceKey);
      if (srcVal === undefined) continue;
      let cur = srcVal;
      for (const op of chain.runners) {
        cur = op.step(cur, dt);
      }
      if (!Number.isFinite(cur)) continue;
      this.values.set(chain.outputKey, cur);
      const rawRef = this.rawValues.get(chain.sourceKey) ?? srcVal;
      this.getOrCreateRing(chain.outputKey).push(rawRef, cur);
      updatedKeys.add(chain.outputKey);
    }

    const out: Record<string, number> = {};
    for (const [k, v] of this.values.entries()) {
      out[k] = v;
    }
    return out;
  }

  getValue(key: string): number | undefined {
    return this.values.get(key);
  }

  getRawValue(key: string): number | undefined {
    return this.rawValues.get(key);
  }

  getHistory(key: string): SignalRingSnapshot | null {
    const ring = this.rings.get(key);
    return ring ? ring.readSnapshot(key) : null;
  }

  getChannelKeys(): string[] {
    return Array.from(this.rings.keys()).sort();
  }

  /**
   * Builds a clean scalar dictionary ready to publish to `/st/bus/<channel>`
   * (either all derived `controls.*` + defined chain outputs, or an explicit `keys` subset).
   */
  getBusPublishPayload(keys?: readonly string[]): Record<string, number> {
    const out: Record<string, number> = {};
    if (keys && keys.length > 0) {
      for (const k of keys) {
        const v = this.values.get(k);
        if (v !== undefined && Number.isFinite(v)) out[k] = v;
      }
      return out;
    }
    for (const [k, v] of this.values.entries()) {
      if (!Number.isFinite(v)) continue;
      if (k.startsWith("controls.") || this.chains.has(k)) {
        out[k] = v;
      }
    }
    return out;
  }

  /** Resets all operator states and clears ring histories (preserving chain definitions). */
  reset(): void {
    this.lastTimestampMs = null;
    this.rawValues.clear();
    this.values.clear();
    for (const chain of this.chains.values()) {
      for (const op of chain.runners) op.reset();
    }
    for (const ring of this.rings.values()) {
      ring.reset();
    }
  }

  private getOrCreateRing(key: string): SignalRingBuffer {
    let ring = this.rings.get(key);
    if (!ring) {
      ring = new SignalRingBuffer(this.historyLength);
      this.rings.set(key, ring);
    }
    return ring;
  }
}
