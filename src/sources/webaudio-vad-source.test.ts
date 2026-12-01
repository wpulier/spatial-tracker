import { describe, expect, it } from "vitest";
import type { SpatialFace } from "../protocol";
import {
  computeRmsDbFromSamples,
  resampleTo16kPcm512,
  scoreActiveSpeakersFromAudioAndFaces,
} from "./webaudio-vad-source";

function makeFace(id: string, jawOpen: number): SpatialFace {
  return {
    id,
    subjectTrackId: id,
    center: { x: 0.5, y: 0.4 },
    scaleNorm: 0.2,
    yawDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    blendshapes: { jawOpen },
  };
}

describe("WebAudio VAD + Multi-Face Active Speaker Scoring", () => {
  it("computes accurate RMS dB across silence and loud voice buffers", () => {
    const silence = new Float32Array(128);
    expect(computeRmsDbFromSamples(silence)).toBe(-70);

    const loud = new Float32Array(128).fill(0.25);
    const db = computeRmsDbFromSamples(loud);
    expect(db).toBeGreaterThan(-15);
    expect(db).toBeLessThan(-10);
  });

  it("identifies the actively speaking person in a multi-face room via lip-sync fusion", () => {
    const faces = [makeFace("S1", 0.03), makeFace("S2", 0.36)];
    const state = scoreActiveSpeakersFromAudioAndFaces({
      rmsDb: -22,
      vadActive: true,
      faces,
    });
    expect(state.vadActive).toBe(true);
    expect(state.activeSpeakerTrackId).toBe("S2");
    expect(state.speakerScores?.S2).toBeGreaterThan(state.speakerScores?.S1 ?? 0);
  });

  it("returns no active speaker when mic VAD is silent even if a user yawns", () => {
    const faces = [makeFace("S1", 0.5)];
    const state = scoreActiveSpeakersFromAudioAndFaces({
      rmsDb: -62,
      vadActive: false,
      faces,
    });
    expect(state.vadActive).toBe(false);
    expect(state.activeSpeakerTrackId).toBeNull();
  });

  it("resamples 48kHz live mic buffers into exact 512-sample 16kHz windows for Silero VAD ONNX", () => {
    const buf48k = new Float32Array(2048);
    for (let i = 0; i < buf48k.length; i++) {
      buf48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
    }
    const pcm16k = resampleTo16kPcm512(buf48k, 48000);
    expect(pcm16k.length).toBe(512);
    expect(pcm16k.every((v) => v >= -1 && v <= 1)).toBe(true);
    const maxAbs = Math.max(...pcm16k.map((v) => Math.abs(v)));
    expect(maxAbs).toBeGreaterThan(0.45);
  });
});
