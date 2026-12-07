import {
  DEFAULT_CALIBRATION,
  DEFAULT_UX_PROFILE,
  createIdleControls,
  type ActionChannelId,
  type ArenaHitContext,
  type CategoryId,
  type GestureDiagnostics,
  type GestureFsmState,
  type HandAnatomy,
  type SpatialAcousticState,
  type SpatialAffectState,
  type SpatialCalibrationConfig,
  type SpatialControlSignals,
  type SpatialDepthField,
  type SpatialFace,
  type SpatialFlowField,
  type SpatialGestureConnection,
  type SpatialGestureKind,
  type SpatialHand,
  type SpatialLandmark,
  type SpatialPose,
  type SpatialThrowEvent,
  type UxProfileConfig,
  type Vec2,
} from "../protocol";
import { ConnectionLifecycle, HandSlotTracker } from "./connection-lifecycle";
import { FaceBodyGestureEvaluator, type NeutralBaseline } from "./face-body-gestures";
import {
  extractExtendedHandSignals,
  extractHandAnatomy,
  getHandPinchPoint,
  isIndexPointAnatomy,
  isOpenPalmAnatomy,
  isRelaxedOpenHandAim,
  isRelaxedPinchAnatomy,
  isSwipeWaveAnatomy,
  isTrueFourFingerFist,
  remapPointerCoordinates,
} from "./hand-anatomy";
import { SelectablePointerFilter2D } from "./kinematics";
import { OneEuroFilter, OneEuroFilter2D } from "./one-euro";
import { getPoseJoint2D, isLandmarkVisible } from "./pose-rig-schema";
import {
  DEFAULT_ACTION_SHAPERS,
  mergeActionShapers,
} from "../core/serving-controls";
import {
  evaluatePanAcceleration,
  evaluateZoomCurveLog,
  FixationSaccadeFilter2D,
  resolveBodyScaleReference,
} from "./response-curves";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function decodeBase64Bytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  if (typeof atob === "function") {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, "base64"));
}

function sampleDepthGridAtHand(
  depth: SpatialDepthField | null | undefined,
  pt: Vec2,
): number | null {
  if (!depth || !depth.gridBase64 || depth.width < 2 || depth.height < 2) return null;
  const bytes = decodeBase64Bytes(depth.gridBase64);
  const w = depth.width;
  const h = depth.height;
  if (bytes.length < w * h) return null;
  const cx = clamp(Math.round(pt.x * (w - 1)), 0, w - 1);
  const cy = clamp(Math.round(pt.y * (h - 1)), 0, h - 1);
  let sum = 0;
  let peak = 0;
  let count = 0;
  for (let dy = -1; dy <= 1; dy++) {
    const y = cy + dy;
    if (y < 0 || y >= h) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const x = cx + dx;
      if (x < 0 || x >= w) continue;
      const v = bytes[y * w + x] / 255;
      sum += v;
      if (v > peak) peak = v;
      count++;
    }
  }
  if (count === 0) return null;
  // Blend peak & mean inside 3x3 palm patch so fingers never miss the foreground hand peak
  return clamp(peak * 0.6 + (sum / count) * 0.4, 0, 1);
}

