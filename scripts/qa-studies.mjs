#!/usr/bin/env node
/**
 * Create an app's QA studies on the tracker hub from its studies file (skipping ones that exist),
 * post their notes, and link the project's footage tree into the app repo.
 *
 *   node ../spatial-tracker/scripts/qa-studies.mjs --file qa/<surface>.studies.json [--app-root .] [--dry-run]
 *
 * The studies file: { "projectId": "...", "surface": "...", "studies": [ { "id", "title", "question",
 * "success", "scorer", "labels": { "mode", "kinds", "howTo" }, "approaches": [...], "requests": [...],
 * "notes": [...] } ] }. See docs/QA_STUDIES.md › Adding QA to a new project.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function parse(argv) {
  const o = { hub: (process.env.SPATIAL_TRACKER_URL || "http://127.0.0.1:8770").replace(/\/+$/, ""), dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--file") o.file = path.resolve(argv[++i]);
    else if (argv[i] === "--app-root") o.appRoot = path.resolve(argv[++i]);
    else if (argv[i] === "--hub") o.hub = String(argv[++i]).replace(/\/+$/, "");
    else if (argv[i] === "--dry-run") o.dryRun = true;
  }
  if (!o.file) throw new Error("--file <app>/qa/<surface>.studies.json is required");
  o.appRoot = o.appRoot || path.resolve(path.dirname(o.file), "..");
  return o;
}

function vaultDir() {
  if (process.env.SPATIAL_TRACKER_DATASETS_DIR) return path.resolve(process.env.SPATIAL_TRACKER_DATASETS_DIR);
  const base = process.env.SPATIAL_TRACKER_DATA_DIR ? path.resolve(process.env.SPATIAL_TRACKER_DATA_DIR) : path.join(os.homedir(), ".spatial-tracker");
  return path.join(base, "datasets");
}

/** <app>/.local-data/tracker-footage -> <vault>/projects/<projectId>. Files stay in the vault, so git clean can't touch them. */
export function linkFootage(appRoot, projectId) {
  const target = path.join(vaultDir(), "projects", projectId);
  const link = path.join(appRoot, ".local-data", "tracker-footage");
  fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(path.dirname(link), { recursive: true });
  const cur = fs.lstatSync(link, { throwIfNoEntry: false });
  if (!cur) fs.symlinkSync(target, link, "dir");
  else if (!cur.isSymbolicLink()) throw new Error(`${link} exists and isn't a link; move it aside first`);
  return { link, target: fs.readlinkSync(link) };
}

async function main() {
  const o = parse(process.argv.slice(2));
  const spec = JSON.parse(fs.readFileSync(o.file, "utf8"));
  if (!spec.projectId || !spec.surface || !Array.isArray(spec.studies)) {
    throw new Error(`${o.file} needs projectId, surface and studies[]`);
  }
  const res = await fetch(`${o.hub}/api/studies?projectId=${spec.projectId}&surface=${spec.surface}`).catch(() => null);
  if (!res || !res.ok) {
    throw new Error(`The hub at ${o.hub} doesn't serve QA studies (HTTP ${res?.status ?? "unreachable"}). Start or restart it (spatial-tracker: make).`);
  }
  const existing = new Set(((await res.json()).studies || []).map((s) => s.id));
  for (const s of spec.studies) {
    const page = `${o.hub}/api/studies/${spec.projectId}/${spec.surface}/${s.id}/`;
    if (existing.has(s.id)) {
      if (o.dryRun) {
        console.log(`= ${s.id} exists (would update its definition if it changed): ${page}`);
        continue;
      }
      // Keep the hub's study in line with this file: question, scorer, labels, approaches, notes.
      const upd = await fetch(`${o.hub}/api/studies/${spec.projectId}/${spec.surface}/${s.id}/definition`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...s, by: path.relative(o.appRoot, o.file) }),
      });
      const out = await upd.json().catch(() => ({}));
      if (!upd.ok || !out.ok) throw new Error(`Updating ${s.id} failed: ${out.error || `HTTP ${upd.status}`}`);
      const what = [out.changed?.length ? `updated ${out.changed.join(", ")}` : null, out.notesAdded ? `${out.notesAdded} note(s) added` : null].filter(Boolean);
      console.log(`${what.length ? "~" : "="} ${s.id} ${what.join("; ") || "up to date"}: ${page}`);
      continue;
    }
    if (o.dryRun) {
      console.log(`+ would create ${s.id}: ${s.question}`);
      continue;
    }
    const { notes = [], ...body } = s;
    const created = await fetch(`${o.hub}/api/studies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: spec.projectId, surface: spec.surface, ...body, by: path.relative(o.appRoot, o.file) }),
    });
    const out = await created.json().catch(() => ({}));
    if (!created.ok || !out.ok) throw new Error(`Creating ${s.id} failed: ${out.error || `HTTP ${created.status}`}`);
    for (const text of notes) {
      await fetch(`${o.hub}/api/studies/${spec.projectId}/${spec.surface}/${s.id}/log`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "note", text, by: path.relative(o.appRoot, o.file) }),
      });
    }
    console.log(`+ ${s.id} created: ${page}`);
  }
  if (!o.dryRun) {
    const { link, target } = linkFootage(o.appRoot, spec.projectId);
    console.log(`\nFootage tree: ${path.relative(o.appRoot, link)} -> ${target}`);
  }
  console.log(`All ${spec.projectId}/${spec.surface} studies: ${o.hub}/api/studies/${spec.projectId}/${spec.surface}/`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`[qa-studies] ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}
