/**
 * Pure Versioned Temporal Feature Extractor (`src/core/temporal-features.ts`).
 *
 * ZERO React, DOM, Three.js, GPU, or ONNX imports — numerically matched 1:1 (<1e-5) with
 * `service/trainer/temporal_features.py` so Gear 1 `<200 KB` temporal ONNX classifiers
 * trained from QA Study clips run identically on `:8770` Hub and standalone browsers.
 */

import type { SpatialFace, SpatialFrame, SpatialHand, SpatialPose } from "../protocol";

export type TemporalFeatureProfile =
  | "hand-v1"
  | "pose-v1"
  | "hand+pose-v1"
  | "face-bs-v1";

/** Canonical sorted 52 ARKit blendshape keys shared verbatim with Python `ARKIT_52_BLENDSHAPES`. */
export const ARKIT_52_BLENDSHAPES = [
  "browDownLeft",
  "browDownRight",
  "browInnerUp",
  "browOuterUpLeft",
  "browOuterUpRight",
  "cheekPuff",
  "cheekSquintLeft",
  "cheekSquintRight",
  "eyeBlinkLeft",
  "eyeBlinkRight",
  "eyeLookDownLeft",
  "eyeLookDownRight",
  "eyeLookInLeft",
  "eyeLookInRight",
  "eyeLookOutLeft",
  "eyeLookOutRight",
  "eyeLookUpLeft",
  "eyeLookUpRight",
  "eyeSquintLeft",
  "eyeSquintRight",
  "eyeWideLeft",
  "eyeWideRight",
  "jawForward",
  "jawLeft",
  "jawOpen",
  "jawRight",
  "mouthClose",
  "mouthDimpleLeft",
  "mouthDimpleRight",
  "mouthFrownLeft",
  "mouthFrownRight",
  "mouthFunnel",
  "mouthLeft",
  "mouthLowerDownLeft",
  "mouthLowerDownRight",
  "mouthPressLeft",
  "mouthPressRight",
  "mouthPucker",
  "mouthRight",
  "mouthRollLower",
  "mouthRollUpper",
  "mouthShrugLower",
  "mouthShrugUpper",
  "mouthSmileLeft",
  "mouthSmileRight",
  "mouthStretchLeft",
  "mouthStretchRight",
  "mouthUpperUpLeft",
  "mouthUpperUpRight",
  "noseSneerLeft",
  "noseSneerRight",
  "tongueOut",
] as const;

export const TEMPORAL_FEATURE_DIMS: Record<TemporalFeatureProfile, number> = {
  "hand-v1": 76,
  "pose-v1": 42,
  "hand+pose-v1": 118,
  "face-bs-v1": 58,
};

export interface TemporalFeatureState {
  prevWrist?: [number, number];
  prevIndex?: [number, number];
  prevPoseWrists?: [number, number, number, number, number, number];
  prevFaceEuler?: [number, number, number];
}

