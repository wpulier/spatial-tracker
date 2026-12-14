import { describe, it, expect, vi } from "vitest";
import { compileRule } from "./rule";
import {
  createRunner,
  experimentOptions,
  parseExperiment,
  testExperiment,
  readSignals,
  type Experiment,
} from "./experiments";
import { evaluate } from "./eval";
import { createEmptySpatialFrame } from "../protocol";

const hit = { "hands.pinch": 0.9, "face.yaw": -8 };
const demo: Experiment = {
  type: "spatial-experiment",
  version: 1,
  name: "Focus",
  models: ["hands", "face"],
  rule: "hands.pinch >= 0.7 && abs(face.yaw) < 18",
  event: "next-slide",
  effect: "slide",
  holdMs: 200,
  cooldownMs: 500,
  tests: [
    {
      name: "one hold",
      expected: 1,
      steps: [
        { values: hit, ms: 500 },
        { values: hit, ms: 500 },
      ],
    },
  ],
};
describe("portable multi-model experiments", () => {
  it("respects precedence, grouping, arithmetic and missing detections", () => {
    const rule = compileRule(
      "!(face.yaw < -10) && (hands.pinch * 2 + 1 >= 2.4 || face.yaw == 0)",
      Object.keys(hit),
    );
    expect(rule.matches(hit)).toBe(true);
    expect(rule.matches({ "hands.pinch": 0.9 })).toBe(false);
    expect(rule.matches({ ...hit, "face.yaw": -30 })).toBe(false);
    expect(rule.matches({ "face.yaw": 0 })).toBe(true);
    expect(compileRule("face.yaw / 0 != 1", Object.keys(hit)).matches(hit)).toBe(false);
  });
  it("validates model, signal, version, names, limits and syntax", () => {
    for (const patch of [
      { version: 2 },
      { models: ["hands"] },
      { models: ["unknown"] },
      { models: ["hands", "hands"] },
      { event: "select" },
      { event: "__proto__" },
      { rule: "window.location" },
      { rule: "abs(1)" },
      { rule: "hands.pinch = 5" },
      { rule: "hands.pinch ||" },
      { rule: "!".repeat(110) + "hands.pinch" },
      { holdMs: -1 },
      { cooldownMs: Infinity },
      { tests: [{ name: "bad", expected: 1, steps: [{ ms: 5, values: { "hands.open": 5 } }] }] },
    ]) {
      expect(() => parseExperiment({ ...demo, ...patch })).toThrow();
    }
    expect(parseExperiment({ ...demo, rawVideo: "ignored" })).toEqual(demo);
  });
  it("counts holds once, resets on loss, and requires release after a suppressed event", () => {
    const runner = createRunner(demo);
    const times = [0, 100, 150, 200, 400, 450, 475, 480, 680, 750, 800, 825, 1025];
    const emitted = times.filter((t) => runner.step([150, 475, 800].includes(t) ? {} : hit, t).fired);
    expect(emitted).toEqual([400, 1025]);
    expect(() => runner.step(hit, 0)).toThrow();
  });
  it("replays step durations and reports bad expectations", () => {
    expect(testExperiment(demo)[0].events).toEqual([{ action: "next-slide", timestampMs: 200 }]);
    const [result] = testExperiment({
      ...demo,
      tests: [
        {
          name: "hold",
          expected: 3,
          steps: [
            { ms: 100, values: hit },
            { ms: 550, values: hit },
            { ms: 100, values: {} },
            { ms: 300, values: hit },
          ],
        },
      ],
    });
    expect(result.pass).toBe(false);
    expect(result.events.map((e) => e.timestampMs)).toEqual([200, 950]);
  });
  it("uses the same rule on full frames and keeps sessions independent", () => {
    const options = experimentOptions(demo);
    expect(options.recipe?.capabilities).toEqual(["hands", "face"]);
    const advance = vi.fn();
    const frames = [0, 100, 200, 300].map((timestampMs) => {
      const frame = createEmptySpatialFrame();
      frame.timestampMs = timestampMs;
      frame.hands = [{ openness: 0 } as (typeof frame.hands)[number]];
      frame.controls.pinchStrength = 0.9;
      frame.face = { yawDeg: -8 } as NonNullable<typeof frame.face>;
      return frame;
    });
    for (let i = 0; i < 2; i++) {
      const result = evaluate({
        ...options,
        actions: { "next-slide": advance },
        name: "click",
        frames,
        expected: ["next-slide"],
      });
      expect(result.pass).toBe(true);
      expect(result.events[0].timestampMs).toBe(200);
    }
    expect(advance).toHaveBeenCalledTimes(2);
    const frame = frames[0];
    frame.routingStatus = {
      face: {
        state: "unavailable",
        requestedModelId: "browser:mediapipe-face",
        actualModelId: null,
        runtimeTag: "WebGL",
        epoch: 1,
        framesFromModel: 0,
        latencyMs: null,
      },
    };
    expect(readSignals(frame, demo.models)["face.yaw"]).toBeUndefined();
  });
});
