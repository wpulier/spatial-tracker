import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createTabletopArenaState,
  stepTabletopArena,
  type TabletopArenaState,
} from "../../../processors/scenarios-multimodal";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

export const stackArTabletopScenario: GymScenarioPlugin<TabletopArenaState> = {
  id: "stack-ar-tabletop",
  kind: "stacked",
  title: "AR Tabletop Pick-Up & Throw",
  shortTitle: "AR Tabletop",
  tagline: "Hands + Room Lines lock a real desk plane so you pick up, soft-drop, or throw blocks 1:1",
  coachingText: "Pinch any block on the desk line — set it gently in the green bin or toss it into the amber hoop",
  categories: ["hands", "geometry"],
  defaultStackId: "ar-tabletop",
  defaultBackdrop: "ar-camera",
  recommendedClip: "room-geometry",
  relevantActions: ["aim", "grabThrow", "close"],
  stageTools: ["table-lock"],
  badge: "AR",
  arHandPinchReticle: true,
  stageLayerOverrides: { lines: true },
  createState: () => createTabletopArenaState(0.76),
  step: (state, frame, { dtSec, tableLocked }) => {
    stepTabletopArena(state, frame, dtSec, tableLocked);
    return {
      statusLine: `Desk: ${state.tableLineDetected ? "ELSED/Hough Locked" : "Virtual Plane"} · Soft Drops: ${state.softDropsScored} · Hoop Swishes: ${state.throwsScored}${state.lastReleaseKind !== "none" ? ` · Last: ${state.lastReleaseKind} (${state.lastReleaseSpeed.toFixed(2)}/s)` : ""}`,
      hitContext: {
        hoveringGrabbable: Boolean(state.hoveredObjectId || state.heldObjectId),
        hoveredObjectId: state.heldObjectId ?? state.hoveredObjectId,
        continuousStrokeMode: false,
      },
    };
  },
  render: (ctx, st, _frame, viewport) => {
    const { width: w, height: h, toPt } = viewport;
    const ty = toPt(0.5, st.tableY).y;

    const tableGrad = ctx.createLinearGradient(0, ty, 0, h);
    tableGrad.addColorStop(
      0,
      st.tableLineDetected ? "rgba(52, 211, 153, 0.14)" : "rgba(56, 189, 248, 0.10)",
    );
    tableGrad.addColorStop(1, "rgba(5, 7, 13, 0.45)");
    ctx.fillStyle = tableGrad;
    ctx.fillRect(0, ty, w, Math.max(0, h - ty));

    ctx.strokeStyle = st.tableLineDetected ? "#34d399" : "rgba(56,189,248,0.82)";
    ctx.lineWidth = 2.2;
    ctx.setLineDash(st.tableLineDetected ? [] : [8, 6]);
    ctx.beginPath();
    ctx.moveTo(0, ty);
    ctx.lineTo(w, ty);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = "rgba(6, 10, 18, 0.84)";
    fillRoundRect(ctx, 14, ty - 28, 198, 21, 10);
    ctx.fillStyle = st.tableLineDetected ? "#6ee7b7" : "#7dd3fc";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText(
      st.tableLineDetected ? "● DESK SURFACE LOCKED (LINES)" : "○ VIRTUAL DESK SURFACE",
      24,
      ty - 14,
    );

    const bin = st.softDropBin;
    const binTL = toPt(bin.x, bin.y);
    const binBR = toPt(bin.x + bin.w, bin.y + bin.h);
    const bw = Math.max(40, binBR.x - binTL.x);
    const bh = Math.max(24, binBR.y - binTL.y);
    ctx.fillStyle = "rgba(52, 211, 153, 0.16)";
    ctx.strokeStyle = "#34d399";
    ctx.lineWidth = 2;
    fillRoundRect(ctx, binTL.x, binTL.y, bw, bh, 10);
    strokeRoundRect(ctx, binTL.x, binTL.y, bw, bh, 10);
    ctx.fillStyle = "#a7f3d0";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText(`SOFT-DROP BIN (${st.softDropsScored})`, binTL.x + bw * 0.5, binTL.y - 7);

    const hoop = st.throwHoop;
    const hp = toPt(hoop.x, hoop.y);
    const hr = hoop.r * Math.min(w, h);
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(hp.x, hp.y, hr, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "rgba(245, 158, 11, 0.16)";
    ctx.fill();
    ctx.fillStyle = "#fde68a";
    ctx.fillText(`THROW HOOP (${st.throwsScored})`, hp.x, hp.y - hr - 8);

    for (const obj of st.objects) {
      const op = toPt(obj.x, obj.y);
      const rad = obj.radius * Math.min(w, h);
      const isHov = st.hoveredObjectId === obj.id;
      ctx.save();
      ctx.shadowColor = obj.color;
      ctx.shadowBlur = obj.held ? 28 : isHov ? 18 : 10;
      ctx.fillStyle = obj.held ? obj.color : `${obj.color}d8`;
      ctx.strokeStyle = obj.held || isHov ? "#ffffff" : obj.color;
      ctx.lineWidth = obj.held ? 3 : 2;
      if (obj.shape === "cube") {
        fillRoundRect(ctx, op.x - rad, op.y - rad, rad * 2, rad * 2, 8);
        strokeRoundRect(ctx, op.x - rad, op.y - rad, rad * 2, rad * 2, 8);
      } else if (obj.shape === "prism") {
        ctx.beginPath();
        ctx.moveTo(op.x, op.y - rad);
        ctx.lineTo(op.x + rad, op.y + rad * 0.85);
        ctx.lineTo(op.x - rad, op.y + rad * 0.85);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(op.x, op.y, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#ffffff";
      ctx.font = "600 10px ui-monospace, monospace";
      ctx.fillText(obj.held ? "HELD 1:1" : obj.label, op.x, op.y + rad + 15);
      ctx.restore();
    }
    ctx.textAlign = "left";
  },
};
