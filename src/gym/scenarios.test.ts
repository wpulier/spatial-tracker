import { describe, expect, it } from "vitest";
import { BUILTIN_STACKS } from "../core/defaults-store";
import { BUILTIN_DIMENSIONS, getCategoryDimensions } from "../core/dimensions";
import {
  BUILTIN_CATEGORIES,
  getCategoryGymIds,
  getGesturePrimitive,
  getGymScenario,
} from "../core/registry";
import { extractExtendedHandSignals } from "../processors/hand-anatomy";
import { VALIDATION_SCENARIOS } from "../processors/scenarios-multimodal";
import { ALL_ARKIT_52_BLENDSHAPES, createEmptySpatialFrame } from "../protocol";
import { POSE_LINKS_AV } from "./helpers";
import {
  ALL_BUILTIN_GYM_SCENARIOS,
  ensureDefaultGymScenariosRegistered,
  getOrFallbackGymScenario,
  resolveGymScenarioId,
} from "./index";

describe("Modular GymScenarioPlugin registry", () => {
  it("registers a dedicated Solo Gym game for every single built-in category", () => {
    ensureDefaultGymScenariosRegistered();
    for (const cat of BUILTIN_CATEGORIES) {
      const plugin = getGymScenario(cat.soloGymId);
      expect(plugin, `Missing Solo Gym plugin for category "${cat.id}" (${cat.soloGymId})`).toBeDefined();
      expect(plugin?.kind).toBe("solo");
      expect(plugin?.categories).toContain(cat.id);
    }
  });

  it("registers a Stacked Gym game for every built-in Stack Default", () => {
    ensureDefaultGymScenariosRegistered();
    for (const stack of BUILTIN_STACKS) {
      const plugin = getGymScenario(stack.gymScenarioId);
      expect(plugin, `Missing Stacked Gym plugin for stack "${stack.id}" (${stack.gymScenarioId})`).toBeDefined();
      expect(plugin?.kind).toBe("stacked");
    }
  });

  it("preserves 100% backward compatibility for all 12 legacy ValidationScenarioIds", () => {
    ensureDefaultGymScenariosRegistered();
    for (const legacy of VALIDATION_SCENARIOS) {
      const resolvedId = resolveGymScenarioId(legacy.id);
      const plugin = getGymScenario(resolvedId);
      expect(plugin, `Legacy scenario "${legacy.id}" failed to resolve to a plugin`).toBeDefined();
    }
  });

  it("steps every registered Solo and Stacked Gym plugin cleanly on empty and custom frames", () => {
    ensureDefaultGymScenariosRegistered();
    const frame = createEmptySpatialFrame("webcam", true);
    frame.customOutputs = {
      "heart-rate": {
        label: "72 BPM",
        scalar: 72,
        scalarUnit: "bpm",
        boxes: [{ x: 0.2, y: 0.2, w: 0.3, h: 0.3, label: "Face ROI", score: 0.94 }],
      },
    };

    for (const plugin of ALL_BUILTIN_GYM_SCENARIOS) {
      const state = plugin.createState();
      const res = plugin.step(state, frame, {
        dtSec: 0.016,
        nowMs: 1000,
        tableLocked: false,
        mattingBackdrop: "checker",
        darkRoomBoost: false,
        customCategoryId: "heart-rate",
      });
      expect(typeof res.statusLine).toBe("string");
      expect(res.statusLine.length).toBeGreaterThan(0);
    }

    // Dynamic fallback for unknown solo/stack IDs
    expect(getOrFallbackGymScenario("solo-unknown-cat").id).toBe("solo-custom");
    expect(getOrFallbackGymScenario("stack-unknown-id").id).toBe("stack-custom");
  });

  it("registers a real dedicated GymScenarioPlugin for EVERY single CapabilityDimensionDef (zero solo-custom fallback) and caps categories at <= 4 pills", () => {
    ensureDefaultGymScenariosRegistered();
    expect(BUILTIN_DIMENSIONS.length).toBeGreaterThanOrEqual(51);
    for (const dim of BUILTIN_DIMENSIONS) {
      const plugin = getGymScenario(dim.gymScenarioId);
      expect(
        plugin,
        `Dimension "${dim.id}" points to unregistered gymScenarioId "${dim.gymScenarioId}"`,
      ).toBeDefined();
      expect(plugin?.id).not.toBe("solo-custom");
      expect(plugin?.kind).toBe("solo");
    }
    for (const cat of BUILTIN_CATEGORIES) {
      const dims = getCategoryDimensions(cat.id);
      expect(
        dims.length,
        `Category "${cat.id}" has ${dims.length} Experiment pills (max 4 allowed)`,
      ).toBeLessThanOrEqual(4);
      const ids = getCategoryGymIds(cat);
      expect(ids.length).toBeGreaterThanOrEqual(1);
      for (const id of ids) {
        expect(getGymScenario(id), `Category ${cat.id} lens ${id} missing`).toBeDefined();
      }
    }
    // Every declarative soloActionBindings primitive MUST exist in BUILTIN_GESTURE_PRIMITIVES
    for (const plugin of ALL_BUILTIN_GYM_SCENARIOS) {
      if (!plugin.soloActionBindings) continue;
      for (const [actionId, binding] of Object.entries(plugin.soloActionBindings)) {
        if (!binding) continue;
        expect(
          getGesturePrimitive(binding.primitiveId),
          `Plugin "${plugin.id}" action "${actionId}" references unknown primitive "${binding.primitiveId}"`,
        ).toBeDefined();
      }
    }
  });

  it("enforces zero-trust blendshape honesty in 52-Blendshape Studio (Vision 10-muscle proxy vs MediaPipe 52 native)", () => {
    ensureDefaultGymScenariosRegistered();
    const plugin = getGymScenario("solo-face-expressions")!;
    const stepCtx = {
      dtSec: 0.016,
      nowMs: 2000,
      tableLocked: false,
      mattingBackdrop: "checker" as const,
      darkRoomBoost: false,
    };

    // Apple Vision 10-muscle proxy MUST report strictly 10/52 supported, never fake 52/52
    const visionFrame = createEmptySpatialFrame("native-ane", true);
    visionFrame.face = {
      center: { x: 0.5, y: 0.45 },
      scaleNorm: 0.25,
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
      expressionSource: "vision-76",
      supportedBlendshapes: [
        "eyeBlinkLeft", "eyeBlinkRight", "jawOpen", "mouthSmileLeft", "mouthSmileRight",
        "mouthPucker", "browOuterUpLeft", "browOuterUpRight", "browInnerUp", "browDownLeft",
      ],
      blendshapes: { mouthSmileLeft: 0.8, mouthSmileRight: 0.8 },
    };
    const stVision = plugin.createState() as { supportedCount: number; expressionSource: string | null };
    plugin.step(stVision, visionFrame, stepCtx);
    expect(stVision.supportedCount).toBe(10);
    expect(stVision.expressionSource).toBe("vision-76");

    // MediaPipe native 52 ARKit blendshapes reports 52/52
    const mpFrame = createEmptySpatialFrame("webcam", true);
    const fullBs: Record<string, number> = {};
    for (const k of ALL_ARKIT_52_BLENDSHAPES) fullBs[k] = 0.2;
    mpFrame.face = {
      center: { x: 0.5, y: 0.45 },
      scaleNorm: 0.25,
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
      expressionSource: "arkit-52",
      supportedBlendshapes: ALL_ARKIT_52_BLENDSHAPES,
      blendshapes: fullBs,
    };
    const stMp = plugin.createState() as { supportedCount: number; expressionSource: string | null };
    plugin.step(stMp, mpFrame, stepCtx);
    expect(stMp.supportedCount).toBe(52);
    expect(stMp.expressionSource).toBe("arkit-52");
  });

  it("extracts 4-finger chord distances, wrist roll, anatomical PIP/DIP flexion & wires all 16 Apple Vision 3D bones", () => {
    const lms = Array.from({ length: 21 }, (_, i) => ({
      x: 0.5 + (i % 4) * 0.03,
      y: 0.7 - Math.floor(i / 4) * 0.06,
      z: 0,
    }));
    const ext = extractExtendedHandSignals({
      id: "h-test",
      handedness: "Right",
      score: 0.95,
      landmarks: lms,
      pinchDistance: 0.05,
      openness: 0.8,
      palmCenter: { x: 0.5, y: 0.55 },
      indexTip: lms[8],
      scaleNorm: 0.14,
    });
    expect(ext.pinchDistances.index).toBeGreaterThanOrEqual(0);
    expect(ext.pinchDistances.pinky).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(ext.wristRollDeg)).toBe(true);
    expect(ext.fingerFlexionDeg.index.pip).toBeGreaterThanOrEqual(0);
    expect(ext.fingerFlexionDeg.pinky.dip).toBeGreaterThanOrEqual(0);

    // Exact 16-bone Apple Vision 17-joint topology covers right-leg indices 14..16!
    expect(POSE_LINKS_AV.length).toBe(16);
    const flatIndices = new Set(POSE_LINKS_AV.flat());
    expect(flatIndices.has(14)).toBe(true);
    expect(flatIndices.has(15)).toBe(true);
    expect(flatIndices.has(16)).toBe(true);
  });
});
