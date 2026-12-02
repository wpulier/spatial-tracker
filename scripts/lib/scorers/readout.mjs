/**
 * Study scorer `readout`: does the app's own per-frame verdict (src/core/readout.ts) say what the
 * benchmark says should happen, and which limits would make it agree? docs/QA_STUDIES.md › "Readouts".
 *
 * Trace rows carry `readout` frames (one per readout id: {verdict, reason, subjects[{id, reason,
 * checks[{id, value, limit{op,start,hold}}]}], checks[]}), recorded live or produced by driving the app
 * with prepared footage. Benchmark windows (events.json, approved or hypothetical) say what should be
 * true over a stretch of video. A window's kind maps to an expectation:
 *   default  kind "ok" / "green" / "pass" / "good" → the readout says ok; any other kind → that reason
 *            (e.g. "turned", "moving", "too-far"; "-" and "_" are the same)
 *   options.expect  { "<kind>": { ok?: bool, reason?: string | string[], verdict?: string } }
 * Options: readoutId (which readout, default the first seen), okVerdicts (default GREEN/OK/PASS),
 * okReasons (default ok), expect.
 *
 * Metrics (frames inside benchmark windows, one per readout evaluation):
 *   agreementPct     frames whose readout matches the window's expectation
 *   falseOkPct       frames the readout called ok inside a window that shouldn't be ok (lets bad data through)
 *   falseBlockPct    frames the readout blocked inside an ok window (stops a good take)
 *   flipsPerMin      verdict/reason changes inside windows, per minute (flicker)
 *   medianSettleMs   from a window's start to the readout first agreeing
 *   checks           each check's values per window kind (p5/p50/p95) and, where the kinds separate,
 *                    a suggested limit halfway between them ("tuning from the numbers")
 * With no benchmark windows it reports the readout alone (verdict mix, value ranges) and no grade.
 */
import { SCORER_VERSION, extractTraceTimeSec, gradeOf } from "../in-out-matcher.mjs";

export const id = "readout";

const OK_KINDS = new Set(["ok", "green", "pass", "good"]);
const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/_/g, "-");

/** One entry per readout evaluation: {t, frame}, deduped by seq, time from the first row carrying it. */
export function readoutFrames(traceRows, readoutId = null) {
  const out = [];
  const seen = new Set();
  let wanted = readoutId;
  for (const r of traceRows || []) {
    const t = typeof r?.readout?.t === "number" ? r.readout.t : extractTraceTimeSec(r);
    const list = Array.isArray(r?.readout) ? r.readout : r?.readout ? [r.readout] : [];
    for (const f of list) {
      if (!f || typeof f !== "object") continue;
      if (!wanted) wanted = f.id || "readout";
      if ((f.id || "readout") !== wanted) continue;
      const key = f.seq ?? `${t}`;
      if (seen.has(key) || t === null) continue;
      seen.add(key);
      out.push({ t, frame: f });
    }
  }
  return { id: wanted, frames: out.sort((a, b) => a.t - b.t) };
}

function isOk(frame, opts) {
  const okVerdicts = (opts.okVerdicts || ["GREEN", "OK", "PASS"]).map(norm);
  const okReasons = (opts.okReasons || ["ok"]).map(norm);
  if (frame.reason != null && frame.reason !== "") return okReasons.includes(norm(frame.reason));
  return okVerdicts.includes(norm(frame.verdict));
}

function expectationFor(kind, opts) {
  const e = opts.expect?.[kind] ?? opts.expect?.[norm(kind)];
  if (e) return { ...e, reason: e.reason == null ? null : [].concat(e.reason).map(norm) };
  return OK_KINDS.has(norm(kind)) ? { ok: true } : { reason: [norm(kind)] };
}

function matches(frame, e, opts) {
  if (typeof e.ok === "boolean" && isOk(frame, opts) !== e.ok) return false;
  if (e.verdict && norm(frame.verdict) !== norm(e.verdict)) return false;
  if (e.reason?.length) {
    const reasons = [frame.reason, ...(frame.subjects || []).map((s) => s?.reason)].map(norm);
    if (!e.reason.some((r) => reasons.includes(r))) return false;
  }
  return true;
}

const expectsOk = (e) => e.ok === true || (e.ok === undefined && !e.reason?.length);

