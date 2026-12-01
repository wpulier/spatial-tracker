import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createObjects6DoFAiState,
  stepObjects6DoFAi,
  type Objects6DoFAiState,
} from "../../../processors/scenarios-multimodal";
import { drawObjectBoxes, fillRoundRect, strokeRoundRect } from "../../helpers";

interface WorkspaceAiState {
  ai: Objects6DoFAiState;
  vlmAnswer: string | null;
}

export const stackWorkspaceAiScenario: GymScenarioPlugin<WorkspaceAiState> = {
  id: "stack-workspace-ai",
  kind: "stacked",
  title: "Workspace Objects, Tags & Scene AI",
  shortTitle: "Workspace AI",
  tagline: "Open-vocab object detection, 6DoF AprilTags, Hand-Object Interaction (HELD/GAZED), OCR & VLM",
  coachingText: "Hold up objects, text, or an AprilTag (or load Demo Clip) — verify HELD/GAZED badges, OCR & Ask AI",
  categories: ["objects", "semantics", "hands"],
  defaultStackId: "workspace-ai",
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  relevantActions: ["aim", "grabThrow"],
  stageTools: ["ask-ai", "objects-prompt"],
  badge: "AR",
  stageLayerOverrides: { objects: true, ocr: true, fiducials: true },
  createState: () => ({
    ai: createObjects6DoFAiState(),
    vlmAnswer: null,
  }),
  step: (state, frame, { vlmAnswer }) => {
    stepObjects6DoFAi(state.ai, frame);
    if (vlmAnswer) state.vlmAnswer = vlmAnswer;
    const st = state.ai;
    return {
      statusLine: `Objects: ${st.objectsCount} · Tags: ${st.fiducialsCount}${st.nearestTagMeters !== null ? ` (${st.nearestTagMeters}m)` : ""} · Held: ${st.heldObjectsCount} · OCR Lines: ${st.ocrLineCount}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h } = viewport;
    const st = state.ai;
    drawObjectBoxes(ctx, frame, viewport);

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(251, 146, 60, 0.35)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 104, 294, 88, 12);
    strokeRoundRect(ctx, 16, h - 104, 294, 88, 12);
    ctx.fillStyle = "#fdba74";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `OBJECTS: ${st.objectsCount} · TAGS: ${st.fiducialsCount}${st.nearestTagMeters !== null ? ` (${st.nearestTagMeters}m)` : ""}`,
      28,
      h - 82,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      `HELD: ${st.heldObjectsCount} · GAZED: ${st.gazedObjectsCount} · OCR LINES: ${st.ocrLineCount}`,
      28,
      h - 62,
    );
    ctx.fillStyle = "#f9a8d4";
    const aiLine = (
      state.vlmAnswer ??
      st.latestVlmCaption ??
      st.latestOcrSample ??
      "Click 'Ask AI' above to describe this frame"
    ).slice(0, 44);
    ctx.fillText(`AI: ${aiLine}`, 28, h - 42);
    ctx.restore();
  },
};
