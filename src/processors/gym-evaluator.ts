import {
  type ActionChannelId,
  type SpatialFrame,
  type SpatialGestureKind,
} from "../protocol";

export const MATRIX_GESTURES: readonly SpatialGestureKind[] = [
  "idle",
  "point",
  "pinch-tap",
  "grab-pan",
  "two-hand-scale",
  "open-palm",
] as const;

export type GauntletStepId =
  | "neutral-shield"
  | "aim-step"
  | "select-step"
  | "zoom-step"
  | "pan-step"
  | "grab-throw-step"
  | "close-step"
  | "complete";

export interface FalseTriggerEvent {
  id: string;
  timestampMs: number;
  intended: SpatialGestureKind;
  wronglyFired: SpatialGestureKind;
  reason: string;
  pinchRatio: number | null;
  indexCurl: number | null;
}

export interface GymScorecard {
  totalEvaluatedFrames: number;
  truePositives: number;
  trueNegatives: number;
  falsePositives: number;
  falseNegatives: number;
  crossGestureHijacks: number;
  falsePositiveRatePct: number;
  precisionPct: number;
  medianActivationLatencyMs: number | null;
  avgHeisenbergDriftPx: number | null;
  grade: "A+" | "A" | "B" | "C" | "D" | "F" | "—";
  confusion: Record<SpatialGestureKind, Record<SpatialGestureKind, number>>;
  recentFalseTriggers: FalseTriggerEvent[];
}

export interface GauntletSnapshot {
  step: GauntletStepId;
  stepIndex: number;
  totalSteps: number;
  prompt: string;
  intendedGesture: SpatialGestureKind;
  progress: number; // 0..1
  neutralFalseTriggers: number;
  completed: boolean;
}

export interface ChannelVerdict {
  channel: ActionChannelId | "neutral";
  gesture: SpatialGestureKind;
  status: "idle" | "arming" | "green" | "red-false" | "red-hijacked" | "shield";
  detail: string;
  progress: number;
}

function emptyConfusionMatrix(): Record<SpatialGestureKind, Record<SpatialGestureKind, number>> {
  const mat = {} as Record<SpatialGestureKind, Record<SpatialGestureKind, number>>;
  for (const r of MATRIX_GESTURES) {
    mat[r] = {} as Record<SpatialGestureKind, number>;
    for (const c of MATRIX_GESTURES) {
      mat[r][c] = 0;
    }
  }
  return mat;
}

function computeGrade(fprPct: number, hijacks: number, samples: number): GymScorecard["grade"] {
  if (samples < 15) return "—";
  if (fprPct <= 1 && hijacks === 0) return "A+";
  if (fprPct <= 3 && hijacks <= 1) return "A";
  if (fprPct <= 7 && hijacks <= 3) return "B";
  if (fprPct <= 14) return "C";
  if (fprPct <= 25) return "D";
  return "F";
}

/**
 * Pure, unit-testable Confusion Matrix, False-Trigger Detector & Clumsy-User Gauntlet Evaluator.
 */
export class GymEvaluator {
  private confusion = emptyConfusionMatrix();
  private totalFrames = 0;
  private tp = 0;
  private tn = 0;
  private fp = 0;
  private fn = 0;
  private hijacks = 0;
  private latenciesMs: number[] = [];
  private driftPxList: number[] = [];
  private recentFalse: FalseTriggerEvent[] = [];
  private lastFalseLogMs = -Infinity;
  private falseSeq = 0;

  // Per-gesture red-flash timestamps (keeps crimson alert visible for 1.35s!)
  private redFlashUntilMs = new Map<SpatialGestureKind, { untilMs: number; kind: "red-false" | "red-hijacked"; detail: string }>();

  // Clumsy-User Gauntlet state
  private gauntletActive = false;
  private gauntletStep: GauntletStepId = "neutral-shield";
  private stepStartedMs = 0;
  private neutralHoldAccumMs = 0;
  private neutralFalseCount = 0;
  private aimHoldAccumMs = 0;
  private zoomAccum = 0;
  private panAccum = 0;
  private startTapSeq = 0;
  private startDismissSeq = 0;
  private startThrowSeq = 0;
  private lastFrameMs = 0;

