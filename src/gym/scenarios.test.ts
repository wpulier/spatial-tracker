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
import { ALL_ARKIT_52_BLENDSHAPES, createEmptySpatialFrame, encodeUint8Base64 } from "../protocol";
import type { DepthPokeState } from "./scenarios/solo/depth-poke.scenario";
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

  it("solo-depth-poke requires hover-lock then real forward Z-push and NEVER auto-clicks on lateral hand entry", () => {
    ensureDefaultGymScenariosRegistered();
    const plugin = getGymScenario("solo-depth-poke")!;

    const makeDepthFrame = (opts: {
      wall?: number;
      torso?: number;
      leftPad?: number;
      topPad?: number;
      rightPad?: number;
    }) => {
      const w = 64;
      const h = 36;
      const grid = new Uint8Array(w * h);
      const wallByte = Math.round((opts.wall ?? 0.15) * 255);
      const torsoByte = Math.round((opts.torso ?? 0.62) * 255);
      grid.fill(wallByte);

      // Sitting torso region in center-bottom (~25% of frame, outside LEFT/TOP/RIGHT pads)
      for (let y = Math.floor(h * 0.44); y < h; y++) {
        for (let x = Math.floor(w * 0.36); x <= Math.floor(w * 0.64); x++) {
          grid[y * w + x] = torsoByte;
        }
      }

      const paintPad = (nx: number, ny: number, depthVal?: number) => {
        if (depthVal === undefined) return;
        const b = Math.round(Math.max(0, Math.min(1, depthVal)) * 255);
        const cx = Math.round(nx * (w - 1));
        const cy = Math.round(ny * (h - 1));
        for (let dy = -3; dy <= 3; dy++) {
          for (let dx = -4; dx <= 4; dx++) {
            const px = cx + dx;
            const py = cy + dy;
            if (px >= 0 && px < w && py >= 0 && py < h) {
              grid[py * w + px] = b;
            }
          }
        }
      };
      paintPad(0.22, 0.5, opts.leftPad);
      paintPad(0.5, 0.25, opts.topPad);
      paintPad(0.78, 0.5, opts.rightPad);

      const frame = createEmptySpatialFrame("native-ane", true);
      frame.depth = {
        width: w,
        height: h,
        gridBase64: encodeUint8Base64(grid),
        mode: "relative",
        subjectDepthNorm: opts.torso ?? 0.62,
        subjectDepthM: null,
        nearM: null,
        farM: null,
        engineId: "backend:da2-coreml",
      };
      return frame;
    };

    const st = plugin.createState() as DepthPokeState;
    let t = 1000;
    const stepWith = (
      opts: Parameters<typeof makeDepthFrame>[0],
      extra?: { depthPokeDelta?: number; depthPokeRecalSeq?: number },
    ) => {
      t += 60;
      return plugin.step(st, makeDepthFrame(opts), {
        dtSec: 0.06,
        nowMs: t,
        tableLocked: false,
        mattingBackdrop: "checker",
        darkRoomBoost: false,
        depthPokeDelta: extra?.depthPokeDelta ?? 0.14,
        depthPokeRecalSeq: extra?.depthPokeRecalSeq ?? 0,
      });
    };

    // 1. Empty room + sitting torso at 62%: NEVER auto-clicks
    for (let i = 0; i < 10; i++) stepWith({ wall: 0.15, torso: 0.62 });
    expect(st.hits).toBe(0);
    expect(st.phase).toBe("waiting");
    expect(st.bodyPlaneDepth).toBeCloseTo(0.62, 1);

    // 2. Hand slides laterally into LEFT Z-PAD at resting depth (including temporal filter ramp 0.52 -> 0.68):
    //    MUST settle into "hovering" and NEVER auto-click even across 20 resting frames!
    stepWith({ leftPad: 0.54 });
    expect(st.phase).toBe("settling");
    stepWith({ leftPad: 0.66 });
    stepWith({ leftPad: 0.68 });
    for (let i = 0; i < 20; i++) {
      stepWith({ leftPad: 0.68 + (i % 2 === 0 ? 0.01 : -0.01) });
    }
    expect(st.hits).toBe(0);
    expect(st.phase).toBe("hovering");
    expect(st.hoverBaseline).toBeGreaterThan(0.64);
    expect(st.pushProgress).toBeLessThan(0.25);

    // 3. Real forward Z-push (+16% closer than hover baseline, even if relative depth slightly dips torso!)
    stepWith({ leftPad: 0.76, torso: 0.60 });
    expect(st.phase).toBe("pushing");
    expect(st.hits).toBe(0);
    // 2-frame debounce past click wall (0.68 + 0.14 = 0.82)
    stepWith({ leftPad: 0.84, torso: 0.58 });
    expect(st.hits).toBe(0);
    stepWith({ leftPad: 0.85, torso: 0.58 });
    expect(st.hits).toBe(1);
    expect(st.activeZone).toBe(1); // Advanced to TOP Z-PAD!

    // 4. Cooldown expires + moving hand sideways at resting depth into TOP Z-PAD MUST NOT auto-click
    for (let i = 0; i < 6; i++) stepWith({ torso: 0.62 }); // > 280ms cooldown
    for (let i = 0; i < 12; i++) stepWith({ torso: 0.62, topPad: 0.66 });
    expect(st.hits).toBe(1);
    expect(st.phase).toBe("hovering");

    // 5. Firm push sensitivity (+22%) blocks a shallow +12% push, while Light sensitivity (+9%) accepts it
    for (let i = 0; i < 4; i++) stepWith({ torso: 0.62, topPad: 0.78 }, { depthPokeDelta: 0.22 });
    expect(st.hits).toBe(1);
    stepWith({ torso: 0.62, topPad: 0.78 }, { depthPokeDelta: 0.09 });
    stepWith({ torso: 0.62, topPad: 0.79 }, { depthPokeDelta: 0.09 });
    expect(st.hits).toBe(2);
    expect(st.activeZone).toBe(2); // Advanced to RIGHT Z-PAD!

    // 6. Explicit Recalibrate Body Plane snaps bodyPlaneDepth to a new distance cleanly
    stepWith({ torso: 0.48, wall: 0.12 }, { depthPokeRecalSeq: 1 });
    expect(st.bodyPlaneDepth).toBeCloseTo(0.48, 1);
    expect(st.phase).toBe("waiting");
  });

  it("solo-depth-slice adapts Glass Wall relative to resting torso (no false shatter when seated close) and triggers on forward push", () => {
    const plugin = getGymScenario("solo-depth-slice");
    expect(plugin).toBeDefined();
    if (!plugin) return;

    const makeFlatCenterDepth = (centerVal: number) => {
      const w = 16;
      const h = 16;
      const grid = new Uint8Array(w * h);
      grid.fill(Math.round(centerVal * 255));
      const frame = createEmptySpatialFrame("native-ane", true);
      frame.depth = {
        width: w,
        height: h,
        gridBase64: encodeUint8Base64(grid),
        mode: "relative",
        subjectDepthNorm: centerVal,
        subjectDepthM: null,
        nearM: null,
        farM: null,
        engineId: "backend:da2-coreml",
      };
      return frame;
    };

    const st = plugin.createState() as {
      glassDepth: number;
      glassThreshold: number;
      glassBroken: boolean;
      glassHits: number;
    };
    let t = 1000;
    const stepAt = (d: number) => {
      t += 60;
      return plugin.step(st, makeFlatCenterDepth(d), {
        dtSec: 0.06,
        nowMs: t,
        tableLocked: false,
        mattingBackdrop: "checker",
        darkRoomBoost: false,
      });
    };

    // 1. Seated close to camera (chest at 0.76 > old hardcoded 0.74!) -> settles cleanly with 0 false shatters
    for (let i = 0; i < 10; i++) stepAt(0.76);
    expect(st.glassBroken).toBe(false);
    expect(st.glassHits).toBe(0);
    expect(st.glassThreshold).toBeGreaterThanOrEqual(0.88);

    // 2. Deliberate forward hand push past calibrated glass wall (0.93) -> shatters cleanly once!
    stepAt(0.93);
    expect(st.glassBroken).toBe(true);
    expect(st.glassHits).toBe(1);

    // 3. Pull hand back to resting torso (0.76) -> unlatches cleanly
    stepAt(0.76);
    expect(st.glassBroken).toBe(false);
    expect(st.glassHits).toBe(1);
  });
});
