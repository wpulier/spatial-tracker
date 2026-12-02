import {
  type BodyGestureKind,
  type FaceGestureKind,
  type SpatialDepthField,
  type SpatialFace,
  type SpatialPose,
  type Vec3,
  type WalkDepthBinding,
} from "../protocol";
import { OneEuroFilter } from "./one-euro";
import { getPoseJoint2D, isLandmarkVisible } from "./pose-rig-schema";
import { evaluateNonLinearAxis } from "./response-curves";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface NeutralBaseline {
  calibrated: boolean;
  calibratedAtMs: number;
  faceYawDeg: number;
  facePitchDeg: number;
  faceRollDeg: number;
  faceScaleNorm: number;
  gazeScreenX: number;
  gazeScreenY: number;
  blendshapes: Record<string, number>;
  shoulderSpanNorm: number;
  bodyRootZ: number | null;
  subjectDepthNorm: number;
}

export function createDefaultNeutralBaseline(): NeutralBaseline {
  return {
    calibrated: false,
    calibratedAtMs: 0,
    faceYawDeg: 0,
    facePitchDeg: 0,
    faceRollDeg: 0,
    faceScaleNorm: 0.24,
    gazeScreenX: 0.5,
    gazeScreenY: 0.5,
    blendshapes: {},
    shoulderSpanNorm: 0.28,
    bodyRootZ: null,
    subjectDepthNorm: 0.5,
  };
}

export interface FaceBodyEvaluation {
  headParallax: Vec3;
  headSteerPointer: { x: number; y: number } | null;
  faceGesture: FaceGestureKind;
  faceSelectTrigger: boolean;
  faceSpeechLocked: boolean;
  /** Monotonic counter incremented on deliberate >=2-reversal horizontal head shake on the isolated operator face */
  headShakeSeq: number;
  bodyGesture: BodyGestureKind;
  proxemicRatio: number;
  walkDepthNorm: number;
  walkDepthDelta: number;
  requiredCapabilityWarning: string | null;
}

/**
 * Strict AND-gated Head-Shake (No) detector:
 * Requires >= 2 yaw direction reversals (each leg >= 5.5°), yawSpan >= 13°,
 * yaw dominance over pitch (yawSpan > pitchSpan * 1.4), and partial return toward start
 * within a tight 700ms rolling window — eliminates casual glance-and-return false positives.
 */
export function detectStrictHeadShake(
  samples: ReadonlyArray<{ tMs: number; yawDeg: number; pitchDeg: number }>,
): boolean {
  if (samples.length < 4) return false;
  let minYaw = Infinity;
  let maxYaw = -Infinity;
  let minPitch = Infinity;
  let maxPitch = -Infinity;
  for (const s of samples) {
    if (s.yawDeg < minYaw) minYaw = s.yawDeg;
    if (s.yawDeg > maxYaw) maxYaw = s.yawDeg;
    if (s.pitchDeg < minPitch) minPitch = s.pitchDeg;
    if (s.pitchDeg > maxPitch) maxPitch = s.pitchDeg;
  }
  const yawSpan = maxYaw - minYaw;
  const pitchSpan = maxPitch - minPitch;
  if (yawSpan < 13.0) return false;
  if (yawSpan <= pitchSpan * 1.4) return false;

  const first = samples[0];
  const last = samples[samples.length - 1];
  if (Math.abs(last.yawDeg - first.yawDeg) >= yawSpan * 0.68) return false;

  const MIN_LEG_DEG = 5.5;
  let dir: -1 | 0 | 1 = 0;
  let extremum = samples[0].yawDeg;
  let reversals = 0;

  for (let i = 1; i < samples.length; i++) {
    const y = samples[i].yawDeg;
    if (dir === 0) {
      const diff = y - extremum;
      if (Math.abs(diff) >= MIN_LEG_DEG) {
        dir = diff > 0 ? 1 : -1;
        extremum = y;
      }
    } else if (dir === 1) {
      if (y > extremum) {
        extremum = y;
      } else if (extremum - y >= MIN_LEG_DEG) {
        reversals += 1;
        dir = -1;
        extremum = y;
      }
    } else {
      if (y < extremum) {
        extremum = y;
      } else if (y - extremum >= MIN_LEG_DEG) {
        reversals += 1;
        dir = 1;
        extremum = y;
      }
    }
  }

  return reversals >= 2;
}

