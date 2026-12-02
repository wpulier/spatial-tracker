import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readoutFrames, score, toWorkstation, tuningLines } from "./scorers/readout.mjs";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");

/** A tremor-style session: 0–5 s a good face-on hold, 6–9 s palms turned (but the readout still says ok
 * for the first half, because facing reads 0.64–0.70 and the hold limit is 0.60). */
function trace() {
  const rows = [];
  let seq = 0;
  for (let i = 0; i <= 300; i++) {
    const t = i / 30;
    const turned = t >= 6 && t <= 9;
    const facing = turned ? 0.64 + 0.1 * ((t - 6) / 3) * -1 + 0.06 : 0.88 + 0.02 * Math.sin(i);
    const reason = turned && t > 7.5 ? "turned" : "ok";
    rows.push({
      tMs: Math.round(t * 1000),
      readout: {
        id: "guided",
        seq: ++seq,
        state: "running/capture",
        verdict: reason === "ok" ? "GREEN" : "yellow",
        reason,
        holding: true,
        subjects: [
          {
            id: "L",
            reason,
            checks: [
              { id: "facing", value: Number(facing.toFixed(3)), limit: { op: ">=", start: 0.72, hold: 0.6 } },
              { id: "shiftMm", value: 3, unit: "mm", limit: { op: "<=", start: 15, hold: 20 } },
            ],
          },
        ],
      },
    });
  }
  return rows;
}

const bench = { windows: [{ kind: "ok", startSec: 0.5, endSec: 5 }, { kind: "turned", startSec: 6, endSec: 9 }] };

describe("readout scorer", () => {
  it("reads one frame per readout evaluation", () => {
    const rows = trace();
    rows.push({ ...rows.at(-1), tMs: rows.at(-1).tMs + 33 }); // the same frame on two trace rows
    assert.equal(readoutFrames(rows).frames.length, 301);
  });

  it("grades agreement, catches readings let through as ok, and suggests a limit", () => {
    const r = score({ traceRows: trace(), eventsJson: bench });
    assert.equal(r.metrics.perKind.ok.agreementPct, 100);
    assert.ok(r.metrics.perKind.turned.agreementPct < 60);
    assert.ok(r.metrics.falseOkFrames > 30);
    assert.equal(r.metrics.falseBlockFrames, 0);
    const facing = r.checks.facing.vsKinds.turned;
    assert.equal(facing.separable, true);
    assert.ok(facing.suggestedStart > 0.6);
    assert.ok(facing.suggestedStart < 0.86);
    assert.match(tuningLines(r).join("\n"), /facing >= 0\.\d+ separates ok/);
    assert.equal(r.checks.shiftMm.vsKinds.turned.separable, false);
    // The diagnosis names the layer and what to try: facing's limit lets turned palms through.
    const limit = r.diagnosis.find((d) => d.layer === "limit" && d.check === "facing");
    assert.ok(limit, JSON.stringify(r.diagnosis));
    assert.match(limit.try, /facing start limit/);
    assert.ok(["A", "B", "C", "D", "F"].includes(r.grade));
    const ws = toWorkstation(r, trace(), {});
    assert.deepEqual(ws.lanes[0].segments.map((s) => s.kind), ["ok", "turned", "ok"]);
    assert.ok(ws.curves.some((c) => c.label.startsWith("facing limit")));
  });

  it("an expectation map ties benchmark kinds to verdicts", () => {
    const r = score({
      traceRows: trace(),
      eventsJson: { windows: [{ kind: "palms_turned", startSec: 7.6, endSec: 9 }] },
      options: { expect: { palms_turned: { reason: "turned", verdict: "yellow" } } },
    });
    assert.equal(r.metrics.agreementPct, 100);
  });

  it("without a benchmark it reports the readout alone, ungraded", () => {
    const r = score({ traceRows: trace(), eventsJson: null });
    assert.equal(r.grade, null);
    assert.ok(r.metrics.verdicts.GREEN > 200);
    assert.equal(r.checks.facing.byKind.all.n, 301);
  });

  it("score-clip scores a trace against a hypothetical benchmark and writes the workstation", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "score-clip-"));
    fs.writeFileSync(path.join(dir, "trace.jsonl"), trace().map((r) => JSON.stringify(r)).join("\n"));
    fs.writeFileSync(path.join(dir, "bench.json"), JSON.stringify(bench.windows));
    const html = path.join(dir, "report.html");
    const out = execFileSync(
      "node",
      [path.join(REPO, "scripts/score-clip.mjs"), "--trace", path.join(dir, "trace.jsonl"), "--benchmark", path.join(dir, "bench.json"), "--scorer", "readout", "--html", html],
      { encoding: "utf8" },
    );
    assert.match(out, /HYPOTHETICAL benchmark/);
    assert.match(out, /facing/);
    const page = fs.readFileSync(html, "utf8");
    assert.ok(page.includes("HYPOTHETICAL benchmark"));
    assert.ok(!page.includes("/*__WORKSTATION_DATA__*/null"));
  });
});
