import { describe, expect, it } from "vitest";
import { DEFAULT_TRACKER_CONFIG, type SpatialTrackerConfig } from "../protocol";
import {
  BackendModalityCache,
  classifyBackendTasksByLane,
  extractNativeAneCameraTasks,
} from "./lane-scheduler";

function makeStackedConfig(): SpatialTrackerConfig {
  return {
    ...DEFAULT_TRACKER_CONFIG,
    router: {
      ...DEFAULT_TRACKER_CONFIG.router,
      hands: {
        ...DEFAULT_TRACKER_CONFIG.router.hands,
        enabled: true,
        primaryEngineId: "backend:apple-vision-hands",
      },
      geometry: {
        ...DEFAULT_TRACKER_CONFIG.router.geometry,
        enabled: true,
        primaryEngineId: "backend:elsed-lines",
      },
      depth: {
        ...DEFAULT_TRACKER_CONFIG.router.depth,
        enabled: true,
        primaryEngineId: "backend:video-depth-anything",
      },
      segmentation: {
        ...DEFAULT_TRACKER_CONFIG.router.segmentation,
        enabled: true,
        primaryEngineId: "backend:rvm",
      },
      pose: {
        ...DEFAULT_TRACKER_CONFIG.router.pose,
        enabled: true,
        primaryEngineId: "backend:rtmw3d",
      },
      objects: {
        ...DEFAULT_TRACKER_CONFIG.router.objects,
        enabled: true,
        primaryEngineId: "backend:yoloe-26",
      },
      face: {
        ...DEFAULT_TRACKER_CONFIG.router.face,
        enabled: true,
        primaryEngineId: "backend:insightface-reid",
      },
    },
  };
}

