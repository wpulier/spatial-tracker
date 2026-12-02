import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { decodeUint8Base64, sampleDepthGridAt, type SpatialDepthField } from "../../../protocol";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

export type DepthPokePhase = "waiting" | "settling" | "hovering" | "pushing";

export interface DepthPokeState {
  activeZone: number;
  zoneDepths: [number, number, number];
  phase: DepthPokePhase;
  roomWallDepth: number;
  bodyPlaneDepth: number;
  liveBodyDepth: number;
  bodyCalibrated: boolean;
  hoverBaseline: number | null;
  hoverBodyRef: number | null;
  hoverEnteredMs: number;
  prevActiveDepth: number;
  calmFrames: number;
  pushSustainFrames: number;
  pushDelta: number;
  clickWall: number;
  effectivePush: number;
  pushProgress: number;
  cooldownUntilMs: number;
  hits: number;
  lastHitZone: number | null;
  flashUntilMs: number;
  lastNowMs: number;
  lastRecalSeq: number;
}

const ZONES: ReadonlyArray<{ x: number; y: number; label: string }> = [
  { x: 0.22, y: 0.5, label: "LEFT Z-PAD" },
  { x: 0.5, y: 0.25, label: "TOP Z-PAD" },
  { x: 0.78, y: 0.5, label: "RIGHT Z-PAD" },
];

const DEFAULT_PUSH_DELTA = 0.14;
const SETTLE_MIN_MS = 180;
const SETTLE_MAX_MS = 320;
const POST_CLICK_COOLDOWN_MS = 280;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

// Per-frame cached decoded byte grid so we decode base64 at most once per depth frame
let lastGridB64 = "";
let lastGridBytes: Uint8Array | null = null;
const histBuf = new Int32Array(256);

function getDecodedDepthBytes(depth: SpatialDepthField): Uint8Array | null {
  if (!depth.gridBase64 || depth.width < 4 || depth.height < 4) return null;
  if (depth.gridBase64 !== lastGridB64 || !lastGridBytes) {
    lastGridBytes = decodeUint8Base64(depth.gridBase64);
    lastGridB64 = depth.gridBase64;
  }
  return lastGridBytes.length >= depth.width * depth.height ? lastGridBytes : null;
}

/**
 * Samples the 85th-percentile (top foreground quartile) depth inside a circular Z-pad.
 * Rejects single-pixel spikes while avoiding background-wall dilution when a hand covers part of the pad.
 */
function samplePadTopDepth(
  bytes: Uint8Array | null,
  depth: SpatialDepthField,
  nx: number,
  ny: number,
): number {
  if (!bytes) {
    return sampleDepthGridAt(depth, nx, ny, 2) ?? clamp(depth.subjectDepthNorm, 0, 1);
  }
  const gw = depth.width;
  const gh = depth.height;
  const cx = clamp(nx * (gw - 1), 0, gw - 1);
  const cy = clamp(ny * (gh - 1), 0, gh - 1);
  const rx = Math.max(2, Math.round(gw * 0.045));
  const ry = Math.max(2, Math.round(gh * 0.065));
  const x0 = Math.max(0, Math.floor(cx - rx));
  const x1 = Math.min(gw - 1, Math.ceil(cx + rx));
  const y0 = Math.max(0, Math.floor(cy - ry));
  const y1 = Math.min(gh - 1, Math.ceil(cy + ry));

  const vals: number[] = [];
  const invRx2 = 1 / (rx * rx + 1e-6);
  const invRy2 = 1 / (ry * ry + 1e-6);
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const dyTerm = dy * dy * invRy2;
    const row = y * gw;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx * invRx2 + dyTerm <= 1.05) {
        vals.push(bytes[row + x]);
      }
    }
  }
  if (vals.length === 0) {
    return sampleDepthGridAt(depth, nx, ny, 2) ?? clamp(depth.subjectDepthNorm, 0, 1);
  }
  vals.sort((a, b) => a - b);
  const p85 = vals[Math.min(vals.length - 1, Math.floor((vals.length - 1) * 0.85))];
  return p85 / 255;
}

/**
 * Estimates room background wall (p15) and sitting body plane (p88) outside the active Z-pad
 * in O(N) using a zero-allocation 256-bin histogram.
 */
