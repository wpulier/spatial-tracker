"use client";

import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Film,
  FlaskConical,
  GitCompareArrows,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Unlink,
} from "lucide-react";
import { resolveModelForStack } from "../core/defaults-store";
import {
  DEFAULT_ACTION_SHAPERS,
  formatZoomCurveSummary,
  mergeActionShapers,
} from "../core/serving-controls";
import {
  getCategories,
  getCategory,
  getModelDisplayName,
  getModelRuntimeTag,
  getModelsForCategory,
  getPrimitivesForAction,
  resolveActionBindingsTable,
} from "../core/registry";
import type { CategoryId } from "../protocol";
import { ActiveGesturePill, useLiveGestureState } from "./ActiveGesturePill";
import { getHumanEngineNameById } from "./human-labels";
import { useSpatialTracker } from "./provider";
import { ServingTuneDrawer } from "./ServingTuneDrawer";

export interface DefaultsHubViewProps {
  /** @deprecated Per-project defaults now live in the Powering tab */
  consumerName?: string;
  onTestSoloInGym: (categoryId: CategoryId) => void;
  onTestStackInGym: (stackId: string) => void;
  onOpenStackInSandbox?: (stackId: string) => void;
  onCompareSolo: (categoryId: CategoryId) => void;
  onCompareStack?: (stackId: string) => void;
  /** Optional shortcut to jump to the Powering tab for per-project overrides */
  onOpenPowering?: () => void;
}

/**
 * Tracker Global Defaults Hub (strictly decoupled from per-project config in `Powering`):
 * 1. Tier 1: Global Category Defaults (winning model per category — inherited by all projects unless pinned)
 * 2. Tier 2: Reusable Stack Preset Inspector & Library (shared presets any project can adopt)
 */
