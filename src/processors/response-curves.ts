/**
 * Anthropometric Body-Scale Resolver & Ergonomic Response Curve Engine.
 *
 * Transforms raw camera geometry into distance-invariant, C¹-smooth human control:
 * - Two-Hand Pinch Zoom: Fritsch–Carlson monotone cubic Hermite (PCHIP) in log-zoom
 *   space anchored to real head / shoulder / palm scale (`Small -> 10x · Head -> 30x · Shoulders -> 100x`).
 * - Pan Acceleration: Smooth trackpad-style velocity curve (sub-degree micro-precision
 *   at 100x zoom, crisp 180° sweeps on fast hand pulls).
 * - Eye-Gaze Fixation/Saccade Stabilizer: Heavy damping during fixation, instant snap on saccade.
 * - Non-linear axis shaper for head-steer and proxemic walk-depth.
 */

import type {
  SpatialFace,
  SpatialHand,
  SpatialPose,
  Vec2,
} from "../protocol";
import type {
  PanCurveConfig,
  ZoomCurveConfig,
} from "../core/serving-controls";
import type { NeutralBaseline } from "./face-body-gestures";
import { OneEuroFilter2D } from "./one-euro";
import { getPoseJoint2D, isLandmarkVisible } from "./pose-rig-schema";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

// ---------------------------------------------------------------------------
// 1. Anthropometric Body-Scale Reference (Distance-Invariant Real Units)
// ---------------------------------------------------------------------------

export type BodyScaleSource =
  | "face+pose"
  | "face"
  | "pose"
  | "baseline"
  | "hand-estimate"
  | "default";

export interface BodyScaleReference {
  /** Normalized viewport width equivalent to ~1 human head width (~16 cm) */
  headWidthNorm: number;
  /** Normalized viewport width equivalent to ~1 human shoulder span (~38–42 cm) */
  shoulderWidthNorm: number;
  /** Normalized viewport palm scale (~8.5 cm wrist->middle-MCP) */
  palmScaleNorm: number;
  source: BodyScaleSource;
}

function extractPoseShoulderSpan(pose?: SpatialPose | null): number | null {
  if (!pose) return null;
  const ls = getPoseJoint2D(pose, "leftShoulder");
  const rs = getPoseJoint2D(pose, "rightShoulder");
  if (!isLandmarkVisible(ls, 0.25) || !isLandmarkVisible(rs, 0.25)) return null;
  const span = Math.hypot(rs.x - ls.x, rs.y - ls.y);
  return span > 0.08 && span < 0.95 ? span : null;
}

/**
 * Resolves real human body scale (head width & shoulder width) in normalized viewport
 * units. Automatically fuses Face + Pose when active in a stack, and falls back
 * gracefully to biomechanical hand-scale ratios (`head ≈ 1.9 × palm`, `shoulders ≈ 4.5 × palm`)
 * when running Hands solo — so "head width = 30×" and "shoulder width = 100×" stay
 * physically consistent whether you sit 45cm or 2.5m from the camera!
 */