function sampleSceneAnchors(
  bytes: Uint8Array | null,
  depth: SpatialDepthField,
  excludeZone: { x: number; y: number },
): { wallDepth: number; bodyDepth: number } {
  if (!bytes) {
    const sub = clamp(depth.subjectDepthNorm, 0, 1);
    return { wallDepth: Math.max(0.05, sub - 0.35), bodyDepth: sub };
  }
  const gw = depth.width;
  const gh = depth.height;
  const exCx = excludeZone.x * (gw - 1);
  const exCy = excludeZone.y * (gh - 1);
  const invExRx2 = 1 / Math.max(4, (gw * 0.11) * (gw * 0.11));
  const invExRy2 = 1 / Math.max(4, (gh * 0.15) * (gh * 0.15));

  histBuf.fill(0);
  let total = 0;
  const stepX = gw >= 48 ? 2 : 1;
  const stepY = gh >= 27 ? 2 : 1;
  for (let y = 0; y < gh; y += stepY) {
    const dy = y - exCy;
    const dyTerm = dy * dy * invExRy2;
    const row = y * gw;
    for (let x = 0; x < gw; x += stepX) {
      const dx = x - exCx;
      if (dx * dx * invExRx2 + dyTerm <= 1.0) continue;
      histBuf[bytes[row + x]] += 1;
      total += 1;
    }
  }
  if (total < 16) {
    const sub = clamp(depth.subjectDepthNorm, 0, 1);
    return { wallDepth: Math.max(0.05, sub - 0.35), bodyDepth: sub };
  }

  const targetWall = Math.floor(total * 0.15);
  const targetBody = Math.floor(total * 0.88);
  let acc = 0;
  let wallBin = 0;
  let bodyBin = 140;
  let foundWall = false;
  for (let b = 0; b < 256; b++) {
    acc += histBuf[b];
    if (!foundWall && acc >= targetWall) {
      wallBin = b;
      foundWall = true;
    }
    if (acc >= targetBody) {
      bodyBin = b;
      break;
    }
  }
  return { wallDepth: wallBin / 255, bodyDepth: bodyBin / 255 };
}

