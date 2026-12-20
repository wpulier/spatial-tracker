// Exercise the command a contributor runs instead of relying on prebuilt files.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";
import { chromium } from "playwright";

const windows = process.platform === "win32";
const child = spawn(process.execPath, [process.env.npm_execpath, "run", "dev", "--", "--host", "127.0.0.1"], {
  detached: !windows,
  stdio: ["ignore", "pipe", "inherit"],
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Gallery did not start in 90 seconds")), 90000);
    let output = "";
    child.on("error", reject);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("Development server exited early with code " + code));
    });
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      output += stripVTControlCharacters(chunk.toString());
      const local = output.match(/http:\/\/127\.0\.0\.1:\d+\/spatial-tracker\//);
      if (local) {
        clearTimeout(timer);
        resolve(local[0]);
      }
    });
  });
  browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector(".card");
  assert.equal(await page.locator(".card").count(), 23);
  assert.equal((await (await page.request.get(url + "library.json")).json()).tasks.length, 23);
  await page.click('nav [href="?mode=recipes"]');
  await page.locator("#list a").first().click();
  await page.click("#test");
  assert.match(await page.textContent("#results"), /✓ Air Cursor/);
  if (existsSync(".git")) {
    const ref =
      process.env.VITE_SOURCE_REF || execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    assert.ok((await page.getAttribute("#source", "href")).includes("/blob/" + ref + "/"));
    await page.click("[data-page=docs]");
    await page.waitForSelector("#setup-commands");
    if (/^[0-9a-f]{40}$/.test(ref))
      assert.ok((await page.textContent("#setup-commands")).includes("git switch --detach " + ref));
  }
  await page.click("[data-page=build]");
  await page.waitForSelector("#case-summary");
  assert.match(await page.textContent("#case-summary"), /3 \/ 3 passed/);
  const archive = "spatial-tracker-1.0.0.tgz";
  const response = await page.request.get(url + archive);
  assert.equal(response.status(), 200);
  assert.deepEqual(await response.body(), await readFile(archive));
  assert.deepEqual(errors, []);
  console.log("Local startup, recipe, builder and SDK archive passed.");
} finally {
  if (child.pid && child.exitCode === null) {
    if (windows) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
    else process.kill(-child.pid, "SIGTERM");
  }
  await browser?.close();
}
