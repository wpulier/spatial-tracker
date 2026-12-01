import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createMultiPersonLockState,
  stepMultiPersonLock,
  type MultiPersonLockState,
} from "../../../processors/scenarios-multimodal";
import { drawSubjectBoxes, fillRoundRect, strokeRoundRect } from "../../helpers";

export const soloSubjectsScenario: GymScenarioPlugin<MultiPersonLockState> = {
  id: "solo-subjects",
  kind: "solo",
  title: "Multi-Person Lock & Anti-Hijack",
  shortTitle: "People Lock",
  tagline: "Persistent person IDs & Primary Operator lock — rejects bystander wave hijacks",
  coachingText: "Have 2+ people in view (or load Demo Clip) — click a person pill below to pin Primary Operator",
  categories: ["subjects"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "multi-person-crossing",
  stageTools: ["operator-pin"],
  badge: "AR",
  stageLayerOverrides: { subjects: true },
  createState: () => createMultiPersonLockState(),
  step: (state, frame) => {
    stepMultiPersonLock(state, frame);
    return {
      statusLine: `People: ${state.subjectsCount} (Peak ${state.peakSubjectsCount}) · Primary: ${state.primaryTrackId ?? "None"} · ID Switches: ${state.idSwitches} · Hijacks Blocked: ${state.bystanderWavesBlocked} · Lock ${state.lockStabilityPct}%`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, frame, viewport) => {
    const { height: h } = viewport;
    drawSubjectBoxes(ctx, frame, viewport);

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle = "rgba(52, 211, 153, 0.3)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 98, 256, 82, 12);
    strokeRoundRect(ctx, 16, h - 98, 256, 82, 12);
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(`MULTI-PERSON LOCK · ${st.subjectsCount} IN VIEW`, 28, h - 76);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      `PRIMARY: ${st.primaryTrackId ?? "WAITING"} · STABILITY ${st.lockStabilityPct}%`,
      28,
      h - 56,
    );
    ctx.fillStyle = st.idSwitches === 0 ? "#34d399" : "#fb7185";
    ctx.fillText(
      `ID SWITCHES: ${st.idSwitches} · HIJACKS BLOCKED: ${st.bystanderWavesBlocked}`,
      28,
      h - 36,
    );
    ctx.restore();
  },
};
