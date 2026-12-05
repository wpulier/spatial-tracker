import {
  DEFAULT_COMFORT_BOX,
  type ComfortBoxRect,
  type FingerCurlVector,
  type HandAnatomy,
  type HandRigKind,
  type PointerMappingMode,
  type SpatialHand,
  type SpatialLandmark,
  type Vec2,
  type Vec3,
} from "../protocol";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function len3(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

/** Exact closest distance between a point and segment `[s0, s1]` under weighted Z metric. */
function pointToSegmentDistWeighted(p: Vec3, s0: Vec3, s1: Vec3, zWeight: number): number {
  const vx = s1.x - s0.x;
  const vy = s1.y - s0.y;
  const vz = (s1.z - s0.z) * zWeight;
  const wx = p.x - s0.x;
  const wy = p.y - s0.y;
  const wz = (p.z - s0.z) * zWeight;
  const denom = vx * vx + vy * vy + vz * vz;
  const t = denom > 1e-10 ? clamp((wx * vx + wy * vy + wz * vz) / denom, 0, 1) : 1;
  return Math.hypot(wx - vx * t, wy - vy * t, wz - vz * t);
}

/**
 * Closest distance between two short distal fingertip-pad segments `[a0, a1]` and `[b0, b1]`.
 * Captures both tip-to-tip and natural pad-to-pad / side-pad pinches without expanding
 * into proximal joints (`PIP`/`MCP`).
 */
function segmentToSegmentDistWeighted(
  a0: Vec3,
  a1: Vec3,
  b0: Vec3,
  b1: Vec3,
  zWeight: number,
): number {
  // For two short distal segments (~1cm), sampling the 4 endpoint-to-segment distances
  // plus midpoint-to-segment matches the exact continuous minimum within <1%.
  const aMid = lerp3(a0, a1, 0.5);
  const bMid = lerp3(b0, b1, 0.5);
  return Math.min(
    pointToSegmentDistWeighted(a1, b0, b1, zWeight),
    pointToSegmentDistWeighted(b1, a0, a1, zWeight),
    pointToSegmentDistWeighted(a0, b0, b1, zWeight),
    pointToSegmentDistWeighted(b0, a0, a1, zWeight),
    pointToSegmentDistWeighted(aMid, b0, b1, zWeight),
    pointToSegmentDistWeighted(bMid, a0, a1, zWeight),
  );
}

function isJointVisible(lm: SpatialLandmark | undefined, visibilityUnreported = false): boolean {
  if (!lm) return false;
  if (!Number.isFinite(lm.x) || !Number.isFinite(lm.y)) return false;
  if (visibilityUnreported) return true;
  return lm.visibility === undefined || lm.visibility > 0.05;
}

/**
 * True when every one of the hand's 21 joints says visibility 0. Browser MediaPipe's hand model
 * doesn't fill visibility in at all (it's 0 on every joint of every frame), so 0 there means
 * "not reported", not "hidden". A rig that reports real per-joint visibility never hits this.
 */
export function handVisibilityAllZero(hand: SpatialHand): boolean {
  const lms = hand.landmarks;
  if (lms.length < 21) return false;
  for (let i = 0; i < 21; i++) {
    if (lms[i]?.visibility !== 0) return false;
  }
  return true;
}

/**
 * Computes palm-facing- and depth-adaptive Z weight for monocular 3D hand rigs:
 * - Palm/back facing camera with small/moderate Z gap (`dzNorm <= 0.35`): dampens noisy
 *   monocular Z (`~0.50`) so phantom 2–3cm depth errors never block a real pinch.
 * - Large Z gap (`dzNorm >= 0.53`, e.g. straight-at-camera foreshortened pointing) OR
 *   edge-on/sideways hand (`|palmFacing| ~ 0`): restores strong Z weight (`0.85`) so true
 *   depth separation along the camera axis is preserved with zero false pinches.
 */
function monocularPinchZWeight(palmFacing: number, is3D: boolean, dzNorm: number): number {
  if (!is3D) return 0.5;
  // Smooth attenuation down to |palmFacing| = 0.12 removes the 0.32 cliff for oblique pinches
  const facingNorm = clamp((Math.abs(palmFacing) - 0.12) / 0.65, 0, 1);
  const base = clamp(0.84 - facingNorm * 0.34, 0.5, 0.84);
  const depthTrust = clamp((dzNorm - 0.34) / 0.16, 0, 1);
  return base + (0.86 - base) * depthTrust;
}

function toScreen2DPoints(
  hand: SpatialHand,
  aspectRatio: number,
): { pts2D: Vec3[]; scale2D: number } {
  const ar = Number.isFinite(aspectRatio) && aspectRatio > 0.2 ? aspectRatio : 16 / 9;
  const pts2D: Vec3[] = hand.landmarks.slice(0, 21).map((p) => ({
    x: p.x * ar,
    y: p.y,
    z: 0,
  }));
  const wrist = pts2D[0] ?? { x: 0.5 * ar, y: 0.5, z: 0 };
  const midMcp = pts2D[9] ?? wrist;
  const idxMcp = pts2D[5] ?? wrist;
  const pnkMcp = pts2D[17] ?? wrist;
  const scale2D = Math.max(
    0.035,
    dist3(wrist, midMcp),
    dist3(idxMcp, pnkMcp) * 1.12,
  );
  return { pts2D, scale2D };
}

/**
 * Computes scale-invariant distal-pad pinch ratio between thumb (`[3]->[4]`) and any finger
 * (`[dip]->[tip]`) using palm-plane-consistent 2D/3D fusion:
 * - Palm/back facing camera (`|palmFacing| >= 0.30`) without straight-at-camera foreshortening:
 *   thumb and finger are coplanar in the image plane, so crisp aspect-corrected 2D distal-pad
 *   contact (`ratio2D`) is authoritative — immune to both MediaPipe's monocular Z hallucination
 *   on touching fingers (`dz ~ 0.45–0.65`) AND downward 3D bias on relaxed open palms.
 * - Straight-at-camera foreshortening (`dzNorm > 0.72` or `fingerProjectZ > 0.45 && dzNorm > 0.55`)
 *   or edge-on hands (`|palmFacing| < 0.30`): engages full 3D depth separation (`ratio3D`) so
 *   pointing straight at the lens never triggers a false pinch.
 */
function computeFingerPinchRatio(params: {
  hand: SpatialHand;
  pts: Vec3[];
  is3D: boolean;
  handScale: number;
  palmFacing: number;
  aspectRatio: number;
  fingerDipIdx: number;
  fingerTipIdx: number;
  screen2D?: { pts2D: Vec3[]; scale2D: number };
  /** The rig doesn't report joint visibility (see `handVisibilityAllZero`): treat its joints as seen. */
  visibilityUnreported?: boolean;
  /** The depth-gap-only "pointing at the camera" rule also needs a straight finger (calibration `pointingNeedsStraightFinger`). */
  pointingNeedsStraightFinger?: boolean;
}): number {
  const { hand, pts, is3D, handScale, palmFacing, aspectRatio, fingerDipIdx, fingerTipIdx } = params;
  const invScale = 1 / Math.max(0.03, handScale);

  const lms = hand.landmarks;
  const seen = (lm: SpatialLandmark | undefined) => isJointVisible(lm, params.visibilityUnreported === true);
  const thumbDipOk = seen(lms[3]) && seen(lms[4]);
  const fingerDipOk = seen(lms[fingerDipIdx]) && seen(lms[fingerTipIdx]);

  // Crisp aspect-corrected 2D distal-pad contact (distal 35% of terminal phalanx: 0.65..1.0)
  const s2d = params.screen2D ?? toScreen2DPoints(hand, aspectRatio);
  const p2 = s2d.pts2D;
  const sa0 = thumbDipOk ? lerp3(p2[3], p2[4], 0.65) : p2[4];
  const sa1 = p2[4];
  const sb0 = fingerDipOk ? lerp3(p2[fingerDipIdx], p2[fingerTipIdx], 0.65) : p2[fingerTipIdx];
  const sb1 = p2[fingerTipIdx];
  const ratio2D = segmentToSegmentDistWeighted(sa0, sa1, sb0, sb1, 0) / s2d.scale2D;

  if (!is3D) {
    return ratio2D;
  }

  const dzNorm = Math.abs(pts[4].z - pts[fingerTipIdx].z) * invScale;
  const fingerMcpIdx = Math.max(0, fingerDipIdx - 2);
  // MediaPipe worldLandmarks uses -Z toward camera; positive fingerProjectZ = finger projecting at lens.
  // A curled pinch arch (fingerStraightness ~ 1.15..1.40) cannot physically be pointing straight at the lens,
  // whereas foreshortened straight-at-camera pointing has both extended finger (>1.55) and large Z projection.
  const fingerProjectZ = (pts[fingerMcpIdx].z - pts[fingerTipIdx].z) * invScale;
  const fingerStraightness =
    dist3(pts[0], pts[fingerTipIdx]) / Math.max(0.02, dist3(pts[0], pts[fingerMcpIdx]));
  const straightFinger = fingerStraightness > 1.55;
  const isForeshortenedPoint =
    (dzNorm > 0.82 && (params.pointingNeedsStraightFinger !== true || straightFinger)) ||
    (straightFinger && fingerProjectZ > 0.45 && dzNorm > 0.52);

  // Palm or back squarely facing camera with no straight-at-camera foreshortening -> 2D is coplanar truth!
  if (
    !isForeshortenedPoint &&
    Math.abs(palmFacing) >= 0.3 &&
    seen(lms[4]) &&
    seen(lms[fingerTipIdx])
  ) {
    return ratio2D;
  }

  const zWeight = monocularPinchZWeight(palmFacing, true, dzNorm);
  const a0 = thumbDipOk ? lerp3(pts[3], pts[4], 0.65) : pts[4];
  const a1 = pts[4];
  const b0 = fingerDipOk ? lerp3(pts[fingerDipIdx], pts[fingerTipIdx], 0.65) : pts[fingerTipIdx];
  const b1 = pts[fingerTipIdx];
  const ratio3D = segmentToSegmentDistWeighted(a0, a1, b0, b1, zWeight) * invScale;

  if (isForeshortenedPoint) {
    return Math.max(ratio3D, ratio2D);
  }

  // Oblique hand (0.12 <= |palmFacing| < 0.30): fuse 2D contact ONLY for genuine touching fingers
  // with bounded Z separation so oblique pinches catch cleanly without pulling open hands downward.
  if (
    Math.abs(palmFacing) >= 0.12 &&
    dzNorm < 0.38 &&
    ratio2D < 0.3 &&
    seen(lms[4]) &&
    seen(lms[fingerTipIdx])
  ) {
    const fused2D = ratio2D * 1.08 + Math.max(0, dzNorm - 0.16) * 0.24;
    return Math.min(ratio3D, fused2D);
  }

  return Math.max(ratio3D, ratio2D * 0.92);
}

/** Returns bend angle in degrees (0° = completely straight continuation, 180° = folded back on itself) */
function bendAngleDeg(vPrev: Vec3, vNext: Vec3): number {
  const l1 = len3(vPrev);
  const l2 = len3(vNext);
  if (l1 < 1e-6 || l2 < 1e-6) return 0;
  const dot = (vPrev.x * vNext.x + vPrev.y * vNext.y + vPrev.z * vNext.z) / (l1 * l2);
  return (Math.acos(clamp(dot, -1, 1)) * 180) / Math.PI;
}

export function detectHandRigKind(hand: SpatialHand): HandRigKind {
  const id = hand.engineId ?? "";
  if (id.startsWith("browser:mediapipe-") && hand.worldLandmarks && hand.worldLandmarks.length >= 21) {
    return "mediapipe-3d";
  }
  if (id === "backend:rtmw3d" && hand.worldLandmarks && hand.worldLandmarks.length >= 21) {
    return "rtmw3d-3d";
  }
  if (id === "backend:apple-vision-hands") {
    return "vision-2d";
  }
  if (hand.worldLandmarks && hand.worldLandmarks.length >= 21) {
    return "mediapipe-3d";
  }
  return "generic-2d";
}

function isPhysicalRightHand(hand: SpatialHand): boolean | null {
  if (hand.handedness === "Unknown") return null;
  // MediaPipe HandLandmarker & GestureRecognizer run on unmirrored <video> frames with selfie
  // handedness assumption, meaning a physical Right hand is emitted as handedness="Left".
  // MediaPipe Holistic, Apple Vision, Python MP (pre-normalized), RTMW3D, WiLoR/Hamba, and
  // synthetic fixtures emit anatomical handedness directly.
  if (
    hand.engineId === "browser:mediapipe-hands" ||
    hand.engineId === "browser:mediapipe-gesture"
  ) {
    return hand.handedness === "Left";
  }
  return hand.handedness === "Right";
}

function toMetricPoints(
  hand: SpatialHand,
  aspectRatio: number,
): { pts: Vec3[]; is3D: boolean; handScale: number } {
  const use3D = Boolean(hand.worldLandmarks && hand.worldLandmarks.length >= 21);
  if (use3D && hand.worldLandmarks) {
    const pts = hand.worldLandmarks.slice(0, 21).map((p) => ({ x: p.x, y: p.y, z: p.z }));
    const wrist = pts[0];
    const midMcp = pts[9];
    const idxMcp = pts[5];
    const pnkMcp = pts[17];
    const handScale = Math.max(
      0.03,
      dist3(wrist, midMcp),
      dist3(idxMcp, pnkMcp) * 1.12,
    );
    return { pts, is3D: true, handScale };
  }

  const ar = Number.isFinite(aspectRatio) && aspectRatio > 0.2 ? aspectRatio : 16 / 9;
  const src: SpatialLandmark[] = hand.landmarks;
  const pts: Vec3[] = src.slice(0, 21).map((p) => ({
    x: p.x * ar,
    y: p.y,
    z: (p.z ?? 0) * ar * 0.5,
  }));
  const wrist = pts[0] ?? { x: 0.5 * ar, y: 0.5, z: 0 };
  const midMcp = pts[9] ?? wrist;
  const idxMcp = pts[5] ?? wrist;
  const pnkMcp = pts[17] ?? wrist;
  const handScale = Math.max(
    0.035,
    dist3(wrist, midMcp),
    dist3(idxMcp, pnkMcp) * 1.12,
  );
  return { pts, is3D: false, handScale };
}

function computeFingerCurl(
  pts: Vec3[],
  handScale: number,
  mcpIdx: number,
  pipIdx: number,
  dipIdx: number,
  tipIdx: number,
  is3D: boolean,
): number {
  const wrist = pts[0];
  const mcp = pts[mcpIdx];
  const pip = pts[pipIdx];
  const dip = pts[dipIdx];
  const tip = pts[tipIdx];

  // Distance ratio fallback (works even if intermediate PIP/DIP joints are noisy or simplified)
  const dMcp = Math.max(handScale * 0.45, dist3(wrist, mcp));
  const dTip = dist3(wrist, tip);
  const ratio = dTip / dMcp;
  // Straight finger: ratio ~ 1.85..2.10 -> curl 0.0; curled fist: ratio ~ 0.85..1.18 -> curl 1.0
  const distCurl = clamp((1.88 - ratio) / 0.82, 0, 1);

  const b0 = sub3(mcp, wrist);
  const b1 = sub3(pip, mcp);
  const b2 = sub3(dip, pip);
  const b3 = sub3(tip, dip);

  const minBone = handScale * 0.1;
  const hasBones = len3(b1) > minBone && len3(b2) > minBone * 0.7 && len3(b3) > minBone * 0.5;
  if (!hasBones) {
    return distCurl;
  }

  const bendMcp = bendAngleDeg(b0, b1);
  const bendPip = bendAngleDeg(b1, b2);
  const bendDip = bendAngleDeg(b2, b3);
  const weightedBend = bendMcp * 0.22 + bendPip * 0.52 + bendDip * 0.26;
  // Straight: ~8–16 deg -> 0.0; Tight curl: ~78–105 deg -> 1.0
  const angleCurl = clamp((weightedBend - 14) / 70, 0, 1);

  // In true 3D metric landmarks, joint angles are completely immune to camera foreshortening!
  // In 2D landmarks, blend angles + wrist-distance ratio evenly for resilience.
  const angleWeight = is3D ? 0.78 : 0.55;
  return clamp(angleCurl * angleWeight + distCurl * (1 - angleWeight), 0, 1);
}

function computeThumbCurl(pts: Vec3[], handScale: number, is3D: boolean): number {
  const cmc = pts[1];
  const mcp = pts[2];
  const ip = pts[3];
  const tip = pts[4];
  const pinkyMcp = pts[17];

  const oppositionDist = dist3(tip, pinkyMcp) / Math.max(0.03, handScale);
  // Abducted open thumb: oppositionDist ~ 1.25..1.65 -> curl 0; tucked across palm: ~0.55 -> curl 1
  const oppCurl = clamp((1.32 - oppositionDist) / 0.75, 0, 1);

  const b1 = sub3(mcp, cmc);
  const b2 = sub3(ip, mcp);
  const b3 = sub3(tip, ip);
  const minBone = handScale * 0.08;
  if (len3(b1) <= minBone || len3(b2) <= minBone || len3(b3) <= minBone * 0.7) {
    return oppCurl;
  }
  const bend = bendAngleDeg(b1, b2) * 0.45 + bendAngleDeg(b2, b3) * 0.55;
  const angleCurl = clamp((bend - 16) / 62, 0, 1);
  const w = is3D ? 0.6 : 0.45;
  return clamp(angleCurl * w + oppCurl * (1 - w), 0, 1);
}

/**
 * Computes chirality- and mirror-normalized palm facing scalar:
 *   +1.0 = palm squarely facing camera
 *    0.0 = edge-on (sideways hand)
 *   -1.0 = dorsal / back of hand facing camera
 */
export function computePalmFacing(
  hand: SpatialHand,
  aspectRatio: number,
  mirrored: boolean,
): number {
  if (hand.landmarks.length < 21) return 0.5;
  const physicalRight = isPhysicalRightHand(hand);
  if (physicalRight === null) return 0.5;

  const ar = Number.isFinite(aspectRatio) && aspectRatio > 0.2 ? aspectRatio : 16 / 9;
  const w = hand.landmarks[0];
  const idx = hand.landmarks[5];
  const pnk = hand.landmarks[17];

  const v1x = (idx.x - w.x) * ar;
  const v1y = idx.y - w.y;
  const v2x = (pnk.x - w.x) * ar;
  const v2y = pnk.y - w.y;

  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 < 1e-4 || l2 < 1e-4) return 0.5;

  // 2D signed screen-space area (z-component of v1 x v2)
  const sinSigned = (v1x * v2y - v1y * v2x) / (l1 * l2);

  // In a mirrored selfie view:
  //   Physical Right palm facing camera -> indexMcp is left of pinkyMcp -> crossZ > 0
  //   Physical Left  palm facing camera -> indexMcp is right of pinkyMcp -> crossZ < 0
  // In an unmirrored view, horizontal axis reverses so expected sign flips.
  const expectedSign = (physicalRight ? 1 : -1) * (mirrored ? 1 : -1);
  // Natural palm spread angle between wrist->indexMcp and wrist->pinkyMcp is ~35-55 deg (sin ~ 0.57-0.82)
  return clamp((sinSigned * expectedSign) / 0.55, -1, 1);
}

