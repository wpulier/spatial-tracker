import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { Plugin, UserConfig } from "vite";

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

/**
 * Zero-boilerplate Vite plugin for independent apps consuming `@spatial-tracker/sdk`.
 *
 * Configures React deduplication, linked-SDK `server.fs.allow`, `optimizeDeps.exclude`,
 * `"use client"` Rollup warning filtering, and smart stubbing of uninstalled optional peers.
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

  return shouldStub ? [optionalSdkPeersStub(rootDir), configPlugin] : [configPlugin];
}
