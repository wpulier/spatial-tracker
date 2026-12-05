import { describe, expect, it, vi } from "vitest";
import { MutableSpatialStreamChannel } from "../channel";
import { classifyBackendTasksByLane } from "../processors/lane-scheduler";
import {
  createEmptySpatialFrame,
  DEFAULT_CALIBRATION,
  DEFAULT_LAYERS,
  DEFAULT_ROUTER_CONFIG,
  DEFAULT_UX_PROFILE,
  type SpatialFrame,
  type SpatialTrackerConfig,
} from "../protocol";
import { SpatialRuntimePipeline } from "../runtime/frame-pipeline";
import { SpatialTrackerServiceClient } from "../sources/backend-client";
import {
  SpatialRecipeRunner,
  type OnDemandGateTarget,
  type SpatialProjectRecipe,
} from "./spatial-recipe";

function makeFrame(timestampMs: number, handX: number, handY: number): SpatialFrame {
  const lms = Array.from({ length: 21 }, () => ({ x: handX, y: handY, z: 0 }));
  const base = createEmptySpatialFrame();
  return {
    ...base,
    frameSeq: 1,
    timestampMs,
    source: { kind: "synthetic", width: 1280, height: 720, fps: 60, mirrored: true },
    hands: [
      {
        id: "hand-r",
        handedness: "Right",
        score: 0.96,
        landmarks: lms,
        indexTip: { x: handX, y: handY },
        palmCenter: { x: handX, y: handY },
        pinchDistance: 0.08,
        openness: 0.85,
        scaleNorm: 0.14,
      },
    ],
    controls: { ...base.controls, pinchStrength: handX },
  };
}

