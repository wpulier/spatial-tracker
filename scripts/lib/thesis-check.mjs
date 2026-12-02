/**
 * Thesis check: was the tinker's explanation right?
 *
 * The goal gate answers "is this candidate better and safe to ship?". This answers a
 * different, faster question: "did the trial change exactly what the thesis said it would,
 * and nothing else?". A fix can raise a score for the wrong reason; this catches that.
 *
 * A thesis file is written BEFORE the run:
 * {
 *   "id": "face-occlusion-dismiss",
 *   "observed": "what the footage shows",
 *   "thesis":   "why it happens",
 *   "trial":    "what the candidate changes to test it",
 *   "metric":   "phantomDismisses",            // optional default for --hypothesis
 *   "predict": {
 *     "vanish": [{ "clip": "<datasetId>", "kind": "dismiss", "fromSec": 46.0, "toSec": 47.6 }],
 *     "appear": [],
 *     "stillFires": ["dismiss"]                // real (labelled) events that must keep firing
 *   },
 *   "toleranceSec": 0.25
 * }
 *
 * Verdicts, most severe first:
 *   OBSERVATION_NOT_REPRODUCED  the baseline replay doesn't show what the thesis explains
 *   NO_EFFECT                   the trial changed nothing at all
 *   BROKE_REAL_EVENTS           real labelled events that fired before no longer fire
 *   MISSED_TARGET               the predicted events did not vanish/appear
 *   SIDE_EFFECTS                the target moved, but so did behavior outside the predicted windows
 *   CONSISTENT_UNTESTED         target moved, nothing else did, but this footage has no real events
 *                               of that kind, so nothing here could have contradicted the thesis
 *   SUPPORTED                   target moved, nothing else did, and real events of that kind still fire
 */

const POINT_KINDS = ["select", "dismiss"];
const WINDOW_PAD_SEC = 0.35; // same padding the event-window scorer uses for hits

export function slimTraceRows(trace) {
  return (trace || []).map((r) => ({
    frame: r.frame,
    t: Number(r.videoTimeSec),
    state: r.predictedState,
    selectSeq: Number(r.selectSeq ?? 0),
    deselectSeq: Number(r.deselectSeq ?? 0),
    via: r.connectionLabel || r.gesture || null,
  }));
}

/** Discrete select/dismiss firings from a replay trace. */
export function extractPointEvents(rows) {
  const events = [];
  let sel = 0;
  let dis = 0;
  for (const r of rows || []) {
    if (r.selectSeq > sel) {
      events.push({ kind: "select", t: r.t, frame: r.frame, via: r.via });
      sel = r.selectSeq;
    }
    if (r.deselectSeq > dis) {
      events.push({ kind: "dismiss", t: r.t, frame: r.frame, via: r.via });
      dis = r.deselectSeq;
    }
  }
  return events;
}

/** Event- and frame-level differences between a baseline and a candidate replay of one clip. */
export function diffClip(baseRows, candRows, tolSec = 0.25) {
  const baseEv = extractPointEvents(baseRows);
  const candEv = extractPointEvents(candRows);
  const usedCand = new Set();
  const removed = [];
  const moved = [];
  for (const b of baseEv) {
    let best = -1;
    let bestDt = Infinity;
    candEv.forEach((c, i) => {
      if (usedCand.has(i) || c.kind !== b.kind) return;
      const dt = Math.abs(c.t - b.t);
      if (dt <= tolSec && dt < bestDt) {
        best = i;
        bestDt = dt;
      }
    });
    if (best < 0) removed.push(b);
    else {
      usedCand.add(best);
      if (candEv[best].frame !== b.frame) moved.push({ ...b, toT: candEv[best].t, dtSec: Number((candEv[best].t - b.t).toFixed(3)) });
    }
  }
  const added = candEv.filter((_, i) => !usedCand.has(i));

  // Frame-level: where did the predicted interaction state (pan/zoom/rest...) change at all?
  const stateChanges = [];
  const n = Math.min(baseRows.length, candRows.length);
  let cur = null;
  for (let i = 0; i < n; i++) {
    const b = baseRows[i];
    const c = candRows[i];
    if (b.state !== c.state) {
      if (cur && cur.toFrame === b.frame - 1 && cur.from === b.state && cur.to === c.state) {
        cur.toFrame = b.frame;
        cur.toSec = b.t;
        cur.frames++;
      } else {
        if (cur) stateChanges.push(cur);
        cur = { fromSec: b.t, toSec: b.t, fromFrame: b.frame, toFrame: b.frame, frames: 1, from: b.state, to: c.state };
      }
    } else if (cur) {
      stateChanges.push(cur);
      cur = null;
    }
  }
  if (cur) stateChanges.push(cur);
  return { baseEvents: baseEv, candEvents: candEv, removed, added, moved, stateChanges };
}

