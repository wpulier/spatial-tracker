import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { Plugin, UserConfig } from "vite";
import { computeProjectDefaultsHash, type ProjectDefaultsFile } from "./core/project-defaults";

export interface AutoMirrorDefaultsOptions {
  /** Consumer project slug (validated against payload.projectId when provided). */
  projectId: string;
  /** Relative path to the single-home defaults JSON inside `rootDir`. Defaults to `src/tracker-project.defaults.json`. */
  defaultsPath?: string;
  /** Dev middleware URL path. Defaults to `/__spatial-tracker/sync-defaults`. */
  endpoint?: string;
}

export interface SpatialTrackerVitePluginOptions {
  /** Consumer project root (defaults to `process.cwd()`). */
  rootDir?: string;
  /** Optional local SDK directory to allow in `server.fs.allow` when linked via `file:../spatial-tracker`. */
  sdkDir?: string;
  /**
   * Automatically stub uninstalled optional heavy peer dependencies
   * (`onnxruntime-web`, `@huggingface/transformers`, `three`, `@pixiv/three-vrm`).
   * Installed peers are never stubbed. Defaults to `true`.
   */
  stubOptionalPeers?: boolean;
  /**
   * Optional strictly dev-only (`apply: "serve"`) middleware allowing local Studio/app
   * saves to mirror `tracker-project.defaults.json` directly inside `rootDir` with
   * path-containment and `409 Conflict` hash checks.
   */
  autoMirrorDefaults?: AutoMirrorDefaultsOptions;
}

const OPTIONAL_PEER_SPECS: ReadonlyArray<{ pkg: string; pattern: RegExp }> = [
  { pkg: "onnxruntime-web", pattern: /^onnxruntime-web(?:\/.*)?$/ },
  { pkg: "@huggingface/transformers", pattern: /^@huggingface\/transformers(?:\/.*)?$/ },
  { pkg: "three", pattern: /^three(?:\/.*)?$/ },
  { pkg: "@pixiv/three-vrm", pattern: /^@pixiv\/three-vrm(?:\/.*)?$/ },
];

function isPackageInstalled(pkg: string, rootDir: string): boolean {
  try {
    const req = createRequire(path.join(rootDir, "package.json"));
    req.resolve(pkg);
    return true;
  } catch {
    return false;
  }
}

function detectUninstalledOptionalPeers(rootDir: string): RegExp[] {
  return OPTIONAL_PEER_SPECS.filter((entry) => !isPackageInstalled(entry.pkg, rootDir)).map(
    (entry) => entry.pattern,
  );
}

/**
 * Vite plugin that stubs only the optional heavy SDK peer dependencies that are NOT
 * installed in the host project. Safe to reuse inside `worker.plugins`.
 */
export function optionalSdkPeersStub(rootDir = process.cwd()): Plugin {
  const missingPatterns = detectUninstalledOptionalPeers(rootDir);
  return {
    name: "spatial-tracker-optional-peers-stub",
    enforce: "pre",
    resolveId(source) {
      if (missingPatterns.some((re) => re.test(source))) {
        return `\0spatial-tracker-optional-peer:${source}`;
      }
      return null;
    },
    load(id) {
      if (id.startsWith("\0spatial-tracker-optional-peer:")) {
        return [
          "export default {};",
          "export const env = {};",
          "export const InferenceSession = null;",
          "export const Tensor = null;",
          "export const pipeline = null;",
        ].join("\n");
      }
      return null;
    },
  };
}

function resolveLinkedSdkDir(rootDir: string, explicitSdkDir?: string): string | null {
  if (explicitSdkDir) return path.resolve(explicitSdkDir);
  const linked = path.join(rootDir, "node_modules", "@spatial-tracker", "sdk");
  try {
    if (fs.existsSync(linked)) {
      return fs.realpathSync(linked);
    }
  } catch {
    // ignore fs probe failures
  }
  return null;
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "[::1]" ||
        parsed.hostname === "::1")
    );
  } catch {
    return false;
  }
}

function resolveCanonicalPath(inputPath: string): string | null {
  let cur = path.resolve(inputPath);
  const suffix: string[] = [];

  while (true) {
    try {
      fs.lstatSync(cur);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT") {
        const parent = path.dirname(cur);
        if (parent === cur) return null;
        suffix.push(path.basename(cur));
        cur = parent;
        continue;
      }
      return null;
    }

    // `lstatSync` succeeded (entry exists, or is a symlink). Resolve symlinks strictly:
    // dangling symlinks throw ENOENT on `realpathSync` and are rejected cleanly.
    try {
      const realBase = fs.realpathSync(cur);
      return suffix.length > 0 ? path.join(realBase, ...suffix.reverse()) : realBase;
    } catch {
      return null;
    }
  }
}