export interface ExtractHandAnatomyOptions {
  aspectRatio?: number;
  mirrored?: boolean;
  comfortBox?: ComfortBoxRect;
  restZoneBottomY?: number;
  prevPinchRatio?: number | null;
  dtSec?: number;
  wasInRestZone?: boolean;
  /**
   * Treat a hand whose joints all say visibility 0 as not reporting visibility (calibration
   * `ignoreAllZeroVisibility`). Off: those joints count as hidden, so the pinch ratio skips the
   * palm-facing 2D contact check and the fingertip pads, and falls back to monocular depth.
   */
  ignoreAllZeroVisibility?: boolean;
  /**
   * The "finger pointing at the camera" rule fires on a large thumb–index depth gap alone. With this
   * on (calibration `pointingNeedsStraightFinger`), that branch also needs a straight finger, like
   * its other branch: a curled pinch arch can't point at the lens, and MediaPipe's depth on one
   * jumps past the gap on single frames, which drops the grab mid-pinch.
   */
  pointingNeedsStraightFinger?: boolean;
}

/**
 * Universal biomechanical hand analyzer that runs directly on ANY `SpatialHand`
 * (MediaPipe WebGPU, Apple Vision ANE 60fps, RTMW3D 133-pt, or synthetic).
 */
export function extractHandAnatomy(
  hand: SpatialHand,
  opts: ExtractHandAnatomyOptions = {},
): HandAnatomy {
  const aspectRatio = opts.aspectRatio ?? 16 / 9;
  const mirrored = opts.mirrored ?? true;
  const comfortBox = opts.comfortBox ?? DEFAULT_COMFORT_BOX;
  const restZoneBottomY = opts.restZoneBottomY ?? 0.86;
  const sourceRig = detectHandRigKind(hand);

  let fingerCurls: FingerCurlVector = {
    thumb: 1 - hand.openness,
    index: 1 - hand.openness,
    middle: 1 - hand.openness,
    ring: 1 - hand.openness,
    pinky: 1 - hand.openness,
  };
  const palmFacing = Number(computePalmFacing(hand, aspectRatio, mirrored).toFixed(3));
  let pinchRatio = hand.scaleNorm > 1e-3 ? hand.pinchDistance / hand.scaleNorm : 1;

  if (hand.landmarks.length >= 21) {
    const { pts, is3D, handScale } = toMetricPoints(hand, aspectRatio);
    fingerCurls = {
      thumb: Number(computeThumbCurl(pts, handScale, is3D).toFixed(3)),
      index: Number(computeFingerCurl(pts, handScale, 5, 6, 7, 8, is3D).toFixed(3)),
      middle: Number(computeFingerCurl(pts, handScale, 9, 10, 11, 12, is3D).toFixed(3)),
      ring: Number(computeFingerCurl(pts, handScale, 13, 14, 15, 16, is3D).toFixed(3)),
      pinky: Number(computeFingerCurl(pts, handScale, 17, 18, 19, 20, is3D).toFixed(3)),
    };
    // Palm-aware anisotropic 3D/2D distal-pad pinch ratio (immune to monocular Z inflation!)
    pinchRatio = Number(
      computeFingerPinchRatio({
        hand,
        pts,
        is3D,
        handScale,
        palmFacing,
        aspectRatio,
        fingerDipIdx: 7,
        fingerTipIdx: 8,
        visibilityUnreported: opts.ignoreAllZeroVisibility === true && handVisibilityAllZero(hand),
        pointingNeedsStraightFinger: opts.pointingNeedsStraightFinger === true,
      }).toFixed(3),
    );
  }

  let pinchClosingVel = 0;
  if (
    opts.prevPinchRatio != null &&
    opts.dtSec != null &&
    opts.dtSec > 0.002 &&
    opts.dtSec < 0.25
  ) {
    pinchClosingVel = Number(((pinchRatio - opts.prevPinchRatio) / opts.dtSec).toFixed(2));
  }

  // Spatial rest-zone hysteresis (enter rest below restZoneBottomY; exit above restZoneBottomY - 0.04)
  const palmY = hand.palmCenter.y;
  const palmX = hand.palmCenter.x;
  const inRestZone = opts.wasInRestZone
    ? palmY > restZoneBottomY - 0.04 || palmX < 0.025 || palmX > 0.975
    : palmY > restZoneBottomY || palmX < 0.02 || palmX > 0.98;

  const inComfortZone =
    !inRestZone &&
    palmX >= comfortBox.left - 0.08 &&
    palmX <= comfortBox.right + 0.08 &&
    palmY >= comfortBox.top - 0.1 &&
    palmY <= restZoneBottomY;

  return {
    fingerCurls,
    pinchRatio,
    pinchClosingVel,
    palmFacing,
    inComfortZone,
    inRestZone,
    confidence: hand.score,
    sourceRig,
  };
}

