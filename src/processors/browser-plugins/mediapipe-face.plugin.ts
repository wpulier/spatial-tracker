import {
  ALL_ARKIT_52_BLENDSHAPES,
  BROWSER_ENGINE_CATALOG,
  DEFAULT_MEDIAPIPE_MODELS,
  type SpatialFace,
} from "../../protocol";
import type {
  BrowserEnginePlugin,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginContext,
} from "../../core/plugin-types";
import {
  MediaPipeFailureGuard,
  recordBrowserDiagnosticEvent,
  summarizeMediaPipeError,
} from "./mediapipe-runtime-guard";

type FaceLandmarkerType = import("@mediapipe/tasks-vision").FaceLandmarker;

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:mediapipe-face")!;

const SAMPLE_INDICES = [
  1, 10, 152, 234, 454, 33, 133, 159, 145, 263, 362, 386, 374, 61, 291, 13, 14,
  70, 105, 107, 336, 334, 300, 468, 473,
];

const ASYMMETRY_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["mouthSmileLeft", "mouthSmileRight"],
  ["browOuterUpLeft", "browOuterUpRight"],
  ["eyeBlinkLeft", "eyeBlinkRight"],
  ["cheekSquintLeft", "cheekSquintRight"],
  ["eyeSquintLeft", "eyeSquintRight"],
  ["mouthFrownLeft", "mouthFrownRight"],
  ["mouthStretchLeft", "mouthStretchRight"],
];

export function classifyVisemeFromBlendshapes(bs: Record<string, number>): string {
  const jaw = bs.jawOpen ?? 0;
  const funnel = bs.mouthFunnel ?? 0;
  const pucker = bs.mouthPucker ?? 0;
  const smile = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
  const press = ((bs.mouthPressLeft ?? 0) + (bs.mouthPressRight ?? 0)) * 0.5;
  const close = bs.mouthClose ?? 0;
  const rollLower = bs.mouthRollLower ?? 0;

  if (pucker > 0.42 && jaw < 0.25) return "U";
  if (funnel > 0.32 && jaw > 0.14) return "O";
  if (jaw > 0.32) return "A";
  if (rollLower > 0.28 || (bs.mouthUpperUpLeft ?? 0) > 0.32) return "F";
  if (press > 0.35 || (close > 0.38 && jaw < 0.12)) return "M";
  if (smile > 0.36 && jaw > 0.12) return "E";
  if (smile > 0.28 && jaw <= 0.12) return "I";
  return "Rest";
}

export function computeBlendshapeAsymmetry(bs: Record<string, number>): number {
  let sumSq = 0;
  for (const [l, r] of ASYMMETRY_PAIRS) {
    const d = (bs[l] ?? 0) - (bs[r] ?? 0);
    sumSq += d * d;
  }
  return Number(Math.min(1, Math.sqrt(sumSq / ASYMMETRY_PAIRS.length) * 1.8).toFixed(3));
}

function extractEulerFromMatrix4(m: number[]): { yawDeg: number; pitchDeg: number; rollDeg: number } {
  if (m.length < 16) return { yawDeg: 0, pitchDeg: 0, rollDeg: 0 };
  const colTrans = Math.abs(m[12]) + Math.abs(m[13]) + Math.abs(m[14]);
  const rowTrans = Math.abs(m[3]) + Math.abs(m[7]) + Math.abs(m[11]);
  const isColMajor = colTrans >= rowTrans;
  const r00 = m[0];
  const r10 = isColMajor ? m[1] : m[4];
  const fwdX = isColMajor ? m[8] : m[2];
  const fwdY = isColMajor ? m[9] : m[6];
  const fwdZ = m[10];
  const RAD2DEG = 180 / Math.PI;
  const yaw = Math.atan2(fwdX, Math.max(0.15, Math.abs(fwdZ)));
  const pitch = Math.atan2(fwdY, Math.max(0.15, Math.hypot(fwdX, fwdZ)));
  const roll = Math.atan2(r10, r00);
  return {
    yawDeg: Math.max(-65, Math.min(65, yaw * RAD2DEG)),
    pitchDeg: Math.max(-50, Math.min(50, pitch * RAD2DEG)),
    rollDeg: Math.max(-45, Math.min(45, roll * RAD2DEG)),
  };
}

