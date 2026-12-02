import assert from "node:assert/strict";
import test from "node:test";
import { judgeThesis } from "./thesis-check.mjs";

// 30 fps synthetic replay rows: `fires` = [{ kind, frame }], `states` = { frame: state } overrides.
function rows({ frames = 300, fires = [], states = {} } = {}) {
  let sel = 0;
  let dis = 0;
  const out = [];
  for (let f = 1; f <= frames; f++) {
    for (const e of fires) {
      if (e.frame === f && e.kind === "select") sel++;
      if (e.frame === f && e.kind === "dismiss") dis++;
    }
    out.push({ frame: f, t: (f - 1) / 30, state: states[f] || "palm", selectSeq: sel, deselectSeq: dis, via: null });
  }
  return out;
}

const PHANTOM = { kind: "dismiss", frame: 150 }; // t = 4.97 s
const REAL = { kind: "dismiss", frame: 240 }; // t = 7.97 s, inside a labelled dismiss window
const REAL_WINDOW = [{ kind: "dismiss", startSec: 7.6, endSec: 8.3 }];
const thesis = (stillFires = ["dismiss"]) => ({
  id: "t",
  predict: { vanish: [{ clip: "c", kind: "dismiss", fromSec: 4.5, toSec: 5.5 }], stillFires },
});
const clip = (base, cand, windows = REAL_WINDOW) => [{ id: "c", baseRows: base, candRows: cand, windows }];

test("fix removes only the predicted phantom and the real dismiss still fires -> SUPPORTED", () => {
  const r = judgeThesis(thesis(), clip(rows({ fires: [PHANTOM, REAL] }), rows({ fires: [REAL] })));
  assert.equal(r.verdict, "SUPPORTED");
  assert.equal(r.realEventsCaughtByBaseline.dismiss, 1);
});

test("disabling dismiss entirely breaks the real one -> BROKE_REAL_EVENTS", () => {
  const r = judgeThesis(thesis(), clip(rows({ fires: [PHANTOM, REAL] }), rows({ fires: [] })));
  assert.equal(r.verdict, "BROKE_REAL_EVENTS");
});

test("footage with no real dismisses cannot tell the fix from disabling dismiss -> CONSISTENT_UNTESTED for both", () => {
  const base = rows({ fires: [PHANTOM] });
  const fix = judgeThesis(thesis(), clip(base, rows({ fires: [] }), []));
  assert.equal(fix.verdict, "CONSISTENT_UNTESTED");
  assert.match(fix.untestedBecause[0], /no real dismiss/);
  const noStill = judgeThesis(thesis([]), clip(base, rows({ fires: [] }), REAL_WINDOW));
  assert.equal(noStill.verdict, "CONSISTENT_UNTESTED");
});

test("unchanged trial -> NO_EFFECT", () => {
  const base = rows({ fires: [PHANTOM, REAL] });
  assert.equal(judgeThesis(thesis(), clip(base, base)).verdict, "NO_EFFECT");
});

test("trial changes something, but not the predicted event -> MISSED_TARGET", () => {
  const r = judgeThesis(
    thesis(),
    clip(rows({ fires: [PHANTOM, REAL] }), rows({ fires: [PHANTOM, REAL], states: { 30: "pinch", 31: "pinch" } })),
  );
  assert.equal(r.verdict, "MISSED_TARGET");
});

test("predicted change plus a pan flicker elsewhere -> SIDE_EFFECTS", () => {
  const r = judgeThesis(thesis(), clip(rows({ fires: [PHANTOM, REAL] }), rows({ fires: [REAL], states: { 30: "pinch" } })));
  assert.equal(r.verdict, "SIDE_EFFECTS");
  assert.equal(r.unpredictedChanges.length, 1);
});

test("baseline doesn't show the observation -> OBSERVATION_NOT_REPRODUCED", () => {
  const r = judgeThesis(thesis(), clip(rows({ fires: [REAL] }), rows({ fires: [] })));
  assert.equal(r.verdict, "OBSERVATION_NOT_REPRODUCED");
  const missing = judgeThesis({ predict: { vanish: [{ clip: "other", kind: "dismiss", fromSec: 1, toSec: 2 }] } }, clip(rows(), rows()));
  assert.equal(missing.verdict, "OBSERVATION_NOT_REPRODUCED");
});
