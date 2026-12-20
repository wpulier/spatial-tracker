import "./library.css";
import shell from "./library.html?raw";
import {
  urls,
  engines,
  tasks,
  sources,
  spec,
  groups,
  label,
  pose,
  hand,
  options,
  comparisons,
} from "./library-data.js";
import { mountComparison, comparePanel } from "./compare.js";
const posters = import.meta.glob("./*.webp", { eager: true, import: "default" });
const images = Object.fromEntries(Object.entries(posters).map(([path, url]) => [path.slice(2, -5), url]));
document.body.innerHTML = shell;
document.body.hidden = false;
let disposeComparison;
const $ = (q) => document.querySelector(q);
const screenEl = $("#screen"),
  search = $("#search"),
  modal = $("#modal");
const icon = (d, size = 18) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const arrow = icon("M4 12h15m-5-5 5 5-5 5"),
  out = icon("M14 4h6v6m0-6L9 15m1-10H4v15h15v-6", 15);
const star = icon("M11 3c0 6-2 9-8 9 6 0 8 3 8 9 0-6 2-9 8-9-6 0-8-3-8-9ZM19 2v5m-2.5-2.5h5");
const codeLink = "https://github.com/wpulier/spatial-tracker";
const mp = "https://developers.google.com/edge/mediapipe/solutions";
const saved = {};
let current,
  route,
  filter = "All",
  registryFilter = "all",
  cat = "all";
const tag = (t) => `<span class="minor">${t}</span>`;
const navlink = (id, t, badge = "") =>
  `<a href="#${id}" ${route === id ? 'aria-current="page"' : ""}>${t}${badge ? tag(badge) : ""}</a>`;
const ext = (href, t) =>
  `<a class="jump" href="${href}" target="_blank" rel="noopener noreferrer">${t} ${out}</a>`;
const chips = (t) => `<div class="chips">${t.platforms.map((p) => `<span>${p}</span>`).join("")}</div>`;
const count = (n, word = "task") => `<span class="badge">${n} ${word}${n !== 1 ? "s" : ""}</span>`;
const crumb = (title = "") => `<div class="breadcrumb"><a href="#home">Task library</a>› ${title}</div>`;
const aiButton = (title = "Try with AI") =>
  `<button class="btn solid" data-action="ai">${star} ${title}</button>`;
const linkrow = (url, name, info, badge = "") =>
  `<a class="linkrow" href="${url}" ${url.startsWith("#") ? "" : 'target="_blank" rel="noopener noreferrer"'}><span><b>${name}</b><small>${info}</small></span>${badge ? tag(badge) : ""}${url.startsWith("#") ? arrow : out}</a>`;
function sidebar() {
  $("nav").innerHTML =
    `<section><b>Task library</b>${navlink("home", "Explore tasks")}${navlink("compare", "Compare models")}${navlink("models", "Model index", engines.length)}${navlink("agents", "For agents")}<a href="?mode=recipes">Interactive recipes</a></section>` +
    groups
      .map(
        (g) =>
          `<section><b>${g}</b>${tasks
            .filter((t) => t.group === g)
            .map((t) => navlink(t.id, t.title, options[t.id] ? "Compare" : ""))
            .join("")}</section>`,
      )
      .join("") +
    `<section><b>Resources</b>${navlink("tests", "About the tests")}<a href="?mode=build" data-page="build">Builder</a><a href="?mode=docs">SDK reference</a>${extNav(codeLink, "GitHub")}</section>`;
  if (current) {
    let a = $("nav [aria-current]");
    $("nav").scrollTop = Math.max(0, a.offsetTop - $("nav").clientHeight * 0.56);
  } else $("nav").scrollTop = 0;
}
const extNav = (u, t) => `<a href="${u}" target="_blank" rel="noopener">${t} ${out}</a>`;
function card(t) {
  return `<a class="card" href="#${t.id}"><div class="media"><img loading="${t.group === "Audio" ? "eager" : "lazy"}" src="${images[t.id]}" width="640" height="360" alt="">${options[t.id] ? '<span class="badge">Compare</span>' : ""}</div><div class="copy"><h3>${t.title}<span class="arrow">${arrow}</span></h3><p>${t.desc}</p>${chips(t)}</div></a>`;
}
const norm = (x) => String(x).toLowerCase().replace(/[-·_]/g, " ").trim();
const hit = (str) =>
  norm(search.value)
    .split(/\s+/)
    .every((w) => norm(str).includes(w));
