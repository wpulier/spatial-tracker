import { compileRule, type Signals } from "./rule";
import type { InteractionOptions, SpatialFrame } from "./interaction";

export type { Signals };
export const models = {
  hands: "MediaPipe Hands",
  face: "MediaPipe Face",
  pose: "MediaPipe Holistic",
  optics: "Light probe",
  geometry: "Sobel / Hough",
};
export type Model = keyof typeof models;
export interface SignalSpec {
  min: number;
  max: number;
  step: number;
  label: string;
}
export const signals: Record<string, SignalSpec> = {
  "hands.pinch": { min: 0, max: 1, step: 0.01, label: "Pinch strength" },
  "hands.open": { min: 0, max: 1, step: 0.01, label: "Palm openness" },
  "hands.x": { min: 0, max: 1, step: 0.01, label: "Index tip X" },
  "hands.y": { min: 0, max: 1, step: 0.01, label: "Index tip Y" },
  "hands.count": { min: 0, max: 8, step: 1, label: "Hands in view" },
  "face.yaw": { min: -180, max: 180, step: 1, label: "Head turn (°)" },
  "face.pitch": { min: -180, max: 180, step: 1, label: "Head tilt (°)" },
  "face.roll": { min: -180, max: 180, step: 1, label: "Head roll (°)" },
  "pose.left": { min: -1, max: 1, step: 0.01, label: "Left wrist above shoulder" },
  "pose.right": { min: -1, max: 1, step: 0.01, label: "Right wrist above shoulder" },
  "optics.sharpness": { min: 0, max: 1, step: 0.01, label: "Image sharpness" },
  "optics.kelvin": { min: 2500, max: 9000, step: 50, label: "Color temperature (K)" },
  "geometry.lines": { min: 0, max: 500, step: 1, label: "Detected lines" },
};
export function signalNames(selected: Model[]) {
  return Object.keys(signals).filter((key) => selected.includes(key.split(".")[0] as Model));
}
export function readSignals(frame: SpatialFrame, selected: Model[]) {
  const values: Signals = {};
  function set(key: string, value?: number) {
    if (typeof value === "number" && Number.isFinite(value)) values[key] = value;
  }
  for (const model of selected) {
    const route = frame.routingStatus?.[model];
    if (route && route.state !== "live") continue;
    switch (model) {
      case "hands": {
        set("hands.count", frame.hands.length);
        const hand = frame.hands[0];
        if (hand) {
          set("hands.pinch", frame.controls.pinchStrength);
          set("hands.open", hand.openness);
          set("hands.x", hand.indexTip?.x);
          set("hands.y", hand.indexTip?.y);
        }
        break;
      }
      case "face":
        set("face.yaw", frame.face?.yawDeg);
        set("face.pitch", frame.face?.pitchDeg);
        set("face.roll", frame.face?.rollDeg);
        break;
      case "pose": {
        const p = frame.pose?.landmarks;
        if (p?.[11] && p[15]) set("pose.left", p[11].y - p[15].y);
        if (p?.[12] && p[16]) set("pose.right", p[12].y - p[16].y);
        break;
      }
      case "optics":
        set("optics.sharpness", frame.optics?.sharpness);
        set("optics.kelvin", frame.optics?.kelvin);
        break;
      case "geometry":
        set("geometry.lines", frame.lines?.length);
        break;
    }
  }
  return values;
}

export interface Step {
  ms: number;
  values: Signals;
}
export interface Scenario {
  name: string;
  steps: Step[];
  expected: number;
}
export interface Experiment {
  type: "spatial-experiment";
  version: 1;
  name: string;
  models: Model[];
  rule: string;
  holdMs: number;
  cooldownMs: number;
  event: string;
  effect: "color" | "slide" | "light";
  tests: Scenario[];
}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function int(value: number, min: number, max: number) {
  return Number.isInteger(value) && value >= min && value <= max;
}
function title(value: string) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 60 &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}

