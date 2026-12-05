import { describe, expect, it } from "vitest";
import { buildSpatialHandFromLandmarks, SpatialGestureEngine } from "../../../processors/gesture-engine";
import {
  createEmptySpatialFrame,
  DEFAULT_CALIBRATION,
  DEFAULT_UX_PROFILE,
  type SpatialControlSignals,
  type SpatialHand,
  type SpatialLandmark,
  type UxProfileConfig,
} from "../../../protocol";
import { createSkyNavState, SKY_STARS, stackSkyNavScenario } from "./sky-navigation.scenario";

function makeHand(cx: number, cy: number, pinchDist: number): SpatialHand {
  const s = 0.12;
  const palmSign = -1;
  const pts: SpatialLandmark[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  pts[0] = { x: cx, y: cy + s, z: 0 };
  for (const f of [
    { idx: 5, xOff: palmSign * 0.32 },
    { idx: 9, xOff: palmSign * 0.08 },
    { idx: 13, xOff: -palmSign * 0.14 },
    { idx: 17, xOff: -palmSign * 0.34 },
  ]) {
    const mx = cx + f.xOff * s;
    pts[f.idx] = { x: mx, y: cy, z: 0 };
    pts[f.idx + 1] = { x: mx, y: cy - s * 0.36, z: 0 };
    pts[f.idx + 2] = { x: mx, y: cy - s * 0.65, z: 0 };
    pts[f.idx + 3] = { x: mx, y: cy - s * 0.95, z: 0 };
  }
  pts[1] = { x: cx + palmSign * s * 0.35, y: cy + s * 0.55, z: 0 };
  pts[2] = { x: cx + palmSign * s * 0.5, y: cy + s * 0.3, z: 0 };
  pts[3] = { x: cx + palmSign * s * 0.52, y: cy + s * 0.06, z: 0 };
  pts[4] = { x: pts[8].x + palmSign * pinchDist * 0.56, y: pts[8].y, z: 0 };
  return buildSpatialHandFromLandmarks({ id: "h1", handedness: "Right", score: 0.96, landmarks: pts, mirrorX: false, aspectRatio: 16 / 9, engineId: "browser:mediapipe-hands" });
}

const study: UxProfileConfig = {
  ...DEFAULT_UX_PROFILE,
  enabledChannels: { ...DEFAULT_UX_PROFILE.enabledChannels, aim: true, select: true, pan: true, zoom: true, grabThrow: true, close: true, walkDepth: false },
  bindings: { aim: "index-ray", select: "pinch-release", pan: "pinch-drag", zoom: "two-hand-pinch", grabThrow: "pinch-grab", close: "open-palm-hold", walkDepth: "proxemic-scale" },
  pointerMapping: "comfort-box",
  comfortBox: { left: 0.16, right: 0.84, top: 0.16, bottom: 0.78 },
  restZoneBottomY: 0.88,
  requirePalmFacing: false,
  bimanualGraceMs: 140,
  adaptiveIdleNeutral: true,
};
const calibration = { ...DEFAULT_CALIBRATION, mirrorX: true, deadzone: 0.06, minCutoffHz: 1.4, betaSpeed: 0.08, pinchThreshold: 0.055 };
const W = 1280;
const H = 720;

/** Open hand for 0.5 s, pinch for `holdMs` while the hand drifts `drift` (camera width), release, open 0.3 s. */
function trial(holdMs: number, drift: number) {
  const engine = new SpatialGestureEngine();
  const outs: SpatialControlSignals[] = [];
  let t = 100;
  const push = (cx: number, pd: number) => {
    outs.push(engine.update({ hands: [makeHand(cx, 0.5, pd)], timestampMs: t, uxProfile: study, calibration }));
    t += 33;
  };
  for (let i = 0; i < 15; i++) push(0.5, 0.11);
  const n = Math.max(1, Math.round(holdMs / 33));
  for (let i = 1; i <= n; i++) push(0.5 + (drift * i) / n, 0.012);
  for (let i = 0; i < 10; i++) push(0.5 + drift, 0.11);
  const tapIdx = outs.findIndex((o, i) => i > 0 && o.primaryTapSeq > outs[i - 1].primaryTapSeq);
  const gestures = [...new Set(outs.slice(15).map((o) => o.gesture))].join(">");
  // Put Vega under the pointer where the tap landed, then run every engine frame through the scene.
  const st = createSkyNavState();
  st.view = { w: W, h: H };
  const vega = SKY_STARS.find((s) => s.id === "vega")!;
  const ref = outs[tapIdx >= 0 ? tapIdx : 15 + n - 1].pointer ?? { x: 0.5, y: 0.5 };
  const scale = Math.min(W, H) * 0.88 * st.zoom;
  st.panX = (ref.x * W - W / 2) / scale - vega.x;
  st.panY = (ref.y * H - H / 2) / scale - vega.y;
  let now = 100;
  for (const o of outs) {
    const f = createEmptySpatialFrame("webcam", true);
    f.controls = o;
    f.timestampMs = now;
    stackSkyNavScenario.step(st, f, { dtSec: 0.033, nowMs: now, tableLocked: false, mattingBackdrop: "checker", darkRoomBoost: false });
    now += 33;
  }
  return { holdMs, drift, tapFired: tapIdx >= 0, selected: st.selectedId, flash: st.flash?.text ?? null, gestures, notCounted: st.pinchesNotCounted };
}

/**
 * The real gesture engine with the sky-navigation study's recipe (index aim, pinch-release select, pinch-drag pan),
 * every frame fed into the scene the way Studio does. Proves a pinch tap can select, and that a pinch that can't
 * (held too long, or moved enough to pan) says why on screen instead of doing nothing.
 */
describe("Sky Navigation select with the real engine (study recipe)", () => {
  it("a quick, steady pinch over a star selects it", () => {
    for (const holdMs of [100, 200, 330, 430]) {
      const r = trial(holdMs, 0);
      expect(r.tapFired, `hold ${holdMs} ms`).toBe(true);
      expect(r.selected).toBe("vega");
      expect(r.flash).toBe("Selected: Vega");
    }
    // A little drift is fine (up to about 1.5% of the camera width).
    expect(trial(165, 0.012).selected).toBe("vega");
  });

  it("a pinch held too long doesn't select, and says so", () => {
    const r = trial(700, 0);
    expect(r.tapFired).toBe(false);
    expect(r.selected).toBeNull();
    expect(r.flash).toMatch(/^Pinch held 0\.\d s: too long for a select$/);
    expect(r.notCounted.heldTooLong).toBe(1);
  });

  it("a pinch that moves turns into a pan, doesn't select, and says so", () => {
    const r = trial(165, 0.03);
    expect(r.tapFired).toBe(false);
    expect(r.gestures).toContain("grab-pan");
    expect(r.selected).toBeNull();
    expect(r.flash).toBe("Pinch moved, so it panned (no select)");
    expect(r.notCounted.panned).toBe(1);
  });

  it("a deliberate pan (a long, big drag) stays quiet", () => {
    const r = trial(900, 0.25);
    expect(r.gestures).toContain("grab-pan");
    expect(r.flash).toBeNull();
    expect(r.notCounted.panned).toBe(0);
  });
});
