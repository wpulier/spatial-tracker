import { describe, expect, it } from "vitest";
import { checkPasses, createReadout, formatReadoutLine, freshReadouts, getReadoutBus } from "./readout";

describe("readouts", () => {
  it("judges a check against its start limit, or its looser hold limit once running", () => {
    const facing = { id: "facing", value: 0.65, limit: { op: ">=" as const, start: 0.72, hold: 0.6 } };
    expect(checkPasses(facing)).toBe(false);
    expect(checkPasses(facing, true)).toBe(true);
    expect(checkPasses({ id: "x", value: null })).toBeNull();
  });

  it("prints at most twice a second, at once on a change, and 'waiting' once", () => {
    let now = 0;
    const lines: string[] = [];
    const r = createReadout({ id: "guided-test", print: true, now: () => now, log: (l) => lines.push(l) });
    const ok = { state: "running/capture", verdict: "GREEN", reason: "ok", subjects: [{ id: "L", reason: "ok", checks: [{ id: "facing", value: 0.92, limit: { op: ">=" as const, start: 0.72 } }] }] };
    r.push(ok);
    now = 100;
    r.push(ok);
    now = 200;
    r.push({ ...ok, verdict: "yellow", reason: "turned", subjects: [{ id: "L", reason: "turned", checks: [] }] });
    now = 900;
    r.push({ ...ok, verdict: "yellow", reason: "turned", subjects: [{ id: "L", reason: "turned", checks: [] }] });
    now = 950;
    r.push({ state: "running/capture", verdict: "yellow", reason: "no-hand" });
    r.push({ state: "running/capture", verdict: "yellow", reason: "no-hand" });
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("[readout:guided-test] running/capture GREEN ok fix=- | L facing 0.92 >=0.72 ✓ → ok");
    expect(lines[3]).toMatch(/waiting…$/);
  });

  it("puts frames on the bus for recorders and sim-live drivers", () => {
    const r = createReadout({ id: "bus-test", print: false, now: () => 1000 });
    getReadoutBus().drain();
    const f = r.push({ verdict: "GREEN", reason: "ok" });
    expect(f.seq).toBe(1);
    expect(freshReadouts(1100).some((x) => x.id === "bus-test")).toBe(true);
    expect(freshReadouts(5000).some((x) => x.id === "bus-test")).toBe(false);
    expect(getReadoutBus().drain().map((x) => x.id)).toContain("bus-test");
    expect(formatReadoutLine({ id: "x", verdict: "GREEN" })).toBe("[readout:x] GREEN fix=- | waiting…");
  });
});
