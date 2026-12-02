/**
 * What offline replay asks the hub to run per frame (POST /api/infer): tasks, engines, params.
 *
 * Tasks follow the project, not a fixed list: an explicit `replay.tasks` (goal or study) wins;
 * otherwise full-stack replay runs hands plus every category the recipe names a model for
 * (telescope: face, depth, subjects; a hands+depth app: depth only). `--full-stack` with no recipe
 * keeps the historical four-task default. Without full-stack, hands only.
 */
export const REPLAY_TASKS = ["hands", "face", "depth", "subjects"];
const DEFAULT_ENGINES = {
  face: "backend:apple-vision-face",
  depth: "backend:da2-coreml",
  subjects: "backend:botsort",
};

export function replayTasksFor({ fullStack = false, recipe = null, tasks = null } = {}) {
  if (Array.isArray(tasks) && tasks.length) {
    const unknown = tasks.filter((t) => !REPLAY_TASKS.includes(t));
    if (unknown.length) throw new Error(`Offline replay can't run ${unknown.join(", ")} (it supports ${REPLAY_TASKS.join(", ")}); use sim-live for those.`);
    return ["hands", ...REPLAY_TASKS.filter((t) => t !== "hands" && tasks.includes(t))];
  }
  if (!fullStack) return ["hands"];
  const named = recipe?.modelOverrides && typeof recipe.modelOverrides === "object" ? recipe.modelOverrides : null;
  if (!named || !Object.keys(named).length) return [...REPLAY_TASKS];
  return ["hands", ...REPLAY_TASKS.filter((t) => t !== "hands" && named[t])];
}

/**
 * The hub runs backend models only. A browser model (the Gym's default `browser:mediapipe-hands`)
 * replays as its backend build of the same model: a stand-in, so a replay of browser-model footage is
 * only trusted once it agrees with the as-recorded / sim-live runs on gold (docs/QA_STUDIES.md §13).
 */
export function replayEngine(engineId) {
  const id = String(engineId || "");
  return id.startsWith("browser:") ? { engine: `backend:${id.slice("browser:".length)}`, standIn: true } : { engine: id, standIn: false };
}

export function buildInferSpec(engineId, fullStack = false, recipe = null, tasks = null) {
  engineId = replayEngine(engineId).engine;
  const recEngines = Object.fromEntries(Object.entries(recipe?.modelOverrides || {}).map(([k, v]) => [k, replayEngine(v).engine]));
  const recParams = recipe?.modelParamOverrides || {};
  const want = replayTasksFor({ fullStack, recipe, tasks });
  if (want.length === 1) {
    const modelParams = {};
    if (recParams[engineId]) modelParams[engineId] = recParams[engineId];
    if (recParams.hands) modelParams.hands = recParams.hands;
    return { tasks: ["hands"], engines: { hands: engineId }, modelParams };
  }
  const engines = { hands: engineId };
  for (const t of want) if (t !== "hands") engines[t] = recEngines[t] || DEFAULT_ENGINES[t];
  const modelParams = {
    ...(want.includes("subjects") ? { subjects: { operatorLockMode: "auto-active", maxSubjects: 4 } } : {}),
    ...recParams,
  };
  return { tasks: want, engines, modelParams };
}
