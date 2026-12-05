import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { scaffoldProject } from "./create-project.mjs";

test("scaffoldProject generates a complete vite-react multi-modality consumer repo", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-scaffold-vite-"));
  try {
    const targetDir = path.join(tmp, "motion-lab");
    const res = await scaffoldProject({
      slug: "motion-lab",
      name: "Motion Lab",
      description: "Hands + 3D MOCAP starter",
      template: "vite-react",
      dir: targetDir,
      port: 5199,
      categories: "hands,pose",
      models: "hands=backend:apple-vision-hands,pose=backend:apple-vision-body3d",
      sdk: "local",
      noGit: true,
      noSymlink: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.project.id, "motion-lab");
    assert.equal(res.project.port, 5199);

    const expectedFiles = [
      "spatial-project.json",
      "package.json",
      "vite.config.ts",
      "tsconfig.json",
      "src/tracker-project.defaults.json",
      "src/project-manifest.ts",
      "src/main.tsx",
      "src/App.tsx",
      "src/lib/frame-telemetry.ts",
      "src/lib/frame-telemetry.test.ts",
      "qa/main.studies.json",
      "qa/main.goal.json",
      "tracker-proposals/README.md",
      "AGENTS.md",
      "CLAUDE.md",
      "scripts/propose.mjs",
      "scripts/switch-sdk.mjs",
    ];
    for (const rel of expectedFiles) {
      assert.equal(fs.existsSync(path.join(targetDir, rel)), true, `missing ${rel}`);
    }

    const defaults = JSON.parse(
      fs.readFileSync(path.join(targetDir, "src/tracker-project.defaults.json"), "utf8"),
    );
    assert.deepEqual(defaults.categories, ["hands", "pose"]);
    assert.deepEqual(defaults.modelOverrides, {
      hands: "backend:apple-vision-hands",
      pose: "backend:apple-vision-body3d",
    });

    const viteCfg = fs.readFileSync(path.join(targetDir, "vite.config.ts"), "utf8");
    assert.match(viteCfg, /spatialTrackerVitePlugin/);

    const agents = fs.readFileSync(path.join(targetDir, "AGENTS.md"), "utf8");
    assert.match(agents, /tracker:propose/);
    assert.match(agents, /\/api\/registry\/register/);
    assert.match(agents, /Blackmagic SRT/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("scaffoldProject generates a standalone headless-python consumer repo", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-scaffold-py-"));
  try {
    const targetDir = path.join(tmp, "py-bot");
    const res = await scaffoldProject({
      slug: "py-bot",
      template: "headless-python",
      dir: targetDir,
      categories: "pose,objects",
      noGit: true,
      noSymlink: true,
    });

    assert.equal(res.ok, true);
    assert.equal(fs.existsSync(path.join(targetDir, "main.py")), true);
    assert.equal(fs.existsSync(path.join(targetDir, "tracker_defaults.json")), true);
    assert.equal(fs.existsSync(path.join(targetDir, "spatial-project.json")), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("scaffoldProject supports --blueprint, --recipe-json, productionModels, and standalone runtime-mode.ts", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-scaffold-bp-"));
  try {
    const targetDir = path.join(tmp, "zones-app");
    const customRecipe = {
      version: 1,
      zones: [
        {
          id: "custom-box",
          label: "Custom Box",
          kind: "polygon-2d",
          points: [
            { x: 0.2, y: 0.2 },
            { x: 0.8, y: 0.2 },
            { x: 0.8, y: 0.8 },
            { x: 0.2, y: 0.8 },
          ],
          targets: ["hand-index"],
        },
      ],
      signalChains: [],
      routerGates: [],
    };
    const res = await scaffoldProject({
      slug: "zones-app",
      blueprint: "tabletop-zones",
      recipeJson: JSON.stringify(customRecipe),
      runtimeMode: "hybrid",
      dir: targetDir,
      noGit: true,
      noSymlink: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.project.blueprintId, "tabletop-zones");
    assert.equal(fs.existsSync(path.join(targetDir, "src/lib/runtime-mode.ts")), true);
    const runtimeModeSrc = fs.readFileSync(path.join(targetDir, "src/lib/runtime-mode.ts"), "utf8");
    assert.match(runtimeModeSrc, /serviceUrl: null/);
    assert.match(runtimeModeSrc, /tracker/);

    const mainTsx = fs.readFileSync(path.join(targetDir, "src/main.tsx"), "utf8");
    assert.match(mainTsx, /resolveTrackerRuntimeMode/);

    const viteCfg = fs.readFileSync(path.join(targetDir, "vite.config.ts"), "utf8");
    assert.match(viteCfg, /autoMirrorDefaults/);

    const defaults = JSON.parse(
      fs.readFileSync(path.join(targetDir, "src/tracker-project.defaults.json"), "utf8"),
    );
    assert.deepEqual(defaults.productionModels, {
      hands: "browser:mediapipe-hands",
      objects: null,
    });
    assert.equal(defaults.recipe.zones[0].id, "custom-box");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