function stats(values) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0, p5: null, p50: null, p95: null };
  const q = (p) => v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))];
  const r = (x) => Number(x.toFixed(4));
  return { n: v.length, p5: r(q(0.05)), p50: r(q(0.5)), p95: r(q(0.95)) };
}

function allChecks(frame) {
  const out = [];
  for (const c of frame.checks || []) out.push(c);
  for (const s of frame.subjects || []) for (const c of s?.checks || []) out.push(c);
  return out;
}

/** Per check: values per kind, the limit it ran with, and where an ok kind and each other kind separate. */
function checkTable(entries) {
  // entries: [{kind, expectOk, frame}]
  const byCheck = new Map();
  for (const { kind, expectOk, frame } of entries) {
    for (const c of allChecks(frame)) {
      if (!c?.id) continue;
      const rec = byCheck.get(c.id) || { limit: null, unit: c.unit || "", kinds: new Map(), okKinds: new Set() };
      if (c.limit) rec.limit = c.limit;
      if (!rec.kinds.has(kind)) rec.kinds.set(kind, []);
      rec.kinds.get(kind).push(c.value);
      if (expectOk) rec.okKinds.add(kind);
      byCheck.set(c.id, rec);
    }
  }
  const out = {};
  for (const [cid, rec] of byCheck) {
    const byKind = {};
    for (const [k, vals] of rec.kinds) byKind[k] = stats(vals);
    const okVals = [...rec.okKinds].flatMap((k) => rec.kinds.get(k) || []);
    const ok = stats(okVals);
    const vsKinds = {};
    if (rec.limit && ok.n) {
      for (const [k, vals] of rec.kinds) {
        if (rec.okKinds.has(k)) continue;
        const bad = stats(vals);
        if (!bad.n) continue;
        const high = rec.limit.op === ">=" || rec.limit.op === ">"; // ok values sit above the limit
        const okEdge = high ? ok.p5 : ok.p95;
        const badEdge = high ? bad.p95 : bad.p5;
        const separable = high ? badEdge < okEdge : badEdge > okEdge;
        vsKinds[k] = {
          ...bad,
          separable,
          suggestedStart: separable ? Number(((okEdge + badEdge) / 2).toFixed(4)) : null,
          note: separable
            ? `${cid} ${rec.limit.op} ${Number(((okEdge + badEdge) / 2).toFixed(3))} separates ok (${high ? "p5" : "p95"} ${okEdge}) from ${k} (${high ? "p95" : "p5"} ${badEdge}); it runs with ${rec.limit.start}`
            : `${cid} overlaps between ok and ${k}: this check alone can't tell them apart`,
        };
      }
    }
    out[cid] = { unit: rec.unit, limit: rec.limit, ok, byKind, vsKinds };
  }
  return out;
}

