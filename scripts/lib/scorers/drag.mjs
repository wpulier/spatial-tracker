/**
 * Study scorer `drag`: does pinch-and-drag work? Takes hold on every pinch, doesn't drop mid-drag, and the
 * dragged thing sits still while the hand does. For any app that grabs with a pinch (Gym stacks, Telescope's
 * sky pan, ...). docs/QA_STUDIES.md › §9.
 *
 * Gold windows, from the original video:
 *   grab   thumb and index touch → part (one per pinch attempt). Optional "hand": "left"|"right" and
 *          "nearFace": true break the results down by condition.
 *   hold   inside a grab, the hand held still (placing).
 *   aim    open hand moving the cursor on purpose (in most stacks the open hand IS the aim gesture):
 *          nothing should grab or close while aiming.
 *   rest   hand lowered / out of the tracked zone, or deliberately doing nothing.
 *   (aliases: drag = grab, place = hold, open = aim)
 * From the trace (live, replay or sim-live rows): controls.pinchActive (or a grab gesture / the pan channel),
 * blockReason (why a pinch was refused), pointerNorm (what the person sees move), handsCount.
 *
 * Metrics:
 *   takeHoldRate      grabs the app took hold of within 0.6 s of the pinch, %
 *   medianTakeHoldMs  pinch → app grabbing
 *   missedGrabs       grabs never taken, with the block reasons seen while the pinch was refused
 *   drops             grabbing → not grabbing inside a pinch (≥100 ms), i.e. the drag let go on its own
 *   holdJitterMilli   RMS frame-to-frame pointer movement while the hand is held still (×1000, normalized),
 *                     median across holds (one odd hold can't swing it; holdJitterMaxMilli shows the worst)
 *   holdSpreadMilli   how far the pointer wanders from where it rests during a hold (×1000), median across holds
 *   falseGrabs        grabs that started while aiming or at rest (after a window's first 0.3 s, so a release
 *                     settling isn't one), split as falseGrabsAim / falseGrabsRest. A grab starting in the last
 *                     0.3 s before a labelled grab and held into it is that grab taken early (the fingers often
 *                     touch a frame or two before the labelled IN), not a false grab; earlyTakes counts them
 *   unintendedCloses  close / dismiss actions fired inside any labelled window (none of them asks for one; an
 *                     open palm held to aim can trip an open-palm-hold close)
 *   byCondition       missed / taken per hand, per nearFace, and per hand × nearFace cell ("hand:left & nearFace:yes")
 */
import { SCORER_VERSION as MATCHER_VERSION, extractTraceTimeSec, gradeOf } from "../in-out-matcher.mjs";

export const id = "drag";
// drag.2: a grab taken just before a labelled grab and held into it is an early take, not a false grab.
const SCORER_VERSION = `${MATCHER_VERSION}+drag.2`;

const KIND = { grab: "grab", drag: "grab", hold: "hold", place: "hold", aim: "aim", open: "aim", rest: "rest" };
const TAKE_HOLD_SEC = 0.6;
const REST_GRACE_SEC = 0.3;
const DROP_MIN_SEC = 0.1;

