// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpatialTrackerProvider } from "./provider";
import { SpatialTrackerStudio } from "./SpatialTrackerStudio";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

describe("Discoverable TouchDesigner & Roboflow Playground UX", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({}),
    } as Response);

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
    vi.restoreAllMocks();
  });

  it("surfaces GPU shaders, 60Hz Scope/OSC, and quick-jump toys directly in Gym & Discover", async () => {
    await act(async () => {
      root.render(
        <SpatialTrackerProvider>
          <SpatialTrackerStudio initialTab="gym" />
        </SpatialTrackerProvider>,
      );
    });

    // 1. Standby hero stage immediately offers quick-jump playground pills
    const quickDiscover = container.querySelector('[data-testid="stage-quick-discover"]') as HTMLButtonElement | null;
    expect(quickDiscover).not.toBeNull();
    expect(container.querySelector('[data-testid="stage-quick-flow-gpu"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="stage-quick-zones"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="stage-quick-scope"]')).not.toBeNull();

    // 2. Open Discover via quick pill -> animated figures, New vs Core dividers, New filter & category filters
    await act(async () => {
      quickDiscover!.click();
    });
    expect(container.textContent).toContain("GPU Shaders & Live Signals");
    expect(container.textContent).toContain("Training, Zones & Object Teaching");
    expect(container.textContent).toContain("Core Perception Categories");
    expect(container.textContent).toContain("Flow Particle Field");
    expect(container.textContent).toContain("3D Depth Relief & .PLY");
    expect(container.textContent).toContain("60Hz Oscilloscope & OSC");
    expect(container.querySelector('[data-testid="discover-surprise-btn"]')).not.toBeNull();
    // Every Discover card renders a dedicated animated SVG micro-figure
    expect(container.querySelectorAll('[data-testid^="discover-figure-"]').length).toBe(24);

    // Filter to "New (8)" -> shows both new groups (GPU & Training/Zones) and hides core perception groups
    const newFilter = container.querySelector('[data-testid="discover-filter-new"]') as HTMLButtonElement;
    await act(async () => {
      newFilter.click();
    });
    expect(container.querySelectorAll('[data-testid^="discover-figure-"]').length).toBe(8);
    expect(container.textContent).toContain("Flow Particle Field");
    expect(container.textContent).toContain("Train Your Own AI Model");
    expect(container.textContent).not.toContain("Hands-Free Control");

    // Filter to GPU & OSC only
    const gpuFilter = container.querySelector('[data-testid="discover-filter-gpu-live-signals"]') as HTMLButtonElement;
    await act(async () => {
      gpuFilter.click();
    });
    expect(container.querySelectorAll('[data-testid^="discover-figure-"]').length).toBe(4);
    expect(container.textContent).toContain("Flow Particle Field");
    expect(container.textContent).not.toContain("Train Your Own AI Model");

    // Clicking "60Hz Oscilloscope & OSC" opens the live CHOP Scope dock directly!
    const oscCard = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("60Hz Oscilloscope & OSC"),
    )!;
    await act(async () => {
      oscCard.click();
    });
    expect(container.querySelector('[data-testid="signal-oscilloscope-panel"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="scope-pack-hand"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="scope-pack-depth-motion"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="scope-pack-zones-custom"]')).not.toBeNull();

    // Direct Scope / OSC button exists in Gym top bar
    expect(container.querySelector('[data-testid="gym-scope-osc-btn"]')).not.toBeNull();
  });

  it("surfaces 1-click Teach Object, Scope/OSC drawer, and instant Zone drop stamps directly in Sandbox", async () => {
    await act(async () => {
      root.render(
        <SpatialTrackerProvider>
          <SpatialTrackerStudio initialTab="sandbox" />
        </SpatialTrackerProvider>,
      );
    });

    // Direct Teach Object button in Sandbox toolbar opens freeze-frame Teach overlay in 1 click
    const teachBtn = container.querySelector('[data-testid="sandbox-bar-teach-btn"]') as HTMLButtonElement | null;
    expect(teachBtn).not.toBeNull();
    await act(async () => {
      teachBtn!.click();
    });
    expect(container.querySelector('[data-testid="exemplar-teach-overlay"]')).not.toBeNull();

    // Direct Scope / OSC button opens the 60Hz CHOP Oscilloscope drawer right in Sandbox
    const scopeBtn = container.querySelector('[data-testid="sandbox-bar-scope-btn"]') as HTMLButtonElement | null;
    expect(scopeBtn).not.toBeNull();
    await act(async () => {
      scopeBtn!.click();
    });
    expect(container.querySelector('[data-testid="signal-oscilloscope-panel"]')).not.toBeNull();

    // Zones -> 1-click "+ Tripwire" drop stamp creates a live counting tripwire immediately
    const zonesBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => (b.textContent ?? "").trim() === "Zones",
    )!;
    await act(async () => {
      zonesBtn.click();
    });
    const dropTripwire = container.querySelector('[data-testid="zone-instant-tripwire-btn"]') as HTMLButtonElement | null;
    expect(dropTripwire).not.toBeNull();
    await act(async () => {
      dropTripwire!.click();
    });
    expect(container.textContent).toContain("Center Tripwire");
  });
});
