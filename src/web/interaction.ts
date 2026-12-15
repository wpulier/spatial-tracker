import { SpatialRecipeRunner, type SpatialProjectRecipe } from "../core/spatial-recipe";
import type { BrowserEnginePlugin } from "../core/plugin-types";
import type { SpatialFrame, SpatialControlSignals } from "../protocol";

export type { SpatialFrame, SpatialControlSignals, SpatialProjectRecipe, BrowserEnginePlugin };
export type { BrowserFrameInput, BrowserFramePatch, BrowserPluginAssetOptions } from "../core/plugin-types";

export interface Recipe {
  version: 1;
  id: string;
  capabilities: string[];
  /** Optional standard Spatial Tracker zones and signal chains. */
  spatial?: SpatialProjectRecipe;
  /** Map event names to app action names. */
  bindings?: Record<string, string>;
}

export type FrameInput = Partial<Omit<SpatialFrame, "controls">> & {
  timestampMs: number;
  controls?: Partial<SpatialControlSignals>;
};

export interface InteractionEvent {
  name: string;
  action: string;
  timestampMs: number;
}

export type Action = (frame: SpatialFrame, event: InteractionEvent) => void;

export interface Plugin {
  id: string;
  /** Creates one executable browser model per camera session. */
  model?: () => BrowserEnginePlugin;
  /** A true transition emits one event named after the plugin. */
  gesture?: (frame: SpatialFrame, state: Record<string, unknown>) => boolean;
  actions?: Record<string, Action>;
  dispose?: () => void;
}

export interface InteractionOptions {
  recipe?: Recipe;
  plugins?: readonly Plugin[];
  actions?: Record<string, Action>;
}

export function defineRecipe(recipe: Recipe): Recipe {
  if (recipe.version !== 1 || !recipe.id?.trim() || !recipe.capabilities?.length) {
    throw new Error("Expected a version 1 recipe with an id and capabilities");
  }
  if (
    recipe.spatial?.routerGates.some(
      (rule) => rule.then.triggerOnDemand || rule.then.enableModalities?.length,
    )
  ) {
    throw new Error("Use the full SDK for model wake rules or Hub requests");
  }
  return recipe;
}

export function definePlugin<T extends Plugin>(plugin: T): T {
  if (!plugin.id?.trim() || !(plugin.gesture || plugin.model || plugin.actions)) {
    throw new Error("A plugin needs an id and a gesture, model or actions");
  }
  return plugin;
}

/** Identical event dispatch for live frames, synthetic fixtures and recorded signals. */
export function createInteraction(options: InteractionOptions = {}) {
  const { recipe, plugins = [] } = options;
  if (recipe) defineRecipe(recipe);
  const runner = new SpatialRecipeRunner(recipe?.spatial);
  const actions = new Map<string, Action>();
  const ids = new Set<string>(["select", "grab.start", "grab.end", "dismiss"]);
  for (const plugin of plugins) {
    definePlugin(plugin);
    if (ids.has(plugin.id)) throw new Error("Duplicate or reserved plugin id: " + plugin.id);
    ids.add(plugin.id);
    for (const [name, fn] of Object.entries(plugin.actions ?? {})) {
      if (actions.has(name)) throw new Error("Duplicate action: " + name);
      actions.set(name, fn);
    }
  }
  for (const [name, fn] of Object.entries(options.actions ?? {})) actions.set(name, fn);
  const gestures = plugins
    .filter((p) => p.gesture)
    .map((p) => ({
      plugin: p,
      state: {} as Record<string, unknown>,
      held: false,
    }));
  let previousTime: number | undefined;
  let select = 0,
    dismiss = 0,
    grabbed = false;
  return (frame: SpatialFrame): InteractionEvent[] => {
    const t = frame.timestampMs;
    if (!Number.isFinite(t) || (previousTime !== undefined && previousTime > t)) {
      throw new Error("Frames require increasing timestamps in milliseconds");
    }
    const names = new Set<string>();
    if (recipe?.spatial) {
      const result = runner.step(frame, previousTime === undefined ? 1 / 60 : (t - previousTime) / 1000);
      frame.zones = result.zones;
      frame.recipeSignals = result.signals;
      for (const zone of Object.values(result.zones)) {
        if (zone.entered) names.add("zone." + zone.id + ".enter");
        if (zone.exited) names.add("zone." + zone.id + ".exit");
        if (zone.crossedThisFrame) names.add("zone." + zone.id + ".cross");
      }
    }
    previousTime = t;
    const controls = frame.controls;
    if (controls.primaryTapSeq > select) names.add("select");
    if (controls.dismissSeq > dismiss) names.add("dismiss");
    select = controls.primaryTapSeq;
    dismiss = controls.dismissSeq;
    if (!!controls.grabActive !== grabbed) names.add(controls.grabActive ? "grab.start" : "grab.end");
    grabbed = !!controls.grabActive;
    for (const g of gestures) {
      const active = g.plugin.gesture!(frame, g.state);
      if (active && !g.held) names.add(g.plugin.id);
      g.held = active;
    }
    return Array.from(names, (name) => {
      const action = recipe?.bindings && Object.hasOwn(recipe.bindings, name) ? recipe.bindings[name] : name;
      const event = { name, action, timestampMs: t };
      actions.get(action)?.(frame, event);
      return event;
    });
  };
}