  reset(): void {
    this.confusion = emptyConfusionMatrix();
    this.totalFrames = 0;
    this.tp = 0;
    this.tn = 0;
    this.fp = 0;
    this.fn = 0;
    this.hijacks = 0;
    this.latenciesMs = [];
    this.driftPxList = [];
    this.recentFalse = [];
    this.redFlashUntilMs.clear();
    this.lastFalseLogMs = -Infinity;
    this.resetGauntlet(0);
  }

  resetGauntlet(nowMs: number): void {
    this.gauntletActive = true;
    this.gauntletStep = "neutral-shield";
    this.stepStartedMs = nowMs;
    this.neutralHoldAccumMs = 0;
    this.neutralFalseCount = 0;
    this.aimHoldAccumMs = 0;
    this.zoomAccum = 0;
    this.panAccum = 0;
    this.lastFrameMs = nowMs;
  }

  stopGauntlet(): void {
    this.gauntletActive = false;
  }

  /**
   * Evaluates a single live frame against an `intendedGesture` (either from an active
   * Gauntlet step or a user-selected Solo drill). When `intendedGesture` is null (free-play),
   * records latency/drift telemetry without penalizing confusion cells.
   */
  recordFrame(
    frame: SpatialFrame,
    intendedOverride: SpatialGestureKind | null = null,
  ): { gauntlet: GauntletSnapshot; scorecard: GymScorecard } {
    const now = frame.timestampMs || 0;
    const dtMs = this.lastFrameMs > 0 ? Math.min(100, Math.max(4, now - this.lastFrameMs)) : 16;
    this.lastFrameMs = now;
    const c = frame.controls;
    const diag = c.diagnostics;

    if (diag?.activationLatencyMs != null && Number.isFinite(diag.activationLatencyMs)) {
      if (
        this.latenciesMs.length === 0 ||
        this.latenciesMs[this.latenciesMs.length - 1] !== diag.activationLatencyMs
      ) {
        this.latenciesMs.push(diag.activationLatencyMs);
        if (this.latenciesMs.length > 40) this.latenciesMs.shift();
      }
    }
    if (diag?.lastPinchDriftPx != null && Number.isFinite(diag.lastPinchDriftPx)) {
      if (
        this.driftPxList.length === 0 ||
        this.driftPxList[this.driftPxList.length - 1] !== diag.lastPinchDriftPx
      ) {
        this.driftPxList.push(diag.lastPinchDriftPx);
        if (this.driftPxList.length > 40) this.driftPxList.shift();
      }
    }

    // Step Gauntlet state machine if active
    let intended: SpatialGestureKind | null = intendedOverride;
    if (this.gauntletActive && intended === null) {
      if (this.stepStartedMs === 0) {
        this.stepStartedMs = now;
        this.startTapSeq = c.primaryTapSeq;
        this.startDismissSeq = c.dismissSeq;
        this.startThrowSeq = c.throwEvent?.seq ?? 0;
      }
      intended = this.stepGauntlet(frame, now, dtMs);
    }

    if (intended !== null) {
      const actual = c.gesture;
      this.totalFrames += 1;
      this.confusion[intended][actual] += 1;

      if (intended === "idle") {
        if (actual === "idle") {
          this.tn += 1;
        } else {
          this.fp += 1;
          this.flagFalseTrigger(now, intended, actual, frame);
        }
      } else if (actual === intended) {
        this.tp += 1;
      } else if (actual === "idle" || actual === "point") {
        // Normal resting or hovering/aiming before triggering a pinch/grab/zoom is NOT a hijack!
        this.fn += 1;
      } else {
        // Competing/wrong gesture hijacked the intended gesture!
        this.fp += 1;
        this.hijacks += 1;
        this.flagFalseTrigger(now, intended, actual, frame);
      }
    }

    return {
      gauntlet: this.getGauntletSnapshot(),
      scorecard: this.getScorecard(),
    };
  }