export function DefaultsHubView({
  onTestSoloInGym,
  onTestStackInGym,
  onOpenStackInSandbox,
  onCompareSolo,
  onCompareStack,
  onOpenPowering,
}: DefaultsHubViewProps) {
  const tracker = useSpatialTracker();
  const liveGesture = useLiveGestureState();
  const [copiedStackId, setCopiedStackId] = useState<string | null>(null);
  const [editingStackId, setEditingStackId] = useState<string>(
    () => tracker.defaults.stacks[0]?.id ?? tracker.activeConsumerStack.id,
  );
  const [tuneTarget, setTuneTarget] = useState<{
    categories: CategoryId[];
    initialCategoryId?: CategoryId;
    stackId?: string | null;
    title: string;
  } | null>(null);

  const categories = getCategories();
  const inspectedStack =
    tracker.defaults.stacks.find((s) => s.id === editingStackId) ??
    tracker.defaults.stacks[0] ??
    tracker.activeConsumerStack;

  // Live-sync the inspected stack into the gesture engine ONLY while the camera/clip is already running,
  // so browsing heavy stacks while stopped never unexpectedly spins up 6 models!
  const enterStackGymFn = tracker.enterStackGym;
  useEffect(() => {
    if (!tracker.running) return;
    if (
      tracker.session.mode === "gym-stack" &&
      tracker.session.activeStackId === inspectedStack.id
    ) {
      return;
    }
    enterStackGymFn(inspectedStack.id);
  }, [
    tracker.running,
    inspectedStack.id,
    tracker.session.mode,
    tracker.session.activeStackId,
    enterStackGymFn,
  ]);

  const inspectedActionRows = resolveActionBindingsTable({
    actionBindings: inspectedStack.actionBindings,
    resolveModel: (categoryId) =>
      resolveModelForStack(tracker.defaults, inspectedStack.id, categoryId),
    catalog: tracker.engines,
  });

  const handleModelChoiceForStack = (
    stackId: string,
    categoryId: CategoryId,
    choice: string,
  ) => {
    if (choice === "__inherit__") {
      tracker.unpinStackModel(stackId, categoryId);
    } else {
      tracker.pinStackModel(stackId, categoryId, choice);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. TIER 1: TRACKER GLOBAL CATEGORY DEFAULTS (ALL CATEGORIES) */}
      <section className="rounded-2xl border border-emerald-400/20 bg-[#0B0E17] p-5 shadow-[0_18px_50px_rgba(0,0,0,0.35)]">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/12 px-2 py-0.5 text-[9.5px] font-semibold tracking-wide text-emerald-200 uppercase">
                <Star size={9} className="fill-current" />
                Tracker Global
              </span>
              <h2 className="text-[15px] font-semibold text-white">Category Defaults</h2>
            </div>
            <p className="mt-0.5 text-[11.5px] text-white/50">
              Best model per category across Tracker. Powered projects inherit these automatically unless they pin a project-specific override.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenPowering && (
              <button
                type="button"
                onClick={onOpenPowering}
                className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/20"
              >
                Per-Project Overrides → Powering
              </button>
            )}
            <button
              type="button"
              onClick={() => tracker.resetDefaults()}
              className="inline-flex items-center gap-1 rounded-xl border border-white/12 bg-white/[0.04] px-2.5 py-1.5 text-[11px] text-white/70 hover:bg-white/10 hover:text-white"
            >
              <RotateCcw size={11} />
              Reset Factory Defaults
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr className="border-b border-white/[0.07] bg-white/[0.02] text-[10.5px] font-semibold tracking-wider text-white/45 uppercase">
                <th className="px-3.5 py-2">Category</th>
                <th className="px-3.5 py-2">Winning Default Model</th>
                <th className="px-3.5 py-2">Runtime</th>
                <th className="px-3.5 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {categories.map((cat) => {
                const defaultModelId =
                  tracker.defaults.categoryDefaults[cat.id] ?? cat.defaultModelId;
                const options = getModelsForCategory(cat.id, tracker.engines);
                return (
                  <tr key={cat.id} className="hover:bg-white/[0.02]">
                    <td className="px-3.5 py-2.5">
                      <div className="font-medium text-white">{cat.name}</div>
                      <div className="text-[10px] text-white/45">{cat.tagline}</div>
                    </td>
                    <td className="px-3.5 py-2.5">
                      <select
                        aria-label={`Default model for ${cat.name}`}
                        value={defaultModelId}
                        onChange={(e) => tracker.setCategoryDefault(cat.id, e.target.value)}
                        className="rounded-lg border border-white/12 bg-black/45 px-2.5 py-1.5 text-[11.5px] text-white outline-none focus:border-emerald-400/50"
                      >
                        {options.map((opt) => (
                          <option key={opt.id} value={opt.id} className="bg-[#0B0E17] text-white">
                            {getHumanEngineNameById(opt.id, tracker.engines)}
                            {!opt.available ? " (Not Live)" : ""}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-[11px] text-white/55">
                      {getModelRuntimeTag(defaultModelId, tracker.engines)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setTuneTarget({
                              categories: [cat.id],
                              initialCategoryId: cat.id,
                              stackId: null,
                              title: `Tune ${cat.shortName} Default`,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-white/80 hover:bg-white/10 hover:text-white"
                        >
                          <SlidersHorizontal size={10} /> Tune
                        </button>
                        <button
                          type="button"
                          onClick={() => onTestSoloInGym(cat.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-white/80 hover:bg-white/10 hover:text-white"
                        >
                          <Sparkles size={10} /> Gym
                        </button>
                        <button
                          type="button"
                          onClick={() => onCompareSolo(cat.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-white/80 hover:bg-white/10 hover:text-white"
                        >
                          <GitCompareArrows size={10} /> Compare
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. REUSABLE STACK PRESET EDITOR (Shared Templates — per-project overrides live in Powering) */}
      <section className="rounded-2xl border border-white/[0.09] bg-[#0B0F18] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.08] pb-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/35 bg-sky-500/12 px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-sky-200 uppercase">
                <SlidersHorizontal size={10} />
                Editing Stack Preset
              </span>
            </div>
            <h3 className="text-[16px] font-semibold tracking-tight text-white">
              {inspectedStack.name}
            </h3>
            <p className="max-w-2xl text-[12px] text-white/60">{inspectedStack.tagline}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Select stack preset to inspect and edit"
              value={inspectedStack.id}
              onChange={(e) => setEditingStackId(e.target.value)}
              className="rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-[12px] font-medium text-white outline-none focus:border-emerald-400/50"
            >
              {tracker.defaults.stacks.map((s) => (
                <option key={s.id} value={s.id} className="bg-[#0B0F18] text-white">
                  {s.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                setTuneTarget({
                  categories: inspectedStack.categories,
                  initialCategoryId: inspectedStack.categories[0],
                  stackId: inspectedStack.id,
                  title: `Tune ${inspectedStack.name}`,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/14 bg-white/[0.05] px-3 py-2 text-[11.5px] font-medium text-white/85 transition hover:bg-white/12 hover:text-white"
            >
              <SlidersHorizontal size={12} />
              Tune
            </button>
            <button
              type="button"
              onClick={() => onTestStackInGym(inspectedStack.id)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-[11.5px] font-semibold text-[#07090F] transition hover:bg-emerald-300"
            >
              <Sparkles size={12} />
              Test in Gym
            </button>
          </div>
        </div>

        {/* Live Registration Strip: always shows what's registering right now without switching tabs */}
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#080B13] px-3 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <ActiveGesturePill
              variant="inline"
              showTelemetry
              contextLabel={tracker.running ? `Live Preview · ${inspectedStack.name}` : undefined}
            />
          </div>

          {!tracker.running ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  tracker.enterStackGym(inspectedStack.id);
                  void tracker.smartStart();
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-400 px-2.5 py-1 text-[10.5px] font-semibold text-[#05080D] transition hover:bg-emerald-300"
              >
                <Play size={10} />
                Test Gestures Live
              </button>
              <button
                type="button"
                onClick={() => {
                  tracker.enterStackGym(inspectedStack.id);
                  void tracker.selectRecordedScenario("viewport-navigation");
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.05] px-2.5 py-1 text-[10.5px] font-medium text-white/80 transition hover:bg-white/12 hover:text-white"
              >
                <Film size={10} />
                Demo Clip
              </button>
            </div>
          ) : (
            <span className="text-[10.5px] text-white/50">
              Edits below take effect on the very next frame
            </span>
          )}
        </div>

        {/* Stack Category Models Strip (Inline Pin Override or Inherit Category Default) */}
        <div className="mt-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wider text-white/45 uppercase">
              Models Active in {inspectedStack.name}
            </span>
            <span className="text-[10.5px] text-white/45">
              Inherits Category Default unless pinned specifically for this stack
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {inspectedStack.categories.map((catId) => {
              const resolved = resolveModelForStack(tracker.defaults, inspectedStack.id, catId);
              const catName = getCategory(catId)?.shortName ?? catId;
              const isPinned = resolved.source === "stack-override";
              const catDefaultId =
                tracker.defaults.categoryDefaults[catId] ?? getCategory(catId)?.defaultModelId ?? "";
              const opts = getModelsForCategory(catId, tracker.engines);
              return (
                <div
                  key={catId}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] ${
                    isPinned
                      ? "border-sky-400/35 bg-sky-500/12 text-sky-100"
                      : "border-white/[0.09] bg-white/[0.03] text-white/80"
                  }`}
                >
                  <span className="font-medium text-white/55">{catName}:</span>
                  <select
                    aria-label={`${inspectedStack.name} ${catName} model`}
                    value={isPinned ? resolved.modelId : "__inherit__"}
                    onChange={(e) =>
                      handleModelChoiceForStack(inspectedStack.id, catId, e.target.value)
                    }
                    className="cursor-pointer bg-transparent font-medium text-white outline-none"
                  >
                    <option value="__inherit__" className="bg-[#0B0F18] text-emerald-200">
                      Inherit Default ({getModelDisplayName(catDefaultId, tracker.engines)})
                    </option>
                    {opts.map((opt) => (
                      <option key={opt.id} value={opt.id} className="bg-[#0B0F18] text-white">
                        Pin: {getHumanEngineNameById(opt.id, tracker.engines)}
                        {!opt.available ? " (offline)" : ""}
                      </option>
                    ))}
                  </select>
                  {isPinned && (
                    <button
                      type="button"
                      title="Unpin to inherit Category Default"
                      onClick={() => tracker.unpinStackModel(inspectedStack.id, catId)}
                      className="rounded p-0.5 text-sky-200 hover:bg-sky-400/20"
                    >
                      <Unlink size={10} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Tier 3: Gesture -> Action -> Backing Models Table (Inline Gesture + Backing Model Swap!) */}
        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wider text-white/45 uppercase">
              Gestures & Backing Models for {inspectedStack.name}
            </span>
            <span className="text-[10.5px] text-white/45">
              Flip gestures or swap backing models inline — saves directly to this stack
            </span>
          </div>

          <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-white/[0.07] bg-white/[0.02] text-[10.5px] font-semibold tracking-wider text-white/45 uppercase">
                  <th className="px-3.5 py-2">Action</th>
                  <th className="px-3.5 py-2">Gesture</th>
                  <th className="px-3.5 py-2">Backing Model(s)</th>
                  <th className="px-3.5 py-2 text-right">Active</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {inspectedActionRows.map((row) => {
                  const primitives = getPrimitivesForAction(row.action.id);
                  const isRowFiring =
                    tracker.running &&
                    liveGesture.active &&
                    liveGesture.channel === row.action.id;
                  return (
                    <tr
                      key={row.action.id}
                      className={`transition-colors ${
                        isRowFiring ? "bg-emerald-500/[0.09]" : "hover:bg-white/[0.02]"
                      }`}
                    >
                      <td className="px-3.5 py-2.5">
                        <div className="flex items-center gap-1.5 font-medium text-white">
                          {isRowFiring && (
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor: liveGesture.accentHex,
                                boxShadow: `0 0 8px ${liveGesture.accentHex}`,
                              }}
                            />
                          )}
                          <span>{row.action.label}</span>
                          {isRowFiring && (
                            <span className="rounded bg-emerald-400/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-wide text-emerald-200 uppercase">
                              Live
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-white/45">{row.action.hint}</div>
                      </td>
                      <td className="px-3.5 py-2.5">
                        <select
                          aria-label={`${row.action.label} gesture`}
                          value={row.primitive?.id ?? ""}
                          onChange={(e) =>
                            tracker.setStackGestureBinding(
                              inspectedStack.id,
                              row.action.id,
                              e.target.value as typeof row.primitive extends { id: infer T }
                                ? T
                                : string,
                            )
                          }
                          className="rounded-lg border border-white/12 bg-black/45 px-2.5 py-1.5 text-[11.5px] text-white outline-none focus:border-emerald-400/50"
                        >
                          {primitives.map((p) => (
                            <option key={p.id} value={p.id} className="bg-[#0B0F18] text-white">
                              {p.label}
                            </option>
                          ))}
                        </select>
                        {(row.conflictWarning || row.capabilityWarning) && (
                          <div className="mt-1 text-[10px] text-amber-300">
                            {row.conflictWarning || row.capabilityWarning}
                          </div>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {row.backingModels.map((bm) => {
                            const isPinned = bm.source === "stack-override";
                            const catDefaultId =
                              tracker.defaults.categoryDefaults[bm.categoryId] ??
                              getCategory(bm.categoryId)?.defaultModelId ??
                              "";
                            const opts = getModelsForCategory(bm.categoryId, tracker.engines);
                            return (
                              <span
                                key={bm.categoryId}
                                className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] ${
                                  isPinned
                                    ? "border-sky-400/35 bg-sky-500/12 text-sky-100"
                                    : "border-white/[0.09] bg-white/[0.04] text-white"
                                }`}
                              >
                                <span className="text-white/50">{bm.categoryName}:</span>
                                <select
                                  aria-label={`Backing ${bm.categoryName} model for ${row.action.label}`}
                                  value={isPinned ? bm.modelId : "__inherit__"}
                                  onChange={(e) =>
                                    handleModelChoiceForStack(
                                      inspectedStack.id,
                                      bm.categoryId,
                                      e.target.value,
                                    )
                                  }
                                  className="cursor-pointer bg-transparent font-medium text-white outline-none"
                                >
                                  <option value="__inherit__" className="bg-[#0B0F18] text-emerald-200">
                                    Default ({getModelDisplayName(catDefaultId, tracker.engines)})
                                  </option>
                                  {opts.map((opt) => (
                                    <option
                                      key={opt.id}
                                      value={opt.id}
                                      className="bg-[#0B0F18] text-white"
                                    >
                                      Pin: {getHumanEngineNameById(opt.id, tracker.engines)}
                                      {!opt.available ? " (offline)" : ""}
                                    </option>
                                  ))}
                                </select>
                                {isPinned && (
                                  <button
                                    type="button"
                                    title="Reset to Category Default"
                                    onClick={() =>
                                      tracker.unpinStackModel(inspectedStack.id, bm.categoryId)
                                    }
                                    className="rounded p-0.5 text-sky-200 hover:bg-sky-400/20"
                                  >
                                    <Unlink size={9} />
                                  </button>
                                )}
                              </span>
                            );
                          })}
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            tracker.setStackGestureEnabled(
                              inspectedStack.id,
                              row.action.id,
                              !row.enabled,
                            )
                          }
                          className={`rounded-lg border px-2.5 py-1 text-[10.5px] font-semibold transition ${
                            row.enabled
                              ? "border-emerald-400/40 bg-emerald-500/18 text-emerald-200"
                              : "border-white/10 bg-white/[0.04] text-white/45 hover:text-white"
                          }`}
                        >
                          {row.enabled ? "ON" : "OFF"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* 3. REUSABLE STACK PRESETS LIBRARY */}
      <section className="space-y-3">
        <div>
          <h3 className="text-[14px] font-semibold text-white">Reusable Stack Presets</h3>
          <p className="text-[11px] text-white/50">
            Shared multi-category templates inheriting your Category Defaults above unless pinned.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {tracker.defaults.stacks.map((stack) => {
            const isEditing = inspectedStack.id === stack.id;
            return (
              <div
                key={stack.id}
                className={`flex flex-col justify-between rounded-2xl border p-4 transition ${
                  isEditing
                    ? "border-sky-400/35 bg-sky-500/[0.05]"
                    : "border-white/[0.08] bg-[#0B0E17]"
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-[13px] font-semibold text-white">{stack.name}</h4>
                      <p className="mt-0.5 text-[11px] text-white/50">{stack.purpose}</p>
                    </div>
                  </div>

                  {/* Category Chips: Inherited vs Pinned */}
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {stack.categories.map((catId) => {
                      const resolved = resolveModelForStack(tracker.defaults, stack.id, catId);
                      const catName = getCategory(catId)?.shortName ?? catId;
                      const isPinned = resolved.source === "stack-override";
                      return (
                        <span
                          key={catId}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] ${
                            isPinned
                              ? "border-sky-400/35 bg-sky-500/12 text-sky-100"
                              : "border-white/[0.08] bg-white/[0.03] text-white/70"
                          }`}
                        >
                          <span className="font-medium">{catName}:</span>
                          <span className="truncate max-w-[110px]">
                            {getModelDisplayName(resolved.modelId, tracker.engines)}
                          </span>
                          {isPinned && (
                            <button
                              type="button"
                              title="Unpin to inherit Category Default"
                              onClick={() => tracker.unpinStackModel(stack.id, catId)}
                              className="ml-0.5 rounded p-0.5 text-sky-200 hover:bg-sky-400/20"
                            >
                              <Unlink size={9} />
                            </button>
                          )}
                        </span>
                      );
                    })}
                    {(stack.categories.includes("hands") || Boolean(stack.actionShapers?.zoom)) && (
                      <button
                        type="button"
                        onClick={() =>
                          setTuneTarget({
                            categories: stack.categories,
                            initialCategoryId: stack.categories[0],
                            stackId: stack.id,
                            title: `Tune ${stack.name}`,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/25 bg-emerald-500/[0.08] px-2 py-1 font-mono text-[10px] text-emerald-200 hover:bg-emerald-500/18"
                      >
                        Zoom: {formatZoomCurveSummary(mergeActionShapers(DEFAULT_ACTION_SHAPERS, stack.actionShapers).zoom)}
                      </button>
                    )}
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingStackId(stack.id);
                        if (typeof window !== "undefined") {
                          window.scrollTo({ top: 0, behavior: "smooth" });
                        }
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[10.5px] font-medium transition ${
                        inspectedStack.id === stack.id
                          ? "border-sky-400/45 bg-sky-500/18 text-sky-100"
                          : "border-white/12 bg-white/[0.04] text-white/85 hover:bg-white/10"
                      }`}
                    >
                      <SlidersHorizontal size={10} />
                      {inspectedStack.id === stack.id ? "Editing" : "Edit"}
                    </button>
                    <button
                      type="button"
                      onClick={() => onTestStackInGym(stack.id)}
                      className="rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-medium text-white/80 hover:bg-white/10"
                    >
                      Gym
                    </button>
                    {onOpenStackInSandbox && (
                      <button
                        type="button"
                        onClick={() => onOpenStackInSandbox(stack.id)}
                        title="Open this stack in Sandbox to add/remove categories"
                        className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 text-[10.5px] font-medium text-white/75 hover:bg-white/10 hover:text-white"
                      >
                        <FlaskConical size={10} />
                        Sandbox
                      </button>
                    )}
                    {onCompareStack && (
                      <button
                        type="button"
                        onClick={() => onCompareStack(stack.id)}
                        title="Run Stacked A/B/C comparison"
                        className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 text-[10.5px] font-medium text-white/75 hover:bg-white/10 hover:text-white"
                      >
                        <GitCompareArrows size={10} />
                        Compare
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      title="Copy JSON recipe"
                      onClick={() => {
                        void navigator.clipboard.writeText(
                          tracker.exportFullStackRecipe(stack.id),
                        );
                        setCopiedStackId(stack.id);
                        window.setTimeout(() => setCopiedStackId(null), 1600);
                      }}
                      className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 text-white/60 hover:bg-white/10 hover:text-white"
                    >
                      {copiedStackId === stack.id ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                    {!stack.builtIn && (
                      <button
                        type="button"
                        title="Delete custom stack"
                        onClick={() => tracker.deleteStack(stack.id)}
                        className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 text-white/55 hover:border-rose-400/40 hover:bg-rose-500/15 hover:text-rose-200"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <ServingTuneDrawer
        open={tuneTarget !== null}
        onClose={() => setTuneTarget(null)}
        mode="defaults"
        categories={tuneTarget?.categories ?? ["hands"]}
        initialCategoryId={tuneTarget?.initialCategoryId}
        stackId={tuneTarget?.stackId ?? null}
        title={tuneTarget?.title}
      />
    </div>
  );
}
