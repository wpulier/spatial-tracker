import { describe, expect, it } from "vitest";
import { createFactoryDefaultsState } from "../core/defaults-store";
import { manifestToProjectRecord } from "../core/projects-store";
import { DEFAULT_ROUTER_CONFIG, type RouterEngineDescriptor } from "../protocol";
import { pickBestAvailableBackendModel, resolveStackHealthSnapshots } from "./useStackHealth";

const SAMPLE_ENGINES: RouterEngineDescriptor[] = [
  {
    id: "backend:apple-vision-hands",
    modality: "hands",
    label: "Apple Vision Hands",
    shortLabel: "Apple Vision Hands",
    runtime: "apple-vision-ane",
    location: "backend",
    available: true,
    status: "ready",
    statusDetail: "Ready",
    notes: "",
    tier: "ready",
    lane: "fast-60hz",
    workerPool: "ane",
  },
  {
    id: "backend:mediapipe-hands",
    modality: "hands",
    label: "Python MP Hands",
    shortLabel: "Python MP Hands",
    runtime: "onnx",
    location: "backend",
    available: true,
    status: "ready",
    statusDetail: "Ready",
    notes: "",
    tier: "ready",
    lane: "fast-60hz",
    workerPool: "worker-onnx",
  },
  {
    id: "backend:apple-vision-body3d",
    modality: "pose",
    label: "Apple Vision 3D",
    shortLabel: "Apple Vision 3D",
    runtime: "apple-vision-ane",
    location: "backend",
    available: true,
    status: "ready",
    statusDetail: "Ready",
    notes: "",
    tier: "ready",
    lane: "fast-60hz",
    workerPool: "ane",
  },
  {
    id: "backend:rtmw3d",
    modality: "pose",
    label: "RTMW3D 133-pt",
    shortLabel: "RTMW3D 133-pt",
    runtime: "onnx",
    location: "backend",
    available: true,
    status: "ready",
    statusDetail: "Ready",
    notes: "",
    tier: "ready",
    lane: "medium-25hz",
    workerPool: "worker-onnx",
  },
  {
    id: "browser:mediapipe-hands",
    modality: "hands",
    label: "Chrome 3D Hands",
    shortLabel: "MediaPipe Hands",
    runtime: "browser-webgpu",
    location: "browser",
    available: true,
    status: "ready",
    statusDetail: "Ready",
    notes: "",
    tier: "ready",
    lane: "fast-60hz",
  },
];

describe("useStackHealth pure helpers", () => {
  it("prefers fast ANE backend models when selecting recovery candidates", () => {
    expect(pickBestAvailableBackendModel("hands", SAMPLE_ENGINES)).toBe("backend:apple-vision-hands");
    expect(pickBestAvailableBackendModel("pose", SAMPLE_ENGINES)).toBe("backend:apple-vision-body3d");
    expect(pickBestAvailableBackendModel("depth", SAMPLE_ENGINES)).toBeNull();
  });

  it("flags native-ane source mismatch on browser models and recommends backend recovery", () => {
    const defaults = createFactoryDefaultsState();
    const project = manifestToProjectRecord(
      {
        id: "demo-app",
        name: "Demo",
        description: "Demo",
        categories: ["hands", "pose"],
        recommendedModels: {
          hands: "browser:mediapipe-hands",
          pose: "backend:apple-vision-body3d",
        },
        actions: [],
      },
      null,
      1000,
    );

    const snaps = resolveStackHealthSnapshots({
      categories: ["hands", "pose"],
      defaults,
      project,
      router: DEFAULT_ROUTER_CONFIG,
      routingStatus: {
        pose: {
          requestedModelId: "backend:apple-vision-body3d",
          actualModelId: "backend:apple-vision-body3d",
          runtimeTag: "ANE",
          state: "live",
          epoch: 1,
          framesFromModel: 12,
          latencyMs: 14,
        },
      },
      engines: SAMPLE_ENGINES,
      sourceKind: "native-ane",
      running: true,
      serviceConnected: true,
    });

    expect(snaps[0].categoryId).toBe("hands");
    expect(snaps[0].blockedByNativeAneSource).toBe(true);
    expect(snaps[0].uiState).toBe("source-mismatch");
    expect(snaps[0].recommendedBackendModelId).toBe("backend:apple-vision-hands");

    expect(snaps[1].categoryId).toBe("pose");
    expect(snaps[1].blockedByNativeAneSource).toBe(false);
    expect(snaps[1].uiState).toBe("live");
    expect(snaps[1].latencyMs).toBe(14);
  });
});
