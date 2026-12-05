/**
 * Settings experiments that are equal to live (docs/REPLAY_FIDELITY.md): every config is the clip's engine tape
 * replayed with that config's settings, judged on two halves of the gold footage.
 *
 * - Reference: the clip's tape-bearing run (as-recorded, else the newest sim-live), proven EXACT first. No
 *   exact reference, no experiment on that clip.
 * - A config's changes are the difference between the reference run's settings and the config's. If any of
 *   them acts before the engine (models, mirror, preprocessing, ...), that config needs sim-live; it isn't run.
 * - No effect: a config whose every engine output equals the baseline's can't win or lose; it isn't ranked.
 * - Two halves: the gold windows split at the boundary that puts half the grabs (or windows) on each side.
 *   A config is picked on the first half and must pass the same gate on the second, which it never tuned on.
 * - Fresh footage: a clip an earlier experiment already used has been looked at (its misses studied, a fix
 *   built on it). Better on both halves of it is BETTER_ON_SEEN_FOOTAGE, never PROVEN_BETTER: proof needs
 *   footage no earlier experiment used (docs/QA_STUDIES.md › Rules).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RECIPE_SECTIONS } from "./experiment-matrix.mjs";
import { compareCandidateAgainstBaseline } from "./goal-evaluator.mjs";
import { extractTraceTimeSec } from "./in-out-matcher.mjs";
import { loadTapeSdk } from "./load-sdk.mjs";
import { checkParity, readTapeText, readTraceRows, replayTapeTrace, runFiles } from "./tape-replay.mjs";
import { scoreJudged, usableRange } from "./usable.mjs";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * The gold clips an experiment runs on. `spec.footage` names them: `{"requests": ["r2"]}` (every clip recorded
 * for those footage requests) and/or `{"clips": ["<id>", ...]}`. Without it, every gold clip in the study.
 * A named clip that isn't gold yet is an error, not a silent skip: the experiment would judge less than it says.
 */
export function selectFootage(goldClips, spec, study) {
  const want = spec?.footage;
  if (!want) return goldClips;
  const ids = new Set((want.clips || []).map(String));
  for (const rid of want.requests || []) {
    const req = (study?.requests || []).find((r) => r.id === rid);
    if (!req) throw new Error(`The experiment names footage request ${rid}, which this study doesn't have.`);
    if (!(req.clips || []).length) throw new Error(`Footage request ${rid} has no recordings yet.`);
    for (const c of req.clips) ids.add(String(c));
  }
  if (!ids.size) throw new Error('The experiment\'s "footage" names no clips or requests.');
  const byId = new Map(goldClips.map((c) => [c.id, c]));
  const notGold = [...ids].filter((id) => !byId.has(id));
  if (notGold.length) throw new Error(`Not gold yet, so the experiment can't run on them: ${notGold.join(", ")}. Lock their labels first.`);
  return [...ids].map((id) => byId.get(id));
}

/**
 * The withdrawal covering an experiment's logged result, if any (service/datasets/studies.py withdrawal_of):
 * same experiment, logged after it, and the result's time inside its from/to range. A withdrawn result
 * stays in the log, marked, and never promotes.
 */
export function withdrawalOf(entry, log) {
  if (entry?.event !== "experiment") return null;
  const at = String(entry.at || "");
  return (
    (log || []).find(
      (w) =>
        w?.event === "withdrawal" &&
        w.experimentId === entry.experimentId &&
        String(w.at || "") >= at &&
        !(w.from && at < String(w.from)) &&
        !(w.to && at > String(w.to)),
    ) || null
  );
}

/** A fingerprint of an experiment spec: re-running the same frozen spec doesn't make its own footage "seen". */
export function specFingerprint(spec) {
  return crypto.createHash("sha256").update(JSON.stringify(spec)).digest("hex").slice(0, 16);
}

/**
 * Clips whose results earlier experiments in this study already logged: someone has looked at them, so they
 * can suggest but not prove. Earlier runs of this same experiment with the same spec don't count (a re-run
 * after a crash); any other experiment does, withdrawn ones included (the looking happened).
 */
