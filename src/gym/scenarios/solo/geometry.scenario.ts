import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createRoomGeometryFlowState,
  stepRoomGeometryFlow,
  type RoomGeometryFlowState,
} from "../../../processors/scenarios-multimodal";
import { drawHorizonOverlay, fillRoundRect, strokeRoundRect } from "../../helpers";

export const soloGeometryScenario: GymScenarioPlugin<RoomGeometryFlowState> = {
  id: "solo-geometry",
  kind: "solo",
  title: "Room Lines & Gravity Horizon",
  shortTitle: "Room Lines",
  tagline: "Sharp desk/wall wireframes, ELSED line stability & live GeoCalib roll/pitch horizon",
  coachingText: "Pan across desks & walls — verify ELSED/Hough line stability & GeoCalib horizon roll/pitch",
  categories: ["geometry"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "room-geometry",
  badge: "AR",
  stageLayerOverrides: { edges: true, lines: true, horizon3d: true },
  createState: () => createRoomGeometryFlowState(),
  step: (state, frame) => {
    stepRoomGeometryFlow(state, frame);
    return {
      statusLine: `Lines: ${state.linesCount} (Stability ${state.lineStabilityPct}%) · Roll ${state.rollDeg}° · Pitch ${state.pitchDeg}°${state.fovDeg !== null ? ` · VFOV ${state.fovDeg}°` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, _frame, { width: w, height: h }) => {
    drawHorizonOverlay(ctx, w, h, st.dominantHorizonY, st.rollDeg, st.pitchDeg);

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle = "rgba(34, 211, 238, 0.34)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 98, 266, 82, 12);
    strokeRoundRect(ctx, 16, h - 98, 266, 82, 12);
    ctx.fillStyle = "#67e8f9";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(`3D ROOM LINES: ${st.linesCount} · STAB ${st.lineStabilityPct}%`, 28, h - 76);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(`ROLL ${st.rollDeg}° · PITCH ${st.pitchDeg}°`, 28, h - 56);
    ctx.fillStyle = "#a5b4fc";
    ctx.fillText(
      st.fovDeg !== null ? `GEOCALIB VFOV: ${st.fovDeg}°` : "CALIB: LIVE EDGE HORIZON",
      28,
      h - 36,
    );
    ctx.restore();
  },
};
