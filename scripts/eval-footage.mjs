#!/usr/bin/env node
/**
 * Full-Stack Footage-to-Insights Replay & Layer-Attributed Diagnostics CLI
 * for `@spatial-tracker/sdk` + Local Perception Hub (`:8770`).
 *
 * Interoperates natively with BOTH:
 *   - Standalone reference packages (`gesture_timeline.json` v1.1 + `*_frames/frame_%04d.jpg`)
 *   - Spatial Tracker Dataset Vault (`~/.spatial-tracker/datasets/{untagged,staging,verified}/<id>/timeline.json` v2.0)
 *
 * Pipeline:
 *   1. Sequential Detector Extraction (streams 1..N frames in order to `:8770/api/infer` so
 *      `RunningMode.VIDEO` matches real-time playback) + local cache in `~/.spatial-tracker/eval-cache/`.
 *   2. Exact Production TypeScript SDK Replay (bundles `src/processors/gesture-engine.ts` +
 *      `src/processors/hand-anatomy.ts` in-memory via `esbuild` and executes frame-for-frame).
 *   3. Vault-Compatible `trace.json` Export + Confusion Matrix + Onset/Release Latencies +
 *      4 Nuance Stress Sub-Scores + Per-Card Audit Table + 4-Layer Root-Cause Attribution
 *      (L1 Detector, L2 Geometry, L3 Temporal FSM, L4 Consumer Signal).
 *
 * Usage:
 *   node scripts/eval-footage.mjs /Users/willpulier/Desktop/telescopemotorref
 *   node scripts/eval-footage.mjs /path/to/dataset --engine backend:mediapipe-hands,backend:apple-vision-hands
 *   node scripts/eval-footage.mjs /path/to/dataset --sweep --out /tmp/eval-run
 *   node scripts/eval-footage.mjs /path/to/dataset --compare-to /tmp/baseline/eval-report.json
 */

import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SCORER_VERSION,
  extractIdealSegments,
  extractActualSegmentsFromTrace,
  matchIdealVsActualInOut,
  computeCompositeQualityScore,
  computeFeelMetricsFromTrace,
  evaluateDatasetTraceCanonical,
  poolScenarioMetrics,
  aggregateModelAcrossScenarios,
  formatInOutMarkdownTable,
} from "./lib/in-out-matcher.mjs";
import {
  resolveDatasetRef,
  listVaultDatasets,
  getGitRepoState,
  verifyRunningHubCommit,
  computeClipStatus,
  studyDirFor,
} from "./lib/vault-resolver.mjs";
import {
  assertDatasetsAllowedForMode,
  checkParameterSweepAllowed,
  compareCandidateAgainstBaseline,
  evaluateGoalAbsolute,
} from "./lib/goal-evaluator.mjs";
import { judgeThesis, slimTraceRows } from "./lib/thesis-check.mjs";
import { buildInferSpec } from "./lib/infer-spec.mjs";
import { judgedRows } from "./lib/usable.mjs";

const REPLAYABLE_PURE_TS_FILES = new Set([
  "src/processors/gesture-engine.ts",
  "src/processors/hand-anatomy.ts",
  "src/core/serving-controls.ts",
  "src/protocol.ts",
  "src/processors/one-euro.ts",
  "src/processors/response-curves.ts",
]);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const DEFAULT_TRACKER_URL = process.env.SPATIAL_TRACKER_URL || "http://127.0.0.1:8770";
const EVAL_CACHE_DIR = path.join(
  process.env.SPATIAL_TRACKER_DATA_DIR || path.join(os.homedir(), ".spatial-tracker"),
  "eval-cache",
);

const STATE_ORDER = ["double_pinch", "pinch", "palm", "rest"];