  private flagFalseTrigger(
    now: number,
    intended: SpatialGestureKind,
    actual: SpatialGestureKind,
    frame: SpatialFrame,
  ): void {
    const anat = frame.controls.diagnostics?.primaryHandAnatomy;
    const reason =
      intended === "idle"
        ? `False trigger during Neutral Hold (${actual})`
        : `${intended} hijacked by ${actual}`;
    this.redFlashUntilMs.set(actual, {
      untilMs: now + 1350,
      kind: "red-false",
      detail: reason,
    });
    if (intended !== "idle") {
      this.redFlashUntilMs.set(intended, {
        untilMs: now + 1350,
        kind: "red-hijacked",
        detail: `Hijacked by ${actual}`,
      });
    }
    if (now - this.lastFalseLogMs >= 320) {
      this.lastFalseLogMs = now;
      this.falseSeq += 1;
      this.recentFalse.unshift({
        id: `ft-${this.falseSeq}`,
        timestampMs: Math.round(now),
        intended,
        wronglyFired: actual,
        reason,
        pinchRatio: anat?.pinchRatio ?? null,
        indexCurl: anat?.fingerCurls.index ?? null,
      });
      if (this.recentFalse.length > 8) this.recentFalse.pop();
    }
  }

  private stepGauntlet(frame: SpatialFrame, now: number, dtMs: number): SpatialGestureKind | null {
    const c = frame.controls;
    switch (this.gauntletStep) {
      case "neutral-shield": {
        if (c.gesture === "idle") {
          this.neutralHoldAccumMs += dtMs;
        } else {
          this.neutralFalseCount += 1;
        }
        if (this.neutralHoldAccumMs >= 5000) {
          this.gauntletStep = "aim-step";
          this.stepStartedMs = now;
          this.aimHoldAccumMs = 0;
        }
        return "idle";
      }
      case "aim-step": {
        if (c.gesture === "point") {
          this.aimHoldAccumMs += dtMs;
          if (this.aimHoldAccumMs >= 1600) {
            this.gauntletStep = "select-step";
            this.startTapSeq = c.primaryTapSeq;
            this.stepStartedMs = now;
          }
        }
        return "point";
      }
      case "select-step": {
        if (c.primaryTapSeq > this.startTapSeq) {
          this.gauntletStep = "zoom-step";
          this.zoomAccum = 0;
          this.stepStartedMs = now;
        }
        // During select step, aiming before pinching is completely legal — only penalize Fist/OpenPalm!
        return c.gesture === "point" ? null : "pinch-tap";
      }
      case "zoom-step": {
        if (c.gesture === "two-hand-scale") {
          this.zoomAccum += Math.abs(c.scaleVelocity) * (dtMs / 1000);
          if (this.zoomAccum >= 0.45) {
            this.gauntletStep = "pan-step";
            this.panAccum = 0;
            this.stepStartedMs = now;
          }
        }
        return "two-hand-scale";
      }
      case "pan-step": {
        if (c.gesture === "grab-pan") {
          const delta = c.panDelta
            ? Math.hypot(c.panDelta.x, c.panDelta.y)
            : Math.hypot(c.panVelocity.x, c.panVelocity.y) * (dtMs / 1000) * 0.4;
          this.panAccum += delta;
          if (this.panAccum >= 0.25) {
            this.gauntletStep = "grab-throw-step";
            this.startThrowSeq = c.throwEvent?.seq ?? 0;
            this.stepStartedMs = now;
          }
        }
        return "grab-pan";
      }
      case "grab-throw-step": {
        if ((c.throwEvent?.seq ?? 0) > this.startThrowSeq) {
          this.gauntletStep = "close-step";
          this.startDismissSeq = c.dismissSeq;
          this.stepStartedMs = now;
        }
        return c.gesture === "point" ? null : "grab-pan";
      }
      case "close-step": {
        if (c.dismissSeq > this.startDismissSeq) {
          this.gauntletStep = "complete";
          this.stepStartedMs = now;
        }
        return "open-palm";
      }
      case "complete":
        return null;
    }
  }

