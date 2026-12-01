import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { drawPoseSkeletons, fillRoundRect, strokeRoundRect } from "../../helpers";

interface PuppetTheatreState {
  smile: number;
  jaw: number;
  blinkL: number;
  blinkR: number;
  brow: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  activeChords: string[];
  handCount: number;
  poseActive: boolean;
  viseme: string;
}

export const stackPuppetTheatreScenario: GymScenarioPlugin<PuppetTheatreState> = {
  id: "stack-puppet-theatre",
  kind: "stacked",
  title: "Full-Body + 52-Face + 5-Finger Puppet Theatre",
  shortTitle: "Puppet Theatre",
  tagline: "Fuse 52-blendshape facial expressions, 5-finger hand chords & full-body mocap into one live reactive digital puppet",
  coachingText: "Smile, blink, talk, wave both hands, and lean your shoulders — all 3 perception domains drive the stage puppet simultaneously",
  categories: ["face", "hands", "pose"],
  defaultStackId: "puppet-theatre",
  defaultBackdrop: "canvas-pip",
  recommendedClip: "full-body-feet-mocap",
  badge: "3-WAY",
  hideGlobalReticle: true,
  stageLayerOverrides: { face: true, hands: true, pose: true },
  createState: () => ({
    smile: 0,
    jaw: 0,
    blinkL: 0,
    blinkR: 0,
    brow: 0,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    activeChords: [],
    handCount: 0,
    poseActive: false,
    viseme: "Rest",
  }),
  step: (state, frame) => {
    const f = frame.face;
    const bs = f?.blendshapes ?? {};
    state.smile = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
    state.jaw = bs.jawOpen ?? 0;
    state.blinkL = bs.eyeBlinkLeft ?? 0;
    state.blinkR = bs.eyeBlinkRight ?? 0;
    state.brow = ((bs.browOuterUpLeft ?? 0) + (bs.browOuterUpRight ?? 0) + (bs.browInnerUp ?? 0)) / 3;
    state.headYaw = f?.yawDeg ?? 0;
    state.headPitch = f?.pitchDeg ?? 0;
    state.headRoll = f?.rollDeg ?? 0;
    state.viseme = f?.viseme ?? "Rest";
    state.handCount = frame.hands.length;
    state.poseActive = Boolean(frame.pose && frame.pose.landmarks.length >= 17);

    const chords: string[] = [];
    for (const h of frame.hands) {
      if (h.pinchDistances) {
        if (h.pinchDistances.index < 0.36) chords.push(`${h.handedness[0]}:IDX`);
        if (h.pinchDistances.middle < 0.36) chords.push(`${h.handedness[0]}:MID`);
        if (h.pinchDistances.ring < 0.36) chords.push(`${h.handedness[0]}:RNG`);
        if (h.pinchDistances.pinky < 0.36) chords.push(`${h.handedness[0]}:PNK`);
      }
    }
    state.activeChords = chords;

    return {
      statusLine: `Face ${f ? "✓" : "—"} (Viseme ${state.viseme} · Smile ${Math.round(state.smile * 100)}%) · ${state.handCount} Hands${chords.length ? ` [${chords.join(" ")}]` : ""} · Body ${state.poseActive ? "✓" : "—"}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;

    // Draw subtle body skeleton behind puppet
    if (frame.pose) {
      drawPoseSkeletons(ctx, frame, viewport);
    }

    ctx.save();
    // Center expressive live avatar puppet (head + eyes + brows + mouth + articulated hands!)
    const cx = w * 0.5 + (state.headYaw / 45) * 42;
    const cy = h * 0.42 + (state.headPitch / 35) * 28;
    ctx.translate(cx, cy);
    ctx.rotate((state.headRoll * Math.PI) / 180);

    // Glow halo when any chord is active
    if (state.activeChords.length > 0) {
      const glow = ctx.createRadialGradient(0, 0, 30, 0, 0, 124);
      glow.addColorStop(0, "rgba(52, 211, 153, 0.36)");
      glow.addColorStop(1, "rgba(52, 211, 153, 0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 124, 0, Math.PI * 2);
      ctx.fill();
    }

    // Head shell
    ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(0, 0, 68, 80, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Brows
    const browLift = state.brow * 14;
    ctx.strokeStyle = "#7dd3fc";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-40, -30 - browLift);
    ctx.quadraticCurveTo(-24, -38 - browLift, -10, -30 - browLift * 0.6);
    ctx.moveTo(10, -30 - browLift * 0.6);
    ctx.quadraticCurveTo(24, -38 - browLift, 40, -30 - browLift);
    ctx.stroke();

    // Eyes (blink-driven)
    const drawEye = (ex: number, blink: number) => {
      const openH = Math.max(2, 12 * (1 - blink));
      ctx.fillStyle = "#e0f2fe";
      ctx.beginPath();
      ctx.ellipse(ex, -10, 13, openH, 0, 0, Math.PI * 2);
      ctx.fill();
      if (openH > 4) {
        ctx.fillStyle = "#0284c7";
        ctx.beginPath();
        ctx.arc(ex + (state.headYaw / 45) * 4, -10, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    drawEye(-25, state.blinkL);
    drawEye(25, state.blinkR);

    // Mouth (smile + jaw open)
    const mw = 24 + state.smile * 20;
    const mh = 4 + state.jaw * 26;
    const curve = state.smile * 16;
    ctx.fillStyle = "#f43f5e";
    ctx.strokeStyle = "#fda4af";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(-mw, 30 - curve * 0.4);
    ctx.quadraticCurveTo(0, 30 + curve + mh, mw, 30 - curve * 0.4);
    ctx.quadraticCurveTo(0, 30 + curve * 0.3 - mh * 0.25, -mw, 30 - curve * 0.4);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Left/Right hand puppet mitts following real hand positions with 5-finger curl rays
    ctx.save();
    for (const hand of frame.hands) {
      const pt = viewport.toPt(hand.palmCenter.x, hand.palmCenter.y);
      ctx.fillStyle = hand.handedness === "Left" ? "rgba(52, 211, 153, 0.28)" : "rgba(192, 132, 252, 0.28)";
      ctx.strokeStyle = hand.handedness === "Left" ? "#34d399" : "#c084fc";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 24, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      const curls = hand.fingerCurls;
      const vals = curls ? [curls.thumb, curls.index, curls.middle, curls.ring, curls.pinky] : [0, 0, 0, 0, 0];
      vals.forEach((c, fi) => {
        const ang = -Math.PI * 0.85 + (fi / 4) * Math.PI * 0.7;
        const len = 14 + (1 - c) * 24;
        ctx.beginPath();
        ctx.moveTo(pt.x + Math.cos(ang) * 20, pt.y + Math.sin(ang) * 20);
        ctx.lineTo(pt.x + Math.cos(ang) * (20 + len), pt.y + Math.sin(ang) * (20 + len));
        ctx.stroke();
      });
    }

    // Bottom HUD
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.4)";
    fillRoundRect(ctx, 16, h - 78, 326, 62, 12);
    strokeRoundRect(ctx, 16, h - 78, 326, 62, 12);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `PUPPET THEATRE · VISEME ${state.viseme} · ${state.handCount} HANDS · ${state.poseActive ? "BODY LIVE" : "BODY STANDBY"}`,
      26,
      h - 56,
    );
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(
      state.activeChords.length ? `CHORD SPARKS: ${state.activeChords.join(" · ")}` : "Pinch thumb + any finger to trigger puppet chord glow",
      26,
      h - 34,
    );
    ctx.restore();
  },
};