function frames(traceRows) {
  const out = [];
  for (const r of traceRows || []) {
    const t = extractTraceTimeSec(r);
    if (t === null) continue;
    const c = r.controls || {};
    const active = Boolean(c.pinchActive ?? (r.gesture === "grab-pan" || r.activeChannel === "pan"));
    out.push({
      t,
      active,
      block: r.blockReason || null,
      hands: Number(r.handsCount ?? (Array.isArray(r.hands) ? r.hands.length : 0)),
      p: r.pointerNorm && typeof r.pointerNorm.x === "number" ? r.pointerNorm : null,
      closeSeq: Number(r.deselectSeq ?? r.dismissSeq ?? 0),
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

const TOUCH_SEC = 0.05;

/**
 * Labelled windows, with each pinch as one grab window. Labels can nest a hold inside a grab, or (in a
 * contiguous labelling where every second has exactly one label) lay grab | hold | grab side by side:
 * touching or overlapping grab/hold segments that contain a grab are one pinch, from first touch to release.
 * Kinds the scorer doesn't know (e.g. "unclear") are left out.
 */
function windowsOf(eventsJson) {
  const ws = (eventsJson?.windows || [])
    .filter((w) => typeof w?.startSec === "number" && typeof w?.endSec === "number" && KIND[String(w.kind).toLowerCase()])
    .map((w) => ({ ...w, kind: KIND[String(w.kind).toLowerCase()] }))
    .sort((a, b) => a.startSec - b.startSec);
  const pinchParts = ws.filter((w) => w.kind === "grab" || w.kind === "hold");
  const pinches = [];
  let run = null;
  for (const w of pinchParts) {
    if (run && w.startSec <= run.endSec + TOUCH_SEC) {
      run.endSec = Math.max(run.endSec, w.endSec);
      run.parts.push(w);
    } else {
      if (run) pinches.push(run);
      run = { startSec: w.startSec, endSec: w.endSec, parts: [w] };
    }
  }
  if (run) pinches.push(run);
  const grabs = pinches
    .filter((r) => r.parts.some((p) => p.kind === "grab"))
    .map((r) => {
      const first = r.parts.find((p) => p.kind === "grab");
      const { kind, startSec, endSec, ...attrs } = first;
      return { ...attrs, kind: "grab", startSec: r.startSec, endSec: r.endSec };
    });
  return [...grabs, ...ws.filter((w) => w.kind !== "grab")].sort((a, b) => a.startSec - b.startSec);
}

const within = (fs, a, b) => fs.filter((f) => f.t >= a && f.t <= b);
const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);
const round = (x, d = 2) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toFixed(d)));

function grabResult(w, fs) {
  const inside = within(fs, w.startSec, w.endSec);
  const take = within(fs, w.startSec - 0.15, Math.min(w.endSec, w.startSec + TAKE_HOLD_SEC)).find((f) => f.active) || null;
  const firstActive = inside.find((f) => f.active) || take;
  let drops = 0;
  if (firstActive) {
    let offSince = null;
    for (const f of within(fs, firstActive.t, w.endSec - 0.15)) {
      if (!f.active) {
        if (offSince === null) offSince = f.t;
      } else {
        if (offSince !== null && f.t - offSince >= DROP_MIN_SEC) drops++;
        offSince = null;
      }
    }
    if (offSince !== null && w.endSec - 0.15 - offSince >= DROP_MIN_SEC) drops++;
  }
  const refused = inside.filter((f) => !f.active && f.t >= w.startSec + 0.1);
  const blockReasons = {};
  for (const f of refused) {
    const k = f.block || (f.hands === 0 ? "no hand tracked" : "no reason given");
    blockReasons[k] = (blockReasons[k] || 0) + 1;
  }
  const activePct = inside.length ? (inside.filter((f) => f.active).length / inside.length) * 100 : 0;
  return {
    took: Boolean(take),
    takeHoldMs: take ? Math.max(0, Math.round((take.t - w.startSec) * 1000)) : null,
    everActive: Boolean(firstActive),
    drops,
    activePct: round(activePct, 1),
    blockReasons,
    handsLostFrames: inside.filter((f) => f.hands === 0).length,
  };
}

function holdResult(w, fs) {
  const pts = within(fs, w.startSec, w.endSec).filter((f) => f.p);
  if (pts.length < 3) return { jitter: null, spread: null, n: pts.length };
  let sq = 0;
  for (let i = 1; i < pts.length; i++) sq += (pts[i].p.x - pts[i - 1].p.x) ** 2 + (pts[i].p.y - pts[i - 1].p.y) ** 2;
  const mx = pts.reduce((a, f) => a + f.p.x, 0) / pts.length;
  const my = pts.reduce((a, f) => a + f.p.y, 0) / pts.length;
  const spread = Math.max(...pts.map((f) => Math.hypot(f.p.x - mx, f.p.y - my)));
  return { jitter: Math.sqrt(sq / (pts.length - 1)) * 1000, spread: spread * 1000, n: pts.length };
}

export function score({ traceRows, eventsJson = null }) {
  const fs = frames(traceRows);
  const wins = windowsOf(eventsJson);
  const grabs = wins.filter((w) => w.kind === "grab");
  const holds = wins.filter((w) => w.kind === "hold");
  const rests = wins.filter((w) => w.kind === "rest");
  const aims = wins.filter((w) => w.kind === "aim");
  const base = { scorer: id, scorerVersion: SCORER_VERSION, labelMode: "event_windows" };
  if (!grabs.length && !holds.length && !rests.length && !aims.length) {
    return { ...base, composite: null, grade: null, metrics: { frames: fs.length }, coverage: { grab: false, hold: false, aim: false, rest: false } };
  }
  const g = grabs.map((w) => ({ w, r: grabResult(w, fs) }));
  const h = holds.map((w) => ({ w, r: holdResult(w, fs) }));
  let falseGrabsRest = 0;
  let falseGrabsAim = 0;
  let restActiveFrames = 0;
  let earlyTakes = 0;
  for (const w of [...rests, ...aims]) {
    // A grab still releasing as the window begins isn't a new grab: only onsets after a short grace count.
    const inside = within(fs, w.startSec, w.endSec);
    // The mirror at the window's end: a grab starting in its last REST_GRACE_SEC and held into the labelled
    // grab that follows is that grab, taken a frame or two before the labelled touch.
    const next = grabs.find((g) => Math.abs(g.startSec - w.endSec) < 1e-6);
    const heldInto = (i) => {
      if (!next || inside[i].t < w.endSec - REST_GRACE_SEC) return false;
      for (let k = i; k < inside.length; k++) if (!inside[k].active) return false;
      const after = fs.find((f) => f.t >= next.startSec);
      return Boolean(after?.active);
    };
    let early = null;
    let n = 0;
    for (let i = 1; i < inside.length; i++) {
      if (inside[i].t >= w.startSec + REST_GRACE_SEC && inside[i].active && !inside[i - 1].active) {
        if (heldInto(i)) {
          early = inside[i].t;
          earlyTakes++;
        } else n++;
      }
    }
    restActiveFrames += inside.filter((f) => f.active && f.t >= w.startSec + REST_GRACE_SEC && (early === null || f.t < early)).length;
    if (w.kind === "aim") falseGrabsAim += n;
    else falseGrabsRest += n;
  }
  const falseGrabs = falseGrabsRest + falseGrabsAim;
  // Nothing in a drag study asks for a close: every close fired inside a labelled window is unintended.
  let unintendedCloses = 0;
  for (const w of wins) {
    const inside = within(fs, w.startSec, w.endSec);
    for (let i = 1; i < inside.length; i++) if (inside[i].closeSeq > inside[i - 1].closeSeq) unintendedCloses += inside[i].closeSeq - inside[i - 1].closeSeq;
  }
  const taken = g.filter((x) => x.r.took).length;
  const takeHoldRate = grabs.length ? (taken / grabs.length) * 100 : null;
  const drops = g.reduce((a, x) => a + x.r.drops, 0);
  const jit = h.map((x) => x.r.jitter).filter((x) => x !== null);
  const spr = h.map((x) => x.r.spread).filter((x) => x !== null);
  const blockReasons = {};
  for (const x of g.filter((x) => !x.r.took)) for (const [k, n] of Object.entries(x.r.blockReasons)) blockReasons[k] = (blockReasons[k] || 0) + n;
  const byCondition = {};
  for (const x of g) {
    const hand = `hand:${x.w.hand || "unknown"}`;
    const face = `nearFace:${x.w.nearFace ? "yes" : "no"}`;
    // Each condition alone, and the hand × nearFace cell, so "left hand fails" and "near the face fails" can be told apart.
    for (const key of [hand, face, `${hand} & ${face}`]) {
      const c = (byCondition[key] ||= { grabs: 0, taken: 0, drops: 0 });
      c.grabs++;
      if (x.r.took) c.taken++;
      c.drops += x.r.drops;
    }
  }
  for (const c of Object.values(byCondition)) c.takeHoldRate = round((c.taken / c.grabs) * 100, 1);
  const holdJitterMilli = median(jit);
  const dropsPerGrab = grabs.length ? drops / grabs.length : 0;
  const composite =
    takeHoldRate === null
      ? null
      : round(Math.max(0, Math.min(100, takeHoldRate - Math.min(30, 20 * dropsPerGrab) - Math.min(20, 2 * (holdJitterMilli ?? 0)) - Math.min(20, 5 * falseGrabs) - Math.min(20, 5 * unintendedCloses))));
  const result = {
    ...base,
    composite,
    grade: gradeOf(composite),
    metrics: {
      grabsExpected: grabs.length,
      grabsTaken: taken,
      missedGrabs: grabs.length - taken,
      takeHoldRate: round(takeHoldRate, 1),
      medianTakeHoldMs: median(g.map((x) => x.r.takeHoldMs).filter((x) => x !== null)),
      drops,
      dropsPerGrab: round(dropsPerGrab, 3),
      holds: holds.length,
      holdJitterMilli: round(holdJitterMilli, 3),
      holdJitterMaxMilli: round(jit.length ? Math.max(...jit) : null, 3),
      holdSpreadMilli: round(median(spr), 2),
      holdSpreadMaxMilli: round(spr.length ? Math.max(...spr) : null, 2),
      falseGrabs,
      falseGrabsAim,
      falseGrabsRest,
      unintendedCloses,
      aims: aims.length,
      restActiveFrames,
      earlyTakes,
      blockReasons,
      byCondition,
    },
    coverage: { grab: grabs.length > 0, hold: holds.length > 0, aim: aims.length > 0, rest: rests.length > 0 },
    rows: [
      ...g.map(({ w, r }) => ({
        kind: "grab",
        idealInSec: w.startSec,
        idealOutSec: w.endSec,
        actualInSec: r.takeHoldMs === null ? null : round(w.startSec + r.takeHoldMs / 1000, 3),
        actualOutSec: null,
        inDeltaMs: r.takeHoldMs,
        outDeltaMs: null,
        verdict: !r.took ? (r.everActive ? "LATE" : "MISSED") : r.drops ? "DROPPED" : "MATCH",
        note:
          [w.hand ? `${w.hand} hand` : null, w.nearFace ? "near face" : null, `${r.activePct}% grabbing`, r.drops ? `${r.drops} drop(s)` : null]
            .filter(Boolean)
            .join(" · ") +
          (Object.keys(r.blockReasons).length ? ` · refused: ${Object.entries(r.blockReasons).map(([k, n]) => `${k} ×${n}`).join(", ")}` : ""),
      })),
      ...h.map(({ w, r }) => ({
        kind: "hold",
        idealInSec: w.startSec,
        idealOutSec: w.endSec,
        actualInSec: null,
        actualOutSec: null,
        inDeltaMs: null,
        outDeltaMs: null,
        verdict: r.jitter === null ? "MISSED" : r.jitter <= 1.5 ? "MATCH" : r.jitter <= 4 ? "PARTIAL" : "FLICKER",
        note: r.jitter === null ? "no pointer" : `jitter ${r.jitter.toFixed(2)} · spread ${r.spread.toFixed(1)} (×1000)`,
      })),
    ]
      .sort((a, b) => a.idealInSec - b.idealInSec)
      .map((row, i) => ({ segId: `WIN-${String(i + 1).padStart(2, "0")}`, ...row })),
  };
  result.diagnosis = diagnose(result);
  return result;
}

/** Which layer the misses point at, and what to try (docs/QA_STUDIES.md §12). */
export function diagnose(result) {
  const m = result?.metrics || {};
  const out = [];
  if (!m.grabsExpected && !m.holds) return out;
  const reasons = Object.entries(m.blockReasons || {}).sort((a, b) => b[1] - a[1]);
  if (m.missedGrabs) {
    const [top, n] = reasons[0] || [];
    if (top === "no hand tracked") {
      out.push({ layer: "perception", evidence: `${m.missedGrabs} grab(s) never taken; while refused, the hand wasn't tracked (${n} frames).`, try: "Model / camera: compare hand models (models axis), check framing near the face." });
    } else if (top && top !== "no reason given") {
      out.push({ layer: "logic", evidence: `${m.missedGrabs} grab(s) never taken; the app refused them as "${top}" (${n} frames).`, try: `Find the rule behind "${top}" and test loosening it (a setting if it is one, else a code candidate with a thesis).` });
    } else {
      out.push({ layer: "signal", evidence: `${m.missedGrabs} grab(s) never taken, with no refusal reason recorded.`, try: "Check the pinch signal (pinchThreshold, pinch ratio) on these grabs: a settings axis on pinchThreshold first." });
    }
  }
  for (const [cond, c] of Object.entries(m.byCondition || {})) {
    if (c.grabs >= 2 && c.takeHoldRate !== null && c.takeHoldRate < 80 && (m.takeHoldRate ?? 100) - c.takeHoldRate >= 15) {
      out.push({ layer: "perception", evidence: `Grabs with ${cond.replace(/:/g, " = ")} took hold ${c.takeHoldRate}% vs ${m.takeHoldRate}% overall.`, try: "Record more of this condition (footage request) and compare models / the face-occlusion rule on it." });
    }
  }
  if ((m.dropsPerGrab ?? 0) > 0.1) {
    out.push({ layer: "logic", evidence: `${m.drops} drop(s) across ${m.grabsExpected} grabs: the drag let go while the fingers were still pinched.`, try: "Pinch release hysteresis / hold grace: a settings axis on the release threshold or grace time." });
  }
  if ((m.holdJitterMilli ?? 0) > 1.5) {
    out.push({ layer: "signal", evidence: `The pointer moves ${m.holdJitterMilli} (×1000 per frame, RMS) while the hand is held still.`, try: "Smoothing while grabbed: a settings axis on the kinematic filter; if smoothing adds too much lag, a code candidate (deadband / adaptive filter while pinched)." });
  }
  if (m.falseGrabs) {
    out.push({
      layer: "limit",
      evidence: `${m.falseGrabs} grab(s) started while not pinching (${m.falseGrabsAim ?? 0} while aiming, ${m.falseGrabsRest ?? 0} at rest).`,
      try: "Raise the pinch threshold or require a short dwell before grabbing.",
    });
  }
  if (m.unintendedCloses) {
    out.push({
      layer: "logic",
      evidence: `${m.unintendedCloses} close/dismiss action(s) fired, and nothing in this study asked for one.`,
      try: "Binding conflict: if close is an open-palm hold, aiming with an open palm can trip it. Try close on swipe-away, or off, as a bindings/settings axis.",
    });
  }
  return out;
}

export function pool(results) {
  const sum = (k) => results.reduce((a, r) => a + Number(r?.metrics?.[k] ?? 0), 0);
  const mean = (k) => {
    const xs = results.map((r) => r?.metrics?.[k]).filter((x) => typeof x === "number");
    return xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length, 3) : null;
  };
  const grabs = sum("grabsExpected");
  const jit = results.map((r) => r?.metrics?.holdJitterMilli).filter((x) => typeof x === "number");
  return {
    unintendedCloses: sum("unintendedCloses"),
    holdSpreadMilli: mean("holdSpreadMilli"),
    medianTakeHoldMs: mean("medianTakeHoldMs"),
    clipCount: results.length,
    grabsExpected: grabs,
    grabsTaken: sum("grabsTaken"),
    missedGrabs: sum("missedGrabs"),
    takeHoldRate: grabs ? round((sum("grabsTaken") / grabs) * 100, 1) : null,
    drops: sum("drops"),
    holdJitterMilli: jit.length ? round(jit.reduce((a, b) => a + b, 0) / jit.length, 3) : null,
    falseGrabs: sum("falseGrabs"),
    coverage: { grab: grabs > 0, hold: sum("holds") > 0 },
    scorerVersion: SCORER_VERSION,
  };
}