function inWindow(t, w, pad = 0) {
  return t >= w.fromSec - pad && t <= w.toSec + pad;
}

/** Real events: labelled select/dismiss windows that the baseline hit, and whether the candidate still does. */
function realEventStatus(windows, baseEv, candEv) {
  const out = [];
  for (const w of windows || []) {
    const kind = String(w.kind || "").toLowerCase();
    if (!POINT_KINDS.includes(kind)) continue;
    const win = { fromSec: Number(w.startSec), toSec: Number(w.endSec) };
    const baseHit = baseEv.some((e) => e.kind === kind && inWindow(e.t, win, WINDOW_PAD_SEC));
    const candHit = candEv.some((e) => e.kind === kind && inWindow(e.t, win, WINDOW_PAD_SEC));
    out.push({ kind, ...win, baseHit, candHit });
  }
  return out;
}

const MEANING = {
  OBSERVATION_NOT_REPRODUCED: "The baseline replay doesn't show what the thesis explains, so this footage can't test it.",
  NO_EFFECT: "The trial changed nothing, so it doesn't touch the cause the thesis names.",
  BROKE_REAL_EVENTS: "Real events that fired before no longer fire. The trial is too broad, whatever the thesis says.",
  MISSED_TARGET: "The predicted events did not change. The thesis is wrong, or the trial doesn't do what the thesis says.",
  SIDE_EFFECTS: "The predicted change happened, but behavior also changed where the thesis said it wouldn't.",
  CONSISTENT_UNTESTED:
    "The predicted change happened and nothing else moved, but this footage has no real events that the trial could have broken. Record them before trusting it.",
  SUPPORTED: "The predicted change happened, nothing else moved, and real events of the same kind still fire.",
};

/**
 * @param thesis parsed thesis file
 * @param clips  [{ id, baseRows, candRows, windows }] for every scored clip
 */