export const soloDepthPokeScenario: GymScenarioPlugin<DepthPokeState> = {
  id: "solo-depth-poke",
  kind: "solo",
  dimensionId: "depth:push-click",
  title: "Push-to-Click Z-Wall Glass Plane",
  shortTitle: "Push-to-Click",
  tagline: "Hover your hand inside a floating Z-pad to lock resting depth, then push forward toward the camera to click",
  coachingText:
    "Move your hand into the glowing Z-Pad until it turns sky-blue (Hover Locked), then push straight toward the camera to punch through the gold click wall",
  categories: ["depth"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "room-geometry",
  stageTools: ["depth-poke"],
  hideGlobalReticle: true,
  badge: "AR",
  stageLayerOverrides: { depth: true },
  createState: () => ({
    activeZone: 0,
    zoneDepths: [0, 0, 0],
    phase: "waiting",
    roomWallDepth: 0.15,
    bodyPlaneDepth: 0.58,
    liveBodyDepth: 0.58,
    bodyCalibrated: false,
    hoverBaseline: null,
    hoverBodyRef: null,
    hoverEnteredMs: 0,
    prevActiveDepth: 0,
    calmFrames: 0,
    pushSustainFrames: 0,
    pushDelta: DEFAULT_PUSH_DELTA,
    clickWall: 0.72,
    effectivePush: 0,
    pushProgress: 0,
    cooldownUntilMs: 0,
    hits: 0,
    lastHitZone: null,
    flashUntilMs: 0,
    lastNowMs: 0,
    lastRecalSeq: 0,
  }),
  step: (state, frame, ctx) => {
    const { nowMs } = ctx;
    state.lastNowMs = nowMs;
    const pushDelta = clamp(ctx.depthPokeDelta ?? DEFAULT_PUSH_DELTA, 0.06, 0.28);
    state.pushDelta = pushDelta;

    if (!frame.depth) {
      state.zoneDepths = [0, 0, 0];
      state.phase = "waiting";
      state.hoverBaseline = null;
      state.hoverBodyRef = null;
      state.effectivePush = 0;
      state.pushProgress = 0;
      return {
        statusLine: "Waiting for live Depth Map frames — switch model above or start camera",
        hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
      };
    }

    const bytes = getDecodedDepthBytes(frame.depth);
    const d0 = samplePadTopDepth(bytes, frame.depth, ZONES[0].x, ZONES[0].y);
    const d1 = samplePadTopDepth(bytes, frame.depth, ZONES[1].x, ZONES[1].y);
    const d2 = samplePadTopDepth(bytes, frame.depth, ZONES[2].x, ZONES[2].y);
    state.zoneDepths = [d0, d1, d2];

    const activeZoneDef = ZONES[state.activeZone];
    const activeDepth = state.zoneDepths[state.activeZone];
    const anchors = sampleSceneAnchors(bytes, frame.depth, activeZoneDef);
    state.liveBodyDepth = anchors.bodyDepth;

    // Handle explicit Recalibrate Body Plane button or first-frame auto-seed
    const recalSeq = ctx.depthPokeRecalSeq ?? 0;
    if (!state.bodyCalibrated || recalSeq !== state.lastRecalSeq) {
      state.roomWallDepth = anchors.wallDepth;
      state.bodyPlaneDepth = anchors.bodyDepth;
      state.bodyCalibrated = true;
      state.lastRecalSeq = recalSeq;
      state.phase = "waiting";
      state.hoverBaseline = null;
      state.hoverBodyRef = null;
      state.calmFrames = 0;
      state.pushSustainFrames = 0;
      state.effectivePush = 0;
      state.pushProgress = 0;
      state.prevActiveDepth = activeDepth;
    } else if (state.phase === "waiting") {
      // Gently adapt room wall & sitting torso plane ONLY while no hand is inside the active pad
      state.roomWallDepth = state.roomWallDepth * 0.92 + anchors.wallDepth * 0.08;
      state.bodyPlaneDepth = state.bodyPlaneDepth * 0.92 + anchors.bodyDepth * 0.08;
    }

    // Presence threshold separating empty background wall from a hand entering the pad
    const presenceEnter = clamp(
      Math.max(state.roomWallDepth + 0.14, state.bodyPlaneDepth - 0.14),
      0.24,
      0.72,
    );
    const presenceExit = Math.max(0.16, presenceEnter - 0.06);
    const frameJump = activeDepth - state.prevActiveDepth;
    const inCooldown = nowMs < state.cooldownUntilMs;

    if (inCooldown) {
      state.phase = "waiting";
      state.hoverBaseline = null;
      state.hoverBodyRef = null;
      state.calmFrames = 0;
      state.pushSustainFrames = 0;
      state.effectivePush = 0;
      state.pushProgress = 0;
    } else if (state.phase === "waiting") {
      state.hoverBaseline = null;
      state.hoverBodyRef = null;
      state.effectivePush = 0;
      state.pushProgress = 0;
      state.pushSustainFrames = 0;

      if (activeDepth >= presenceEnter) {
        // Hand just entered the pad laterally — enter settling lock so entry can NEVER auto-click!
        state.phase = "settling";
        state.hoverEnteredMs = nowMs;
        state.hoverBaseline = activeDepth;
        state.hoverBodyRef = state.liveBodyDepth;
        state.calmFrames = 0;
      }
    } else if (state.phase === "settling") {
      if (activeDepth < presenceExit) {
        state.phase = "waiting";
        state.hoverBaseline = null;
        state.hoverBodyRef = null;
        state.calmFrames = 0;
      } else {
        // Track temporal-filter ramp-up smoothly while lateral entry settles
        state.hoverBaseline = activeDepth;
        state.hoverBodyRef = state.liveBodyDepth;
        if (Math.abs(frameJump) < 0.045) {
          state.calmFrames += 1;
        } else {
          state.calmFrames = 0;
        }
        const elapsed = nowMs - state.hoverEnteredMs;
        if ((elapsed >= SETTLE_MIN_MS && state.calmFrames >= 2) || elapsed >= SETTLE_MAX_MS) {
          state.phase = "hovering";
          state.hoverBaseline = activeDepth;
          state.hoverBodyRef = state.liveBodyDepth;
          state.pushSustainFrames = 0;
        }
      }
      state.effectivePush = 0;
      state.pushProgress = 0;
    } else {
      // Phase is "hovering" or "pushing"
      if (activeDepth < presenceExit) {
        state.phase = "waiting";
        state.hoverBaseline = null;
        state.hoverBodyRef = null;
        state.pushSustainFrames = 0;
        state.effectivePush = 0;
        state.pushProgress = 0;
      } else if (
        state.phase === "hovering" &&
        frameJump > 0.16 &&
        state.prevActiveDepth < state.bodyPlaneDepth - 0.06
      ) {
        // Sharp silhouette discontinuity from behind body plane (e.g. hand sliding over mid-room chair)
        // -> re-settle rather than mistaking lateral entry for a forward push!
        state.phase = "settling";
        state.hoverEnteredMs = nowMs;
        state.hoverBaseline = activeDepth;
        state.hoverBodyRef = state.liveBodyDepth;
        state.calmFrames = 0;
        state.pushSustainFrames = 0;
        state.effectivePush = 0;
        state.pushProgress = 0;
      } else {
        let base = state.hoverBaseline ?? activeDepth;
        const hoverBody = state.hoverBodyRef ?? state.bodyPlaneDepth;

        // Follow pull-back smoothly downward so user can pull back & push again effortlessly;
        // freeze baseline completely as soon as hand pushes forward past +2.5%!
        const rawDelta = activeDepth - base;
        if (rawDelta < 0) {
          base += rawDelta * 0.25;
          state.hoverBaseline = base;
          state.hoverBodyRef = hoverBody * 0.8 + state.liveBodyDepth * 0.2;
        } else if (rawDelta < 0.025 && state.phase === "hovering") {
          base += rawDelta * 0.04;
          state.hoverBaseline = base;
        }

        const effectiveAnchor = Math.max(base, state.bodyPlaneDepth);
        const clickWall = Math.min(0.95, effectiveAnchor + pushDelta);
        state.clickWall = clickWall;

        // Combine direct forward surge with body-relative surge (immune to relative depth auto-exposure)
        const absPush = activeDepth - effectiveAnchor;
        const bodyRelPush =
          (activeDepth - state.liveBodyDepth) - (effectiveAnchor - hoverBody);
        const effectivePush = Math.max(absPush, Math.min(absPush + 0.06, bodyRelPush));
        state.effectivePush = Math.max(0, effectivePush);

        const requiredSpan = Math.max(0.05, clickWall - effectiveAnchor);
        state.pushProgress = clamp(state.effectivePush / requiredSpan, 0, 1);

        if (state.pushProgress >= 0.22) {
          state.phase = "pushing";
        } else {
          state.phase = "hovering";
        }

        // Strict Z-push trigger: genuine absolute rise AND full push span AND 2-frame debounce
        const meetsAbsoluteRise = activeDepth >= Math.min(0.94, effectiveAnchor + requiredSpan * 0.65);
        const meetsWall = state.effectivePush >= requiredSpan && meetsAbsoluteRise;

        if (meetsWall) {
          state.pushSustainFrames += 1;
          if (state.pushSustainFrames >= 2) {
            state.hits += 1;
            state.lastHitZone = state.activeZone;
            state.flashUntilMs = nowMs + 700;
            state.activeZone = (state.activeZone + 1) % ZONES.length;
            state.cooldownUntilMs = nowMs + POST_CLICK_COOLDOWN_MS;
            state.phase = "waiting";
            state.hoverBaseline = null;
            state.hoverBodyRef = null;
            state.calmFrames = 0;
            state.pushSustainFrames = 0;
            state.effectivePush = 0;
            state.pushProgress = 0;
          }
        } else {
          state.pushSustainFrames = 0;
        }
      }
    }

    // Keep clickWall preview fresh even while waiting/settling so the Z-ruler always shows where the wall sits
    if (state.phase === "waiting" || state.phase === "settling") {
      const previewAnchor = Math.max(state.hoverBaseline ?? state.bodyPlaneDepth, state.bodyPlaneDepth);
      state.clickWall = Math.min(0.95, previewAnchor + pushDelta);
    }

    state.prevActiveDepth = activeDepth;

    const activePct = Math.round(state.zoneDepths[state.activeZone] * 100);
    const bodyPct = Math.round(state.bodyPlaneDepth * 100);
    const wallPct = Math.round(state.clickWall * 100);
    const deltaPct = Math.round(state.effectivePush * 100);
    const needPct = Math.round(pushDelta * 100);
    const phaseLabel =
      state.phase === "waiting"
        ? "Move hand into pad"
        : state.phase === "settling"
          ? "Locking hover Z…"
          : state.phase === "hovering"
            ? "Hover locked · Push forward →"
            : `Pushing +${deltaPct}% / +${needPct}%`;

    return {
      statusLine: `Clicks: ${state.hits} · ${ZONES[state.activeZone].label} ${activePct}% (Body ${bodyPct}% · Wall ${wallPct}%) · ${phaseLabel}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, _frame, viewport) => {
    const { height: h, toPt } = viewport;
    const now = state.lastNowMs || performance.now();

    for (let i = 0; i < ZONES.length; i++) {
      const zone = ZONES[i];
      const pt = toPt(zone.x, zone.y);
      const depth = state.zoneDepths[i];
      const isTarget = i === state.activeZone;
      const isFlashing = state.lastHitZone === i && state.flashUntilMs > now;
      const r = isTarget ? 50 : 34;

      ctx.save();

      // Expanding emerald shockwave ripple on CLICK!
      if (isFlashing) {
        const t = 1 - Math.max(0, state.flashUntilMs - now) / 700;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r + t * 28, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(52, 211, 153, ${(1 - t) * 0.85})`;
        ctx.lineWidth = 3;
        ctx.stroke();
      }

      // Outer pad body & state-colored border
      const strokeColor = isFlashing
        ? "#34d399"
        : !isTarget
          ? "rgba(255, 255, 255, 0.22)"
          : state.phase === "pushing"
            ? "#facc15"
            : state.phase === "hovering"
              ? "#38bdf8"
              : state.phase === "settling"
                ? "#22d3ee"
                : "rgba(250, 204, 21, 0.72)";

      const fillColor = isFlashing
        ? "rgba(52, 211, 153, 0.36)"
        : !isTarget
          ? "rgba(8, 12, 20, 0.5)"
          : state.phase === "pushing"
            ? "rgba(250, 204, 21, 0.16)"
            : state.phase === "hovering"
              ? "rgba(56, 189, 248, 0.16)"
              : state.phase === "settling"
                ? "rgba(34, 211, 238, 0.14)"
                : "rgba(8, 12, 20, 0.56)";

      ctx.beginPath();
      if (isTarget && state.phase === "waiting" && !isFlashing) {
        ctx.setLineDash([6, 5]);
      }
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fillStyle = fillColor;
      ctx.fill();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = isTarget || isFlashing ? 2.6 : 1.2;
      ctx.stroke();
      ctx.setLineDash([]);

      // Inner push progress ring — ONLY grows when pushing forward past hover baseline (0% on hover!)
      if (isTarget && !isFlashing && state.pushProgress > 0.02) {
        const fillR = Math.max(6, (r - 4) * state.pushProgress);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, fillR, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(250, 204, 21, 0.32)";
        ctx.fill();

        // Crisp radial progress arc around perimeter
        ctx.beginPath();
        ctx.arc(
          pt.x,
          pt.y,
          r + 4,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * state.pushProgress,
        );
        ctx.strokeStyle = "#facc15";
        ctx.lineWidth = 3.5;
        ctx.stroke();
      }

      // Center primary readout
      ctx.textAlign = "center";
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 12px ui-monospace, monospace";
      if (isFlashing) {
        ctx.fillText("CLICK!", pt.x, pt.y + 4);
      } else if (isTarget && state.phase === "pushing") {
        ctx.fillText(`+${Math.round(state.effectivePush * 100)}%`, pt.x, pt.y + 2);
        ctx.fillStyle = "#fde68a";
        ctx.font = "600 9px ui-monospace, monospace";
        ctx.fillText("PUSH →", pt.x, pt.y + 15);
      } else if (isTarget && state.phase === "hovering") {
        ctx.fillStyle = "#bae6fd";
        ctx.font = "700 10.5px ui-monospace, monospace";
        ctx.fillText("HOVER", pt.x, pt.y - 1);
        ctx.fillStyle = "#38bdf8";
        ctx.font = "600 9px ui-monospace, monospace";
        ctx.fillText("PUSH →", pt.x, pt.y + 13);
      } else if (isTarget && state.phase === "settling") {
        ctx.fillStyle = "#a5f3fc";
        ctx.font = "600 9.5px ui-monospace, monospace";
        ctx.fillText("LOCKING Z", pt.x, pt.y + 3);
      } else {
        ctx.fillText(`${Math.round(depth * 100)}%`, pt.x, pt.y + 4);
      }

      // Pad title label underneath
      ctx.fillStyle = isTarget ? "#fde68a" : "rgba(255,255,255,0.58)";
      ctx.font = "600 9.5px ui-monospace, monospace";
      ctx.fillText(zone.label, pt.x, pt.y + r + 16);
      if (isTarget && state.phase === "waiting" && !isFlashing) {
        ctx.fillStyle = "rgba(255,255,255,0.68)";
        ctx.font = "500 9px ui-monospace, monospace";
        ctx.fillText("ENTER PAD FIRST", pt.x, pt.y + r + 29);
      }
      ctx.restore();
    }

    // Bottom-left Live Z-Axis Ruler HUD (WALL | BODY | HOVER | CLICK WALL | LIVE NEEDLE)
    const activeD = state.zoneDepths[state.activeZone];
    const cardX = 16;
    const cardY = h - 102;
    const cardW = 316;
    const cardH = 86;
    const barX = cardX + 14;
    const barY = cardY + 38;
    const barW = cardW - 28;
    const barH = 10;

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle =
      state.phase === "pushing"
        ? "rgba(250, 204, 21, 0.5)"
        : state.phase === "hovering"
          ? "rgba(56, 189, 248, 0.45)"
          : "rgba(255, 255, 255, 0.16)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, cardX, cardY, cardW, cardH, 12);
    strokeRoundRect(ctx, cardX, cardY, cardW, cardH, 12);

    // Header row
    const badgeColor =
      state.phase === "pushing"
        ? "#facc15"
        : state.phase === "hovering"
          ? "#38bdf8"
          : state.phase === "settling"
            ? "#22d3ee"
            : "#cbd5e1";
    const badgeText =
      state.phase === "pushing"
        ? `PUSHING ${Math.round(state.pushProgress * 100)}%`
        : state.phase === "hovering"
          ? "HOVER LOCKED · PUSH →"
          : state.phase === "settling"
            ? "LOCKING REST DEPTH…"
            : "MOVE HAND INTO PAD";
    ctx.fillStyle = "#fde68a";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(`Z-CLICKS: ${state.hits}`, barX, cardY + 20);
    ctx.fillStyle = badgeColor;
    ctx.textAlign = "right";
    ctx.fillText(badgeText, barX + barW, cardY + 20);
    ctx.textAlign = "left";

    // Z-Axis Track
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    fillRoundRect(ctx, barX, barY, barW, barH, 5);

    // Highlight active push zone (hover/body anchor -> clickWall)
    const anchorNorm = Math.max(state.hoverBaseline ?? state.bodyPlaneDepth, state.bodyPlaneDepth);
    const zoneStartX = barX + barW * clamp(anchorNorm, 0, 1);
    const zoneEndX = barX + barW * clamp(state.clickWall, 0, 1);
    if (zoneEndX > zoneStartX) {
      ctx.fillStyle = "rgba(250, 204, 21, 0.22)";
      ctx.fillRect(zoneStartX, barY, zoneEndX - zoneStartX, barH);
    }

    // Live pad depth bar
    ctx.fillStyle =
      state.phase === "pushing"
        ? "#facc15"
        : state.phase === "hovering"
          ? "#38bdf8"
          : "#64748b";
    fillRoundRect(ctx, barX, barY, Math.max(4, barW * clamp(activeD, 0, 1)), barH, 5);

    // Body plane tick (white)
    const bodyX = barX + barW * clamp(state.bodyPlaneDepth, 0, 1);
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    ctx.fillRect(bodyX - 1, barY - 4, 2, barH + 8);

    // Hover baseline tick (sky-blue) when locked
    if (state.hoverBaseline !== null) {
      const hoverX = barX + barW * clamp(state.hoverBaseline, 0, 1);
      ctx.fillStyle = "#38bdf8";
      ctx.fillRect(hoverX - 1.5, barY - 5, 3, barH + 10);
    }

    // Click wall tick (bright gold)
    const wallX = barX + barW * clamp(state.clickWall, 0, 1);
    ctx.fillStyle = "#facc15";
    ctx.fillRect(wallX - 1.5, barY - 6, 3, barH + 12);

    // Live needle dot
    const liveX = barX + barW * clamp(activeD, 0, 1);
    ctx.beginPath();
    ctx.arc(liveX, barY + barH * 0.5, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();

    // Bottom legend / numeric telemetry
    ctx.fillStyle = "#94a3b8";
    ctx.font = "9.5px ui-monospace, monospace";
    ctx.fillText(
      `PAD ${Math.round(activeD * 100)}% · BODY ${Math.round(state.bodyPlaneDepth * 100)}% · WALL ${Math.round(state.clickWall * 100)}%`,
      barX,
      cardY + 69,
    );
    ctx.textAlign = "right";
    ctx.fillStyle = state.effectivePush > 0.01 ? "#fde68a" : "#64748b";
    ctx.fillText(
      `ΔZ +${Math.round(state.effectivePush * 100)}% / +${Math.round(state.pushDelta * 100)}%`,
      barX + barW,
      cardY + 69,
    );
    ctx.restore();
  },
};
