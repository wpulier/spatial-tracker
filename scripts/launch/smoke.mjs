import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { readFile } from "node:fs/promises";
import { library } from "../../web/recipes/library.mjs";

const base = "/spatial-tracker/";
const server = await preview({ root: "gallery", base, preview: { host: "127.0.0.1", port: 0 } });
const origin = "http://127.0.0.1:" + server.httpServer.address().port;
const browser = await chromium.launch({
  args: [
    "--enable-unsafe-swiftshader",
    "--use-angle=swiftshader",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const errors = [],
    requests = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("request", (req) => requests.push(req.url()));
  await page.goto(origin + base);
  for (const recipe of library) {
    await page.getByRole("button", { name: new RegExp(recipe.title) }).click();
    assert.equal(await page.locator("#title").textContent(), recipe.title);
    await page.locator("#snippet").click();
    const snippet = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(snippet.includes('getRecipe("' + recipe.id + '", ' + recipe.initial + ")"));
    await page.locator("#test").click();
    assert.equal((await page.locator("#results").textContent()).split("✓").length, 3);
  }
  await page.getByRole("button", { name: /Custom Gesture/ }).click();
  await page.fill(".setting input", "72");
  await page.click("#copy");
  assert.match(
    await page.evaluate(() => navigator.clipboard.readText()),
    /getRecipe\("custom-gesture", 72\)/,
  );
  await page.click("#install");
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "npm install " + origin + base + "spatial-tracker-1.0.0.tgz",
  );
  const packed = await page.request.get(origin + base + "spatial-tracker-1.0.0.tgz");
  assert.deepEqual(await packed.body(), await readFile("spatial-tracker-1.0.0.tgz"));
  await page.fill("#idea", "Turn pages with my head");
  await page.click("#copy");
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /Turn pages with my head/);
  await page.setViewportSize({ width: 360, height: 780 });
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth), true);
  assert.ok(
    requests.every((url) => url.startsWith(origin + base) || url.startsWith("data:")),
    requests.join(" "),
  );
  // Load the actual distributable in a neutral page, independent of the gallery.
  await page.route(origin + "/check", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>consumer</title>" }),
  );
  await page.route(origin + "/sdk/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(5);
    assert.match(file, /^(recipes\/)?[\w.-]+\.m?js$/);
    await route.fulfill({ contentType: "text/javascript", body: await readFile("web/dist/" + file) });
  });
  await page.goto(origin + "/check");
  const result = await page.evaluate(async () => {
    const { createTracker } = await import("/sdk/index.js");
    const { light } = await import("/sdk/recipes/light.mjs");
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const streams = [];
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await original(constraints);
      streams.push(stream);
      return stream;
    };
    const tracker = createTracker({ capabilities: ["exposure"], plugins: [light] });
    const signal = new Promise((resolve) =>
      tracker.subscribe((frame) => {
        const light = frame.customOutputs?.exposure;
        if (light) resolve(light);
      }),
    );
    await Promise.all([tracker.start(), tracker.start()]);
    const lightValue = await Promise.race([
      signal,
      new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
    ]);
    tracker.stop();
    await tracker.start();
    tracker.dispose();
    return { lightValue, count: streams.length, closed: streams.every((s) => !s.active) };
  });
  assert.equal(result.lightValue?.engineId, "browser:exposure", JSON.stringify({ result, errors }));
  assert.equal(result.count, 2);
  assert.equal(result.closed, true);
  assert.ok(!requests.some((url) => /:877[01]|\/api\//.test(url)), requests.join(" "));
  if (process.env.SPATIAL_MODEL_SMOKE) {
    page.on("requestfailed", (req) => console.log(req.url(), req.failure()));
    page.on("response", (res) => {
      if (res.status() >= 400) console.log(res.url(), res.status());
    });
    await page.goto(origin + base);
    for (const recipe of library) {
      await page.getByRole("button", { name: new RegExp(recipe.title) }).click();
      await page.locator("#camera").click();
      await page.locator("#mode").getByText("Live camera").waitFor({ timeout: 10000 });
      await page.waitForFunction(
        () => ["live", "unavailable"].includes(document.querySelector("#mode").dataset.state),
        null,
        { timeout: 90000 },
      );
      assert.equal(
        await page.locator("#mode").getAttribute("data-state"),
        "live",
        await page.locator("#cue").textContent(),
      );
      await page.locator("#camera").click();
      console.log("Camera model passed", recipe.id);
    }
  }
  assert.deepEqual(errors, []);
  console.log("Gallery, six recipes, plugin execution, camera release and standalone network checks passed");
} finally {
  await browser.close();
  server.httpServer.close();
}