export function toWorkstation(result, traceRows) {
  const fs = frames(traceRows);
  const segs = [];
  let cur = null;
  for (const f of fs) {
    const state = f.active ? "grabbing" : f.block ? `refused: ${f.block}` : f.hands === 0 ? "no hand" : "idle";
    if (!cur || cur.kind !== state) {
      if (cur) segs.push(cur);
      cur = { start: f.t, end: f.t, kind: state };
    } else cur.end = f.t;
  }
  if (cur) segs.push(cur);
  const speed = [];
  for (let i = 1; i < fs.length; i++) {
    if (fs[i].p && fs[i - 1].p) speed.push([fs[i].t, round(Math.hypot(fs[i].p.x - fs[i - 1].p.x, fs[i].p.y - fs[i - 1].p.y) * 1000, 3)]);
  }
  const ticks = [];
  for (let i = 1; i < fs.length; i++) if (fs[i].active !== fs[i - 1].active) ticks.push({ tSec: fs[i].t, kind: fs[i].active ? "grab" : "release" });
  return {
    lanes: [{ id: "actual", label: "App grabbing", segments: segs }],
    ticks,
    curves: [{ label: "pointer movement per frame (×1000)", points: speed }],
    rows: result?.rows || [],
  };
}

/**
 * The gate a drag study uses when it has no goal file (Gym studies). Written before any results, from what
 * the person said was wrong: pinches not taking hold first, then jitter while placing.
 * - A config is better if it improves a target by its minimum gain on the footage it's judged on:
 *   missedGrabs by at least one grab, or holdJitterMilli by at least 15% (and 0.05).
 * - Guards, none may get worse: missed grabs, drops, false grabs, unintended closes (by any amount);
 *   hold jitter (> 10%), hold spread (> 15%), median time to take hold (> 60 ms, about two frames).
 */