export interface MediaPipeEyeGazeTrackerState {
  bsPolarityVotes: number;
  lockedBsSign: 1 | -1 | null;
  smoothEyeYawDeg: number | null;
  smoothEyePitchDeg: number | null;
  lastValidEyeMs: number;
}

export function createMediaPipeEyeGazeState(): MediaPipeEyeGazeTrackerState {
  return {
    bsPolarityVotes: 0,
    lockedBsSign: null,
    smoothEyeYawDeg: null,
    smoothEyePitchDeg: null,
    lastValidEyeMs: 0,
  };
}

export interface MediaPipeEyeGazeResult {
  eyeYawDeg: number;
  eyePitchDeg: number;
  gazeYawDeg: number;
  gazePitchDeg: number;
  screenNorm: { x: number; y: number };
  confidence: number;
  blinkFrozen: boolean;
}

function clampVal(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Roll-compensated, bone-anchored binocular iris + ARKit blendshape gaze fusion.
 *
 * Key invariants:
 * - Normalizes BOTH horizontal and vertical iris offsets by stable inter-canthal eye width
 *   (`33↔133`, `362↔263`) instead of moving eyelid opening — immune to blinking & squinting.
 * - Gates per-eye blinks/winks: single-eye wink uses the open eye; bilateral blink holds
 *   the last clean eye offset instead of spiking vertically.
 * - Matches anatomical ARKit blendshape polarity (`mirrorX ? +1 : -1`) with an accumulated
 *   correlation vote guard so blendshapes reinforce iris direction with zero polarity chatter.
 */
export function computeMediaPipeEyeGaze(params: {
  landmarks: ReadonlyArray<{ x: number; y: number; z?: number }>;
  blendshapes: Readonly<Record<string, number>>;
  hasBlendshapes: boolean;
  headYawDeg: number;
  headPitchDeg: number;
  mirrorX: boolean;
  timestampMs: number;
  state: MediaPipeEyeGazeTrackerState;
}): MediaPipeEyeGazeResult {
  const { landmarks: lms, blendshapes, hasBlendshapes, headYawDeg, headPitchDeg, mirrorX, timestampMs, state } =
    params;

  const bsLookRight = (blendshapes.eyeLookOutRight ?? 0) + (blendshapes.eyeLookInLeft ?? 0);
  const bsLookLeft = (blendshapes.eyeLookOutLeft ?? 0) + (blendshapes.eyeLookInRight ?? 0);
  const bsLookUp = (blendshapes.eyeLookUpLeft ?? 0) + (blendshapes.eyeLookUpRight ?? 0);
  const bsLookDown = (blendshapes.eyeLookDownLeft ?? 0) + (blendshapes.eyeLookDownRight ?? 0);
  const hasBsGaze = bsLookRight + bsLookLeft + bsLookUp + bsLookDown > 0.01 || hasBlendshapes;
  const rawBsX = bsLookRight - bsLookLeft;
  const bsEyePitchDeg = clampVal((bsLookUp - bsLookDown) * 18, -22, 22);

  // In MediaPipe FaceMesh on an un-mirrored camera frame:
  // - landmarks [33, 133, 159, 145, 468] = image-left eye = subject's anatomical RIGHT eye (eyeBlinkRight)
  // - landmarks [362, 263, 386, 374, 473] = image-right eye = subject's anatomical LEFT eye (eyeBlinkLeft)
  const blinkImgLeft = blendshapes.eyeBlinkRight ?? 0;
  const blinkImgRight = blendshapes.eyeBlinkLeft ?? 0;

  let irisYawDeg = 0;
  let irisPitchDeg = 0;
  let hasIris = false;
  let bothEyesOpen = false;
  let blinkFrozen = false;
  let gazeConf = 0.72;

  const sampleEyeOrbital = (
    cLeft: { x: number; y: number },
    cRight: { x: number; y: number },
    eTop: { x: number; y: number },
    eBot: { x: number; y: number },
    iris: { x: number; y: number },
    blinkScore: number,
  ): { u: number; v: number; open: boolean } => {
    const dx = cRight.x - cLeft.x;
    const dy = cRight.y - cLeft.y;
    const eyeW = Math.max(0.008, Math.hypot(dx, dy));
    const ux = dx / eyeW;
    const uy = dy / eyeW;
    // Perpendicular vector pointing image-down (+y when head roll is 0)
    const vx = -uy;
    const vy = ux;
    const midX = (cLeft.x + cRight.x) * 0.5;
    const midY = (cLeft.y + cRight.y) * 0.5;
    const ox = iris.x - midX;
    const oy = iris.y - midY;
    // Normalize BOTH axes by stable bone-anchored eye width (never eyelid aperture!)
    const u = clampVal((ox * ux + oy * uy) / (eyeW * 0.5), -1.1, 1.1);
    const v = clampVal((ox * vx + oy * vy) / (eyeW * 0.35), -1.1, 1.1);
    const ear = Math.hypot(eBot.x - eTop.x, eBot.y - eTop.y) / eyeW;
    const open = blinkScore < 0.28 && ear >= 0.16;
    return { u, v, open };
  };

  if (lms.length > 473) {
    const imgLeftEye = sampleEyeOrbital(lms[33], lms[133], lms[159], lms[145], lms[468], blinkImgLeft);
    const imgRightEye = sampleEyeOrbital(lms[362], lms[263], lms[386], lms[374], lms[473], blinkImgRight);

    if (imgLeftEye.open && imgRightEye.open) {
      const rawEyeX = (imgLeftEye.u + imgRightEye.u) * 0.5;
      const rawEyeY = (imgLeftEye.v + imgRightEye.v) * 0.5;
      irisYawDeg = clampVal((mirrorX ? -rawEyeX : rawEyeX) * 34, -28, 28);
      irisPitchDeg = clampVal(-rawEyeY * 24, -22, 22);
      hasIris = true;
      bothEyesOpen = true;
      gazeConf = 0.92;
    } else if (imgLeftEye.open) {
      irisYawDeg = clampVal((mirrorX ? -imgLeftEye.u : imgLeftEye.u) * 34, -28, 28);
      irisPitchDeg = clampVal(-imgLeftEye.v * 24, -22, 22);
      hasIris = true;
      gazeConf = 0.84;
    } else if (imgRightEye.open) {
      irisYawDeg = clampVal((mirrorX ? -imgRightEye.u : imgRightEye.u) * 34, -28, 28);
      irisPitchDeg = clampVal(-imgRightEye.v * 24, -22, 22);
      hasIris = true;
      gazeConf = 0.84;
    } else {
      // Both eyes closed/blinking -> freeze last valid eye offset so blinking never spikes cursor!
      blinkFrozen = true;
      gazeConf = 0.55;
    }
  } else if (blinkImgLeft > 0.35 && blinkImgRight > 0.35) {
    blinkFrozen = true;
    gazeConf = 0.55;
  }

  // Anatomical ARKit polarity: rawBsX > 0 means user looking to their physical RIGHT
  // (= screen RIGHT when mirrorX is true, screen LEFT when mirrorX is false).
  const defaultBsSign: 1 | -1 = mirrorX ? 1 : -1;
  if (bothEyesOpen && hasBsGaze && Math.abs(irisYawDeg) > 5 && Math.abs(rawBsX) > 0.18) {
    const agreesWithDefault = Math.sign(rawBsX * defaultBsSign) === Math.sign(irisYawDeg);
    state.bsPolarityVotes = clampVal(state.bsPolarityVotes + (agreesWithDefault ? 1 : -1), -12, 12);
    if (state.bsPolarityVotes >= 8) state.lockedBsSign = defaultBsSign;
    else if (state.bsPolarityVotes <= -8) state.lockedBsSign = (-defaultBsSign) as 1 | -1;
  }
  const effectiveBsSign: 1 | -1 = state.lockedBsSign ?? defaultBsSign;
  const bsEyeYawDeg = clampVal(rawBsX * effectiveBsSign * 22, -28, 28);

  const hasFreshHistory =
    state.smoothEyeYawDeg !== null &&
    state.smoothEyePitchDeg !== null &&
    timestampMs - state.lastValidEyeMs <= 450;

  let eyeYawDeg: number;
  let eyePitchDeg: number;

  if (blinkFrozen && hasFreshHistory) {
    eyeYawDeg = state.smoothEyeYawDeg!;
    eyePitchDeg = state.smoothEyePitchDeg!;
  } else {
    const rawEyeYaw =
      hasBsGaze && hasIris && bothEyesOpen
        ? irisYawDeg * 0.55 + bsEyeYawDeg * 0.45
        : hasIris
          ? irisYawDeg
          : bsEyeYawDeg;
    const rawEyePitch =
      hasBsGaze && hasIris && bothEyesOpen
        ? bsEyePitchDeg * 0.65 + irisPitchDeg * 0.35
        : hasIris
          ? irisPitchDeg
          : bsEyePitchDeg;

    if (hasFreshHistory) {
      const alpha = 0.45;
      eyeYawDeg = state.smoothEyeYawDeg! * (1 - alpha) + rawEyeYaw * alpha;
      eyePitchDeg = state.smoothEyePitchDeg! * (1 - alpha) + rawEyePitch * alpha;
    } else {
      eyeYawDeg = rawEyeYaw;
      eyePitchDeg = rawEyePitch;
    }
    if (!blinkFrozen) {
      state.smoothEyeYawDeg = eyeYawDeg;
      state.smoothEyePitchDeg = eyePitchDeg;
      state.lastValidEyeMs = timestampMs;
    }
  }

  const gazeYawDeg = clampVal(headYawDeg * 0.65 + eyeYawDeg, -55, 55);
  const gazePitchDeg = clampVal(headPitchDeg * 0.65 + eyePitchDeg, -40, 40);
  const gazeScreenX = clampVal(0.5 + gazeYawDeg / 34, 0.02, 0.98);
  const gazeScreenY = clampVal(0.5 - gazePitchDeg / 24, 0.02, 0.98);

  return {
    eyeYawDeg,
    eyePitchDeg,
    gazeYawDeg,
    gazePitchDeg,
    screenNorm: {
      x: Number(gazeScreenX.toFixed(4)),
      y: Number(gazeScreenY.toFixed(4)),
    },
    confidence: gazeConf,
    blinkFrozen,
  };
}

export class MediaPipeFacePlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "face" as const;
  readonly skipOnProceduralCanvas = true;
  readonly idleTtlMs = DESCRIPTOR.idleTtlMs ?? 25_000;

  private landmarker: FaceLandmarkerType | null = null;
  private loading: Promise<void> | null = null;
  private lastError: string | null = null;
  private gazeState: MediaPipeEyeGazeTrackerState = createMediaPipeEyeGazeState();
  private appliedMaxFaces = 2;
  private delegateLabel = "GPU";
  private guard = new MediaPipeFailureGuard();
  private prevBlendshapes: Record<string, number> | null = null;
  private prevTimestampMs = 0;
  private smoothExprVel = 0;

  isLoaded(): boolean {
    return this.landmarker !== null;
  }

  isWarming(): boolean {
    return this.loading !== null;
  }

  warmup(ctx: BrowserPluginContext): void {
    if (this.landmarker || this.loading || this.lastError) return;
    ctx.setStatus(
      this.descriptor.id,
      "loading",
      this.guard.forceCpu
        ? "Loading FaceLandmarker on CPU WASM…"
        : "Downloading pinned FaceLandmarker (52 blendshapes)…",
    );
    this.loading = (async () => {
      try {
        const { mp, fileset } = await ctx.loadVisionFileset();
        const modelPath = ctx.assets.faceModelUrl ?? DEFAULT_MEDIAPIPE_MODELS.face;
        await ctx.runAsyncGuarded(async () => {
          if (!this.guard.forceCpu) {
            try {
              this.landmarker = await mp.FaceLandmarker.createFromOptions(fileset as never, {
                baseOptions: { modelAssetPath: modelPath, delegate: "GPU" },
                runningMode: "VIDEO",
                numFaces: this.appliedMaxFaces,
                outputFaceBlendshapes: true,
                outputFacialTransformationMatrixes: true,
              });
              this.delegateLabel = "GPU";
              ctx.setStatus(this.descriptor.id, "active", `Live · GPU (${this.appliedMaxFaces} faces · 478 pts + 52 blendshapes)`);
              return;
            } catch (gpuErr) {
              this.guard.forceCpu = true;
              recordBrowserDiagnosticEvent({
                level: "warn",
                source: this.descriptor.id,
                event: "gpu_fallback_cpu",
                message: `GPU init failed (${summarizeMediaPipeError(gpuErr)}); falling back to CPU WASM`,
              });
            }
          }
          this.landmarker = await mp.FaceLandmarker.createFromOptions(fileset as never, {
            baseOptions: { modelAssetPath: modelPath, delegate: "CPU" },
            runningMode: "VIDEO",
            numFaces: this.appliedMaxFaces,
            outputFaceBlendshapes: true,
            outputFacialTransformationMatrixes: true,
          });
          this.delegateLabel = "CPU";
          ctx.setStatus(this.descriptor.id, "active", `Live · CPU WASM (${this.appliedMaxFaces} faces · 478 pts)`);
        });
      } catch (err) {
        const msg = summarizeMediaPipeError(err);
        this.lastError = msg;
        recordBrowserDiagnosticEvent({
          level: "error",
          source: this.descriptor.id,
          event: "warmup_failed",
          message: `FaceLandmarker load failed: ${msg}`,
        });
        ctx.setStatus(this.descriptor.id, "error", `Load failed: ${msg}`);
      } finally {
        this.loading = null;
      }
    })();
  }

  runFrame(input: BrowserFrameInput, ctx: BrowserPluginContext): BrowserFramePatch | null {
    if (!this.landmarker) {
      this.warmup(ctx);
      return {
        routingStatus: {
          face: {
            requestedModelId: this.descriptor.id,
            actualModelId: null,
            runtimeTag: this.descriptor.runtimeTag ?? "WebGL",
            state: this.lastError ? "unavailable" : "warming",
            epoch: 0,
            latencyMs: null,
            reason: this.lastError ?? "Loading MediaPipe FaceLandmarker…",
            framesFromModel: 0,
            signature: this.descriptor.signature,
          },
        },
      };
    }

    const reqMaxFaces = Math.max(1, Math.min(6, Math.round(Number(input.modelParams?.maxFaces ?? 2))));
    if (reqMaxFaces !== this.appliedMaxFaces) {
      this.appliedMaxFaces = reqMaxFaces;
      void ctx.runAsyncGuarded(async () => {
        try {
          await this.landmarker?.setOptions({ numFaces: reqMaxFaces });
        } catch {
          // ignore
        }
      });
    }

    const t0 = performance.now();
    const mirrorX = input.calibration.mirrorX;
    try {
      const res = ctx.runSyncGuarded(() =>
        this.landmarker!.detectForVideo(input.source as HTMLVideoElement, input.timestampMs),
      );
      const dt = performance.now() - t0;
      this.guard.onSuccess();
      ctx.setStatus(this.descriptor.id, "active", `Live · ${dt.toFixed(1)}ms`, dt);
      const totalFaces = res.faceLandmarks?.length ?? 0;
      if (totalFaces === 0) {
        this.gazeState.smoothEyeYawDeg = null;
        this.gazeState.smoothEyePitchDeg = null;
      }
      const allFaces: SpatialFace[] = [];

      for (let fi = 0; fi < totalFaces; fi++) {
        const lms = res.faceLandmarks?.[fi];
        if (!lms || lms.length <= 10) continue;
        const nose = lms[1] ?? lms[0];
        const leftEye = lms[33] ?? lms[0];
        const rightEye = lms[263] ?? lms[0];
        const scaleNorm = Math.max(0.05, Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y) * 2.4);
        const mat = res.facialTransformationMatrixes?.[fi]?.data;
        const matEuler = mat ? extractEulerFromMatrix4(Array.from(mat)) : { yawDeg: 0, pitchDeg: 0, rollDeg: 0 };
        let headYaw = mirrorX ? -matEuler.yawDeg : matEuler.yawDeg;
        let headPitch = matEuler.pitchDeg;
        let headRoll = matEuler.rollDeg;

        if (lms.length > 454) {
          const forehead = lms[10];
          const chin = lms[152];
          const leftCheek = lms[234];
          const rightCheek = lms[454];
          const cheekMidX = (leftCheek.x + rightCheek.x) * 0.5;
          const faceW = Math.max(0.05, Math.abs(rightCheek.x - leftCheek.x));
          const lmYawRaw = (nose.x - cheekMidX) / (faceW * 0.5);
          headYaw = Math.max(-60, Math.min(60, (mirrorX ? -lmYawRaw : lmYawRaw) * 54));

          const faceH = Math.max(0.05, chin.y - forehead.y);
          const pitchFromZ = Math.atan2(forehead.z - chin.z, faceH) * (180 / Math.PI);
          const noseRelY = (nose.y - forehead.y) / faceH;
          const pitchFromNose = (0.55 - noseRelY) * 145;
          headPitch = Math.max(-45, Math.min(45, pitchFromZ * 0.55 + pitchFromNose * 0.45));

          const dyEyes = rightEye.y - leftEye.y;
          const dxEyes = Math.max(0.01, rightEye.x - leftEye.x);
          headRoll = Math.max(-45, Math.min(45, Math.atan2(dyEyes, dxEyes) * (180 / Math.PI)));
        }

        const blendshapes: Record<string, number> = {};
        const cats = res.faceBlendshapes?.[fi]?.categories ?? [];
        for (const c of cats) {
          blendshapes[c.categoryName] = Number(c.score.toFixed(3));
        }

        const wantFull478 = Boolean(input.requestedSignals?.has("faceMesh478"));
        const emittedLandmarks = wantFull478
          ? lms.map((pt) => ({
              x: mirrorX ? 1 - pt.x : pt.x,
              y: pt.y,
              z: pt.z,
            }))
          : SAMPLE_INDICES.filter((idx) => idx < lms.length).map((idx) => ({
              x: mirrorX ? 1 - lms[idx].x : lms[idx].x,
              y: lms[idx].y,
              z: lms[idx].z,
            }));

        // Metric camera-to-face distance (cm) using human 11.7 mm iris diameter constant (or 63 mm IPD fallback)
        const ar = input.aspectRatio > 0.2 ? input.aspectRatio : 16 / 9;
        let metricDistanceCm: number | null = null;
        if (lms.length >= 478) {
          const lIrisD = Math.hypot((lms[469].x - lms[471].x) * ar, lms[469].y - lms[471].y);
          const rIrisD = Math.hypot((lms[474].x - lms[476].x) * ar, lms[474].y - lms[476].y);
          const meanIrisNorm = (lIrisD + rIrisD) * 0.5;
          if (meanIrisNorm > 0.004) {
            // Standard webcam vertical FOV ~ 52 deg -> fy_norm ~ 1.02; iris = 1.17 cm
            metricDistanceCm = Number(Math.max(18, Math.min(260, (1.17 * 1.02) / meanIrisNorm)).toFixed(1));
          }
        }
        if (metricDistanceCm === null && lms.length > 263) {
          const ipdNorm = Math.hypot((rightEye.x - leftEye.x) * ar, rightEye.y - leftEye.y);
          if (ipdNorm > 0.02) {
            metricDistanceCm = Number(Math.max(20, Math.min(260, (6.3 * 1.02) / ipdNorm)).toFixed(1));
          }
        }

        const viseme = cats.length > 0 ? classifyVisemeFromBlendshapes(blendshapes) : undefined;
        const asymmetryScore = cats.length > 0 ? computeBlendshapeAsymmetry(blendshapes) : undefined;
        let expressionVelocity: number | undefined;
        if (fi === 0 && cats.length > 0) {
          if (this.prevBlendshapes && this.prevTimestampMs > 0) {
            const dtSec = Math.max(0.01, (input.timestampMs - this.prevTimestampMs) / 1000);
            let l1 = 0;
            for (const key of ALL_ARKIT_52_BLENDSHAPES) {
              l1 += Math.abs((blendshapes[key] ?? 0) - (this.prevBlendshapes[key] ?? 0));
            }
            const instVel = Math.min(20, l1 / dtSec);
            this.smoothExprVel = this.smoothExprVel * 0.65 + instVel * 0.35;
          }
          this.prevBlendshapes = { ...blendshapes };
          this.prevTimestampMs = input.timestampMs;
          expressionVelocity = Number(this.smoothExprVel.toFixed(2));
        }

        const gazeOut = computeMediaPipeEyeGaze({
          landmarks: lms,
          blendshapes,
          hasBlendshapes: cats.length > 10,
          headYawDeg: headYaw,
          headPitchDeg: headPitch,
          mirrorX,
          timestampMs: input.timestampMs,
          state: fi === 0 ? this.gazeState : createMediaPipeEyeGazeState(),
        });

        allFaces.push({
          id: `mp-face-${fi}`,
          center: { x: mirrorX ? 1 - nose.x : nose.x, y: nose.y },
          scaleNorm,
          yawDeg: headYaw,
          pitchDeg: headPitch,
          rollDeg: headRoll,
          transformMatrix: mat ? Array.from(mat) : undefined,
          blendshapes,
          expressionSource: cats.length > 0 ? "arkit-52" : undefined,
          supportedBlendshapes: cats.length > 0 ? ALL_ARKIT_52_BLENDSHAPES : undefined,
          metricDistanceCm,
          viseme,
          asymmetryScore,
          expressionVelocity,
          gaze: {
            yawDeg: Number(gazeOut.gazeYawDeg.toFixed(1)),
            pitchDeg: Number(gazeOut.gazePitchDeg.toFixed(1)),
            screenNorm: gazeOut.screenNorm,
            confidence: gazeOut.confidence,
          },
          landmarks: emittedLandmarks,
          engineId: this.descriptor.id,
        });
      }

      return {
        faces: allFaces,
        face: allFaces[0] ?? null,
        activeEngines: { face: this.descriptor.id },
        timingsMs: { [this.descriptor.id]: Number(dt.toFixed(2)) },
        routingStatus: {
          face: {
            requestedModelId: this.descriptor.id,
            actualModelId: this.descriptor.id,
            runtimeTag: this.descriptor.runtimeTag ?? "WebGL",
            state: "live",
            epoch: 0,
            latencyMs: Number(dt.toFixed(2)),
            framesFromModel: 1,
            signature: this.descriptor.signature,
            detectionsCount: allFaces.length,
            appliedParams: {
              maxFaces: this.appliedMaxFaces,
              delegate: this.delegateLabel,
            },
          },
        },
      };
    } catch (err) {
      const decision = this.guard.onRuntimeError(this.descriptor.id, this.delegateLabel, err);
      if (decision.action === "fallback-cpu" || decision.action === "trip-breaker") {
        try {
          this.landmarker?.close();
        } catch {
          // ignore
        }
        this.landmarker = null;
        if (decision.action === "fallback-cpu") {
          ctx.setStatus(this.descriptor.id, "loading", "WebGL error — switching to CPU WASM…");
          this.warmup(ctx);
          return {
            routingStatus: {
              face: {
                requestedModelId: this.descriptor.id,
                actualModelId: null,
                runtimeTag: "WASM",
                state: "warming",
                epoch: 0,
                latencyMs: null,
                reason: "Switching to CPU WASM after WebGL error…",
                framesFromModel: 0,
                signature: this.descriptor.signature,
              },
            },
          };
        }
        this.lastError = decision.reason;
        ctx.setStatus(this.descriptor.id, "error", decision.reason);
        return {
          routingStatus: {
            face: {
              requestedModelId: this.descriptor.id,
              actualModelId: null,
              runtimeTag: this.delegateLabel === "CPU" ? "WASM" : (this.descriptor.runtimeTag ?? "WebGL"),
              state: "unavailable",
              epoch: 0,
              latencyMs: null,
              reason: decision.reason,
              framesFromModel: 0,
              signature: this.descriptor.signature,
            },
          },
        };
      }
      return null;
    }
  }

  flush(): void {
    this.gazeState = createMediaPipeEyeGazeState();
    this.prevBlendshapes = null;
    this.prevTimestampMs = 0;
    this.smoothExprVel = 0;
    this.lastError = null;
    this.guard.resetTransient();
  }

  dispose(): void {
    try {
      this.landmarker?.close();
    } catch {
      // ignore
    }
    this.landmarker = null;
    this.loading = null;
    this.gazeState = createMediaPipeEyeGazeState();
  }
}
