import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { scaffoldProject } from "./create-project.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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
    assert.equal(defaults.modelOverrides.objects, "backend:yoloe-26");
    assert.equal(defaults.recipe.zones[0].id, "custom-box");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("scaffoldProject handles special JSX characters, /gpu & /avatar blueprints, and valid TS casts", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-scaffold-blueprints-"));
  try {
    const avatarDir = path.join(tmp, "mirror-3d");
    const resAvatar = await scaffoldProject({
      slug: "mirror-3d",
      name: 'Mirror "A" & <B>',
      description: '3D Avatar {Test} & "Mirror"',
      blueprint: "avatar-mirror-3d",
      dir: avatarDir,
      noGit: true,
      noSymlink: true,
    });
    assert.equal(resAvatar.ok, true);
    const avatarPkg = JSON.parse(fs.readFileSync(path.join(avatarDir, "package.json"), "utf8"));
    assert.ok(avatarPkg.dependencies.three, "avatar blueprint must include three");
    assert.ok(avatarPkg.dependencies["@pixiv/three-vrm"], "avatar blueprint must include three-vrm");
    const avatarDefaults = JSON.parse(
      fs.readFileSync(path.join(avatarDir, "src/tracker-project.defaults.json"), "utf8"),
    );
    assert.equal(avatarDefaults.modelOverrides.face, "browser:mediapipe-face");
    const avatarApp = fs.readFileSync(path.join(avatarDir, "src/App.tsx"), "utf8");
    assert.match(avatarApp, /AvatarMirror3DStage/);
    assert.doesNotMatch(avatarApp, /mirrorX:\s*tracker\.config\.calibration\.mirrorX,\s*\n\s*sourceKind:/);
    assert.match(avatarApp, /tracker\.isStandalone/);
    const avatarHtml = fs.readFileSync(path.join(avatarDir, "index.html"), "utf8");
    assert.match(avatarHtml, /&amp;/);
    assert.match(avatarHtml, /&lt;B&gt;/);
    const manifestTs = fs.readFileSync(path.join(avatarDir, "src/project-manifest.ts"), "utf8");
    assert.match(manifestTs, /as unknown as ProjectDefaultsFile/);

    const gpuDir = path.join(tmp, "relight-ar");
    const resGpu = await scaffoldProject({
      slug: "relight-ar",
      blueprint: "relight-depth-ar",
      dir: gpuDir,
      noGit: true,
      noSymlink: true,
    });
    assert.equal(resGpu.ok, true);
    const gpuDefaults = JSON.parse(
      fs.readFileSync(path.join(gpuDir, "src/tracker-project.defaults.json"), "utf8"),
    );
    assert.equal(gpuDefaults.productionModels.depth, "browser:depth-anything-webgpu");
    assert.equal(gpuDefaults.productionModels.segmentation, "browser:rmbg-webgpu");
    const gpuApp = fs.readFileSync(path.join(gpuDir, "src/App.tsx"), "utf8");
    assert.match(gpuApp, /@spatial-tracker\/sdk\/gpu/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("scaffoldProject vite-react output passes strict tsc --noEmit across blueprints", async () => {
  const tscBin = path.join(REPO_ROOT, "node_modules", ".bin", "tsc");
  if (!fs.existsSync(tscBin)) return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-scaffold-tsc-"));
  try {
    for (const bp of [
      "hand-ui-cursor",
      "tabletop-zones",
      "relight-depth-ar",
      "flow-reactive-gpu",
      "avatar-mirror-3d",
      "projector-multiwall",
    ]) {
      const dir = path.join(tmp, bp);
      await scaffoldProject({
        slug: bp,
        name: `Smoke "A" & <${bp}>`,
        description: `Compiled {check} & "${bp}"`,
        blueprint: bp,
        dir,
        noGit: true,
        noSymlink: true,
      });
      fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(dir, "node_modules"), "dir");
      const tsconfigPath = path.join(dir, "tsconfig.json");
      const tsconfig = JSON.parse(fs.readFileSync(tsconfigPath, "utf8"));
      tsconfig.compilerOptions.paths = {
        "@spatial-tracker/sdk": [path.join(REPO_ROOT, "src/index.ts")],
        "@spatial-tracker/sdk/*": [path.join(REPO_ROOT, "src/*.ts")],
      };
      fs.writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2));
      execFileSync(tscBin, ["--noEmit", "-p", tsconfigPath], { stdio: "pipe" });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
