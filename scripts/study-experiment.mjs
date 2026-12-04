#!/usr/bin/env node
/**
 * Run a QA study experiment (docs/QA_STUDIES.md §4): try every config an experiment declares
 * (models × settings × gesture bindings) on the study's gold footage, store each result as a run
 * graded against gold, rank them, and log the outcome to the study.
 *
 *   node scripts/study-experiment.mjs --study <project/surface/study> --experiment <file.json | id>
 *        [--goal <app>/qa/<surface>.goal.json | --recipe <defaults.json>] [--sim-live] [--top-k N]
 *        [--allow-dirty] [--tracker-url http://127.0.0.1:8770] [--json]
 *
 *   node scripts/study-experiment.mjs --study <ref> --promote-run <runId> --goal <goal.json> [--force]
 *        writes a winning run's settings into the app's defaults file and syncs the hub project
 *   node scripts/study-experiment.mjs --study tracker/gym/<scenario|stack> --promote-run <runId> [--force]
 *        Gym studies: into that scenario's or stack's saved defaults, through the hub
 *   node scripts/study-experiment.mjs --study <app ref> --promote-run <runId> --goal <goal.json> --propose-upstream [--stack <id>]
 *        a project's win, proposed back to the Gym stack it's built on as a ready-to-run experiment
 *
 * Replay: offline full-stack replay of each config through eval-footage (settings and gesture
 * remaps replay from the landmark cache; a model swap needs the hub once per model). The hub grades
 * every run, so results come from the same scorer as everything else. Same-clip configs get the
 * goal gate's verdict; gesture variants (different footage) are compared on pooled rates.
 * --sim-live then drives the top configs through the app itself, using the goal file's simLive command.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compareCandidateAgainstBaseline } from "./lib/goal-evaluator.mjs";
import { SCORER_VERSION, gradeOf } from "./lib/in-out-matcher.mjs";
import {
  actionRates,
  clipsForConfig,
  compareGestureRates,
  expandExperiment,
  gestureVariantPromotable,
  promotedDefaults,
} from "./lib/experiment-matrix.mjs";
import { exactReference, judge, outputsDiffer, recipeDiff, replayConfig, scoreHalf, splitHalves, windowsInside, windowsWithFrames, selectFootage, seenClips, specFingerprint, withdrawalOf } from "./lib/exact-experiment.mjs";
import { gateFromWin, loadCatalog } from "./lib/win.mjs";
import { getScorer } from "./lib/scorers/index.mjs";
import { postTapeRun } from "./lib/tape-replay.mjs";
import { simLiveInvocation } from "./lib/sim-live.mjs";
import { computeClipStatus, getGitRepoState, listVaultDatasets, studyDirFor } from "./lib/vault-resolver.mjs";
import { scoreJudged, usableRange } from "./lib/usable.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const o = { trackerUrl: process.env.SPATIAL_TRACKER_URL || "http://127.0.0.1:8770", topK: null, simLive: false, allowDirty: false, json: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => String(argv[++i] || "");
    if (a === "--study") o.study = next();
    else if (a === "--experiment") o.experiment = next();
    else if (a === "--goal") o.goalPath = path.resolve(next());
    else if (a === "--recipe") o.recipePath = path.resolve(next());
    else if (a === "--tracker-url") o.trackerUrl = next().replace(/\/+$/, "");
    else if (a === "--top-k") o.topK = Number(next());
    else if (a === "--sim-live") o.simLive = true;
    else if (a === "--allow-dirty") o.allowDirty = true;
    else if (a === "--promote-run") o.promoteRun = next();
    else if (a === "--force") o.force = true;
    else if (a === "--propose-upstream") o.proposeUpstream = true;
    else if (a === "--stack") o.upstreamStack = next();
    else if (a === "--json") o.json = true;
  }
  if (!o.study) throw new Error("--study <project/surface/study> is required");
  if (!o.promoteRun && !o.experiment) throw new Error("--experiment <file.json | id> (or --promote-run <runId>) is required");
  return o;
}

function loadGoal(goalPath) {
  if (!goalPath) return null;
  const goal = JSON.parse(fs.readFileSync(goalPath, "utf8"));
  const goalDir = path.dirname(goalPath);
  const rel = (p) => (typeof p === "string" && p ? path.resolve(goalDir, p) : null);
  const baselineRecipePath = rel(goal.baselineRecipe);
  return {
    goal,
    goalDir,
    baselineRecipePath,
    baselineRecipe: baselineRecipePath ? JSON.parse(fs.readFileSync(baselineRecipePath, "utf8")) : {},
    adapterPath: rel(goal.replay?.adapter),
  };
}

/** Same rule as service/datasets/context.py is_placeholder: a recording-made study has no goal until a person writes one. */
function isPlaceholderQuestion(q) {
  const s = String(q ?? "").trim();
  return !s || s.startsWith("Not written yet");
}