describe("SpatialRecipeRunner (pure evaluation) & FramePipeline gated cooldown guards", () => {
  const sampleRecipe: SpatialProjectRecipe = {
    version: 1,
    zones: [
      {
        id: "focus-zone",
        label: "Focus Zone",
        kind: "polygon-2d",
        points: [
          { x: 0.3, y: 0.3 },
          { x: 0.7, y: 0.3 },
          { x: 0.7, y: 0.7 },
          { x: 0.3, y: 0.7 },
        ],
        targets: ["hand-index"],
      },
    ],
    signalChains: [
      {
        outputChannel: "recipe.focus.smooth",
        sourceChannel: "zone.focus-zone.inside",
        operators: [{ type: "ema", alpha: 0.5 }, { type: "clamp", min: 0, max: 1 }],
      },
    ],
    routerGates: [
      {
        id: "wake-objects",
        label: "Wake objects in focus zone",
        when: { kind: "zone", zoneId: "focus-zone", trigger: "inside" },
        then: { enableModalities: ["objects"], keepAliveMs: 1000 },
      },
      {
        id: "vlm-on-dwell",
        label: "Query VLM after dwell",
        when: { kind: "zone", zoneId: "focus-zone", trigger: "dwell", minDwellMs: 200 },
        then: { triggerOnDemand: "vlm", cooldownMs: 1500 },
      },
    ],
  };

  it("evaluates zones, SignalBus chains, and gateRequests purely with zero network side effects", () => {
    const runner = new SpatialRecipeRunner(sampleRecipe);

    // Outside focus zone
    const out0 = runner.step(makeFrame(100, 0.1, 0.1), 0.1);
    expect(out0.zones["focus-zone"].inside).toBe(false);
    expect(out0.signals["recipe.focus.smooth"]).toBe(0);
    expect(out0.gateRequests).toHaveLength(0);

    // Enter focus zone (dwell = 100ms < 200ms -> wake-objects fires, vlm-on-dwell does not)
    const out1 = runner.step(makeFrame(200, 0.5, 0.5), 0.1);
    expect(out1.zones["focus-zone"].inside).toBe(true);
    expect(out1.signals["recipe.focus.smooth"]).toBeCloseTo(0.5, 4);
    expect(out1.gateRequests.map((g) => g.ruleId)).toEqual(["wake-objects"]);

    // Hold inside (dwell = 250ms >= 200ms -> both gates emit)
    const out2 = runner.step(makeFrame(350, 0.5, 0.5), 0.15);
    expect(out2.gateRequests.map((g) => g.ruleId)).toEqual(["wake-objects", "vlm-on-dwell"]);
  });

  it("puts gated modalities to sleep at 0% GPU in lane-scheduler until woken, and prevents 60Hz VLM spam via cooldown + single-in-flight guards", async () => {
    let resolveVlm!: () => void;
    const onDemandCalls: OnDemandGateTarget[] = [];
    const onTriggerOnDemandGate = vi.fn((target: OnDemandGateTarget) => {
      onDemandCalls.push(target);
      return new Promise<void>((resolve) => {
        resolveVlm = resolve;
      });
    });

    const cfg: SpatialTrackerConfig = {
      sourceKind: "synthetic",
      router: {
        ...DEFAULT_ROUTER_CONFIG,
        hands: { ...DEFAULT_ROUTER_CONFIG.hands, enabled: true, primaryEngineId: "browser:mediapipe-hands" },
        objects: { ...DEFAULT_ROUTER_CONFIG.objects, enabled: true, primaryEngineId: "backend:yoloe-26s" },
      },
      layers: { ...DEFAULT_LAYERS },
      calibration: { ...DEFAULT_CALIBRATION },
    };

    const pipeline = new SpatialRuntimePipeline(
      new MutableSpatialStreamChannel(),
      new SpatialTrackerServiceClient("http://127.0.0.1:8770"),
      {
        getConfig: () => cfg,
        getUxProfile: () => DEFAULT_UX_PROFILE,
        getAllowFallback: () => true,
        getServiceOnline: () => true,
        getBackendEngines: () => [],
        getAllEngines: () => [],
        getActiveRecipe: () => sampleRecipe,
        onTriggerOnDemandGate,
        getAbcState: () => ({ activeMethodId: "A", methods: {} as never, ghostCompare: false }),
        onTelemetry: () => {},
        onSseStateChange: () => {},
      },
    );

    // 1. Before entering zone, `objects` is gated asleep -> lane scheduler drops it to 0% GPU!
    const sleepingBefore = pipeline.getGatedSleepCategories(1000);
    expect(sleepingBefore.has("objects")).toBe(true);
    const plansBefore = classifyBackendTasksByLane(cfg, { gatedSleepCategories: sleepingBefore });
    expect(plansBefore.fast.modalities).not.toContain("objects");
    expect(plansBefore.medium.modalities).not.toContain("objects");
    expect(plansBefore.heavy.modalities).not.toContain("objects");

    // 2. Hand enters and dwells inside zone for 60 consecutive frames -> objects wakes, VLM fires ONCE!
    const f1 = makeFrame(1000, 0.5, 0.5);
    pipeline.applySpatialRecipe(f1, 1000);
    expect(f1.zones?.["focus-zone"]?.inside).toBe(true);
    expect(pipeline.getGatedSleepCategories(1050).has("objects")).toBe(false);

    // Dwell past 200ms and spam 15 frames at 60Hz while VLM is in-flight & within 1500ms cooldown
    for (let i = 1; i <= 15; i++) {
      const t = 1000 + i * 50;
      pipeline.applySpatialRecipe(makeFrame(t, 0.5, 0.5), t);
    }
    expect(onDemandCalls).toEqual(["vlm"]);

    // Even if we jump past 1500ms cooldown while the first VLM call is STILL in-flight -> single-in-flight blocks a second call!
    pipeline.applySpatialRecipe(makeFrame(3200, 0.5, 0.5), 3200);
    expect(onDemandCalls).toEqual(["vlm"]);

    // Resolve first VLM call, wait for microtask finally(), then step past cooldown -> second call fires cleanly!
    resolveVlm();
    await Promise.resolve();
    await Promise.resolve();
    pipeline.applySpatialRecipe(makeFrame(3300, 0.5, 0.5), 3300);
    expect(onDemandCalls).toEqual(["vlm", "vlm"]);

    // 3. Hand leaves zone; after keepAliveMs (1000ms) expires, `objects` returns to 0% GPU sleep!
    pipeline.applySpatialRecipe(makeFrame(3400, 0.1, 0.1), 3400);
    expect(pipeline.getGatedSleepCategories(4200).has("objects")).toBe(false);
    expect(pipeline.getGatedSleepCategories(4401).has("objects")).toBe(true);

    pipeline.dispose();
  });

  it("evaluates customEvent gate rules from frame.customOutputs with optional minConfidence", () => {
    const runner = new SpatialRecipeRunner({
      version: 1,
      zones: [],
      signalChains: [],
      routerGates: [
        {
          id: "snap-wakes-vlm",
          label: "Snap triggers VLM",
          when: {
            kind: "customEvent",
            modelId: "custom-temporal:snap-v1",
            event: "snap",
            minConfidence: 0.75,
          },
          then: { triggerOnDemand: "vlm", cooldownMs: 1500 },
        },
      ],
    });

    const lowConfFrame = {
      ...makeFrame(1000, 0.5, 0.5),
      customOutputs: {
        "custom-temporal:snap-v1": {
          engineId: "custom-temporal:snap-v1",
          label: "snap",
          scalar: 0.55,
          labels: ["snap"],
          raw: { activeEvent: "snap", confidence: 0.55 },
        },
      },
    };
    expect(runner.step(lowConfFrame, 1 / 60).gateRequests).toHaveLength(0);

    const highConfFrame = {
      ...makeFrame(1050, 0.5, 0.5),
      customOutputs: {
        "custom-temporal:snap-v1": {
          engineId: "custom-temporal:snap-v1",
          label: "snap",
          scalar: 0.89,
          labels: ["snap"],
          raw: { activeEvent: "snap", confidence: 0.89 },
        },
      },
    };
    const out = runner.step(highConfFrame, 1 / 60);
    expect(out.gateRequests).toHaveLength(1);
    expect(out.gateRequests[0].triggerOnDemand).toBe("vlm");
  });
});
