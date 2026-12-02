/**
 * Study scorer `hold-stability`: does tracking hold steady while a hand is held still?
 * (e.g. hand-tremor's 20-second hold). Gold windows (from the original video):
 *   hold_still   a hand is in view and held as still as the person can
 *   hand_moving  a hand is in view and moving on purpose (repositioning, waving)
 *   no_hand      no hand is in view
 * Measures, from the trace's per-hand palm positions (live and replay rows both carry `hands[]`):
 *   holdCoveragePct    share of hold_still frames with a hand tracked
 *   holdDropoutFrames  hold_still frames with no hand
 *   holdJitterMilli    RMS frame-to-frame palm movement during holds (normalized units × 1000):
 *                      tracker noise plus the real tremor, so compare configs on the same footage
 *   phantomHandFrames  no_hand frames where a hand was reported
 */
import { SCORER_VERSION, extractTraceTimeSec, gradeOf } from "../in-out-matcher.mjs";

export const id = "hold-stability";

const kindAt = (windows, t) => windows.find((w) => t >= w.startSec && t <= w.endSec)?.kind ?? null;
const firstHand = (r) => (Array.isArray(r.hands) && r.hands.length ? r.hands[0] : null);

export function score({ traceRows, eventsJson = null }) {
  const windows = (eventsJson?.windows || [])
    .filter((w) => typeof w?.startSec === "number" && typeof w?.endSec === "number")
    .map((w) => ({ kind: String(w.kind), startSec: w.startSec, endSec: w.endSec }));
  let holdFrames = 0;
  let holdTracked = 0;
  let noHandFrames = 0;
  let phantom = 0;
  let sq = 0;
  let steps = 0;
  let prev = null;
  for (const r of traceRows || []) {
    const t = extractTraceTimeSec(r);
    if (t === null) continue;
    const kind = kindAt(windows, t);
    const h = firstHand(r);
    const n = Number(r.handsCount ?? (Array.isArray(r.hands) ? r.hands.length : 0));
    if (kind === "hold_still") {
      holdFrames++;
      if (n > 0 && h) {
        holdTracked++;
        if (prev && prev.kind === "hold_still") {
          const d = Math.hypot(h.cx - prev.cx, h.cy - prev.cy);
          sq += d * d;
          steps++;
        }
        prev = { kind, cx: h.cx, cy: h.cy };
      } else prev = null;
    } else {
      prev = null;
      if (kind === "no_hand") {
        noHandFrames++;
        if (n > 0) phantom++;
      }
    }
  }
  const coverage = holdFrames ? Number(((holdTracked / holdFrames) * 100).toFixed(2)) : null;
  const jitter = steps ? Number((Math.sqrt(sq / steps) * 1000).toFixed(3)) : null;
  const phantomPct = noHandFrames ? (phantom / noHandFrames) * 100 : 0;
  const composite =
    coverage === null ? null : Number(Math.max(0, Math.min(100, coverage - Math.min(30, (jitter ?? 0) * 2) - Math.min(30, phantomPct))).toFixed(2));
  return {
    scorer: id,
    scorerVersion: SCORER_VERSION,
    labelMode: "event_windows",
    composite,
    grade: gradeOf(composite),
    metrics: {
      holdFrames,
      holdCoveragePct: coverage,
      holdDropoutFrames: holdFrames - holdTracked,
      holdJitterMilli: jitter,
      noHandFrames,
      phantomHandFrames: phantom,
    },
    coverage: { hold: holdFrames > 0, no_hand: noHandFrames > 0 },
  };
}

export function pool(results) {
  const sum = (k) => results.reduce((a, r) => a + Number(r?.metrics?.[k] ?? 0), 0);
  const holdFrames = sum("holdFrames");
  const dropout = sum("holdDropoutFrames");
  const jit = results.map((r) => r?.metrics?.holdJitterMilli).filter((x) => typeof x === "number");
  return {
    clipCount: results.length,
    holdFrames,
    holdDropoutFrames: dropout,
    holdCoveragePct: holdFrames ? Number((((holdFrames - dropout) / holdFrames) * 100).toFixed(2)) : null,
    holdJitterMilli: jit.length ? Number((jit.reduce((a, b) => a + b, 0) / jit.length).toFixed(3)) : null,
    phantomHandFrames: sum("phantomHandFrames"),
    coverage: { hold: holdFrames > 0, no_hand: sum("noHandFrames") > 0 },
    scorerVersion: SCORER_VERSION,
  };
}

export function toWorkstation(result, traceRows, { eventsJson = null } = {}) {
  const windows = (eventsJson?.windows || []).map((w) => ({ kind: String(w.kind), startSec: w.startSec, endSec: w.endSec }));
  // Lane in gold's own words: a tracked hand inside a hand window agrees with it; no hand reads no_hand;
  // a hand during a no_hand window reads hand_present (a phantom).
  const segs = [];
  const speed = [];
  const perWindow = windows.map(() => ({ frames: 0, tracked: 0 }));
  let cur = null;
  let prev = null;
  for (const r of traceRows || []) {
    const t = extractTraceTimeSec(r);
    if (t === null) continue;
    const tracked = Number(r.handsCount ?? (Array.isArray(r.hands) ? r.hands.length : 0)) > 0;
    const wi = windows.findIndex((w) => t >= w.startSec && t <= w.endSec);
    const gold = wi >= 0 ? windows[wi].kind : null;
    if (wi >= 0) {
      perWindow[wi].frames++;
      if (tracked) perWindow[wi].tracked++;
    }
    const state = !tracked ? "no_hand" : gold && gold !== "no_hand" ? gold : "hand_present";
    if (!cur || cur.kind !== state) {
      if (cur) segs.push(cur);
      cur = { start: t, end: t, kind: state };
    } else cur.end = t;
    const h = firstHand(r);
    if (h && prev) speed.push([t, Number((Math.hypot(h.cx - prev.cx, h.cy - prev.cy) * 1000).toFixed(3))]);
    prev = h ? { cx: h.cx, cy: h.cy } : null;
  }
  if (cur) segs.push(cur);
  const rows = windows.map((w, i) => {
    const pw = perWindow[i];
    const pct = pw.frames ? (w.kind === "no_hand" ? 1 - pw.tracked / pw.frames : pw.tracked / pw.frames) * 100 : 0;
    return {
      segId: `WIN-${String(i + 1).padStart(2, "0")}`,
      kind: w.kind,
      idealInSec: w.startSec,
      idealOutSec: w.endSec,
      actualInSec: w.startSec,
      actualOutSec: w.endSec,
      inDeltaMs: null,
      outDeltaMs: null,
      verdict: pct >= 98 ? "MATCH" : pct >= 80 ? "PARTIAL" : "MISSED",
      note: `${pct.toFixed(1)}% ${w.kind === "no_hand" ? "clear" : "tracked"}`,
    };
  });
  return {
    lanes: [{ id: "actual", label: "Hand tracked", segments: segs }],
    ticks: [],
    curves: [{ label: "palm movement (×1000)", points: speed }],
    rows,
  };
}
