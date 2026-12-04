/**
 * What counts as a win, as a gate the experiment runner can apply (service/datasets/win.py is the home of the
 * definition; docs/QA_STUDIES.md › What counts as a win). A study's win lists targets (must get better by an
 * amount) and guards (must not get worse beyond an allowance); every target is a guard too. Amounts given in
 * percent are of the baseline's value on the half being judged.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CATALOG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "scorers", "metrics");

/** The scorer's plain-language metric catalog (scripts/lib/scorers/metrics/<scorer>.json), or null. */
export function loadCatalog(scorerId) {
  try {
    return JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, `${scorerId || "gesture-events"}.json`), "utf8"));
  } catch {
    return null;
  }
}

const better = (catalog, m) => catalog?.metrics?.[m]?.better || "lower";
const needs = (catalog, m) => catalog?.metrics?.[m]?.needs || [];

function amount(base, abs, pct, floor = 0) {
  if (abs !== undefined && abs !== null) return Number(abs);
  if (pct === undefined || pct === null) return 0;
  return Math.max(Number(floor || 0), Math.abs(Number(base ?? 0)) * (Number(pct) / 100));
}

/**
 * The gate for study-experiment (exact-experiment.mjs judge): targets in order, and a goal built from the
 * baseline's pooled metrics on the half being judged (so percent amounts resolve against that half).
 */
export function gateFromWin(win, catalog) {
  const targets = (win?.targets || []).map((t) => t.metric);
  if (!targets.length) throw new Error("The study's win has no targets.");
  const items = [...(win.targets || []), ...(win.guards || [])];
  return {
    targets,
    goal: (base) => ({
      hypothesisMetrics: Object.fromEntries(
        (win.targets || []).map((t) => [
          t.metric,
          { direction: better(catalog, t.metric), minGain: amount(base?.[t.metric], t.minGain, t.minGainPct, t.minGainFloor), requiresCoverage: needs(catalog, t.metric) },
        ]),
      ),
      hardChecks: items.map((it) => ({
        id: it.metric,
        metric: it.metric,
        op: better(catalog, it.metric) === "higher" ? ">=" : "<=",
        minRegressionMargin: amount(base?.[it.metric], it.margin, it.marginPct),
        // An absolute bound (`limit`): if the defaults are within it, the change must stay within it too.
        ...(it.limit !== undefined && it.limit !== null ? { target: Number(it.limit) } : {}),
      })),
    }),
  };
}
