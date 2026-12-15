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

export default {
  define: { "import.meta.env.VITE_SOURCE_REF": JSON.stringify(sourceRevision()) },
};