export function score({ traceRows, eventsJson = null, options = {} }) {
  const opts = options || {};
  const { id: readoutId, frames } = readoutFrames(traceRows, opts.readoutId);
  const windows = (eventsJson?.windows || [])
    .filter((w) => typeof w?.startSec === "number" && typeof w?.endSec === "number")
    .map((w) => ({ kind: String(w.kind), startSec: w.startSec, endSec: w.endSec }))
    .sort((a, b) => a.startSec - b.startSec);
  const base = { scorer: id, scorerVersion: SCORER_VERSION, labelMode: "event_windows", readoutId, readoutFrames: frames.length };
  if (!frames.length) {
    return { ...base, composite: null, grade: null, metrics: { frames: 0 }, coverage: { readout: false }, note: "No readout frames in this trace (the app didn't push any while it ran)." };
  }
  if (!windows.length) {
    const verdicts = {};
    const reasons = {};
    for (const { frame } of frames) {
      verdicts[frame.verdict] = (verdicts[frame.verdict] || 0) + 1;
      reasons[frame.reason ?? "-"] = (reasons[frame.reason ?? "-"] || 0) + 1;
    }
    let flips = 0;
    for (let i = 1; i < frames.length; i++) if (`${frames[i].frame.verdict}|${frames[i].frame.reason}` !== `${frames[i - 1].frame.verdict}|${frames[i - 1].frame.reason}`) flips++;
    const minutes = Math.max(1e-6, (frames.at(-1).t - frames[0].t) / 60);
    return {
      ...base,
      composite: null,
      grade: null,
      metrics: { frames: frames.length, verdicts, reasons, flipsPerMin: Number((flips / minutes).toFixed(2)) },
      checks: checkTable(frames.map(({ frame }) => ({ kind: "all", expectOk: false, frame }))),
      coverage: { readout: true, benchmark: false },
      note: "No benchmark windows: the readout on its own, without a grade.",
    };
  }
  const entries = [];
  const perKind = {};
  const settle = [];
  let missedWindows = 0;
  let flips = 0;
  let windowSec = 0;
  let okFramesExpected = 0;
  let notOkFramesExpected = 0;
  let falseOk = 0;
  let falseBlock = 0;
  let matched = 0;
  const rows = [];
  windows.forEach((w, wi) => {
    const e = expectationFor(w.kind, opts);
    const inside = frames.filter((f) => f.t >= w.startSec && f.t <= w.endSec);
    windowSec += w.endSec - w.startSec;
    const pk = (perKind[w.kind] ||= { frames: 0, matched: 0 });
    let first = null;
    let m = 0;
    let wf = 0;
    for (let i = 0; i < inside.length; i++) {
      const { t, frame } = inside[i];
      const ok = matches(frame, e, opts);
      entries.push({ kind: w.kind, expectOk: expectsOk(e), frame });
      pk.frames++;
      if (ok) {
        pk.matched++;
        m++;
        if (first === null) first = t;
      }
      if (expectsOk(e)) {
        okFramesExpected++;
        if (!isOk(frame, opts)) falseBlock++;
      } else {
        notOkFramesExpected++;
        if (isOk(frame, opts)) {
          falseOk++;
          wf++;
        }
      }
      if (i > 0 && `${frame.verdict}|${frame.reason}` !== `${inside[i - 1].frame.verdict}|${inside[i - 1].frame.reason}`) flips++;
    }
    matched += m;
    if (first === null) missedWindows++;
    else settle.push(Math.round((first - w.startSec) * 1000));
    const pct = inside.length ? (m / inside.length) * 100 : 0;
    rows.push({
      segId: `WIN-${String(wi + 1).padStart(2, "0")}`,
      kind: w.kind,
      idealInSec: w.startSec,
      idealOutSec: w.endSec,
      actualInSec: first,
      actualOutSec: inside.length ? inside.at(-1).t : null,
      inDeltaMs: first === null ? null : Math.round((first - w.startSec) * 1000),
      outDeltaMs: null,
      verdict: !inside.length ? "MISSED" : pct >= 90 ? "MATCH" : pct >= 50 ? "PARTIAL" : wf ? "FALSE OK" : "MISSED",
      note: `${pct.toFixed(0)}% agree${wf ? ` · ${wf} frame(s) let through as ok` : ""}`,
    });
  });
  const inWindows = entries.length;
  settle.sort((a, b) => a - b);
  const agreementPct = inWindows ? Number(((matched / inWindows) * 100).toFixed(2)) : null;
  const falseOkPct = notOkFramesExpected ? Number(((falseOk / notOkFramesExpected) * 100).toFixed(2)) : 0;
  const falseBlockPct = okFramesExpected ? Number(((falseBlock / okFramesExpected) * 100).toFixed(2)) : 0;
  const flipsPerMin = windowSec > 0 ? Number((flips / (windowSec / 60)).toFixed(2)) : 0;
  for (const k of Object.keys(perKind)) perKind[k].agreementPct = perKind[k].frames ? Number(((perKind[k].matched / perKind[k].frames) * 100).toFixed(2)) : null;
  const composite =
    agreementPct === null ? null : Number(Math.max(0, Math.min(100, agreementPct - 0.5 * falseOkPct - Math.min(20, 2 * flipsPerMin))).toFixed(2));
  const noSubjectFrames = entries.filter(({ kind, frame }) => !["no-hand", "no-subject", "none"].includes(norm(kind)) && frame.subjects && !frame.subjects.length).length;
  const res = {
    ...base,
    composite,
    grade: gradeOf(composite),
    metrics: {
      frames: inWindows,
      noSubjectFrames,
      matched,
      agreementPct,
      falseOkFrames: falseOk,
      falseOkPct,
      falseBlockFrames: falseBlock,
      falseBlockPct,
      flipsPerMin,
      missedWindows,
      medianSettleMs: settle.length ? settle[Math.floor(settle.length / 2)] : null,
      perKind,
    },
    checks: checkTable(entries),
    rows,
    coverage: { readout: true, benchmark: true, ok: okFramesExpected > 0, notOk: notOkFramesExpected > 0 },
  };
  res.diagnosis = diagnose(res);
  if (noSubjectFrames > 0.1 * inWindows) {
    res.diagnosis.unshift({
      layer: "perception",
      evidence: `${noSubjectFrames} of ${inWindows} frames inside benchmark windows had nothing tracked.`,
      try: "Model / camera: compare hand models (models axis), check framing and light; nothing downstream can be right without detection.",
    });
  }
  return res;
}

