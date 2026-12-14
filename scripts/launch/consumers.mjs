import { cp, mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const version = JSON.parse(await readFile("web/package.json")).version;
const archive = resolve("spatial-tracker-" + version + ".tgz");
const dir = await mkdtemp(join(tmpdir(), "spatial-consumers-"));
try {
  for (const name of ["vanilla", "react", "next"]) {
    const cwd = join(dir, name);
    await cp("examples/" + name, cwd, {
      recursive: true,
      filter: (path) => !/(node_modules|\.next|dist|package-lock\.json)$/.test(path),
    });
    const npm = (args) =>
      execFileSync("npm", args, {
        cwd,
        stdio: "inherit",
        env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
      });
    npm(["install", "--no-audit", "--no-fund", "--no-save", archive]);
    if (name === "vanilla") {
      npm(["test"]);
      await writeFile(
        join(cwd, "check.mts"),
        `
        import { createTracker, type SpatialFrame } from "spatial-tracker";
        import { evaluate } from "spatial-tracker/eval";
        import { getRecipe } from "spatial-tracker/recipes";
        import { experimentOptions, parseExperiment, testExperiment } from "spatial-tracker/experiments";
        const experiment=parseExperiment(JSON.parse("{}"));
        createTracker(experimentOptions(experiment));
        testExperiment(experiment);
        const tracker = createTracker(getRecipe("air-cursor", 60));
        tracker.subscribe((f:SpatialFrame) => console.log(f.controls.pointer));
        evaluate({name:"empty", frames:[{timestampMs:0}], expected:[]});
      `,
      );
      execFileSync(
        process.execPath,
        [
          fileURLToPath(import.meta.resolve("typescript/bin/tsc")),
          "--noEmit",
          "--strict",
          "--module",
          "nodenext",
          "--target",
          "es2022",
          "check.mts",
        ],
        { cwd, stdio: "inherit" },
      );
    }
    npm(["run", "build"]);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
