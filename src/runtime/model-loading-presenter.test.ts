import { describe, expect, it } from "vitest";
import {
  findDownloadSpecForModel,
  findManifestBackendModel,
  formatElapsedSec,
  getModelLoadingPhase,
  isCustomModelId,
  isGatedSleepStatus,
} from "./model-loading-presenter";

describe("model-loading-presenter", () => {
  it("resolves downloadable Hub weights via MANIFEST_BACKEND_MODELS and skips custom/browser models", () => {
    expect(findDownloadSpecForModel("backend:da2-coreml")).toEqual({
      key: "da2-coreml",
      sizeLabel: "~48 MB",
      rawSize: "~48 MB FP16 .mlpackage (ANE)",
      downloadable: true,
    });

    // Legacy engine alias resolves cleanly
    expect(findDownloadSpecForModel("backend:video-depth-anything")).toMatchObject({
      key: "da3-small",
      sizeLabel: "~47 MB",
      downloadable: true,
    });

    // Non-auto-downloadable manifest models stay marked downloadable: false
    expect(findDownloadSpecForModel("backend:birefnet-lite")).toMatchObject({
      key: "birefnet-lite",
      downloadable: false,
    });

    // Local custom models and browser models NEVER resolve to Hub download specs
    for (const id of [
      "custom-detector:desk-mug-v1",
      "custom-fewshot:lab-pack",
      "custom-temporal:desk-snap-v1",
      "backend:custom-gesture",
      "external:ingest",
      "mediapipe-hands",
      "webgpu-depth",
    ]) {
      expect(findDownloadSpecForModel(id), `expected null for ${id}`).toBeNull();
    }

    expect(isCustomModelId("custom-detector:desk-mug-v1")).toBe(true);
    expect(isCustomModelId("custom-fewshot:pack-1")).toBe(true);
    expect(isCustomModelId("custom-temporal:snap-1")).toBe(true);
    expect(isCustomModelId("backend:apple-vision-hands")).toBe(false);
    expect(findManifestBackendModel("custom-detector:desk-mug-v1")).toBeNull();
  });

  it("splits BackendWorkerPool copy cleanly across ane, inproc-fast, worker-onnx, and worker-heavy", () => {
    const ane = getModelLoadingPhase({
      modelId: "backend:apple-vision-hands",
      elapsedMs: 120,
    });
    expect(ane.kind).toBe("switching");
    expect(ane.detailLine).toBe("Warming ANE…");
    expect(ane.elapsedLabel).toBe("");

    const openCv = getModelLoadingPhase({
      modelId: "backend:opencv-flow-lk",
      elapsedMs: 120,
    });
    expect(openCv.detailLine).toBe("Starting OpenCV…");

    const fastPy = getModelLoadingPhase({
      modelId: "backend:bytetrack",
      elapsedMs: 120,
    });
    expect(fastPy.detailLine).toBe("Starting fast tracker…");

    const onnx = getModelLoadingPhase({
      modelId: "backend:rvm",
      elapsedMs: 800,
    });
    expect(onnx.kind).toBe("warming");
    expect(onnx.detailLine).toBe("Warming ONNX session…");
    expect(onnx.elapsedLabel).toBe("0.8s");

    const heavyWarming = getModelLoadingPhase({
      modelId: "backend:da2-metric-indoor",
      elapsedMs: 1200,
    });
    expect(heavyWarming.kind).toBe("warming");
    expect(heavyWarming.detailLine).toBe("Loading into PyTorch MPS…");
    expect(heavyWarming.stageHint).toBeNull();

    const heavyCompiling = getModelLoadingPhase({
      modelId: "backend:da2-metric-indoor",
      elapsedMs: 2800,
    });
    expect(heavyCompiling.kind).toBe("compiling");
    expect(heavyCompiling.shortBadge).toBe("Compiling…");
    expect(heavyCompiling.detailLine).toBe("First-run compile · cached after load");
    expect(heavyCompiling.stageHint).toBe("First-run compile");
    expect(heavyCompiling.elapsedLabel).toBe("2.8s");

    const coreMlAneCompile = getModelLoadingPhase({
      modelId: "backend:da2-coreml",
      elapsedMs: 3000,
    });
    expect(coreMlAneCompile.kind).toBe("compiling");
    expect(coreMlAneCompile.stageHint).toBe("First-run compile");
  });

  it("handles inline downloading, reconnecting, custom models, browser reasons, and gated sleep", () => {
    const dl = getModelLoadingPhase({
      modelId: "backend:da2-coreml",
      isDownloading: true,
      downloadSizeLabel: "~48 MB",
      elapsedMs: 1400,
    });
    expect(dl.kind).toBe("downloading");
    expect(dl.shortBadge).toBe("Downloading…");
    expect(dl.detailLine).toBe("Downloading ~48 MB weights…");
    expect(dl.elapsedLabel).toBe("1.4s");

    const reconn = getModelLoadingPhase({
      modelId: "backend:apple-vision-body3d",
      isReconnecting: true,
      elapsedMs: 600,
    });
    expect(reconn.kind).toBe("reconnecting");
    expect(reconn.detailLine).toContain(":8770");

    const custom = getModelLoadingPhase({
      modelId: "custom-temporal:desk-snap-v1",
      elapsedMs: 900,
    });
    expect(custom.kind).toBe("warming");
    expect(custom.detailLine).toBe("Loading custom model…");

    const browserDl = getModelLoadingPhase({
      modelId: "mediapipe-face",
      status: {
        requestedModelId: "mediapipe-face",
        actualModelId: null,
        runtimeTag: "WASM",
        state: "warming",
        epoch: 1,
        framesFromModel: 0,
        latencyMs: null,
        reason: "Downloading pinned FaceLandmarker (52 blendshapes)…",
      },
      elapsedMs: 700,
    });
    expect(browserDl.kind).toBe("downloading");
    expect(browserDl.stageHint).toBe("Downloading weights");

    expect(
      isGatedSleepStatus({
        requestedModelId: "backend:yoloe-26",
        actualModelId: null,
        runtimeTag: "ONNX",
        state: "on-demand",
        epoch: 1,
        framesFromModel: 0,
        latencyMs: null,
        reason: "Sleeping (0% GPU) — waiting for Spatial Recipe gate",
      }),
    ).toBe(true);

    expect(
      isGatedSleepStatus({
        requestedModelId: "backend:vlm-mlx",
        actualModelId: null,
        runtimeTag: "MLX",
        state: "on-demand",
        epoch: 1,
        framesFromModel: 0,
        latencyMs: null,
        reason: "Ready — trigger on demand",
      }),
    ).toBe(false);

    expect(formatElapsedSec(499)).toBe("");
    expect(formatElapsedSec(500)).toBe("0.5s");
  });
});
