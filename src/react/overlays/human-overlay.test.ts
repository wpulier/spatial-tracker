import { describe, expect, it } from "vitest";
import { createEmptySpatialFrame, DEFAULT_LAYERS } from "../../protocol";
import { humanOverlayPlugin } from "./human-overlay";

function makeRecordingCtx() {
  const arcs: Array<{ x: number; y: number; r: number }> = [];
  const moves: Array<{ x: number; y: number }> = [];
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    stroke() {},
    fill() {},
    setLineDash() {},
    strokeRect() {},
    fillRect() {},
    fillText() {},
    measureText: () => ({ width: 40 }),
    moveTo(x: number, y: number) {
      moves.push({ x, y });
    },
    lineTo() {},
    arc(x: number, y: number, r: number) {
      arcs.push({ x, y, r });
    },
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    font: "",
  } as unknown as CanvasRenderingContext2D;
  return { ctx, arcs, moves };
}

describe("humanOverlayPlugin coverRect projection", () => {
  it("projects hand and pose landmarks into coverRect when the viewport aspect ratio differs from 16:9", () => {
    const frame = createEmptySpatialFrame("webcam");
    frame.hands = [
      {
        id: "h0",
        handedness: "Right",
        score: 0.95,
        landmarks: Array.from({ length: 21 }, () => ({ x: 0.25, y: 0.5, z: 0 })),
        pinchDistance: 0.1,
        openness: 0.8,
        palmCenter: { x: 0.25, y: 0.5 },
        indexTip: { x: 0.25, y: 0.5 },
        scaleNorm: 0.2,
      },
    ];
    frame.pose = {
      rigFormat: "apple-vision-17",
      score: 0.92,
      landmarks: Array.from({ length: 17 }, () => ({ x: 0.75, y: 0.25, z: 0, visibility: 1 })),
    };

    // 16:9 camera (1600x900) inside a taller 1000x900 stage -> coverRect x=-300, y=0, w=1600, h=900
    const coverRect = { x: -300, y: 0, width: 1600, height: 900 };
    const { ctx, arcs } = makeRecordingCtx();

    humanOverlayPlugin.draw({
      ctx,
      offscreen: {} as HTMLCanvasElement,
      frame,
      layers: { ...DEFAULT_LAYERS, hands: true, pose: true },
      width: 1000,
      height: 900,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect,
    });

    // Hand landmark (0.25, 0.5) inside coverRect -> x = -300 + 0.25*1600 = 100 (NOT 0.25*1000 = 250!)
    expect(arcs.some((a) => Math.abs(a.x - 100) < 0.01 && Math.abs(a.y - 450) < 0.01)).toBe(true);
    // Pose landmark (0.75, 0.25) inside coverRect -> x = -300 + 0.75*1600 = 900, y = 225
    expect(arcs.some((a) => Math.abs(a.x - 900) < 0.01 && Math.abs(a.y - 225) < 0.01)).toBe(true);
  });
});
