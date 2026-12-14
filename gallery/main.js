import { createTracker, createInteraction } from "../web/dist/index.js";
import { evaluate } from "../web/dist/eval.js";
import { library, interaction, tests } from "../web/recipes/library.mjs";
import { sample, draw } from "./draw.js";
import librarySource from "../web/recipes/library.mjs?raw";
import guide from "../skills/spatial-tracker/references/integration.md?raw";

const $ = (selector) => document.querySelector(selector);
const stage = $(".stage canvas"),
  range = $(".setting input"),
  idea = $("#idea");
let item, settings, step, tracker, paused, current, time, last, state, previousPrompt;
const thumbnails = [];
const archive = new URL("spatial-tracker-1.0.0.tgz", location.href).href;
const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
const registry = !local && import.meta.env.VITE_NPM_RELEASE === "1.0.0";
const install = registry ? "spatial-tracker@1.0.0" : archive;
if (!registry) $("#install code").textContent = local ? "Copy local install command" : "Copy install command";
$(".row .mono").textContent = "01 — " + String(library.length).padStart(2, "0");
const github = "https://github.com/wpulier/spatial-tracker";
function refresh() {
  state = { count: 0 };
  settings = Number(range.value);
  $("#value").textContent = settings + "%";
  $("#results").textContent = "";
  step = createInteraction(interaction(item, settings));
}
function display(frame) {
  current = frame;
  const events = step(frame);
  state.count += events.filter((event) => event.action === item.action).length;
  draw(stage, item, frame, settings, state);
  const route = frame.routingStatus?.[item.capability];
  $("#mode").dataset.state = route?.state ?? "";
  const seen = frame.hands?.length || frame.face || frame.pose;
  const active = item.gesture ? item.gesture(frame, settings / 100) : frame.zones?.pad?.inside;
  $("#readout").textContent = !seen ? "Waiting for tracking" : active ? item.action : "Tracking";
  const latency = Number.isFinite(route?.latencyMs) ? Math.round(route.latencyMs) + " ms · " : "";
  $("#counter").textContent = latency + "Events / " + String(state.count).padStart(2, "0");
  if (tracker)
    $("#cue").textContent = route?.state === "unavailable" ? route.reason || "Model unavailable" : item.cue;
}
function stop() {
  tracker?.dispose();
  tracker = null;
  $("#camera").textContent = "Try my camera";
  $("#mode").textContent = "Synthetic demo";
  $("#pause").hidden = false;
  $("#cue").textContent = item?.cue ?? "";
  refresh();
  display(sample(item.id, time));
}
function setPause(value) {
  paused = value;
  $("#pause").textContent = paused ? "▶" : "Ⅱ";
  $("#pause").setAttribute("aria-label", paused ? "Play demo" : "Pause demo");
}
function select(next) {
  item = next;
  range.value = item.initial;
  $("#title").textContent = item.title;
  $("#setting").textContent = item.setting;
  $("#check-title").textContent = item.title + " · " + item.category;
  $("#limitation").textContent = item.failure;
  $("#requirements").textContent =
    "Live mode requires a webcam and WebGL in desktop Chrome. Runs locally with no inference fee.";
  const line = librarySource.split("\n").findIndex((row) => row.includes('id: "' + item.id + '"')) + 1;
  $("#source").href = github + "/blob/main/web/recipes/library.mjs#L" + line;
  if (!idea.value || idea.value === previousPrompt) idea.value = item.task;
  previousPrompt = item.task;
  thumbnails.forEach(({ button, recipe }) => button.setAttribute("aria-pressed", String(item === recipe)));
  time = 1800;
  setPause(matchMedia("(prefers-reduced-motion: reduce)").matches);
  stop();
}
for (const recipe of library) {
  const button = document.createElement("button");
  const canvas = document.createElement("canvas");
  const title = document.createElement("strong");
  const label = document.createElement("small");
  title.textContent = recipe.title;
  label.textContent = recipe.category;
  button.append(canvas, title, label);
  button.onclick = () => {
    select(recipe);
    history.replaceState(null, "", "#" + recipe.id);
    if ($(".stage").getBoundingClientRect().top < 0) $("aside").scrollIntoView({ block: "start" });
  };
  $("#list").append(button);
  thumbnails.push({ canvas, button, recipe });
}
function resize() {
  for (const { canvas, recipe } of thumbnails) {
    const t =
      { "air-cursor": 2800, "custom-gesture": 200, "motion-mirror": 2100, "interactive-zones": 2550 }[
        recipe.id
      ] ?? 800;
    draw(canvas, recipe, sample(recipe.id, t), recipe.initial, { count: 3 }, true);
  }
  if (current) draw(stage, item, current, settings, state);
}
select(library.find((r) => location.hash === "#" + r.id) ?? library[0]);
new ResizeObserver(resize).observe($("body"));
resize();
function tick(t) {
  if (!tracker && !paused && !document.hidden && t - last >= 1000 / 30) {
    time += Math.min(60, t - last);
    display(sample(item.id, time));
    last = t;
  } else if (!last || tracker || paused) last = t;
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
$("#pause").onclick = () => setPause(!paused);
range.oninput = () => {
  refresh();
  if (current) display(current);
};
$("#camera").onclick = async () => {
  if (tracker) return stop();
  refresh();
  $("#mode").textContent = "Starting camera";
  $("#camera").textContent = "Stop camera";
  $("#pause").hidden = true;
  $("#cue").textContent = "Allow camera access to start. Video stays on this device.";
  const active = createTracker({ capabilities: [item.capability] });
  tracker = active;
  active.subscribe((frame) => {
    if (tracker === active) display(frame);
  });
  try {
    await active.start();
    if (tracker === active) $("#mode").textContent = "Live camera";
  } catch (error) {
    if (tracker !== active) return;
    stop();
    $("#cue").textContent = "Camera unavailable. " + error.message;
  }
};
addEventListener("pagehide", () => {
  if (tracker) stop();
});
$("#test").onclick = () => {
  const results = tests(item, settings).map(evaluate);
  $("#results").textContent =
    results.map((r) => (r.pass ? "✓ " : "✗ ") + r.name).join("    ") +
    "\nSynthetic signal checks only. Camera accuracy requires real footage.";
};
let timer;
async function copy(text, notice) {
  try {
    await navigator.clipboard.writeText(text);
    $("#notice").textContent = notice;
    clearTimeout(timer);
    timer = setTimeout(() => ($("#notice").textContent = ""), 4200);
  } catch {
    $("#manual").value = text;
    $("dialog").showModal();
    $("#manual").select();
  }
}
$("#copy").onclick = () => {
  const request = idea.value.trim() || item.task;
  const prompt = [
    "Use Spatial Tracker to implement this in my existing web app.",
    request,
    ...(request === item.task
      ? [
          'Import getRecipe from "spatial-tracker/recipes". Use getRecipe("' +
            item.id +
            '", ' +
            settings +
            ') and wire the "' +
            item.action +
            '" action to this app.',
        ]
      : []),
    !registry
      ? guide
          .trim()
          .replace(
            /^.*?Read the installed/,
            "Use the app package manager to install " + archive + ". Read the installed",
          )
      : guide.trim(),
  ].join("\n\n");
  copy(prompt, "Prompt copied. Paste it into Codex or Claude Code.");
};
$("#snippet").onclick = async () => {
  const code = [
    'import { createTracker } from "spatial-tracker";',
    'import { getRecipe } from "spatial-tracker/recipes";',
    "",
    "const tracker = createTracker({",
    '  ...getRecipe("' + item.id + '", ' + settings + "),",
    '  actions: { "' + item.action + '": (frame, event) => console.log(event, frame.timestampMs) },',
    "});",
    "// Connect tracker.start() to a button and handle permission errors.",
    "// Call tracker.stop() to pause or tracker.dispose() on teardown.",
  ].join("\n");
  await copy(code, "Recipe copied.");
  $("#results").textContent = "Use the snippet in your app and replace console.log with your own action.";
};
$("#install").onclick = () => copy("npm install " + install, "Install command copied.");
