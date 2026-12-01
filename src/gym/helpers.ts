/**
 * Shared 60fps canvas rendering utilities for modular GymScenarioPlugin plugins.
 */

import type { GymViewport } from "../core/plugin-types";
import type { SpatialFrame } from "../protocol";
import { getPoseRigSchema, isLandmarkVisible } from "../processors/pose-rig-schema";

export const POSE_LINKS_MP = getPoseRigSchema("mediapipe-33").links;
export const POSE_LINKS_AV = getPoseRigSchema("apple-vision-17").links;
export const POSE_LINKS_AV19 = getPoseRigSchema("apple-vision-19").links;
export const POSE_LINKS_HALPE26 = getPoseRigSchema("halpe-26").links;
/** COCO-WholeBody / RTMW3D 133-pt skeleton (17 body + 6 feet keypoints) */
export const POSE_LINKS_RTMW133 = getPoseRigSchema("rtmw-133").links;

export function fillRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.rect(x, y, w, h);
  }
  ctx.fill();
}

export function strokeRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.rect(x, y, w, h);
  }
  ctx.stroke();
}

/**
 * Projects normalized camera coords (0..1) into stage canvas pixels matching CSS `object-cover`
 * so AR overlays lock pixel-accurately onto the live video.
 */
export function projectCover(
  nx: number,
  ny: number,
  stageW: number,
  stageH: number,
  srcW: number,
  srcH: number,
  isAr: boolean,
): { x: number; y: number } {
  if (!isAr || srcW <= 0 || srcH <= 0) {
    return { x: nx * stageW, y: ny * stageH };
  }
  const scale = Math.max(stageW / srcW, stageH / srcH);
  const dw = srcW * scale;
  const dh = srcH * scale;
  const dx = (stageW - dw) * 0.5;
  const dy = (stageH - dh) * 0.5;
  return { x: dx + nx * dw, y: dy + ny * dh };
}

export function drawArenaBackdropGrid(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const bg = ctx.createRadialGradient(
    w * 0.5,
    h * 0.45,
    20,
    w * 0.5,
    h * 0.5,
    Math.max(w, h) * 0.72,
  );
  bg.addColorStop(0, "#0D1322");
  bg.addColorStop(1, "#05070D");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = "rgba(255,255,255,0.036)";
  ctx.lineWidth = 1;
  const step = 48;
  ctx.beginPath();
  for (let gx = (w * 0.5) % step; gx < w; gx += step) {
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, h);
  }
  for (let gy = (h * 0.5) % step; gy < h; gy += step) {
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
  }
  ctx.stroke();
}