export function resolveBodyScaleReference(params: {
  hands?: readonly SpatialHand[];
  face?: SpatialFace | null;
  pose?: SpatialPose | null;
  baseline?: NeutralBaseline | null;
}): BodyScaleReference {
  const { hands, face, pose, baseline } = params;

  const liveFaceWidth =
    face && Number.isFinite(face.scaleNorm) && face.scaleNorm > 0.05 && face.scaleNorm < 0.65
      ? face.scaleNorm
      : null;
  const liveShoulderWidth = extractPoseShoulderSpan(pose);

  let avgPalmScale: number | null = null;
  if (hands && hands.length > 0) {
    const valid = hands
      .slice(0, 2)
      .map((h) => h.scaleNorm)
      .filter((s) => Number.isFinite(s) && s > 0.03 && s < 0.45);
    if (valid.length > 0) {
      avgPalmScale = valid.reduce((a, b) => a + b, 0) / valid.length;
    }
  }

  if (liveFaceWidth !== null && liveShoulderWidth !== null) {
    return {
      headWidthNorm: clamp(liveFaceWidth, 0.06, 0.48),
      shoulderWidthNorm: clamp(liveShoulderWidth, 0.14, 0.88),
      palmScaleNorm: clamp(avgPalmScale ?? liveFaceWidth / 1.9, 0.035, 0.35),
      source: "face+pose",
    };
  }

  if (liveFaceWidth !== null) {
    const head = clamp(liveFaceWidth, 0.06, 0.48);
    return {
      headWidthNorm: head,
      shoulderWidthNorm: clamp(head * 2.35, 0.14, 0.88),
      palmScaleNorm: clamp(avgPalmScale ?? head / 1.9, 0.035, 0.35),
      source: "face",
    };
  }

  if (liveShoulderWidth !== null) {
    const shoulders = clamp(liveShoulderWidth, 0.14, 0.88);
    const head = clamp(shoulders / 2.35, 0.06, 0.48);
    return {
      headWidthNorm: head,
      shoulderWidthNorm: shoulders,
      palmScaleNorm: clamp(avgPalmScale ?? head / 1.9, 0.035, 0.35),
      source: "pose",
    };
  }

  if (baseline?.calibrated) {
    const head = clamp(baseline.faceScaleNorm, 0.06, 0.48);
    const shoulders = clamp(baseline.shoulderSpanNorm, 0.14, 0.88);
    return {
      headWidthNorm: head,
      shoulderWidthNorm: shoulders,
      palmScaleNorm: clamp(avgPalmScale ?? head / 1.9, 0.035, 0.35),
      source: "baseline",
    };
  }

  if (avgPalmScale !== null) {
    // Average adult wrist-to-middle-MCP ≈ 8.5 cm; head width ≈ 16 cm (~1.9×); shoulders ≈ 38–42 cm (~4.5×)
    const head = clamp(avgPalmScale * 1.9, 0.08, 0.36);
    const shoulders = clamp(avgPalmScale * 4.4, 0.18, 0.78);
    return {
      headWidthNorm: head,
      shoulderWidthNorm: shoulders,
      palmScaleNorm: avgPalmScale,
      source: "hand-estimate",
    };
  }

  return {
    headWidthNorm: 0.18,
    shoulderWidthNorm: 0.42,
    palmScaleNorm: 0.095,
    source: "default",
  };
}

// ---------------------------------------------------------------------------
// 2. Fritsch–Carlson Monotone Cubic Hermite (PCHIP) Progressive Zoom Curve
// ---------------------------------------------------------------------------

export type ZoomCurveBand = "deadzone" | "fine" | "head" | "shoulder" | "wide";

export interface ZoomCurveEvaluation {
  /** Signed zoom multiplier (>1 zooms in, <1 zooms out, 1 = neutral) */
  multiplier: number;
  /** Natural log of multiplier (`ln(multiplier)`); exact additive log-zoom delta! */
  logMultiplier: number;
  activeBand: ZoomCurveBand;
}

/** Canonical anthropometric pull landmarks in head-width units */
export const ZOOM_LANDMARKS_HEAD_UNITS = {
  smallPull: 0.45,
  headWidth: 1.0,
  shoulderWidth: 2.2,
  wideArms: 3.2,
} as const;

/**
 * Evaluates a strictly monotone C¹ cubic Hermite spline (PCHIP) across sorted `(xs, ys)`.
 * Guarantees ZERO overshoot or wobble between breakpoints while staying butter-smooth.
 */