function empty() {
  return '<div class="empty"><h2>No matches</h2><p>Try another task or model name.</p><button data-action="clear" class="btn">Clear filters</button></div>';
}
function home() {
  const list = tasks.filter((t) =>
    hit([t.title, t.terms, t.desc, t.group, ...t.platforms, "MediaPipe"].join(" ")),
  );
  const mc = engines.filter((m) => hit(m.join(" "))).length,
    hasQuery = !!search.value.trim();
  const items = (g) => list.filter((t) => g === "All" || t.group === g);
  const matches = items(filter);
  const canPair = filter === "All" && items("Decision").length === 1 && items("Retrieval").length === 2;
  screenEl.innerHTML = `<div class="headline"><h1>Explore the tasks</h1><p>Try a demo, compare models on your own files, or send a test to your AI.</p></div>
 <div class="filters" role="group" aria-label="Filter tasks">${["All", ...groups].map((g) => `<button aria-pressed="${g === filter}" data-filter="${g}">${g} <span>${items(g).length}</span></button>`).join("")}<a href="#compare" class="jump">Compare models ${arrow}</a></div>
 ${hasQuery && mc ? `<div style="margin-top:14px"><a class="jump" href="#models">View ${mc} matching model${mc !== 1 ? "s" : ""} ${arrow}</a></div>` : ""}
 ${
   matches.length
     ? `<div class="blocks">${groups
         .map((g) => {
           const subset = matches.filter((t) => t.group === g),
             pair = canPair && ["Decision", "Retrieval"].includes(g);
           return !subset.length
             ? ""
             : `<section class="section ${pair ? "pair" : ""}" style="--n:${subset.length}"><div class="sectitle"><h2>${g} ${count(subset.length)}</h2><p>${sources[g]}</p></div><div class="cards">${subset.map(card).join("")}</div></section>`;
         })
         .join("")}</div>`
     : hasQuery && mc && filter === "All"
       ? modelRows(engines.filter((m) => hit(m.join(" "))).slice(0, 6))
       : empty()
 }`;
}
function modelRows(items) {
  return items
    .map(
      ([id, group, title, run, tier, name]) =>
        `<button style="width:100%" class="linkrow" data-engine="${id}"><span><b>${title}</b><small>${label[group]} · ${run}</small></span>${tag(tier === "browser" ? "Browser" : run === "external" ? "External input" : tier === "downloadable" ? "Download" : tier === "exportable" ? "Export required" : "Local setup")}${arrow}</button>`,
    )
    .join("");
}
function models() {
  const matches = engines.filter(
    (m) =>
      hit(m.join(" ") + " " + label[m[1]]) &&
      (registryFilter === "all" || (registryFilter === "browser") === (m[4] === "browser")) &&
      (cat === "all" || cat === m[1]),
  );
  screenEl.innerHTML = `${crumb("Model index")}<h1 class="big">Model index</h1><p class="lede">Browse the browser and local engines in Spatial Tracker. Choose one to see its requirements and prepare an AI trial.</p>
 <div class="viewtools"><select aria-label="Source" id="runtime">${[
   ["all", "All sources"],
   ["browser", "Browser"],
   ["local", "Local Hub"],
 ]
   .map(([k, v]) => `<option value="${k}" ${k === registryFilter ? "selected" : ""}>${v}</option>`)
   .join(
     "",
   )}</select><select aria-label="Category" id="categories"><option value="all">All categories</option>${Object.entries(
   label,
 )
   .sort((a, b) => a[1].localeCompare(b[1]))
   .map(([k, v]) => `<option value="${k}" ${k === cat ? "selected" : ""}>${v}</option>`)
   .join(
     "",
   )}</select>${count(matches.length, "entry").replace("entrys", "entries")}<button class="plain" data-action="clear">Reset</button></div>
 <div class="note">Project registry · Availability depends on your device, dependencies and model files.</div>
 ${matches.length ? modelRows(matches) : empty()}`;
}

