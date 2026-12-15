import { library } from "../../web/recipes/library.mjs";
import { build } from "esbuild";
import { rollup } from "rollup";
import { dts } from "rollup-plugin-dts";
import { copyFile, cp, mkdir, rm, writeFile } from "node:fs/promises";

const outdir = "web/dist";
await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
const entryPoints = {
  index: "src/web/index.ts",
  eval: "src/web/eval.ts",
  experiments: "src/web/experiments.ts",
};
const result = await build({
  entryPoints,
  outdir,
  platform: "browser",
  target: "es2022",
  format: "esm",
  bundle: true,
  minify: true,
  splitting: true,
  metafile: true,
  external: ["@mediapipe/tasks-vision"],
  plugins: [
    {
      name: "standalone-web",
      setup(build) {
        // These lazy imports belong to advanced Studio actions. Never ship their
        // workers, dependencies or benchmark logic in the standalone web package.
        build.onResolve(
          { filter: /\/(lab-benchmark-controller|custom-browser-onnx-manager|synthetic-source)$/ },
          ({ path }) => ({ path, namespace: "advanced" }),
        );
        build.onLoad({ filter: /.*/, namespace: "advanced" }, () => ({
          contents: 'throw new Error("This feature requires the full @spatial-tracker/sdk")',
        }));
        build.onResolve({ filter: /^\.\/browser-plugins$/ }, () => ({
          path: "browser-plugins",
          namespace: "web-plugins",
        }));
        build.onLoad({ filter: /.*/, namespace: "web-plugins" }, () => ({
          resolveDir: process.cwd() + "/src/processors/browser-plugins",
          contents: `
          import { MediaPipeHandsPlugin } from "./mediapipe-hands.plugin";
          import { MediaPipeFacePlugin } from "./mediapipe-face.plugin";
          import { MediaPipeHolisticPlugin } from "./mediapipe-holistic.plugin";
          import { CanvasLightProbePlugin } from "./light-probe.plugin";
          import { SobelHoughPlugin } from "./sobel-hough.plugin";
          export const createDefaultBrowserPlugins = () => [
            new MediaPipeHandsPlugin(), new MediaPipeFacePlugin(), new MediaPipeHolisticPlugin(),
            new CanvasLightProbePlugin(), new SobelHoughPlugin()
          ];
        `,
        }));
      },
    },
  ],
});
for (const name of Object.keys(result.metafile.inputs)) {
  if (name.includes("node_modules/") || /abc-benchmark|src\/gym\/|src\/react\//.test(name)) {
    throw new Error("Unexpected web dependency " + name);
  }
}
const types = await rollup({ input: entryPoints, plugins: [dts({ compilerOptions: { noEmit: false } })] });
await types.write({
  dir: outdir,
  format: "es",
  entryFileNames: "[name].d.ts",
  chunkFileNames: "[name]-[hash].d.ts",
});
await types.close();
for (const file of ["package.json", "cli.mjs", "README.md"])
  await copyFile("web/" + file, outdir + "/" + file);
for (const file of ["LICENSE", "THIRD_PARTY.md"]) await copyFile(file, outdir + "/" + file);
await cp("web/recipes", outdir + "/recipes", { recursive: true });
await cp("skills/spatial-tracker", outdir + "/skill", { recursive: true });
const recipeIds = library.map((item) => JSON.stringify(item.id)).join(" | ");
await writeFile(
  outdir + "/recipes/index.d.mts",
  [
    'import type { InteractionOptions } from "../index.js";',
    "export type RecipeId = " + recipeIds + ";",
    "export declare function getRecipe(id: RecipeId, setting?: number): InteractionOptions;",
    "",
  ].join("\n"),
);
