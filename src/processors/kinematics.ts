import {
  type KinematicFilterMode,
  type SpatialLandmark,
  type SpatialPose,
  type Vec2,
} from "../protocol";
import { OneEuroFilter2D } from "./one-euro";
import { getPoseRigSchema } from "./pose-rig-schema";

/**
 * Constant-Velocity 2D Kalman Filter for smooth, occlusion-tolerant tracking.
 * State vector: [x, y, vx, vy]
 */
export class KalmanFilter2D {
  private x = 0;
  private y = 0;
  private vx = 0;
  private vy = 0;
  private pPos = 1;
  private pVel = 1;
  private lastTsMs: number | null = null;

  constructor(
    private processNoise = 0.08,
    private measurementNoise = 0.015,
  ) {}

  reset(): void {
    this.lastTsMs = null;
    this.vx = 0;
    this.vy = 0;
    this.pPos = 1;
    this.pVel = 1;
  }

  filter(measX: number, measY: number, timestampMs: number, leadMs = 0): Vec2 {
    if (this.lastTsMs === null) {
      this.x = measX;
      this.y = measY;
      this.vx = 0;
      this.vy = 0;
      this.lastTsMs = timestampMs;
      return { x: measX, y: measY };
    }

    const dt = Math.max(0.004, Math.min(0.15, (timestampMs - this.lastTsMs) / 1000));
    this.lastTsMs = timestampMs;

    // Predict
    const predX = this.x + this.vx * dt;
    const predY = this.y + this.vy * dt;
    const q = this.processNoise * dt;
    this.pPos += this.pVel * dt * dt + q;
    this.pVel += q * 4;

    // Update
    const kPos = this.pPos / (this.pPos + this.measurementNoise);
    const kVel = Math.min(0.65, (this.pVel * dt) / (this.pPos + this.measurementNoise));
    const resX = measX - predX;
    const resY = measY - predY;

    this.x = predX + kPos * resX;
    this.y = predY + kPos * resY;
    this.vx = this.vx + (kVel * resX) / dt;
    this.vy = this.vy + (kVel * resY) / dt;
    // Clamp runaway velocities on teleport/cut
    this.vx = Math.max(-4.5, Math.min(4.5, this.vx));
    this.vy = Math.max(-4.5, Math.min(4.5, this.vy));

    this.pPos *= 1 - kPos;
    this.pVel *= Math.max(0.2, 1 - kVel * 0.5);

    if (leadMs > 0) {
      const leadSec = Math.min(0.045, leadMs / 1000);
      return {
        x: Math.max(0, Math.min(1, this.x + this.vx * leadSec)),
        y: Math.max(0, Math.min(1, this.y + this.vy * leadSec)),
      };
    }
    return { x: this.x, y: this.y };
  }
}

/**
 * Constant-Acceleration Predictive 2D Filter (15–30 ms forward latency compensation).
 * Ideal for 3-wall projector rooms where camera->display pipeline latency is noticeable.
 */
export class PredictiveKalman2D {
  private base = new KalmanFilter2D(0.11, 0.012);
  private prevVel: Vec2 = { x: 0, y: 0 };
  private prevPos: Vec2 | null = null;
  private prevTsMs: number | null = null;

  constructor(private readonly leadMs = 22) {}

  reset(): void {
    this.base.reset();
    this.prevVel = { x: 0, y: 0 };
    this.prevPos = null;
    this.prevTsMs = null;
  }

  filter(measX: number, measY: number, timestampMs: number): Vec2 {
    const filtered = this.base.filter(measX, measY, timestampMs, 0);
    if (this.prevPos === null || this.prevTsMs === null) {
      this.prevPos = filtered;
      this.prevTsMs = timestampMs;
      return filtered;
    }
    const dt = Math.max(0.008, Math.min(0.12, (timestampMs - this.prevTsMs) / 1000));
    const vx = (filtered.x - this.prevPos.x) / dt;
    const vy = (filtered.y - this.prevPos.y) / dt;
    const ax = Math.max(-12, Math.min(12, (vx - this.prevVel.x) / dt));
    const ay = Math.max(-12, Math.min(12, (vy - this.prevVel.y) / dt));

    this.prevPos = filtered;
    this.prevVel = { x: vx, y: vy };
    this.prevTsMs = timestampMs;

    // Damp prediction smoothly when almost stationary to avoid overshoot jitter
    const speed = Math.hypot(vx, vy);
    const gain = Math.min(1, speed / 0.18);
    const tau = (this.leadMs / 1000) * gain;
    return {
      x: Math.max(0, Math.min(1, filtered.x + vx * tau + 0.35 * ax * tau * tau)),
      y: Math.max(0, Math.min(1, filtered.y + vy * tau + 0.35 * ay * tau * tau)),
    };
  }
}

/**
 * Unified 2D Signal Smoother switchable live for A/B/C testing:
 * Raw · One-Euro · Kalman Constant-Velocity · Predictive Constant-Acceleration.
 */
export class SelectablePointerFilter2D {
  private oneEuro = new OneEuroFilter2D(1.4, 0.08);
  private kalman = new KalmanFilter2D();
  private predictive = new PredictiveKalman2D(22);
  private activeMode: KinematicFilterMode = "one-euro";

