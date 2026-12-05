import type { GymScenarioPlugin } from "../../../core/plugin-types";
import type { SpatialFrame } from "../../../protocol";
import {
  createNavMasteryState,
  NAV_BEACONS,
  stepNavMastery,
  type NavMasteryState,
} from "../../../processors/scenarios-multimodal";
import { fillRoundRect, projectCover, strokeRoundRect } from "../../helpers";

/**
 * Things to select, at four zoom levels: bright stars always (minZoom 0, shown as 1×), fainter ones from 4×, a
 * close pair from 12× and a tight pair from 40×. A star only exists (and can only be selected) once you've zoomed
 * in far enough.
 * Positions are sky units, like the beacons.
 */
export const SKY_STARS = [
  { id: "vega", label: "Vega", x: -0.2, y: -0.2, minZoom: 0, color: "#e0f2fe" },
  { id: "altair", label: "Altair", x: 0.24, y: -0.17, minZoom: 0, color: "#fef3c7" },
  { id: "deneb", label: "Deneb", x: 0.17, y: 0.23, minZoom: 0, color: "#ede9fe" },
  { id: "albireo", label: "Albireo", x: 0.06, y: -0.05, minZoom: 4, color: "#fde68a" },
  { id: "m57", label: "Ring Nebula", x: -0.07, y: 0.05, minZoom: 4, color: "#99f6e4" },
  { id: "sheliak", label: "Sheliak", x: 0.08, y: 0.07, minZoom: 4, color: "#bfdbfe" },
  { id: "eps-lyr-1", label: "ε Lyrae 1", x: 0.004, y: -0.022, minZoom: 12, color: "#fbcfe8" },
  { id: "eps-lyr-2", label: "ε Lyrae 2", x: 0.032, y: -0.02, minZoom: 12, color: "#fbcfe8" },
  { id: "pair-a", label: "Tight pair A", x: 0.0035, y: 0.0035, minZoom: 40, color: "#f5d0fe" },
  { id: "pair-b", label: "Tight pair B", x: 0.0062, y: 0.0052, minZoom: 40, color: "#f5d0fe" },
] as const;

/** Sky Navigation plus selection: what's selected, and the last select / deselect / miss to show clearly. */
export interface SkyNavState extends NavMasteryState {
  lastTapSeq: number;
  /** When the last pinch tap arrived (a pinch with a tap near it counted, whichever frame the tap landed on). */
  lastTapAtMs: number;
  selectedId: string | null;
  selectedAtMs: number;
  selections: number;
  deselections: number;
  flash: { text: string; kind: "select" | "deselect" | "miss"; untilMs: number; x: number; y: number } | null;
  /** Mouse clicks on the stage select too (Studio's stage click), so the scene can be checked without a hand. */
  lastClickSeq: number | null;
  /** The pinch in progress (null when not pinching): when it started, whether it turned into a pan, and the tap count before it. */
  pinch: { startMs: number; panned: boolean; tapSeqBefore: number; startPtr: { x: number; y: number } | null; travel: number } | null;
  /** Pinches that ended without counting as a select, and why. */
  pinchesNotCounted: { panned: number; heldTooLong: number; other: number };
  /** The last drawn stage (size, and the camera frame it shows in Live AR): the hit test maps the pointer the way the cursor is drawn. */
  view: { w: number; h: number; srcW?: number; srcH?: number; isAr?: boolean };
}

/** The zoom level a star belongs to, as shown to the person (the always-there stars are "1×"). */
const tierOf = (s: { minZoom: number }) => Math.max(1, s.minZoom);

const zoomLabelOf = (z: number) => (z >= 10 ? `${z.toFixed(0)}×` : `${z.toFixed(1)}×`);

/** Where a sky point lands on the stage, in pixels. */
function toScreen(st: SkyNavState, x: number, y: number, w: number, h: number): { x: number; y: number } {
  const scale = Math.min(w, h) * 0.88 * st.zoom;
  return { x: w * 0.5 + (x + st.panX) * scale, y: h * 0.5 + (y + st.panY) * scale };
}

/** Where the pointer is on the stage, in pixels, exactly where Studio draws the cursor (cover-fit in Live AR). */
function pointerOnStage(st: SkyNavState, ptr: { x: number; y: number }): { x: number; y: number } {
  const { w, h, srcW = 0, srcH = 0, isAr = false } = st.view;
  return projectCover(ptr.x, ptr.y, w, h, srcW, srcH, isAr);
}

