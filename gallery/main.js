import { library } from "../web/recipes/library.mjs";
import { sample, draw } from "./draw.js";
import { github, stackURL, parseStack, describe, browseURL, searchURL, fromSubmission } from "./stack.js";

const $ = (selector) => document.querySelector(selector);
const params = new URL(location.href).searchParams;
const ref = import.meta.env.VITE_SOURCE_REF || "main";
const hosted = location.hostname === "wpulier.github.io" && /^[0-9a-f]{40}$/.test(ref);
const archive = new URL((hosted ? "sdk/" + ref + "/" : "") + "spatial-tracker-1.0.0.tgz", location.href).href;
const registry = import.meta.env.VITE_NPM_RELEASE === "1.0.0" && location.hostname === "wpulier.github.io";
const install = registry ? "spatial-tracker@1.0.0" : archive;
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

function currentPage() {
  if (params.has("experiment")) return "build";
  if (params.has("stack") || location.hash === "#integrate" || parseStack(location.href)) return "recipe";
  // Maintain previously shared hash links, including the original builder shortcuts.
  if (location.hash === "#community") return "community";
  if (location.hash === "#docs") return "docs";
  if (["#test-lab", "#export-lab"].includes(location.hash)) return "build";
  const mode = params.get("mode");
  return ["build", "community", "docs"].includes(mode) ? mode : "recipes";
}

async function start() {
  const page = currentPage();
  const tab = page === "recipe" ? "recipes" : page;
  $(`[data-page="${tab}"]`).setAttribute("aria-current", "page");
  if (page !== "recipes") document.title = $(`[data-page="${tab}"]`).textContent + " · Spatial Tracker";
  if (location.hash === "#" + page && ["community", "docs", "recipes"].includes(page))
    history.replaceState(null, "", page === "recipes" ? "./" : "?mode=" + page);
  if (page === "build") {
    const { mountLab } = await import("./lab.js");
    mountLab({ copy, install });
    if (["#test-lab", "#export-lab"].includes(location.hash)) $(location.hash).scrollIntoView();
  } else if (page === "recipe") {
    const { mountRecipe } = await import("./recipe.js");
    $("#classic").hidden = false;
    mountRecipe({ ref, install, registry, copy });
    if (location.hash === "#integrate") $("#integrate").scrollIntoView();
  } else {
    $("#" + page).hidden = false;
    if (page === "recipes") showRecipes();
    if (page === "community") showCommunity();
    if (page === "docs") {
      const commands = [
        "git clone " + github + ".git",
        "cd spatial-tracker",
        ...(/^[0-9a-f]{40}$/.test(ref) ? ["git switch --detach " + ref] : []),
        "npm ci",
        "npm run dev",
      ].join("\n");
      $("#setup-commands").textContent = commands;
      $("#copy-setup").onclick = () => copy(commands, "Setup commands copied.");
      if (location.hash === "#local") $("#local").scrollIntoView();
    }
  }
  for (const a of document.querySelectorAll("[data-path]")) {
    const [kind, ...path] = a.dataset.path.split("/");
    a.href = [github, kind, ref, ...path].join("/");
  }
}
start();

function showRecipes() {
  const captions = {
    "air-cursor": "Pinch to pick up and drag a disc.",
    "infinite-canvas": "Spread your hands to zoom in.",
    "motion-mirror": "Raise an arm to light up your pose.",
    "head-controller": "Turn your head to steer left or right.",
    "interactive-zones": "Touch a virtual button with your fingertip.",
    "custom-gesture": "Open your palm to advance a slide.",
  };
  const frames = {
    "air-cursor": 2850,
    "infinite-canvas": 500,
    "motion-mirror": 2100,
    "head-controller": 130,
    "interactive-zones": 2160,
    "custom-gesture": 460,
  };
  for (const item of library) {
    const link = document.createElement("a");
    link.href = stackURL({ item, level: item.initial }, location.href);
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    const title = document.createElement("strong");
    title.textContent = item.title;
    const line = document.createElement("span");
    line.textContent = captions[item.id];
    link.append(canvas, title, line);
    $("#list").append(link);
    const start = frames[item.id] ?? 0;
    const render = (t) => draw(canvas, item, sample(item.id, t), item.initial, { count: 3 }, true);
    new ResizeObserver(() => render(start)).observe(canvas);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) continue;
    let animation;
    function animate() {
      if (animation) return;
      const now = performance.now();
      function tick(t) {
        render(start + t - now);
        animation = requestAnimationFrame(tick);
      }
      animation = requestAnimationFrame(tick);
    }
    function stop() {
      cancelAnimationFrame(animation);
      animation = null;
      render(start);
    }
    link.onmouseenter = link.onfocus = animate;
    link.onmouseleave = link.onblur = stop;
  }
}

function showCommunity() {
  $("#browse").href = browseURL;
  for (const [id, effect] of [
    ["motion-mirror", "slide"],
    ["head-controller", "light"],
    ["custom-gesture", "color"],
  ]) {
    const item = library.find((entry) => entry.id === id);
    const stack = { item, effect, level: item.initial };
    const link = document.createElement("a");
    link.href = stackURL(stack, location.href);
    link.textContent = describe(stack).title;
    $("#remixes").append(link);
  }
  $("#load").onclick = loadSubmissions;
  loadSubmissions();
}

async function loadSubmissions() {
  const button = $("#load"),
    status = $("#status"),
    list = $("#shared");
  button.disabled = true;
  status.textContent = "Checking GitHub…";
  try {
    const { communityExperiment, experimentURL } = await import("./experiment-data.js");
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
        remix = document.createElement("a"),
        issue = document.createElement("a");
      if (experiment) {
        remix.textContent = experiment.name + " · " + experiment.models.join(" + ");
        try {
          remix.href = experimentURL(experiment, location.href);
        } catch {
          continue;
        }
      } else {
        remix.textContent = describe(shared).title + " · " + shared.level + "%";
        remix.href = stackURL(shared, location.href);
      }
      issue.textContent = "#" + number + " ↗";
      issue.href = github + "/issues/" + number;
      row.append(remix, issue);
      list.append(row);
    }
    status.textContent = list.childElementCount
      ? "Select a submission to try it."
      : "No public submissions yet. Try a starter remix below.";
  } catch {
    status.textContent = "Couldn’t reach GitHub. Try again or open a starter remix below.";
  } finally {
    button.disabled = false;
  }
}
