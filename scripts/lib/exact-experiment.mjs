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
 */
import fs from "node:fs";
import path from "node:path";
import { RECIPE_SECTIONS } from "./experiment-matrix.mjs";
import { compareCandidateAgainstBaseline } from "./goal-evaluator.mjs";
import { extractTraceTimeSec } from "./in-out-matcher.mjs";
import { loadTapeSdk } from "./load-sdk.mjs";
import { checkParity, readTapeText, readTraceRows, replayTapeTrace, runFiles } from "./tape-replay.mjs";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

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
 * The clip's exact reference: the run whose tape reproduces its trace byte for byte. Prefers the original
 * recording's own tape; else the newest sim-live run with one. Writes parity.json beside it.
 */
export async function exactReference(clipDir, { root } = {}) {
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
  for (const c of cands) {
    const tapeText = readTapeText(c.f.tape);
    const rows = readTraceRows(c.f.trace);
    const parity = await checkParity({ tapeText, rows, root });
    fs.writeFileSync(path.join(c.f.runDir, "parity.json"), JSON.stringify({ ...parity, run: c.id, checkedAt: new Date().toISOString() }, null, 2) + "\n");
    if (parity.status === "exact" && parity.rowsWithoutEngine === 0) {
      return { runId: c.id, run: c.f.run, tapeText, rows, parity, tried };
    }
    tried.push(`${c.id}: ${parity.status}${parity.rowsWithoutEngine ? `, ${parity.rowsWithoutEngine} rows not from the browser engine` : ""}`);
  }
  return { runId: null, tried, reason: cands.length ? `no run's tape is exact (${tried.join("; ")})` : "no run with an engine tape (sim-live the clip once to make one)" };
}

/** Split gold windows into two halves at a window boundary: half the grabs (else half the windows) on each side. */
export function splitHalves(windows, durationSec) {
  const ws = [...(windows || [])].filter((w) => typeof w?.startSec === "number").sort((a, b) => a.startSec - b.startSec);
  if (ws.length < 2) return null;
  const key = ws.some((w) => w.kind === "grab") ? (w) => w.kind === "grab" : () => true;
  const total = ws.filter(key).length;
  let seen = 0;
  let cut = null;
  for (let i = 0; i < ws.length - 1; i++) {
    if (key(ws[i])) seen++;
    if (seen >= total / 2) {
      cut = ws[i + 1].startSec;
      break;
    }
  }
  if (cut === null) return null;
  const end = Math.max(Number(durationSec) || 0, ...ws.map((w) => w.endSec || 0));
  return { tune: [ws[0].startSec, cut], check: [cut, end], cutSec: cut };
}

/** Score one half: windows starting inside it, trace rows around it (so take-hold near the edge still counts). */
export function scoreHalf(scorer, rows, eventsDoc, [t0, t1]) {
  const windows = (eventsDoc?.windows || []).filter((w) => w.startSec >= t0 - 1e-6 && w.startSec < t1 - 1e-6);
  const traceRows = rows.filter((r) => {
    const t = extractTraceTimeSec(r);
    return typeof t === "number" && t >= t0 - 0.5 && t <= t1 + 0.8;
  });
  return scorer.score({ traceRows, eventsJson: { ...eventsDoc, windows } });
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
