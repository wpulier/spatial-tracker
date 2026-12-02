import {
  encodeUint8Base64,
  type RecordedScenarioId,
  type SpatialAudioState,
  type SpatialCalibrationConfig,
  type SpatialCameraCalibration3D,
  type SpatialFace,
  type SpatialFiducial,
  type SpatialHand,
  type SpatialInstanceMaskSet,
  type SpatialLandmark,
  type SpatialObject,
  type SpatialOcrBlock,
  type SpatialPose,
} from "../protocol";
import { buildSpatialHandFromLandmarks } from "../processors/gesture-engine";

export interface RecordedScenarioMeta {
  id: Exclude<RecordedScenarioId, "uploaded" | "captured">;
  title: string;
  durationSec: number;
  summary: string;
  phases: Array<{ startSec: number; endSec: number; label: string; gestureHint: string }>;
}

export const BUILTIN_RECORDED_SCENARIOS: readonly RecordedScenarioMeta[] = [
  {
    id: "viewport-navigation",
    title: "Viewport Navigation Choreography (12s)",
    durationSec: 12,
    summary: "Point sweep → Pinch select → Fist grab-pan → 2-Hand zoom → Open palm clear (with realistic sensor noise)",
    phases: [
      { startSec: 0, endSec: 2.6, label: "Index Point Sweep", gestureHint: "point" },
      { startSec: 2.6, endSec: 4.8, label: "Pinch-Tap Target Select", gestureHint: "pinch-tap" },
      { startSec: 4.8, endSec: 7.8, label: "Fist Grab-Pan Viewport", gestureHint: "grab-pan" },
      { startSec: 7.8, endSec: 10.4, label: "2-Hand Spread Zoom", gestureHint: "two-hand-scale" },
      { startSec: 10.4, endSec: 12.0, label: "Open-Palm Clear", gestureHint: "open-palm" },
    ],
  },
  {
    id: "room-geometry",
    title: "Multi-Wall Room + Motion Geometry (10s)",
    durationSec: 10,
    summary: "High-contrast architectural room corners, horizon beams & moving operator for Edges, Lines, Pose & Depth A/B/C tests",
    phases: [
      { startSec: 0, endSec: 3.5, label: "Room Wall Corner Scan", gestureHint: "point" },
      { startSec: 3.5, endSec: 7.0, label: "Operator Walk & Gesture", gestureHint: "grab-pan" },
      { startSec: 7.0, endSec: 10.0, label: "2-Hand Room Zoom", gestureHint: "two-hand-scale" },
    ],
  },
  {
    id: "jitter-precision",
    title: "Micro-Jitter & Rapid-Flick Stress (10s)",
    durationSec: 10,
    summary: "Realistic hand tremor + rapid flick transitions to expose Raw vs Snappy vs Balanced vs Cinema One-Euro & Kalman filters",
    phases: [
      { startSec: 0, endSec: 3.2, label: "Fine Target Hover (Tremor)", gestureHint: "point" },
      { startSec: 3.2, endSec: 6.4, label: "Rapid Flick Across Viewport", gestureHint: "point" },
      { startSec: 6.4, endSec: 10.0, label: "Double Pinch Lock Test", gestureHint: "pinch-tap" },
    ],
  },
  {
    id: "multi-person-crossing",
    title: "Multi-Person Crossing & Anti-Hijack (12s)",
    durationSec: 12,
    summary: "2 subjects cross paths & wave independently while Operator #1 maintains lock (tests MOT, Re-ID & 4-person masks)",
    phases: [
      { startSec: 0, endSec: 4.0, label: "Operator #1 Active + Bystander Enters", gestureHint: "point" },
      { startSec: 4.0, endSec: 8.0, label: "Crossing Occlusion + Bystander Wave", gestureHint: "grab-pan" },
      { startSec: 8.0, endSec: 12.0, label: "Speaker Handoff + Dual Activity", gestureHint: "two-hand-scale" },
    ],
  },
  {
    id: "full-body-feet-mocap",
    title: "Full-Body + Feet 133-pt Mocap (12s)",
    durationSec: 12,
    summary: "Standing figure squats, steps laterally, lifts feet & reaches overhead to benchmark bone-length IK & foot-skate",
    phases: [
      { startSec: 0, endSec: 4.0, label: "Athletic Squat & Foot Plant", gestureHint: "point" },
      { startSec: 4.0, endSec: 8.0, label: "Lateral Step & Foot Lift", gestureHint: "grab-pan" },
      { startSec: 8.0, endSec: 12.0, label: "Overhead 2-Hand Reach", gestureHint: "two-hand-scale" },
    ],
  },
  {
    id: "workspace-objects-tags",
    title: "Workspace Objects, OCR & 6DoF Fiducials (10s)",
    durationSec: 10,
    summary: "Desk objects, crisp readable labels, AprilTag fiducial squares & hand-object grasp (tests YOLOE, OCR, HOI & 6DoF)",
    phases: [
      { startSec: 0, endSec: 3.5, label: "Object & Fiducial Inventory", gestureHint: "point" },
      { startSec: 3.5, endSec: 7.0, label: "Hand Reaching & Holding Cup (HOI)", gestureHint: "pinch-tap" },
      { startSec: 7.0, endSec: 10.0, label: "Label & Calibration Scan", gestureHint: "point" },
    ],
  },
  {
    id: "wide-angle-face-gaze",
    title: "Wide-Angle Face, Gaze & Active Speaker (10s)",
    durationSec: 10,
    summary: "Head turns -58° to +58° across 3 walls while eyes track targets & mouth cycles speech (tests UniGaze, 3DDFA & ASD)",
    phases: [
      { startSec: 0, endSec: 3.5, label: "Left-Wall Turn (-55°) + Gaze", gestureHint: "point" },
      { startSec: 3.5, endSec: 7.0, label: "Center Speaking + Eye Sweep", gestureHint: "point" },
      { startSec: 7.0, endSec: 10.0, label: "Right-Wall Turn (+55°) + Gaze", gestureHint: "point" },
    ],
  },
  {
    id: "dark-room-lowlight",
    title: "Dark Projector Room Low-Light Stress (10s)",
    durationSec: 10,
    summary: "Dim, noisy room illumination (luma ~28) with hand & body steering to evaluate Raw vs CLAHE+Gamma vs Zero-DCE++",
    phases: [
      { startSec: 0, endSec: 5.0, label: "Dim Room Point & Pinch (Luma 26)", gestureHint: "pinch-tap" },
      { startSec: 5.0, endSec: 10.0, label: "Near-Dark Fist Pan & Zoom", gestureHint: "grab-pan" },
    ],
  },
] as const;

