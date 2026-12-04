#!/usr/bin/env node
/**
 * Score one clip's runs against a benchmark: the approved gold, or a HYPOTHETICAL one (a draft nobody has
 * approved yet, or expectations you write by hand). Prints the numbers (and, for the readout scorer,
 * suggested limits) and writes the review workstation as HTML. docs/QA_STUDIES.md › "Readouts" and
 * "Hypothetical benchmarks".
 *
 *   node scripts/score-clip.mjs --clip <id> [--run as-recorded[,replay-x,...]] [--scorer readout]
 *        [--benchmark gold | draft | <windows.json>] [--options '{"expect":{...}}'] [--html report.html] [--json]
 *   node scripts/score-clip.mjs --trace <trace.jsonl> --benchmark <windows.json> --scorer readout   (no vault clip)
 *
 * --benchmark gold   the clip's labels, only once a person has locked them (the default)
 * --benchmark draft  the clip's current events.json even if nobody approved it: hypothetical
 * --benchmark <file> {windows:[{kind,startSec,endSec}]} or a bare array: hypothetical
 *
 * Hypothetical results are for tuning and are never written into the vault: they don't count toward a
 * study's arena or any promotion, and a person approving the same benchmark shouldn't look at them first
 * (the labelling page never shows them).
 */
import fs from "node:fs";
import path from "node:path";
import { renderReviewWorkstation } from "./lib/review-workstation.mjs";
import { getScorer } from "./lib/scorers/index.mjs";
import { tuningLines } from "./lib/scorers/readout.mjs";
import { computeClipStatus, resolveDatasetRef } from "./lib/vault-resolver.mjs";
import { scoreJudged } from "./lib/usable.mjs";

function parse(argv) {
  const o = { runs: ["as-recorded"], benchmark: "gold", options: {}, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--clip") o.clip = next();
    else if (a === "--run") o.runs = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--trace") o.trace = path.resolve(next());
    else if (a === "--scorer") o.scorer = next();
    else if (a === "--benchmark") o.benchmark = next();
    else if (a === "--options") o.options = JSON.parse(next());
    else if (a === "--html") o.html = path.resolve(next());
    else if (a === "--json") o.json = true;
    else if (a === "--vault") o.vault = next();
    else if (a === "--help" || a === "-h") {
      console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 21).join("\n"));
      process.exit(0);
    } else throw new Error(`Unknown argument ${a}`);
  }
  if (!o.clip && !o.trace) throw new Error("--clip <id> (or --trace <file>) is required");
  return o;
}

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

function parseTrace(file) {
  const text = fs.readFileSync(file, "utf8").trim();
  if (text.startsWith("[")) return JSON.parse(text);
  return text
    .split(/\r?\n/)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((r) => r && typeof r === "object");
}

function loadBenchmark(o, clipDir, status) {
  if (o.benchmark === "gold") {
    if (!clipDir) throw new Error("--benchmark gold needs --clip");
    if (!status?.labelsLocked) {
      throw new Error(
        `${path.basename(clipDir)} has no approved benchmark yet (${status?.status}). Use --benchmark draft for a hypothetical one, or approve it on the labelling page.`,
      );
    }
    return { doc: readJson(path.join(clipDir, "events.json")), status: "approved", source: "events.json (locked by a person)" };
  }
  if (o.benchmark === "draft") {
    if (!clipDir) throw new Error("--benchmark draft needs --clip");
    const doc = readJson(path.join(clipDir, "events.json"));
    if (!doc?.windows?.length) throw new Error("This clip has no drafted windows (scripts/draft-gold.mjs save)");
    return { doc, status: status?.labelsLocked ? "approved" : "hypothetical", source: status?.labelsLocked ? "events.json (locked)" : "events.json draft (not approved)" };
  }
  const raw = readJson(path.resolve(o.benchmark));
  if (!raw) throw new Error(`Can't read benchmark file ${o.benchmark}`);
  return { doc: Array.isArray(raw) ? { windows: raw } : raw, status: "hypothetical", source: path.basename(o.benchmark) };
}

function runTrace(clipDir, runId) {
  const runDir = path.join(clipDir, "runs", runId);
  const run = readJson(path.join(runDir, "run.json"));
  if (!run) throw new Error(`No run '${runId}' on ${path.basename(clipDir)} (have: ${fs.existsSync(path.join(clipDir, "runs")) ? fs.readdirSync(path.join(clipDir, "runs")).join(", ") : "none"})`);
  const tracePath = path.resolve(runDir, run.trace || "trace.jsonl");
  if (!tracePath.startsWith(path.resolve(clipDir))) throw new Error(`Run ${runId}'s trace points outside its clip`);
  const overlay = run.kind === "as-recorded"
    ? ["screen_playback.mp4", "screen.mp4", "screen.webm", "overlay_playback.mp4", "overlay.mp4", "overlay.webm"].map((n) => path.join(clipDir, n)).find((p) => fs.existsSync(p))
    : run.overlay
      ? path.join(runDir, run.overlay)
      : null;
  return { run, rows: parseTrace(tracePath), overlay };
}

