#!/usr/bin/env node
/**
 * Upstream Proposal CLI for independent Spatial Tracker consumer repos.
 *
 * Run from any consumer repo (`npm run tracker:propose -- ...`) to package a discovered
 * model configuration, reusable stack, new model not yet in Tracker, SDK primitive, or bug
 * into a validated local record (`tracker-proposals/YYYY-MM-DD-<slug>.json`) AND deliver it
 * to the Spatial Tracker Hub inbox (`POST /api/proposals` -> `~/.spatial-tracker/proposals/`),
 * keeping consumer repos 100% decoupled from `spatial-tracker`.
 */

import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VALID_KINDS = ["config-tuning", "new-stack", "new-model", "sdk-feature", "bug"];

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const key = token.slice(2);
    const eq = key.indexOf("=");
    if (eq > 0) {
      flags[key.slice(0, eq)] = key.slice(eq + 1);
      continue;
    }
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { flags, positional };
}

function slugify(text, maxLen = 42) {
  return (
    String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, maxLen)
      .replace(/-+$/g, "") || "proposal"
  );
}

function readJsonIfExists(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function readGitShortCommit(cwd) {
  try {
    return execSync("git rev-parse --short HEAD", { cwd, stdio: ["ignore", "pipe", "ignore"] })
      .toString("utf8")
      .trim();
  } catch {
    return null;
  }
}

function resolveProposalsInboxDir(explicitDir) {
  if (explicitDir) return path.resolve(explicitDir);
  if (process.env.SPATIAL_TRACKER_PROPOSALS_DIR) {
    return path.resolve(process.env.SPATIAL_TRACKER_PROPOSALS_DIR);
  }
  const dataDir = process.env.SPATIAL_TRACKER_DATA_DIR
    ? path.resolve(process.env.SPATIAL_TRACKER_DATA_DIR)
    : path.join(os.homedir(), ".spatial-tracker");
  return path.join(dataDir, "proposals");
}

function printHelp() {
  console.log(`Usage: propose-to-tracker --kind <kind> --title "<title>" [options]

Kinds:
  config-tuning   Propose winning model params, calibration, or shapers back to Tracker defaults
  new-stack       Propose a reusable multi-category stack preset for all projects
  new-model       Propose a brand-new model not yet in spatial-tracker (with manifest contract)
  sdk-feature     Propose a new SDK hook, overlay component, or Hub endpoint
  bug             Report a reproducible Spatial Tracker runtime or model bug

Common options:
  --summary "<text>"          Why this helps Spatial Tracker (keep it domain-agnostic!)
  --project <slug>            Override source project id (auto-read from spatial-project.json)
  --cwd <path>                Consumer repo root (default: process.cwd())
  --by <name>                 Author / agent label (default: "<project>-dev")
  --study <id>                Optional QA study id providing evidence
  --run <id>                  Optional QA run id providing evidence
  --grade <grade>             Optional QA grade / metric summary (e.g. "A (92.4)")
  --hub-url <url>             Hub base URL (default: http://127.0.0.1:8770)
  --proposals-dir <dir>       Fallback inbox dir when Hub is offline
  --dry-run                   Print validated proposal JSON without writing files or calling Hub

Kind-specific options:
  new-model:     --model-id <id> --category <cat> [--runtime <rt>] [--pool ane|inproc-fast|worker-onnx|worker-heavy]
                 [--weights-url <url>] [--license <lic>] [--prototype <relpath>] [--dims <d1,d2>]
  new-stack:     --stack-id <id> [--categories hands,pose]
  config-tuning: Automatically snapshots src/tracker-project.defaults.json (or pass --payload-file <json>)
  any:           --payload-file <json>  Merge custom structured payload JSON
`);
}

export async function createUpstreamProposal(opts) {
  const cwd = path.resolve(opts.cwd || process.cwd());
  const projectCard = readJsonIfExists(path.join(cwd, "spatial-project.json"));
  const pkgJson = readJsonIfExists(path.join(cwd, "package.json"));
  const defaultsRel = projectCard?.defaultsPath || "src/tracker-project.defaults.json";
  const defaultsJson = readJsonIfExists(path.join(cwd, defaultsRel));

  const kind = String(opts.kind || "").trim().toLowerCase();
  if (!VALID_KINDS.includes(kind)) {
    throw new Error(`Invalid --kind '${kind}'. Expected one of: ${VALID_KINDS.join(", ")}`);
  }

  const title = String(opts.title || "").trim();
  if (title.length < 4) {
    throw new Error("Provide --title with at least 4 characters.");
  }

  const sourceProject = String(
    opts.project || projectCard?.id || defaultsJson?.projectId || pkgJson?.name || path.basename(cwd),
  )
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-");

  const extraPayload = opts.payloadFile
    ? JSON.parse(fs.readFileSync(path.resolve(cwd, opts.payloadFile), "utf8"))
    : {};

  let payload = { ...extraPayload };

  if (kind === "config-tuning") {
    if (defaultsJson) {
      payload = {
        defaultsPath: defaultsRel,
        modelOverrides: defaultsJson.modelOverrides ?? {},
        modelParamOverrides: defaultsJson.modelParamOverrides ?? {},
        calibrationOverrides: defaultsJson.calibrationOverrides ?? {},
        interactionConfig: defaultsJson.interactionConfig ?? null,
        actionShapers: defaultsJson.actionShapers ?? null,
        ...payload,
      };
    }
    if (
      !payload.defaultsDiff &&
      !payload.modelOverrides &&
      !payload.modelParamOverrides &&
      !payload.calibrationOverrides
    ) {
      throw new Error(
        "config-tuning proposal needs src/tracker-project.defaults.json or --payload-file with calibration/model settings.",
      );
    }
  } else if (kind === "new-stack") {
    const stackId = String(opts.stackId || payload.stackId || slugify(title, 36)).trim();
    const cats =
      typeof opts.categories === "string"
        ? opts.categories.split(",").map((s) => s.trim()).filter(Boolean)
        : payload.categories || defaultsJson?.categories || Object.keys(defaultsJson?.modelOverrides || {});
    if (!cats || cats.length === 0) {
      throw new Error("new-stack proposal requires --categories (e.g. hands,pose).");
    }
    payload = {
      stackId,
      categories: cats,
      modelOverrides: defaultsJson?.modelOverrides ?? {},
      calibrationOverrides: defaultsJson?.calibrationOverrides ?? {},
      actionBindings: defaultsJson?.actionBindings ?? {},
      ...payload,
    };
  } else if (kind === "new-model") {
    const proposedModelId = String(opts.modelId || payload.proposedModelId || "").trim();
    const category = String(opts.category || payload.category || "").trim();
    if (!proposedModelId || !category) {
      throw new Error("new-model proposal requires --model-id <id> and --category <category>.");
    }
    const dims =
      typeof opts.dims === "string"
        ? Object.fromEntries(
            opts.dims
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
              .map((d) => [d, "native"]),
          )
        : payload.dimensionSupport || {};
    payload = {
      proposedModelId,
      category,
      runtime: String(opts.runtime || payload.runtime || "onnx"),
      workerPool: String(opts.pool || payload.workerPool || "worker-onnx"),
      dimensionSupport: dims,
      weightsUrl: opts.weightsUrl || payload.weightsUrl || null,
      license: opts.license || payload.license || null,
      prototypePath: opts.prototype || payload.prototypePath || null,
      benchmarks: payload.benchmarks || null,
      ...payload,
    };
  }

  const qaEvidence =
    opts.study || opts.run || opts.grade
      ? {
          studyId: opts.study || null,
          runId: opts.run || null,
          grade: opts.grade || null,
        }
      : null;

  const today = new Date().toISOString().slice(0, 10);
  const id = `${today}-${sourceProject}-${slugify(title)}`.slice(0, 96);
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  const body = {
    schemaVersion: 1,
    id,
    kind,
    status: "open",
    title,
    summary: String(opts.summary || "").trim(),
    sourceProject,
    sourceRepoPath: cwd,
    sourceCommit: readGitShortCommit(cwd),
    proposedBy: String(opts.by || `${sourceProject}-dev`).trim(),
    qaEvidence,
    payload,
    triage: { trackerPr: null, trackerCommit: null, notes: [] },
    createdAt: nowIso,
    updatedAt: nowIso,
    updatedAtMs: Date.now(),
  };

  if (opts.dryRun) {
    return { ok: true, dryRun: true, proposal: body, localPath: null, delivery: "dry-run" };
  }

  // 1. Always write versioned copy inside the consumer repo's tracker-proposals/
  const localDir = path.join(cwd, "tracker-proposals");
  fs.mkdirSync(localDir, { recursive: true });
  let localPath = path.join(localDir, `${body.id}.json`);
  let suffix = 2;
  while (fs.existsSync(localPath)) {
    body.id = `${id.slice(0, 88)}-${suffix}`;
    localPath = path.join(localDir, `${body.id}.json`);
    suffix += 1;
  }

  // 2. Deliver to Spatial Tracker Hub (`POST /api/proposals`), falling back to shared inbox directory if Hub is offline
  const hubUrl = String(opts.hubUrl || projectCard?.trackerHubUrl || "http://127.0.0.1:8770").replace(/\/+$/, "");
  let delivery = "filesystem-inbox";
  let persisted = body;
  let inboxPath = null;

  if (!opts.offlineOnly) {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 2500);
      try {
        const res = await fetch(`${hubUrl}/api/proposals`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: ac.signal,
        });
        if (res.ok) {
          const json = await res.json();
          if (json?.ok && json.proposal) {
            persisted = json.proposal;
            delivery = `hub:${hubUrl}/api/proposals/${persisted.id}`;
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Hub offline — fall back cleanly to local filesystem inbox below
    }
  }

  if (delivery === "filesystem-inbox") {
    const inboxDir = resolveProposalsInboxDir(opts.proposalsDir);
    fs.mkdirSync(inboxDir, { recursive: true });
    inboxPath = path.join(inboxDir, `${persisted.id}.json`);
    fs.writeFileSync(inboxPath, `${JSON.stringify(persisted, null, 2)}\n`, "utf8");
  }

  localPath = path.join(localDir, `${persisted.id}.json`);
  fs.writeFileSync(localPath, `${JSON.stringify(persisted, null, 2)}\n`, "utf8");

  return {
    ok: true,
    dryRun: false,
    proposal: persisted,
    localPath,
    inboxPath,
    delivery,
  };
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  if (flags.help || flags.h || (!flags.kind && !flags.title)) {
    printHelp();
    process.exit(flags.help || flags.h ? 0 : 1);
  }
  const result = await createUpstreamProposal({
    kind: flags.kind,
    title: flags.title,
    summary: flags.summary,
    project: flags.project,
    cwd: flags.cwd,
    by: flags.by,
    study: flags.study,
    run: flags.run,
    grade: flags.grade,
    hubUrl: flags["hub-url"],
    proposalsDir: flags["proposals-dir"],
    modelId: flags["model-id"],
    category: flags.category,
    runtime: flags.runtime,
    pool: flags.pool,
    weightsUrl: flags["weights-url"],
    license: flags.license,
    prototype: flags.prototype,
    dims: flags.dims,
    stackId: flags["stack-id"],
    categories: flags.categories,
    payloadFile: flags["payload-file"],
    dryRun: Boolean(flags["dry-run"]),
    offlineOnly: Boolean(flags["offline-only"]),
  });
  console.log(JSON.stringify(result, null, 2));
}

const isDirectRun =
  process.argv[1] &&
  fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);

if (isDirectRun) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
