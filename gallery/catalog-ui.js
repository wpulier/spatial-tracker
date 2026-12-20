// The Vite config projects the local Studio registry without shipping its runtime.
const { groups, categories, engines, stacks, stackGroups, discover, custom, references } = __STUDIO_CATALOG__;
const figures = __ARTWORK__;
const ideas = discover.flatMap((g) => g.cards);
const byId = (items, id) => items.find((m) => m.id === id);
const getCategory = (id) => byId(categories, id);
const engine = (id) => byId(engines, id);
const sources = { browser: "Browser", hub: "Local Hub", external: "External" };
const setup = (m) =>
  m.runtime === "external"
    ? "External input"
    : { downloadable: "Download", exportable: "Export required", ready: "Local setup", browser: "Browser" }[
        m.tier
      ] || m.tier;
const esc = (t) =>
  String(t)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const words = (m) =>
  [
    m.id,
    m.name,
    m.title,
    m.runtime,
    m.runtimeTag,
    m.tier,
    sources[m.sourceType],
    setup(m),
    ...m.aliases,
    ...m.searchTerms,
    m.detail,
    m.routingNote,
    m.downloadKey,
    ...m.files.flatMap((d) => [d.filename, d.key]),
    ...m.categories.flatMap((k) => [k, getCategory(k).name, getCategory(k).shortName]),
  ].join(" ");
const referenceWords = (r) =>
  [
    r.id,
    r.title,
    r.kind,
    r.description,
    r.checkpoint,
    r.file?.filename,
    r.file?.key,
    ...r.terms,
    ...r.engines,
    ...r.categories.flatMap((k) => [k, getCategory(k).name]),
  ].join(" ");
const illustrations = {
  hands: "pinched",
  face: "face_landmarker",
  pose: "pullup",
  subjects: "face_detector",
  depth: "discover-depth-poke",
  segmentation: "image_segmenter",
  objects: "object_detector",
  motion: "discover-flow-particles",
  geometry: "discover-ar-tabletop",
  semantics: "image_classifier",
  audio: "audio_transcriber",
  preprocess: "holistic_landmarker",
  acoustic: "discover-acoustic",
  affect: "discover-yes-no",
  biometrics: "discover-scope-osc",
  optics: "discover-relight-ar",
  pointTrack: "discover-object-slider",
  grounding: "interactive_segmenter",
  scene3d: "discover-depth-relief",
  wildlifeDocs: "image_embedder",
};
const related = {
  hands: ["hand_landmarker", "gesture_recognizer", "holistic_landmarker"],
  face: ["face_landmarker", "face_detector"],
  pose: ["pose_landmarker", "holistic_landmarker"],
  subjects: ["face_detector"],
  objects: ["object_detector"],
  segmentation: ["image_segmenter", "interactive_segmenter", "mask_tracker"],
  semantics: ["image_classifier", "image_embedder"],
  acoustic: ["audio_classifier", "audio_transcriber"],
  audio: ["audio_transcriber"],
  affect: ["face_landmarker"],
  pointTrack: ["mask_tracker"],
};
const recipes = { hands: "air-cursor", pose: "motion-mirror", face: "head-controller" };
const allViews = categories.flatMap((c) => c.views);
const label = (n, name) => n + " " + (n === 1 ? name : name === "category" ? "categories" : name + "s");
const chips = (tags) => `<div class="chips">${tags.map((t) => `<span>${esc(t)}</span>`).join("")}</div>`;
const header = (title, desc) => `<div class="headline"><h1>${esc(title)}</h1><p>${esc(desc)}</p></div>`;
const localLink = (url, title = "Open local Studio") =>
  `<a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(url)}">${title} ↗</a>`;
const localHelp = `<p class="note local-help">Studio links open on your computer and require the local Hub. <a href="#custom">Setup instructions</a></p>`;
const row = (href, title, desc, extra = "") =>
  `<a class="linkrow" href="${esc(href)}"><span><b>${esc(title)}</b><small>${esc(desc)}</small></span>${extra}<span aria-hidden="true">→</span></a>`;
const back = (href, title) =>
  `<div class="breadcrumb"><a href="#home">Library</a> › <a href="#${href}">${title}</a></div>`;
const highlight = (name, desc, studio) =>
  `<div class="row"><h1 class="big">${esc(name)}</h1><div class="actions"><button class="btn solid" data-studio-ai>Try with AI</button>${studio ? localLink(studio) : ""}</div></div><p class="lede">${esc(desc)}</p>${studio ? localHelp : ""}`;
