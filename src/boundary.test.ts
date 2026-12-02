import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "..");
const PKG_SRC = path.join(REPO_ROOT, "src");
const SVC_DIR = path.join(REPO_ROOT, "service");

function walkFiles(dir: string, exts: string[]): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "__pycache__" ||
      entry.name === ".venv" ||
      entry.name === ".build" ||
      entry.name === "models"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe("Spatial Tracker portability & isolation guardrail", () => {
  it("forbids host-app or telescope imports inside packages/spatial-tracker/src", () => {
    const files = walkFiles(PKG_SRC, [".ts", ".tsx"]).filter(
      (f) => !f.endsWith("boundary.test.ts"),
    );
    expect(files.length).toBeGreaterThan(4);

    const forbiddenImports = [
      /from\s+["']@\//,
      /from\s+["']next(?:\/|["'])/,
      /from\s+["'](?:\.\.\/)+src\//,
    ];
    const forbiddenProjectSymbols = [
      /\bMotorSession/,
      /\buseBlackmagicCamera\b/,
      /\bPlanetariumCanvas\b/,
      /\bsetupContract\b/,
      /\bnexstar\b/i,
      /:8765\b/,
      /:9710\b/,
      /\bhand-tremor\b/,
      /\.\.\/hand-tremor/,
    ];

    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(REPO_ROOT, file);
      for (const re of forbiddenImports) {
        expect(re.test(content), `${rel} must not import host/Next.js modules (${re})`).toBe(false);
      }
      for (const re of forbiddenProjectSymbols) {
        expect(re.test(content), `${rel} must stay domain-agnostic (${re})`).toBe(false);
      }
    }
  });

  it("ensures lightweight provider, overlay & phone entrypoints never statically import Three.js, VRM, or Lab abc-benchmark", () => {
    const providerEntry = fs.readFileSync(path.join(PKG_SRC, "provider.ts"), "utf8");
    const overlayEntry = fs.readFileSync(path.join(PKG_SRC, "overlay.ts"), "utf8");
    const phoneEntry = fs.readFileSync(path.join(PKG_SRC, "phone.ts"), "utf8");
    const forbiddenHeavy = [
      /from\s+["']three["']/,
      /from\s+["']@pixiv\/three-vrm["']/,
      /from\s+["'][^"']*AvatarMirror3DStage["']/,
      /from\s+["'][^"']*SpatialTrackerStudio["']/,
    ];
    for (const [label, src] of [
      ["provider.ts", providerEntry],
      ["overlay.ts", overlayEntry],
      ["phone.ts", phoneEntry],
    ] as const) {
      for (const re of forbiddenHeavy) {
        expect(re.test(src), `${label} must not statically import heavy Studio/3D deps (${re})`).toBe(false);
      }
    }

    // Consumer provider & core runtime must keep LabBenchmarkController / abc-benchmark behind dynamic import()
    const consumerRuntimeFiles = [
      "provider.ts",
      "react/provider.tsx",
      "runtime/tracker-store.ts",
      "runtime/frame-pipeline.ts",
      "runtime/controllers/connection-controller.ts",
      "runtime/controllers/projects-defaults-controller.ts",
      "runtime/controllers/camera-source-controller.ts",
    ];
    const staticValueImportAbc = /^\s*import\s+(?!type\b)[^;]*?from\s+["'][^"']*(?:abc-benchmark|lab-benchmark-controller)["']/m;
    for (const rel of consumerRuntimeFiles) {
      const src = fs.readFileSync(path.join(PKG_SRC, rel), "utf8");
      expect(
        staticValueImportAbc.test(src),
        `${rel} must not statically value-import abc-benchmark or lab-benchmark-controller`,
      ).toBe(false);
    }
  });

  it("ensures services/spatial-tracker never collides with core eyepiece ports or scripts", () => {
    const pyFiles = walkFiles(SVC_DIR, [".py", ".swift"]);
    const forbidden = [/\bcamera_bridge\.py\b/, /\bscope-ctl\b/, /\bMicroscopeMind SRT\b/, /\bhand-tremor\b/];
    for (const file of pyFiles) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(REPO_ROOT, file);
      for (const re of forbidden) {
        expect(re.test(content), `${rel} must remain isolated from eyepiece bridge (${re})`).toBe(
          false,
        );
      }
    }
  });
});