export const defaultGate = {
  targets: ["missedGrabs", "holdJitterMilli"],
  goal: (base) => {
    const rel = (k, f, floor = 0) => Math.max(floor, Number(base?.[k] ?? 0) * f);
    return {
      hypothesisMetrics: {
        missedGrabs: { direction: "lower", minGain: 1, requiresCoverage: ["grab"] },
        holdJitterMilli: { direction: "lower", minGain: rel("holdJitterMilli", 0.15, 0.05), requiresCoverage: ["hold"] },
      },
      hardChecks: [
        { id: "missed-grabs", metric: "missedGrabs", op: "<=", minRegressionMargin: 0 },
        { id: "drops", metric: "drops", op: "<=", minRegressionMargin: 0 },
        { id: "false-grabs", metric: "falseGrabs", op: "<=", minRegressionMargin: 0 },
        { id: "unintended-closes", metric: "unintendedCloses", op: "<=", minRegressionMargin: 0 },
        { id: "hold-jitter", metric: "holdJitterMilli", op: "<=", minRegressionMargin: rel("holdJitterMilli", 0.1) },
        { id: "hold-spread", metric: "holdSpreadMilli", op: "<=", minRegressionMargin: rel("holdSpreadMilli", 0.15) },
        { id: "take-hold-time", metric: "medianTakeHoldMs", op: "<=", minRegressionMargin: 60 },
      ],
    };
  },
};