  getGauntletSnapshot(): GauntletSnapshot {
    const steps: GauntletStepId[] = [
      "neutral-shield",
      "aim-step",
      "select-step",
      "zoom-step",
      "pan-step",
      "grab-throw-step",
      "close-step",
      "complete",
    ];
    const idx = steps.indexOf(this.gauntletStep);
    let prompt = "Gauntlet Complete! Review your Confusion Matrix & Save Winning Profile.";
    let intendedGesture: SpatialGestureKind = "idle";
    let progress = 1;

    switch (this.gauntletStep) {
      case "neutral-shield":
        prompt = "Step 1/7 · Neutral Shield (5s): Relax hands, fidget or talk — ZERO triggers should fire!";
        intendedGesture = "idle";
        progress = Math.min(1, this.neutralHoldAccumMs / 5000);
        break;
      case "aim-step":
        prompt = "Step 2/7 · Clean Aim: Sweep cursor smoothly for 1.6s without triggering Fist or Pinch.";
        intendedGesture = "point";
        progress = Math.min(1, this.aimHoldAccumMs / 1600);
        break;
      case "select-step":
        prompt = "Step 3/7 · Separate Select: Execute one clean Select tap.";
        intendedGesture = "pinch-tap";
        progress = 0.2;
        break;
      case "zoom-step":
        prompt = "Step 4/7 · 2-Hand Zoom: Clutch both hands and spread/pinch to zoom smoothly.";
        intendedGesture = "two-hand-scale";
        progress = Math.min(1, this.zoomAccum / 0.45);
        break;
      case "pan-step":
        prompt = "Step 5/7 · Direct 1:1 Pan: Grab & drag the arena across distance.";
        intendedGesture = "grab-pan";
        progress = Math.min(1, this.panAccum / 0.25);
        break;
      case "grab-throw-step":
        prompt = "Step 6/7 · Pick Up & Release/Throw: Grab the glowing orb, move it & let go cleanly.";
        intendedGesture = "grab-pan";
        progress = 0.35;
        break;
      case "close-step":
        prompt = "Step 7/7 · Safe Close: Hold Open Palm steady (450ms) or Swipe Away to close the card.";
        intendedGesture = "open-palm";
        progress = 0.25;
        break;
      case "complete":
        break;
    }

    return {
      step: this.gauntletStep,
      stepIndex: Math.min(idx + 1, 7),
      totalSteps: 7,
      prompt,
      intendedGesture,
      progress: Number(progress.toFixed(2)),
      neutralFalseTriggers: this.neutralFalseCount,
      completed: this.gauntletStep === "complete",
    };
  }

  getActiveRedFlash(gesture: SpatialGestureKind, nowMs: number): { kind: "red-false" | "red-hijacked"; detail: string } | null {
    const entry = this.redFlashUntilMs.get(gesture);
    if (!entry) return null;
    if (nowMs > entry.untilMs) {
      this.redFlashUntilMs.delete(gesture);
      return null;
    }
    return { kind: entry.kind, detail: entry.detail };
  }

  getScorecard(): GymScorecard {
    const fprDenom = this.fp + this.tn;
    const fprPct = fprDenom > 0 ? Number(((this.fp / fprDenom) * 100).toFixed(1)) : 0;
    const precDenom = this.tp + this.fp;
    const precisionPct = precDenom > 0 ? Number(((this.tp / precDenom) * 100).toFixed(1)) : 100;

    let medianLat: number | null = null;
    if (this.latenciesMs.length > 0) {
      const sorted = [...this.latenciesMs].sort((a, b) => a - b);
      medianLat = sorted[Math.floor(sorted.length / 2)];
    }
    const avgDrift =
      this.driftPxList.length > 0
        ? Number((this.driftPxList.reduce((a, b) => a + b, 0) / this.driftPxList.length).toFixed(1))
        : null;

    const matrixCopy = emptyConfusionMatrix();
    for (const r of MATRIX_GESTURES) {
      for (const c of MATRIX_GESTURES) {
        matrixCopy[r][c] = this.confusion[r][c];
      }
    }

    return {
      totalEvaluatedFrames: this.totalFrames,
      truePositives: this.tp,
      trueNegatives: this.tn,
      falsePositives: this.fp,
      falseNegatives: this.fn,
      crossGestureHijacks: this.hijacks,
      falsePositiveRatePct: fprPct,
      precisionPct,
      medianActivationLatencyMs: medianLat,
      avgHeisenbergDriftPx: avgDrift,
      grade: computeGrade(fprPct, this.hijacks, this.totalFrames),
      confusion: matrixCopy,
      recentFalseTriggers: [...this.recentFalse],
    };
  }
}
