/**
 * Gym recordings as QA studies (docs/QA_STUDIES.md › "The Gym as a QA arena").
 *
 * A recording made in the Studio Gym lands in the study for what was running:
 *   tracker/gym/<scenarioId>   a Solo scenario (e.g. solo-hands)
 *   tracker/gym/<stackId>      a saved Stack (e.g. expert-sky-solo)
 * and carries everything a later experiment needs: the full live settings (recipe sections), where
 * that scenario's defaults are saved (so a winning run can be promoted into them), which gestures were
 * performed, and the label kinds the study's scorer can grade. It never carries a goal: that stays
 * empty until a person says it.
 */
import { mergeActionShapers } from "./serving-controls";
import type { StackActionBinding, GymScenarioOverride, SpatialDefaultsState } from "./defaults-store";
import {
  createInitialLabSession,
  enterSoloGymSession,
  enterStackGymSession,
  resolveSoloScenarioBindingOps,
  type LabSessionState,
} from "./session-store";

export const GYM_PROJECT_ID = "tracker";
export const GYM_SURFACE = "gym";

/** Recipe sections, the shape scripts/lib/experiment-matrix.mjs and service/datasets/scenario_defaults.py use. */
export interface GymRecipe {
  modelOverrides: Record<string, string>;
  modelParamOverrides: Record<string, Record<string, unknown>>;
  actionBindings: Record<string, StackActionBinding>;
  interactionConfig: Record<string, unknown>;
  calibrationOverrides: Record<string, unknown>;
  actionShapers: Record<string, unknown>;
  activeStackId: string | null;
}

export type GymDefaultsTarget =
  | { kind: "gym-solo"; categoryId: string; scenarioId: string }
  | { kind: "gym-stack"; stackId: string; scenarioId: string };

/**
 * What the scenario runs with on a fresh entry: its saved defaults (stack, or category default +
 * scenario bindings + promoted overrides), without anything tuned live during the session. Experiments
 * compare against this, not against whatever happened to be live when a clip was recorded.
 */
export function savedScenarioRecipe(
  session: LabSessionState,
  defaults: SpatialDefaultsState,
  scenarioId: string,
  pluginBindings?: Partial<Record<string, { enabled: boolean; primitiveId: string }>>,
): GymRecipe | null {
  const base = createInitialLabSession(defaults, [], session.mode);
  if (session.mode === "gym-stack" && session.activeStackId) {
    return sessionRecipe(enterStackGymSession(base, defaults, session.activeStackId));
  }
  if (session.mode !== "gym-solo" || !session.soloCategoryId) return null;
  const fresh = enterSoloGymSession(base, defaults, session.soloCategoryId);
  const override = defaults.gymScenarioOverrides?.[scenarioId];
  const bindings: Record<string, StackActionBinding> = { ...fresh.actionBindings };
  const ops = resolveSoloScenarioBindingOps(bindings, mergeScenarioBindings(pluginBindings, override) as never);
  for (const f of ops.flips) bindings[f.actionId] = { enabled: true, primitiveId: f.primitiveId } as StackActionBinding;
  for (const a of ops.disables) bindings[a] = { ...bindings[a], enabled: false } as StackActionBinding;
  return sessionRecipe({
    ...fresh,
    actionBindings: bindings,
    calibration: {
      ...fresh.calibration,
      ...((override?.calibrationOverrides as object) ?? {}),
      actionShapers: override?.actionShapers
        ? mergeActionShapers(mergeActionShapers(undefined, fresh.calibration.actionShapers), override.actionShapers)
        : fresh.calibration.actionShapers,
    },
  });
}

export interface GymStudyStamp {
  projectId: string;
  surface: string;
  study: string;
  studyTitle: string;
  studyLabels: { kinds: string[]; howTo: string };
  defaultsTarget: GymDefaultsTarget;
  recipe: GymRecipe;
  /** The scenario's saved defaults at record time (the baseline experiments compare against). */
  savedRecipe?: GymRecipe | null;
  /** Gesture per action that was live, e.g. { select: "pinch-down" } (gesture A/B tests match on it). */
  performed: Record<string, string>;
  gym: { mode: "solo" | "stack"; scenarioId: string; categoryId: string | null; stackId: string | null };
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null)) as T;
const STUDY_ID = /[^a-z0-9-]+/g;

