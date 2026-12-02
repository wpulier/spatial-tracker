import assert from "node:assert/strict";
import test from "node:test";
import { buildInferSpec } from "./infer-spec.mjs";

const telescope = {
  modelOverrides: { hands: "backend:mediapipe-hands", face: "backend:apple-vision-face", depth: "backend:da2-coreml", subjects: "backend:botsort" },
};

test("hands only unless full-stack is asked for", () => {
  assert.deepEqual(buildInferSpec("backend:mediapipe-hands", false, telescope).tasks, ["hands"]);
});

test("telescope's full-stack request is unchanged (same tasks, engines and params, so its cache still hits)", () => {
  const spec = buildInferSpec("backend:mediapipe-hands", true, telescope);
  assert.deepEqual(spec.tasks, ["hands", "face", "depth", "subjects"]);
  assert.deepEqual(Object.keys(spec.engines), ["hands", "face", "depth", "subjects"]);
  assert.deepEqual(spec.modelParams.subjects, { operatorLockMode: "auto-active", maxSubjects: 4 });
});

test("a hands + depth app replays only hands and depth", () => {
  const spec = buildInferSpec("browser-free", true, { modelOverrides: { hands: "backend:mediapipe-hands", depth: "backend:da2-coreml" } });
  assert.deepEqual(spec.tasks, ["hands", "depth"]);
  assert.equal(spec.modelParams.subjects, undefined);
});

test("explicit replay.tasks win, and tasks replay can't run are refused", () => {
  assert.deepEqual(buildInferSpec("h", true, telescope, ["face"]).tasks, ["hands", "face"]);
  assert.throws(() => buildInferSpec("h", true, telescope, ["pose"]), /sim-live/);
});

test("browser models replay as their backend build, marked as a stand-in", async () => {
  const { replayEngine } = await import("./infer-spec.mjs");
  assert.deepEqual(replayEngine("browser:mediapipe-hands"), { engine: "backend:mediapipe-hands", standIn: true });
  assert.deepEqual(replayEngine("backend:apple-vision-hands"), { engine: "backend:apple-vision-hands", standIn: false });
  assert.deepEqual(buildInferSpec("browser:mediapipe-hands", false).engines, { hands: "backend:mediapipe-hands" });
});
