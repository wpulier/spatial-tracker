/**
 * Study scorer `aim-hand`: with two hands up, does the cursor stay on the hand the operator means?
 * Gold windows (from the original video, the operator's own hands):
 *   aim_left / aim_right   the operator means to aim with that hand
 *   aim_none               neither hand is meant to aim
 *
 * Which hand the cursor follows is decided by position, frame to frame (the palm nearest the
 * pointer, kept as the same hand by continuity), so the headline numbers don't depend on how a
 * model labels handedness:
 *   handoversPerMin       the cursor switching hands inside one aiming window (the "flip"), per minute
 *   stabilityPct          share of each aiming window spent on its dominant hand (mean across windows)
 *   handoverMisses        deliberate handovers (aim_left → aim_right) the cursor didn't follow within 1.5 s
 *   medianHandoverMs      how long the deliberate ones took
 * Reported separately: labelledHandPct, whether the dominant hand was the labelled one, assuming hand
 * models label handedness for a mirrored (selfie) view; it depends on that convention per model.
 */
import { SCORER_VERSION, extractTraceTimeSec, gradeOf } from "../in-out-matcher.mjs";

export const id = "aim-hand";
const AIM = new Set(["aim_left", "aim_right"]);
const EDGE_SEC = 0.3;

function personSide(handedness, mirror) {
  const h = String(handedness || "").toLowerCase();
  if (h !== "left" && h !== "right") return null;
  return mirror ? h : h === "left" ? "right" : "left";
}

/** Per row: which hand (A/B, continuity-tracked) the pointer follows, and switch events. */
function followTrack(traceRows) {
  const out = [];
  let prevPos = null;
  let label = "A";
  for (const r of traceRows || []) {
    const t = extractTraceTimeSec(r);
    if (t === null) continue;
    const p = r.pointerNorm;
    const hands = Array.isArray(r.hands) ? r.hands.filter((h) => typeof h?.cx === "number") : [];
    if (!p || !hands.length) {
      out.push({ t, hand: null, switched: false });
      continue;
    }
    const nearest = (pt) => hands.reduce((best, h) => (Math.hypot(h.cx - pt.x, h.cy - pt.y) < Math.hypot(best.cx - pt.x, best.cy - pt.y) ? h : best));
    const followed = nearest(p);
    let switched = false;
    if (prevPos && hands.length >= 2) {
      const same = nearest({ x: prevPos.cx, y: prevPos.cy });
      if (same !== followed) {
        label = label === "A" ? "B" : "A";
        switched = true;
      }
    }
    prevPos = { cx: followed.cx, cy: followed.cy };
    out.push({ t, hand: label, switched, handedness: followed.handedness });
  }
  return out;
}

export function score({ traceRows, eventsJson = null, mirror = 1 }) {
  const windows = (eventsJson?.windows || [])
    .filter((w) => typeof w?.startSec === "number" && typeof w?.endSec === "number")
    .map((w) => ({ kind: String(w.kind), startSec: w.startSec, endSec: w.endSec }))
    .sort((a, b) => a.startSec - b.startSec);
  const track = followTrack(traceRows);
  let aimFrames = 0;
  let aimSec = 0;
  let unintended = 0;
  const stab = [];
  let labelledHits = 0;
  let labelledTotal = 0;
  for (const w of windows.filter((x) => AIM.has(x.kind))) {
    // Window edges (±0.3 s) belong to the handover in or out, not to the window's stability.
    const inside = track.filter((f) => f.t > w.startSec + EDGE_SEC && f.t < w.endSec - EDGE_SEC && f.hand);
    if (!inside.length) continue;
    aimFrames += inside.length;
    aimSec += w.endSec - w.startSec;
    unintended += inside.filter((f) => f.switched).length;
    const counts = inside.reduce((m, f) => ((m[f.hand] = (m[f.hand] || 0) + 1), m), {});
    const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    stab.push((counts[dominant] / inside.length) * 100);
    const want = w.kind === "aim_left" ? "left" : "right";
    for (const f of inside) {
      if (f.hand !== dominant) continue;
      const side = personSide(f.handedness, mirror);
      if (side) {
        labelledTotal++;
        if (side === want) labelledHits++;
      }
    }
  }
  const lat = [];
  let expectedHandovers = 0;
  let handoverMisses = 0;
  for (let i = 1; i < windows.length; i++) {
    const a = windows[i - 1];
    const b = windows[i];
    if (!AIM.has(a.kind) || !AIM.has(b.kind) || a.kind === b.kind) continue;
    expectedHandovers++;
    const sw = track.find((f) => f.switched && f.t >= b.startSec - 0.5 && f.t <= b.startSec + 1.5);
    if (sw) lat.push(Math.round((sw.t - b.startSec) * 1000));
    else handoverMisses++;
  }
  lat.sort((x, y) => x - y);
  const stabilityPct = stab.length ? Number((stab.reduce((x, y) => x + y, 0) / stab.length).toFixed(2)) : null;
  const handoversPerMin = aimSec > 0 ? Number((unintended / (aimSec / 60)).toFixed(3)) : null;
  const missRate = expectedHandovers ? handoverMisses / expectedHandovers : 0;
  const composite =
    stabilityPct === null ? null : Number(Math.max(0, Math.min(100, stabilityPct - 10 * (handoversPerMin ?? 0) - 20 * missRate)).toFixed(2));
  return {
    scorer: id,
    scorerVersion: SCORER_VERSION,
    labelMode: "event_windows",
    composite,
    grade: gradeOf(composite),
    metrics: {
      aimFrames,
      aimSeconds: Number(aimSec.toFixed(2)),
      unintendedHandovers: unintended,
      handoversPerMin,
      stabilityPct,
      expectedHandovers,
      handoverMisses,
      medianHandoverMs: lat.length ? lat[Math.floor(lat.length / 2)] : null,
      labelledHandPct: labelledTotal ? Number(((labelledHits / labelledTotal) * 100).toFixed(2)) : null,
    },
    coverage: { aim: aimFrames > 0, handover: expectedHandovers > 0 },
  };
}

