// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpatialTrackerProvider } from "./provider";
import { SpatialTrackerStudio } from "./SpatialTrackerStudio";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function makeNoopCanvasCtx(): CanvasRenderingContext2D {
  return new Proxy(
    {
      canvas: { width: 640, height: 360 },
      measureText: () => ({ width: 24 }),
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      }),
    },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
        return () => {};
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

describe("Clean Home Launchpad, First-Class Train Tab & Gym Focus Playground Mode", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    if (typeof window.ResizeObserver === "undefined") {
      (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      (() => makeNoopCanvasCtx()) as unknown as typeof HTMLCanvasElement.prototype.getContext,
    );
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
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
  });

  it("lands on Home Launchpad by default with 8 DiscoverCardFigure toys, custom models strip, Focus Mode cycling, and clean URL reset", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/health")) {
        return jsonResponse({ ok: true, connected: true, engines: [] });
      }
      if (url.includes("/api/models")) {
        return jsonResponse({ ok: true, engines: [] });
      }
      if (url.includes("/api/trainer/models")) {
        return jsonResponse({
          ok: true,
          models: [
            {
              id: "custom-temporal:desk-magic:desk-snap-v1",
              name: "desk-snap-v1",
              kind: "custom-temporal",
              projectId: "desk-magic",
              featureProfile: "hand-v1",
            },
          ],
        });
      }
      if (url.includes("/api/projects")) {
        return jsonResponse({ ok: true, projects: [] });
      }
      return jsonResponse({}, 404);
    });

    await act(async () => {
      root.render(
        <SpatialTrackerProvider serviceUrl="http://127.0.0.1:8770">
          <SpatialTrackerStudio />
        </SpatialTrackerProvider>,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    // 1. Home Launchpad renders with zero 20-item left sidebar
    expect(container.querySelector('[data-testid="home-launchpad-view"]')).not.toBeNull();
    expect(container.querySelector("aside")).toBeNull();
    expect(container.querySelector('[data-testid="home-start-gym"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="home-start-train"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="home-start-sandbox"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="home-surprise-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="home-browse-all-btn"]')).not.toBeNull();
    // 8 Try Right Now cards + 1 standby hero preview reusing DiscoverCardFigure
    expect(container.querySelectorAll('[data-testid^="home-toy-"]').length).toBe(8);
    expect(container.querySelectorAll('[data-testid^="discover-figure-"]').length).toBe(9);

    // 2. Clicking a curated toy launches Gym in Focus Playground Mode (no 20-item sidebar!)
    const flowToy = container.querySelector(
      '[data-testid="home-toy-discover-flow-particles"]',
    ) as HTMLButtonElement;
    await act(async () => {
      flowToy.click();
    });
    expect(container.querySelector('[data-testid="gym-focus-bar"]')).not.toBeNull();
    expect(container.querySelector("aside")).toBeNull();
    // Standby overlay offers prominent 1-click Start Camera + Try Demo Clip
    expect(container.querySelector('[data-testid="stage-standby-start-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="stage-standby-demo-btn"]')).not.toBeNull();
    // URL synced cleanly by GymView without fighting Home
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("gym");

    // 3. Clicking "Next Toy" cycles cleanly to the next curated toy in Focus Mode
    const nextToyBtn = container.querySelector('[data-testid="gym-focus-next-toy-btn"]') as HTMLButtonElement;
    await act(async () => {
      nextToyBtn.click();
    });
    expect(container.querySelector('[data-testid="gym-focus-bar"]')).not.toBeNull();
    expect(new URLSearchParams(window.location.search).get("stack")).toBe("ar-tabletop");

    // 4. Clicking "Models & Tune" expands full Gym sidebar & Model Bar
    const expandBtn = container.querySelector(
      '[data-testid="gym-focus-expand-controls-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      expandBtn.click();
    });
    expect(container.querySelector('[data-testid="gym-focus-bar"]')).toBeNull();
    expect(container.querySelector("aside")).not.toBeNull();

    // 5. Clicking Spatial Tracker brand returns to Home and clears stale Gym URL params
    const brandHomeBtn = container.querySelector(
      '[data-testid="studio-brand-home-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      brandHomeBtn.click();
    });
    expect(container.querySelector('[data-testid="home-launchpad-view"]')).not.toBeNull();
    expect(new URLSearchParams(window.location.search).get("stack")).toBeNull();
    expect(new URLSearchParams(window.location.search).get("tab")).toBeNull();

    // Wait a tick for Your Studio custom model chip, click Test Live -> opens Sandbox with Active Custom Gestures sidecar!
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const customChip = container.querySelector(
      '[data-testid="home-custom-model-custom-temporal:desk-magic:desk-snap-v1"]',
    ) as HTMLButtonElement | null;
    expect(customChip).not.toBeNull();
    await act(async () => {
      customChip!.click();
    });
    expect(container.querySelector('[data-testid="sandbox-temporal-sidecars"]')).not.toBeNull();
    expect(container.textContent).toContain("desk-snap-v1");
  });

  it("opens the dedicated first-class Train tab from ?tab=train and from Home Start Here card", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({ ok: true, studies: [], models: [], jobs: [], engines: [] }));
    window.history.replaceState(null, "", "/?tab=train");

    await act(async () => {
      root.render(
        <SpatialTrackerProvider serviceUrl={null}>
          <SpatialTrackerStudio />
        </SpatialTrackerProvider>,
      );
    });
    const trainDeadline = Date.now() + 2500;
    while (Date.now() < trainDeadline && !container.querySelector('[data-testid="train-workbench-view"]')) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });
    }

    expect(container.querySelector('[data-testid="train-workbench-view"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="train-studio-panel"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="train-study-select"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="train-open-studies-btn"]')).not.toBeNull();
    // With 0 studies, defaults cleanly to Teach an Object (Gear 2)
    expect(container.querySelector('[data-testid="start-fewshot-train-btn"]')).not.toBeNull();
  });

  it("bypasses Home automatically for PR #79 Gym deep links (?stack=sky-navigation and ?discover=1)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({}, 503));
    window.history.replaceState(null, "", "/?stack=sky-navigation");

    await act(async () => {
      root.render(
        <SpatialTrackerProvider serviceUrl={null}>
          <SpatialTrackerStudio />
        </SpatialTrackerProvider>,
      );
    });

    expect(container.querySelector('[data-testid="home-launchpad-view"]')).toBeNull();
    expect(container.textContent).toContain("Compare Stack");
    expect(container.querySelector('[data-testid="gym-stack-copy-link-btn"]')).not.toBeNull();
  });
});
