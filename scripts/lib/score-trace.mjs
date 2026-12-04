#!/usr/bin/env node
/**
 * Thin CLI wrapper around the single canonical JS scorer (`in-out-matcher.mjs`, SCORER_VERSION = "2.0.0").
 *
 * Called by Python `service/datasets/evaluator.py` so there is strictly ONE scoring implementation
 * across the entire codebase (zero Python-vs-JS drift!).
 */
import fs from "node:fs";
import path from "node:path";
import { evaluateDatasetTraceCanonical, SCORER_VERSION } from "./in-out-matcher.mjs";
import { getScorer } from "./scorers/index.mjs";
import { scoreJudged } from "./usable.mjs";

function parseTraceText(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.trace)) return parsed.trace;
    if (parsed && Array.isArray(parsed.rows)) return parsed.rows;
    if (parsed && typeof parsed === "object") return [parsed];
  } catch {
    // Fall back to NDJSON / JSONL
  }
  const rows = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try {
      const obj = JSON.parse(s);
      if (obj && typeof obj === "object") rows.push(obj);
    } catch {
      // Skip malformed line
    }
  }
  return rows;
}

function main() {
  const args = process.argv.slice(2);
  let timelinePath = null;
  let eventsPath = null;
  let tracePath = null;
  let sourceLabel = "external-eval";
  let modelsUsed = {};
  let notes = "";
  let runId = null;
  let scorerName = null;
  let mirror = 1;
  let options = {};

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--timeline" && args[i + 1]) timelinePath = path.resolve(args[++i]);
    else if (a === "--events" && args[i + 1]) eventsPath = path.resolve(args[++i]);
    else if (a === "--trace" && args[i + 1]) tracePath = path.resolve(args[++i]);
    else if (a === "--source" && args[i + 1]) sourceLabel = args[++i];
    else if (a === "--models-json" && args[i + 1]) {
      try {
        modelsUsed = JSON.parse(args[++i]);
      } catch {
        modelsUsed = {};
      }
    } else if (a === "--notes" && args[i + 1]) notes = args[++i];
    else if (a === "--run-id" && args[i + 1]) runId = args[++i];
    else if (a === "--scorer" && args[i + 1]) scorerName = args[++i];
    else if (a === "--mirror" && args[i + 1]) mirror = Number(args[++i]) === 0 ? 0 : 1;
    else if (a === "--options-json" && args[i + 1]) {
      try {
        options = JSON.parse(args[++i]) || {};
      } catch {
        options = {};
      }
    }
    else if (a === "--version") {
      console.log(SCORER_VERSION);
      return;
    }
  }

  const eventsJson = eventsPath && fs.existsSync(eventsPath)
    ? JSON.parse(fs.readFileSync(eventsPath, "utf8"))
    : null;
  // Human-confirmed events win over a timeline (Forge drafts timeline.json from a model oracle).
  const timelineJson = !eventsJson && timelinePath && fs.existsSync(timelinePath)
    ? JSON.parse(fs.readFileSync(timelinePath, "utf8"))
    : null;

  let traceText = "";
  if (tracePath && fs.existsSync(tracePath)) {
    traceText = fs.readFileSync(tracePath, "utf8");
  } else if (!process.stdin.isTTY) {
    traceText = fs.readFileSync(0, "utf8");
  }
  const traceRows = parseTraceText(traceText);

  // Study runs (docs/QA_STUDIES.md): the study's scorer, plus what the review workstation draws.
  if (scorerName) {
    const scorer = getScorer(scorerName);
    const result = scoreJudged(scorer, { traceRows, eventsJson, timelineJson, sourceLabel, modelsUsed, runId, mirror, options });
    const workstation = scorer.toWorkstation(result, traceRows, { eventsJson, options });
    process.stdout.write(JSON.stringify({ ...result, workstation }));
    return;
  }

  const evalDoc = evaluateDatasetTraceCanonical({
    traceRows,
    timelineJson,
    eventsJson,
    sourceLabel,
    modelsUsed,
    notes,
    runId,
  });
  process.stdout.write(JSON.stringify(evalDoc));
}

main();
