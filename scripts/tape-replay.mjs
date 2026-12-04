#!/usr/bin/env node
/**
 * Exact replay of what the gesture engine was given live (docs/REPLAY_FIDELITY.md).
 *
 *   node scripts/tape-replay.mjs check --clip <id> [--run as-recorded] [--write] [--root <checkout>]
 *        replays the run's engine tape and compares every trace row with the one recorded live, byte for
 *        byte. --write stores the verdict as runs/<run>/parity.json. Exit 1 unless exact.
 *
 *   node scripts/tape-replay.mjs run --clip <id> [--from as-recorded] --changes '[{"path":"calibrationOverrides.pinchThreshold","value":0.065}]'
 *        [--run-id <id>] [--label "..."] [--post] [--out trace.jsonl] [--root <checkout>]
 *        the same hand data with settings changed, as the app would have behaved live. --post stores it on
 *        the clip as a "tape-replay" run (fidelity exact) through the hub, which grades it like any run.
 *
 * --root runs another checkout's engine (e.g. a worktree with a code change) on the same tape.
 */
import fs from "node:fs";
import path from "node:path";
import { checkParity, readTapeText, readTraceRows, replayTapeTrace, runFiles } from "./lib/tape-replay.mjs";
import { resolveDatasetRef } from "./lib/vault-resolver.mjs";

function parse(argv) {
  const o = { cmd: argv[0], run: "as-recorded", from: "as-recorded", write: false, post: false, hub: (process.env.SPATIAL_TRACKER_URL || "http://127.0.0.1:8770").replace(/\/+$/, "") };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--clip") o.clip = next();
    else if (a === "--run") o.run = next();
    else if (a === "--from") o.from = next();
    else if (a === "--changes") o.changes = JSON.parse(next());
    else if (a === "--run-id") o.runId = next();
    else if (a === "--label") o.label = next();
    else if (a === "--out") o.out = path.resolve(next());
    else if (a === "--root") o.root = path.resolve(next());
    else if (a === "--write") o.write = true;
    else if (a === "--post") o.post = true;
    else if (a === "--tracker-url") o.hub = next().replace(/\/+$/, "");
    else throw new Error(`Unknown argument ${a}`);
  }
  if (!["check", "run"].includes(o.cmd)) {
    console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 16).join("\n"));
    process.exit(o.cmd ? 1 : 0);
  }
  if (!o.clip) throw new Error("--clip <dataset id> is required");
  return o;
}

function load(clipDir, runId) {
  const f = runFiles(clipDir, runId);
  if (!f.tape) throw new Error(`Run ${runId} has no engine tape (recorded before tapes existed, or by a recorder without one). Sim-live the clip to make one.`);
  if (!f.trace) throw new Error(`Run ${runId} has no trace`);
  return { ...f, tapeText: readTapeText(f.tape), rows: readTraceRows(f.trace) };
}

async function check(o, clipDir) {
  const f = load(clipDir, o.run);
  const p = await checkParity({ tapeText: f.tapeText, rows: f.rows, root: o.root });
  const doc = { ...p, run: o.run, checkedAt: new Date().toISOString(), engineRoot: o.root || null };
  if (o.write) fs.writeFileSync(path.join(f.runDir, "parity.json"), JSON.stringify(doc, null, 2) + "\n");
  if (p.status === "exact") {
    console.log(`${o.run}: EXACT. ${p.rowsIdentical}/${p.rowsFromEngine} trace rows byte-identical, ${p.updates} engine updates, 0 output mismatches.`);
  } else {
    console.log(`${o.run}: ${p.status.toUpperCase()}. ${p.rowsIdentical}/${p.rowsFromEngine} rows identical; ${p.outputMismatches} of ${p.updates} engine outputs differ (first at tape line ${p.firstOutputMismatch}); ${p.rowsMissingFromTape} rows point past the tape.`);
    if (p.firstDiff) console.log(`  first difference: row ${p.firstDiff.row} (seq ${p.firstDiff.seq}, ${p.firstDiff.videoTimeSec} s) ${p.firstDiff.field}: live ${JSON.stringify(p.firstDiff.live)} · replay ${JSON.stringify(p.firstDiff.replay)}`);
  }
  if (p.rowsWithoutEngine) console.log(`  ${p.rowsWithoutEngine} rows came from frames no engine update produced (kept as recorded).`);
  process.exitCode = p.status === "exact" ? 0 : 1;
}

async function run(o, clipDir) {
  if (!Array.isArray(o.changes)) throw new Error("--changes '[{\"path\":...,\"value\":...}]' is required");
  const f = load(clipDir, o.from);
  const r = await replayTapeTrace({ tapeText: f.tapeText, rows: f.rows, changes: o.changes, root: o.root });
  const text = r.rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  const what = o.changes.map((c) => `${c.path}=${JSON.stringify(c.value)}`).join(", ");
  console.log(`Replayed ${f.run.id}'s tape with ${what}: ${r.changedUpdates} of ${r.updates} engine outputs changed${r.changedUpdates === 0 ? " (NO EFFECT on this clip)" : ""}.`);
  if (o.out) {
    fs.writeFileSync(o.out, text);
    console.log(`Wrote ${o.out}`);
  }
  if (o.post) {
    const runId = o.runId || `tape-${o.changes.map((c) => `${c.path.split(".").pop()}-${c.value}`).join("-")}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 80);
    const form = new FormData();
    const spec = {
      runId,
      kind: "tape-replay",
      label: o.label || what,
      approach: "engine-tape replay",
      fidelity: "exact",
      from: f.run.id,
      config: { changes: o.changes, recipe: f.run.config?.recipe ?? null, models: f.run.config?.models ?? null, noEffect: r.changedUpdates === 0 },
    };
    form.append("run", new Blob([JSON.stringify(spec)], { type: "application/json" }), "run.json");
    form.append("trace", new Blob([text], { type: "application/x-ndjson" }), "trace.jsonl");
    const res = await fetch(`${o.hub}/api/datasets/${encodeURIComponent(o.clip)}/runs`, { method: "POST", body: form }).then((x) => x.json());
    if (!res?.ok) throw new Error(res?.error || "the hub refused the run");
    console.log(`Stored run ${runId} on ${o.clip} (${res.scoring}).`);
  }
  return r;
}

const o = parse(process.argv.slice(2));
const clipDir = resolveDatasetRef(o.clip).dir;
(o.cmd === "check" ? check(o, clipDir) : run(o, clipDir)).catch((err) => {
  console.error(err.message);
  process.exit(1);
});