describe("3-Lane Stacking Scheduler & Per-Modality Epoch Cache", () => {
  it("separates stacked models into Fast, Medium, and Heavy concurrent lanes with explicit engine maps", () => {
    const cfg = makeStackedConfig();
    const lanes = classifyBackendTasksByLane(cfg);

    expect(lanes.fast.modalities).toEqual(expect.arrayContaining(["hands", "geometry"]));
    expect(lanes.fast.engines.hands).toBe("backend:apple-vision-hands");
    expect(lanes.fast.engines.geometry).toBe("backend:elsed-lines");

    expect(lanes.medium.modalities).toEqual(expect.arrayContaining(["depth", "segmentation", "pose"]));
    expect(lanes.medium.engines.depth).toBe("backend:video-depth-anything");
    expect(lanes.medium.engines.segmentation).toBe("backend:rvm");
    expect(lanes.medium.engines.pose).toBe("backend:rtmw3d");

    expect(lanes.heavy.modalities).toEqual(expect.arrayContaining(["objects", "face"]));
    expect(lanes.heavy.engines.objects).toBe("backend:yoloe-26");
    expect(lanes.heavy.engines.face).toBe("backend:insightface-reid");
  });

  it("extracts native ANE camera tasks and excludes them when stacking non-ANE models on native-ane", () => {
    const cfg = makeStackedConfig();
    const ane = extractNativeAneCameraTasks(cfg);
    expect(ane.tasks).toEqual(["hands"]);
    expect(ane.signature).toBe("hands");

    // When subjects isolation is enabled on native-ane, Stage-0 person-instances & body2d are preserved
    const isoCfg: SpatialTrackerConfig = {
      ...cfg,
      router: {
        ...cfg.router,
        subjects: { ...cfg.router.subjects, enabled: true },
      },
    };
    const isoAne = extractNativeAneCameraTasks(isoCfg);
    expect(isoAne.tasks).toEqual(expect.arrayContaining(["hands", "person-instances", "body2d"]));

    const stackedOnNative = classifyBackendTasksByLane(cfg, { excludeNativeAneEngines: true });
    expect(stackedOnNative.fast.modalities).not.toContain("hands");
    expect(stackedOnNative.fast.modalities).toContain("geometry");
    expect(stackedOnNative.medium.modalities).toEqual(expect.arrayContaining(["depth", "segmentation", "pose"]));
    expect(stackedOnNative.heavy.modalities).toEqual(expect.arrayContaining(["objects", "face"]));
  });

  it("routes backend:mediapipe-hands explicitly to the mediapipe-hands task in the fast lane", () => {
    const cfg: SpatialTrackerConfig = {
      ...DEFAULT_TRACKER_CONFIG,
      router: {
        ...DEFAULT_TRACKER_CONFIG.router,
        hands: {
          ...DEFAULT_TRACKER_CONFIG.router.hands,
          enabled: true,
          primaryEngineId: "backend:mediapipe-hands",
        },
      },
    };
    const lanes = classifyBackendTasksByLane(cfg);
    expect(lanes.fast.tasks).toContain("mediapipe-hands");
    expect(lanes.fast.engines.hands).toBe("backend:mediapipe-hands");
  });

  it("merges concurrent Fast + Heavy lanes cleanly and isolates per-modality switches without flickering siblings", () => {
    const cfg = makeStackedConfig();
    const cache = new BackendModalityCache();

    // Fast lane completes at t=1000
    const fastEpochs = cache.snapshotEpochs(["hands", "geometry"]);
    cache.applyLaneResponse(
      ["hands", "geometry"],
      fastEpochs,
      1200,
      {
        ok: true,
        hands: [],
        lines: [{ x1: 0, y1: 0.5, x2: 1, y2: 0.5, angleDeg: 0, strength: 0.9 }],
        activeEngines: { hands: "backend:apple-vision-hands", geometry: "backend:elsed-lines" },
        timingsMs: { "backend:apple-vision-hands": 11.2, "backend:elsed-lines": 1.8 },
      },
      1000,
    );

    // Heavy lane starts at t=1000, then user switches/disables `objects` before Heavy finishes!
    const heavyEpochs = cache.snapshotEpochs(["pose", "objects"]);
    cache.bumpModality("objects");

    // Heavy lane returns at t=1450 -> `pose` MUST apply, stale `objects` MUST be dropped, and `hands`/`geometry` stay intact!
    cache.applyLaneResponse(
      ["pose", "objects"],
      heavyEpochs,
      4200,
      {
        ok: true,
        pose: { rigFormat: "rtmw-133", landmarks: [], score: 0.9, engineId: "backend:rtmw3d" },
        objects: [
          {
            trackId: "stale-obj",
            label: "cup",
            score: 0.95,
            bbox: { x: 0.2, y: 0.2, w: 0.1, h: 0.1 },
          },
        ],
        activeEngines: { pose: "backend:rtmw3d", objects: "backend:yoloe-26" },
        timingsMs: { "backend:rtmw3d": 420, "backend:yoloe-26": 480 },
      },
      1450,
    );

    const merged = cache.buildMergedSnapshot(cfg, 1500)!;
    expect(merged.activeEngines.hands).toBe("backend:apple-vision-hands");
    expect(merged.activeEngines.geometry).toBe("backend:elsed-lines");
    expect(merged.activeEngines.pose).toBe("backend:rtmw3d");
    expect(merged.objects).toBeUndefined();
    expect(merged.activeEngines.objects).toBeUndefined();

    // At t=2600, fast lane (TTL 1200) expired, while heavy lane (TTL 4200) stays rock-solid without flicker!
    const later = cache.buildMergedSnapshot(cfg, 2600)!;
    expect(later.activeEngines.hands).toBeUndefined();
    expect(later.activeEngines.pose).toBe("backend:rtmw3d");

    // Disabling `pose` in cfg immediately suppresses it even before TTL expires
    const poseOffCfg: SpatialTrackerConfig = {
      ...cfg,
      router: { ...cfg.router, pose: { ...cfg.router.pose, enabled: false } },
    };
    const gated = cache.buildMergedSnapshot(poseOffCfg, 2600);
    expect(gated).toBeNull();
  });

  it("classifies and caches arbitrary custom registered categories cleanly across lanes", () => {
    const cfg: SpatialTrackerConfig = {
      ...DEFAULT_TRACKER_CONFIG,
      router: {
        ...DEFAULT_TRACKER_CONFIG.router,
        thermal: {
          enabled: true,
          primaryEngineId: "backend:thermal-cam",
          fallbackEngineId: null,
          compareEngineId: null,
        },
      },
    };
    const lanes = classifyBackendTasksByLane(cfg, {
      extraCatalog: [
        {
          id: "backend:thermal-cam",
          modality: "thermal",
          label: "Thermal Cam",
          shortLabel: "Thermal",
          runtime: "onnx",
          location: "backend",
          available: true,
          status: "ready",
          statusDetail: "Ready",
          lane: "fast-60hz",
          backendTask: "thermal",
          notes: "Custom thermal worker",
        },
      ],
    });
    expect(lanes.fast.modalities).toContain("thermal");
    expect(lanes.fast.tasks).toContain("thermal");

    const cache = new BackendModalityCache();
    const ep = cache.snapshotEpochs(["thermal"]);
    cache.applyLaneResponse(
      ["thermal"],
      ep,
      1200,
      {
        ok: true,
        activeEngines: { thermal: "backend:thermal-cam" },
        customOutputs: {
          thermal: {
            engineId: "backend:thermal-cam",
            label: "Peak",
            scalar: 38.2,
            scalarUnit: "C",
          },
        },
        timingsMs: { "backend:thermal-cam": 6.4 },
      },
      500,
    );

    const merged = cache.buildMergedSnapshot(cfg, 600)!;
    expect(merged.customOutputs?.thermal?.scalar).toBe(38.2);
    expect(merged.routingStatus.thermal?.framesFromModel).toBe(1);
    expect(merged.routingStatus.thermal?.state).toBe("live");
  });

  it("schedules custom-detector/custom-fewshot on backend lanes and preserves sidecar customOutputs alongside built-in lanes", () => {
    const cfg: SpatialTrackerConfig = {
      ...DEFAULT_TRACKER_CONFIG,
      router: {
        ...DEFAULT_TRACKER_CONFIG.router,
        hands: {
          enabled: true,
          primaryEngineId: "backend:apple-vision-hands",
          fallbackEngineId: "browser:mediapipe-hands",
          compareEngineId: null,
        },
        objects: {
          enabled: true,
          primaryEngineId: "custom-detector:desk-props",
          fallbackEngineId: null,
          compareEngineId: null,
        },
      },
    };
    const lanes = classifyBackendTasksByLane(cfg, {
      extraCatalog: [
        {
          id: "custom-detector:desk-props",
          modality: "objects",
          label: "Desk Props (Custom Detector)",
          shortLabel: "Desk Props",
          runtime: "onnx",
          location: "backend",
          available: true,
          status: "ready",
          statusDetail: "Ready",
          lane: "fast-60hz",
          backendTask: "objects",
          notes: "Custom ONNX detector",
        },
      ],
    });
    expect(lanes.fast.modalities).toContain("objects");
    expect(lanes.fast.engines.objects).toBe("custom-detector:desk-props");

    const cache = new BackendModalityCache();
    const ep = cache.snapshotEpochs(["hands"]);
    cache.applyLaneResponse(
      ["hands"],
      ep,
      1200,
      {
        ok: true,
        activeEngines: { hands: "backend:apple-vision-hands" },
        hands: [],
        customOutputs: {
          "custom-temporal:snap-v1": {
            engineId: "custom-temporal:snap-v1",
            label: "snap",
            scalar: 0.93,
            labels: ["snap"],
            raw: { activeEvent: "snap", confidence: 0.93, eventSeq: 2, probs: { idle: 0.07, snap: 0.93 } },
          },
        },
        timingsMs: { "backend:apple-vision-hands": 4.2, "custom-temporal:snap-v1": 0.4 },
      },
      1000,
    );

    const merged = cache.buildMergedSnapshot(cfg, 1050)!;
    expect(merged.customOutputs?.["custom-temporal:snap-v1"]?.label).toBe("snap");
    expect(merged.customOutputs?.["custom-temporal:snap-v1"]?.scalar).toBeCloseTo(0.93);
    expect(merged.timingsMs["custom-temporal:snap-v1"]).toBeCloseTo(0.4);
  });
});