function parseArgs(argv) {
  const opts = {
    input: "",
    suite: null,
    goalPath: null,
    candidatePath: null,
    candidateSrc: null,
    hypothesis: null,
    thesisPath: null,
    clipStatus: false,
    studyRef: null,
    baseline: false,
    replayTasks: null,
    approach: null,
    change: null,
    by: null,
    cadenceFrom: null,
    lagMs: 0,
    landmarksCache: null,
    tunables: [],
    evalHoldout: false,
    vaultVerified: false,
    recipePath: null,
    adapterPath: null,
    compareRefs: [],
    allowDirty: false,
    engines: ["backend:mediapipe-hands"],
    profile: "telescope",
    trackerUrl: DEFAULT_TRACKER_URL,
    refreshCache: false,
    pinchThreshold: null,
    bimanualGraceMs: null,
    outDir: null,
    compareTo: null,
    sweep: false,
    fullStack: false,
    json: false,
    maxFrames: null,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--engine" || arg === "--engines") {
      opts.engines = String(argv[++i] || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--suite") {
      opts.suite = path.resolve(argv[++i] || "");
    } else if (arg === "--goal") {
      opts.goalPath = path.resolve(argv[++i] || "");
    } else if (arg === "--candidate") {
      opts.candidatePath = path.resolve(argv[++i] || "");
    } else if (arg === "--cadence-from") {
      opts.cadenceFrom = path.resolve(argv[++i] || "");
    } else if (arg === "--landmarks-cache") {
      // "<file>" (single clip) or "<datasetId>=<file>" (goal mode: only that clip uses it)
      const v = String(argv[++i] || "");
      const eq = v.indexOf("=");
      opts.landmarksCache = eq > 0 ? { id: v.slice(0, eq), file: path.resolve(v.slice(eq + 1)) } : { id: null, file: path.resolve(v) };
    } else if (arg === "--lag-ms") {
      opts.lagMs = Number(argv[++i] || 0);
    } else if (arg === "--candidate-src") {
      opts.candidateSrc = path.resolve(argv[++i] || "");
    } else if (arg === "--hypothesis") {
      opts.hypothesis = String(argv[++i] || "").trim();
    } else if (arg === "--thesis") {
      opts.thesisPath = path.resolve(argv[++i] || "");
    } else if (arg === "--tunables") {
      opts.tunables = String(argv[++i] || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--eval-holdout") {
      opts.evalHoldout = true;
    } else if (arg === "--clip-status") {
      opts.clipStatus = true;
    } else if (arg === "--study") {
      opts.studyRef = String(argv[++i] || "").trim();
    } else if (arg === "--baseline") {
      opts.baseline = true;
    } else if (arg === "--replay-tasks") {
      opts.replayTasks = String(argv[++i] || "").split(",").map((t) => t.trim()).filter(Boolean);
    } else if (arg === "--approach") {
      opts.approach = String(argv[++i] || "").trim() || null;
    } else if (arg === "--change") {
      opts.change = String(argv[++i] || "").trim() || null;
    } else if (arg === "--by") {
      opts.by = String(argv[++i] || "").trim() || null;
    } else if (arg === "--vault-verified") {
      opts.vaultVerified = true;
    } else if (arg === "--recipe") {
      opts.recipePath = path.resolve(argv[++i] || "");
    } else if (arg === "--adapter") {
      opts.adapterPath = path.resolve(argv[++i] || "");
    } else if (arg === "--compare-refs") {
      opts.compareRefs = String(argv[++i] || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--allow-dirty") {
      opts.allowDirty = true;
    } else if (arg === "--profile") {
      opts.profile = String(argv[++i] || "telescope").trim();
    } else if (arg === "--tracker-url") {
      opts.trackerUrl = String(argv[++i] || DEFAULT_TRACKER_URL).replace(/\/+$/, "");
    } else if (arg === "--refresh-cache") {
      opts.refreshCache = true;
    } else if (arg === "--pinch-threshold") {
      opts.pinchThreshold = Number(argv[++i]);
    } else if (arg === "--bimanual-grace") {
      opts.bimanualGraceMs = Number(argv[++i]);
    } else if (arg === "--out") {
      opts.outDir = path.resolve(argv[++i] || "");
    } else if (arg === "--compare-to") {
      opts.compareTo = path.resolve(argv[++i] || "");
    } else if (arg === "--sweep") {
      opts.sweep = true;
    } else if (arg === "--full-stack") {
      opts.fullStack = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--max-frames") {
      opts.maxFrames = Number(argv[++i]);
    } else if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
    }
  }
  if (!positional[0] && !opts.suite && !opts.vaultVerified && !opts.goalPath && !opts.clipStatus && !opts.baseline) {
    printUsage();
    process.exit(1);
  }
  if (positional[0]) opts.input = positional[0];
  return opts;
}

function printUsage() {
  console.log(`Usage:
  node scripts/eval-footage.mjs <vault-id|dataset-dir|timeline.json> [options]
  node scripts/eval-footage.mjs --goal <goal.json> [--eval-holdout] [options]
  node scripts/eval-footage.mjs --goal <goal.json> --candidate <recipe.json> --hypothesis <metric>
  node scripts/eval-footage.mjs --goal <goal.json> --sweep --hypothesis <metric> [--tunables a.b,c.d] [--out <dir>]
  node scripts/eval-footage.mjs --goal <goal.json> --compare-refs <baseRef,candRef> --hypothesis <metric>
  node scripts/eval-footage.mjs --suite <suite.json> [options]
  node scripts/eval-footage.mjs --vault-verified [options]
  node scripts/eval-footage.mjs --clip-status [--study <project/surface/study>] [--json]
  node scripts/eval-footage.mjs --study <project/surface/study> --baseline [--goal <goal.json> | --recipe <recipe.json>]
  node scripts/eval-footage.mjs --goal <goal.json> --study <project/surface/study> --approach <id> [--candidate <recipe.json>] [--thesis <thesis.json>]

Options:
  --goal <goal.json>      Score the project's defaults (goal.baselineRecipe) on every train clip (or holdout with --eval-holdout)
  --candidate <recipe>    With --goal: gate verdict for this recipe vs the project's defaults across all train clips
  --candidate-src <dir>   With --goal: score SDK code from <dir>/src (a copy of this repo's src/ with your change) vs the
                          current tree. Fast scratch iteration on code ideas; never promotable (commit + --compare-refs)
  --hypothesis <metric>   Metric the change is meant to improve (must be declared in the goal with a minimum gain)
  --thesis <thesis.json>  With --candidate/--candidate-src: also judge whether the trial changed exactly the events the
                          thesis predicted and nothing else (report-only; never changes the gate verdict)
  --tunables <a,b>        With --goal --sweep: limit the sweep to these declared goal.tunables paths
  --cadence-from <trace>  Replay at a live run's frame timing (one step per live trace row)
  --lag-ms <n>            With --cadence-from: feed landmarks from n ms earlier (pipeline lag model)
  --landmarks-cache <f>   Scratch analysis: replay this exact eval-cache file, or <datasetId>=<file> in goal mode (never promotable)
  --vault-verified        Evaluate all verified train datasets from ~/.spatial-tracker/datasets/verified/
  --clip-status           List every vault clip as VALID / INCOMPLETE / INVALID with the reasons (no scoring)
  --baseline              With --study: replay each clip with the project's current defaults (from --goal or --recipe)
                          and store it on the hub as run replay-defaults; graded once the clip's gold is locked
  --study <p/s/study>     Score that QA study's footage instead of the goal's clip list, and log the run to the study
                          as an experiment (docs/QA_STUDIES.md). --approach <id> names the approach being tried,
                          --change says what kind of change it is (settings, code, swap model, stack model, gesture)
  --recipe <recipe.json>  Apply full StackCandidateRecipe (modelOverrides, modelParamOverrides, calibrationOverrides, interactionConfig, actionShapers)
  --adapter <adapter.ts>  Optional pure consumer adapter (e.g. sky-intent-adapter.ts) for offline sky kinematics & FOV-relative release drift
  --compare-refs <a,b>    With --goal: gate verdict for code refs via ephemeral worktrees (out-of-scope changes route to Stage 2)
  --allow-dirty           Permit scratch run on uncommitted tree (stamped UNREPRODUCIBLE_DIRTY)
  --suite <suite.json>    Evaluate the SAME config across N separate scenario clips (mean + worst-case floor)
  --engine <id[,id2]>     Hand engine(s): backend:mediapipe-hands (default), backend:apple-vision-hands
  --profile <name>        telescope | sky-control | default
  --tracker-url <url>     Hub URL (default: ${DEFAULT_TRACKER_URL})
  --refresh-cache         Force re-extraction from :8770 instead of reusing landmark cache
  --pinch-threshold <n>   Override cal.pinchThreshold (e.g. 0.055)
  --bimanual-grace <ms>   Override profile.bimanualGraceMs (e.g. 72)
  --out <dir>             Save trace.json, in_out_comparison.json, and eval-report.{json,md} to <dir>
  --compare-to <json>     Show before/after metric deltas against a saved eval-report.json
  --sweep                 With --goal: gated sweep over goal.tunables. Without --goal: single-clip diagnostic plateau table
  --max-frames <n>        Limit evaluation to first N frames (smoke mode)
  --json                  Print full JSON report to stdout`);
}

function resolveDataset(inputPath, { allowUnlabeled = false } = {}) {
  const ref = resolveDatasetRef(inputPath);
  const datasetDir = ref.dir;
  const timelinePath = ref.timelinePath;
  const eventsPath = ref.eventsPath;
  if (!timelinePath && !eventsPath && !allowUnlabeled) {
    throw new Error(`Could not locate timeline.json, gesture_timeline.json, or events.json under ${inputPath}`);
  }
  const timeline = timelinePath ? JSON.parse(fs.readFileSync(timelinePath, "utf8")) : null;
  const eventsDoc = eventsPath ? JSON.parse(fs.readFileSync(eventsPath, "utf8")) : null;
  const sv = timeline?.sourceVideo || {};
  const framesPattern = sv.frameFilenamePattern || "frames/frame_%04d.jpg";
  const resolveFramePath = (frameNum) => {
    const rel = framesPattern.replace(/%0(\d+)d/, (_, w) => String(frameNum).padStart(Number(w), "0"));
    const p1 = path.join(datasetDir, rel);
    if (fs.existsSync(p1)) return p1;
    const p2 = path.join(datasetDir, "frames", `frame_${String(frameNum).padStart(4, "0")}.jpg`);
    if (fs.existsSync(p2)) return p2;
    return p1;
  };
  return { ref, datasetDir, timelinePath, eventsPath, timeline, eventsDoc, resolveFramePath };
}

function slugify(str) {
  return String(str || "item")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
}

/** Bundle live TypeScript SDK processors (and optional pure consumer adapter) in-memory via esbuild. */
// Files actually bundled into the offline replay, per source root (from esbuild's metafile).
const REPLAYED_INPUTS = new Map();

async function listReplayedFiles(root = REPO_ROOT) {
  const key = path.resolve(root);
  if (!REPLAYED_INPUTS.has(key)) await loadSdkProcessors(root, null);
  return (REPLAYED_INPUTS.get(key) || [])
    .filter((p) => p !== "<stdin>")
    .map((p) => p.split(path.sep).join("/"))
    .filter((p) => !p.startsWith("..") && !path.isAbsolute(p));
}

async function loadSdkProcessors(resolveRoot = REPO_ROOT, adapterPath = null) {
  const esbuildPath = path.join(REPO_ROOT, "node_modules", "esbuild", "lib", "main.js");
  if (!fs.existsSync(esbuildPath)) {
    throw new Error(`esbuild not found at ${esbuildPath}. Run 'npm install' in spatial-tracker first.`);
  }
  const esbuild = await import(esbuildPath);
  const adapterExport = adapterPath && fs.existsSync(adapterPath)
    ? `export { translateSpatialFrameToSkyIntent } from ${JSON.stringify(path.resolve(adapterPath))};`
    : "";
  const entryCode = `
    export { SpatialGestureEngine, buildSpatialHandFromLandmarks } from "./src/processors/gesture-engine.ts";
    export { extractHandAnatomy, computePalmFacing } from "./src/processors/hand-anatomy.ts";
    export { DEFAULT_CALIBRATION, DEFAULT_UX_PROFILE, createEmptySpatialFrame } from "./src/protocol.ts";
    export { DEFAULT_ACTION_SHAPERS, ZOOM_CURVE_PRESETS } from "./src/core/serving-controls.ts";
    ${adapterExport}
  `;
  const result = await esbuild.build({
    stdin: {
      contents: entryCode,
      resolveDir: resolveRoot,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    logLevel: "silent",
    metafile: true,
    absWorkingDir: path.resolve(resolveRoot), // metafile input paths come back relative to this root
  });
  REPLAYED_INPUTS.set(path.resolve(resolveRoot), Object.keys(result.metafile?.inputs || {}));
  const jsCode = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(jsCode, "utf8").toString("base64")}`;
  return await import(dataUrl);
}

function stableJsonHash(obj) {
  const canonical = JSON.stringify(obj, (_, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.keys(v).sort().reduce((acc, k) => {
        acc[k] = v[k];
        return acc;
      }, {});
    }
    return v;
  });
  return crypto.createHash("sha1").update(canonical || "{}").digest("hex").slice(0, 10);
}

function loadRecipe(recipePath) {
  if (!recipePath) return null;
  if (!fs.existsSync(recipePath)) {
    throw new Error(`Recipe file not found: ${recipePath}`);
  }
  return JSON.parse(fs.readFileSync(recipePath, "utf8"));
}

/** Build UX profile + calibration matching profile + optional full StackCandidateRecipe overrides. */
function buildProfileConfig(sdk, profileName, overrides = {}, recipe = null) {
  const recipeCal = recipe?.calibrationOverrides || recipe?.calibration || {};
  const recipeUx = recipe?.interactionConfig || {};
  const recipeShapers = recipe?.actionShapers || {};
  // Project manifests declare bindings as { action: { enabled, primitiveId } }; map them onto the UX profile.
  const recipeBindings = {};
  const recipeChannels = {};
  for (const [action, bind] of Object.entries(recipe?.actionBindings || {})) {
    if (!bind || typeof bind !== "object") continue;
    if (typeof bind.primitiveId === "string") recipeBindings[action] = bind.primitiveId;
    if (typeof bind.enabled === "boolean") recipeChannels[action] = bind.enabled;
  }
  const zoomPresetName = recipe?.zoomCurvePreset || "sky-telescope";
  const baseCal = {
    ...sdk.DEFAULT_CALIBRATION,
    mirrorX: false, // Reference video frames are unmirrored raw frames
    kinematicFilter: "one-euro",
    minCutoffHz: 1.4,
    betaSpeed: 0.08,
    deadzone: 0.06,
    ...recipeCal,
    pinchThreshold: overrides.pinchThreshold ?? recipeCal.pinchThreshold ?? 0.055,
    operatorLockMode: recipeCal.operatorLockMode ?? "auto-active",
    maxSubjects: recipeCal.maxSubjects ?? 4,
  };
  const mergedShapers = {
    ...sdk.DEFAULT_ACTION_SHAPERS,
    ...recipeShapers,
    zoom: {
      ...(sdk.DEFAULT_ACTION_SHAPERS?.zoom || {}),
      ...(recipeShapers?.zoom || {}),
    },
  };
  if (profileName === "default") {
    return {
      cal: baseCal,
      uxProfile: {
        ...sdk.DEFAULT_UX_PROFILE,
        ...recipeUx,
        // Any app's gesture→action bindings apply here too, not only telescope's profile.
        enabledChannels: { ...sdk.DEFAULT_UX_PROFILE.enabledChannels, ...recipeChannels, ...(recipeUx.enabledChannels || {}) },
        bindings: { ...sdk.DEFAULT_UX_PROFILE.bindings, ...recipeBindings, ...(recipeUx.bindings || {}) },
        bimanualGraceMs: overrides.bimanualGraceMs ?? recipeUx.bimanualGraceMs ?? sdk.DEFAULT_UX_PROFILE.bimanualGraceMs,
        restZoneBottomY: recipeUx.restZoneBottomY ?? 0.9,
        requirePalmFacing: recipeUx.requirePalmFacing ?? false,
      },
      shapers: mergedShapers,
    };
  }
  // Default: "telescope" / "sky-control"
  return {
    cal: baseCal,
    uxProfile: {
      ...sdk.DEFAULT_UX_PROFILE,
      ...recipeUx,
      enabledChannels: {
        ...sdk.DEFAULT_UX_PROFILE.enabledChannels,
        aim: true,
        select: true,
        pan: true,
        zoom: true,
        close: true,
        grabThrow: false,
        walkDepth: false,
        ...recipeChannels,
        ...(recipeUx.enabledChannels || {}),
      },
      bindings: {
        ...sdk.DEFAULT_UX_PROFILE.bindings,
        aim: "palm-center",
        select: "depth-poke",
        pan: "pinch-drag",
        zoom: "two-hand-pinch",
        close: "shake-cancel",
        ...recipeBindings,
        ...(recipeUx.bindings || {}),
      },
      bimanualGraceMs: overrides.bimanualGraceMs ?? recipeUx.bimanualGraceMs ?? 72,
      restZoneBottomY: recipeUx.restZoneBottomY ?? 0.9,
      requirePalmFacing: recipeUx.requirePalmFacing ?? false,
    },
    shapers: {
      ...mergedShapers,
      zoom: {
        ...(sdk.ZOOM_CURVE_PRESETS?.[zoomPresetName] || sdk.ZOOM_CURVE_PRESETS?.["sky-telescope"] || {}),
        deadzoneUnits: 0.038,
        ...(recipeShapers?.zoom || {}),
      },
    },
  };
}

/** Compute pure 2D screen-plane distal-pad ratio & 3D Z delta for L1/L2 root-cause attribution. */
function inspectRawHandGeometry(rawHand, aspectRatio = 16 / 9) {
  const lms = rawHand.landmarks || [];
  if (lms.length < 21) return { pad2d: null, tip2d: null, tip3d: null, dzNorm: null };
  const p2 = (i) => [lms[i].x * aspectRatio, lms[i].y];
  const d2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const lerp2 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const sc2 = Math.max(0.035, d2(p2(0), p2(9)), d2(p2(5), p2(17)) * 1.12);
  const tip2d = d2(p2(4), p2(8)) / sc2;
  const a0 = lerp2(p2(3), p2(4), 0.65);
  const a1 = p2(4);
  const b0 = lerp2(p2(7), p2(8), 0.65);
  const b1 = p2(8);
  const aMid = lerp2(a0, a1, 0.5);
  const bMid = lerp2(b0, b1, 0.5);
  const ptSeg = (p, s0, s1) => {
    const vx = s1[0] - s0[0];
    const vy = s1[1] - s0[1];
    const den = vx * vx + vy * vy;
    const t = den > 1e-10 ? Math.max(0, Math.min(1, ((p[0] - s0[0]) * vx + (p[1] - s0[1]) * vy) / den)) : 1;
    return Math.hypot(p[0] - (s0[0] + vx * t), p[1] - (s0[1] + vy * t));
  };
  const pad2d =
    Math.min(
      ptSeg(a1, b0, b1),
      ptSeg(b1, a0, a1),
      ptSeg(a0, b0, b1),
      ptSeg(b0, a0, a1),
      ptSeg(aMid, b0, b1),
      ptSeg(bMid, a0, a1),
    ) / sc2;

  let tip3d = null;
  let dzNorm = null;
  const wl = rawHand.worldLandmarks;
  if (Array.isArray(wl) && wl.length >= 21) {
    const d3 = (i, j) =>
      Math.hypot(wl[i].x - wl[j].x, wl[i].y - wl[j].y, wl[i].z - wl[j].z);
    const sc3 = Math.max(0.03, d3(0, 9), d3(5, 17) * 1.12);
    tip3d = d3(4, 8) / sc3;
    dzNorm = Math.abs(wl[4].z - wl[8].z) / sc3;
  }
  return { pad2d, tip2d, tip3d, dzNorm };
}

function getCachePath(datasetDir, totalFrames, inferSpec, trackingCodeHash) {
  const dirHash = crypto.createHash("sha1").update(datasetDir).digest("hex").slice(0, 8);
  const baseName = slugify(path.basename(datasetDir));
  const engSlug = slugify(inferSpec.engines.hands || "hands");
  const specHash = stableJsonHash({
    tasks: inferSpec.tasks,
    engines: inferSpec.engines,
    modelParams: inferSpec.modelParams,
    trackingCodeHash: trackingCodeHash || "unknown",
    ...(inferSpec.mirrorX ? { mirrorX: true } : {}),
  });
  return path.join(
    EVAL_CACHE_DIR,
    `${baseName}-${dirHash}-${totalFrames}f-${engSlug}-${specHash}.json`,
  );
}

async function extractOrLoadLandmarks({
  datasetDir,
  timeline,
  resolveFramePath,
  engineId,
  trackerUrl,
  refreshCache,
  maxFrames,
  fullStack = false,
  recipe = null,
  repoState = null,
  allowDirty = false,
  mirrored = false,
  replayTasks = null,
}) {
  const framesRows = (timeline.frames || []).slice(0, maxFrames || undefined);
  const totalFrames = framesRows.length;
  // Same mirror flag the live pipeline sends to the hub for this camera.
  const inferSpec = { ...buildInferSpec(engineId, fullStack, recipe, replayTasks), ...(mirrored ? { mirrorX: true } : {}) };
  const trackingCodeHash = repoState?.serviceCodeHash || "unknown";
  const cachePath = getCachePath(datasetDir, totalFrames, inferSpec, trackingCodeHash);

  if (!refreshCache && fs.existsSync(cachePath)) {
    const cached = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (Array.isArray(cached.frames) && cached.frames.length === totalFrames) {
      return { cache: cached, fromCache: true, cachePath };
    }
  }

  // Verify :8770 hub is reachable AND matches candidate commit (Build Note #2!)
  let hubInfo;
  try {
    hubInfo = await verifyRunningHubCommit(trackerUrl, repoState?.commit, {
      allowDirty,
      expectedServiceTree: repoState?.dirty ? null : repoState?.serviceCodeHash,
    });
  } catch (err) {
    throw new Error(
      `No cached landmarks at ${cachePath}, and Spatial Tracker Hub verification failed at ${trackerUrl}: ${err instanceof Error ? err.message : err}`,
    );
  }
  const actualCodeHash = hubInfo.runningServiceTree || trackingCodeHash;

  // Warm up requested engines cleanly
  try {
    await fetch(`${trackerUrl}/api/warmup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-SpatialTracker": "control" },
      body: JSON.stringify({ engines: Object.values(inferSpec.engines) }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    // Non-fatal
  }

  const tStart = Date.now();
  const extracted = [];
  let totalInferMs = 0;

  process.stderr.write(
    `[eval-footage] Extracting ${totalFrames} sequential frames via ${JSON.stringify(inferSpec.engines)} (params=${JSON.stringify(inferSpec.modelParams)}, serviceTree=${actualCodeHash})...\n`,
  );
  for (let i = 0; i < totalFrames; i++) {
    const row = framesRows[i];
    const frameNum = Number(row[0]);
    const ptsSec = Number(row[1]);
    const imgPath = resolveFramePath(frameNum);
    const jpegBase64 = fs.readFileSync(imgPath).toString("base64");

    const reqBody = {
      jpegBase64,
      tasks: inferSpec.tasks,
      engines: inferSpec.engines,
      modelParams: inferSpec.modelParams,
      mirrorX: Boolean(inferSpec.mirrorX),
      broadcast: false,
    };
    const t0 = performance.now();
    const res = await fetch(`${trackerUrl}/api/infer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reqBody),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`:8770 /api/infer failed on frame ${frameNum}: HTTP ${res.status}`);
    }
    const data = await res.json();
    const dtMs = performance.now() - t0;
    totalInferMs += dtMs;

    const rawHands = (data.hands || []).map((h) => ({
      id: h.id,
      handedness: h.handedness,
      score: h.score,
      engineId: h.engineId || engineId,
      landmarks: h.landmarks,
      worldLandmarks: h.worldLandmarks || undefined,
      backendPinchRatio: h.pinchRatio,
      backendPalmFacing: h.palmFacing,
      palmCenter: h.palmCenter,
    }));

    extracted.push({
      frame: frameNum,
      ptsSec,
      inferMs: Number(dtMs.toFixed(2)),
      hands: rawHands,
      face: fullStack ? (data.face || null) : null,
      depth: fullStack ? (data.depth || null) : null,
      subjectsCount: fullStack ? (data.subjects || []).length : null,
    });

    if ((i + 1) % 200 === 0 || i + 1 === totalFrames) {
      const elapsedSec = (Date.now() - tStart) / 1000;
      const fps = (i + 1) / Math.max(0.01, elapsedSec);
      process.stderr.write(
        `  [${engineId}] ${i + 1}/${totalFrames} frames (${fps.toFixed(1)} fps, avg ${(totalInferMs / (i + 1)).toFixed(1)} ms/f)\n`,
      );
    }
  }

  const cacheObj = {
    schemaVersion: "1.0",
    extractedAt: new Date().toISOString(),
    datasetDir,
    engineId,
    totalFrames,
    avgInferMs: Number((totalInferMs / Math.max(1, totalFrames)).toFixed(2)),
    frames: extracted,
  };
  // Only cache landmarks under this key when the hub that produced them is running the same
  // service/ code the key names; otherwise a scratch run would poison later official runs.
  const requestedDirty = Boolean(repoState?.dirty);
  const hubDirty = Boolean(hubInfo.runningDirty);
  const hubMatchesKey = requestedDirty
    ? hubDirty
    : !hubDirty && Boolean(hubInfo.runningServiceTree) && hubInfo.runningServiceTree === repoState?.serviceCodeHash;
  if (!hubMatchesKey) {
    process.stderr.write(
      `[eval-footage] Not caching: hub service code (${hubInfo.runningServiceTree || "?"}${hubDirty ? ", dirty" : ""}) differs from the requested tree (${trackingCodeHash}${requestedDirty ? ", dirty" : ""}).\n`,
    );
    return { cache: cacheObj, fromCache: false, cachePath: null };
  }
  fs.mkdirSync(EVAL_CACHE_DIR, { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(cacheObj));
  return { cache: cacheObj, fromCache: false, cachePath };
}

/** Map SpatialControlSignals -> canonical 4-state label matching service/datasets/schemas.py */
function mapControlsToState(ctrl, handsCount) {
  const gesture = String(ctrl.gesture || "").toLowerCase();
  const ch = String(ctrl.diagnostics?.activeChannel || "").toLowerCase();
  if (gesture === "two-hand-scale" || ch === "zoom") return "double_pinch";
  if (
    gesture === "grab-pan" ||
    gesture === "pinch-tap" ||
    ch === "pan" ||
    ch === "grabthrow"
  ) {
    return "pinch";
  }
  if (
    gesture === "open-palm" ||
    gesture === "point" ||
    ch === "aim" ||
    handsCount >= 1
  ) {
    return "palm";
  }
  return "rest";
}

function percentile(sortedArr, p) {
  if (!sortedArr.length) return null;
  const idx = Math.min(sortedArr.length - 1, Math.max(0, Math.floor((sortedArr.length - 1) * p)));
  return Number(sortedArr[idx].toFixed(3));
}

function computeMetrics(truthStates, predStates, mask = null) {
  const confusion = {};
  for (const r of STATE_ORDER) {
    confusion[r] = {};
    for (const c of STATE_ORDER) confusion[r][c] = 0;
  }
  let total = 0;
  let exact = 0;
  for (let i = 0; i < truthStates.length; i++) {
    if (mask && !mask[i]) continue;
    const t = truthStates[i];
    const p = predStates[i];
    total++;
    if (t === p) exact++;
    if (confusion[t] && confusion[t][p] !== undefined) confusion[t][p]++;
  }
  const perState = {};
  const activeF1s = [];
  for (const st of STATE_ORDER) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let support = 0;
    for (let i = 0; i < truthStates.length; i++) {
      if (mask && !mask[i]) continue;
      const t = truthStates[i];
      const p = predStates[i];
      if (t === st) support++;
      if (t === st && p === st) tp++;
      else if (t !== st && p === st) fp++;
      else if (t === st && p !== st) fn++;
    }
    const prec = tp + fp > 0 ? tp / (tp + fp) : support === 0 ? 1 : 0;
    const rec = tp + fn > 0 ? tp / (tp + fn) : fp === 0 ? 1 : 0;
    const f1 = prec + rec > 0 ? (2 * prec * rec) / (prec + rec) : 0;
    if (support > 0) activeF1s.push(f1);
    perState[st] = {
      support,
      tp,
      fp,
      fn,
      precision: Number((prec * 100).toFixed(2)),
      recall: Number((rec * 100).toFixed(2)),
      f1: Number((f1 * 100).toFixed(2)),
    };
  }
  const macroF1 = activeF1s.length
    ? Number(((activeF1s.reduce((a, b) => a + b, 0) / activeF1s.length) * 100).toFixed(2))
    : 0;
  const frameAccuracy = total > 0 ? Number(((exact / total) * 100).toFixed(2)) : 0;
  return { evaluatedFrames: total, exactMatchFrames: exact, frameAccuracy, macroF1, perState, confusion };
}

function replayAndScore({ sdk, timeline, cache, profileName, overrides = {}, recipe = null, mirrored = false, schedule = null }) {
  const sv = timeline.sourceVideo || {};
  const aspectRatio = (sv.width || 1920) / Math.max(1, sv.height || 1080);
  const segments = timeline.segments || [];
  const segByIdx = new Map(segments.map((s) => [Number(s.index), s]));
  const gtFrames = (timeline.frames || []).slice(0, cache.frames.length);

  const { cal, uxProfile, shapers } = buildProfileConfig(sdk, profileName, overrides, recipe);
  // Live passes one mirror flag to the hub, hand builder, anatomy and engine; replay does the same.
  cal.mirrorX = Boolean(mirrored);
  const engine = new sdk.SpatialGestureEngine();

  // Optional deterministic pure Sky-Intent adapter kinematics (when --adapter is passed)
  const hasAdapter = typeof sdk.translateSpatialFrameToSkyIntent === "function";
  let simAzDeg = 180;
  let simAltDeg = 35;
  let simFovDeg = 76;
  let prevPtsSec = null;
  let uniqueHandsTick = 0;

  const trace = [];
  const truthStates = [];
  const predStates = [];
  const nonSkewMask = [];
  const boundaryTolMask = [];
  const frameDetails = [];

  // Detector & geometry telemetry stats
  const distStats = {
    pinchedRatio: [],
    openRatio: [],
    pinchedPad2d: [],
    openPad2d: [],
    pinchedDz: [],
    openDz: [],
    palmFacingValues: [],
    negPalmFacingHands: 0,
    totalDetectedHands: 0,
    framesUnder2Hands: 0,
    expected2HandFrames: 0,
  };

  // Layer-attributed root-cause counters
  const rootCauseCounts = {
    L1_DETECTOR_DROPOUT: 0,
    L1_HANDEDNESS_FLIP: 0,
    L1_Z_HALLUCINATION: 0,
    L2_GEOMETRY_BIAS: 0,
    L3_SLOT_BLINDNESS: 0,
    L3_THRESHOLD_OVERLAP: 0,
    L3_SKEW_OR_GRACE_LEAK: 0,
    L3_CLUTCH_MISLABEL: 0,
  };

  // Precompute which frames sit within ±1f of a primary segment transition
  const transitionFrames = new Set();
  for (const s of segments) {
    for (let d = -1; d <= 1; d++) {
      transitionFrames.add(Number(s.inFrame) + d);
      transitionFrames.add(Number(s.outFrame) + d);
    }
  }

  let pinchTapMislabels = 0;
  let lastSelectSeq = 0;
  let lastDeselectSeq = 0;
  let selectEvents = 0;
  let deselectEvents = 0;

  // Optional live-cadence schedule: each step shows video frame `truthIdx`, feeds the engine the
  // landmarks of frame `srcIdx` (pipeline lag), at engine time `tsMs` (the live run's wall clock).
  const stepCount = schedule ? schedule.length : gtFrames.length;
  for (let k = 0; k < stepCount; k++) {
    const i = schedule ? schedule[k].truthIdx : k;
    const srcIdx = schedule ? schedule[k].srcIdx : k;
    const gtRow = gtFrames[i];
    const frameNum = Number(gtRow[0]);
    const ptsSec = Number(gtRow[1]);
    const segIdx = Number(gtRow[2]);
    const gtL = Number(gtRow[3]) === 1;
    const gtR = Number(gtRow[4]) === 1;
    const gtLCx = gtRow[7];
    const gtRCx = gtRow[8];
    const seg = segByIdx.get(segIdx) || { state: "palm", intentRole: "primary" };
    const truthState = seg.state;

    const cachedFrame = cache.frames[srcIdx];
    const rawHands = cachedFrame.hands || [];

    // Reconstruct SpatialHands using LIVE TS buildSpatialHandFromLandmarks so L2 geometry edits apply instantly!
    const builtHands = rawHands.map((rh) =>
      sdk.buildSpatialHandFromLandmarks({
        id: rh.id,
        handedness: rh.handedness,
        score: rh.score,
        landmarks: rh.landmarks,
        worldLandmarks: rh.worldLandmarks,
        mirrorX: Boolean(mirrored),
        aspectRatio,
        engineId: rh.engineId,
      }),
    );

    const timestampMs = schedule ? schedule[k].tsMs : Math.round(ptsSec * 1000) + 100;
    const ctrl = engine.update({
      hands: builtHands,
      face: cachedFrame.face || null,
      pose: null,
      depth: cachedFrame.depth || null,
      timestampMs,
      calibration: cal,
      uxProfile,
      actionShapers: shapers,
      aspectRatio,
      mirrored: Boolean(mirrored),
    });

    const predState = mapControlsToState(ctrl, builtHands.length);
    truthStates.push(truthState);
    predStates.push(predState);
    nonSkewMask.push(seg.intentRole !== "transition_skew");
    boundaryTolMask.push(seg.intentRole !== "transition_skew" && !transitionFrames.has(frameNum));

    // Match hands to screen-left / screen-right ground truth channels
    const expectedHands = (gtLCx != null ? 1 : 0) + (gtRCx != null ? 1 : 0);
    if (expectedHands >= 2) {
      distStats.expected2HandFrames++;
      if (builtHands.length < 2) distStats.framesUnder2Hands++;
    }

    let leftHandInfo = null;
    let rightHandInfo = null;
    for (let hi = 0; hi < builtHands.length; hi++) {
      const h = builtHands[hi];
      const rh = rawHands[hi];
      const rawGeo = inspectRawHandGeometry(rh, aspectRatio);
      const anat = sdk.extractHandAnatomy(h, { aspectRatio, mirrored: Boolean(mirrored) });
      distStats.totalDetectedHands++;
      distStats.palmFacingValues.push(anat.palmFacing);
      if (anat.palmFacing < -0.25) distStats.negPalmFacingHands++;

      const cx = h.palmCenter.x;
      const dL = gtLCx != null ? Math.abs(cx - gtLCx) : 9;
      const dR = gtRCx != null ? Math.abs(cx - gtRCx) : 9;
      const side = dL <= dR ? "L" : "R";
      const isGtPinched = side === "L" ? gtL : gtR;
      const info = {
        side,
        cx: Number(cx.toFixed(3)),
        handedness: h.handedness,
        score: h.score,
        pinchRatio: anat.pinchRatio,
        pad2d: rawGeo.pad2d != null ? Number(rawGeo.pad2d.toFixed(3)) : null,
        dzNorm: rawGeo.dzNorm != null ? Number(rawGeo.dzNorm.toFixed(3)) : null,
        palmFacing: anat.palmFacing,
        isGtPinched,
      };
      if (side === "L") leftHandInfo = info;
      else rightHandInfo = info;

      if (Math.min(dL, dR) < 0.22) {
        if (isGtPinched) {
          distStats.pinchedRatio.push(anat.pinchRatio);
          if (rawGeo.pad2d != null) distStats.pinchedPad2d.push(rawGeo.pad2d);
          if (rawGeo.dzNorm != null) distStats.pinchedDz.push(rawGeo.dzNorm);
        } else {
          distStats.openRatio.push(anat.pinchRatio);
          if (rawGeo.pad2d != null) distStats.openPad2d.push(rawGeo.pad2d);
          if (rawGeo.dzNorm != null) distStats.openDz.push(rawGeo.dzNorm);
        }
      }
    }

    if (ctrl.primaryTapSeq > lastSelectSeq) {
      selectEvents += ctrl.primaryTapSeq - lastSelectSeq;
      lastSelectSeq = ctrl.primaryTapSeq;
    }
    if (ctrl.dismissSeq > lastDeselectSeq) {
      deselectEvents += ctrl.dismissSeq - lastDeselectSeq;
      lastDeselectSeq = ctrl.dismissSeq;
    }

    // Check L3_CLUTCH_MISLABEL (pinch-tap / "Select · Pinch Lock" emitted by pinch clutch while select = depth-poke)
    const isClutchMislabel =
      uxProfile.bindings.select === "depth-poke" &&
      (ctrl.connection?.label === "Select · Pinch Lock" ||
        (ctrl.gesture === "pinch-tap" && ctrl.connection?.primitiveId !== "depth-poke"));
    if (isClutchMislabel) {
      pinchTapMislabels++;
      rootCauseCounts.L3_CLUTCH_MISLABEL++;
    }

    // Root-cause attribution on any state mismatch
    let cause = null;
    if (predState !== truthState) {
      const hasMissingNeededHand =
        (gtL && !leftHandInfo) ||
        (gtR && !rightHandInfo) ||
        (truthState === "double_pinch" && builtHands.length < 2);
      const anyZHull = [leftHandInfo, rightHandInfo].some(
        (h) => h && h.isGtPinched && h.pad2d != null && h.pad2d < 0.22 && h.dzNorm != null && h.dzNorm > 0.35 && h.pinchRatio > 0.26,
      );
      const anyGeoBias = [leftHandInfo, rightHandInfo].some(
        (h) => h && !h.isGtPinched && h.pad2d != null && h.pad2d > 0.3 && h.pinchRatio < h.pad2d - 0.08,
      );
      const primaryAnat = ctrl.diagnostics?.primaryHandAnatomy;
      const secondaryAnat = ctrl.diagnostics?.secondaryHandAnatomy;
      const slotBlindness =
        truthState === "pinch" &&
        predState === "palm" &&
        builtHands.length >= 2 &&
        secondaryAnat &&
        primaryAnat &&
        secondaryAnat.pinchRatio < 0.28 &&
        primaryAnat.pinchRatio > 0.34;
      const inGraceOrSkew =
        seg.intentRole === "transition_skew" ||
        ctrl.connection?.phase === "grace" ||
        Boolean(ctrl.diagnostics?.bimanualGraceActive);

      if (hasMissingNeededHand) {
        cause = "L1_DETECTOR_DROPOUT";
      } else if (slotBlindness) {
        cause = "L3_SLOT_BLINDNESS";
      } else if (anyZHull) {
        cause = "L1_Z_HALLUCINATION";
      } else if (anyGeoBias) {
        cause = "L2_GEOMETRY_BIAS";
      } else if (inGraceOrSkew) {
        cause = "L3_SKEW_OR_GRACE_LEAK";
      } else {
        cause = "L3_THRESHOLD_OVERLAP";
      }
      rootCauseCounts[cause]++;
    }

    if (builtHands.length > 0) uniqueHandsTick++;
    let camAzDeg = null;
    let camAltDeg = null;
    let fovDeg = null;
    if (hasAdapter) {
      const dtSec = prevPtsSec !== null ? Math.max(0.008, Math.min(0.12, ptsSec - prevPtsSec)) : 1 / 30;
      prevPtsSec = ptsSec;
      const frameObj = typeof sdk.createEmptySpatialFrame === "function"
        ? sdk.createEmptySpatialFrame("recorded-video", false)
        : {
            schemaVersion: 1,
            frameSeq: frameNum,
            timestampMs: Math.round(ptsSec * 1000),
            source: { kind: "recorded-video", width: sv.width || 1920, height: sv.height || 1080, fps: 30, mirrored: Boolean(mirrored) },
            hands: [],
            face: null,
            pose: null,
            depth: null,
            edges: null,
            lines: [],
            segmentation: null,
            trackedPoints: [],
            motionFlow: null,
            normals: null,
            controls: ctrl,
            activeEngines: {},
            timingsMs: {},
          };
      frameObj.frameSeq = frameNum;
      frameObj.timestampMs = Math.round(ptsSec * 1000);
      frameObj.hands = builtHands;
      frameObj.face = cachedFrame.face || null;
      frameObj.depth = cachedFrame.depth || null;
      frameObj.controls = ctrl;
      const intent = sdk.translateSpatialFrameToSkyIntent(frameObj, { selectPrimitiveId: uxProfile.bindings?.select });
      if (intent) {
        // Mirror PlanetariumCanvas direct pan & progressive log-zoom kinematics
        const panScaleDeg = simFovDeg * 0.9;
        if (Math.abs(intent.panDeltaAz || 0) > 1e-5 || Math.abs(intent.panDeltaAlt || 0) > 1e-5) {
          simAzDeg = (simAzDeg + (intent.panDeltaAz || 0) * panScaleDeg + 360) % 360;
          simAltDeg = Math.max(-20, Math.min(89.5, simAltDeg + (intent.panDeltaAlt || 0) * panScaleDeg));
        } else if (Math.abs(intent.panVelAz || 0) > 1e-4 || Math.abs(intent.panVelAlt || 0) > 1e-4) {
          simAzDeg = (simAzDeg + (intent.panVelAz || 0) * simFovDeg * 0.7 * dtSec + 360) % 360;
          simAltDeg = Math.max(-20, Math.min(89.5, simAltDeg + (intent.panVelAlt || 0) * simFovDeg * 0.7 * dtSec));
        }
        if (Math.abs(intent.zoomDeltaLog || 0) > 1e-5) {
          simFovDeg = Math.max(4, Math.min(110, simFovDeg * Math.exp(-(intent.zoomDeltaLog || 0))));
        } else if (Math.abs(intent.zoomVel || 0) > 1e-4) {
          simFovDeg = Math.max(4, Math.min(110, simFovDeg * Math.exp(-(intent.zoomVel || 0) * 0.8 * dtSec)));
        }
      }
      camAzDeg = Number(simAzDeg.toFixed(3));
      camAltDeg = Number(simAltDeg.toFixed(3));
      fovDeg = Number(simFovDeg.toFixed(3));
    }

    const panMag = Math.hypot(ctrl.panDelta?.x || 0, ctrl.panDelta?.y || 0);
    const traceRow = {
      frame: frameNum,
      videoTimeSec: ptsSec,
      gesture: ctrl.gesture,
      activeChannel: ctrl.diagnostics?.activeChannel ?? null,
      connectionPhase: ctrl.connection?.phase ?? null,
      connectionLabel: ctrl.connection?.label ?? null,
      handsCount: builtHands.length,
      uniqueHandsTick,
      pointerNorm: ctrl.pointer ? { x: Number(ctrl.pointer.x.toFixed(4)), y: Number(ctrl.pointer.y.toFixed(4)) } : null,
      selectSeq: ctrl.primaryTapSeq ?? 0,
      deselectSeq: ctrl.dismissSeq ?? 0,
      ...(hasAdapter ? { camAzDeg, camAltDeg, fovDeg } : {}),
      predictedState: predState,
      truthState,
      panDeltaMag: Number(panMag.toFixed(5)),
      scaleDeltaLog: Number((ctrl.scaleDeltaLog || 0).toFixed(5)),
      leftPinchRatio: leftHandInfo?.pinchRatio ?? null,
      rightPinchRatio: rightHandInfo?.pinchRatio ?? null,
      rootCause: cause,
      // Same per-hand shape as live recordings (dual-session-recorder), for hand-identity scorers.
      hands: builtHands.map((h) => ({
        id: h.id,
        handedness: h.handedness,
        score: Number((h.score ?? 0).toFixed(3)),
        cx: Number((h.palmCenter?.x ?? 0.5).toFixed(4)),
        cy: Number((h.palmCenter?.y ?? 0.5).toFixed(4)),
      })),
    };
    trace.push(traceRow);
    frameDetails.push({
      frame: frameNum,
      ptsSec,
      seg,
      truthState,
      predState,
      cause,
      panMag,
      ctrl,
      leftHandInfo,
      rightHandInfo,
    });
  }

  if (distStats.negPalmFacingHands > distStats.totalDetectedHands * 0.5 && distStats.totalDetectedHands > 0) {
    rootCauseCounts.L1_HANDEDNESS_FLIP = distStats.negPalmFacingHands;
  }

  // Metrics across 3 views
  const strict = computeMetrics(truthStates, predStates);
  const debounced = computeMetrics(truthStates, predStates, nonSkewMask);
  const interior = computeMetrics(truthStates, predStates, boundaryTolMask);

  // Onset & Release Latency per primary active segment (pinch / double_pinch)
  const onsetLagsF = [];
  const releaseLagsF = [];
  const onsetLagsMs = [];
  const releaseLagsMs = [];
  const segmentAudit = [];

  for (const s of segments) {
    if (s.intentRole !== "primary") continue;
    const st = s.state;
    if (st !== "pinch" && st !== "double_pinch") continue;
    const a = Number(s.inFrame);
    const b = Number(s.outFrame);
    if (a > frameDetails.length) continue;
    const endIdx = Math.min(b, frameDetails.length);

    // Count matched frames inside segment
    let matched = 0;
    for (let f = a; f <= endIdx; f++) {
      if (predStates[f - 1] === st) matched++;
    }
    const recallPct = Number(((matched / Math.max(1, endIdx - a + 1)) * 100).toFixed(1));

    // Onset lag: first frame in [a-4, min(b, a+20)] matching st
    let firstMatch = null;
    for (let f = Math.max(1, a - 4); f <= Math.min(endIdx, a + 20); f++) {
      if (predStates[f - 1] === st) {
        firstMatch = f;
        break;
      }
    }
    let onsetF = null;
    let onsetMs = null;
    if (firstMatch != null) {
      onsetF = firstMatch - a;
      onsetMs = Number(((gtFrames[firstMatch - 1][1] - gtFrames[a - 1][1]) * 1000).toFixed(1));
      onsetLagsF.push(onsetF);
      onsetLagsMs.push(onsetMs);
    }

    // Release lag: first frame after b-3 where state leaves st (looking up to b+20)
    let releaseF = null;
    let releaseMs = null;
    if (firstMatch != null && endIdx < frameDetails.length) {
      let lastStillActive = b;
      for (let f = endIdx + 1; f <= Math.min(frameDetails.length, endIdx + 20); f++) {
        if (predStates[f - 1] === st) {
          lastStillActive = f;
        } else {
          break;
        }
      }
      // Also check early drop before b
      if (predStates[endIdx - 1] !== st) {
        for (let f = endIdx; f >= Math.max(a, endIdx - 6); f--) {
          if (predStates[f - 1] === st) {
            lastStillActive = f;
            break;
          }
        }
      }
      releaseF = lastStillActive - endIdx;
      releaseMs = Number(((gtFrames[lastStillActive - 1][1] - gtFrames[endIdx - 1][1]) * 1000).toFixed(1));
      releaseLagsF.push(releaseF);
      releaseLagsMs.push(releaseMs);
    }

    segmentAudit.push({
      id: s.id,
      state: st,
      hand: s.leftPinched && s.rightPinched ? "Both" : s.leftPinched ? "L" : "R",
      inFrame: a,
      outFrame: endIdx,
      frames: endIdx - a + 1,
      recallPct,
      onsetF,
      onsetMs,
      releaseF,
      releaseMs,
    });
  }

  // Evaluate ALL 22 Nuance Cards + 4 Nuance Stress Sub-Scores
  const edgeCases = (timeline.nuanceAudit?.edgeCases || []).filter((ec) => ec.frame <= frameDetails.length);
  const nuanceCards = [];
  const catStats = {
    soft_palm: { total: 0, passed: 0 },
    near_contact_excluded: { total: 0, passed: 0 },
    flat_pad_pinch: { total: 0, passed: 0 },
    staggered_skew: { total: 0, passed: 0 },
  };

  for (const ec of edgeCases) {
    const a = Number(ec.frame);
    const b = Math.min(frameDetails.length, Number(ec.endFrame || ec.frame));
    const slice = frameDetails.slice(a - 1, b);
    let passedFrames = 0;
    let failReasons = new Set();

    for (const fd of slice) {
      let ok = false;
      if (ec.category === "soft_palm") {
        // Check against each frame's actual truthState (e.g. SP-03 spans SEG-36 R-pinch + SEG-37 palm):
        // soft palm hand must NEVER false-pinch (turning palm->pinch or R-pinch->double_pinch)!
        ok = fd.truthState === "palm"
          ? fd.predState === "palm" || fd.predState === "rest"
          : fd.predState !== "double_pinch";
      } else if (ec.category === "near_contact_excluded") {
        ok = fd.truthState === "palm"
          ? fd.predState === "palm" || fd.predState === "rest"
          : fd.predState !== "double_pinch";
      } else if (ec.category === "flat_pad_pinch") {
        // Must hold the flat-pad pinch cleanly without dropping!
        ok = fd.predState === ec.trueState;
      } else if (ec.category === "staggered_skew") {
        // Controller stability: must NOT emit a spurious pan displacement during 1-2f 2H skew!
        ok = fd.panMag < 0.0005;
      }
      if (ok) passedFrames++;
      else if (fd.cause) failReasons.add(fd.cause);
      else failReasons.add(`pred=${fd.predState}`);
    }

    const totalF = slice.length;
    if (catStats[ec.category]) {
      catStats[ec.category].total += totalF;
      catStats[ec.category].passed += passedFrames;
    }
    const passRate = Number(((passedFrames / Math.max(1, totalF)) * 100).toFixed(1));
    nuanceCards.push({
      id: ec.id,
      category: ec.category,
      frames: a === b ? `F${a}` : `F${a}-F${b}`,
      hand: ec.hand,
      trueState: ec.trueState,
      passedFrames,
      totalFrames: totalF,
      passRate,
      passed: passedFrames === totalF,
      observedStates: Array.from(new Set(slice.map((x) => x.predState))),
      causes: Array.from(failReasons),
      title: ec.title,
    });
  }

  const pct = (c) => (c.total > 0 ? Number(((c.passed / c.total) * 100).toFixed(2)) : 100);
  const nuanceScores = {
    softPalmRejectionRate: pct(catStats.soft_palm),
    nearContactRejectionRate: pct(catStats.near_contact_excluded),
    flatPadRecallRate: pct(catStats.flat_pad_pinch),
    skewStabilityScore: pct(catStats.staggered_skew),
    cardsPassed: nuanceCards.filter((c) => c.passed).length,
    cardsTotal: nuanceCards.length,
  };

  // Run-length-encoded top disagreements
  const disagreements = [];
  let curDis = null;
  for (const fd of frameDetails) {
    if (fd.predState !== fd.truthState) {
      if (
        curDis &&
        curDis.truth === fd.truthState &&
        curDis.pred === fd.predState &&
        curDis.cause === fd.cause &&
        fd.frame === curDis.outFrame + 1
      ) {
        curDis.outFrame = fd.frame;
        curDis.frames++;
      } else {
        if (curDis) disagreements.push(curDis);
        curDis = {
          inFrame: fd.frame,
          outFrame: fd.frame,
          frames: 1,
          truth: fd.truthState,
          pred: fd.predState,
          cause: fd.cause,
          intentRole: fd.seg.intentRole,
          segId: fd.seg.id,
        };
      }
    } else if (curDis) {
      disagreements.push(curDis);
      curDis = null;
    }
  }
  if (curDis) disagreements.push(curDis);
  disagreements.sort((a, b) => b.frames - a.frames);

  const sortNum = (arr) => [...arr].sort((a, b) => a - b);
  const absSorted = (arr) => [...arr].map((v) => Math.abs(v)).sort((a, b) => a - b);

  const summaryDist = {
    handDropoutPct:
      distStats.expected2HandFrames > 0
        ? Number(((distStats.framesUnder2Hands / distStats.expected2HandFrames) * 100).toFixed(2))
        : 0,
    framesUnder2Hands: distStats.framesUnder2Hands,
    expected2HandFrames: distStats.expected2HandFrames,
    negPalmFacingPct:
      distStats.totalDetectedHands > 0
        ? Number(((distStats.negPalmFacingHands / distStats.totalDetectedHands) * 100).toFixed(1))
        : 0,
    pinchedRatio: (() => {
      const s = sortNum(distStats.pinchedRatio);
      return { n: s.length, p10: percentile(s, 0.1), med: percentile(s, 0.5), p90: percentile(s, 0.9), p95: percentile(s, 0.95), max: percentile(s, 1) };
    })(),
    openRatio: (() => {
      const s = sortNum(distStats.openRatio);
      return { n: s.length, min: percentile(s, 0), p05: percentile(s, 0.05), p10: percentile(s, 0.1), med: percentile(s, 0.5) };
    })(),
    pinchedPad2d: (() => {
      const s = sortNum(distStats.pinchedPad2d);
      return { n: s.length, p10: percentile(s, 0.1), med: percentile(s, 0.5), p90: percentile(s, 0.9), p95: percentile(s, 0.95) };
    })(),
    openPad2d: (() => {
      const s = sortNum(distStats.openPad2d);
      return { n: s.length, p05: percentile(s, 0.05), p10: percentile(s, 0.1), med: percentile(s, 0.5) };
    })(),
  };

  const latency = {
    onsetMedianFrames: percentile(sortNum(onsetLagsF), 0.5),
    onsetP95AbsFrames: percentile(absSorted(onsetLagsF), 0.95),
    onsetMedianMs: percentile(sortNum(onsetLagsMs), 0.5),
    releaseMedianFrames: percentile(sortNum(releaseLagsF), 0.5),
    releaseP95AbsFrames: percentile(absSorted(releaseLagsF), 0.95),
    releaseMedianMs: percentile(sortNum(releaseLagsMs), 0.5),
    missedPrimaryEvents: segmentAudit.filter((s) => s.onsetF == null).length,
    totalPrimaryEvents: segmentAudit.length,
  };

  return {
    engineId: cache.engineId,
    profile: profileName,
    overrides: {
      pinchThreshold: cal.pinchThreshold,
      bimanualGraceMs: uxProfile.bimanualGraceMs,
    },
    totalFrames: gtFrames.length,
    avgInferMs: cache.avgInferMs,
    metrics: {
      strict,
      debounced,
      interior,
    },
    latency,
    nuanceScores,
    nuanceCards,
    rootCauseCounts,
    pinchTapMislabels,
    selectEvents,
    deselectEvents,
    distributions: summaryDist,
    segmentAudit,
    topDisagreements: disagreements.slice(0, 20),
    trace,
  };
}

function formatMarkdown(report, baseline = null) {
  const s = report.metrics.strict;
  const d = report.metrics.debounced;
  const inter = report.metrics.interior;
  const n = report.nuanceScores;
  const l = report.latency;
  const dist = report.distributions;

  const delta = (cur, prev, suffix = "%") => {
    if (prev == null || cur == null) return "";
    const diff = Number((cur - prev).toFixed(2));
    const sign = diff >= 0 ? "+" : "";
    return ` (${sign}${diff}${suffix})`;
  };

  const bS = baseline?.metrics?.strict;
  const bD = baseline?.metrics?.debounced;
  const bN = baseline?.nuanceScores;

  const lines = [
    `# Footage Evaluation & Layer Diagnostics — \`${report.engineId}\``,
    "",
    `- **Profile**: \`${report.profile}\` · \`pinchThreshold=${report.overrides.pinchThreshold}\` · \`bimanualGraceMs=${report.overrides.bimanualGraceMs}ms\``,
    `- **Frames**: ${report.totalFrames} · **Avg Detector Inference**: ${report.avgInferMs} ms/frame`,
    report.clipStatus
      ? `- **Clip status**: **${report.clipStatus.status}**${report.clipStatus.reasons.length ? ` (${report.clipStatus.reasons.join("; ")})` : ""}`
      : "- **Clip status**: external path (not a vault clip; no status)",
    "",
    "## Headline Scorecard",
    "",
    "| Metric | Score | Notes |",
    "| :--- | ---: | :--- |",
    `| **Controller-Debounced Macro F1** | **${d.macroF1}%**${delta(d.macroF1, bD?.macroF1)} | Primary segments (excl. 1–2f skew) |`,
    `| **Strict Physical Macro F1** | **${s.macroF1}%**${delta(s.macroF1, bS?.macroF1)} | All ${report.totalFrames} frames, zero tolerance |`,
    `| **Strict Frame Accuracy** | **${s.frameAccuracy}%**${delta(s.frameAccuracy, bS?.frameAccuracy)} | ${s.exactMatchFrames}/${s.evaluatedFrames} exact frames |`,
    `| **Interior Steady-State Macro F1** | **${inter.macroF1}%** | Excl. ±1f (33ms) boundary transition frame |`,
    `| **Soft-Palm Rejection (\`SP-01..03\`)** | **${n.softPalmRejectionRate}%**${delta(n.softPalmRejectionRate, bN?.softPalmRejectionRate)} | Must never false-pinch or false-zoom |`,
    `| **Near-Contact Exclusion (\`NC-01..10\`)** | **${n.nearContactRejectionRate}%**${delta(n.nearContactRejectionRate, bN?.nearContactRejectionRate)} | Motion-blur gap frames excluded |`,
    `| **Flat-Pad Pinch Hold (\`FP-01..03\`)** | **${n.flatPadRecallRate}%**${delta(n.flatPadRecallRate, bN?.flatPadRecallRate)} | Flat-pad pinches held without drops |`,
    `| **2H Skew Stability (\`SK-01..06\`)** | **${n.skewStabilityScore}%**${delta(n.skewStabilityScore, bN?.skewStabilityScore)} | 0 spurious pan impulses on 1–2f 2H skew |`,
    `| **Nuance Cards Passed** | **${n.cardsPassed}/${n.cardsTotal}** | Strict 100% pass per card |`,
    `| **Onset Latency (median / P95 abs)** | **${l.onsetMedianFrames ?? "—"}f** (${l.onsetMedianMs ?? "—"}ms) / ${l.onsetP95AbsFrames ?? "—"}f | Missed events: ${l.missedPrimaryEvents}/${l.totalPrimaryEvents} |`,
    `| **Release Latency (median / P95 abs)** | **${l.releaseMedianFrames ?? "—"}f** (${l.releaseMedianMs ?? "—"}ms) / ${l.releaseP95AbsFrames ?? "—"}f | Lower = snappier unpinch |`,
    `| **Pinch-Tap Clutch Mislabels** | **${report.pinchTapMislabels}** | Target: \`0\` when \`select=depth-poke\` |`,
    `| **Spurious Select / Deselect Events** | **${report.selectEvents ?? 0}** select · **${report.deselectEvents ?? 0}** deselect | Target: low/0 on 4-state nav-only clip |`,
    "",
    "## Per-State Metrics (Controller-Debounced)",
    "",
    "| State | Support | Precision | Recall | F1 |",
    "| :--- | ---: | ---: | ---: | ---: |",
  ];
  for (const st of STATE_ORDER) {
    const r = d.perState[st];
    if (r.support === 0 && r.fp === 0) continue;
    lines.push(`| \`${st}\` | ${r.support} | ${r.precision}% | ${r.recall}% | **${r.f1}%** |`);
  }

  lines.push(
    "",
    "## Detector & Geometry Signal Distributions",
    "",
    `- **2-Hand Dropout**: ${dist.framesUnder2Hands}/${dist.expected2HandFrames} frames (**${dist.handDropoutPct}%**) · **Inverted palmFacing (< -0.25)**: **${dist.negPalmFacingPct}%**`,
    `- **Pinched \`pinchRatio\`** (n=${dist.pinchedRatio.n}): p10=\`${dist.pinchedRatio.p10}\`, med=\`${dist.pinchedRatio.med}\`, p90=\`${dist.pinchedRatio.p90}\`, p95=\`${dist.pinchedRatio.p95}\`, max=\`${dist.pinchedRatio.max}\``,
    `- **Open \`pinchRatio\`** (n=${dist.openRatio.n}): min=\`${dist.openRatio.min}\`, p05=\`${dist.openRatio.p05}\`, p10=\`${dist.openRatio.p10}\`, med=\`${dist.openRatio.med}\``,
    `- **Pinched pure 2D \`pad2d\`**: p10=\`${dist.pinchedPad2d.p10}\`, med=\`${dist.pinchedPad2d.med}\`, p90=\`${dist.pinchedPad2d.p90}\`, p95=\`${dist.pinchedPad2d.p95}\` | **Open \`pad2d\`**: p05=\`${dist.openPad2d.p05}\`, p10=\`${dist.openPad2d.p10}\`, med=\`${dist.openPad2d.med}\``,
    "",
    "## 4-Layer Root-Cause Attribution",
    "",
    "| Layer / Root Cause | Frames |",
    "| :--- | ---: |",
  );
  for (const [k, v] of Object.entries(report.rootCauseCounts)) {
    if (v > 0) lines.push(`| \`${k}\` | **${v}** |`);
  }

  lines.push(
    "",
    "## Primary Event Recall & Latencies (12 Pan + 6 Zoom)",
    "",
    "| Segment | State | Hand | Frames | Recall | Onset | Release |",
    "| :--- | :--- | :--- | ---: | ---: | ---: | ---: |",
  );
  for (const sRow of report.segmentAudit) {
    lines.push(
      `| ${sRow.id} (F${sRow.inFrame}-F${sRow.outFrame}) | \`${sRow.state}\` | ${sRow.hand} | ${sRow.frames} | ${sRow.recallPct}% | ${sRow.onsetF == null ? "MISS" : `${sRow.onsetF >= 0 ? "+" : ""}${sRow.onsetF}f`} | ${sRow.releaseF == null ? "—" : `${sRow.releaseF >= 0 ? "+" : ""}${sRow.releaseF}f`} |`,
    );
  }

  lines.push(
    "",
    "## Top Disagreement Spans",
    "",
    "| Frames | Len | Truth → Pred | Root Cause | Segment |",
    "| :--- | ---: | :--- | :--- | :--- |",
  );
  for (const dg of report.topDisagreements.slice(0, 12)) {
    lines.push(
      `| F${dg.inFrame}–F${dg.outFrame} | ${dg.frames}f | \`${dg.truth}\` → \`${dg.pred}\` | \`${dg.cause}\` | ${dg.segId} (${dg.intentRole}) |`,
    );
  }

  lines.push(
    "",
    `## Nuance & Edge-Case Audit (${n.cardsPassed}/${n.cardsTotal} Passed)`,
    "",
    "| ID | Category | Frames | Verdict | Observed | Root Cause |",
    "| :--- | :--- | :--- | :--- | :--- | :--- |",
  );
  for (const c of report.nuanceCards) {
    lines.push(
      `| ${c.id} | \`${c.category}\` | ${c.frames} | ${c.passed ? "PASS" : `FAIL (${c.passRate}%)`} | ${c.observedStates.join(",")} | ${c.causes.join(", ") || "—"} |`,
    );
  }
  if (report.inOut) {
    lines.push("", formatInOutMarkdownTable(report.inOut));
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * Frame list for replaying a clip whose truth lives in events.json. Uses any timeline.json only
 * for its frame list and video size (Forge drafts it from a model oracle, so its states are
 * stripped), or rebuilds the frame list from frame_times.json.
 */
function buildReplayTimelineForEventWindows(datasetDir, draftTimeline) {
  if (draftTimeline && Array.isArray(draftTimeline.frames) && draftTimeline.frames.length) {
    return {
      sourceVideo: draftTimeline.sourceVideo || {},
      frames: draftTimeline.frames.map((r) => [Number(r[0]), Number(r[1]), 0, 0, 0, null, null, null, null]),
      segments: [],
    };
  }
  const ftPath = path.join(datasetDir, "frame_times.json");
  if (!fs.existsSync(ftPath)) {
    throw new Error(`Cannot replay ${datasetDir} offline: no timeline.json frame list and no frame_times.json.`);
  }
  const ft = JSON.parse(fs.readFileSync(ftPath, "utf8"));
  const probePath = path.join(datasetDir, "probe.json");
  const probe = fs.existsSync(probePath) ? JSON.parse(fs.readFileSync(probePath, "utf8")) : {};
  return {
    sourceVideo: { width: probe.width || 1920, height: probe.height || 1080 },
    frames: ft.map((row, i) => [Number(row.frame ?? i + 1), Number(row.t ?? 0), 0, 0, 0, null, null, null, null]),
    segments: [],
  };
}

/**
 * Rebuilds a live run's timing for offline replay: one step per live trace row, showing the video
 * frame live was on, feeding landmarks from `lagMs` earlier, at the live wall-clock time.
 */
function buildLiveCadenceSchedule(traceRows, timeline, lagMs = 0) {
  const frames = timeline.frames || [];
  const times = frames.map((r) => Number(r[1]));
  const nearest = (t) => {
    let lo = 0;
    let hi = times.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(times[lo - 1] - t) <= Math.abs(times[lo] - t)) return lo - 1;
    return lo;
  };
  const rows = [...traceRows]
    .filter((r) => typeof r?.videoTimeSec === "number")
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const t0 = Number(rows[0]?.wallMs ?? 0);
  return rows.map((r, k) => ({
    truthIdx: nearest(r.videoTimeSec),
    srcIdx: nearest(Math.max(0, r.videoTimeSec - lagMs / 1000)),
    tsMs: typeof r.wallMs === "number" ? Math.round(r.wallMs - t0) + 100 : Math.round(r.videoTimeSec * 1000) + 100 + k,
  }));
}

function loadTraceRows(tracePath) {
  const raw = JSON.parse(fs.readFileSync(tracePath, "utf8"));
  if (Array.isArray(raw)) return raw;
  const list = Object.values(raw).find((v) => Array.isArray(v) && v.length && typeof v[0] === "object");
  if (!list) throw new Error(`No trace rows found in ${tracePath}`);
  return list;
}

async function runSingleDataset(datasetInput, opts, sdk, baseline = null, extra = {}) {
  const resolvedDs = resolveDataset(datasetInput, { allowUnlabeled: Boolean(extra.allowUnlabeled) });
  const { ref, datasetDir, eventsDoc, resolveFramePath } = resolvedDs;
  // Truth is the human-confirmed events.json when present; otherwise the frame-exact timeline.
  const eventWindowTruth = ref.labelMode === "event_windows" && Boolean(eventsDoc);
  const truthTimeline = eventWindowTruth ? null : resolvedDs.timeline;
  // Baselines replay footage that has no labels yet: the trace is kept and scored once gold exists.
  const labelled = eventWindowTruth || Boolean(truthTimeline);
  if (!labelled && !extra.allowUnlabeled) {
    throw new Error(`Dataset '${ref.id}' has no labels (events.json or timeline.json).`);
  }
  const timeline = eventWindowTruth || !labelled
    ? buildReplayTimelineForEventWindows(datasetDir, labelled ? resolvedDs.timeline : null)
    : truthTimeline;
  const mirrored = Number(ref.evalDefaults?.mirror ?? 0) === 1;
  const idealSpec = extractIdealSegments(timeline);
  const recipe = extra.recipe || null;
  const repoState = extra.repoState || null;
  const allReports = [];
  for (const engineId of opts.engines) {
    const pinSpec = opts.landmarksCache && (!opts.landmarksCache.id || opts.landmarksCache.id === ref.id) ? opts.landmarksCache : null;
    const pinned = pinSpec ? JSON.parse(fs.readFileSync(pinSpec.file, "utf8")) : null;
    if (pinned && (!Array.isArray(pinned.frames) || pinned.frames.length !== (timeline.frames || []).length)) {
      throw new Error(`--landmarks-cache ${pinSpec.file} has ${pinned.frames?.length ?? 0} frames; clip ${ref.id} has ${(timeline.frames || []).length}.`);
    }
    const { cache, fromCache, cachePath } = pinned ? { cache: pinned, fromCache: true, cachePath: pinSpec.file } : await extractOrLoadLandmarks({
      datasetDir,
      timeline,
      resolveFramePath,
      engineId,
      trackerUrl: opts.trackerUrl,
      refreshCache: opts.refreshCache,
      maxFrames: opts.maxFrames,
      fullStack: opts.fullStack,
      replayTasks: opts.replayTasks || null,
      recipe,
      repoState,
      allowDirty: opts.allowDirty,
      mirrored,
    });
    if (fromCache) {
      process.stderr.write(`[eval-footage] Loaded cached ${cache.totalFrames}f landmarks for ${engineId} (${cachePath})\n`);
    }

    const report = replayAndScore({
      sdk,
      timeline,
      cache,
      profileName: opts.profile,
      overrides: {
        pinchThreshold: opts.pinchThreshold ?? undefined,
        bimanualGraceMs: opts.bimanualGraceMs ?? undefined,
      },
      recipe,
      mirrored,
      schedule: opts.cadenceFrom
        ? buildLiveCadenceSchedule(loadTraceRows(opts.cadenceFrom), timeline, opts.lagMs || 0)
        : null,
    });
    report.scorerVersion = SCORER_VERSION;
    report.labelMode = eventWindowTruth ? "event_windows" : "frame_exact";
    report.labelsHumanVerified = Boolean(ref.humanVerified);
    report.mirrored = mirrored;
    report.datasetId = ref.id;
    report.datasetSplit = ref.datasetSplit;
    report.eventWindows = eventWindowTruth ? eventsDoc.windows || [] : [];
    report.clipStatus = ref.stage === "external" ? null : computeClipStatus(ref);
    report.reproducibility = pinned ? "UNREPRODUCIBLE_PINNED_CACHE" : repoState?.dirty ? "UNREPRODUCIBLE_DIRTY" : "CLEAN_COMMIT";
    report.trackerCommit = repoState?.commit || null;
    report.recipeId = recipe?.id || null;
    report.feel = computeFeelMetricsFromTrace(report.trace);
    if (!labelled) {
      report.canonicalEval = null;
      report.inOut = null;
      report.compositeScore = null;
      allReports.push(report);
      continue;
    }
    report.canonicalEval = evaluateDatasetTraceCanonical({
      // Only the usable footage is judged (events.json "usable"; lib/usable.mjs).
      traceRows: eventWindowTruth ? judgedRows(report.trace, eventsDoc) : report.trace,
      timelineJson: truthTimeline,
      eventsJson: eventWindowTruth ? eventsDoc : null,
      sourceLabel: `offline:${engineId}`,
      modelsUsed: { hands: engineId, ...(recipe?.modelOverrides || {}) },
      recipeSnapshot: recipe,
    });

    const actualTimeline = extractActualSegmentsFromTrace(
      report.trace.map((r) => ({
        videoTimeSec: r.videoTimeSec,
        pred: r.predictedState,
        gesture: r.gesture,
        handsCount: r.handsCount ?? 2,
        selectSeq: r.selectSeq ?? 0,
        deselectSeq: r.deselectSeq ?? 0,
      })),
      { fps: idealSpec.fps || 30 },
    );
    report.inOut = matchIdealVsActualInOut(idealSpec, actualTimeline);
    report.compositeScore = computeCompositeQualityScore({
      debouncedMacroF1: report.metrics.debounced.macroF1,
      lagAlignedMacroF1: report.metrics.debounced.macroF1,
      eventMatchRate: report.inOut.summary.eventMatchRate,
      meanActiveIoU: report.inOut.summary.meanActiveIoU,
      zeroHandDropRate: report.distributions.handDropoutPct,
      avgFps: report.avgInferMs > 0 ? Math.min(30, 1000 / report.avgInferMs) : 30,
      // Only selects outside any labeled select window count against the score.
      unexpectedSelects: report.canonicalEval?.pooledCounts?.phantomSelects ?? report.selectEvents ?? 0,
      spuriousActiveEvents: report.inOut.summary.spuriousActiveEvents,
      totalFlickers: report.inOut.summary.totalFlickers,
    });
    allReports.push(report);

    if (opts.sweep) {
      // Single-clip diagnostic plateau table only (is a value knife-edge?). It never proposes
      // or promotes anything; gated sweeps run through `--goal <goal.json> --sweep`.
      const thresholds = [0.035, 0.042, 0.048, 0.055, 0.062, 0.070];
      const graces = [48, 72, 90];
      const sweepRows = [];
      for (const pt of thresholds) {
        for (const bg of graces) {
          const r = replayAndScore({
            sdk,
            timeline,
            cache,
            profileName: opts.profile,
            overrides: { pinchThreshold: pt, bimanualGraceMs: bg },
            recipe,
          });
          sweepRows.push({
            pinchThreshold: pt,
            bimanualGraceMs: bg,
            debouncedF1: r.metrics.debounced.macroF1,
            strictF1: r.metrics.strict.macroF1,
            softPalmRej: r.nuanceScores.softPalmRejectionRate,
            flatPadRec: r.nuanceScores.flatPadRecallRate,
            skewStab: r.nuanceScores.skewStabilityScore,
            cardsPassed: `${r.nuanceScores.cardsPassed}/${r.nuanceScores.cardsTotal}`,
            onsetMedF: r.latency.onsetMedianFrames,
            releaseMedF: r.latency.releaseMedianFrames,
          });
        }
      }
      report.parameterSweep = sweepRows;
    }

    if (opts.outDir) {
      const targetDir = opts.engines.length > 1
        ? path.join(opts.outDir, slugify(engineId))
        : opts.outDir;
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, "trace.json"), JSON.stringify(report.trace, null, 2));
      fs.writeFileSync(path.join(targetDir, "in_out_comparison.json"), JSON.stringify(report.inOut, null, 2));
      const { trace: _omitTrace, ...reportNoTrace } = report;
      fs.writeFileSync(path.join(targetDir, "eval-report.json"), JSON.stringify(reportNoTrace, null, 2));
      fs.writeFileSync(
        path.join(targetDir, "eval-report.md"),
        formatMarkdown(report, baseline?.engineId === engineId ? baseline : null),
      );
      process.stderr.write(`[eval-footage] Wrote trace.json + in_out_comparison.json + eval-report.{json,md} to ${targetDir}\n`);
    }
  }
  return allReports;
}

async function inspectRefScope(baseRef, candRef) {
  const replayed = new Set([...REPLAYABLE_PURE_TS_FILES, ...(await listReplayedFiles(REPO_ROOT))]);
  const diffOut = execFileSync("git", ["diff", "--name-only", `${baseRef}..${candRef}`], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const changed = diffOut ? diffOut.split(/\r?\n/).filter(Boolean) : [];
  const outOfScope = changed.filter(
    (f) =>
      !replayed.has(f) &&
      !f.endsWith(".test.ts") &&
      !f.endsWith(".test.tsx") &&
      !f.startsWith("docs/") &&
      !f.endsWith(".md"),
  );
  return { changed, outOfScope, canReplayOffline: outOfScope.length === 0 };
}

async function runInEphemeralWorktree(refName, fn) {
  const wtDir = fs.mkdtempSync(path.join(os.tmpdir(), "st-eval-wt-"));
  try {
    execFileSync("git", ["worktree", "add", "--detach", wtDir, refName], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: wtDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return await fn(wtDir, sha);
  } finally {
    try {
      execFileSync("git", ["worktree", "remove", "--force", wtDir], {
        cwd: REPO_ROOT,
        stdio: ["ignore", "ignore", "ignore"],
      });
    } catch {
      fs.rmSync(wtDir, { recursive: true, force: true });
    }
  }
}

// ---------------------------------------------------------------------------
// Goal mode: one entry point that scores a recipe on every clip in a project's goal file
// and, for candidates, returns the promotion-gate verdict against the project's defaults.
// ---------------------------------------------------------------------------

function loadGoalContext(goalPath) {
  const goal = JSON.parse(fs.readFileSync(goalPath, "utf8"));
  const goalDir = path.dirname(goalPath);
  const resolveRel = (p) => (typeof p === "string" && p ? path.resolve(goalDir, p) : null);
  const baselineRecipePath = resolveRel(goal.baselineRecipe);
  if (!baselineRecipePath) {
    throw new Error(
      `Goal file ${goalPath} must declare "baselineRecipe": the path to the project's current defaults file (the single home that promotions edit).`,
    );
  }
  const baselineRecipe = loadRecipe(baselineRecipePath);
  const adapterPath = resolveRel(goal.replay?.adapter);
  if (adapterPath && !fs.existsSync(adapterPath)) {
    throw new Error(`Goal replay.adapter not found: ${adapterPath}`);
  }
  return {
    goal,
    goalPath,
    goalDir,
    baselineRecipe,
    baselineRecipePath,
    adapterPath,
    consumerRepoState: getGitRepoState(goalDir),
  };
}

function getDotted(obj, dotted) {
  return String(dotted)
    .split(".")
    .reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);
}

function setDotted(obj, dotted, value) {
  const out = structuredClone(obj || {});
  const parts = String(dotted).split(".");
  let cur = out;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof cur[parts[i]] !== "object" || cur[parts[i]] === null) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
  return out;
}

const RECIPE_SECTIONS = [
  "modelOverrides",
  "modelParamOverrides",
  "actionBindings",
  "interactionConfig",
  "calibrationOverrides",
  "actionShapers",
  "zoomCurvePreset",
  "activeStackId",
];

/** Leaf-level differences between two recipes (only the sections that change behavior). */
function diffRecipes(base, cand) {
  const out = [];
  const walk = (a, b, prefix) => {
    const aObj = a && typeof a === "object" && !Array.isArray(a);
    const bObj = b && typeof b === "object" && !Array.isArray(b);
    if (aObj || bObj) {
      const keys = new Set([...Object.keys(aObj ? a : {}), ...Object.keys(bObj ? b : {})]);
      for (const k of keys) walk(aObj ? a[k] : undefined, bObj ? b[k] : undefined, prefix ? `${prefix}.${k}` : k);
      return;
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path: prefix, baseline: a ?? null, candidate: b ?? null });
  };
  for (const section of RECIPE_SECTIONS) walk(base?.[section], cand?.[section], section);
  return out;
}

