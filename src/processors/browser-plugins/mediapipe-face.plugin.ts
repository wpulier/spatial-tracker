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

export class MediaPipeFacePlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "face" as const;
  readonly skipOnProceduralCanvas = true;
  readonly idleTtlMs = DESCRIPTOR.idleTtlMs ?? 25_000;

  private landmarker: FaceLandmarkerType | null = null;
  private loading: Promise<void> | null = null;
  private lastError: string | null = null;
  private bsYawPolarity: 1 | -1 | null = null;
  private appliedMaxFaces = 2;
  private delegateLabel = "GPU";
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
    ctx.setStatus(this.descriptor.id, "loading", "Downloading pinned FaceLandmarker (52 blendshapes)…");
    this.loading = (async () => {
      try {
        const { mp, fileset } = await ctx.loadVisionFileset();
        const modelPath = ctx.assets.faceModelUrl ?? DEFAULT_MEDIAPIPE_MODELS.face;
        await ctx.runAsyncGuarded(async () => {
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
          } catch {
            this.landmarker = await mp.FaceLandmarker.createFromOptions(fileset as never, {
              baseOptions: { modelAssetPath: modelPath, delegate: "CPU" },
              runningMode: "VIDEO",
              numFaces: this.appliedMaxFaces,
              outputFaceBlendshapes: true,
              outputFacialTransformationMatrixes: true,
            });
            this.delegateLabel = "CPU";
            ctx.setStatus(this.descriptor.id, "active", `Live · CPU WASM (${this.appliedMaxFaces} faces · 478 pts)`);
          }
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Offline or WASM init failed";
        this.lastError = msg;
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
      ctx.setStatus(this.descriptor.id, "active", `Live · ${dt.toFixed(1)}ms`, dt);
      const totalFaces = res.faceLandmarks?.length ?? 0;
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

        const bsLookRight = (blendshapes.eyeLookOutRight ?? 0) + (blendshapes.eyeLookInLeft ?? 0);
        const bsLookLeft = (blendshapes.eyeLookOutLeft ?? 0) + (blendshapes.eyeLookInRight ?? 0);
        const bsLookUp = (blendshapes.eyeLookUpLeft ?? 0) + (blendshapes.eyeLookUpRight ?? 0);
        const bsLookDown = (blendshapes.eyeLookDownLeft ?? 0) + (blendshapes.eyeLookDownRight ?? 0);
        const hasBsGaze = bsLookRight + bsLookLeft + bsLookUp + bsLookDown > 0.01 || cats.length > 10;
        const rawBsX = bsLookRight - bsLookLeft;
        const bsEyePitchDeg = (bsLookUp - bsLookDown) * 24;

        let irisYawDeg = 0;
        let irisPitchDeg = 0;
        let hasIris = false;
        let gazeConf = 0.72;
        if (lms.length > 473) {
          const lOut = lms[33];
          const lIn = lms[133];
          const lTop = lms[159];
          const lBot = lms[145];
          const lIris = lms[468];
          const rIn = lms[362];
          const rOut = lms[263];
          const rTop = lms[386];
          const rBot = lms[374];
          const rIris = lms[473];

          const lSpanX = Math.max(0.008, Math.abs(lIn.x - lOut.x));
          const rSpanX = Math.max(0.008, Math.abs(rOut.x - rIn.x));
          const lRelX = ((lIris.x - (lOut.x + lIn.x) * 0.5) / lSpanX) * 2;
          const rRelX = ((rIris.x - (rIn.x + rOut.x) * 0.5) / rSpanX) * 2;
          const rawEyeX = (lRelX + rRelX) * 0.5;

          const lSpanY = Math.max(0.005, Math.abs(lBot.y - lTop.y));
          const rSpanY = Math.max(0.005, Math.abs(rBot.y - rTop.y));
          const lRelY = ((lIris.y - (lTop.y + lBot.y) * 0.5) / lSpanY) * 2;
          const rRelY = ((rIris.y - (rTop.y + rBot.y) * 0.5) / rSpanY) * 2;
          const rawEyeY = (lRelY + rRelY) * 0.5;

          irisYawDeg = (mirrorX ? -rawEyeX : rawEyeX) * 48;
          irisPitchDeg = -rawEyeY * 36;
          hasIris = true;
          gazeConf = 0.92;
          if (hasBsGaze && Math.abs(irisYawDeg) > 4 && Math.abs(rawBsX) > 0.12) {
            const defaultSign: 1 | -1 = mirrorX ? -1 : 1;
            const defaultBs = rawBsX * defaultSign;
            this.bsYawPolarity = Math.sign(defaultBs) === Math.sign(irisYawDeg) ? defaultSign : (-defaultSign as 1 | -1);
          }
        }

        const defaultBsSign: 1 | -1 = mirrorX ? -1 : 1;
        const effectiveBsSign: 1 | -1 = this.bsYawPolarity ?? defaultBsSign;
        const bsEyeYawDeg = rawBsX * effectiveBsSign * 26;
        const bsAligned =
          !hasIris ||
          this.bsYawPolarity !== null ||
          Math.abs(irisYawDeg) < 2 ||
          Math.sign(bsEyeYawDeg) === Math.sign(irisYawDeg);

        const eyeYawDeg =
          hasBsGaze && hasIris && bsAligned
            ? bsEyeYawDeg * 0.35 + irisYawDeg * 0.65
            : hasIris
              ? irisYawDeg
              : bsEyeYawDeg;
        const eyePitchDeg =
          hasBsGaze && hasIris
            ? bsEyePitchDeg * 0.55 + irisPitchDeg * 0.45
            : hasBsGaze
              ? bsEyePitchDeg
              : irisPitchDeg;

        const gazeYawDeg = Math.max(-55, Math.min(55, headYaw * 0.68 + eyeYawDeg));
        const gazePitchDeg = Math.max(-40, Math.min(40, headPitch * 0.68 + eyePitchDeg + 4.5));
        const gazeScreenX = Math.max(0.02, Math.min(0.98, 0.5 + gazeYawDeg / 28));
        const gazeScreenY = Math.max(0.02, Math.min(0.98, 0.5 - gazePitchDeg / 20));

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
            yawDeg: Number(gazeYawDeg.toFixed(1)),
            pitchDeg: Number(gazePitchDeg.toFixed(1)),
            screenNorm: {
              x: Number(gazeScreenX.toFixed(4)),
              y: Number(gazeScreenY.toFixed(4)),
            },
            confidence: gazeConf,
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
    } catch {
      return null;
    }
  }

  flush(): void {
    this.bsYawPolarity = null;
    this.prevBlendshapes = null;
    this.prevTimestampMs = 0;
    this.smoothExprVel = 0;
    this.lastError = null;
  }

  dispose(): void {
    try {
      this.landmarker?.close();
    } catch {
      // ignore
    }
    this.landmarker = null;
    this.loading = null;
    this.bsYawPolarity = null;
  }
}