/** The visible star under the pointer, if any (generous radius: a hand isn't a mouse). */
export function starUnderPointer(st: SkyNavState, pointer: { x: number; y: number } | null): (typeof SKY_STARS)[number] | null {
  return pointer ? starAt(st, pointerOnStage(st, pointer)) : null;
}

/** The visible star within reach of a point on the stage (pixels). */
function starAt(st: SkyNavState, at: { x: number; y: number }): (typeof SKY_STARS)[number] | null {
  const { w, h } = st.view;
  const { x: px, y: py } = at;
  const reach = Math.max(22, Math.min(w, h) * 0.05);
  let best: (typeof SKY_STARS)[number] | null = null;
  let bestD = Infinity;
  for (const s of SKY_STARS) {
    if (st.zoom < s.minZoom) continue;
    const p = toScreen(st, s.x, s.y, w, h);
    const d = Math.hypot(p.x - px, p.y - py);
    if (d < reach && d < bestD) {
      best = s;
      bestD = d;
    }
  }
  return best;
}

export function createSkyNavState(): SkyNavState {
  return {
    ...createNavMasteryState(),
    lastTapSeq: 0,
    lastTapAtMs: -Infinity,
    selectedId: null,
    selectedAtMs: 0,
    selections: 0,
    deselections: 0,
    flash: null,
    view: { w: 1280, h: 720 },
    lastClickSeq: null,
    pinch: null,
    pinchesNotCounted: { panned: 0, heldTooLong: 0, other: 0 },
  };
}

/** The engine's pinch-release select only counts a pinch let go within this long (gesture-engine holdDurationMs < 460). */
const TAP_MAX_HOLD_MS = 460;
/**
 * A pinch that panned is reported as a missed select only when it looks like one: short and small. A longer or
 * bigger drag is a deliberate pan and stays quiet.
 */
const SLIPPED_TAP_MAX_MS = 900;
const SLIPPED_TAP_MAX_TRAVEL = 0.08;

/** A select / deselect at a point on the stage (normalized 0–1), from a pinch tap or a mouse click. */
function selectAt(state: SkyNavState, ptr: { x: number; y: number } | null, nowMs: number, via: "pinch" | "click"): void {
  // A click is already a point on the stage; a pinch's pointer is mapped the way the cursor is drawn.
  const at = !ptr
    ? { x: state.view.w / 2, y: state.view.h / 2 }
    : via === "click"
      ? { x: ptr.x * state.view.w, y: ptr.y * state.view.h }
      : pointerOnStage(state, ptr);
  const how = via === "click" ? " (click)" : "";
  const star = starAt(state, at);
  if (star) {
    if (state.selectedId !== star.id) {
      state.selectedId = star.id;
      state.selectedAtMs = nowMs;
      state.selections += 1;
    }
    state.flash = { text: `Selected: ${star.label}${how}`, kind: "select", untilMs: nowMs + 1400, ...at };
  } else if (state.selectedId) {
    const was = SKY_STARS.find((s) => s.id === state.selectedId)?.label ?? state.selectedId;
    state.selectedId = null;
    state.deselections += 1;
    state.flash = { text: `Deselected ${was}${how}`, kind: "deselect", untilMs: nowMs + 1400, ...at };
  } else {
    state.flash = { text: `Nothing here to select${how}`, kind: "miss", untilMs: nowMs + 900, ...at };
  }
}

/**
 * A pinch that ends without a select says why, so a missed select is never silent. Reads only what the engine
 * reports (gesture and tap count); it changes nothing about the gesture.
 */
