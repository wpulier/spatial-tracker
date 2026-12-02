/**
 * Sim-live contract (docs/QA_STUDIES.md): an app declares, in its goal file, how to drive one study
 * clip through the app itself "as if live" and store the result as a run:
 *
 *   "simLive": { "command": ["node", "scripts/sim-footage.mjs", "--dataset", "{clipId}",
 *                "--recipe", "{recipePath}", "--study-run", "{clipId}", "--run-id", "{runId}"],
 *                "cwd": ".." }            // relative to the goal file; default: the goal file's parent
 *
 * Placeholders: {clipId} {recipePath} {runId} {study}. The command runs without a shell, so values
 * are passed as single arguments, and each is validated before substitution.
 */
import path from "node:path";

const SLUG = /^[a-z0-9][a-z0-9._-]{0,95}$/i;

export function simLiveInvocation(goal, goalDir, vars) {
  const spec = goal?.simLive;
  if (!spec || !Array.isArray(spec.command) || spec.command.length === 0) return null;
  const { clipId, runId, recipePath, study } = vars;
  if (!SLUG.test(String(clipId || ""))) throw new Error(`simLive: bad clip id ${JSON.stringify(clipId)}`);
  if (!SLUG.test(String(runId || ""))) throw new Error(`simLive: bad run id ${JSON.stringify(runId)}`);
  if (recipePath && !path.isAbsolute(recipePath)) throw new Error("simLive: recipePath must be absolute");
  if (study && !/^[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9-]+$/.test(study)) throw new Error(`simLive: bad study ${JSON.stringify(study)}`);
  const values = { "{clipId}": clipId, "{runId}": runId, "{recipePath}": recipePath || "", "{study}": study || "" };
  const argv = spec.command.map((a) => String(a).replace(/\{clipId\}|\{runId\}|\{recipePath\}|\{study\}/g, (m) => values[m]));
  return { command: argv[0], args: argv.slice(1), cwd: path.resolve(goalDir, spec.cwd || "..") };
}