export function seenClips(log, { experimentId, specSha }) {
  const seen = new Map();
  for (const e of log || []) {
    if (e?.event !== "experiment") continue;
    if (e.experimentId === experimentId && specSha && e.specSha === specSha) continue;
    for (const c of e.clips || []) {
      if (!c?.id) continue;
      if (!seen.has(c.id)) seen.set(c.id, new Set());
      seen.get(c.id).add(e.experimentId || "an experiment");
    }
  }
  return seen;
}

/** Leaf paths of a recipe: objects recurse (an empty one holds no settings), arrays and scalars are leaves. */
export function flattenRecipe(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (isObj(v)) flattenRecipe(v, p, out);
    else out[p] = v;
  }
  return out;
}

/**
 * The changes that turn settings `from` into `to`, as recipe paths. Only the settings sections count
 * (RECIPE_SECTIONS, the same rule promotion uses): a recipe's id and label are names, not settings.
 */
export function recipeDiff(from, to) {
  const pick = (r) => Object.fromEntries(RECIPE_SECTIONS.filter((k) => r?.[k] !== undefined).map((k) => [k, r[k]]));
  const a = flattenRecipe(pick(from));
  const b = flattenRecipe(pick(to));
  const out = [];
  for (const p of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (JSON.stringify(a[p]) !== JSON.stringify(b[p])) out.push({ path: p, value: b[p] === undefined ? null : b[p], removed: b[p] === undefined });
  }
  return out;
}

/** A recipe with changes applied (for the settings a replayed run stands for). */
export function applyToRecipe(recipe, changes) {
  const out = JSON.parse(JSON.stringify(recipe || {}));
  for (const { path: p, value } of changes || []) {
    const parts = p.split(".");
    let cur = out;
    for (const k of parts.slice(0, -1)) cur = isObj(cur[k]) ? cur[k] : (cur[k] = {});
    cur[parts[parts.length - 1]] = value;
  }
  return out;
}

/**
 * Where does a sim-live run behave like the live session it replays? Exactness only proves a tape reproduces
 * its own run; a sim-live run can still differ from live, e.g. when the browser drops frames (2026-12-03: the
 * drag clip's sim-live fell to 1–3 rows/s for its last 23 s and missed 7 pinches live took). Compared in 10 s
 * blocks where live ran, from the two traces alone (no gold): a block is like live when the run grabs when live
 * grabbed at least 88% of the time (each run row against the nearest live row) and sees a hand about as often
 * (within 0.2). A slow but agreeing block is fine; the rate is reported.
 */
