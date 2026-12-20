import { comparisons, pose } from "./library-data.js";
import { DEFAULT_MEDIAPIPE_WASM_BASE_URL } from "../src/protocol.ts";

const colors = ["#44ffe3", "#ffce44"];
const limbs = [
  [11, 12, 24, 23, 11],
  [11, 13, 15, 17, 19, 15, 21],
  [12, 14, 16, 18, 20, 16, 22],
  [23, 25, 27, 29, 31, 27],
  [24, 26, 28, 30, 32, 28],
  [7, 3, 2, 1, 0, 4, 5, 6, 8],
  [9, 10],
];
const fingers = [
  [0, 1, 2, 3, 4],
  [0, 5, 6, 7, 8],
  [5, 9, 10, 11, 12],
  [9, 13, 14, 15, 16],
  [13, 17, 18, 19, 20],
  [17, 0],
];
const sample = (id) => (id === pose ? "pullup" : "pinched");

export function comparePanel(id, images, state) {
  const pickers = state.picks.map(
    (
      pick,
      i,
    ) => `<div class="glass"><div class="label"><span class="swatch" style="background:${colors[i]}"></span><select data-pick="${i}" aria-label="Model ${i + 1}">${comparisons[id].map((m, j) => `<option value="${j}" ${pick === j ? "selected" : ""}>${m.name}</option>`).join("")}</select></div>
 <div class="frame"><canvas width="960" height="540" aria-label="Model ${i + 1} output"></canvas></div><p class="outcome note">Ready to compare</p></div>`,
  );
  return `<section class="stage" aria-label="Local model comparison">
 <div class="viewtools"><div class="actions"><button class="btn solid" disabled id="run">Run comparison</button><button class="btn" id="browse">Choose image or video</button><input type="file" hidden accept="image/*,video/*" id="media-file"><button class="plain" id="example" hidden>Use sample</button></div>
 <div class="toggle" role="group" aria-label="View">${[
   ["side", "Side by side"],
   ["both", "Overlay"],
   ["plain", "Original"],
 ]
   .map(([k, v]) => `<button data-view="${k}" aria-pressed="${k === "side"}">${v}</button>`)
   .join("")}</div></div>
 <div class="duo compare-grid">${pickers.join("")}</div>
 <div class="timeline" hidden><button class="btn" id="play">Play</button><input type="range" id="timeline" aria-label="Video time in seconds" min="0" step="0.001" value="0"><output id="time"></output></div>
 <div class="row bottom"><span class="note" id="report" role="status">Opening sample…</span><div class="actions"><button class="plain" data-action="zoom" title="Click the image to choose the zoom center">Zoom in</button><button class="plain" data-action="mark" aria-pressed="false">Mark frame for AI</button></div></div>
 <div class="row results"><p class="note">Frames stay on your device. Models download on first run.</p>
 <div class="actions"><button class="plain" id="import-run">Open results</button><input type="file" hidden accept=".json" id="results-file"><button class="plain" disabled id="export-run">Save results</button></div></div>
 </section><p class="note">The two models see the same frame. Each time measures a single inference, excluding setup. Select a point in the image to inspect it.</p>`;
}

