import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface DecisionPrompt {
  readonly id: string;
  readonly question: string;
  readonly detail: string;
}

const PROMPTS: readonly DecisionPrompt[] = [
  { id: "p1", question: "Approve hands-free action?", detail: "Nod YES to confirm · Shake head NO to dismiss" },
  { id: "p2", question: "Save calibration snapshot?", detail: "Uses live head-nod confirm & head-shake cancel" },
  { id: "p3", question: "Keep microphone muted?", detail: "Natural head motion works without lifting a hand" },
  { id: "p4", question: "Advance to next checklist item?", detail: "Nod YES to approve · Shake NO to skip" },
  { id: "p5", question: "Enable dark-room low-light mode?", detail: "Clean binary confirmation loop with cooldown" },
];

interface AffectYesNoState {
  index: number;
  approved: number;
  dismissed: number;
  lastNodSeq: number;
  lastShakeSeq: number;
  lastTapSeq: number;
  lastDismissSeq: number;
  lastDecision: "yes" | "no" | null;
  flashUntilMs: number;
  yawDeg: number;
  pitchDeg: number;
}

export const soloAffectYesNoScenario: GymScenarioPlugin<AffectYesNoState> = {
  id: "solo-affect-yesno",
  kind: "solo",
  dimensionId: "affect:yes-no",
  title: "Yes / No Head Prompts (Approve & Dismiss)",
  shortTitle: "Yes / No Prompts",
  tagline:
    "Hands-free confirmation card stack: nod YES to approve prompts, shake head NO to dismiss",
  coachingText:
    "Nod your head YES to approve the prompt card, or shake your head NO to dismiss it — completely hands-free",
  categories: ["affect", "face"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "wide-angle-face-gaze",
  relevantActions: ["select", "close"],
  soloActionBindings: {
    select: { enabled: true, primitiveId: "nod-confirm" },
    close: { enabled: true, primitiveId: "shake-cancel" },
  },
  badge: "BIO",
  stageLayerOverrides: { face: true },
  createState: () => ({
    index: 0,
    approved: 0,
    dismissed: 0,
    lastNodSeq: 0,
    lastShakeSeq: 0,
    lastTapSeq: 0,
    lastDismissSeq: 0,
    lastDecision: null,
    flashUntilMs: 0,
    yawDeg: 0,
    pitchDeg: 0,
  }),
  step: (state, frame, { nowMs }) => {
    const af = frame.affect;
    const face = frame.face ?? frame.faces?.[0] ?? null;
    if (face) {
      state.yawDeg = Number(face.yawDeg.toFixed(1));
      state.pitchDeg = Number(face.pitchDeg.toFixed(1));
    }

    const nodEdge = af != null && af.nodSeq > state.lastNodSeq;
    const shakeEdge = af != null && af.shakeSeq > state.lastShakeSeq;
    const tapEdge = frame.controls.primaryTapSeq > state.lastTapSeq;
    const dismissEdge = frame.controls.dismissSeq > state.lastDismissSeq;

    if (af) {
      state.lastNodSeq = af.nodSeq;
      state.lastShakeSeq = af.shakeSeq;
    }
    state.lastTapSeq = frame.controls.primaryTapSeq;
    state.lastDismissSeq = frame.controls.dismissSeq;

    if (nodEdge || tapEdge) {
      state.approved += 1;
      state.index = (state.index + 1) % PROMPTS.length;
      state.lastDecision = "yes";
      state.flashUntilMs = nowMs + 1000;
    } else if (shakeEdge || dismissEdge) {
      state.dismissed += 1;
      state.index = (state.index + 1) % PROMPTS.length;
      state.lastDecision = "no";
      state.flashUntilMs = nowMs + 1000;
    }

    return {
      statusLine: `Approved ${state.approved} · Dismissed ${state.dismissed} · Pitch ${state.pitchDeg}° · Yaw ${state.yawDeg}°`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, _frame, { width: w, height: h }) => {
    const now = performance.now();
    const prompt = PROMPTS[state.index % PROMPTS.length];
    const flashing = state.flashUntilMs > now;
    const cardW = Math.min(390, w - 48);
    const cardH = 166;
    const cardX = (w - cardW) * 0.5;
    const cardY = (h - cardH) * 0.46;

    ctx.save();
    // Main decision card
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = flashing
      ? state.lastDecision === "yes"
        ? "#34d399"
        : "#fb7185"
      : "rgba(255, 255, 255, 0.16)";
    ctx.lineWidth = flashing ? 2.4 : 1.3;
    fillRoundRect(ctx, cardX, cardY, cardW, cardH, 20);
    strokeRoundRect(ctx, cardX, cardY, cardW, cardH, 20);

    ctx.textAlign = "center";
    ctx.fillStyle = flashing
      ? state.lastDecision === "yes"
        ? "#6ee7b7"
        : "#fda4af"
      : "#94a3b8";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      flashing
        ? state.lastDecision === "yes"
          ? "✓ APPROVED (NOD YES)"
          : "✕ DISMISSED (SHAKE NO)"
        : `PROMPT ${state.index + 1} OF ${PROMPTS.length}`,
      w * 0.5,
      cardY + 30,
    );

    ctx.fillStyle = "#f8fafc";
    ctx.font = "600 17px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(prompt.question, w * 0.5, cardY + 66);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "11.5px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(prompt.detail, w * 0.5, cardY + 92);

    // Side-by-side YES / NO cue pills
    const pillW = (cardW - 44) * 0.5;
    const pillY = cardY + cardH - 52;
    const leftX = cardX + 16;
    const rightX = cardX + cardW - 16 - pillW;

    // NO pill
    const noGlow = flashing && state.lastDecision === "no";
    ctx.fillStyle = noGlow ? "rgba(244, 63, 94, 0.28)" : "rgba(255, 255, 255, 0.05)";
    ctx.strokeStyle = noGlow ? "#fb7185" : "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1.2;
    fillRoundRect(ctx, leftX, pillY, pillW, 34, 10);
    strokeRoundRect(ctx, leftX, pillY, pillW, 34, 10);
    ctx.fillStyle = noGlow ? "#fecdd3" : "#cbd5e1";
    ctx.font = "600 11px ui-monospace, monospace";
    ctx.fillText(`✕ SHAKE NO (${state.dismissed})`, leftX + pillW * 0.5, pillY + 21);

    // YES pill
    const yesGlow = flashing && state.lastDecision === "yes";
    ctx.fillStyle = yesGlow ? "rgba(52, 211, 153, 0.28)" : "rgba(255, 255, 255, 0.05)";
    ctx.strokeStyle = yesGlow ? "#34d399" : "rgba(255, 255, 255, 0.12)";
    fillRoundRect(ctx, rightX, pillY, pillW, 34, 10);
    strokeRoundRect(ctx, rightX, pillY, pillW, 34, 10);
    ctx.fillStyle = yesGlow ? "#d1fae5" : "#cbd5e1";
    ctx.fillText(`✓ NOD YES (${state.approved})`, rightX + pillW * 0.5, pillY + 21);

    // Bottom compact pitch/yaw readout
    const pillInfoW = 250;
    const pillInfoX = (w - pillInfoW) * 0.5;
    ctx.fillStyle = "rgba(8, 12, 20, 0.82)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    fillRoundRect(ctx, pillInfoX, h - 42, pillInfoW, 24, 12);
    strokeRoundRect(ctx, pillInfoX, h - 42, pillInfoW, 24, 12);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(`PITCH ${state.pitchDeg}° · YAW ${state.yawDeg}°`, w * 0.5, h - 26);

    ctx.textAlign = "left";
    ctx.restore();
  },
};
