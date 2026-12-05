import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ViteDevServer } from "vite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { computeProjectDefaultsHash, type ProjectDefaultsFile } from "./core/project-defaults";
import {
  autoMirrorDefaultsVitePlugin,
  resolveContainedDefaultsPath,
  spatialTrackerVitePlugin,
} from "./vite";

type ConnectMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => void;

function invokeMiddleware(
  middleware: ConnectMiddleware,
  opts: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<{ statusCode: number; headers: Record<string, string>; body: string; calledNext: boolean }> {
  return new Promise((resolve) => {
    const req = new EventEmitter() as IncomingMessage;
    req.method = opts.method;
    req.url = opts.url;
    req.headers = {};
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      req.headers[k.toLowerCase()] = v;
    }

    const resHeaders: Record<string, string> = {};
    let ended = false;
    let bodyOut = "";
    const res = {
      statusCode: 200,
      setHeader(name: string, value: string | string[]) {
        resHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
      },
      end(chunk?: string | Buffer) {
        if (chunk !== undefined) {
          bodyOut += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
        }
        if (!ended) {
          ended = true;
          resolve({
            statusCode: res.statusCode,
            headers: resHeaders,
            body: bodyOut,
            calledNext: false,
          });
        }
      },
    } as unknown as ServerResponse;

    middleware(req, res, () => {
      if (!ended) {
        ended = true;
        resolve({
          statusCode: 200,
          headers: resHeaders,
          body: "",
          calledNext: true,
        });
      }
    });

    if (opts.body !== undefined) {
      req.emit("data", Buffer.from(opts.body, "utf8"));
    }
    req.emit("end");
  });
}