export function resolveContainedDefaultsPath(rootDir: string, defaultsPath: string): string | null {
  const cleanRel = defaultsPath.trim();
  if (!cleanRel || path.isAbsolute(cleanRel)) return null;
  const lexicalRoot = path.resolve(rootDir);
  const lexicalTarget = path.resolve(lexicalRoot, cleanRel);
  const lexicalRel = path.relative(lexicalRoot, lexicalTarget);
  if (!lexicalRel || lexicalRel.startsWith("..") || path.isAbsolute(lexicalRel)) return null;
  if (!lexicalTarget.toLowerCase().endsWith(".json")) return null;

  const realRoot = resolveCanonicalPath(lexicalRoot);
  const realTarget = resolveCanonicalPath(lexicalTarget);
  if (!realRoot || !realTarget) return null;

  const realRel = path.relative(realRoot, realTarget);
  if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) return null;
  if (!realTarget.toLowerCase().endsWith(".json")) return null;
  return realTarget;
}

/**
 * Strictly dev-only (`apply: "serve"`) Vite middleware mirroring Studio defaults updates
 * into `<rootDir>/<defaultsPath>` with loopback Origin + `X-SpatialTracker: control` CSRF
 * validation, path containment, and `expectedBundledHash` optimistic concurrency (HTTP 409).
 */
export function autoMirrorDefaultsVitePlugin(
  rootDir: string,
  options: AutoMirrorDefaultsOptions,
): Plugin {
  const endpoint = options.endpoint ?? "/__spatial-tracker/sync-defaults";
  const relDefaultsPath = options.defaultsPath ?? "src/tracker-project.defaults.json";
  const expectedProjectId = options.projectId.trim().toLowerCase();

  return {
    name: "spatial-tracker-auto-mirror-defaults",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqUrl = (req.url ?? "").split("?")[0];
        if (reqUrl !== endpoint) {
          next();
          return;
        }
        const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
        const sendJson = (status: number, body: Record<string, unknown>) => {
          res.statusCode = status;
          if (origin && isLoopbackOrigin(origin)) {
            res.setHeader("Access-Control-Allow-Origin", origin);
            res.setHeader("Vary", "Origin");
          }
          res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
          res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-SpatialTracker");
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(JSON.stringify(body));
        };

        if (req.method === "OPTIONS") {
          res.statusCode = 204;
          if (origin && isLoopbackOrigin(origin)) {
            res.setHeader("Access-Control-Allow-Origin", origin);
            res.setHeader("Vary", "Origin");
          }
          res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
          res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-SpatialTracker");
          res.end();
          return;
        }

        if (req.method !== "POST") {
          sendJson(405, { ok: false, error: "Method not allowed" });
          return;
        }

        if (origin) {
          if (!isLoopbackOrigin(origin)) {
            sendJson(403, { ok: false, error: "Origin not allowed" });
            return;
          }
          const ctrlHdr =
            typeof req.headers["x-spatialtracker"] === "string"
              ? req.headers["x-spatialtracker"].trim().toLowerCase()
              : "";
          if (ctrlHdr !== "control") {
            sendJson(403, { ok: false, error: "Missing required X-SpatialTracker: control header" });
            return;
          }
        }

        const targetPath = resolveContainedDefaultsPath(rootDir, relDefaultsPath);
        if (!targetPath) {
          sendJson(400, { ok: false, error: "defaultsPath must be a relative .json path inside rootDir" });
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        req.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total <= 1_000_000) chunks.push(chunk);
        });
        req.on("end", () => {
          if (total > 1_000_000) {
            sendJson(413, { ok: false, error: "Payload too large" });
            return;
          }
          let body: Record<string, unknown>;
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              sendJson(400, { ok: false, error: "Body must be a JSON object" });
              return;
            }
            body = parsed as Record<string, unknown>;
          } catch {
            sendJson(400, { ok: false, error: "Invalid JSON body" });
            return;
          }

          const defaultsCandidate = (
            body.defaults && typeof body.defaults === "object" && !Array.isArray(body.defaults)
              ? body.defaults
              : body
          ) as ProjectDefaultsFile;
          if (
            typeof defaultsCandidate.projectId === "string" &&
            defaultsCandidate.projectId.trim().toLowerCase() !== expectedProjectId
          ) {
            sendJson(400, {
              ok: false,
              error: `projectId mismatch (expected '${expectedProjectId}')`,
            });
            return;
          }

          let diskDoc: ProjectDefaultsFile | null = null;
          let diskHash: string | null = null;
          if (fs.existsSync(targetPath)) {
            try {
              const rawDisk = JSON.parse(fs.readFileSync(targetPath, "utf8")) as unknown;
              if (rawDisk && typeof rawDisk === "object" && !Array.isArray(rawDisk)) {
                diskDoc = rawDisk as ProjectDefaultsFile;
                diskHash = computeProjectDefaultsHash(diskDoc);
              }
            } catch {
              sendJson(400, { ok: false, error: "Existing defaults file on disk is invalid JSON" });
              return;
            }
          }

          const expectedHash =
            typeof body.expectedBundledHash === "string" ? body.expectedBundledHash.trim() : "";
          const force = Boolean(body.force);
          if (diskDoc && expectedHash && !force && diskHash !== expectedHash) {
            sendJson(409, {
              ok: false,
              conflict: true,
              error: "Defaults file on disk changed since last sync",
              diskBundledHash: diskHash,
              expectedBundledHash: expectedHash,
              diskDefaults: diskDoc,
            });
            return;
          }

          const merged: ProjectDefaultsFile = {
            ...(diskDoc ?? {
              schemaVersion: "1.0",
              id: `${expectedProjectId}-defaults`,
              projectId: expectedProjectId,
            }),
            ...defaultsCandidate,
            projectId: expectedProjectId,
          };
          const newHash = computeProjectDefaultsHash(merged);
          const finalDoc: ProjectDefaultsFile = { ...merged, bundledHash: newHash };

          try {
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
            fs.writeFileSync(tmpPath, `${JSON.stringify(finalDoc, null, 2)}\n`, "utf8");
            fs.renameSync(tmpPath, targetPath);
          } catch (err) {
            sendJson(500, {
              ok: false,
              error: err instanceof Error ? err.message : "Failed writing defaults file",
            });
            return;
          }

          sendJson(200, {
            ok: true,
            projectId: expectedProjectId,
            bundledHash: newHash,
            path: relDefaultsPath,
            defaults: finalDoc,
          });
        });
      });
    },
  };
}

