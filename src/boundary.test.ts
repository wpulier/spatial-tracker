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

    // Consumer provider, overlay, phone & core runtime must keep LabBenchmarkController / abc-benchmark
    // behind dynamic import() — checking BOTH static `import` AND `export ... from` value edges
    // across the entire transitive static dependency graph of lightweight entrypoints!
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

    const forbiddenTransitiveTargets = new Set([
      path.join(PKG_SRC, "processors", "abc-benchmark.ts"),
      path.join(PKG_SRC, "runtime", "controllers", "lab-benchmark-controller.ts"),
    ]);

    for (const entryRel of ["provider.ts", "overlay.ts", "phone.ts", "vite.ts"]) {
      const entryAbs = path.join(PKG_SRC, entryRel);
      const visited = new Set<string>();
      const queue: Array<{ file: string; chain: string[] }> = [
        { file: entryAbs, chain: [entryRel] },
      ];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (visited.has(cur.file)) continue;
        visited.add(cur.file);
        for (const spec of collectStaticValueEdges(cur.file)) {
          const target = resolveLocalTs(cur.file, spec);
          if (!target) continue;
          const nextChain = [...cur.chain, path.relative(PKG_SRC, target)];
          expect(
            forbiddenTransitiveTargets.has(target),
            `Static value dependency leak from ${entryRel} -> ${nextChain.join(" -> ")}`,
          ).toBe(false);
          if (!visited.has(target)) {
            queue.push({ file: target, chain: nextChain });
          }
        }
      }
    }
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