export function drawPoseSkeletons(
  ctx: CanvasRenderingContext2D,
  frame: SpatialFrame,
  viewport: GymViewport,
): void {
  const posesToDraw =
    frame.poses && frame.poses.length > 0 ? frame.poses : frame.pose ? [frame.pose] : [];
  const poseColors = ["#a78bfa", "#34d399", "#38bdf8", "#f59e0b"];
  posesToDraw.forEach((poseItem, pIdx) => {
    if (poseItem.landmarks.length < 10) return;
    const rig = poseItem.rigFormat;
    const links = getPoseRigSchema(rig).links;
    ctx.strokeStyle = poseColors[pIdx % poseColors.length];
    ctx.lineWidth = pIdx === 0 ? 3 : 2.2;
    ctx.beginPath();
    for (const [a, b] of links) {
      const pA = poseItem.landmarks[a];
      const pB = poseItem.landmarks[b];
      if (!isLandmarkVisible(pA, 0.2) || !isLandmarkVisible(pB, 0.2)) continue;
      const ptA = viewport.toPt(pA.x, pA.y);
      const ptB = viewport.toPt(pB.x, pB.y);
      ctx.moveTo(ptA.x, ptA.y);
      ctx.lineTo(ptB.x, ptB.y);
    }
    ctx.stroke();

    const maxDot =
      rig === "rtmw-133" ? Math.min(23, poseItem.landmarks.length) : poseItem.landmarks.length;
    ctx.fillStyle = pIdx === 0 ? "#f5f3ff" : poseColors[pIdx % poseColors.length];
    for (let i = 0; i < maxDot; i++) {
      const lm = poseItem.landmarks[i];
      if (!isLandmarkVisible(lm, 0.2)) continue;
      const pt = viewport.toPt(lm.x, lm.y);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pIdx === 0 ? 3.6 : 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
    // Render RTMW3D 133-pt face + hand keypoints when present
    if (rig === "rtmw-133" && poseItem.landmarks.length > 23) {
      const faceEnd = Math.min(91, poseItem.landmarks.length);
      ctx.fillStyle = "rgba(56, 189, 248, 0.8)";
      for (let i = 23; i < faceEnd; i++) {
        const lm = poseItem.landmarks[i];
        if ((lm.visibility ?? 1) < 0.15) continue;
        const pt = viewport.toPt(lm.x, lm.y);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "rgba(52, 211, 153, 0.9)";
      for (let i = 91; i < poseItem.landmarks.length; i++) {
        const lm = poseItem.landmarks[i];
        if ((lm.visibility ?? 1) < 0.15) continue;
        const pt = viewport.toPt(lm.x, lm.y);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 2.0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  });
}

export function drawSubjectBoxes(
  ctx: CanvasRenderingContext2D,
  frame: SpatialFrame,
  viewport: GymViewport,
): void {
  for (const sub of frame.subjects ?? []) {
    const tl = viewport.toPt(sub.bbox.x, sub.bbox.y);
    const br = viewport.toPt(sub.bbox.x + sub.bbox.w, sub.bbox.y + sub.bbox.h);
    const bw = Math.max(24, br.x - tl.x);
    const bh = Math.max(24, br.y - tl.y);
    ctx.save();
    if (sub.isPrimaryOperator) {
      // Subtle spotlight glow + crisp solid emerald frame + corner brackets for the isolated Main Person
      ctx.fillStyle = "rgba(16, 185, 129, 0.06)";
      fillRoundRect(ctx, tl.x, tl.y, bw, bh, 12);
      ctx.strokeStyle = "#34d399";
      ctx.lineWidth = 2.8;
      strokeRoundRect(ctx, tl.x, tl.y, bw, bh, 12);
      const cl = Math.min(22, bw * 0.2, bh * 0.2);
      ctx.strokeStyle = "#a7f3d0";
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(tl.x, tl.y + cl);
      ctx.lineTo(tl.x, tl.y);
      ctx.lineTo(tl.x + cl, tl.y);
      ctx.moveTo(tl.x + bw - cl, tl.y);
      ctx.lineTo(tl.x + bw, tl.y);
      ctx.lineTo(tl.x + bw, tl.y + cl);
      ctx.moveTo(tl.x, tl.y + bh - cl);
      ctx.lineTo(tl.x, tl.y + bh);
      ctx.lineTo(tl.x + cl, tl.y + bh);
      ctx.moveTo(tl.x + bw - cl, tl.y + bh);
      ctx.lineTo(tl.x + bw, tl.y + bh);
      ctx.lineTo(tl.x + bw, tl.y + bh - cl);
      ctx.stroke();
    } else {
      ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      strokeRoundRect(ctx, tl.x, tl.y, bw, bh, 10);
      ctx.setLineDash([]);
    }
    const tagText = sub.isPrimaryOperator
      ? `★ MAIN PERSON · ${sub.displayName || sub.trackId}`
      : `BYSTANDER · ${sub.displayName || sub.trackId}`;
    ctx.font = "600 10px ui-monospace, monospace";
    const tw = ctx.measureText(tagText).width + 16;
    ctx.fillStyle = sub.isPrimaryOperator ? "rgba(16, 185, 129, 0.92)" : "rgba(15, 23, 42, 0.78)";
    fillRoundRect(ctx, tl.x, Math.max(8, tl.y - 24), tw, 20, 8);
    ctx.fillStyle = sub.isPrimaryOperator ? "#04100B" : "#cbd5e1";
    ctx.fillText(tagText, tl.x + 8, Math.max(22, tl.y - 10));
    ctx.restore();
  }
}

export function drawObjectBoxes(
  ctx: CanvasRenderingContext2D,
  frame: SpatialFrame,
  viewport: GymViewport,
): void {
  for (const obj of frame.objects ?? []) {
    const tl = viewport.toPt(obj.bbox.x, obj.bbox.y);
    const br = viewport.toPt(obj.bbox.x + obj.bbox.w, obj.bbox.y + obj.bbox.h);
    const bw = Math.max(20, br.x - tl.x);
    const bh = Math.max(20, br.y - tl.y);
    const isHeld = Boolean(obj.heldBySubjectId);
    const isGazed = Boolean(obj.gazedBySubjectIds && obj.gazedBySubjectIds.length > 0);
    ctx.save();
    ctx.strokeStyle = isHeld ? "#34d399" : isGazed ? "#38bdf8" : "#fb923c";
    ctx.lineWidth = isHeld || isGazed ? 2.6 : 1.8;
    strokeRoundRect(ctx, tl.x, tl.y, bw, bh, 8);
    const distStr = obj.pose6DoF
      ? ` ${Math.hypot(obj.pose6DoF.positionM.x, obj.pose6DoF.positionM.y, obj.pose6DoF.positionM.z).toFixed(2)}m`
      : "";
    const badge = `${obj.label.toUpperCase()} ${Math.round(obj.score * 100)}%${distStr}${isHeld ? " · HELD" : isGazed ? " · GAZED" : ""}`;
    ctx.font = "600 9.5px ui-monospace, monospace";
    const tw = ctx.measureText(badge).width + 12;
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    fillRoundRect(ctx, tl.x, Math.max(8, tl.y - 20), tw, 18, 6);
    ctx.fillStyle = isHeld ? "#6ee7b7" : isGazed ? "#7dd3fc" : "#fdba74";
    ctx.fillText(badge, tl.x + 6, Math.max(20, tl.y - 8));
    ctx.restore();
  }
}

export function drawHorizonOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  horizonY: number,
  rollDeg: number,
  pitchDeg: number,
): void {
  const hy = horizonY * h;
  const rad = (rollDeg * Math.PI) / 180;
  ctx.save();
  ctx.translate(w * 0.5, hy);
  ctx.rotate(rad);
  ctx.strokeStyle = "rgba(56, 189, 248, 0.72)";
  ctx.lineWidth = 1.6;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(-w * 0.42, 0);
  ctx.lineTo(w * 0.42, 0);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "rgba(8, 12, 20, 0.84)";
  fillRoundRect(ctx, -78, -22, 156, 18, 9);
  ctx.fillStyle = "#7dd3fc";
  ctx.font = "600 9.5px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.fillText(`HORIZON ROLL ${rollDeg}° · PITCH ${pitchDeg}°`, 0, -10);
  ctx.restore();
}

export function drawSpatialReticle(
  ctx: CanvasRenderingContext2D,
  frame: SpatialFrame,
  viewport: GymViewport,
  arHandPinchLock: boolean,
): void {
  const c = frame.controls;
  const arThumb = arHandPinchLock ? (frame.hands[0]?.landmarks[4] ?? null) : null;
  const arIndex = arHandPinchLock ? (frame.hands[0]?.landmarks[8] ?? null) : null;
  const arHandPt =
    arThumb && arIndex
      ? { x: (arThumb.x + arIndex.x) * 0.5, y: (arThumb.y + arIndex.y) * 0.5 }
      : arHandPinchLock
        ? (frame.hands[0]?.indexTip ?? frame.hands[0]?.palmCenter ?? null)
        : null;
  const effectivePtr = arHandPinchLock ? (arHandPt ?? c.pointer) : c.pointer;
  if (!effectivePtr) return;

  const pt = arHandPinchLock
    ? viewport.toPt(effectivePtr.x, effectivePtr.y)
    : { x: effectivePtr.x * viewport.width, y: effectivePtr.y * viewport.height };
  const px = pt.x;
  const py = pt.y;
  const pinching = c.pinchStrength > 0.72 || c.gesture === "pinch-tap";
  // Deadband small open-hand pinchStrength fluctuations (<0.35) so the reticle stays calm while aiming
  const pinchVis = Math.max(0, (c.pinchStrength - 0.35) / 0.65);
  const rad = 14 * (1 - pinchVis * 0.42);

  ctx.save();
  ctx.strokeStyle =
    c.gesture === "grab-pan"
      ? "#38bdf8"
      : c.gesture === "two-hand-scale"
        ? "#c084fc"
        : pinching
          ? "#ffffff"
          : "#34d399";
  ctx.lineWidth = pinching ? 2.6 : 2;
  ctx.beginPath();
  ctx.arc(px, py, rad, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = pinching ? "#34d399" : "#ffffff";
  ctx.beginPath();
  ctx.arc(px, py, pinching ? 3.5 : 2.6, 0, Math.PI * 2);
  ctx.fill();

  // Only draw a dwell/hold charge arc during an actual partial charge (never permanently during normal aiming,
  // and never duplicating `drawGestureConnection`'s arc ring!)
  const dwellProg = c.diagnostics?.armingProgress ?? 0;
  const isChargingHold =
    dwellProg > 0.04 &&
    dwellProg < 0.995 &&
    c.diagnostics?.armingCandidate === null &&
    c.connection?.topology !== "arc" &&
    c.gesture !== "pinch-tap";
  if (isChargingHold) {
    ctx.strokeStyle = "#34d399";
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(px, py, rad + 6, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * dwellProg);
    ctx.stroke();
  }
  ctx.restore();
}
