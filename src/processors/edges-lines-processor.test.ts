import { describe, expect, it } from "vitest";
import { decodeUint8Base64 } from "../protocol";
import { buildDepthProxyField, extractEdgesAndLinesFromRgba } from "./edges-lines-processor";
import { buildSpatialHandFromLandmarks } from "./gesture-engine";

describe("edges-lines-processor", () => {
  it("extracts edges and a dominant straight line from a high-contrast stripe image", () => {
    const w = 96;
    const h = 54;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const bright = y < 27 ? 240 : 12;
        const off = (y * w + x) * 4;
        rgba[off] = bright;
        rgba[off + 1] = bright;
        rgba[off + 2] = bright;
        rgba[off + 3] = 255;
      }
    }

    const res = extractEdgesAndLinesFromRgba(rgba, w, h, 40, false);
    expect(res.edges.width).toBe(w);
    expect(res.edges.height).toBe(h);
    expect(res.edges.density).toBeGreaterThan(0.01);
    expect(decodeUint8Base64(res.edges.gridBase64).length).toBe(w * h);
    expect(res.lines.length).toBeGreaterThanOrEqual(1);
    // Horizontal horizon boundary should have angle near 0° or 180°
    const topLine = res.lines[0];
    const distToHorizontal = Math.min(topLine.angleDeg, Math.abs(180 - topLine.angleDeg));
    expect(distToHorizontal).toBeLessThan(15);
  });

  it("builds a foreground depth proxy boosted at tracked hand scale", () => {
    const lms = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
    lms[0] = { x: 0.5, y: 0.72, z: 0 };
    lms[9] = { x: 0.5, y: 0.5, z: 0 };
    const hand = buildSpatialHandFromLandmarks({
      id: "near",
      handedness: "Right",
      score: 0.99,
      landmarks: lms,
    });
    const field = buildDepthProxyField({ hands: [hand] });
    expect(field.width).toBe(64);
    expect(field.height).toBe(36);
    expect(field.subjectDepthNorm).toBeGreaterThan(0.6);
    expect(decodeUint8Base64(field.gridBase64).length).toBe(64 * 36);
  });
});
