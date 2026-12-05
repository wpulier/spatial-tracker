import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SpatialFrame } from "../protocol";
import { parseHubControlEvent } from "../runtime/hub-control-client";
import {
  CANONICAL_BUS_SIGNAL_KEYS,
  CANONICAL_RAW_SIGNAL_KEYS,
  OSC_BUS_NAMESPACE,
  OSC_RAW_NAMESPACE,
  SignalBus,
  extractCanonicalSignals,
  extractRawCanonicalSignals,
} from "./signal-bus";

interface CanonicalSignalsManifest {
  version: number;
  rawNamespace: string;
  busNamespace: string;
  rawChannels: Array<{ key: string }>;
  busChannels: Array<{ key: string }>;
}

describe("Phase 4: SignalBus (CHOP DSP) & Canonical Signal Parity", () => {
  it("matches manifest/canonical-signals.json 1:1 for raw/bus keys and OSC namespaces", () => {
    const manifestPath = path.resolve(process.cwd(), "manifest/canonical-signals.json");
    const spec = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as CanonicalSignalsManifest;
    expect(spec.rawNamespace).toBe(OSC_RAW_NAMESPACE);
    expect(spec.busNamespace).toBe(OSC_BUS_NAMESPACE);
    expect([...CANONICAL_RAW_SIGNAL_KEYS]).toEqual(spec.rawChannels.map((c) => c.key));
    expect([...CANONICAL_BUS_SIGNAL_KEYS]).toEqual(spec.busChannels.map((c) => c.key));
  });

  it("extracts every canonical raw + client control signal including dynamic face.bs.* channels", () => {
    const poseLandmarks = Array.from({ length: 25 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
    poseLandmarks[0] = { x: 0.5, y: 0.2, z: -0.1 };
    poseLandmarks[11] = { x: 0.4, y: 0.4, z: 0 };
    poseLandmarks[12] = { x: 0.6, y: 0.4, z: 0 };
    poseLandmarks[23] = { x: 0.44, y: 0.7, z: 0 };
    poseLandmarks[24] = { x: 0.56, y: 0.7, z: 0 };

    const leftLandmarks = Array.from({ length: 21 }, () => ({ x: 0.25, y: 0.35, z: -0.05 }));
    const rightLandmarks = Array.from({ length: 21 }, () => ({ x: 0.75, y: 0.45, z: 0.02 }));
    const frame = {
      timestampMs: 1000,
      hands: [
        {
          handedness: "Left",
          landmarks: leftLandmarks,
          indexTip: { x: 0.25, y: 0.35 },
          pinchDistance: 0.02,
          pinchRatio: 0.18,
          palmFacing: 0.9,
          scaleNorm: 0.14,
        },
        {
          handedness: "Right",
          landmarks: rightLandmarks,
          indexTip: { x: 0.75, y: 0.45 },
          pinchDistance: 0.1,
          pinchRatio: 0.88,
          palmFacing: -0.4,
          scaleNorm: 0.13,
        },
      ],
      pose: { landmarks: poseLandmarks },
      face: {
        yawDeg: 12.5,
        pitchDeg: -4.2,
        rollDeg: 1.5,
        blendshapes: { jawOpen: 0.65, eyeBlinkLeft: 0.05 },
      },
      depth: { subjectDepthNorm: 0.62, subjectDepthM: 1.45 },
      optics: { kelvin: 5200, sharpness: 0.88 },
      audio: { rmsDb: -24.5, vadProb: 0.91 },
      biometrics: { breathingRpm: 14.2, bpm: 72.0 },
      motionFlow: { magnitude: 0.31, meanVx: 0.04, meanVy: -0.02, divergence: 0.11, curl: -0.08 },
      timing: { sourceFrameId: 42, captureTsMs: 990, videoFrameIndexed: true },
      controls: {
        pointer: { x: 0.66, y: 0.33 },
        pinchStrength: 0.77,
        grabActive: true,
        walkDepthNorm: 0.54,
        zoomTelemetry: { spanUnits: 1.0, targetMultiplier: 1.25, activeBand: "head", bodyRefSource: "pose" },
      },
    } as unknown as SpatialFrame;

    const raw = extractRawCanonicalSignals(frame);
    for (const k of CANONICAL_RAW_SIGNAL_KEYS) {
      expect(raw[k], `expected raw key ${k}`).toBeTypeOf("number");
    }
    expect(raw["face.bs.jawOpen"]).toBeCloseTo(0.65);
    expect(raw["controls.pointer.x"]).toBeUndefined();

    const all = extractCanonicalSignals(frame);
    for (const k of CANONICAL_BUS_SIGNAL_KEYS) {
      expect(all[k], `expected bus key ${k}`).toBeTypeOf("number");
    }
    expect(all["controls.grabActive"]).toBe(1);
    expect(all["pose.hipCenter.x"]).toBeCloseTo(0.5);
  });

  it("evaluates all CHOP DSP operators deterministically and preserves ring history wrap-around", () => {
    const bus = new SignalBus({ historyLength: 16 });
    bus.defineChain("smooth.ema", "x", [{ type: "ema", alpha: 0.5 }]);
    bus.defineChain("smooth.oneEuro", "x", [{ type: "oneEuro", minCutoff: 1.5, beta: 0.05 }]);
    bus.defineChain("smooth.velEma", "x", [{ type: "velocityEma", minAlpha: 0.1, maxAlpha: 0.9, velocityKnee: 2.0 }]);
    bus.defineChain("smooth.lag", "x", [{ type: "lag", attackSec: 0.05, releaseSec: 0.2 }]);
    bus.defineChain("deriv.slope", "x", [{ type: "slope", scale: 1.0 }]);
    bus.defineChain("shape.chain", "x", [
      { type: "deadzone", center: 0.5, radius: 0.1 },
      { type: "remap", inMin: 0, inMax: 1, outMin: -10, outMax: 10 },
      { type: "clamp", min: -5, max: 5 },
    ]);
    bus.defineChain("gate.hyst", "x", [{ type: "hysteresis", low: 0.3, high: 0.7 }]);

    // Step 1: x = 0.0
    const s1 = bus.ingestScalars({ x: 0.0 }, 0.1);
    expect(s1["smooth.ema"]).toBeCloseTo(0.0);
    expect(s1["deriv.slope"]).toBeCloseTo(0.0);
    expect(s1["gate.hyst"]).toBe(0);
    // deadzone(0.0, center=0.5, r=0.1) => 0.1; remap([0,1]->[-10,10]) => -8; clamp[-5,5] => -5
    expect(s1["shape.chain"]).toBeCloseTo(-5);

    // Step 2: jump to x = 0.8 over dt = 0.1 -> slope = 8.0, hysteresis trips high
    const s2 = bus.ingestScalars({ x: 0.8 }, 0.1);
    expect(s2["smooth.ema"]).toBeCloseTo(0.4);
    expect(s2["smooth.oneEuro"]).toBeGreaterThan(0);
    expect(s2["smooth.oneEuro"]).toBeLessThan(0.8);
    expect(s2["smooth.velEma"]).toBeGreaterThan(0.4);
    expect(s2["smooth.lag"]).toBeGreaterThan(0.5);
    expect(s2["deriv.slope"]).toBeCloseTo(8.0);
    expect(s2["gate.hyst"]).toBe(1);

    // Step 3: drop to 0.5 (between low 0.3 and high 0.7) -> hysteresis stays HIGH
    const s3 = bus.ingestScalars({ x: 0.5 }, 0.1);
    expect(s3["gate.hyst"]).toBe(1);
    expect(s3["shape.chain"]).toBeCloseTo(0); // deadzone holds center 0.5 -> remaps to 0

    // Step 4: drop to 0.2 <= low -> hysteresis goes LOW
    const s4 = bus.ingestScalars({ x: 0.2 }, 0.1);
    expect(s4["gate.hyst"]).toBe(0);

    // Ring buffer wrap-around check (> 16 samples)
    for (let i = 0; i < 25; i++) {
      bus.ingestScalars({ x: i / 24 }, 1 / 60);
    }
    const snap = bus.getHistory("smooth.ema");
    expect(snap).not.toBeNull();
    expect(snap!.count).toBe(16);
    expect(snap!.raw[0]).toBeLessThan(snap!.raw[15]);
    expect(snap!.raw[15]).toBeCloseTo(1.0);

    // Bus publish payload includes chain outputs
    const payload = bus.getBusPublishPayload();
    expect(payload["smooth.ema"]).toBeTypeOf("number");
    expect(payload["x"]).toBeUndefined(); // raw unmodified channel stays in /st/raw/*

    // Reset clears values & history while retaining chain definitions
    bus.reset();
    expect(bus.getHistory("smooth.ema")?.count).toBe(0);
    const afterReset = bus.ingestScalars({ x: 0.5 }, 0.1);
    expect(afterReset["smooth.ema"]).toBeCloseTo(0.5);
  });

  it("parses osc_updated and stage_calibration_updated control events cleanly", () => {
    const oscEv = parseHubControlEvent(
      JSON.stringify({ type: "osc_updated", osc: { enabled: true, port: 9000 }, updatedAtMs: 1234 }),
    );
    expect(oscEv).toEqual({
      type: "osc_updated",
      osc: { enabled: true, port: 9000 },
      updatedAtMs: 1234,
    });

    const calEv = parseHubControlEvent(
      JSON.stringify({
        type: "stage_calibration_updated",
        rigId: "studio-a",
        projectId: "proj-1",
        updatedAtMs: 5678,
      }),
    );
    expect(calEv).toEqual({
      type: "stage_calibration_updated",
      rigId: "studio-a",
      projectId: "proj-1",
      updatedAtMs: 5678,
    });
  });

  it("extracts custom.<slug>.* signals from frame.customOutputs in 1:1 parity with Python osc_publisher", () => {
    const frame = {
      customOutputs: {
        "custom-temporal:snap-v1": {
          engineId: "custom-temporal:snap-v1",
          label: "snap",
          scalar: 0.91,
          labels: ["snap"],
          raw: {
            probs: { idle: 0.09, snap: 0.91 },
            confidence: 0.91,
            activeEvent: "snap",
            eventSeq: 4,
          },
        },
      },
    } as unknown as SpatialFrame;
    const raw = extractRawCanonicalSignals(frame);
    expect(raw["custom.snap-v1.idle"]).toBeCloseTo(0.09);
    expect(raw["custom.snap-v1.snap"]).toBeCloseTo(0.91);
    expect(raw["custom.snap-v1.confidence"]).toBeCloseTo(0.91);
    expect(raw["custom.snap-v1.active"]).toBe(1);
    expect(raw["custom.snap-v1.eventSeq"]).toBe(4);
  });
});