/**
 * Ergonomic Comfort-Box remapper: maps a relaxed chest/desk window
 * (e.g., x: 0.16..0.84, y: 0.16..0.78) onto full [0..1] viewport coordinates so
 * every screen edge and corner is reachable with zero Gorilla Arm fatigue!
 */
export function remapPointerCoordinates(
  raw: Vec2,
  mode: PointerMappingMode,
  comfortBox: ComfortBoxRect = DEFAULT_COMFORT_BOX,
): Vec2 {
  if (mode === "full-frame") {
    return { x: clamp(raw.x, 0, 1), y: clamp(raw.y, 0, 1) };
  }
  const spanX = Math.max(0.15, comfortBox.right - comfortBox.left);
  const spanY = Math.max(0.15, comfortBox.bottom - comfortBox.top);
  const nx = (raw.x - comfortBox.left) / spanX;
  const ny = (raw.y - comfortBox.top) / spanY;
  return {
    x: clamp(nx, 0, 1),
    y: clamp(ny, 0, 1),
  };
}

/**
 * Returns the exact normalized midpoint between thumb tip [4] and index tip [8]
 * in camera space (falling back to `palmCenter` if landmarks are absent).
 * Used to anchor physical `zoom-band` spans and `pinch-contact` bridges directly onto fingertips.
 */