function evalPchip(xs: readonly number[], ys: readonly number[], x: number): number {
  const n = xs.length;
  if (x <= xs[0]) return ys[0];

  // Secant slopes
  const h: number[] = new Array(n - 1);
  const delta: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    h[i] = Math.max(1e-5, xs[i + 1] - xs[i]);
    delta[i] = (ys[i + 1] - ys[i]) / h[i];
  }

  // Interior tangents via Fritsch–Carlson weighted harmonic mean
  const m: number[] = new Array(n).fill(0);
  m[0] = delta[0];
  m[n - 1] = delta[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1] * delta[i] <= 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
    }
  }

  // Endpoint clamp for strict monotonicity
  if (m[0] * delta[0] <= 0) m[0] = 0;
  else if (Math.abs(m[0]) > 3 * Math.abs(delta[0])) m[0] = 3 * delta[0];
  if (m[n - 1] * delta[n - 2] <= 0) m[n - 1] = 0;
  else if (Math.abs(m[n - 1]) > 3 * Math.abs(delta[n - 2])) m[n - 1] = 3 * delta[n - 2];

  // Beyond last landmark: smooth bounded log-linear extrapolation
  if (x >= xs[n - 1]) {
    const extra = x - xs[n - 1];
    return ys[n - 1] + Math.max(0, m[n - 1]) * extra * 0.75;
  }

  // Locate segment
  let k = 0;
  for (let i = 0; i < n - 1; i++) {
    if (x >= xs[i] && x <= xs[i + 1]) {
      k = i;
      break;
    }
  }

  const t = (x - xs[k]) / h[k];
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  return h00 * ys[k] + h10 * h[k] * m[k] + h01 * ys[k + 1] + h11 * h[k] * m[k + 1];
}

/**
 * Maps signed body-normalized (or screen-normalized) two-hand expansion `deltaUnits`
 * to an exact progressive zoom factor:
 * - `|u| <= deadzone` -> `1.0×`
 * - `0.45` (small pull) -> `cfg.smallPullMult` (default `10×`)
 * - `1.00` (head width) -> `cfg.headWidthMult` (default `30×`)
 * - `2.20` (shoulder width) -> `cfg.shoulderWidthMult` (default `100×`)
 * - `3.20` (wide arms) -> `cfg.wideArmsMult` (default `300×`)
 * - Negative `u` (pinching hands inward) mirrors symmetrically (`1/10×`, `1/30×`, `1/100×`).
 */
export function evaluateZoomCurveLog(
  deltaUnits: number,
  cfg: ZoomCurveConfig,
  zoomGain = 1.0,
): ZoomCurveEvaluation {
  const safeGain = clamp(Number.isFinite(zoomGain) ? zoomGain : 1.0, 0.25, 3.0);
  const absU = Math.abs(deltaUnits);
  const dz = clamp(cfg.deadzoneUnits, 0, 0.25);

  if (!Number.isFinite(deltaUnits) || absU <= dz) {
    return { multiplier: 1, logMultiplier: 0, activeBand: "deadzone" };
  }

  // Guarantee monotonically non-decreasing target multipliers even during live slider drags
  const mSmall = Math.max(1.2, cfg.smallPullMult);
  const mHead = Math.max(mSmall, cfg.headWidthMult);
  const mShoulder = Math.max(mHead, cfg.shoulderWidthMult);
  const mWide = Math.max(mShoulder, cfg.wideArmsMult);

  const xs = [
    dz,
    Math.max(dz + 0.08, ZOOM_LANDMARKS_HEAD_UNITS.smallPull),
    Math.max(dz + 0.16, ZOOM_LANDMARKS_HEAD_UNITS.headWidth),
    Math.max(dz + 0.28, ZOOM_LANDMARKS_HEAD_UNITS.shoulderWidth),
    Math.max(dz + 0.4, ZOOM_LANDMARKS_HEAD_UNITS.wideArms),
  ] as const;

  const ys = [
    0,
    Math.log(mSmall),
    Math.log(mHead),
    Math.log(mShoulder),
    Math.log(mWide),
  ] as const;

  const rawLog = evalPchip(xs, ys, absU) * safeGain;
  const clampedAbsLog = clamp(rawLog, 0, Math.log(2000));
  const signedLog = Math.sign(deltaUnits) * clampedAbsLog;
  const multiplier = Math.exp(signedLog);

  const activeBand: ZoomCurveBand =
    absU < xs[1]
      ? "fine"
      : absU < xs[2]
        ? "head"
        : absU < xs[3]
          ? "shoulder"
          : "wide";

  return {
    multiplier,
    logMultiplier: signedLog,
    activeBand,
  };
}