function draw(ctx, points, paths, color) {
  const { width, height } = ctx.canvas;
  const valid = (p) => p && (p.visibility ?? 1) >= 0.35 && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
  const radius = Math.max(2, width * 0.007);
  ctx.strokeStyle = color;
  ctx.lineWidth = radius * 0.57;
  ctx.lineJoin = "round";
  ctx.shadowBlur = radius * 0.65;
  ctx.shadowColor = "#071b29";
  for (const path of paths) {
    ctx.beginPath();
    let active = false;
    for (const index of path) {
      const p = points[index];
      if (!valid(p)) {
        active = false;
        continue;
      }
      ctx[active ? "lineTo" : "moveTo"](p.x * width, p.y * height);
      active = true;
    }
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.strokeStyle = "#11243a";
  ctx.lineWidth = radius * 0.22;
  for (const p of points.filter(valid)) {
    ctx.beginPath();
    ctx.arc(p.x * width, p.y * height, radius, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }
}

// Use IMAGE mode for both sides. Seeking or switching models must never reuse tracking history.
async function load(model) {
  const vision = await import("@mediapipe/tasks-vision");
  const files = await vision.FilesetResolver.forVisionTasks(DEFAULT_MEDIAPIPE_WASM_BASE_URL);
  return vision[model.api].createFromOptions(files, {
    baseOptions: { modelAssetPath: model.url, delegate: "CPU" },
    runningMode: "IMAGE",
    ...model.config,
  });
}
function infer(tracker, input, id, model) {
  const start = performance.now();
  const out = model.api === "GestureRecognizer" ? tracker.recognize(input) : tracker.detect(input);
  const milliseconds = +(performance.now() - start).toFixed(2);
  const sets =
    model.api === "HolisticLandmarker"
      ? id === pose
        ? out.poseLandmarks
        : [...out.leftHandLandmarks, ...out.rightHandLandmarks]
      : out.landmarks;
  const points = sets
    .filter((set) => set.length)
    .map((set) => set.map(({ x, y, z, visibility }) => ({ x, y, z, visibility })));
  out.close?.();
  return {
    model,
    status: points.length ? "detected" : "empty",
    milliseconds,
    points,
    gestures: out.gestures?.map((g) => g[0]?.categoryName),
  };
}

export function mountComparison(id, images, state) {
  const stage = document.querySelector(".stage");
  const $ = (s) => stage.querySelector(s),
    all = (s) => [...stage.querySelectorAll(s)];
  const input = document.createElement("canvas"),
    panes = all("canvas"),
    choices = all("[data-pick]");
  const run = $("#run"),
    report = $("#report"),
    timeline = $("#timeline"),
    player = $("#play"),
    save = $("#export-run");
  const zoom = $("[data-action=zoom]"),
    mark = $("[data-action=mark]");
  const models = comparisons[id],
    cache = new Map();
  let source,
    url,
    media,
    video,
    ready = false,
    busy = false,
    disposed = false,
    generation = 0,
    result,
    frameRequest,
    pendingReview;
  let view = "side",
    center;
  state.mark = null;
  const status = (text, phase) => {
    report.textContent = text;
    report.dataset.state = phase;
  };
  const update = () => {
    run.disabled = !ready || busy || Boolean(video && (!source.paused || source.seeking));
    save.disabled = !result;
    choices.forEach((s) => (s.disabled = busy));
    for (const b of [player, timeline, $("#browse"), $("#example"), $("#import-run")]) b.disabled = busy;
    mark.disabled = run.disabled;
  };
  const stamp = () => (video ? Number(source.currentTime.toFixed(3)) : null);
  const description = () =>
    media === "sample"
      ? "AI-generated sample"
      : video
        ? "Local video · " + stamp().toFixed(3) + " s"
        : "Local image";
  const bookmark = (val) => {
    state.mark = val;
    mark.textContent = val ? "Marked for AI" : "Mark frame for AI";
    mark.setAttribute("aria-pressed", String(!!val));
  };
  function paint() {
    const side = view === "side";
    stage.classList.toggle("combined", !side);
    panes.forEach((canvas, i) => {
      canvas.parentElement.hidden = !side && i === 1;
      if (!ready || (!side && i === 1)) return;
      canvas.width = input.width;
      canvas.height = input.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(input, 0, 0);
      if (view !== "plain")
        result?.runs.forEach(({ points }, j) => {
          if (!side || i === j)
            for (const pts of points) draw(ctx, pts, id === pose ? limbs : fingers, colors[j]);
        });
      canvas.style.transformOrigin = center ? center[0] * 100 + "% " + center[1] * 100 + "%" : "center";
      canvas.style.transform = center ? "scale(2.4)" : "";
    });
    zoom.textContent = center ? "Zoom out" : "Zoom in";
  }
  function reset() {
    result = null;
    all(".outcome").forEach((el) => (el.textContent = "Ready to compare"));
    update();
  }
  function capture() {
    const w = source.videoWidth || source.naturalWidth,
      h = source.videoHeight || source.naturalHeight;
    const scale = Math.min(1, 1600 / Math.max(w, h));
    input.width = Math.max(1, Math.round(w * scale));
    input.height = Math.max(1, Math.round(h * scale));
    input.getContext("2d").drawImage(source, 0, 0, input.width, input.height);
    if (video) {
      timeline.value = source.currentTime;
      $("#time").textContent = stamp().toFixed(3) + " s";
    }
    ready = true;
    paint();
    update();
    status(description(), "ready");
  }
  function release() {
    cancelAnimationFrame(frameRequest);
    if (source) {
      source.onload = source.onerror = source.onloadeddata = source.onseeked = source.onpause = null;
      if (video) {
        source.pause();
        source.removeAttribute("src");
        source.load();
      }
    }
    if (url) URL.revokeObjectURL(url);
    url = null;
  }
  function choose(file) {
    release();
    generation++;
    ready = false;
    center = null;
    pendingReview = null;
    bookmark(null);
    reset();
    for (const c of panes) {
      c.width = 960;
      c.height = 540;
    }
    media = file ? "local" : "sample";
    video = !!file?.type.startsWith("video/");
    source = document.createElement(video ? "video" : "img");
    $(".timeline").hidden = !video;
    $("#example").hidden = !file;
    status("Opening " + (file ? "local file" : "sample") + "…", "loading");
    source.onerror = () => {
      ready = false;
      reset();
      status("Couldn’t open this file. Try a JPEG, PNG or MP4.", "error");
    };
    if (video) {
      player.textContent = "Play";
      source.muted = true;
      source.playsInline = true;
      source.preload = "auto";
      source.onloadeddata = () => {
        if (!Number.isFinite(source.duration) || !source.duration) return source.onerror();
        timeline.max = source.duration;
        capture();
      };
      source.onseeked = () => {
        capture();
        if (pendingReview) {
          const review = pendingReview;
          pendingReview = null;
          show(review, true);
        }
      };
      source.onpause = () => {
        player.textContent = "Play";
        cancelAnimationFrame(frameRequest);
        if (!source.seeking && ready) capture();
      };
    } else source.onload = capture;
    source.src = file ? (url = URL.createObjectURL(file)) : images[sample(id)];
    update();
  }
  function summary(r) {
    if (r.status === "error") return "Failed to run. Check WebGL and network access, then retry.";
    return (
      (r.status === "empty" ? "No detection" : r.points.reduce((n, p) => n + p.length, 0) + " landmarks") +
      " · " +
      r.milliseconds +
      " ms" +
      (r.gestures?.length ? " · " + r.gestures.join(", ") : "")
    );
  }
  function show(data, imported = false) {
    result = data;
    all(".outcome").forEach((el, i) => (el.textContent = summary(data.runs[i])));
    status(
      (imported ? "Imported · Check the input matches · " : "") +
        description() +
        " · " +
        data.runs.filter((r) => r.status !== "error").length +
        "/2 ran",
      "done",
    );
    paint();
    update();
  }
  async function execute() {
    if (run.disabled) return;
    busy = true;
    reset();
    paint();
    const token = generation;
    const pair = state.picks.map((i) => models[i]);
    for (const [key, tracker] of cache)
      if (!pair.includes(key)) {
        tracker.close();
        cache.delete(key);
      }
    const data = {
      schema: "spatial-comparison/1",
      task: id,
      media,
      seconds: stamp(),
      width: input.width,
      height: input.height,
      orientation: "decoded",
      delegate: "CPU",
      mode: "IMAGE",
      runs: [],
    };
    // Serial initialization avoids competing MediaPipe WASM loader globals.
    for (const [i, model] of pair.entries()) {
      status("Running " + model.name + " …", "running");
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (disposed || generation !== token) return;
      let r;
      try {
        const tracker = cache.get(model) || (await load(model));
        if (disposed || generation !== token) {
          tracker.close();
          return;
        }
        cache.set(model, tracker);
        r = infer(tracker, input, id, model);
      } catch (error) {
        if (disposed || generation !== token) return;
        console.warn(model.name, error);
        r = { model, status: "error", points: [] };
      }
      data.runs.push(r);
      all(".outcome")[i].textContent = summary(r);
    }
    busy = false;
    show(data);
  }
  function toggleZoom(at) {
    center = center ? null : (at ?? [0.5, 0.5]);
    paint();
  }
  panes.forEach(
    (el) =>
      (el.onclick = (e) => {
        const r = el.getBoundingClientRect();
        toggleZoom([(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]);
      }),
  );
  zoom.onclick = () => toggleZoom();
  mark.onclick = () => bookmark(state.mark ? null : description());
  all("[data-view]").forEach(
    (el) =>
      (el.onclick = () => {
        view = el.dataset.view;
        all("[data-view]").forEach((btn) => btn.setAttribute("aria-pressed", String(btn === el)));
        paint();
      }),
  );
  choices.forEach(
    (el, i) =>
      (el.onchange = () => {
        const j = 1 - i,
          next = +el.value;
        if (state.picks[j] === next) choices[j].value = String((state.picks[j] = state.picks[i]));
        state.picks[i] = next;
        reset();
        paint();
        status(description(), "ready");
      }),
  );
  run.onclick = execute;
  const bindFile = (button, selector, callback) => {
    const picker = $(selector);
    $(button).onclick = () => picker.click();
    picker.onchange = () => {
      const file = picker.files[0];
      picker.value = "";
      if (file && !busy) callback(file);
    };
  };
  bindFile("#browse", "#media-file", choose);
  $("#example").onclick = () => choose();
  player.onclick = async () => {
    if (!source.paused) {
      source.pause();
      return;
    }
    reset();
    const current = source;
    try {
      await current.play();
      if (current !== source || disposed) return;
      player.textContent = "Pause";
      const animate = () => {
        if (!current.paused && !disposed && current === source) {
          capture();
          frameRequest = requestAnimationFrame(animate);
        }
      };
      animate();
    } catch {
      if (current === source && !disposed)
        status("Playback unavailable. Drag the timeline to inspect a frame.", "error");
    }
  };
  timeline.oninput = () => {
    source.pause();
    pendingReview = null;
    source.currentTime = +timeline.value;
    reset();
    paint();
    status("Seeking…", "loading");
  };
  save.onclick = () => {
    const link = document.createElement("a");
    link.download = id + "-results.json";
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }),
    );
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  };
  bindFile("#import-run", "#results-file", async (file) => {
    const token = generation;
    try {
      if (file.size > 1024 * 1024) throw Error();
      const data = JSON.parse(await file.text());
      if (disposed || token !== generation || busy) return;
      if (
        !ready ||
        data.task !== id ||
        data.schema !== "spatial-comparison/1" ||
        data.media !== media ||
        data.width !== input.width ||
        data.height !== input.height ||
        (video
          ? !Number.isFinite(data.seconds) || data.seconds < 0 || data.seconds > source.duration
          : data.seconds !== null) ||
        !Array.isArray(data.runs) ||
        data.runs.length !== 2
      )
        throw Error();
      const selected = data.runs.map((r) => {
        const idx = models.findIndex(
          (m) => m.url === r.model.url && m.version === r.model.version && m.api === r.model.api,
        );
        if (
          idx < 0 ||
          !["empty", "error", "detected"].includes(r.status) ||
          !Array.isArray(r.points) ||
          r.points.length > 2 ||
          (r.status !== "error" && !Number.isFinite(r.milliseconds)) ||
          (r.status === "detected") !== Boolean(r.points.length) ||
          !r.points.every(
            (set) =>
              Array.isArray(set) &&
              set.length === (id === pose ? 33 : 21) &&
              set.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)),
          ) ||
          (r.gestures != null &&
            (!Array.isArray(r.gestures) || !r.gestures.every((g) => typeof g === "string")))
        )
          throw Error();
        return idx;
      });
      if (selected[0] === selected[1]) throw Error();
      state.picks = selected;
      choices.forEach((el, i) => (el.value = String(selected[i])));
      reset();
      if (video) {
        source.pause();
        pendingReview = data;
        source.currentTime = data.seconds;
        update();
      } else show(data, true);
    } catch {
      if (!disposed && token === generation)
        status("Open the matching input first and use a results JSON from this comparison.", "error");
    }
  });
  choose();
  return () => {
    disposed = true;
    release();
    for (const tracker of cache.values()) tracker.close();
    cache.clear();
  };
}
