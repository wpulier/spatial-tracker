import {
  BROWSER_ENGINE_CATALOG,
  type SpatialAffectState,
  type SpatialFace,
} from "../../protocol";
import type {
  BrowserEnginePlugin,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginContext,
} from "../../core/plugin-types";

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:arkit-affect-52")!;

interface PoseSample {
  tMs: number;
  pitchDeg: number;
  yawDeg: number;
}

/**
 * Pure-TS 52-Blendshape Affect + Head-Nod (YES) / Head-Shake (NO) + Blink Fatigue Engine.
 */
export class AffectNodShakeEngine {
  private poseHistory: PoseSample[] = [];
  private blinkTimestamps: number[] = [];
  private eyeClosedPrev = false;
  private closedFrames = 0;
  private totalFrames = 0;
  private nodSeq = 0;
  private shakeSeq = 0;
  private lastNodMs = -Infinity;
  private lastShakeMs = -Infinity;

  reset(): void {
    this.poseHistory = [];
    this.blinkTimestamps = [];
    this.eyeClosedPrev = false;
    this.closedFrames = 0;
    this.totalFrames = 0;
    this.nodSeq = 0;
    this.shakeSeq = 0;
    this.lastNodMs = -Infinity;
    this.lastShakeMs = -Infinity;
  }

  step(face: SpatialFace, nowMs: number, engineId = DESCRIPTOR.id): SpatialAffectState {
    this.poseHistory.push({ tMs: nowMs, pitchDeg: face.pitchDeg, yawDeg: face.yawDeg });
    const cutoff = nowMs - 1100;
    while (this.poseHistory.length > 0 && this.poseHistory[0].tMs < cutoff) {
      this.poseHistory.shift();
    }

    // Detect Nod-YES (pitch excursion >= 7 deg with peak + recovery while yaw stays calmer)
    // and Shake-NO (yaw excursion >= 12 deg with left+right reversal while pitch stays calmer)
    if (this.poseHistory.length >= 4) {
      let minPitch = Infinity;
      let maxPitch = -Infinity;
      let minPitchIdx = 0;
      let maxPitchIdx = 0;
      let minYaw = Infinity;
      let maxYaw = -Infinity;
      let minYawIdx = 0;
      let maxYawIdx = 0;

      for (let i = 0; i < this.poseHistory.length; i++) {
        const s = this.poseHistory[i];
        if (s.pitchDeg < minPitch) {
          minPitch = s.pitchDeg;
          minPitchIdx = i;
        }
        if (s.pitchDeg > maxPitch) {
          maxPitch = s.pitchDeg;
          maxPitchIdx = i;
        }
        if (s.yawDeg < minYaw) {
          minYaw = s.yawDeg;
          minYawIdx = i;
        }
        if (s.yawDeg > maxYaw) {
          maxYaw = s.yawDeg;
          maxYawIdx = i;
        }
      }

      const pitchSpan = maxPitch - minPitch;
      const yawSpan = maxYaw - minYaw;
      const last = this.poseHistory[this.poseHistory.length - 1];
      const first = this.poseHistory[0];

      // Nod: strong pitch dip/rise AND returned partway toward start (not just looking down permanently)
      const pitchReturned =
        Math.abs(last.pitchDeg - first.pitchDeg) < pitchSpan * 0.65 &&
        Math.abs(maxPitchIdx - minPitchIdx) >= 2;
      if (
        pitchSpan >= 7.5 &&
        pitchSpan > yawSpan * 1.15 &&
        pitchReturned &&
        nowMs - this.lastNodMs > 900
      ) {
        this.nodSeq += 1;
        this.lastNodMs = nowMs;
        this.poseHistory = [last];
      } else {
        // Shake: strong horizontal yaw swing AND reversed back
        const yawReturned =
          Math.abs(last.yawDeg - first.yawDeg) < yawSpan * 0.72 &&
          Math.abs(maxYawIdx - minYawIdx) >= 2;
        if (
          yawSpan >= 12.0 &&
          yawSpan > pitchSpan * 1.25 &&
          yawReturned &&
          nowMs - this.lastShakeMs > 950
        ) {
          this.shakeSeq += 1;
          this.lastShakeMs = nowMs;
          this.poseHistory = [last];
        }
      }
    }

    const bs = face.blendshapes ?? {};
    const smile = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
    const frown = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
    const browDown = ((bs.browDownLeft ?? 0) + (bs.browDownRight ?? 0)) * 0.5;
    const browUp = bs.browInnerUp ?? ((bs.browOuterUpLeft ?? 0) + (bs.browOuterUpRight ?? 0)) * 0.5;
    const jawOpen = bs.jawOpen ?? 0;
    const eyeWide = ((bs.eyeWideLeft ?? 0) + (bs.eyeWideRight ?? 0)) * 0.5;
    const blinkL = bs.eyeBlinkLeft ?? 0;
    const blinkR = bs.eyeBlinkRight ?? 0;
    const bothEyesClosed = blinkL > 0.52 && blinkR > 0.52;

    this.totalFrames += 1;
    if (bothEyesClosed) this.closedFrames += 1;
    if (bothEyesClosed && !this.eyeClosedPrev) {
      this.blinkTimestamps.push(nowMs);
    }
    this.eyeClosedPrev = bothEyesClosed;
    const blinkCutoff = nowMs - 60_000;
    while (this.blinkTimestamps.length > 0 && this.blinkTimestamps[0] < blinkCutoff) {
      this.blinkTimestamps.shift();
    }
    const elapsedMin = Math.max(0.15, Math.min(1, this.totalFrames / (30 * 60)));
    const blinkRatePerMin = Number(Math.min(60, this.blinkTimestamps.length / elapsedMin).toFixed(1));

    const valence = Number(Math.max(-1, Math.min(1, smile * 1.4 - frown * 1.2 - browDown * 0.6)).toFixed(2));
    const arousal = Number(Math.max(0, Math.min(1, jawOpen * 0.65 + eyeWide * 0.55 + browUp * 0.45 + smile * 0.25)).toFixed(2));

    const yawPenalty = Math.min(1, Math.abs(face.yawDeg) / 42);
    const pitchPenalty = Math.min(1, Math.abs(face.pitchDeg) / 35);
    const focusScore = Number(Math.max(0, Math.min(1, 1 - yawPenalty * 0.55 - pitchPenalty * 0.35 - (bothEyesClosed ? 0.2 : 0))).toFixed(2));

    const perclos = this.totalFrames > 10 ? this.closedFrames / this.totalFrames : 0;
    const fatigueScore = Number(Math.max(0, Math.min(1, perclos * 2.5 + (jawOpen > 0.62 ? 0.35 : 0))).toFixed(2));

    let dominantEmotion = "neutral";
    if (fatigueScore >= 0.45) dominantEmotion = "tired";
    else if (valence >= 0.28) dominantEmotion = "happy";
    else if (arousal >= 0.45 && browUp >= 0.35) dominantEmotion = "surprised";
    else if (browDown >= 0.35 && valence < 0.05) dominantEmotion = "focused";
    else if (valence <= -0.25) dominantEmotion = "skeptical";

    return {
      nodSeq: this.nodSeq,
      shakeSeq: this.shakeSeq,
      valence,
      arousal,
      focusScore,
      fatigueScore,
      blinkRatePerMin,
      dominantEmotion,
      engineId,
    };
  }
}

