// Local docs and recipe source links should follow the checkout, including
// previews that haven't landed on the default branch. CI provides the PR head.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

function sourceRevision() {
  if (process.env.VITE_SOURCE_REF) return process.env.VITE_SOURCE_REF;
  const cwd = resolve(import.meta.dirname, "..");
  if (!existsSync(resolve(cwd, ".git"))) return "main";
  try {
    return execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "main";
  }
}

import { catalog, studio, artwork } from "./studio-catalog.js";
const source = JSON.stringify(catalog, null, 2);
export default {
  plugins: [
    {
      name: "task-library-json",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url?.split("?")[0] !== server.config.base + "library.json") return next();
          res.setHeader("Content-Type", "application/json");
          res.end(source);
        });
      },
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "library.json", source });
      },
    },
  ],
  define: {
    __ARTWORK__: JSON.stringify(artwork),
    __STUDIO_CATALOG__: JSON.stringify(studio),
    "import.meta.env.VITE_SOURCE_REF": JSON.stringify(sourceRevision()),
  },
};
