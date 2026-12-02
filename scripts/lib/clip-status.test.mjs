import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { computeClipStatus, resolveDatasetRef } from "./vault-resolver.mjs";

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

// A complete event-window clip as the recorder + gold pass would leave it.
function makeClip({ stage = "verified", confirmed = true, mirror = 1, draftedFrom = ["raw.webm", "capture script"] } = {}) {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "clip-status-"));
  const dir = path.join(vault, stage, "clip-01");
  fs.mkdirSync(path.join(dir, "audit"), { recursive: true });
  const raw = Buffer.from("original camera video");
  fs.writeFileSync(path.join(dir, "raw.webm"), raw);
  const events = {
    durationSec: 10,
    draftedFrom,
    confirmedBy: confirmed ? "Will" : undefined,
    windows: [{ id: "S1", kind: "select", startSec: 1, endSec: 2, confirmed }],
  };
  fs.writeFileSync(path.join(dir, "events.json"), JSON.stringify(events));
  fs.writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({ id: "clip-01", rawSha256Full: sha(raw), ...(mirror === null ? {} : { evalDefaults: { mirror } }) }),
  );
  if (confirmed) {
    fs.writeFileSync(
      path.join(dir, "audit", "labels_lock.json"),
      JSON.stringify({ file: "events.json", labelsSha256: sha(fs.readFileSync(path.join(dir, "events.json"))) }),
    );
  }
  fs.writeFileSync(path.join(dir, "audit", "rubric_report.json"), JSON.stringify({ passed: true, checks: [] }));
  return { vault, dir, status: () => computeClipStatus(resolveDatasetRef(dir, { vaultDir: vault })) };
}

test("a recorded, gold-labelled, confirmed and untouched clip is VALID", () => {
  const c = makeClip();
  const s = c.status();
  assert.equal(s.status, "VALID", s.reasons.join("; "));
  assert.equal(s.labelsFile, "events.json");
  assert.match(s.labelsSha256, /^[0-9a-f]{64}$/);
});

test("changing the original video makes the clip INVALID", () => {
  const c = makeClip();
  fs.writeFileSync(path.join(c.dir, "raw.webm"), "re-encoded video");
  assert.equal(c.status().status, "INVALID");
});

test("editing labels after a person confirmed them makes the clip INVALID", () => {
  const c = makeClip();
  const ev = JSON.parse(fs.readFileSync(path.join(c.dir, "events.json"), "utf8"));
  ev.windows[0].endSec = 3;
  fs.writeFileSync(path.join(c.dir, "events.json"), JSON.stringify(ev));
  const s = c.status();
  assert.equal(s.status, "INVALID");
  assert.match(s.reasons.join(" "), /changed after a person confirmed/);
});

test("labels drafted from the live trace are INVALID, whoever confirmed them", () => {
  assert.equal(makeClip({ draftedFrom: ["live_trace.jsonl"] }).status().status, "INVALID");
});

test("missing pieces leave the clip INCOMPLETE with the reason spelled out", () => {
  const unconfirmed = makeClip({ confirmed: false }).status();
  assert.equal(unconfirmed.status, "INCOMPLETE");
  assert.match(unconfirmed.reasons.join(" "), /aren't all confirmed by a person/);
  assert.match(makeClip({ mirror: null }).status().reasons.join(" "), /mirror wasn't recorded/);
  assert.match(makeClip({ stage: "staging" }).status().reasons.join(" "), /still in staging/);
  assert.match(makeClip({ draftedFrom: [] }).status().reasons.join(" "), /doesn't say what its windows were drafted from/);
});