/** Samples points along the positive zoom curve for the crisp SVG visualizer in Tune drawer. */
export function sampleZoomCurvePoints(
  cfg: ZoomCurveConfig,
  steps = 40,
  maxUnits = 3.2,
): Array<{ units: number; multiplier: number; logMultiplier: number }> {
  const pts: Array<{ units: number; multiplier: number; logMultiplier: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const units = (i / steps) * maxUnits;
    const ev = evaluateZoomCurveLog(units, cfg, 1.0);
    pts.push({ units, multiplier: ev.multiplier, logMultiplier: ev.logMultiplier });
  }
  return pts;
}

// ---------------------------------------------------------------------------
// 3. Velocity-Progressive Pan Acceleration (Precision -> Fast Sweep)
// ---------------------------------------------------------------------------

/**
 * Applies smooth Apple-trackpad-style acceleration to 1:1 drag deltas:
 * - Slow careful motion stays crisp & fine (`baseGain`) for surgical aiming at 100× zoom.
 * - Brisk hand sweeps accelerate smoothly across wide sky angles without repetitive ratcheting.
 */
export function evaluatePanAcceleration(
  rawDelta: Vec2,
  dtSec: number,
  cfg: PanCurveConfig,
  panGain = 1.0,
): Vec2 {
  const mag = Math.hypot(rawDelta.x, rawDelta.y);
  if (mag <= cfg.deadzone || !Number.isFinite(mag)) {
    return { x: 0, y: 0 };
  }
  const safeDt = clamp(dtSec, 0.004, 0.2);
  const speed = mag / safeDt; // normalized screen units / sec
  const accelMult =
    cfg.accelStrength > 0
      ? 1 + cfg.accelStrength * Math.pow(Math.min(2.4, speed), cfg.accelExponent)
      : 1;
  const effectiveGain = clamp(cfg.baseGain * panGain * accelMult, 0.1, 6.0);
  // Smooth deadzone exit so micro-drags don't jump
  const effMag = (mag - cfg.deadzone) / mag;
  return {
    x: rawDelta.x * effMag * effectiveGain,
    y: rawDelta.y * effMag * effectiveGain,
  };
}

// ---------------------------------------------------------------------------
// 4. Signed Non-Linear Axis Shaper (Head-Steer & Proxemic Walk-Depth)
// ---------------------------------------------------------------------------

export function evaluateNonLinearAxis(
  value: number,
  deadzone: number,
  exponent = 1.4,
): number {
  const abs = Math.abs(value);
  if (abs <= deadzone) return 0;
  const norm = clamp((abs - deadzone) / Math.max(0.05, 1 - deadzone), 0, 1);
  return Math.sign(value) * Math.pow(norm, clamp(exponent, 0.5, 3.0));
}

// ---------------------------------------------------------------------------
// 5. Fixation-vs-Saccade Eye-Gaze Stabilizer
// ---------------------------------------------------------------------------

function median3(a: number, b: number, c: number): number {
  if ((a >= b && a <= c) || (a <= b && a >= c)) return a;
  if ((b >= a && b <= c) || (b <= a && b >= c)) return b;
  return c;
}

/**
 * Spike-proof dual-regime eye-gaze filter inspired by VisionOS:
 * - Pre-filters raw iris samples through a 3-point running median (rejects 1-frame landmark/blink
 *   glitches with zero overshoot).
 * - During fixation (micro-saccades < `saccadeJumpThreshold`), applies tight filtering
 *   (`minCutoff = 0.42 Hz`) so the reticle stays calm and locked on targets.
 * - Requires sustained consecutive off-fixation frames (`saccadeConfirmFrames = 2`) in the same
 *   neighborhood before breaking fixation, then transitions cleanly with a fast settling burst.
 */