export function getHandPinchPoint(hand: SpatialHand): Vec2 {
  if (hand.landmarks.length >= 9) {
    const thumb = hand.landmarks[4];
    const index = hand.landmarks[8];
    if (thumb && index) {
      return {
        x: clamp((thumb.x + index.x) * 0.5, 0, 1),
        y: clamp((thumb.y + index.y) * 0.5, 0, 1),
      };
    }
  }
  return { x: hand.palmCenter.x, y: hand.palmCenter.y };
}

/**
 * Disjoint biomechanical predicates with hysteresis support.
 * Uses a soft 3-of-4 + average curl score for fists so foreshortened pinkies never miss,
 * while guaranteeing `isTrueFourFingerFist` and `isIndexPointAnatomy` have ZERO mathematical overlap!
 */
export function isTrueFourFingerFist(anatomy: HandAnatomy, wasFist = false): boolean {
  const c = anatomy.fingerCurls;
  const avgCurl = (c.index + c.middle + c.ring + c.pinky) * 0.25;

  if (wasFist) {
    // Sticky hold: tolerates minor tracking noise without dropping active fist drag
    return avgCurl >= 0.38 && c.index >= 0.34;
  }

  // Enter: index MUST be curled (>= 0.44 -> zero overlap with isIndexPointAnatomy's <= 0.38),
  // overall fist curl >= 0.56, and at least 3 of 4 fingers >= 0.50!
  if (c.index < 0.44 || avgCurl < 0.56) return false;
  const curledCount =
    (c.index >= 0.5 ? 1 : 0) +
    (c.middle >= 0.5 ? 1 : 0) +
    (c.ring >= 0.5 ? 1 : 0) +
    (c.pinky >= 0.5 ? 1 : 0);
  if (curledCount < 3) return false;

  // Extra guard: if thumb-index is rapidly closing into a relaxed pinch while middle isn't tightly curled, preempt Fist!
  if (anatomy.pinchClosingVel < -1.8 && c.middle < 0.72) {
    return false;
  }
  return true;
}

