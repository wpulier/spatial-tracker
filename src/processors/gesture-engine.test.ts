import { describe, expect, it } from "vitest";
import { BUILTIN_STACKS } from "../core/defaults-store";
import { detectBindingConflicts } from "../core/registry";
import {
  BUILTIN_UX_PROFILES,
  DEFAULT_CALIBRATION,
  DEFAULT_UX_PROFILE,
  type SpatialFace,
  type SpatialHand,
  type SpatialLandmark,
  type UxProfileConfig,
} from "../protocol";
import { buildSpatialHandFromLandmarks, SpatialGestureEngine } from "./gesture-engine";

function makeHand(opts: {
  cx: number;
  cy: number;
  open?: boolean;
  fist?: boolean;
  pointOnly?: boolean;
  pinchDist?: number;
  id?: string;
  engineId?: string;
  handedness?: "Left" | "Right";
  mirrorX?: boolean;
}): SpatialHand {
  const {
    cx,
    cy,
    open = false,
    fist = false,
    pointOnly = false,
    pinchDist = 0.11,
    id = "h1",
    engineId = "backend:apple-vision-hands",
    handedness = "Right",
    mirrorX = true,
  } = opts;
  const s = 0.12;
  // Physical right palm facing camera in mirrored view -> indexMcp left of pinkyMcp
  const palmSign = (handedness === "Right" ? -1 : 1) * (mirrorX ? 1 : -1);
  const pts: SpatialLandmark[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  pts[0] = { x: cx, y: cy + s, z: 0 };

  const mcpOffsets = [
    { idx: 5, xOff: palmSign * 0.32, straight: !fist },
    { idx: 9, xOff: palmSign * 0.08, straight: open || (!fist && !pointOnly) },
    { idx: 13, xOff: -palmSign * 0.14, straight: open },
    { idx: 17, xOff: -palmSign * 0.34, straight: open },
  ];

  for (const f of mcpOffsets) {
    const mx = cx + f.xOff * s;
    const my = cy;
    pts[f.idx] = { x: mx, y: my, z: 0 };
    if (f.straight) {
      pts[f.idx + 1] = { x: mx, y: my - s * 0.36, z: 0 };
      pts[f.idx + 2] = { x: mx, y: my - s * 0.65, z: 0 };
      pts[f.idx + 3] = { x: mx, y: my - s * 0.95, z: 0 };
    } else {
      pts[f.idx + 1] = { x: mx, y: my - s * 0.1, z: 0 };
      pts[f.idx + 2] = { x: mx, y: my + s * 0.18, z: 0 };
      pts[f.idx + 3] = { x: mx, y: my + s * 0.38, z: 0 };
    }
  }

  pts[1] = { x: cx + palmSign * s * 0.35, y: cy + s * 0.55, z: 0 };
  pts[2] = { x: cx + palmSign * s * 0.5, y: cy + s * 0.3, z: 0 };
  pts[3] = { x: cx + palmSign * s * 0.52, y: cy + s * 0.06, z: 0 };
  pts[4] = { x: pts[8].x + palmSign * pinchDist * 0.56, y: pts[8].y, z: 0 };

  return buildSpatialHandFromLandmarks({
    id,
    handedness,
    score: 0.96,
    landmarks: pts,
    mirrorX: false, // already placed in display space
    aspectRatio: 16 / 9,
    engineId,
  });
}

describe("SpatialGestureEngine v2 (Temporal FSM, Zero Point->Fist Collision, Heisenberg & Lookback Throw)", () => {
  it("never lets Index Pointing hijack Closed Fist (grab-pan) and tracks smooth pointer", () => {
    const engine = new SpatialGestureEngine();
    const indexProfile: UxProfileConfig = {
      ...DEFAULT_UX_PROFILE,
      bindings: { ...DEFAULT_UX_PROFILE.bindings, aim: "index-ray", pan: "fist-drag" },
    };

    let last = engine.update({
      hands: [makeHand({ cx: 0.5, cy: 0.5, pointOnly: true })],
      timestampMs: 100,
      uxProfile: indexProfile,
    });
    for (let t = 120; t <= 260; t += 20) {
      last = engine.update({
        hands: [makeHand({ cx: 0.5 + (t - 120) * 0.0005, cy: 0.48, pointOnly: true })],
        timestampMs: t,
        uxProfile: indexProfile,
      });
      expect(last.gesture).not.toBe("grab-pan");
    }
    expect(last.gesture).toBe("point");
    expect(last.pointer).not.toBeNull();
  });

  it("stabilizes cursor with 60ms Heisenberg pre-pinch freeze so pinch drift never misses target", () => {
    const engine = new SpatialGestureEngine();
    // Steady aim at (0.5, 0.5) for 160ms
    for (let t = 0; t <= 160; t += 20) {
      engine.update({
        hands: [makeHand({ cx: 0.5, cy: 0.5, open: true, pinchDist: 0.14 })],
        timestampMs: t,
      });
    }
    const aimBeforePinch = engine.update({
      hands: [makeHand({ cx: 0.5, cy: 0.5, open: true, pinchDist: 0.14 })],
      timestampMs: 180,
    }).pointer!;

    // Finger dips downward (+0.08 y!) while closing pinch -> cursor stays frozen near pre-pinch aim!
    engine.update({
      hands: [makeHand({ cx: 0.5, cy: 0.54, open: true, pinchDist: 0.055 })],
      timestampMs: 200,
    });
    engine.update({
      hands: [makeHand({ cx: 0.5, cy: 0.58, open: true, pinchDist: 0.012 })],
      timestampMs: 220,
    });
    const clicked = engine.update({
      hands: [makeHand({ cx: 0.5, cy: 0.58, open: true, pinchDist: 0.01 })],
      timestampMs: 255,
    });
    expect(clicked.primaryTapSeq).toBe(1);
    expect(clicked.diagnostics?.heisenbergFrozen).toBe(true);
    expect(Math.abs((clicked.pointer?.y ?? 0) - aimBeforePinch.y)).toBeLessThan(0.04);
  });

  it("applies conditional silent <=50ms bimanual skew guard ONLY when Hand 2 is closing toward a pinch (zero Connecting Zoom stall)", () => {
    const engine = new SpatialGestureEngine();
    const hLOpen = makeHand({ id: "L", handedness: "Left", cx: 0.36, cy: 0.5, open: true, pinchDist: 0.14 });
    const hROpen = makeHand({ id: "R", handedness: "Right", cx: 0.64, cy: 0.5, open: true, pinchDist: 0.14 });

    // Both hands visible casually -> MUST stay idle (zero Midas Touch!)
    const idleTwo = engine.update({ hands: [hLOpen, hROpen], timestampMs: 100 });
    expect(idleTwo.gesture).toBe("idle");
    expect(idleTwo.scaleVelocity).toBe(0);

    // Hand 1 pinches while Hand 2 is actively closing toward a pinch (pinchDist 0.14 -> 0.08 -> 0.01)
    // -> silent <=50ms skew guard holds Hand 1 with 0 phantom clicks & connection: null (NO "Connecting Zoom…"!)
    const hLPinch = makeHand({ id: "L", handedness: "Left", cx: 0.36, cy: 0.5, open: true, pinchDist: 0.01 });
    const hRClosing = makeHand({ id: "R", handedness: "Right", cx: 0.64, cy: 0.5, open: true, pinchDist: 0.08 });
    const hRPinch = makeHand({ id: "R", handedness: "Right", cx: 0.64, cy: 0.5, open: true, pinchDist: 0.01 });

    const skew1 = engine.update({ hands: [hLPinch, hRClosing], timestampMs: 140 });
    const skew2 = engine.update({ hands: [hLPinch, hRClosing], timestampMs: 165 });
    expect(skew1.primaryTapSeq).toBe(0);
    expect(skew2.primaryTapSeq).toBe(0);
    expect(skew2.diagnostics?.bimanualGraceActive).toBe(true);
    expect(skew2.connection).toBeNull();

    // Hand 2 joins pinch -> immediate 0ms 2-Hand Zoom lock & spread!
    const locked0 = engine.update({ hands: [hLPinch, hRPinch], timestampMs: 190 });
    expect(locked0.gesture).toBe("two-hand-scale");
    expect(locked0.connection?.phase).toBe("locked");
    const zoomed = engine.update({
      hands: [
        makeHand({ id: "L", handedness: "Left", cx: 0.24, cy: 0.5, open: true, pinchDist: 0.01 }),
        makeHand({ id: "R", handedness: "Right", cx: 0.76, cy: 0.5, open: true, pinchDist: 0.01 }),
      ],
      timestampMs: 230,
    });
    expect(zoomed.primaryTapSeq).toBe(0);
    expect(zoomed.gesture).toBe("two-hand-scale");
    expect(zoomed.scaleVelocity).toBeGreaterThan(0.05);
  });

  it("emits 1:1 panDelta on true 4-finger fist drag and shields post-release transition for 160ms", () => {
    const engine = new SpatialGestureEngine();
    // Hold 4-finger fist through 95ms arming dwell
    engine.update({ hands: [makeHand({ cx: 0.5, cy: 0.5, fist: true })], timestampMs: 100 });
    const latched = engine.update({
      hands: [makeHand({ cx: 0.5, cy: 0.5, fist: true })],
      timestampMs: 210,
      calibration: DEFAULT_CALIBRATION,
    });
    expect(latched.gesture).toBe("grab-pan");

    // Drag right -> crisp direct 1:1 panDelta!
    const dragged = engine.update({
      hands: [makeHand({ cx: 0.62, cy: 0.44, fist: true })],
      timestampMs: 245,
      calibration: DEFAULT_CALIBRATION,
    });
    expect(dragged.gesture).toBe("grab-pan");
    expect(dragged.panDelta?.x ?? 0).toBeGreaterThan(0.1);
    expect(dragged.panDelta?.y ?? 0).toBeLessThan(-0.05);

    // Release fist into pointing/open hand -> shielded by 160ms cooldown (no flash to point/pinch!)
    const released = engine.update({
      hands: [makeHand({ cx: 0.62, cy: 0.44, pointOnly: true })],
      timestampMs: 280,
    });
    expect(released.gesture).toBe("idle");
    expect(released.diagnostics?.fsmState).toBe("cooldown");
    expect(released.primaryTapSeq).toBe(0);
  });

  it("distinguishes ballistic throw (50ms lookback velocity) from gentle soft drop when carrying an object", () => {
    const engine = new SpatialGestureEngine();
    const hitGrab = { hoveringGrabbable: true };

    // Grab object via pinch while hovering it
    engine.update({
      hands: [makeHand({ cx: 0.3, cy: 0.6, open: true, pinchDist: 0.01 })],
      timestampMs: 100,
      hitContext: hitGrab,
    });
    const grabbed = engine.update({
      hands: [makeHand({ cx: 0.3, cy: 0.6, open: true, pinchDist: 0.01 })],
      timestampMs: 140,
      hitContext: hitGrab,
    });
    expect(grabbed.grabActive).toBe(true);

    // Accelerate swiftly up-right across 120ms, then decelerate on final frame as fingers open
    const path = [
      { t: 170, x: 0.36, y: 0.55 },
      { t: 200, x: 0.45, y: 0.48 },
      { t: 230, x: 0.56, y: 0.39 },
      { t: 260, x: 0.61, y: 0.35 },
    ];
    for (const p of path) {
      engine.update({
        hands: [makeHand({ cx: p.x, cy: p.y, open: true, pinchDist: 0.01 })],
        timestampMs: p.t,
        hitContext: hitGrab,
      });
    }

    // Release fingers after hand slows down -> 50ms lookback captures true ballistic throw velocity!
    const thrown = engine.update({
      hands: [makeHand({ cx: 0.615, cy: 0.35, open: true, pinchDist: 0.14 })],
      timestampMs: 290,
      hitContext: hitGrab,
    });
    expect(thrown.grabActive).toBe(false);
    expect(thrown.throwEvent?.isThrow).toBe(true);
    expect(thrown.throwEvent?.velocity.x ?? 0).toBeGreaterThan(0.8);
    expect(thrown.throwEvent?.velocity.y ?? 0).toBeLessThan(-0.5);
  });

  it("supports VisionOS Eye-Gaze Aiming + Relaxed Pinch even with hands-free gaze steering", () => {
    const engine = new SpatialGestureEngine();
    const visionProfile = BUILTIN_UX_PROFILES.find((p) => p.id === "visionos-gaze")!;
    const gazeFace: SpatialFace = {
      center: { x: 0.5, y: 0.45 },
      scaleNorm: 0.24,
      yawDeg: 8,
      pitchDeg: -4,
      rollDeg: 0,
      gaze: { yawDeg: 10, pitchDeg: -4, screenNorm: { x: 0.72, y: 0.34 }, confidence: 0.92 },
      engineId: "browser:mediapipe-face",
    };

    const res = engine.update({
      hands: [],
      face: gazeFace,
      timestampMs: 100,
      uxProfile: visionProfile,
    });
    expect(res.active).toBe(true);
    expect(res.gesture).toBe("point");
    expect(res.pointer?.x).toBeCloseTo(0.72, 1);
    expect(res.pointer?.y).toBeCloseTo(0.34, 1);

    // Relaxed hand resting low in lap (y=0.91 > restZoneBottomY 0.86) can still pinch-select in VisionOS Eye-Gaze!
    const lapHandOpen = makeHand({ cx: 0.5, cy: 0.91, open: true, pinchDist: 0.14 });
    const lapHandPinch = makeHand({ cx: 0.5, cy: 0.91, open: true, pinchDist: 0.01 });
    engine.update({ hands: [lapHandOpen], face: gazeFace, timestampMs: 130, uxProfile: visionProfile });
    engine.update({ hands: [lapHandPinch], face: gazeFace, timestampMs: 160, uxProfile: visionProfile });
    engine.update({ hands: [lapHandPinch], face: gazeFace, timestampMs: 200, uxProfile: visionProfile });
    const lapRelease = engine.update({
      hands: [lapHandOpen],
      face: gazeFace,
      timestampMs: 240,
      uxProfile: visionProfile,
    });
    expect(lapRelease.primaryTapSeq).toBe(1);
    expect(lapRelease.pointer?.x).toBeCloseTo(0.72, 1);
  });

  it("bypasses Heisenberg click-freeze during continuousStrokeMode (Depth Brush painting)", () => {
    const engine = new SpatialGestureEngine();
    const brushCtx = { hoveringGrabbable: false, continuousStrokeMode: true };
    engine.update({
      hands: [makeHand({ cx: 0.35, cy: 0.5, open: true, pinchDist: 0.01 })],
      timestampMs: 100,
      hitContext: brushCtx,
    });
    const p1 = engine.update({
      hands: [makeHand({ cx: 0.35, cy: 0.5, open: true, pinchDist: 0.01 })],
      timestampMs: 140,
      hitContext: brushCtx,
    });
    engine.update({
      hands: [makeHand({ cx: 0.65, cy: 0.42, open: true, pinchDist: 0.01 })],
      timestampMs: 200,
      hitContext: brushCtx,
    });
    const p2 = engine.update({
      hands: [makeHand({ cx: 0.65, cy: 0.42, open: true, pinchDist: 0.01 })],
      timestampMs: 240,
      hitContext: brushCtx,
    });
    expect(p2.diagnostics?.heisenbergFrozen).toBe(false);
    expect((p2.pointer?.x ?? 0) - (p1.pointer?.x ?? 0)).toBeGreaterThan(0.18);
  });

  it("never stalls the cursor during relaxed pre-pinch approach and unfreezes on deliberate movement", () => {
    const engine = new SpatialGestureEngine();
    // Moving steadily toward target with fingers semi-relaxed (pinchDist 0.085 => moderate pinchStrength ~0.45)
    let res = engine.update({
      hands: [makeHand({ cx: 0.44, cy: 0.52, open: true, pinchDist: 0.085 })],
      timestampMs: 100,
    });
    res = engine.update({
      hands: [makeHand({ cx: 0.47, cy: 0.46, open: true, pinchDist: 0.082 })],
      timestampMs: 133,
    });
    res = engine.update({
      hands: [makeHand({ cx: 0.50, cy: 0.40, open: true, pinchDist: 0.08 })],
      timestampMs: 166,
    });
    // Must stay unfrozen so the pointer smoothly reaches the ring!
    expect(res.diagnostics?.heisenbergFrozen).toBe(false);
    expect(res.pointer?.y ?? 1).toBeLessThan(0.45);
  });

  it("centers Eye-Gaze on calibrated screen offset and fires dwell-hold only when hovering a target", () => {
    const engine = new SpatialGestureEngine();
    const eyeOnlyProfile = {
      ...DEFAULT_UX_PROFILE,
      bindings: { ...DEFAULT_UX_PROFILE.bindings, aim: "eye-gaze" as const, select: "dwell-hold" as const },
      enabledChannels: {
        aim: true,
        select: true,
        pan: false,
        zoom: false,
        grabThrow: false,
        close: false,
        walkDepth: false,
      },
    };
    const bezelOffsetFace = {
      center: { x: 0.5, y: 0.45 },
      scaleNorm: 0.24,
      yawDeg: 0,
      pitchDeg: -8,
      rollDeg: 0,
      gaze: { yawDeg: 0, pitchDeg: -8, screenNorm: { x: 0.54, y: 0.72 }, confidence: 0.92 },
      engineId: "browser:mediapipe-face",
    };

    // Calibrate straight-ahead neutral gaze over 400ms
    engine.startNeutralCalibration(100, 400);
    for (let t = 100; t <= 520; t += 40) {
      engine.update({
        hands: [],
        face: bezelOffsetFace,
        timestampMs: t,
        uxProfile: eyeOnlyProfile,
        hitContext: { hoveringTarget: false, suppressFreeSpaceDwell: true },
      });
    }
    const centered = engine.update({
      hands: [],
      face: bezelOffsetFace,
      timestampMs: 560,
      uxProfile: eyeOnlyProfile,
      hitContext: { hoveringTarget: false, suppressFreeSpaceDwell: true },
    });
    expect(centered.pointer?.x).toBeCloseTo(0.5, 1);

    // Verify leadInMs ignores top-right button glances before sampling the real center gaze
    const leadEngine = new SpatialGestureEngine();
    leadEngine.startNeutralCalibration(100, 400, 500);
    // During lead-in [100..600), user is still looking at top-right Center Eyes button (0.88, 0.08)
    for (let t = 100; t < 600; t += 50) {
      leadEngine.update({
        hands: [],
        face: {
          ...bezelOffsetFace,
          gaze: { yawDeg: 20, pitchDeg: 12, screenNorm: { x: 0.88, y: 0.08 }, confidence: 0.9 },
        },
        timestampMs: t,
        uxProfile: eyeOnlyProfile,
      });
    }
    // During sampling [600..1050], user looks at real center bezel offset (0.54, 0.72)
    for (let t = 600; t <= 1050; t += 50) {
      leadEngine.update({
        hands: [],
        face: bezelOffsetFace,
        timestampMs: t,
        uxProfile: eyeOnlyProfile,
      });
    }
    const leadCentered = leadEngine.update({
      hands: [],
      face: bezelOffsetFace,
      timestampMs: 1100,
      uxProfile: eyeOnlyProfile,
    });
    expect(leadCentered.pointer?.x).toBeCloseTo(0.5, 1);
    expect(leadCentered.pointer?.y).toBeCloseTo(0.5, 1);
    expect(centered.pointer?.y).toBeCloseTo(0.5, 1);

    // Holding in empty space for 800ms must NOT spam a miss click!
    let freeRes = centered;
    for (let t = 600; t <= 1400; t += 100) {
      freeRes = engine.update({
        hands: [],
        face: bezelOffsetFace,
        timestampMs: t,
        uxProfile: eyeOnlyProfile,
        hitContext: { hoveringTarget: false, suppressFreeSpaceDwell: true },
      });
    }
    expect(freeRes.primaryTapSeq).toBe(0);

    // Holding on a hovered target for 600ms fires a clean dwell click!
    let hitRes = freeRes;
    for (let t = 1500; t <= 2150; t += 100) {
      hitRes = engine.update({
        hands: [],
        face: bezelOffsetFace,
        timestampMs: t,
        uxProfile: eyeOnlyProfile,
        hitContext: { hoveringTarget: true, suppressFreeSpaceDwell: true },
      });
    }
    expect(hitRes.primaryTapSeq).toBe(1);
  });

  it("supports Open Hand Aim + Depth Map Push Select with zero clash against 1-Hand Pinch Drag", () => {
    const engine = new SpatialGestureEngine();
    const depthProfile = BUILTIN_UX_PROFILES.find((p) => p.id === "open-hand-depth")!;
    const makeDepthField = (val01: number) => {
      const bytes = new Uint8Array(16).fill(Math.round(val01 * 255));
      return {
        width: 4,
        height: 4,
        gridBase64: Buffer.from(bytes).toString("base64"),
        mode: "relative" as const,
        subjectDepthNorm: val01,
        engineId: "backend:video-depth-anything",
      };
    };

    // Establish open-hand resting depth baseline at 0.32
    for (let t = 0; t <= 160; t += 40) {
      engine.update({
        hands: [makeHand({ cx: 0.5, cy: 0.5, open: true, pinchDist: 0.14 })],
        depth: makeDepthField(0.32),
        timestampMs: t,
        uxProfile: depthProfile,
      });
    }
    const aimFrame = engine.update({
      hands: [makeHand({ cx: 0.5, cy: 0.5, open: true, pinchDist: 0.14 })],
      depth: makeDepthField(0.32),
      timestampMs: 200,
      uxProfile: depthProfile,
    });
    expect(aimFrame.gesture).toBe("point");
    expect(aimFrame.primaryTapSeq).toBe(0);

    // Push open hand forward in Depth Map (0.32 -> 0.54) -> fires clean Depth Push click!
    let pushed = aimFrame;
    for (let t = 240; t <= 360; t += 40) {
      pushed = engine.update({
        hands: [makeHand({ cx: 0.5, cy: 0.5, open: true, pinchDist: 0.14 })],
        depth: makeDepthField(0.54),
        timestampMs: t,
        uxProfile: depthProfile,
      });
    }
    expect(pushed.primaryTapSeq).toBe(1);

    // Holding forward must NOT double-click
    const heldForward = engine.update({
      hands: [makeHand({ cx: 0.5, cy: 0.5, open: true, pinchDist: 0.14 })],
      depth: makeDepthField(0.55),
      timestampMs: 420,
      uxProfile: depthProfile,
    });
    expect(heldForward.primaryTapSeq).toBe(1);
  });

  it("accumulates exact frame-rate-independent 10x / 30x / 100x progressive zoom via scaleDeltaLog across 15fps and 60fps and supports ratchet composability", () => {
    const faceRef: SpatialFace = {
      center: { x: 0.5, y: 0.45 },
      scaleNorm: 0.2, // 1 head-width = 0.20 viewport units; shoulder-width (2.2h) = 0.44
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
    };

    const runPull = (fps: number, targetSpanIncrease: number): number => {
      const eng = new SpatialGestureEngine();
      const dtMs = 1000 / fps;
      let t = 100;
      const startSpan = 0.18;

      // Latch two-hand pinch across 120ms
      for (let i = 0; i < Math.ceil(140 / dtMs); i++) {
        eng.update({
          hands: [
            makeHand({ id: "L", handedness: "Left", cx: 0.5 - startSpan / 2, cy: 0.5, open: true, pinchDist: 0.01 }),
            makeHand({ id: "R", handedness: "Right", cx: 0.5 + startSpan / 2, cy: 0.5, open: true, pinchDist: 0.01 }),
          ],
          face: faceRef,
          timestampMs: t,
          calibration: DEFAULT_CALIBRATION,
        });
        t += dtMs;
      }

      // Pull smoothly out by targetSpanIncrease over 600ms
      let totalLogZoom = 0;
      const steps = Math.max(4, Math.round(600 / dtMs));
      for (let i = 1; i <= steps; i++) {
        const span = startSpan + (targetSpanIncrease * i) / steps;
        const out = eng.update({
          hands: [
            makeHand({ id: "L", handedness: "Left", cx: 0.5 - span / 2, cy: 0.5, open: true, pinchDist: 0.01 }),
            makeHand({ id: "R", handedness: "Right", cx: 0.5 + span / 2, cy: 0.5, open: true, pinchDist: 0.01 }),
          ],
          face: faceRef,
          timestampMs: t,
          calibration: DEFAULT_CALIBRATION,
        });
        totalLogZoom += out.scaleDeltaLog ?? 0;
        t += dtMs;
      }
      return Math.exp(totalLogZoom);
    };

    // Head-width pull (0.20) hits ~30x identically at both 15fps and 60fps!
    const head15 = runPull(15, 0.2);
    const head60 = runPull(60, 0.2);
    expect(head15).toBeGreaterThan(24);
    expect(head15).toBeLessThan(36);
    expect(head60).toBeGreaterThan(24);
    expect(head60).toBeLessThan(36);
    expect(Math.abs(head15 - head60)).toBeLessThan(2.5);

    // Shoulder-width pull (0.44 = 2.2 head widths) hits ~100x cleanly!
    const shoulder60 = runPull(60, 0.44);
    expect(shoulder60).toBeGreaterThan(85);
    expect(shoulder60).toBeLessThan(118);

    // Small pull (0.09 = 0.45 head widths) hits ~10x cleanly!
    const small60 = runPull(60, 0.09);
    expect(small60).toBeGreaterThan(8);
    expect(small60).toBeLessThan(12.5);
  });

  it("never lets Open-Palm Hold hijack Open-Hand Aim over 900ms in default Sky Navigation", () => {
    const engine = new SpatialGestureEngine();
    // Arm Aim cleanly (40ms dwell)
    engine.update({
      hands: [makeHand({ cx: 0.45, cy: 0.5, open: true, pinchDist: 0.14 })],
      timestampMs: 60,
    });
    let last = engine.update({
      hands: [makeHand({ cx: 0.45, cy: 0.5, open: true, pinchDist: 0.14 })],
      timestampMs: 110,
    });
    expect(last.gesture).toBe("point");

    let dropsToIdle = 0;
    for (let t = 140; t <= 1040; t += 30) {
      const driftX = 0.45 + Math.sin((t - 110) / 140) * 0.04;
      last = engine.update({
        hands: [makeHand({ cx: driftX, cy: 0.49, open: true, pinchDist: 0.14 })],
        timestampMs: t,
      });
      if (last.gesture === "idle") dropsToIdle += 1;
    }
    expect(dropsToIdle).toBe(0);
    expect(last.dismissSeq).toBe(0);
    expect(last.gesture).toBe("point");
  });

  it("emits physical Zoom Band connection, survives 100ms dropout & edge-pull with 0 jump on recovery, and escapes when both hands drop low", () => {
    const engine = new SpatialGestureEngine();
    const faceRef: SpatialFace = {
      center: { x: 0.5, y: 0.45 },
      scaleNorm: 0.2,
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
    };

    // Establish two-hand pinch connection immediately on Frame 0 (0ms, zero "Connecting Zoom…")
    let out = engine.update({
      hands: [
        makeHand({ id: "L", handedness: "Left", cx: 0.38, cy: 0.5, open: true, pinchDist: 0.01 }),
        makeHand({ id: "R", handedness: "Right", cx: 0.62, cy: 0.5, open: true, pinchDist: 0.01 }),
      ],
      face: faceRef,
      timestampMs: 100,
    });
    expect(out.connection?.topology).toBe("span");
    expect(out.connection?.phase).toBe("locked");
    expect(out.gesture).toBe("two-hand-scale");

    // Latch connected phase across 120ms
    for (let t = 140; t <= 260; t += 30) {
      out = engine.update({
        hands: [
          makeHand({ id: "L", handedness: "Left", cx: 0.36, cy: 0.5, open: true, pinchDist: 0.01 }),
          makeHand({ id: "R", handedness: "Right", cx: 0.64, cy: 0.5, open: true, pinchDist: 0.01 }),
        ],
        face: faceRef,
        timestampMs: t,
      });
    }
    expect(out.gesture).toBe("two-hand-scale");
    expect(out.connection?.topology).toBe("span");
    expect(out.connection?.phase).toBe("locked");
    expect(out.connection?.coordSpace).toBe("camera");
    expect(out.connection?.pointB).not.toBeNull();

    // Pull wide into frame edges (x = 0.06 & 0.94, normally inside inRestZone!) -> stays connected!
    const wideEdge = engine.update({
      hands: [
        makeHand({ id: "L", handedness: "Left", cx: 0.06, cy: 0.5, open: true, pinchDist: 0.01 }),
        makeHand({ id: "R", handedness: "Right", cx: 0.94, cy: 0.5, open: true, pinchDist: 0.01 }),
      ],
      face: faceRef,
      timestampMs: 300,
    });
    expect(wideEdge.gesture).toBe("two-hand-scale");
    expect(wideEdge.connection?.phase).toBe("locked");

    // 100ms single-hand occlusion dropout -> holds connection in "grace" with zero snap-to-idle!
    const dropout = engine.update({
      hands: [
        makeHand({ id: "L", handedness: "Left", cx: 0.14, cy: 0.5, open: true, pinchDist: 0.01 }),
      ],
      face: faceRef,
      timestampMs: 360,
    });
    expect(dropout.gesture).toBe("two-hand-scale");
    expect(dropout.connection?.phase).toBe("grace");
    expect(dropout.scaleDeltaLog ?? 0).toBe(0);

    // Recovery frame at t = 420 (60ms grace) with slightly shifted hands -> ZERO jump (scaleDeltaLog === 0)!
    const recovered = engine.update({
      hands: [
        makeHand({ id: "L", handedness: "Left", cx: 0.25, cy: 0.5, open: true, pinchDist: 0.01 }),
        makeHand({ id: "R", handedness: "Right", cx: 0.75, cy: 0.5, open: true, pinchDist: 0.01 }),
      ],
      face: faceRef,
      timestampMs: 420,
    });
    expect(recovered.gesture).toBe("two-hand-scale");
    expect(recovered.connection?.phase).toBe("locked");
    expect(recovered.scaleDeltaLog ?? 0).toBe(0);

    // Escape hatch: drop both hands down into lap (y > 0.94) for > 200ms -> cleanly releases Zoom!
    let lowOut = recovered;
    for (let t = 460; t <= 720; t += 40) {
      lowOut = engine.update({
        hands: [
          makeHand({ id: "L", handedness: "Left", cx: 0.35, cy: 0.96, open: true, pinchDist: 0.01 }),
          makeHand({ id: "R", handedness: "Right", cx: 0.65, cy: 0.96, open: true, pinchDist: 0.01 }),
        ],
        face: faceRef,
        timestampMs: t,
      });
    }
    expect(lowOut.gesture).toBe("idle");
    expect(lowOut.connection).toBeNull();
  });

  it("emits Pan tether connection and survives 80ms dropout with 0 jump on recovery", () => {
    const engine = new SpatialGestureEngine();
    // Latch 4-finger fist drag
    engine.update({ hands: [makeHand({ cx: 0.5, cy: 0.5, fist: true })], timestampMs: 100 });
    const latched = engine.update({
      hands: [makeHand({ cx: 0.5, cy: 0.5, fist: true })],
      timestampMs: 220,
    });
    expect(latched.gesture).toBe("grab-pan");
    expect(latched.connection?.topology).toBe("tether");
    expect(latched.connection?.phase).toBe("locked");

    // 70ms dropout (0 hands) -> holds in grace cleanly with exact 0 panDelta
    const drop = engine.update({ hands: [], timestampMs: 260 });
    expect(drop.gesture).toBe("grab-pan");
    expect(drop.connection?.phase).toBe("grace");
    expect(drop.panDelta?.x ?? 0).toBe(0);
    expect(drop.panDelta?.y ?? 0).toBe(0);

    // Recovery frame at shifted x=0.64 -> ZERO camera jump (0 panDelta on recovery frame!)
    const rec = engine.update({
      hands: [makeHand({ cx: 0.64, cy: 0.48, fist: true })],
      timestampMs: 310,
    });
    expect(rec.gesture).toBe("grab-pan");
    expect(rec.connection?.phase).toBe("locked");
    expect(rec.panDelta?.x ?? 0).toBe(0);
    expect(rec.panDelta?.y ?? 0).toBe(0);
  });

  it("flags Open-Hand Aim + Open-Palm Hold conflict in detectBindingConflicts and guarantees 0 conflicts across all BUILTIN_STACKS", () => {
    const conflicts = detectBindingConflicts({
      aim: { primitiveId: "palm-center", enabled: true },
      select: { primitiveId: "relaxed-pinch", enabled: true },
      pan: { primitiveId: "pinch-drag", enabled: true },
      zoom: { primitiveId: "two-hand-pinch", enabled: true },
      close: { primitiveId: "open-palm-hold", enabled: true },
    });
    expect(conflicts.close).toBeTruthy();

    for (const stack of BUILTIN_STACKS) {
      const stackConflicts = detectBindingConflicts(stack.actionBindings);
      expect(
        Object.keys(stackConflicts),
        `Built-in stack "${stack.id}" must ship with zero binding conflicts`,
      ).toEqual([]);
    }
  });

  it("never re-freezes in a 160ms Heisenberg jitter loop while holding a pinch and re-arms cleanly on open", () => {
    const engine = new SpatialGestureEngine();
    // Steady open-hand hover
    for (let t = 0; t <= 120; t += 20) {
      engine.update({
        hands: [makeHand({ cx: 0.5, cy: 0.5, open: true, pinchDist: 0.14 })],
        timestampMs: t,
      });
    }
    // Close into a steady pinch -> Heisenberg freeze engages and clicks once
    engine.update({
      hands: [makeHand({ cx: 0.5, cy: 0.5, open: true, pinchDist: 0.01 })],
      timestampMs: 140,
    });
    const clicked = engine.update({
      hands: [makeHand({ cx: 0.5, cy: 0.5, open: true, pinchDist: 0.01 })],
      timestampMs: 175,
    });
    expect(clicked.primaryTapSeq).toBe(1);
    expect(clicked.diagnostics?.heisenbergFrozen).toBe(true);

    // Hold pinch well past 160ms expiry while hand drifts slightly -> must expire ONCE and NEVER re-freeze!
    let reFreezeCount = 0;
    let sawExpired = false;
    for (let t = 200; t <= 620; t += 20) {
      const out = engine.update({
        hands: [makeHand({ cx: 0.5 + (t - 200) * 0.00005, cy: 0.51, open: true, pinchDist: 0.01 })],
        timestampMs: t,
      });
      if (!out.diagnostics?.heisenbergFrozen) {
        sawExpired = true;
      } else if (sawExpired) {
        reFreezeCount += 1;
      }
    }
    expect(sawExpired).toBe(true);
    expect(reFreezeCount).toBe(0);

    // Reopen fingers -> re-arms Heisenberg stabilization cleanly for the next click
    for (let t = 650; t <= 850; t += 40) {
      engine.update({
        hands: [makeHand({ cx: 0.52, cy: 0.51, open: true, pinchDist: 0.14 })],
        timestampMs: t,
      });
    }
    engine.update({
      hands: [makeHand({ cx: 0.52, cy: 0.51, open: true, pinchDist: 0.01 })],
      timestampMs: 900,
    });
    const secondClick = engine.update({
      hands: [makeHand({ cx: 0.52, cy: 0.51, open: true, pinchDist: 0.01 })],
      timestampMs: 935,
    });
    expect(secondClick.primaryTapSeq).toBe(2);
    expect(secondClick.diagnostics?.heisenbergFrozen).toBe(true);
  });

  it("fires a clean click on MediaPipe 3D pad-to-pad pinch even with 3cm monocular Z bias (never stuck on Pinch Approaching)", () => {
    const engine = new SpatialGestureEngine();
    const makeMp3dHand = (touching: boolean): SpatialHand => {
      const base = makeHand({
        cx: 0.5,
        cy: 0.5,
        open: true,
        pinchDist: touching ? 0.012 : 0.14,
        engineId: "browser:mediapipe-hands",
        handedness: "Left", // MediaPipe selfie-mirrored physical Right hand
      });
      // Build metric 3D worldLandmarks (~9cm palm scale) with 3cm phantom Z bias when touching!
      const world: SpatialLandmark[] = base.landmarks.map((p) => ({
        x: (p.x - 0.5) * 0.65,
        y: (p.y - 0.5) * 0.65,
        z: 0,
      }));
      if (touching) {
        world[4] = {
          x: world[8].x + 0.018,
          y: world[8].y + 0.006,
          z: world[8].z + 0.03,
        };
      }
      return { ...base, worldLandmarks: world };
    };

    // Aim open hand, then pinch with 3cm Z bias
    engine.update({ hands: [makeMp3dHand(false)], timestampMs: 100 });
    engine.update({ hands: [makeMp3dHand(false)], timestampMs: 140 });
    engine.update({ hands: [makeMp3dHand(true)], timestampMs: 180 });
    const locked = engine.update({ hands: [makeMp3dHand(true)], timestampMs: 220 });
    expect(locked.primaryTapSeq).toBe(1);
    expect(locked.gesture).toBe("pinch-tap");
    expect(locked.connection?.label).not.toBe("Pinch Approaching");
  });

  it("releases 1-hand pinch-drag accurately on calm non-snap finger opening (no sticky grace tail)", () => {
    const engine = new SpatialGestureEngine();
    const dragProfile: UxProfileConfig = {
      ...DEFAULT_UX_PROFILE,
      bindings: { ...DEFAULT_UX_PROFILE.bindings, select: "pinch-release", pan: "pinch-drag" },
    };

    // Engage pinch & drag smoothly
    engine.update({
      hands: [makeHand({ cx: 0.45, cy: 0.5, open: true, pinchDist: 0.012 })],
      timestampMs: 100,
      uxProfile: dragProfile,
    });
    engine.update({
      hands: [makeHand({ cx: 0.45, cy: 0.5, open: true, pinchDist: 0.012 })],
      timestampMs: 132,
      uxProfile: dragProfile,
    });
    const dragging = engine.update({
      hands: [makeHand({ cx: 0.53, cy: 0.48, open: true, pinchDist: 0.012 })],
      timestampMs: 164,
      uxProfile: dragProfile,
    });
    expect(dragging.gesture).toBe("grab-pan");

    // Gently open thumb & index to a natural relaxed gap (pinchDist 0.095 -> pinchRatio ~0.64, NOT a wide snap!)
    engine.update({
      hands: [makeHand({ cx: 0.54, cy: 0.48, open: true, pinchDist: 0.072 })],
      timestampMs: 196,
      uxProfile: dragProfile,
    });
    const released = engine.update({
      hands: [makeHand({ cx: 0.54, cy: 0.48, open: true, pinchDist: 0.098 })],
      timestampMs: 228,
      uxProfile: dragProfile,
    });
    expect(released.gesture).toBe("idle");
    expect(released.connection).toBeNull();
  });

  it("grabs 2-hand zoom on the 2nd 30fps frame and releases cleanly on calm non-snap finger opening", () => {
    const engine = new SpatialGestureEngine();
    const faceRef: SpatialFace = {
      center: { x: 0.5, y: 0.45 },
      scaleNorm: 0.2,
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
    };

    // Frame 0 (t=100): both hands pinch -> 0ms immediate locked!
    const arm = engine.update({
      hands: [
        makeHand({ id: "L", handedness: "Left", cx: 0.4, cy: 0.5, open: true, pinchDist: 0.012 }),
        makeHand({ id: "R", handedness: "Right", cx: 0.6, cy: 0.5, open: true, pinchDist: 0.012 }),
      ],
      face: faceRef,
      timestampMs: 100,
    });
    expect(arm.gesture).toBe("two-hand-scale");
    expect(arm.connection?.phase).toBe("locked");

    // Frame 1 (t=132, 32ms later at ~31fps) with hands pulling apart -> zooms immediately!
    const locked = engine.update({
      hands: [
        makeHand({ id: "L", handedness: "Left", cx: 0.36, cy: 0.5, open: true, pinchDist: 0.012 }),
        makeHand({ id: "R", handedness: "Right", cx: 0.64, cy: 0.5, open: true, pinchDist: 0.012 }),
      ],
      face: faceRef,
      timestampMs: 132,
    });
    expect(locked.gesture).toBe("two-hand-scale");
    expect(locked.connection?.phase).toBe("locked");
    expect(locked.scaleDeltaLog ?? 0).toBeGreaterThan(0);

    // Pull further out, then calmly open fingers (pinchDist 0.098 -> ratio ~0.64) while relaxing hands
    engine.update({
      hands: [
        makeHand({ id: "L", handedness: "Left", cx: 0.3, cy: 0.5, open: true, pinchDist: 0.015 }),
        makeHand({ id: "R", handedness: "Right", cx: 0.7, cy: 0.5, open: true, pinchDist: 0.015 }),
      ],
      face: faceRef,
      timestampMs: 164,
    });
    engine.update({
      hands: [
        makeHand({ id: "L", handedness: "Left", cx: 0.3, cy: 0.5, open: true, pinchDist: 0.075 }),
        makeHand({ id: "R", handedness: "Right", cx: 0.7, cy: 0.5, open: true, pinchDist: 0.075 }),
      ],
      face: faceRef,
      timestampMs: 196,
    });
    const released = engine.update({
      hands: [
        makeHand({ id: "L", handedness: "Left", cx: 0.31, cy: 0.5, open: true, pinchDist: 0.1 }),
        makeHand({ id: "R", handedness: "Right", cx: 0.69, cy: 0.5, open: true, pinchDist: 0.1 }),
      ],
      face: faceRef,
      timestampMs: 228,
    });
    expect(released.gesture).toBe("idle");
    expect(released.scaleDeltaLog ?? 0).toBe(0);
    expect(released.connection).toBeNull();
  });

  it("enforces 0.012 clutch deadzone on 1H pinch-drag with depth-poke, promotes mid-drag to 2H zoom in 0ms, and blocks lateral waves", () => {
    const engine = new SpatialGestureEngine();
    const skyProfile: UxProfileConfig = {
      ...DEFAULT_UX_PROFILE,
      bimanualGraceMs: 48,
      bindings: {
        ...DEFAULT_UX_PROFILE.bindings,
        aim: "palm-center",
        select: "depth-poke",
        pan: "pinch-drag",
        zoom: "two-hand-pinch",
        close: "shake-cancel",
      },
      enabledChannels: {
        ...DEFAULT_UX_PROFILE.enabledChannels,
        aim: true,
        select: true,
        pan: true,
        zoom: true,
        grabThrow: false,
        close: true,
      },
    };
    const hROpen = makeHand({ id: "R", handedness: "Right", cx: 0.75, cy: 0.5, open: true, pinchDist: 0.14 });

    // 1. Hand 2 resting open -> Hand 1 pinches in place -> ZERO bimanual stall & ZERO panDelta inside 0.012 clutch!
    engine.update({
      hands: [makeHand({ id: "L", handedness: "Left", cx: 0.35, cy: 0.5, open: true, pinchDist: 0.14 }), hROpen],
      timestampMs: 100,
      uxProfile: skyProfile,
    });
    const p1 = engine.update({
      hands: [makeHand({ id: "L", handedness: "Left", cx: 0.35, cy: 0.5, open: true, pinchDist: 0.01 }), hROpen],
      timestampMs: 132,
      uxProfile: skyProfile,
    });
    expect(p1.diagnostics?.bimanualGraceActive).toBe(false);
    expect(p1.connection).toBeNull();

    const pMicro = engine.update({
      hands: [makeHand({ id: "L", handedness: "Left", cx: 0.352, cy: 0.5, open: true, pinchDist: 0.01 }), hROpen],
      timestampMs: 164,
      uxProfile: skyProfile,
    });
    expect(Math.abs(pMicro.panDelta?.x ?? 0)).toBe(0);

    // 2. Deliberate drag past 0.012 clutch -> smooth 1H pan, then Hand 2 pinches mid-drag -> 0ms promotion to 2H zoom!
    const dragging = engine.update({
      hands: [makeHand({ id: "L", handedness: "Left", cx: 0.41, cy: 0.5, open: true, pinchDist: 0.01 }), hROpen],
      timestampMs: 196,
      uxProfile: skyProfile,
    });
    expect(dragging.gesture).toBe("grab-pan");

    const promoted = engine.update({
      hands: [
        makeHand({ id: "L", handedness: "Left", cx: 0.41, cy: 0.5, open: true, pinchDist: 0.01 }),
        makeHand({ id: "R", handedness: "Right", cx: 0.75, cy: 0.5, open: true, pinchDist: 0.01 }),
      ],
      timestampMs: 228,
      uxProfile: skyProfile,
    });
    expect(promoted.gesture).toBe("two-hand-scale");
    expect(promoted.connection?.phase).toBe("locked");

    // 3. Fast lateral open-hand wave -> ZERO pan, ZERO clicks, ZERO zoom!
    engine.reset();
    let waveTap = 0;
    let maxWavePan = 0;
    for (let i = 0; i < 6; i++) {
      const out = engine.update({
        hands: [
          makeHand({
            id: "L",
            handedness: "Left",
            cx: 0.25 + i * 0.09,
            cy: 0.5,
            open: true,
            pinchDist: 0.14,
          }),
        ],
        timestampMs: 500 + i * 33,
        uxProfile: skyProfile,
      });
      waveTap = out.primaryTapSeq;
      maxWavePan = Math.max(maxWavePan, Math.abs(out.panDelta?.x ?? 0));
    }
    expect(waveTap).toBe(0);
    expect(maxWavePan).toBe(0);
  });

  it("uses body-relative Depth Push (rejects whole-body lean-in, fires on arm thrust) and strict AND Head-Shake without affect", () => {
    const engine = new SpatialGestureEngine();
    const skyProfile: UxProfileConfig = {
      ...DEFAULT_UX_PROFILE,
      bindings: {
        ...DEFAULT_UX_PROFILE.bindings,
        aim: "palm-center",
        select: "depth-poke",
        pan: "pinch-drag",
        zoom: "two-hand-pinch",
        close: "shake-cancel",
      },
      enabledChannels: {
        ...DEFAULT_UX_PROFILE.enabledChannels,
        aim: true,
        select: true,
        pan: true,
        zoom: true,
        grabThrow: false,
        close: true,
      },
    };

    const makeDepthGrid = (torsoVal: number, palmVal: number) => {
      const w = 16;
      const h = 16;
      const grid = new Uint8Array(w * h);
      grid.fill(Math.round(torsoVal * 255));
      // Palm sits around (0.65, 0.5) -> cols 9..12, rows 6..10
      for (let y = 6; y <= 10; y++) {
        for (let x = 9; x <= 12; x++) {
          grid[y * w + x] = Math.round(palmVal * 255);
        }
      }
      return {
        width: w,
        height: h,
        gridBase64: Buffer.from(grid).toString("base64"),
        mode: "relative" as const,
        subjectDepthNorm: torsoVal,
        subjectDepthM: null,
      };
    };

    // 1. Whole-body lean-in (both torso & palm move closer together from 0.42 -> 0.68, hand/face ratio constant) -> 0 false selects!
    let tapAfterLean = 0;
    for (let i = 0; i < 6; i++) {
      const f = i / 5;
      const depthVal = 0.42 + f * 0.26;
      const faceScale = 0.2 + f * 0.08;
      const handScale = 0.14 * (faceScale / 0.2);
      const out = engine.update({
        hands: [{ ...makeHand({ cx: 0.65, cy: 0.5, open: true, pinchDist: 0.14 }), scaleNorm: handScale }],
        face: { center: { x: 0.35, y: 0.35 }, scaleNorm: faceScale, yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        depth: makeDepthGrid(depthVal, depthVal + 0.03),
        timestampMs: 100 + i * 33,
        uxProfile: skyProfile,
      });
      tapAfterLean = out.primaryTapSeq;
    }
    expect(tapAfterLean).toBe(0);

    // 2. Deliberate arm thrust forward (torso steady at 0.48, palm pushes forward 0.51 -> 0.72, velocity freezes baseline!) -> fires!
    let tapAfterThrust = 0;
    for (let i = 0; i < 7; i++) {
      const f = i / 6;
      const palmVal = 0.51 + f * 0.22;
      const out = engine.update({
        hands: [{ ...makeHand({ cx: 0.65, cy: 0.5, open: true, pinchDist: 0.14 }), scaleNorm: 0.14 + f * 0.05 }],
        face: { center: { x: 0.35, y: 0.35 }, scaleNorm: 0.2, yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        depth: makeDepthGrid(0.48, palmVal),
        timestampMs: 400 + i * 33,
        uxProfile: skyProfile,
      });
      tapAfterThrust = out.primaryTapSeq;
    }
    expect(tapAfterThrust).toBe(1);

    // 3. Casual glance left & back (only 1 reversal, NO affect plugin) -> 0 dismissals!
    const glanceYaws = [0, -10, -18, -11, -3, 0];
    let dismissCount = 0;
    for (let i = 0; i < glanceYaws.length; i++) {
      const out = engine.update({
        hands: [],
        face: { center: { x: 0.5, y: 0.4 }, scaleNorm: 0.22, yawDeg: glanceYaws[i], pitchDeg: 0, rollDeg: 0 },
        affect: null,
        timestampMs: 1200 + i * 80,
        uxProfile: skyProfile,
      });
      dismissCount = out.dismissSeq;
    }
    expect(dismissCount).toBe(0);

    // 4. Deliberate 2-reversal head shake (0 -> -16 -> +14 -> 0 within 450ms, affect: null!) -> fires dismissSeq = 1!
    const shakeYaws = [0, -9, -16, 4, 14, 1];
    for (let i = 0; i < shakeYaws.length; i++) {
      const out = engine.update({
        hands: [],
        face: { center: { x: 0.5, y: 0.4 }, scaleNorm: 0.22, yawDeg: shakeYaws[i], pitchDeg: 0, rollDeg: 0 },
        affect: null,
        timestampMs: 2400 + i * 80,
        uxProfile: skyProfile,
      });
      dismissCount = out.dismissSeq;
    }
    expect(dismissCount).toBe(1);
  });

  it("absorbs da2-coreml hand-entry temporal ramp during 180ms settle window (0 false depth-poke clicks on entry)", () => {
    const engine = new SpatialGestureEngine();
    const depthProfile: UxProfileConfig = {
      ...DEFAULT_UX_PROFILE,
      bindings: {
        ...DEFAULT_UX_PROFILE.bindings,
        aim: "palm-center",
        select: "depth-poke",
        pan: "pinch-drag",
        zoom: "two-hand-pinch",
      },
      enabledChannels: {
        ...DEFAULT_UX_PROFILE.enabledChannels,
        aim: true,
        select: true,
      },
    };

    const makeDepthGrid = (torsoVal: number, palmVal: number) => {
      const w = 16;
      const h = 16;
      const grid = new Uint8Array(w * h);
      grid.fill(Math.round(torsoVal * 255));
      for (let y = 6; y <= 10; y++) {
        for (let x = 9; x <= 12; x++) {
          grid[y * w + x] = Math.round(palmVal * 255);
        }
      }
      return {
        width: w,
        height: h,
        gridBase64: Buffer.from(grid).toString("base64"),
        mode: "relative" as const,
        subjectDepthNorm: torsoVal,
        subjectDepthM: null,
      };
    };

    // 1. Hand enters frame calmly while da2-coreml temporal filter ramps palm depth 0.427 -> 0.56 over 150ms
    const entryRamp = [0.427, 0.47, 0.51, 0.54, 0.56];
    let tapOnEntry = 0;
    for (let i = 0; i < entryRamp.length; i++) {
      const out = engine.update({
        hands: [{ ...makeHand({ cx: 0.65, cy: 0.5, open: true, pinchDist: 0.14 }), scaleNorm: 0.14 }],
        face: { center: { x: 0.35, y: 0.35 }, scaleNorm: 0.2, yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        depth: makeDepthGrid(0.48, entryRamp[i]),
        timestampMs: 100 + i * 35,
        uxProfile: depthProfile,
      });
      tapOnEntry = out.primaryTapSeq;
    }
    // Zero false triggers during the 180ms entry settle window!
    expect(tapOnEntry).toBe(0);

    // 2. Hold steady past 180ms settle (t = 300..360) -> still 0 clicks
    for (let t = 300; t <= 360; t += 30) {
      const out = engine.update({
        hands: [{ ...makeHand({ cx: 0.65, cy: 0.5, open: true, pinchDist: 0.14 }), scaleNorm: 0.14 }],
        face: { center: { x: 0.35, y: 0.35 }, scaleNorm: 0.2, yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        depth: makeDepthGrid(0.48, 0.56),
        timestampMs: t,
        uxProfile: depthProfile,
      });
      expect(out.primaryTapSeq).toBe(0);
    }

    // 3. Deliberate forward thrust from settled hover (0.56 -> 0.78) -> triggers cleanly!
    let tapAfterPush = 0;
    for (let i = 0; i < 6; i++) {
      const f = i / 5;
      const out = engine.update({
        hands: [{ ...makeHand({ cx: 0.65, cy: 0.5, open: true, pinchDist: 0.14 }), scaleNorm: 0.14 + f * 0.05 }],
        face: { center: { x: 0.35, y: 0.35 }, scaleNorm: 0.2, yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        depth: makeDepthGrid(0.48, 0.56 + f * 0.22),
        timestampMs: 400 + i * 33,
        uxProfile: depthProfile,
      });
      tapAfterPush = out.primaryTapSeq;
    }
    expect(tapAfterPush).toBe(1);
  });

  it("routes 1-hand pinch-drag to non-primary slot 1 while slot 0 holds a soft open palm (IMG_7850 SEG-04..12/36/38), rejects soft palms, and emits zero pinch-tap mislabels", () => {
    const engine = new SpatialGestureEngine();
    const skyProfile: UxProfileConfig = {
      ...DEFAULT_UX_PROFILE,
      bindings: {
        ...DEFAULT_UX_PROFILE.bindings,
        aim: "palm-center",
        select: "depth-poke",
        pan: "pinch-drag",
        zoom: "two-hand-pinch",
        close: "shake-cancel",
      },
      bimanualGraceMs: 72,
    };

    // Frame 1: Slot 0 (Left) enters as soft relaxed palm (pinchDist 0.056 -> ratio ~0.35, SP-01/SP-03 range)
    const softL = makeHand({ id: "L", handedness: "Left", cx: 0.35, cy: 0.5, open: true, pinchDist: 0.056 });
    const softR = makeHand({ id: "R", handedness: "Right", cx: 0.72, cy: 0.5, open: true, pinchDist: 0.062 });
    for (let i = 0; i < 4; i++) {
      const out = engine.update({
        hands: [softL, softR],
        timestampMs: 100 + i * 33,
        uxProfile: skyProfile,
      });
      // Soft relaxed palms (ratio ~0.35–0.42) MUST NEVER false-trigger pinch or 2H zoom!
      expect(out.gesture).not.toBe("grab-pan");
      expect(out.gesture).not.toBe("two-hand-scale");
      expect(out.gesture).not.toBe("pinch-tap");
    }

    // Slot 1 (Right) pinches and pans while Slot 0 (Left) stays a soft open palm!
    const pinchR0 = makeHand({ id: "R", handedness: "Right", cx: 0.72, cy: 0.5, open: true, pinchDist: 0.01 });
    const pinchR1 = makeHand({ id: "R", handedness: "Right", cx: 0.721, cy: 0.5, open: true, pinchDist: 0.01 });
    const pinchR2 = makeHand({ id: "R", handedness: "Right", cx: 0.79, cy: 0.46, open: true, pinchDist: 0.01 });
    const pinchR3 = makeHand({ id: "R", handedness: "Right", cx: 0.85, cy: 0.44, open: true, pinchDist: 0.01 });

    engine.update({ hands: [softL, pinchR0], timestampMs: 260, uxProfile: skyProfile });
    const clutch = engine.update({ hands: [softL, pinchR1], timestampMs: 294, uxProfile: skyProfile });
    // Dedicated Pinch-Drag clutch (select=depth-poke) MUST NOT emit "pinch-tap" / "Select · Pinch Lock"!
    expect(clutch.gesture).toBe("grab-pan");
    expect(clutch.connection?.channel).toBe("pan");
    expect(clutch.connection?.label).not.toBe("Select · Pinch Lock");

    // Cross 0.012 clutch deadzone (re-seeds prevDragPos cleanly with 0 jump), then next drag step emits panDelta!
    engine.update({ hands: [softL, pinchR2], timestampMs: 328, uxProfile: skyProfile });
    const panning = engine.update({ hands: [softL, pinchR3], timestampMs: 362, uxProfile: skyProfile });
    expect(panning.gesture).toBe("grab-pan");
    expect(Math.abs(panning.panDelta?.x ?? 0)).toBeGreaterThan(0.01);

    // Release Right hand cleanly back to soft palm (ratio ~0.35) -> exits in 1 frame with 0 sticky grace!
    const released = engine.update({ hands: [softL, softR], timestampMs: 396, uxProfile: skyProfile });
    expect(released.gesture).not.toBe("grab-pan");
    expect(released.gesture).not.toBe("two-hand-scale");
  });

  it("blocks false Depth Push selects on CoreML depth flicker, slow posture drift, and post-pinch uncurl bounce", () => {
    const engine = new SpatialGestureEngine();
    const skyProfile: UxProfileConfig = {
      ...DEFAULT_UX_PROFILE,
      bindings: {
        ...DEFAULT_UX_PROFILE.bindings,
        aim: "palm-center",
        select: "depth-poke",
        pan: "pinch-drag",
        zoom: "two-hand-pinch",
      },
      enabledChannels: {
        ...DEFAULT_UX_PROFILE.enabledChannels,
        aim: true,
        select: true,
        pan: true,
        zoom: true,
      },
    };
    const makeDepth = (torso: number, palm: number) => {
      const grid = new Uint8Array(16 * 16).fill(Math.round(torso * 255));
      for (let y = 6; y <= 10; y++) {
        for (let x = 9; x <= 12; x++) {
          grid[y * 16 + x] = Math.round(palm * 255);
        }
      }
      return {
        width: 16,
        height: 16,
        gridBase64: Buffer.from(grid).toString("base64"),
        mode: "relative" as const,
        subjectDepthNorm: torso,
        subjectDepthM: null,
      };
    };
    const face = { center: { x: 0.35, y: 0.35 }, scaleNorm: 0.2, yawDeg: 0, pitchDeg: 0, rollDeg: 0 };

    // 1. Steady aiming followed by dense depth dropping to null & returning (da2-coreml lane flicker) -> 0 false clicks!
    let taps = 0;
    for (let i = 0; i < 20; i++) {
      const useDepth = i % 5 !== 3;
      const out = engine.update({
        hands: [{ ...makeHand({ cx: 0.65, cy: 0.5, open: true, pinchDist: 0.14 }), scaleNorm: 0.22 }],
        face,
        depth: useDepth ? makeDepth(0.5, 0.52) : null,
        timestampMs: 100 + i * 33,
        uxProfile: skyProfile,
      });
      taps = out.primaryTapSeq;
    }
    expect(taps).toBe(0);

    // 2. Slow posture drift (+0.12 depth over 1.2s, low forward velocity) -> baseline tracks cleanly, 0 false clicks!
    for (let i = 0; i < 36; i++) {
      const f = i / 35;
      const out = engine.update({
        hands: [{ ...makeHand({ cx: 0.65, cy: 0.5, open: true, pinchDist: 0.14 }), scaleNorm: 0.14 + f * 0.025 }],
        face,
        depth: makeDepth(0.48, 0.50 + f * 0.12),
        timestampMs: 900 + i * 33,
        uxProfile: skyProfile,
      });
      taps = out.primaryTapSeq;
    }
    expect(taps).toBe(0);

    // 3. Release from 1H pinch with slight forward hand bounce during uncurl -> 380ms release settle absorbs it!
    engine.update({
      hands: [{ ...makeHand({ cx: 0.65, cy: 0.5, open: true, pinchDist: 0.01 }), scaleNorm: 0.14 }],
      face,
      depth: makeDepth(0.48, 0.50),
      timestampMs: 2200,
      uxProfile: skyProfile,
    });
    engine.update({
      hands: [{ ...makeHand({ cx: 0.65, cy: 0.5, open: true, pinchDist: 0.01 }), scaleNorm: 0.14 }],
      face,
      depth: makeDepth(0.48, 0.50),
      timestampMs: 2234,
      uxProfile: skyProfile,
    });
    for (let i = 0; i < 10; i++) {
      const out = engine.update({
        hands: [{ ...makeHand({ cx: 0.65, cy: 0.5, open: true, pinchDist: 0.14 }), scaleNorm: 0.165 }],
        face,
        depth: makeDepth(0.48, 0.60),
        timestampMs: 2268 + i * 33,
        uxProfile: skyProfile,
      });
      taps = out.primaryTapSeq;
    }
    expect(taps).toBe(0);
  });
});

describe("Shared pinch select-and-drag + immediate cursor return flags (default-off)", () => {
  const skyNavProfile: UxProfileConfig = {
    ...DEFAULT_UX_PROFILE,
    id: "sky-navigation",
    bindings: {
      aim: "index-ray",
      select: "pinch-release",
      pan: "pinch-drag",
      zoom: "two-hand-pinch",
      grabThrow: "pinch-grab",
      close: "open-palm-hold",
      walkDepth: "proxemic-scale",
    },
  };

  /** Browser MediaPipe hand fixture: every joint carries visibility: 0 (real-rig parity). */
  function makeBrowserMpHand(opts: {
    cx: number;
    cy: number;
    pinchDist?: number;
    tipOffsetX?: number;
    tipOffsetY?: number;
    fist?: boolean;
    open?: boolean;
    pointOnly?: boolean;
    id?: string;
    handedness?: "Left" | "Right";
  }): SpatialHand {
    const base = makeHand({
      cx: opts.cx,
      cy: opts.cy,
      pinchDist: opts.pinchDist ?? 0.11,
      fist: opts.fist ?? false,
      open: opts.open ?? false,
      pointOnly: opts.pointOnly ?? true,
      id: opts.id ?? "mp-r",
      handedness: opts.handedness ?? "Right",
      engineId: "browser:mediapipe-hands",
    });
    const landmarks = base.landmarks.map((lm, i) => ({
      ...lm,
      x: i === 8 ? lm.x + (opts.tipOffsetX ?? 0) : i === 4 ? lm.x + (opts.tipOffsetX ?? 0) : lm.x,
      y: i === 8 ? lm.y + (opts.tipOffsetY ?? 0) : i === 4 ? lm.y + (opts.tipOffsetY ?? 0) : lm.y,
      visibility: 0,
    }));
    const rebuilt = buildSpatialHandFromLandmarks({
      id: base.id,
      handedness: base.handedness,
      score: base.score,
      landmarks,
      mirrorX: false,
      aspectRatio: 16 / 9,
      engineId: "browser:mediapipe-hands",
    });
    rebuilt.landmarks = landmarks;
    return rebuilt;
  }

  it("palmAnchoredDragClutch: stationary quick pinch with fingertip curl jump selects instead of panning", () => {
    const run = (palmAnchoredDragClutch: boolean) => {
      const engine = new SpatialGestureEngine();
      const cal = { ...DEFAULT_CALIBRATION, palmAnchoredDragClutch };
      const gestures: string[] = [];
      let taps = 0;
      // Aim steady
      for (let t = 0; t <= 120; t += 30) {
        engine.update({
          hands: [makeBrowserMpHand({ cx: 0.55, cy: 0.5, pinchDist: 0.11 })],
          timestampMs: t,
          uxProfile: skyNavProfile,
          calibration: cal,
        });
      }
      // Pinch down (arm + latch) with palm steady
      for (const [t, tipOffY, pinchDist] of [
        [150, 0, 0.008],
        [185, 0, 0.008],
        // Fingertips flex/spring 3% vertically as pinch opens while palm stays still
        [220, -0.032, 0.01],
        [255, -0.045, 0.11],
      ] as const) {
        const out = engine.update({
          hands: [makeBrowserMpHand({ cx: 0.55, cy: 0.5, pinchDist, tipOffsetY: tipOffY })],
          timestampMs: t,
          uxProfile: skyNavProfile,
          calibration: cal,
        });
        gestures.push(out.gesture);
        taps = out.primaryTapSeq;
      }
      return { gestures, taps };
    };

    // Default off: fingertip jump turns quick pinch into grab-pan and loses the select
    const legacy = run(false);
    expect(legacy.gestures).toContain("grab-pan");
    expect(legacy.taps).toBe(0);

    // Flag on: palm stays still, so zero pan and clean release select
    const fixed = run(true);
    expect(fixed.gestures).not.toContain("grab-pan");
    expect(fixed.taps).toBe(1);
  });

  it("palmAnchoredDragClutch: pinch-and-move pans immediately and never fires a select on release", () => {
    const engine = new SpatialGestureEngine();
    const cal = { ...DEFAULT_CALIBRATION, palmAnchoredDragClutch: true };
    // Aim then pinch down
    for (let t = 0; t <= 90; t += 30) {
      engine.update({
        hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.11 })],
        timestampMs: t,
        uxProfile: skyNavProfile,
        calibration: cal,
      });
    }
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 120,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 155,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    // Translate whole hand across the sky (> 2% comfort-box palm travel)
    const pan1 = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.525, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 190,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    const pan2 = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.56, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 225,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    const rel = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.56, cy: 0.5, pinchDist: 0.11 })],
      timestampMs: 260,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    expect(pan1.gesture).toBe("grab-pan");
    expect(pan2.gesture).toBe("grab-pan");
    expect(Math.abs(pan2.panDelta?.x ?? 0)).toBeGreaterThan(0);
    expect(rel.primaryTapSeq).toBe(0);
  });

  it("immediateAimAfterRelease: restores live aim cursor on release even with relaxed thumb-index gap while cooldown still shields re-pinch", () => {
    const engine = new SpatialGestureEngine();
    const cal = {
      ...DEFAULT_CALIBRATION,
      palmAnchoredDragClutch: true,
      immediateAimAfterRelease: true,
    };
    // Pinch and drag, then release into a relaxed open-V gap (pinchRatio ~0.31, below legacy 0.36 enter gate)
    for (let t = 0; t <= 90; t += 30) {
      engine.update({
        hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.11 })],
        timestampMs: t,
        uxProfile: skyNavProfile,
        calibration: cal,
      });
    }
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 120,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 155,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.54, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 190,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    // Release with moderate thumb-index gap (scaleNorm ~ 0.12 -> 0.038 * 0.56 * 1.77 / 0.12 ~ 0.31)
    const rel = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.54, cy: 0.5, pinchDist: 0.055 })],
      timestampMs: 225,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    expect(rel.gesture).toBe("point");
    expect(rel.pointer).not.toBeNull();
    expect(rel.diagnostics?.activeChannel).toBe("aim");

    // Next frame inside 130ms cooldown: still pointing live, AND bounce re-pinch is blocked by cooldown
    const duringCdAim = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.545, cy: 0.5, pinchDist: 0.055 })],
      timestampMs: 260,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    expect(duringCdAim.gesture).toBe("point");
    expect(duringCdAim.pointer).not.toBeNull();

    const bouncePinch = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.545, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 290,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    expect(bouncePinch.gesture).not.toBe("pinch-tap");
    expect(bouncePinch.gesture).not.toBe("grab-pan");
  });

  it("ignoreUnboundFistHandSwitch: a resting curled second hand never hijacks aim when fist isn't bound", () => {
    const run = (ignoreUnboundFistHandSwitch: boolean, profile = skyNavProfile) => {
      const engine = new SpatialGestureEngine();
      const cal = { ...DEFAULT_CALIBRATION, ignoreUnboundFistHandSwitch };
      let out = engine.update({
        hands: [
          makeBrowserMpHand({ id: "R", handedness: "Right", cx: 0.62, cy: 0.5, pointOnly: true, pinchDist: 0.11 }),
          makeBrowserMpHand({ id: "L", handedness: "Left", cx: 0.24, cy: 0.7, fist: true, pointOnly: false, pinchDist: 0.09 }),
        ],
        timestampMs: 100,
        uxProfile: profile,
        calibration: cal,
      });
      for (let t = 135; t <= 280; t += 35) {
        out = engine.update({
          hands: [
            makeBrowserMpHand({ id: "R", handedness: "Right", cx: 0.62, cy: 0.5, pointOnly: true, pinchDist: 0.11 }),
            makeBrowserMpHand({ id: "L", handedness: "Left", cx: 0.24, cy: 0.7, fist: true, pointOnly: false, pinchDist: 0.09 }),
          ],
          timestampMs: t,
          uxProfile: profile,
          calibration: cal,
        });
      }
      return out;
    };

    // Legacy default off: resting fist hand steals single-hand slot and kills aim cursor
    expect(run(false).gesture).toBe("idle");
    // Flag on with fist unbound: pointing hand keeps control
    expect(run(true).gesture).toBe("point");
    // Flag on when fist IS bound to pan: fist hand still claims pan normally
    const fistPanProfile: UxProfileConfig = {
      ...skyNavProfile,
      bindings: { ...skyNavProfile.bindings, pan: "fist-drag" },
    };
    expect(run(true, fistPanProfile).gesture).toBe("grab-pan");
  });

  it("immediateAimAfterRelease: returns live index-ray cursor on natural relaxed open hand (ring/pinky uncurled) while still rejecting fists", () => {
    const engine = new SpatialGestureEngine();
    const cal = { ...DEFAULT_CALIBRATION, immediateAimAfterRelease: true };
    // Start with an open-hand drag, then release into a relaxed open hand (open: true -> ring/pinky curl ~ 0)
    for (let t = 0; t <= 60; t += 30) {
      engine.update({
        hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.12 })],
        timestampMs: t,
        uxProfile: skyNavProfile,
        calibration: cal,
      });
    }
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.008 })],
      timestampMs: 90,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.008 })],
      timestampMs: 125,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.55, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.008 })],
      timestampMs: 160,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    // Release directly into a relaxed open hand (ring & pinky straight)
    const rel = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.55, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.12 })],
      timestampMs: 195,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    expect(rel.gesture).toBe("point");
    expect(rel.pointer).not.toBeNull();

    // Closed fist must still return idle (never false aim)
    const fist = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.55, cy: 0.5, fist: true, open: false, pointOnly: false, pinchDist: 0.12 })],
      timestampMs: 360,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    expect(fist.gesture).toBe("idle");
  });

  it("palmAnchoredDragClutch: wrist-pivot drag (both pinched tips translate >2.5% while palm barely shifts) pans immediately with 0 selects", () => {
    const engine = new SpatialGestureEngine();
    const cal = { ...DEFAULT_CALIBRATION, palmAnchoredDragClutch: true };
    for (let t = 0; t <= 60; t += 30) {
      engine.update({
        hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.11 })],
        timestampMs: t,
        uxProfile: skyNavProfile,
        calibration: cal,
      });
    }
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 90,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 125,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    // Wrist pivot: palm shifts only 0.4% (cx +0.004), while both pinched tips translate +0.025 together!
    const pivot = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.504, cy: 0.5, pinchDist: 0.008, tipOffsetX: 0.025 })],
      timestampMs: 160,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    const rel = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.504, cy: 0.5, pinchDist: 0.11, tipOffsetX: 0.025 })],
      timestampMs: 195,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    expect(pivot.gesture).toBe("grab-pan");
    expect(rel.primaryTapSeq).toBe(0);
  });

  it("allowMovingPinchEntry: fast-moving OK-sign pinch (back fingers open) latches without stalling on lateralOpenWave", () => {
    const run = (allowMovingPinchEntry: boolean) => {
      const engine = new SpatialGestureEngine();
      const cal = { ...DEFAULT_CALIBRATION, allowMovingPinchEntry };
      // Rapid lateral approach (speed > 0.55) with back fingers relaxed open (open: true) and firm pinch
      let out = engine.update({
        hands: [makeBrowserMpHand({ cx: 0.42, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.008 })],
        timestampMs: 100,
        uxProfile: skyNavProfile,
        calibration: cal,
      });
      out = engine.update({
        hands: [makeBrowserMpHand({ cx: 0.46, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.008 })],
        timestampMs: 135,
        uxProfile: skyNavProfile,
        calibration: cal,
      });
      return out;
    };
    expect(run(false).gesture).not.toBe("pinch-tap");
    expect(run(false).gesture).not.toBe("grab-pan");
    const fixed = run(true);
    expect(["pinch-tap", "grab-pan"]).toContain(fixed.gesture);
  });

  it("palmAnchoredDragClutch: drags outside the comfort-box edge still pan via unclamped palm travel", () => {
    const engine = new SpatialGestureEngine();
    const cal = { ...DEFAULT_CALIBRATION, palmAnchoredDragClutch: true };
    // Start outside comfortBox.right (0.84): cx = 0.86 -> clamped coordinates would stick at 1.000
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.86, cy: 0.5, pinchDist: 0.11 })],
      timestampMs: 0,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.86, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 30,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.86, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 65,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    const drag = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.885, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 100,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    const rel = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.885, cy: 0.5, pinchDist: 0.11 })],
      timestampMs: 140,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    expect(drag.gesture).toBe("grab-pan");
    expect(rel.primaryTapSeq).toBe(0);
  });

  it("palmAnchoredDragClutch: slow sustained drag (>=220ms with >1.1% palm drift) converts to grab-pan and never fires select", () => {
    const engine = new SpatialGestureEngine();
    const cal = { ...DEFAULT_CALIBRATION, palmAnchoredDragClutch: true };
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.11 })],
      timestampMs: 0,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    // Arm & latch at t=65
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 30,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 65,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    // Slowly drift palm ~0.009 camera-x (~1.3% comfort-box) over 260ms
    let out = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.504, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 190,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    out = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.509, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 320,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    const rel = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.509, cy: 0.5, pinchDist: 0.11 })],
      timestampMs: 360,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    expect(out.gesture).toBe("grab-pan");
    expect(rel.primaryTapSeq).toBe(0);
  });

  it("palmAnchoredDragClutch: mid-drag tracking wobble without reopening fingers resumes grab-pan with 0 phantom selects", () => {
    const engine = new SpatialGestureEngine();
    const cal = { ...DEFAULT_CALIBRATION, palmAnchoredDragClutch: true };
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.11 })],
      timestampMs: 0,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 30,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 65,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    // Enter real drag
    const drag = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.55, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 100,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    expect(drag.gesture).toBe("grab-pan");
    // Brief tracking wobble where pinchRatio momentarily exceeds exit (0.30 -> pinchStrength ~0.78, never wide open)
    for (let t = 140; t <= 320; t += 30) {
      engine.update({
        hands: [makeBrowserMpHand({ cx: 0.55, cy: 0.5, pinchDist: 0.044 })],
        timestampMs: t,
        uxProfile: skyNavProfile,
        calibration: cal,
      });
    }
    // Re-latch still pinched without moving much, then release -> resumes grab-pan, 0 phantom select!
    engine.update({
      hands: [makeBrowserMpHand({ cx: 0.55, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 360,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    const relatch = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.552, cy: 0.5, pinchDist: 0.008 })],
      timestampMs: 395,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    const finalRel = engine.update({
      hands: [makeBrowserMpHand({ cx: 0.552, cy: 0.5, pinchDist: 0.11 })],
      timestampMs: 430,
      uxProfile: skyNavProfile,
      calibration: cal,
    });
    expect(relatch.gesture).toBe("grab-pan");
    expect(finalRel.primaryTapSeq).toBe(0);
  });

  it("stabilizeSkyMotion: prevents 1-frame two-hand cursor teleport when active hand closes to pinch", () => {
    const run = (stabilizeSkyMotion: boolean) => {
      const engine = new SpatialGestureEngine();
      const cal = {
        ...DEFAULT_CALIBRATION,
        palmAnchoredDragClutch: true,
        immediateAimAfterRelease: true,
        ignoreUnboundFistHandSwitch: true,
        allowMovingPinchEntry: true,
        stabilizeSkyMotion,
      };
      // Right hand aims first on right so it holds active focus, then idle Left hand enters open on left
      for (let t = 0; t <= 60; t += 30) {
        engine.update({
          hands: [
            makeBrowserMpHand({ id: "R", handedness: "Right", cx: 0.68, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.11 }),
          ],
          timestampMs: t,
          uxProfile: skyNavProfile,
          calibration: cal,
        });
      }
      for (let t = 90; t <= 120; t += 30) {
        engine.update({
          hands: [
            makeBrowserMpHand({ id: "R", handedness: "Right", cx: 0.68, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.11 }),
            makeBrowserMpHand({ id: "L", handedness: "Left", cx: 0.22, cy: 0.68, open: true, pointOnly: false, pinchDist: 0.11 }),
          ],
          timestampMs: t,
          uxProfile: skyNavProfile,
          calibration: cal,
        });
      }
      const before = engine.update({
        hands: [
          makeBrowserMpHand({ id: "R", handedness: "Right", cx: 0.68, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.11 }),
          makeBrowserMpHand({ id: "L", handedness: "Left", cx: 0.22, cy: 0.68, open: true, pointOnly: false, pinchDist: 0.11 }),
        ],
        timestampMs: 150,
        uxProfile: skyNavProfile,
        calibration: cal,
      });
      // Right hand starts closing toward a click (pd=0.0365 -> pinchRatio ~0.246: below aimMinR 0.26 but above enter 0.23)
      engine.update({
        hands: [
          makeBrowserMpHand({ id: "R", handedness: "Right", cx: 0.68, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.0365 }),
          makeBrowserMpHand({ id: "L", handedness: "Left", cx: 0.22, cy: 0.68, open: true, pointOnly: false, pinchDist: 0.11 }),
        ],
        timestampMs: 180,
        uxProfile: skyNavProfile,
        calibration: cal,
      });
      const closing = engine.update({
        hands: [
          makeBrowserMpHand({ id: "R", handedness: "Right", cx: 0.68, cy: 0.5, open: true, pointOnly: false, pinchDist: 0.0365 }),
          makeBrowserMpHand({ id: "L", handedness: "Left", cx: 0.22, cy: 0.68, open: true, pointOnly: false, pinchDist: 0.11 }),
        ],
        timestampMs: 210,
        uxProfile: skyNavProfile,
        calibration: cal,
      });
      return Math.hypot(
        (closing.pointer?.x ?? 0) - (before.pointer?.x ?? 0),
        (closing.pointer?.y ?? 0) - (before.pointer?.y ?? 0),
      );
    };

    // Without stabilizeSkyMotion, focus jumps across the screen to the idle left hand
    expect(run(false)).toBeGreaterThan(0.25);
    // With stabilizeSkyMotion, cursor stays glued to the right hand
    expect(run(true)).toBeLessThan(0.08);
  });

  it("stabilizeSkyMotion: caps single-frame pan whips and damps drag-release upward sky kicks", () => {
    const run = (stabilizeSkyMotion: boolean) => {
      const engine = new SpatialGestureEngine();
      const cal = {
        ...DEFAULT_CALIBRATION,
        palmAnchoredDragClutch: true,
        immediateAimAfterRelease: true,
        ignoreUnboundFistHandSwitch: true,
        allowMovingPinchEntry: true,
        stabilizeSkyMotion,
      };
      // Start & latch pinch-drag
      engine.update({ hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })], timestampMs: 0, uxProfile: skyNavProfile, calibration: cal });
      engine.update({ hands: [makeBrowserMpHand({ cx: 0.5, cy: 0.5, pinchDist: 0.008 })], timestampMs: 30, uxProfile: skyNavProfile, calibration: cal });
      engine.update({ hands: [makeBrowserMpHand({ cx: 0.54, cy: 0.5, pinchDist: 0.008 })], timestampMs: 60, uxProfile: skyNavProfile, calibration: cal });
      // Sudden fast 1-frame drag jump (0.54 -> 0.66 in 30ms)
      const whip = engine.update({
        hands: [makeBrowserMpHand({ cx: 0.66, cy: 0.5, pinchDist: 0.008 })],
        timestampMs: 90,
        uxProfile: skyNavProfile,
        calibration: cal,
      });
      return Math.hypot(whip.panDelta?.x ?? 0, whip.panDelta?.y ?? 0);
    };

    const rawWhip = run(false);
    const stabWhip = run(true);
    expect(rawWhip).toBeGreaterThan(0.2);
    expect(stabWhip).toBeLessThanOrEqual(0.085);
    expect(stabWhip).toBeLessThan(rawWhip * 0.4);
  });
});