function uniqueSkipped(...lists) {
  return [...new Map(lists.flat().map((s) => [s.id, s])).values()];
}

function combinedReproducibility(repoState, consumerRepoState) {
  return repoState?.dirty || consumerRepoState?.dirty ? "UNREPRODUCIBLE_DIRTY" : "CLEAN_COMMIT";
}

/**
 * Replays one recipe over every dataset in a goal split and pools the canonical evals.
 * Clips that are missing, not yet verified, or not replayable are listed in `skipped`.
 */
/** The study's recordings for this split (clips default to train unless their manifest says holdout). */
function studyClipIds(studyRef, split) {
  return listVaultDatasets({ study: studyRef })
    .filter((r) => r.datasetSplit === split)
    .map((r) => r.id);
}

async function runGoalSplit({ goalCtx, recipe, sdk, opts, repoState, split = "train" }) {
  const { goal } = goalCtx;
  const ids = opts.studyRef
    ? studyClipIds(opts.studyRef, split)
    : split === "holdout"
      ? goal.holdoutDatasets || []
      : goal.trainDatasets || [];
  assertDatasetsAllowedForMode(goal, ids, { allowHoldout: split === "holdout" });
  const handsEngine = recipe?.modelOverrides?.hands || opts.engines[0];
  const runOpts = {
    ...opts,
    engines: [handsEngine],
    outDir: null,
    sweep: false,
    pinchThreshold: null,
    bimanualGraceMs: null,
    cadenceFrom: null, // a live trace belongs to one clip; never apply it across a goal split
    landmarksCache: opts.landmarksCache?.id ? opts.landmarksCache : null,
    profile: goal.replay?.profile || opts.profile,
    fullStack: goal.replay?.fullStack ?? opts.fullStack,
    replayTasks: goal.replay?.tasks || opts.replayTasks || null,
  };
  const scenarioEvals = [];
  const evaluated = [];
  const skipped = [];
  const incompleteClips = [];
  const clipStatus = [];
  const clips = [];
  const clipResults = [];
  for (const dsId of ids) {
    let resolved;
    try {
      resolved = resolveDatasetRef(dsId);
    } catch {
      skipped.push({ id: dsId, reason: "not recorded in the vault yet" });
      clipStatus.push({ id: dsId, status: "INCOMPLETE", reasons: ["not recorded yet"], labelsSha256: null });
      continue;
    }
    const status = computeClipStatus(resolved);
    clipStatus.push(status);
    if (status.status === "INVALID") {
      skipped.push({ id: dsId, reason: `INVALID: ${status.reasons.join("; ")}` });
      continue;
    }
    if (resolved.stage !== "verified") {
      skipped.push({ id: dsId, reason: `still in ${resolved.stage}; labels must be confirmed and the clip verified` });
      continue;
    }
    const reps = await runSingleDataset(resolved.dir, runOpts, sdk, null, { recipe, repoState });
    const ce = reps[0]?.canonicalEval;
    if (!ce) {
      skipped.push({ id: dsId, reason: "replay produced no evaluation" });
      continue;
    }
    scenarioEvals.push(ce);
    evaluated.push(dsId);
    clips.push({ id: dsId, rows: slimTraceRows(reps[0].trace), windows: reps[0].eventWindows || [] });
    const { coverage: _cov, ...clipMetrics } = summarizePooled(poolScenarioMetrics([ce]));
    clipResults.push({ id: dsId, status: status.status, labelsSha256: status.labelsSha256, metrics: clipMetrics });
    if (status.status !== "VALID") incompleteClips.push({ id: dsId, reasons: status.reasons });
  }
  return { split, pooled: poolScenarioMetrics(scenarioEvals), evaluated, skipped, incompleteClips, clipStatus, clips, clipResults };
}

