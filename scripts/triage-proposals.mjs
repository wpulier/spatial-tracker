#!/usr/bin/env node
/**
 * Spatial Tracker Upstream Proposals Triage CLI (`make proposals` / `npm run proposals`).
 *
 * Inspects improvement packets submitted by independent consumer repos (`~/.spatial-tracker/proposals/`
 * or live `:8770/api/proposals`), prints concrete Tracker adoption checklists, and updates status.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VALID_STATUSES = ["open", "triaged", "in-progress", "shipped", "declined"];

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

export function resolveInboxDir(explicitDir) {
  if (explicitDir) return path.resolve(explicitDir);
  if (process.env.SPATIAL_TRACKER_PROPOSALS_DIR) {
    return path.resolve(process.env.SPATIAL_TRACKER_PROPOSALS_DIR);
  }
  const dataDir = process.env.SPATIAL_TRACKER_DATA_DIR
    ? path.resolve(process.env.SPATIAL_TRACKER_DATA_DIR)
    : path.join(os.homedir(), ".spatial-tracker");
  return path.join(dataDir, "proposals");
}

export function listProposalsLocal(inboxDir, filters = {}) {
  if (!fs.existsSync(inboxDir)) return [];
  const items = [];
  for (const name of fs.readdirSync(inboxDir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(inboxDir, name), "utf8"));
      if (!rec?.id) continue;
      if (filters.project && rec.sourceProject !== filters.project) continue;
      if (filters.kind && rec.kind !== filters.kind) continue;
      if (filters.status && rec.status !== filters.status) continue;
      items.push(rec);
    } catch {
      // skip corrupt entries
    }
  }
  items.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
  return items;
}

export function adoptionChecklistFor(proposal) {
  const kind = proposal.kind;
  const common = [
    "Create an isolated spatial-tracker feature branch/worktree (never commit directly to main).",
    "Keep all additions 100% domain-agnostic (zero consumer app names/imports; verified by src/boundary.test.ts).",
  ];
  if (kind === "new-model") {
    return [
      ...common,
      `Register ModelRunnerPlugin '${proposal.payload?.proposedModelId || "<id>"}' in service/router/builtin_plugins.py (pool: ${proposal.payload?.workerPool || "worker-onnx"}).`,
      "Add downloadable weight metadata to service/scripts/fetch_models.py if weights are fetched.",
      "Declare dimensionSupport capabilities in service/scripts/export_manifest.py.",
      "Run `make manifest-sync && make check` and benchmark in Gym / QA Studies before merging.",
    ];
  }
  if (kind === "new-stack") {
    return [
      ...common,
      `Add generic StackedSituationDefault '${proposal.payload?.stackId || "<stack-id>"}' to src/core/defaults-store.ts.`,
      "Verify offline fallback and Gym scenario parity, then run `make check`.",
    ];
  }
  if (kind === "config-tuning") {
    return [
      ...common,
      "Compare proposed calibration/serving parameters against current defaults in src/core/defaults-store.ts or src/core/serving-controls.ts.",
      "Run `eval-footage.mjs` / `study-experiment.mjs` across gold clips to confirm zero regressions on other apps before updating global defaults.",
      "Run `make check` and open a PR.",
    ];
  }
  return [
    ...common,
    "Implement the fix/primitive with unit tests covering the consumer repro.",
    "Run `make check`, open a PR, and mark this proposal shipped once merged.",
  ];
}

export function updateProposalLocal(inboxDir, id, patch) {
  const target = path.join(inboxDir, `${id}.json`);
  if (!fs.existsSync(target)) {
    throw new Error(`Proposal '${id}' not found in ${inboxDir}`);
  }
  const rec = JSON.parse(fs.readFileSync(target, "utf8"));
  if (patch.status) {
    if (!VALID_STATUSES.includes(patch.status)) {
      throw new Error(`Invalid status '${patch.status}'. Expected: ${VALID_STATUSES.join(", ")}`);
    }
    rec.status = patch.status;
  }
  rec.triage = rec.triage || { trackerPr: null, trackerCommit: null, notes: [] };
  if (patch.pr !== undefined) rec.triage.trackerPr = patch.pr || null;
  if (patch.commit !== undefined) rec.triage.trackerCommit = patch.commit || null;
  if (patch.note) {
    rec.triage.notes = rec.triage.notes || [];
    rec.triage.notes.push({
      at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      by: patch.by || "tracker-maintainer",
      text: patch.note,
    });
  }
  rec.updatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  rec.updatedAtMs = Date.now();
  fs.writeFileSync(target, `${JSON.stringify(rec, null, 2)}\n`, "utf8");
  return rec;
}

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const inboxDir = resolveInboxDir(flags["proposals-dir"]);

  if (flags.help || flags.h) {
    console.log(`Usage:
  node scripts/triage-proposals.mjs [--project <id>] [--kind <kind>] [--status <status>] [--json]
  node scripts/triage-proposals.mjs --show <id>
  node scripts/triage-proposals.mjs --set-status <id> --status <triaged|in-progress|shipped|declined> [--pr <url>] [--note "..."]`);
    return;
  }

  if (flags["set-status"]) {
    const updated = updateProposalLocal(inboxDir, flags["set-status"], {
      status: flags.status,
      pr: flags.pr,
      commit: flags.commit,
      note: flags.note,
      by: flags.by,
    });
    console.log(JSON.stringify({ ok: true, proposal: updated }, null, 2));
    return;
  }

  if (flags.show) {
    const file = path.join(inboxDir, `${flags.show}.json`);
    if (!fs.existsSync(file)) {
      console.error(`Proposal '${flags.show}' not found in ${inboxDir}`);
      process.exit(1);
    }
    const prop = JSON.parse(fs.readFileSync(file, "utf8"));
    if (flags.json) {
      console.log(JSON.stringify({ proposal: prop, checklist: adoptionChecklistFor(prop) }, null, 2));
      return;
    }
    console.log(`# ${prop.title} (${prop.id})`);
    console.log(`Kind: ${prop.kind} | Status: ${prop.status} | From: ${prop.sourceProject}`);
    if (prop.summary) console.log(`\n${prop.summary}`);
    console.log(`\nPayload:\n${JSON.stringify(prop.payload, null, 2)}`);
    if (prop.qaEvidence) console.log(`\nQA Evidence:\n${JSON.stringify(prop.qaEvidence, null, 2)}`);
    console.log("\nTracker Adoption Checklist:");
    for (const [i, step] of adoptionChecklistFor(prop).entries()) {
      console.log(`  ${i + 1}. ${step}`);
    }
    return;
  }

  const items = listProposalsLocal(inboxDir, {
    project: flags.project,
    kind: flags.kind,
    status: flags.status,
  });

  if (flags.json) {
    console.log(JSON.stringify({ ok: true, proposalsDir: inboxDir, count: items.length, proposals: items }, null, 2));
    return;
  }

  if (items.length === 0) {
    console.log(`No proposals in ${inboxDir}.`);
    console.log("Consumer repos submit improvements via: npm run tracker:propose -- --kind <kind> --title \"...\"");
    return;
  }

  console.log(`Spatial Tracker Proposals Inbox (${items.length}) — ${inboxDir}\n`);
  for (const p of items) {
    const ev = p.qaEvidence?.grade ? ` [QA ${p.qaEvidence.grade}]` : "";
    console.log(`- [${p.status.toUpperCase()}] (${p.kind}) ${p.id}`);
    console.log(`    ${p.title} — from ${p.sourceProject}${ev}`);
  }
}

const isDirectRun =
  process.argv[1] &&
  fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);

if (isDirectRun) {
  main();
}