export function toGymStudyId(id: string): string {
  return id.toLowerCase().replace(STUDY_ID, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "gym";
}

/** Everything that was live, as recipe sections (camera facts like mirrorX stay in, promotion skips them). */
export function sessionRecipe(session: LabSessionState): GymRecipe {
  const modelOverrides: Record<string, string> = {};
  for (const [cat, slot] of Object.entries(session.router || {})) {
    if (slot?.enabled && slot.primaryEngineId) modelOverrides[cat] = slot.primaryEngineId;
  }
  const { modelParams, actionShapers, ...calibration } = (session.calibration || {}) as unknown as Record<string, unknown> & {
    modelParams?: Record<string, Record<string, unknown>>;
    actionShapers?: Record<string, unknown>;
  };
  const params: Record<string, Record<string, unknown>> = {};
  // Serving params are saved per model id (and some per category): keep the ones for what was live.
  for (const [cat, id] of Object.entries(modelOverrides)) {
    for (const key of [id, cat]) if (modelParams?.[key]) params[key] = clone(modelParams[key]);
  }
  return {
    modelOverrides,
    modelParamOverrides: params,
    actionBindings: clone(session.actionBindings || {}),
    interactionConfig: clone((session.interactionConfig || {}) as unknown as Record<string, unknown>),
    calibrationOverrides: clone(calibration),
    actionShapers: clone(actionShapers || {}),
    activeStackId: session.activeStackId ?? null,
  };
}

/**
 * Label kinds the default scorer (gesture-events) grades, from the actions that were live:
 * select → "select", close → "dismiss", plus "rest" (stretches where nothing should fire).
 * Continuous actions (aim, pan, zoom) need their own scorer and kinds, set once the goal is known.
 */
export function gymLabelKinds(bindings: Record<string, StackActionBinding | undefined>): string[] {
  const kinds: string[] = [];
  if (bindings.select?.enabled) kinds.push("select");
  if (bindings.close?.enabled) kinds.push("dismiss");
  if (kinds.length) kinds.push("rest");
  return kinds;
}

export function performedGestures(bindings: Record<string, StackActionBinding | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [action, b] of Object.entries(bindings)) if (b?.enabled && b.primitiveId) out[action] = String(b.primitiveId);
  return out;
}

// ── which study Rec Test files into (the Gym zone's "Record into") ──────────────────────────────

const RECORD_TARGETS_KEY = "spatial-tracker-gym-record-targets-v1";

/** One key per Gym context: a Solo scenario or a Stack. */
export function gymContextKey(session: Pick<LabSessionState, "mode" | "activeStackId">, scenarioId: string): string | null {
  if (session.mode === "gym-solo") return `solo:${scenarioId}`;
  if (session.mode === "gym-stack" && session.activeStackId) return `stack:${session.activeStackId}`;
  return null;
}

