import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { decodeUint8Base64, sampleDepthGridAt } from "../../../protocol";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface DepthSliceState {
  nearCut: number;
  farCut: number;
  fgPct: number;
  mgPct: number;
  bgPct: number;
  inBandPct: number;
  hasNormals: boolean;
  glassDepth: number;
  restCenterBaseline: number | null;
  firstDepthAtMs: number;
  glassThreshold: number;
  glassBroken: boolean;
  glassHits: number;
  rulerPts: Array<{ x: number; y: number; d: number }>;
  lastClickSeq: number;
  rulerDistEstM: number | null;
}

const GLASS_SETTLE_MS = 260;
const GLASS_PUSH_DELTA = 0.14;
const GLASS_UNLATCH_HYSTERESIS = 0.08;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export const soloDepthSliceScenario: GymScenarioPlugin<DepthSliceState> = {
  id: "solo-depth-slice",
  kind: "solo",
  dimensionId: "depth:slice-normals",
  requestedSignals: ["depthNormals"],
  title: "Z-Slice Portal, 3D Surface Normals & 2-Point 3D Ruler",
  shortTitle: "Z-Slice & Normals",
  tagline: "Slice depth into FG/MG/BG parallax layers, relight surfaces via live 3D normals, poke the glass wall, or click 2 points to measure 3D distance",
  coachingText: "Adjust Z-Slice sliders above, poke forward to shatter the glass plane, or click any 2 points on stage for a 3D ruler",
  categories: ["depth"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "room-geometry",
  badge: "AR",
  stageTools: ["depth-slice"],
  stageLayerOverrides: { depth: true },
  createState: () => ({
    nearCut: 0.25,
    farCut: 0.75,
    fgPct: 0,
    mgPct: 0,
    bgPct: 0,
    inBandPct: 0,
    hasNormals: false,
    glassDepth: 0,
    restCenterBaseline: null,
    firstDepthAtMs: 0,
    glassThreshold: 0.74,
    glassBroken: false,
    glassHits: 0,
    rulerPts: [],
    lastClickSeq: 0,
    rulerDistEstM: null,
  }),
  step: (state, frame, { nowMs, depthSliceRange, stageClickPt, stageClickSeq }) => {
    const [lo, hi] = depthSliceRange ?? [0.25, 0.75];
    state.nearCut = lo;
    state.farCut = hi;
    state.hasNormals = Boolean(frame.normals?.rgbBase64);

    if (frame.depth?.gridBase64) {
      const bytes = decodeUint8Base64(frame.depth.gridBase64);
      let fg = 0, mg = 0, bg = 0, band = 0;
      const n = Math.max(1, bytes.length);
      for (let i = 0; i < bytes.length; i++) {
        const v = bytes[i] / 255;
        if (v >= 0.66) fg++;
        else if (v >= 0.33) mg++;
        else bg++;
        if (v >= lo && v <= hi) band++;
      }
      state.fgPct = Math.round((fg / n) * 100);
      state.mgPct = Math.round((mg / n) * 100);
      state.bgPct = Math.round((bg / n) * 100);
      state.inBandPct = Math.round((band / n) * 100);

      const tNow = typeof nowMs === "number" && nowMs > 0 ? nowMs : frame.timestampMs || 0;
      const centerD = sampleDepthGridAt(frame.depth, 0.5, 0.5, 2) ?? 0;
      state.glassDepth = centerD;
      if (state.firstDepthAtMs === 0 || state.restCenterBaseline === null) {
        state.firstDepthAtMs = tNow;
        state.restCenterBaseline = centerD;
      }
      const settled = tNow - state.firstDepthAtMs >= GLASS_SETTLE_MS;
      if (!settled) {
        // Settle resting torso/center plane on entry so sitting close never auto-shatters glass
        state.restCenterBaseline = state.restCenterBaseline * 0.65 + centerD * 0.35;
      } else if (!state.glassBroken) {
        const delta = centerD - state.restCenterBaseline;
        if (delta < 0) {
          state.restCenterBaseline += delta * 0.14;
        } else if (delta < 0.055) {
          state.restCenterBaseline += delta * 0.03;
        }
      }
      const threshold = clamp((state.restCenterBaseline ?? 0.58) + GLASS_PUSH_DELTA, 0.62, 0.9);
      state.glassThreshold = threshold;
      const nowBroken = settled
        ? state.glassBroken
          ? centerD >= threshold - GLASS_UNLATCH_HYSTERESIS
          : centerD >= threshold
        : false;
      if (nowBroken && !state.glassBroken) state.glassHits += 1;
      state.glassBroken = nowBroken;

      if (stageClickSeq && stageClickSeq !== state.lastClickSeq && stageClickPt) {
        state.lastClickSeq = stageClickSeq;
        const d = sampleDepthGridAt(frame.depth, stageClickPt.x, stageClickPt.y, 1) ?? 0.5;
        state.rulerPts = [...state.rulerPts.slice(-1), { x: stageClickPt.x, y: stageClickPt.y, d }];
        if (state.rulerPts.length === 2) {
          const [p1, p2] = state.rulerPts;
          // Convert relative inverted depth (0..1) into approximate metric Z (0.5m..4.5m)
          const z1 = 0.5 + (1 - p1.d) * 3.8;
          const z2 = 0.5 + (1 - p2.d) * 3.8;
          const x1 = (p1.x - 0.5) * z1 * 1.15;
          const y1 = (p1.y - 0.5) * z1 * 0.65;
          const x2 = (p2.x - 0.5) * z2 * 1.15;
          const y2 = (p2.y - 0.5) * z2 * 0.65;
          state.rulerDistEstM = Number(Math.hypot(x2 - x1, y2 - y1, z2 - z1).toFixed(2));
        }
      }
    }

    return {
      statusLine: `Z-Slice [${Math.round(lo * 100)}–${Math.round(hi * 100)}%] (${state.inBandPct}% px) · FG/MG/BG ${state.fgPct}/${state.mgPct}/${state.bgPct}% · ${state.hasNormals ? "3D Normals ✓" : "Normals Standby"}${state.rulerDistEstM != null ? ` · Ruler ${state.rulerDistEstM}m` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;

    // 1. Live Z-Slice contour mask overlay (cover-aligned to match object-cover video & 3D ruler!)
    if (frame.depth?.gridBase64 && frame.depth.width > 1 && frame.depth.height > 1) {
      const bytes = decodeUint8Base64(frame.depth.gridBase64);
      const gw = frame.depth.width;
      const gh = frame.depth.height;
      const tl = viewport.toPt(0, 0);
      const br = viewport.toPt(1, 1);
      const cw = (br.x - tl.x) / gw;
      const ch = (br.y - tl.y) / gh;
      ctx.save();
      ctx.fillStyle = "rgba(34, 211, 238, 0.24)";
      for (let gy = 0; gy < gh; gy += 2) {
        for (let gx = 0; gx < gw; gx += 2) {
          const v = bytes[gy * gw + gx] / 255;
          if (v >= state.nearCut && v <= state.farCut) {
            ctx.fillRect(tl.x + gx * cw, tl.y + gy * ch, cw * 2.1, ch * 2.1);
          }
        }
      }
      ctx.restore();
    }

    // 2. Virtual Flashlight 3D Surface Normals Mini-Preview (top-right when normals live)
    if (frame.normals?.rgbBase64 && frame.normals.width > 1 && frame.normals.height > 1) {
      const rgb = decodeUint8Base64(frame.normals.rgbBase64);
      const nw = frame.normals.width;
      const nh = frame.normals.height;
      const pxW = 148;
      const pxH = Math.round((pxW * nh) / nw);
      const ox = w - pxW - 16;
      const oy = 48;
      const lightX = (frame.controls.pointer?.x ?? 0.5) * 2 - 1;
      const lightY = (frame.controls.pointer?.y ?? 0.4) * 2 - 1;
      const lightLen = Math.hypot(lightX, lightY, 0.8);
      const lx = lightX / lightLen;
      const ly = lightY / lightLen;
      const lz = 0.8 / lightLen;

      ctx.save();
      ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
      fillRoundRect(ctx, ox - 6, oy - 6, pxW + 12, pxH + 26, 10);
      const cellW = pxW / nw;
      const cellH = pxH / nh;
      for (let y = 0; y < nh; y += 2) {
        for (let x = 0; x < nw; x += 2) {
          const idx = (y * nw + x) * 3;
          const nx = (rgb[idx] / 255) * 2 - 1;
          const ny = (rgb[idx + 1] / 255) * 2 - 1;
          const nz = (rgb[idx + 2] / 255) * 2 - 1;
          const ndotl = Math.max(0.12, Math.min(1, nx * lx + ny * ly + nz * lz));
          const r = Math.round(rgb[idx] * ndotl);
          const g = Math.round(rgb[idx + 1] * ndotl);
          const b = Math.round(rgb[idx + 2] * ndotl);
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(ox + x * cellW, oy + y * cellH, cellW * 2.1, cellH * 2.1);
        }
      }
      ctx.fillStyle = "#7dd3fc";
      ctx.font = "600 8.5px ui-monospace, monospace";
      ctx.fillText("3D NORMALS · VIRTUAL LIGHT", ox, oy + pxH + 12);
      ctx.restore();
    }

    // 3. Click-2-Points 3D Room Distance Ruler
    if (state.rulerPts.length > 0) {
      ctx.save();
      const pts = state.rulerPts.map((p) => viewport.toPt(p.x, p.y));
      if (pts.length === 2) {
        ctx.strokeStyle = "#facc15";
        ctx.lineWidth = 2.4;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[1].x, pts[1].y);
        ctx.stroke();
        ctx.setLineDash([]);
        const mx = (pts[0].x + pts[1].x) * 0.5;
        const my = (pts[0].y + pts[1].y) * 0.5;
        ctx.fillStyle = "rgba(8, 12, 20, 0.92)";
        fillRoundRect(ctx, mx - 40, my - 14, 80, 22, 8);
        ctx.fillStyle = "#fde047";
        ctx.font = "700 10.5px ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.fillText(`~${state.rulerDistEstM ?? 0} m`, mx, my + 1);
      }
      for (const pt of pts) {
        ctx.fillStyle = "#facc15";
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 4. Bottom-Left 3-Layer Parallax + Glass Wall Poke Card
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = state.glassBroken ? "#34d399" : "rgba(56, 189, 248, 0.35)";
    fillRoundRect(ctx, 16, h - 104, 272, 88, 12);
    strokeRoundRect(ctx, 16, h - 104, 272, 88, 12);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(`PARALLAX LAYERS · FG ${state.fgPct}% · MG ${state.mgPct}% · BG ${state.bgPct}%`, 26, h - 82);
    // 3-segment bar
    const bw = 248;
    const fgW = (bw * state.fgPct) / 100;
    const mgW = (bw * state.mgPct) / 100;
    ctx.fillStyle = "#facc15";
    ctx.fillRect(26, h - 72, fgW, 7);
    ctx.fillStyle = "#34d399";
    ctx.fillRect(26 + fgW, h - 72, mgW, 7);
    ctx.fillStyle = "#38bdf8";
    ctx.fillRect(26 + fgW + mgW, h - 72, Math.max(0, bw - fgW - mgW), 7);

    ctx.fillStyle = state.glassBroken ? "#6ee7b7" : "#e2e8f0";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText(
      `GLASS WALL (${Math.round(state.glassThreshold * 100)}%): ${state.glassBroken ? "BROKEN!" : `${Math.round(state.glassDepth * 100)}%`} · ${state.glassHits} POKES`,
      26,
      h - 46,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.font = "9px ui-monospace, monospace";
    ctx.fillText("Click any 2 stage points to measure 3D distance", 26, h - 28);
    ctx.restore();
  },
};
