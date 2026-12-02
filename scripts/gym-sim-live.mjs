#!/usr/bin/env node
/**
 * Play a Gym study clip through the Studio Gym as if live, and wait for the run it stores.
 * docs/QA_STUDIES.md › §13. The Gym's browser models run exactly as they do live (offline replay
 * through the hub can only stand in for them), so this is the Gym's "as if live" and the check that
 * a replay agrees with what the Gym really does.
 *
 *   node scripts/gym-sim-live.mjs --clip <id> [--run-id sim-live-defaults] [--label "..."]
 *        [--studio http://127.0.0.1:8770/studio/] [--no-open] [--timeout 600]
 *
 * --studio: a Studio build to drive, e.g. a worktree's `npm run studio` (http://localhost:5173/) to run
 * a code candidate on the same footage. The run is stored on the clip and graded once its gold locks.
 */
import { spawn } from "node:child_process";

function parse(argv) {
  const hub = (process.env.SPATIAL_TRACKER_URL || "http://127.0.0.1:8770").replace(/\/+$/, "");
  const o = { hub, studio: `${hub}/studio/`, runId: "sim-live-defaults", open: true, timeoutSec: 600, label: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--clip") o.clip = next();
    else if (a === "--run-id") o.runId = next().toLowerCase();
    else if (a === "--label") o.label = next();
    else if (a === "--studio") o.studio = next();
    else if (a === "--tracker-url") o.hub = next().replace(/\/+$/, "");
    else if (a === "--no-open") o.open = false;
    else if (a === "--timeout") o.timeoutSec = Number(next());
    else throw new Error(`Unknown argument ${a}`);
  }
  if (!o.clip) throw new Error("--clip <dataset id> is required");
  if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(o.runId)) throw new Error("--run-id: lowercase letters, digits, '.', '_' or '-'");
  return o;
}

async function runs(o) {
  const res = await fetch(`${o.hub}/api/datasets/${encodeURIComponent(o.clip)}/runs`).catch(() => null);
  const body = res ? await res.json().catch(() => ({})) : {};
  return body.runs || [];
}

async function main() {
  const o = parse(process.argv.slice(2));
  const before = (await runs(o)).find((r) => r.id === o.runId);
  const q = new URLSearchParams({ tab: "gym", simDataset: o.clip, simRun: o.runId, ...(o.label ? { simLabel: o.label } : {}) });
  const url = `${o.studio}${o.studio.includes("?") ? "&" : "?"}${q}`;
  console.log(`Sim-live: ${url}`);
  if (o.open) {
    const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
    spawn(opener, [url], { stdio: "ignore", detached: true }).unref();
  } else {
    console.log("Open that URL in Chrome (camera permission isn't needed; the clip is the source).");
  }
  const deadline = Date.now() + o.timeoutSec * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    const run = (await runs(o)).find((r) => r.id === o.runId);
    if (run && (!before || run.createdAt !== before.createdAt)) {
      const s = run.score;
      console.log(`Stored run ${o.runId} on ${o.clip}${s ? `: ${s.grade ?? "—"} (${s.composite ?? "—"})` : " (graded once the clip's gold is locked)"}.`);
      return;
    }
  }
  throw new Error(`No run ${o.runId} after ${o.timeoutSec} s. Is the Studio tab open and the hub reachable from it?`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
