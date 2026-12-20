import { checkExperiments } from "./experiment-smoke.mjs";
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
  await page.waitForSelector(".card");
  const catalog = await (await page.request.get(origin + base + "library.json")).json();
  assert.equal(catalog.tasks.length, 23);
  assert.equal(await page.locator(".card").count(), catalog.categories.length);
  assert.equal(catalog.categories.length, 20);
  assert.equal(catalog.categories.flatMap((c) => c.models).length, 106);
  assert.equal(catalog.categories.flatMap((c) => c.views).length, 51);
  assert.equal(new Set(catalog.engines.map((m) => m.id)).size, 105);
  assert.equal(catalog.discover.flatMap((g) => g.cards).length, 24);
  assert.equal(catalog.stacks.length, 20);
  for (const c of catalog.categories) {
    assert.equal(await page.locator('.card[href="#category/' + c.id + '"]').count(), 1);
  }
  assert.ok(!requests.some((url) => !url.startsWith(origin) && !url.startsWith("data:")));
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  }
  await page.click('[data-filter="human"]');
  assert.equal(await page.locator(".card").count(), 4);
  await page.click('.card[href="#category/hands"]');
  await page.waitForSelector('[data-engine="browser:mediapipe-holistic"]');
  await page.click('[href="#category/hands/hands:cursor"]');
  await page.waitForSelector(".support");
  await page.click('[data-engine="backend:wilor-mini"]');
  await page.waitForSelector(".key");
  await page.click("[data-studio-ai]");
  await page.click('[data-format="json"]');
  assert.equal(JSON.parse(await page.inputValue("textarea")).engine, "backend:wilor-mini");
  await page.click('[data-action="dismiss"]');
  await page.click('nav [href="#models"]');
  await page.waitForSelector("#runtime");
  for (const source of ["external", "browser", "hub"]) {
    await page.selectOption("#runtime", source);
    const ids = await page
      .locator("[data-engine]")
      .evaluateAll((rows) => rows.map((row) => row.dataset.engine));
    assert.deepEqual(
      ids,
      catalog.engines.filter((m) => m.sourceType === source).map((m) => m.id),
    );
  }
  const manifest = JSON.parse(await readFile("manifest/spatial-tracker-manifest.json", "utf8"));
  assert.deepEqual(catalog.downloads.map((d) => d.key).sort(), Object.keys(manifest.downloadKeys).sort());
  for (const [key, file] of Object.entries(manifest.downloadKeys)) {
    const records = [
      ...catalog.engines.flatMap((m) => m.files),
      ...catalog.references.map((r) => r.file).filter(Boolean),
    ];
    assert.deepEqual(
      records.filter((d) => d.key === key).map((d) => d.filename),
      [file.filename],
    );
  }
  await page.click('nav [href="#references"]');
  await page.waitForSelector("[data-reference]");
  assert.equal(await page.locator("[data-reference]").count(), catalog.references.length);
  assert.ok(catalog.references.length >= 80);
  await page.fill("#search", "skateformer_online.onnx");
  await page.click('[data-reference="skateformer-online"]');
  await page.waitForSelector('h1:text-is("SkateFormer Online")');
  assert.equal(await page.locator('a[href^="http://127.0.0.1"]').count(), 0);
  await page.click('nav [href="#references"]');
  await page.click('[data-reference="pose-landmarker-heavy"]');
  await page.click("[data-compare-model]");
  await page.waitForSelector('[data-pick="0"]');
  assert.equal(await page.inputValue('[data-pick="0"]'), "3");
  await page.click('nav [href="#models"]');
  await page.waitForSelector("#runtime");
  // Check each selectable route against the published data without loading models or the local Hub.
  const reviewed = await page.evaluate((data) => {
    const visit = (path) => {
      history.replaceState(null, "", path);
      dispatchEvent(new HashChangeEvent("hashchange"));
      const ai = document.querySelector("[data-studio-ai]");
      if (!ai || !document.querySelector("main h1")) throw Error("Missing detail or AI action " + path);
      ai.click();
      document.querySelector("[data-format=json]").click();
      const request = JSON.parse(document.querySelector("dialog textarea").value);
      document.querySelector("[data-action=dismiss]").click();
      return request;
    };
    for (const c of data.categories) {
      if (visit(c.page).category !== c.id) throw Error(c.id);
      const actual = [...document.querySelectorAll("[data-engine]")].map((e) => e.dataset.engine);
      if (JSON.stringify(actual) !== JSON.stringify(c.models)) throw Error("Model mismatch " + c.id);
      for (const v of c.views) {
        if (visit(c.page + "/" + v.id).view.id !== v.id) throw Error(v.id);
        const statuses = [...document.querySelectorAll(".engine-row .support")].map((e) => e.textContent);
        if (JSON.stringify(statuses) !== JSON.stringify(c.models.map((id) => v.support[id])))
          throw Error("Support mismatch " + v.id);
      }
    }
    for (const r of data.references) {
      const q = visit(r.page);
      if (q.id !== r.id || q.kind !== "reference" || q.source !== r.source || q.referenceType !== r.kind)
        throw Error(r.id);
    }
    for (const s of [...data.stacks, ...data.discover.flatMap((g) => g.cards)])
      if (visit(s.page).id !== s.id) throw Error(s.id);
    if (visit(data.custom.page).input !== "external:ingest") throw Error("Missing custom input");
    return data.engines.map((m) => visit(m.page).engine);
  }, catalog);
  assert.deepEqual(
    reviewed,
    catalog.engines.map((m) => m.id),
  );
  await page.click('nav [href="#guides"]');
  await page.waitForSelector('[data-filter="Audio"]');
  assert.equal(await page.locator(".card").count(), catalog.tasks.length);
  await page.click('[data-filter="Audio"]');
  assert.equal(await page.locator(".card").count(), 3);
  await page.fill("#search", "track wrists");
  await page.click('.card[href="#pose_landmarker"]');
  await page.waitForSelector("#run:enabled");
  await page.click('[data-action="mark"]');
  await page.click('[data-action="ai"]');
  await page.click('[data-format="json"]');
  const handoff = JSON.parse(await page.inputValue("textarea"));
  assert.equal(handoff.id, "pose_landmarker");
  assert.equal(handoff.settings.length, 2);
  assert.equal(handoff.media, null);
  assert.ok(handoff.bookmark);
  await page.click('[data-action="dismiss"]');
  await page.click('nav [href="#models"]');
  await page.waitForSelector("[data-engine]");
  assert.equal(await page.locator("[data-engine]").count(), catalog.engines.length);
  await page.goto(origin + base + "?mode=recipes");
  await page.waitForSelector("#list a");
  assert.equal(await page.locator("#list a").count(), library.length);
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor),
    "rgb(255, 255, 255)",
  );
  assert.equal(await page.isVisible("#classic"), false);
  assert.equal(await page.locator("#rule").count(), 0);
  assert.ok(!requests.some((url) => url.includes("/lab-") || url.includes("/recipe-")));
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    assert.deepEqual(await page.locator("nav a:visible").allTextContents(), ["Recipes", "Community", "Docs"]);
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth), true);
  }
  await page.click("nav [data-page=docs]");
  await page.locator("#docs:visible").waitFor();
  assert.match(
    await page.getAttribute("#docs [data-path='tree/web']", "href"),
    /github.com\/wpulier\/spatial-tracker\/tree\/.+\/web/,
  );
  await page.click("#copy-setup");
  const setup = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(setup, /^git clone https:\/\/github.com\/wpulier\/spatial-tracker\.git\ncd spatial-tracker\n/);
  assert.ok(setup.endsWith("npm ci\nnpm run dev"));
  if (process.env.VITE_SOURCE_REF)
    assert.ok(setup.includes("git switch --detach " + process.env.VITE_SOURCE_REF));
  await page.click("#docs .guide a");
  await page.locator("#title").waitFor();
  assert.equal(await page.textContent("#title"), "Air Cursor");
  await page.click(".back");
  for (const recipe of library) {
    await page
      .locator("#list")
      .getByRole("link", { name: new RegExp(recipe.title) })
      .click();
    await page.locator("#title").waitFor();
    assert.equal(await page.locator("#title").textContent(), recipe.title);
    await page.locator("#snippet").click();
    const snippet = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(snippet.includes('getRecipe("' + recipe.id + '", ' + recipe.initial + ")"));
    await page.locator("#test").click();
    assert.equal((await page.locator("#results").textContent()).split("✓").length, 3);
    await page.click(".back");
  }
  await page
    .locator("#list")
    .getByRole("link", { name: /Custom Gesture/ })
    .click();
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
  // The link and the submission carry only the chosen controls. No camera or private prompt.
  await page.selectOption("#trigger", "motion-mirror");
  await page.selectOption("#effect", "slide");
  await page.fill(".setting input", "64");
  await page.click("#share");
  const sharedURL = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(sharedURL, origin + base + "?stack=motion-mirror&level=64&effect=slide");
  await page.click("#submit");
  const issue = new URL(await page.locator("#issue").getAttribute("href"));
  assert.equal(issue.origin + issue.pathname, "https://github.com/wpulier/spatial-tracker/issues/new");
  const body = issue.searchParams.get("body");
  assert.ok(
    body.includes("https://wpulier.github.io/spatial-tracker/?stack=motion-mirror&level=64&effect=slide"),
  );
  assert.ok(!body.includes("Turn pages with my head"));
  assert.match(body, /Raise height: 64%/);
  await page.keyboard.press("Escape");
  await page.goto(sharedURL);
  await page.locator("#trigger").waitFor();
  assert.equal(await page.inputValue("#trigger"), "motion-mirror");
  assert.equal(await page.inputValue("#effect"), "slide");
  assert.equal(await page.inputValue(".setting input"), "64");
  assert.equal(await page.textContent("#mode"), "Synthetic demo");
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth), true);
  await page.click("#reset");
  await page.route("https://api.github.com/search/issues**", (route) =>
    route.fulfill({
      json: {
        items: [
          { number: 12, title: issue.searchParams.get("title"), body },
          { number: 13, title: "[Stack] bad", body: body.replace("effect=slide", "effect=code") },
        ],
      },
    }),
  );
  await page.click("nav [data-page=community]");
  await page.locator("#shared a").first().waitFor();
  assert.equal(await page.locator("#shared > div").count(), 1);
  assert.equal(await page.locator("#remixes a").count(), 3);
  await page.locator("#shared a").first().click();
  await page.locator("#trigger").waitFor();
  assert.equal(await page.inputValue("#effect"), "slide");
  assert.equal(await page.inputValue(".setting input"), "64");
  await page.click("#snippet");
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /next-slide/);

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
    await page.goto(origin + base + "?mode=recipes");
    for (const recipe of library) {
      await page
        .locator("#list")
        .getByRole("link", { name: new RegExp(recipe.title) })
        .click();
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
      await page.click(".back");
    }
  }
  const lab = await browser.newPage({ permissions: ["clipboard-read", "clipboard-write"] });
  lab.on("pageerror", (err) => errors.push(err.message));
  await checkExperiments(lab, origin + base, Boolean(process.env.SPATIAL_MODEL_SMOKE));
  assert.deepEqual(errors, []);
  console.log("Gallery, six recipes, plugin execution, camera release and standalone network checks passed");
} finally {
  await browser.close();
  server.httpServer.close();
}
