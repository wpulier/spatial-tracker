import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { decodeExperiment } from "../../gallery/experiment-data.js";

export async function checkExperiments(page, home, live = false) {
  await page.goto(home);
  await page.click("[data-page=build]");
  await page.locator("#rule").waitFor();
  assert.match(await page.textContent("#case-summary"), /3 \/ 3 passed/);
  const rule = "hands.pinch > 0.8 && abs(face.yaw) <= 10 && geometry.lines > 5";
  await page.fill("#rule", rule);
  assert.match(await page.textContent("#rule-error"), /disabled/);
  assert.equal(await page.isDisabled("#experiment-share"), true);
  await page.click('#model-choices [data-model="geometry"]');
  assert.equal(await page.isDisabled("#experiment-share"), false);
  await page.fill("#lab-name", "Custom stack · α");
  await page.fill("#event-name", "take-photo");
  await page.fill("#hold", "225");
  await page.click("#run-cases");
  assert.match(await page.textContent("#case-summary"), /2 \/ 3 passed/);
  await page.click("#experiment-submit");
  assert.equal(await page.isVisible("#issue"), false);
  await page.keyboard.press("Escape");
  await page.locator("#case-list article").first().getByLabel("geometry.lines").fill("8");
  await page.click("#run-cases");
  assert.match(await page.textContent("#case-summary"), /3 \/ 3 passed/);
  const download = page.waitForEvent("download");
  await page.click("#export-json");
  const data = JSON.parse(await readFile(await (await download).path(), "utf8"));
  assert.deepEqual(data.models, ["hands", "face", "geometry"]);
  assert.equal(data.tests[0].steps[0].values["geometry.lines"], 8);
  assert.equal(data.event, "take-photo");
  assert.equal(data.holdMs, 225);
  await page.click("#experiment-share");
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.deepEqual(decodeExperiment(link), data);
  await page.goto(link);
  await page.locator("#rule").waitFor();
  assert.equal(await page.inputValue("#rule"), rule);
  await page.click("#experiment-submit");
  const issue = new URL(await page.getAttribute("#issue", "href"));
  const body = issue.searchParams.get("body");
  assert.ok(body.includes("https://wpulier.github.io/spatial-tracker/?experiment="));
  await page.keyboard.press("Escape");
  await page.click("#new-lab");
  await page.click("#import-lab");
  await page.fill("#json-source", JSON.stringify(data));
  await page.click("#load-json");
  assert.equal(await page.inputValue("#lab-name"), data.name);
  await page.click("#new-lab");
  await page.route("https://api.github.com/search/issues**", (route) =>
    route.fulfill({
      json: {
        items: [
          { number: 1, title: "[Stack] Main", body },
          { number: 2, title: "[Stack] Bad", body: body.replace("?experiment=", "?experiment=---") },
        ],
      },
    }),
  );
  await page.click("nav [data-page=community]");
  await page.locator("#shared a").first().waitFor();
  assert.equal(await page.locator("#shared > div").count(), 1);
  await page.locator("#shared a").first().click();
  await page.locator("#rule").waitFor();
  assert.equal(await page.inputValue("#rule"), rule);
  assert.match(await page.textContent("#case-summary"), /3 \/ 3 passed/);
  await page.setViewportSize({ width: 360, height: 780 });
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  await page.goto(home + "?experiment=bad");
  await page.locator("#link-problem").waitFor();
  assert.equal(await page.isVisible("#link-problem"), true);
  assert.equal(await page.textContent("#lab-mode"), "Synthetic signals");
  if (live) {
    await page.click("#lab-camera");
    await page.waitForFunction(
      () => document.querySelectorAll('#routes span[data-state="live"]').length === 2,
      null,
      { timeout: 90000 },
    );
    await page.click("#lab-camera");
  }
  console.log("Experiment editing, fail/repair, export, link round-trip, remix and mobile layout passed");
}