  configure(mode: KinematicFilterMode, minCutoffHz: number, betaSpeed: number): void {
    if (mode !== this.activeMode) {
      this.activeMode = mode;
      this.reset();
    }
    this.oneEuro.configure(minCutoffHz, betaSpeed);
  }

  reset(): void {
    this.oneEuro.reset();
    this.kalman.reset();
    this.predictive.reset();
  }

  filter(x: number, y: number, timestampMs: number): Vec2 {
    switch (this.activeMode) {
      case "raw":
        return { x, y };
      case "kalman-cv":
        return this.kalman.filter(x, y, timestampMs);
      case "kalman-ca-predictive":
        return this.predictive.filter(x, y, timestampMs);
      case "ik-bone-constrained":
      case "one-euro":
      default:
        return this.oneEuro.filter(x, y, timestampMs);
    }
  }
}

/**
 * Physics-aware Whole-Body Pose Smoother with Bone-Length Invariance IK Constraints.
 *
 * Tracks exponential running rest lengths for each limb segment and projects
 * noisy/occluded child joints smoothly back toward anatomical bone-length bounds,
 * dramatically reducing skeleton jitter and limb-stretching artifacts during mocap.
 */
export class KinematicPoseSmoother {
  private jointFilters: OneEuroFilter2D[] = [];
  private restBoneLengths = new Map<string, number>();
  private lastRig = "";

  reset(): void {
    this.jointFilters = [];
    this.restBoneLengths.clear();
    this.lastRig = "";
  }

  smoothPose(
    pose: SpatialPose,
    timestampMs: number,
    mode: KinematicFilterMode,
    minCutoffHz = 1.4,
    betaSpeed = 0.1,
  ): SpatialPose {
    if (mode === "raw" || pose.landmarks.length === 0) return pose;
    if (pose.rigFormat !== this.lastRig) {
      this.reset();
      this.lastRig = pose.rigFormat;
    }

    const n = pose.landmarks.length;
    while (this.jointFilters.length < n) {
      this.jointFilters.push(new OneEuroFilter2D(minCutoffHz, betaSpeed));
    }

    const smoothed: SpatialLandmark[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const lm = pose.landmarks[i];
      const f = this.jointFilters[i];
      f.configure(minCutoffHz, betaSpeed);
      const p = f.filter(lm.x, lm.y, timestampMs);
      smoothed[i] = { ...lm, x: p.x, y: p.y };
    }

    if (mode === "ik-bone-constrained") {
      const chains = getPoseRigSchema(pose.rigFormat).kinematicChains;
      for (const [parentIdx, childIdx] of chains) {
        if (parentIdx >= n || childIdx >= n) continue;
        const p = smoothed[parentIdx];
        const c = smoothed[childIdx];
        if ((p.visibility ?? 1) < 0.25 || (c.visibility ?? 1) < 0.25) continue;
        const dx = c.x - p.x;
        const dy = c.y - p.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 1e-4) continue;

        const key = `${parentIdx}-${childIdx}`;
        const prevRest = this.restBoneLengths.get(key);
        if (prevRest === undefined) {
          this.restBoneLengths.set(key, dist);
        } else {
          // Allow slow natural foreshortening updates while rejecting sudden 1-frame spikes
          const ratio = dist / Math.max(1e-4, prevRest);
          if (ratio > 0.72 && ratio < 1.32) {
            this.restBoneLengths.set(key, prevRest * 0.94 + dist * 0.06);
          } else {
            const clampedLen = Math.max(prevRest * 0.78, Math.min(prevRest * 1.24, dist));
            const blended = dist * 0.35 + clampedLen * 0.65;
            const scale = blended / dist;
            smoothed[childIdx] = {
              ...c,
              x: Math.max(0, Math.min(1, p.x + dx * scale)),
              y: Math.max(0, Math.min(1, p.y + dy * scale)),
            };
          }
        }
      }
    }

    return {
      ...pose,
      landmarks: smoothed,
    };
  }
}

/**
 * Computes anatomical bone-length variance across a pose rig for Mocap A/B/C scoring.
 */
export function extractPoseBoneLengths(pose: SpatialPose): Record<string, number> {
  const chains = getPoseRigSchema(pose.rigFormat).kinematicChains;
  const out: Record<string, number> = {};
  for (const [a, b] of chains) {
    if (a >= pose.landmarks.length || b >= pose.landmarks.length) continue;
    const pa = pose.landmarks[a];
    const pb = pose.landmarks[b];
    if ((pa.visibility ?? 1) < 0.3 || (pb.visibility ?? 1) < 0.3) continue;
    out[`${a}-${b}`] = Math.hypot(pb.x - pa.x, pb.y - pa.y);
  }
  return out;
}

/**
 * Extracts normalized foot anchor points (ankles/heels/toes) for foot-skate evaluation.
 */
export function extractFootPoints(pose: SpatialPose): Vec2[] {
  const indices = getPoseRigSchema(pose.rigFormat).footIndices;
  const pts: Vec2[] = [];
  for (const idx of indices) {
    if (idx < pose.landmarks.length) {
      const lm = pose.landmarks[idx];
      if ((lm.visibility ?? 1) >= 0.3) pts.push({ x: lm.x, y: lm.y });
    }
  }
  return pts;
}