const modelRows = (models, view) =>
  models
    .map((m) => {
      const status = view ? view.support[m.id] : null;
      return `<a class="linkrow engine-row" data-engine="${m.id}" href="#model/${m.id}${view ? "/" + view.id : ""}"><span><b>${esc(m.title)}</b><small>${esc([sources[m.sourceType], m.runtimeTag || m.runtime, setup(m)].filter((v, i, a) => v && a.indexOf(v) === i).join(" · "))}</small></span>${status ? `<span class="support ${status}">${status}</span>` : `<span class="model-label">${m.categories.length ? m.categories.map((id) => getCategory(id).shortName).join(" · ") : "Custom input"}</span>`}<span aria-hidden="true">→</span></a>`;
    })
    .join("");

const refRows = (items, heading = "Model references") =>
  items.length
    ? `<h2 class="sub">${heading} <span class="badge">${items.length}</span></h2>` +
      items
        .map(
          (r) =>
            `<a class="linkrow engine-row" data-reference="${r.id}" href="#reference/${r.id}"><span><b>${esc(r.title)}</b><small>${esc([r.kind, ...r.categories.map((k) => getCategory(k).shortName)].join(" · "))}</small></span><span aria-hidden="true">→</span></a>`,
        )
        .join("")
    : "";
const fileInfo = (d) =>
  `<div class="info"><h3>${d.downloadable ? "Model download" : "Local export or install"}</h3><p class="key">${esc(d.filename)}</p><p>${esc(d.size)}</p><a href="${d.source}" target="_blank" rel="noopener">Weight catalog · ${esc(d.key)} ↗</a></div>`;
