import labHTML from "./lab.html?raw";
import { mountLab } from "./lab.js";
import { experimentURL, communityExperiment } from "./experiment-data.js";
import "./lab.css";
import { createTracker, createInteraction } from "../web/dist/index.js";
import { evaluate } from "../web/dist/eval.js";
import { library } from "../web/recipes/library.mjs";
import { sample, draw } from "./draw.js";
import {
  describe,
  effects,
  github,
  stackURL,
  parseStack,
  stackOptions,
  stackTests,
  snippet,
  submissionURL,
  browseURL,
  searchURL,
  fromSubmission,
} from "./stack.js";
import librarySource from "../web/recipes/library.mjs?raw";
import guide from "../skills/spatial-tracker/references/integration.md?raw";

const $ = (selector) => document.querySelector(selector);
const params = new URL(location.href).searchParams;
const classic =
  params.get("mode") === "recipes" ||
  params.has("stack") ||
  location.hash === "#recipes" ||
  library.some((entry) => location.hash === "#" + entry.id);
$("#classic").hidden = !classic;
if (!classic) $("#experiments").innerHTML = labHTML;
const stage = $(".stage canvas"),
  range = $(".setting input"),
  idea = $("#idea");
const trigger = $("#trigger"),
  effect = $("#effect");
const ref = import.meta.env.VITE_SOURCE_REF || "main";
for (const a of document.querySelectorAll("[data-path]")) {
  const [kind, ...path] = a.dataset.path.split("/");
  a.href = [github, kind, ref, ...path].join("/");
}
let stack, step, tracker, paused, current, time, last, state, previousPrompt;
const thumbnails = [];
const hosted = location.hostname === "wpulier.github.io" && /^[0-9a-f]{40}$/.test(ref);
const archive = new URL((hosted ? "sdk/" + ref + "/" : "") + "spatial-tracker-1.0.0.tgz", location.href).href;
const registry = import.meta.env.VITE_NPM_RELEASE === "1.0.0" && location.hostname === "wpulier.github.io";
const install = registry ? "spatial-tracker@1.0.0" : archive;
$(".row .mono").textContent = "01 — " + String(library.length).padStart(2, "0");
function refresh() {
  const { item, level, effect } = stack;
  state = { count: 0, effect };
  const { title, task } = describe(stack);
  $("#title").textContent = title;
  $("#value").textContent = level + "%";
  $("#check-title").textContent = title + " · " + item.category;
  $("#results").textContent = "";
  $("#code").textContent = "npm install " + install + "\n\n" + snippet(stack);
  if (!idea.value || idea.value === previousPrompt) idea.value = task;
  previousPrompt = task;
  step = createInteraction(stackOptions(stack));
}
function display(frame) {
  const { item, effect, level } = stack;
  current = frame;
  const events = step(frame);
  state.count += events.filter((event) => event.action === (effect || item.action)).length;
  draw(stage, item, frame, level, state);
  const route = frame.routingStatus?.[item.capability];
  $("#mode").dataset.state = route?.state ?? "";
  const seen = frame.hands?.length || frame.face || frame.pose;
  const active = item.gesture ? item.gesture(frame, level / 100) : frame.zones?.pad?.inside;
  $("#readout").textContent = !seen ? "Waiting for tracking" : active ? describe(stack).action : "Tracking";
  const latency = Number.isFinite(route?.latencyMs) ? Math.round(route.latencyMs) + " ms · " : "";
  $("#counter").textContent = latency + "Events / " + String(state.count).padStart(2, "0");
  if (tracker)
    $("#cue").textContent = route?.state === "unavailable" ? route.reason || "Model unavailable" : cue();
}
function cue() {
  return describe(stack).cue;
}
function stop() {
  tracker?.dispose();
  tracker = null;
  $("#camera").textContent = "Try my camera";
  $("#mode").textContent = "Synthetic demo";
  $("#pause").hidden = false;
  $("#cue").textContent = cue();
  refresh();
  display(sample(stack.item.id, time));
}
function setPause(value) {
  paused = value;
  $("#pause").textContent = paused ? "▶" : "Ⅱ";
  $("#pause").setAttribute("aria-label", paused ? "Play demo" : "Pause demo");
}
function syncURL() {
  history.replaceState(null, "", stackURL(stack, location.href));
}
function select(next) {
  stack = next;
  const { item, level } = stack;
  trigger.value = item.id;
  effect.replaceChildren(new Option(describe(stack).original, ""));
  for (const [key, action] of Object.entries(effects)) {
    if (action.label !== describe(stack).original || key === stack.effect)
      effect.add(new Option(action.label, key));
  }
  effect.value = stack.effect;
  range.value = level;
  $("#setting").textContent = item.setting;
  $("#limitation").textContent = item.failure;
  const line = librarySource.split("\n").findIndex((row) => row.includes('id: "' + item.id + '"')) + 1;
  $("#source").href = github + "/blob/" + ref + "/web/recipes/library.mjs#L" + line;
  thumbnails.forEach(({ button, recipe }) => button.setAttribute("aria-pressed", String(item === recipe)));
  time = 1800;
  setPause(matchMedia("(prefers-reduced-motion: reduce)").matches);
  stop();
}
function original(item) {
  return { item, level: item.initial, effect: "" };
}
function openStack(next) {
  select(next);
  syncURL();
  $("#builder").scrollIntoView({ block: "start" });
}
for (const recipe of library) {
  trigger.add(new Option(describe(original(recipe)).trigger, recipe.id));
  const button = document.createElement("button");
  const canvas = document.createElement("canvas");
  const title = document.createElement("strong");
  const label = document.createElement("small");
  title.textContent = recipe.title;
  label.textContent = recipe.category;
  button.append(canvas, title, label);
  button.onclick = () => openStack(original(recipe));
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
  if (current) draw(stage, stack.item, current, stack.level, state);
}
function readLink() {
  const next = parseStack(location.href) ?? original(library[0]);
  if (!stack || next.item !== stack.item || next.effect !== stack.effect || next.level !== stack.level)
    select(next);
}
if (classic) {
  readLink();
  addEventListener("popstate", readLink);
  new ResizeObserver(resize).observe($("body"));
  resize();
}
function tick(t) {
  if (!tracker && !paused && !document.hidden && t - last >= 1000 / 30) {
    time += Math.min(60, t - last);
    display(sample(stack.item.id, time));
    last = t;
  } else if (!last || tracker || paused) last = t;
  requestAnimationFrame(tick);
}
if (classic) requestAnimationFrame(tick);
$("#pause").onclick = () => setPause(!paused);
trigger.onchange = () => {
  const item = library.find((entry) => entry.id === trigger.value);
  select({
    ...original(item),
    effect: stack.effect === "slide" && item.id === "custom-gesture" ? "" : stack.effect,
  });
  syncURL();
};
function tune() {
  stack = { ...stack, level: Number(range.value), effect: effect.value };
  syncURL();
  refresh();
  $("#cue").textContent = cue();
  if (current) display(current);
}
range.oninput = tune;
effect.onchange = tune;
$("#reset").onclick = () => {
  select(original(stack.item));
  syncURL();
};
$("#camera").onclick = async () => {
  if (tracker) return stop();
  refresh();
  $("#mode").textContent = "Starting camera";
  $("#camera").textContent = "Stop camera";
  $("#pause").hidden = true;
  $("#cue").textContent = "Allow camera access to start. Video stays on this device.";
  const active = createTracker({ capabilities: [stack.item.capability] });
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
function check() {
  const results = stackTests(stack).map(evaluate);
  $("#results").textContent =
    results.map((r) => (r.pass ? "✓ " : "✗ ") + r.name).join("    ") +
    "\nSynthetic signal checks only. Camera accuracy requires real footage.";
  return results.every((r) => r.pass);
}
$("#test").onclick = check;
let timer;
async function copy(text, notice) {
  try {
    await navigator.clipboard.writeText(text);
    $("#notice").textContent = notice;
    clearTimeout(timer);
    timer = setTimeout(() => ($("#notice").textContent = ""), 4200);
  } catch {
    $("#manual").value = text;
    $("#clipboard").showModal();
    $("#manual").select();
  }
}
$("#share").onclick = () =>
  copy(stackURL(stack, location.href), "Stack link copied. Anyone with the link can try it.");
$("#copy").onclick = () => {
  const { item, level } = stack;
  const request = idea.value.trim() || describe(stack).task;
  const prompt = [
    "Use Spatial Tracker to implement this in my existing web app.",
    request,
    ...(request === describe(stack).task
      ? [
          'Import getRecipe from "spatial-tracker/recipes". Use getRecipe("' +
            item.id +
            '", ' +
            level +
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
$("#snippet").onclick = () => copy(snippet(stack), "JavaScript copied.");
$("#install").onclick = () => copy("npm install " + install, "Install command copied.");

$("#submit").onclick = $("#post").onclick = () => {
  const { trigger, action } = describe(stack);
  $("#summary").textContent = trigger + " → " + action + " · " + stack.item.setting + " " + stack.level + "%";
  const passed = check();
  $("#checks").textContent = passed
    ? "✓ Held once and empty scene checks passed on synthetic inputs."
    : "Review failed checks before sharing.";
  $("#issue").hidden = !passed;
  if (passed) $("#issue").href = submissionURL(stack);
  $("#submission").showModal();
};
const remixExperiment = classic ? null : mountLab({ copy, install });
$("#browse").href = browseURL;
$("#load").onclick = async () => {
  const button = $("#load"),
    status = $("#status"),
    list = $("#shared");
  button.disabled = true;
  status.textContent = "Checking GitHub…";
  try {
    const response = await fetch(searchURL, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("GitHub unavailable");
    const entries = (await response.json()).items
      .map((issue) => communityExperiment(issue) || fromSubmission(issue))
      .filter(Boolean);
    list.replaceChildren();
    for (const { stack: shared, experiment, number } of entries) {
      const row = document.createElement("div"),
        remix = document.createElement("button"),
        issue = document.createElement("a");
      if (experiment) {
        remix.textContent = experiment.name + " · " + experiment.models.join(" + ");
        remix.onclick = () =>
          remixExperiment
            ? remixExperiment(experiment)
            : location.assign(experimentURL(experiment, location.href));
      } else {
        remix.textContent = describe(shared).title + " · " + shared.level + "%";
        remix.onclick = () =>
          classic ? openStack(shared) : location.assign(stackURL(shared, location.href));
      }
      issue.textContent = "#" + number + " ↗";
      issue.href = github + "/issues/" + number;
      row.append(remix, issue);
      list.append(row);
    }
    status.textContent = entries.length
      ? "Select a stack to remix it."
      : "No shared stacks yet. Submit yours to start the collection.";
  } catch {
    status.textContent = "Couldn’t load stacks. Use Browse submissions to view them directly on GitHub.";
  } finally {
    button.disabled = false;
  }
};
