// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpatialTrackerProvider } from "./provider";
import { TrainStudioPanel } from "./TrainStudioPanel";
import { StudyPanel } from "./datasets/StudyPanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe("Training 0-study & CoreML ANE UX + Blind-Safe Study Loop", () => {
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

  it("supports 0-study Training (defaults to Teach an Object), surfaces Phase 6b CoreML ANE readiness, and forwards featureProfile to Sandbox", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/health")) {
        return jsonResponse({ ok: true, connected: true, engines: [] });
      }
      if (url.includes("/api/models")) {
        return jsonResponse({ ok: true, engines: [] });
      }
      if (url.includes("/exemplars")) {
        return jsonResponse({ ok: true, projectId: "studio", active: false, items: [] });
      }
      if (url.includes("/api/trainer/engines")) {
        return jsonResponse({
          ok: true,
          coremlExportAvailable: true,
          nativeAneWorkerReady: true,
          engines: [{ id: "yolo26n", label: "YOLO26n (Local MPS)", available: true }],
        });
      }
      if (url.includes("/api/trainer/models")) {
        return jsonResponse({
          ok: true,
          models: [
            {
              id: "custom-temporal:studio:wave-v1",
              name: "wave-v1",
              kind: "custom-temporal",
              projectId: "studio",
              featureProfile: "pose-v1",
              sizeBytes: 120_000,
              promotable: true,
              aneCoremlAvailable: true,
              metrics: { evalMacroF1: 0.94, evalAccuracy: 0.95 },
            },
          ],
        });
      }
      if (url.includes("/api/trainer/jobs")) {
        return jsonResponse({ ok: true, jobs: [] });
      }
      return jsonResponse({}, 404);
    });

    const onTest = vi.fn();
    const onCreateStudy = vi.fn();

    await act(async () => {
      root.render(
        <SpatialTrackerProvider serviceUrl="http://127.0.0.1:8770">
          <TrainStudioPanel
            serviceUrl="http://127.0.0.1:8770"
            projectId="studio"
            onCreateStudy={onCreateStudy}
            onTestInSandbox={onTest}
          />
        </SpatialTrackerProvider>,
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 35));
    });

    // With 0 studies, defaults straight to Mode 2 (Teach an Object)
    expect(container.querySelector('[data-testid="start-fewshot-train-btn"]')).not.toBeNull();
    // Trained model shows ANE + ONNX pill and forwards featureProfile on Test Live in Sandbox
    expect(container.textContent).toContain("ANE + ONNX");
    const testBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Test Live in Sandbox"),
    )!;
    await act(async () => {
      testBtn.click();
    });
    expect(onTest).toHaveBeenCalledWith(
      "custom-temporal:studio:wave-v1",
      "custom-temporal",
      "pose-v1",
    );

    // Mode 3 surfaces Phase 6b CoreML ANE + ONNX Ready badge
    const tab3 = container.querySelector('[data-testid="train-tab-gear3-detector"]') as HTMLButtonElement;
    await act(async () => {
      tab3.click();
    });
    const aneChip = container.querySelector('[data-testid="train-ane-chip"]');
    expect(aneChip?.textContent).toContain("CoreML ANE + ONNX Ready");
  });

  it("renders the 6-step QA Study Loop, direct Label links, and strictly enforces Blind Gold Pass when goldClips === 0", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/studies/demo/main/pinch/record.json")) {
        return jsonResponse({
          ok: true,
          study: {
            id: "pinch",
            projectId: "demo",
            surface: "main",
            title: "Pinch Select",
            question: "Does one-pinch select fire cleanly without drag drift?",
          },
          readiness: {
            goldClips: 0,
            validClips: 0,
            best: { grade: "A", mean: 99, name: "secret-run" },
          },
          counts: { VALID: 0, INCOMPLETE: 1, INVALID: 0 },
          win: { status: "exploratory", plain: "secret-run grade 99" },
          experiments: [{ id: "exp-1", summary: "secret-run" }],
          requests: [],
          loop: [
            { id: "capture", title: "Capture", state: "done" },
            { id: "gold", title: "Label Gold", state: "you", detail: "Label 1 raw clip blindly before viewing grades." },
            { id: "benchmark", title: "Benchmark", state: "next" },
          ],
          clips: [
            {
              id: "clip-raw-1",
              title: "Take 1",
              status: { status: "INCOMPLETE", goldBy: null },
            },
          ],
        });
      }
      return jsonResponse({}, 404);
    });

    const onOpenTrain = vi.fn();
    await act(async () => {
      root.render(
        <StudyPanel
          serviceUrl="http://127.0.0.1:8770"
          studyRef="demo/main/pinch"
          onSelectVideo={() => {}}
          onOpenTrain={onOpenTrain}
        />,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // 6-step loop + Blind Gold Pass active (must NOT leak "secret-run" or grade "99"!)
    expect(container.querySelector('[data-testid="study-loop-strip"]')).not.toBeNull();
    const expSummary = container.querySelector('[data-testid="study-experiments-summary"]')!;
    expect(expSummary.textContent).toContain("Blind gold pass active");
    expect(expSummary.textContent).not.toContain("secret-run");
    expect(expSummary.textContent).not.toContain("99");

    // Direct Label link on raw clip + Train on this Study button
    const labelLink = container.querySelector('a[href*="/api/datasets/clip-raw-1/label"]');
    expect(labelLink).not.toBeNull();
    const openTrainBtn = container.querySelector('[data-testid="study-open-train-btn"]') as HTMLButtonElement;
    await act(async () => {
      openTrainBtn.click();
    });
    expect(onOpenTrain).toHaveBeenCalledTimes(1);
  });
});
