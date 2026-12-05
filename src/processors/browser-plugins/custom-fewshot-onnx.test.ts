import { describe, expect, it } from "vitest";
import {
  CustomFewShotOnnxBrowserRunner,
  preprocessRgbaForFewShot,
} from "./custom-fewshot-onnx.plugin";
import type { OnnxRuntimeLike } from "./custom-temporal-onnx.plugin";

describe("CustomFewShotOnnxBrowserRunner", () => {
  it("preprocesses RGBA into normalized NCHW tensor with optional horizontal mirror", () => {
    const rgba = new Uint8ClampedArray(2 * 1 * 4);
    rgba.set([255, 0, 0, 255, 0, 0, 255, 255], 0);
    const unmirrored = preprocessRgbaForFewShot(rgba, 2, 1, 16, false);
    const mirrored = preprocessRgbaForFewShot(rgba, 2, 1, 16, true);
    expect(unmirrored.length).toBe(3 * 16 * 16);
    expect(unmirrored[0]).toBeCloseTo(1, 4);
    expect(mirrored[0]).toBeCloseTo(0, 4);
  });

  it("classifies RGBA crops and rejects background / low-confidence predictions", async () => {
    const fakeOrt: OnnxRuntimeLike = {
      Tensor: class {
        constructor(
          public type: string,
          public data: Float32Array,
          public dims: readonly number[],
        ) {}
      },
      InferenceSession: {
        async create() {
          return {
            inputNames: ["image"],
            outputNames: ["logits"],
            async run() {
              return {
                logits: {
                  data: new Float32Array([-1.0, 4.2, -0.5]),
                  dims: [1, 3],
                },
              };
            },
          };
        },
      },
    };

    const runner = new CustomFewShotOnnxBrowserRunner({
      id: "custom-fewshot:mug-vs-cup",
      classes: ["background", "mug", "pen"],
      inputSize: 64,
      confThreshold: 0.5,
    });
    await runner.loadFromUrl("/tracker-models/mug-vs-cup.onnx", { ortModule: fakeOrt });
    const rgba = new Uint8ClampedArray(64 * 64 * 4).fill(200);
    const res = await runner.classifyRgba(rgba, 64, 64);
    expect(res.topClass).toBe("mug");
    expect(res.activeEvent).toBe("mug");
    expect(res.confidence).toBeGreaterThan(0.9);
    expect(runner.toSpatialObjects(res)).toHaveLength(1);
    expect(runner.toCustomCategoryOutput(res).label).toBe("mug");
    runner.dispose();
  });
});