/**
 * Zero-boilerplate Vite plugin for independent apps consuming `@spatial-tracker/sdk`.
 *
 * Configures React deduplication, linked-SDK `server.fs.allow`, `optimizeDeps.exclude`,
 * `"use client"` Rollup warning filtering, optional dev-only defaults mirroring, and smart
 * stubbing of uninstalled optional peers.
 */
export function spatialTrackerVitePlugin(options: SpatialTrackerVitePluginOptions = {}): Plugin[] {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const sdkDir = resolveLinkedSdkDir(rootDir, options.sdkDir);
  const shouldStub = options.stubOptionalPeers ?? true;

  const configPlugin: Plugin = {
    name: "spatial-tracker-consumer-config",
    config(): UserConfig {
      const allowDirs = Array.from(
        new Set([rootDir, path.resolve(rootDir, ".."), ...(sdkDir ? [sdkDir] : [])]),
      );
      return {
        resolve: {
          dedupe: ["react", "react-dom"],
        },
        optimizeDeps: {
          exclude: ["@spatial-tracker/sdk"],
        },
        server: {
          fs: {
            allow: allowDirs,
          },
        },
        build: {
          rollupOptions: {
            onwarn(warning, warn) {
              if (
                warning.code === "MODULE_LEVEL_DIRECTIVE" &&
                typeof warning.message === "string" &&
                warning.message.includes('"use client"')
              ) {
                return;
              }
              warn(warning);
            },
          },
        },
        worker: {
          format: "es",
          plugins: shouldStub ? () => [optionalSdkPeersStub(rootDir)] : undefined,
        },
      };
    },
  };

  const plugins: Plugin[] = shouldStub ? [optionalSdkPeersStub(rootDir), configPlugin] : [configPlugin];
  if (options.autoMirrorDefaults) {
    plugins.push(autoMirrorDefaultsVitePlugin(rootDir, options.autoMirrorDefaults));
  }
  return plugins;
}
