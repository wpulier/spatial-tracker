import {
  ALL_ARKIT_52_BLENDSHAPES,
  BROWSER_ENGINE_CATALOG,
  DEFAULT_MEDIAPIPE_MODELS,
  encodeUint8Base64,
  type SpatialFace,
  type SpatialHand,
} from "../../protocol";
import type {
  BrowserEnginePlugin,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginContext,
} from "../../core/plugin-types";
import { buildSpatialHandFromLandmarks } from "../gesture-engine";
import {
  classifyVisemeFromBlendshapes,
  computeBlendshapeAsymmetry,
} from "./mediapipe-face.plugin";
import {
  MediaPipeFailureGuard,
  recordBrowserDiagnosticEvent,
  summarizeMediaPipeError,
} from "./mediapipe-runtime-guard";

type HolisticLandmarkerType = import("@mediapipe/tasks-vision").HolisticLandmarker;

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:mediapipe-holistic")!;

const HOLISTIC_FACE_SAMPLE_INDICES = [
  1, 10, 152, 234, 454, 33, 133, 159, 145, 263, 362, 386, 374, 61, 291, 13, 14,
  70, 105, 107, 336, 334, 300,
];

export class MediaPipeHolisticPlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "pose" as const;
  readonly producesCategories = ["pose", "hands", "segmentation", "face"] as const;
  readonly skipOnProceduralCanvas = true;
  readonly idleTtlMs = DESCRIPTOR.idleTtlMs ?? 25_000;

  private landmarker: HolisticLandmarkerType | null = null;
  private loading: Promise<void> | null = null;
  private lastError: string | null = null;
  private delegateLabel = "GPU";
  private guard = new MediaPipeFailureGuard();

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
        ? "Loading HolisticLandmarker on CPU WASM…"
        : "Downloading pinned HolisticLandmarker (553 pts)…",
    );
    this.loading = (async () => {
      try {
        const { mp, fileset } = await ctx.loadVisionFileset();
        const modelPath = ctx.assets.holisticModelUrl ?? DEFAULT_MEDIAPIPE_MODELS.holistic;
        await ctx.runAsyncGuarded(async () => {
          if (!this.guard.forceCpu) {
            try {
              // MediaPipe @0.10.17 WebGL ML-Drift hits `UNIMPLEMENTED: No support of const` inside
              // Holistic's `faceblendshapesgraph` when `outputFaceBlendshapes: true` on GPU.
              // Disabling blendshapes on Holistic GPU keeps full 553-pt Pose+Hands+Face+Mask at 60fps!
              this.landmarker = await mp.HolisticLandmarker.createFromOptions(fileset as never, {
                baseOptions: { modelAssetPath: modelPath, delegate: "GPU" },
                runningMode: "VIDEO",
                outputFaceBlendshapes: false,
                outputPoseSegmentationMasks: true,
              });
              this.delegateLabel = "GPU";
              ctx.setStatus(this.descriptor.id, "active", "Live · GPU (553 pts + person mask)");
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
          this.landmarker = await mp.HolisticLandmarker.createFromOptions(fileset as never, {
            baseOptions: { modelAssetPath: modelPath, delegate: "CPU" },
            runningMode: "VIDEO",
            outputFaceBlendshapes: true,
            outputPoseSegmentationMasks: true,
          });
          this.delegateLabel = "CPU";
          ctx.setStatus(this.descriptor.id, "active", "Live · CPU WASM (553 pts + person mask)");
        });
      } catch (err) {
        const msg = summarizeMediaPipeError(err);
        this.lastError = msg;
        recordBrowserDiagnosticEvent({
          level: "error",
          source: this.descriptor.id,
          event: "warmup_failed",
          message: `HolisticLandmarker load failed: ${msg}`,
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
      const status = {
        requestedModelId: this.descriptor.id,
        actualModelId: null,
        runtimeTag: this.descriptor.runtimeTag ?? "WebGL",
        state: (this.lastError ? "unavailable" : "warming") as "unavailable" | "warming",
        epoch: 0,
        latencyMs: null,
        reason: this.lastError ?? "Loading MediaPipe HolisticLandmarker…",
        framesFromModel: 0,
        signature: this.descriptor.signature,
      };
      return {
        routingStatus: {
          pose: { ...status },
          hands: { ...status },
          segmentation: { ...status },
          face: { ...status },
        },
      };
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

      const reqCats = input.requestedCategories;
      const needHands = !reqCats || reqCats.has("hands");
      const needPose = !reqCats || reqCats.has("pose");
      const needSeg = !reqCats || reqCats.has("segmentation");
      const needFace = !reqCats || reqCats.has("face");
      const activeOutputs = [
        needHands ? "hands" : null,
        needPose ? "pose" : null,
        needSeg ? "seg" : null,
        needFace ? "face" : null,
      ]
        .filter((x): x is string => Boolean(x))
        .join("+");
      const sharedApplied = { delegate: this.delegateLabel, outputs: activeOutputs || "all" };

      const patch: BrowserFramePatch = {
        activeEngines: {},
        timingsMs: { [this.descriptor.id]: Number(dt.toFixed(2)) },
        routingStatus: {},
      };

      if (needHands) {
        const holisticHands: SpatialHand[] = [];
        if (res.leftHandLandmarks?.[0]?.length) {
          holisticHands.push(
            buildSpatialHandFromLandmarks({
              id: "holistic-left",
              handedness: "Left",
              score: 0.9,
              landmarks: res.leftHandLandmarks[0],
              worldLandmarks: res.leftHandWorldLandmarks?.[0],
              mirrorX,
              aspectRatio: input.aspectRatio,
              engineId: this.descriptor.id,
            }),
          );
        }
        if (res.rightHandLandmarks?.[0]?.length) {
          holisticHands.push(
            buildSpatialHandFromLandmarks({
              id: "holistic-right",
              handedness: "Right",
              score: 0.9,
              landmarks: res.rightHandLandmarks[0],
              worldLandmarks: res.rightHandWorldLandmarks?.[0],
              mirrorX,
              aspectRatio: input.aspectRatio,
              engineId: this.descriptor.id,
            }),
          );
        }
        patch.hands = holisticHands;
        patch.activeEngines!.hands = this.descriptor.id;
        patch.routingStatus!.hands = {
          requestedModelId: this.descriptor.id,
          actualModelId: this.descriptor.id,
          runtimeTag: this.descriptor.runtimeTag ?? "WebGL",
          state: "live",
          epoch: 0,
          latencyMs: Number(dt.toFixed(2)),
          framesFromModel: 1,
          signature: this.descriptor.signature,
          detectionsCount: holisticHands.length,
          appliedParams: sharedApplied,
        };
      }

      if (needPose) {
        if (res.poseLandmarks?.[0]?.length) {
          const pose2d = res.poseLandmarks[0];
          const poseW = res.poseWorldLandmarks?.[0];
          patch.pose = {
            rigFormat: "mediapipe-33",
            landmarks: pose2d.map((lm) => ({
              x: mirrorX ? 1 - lm.x : lm.x,
              y: lm.y,
              z: lm.z,
              visibility: lm.visibility,
            })),
            worldLandmarks: poseW
              ? poseW.map((wlm, i) => ({
                  x: wlm.x,
                  y: wlm.y,
                  z: wlm.z,
                  visibility: wlm.visibility ?? pose2d[i]?.visibility,
                }))
              : undefined,
            score: 0.9,
            engineId: this.descriptor.id,
          };
        }
        patch.activeEngines!.pose = this.descriptor.id;
        patch.routingStatus!.pose = {
          requestedModelId: this.descriptor.id,
          actualModelId: this.descriptor.id,
          runtimeTag: this.descriptor.runtimeTag ?? "WebGL",
          state: "live",
          epoch: 0,
          latencyMs: Number(dt.toFixed(2)),
          framesFromModel: 1,
          signature: this.descriptor.signature,
          detectionsCount: patch.pose ? 1 : 0,
          appliedParams: sharedApplied,
        };
      }

      // Always release the WASM/WebGL segmentation mask even when segmentation is not requested!
      if (res.poseSegmentationMasks?.[0]) {
        const mask = res.poseSegmentationMasks[0];
        try {
          if (needSeg) {
            const floatMask = mask.getAsFloat32Array();
            const mw = 64;
            const mh = 36;
            const compact = new Uint8Array(mw * mh);
            let fg = 0;
            for (let y = 0; y < mh; y++) {
              const sy = Math.min(mask.height - 1, Math.floor((y / mh) * mask.height));
              for (let x = 0; x < mw; x++) {
                const sxRaw = Math.min(mask.width - 1, Math.floor((x / mw) * mask.width));
                const sx = mirrorX ? mask.width - 1 - sxRaw : sxRaw;
                const val = Math.max(0, Math.min(1, floatMask[sy * mask.width + sx] ?? 0));
                compact[y * mw + x] = Math.round(val * 255);
                if (val > 0.5) fg++;
              }
            }
            patch.segmentation = {
              width: mw,
              height: mh,
              gridBase64: encodeUint8Base64(compact),
              instanceCount: fg > 20 ? 1 : 0,
              coverage: fg / (mw * mh),
              engineId: this.descriptor.id,
            };
          }
        } finally {
          mask.close();
        }
      }
      if (needSeg) {
        patch.activeEngines!.segmentation = this.descriptor.id;
        patch.routingStatus!.segmentation = {
          requestedModelId: this.descriptor.id,
          actualModelId: this.descriptor.id,
          runtimeTag: this.descriptor.runtimeTag ?? "WebGL",
          state: "live",
          epoch: 0,
          latencyMs: Number(dt.toFixed(2)),
          framesFromModel: 1,
          signature: this.descriptor.signature,
          detectionsCount: patch.segmentation?.instanceCount ?? 0,
          appliedParams: sharedApplied,
        };
      }

      if (needFace) {
        // Stop discarding Holistic face landmarks + 52 ARKit blendshapes!
        const faceLms = res.faceLandmarks?.[0];
        if (faceLms && faceLms.length > 10) {
          const nose = faceLms[1] ?? faceLms[0];
          const leftEye = faceLms[33] ?? faceLms[0];
          const rightEye = faceLms[263] ?? faceLms[0];
          const scaleNorm = Math.max(0.05, Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y) * 2.4);
          let headYaw = 0;
          let headPitch = 0;
          let headRoll = 0;
          if (faceLms.length > 454) {
            const forehead = faceLms[10];
            const chin = faceLms[152];
            const leftCheek = faceLms[234];
            const rightCheek = faceLms[454];
            const cheekMidX = (leftCheek.x + rightCheek.x) * 0.5;
            const faceW = Math.max(0.05, Math.abs(rightCheek.x - leftCheek.x));
            const lmYawRaw = (nose.x - cheekMidX) / (faceW * 0.5);
            headYaw = Math.max(-60, Math.min(60, (mirrorX ? -lmYawRaw : lmYawRaw) * 54));
            const faceH = Math.max(0.05, chin.y - forehead.y);
            const pitchFromZ = Math.atan2(forehead.z - chin.z, faceH) * (180 / Math.PI);
            const noseRelY = (nose.y - forehead.y) / faceH;
            headPitch = Math.max(-45, Math.min(45, pitchFromZ * 0.55 + (0.55 - noseRelY) * 145 * 0.45));
            headRoll = Math.max(
              -45,
              Math.min(45, Math.atan2(rightEye.y - leftEye.y, Math.max(0.01, rightEye.x - leftEye.x)) * (180 / Math.PI)),
            );
          }
          const blendshapes: Record<string, number> = {};
          const cats = res.faceBlendshapes?.[0]?.categories ?? [];
          for (const c of cats) {
            blendshapes[c.categoryName] = Number(c.score.toFixed(3));
          }
          const wantFull = Boolean(input.requestedSignals?.has("faceMesh478"));
          const outLms = wantFull
            ? faceLms.map((p) => ({ x: mirrorX ? 1 - p.x : p.x, y: p.y, z: p.z }))
            : HOLISTIC_FACE_SAMPLE_INDICES.filter((idx) => idx < faceLms.length).map((idx) => ({
                x: mirrorX ? 1 - faceLms[idx].x : faceLms[idx].x,
                y: faceLms[idx].y,
                z: faceLms[idx].z,
              }));
          const holisticFace: SpatialFace = {
            id: "holistic-face-0",
            center: { x: mirrorX ? 1 - nose.x : nose.x, y: nose.y },
            scaleNorm,
            yawDeg: Number(headYaw.toFixed(1)),
            pitchDeg: Number(headPitch.toFixed(1)),
            rollDeg: Number(headRoll.toFixed(1)),
            blendshapes,
            expressionSource: cats.length > 0 ? "arkit-52" : undefined,
            supportedBlendshapes: cats.length > 0 ? ALL_ARKIT_52_BLENDSHAPES : undefined,
            viseme: cats.length > 0 ? classifyVisemeFromBlendshapes(blendshapes) : undefined,
            asymmetryScore: cats.length > 0 ? computeBlendshapeAsymmetry(blendshapes) : undefined,
            landmarks: outLms,
            engineId: this.descriptor.id,
          };
          patch.face = holisticFace;
          patch.faces = [holisticFace];
        }
        patch.activeEngines!.face = this.descriptor.id;
        patch.routingStatus!.face = {
          requestedModelId: this.descriptor.id,
          actualModelId: this.descriptor.id,
          runtimeTag: this.descriptor.runtimeTag ?? "WebGL",
          state: "live",
          epoch: 0,
          latencyMs: Number(dt.toFixed(2)),
          framesFromModel: 1,
          signature: this.descriptor.signature,
          detectionsCount: patch.face ? 1 : 0,
          appliedParams: sharedApplied,
        };
      }

      return patch;
    } catch (err) {
      const decision = this.guard.onRuntimeError(this.descriptor.id, this.delegateLabel, err);
      if (decision.action === "fallback-cpu" || decision.action === "trip-breaker") {
        try {
          this.landmarker?.close();
        } catch {
          // ignore close errors on broken graph
        }
        this.landmarker = null;
        if (decision.action === "fallback-cpu") {
          ctx.setStatus(this.descriptor.id, "loading", "WebGL graph error — switching to CPU WASM…");
          this.warmup(ctx);
          const status = {
            requestedModelId: this.descriptor.id,
            actualModelId: null,
            runtimeTag: "WASM",
            state: "warming" as const,
            epoch: 0,
            latencyMs: null,
            reason: "Switching to CPU WASM after WebGL graph error…",
            framesFromModel: 0,
            signature: this.descriptor.signature,
          };
          return {
            routingStatus: {
              pose: { ...status },
              hands: { ...status },
              segmentation: { ...status },
              face: { ...status },
            },
          };
        }
        this.lastError = decision.reason;
        ctx.setStatus(this.descriptor.id, "error", decision.reason);
        const status = {
          requestedModelId: this.descriptor.id,
          actualModelId: null,
          runtimeTag: this.delegateLabel === "CPU" ? "WASM" : (this.descriptor.runtimeTag ?? "WebGL"),
          state: "unavailable" as const,
          epoch: 0,
          latencyMs: null,
          reason: decision.reason,
          framesFromModel: 0,
          signature: this.descriptor.signature,
        };
        return {
          routingStatus: {
            pose: { ...status },
            hands: { ...status },
            segmentation: { ...status },
            face: { ...status },
          },
        };
      }
      return null;
    }
  }

  flush(): void {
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
  }
}
