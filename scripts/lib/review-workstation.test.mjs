import assert from "node:assert/strict";
import test from "node:test";
import { renderReviewWorkstation } from "./review-workstation.mjs";

const telescopeShaped = {
  name: "Suite </script><script>alert(1)</script>",
  generatedAt: "2026-12-02T00:00:00Z",
  topK: 2,
  leaderboard: [{ rank: 1, modelId: "backend:apple-vision-hands", meanCompositeScore: 88.1, minCompositeScore: 88.1 }],
  scenarios: [
    {
      id: "clip-a",
      label: "Clip A",
      durationSec: 10,
      originalVideoRel: "media/a.mp4",
      idealSegments: [{ state: "pinch", idealInSec: 1, idealOutSec: 2 }],
      runs: [{ rank: 1, modelId: "m", compositeScore: 88.1, actualSegments: [], inOutRows: [], selectEvents: [], skyCurve: [[0, 76, 180, 35, 0]] }],
    },
  ],
};

function embedded(html) {
  return JSON.parse(html.match(/const DATA = (\{[\s\S]*?\});\nlet curScenarioIdx/)[1]);
}

test("renders telescope's review payload unchanged, with every workstation section", () => {
  const html = renderReviewWorkstation(telescopeShaped);
  assert.deepEqual(embedded(html), telescopeShaped);
  for (const id of ["vidOrig", "vidOverlay", "leaderboardTable", "timelineLanes", "skyChartWrap", "inOutGantt", "inOutTable", "goalGateCard"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
});

test("data can't break out of the script tag, and the header slot is filled once", () => {
  const html = renderReviewWorkstation(telescopeShaped, { headerHtml: '<section class="card">Study header</section>' });
  assert.equal(html.split("</script>").length - 1, 1, "only the page's own closing tag");
  assert.ok(html.includes('<section class="card">Study header</section>'));
  assert.ok(!html.includes("<!--__WORKSTATION_HEADER__-->"));
});

test("a study clip whose gold isn't locked carries no runs and a note instead", () => {
  const blind = { ...telescopeShaped, scenarios: [{ ...telescopeShaped.scenarios[0], gold: { locked: false, noteHtml: "Not gold yet" }, idealSegments: [], runs: [] }] };
  const data = embedded(renderReviewWorkstation(blind));
  assert.equal(data.scenarios[0].gold.locked, false);
  assert.deepEqual(data.scenarios[0].runs, []);
});
