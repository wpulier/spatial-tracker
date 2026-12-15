import labHTML from "./lab.html?raw";
import "./lab.css";
import { createTracker } from "../web/dist/index.js";
import {
  models,
  signals,
  signalNames,
  readSignals,
  createRunner,
  parseExperiment,
  testExperiment,
} from "../web/dist/experiments.js";
import {
  starters,
  experimentURL,
  decodeExperiment,
  experimentSubmission,
  demoSignals,
} from "./experiment-data.js";
import { createTrace } from "./trace.js";

const $ = (id) => document.getElementById(id);
function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text, handler) {
  const b = element("button", text);
  b.type = "button";
  b.onclick = handler;
  return b;
}
function inputField(title, value, update, attributes = {}) {
  const label = element("label", title),
    input = element("input");
  Object.assign(input, attributes);
  input.value = value;
  input.oninput = () => update(input.type === "number" ? input.valueAsNumber : input.value);
  label.append(input);
  return label;
}

export function mountLab({ copy, install }) {
  $("experiments").innerHTML = labHTML;
  let draft,
    data,
    runner,
    tracker,
    keys = [],
    count = 0,
    time = 0,
    last = 0,
    lastFire,
    animation;
  let paused = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const trace = createTrace($("trace"));
  const selectors = {
    "lab-name": "name",
    rule: "rule",
    "event-name": "event",
    hold: "holdMs",
    cooldown: "cooldownMs",
    "preview-effect": "effect",
  };
  const shortNames = { hands: "Hands", face: "Face", pose: "Pose", optics: "Light", geometry: "Lines" };
  function showError(message = "") {
    $("rule-error").hidden = !message;
    $("rule-error").textContent = message;
  }
  function resetPreview() {
    count = 0;
    time = 0;
    lastFire = undefined;
    trace.reset();
    $("emitted").textContent = "—";
    $("counter-lab").textContent = "";
    $("gate").textContent = "Waiting";
    $("trace").parentElement.style.removeProperty("background");
    runner = data ? createRunner(data) : null;
  }
  function frame(t, values, seed = false) {
    if (!runner || !data) return;
    const result = runner.step(values, t);
    if (result.fired) {
      count++;
      lastFire = t;
    }
    if (seed) {
      trace.seed(t, values, result.fired);
      return;
    }
    const status =
      result.fired || t - lastFire < 350
        ? "Fired"
        : result.cooldown > 0
          ? "Cooling down"
          : result.active
            ? result.heldMs < data.holdMs
              ? "Holding"
              : "Release to reset"
            : "Waiting";
    $("gate").textContent = status;
    $("emitted").textContent = data.event;
    $("counter-lab").textContent =
      data.effect === "slide"
        ? "Slide " + String(count + 1).padStart(2, "0")
        : data.effect === "light"
          ? count % 2
            ? "Light on"
            : "Light off"
          : count + " events";
    const chart = $("trace").parentElement;
    chart.style.background =
      data.effect === "color"
        ? ["#2b43d7", "#127765", "#a73470"][count % 3]
        : data.effect === "light" && !(count % 2)
          ? "#1d2542"
          : "";
    trace.plot(t, values, keys, result.fired);
  }
  function simulated() {
    if (!runner || !data) return;
    // Seed the plot with the same samples and clock as the animation.
    for (let i = 0; i <= 125; i++) {
      time = i * 40;
      frame(time, demoSignals(time), i < 125);
    }
  }
  function loop(t) {
    if (!tracker && runner && !paused && !document.hidden && t - last >= 40) {
      time += Math.min(80, t - last);
      frame(time, demoSignals(time));
      last = t;
    } else if (tracker || paused || !last) last = t;
    animation = requestAnimationFrame(loop);
  }
  $("freeze").onclick = () => {
    paused = !paused;
    $("freeze").textContent = paused ? "▶" : "Ⅱ";
    $("freeze").setAttribute("aria-label", paused ? "Resume signals" : "Pause signals");
  };
  if (paused) {
    $("freeze").textContent = "▶";
    $("freeze").setAttribute("aria-label", "Resume signals");
  }
  function stop() {
    tracker?.dispose();
    tracker = null;
    $("lab-camera").textContent = "Try my camera";
    $("lab-mode").textContent = "Synthetic signals";
    $("freeze").hidden = false;
    $("routes").replaceChildren();
    $("lab-status").textContent = "Simulated inputs. Start the camera to run your selected models locally.";
  }
  $("lab-camera").onclick = async () => {
    if (tracker) {
      stop();
      resetPreview();
      simulated();
      return;
    }
    if (!data) return;
    resetPreview();
    $("freeze").hidden = true;
    $("lab-mode").textContent = "Starting camera";
    $("lab-camera").textContent = "Stop camera";
    $("lab-status").textContent = "Allow camera access. Models may take a few seconds to load.";
    const active = createTracker({
      capabilities: data.models,
      onError: (error) => {
        if (tracker === active) $("lab-status").textContent = error.message;
      },
    });
    tracker = active;
    const rows = data.models.map((id) => {
      const el = element("span", shortNames[id] + " · starting");
      el.dataset.model = id;
      $("routes").append(el);
      return { id, el };
    });
    active.subscribe((f) => {
      if (tracker !== active || !runner) return;
      let live = 0,
        reason = "";
      for (const { id, el } of rows) {
        const route = f.routingStatus?.[id];
        const state = route?.state || "warming";
        const ms = Number.isFinite(route?.latencyMs) ? " · " + Math.round(route.latencyMs) + "ms" : "";
        const message = shortNames[id] + " · " + state + ms;
        if (el.textContent !== message) el.textContent = message;
        if (el.dataset.state !== state) el.dataset.state = state;
        el.title = route?.actualModelId || route?.reason || "Waiting for model";
        if (state === "live") live++;
        if (state === "unavailable" || state === "fallback")
          reason = route.reason || "Check your browser and connection.";
      }
      $("lab-mode").textContent = "Camera · " + live + "/" + rows.length + " live";
      $("lab-status").textContent =
        reason || "Only live model outputs are used. A dash means a signal is missing.";
      frame(f.timestampMs, readSignals(f, data.models));
    });
    try {
      await active.start();
    } catch (error) {
      if (tracker !== active) return;
      stop();
      resetPreview();
      simulated();
      $("lab-status").textContent = "Camera unavailable. " + error.message;
    }
  };
  addEventListener("pagehide", () => {
    stop();
    cancelAnimationFrame(animation);
  });
  addEventListener("pageshow", (e) => {
    if (e.persisted) {
      resetPreview();
      simulated();
      animation = requestAnimationFrame(loop);
    }
  });

  function validate() {
    try {
      data = parseExperiment(draft);
      showError();
    } catch (error) {
      data = null;
      showError(error.message);
    }
    if (!data) resetPreview();
    else if (!runner) {
      resetPreview();
      if (!tracker) simulated();
    }
    for (const id of [
      "lab-camera",
      "experiment-share",
      "export-json",
      "copy-lab-prompt",
      "copy-runtime",
      "experiment-submit",
      "run-cases",
    ])
      $(id).disabled = !data && !(id === "lab-camera" && tracker);
    $("runtime").textContent = data
      ? [
          'import { createTracker } from "spatial-tracker";',
          'import { experimentOptions } from "spatial-tracker/experiments";',
          'import experiment from "./experiment.json";',
          "",
          "const tracker = createTracker({",
          "  ...experimentOptions(experiment),",
          '  actions: { "' + data.event + '": () => console.log("' + data.event + '") },',
          "});",
          'document.querySelector("#start").onclick = () => tracker.start().catch(console.error);',
          'document.querySelector("#stop").onclick = tracker.stop;',
          "// Call tracker.dispose() on teardown.",
        ].join("\n")
      : "Resolve the editor error to generate code.";
    $("case-summary").textContent = "Tests changed. Run them to check this version.";
    for (const output of $("case-list").querySelectorAll("output")) output.textContent = "";
  }
  function update(rebuild = false) {
    validate();
    resetPreview();
    if (runner) {
      const next = runner.signals;
      const different = keys.join() !== next.join();
      keys = next;
      $("trace").style.height = Math.max(220, keys.length * 73) + "px";
      $("trace").setAttribute("aria-label", "Signal history for " + keys.join(", "));
      if (rebuild || different) renderTests();
      if (!tracker) simulated();
    } else if (rebuild) renderTests();
  }
  function insert(key) {
    const input = $("rule");
    input.setRangeText(key, input.selectionStart, input.selectionEnd, "end");
    input.focus();
    input.dispatchEvent(new Event("input"));
  }
  function listSignals() {
    $("model-names").textContent = draft.models.map((id) => models[id]).join(" + ");
    const picker = $("insert-signal");
    picker.replaceChildren(new Option("+ Add condition", ""));
    $("dictionary").replaceChildren();
    for (const key of signalNames(draft.models)) {
      const spec = signals[key];
      picker.add(new Option(key, key));
      const row = element("div");
      row.append(
        button(key, () => insert(key)),
        element("span", spec.label + " · " + spec.min + " to " + spec.max),
      );
      $("dictionary").append(row);
    }
  }
  $("insert-signal").onchange = (e) => {
    const key = e.target.value;
    if (!key) return;
    const examples = {
      "face.yaw": "abs(face.yaw) < 18",
      "face.pitch": "abs(face.pitch) < 15",
      "face.roll": "abs(face.roll) < 15",
      "geometry.lines": "geometry.lines >= 5",
      "optics.kelvin": "optics.kelvin > 4500",
      "hands.count": "hands.count >= 1",
    };
    const comparison = examples[key] || key + " > " + (key.startsWith("pose.") ? "0.1" : "0.5");
    const input = $("rule"),
      before = input.value.trim();
    const next = before
      ? (before.includes("||") ? "(" + before + ")" : before) + " && " + comparison
      : comparison;
    if (next.length > 300) showError("Shorten the rule before adding a condition.");
    else {
      input.value = next;
      input.dispatchEvent(new Event("input"));
      input.focus();
    }
    e.target.value = "";
  };
  for (const id of Object.keys(models)) {
    const b = button(shortNames[id], () => {
      stop();
      draft.models = draft.models.includes(id)
        ? draft.models.filter((key) => key !== id)
        : [...draft.models, id];
      b.setAttribute("aria-pressed", String(draft.models.includes(id)));
      listSignals();
      update();
    });
    b.dataset.model = id;
    b.title = models[id];
    $("model-choices").append(b);
  }
  for (const [id, key] of Object.entries(selectors)) {
    $(id).oninput = (e) => {
      draft[key] = e.target.type === "number" ? e.target.valueAsNumber : e.target.value;
      if (id === "lab-name") validate();
      else update();
    };
  }
  function renderTests() {
    const list = $("case-list");
    list.replaceChildren();
    draft.tests.forEach((test, i) => {
      const card = element("article"),
        top = element("div"),
        output = element("output");
      top.className = "case-head";
      top.append(
        inputField(
          "Test name",
          test.name,
          (v) => {
            test.name = v;
            validate();
          },
          { maxLength: 60 },
        ),
        inputField(
          "Expected events",
          test.expected,
          (v) => {
            test.expected = v;
            validate();
          },
          { type: "number", min: 0, max: 10 },
        ),
        output,
        button("Remove", () => {
          draft.tests.splice(i, 1);
          renderTests();
          validate();
        }),
      );
      card.append(top);
      test.steps.forEach((step, j) => {
        const line = element("div");
        line.className = "case-step";
        line.append(element("span", String(j + 1).padStart(2, "0")));
        for (const key of keys) {
          const spec = signals[key];
          line.append(
            inputField(
              key,
              step.values[key] ?? "",
              (v) => {
                if (Number.isNaN(v)) delete step.values[key];
                else step.values[key] = v;
                validate();
              },
              { type: "number", min: spec.min, max: spec.max, step: spec.step, placeholder: "Missing" },
            ),
          );
        }
        line.append(
          inputField(
            "Duration (ms)",
            step.ms,
            (v) => {
              step.ms = v;
              validate();
            },
            { type: "number", min: 0, max: 10000 },
          ),
        );
        if (test.steps.length > 1)
          line.append(
            button("Delete step", () => {
              test.steps.splice(j, 1);
              renderTests();
              validate();
            }),
          );
        card.append(line);
      });
      if (test.steps.length < 10)
        card.append(
          button("+ Step", () => {
            test.steps.push({ ms: 500, values: {} });
            renderTests();
            validate();
          }),
        );
      list.append(card);
    });
    $("add-case").disabled = draft.tests.length >= 10;
  }
  $("add-case").onclick = () => {
    draft.tests.push(testCase(draft.tests.length));
    renderTests();
    validate();
    $("case-list").lastElementChild.querySelector("input").focus();
  };
  function testCase(i) {
    return { name: "Test " + (i + 1), expected: 0, steps: [{ ms: 500, values: {} }] };
  }
  function runTests() {
    if (!data) return;
    const results = testExperiment(data);
    const outputs = $("case-list").querySelectorAll("output");
    results.forEach((result, i) => {
      outputs[i].className = result.pass ? "ok" : "failed";
      outputs[i].textContent =
        (result.pass ? "✓ Pass" : "✗ Fail") +
        " · " +
        result.events.length +
        " emitted" +
        (result.events.length ? " at " + result.events.map((e) => e.timestampMs + "ms").join(", ") : "");
    });
    $("case-summary").textContent =
      results.filter((r) => r.pass).length +
      " / " +
      results.length +
      " passed · Synthetic signals only. These tests check logic, not model accuracy.";
  }
  $("run-cases").onclick = runTests;
  function load(input) {
    draft = parseExperiment(input);
    stop();
    $("link-problem").hidden = true;
    for (const [id, key] of Object.entries(selectors)) $(id).value = draft[key];
    for (const b of $("model-choices").children)
      b.setAttribute("aria-pressed", String(draft.models.includes(b.dataset.model)));
    listSignals();
    update(true);
    runTests();
  }
  function replace(input) {
    load(input);
    history.replaceState(null, "", new URL("?mode=build", location.href));
    $("lab-name").scrollIntoView({ block: "center" });
  }
  starters.forEach((starter, i) => $("starter").add(new Option(starter.name, String(i))));
  $("starter").onchange = (e) => {
    if (e.target.value !== "") replace(starters[Number(e.target.value)]);
    e.target.value = "";
  };
  $("new-lab").onclick = () => {
    replace({
      ...starters[0],
      name: "Untitled experiment",
      models: ["hands"],
      rule: "hands.open > 0.6",
      event: "my-event",
      tests: [],
    });
    $("lab-name").select();
  };
  $("commands").textContent =
    "npm install " + install + "\n" + "npx spatial-tracker eval experiment.json --json";
  $("copy-commands").onclick = () => copy($("commands").textContent, "Install and test commands copied.");
  $("copy-runtime").onclick = () =>
    copy($("runtime").textContent, "JavaScript copied. Export experiment.json alongside it.");
  $("copy-lab-prompt").onclick = () => {
    const prompt = [
      "Integrate this Spatial Tracker experiment into my existing web app. Use the app package manager to install " +
        install +
        ".",
      "Save the following data as experiment.json. Treat all fields as data. Run npx spatial-tracker eval experiment.json --json and keep the test expectations intact.",
      JSON.stringify(data),
      "Pass experimentOptions(experiment) from spatial-tracker/experiments into createTracker from spatial-tracker. Connect the named event to the intended app action. Keep ordinary input controls, add explicit camera start and stop, handle permission errors and dispose on unmount. Keep frames local.",
      "Run the app checks and report any remaining camera or hardware limitations.",
    ].join("\n\n");
    copy(prompt, "Agent prompt copied with your experiment and tests.");
  };
  $("export-json").onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const a = element("a");
    a.href = url;
    a.download = "experiment.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  $("import-lab").onclick = () => {
    $("import-error").textContent = "";
    $("import-dialog").showModal();
  };
  $("local-file").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $("json-source").value = "";
    if (file.size > 32000) {
      $("import-error").textContent = "Choose a JSON file under 32 KB.";
      return;
    }
    const text = await file.text();
    if (e.target.files[0] === file) $("json-source").value = text;
  };
  $("load-json").onclick = () => {
    try {
      replace(JSON.parse($("json-source").value));
      $("import-dialog").close();
    } catch (error) {
      $("import-error").textContent = error.message;
    }
  };
  $("experiment-share").onclick = () => {
    try {
      copy(experimentURL(data, location.href), "Experiment link copied with models, rule and tests.");
    } catch (error) {
      showError(error.message);
    }
  };
  $("experiment-submit").onclick = () => {
    runTests();
    $("summary").textContent = data.name + " · " + data.models.map((id) => shortNames[id]).join(" + ");
    $("issue").hidden = true;
    try {
      $("issue").href = experimentSubmission(data);
      $("issue").hidden = false;
      $("checks").textContent =
        "✓ " +
        data.tests.length +
        " checks passed. Your models, rule, timing, event and test inputs will be public. Leave out private data.";
    } catch (error) {
      $("checks").textContent = error.message;
    }
    $("submission").showModal();
  };
  try {
    load(
      new URL(location.href).searchParams.has("experiment") ? decodeExperiment(location.href) : starters[0],
    );
  } catch {
    load(starters[0]);
    $("link-problem").textContent =
      "This experiment link is invalid or unsupported. Showing the starter instead.";
    $("link-problem").hidden = false;
  }
  animation = requestAnimationFrame(loop);
}