export class ArkitAffectPlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "affect" as const;

  private engine = new AffectNodShakeEngine();

  isLoaded(): boolean {
    return true;
  }

  isWarming(): boolean {
    return false;
  }

  runFrame(input: BrowserFrameInput, ctx: BrowserPluginContext): BrowserFramePatch | null {
    const face = input.faceSoFar ?? input.facesSoFar?.[0] ?? null;
    if (!face) {
      return {
        routingStatus: {
          affect: {
            requestedModelId: this.descriptor.id,
            actualModelId: this.descriptor.id,
            runtimeTag: this.descriptor.runtimeTag ?? "TS CPU",
            state: "live",
            epoch: 0,
            latencyMs: 0.1,
            framesFromModel: 1,
            signature: this.descriptor.signature,
            detectionsCount: 0,
            reason: "Waiting for face landmarks",
          },
        },
      };
    }

    const t0 = performance.now();
    const affect = this.engine.step(face, input.timestampMs, this.descriptor.id);
    const dt = performance.now() - t0;
    ctx.setStatus(this.descriptor.id, "active", `Live · ${affect.dominantEmotion} (${dt.toFixed(1)}ms)`, dt);

    return {
      affect,
      activeEngines: { affect: this.descriptor.id },
      timingsMs: { [this.descriptor.id]: Number(dt.toFixed(2)) },
      routingStatus: {
        affect: {
          requestedModelId: this.descriptor.id,
          actualModelId: this.descriptor.id,
          runtimeTag: this.descriptor.runtimeTag ?? "TS CPU",
          state: "live",
          epoch: 0,
          latencyMs: Number(dt.toFixed(2)),
          framesFromModel: 1,
          signature: this.descriptor.signature,
          detectionsCount: 1,
          appliedParams: {
            blendshapes: Object.keys(face.blendshapes ?? {}).length,
            nodSeq: affect.nodSeq,
            shakeSeq: affect.shakeSeq,
          },
        },
      },
    };
  }

  flush(): void {
    this.engine.reset();
  }

  dispose(): void {
    this.engine.reset();
  }
}