function watchPinch(state: SkyNavState, frame: SpatialFrame, nowMs: number, tapSeqBefore: number): void {
  const c = frame.controls;
  const pinching = c.gesture === "pinch-tap" || c.gesture === "grab-pan";
  if (pinching) {
    if (!state.pinch) state.pinch = { startMs: nowMs, panned: false, tapSeqBefore, startPtr: c.pointer ? { x: c.pointer.x, y: c.pointer.y } : null, travel: 0 };
    const p = state.pinch;
    if (c.gesture === "grab-pan") p.panned = true;
    if (c.pointer) {
      if (!p.startPtr) p.startPtr = { x: c.pointer.x, y: c.pointer.y };
      p.travel = Math.max(p.travel, Math.hypot(c.pointer.x - p.startPtr.x, c.pointer.y - p.startPtr.y));
    }
    return;
  }
  const p = state.pinch;
  if (!p) return;
  state.pinch = null;
  if (c.primaryTapSeq > p.tapSeqBefore || state.lastTapAtMs >= p.startMs - 300) return; // it counted
  const heldMs = nowMs - p.startMs;
  const at = c.pointer ? pointerOnStage(state, c.pointer) : { x: state.view.w / 2, y: state.view.h / 2 };
  let text: string;
  if (p.panned) {
    if (heldMs > SLIPPED_TAP_MAX_MS || p.travel > SLIPPED_TAP_MAX_TRAVEL) return; // a deliberate pan
    state.pinchesNotCounted.panned += 1;
    text = "Pinch moved, so it panned (no select)";
  } else if (heldMs >= TAP_MAX_HOLD_MS) {
    state.pinchesNotCounted.heldTooLong += 1;
    text = `Pinch held ${(heldMs / 1000).toFixed(1)} s: too long for a select`;
  } else {
    state.pinchesNotCounted.other += 1;
    text = "Pinch not counted as a select";
  }
  state.flash = { text, kind: "miss", untilMs: nowMs + 1800, ...at };
}

/**
 * Select on a pinch tap (or a mouse click) over a star; deselect on one on empty sky, or on a close. Cards close
 * only when nothing is selected. A pinch that doesn't count as a select says why.
 */
export function stepSkySelection(
  state: SkyNavState,
  frame: SpatialFrame,
  nowMs: number,
  click?: { pt: { x: number; y: number } | null | undefined; seq: number | undefined },
): void {
  const c = frame.controls;
  const tapSeqBefore = state.lastTapSeq;
  if (c.primaryTapSeq > state.lastTapSeq) {
    state.lastTapSeq = c.primaryTapSeq;
    state.lastTapAtMs = nowMs;
    selectAt(state, c.pointer, nowMs, "pinch");
  }
  watchPinch(state, frame, nowMs, tapSeqBefore);
  if (click && typeof click.seq === "number") {
    // The first step only takes note of the count, so a click made before this scene opened doesn't act.
    if (state.lastClickSeq !== null && click.seq > state.lastClickSeq && click.pt) selectAt(state, click.pt, nowMs, "click");
    state.lastClickSeq = click.seq;
  }
  // A close (the stack's Close gesture: open palm held, or swipe) deselects first; with nothing selected it closes a card as before.
  if (c.dismissSeq > state.lastDismissSeq && state.selectedId) {
    state.lastDismissSeq = c.dismissSeq;
    const was = SKY_STARS.find((s) => s.id === state.selectedId)?.label ?? state.selectedId;
    state.selectedId = null;
    state.deselections += 1;
    state.flash = { text: `Deselected ${was}`, kind: "deselect", untilMs: nowMs + 1400, x: state.view.w / 2, y: state.view.h / 2 };
  }
}