interface CalibrationAccumulator {
  active: boolean;
  startedMs: number;
  leadInMs: number;
  durationMs: number;
  faceSamples: number;
  yawSum: number;
  pitchSum: number;
  rollSum: number;
  faceScaleSum: number;
  gazeSamples: number;
  gazeXSum: number;
  gazeYSum: number;
  bsSums: Record<string, number>;
  poseSamples: number;
  shoulderSum: number;
  rootZSamples: number;
  rootZSum: number;
  depthSamples: number;
  depthSum: number;
}

function emptyCalAcc(): CalibrationAccumulator {
  return {
    active: false,
    startedMs: 0,
    leadInMs: 0,
    durationMs: 2000,
    faceSamples: 0,
    yawSum: 0,
    pitchSum: 0,
    rollSum: 0,
    faceScaleSum: 0,
    gazeSamples: 0,
    gazeXSum: 0,
    gazeYSum: 0,
    bsSums: {},
    poseSamples: 0,
    shoulderSum: 0,
    rootZSamples: 0,
    rootZSum: 0,
    depthSamples: 0,
    depthSum: 0,
  };
}

const KEY_BLENDSHAPES = [
  "browInnerUp",
  "browOuterUpLeft",
  "browOuterUpRight",
  "eyeBlinkLeft",
  "eyeBlinkRight",
  "jawOpen",
  "mouthFunnel",
  "mouthSmileLeft",
  "mouthSmileRight",
] as const;

function extractShoulderSpan(pose: SpatialPose | null | undefined): number | null {
  if (!pose) return null;
  const ls = getPoseJoint2D(pose, "leftShoulder");
  const rs = getPoseJoint2D(pose, "rightShoulder");
  if (!isLandmarkVisible(ls, 0.25) || !isLandmarkVisible(rs, 0.25)) return null;
  const span = Math.hypot(rs.x - ls.x, rs.y - ls.y);
  return span > 0.04 ? span : null;
}

function extractBodyRootZ(pose: SpatialPose | null | undefined): number | null {
  if (!pose) return null;
  if (pose.rootMeters && Number.isFinite(pose.rootMeters.z) && Math.abs(pose.rootMeters.z) > 0.05) {
    return Math.abs(pose.rootMeters.z);
  }
  if (pose.cameraOriginMatrix && pose.cameraOriginMatrix.length >= 16) {
    const cz = Math.abs(pose.cameraOriginMatrix[14]);
    if (Number.isFinite(cz) && cz > 0.05) return cz;
  }
  if (pose.rigFormat === "apple-vision-17" && pose.worldLandmarks && pose.worldLandmarks.length > 10) {
    const root = pose.worldLandmarks[10]; // .root in Apple Vision 17-pt ordering
    if (root && Number.isFinite(root.z) && Math.abs(root.z) > 0.05) {
      return Math.abs(root.z);
    }
  }
  return null;
}

function areHandsRaisedInPose(pose: SpatialPose | null | undefined): BodyGestureKind | null {
  if (!pose) return null;
  const lShoulder = getPoseJoint2D(pose, "leftShoulder");
  const rShoulder = getPoseJoint2D(pose, "rightShoulder");
  const lWrist = getPoseJoint2D(pose, "leftWrist");
  const rWrist = getPoseJoint2D(pose, "rightWrist");
  if (!isLandmarkVisible(lShoulder, 0.25) || !isLandmarkVisible(rShoulder, 0.25)) return null;
  if (!isLandmarkVisible(lWrist, 0.25) && !isLandmarkVisible(rWrist, 0.25)) return null;
  const chestY = (lShoulder.y + rShoulder.y) * 0.5 + 0.14;
  if (
    (isLandmarkVisible(lWrist, 0.25) && lWrist.y < chestY) ||
    (isLandmarkVisible(rWrist, 0.25) && rWrist.y < chestY)
  ) {
    return "hands-engaged";
  }
  return "hands-rested";
}