const refsFor = (item) => item.references.map((id) => byId(references, id));
export function studioUI({ images, tasks, hit, navlink, empty, arrow, promptSheet }) {
  let request;
  const searches = (c) =>
    [
      c.id,
      c.shortName,
      c.name,
      c.description,
      byId(groups, c.group).title,
      ...refsFor(c).map(referenceWords),
      ...c.models.map((id) => words(engine(id))),
      ...c.views.flatMap((v) => [v.title, v.description, v.shortLabel, v.keywords, v.id]),
      ...(related[c.id] ?? []).flatMap((id) => {
        const t = byId(tasks, id);
        return [t?.title, t?.terms];
      }),
    ].join(" ");
  const rail = () =>
    `<section><b>Spatial Tracker</b>${navlink("home", "Explore categories", categories.length)}${navlink("models", "Model index", engines.length)}${navlink("references", "Model references", references.length)}${navlink("stacks", "Stacks", stacks.length)}${navlink("discover", "Discover", ideas.length)}${navlink("compare", "Compare models")}${navlink("guides", "MediaPipe tasks", tasks.length)}${navlink("agents", "For agents")}</section>` +
    groups
      .map(
        (g) =>
          `<section><b>${g.title}</b>${categories
            .filter((c) => c.group === g.id)
            .map((c) => navlink("category/" + c.id, c.shortName, c.models.length))
            .join("")}</section>`,
      )
      .join("") +
    `<section><b>Build your own</b>${navlink("custom", "Custom models & stacks")}<a href="?mode=recipes">Interactive recipes</a></section>`;
  function media(key, badge = "") {
    return `<div class="media ${figures[key] ? "figure" : ""}">${figures[key] || `<img src="${images[key]}" width="640" height="360" alt="">`}${badge ? `<span class="badge">${badge}</span>` : ""}</div>`;
  }
  const tile = (href, art, name, desc, tags, badge) =>
    `<a class="card" href="#${href}">${media(art, badge)}<div class="copy"><h3>${esc(name)}<span class="arrow">${arrow}</span></h3><p>${esc(desc)}</p>${chips(tags)}</div></a>`;
  function section(name, desc, items, card, unit) {
    if (!items.length) return "";
    return `<section class="section"><div class="sectitle"><h2>${name} <span class="badge">${label(items.length, unit)}</span></h2><p>${esc(desc)}</p></div><div class="cards ${items.length === 4 ? "four" : ""}">${items.map(card).join("")}</div></section>`;
  }
  const grid = (html) => `<div class="blocks">${html || empty()}</div>`;
  function home(filter, searching) {
    const matches = categories.filter((c) => hit(searches(c)));
    const items = (g) => matches.filter((c) => g === "All" || g === c.group);
    const filters = ["All", ...groups.map((g) => g.id)];
    const results = searching ? engines.filter((m) => hit(words(m))) : [];
    const refs = searching ? references.filter((r) => hit(referenceWords(r))) : [];
    const guideMatches = searching
      ? tasks.filter((t) => hit([t.title, t.desc, t.terms, t.group, ...t.platforms, "MediaPipe"].join(" ")))
      : [];
    const more = searching
      ? [...stacks, ...ideas].filter((s) => hit([s.title, s.id, s.description].join(" ")))
      : [];
    const overview = groups
      .filter((g) => filter === "All" || filter === g.id)
      .map((g) =>
        section(
          g.title,
          g.subtitle,
          items(g.id),
          (c) =>
            tile(
              "category/" + c.id,
              illustrations[c.id],
              c.name,
              c.description,
              [label(c.models.length, "model"), label(c.views.length, "view")],
              recipes[c.id] ? "Try it" : "",
            ),
          "category",
        ),
      )
      .join("");
    return (
      header(
        "Explore the library",
        "Choose a category to compare models, run a test or try it with your AI.",
      ) +
      `<div class="filters studio-filters" role="group" aria-label="Filter categories">${filters.map((id) => `<button data-filter="${id}" aria-pressed="${filter === id}">${byId(groups, id)?.title || id} <span>${items(id).length}</span></button>`).join("")}</div>
   <div class="shortcuts"><a class="jump" href="#models">${engines.length} registry entries ${arrow}</a><a class="jump" href="#references">${references.length} model references ${arrow}</a><a class="jump" href="#stacks">${stacks.length} stacks ${arrow}</a><a class="jump" href="#discover">${ideas.length} ideas ${arrow}</a><a class="jump" href="#compare">Compare models ${arrow}</a></div>` +
      (searching && filter === "All" ? refRows(refs, "Matching references") : "") +
      (overview ? grid(overview) : "") +
      (searching && filter === "All"
        ? `${results.length ? `<h2 class="sub">Matching models (${results.length})</h2>` + modelRows(results) : ""}${more.length ? '<h2 class="sub">Stacks & ideas</h2>' + more.map((s) => row(s.page.slice(2), s.title, s.description)).join("") : ""}${guideMatches.length ? '<h2 class="sub">MediaPipe tasks</h2>' + guideMatches.map((t) => row("#" + t.id, t.title, t.desc)).join("") : ""}`
        : "") +
      (!overview &&
      (filter !== "All" || (!refs.length && !results.length && !guideMatches.length && !more.length))
        ? empty()
        : "")
    );
  }
  function models(cat, source, type, onlyRefs = false) {
    const refs = references.filter(
      (r) =>
        (cat === "all" || r.categories.includes(cat)) &&
        (onlyRefs || source === "all") &&
        (type === "all" || type === r.kind) &&
        hit(referenceWords(r)),
    );
    const matches = engines.filter(
      (m) =>
        (cat === "all" || m.categories.includes(cat)) &&
        (source === "all" || source === m.sourceType) &&
        (type === "all" || type === setup(m)) &&
        hit(words(m)),
    );
    const select = (id, name, values, current) =>
      `<select aria-label="${name}" id="${id}"><option value="all">All ${name.toLowerCase()}s</option>${values.map(([key, title]) => `<option value="${key}" ${current === key ? "selected" : ""}>${esc(title)}</option>`).join("")}</select>`;
    if (onlyRefs)
      return (
        back("models", "Model index") +
        header(
          "Model references",
          "Explore checkpoints, components, training options and research beyond the Studio menu.",
        ) +
        `<div class="viewtools">${select(
          "categories",
          "Category",
          categories.map((c) => [c.id, c.name]),
          cat,
        ).replace("categorys", "categories")}${select(
          "setup-type",
          "Type",
          [...new Set(references.map((r) => r.kind))].sort().map((k) => [k, k]),
          type,
        )}<span class="badge">${refs.length} of ${references.length}</span><button class="plain" data-action="clear">Reset</button></div>` +
        (refs.length ? refRows(refs, "References") : empty())
      );
    return (
      back("home", "Categories") +
      header("Model index", "Find Studio engines, external inputs and the models behind them.") +
      `<div class="viewtools">${select("runtime", "Source", Object.entries(sources), source)}${select(
        "categories",
        "Category",
        categories.map((c) => [c.id, c.name]),
        cat,
      ).replace("categorys", "categories")}${select(
        "setup-type",
        "Setup type",
        [...new Set(engines.map(setup))].map((s) => [s, s]),
        type,
      )}<span class="badge">${matches.length} of ${engines.length} registry entries</span><button class="plain" data-action="clear">Reset</button></div>
    <p class="note">Includes ${engines.length - 1} model and integration IDs plus the custom worker input. <a href="#references">Browse ${references.length} model references</a> or <a href="#custom">add your own</a>.</p>${matches.length ? modelRows(matches) : refs.length ? "" : empty()}${refRows(refs)}`
    );
  }
  function category(c, viewId) {
    const view = byId(c.views, viewId);
    const local = view?.studio || c.studio;
    const choices = c.models.map(engine);
    request = {
      kind: "category",
      category: c.id,
      models: c.models,
      references: c.references,
      view: view ?? null,
      studio: local,
      test: (view || c.views[0]).test,
    };
    const demos = (related[c.id] ?? []).map((id) => byId(tasks, id)).filter(Boolean);
    const combos = stacks.filter((s) => s.categories.includes(c.id));
    return (
      back("home", byId(groups, c.group).title) +
      highlight(c.name, c.description, local) +
      `<div class="cols category-detail"><div><h2 class="sub">Models <span class="badge">${choices.length}</span></h2>
   <p class="note">${view ? "Support for " + esc(view.shortLabel) + " in Studio." : "Select a view to see which engines support it."}</p>
   ${modelRows(choices, view)}${row("#custom", "Add a custom model", "Use the external API with this category.")}${refRows(refsFor(c))}</div>
   <div><h2 class="sub">Try it</h2>
   <div class="actions">${["pose", "hands"].includes(c.id) ? `<a class="btn solid" href="#${demos[0].id}">Compare on your file ${arrow}</a>` : ""}${recipes[c.id] ? `<a class="btn" href="?stack=${recipes[c.id]}">Run web recipe ${arrow}</a>` : ""}</div>
   <div class="info"><h3>${esc((view || c.views[0]).title)}</h3><p>${esc(request.test)}</p>
   <p>${localLink(local, "Try in local Gym")}</p></div>
   <div class="row"><h2 class="sub">Gym views <span class="badge">${c.views.length}</span></h2>${view ? `<a href="#category/${c.id}">Clear view</a>` : ""}</div>
   ${c.views.map((v) => row("#category/" + c.id + "/" + v.id, v.shortLabel, v.description, v === view ? '<span class="badge">Selected</span>' : "")).join("")}
   ${demos.length ? '<h2 class="sub">Related examples</h2>' + demos.map((t) => row("#" + t.id, t.title, "MediaPipe · " + t.desc)).join("") : ""}
   </div></div>${combos.length ? '<h2 class="sub">Stacks using ' + esc(c.shortName) + "</h2>" + combos.map((s) => row("#stack/" + s.id, s.title, s.description)).join("") : ""}`
    );
  }
  function model(m, viewId) {
    const view = byId(allViews, viewId);
    if (view && !m.categories.some((k) => getCategory(k).views.includes(view))) return empty();
    const categoryId = m.categories.find((k) => getCategory(k).views.includes(view)) || m.category;
    const active = getCategory(categoryId);
    const studio = active ? m.studioByCategory[active.id] : null;
    const target =
      studio && view && active.views.includes(view)
        ? studio + "&dimension=" + encodeURIComponent(view.id)
        : studio;
    const requires =
      m.runtime === "external"
        ? "Connect the external input or worker first."
        : {
            browser: "Check browser support and required model files.",
            ready: "Check the Hub dependencies and device support.",
            downloadable: "Download the model weights in Studio before running.",
            exportable: "Export compatible model weights before running.",
          }[m.tier];
    request = {
      kind: "engine",
      engine: m.id,
      routingNote: m.routingNote,
      files: m.files,
      references: m.references,
      category: categoryId,
      source: m.source,
      runtime: m.runtime,
      tier: m.tier,
      view: view?.id,
      studio: target,
      setup: m.setup || requires,
      test: view?.test || active?.views[0]?.test || "Verify the external input using a synthetic frame.",
      support: view?.support[m.id],
    };
    return (
      back("models", "Model index") +
      highlight(m.title, m.name, target) +
      `<p class="key">${m.id}</p>
   <div class="cols"><div><h2 class="sub">Requirements</h2>${chips([sources[m.sourceType], m.runtime, setup(m)])}
   <div class="info"><p>${esc(requires)}</p>${m.detail ? `<p>${esc(m.detail)}</p>` : ""}${m.downloadKey ? `<p class="key">Download key · ${esc(m.downloadKey)}</p>` : ""}${m.setup ? `<p class="key">${esc(m.setup)}</p>` : ""}</div>
   ${m.routingNote ? `<div class="info"><h3>Check the active model</h3><p>${esc(m.routingNote)}</p></div>` : ""}
   ${m.files.map(fileInfo).join("")}
   ${m.aliases.length ? `<p class="key">Legacy IDs · ${esc(m.aliases.join(", "))}</p>` : ""}
   ${m.searchTerms.length ? `<p class="key">Related names and files · ${esc(m.searchTerms.join(" · "))}</p>` : ""}
   <a class="jump" href="${m.source}" rel="noopener" target="_blank">Registry source ↗</a>
   ${refRows(refsFor(m), "Related references")}
   <h2 class="sub">What to test</h2><p>${esc(request.test)}</p>
   <p class="note local-help">Confirm the active engine before interpreting results. <a href="#tests">About the tests</a></p></div>
   <div>${
     m.categories
       .map((id) => {
         const c = getCategory(id);
         return `<h2 class="sub"><a href="#category/${id}">${esc(c.name)} →</a></h2>${c.views.map((v) => row("#model/" + m.id + "/" + v.id, v.shortLabel, v === view ? v.test : v.description, `<span class="support ${v.support[m.id]}">${v.support[m.id]}</span>`)).join("")}`;
       })
       .join("") || row("#custom", "Custom models", "Use the external API with a custom category or worker.")
   }</div></div>`
    );
  }
  function reference(r) {
    const links = (r.guides || (r.guide ? [r.guide] : [])).map((id) => byId(tasks, id));
    const study = r.kind === "Training";
    request = {
      ...r,
      referenceType: r.kind,
      kind: "reference",
      guidePages: links.map((t) => t.page || "./#" + t.id),
      studio: study ? custom.training : undefined,
    };
    return (
      back("references", "Model references") +
      highlight(r.title, r.description, study ? custom.training : null) +
      chips([r.kind, ...r.categories.map((k) => getCategory(k).name)]) +
      `<div class="cols"><div><h2 class="sub">Source and setup</h2>
        ${r.file ? fileInfo(r.file) : ""}
        ${r.terms.length ? `<p class="key">${esc(r.terms.join(" · "))}</p>` : ""}
        <p><a class="jump" target="_blank" rel="noopener" href="${esc(r.source)}">View source ↗</a></p>
        ${r.benchmark ? `<div class="info"><h3>Provider measurement</h3><p>${esc(r.benchmark)}</p><a href="#tests">About the tests</a></div>` : ""}
        ${!r.option && !r.benchmark ? '<p class="note local-help">This reference has no separate Studio selector. Check the source for availability and prerequisites.</p>' : ""}
        ${links.map((t) => `<p><a class="btn solid" ${r.option ? 'data-compare-model="' + esc(r.option.name) + '"' : ""} href="#${t.id}">${r.option ? "Compare in browser" : "Open task"} · ${esc(t.title)} →</a></p>`).join("")}
        </div><div><h2 class="sub">What to test</h2><p>${esc(r.test)}</p>
        ${r.engines.length ? '<h2 class="sub">Related Studio entries</h2>' + modelRows(r.engines.map(engine)) : ""}
        ${r.categories.map((k) => row("#category/" + k, getCategory(k).name, "See models and Gym views.")).join("")}
        </div></div>`
    );
  }
  function stack(s) {
    request = { kind: "stack", ...s };
    return (
      back("stacks", "Stacks") +
      highlight(s.title, s.description, s.studio) +
      `<h2 class="sub">Test the stack</h2><p>${esc(s.test)}</p><h2 class="sub">Default models</h2>${modelRows(s.categories.map((k) => engine(s.models[k])))}<h2 class="sub">Explore alternatives</h2>${s.categories.map((k) => row("#category/" + k, getCategory(k).name, label(getCategory(k).models.length, "model"))).join("")}`
    );
  }
  function idea(s) {
    const t = s.target;
    request = { kind: "discover", ...s, test: s.gestureHint };
    const next =
      t.kind === "stack"
        ? row("#stack/" + t.stackId, "Explore the stack", "View models and related categories.")
        : t.kind === "solo"
          ? row(
              "#category/" + t.categoryId + "/" + t.dimensionId,
              getCategory(t.categoryId).name,
              "See the corresponding Gym view and compatible models.",
            )
          : row("#custom", "Local tools", "Launch the workflow in Studio.");
    return (
      back("discover", "Discover") +
      highlight(s.title, s.description, s.studio) +
      `<div class="cols feature">${media(s.id)}<div><h2 class="sub">Try it in Studio</h2><p>${esc(s.gestureHint)}</p>${next}</div></div>`
    );
  }
  function page(route, filter, cat, source, type, searching) {
    request = null;
    const [sectionId, id, viewId] = route.split("/");
    if (route === "home") return home(filter, searching);
    if (route === "references") return models(cat, source, type, true);
    if (sectionId === "reference" && byId(references, id)) return reference(byId(references, id));
    if (route === "models") return models(cat, source, type);
    if (sectionId === "category" && getCategory(id)) return category(getCategory(id), viewId);
    if (sectionId === "model" && engine(id)) return model(engine(id), viewId);
    if (sectionId === "stack" && byId(stacks, id)) return stack(byId(stacks, id));
    if (byId(ideas, route)) return idea(byId(ideas, route));
    if (route === "stacks")
      return (
        header("Stacks", "Try combinations of models and controls in the local Gym.") +
        row("#custom", "Custom Sandbox Stack", "Choose your own categories and engines.") +
        stackGroups
          .map(
            (g) =>
              `<h2 class="sub">${esc(g.title)} <span class="badge">${stacks.filter((s) => s.group === g.id).length}</span></h2>` +
              stacks
                .filter((s) => s.group === g.id)
                .map((s) => row("#stack/" + s.id, s.title, s.description))
                .join(""),
          )
          .join("")
      );
    if (route === "discover")
      return (
        header("Discover", "Explore interactive experiments from Spatial Tracker Studio.") +
        grid(
          discover
            .map((g) =>
              section(
                g.title,
                g.subtitle,
                g.cards,
                (s) => tile(s.id, s.id, s.title, s.description, [s.gestureHint]),
                "idea",
              ),
            )
            .join(""),
        )
      );
    if (route === "custom") {
      request = {
        kind: "custom",
        ...custom,
        test: "Use a synthetic frame to verify the custom output and active engine ID.",
      };
      return (
        back("home", "Library") +
        highlight(
          "Custom models & stacks",
          "Use your own model, register a category or combine engines in the local Studio.",
        ) +
        `<div class="wider"><div class="info"><h3>Start Studio</h3><p>Follow the <a href="https://github.com/wpulier/spatial-tracker#readme" target="_blank" rel="noopener">project setup guide</a> and start the local Hub on port 8770. The links below open on your own computer.</p></div>
     ${[
       ["Custom Sandbox Stack", "Combine models, categories and controls.", custom.stack],
       [
         "Custom categories & external workers",
         "Open Models & Hardware and choose Add Category / Model. Use POST /api/frame to supply your own signals.",
         custom.model,
       ],
       [
         "Train or import a model",
         "Use local training tools and check the model format before import.",
         custom.training,
       ],
     ]
       .map(
         ([name, desc, link]) =>
           `<h2 class="sub">${name}</h2><p>${desc}</p><p class="local-help">${localLink(link)}</p>`,
       )
       .join("")}
     ${row("#model/" + custom.input, "External API", "Inspect the universal custom worker input.")}</div>`
      );
    }
    return null;
  }
  function agent() {
    if (!request) return;
    const catalog = new URL("./library.json", location.href).href;
    const title = document.querySelector("main h1").textContent;
    const details = { ...request, catalog, media: null, results: null };
    promptSheet(
      `${request.kind === "reference" ? "Check the source and availability first. This is a reference, not an engine ID. Use a compatible implementation only if confirmed. State what you could verify. Investigate" : "Test"} ${title} with Spatial Tracker. Read ${catalog} for model IDs, prerequisites and Studio instructions. Use the following selection.\n\n${JSON.stringify(request, null, 2)}\n\nCheck compatibility and model files first. Use a synthetic sample and keep input local. Verify the actual engine and routing status, report any fallback or unavailable output, and return reproducible steps. Do not claim accuracy without independently approved labels.`,
      details,
    );
  }
  return { rail, page, agent };
}
