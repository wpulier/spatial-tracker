import { createInteraction, type InteractionOptions, type InteractionEvent } from "./interaction";
import type { BrowserPluginAssetOptions } from "../core/plugin-types";
import type { SpatialFrame } from "../protocol";
import type { TrackerStore } from "../runtime/tracker-store";
export * from "./interaction";

export interface TrackerOptions extends InteractionOptions {
  capabilities?: string[];
  assets?: BrowserPluginAssetOptions;
  onError?: (error: Error) => void;
}
export type Listener = (frame: SpatialFrame, events: InteractionEvent[]) => void;

const builtins = new Map([
  ["hands", "browser:mediapipe-hands"],
  ["pose", "browser:mediapipe-holistic"],
  ["face", "browser:mediapipe-face"],
  ["optics", "browser:canvas-light-probe"],
  ["geometry", "browser:sobel-hough"],
]);

/** No browser APIs, model downloads or camera access until start(). */
export function createTracker(options: TrackerOptions = {}) {
  const listeners = new Set<Listener>();
  let store: TrackerStore | undefined;
  let unsub: (() => void) | undefined;
  let epoch = 0,
    disposed = false;
  let pending: Promise<void> | undefined;
  function stop() {
    epoch++;
    pending = undefined;
    unsub?.();
    unsub = undefined;
    store?.dispose();
    store = undefined;
  }
  async function open(seq: number) {
    const dispatch = createInteraction(options);
    const { TrackerStore } = await import("../runtime/tracker-store");
    if (seq !== epoch) return;
    const categories = [...new Set(options.capabilities ?? options.recipe?.capabilities ?? ["hands"])];
    if (!categories.length) throw new Error("Select at least one camera capability");
    const models = new Map(builtins);
    const custom = new Map<string, import("../core/plugin-types").BrowserEnginePlugin>();
    try {
      for (const p of options.plugins ?? []) {
        if (!p.model) continue;
        const plugin = p.model();
        const { id, modality } = plugin.descriptor;
        if (
          !id.startsWith("browser:") ||
          modality !== plugin.categoryId ||
          custom.has(modality) ||
          [...models.values()].includes(id)
        ) {
          plugin.dispose();
          throw new Error("Expected one unique browser: model per category");
        }
        custom.set(modality, plugin);
        models.set(modality, id);
      }
      for (const id of categories) if (!models.has(id)) throw new Error("Missing browser plugin for " + id);
      const pins = Object.fromEntries(categories.map((id) => [id, models.get(id)!]));
      const session = new TrackerStore({
        serviceUrl: null,
        assets: options.assets,
        project: {
          id: "spatial-web",
          name: "Spatial Tracker",
          description: "Browser controls",
          categories,
          recommendedModels: pins,
          productionModels: pins,
          actions: categories.includes("hands") ? ["aim", "select", "pan", "zoom"] : [],
        },
      });
      store = session;
      session.mount();
      const router = await session.getPipeline().ensureBrowserRouterLoaded();
      if (seq !== epoch) return;
      for (const [category, plugin] of custom) {
        if (router.getPlugin(plugin.descriptor.id)) throw new Error("Built-in model id already exists");
        router.registerPlugin(plugin);
        custom.delete(category); // The router now owns teardown.
      }
      unsub = session.channel.subscribe((frame) => {
        if (seq !== epoch) return;
        try {
          const events = dispatch(frame);
          for (const listener of listeners) listener(frame, events);
        } catch (cause) {
          (options.onError ?? console.error)(cause instanceof Error ? cause : new Error(String(cause)));
        }
      });
      await session.actions.start("webcam");
      if (seq !== epoch) return;
      const state = session.getState();
      if (!state.running) throw new Error(state.error || "Could not open the camera");
    } finally {
      for (const plugin of custom.values()) plugin.dispose();
    }
  }
  return {
    start(): Promise<void> {
      if (disposed) return Promise.reject(new Error("Tracker disposed"));
      if (pending) return pending;
      const seq = ++epoch;
      pending = open(seq).catch((error) => {
        if (seq !== epoch) return;
        stop();
        throw error;
      });
      return pending;
    },
    stop,
    subscribe(listener: Listener) {
      if (disposed) throw new Error("Tracker disposed");
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      listeners.clear();
      for (const plugin of options.plugins ?? []) plugin.dispose?.();
    },
  };
}