/**
 * Neutral-calibrated Face, Head & Body Proxemic evaluator (Google Project GameFace +
 * Edward Hall Proxemics patterns):
 * - Manual 2s Neutral Baseline Lock + ultra-slow idle adaptive drift tracker
 * - Speech-variance lock (talking does NOT fire mouth/brow triggers)
 * - Asymmetric wink isolation (normal bilateral blinking NEVER fires wink)
 * - ±12% proxemic walk-forward/step-back deadzone + asymmetric hysteresis
 */
export class FaceBodyGestureEvaluator {
  private baseline: NeutralBaseline = createDefaultNeutralBaseline();
  private calAcc: CalibrationAccumulator = emptyCalAcc();

  // Rolling speech variance detector (last ~24 samples of jawOpen)
  private jawHistory: Array<{ t: number; v: number }> = [];
  private speechLockUntilMs = -Infinity;

  // Hysteresis + dwell timers for deliberate facial triggers
  private browSinceMs: number | null = null;
  private browLatched = false;
  private leftWinkSinceMs: number | null = null;
  private leftWinkLatched = false;
  private rightWinkSinceMs: number | null = null;
  private rightWinkLatched = false;
  private mouthSinceMs: number | null = null;
  private mouthLatched = false;

  // Proxemic walk-forward/back filter & hysteresis
  private proxemicFilter = new OneEuroFilter(1.2, 0.04);
  private walkState: "neutral" | "lean-in" | "lean-out" = "neutral";
  private prevWalkNorm = 0;

  // Strict isolated-operator Head-Shake (No) history (700ms window, >=2 reversals)
  private headPoseHistory: Array<{ tMs: number; yawDeg: number; pitchDeg: number }> = [];
  private headShakeSeq = 0;
  private lastHeadShakeMs = -Infinity;

  getBaseline(): NeutralBaseline {
    return {
      ...this.baseline,
      blendshapes: { ...this.baseline.blendshapes },
    };
  }

  isCalibrating(): boolean {
    return this.calAcc.active;
  }

  getCalibrationProgress(nowMs: number): number {
    if (!this.calAcc.active) return this.baseline.calibrated ? 1 : 0;
    const totalMs = Math.max(200, this.calAcc.leadInMs + this.calAcc.durationMs);
    return clamp((nowMs - this.calAcc.startedMs) / totalMs, 0, 1);
  }

  startNeutralCalibration(nowMs: number, durationMs = 2000, leadInMs = 0): void {
    this.calAcc = {
      ...emptyCalAcc(),
      active: true,
      startedMs: nowMs,
      leadInMs: Math.max(0, leadInMs),
      durationMs,
    };
  }

  reset(): void {
    this.baseline = createDefaultNeutralBaseline();
    this.calAcc = emptyCalAcc();
    this.jawHistory = [];
    this.speechLockUntilMs = -Infinity;
    this.browSinceMs = null;
    this.browLatched = false;
    this.leftWinkSinceMs = null;
    this.leftWinkLatched = false;
    this.rightWinkSinceMs = null;
    this.rightWinkLatched = false;
    this.mouthSinceMs = null;
    this.mouthLatched = false;
    this.proxemicFilter.reset();
    this.walkState = "neutral";
    this.prevWalkNorm = 0;
    this.headPoseHistory = [];
    this.headShakeSeq = 0;
    this.lastHeadShakeMs = -Infinity;
  }

