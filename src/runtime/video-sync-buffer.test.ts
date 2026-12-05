import { describe, expect, it, vi } from "vitest";
import type { SpatialFrameTiming } from "../protocol";
import {
  predictKinematicPosition,
  resolveAnchorSourceFrameId,
  VideoFrameSyncBuffer,
} from "./video-sync-buffer";

function makeFakeOwnedSurface(label: string) {
  const close = vi.fn();
  return {
    surface: { label, close } as unknown as VideoFrame,
    close,
  };
}

describe("VideoFrameSyncBuffer & frame correlation", () => {
  it("matches exact sourceFrameId in frame-locked mode and supports anchorPolicy across async lanes", () => {
    const buf = new VideoFrameSyncBuffer({ maxFrames: 6, mode: "frame-locked", maxDelayMs: 150 });
    const closes: Array<ReturnType<typeof vi.fn>> = [];

    for (let id = 10; id <= 15; id++) {
      const f = makeFakeOwnedSurface(`f${id}`);
      closes.push(f.close);
      buf.pushSurface({
        sourceFrameId: id,
        captureTsMs: id * 16,
        width: 640,
        height: 360,
        surface: f.surface,
        owned: true,
      });
    }

    const timing: SpatialFrameTiming = {
      sourceFrameId: 15,
      captureTsMs: 15 * 16,
      videoFrameIndexed: true,
      modalityFrames: {
        hands: { sourceFrameId: 14, captureTsMs: 14 * 16, latencyMs: 16 },
        segmentation: { sourceFrameId: 12, captureTsMs: 12 * 16, latencyMs: 48 },
        depth: { sourceFrameId: 11, captureTsMs: 11 * 16, latencyMs: 64 },
      },
    };

    // Anchored to segmentation -> locks exactly to frame 12
    const segLock = buf.resolve(timing, { anchorPolicy: { kind: "modality", modality: "segmentation" } });
    expect(segLock?.sourceFrameId).toBe(12);
    expect(segLock?.effectiveMode).toBe("frame-locked");
    expect(segLock?.skewFrames).toBe(0);
    expect(segLock?.degradedReason).toBeUndefined();

    // Anchored to min-modalities (hands + depth) -> locks to frame 11
    const minLock = buf.resolve(timing, {
      anchorPolicy: { kind: "min-modalities", modalities: ["hands", "depth"] },
    });
    expect(minLock?.sourceFrameId).toBe(11);
    expect(resolveAnchorSourceFrameId(timing, { kind: "min-modalities", modalities: ["hands", "segmentation"] })).toBe(12);

    // Lowest-latency mode always returns newest frame 15
    const lowLat = buf.resolve(timing, { mode: "lowest-latency" });
    expect(lowLat?.sourceFrameId).toBe(15);
    expect(lowLat?.effectiveMode).toBe("lowest-latency");

    // Dispose deterministically closes every owned handle (zero GPU texture leaks)
    buf.dispose();
    expect(buf.size()).toBe(0);
    for (const c of closes) {
      expect(c).toHaveBeenCalledTimes(1);
    }
  });

  it("evicts oldest handles with .close(), clamps maxDelayMs, and degrades cleanly on unindexed MJPEG", () => {
    const buf = new VideoFrameSyncBuffer({ maxFrames: 3, mode: "frame-locked", maxDelayMs: 40 });
    const f1 = makeFakeOwnedSurface("f1");
    const f2 = makeFakeOwnedSurface("f2");
    const f3 = makeFakeOwnedSurface("f3");
    const f4 = makeFakeOwnedSurface("f4");

    buf.pushSurface({ sourceFrameId: 1, captureTsMs: 100, width: 320, height: 180, surface: f1.surface, owned: true });
    buf.pushSurface({ sourceFrameId: 2, captureTsMs: 130, width: 320, height: 180, surface: f2.surface, owned: true });
    buf.pushSurface({ sourceFrameId: 3, captureTsMs: 170, width: 320, height: 180, surface: f3.surface, owned: true });
    buf.pushSurface({ sourceFrameId: 4, captureTsMs: 200, width: 320, height: 180, surface: f4.surface, owned: true });

    // Frame 1 was evicted and closed when frame 4 arrived
    expect(f1.close).toHaveBeenCalledTimes(1);
    expect(f2.close).not.toHaveBeenCalled();

    // Anchor at frame 2 (ts=130) is >40ms older than newest (ts=200) -> clamped to frame 3 (ts=170)
    const clamped = buf.resolve(
      {
        sourceFrameId: 4,
        captureTsMs: 200,
        videoFrameIndexed: true,
        modalityFrames: { depth: { sourceFrameId: 2, captureTsMs: 130, latencyMs: 70 } },
      },
      { anchorPolicy: { kind: "modality", modality: "depth" }, nowMs: 200 },
    );
    expect(clamped?.sourceFrameId).toBe(3);
    expect(clamped?.degradedReason).toBe("max-delay-clamped");

    // Unindexed MJPEG (blackmagic / native-ane) degrades explicitly to lowest-latency
    const mjpeg = buf.resolve({
      sourceFrameId: 4,
      captureTsMs: 200,
      videoFrameIndexed: false,
      modalityFrames: { pose: { sourceFrameId: 2, captureTsMs: 130, latencyMs: 70 } },
    });
    expect(mjpeg?.effectiveMode).toBe("lowest-latency");
    expect(mjpeg?.sourceFrameId).toBe(4);
    expect(mjpeg?.degradedReason).toBe("mjpeg-unindexed");

    buf.dispose();
  });

  it("predicts kinematic 2D positions forward with a bounded maxHorizonMs", () => {
    const p = predictKinematicPosition({ x: 0.4, y: 0.5 }, { x: 2.0, y: -1.0 }, 25, 45);
    expect(p.x).toBeCloseTo(0.45, 5);
    expect(p.y).toBeCloseTo(0.475, 5);

    // Clamps to maxHorizonMs=45 even when latency is 150ms
    const clamped = predictKinematicPosition({ x: 0.4, y: 0.5 }, { x: 2.0, y: 0 }, 150, 45);
    expect(clamped.x).toBeCloseTo(0.49, 5);

    // Zero or negative latency returns unchanged position
    expect(predictKinematicPosition({ x: 0.2, y: 0.8 }, { x: 5, y: 5 }, 0)).toEqual({ x: 0.2, y: 0.8 });
  });
});