/** Deterministic pseudo-noise for repeatable A/B/C sensor tremor across identical clip runs */
function detNoise(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return (s - Math.floor(s)) * 2 - 1;
}

function makeArticulatedHandLandmarks(params: {
  cx: number;
  cy: number;
  scale: number;
  pinch: number;
  curl: number; // 0 = open palm, 1 = tight fist
  pointing: boolean;
  jitterAmp: number;
  seed: number;
}): SpatialLandmark[] {
  const { cx, cy, scale: s, pinch, curl, pointing, jitterAmp, seed } = params;
  const jx = (i: number) => detNoise(seed + i * 3.17) * jitterAmp;
  const jy = (i: number) => detNoise(seed + 91.3 + i * 5.41) * jitterAmp;

  const wrist: SpatialLandmark = { x: cx + jx(0), y: cy + 0.14 * s + jy(0), z: 0 };
  const pts: SpatialLandmark[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  pts[0] = wrist;

  const fingerExt = (isIndex: boolean) => {
    if (pointing && isIndex) return 1.0;
    if (pointing && !isIndex) return 0.24;
    return 1 - curl * 0.78;
  };

  // Index (5..8)
  const idxE = fingerExt(true);
  pts[5] = { x: cx - 0.036 * s + jx(5), y: cy + 0.02 * s + jy(5), z: 0 };
  pts[6] = { x: cx - 0.038 * s + jx(6), y: cy - 0.03 * s * idxE + jy(6), z: -0.01 };
  pts[7] = { x: cx - 0.038 * s + jx(7), y: cy - 0.08 * s * idxE + jy(7), z: -0.015 };
  pts[8] = { x: cx - 0.036 * s + jx(8), y: cy - 0.138 * s * idxE + jy(8), z: -0.02 };

  // Thumb (1..4) — pulls right onto index tip when pinch -> 1
  pts[1] = { x: cx - 0.055 * s + jx(1), y: cy + 0.105 * s + jy(1), z: -0.01 };
  pts[2] = { x: cx - 0.088 * s + jx(2), y: cy + 0.055 * s + jy(2), z: -0.02 };
  pts[3] = { x: cx - 0.075 * s + jx(3), y: cy + 0.01 * s + jy(3), z: -0.025 };
  pts[4] = {
    x: pts[8].x - (1 - pinch) * (0.095 - curl * 0.04) * s + jx(4),
    y: pts[8].y + (1 - pinch) * (0.068 + curl * 0.04) * s + jy(4),
    z: -0.025,
  };

  // Middle (9..12)
  const midE = fingerExt(false);
  pts[9] = { x: cx + jx(9), y: cy + 0.01 * s + jy(9), z: 0 };
  pts[10] = { x: cx + jx(10), y: cy - 0.035 * s * midE + jy(10), z: 0.005 };
  pts[11] = { x: cx + jx(11), y: cy - 0.085 * s * midE + jy(11), z: 0.01 };
  pts[12] = { x: cx + jx(12), y: cy - 0.142 * s * midE + jy(12), z: 0.015 };

  // Ring (13..16)
  const ringE = fingerExt(false);
  pts[13] = { x: cx + 0.036 * s + jx(13), y: cy + 0.02 * s + jy(13), z: 0.005 };
  pts[14] = { x: cx + 0.038 * s + jx(14), y: cy - 0.025 * s * ringE + jy(14), z: 0.012 };
  pts[15] = { x: cx + 0.038 * s + jx(15), y: cy - 0.072 * s * ringE + jy(15), z: 0.018 };
  pts[16] = { x: cx + 0.036 * s + jx(16), y: cy - 0.125 * s * ringE + jy(16), z: 0.022 };

  // Pinky (17..20)
  const pinkE = fingerExt(false);
  pts[17] = { x: cx + 0.068 * s + jx(17), y: cy + 0.04 * s + jy(17), z: 0.01 };
  pts[18] = { x: cx + 0.072 * s + jx(18), y: cy - 0.005 * s * pinkE + jy(18), z: 0.016 };
  pts[19] = { x: cx + 0.072 * s + jx(19), y: cy - 0.045 * s * pinkE + jy(19), z: 0.022 };
  pts[20] = { x: cx + 0.068 * s + jx(20), y: cy - 0.095 * s * pinkE + jy(20), z: 0.028 };

  return pts;
}

function makeFullBody133Pose(params: {
  cx: number;
  headY: number;
  squat: number;
  leftFootLift: number;
  rightHand: { x: number; y: number } | null;
  leftHand: { x: number; y: number } | null;
  jitterAmp: number;
  seed: number;
  engineId: string;
  subjectTrackId?: string;
}): SpatialPose {
  const { cx, headY, squat, leftFootLift, rightHand, leftHand, jitterAmp, seed, engineId, subjectTrackId } = params;
  const j = (i: number) => detNoise(seed + i * 4.31) * jitterAmp;
  const hipY = headY + 0.28 + squat * 0.07;
  const kneeY = hipY + 0.18 - squat * 0.04;
  const ankleY = 0.88;
  const lAnkleY = ankleY - leftFootLift * 0.12;
  const shY = headY + 0.09 + squat * 0.03;

  // First 23 COCO-WholeBody/RTMW3D keypoints (0..16 body + 17..22 feet!)
  const lms: SpatialLandmark[] = [
    { x: cx + j(0), y: headY + j(1), z: 0, visibility: 0.99 }, // 0 nose
    { x: cx - 0.015, y: headY - 0.015, z: 0, visibility: 0.98 }, // 1 l-eye
    { x: cx + 0.015, y: headY - 0.015, z: 0, visibility: 0.98 }, // 2 r-eye
    { x: cx - 0.03, y: headY, z: 0, visibility: 0.94 }, // 3 l-ear
    { x: cx + 0.03, y: headY, z: 0, visibility: 0.94 }, // 4 r-ear
    { x: cx - 0.095 + j(5), y: shY + j(6), z: 0, visibility: 0.98 }, // 5 l-shoulder
    { x: cx + 0.095 + j(7), y: shY + j(8), z: 0, visibility: 0.98 }, // 6 r-shoulder
    { x: leftHand ? (cx - 0.095 + leftHand.x) * 0.5 : cx - 0.14, y: shY + 0.14, z: -0.05, visibility: 0.95 }, // 7 l-elbow
    { x: rightHand ? (cx + 0.095 + rightHand.x) * 0.5 : cx + 0.14, y: shY + 0.14, z: -0.06, visibility: 0.95 }, // 8 r-elbow
    { x: leftHand ? leftHand.x : cx - 0.16, y: leftHand ? leftHand.y : shY + 0.27, z: -0.1, visibility: 0.96 }, // 9 l-wrist
    { x: rightHand ? rightHand.x : cx + 0.16, y: rightHand ? rightHand.y : shY + 0.27, z: -0.12, visibility: 0.96 }, // 10 r-wrist
    { x: cx - 0.06 + j(11), y: hipY + j(12), z: 0, visibility: 0.97 }, // 11 l-hip
    { x: cx + 0.06 + j(13), y: hipY + j(14), z: 0, visibility: 0.97 }, // 12 r-hip
    { x: cx - 0.075 - squat * 0.025 + j(15), y: kneeY + j(16), z: -0.04, visibility: 0.96 }, // 13 l-knee
    { x: cx + 0.075 + squat * 0.025 + j(17), y: kneeY + j(18), z: -0.04, visibility: 0.96 }, // 14 r-knee
    { x: cx - 0.07 + j(19), y: lAnkleY + j(20), z: 0, visibility: 0.97 }, // 15 l-ankle
    { x: cx + 0.07 + j(21), y: ankleY + j(22), z: 0, visibility: 0.97 }, // 16 r-ankle
    // 17..22 feet (big toe, small toe, heel for L & R)
    { x: cx - 0.105 + j(23), y: lAnkleY + 0.03, z: -0.05, visibility: 0.95 }, // 17 l-big-toe
    { x: cx - 0.09 + j(24), y: lAnkleY + 0.032, z: -0.04, visibility: 0.94 }, // 18 l-small-toe
    { x: cx - 0.055 + j(25), y: lAnkleY + 0.025, z: 0.02, visibility: 0.95 }, // 19 l-heel
    { x: cx + 0.105 + j(26), y: ankleY + 0.03, z: -0.05, visibility: 0.95 }, // 20 r-big-toe
    { x: cx + 0.09 + j(27), y: ankleY + 0.032, z: -0.04, visibility: 0.94 }, // 21 r-small-toe
    { x: cx + 0.055 + j(28), y: ankleY + 0.025, z: 0.02, visibility: 0.95 }, // 22 r-heel
  ];

  return {
    subjectTrackId,
    rigFormat: "rtmw-133",
    hasFeet: true,
    landmarks: lms,
    bbox: {
      x: Math.max(0, cx - 0.17),
      y: Math.max(0, headY - 0.06),
      w: 0.34,
      h: Math.min(0.96, ankleY + 0.05 - Math.max(0, headY - 0.06)),
      score: 0.97,
    },
    score: 0.97,
    engineId,
  };
}

function buildScenarioInstanceMasks(
  people: Array<{ id: number; cx: number; cy: number; rx: number; ry: number; trackId: string }>,
  engineId: string,
): SpatialInstanceMaskSet {
  const mw = 64;
  const mh = 36;
  const idMap = new Uint8Array(mw * mh);
  const alphaMap = new Uint8Array(mw * mh);
  const counts = new Map<number, number>();

  for (let y = 0; y < mh; y++) {
    const ny = (y + 0.5) / mh;
    for (let x = 0; x < mw; x++) {
      const nx = (x + 0.5) / mw;
      let bestId = 0;
      let bestAlpha = 0;
      for (const p of people) {
        const dx = (nx - p.cx) / p.rx;
        const dy = (ny - p.cy) / p.ry;
        const dist = Math.hypot(dx, dy);
        if (dist <= 1.12) {
          const a = dist <= 0.85 ? 255 : Math.max(0, Math.round(((1.12 - dist) / 0.27) * 255));
          if (a > bestAlpha) {
            bestAlpha = a;
            bestId = p.id;
          }
        }
      }
      idMap[y * mw + x] = bestId;
      alphaMap[y * mw + x] = bestAlpha;
      if (bestId > 0) counts.set(bestId, (counts.get(bestId) ?? 0) + 1);
    }
  }

  return {
    width: mw,
    height: mh,
    idMapBase64: encodeUint8Base64(idMap),
    alphaBase64: encodeUint8Base64(alphaMap),
    instances: people.map((p) => ({
      instanceId: p.id,
      kind: "person" as const,
      subjectTrackId: p.trackId,
      bbox: {
        x: Math.max(0, p.cx - p.rx),
        y: Math.max(0, p.cy - p.ry),
        w: Math.min(1, p.rx * 2),
        h: Math.min(1, p.ry * 2),
        score: 0.96,
      },
      coverage: Number(((counts.get(p.id) ?? 0) / (mw * mh)).toFixed(3)),
    })),
    engineId,
  };
}

export interface ProceduralScenarioSample {
  hands: SpatialHand[];
  face: SpatialFace;
  faces: SpatialFace[];
  pose: SpatialPose;
  poses: SpatialPose[];
  instanceMasks?: SpatialInstanceMaskSet | null;
  objects?: SpatialObject[];
  ocrBlocks?: SpatialOcrBlock[];
  fiducials?: SpatialFiducial[];
  audio?: SpatialAudioState | null;
  calibration3d?: SpatialCameraCalibration3D | null;
  meanLuma: number;
  phaseLabel: string;
}

/**
 * Generates deterministic, repeatable pre-recorded footage frames onto a real
 * HTMLCanvasElement AND returns realistic multi-domain observations so A/B/C
 * methods can be quantitatively evaluated across all 12 perception categories!
 */
export function renderProceduralScenarioFrame(params: {
  scenarioId: Exclude<RecordedScenarioId, "uploaded" | "captured">;
  timeSec: number;
  canvas: HTMLCanvasElement | null;
  calibration?: SpatialCalibrationConfig;
  engineLabel?: string;
}): ProceduralScenarioSample {
  const { scenarioId, timeSec, canvas, calibration, engineLabel = "recorded:scenario" } = params;
  const meta =
    BUILTIN_RECORDED_SCENARIOS.find((s) => s.id === scenarioId) ?? BUILTIN_RECORDED_SCENARIOS[0];
  const t = ((timeSec % meta.durationSec) + meta.durationSec) % meta.durationSec;
  const frameSeed = Math.floor(t * 30);

  const phase =
    meta.phases.find((p) => t >= p.startSec && t < p.endSec) ??
    meta.phases[meta.phases.length - 1];

  const hands: SpatialHand[] = [];
  const faces: SpatialFace[] = [];
  const poses: SpatialPose[] = [];
  const objects: SpatialObject[] = [];
  const ocrBlocks: SpatialOcrBlock[] = [];
  const fiducials: SpatialFiducial[] = [];
  let instanceMasks: SpatialInstanceMaskSet | null = null;
  let audio: SpatialAudioState | null = null;
  let calibration3d: SpatialCameraCalibration3D | null = null;
  let meanLuma = 92;

  let headX = 0.5 + Math.sin(t * 0.7) * 0.05;
  let headY = 0.31 + Math.cos(t * 0.55) * 0.02;
  let headYaw = Math.sin(t * 0.8) * 16;

  if (scenarioId === "viewport-navigation") {
    if (t < 2.6) {
      const p = t / 2.6;
      const cx = 0.28 + Math.sin(p * Math.PI * 1.4) * 0.24 + p * 0.14;
      const cy = 0.46 + Math.cos(p * Math.PI * 2.1) * 0.13;
      hands.push(
        buildSpatialHandFromLandmarks({
          id: "rec-right",
          handedness: "Right",
          score: 0.97,
          landmarks: makeArticulatedHandLandmarks({
            cx, cy, scale: 1.0, pinch: 0.12, curl: 0.55, pointing: true, jitterAmp: 0.0045, seed: frameSeed,
          }),
          mirrorX: false,
          engineId: engineLabel,
        }),
      );
    } else if (t < 4.8) {
      const local = t - 2.6;
      const cx = local < 1.1 ? 0.42 : 0.62;
      const cy = local < 1.1 ? 0.42 : 0.48;
      const tap1 = local > 0.35 && local < 0.68 ? 0.96 : 0.12;
      const tap2 = local > 1.45 && local < 1.78 ? 0.96 : 0.12;
      hands.push(
        buildSpatialHandFromLandmarks({
          id: "rec-right",
          handedness: "Right",
          score: 0.98,
          landmarks: makeArticulatedHandLandmarks({
            cx, cy, scale: 1.02, pinch: Math.max(tap1, tap2), curl: 0.4, pointing: true, jitterAmp: 0.004, seed: frameSeed,
          }),
          mirrorX: false,
          engineId: engineLabel,
        }),
      );
    } else if (t < 7.8) {
      const local = t - 4.8;
      const u = local / 3.0;
      const cx = 0.5 + Math.sin(u * Math.PI * 2) * 0.19;
      const cy = 0.52 - Math.sin(u * Math.PI) * 0.12;
      hands.push(
        buildSpatialHandFromLandmarks({
          id: "rec-right",
          handedness: "Right",
          score: 0.96,
          landmarks: makeArticulatedHandLandmarks({
            cx, cy, scale: 1.04, pinch: 0.15, curl: 0.94, pointing: false, jitterAmp: 0.005, seed: frameSeed,
          }),
          mirrorX: false,
          engineId: engineLabel,
        }),
      );
    } else if (t < 10.4) {
      const local = t - 7.8;
      const spread = 0.11 + Math.sin((local / 2.6) * Math.PI) * 0.25;
      hands.push(
        buildSpatialHandFromLandmarks({
          id: "rec-left",
          handedness: "Left",
          score: 0.96,
          landmarks: makeArticulatedHandLandmarks({
            cx: 0.5 - spread, cy: 0.5, scale: 0.96, pinch: 0.96, curl: 0.32, pointing: false, jitterAmp: 0.004, seed: frameSeed + 10,
          }),
          mirrorX: false,
          engineId: engineLabel,
        }),
        buildSpatialHandFromLandmarks({
          id: "rec-right",
          handedness: "Right",
          score: 0.96,
          landmarks: makeArticulatedHandLandmarks({
            cx: 0.5 + spread, cy: 0.5, scale: 0.96, pinch: 0.96, curl: 0.32, pointing: false, jitterAmp: 0.004, seed: frameSeed + 40,
          }),
          mirrorX: false,
          engineId: engineLabel,
        }),
      );
    } else {
      hands.push(
        buildSpatialHandFromLandmarks({
          id: "rec-right",
          handedness: "Right",
          score: 0.99,
          landmarks: makeArticulatedHandLandmarks({
            cx: 0.52, cy: 0.48, scale: 1.08, pinch: 0.0, curl: 0.0, pointing: false, jitterAmp: 0.003, seed: frameSeed,
          }),
          mirrorX: false,
          engineId: engineLabel,
        }),
      );
    }
  } else if (scenarioId === "room-geometry") {
    headX = 0.5 + Math.sin(t * 0.85) * 0.14;
    headY = 0.34 + Math.cos(t * 0.6) * 0.03;
    headYaw = Math.sin(t * 0.85) * 24;
    calibration3d = {
      fxNorm: 0.88,
      fyNorm: 1.56,
      rollDeg: Math.sin(t * 0.3) * 1.2,
      pitchDeg: -3.4,
      gravityVec: { x: 0.02, y: 0.998, z: -0.05 },
      horizonYNorm: 0.62,
      engineId: "backend:geocalib",
    };
    if (t < 7.0) {
      const cx = headX + 0.12 + Math.sin(t * 1.4) * 0.09;
      const cy = 0.52 + Math.cos(t * 1.1) * 0.11;
      hands.push(
        buildSpatialHandFromLandmarks({
          id: "rec-right",
          handedness: "Right",
          score: 0.97,
          landmarks: makeArticulatedHandLandmarks({
            cx, cy, scale: 0.95 + Math.sin(t * 0.9) * 0.12, pinch: 0.12, curl: t > 3.5 ? 0.92 : 0.35, pointing: t <= 3.5, jitterAmp: 0.005, seed: frameSeed,
          }),
          mirrorX: false,
          engineId: engineLabel,
        }),
      );
    } else {
      const spread = 0.14 + Math.sin(((t - 7.0) / 3.0) * Math.PI) * 0.18;
      hands.push(
        buildSpatialHandFromLandmarks({
          id: "rec-left",
          handedness: "Left",
          score: 0.95,
          landmarks: makeArticulatedHandLandmarks({
            cx: headX - spread, cy: 0.52, scale: 0.94, pinch: 0.15, curl: 0.25, pointing: false, jitterAmp: 0.0045, seed: frameSeed + 17,
          }),
          mirrorX: false,
          engineId: engineLabel,
        }),
        buildSpatialHandFromLandmarks({
          id: "rec-right",
          handedness: "Right",
          score: 0.95,
          landmarks: makeArticulatedHandLandmarks({
            cx: headX + spread, cy: 0.52, scale: 0.94, pinch: 0.15, curl: 0.25, pointing: false, jitterAmp: 0.0045, seed: frameSeed + 53,
          }),
          mirrorX: false,
          engineId: engineLabel,
        }),
      );
    }
  } else if (scenarioId === "multi-person-crossing") {
    // 2 subjects crossing paths: Operator #1 steers smoothly; Subject #2 walks across & waves!
    const s1x = 0.34 + Math.sin(t * 0.45) * 0.18;
    const s2x = 0.72 - Math.sin(t * 0.52) * 0.24;
    headX = s1x;
    headY = 0.26;
    headYaw = Math.sin(t * 0.7) * 10;

    const h1 = buildSpatialHandFromLandmarks({
      id: "s1-right",
      handedness: "Right",
      score: 0.98,
      landmarks: makeArticulatedHandLandmarks({
        cx: s1x + 0.11, cy: 0.44 + Math.sin(t * 1.3) * 0.07, scale: 0.95, pinch: 0.12, curl: t > 4 && t < 8 ? 0.92 : 0.4, pointing: t <= 4 || t >= 8, jitterAmp: 0.004, seed: frameSeed,
      }),
      mirrorX: false,
      engineId: engineLabel,
    });
    h1.subjectTrackId = "S1";
    const h2 = buildSpatialHandFromLandmarks({
      id: "s2-left",
      handedness: "Left",
      score: 0.94,
      landmarks: makeArticulatedHandLandmarks({
        cx: s2x - 0.1, cy: 0.36 + Math.cos(t * 2.6) * 0.05, scale: 0.88, pinch: 0.08, curl: 0.05, pointing: false, jitterAmp: 0.005, seed: frameSeed + 77,
      }),
      mirrorX: false,
      engineId: engineLabel,
    });
    h2.subjectTrackId = "S2";
    hands.push(h1, h2);

    const p1 = makeFullBody133Pose({
      cx: s1x, headY: 0.24, squat: 0.05, leftFootLift: 0, rightHand: h1.palmCenter, leftHand: null, jitterAmp: 0.003, seed: frameSeed, engineId: engineLabel, subjectTrackId: "S1",
    });
    const p2 = makeFullBody133Pose({
      cx: s2x, headY: 0.27, squat: 0.02, leftFootLift: Math.abs(Math.sin(t * 2.2)) * 0.3, rightHand: null, leftHand: h2.palmCenter, jitterAmp: 0.004, seed: frameSeed + 101, engineId: engineLabel, subjectTrackId: "S2",
    });
    poses.push(p1, p2);

    const f1: SpatialFace = {
      id: "face-s1",
      subjectTrackId: "S1",
      identityId: "id-operator-1",
      displayName: "Operator 1",
      center: { x: s1x, y: 0.24 },
      scaleNorm: 0.14,
      yawDeg: headYaw,
      pitchDeg: 0,
      rollDeg: 0,
      gaze: { yawDeg: headYaw, pitchDeg: 0, screenNorm: { x: 0.5, y: 0.45 }, confidence: 0.9 },
      engineId: engineLabel,
    };
    const f2: SpatialFace = {
      id: "face-s2",
      subjectTrackId: "S2",
      identityId: "id-guest-2",
      displayName: "Guest 2",
      center: { x: s2x, y: 0.27 },
      scaleNorm: 0.13,
      yawDeg: t > 8 ? -4 : 26,
      pitchDeg: 2,
      rollDeg: 0,
      gaze: { yawDeg: 22, pitchDeg: 0, screenNorm: { x: 0.72, y: 0.48 }, confidence: 0.85 },
      engineId: engineLabel,
    };
    faces.push(f1, f2);

    instanceMasks = buildScenarioInstanceMasks(
      [
        { id: 1, cx: s1x, cy: 0.56, rx: 0.13, ry: 0.36, trackId: "S1" },
        { id: 2, cx: s2x, cy: 0.58, rx: 0.12, ry: 0.34, trackId: "S2" },
      ],
      "backend:apple-vision-person-instances",
    );

    const s2Speaking = t >= 8.0;
    audio = {
      vadActive: true,
      rmsDb: -18,
      activeSpeakerTrackId: s2Speaking ? "S2" : "S1",
      speakerScores: { S1: s2Speaking ? 0.12 : 0.89, S2: s2Speaking ? 0.91 : 0.08 },
      engineId: "backend:light-asd",
    };
  } else if (scenarioId === "full-body-feet-mocap") {
    const squat = t < 4 ? Math.max(0, Math.sin((t / 4) * Math.PI)) : 0;
    const stepX = t >= 4 && t < 8 ? Math.sin(((t - 4) / 4) * Math.PI * 2) * 0.14 : 0;
    const footLift = t >= 4 && t < 8 ? Math.abs(Math.sin(((t - 4) / 2) * Math.PI)) : 0;
    const reachUp = t >= 8 ? Math.sin(((t - 8) / 4) * Math.PI) : 0;
    headX = 0.5 + stepX;
    headY = 0.19 + squat * 0.07;

    const lHandPt = { x: headX - 0.17 - reachUp * 0.04, y: 0.44 - reachUp * 0.25 };
    const rHandPt = { x: headX + 0.17 + reachUp * 0.04, y: 0.44 - reachUp * 0.25 };
    hands.push(
      buildSpatialHandFromLandmarks({
        id: "mocap-l", handedness: "Left", score: 0.97,
        landmarks: makeArticulatedHandLandmarks({ cx: lHandPt.x, cy: lHandPt.y, scale: 0.78, pinch: 0.1, curl: 0.2, pointing: false, jitterAmp: 0.004, seed: frameSeed }),
        mirrorX: false, engineId: engineLabel,
      }),
      buildSpatialHandFromLandmarks({
        id: "mocap-r", handedness: "Right", score: 0.97,
        landmarks: makeArticulatedHandLandmarks({ cx: rHandPt.x, cy: rHandPt.y, scale: 0.78, pinch: 0.1, curl: 0.2, pointing: false, jitterAmp: 0.004, seed: frameSeed + 23 }),
        mirrorX: false, engineId: engineLabel,
      }),
    );

    const pFull = makeFullBody133Pose({
      cx: headX, headY, squat, leftFootLift: footLift, rightHand: rHandPt, leftHand: lHandPt, jitterAmp: 0.0055, seed: frameSeed, engineId: engineLabel, subjectTrackId: "S1",
    });
    poses.push(pFull);
    instanceMasks = buildScenarioInstanceMasks(
      [{ id: 1, cx: headX, cy: 0.54, rx: 0.14, ry: 0.4, trackId: "S1" }],
      "backend:rvm",
    );
  } else if (scenarioId === "workspace-objects-tags") {
    headX = 0.48;
    headY = 0.24;
    const holding = t >= 3.5 && t < 7.0;
    const cupX = holding ? 0.58 + Math.sin((t - 3.5) * 1.4) * 0.09 : 0.68;
    const cupY = holding ? 0.55 - Math.sin(((t - 3.5) / 3.5) * Math.PI) * 0.14 : 0.68;
    const handPt = { x: holding ? cupX - 0.02 : 0.42 + Math.sin(t) * 0.08, y: holding ? cupY : 0.54 };
    const rh = buildSpatialHandFromLandmarks({
      id: "ws-right", handedness: "Right", score: 0.97,
      landmarks: makeArticulatedHandLandmarks({ cx: handPt.x, cy: handPt.y, scale: 0.94, pinch: holding ? 0.92 : 0.14, curl: holding ? 0.65 : 0.35, pointing: !holding, jitterAmp: 0.0035, seed: frameSeed }),
      mirrorX: false, engineId: engineLabel,
    });
    rh.subjectTrackId = "S1";
    hands.push(rh);

    objects.push(
      {
        trackId: "obj-cup",
        label: "coffee cup",
        score: 0.94,
        bbox: { x: cupX - 0.055, y: cupY - 0.07, w: 0.11, h: 0.14, score: 0.94 },
        pose6DoF: { positionM: { x: (cupX - 0.5) * 1.2, y: (0.5 - cupY) * 0.8, z: 0.92 }, rotationQuat: [0, 0.15, 0, 0.98] },
        heldBySubjectId: holding ? "S1" : null,
        gazedBySubjectIds: ["S1"],
        promptSource: "text-prompt",
        engineId: "backend:yoloe-26",
      },
      {
        trackId: "obj-laptop",
        label: "laptop",
        score: 0.97,
        bbox: { x: 0.16, y: 0.62, w: 0.24, h: 0.2, score: 0.97 },
        promptSource: "closed-set",
        engineId: "backend:yolo26",
      },
      {
        trackId: "obj-book",
        label: "star atlas",
        score: 0.91,
        bbox: { x: 0.76, y: 0.66, w: 0.15, h: 0.16, score: 0.91 },
        promptSource: "text-prompt",
        engineId: "backend:yoloe-26",
      },
    );

    fiducials.push({
      family: "AprilTag36h11",
      id: 42,
      center: { x: 0.84, y: 0.26 },
      corners: [
        { x: 0.8, y: 0.2 },
        { x: 0.88, y: 0.2 },
        { x: 0.88, y: 0.32 },
        { x: 0.8, y: 0.32 },
      ],
      pose6DoF: { positionM: { x: 0.55, y: 0.22, z: 1.48 }, rotationQuat: [0, 0, 0, 1] },
      payload: "WALL-NORTH-42",
    });

    ocrBlocks.push(
      { text: "LAB BENCH 01", bbox: { x: 0.18, y: 0.65, w: 0.19, h: 0.05 }, confidence: 0.96 },
      { text: "TAG #42", bbox: { x: 0.79, y: 0.33, w: 0.1, h: 0.04 }, confidence: 0.94 },
    );
  } else if (scenarioId === "wide-angle-face-gaze") {
    headX = 0.5;
    headY = 0.38;
    headYaw = t < 3.5 ? -54 * Math.sin((t / 3.5) * Math.PI) : t < 7.0 ? Math.sin((t - 3.5) * 1.5) * 14 : 54 * Math.sin(((t - 7.0) / 3.0) * Math.PI);
    const gazeX = Math.max(0.08, Math.min(0.92, 0.5 + headYaw / 72 + Math.sin(t * 2.1) * 0.16));
    const gazeY = 0.45 + Math.cos(t * 1.6) * 0.16;
    const speakingNow = t >= 3.5 && t < 7.0;
    faces.push({
      id: "face-wide",
      subjectTrackId: "S1",
      center: { x: headX, y: headY },
      scaleNorm: 0.28,
      yawDeg: Number(headYaw.toFixed(1)),
      pitchDeg: Number((Math.sin(t * 0.9) * 12).toFixed(1)),
      rollDeg: Number((Math.sin(t * 0.5) * 5).toFixed(1)),
      blendshapes: {
        jawOpen: speakingNow ? 0.35 + Math.abs(Math.sin(t * 11)) * 0.45 : 0.04,
        mouthSmileLeft: 0.32,
        mouthSmileRight: 0.28,
        browInnerUp: speakingNow ? 0.42 : 0.12,
        eyeBlinkLeft: Math.sin(t * 2.5) > 0.95 ? 0.9 : 0.04,
        eyeBlinkRight: Math.sin(t * 2.5) > 0.95 ? 0.9 : 0.04,
      },
      gaze: {
        yawDeg: Number((headYaw * 0.8 + Math.sin(t * 2.1) * 12).toFixed(1)),
        pitchDeg: Number((Math.cos(t * 1.6) * 10).toFixed(1)),
        screenNorm: { x: gazeX, y: gazeY },
        inFrameProb: 0.94,
        confidence: 0.92,
      },
      engineId: engineLabel,
    });
    audio = {
      vadActive: speakingNow,
      rmsDb: speakingNow ? -16 : -54,
      activeSpeakerTrackId: speakingNow ? "S1" : null,
      speakerScores: { S1: speakingNow ? 0.93 : 0.05 },
      engineId: "backend:light-asd",
    };
  } else if (scenarioId === "dark-room-lowlight") {
    meanLuma = 26;
    const boosted = Boolean(calibration?.darkRoomBoost);
    // Simulate higher detector lock & lower jitter when Dark-Room Boost is active!
    const dropFrame = !boosted && frameSeed % 3 === 0;
    const jitter = boosted ? 0.0038 : 0.0115;
    if (!dropFrame) {
      const cx = 0.5 + Math.sin(t * 1.1) * 0.2;
      const cy = 0.48 + Math.cos(t * 0.9) * 0.1;
      hands.push(
        buildSpatialHandFromLandmarks({
          id: "dark-right",
          handedness: "Right",
          score: boosted ? 0.94 : 0.62,
          landmarks: makeArticulatedHandLandmarks({
            cx, cy, scale: 1.0, pinch: t > 2 && t < 2.6 ? 0.95 : 0.14, curl: t >= 5 ? 0.92 : 0.4, pointing: t < 5, jitterAmp: jitter, seed: frameSeed,
          }),
          mirrorX: false,
          engineId: engineLabel,
        }),
      );
    }
  } else {
    // jitter-precision
    let cx = 0.5;
    let cy = 0.48;
    let pinch = 0.12;
    let jitter = 0.0085;
    if (t < 3.2) {
      cx = 0.5;
      cy = 0.46;
      jitter = 0.0095;
    } else if (t < 6.4) {
      const local = t - 3.2;
      const step = Math.floor(local / 0.8);
      const targets = [
        [0.24, 0.34],
        [0.76, 0.36],
        [0.74, 0.64],
        [0.26, 0.62],
      ];
      const [tx, ty] = targets[step % targets.length];
      cx = tx;
      cy = ty;
      jitter = 0.0065;
    } else {
      const local = t - 6.4;
      cx = 0.5 + Math.sin(local * 1.1) * 0.16;
      cy = 0.48;
      pinch = (local > 0.6 && local < 0.95) || (local > 2.1 && local < 2.45) ? 0.96 : 0.14;
      jitter = 0.0075;
    }
    hands.push(
      buildSpatialHandFromLandmarks({
        id: "rec-right",
        handedness: "Right",
        score: 0.98,
        landmarks: makeArticulatedHandLandmarks({
          cx, cy, scale: 1.0, pinch, curl: 0.45, pointing: true, jitterAmp: jitter, seed: frameSeed,
        }),
        mirrorX: false,
        engineId: engineLabel,
      }),
    );
  }

  const primaryFace: SpatialFace = faces[0] ?? {
    center: { x: headX, y: headY },
    scaleNorm: 0.24 + Math.sin(t * 0.6) * 0.02,
    yawDeg: headYaw,
    pitchDeg: Math.cos(t * 0.5) * 6,
    rollDeg: Math.sin(t * 0.4) * 3,
    blendshapes: {
      browInnerUp: 0.2,
      eyeBlinkLeft: Math.sin(t * 2.2) > 0.95 ? 0.88 : 0.05,
      eyeBlinkRight: Math.sin(t * 2.2) > 0.95 ? 0.88 : 0.05,
    },
    engineId: engineLabel,
  };
  if (faces.length === 0) faces.push(primaryFace);

  const rightHand = hands[hands.length - 1];
  const leftHand = hands.length > 1 ? hands[0] : null;
  const primaryPose: SpatialPose = poses[0] ?? {
    rigFormat: "apple-vision-17",
    score: 0.96,
    engineId: engineLabel,
    landmarks: [
      { x: headX, y: headY - 0.08, z: 0, visibility: 0.96 }, // 0 topHead
      { x: headX, y: headY, z: 0, visibility: 0.96 }, // 1 centerHead
      { x: headX - 0.13, y: headY + 0.12, z: 0, visibility: 0.96 }, // 2 lSh
      { x: headX + 0.13, y: headY + 0.12, z: 0, visibility: 0.96 }, // 3 rSh
      { x: headX - 0.19, y: headY + 0.28, z: -0.06, visibility: 0.96 }, // 4 lElb
      { x: rightHand ? (headX + 0.13 + rightHand.palmCenter.x) * 0.5 : headX + 0.19, y: headY + 0.26, z: -0.1, visibility: 0.96 }, // 5 rElb
      { x: leftHand ? leftHand.palmCenter.x : headX - 0.22, y: leftHand ? leftHand.palmCenter.y : headY + 0.42, z: -0.14, visibility: 0.96 }, // 6 lWri
      { x: rightHand ? rightHand.palmCenter.x : headX + 0.22, y: rightHand ? rightHand.palmCenter.y : headY + 0.4, z: -0.18, visibility: 0.96 }, // 7 rWri
      { x: headX - 0.08, y: headY + 0.42, z: 0.02, visibility: 0.96 }, // 8 lHip
      { x: headX + 0.08, y: headY + 0.42, z: 0.02, visibility: 0.96 }, // 9 rHip
      { x: headX, y: headY + 0.42, z: 0.02, visibility: 0.96 }, // 10 root
      { x: headX, y: headY + 0.27, z: 0.01, visibility: 0.96 }, // 11 spine
      { x: headX, y: headY + 0.12, z: 0, visibility: 0.96 }, // 12 centerSh
      { x: headX - 0.09, y: headY + 0.64, z: 0.03, visibility: 0.94 }, // 13 lKnee
      { x: headX + 0.09, y: headY + 0.64, z: 0.03, visibility: 0.94 }, // 14 rKnee
      { x: headX - 0.09, y: headY + 0.84, z: 0.02, visibility: 0.94 }, // 15 lAnk
      { x: headX + 0.09, y: headY + 0.84, z: 0.02, visibility: 0.94 }, // 16 rAnk
    ],
  };
  if (poses.length === 0) poses.push(primaryPose);

  // Render crisp studio test footage pixels onto canvas so real CV (Edges/Lines/Depth/AprilTag/OCR) runs directly on them!
  if (canvas) {
    const w = 640;
    const h = 360;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const dark = scenarioId === "dark-room-lowlight";
      const bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, dark ? "#05060a" : "#101622");
      bg.addColorStop(0.58, dark ? "#080b11" : "#182030");
      bg.addColorStop(1, dark ? "#040508" : "#0d111a");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = dark ? "#141c29" : scenarioId === "room-geometry" ? "#6c86ad" : "#3a4b68";
      ctx.lineWidth = scenarioId === "room-geometry" ? 3.2 : 2;
      ctx.strokeRect(w * 0.18, h * 0.14, w * 0.64, h * 0.68);
      ctx.beginPath();
      ctx.moveTo(0, 0); ctx.lineTo(w * 0.18, h * 0.14);
      ctx.moveTo(w, 0); ctx.lineTo(w * 0.82, h * 0.14);
      ctx.moveTo(0, h); ctx.lineTo(w * 0.18, h * 0.82);
      ctx.moveTo(w, h); ctx.lineTo(w * 0.82, h * 0.82);
      ctx.moveTo(w * 0.05, h * 0.62); ctx.lineTo(w * 0.95, h * 0.62);
      ctx.stroke();

      // Draw objects & fiducial tag visually for workspace scenario
      for (const obj of objects) {
        ctx.fillStyle = obj.label.includes("cup") ? "#583c2f" : obj.label.includes("laptop") ? "#2d3b52" : "#3b4761";
        ctx.fillRect(obj.bbox.x * w, obj.bbox.y * h, obj.bbox.w * w, obj.bbox.h * h);
        ctx.strokeStyle = "#7c94b8";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(obj.bbox.x * w, obj.bbox.y * h, obj.bbox.w * w, obj.bbox.h * h);
      }
      for (const f of fiducials) {
        const fx = (f.center.x - 0.04) * w;
        const fy = (f.center.y - 0.06) * h;
        const fw = 0.08 * w;
        const fh = 0.12 * h;
        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(fx, fy, fw, fh);
        ctx.fillStyle = "#090c12";
        ctx.fillRect(fx + 6, fy + 6, fw - 12, fh - 12);
        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(fx + 12, fy + 12, (fw - 24) * 0.45, (fh - 24) * 0.45);
        ctx.fillRect(fx + fw * 0.52, fy + fh * 0.52, (fw - 24) * 0.4, (fh - 24) * 0.4);
      }
      for (const ob of ocrBlocks) {
        ctx.fillStyle = "#e2e8f0";
        ctx.font = "700 13px ui-monospace, SFMono-Regular, monospace";
        ctx.fillText(ob.text, ob.bbox.x * w + 4, (ob.bbox.y + ob.bbox.h * 0.75) * h);
      }

      // Draw all subjects (1 or 2 silhouettes) aligned 1:1 with landmark coordinates
      const drawnFaces = faces.length > 0 ? faces : [primaryFace];
      for (let fi = 0; fi < drawnFaces.length; fi++) {
        const f = drawnFaces[fi];
        const hxPx = f.center.x * w;
        const hyPx = f.center.y * h;
        ctx.save();
        ctx.fillStyle = dark ? "#141a26" : fi === 0 ? "#2b374d" : "#342d4c";
        ctx.beginPath();
        ctx.ellipse(hxPx, hyPx + 115, 68, 96, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = dark ? "#1d2638" : fi === 0 ? "#3c4c69" : "#4a3f6b";
        ctx.beginPath();
        ctx.arc(hxPx, hyPx, 28, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      for (const hand of hands) {
        const lms = hand.landmarks;
        ctx.save();
        ctx.strokeStyle = dark ? "#4a433d" : "#d9c2ae";
        ctx.lineCap = "round";
        ctx.lineWidth = 7;
        const chains = [
          [0, 1, 2, 3, 4],
          [0, 5, 6, 7, 8],
          [0, 9, 10, 11, 12],
          [0, 13, 14, 15, 16],
          [0, 17, 18, 19, 20],
        ];
        for (const chain of chains) {
          ctx.beginPath();
          for (let i = 0; i < chain.length; i++) {
            const p = lms[chain[i]];
            if (i === 0) ctx.moveTo(p.x * w, p.y * h);
            else ctx.lineTo(p.x * w, p.y * h);
          }
          ctx.stroke();
        }
        ctx.fillStyle = dark ? "#423a35" : "#c9ae98";
        ctx.beginPath();
        ctx.arc(hand.palmCenter.x * w, hand.palmCenter.y * h, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.fillStyle = "rgba(8, 11, 18, 0.72)";
      ctx.fillRect(10, h - 30, 276, 20);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 10px ui-monospace, SFMono-Regular, monospace";
      ctx.fillText(
        `REC PLAYBACK · ${t.toFixed(2)}s / ${meta.durationSec.toFixed(0)}s · ${phase.label}`,
        16,
        h - 16,
      );
    }
  }

  return {
    hands,
    face: primaryFace,
    faces,
    pose: primaryPose,
    poses,
    instanceMasks,
    objects,
    ocrBlocks,
    fiducials,
    audio,
    calibration3d,
    meanLuma,
    phaseLabel: phase.label,
  };
}

/**
 * Records a real `.webm` video clip directly from an active MediaStream (webcam / phone)
 * so the user can immediately A/B/C benchmark detectors & smoothing on their OWN real footage!
 */
export function recordWebcamVideoClip(
  stream: MediaStream,
  durationMs = 6000,
  signal?: AbortSignal,
): Promise<{ blob: Blob; url: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Video clip recording cancelled."));
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      reject(new Error("MediaRecorder is unavailable in this browser."));
      return;
    }
    const candidates = [
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm",
      "video/mp4",
    ];
    const mimeType = candidates.find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
    const chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch (err) {
      reject(err instanceof Error ? err : new Error("Could not initialize video recorder."));
      return;
    }

    let settled = false;
    let stopTimer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (stopTimer !== null) {
        clearTimeout(stopTimer);
        stopTimer = null;
      }
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
      try {
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
      } catch {
        // ignore recorder stop errors during cancellation
      }
      reject(new Error("Video clip recording cancelled."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Video clip recording failed."));
    };
    recorder.onstop = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const finalType = mimeType || "video/webm";
      const blob = new Blob(chunks, { type: finalType });
      const url = URL.createObjectURL(blob);
      resolve({ blob, url, mimeType: finalType });
    };
    recorder.start(200);
    stopTimer = setTimeout(() => {
      stopTimer = null;
      if (!settled && recorder.state !== "inactive") {
        recorder.stop();
      }
    }, durationMs);
  });
}
