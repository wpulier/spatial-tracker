import assert from "node:assert/strict";
import test from "node:test";
import { actionRates, clipsForConfig, compareGestureRates, expandExperiment, performedFor } from "./experiment-matrix.mjs";

const defaults = {
  modelOverrides: { hands: "backend:mediapipe-hands" },
  calibrationOverrides: { pinchThreshold: 0.055 },
  actionBindings: { select: { enabled: true, primitiveId: "depth-poke" } },
};
const spec = {
  axes: {
    models: { hands: ["backend:mediapipe-hands", "backend:apple-vision-hands"] },
    settings: { "calibrationOverrides.pinchThreshold": [0.045, 0.055, 0.065] },
    bindings: { select: ["depth-poke", "pinch-down"] },
  },
};

test("one-at-a-time: baseline plus one config per non-default value", () => {
  const configs = expandExperiment(spec, defaults);
  assert.equal(configs[0].id, "baseline");
  assert.equal(configs.length, 1 + 1 + 2 + 1);
  const pinch = configs.find((c) => c.bindingChanges.select === "pinch-down");
  assert.equal(pinch.recipe.actionBindings.select.primitiveId, "pinch-down");
  assert.equal(pinch.recipe.actionBindings.select.enabled, true, "the rest of the binding is kept");
  assert.equal(defaults.actionBindings.select.primitiveId, "depth-poke", "the baseline isn't mutated");
});

test("grid: every combination except the pure baseline; capped by maxConfigs", () => {
  assert.equal(expandExperiment({ ...spec, mode: "grid" }, defaults).length, 1 + (2 * 3 * 2 - 1));
  assert.throws(() => expandExperiment({ ...spec, mode: "grid", maxConfigs: 5 }, defaults), /maxConfigs/);
});

test("which gesture a clip shows: its performed record, else the binding it was recorded with", () => {
  assert.equal(performedFor({ performed: { select: "pinch-down" } }, "select"), "pinch-down");
  assert.equal(performedFor({ capture: { recipe: { actionBindings: { select: { primitiveId: "depth-poke" } } } } }, "select"), "depth-poke");
  assert.equal(performedFor({}, "select"), null);
});

test("a gesture variant is judged on footage of that gesture; negatives judge everyone's phantoms", () => {
  const clips = [
    { id: "push-clip", manifest: { performed: { select: "depth-poke" } }, windows: [{ kind: "select" }] },
    { id: "pinch-clip", manifest: { performed: { select: "pinch-down" } }, windows: [{ kind: "select" }] },
    { id: "negatives", manifest: {}, windows: [{ kind: "negative_select" }] },
  ];
  const [base, , , , pinch] = expandExperiment(spec, defaults);
  assert.deepEqual(clipsForConfig(pinch, clips), { positive: ["pinch-clip"], negative: ["negatives"], notes: [] });
  assert.deepEqual(clipsForConfig(base, clips).positive, ["push-clip", "pinch-clip", "negatives"], "same-clip configs use every clip");
  const noPinchFootage = clipsForConfig(pinch, clips.filter((c) => c.id !== "pinch-clip"));
  assert.match(noPinchFootage.notes[0], /no gold footage where 'pinch-down'/);
});

test("cross-gesture comparison uses pooled rates, not same-clip deltas", () => {
  const scores = {
    a: { metrics: { selectExpected: 10, selectMisses: 2 }, workstation: { rows: [{ kind: "select", verdict: "MATCH", inDeltaMs: 120 }] } },
    n: { metrics: { phantomSelects: 3 } },
  };
  const rates = actionRates("select", scores, { positive: ["a"], negative: ["n"] }, { n: 60 });
  assert.deepEqual(rates, { expected: 10, missRate: 0.2, medianLatencyMs: 120, phantomsPerMin: 3 });
  assert.equal(compareGestureRates({ missRate: 0.1, phantomsPerMin: 1 }, rates).verdict, "BETTER");
  assert.equal(compareGestureRates({ missRate: 0.1, phantomsPerMin: 5 }, rates).verdict, "MIXED");
  assert.equal(compareGestureRates({ missRate: 0.3, phantomsPerMin: 3 }, rates).verdict, "WORSE");
  assert.equal(compareGestureRates({ missRate: null, phantomsPerMin: 0 }, rates).verdict, "NO_DATA");
});

test("promoting a winner edits only the changed settings in the defaults, and builds the hub sync", async () => {
  const { promotedDefaults } = await import("./experiment-matrix.mjs");
  const file = { schemaVersion: 1, id: "telescope-defaults", projectId: "telescope", ...defaults, zoomCurvePreset: "sky-telescope" };
  const winner = expandExperiment(spec, defaults).find((c) => c.changes[0]?.value === 0.065).recipe;
  const { changes, defaults: next, hubPatch } = promotedDefaults(file, winner);
  assert.deepEqual(changes, [{ path: "calibrationOverrides.pinchThreshold", from: 0.055, to: 0.065 }]);
  assert.equal(next.calibrationOverrides.pinchThreshold, 0.065);
  assert.equal(next.id, "telescope-defaults", "identity fields untouched (the run's exp:… id isn't copied)");
  assert.equal(next.zoomCurvePreset, "sky-telescope");
  assert.equal(hubPatch.calibrationOverrides.pinchThreshold, 0.065);
  assert.equal(hubPatch.zoomCurvePreset, undefined, "the hub project has no zoomCurvePreset field");
});

test("a better gesture variant is only promotable with enough evidence", async () => {
  const { gestureVariantPromotable } = await import("./experiment-matrix.mjs");
  const good = { expected: 12, missRate: 0.05, phantomsPerMin: 0 };
  const base = { expected: 14, missRate: 0.2, phantomsPerMin: 1 };
  assert.equal(gestureVariantPromotable({ verdict: "BETTER", candRates: good, baseRates: base, reproducibility: "CLEAN_COMMIT" }).promotable, true);
  const oneClip = gestureVariantPromotable({ verdict: "BETTER", candRates: { ...good, expected: 1 }, baseRates: base, reproducibility: "CLEAN_COMMIT" });
  assert.equal(oneClip.promotable, false);
  assert.match(oneClip.reasons.join(), /only 1 deliberate actions of the new gesture/);
  assert.equal(gestureVariantPromotable({ verdict: "BETTER", candRates: good, baseRates: base, reproducibility: "UNREPRODUCIBLE_DIRTY" }).promotable, false);
  const noNegatives = gestureVariantPromotable({ verdict: "BETTER", candRates: { ...good, phantomsPerMin: null }, baseRates: base, reproducibility: "CLEAN_COMMIT" });
  assert.match(noNegatives.reasons.join(), /phantoms are unknown/);
});
