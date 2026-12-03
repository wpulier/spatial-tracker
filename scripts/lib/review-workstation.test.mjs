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

test("the page runs for a scorer that reports IN without OUT, and shows only the columns it has", async () => {
  const { Window } = await import("happy-dom");
  const data = {
    name: "drag",
    generatedAt: "2026-12-03T00:00:00Z",
    topK: 1,
    leaderboard: [{ rank: 1, modelId: "as-recorded", grade: "F", meanCompositeScore: 35, minCompositeScore: 35 }],
    scenarios: [
      {
        id: "c",
        label: "c",
        durationSec: 10,
        originalVideoRel: null,
        gold: { locked: true },
        idealSegments: [{ state: "grab", idealInSec: 1, idealOutSec: 2 }],
        runs: [
          {
            rank: 1, modelId: "as-recorded", grade: "F", compositeScore: 35, videoRel: null, actualSegments: [],
            inOutRows: [{ segId: "WIN-01", state: "grab", isActiveEvent: true, idealInSec: 1, idealOutSec: 2, actualInSec: 1.1, actualOutSec: null, inDeltaMs: 100, outDeltaMs: null, verdict: "MATCH" }],
            spuriousSegments: [], selectEvents: [], ticks: [], curves: [],
          },
        ],
      },
    ],
  };
  const window = new Window({ url: "http://127.0.0.1/review.html", settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
  const errors = [];
  window.addEventListener("error", (e) => errors.push(String(e.error || e.message)));
  window.document.write(renderReviewWorkstation(data));
  await window.happyDOM.waitUntilComplete();
  const d = window.document;
  try {
    assert.deepEqual(errors, []);
    assert.equal(d.getElementById("timeReadout").textContent, "0.00 / 10.00 s");
    assert.match(d.getElementById("inOutTable").textContent, /1\.10 s → —/);
    const cols = [...d.querySelectorAll("#leaderboardTable th")].map((t) => t.textContent);
    assert.deepEqual(cols, ["Rank", "Run", "Grade", "Mean score", "Worst clip"]);
  } finally {
    await window.happyDOM.close();
  }
});

test("a study with no recordings shows no empty workstation", async () => {
  const { Window } = await import("happy-dom");
  const window = new Window({ url: "http://127.0.0.1/index.html", settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
  const errors = [];
  window.addEventListener("error", (e) => errors.push(String(e.error || e.message)));
  window.document.write(renderReviewWorkstation({ name: "empty", generatedAt: "x", leaderboard: [], scenarios: [] }, { headerHtml: '<header class="hero"><h1>Study</h1></header>' }));
  await window.happyDOM.waitUntilComplete();
  try {
    assert.deepEqual(errors, []);
    assert.equal(window.document.querySelector("main.ws").hidden, true);
  } finally {
    await window.happyDOM.close();
  }
});