  private sampleForCalibration(
    nowMs: number,
    face: SpatialFace | null | undefined,
    pose: SpatialPose | null | undefined,
    depth: SpatialDepthField | null | undefined,
  ): void {
    if (!this.calAcc.active) return;

    const elapsedMs = nowMs - this.calAcc.startedMs;
    // Skip samples during lead-in (lets eyes return from top-right button back to center target!)
    if (elapsedMs < this.calAcc.leadInMs) {
      return;
    }

    if (face) {
      const blinking =
        (face.blendshapes?.eyeBlinkLeft ?? 0) > 0.35 ||
        (face.blendshapes?.eyeBlinkRight ?? 0) > 0.35;
      this.calAcc.faceSamples += 1;
      this.calAcc.yawSum += face.yawDeg;
      this.calAcc.pitchSum += face.pitchDeg;
      this.calAcc.rollSum += face.rollDeg;
      this.calAcc.faceScaleSum += face.scaleNorm;
      if (face.gaze?.screenNorm && !blinking) {
        const isAv = face.engineId === "backend:apple-vision-face";
        const gx = isAv ? clamp(0.5 + face.gaze.yawDeg / 34, 0.01, 0.99) : face.gaze.screenNorm.x;
        const gy = isAv ? clamp(0.5 - face.gaze.pitchDeg / 24, 0.01, 0.99) : face.gaze.screenNorm.y;
        this.calAcc.gazeSamples += 1;
        this.calAcc.gazeXSum += gx;
        this.calAcc.gazeYSum += gy;
      }
      if (face.blendshapes) {
        for (const key of KEY_BLENDSHAPES) {
          const val = face.blendshapes[key] ?? 0;
          this.calAcc.bsSums[key] = (this.calAcc.bsSums[key] ?? 0) + val;
        }
      }
    }
    const span = extractShoulderSpan(pose);
    if (span !== null) {
      this.calAcc.poseSamples += 1;
      this.calAcc.shoulderSum += span;
    }
    const rz = extractBodyRootZ(pose);
    if (rz !== null) {
      this.calAcc.rootZSamples += 1;
      this.calAcc.rootZSum += rz;
    }
    if (depth) {
      this.calAcc.depthSamples += 1;
      this.calAcc.depthSum += depth.subjectDepthNorm;
    }

    if (elapsedMs >= this.calAcc.leadInMs + this.calAcc.durationMs) {
      const next: NeutralBaseline = {
        ...this.baseline,
        calibrated: true,
        calibratedAtMs: nowMs,
      };
      if (this.calAcc.faceSamples > 0) {
        const n = this.calAcc.faceSamples;
        next.faceYawDeg = this.calAcc.yawSum / n;
        next.facePitchDeg = this.calAcc.pitchSum / n;
        next.faceRollDeg = this.calAcc.rollSum / n;
        next.faceScaleNorm = Math.max(0.06, this.calAcc.faceScaleSum / n);
        if (this.calAcc.gazeSamples > 0) {
          next.gazeScreenX = this.calAcc.gazeXSum / this.calAcc.gazeSamples;
          next.gazeScreenY = this.calAcc.gazeYSum / this.calAcc.gazeSamples;
        }
        const bs: Record<string, number> = {};
        for (const key of KEY_BLENDSHAPES) {
          bs[key] = (this.calAcc.bsSums[key] ?? 0) / n;
        }
        next.blendshapes = bs;
      }
      if (this.calAcc.poseSamples > 0) {
        next.shoulderSpanNorm = Math.max(0.08, this.calAcc.shoulderSum / this.calAcc.poseSamples);
      }
      if (this.calAcc.rootZSamples > 0) {
        next.bodyRootZ = this.calAcc.rootZSum / this.calAcc.rootZSamples;
      }
      if (this.calAcc.depthSamples > 0) {
        next.subjectDepthNorm = this.calAcc.depthSum / this.calAcc.depthSamples;
      }
      this.baseline = next;
      this.calAcc = emptyCalAcc();
      this.prevWalkNorm = 0;
      this.walkState = "neutral";
    }
  }

