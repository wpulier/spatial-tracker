import { describe, expect, it } from "vitest";
import { createEmptySpatialFrame } from "../protocol";
import { GymEvaluator } from "./gym-evaluator";

describe("GymEvaluator Confusion Matrix, False-Trigger Detection & Clumsy-User Gauntlet", () => {
  it("records true negatives during clean Neutral Hold and flags crimson false positives immediately", () => {
    const gym = new GymEvaluator();
    gym.stopGauntlet();

    for (let i = 0; i < 20; i++) {
      const f = createEmptySpatialFrame("webcam", true);
      f.timestampMs = i * 33;
      f.controls.gesture = "idle";
      gym.recordFrame(f, "idle");
    }
    expect(gym.getScorecard().falsePositiveRatePct).toBe(0);
    expect(gym.getScorecard().grade).toBe("A+");

    // Inject a false positive (grab-pan firing while user intended point) -> increments hijacks & red flash!
    const hijacked = createEmptySpatialFrame("webcam", true);
    hijacked.timestampMs = 900;
    hijacked.controls.gesture = "grab-pan";
    gym.recordFrame(hijacked, "point");

    const card = gym.getScorecard();
    expect(card.crossGestureHijacks).toBe(1);
    expect(card.confusion.point["grab-pan"]).toBe(1);
    expect(card.recentFalseTriggers.length).toBe(1);
    expect(gym.getActiveRedFlash("grab-pan", 1200)?.kind).toBe("red-false");
    expect(gym.getActiveRedFlash("point", 1200)?.kind).toBe("red-hijacked");
  });

  it("advances Clumsy-User Gauntlet smoothly from 5s Neutral Shield through Aim -> Select", () => {
    const gym = new GymEvaluator();
    gym.resetGauntlet(100);

    // 5.2 seconds of clean idle
    for (let t = 150; t <= 5300; t += 50) {
      const f = createEmptySpatialFrame("webcam", true);
      f.timestampMs = t;
      f.controls.gesture = "idle";
      gym.recordFrame(f);
    }
    expect(gym.getGauntletSnapshot().step).toBe("aim-step");

    // 1.8 seconds of clean pointing
    for (let t = 5350; t <= 7200; t += 50) {
      const f = createEmptySpatialFrame("webcam", true);
      f.timestampMs = t;
      f.controls.gesture = "point";
      gym.recordFrame(f);
    }
    expect(gym.getGauntletSnapshot().step).toBe("select-step");

    // Clean select tap
    const fTap = createEmptySpatialFrame("webcam", true);
    fTap.timestampMs = 7300;
    fTap.controls.gesture = "pinch-tap";
    fTap.controls.primaryTapSeq = 1;
    gym.recordFrame(fTap);
    expect(gym.getGauntletSnapshot().step).toBe("zoom-step");
  });
});
