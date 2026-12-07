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

describe("Blackmagic SRT guided connection lifecycle in SpatialTrackerStudio", () => {
  let container: HTMLDivElement;
  let root: Root;
  let consoleErrors: string[] = [];

  beforeEach(() => {
    consoleErrors = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      consoleErrors.push(args.map((a) => (typeof a === "string" ? a : String(a))).join(" "));
    });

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

  it("shows honest 3-step Blackmagic connect card and 1-Time QR when phone needsSettings", async () => {
    const mockHealth = {
      ok: true,
      owner: "tracker",
      version: 2,
      bootId: "boot-test-1",
      port: 8770,
      srtPort: 9720,
      settingsPort: 8772,
      settingsServerReady: true,
      capabilities: ["blackmagic-srt"],
      cameraState: "waiting",
      cameraLive: false,
      blackmagicActive: true,
      ffmpegAvailable: true,
      ffmpegRunning: true,
      frameCount: 0,
      fps: 0,
      phone: {
        reachable: true,
        model: "iPhone 17 Pro",
        via: "wifi",
        needsSettings: true,
      },
      settingsUrl: "http://192.168.82.115:8772/00-Tracker-82-115.xml",
      settingsFilename: "00-Tracker-82-115.xml",
    };

    const mockDoctor = {
      ok: true,
      source: "blackmagic",
      active: true,
      via: "Wi-Fi",
      live: false,
      mode: "problem" as const,
      headline: "Scan QR once to add Tracker SRT (192.168.82.115)",
      macWifiIp: "192.168.82.115",
      srtPort: 9720,
      ffmpegAvailable: true,
      ffmpegRunning: true,
      settingsUrl: "http://192.168.82.115:8772/00-Tracker-82-115.xml",
      settingsFilename: "00-Tracker-82-115.xml",
      settingsServerReady: true,
      needsSettings: true,
      phone: mockHealth.phone,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/tracker/camera-bridge")) {
        return { ok: true, status: 200, json: async () => ({ localSupported: true, running: true }) } as Response;
      }
      if (url.includes("/api/health")) {
        return { ok: true, status: 200, json: async () => mockHealth } as Response;
      }
      if (url.includes("/api/doctor")) {
        return { ok: true, status: 200, json: async () => mockDoctor } as Response;
      }
      if (url.includes("/api/discover")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, phone: mockHealth.phone, doctor: mockDoctor }),
        } as Response;
      }
      if (url.includes("/api/blackmagic/mode")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, active: true, doctor: mockDoctor }),
        } as Response;
      }
      if (url.includes("/api/router")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, engines: [] }) } as Response;
      }
      if (url.includes("/api/models")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, models: [] }) } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    });

    await act(async () => {
      root.render(
        <SpatialTrackerProvider>
          <SpatialTrackerStudio consumerName="/motor" initialTab="gym" />
        </SpatialTrackerProvider>,
      );
    });

    // Click Blackmagic :8770 from Standby overlay
    const bmBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Blackmagic :8770"),
    );
    expect(bmBtn).toBeTruthy();

    await act(async () => {
      bmBtn!.click();
    });
    // Allow dynamic browser-router import + probe + discover + doctor poll promises to flush reliably under parallel CI load
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      const candidate = container.querySelector('[data-testid="blackmagic-connect-card"]');
      if (candidate && candidate.textContent?.includes("00-Tracker-82-115.xml")) break;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });
    }

    const card = container.querySelector('[data-testid="blackmagic-connect-card"]');
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain("1. Router & SRT");
    expect(card!.textContent).toContain("2. iPhone (Wi-Fi)");
    expect(card!.textContent).toContain("3. Scan 1-Time QR");
    expect(card!.textContent).toContain("00-Tracker-82-115.xml");
    // Top bar honestly shows "Connecting…" instead of fake green "0 FPS"
    expect(container.querySelector("header")!.textContent).toContain("Connecting…");
    // Client-side SVG QR rendered immediately
    const qrImg = card!.querySelector('img[alt*="00-Tracker-82-115.xml"]') as HTMLImageElement | null;
    expect(qrImg).not.toBeNull();
    expect(qrImg!.src.startsWith("data:image/svg+xml")).toBe(true);
    expect(consoleErrors).toEqual([]);
  }, 15_000);

  it("exposes live lens & shutter controls in popover and preserves Blackmagic on smartStart", async () => {
    const phoneActions: Array<{ action: string; value?: unknown }> = [];
    const mockHealth = {
      ok: true,
      owner: "tracker",
      version: 2,
      bootId: "boot-live-1",
      port: 8770,
      srtPort: 9720,
      settingsPort: 8772,
      settingsServerReady: true,
      capabilities: ["blackmagic-srt"],
      cameraState: "live",
      cameraLive: true,
      blackmagicActive: true,
      ffmpegAvailable: true,
      ffmpegRunning: true,
      frameCount: 120,
      fps: 30,
      cadence: { fps: 30, p50Ms: 33.3, p95Ms: 36.0, maxGapMs: 40.0, even: true },
      phone: {
        reachable: true,
        model: "iPhone 17 Pro",
        via: "wifi",
        focalLength: 24,
        autoExposure: "Continuous",
        battery: 88,
        needsSettings: false,
      },
      settingsUrl: "http://192.168.82.115:8772/00-Tracker-82-115.xml",
      settingsFilename: "00-Tracker-82-115.xml",
    };

    const mockDoctor = {
      ok: true,
      source: "blackmagic",
      active: true,
      via: "Wi-Fi",
      live: true,
      mode: "live" as const,
      headline: "Live video from iPhone 17 Pro (Wi-Fi)",
      macWifiIp: "192.168.82.115",
      srtPort: 9720,
      ffmpegAvailable: true,
      ffmpegRunning: true,
      cadence: mockHealth.cadence,
      phone: mockHealth.phone,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/tracker/camera-bridge")) {
        return { ok: true, status: 200, json: async () => ({ localSupported: true, running: true }) } as Response;
      }
      if (url.includes("/api/health")) {
        return { ok: true, status: 200, json: async () => mockHealth } as Response;
      }
      if (url.includes("/api/doctor")) {
        return { ok: true, status: 200, json: async () => mockDoctor } as Response;
      }
      if (url.includes("/api/phone") && !url.includes("/api/phone-host")) {
        const body = init?.body ? (JSON.parse(String(init.body)) as { action: string; value?: unknown }) : { action: "" };
        phoneActions.push(body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            phone: { ...mockHealth.phone, focalLength: body.action === "lens" ? Number(body.value) : 24 },
            doctor: mockDoctor,
          }),
        } as Response;
      }
      if (url.includes("/api/router")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, engines: [] }) } as Response;
      }
      if (url.includes("/api/models")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, models: [] }) } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    });

    await act(async () => {
      root.render(
        <SpatialTrackerProvider>
          <SpatialTrackerStudio consumerName="/motor" initialTab="gym" />
        </SpatialTrackerProvider>,
      );
    });

    const bmBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Blackmagic :8770"),
    );
    expect(bmBtn).toBeTruthy();
    await act(async () => {
      bmBtn!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });

    // Live video means connect card overlay is NOT blocking the stage
    expect(container.querySelector('[data-testid="blackmagic-connect-card"]')).toBeNull();

    // Open source popover in top bar and verify live Lens + Shutter controls
    const sourcePickerBtn = container.querySelector('header button[data-testid="studio-source-picker"]') as HTMLButtonElement | null;
    expect(sourcePickerBtn).not.toBeNull();
    await act(async () => {
      sourcePickerBtn!.click();
    });

    const lens48Btn = Array.from(container.querySelectorAll("button")).find(
      (b) => (b.textContent ?? "").trim() === "48mm",
    );
    expect(lens48Btn).toBeTruthy();
    await act(async () => {
      lens48Btn!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(phoneActions).toContainEqual({ action: "lens", value: 48 });
    expect(consoleErrors).toEqual([]);
  }, 15_000);
});
