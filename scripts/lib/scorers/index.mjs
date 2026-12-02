/**
 * Study scorers (docs/QA_STUDIES.md). A study names its scorer in study.json (`scorer`), default
 * `gesture-events`. Each scorer exports:
 *   score({traceRows, eventsJson, timelineJson, ...}) -> { scorer, scorerVersion, labelMode, composite, grade, metrics, eval? }
 *   pool(results)                                     -> pooled metrics for goal-evaluator
 *   toWorkstation(result, traceRows, {eventsJson})    -> { lanes[], ticks[], curves[], rows[] }
 */
import * as aimHand from "./aim-hand.mjs";
import * as drag from "./drag.mjs";
import * as gestureEvents from "./gesture-events.mjs";
import * as holdStability from "./hold-stability.mjs";
import * as readout from "./readout.mjs";

const SCORERS = new Map([gestureEvents, holdStability, aimHand, readout, drag].map((m) => [m.id, m]));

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
