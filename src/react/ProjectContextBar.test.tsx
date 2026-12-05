// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { manifestFromDefaults } from "../core/project-defaults";
import { manifestToProjectRecord } from "../core/projects-store";
import { CameraSourceController } from "../runtime/controllers/camera-source-controller";
import { ProjectContextBar } from "./ProjectContextBar";
import { SpatialTrackerProvider } from "./provider";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ProjectContextBar Studio UX (Vault clips, Hub↔Web parity & 409-safe Save to Repo)", () => {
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

  it("queries /api/studies?projectId=<id>, opens Hub↔Web parity popover, and resolves 409 repo conflicts", async () => {
    const consoleErrors: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((...args) => {
      consoleErrors.push(args);
    });
    const requestedUrls: string[] = [];
    const writeRequests: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
    let reloadCalls = 0;

    const projectRecord = manifestToProjectRecord(
      manifestFromDefaults(
        {
          schemaVersion: "1.0",
          id: "demo-app-defaults",
          projectId: "demo-app",
          categories: ["hands", "motion"],
          modelOverrides: {
            hands: "backend:apple-vision-hands",
            motion: "backend:raft-optical-flow",
          },
          productionModels: {
            hands: "browser:mediapipe-hands",
          },
        },
        {
          name: "Demo App",
          description: "Test consumer app",
          repoPath: "/tmp/demo-app",
          defaultsPath: "src/tracker-project.defaults.json",
        },
      ),
      null,
      1000,
    );

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);

      if (url.includes("/api/health")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            owner: "tracker",
            version: 3,
            port: 8770,
            srtPort: 9720,
            settingsPort: 8772,
            capabilities: ["perception-router"],
            cameraState: "waiting",
            cameraLive: false,
            frameCount: 0,
            fps: 0,
          }),
        } as Response;
      }
      if (url.includes("/api/projects/demo-app/write-defaults")) {
        const hdrs: Record<string, string> = {};
        if (init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)) {
          for (const [k, v] of Object.entries(init.headers)) {
            hdrs[k.toLowerCase()] = String(v);
          }
        }
        const parsedBody =
          typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        writeRequests.push({ headers: hdrs, body: parsedBody });
        if (!parsedBody.force) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              ok: false,
              conflict: true,
              error: "Defaults file on disk changed since last sync",
              diskBundledHash: "fnv1a-99999999",
              diskDefaults: { projectId: "demo-app" },
            }),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            bundledHash: "fnv1a-11111111",
            projects: [projectRecord],
          }),
        } as Response;
      }
      if (url.includes("/api/projects/demo-app/reload-defaults")) {
        reloadCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            bundledHash: "fnv1a-99999999",
            projects: [projectRecord],
          }),
        } as Response;
      }
      if (url.includes("/api/projects/demo-app/readout")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            projectId: "demo-app",
            readout: { id: "demo-app", state: "running", verdict: "GREEN", reason: "ok" },
          }),
        } as Response;
      }
      if (url.includes("/api/projects")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, projects: [projectRecord] }),
        } as Response;
      }
      if (url.includes("/api/studies")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            studies: [
              {
                id: "pinch",
                projectId: "demo-app",
                surface: "main",
                title: "Pinch accuracy",
                question: "Does pinch hold steady?",
                counts: { VALID: 1, INCOMPLETE: 0, INVALID: 0 },
                clipCount: 1,
                openRequests: [],
                experimentCount: 0,
                labelKinds: ["pinch"],
                clips: [
                  {
                    id: "clip-001",
                    title: "Steady pinch take 1",
                    status: "VALID",
                    chip: "GOLD",
                    asRecordedGrade: "A",
                  },
                ],
              },
            ],
          }),
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    });

    await act(async () => {
      root.render(
        <SpatialTrackerProvider serviceUrl="http://127.0.0.1:8770">
          <ProjectContextBar project={projectRecord} onExitContext={() => {}} />
        </SpatialTrackerProvider>,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    // 1. Strictly uses ?projectId= (never ?project=) on /api/studies
    const studiesReq = requestedUrls.find((u) => u.includes("/api/studies"));
    expect(studiesReq).toContain("projectId=demo-app");
    expect(studiesReq).not.toContain("?project=");

    // 2. Populates Vault clip dropdown and displays Hub-only parity warning (motion has no browser engine)
    expect(container.textContent).toContain("Steady pinch take 1");
    const parityPill = container.querySelector('[data-testid="project-parity-pill"]') as HTMLButtonElement | null;
    expect(parityPill).not.toBeNull();
    expect(parityPill?.textContent).toContain("1 Hub-Only");

    // Open parity popover
    await act(async () => {
      parityPill!.click();
    });
    expect(container.textContent).toContain("Local Hub ↔ Standalone Web Parity");

    // 3. Clicking Save to Repo sends X-SpatialTracker: control and shows inline 409 Conflict banner
    const saveBtn = container.querySelector('[data-testid="save-project-repo-btn"]') as HTMLButtonElement | null;
    expect(saveBtn).not.toBeNull();
    expect(saveBtn?.disabled).toBe(false);
    await act(async () => {
      saveBtn!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(writeRequests).toHaveLength(1);
    expect(writeRequests[0].headers["x-spatialtracker"]).toBe("control");
    const conflictBanner = container.querySelector('[data-testid="project-sync-conflict"]');
    expect(conflictBanner).not.toBeNull();
    expect(conflictBanner?.textContent).toContain("Reload from Disk");
    expect(conflictBanner?.textContent).toContain("Overwrite Disk");

    // Click Reload from Disk to resolve cleanly
    const reloadBtn = Array.from(conflictBanner!.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Reload from Disk"),
    );
    expect(reloadBtn).toBeTruthy();
    await act(async () => {
      reloadBtn!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(reloadCalls).toBe(1);
    expect(container.querySelector('[data-testid="project-sync-conflict"]')).toBeNull();
    expect(consoleErrors).toEqual([]);
  });

  it("loads un-forged raw.webm Vault clips via GET /api/datasets/<id> without HEAD probes", async () => {
    const methodsSeen: Array<{ method: string; url: string }> = [];
    const loadVaultSpy = vi
      .spyOn(CameraSourceController.prototype, "loadVaultClip")
      .mockResolvedValue();

    const projectRecord = manifestToProjectRecord(
      manifestFromDefaults(
        {
          schemaVersion: "1.0",
          id: "raw-clip-app",
          projectId: "raw-clip-app",
          categories: ["hands"],
        },
        { name: "Raw Clip App", description: "Tests raw.webm fallback" },
      ),
      null,
      1000,
    );

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      methodsSeen.push({ method, url });

      if (url.includes("/api/health")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            owner: "tracker",
            version: 3,
            port: 8770,
            srtPort: 9720,
            settingsPort: 8772,
            capabilities: ["perception-router"],
            cameraState: "waiting",
            cameraLive: false,
            frameCount: 0,
            fps: 0,
          }),
        } as Response;
      }
      if (url.includes("/api/studies")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            studies: [
              {
                id: "pinch",
                projectId: "raw-clip-app",
                surface: "main",
                title: "Pinch",
                question: "Raw clip test",
                counts: { VALID: 0, INCOMPLETE: 1, INVALID: 0 },
                clipCount: 1,
                openRequests: [],
                experimentCount: 0,
                labelKinds: ["pinch"],
                clips: [
                  {
                    id: "clip-raw-only",
                    title: "Fresh WebM Take",
                    status: "INCOMPLETE",
                    chip: "RAW",
                    asRecordedGrade: null,
                  },
                ],
              },
            ],
          }),
        } as Response;
      }
      if (url.endsWith("/api/datasets/clip-raw-only")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            summary: {
              id: "clip-raw-only",
              media: {
                rawFile: "raw.webm",
                playbackFile: "raw.webm",
                overlayRawFile: null,
                overlayPlaybackFile: null,
              },
              hasLiveTrace: false,
            },
          }),
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    });

    await act(async () => {
      root.render(
        <SpatialTrackerProvider serviceUrl="http://127.0.0.1:8770">
          <ProjectContextBar project={projectRecord} onExitContext={() => {}} />
        </SpatialTrackerProvider>,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    const select = container.querySelector('select[aria-label="Loop project study clip"]') as HTMLSelectElement | null;
    expect(select).not.toBeNull();

    const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    await act(async () => {
      setValue?.call(select, "clip-raw-only");
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Zero HEAD requests (server.py returns 501 for HEAD)
    expect(methodsSeen.some((r) => r.method === "HEAD")).toBe(false);
    expect(methodsSeen.some((r) => r.method === "GET" && r.url.endsWith("/api/datasets/clip-raw-only"))).toBe(true);
    expect(loadVaultSpy).toHaveBeenCalledTimes(1);
    expect(loadVaultSpy).toHaveBeenCalledWith({
      clipId: "clip-raw-only",
      videoUrl: "http://127.0.0.1:8770/api/datasets/clip-raw-only/files/raw.webm",
      title: "Pinch · Fresh WebM Take",
      traceUrl: null,
      loop: true,
      autoPlay: true,
    });
  });

  it("drops stale Vault clip loads when the user rapidly switches from Clip A to Clip B", async () => {
    const loadVaultSpy = vi
      .spyOn(CameraSourceController.prototype, "loadVaultClip")
      .mockResolvedValue();

    let resolveClipA!: (resp: Response) => void;
    const clipADeferred = new Promise<Response>((resolve) => {
      resolveClipA = resolve;
    });

    const projectRecord = manifestToProjectRecord(
      manifestFromDefaults(
        {
          schemaVersion: "1.0",
          id: "race-app",
          projectId: "race-app",
          categories: ["hands"],
        },
        { name: "Race App", description: "Tests stale clip race guard" },
      ),
      null,
      1000,
    );

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/health")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            owner: "tracker",
            version: 3,
            port: 8770,
            srtPort: 9720,
            settingsPort: 8772,
            capabilities: ["perception-router"],
            cameraState: "waiting",
            cameraLive: false,
            frameCount: 0,
            fps: 0,
          }),
        } as Response;
      }
      if (url.includes("/api/studies")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            studies: [
              {
                id: "pinch",
                projectId: "race-app",
                surface: "main",
                title: "Pinch",
                question: "Race test",
                counts: { VALID: 2, INCOMPLETE: 0, INVALID: 0 },
                clipCount: 2,
                openRequests: [],
                experimentCount: 0,
                labelKinds: ["pinch"],
                clips: [
                  { id: "clip-a", title: "Take A", status: "VALID", chip: "GOLD", asRecordedGrade: "A" },
                  { id: "clip-b", title: "Take B", status: "VALID", chip: "GOLD", asRecordedGrade: "A" },
                ],
              },
            ],
          }),
        } as Response;
      }
      if (url.endsWith("/api/datasets/clip-a")) {
        return clipADeferred;
      }
      if (url.endsWith("/api/datasets/clip-b")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            summary: {
              id: "clip-b",
              media: { playbackFile: "playback.mp4", rawFile: "raw.webm" },
              hasLiveTrace: true,
            },
          }),
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    });

    await act(async () => {
      root.render(
        <SpatialTrackerProvider serviceUrl="http://127.0.0.1:8770">
          <ProjectContextBar project={projectRecord} onExitContext={() => {}} />
        </SpatialTrackerProvider>,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    const select = container.querySelector('select[aria-label="Loop project study clip"]') as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;

    // 1. Select Clip A (slow) then immediately switch to Clip B (fast)
    await act(async () => {
      setValue?.call(select, "clip-a");
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      setValue?.call(select, "clip-b");
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // 2. Now resolve Clip A's stale request AFTER Clip B already loaded
    await act(async () => {
      resolveClipA({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          summary: {
            id: "clip-a",
            media: { playbackFile: "raw.webm", rawFile: "raw.webm" },
            hasLiveTrace: true,
          },
        }),
      } as Response);
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(loadVaultSpy).toHaveBeenCalledTimes(1);
    expect(loadVaultSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        clipId: "clip-b",
        videoUrl: "http://127.0.0.1:8770/api/datasets/clip-b/files/playback.mp4",
      }),
    );
    expect(select?.getAttribute("aria-busy")).toBe("false");
  });
});