export class FixationSaccadeFilter2D {
  private fixer = new OneEuroFilter2D(0.42, 0.012);
  private lastOut: Vec2 | null = null;
  private isFixating = false;
  private medX: number[] = [];
  private medY: number[] = [];
  private saccadeCandidate: Vec2 | null = null;
  private saccadePendingCount = 0;
  private saccadeBurstUntilMs = -Infinity;

  reset(): void {
    this.fixer.reset();
    this.lastOut = null;
    this.isFixating = false;
    this.medX = [];
    this.medY = [];
    this.saccadeCandidate = null;
    this.saccadePendingCount = 0;
    this.saccadeBurstUntilMs = -Infinity;
  }

  get fixating(): boolean {
    return this.isFixating;
  }

  filter(
    x: number,
    y: number,
    timestampMs: number,
    opts?: { enabled?: boolean; saccadeJumpThreshold?: number; saccadeConfirmFrames?: number },
  ): Vec2 {
    const enabled = opts?.enabled ?? true;
    const thresh = clamp(opts?.saccadeJumpThreshold ?? 0.11, 0.02, 0.25);
    const confirmFrames = Math.max(1, Math.round(opts?.saccadeConfirmFrames ?? 2));

    // 3-point median pre-filter kills single-frame landmark glitches before saccade logic
    this.medX.push(x);
    this.medY.push(y);
    if (this.medX.length > 3) {
      this.medX.shift();
      this.medY.shift();
    }
    const mx =
      this.medX.length === 3
        ? median3(this.medX[0], this.medX[1], this.medX[2])
        : x;
    const my =
      this.medY.length === 3
        ? median3(this.medY[0], this.medY[1], this.medY[2])
        : y;

    if (!enabled) {
      this.fixer.configure(0.85, 0.045);
      const out = this.fixer.filter(mx, my, timestampMs);
      this.lastOut = out;
      this.isFixating = false;
      this.saccadeCandidate = null;
      this.saccadePendingCount = 0;
      return out;
    }

    if (this.lastOut) {
      const jump = Math.hypot(x - this.lastOut.x, y - this.lastOut.y);
      if (jump >= thresh) {
        const coherent =
          this.saccadeCandidate !== null &&
          Math.hypot(x - this.saccadeCandidate.x, y - this.saccadeCandidate.y) <= Math.max(0.14, thresh * 1.4);
        this.saccadePendingCount = coherent ? this.saccadePendingCount + 1 : 1;
        this.saccadeCandidate = { x, y };

        if (this.saccadePendingCount >= confirmFrames) {
          // Confirmed sustained saccade -> jump smoothly into new neighborhood & settle cleanly
          const targetX = confirmFrames >= 2 ? (this.saccadeCandidate.x + mx) * 0.5 : x;
          const targetY = confirmFrames >= 2 ? (this.saccadeCandidate.y + my) * 0.5 : y;
          this.fixer.reset();
          this.fixer.configure(3.2, 0.12);
          const snapped = this.fixer.filter(targetX, targetY, timestampMs);
          this.lastOut = snapped;
          this.isFixating = false;
          this.saccadePendingCount = 0;
          this.saccadeCandidate = null;
          this.saccadeBurstUntilMs = timestampMs + 140;
          return snapped;
        }

        // First off-fixation frame: hold tight fixation until next frame confirms it isn't a noise spike
        this.isFixating = true;
        return this.lastOut;
      }

      this.saccadePendingCount = 0;
      this.saccadeCandidate = null;
      this.isFixating = timestampMs >= this.saccadeBurstUntilMs;
    }

    if (timestampMs < this.saccadeBurstUntilMs) {
      this.fixer.configure(3.2, 0.12);
    } else {
      this.fixer.configure(0.42, 0.012);
    }
    const out = this.fixer.filter(mx, my, timestampMs);
    this.lastOut = out;
    return out;
  }
}