function rel(from, file) {
  return file ? path.relative(from, file).split(path.sep).join("/") : null;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

async function main() {
  const o = parse(process.argv.slice(2));
  let clipDir = null;
  let status = null;
  let study = null;
  if (o.clip) {
    const ref = resolveDatasetRef(o.clip, o.vault ? { vaultDir: o.vault } : {});
    clipDir = ref.dir;
    status = computeClipStatus(ref);
    if (path.basename(path.dirname(clipDir)) === "footage") study = readJson(path.join(clipDir, "..", "..", "study.json"));
  }
  const scorerId = o.scorer || study?.scorer || "gesture-events";
  const scorer = getScorer(scorerId);
  const options = { ...(study?.scorerOptions || {}), ...o.options };
  const bench = loadBenchmark(o, clipDir, status);
  const runs = o.trace
    ? [{ run: { id: path.basename(o.trace), label: path.basename(o.trace), kind: "trace" }, rows: parseTrace(o.trace), overlay: null }]
    : o.runs.map((r) => runTrace(clipDir, r));

  const results = runs.map(({ run, rows, overlay }) => {
    const result = scoreJudged(scorer, { traceRows: rows, eventsJson: bench.doc, options, mirror: 1 });
    const ws = scorer.toWorkstation(result, rows, { eventsJson: bench.doc, options });
    return { run, overlay, result: { ...result, benchmark: { status: bench.status, source: bench.source } }, ws };
  });

  const banner = bench.status === "hypothetical"
    ? `HYPOTHETICAL benchmark (${bench.source}): not approved by a person. For tuning only; never counts toward the arena or a promotion.`
    : `Approved benchmark (${bench.source}).`;
  if (o.json) {
    process.stdout.write(JSON.stringify(results.map((r) => ({ runId: r.run.id, ...r.result })), null, 2) + "\n");
  } else {
    console.log(`${o.clip || o.trace} · scorer ${scorerId} · ${banner}`);
    for (const { run, result } of results) {
      const m = result.metrics || {};
      const head = Object.entries(m)
        .filter(([, v]) => typeof v !== "object")
        .map(([k, v]) => `${k} ${v}`)
        .join(" · ");
      console.log(`\n${run.label || run.id}: ${result.grade ?? "—"} (${result.composite ?? "—"}) · ${head}`);
      if (result.note) console.log(`  ${result.note}`);
      if (scorerId === "readout") for (const line of tuningLines(result)) console.log(`  ${line}`);
    }
  }

  if (o.html) {
    const outDir = path.dirname(o.html);
    fs.mkdirSync(outDir, { recursive: true });
    const original = clipDir
      ? ["playback.mp4", "raw.mp4", "raw.webm", "raw.mov", "raw.mkv"].map((n) => path.join(clipDir, n)).find((p) => fs.existsSync(p))
      : null;
    const windows = (bench.doc?.windows || []).filter((w) => typeof w?.startSec === "number");
    const duration = Number(readJson(path.join(clipDir || ".", "manifest.json"))?.durationSec || 0) || Math.max(1, ...windows.map((w) => w.endSec + 1));
    const ranked = [...results].sort((a, b) => (b.result.composite ?? -1) - (a.result.composite ?? -1));
    const data = {
      name: `${o.clip || path.basename(o.trace)} · ${scorerId}`,
      subtitle: banner,
      generatedAt: new Date().toISOString(),
      topK: ranked.length,
      goldLabel: bench.status === "hypothetical" ? "HYPOTHETICAL benchmark (not approved)" : "GOLD (confirmed by a person)",
      overlayLabel: "Run recording",
      leaderboardNote: `${ranked.length} run(s) on this clip · ${bench.status} benchmark`,
      emptyLeaderboardNote: "No runs scored.",
      leaderboard: ranked.map((r, i) => ({
        rank: i + 1,
        modelId: r.run.label || r.run.id,
        recipeSummary: `${r.run.kind} · ${r.run.id}`,
        grade: r.result.grade,
        meanCompositeScore: r.result.composite,
        minCompositeScore: r.result.composite,
      })),
      scenarios: [
        {
          id: o.clip || "trace",
          label: o.clip || path.basename(o.trace),
          durationSec: duration,
          originalVideoRel: rel(outDir, original),
          gold: { locked: true, ...(bench.status === "hypothetical" ? { noteHtml: `<b>${esc(banner)}</b>` } : {}) },
          idealSegments: windows.map((w) => ({ state: String(w.kind), idealInSec: w.startSec, idealOutSec: w.endSec })),
          runs: ranked.map((r, i) => ({
            rank: i + 1,
            modelId: r.run.label || r.run.id,
            recipeSummary: `${r.run.kind} · ${r.run.id}`,
            grade: r.result.grade,
            compositeScore: r.result.composite,
            videoRel: rel(outDir, r.overlay),
            actualSegments: (r.ws.lanes?.[0]?.segments || []).map((x) => ({ state: x.kind, actualInSec: x.start, actualOutSec: x.end })),
            inOutRows: (r.ws.rows || []).map((row) => ({ ...row, state: row.kind, isActiveEvent: true, iouOverlap: null, flickerCount: null })),
            spuriousSegments: [],
            selectEvents: [],
            ticks: r.ws.ticks || [],
            curves: r.ws.curves || [],
            feel: null,
          })),
        },
      ],
    };
    const tuning = scorerId === "readout" ? results.flatMap((r) => [`${r.run.label || r.run.id}:`, ...tuningLines(r.result)]) : [];
    const hypothetical = bench.status === "hypothetical";
    const header =
      `<div class="page"><header class="hero compact"><h1>${esc(o.clip || path.basename(o.trace))}</h1>` +
      `<p class="next"><span class="state ${hypothetical ? "wait" : "ok"}">${hypothetical ? "Hypothetical benchmark" : "Approved benchmark"}</span>` +
      `<span class="muted">${esc(banner)}</span></p>` +
      (tuning.length ? `<pre class="small muted" style="white-space:pre-wrap;margin:20px 0 0">${esc(tuning.join("\n"))}</pre>` : "") +
      `</header></div>`;
    fs.writeFileSync(o.html, renderReviewWorkstation(data, { headerHtml: header }));
    console.log(`\nWrote ${o.html}`);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
