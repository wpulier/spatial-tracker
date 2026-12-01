import { describe, expect, it, vi } from "vitest";
import { getDefaultModelParams } from "../core/serving-controls";
import { DEFAULT_TRACKER_CONFIG } from "../protocol";
import { classifyBackendTasksByLane } from "../processors/lane-scheduler";
import {
  classifyBackendError,
  getUnavailablePresentation,
  ModelSwitchController,
} from "./model-switch-controller";
import { SpatialServiceBridge } from "./service-bridge";
import type { SpatialTrackerServiceClient } from "../sources/backend-client";

describe("ModelSwitchController & Lane Scheduling Demo Reliability", () => {
  it("transitions switching -> warming -> live cleanly across epoch swaps with zero stale carryover", () => {
    const ctrl = new ModelSwitchController();
    const flushed: string[] = [];
    const hooks = {
      flushBackendCache: (c: string) => flushed.push(`backend:${c}`),
      flushSseCategory: (c: string) => flushed.push(`sse:${c}`),
      flushBrowserCategory: (c: string) => flushed.push(`browser:${c}`),
      resetGestureCategory: (c: string) => flushed.push(`gesture:${c}`),
    };

    const sw = ctrl.switchModel("depth", "backend:depth-anything-v2-onnx", 100, hooks);
    expect(sw.state).toBe("switching");
    expect(sw.epoch).toBe(1);
    expect(sw.framesFromModel).toBe(0);
    expect(flushed).toEqual([
      "backend:depth",
      "sse:depth",
      "browser:depth",
      "gesture:depth",
    ]);

    const router = {
      ...DEFAULT_TRACKER_CONFIG.router,
      depth: {
        enabled: true,
        primaryEngineId: "backend:depth-anything-v2-onnx",
        fallbackEngineId: "browser:depth-proxy",
        compareEngineId: null,
      },
    };

    // At +450ms before first frame arrives -> honest "warming"
    const warming = ctrl.reconcile({
      router,
      activeEngines: {},
      timingsMs: {},
      nowMs: 550,
      allowFallback: false,
      backendOnline: true,
      backendAvailableIds: new Set(["backend:depth-anything-v2-onnx"]),
    });
    expect(warming.depth.state).toBe("warming");
    expect(warming.depth.framesFromModel).toBe(0);

    // First verified frame lands -> transitions immediately to "live" with framesFromModel === 1
    const live = ctrl.reconcile({
      router,
      activeEngines: { depth: "backend:depth-anything-v2-onnx" },
      timingsMs: { "backend:depth-anything-v2-onnx": 24 },
      nowMs: 620,
      allowFallback: false,
      backendOnline: true,
      backendAvailableIds: new Set(["backend:depth-anything-v2-onnx"]),
    });
    expect(live.depth.state).toBe("live");
    expect(live.depth.framesFromModel).toBe(1);
    expect(live.depth.latencyMs).toBe(24);
  });

  it("skips procedural synthetic categories (hands/face/pose) in backend lane planning while keeping pixel models live", () => {
    const cfg = {
      ...DEFAULT_TRACKER_CONFIG,
      router: {
        ...DEFAULT_TRACKER_CONFIG.router,
        hands: {
          enabled: true,
          primaryEngineId: "backend:apple-vision-hands",
          fallbackEngineId: null,
          compareEngineId: null,
        },
        depth: {
          enabled: true,
          primaryEngineId: "backend:depth-anything-v2-onnx",
          fallbackEngineId: null,
          compareEngineId: null,
        },
        objects: {
          enabled: true,
          primaryEngineId: "backend:yolo26",
          fallbackEngineId: null,
          compareEngineId: null,
        },
      },
    };

    const excluded = classifyBackendTasksByLane(cfg, {
      excludeCategories: new Set(["hands", "face", "pose"]),
    });
    expect(excluded.fast.modalities).not.toContain("hands");
    expect(excluded.medium.modalities).toContain("depth");
    expect(excluded.medium.modalities).toContain("objects");
    void vi;
  });

  it("clears disabled categories cleanly (zero phantom switching) and preserves on-demand standby state", () => {
    const ctrl = new ModelSwitchController();
    const hooks = {
      flushBackendCache: () => {},
      flushSseCategory: () => {},
      flushBrowserCategory: () => {},
      resetGestureCategory: () => {},
    };
    ctrl.switchModel("depth", "backend:depth-anything-v2-onnx", 100, hooks);
    expect(ctrl.getEpoch("depth")).toBe(1);

    ctrl.clearCategory("depth");
    expect(ctrl.getEpoch("depth")).toBe(0);

    const router = {
      ...DEFAULT_TRACKER_CONFIG.router,
      hands: { ...DEFAULT_TRACKER_CONFIG.router.hands, enabled: false },
      depth: { ...DEFAULT_TRACKER_CONFIG.router.depth, enabled: false },
      grounding: {
        enabled: true,
        primaryEngineId: "backend:mlx-molmo",
        fallbackEngineId: null,
        compareEngineId: null,
      },
    };
    const reconciled = ctrl.reconcile({
      router,
      activeEngines: {},
      backendStatus: {
        grounding: {
          requestedModelId: "backend:mlx-molmo",
          actualModelId: null,
          runtimeTag: "MLX",
          state: "on-demand",
          epoch: 0,
          framesFromModel: 0,
          latencyMs: null,
          reason: "Enter a phrase and click Locate",
        },
      },
      timingsMs: {},
      nowMs: 900,
      allowFallback: false,
      backendOnline: true,
      backendAvailableIds: new Set(["backend:mlx-molmo"]),
    });
    expect(reconciled.depth).toBeUndefined();
    expect(reconciled.grounding.state).toBe("on-demand");
  });

  it("schedules internal person/face helpers for Solo Multi-Person Lock, excludes on-demand polling, and uses open-vocab YOLOE defaults", () => {
    const soloSubjectsCfg = {
      ...DEFAULT_TRACKER_CONFIG,
      router: {
        ...DEFAULT_TRACKER_CONFIG.router,
        hands: { ...DEFAULT_TRACKER_CONFIG.router.hands, enabled: false },
        subjects: {
          enabled: true,
          primaryEngineId: "backend:botsort-reid",
          fallbackEngineId: "browser:iou-tracker",
          compareEngineId: null,
        },
        grounding: {
          enabled: true,
          primaryEngineId: "backend:mlx-molmo",
          fallbackEngineId: null,
          compareEngineId: null,
        },
        acoustic: {
          enabled: true,
          primaryEngineId: "backend:yamnet-events",
          fallbackEngineId: null,
          compareEngineId: null,
        },
      },
    };

    const lanes = classifyBackendTasksByLane(soloSubjectsCfg, {
      availableBackendIds: new Set([
        "backend:botsort-reid",
        "backend:apple-vision-body2d",
        "backend:apple-vision-person-instances",
        "backend:apple-vision-face",
        "backend:insightface-reid",
        "backend:mlx-molmo",
        "backend:yamnet-events",
      ]),
    });

    // Solo subjects MUST dispatch to backend with internal helpers (never starved!)
    expect(lanes.fast.modalities).toContain("subjects");
    expect(lanes.fast.tasks).toEqual(expect.arrayContaining(["body2d", "person-instances", "face", "subjects"]));
    expect(lanes.fast.helperModalities).toEqual(expect.arrayContaining(["pose", "segmentation", "face"]));
    expect(lanes.heavy.tasks).toContain("insightface");
    expect(lanes.heavy.helperModalities).toContain("face");

    // On-demand / audio-only models MUST NOT be polled on video lanes
    expect(lanes.heavy.modalities).not.toContain("grounding");
    expect(lanes.medium.modalities).not.toContain("acoustic");

    // Open-vocab YOLOE-26 gets lower confidence floor (0.18) and 640px resolution vs closed-set YOLO26 (0.32 / 512px)
    const yoloeParams = getDefaultModelParams("objects", "backend:yoloe-26");
    const yoloParams = getDefaultModelParams("objects", "backend:yolo26");
    expect(yoloeParams.conf).toBe(0.18);
    expect(yoloeParams.imgsz).toBe(640);
    expect(yoloParams.conf).toBe(0.32);
    expect(yoloParams.imgsz).toBe(512);
  });

  it("classifies transport/offline states as non-bug Not Live instead of cryptic Failed to fetch errors", () => {
    // 1. Raw browser `Failed to fetch` / `Load failed` -> calm router-offline (NOT an error!)
    for (const raw of ["Failed to fetch", "Load failed", "TypeError: NetworkError when attempting to fetch"]) {
      const c = classifyBackendError(raw, 9);
      expect(c.kind).toBe("router-offline");
      expect(c.message).toContain(":8770");
      expect(c.remediationHint).toContain("make");
    }

    // 2. Genuine timeouts / runtime exceptions stay `error`
    const timeout = classifyBackendError("The user aborted a request", 9);
    expect(timeout.kind).toBe("error");
    expect(timeout.message).toBe("Timed out after 9s");

    const crash = classifyBackendError("ONNX invalid input shape [1, 3, 256, 256]", 9);
    expect(crash.kind).toBe("error");

    // 3. Reconciler distinguishes router-offline vs setup-required vs real error
    const ctrl = new ModelSwitchController();
    const router = {
      ...DEFAULT_TRACKER_CONFIG.router,
      hands: { ...DEFAULT_TRACKER_CONFIG.router.hands, enabled: false },
      pose: {
        enabled: true,
        primaryEngineId: "backend:apple-vision-body3d",
        fallbackEngineId: null,
        compareEngineId: null,
      },
    };

    const offlineStatus = ctrl.reconcile({
      router,
      activeEngines: {},
      timingsMs: {},
      nowMs: 500,
      allowFallback: false,
      backendOnline: false,
    });
    expect(offlineStatus.pose.state).toBe("unavailable");
    expect(offlineStatus.pose.unavailableKind).toBe("router-offline");
    const offlinePres = getUnavailablePresentation(offlineStatus.pose, {
      serviceConnected: false,
      localSupported: true,
    });
    expect(offlinePres.isNotLive).toBe(true);
    expect(offlinePres.pillBadge).toBe("Not Live");
    expect(offlinePres.headline).toContain("Not live");

    // Even if a stale `Failed to fetch` slipped in while serviceConnected was stale, it upgrades to router-offline
    const staleFetchStatus = ctrl.reconcile({
      router,
      activeEngines: {},
      backendStatus: {
        pose: {
          requestedModelId: "backend:apple-vision-body3d",
          actualModelId: null,
          runtimeTag: "ANE",
          state: "unavailable",
          epoch: 1,
          framesFromModel: 0,
          latencyMs: null,
          reason: "Failed to fetch",
        },
      },
      timingsMs: {},
      nowMs: 600,
      allowFallback: false,
      backendOnline: true,
      backendAvailableIds: new Set(["backend:apple-vision-body3d"]),
    });
    expect(staleFetchStatus.pose.unavailableKind).toBe("router-offline");
    expect(staleFetchStatus.pose.reason).not.toContain("Failed to fetch");

    // Online router but missing weights -> calm `setup-required` (`Needs Setup`)
    const missingWeights = ctrl.reconcile({
      router: {
        ...router,
        pose: {
          enabled: true,
          primaryEngineId: "backend:pear-smplx",
          fallbackEngineId: null,
          compareEngineId: null,
        },
      },
      activeEngines: {},
      timingsMs: {},
      nowMs: 700,
      allowFallback: false,
      backendOnline: true,
      backendAvailableIds: new Set(["backend:apple-vision-body3d"]),
    });
    expect(missingWeights.pose.unavailableKind).toBe("setup-required");
    const setupPres = getUnavailablePresentation(missingWeights.pose, {
      serviceConnected: true,
      localSupported: true,
    });
    expect(setupPres.isNotLive).toBe(true);
    expect(setupPres.pillBadge).toBe("Needs Setup");
  });

  it("SpatialServiceBridge.probe recognizes both localSupported and legacy supported keys", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ localSupported: true, running: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    try {
      const fakeClient = {
        health: vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
        router: vi.fn(),
        getModels: vi.fn(),
      } as unknown as SpatialTrackerServiceClient;
      const bridge = new SpatialServiceBridge(fakeClient, "/api/tracker/camera-bridge");
      const res = await bridge.probe({ silent: true });
      expect(res.localSupported).toBe(true);
      expect(res.health).toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
