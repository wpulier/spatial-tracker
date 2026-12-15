#!/usr/bin/env node
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import { testExperiment } from "./experiments.js";
import { evaluate } from "./eval.js";

const [command, ...args] = process.argv.slice(2);
const files = args.filter((a) => a !== "--json");
if (command !== "eval" || files.length === 0) {
  console.log("Usage: spatial-tracker eval <fixture.json|fixture.mjs> ... [--json]");
  process.exitCode = command === "--help" ? 0 : 2;
} else {
  try {
    const results = [];
    for (const file of files) {
      const url = pathToFileURL(resolve(file));
      const data = file.endsWith(".json")
        ? JSON.parse(await readFile(url, "utf8"))
        : (await import(url.href)).default;
      for (const fixture of [data].flat()) {
        if (fixture?.type === "spatial-experiment") {
          const checks = testExperiment(fixture);
          if (!checks.length) throw new Error("No experiment tests found");
          results.push(...checks);
        } else results.push(evaluate(fixture));
      }
    }
    if (!results.length) throw new Error("No fixtures found");
    if (args.includes("--json")) console.log(JSON.stringify(results, null, 2));
    else for (const r of results) console.log(r.pass ? "PASS" : "FAIL", r.name, ...r.failures);
    process.exitCode = results.every((r) => r.pass) ? 0 : 1;
  } catch (err) {
    console.error(err.message);
    process.exitCode = 2;
  }
}