function safeNum(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function dist3(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  return Math.hypot(ax - bx, ay - by, az - bz);
}

/**
 * Extracts `hand-v1` (`D = 76`):
 * - [0..62]: 21 wrist-centered, palm-scale-normalized 3D landmarks `(x, y, z)`
 * - [63..67]: 5 normalized finger extension/curl ratios (thumb, index, middle, ring, pinky)
 * - [68]: thumb-index pinch ratio (`dist(4, 8) / palmScale`)
 * - [69..71]: unit palm normal `(nx, ny, nz)` from `(lm5 - lm0) × (lm17 - lm0)`
 * - [72..75]: frame-to-frame wrist & index 2D deltas `(dwX, dwY, diX, diY)` clamped to `[-1, 1]`
 */
export function extractHandV1Features(
  hand: Partial<SpatialHand> | null | undefined,
  state?: TemporalFeatureState,
): Float32Array {
  const out = new Float32Array(76);
  const lms = hand?.landmarks;
  if (!lms || lms.length < 21) {
    if (state) {
      state.prevWrist = undefined;
      state.prevIndex = undefined;
    }
    return out;
  }

  const w0 = lms[0];
  const wx = safeNum(w0?.x);
  const wy = safeNum(w0?.y);
  const wz = safeNum(w0?.z);

  const m9 = lms[9];
  const rawScale = dist3(wx, wy, wz, safeNum(m9?.x), safeNum(m9?.y), safeNum(m9?.z));
  const scale = Math.max(0.02, rawScale);

  for (let i = 0; i < 21; i++) {
    const p = lms[i];
    out[i * 3 + 0] = (safeNum(p?.x) - wx) / scale;
    out[i * 3 + 1] = (safeNum(p?.y) - wy) / scale;
    out[i * 3 + 2] = (safeNum(p?.z) - wz) / scale;
  }

  // 5 finger curls: tip distance to wrist / MCP distance to wrist (normalized)
  const fingerPairs: ReadonlyArray<[number, number]> = [
    [2, 4],
    [5, 8],
    [9, 12],
    [13, 16],
    [17, 20],
  ];
  for (let f = 0; f < 5; f++) {
    const [mcpIdx, tipIdx] = fingerPairs[f];
    const mcp = lms[mcpIdx];
    const tip = lms[tipIdx];
    const dMcp = Math.max(0.01, dist3(wx, wy, wz, safeNum(mcp?.x), safeNum(mcp?.y), safeNum(mcp?.z)));
    const dTip = dist3(wx, wy, wz, safeNum(tip?.x), safeNum(tip?.y), safeNum(tip?.z));
    // 0 = fully extended (~2.0), 1 = tightly curled (<0.8)
    const ratio = dTip / dMcp;
    out[63 + f] = Math.max(0, Math.min(1, (2.0 - ratio) / 1.2));
  }

  // Pinch ratio
  const t4 = lms[4];
  const i8 = lms[8];
  const pinchDist = dist3(
    safeNum(t4?.x),
    safeNum(t4?.y),
    safeNum(t4?.z),
    safeNum(i8?.x),
    safeNum(i8?.y),
    safeNum(i8?.z),
  );
  out[68] = Math.max(0, Math.min(3.0, pinchDist / scale));

  // Unit palm normal from (lm5 - lm0) x (lm17 - lm0)
  const ux = safeNum(lms[5]?.x) - wx;
  const uy = safeNum(lms[5]?.y) - wy;
  const uz = safeNum(lms[5]?.z) - wz;
  const vx = safeNum(lms[17]?.x) - wx;
  const vy = safeNum(lms[17]?.y) - wy;
  const vz = safeNum(lms[17]?.z) - wz;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen > 1e-6) {
    out[69] = nx / nLen;
    out[70] = ny / nLen;
    out[71] = nz / nLen;
  }

  // Frame-to-frame wrist & index deltas
  const ix = safeNum(i8?.x);
  const iy = safeNum(i8?.y);
  if (state?.prevWrist && state?.prevIndex) {
    out[72] = Math.max(-1, Math.min(1, (wx - state.prevWrist[0]) / scale));
    out[73] = Math.max(-1, Math.min(1, (wy - state.prevWrist[1]) / scale));
    out[74] = Math.max(-1, Math.min(1, (ix - state.prevIndex[0]) / scale));
    out[75] = Math.max(-1, Math.min(1, (iy - state.prevIndex[1]) / scale));
  }
  if (state) {
    state.prevWrist = [wx, wy];
    state.prevIndex = [ix, iy];
  }
  return out;
}

/**
 * Extracts `pose-v1` (`D = 42`):
 * - [0..35]: 12 upper-body torso-centered, shoulder-width-normalized 3D joints
 * - [36..41]: L/R wrist 3D frame velocity deltas
 */
export function extractPoseV1Features(
  pose: Partial<SpatialPose> | null | undefined,
  state?: TemporalFeatureState,
): Float32Array {
  const out = new Float32Array(42);
  const lms = pose?.landmarks;
  if (!lms || lms.length < 13) {
    if (state) state.prevPoseWrists = undefined;
    return out;
  }

  const isBlaze = lms.length >= 25;
  const idxMap = isBlaze
    ? [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26]
    : [0, 5, 2, 6, 3, 7, 4, 11, 8, 12, 9];

  const ls = lms[idxMap[1]];
  const rs = lms[idxMap[2]];
  const cx = (safeNum(ls?.x) + safeNum(rs?.x)) * 0.5;
  const cy = (safeNum(ls?.y) + safeNum(rs?.y)) * 0.5;
  const cz = (safeNum(ls?.z) + safeNum(rs?.z)) * 0.5;
  const shoulderSpan = Math.max(
    0.04,
    dist3(safeNum(ls?.x), safeNum(ls?.y), safeNum(ls?.z), safeNum(rs?.x), safeNum(rs?.y), safeNum(rs?.z)),
  );

  for (let i = 0; i < idxMap.length; i++) {
    const p = lms[idxMap[i]];
    out[i * 3 + 0] = (safeNum(p?.x) - cx) / shoulderSpan;
    out[i * 3 + 1] = (safeNum(p?.y) - cy) / shoulderSpan;
    out[i * 3 + 2] = (safeNum(p?.z) - cz) / shoulderSpan;
  }
  // Joint 11: mid-hip relative to mid-shoulder
  const lh = lms[idxMap[7]];
  const rh = lms[idxMap[8]];
  out[33] = ((safeNum(lh?.x) + safeNum(rh?.x)) * 0.5 - cx) / shoulderSpan;
  out[34] = ((safeNum(lh?.y) + safeNum(rh?.y)) * 0.5 - cy) / shoulderSpan;
  out[35] = ((safeNum(lh?.z) + safeNum(rh?.z)) * 0.5 - cz) / shoulderSpan;

  const lwX = out[5 * 3 + 0];
  const lwY = out[5 * 3 + 1];
  const lwZ = out[5 * 3 + 2];
  const rwX = out[6 * 3 + 0];
  const rwY = out[6 * 3 + 1];
  const rwZ = out[6 * 3 + 2];
  if (state?.prevPoseWrists) {
    const cur = [lwX, lwY, lwZ, rwX, rwY, rwZ];
    for (let k = 0; k < 6; k++) {
      out[36 + k] = Math.max(-2, Math.min(2, cur[k] - state.prevPoseWrists[k]));
    }
  }
  if (state) {
    state.prevPoseWrists = [lwX, lwY, lwZ, rwX, rwY, rwZ];
  }
  return out;
}

