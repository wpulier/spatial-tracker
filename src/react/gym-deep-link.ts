import { BUILTIN_STACKS } from "../core/defaults-store";
import type { StageBackdropMode } from "../core/plugin-types";
import { getAllDimensions, getCategories, getCategory } from "../core/registry";
import { ALL_BUILTIN_GYM_SCENARIOS, LEGACY_SCENARIO_ID_MAP } from "../gym";
import type { CategoryId } from "../protocol";
import type { GymWorkbenchTab } from "./GymWorkbenchDock";

export interface GymStackRef {
  readonly id: string;
  readonly gymScenarioId?: string;
}

export interface GymDeepLink {
  mode: "solo" | "stacks";
  categoryId?: CategoryId;
  /** `null` = Custom Sandbox Stack (`stack-custom`), `undefined` = not specified (solo mode). */
  stackId?: string | null;
  scenarioId?: string | null;
  discover?: boolean;
  modelId?: string | null;
  backdrop?: StageBackdropMode | null;
  workbench?: GymWorkbenchTab | null;
}

export interface GymDeepLinkState {
  mode: "solo" | "stacks";
  categoryId: CategoryId;
  stackId: string | null;
  scenarioId: string | null;
  discover?: boolean;
  backdrop?: StageBackdropMode | null;
  workbench?: GymWorkbenchTab | null;
}

const VALID_WORKBENCH: ReadonlySet<GymWorkbenchTab> = new Set(["tune", "xray", "scope", "grade"]);
const SAFE_MODEL_ID = /^[a-zA-Z0-9:._/-]{1,120}$/;

const GYM_URL_KEYS = [
  "discover",
  "stack",
  "category",
  "dimension",
  "scenario",
  "model",
  "backdrop",
  "workbench",
] as const;

function parseBackdrop(raw: string | null): StageBackdropMode | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === "ar-camera" || v === "ar") return "ar-camera";
  if (v === "canvas-pip" || v === "pip" || v === "canvas") return "canvas-pip";
  return null;
}

function parseWorkbench(raw: string | null): GymWorkbenchTab | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase() as GymWorkbenchTab;
  return VALID_WORKBENCH.has(v) ? v : null;
}

function findScenarioPlugin(raw: string | null) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const mapped = LEGACY_SCENARIO_ID_MAP[trimmed] ?? trimmed;
  return ALL_BUILTIN_GYM_SCENARIOS.find((s) => s.id === mapped) ?? null;
}

/**
 * Parse direct Gym deep-link query params from `window.location.search`.
 *
 * Supported params (all optional & composable with `?service=`, `?study=`, `?request=`):
 * - `?stack=<stackId|custom>` — open a saved stack (e.g. `sky-navigation`) or Custom Sandbox Stack (`custom`)
 * - `?category=<categoryId>` — open a Solo category (e.g. `hands`, `face`, `pose`, `depth`)
 * - `?dimension=<dimensionId>` — open a Solo capability dimension (auto-resolves category + scenario)
 * - `?scenario=<scenarioId>` — open any built-in Solo or Stacked scenario directly (auto-resolves stack/category)
 * - `?discover=1` — open the Gym Discover gallery
 * - `?model=<modelId>` — optional Solo model override on load
 * - `?backdrop=ar-camera|canvas-pip` (aliases: `ar`, `pip`)
 * - `?workbench=tune|xray|scope|grade`
 */