export function isIndexPointAnatomy(
  anatomy: HandAnatomy,
  wasPoint = false,
  minPinchRatioOverride?: number,
): boolean {
  const c = anatomy.fingerCurls;
  const idxMax = wasPoint ? 0.5 : 0.38;
  const backMin = wasPoint ? 0.36 : 0.5;
  const minPinchRatio = minPinchRatioOverride ?? (wasPoint ? 0.30 : 0.36);
  return (
    c.index <= idxMax &&
    c.ring >= backMin &&
    c.pinky >= backMin &&
    anatomy.pinchRatio >= minPinchRatio
  );
}

export function isRelaxedOpenHandAim(anatomy: HandAnatomy): boolean {
  const c = anatomy.fingerCurls;
  // Hand is upright/relaxed (not a closed fist), safe for VisionOS-style cursor + relaxed pinch
  return (
    !isTrueFourFingerFist(anatomy, false) &&
    (c.index < 0.58 || c.middle < 0.58)
  );
}

export function isOpenPalmAnatomy(
  anatomy: HandAnatomy,
  requirePalmFacing: boolean,
  wasOpenPalm = false,
  strictHold = false,
): boolean {
  const c = anatomy.fingerCurls;
  const curlMax = strictHold ? (wasOpenPalm ? 0.35 : 0.25) : wasOpenPalm ? 0.42 : 0.32;
  const pinchMin = strictHold ? (wasOpenPalm ? 0.42 : 0.48) : wasOpenPalm ? 0.40 : 0.46;
  const allStraight =
    c.index <= curlMax && c.middle <= curlMax && c.ring <= curlMax && c.pinky <= curlMax;
  if (!allStraight || anatomy.pinchRatio < pinchMin) return false;
  if (strictHold) {
    if (anatomy.palmFacing < (wasOpenPalm ? 0.14 : 0.32)) return false;
  } else if (requirePalmFacing && anatomy.palmFacing < (wasOpenPalm ? 0.02 : 0.15)) {
    return false;
  }
  return true;
}