const runIdFor = (expId, configId, prefix = "exp") =>
  `${prefix}-${expId}-${configId}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);

async function hubJson(url, init) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) throw new Error(body.error || `${url}: HTTP ${res.status}`);
  return body;
}

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

/** Replay one config on one clip through eval-footage; returns trace rows. */
function replayClip(clip, config, ctx) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "study-exp-"));
  const recipeFile = path.join(tmp, "recipe.json");
  fs.writeFileSync(recipeFile, JSON.stringify(config.recipe, null, 2));
  const replay = ctx.goal?.goal?.replay || ctx.studyReplay || {};
  const args = [
    path.join(REPO_ROOT, "scripts", "eval-footage.mjs"),
    clip.dir,
    "--recipe",
    recipeFile,
    "--engine",
    config.recipe?.modelOverrides?.hands || "backend:mediapipe-hands",
    "--profile",
    replay.profile || "default",
    "--tracker-url",
    ctx.trackerUrl,
    "--out",
    tmp,
    "--json",
  ];
  if (replay.fullStack) args.push("--full-stack");
  if (Array.isArray(replay.tasks) && replay.tasks.length) args.push("--replay-tasks", replay.tasks.join(","));
  if (ctx.goal?.adapterPath) args.push("--adapter", ctx.goal.adapterPath);
  if (ctx.allowDirty) args.push("--allow-dirty");
  const res = spawnSync(process.execPath, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (res.status !== 0) throw new Error(`replay of ${clip.id} with ${config.id} failed:\n${(res.stderr || "").slice(-1200)}`);
  const trace = readJson(path.join(tmp, "trace.json")) || [];
  fs.rmSync(tmp, { recursive: true, force: true });
  return trace;
}

async function scoreFor(ctx, clipId, runId) {
  const url = `${ctx.trackerUrl}/api/studies/${ctx.study}/footage/${encodeURIComponent(clipId)}/runs/${encodeURIComponent(runId)}/score.json`;
  const res = await fetch(url);
  return res.ok ? res.json() : null;
}

function rankKey(r) {
  return [r.promotable ? 2 : r.eligible ? 1 : 0, r.improvement ?? -Infinity, r.mean ?? -Infinity];
}

async function runExperiment(o) {
  const studyDir = studyDirFor(o.study);
  const study = readJson(path.join(studyDir, "study.json"));
  if (!study) throw new Error(`No study at ${studyDir}`);
  const specPath = fs.existsSync(o.experiment) ? path.resolve(o.experiment) : path.join(studyDir, "experiments", `${o.experiment}.json`);
  const spec = readJson(specPath);
  if (!spec?.id) throw new Error(`Experiment spec not found or missing "id": ${specPath}`);
  // The study keeps every experiment it ran.
  fs.mkdirSync(path.join(studyDir, "experiments"), { recursive: true });
  fs.writeFileSync(path.join(studyDir, "experiments", `${spec.id}.json`), JSON.stringify(spec, null, 2));

  // No goal, no experiment: results against an unstated goal can't say what got better.
  if (isPlaceholderQuestion(study.question)) {
    throw new Error(
      `Study ${o.study} has no goal yet ("${study.question}"). Ask the person what it should find out and save it (POST /api/studies/${o.study}/definition {"question", "success"}) before experimenting.`,
    );
  }
  const goal = loadGoal(o.goalPath);
  let baselineRecipe = o.recipePath ? JSON.parse(fs.readFileSync(o.recipePath, "utf8")) : goal?.baselineRecipe || null;
  let baselineSha = null;
  // Gym studies: the baseline is the scenario's saved defaults, read live from the hub.
  if (!baselineRecipe && study.defaultsTarget) {
    const cur = await hubJson(`${o.trackerUrl}/api/studies/${o.study}/defaults`);
    baselineRecipe = cur.recipe;
    baselineSha = cur.sha || null;
  }
  if (!baselineRecipe) {
    throw new Error("No baseline: pass --goal <app>/qa/<surface>.goal.json (its baselineRecipe) or --recipe <defaults.json>.");
  }
  const repoState = getGitRepoState(REPO_ROOT);
  const consumerState = goal ? getGitRepoState(goal.goalDir) : null;
  const reproducibility = repoState.dirty || consumerState?.dirty ? "UNREPRODUCIBLE_DIRTY" : "CLEAN_COMMIT";
  if (reproducibility !== "CLEAN_COMMIT" && !o.allowDirty) {
    throw new Error("Uncommitted changes in spatial-tracker or the app. Commit, or pass --allow-dirty for an exploratory run (never promotable).");
  }

  const refs = listVaultDatasets({ study: o.study });
  const clips = [];
  for (const ref of refs) {
    const st = computeClipStatus(ref);
    if (st.status !== "VALID") continue;
    clips.push({
      id: ref.id,
      dir: ref.dir,
      status: st,
      manifest: readJson(path.join(ref.dir, "manifest.json")) || {},
      windows: readJson(path.join(ref.dir, "events.json"))?.windows || [],
      durationSec: Number(readJson(path.join(ref.dir, "manifest.json"))?.durationSec || 0),
    });
  }
  if (!clips.length) throw new Error(`Study ${o.study} has no gold (VALID) footage yet; experiments only run on gold.`);
  // The spec says which footage it judges (e.g. only the recordings made for a pre-registered test).
  const chosen = selectFootage(clips, spec, study);
  clips.splice(0, clips.length, ...chosen);

  const configs = expandExperiment(spec, baselineRecipe);
  // "vsStart": also replay the settings the study started from, so the end can be compared with the start
  // on the same footage (docs/QA_STUDIES.md › Where we started, where we ended up).
  if (spec.vsStart) {
    if (!study.start?.recipe) throw new Error(`Study ${o.study} has no recorded start yet (it's taken from its first recording).`);
    const recipe = JSON.parse(JSON.stringify(baselineRecipe));
    for (const [section, value] of Object.entries(study.start.recipe)) {
      recipe[section] = value && typeof value === "object" && !Array.isArray(value) ? { ...(recipe[section] || {}), ...JSON.parse(JSON.stringify(value)) } : value;
    }
    const changes = recipeDiff(baselineRecipe, recipe).map(({ path: q, value }) => ({ path: q, value, axis: "start" }));
    configs.push({ id: "where-we-started", label: `Where we started (${study.start.sha})`, changes, recipe, bindingChanges: {} });
  }
  // Settings experiments replay each clip's engine tape exactly (docs/REPLAY_FIDELITY.md). The offline
  // replay only runs when an experiment asks for it ("engine": "replay"), and it never promotes.
  if (!spec.engine || spec.engine === "tape") {
    return runExactExperiment({ o, spec, study, clips, configs, baselineRecipe, baselineSha, goal, reproducibility, repoState, consumerState });
  }
  const ctx = { trackerUrl: o.trackerUrl, study: o.study, goal, allowDirty: o.allowDirty, studyReplay: study.replay || null };
  const scores = {}; // configId -> clipId -> score.json
  for (const config of configs) {
    scores[config.id] = {};
    for (const clip of clips) {
      const runId = runIdFor(spec.id, config.id);
      process.stderr.write(`[study-experiment] ${config.id} on ${clip.id}\n`);
      const trace = replayClip(clip, config, ctx);
      await hubJson(`${o.trackerUrl}/api/datasets/${encodeURIComponent(clip.id)}/runs?wait=1`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runId,
          kind: "replay",
          label: config.label,
          approach: config.label,
          experimentId: spec.id,
          fidelity: "approximate",
          config: { changes: config.changes.map(({ path: p, value }) => ({ path: p, value })), recipe: config.recipe, models: config.recipe.modelOverrides || {} },
          commits: { tracker: repoState.commit, project: consumerState?.commit || null },
          trace,
        }),
      });
      scores[config.id][clip.id] = await scoreFor(ctx, clip.id, runId);
    }
  }

  const durations = Object.fromEntries(clips.map((c) => [c.id, c.durationSec]));
  const base = configs[0];
  // Pool with the study's own scorer (gesture events, hold stability, aim hand...) so the gate judges its metrics.
  const scorer = getScorer(study.scorer);
  const poolFor = (configId) => scorer.pool(clips.map((c) => scores[configId][c.id]).filter(Boolean));
  const basePooled = poolFor(base.id);
  const rows = [];
  for (const config of configs) {
    const pick = clipsForConfig(config, clips);
    const own = pick.positive.length ? pick.positive : clips.map((c) => c.id);
    const composites = own.map((id) => scores[config.id][id]?.composite).filter((x) => typeof x === "number");
    const mean = composites.length ? Number((composites.reduce((a, b) => a + b, 0) / composites.length).toFixed(2)) : null;
    const row = { config, runId: runIdFor(spec.id, config.id), mean, floor: composites.length ? Math.min(...composites) : null, grade: gradeOf(mean), notes: pick.notes };
    const actions = Object.keys(config.bindingChanges);
    if (config === base) {
      row.verdict = "BASELINE";
    } else if (actions.length) {
      // Different footage per gesture: compare pooled rates, not same-clip deltas.
      const verdicts = actions.map((a) => {
        const candRates = actionRates(a, scores[config.id], pick, durations);
        const basePick = clipsForConfig({ bindingChanges: { [a]: baselineRecipe?.actionBindings?.[a]?.primitiveId } }, clips);
        const baseRates = actionRates(a, scores[base.id], basePick, durations);
        return { action: a, candRates, baseRates, ...compareGestureRates(candRates, baseRates) };
      });
      row.verdict = verdicts.every((v) => v.verdict === "BETTER") ? "BETTER" : verdicts.some((v) => v.verdict === "NO_DATA") ? "NO_DATA" : verdicts.map((v) => v.verdict).join("/");
      const minExpected = Number(spec.minGestureActions ?? 10);
      const gates = verdicts.map((v) => gestureVariantPromotable({ verdict: v.verdict, candRates: v.candRates, baseRates: v.baseRates, reproducibility, minExpected }));
      row.eligible = row.verdict === "BETTER";
      row.promotable = gates.every((g) => g.promotable);
      const blockers = [...new Set(gates.flatMap((g) => g.reasons).filter((r) => !r.startsWith("verdict ")))];
      row.summary = [verdicts.map((v) => `${v.action}: ${v.reason}`).join("; "), row.eligible && !row.promotable ? `not promotable: ${blockers.join("; ")}` : null]
        .filter(Boolean)
        .join(" · ");
      row.gestureRates = verdicts;
    } else if (goal && spec.hypothesis) {
      const candPooled = poolFor(config.id);
      const v = compareCandidateAgainstBaseline({
        goal: goal.goal,
        baselinePooled: basePooled,
        candidatePooled: candPooled,
        hypothesisMetric: spec.hypothesis,
        reproducibility,
        mode: "promotion",
      });
      const undeclared = config.changes.filter((c) => !Object.keys(goal.goal.tunables || {}).some((t) => c.path === t || c.path.startsWith(`${t}.`)));
      if (undeclared.length) {
        v.promotable = false;
        v.notPromotableReasons = [...(v.notPromotableReasons || []), `${undeclared.map((c) => c.path).join(", ")} not declared in the goal's tunables`];
      }
      row.verdict = v.verdict;
      row.summary = v.reason;
      row.eligible = Boolean(v.eligible);
      row.promotable = Boolean(v.promotable);
      row.improvement = v.hypothesisCheck?.improvement ?? null;
    } else {
      row.verdict = "REPORT_ONLY";
      row.summary = goal ? "Name a hypothesis metric in the experiment to get a gate verdict." : "No goal file: ranked by grade only.";
    }
    rows.push(row);
  }
  for (const r of rows.slice(1)) {
    if (r.promotable) r.summary = [r.summary, "offline replay is approximate (docs/REPLAY_FIDELITY.md): confirm with an exact tape replay or sim-live before promoting"].filter(Boolean).join(" · ");
    r.promotable = false;
  }
  const ranked = [rows[0], ...rows.slice(1).sort((a, b) => {
    const ka = rankKey(a);
    const kb = rankKey(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return kb[i] - ka[i];
    return 0;
  })];

  // Log every config to the study, with its runs (runs are where the numbers live).
  for (const r of ranked) {
    await hubJson(`${o.trackerUrl}/api/studies/${o.study}/log`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: "experiment",
        approach: r.config.label,
        change: [...new Set(r.config.changes.map((c) => c.axis))].join(" + ") || "none (baseline)",
        candidate: { desc: r.config.label, changes: r.config.changes.map(({ path: p, value }) => ({ path: p, value })), runId: r.runId },
        experimentId: spec.id,
        verdict: r.verdict,
        promotable: Boolean(r.promotable),
        summary: [r.summary, ...(r.notes || [])].filter(Boolean).join(" · ") || null,
        hypothesis: spec.hypothesis || null,
        goal: o.goalPath || null,
        baselineSha,
        reproducibility,
        scorerVersion: SCORER_VERSION,
        tool: "study-experiment (offline replay)",
        commits: { tracker: repoState.commit, project: consumerState?.commit || null },
        clips: clips.map((c) => ({
          id: c.id,
          runId: r.runId,
          status: c.status.status,
          labelsSha256: c.status.labelsSha256,
          metrics: { composite: scores[r.config.id][c.id]?.composite ?? null, grade: scores[r.config.id][c.id]?.grade ?? null, ...(scores[r.config.id][c.id]?.metrics || {}) },
          baselineMetrics: r.config === base ? null : { composite: scores[base.id][c.id]?.composite ?? null, ...(scores[base.id][c.id]?.metrics || {}) },
        })),
      }),
    });
  }

  // Top configs through the app itself, as if live (the app's declared simLive command).
  const topK = Number.isFinite(o.topK) && o.topK !== null ? o.topK : Number(spec.topK ?? 0);
  const simResults = [];
  if (o.simLive || spec.engine === "sim-live") {
    if (!goal?.goal?.simLive) throw new Error("This app's goal file declares no simLive command (docs/QA_STUDIES.md › Sim-live).");
    const chosen = [base, ...ranked.slice(1, 1 + Math.max(0, topK || 1)).map((r) => r.config)];
    for (const config of chosen) {
      const recipeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "study-sim-")), "recipe.json");
      fs.writeFileSync(recipeFile, JSON.stringify(config.recipe, null, 2));
      for (const clip of clips) {
        const runId = runIdFor(spec.id, config.id, "sim");
        const inv = simLiveInvocation(goal.goal, goal.goalDir, { clipId: clip.id, runId, recipePath: recipeFile, study: o.study });
        process.stderr.write(`[study-experiment] sim-live ${config.id} on ${clip.id}: ${inv.command} ${inv.args.join(" ")}\n`);
        const res = spawnSync(inv.command, inv.args, { cwd: inv.cwd, stdio: "inherit", env: { ...process.env, SPATIAL_TRACKER_URL: o.trackerUrl } });
        simResults.push({ config: config.id, clip: clip.id, runId, ok: res.status === 0 });
      }
    }
    // Keep sim recordings only for the baseline and the current top configs.
    const keep = new Set(chosen.map((c) => runIdFor(spec.id, c.id, "sim")));
    for (const clip of clips) {
      const rd = path.join(clip.dir, "runs");
      if (!fs.existsSync(rd)) continue;
      for (const name of fs.readdirSync(rd)) {
        if (!name.startsWith(`sim-${spec.id}-`) || keep.has(name)) continue;
        for (const f of fs.readdirSync(path.join(rd, name))) if (f.startsWith("overlay.")) fs.rmSync(path.join(rd, name, f), { force: true });
      }
    }
  }

  const result = {
    study: o.study,
    experiment: spec.id,
    reproducibility,
    clips: clips.map((c) => c.id),
    leaderboard: ranked.map((r) => ({ config: r.config.id, label: r.config.label, runId: r.runId, grade: r.grade, mean: r.mean, floor: r.floor, verdict: r.verdict, promotable: Boolean(r.promotable), summary: r.summary || null, notes: r.notes })),
    simLive: simResults,
  };
  if (o.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`# Experiment ${spec.id} on ${o.study} (${clips.length} gold clip(s), ${configs.length} configs, ${reproducibility})\n`);
    console.log("| # | Config | Grade | Mean | Floor | Verdict |\n| ---: | --- | :---: | ---: | ---: | --- |");
    ranked.forEach((r, i) => console.log(`| ${i} | ${r.config.label} | ${r.grade ?? "—"} | ${r.mean ?? "—"} | ${r.floor ?? "—"} | ${r.verdict}${r.promotable ? " · PROMOTABLE" : ""} |`));
    for (const r of ranked) for (const n of r.notes || []) console.log(`- ${r.config.id}: ${n}`);
    console.log(`\nLogged to the study; page: ${o.trackerUrl}/api/studies/${o.study}/`);
    const winner = ranked.slice(1).find((r) => r.promotable);
    if (winner) console.log(`Promote with: node scripts/study-experiment.mjs --study ${o.study} --promote-run ${winner.runId} --goal ${o.goalPath}`);
  }
  return result;
}

