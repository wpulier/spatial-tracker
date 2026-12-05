import { describe, expect, it } from "vitest";
import {
  computeLetterboxMeta,
  CustomDetectorOnnxBrowserRunner,
  decodeCustomDetectorOutputs,
  unmapLetterboxXyxyToNorm,
} from "./custom-detector-onnx.plugin";
import type { OnnxRuntimeLike } from "./custom-temporal-onnx.plugin";

describe("CustomDetectorOnnxBrowserRunner & pure decoders", () => {
  it("unmaps letterbox coordinates accurately on 16:9 frames", () => {
    // 640x360 letterboxed into 640x640 -> scale=1.0, padX=0, padY=140
    const lb = computeLetterboxMeta(640, 360, 640);
    expect(lb.scale).toBeCloseTo(1, 4);
    expect(lb.padX).toBe(0);
    expect(lb.padY).toBe(140);

    // Center box in source: x=[160..480] (0.25..0.75), y=[90..270] (0.25..0.75) -> letterbox y=[230..410]
    const norm = unmapLetterboxXyxyToNorm(160, 230, 480, 410, lb);
    expect(norm).not.toBeNull();
    expect(norm!.x).toBeCloseTo(0.25, 3);
    expect(norm!.y).toBeCloseTo(0.25, 3);
    expect(norm!.w).toBeCloseTo(0.5, 3);
    expect(norm!.h).toBeCloseTo(0.5, 3);
  });

  it("decodes yolo-e2e [1, N, 6] NMS-free outputs cleanly", () => {
    const lb = computeLetterboxMeta(640, 640, 640);
    const out = decodeCustomDetectorOutputs(
      [
        {
          dims: [1, 2, 6],
          data: new Float32Array([
            64, 128, 320, 384, 0.91, 0, // mug
            10, 10, 50, 50, 0.12, 1, // below threshold
          ]),
        },
      ],
      {
        outputFormat: "yolo-e2e",
        classes: ["mug", "wand"],
        letterbox: lb,
        confThreshold: 0.3,
        engineId: "custom-detector:desk",
      },
    );
    expect(out).toHaveLength(1);
    expect(out[0].label).toBe("mug");
    expect(out[0].score).toBeCloseTo(0.91, 3);
    expect(out[0].bbox.x).toBeCloseTo(0.1, 3);
    expect(out[0].bbox.y).toBeCloseTo(0.2, 3);
    expect(out[0].bbox.w).toBeCloseTo(0.4, 3);
    expect(out[0].bbox.h).toBeCloseTo(0.4, 3);
  });

  it("decodes yolo-v8 [1, 4+C, N] outputs and suppresses duplicate boxes via class-aware NMS", () => {
    const lb = computeLetterboxMeta(640, 640, 640);
    // 2 classes -> 6 rows x 3 boxes (channel-first [1, 6, 3]):
    // box 0 & box 1 strongly overlap for class 0; box 2 is separate for class 1
    const data = new Float32Array([
      320, 324, 100, // cx
      320, 322, 100, // cy
      200, 198, 80, // w
      200, 196, 80, // h
      0.88, 0.72, 0.05, // class 0 score
      0.04, 0.03, 0.85, // class 1 score
    ]);
    const out = decodeCustomDetectorOutputs([{ dims: [1, 6, 3], data }], {
      outputFormat: "yolo-v8",
      classes: ["mug", "wand"],
      letterbox: lb,
      confThreshold: 0.3,
      iouThreshold: 0.45,
      engineId: "custom-detector:desk-v8",
    });
    expect(out).toHaveLength(2);
    expect(out.map((o) => o.label)).toEqual(["mug", "wand"]);
    expect(out[0].score).toBeCloseTo(0.88, 2);
  });

  it("falls back cleanly from webgpu to wasm and executes end-to-end RGBA detection", async () => {
    const attempted: string[][] = [];
    const mockOrt: OnnxRuntimeLike = {
      Tensor: class {
        constructor(
          public type: string,
          public data: Float32Array,
          public dims: readonly number[],
        ) {}
      },
      InferenceSession: {
        async create(_src, opts) {
          const eps = opts?.executionProviders ?? [];
          attempted.push(eps);
          if (eps.includes("webgpu")) {
            throw new Error("WebGPU adapter unavailable in test");
          }
          return {
            inputNames: ["images"],
            outputNames: ["detections"],
            async run() {
              return {
                detections: {
                  dims: [1, 1, 6],
                  data: new Float32Array([0.2, 0.2, 0.8, 0.8, 0.92, 1]),
                } as unknown as { data: ArrayLike<number> },
              };
            },
          };
        },
      },
    };

    const runner = new CustomDetectorOnnxBrowserRunner({
      id: "custom-detector:test",
      classes: ["cup", "controller"],
      inputSize: 128,
      outputFormat: "yolo-e2e",
    });
    await runner.load(new Uint8Array([1, 2, 3, 4]), mockOrt);
    expect(attempted).toEqual([["webgpu"], ["wasm"]]);
    expect(runner.activeProvider).toBe("wasm");

    const rgba = new Uint8ClampedArray(128 * 128 * 4).fill(128);
    const res = await runner.detectFromRgba(rgba, 128, 128);
    expect(res.objects).toHaveLength(1);
    expect(res.objects[0].label).toBe("controller");
    expect(res.objects[0].bbox.x).toBeCloseTo(0.2, 2);
    await runner.dispose();
  });
});
