import {
  BROWSER_ENGINE_CATALOG,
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

type GestureRecognizerType = import("@mediapipe/tasks-vision").GestureRecognizer;

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:mediapipe-gesture")!;

const DEFAULT_GESTURE_RECOGNIZER_URL =
  "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task";

export class MediaPipeGesturePlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "hands" as const;
  readonly skipOnProceduralCanvas = true;
  readonly idleTtlMs = DESCRIPTOR.idleTtlMs ?? 25_000;

  private recognizer: GestureRecognizerType | null = null;
  private loading: Promise<void> | null = null;
  private lastError: string | null = null;
  private appliedMaxHands = 2;
  private appliedMinConf = 0.5;
  private delegateLabel = "GPU";
  private guard = new MediaPipeFailureGuard();

  isLoaded(): boolean {
    return this.recognizer !== null;
  }

  isWarming(): boolean {
    return this.loading !== null;
  }

  warmup(ctx: BrowserPluginContext): void {
    if (this.recognizer || this.loading || this.lastError) return;
    ctx.setStatus(
      this.descriptor.id,
      "loading",
      this.guard.forceCpu
        ? "Loading MediaPipe GestureRecognizer on CPU WASM…"
        : "Downloading MediaPipe GestureRecognizer…",
    );
    this.loading = (async () => {
      try {
        const { mp, fileset } = await ctx.loadVisionFileset();
        await ctx.runAsyncGuarded(async () => {
          if (!this.guard.forceCpu) {
            try {
              this.recognizer = await mp.GestureRecognizer.createFromOptions(fileset as never, {
                baseOptions: { modelAssetPath: DEFAULT_GESTURE_RECOGNIZER_URL, delegate: "GPU" },
                runningMode: "VIDEO",
                numHands: this.appliedMaxHands,
                minHandDetectionConfidence: this.appliedMinConf,
                minHandPresenceConfidence: this.appliedMinConf,
                minTrackingConfidence: Math.max(0.25, this.appliedMinConf - 0.15),
              });
              this.delegateLabel = "GPU";
              ctx.setStatus(this.descriptor.id, "active", `Live · GPU delegate (up to ${this.appliedMaxHands} hands, 7 signs)`);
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
          this.recognizer = await mp.GestureRecognizer.createFromOptions(fileset as never, {
            baseOptions: { modelAssetPath: DEFAULT_GESTURE_RECOGNIZER_URL, delegate: "CPU" },
            runningMode: "VIDEO",
            numHands: this.appliedMaxHands,
            minHandDetectionConfidence: this.appliedMinConf,
            minHandPresenceConfidence: this.appliedMinConf,
            minTrackingConfidence: Math.max(0.25, this.appliedMinConf - 0.15),
          });
          this.delegateLabel = "CPU";
          ctx.setStatus(this.descriptor.id, "active", `Live · CPU WASM fallback (up to ${this.appliedMaxHands} hands, 7 signs)`);
        });
      } catch (err) {
        const msg = summarizeMediaPipeError(err);
        this.lastError = msg;
        recordBrowserDiagnosticEvent({
          level: "error",
          source: this.descriptor.id,
          event: "warmup_failed",
          message: `GestureRecognizer load failed: ${msg}`,
        });
        ctx.setStatus(this.descriptor.id, "error", `Load failed: ${msg}`);
      } finally {
        this.loading = null;
      }
    })();
  }

  runFrame(input: BrowserFrameInput, ctx: BrowserPluginContext): BrowserFramePatch | null {
    if (!this.recognizer) {
      this.warmup(ctx);
      return {
        routingStatus: {
          hands: {
            requestedModelId: this.descriptor.id,
            actualModelId: null,
            runtimeTag: this.descriptor.runtimeTag ?? "WebGPU",
            state: this.lastError ? "unavailable" : "warming",
            epoch: 0,
            latencyMs: null,
            reason: this.lastError ?? "Loading MediaPipe GestureRecognizer…",
            framesFromModel: 0,
            signature: this.descriptor.signature,
          },
        },
      };
    }

    const reqMaxHands = Math.max(1, Math.min(6, Math.round(Number(input.modelParams?.maxHands ?? 2))));
    const reqMinConf = Math.max(0.2, Math.min(0.9, Number(input.modelParams?.minConfidence ?? 0.5)));
    if (reqMaxHands !== this.appliedMaxHands || Math.abs(reqMinConf - this.appliedMinConf) > 0.01) {
      this.appliedMaxHands = reqMaxHands;
      this.appliedMinConf = reqMinConf;
      void ctx.runAsyncGuarded(async () => {
        try {
          await this.recognizer?.setOptions({
            numHands: reqMaxHands,
            minHandDetectionConfidence: reqMinConf,
            minHandPresenceConfidence: reqMinConf,
            minTrackingConfidence: Math.max(0.25, reqMinConf - 0.15),
          });
        } catch {
          // ignore mid-frame option apply errors
        }
      });
    }

    const t0 = performance.now();
    try {
      const res = ctx.runSyncGuarded(() =>
        this.recognizer!.recognizeForVideo(input.source as HTMLVideoElement, input.timestampMs),
      );
      const dt = performance.now() - t0;
      this.guard.onSuccess();
      const hands: SpatialHand[] = [];
      const count = res.landmarks?.length ?? 0;
      for (let i = 0; i < count; i++) {
        const cat = res.handedness?.[i]?.[0];
        const rawName = cat?.categoryName;
        const handedness = rawName === "Left" || rawName === "Right" ? rawName : "Unknown";
        const topGest = res.gestures?.[i]?.[0];
        const semanticGesture =
          topGest && topGest.categoryName && topGest.categoryName !== "None"
            ? topGest.categoryName
            : null;
        const hand = buildSpatialHandFromLandmarks({
          id: `mp-gest-hand-${i}-${handedness}`,
          handedness,
          score: cat?.score ?? 0.9,
          landmarks: res.landmarks[i],
          worldLandmarks: res.worldLandmarks?.[i],
          mirrorX: input.calibration.mirrorX,
          aspectRatio: input.aspectRatio,
          engineId: this.descriptor.id,
        });
        hand.semanticGesture = semanticGesture;
        hand.semanticGestureScore =
          topGest && semanticGesture ? Number(topGest.score.toFixed(3)) : null;
        hands.push(hand);
      }

      const topLabel = hands.find((h) => h.semanticGesture)?.semanticGesture;
      ctx.setStatus(
        this.descriptor.id,
        "active",
        topLabel ? `Live · ${topLabel} (${dt.toFixed(1)}ms)` : `Live · ${dt.toFixed(1)}ms`,
        dt,
      );

      return {
        hands,
        activeEngines: { hands: this.descriptor.id },
        timingsMs: { [this.descriptor.id]: Number(dt.toFixed(2)) },
        routingStatus: {
          hands: {
            requestedModelId: this.descriptor.id,
            actualModelId: this.descriptor.id,
            runtimeTag: this.descriptor.runtimeTag ?? "WebGPU",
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
              topSign: topLabel ?? "None",
            },
          },
        },
      };
    } catch (err) {
      const decision = this.guard.onRuntimeError(this.descriptor.id, this.delegateLabel, err);
      if (decision.action === "fallback-cpu" || decision.action === "trip-breaker") {
        try {
          this.recognizer?.close();
        } catch {
          // ignore
        }
        this.recognizer = null;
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
              runtimeTag: this.delegateLabel === "CPU" ? "WASM" : (this.descriptor.runtimeTag ?? "WebGPU"),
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
      this.recognizer?.close();
    } catch {
      // ignore
    }
    this.recognizer = null;
    this.loading = null;
  }
}
