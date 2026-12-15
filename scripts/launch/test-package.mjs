import {
  starters,
  experimentURL,
  decodeExperiment,
  experimentSubmission,
} from "../../gallery/experiment-data.js";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  effects,
  parseStack,
  stackURL,
  stackTests,
  fromSubmission,
  submissionURL,
} from "../../gallery/stack.js";
import { sample } from "../../gallery/draw.js";
import { createInteraction } from "../../web/dist/index.js";
import { getRecipe } from "../../web/dist/recipes/index.mjs";
import { library, tests } from "../../web/dist/recipes/library.mjs";
import { evaluate } from "../../web/dist/eval.js";

assert.throws(() => getRecipe("unknown"), RangeError);
assert.throws(() => getRecipe(library[0].id, 100), RangeError);
assert.equal(new Set(library.map((r) => r.id)).size, library.length);
for (const item of library) {
  assert.match(item.id, /^[a-z][a-z0-9-]+$/);
  for (const key of ["title", "category", "capability", "cue", "task", "setting", "action", "failure"]) {
    assert.ok(item[key]?.trim(), item.id + " missing " + key);
  }
  assert.ok(item.initial >= 10 && item.initial <= 90);
  for (const setting of [10, item.initial, 90]) {
    // Verify the animation itself crosses the threshold and resets, even at slider extremes.
    const step = createInteraction(getRecipe(item.id, setting));
    let triggered = 0;
    for (let t = 1800; t < 11800; t += 40) {
      if (step(sample(item.id, t)).some((event) => event.action === item.action)) triggered++;
    }
    assert.ok(triggered >= 2, item.id + " preview failed to retrigger at " + setting);
    for (const effect of ["", ...Object.keys(effects)]) {
      const stack = { item, level: setting, effect };
      const link = stackURL(stack);
      const restored = parseStack(link);
      assert.equal(stackURL(restored), link);
      assert.ok(stackTests(restored).every((test) => evaluate(test).pass));
      const { searchParams } = new URL(submissionURL(stack));
      const issue = { number: 1, title: searchParams.get("title"), body: searchParams.get("body") };
      assert.equal(stackURL(fromSubmission(issue).stack), link);
      assert.equal(
        fromSubmission({ ...issue, body: issue.body.replace("wpulier.github.io", "example.org") }),
        null,
      );
    }
    const cases = tests(item, setting);
    assert.ok(cases.some((c) => c.expected.length) && cases.some((c) => !c.expected.length));
    for (const c of cases)
      assert.ok(evaluate({ ...c, ...getRecipe(item.id, setting) }).pass, c.name + " failed at " + setting);
  }
}
for (const invalid of [
  "stack=missing",
  "stack=air-cursor&level=91",
  "stack=air-cursor&effect=__proto__",
  "stack=air-cursor&level=30.5",
]) {
  assert.equal(parseStack("https://example.org/?" + invalid), null);
}
const run = (...files) =>
  spawnSync(process.execPath, ["web/dist/cli.mjs", "eval", ...files, "--json"], { encoding: "utf8" });
const check = run("web/dist/recipes/check.mjs", "web/dist/recipes/light.mjs");
assert.equal(check.status, 0, check.stderr || check.stdout);
const results = JSON.parse(check.stdout);
assert.ok(results.every((r) => r.pass) && results.length >= 13);
const dir = await mkdtemp(join(tmpdir(), "spatial-regression-"));
try {
  const file = join(dir, "case.json");
  for (const starter of starters) {
    assert.deepEqual(decodeExperiment(experimentURL(starter)), starter);
    assert.ok(
      experimentSubmission(starter).startsWith("https://github.com/wpulier/spatial-tracker/issues/new?"),
    );
    await writeFile(file, JSON.stringify(starter));
    assert.equal(run(file).status, 0);
  }
  const changed = structuredClone(starters[0]);
  changed.tests[0].expected = 0;
  await writeFile(file, JSON.stringify(changed));
  assert.equal(run(file).status, 1);
  changed.rule = "unknown.signal > 1";
  await writeFile(file, JSON.stringify(changed));
  assert.equal(run(file).status, 2);
  const fixture = {
    name: "one click",
    frames: [{ timestampMs: 0, controls: { primaryTapSeq: 1 } }],
    expected: [],
  };
  await writeFile(file, JSON.stringify(fixture));
  assert.equal(run(file).status, 1);
  fixture.expected.push("select");
  await writeFile(file, JSON.stringify(fixture));
  assert.equal(run(file).status, 0);
  await writeFile(file, "[]");
  assert.equal(run(file).status, 2);
} finally {
  await rm(dir, { recursive: true, force: true });
}
console.log(
  results.length + " fixture checks passed, including a separate failing and repaired expectation.",
);
