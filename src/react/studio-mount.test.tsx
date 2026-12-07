// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getGymRecordTarget } from "../core/gym-study";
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

    // 0. Default Home Launchpad mounts cleanly with zero 20-item sidebar + Train tab is 1 click away
    expect(container.textContent).toContain("Spatial Tracker");
    expect(container.querySelector('[data-testid="home-launchpad-view"]')).not.toBeNull();
    expect(container.textContent).toContain("Play with your camera");
    expect(container.querySelectorAll('[data-testid^="discover-figure-"]').length).toBeGreaterThanOrEqual(8);

    const headerNav = container.querySelector("header nav")!;
    await clickButton((t) => t === "Train", headerNav);
    const trainDeadline = Date.now() + 2500;
    while (Date.now() < trainDeadline && !container.textContent?.includes("Teach & Train Custom AI")) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });
    }
    expect(container.textContent).toContain("Teach & Train Custom AI");

    // 1. Gym Solo categories + Discover gallery + Experiment pills + ActiveGesturePill + GestureFlipStrip + Stacks
    await clickButton((t) => t === "Gym", headerNav);
    expect(container.textContent).toContain("Tracks");
    expect(container.textContent).toContain("Experiment");
    expect(container.querySelector('[data-testid="active-gesture-pill"]')).not.toBeNull();
    const aside = container.querySelector("aside")!;

    // Discover gallery opens, launches Solo Pan & Zoom, and cleans up sticky bindings on sibling Chords & Signs
    await clickButton((t) => t.startsWith("Discover"), aside);
    expect(container.textContent).toContain("Discover what your camera can do");
    expect(container.textContent).toContain("Ready now");
    await clickButton((t) => t.includes("Pan, Rotate & 2H Zoom"), container);
    expect(container.textContent).toContain("Pinch Drag");
    await clickButton((t) => t.includes("Chords & Signs"), container);
    expect(container.textContent).not.toContain("Test controls");

    // Discover -> Grab & Throw Physics launches AR Tabletop stack directly
    await clickButton((t) => t.startsWith("Discover"), aside);
    await clickButton((t) => t.includes("Grab & Throw Physics"), container);
    expect(container.textContent).toContain("AR Tabletop");

    // Solo Depth + Face & Gaze opens DIRECTLY on Head Tilt & Wink (default, NOT raw Eye Gaze!)
    await clickButton((t) => t === "Solo", aside);
    await clickButton((t) => t.startsWith("Depth"), aside);
    await clickButton((t) => t.includes("Push-to-Click"), container);
    expect(container.querySelector('[data-testid="active-gesture-pill"]')).not.toBeNull();
    await clickButton((t) => t.startsWith("Face & Gaze"), aside);
    // Default pill #1 is Head Tilt & Wink immediately on entering Face & Gaze
    expect(container.textContent).toContain("Head Tilt");
    expect(container.textContent).toContain("Wink");
    // Opt-in pill #2 switches cleanly to Eye Gaze + Dwell
    await clickButton((t) => t === "Eye Gaze", container);
    expect(container.textContent).toContain("Eye Gaze");
    expect(container.textContent).toContain("Hold Still");
    await clickButton((t) => t.includes("52 Expressions"), container);
    expect(container.textContent).not.toContain("Test controls");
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

    // 2. Sandbox -> Horizontal 16:9 stage + real category groups + collapsible Spatial Recipe + Solo/Stack + Test Stack in Gym
    const nav = container.querySelector("header nav")!;
    await clickButton((t) => t === "Sandbox", nav);
    expect(container.textContent).toContain("Category Stacker");
    expect(container.querySelector('[data-testid="active-gesture-pill"]')).not.toBeNull();
    // Horizontal 16:9 desktop stage preserved
    expect(container.querySelector("main .aspect-video")).not.toBeNull();
    // All real built-in Sandbox category groups preserved verbatim
    const stackAside = container.querySelector("aside")!;
    for (const grpTitle of ["Human", "Scene & Depth", "Room & AI", "Bio & Signals", "Spatial Frontier"]) {
      expect(stackAside.textContent).toContain(grpTitle);
    }
    // Spatial Recipe drawer starts collapsed and expands on click
    const recipeToggle = container.querySelector('[data-testid="recipe-flow-toggle"]') as HTMLButtonElement | null;
    expect(recipeToggle).not.toBeNull();
    expect(recipeToggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-testid="toggle-zone-draw-btn"]')).toBeNull();
    await act(async () => {
      recipeToggle!.click();
    });
    expect(recipeToggle?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-testid="toggle-zone-draw-btn"]')).not.toBeNull();
    // Solo / Stack mode behavior across real categories
    await clickButton((t) => t === "Stack", stackAside);
    await clickButton((t) => t === "Depth", stackAside);
    await clickButton((t) => t === "Solo", stackAside);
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

    // 5. Return to Gym -> switch to Solo -> open Serving Tune drawer -> switch Zoom Curve & Serving preset -> verify monochrome Row-2 Reset/Make Default (zero blue box)
    await clickButton((t) => t === "Gym", nav);
    await clickButton((t) => t === "Solo", container.querySelector("aside")!);
    await clickButton((t) => t === "Tune", container);
    expect(container.textContent).toContain("Model Serving");
    expect(container.textContent).toContain("Two-Hand Progressive Zoom");
    await clickButton((t) => t.startsWith("Speed"), container);
    await clickButton((t) => t.startsWith("Ultra Zoom"), container);
    expect(container.textContent).toContain("Make Default");
    expect(container.innerHTML).not.toContain("bg-sky-500/[0.08]");
    await clickButton((t) => t === "Reset", container);
    expect(container.textContent).toContain("Saved default");
    await clickButton((_t, b) => b.getAttribute("aria-label") === "Close Live Workbench", container);

    // 6. Open Models & Hardware modal -> switch all 3 modal tabs
    await clickButton((t) => t === "Add", container);
    expect(container.textContent).toContain("Models & Local Hardware");
    await clickButton((t) => t.includes("Local Weights"), container);
    await clickButton((t) => t.includes("Router :8770"), container);

    // Zero React errors (including setState-in-render, missing keys, invalid nesting, or uncaught errors!)
    expect(consoleErrors).toEqual([]);
  }, 15_000);

  it("opens directly into a deep-linked Gym stack + pre-binds the linked study record target", async () => {
    window.history.replaceState(
      null,
      "",
      "/?service=http%3A%2F%2F127.0.0.1%3A8780&tab=gym&stack=sky-navigation&study=tracker%2Fgym%2Fselect-and-drag&request=r3",
    );
    await act(async () => {
      root.render(
        <SpatialTrackerProvider>
          <SpatialTrackerStudio consumerName="Test Host" />
        </SpatialTrackerProvider>,
      );
    });

    // Mounted straight into Stacks › Sky Navigation without needing manual clicks
    expect(container.textContent).toContain("Compare Stack");
    expect(container.querySelector('[data-testid="gym-stack-copy-link-btn"]')).not.toBeNull();
    // Study link pre-bound Rec Test to file directly into select-and-drag
    expect(getGymRecordTarget("stack:sky-navigation")).toBe("select-and-drag");
    // URL preserved service, study, request, and stack
    const sp = new URLSearchParams(window.location.search);
    expect(sp.get("stack")).toBe("sky-navigation");
    expect(sp.get("study")).toBe("tracker/gym/select-and-drag");
    expect(sp.get("request")).toBe("r3");
    expect(consoleErrors).toEqual([]);

    // Reset URL so other tests stay isolated
    window.history.replaceState(null, "", "/");
  }, 10_000);
});