export const stackSkyNavScenario: GymScenarioPlugin<SkyNavState> = {
  id: "stack-sky-nav",
  kind: "stacked",
  title: "Navigation Mastery (Pan · Zoom · Close)",
  shortTitle: "Sky Navigation",
  tagline: "Pan beacons into center, 2-hand pinch to zoom, pinch a star to select it (more appear as you zoom), pinch empty sky or Close to deselect",
  coachingText: "Pinch a star (or click it) to select it; more appear as you zoom in. Pinch empty sky, or Close, to deselect.",
  categories: ["hands"],
  defaultStackId: "sky-navigation",
  defaultBackdrop: "canvas-pip",
  recommendedClip: "viewport-navigation",
  relevantActions: ["aim", "select", "pan", "zoom", "close"],
  createState: () => createSkyNavState(),
  step: (state, frame, { dtSec, nowMs, stageClickPt, stageClickSeq }) => {
    stepSkySelection(state, frame, nowMs, { pt: stageClickPt, seq: stageClickSeq });
    stepNavMastery(state, frame, dtSec);
    const closedCount = state.openCards.filter((card) => card.closed).length;
    const zt = frame.controls.zoomTelemetry;
    const zoomLabel = zoomLabelOf(state.zoom);
    const bandSuffix =
      zt && frame.controls.gesture === "two-hand-scale"
        ? ` (${zt.activeBand} · ${zt.spanUnits >= 0 ? "+" : ""}${zt.spanUnits.toFixed(2)} head)`
        : "";
    return {
      statusLine: `Zoom ${zoomLabel}${bandSuffix} · Selected ${SKY_STARS.find((x) => x.id === state.selectedId)?.label ?? "nothing"} · Beacons ${state.visitedBeacons.length}/4 · Cards Closed ${closedCount}/3`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, frame, { width: w, height: h, srcWidth, srcHeight, isAr }) => {
    st.view = { w, h, srcW: srcWidth, srcH: srcHeight, isAr };
    // The same clock the step used (frame time), so a flash lasts as long live as in a replay.
    const nowMs = frame.timestampMs || (typeof performance !== "undefined" ? performance.now() : Date.now());
    const scale = Math.min(w, h) * 0.88 * st.zoom;
    const cx = w * 0.5 + st.panX * scale;
    const cy = h * 0.5 + st.panY * scale;

    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, h);
    ctx.moveTo(0, cy);
    ctx.lineTo(w, cy);
    ctx.stroke();
    // Log-spaced concentric sky scale rings so 1×, 10×, 30×, 100× all show rich visual depth!
    const ringScales = [0.004, 0.012, 0.036, 0.1, 0.22, 0.44, 0.68];
    for (const frac of ringScales) {
      const r = scale * frac;
      if (r < 8 || r > Math.max(w, h) * 1.6) continue;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    for (const b of NAV_BEACONS) {
      const bx = cx + b.x * scale;
      const by = cy + b.y * scale;
      const visited = st.visitedBeacons.includes(b.id);
      ctx.beginPath();
      ctx.arc(bx, by, visited ? 20 : 15, 0, Math.PI * 2);
      ctx.fillStyle = visited ? `${b.color}55` : `${b.color}22`;
      ctx.fill();
      ctx.strokeStyle = visited ? "#ffffff" : b.color;
      ctx.lineWidth = visited ? 2.4 : 1.6;
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = "600 10.5px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(visited ? `✓ ${b.label}` : b.label, bx, by + 32);
    }

    // Stars to select: each appears once you've zoomed in far enough (fading in over the last 30%).
    const hover = starUnderPointer(st, frame.controls.pointer);
    for (const s of SKY_STARS) {
      if (st.zoom < s.minZoom * 0.7) continue;
      const fade = s.minZoom <= 0 ? 1 : Math.max(0, Math.min(1, (st.zoom - s.minZoom * 0.7) / (s.minZoom * 0.3)));
      const p = toScreen(st, s.x, s.y, w, h);
      if (p.x < -40 || p.y < -40 || p.x > w + 40 || p.y > h + 40) continue;
      const selected = st.selectedId === s.id;
      const r = s.minZoom >= 40 ? 4.5 : s.minZoom >= 12 ? 5.5 : s.minZoom >= 4 ? 6.5 : 8;
      ctx.globalAlpha = fade;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = s.color;
      ctx.fill();
      if (hover?.id === s.id && !selected) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 9, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255,255,255,0.55)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      if (selected) {
        // Selected: a thick ring, corner brackets and a label that stay until deselected.
        const R = r + 14;
        ctx.beginPath();
        ctx.arc(p.x, p.y, R, 0, Math.PI * 2);
        ctx.strokeStyle = "#22d3ee";
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = "#a5f3fc";
        ctx.lineWidth = 2;
        const b = R + 8;
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
          ctx.beginPath();
          ctx.moveTo(p.x + sx * b, p.y + sy * (b - 9));
          ctx.lineTo(p.x + sx * b, p.y + sy * b);
          ctx.lineTo(p.x + sx * (b - 9), p.y + sy * b);
          ctx.stroke();
        }
        ctx.fillStyle = "#cffafe";
        ctx.font = "700 11px ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.fillText(`SELECTED · ${s.label}`, p.x, p.y - b - 8);
      } else if (st.zoom >= s.minZoom) {
        ctx.fillStyle = "rgba(255,255,255,0.7)";
        ctx.font = "500 9.5px ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.fillText(s.label, p.x, p.y + r + 13);
      }
      ctx.globalAlpha = 1;
    }

    ctx.strokeStyle = "rgba(52,211,153,0.45)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, 22, 0, Math.PI * 2);
    ctx.stroke();

    // The last select / deselect / miss: where the pinch landed and what it did, for a moment.
    if (st.flash && nowMs < st.flash.untilMs && nowMs > st.flash.untilMs - 2500) {
      const f = st.flash;
      const color = f.kind === "select" ? "#22d3ee" : f.kind === "deselect" ? "#f97316" : "rgba(255,255,255,0.6)";
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(f.x - 7, f.y - 7);
      ctx.lineTo(f.x + 7, f.y + 7);
      ctx.moveTo(f.x + 7, f.y - 7);
      ctx.lineTo(f.x - 7, f.y + 7);
      ctx.stroke();
      // The banner sits right under the pinch (where the eyes are), kept inside the stage. Not at the top centre:
      // Studio's coaching text covers it there.
      ctx.font = "700 13px ui-sans-serif, system-ui";
      const tw = Math.min(w - 24, ctx.measureText(f.text).width + 32);
      // On the right side it extends to the left of the pinch, clear of Studio's hand preview (bottom right).
      const bx = Math.max(12, Math.min(w - 12 - tw, f.x > w * 0.6 ? f.x + 14 - tw : f.x - tw / 2));
      const by = f.y + 44 + 30 > h - 48 ? f.y - 18 - 30 : f.y + 18;
      ctx.fillStyle = "rgba(8,12,20,0.9)";
      fillRoundRect(ctx, bx, by, tw, 30, 10);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      strokeRoundRect(ctx, bx, by, tw, 30, 10);
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.fillText(f.text, bx + tw / 2, by + 20);
    }

    // What's selected right now, always visible (top right).
    const sel = SKY_STARS.find((x) => x.id === st.selectedId);
    ctx.fillStyle = "rgba(8,12,20,0.82)";
    fillRoundRect(ctx, w - 268, 50, 256, 38, 8);
    ctx.font = "600 11px ui-monospace, monospace";
    ctx.textAlign = "right";
    ctx.fillStyle = sel ? "#67e8f9" : "rgba(255,255,255,0.45)";
    ctx.fillText(sel ? `Selected: ${sel.label} (${tierOf(sel)}× star)` : "Nothing selected", w - 18, 64);
    const nextTier = [4, 12, 40].find((t) => st.zoom < t);
    ctx.fillStyle = "rgba(255,255,255,0.4)";
    ctx.font = "500 10px ui-monospace, monospace";
    ctx.fillText(nextTier ? `More stars from ${nextTier}× (now ${zoomLabelOf(st.zoom)})` : `All stars visible (${zoomLabelOf(st.zoom)})`, w - 18, 80);

    // Anthropometric Zoom Power Gauge (1× · 10× · 30× · 100×)
    const gaugeW = Math.min(280, w - 36);
    const gaugeX = (w - gaugeW) * 0.5;
    const gaugeY = h - 38;
    const logMax = Math.log(120);
    const logPos = Math.max(0, Math.min(1, Math.log(Math.max(1, st.zoom)) / logMax));
    const isZooming = frame.controls.gesture === "two-hand-scale";
    ctx.fillStyle = isZooming ? "rgba(6, 14, 24, 0.9)" : "rgba(10, 14, 24, 0.72)";
    ctx.strokeStyle = isZooming ? "rgba(52, 211, 153, 0.55)" : "rgba(148, 163, 184, 0.22)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, gaugeX, gaugeY, gaugeW, 24, 8);
    strokeRoundRect(ctx, gaugeX, gaugeY, gaugeW, 24, 8);

    const barX = gaugeX + 10;
    const barW = gaugeW - 20;
    ctx.fillStyle = "rgba(255,255,255,0.1)";
    fillRoundRect(ctx, barX, gaugeY + 14, barW, 4, 2);
    ctx.fillStyle = isZooming ? "#34d399" : "#38bdf8";
    fillRoundRect(ctx, barX, gaugeY + 14, Math.max(4, barW * logPos), 4, 2);

    ctx.font = "600 9px ui-monospace, monospace";
    for (const [label, mult] of [
      ["1×", 1],
      ["10×", 10],
      ["30×", 30],
      ["100×", 100],
    ] as const) {
      const tx = barX + (Math.log(mult) / logMax) * barW;
      ctx.fillStyle = st.zoom >= mult * 0.9 ? "#34d399" : "rgba(255,255,255,0.45)";
      ctx.textAlign = "center";
      ctx.fillText(label, tx, gaugeY + 10);
    }

    let cardY = 52;
    for (const card of st.openCards) {
      if (card.closed) continue;
      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.32)";
      ctx.lineWidth = 1.2;
      fillRoundRect(ctx, 18, cardY, 178, 40, 10);
      strokeRoundRect(ctx, 18, cardY, 178, 40, 10);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "600 10.5px ui-monospace, monospace";
      ctx.textAlign = "left";
      ctx.fillText(card.title, 28, cardY + 17);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "9.5px ui-monospace, monospace";
      ctx.fillText("Open-Palm / Swipe to Close", 28, cardY + 31);
      cardY += 48;
    }
    ctx.textAlign = "left";
  },
};
