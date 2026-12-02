/**
 * Study scorers (docs/QA_STUDIES.md). A study names its scorer in study.json (`scorer`), default
 * `gesture-events`. Each scorer exports:
 *   score({traceRows, eventsJson, timelineJson, ...}) -> { scorer, scorerVersion, labelMode, composite, grade, metrics, eval? }
 *   pool(results)                                     -> pooled metrics for goal-evaluator
 *   toWorkstation(result, traceRows, {eventsJson})    -> { lanes[], ticks[], curves[], rows[] }
 */
import * as gestureEvents from "./gesture-events.mjs";

const SCORERS = new Map([[gestureEvents.id, gestureEvents]]);

export function getScorer(name) {
  const key = String(name || gestureEvents.id);
  const s = SCORERS.get(key);
  if (!s) throw new Error(`Unknown study scorer '${key}' (have: ${[...SCORERS.keys()].join(", ")})`);
  return s;
}

export function listScorers() {
  return [...SCORERS.keys()];
}

export function registerScorer(mod) {
  if (!mod?.id || typeof mod.score !== "function" || typeof mod.toWorkstation !== "function") {
    throw new Error("A scorer exports id, score(), pool() and toWorkstation()");
  }
  SCORERS.set(mod.id, mod);
}
