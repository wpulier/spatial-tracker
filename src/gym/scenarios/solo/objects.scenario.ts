import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createObjects6DoFAiState,
  stepObjects6DoFAi,
  type Objects6DoFAiState,
} from "../../../processors/scenarios-multimodal";
import { drawObjectBoxes, fillRoundRect, strokeRoundRect } from "../../helpers";

interface SoloObjectsState extends Objects6DoFAiState {
  activeModelId: string | null;
  appliedPrompts: string[];
  promptIgnored: boolean;
  lastError: string | null;
}

export const soloObjectsScenario: GymScenarioPlugin<SoloObjectsState> = {
  id: "solo-objects",
  kind: "solo",
  title: "Objects, Custom Prompts & 6DoF Tags",
  shortTitle: "Objects & Tags",
  tagline: "Live object detection, open-vocab custom prompts, and millimeter 6DoF AprilTag pose",
  coachingText: "Hold up everyday objects (YOLO26 / YOLOE-26) or a printed AprilTag — compare detectors above",
  categories: ["objects"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  stageTools: ["objects-prompt"],
  badge: "AR",
  stageLayerOverrides: { objects: true, fiducials: true },
  createState: () => ({
    ...createObjects6DoFAiState(),
    activeModelId: null,
    appliedPrompts: [],
    promptIgnored: false,
    lastError: null,
  }),
  step: (state, frame) => {
    stepObjects6DoFAi(state, frame);
    const rs = frame.routingStatus?.objects;
    state.activeModelId = rs?.actualModelId ?? frame.activeEngines.objects ?? rs?.requestedModelId ?? null;
    const rawPrompts = rs?.appliedParams?.openVocabPrompts;
    state.appliedPrompts = Array.isArray(rawPrompts) ? rawPrompts.map(String) : [];
    state.promptIgnored = Boolean(rs?.ignoredParams?.includes("openVocabPrompts"));
    state.lastError = rs?.lastError ?? null;

    const isOpenVocab =
      state.activeModelId === "backend:yoloe-26" || state.activeModelId === "backend:yoloe-26m";
    const modelHint =
      state.activeModelId === "backend:apriltag-aruco"
        ? "AprilTag 6DoF (printed tags only)"
        : isOpenVocab
          ? state.appliedPrompts.length > 0
            ? `Prompts: ${state.appliedPrompts.slice(0, 4).join(", ")}`
            : "YOLOE-26 Open-Vocab"
          : state.activeModelId === "backend:yolo26"
            ? "YOLO26 80-class COCO"
            : "";

    return {
      statusLine: `Objects: ${state.objectsCount} · Tags: ${state.fiducialsCount}${state.nearestTagMeters !== null ? ` (${state.nearestTagMeters}m)` : ""}${state.uniqueLabels.length > 0 ? ` · ${state.uniqueLabels.slice(-4).join(", ")}` : modelHint ? ` · ${modelHint}` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, frame, viewport) => {
    const { height: h } = viewport;
    drawObjectBoxes(ctx, frame, viewport);

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = st.lastError
      ? "rgba(244, 63, 94, 0.45)"
      : "rgba(251, 146, 60, 0.35)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 98, 326, 82, 12);
    strokeRoundRect(ctx, 16, h - 98, 326, 82, 12);
    ctx.fillStyle = "#fdba74";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `OBJECTS: ${st.objectsCount} · 6DOF TAGS: ${st.fiducialsCount}${st.nearestTagMeters !== null ? ` (${st.nearestTagMeters}m)` : ""}`,
      28,
      h - 76,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    const labelsLine =
      st.uniqueLabels.slice(-4).join(" · ") ||
      (st.activeModelId === "backend:apriltag-aruco"
        ? "Printed AprilTag / ArUco markers only"
        : "Waiting for objects in frame…");
    ctx.fillText(labelsLine.slice(0, 48), 28, h - 54);

    if (st.lastError) {
      ctx.fillStyle = "#fda4af";
      ctx.fillText(`ERR: ${st.lastError.slice(0, 44)}`, 28, h - 34);
    } else if (st.activeModelId === "backend:apriltag-aruco") {
      ctx.fillStyle = "#fcd34d";
      ctx.fillText("Switch to YOLOE-26 or YOLO26 above for phones", 28, h - 34);
    } else if (
      st.activeModelId === "backend:yoloe-26" ||
      st.activeModelId === "backend:yoloe-26m"
    ) {
      ctx.fillStyle = "#6ee7b7";
      const pLine =
        st.appliedPrompts.length > 0
          ? `PROMPTS ✓ ${st.appliedPrompts.join(", ")}`
          : "Edit labels above & click Apply";
      ctx.fillText(pLine.slice(0, 48), 28, h - 34);
    } else {
      ctx.fillStyle = "#94a3b8";
      ctx.fillText("80-class COCO (phone, person, cup, laptop…)", 28, h - 34);
    }
    ctx.restore();
  },
};
