import { createEmptySpatialFrame, type SpatialFrame } from "../protocol";
import {
  createInteraction,
  type FrameInput,
  type InteractionEvent,
  type InteractionOptions,
} from "./interaction";

export interface Observation {
  frames: SpatialFrame[];
  events: InteractionEvent[];
}

export interface Fixture extends InteractionOptions {
  name: string;
  frames: FrameInput[];
  /** Expected actions in order. Use [] for a negative control. */
  expected: string[];
  /** Return additional failure messages, e.g. for latency or app state. */
  evaluate?: (result: Observation) => string[];
}

export function evaluate(test: Fixture) {
  if (!test.name || !test.frames?.length || !Array.isArray(test.expected)) {
    throw new Error("Fixtures require name, nonempty frames and expected actions");
  }
  const step = createInteraction(test);
  const events: InteractionEvent[] = [];
  const frames = test.frames.map((input) => {
    const base = createEmptySpatialFrame();
    const frame = { ...base, ...input, controls: { ...base.controls, ...input.controls } };
    events.push(...step(frame));
    return frame;
  });
  const actual = events.map((e) => e.action);
  const failures: string[] = [];
  if (actual.length !== test.expected.length || actual.some((name, i) => name !== test.expected[i])) {
    failures.push("Expected " + JSON.stringify(test.expected) + ", received " + JSON.stringify(actual));
  }
  if (test.evaluate) failures.push(...test.evaluate({ events, frames }));
  return { name: test.name, kind: "fixture", pass: !failures.length, events, failures };
}
