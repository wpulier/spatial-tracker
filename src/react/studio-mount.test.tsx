// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpatialTrackerProvider } from "./provider";
import { SpatialTrackerStudio } from "./SpatialTrackerStudio";

// Tell React 19 test runtime that act() is supported in this environment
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

describe("SpatialTrackerStudio full React 19 mount & zero-console-error smoke test", () => {
  let container: HTMLDivElement;
  let root: Root;
  let consoleErrors: string[] = [];

  beforeEach(() => {
    consoleErrors = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      consoleErrors.push(args.map((a) => (typeof a === "string" ? a : String(a))).join(" "));
    });

    // Stub network probes cleanly so the Studio mounts hermetically in CI without :8770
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

  async function clickButton(
    matcher: (text: string, btn: HTMLButtonElement) => boolean,
    scope: ParentNode = container,
  ): Promise<HTMLButtonElement> {
    const buttons = Array.from(scope.querySelectorAll("button"));
    const target = buttons.find((b) => matcher((b.textContent ?? "").trim(), b));
    if (!target) {
      throw new Error(
        `Button not found. Available: ${buttons.map((b) => JSON.stringify((b.textContent ?? "").trim())).slice(0, 20).join(", ")}`,
      );
    }
    await act(async () => {
      target.click();
    });
    return target;
  }

  it("mounts all 4 tabs, Solo/Stacks Gym, Sandbox handoffs, Compare, Defaults, and Hardware Modal with ZERO console errors", async () => {
    await act(async () => {
      root.render(
        <SpatialTrackerProvider>
          <SpatialTrackerStudio consumerName="/motor" />
        </SpatialTrackerProvider>,
      );
    });

    // 1. Gym Solo categories + ActiveGesturePill + GestureFlipStrip + Diagnostics + Stacks
    expect(container.textContent).toContain("Spatial Tracker");
    expect(container.querySelector('[data-testid="active-gesture-pill"]')).not.toBeNull();
    const aside = container.querySelector("aside")!;
    await clickButton((t) => t.startsWith("Depth"), aside);
    expect(container.querySelector('[data-testid="active-gesture-pill"]')).not.toBeNull();
    await clickButton((t) => t.startsWith("Face & Gaze"), aside);
    await clickButton((t) => t === "Try Head Tilt" || t === "Try Eye Gaze", container);
    await clickButton((t) => t.startsWith("Hands"), aside);
    await clickButton((t) => t === "X-Ray", container);
    expect(container.querySelector('[data-testid="gym-workbench-dock"]')).not.toBeNull();
    await clickButton((t) => t === "Tune", container.querySelector('[data-testid="gym-workbench-dock"]')!);
    await clickButton((t) => t === "Grade", container.querySelector('[data-testid="gym-workbench-dock"]')!);
    await clickButton((t) => t === "Stacks", container.querySelector("aside")!);
    expect(container.querySelector('[data-testid="active-gesture-pill"]')).not.toBeNull();
    await clickButton((t) => t.includes("·Aim") || t.includes("· Aim") || t.includes("Aim"), container);
    await clickButton((t) => t === "Edit Gestures", container);
    expect(container.textContent).toContain("Control Presets");
    await clickButton((_t, b) => b.getAttribute("aria-label") === "Close Gestures drawer", container);
    await clickButton((t) => t.includes("Depth Brush"), container.querySelector("aside")!);
    await clickButton((t) => t.includes("Projector Full-Body Avatar"), container.querySelector("aside")!);
    expect(container.querySelector('[data-testid="avatar-mirror-3d-stage"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="active-gesture-pill"]')).not.toBeNull();
    await clickButton((t) => t.includes("Luminous Sun Orb"), container.querySelector("aside")!);

    // 2. Sandbox -> ActiveGesturePill visible -> Solo -> Test Stack in Gym (verifies Custom Sandbox Stack opens!)
    const nav = container.querySelector("header nav")!;
    await clickButton((t) => t === "Sandbox", nav);
    expect(container.textContent).toContain("Category Stacker");
    expect(container.querySelector('[data-testid="active-gesture-pill"]')).not.toBeNull();
    await clickButton((t) => t === "Solo", container.querySelector("aside")!);
    await clickButton((t) => t.includes("Test Stack in Gym"), container);
    expect(container.textContent).toContain("Custom Sandbox Stack");

    // 3. Sandbox -> All Off -> Compare (verifies live Sandbox Stack compare + editable stacked contenders!)
    await clickButton((t) => t === "Sandbox", nav);
    await clickButton((t) => t.includes("All Off"), container);
    await clickButton((t) => t === "Compare", container.querySelector("main")!);
    expect(container.textContent).toContain("Current Sandbox Stack");
    expect(container.querySelectorAll('select[aria-label^="Contender A"]').length).toBeGreaterThan(0);
    await clickButton((t) => t.includes("Solo Category"), container);
    await clickButton((t) => t.includes("Stacked Situation"), container);

    // 4. Defaults Hub -> Global Category Defaults + Edit a stack preset -> Backing Models editable inline
    await clickButton((t) => t === "Defaults", nav);
    expect(container.textContent).toContain("Category Defaults");
    expect(container.querySelector('[data-testid="active-gesture-pill"]')).not.toBeNull();
    expect(container.textContent).toContain("Test Gestures Live");
    await clickButton((t) => t === "Edit", container);
    expect(container.textContent).toContain("Editing Stack Preset");
    expect(container.textContent).toContain("Gestures & Backing Models");
    expect(container.querySelectorAll('select[aria-label^="Backing "]').length).toBeGreaterThan(0);

    // 4b. Powering Tab -> Independent Powered Projects Hub mounts cleanly with zero errors
    await clickButton((t) => t.startsWith("Powering"), nav);
    expect(container.textContent).toContain("No Projects Connected");
    expect(container.textContent).toContain("Connect a Project");

    // 5. Return to Gym -> switch to Solo -> open Serving Tune drawer -> switch Zoom Curve & Serving preset -> close
    await clickButton((t) => t === "Gym", nav);
    await clickButton((t) => t === "Solo", container.querySelector("aside")!);
    await clickButton((t) => t === "Tune", container);
    expect(container.textContent).toContain("Model Serving");
    expect(container.textContent).toContain("Two-Hand Progressive Zoom");
    await clickButton((t) => t.startsWith("Speed"), container);
    await clickButton((t) => t.startsWith("Ultra Zoom"), container);
    await clickButton((_t, b) => b.getAttribute("aria-label") === "Close Live Workbench", container);

    // 6. Open Models & Hardware modal -> switch all 3 modal tabs
    await clickButton((t) => t === "Add", container);
    expect(container.textContent).toContain("Models & Local Hardware");
    await clickButton((t) => t.includes("Local Weights"), container);
    await clickButton((t) => t.includes("Router :8770"), container);

    // Zero React errors (including setState-in-render, missing keys, invalid nesting, or uncaught errors!)
    expect(consoleErrors).toEqual([]);
  }, 15_000);
});
