import assert from "node:assert/strict";
import test from "node:test";
import { simLiveInvocation } from "./sim-live.mjs";

const goal = {
  simLive: { command: ["node", "scripts/sim-footage.mjs", "--dataset", "{clipId}", "--recipe", "{recipePath}", "--study-run", "{clipId}", "--run-id", "{runId}"] },
};

test("fills the app's declared command, run from the app repo (goal file's parent)", () => {
  const inv = simLiveInvocation(goal, "/repo/qa", { clipId: "select-dismiss-20261202-1430", runId: "sim-live-defaults", recipePath: "/tmp/r.json" });
  assert.equal(inv.command, "node");
  assert.deepEqual(inv.args.slice(2, 4), ["select-dismiss-20261202-1430", "--recipe"]);
  assert.equal(inv.cwd, "/repo");
});

test("an app without simLive has no sim-live engine, and odd values are refused", () => {
  assert.equal(simLiveInvocation({}, "/repo/qa", { clipId: "a", runId: "b" }), null);
  assert.throws(() => simLiveInvocation(goal, "/repo/qa", { clipId: "a; rm -rf /", runId: "b" }), /bad clip id/);
  assert.throws(() => simLiveInvocation(goal, "/repo/qa", { clipId: "a", runId: "b", recipePath: "relative.json" }), /absolute/);
});
