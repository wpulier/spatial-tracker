// Build-only projection. Studio remains the authority for menu membership, capabilities and routing.
import {
  CATEGORY_GROUPS,
  getCategories,
  getModelsForCategory,
  getModelDimensionSupport,
  mergeModelCatalog,
} from "../src/core/registry";
import { BUILTIN_STACKS, STACK_GROUPS, getStackGroupId } from "../src/core/defaults-store";
import { BROWSER_ENGINE_CATALOG, EXTERNAL_ENGINE_CATALOG } from "../src/protocol";
import { ALL_BUILTIN_GYM_SCENARIOS } from "../src/gym/index";
import { DISCOVER_GROUPS } from "../src/react/GymDiscoverGallery";
import manifest from "../manifest/spatial-tracker-manifest.json";
import { expandModels } from "./model-references.js";
import { catalog as provider } from "./library-data.js";

const models = mergeModelCatalog(manifest.backendModels.map((m) => ({ ...m, modality: m.category })));
const gym = new Map(ALL_BUILTIN_GYM_SCENARIOS.map((s) => [s.id, s]));
const local = (params) => "http://127.0.0.1:8770/studio/?" + new URLSearchParams(params);
const studioLink = (category, model) => local({ category, model });
const entryId = "external:ingest";
const categories = getCategories().map((c) => {
  const members = getModelsForCategory(c.id, models);
  const views = c.dimensions.map((d) => {
    const scenario = gym.get(d.gymScenarioId);
    if (!scenario) throw Error("Unregistered view " + d.id);
    return {
      id: d.id,
      title: d.label,
      shortLabel: d.shortLabel,
      description: d.tagline,
      scenario: scenario.id,
      test: scenario.coachingText || scenario.tagline,
      signals: d.signalPaths,
      keywords: d.keywords ?? [],
      studio: local({ dimension: d.id }),
      support: Object.fromEntries(members.map((m) => [m.id, getModelDimensionSupport(m.id, d.id, members)])),
    };
  });
  return {
    id: c.id,
    group: c.group,
    name: c.name,
    shortName: c.shortName,
    description: c.tagline,
    defaultModelId: c.defaultModelId,
    page: "./#category/" + c.id,
    studio: local({ category: c.id }),
    models: members.map((m) => m.id),
    views,
  };
});
const engines = models.map((m) => {
  const sourceType = m.id.startsWith("browser:")
    ? "browser"
    : m.id.startsWith("external:")
      ? "external"
      : "hub";
  const matches = categories.filter((c) => c.models.includes(m.id));
  return {
    id: m.id,
    category: m.id === entryId ? null : m.modality,
    categories: matches.map((c) => c.id),
    title: m.shortLabel,
    name: m.label,
    sourceType,
    runtime: sourceType === "browser" ? m.runtimeTag : m.runtime,
    runtimeTag: m.runtimeTag,
    tier: sourceType === "browser" ? "browser" : m.tier,
    action: m.id === entryId ? "custom-input" : "check-prerequisites",
    page: "./#model/" + m.id,
    aliases: Object.keys(manifest.legacyEngineAliases).filter(
      (a) => manifest.legacyEngineAliases[a] === m.id,
    ),
    source:
      "https://github.com/wpulier/spatial-tracker/blob/main/" +
      (sourceType === "hub" ? "manifest/spatial-tracker-manifest.json" : "src/protocol.ts"),
    setup: m.setupCommand,
    downloadKey: m.downloadKey,
    detail: m.plainNote ?? (sourceType === "external" ? m.statusDetail : undefined),
    studioByCategory: Object.fromEntries(matches.map((c) => [c.id, studioLink(c.id, m.id)])),
  };
});
const stacks = BUILTIN_STACKS.map((s) => {
  const scenario = gym.get(s.gymScenarioId);
  if (!scenario) throw Error("Unknown stack scenario " + s.id);
  return {
    id: s.id,
    title: s.name,
    group: getStackGroupId(s),
    description: s.tagline,
    scenario: s.gymScenarioId,
    categories: s.categories,
    test: scenario.coachingText || scenario.tagline,
    models: Object.fromEntries(
      s.categories.map((k) => [
        k,
        s.modelOverrides?.[k] || categories.find((c) => c.id === k).defaultModelId,
      ]),
    ),
    page: "./#stack/" + s.id,
    studio: local({ stack: s.id }),
  };
});
// The Gym's AR & Creative menu exposes this second scenario for Depth Creative.
const orb = gym.get("stack-sun-orb");
stacks.push({
  ...stacks.find((s) => s.id === "depth-creative"),
  id: orb.id,
  scenario: orb.id,
  title: "Luminous Sun Orb AR",
  description: orb.tagline,
  test: orb.coachingText || orb.tagline,
  page: "./#stack/" + orb.id,
  studio: local({ stack: "depth-creative", scenario: orb.id }),
});
const discover = DISCOVER_GROUPS.map(({ id, title, filterLabel, subtitle, cards }) => ({
  id,
  title,
  filterLabel,
  subtitle,
  cards: cards.map((card) => {
    const t = card.target;
    const params =
      t.kind === "solo"
        ? { dimension: t.dimensionId, scenario: t.scenarioId }
        : t.kind === "stack"
          ? { stack: t.stackId }
          : t.workflow === "scope-osc"
            ? { tab: "gym", workbench: "scope" }
            : { discover: "1" };
    return { ...card, page: "./#" + card.id, studio: local(params) };
  }),
}));
const groups = CATEGORY_GROUPS.filter((g) => categories.some((c) => c.group === g.id));
const stackGroups = STACK_GROUPS.filter((g) => stacks.some((s) => s.group === g.id));
const custom = {
  input: entryId,
  stack: local({ stack: "custom" }),
  model: local({ tab: "sandbox" }),
  training: local({ tab: "train" }),
  page: "./#custom",
};
const expected = [...BROWSER_ENGINE_CATALOG, ...manifest.backendModels, ...EXTERNAL_ENGINE_CATALOG];
if (
  engines.length !== expected.length ||
  expected.some((m) => !engines.some((e) => e.id === m.id)) ||
  engines.some((m) => m.id !== entryId && !m.categories.length) ||
  categories.some((c) => !groups.some((g) => g.id === c.group) || !c.models.includes(c.defaultModelId)) ||
  stacks.some((s) => !stackGroups.some((g) => g.id === s.group))
)
  throw Error("Incomplete Studio catalog");
const inventory = expandModels(engines, categories, manifest, provider.tasks);
export const studio = { ...inventory, groups, categories, engines, stackGroups, stacks, discover, custom };
export const catalog = {
  ...provider,
  ...studio,
  studioInstructions: [
    "Only engines are Studio selectors. References describe checkpoints, components, examples, research, training and provider tests. Follow each source and its action. Verify the actual checkpoint and routingNote before attributing any output.",
    "The hosted library is read-only. Local Studio links require a running Spatial Tracker instance on port 8770. Never assume that a listed engine is installed or active.",
    "See the project README for setup. Confirm the required hardware, model downloads and licenses. Start with a synthetic input. Keep private files local.",
    "Select the category, model and view by exact ID. Check the reported engine and routing status. Report missing setup, fallback or unsupported signals separately. A local observation is not an accuracy score.",
  ],
};

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DiscoverCardFigure } from "../src/react/DiscoverCardFigure";
export const artwork = Object.fromEntries(
  discover.flatMap((group) =>
    group.cards.map(({ id }) => [
      id,
      renderToStaticMarkup(createElement(DiscoverCardFigure, { cardId: id })),
    ]),
  ),
);
