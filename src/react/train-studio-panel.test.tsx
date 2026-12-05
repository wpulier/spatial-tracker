// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptySpatialFrame } from "../protocol";
import { soloObjectsTriggerScenario } from "../gym/scenarios/solo/objects-trigger.scenario";
import { stackCustomScenario } from "../gym/scenarios/stacked/custom-stack.scenario";
import { SpatialTrackerProvider } from "./provider";
import { RecipeFlowPanel } from "./RecipeFlowPanel";
import { TrainStudioPanel } from "./TrainStudioPanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe("Intuitive Training UX, Recipe presets & Custom-Model Experiments", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.localStorage.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("shows intent-first training modes, explicit field labels, truthful readiness badges, and 1-click Sandbox Teach handoff", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/health")) {
        return jsonResponse({ ok: true, connected: true, engines: [] });
      }
      if (url.includes("/api/models")) {
        return jsonResponse({ ok: true, engines: [] });
      }
      if (url.includes("/split-preview")) {
        return jsonResponse({
          ok: true,
          trainClipIds: ["clip-1"],
          evalClipIds: ["clip-2"],
          clipStatuses: { "clip-1": "VALID", "clip-2": "VALID" },
          promotable: true,
          promotableBlockers: [],
        });
      }
      if (url.includes("/boxes-summary")) {
        return jsonResponse({
          ok: true,
          clips: [
            {
              clipId: "demo-20261205-01",
              hasBoxes: false,
              locked: false,
              tampered: false,
              frameCount: 0,
              confirmedFrameCount: 0,
              boxCount: 0,
              classes: [],
            },
          ],
          classes: [],
          totalFrames: 0,
          totalBoxes: 0,
          lockedClipCount: 0,
          split: null,
        });
      }
      if (url.includes("/exemplars")) {
        return jsonResponse({
          ok: true,
          projectId: "demo",
          active: false,
          manifestHash: "h1",
          vpeCaches: [],
          items: [
            {
              id: "ex-1",
              label: "wand",
              imageFile: "wand.jpg",
              imageUrl: "/api/projects/demo/exemplars/wand.jpg",
              bboxNorm: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 },
              threshold: 0.3,
              createdAtMs: 1,
            },
          ],
        });
      }
      if (url.includes("/api/trainer/engines")) {
        return jsonResponse({
          ok: true,
          engines: [{ id: "yolo26n", label: "YOLO26n (Local MPS)", available: true }],
        });
      }
      if (url.includes("/api/trainer/models")) {
        return jsonResponse({ ok: true, models: [] });
      }
      if (url.includes("/api/trainer/jobs")) {
        return jsonResponse({ ok: true, jobs: [] });
      }
      return jsonResponse({}, 404);
    });

    const onOpenTeach = vi.fn();

    await act(async () => {
      root.render(
        <SpatialTrackerProvider serviceUrl="http://127.0.0.1:8770">
          <TrainStudioPanel
            serviceUrl="http://127.0.0.1:8770"
            projectId="demo"
            surface="main"
            studyId="props"
            onOpenTeachInSandbox={onOpenTeach}
          />
        </SpatialTrackerProvider>,
      );
    });

    // Wait a tick for async health + panel fetches
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Mode 1: plain-English title + explicit visible labels ("What to track", "Model name", "Epochs")
    expect(container.textContent).toContain("Custom Gesture / Action");
    expect(container.textContent).toContain("Teach an Object");
    expect(container.textContent).toContain("Custom Object Detector");
    expect(container.textContent).toContain("What to track");
    expect(container.textContent).toContain("Model name");
    expect(container.textContent).toContain("Epochs");

    // Switch to Mode 2 (Teach an Object) — with only 1 object taught, readiness badge must NOT lie ("Gold Split Ready")!
    const tab2 = container.querySelector('[data-testid="train-tab-gear2-fewshot"]') as HTMLButtonElement;
    await act(async () => {
      tab2.click();
    });
    const badge = container.querySelector('[data-testid="train-readiness-badge"]')!;
    expect(badge.textContent).toContain("Teach");
    const fewShotBtn = container.querySelector('[data-testid="start-fewshot-train-btn"]') as HTMLButtonElement;
    expect(fewShotBtn.disabled).toBe(true);

    // 1-click Sandbox Teach handoff works
    const teachBtn = container.querySelector('[data-testid="open-sandbox-teach-btn"]') as HTMLButtonElement;
    await act(async () => {
      teachBtn.click();
    });
    expect(onOpenTeach).toHaveBeenCalledWith("demo");

    // Switch to Mode 3 (Custom Object Detector) — clear labels & disabled train until boxes drawn
    const tab3 = container.querySelector('[data-testid="train-tab-gear3-detector"]') as HTMLButtonElement;
    await act(async () => {
      tab3.click();
    });
    expect(container.textContent).toContain("Detector engine");
    expect(container.textContent).toContain("Detector name");
    expect(container.textContent).toContain("Epochs");
    const detBtn = container.querySelector('[data-testid="start-detector-train-btn"]') as HTMLButtonElement;
    expect(detBtn.disabled).toBe(true);
    expect(fetchMock).toHaveBeenCalled();
  });

  it("populates a complete Gate + Zone + Signal Chain from RecipeFlowPanel's 1-click quick-start preset", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({}, 503));

    await act(async () => {
      root.render(
        <SpatialTrackerProvider serviceUrl={null}>
          <RecipeFlowPanel drawingZones={false} onToggleDrawZones={() => {}} defaultOpen />
        </SpatialTrackerProvider>,
      );
    });

    const presetBtn = container.querySelector('[data-testid="recipe-preset-desk-wake"]') as HTMLButtonElement | null;
    expect(presetBtn).not.toBeNull();
    await act(async () => {
      presetBtn!.click();
    });
    expect(container.textContent).toContain("1 gates · 1 zones · 1 chains");
    expect(container.textContent).toContain("Wake Objects in Desk Zone");
    expect(container.textContent).toContain("Desk Zone");
  });

  it("adapts Show & Trigger switches automatically to taught exemplar labels and custom detector classes", () => {
    const st = soloObjectsTriggerScenario.createState();
    const frame = createEmptySpatialFrame("webcam", false);
    frame.routingStatus = {
      objects: {
        requestedModelId: "backend:yoloe-26",
        actualModelId: "backend:yoloe-26",
        runtimeTag: "Python ORT",
        state: "live",
        epoch: 1,
        framesFromModel: 5,
        latencyMs: 12,
        appliedParams: {
          exemplarBound: true,
          activeExemplarLabels: ["laser-wand", "coffee-mug"],
        },
      },
    };
    frame.objects = [
      { trackId: "o1", label: "laser-wand", score: 0.91, bbox: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 } },
    ];

    const stepRes = soloObjectsTriggerScenario.step(st, frame, {
      dtSec: 0.05,
      nowMs: 1000,
      tableLocked: false,
      mattingBackdrop: "live-tint",
      darkRoomBoost: false,
    });
    expect(st.slots[0]?.prompt).toBe("laser-wand");
    expect(st.slots[1]?.prompt).toBe("coffee-mug");
    expect(st.slots[0]?.present).toBe(true);
    expect(stepRes.statusLine).toContain("Objects");
  });

  it("surfaces live Spatial Zones, Recipe Signals, and Custom Trained Model predictions in Custom Stack Playground", () => {
    const st = stackCustomScenario.createState();
    const frame = createEmptySpatialFrame("webcam", false);
    frame.zones = {
      "desk-zone": {
        id: "desk-zone",
        label: "Desk Zone",
        kind: "polygon-2d",
        inside: true,
        entered: true,
        exited: false,
        crossedThisFrame: null,
        crossCount: 0,
        dwellMs: 420,
        matchedCount: 1,
      },
    };
    frame.customOutputs = {
      "custom-temporal:demo:sky-pinch": {
        label: "select_pinch",
        scalar: 0.92,
      },
    };
    frame.recipeSignals = { "recipe.desk.presence": 0.85 };

    const stepRes = stackCustomScenario.step(st, frame, {
      dtSec: 0.016,
      nowMs: 1000,
      tableLocked: false,
      mattingBackdrop: "live-tint",
      darkRoomBoost: false,
    });
    expect(stepRes.statusLine).toContain("In Desk Zone");
    expect(stepRes.statusLine).toContain("select_pinch 92%");
    expect(stepRes.statusLine).toContain("presence 85%");
  });
});
