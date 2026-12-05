import { describe, expect, it } from "vitest";
import { createEmptySpatialFrame, type SpatialFrame } from "../../../protocol";
import { createSkyNavState, SKY_STARS, stackSkyNavScenario, type SkyNavState } from "./sky-navigation.scenario";

const W = 1280;
const H = 720;
const ctxBase = { tableLocked: false, mattingBackdrop: "checker", darkRoomBoost: false } as const;

/** The normalized pointer that lands on a sky point at the state's pan and zoom. */
function pointerOn(st: SkyNavState, x: number, y: number) {
  const scale = Math.min(W, H) * 0.88 * st.zoom;
  return { x: (W * 0.5 + (x + st.panX) * scale) / W, y: (H * 0.5 + (y + st.panY) * scale) / H, confidence: 1 };
}

function frameWith(pointer: { x: number; y: number; confidence: number } | null, tapSeq: number, dismissSeq = 0): SpatialFrame {
  const f = createEmptySpatialFrame("webcam", true);
  f.controls.pointer = pointer;
  f.controls.primaryTapSeq = tapSeq;
  f.controls.dismissSeq = dismissSeq;
  return f;
}

function step(st: SkyNavState, f: SpatialFrame, nowMs: number) {
  return stackSkyNavScenario.step(st, f, { ...ctxBase, dtSec: 0.016, nowMs });
}

const star = (id: string) => SKY_STARS.find((s) => s.id === id)!;

describe("Sky Navigation select / deselect", () => {
  it("selects a star under the pointer on a pinch tap, and keeps it selected until deselected", () => {
    const st = createSkyNavState();
    st.view = { w: W, h: H };
    const vega = star("vega");
    const res = step(st, frameWith(pointerOn(st, vega.x, vega.y), 1), 1000);
    expect(st.selectedId).toBe("vega");
    expect(st.flash?.kind).toBe("select");
    expect(res.statusLine).toContain("Selected Vega");
    // Frames with no new tap leave the selection alone.
    step(st, frameWith(pointerOn(st, 0.3, 0.3), 1), 1100);
    expect(st.selectedId).toBe("vega");
  });

  it("deselects on a pinch tap on empty sky, and says so", () => {
    const st = createSkyNavState();
    st.view = { w: W, h: H };
    step(st, frameWith(pointerOn(st, star("altair").x, star("altair").y), 1), 1000);
    expect(st.selectedId).toBe("altair");
    step(st, frameWith(pointerOn(st, -0.35, 0.3), 2), 1500);
    expect(st.selectedId).toBeNull();
    expect(st.deselections).toBe(1);
    expect(st.flash).toMatchObject({ kind: "deselect", text: "Deselected Altair" });
  });

  it("a tap on empty sky with nothing selected is a miss, not a deselect", () => {
    const st = createSkyNavState();
    st.view = { w: W, h: H };
    step(st, frameWith(pointerOn(st, -0.35, 0.3), 1), 1000);
    expect(st.selectedId).toBeNull();
    expect(st.deselections).toBe(0);
    expect(st.flash?.kind).toBe("miss");
  });

  it("a star only exists from its zoom level: Albireo can't be picked at 1×, but can at 4×", () => {
    const st = createSkyNavState();
    st.view = { w: W, h: H };
    const alb = star("albireo");
    step(st, frameWith(pointerOn(st, alb.x, alb.y), 1), 1000);
    expect(st.selectedId).toBeNull();
    st.zoom = 4;
    step(st, frameWith(pointerOn(st, alb.x, alb.y), 2), 1200);
    expect(st.selectedId).toBe("albireo");
  });

  it("the always-there stars stay selectable when zoomed out below 1×", () => {
    const st = createSkyNavState();
    st.view = { w: W, h: H };
    st.zoom = 0.6;
    const vega = star("vega");
    step(st, frameWith(pointerOn(st, vega.x, vega.y), 1), 1000);
    expect(st.selectedId).toBe("vega");
  });

  it("the tight 40× pair is only separable when zoomed in: each half selects on its own", () => {
    const st = createSkyNavState();
    st.view = { w: W, h: H };
    st.zoom = 40;
    const a = star("pair-a");
    const b = star("pair-b");
    // Pan so the pair sits mid-screen.
    st.panX = -a.x;
    st.panY = -a.y;
    step(st, frameWith(pointerOn(st, a.x, a.y), 1), 1000);
    expect(st.selectedId).toBe("pair-a");
    step(st, frameWith(pointerOn(st, b.x, b.y), 2), 1300);
    expect(st.selectedId).toBe("pair-b");
    expect(st.selections).toBe(2);
  });

  it("an open palm deselects first and only closes a card when nothing is selected", () => {
    const st = createSkyNavState();
    st.view = { w: W, h: H };
    const openBefore = st.openCards.filter((c) => !c.closed).length;
    step(st, frameWith(pointerOn(st, star("deneb").x, star("deneb").y), 1), 1000);
    expect(st.selectedId).toBe("deneb");
    step(st, frameWith(null, 1, 1), 1500);
    expect(st.selectedId).toBeNull();
    expect(st.openCards.filter((c) => !c.closed).length).toBe(openBefore);
    step(st, frameWith(null, 1, 2), 2000);
    expect(st.openCards.filter((c) => !c.closed).length).toBe(openBefore - 1);
  });
});

