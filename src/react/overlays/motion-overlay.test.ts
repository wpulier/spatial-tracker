import { describe, expect, it, vi } from "vitest";
import { createEmptySpatialFrame, DEFAULT_LAYERS } from "../../protocol";
import { motionOverlayPlugin } from "./motion-overlay";

function createMockCtx() {
  const arcs: Array<{ x: number; y: number; r: number }> = [];
  const moves: Array<{ x: number; y: number }> = [];
  const lines: Array<{ x: number; y: number }> = [];
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => moves.push({ x, y })),
    lineTo: vi.fn((x: number, y: number) => lines.push({ x, y })),
    arc: vi.fn((x: number, y: number, r: number) => arcs.push({ x, y, r })),
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
  } as unknown as CanvasRenderingContext2D;
  return { ctx, arcs, moves, lines };
}

describe("motionOverlayPlugin coverRect projection", () => {
  it("projects flow vectors and LK point trails into coverRect on wide viewports", () => {
    const { ctx, arcs, moves, lines } = createMockCtx();
    const frame = createEmptySpatialFrame();
    frame.motionFlow = {
      width: 160,
      height: 90,
      meanVx: 0.05,
      meanVy: 0,
      magnitude: 0.2,
      gridCols: 2,
      gridRows: 2,
      vectors: [
        { vx: 0.05, vy: 0.02 },
        { vx: 0, vy: 0 },
        { vx: 0, vy: 0 },
        { vx: 0, vy: 0 },
      ],
      engineId: "backend:opencv-flow-lk",
    };
    frame.trackedPoints = [
      {
        id: "pt-1",
        x: 0.5,
        y: 0.5,
        vx: 0.01,
        vy: 0,
        trail: [
          { x: 0.25, y: 0.25 },
          { x: 0.5, y: 0.5 },
        ],
        occluded: false,
        confidence: 0.99,
      },
    ];

    // 16:9 camera inside tall/cropped stage -> coverRect x=-120, y=0, width=1080, height=900
    const coverRect = { x: -120, y: 0, width: 1080, height: 900 };
    motionOverlayPlugin.draw({
      ctx,
      offscreen: {} as HTMLCanvasElement,
      frame,
      layers: { ...DEFAULT_LAYERS, flow: true, points: true },
      width: 840,
      height: 900,
      compact: false,
      splitWipe: { enabled: false, x: 0.5 },
      coverRect,
    });

    // Cell (0,0) center is (0.25, 0.25) inside coverRect -> x = -120 + 270 = 150, y = 225
    expect(moves[0]).toEqual({ x: 150, y: 225 });
    expect(lines[0].x).toBeCloseTo(150 + 0.05 * 1080 * 2.8, 4);
    expect(lines[0].y).toBeCloseTo(225 + 0.02 * 900 * 2.8, 4);

    // Tracked point at (0.5, 0.5) inside coverRect -> x = -120 + 540 = 420, y = 450
    expect(moves[1]).toEqual({ x: 150, y: 225 });
    expect(lines[1]).toEqual({ x: 420, y: 450 });
    expect(arcs[0]).toEqual({ x: 420, y: 450, r: 3.8 });
  });
});
