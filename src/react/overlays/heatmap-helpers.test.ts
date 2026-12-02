import { describe, expect, it, vi } from "vitest";
import { encodeUint8Base64 } from "../../protocol";
import { drawHeatmapGrid, drawInstanceMaskSet } from "./heatmap-helpers";

function createMockCanvasPair() {
  const drawImageCalls: Array<{ dx: number; dy: number; dw: number; dh: number }> = [];
  const mainCtx = {
    save: vi.fn(),
    restore: vi.fn(),
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high",
    drawImage: vi.fn((_img: unknown, dx: number, dy: number, dw: number, dh: number) => {
      drawImageCalls.push({ dx, dy, dw, dh });
    }),
  } as unknown as CanvasRenderingContext2D;

  const offscreen = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => ({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData: vi.fn(),
    })),
  } as unknown as HTMLCanvasElement;

  return { mainCtx, offscreen, drawImageCalls };
}

describe("heatmap-helpers object-cover destRect alignment", () => {
  it("draws heatmaps into exact coverRect on ultra-wide viewports instead of stretching to (0,0,w,h)", () => {
    const { mainCtx, offscreen, drawImageCalls } = createMockCanvasPair();
    const grid = new Uint8Array(4 * 4).fill(180);
    const b64 = encodeUint8Base64(grid);

    // 16:9 camera (1280x720) inside ultra-wide 21:9 stage (1920x720) -> scale=1.5, dw=1920, dh=1080, dy=-180
    const coverRect = { x: 0, y: -180, width: 1920, height: 1080 };
    drawHeatmapGrid(mainCtx, offscreen, b64, 4, 4, 1920, 720, "depth", 0.52, coverRect);

    expect(drawImageCalls).toEqual([{ dx: 0, dy: -180, dw: 1920, dh: 1080 }]);

    // Without destRect, defaults cleanly to (0, 0, w, h)
    drawHeatmapGrid(mainCtx, offscreen, b64, 4, 4, 1920, 720, "depth", 0.52);
    expect(drawImageCalls[1]).toEqual({ dx: 0, dy: 0, dw: 1920, dh: 720 });
  });

  it("draws instance mask sets into exact coverRect when provided", () => {
    const { mainCtx, offscreen, drawImageCalls } = createMockCanvasPair();
    const ids = new Uint8Array(4 * 4).fill(1);
    const coverRect = { x: -120, y: 0, width: 1080, height: 900 };

    drawInstanceMaskSet(
      mainCtx,
      offscreen,
      { width: 4, height: 4, idMapBase64: encodeUint8Base64(ids), instances: [] },
      840,
      900,
      0.92,
      coverRect,
    );

    expect(drawImageCalls).toEqual([{ dx: -120, dy: 0, dw: 1080, dh: 900 }]);
  });
});
