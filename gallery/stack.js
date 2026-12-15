import { library, interaction, tests } from "../web/recipes/library.mjs";

export const github = "https://github.com/wpulier/spatial-tracker";
export const publicSite = "https://wpulier.github.io/spatial-tracker/";
const triggers = {
  "air-cursor": ["Pinch fingers", "Drag a disc", "pinch my fingers"],
  "infinite-canvas": ["Spread hands", "Zoom canvas", "spread my hands apart"],
  "motion-mirror": ["Raise a hand", "Light up pose", "raise a hand"],
  "head-controller": ["Turn head", "Steer a face", "turn my head"],
  "interactive-zones": ["Enter a zone", "Highlight zone", "move a fingertip into the zone"],
  "custom-gesture": ["Open palm", "Next slide", "open my palm"],
};

export const effects = {
  color: {
    label: "Switch colors",
    code: 'document.body.style.backgroundColor = ["#3048ea", "#077b65", "#ae3977"][count % 3];',
  },
  slide: {
    label: "Next slide",
    verb: "Advance one slide",
    code: 'document.dispatchEvent(new CustomEvent("next-slide", { detail: count }));',
  },
  light: {
    label: "Toggle light",
    verb: "Toggle the light",
    code: 'document.body.classList.toggle("light-on", count % 2 === 1);',
  },
};

export function describe({ item, effect }) {
  const [trigger, original, when] = triggers[item.id] ?? [item.title, item.action, item.cue];
  const action = effect ? effects[effect].label : original;
  const title = effect ? trigger + " → " + action : item.title;
  const verb = effects[effect]?.verb || action;
  const task = effect ? verb + " when I " + when + ". Wait for release before triggering again." : item.task;
  const cue = effect
    ? when.replace("my ", "your ").replace(/^./, (c) => c.toUpperCase()) + " to " + verb.toLowerCase() + "."
    : item.cue;
  return { trigger, original, action, title, task, cue };
}

export function stackURL({ item, level, effect }, origin = publicSite) {
  const url = new URL("./", origin);
  url.searchParams.set("stack", item.id);
  url.searchParams.set("level", level);
  if (effect) url.searchParams.set("effect", effect);
  return url.href;
}

// Only known recipe ids, an integer threshold and a built-in effect cross the sharing boundary.
export function parseStack(url) {
  const { searchParams, hash } = new URL(url);
  const item = library.find((entry) => entry.id === (searchParams.get("stack") ?? hash.slice(1)));
  if (!item) return null;
  const level = Number(searchParams.get("level") ?? item.initial);
  const effect = searchParams.get("effect") ?? "";
  if (!Number.isInteger(level) || level < 10 || level > 90) return null;
  if (effect && !Object.hasOwn(effects, effect)) return null;
  return { item, level, effect };
}

export function stackOptions({ item, level, effect }) {
  const options = interaction(item, level);
  if (effect) {
    const event = item.id === "interactive-zones" ? "zone.pad.enter" : item.action;
    options.recipe.bindings = { ...options.recipe.bindings, [event]: effect };
  }
  return options;
}

export function stackTests(stack) {
  return tests(stack.item, stack.level).map((test) => ({
    ...test,
    ...stackOptions(stack),
    expected: test.expected.map((action) => stack.effect || action),
  }));
}

export function snippet({ item, level, effect }) {
  const behavior = effect ? effects[effect].code : 'console.log("' + item.action + '", count);';
  return [
    'import { createTracker } from "spatial-tracker";',
    'import { getRecipe } from "spatial-tracker/recipes";',
    "",
    "let count = 0;",
    "const tracker = createTracker({",
    '  ...getRecipe("' + item.id + '", ' + level + "),",
    "  actions: {",
    '    "' + item.action + '": () => {',
    "      count++;",
    "      " + behavior,
    "    },",
    "  },",
    "});",
    "",
    "// Connect these to your existing controls.",
    'document.querySelector("#start").onclick = () => tracker.start().catch(console.error);',
    'document.querySelector("#stop").onclick = tracker.stop;',
    "// Call tracker.dispose() when removing this UI.",
  ].join("\n");
}

export function submissionURL(stack) {
  const { trigger, action } = describe(stack);
  const url = new URL(github + "/issues/new");
  url.searchParams.set("title", "[Stack] " + trigger + " → " + action);
  url.searchParams.set(
    "body",
    [
      "[Try this stack in the gallery](" + stackURL(stack) + ")",
      "",
      "- Trigger: " + trigger,
      "- Action: " + action,
      "- " + stack.item.setting + ": " + stack.level + "%",
      "- Synthetic checks: held once and empty scene passed.",
      "",
      "### What I built",
      "<!-- Describe your use case here. Keep the gallery link above so people can remix your stack. -->",
      "",
      "### What to watch for",
      stack.item.failure,
    ].join("\n"),
  );
  return url.href;
}

export const browseURL = github + "/issues?q=" + encodeURIComponent('is:issue is:open in:title "[Stack]"');
export const searchURL =
  "https://api.github.com/search/issues?sort=created&order=desc&per_page=30&q=" +
  encodeURIComponent('repo:wpulier/spatial-tracker is:issue is:open in:title "[Stack]"');

// Reconstruct previews from validated settings. Never embed contributed markup, links or code.
export function fromSubmission(issue) {
  if (!Number.isSafeInteger(issue.number) || !issue.title?.startsWith("[Stack]")) return null;
  const match = issue.body?.match(/\[Try this stack in the gallery\]\((https:[^\s)]+)\)/);
  if (!match?.[1].startsWith(publicSite + "?")) return null;
  const stack = parseStack(match[1]);
  return stack && { stack, number: issue.number };
}
