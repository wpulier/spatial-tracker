import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { scoreHalf, splitHalves } from "./exact-experiment.mjs";
import * as drag from "./scorers/drag.mjs";
import * as gestureEvents from "./scorers/gesture-events.mjs";
import { judgedRows, scoreJudged, usableRange } from "./usable.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** A drag session sampled at 50 Hz: grabbing during each [a, b) in `active`. */
function rows(active, until = 12) {
  const out = [];
  for (let n = 0; n <= until * 50; n++) {
    const t = n / 50;
    const on = active.some(([a, b]) => t >= a && t < b);
    out.push({ seq: n, videoTimeSec: t, handsCount: 1, controls: { pinchActive: on }, pointerNorm: { x: 0.5, y: 0.5 } });
  }
  return out;
}

const events = {
  usable: { startSec: 2, endSec: 10 },
  windows: [
    { kind: "aim", startSec: 2, endSec: 3 },
    { kind: "grab", startSec: 3, endSec: 4.5 },
    { kind: "aim", startSec: 4.5, endSec: 6 },
    { kind: "grab", startSec: 6, endSec: 7.5 },
    { kind: "aim", startSec: 7.5, endSec: 10 },
  ],
};
const clean = rows([[3.05, 4.5], [6.05, 7.5]]);
// Reaching for Record and for Stop: grabs the person didn't mean, outside the usable footage.
const noisy = rows([[0.5, 1.2], [3.05, 4.5], [6.05, 7.5], [10.4, 11.6]]);

test("the usable range comes from the labels, and only rows inside it are judged", () => {
  assert.deepEqual(usableRange(events), [2, 10]);
  assert.equal(usableRange({ windows: [] }), null);
  assert.equal(usableRange({ usable: { startSec: 5, endSec: 5 } }), null);
  const kept = judgedRows(noisy, events);
  assert.ok(kept.every((r) => r.videoTimeSec >= 2 && r.videoTimeSec <= 10));
  assert.equal(judgedRows(noisy, { windows: [] }).length, noisy.length, "no range: the whole recording is judged");
});

test("anything outside the usable footage changes no number", () => {
  const a = scoreJudged(drag, { traceRows: clean, eventsJson: events });
  const b = scoreJudged(drag, { traceRows: noisy, eventsJson: events });
  assert.deepEqual(b.metrics, a.metrics);
  assert.equal(a.metrics.missedGrabs, 0);
  // The halves end where the usable footage does.
  const halves = splitHalves(events.windows, 12, usableRange(events));
  assert.deepEqual(halves.check[1], 10);
  assert.deepEqual(scoreHalf(drag, noisy, events, halves.check).metrics, scoreHalf(drag, clean, events, halves.check).metrics);
});

test("the hub's scoring path and the experiment runner's agree on a trimmed clip", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "usable-"));
  fs.writeFileSync(path.join(dir, "trace.jsonl"), noisy.map((r) => JSON.stringify(r)).join("\n") + "\n");
  fs.writeFileSync(path.join(dir, "events.json"), JSON.stringify(events));
  const out = JSON.parse(
    execFileSync("node", [path.join(HERE, "score-trace.mjs"), "--scorer", "drag", "--trace", path.join(dir, "trace.jsonl"), "--events", path.join(dir, "events.json"), "--source", "run:test"], { encoding: "utf8" }),
  );
  assert.deepEqual(out.metrics, scoreJudged(drag, { traceRows: noisy, eventsJson: events }).metrics);
});

test("a select fired while reaching for Record is a phantom on the whole video, and isn't judged once trimmed", () => {
  // One labelled select at 3–3.6 s; the app also fired one at 0.8 s while the person reached for Record.
  const trace = [];
  for (let n = 0; n <= 300; n++) {
    const t = n / 50;
    trace.push({ seq: n, videoTimeSec: t, handsCount: 1, gesture: "idle", selectSeq: (t >= 0.8 ? 1 : 0) + (t >= 3.2 ? 1 : 0), deselectSeq: 0, controls: {} });
  }
  const windows = [{ kind: "select", startSec: 3, endSec: 3.6 }];
  const whole = scoreJudged(gestureEvents, { traceRows: trace, eventsJson: { windows } });
  const trimmed = scoreJudged(gestureEvents, { traceRows: trace, eventsJson: { windows, usable: { startSec: 2, endSec: 6 } } });
  assert.equal(whole.metrics.phantomSelects, 1, "the lead-in select counts on the whole video");
  assert.equal(trimmed.metrics.phantomSelects, 0, "and not once the lead-in is trimmed");
  assert.equal(trimmed.metrics.selectMisses, 0);
});
