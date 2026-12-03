/**
 * Load the tracker SDK's processing code from a checkout's src/ into Node (bundled in memory with esbuild,
 * nothing written). `root` picks the checkout: a worktree runs that branch's engine on the same tape.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const cache = new Map();

export async function loadTapeSdk(root = REPO_ROOT) {
  const key = path.resolve(root);
  if (cache.has(key)) return cache.get(key);
  const esbuildPath = path.join(REPO_ROOT, "node_modules", "esbuild", "lib", "main.js");
  if (!fs.existsSync(esbuildPath)) throw new Error(`esbuild not found at ${esbuildPath}. Run 'npm install' in spatial-tracker first.`);
  const esbuild = await import(esbuildPath);
  const result = await esbuild.build({
    stdin: {
      contents: `
        export * from "./src/runtime/engine-tape.ts";
        export { SpatialGestureEngine, buildSpatialHandFromLandmarks } from "./src/processors/gesture-engine.ts";
        export { serializeControlsToTraceFields, serializeFrameToTraceRow } from "./src/react/datasets/trace-row.ts";
      `,
      resolveDir: key,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    logLevel: "silent",
  });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text, "utf8").toString("base64")}`);
  cache.set(key, mod);
  return mod;
}
