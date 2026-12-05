import { describe, expect, it, vi } from "vitest";
import {
  CustomTemporalOnnxBrowserRunner,
  type OnnxRuntimeLike,
} from "./custom-temporal-onnx.plugin";

describe("CustomTemporalOnnxBrowserRunner (standalone browser Gear 1 ONNX)", () => {
  it("runs lazy ONNX session, computes softmax probabilities, and applies hysteresis enter/exit thresholds", async () => {
    const logitsQueue: Float32Array[] = [
      new Float32Array([3.0, 0.1, 0.0]), // idle dominant
      new Float32Array([0.1, 4.0, 0.1]), // snap enters (>= 0.65) -> eventSeq = 1
      new Float32Array([0.4, 0.7, 0.0]), // snap holds (~0.49 >= exit 0.40) -> stays active, eventSeq = 1
      new Float32Array([3.5, 0.0, 0.0]), // idle returns (snap < 0.40) -> activeEvent = null
    ];
    let runCount = 0;
    const releaseSpy = vi.fn();

    const fakeOrt: OnnxRuntimeLike = {
      InferenceSession: {
        create: vi.fn(async () => ({
          inputNames: ["features"],
          outputNames: ["logits"],
          run: vi.fn(async () => {
            const logits = logitsQueue[Math.min(runCount++, logitsQueue.length - 1)];
            return { logits: { data: logits } };
          }),
          release: releaseSpy,
        })),
      },
      Tensor: class FakeTensor {
        constructor(
          public type: string,
          public data: Float32Array,
          public dims: readonly number[],
        ) {}
      },
    };

    const runner = new CustomTemporalOnnxBrowserRunner({
      id: "custom-temporal:snap-v1",
      featureProfile: "hand-v1",
      windowSize: 8,
      classes: ["idle", "snap", "wave"],
      thresholds: { enter: 0.65, exit: 0.4 },
    });

    expect(runner.isLoaded()).toBe(false);
    await runner.load("/tracker-models/snap-v1.onnx", fakeOrt);
    expect(runner.isLoaded()).toBe(true);

    const frame = { hands: [], pose: null, poses: [], face: null, faces: [] };

    const r0 = await runner.stepFrame(frame);
    expect(r0?.topClass).toBe("idle");
    expect(r0?.activeEvent).toBeNull();
    expect(r0?.eventSeq).toBe(0);

    const r1 = await runner.stepFrame(frame);
    expect(r1?.topClass).toBe("snap");
    expect(r1?.activeEvent).toBe("snap");
    expect(r1?.eventSeq).toBe(1);

    // Hysteresis holds snap while prob stays above exit threshold (0.40)
    const r2 = await runner.stepFrame(frame);
    expect(r2?.activeEvent).toBe("snap");
    expect(r2?.eventSeq).toBe(1);

    // Drops back to idle once below exit threshold
    const r3 = await runner.stepFrame(frame);
    expect(r3?.topClass).toBe("idle");
    expect(r3?.activeEvent).toBeNull();
    expect(r3?.eventSeq).toBe(1);

    await runner.dispose();
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(runner.isLoaded()).toBe(false);
  });
});