function readTargets(): Record<string, string> {
  try {
    const raw = globalThis.localStorage?.getItem(RECORD_TARGETS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

const targetListeners = new Set<() => void>();

/** Subscribe to changes made via `setGymRecordTarget` so top & bottom Gym controls stay in sync. */
export function subscribeGymRecordTarget(listener: () => void): () => void {
  targetListeners.add(listener);
  return () => {
    targetListeners.delete(listener);
  };
}

/** The study chosen in the Gym zone for this context, or null for the context's own study. */
export function getGymRecordTarget(key: string | null): string | null {
  return key ? readTargets()[key] ?? null : null;
}

export function setGymRecordTarget(key: string | null, studyId: string | null): void {
  if (!key) return;
  const all = readTargets();
  if (studyId) all[key] = studyId;
  else delete all[key];
  try {
    globalThis.localStorage?.setItem(RECORD_TARGETS_KEY, JSON.stringify(all));
  } catch {
    // per-viewer convenience only
  }
  for (const fn of targetListeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

/** True when a Gym study belongs to the active Solo scenario or Stack. */
export function studyBelongsToGymContext(
  study: { surface: string; id: string; defaultsTarget?: { kind?: string; stackId?: string; scenarioId?: string } | null },
  session: Pick<LabSessionState, "mode" | "activeStackId">,
  scenarioId: string,
): boolean {
  if (study.surface !== GYM_SURFACE) return false;
  if (session.mode === "gym-stack" && session.activeStackId) {
    const own = toGymStudyId(session.activeStackId);
    if (study.id === own) return true;
    return study.defaultsTarget?.kind === "gym-stack" && study.defaultsTarget.stackId === session.activeStackId;
  }
  if (session.mode === "gym-solo") {
    const own = toGymStudyId(scenarioId);
    if (study.id === own) return true;
    return study.defaultsTarget?.kind === "gym-solo" && study.defaultsTarget.scenarioId === scenarioId;
  }
  return false;
}

/** The study a Gym recording belongs to, or null outside the Gym (or in an unsaved custom stack). */
export function gymStudyStamp(
  session: LabSessionState,
  opts: { scenarioId: string; scenarioTitle?: string | null; stackName?: string | null; studyId?: string | null },
): GymStudyStamp | null {
  const recipe = sessionRecipe(session);
  const kinds = gymLabelKinds(recipe.actionBindings);
  const labels = {
    kinds,
    howTo:
      "From the original video: mark each select (the moment the gesture means 'click') and dismiss, and 'rest' stretches where the hands move but nothing should fire.",
  };
  const performed = performedGestures(recipe.actionBindings);
  if (session.mode === "gym-solo" && session.soloCategoryId) {
    const scenarioId = opts.scenarioId;
    return {
      projectId: GYM_PROJECT_ID,
      surface: GYM_SURFACE,
      study: opts.studyId ? toGymStudyId(opts.studyId) : toGymStudyId(scenarioId),
      studyTitle: `Gym · ${opts.scenarioTitle || scenarioId}`,
      studyLabels: labels,
      defaultsTarget: { kind: "gym-solo", categoryId: session.soloCategoryId, scenarioId },
      recipe,
      performed,
      gym: { mode: "solo", scenarioId, categoryId: session.soloCategoryId, stackId: null },
    };
  }
  if (session.mode === "gym-stack" && session.activeStackId) {
    return {
      projectId: GYM_PROJECT_ID,
      surface: GYM_SURFACE,
      study: opts.studyId ? toGymStudyId(opts.studyId) : toGymStudyId(session.activeStackId),
      studyTitle: `Gym stack · ${opts.stackName || session.activeStackId}`,
      studyLabels: labels,
      defaultsTarget: { kind: "gym-stack", stackId: session.activeStackId, scenarioId: opts.scenarioId },
      recipe,
      performed,
      gym: { mode: "stack", scenarioId: opts.scenarioId, categoryId: null, stackId: session.activeStackId },
    };
  }
  return null;
}

/**
 * A Solo scenario's bindings: the plugin's own, with anything promoted into the hub's
 * `gymScenarioOverrides[scenarioId]` laid over them per action.
 */
export function mergeScenarioBindings<B extends { enabled: boolean; primitiveId: string }>(
  pluginBindings: Partial<Record<string, B>> | undefined,
  override: GymScenarioOverride | undefined,
): Partial<Record<string, B>> | undefined {
  const promoted = override?.actionBindings;
  if (!promoted || !Object.keys(promoted).length) return pluginBindings;
  const out: Partial<Record<string, B>> = { ...(pluginBindings || {}) };
  for (const [action, patch] of Object.entries(promoted)) {
    const base = out[action];
    const merged = { enabled: base?.enabled ?? true, primitiveId: base?.primitiveId ?? "", ...base, ...patch } as B;
    if (merged.primitiveId) out[action] = merged;
  }
  return out;
}

// ── promoted here, not yet shipped (factory defaults are what every new install and project starts with) ──

export interface UnshippedChange {
  path: string;
  factory: unknown;
  saved: unknown;
}

function leafDiff(factory: unknown, saved: unknown, prefix: string, out: UnshippedChange[]): void {
  if (saved && typeof saved === "object" && !Array.isArray(saved)) {
    const f = factory && typeof factory === "object" ? (factory as Record<string, unknown>) : {};
    for (const [k, v] of Object.entries(saved as Record<string, unknown>)) leafDiff(f[k], v, prefix ? `${prefix}.${k}` : k, out);
    return;
  }
  if (/(^|\.)mirrorX$/.test(prefix)) return; // a camera fact, never a default worth shipping
  if (saved !== undefined && JSON.stringify(saved) !== JSON.stringify(factory)) out.push({ path: prefix, factory: factory ?? null, saved });
}

/**
 * What this machine's saved Gym defaults for a scenario or stack carry that the tracker's factory
 * defaults don't (promotions, Save to Stack). Shipping them is a code change: src/core/defaults-store.ts
 * (BUILTIN_STACKS, factory category defaults) or the scenario plugin's soloActionBindings.
 */
export function unshippedDefaults(
  saved: {
    stacks: ReadonlyArray<{ id: string }>;
    categoryDefaults?: Record<string, string>;
    gymScenarioOverrides?: Record<string, GymScenarioOverride>;
  },
  factory: { stacks: ReadonlyArray<{ id: string }>; categoryDefaults?: Record<string, string> },
  target: { kind: string; stackId?: string; scenarioId?: string; categoryId?: string },
  pluginBindings?: Record<string, unknown>,
): UnshippedChange[] {
  const out: UnshippedChange[] = [];
  if (target.kind === "gym-stack" && target.stackId) {
    const s = saved.stacks.find((x) => x.id === target.stackId) as Record<string, unknown> | undefined;
    const f = factory.stacks.find((x) => x.id === target.stackId) as Record<string, unknown> | undefined;
    if (!s || !f) return out;
    for (const k of ["modelOverrides", "actionBindings", "interactionConfig", "calibrationOverrides", "modelParamOverrides"]) leafDiff(f[k], s[k], k, out);
    return out;
  }
  if (target.kind === "gym-solo" && target.scenarioId) {
    if (target.categoryId) {
      leafDiff(factory.categoryDefaults?.[target.categoryId], saved.categoryDefaults?.[target.categoryId], `categoryDefaults.${target.categoryId}`, out);
    }
    const ov = saved.gymScenarioOverrides?.[target.scenarioId];
    if (!ov) return out;
    leafDiff(pluginBindings ?? {}, ov.actionBindings, "actionBindings", out);
    leafDiff({}, ov.calibrationOverrides, "calibrationOverrides", out);
    leafDiff({}, ov.actionShapers, "actionShapers", out);
  }
  return out;
}