function detail(t) {
  const isCompare = !!options[t.id];
  const extra =
    t.id === pose
      ? linkrow(
          "https://github.com/tensorflow/tfjs-models/blob/master/pose-detection/README.md",
          "TensorFlow.js · MoveNet",
          "Compare the 17 shared body points by name.",
        ) +
        linkrow(
          "https://aifitnessapi.com/tools/pose-benchmark",
          "Pose benchmark",
          "Measure model speed on your own device.",
          "External test",
        )
      : t.id === hand
        ? linkrow(urls.gesture_recognizer[1], "Gesture Recognizer", "Hand joints plus sign recognition.") +
          linkrow(urls.holistic_landmarker[1], "Holistic Landmarker", "Track hands together with the body.")
        : "";
  const more = t.category
    ? `<button class="plain" data-category="${t.category}">Browse ${label[t.category].toLowerCase()} engines ${arrow}</button>`
    : "";
  const ct = `<div class="actions">${aiButton()}${isCompare ? `<button class="btn" data-action="switch">${t.id === pose ? "Compare hands" : "Compare pose"}</button>` : ""}</div>`;
  const platform = t.platforms.includes("Web");
  return `${crumb(t.group)}<div class="row"><h1 class="big">${t.title}</h1>${ct}</div><p class="lede">${t.desc}</p>
 ${isCompare ? comparePanel(t.id, images, (saved[t.id] ??= { picks: [0, 1] })) : `<div class="cols feature"><img width="640" src="${images[t.id]}" alt="MediaPipe example of ${t.title}"><div><h2 class="sub">Try the example</h2><p>${platform ? "Run Google’s interactive example in a new tab." : "Follow the MediaPipe sample using one of the supported platforms below."}</p>${chips(t)}<p style="margin-top:18px"><a class="btn" target="_blank" rel="noopener" href="${t.demo || t.url}">${platform ? "Launch demo" : "Open setup guide"} ${out}</a></p></div></div>`}
 <div class="cols"><div><h2 class="sub">What to test</h2><p>${t.test}</p><div class="info">${t.providerBenchmark ? `<h3>Google benchmark</h3><p>${t.providerBenchmark}</p><p>${ext(t.url, "View provider test")} · Timing only</p>` : "<h3>Test evidence</h3><p>No benchmark is attached. Use the example to check the behavior on your device.</p>"}<p><a class="jump" href="#tests">How to read results ${arrow}</a></p></div>${more}</div>
 <div><h2 class="sub">Sources &amp; examples</h2>${linkrow(t.url, "MediaPipe · " + t.title, platform ? "Interactive demo, model details and setup." : "Model details, setup and platform samples.")}${isCompare ? linkrow(t.demo, "Open Google demo", "Try the original interactive example.") : ""}${extra}${linkrow(platform ? "https://github.com/google-ai-edge/mediapipe-samples-web" : "https://github.com/google-ai-edge/mediapipe-samples", "Sample code on GitHub", "Review the original implementation.")}${linkrow(t.url + ".md.txt", "Agent reference", "Read the source instructions as Markdown.")}</div></div>`;
}
function compareStart() {
  return `${crumb("Compare models")}<h1 class="big">Compare models</h1><p class="lede">Inspect the same moment with two overlays. Run a sample or load a photo or video from your device.</p><div class="cols feature">${[pose, hand].map((id) => `<a class="card" href="#${id}"><div class="media"><img src="${images[id === pose ? "pullup" : "pinched"]}" alt=""></div><div class="copy"><h3>${id === pose ? "Track a pull-up" : "Detect a pinch"} ${arrow}</h3><p>${spec[id][2]}</p></div></a>`).join("")}</div><p class="note" style="margin-top:15px">The sample images are AI-generated. Your media stays in this tab.</p>`;
}
function agents() {
  return `${crumb("For agents")}<div class="wider"><h1 class="big">Try a task with your AI</h1>
 <p class="lede">Start with a question, choose a task, then copy the instructions into your coding agent. Your private files stay separate.</p>
 <div class="info"><h3>Example request</h3><p>“Show me where these models place the wrist during a pull-up. Keep the video local and show me which frames need a closer look.”</p>
 <div class="actions" style="margin-top:14px"><a class="btn solid" href="#pose_landmarker">Compare pose ${arrow}</a><button class="btn" data-action="poseAI">Preview request</button></div></div>
 <h2 class="sub">Ways to begin</h2>${linkrow("#home", "Find a task", "Search by goal, model name or supported platform.") + linkrow("#models", "Research a specific engine", "Check runtime and setup needs before installing anything.") + linkrow("#compare", "Compare two options", "Choose models and mark the frame to investigate.") + linkrow(mp + "/agents.md.txt", "MediaPipe agent guide", "Read Google’s setup and integration instructions.")}<p class="note" style="margin-top:16px">Copy a request or point your agent to the <a href='./library.json'>machine-readable library</a>. The catalog includes model IDs, source links, sample tests and local run instructions.</p></div>`;
}
function tests() {
  return `${crumb("About the tests")}<div class="wider"><h1 class="big">How to read results</h1><p class="lede">Start with what the test actually measured. Timing a run and checking a prediction answer different questions.</p>
 ${[
   [
     "Provider example",
     "A published demo or test from the maker. Open the source to check the inputs, model version and hardware.",
   ],
   [
     "Synthetic check",
     "A known signal exercises a rule, such as one pinch producing one click. It says nothing about the camera model’s accuracy.",
   ],
   [
     "Your observation",
     "A run on your device can reveal skipped frames, slowdowns or disagreements. It cannot tell you which prediction was correct without a reference.",
   ],
   [
     "Reviewed study",
     "Compare predictions against independent labels from the original input. A person must approve those labels. Draft scores are hypothetical and non-VALID footage is exploratory.",
   ],
 ]
   .map(([title, body]) => `<h2 class="sub">${title}</h2><p>${body}</p>`)
   .join("")}
 <h2 class="sub">Explore the methods</h2>${linkrow("https://wpulier.github.io/spatial-tracker/?mode=docs", "Spatial Tracker recipe tests", "How the existing gesture tests work.") + linkrow("https://aifitnessapi.com/tools/pose-benchmark", "Pose speed test", "Compare inference times on your device.") + linkrow("https://docs.voxel51.com/user_guide/evaluation/index.html", "FiftyOne evaluation guide", "Investigate errors on labeled data.")}</div>`;
}
function showDialog(title, body) {
  $("#content").innerHTML =
    `<div class="row"><h2 id="modalTitle">${title}</h2><button aria-label="Close" class="circle" data-action="dismiss">${icon("M5 5l14 14M5 19 19 5", 21)}</button></div>${body}`;
  if (!modal.open) modal.showModal();
}
let activePrompt, activeSpec;
function promptSheet(prompt, example) {
  activePrompt = prompt;
  activeSpec = example;
  showDialog(
    "Try with AI",
    `<p>Copy this request into your coding agent. Attach a local input separately if the test needs one.</p>
 <div class="toggle" role="group" aria-label="Handoff format" style="width:max-content"><button data-format="prompt" aria-pressed="true">Request</button><button data-format="json" aria-pressed="false">Test details</button></div>
 <textarea spellcheck="false" aria-label="Agent request"></textarea>
 <div class="row"><span class="note" id="status" role="status">No personal files included.</span><button class="btn solid" data-action="copy">Copy request</button></div>`,
  );
  $("textarea").value = prompt;
}
function agentPreview(t) {
  const state = saved[t.id] || { picks: [0, 1] },
    p = t.id === pose;
  const trials = options[t.id] ? state.picks.map((i) => options[t.id][i]) : ["MediaPipe " + t.title];
  const refs = new Set([t.url + ".md.txt"]);
  if (t.demo) refs.add(t.demo);
  for (const name of trials) {
    if (name.includes("MoveNet"))
      refs.add("https://github.com/tensorflow/tfjs-models/blob/master/pose-detection/README.md");
    if (name.includes("Holistic")) refs.add(urls.holistic_landmarker[1] + ".md.txt");
    if (name.includes("Gesture Recognizer")) refs.add(urls.gesture_recognizer[1] + ".md.txt");
    if (name === "Hand Landmarker") refs.add(urls.hand_landmarker[1] + ".md.txt");
  }
  const bookmark = state.mark ?? null;
  const models = options[t.id] ? state.picks.map((i) => comparisons[t.id][i]) : [];
  const catalog = new URL("./library.json", location.href).href;
  const page = new URL("./#" + t.id, location.href).href;
  const goal = models.length
    ? `Run ${trials.join(" and ")} on the exact same input. Open ${page} and follow the Playwright steps in ${catalog}. Use task ID ${t.id} and model indices ${state.picks.join(", ")}. ${bookmark ? "Inspect " + bookmark + "." : "Use the included sample unless I provide a file."} Inspect the exported JSON, preserving missing detections and timestamps.`
    : `Try ${trials[0]} on my device. Read the task reference and use a compatible official sample to run a small local test. Explain any platform requirements. If a manual step is needed, tell me exactly where.`;
  const prompt = `${goal}\n\nWhat to check\n${t.test}\n\nKeep inputs local. Do not use paid services or upload media. Report model versions, settings, what ran, timings, missing results and any failures. Return the evidence and reproducible steps. Do not claim an accuracy winner without approved labels.\n\nSources\n${[...refs].join("\n")}`;
  promptSheet(prompt, {
    type: models.length ? "browser comparison" : "provider example",
    id: t.id,
    task: t.title,
    models: trials,
    settings: models,
    page,
    catalog,
    question: t.test,
    bookmark,
    media: null,
    sources: [...refs],
    results: null,
  });
}
function engineInfo(id) {
  const m = engines.find((v) => v[0] === id),
    [, g, title, run, tier, name] = m;
  const descriptiveName = name.replace(/\s*\([^()]*<[\d.]+ms\)/g, "").replace(/\s+\d+([–-]\d+)?\s*fps/gi, "");
  const req =
    run === "external"
      ? "Requires an external input. Check device and feed compatibility."
      : {
          ready: "Check local dependencies and hardware before trying this engine.",
          downloadable: "Check the model download, terms and space requirements first.",
          exportable:
            "This route requires a compatible exported model. Check the original weights and export process.",
          browser: "Check browser support, dependencies and any model downloads first.",
        }[tier];
  showDialog(
    "Research this engine",
    `<h3 style="margin-top:16px">${descriptiveName}</h3><p class="key">${id}</p>${tag(label[g])} ${tag(run)}<p>${req}</p><p class="note">This entry comes from the project registry. No test is attached.</p><div class="row">${ext(codeLink, "Project source")}<button class="btn solid" id="engineAI">${star} Try with AI</button></div>`,
  );
  $("#engineAI").onclick = () =>
    promptSheet(
      `Investigate ${title} (${id}) for ${label[g]} in ${codeLink}. Look up the engine in the registry and confirm its actual runtime and dependencies. ${req} Explain how I can try it with a local sample. Do not send files to a remote service or install anything before checking with me. Report what you verified, which model actually ran, and any limitations.`,
      { type: "research request", engine: id, category: g, runtime: run, project: codeLink, results: null },
    );
}

