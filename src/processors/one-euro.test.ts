import { describe, expect, it } from "vitest";
import { OneEuroFilter, OneEuroFilter2D } from "./one-euro";

describe("OneEuroFilter", () => {
  it("heavily smooths tiny stationary jitter while responding rapidly to large jumps", () => {
    const f = new OneEuroFilter(1.2, 0.15, 1.0);
    let t = 0;
    f.filter(0.5, t);

    // Feed alternating micro-jitter ±0.008 around 0.5
    const jitterOutputs: number[] = [];
    for (let i = 0; i < 20; i++) {
      t += 16.67;
      const noisy = 0.5 + (i % 2 === 0 ? 0.008 : -0.008);
      jitterOutputs.push(f.filter(noisy, t));
    }
    const maxJitter = Math.max(...jitterOutputs.map((v) => Math.abs(v - 0.5)));
    expect(maxJitter).toBeLessThan(0.005);

    // Rapid intentional swipe to 0.9 should converge quickly
    let afterSwipe = 0.5;
    for (let i = 0; i < 8; i++) {
      t += 16.67;
      afterSwipe = f.filter(0.9, t);
    }
    expect(afterSwipe).toBeGreaterThan(0.72);
  });

  it("resets cleanly on 2D filter", () => {
    const f2 = new OneEuroFilter2D();
    const p1 = f2.filter(0.2, 0.8, 100);
    expect(p1).toEqual({ x: 0.2, y: 0.8 });
    f2.reset();
    const p2 = f2.filter(0.9, 0.1, 200);
    expect(p2).toEqual({ x: 0.9, y: 0.1 });
  });
});