/**
 * Why the readout disagrees with the benchmark, by layer, with what to try next. Layers, cheapest first:
 *   perception  the tracker didn't see what was there (no subject in frames that should have one): model / camera
 *   limit       a check's values separate the kinds but its limit sits on the wrong side: a config change
 *   signal      no check separates the kinds: the readout needs a different measurement (an algorithm change)
 *   logic       values and limits are fine but the verdict flickers or settles late: hysteresis / timing logic
 *   benchmark   most frames disagree in a way no layer explains: check the benchmark itself first
 */
export function diagnose(result) {
  const out = [];
  const m = result?.metrics || {};
  if (!m.frames) return out;
  const checks = result.checks || {};
  const perKind = m.perKind || {};
  const separatingFor = (kind) =>
    Object.entries(checks)
      .map(([cid, c]) => ({ cid, c, v: c.vsKinds?.[kind] }))
      .filter((x) => x.v);
  for (const [kind, pk] of Object.entries(perKind)) {
    if (pk.agreementPct === null || pk.agreementPct >= 90) continue;
    const isOkKind = OK_KINDS.has(norm(kind));
    if (!isOkKind) {
      const rows = separatingFor(kind);
      const fixable = rows.filter((x) => x.v.separable);
      if (fixable.length) {
        for (const { cid, c, v } of fixable) {
          if (!c.limit) continue;
          // Judge against the looser of the two limits: once running, the hold limit is the one in effect.
          const high = c.limit.op.startsWith(">");
          const hold = typeof c.limit.hold === "number" ? c.limit.hold : c.limit.start;
          const loosest = high ? Math.min(c.limit.start, hold) : Math.max(c.limit.start, hold);
          const badEdge = high ? v.p95 : v.p5;
          const wrongSide = high ? badEdge >= loosest : badEdge <= loosest;
          if (!wrongSide) continue;
          const holdSuggest = Number(((badEdge + v.suggestedStart) / 2).toFixed(4));
          out.push({
            layer: "limit",
            kind,
            check: cid,
            evidence: `${kind}: ${cid} reads ${v.p5}–${v.p95} (p5–p95) and passes its limit ${c.limit.op} ${c.limit.start}${hold !== c.limit.start ? ` / hold ${hold}` : ""}; ok reads ${c.ok.p5}–${c.ok.p95}`,
            try: `Config: set ${cid} start limit to ~${v.suggestedStart} and hold limit to ~${holdSuggest}, then re-run on the same footage.`,
          });
        }
      } else if (rows.length) {
        out.push({
          layer: "signal",
          kind,
          evidence: `No check separates ok from ${kind} (${rows.map((x) => x.cid).join(", ")} all overlap).`,
          try: `Algorithm: the readout can't tell ${kind} from ok with what it measures. Write a thesis (what would distinguish them), add a measurement on a branch, and run it on this footage (sim-live or --candidate-src) against the same benchmark.`,
        });
      }
    } else if (pk.agreementPct < 90) {
      out.push({
        layer: "limit",
        kind,
        evidence: `${kind}: the readout blocked ${(100 - pk.agreementPct).toFixed(0)}% of frames that should pass.`,
        try: "Config: find the check that fails in these frames (value ranges per kind above) and loosen it toward the ok p5/p95, or widen its hold limit.",
      });
    }
  }
  if (m.flipsPerMin > 6) {
    out.push({
      layer: "logic",
      evidence: `The verdict changes ${m.flipsPerMin}× a minute inside benchmark windows (flicker).`,
      try: "Logic: widen the gap between start and hold limits, or hold a verdict for a minimum time before changing it.",
    });
  }
  if (typeof m.medianSettleMs === "number" && m.medianSettleMs > 800) {
    out.push({
      layer: "logic",
      evidence: `It takes ${m.medianSettleMs} ms (median) after a window starts for the readout to agree.`,
      try: "Logic: shorten the averaging window or the peak-hold time that delays the verdict.",
    });
  }
  if (m.missedWindows && m.missedWindows === Object.values(perKind).length) {
    out.push({
      layer: "benchmark",
      evidence: "The readout never agrees with any benchmark window.",
      try: "Check the benchmark first: do the window kinds map to the readout's reasons (scorer options `expect`), and are the windows on the right part of the video?",
    });
  }
  return out;
}