/**
 * Extracts `face-bs-v1` (`D = 58`):
 * - [0..51]: 52 canonical ARKit blendshapes
 * - [52..54]: normalized head Euler angles `(yaw/90, pitch/90, roll/90)`
 * - [55..57]: frame-to-frame Euler deltas
 */
export function extractFaceBsV1Features(
  face: Partial<SpatialFace> | null | undefined,
  state?: TemporalFeatureState,
): Float32Array {
  const out = new Float32Array(58);
  if (!face) {
    if (state) state.prevFaceEuler = undefined;
    return out;
  }
  const bs = face.blendshapes ?? {};
  for (let i = 0; i < ARKIT_52_BLENDSHAPES.length; i++) {
    out[i] = safeNum(bs[ARKIT_52_BLENDSHAPES[i]]);
  }
  const y = Math.max(-1, Math.min(1, safeNum(face.yawDeg) / 90));
  const p = Math.max(-1, Math.min(1, safeNum(face.pitchDeg) / 90));
  const r = Math.max(-1, Math.min(1, safeNum(face.rollDeg) / 90));
  out[52] = y;
  out[53] = p;
  out[54] = r;
  if (state?.prevFaceEuler) {
    out[55] = Math.max(-1, Math.min(1, y - state.prevFaceEuler[0]));
    out[56] = Math.max(-1, Math.min(1, p - state.prevFaceEuler[1]));
    out[57] = Math.max(-1, Math.min(1, r - state.prevFaceEuler[2]));
  }
  if (state) {
    state.prevFaceEuler = [y, p, r];
  }
  return out;
}

export function extractTemporalFrameFeatures(
  frame: Pick<SpatialFrame, "hands" | "pose" | "poses" | "face" | "faces">,
  profile: TemporalFeatureProfile,
  state?: TemporalFeatureState,
): Float32Array {
  const primaryHand = frame.hands?.[0] ?? null;
  const primaryPose = frame.pose ?? frame.poses?.[0] ?? null;
  const primaryFace = frame.face ?? frame.faces?.[0] ?? null;

  switch (profile) {
    case "hand-v1":
      return extractHandV1Features(primaryHand, state);
    case "pose-v1":
      return extractPoseV1Features(primaryPose, state);
    case "hand+pose-v1": {
      const h = extractHandV1Features(primaryHand, state);
      const p = extractPoseV1Features(primaryPose, state);
      const merged = new Float32Array(118);
      merged.set(h, 0);
      merged.set(p, 76);
      return merged;
    }
    case "face-bs-v1":
      return extractFaceBsV1Features(primaryFace, state);
  }
}

/** Fixed-length sliding feature window packed as `[1, D, T]` channel-first Float32Array for 1D-TCN ONNX. */
export class TemporalFeatureRing {
  public readonly dim: number;
  public readonly windowSize: number;
  private readonly rows: Float32Array[];
  private count = 0;

  constructor(dim: number, windowSize: number) {
    this.dim = dim;
    this.windowSize = Math.max(4, windowSize);
    this.rows = Array.from({ length: this.windowSize }, () => new Float32Array(dim));
  }

  push(vec: Float32Array): void {
    const slot = this.rows[this.count % this.windowSize];
    slot.set(vec.subarray(0, this.dim));
    this.count += 1;
  }

  isReady(): boolean {
    return this.count >= this.windowSize;
  }

  reset(): void {
    this.count = 0;
    for (const r of this.rows) r.fill(0);
  }

  /**
   * Returns channel-first `[1, D, T]` Float32Array standardized by `(x - mean) / max(std, 1e-4)`.
   * During warmup (`count < T`), causally left-pads with the oldest frame `[A, A, A, B]`
   * matching Python `CustomTemporalOnnxRunner` 1:1.
   */
  toChannelFirstTensor(mean?: readonly number[], std?: readonly number[]): Float32Array {
    const T = this.windowSize;
    const D = this.dim;
    const out = new Float32Array(D * T);
    const start = Math.max(0, this.count - T);
    const padCount = Math.max(0, T - this.count);
    for (let t = 0; t < T; t++) {
      const idx =
        this.count === 0
          ? 0
          : this.count < T
            ? t < padCount
              ? 0
              : t - padCount
            : (start + t) % T;
      const row = this.rows[idx];
      for (let d = 0; d < D; d++) {
        const m = mean ? (mean[d] ?? 0) : 0;
        const s = std ? Math.max(1e-4, std[d] ?? 1) : 1;
        out[d * T + t] = (row[d] - m) / s;
      }
    }
    return out;
  }
}
