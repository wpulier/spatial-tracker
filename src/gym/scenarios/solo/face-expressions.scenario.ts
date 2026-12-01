import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  ALL_ARKIT_52_BLENDSHAPES,
  ARKIT_52_BLENDSHAPE_GROUPS,
  type SpatialFace,
} from "../../../protocol";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface ChallengeCard {
  id: string;
  label: string;
  cue: string;
  score: (bs: Record<string, number>) => number;
}

const EXPRESSION_CHALLENGES: readonly ChallengeCard[] = [
  {
    id: "smile",
    label: "Big Smile",
    cue: "Smile wide with both cheeks",
    score: (b) => Math.min(1, ((b.mouthSmileLeft ?? 0) + (b.mouthSmileRight ?? 0)) * 0.85),
  },
  {
    id: "surprise",
    label: "Surprised",
    cue: "Raise brows + open jaw wide",
    score: (b) =>
      Math.min(
        1,
        (Math.max(b.browInnerUp ?? 0, b.browOuterUpLeft ?? 0, b.browOuterUpRight ?? 0) * 0.55 +
          (b.jawOpen ?? 0) * 0.65) *
          1.2,
      ),
  },
  {
    id: "wink-left",
    label: "Left Wink",
    cue: "Close left eye while keeping right open",
    score: (b) => Math.max(0, Math.min(1, ((b.eyeBlinkLeft ?? 0) - (b.eyeBlinkRight ?? 0)) * 1.45)),
  },
  {
    id: "wink-right",
    label: "Right Wink",
    cue: "Close right eye while keeping left open",
    score: (b) => Math.max(0, Math.min(1, ((b.eyeBlinkRight ?? 0) - (b.eyeBlinkLeft ?? 0)) * 1.45)),
  },
  {
    id: "cheek-puff",
    label: "Cheek Puff",
    cue: "Puff both cheeks with air",
    score: (b) => Math.min(1, (b.cheekPuff ?? 0) * 1.65),
  },
  {
    id: "pucker",
    label: "Kiss Pucker",
    cue: "Pucker lips forward",
    score: (b) => Math.min(1, Math.max(b.mouthPucker ?? 0, b.mouthFunnel ?? 0) * 1.4),
  },
  {
    id: "jaw-drop",
    label: "Jaw Drop",
    cue: "Drop jaw open wide",
    score: (b) => Math.min(1, (b.jawOpen ?? 0) * 1.5),
  },
  {
    id: "skeptical",
    label: "Skeptical Brow",
    cue: "Raise one brow higher than the other",
    score: (b) =>
      Math.min(
        1,
        Math.abs((b.browOuterUpLeft ?? 0) - (b.browOuterUpRight ?? 0)) * 2.2 +
          Math.max(b.browOuterUpLeft ?? 0, b.browOuterUpRight ?? 0) * 0.4,
      ),
  },
  {
    id: "frown",
    label: "Frown / Furrow",
    cue: "Pull brows down & frown corners",
    score: (b) =>
      Math.min(
        1,
        ((b.browDownLeft ?? 0) + (b.browDownRight ?? 0)) * 0.55 +
          ((b.mouthFrownLeft ?? 0) + (b.mouthFrownRight ?? 0)) * 0.65,
      ),
  },
  {
    id: "squint",
    label: "Eye Squint",
    cue: "Squint eyes & crinkle cheeks",
    score: (b) =>
      Math.min(
        1,
        ((b.eyeSquintLeft ?? 0) + (b.eyeSquintRight ?? 0) + (b.cheekSquintLeft ?? 0) + (b.cheekSquintRight ?? 0)) *
          0.45,
      ),
  },
];

interface FaceExpressionsState {
  bs: Record<string, number>;
  supportedSet: Set<string> | null;
  expressionSource: SpatialFace["expressionSource"] | null;
  supportedCount: number;
  viseme: string;
  asymmetry: number;
  velocity: number;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  challengeIdx: number;
  matchScore: number;
  holdSec: number;
  streak: number;
  topMuscle: string;
  topVal: number;
}

function resolveSupportedSet(face: SpatialFace | null): Set<string> | null {
  if (!face) return new Set<string>();
  if (face.supportedBlendshapes && face.supportedBlendshapes.length > 0) {
    return new Set(face.supportedBlendshapes);
  }
  if (face.expressionSource === "arkit-52") {
    return new Set(ALL_ARKIT_52_BLENDSHAPES);
  }
  const keys = face.blendshapes ? Object.keys(face.blendshapes) : [];
  if (keys.length >= 40) return new Set(ALL_ARKIT_52_BLENDSHAPES);
  if (keys.length > 0) return new Set(keys);
  return new Set<string>();
}

