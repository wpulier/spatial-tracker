import { describe, expect, it } from "vitest";
import { ConnectionLifecycle, HandSlotTracker } from "./connection-lifecycle";
import { buildSpatialHandFromLandmarks } from "./gesture-engine";
import type { SpatialLandmark } from "../protocol";

function makeMiniHand(cx: number, cy: number, handedness: "Left" | "Right") {
  const pts: SpatialLandmark[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  pts[0] = { x: cx, y: cy + 0.1, z: 0 };
  pts[5] = { x: cx - 0.03, y: cy, z: 0 };
  pts[9] = { x: cx, y: cy, z: 0 };
  pts[13] = { x: cx + 0.02, y: cy, z: 0 };
  pts[17] = { x: cx + 0.04, y: cy, z: 0 };
  pts[8] = { x: cx - 0.03, y: cy - 0.08, z: 0 };
  pts[4] = { x: cx - 0.02, y: cy - 0.07, z: 0 };
  return buildSpatialHandFromLandmarks({
    id: `h-${cx}-${cy}`,
    handedness,
    score: 0.95,
    landmarks: pts,
    mirrorX: false,
    aspectRatio: 16 / 9,
  });
}

describe("ConnectionLifecycle & HandSlotTracker", () => {
  it("uses ONE monotonic grace clock so partial dropout + 0-hand dropout NEVER stack", () => {
    const lc = new ConnectionLifecycle();

    // Engage zoom connection at t = 100
    const r0 = lc.step({
      latched: true,
      satisfied: true,
      channel: "zoom",
      nowMs: 100,
    });
    expect(r0.alive).toBe(true);
    expect(r0.phase).toBe("locked");
    expect(r0.justRecovered).toBe(false);

    // Partial dropout starts at t = 140 (1 hand blinks out) -> enters grace (zoom max 160ms)
    const r1 = lc.step({
      latched: true,
      satisfied: false,
      channel: "zoom",
      nowMs: 140,
    });
    expect(r1.alive).toBe(true);
    expect(r1.phase).toBe("grace");

    // At t = 230 (90ms into grace), BOTH hands briefly disappear (0 hands) -> SAME clock continues!
    const r2 = lc.step({
      latched: true,
      satisfied: false,
      zeroHands: true,
      channel: "zoom",
      nowMs: 230,
    });
    expect(r2.alive).toBe(true);
    expect(r2.phase).toBe("grace");
    expect(r2.graceElapsedMs).toBe(90);

    // At t = 330 (190ms elapsed > 180ms zero-hand max) -> MUST expire (never stacks to 340ms!)
    const r3 = lc.step({
      latched: true,
      satisfied: false,
      zeroHands: true,
      channel: "zoom",
      nowMs: 330,
    });
    expect(r3.alive).toBe(false);
    expect(lc.channel).toBeNull();
  });

  it("flags justRecovered === true on the exact recovery frame and clears it on the next frame", () => {
    const lc = new ConnectionLifecycle();
    lc.step({ latched: true, satisfied: true, channel: "pan", nowMs: 100 });
    const grace = lc.step({ latched: true, satisfied: false, channel: "pan", nowMs: 140 });
    expect(grace.alive).toBe(true);
    expect(grace.phase).toBe("grace");

    // Signal returns at t = 210 (70ms <= 110ms pan grace)
    const rec = lc.step({ latched: true, satisfied: true, channel: "pan", nowMs: 210 });
    expect(rec.alive).toBe(true);
    expect(rec.phase).toBe("locked");
    expect(rec.justRecovered).toBe(true);

    // Next steady frame
    const steady = lc.step({ latched: true, satisfied: true, channel: "pan", nowMs: 240 });
    expect(steady.alive).toBe(true);
    expect(steady.phase).toBe("locked");
    expect(steady.justRecovered).toBe(false);
  });

  it("supports immediate 0ms forceRelease() bypass for deliberate throws and fast pinch releases", () => {
    const lc = new ConnectionLifecycle();
    lc.step({ latched: true, satisfied: true, channel: "grabThrow", nowMs: 100 });
    expect(lc.channel).toBe("grabThrow");

    lc.forceRelease();
    expect(lc.channel).toBeNull();
    expect(lc.inGrace).toBe(false);
  });

  it("keeps persistent hand slot identity even when raw hands[0]/hands[1] array order swaps", () => {
    const tracker = new HandSlotTracker();
    const left1 = makeMiniHand(0.32, 0.5, "Left");
    const right1 = makeMiniHand(0.68, 0.5, "Right");
    const first = tracker.match([left1, right1], 100);
    expect(first.length).toBe(2);
    const leftSlot = first.find((s) => s.hand === left1)!.slot;
    const rightSlot = first.find((s) => s.hand === right1)!.slot;
    expect(leftSlot).not.toBe(rightSlot);

    // Next frame: detector swaps array order AND flips handedness label!
    const right2 = makeMiniHand(0.69, 0.51, "Left");
    const left2 = makeMiniHand(0.31, 0.49, "Right");
    const second = tracker.match([right2, left2], 130);

    const matchedRight = second.find((s) => s.hand === right2)!;
    const matchedLeft = second.find((s) => s.hand === left2)!;
    expect(matchedRight.slot).toBe(rightSlot);
    expect(matchedLeft.slot).toBe(leftSlot);
  });
});
