import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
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
      /\btosser\b/i,
      /\.\.\/tosser/,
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

  it("enforces transitive AST bundle isolation across consumer entrypoints, avatar, and pure core modules", () => {
    const resolveLocalTs = (fromFile: string, spec: string): string | null => {
      if (!spec.startsWith(".")) return null;
      const base = path.resolve(path.dirname(fromFile), spec);
      for (const cand of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        path.join(base, "index.ts"),
        path.join(base, "index.tsx"),
      ]) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
      }
      return null;
    };

    const collectStaticValueEdgesFromSource = (filePath: string, src: string): string[] => {
      const sf = ts.createSourceFile(
        filePath,
        src,
        ts.ScriptTarget.Latest,
        false,
        filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const edges: string[] = [];
      for (const stmt of sf.statements) {
        if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
          const clause = stmt.importClause;
          // Bare side-effect import (`import "./foo"`) is ALWAYS a runtime static edge
          if (!clause) {
            edges.push(stmt.moduleSpecifier.text);
            continue;
          }
          if (clause.isTypeOnly) continue;
          const hasDefault = Boolean(clause.name);
          const named = clause.namedBindings;
          const hasNamespace = Boolean(named && ts.isNamespaceImport(named));
          const hasValueNamed = Boolean(
            named &&
              ts.isNamedImports(named) &&
              named.elements.some((el) => !el.isTypeOnly),
          );
          if (hasDefault || hasNamespace || hasValueNamed) {
            edges.push(stmt.moduleSpecifier.text);
          }
          continue;
        }
        if (
          ts.isExportDeclaration(stmt) &&
          stmt.moduleSpecifier &&
          ts.isStringLiteral(stmt.moduleSpecifier)
        ) {
          if (stmt.isTypeOnly) continue;
          const clause = stmt.exportClause;
          if (!clause || ts.isNamespaceExport(clause)) {
            edges.push(stmt.moduleSpecifier.text);
            continue;
          }
          if (ts.isNamedExports(clause) && clause.elements.some((el) => !el.isTypeOnly)) {
            edges.push(stmt.moduleSpecifier.text);
          }
        }
      }
      return edges;
    };

    const collectStaticValueEdges = (filePath: string): string[] =>
      collectStaticValueEdgesFromSource(filePath, fs.readFileSync(filePath, "utf8"));

    // Self-check AST edge detector covers side-effect imports, value re-exports & ignores type-only forms
    expect(
      collectStaticValueEdgesFromSource(
        "probe.ts",
        `import "./processors/abc-benchmark";
export { ABC_SLOTS } from "./processors/abc-benchmark";
export * from "./runtime/controllers/lab-benchmark-controller";
import type { AbcSlotId } from "./processors/abc-benchmark";
import { type DynamicCompareSuite } from "./processors/abc-benchmark";
export type { AbcSuiteId } from "./processors/abc-benchmark";`,
      ),
    ).toEqual([
      "./processors/abc-benchmark",
      "./processors/abc-benchmark",
      "./runtime/controllers/lab-benchmark-controller",
    ]);

    const toPosixRel = (absPath: string): string =>
      path.relative(PKG_SRC, absPath).split(path.sep).join("/");

    const STUDIO_AND_LAB_PATHS = new Set<string>([
      "processors/abc-benchmark.ts",
      "runtime/controllers/lab-benchmark-controller.ts",
      "react/SpatialTrackerStudio.tsx",
      "react/HomeLaunchpadView.tsx",
      "react/TrainWorkbenchView.tsx",
      "react/GymView.tsx",
      "react/gym-deep-link.ts",
      "react/SandboxView.tsx",
      "react/SandboxCategoryRow.tsx",
      "react/CompareView.tsx",
      "react/DefaultsHubView.tsx",
      "react/PoweringView.tsx",
      "react/ProjectContextBar.tsx",
      "react/ForkToProjectModal.tsx",
      "react/TrainStudioPanel.tsx",
      "react/ExemplarTeachOverlay.tsx",
      "react/RecipeFlowPanel.tsx",
      "react/ZoneDrawOverlay.tsx",
      "react/ValidationHeroStage.tsx",
      "react/GpuScenarioStage.tsx",
      "react/GymWorkbenchDock.tsx",
      "react/SignalOscilloscopePanel.tsx",
      "react/DiscoverCardFigure.tsx",
      "react/GymDiscoverGallery.tsx",
      "react/GymInspectorPanel.tsx",
      "react/GymStudiesZone.tsx",
      "react/StudiesSection.tsx",
      "react/ModelSignalsXRay.tsx",
      "react/ServingTuneDrawer.tsx",
      "react/StudioTopBar.tsx",
    ]);

    const AVATAR_STAGE_PATHS = new Set<string>([
      "react/AvatarMirror3DStage.tsx",
      "react/BodySwapMirrorStage.tsx",
    ]);

    const isGymPath = (rel: string): boolean => rel === "gym/index.ts" || rel.startsWith("gym/");
    const isGpuPath = (rel: string): boolean => rel === "gpu.ts" || rel.startsWith("gpu/");
    const isReactPath = (rel: string): boolean => rel.startsWith("react/");
    const isThreePackage = (spec: string): boolean =>
      spec === "three" ||
      spec.startsWith("three/") ||
      spec === "@pixiv/three-vrm" ||
      spec.startsWith("@pixiv/three-vrm/");
    const isReactPackage = (spec: string): boolean =>
      spec === "react" ||
      spec.startsWith("react/") ||
      spec === "react-dom" ||
      spec.startsWith("react-dom/");

    const assertTransitiveGraph = (
      entryAbs: string,
      entryLabel: string,
      checkLocal: (rel: string, chain: string[]) => void,
      checkExternal: (spec: string, chain: string[]) => void,
    ): void => {
      const visited = new Set<string>();
      const queue: Array<{ file: string; chain: string[] }> = [
        { file: entryAbs, chain: [entryLabel] },
      ];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (visited.has(cur.file)) continue;
        visited.add(cur.file);
        for (const spec of collectStaticValueEdges(cur.file)) {
          const target = resolveLocalTs(cur.file, spec);
          if (!target) {
            checkExternal(spec, [...cur.chain, spec]);
            continue;
          }
          const rel = toPosixRel(target);
          const nextChain = [...cur.chain, rel];
          checkLocal(rel, nextChain);
          if (!visited.has(target)) {
            queue.push({ file: target, chain: nextChain });
          }
        }
      }
    };

    // 1. Lean consumer entrypoints: zero Studio, Gym, Lab, Three.js/VRM, Avatar stages, or /gpu leaks
    for (const entryRel of ["provider.ts", "overlay.ts", "phone.ts", "capture.ts", "vite.ts"]) {
      assertTransitiveGraph(
        path.join(PKG_SRC, entryRel),
        entryRel,
        (rel, chain) => {
          expect(
            STUDIO_AND_LAB_PATHS.has(rel),
            `Studio/Lab leak from ${entryRel}: ${chain.join(" -> ")}`,
          ).toBe(false);
          expect(
            AVATAR_STAGE_PATHS.has(rel),
            `3D avatar stage leak from ${entryRel}: ${chain.join(" -> ")}`,
          ).toBe(false);
          expect(isGymPath(rel), `Gym leak from ${entryRel}: ${chain.join(" -> ")}`).toBe(false);
          expect(isGpuPath(rel), `GPU layer leak from ${entryRel}: ${chain.join(" -> ")}`).toBe(
            false,
          );
        },
        (spec, chain) => {
          expect(
            isThreePackage(spec),
            `Heavy 3D package leak (${spec}) from ${entryRel}: ${chain.join(" -> ")}`,
          ).toBe(false);
        },
      );
    }

    // 2. Dedicated 3D avatar entrypoint: may use Three.js/VRM, but NEVER Studio, Gym, or Lab
    assertTransitiveGraph(
      path.join(PKG_SRC, "avatar.ts"),
      "avatar.ts",
      (rel, chain) => {
        expect(
          STUDIO_AND_LAB_PATHS.has(rel),
          `Studio/Lab leak from avatar.ts: ${chain.join(" -> ")}`,
        ).toBe(false);
        expect(isGymPath(rel), `Gym leak from avatar.ts: ${chain.join(" -> ")}`).toBe(false);
      },
      () => {},
    );

    // 3. Pure core modules (`src/core/*`): zero React, Three.js, Studio, Gym, Lab, or GPU imports
    const coreFiles = walkFiles(path.join(PKG_SRC, "core"), [".ts", ".tsx"]).filter(
      (f) => !f.endsWith(".test.ts") && !f.endsWith(".test.tsx"),
    );
    expect(coreFiles.length).toBeGreaterThan(5);
    for (const coreFile of coreFiles) {
      const label = toPosixRel(coreFile);
      assertTransitiveGraph(
        coreFile,
        label,
        (rel, chain) => {
          expect(
            STUDIO_AND_LAB_PATHS.has(rel) || AVATAR_STAGE_PATHS.has(rel),
            `Studio/Lab/Stage leak from ${label}: ${chain.join(" -> ")}`,
          ).toBe(false);
          expect(isGymPath(rel), `Gym leak from ${label}: ${chain.join(" -> ")}`).toBe(false);
          expect(isGpuPath(rel), `GPU leak from ${label}: ${chain.join(" -> ")}`).toBe(false);
          expect(isReactPath(rel), `React UI leak from ${label}: ${chain.join(" -> ")}`).toBe(
            false,
          );
        },
        (spec, chain) => {
          expect(
            isReactPackage(spec),
            `React package leak (${spec}) from ${label}: ${chain.join(" -> ")}`,
          ).toBe(false);
          expect(
            isThreePackage(spec),
            `3D package leak (${spec}) from ${label}: ${chain.join(" -> ")}`,
          ).toBe(false);
        },
      );
    }
    // 4. Opt-in headless GPU entrypoint (`src/gpu.ts`): zero React, Three.js/VRM, Studio, Gym, or Lab
    assertTransitiveGraph(
      path.join(PKG_SRC, "gpu.ts"),
      "gpu.ts",
      (rel, chain) => {
        expect(
          STUDIO_AND_LAB_PATHS.has(rel) || AVATAR_STAGE_PATHS.has(rel),
          `Studio/Lab/Stage leak from gpu.ts: ${chain.join(" -> ")}`,
        ).toBe(false);
        expect(isGymPath(rel), `Gym leak from gpu.ts: ${chain.join(" -> ")}`).toBe(false);
        expect(isReactPath(rel), `React UI leak from gpu.ts: ${chain.join(" -> ")}`).toBe(false);
      },
      (spec, chain) => {
        expect(
          isReactPackage(spec),
          `React package leak (${spec}) from gpu.ts: ${chain.join(" -> ")}`,
        ).toBe(false);
        expect(
          isThreePackage(spec),
          `3D package leak (${spec}) from gpu.ts: ${chain.join(" -> ")}`,
        ).toBe(false);
      },
    );
  });

  it("ensures services/spatial-tracker never collides with core eyepiece ports or scripts", () => {
    const pyFiles = walkFiles(SVC_DIR, [".py", ".swift"]);
    const forbidden = [/\bcamera_bridge\.py\b/, /\bscope-ctl\b/, /\bMicroscopeMind SRT\b/, /\bhand-tremor\b/, /\btosser\b/i];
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