export function pool(results) {
  const sum = (k) => results.reduce((a, r) => a + Number(r?.metrics?.[k] ?? 0), 0);
  const aimSeconds = sum("aimSeconds");
  const stab = results.map((r) => r?.metrics?.stabilityPct).filter((x) => typeof x === "number");
  return {
    clipCount: results.length,
    aimSeconds,
    unintendedHandovers: sum("unintendedHandovers"),
    handoversPerMin: aimSeconds > 0 ? Number((sum("unintendedHandovers") / (aimSeconds / 60)).toFixed(3)) : null,
    stabilityPct: stab.length ? Number((stab.reduce((a, b) => a + b, 0) / stab.length).toFixed(2)) : null,
    expectedHandovers: sum("expectedHandovers"),
    handoverMisses: sum("handoverMisses"),
    coverage: { aim: aimSeconds > 0, handover: sum("expectedHandovers") > 0 },
    scorerVersion: SCORER_VERSION,
  };
}

export function toWorkstation(result, traceRows, { eventsJson = null } = {}) {
  const windows = (eventsJson?.windows || []).map((w) => ({ kind: String(w.kind), startSec: w.startSec, endSec: w.endSec }));
  const track = followTrack(traceRows);
  // In gold's words: inside an aiming window, frames on the window's dominant hand read as that window's
  // kind and the rest as "flipped"; outside, "aim_none".
  const dominantByWindow = windows.map((w) => {
    const counts = {};
    for (const f of track) if (f.hand && f.t > w.startSec + EDGE_SEC && f.t < w.endSec - EDGE_SEC) counts[f.hand] = (counts[f.hand] || 0) + 1;
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  });
  const segs = [];
  let cur = null;
  for (const f of track) {
    const wi = windows.findIndex((w) => f.t >= w.startSec && f.t <= w.endSec);
    const w = wi >= 0 ? windows[wi] : null;
    const state = !f.hand ? "no_aim" : w && AIM.has(w.kind) ? (f.hand === dominantByWindow[wi] ? w.kind : "flipped") : "aim_none";
    if (!cur || cur.kind !== state) {
      if (cur) segs.push(cur);
      cur = { start: f.t, end: f.t, kind: state };
    } else cur.end = f.t;
  }
  if (cur) segs.push(cur);
  const rows = windows.map((w, i) => {
    const inside = track.filter((f) => f.hand && f.t > w.startSec + EDGE_SEC && f.t < w.endSec - EDGE_SEC);
    const flips = inside.filter((f) => f.switched).length;
    const onDominant = inside.filter((f) => f.hand === dominantByWindow[i]).length;
    const pct = inside.length ? (onDominant / inside.length) * 100 : 0;
    return {
      segId: `WIN-${String(i + 1).padStart(2, "0")}`,
      kind: w.kind,
      idealInSec: w.startSec,
      idealOutSec: w.endSec,
      actualInSec: inside[0]?.t ?? null,
      actualOutSec: inside.at(-1)?.t ?? null,
      inDeltaMs: null,
      outDeltaMs: null,
      verdict: !AIM.has(w.kind) ? "MATCH" : flips > 0 ? "FLICKER" : pct >= 95 ? "MATCH" : inside.length ? "PARTIAL" : "MISSED",
      note: AIM.has(w.kind) ? `${pct.toFixed(1)}% on one hand, ${flips} flip(s)` : "",
    };
  });
  return {
    lanes: [{ id: "actual", label: "Hand the cursor followed", segments: segs }],
    ticks: track.filter((f) => f.switched).map((f) => ({ tSec: f.t, kind: "handover" })),
    curves: [],
    rows,
  };
}