describe("spatialTrackerVitePlugin & dev-only autoMirrorDefaults middleware", () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "st-vite-mirror-")));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("enforces strict path and symlink containment in resolveContainedDefaultsPath()", async () => {
    expect(resolveContainedDefaultsPath(tmpRoot, "src/tracker-project.defaults.json")).toBe(
      path.resolve(tmpRoot, "src/tracker-project.defaults.json"),
    );
    expect(resolveContainedDefaultsPath(tmpRoot, "../escape.json")).toBeNull();
    expect(resolveContainedDefaultsPath(tmpRoot, "/etc/passwd.json")).toBeNull();
    expect(resolveContainedDefaultsPath(tmpRoot, "src/not-json.ts")).toBeNull();
    expect(resolveContainedDefaultsPath(tmpRoot, "")).toBeNull();

    // Symlink escape tests (mirroring Python Path.resolve() + relative_to() containment)
    const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "st-vite-outside-")));
    try {
      const outsideJson = path.join(outsideDir, "secret.json");
      fs.writeFileSync(outsideJson, '{"secret":true}\n', "utf8");
      const srcDir = path.join(tmpRoot, "src");
      fs.mkdirSync(srcDir, { recursive: true });

      // 1. Direct file symlink escaping rootDir
      const evilFileLink = path.join(srcDir, "evil-file.json");
      fs.symlinkSync(outsideJson, evilFileLink);
      expect(resolveContainedDefaultsPath(tmpRoot, "src/evil-file.json")).toBeNull();

      // 2. Directory symlink escaping rootDir with non-existent child JSON
      const evilDirLink = path.join(srcDir, "linked-dir");
      fs.symlinkSync(outsideDir, evilDirLink);
      expect(resolveContainedDefaultsPath(tmpRoot, "src/linked-dir/new.json")).toBeNull();

      // 3. Dangling symlink pointing outside rootDir
      const danglingLink = path.join(srcDir, "dangling.json");
      fs.symlinkSync(path.join(outsideDir, "does-not-exist.json"), danglingLink);
      expect(resolveContainedDefaultsPath(tmpRoot, "src/dangling.json")).toBeNull();

      // 4. In-repo symlink targeting a non-.json file is also blocked
      const inRepoTs = path.join(srcDir, "app.ts");
      fs.writeFileSync(inRepoTs, "export const x = 1;\n", "utf8");
      fs.symlinkSync(inRepoTs, path.join(srcDir, "mask.json"));
      expect(resolveContainedDefaultsPath(tmpRoot, "src/mask.json")).toBeNull();

      // 5. Middleware rejects symlink escape with HTTP 400 and leaves outside file untouched
      let mw: ConnectMiddleware | null = null;
      const plugin = autoMirrorDefaultsVitePlugin(tmpRoot, {
        projectId: "demo-app",
        defaultsPath: "src/evil-file.json",
      });
      (plugin.configureServer as (server: ViteDevServer) => void)({
        middlewares: {
          use(fn: ConnectMiddleware) {
            mw = fn;
          },
        },
      } as unknown as ViteDevServer);
      const escapeRes = await invokeMiddleware(mw!, {
        method: "POST",
        url: "/__spatial-tracker/sync-defaults",
        headers: { Origin: "http://127.0.0.1:8770", "X-SpatialTracker": "control" },
        body: JSON.stringify({
          defaults: { schemaVersion: "1.0", id: "demo", projectId: "demo-app" },
        }),
      });
      expect(escapeRes.statusCode).toBe(400);
      expect(fs.readFileSync(outsideJson, "utf8")).toBe('{"secret":true}\n');
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("attaches autoMirrorDefaults only with apply: 'serve' and guards Origin + CSRF + 409 conflicts", async () => {
    const plugins = spatialTrackerVitePlugin({
      rootDir: tmpRoot,
      stubOptionalPeers: false,
      autoMirrorDefaults: {
        projectId: "demo-app",
        defaultsPath: "src/tracker-project.defaults.json",
      },
    });
    const mirrorPlugin = plugins.find((p) => p.name === "spatial-tracker-auto-mirror-defaults");
    expect(mirrorPlugin).toBeDefined();
    expect(mirrorPlugin?.apply).toBe("serve");

    let mw: ConnectMiddleware | null = null;
    const standalonePlugin = autoMirrorDefaultsVitePlugin(tmpRoot, {
      projectId: "demo-app",
      defaultsPath: "src/tracker-project.defaults.json",
    });
    const configureServer = standalonePlugin.configureServer as (server: ViteDevServer) => void;
    configureServer({
      middlewares: {
        use(fn: ConnectMiddleware) {
          mw = fn;
        },
      },
    } as unknown as ViteDevServer);
    expect(mw).not.toBeNull();

    // Unmatched route passes through to next()
    const pass = await invokeMiddleware(mw!, { method: "GET", url: "/other" });
    expect(pass.calledNext).toBe(true);

    // Untrusted Origin is rejected with 403
    const evilOrigin = await invokeMiddleware(mw!, {
      method: "POST",
      url: "/__spatial-tracker/sync-defaults",
      headers: { Origin: "https://evil.example", "X-SpatialTracker": "control" },
      body: JSON.stringify({ projectId: "demo-app" }),
    });
    expect(evilOrigin.statusCode).toBe(403);

    // Loopback Origin missing X-SpatialTracker: control header is rejected with 403
    const missingHeader = await invokeMiddleware(mw!, {
      method: "POST",
      url: "/__spatial-tracker/sync-defaults",
      headers: { Origin: "http://127.0.0.1:8770" },
      body: JSON.stringify({ projectId: "demo-app" }),
    });
    expect(missingHeader.statusCode).toBe(403);

    // ProjectId mismatch returns 400
    const mismatch = await invokeMiddleware(mw!, {
      method: "POST",
      url: "/__spatial-tracker/sync-defaults",
      headers: { Origin: "http://127.0.0.1:8770", "X-SpatialTracker": "control" },
      body: JSON.stringify({
        defaults: { schemaVersion: "1.0", id: "other", projectId: "other-app" },
      }),
    });
    expect(mismatch.statusCode).toBe(400);

    // Valid atomic write creates src/tracker-project.defaults.json with deterministic bundledHash
    const initialDefaults: ProjectDefaultsFile = {
      schemaVersion: "1.0",
      id: "demo-app-defaults",
      projectId: "demo-app",
      categories: ["hands"],
      modelOverrides: { hands: "backend:apple-vision-hands" },
      productionModels: { hands: "browser:mediapipe-hands" },
    };
    const write1 = await invokeMiddleware(mw!, {
      method: "POST",
      url: "/__spatial-tracker/sync-defaults",
      headers: { Origin: "http://127.0.0.1:8770", "X-SpatialTracker": "control" },
      body: JSON.stringify({ defaults: initialDefaults }),
    });
    expect(write1.statusCode).toBe(200);
    const parsed1 = JSON.parse(write1.body) as { ok: boolean; bundledHash: string };
    expect(parsed1.ok).toBe(true);

    const diskPath = path.join(tmpRoot, "src", "tracker-project.defaults.json");
    const onDisk1 = JSON.parse(fs.readFileSync(diskPath, "utf8")) as ProjectDefaultsFile;
    expect(onDisk1.bundledHash).toBe(parsed1.bundledHash);
    expect(onDisk1.bundledHash).toBe(computeProjectDefaultsHash(onDisk1));

    // Manual edit on disk causes a stale expectedBundledHash write to return HTTP 409 Conflict
    const manualEdit: ProjectDefaultsFile = {
      ...onDisk1,
      zoomCurvePreset: "precision",
    };
    fs.writeFileSync(diskPath, JSON.stringify(manualEdit, null, 2), "utf8");
    const manualHash = computeProjectDefaultsHash(manualEdit);

    const conflictRes = await invokeMiddleware(mw!, {
      method: "POST",
      url: "/__spatial-tracker/sync-defaults",
      headers: { Origin: "http://localhost:5175", "X-SpatialTracker": "control" },
      body: JSON.stringify({
        expectedBundledHash: parsed1.bundledHash,
        defaults: { ...initialDefaults, categories: ["hands", "pose"] },
      }),
    });
    expect(conflictRes.statusCode).toBe(409);
    const parsedConflict = JSON.parse(conflictRes.body) as {
      conflict: boolean;
      diskBundledHash: string;
      diskDefaults: ProjectDefaultsFile;
    };
    expect(parsedConflict.conflict).toBe(true);
    expect(parsedConflict.diskBundledHash).toBe(manualHash);
    expect(parsedConflict.diskDefaults.zoomCurvePreset).toBe("precision");

    // force: true overwrites cleanly and preserves extra untouched disk keys via merge
    const forceRes = await invokeMiddleware(mw!, {
      method: "POST",
      url: "/__spatial-tracker/sync-defaults",
      headers: { Origin: "http://localhost:5175", "X-SpatialTracker": "control" },
      body: JSON.stringify({
        expectedBundledHash: parsed1.bundledHash,
        force: true,
        defaults: { ...initialDefaults, categories: ["hands", "pose"] },
      }),
    });
    expect(forceRes.statusCode).toBe(200);
    const onDisk2 = JSON.parse(fs.readFileSync(diskPath, "utf8")) as ProjectDefaultsFile;
    expect(onDisk2.categories).toEqual(["hands", "pose"]);
    expect(onDisk2.zoomCurvePreset).toBe("precision");
  });
});
