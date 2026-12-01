import {
  SPATIAL_SCHEMA_VERSION,
  encodeUint8Base64,
  type SpatialCalibrationConfig,
  type SpatialFrame,
  type SpatialHand,
  type SpatialLandmark,
  type SpatialLineSegment,
} from "../protocol";
import { buildSpatialHandFromLandmarks, SpatialGestureEngine } from "../processors/gesture-engine";
import { buildDepthProxyField } from "../processors/edges-lines-processor";

function makeSyntheticHandLandmarks(
  cx: number,
  cy: number,
  spread: number,
  pinch: number,
): SpatialLandmark[] {
  const s = spread;
  const wrist: SpatialLandmark = { x: cx, y: cy + 0.14 * s, z: 0 };
  const pts: SpatialLandmark[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  pts[0] = wrist;
  // Thumb (1..4)
  pts[1] = { x: cx - 0.05 * s, y: cy + 0.1 * s, z: -0.01 };
  pts[2] = { x: cx - 0.08 * s, y: cy + 0.05 * s, z: -0.02 };
  pts[3] = { x: cx - 0.07 * s, y: cy + 0.01 * s, z: -0.025 };
  // Index (5..8)
  pts[5] = { x: cx - 0.035 * s, y: cy + 0.02 * s, z: 0 };
  pts[6] = { x: cx - 0.035 * s, y: cy - 0.04 * s, z: -0.01 };
  pts[7] = { x: cx - 0.035 * s, y: cy - 0.09 * s, z: -0.015 };
  pts[8] = { x: cx - 0.035 * s, y: cy - 0.14 * s, z: -0.02 };
  // Move thumb tip close to index tip as pinch -> 1
  pts[4] = {
    x: pts[8].x - (1 - pinch) * 0.09 * s,
    y: pts[8].y + (1 - pinch) * 0.06 * s,
    z: -0.025,
  };
  // Middle (9..12)
  pts[9] = { x: cx, y: cy + 0.01 * s, z: 0 };
  pts[10] = { x: cx, y: cy - 0.03 * s, z: 0.01 };
  pts[11] = { x: cx, y: cy - 0.05 * s, z: 0.02 };
  pts[12] = { x: cx, y: cy - 0.04 * s, z: 0.025 };
  // Ring (13..16)
  pts[13] = { x: cx + 0.035 * s, y: cy + 0.02 * s, z: 0.005 };
  pts[14] = { x: cx + 0.035 * s, y: cy - 0.02 * s, z: 0.015 };
  pts[15] = { x: cx + 0.035 * s, y: cy - 0.03 * s, z: 0.025 };
  pts[16] = { x: cx + 0.035 * s, y: cy - 0.01 * s, z: 0.03 };
  // Pinky (17..20)
  pts[17] = { x: cx + 0.065 * s, y: cy + 0.04 * s, z: 0.01 };
  pts[18] = { x: cx + 0.065 * s, y: cy + 0.01 * s, z: 0.02 };
  pts[19] = { x: cx + 0.065 * s, y: cy + 0.01 * s, z: 0.03 };
  pts[20] = { x: cx + 0.065 * s, y: cy + 0.03 * s, z: 0.035 };
  return pts;
}

/**
 * Deterministic multi-modality synthetic test signal generator so engineers can
 * develop & test the Router Workbench, multi-layer canvas, and downstream app
 * adapters smoothly without a physical camera plugged in.
 */
export class SyntheticSpatialGenerator {
  private seq = 0;
  private gestureEngine = new SpatialGestureEngine();

  reset(): void {
    this.seq = 0;
    this.gestureEngine.reset();
  }

  nextFrame(timestampMs: number, calibration: SpatialCalibrationConfig): SpatialFrame {
    this.seq += 1;
    const t = timestampMs * 0.001;
    // Smooth figure-8 Lissajous cursor sweep with periodic gentle pinch pulse
    const cx = 0.5 + Math.sin(t * 0.85) * 0.24;
    const cy = 0.48 + Math.sin(t * 1.7) * 0.14;
    const pinchCycle = Math.sin(t * 1.15);
    const pinch = pinchCycle > 0.92 ? 0.94 : Math.max(0, (pinchCycle - 0.4) * 0.55);

    const hand: SpatialHand = buildSpatialHandFromLandmarks({
      id: "synthetic-right",
      handedness: "Right",
      score: 0.99,
      landmarks: makeSyntheticHandLandmarks(cx, cy, 1.0, pinch),
      mirrorX: false,
      engineId: "synthetic:demo",
    });

    const hands = [hand];
    const depth = buildDepthProxyField({ hands });
    const face = {
      center: { x: 0.5 + Math.sin(t * 0.4) * 0.04, y: 0.34 },
      scaleNorm: 0.24 + Math.sin(t * 0.6) * 0.02,
      yawDeg: Math.sin(t * 0.5) * 14,
      pitchDeg: Math.cos(t * 0.45) * 7,
      rollDeg: Math.sin(t * 0.35) * 3,
      blendshapes: {
        browInnerUp: 0.18 + Math.max(0, Math.sin(t) * 0.3),
        eyeBlinkLeft: Math.sin(t * 2.1) > 0.96 ? 0.9 : 0.04,
        eyeBlinkRight: Math.sin(t * 2.1) > 0.96 ? 0.9 : 0.04,
        mouthSmileLeft: 0.35,
        mouthSmileRight: 0.35,
      },
      engineId: "synthetic:demo",
    };

    const controls = this.gestureEngine.update({
      hands,
      face,
      timestampMs,
      calibration,
    });

    // Synthetic room-wall geometric wireframe lines
    const lines: SpatialLineSegment[] = [
      { x1: 0.08, y1: 0.16, x2: 0.92, y2: 0.16, angleDeg: 0, strength: 0.92 },
      { x1: 0.08, y1: 0.84, x2: 0.92, y2: 0.84, angleDeg: 0, strength: 0.88 },
      { x1: 0.33, y1: 0.16, x2: 0.33, y2: 0.84, angleDeg: 90, strength: 0.85 },
      { x1: 0.67, y1: 0.16, x2: 0.67, y2: 0.84, angleDeg: 90, strength: 0.85 },
    ];

    const ew = 80;
    const eh = 45;
    const edgeGrid = new Uint8Array(ew * eh);
    const hx = Math.round(cx * (ew - 1));
    const hy = Math.round(cy * (eh - 1));
    for (let y = 0; y < eh; y++) {
      for (let x = 0; x < ew; x++) {
        const d = Math.hypot(x - hx, y - hy);
        if (Math.abs(d - 8) < 1.2 || y === 7 || y === eh - 8 || x === 26 || x === 53) {
          edgeGrid[y * ew + x] = 215;
        }
      }
    }

    return {
      schemaVersion: SPATIAL_SCHEMA_VERSION,
      frameSeq: this.seq,
      timestampMs,
      source: {
        kind: "synthetic",
        width: 1280,
        height: 720,
        fps: 30,
        mirrored: calibration.mirrorX,
      },
      hands,
      face,
      pose: {
        rigFormat: "apple-vision-17",
        score: 0.97,
        engineId: "synthetic:demo",
        landmarks: [
          { x: 0.5, y: 0.22, z: 0, visibility: 0.97 }, // 0 topHead
          { x: 0.5, y: 0.28, z: 0, visibility: 0.97 }, // 1 centerHead
          { x: 0.38, y: 0.4, z: 0, visibility: 0.97 }, // 2 lSh
          { x: 0.62, y: 0.4, z: 0, visibility: 0.97 }, // 3 rSh
          { x: 0.32, y: 0.54, z: -0.08, visibility: 0.97 }, // 4 lElb
          { x: cx + 0.04, y: cy + 0.16, z: -0.15, visibility: 0.97 }, // 5 rElb
          { x: 0.28, y: 0.64, z: -0.12, visibility: 0.97 }, // 6 lWri
          { x: cx, y: cy, z: -0.2, visibility: 0.97 }, // 7 rWri
          { x: 0.44, y: 0.64, z: 0.02, visibility: 0.97 }, // 8 lHip
          { x: 0.56, y: 0.64, z: 0.02, visibility: 0.97 }, // 9 rHip
          { x: 0.5, y: 0.64, z: 0.02, visibility: 0.97 }, // 10 root
          { x: 0.5, y: 0.52, z: 0.01, visibility: 0.97 }, // 11 spine
          { x: 0.5, y: 0.4, z: 0, visibility: 0.97 }, // 12 centerSh
          { x: 0.43, y: 0.79, z: 0.03, visibility: 0.95 }, // 13 lKnee
          { x: 0.57, y: 0.79, z: 0.03, visibility: 0.95 }, // 14 rKnee
          { x: 0.43, y: 0.93, z: 0.02, visibility: 0.95 }, // 15 lAnk
          { x: 0.57, y: 0.93, z: 0.02, visibility: 0.95 }, // 16 rAnk
        ],
      },
      depth,
      edges: {
        width: ew,
        height: eh,
        gridBase64: encodeUint8Base64(edgeGrid),
        density: 0.09,
        engineId: "synthetic:demo",
      },
      lines,
      segmentation: null,
      trackedPoints: [
        {
          id: "idx-tip",
          x: hand.indexTip.x,
          y: hand.indexTip.y,
          vx: Math.cos(t * 0.85) * 0.2,
          vy: Math.cos(t * 1.7) * 0.24,
          occluded: false,
          confidence: 0.99,
        },
      ],
      motionFlow: null,
      normals: null,
      controls,
      activeEngines: {
        hands: "synthetic:demo",
        face: "synthetic:demo",
        pose: "synthetic:demo",
        depth: "browser:depth-proxy",
        geometry: "synthetic:demo",
      },
      compare: null,
      timingsMs: { synthetic: 0.4 },
    };
  }
}