/** Validate and copy only portable fields. No callbacks, external assets or runtime data. */
export function parseExperiment(input: unknown): Experiment {
  const d = input as Experiment;
  check(
    d?.type === "spatial-experiment" && d.version === 1,
    "Expected a version 1 Spatial Tracker experiment.",
  );
  check(title(d.name), "Give this experiment a name (1–60 characters).");
  check(
    Array.isArray(d.models) &&
      d.models.length > 0 &&
      d.models.length <= Object.keys(models).length &&
      d.models.every((id) => typeof id === "string" && Object.hasOwn(models, id)) &&
      new Set(d.models).size === d.models.length,
    "Choose one or more supported models.",
  );
  check(
    typeof d.event === "string" &&
      /^[a-z][a-z0-9_-]{0,39}$/.test(d.event) &&
      !["select", "dismiss", "constructor"].includes(d.event),
    "Use a unique lowercase event name, e.g. next-slide.",
  );
  check(["color", "slide", "light"].includes(d.effect), "Unknown preview effect.");
  check(int(d.holdMs, 0, 5000) && int(d.cooldownMs, 0, 5000), "Hold and cooldown must be 0–5000 ms.");
  compileRule(d.rule, signalNames(d.models));
  check(Array.isArray(d.tests) && d.tests.length <= 10, "Include up to ten tests.");
  const tests = d.tests.map((test, index) => {
    check(
      title(test?.name) && int(test.expected, 0, 10),
      "Test " + (index + 1) + " needs a name and expected event count from 0 to 10.",
    );
    check(Array.isArray(test.steps) && int(test.steps.length, 1, 10), "Each test needs 1–10 steps.");
    const steps = test.steps.map((step) => {
      check(
        int(step?.ms, 0, 10000) &&
          step.values &&
          typeof step.values === "object" &&
          !Array.isArray(step.values),
        "Each step needs signal values and a duration of 0–10000 ms.",
      );
      const values: Signals = {};
      for (const [name, value] of Object.entries(step.values)) {
        check(
          Object.hasOwn(signals, name) &&
            Number.isFinite(value) &&
            value >= signals[name].min &&
            value <= signals[name].max,
          "Invalid test signal or value for " + name + ".",
        );
        values[name] = value;
      }
      return { ms: step.ms, values };
    });
    return { name: test.name, steps, expected: test.expected };
  });
  return {
    type: d.type,
    version: 1,
    name: d.name,
    models: [...d.models],
    rule: d.rule,
    holdMs: d.holdMs,
    cooldownMs: d.cooldownMs,
    event: d.event,
    effect: d.effect,
    tests,
  };
}

export function createRunner(input: Experiment) {
  const d = parseExperiment(input);
  const rule = compileRule(d.rule, signalNames(d.models));
  let since: number | undefined,
    last = -Infinity,
    previous = -Infinity,
    latched = false;
  return {
    signals: rule.signals,
    step(values: Signals, ms: number) {
      check(Number.isFinite(ms) && ms >= previous, "Timestamps must be increasing.");
      previous = ms;
      const active = rule.matches(values);
      if (!active) {
        since = undefined;
        latched = false;
      } else since ??= ms;
      const heldMs = since === undefined ? 0 : ms - since;
      const ready = active && heldMs >= d.holdMs && !latched;
      // A completed hold during cooldown is consumed until the rule becomes false again.
      if (ready) latched = true;
      const fired = ready && ms - last >= d.cooldownMs;
      if (fired) last = ms;
      return { active, fired, heldMs, cooldown: Math.max(0, d.cooldownMs - (ms - last)) };
    },
  };
}

export function testExperiment(input: Experiment) {
  const d = parseExperiment(input);
  return d.tests.map((test) => {
    const runner = createRunner(d);
    const events: { action: string; timestampMs: number }[] = [];
    let ms = 0;
    for (const step of test.steps) {
      const sample = (t: number) => {
        const result = runner.step(step.values, t);
        if (result.fired) events.push({ action: d.event, timestampMs: t });
        return result;
      };
      const remaining = d.holdMs - sample(ms).heldMs;
      if (remaining > 0 && remaining < step.ms) sample(ms + remaining);
      ms += step.ms;
      sample(ms);
    }
    const pass = events.length === test.expected;
    return {
      name: test.name,
      kind: "experiment",
      pass,
      events,
      failures: pass ? [] : ["Expected " + test.expected + ", got " + events.length],
    };
  });
}

export function experimentOptions(input: Experiment): InteractionOptions {
  const d = parseExperiment(input);
  return {
    recipe: { version: 1, id: "experiment", capabilities: d.models },
    plugins: [
      {
        id: d.event,
        gesture(frame, state) {
          const runner = (state.runner ??= createRunner(d)) as ReturnType<typeof createRunner>;
          return runner.step(readSignals(frame, d.models), frame.timestampMs).fired;
        },
      },
    ],
  };
}