export function liveFidelity(liveRows, runRows, { blockSec = 10, minAgreement = 0.88 } = {}) {
  const t = (r) => extractTraceTimeSec(r);
  const grabbing = (r) => Boolean(r?.controls?.pinchActive);
  const hasHand = (r) => Number(r.handsCount ?? (r.hands || []).length) > 0;
  const live = liveRows.filter((r) => typeof t(r) === "number").sort((a, b) => t(a) - t(b));
  const lt = live.map(t);
  const nearest = (x) => {
    let lo = 0;
    let hi = lt.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (lt[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && Math.abs(lt[lo - 1] - x) <= Math.abs(lt[lo] - x) ? live[lo - 1] : live[lo];
  };
  const end = lt.length ? lt[lt.length - 1] : 0;
  const blocks = [];
  for (let a = 0; a < end; a += blockSec) {
    // The last block can be short; one under half a block is too short to judge.
    const span = Math.min(blockSec, end - a);
    if (span < blockSec / 2) break;
    const inB = (rows) => rows.filter((r) => {
      const x = t(r);
      return typeof x === "number" && x >= a && x < a + blockSec;
    });
    const lv = inB(live);
    const rn = inB(runRows);
    const share = (rows, f) => (rows.length ? rows.filter(f).length / rows.length : null);
    const agreement = rn.length ? rn.filter((r) => grabbing(r) === grabbing(nearest(t(r)))).length / rn.length : null;
    const b = { fromSec: a, toSec: a + blockSec, liveRate: lv.length / span, runRate: rn.length / span, liveHand: share(lv, hasHand), runHand: share(rn, hasHand), agreement };
    b.problem =
      !lv.length ? null
      : !rn.length ? "the run has no rows here"
      : agreement < minAgreement ? `grabs agree with live ${Math.round(agreement * 100)}% of the time (< ${Math.round(minAgreement * 100)}%)`
      : b.liveHand !== null && b.runHand !== null && Math.abs(b.runHand - b.liveHand) > 0.2 ? `sees a hand ${Math.round(b.runHand * 100)}% of the time vs ${Math.round(b.liveHand * 100)}% live`
      : null;
    blocks.push(b);
  }
  const judged = blocks.filter((b) => b.liveRate);
  const faithful = [];
  for (const b of judged.filter((x) => !x.problem)) {
    const last = faithful[faithful.length - 1];
    if (last && Math.abs(last[1] - b.fromSec) < 1e-6) last[1] = b.toSec;
    else faithful.push([b.fromSec, b.toSec]);
  }
  const problems = judged.filter((b) => b.problem).map((b) => `${b.fromSec}–${b.toSec} s ${b.problem} (${b.runRate.toFixed(1)} rows/s)`);
  const coverage = judged.length ? judged.filter((b) => !b.problem).length / judged.length : 0;
  return { ok: problems.length === 0, problems, faithful, coverage, blocks };
}

/**
 * Longest pause (ms) between engine updates over [fromSec, toSec], counting the edges: how long the engine
 * went without a frame there. Rows without an engine update (engineTick null) don't count.
 */
export function longestPauseMs(rows, fromSec, toSec) {
  const ts = rows
    .filter((r) => r.engineTick !== null && r.engineTick !== undefined)
    .map((r) => extractTraceTimeSec(r))
    .filter((x) => typeof x === "number" && x >= fromSec && x <= toSec)
    .sort((a, b) => a - b);
  let prev = fromSec;
  let worst = 0;
  for (const x of [...ts, toSec]) {
    worst = Math.max(worst, x - prev);
    prev = x;
  }
  return Math.round(worst * 1000);
}

/**
 * Gold windows a sim-live reference can judge. Agreeing with live over a 10 s block isn't enough: a run that
 * starved can skip a whole pinch (1 engine update in a 1 s pinch where live had 40) and still agree on the
 * frames it has. A window counts only if, from `leadSec` before it to its end, the reference never went more
 * than `maxPauseMs` without an engine update, or no longer than live itself did there.
 */
export function windowsWithFrames(windows, runRows, liveRows, { leadSec = 0.5, maxPauseMs = 150 } = {}) {
  const kept = [];
  const dropped = [];
  for (const w of windows || []) {
    const from = Math.max(0, w.startSec - leadSec);
    const run = longestPauseMs(runRows, from, w.endSec);
    const live = liveRows ? longestPauseMs(liveRows.map((r) => ({ ...r, engineTick: r.engineTick ?? 0 })), from, w.endSec) : 0;
    if (run <= Math.max(maxPauseMs, live)) kept.push(w);
    else dropped.push({ window: w, pauseMs: run, livePauseMs: live });
  }
  return { kept, dropped };
}

/** Gold windows that lie wholly inside the stretches where the reference behaved like live. */
export function windowsInside(windows, ranges) {
  if (!ranges) return windows;
  return windows.filter((w) => ranges.some(([a, b]) => w.startSec >= a - 1e-6 && w.endSec <= b + 1e-6));
}

/**
 * The clip's exact reference: the run whose tape reproduces its trace byte for byte. Prefers the original
 * recording's own tape; else the sim-live run that can judge the most gold windows (like live over the
 * stretch, and no long engine pause inside the window). Writes parity.json beside it.
 */
export async function exactReference(clipDir, { root, minCoverage = 0.6 } = {}) {
  const runsDir = path.join(clipDir, "runs");
  const cands = [];
  for (const id of fs.existsSync(runsDir) ? fs.readdirSync(runsDir) : []) {
    let f;
    try {
      f = runFiles(clipDir, id);
    } catch {
      continue;
    }
    if (!f.tape || !f.trace || !["as-recorded", "sim-live"].includes(f.run.kind)) continue;
    cands.push({ id, f, rank: f.run.kind === "as-recorded" ? 1 : 0, at: String(f.run.createdAt || "") });
  }
  cands.sort((x, y) => y.rank - x.rank || y.at.localeCompare(x.at));
  const tried = [];
  const usable = [];
  const eventsPath = path.join(clipDir, "events.json");
  const gold = fs.existsSync(eventsPath) ? JSON.parse(fs.readFileSync(eventsPath, "utf8")).windows || [] : [];
  for (const c of cands) {
    const tapeText = readTapeText(c.f.tape);
    const rows = readTraceRows(c.f.trace);
    const parity = await checkParity({ tapeText, rows, root });
    // A sim-live run also has to match the live session it stands in for (an as-recorded run is live).
    const livePath = path.join(clipDir, "live_trace.jsonl");
    const live = c.f.run.kind === "sim-live" && fs.existsSync(livePath) ? liveFidelity(readTraceRows(livePath), rows) : null;
    fs.writeFileSync(path.join(c.f.runDir, "parity.json"), JSON.stringify({ ...parity, run: c.id, checkedAt: new Date().toISOString(), live: live && { ok: live.ok, coverage: live.coverage, faithful: live.faithful, problems: live.problems } }, null, 2) + "\n");
    // Usable if exact and, for sim-live, like live over at least `minCoverage` of the session; experiments then
    // judge only the gold inside the stretches that are like live (ref.faithful).
    if (parity.status === "exact" && parity.rowsWithoutEngine === 0 && (!live || live.coverage >= minCoverage)) {
      usable.push({
        runId: c.id,
        run: c.f.run,
        tapeText,
        rows,
        parity,
        live,
        faithful: live ? live.faithful : null,
        coverage: live ? live.coverage : 1,
        // A sim-live reference is also checked window by window against the live trace (windowsWithFrames).
        liveRows: live ? readTraceRows(livePath) : null,
      });
      const u = usable[usable.length - 1];
      u.judgeable = u.liveRows ? windowsWithFrames(windowsInside(gold, u.faithful), rows, u.liveRows).kept.length : gold.length;
      continue;
    }
    tried.push(
      `${c.id}: ${parity.status}${parity.rowsWithoutEngine ? `, ${parity.rowsWithoutEngine} rows not from the browser engine` : ""}${live && live.coverage < minCoverage ? `, like live in only ${Math.round(live.coverage * 100)}% of the session (${live.problems.join("; ")})` : ""}`,
    );
  }
  // The live recording's own tape first, then the sim-live run that can judge the most gold windows.
  usable.sort((a, b) => (b.run.kind === "as-recorded") - (a.run.kind === "as-recorded") || b.judgeable - a.judgeable || b.coverage - a.coverage);
  if (usable.length) return { ...usable[0], tried };
  return { runId: null, tried, reason: cands.length ? `no run is an exact, live-like reference (${tried.join("; ")})` : "no run with an engine tape (sim-live the clip once to make one)" };
}

const ACTIVE_SPLIT_KINDS = new Set(["select", "drag", "zoom", "pinch", "double_pinch", "dismiss"]);

/** Split gold windows into two halves at a window boundary: half the grabs (else half the active gestures, else half the windows) on each side. */
export function splitHalves(windows, durationSec, usable = null) {
  const ws = [...(windows || [])].filter((w) => typeof w?.startSec === "number").sort((a, b) => a.startSec - b.startSec);
  if (ws.length < 2) return null;
  const hasGrabs = ws.some((w) => w.kind === "grab");
  const activeCount = ws.filter((w) => ACTIVE_SPLIT_KINDS.has(w.kind)).length;
  const key = hasGrabs
    ? (w) => w.kind === "grab"
    : activeCount >= 2
      ? (w) => ACTIVE_SPLIT_KINDS.has(w.kind)
      : () => true;
  const total = ws.filter(key).length;
  let seen = 0;
  let cut = null;
  for (let i = 0; i < ws.length - 1; i++) {
    if (key(ws[i])) seen++;
    if (seen >= total / 2) {
      let nextIdx = i + 1;
      // Keep a trailing aim/rest window with the gesture that just released so release-select and cursor-return stay intact.
      if (!hasGrabs && activeCount >= 2 && (ws[nextIdx].kind === "aim" || ws[nextIdx].kind === "rest") && nextIdx + 1 < ws.length) {
        nextIdx++;
      }
      cut = ws[nextIdx].startSec;
      break;
    }
  }
  if (cut === null) return null;
  // The second half ends where the judged footage does (the usable range's end, when the labels trim it).
  const end = usable ? usable[1] : Math.max(Number(durationSec) || 0, ...ws.map((w) => w.endSec || 0));
  return { tune: [ws[0].startSec, cut], check: [cut, end], cutSec: cut };
}

/** Score one half: windows starting inside it, trace rows around it (so take-hold near the edge still counts). */
export function scoreHalf(scorer, rows, eventsDoc, [t0, t1]) {
  const windows = (eventsDoc?.windows || []).filter((w) => w.startSec >= t0 - 1e-6 && w.startSec < t1 - 1e-6);
  const traceRows = rows.filter((r) => {
    const t = extractTraceTimeSec(r);
    return typeof t === "number" && t >= t0 - 0.5 && t <= t1 + 0.8;
  });
  return scoreJudged(scorer, { traceRows, eventsJson: { ...eventsDoc, windows, _halfBounds: [t0, t1] } });
}

/**
 * Judge a config against the baseline on one half with the study's gate: no guard may get worse beyond its
 * margin, and at least one target metric must improve by its minimum gain.
 */
export function judge(gate, basePooled, candPooled, reproducibility) {
  const goal = typeof gate.goal === "function" ? gate.goal(basePooled) : gate.goal;
  const byTarget = gate.targets.map((t) => ({ target: t, ...compareCandidateAgainstBaseline({ goal, baselinePooled: basePooled, candidatePooled: candPooled, hypothesisMetric: t, reproducibility, mode: "promotion" }) }));
  const win = byTarget.find((v) => v.eligible) || null;
  const regression = byTarget.find((v) => v.verdict === "REJECTED_REGRESSION") || null;
  return {
    eligible: Boolean(win),
    verdict: win ? "BETTER" : regression ? "WORSE" : "NOT_BETTER",
    target: win?.target || null,
    improvement: win?.hypothesisCheck?.improvement ?? null,
    reason: win ? `${win.target}: ${win.reason}` : (regression || byTarget[0]).reason,
    byTarget: byTarget.map((v) => ({ target: v.target, verdict: v.verdict, reason: v.reason, improvement: v.hypothesisCheck?.improvement ?? null })),
  };
}

/** Replay one config on a reference: null when it needs sim-live, with the paths that need it. */
export async function replayConfig(ref, configRecipe, { root } = {}) {
  const sdk = await loadTapeSdk(root);
  const changes = recipeDiff(ref.run.config?.recipe || {}, configRecipe);
  const upstream = changes.filter((c) => c.removed || !sdk.tapeReplayableChange(c.path));
  if (upstream.length) return { needsSimLive: upstream.map((c) => c.path), changes };
  try {
    const r = await replayTapeTrace({ tapeText: ref.tapeText, rows: ref.rows, changes: changes.map(({ path: p, value }) => ({ path: p, value })), root });
    return { changes, rows: r.rows, outputHashes: r.outputHashes, changedVsReference: r.changedUpdates, updates: r.updates };
  } catch (err) {
    if (/sim-live|can't be exact/.test(String(err?.message))) return { needsSimLive: [String(err.message)], changes };
    throw err;
  }
}

/** How many engine outputs differ between two replays of the same tape. */
export function outputsDiffer(a, b) {
  let n = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) n++;
  return n;
}
