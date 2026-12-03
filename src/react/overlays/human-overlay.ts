import type { SpatialFace, SpatialPose } from "../../protocol";
import type { OverlayRendererPlugin } from "../../core/plugin-types";
import { getPoseRigSchema, isLandmarkVisible } from "../../processors/pose-rig-schema";
import { INSTANCE_PALETTE } from "./heatmap-helpers";

const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export const APPLE_POSE_17_CONNECTIONS = getPoseRigSchema("apple-vision-17").links;
export const HALPE_26_CONNECTIONS = getPoseRigSchema("halpe-26").links;

function drawPoseSkeleton(
  ctx: CanvasRenderingContext2D,
  pose: SpatialPose,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  isCompact: boolean,
  accentStroke: string,
  accentDot: string,
): void {
  const lms = pose.landmarks;
  if (lms.length === 0) return;
  const schema = getPoseRigSchema(pose.rigFormat);
  const conns = schema.links;
  const footSet = new Set(schema.footIndices);
  ctx.save();
  ctx.strokeStyle = accentStroke;
  ctx.lineWidth = isCompact ? 1.8 : 2.5;
  for (const [a, b] of conns) {
    if (a < lms.length && b < lms.length) {
      if (!isLandmarkVisible(lms[a], 0.2) || !isLandmarkVisible(lms[b], 0.2)) continue;
      const isFootBone =
        (pose.rigFormat === "rtmw-133" && (a >= 17 || b >= 17)) ||
        (pose.rigFormat === "halpe-26" && (a >= 20 || b >= 20)) ||
        (pose.rigFormat === "mediapipe-33" && (a >= 29 || b >= 29));
      ctx.strokeStyle = isFootBone ? "rgba(251, 191, 36, 0.92)" : accentStroke;
      ctx.beginPath();
      ctx.moveTo(rx + lms[a].x * rw, ry + lms[a].y * rh);
      ctx.lineTo(rx + lms[b].x * rw, ry + lms[b].y * rh);
      ctx.stroke();
    }
  }
  const primaryJointCount = pose.rigFormat === "rtmw-133" ? Math.min(23, lms.length) : lms.length;
  for (let i = 0; i < primaryJointCount; i++) {
    const lm = lms[i];
    if (!isLandmarkVisible(lm, 0.2)) continue;
    const isFoot = footSet.has(i);
    ctx.fillStyle = isFoot ? "#fbbf24" : accentDot;
    ctx.beginPath();
    ctx.arc(rx + lm.x * rw, ry + lm.y * rh, isCompact ? 2.2 : isFoot ? 4 : 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
  // Render RTMW3D 133-pt face (23..90) + hand (91..132) keypoints that were previously hidden!
  if (pose.rigFormat === "rtmw-133" && lms.length > 23 && !isCompact) {
    const faceEnd = Math.min(91, lms.length);
    ctx.fillStyle = "rgba(56, 189, 248, 0.78)";
    for (let i = 23; i < faceEnd; i++) {
      const lm = lms[i];
      if ((lm.visibility ?? 1) < 0.15) continue;
      ctx.beginPath();
      ctx.arc(rx + lm.x * rw, ry + lm.y * rh, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "rgba(52, 211, 153, 0.88)";
    for (let i = 91; i < lms.length; i++) {
      const lm = lms[i];
      if ((lm.visibility ?? 1) < 0.15) continue;
      ctx.beginPath();
      ctx.arc(rx + lm.x * rw, ry + lm.y * rh, 1.9, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawFaceOverlay(
  ctx: CanvasRenderingContext2D,
  f: SpatialFace,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  isCompact: boolean,
  showGazeTarget: boolean,
): void {
  const fx = rx + f.center.x * rw;
  const fy = ry + f.center.y * rh;
  ctx.save();
  if (f.landmarks && f.landmarks.length > 0) {
    const dense = f.landmarks.length > 35;
    const stride = isCompact && dense ? Math.max(1, Math.floor(f.landmarks.length / 26)) : 1;
    const r = dense ? (isCompact ? 1.0 : 1.15) : isCompact ? 1.4 : 2.0;
    ctx.fillStyle = dense ? "rgba(56, 189, 248, 0.62)" : "rgba(56, 189, 248, 0.85)";
    for (let i = 0; i < f.landmarks.length; i += stride) {
      const lm = f.landmarks[i];
      ctx.beginPath();
      ctx.arc(rx + lm.x * rw, ry + lm.y * rh, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const rayLen = isCompact ? 24 : 48;
  const rayX = fx + Math.sin((f.yawDeg * Math.PI) / 180) * rayLen;
  const rayY = fy - Math.sin((f.pitchDeg * Math.PI) / 180) * rayLen;
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(fx, fy);
  ctx.lineTo(rayX, rayY);
  ctx.stroke();

  if (showGazeTarget && f.gaze?.screenNorm) {
    const gx = rx + f.gaze.screenNorm.x * rw;
    const gy = ry + f.gaze.screenNorm.y * rh;
    ctx.strokeStyle = "rgba(34, 211, 238, 0.65)";
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(fx, fy);
    ctx.lineTo(gx, gy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = "#22d3ee";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(gx, gy, isCompact ? 6 : 10, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

export const humanOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:human",
  categoryId: "hands",
  zOrder: 70,
  isVisible: (layers, frame) =>
    Boolean(
      (layers.subjects && frame.subjects && frame.subjects.length > 0) ||
        (layers.pose && (frame.pose || (frame.poses && frame.poses.length > 0))) ||
        (layers.face && (frame.face || (frame.faces && frame.faces.length > 0))) ||
        (layers.hands && (frame.hands.length > 0 || (frame.ghostHands && frame.ghostHands.length > 0))),
    ),
  draw({ ctx, frame, layers, width, height, compact, coverRect }) {
    const rx = coverRect?.x ?? 0;
    const ry = coverRect?.y ?? 0;
    const rw = coverRect?.width ?? width;
    const rh = coverRect?.height ?? height;

    if (layers.subjects && frame.subjects && frame.subjects.length > 0) {
      ctx.save();
      for (const sub of frame.subjects) {
        const bx = rx + sub.bbox.x * rw;
        const by = ry + sub.bbox.y * rh;
        const bw = sub.bbox.w * rw;
        const bh = sub.bbox.h * rh;
        const color = sub.accentColor || "#34d399";
        ctx.strokeStyle = sub.isPrimaryOperator ? color : `${color}99`;
        ctx.lineWidth = sub.isPrimaryOperator ? (compact ? 2 : 2.5) : 1.4;
        ctx.setLineDash(sub.isPrimaryOperator ? [] : [5, 4]);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.setLineDash([]);

        if (!compact) {
          const label = `${sub.trackId}${sub.displayName ? ` · ${sub.displayName}` : ""}${
            sub.isPrimaryOperator ? " ★ OP" : ""
          }${sub.speaking?.active ? " 🎙" : ""}`;
          ctx.font = "700 10px ui-monospace, SFMono-Regular, monospace";
          const tw = ctx.measureText(label).width + 10;
          const ly = Math.max(2, by - 18);
          ctx.fillStyle = sub.isPrimaryOperator ? color : "rgba(9, 12, 18, 0.85)";
          ctx.fillRect(bx, ly, tw, 16);
          ctx.fillStyle = sub.isPrimaryOperator ? "#05070B" : color;
          ctx.fillText(label, bx + 5, ly + 11.5);
        }
      }
      ctx.restore();
    }

    if (layers.pose) {
      const allPoses = frame.poses && frame.poses.length > 0 ? frame.poses : frame.pose ? [frame.pose] : [];
      for (let pi = 0; pi < allPoses.length; pi++) {
        const p = allPoses[pi];
        const rgb = INSTANCE_PALETTE[pi % INSTANCE_PALETTE.length];
        drawPoseSkeleton(
          ctx,
          p,
          rx,
          ry,
          rw,
          rh,
          compact,
          pi === 0 ? "rgba(167, 139, 250, 0.9)" : `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.85)`,
          pi === 0 ? "#c4b5fd" : `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`,
        );
      }
    }

    if (layers.face) {
      const allFaces = frame.faces && frame.faces.length > 0 ? frame.faces : frame.face ? [frame.face] : [];
      for (const f of allFaces) {
        drawFaceOverlay(ctx, f, rx, ry, rw, rh, compact, layers.gazeTarget);
      }
    }

    if (layers.hands && frame.hands.length > 0) {
      for (let hi = 0; hi < frame.hands.length; hi++) {
        const hand = frame.hands[hi];
        const lms = hand.landmarks;
        if (lms.length < 21) continue;
        const rgb = INSTANCE_PALETTE[hi % INSTANCE_PALETTE.length];
        const accent = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
        ctx.save();
        ctx.strokeStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.86)`;
        ctx.lineWidth = compact ? 1.5 : 2.2;
        for (const [a, b] of HAND_CONNECTIONS) {
          ctx.beginPath();
          ctx.moveTo(rx + lms[a].x * rw, ry + lms[a].y * rh);
          ctx.lineTo(rx + lms[b].x * rw, ry + lms[b].y * rh);
          ctx.stroke();
        }
        for (let i = 0; i < lms.length; i++) {
          const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
          ctx.fillStyle = isTip ? "#ffffff" : accent;
          ctx.beginPath();
          ctx.arc(rx + lms[i].x * rw, ry + lms[i].y * rh, isTip ? (compact ? 2.6 : 4) : (compact ? 1.6 : 2.5), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = hand.pinchDistance < 0.06 ? "#facc15" : "rgba(255,255,255,0.35)";
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(rx + lms[4].x * rw, ry + lms[4].y * rh);
        ctx.lineTo(rx + lms[8].x * rw, ry + lms[8].y * rh);
        ctx.stroke();
        ctx.restore();
      }
    }

    if (layers.hands && frame.ghostHands && frame.ghostHands.length > 0) {
      for (const hand of frame.ghostHands) {
        const lms = hand.landmarks;
        if (lms.length < 21) continue;
        ctx.save();
        ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = compact ? 1.2 : 1.7;
        for (const [a, b] of HAND_CONNECTIONS) {
          ctx.beginPath();
          ctx.moveTo(rx + lms[a].x * rw, ry + lms[a].y * rh);
          ctx.lineTo(rx + lms[b].x * rw, ry + lms[b].y * rh);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  },
};