function dist2(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function applyDeadzone(v: number, dz: number): number {
  const abs = Math.abs(v);
  if (abs <= dz) return 0;
  return Math.sign(v) * clamp((abs - dz) / Math.max(0.05, 1 - dz), 0, 1);
}

/**
 * Extracts normalized hand geometry metrics (palm center, index tip, pinch
 * distance, scale, finger openness, plus 3D/2D biomechanical anatomy) from
 * standard 21-point landmarks.
 */
export function buildSpatialHandFromLandmarks(params: {
  id: string;
  handedness: "Left" | "Right" | "Unknown";
  score: number;
  landmarks: SpatialLandmark[];
  worldLandmarks?: SpatialLandmark[];
  manoPose?: number[];
  mirrorX?: boolean;
  aspectRatio?: number;
  engineId?: string;
}): SpatialHand {
  const mirrorX = params.mirrorX ?? false;
  const pts: SpatialLandmark[] = params.landmarks.map((lm) => ({
    ...lm,
    x: mirrorX ? 1 - lm.x : lm.x,
  }));

  const wrist = pts[0] ?? { x: 0.5, y: 0.5, z: 0 };
  const thumbTip = pts[4] ?? wrist;
  const indexMcp = pts[5] ?? wrist;
  const indexTip = pts[8] ?? wrist;
  const middleMcp = pts[9] ?? wrist;
  const middleTip = pts[12] ?? wrist;
  const ringMcp = pts[13] ?? wrist;
  const ringTip = pts[16] ?? wrist;
  const pinkyMcp = pts[17] ?? wrist;
  const pinkyTip = pts[20] ?? wrist;

  const palmCenter: Vec2 = {
    x: (wrist.x + indexMcp.x + middleMcp.x + ringMcp.x + pinkyMcp.x) / 5,
    y: (wrist.y + indexMcp.y + middleMcp.y + ringMcp.y + pinkyMcp.y) / 5,
  };

  const scaleNorm = Math.max(0.035, dist2(wrist, middleMcp));
  const pinchDistance = dist2(thumbTip, indexTip);

  const fingerRatios = [
    dist2(wrist, indexTip) / scaleNorm,
    dist2(wrist, middleTip) / scaleNorm,
    dist2(wrist, ringTip) / scaleNorm,
    dist2(wrist, pinkyTip) / scaleNorm,
  ];
  const avgRatio = fingerRatios.reduce((a, b) => a + b, 0) / fingerRatios.length;
  const openness = clamp((avgRatio - 1.08) / 0.92, 0, 1);

  const baseHand: SpatialHand = {
    id: params.id,
    handedness: params.handedness,
    score: params.score,
    landmarks: pts,
    worldLandmarks: params.worldLandmarks,
    manoPose: params.manoPose,
    pinchDistance,
    openness,
    palmCenter,
    indexTip: { x: indexTip.x, y: indexTip.y },
    scaleNorm,
    engineId: params.engineId,
  };

  const anatomy = extractHandAnatomy(baseHand, {
    aspectRatio: params.aspectRatio ?? 16 / 9,
    mirrored: mirrorX,
  });
  const ext = extractExtendedHandSignals(baseHand, params.aspectRatio ?? 16 / 9, mirrorX);
  return {
    ...baseHand,
    fingerCurls: anatomy.fingerCurls,
    pinchRatio: anatomy.pinchRatio,
    palmFacing: anatomy.palmFacing,
    inEngagementZone: !anatomy.inRestZone,
    pinchDistances: ext.pinchDistances,
    wristRollDeg: ext.wristRollDeg,
    fingerFlexionDeg: ext.fingerFlexionDeg,
  };
}

interface TimestampedPoint {
  t: number;
  x: number;
  y: number;
}

/**
 * SpatialGestureEngine v2 — Universal, Engine-Agnostic Temporal FSM + HCI Stabilizer.
 *
 * Works identically on ANY incoming `SpatialHand` (MediaPipe WebGPU, Apple Vision ANE 60fps,
 * RTMW3D 133-pt, or synthetic) by running `extractHandAnatomy()` per frame:
 * - Disjoint 4-finger 3D curl classification (Point NEVER hijacks Fist!)
 * - Scale-invariant `pinchRatio` with Schmitt-trigger hysteresis
 * - Ergonomic Comfort-Box remapping + Rest-Zone & Palm-Normal Midas Touch shields
 * - 120ms pre-pinch aim ring buffer (Heisenberg click stabilization)
 * - 250ms motion velocity ring buffer (50ms pre-release lookback throwing physics vs soft drop)
 * - 140ms Bimanual Entry Grace (2 hands present -> Hand 1 pinching doesn't misfire 1-hand click)
 * - Post-release transition cooldowns (120–220ms) & 240ms tracking dropout grace
 * - Composable per-channel gating & swappable bindings (including 478-pt Iris Eye-Gaze Aim!)
 */
/** Everything `SpatialGestureEngine.update()` reads besides its own state. */
export interface GestureEngineUpdateParams {
  hands: SpatialHand[];
  face?: SpatialFace | null;
  pose?: SpatialPose | null;
  depth?: SpatialDepthField | null;
  motionFlow?: SpatialFlowField | null;
  acoustic?: SpatialAcousticState | null;
  affect?: SpatialAffectState | null;
  timestampMs: number;
  calibration?: SpatialCalibrationConfig;
  uxProfile?: UxProfileConfig;
  aspectRatio?: number;
  mirrored?: boolean;
  hitContext?: ArenaHitContext;
}

/** The engine calls that change its state, as an engine tape records them. */
export type GestureEngineTapCall = "update" | "reset" | "resetCategoryTransients" | "startNeutralCalibration";

/**
 * Sees every state-changing call from outside the engine, before it runs (`onCall`, arguments not yet
 * mutated: `update()` fills in fields on the hands it's given) and each update's result (`onResult`).
 */
export interface GestureEngineTap {
  onCall(kind: GestureEngineTapCall, args: unknown): void;
  onResult(controls: SpatialControlSignals): void;
}

export class SpatialGestureEngine {
  private taps: GestureEngineTap[] = [];
  /** >0 while the engine is inside a call: nested calls are part of that call, not new ones. */
  private tapDepth = 0;
  private pointerFilter = new SelectablePointerFilter2D();
  private gazeFilter = new OneEuroFilter2D(0.85, 0.045);
  private fixationGazeFilter = new FixationSaccadeFilter2D();
  private spanFilter = new OneEuroFilter(3.8, 7.5);
  private depthPokeFilter = new OneEuroFilter(2.4, 0.18);
  private primaryPinchFilter = new OneEuroFilter(14.0, 8.0, 14.0);
  private secondaryPinchFilter = new OneEuroFilter(14.0, 8.0, 14.0);
  private faceBody = new FaceBodyGestureEvaluator();
  private lifecycle = new ConnectionLifecycle();
  private slotTracker = new HandSlotTracker();
  private activeSingleHandSlot: 0 | 1 | null = null;

  private lastTimestampMs = -Infinity;
  private lastSeenHandMs = -Infinity;
  private prevPrimaryPinchRatio: number | null = null;
  private prevSecondaryPinchRatio: number | null = null;
  private prevPrimaryRawSig: string | null = null;
  private prevSecondaryRawSig: string | null = null;
  private prevPrimaryUniqueAtMs = -Infinity;
  private prevSecondaryUniqueAtMs = -Infinity;
  private prevPrimaryPinchVel = 0;
  private prevSecondaryPinchVel = 0;
  private wasPrimaryInRest = false;
  private wasSecondaryInRest = false;
  private lastConnection: SpatialGestureConnection | null = null;

  // Temporal FSM & transition cooldown state
  private fsmState: GestureFsmState = "idle";
  private activeGesture: SpatialGestureKind = "idle";
  private activeChannel: ActionChannelId | null = null;
  private armingCandidate: SpatialGestureKind | null = null;
  private armingSinceMs: number | null = null;
  private cooldownUntilMs = -Infinity;
  private cooldownReason: string | null = null;

  // Bimanual 2-hand entry grace & anthropometric anchored zoom state
  private bimanualGraceSinceMs: number | null = null;
  private twoHandArmingSpan: number | null = null;
  private twoHandPrevSpan: number | null = null;
  private twoHandAnchorSpan: number | null = null;
  private twoHandAnchorUnit: number | null = null;
  private twoHandAnchorSource = "default";
  private twoHandPrevLogZoom = 0;
  private twoHandActive = false;
  private twoHandBothLowSinceMs: number | null = null;
  private twoHandLastPtA: Vec2 | null = null;
  private twoHandLastPtB: Vec2 | null = null;
  private twoHandLastMult = 1;
  private twoHandLastBand: "deadzone" | "fine" | "head" | "shoulder" | "wide" = "deadzone";

  // Pinch / Drag / Grab / Throw state
  private pinchLatched = false;
  private pinchStartedMs: number | null = null;
  private pinchStartPtr: Vec2 | null = null;
  private pinchConvertedToDrag = false;
  private pinchGrabbingObject = false;
  private lastTapMs = -Infinity;
  private primaryTapSeq = 0;

  private fistLatched = false;
  private fistGrabbingObject = false;
  private grabAnchor: Vec2 | null = null;
  private panAnchorViewport: Vec2 | null = null;
  private prevDragPos: Vec2 | null = null;

  // Open-palm / Swipe-away close state
  private openPalmSinceMs: number | null = null;
  private openPalmFired = false;
  private lastSwipeMs = -Infinity;
  private dismissSeq = 0;
  private resetViewSeq = 0;

  // Dwell-to-select state
  private dwellAnchor: Vec2 | null = null;
  private dwellSinceMs: number | null = null;
  private dwellCooldownUntilMs = -Infinity;

  // Relative trackpad anchor
  private prevTrackpadRaw: Vec2 | null = null;
  private trackpadCursor: Vec2 = { x: 0.5, y: 0.5 };

  // Heisenberg pre-pinch aim freeze ring buffer (150ms) + consumed latch & smooth unfreeze glide
  private aimHistory: TimestampedPoint[] = [];
  private heisenbergFrozenPtr: Vec2 | null = null;
  private heisenbergFrozenAtMs = 0;
  private heisenbergFreezeConsumed = false;
  private heisenbergUnfreezeFrom: Vec2 | null = null;
  private heisenbergUnfreezeAtMs = 0;
  private lastGazeCalAtMs = 0;
  private depthPokeBaseline: number | null = null;
  private depthPokeEnteredAtMs = -Infinity;
  private depthPokeSettleUntilMs = -Infinity;
  private depthPokeUsedDense: boolean | null = null;
  private depthPokePrevZ: number | null = null;
  private depthPokePrevAtMs = 0;
  private depthPokePeakVel = 0;
  private depthPokePeakVelAtMs = 0;
  private depthPokeLatched = false;
  private depthPokePeak = 0;
  private depthPokeFrozenPtr: Vec2 | null = null;
  private depthPokeFrozenAtMs = 0;
  private lastPinchDriftPx: number | null = null;
  private lastActivationLatencyMs: number | null = null;

  // 250ms hand velocity ring buffer for 50ms lookback throwing physics
  private motionHistory: TimestampedPoint[] = [];
  private throwSeq = 0;
  private latestThrowEvent: SpatialThrowEvent | null = null;

  // Smoothed continuous outputs
  private smoothPanX = 0;
  private smoothPanY = 0;
  private smoothScaleVel = 0;
  private lastPointer: { x: number; y: number; confidence: number } | null = null;
  private lastAcousticTriggerAtMs = 0;
  private lastAffectNodSeq = 0;
  private lastAffectShakeSeq = 0;
  private lastFaceBodyShakeSeq = 0;
  private lastDismissMs = -Infinity;
  private chordLatched: Record<"middle" | "ring" | "pinky", boolean> = {
    middle: false,
    ring: false,
    pinky: false,
  };
  private faceTrigLatched = { cheekPuff: false, jawDrop: false, winkLeft: false, winkRight: false };
  private wristRollPrevDeg: number | null = null;
  private lastYamnetTapMs = -Infinity;
  private lastFlowBrakeMs = -Infinity;
  private pinchOscHistory: Array<{ t: number; v: number }> = [];

  getNeutralBaseline(): NeutralBaseline {
    return this.faceBody.getBaseline();
  }

  isCalibratingNeutral(): boolean {
    return this.faceBody.isCalibrating();
  }

  getNeutralCalibrationProgress(nowMs: number): number {
    return this.faceBody.getCalibrationProgress(nowMs);
  }

  startNeutralCalibration(nowMs: number, durationMs = 2000, leadInMs = 0): void {
    if (this.taps.length) this.tapCall("startNeutralCalibration", [nowMs, durationMs, leadInMs]);
    this.faceBody.startNeutralCalibration(nowMs, durationMs, leadInMs);
  }

  /**
   * Resets ONLY the temporal smoother/baseline buffers associated with `categoryId`
   * when switching models mid-session, so stale coordinates from the previous model
   * never bleed into the newly selected model while sibling categories stay uninterrupted.
   */
  resetCategoryTransients(categoryId: CategoryId): void {
    if (this.taps.length) this.tapCall("resetCategoryTransients", [categoryId]);
    if (categoryId === "hands") {
      this.pointerFilter.reset();
      this.spanFilter.reset();
      this.primaryPinchFilter.reset();
      this.secondaryPinchFilter.reset();
      this.lifecycle.reset();
      this.slotTracker.reset();
      this.activeSingleHandSlot = null;
      this.lastConnection = null;
      this.prevPrimaryPinchRatio = null;
      this.prevSecondaryPinchRatio = null;
      this.pinchLatched = false;
      this.fistLatched = false;
      this.twoHandActive = false;
      this.twoHandArmingSpan = null;
      this.twoHandPrevSpan = null;
      this.twoHandAnchorSpan = null;
      this.twoHandAnchorUnit = null;
      this.twoHandAnchorSource = "default";
      this.twoHandPrevLogZoom = 0;
      this.twoHandBothLowSinceMs = null;
      this.twoHandLastPtA = null;
      this.twoHandLastPtB = null;
      this.twoHandLastMult = 1;
      this.twoHandLastBand = "deadzone";
      this.panAnchorViewport = null;
      this.heisenbergFrozenPtr = null;
      this.heisenbergFrozenAtMs = 0;
      this.heisenbergFreezeConsumed = false;
      this.heisenbergUnfreezeFrom = null;
      this.heisenbergUnfreezeAtMs = 0;
      this.aimHistory = [];
      this.motionHistory = [];
      this.prevTrackpadRaw = null;
      this.smoothPanX = 0;
      this.smoothPanY = 0;
      this.smoothScaleVel = 0;
    } else if (categoryId === "face") {
      this.gazeFilter.reset();
      this.fixationGazeFilter.reset();
      this.faceBody.reset();
      this.lastFaceBodyShakeSeq = 0;
    } else if (categoryId === "pose") {
      this.faceBody.reset();
    } else if (categoryId === "depth") {
      this.depthPokeFilter.reset();
      this.depthPokeBaseline = null;
      this.depthPokeEnteredAtMs = -Infinity;
      this.depthPokeSettleUntilMs = -Infinity;
      this.depthPokeUsedDense = null;
      this.depthPokePrevZ = null;
      this.depthPokePrevAtMs = 0;
      this.depthPokePeakVel = 0;
      this.depthPokePeakVelAtMs = 0;
      this.depthPokeLatched = false;
      this.depthPokePeak = 0;
      this.depthPokeFrozenPtr = null;
      this.depthPokeFrozenAtMs = 0;
    }
  }

  reset(): void {
    if (this.taps.length) this.tapCall("reset", []);
    this.pointerFilter.reset();
    this.gazeFilter.reset();
    this.fixationGazeFilter.reset();
    this.spanFilter.reset();
    this.depthPokeFilter.reset();
    this.primaryPinchFilter.reset();
    this.secondaryPinchFilter.reset();
    this.faceBody.reset();
    this.lastFaceBodyShakeSeq = 0;
    this.lifecycle.reset();
    this.slotTracker.reset();
    this.activeSingleHandSlot = null;
    this.lastConnection = null;
    this.depthPokeBaseline = null;
    this.depthPokeEnteredAtMs = -Infinity;
    this.depthPokeSettleUntilMs = -Infinity;
    this.depthPokeUsedDense = null;
    this.depthPokePrevZ = null;
    this.depthPokePrevAtMs = 0;
    this.depthPokePeakVel = 0;
    this.depthPokePeakVelAtMs = 0;
    this.depthPokeLatched = false;
    this.depthPokePeak = 0;
    this.depthPokeFrozenPtr = null;
    this.depthPokeFrozenAtMs = 0;
    this.lastTimestampMs = -Infinity;
    this.lastSeenHandMs = -Infinity;
    this.prevPrimaryPinchRatio = null;
    this.prevSecondaryPinchRatio = null;
    this.prevPrimaryRawSig = null;
    this.prevSecondaryRawSig = null;
    this.prevPrimaryUniqueAtMs = -Infinity;
    this.prevSecondaryUniqueAtMs = -Infinity;
    this.prevPrimaryPinchVel = 0;
    this.prevSecondaryPinchVel = 0;
    this.wasPrimaryInRest = false;
    this.wasSecondaryInRest = false;
    this.fsmState = "idle";
    this.activeGesture = "idle";
    this.activeChannel = null;
    this.armingCandidate = null;
    this.armingSinceMs = null;
    this.cooldownUntilMs = -Infinity;
    this.cooldownReason = null;
    this.bimanualGraceSinceMs = null;
    this.twoHandArmingSpan = null;
    this.twoHandPrevSpan = null;
    this.twoHandAnchorSpan = null;
    this.twoHandAnchorUnit = null;
    this.twoHandAnchorSource = "default";
    this.twoHandPrevLogZoom = 0;
    this.twoHandActive = false;
    this.twoHandBothLowSinceMs = null;
    this.twoHandLastPtA = null;
    this.twoHandLastPtB = null;
    this.twoHandLastMult = 1;
    this.twoHandLastBand = "deadzone";
    this.pinchLatched = false;
    this.pinchStartedMs = null;
    this.pinchStartPtr = null;
    this.pinchConvertedToDrag = false;
    this.pinchGrabbingObject = false;
    this.fistLatched = false;
    this.fistGrabbingObject = false;
    this.grabAnchor = null;
    this.panAnchorViewport = null;
    this.prevDragPos = null;
    this.openPalmSinceMs = null;
    this.openPalmFired = false;
    this.dwellAnchor = null;
    this.dwellSinceMs = null;
    this.dwellCooldownUntilMs = -Infinity;
    this.prevTrackpadRaw = null;
    this.trackpadCursor = { x: 0.5, y: 0.5 };
    this.aimHistory = [];
    this.heisenbergFrozenPtr = null;
    this.heisenbergFrozenAtMs = 0;
    this.heisenbergFreezeConsumed = false;
    this.heisenbergUnfreezeFrom = null;
    this.heisenbergUnfreezeAtMs = 0;
    this.lastPinchDriftPx = null;
    this.lastActivationLatencyMs = null;
    this.motionHistory = [];
    this.latestThrowEvent = null;
    this.smoothPanX = 0;
    this.smoothPanY = 0;
    this.smoothScaleVel = 0;
    this.lastPointer = null;
    this.chordLatched = { middle: false, ring: false, pinky: false };
    this.faceTrigLatched = { cheekPuff: false, jawDrop: false, winkLeft: false, winkRight: false };
    this.wristRollPrevDeg = null;
    this.pinchOscHistory = [];
  }

  private pushAimHistory(t: number, x: number, y: number): void {
    this.aimHistory.push({ t, x, y });
    while (this.aimHistory.length > 0 && t - this.aimHistory[0].t > 160) {
      this.aimHistory.shift();
    }
  }

  private lookupAimBefore(now: number, lookbackMs = 60): Vec2 | null {
    if (this.aimHistory.length === 0) return null;
    const targetT = now - lookbackMs;
    let best = this.aimHistory[0];
    let bestDiff = Math.abs(best.t - targetT);
    for (let i = 1; i < this.aimHistory.length; i++) {
      const d = Math.abs(this.aimHistory[i].t - targetT);
      if (d <= bestDiff) {
        best = this.aimHistory[i];
        bestDiff = d;
      }
    }
    return { x: best.x, y: best.y };
  }

  private pushMotionHistory(t: number, x: number, y: number): void {
    this.motionHistory.push({ t, x, y });
    while (this.motionHistory.length > 0 && t - this.motionHistory[0].t > 260) {
      this.motionHistory.shift();
    }
  }

  /**
   * Meta Quest / XR 50ms Lookback Velocity Buffer:
   * Scans the motion ring buffer ~30–110ms PRIOR to release to extract the true peak
   * throwing velocity before finger-opening deceleration ("sticky object" fix!).
   */
  private computeLookbackThrowVelocity(now: number, origin: Vec2): SpatialThrowEvent {
    let peakVx = 0;
    let peakVy = 0;
    let peakSpeed = 0;

    // Look back 30..120ms prior to release for the cleanest pre-opening peak velocity
    for (let i = this.motionHistory.length - 1; i >= 1; i--) {
      const b = this.motionHistory[i];
      const ageMs = now - b.t;
      if (ageMs < 20) continue; // skip the noisy frame right at finger opening
      if (ageMs > 140) break;
      // Find a sample ~35..75ms earlier than b
      for (let j = i - 1; j >= 0; j--) {
        const a = this.motionHistory[j];
        const dtMs = b.t - a.t;
        if (dtMs < 24) continue;
        if (dtMs > 90) break;
        const dtSec = dtMs / 1000;
        const vx = (b.x - a.x) / dtSec;
        const vy = (b.y - a.y) / dtSec;
        const spd = Math.hypot(vx, vy);
        if (spd > peakSpeed) {
          peakSpeed = spd;
          peakVx = vx;
          peakVy = vy;
        }
        break;
      }
    }

    // Fallback to most recent velocity window if clip was very short (< 60ms)
    if (peakSpeed === 0 && this.motionHistory.length >= 2) {
      const last = this.motionHistory[this.motionHistory.length - 1];
      const prev = this.motionHistory[Math.max(0, this.motionHistory.length - 3)];
      const dtSec = (last.t - prev.t) / 1000;
      if (dtSec > 0.008) {
        peakVx = (last.x - prev.x) / dtSec;
        peakVy = (last.y - prev.y) / dtSec;
        peakSpeed = Math.hypot(peakVx, peakVy);
      }
    }

    const isThrow = peakSpeed >= 0.35;
    this.throwSeq += 1;
    const ev: SpatialThrowEvent = {
      seq: this.throwSeq,
      velocity: isThrow
        ? { x: clamp(peakVx, -4.5, 4.5), y: clamp(peakVy, -4.5, 4.5) }
        : { x: 0, y: 0 },
      speed: Number(peakSpeed.toFixed(3)),
      isThrow,
      origin: { ...origin },
    };
    this.latestThrowEvent = ev;
    return ev;
  }

  private getRecentHandSpeed(now: number): number {
    if (this.motionHistory.length < 2) return 0;
    const last = this.motionHistory[this.motionHistory.length - 1];
    for (let i = this.motionHistory.length - 2; i >= 0; i--) {
      const a = this.motionHistory[i];
      const dtMs = last.t - a.t;
      if (dtMs >= 25 && now - a.t <= 140) {
        return Math.hypot(last.x - a.x, last.y - a.y) / (dtMs / 1000);
      }
    }
    return 0;
  }

  private detectLateralSwipeAway(now: number): boolean {
    if (now - this.lastSwipeMs < 480 || this.motionHistory.length < 3) return false;
    const last = this.motionHistory[this.motionHistory.length - 1];
    for (let i = this.motionHistory.length - 2; i >= 0; i--) {
      const a = this.motionHistory[i];
      const dtMs = last.t - a.t;
      if (dtMs < 55) continue;
      if (dtMs > 230) break;
      const dx = last.x - a.x;
      const dy = last.y - a.y;
      const vx = Math.abs(dx) / (dtMs / 1000);
      const vy = Math.abs(dy) / (dtMs / 1000);
      if (Math.abs(dx) >= 0.16 && vx >= 1.65 && vx > vy * 1.75) {
        this.lastSwipeMs = now;
        return true;
      }
    }
    return false;
  }

  private enterCooldown(now: number, durationMs: number, reason: string): void {
    this.cooldownUntilMs = Math.max(this.cooldownUntilMs, now + durationMs);
    this.cooldownReason = reason;
    this.fsmState = "cooldown";
    this.armingCandidate = null;
    this.armingSinceMs = null;
  }

  private computeUnifiedHandPointer(
    hand: SpatialHand,
    profile: UxProfileConfig,
  ): Vec2 {
    const bindings = profile.bindings;
    let raw: Vec2;
    if (bindings.aim === "palm-center") {
      raw = hand.palmCenter;
    } else if (bindings.aim === "index-ray") {
      raw = hand.indexTip;
    } else {
      // "relaxed-hand": unified knuckle-weighted anchor — steady during thumb-index pinch, zero teleport!
      const idxMcp = hand.landmarks[5] ?? hand.palmCenter;
      raw = {
        x: idxMcp.x * 0.62 + hand.indexTip.x * 0.38,
        y: idxMcp.y * 0.62 + hand.indexTip.y * 0.38,
      };
    }

    if (profile.pointerMapping === "relative-trackpad") {
      if (this.prevTrackpadRaw) {
        const dx = (raw.x - this.prevTrackpadRaw.x) * 1.55;
        const dy = (raw.y - this.prevTrackpadRaw.y) * 1.55;
        this.trackpadCursor = {
          x: clamp(this.trackpadCursor.x + dx, 0, 1),
          y: clamp(this.trackpadCursor.y + dy, 0, 1),
        };
      }
      this.prevTrackpadRaw = { ...raw };
      return this.trackpadCursor;
    }

    this.prevTrackpadRaw = null;
    return remapPointerCoordinates(raw, profile.pointerMapping, profile.comfortBox);
  }

  /**
   * Record every call that changes this engine (engine tape, src/runtime/engine-tape.ts) so a replay
   * through a fresh engine reproduces live output exactly. Returns the function that detaches it.
   */
  addTap(tap: GestureEngineTap): () => void {
    this.taps = [...this.taps, tap];
    return () => {
      this.taps = this.taps.filter((t) => t !== tap);
    };
  }

  private tapCall(kind: GestureEngineTapCall, args: unknown): void {
    if (this.tapDepth > 0) return;
    for (const t of this.taps) t.onCall(kind, args);
  }

  update(params: GestureEngineUpdateParams): SpatialControlSignals {
    const taps = this.taps;
    if (!taps.length || this.tapDepth > 0) return this.updateUntapped(params);
    for (const t of taps) t.onCall("update", params);
    this.tapDepth++;
    let out: SpatialControlSignals;
    try {
      out = this.updateUntapped(params);
    } finally {
      this.tapDepth--;
    }
    for (const t of taps) t.onResult(out);
    return out;
  }

  private updateUntapped(params: GestureEngineUpdateParams): SpatialControlSignals {
    const cal = params.calibration ?? DEFAULT_CALIBRATION;
    const shapers = mergeActionShapers(DEFAULT_ACTION_SHAPERS, cal.actionShapers);
    const profile = params.uxProfile ?? DEFAULT_UX_PROFILE;
    const enabled = profile.enabledChannels;
    const bindings = profile.bindings;
    const now = params.timestampMs;
    const aspectRatio = params.aspectRatio ?? 16 / 9;
    const mirrored = params.mirrored ?? cal.mirrorX;
    const hitCtx = params.hitContext;

    const dtSec =
      this.lastTimestampMs > -Infinity
        ? clamp((now - this.lastTimestampMs) / 1000, 0.004, 0.25)
        : 1 / 60;
    this.lastTimestampMs = now;
    const stabilizeMotion = cal.stabilizeSkyMotion === true;
    this.pointerFilter.configure(
      cal.kinematicFilter ?? "one-euro",
      stabilizeMotion ? Math.min(cal.minCutoffHz, 0.72) : cal.minCutoffHz,
      stabilizeMotion ? Math.min(cal.betaSpeed, 0.05) : cal.betaSpeed,
    );

    // Empirically calibrated physical skin-to-skin pinch thresholds (validated across 1,704f real video):
    //   True pinches live at 0.05–0.17 (Vision/MP palm-plane 2D); soft relaxed palms sit at 0.30–0.48.
    //   Default cal.pinchThreshold = 0.055 -> enter = 0.23 / exit = 0.29 (zero soft-palm false triggers,
    //   crisp 0–1 frame unpinch release without requiring wide finger splay!).
    const pinchEnterRatio = clamp(0.14 + (cal.pinchThreshold - 0.03) * 3.6, 0.14, 0.30);
    const pinchExitRatio = clamp(pinchEnterRatio * 1.26, pinchEnterRatio + 0.05, 0.36);
    const pinchVelExitRatio = clamp(pinchEnterRatio + 0.015, 0.155, 0.315);
    const getPinchThresholds = () => ({
      enter: pinchEnterRatio,
      exit: pinchExitRatio,
      velExit: pinchVelExitRatio,
    });

    // 1. Evaluate calibrated Face, Head, Eye-Gaze & Body Proxemics
    const wantsFaceBlendshapes =
      enabled.select &&
      (bindings.select === "wink" ||
        bindings.select === "wink-left" ||
        bindings.select === "wink-right" ||
        bindings.select === "brow-raise" ||
        bindings.select === "cheek-puff-trigger" ||
        bindings.select === "jaw-drop-trigger");
    const wantsEyeGaze =
      (enabled.aim && bindings.aim === "eye-gaze") ||
      (enabled.select && bindings.select === "gaze-pinch");
    const fb = this.faceBody.update({
      face: params.face,
      pose: params.pose,
      depth: params.depth,
      timestampMs: now,
      isSystemIdle: this.activeGesture === "idle" && !this.pinchLatched && !this.fistLatched,
      adaptiveIdleNeutral: profile.adaptiveIdleNeutral,
      wantsFaceBlendshapes,
      wantsEyeGaze,
      walkDepthBinding: bindings.walkDepth,
      headSteerDeadzoneDeg: shapers.gaze.headSteerDeadzoneDeg,
      headSteerExponent: shapers.gaze.headSteerExponent,
      walkDepthExponent: shapers.walkDepthExponent,
    });

    // Walk-forward / Step-back channel output
    const walkDepthNorm = enabled.walkDepth ? fb.walkDepthNorm : 0;
    const walkDepthDelta = enabled.walkDepth ? fb.walkDepthDelta : 0;
    const walkZoomVel =
      enabled.zoom && bindings.zoom === "walk-depth" && Math.abs(fb.walkDepthNorm) > 0.04
        ? clamp(fb.walkDepthNorm * 0.85 * cal.zoomGain, -1, 1)
        : 0;

    // Eye-Gaze or Head-Steer independent pointer (works even with hands resting in lap — VisionOS!)
    let nonHandPointer: { x: number; y: number; confidence: number } | null = null;
    if (wantsEyeGaze && params.face?.gaze?.screenNorm) {
      const g = params.face.gaze.screenNorm;
      const base = this.faceBody.getBaseline();
      if (base.calibrated && base.calibratedAtMs !== this.lastGazeCalAtMs) {
        this.lastGazeCalAtMs = base.calibratedAtMs;
        this.gazeFilter.reset();
        this.fixationGazeFilter.reset();
      }
      // Apple Vision ANE aligns with our realistic 34°/24° full-screen monitor FOV window
      const isAvFace = params.face.engineId === "backend:apple-vision-face";
      const rawGx = isAvFace ? clamp(0.5 + params.face.gaze.yawDeg / 34, 0.01, 0.99) : g.x;
      const rawGy = isAvFace ? clamp(0.5 - params.face.gaze.pitchDeg / 24, 0.01, 0.99) : g.y;
      const centeredGx = base.calibrated ? rawGx - (base.gazeScreenX - 0.5) : rawGx;
      const centeredGy = base.calibrated ? rawGy - (base.gazeScreenY - 0.5) : rawGy;
      const gx = clamp(0.5 + (centeredGx - 0.5) * shapers.gaze.gainX, 0.01, 0.99);
      const gy = clamp(0.5 + (centeredGy - 0.5) * shapers.gaze.gainY, 0.01, 0.99);
      const filteredGaze = this.fixationGazeFilter.filter(gx, gy, now, {
        enabled: shapers.gaze.fixationLockEnabled,
        saccadeJumpThreshold: shapers.gaze.saccadeJumpThreshold,
      });
      nonHandPointer = {
        x: clamp(filteredGaze.x, 0, 1),
        y: clamp(filteredGaze.y, 0, 1),
        confidence: params.face.gaze.confidence,
      };
    } else if (enabled.aim && (bindings.aim === "head-steer" || bindings.aim === "eye-gaze") && fb.headSteerPointer) {
      const filteredHead = this.gazeFilter.filter(fb.headSteerPointer.x, fb.headSteerPointer.y, now);
      nonHandPointer = {
        x: clamp(filteredHead.x, 0, 1),
        y: clamp(filteredHead.y, 0, 1),
        confidence: bindings.aim === "head-steer" ? 0.9 : 0.65,
      };
    }

    // Persistent 2-slot spatial matching prevents MediaPipe/Apple Vision array swaps from
    // crossing prevPinchRatio history or teleporting active 1-hand drags / 2-hand zoom bands!
    const matchedHands = this.slotTracker.match(params.hands, now);
    const seenSlots = new Set<0 | 1>();
    const analyzed = matchedHands.map(({ hand, slot }) => {
      seenSlots.add(slot);
      const prevRatio = slot === 0 ? this.prevPrimaryPinchRatio : this.prevSecondaryPinchRatio;
      const wasRest = slot === 0 ? this.wasPrimaryInRest : this.wasSecondaryInRest;
      const anatomy = extractHandAnatomy(hand, {
        aspectRatio,
        mirrored,
        comfortBox: profile.comfortBox,
        restZoneBottomY: profile.restZoneBottomY,
        prevPinchRatio: prevRatio,
        dtSec,
        wasInRestZone: wasRest,
        ignoreAllZeroVisibility: cal.ignoreAllZeroVisibility === true,
        pointingNeedsStraightFinger: cal.pointingNeedsStraightFinger === true,
      });
      // Fast adaptive One-Euro smoothing on pinchRatio kills single-frame landmark chatter
      // around the enter/exit threshold while keeping <4ms lag on brisk deliberate pinches!
      // Preserve pinchClosingVel across duplicate cached backend frames so fastDeliberateRelease
      // never collapses to 0.0 velocity when rAF outpaces backend inference!
      const pinchFilter = slot === 0 ? this.primaryPinchFilter : this.secondaryPinchFilter;
      const prevRawSig = slot === 0 ? this.prevPrimaryRawSig : this.prevSecondaryRawSig;
      const prevUniqueAt = slot === 0 ? this.prevPrimaryUniqueAtMs : this.prevSecondaryUniqueAtMs;
      const prevVel = slot === 0 ? this.prevPrimaryPinchVel : this.prevSecondaryPinchVel;
      const rawSig = `${anatomy.pinchRatio.toFixed(4)}:${hand.palmCenter.x.toFixed(4)}:${hand.palmCenter.y.toFixed(4)}`;
      const isCachedRepeat = prevRawSig !== null && rawSig === prevRawSig && prevRatio !== null && now - prevUniqueAt < 120;

      let smoothedPinchRatio: number;
      if (isCachedRepeat && prevRatio !== null) {
        smoothedPinchRatio = prevRatio;
        anatomy.pinchRatio = smoothedPinchRatio;
        anatomy.pinchClosingVel = Number((prevVel * 0.88).toFixed(2));
      } else {
        smoothedPinchRatio = Number(clamp(pinchFilter.filter(anatomy.pinchRatio, now), 0, 4).toFixed(3));
        anatomy.pinchRatio = smoothedPinchRatio;
        const dtUnique = Number.isFinite(prevUniqueAt) ? (now - prevUniqueAt) / 1000 : dtSec;
        if (prevRatio != null && dtUnique > 0.002 && dtUnique < 0.35) {
          anatomy.pinchClosingVel = Number(((smoothedPinchRatio - prevRatio) / dtUnique).toFixed(2));
        }
        if (slot === 0) {
          this.prevPrimaryRawSig = rawSig;
          this.prevPrimaryUniqueAtMs = now;
        } else {
          this.prevSecondaryRawSig = rawSig;
          this.prevSecondaryUniqueAtMs = now;
        }
      }
      if (slot === 0) {
        this.prevPrimaryPinchRatio = smoothedPinchRatio;
        this.prevPrimaryPinchVel = anatomy.pinchClosingVel;
        this.wasPrimaryInRest = anatomy.inRestZone;
      } else {
        this.prevSecondaryPinchRatio = smoothedPinchRatio;
        this.prevSecondaryPinchVel = anatomy.pinchClosingVel;
        this.wasSecondaryInRest = anatomy.inRestZone;
      }
      return { hand, anatomy, slot };
    });
    if (!seenSlots.has(0)) {
      this.primaryPinchFilter.reset();
      this.prevPrimaryPinchRatio = null;
      this.prevPrimaryRawSig = null;
      this.prevPrimaryUniqueAtMs = -Infinity;
      this.prevPrimaryPinchVel = 0;
    }
    if (!seenSlots.has(1)) {
      this.secondaryPinchFilter.reset();
      this.prevSecondaryPinchRatio = null;
      this.prevSecondaryRawSig = null;
      this.prevSecondaryUniqueAtMs = -Infinity;
      this.prevSecondaryPinchVel = 0;
    }

    const primaryAnatomy: HandAnatomy | null = analyzed[0]?.anatomy ?? null;
    const secondaryAnatomy: HandAnatomy | null = analyzed[1]?.anatomy ?? null;

    // Both-hands-dropped escape hatch for active 2-hand zoom immunity (y > 0.94 for > 200ms)
    let zoomBothHandsDropped = false;
    if (this.twoHandActive && analyzed.length >= 2) {
      const bothVeryLow =
        analyzed[0].hand.palmCenter.y > 0.94 && analyzed[1].hand.palmCenter.y > 0.94;
      if (bothVeryLow) {
        if (this.twoHandBothLowSinceMs === null) this.twoHandBothLowSinceMs = now;
        if (now - this.twoHandBothLowSinceMs > 200) {
          zoomBothHandsDropped = true;
        }
      } else {
        this.twoHandBothLowSinceMs = null;
      }
    } else if (!this.twoHandActive) {
      this.twoHandBothLowSinceMs = null;
    }

    // Filter hands eligible for active engagement:
    // - Locked 2-hand Zoom grants inRestZone immunity (pulling wide to shoulders near frame edges never drops!)
    //   subject to the both-hands-low (>0.94 for >200ms) escape hatch above.
    // - Locked 1-hand Pan/Grab stays engaged down to y <= 0.96 so edge drags don't abort prematurely.
    // - VisionOS Eye-Gaze mode allows relaxed lap pinching down to y <= 0.985.
    const allowLapPinch = enabled.aim && bindings.aim === "eye-gaze";
    const hasLockedSingleHand = this.pinchLatched || this.fistLatched;
    const activeHands = analyzed.filter((item) => {
      if (item.hand.score < (allowLapPinch || this.twoHandActive ? 0.42 : 0.48)) return false;
      if (this.twoHandActive && !zoomBothHandsDropped) return true;
      if (hasLockedSingleHand && item.hand.palmCenter.y <= 0.96) return true;
      if (allowLapPinch && item.hand.palmCenter.y <= 0.985) return true;
      return !item.anatomy.inRestZone;
    });

    const buildDiagnostics = (
      rawPose: SpatialGestureKind,
      blockReason: string | null,
      armingProgress = 0,
    ): GestureDiagnostics => ({
      fsmState: this.fsmState,
      armingCandidate: this.armingCandidate,
      armingProgress: Number(clamp(armingProgress, 0, 1).toFixed(2)),
      cooldownRemainingMs: Math.max(0, Math.round(this.cooldownUntilMs - now)),
      bimanualGraceActive: this.bimanualGraceSinceMs !== null,
      blockReason,
      rawPose,
      activeChannel: this.activeChannel,
      heisenbergFrozen: this.heisenbergFrozenPtr !== null,
      lastPinchDriftPx: this.lastPinchDriftPx,
      activationLatencyMs: this.lastActivationLatencyMs,
      primaryHandAnatomy: primaryAnatomy,
      secondaryHandAnatomy: secondaryAnatomy,
      faceGesture: fb.faceGesture,
      faceSpeechLocked: fb.faceSpeechLocked,
      bodyGesture: fb.bodyGesture,
      proxemicRatio: fb.proxemicRatio,
      requiredCapabilityWarning: fb.requiredCapabilityWarning,
    });

    // Face-triggered Select (Brow Raise / Asymmetric Wink / Dedicated Left-Right Wink / Cheek Puff / Jaw Drop)
    let faceSelectFired = false;
    if (
      enabled.select &&
      ((bindings.select === "brow-raise" && fb.faceGesture === "brow-raise") ||
        (bindings.select === "wink" &&
          (fb.faceGesture === "left-wink" || fb.faceGesture === "right-wink"))) &&
      fb.faceSelectTrigger &&
      now - this.lastTapMs >= 320
    ) {
      this.lastTapMs = now;
      this.primaryTapSeq += 1;
      faceSelectFired = true;
    }
    const bs = params.face?.blendshapes;
    if (bs && enabled.select) {
      const blinkL = bs.eyeBlinkLeft ?? 0;
      const blinkR = bs.eyeBlinkRight ?? 0;
      const winkLNow = blinkL > 0.52 && blinkR < 0.28;
      const winkRNow = blinkR > 0.52 && blinkL < 0.28;
      const cheekNow = (bs.cheekPuff ?? 0) > 0.44 && !fb.faceSpeechLocked;
      const jawNow = (bs.jawOpen ?? 0) > 0.56 && !fb.faceSpeechLocked;
      const edgeHit =
        (bindings.select === "wink-left" && winkLNow && !this.faceTrigLatched.winkLeft) ||
        (bindings.select === "wink-right" && winkRNow && !this.faceTrigLatched.winkRight) ||
        (bindings.select === "cheek-puff-trigger" && cheekNow && !this.faceTrigLatched.cheekPuff) ||
        (bindings.select === "jaw-drop-trigger" && jawNow && !this.faceTrigLatched.jawDrop);
      this.faceTrigLatched.winkLeft = winkLNow;
      this.faceTrigLatched.winkRight = winkRNow;
      this.faceTrigLatched.cheekPuff = cheekNow;
      this.faceTrigLatched.jawDrop = jawNow;
      if (edgeHit && now - this.lastTapMs >= 320) {
        this.lastTapMs = now;
        this.primaryTapSeq += 1;
        faceSelectFired = true;
      }
    }

    // Custom YAMNet 521-class sound trigger (e.g., whistle, finger-snapping, bell, keyboard)
    if (
      enabled.select &&
      bindings.select === "yamnet-custom-sound" &&
      params.acoustic?.topClasses?.length &&
      now - this.lastYamnetTapMs >= 450 &&
      now - this.lastTapMs >= 300
    ) {
      const targetClasses = (cal.customYamnetClasses ?? ["Whistling", "Finger snapping", "Clapping"]).map((s) =>
        s.toLowerCase(),
      );
      const matched = params.acoustic.topClasses.some(
        (ev) => ev.score >= 0.35 && targetClasses.some((t) => ev.label.toLowerCase().includes(t)),
      );
      if (matched) {
        this.lastYamnetTapMs = now;
        this.lastTapMs = now;
        this.primaryTapSeq += 1;
        faceSelectFired = true;
      }
    }

    // Optical-Flow Radial Loom Emergency Brake (Close / Dismiss)
    if (
      enabled.close &&
      bindings.close === "flow-loom-brake" &&
      params.motionFlow &&
      (params.motionFlow.divergence ?? 0) > 0.22 &&
      params.motionFlow.ttcSec != null &&
      params.motionFlow.ttcSec < 1.1 &&
      now - this.lastFlowBrakeMs >= 650 &&
      now - this.lastDismissMs >= 450
    ) {
      this.lastFlowBrakeMs = now;
      this.lastDismissMs = now;
      this.dismissSeq += 1;
    }

    // Frontier Multi-Category Triggers: look-snap, point-snap, double-knock, nod-confirm, voice-command & shake-cancel
    const latestAc = params.acoustic?.triggers?.[params.acoustic.triggers.length - 1] ?? null;
    const isFreshAcoustic =
      latestAc !== null && latestAc.atMs > this.lastAcousticTriggerAtMs;
    if (isFreshAcoustic && latestAc) {
      this.lastAcousticTriggerAtMs = latestAc.atMs;
      if (enabled.select && now - this.lastTapMs >= 260) {
        const snapOrClap = latestAc.kind === "snap" || latestAc.kind === "clap";
        const isLookSnap = bindings.select === "look-snap" && snapOrClap && Boolean(nonHandPointer || params.face);
        const isPointSnap = bindings.select === "point-snap" && snapOrClap && activeHands.length > 0;
        const isDoubleKnock = bindings.select === "double-knock" && latestAc.kind === "double-knock";
        const isVoiceCmd =
          bindings.select === "voice-command" &&
          Boolean(
            params.acoustic?.command &&
              (params.acoustic.command === "select" ||
                params.acoustic.command === "lock" ||
                params.acoustic.command === "capture"),
          );
        if (isLookSnap || isPointSnap || isDoubleKnock || isVoiceCmd) {
          this.lastTapMs = now;
          this.primaryTapSeq += 1;
          faceSelectFired = true;
        }
      }
      if (
        enabled.close &&
        params.acoustic?.command === "clear" &&
        now - this.lastDismissMs >= 420
      ) {
        this.lastDismissMs = now;
        this.dismissSeq += 1;
      }
    }

    if (params.affect) {
      if (params.affect.nodSeq > this.lastAffectNodSeq) {
        this.lastAffectNodSeq = params.affect.nodSeq;
        if (
          enabled.select &&
          (bindings.select === "nod-confirm" || bindings.select === "look-snap") &&
          now - this.lastTapMs >= 360
        ) {
          this.lastTapMs = now;
          this.primaryTapSeq += 1;
          faceSelectFired = true;
        }
      }
      if (params.affect.shakeSeq > this.lastAffectShakeSeq) {
        this.lastAffectShakeSeq = params.affect.shakeSeq;
        if (enabled.close && bindings.close === "shake-cancel" && now - this.lastDismissMs >= 420) {
          this.lastDismissMs = now;
          this.dismissSeq += 1;
        }
      }
    }

    // Isolated-operator Head-Shake (No) from FaceBodyGestureEvaluator (works on Apple Vision ANE & MediaPipe Face!)
    if (fb.headShakeSeq > this.lastFaceBodyShakeSeq) {
      this.lastFaceBodyShakeSeq = fb.headShakeSeq;
      if (enabled.close && bindings.close === "shake-cancel" && now - this.lastDismissMs >= 420) {
        this.lastDismissMs = now;
        this.dismissSeq += 1;
      }
    }

    // ------------------------------------------------------------------
    // CASE 1: No Engaged Hands Visible (Unified ConnectionLifecycle Grace -> Idle / Hands-Free)
    // ------------------------------------------------------------------
    if (activeHands.length === 0) {
      const hadGrab = this.pinchGrabbingObject || this.fistGrabbingObject;
      const hasLockedConn =
        this.pinchConvertedToDrag || this.fistLatched || hadGrab || this.twoHandActive;
      const lockedChannel: ActionChannelId = this.twoHandActive
        ? "zoom"
        : hadGrab
          ? "grabThrow"
          : "pan";

      // Single unified non-stacking grace clock across partial + zero-hand dropout!
      if (hasLockedConn) {
        const grace = this.lifecycle.step({
          latched: true,
          satisfied: false,
          nowMs: now,
          channel: lockedChannel,
          zeroHands: true,
          forceRelease: zoomBothHandsDropped,
        });
        if (grace.alive) {
          this.smoothPanX *= 0.72;
          this.smoothPanY *= 0.72;
          this.smoothScaleVel *= 0.72;
          const graceConn: SpatialGestureConnection | null = this.lastConnection
            ? { ...this.lastConnection, phase: "grace" }
            : null;
          return {
            active: true,
            pointer: nonHandPointer ?? this.lastPointer,
            panVelocity: { x: this.smoothPanX, y: this.smoothPanY },
            panDelta: { x: 0, y: 0 },
            scaleVelocity: this.smoothScaleVel || walkZoomVel,
            scaleDeltaLog: 0,
            headParallax: fb.headParallax,
            gesture: this.activeGesture,
            pinchStrength: this.pinchLatched ? 0.8 : 0,
            primaryTapSeq: this.primaryTapSeq,
            dismissSeq: this.dismissSeq,
            resetViewSeq: this.resetViewSeq,
            grabActive: hadGrab,
            throwEvent: this.latestThrowEvent,
            walkDepthNorm,
            walkDepthDelta,
            faceGesture: fb.faceGesture,
            bodyGesture: fb.bodyGesture,
            connection: graceConn,
            diagnostics: buildDiagnostics(
              this.activeGesture,
              `Connection grace (${Math.round(grace.graceElapsedMs)}ms)`,
            ),
          };
        }
      } else {
        this.lifecycle.reset();
      }

      if (hadGrab && this.lastPointer) {
        this.computeLookbackThrowVelocity(now, this.lastPointer);
      }

      // Clean release after grace timeout
      this.grabAnchor = null;
      this.panAnchorViewport = null;
      this.prevDragPos = null;
      this.twoHandArmingSpan = null;
      this.twoHandPrevSpan = null;
      this.twoHandAnchorSpan = null;
      this.twoHandAnchorUnit = null;
      this.twoHandPrevLogZoom = 0;
      this.twoHandActive = false;
      this.twoHandBothLowSinceMs = null;
      this.twoHandLastPtA = null;
      this.twoHandLastPtB = null;
      this.bimanualGraceSinceMs = null;
      this.activeSingleHandSlot = null;
      this.pinchLatched = false;
      this.pinchStartedMs = null;
      this.pinchStartPtr = null;
      this.pinchConvertedToDrag = false;
      this.pinchGrabbingObject = false;
      this.fistLatched = false;
      this.fistGrabbingObject = false;
      this.openPalmSinceMs = null;
      this.openPalmFired = false;
      this.depthPokeBaseline = null;
      this.depthPokeEnteredAtMs = -Infinity;
      this.depthPokePrevZ = null;
      this.depthPokePrevAtMs = 0;
      this.depthPokeLatched = false;
      this.depthPokePeak = 0;
      this.depthPokeFrozenPtr = null;
      this.depthPokeFrozenAtMs = 0;
      this.heisenbergFrozenPtr = null;
      this.heisenbergFrozenAtMs = 0;
      this.heisenbergFreezeConsumed = false;
      this.heisenbergUnfreezeFrom = null;
      this.heisenbergUnfreezeAtMs = 0;
      this.armingCandidate = null;
      this.armingSinceMs = null;
      this.activeGesture = "idle";
      this.activeChannel = null;
      this.lastConnection = null;
      this.fsmState = now < this.cooldownUntilMs ? "cooldown" : "idle";
      this.smoothPanX = 0;
      this.smoothPanY = 0;
      this.smoothScaleVel = walkZoomVel;

      // Support hands-free Eye-Gaze / Head-Steer / Walk-Forward even with 0 hands!
      const ptr = nonHandPointer;
      if (ptr) {
        this.lastPointer = ptr;
        this.pushAimHistory(now, ptr.x, ptr.y);
      } else {
        this.lastPointer = null;
        this.pointerFilter.reset();
        this.prevTrackpadRaw = null;
      }

      // Dwell-to-select for Eye-Gaze / Head-Steer when hands are down
      let dwellProgress = 0;
      let gesture: SpatialGestureKind = faceSelectFired ? "pinch-tap" : ptr ? "point" : "idle";
      const dwellAllowedHere = !hitCtx?.suppressFreeSpaceDwell || Boolean(hitCtx?.hoveringTarget);
      if (
        enabled.select &&
        bindings.select === "dwell-hold" &&
        ptr &&
        dwellAllowedHere &&
        now >= this.dwellCooldownUntilMs
      ) {
        const dwellTol = bindings.aim === "eye-gaze" || bindings.aim === "head-steer" ? 0.068 : 0.032;
        if (!this.dwellAnchor || dist2(this.dwellAnchor, ptr) > dwellTol) {
          this.dwellAnchor = { x: ptr.x, y: ptr.y };
          this.dwellSinceMs = now;
        } else if (this.dwellSinceMs !== null) {
          dwellProgress = clamp((now - this.dwellSinceMs) / 550, 0, 1);
          if (dwellProgress >= 1) {
            this.primaryTapSeq += 1;
            this.dwellCooldownUntilMs = now + 520;
            this.dwellSinceMs = null;
            this.dwellAnchor = null;
            gesture = "pinch-tap";
          }
        }
      } else {
        this.dwellAnchor = null;
        this.dwellSinceMs = null;
      }

      const dwellConnection: SpatialGestureConnection | null =
        ptr && dwellProgress > 0.12
          ? {
              channel: "select",
              primitiveId: "dwell-hold",
              topology: "arc",
              phase: dwellProgress >= 1 ? "locked" : "approaching",
              coordSpace: "viewport",
              pointA: { x: ptr.x, y: ptr.y },
              metric: {
                value: Math.round(dwellProgress * 100),
                unit: "%",
                normalized: dwellProgress,
              },
              label: dwellProgress >= 1 ? "Dwell Select" : `Dwell ${Math.round(dwellProgress * 100)}%`,
            }
          : null;

      const blockReason =
        analyzed.length > 0 && analyzed[0].anatomy.inRestZone
          ? "Hand in bottom rest zone"
          : analyzed.length > 0 && analyzed[0].hand.score < 0.48
            ? "Low hand confidence"
            : null;

      return {
        ...createIdleControls(),
        active: Boolean(ptr || Math.abs(walkZoomVel) > 0.01 || Math.abs(walkDepthNorm) > 0.02 || faceSelectFired),
        pointer: ptr,
        scaleVelocity: walkZoomVel,
        headParallax: fb.headParallax,
        gesture,
        primaryTapSeq: this.primaryTapSeq,
        dismissSeq: this.dismissSeq,
        resetViewSeq: this.resetViewSeq,
        grabActive: false,
        throwEvent: this.latestThrowEvent,
        walkDepthNorm,
        walkDepthDelta,
        faceGesture: fb.faceGesture,
        bodyGesture: fb.bodyGesture,
        connection: dwellConnection,
        diagnostics: buildDiagnostics(gesture, blockReason, dwellProgress),
      };
    }

    this.lastSeenHandMs = now;

    // ------------------------------------------------------------------
    // CASE 2: 2 Engaged Hands -> Physical Elastic Zoom Connection (`span`) + Unified Grace
    // ------------------------------------------------------------------
    const formatZoomLabel = (mult: number): string => {
      if (mult >= 1.05) {
        return `2-Hand Zoom · ${mult >= 10 ? mult.toFixed(0) : mult.toFixed(1)}×`;
      }
      if (mult <= 0.95) {
        const inv = 1 / Math.max(0.005, mult);
        return `2-Hand Zoom · ÷${inv >= 10 ? inv.toFixed(0) : inv.toFixed(1)}`;
      }
      return "2-Hand Zoom · 1.0×";
    };

    const clearTwoHandZoom = (enterShield: boolean) => {
      this.twoHandActive = false;
      this.twoHandArmingSpan = null;
      this.twoHandPrevSpan = null;
      this.twoHandAnchorSpan = null;
      this.twoHandAnchorUnit = null;
      this.twoHandPrevLogZoom = 0;
      this.twoHandBothLowSinceMs = null;
      this.twoHandLastPtA = null;
      this.twoHandLastPtB = null;
      this.twoHandLastMult = 1;
      this.twoHandLastBand = "deadzone";
      this.spanFilter.reset();
      this.smoothScaleVel = 0;
      this.activeGesture = "idle";
      this.activeChannel = null;
      this.activeSingleHandSlot = null;
      this.lastConnection = null;
      this.lifecycle.forceRelease();
      this.depthPokeBaseline = null;
      this.depthPokeEnteredAtMs = -Infinity;
      this.depthPokePeakVel = 0;
      this.depthPokeSettleUntilMs = Math.max(this.depthPokeSettleUntilMs, now + 380);
      if (enterShield) {
        this.enterCooldown(now, 130, "2-Hand Zoom release shield");
      }
    };

    if (enabled.zoom && bindings.zoom !== "walk-depth" && (activeHands.length >= 2 || this.twoHandActive)) {
      const hasTwo = activeHands.length >= 2 && !zoomBothHandsDropped;
      const a = hasTwo ? activeHands[0] : null;
      const b = hasTwo ? activeHands[1] : null;

      let bothClutched = false;
      let exactlyOnePinching = false;
      let otherHandClosing = false;
      let fastDeliberateRelease = zoomBothHandsDropped;
      let ptA: Vec2 = this.twoHandLastPtA ?? { x: 0.35, y: 0.5 };
      let ptB: Vec2 = this.twoHandLastPtB ?? { x: 0.65, y: 0.5 };

      if (a && b) {
        const thA = getPinchThresholds();
        const thB = getPinchThresholds();
        // Tight bimanual grab assist (+0.015, capped at 0.31) catches flat-pad & angled 2-hand
        // pinches without ever false-triggering on soft relaxed open palms (0.30–0.48),
        // while active zoom exit stays crisp (<= 0.38) so relaxed unpinching releases in 0–1 frames!
        const enterA = this.twoHandActive ? thA.enter : clamp(thA.enter + 0.015, 0.15, 0.31);
        const enterB = this.twoHandActive ? thB.enter : clamp(thB.enter + 0.015, 0.15, 0.31);
        const exitA = this.twoHandActive ? clamp(thA.exit + 0.025, thA.exit + 0.02, 0.38) : thA.exit;
        const exitB = this.twoHandActive ? clamp(thB.exit + 0.025, thB.exit + 0.02, 0.38) : thB.exit;
        const velExitA = thA.velExit;
        const velExitB = thB.velExit;
        const aPinching = isRelaxedPinchAnatomy(a.anatomy, enterA, exitA, this.twoHandActive, velExitA);
        const bPinching = isRelaxedPinchAnatomy(b.anatomy, enterB, exitB, this.twoHandActive, velExitB);
        const aPalm = isOpenPalmAnatomy(a.anatomy, false, this.twoHandActive);
        const bPalm = isOpenPalmAnatomy(b.anatomy, false, this.twoHandActive);

        bothClutched =
          bindings.zoom === "two-hand-pinch" ? aPinching && bPinching : aPalm && bPalm;
        exactlyOnePinching =
          bindings.zoom === "two-hand-pinch" && (aPinching !== bPinching);
        if (exactlyOnePinching) {
          const other = aPinching ? b : a;
          const otherEnter = aPinching ? enterB : enterA;
          // Only trigger silent bimanual skew guard when Hand 2 is genuinely closing toward a pinch
          // (never when a static soft open palm 0.33+ or wide-open 0.80+ palm sits still)!
          otherHandClosing =
            (other.anatomy.pinchClosingVel < -0.55 && other.anatomy.pinchRatio < 0.55) ||
            other.anatomy.pinchRatio < otherEnter + 0.05;
        }

        // Accurate zero-lag release: calm opening velocity (>0.75/s past velExit), natural non-snap open
        // past exit + 0.02 (~0.335), or either hand unmistakably open (>0.44) bypasses 160ms grace in 0ms
        // AND activates the 130ms pan shield so staggered 1–2f release skew never jerks the sky!
        if (this.twoHandActive && bindings.zoom === "two-hand-pinch") {
          const aFastOpen = a.anatomy.pinchClosingVel > 0.75 && a.anatomy.pinchRatio > velExitA;
          const bFastOpen = b.anatomy.pinchClosingVel > 0.75 && b.anatomy.pinchRatio > velExitB;
          const clearOpenA = a.anatomy.pinchRatio > exitA + 0.02;
          const clearOpenB = b.anatomy.pinchRatio > exitB + 0.02;
          const eitherClearlyOpen =
            a.anatomy.pinchRatio > 0.44 ||
            b.anatomy.pinchRatio > 0.44 ||
            (aFastOpen && a.anatomy.pinchRatio > exitA) ||
            (bFastOpen && b.anatomy.pinchRatio > exitB);
          if (
            (aFastOpen && bFastOpen) ||
            (clearOpenA && clearOpenB) ||
            eitherClearlyOpen ||
            (aFastOpen && !bPinching) ||
            (bFastOpen && !aPinching) ||
            (clearOpenA && !bPinching) ||
            (clearOpenB && !aPinching)
          ) {
            fastDeliberateRelease = true;
          }
        }

        ptA = bindings.zoom === "two-hand-pinch" ? getHandPinchPoint(a.hand) : a.hand.palmCenter;
        ptB = bindings.zoom === "two-hand-pinch" ? getHandPinchPoint(b.hand) : b.hand.palmCenter;
      }

      // Conditional silent bimanual skew guard (<=75ms ~2.2f @ 30fps): ONLY holds Hand 1 when Hand 2 is
      // actively closing toward a pinch (otherwise 0ms 1-Hand Pan with seamless mid-drag promotion to 2H Zoom!).
      // Emits connection: null so "Connecting Zoom…" NEVER stalls or flashes!
      const skewGuardMs = Math.min(profile.bimanualGraceMs, 75);
      if (
        hasTwo &&
        !this.twoHandActive &&
        !this.pinchConvertedToDrag &&
        !bothClutched &&
        exactlyOnePinching &&
        otherHandClosing &&
        skewGuardMs > 0
      ) {
        if (this.bimanualGraceSinceMs === null) {
          this.bimanualGraceSinceMs = now;
        }
        const elapsedGrace = now - this.bimanualGraceSinceMs;
        if (elapsedGrace < skewGuardMs) {
          this.fsmState = "arming";
          this.armingCandidate = "two-hand-scale";
          const prog = clamp(elapsedGrace / skewGuardMs, 0.1, 0.95);
          return {
            active: Boolean(this.lastPointer),
            pointer: nonHandPointer ?? this.lastPointer,
            panVelocity: { x: 0, y: 0 },
            panDelta: { x: 0, y: 0 },
            scaleVelocity: 0,
            scaleDeltaLog: 0,
            headParallax: fb.headParallax,
            gesture: "idle",
            pinchStrength: 0.35,
            primaryTapSeq: this.primaryTapSeq,
            dismissSeq: this.dismissSeq,
            resetViewSeq: this.resetViewSeq,
            grabActive: false,
            throwEvent: this.latestThrowEvent,
            walkDepthNorm,
            walkDepthDelta,
            faceGesture: fb.faceGesture,
            bodyGesture: fb.bodyGesture,
            connection: null,
            diagnostics: buildDiagnostics("two-hand-scale", null, prog),
          };
        }
      } else {
        this.bimanualGraceSinceMs = null;
      }

      // Already locked? Step unified ConnectionLifecycle so 1-4 frame jitter/occlusion coasts cleanly!
      if (this.twoHandActive) {
        const life = this.lifecycle.step({
          latched: true,
          satisfied: hasTwo && bothClutched && !fastDeliberateRelease,
          nowMs: now,
          channel: "zoom",
          zeroHands: false,
          forceRelease: fastDeliberateRelease,
        });

        if (!life.alive) {
          clearTwoHandZoom(true);
        } else if (life.phase === "grace") {
          this.fsmState = "active";
          this.activeGesture = "two-hand-scale";
          this.activeChannel = "zoom";
          this.smoothScaleVel *= 0.65;
          const graceConn: SpatialGestureConnection = {
            channel: "zoom",
            primitiveId: bindings.zoom,
            topology: "span",
            phase: "grace",
            coordSpace: "camera",
            pointA: this.twoHandLastPtA ?? ptA,
            pointB: this.twoHandLastPtB ?? ptB,
            anchorSpanNorm: this.twoHandAnchorSpan ?? undefined,
            liveSpanNorm: this.twoHandPrevSpan ?? undefined,
            metric: {
              value: Number(this.twoHandLastMult.toFixed(2)),
              unit: "×",
              normalized: clamp(Math.abs(this.twoHandPrevLogZoom) / Math.log(120), 0, 1),
              band: this.twoHandLastBand,
            },
            label: formatZoomLabel(this.twoHandLastMult),
          };
          this.lastConnection = graceConn;
          return {
            active: true,
            pointer: this.lastPointer,
            panVelocity: { x: 0, y: 0 },
            panDelta: { x: 0, y: 0 },
            scaleVelocity: Math.abs(this.smoothScaleVel) < 0.01 ? 0 : this.smoothScaleVel,
            scaleDeltaLog: 0,
            zoomTelemetry: {
              spanUnits: 0,
              targetMultiplier: Number(this.twoHandLastMult.toFixed(2)),
              activeBand: this.twoHandLastBand,
              bodyRefSource: this.twoHandAnchorSource,
            },
            headParallax: fb.headParallax,
            gesture: "two-hand-scale",
            pinchStrength: 0,
            primaryTapSeq: this.primaryTapSeq,
            dismissSeq: this.dismissSeq,
            resetViewSeq: this.resetViewSeq,
            grabActive: false,
            throwEvent: this.latestThrowEvent,
            walkDepthNorm,
            walkDepthDelta,
            faceGesture: fb.faceGesture,
            bodyGesture: fb.bodyGesture,
            connection: graceConn,
            diagnostics: buildDiagnostics(
              "two-hand-scale",
              `Zoom connection grace (${Math.round(life.graceElapsedMs)}ms)`,
              1,
            ),
          };
        } else if (a && b) {
          // Locked & satisfied (possibly justRecovered from grace!)
          this.fsmState = "active";
          this.activeGesture = "two-hand-scale";
          this.activeChannel = "zoom";
          this.armingCandidate = null;
          this.armingSinceMs = null;
          this.grabAnchor = null;
          this.panAnchorViewport = null;
          this.prevDragPos = null;
          this.pinchLatched = false;
          this.fistLatched = false;
          this.openPalmSinceMs = null;

          const rawSpan = dist2(ptA, ptB);
          let filteredSpan: number;
          if (life.justRecovered) {
            // Zero-jump grace recovery: re-seed spanFilter to current span & emit scaleDeltaLog = 0!
            this.spanFilter.reset();
            filteredSpan = this.spanFilter.filter(rawSpan, now);
            if (this.twoHandPrevSpan !== null && this.twoHandAnchorSpan !== null) {
              // Preserve continuous zoom anchor without teleporting across the unmeasured gap
              this.twoHandAnchorSpan += filteredSpan - this.twoHandPrevSpan;
            }
          } else {
            filteredSpan = this.spanFilter.filter(rawSpan, now);
          }

          if (this.twoHandAnchorSpan === null || this.twoHandAnchorUnit === null) {
            const bodyRef = resolveBodyScaleReference({
              hands: [a.hand, b.hand],
              face: params.face,
              pose: params.pose,
              baseline: this.faceBody.getBaseline(),
            });
            this.twoHandAnchorSpan = filteredSpan;
            this.twoHandAnchorUnit =
              shapers.zoom.referenceMode === "body-head" ? bodyRef.headWidthNorm : 0.22;
            this.twoHandAnchorSource =
              shapers.zoom.referenceMode === "body-head" ? bodyRef.source : "screen";
            this.twoHandPrevLogZoom = 0;
          }

          const midRaw: Vec2 = { x: (ptA.x + ptB.x) * 0.5, y: (ptA.y + ptB.y) * 0.5 };
          const midMapped = remapPointerCoordinates(midRaw, profile.pointerMapping, profile.comfortBox);
          const smoothedMid = this.pointerFilter.filter(midMapped.x, midMapped.y, now);
          this.lastPointer = {
            x: clamp(smoothedMid.x, 0, 1),
            y: clamp(smoothedMid.y, 0, 1),
            confidence: Math.min(a.hand.score, b.hand.score),
          };

          const deltaUnits =
            (filteredSpan - this.twoHandAnchorSpan) / Math.max(0.05, this.twoHandAnchorUnit);
          const curveEval = evaluateZoomCurveLog(deltaUnits, shapers.zoom, cal.zoomGain);
          const rawZoomDelta = life.justRecovered
            ? 0
            : curveEval.logMultiplier - this.twoHandPrevLogZoom;
          const maxZoomLogStep = stabilizeMotion ? Math.min(0.14, 2.8 * dtSec) : 2.5;
          const scaleDeltaLog = clamp(rawZoomDelta, -maxZoomLogStep, maxZoomLogStep);
          this.twoHandPrevLogZoom = stabilizeMotion
            ? this.twoHandPrevLogZoom + scaleDeltaLog
            : curveEval.logMultiplier;
          this.twoHandPrevSpan = filteredSpan;
          this.twoHandLastPtA = ptA;
          this.twoHandLastPtB = ptB;
          this.twoHandLastMult = curveEval.multiplier;
          this.twoHandLastBand = curveEval.activeBand;

          const rawVel = clamp((scaleDeltaLog / Math.max(0.012, dtSec)) * 0.45, -1, 1);
          this.smoothPanX *= 0.4;
          this.smoothPanY *= 0.4;
          this.smoothScaleVel = this.smoothScaleVel * 0.45 + rawVel * 0.55;

          const lockedConn: SpatialGestureConnection = {
            channel: "zoom",
            primitiveId: bindings.zoom,
            topology: "span",
            phase: "locked",
            coordSpace: "camera",
            pointA: ptA,
            pointB: ptB,
            anchorSpanNorm: this.twoHandAnchorSpan,
            liveSpanNorm: filteredSpan,
            metric: {
              value: Number(curveEval.multiplier.toFixed(2)),
              unit: "×",
              normalized: clamp(Math.abs(curveEval.logMultiplier) / Math.log(120), 0, 1),
              band: curveEval.activeBand,
            },
            label: formatZoomLabel(curveEval.multiplier),
          };
          this.lastConnection = lockedConn;

          return {
            active: true,
            pointer: this.lastPointer,
            panVelocity: { x: 0, y: 0 },
            panDelta: { x: 0, y: 0 },
            scaleVelocity: Math.abs(this.smoothScaleVel) < 0.01 ? 0 : this.smoothScaleVel,
            scaleDeltaLog: Math.abs(scaleDeltaLog) < 1e-4 ? 0 : scaleDeltaLog,
            zoomTelemetry: {
              spanUnits: Number(deltaUnits.toFixed(2)),
              targetMultiplier: Number(curveEval.multiplier.toFixed(2)),
              activeBand: curveEval.activeBand,
              bodyRefSource: this.twoHandAnchorSource,
            },
            headParallax: fb.headParallax,
            gesture: "two-hand-scale",
            pinchStrength: 0,
            primaryTapSeq: this.primaryTapSeq,
            dismissSeq: this.dismissSeq,
            resetViewSeq: this.resetViewSeq,
            grabActive: false,
            throwEvent: this.latestThrowEvent,
            walkDepthNorm,
            walkDepthDelta,
            faceGesture: fb.faceGesture,
            bodyGesture: fb.bodyGesture,
            connection: lockedConn,
            diagnostics: buildDiagnostics("two-hand-scale", null, 1),
          };
        }
      } else if (hasTwo && bothClutched && a && b) {
        // 0ms immediate 2-Hand Zoom lock (zero "Connecting Zoom…" stall, seamless mid-drag promotion!)
        this.bimanualGraceSinceMs = null;
        const rawSpan = dist2(ptA, ptB);
        this.spanFilter.reset();
        const filteredSpan = this.spanFilter.filter(rawSpan, now);

        this.twoHandActive = true;
        this.twoHandArmingSpan = null;
        this.twoHandPrevSpan = null;
        this.twoHandAnchorSpan = null;
        this.twoHandAnchorUnit = null;
        this.twoHandPrevLogZoom = 0;
        this.twoHandBothLowSinceMs = null;
        this.lastActivationLatencyMs = 0;
        this.lifecycle.step({ latched: true, satisfied: true, nowMs: now, channel: "zoom" });

        const bodyRef = resolveBodyScaleReference({
          hands: [a.hand, b.hand],
          face: params.face,
          pose: params.pose,
          baseline: this.faceBody.getBaseline(),
        });
        this.twoHandAnchorSpan = filteredSpan;
        this.twoHandAnchorUnit =
          shapers.zoom.referenceMode === "body-head" ? bodyRef.headWidthNorm : 0.22;
        this.twoHandAnchorSource =
          shapers.zoom.referenceMode === "body-head" ? bodyRef.source : "screen";
        this.twoHandPrevSpan = filteredSpan;
        this.twoHandLastPtA = ptA;
        this.twoHandLastPtB = ptB;

        const initDeltaUnits = 0;
        const initCurveEval = evaluateZoomCurveLog(initDeltaUnits, shapers.zoom, cal.zoomGain);
        const initScaleDeltaLog = 0;
        this.twoHandPrevLogZoom = initCurveEval.logMultiplier;
        this.twoHandLastMult = initCurveEval.multiplier;
        this.twoHandLastBand = initCurveEval.activeBand;

        this.fsmState = "active";
        this.activeGesture = "two-hand-scale";
        this.activeChannel = "zoom";
        this.armingCandidate = null;
        this.armingSinceMs = null;
        this.grabAnchor = null;
        this.panAnchorViewport = null;
        this.prevDragPos = null;
        this.pinchLatched = false;
        this.pinchStartedMs = null;
        this.pinchStartPtr = null;
        this.pinchConvertedToDrag = false;
        this.pinchGrabbingObject = false;
        this.fistLatched = false;
        this.fistGrabbingObject = false;
        this.smoothPanX = 0;
        this.smoothPanY = 0;
        this.openPalmSinceMs = null;

        const midRaw: Vec2 = { x: (ptA.x + ptB.x) * 0.5, y: (ptA.y + ptB.y) * 0.5 };
        const midMapped = remapPointerCoordinates(midRaw, profile.pointerMapping, profile.comfortBox);
        const smoothedMid = this.pointerFilter.filter(midMapped.x, midMapped.y, now);
        this.lastPointer = {
          x: clamp(smoothedMid.x, 0, 1),
          y: clamp(smoothedMid.y, 0, 1),
          confidence: Math.min(a.hand.score, b.hand.score),
        };

        const lockedConn: SpatialGestureConnection = {
          channel: "zoom",
          primitiveId: bindings.zoom,
          topology: "span",
          phase: "locked",
          coordSpace: "camera",
          pointA: ptA,
          pointB: ptB,
          anchorSpanNorm: this.twoHandAnchorSpan,
          liveSpanNorm: filteredSpan,
          metric: {
            value: Number(initCurveEval.multiplier.toFixed(2)),
            unit: "×",
            normalized: clamp(Math.abs(initCurveEval.logMultiplier) / Math.log(120), 0, 1),
            band: initCurveEval.activeBand,
          },
          label: formatZoomLabel(initCurveEval.multiplier),
        };
        this.lastConnection = lockedConn;

        return {
          active: true,
          pointer: this.lastPointer,
          panVelocity: { x: 0, y: 0 },
          panDelta: { x: 0, y: 0 },
          scaleVelocity: 0,
          scaleDeltaLog: Math.abs(initScaleDeltaLog) < 1e-4 ? 0 : initScaleDeltaLog,
          zoomTelemetry: {
            spanUnits: Number(initDeltaUnits.toFixed(2)),
            targetMultiplier: Number(initCurveEval.multiplier.toFixed(2)),
            activeBand: initCurveEval.activeBand,
            bodyRefSource: this.twoHandAnchorSource,
          },
          headParallax: fb.headParallax,
          gesture: "two-hand-scale",
          pinchStrength: 0,
          primaryTapSeq: this.primaryTapSeq,
          dismissSeq: this.dismissSeq,
          resetViewSeq: this.resetViewSeq,
          grabActive: false,
          throwEvent: this.latestThrowEvent,
          walkDepthNorm,
          walkDepthDelta,
          faceGesture: fb.faceGesture,
          bodyGesture: fb.bodyGesture,
          connection: lockedConn,
          diagnostics: buildDiagnostics("two-hand-scale", null, 1),
        };
      } else {
        this.twoHandArmingSpan = null;
      }
    } else if (this.twoHandActive) {
      clearTwoHandZoom(true);
    } else {
      this.bimanualGraceSinceMs = null;
    }

    // ------------------------------------------------------------------
    // CASE 3: 1-Hand Interaction (Dynamic Active-Hand Routing + Strict Disjoint Anatomy)
    // ------------------------------------------------------------------
    this.smoothScaleVel = walkZoomVel;
    let chosenEntry = activeHands[0];
    if (activeHands.length >= 2) {
      const lockedEntry =
        (this.pinchLatched || this.fistLatched) && this.activeSingleHandSlot !== null
          ? activeHands.find((it) => it.slot === this.activeSingleHandSlot)
          : undefined;
      if (lockedEntry) {
        chosenEntry = lockedEntry;
      } else {
        const thPick = getPinchThresholds();
        const h0Pinch = isRelaxedPinchAnatomy(activeHands[0].anatomy, thPick.enter, thPick.exit, false, thPick.velExit);
        const h1Pinch = isRelaxedPinchAnatomy(activeHands[1].anatomy, thPick.enter, thPick.exit, false, thPick.velExit);
        const fistBound =
          (enabled.grabThrow && bindings.grabThrow === "fist-grab") ||
          (enabled.pan && (bindings.pan === "fist-drag" || bindings.pan === "fist-velocity"));
        const allowFistSwitch = cal.ignoreUnboundFistHandSwitch !== true || fistBound;
        const h0Fist = allowFistSwitch && isTrueFourFingerFist(activeHands[0].anatomy, false);
        const h1Fist = allowFistSwitch && isTrueFourFingerFist(activeHands[1].anatomy, false);
        if ((!h0Pinch && h1Pinch) || (!h0Pinch && !h0Fist && h1Fist)) {
          chosenEntry = activeHands[1];
        } else if (
          this.activeSingleHandSlot !== null &&
          !h0Pinch &&
          !h1Pinch &&
          !h0Fist &&
          !h1Fist
        ) {
          const prevEntry = activeHands.find((it) => it.slot === this.activeSingleHandSlot);
          if (prevEntry) {
            if (
              !stabilizeMotion &&
              cal.ignoreUnboundFistHandSwitch === true &&
              enabled.aim &&
              bindings.aim === "index-ray"
            ) {
              const otherEntry = activeHands.find((it) => it.slot !== prevEntry.slot);
              const aimMinR = Math.max(thPick.enter + 0.03, 0.26);
              const isAimEntry = (e: typeof prevEntry, wasPt: boolean) => {
                if (cal.immediateAimAfterRelease === true) {
                  return (
                    !isTrueFourFingerFist(e.anatomy, false) &&
                    e.anatomy.fingerCurls.index <= (wasPt ? 0.5 : 0.42) &&
                    e.anatomy.pinchRatio >= aimMinR
                  );
                }
                return isIndexPointAnatomy(e.anatomy, wasPt);
              };
              const prevAim = isAimEntry(prevEntry, this.activeGesture === "point");
              const otherAim = otherEntry ? isAimEntry(otherEntry, false) : false;
              chosenEntry = !prevAim && otherAim && otherEntry ? otherEntry : prevEntry;
            } else {
              chosenEntry = prevEntry;
            }
          }
        } else if (
          cal.ignoreUnboundFistHandSwitch === true &&
          !h0Pinch &&
          !h1Pinch &&
          !h0Fist &&
          !h1Fist &&
          enabled.aim &&
          bindings.aim === "index-ray"
        ) {
          const aimMinR = Math.max(thPick.enter + 0.03, 0.26);
          const isAimEntry = (e: (typeof activeHands)[0]) => {
            if (cal.immediateAimAfterRelease === true) {
              return (
                !isTrueFourFingerFist(e.anatomy, false) &&
                e.anatomy.fingerCurls.index <= 0.42 &&
                e.anatomy.pinchRatio >= aimMinR
              );
            }
            return isIndexPointAnatomy(e.anatomy, false);
          };
          const h0Aim = isAimEntry(activeHands[0]);
          const h1Aim = isAimEntry(activeHands[1]);
          if (!h0Aim && h1Aim) {
            chosenEntry = activeHands[1];
          }
        }
      }
    }
    if (this.activeSingleHandSlot !== null && this.activeSingleHandSlot !== chosenEntry.slot) {
      // Clean handoff between left/right hand slots with zero pointer jump or stale arming state
      this.pointerFilter.reset();
      this.armingCandidate = null;
      this.armingSinceMs = null;
      this.motionHistory = [];
      this.aimHistory = [];
      this.prevDragPos = null;
      this.pinchStartPtr = null;
      this.grabAnchor = null;
    }
    this.activeSingleHandSlot = chosenEntry.slot;
    const { hand, anatomy } = chosenEntry;

    // Ensure extended hand signals (4-finger chords, wrist roll, PIP/DIP flexion) are populated on ANY rig (Vision ANE, MediaPipe, RTMW3D!)
    const extHand =
      hand.pinchDistances && hand.wristRollDeg !== undefined && hand.fingerFlexionDeg
        ? {
            pinchDistances: hand.pinchDistances,
            wristRollDeg: hand.wristRollDeg,
            fingerFlexionDeg: hand.fingerFlexionDeg,
          }
        : extractExtendedHandSignals(hand, aspectRatio, mirrored);
    if (!hand.pinchDistances) hand.pinchDistances = extHand.pinchDistances;
    if (hand.wristRollDeg === undefined) hand.wristRollDeg = extHand.wristRollDeg;
    if (!hand.fingerFlexionDeg) hand.fingerFlexionDeg = extHand.fingerFlexionDeg;

    // Fine-motor tremor estimator (zero-crossing rate of pinchRatio over 1.0s window)
    this.pinchOscHistory.push({ t: now, v: anatomy.pinchRatio });
    while (this.pinchOscHistory.length > 0 && now - this.pinchOscHistory[0].t > 1000) {
      this.pinchOscHistory.shift();
    }
    if (this.pinchOscHistory.length >= 10) {
      let meanV = 0;
      for (const s of this.pinchOscHistory) meanV += s.v;
      meanV /= this.pinchOscHistory.length;
      let crossings = 0;
      for (let i = 1; i < this.pinchOscHistory.length; i++) {
        const a = this.pinchOscHistory[i - 1].v - meanV;
        const b = this.pinchOscHistory[i].v - meanV;
        if ((a < -0.008 && b > 0.008) || (a > 0.008 && b < -0.008)) crossings++;
      }
      const spanSec = Math.max(0.2, (now - this.pinchOscHistory[0].t) / 1000);
      hand.tremorHz = Number(clamp((crossings * 0.5) / spanSec, 0, 18).toFixed(1));
    }

    // 4-Finger Chord Select (Thumb + Middle / Ring / Pinky, orthogonal to Thumb-Index!)
    if (enabled.select && now - this.lastTapMs >= 260) {
      const chordMap: ReadonlyArray<{ binding: string; key: "middle" | "ring" | "pinky" }> = [
        { binding: "thumb-middle-chord", key: "middle" },
        { binding: "thumb-ring-chord", key: "ring" },
        { binding: "thumb-pinky-chord", key: "pinky" },
      ];
      for (const { binding, key } of chordMap) {
        const dist = extHand.pinchDistances[key];
        const touching = dist < pinchEnterRatio * 1.12;
        const released = dist > pinchExitRatio * 1.1;
        if (bindings.select === binding && touching && !this.chordLatched[key]) {
          this.chordLatched[key] = true;
          this.lastTapMs = now;
          this.primaryTapSeq += 1;
          faceSelectFired = true;
        } else if (released) {
          this.chordLatched[key] = false;
        }
      }
    }

    // 1-Hand Continuous Wrist-Roll Rotary Dial Zoom/Scrub
    let wristRollZoomVel = 0;
    let wristRollDeltaLog = 0;
    if (enabled.zoom && bindings.zoom === "wrist-roll-dial") {
      const rollDeg = extHand.wristRollDeg;
      if (this.wristRollPrevDeg !== null) {
        let dDeg = rollDeg - this.wristRollPrevDeg;
        if (dDeg > 180) dDeg -= 360;
        if (dDeg < -180) dDeg += 360;
        if (Math.abs(dDeg) > 1.2 && Math.abs(dDeg) < 42) {
          wristRollDeltaLog = clamp((dDeg / 90) * cal.zoomGain, -0.35, 0.35);
          wristRollZoomVel = clamp((dDeg / (dtSec * 120)) * cal.zoomGain, -1, 1);
        }
      }
      this.wristRollPrevDeg = rollDeg;
    } else {
      this.wristRollPrevDeg = null;
    }
    const effectiveWalkOrRollZoomVel = Math.abs(wristRollZoomVel) > 0.01 ? wristRollZoomVel : walkZoomVel;

    // Rig-aware scale-invariant pinch strength (0 = open, 1 = touching)
    const primaryPinchTh = getPinchThresholds();
    const pinchStrength = clamp(
      1 -
        (anatomy.pinchRatio - primaryPinchTh.enter) /
          Math.max(0.14, primaryPinchTh.exit - primaryPinchTh.enter + 0.2),
      0,
      1,
    );

    // Raw instantaneous biomechanical classification (before FSM/channel gating, for X-ray debugging!)
    const rawIsPinch = isRelaxedPinchAnatomy(
      anatomy,
      primaryPinchTh.enter,
      primaryPinchTh.exit,
      this.pinchLatched,
      primaryPinchTh.velExit,
    );
    const rawIsFist = isTrueFourFingerFist(anatomy, this.fistLatched);
    const rawIsOpenPalm = isOpenPalmAnatomy(
      anatomy,
      profile.requirePalmFacing,
      this.activeGesture === "open-palm",
    );
    const rawIsStrictPalmHold = isOpenPalmAnatomy(
      anatomy,
      true,
      this.openPalmSinceMs !== null,
      true,
    );
    const immediateAim = cal.immediateAimAfterRelease === true;
    const rawIsSwipeWave = isSwipeWaveAnatomy(anatomy);
    const rawIsIndexPoint = immediateAim
      ? !rawIsPinch &&
        !rawIsFist &&
        anatomy.fingerCurls.index <= (this.activeGesture === "point" ? 0.5 : 0.42) &&
        anatomy.pinchRatio >= Math.max(primaryPinchTh.enter + 0.03, 0.26)
      : isIndexPointAnatomy(anatomy, this.activeGesture === "point");
    const rawIsRelaxedAim = isRelaxedOpenHandAim(anatomy);

    const rawPose: SpatialGestureKind = rawIsPinch
      ? "pinch-tap"
      : rawIsFist
        ? "grab-pan"
        : rawIsOpenPalm
          ? "open-palm"
          : rawIsIndexPoint
            ? "point"
            : "idle";

    // Compute unified smooth cursor & push to 120ms pre-pinch aim buffer + 250ms throw motion buffer
    const mappedHandPtr = this.computeUnifiedHandPointer(hand, profile);
    this.pushMotionHistory(now, mappedHandPtr.x, mappedHandPtr.y);

    const useNonHandAim = Boolean(
      nonHandPointer &&
        (bindings.aim === "eye-gaze" ||
          bindings.aim === "head-steer" ||
          (enabled.select && bindings.select === "gaze-pinch")),
    );
    const livePtr = useNonHandAim
      ? nonHandPointer!
      : (() => {
          const f = this.pointerFilter.filter(mappedHandPtr.x, mappedHandPtr.y, now);
          return { x: clamp(f.x, 0, 1), y: clamp(f.y, 0, 1), confidence: hand.score };
        })();

    // Surgical Click-Moment Micro-Stabilization (160ms max cap + consumed latch + smooth unfreeze glide):
    // - Absorbs finger-dip drift right as you close into a steady pinch, never stalling relaxed hover.
    // - Once a freeze expires (>160ms) or breaks on deliberate drag, `heisenbergFreezeConsumed` latches
    //   until fingers genuinely reopen (`pinchStrength < 0.42`), preventing any freeze->jump->re-freeze stutter!
    // - On release/unfreeze, smoothly glides over 65ms (ease-out cubic) instead of teleporting in 1 frame.
    if (!this.pinchLatched && pinchStrength < 0.42) {
      this.heisenbergFreezeConsumed = false;
    }
    if (cal.palmAnchoredDragClutch === true && !this.pinchLatched && !this.fistLatched && pinchStrength < 0.68) {
      this.prevDragPos = null;
    }

    const freezeExpired =
      this.heisenbergFrozenPtr !== null &&
      now - this.heisenbergFrozenAtMs > 160;
    const deliberateDragWhileFrozen =
      this.heisenbergFrozenPtr !== null &&
      dist2(livePtr, this.heisenbergFrozenPtr) > 0.095;
    if (freezeExpired || deliberateDragWhileFrozen) {
      this.heisenbergFreezeConsumed = true;
    }

    const handIsSteady = this.getRecentHandSpeed(now) < 0.35;
    const closingIntoPinch =
      pinchStrength > 0.78 &&
      handIsSteady &&
      (anatomy.pinchClosingVel < -0.35 || pinchStrength > 0.86);
    const pinchApproaching =
      !hitCtx?.continuousStrokeMode &&
      !this.heisenbergFreezeConsumed &&
      !freezeExpired &&
      !deliberateDragWhileFrozen &&
      (enabled.select && (bindings.select === "pinch-down" || bindings.select === "pinch-release")) &&
      !this.pinchConvertedToDrag &&
      !this.pinchGrabbingObject &&
      !this.fistLatched &&
      (this.heisenbergFrozenPtr !== null
        ? pinchStrength > 0.48 || this.pinchLatched
        : closingIntoPinch || this.pinchLatched);

    if (pinchApproaching) {
      if (!this.heisenbergFrozenPtr) {
        const preAim = this.lookupAimBefore(now, 45) ?? { x: livePtr.x, y: livePtr.y };
        this.heisenbergFrozenPtr = preAim;
        this.heisenbergFrozenAtMs = now;
        this.heisenbergUnfreezeFrom = null;
      }
    } else {
      if (this.heisenbergFrozenPtr && !this.pinchConvertedToDrag && !this.pinchGrabbingObject) {
        this.heisenbergUnfreezeFrom = { ...this.heisenbergFrozenPtr };
        this.heisenbergUnfreezeAtMs = now;
      }
      this.heisenbergFrozenPtr = null;
      this.heisenbergFrozenAtMs = 0;
      this.pushAimHistory(now, livePtr.x, livePtr.y);
    }

    let effectivePtr: { x: number; y: number; confidence: number } = livePtr;
    if (this.heisenbergFrozenPtr && !this.pinchConvertedToDrag && !this.pinchGrabbingObject) {
      effectivePtr = {
        x: this.heisenbergFrozenPtr.x,
        y: this.heisenbergFrozenPtr.y,
        confidence: livePtr.confidence,
      };
    } else if (
      this.heisenbergUnfreezeFrom &&
      !this.pinchConvertedToDrag &&
      !this.pinchGrabbingObject &&
      !hitCtx?.continuousStrokeMode
    ) {
      const glideT = clamp((now - this.heisenbergUnfreezeAtMs) / 65, 0, 1);
      if (glideT >= 1) {
        this.heisenbergUnfreezeFrom = null;
      } else {
        const ease = 1 - (1 - glideT) ** 3;
        effectivePtr = {
          x: this.heisenbergUnfreezeFrom.x + (livePtr.x - this.heisenbergUnfreezeFrom.x) * ease,
          y: this.heisenbergUnfreezeFrom.y + (livePtr.y - this.heisenbergUnfreezeFrom.y) * ease,
          confidence: livePtr.confidence,
        };
      }
    } else {
      this.heisenbergUnfreezeFrom = null;
    }

    const inCooldown = now < this.cooldownUntilMs;
    let blockReason: string | null = inCooldown ? (this.cooldownReason ?? "Transition cooldown") : null;

    // ------------------------------------------------------------------
    // 3A. SOFT 4-FINGER FIST (Grab/Throw OR 1:1 Fist Drag — Unified Grace + Tether Reference)
    // ------------------------------------------------------------------
    const fistWantedForGrab =
      enabled.grabThrow &&
      bindings.grabThrow === "fist-grab" &&
      (this.fistGrabbingObject || Boolean(hitCtx?.hoveringGrabbable));
    const fistWantedForPan =
      enabled.pan && (bindings.pan === "fist-drag" || bindings.pan === "fist-velocity");

    if (!inCooldown && !this.pinchLatched && (fistWantedForGrab || fistWantedForPan)) {
      // Anticipatory high-speed throw release OR deliberate wide-open fist release bypasses grace!
      const anticipatoryFistRelease =
        this.fistGrabbingObject &&
        this.getRecentHandSpeed(now) > 0.65 &&
        (anatomy.fingerCurls.index + anatomy.fingerCurls.middle) * 0.5 < 0.56;
      const deliberateFistOpen =
        this.fistLatched &&
        (rawIsIndexPoint ||
          (anatomy.fingerCurls.index < 0.28 &&
            anatomy.fingerCurls.middle < 0.28 &&
            anatomy.fingerCurls.ring < 0.32));

      const fistChannel: ActionChannelId = this.fistGrabbingObject || fistWantedForGrab ? "grabThrow" : "pan";
      const fistLife = this.fistLatched
        ? this.lifecycle.step({
            latched: true,
            satisfied: rawIsFist && !anticipatoryFistRelease,
            nowMs: now,
            channel: fistChannel,
            forceRelease: anticipatoryFistRelease || deliberateFistOpen,
          })
        : null;

      if ((rawIsFist && !anticipatoryFistRelease) || fistLife?.alive) {
        if (!this.fistLatched) {
          if (this.armingCandidate !== "grab-pan") {
            this.armingCandidate = "grab-pan";
            this.armingSinceMs = now;
          }
          const fistDwellMs = 85;
          const elapsed = now - (this.armingSinceMs ?? now);
          if (elapsed < fistDwellMs) {
            this.fsmState = "arming";
            const prog = clamp(elapsed / fistDwellMs, 0.1, 0.98);
            const armConn: SpatialGestureConnection = {
              channel: fistChannel,
              primitiveId: fistWantedForGrab ? "fist-grab" : bindings.pan,
              topology: "tether",
              phase: "approaching",
              coordSpace: "viewport",
              pointA: { x: livePtr.x, y: livePtr.y },
              pointB: { x: livePtr.x, y: livePtr.y },
              metric: { value: Math.round(prog * 100), unit: "%", normalized: prog },
              label: fistWantedForGrab ? "Locking Fist Grab…" : "Locking Fist Pan…",
            };
            return {
              active: Boolean(this.lastPointer),
              pointer: this.lastPointer,
              panVelocity: { x: 0, y: 0 },
              panDelta: { x: 0, y: 0 },
              scaleVelocity: walkZoomVel,
              headParallax: fb.headParallax,
              gesture: "idle",
              pinchStrength: 0,
              primaryTapSeq: this.primaryTapSeq,
              dismissSeq: this.dismissSeq,
              resetViewSeq: this.resetViewSeq,
              grabActive: false,
              throwEvent: this.latestThrowEvent,
              walkDepthNorm,
              walkDepthDelta,
              faceGesture: fb.faceGesture,
              bodyGesture: fb.bodyGesture,
              connection: armConn,
              diagnostics: buildDiagnostics("grab-pan", "Arming Fist", prog),
            };
          }
          this.fistLatched = true;
          this.fistGrabbingObject = fistWantedForGrab;
          this.grabAnchor = { ...mappedHandPtr };
          this.panAnchorViewport = { x: livePtr.x, y: livePtr.y };
          this.prevDragPos = { ...mappedHandPtr };
          this.lastActivationLatencyMs = Math.round(elapsed);
          this.lifecycle.step({ latched: true, satisfied: true, nowMs: now, channel: fistChannel });
        }

        const inGrace = fistLife?.phase === "grace";
        const justRecovered = Boolean(fistLife?.justRecovered);

        this.fsmState = "active";
        this.activeGesture = "grab-pan";
        this.activeChannel = this.fistGrabbingObject ? "grabThrow" : "pan";
        this.armingCandidate = null;
        this.armingSinceMs = null;
        this.openPalmSinceMs = null;
        this.heisenbergFrozenPtr = null;
        this.heisenbergFrozenAtMs = 0;
        this.heisenbergFreezeConsumed = false;
        this.heisenbergUnfreezeFrom = null;
        this.heisenbergUnfreezeAtMs = 0;

        let panDelta: Vec2 = { x: 0, y: 0 };
        if (inGrace) {
          this.smoothPanX *= 0.6;
          this.smoothPanY *= 0.6;
        } else if (justRecovered) {
          // Zero-jump grace recovery: re-seed prevDragPos and emit delta = 0!
          this.prevDragPos = { ...mappedHandPtr };
          panDelta = { x: 0, y: 0 };
        } else if (this.fistGrabbingObject || bindings.pan === "fist-drag") {
          const prev = this.prevDragPos ?? mappedHandPtr;
          const rawDelta = { x: mappedHandPtr.x - prev.x, y: mappedHandPtr.y - prev.y };
          const shaped = this.fistGrabbingObject
            ? { x: rawDelta.x * cal.panGain, y: rawDelta.y * cal.panGain }
            : evaluatePanAcceleration(rawDelta, dtSec, shapers.pan, cal.panGain);
          panDelta = shaped;
          this.smoothPanX = clamp((shaped.x / Math.max(0.012, dtSec)) * 0.45, -1, 1);
          this.smoothPanY = clamp((shaped.y / Math.max(0.012, dtSec)) * 0.45, -1, 1);
          this.prevDragPos = { ...mappedHandPtr };
        } else {
          const anchor = this.grabAnchor ?? mappedHandPtr;
          const vx = applyDeadzone((mappedHandPtr.x - anchor.x) * 3.6, cal.deadzone) * cal.panGain;
          const vy = applyDeadzone((mappedHandPtr.y - anchor.y) * 3.6, cal.deadzone) * cal.panGain;
          this.smoothPanX = this.smoothPanX * 0.5 + clamp(vx, -1, 1) * 0.5;
          this.smoothPanY = this.smoothPanY * 0.5 + clamp(vy, -1, 1) * 0.5;
        }

        this.lastPointer = livePtr;
        const anchorPt = this.panAnchorViewport ?? { x: livePtr.x, y: livePtr.y };
        const spanNorm = dist2(anchorPt, livePtr);
        const fistConn: SpatialGestureConnection = {
          channel: this.fistGrabbingObject ? "grabThrow" : "pan",
          primitiveId: this.fistGrabbingObject ? "fist-grab" : bindings.pan,
          topology: "tether",
          phase: inGrace ? "grace" : "locked",
          coordSpace: "viewport",
          pointA: anchorPt,
          pointB: { x: livePtr.x, y: livePtr.y },
          liveSpanNorm: spanNorm,
          metric: {
            value: Math.round(spanNorm * 100),
            unit: "%",
            normalized: clamp(spanNorm / 0.35, 0, 1),
          },
          label: this.fistGrabbingObject ? "Fist Grab · Carrying" : "Fist Drag · 1:1 Pan",
        };
        this.lastConnection = fistConn;

        return {
          active: true,
          pointer: this.lastPointer,
          panVelocity: { x: this.smoothPanX, y: this.smoothPanY },
          panDelta,
          scaleVelocity: walkZoomVel,
          headParallax: fb.headParallax,
          gesture: "grab-pan",
          pinchStrength: 0,
          primaryTapSeq: this.primaryTapSeq,
          dismissSeq: this.dismissSeq,
          resetViewSeq: this.resetViewSeq,
          grabActive: this.fistGrabbingObject,
          throwEvent: this.latestThrowEvent,
          walkDepthNorm,
          walkDepthDelta,
          faceGesture: fb.faceGesture,
          bodyGesture: fb.bodyGesture,
          connection: fistConn,
          diagnostics: buildDiagnostics(
            "grab-pan",
            inGrace ? `Fist grace (${Math.round(fistLife?.graceElapsedMs ?? 0)}ms)` : null,
            1,
          ),
        };
      } else if (this.fistLatched) {
        if (this.fistGrabbingObject) {
          this.computeLookbackThrowVelocity(now, livePtr);
        }
        this.fistLatched = false;
        this.fistGrabbingObject = false;
        this.grabAnchor = null;
        this.panAnchorViewport = null;
        this.prevDragPos = null;
        this.smoothPanX = 0;
        this.smoothPanY = 0;
        this.activeGesture = "idle";
        this.activeChannel = null;
        this.lastConnection = null;
        this.lifecycle.forceRelease();
        this.enterCooldown(now, 150, "Fist release shield");
        return {
          active: true,
          pointer: livePtr,
          panVelocity: { x: 0, y: 0 },
          panDelta: { x: 0, y: 0 },
          scaleVelocity: walkZoomVel,
          headParallax: fb.headParallax,
          gesture: "idle",
          pinchStrength: 0,
          primaryTapSeq: this.primaryTapSeq,
          dismissSeq: this.dismissSeq,
          resetViewSeq: this.resetViewSeq,
          grabActive: false,
          throwEvent: this.latestThrowEvent,
          walkDepthNorm,
          walkDepthDelta,
          faceGesture: fb.faceGesture,
          bodyGesture: fb.bodyGesture,
          connection: null,
          diagnostics: buildDiagnostics(rawPose, "Fist release shield (150ms)"),
        };
      }
    }

    // ------------------------------------------------------------------
    // 3B. RELAXED PINCH (Grab/Throw, Pinch-Drag Pan, Pinch-Down/Release Select + Unified Grace)
    // ------------------------------------------------------------------
    const pinchWantedForGrab =
      enabled.grabThrow &&
      bindings.grabThrow === "pinch-grab" &&
      (this.pinchGrabbingObject || Boolean(hitCtx?.hoveringGrabbable));
    const pinchWantedForPan = enabled.pan && bindings.pan === "pinch-drag";
    const pinchWantedForSelect =
      enabled.select &&
      (bindings.select === "pinch-down" ||
        bindings.select === "pinch-release" ||
        (bindings.select === "gaze-pinch" && Boolean(nonHandPointer || params.face?.gaze?.screenNorm)));

    const pinchTipPt = getHandPinchPoint(hand);
    const usePalmDragClutch =
      cal.palmAnchoredDragClutch === true && pinchWantedForSelect && pinchWantedForPan;
    const mapDragClutchPt = (pt: Vec2): Vec2 => {
      if (profile.pointerMapping === "relative-trackpad") return pt;
      if (profile.pointerMapping === "comfort-box") {
        const box = profile.comfortBox;
        return {
          x: (pt.x - box.left) / Math.max(0.05, box.right - box.left),
          y: (pt.y - box.top) / Math.max(0.05, box.bottom - box.top),
        };
      }
      return remapPointerCoordinates(pt, profile.pointerMapping, profile.comfortBox);
    };
    const palmClutchPt: Vec2 = usePalmDragClutch ? mapDragClutchPt(hand.palmCenter) : mappedHandPtr;
    const pinchMidMapped: Vec2 = usePalmDragClutch ? mapDragClutchPt(pinchTipPt) : mappedHandPtr;
    const canAimNow =
      enabled.aim &&
      (useNonHandAim ||
        (bindings.aim === "index-ray"
          ? rawIsIndexPoint
          : bindings.aim === "palm-center"
            ? !rawIsFist && !rawIsPinch
            : rawIsRelaxedAim));

    if (!inCooldown && (pinchWantedForGrab || pinchWantedForPan || pinchWantedForSelect)) {
      // Anticipatory high-velocity throw release OR deliberate fast pinch opening bypasses grace!
      const anticipatoryPinchRelease =
        this.pinchGrabbingObject &&
        this.getRecentHandSpeed(now) > 0.65 &&
        anatomy.pinchRatio > primaryPinchTh.enter * 1.18;
      const fastDeliberatePinchOpen =
        this.pinchLatched &&
        ((anatomy.pinchClosingVel > 0.75 && anatomy.pinchRatio > primaryPinchTh.velExit) ||
          anatomy.pinchRatio > primaryPinchTh.exit + 0.02);
      // Only apply dropout grace to sustained drags/grabs (quick pinch taps release crisply!)
      const pinchNeedsGrace = this.pinchLatched && (this.pinchConvertedToDrag || this.pinchGrabbingObject);
      const pinchChan: ActionChannelId = this.pinchGrabbingObject ? "grabThrow" : "pan";
      const pinchLife = pinchNeedsGrace
        ? this.lifecycle.step({
            latched: true,
            satisfied: rawIsPinch && !anticipatoryPinchRelease && !fastDeliberatePinchOpen,
            nowMs: now,
            channel: pinchChan,
            forceRelease: anticipatoryPinchRelease || fastDeliberatePinchOpen,
          })
        : null;

      // Reject fast lateral open-hand waves from accidentally tripping 1-hand pinch entry
      const avgBackCurl =
        (anatomy.fingerCurls.middle + anatomy.fingerCurls.ring + anatomy.fingerCurls.pinky) / 3;
      const lateralOpenWave =
        !this.pinchLatched &&
        this.getRecentHandSpeed(now) > 0.55 &&
        anatomy.pinchClosingVel > -0.25 &&
        avgBackCurl < 0.25 &&
        (cal.allowMovingPinchEntry !== true ||
          (bindings.close === "swipe-away" && anatomy.pinchRatio > primaryPinchTh.enter * 0.85));

      if (((rawIsPinch && !lateralOpenWave && !anticipatoryPinchRelease) || pinchLife?.alive)) {
        if (!this.pinchLatched) {
          // 28ms (exact 2-frame @ 30fps) silent micro-debounce rejects 1-frame motion-blur false dips
          // (NC-07 / NC-10) without flashing any arming pill or delaying 2nd-frame deliberate pan!
          if (this.armingCandidate !== "pinch-tap") {
            this.armingCandidate = "pinch-tap";
            this.armingSinceMs = now;
          }
          const pinchDwellMs = 28;
          const elapsed = now - (this.armingSinceMs ?? now);
          if (elapsed < pinchDwellMs) {
            this.fsmState = "arming";
            this.lastPointer = effectivePtr;
            const prog = clamp(elapsed / pinchDwellMs, 0.25, 0.98);
            return {
              active: true,
              pointer: this.lastPointer,
              panVelocity: { x: 0, y: 0 },
              panDelta: { x: 0, y: 0 },
              scaleVelocity: walkZoomVel,
              headParallax: fb.headParallax,
              gesture: enabled.aim ? "point" : "idle",
              pinchStrength,
              primaryTapSeq: this.primaryTapSeq,
              dismissSeq: this.dismissSeq,
              resetViewSeq: this.resetViewSeq,
              grabActive: false,
              throwEvent: this.latestThrowEvent,
              walkDepthNorm,
              walkDepthDelta,
              faceGesture: fb.faceGesture,
              bodyGesture: fb.bodyGesture,
              connection: null,
              diagnostics: buildDiagnostics("pinch-tap", "Confirming pinch", prog),
            };
          }

          // Latch pinch! Measure exact Heisenberg slip saved!
          this.pinchLatched = true;
          this.pinchStartedMs = now;
          this.pinchStartPtr = { ...palmClutchPt };
          if (usePalmDragClutch) {
            this.grabAnchor = { ...pinchMidMapped };
          }
          this.panAnchorViewport = { x: livePtr.x, y: livePtr.y };
          const resumingUnopenedDrag = usePalmDragClutch && this.prevDragPos !== null;
          this.prevDragPos =
            stabilizeMotion && !pinchWantedForGrab
              ? { x: livePtr.x, y: livePtr.y }
              : { ...mappedHandPtr };
          this.pinchConvertedToDrag = resumingUnopenedDrag;
          this.pinchGrabbingObject = pinchWantedForGrab;
          this.lastActivationLatencyMs = Math.round(elapsed);
          if (this.heisenbergFrozenPtr) {
            this.lastPinchDriftPx = Number(
              (dist2(livePtr, this.heisenbergFrozenPtr) * 1000).toFixed(1),
            );
          }

          // Zero-Lag Pinch-Down Select when NOT overloaded by Pinch-Grab or Pinch-Drag!
          const sharedWithDrag = pinchWantedForPan || this.pinchGrabbingObject;
          if (
            pinchWantedForSelect &&
            (bindings.select === "pinch-down" || bindings.select === "gaze-pinch") &&
            !sharedWithDrag &&
            now - this.lastTapMs >= 260
          ) {
            this.lastTapMs = now;
            this.primaryTapSeq += 1;
          }
          if (this.pinchGrabbingObject) {
            this.lifecycle.step({ latched: true, satisfied: true, nowMs: now, channel: "grabThrow" });
          }
        }

        const inGrace = pinchLife?.phase === "grace";
        const justRecovered = Boolean(pinchLife?.justRecovered);

        // While pinched: check if Grabbing Object OR transitioning into 1:1 Pinch-Drag
        this.openPalmSinceMs = null;
        this.armingCandidate = null;
        this.armingSinceMs = null;
        this.fsmState = "active";

        if (this.pinchGrabbingObject) {
          this.activeGesture = "grab-pan";
          this.activeChannel = "grabThrow";
          let panDelta: Vec2 = { x: 0, y: 0 };
          if (justRecovered) {
            this.prevDragPos = { ...mappedHandPtr };
          } else if (!inGrace) {
            const prev = this.prevDragPos ?? mappedHandPtr;
            panDelta = {
              x: (mappedHandPtr.x - prev.x) * cal.panGain,
              y: (mappedHandPtr.y - prev.y) * cal.panGain,
            };
            this.prevDragPos = { ...mappedHandPtr };
          }
          this.lastPointer = livePtr;
          const anchorPt = this.panAnchorViewport ?? { x: livePtr.x, y: livePtr.y };
          const grabConn: SpatialGestureConnection = {
            channel: "grabThrow",
            primitiveId: "pinch-grab",
            topology: "tether",
            phase: inGrace ? "grace" : "locked",
            coordSpace: "viewport",
            pointA: anchorPt,
            pointB: { x: livePtr.x, y: livePtr.y },
            liveSpanNorm: dist2(anchorPt, livePtr),
            metric: {
              value: Math.round(dist2(anchorPt, livePtr) * 100),
              unit: "%",
              normalized: clamp(dist2(anchorPt, livePtr) / 0.35, 0, 1),
            },
            label: "Pinch Grab · Carrying",
          };
          this.lastConnection = grabConn;
          return {
            active: true,
            pointer: livePtr,
            panVelocity: { x: 0, y: 0 },
            panDelta,
            scaleVelocity: walkZoomVel,
            headParallax: fb.headParallax,
            gesture: "grab-pan",
            pinchStrength: 1,
            primaryTapSeq: this.primaryTapSeq,
            dismissSeq: this.dismissSeq,
            resetViewSeq: this.resetViewSeq,
            grabActive: true,
            throwEvent: this.latestThrowEvent,
            walkDepthNorm,
            walkDepthDelta,
            faceGesture: fb.faceGesture,
            bodyGesture: fb.bodyGesture,
            connection: grabConn,
            diagnostics: buildDiagnostics(
              "grab-pan",
              inGrace ? `Grab grace (${Math.round(pinchLife?.graceElapsedMs ?? 0)}ms)` : null,
              1,
            ),
          };
        }

        // Always require a small clutch displacement deadzone (~0.012 even when select != pinch)
        // so brief finger-closings or micro-pinches never jitter or nudge the sky!
        const dragClutchDeadzone = usePalmDragClutch ? 0.0175 : pinchWantedForSelect ? 0.015 : 0.012;
        const palmTravel = this.pinchStartPtr ? dist2(palmClutchPt, this.pinchStartPtr) : 0;
        const midTravel = usePalmDragClutch && this.grabAnchor ? dist2(pinchMidMapped, this.grabAnchor) : 0;
        const pinchHoldMsNow = now - (this.pinchStartedMs ?? now);
        const openingToRelease =
          usePalmDragClutch &&
          palmTravel < 0.024 &&
          anatomy.pinchClosingVel > 0.75 &&
          anatomy.pinchRatio > primaryPinchTh.enter * 0.72;
        const firmlyPinched =
          usePalmDragClutch &&
          anatomy.pinchClosingVel <= 0.65 &&
          anatomy.pinchRatio <= primaryPinchTh.enter;
        const slowDeliberateDrag =
          usePalmDragClutch && pinchHoldMsNow >= 220 && palmTravel > 0.011;
        const wristPivotDrag = firmlyPinched && midTravel > 0.028 && palmTravel > 0.005;
        const movedPastDragClutch = usePalmDragClutch
          ? !openingToRelease &&
            (palmTravel > dragClutchDeadzone || slowDeliberateDrag || wristPivotDrag)
          : palmTravel > dragClutchDeadzone;
        const dragTrackPos: Vec2 = stabilizeMotion
          ? { x: livePtr.x, y: livePtr.y }
          : mappedHandPtr;
        if (
          pinchWantedForPan &&
          this.pinchStartPtr &&
          !this.pinchConvertedToDrag &&
          movedPastDragClutch
        ) {
          this.pinchConvertedToDrag = true;
          this.heisenbergFrozenPtr = null;
          this.heisenbergFrozenAtMs = 0;
          this.heisenbergFreezeConsumed = true;
          this.heisenbergUnfreezeFrom = null;
          this.panAnchorViewport = { x: livePtr.x, y: livePtr.y };
          this.prevDragPos = { ...dragTrackPos };
          this.lifecycle.step({ latched: true, satisfied: true, nowMs: now, channel: "pan" });
        }

        if (this.pinchConvertedToDrag) {
          this.activeGesture = "grab-pan";
          this.activeChannel = "pan";
          let dx = 0;
          let dy = 0;
          const releasingDrag =
            stabilizeMotion &&
            anatomy.pinchClosingVel > 0.65 &&
            anatomy.pinchRatio > primaryPinchTh.enter * 0.78;
          if (inGrace) {
            this.smoothPanX *= 0.6;
            this.smoothPanY *= 0.6;
          } else if (justRecovered) {
            // Zero-jump grace recovery: re-seed prevDragPos and emit delta = 0!
            this.prevDragPos = { ...dragTrackPos };
          } else if (releasingDrag) {
            // Release-kick damping: lifting the index finger off the thumb to end a drag must not whip the sky.
            this.prevDragPos = { ...dragTrackPos };
            this.smoothPanX *= 0.5;
            this.smoothPanY *= 0.5;
          } else {
            const prev = this.prevDragPos ?? dragTrackPos;
            const panCfg = stabilizeMotion
              ? {
                  ...shapers.pan,
                  accelStrength: Math.min(shapers.pan.accelStrength, 0.35),
                  deadzone: Math.max(shapers.pan.deadzone, 0.0025),
                }
              : shapers.pan;
            const shaped = evaluatePanAcceleration(
              { x: dragTrackPos.x - prev.x, y: dragTrackPos.y - prev.y },
              dtSec,
              panCfg,
              cal.panGain,
            );
            if (stabilizeMotion) {
              const mag = Math.hypot(shaped.x, shaped.y);
              const maxStep = Math.min(0.085, 1.9 * dtSec);
              if (mag > maxStep && mag > 1e-6) {
                const s = maxStep / mag;
                dx = shaped.x * s;
                dy = shaped.y * s;
              } else {
                dx = shaped.x;
                dy = shaped.y;
              }
            } else {
              dx = shaped.x;
              dy = shaped.y;
            }
            this.prevDragPos = { ...dragTrackPos };
            this.smoothPanX = clamp((dx / Math.max(0.012, dtSec)) * 0.45, -1, 1);
            this.smoothPanY = clamp((dy / Math.max(0.012, dtSec)) * 0.45, -1, 1);
          }
          this.lastPointer = livePtr;
          const anchorPt = this.panAnchorViewport ?? { x: livePtr.x, y: livePtr.y };
          const spanNorm = dist2(anchorPt, livePtr);
          const dragConn: SpatialGestureConnection = {
            channel: "pan",
            primitiveId: "pinch-drag",
            topology: "tether",
            phase: inGrace ? "grace" : "locked",
            coordSpace: "viewport",
            pointA: anchorPt,
            pointB: { x: livePtr.x, y: livePtr.y },
            liveSpanNorm: spanNorm,
            metric: {
              value: Math.round(spanNorm * 100),
              unit: "%",
              normalized: clamp(spanNorm / 0.35, 0, 1),
            },
            label: "Pinch Drag · 1:1 Pan",
          };
          this.lastConnection = dragConn;
          return {
            active: true,
            pointer: livePtr,
            panVelocity: { x: this.smoothPanX, y: this.smoothPanY },
            panDelta: { x: dx, y: dy },
            scaleVelocity: walkZoomVel,
            headParallax: fb.headParallax,
            gesture: "grab-pan",
            pinchStrength: 1,
            primaryTapSeq: this.primaryTapSeq,
            dismissSeq: this.dismissSeq,
            resetViewSeq: this.resetViewSeq,
            grabActive: false,
            throwEvent: this.latestThrowEvent,
            walkDepthNorm,
            walkDepthDelta,
            faceGesture: fb.faceGesture,
            bodyGesture: fb.bodyGesture,
            connection: dragConn,
            diagnostics: buildDiagnostics(
              "grab-pan",
              inGrace ? `Pan grace (${Math.round(pinchLife?.graceElapsedMs ?? 0)}ms)` : null,
              1,
            ),
          };
        }

        if (!pinchWantedForSelect && pinchWantedForPan) {
          // Dedicated Pinch-Drag pan mode (e.g. Select = Depth Push): stay cleanly in pan clutch
          // inside the 0.012 displacement deadzone — never emit misleading "Select · Pinch Lock"!
          this.activeGesture = "grab-pan";
          this.activeChannel = "pan";
          this.lastPointer = livePtr;
          const anchorPt = this.panAnchorViewport ?? { x: livePtr.x, y: livePtr.y };
          const clutchConn: SpatialGestureConnection = {
            channel: "pan",
            primitiveId: "pinch-drag",
            topology: "tether",
            phase: "locked",
            coordSpace: "viewport",
            pointA: anchorPt,
            pointB: { x: livePtr.x, y: livePtr.y },
            liveSpanNorm: 0,
            metric: { value: 0, unit: "%", normalized: 0 },
            label: "Pinch Drag · Ready",
          };
          this.lastConnection = clutchConn;
          return {
            active: true,
            pointer: this.lastPointer,
            panVelocity: { x: 0, y: 0 },
            panDelta: { x: 0, y: 0 },
            scaleVelocity: walkZoomVel,
            headParallax: fb.headParallax,
            gesture: "grab-pan",
            pinchStrength: 1,
            primaryTapSeq: this.primaryTapSeq,
            dismissSeq: this.dismissSeq,
            resetViewSeq: this.resetViewSeq,
            grabActive: false,
            throwEvent: this.latestThrowEvent,
            walkDepthNorm,
            walkDepthDelta,
            faceGesture: fb.faceGesture,
            bodyGesture: fb.bodyGesture,
            connection: clutchConn,
            diagnostics: buildDiagnostics("grab-pan", null, 1),
          };
        }

        this.activeGesture = "pinch-tap";
        this.activeChannel = "select";
        this.lastPointer = effectivePtr;
        const pinchConn: SpatialGestureConnection = {
          channel: "select",
          primitiveId: bindings.select,
          topology: "point",
          phase: "locked",
          coordSpace: "camera",
          pointA: pinchTipPt,
          metric: { value: 100, unit: "%", normalized: 1 },
          label: "Select · Pinch Lock",
        };
        this.lastConnection = pinchConn;
        return {
          active: true,
          pointer: this.lastPointer,
          panVelocity: { x: 0, y: 0 },
          panDelta: { x: 0, y: 0 },
          scaleVelocity: walkZoomVel,
          headParallax: fb.headParallax,
          gesture: "pinch-tap",
          pinchStrength: 1,
          primaryTapSeq: this.primaryTapSeq,
          dismissSeq: this.dismissSeq,
          resetViewSeq: this.resetViewSeq,
          grabActive: false,
          throwEvent: this.latestThrowEvent,
          walkDepthNorm,
          walkDepthDelta,
          faceGesture: fb.faceGesture,
          bodyGesture: fb.bodyGesture,
          connection: pinchConn,
          diagnostics: buildDiagnostics("pinch-tap", null, 1),
        };
      } else if (this.pinchLatched) {
        // Releasing Pinch!
        const holdDurationMs = now - (this.pinchStartedMs ?? now);
        const wasGrab = this.pinchGrabbingObject;
        const wasDrag = this.pinchConvertedToDrag;
        const sharedWithDrag = pinchWantedForPan || wasGrab;

        if (wasGrab) {
          this.computeLookbackThrowVelocity(now, livePtr);
        }

        // Fire Pinch-Release Select if user tapped quickly without dragging/grabbing!
        const releasePalmMoved =
          usePalmDragClutch &&
          this.pinchStartPtr !== null &&
          dist2(palmClutchPt, this.pinchStartPtr) > 0.02;
        let releaseTapFired = false;
        if (
          pinchWantedForSelect &&
          !wasDrag &&
          !wasGrab &&
          !releasePalmMoved &&
          (bindings.select === "pinch-release" || sharedWithDrag) &&
          holdDurationMs < 460 &&
          now - this.lastTapMs >= 260
        ) {
          this.lastTapMs = now;
          this.primaryTapSeq += 1;
          releaseTapFired = true;
          this.lastActivationLatencyMs = Math.round(holdDurationMs);
        }

        this.pinchLatched = false;
        this.pinchStartedMs = null;
        this.pinchStartPtr = null;
        if (usePalmDragClutch) {
          this.grabAnchor = null;
        }
        this.panAnchorViewport = null;
        this.pinchConvertedToDrag = false;
        this.pinchGrabbingObject = false;
        if (!(usePalmDragClutch && wasDrag)) {
          this.prevDragPos = null;
        }
        this.smoothPanX = 0;
        this.smoothPanY = 0;
        if (this.heisenbergFrozenPtr && !wasDrag && !wasGrab) {
          this.heisenbergUnfreezeFrom = { ...this.heisenbergFrozenPtr };
          this.heisenbergUnfreezeAtMs = now;
        }
        this.heisenbergFrozenPtr = null;
        this.heisenbergFrozenAtMs = 0;
        this.heisenbergFreezeConsumed = false;
        const releaseToAim = immediateAim && !releaseTapFired && !rawIsPinch && canAimNow;
        this.activeGesture = releaseTapFired ? "pinch-tap" : releaseToAim ? "point" : "idle";
        this.activeChannel = releaseTapFired ? "select" : releaseToAim ? "aim" : null;
        if (releaseToAim) {
          this.lastPointer = effectivePtr;
        }
        this.lastConnection = null;
        this.lifecycle.forceRelease();
        this.depthPokeBaseline = null;
        this.depthPokeEnteredAtMs = -Infinity;
        this.depthPokePeakVel = 0;
        this.depthPokeSettleUntilMs = Math.max(this.depthPokeSettleUntilMs, now + 380);
        this.enterCooldown(
          now,
          wasDrag || wasGrab ? 130 : 95,
          wasGrab ? "Throw/Drop release shield" : wasDrag ? "Pinch-Drag release shield" : "Pinch anti-bounce",
        );

        return {
          active: true,
          pointer: effectivePtr,
          panVelocity: { x: 0, y: 0 },
          panDelta: { x: 0, y: 0 },
          scaleVelocity: walkZoomVel,
          headParallax: fb.headParallax,
          gesture: releaseTapFired ? "pinch-tap" : releaseToAim ? "point" : "idle",
          pinchStrength: 0,
          primaryTapSeq: this.primaryTapSeq,
          dismissSeq: this.dismissSeq,
          resetViewSeq: this.resetViewSeq,
          grabActive: false,
          throwEvent: this.latestThrowEvent,
          walkDepthNorm,
          walkDepthDelta,
          faceGesture: fb.faceGesture,
          bodyGesture: fb.bodyGesture,
          connection: releaseTapFired
            ? {
                channel: "select",
                primitiveId: bindings.select,
                topology: "pulse",
                phase: "locked",
                coordSpace: "camera",
                pointA: pinchTipPt,
                metric: { value: 100, unit: "%", normalized: 1 },
                label: "Select · Tap",
              }
            : null,
          diagnostics: buildDiagnostics(
            rawPose,
            wasGrab ? "Throw/Drop release shield" : "Pinch release shield",
          ),
        };
      }
    }

    // ------------------------------------------------------------------
    // 3C. CLOSE / DISMISS (Relaxed Lateral Swipe-Away OR Strict Motionless Flat-Palm Hold)
    // ------------------------------------------------------------------
    let openPalmHoldConnection: SpatialGestureConnection | null = null;
    if (!inCooldown && enabled.close) {
      if (bindings.close === "swipe-away" && rawIsSwipeWave && this.detectLateralSwipeAway(now)) {
        this.dismissSeq += 1;
        this.activeGesture = "open-palm";
        this.activeChannel = "close";
        this.lastConnection = null;
        this.enterCooldown(now, 240, "Swipe-Away close cooldown");
        return {
          active: true,
          pointer: livePtr,
          panVelocity: { x: 0, y: 0 },
          panDelta: { x: 0, y: 0 },
          scaleVelocity: walkZoomVel,
          headParallax: fb.headParallax,
          gesture: "open-palm",
          pinchStrength: 0,
          primaryTapSeq: this.primaryTapSeq,
          dismissSeq: this.dismissSeq,
          resetViewSeq: this.resetViewSeq,
          grabActive: false,
          throwEvent: this.latestThrowEvent,
          walkDepthNorm,
          walkDepthDelta,
          faceGesture: fb.faceGesture,
          bodyGesture: fb.bodyGesture,
          connection: {
            channel: "close",
            primitiveId: "swipe-away",
            topology: "pulse",
            phase: "locked",
            coordSpace: "camera",
            pointA: { x: hand.palmCenter.x, y: hand.palmCenter.y },
            metric: { value: 100, unit: "%", normalized: 1 },
            label: "Swipe · Clear",
          },
          diagnostics: buildDiagnostics("open-palm", null, 1),
        };
      }

      // Hardened open-palm-hold: ONLY arms on a deliberate flat, squarely palm-facing, MOTIONLESS stop-sign pose!
      // NEVER hijacks moving or relaxed Open-Hand Aim!
      const palmStillForHold = this.getRecentHandSpeed(now) < 0.09;
      if (bindings.close === "open-palm-hold" && rawIsStrictPalmHold && palmStillForHold) {
        if (this.openPalmSinceMs === null) {
          this.openPalmSinceMs = now;
          this.openPalmFired = false;
        }
        const elapsed = now - this.openPalmSinceMs;
        const progress = clamp(elapsed / 520, 0, 1);

        if (!this.openPalmFired && elapsed >= 520) {
          this.openPalmFired = true;
          this.dismissSeq += 1;
          this.activeGesture = "open-palm";
          this.activeChannel = "close";
          this.fsmState = "active";
          this.lastActivationLatencyMs = Math.round(elapsed);
          this.enterCooldown(now, 220, "Open-Palm close cooldown");
          return {
            active: true,
            pointer: livePtr,
            panVelocity: { x: 0, y: 0 },
            panDelta: { x: 0, y: 0 },
            scaleVelocity: walkZoomVel,
            headParallax: fb.headParallax,
            gesture: "open-palm",
            pinchStrength: 0,
            primaryTapSeq: this.primaryTapSeq,
            dismissSeq: this.dismissSeq,
            resetViewSeq: this.resetViewSeq,
            grabActive: false,
            throwEvent: this.latestThrowEvent,
            walkDepthNorm,
            walkDepthDelta,
            faceGesture: fb.faceGesture,
            bodyGesture: fb.bodyGesture,
            connection: {
              channel: "close",
              primitiveId: "open-palm-hold",
              topology: "pulse",
              phase: "locked",
              coordSpace: "camera",
              pointA: { x: hand.palmCenter.x, y: hand.palmCenter.y },
              metric: { value: 100, unit: "%", normalized: 1 },
              label: "Open Palm · Clear",
            },
            diagnostics: buildDiagnostics("open-palm", null, 1),
          };
        }

        // Only surface charge arc after 260ms of unmistakable motionless flat hold — never drops Aim to idle!
        if (elapsed >= 260) {
          openPalmHoldConnection = {
            channel: "close",
            primitiveId: "open-palm-hold",
            topology: "arc",
            phase: "approaching",
            coordSpace: "camera",
            pointA: { x: hand.palmCenter.x, y: hand.palmCenter.y },
            metric: {
              value: Math.round(progress * 100),
              unit: "%",
              normalized: progress,
            },
            label: `Hold Palm ${Math.round(progress * 100)}%`,
          };
        }
      } else {
        if (
          bindings.close === "open-palm-hold" &&
          anatomy.fingerCurls.index < 0.28 &&
          anatomy.fingerCurls.middle < 0.28 &&
          anatomy.fingerCurls.ring < 0.28 &&
          anatomy.fingerCurls.pinky < 0.28 &&
          anatomy.palmFacing < 0.32 &&
          palmStillForHold
        ) {
          blockReason = "Face palm toward camera to hold-clear";
        }
        this.openPalmSinceMs = null;
        this.openPalmFired = false;
      }
    } else {
      this.openPalmSinceMs = null;
      this.openPalmFired = false;
    }

    // ------------------------------------------------------------------
    // 3D. AIM / POINT (Open Hand, Relaxed Hand, or Index Ray — Zero Clash!)
    // ------------------------------------------------------------------
    let gesture: SpatialGestureKind = "idle";
    let armingProgress = 0;
    const allowAimInCooldown = immediateAim && inCooldown;

    if (faceSelectFired) {
      gesture = "pinch-tap";
      this.activeGesture = "pinch-tap";
      this.activeChannel = "select";
      this.fsmState = "active";
    } else if ((!inCooldown || allowAimInCooldown) && canAimNow) {
      if (this.activeGesture !== "point") {
        if (this.armingCandidate !== "point") {
          this.armingCandidate = "point";
          this.armingSinceMs = now;
        }
        const aimDwellMs = allowAimInCooldown ? 0 : bindings.aim === "index-ray" ? 55 : 35;
        const elapsed = now - (this.armingSinceMs ?? now);
        if (elapsed >= aimDwellMs) {
          this.activeGesture = "point";
          this.activeChannel = "aim";
          this.fsmState = allowAimInCooldown ? "cooldown" : "active";
          this.armingCandidate = null;
          this.armingSinceMs = null;
          gesture = "point";
          armingProgress = 1;
        } else {
          this.fsmState = "arming";
          armingProgress = elapsed / aimDwellMs;
        }
      } else {
        gesture = "point";
        this.activeChannel = "aim";
        this.fsmState = allowAimInCooldown ? "cooldown" : "active";
        armingProgress = 1;
      }
    } else {
      this.activeGesture = "idle";
      this.activeChannel = null;
      this.armingCandidate = null;
      this.armingSinceMs = null;
      this.fsmState = inCooldown ? "cooldown" : "idle";
      if (!blockReason && enabled.aim && bindings.aim === "index-ray" && !rawIsIndexPoint) {
        blockReason = "Neutral hand (extend index finger to point)";
      }
    }

    // ------------------------------------------------------------------
    // 3E. DEPTH-MAP PUSH / POKE SELECT (Push Open Hand Forward -> Click!)
    // Completely orthogonal to 1-Hand Pinch Drag & 2-Hand Pinch Zoom!
    // ------------------------------------------------------------------
    let outPtr = effectivePtr;
    let depthPushProgress = 0;
    const handOpenForDepthPush =
      !rawIsPinch &&
      !rawIsFist &&
      anatomy.fingerCurls.index < 0.45 &&
      anatomy.fingerCurls.middle < 0.45 &&
      anatomy.fingerCurls.ring < 0.62;
    if (
      !inCooldown &&
      enabled.select &&
      (bindings.select === "depth-poke" || bindings.select === "depth-glass-poke") &&
      handOpenForDepthPush
    ) {
      // Body-relative depth (palm minus operator torso) + body-normalized hand scale:
      // NEVER uses wrist-centered worldLandmarks.z! Immune to whole-body leaning forward
      // and invariant across seated-close (0.6m) vs standing-away (2.5m) camera distances.
      const denseDepth = sampleDepthGridAtHand(params.depth, hand.palmCenter);
      let torsoDepth: number | null = null;
      if (denseDepth !== null && params.depth) {
        const lSh = params.pose ? getPoseJoint2D(params.pose, "leftShoulder") : undefined;
        const rSh = params.pose ? getPoseJoint2D(params.pose, "rightShoulder") : undefined;
        if (isLandmarkVisible(lSh, 0.25) && isLandmarkVisible(rSh, 0.25)) {
          torsoDepth = sampleDepthGridAtHand(params.depth, {
            x: (lSh!.x + rSh!.x) * 0.5,
            y: clamp((lSh!.y + rSh!.y) * 0.5 + 0.08, 0.05, 0.95),
          });
        } else if (params.face) {
          torsoDepth = sampleDepthGridAtHand(params.depth, {
            x: clamp(params.face.center.x, 0.05, 0.95),
            y: clamp(params.face.center.y + params.face.scaleNorm * 1.05, 0.1, 0.94),
          });
        }
      }
      const relDenseDepth =
        denseDepth !== null
          ? torsoDepth !== null
            ? clamp(0.5 + (denseDepth - torsoDepth) * 1.45, 0, 1)
            : denseDepth
          : null;

      const bodyRef = resolveBodyScaleReference({
        hands: [hand],
        face: params.face,
        pose: params.pose,
        baseline: this.faceBody.getBaseline(),
      });
      const scaleDepth =
        bodyRef.source !== "hand-estimate" && bodyRef.source !== "default"
          ? clamp((hand.scaleNorm / Math.max(0.06, bodyRef.headWidthNorm) - 0.55) / 1.15, 0, 1)
          : clamp((hand.scaleNorm - 0.07) / 0.24, 0, 1);

      const usesDense = relDenseDepth !== null;
      const rawZ = usesDense ? relDenseDepth! * 0.72 + scaleDepth * 0.28 : scaleDepth;
      // If depth source toggles between CoreML dense depth and scale-only fallback (e.g., transient
      // lane miss), re-anchor cleanly so the step discontinuity NEVER fires a phantom Depth Push!
      const depthSourceChanged =
        this.depthPokeUsedDense !== null && this.depthPokeUsedDense !== usesDense;
      this.depthPokeUsedDense = usesDense;
      if (depthSourceChanged) {
        this.depthPokeFilter.reset();
        this.depthPokePrevZ = null;
        this.depthPokePrevAtMs = 0;
        this.depthPokePeakVel = 0;
        this.depthPokeSettleUntilMs = Math.max(this.depthPokeSettleUntilMs, now + 260);
      }

      const z = this.depthPokeFilter.filter(rawZ, now);
      const dtZ = this.depthPokePrevAtMs > 0 ? (now - this.depthPokePrevAtMs) / 1000 : 0;
      const zVel =
        this.depthPokePrevZ !== null && dtZ > 0.004 && dtZ < 0.25
          ? (z - this.depthPokePrevZ) / dtZ
          : 0;
      this.depthPokePrevZ = z;
      this.depthPokePrevAtMs = now;
      if (zVel > this.depthPokePeakVel) {
        this.depthPokePeakVel = zVel;
        this.depthPokePeakVelAtMs = now;
      } else if (now - this.depthPokePeakVelAtMs > 340 || zVel < -0.06) {
        this.depthPokePeakVel = Math.max(0, zVel);
        this.depthPokePeakVelAtMs = now;
      }

      const lateralCalm = this.getRecentHandSpeed(now) < 0.36;
      const DEPTH_POKE_ENTRY_SETTLE_MS = 200;
      if (!Number.isFinite(this.depthPokeEnteredAtMs)) {
        this.depthPokeEnteredAtMs = now;
        this.depthPokeBaseline = z;
        this.depthPokePeakVel = 0;
      }
      const inEntrySettle =
        now - this.depthPokeEnteredAtMs < DEPTH_POKE_ENTRY_SETTLE_MS ||
        now < this.depthPokeSettleUntilMs;

      if (bindings.select === "depth-glass-poke") {
        // Absolute Z-Plane Glass Breakthrough (crosses 0.72 glass threshold -> click; unlatches below 0.62)
        const glassThresh = 0.72;
        if (this.depthPokeLatched) {
          if (z <= glassThresh - 0.1) this.depthPokeLatched = false;
        } else if (!inEntrySettle && lateralCalm) {
          const prog = clamp((z - 0.45) / (glassThresh - 0.45), 0, 1);
          if (prog > 0.25) {
            armingProgress = prog;
            depthPushProgress = prog;
          }
          if (z >= glassThresh && now - this.lastTapMs >= 400) {
            this.primaryTapSeq += 1;
            this.lastTapMs = now;
            this.depthPokeLatched = true;
            gesture = "pinch-tap";
            this.activeChannel = "select";
            armingProgress = 1;
            depthPushProgress = 1;
          }
        }
      } else if (inEntrySettle) {
        // Absorb da2-coreml / depth-filter temporal ramp & post-pinch/zoom hand uncurl bounce
        // so raising a hand or releasing a pinch/zoom never false-triggers depthPokeTrigger.
        this.depthPokeBaseline = z;
        this.depthPokePeakVel = 0;
        this.depthPokeFrozenPtr = null;
        this.depthPokeFrozenAtMs = 0;
        if (gesture === "point") {
          armingProgress = 0;
        }
      } else {
        if (this.depthPokeBaseline === null) {
          this.depthPokeBaseline = z;
        } else if (!this.depthPokeLatched) {
          const deltaFromBase = z - this.depthPokeBaseline;
          // Freeze baseline ONLY during a genuine forward arm thrust (zVel > 0.16 or active peakVel >= 0.22).
          // Slow posture drift smoothly adapts baseline so resting closer to the camera NEVER accumulates a phantom click!
          if (deltaFromBase < 0) {
            this.depthPokeBaseline += deltaFromBase * 0.22;
          } else if (zVel <= 0.16 && this.depthPokePeakVel < 0.22) {
            this.depthPokeBaseline += deltaFromBase * 0.12;
          }
        }

        const pushDelta = z - this.depthPokeBaseline;
        const PUSH_TRIGGER = clamp(shapers.depthPokeTrigger, 0.04, 0.24);
        // Always require genuine forward arm thrust velocity (never let slow posture drift or
        // depth-model warmup ramp bypass velocity just because pushDelta grew slowly).
        const hasForwardThrust = this.depthPokePeakVel >= 0.28;

        if (this.depthPokeLatched) {
          this.depthPokePeak = Math.max(this.depthPokePeak, z);
          if (z <= this.depthPokePeak - 0.035 || pushDelta <= 0.03) {
            this.depthPokeLatched = false;
            this.depthPokeBaseline = z;
            this.depthPokePeakVel = 0;
            this.depthPokeFrozenPtr = null;
            this.depthPokeFrozenAtMs = 0;
          }
          armingProgress = 0;
        } else {
          const pushProg = lateralCalm ? clamp(pushDelta / PUSH_TRIGGER, 0, 1) : 0;
          const activeThrustProgress =
            this.depthPokePeakVel >= 0.22 || pushDelta >= PUSH_TRIGGER * 1.35;
          if (pushProg >= 0.38 && activeThrustProgress && this.depthPokeFrozenPtr === null) {
            // Freeze aim pointer from 80ms before forward thrust began (Heisenberg Depth Aim Freeze!)
            const prePokeAim = this.lookupAimBefore(now, 80) ?? { x: effectivePtr.x, y: effectivePtr.y };
            this.depthPokeFrozenPtr = { x: prePokeAim.x, y: prePokeAim.y };
            this.depthPokeFrozenAtMs = now;
          } else if (
            pushProg < 0.25 ||
            !activeThrustProgress ||
            (this.depthPokeFrozenPtr !== null && now - this.depthPokeFrozenAtMs > 280)
          ) {
            this.depthPokeFrozenPtr = null;
            this.depthPokeFrozenAtMs = 0;
          }
          if (this.depthPokeFrozenPtr) {
            outPtr = { x: this.depthPokeFrozenPtr.x, y: this.depthPokeFrozenPtr.y, confidence: effectivePtr.confidence };
          }
          if (pushProg >= 0.38 && activeThrustProgress) {
            armingProgress = pushProg;
            depthPushProgress = pushProg;
          } else if (gesture === "point") {
            armingProgress = 0;
          }

          if (lateralCalm && pushDelta >= PUSH_TRIGGER && hasForwardThrust && now - this.lastTapMs >= 420) {
            this.primaryTapSeq += 1;
            this.lastTapMs = now;
            this.depthPokeLatched = true;
            this.depthPokePeak = z;
            this.depthPokePeakVel = 0;
            gesture = "pinch-tap";
            this.activeChannel = "select";
            armingProgress = 1;
            depthPushProgress = 1;
          }
        }
      }
    } else if (
      (bindings.select !== "depth-poke" && bindings.select !== "depth-glass-poke") ||
      rawIsPinch ||
      rawIsFist
    ) {
      this.depthPokeFrozenPtr = null;
      this.depthPokeFrozenAtMs = 0;
      this.depthPokeBaseline = null;
      this.depthPokeEnteredAtMs = -Infinity;
      this.depthPokePrevZ = null;
      this.depthPokePrevAtMs = 0;
      this.depthPokePeakVel = 0;
      this.depthPokeLatched = false;
    }

    // Dwell-to-select while aiming
    if (
      gesture === "point" &&
      enabled.select &&
      bindings.select === "dwell-hold" &&
      now >= this.dwellCooldownUntilMs
    ) {
      if (!this.dwellAnchor || dist2(this.dwellAnchor, effectivePtr) > 0.025) {
        this.dwellAnchor = { x: effectivePtr.x, y: effectivePtr.y };
        this.dwellSinceMs = now;
      } else if (this.dwellSinceMs !== null) {
        const dp = clamp((now - this.dwellSinceMs) / 600, 0, 1);
        armingProgress = dp;
        if (dp >= 1) {
          this.primaryTapSeq += 1;
          this.dwellCooldownUntilMs = now + 520;
          this.dwellSinceMs = null;
          this.dwellAnchor = null;
          gesture = "pinch-tap";
          this.activeChannel = "select";
        }
      }
    } else {
      this.dwellAnchor = null;
      this.dwellSinceMs = null;
    }

    const closingAimCursorHold =
      stabilizeMotion &&
      enabled.aim &&
      !rawIsFist &&
      !rawIsPinch &&
      anatomy.fingerCurls.index <= 0.5;
    const showPointer =
      gesture !== "idle" ||
      useNonHandAim ||
      closingAimCursorHold ||
      (canAimNow && (!inCooldown || allowAimInCooldown));
    this.lastPointer = showPointer ? outPtr : this.lastPointer;

    // Emit ambient physical connection hints when approaching a Pinch, Depth Poke, Dwell, or Palm Hold!
    let finalConnection: SpatialGestureConnection | null = openPalmHoldConnection;
    if (!finalConnection && !inCooldown) {
      if (
        enabled.select &&
        (bindings.select === "depth-poke" || bindings.select === "depth-glass-poke") &&
        depthPushProgress > 0.16 &&
        handOpenForDepthPush
      ) {
        finalConnection = {
          channel: "select",
          primitiveId: bindings.select,
          topology: "depth-axis",
          phase: gesture === "pinch-tap" ? "locked" : "approaching",
          coordSpace: "camera",
          pointA: { x: hand.palmCenter.x, y: hand.palmCenter.y },
          metric: {
            value: Math.round(depthPushProgress * 100),
            unit: "%",
            normalized: depthPushProgress,
          },
          label: gesture === "pinch-tap" ? "Depth Push · Select" : `Depth Push ${Math.round(depthPushProgress * 100)}%`,
        };
      } else if (
        enabled.select &&
        bindings.select === "dwell-hold" &&
        this.dwellSinceMs !== null &&
        armingProgress > 0.12
      ) {
        finalConnection = {
          channel: "select",
          primitiveId: "dwell-hold",
          topology: "arc",
          phase: gesture === "pinch-tap" ? "locked" : "approaching",
          coordSpace: "viewport",
          pointA: { x: outPtr.x, y: outPtr.y },
          metric: {
            value: Math.round(armingProgress * 100),
            unit: "%",
            normalized: armingProgress,
          },
          label: gesture === "pinch-tap" ? "Dwell Select" : `Dwell ${Math.round(armingProgress * 100)}%`,
        };
      }
    }
    this.lastConnection = null;

    return {
      active: gesture !== "idle" || Math.abs(effectiveWalkOrRollZoomVel) > 0.01 || Math.abs(walkDepthNorm) > 0.02,
      pointer: showPointer ? outPtr : null,
      panVelocity: { x: 0, y: 0 },
      panDelta: { x: 0, y: 0 },
      scaleVelocity: effectiveWalkOrRollZoomVel,
      scaleDeltaLog: wristRollDeltaLog !== 0 ? wristRollDeltaLog : undefined,
      headParallax: fb.headParallax,
      gesture,
      pinchStrength: pinchWantedForSelect || pinchWantedForPan || pinchWantedForGrab ? pinchStrength : 0,
      primaryTapSeq: this.primaryTapSeq,
      dismissSeq: this.dismissSeq,
      resetViewSeq: this.resetViewSeq,
      grabActive: false,
      throwEvent: this.latestThrowEvent,
      walkDepthNorm,
      walkDepthDelta,
      faceGesture: fb.faceGesture,
      bodyGesture: fb.bodyGesture,
      connection: finalConnection,
      diagnostics: buildDiagnostics(rawPose, blockReason, armingProgress),
    };
  }
}
