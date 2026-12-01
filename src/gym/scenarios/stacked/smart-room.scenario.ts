import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createMattingCutoutState,
  createMultiPersonLockState,
  stepMattingCutout,
  stepMultiPersonLock,
  type MattingCutoutState,
  type MultiPersonLockState,
} from "../../../processors/scenarios-multimodal";
import { drawPoseSkeletons, drawSubjectBoxes, fillRoundRect, strokeRoundRect } from "../../helpers";

interface SmartRoomState {
  people: MultiPersonLockState;
  matting: MattingCutoutState;
  vadActive: boolean;
  rmsDb: number;
}

export const stackSmartRoomScenario: GymScenarioPlugin<SmartRoomState> = {
  id: "stack-smart-room",
  kind: "stacked",
  title: "Multi-Person Smart Room (People · Cutout · Voice)",
  shortTitle: "Smart Room",
  tagline: "Tracks 2–8 people simultaneously with anti-hijack operator lock, cutout mask & active speaker",
  coachingText: "Test multiple people in view — click any person pill to lock Primary Operator and enable Mic VAD",
  categories: ["subjects", "segmentation", "pose", "hands", "face", "audio"],
  defaultStackId: "multi-person-room",
  defaultBackdrop: "ar-camera",
  recommendedClip: "multi-person-crossing",
  relevantActions: ["aim", "select"],
  stageTools: ["operator-pin", "mic-vad"],
  badge: "AR",
  stageLayerOverrides: { subjects: true, segmentation: true, pose: true },
  createState: () => ({
    people: createMultiPersonLockState(),
    matting: createMattingCutoutState(),
    vadActive: false,
    rmsDb: -90,
  }),
  step: (state, frame) => {
    stepMultiPersonLock(state.people, frame);
    stepMattingCutout(state.matting, frame);
    state.vadActive = Boolean(frame.audio?.vadActive);
    state.rmsDb = frame.audio ? Number(frame.audio.rmsDb.toFixed(1)) : -90;
    return {
      statusLine: `People: ${state.people.subjectsCount} · Primary: ${state.people.primaryTrackId ?? "None"} (${state.people.lockStabilityPct}%) · Cutout IoU ${state.matting.maskTemporalIou}% · ${state.vadActive ? "Speaking ●" : "Quiet"}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h } = viewport;
    drawPoseSkeletons(ctx, frame, viewport);
    drawSubjectBoxes(ctx, frame, viewport);

    const p = state.people;
    const m = state.matting;
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(52, 211, 153, 0.32)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 104, 290, 88, 12);
    strokeRoundRect(ctx, 16, h - 104, 290, 88, 12);
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(`SMART ROOM · ${p.subjectsCount} PEOPLE · LOCK ${p.lockStabilityPct}%`, 28, h - 82);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      `PRIMARY ${p.primaryTrackId ?? "—"} · HIJACKS BLOCKED ${p.bystanderWavesBlocked}`,
      28,
      h - 62,
    );
    ctx.fillStyle = state.vadActive ? "#bef264" : "#f0abfc";
    ctx.fillText(
      `CUTOUT IoU ${m.maskTemporalIou}% · MIC ${state.rmsDb}dB ${state.vadActive ? "● VOICE" : ""}`,
      28,
      h - 42,
    );
    ctx.restore();
  },
};
