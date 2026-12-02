import {
  BROWSER_ENGINE_CATALOG,
  DEFAULT_MEDIAPIPE_MODELS,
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
  MediaPipeFailureGuard,
  recordBrowserDiagnosticEvent,
  summarizeMediaPipeError,
} from "./mediapipe-runtime-guard";

type HandLandmarkerType = import("@mediapipe/tasks-vision").HandLandmarker;

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:mediapipe-hands")!;

export class MediaPipeHandsPlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "hands" as const;
  readonly skipOnProceduralCanvas = true;
  readonly idleTtlMs = DESCRIPTOR.idleTtlMs ?? 25_000;

  private landmarker: HandLandmarkerType | null = null;
  private loading: Promise<void> | null = null;
  private lastError: string | null = null;
  private appliedMaxHands = 2;
  private appliedMinConf = 0.55;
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
        ? "Loading MediaPipe HandLandmarker on CPU WASM…"
        : "Downloading pinned MediaPipe HandLandmarker…",
    );
    this.loading = (async () => {
      try {
        const { mp, fileset } = await ctx.loadVisionFileset();
        const modelPath = ctx.assets.handModelUrl ?? DEFAULT_MEDIAPIPE_MODELS.hands;
        await ctx.runAsyncGuarded(async () => {
          if (!this.guard.forceCpu) {
            try {
              this.landmarker = await mp.HandLandmarker.createFromOptions(fileset as never, {
                baseOptions: { modelAssetPath: modelPath, delegate: "GPU" },
                runningMode: "VIDEO",
                numHands: this.appliedMaxHands,
                minHandDetectionConfidence: this.appliedMinConf,
                minHandPresenceConfidence: this.appliedMinConf,
                minTrackingConfidence: Math.max(0.25, this.appliedMinConf - 0.18),
              });
              this.delegateLabel = "GPU";
              ctx.setStatus(this.descriptor.id, "active", `Live · GPU delegate (up to ${this.appliedMaxHands} hands)`);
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
          this.landmarker = await mp.HandLandmarker.createFromOptions(fileset as never, {
            baseOptions: { modelAssetPath: modelPath, delegate: "CPU" },
            runningMode: "VIDEO",
            numHands: this.appliedMaxHands,
            minHandDetectionConfidence: this.appliedMinConf,
            minHandPresenceConfidence: this.appliedMinConf,
            minTrackingConfidence: Math.max(0.25, this.appliedMinConf - 0.18),
          });
          this.delegateLabel = "CPU";
          ctx.setStatus(this.descriptor.id, "active", `Live · CPU WASM fallback (up to ${this.appliedMaxHands} hands)`);
        });
      } catch (err) {
        const msg = summarizeMediaPipeError(err);
        this.lastError = msg;
        recordBrowserDiagnosticEvent({
          level: "error",
          source: this.descriptor.id,
          event: "warmup_failed",
          message: `HandLandmarker load failed: ${msg}`,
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
          hands: {
            requestedModelId: this.descriptor.id,
            actualModelId: null,
            runtimeTag: this.descriptor.runtimeTag ?? "WebGL",
            state: this.lastError ? "unavailable" : "warming",
            epoch: 0,
            latencyMs: null,
            reason: this.lastError ?? "Loading MediaPipe HandLandmarker…",
            framesFromModel: 0,
            signature: this.descriptor.signature,
          },
        },
      };
    }

    const reqMaxHands = Math.max(1, Math.min(6, Math.round(Number(input.modelParams?.maxHands ?? 2))));
    const reqMinConf = Math.max(0.2, Math.min(0.9, Number(input.modelParams?.minConfidence ?? 0.55)));
    if (reqMaxHands !== this.appliedMaxHands || Math.abs(reqMinConf - this.appliedMinConf) > 0.01) {
      this.appliedMaxHands = reqMaxHands;
      this.appliedMinConf = reqMinConf;
      void ctx.runAsyncGuarded(async () => {
        try {
          await this.landmarker?.setOptions({
            numHands: reqMaxHands,
            minHandDetectionConfidence: reqMinConf,
            minHandPresenceConfidence: reqMinConf,
            minTrackingConfidence: Math.max(0.25, reqMinConf - 0.18),
          });
        } catch {
          // ignore mid-frame option apply errors
        }
      });
    }

    const t0 = performance.now();
    try {
      const res = ctx.runSyncGuarded(() =>
        this.landmarker!.detectForVideo(input.source as HTMLVideoElement, input.timestampMs),
      );
      const dt = performance.now() - t0;
      this.guard.onSuccess();
      ctx.setStatus(this.descriptor.id, "active", `Live · ${dt.toFixed(1)}ms`, dt);
      const hands: SpatialHand[] = [];
      const count = res.landmarks?.length ?? 0;
      for (let i = 0; i < count; i++) {
        const cat = res.handedness?.[i]?.[0];
        const rawName = cat?.categoryName;
        const handedness = rawName === "Left" || rawName === "Right" ? rawName : "Unknown";
        hands.push(
          buildSpatialHandFromLandmarks({
            id: `mp-hand-${i}-${handedness}`,
            handedness,
            score: cat?.score ?? 0.9,
            landmarks: res.landmarks[i],
            worldLandmarks: res.worldLandmarks?.[i],
            mirrorX: input.calibration.mirrorX,
            aspectRatio: input.aspectRatio,
            engineId: this.descriptor.id,
          }),
        );
      }
      return {
        hands,
        activeEngines: { hands: this.descriptor.id },
        timingsMs: { [this.descriptor.id]: Number(dt.toFixed(2)) },
        routingStatus: {
          hands: {
            requestedModelId: this.descriptor.id,
            actualModelId: this.descriptor.id,
            runtimeTag: this.descriptor.runtimeTag ?? "WebGL",
            state: "live",
            epoch: 0,
            latencyMs: Number(dt.toFixed(2)),
            framesFromModel: 1,
            signature: this.descriptor.signature,
            detectionsCount: hands.length,
            appliedParams: {
              maxHands: this.appliedMaxHands,
              minConfidence: this.appliedMinConf,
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
              hands: {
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
            hands: {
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
    this.lastError = null;
    this.guard.resetTransient();
  }

  dispose(): void {
    try {
      this.landmarker?.close();
    } catch {
      // ignore close errors
    }
    this.landmarker = null;
    this.loading = null;
  }
}