export function pool(results) {
  const sum = (k) => results.reduce((a, r) => a + Number(r?.metrics?.[k] ?? 0), 0);
  const frames = sum("frames");
  return {
    clipCount: results.length,
    frames,
    agreementPct: frames ? Number(((sum("matched") / frames) * 100).toFixed(2)) : null,
    falseOkFrames: sum("falseOkFrames"),
    falseBlockFrames: sum("falseBlockFrames"),
    missedWindows: sum("missedWindows"),
    coverage: { readout: frames > 0 },
    scorerVersion: SCORER_VERSION,
  };
}

/** Human-readable tuning lines from a result (console and report header). */
export function tuningLines(result) {
  const lines = [];
  for (const d of result?.diagnosis || []) lines.push(`[${d.layer}] ${d.evidence} → ${d.try}`);
  for (const [cid, c] of Object.entries(result?.checks || {})) {
    const lim = c.limit ? `runs with ${c.limit.op} ${c.limit.start}${typeof c.limit.hold === "number" ? ` / hold ${c.limit.hold}` : ""}` : "no limit";
    const kinds = Object.entries(c.byKind)
      .map(([k, s]) => `${k} p5 ${s.p5} · p50 ${s.p50} · p95 ${s.p95} (n ${s.n})`)
      .join("; ");
    lines.push(`${cid}${c.unit ? ` (${c.unit})` : ""}: ${lim}. ${kinds}`);
    for (const v of Object.values(c.vsKinds || {})) lines.push(`  → ${v.note}`);
  }
  return lines;
}

export function toWorkstation(result, traceRows, { options = {} } = {}) {
  const { frames } = readoutFrames(traceRows, options?.readoutId || result?.readoutId);
  const segs = [];
  let cur = null;
  for (const { t, frame } of frames) {
    const state = frame.reason && !isOk(frame, options || {}) ? norm(frame.reason) : isOk(frame, options || {}) ? "ok" : norm(frame.verdict);
    if (!cur || cur.kind !== state) {
      if (cur) segs.push(cur);
      cur = { start: t, end: t, kind: state };
    } else cur.end = t;
  }
  if (cur) segs.push(cur);
  const ticks = [];
  for (let i = 1; i < frames.length; i++) {
    if (frames[i].frame.verdict !== frames[i - 1].frame.verdict) ticks.push({ tSec: frames[i].t, kind: `→ ${frames[i].frame.verdict}` });
  }
  // A curve per check (first subject's, or top-level), with its start limit as a flat line.
  const curves = [];
  const t0 = frames[0]?.t ?? 0;
  const t1 = frames.at(-1)?.t ?? 0;
  const keys = new Map();
  for (const { frame } of frames) {
    const subj = frame.subjects?.[0];
    for (const c of [...(frame.checks || []), ...(subj?.checks || [])]) if (c?.id && !keys.has(c.id)) keys.set(c.id, c.limit || null);
  }
  for (const [cid, limit] of [...keys].slice(0, 6)) {
    const pts = [];
    for (const { t, frame } of frames) {
      const subj = frame.subjects?.[0];
      const c = [...(frame.checks || []), ...(subj?.checks || [])].find((x) => x?.id === cid);
      if (c && typeof c.value === "number" && Number.isFinite(c.value)) pts.push([t, Number(c.value.toFixed(4))]);
    }
    if (pts.length) curves.push({ label: cid, points: pts });
    if (limit && typeof limit.start === "number") curves.push({ label: `${cid} limit ${limit.op} ${limit.start}`, points: [[t0, limit.start], [t1, limit.start]] });
  }
  return { lanes: [{ id: "actual", label: "Readout says", segments: segs }], ticks, curves, rows: result?.rows || [] };
}