describe("Sky Navigation mouse click (Studio's stage click)", () => {
  const clickStep = (st: SkyNavState, pt: { x: number; y: number } | null, seq: number, nowMs: number) =>
    stackSkyNavScenario.step(st, frameWith(null, 0), { ...ctxBase, dtSec: 0.016, nowMs, stageClickPt: pt, stageClickSeq: seq });

  it("a click on a star selects it, a click on empty sky deselects it", () => {
    const st = createSkyNavState();
    st.view = { w: W, h: H };
    clickStep(st, null, 0, 900);
    clickStep(st, pointerOn(st, star("deneb").x, star("deneb").y), 1, 1000);
    expect(st.selectedId).toBe("deneb");
    expect(st.flash?.text).toBe("Selected: Deneb (click)");
    clickStep(st, pointerOn(st, -0.35, 0.3), 2, 1500);
    expect(st.selectedId).toBeNull();
    expect(st.flash?.text).toBe("Deselected Deneb (click)");
  });

  it("a click made before the scene opened doesn't act", () => {
    const st = createSkyNavState();
    st.view = { w: W, h: H };
    clickStep(st, pointerOn(st, star("vega").x, star("vega").y), 3, 1000);
    expect(st.selectedId).toBeNull();
  });
});

describe("Sky Navigation in Live AR (camera cover-fit)", () => {
  it("hits the star under the cursor as Studio draws it, not the raw pointer", () => {
    const st = createSkyNavState();
    // A wide stage showing a 16:9 camera cover-fit: the camera's top and bottom are cropped.
    st.view = { w: 1200, h: 400, srcW: 1280, srcH: 720, isAr: true };
    const vega = star("vega");
    const scale = Math.min(1200, 400) * 0.88 * st.zoom;
    const sx = 600 + vega.x * scale;
    const sy = 200 + vega.y * scale;
    // Invert the cover fit: stage px -> camera-normalized pointer.
    const k = Math.max(1200 / 1280, 400 / 720);
    const dw = 1280 * k;
    const dh = 720 * k;
    const ptr = { x: (sx - (1200 - dw) / 2) / dw, y: (sy - (400 - dh) / 2) / dh, confidence: 1 };
    const f = frameWith(ptr, 1);
    stackSkyNavScenario.step(st, f, { ...ctxBase, dtSec: 0.016, nowMs: 1000 });
    expect(st.selectedId).toBe("vega");
  });
});