/**
 * Relaxed open/waving hand predicate for fast lateral `swipe-away` dismiss waves:
 * tolerates slight inertial finger bending during brisk waves without firing on a fist or pinch.
 */
export function isSwipeWaveAnatomy(anatomy: HandAnatomy): boolean {
  if (isTrueFourFingerFist(anatomy, false)) return false;
  if (anatomy.pinchRatio < 0.36) return false;
  const c = anatomy.fingerCurls;
  const openCount =
    (c.index <= 0.52 ? 1 : 0) +
    (c.middle <= 0.52 ? 1 : 0) +
    (c.ring <= 0.54 ? 1 : 0) +
    (c.pinky <= 0.58 ? 1 : 0);
  return openCount >= 3;
}

export function isRelaxedPinchAnatomy(
  anatomy: HandAnatomy,
  enterRatio: number,
  exitRatio: number,
  wasPinching: boolean,
  velocityExitRatio?: number,
): boolean {
  // Velocity-assisted release: when fingers deliberately open (+0.75/s, even calmly —
  // not requiring a violent snap), exit crisply (~enter+0.015) while steady holds stay sticky to `exitRatio`!
  const thresh = wasPinching
    ? anatomy.pinchClosingVel > 0.75
      ? Math.min(exitRatio, velocityExitRatio ?? enterRatio + 0.015)
      : exitRatio
    : enterRatio;
  if (anatomy.pinchRatio > thresh) return false;
  // Reject tight fist pretending to be a pinch (unless already latched into pinch)
  if (!wasPinching && isTrueFourFingerFist(anatomy, false)) {
    return false;
  }
  return true;
}

