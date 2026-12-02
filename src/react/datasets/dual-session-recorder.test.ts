import { describe, expect, it, vi } from "vitest";
import { createEmptySpatialFrame } from "../../protocol";
import { serializeFrameToTraceRow } from "./dual-session-recorder";

describe("DualSessionRecorder trace serialization", () => {
  it("serializes SpatialFrame hand ratios, gestures, and flag markers into aligned JSONL rows", () => {
    const frame = createEmptySpatialFrame("webcam", true);
    frame.frameSeq = 42;
    frame.source.fps = 30;
    frame.activeEngines = { hands: "backend:mediapipe-hands" };
    frame.hands = [
      {
        id: "h-left",
        handedness: "Left",
        score: 0.96,
        landmarks: [],
        palmCenter: { x: 0.34, y: 0.62 },
        indexTip: { x: 0.35, y: 0.58 },
        pinchDistance: 0.012,
        scaleNorm: 0.14,
        openness: 0.31,
        engineId: "backend:mediapipe-hands",
      },
    ];
    frame.controls.gesture = "grab-pan";
    frame.controls.grabActive = true;
    frame.controls.pinchStrength = 0.92;
    frame.controls.primaryTapSeq = 3;
    frame.controls.dismissSeq = 1;
    frame.controls.pointer = { x: 0.41, y: 0.52, confidence: 0.95 };
    frame.controls.connection = {
      channel: "pan",
      primitiveId: "pinch-drag",
      topology: "tether",
      phase: "locked",
      coordSpace: "viewport",
      pointA: { x: 0.34, y: 0.62 },
      label: "Pan Tether",
    };

    const row = serializeFrameToTraceRow(frame, 1420.5, true, 17);
    expect(row.seq).toBe(42);
    expect(row.tMs).toBe(1420.5);
    expect(row.videoTimeSec).toBe(1.4205);
    expect(row.gesture).toBe("grab-pan");
    expect(row.activeChannel).toBe("pan");
    expect(row.selectSeq).toBe(3);
    expect(row.deselectSeq).toBe(1);
    expect(row.connectionPhase).toBe("locked");
    expect(row.uniqueHandsTick).toBe(17);
    expect(row.handsCount).toBe(1);
    expect(row.flagged).toBe(true);
    const hands = row.hands as Array<Record<string, unknown>>;
    expect(hands[0].pinchRatio).toBeCloseTo(0.012 / 0.14, 3);
    expect(vi.isMockFunction(serializeFrameToTraceRow)).toBe(false);
  });
});

describe("DualSessionRecorder timebase", () => {
  it("puts the trace on the original video's clock: 0 is the recorder's first frame, not start()", async () => {
    const { rebaseTraceToVideoStart } = await import("./dual-session-recorder");
    // start() at 0, first encoded frame 120 ms later
    const rows = [0, 100, 120, 160, 1200].map((tMs, i) => ({ seq: i, tMs, videoTimeSec: tMs / 1000 }));
    const out = rebaseTraceToVideoStart(rows, 120);
    expect(out.map((r) => r.tMs)).toEqual([0, 0, 40, 1080]); // 0 ms row is before the video: dropped
    expect(out.map((r) => r.seq)).toEqual([1, 2, 3, 4]);
    expect(out.at(-1)?.videoTimeSec).toBe(1.08);
  });
});