/**
 * Exact settings experiment (docs/REPLAY_FIDELITY.md › Experiments). Every config is each gold clip's engine
 * tape replayed with that config's settings: what the app would have done live for the same hand motion.
 * Picked on the first half of the gold, and only "proven" if it also passes the gate on the second half.
 * The plan (halves, gate, configs) is logged to the study before any result exists.
 */
async function runExactExperiment({ o, spec, study, clips, configs, baselineRecipe, baselineSha, goal, reproducibility, repoState, consumerState }) {
  const scorer = getScorer(study.scorer);
  // What counts as a win: the study's own, confirmed by a person (docs/QA_STUDIES.md › What counts as a win).
  // Without one, the scorer's default (or the goal file) still judges, but the result is exploratory.
  const winInfo = await hubJson(`${o.trackerUrl}/api/studies/${o.study}/win`).catch(() => null);
  // Locked before any result, and the person hasn't since said the measurements aren't what they meant.
  const winConfirmed = winInfo?.status === "confirmed" && !(winInfo.openFeedback || []).length;
  if (winConfirmed && Array.isArray(spec.targets) && spec.targets.length) {
    throw new Error(`The study's confirmed win decides what must improve; remove "targets" from experiment ${spec.id}.`);
  }
  const fromWin = winConfirmed ? gateFromWin(winInfo.win, winInfo.catalog || loadCatalog(scorer.id)) : null;
  const targets = fromWin ? fromWin.targets : Array.isArray(spec.targets) && spec.targets.length ? spec.targets : goal ? [spec.hypothesis].filter(Boolean) : scorer.defaultGate?.targets;
  const gateGoal = fromWin ? fromWin.goal : goal ? goal.goal : scorer.defaultGate?.goal;
  if (!targets?.length || !gateGoal) {
    throw new Error(`No gate for study ${o.study}: draft its win (POST /api/studies/${o.study}/win) and have the person confirm it, or pass --goal <goal.json>.`);
  }
  const winSha = winInfo?.sha || null;
  const gate = { targets, goal: gateGoal };
  const guards = (typeof gateGoal === "function" ? gateGoal({}) : gateGoal).hardChecks?.map((c) => c.metric) || [];
  const fmt = ([a, b]) => `${a.toFixed(2)}–${b.toFixed(2)} s`;

  const prepared = [];
  for (const clip of clips) {
    const ref = await exactReference(clip.dir);
    if (!ref.runId) {
      throw new Error(`${clip.id}: ${ref.reason}. Settings experiments replay an exact engine tape; sim-live the clip once (Studio › Gym) to make one.`);
    }
    const allEvents = readJson(path.join(clip.dir, "events.json")) || { windows: [] };
    // Judge only the gold inside the stretches where the reference behaved like live (sim-live references),
    // and only windows the reference actually ran the engine through (no long pause where live had frames).
    const inside = windowsInside(allEvents.windows, ref.faithful);
    const { kept, dropped } = ref.liveRows ? windowsWithFrames(inside, ref.rows, ref.liveRows) : { kept: inside, dropped: [] };
    const events = { ...allEvents, windows: kept };
    const judged = { windows: kept.length, of: allEvents.windows.length, faithful: ref.faithful, dropped };
    const halves = splitHalves(events.windows, clip.durationSec, usableRange(allEvents));
    if (!halves) throw new Error(`${clip.id}: too few gold windows to split into two halves.`);
    prepared.push({ clip, ref, events, judged, halves, goldBy: clip.status.goldBy || null });
  }
  const goldBy = prepared.some((p) => p.goldBy === "agent") ? "agent" : "person";
  // Footage an earlier experiment already used has been looked at: it can suggest, not prove.
  const specSha = specFingerprint(spec);
  const logFile = path.join(studyDirFor(o.study), "log.jsonl");
  const priorLog = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) : [];
  const seen = seenClips(priorLog, { experimentId: spec.id, specSha });
  for (const p of prepared) p.seenBy = seen.has(p.clip.id) ? [...seen.get(p.clip.id)] : [];
  const allFresh = prepared.every((p) => !p.seenBy.length);
  const logUrl = `${o.trackerUrl}/api/studies/${o.study}/log`;
  const post = (body) => hubJson(logUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  await post({
    event: "note",
    by: "study-experiment",
    text:
      `Plan for experiment ${spec.id}, written before any result: ${configs.length - 1} config(s) against the current defaults, each an exact replay of the clip's engine tape. ` +
      prepared.map((p) =>
        `${p.clip.id}: reference run ${p.ref.runId} (tape EXACT, ${p.ref.parity.rowsIdentical}/${p.ref.parity.rowsFromEngine} rows` +
        (p.judged.faithful
          ? `; like live over ${p.judged.faithful.map(([a, b]) => `${a}–${b} s`).join(", ")}` +
            (p.judged.dropped.length
              ? `, less ${p.judged.dropped.length} window(s) where the reference paused the engine far longer than live (${p.judged.dropped
                  .map((d) => `${d.window.kind} ${d.window.startSec}–${d.window.endSec} s: ${d.pauseMs} ms vs ${d.livePauseMs} ms live`)
                  .join("; ")})`
              : "") +
            `, so ${p.judged.windows} of ${p.judged.of} gold windows are judged`
          : "") +
        `), first half ${fmt(p.halves.tune)}, second half ${fmt(p.halves.check)}`,
      ).join("; ") +
      `. Footage: ${prepared.map((p) => `${p.clip.id} ${p.seenBy.length ? `(already used by ${p.seenBy.join(", ")}: development footage, can't prove)` : "(fresh: no earlier experiment used it)"}`).join("; ")}` +
      (winConfirmed
        ? `. What counts as a win (locked by ${winInfo.confirmed?.by} before this result, fingerprint ${winSha}): ${winInfo.plain}`
        : `. No locked win (${winInfo?.openFeedback?.length ? "the person said it isn't what they meant" : winInfo?.status || "unknown"}): judged by ${goal ? "the goal file" : `the ${scorer.id} scorer's default`} (better = ${targets.join(" or ")} improves by its minimum gain, and none of ${[...new Set(guards)].join(", ")} gets worse beyond its margin), so every result is exploratory and none promotes`) +
      `. A config is proven only if it is better on the first half and again on the second.` +
      (goldBy === "agent" ? " Gold was checked by an AI at the owner's request." : ""),
  });

  // Replay every config on every clip.
  const results = [];
  const baseRep = {};
  for (const config of configs) {
    const r = { config, perClip: {}, status: "scored", needsSimLive: null, changedOutputs: 0 };
    for (const p of prepared) {
      process.stderr.write(`[study-experiment] ${config.id} on ${p.clip.id} (tape replay)\n`);
      const rep = await replayConfig(p.ref, config.recipe);
      if (rep.needsSimLive) {
        r.status = "needs-sim-live";
        r.needsSimLive = rep.needsSimLive;
        break;
      }
      if (config === configs[0]) baseRep[p.clip.id] = rep;
      const differs = config === configs[0] ? 0 : outputsDiffer(rep.outputHashes, baseRep[p.clip.id].outputHashes);
      r.changedOutputs += differs;
      r.perClip[p.clip.id] = {
        rep,
        full: scoreJudged(scorer, { traceRows: rep.rows, eventsJson: p.events }),
        tune: scoreHalf(scorer, rep.rows, p.events, p.halves.tune),
        check: scoreHalf(scorer, rep.rows, p.events, p.halves.check),
      };
    }
    if (config === configs[0] && r.status !== "scored") {
      throw new Error(`The current defaults differ from what the clips' tapes recorded in ways a tape can't replay (${r.needsSimLive.join(", ")}). Sim-live the clip with the current defaults to make a new reference.`);
    }
    if (r.status === "scored" && config !== configs[0] && r.changedOutputs === 0) r.status = "no-effect";
    results.push(r);
  }

  const poolHalf = (r, half) => scorer.pool(prepared.map((p) => r.perClip[p.clip.id]?.[half]).filter(Boolean));
  const base = results[0];
  const judgeBoth = (r) => {
    r.tune = judge(gate, poolHalf(base, "tune"), poolHalf(r, "tune"), reproducibility);
    r.check = judge(gate, poolHalf(base, "check"), poolHalf(r, "check"), reproducibility);
    r.proven = r.tune.eligible && r.check.eligible;
  };
  for (const r of results.slice(1)) if (r.status === "scored") judgeBoth(r);

  // The best single change per setting (first half only), combined: new defaults usually need more than one.
  const rank = (a, b) => targets.indexOf(a.tune.target) - targets.indexOf(b.tune.target) || (b.tune.improvement ?? 0) - (a.tune.improvement ?? 0);
  const bestByPath = new Map();
  for (const r of results.slice(1).filter((x) => x.tune?.eligible && x.config.changes.length === 1).sort(rank)) {
    if (!bestByPath.has(r.config.changes[0].path)) bestByPath.set(r.config.changes[0].path, r);
  }
  if (bestByPath.size >= 2) {
    const parts = [...bestByPath.values()];
    const changes = parts.map((x) => x.config.changes[0]);
    const recipe = JSON.parse(JSON.stringify(baselineRecipe));
    for (const c of changes) {
      const keys = c.path.split(".");
      let cur = recipe;
      for (const k of keys.slice(0, -1)) cur = cur[k] && typeof cur[k] === "object" ? cur[k] : (cur[k] = {});
      cur[keys[keys.length - 1]] = c.value;
    }
    const config = { id: `combined-${parts.map((x) => x.config.id).join("+")}`.slice(0, 60), label: `Combined: ${parts.map((x) => x.config.label).join(" + ")}`, changes, recipe, bindingChanges: {}, combined: true };
    const r = { config, perClip: {}, status: "scored", changedOutputs: 0, combined: true };
    for (const p of prepared) {
      const rep = await replayConfig(p.ref, recipe);
      r.changedOutputs += outputsDiffer(rep.outputHashes, baseRep[p.clip.id].outputHashes);
      r.perClip[p.clip.id] = { rep, full: scoreJudged(scorer, { traceRows: rep.rows, eventsJson: p.events }), tune: scoreHalf(scorer, rep.rows, p.events, p.halves.tune), check: scoreHalf(scorer, rep.rows, p.events, p.halves.check) };
    }
    judgeBoth(r);
    results.push(r);
  }
  const proven = results.slice(1).filter((r) => r.proven);
  const pick = proven.find((r) => r.combined) || [...proven].sort(rank)[0] || null;
  const allValid = clips.every((c) => c.status.status === "VALID");

  // Store the replays as runs (the hub grades them like any run) and log every config to the study.
  for (const r of results) {
    const runId = r === base ? runIdFor(spec.id, "baseline") : runIdFor(spec.id, r.config.id);
    r.runId = r.status === "scored" ? runId : null;
    if (r.status === "scored") {
      for (const p of prepared) {
        await postTapeRun(o.trackerUrl, p.clip.id, {
          runId,
          label: r.config.label,
          experimentId: spec.id,
          from: p.ref.runId,
          config: { changes: recipeDiff(p.ref.run.config?.recipe || {}, r.config.recipe).map(({ path: q, value }) => ({ path: q, value })), recipe: r.config.recipe, models: r.config.recipe.modelOverrides || {} },
          commits: { tracker: repoState.commit, project: consumerState?.commit || null },
        }, r.perClip[p.clip.id].rep.rows);
      }
    }
    r.verdict =
      r === base ? "BASELINE"
      : r.status === "no-effect" ? "NO_EFFECT"
      : r.status === "needs-sim-live" ? "NEEDS_SIM_LIVE"
      : r.proven ? (allFresh ? "PROVEN_BETTER" : "BETTER_ON_SEEN_FOOTAGE")
      : r.tune.eligible ? "BETTER_FIRST_HALF_ONLY"
      : r.tune.verdict === "WORSE" || r.check.verdict === "WORSE" ? "WORSE"
      : "NOT_BETTER";
    r.promotable = Boolean(r.proven && allFresh && winConfirmed && allValid && reproducibility === "CLEAN_COMMIT");
    r.summary =
      r === base ? `Current defaults, replayed from ${prepared.map((p) => p.ref.runId).join(", ")}.`
      : r.status === "no-effect" ? "Changed no engine output on this footage: it can't win or lose here."
      : r.status === "needs-sim-live" ? `Acts before the gesture engine (${r.needsSimLive.join("; ")}); a tape can't replay it. Run it with sim-live.`
      : `First half: ${r.tune.reason} Second half: ${r.check.reason}` +
        (r.proven && !allFresh ? " Better on both halves, but on footage earlier experiments already used: it suggests, it doesn't prove. Record fresh footage and run a pre-registered experiment on it." : "") +
        (r.proven && !winConfirmed ? " Judged without locked measurements, so it can't be promoted." : "");
    await post({
      event: "experiment",
      approach: r.config.label,
      change: [...new Set(r.config.changes.map((c) => c.axis || c.path.split(".")[0]))].join(" + ") || "none (baseline)",
      candidate: { desc: r.config.label, changes: r.config.changes.map(({ path: q, value }) => ({ path: q, value })), runId: r.runId },
      experimentId: spec.id,
      verdict: r.verdict,
      promotable: r.promotable,
      summary: r.summary,
      hypothesis: winConfirmed ? winInfo.plain : `${targets.join(" or ")} better on both halves, no guard worse`,
      baselineSha,
      reproducibility,
      scorerVersion: SCORER_VERSION,
      tool: "study-experiment (exact tape replay)",
      fidelity: "exact",
      goldBy,
      specSha,
      winSha,
      winConfirmed,
      winPlain: winInfo?.plain || null,
      footage: prepared.map((p) => ({ id: p.clip.id, fresh: !p.seenBy.length, seenBy: p.seenBy })),
      halves: r.tune ? { tune: { verdict: r.tune.verdict, target: r.tune.target, improvement: r.tune.improvement, byTarget: r.tune.byTarget }, check: { verdict: r.check.verdict, target: r.check.target, improvement: r.check.improvement, byTarget: r.check.byTarget } } : null,
      commits: { tracker: repoState.commit, project: consumerState?.commit || null },
      clips: prepared.map((p) => {
        const pc = r.perClip[p.clip.id];
        const bc = base.perClip[p.clip.id];
        return {
          id: p.clip.id,
          runId: r.runId,
          status: p.clip.status.status,
          labelsSha256: p.clip.status.labelsSha256,
          goldBy: p.goldBy,
          metrics: pc ? { composite: pc.full.composite, grade: pc.full.grade, ...pc.full.metrics } : {},
          baselineMetrics: r === base || !bc ? null : { composite: bc.full.composite, ...bc.full.metrics },
        };
      }),
    });
  }

  const order = { PROVEN_BETTER: 0, BETTER_ON_SEEN_FOOTAGE: 1, BETTER_FIRST_HALF_ONLY: 2, NOT_BETTER: 3, WORSE: 4, NO_EFFECT: 5, NEEDS_SIM_LIVE: 6 };
  const ranked = [base, ...results.slice(1).sort((a, b) => (a === pick ? -1 : b === pick ? 1 : 0) || order[a.verdict] - order[b.verdict] || (a.tune && b.tune ? rank(a, b) : 0))];
  const result = {
    study: o.study,
    experiment: spec.id,
    fidelity: "exact",
    goldBy,
    reproducibility,
    clips: prepared.map((p) => ({ id: p.clip.id, reference: p.ref.runId, judged: p.judged, halves: p.halves, fresh: !p.seenBy.length, seenBy: p.seenBy })),
    pick: pick ? { config: pick.config.id, runId: pick.runId, promotable: pick.promotable } : null,
    leaderboard: ranked.map((r) => ({
      config: r.config.id,
      label: r.config.label,
      runId: r.runId,
      verdict: r.verdict,
      promotable: Boolean(r.promotable),
      changedOutputs: r.changedOutputs,
      firstHalf: r.tune ? { verdict: r.tune.verdict, target: r.tune.target, improvement: r.tune.improvement } : null,
      secondHalf: r.check ? { verdict: r.check.verdict, target: r.check.target, improvement: r.check.improvement } : null,
      summary: r.summary,
    })),
  };
  if (o.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`# Experiment ${spec.id} on ${o.study}: exact tape replay, ${clips.length} gold clip(s)${goldBy === "agent" ? " (gold checked by an AI)" : ""}, ${configs.length - 1} configs, ${reproducibility}\n`);
    console.log("| Config | Verdict | First half | Second half | Outputs changed |\n| --- | --- | --- | --- | ---: |");
    for (const r of ranked) {
      const h = (x) => (x ? `${x.verdict}${x.target ? ` (${x.target} ${x.improvement})` : ""}` : "—");
      console.log(`| ${r.config.label} | ${r.verdict}${r.promotable ? " · PROMOTABLE" : ""} | ${h(r.tune)} | ${h(r.check)} | ${r === base ? "—" : r.changedOutputs} |`);
    }
    if (pick) console.log(`\nPick: ${pick.config.label} (run ${pick.runId}).${pick.promotable ? ` Promote with: node scripts/study-experiment.mjs --study ${o.study} --promote-run ${pick.runId}` : allFresh ? " Not promotable yet (needs gold on every clip and a clean commit)." : " Not promotable: earlier experiments already used this footage. Prove it on fresh footage."}`);
    else console.log("\nNo config is proven better on both halves.");
  }
  return result;
}