export interface ExtendedHandSignals {
  pinchDistances: { index: number; middle: number; ring: number; pinky: number };
  wristRollDeg: number;
  fingerFlexionDeg: {
    index: { pip: number; dip: number };
    middle: { pip: number; dip: number };
    ring: { pip: number; dip: number };
    pinky: { pip: number; dip: number };
  };
}

/**
 * Extracts multi-finger chord pinch distances (all 4 fingers against thumb, scale-normalized),
 * continuous wrist pronation/supination roll angle in degrees, and exact per-finger PIP/DIP
 * joint flexion angles in degrees from any 21-point hand rig.
 */
export function extractExtendedHandSignals(
  hand: SpatialHand,
  aspectRatio = 16 / 9,
  mirrored = true,
): ExtendedHandSignals {
  if (hand.landmarks.length < 21) {
    return {
      pinchDistances: { index: 1, middle: 1, ring: 1, pinky: 1 },
      wristRollDeg: 0,
      fingerFlexionDeg: {
        index: { pip: 0, dip: 0 },
        middle: { pip: 0, dip: 0 },
        ring: { pip: 0, dip: 0 },
        pinky: { pip: 0, dip: 0 },
      },
    };
  }
  const { pts, is3D, handScale } = toMetricPoints(hand, aspectRatio);
  const palmFacing = computePalmFacing(hand, aspectRatio, mirrored);
  const screen2D = is3D && Math.abs(palmFacing) >= 0.32 ? toScreen2DPoints(hand, aspectRatio) : undefined;
  const chordRatio = (dipIdx: number, tipIdx: number) =>
    Number(
      computeFingerPinchRatio({
        hand,
        pts,
        is3D,
        handScale,
        palmFacing,
        aspectRatio,
        fingerDipIdx: dipIdx,
        fingerTipIdx: tipIdx,
        screen2D,
      }).toFixed(3),
    );
  const pinchDistances = {
    index: chordRatio(7, 8),
    middle: chordRatio(11, 12),
    ring: chordRatio(15, 16),
    pinky: chordRatio(19, 20),
  };

  // Wrist roll angle from knuckle bar vector (indexMcp 5 -> pinkyMcp 17)
  const knuckleDx = pts[17].x - pts[5].x;
  const knuckleDy = pts[17].y - pts[5].y;
  const knuckleDz = pts[17].z - pts[5].z;
  let wristRollDeg: number;
  if (is3D && Math.hypot(knuckleDx, knuckleDz) > 0.01) {
    // True 3D pronation/supination roll about forearm axis
    wristRollDeg = (Math.atan2(knuckleDz, knuckleDx) * 180) / Math.PI;
  } else {
    // Screen-plane tilt + palm-flip sign for 2D rigs
    const tilt = (Math.atan2(knuckleDy, knuckleDx) * 180) / Math.PI;
    wristRollDeg = clamp(tilt + (palmFacing < 0 ? 180 : 0), -180, 180);
  }
  if (wristRollDeg > 180) wristRollDeg -= 360;
  if (wristRollDeg < -180) wristRollDeg += 360;

  const flexFor = (mcp: number, pip: number, dip: number, tip: number) => {
    const b0 = sub3(pts[pip], pts[mcp]);
    const b1 = sub3(pts[dip], pts[pip]);
    const b2 = sub3(pts[tip], pts[dip]);
    return {
      pip: Number(bendAngleDeg(b0, b1).toFixed(1)),
      dip: Number(bendAngleDeg(b1, b2).toFixed(1)),
    };
  };

  return {
    pinchDistances,
    wristRollDeg: Number(wristRollDeg.toFixed(1)),
    fingerFlexionDeg: {
      index: flexFor(5, 6, 7, 8),
      middle: flexFor(9, 10, 11, 12),
      ring: flexFor(13, 14, 15, 16),
      pinky: flexFor(17, 18, 19, 20),
    },
  };
}
