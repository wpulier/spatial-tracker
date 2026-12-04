import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PY = fs.existsSync(path.join(ROOT, ".venv-tracker/bin/python3")) ? path.join(ROOT, ".venv-tracker/bin/python3") : "python3";

/** The labelling page as the hub renders it (service/datasets/label_page.py). */
function renderPage(eventsDoc) {
  const code = `import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "service"))})
from datasets.label_page import render_label_page
print(render_label_page(clip_id="c1", title="Take 1", video_url="playback.mp4", raw_file="raw.webm", kinds=["grab", "aim", "unclear"],
  events_doc=json.loads(sys.argv[1]), how_to=None, status="INCOMPLETE", fps=30, duration_sec=10.0, contiguous=True))`;
  return execFileSync(PY, ["-c", code, JSON.stringify(eventsDoc)], { encoding: "utf8" });
}

// The page animates the playhead every frame, so it never goes idle: wait a moment instead of waitUntilComplete.
const settle = () => new Promise((r) => setTimeout(r, 30));

test("the labelling page trims to the usable footage: windows are clipped to it, gaps are counted inside it, and it is saved with the labels", async () => {
  const { Window } = await import("happy-dom");
  const window = new Window({ url: "http://127.0.0.1/label.html", settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
  const posted = [];
  window.fetch = async (url, init) => {
    if (init?.method === "POST") posted.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, summary: { clipStatus: { status: "INCOMPLETE", reasons: [], labelsLocked: false } } }) };
  };
  window.document.write(
    renderPage({
      draftedFrom: ["raw.webm"],
      windows: [
        { kind: "aim", startSec: 0, endSec: 2, confirmed: false },
        { kind: "grab", startSec: 2, endSec: 3, confirmed: false },
        { kind: "aim", startSec: 3, endSec: 10, confirmed: false },
      ],
    }),
  );
  await settle();
  const $ = (id) => window.document.getElementById(id);
  const v = $("v");
  assert.match($("usableTxt").textContent, /whole video/);
  // The lead-in (reaching for Record) and the lead-out (reaching for Stop) aren't judged.
  v.currentTime = 1.5;
  $("useFrom").click();
  v.currentTime = 8;
  $("useTo").click();
  assert.match($("usableTxt").textContent, /Judged 1\.500–8\.000 s/);
  assert.match($("gapsMsg").textContent, /Every second of the usable footage is labelled/);
  assert.equal(window.document.querySelectorAll("#tl .cut").length, 2, "the cut-off ends are shaded on the timeline");
  $("save").click();
  await settle();
  const doc = posted.at(-1);
  assert.deepEqual(doc.usable, { startSec: 1.5, endSec: 8 });
  assert.deepEqual(doc.windows.map((w) => [w.kind, w.startSec, w.endSec]), [["aim", 1.5, 2], ["grab", 2, 3], ["aim", 3, 8]]);
  // Back to the whole video: nothing is trimmed, and the saved labels say so.
  $("useAll").click();
  $("save").click();
  await settle();
  assert.equal(posted.at(-1).usable, undefined);
  await window.happyDOM.abort();
  window.close();
});