  update(params: {
    face?: SpatialFace | null;
    pose?: SpatialPose | null;
    depth?: SpatialDepthField | null;
    timestampMs: number;
    isSystemIdle: boolean;
    adaptiveIdleNeutral: boolean;
    wantsFaceBlendshapes: boolean;
    wantsEyeGaze: boolean;
    walkDepthBinding: WalkDepthBinding;
    headSteerDeadzoneDeg?: number;
    headSteerExponent?: number;
    walkDepthExponent?: number;
  }): FaceBodyEvaluation {
    const {
      face,
      pose,
      depth,
      timestampMs: now,
      isSystemIdle,
      adaptiveIdleNeutral,
      wantsFaceBlendshapes,
      wantsEyeGaze,
      walkDepthBinding,
      headSteerDeadzoneDeg = 3.5,
      headSteerExponent = 1.4,
      walkDepthExponent = 1.45,
    } = params;

    // 1. Sample ongoing 2-second calibration lock if active
    this.sampleForCalibration(now, face, pose, depth);

    // 2. Auto-seed initial neutral baseline softly on first valid observation if uncalibrated
    if (!this.baseline.calibrated && !this.calAcc.active) {
      if (face && face.scaleNorm > 0.06 && this.baseline.calibratedAtMs === 0) {
        this.baseline.faceScaleNorm = face.scaleNorm;
        this.baseline.faceYawDeg = face.yawDeg;
        this.baseline.facePitchDeg = face.pitchDeg;
        this.baseline.calibratedAtMs = now;
      }
      const span = extractShoulderSpan(pose);
      if (span !== null && this.baseline.shoulderSpanNorm === 0.28) {
        this.baseline.shoulderSpanNorm = span;
      }
      const rz = extractBodyRootZ(pose);
      if (rz !== null && this.baseline.bodyRootZ === null) {
        this.baseline.bodyRootZ = rz;
      }
    }

    // 3. Capability warning checks (never silently fail when engine lacks required outputs!)
    let requiredCapabilityWarning: string | null = null;
    if (wantsFaceBlendshapes && (!face || !face.blendshapes || Object.keys(face.blendshapes).length === 0)) {
      requiredCapabilityWarning =
        face?.engineId === "backend:apple-vision-face"
          ? "Wink / Brow Select requires 52 ARKit blendshapes — switch Face engine to MP Face+Gaze"
          : "Enable MP Face+Gaze (52 blendshapes) for Wink / Brow Select";
    } else if (wantsEyeGaze && (!face || !face.gaze?.screenNorm)) {
      requiredCapabilityWarning =
        "Eye-Gaze Aim requires 478-pt Iris Gaze — enable MP Face+Gaze or UniGaze";
    }

    // 4. Head parallax & deadzoned head-steer pointer
    let headParallax: Vec3 = { x: 0, y: 0, z: 0 };
    let headSteerPointer: { x: number; y: number } | null = null;
    if (face) {
      const relYaw = face.yawDeg - this.baseline.faceYawDeg;
      const relPitch = face.pitchDeg - this.baseline.facePitchDeg;
      const relDepth = (face.scaleNorm - this.baseline.faceScaleNorm) / Math.max(0.06, this.baseline.faceScaleNorm);
      headParallax = {
        x: clamp(relYaw / 32, -1, 1),
        y: clamp(relPitch / 24, -1, 1),
        z: clamp(relDepth * 2.2, -1, 1),
      };
      // Non-linear deadzoned head-steer: gentle precision near neutral, smooth ramp toward comfortable neck limit
      const dzYaw = clamp(headSteerDeadzoneDeg, 0, 12);
      const dzPitch = clamp(headSteerDeadzoneDeg * 0.85, 0, 10);
      const shapedYaw = evaluateNonLinearAxis(clamp(relYaw / 26, -1, 1), dzYaw / 26, headSteerExponent);
      const shapedPitch = evaluateNonLinearAxis(clamp(relPitch / 18, -1, 1), dzPitch / 18, headSteerExponent);
      headSteerPointer = {
        x: clamp(0.5 + shapedYaw * 0.5, 0, 1),
        y: clamp(0.5 - shapedPitch * 0.5, 0, 1),
      };
    } else if (pose && pose.landmarks.length > 0) {
      const nose = pose.landmarks[0];
      headParallax = {
        x: clamp((nose.x - 0.5) * 2, -1, 1),
        y: clamp((0.45 - nose.y) * 2, -1, 1),
        z: clamp(-(nose.z ?? 0) * 1.5, -1, 1),
      };
    }

    // 5. Speech-variance lock + Facial Gestures (52 ARKit blendshapes)
    let faceGesture: FaceGestureKind = "neutral";
    let faceSelectTrigger = false;
    let faceSpeechLocked = now < this.speechLockUntilMs;

    if (face?.blendshapes && Object.keys(face.blendshapes).length > 0) {
      const bs = face.blendshapes;
      const base = this.baseline.blendshapes;
      const jaw = Math.max(0, (bs.jawOpen ?? 0) - (base.jawOpen ?? 0));

      this.jawHistory.push({ t: now, v: jaw });
      while (this.jawHistory.length > 0 && now - this.jawHistory[0].t > 900) {
        this.jawHistory.shift();
      }
      if (this.jawHistory.length >= 6) {
        let transitions = 0;
        let mean = 0;
        for (const s of this.jawHistory) mean += s.v;
        mean /= this.jawHistory.length;
        let varSum = 0;
        for (let i = 0; i < this.jawHistory.length; i++) {
          const d = this.jawHistory[i].v - mean;
          varSum += d * d;
          if (i > 0 && Math.abs(this.jawHistory[i].v - this.jawHistory[i - 1].v) > 0.08) {
            transitions += 1;
          }
        }
        const std = Math.sqrt(varSum / this.jawHistory.length);
        // Rapid alternating jaw oscillations = speech (unlike steady intentional open-mouth hold)
        if (std > 0.075 && transitions >= 4) {
          this.speechLockUntilMs = now + 700;
          faceSpeechLocked = true;
        }
      }

      const browInner = Math.max(0, (bs.browInnerUp ?? 0) - (base.browInnerUp ?? 0));
      const browOuterL = Math.max(0, (bs.browOuterUpLeft ?? 0) - (base.browOuterUpLeft ?? 0));
      const browOuterR = Math.max(0, (bs.browOuterUpRight ?? 0) - (base.browOuterUpRight ?? 0));
      const browVal = browInner * 0.5 + (browOuterL + browOuterR) * 0.25;

      const blinkL = Math.max(0, (bs.eyeBlinkLeft ?? 0) - (base.eyeBlinkLeft ?? 0));
      const blinkR = Math.max(0, (bs.eyeBlinkRight ?? 0) - (base.eyeBlinkRight ?? 0));

      // Asymmetric Wink Isolation (one eye clearly closed > 0.55 while other eye open < 0.22 -> rejects bilateral blinks!)
      const leftWinkActive = blinkL > (this.leftWinkLatched ? 0.34 : 0.55) && blinkR < 0.24;
      const rightWinkActive = blinkR > (this.rightWinkLatched ? 0.34 : 0.55) && blinkL < 0.24;

      if (leftWinkActive) {
        if (this.leftWinkSinceMs === null) this.leftWinkSinceMs = now;
        if (now - this.leftWinkSinceMs >= 180) {
          faceGesture = "left-wink";
          if (!this.leftWinkLatched) {
            this.leftWinkLatched = true;
            faceSelectTrigger = true;
          }
        }
      } else {
        this.leftWinkSinceMs = null;
        this.leftWinkLatched = false;
      }

      if (faceGesture === "neutral" && rightWinkActive) {
        if (this.rightWinkSinceMs === null) this.rightWinkSinceMs = now;
        if (now - this.rightWinkSinceMs >= 180) {
          faceGesture = "right-wink";
          if (!this.rightWinkLatched) {
            this.rightWinkLatched = true;
            faceSelectTrigger = true;
          }
        }
      } else if (!rightWinkActive) {
        this.rightWinkSinceMs = null;
        this.rightWinkLatched = false;
      }

      // Deliberate Both-Brows Raise (raises threshold slightly during speech to prevent animated talking misfires)
      const browEnter = faceSpeechLocked ? 0.56 : 0.38;
      const browExit = 0.22;
      if (faceGesture === "neutral" && browVal > (this.browLatched ? browExit : browEnter)) {
        if (this.browSinceMs === null) this.browSinceMs = now;
        if (now - this.browSinceMs >= 190) {
          faceGesture = "brow-raise";
          if (!this.browLatched) {
            this.browLatched = true;
            faceSelectTrigger = true;
          }
        }
      } else if (browVal <= browExit) {
        this.browSinceMs = null;
        this.browLatched = false;
      }

      // Deliberate Steady Mouth-Open Hold (strictly suppressed during speech!)
      if (faceGesture === "neutral" && !faceSpeechLocked && jaw > (this.mouthLatched ? 0.32 : 0.55)) {
        if (this.mouthSinceMs === null) this.mouthSinceMs = now;
        if (now - this.mouthSinceMs >= 350) {
          faceGesture = "mouth-open";
          this.mouthLatched = true;
        }
      } else if (faceSpeechLocked || jaw <= 0.32) {
        this.mouthSinceMs = null;
        this.mouthLatched = false;
      }
    }

    // 5b. Isolated-operator Head-Shake (No) detection (works on BOTH Apple Vision ANE & MediaPipe Face!)
    if (face) {
      this.headPoseHistory.push({ tMs: now, yawDeg: face.yawDeg, pitchDeg: face.pitchDeg });
      const cutoff = now - 700;
      while (this.headPoseHistory.length > 0 && this.headPoseHistory[0].tMs < cutoff) {
        this.headPoseHistory.shift();
      }
      if (now - this.lastHeadShakeMs > 900 && detectStrictHeadShake(this.headPoseHistory)) {
        this.headShakeSeq += 1;
        this.lastHeadShakeMs = now;
        this.headPoseHistory = [this.headPoseHistory[this.headPoseHistory.length - 1]];
      }
    } else if (this.headPoseHistory.length > 0 && now - this.headPoseHistory[this.headPoseHistory.length - 1].tMs > 700) {
      this.headPoseHistory = [];
    }

    // 6. Proxemic Walk-Forward / Step-Back (shoulder span + face scale + 3D body Z + optional depth)
    let rawRatio = 1.0;
    const span = extractShoulderSpan(pose);
    const rootZ = extractBodyRootZ(pose);
    if (walkDepthBinding === "body-3d-depth" && rootZ !== null && this.baseline.bodyRootZ !== null) {
      // Closer to camera -> smaller positive Z magnitude -> ratio > 1
      rawRatio = clamp(Math.abs(this.baseline.bodyRootZ) / Math.max(0.25, Math.abs(rootZ)), 0.5, 2.0);
    } else if (walkDepthBinding === "dense-depth" && depth) {
      rawRatio = clamp(
        1 + (depth.subjectDepthNorm - this.baseline.subjectDepthNorm) * 1.4,
        0.5,
        2.0,
      );
    } else if (span !== null && face) {
      const shoulderR = span / Math.max(0.08, this.baseline.shoulderSpanNorm);
      const faceR = face.scaleNorm / Math.max(0.06, this.baseline.faceScaleNorm);
      rawRatio = clamp(shoulderR * 0.65 + faceR * 0.35, 0.5, 2.0);
    } else if (span !== null) {
      rawRatio = clamp(span / Math.max(0.08, this.baseline.shoulderSpanNorm), 0.5, 2.0);
    } else if (face) {
      rawRatio = clamp(face.scaleNorm / Math.max(0.06, this.baseline.faceScaleNorm), 0.5, 2.0);
    } else if (depth) {
      rawRatio = clamp(1 + (depth.subjectDepthNorm - this.baseline.subjectDepthNorm) * 1.2, 0.5, 2.0);
    }

    const proxemicRatio = Number(this.proxemicFilter.filter(rawRatio, now).toFixed(3));

    // Asymmetric hysteresis around ±12% neutral deadzone band
    if (this.walkState === "neutral") {
      if (proxemicRatio >= 1.15) this.walkState = "lean-in";
      else if (proxemicRatio <= 0.87) this.walkState = "lean-out";
    } else if (this.walkState === "lean-in") {
      if (proxemicRatio <= 1.07) this.walkState = "neutral";
    } else if (this.walkState === "lean-out") {
      if (proxemicRatio >= 0.93) this.walkState = "neutral";
    }

    let walkDepthNorm = 0;
    if (this.walkState === "lean-in") {
      const lin = clamp((proxemicRatio - 1.07) / 0.38, 0, 1);
      walkDepthNorm = Math.pow(lin, clamp(walkDepthExponent, 0.6, 2.8));
    } else if (this.walkState === "lean-out") {
      const lin = clamp((0.93 - proxemicRatio) / 0.32, 0, 1);
      walkDepthNorm = -Math.pow(lin, clamp(walkDepthExponent, 0.6, 2.8));
    }
    const walkDepthDelta = Number((walkDepthNorm - this.prevWalkNorm).toFixed(4));
    this.prevWalkNorm = walkDepthNorm;

    const postureEngagement = areHandsRaisedInPose(pose);
    const bodyGesture: BodyGestureKind =
      this.walkState !== "neutral"
        ? this.walkState
        : (postureEngagement ?? "neutral");

    // 7. Ultra-slow adaptive idle neutral drift tracker (paused during active gestures, calibration, or speech!)
    if (
      adaptiveIdleNeutral &&
      isSystemIdle &&
      !this.calAcc.active &&
      !faceSpeechLocked &&
      faceGesture === "neutral" &&
      this.walkState === "neutral"
    ) {
      const alpha = 0.004;
      if (face && Math.abs(face.yawDeg - this.baseline.faceYawDeg) < 10) {
        this.baseline.faceYawDeg += (face.yawDeg - this.baseline.faceYawDeg) * alpha;
        this.baseline.facePitchDeg += (face.pitchDeg - this.baseline.facePitchDeg) * alpha;
        this.baseline.faceScaleNorm += (face.scaleNorm - this.baseline.faceScaleNorm) * (alpha * 0.5);
        if (face.blendshapes) {
          for (const key of KEY_BLENDSHAPES) {
            const v = face.blendshapes[key];
            if (typeof v === "number" && v < 0.28) {
              const cur = this.baseline.blendshapes[key] ?? 0;
              this.baseline.blendshapes[key] = cur + (v - cur) * alpha;
            }
          }
        }
      }
      if (span !== null && Math.abs(rawRatio - 1) < 0.08) {
        this.baseline.shoulderSpanNorm += (span - this.baseline.shoulderSpanNorm) * (alpha * 0.5);
      }
    }

    return {
      headParallax,
      headSteerPointer,
      faceGesture,
      faceSelectTrigger,
      faceSpeechLocked,
      headShakeSeq: this.headShakeSeq,
      bodyGesture,
      proxemicRatio,
      walkDepthNorm: Number(walkDepthNorm.toFixed(3)),
      walkDepthDelta,
      requiredCapabilityWarning,
    };
  }
}