/** Gym studies promote through the hub, into the scenario's saved defaults (scenario_defaults.py). */
async function promoteThroughHub(o) {
  const res = await hubJson(`${o.trackerUrl}/api/studies/${o.study}/promote`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ runId: o.promoteRun, force: Boolean(o.force), by: "study-experiment" }),
  });
  console.log(`Promoted ${o.promoteRun} into ${res.label}:\n- ${(res.changes || []).map((c) => `${c.path}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`).join("\n- ")}`);
  if (res.forcedPast?.length) console.log(`Forced past: ${res.forcedPast.join("; ")}`);
  console.log("Studio picks it up live (the hub broadcasts defaults_updated); the Gym scenario now runs with it.");
}

/**
 * A project's win, proposed back to the tracker (docs/QA_STUDIES.md §14). The changes a winning app run
 * made to its defaults become a ready-to-run experiment in the Gym study of the stack the app is built on
 * (tracker/gym/<stackId>), with a note in both studies and a footage request. Nothing changes in the
 * stack until that experiment wins on the stack's own gold footage and is promoted there.
 */
async function proposeUpstream(o) {
  const goal = loadGoal(o.goalPath);
  if (!goal?.baselineRecipe) throw new Error("--propose-upstream needs --goal <app>/qa/<surface>.goal.json (its baselineRecipe is what the run changed)");
  const refs = listVaultDatasets({ study: o.study });
  const run = refs.map((r) => readJson(path.join(r.dir, "runs", o.promoteRun, "run.json"))).find(Boolean);
  if (!run?.config?.recipe) throw new Error(`No run '${o.promoteRun}' with a recipe in study ${o.study}`);
  const source = readJson(path.join(studyDirFor(o.study), "study.json")) || {};
  const log = fs.existsSync(path.join(studyDirFor(o.study), "log.jsonl"))
    ? fs.readFileSync(path.join(studyDirFor(o.study), "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
    : [];
  const entry = [...log].reverse().find((e) => e.event === "experiment" && e.candidate?.runId === o.promoteRun);
  const withdrawn = withdrawalOf(entry, log);
  if ((!entry?.promotable || withdrawn) && !o.force) {
    throw new Error(`Run ${o.promoteRun} isn't a promotable winner in ${o.study} (verdict: ${entry?.verdict || "not logged"}${withdrawn ? `; withdrawn: ${withdrawn.reason}` : ""}). Only proven wins are proposed upstream (--force overrides).`);
  }
  const stackId = o.upstreamStack || run.config.recipe.activeStackId || goal.baselineRecipe.activeStackId;
  if (!stackId) throw new Error("Which Gym stack is this app built on? Its defaults name no activeStackId; pass --stack <stackId>.");
  const { changes } = promotedDefaults(goal.baselineRecipe, run.config.recipe);
  const portable = changes.filter((c) => c.path !== "calibrationOverrides.mirrorX" && c.path !== "activeStackId");
  if (!portable.length) throw new Error("That run changed nothing a Gym stack holds.");
  const axes = { settings: {}, bindings: {} };
  for (const c of portable) {
    const m = /^actionBindings\.([^.]+)\.primitiveId$/.exec(c.path);
    if (m) axes.bindings[m[1]] = [c.to];
    else axes.settings[c.path] = [c.to];
  }
  const project = String(o.study).split("/")[0];
  const what = portable.map((c) => `${c.path} ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`).join("; ");
  const gymRef = `tracker/gym/${stackId}`;
  const hub = o.trackerUrl;
  // The Gym scenario that stack plays in (sky-navigation → stack-sky-nav), from the saved defaults if known.
  const hubDefaults = await fetch(`${hub}/api/defaults`).then((r) => r.json()).catch(() => ({}));
  const stackScenario = (hubDefaults?.defaults?.stacks || []).find((s) => s?.id === stackId)?.gymScenarioId || "";
  const exists = await fetch(`${hub}/api/studies/${gymRef}/record.json`).then((r) => r.ok).catch(() => false);
  if (!exists) {
    await hubJson(`${hub}/api/studies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: "tracker",
        surface: "gym",
        id: stackId,
        title: `Gym stack · ${stackId}`,
        question: `Does ${project}'s winning change (${what}) also improve the ${stackId} stack on the Gym's own footage?`,
        success: `It wins on this stack's gold footage under the same gate it passed in ${o.study}, so it can ship in the stack (and to every app built on it).`,
        labels: source.labels ? { kinds: source.labels.kinds, mode: source.labels.mode } : undefined,
        scorer: source.scorer,
        defaultsTarget: { kind: "gym-stack", stackId, scenarioId: stackScenario },
        by: "study-experiment",
      }),
    });
  }
  const specId = `upstream-${project}-${o.promoteRun}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 80);
  const spec = {
    id: specId,
    hypothesis: `From ${o.study} run ${o.promoteRun} (${entry?.verdict || "forced"}): ${what}. It should help ${stackId} too.`,
    mode: "grid",
    axes: Object.fromEntries(Object.entries(axes).filter(([, v]) => Object.keys(v).length)),
    source: { study: o.study, runId: o.promoteRun, verdict: entry?.verdict || null },
  };
  const expDir = path.join(studyDirFor(gymRef), "experiments");
  fs.mkdirSync(expDir, { recursive: true });
  fs.writeFileSync(path.join(expDir, `${specId}.json`), JSON.stringify(spec, null, 2));
  const post = (ref, body) =>
    hubJson(`${hub}/api/studies/${ref}/log`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ by: "study-experiment", ...body }) });
  await post(gymRef, { event: "note", text: `Upstream proposal from ${o.study} (run ${o.promoteRun}, ${entry?.verdict || "forced"}): ${what}. Experiment ready: experiments/${specId}.json.` });
  await post(o.study, { event: "note", text: `Proposed upstream to Gym stack ${stackId} (${gymRef}): ${what}.` });
  await hubJson(`${hub}/api/studies/${gymRef}/requests`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ask: `In the Gym, on the ${stackId} stack: the same moves as ${o.study}'s footage (${(source.labels?.kinds || []).join(", ") || "its label kinds"}), plus stretches where nothing should fire.`,
      why: `Validate ${project}'s change on this stack's own footage before it ships in the stack.`,
      by: "study-experiment",
    }),
  }).catch(() => {});
  console.log(`Proposed upstream to ${gymRef}: ${what}`);
  console.log(`Run it once that study has gold footage:\n  node scripts/study-experiment.mjs --study ${gymRef} --experiment ${specId}`);
  console.log(`A win there promotes into the stack:\n  node scripts/study-experiment.mjs --study ${gymRef} --promote-run <runId>`);
}