/**
 * Record a run in the study's log (docs/QA_STUDIES.md). Goes through the hub so the study pages
 * rebuild; if the hub is down or predates studies, appends to log.jsonl directly.
 */
async function logStudyExperiment(opts, entry) {
  const body = { event: "experiment", by: opts.by || null, ...entry };
  try {
    const res = await fetch(`${opts.trackerUrl}/api/studies/${opts.studyRef}/log`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.ok) return "logged to the study through the hub";
  } catch {
    // fall through to a direct append
  }
  const dir = studyDirFor(opts.studyRef);
  if (!fs.existsSync(path.join(dir, "study.json"))) throw new Error(`No study at ${dir}`);
  fs.appendFileSync(
    path.join(dir, "log.jsonl"),
    `${JSON.stringify({ at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), ...body })}\n`,
  );
  return "logged to the study's log.jsonl (hub unreachable or older; its pages pick this up the next time it serves them)";
}

function mergeClipResults(cand, base) {
  const baseById = new Map((base?.clipResults || []).map((c) => [c.id, c]));
  return (cand?.clipResults || []).map((c) => ({ ...c, baselineMetrics: baseById.get(c.id)?.metrics || null }));
}

/** Reports where the hub's stored project overrides differ from the defaults file. */
async function checkHubProjectDrift(trackerUrl, projectId, recipe) {
  try {
    const res = await fetch(`${trackerUrl}/api/projects`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return { checked: false, reason: `GET /api/projects returned HTTP ${res.status}` };
    const body = await res.json();
    const list = Array.isArray(body?.projects) ? body.projects : Object.values(body?.projects || {});
    const proj = list.find((p) => p && p.id === projectId);
    if (!proj) return { checked: true, registered: false, diffs: [] };
    const diffs = [];
    for (const section of ["modelOverrides", "actionBindings", "interactionConfig", "calibrationOverrides", "actionShapers"]) {
      const want = recipe?.[section];
      if (!want || typeof want !== "object") continue;
      const walk = (w, h, prefix) => {
        if (w && typeof w === "object" && !Array.isArray(w)) {
          for (const k of Object.keys(w)) walk(w[k], h && typeof h === "object" ? h[k] : undefined, `${prefix}.${k}`);
          return;
        }
        if (JSON.stringify(w) !== JSON.stringify(h)) diffs.push({ path: prefix, defaults: w, hub: h ?? null });
      };
      walk(want, proj[section], section);
    }
    return {
      checked: true,
      registered: true,
      diffs,
      fix: diffs.length
        ? `The hub's stored copy of '${projectId}' is missing or differs on these settings; what /motor then does for them is unverified. To make the hub match the defaults file: open /motor once so it re-registers the current manifest, then run curl -X PATCH ${trackerUrl}/api/projects/${projectId} -H 'Content-Type: application/json' -d '{"reset":true}' (reset copies the manifest defaults the hub last received).`
        : null,
    };
  } catch (err) {
    return { checked: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

function summarizePooled(pooled) {
  const pick = [
    "clipCount",
    "selectExpected",
    "selectMisses",
    "phantomSelects",
    "dismissExpected",
    "dismissMisses",
    "phantomDismisses",
    "activeEventExpected",
    "activeEventMisses",
    "eventMatchRate",
    "totalFlickers",
    "bystanderHijackFrames",
    "restFalseActiveFrames",
    "zeroHandDropRate",
    "debouncedMacroF1",
    "softPalmRejectionRate",
    "meanCompositeScore",
  ];
  const out = {};
  for (const k of pick) out[k] = pooled?.[k] ?? null;
  out.coverage = pooled?.coverage || {};
  return out;
}

/** One line per clip: its status, why, and the fingerprint of the labels this run scored against. */
function printClipStatus(list) {
  if (!list?.length) return;
  console.log("- Clip status:");
  for (const c of list) {
    const why = c.reasons?.length ? `: ${c.reasons.join("; ")}` : "";
    const labels = c.labelsSha256 ? ` [labels ${c.labelsFile || ""} ${c.labelsSha256.slice(0, 12)}]` : "";
    console.log(`  - ${c.id} **${c.status}**${why}${labels}`);
  }
}

function printGateMarkdown(title, res) {
  const v = res.verdict;
  console.log(`# ${title}\n`);
  console.log(`- Verdict: **${v.verdict}**${v.promotable ? " (promotable: run holdout + live check next)" : ""}`);
  console.log(`- ${v.reason}`);
  if (!v.promotable && v.notPromotableReasons?.length) {
    // Per-clip reasons are printed once, under Clip status.
    const shown = res.clipStatus?.length ? v.notPromotableReasons.filter((r) => !r.startsWith("Clip ")) : v.notPromotableReasons;
    for (const r of shown) console.log(`- Not promotable: ${r}`);
    if (shown.length < v.notPromotableReasons.length) console.log("- Not promotable: one or more clips are INCOMPLETE (see Clip status)");
  }
  console.log(`- Scorer v${res.scorerVersion} · ${res.reproducibility} · tracker ${res.trackerCommit || "?"} · project ${res.consumerCommit || "?"}`);
  console.log(`- Clips scored: ${res.evaluatedClips.join(", ") || "none"}`);
  if (res.skippedClips.length) {
    console.log(`- Clips skipped: ${res.skippedClips.map((s) => `${s.id} (${s.reason})`).join("; ")}`);
  }
  printClipStatus(res.clipStatus);
  if (res.changedSettings?.length) {
    console.log(`- Changed settings: ${res.changedSettings.map((c) => `${c.path} ${JSON.stringify(c.baseline)} -> ${JSON.stringify(c.candidate)}`).join(", ")}`);
  }
  if (v.hypothesisCheck) {
    const h = v.hypothesisCheck;
    console.log(`- Hypothesis ${h.metric} (${h.direction} is better): ${h.baseline} -> ${h.candidate}, needs a gain of at least ${h.requiredMargin}`);
  }
  for (const r of v.regressions || []) {
    console.log(`- Regression: ${r.checkId} (${r.kind}) ${r.baseline} -> ${r.candidate}`);
  }
  if (res.hubDrift?.diffs?.length) {
    console.log(`- Hub drift: ${res.hubDrift.diffs.length} setting(s) (${res.hubDrift.diffs.map((d) => d.path).join(", ")}). ${res.hubDrift.fix}`);
  }
  console.log("");
}

/**
 * A thesis is written before the trial runs. Its hash goes in every result and in a run log
 * beside it, so a thesis reworded after seeing results shows up as "edited after N runs".
 */
function loadThesis(file) {
  const raw = fs.readFileSync(file);
  const thesis = JSON.parse(raw.toString("utf8"));
  const preds = [...(thesis.predict?.vanish || []), ...(thesis.predict?.appear || [])];
  if (!preds.length) {
    throw new Error(`${file}: a thesis needs at least one prediction in predict.vanish or predict.appear ({ clip, kind, fromSec, toSec }).`);
  }
  for (const p of preds) {
    if (!p.clip || !["select", "dismiss"].includes(String(p.kind)) || !(Number(p.toSec) >= Number(p.fromSec))) {
      throw new Error(`${file}: each prediction needs clip, kind (select|dismiss), fromSec <= toSec. Got ${JSON.stringify(p)}.`);
    }
  }
  const sha256 = crypto.createHash("sha256").update(raw).digest("hex");
  const logPath = `${file.replace(/\.json$/i, "")}.runs.jsonl`;
  const prior = fs.existsSync(logPath)
    ? fs
        .readFileSync(logPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return null;
          }
        })
        .filter(Boolean)
    : [];
  return { file, thesis, sha256, logPath, priorRuns: prior.length, editedAfterRuns: prior.filter((r) => r.thesisSha256 !== sha256).length };
}

function printThesisMarkdown(tc, thesis) {
  console.log(`## Thesis check: ${tc.thesisId || path.basename(tc.file)} (sha256 ${tc.sha256.slice(0, 12)})\n`);
  if (thesis.thesis) console.log(`Thesis: ${thesis.thesis}\n`);
  console.log(`- Verdict: **${tc.verdict}**. ${tc.meaning}`);
  console.log(`- This judges the explanation, not whether to ship. The gate verdict above decides that.`);
  if (tc.editedAfterRuns) console.log(`- Warning: this thesis file was changed after ${tc.editedAfterRuns} earlier run(s). Treat the verdict with suspicion.`);
  console.log("\n| Prediction | Clip | Window | Baseline | Trial | Result |\n| --- | --- | --- | ---: | ---: | --- |");
  for (const p of tc.predictions) {
    console.log(`| ${p.kind} ${p.type === "vanish" ? "vanishes" : "appears"} | ${p.clip} | ${p.fromSec}–${p.toSec} s | ${p.baseline} | ${p.candidate} | ${p.status} |`);
  }
  console.log("");
  if (tc.unpredictedChanges.length) {
    const shown = tc.unpredictedChanges.slice(0, 12);
    console.log(`- Changed outside the predicted windows (${tc.unpredictedChanges.length}): ${shown.map((u) => `${u.clip} @${u.atSec}s ${u.what}`).join("; ")}${tc.unpredictedChanges.length > shown.length ? "; …" : ""}`);
  } else {
    console.log("- Changed outside the predicted windows: nothing");
  }
  console.log(`- Real events lost: ${tc.realEventsLost.length ? tc.realEventsLost.map((r) => `${r.clip} ${r.kind} @${r.fromSec}–${r.toSec}s`).join("; ") : "none"} (baseline caught ${Object.entries(tc.realEventsCaughtByBaseline).map(([k, n]) => `${n} real ${k}`).join(", ")})`);
  for (const u of tc.untestedBecause) console.log(`- Not yet tested: ${u}`);
  console.log("");
}

async function runGoalMode(opts, repoState, cliRecipe) {
  const goalCtx = loadGoalContext(opts.goalPath);
  const thesisCtx = opts.thesisPath ? loadThesis(opts.thesisPath) : null;
  if (thesisCtx && (opts.compareRefs.length || opts.sweep || !(opts.candidatePath || opts.candidateSrc))) {
    throw new Error("--thesis judges one trial: pass --candidate <recipe.json> and/or --candidate-src <dir> (not --sweep or --compare-refs).");
  }
  const { goal } = goalCtx;
  const split = opts.evalHoldout ? "holdout" : "train";
  const reproducibility = opts.landmarksCache
    ? "UNREPRODUCIBLE_PINNED_CACHE"
    : combinedReproducibility(repoState, goalCtx.consumerRepoState);
  if (goalCtx.consumerRepoState?.dirty && !opts.allowDirty) {
    throw new Error(
      `Refusing official run on dirty project working tree (${goalCtx.goalDir}, ${goalCtx.consumerRepoState.dirtyFiles.length} uncommitted changes). Commit cleanly or pass --allow-dirty for scratch runs.`,
    );
  }
  const stamp = {
    scorerVersion: SCORER_VERSION,
    stage: "offline-replay",
    projectId: goal.projectId || null,
    reproducibility,
    trackerCommit: repoState.commit,
    consumerCommit: goalCtx.consumerRepoState?.commit || null,
    split,
  };
  const hubDrift = await checkHubProjectDrift(opts.trackerUrl, goal.projectId, goalCtx.baselineRecipe);
  const needHypothesis = () => {
    if (!opts.hypothesis && thesisCtx?.thesis?.metric) return thesisCtx.thesis.metric;
    if (!opts.hypothesis) {
      throw new Error(
        `--hypothesis <metric> is required: name the one metric this change should improve (declared in goal.hypothesisMetrics or a hard check: ${[
          ...Object.keys(goal.hypothesisMetrics || {}),
          ...(goal.hardChecks || []).map((c) => c.metric),
        ].join(", ")}).`,
      );
    }
    return opts.hypothesis;
  };
  const emit = (payload, title) => {
    if (opts.json) console.log(JSON.stringify(payload, null, 2));
    else if (payload.verdict) printGateMarkdown(title, payload);
  };

  // A) Code refs: same recipe, different code, scored on every train clip.
  if (opts.compareRefs.length >= 2) {
    const hypothesis = needHypothesis();
    const recipe = cliRecipe || goalCtx.baselineRecipe;
    const [baseRef, ...candRefs] = opts.compareRefs;
    const scoreRef = (refName) =>
      runInEphemeralWorktree(refName, async (wtDir, sha) => {
        const refSdk = await loadSdkProcessors(wtDir, goalCtx.adapterPath);
        const refState = getGitRepoState(wtDir);
        const res = await runGoalSplit({ goalCtx, recipe, sdk: refSdk, opts, repoState: refState, split });
        return { ref: refName, commit: sha.slice(0, 12), ...res };
      });
    const base = await scoreRef(baseRef);
    const results = [];
    for (const refName of candRefs) {
      const scope = await inspectRefScope(baseRef, refName);
      if (!scope.canReplayOffline) {
        results.push({
          ref: refName,
          verdict: {
            verdict: "REQUIRES_STAGE2_LIVE",
            eligible: false,
            promotable: false,
            reason: `'${refName}' changes files outside the offline replay (${scope.outOfScope.join(", ")}). Score it live (Stage 2) instead of reporting a false tie.`,
            regressions: [],
          },
        });
        continue;
      }
      const cand = await scoreRef(refName);
      const verdict = compareCandidateAgainstBaseline({
        goal,
        baselinePooled: base.pooled,
        candidatePooled: cand.pooled,
        hypothesisMetric: hypothesis,
        skippedClips: uniqueSkipped(base.skipped, cand.skipped),
        incompleteClips: base.incompleteClips,
        reproducibility,
      });
      results.push({ ref: refName, commit: cand.commit, evaluatedClips: cand.evaluated, skippedClips: cand.skipped, candidate: summarizePooled(cand.pooled), verdict });
    }
    const payload = { ...stamp, mode: "compare-refs", baseRef, baseCommit: base.commit, baseline: summarizePooled(base.pooled), clipStatus: base.clipStatus, results, hubDrift };
    if (opts.json) console.log(JSON.stringify(payload, null, 2));
    else {
      for (const r of results) {
        printGateMarkdown(`${r.ref} vs ${baseRef}`, {
          ...stamp,
          verdict: r.verdict,
          evaluatedClips: r.evaluatedClips || [],
          skippedClips: r.skippedClips || [],
          clipStatus: base.clipStatus,
          changedSettings: [],
          hubDrift,
        });
      }
    }
    return payload;
  }

  const sdk = await loadSdkProcessors(REPO_ROOT, opts.adapterPath || goalCtx.adapterPath);

  // B) Gated sweep over declared tunables, one setting at a time from the project defaults.
  if (opts.sweep) {
    if (split !== "train") throw new Error("Holdout isolation violation: --sweep cannot be combined with --eval-holdout.");
    const hypothesis = needHypothesis();
    const base = await runGoalSplit({ goalCtx, recipe: goalCtx.baselineRecipe, sdk, opts, repoState, split });
    const declared = Object.keys(goal.tunables || {});
    const selected = opts.tunables.length ? opts.tunables : declared;
    const refused = [];
    const candidates = [];
    for (const p of selected) {
      const guard = checkParameterSweepAllowed(p, base.pooled.coverage, goal);
      if (!guard.allowed) {
        refused.push({ path: p, reason: guard.reason });
        continue;
      }
      const baseVal = getDotted(goalCtx.baselineRecipe, p);
      for (const value of goal.tunables[p].values || []) {
        if (JSON.stringify(value) === JSON.stringify(baseVal)) continue;
        const r = setDotted(goalCtx.baselineRecipe, p, value);
        r.id = `sweep:${p}=${value}`;
        r.label = `${goalCtx.baselineRecipe.label || "defaults"} with ${p}=${value}`;
        candidates.push({ path: p, value, recipe: r });
      }
    }
    const maxCandidates = Number(goal.sweep?.maxCandidates ?? 40);
    if (candidates.length > maxCandidates) {
      throw new Error(`Sweep would run ${candidates.length} candidates (> goal.sweep.maxCandidates ${maxCandidates}). Narrow it with --tunables.`);
    }
    const rows = [];
    for (const c of candidates) {
      const cand = await runGoalSplit({ goalCtx, recipe: c.recipe, sdk, opts, repoState, split });
      const verdict = compareCandidateAgainstBaseline({
        goal,
        baselinePooled: base.pooled,
        candidatePooled: cand.pooled,
        hypothesisMetric: hypothesis,
        skippedClips: uniqueSkipped(base.skipped, cand.skipped),
        incompleteClips: base.incompleteClips,
        reproducibility,
      });
      rows.push({ path: c.path, value: c.value, recipe: c.recipe, verdict });
    }
    const rank = (r) => [r.verdict.eligible ? 1 : 0, r.verdict.hypothesisCheck?.improvement ?? -Infinity, r.verdict.reportOnlyTelemetry?.candidateComposite ?? -Infinity];
    rows.sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return rb[i] - ra[i];
      return 0;
    });
    const eligible = rows.filter((r) => r.verdict.eligible);
    if (opts.outDir && eligible.length) {
      fs.mkdirSync(opts.outDir, { recursive: true });
      for (const r of eligible) {
        const file = path.join(opts.outDir, `${slugify(`${r.path}-${r.value}`)}.recipe.json`);
        fs.writeFileSync(file, JSON.stringify(r.recipe, null, 2));
        r.recipeFile = file;
      }
    }
    const payload = {
      ...stamp,
      mode: "sweep",
      hypothesis,
      baseline: summarizePooled(base.pooled),
      evaluatedClips: base.evaluated,
      skippedClips: base.skipped,
      clipStatus: base.clipStatus,
      refusedTunables: refused,
      candidates: rows.map((r) => ({
        path: r.path,
        value: r.value,
        verdict: r.verdict.measuredEffect === false ? `${r.verdict.verdict} (no measured effect)` : r.verdict.verdict,
        eligible: r.verdict.eligible,
        promotable: r.verdict.promotable,
        improvement: r.verdict.hypothesisCheck?.improvement ?? null,
        regressions: r.verdict.regressions.map((g) => `${g.checkId}:${g.kind}`),
        recipeFile: r.recipeFile || null,
      })),
      hubDrift,
    };
    if (opts.json) console.log(JSON.stringify(payload, null, 2));
    else {
      console.log(`# Gated sweep (${goal.projectId} · hypothesis ${hypothesis} · ${reproducibility})\n`);
      console.log(`Clips scored: ${base.evaluated.join(", ") || "none"}${base.skipped.length ? ` · skipped: ${base.skipped.map((s) => s.id).join(", ")}` : ""}\n`);
      printClipStatus(base.clipStatus);
      for (const r of refused) console.log(`- Refused ${r.path}: ${r.reason}`);
      console.log("\n| Setting | Value | Verdict | Gain | Regressions |\n| --- | ---: | --- | ---: | --- |");
      for (const r of payload.candidates) {
        console.log(`| ${r.path} | ${r.value} | ${r.verdict} | ${r.improvement ?? "—"} | ${r.regressions.join(", ") || "—"} |`);
      }
      console.log("");
    }
    return payload;
  }

  // C) Candidate gate vs the project's defaults: a settings file, scratch code, or both.
  if (opts.candidatePath || opts.candidateSrc) {
    const hypothesis = needHypothesis();
    const candidateRecipe = opts.candidatePath ? loadRecipe(opts.candidatePath) : goalCtx.baselineRecipe;
    const candSdk = opts.candidateSrc
      ? await loadSdkProcessors(opts.candidateSrc, opts.adapterPath || goalCtx.adapterPath)
      : sdk;
    const base = await runGoalSplit({ goalCtx, recipe: goalCtx.baselineRecipe, sdk, opts, repoState, split });
    const cand = await runGoalSplit({ goalCtx, recipe: candidateRecipe, sdk: candSdk, opts, repoState, split });
    const verdict = compareCandidateAgainstBaseline({
      goal,
      baselinePooled: base.pooled,
      candidatePooled: cand.pooled,
      hypothesisMetric: hypothesis,
      skippedClips: uniqueSkipped(base.skipped, cand.skipped),
      incompleteClips: base.incompleteClips,
      reproducibility: opts.candidateSrc ? "UNREPRODUCIBLE_SCRATCH_CODE" : reproducibility,
      mode: split === "holdout" ? "tripwire" : "promotion",
    });
    // Every changed setting must be declared in goal.tunables with its footage present in the train
    // clips; otherwise the goal cannot judge it (e.g. lowering select sensitivity with no select clips).
    const changedSettings = diffRecipes(goalCtx.baselineRecipe, candidateRecipe);
    for (const change of changedSettings) {
      const declaredPath = Object.keys(goal.tunables || {}).find((t) => change.path === t || change.path.startsWith(`${t}.`));
      const guard = declaredPath
        ? checkParameterSweepAllowed(declaredPath, base.pooled.coverage, goal)
        : { allowed: false, reason: `'${change.path}' is not declared in goal.tunables, so the goal does not say which footage judges it.` };
      if (!guard.allowed) {
        verdict.promotable = false;
        verdict.notPromotableReasons.push(guard.reason);
      }
    }
    const payload = {
      ...stamp,
      mode: "candidate-gate",
      hypothesis,
      baselineRecipe: goalCtx.baselineRecipePath,
      candidateRecipe: opts.candidatePath || goalCtx.baselineRecipePath,
      candidateSrc: opts.candidateSrc || null,
      changedSettings,
      evaluatedClips: cand.evaluated,
      skippedClips: uniqueSkipped(base.skipped, cand.skipped),
      clipStatus: base.clipStatus,
      baseline: summarizePooled(base.pooled),
      candidate: summarizePooled(cand.pooled),
      verdict,
      hubDrift,
    };
    if (thesisCtx) {
      const baseById = new Map(base.clips.map((c) => [c.id, c]));
      const pairs = cand.clips
        .filter((c) => baseById.has(c.id))
        .map((c) => ({ id: c.id, baseRows: baseById.get(c.id).rows, candRows: c.rows, windows: c.windows }));
      const judged = judgeThesis(thesisCtx.thesis, pairs);
      payload.thesisCheck = { file: thesisCtx.file, sha256: thesisCtx.sha256, editedAfterRuns: thesisCtx.editedAfterRuns, ...judged };
      fs.appendFileSync(
        thesisCtx.logPath,
        `${JSON.stringify({
          at: new Date().toISOString(),
          thesisSha256: thesisCtx.sha256,
          trial: { candidate: opts.candidatePath || null, candidateSrc: opts.candidateSrc || null },
          trackerCommit: repoState.commit,
          clips: cand.evaluated,
          thesisVerdict: judged.verdict,
          gateVerdict: verdict.verdict,
        })}\n`,
      );
    }
    const candidateLabel = opts.candidateSrc
      ? `code in ${opts.candidateSrc}`
      : candidateRecipe.label || candidateRecipe.id || path.basename(opts.candidatePath);
    if (opts.studyRef) {
      payload.studyLog = await logStudyExperiment(opts, {
        approach: opts.approach,
        change: opts.change || (opts.candidateSrc ? (opts.candidatePath ? "code + settings" : "code") : "settings"),
        candidate: { desc: candidateLabel, recipe: opts.candidatePath || null, src: opts.candidateSrc || null, changedSettings: changedSettings.map((c) => c.path) },
        thesis: payload.thesisCheck ? { id: thesisCtx.thesis.id || path.basename(thesisCtx.file), verdict: payload.thesisCheck.verdict, sha256: thesisCtx.sha256 } : null,
        verdict: verdict.verdict,
        summary: verdict.reason,
        hypothesis,
        goal: opts.goalPath,
        reproducibility: payload.reproducibility,
        scorerVersion: SCORER_VERSION,
        tool: "eval-footage candidate gate (offline replay)",
        commits: { tracker: repoState.commit, project: goalCtx.consumerRepoState?.commit || null },
        clips: mergeClipResults(cand, base),
      });
    }
    emit(payload, `Gate: ${candidateLabel} vs project defaults`);
    if (thesisCtx && !opts.json) printThesisMarkdown(payload.thesisCheck, thesisCtx.thesis);
    if (payload.studyLog && !opts.json) console.log(`\n- Study ${opts.studyRef}: ${payload.studyLog}`);
    return payload;
  }

  // D) Score the project's defaults (or --recipe) against the goal's absolute targets.
  const recipe = cliRecipe || goalCtx.baselineRecipe;
  const res = await runGoalSplit({ goalCtx, recipe, sdk, opts, repoState, split });
  const goalReport = evaluateGoalAbsolute(goal, res.pooled);
  const payload = {
    ...stamp,
    mode: "absolute",
    recipe: cliRecipe ? opts.recipePath : goalCtx.baselineRecipePath,
    evaluatedClips: res.evaluated,
    skippedClips: res.skipped,
    clipStatus: res.clipStatus,
    goalReport,
    hubDrift,
  };
  if (opts.studyRef) {
    payload.studyLog = await logStudyExperiment(opts, {
      approach: opts.approach || "current defaults",
      change: opts.change || (cliRecipe ? "settings" : "none (baseline)"),
      candidate: { desc: recipe?.label || recipe?.id || path.basename(payload.recipe || "defaults"), recipe: payload.recipe || null },
      verdict: goalReport.allAbsoluteTargetsMet ? "MEETS_TARGETS" : `MISSES_TARGETS (${goalReport.passedCount} of ${goalReport.checks.length} checks pass)`,
      summary: goalReport.checks.filter((c) => c.status !== "PASS").map((c) => `${c.label || c.id}: ${c.status}`).join("; ") || null,
      goal: opts.goalPath,
      reproducibility,
      scorerVersion: SCORER_VERSION,
      tool: "eval-footage goal check (offline replay)",
      commits: { tracker: repoState.commit, project: goalCtx.consumerRepoState?.commit || null },
      clips: res.clipResults,
    });
  }
  if (opts.json) console.log(JSON.stringify(payload, null, 2));
  else {
    if (payload.studyLog) console.log(`- Study ${opts.studyRef}: ${payload.studyLog}\n`);
    console.log(`# Goal evaluation (${goal.projectId} · ${split} · scorer v${SCORER_VERSION} · ${reproducibility})\n`);
    console.log(`Clips scored: ${res.evaluated.join(", ") || "none"}`);
    if (res.skipped.length) console.log(`Clips skipped: ${res.skipped.map((s) => `${s.id} (${s.reason})`).join("; ")}`);
    printClipStatus(res.clipStatus);
    if (res.incompleteClips.length) console.log("Scores on INCOMPLETE clips are exploratory only.");
    console.log("");
    for (const c of goalReport.checks) console.log(`- [${c.status}] ${c.label || c.id}: ${c.detail}`);
    if (hubDrift?.diffs?.length) console.log(`\n- Hub drift: ${hubDrift.diffs.length} setting(s) (${hubDrift.diffs.map((d) => d.path).join(", ")}). ${hubDrift.fix}`);
    console.log("");
  }
  return payload;
}