export function parseGymDeepLink(
  search: string,
  stacks: readonly GymStackRef[] = BUILTIN_STACKS,
): GymDeepLink | null {
  const q = new URLSearchParams(search);
  const hasAny = GYM_URL_KEYS.some((k) => q.has(k));
  if (!hasAny) return null;

  const discoverRaw = q.get("discover")?.trim().toLowerCase();
  const discover = discoverRaw === "1" || discoverRaw === "true";
  const backdrop = parseBackdrop(q.get("backdrop"));
  const workbench = parseWorkbench(q.get("workbench"));
  const rawModel = q.get("model")?.trim() ?? "";
  const modelId = rawModel && SAFE_MODEL_ID.test(rawModel) ? rawModel : null;

  const extras: Pick<GymDeepLink, "modelId" | "backdrop" | "workbench"> = {
    ...(modelId ? { modelId } : {}),
    ...(backdrop ? { backdrop } : {}),
    ...(workbench ? { workbench } : {}),
  };

  if (discover) {
    return { mode: "solo", categoryId: "hands", discover: true, ...extras };
  }

  const allStacks = stacks.length > 0 ? stacks : BUILTIN_STACKS;
  const scenarioPlugin = findScenarioPlugin(q.get("scenario"));

  // 1. Explicit `?stack=<id|custom>`
  const rawStack = q.get("stack")?.trim();
  if (rawStack) {
    if (rawStack === "custom" || rawStack === "__sandbox__") {
      return {
        mode: "stacks",
        stackId: null,
        scenarioId: scenarioPlugin?.kind === "stacked" ? scenarioPlugin.id : "stack-custom",
        ...extras,
      };
    }
    const matchedStack = allStacks.find((s) => s.id === rawStack);
    if (matchedStack) {
      return {
        mode: "stacks",
        stackId: matchedStack.id,
        scenarioId: scenarioPlugin?.kind === "stacked" ? scenarioPlugin.id : null,
        ...extras,
      };
    }
  }

  // 2. Explicit `?dimension=<id>` (auto-resolves solo category + scenario)
  const rawDim = q.get("dimension")?.trim();
  if (rawDim) {
    const dim = getAllDimensions().find((d) => d.id === rawDim);
    if (dim) {
      return {
        mode: "solo",
        categoryId: dim.categoryId,
        scenarioId: scenarioPlugin?.kind === "solo" ? scenarioPlugin.id : dim.gymScenarioId,
        ...extras,
      };
    }
  }

  // 3. Explicit `?category=<id>`
  const rawCat = q.get("category")?.trim();
  if (rawCat) {
    const cat = getCategories().find((c) => c.id === rawCat);
    if (cat) {
      return {
        mode: "solo",
        categoryId: cat.id,
        scenarioId: scenarioPlugin?.kind === "solo" ? scenarioPlugin.id : null,
        ...extras,
      };
    }
  }

  // 4. Direct `?scenario=<id>` (auto-resolves stack vs solo mode!)
  if (scenarioPlugin) {
    if (scenarioPlugin.kind === "stacked") {
      if (scenarioPlugin.id === "stack-custom") {
        return { mode: "stacks", stackId: null, scenarioId: "stack-custom", ...extras };
      }
      const stack =
        (scenarioPlugin.defaultStackId
          ? allStacks.find((s) => s.id === scenarioPlugin.defaultStackId)
          : null) ?? allStacks.find((s) => s.gymScenarioId === scenarioPlugin.id);
      if (stack) {
        return {
          mode: "stacks",
          stackId: stack.id,
          scenarioId: scenarioPlugin.id === stack.gymScenarioId ? null : scenarioPlugin.id,
          ...extras,
        };
      }
    } else {
      const dim = getAllDimensions().find((d) => d.gymScenarioId === scenarioPlugin.id);
      const catFromSoloId = getCategories().find((c) => c.soloGymId === scenarioPlugin.id);
      const catFromPlugin = scenarioPlugin.categories[0]
        ? getCategory(scenarioPlugin.categories[0])
        : undefined;
      const catId = dim?.categoryId ?? catFromSoloId?.id ?? catFromPlugin?.id;
      if (catId) {
        return {
          mode: "solo",
          categoryId: catId,
          scenarioId: scenarioPlugin.id,
          ...extras,
        };
      }
    }
  }

  // 5. Extras-only (e.g. `?backdrop=ar-camera&workbench=xray`)
  if (modelId || backdrop || workbench) {
    return { mode: "solo", categoryId: "hands", ...extras };
  }

  return null;
}

/**
 * Build a clean, minimal query string for the current Gym item while preserving non-Gym params
 * such as `service`, `project`, `study`, `request`, and `simDataset`.
 */
export function buildGymDeepLinkSearch(
  currentSearch: string,
  state: GymDeepLinkState,
  stacks: readonly GymStackRef[] = BUILTIN_STACKS,
): string {
  const q = new URLSearchParams(currentSearch);
  for (const key of GYM_URL_KEYS) {
    q.delete(key);
  }
  q.set("tab", "gym");

  if (state.discover) {
    q.set("discover", "1");
  } else if (state.mode === "stacks") {
    if (state.stackId === null) {
      q.set("stack", "custom");
    } else {
      q.set("stack", state.stackId);
      const stack = (stacks.length > 0 ? stacks : BUILTIN_STACKS).find((s) => s.id === state.stackId);
      if (state.scenarioId && state.scenarioId !== stack?.gymScenarioId) {
        q.set("scenario", state.scenarioId);
      }
    }
  } else {
    q.set("category", state.categoryId);
    const cat = getCategory(state.categoryId);
    if (state.scenarioId && state.scenarioId !== cat?.soloGymId) {
      q.set("scenario", state.scenarioId);
    }
  }

  if (state.backdrop) {
    q.set("backdrop", state.backdrop);
  }
  if (state.workbench) {
    q.set("workbench", state.workbench);
  }

  const str = q.toString();
  return str ? `?${str}` : "";
}

/** Build a full shareable URL for the current Gym item. */
export function buildGymDeepLinkUrl(
  href: string,
  state: GymDeepLinkState,
  stacks: readonly GymStackRef[] = BUILTIN_STACKS,
): string {
  const url = new URL(href);
  url.search = buildGymDeepLinkSearch(url.search, state, stacks);
  return url.toString();
}

/**
 * Build a clean query string when navigating to any non-Gym Studio tab.
 * Clears stale Gym-only params (`stack`, `category`, `scenario`, `discover`, `workbench`, etc.)
 * while preserving `service`, `project`, `study`, `request`, and `simDataset`.
 * Calling with `"home"` omits `tab` so `/studio/` remains clean.
 */
export function buildStudioTabSearch(currentSearch: string, tab: string): string {
  const q = new URLSearchParams(currentSearch);
  for (const key of GYM_URL_KEYS) {
    q.delete(key);
  }
  if (tab === "home") {
    q.delete("tab");
  } else if (tab === "datasets") {
    q.set("tab", "studies");
  } else {
    q.set("tab", tab);
  }
  const str = q.toString();
  return str ? `?${str}` : "";
}
