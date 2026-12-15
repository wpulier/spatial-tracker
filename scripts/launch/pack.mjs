// Dev and production use the same SDK archive. Skip slow declaration generation
// on a warm start, including after a change only to the gallery UI.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (
  !existsSync("node_modules/vite/package.json") ||
  !existsSync("node_modules/rollup-plugin-dts/package.json")
) {
  console.error("Install the development dependencies with npm ci, then rerun your command.");
  process.exit(1);
}
const { name, version } = JSON.parse(readFileSync("web/package.json", "utf8"));
const archive = name + "-" + version + ".tgz";
const cache = ".local-data/gallery-build.sha256";
const inputs = [
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "LICENSE",
  "THIRD_PARTY.md",
  "scripts/launch/build.mjs",
  "scripts/launch/pack.mjs",
  "scripts/launch/gallery-assets.mjs",
  "web/package.json",
  "web/README.md",
  "web/cli.mjs",
  "web/recipes",
  "skills/spatial-tracker",
  "src",
];
const outputs = [
  "web/dist",
  archive,
  ...["LICENSE", "THIRD_PARTY.md", archive].map((file) => join("gallery/public", file)),
];

function digest(paths) {
  const hash = createHash("sha256");
  function add(path) {
    const data = readFileSync(path);
    hash.update(path + "\0" + data.length + "\0").update(data);
  }
  for (const path of paths) {
    if (!existsSync(path)) return null;
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path, { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) add(join(entry.parentPath, entry.name));
      }
    } else add(path);
  }
  return hash.digest("hex");
}
const source = digest(inputs);
if (!source) throw new Error("Missing SDK source files. Use a complete Spatial Tracker checkout.");
if (
  process.argv.includes("--if-needed") &&
  existsSync(cache) &&
  readFileSync(cache, "utf8") === source + ":" + digest(outputs)
) {
  console.log("Using the current local Spatial Tracker SDK.");
} else {
  console.log("Building the browser SDK and local install archive…");
  await import("./build.mjs");
  execFileSync(process.execPath, [process.env.npm_execpath, "pack", "./web/dist", "--silent"], {
    stdio: "inherit",
  });
  await import("./gallery-assets.mjs");
  const built = digest(outputs);
  if (!built) throw new Error("Missing SDK output. Run npm run web:pack to rebuild it.");
  mkdirSync(".local-data", { recursive: true });
  writeFileSync(cache, source + ":" + built);
}
