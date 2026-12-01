import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface GroundingGymState {
  queriesRun: number;
  lastPrompt: string;
  lastHits: number;
  lastLatencyMs: number | null;
}

export const soloGroundingScenario: GymScenarioPlugin<GroundingGymState> = {
  id: "solo-grounding",
  kind: "solo",
  title: "Spatial Scavenger — Visual Grounding & Pointing",
  shortTitle: "Grounding",
  tagline: "Type natural phrases like 'point to my phone' or 'count the pillows' to locate exact pixels",
  coachingText: "Type any phrase in the Ground bar above and press Locate — watch Molmo/Qwen/Florence drop exact pins",
  categories: ["grounding"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  stageTools: ["grounding-prompt"],
  badge: "AI",
  stageLayerOverrides: { grounding: true },
  createState: () => ({
    queriesRun: 0,
    lastPrompt: "",
    lastHits: 0,
    lastLatencyMs: null,
  }),
  step: (state, frame) => {
    const gr = frame.grounding;
    if (gr) {
      const hits = gr.points.length + gr.boxes.length;
      if (gr.prompt && (gr.prompt !== state.lastPrompt || hits !== state.lastHits)) {
        state.lastPrompt = gr.prompt;
        state.lastHits = hits;
        state.queriesRun += 1;
      }
      if (typeof gr.latencyMs === "number") state.lastLatencyMs = gr.latencyMs;
    }
    return {
      statusLine: gr
        ? `"${gr.prompt}" → ${gr.points.length} pts · ${gr.boxes.length} boxes${gr.latencyMs ? ` (${Math.round(gr.latencyMs)}ms)` : ""}`
        : "Type a phrase above and press Locate to pinpoint objects in the frame",
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h } = viewport;
    const gr = frame.grounding;
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.4)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 94, 344, 78, 12);
    strokeRoundRect(ctx, 16, h - 94, 344, 78, 12);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `GROUNDING · POINTS: ${gr?.points.length ?? 0} · BOXES: ${gr?.boxes.length ?? 0}${state.lastLatencyMs ? ` · ${Math.round(state.lastLatencyMs)}ms` : ""}`,
      28,
      h - 72,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      (gr?.prompt ? `PROMPT: "${gr.prompt}"` : "Enter a phrase in the Ground bar above").slice(0, 48),
      28,
      h - 50,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(
      (gr?.answer || "Try: 'point to my phone', 'my hand', or 'lamp'").slice(0, 48),
      28,
      h - 30,
    );
    ctx.restore();
  },
};
