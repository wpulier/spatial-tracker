import { describe, it, expect, vi } from "vitest";
import { createTracker, definePlugin, defineRecipe, createInteraction } from "./index";
import { evaluate } from "./eval";
import { createEmptySpatialFrame } from "../protocol";

const recipe = defineRecipe({
  id: "gallery",
  version: 1,
  capabilities: ["hands"],
  bindings: { pinch: "choose" },
});
const pinch = definePlugin({ id: "pinch", gesture: (frame) => frame.controls.pinchStrength > 0.6 });
const frames = [0, 0.8, 0.8, 0.3, 0.9].map((pinchStrength, i) => ({
  timestampMs: i * 40,
  controls: { pinchStrength },
}));

describe("standalone web entrypoints", () => {
  it("fires on rising edges only, with the same action handler used by the app", () => {
    const choose = vi.fn();
    const result = evaluate({
      name: "release",
      recipe,
      plugins: [pinch],
      frames,
      expected: ["choose", "choose"],
      actions: { choose },
    });
    expect(result.pass).toBe(true);
    expect(result.events.map((e) => e.timestampMs)).toEqual([40, 160]);
    expect(choose).toHaveBeenCalledTimes(2);
  });

  it("fails both a bad binding and an independent app evaluator", () => {
    const result = evaluate({
      name: "wrong",
      plugins: [pinch],
      frames,
      expected: ["choose"],
      evaluate: () => ["Too late"],
    });
    expect(result.pass).toBe(false);
    expect(result.failures).toHaveLength(2);
    expect(result.failures[1]).toBe("Too late");
  });

  it("isolates gesture state between instances and checks fixture ordering", () => {
    const gesture = definePlugin({
      id: "once",
      gesture: (_, state) => {
        if (state.seen) return false;
        state.seen = true;
        return true;
      },
    });
    const fixture = { name: "once", plugins: [gesture], frames, expected: ["once"] };
    expect(evaluate(fixture).pass).toBe(true);
    expect(evaluate(fixture).pass).toBe(true);
    expect(() => evaluate({ ...fixture, frames: [...frames].reverse() })).toThrow(/time/);
    expect(() => evaluate({ ...fixture, frames: [] })).toThrow();
  });

  it("preserves sequence counters, including their reset", () => {
    const step = createInteraction();
    const frame = createEmptySpatialFrame();
    expect(
      [0, 1, 1, 0, 1]
        .flatMap((seq) => {
          frame.controls.primaryTapSeq = seq;
          return step(frame);
        })
        .map((e) => e.name),
    ).toEqual(["select", "select"]);
  });

  it("cancels dynamic startup on stop and rejects use after disposal", async () => {
    const dispose = vi.fn();
    const tracker = createTracker({ plugins: [{ ...pinch, dispose }] });
    const pending = tracker.start();
    tracker.stop();
    await pending;
    tracker.dispose();
    tracker.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(() => tracker.subscribe(() => {})).toThrow(/disposed/);
    await expect(tracker.start()).rejects.toThrow(/disposed/);
  });

  it("rejects undeclared capabilities and plugin collisions", async () => {
    const tracker = createTracker({ capabilities: ["unknown"] });
    await expect(tracker.start()).rejects.toThrow(/Missing browser plugin/);
    expect(() => createInteraction({ plugins: [pinch, pinch] })).toThrow(/Duplicate/);
    expect(() => createInteraction({ plugins: [{ ...pinch, id: "select" }] })).toThrow(/reserved/);
  });
});