/**
 * Baseline for a study's footage (docs/QA_STUDIES.md): replay each clip with the project's current
 * defaults and store the result on the hub as run `replay-defaults`. Footage recorded outside the
 * app has no run of its own; this is its starting comparison. The hub scores runs once gold is
 * locked, so this works on footage that isn't labelled yet.
 */
async function runStudyBaseline(opts) {
  const goalCtx = opts.goalPath ? loadGoalContext(opts.goalPath) : null;
  const goal = goalCtx?.goal || {};
  const repoState = getGitRepoState(REPO_ROOT);
  const hub = opts.trackerUrl.replace(/\/+$/, "");
  let studyDoc = {};
  try {
    studyDoc = JSON.parse(fs.readFileSync(path.join(studyDirFor(opts.studyRef), "study.json"), "utf8"));
  } catch {
    studyDoc = {};
  }
  let recipe = opts.recipePath ? loadRecipe(opts.recipePath) : goalCtx?.baselineRecipe || null;
  let defaultsSha = null;
  // A Gym study's defaults live in the hub (the scenario's saved settings): its baseline is those, live.
  if (!recipe && studyDoc.defaultsTarget) {
    const cur = await fetch(`${hub}/api/studies/${opts.studyRef}/defaults`).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) }));
    if (!cur.ok) throw new Error(`Couldn't read ${opts.studyRef}'s current defaults from the hub: ${cur.error}`);
    recipe = cur.recipe;
    defaultsSha = cur.sha || null;
  }
  if (!recipe) {
    throw new Error("--baseline needs the defaults to replay with: --goal <app>/qa/<surface>.goal.json or --recipe <defaults.json> (Gym studies read theirs from the hub).");
  }
  const replayCfg = goal.replay || studyDoc.replay || {};
  const sdk = await loadSdkProcessors(REPO_ROOT, opts.adapterPath || goalCtx?.adapterPath);
  const handsEngine = recipe?.modelOverrides?.hands || opts.engines[0];
  const runOpts = {
    ...opts,
    engines: [handsEngine],
    outDir: null,
    sweep: false,
    // Gym studies replay with the SDK's own default profile (no app adapter), like the Gym itself.
    profile: replayCfg.profile || (studyDoc.defaultsTarget ? "default" : opts.profile),
    fullStack: replayCfg.fullStack ?? opts.fullStack,
    replayTasks: replayCfg.tasks || opts.replayTasks || null,
  };
  const refs = listVaultDatasets({ study: opts.studyRef });
  if (!refs.length) throw new Error(`Study ${opts.studyRef} has no footage yet.`);
  const results = [];
  for (const ref of refs) {
    const st = computeClipStatus(ref);
    if (st.status === "INVALID") {
      results.push({ id: ref.id, skipped: `INVALID: ${st.reasons[0]}` });
      continue;
    }
    if (!fs.existsSync(path.join(ref.dir, "frames"))) {
      const prep = await fetch(`${hub}/api/datasets/${encodeURIComponent(ref.id)}/prepare`, { method: "POST" }).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) }));
      if (!prep.ok) {
        results.push({ id: ref.id, skipped: `couldn't extract frames: ${prep.error || "hub unreachable"}` });
        continue;
      }
    }
    const reps = await runSingleDataset(ref.dir, runOpts, sdk, null, { recipe, repoState, allowUnlabeled: true });
    const trace = reps[0]?.trace || [];
    const body = {
      runId: "replay-defaults",
      kind: "replay",
      approach: "current defaults",
      config: {
        recipeId: recipe?.id || null,
        models: { hands: handsEngine, ...(recipe?.modelOverrides || {}) },
        profile: runOpts.profile,
        fullStack: runOpts.fullStack,
        replayTasks: runOpts.replayTasks,
        recipe,
        defaultsSha,
        ...(String(handsEngine).startsWith("browser:")
          ? { replayStandIn: `browser model replayed as its backend build (${String(handsEngine).replace(/^browser:/, "backend:")}); trust it once it agrees with as-recorded / sim-live on gold` }
          : {}),
      },
      commits: { tracker: repoState.commit, project: goalCtx?.consumerRepoState?.commit || null },
      trace,
    };
    const res = await fetch(`${hub}/api/datasets/${encodeURIComponent(ref.id)}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
      .then((r) => r.json())
      .catch((e) => ({ ok: false, error: String(e) }));
    results.push({ id: ref.id, rows: trace.length, stored: Boolean(res.ok), error: res.ok ? null : res.error, scoring: res.scoring || null });
  }
  if (opts.json) console.log(JSON.stringify({ study: opts.studyRef, results }, null, 2));
  else {
    console.log(`# Baseline for ${opts.studyRef} (current defaults, ${handsEngine})\n`);
    for (const r of results) {
      console.log(
        r.skipped
          ? `- ${r.id}: skipped (${r.skipped})`
          : `- ${r.id}: ${r.rows} trace rows, ${r.stored ? `stored as run replay-defaults${r.scoring ? ` (${r.scoring})` : ""}` : `NOT stored: ${r.error}`}`,
      );
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.studyRef) studyDirFor(opts.studyRef); // validates the reference early
  if (opts.studyRef && !opts.clipStatus && !opts.goalPath && !opts.baseline) {
    throw new Error("--study picks the footage; pair it with --goal <goal.json> (the checks to score), --baseline or --clip-status.");
  }
  if (opts.baseline) {
    if (!opts.studyRef) throw new Error("--baseline needs --study <project/surface/study>.");
    await runStudyBaseline(opts);
    return;
  }
  if (opts.clipStatus) {
    const list = listVaultDatasets({ study: opts.studyRef }).map((ref) => computeClipStatus(ref));
    if (opts.json) console.log(JSON.stringify(list, null, 2));
    else {
      console.log(`# Clip status (${list.length} clip(s) ${opts.studyRef ? `in study ${opts.studyRef}` : "in the vault"})\n`);
      if (!list.length) console.log("No clips recorded yet.");
      printClipStatus(list);
      for (const c of list) for (const n of c.notes || []) console.log(`  - ${c.id} note: ${n}`);
      console.log("\nVALID clips count toward official verdicts. INCOMPLETE clips are scored as exploratory only. INVALID clips are excluded.");
    }
    return;
  }
  const repoState = getGitRepoState(REPO_ROOT);
  const recipe = loadRecipe(opts.recipePath);
  if (recipe?.modelOverrides?.hands && !process.argv.includes("--engine") && !process.argv.includes("--engines")) {
    opts.engines = [recipe.modelOverrides.hands];
  }
  if (opts.evalHoldout && opts.sweep) {
    throw new Error("Holdout isolation violation: --sweep cannot be combined with --eval-holdout.");
  }

  // Enforce clean git tree for official --goal / --compare-refs runs unless --allow-dirty scratch mode
  if ((opts.goalPath || opts.compareRefs.length > 0) && repoState.dirty && !opts.allowDirty) {
    throw new Error(
      `Refusing official run on dirty spatial-tracker working tree (${repoState.dirtyFiles.length} uncommitted changes). Commit cleanly (Step 0) or pass --allow-dirty for scratch runs.`,
    );
  }

  // Goal mode: score every clip in the project's goal file; gate candidates, sweeps and code refs.
  if (opts.goalPath) {
    await runGoalMode(opts, repoState, recipe);
    return;
  }
  if (opts.compareRefs.length > 0) {
    throw new Error("--compare-refs needs --goal <goal.json> --hypothesis <metric>: it scores every train clip and returns the gate verdict.");
  }

  const sdk = await loadSdkProcessors(REPO_ROOT, opts.adapterPath);
  const baseline = opts.compareTo && fs.existsSync(opts.compareTo)
    ? JSON.parse(fs.readFileSync(opts.compareTo, "utf8"))
    : null;

  if (opts.suite || opts.vaultVerified) {
    let suiteTitle = "Verified Vault Suite";
    let scenarios = [];
    if (opts.vaultVerified) {
      const verified = listVaultDatasets({ stage: "verified", split: opts.evalHoldout ? "holdout" : "train" });
      if (verified.length === 0) {
        throw new Error(`No verified ${opts.evalHoldout ? "holdout" : "train"} datasets found in ~/.spatial-tracker/datasets/verified/`);
      }
      suiteTitle = `Dataset Vault Verified Suite (${verified.length} scenario${verified.length === 1 ? "" : "s"})`;
      scenarios = verified.filter((d) => d.timelinePath).map((d) => ({
        id: d.id,
        label: d.title || d.id,
        input: d.dir,
      }));
    } else {
      const spec = JSON.parse(fs.readFileSync(opts.suite, "utf8"));
      const suiteDir = path.dirname(opts.suite);
      suiteTitle = spec.name || path.basename(opts.suite);
      if (Array.isArray(spec.models) && spec.models.length > 0 && !process.argv.includes("--engine") && !process.argv.includes("--engines")) {
        opts.engines = spec.models.filter((m) => String(m).startsWith("backend:"));
      }
      scenarios = (spec.scenarios || []).map((s, idx) => ({
        id: s.id || `scenario-${idx + 1}`,
        label: s.label || s.id || `Scenario ${idx + 1}`,
        input: s.datasetId ? s.datasetId : path.resolve(suiteDir, s.dataset || s.gt || s.timeline),
      }));
    }
    const byModel = new Map();
    for (const sc of scenarios) {
      const scOpts = {
        ...opts,
        outDir: opts.outDir ? path.join(opts.outDir, slugify(sc.id)) : null,
      };
      const reports = await runSingleDataset(sc.input, scOpts, sdk, null, { recipe, repoState });
      for (const r of reports) {
        if (!byModel.has(r.engineId)) byModel.set(r.engineId, []);
        byModel.get(r.engineId).push({
          scenarioId: sc.id,
          scenarioLabel: sc.label,
          compositeScore: r.compositeScore,
          debouncedMacroF1: r.metrics.debounced.macroF1,
          lagAlignedMacroF1: r.metrics.debounced.macroF1,
          zeroHandDropRate: r.distributions.handDropoutPct,
          avgFps: r.avgInferMs > 0 ? Number(Math.min(30, 1000 / r.avgInferMs).toFixed(1)) : 30,
          unexpectedSelects: r.selectEvents ?? 0,
          inOut: r.inOut,
        });
      }
    }
    const leaderboard = [...byModel.entries()]
      .map(([modelId, list]) => aggregateModelAcrossScenarios(modelId, list))
      .sort((a, b) => b.meanCompositeScore - a.meanCompositeScore);
    if (opts.outDir) {
      fs.mkdirSync(opts.outDir, { recursive: true });
      fs.writeFileSync(
        path.join(opts.outDir, "suite-leaderboard.json"),
        JSON.stringify({ scorerVersion: SCORER_VERSION, name: suiteTitle, leaderboard }, null, 2),
      );
    }
    if (opts.json) {
      console.log(JSON.stringify({ scorerVersion: SCORER_VERSION, name: suiteTitle, scenarios: scenarios.length, leaderboard }, null, 2));
    } else {
      console.log(`# Cross-Scenario Offline Suite — ${suiteTitle} (Scorer v${SCORER_VERSION})\n`);
      console.log("| Rank | Engine | Mean Score | Worst Floor | Mean F1 | Floor F1 | Event Match | Mean IoU | Med IN / OUT Δ | Flickers |");
      console.log("| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
      leaderboard.forEach((m, idx) => {
        console.log(`| #${idx + 1} | \`${m.modelId}\` | **${m.meanCompositeScore}** | ${m.minCompositeScore} | **${m.meanDebouncedF1}%** | ${m.minDebouncedF1}% | ${m.meanEventMatchRate}% | ${m.meanActiveIoU} | ${m.medianInDeltaMs ?? "—"}ms / ${m.medianOutDeltaMs ?? "—"}ms | ${m.totalFlickers} |`);
      });
    }
    return;
  }

  const allReports = await runSingleDataset(opts.input, opts, sdk, baseline, { recipe, repoState });

  if (opts.json) {
    const clean = allReports.map(({ trace: _t, ...rest }) => rest);
    console.log(JSON.stringify(clean.length === 1 ? clean[0] : clean, null, 2));
  } else {
    for (const r of allReports) {
      const bMatch = Array.isArray(baseline)
        ? baseline.find((b) => b.engineId === r.engineId)
        : baseline?.engineId === r.engineId
          ? baseline
          : null;
      console.log(formatMarkdown(r, bMatch));
      if (r.parameterSweep) {
        console.log("## Parameter Plateau Sensitivity Sweep\n");
        console.log("| pinchThreshold | graceMs | Debounced F1 | Strict F1 | SoftPalm | FlatPad | Skew | Cards | Onset | Release |");
        console.log("| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
        for (const sw of r.parameterSweep) {
          console.log(
            `| ${sw.pinchThreshold.toFixed(3)} | ${sw.bimanualGraceMs} | **${sw.debouncedF1}%** | ${sw.strictF1}% | ${sw.softPalmRej}% | ${sw.flatPadRec}% | ${sw.skewStab}% | ${sw.cardsPassed} | ${sw.onsetMedF}f | ${sw.releaseMedF}f |`,
          );
        }
        console.log("");
      }
    }
  }
}

main().catch((err) => {
  console.error("[eval-footage] ERROR:", err);
  process.exit(1);
});