function shortMuscleName(name: string): string {
  return name
    .replace(/^mouth/, "m·")
    .replace(/^brow/, "br·")
    .replace(/^eye/, "e·")
    .replace(/^cheek/, "ck·")
    .replace(/^nose/, "n·")
    .replace(/^jaw/, "j·")
    .replace(/Left$/, "L")
    .replace(/Right$/, "R");
}

function drawMimicPuppet(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  s: FaceExpressionsState,
): void {
  const b = s.bs;
  const puff = b.cheekPuff ?? 0;
  const jaw = b.jawOpen ?? 0;
  const smileL = b.mouthSmileLeft ?? 0;
  const smileR = b.mouthSmileRight ?? 0;
  const frownL = b.mouthFrownLeft ?? 0;
  const frownR = b.mouthFrownRight ?? 0;
  const pucker = b.mouthPucker ?? 0;
  const funnel = b.mouthFunnel ?? 0;
  const blinkL = b.eyeBlinkLeft ?? 0;
  const blinkR = b.eyeBlinkRight ?? 0;
  const wideL = b.eyeWideLeft ?? 0;
  const wideR = b.eyeWideRight ?? 0;
  const browIn = b.browInnerUp ?? 0;
  const browDownL = b.browDownLeft ?? 0;
  const browDownR = b.browDownRight ?? 0;
  const browOutL = b.browOuterUpLeft ?? 0;
  const browOutR = b.browOuterUpRight ?? 0;
  const lookX = ((b.eyeLookOutRight ?? 0) + (b.eyeLookInLeft ?? 0) - (b.eyeLookOutLeft ?? 0) - (b.eyeLookInRight ?? 0)) * 0.5;
  const lookY = ((b.eyeLookDownLeft ?? 0) + (b.eyeLookDownRight ?? 0) - (b.eyeLookUpLeft ?? 0) - (b.eyeLookUpRight ?? 0)) * 0.5;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((s.rollDeg * Math.PI) / 180);

  // Head silhouette (stretches subtly with jaw drop & cheek puff)
  const rx = r * (0.86 + puff * 0.14);
  const ry = r * (1.02 + jaw * 0.12);
  const grad = ctx.createRadialGradient(-rx * 0.2, -ry * 0.25, r * 0.12, 0, 0, ry * 1.15);
  grad.addColorStop(0, "rgba(56, 189, 248, 0.22)");
  grad.addColorStop(1, "rgba(15, 23, 42, 0.92)");
  ctx.fillStyle = grad;
  ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(0, jaw * r * 0.06, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Cheek puff blush glow
  if (puff > 0.08 || (b.cheekSquintLeft ?? 0) + (b.cheekSquintRight ?? 0) > 0.2) {
    const alpha = Math.min(0.55, puff * 0.55 + ((b.cheekSquintLeft ?? 0) + (b.cheekSquintRight ?? 0)) * 0.15);
    ctx.fillStyle = `rgba(244, 114, 182, ${alpha.toFixed(2)})`;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(side * r * 0.44, r * 0.16, r * (0.16 + puff * 0.1), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Eyebrows (articulated inner + outer)
  const drawBrow = (side: -1 | 1, down: number, outUp: number) => {
    const innerX = side * r * 0.13;
    const outerX = side * r * 0.52;
    const baseY = -r * 0.4;
    const innerY = baseY - browIn * r * 0.18 + down * r * 0.16;
    const outerY = baseY - outUp * r * 0.2 + down * r * 0.06;
    const midY = (innerY + outerY) * 0.5 - r * 0.06;
    ctx.strokeStyle = "#e0f2fe";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(innerX, innerY);
    ctx.quadraticCurveTo((innerX + outerX) * 0.5, midY, outerX, outerY);
    ctx.stroke();
  };
  drawBrow(-1, browDownL, browOutL);
  drawBrow(1, browDownR, browOutR);

  // Eyes (left = -1, right = +1 on mirrored stage)
  const drawEye = (side: -1 | 1, blink: number, wide: number) => {
    const ex = side * r * 0.31;
    const ey = -r * 0.14;
    const ew = r * 0.18;
    const openH = Math.max(2, r * 0.13 * (1 - blink * 0.92) * (1 + wide * 0.35));
    ctx.fillStyle = "#080d18";
    ctx.strokeStyle = blink > 0.6 ? "#a78bfa" : "#38bdf8";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(ex, ey, ew, openH, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (openH > 4.5) {
      const px = ex + lookX * ew * 0.45;
      const py = ey + lookY * openH * 0.45;
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(px, py, Math.min(openH * 0.72, r * 0.075), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(px + 2, py - 2, Math.min(openH * 0.28, 2.6), 0, Math.PI * 2);
      ctx.fill();
    }
  };
  drawEye(-1, blinkL, wideL);
  drawEye(1, blinkR, wideR);

  // Nose bridge + sneer lift
  const sneer = ((b.noseSneerLeft ?? 0) + (b.noseSneerRight ?? 0)) * 0.5;
  ctx.strokeStyle = "rgba(148, 163, 184, 0.7)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.12);
  ctx.lineTo(-r * 0.06, r * (0.14 - sneer * 0.08));
  ctx.lineTo(r * 0.06, r * (0.14 - sneer * 0.08));
  ctx.stroke();

  // Articulated Mouth (driven by smile, frown, jawOpen, pucker, funnel, shift)
  const shiftX = ((b.mouthRight ?? 0) - (b.mouthLeft ?? 0)) * r * 0.16;
  const mouthW = r * (0.36 - pucker * 0.17 - funnel * 0.08 + (smileL + smileR) * 0.08);
  const mouthY = r * 0.42;
  const leftCornerY = mouthY - smileL * r * 0.16 + frownL * r * 0.14;
  const rightCornerY = mouthY - smileR * r * 0.16 + frownR * r * 0.14;
  const openGap = r * (0.04 + jaw * 0.32 + funnel * 0.1);

  ctx.fillStyle = jaw > 0.14 ? "rgba(244, 63, 94, 0.35)" : "rgba(56, 189, 248, 0.15)";
  ctx.strokeStyle = "#34d399";
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(-mouthW + shiftX, leftCornerY);
  ctx.quadraticCurveTo(shiftX, mouthY - openGap * 0.38, mouthW + shiftX, rightCornerY);
  ctx.quadraticCurveTo(shiftX, mouthY + openGap * 1.15, -mouthW + shiftX, leftCornerY);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.restore();
}

export const soloFaceExpressionsScenario: GymScenarioPlugin<FaceExpressionsState> = {
  id: "solo-face-expressions",
  kind: "solo",
  dimensionId: "face:expressions-52",
  title: "52-Blendshape Facial Expressions Studio",
  shortTitle: "52 Expressions",
  tagline: "Live 52-ARKit mimic puppet, full anatomical muscle heatmap (zero-trust N/A locking), mirror challenge & speech visemes",
  coachingText: "Match the active expression challenge on the left and watch all 52 ARKit facial muscles fire live on the right",
  categories: ["face"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "wide-angle-face-gaze",
  relevantActions: [],
  stageTools: ["center-head"],
  stageLayerOverrides: { face: true },
  hideGlobalReticle: true,
  createState: () => ({
    bs: {},
    supportedSet: null,
    expressionSource: null,
    supportedCount: 0,
    viseme: "Rest",
    asymmetry: 0,
    velocity: 0,
    yawDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    challengeIdx: 0,
    matchScore: 0,
    holdSec: 0,
    streak: 0,
    topMuscle: "neutral",
    topVal: 0,
  }),
  step: (state, frame, { dtSec }) => {
    const face = frame.face ?? frame.faces?.[0] ?? null;
    if (face) {
      state.bs = face.blendshapes ?? {};
      const sup = resolveSupportedSet(face);
      state.supportedSet = sup;
      state.expressionSource = face.expressionSource ?? (sup && sup.size >= 40 ? "arkit-52" : null);
      state.supportedCount = sup ? sup.size : 0;
      state.viseme = face.viseme ?? "Rest";
      state.asymmetry = face.asymmetryScore ?? 0;
      state.velocity = face.expressionVelocity ?? 0;
      state.yawDeg = Number(face.yawDeg.toFixed(1));
      state.pitchDeg = Number(face.pitchDeg.toFixed(1));
      state.rollDeg = Number(face.rollDeg.toFixed(1));

      let bestK = "neutral";
      let bestV = 0;
      for (const k of ALL_ARKIT_52_BLENDSHAPES) {
        if (sup && !sup.has(k)) continue;
        const v = state.bs[k] ?? 0;
        if (v > bestV) {
          bestV = v;
          bestK = k;
        }
      }
      state.topMuscle = bestK;
      state.topVal = bestV;

      const card = EXPRESSION_CHALLENGES[state.challengeIdx % EXPRESSION_CHALLENGES.length];
      const sc = state.supportedCount > 0 ? card.score(state.bs) : 0;
      state.matchScore = Number(sc.toFixed(2));
      if (sc >= 0.65) {
        state.holdSec += dtSec;
        if (state.holdSec >= 0.7) {
          state.streak += 1;
          state.challengeIdx = (state.challengeIdx + 1) % EXPRESSION_CHALLENGES.length;
          state.holdSec = 0;
        }
      } else {
        state.holdSec = Math.max(0, state.holdSec - dtSec * 1.5);
      }
    } else {
      state.supportedSet = new Set();
      state.supportedCount = 0;
      state.matchScore = 0;
    }

    const srcLabel =
      state.supportedCount >= 50
        ? "52/52 ARKit Native"
        : state.supportedCount > 0
          ? `${state.supportedCount}/52 Proxy (Zero-Trust Locked)`
          : "0/52 Unsupported by active model";

    return {
      statusLine: `${srcLabel} · Viseme [${state.viseme}] · Streak ${state.streak} · Peak ${state.topMuscle} (${Math.round(state.topVal * 100)}%)`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, _frame, { width: w, height: h }) => {
    const leftW = Math.min(300, Math.max(220, w * 0.34));
    const rightX = leftW + 14;
    const rightW = Math.max(180, w - rightX - 16);

    // 1. LEFT PANEL: Live 52-ARKit Mimic Puppet + Mirror Challenge Card
    ctx.save();
    ctx.fillStyle = "rgba(9, 13, 24, 0.84)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.22)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 14, 46, leftW - 14, h - 62, 14);
    strokeRoundRect(ctx, 14, 46, leftW - 14, h - 62, 14);

    // Fidelity badge
    const isNative = state.supportedCount >= 50;
    const isProxy = state.supportedCount > 0 && state.supportedCount < 50;
    ctx.fillStyle = isNative
      ? "rgba(16, 185, 129, 0.18)"
      : isProxy
        ? "rgba(245, 158, 11, 0.18)"
        : "rgba(244, 63, 94, 0.18)";
    fillRoundRect(ctx, 24, 56, leftW - 34, 22, 7);
    ctx.fillStyle = isNative ? "#6ee7b7" : isProxy ? "#fde68a" : "#fda4af";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(
      isNative
        ? "● 52/52 ARKIT NATIVE"
        : isProxy
          ? `▲ ${state.supportedCount}/52 GEOMETRY PROXY (OTHERS N/A)`
          : "✕ NO BLENDSHAPES — SWITCH TO MEDIAPIPE",
      32,
      70,
    );

    // Vector Mimic Puppet
    const puppetR = Math.min(72, (leftW - 44) * 0.32, (h - 230) * 0.42);
    const puppetCx = 14 + (leftW - 14) * 0.5;
    const puppetCy = 96 + puppetR * 1.15;
    drawMimicPuppet(ctx, puppetCx, puppetCy, Math.max(36, puppetR), state);

    // Mirror Match Challenge Card
    const card = EXPRESSION_CHALLENGES[state.challengeIdx % EXPRESSION_CHALLENGES.length];
    const cardY = Math.max(puppetCy + puppetR + 18, h - 156);
    ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
    ctx.strokeStyle = state.matchScore >= 0.65 ? "#34d399" : "rgba(255,255,255,0.1)";
    fillRoundRect(ctx, 24, cardY, leftW - 34, 72, 10);
    strokeRoundRect(ctx, 24, cardY, leftW - 34, 72, 10);

    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 11px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(`Match: ${card.label}`, 34, cardY + 20);
    ctx.fillStyle = "#34d399";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.textAlign = "right";
    ctx.fillText(`STREAK ${state.streak}`, leftW - 18, cardY + 20);
    ctx.textAlign = "left";
    ctx.fillStyle = "#94a3b8";
    ctx.font = "9.5px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(card.cue, 34, cardY + 36);

    // Progress bar
    const barW = leftW - 54;
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    fillRoundRect(ctx, 34, cardY + 46, barW, 8, 4);
    ctx.fillStyle = state.matchScore >= 0.65 ? "#34d399" : "#38bdf8";
    fillRoundRect(ctx, 34, cardY + 46, barW * Math.min(1, state.matchScore), 8, 4);
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(`${Math.round(state.matchScore * 100)}% match`, 34, cardY + 65);

    // Bottom Speech Viseme + Asymmetry + Velocity strip
    const stripY = h - 74;
    const cellW = (leftW - 42) / 3;
    const stats = [
      { label: "VISEME", val: state.viseme, color: "#38bdf8" },
      { label: "ASYMM", val: `${Math.round(state.asymmetry * 100)}%`, color: "#f472b6" },
      { label: "VEL/s", val: state.velocity.toFixed(1), color: "#fbbf24" },
    ];
    stats.forEach((st, i) => {
      const sx = 24 + i * (cellW + 4);
      ctx.fillStyle = "rgba(255,255,255,0.04)";
      fillRoundRect(ctx, sx, stripY, cellW, 44, 8);
      ctx.fillStyle = "#64748b";
      ctx.font = "600 8.5px ui-monospace, monospace";
      ctx.fillText(st.label, sx + 7, stripY + 14);
      ctx.fillStyle = st.color;
      ctx.font = "700 12px ui-monospace, monospace";
      ctx.fillText(st.val, sx + 7, stripY + 34);
    });
    ctx.restore();

    // 2. RIGHT PANEL: ALL 52 ARKit Blendshapes Anatomical Heatmap (Zero-Trust N/A Dimming!)
    ctx.save();
    ctx.fillStyle = "rgba(9, 13, 24, 0.84)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, rightX, 46, rightW, h - 62, 14);
    strokeRoundRect(ctx, rightX, 46, rightW, h - 62, 14);

    // Lay out all 52 muscles across 4 clean columns so every single muscle is readable with zero scroll!
    const cols = rightW >= 460 ? 4 : rightW >= 320 ? 3 : 2;
    const padX = 12;
    const colGap = 8;
    const colW = (rightW - padX * 2 - colGap * (cols - 1)) / cols;
    const flatEntries: Array<{ groupTitle: string; groupColor: string; key: string }> = [];
    for (const grp of ARKIT_52_BLENDSHAPE_GROUPS) {
      for (const key of grp.keys) {
        flatEntries.push({ groupTitle: grp.label, groupColor: grp.accent, key });
      }
    }
    const perCol = Math.ceil(flatEntries.length / cols);
    const availH = h - 88;
    const rowH = Math.max(15, Math.min(24, availH / perCol));

    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillStyle = "#cbd5e1";
    ctx.fillText(
      `ALL 52 ARKIT FACIAL MUSCLES (${state.supportedCount}/52 LIVE · UNSUPPORTED LOCKED AS N/A)`,
      rightX + padX,
      63,
    );

    flatEntries.forEach((entry, idx) => {
      const col = Math.floor(idx / perCol);
      const row = idx % perCol;
      const x = rightX + padX + col * (colW + colGap);
      const y = 72 + row * rowH;
      const supported = state.supportedSet ? state.supportedSet.has(entry.key) : false;
      const val = supported ? Math.max(0, Math.min(1, state.bs[entry.key] ?? 0)) : 0;

      // Label
      ctx.font = "500 8.5px ui-monospace, monospace";
      ctx.fillStyle = supported ? (val > 0.35 ? "#ffffff" : "#94a3b8") : "rgba(148,163,184,0.32)";
      ctx.fillText(shortMuscleName(entry.key), x, y + 9);

      const barX = x + Math.min(54, colW * 0.44);
      const barLen = Math.max(24, colW - (barX - x) - 24);
      if (supported) {
        ctx.fillStyle = "rgba(255,255,255,0.07)";
        fillRoundRect(ctx, barX, y + 3, barLen, Math.max(5, rowH - 10), 2.5);
        ctx.fillStyle = entry.groupColor;
        fillRoundRect(ctx, barX, y + 3, barLen * Math.max(0.02, val), Math.max(5, rowH - 10), 2.5);
        ctx.fillStyle = val > 0.45 ? "#f8fafc" : "#64748b";
        ctx.font = "600 8px ui-monospace, monospace";
        ctx.fillText(`${Math.round(val * 100)}`, barX + barLen + 3, y + 9);
      } else {
        // Zero-trust honest N/A lock — NEVER renders fake 0.00 live bar!
        ctx.fillStyle = "rgba(255,255,255,0.03)";
        fillRoundRect(ctx, barX, y + 3, barLen, Math.max(5, rowH - 10), 2.5);
        ctx.fillStyle = "rgba(148,163,184,0.38)";
        ctx.font = "600 7.5px ui-monospace, monospace";
        ctx.fillText("N/A", barX + barLen + 3, y + 9);
      }
    });
    ctx.restore();
  },
};