async function promoteRun(o) {
  if (o.proposeUpstream) return proposeUpstream(o);
  const study = readJson(path.join(studyDirFor(o.study), "study.json")) || {};
  if (study.defaultsTarget && !o.goalPath) return promoteThroughHub(o);
  // An app study promotes into the app's defaults file, and only from a good arena.
  const rec = await hubJson(`${o.trackerUrl}/api/studies/${o.study}/record.json`).catch(() => null);
  if (rec && !rec.readiness?.arenaReady && !o.force) {
    throw new Error(`Study ${o.study} isn't a good arena yet (${(rec.readiness?.missing || []).join("; ")}). Pass --force to promote anyway.`);
  }
  const goal = loadGoal(o.goalPath);
  if (!goal?.baselineRecipePath) throw new Error("--promote-run needs --goal <goal.json> (its baselineRecipe is the defaults file to update)");
  const refs = listVaultDatasets({ study: o.study });
  const run = refs.map((r) => readJson(path.join(r.dir, "runs", o.promoteRun, "run.json"))).find(Boolean);
  if (!run?.config?.recipe) throw new Error(`No run '${o.promoteRun}' with a recipe in study ${o.study}`);
  const log = fs.existsSync(path.join(studyDirFor(o.study), "log.jsonl"))
    ? fs.readFileSync(path.join(studyDirFor(o.study), "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
    : [];
  const entry = [...log].reverse().find((e) => e.event === "experiment" && e.candidate?.runId === o.promoteRun);
  const withdrawn = withdrawalOf(entry, log);
  const curWin = await hubJson(`${o.trackerUrl}/api/studies/${o.study}/win`).catch(() => null);
  const winStands = curWin?.status === "confirmed" && !(curWin.openFeedback || []).length && entry?.winConfirmed && entry?.winSha === curWin.sha;
  const promotable = Boolean(entry?.promotable) && !withdrawn && winStands;
  if (!promotable && !o.force) {
    throw new Error(
      `Run ${o.promoteRun} isn't a promotable winner (verdict: ${entry?.verdict || "not logged"}${withdrawn ? `; withdrawn: ${withdrawn.reason}` : ""}${winStands ? "" : "; not judged by the study's current, confirmed win"}). Pass --force to promote anyway.`,
    );
  }
  const current = JSON.parse(fs.readFileSync(goal.baselineRecipePath, "utf8"));
  const { changes, defaults, hubPatch } = promotedDefaults(current, run.config.recipe);
  if (!changes.length) throw new Error("That run's settings already match the defaults.");
  fs.writeFileSync(goal.baselineRecipePath, `${JSON.stringify(defaults, null, 2)}\n`);
  const projectId = goal.goal.projectId || defaults.projectId;
  let hub = "not synced";
  try {
    await hubJson(`${o.trackerUrl}/api/projects/${encodeURIComponent(projectId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "X-SpatialTracker": "control" },
      body: JSON.stringify(hubPatch),
    });
    hub = "synced";
  } catch (err) {
    hub = `not synced (${err instanceof Error ? err.message : err})`;
  }
  const what = changes.map((c) => `${c.path}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`).join("; ");
  await hubJson(`${o.trackerUrl}/api/studies/${o.study}/log`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ event: "note", text: `Promoted ${run.label || o.promoteRun} (run ${o.promoteRun}, verdict ${entry?.verdict || "forced"}) into ${path.basename(goal.baselineRecipePath)}: ${what}. Hub project ${hub}.`, by: "study-experiment" }),
  }).catch(() => {});
  console.log(`Promoted ${o.promoteRun} into ${goal.baselineRecipePath}:\n- ${changes.map((c) => `${c.path}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`).join("\n- ")}`);
  console.log(`Hub project '${projectId}': ${hub}.`);
  try {
    console.log(execFileSync("git", ["-C", path.dirname(goal.baselineRecipePath), "diff", "--stat"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    // not a git repo
  }
  console.log("Commit the defaults change in the app repo (branch + PR) so the promotion ships.");
}

const opts = parseArgs(process.argv.slice(2));
(opts.promoteRun ? promoteRun(opts) : runExperiment(opts)).catch((err) => {
  console.error(`[study-experiment] ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