function closeRail() {
  document.body.classList.remove("show");
  $("#menu").setAttribute("aria-expanded", "false");
}
function render() {
  disposeComparison?.();
  disposeComparison = null;
  current = tasks.find((t) => t.id === route);
  if (current) {
    screenEl.innerHTML = detail(current);
    if (options[current.id]) disposeComparison = mountComparison(current.id, images, saved[current.id]);
  } else if (route === "models") {
    models();
    $("#categories").value = cat;
    $("#runtime").value = registryFilter;
  } else if (route === "compare") screenEl.innerHTML = compareStart();
  else if (route === "tests") screenEl.innerHTML = tests();
  else if (route === "agents") screenEl.innerHTML = agents();
  else home();
  $(".clear").hidden = !search.value;
  $("kbd").hidden = !!search.value;
  document.title = (current?.title || $("h1")?.textContent || "Tasks") + " · Spatial Tracker";
}
function openRoute() {
  if (location.hash === "#models" && route !== "home" && route !== "models") search.value = "";
  if (modal.open) modal.close();
  route = location.hash.slice(1) || "home";
  closeRail();
  sidebarForPage();
  window.scrollTo(0, 0);
}
function sidebarForPage() {
  render();
  sidebar();
}
function clearAll() {
  search.value = "";
  filter = "All";
  registryFilter = "all";
  cat = "all";
}
function refresh(selector) {
  const save = window.scrollY;
  render();
  if (selector) $(selector)?.focus({ preventScroll: true });
  window.scrollTo(0, save);
}
document.addEventListener("click", async (ev) => {
  const target = ev.target.closest("button,a");
  if (ev.target === modal) {
    const b = modal.getBoundingClientRect();
    if (ev.clientX < b.left || ev.clientX > b.right || ev.clientY < b.top || ev.clientY > b.bottom)
      modal.close();
  }
  if (!target) return;
  const a = target.dataset;
  if (target.id === "menu") {
    const opened = document.body.classList.toggle("show");
    target.setAttribute("aria-expanded", String(opened));
    return;
  }
  if (target.id === "veil") {
    closeRail();
    return;
  }
  if (target.classList.contains("clear")) {
    clearAll();
    render();
    search.focus();
    return;
  }
  if (target.matches('a[href^="#"]')) {
    const to = target.hash.slice(1);
    if (to === "home" || (to === "models" && target.closest("nav"))) clearAll();
    if (to === route) {
      ev.preventDefault();
      openRoute();
    }
    return;
  }
  if (a.filter) {
    filter = a.filter;
    refresh('[data-filter="' + filter + '"]');
    return;
  }
  if (a.engine) {
    engineInfo(a.engine);
    return;
  }
  if (a.category) {
    clearAll();
    cat = a.category;
    location.hash = "models";
    return;
  }
  if (a.format) {
    const json = a.format === "json",
      area = $("textarea");
    if (!area.readOnly) activePrompt = area.value;
    area.value = json ? JSON.stringify(activeSpec, null, 2) : activePrompt;
    area.readOnly = json;
    for (const btn of document.querySelectorAll("[data-format]"))
      btn.setAttribute("aria-pressed", String(btn === target));
    $('[data-action="copy"]').textContent = json ? "Copy JSON" : "Copy request";
    $("#status").textContent = json
      ? "No media or personal filenames included."
      : "No personal files included.";
    return;
  }
  switch (a.action) {
    case "dismiss":
      modal.close();
      break;
    case "ai":
      agentPreview(current);
      break;
    case "poseAI":
      agentPreview(tasks.find((t) => t.id === pose));
      break;
    case "switch":
      location.hash = current.id === pose ? hand : pose;
      break;
    case "clear":
      clearAll();
      render();
      window.scrollTo(0, 0);
      break;
    case "copy": {
      const field = $("textarea");
      try {
        await navigator.clipboard.writeText(field.value);
        if (field.isConnected) $("#status").textContent = "Copied to clipboard.";
      } catch {
        field.focus();
        field.select();
        $("#status").textContent = document.execCommand("copy")
          ? "Copied to clipboard."
          : "Select Copy from the Edit menu.";
      }
      break;
    }
  }
});
document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.id === "runtime") {
    registryFilter = el.value;
    refresh("#runtime");
  }
  if (el.id === "categories") {
    cat = el.value;
    refresh("#categories");
  }
});
search.addEventListener("input", () => {
  if (route !== "home" && route !== "models") {
    history.replaceState(null, "", "#home");
    route = "home";
    current = null;
    sidebar();
  }
  filter = "All";
  closeRail();
  render();
  window.scrollTo(0, 0);
});
document.addEventListener("keydown", (e) => {
  if (modal.open) return;
  if (e.key === "Escape") {
    if (document.body.classList.contains("show")) closeRail();
    else if (document.activeElement === search) {
      clearAll();
      render();
      search.blur();
    }
  }
  if (e.key === "/" && e.target !== search && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    search.focus();
    search.select();
  }
});
window.addEventListener("hashchange", openRoute);
openRoute();