export function judgeThesis(thesis, clips) {
  const tol = Number(thesis.toleranceSec ?? 0.25);
  const predict = thesis.predict || {};
  const vanish = predict.vanish || [];
  const appear = predict.appear || [];
  const stillFires = (predict.stillFires || []).map((k) => String(k).toLowerCase());
  const byId = new Map(clips.map((c) => [c.id, c]));
  const diffs = new Map(clips.map((c) => [c.id, diffClip(c.baseRows, c.candRows, tol)]));

  const predictions = [];
  for (const [type, list] of [["vanish", vanish], ["appear", appear]]) {
    for (const p of list) {
      const d = diffs.get(p.clip);
      const row = { type, clip: p.clip, kind: p.kind, fromSec: p.fromSec, toSec: p.toSec };
      if (!d) {
        predictions.push({ ...row, status: "clip_not_scored", baseline: 0, candidate: 0 });
        continue;
      }
      const baseIn = d.baseEvents.filter((e) => e.kind === p.kind && inWindow(e.t, p)).length;
      const candIn = d.candEvents.filter((e) => e.kind === p.kind && inWindow(e.t, p)).length;
      let status;
      if (type === "vanish") {
        status = baseIn === 0 ? "not_reproduced" : candIn === 0 ? "held" : candIn < baseIn ? "partial" : "failed";
      } else {
        status = baseIn > 0 ? "not_reproduced" : candIn > 0 ? "held" : "failed";
      }
      predictions.push({ ...row, status, baseline: baseIn, candidate: candIn });
    }
  }

  const windowsFor = (clipId) => [...vanish, ...appear].filter((p) => p.clip === clipId);
  const unpredicted = [];
  let anyChange = false;
  const realLost = [];
  const realHitsByKind = Object.fromEntries(POINT_KINDS.map((k) => [k, 0]));
  for (const [clipId, d] of diffs) {
    const wins = windowsFor(clipId);
    const changes = [
      ...d.removed.map((e) => ({ what: `${e.kind} removed`, t: e.t, kind: e.kind, at: e.t })),
      ...d.added.map((e) => ({ what: `${e.kind} added`, t: e.t, kind: e.kind, at: e.t })),
      ...d.moved.map((e) => ({ what: `${e.kind} moved ${e.dtSec > 0 ? "+" : ""}${e.dtSec}s`, t: e.t, kind: e.kind, at: e.t })),
    ];
    if (changes.length || d.stateChanges.length) anyChange = true;
    for (const ch of changes) {
      const covered = wins.some((w) => w.kind === ch.kind && inWindow(ch.at, w, tol));
      if (!covered) unpredicted.push({ clip: clipId, what: ch.what, atSec: Number(ch.at.toFixed(2)) });
    }
    for (const s of d.stateChanges) {
      const covered = wins.some((w) => s.toSec >= w.fromSec - tol && s.fromSec <= w.toSec + tol);
      if (!covered) {
        unpredicted.push({
          clip: clipId,
          what: `state ${s.from} → ${s.to} for ${s.frames} frame(s)`,
          atSec: Number(s.fromSec.toFixed(2)),
        });
      }
    }
    const real = realEventStatus(byId.get(clipId)?.windows, d.baseEvents, d.candEvents);
    for (const r of real) {
      if (r.baseHit) realHitsByKind[r.kind]++;
      if (r.baseHit && !r.candHit && stillFires.includes(r.kind)) {
        realLost.push({ clip: clipId, kind: r.kind, fromSec: r.fromSec, toSec: r.toSec });
      }
    }
  }

  const targetKinds = [...new Set([...vanish, ...appear].map((p) => String(p.kind).toLowerCase()))];
  const untested = [];
  for (const k of targetKinds) {
    if (!stillFires.includes(k)) {
      untested.push(`the thesis doesn't name real ${k} events that must keep firing (predict.stillFires)`);
    } else if (realHitsByKind[k] === 0) {
      untested.push(`no real ${k} the baseline catches in the scored footage, so the trial had nothing to break`);
    }
  }

  let verdict;
  if (!predictions.length) verdict = "OBSERVATION_NOT_REPRODUCED";
  else if (predictions.some((p) => p.status === "not_reproduced" || p.status === "clip_not_scored")) verdict = "OBSERVATION_NOT_REPRODUCED";
  else if (!anyChange) verdict = "NO_EFFECT";
  else if (realLost.length) verdict = "BROKE_REAL_EVENTS";
  else if (predictions.some((p) => p.status !== "held")) verdict = "MISSED_TARGET";
  else if (unpredicted.length) verdict = "SIDE_EFFECTS";
  else if (untested.length) verdict = "CONSISTENT_UNTESTED";
  else verdict = "SUPPORTED";

  return {
    thesisId: thesis.id || null,
    verdict,
    meaning: MEANING[verdict],
    predictions,
    unpredictedChanges: unpredicted,
    realEventsLost: realLost,
    realEventsCaughtByBaseline: realHitsByKind,
    untestedBecause: untested,
    clips: [...diffs].map(([id, d]) => ({
      id,
      removed: d.removed.map((e) => ({ kind: e.kind, atSec: e.t, via: e.via })),
      added: d.added.map((e) => ({ kind: e.kind, atSec: e.t, via: e.via })),
      moved: d.moved.map((e) => ({ kind: e.kind, atSec: e.t, dtSec: e.dtSec })),
      stateChangeRanges: d.stateChanges.length,
      stateChangeFrames: d.stateChanges.reduce((a, s) => a + s.frames, 0),
    })),
  };
}
