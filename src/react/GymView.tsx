"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  FolderPlus,
  GitCompareArrows,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import type { StageBackdropMode } from "../core/plugin-types";
import { getStackGroupId, STACK_GROUPS } from "../core/defaults-store";
import {
  CATEGORY_GROUPS,
  findNativeModelsForDimension,
  getCategories,
  getCategory,
  getCategoryDimensions,
  getExperienceActions,
  getGesturePrimitive,
  getModelById,
  getModelDimensionSupport,
  getModelDisplayName,
  getModelsForCategory,
} from "../core/registry";
import { suggestBlueprintForStack } from "../core/project-blueprints";
import { mergeScenarioBindings } from "../core/gym-study";
import { resolveSoloScenarioBindingOps } from "../core/session-store";
import { getOrFallbackGymScenario } from "../gym";
import type { CategoryId, SpatialGestureKind } from "../protocol";
import { getUnavailablePresentation } from "../runtime/model-switch-controller";
import type { ForkToProjectSeed } from "./ForkToProjectModal";
import { GestureFlipStrip } from "./GestureFlipStrip";
import { DISCOVER_GROUPS, GymDiscoverGallery } from "./GymDiscoverGallery";
import { GymInspectorPanel } from "./GymInspectorPanel";
import { GymQuickJump } from "./GymQuickJump";
import { GymStudiesZone } from "./GymStudiesZone";
import { GymWorkbenchDock, type GymWorkbenchTab } from "./GymWorkbenchDock";
import {
  getHumanEngineNameById,
  getHumanEngineNoteById,
  getModelSuperpowersById,
} from "./human-labels";
import { useSpatialTracker, useSpatialTrackerActions } from "./provider";
import { ValidationHeroStage, type StageTelemetrySnapshot } from "./ValidationHeroStage";
import { VerifiedModelPill } from "./VerifiedModelPill";

export interface GymViewProps {
  onJumpToCompare: (kind: "solo" | "stacked", targetId: string) => void;
  onOpenHardwareModal: () => void;
  onOpenDataset?: (datasetId: string) => void;
  onForkToProject?: (seed: ForkToProjectSeed) => void;
  consumerName: string;
  initialMode?: "solo" | "stacks";
  initialSoloCategoryId?: CategoryId;
  /** `null` = Custom Sandbox Stack (`stack-custom`) */
  initialStackId?: string | null;
  /** Open on this scenario / experiment (e.g. a sim-live run of a study recorded in it). */
  initialScenarioId?: string | null;
  onGymTargetChange?: (target: {
    mode: "solo" | "stacks";
    categoryId: CategoryId;
    stackId: string | null;
  }) => void;
}

export function GymView({
  onJumpToCompare,
  onOpenHardwareModal,
  onOpenDataset,
  onForkToProject,
  consumerName,
  initialMode,
  initialSoloCategoryId,
  initialStackId,
  initialScenarioId,
  onGymTargetChange,
}: GymViewProps) {
  const tracker = useSpatialTracker();
  const actions = useSpatialTrackerActions();

  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [railTab, setRailTab] = useState<"solo" | "stacks">(() =>
    initialMode ?? (tracker.session.mode === "gym-stack" ? "stacks" : "solo"),
  );
  const [selectedCategoryId, setSelectedCategoryId] = useState<CategoryId>(
    () => initialSoloCategoryId ?? tracker.session.soloCategoryId ?? "hands",
  );
  const [selectedStackId, setSelectedStackId] = useState<string | null>(() => {
    if (initialStackId !== undefined) return initialStackId;
    if (tracker.session.mode === "gym-stack") return tracker.session.activeStackId;
    return tracker.activeConsumerStack.id;
  });
  // Allow choosing Sun Orb AR alongside Depth Brush inside the depth-creative stack
  const [scenarioOverrideId, setScenarioOverrideId] = useState<string | null>(initialScenarioId ?? null);
  const [backdropOverride, setBackdropOverride] = useState<StageBackdropMode | null>(null);
  const [showOfflineModels, setShowOfflineModels] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchTab, setWorkbenchTab] = useState<GymWorkbenchTab>("xray");
  const [telemetry, setTelemetry] = useState<StageTelemetrySnapshot | null>(null);
  const [intendedGesture, setIntendedGesture] = useState<SpatialGestureKind | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [soloDefaultSaved, setSoloDefaultSaved] = useState(false);
  const [stackSavedNotice, setStackSavedNotice] = useState(false);
  const [namingNewStack, setNamingNewStack] = useState(false);
  const [newStackName, setNewStackName] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const toggleGroupCollapsed = (groupId: string) =>
    setCollapsedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));

  const toggleWorkbench = (tab: GymWorkbenchTab) => {
    if (workbenchOpen && workbenchTab === tab) {
      setWorkbenchOpen(false);
    } else {
      setWorkbenchTab(tab);
      setWorkbenchOpen(true);
    }
  };

  const flashSoloDefaultSaved = () => {
    setSoloDefaultSaved(true);
    window.setTimeout(() => setSoloDefaultSaved(false), 1600);
  };

  const flashStackSaved = () => {
    setStackSavedNotice(true);
    window.setTimeout(() => setStackSavedNotice(false), 1600);
  };

  const categories = getCategories();
  const activeCategory = getCategory(selectedCategoryId) ?? categories[0];
  const activeStack =
    selectedStackId === null
      ? null
      : (tracker.defaults.stacks.find((s) => s.id === selectedStackId) ??
        tracker.defaults.stacks[0]);

  const activeScenarioId =
    railTab === "solo"
      ? (scenarioOverrideId ?? activeCategory?.soloGymId ?? "solo-hands")
      : selectedStackId === null
        ? "stack-custom"
        : (scenarioOverrideId ?? activeStack?.gymScenarioId ?? "stack-sky-nav");

  const activePlugin = getOrFallbackGymScenario(activeScenarioId);
  const scenarioOverride = tracker.defaults.gymScenarioOverrides?.[activeScenarioId];
  const backdropMode: StageBackdropMode = backdropOverride ?? activePlugin.defaultBackdrop;
  const soloDimensions = getCategoryDimensions(selectedCategoryId);
  const activeSoloDimension =
    soloDimensions.find((d) => d.gymScenarioId === activeScenarioId) ??
    soloDimensions[0] ??
    null;

  const handleSelectSoloCategory = (catId: CategoryId, overrideScenarioId?: string | null) => {
    setDiscoverOpen(false);
    setNamingNewStack(false);
    setRailTab("solo");
    setSelectedCategoryId(catId);
    setScenarioOverrideId(overrideScenarioId ?? null);
    setBackdropOverride(null);
    setShowOfflineModels(false);
    setControlsOpen(false);
    actions.enterSoloGym(catId);
    onGymTargetChange?.({ mode: "solo", categoryId: catId, stackId: selectedStackId });
  };

  const handleSelectStack = (stackId: string | null, overrideScenario?: string) => {
    setDiscoverOpen(false);
    setNamingNewStack(false);
    setRailTab("stacks");
    setSelectedStackId(stackId);
    setScenarioOverrideId(overrideScenario ?? null);
    setBackdropOverride(null);
    if (stackId === null) {
      actions.handoffSandboxToGym();
    } else {
      actions.enterStackGym(stackId);
    }
    onGymTargetChange?.({ mode: "stacks", categoryId: selectedCategoryId, stackId });
  };

  const handleLaunchFromDiscoverSolo = (
    catId: CategoryId,
    scenarioId: string,
    preferredModelId?: string | null,
  ) => {
    handleSelectSoloCategory(catId, scenarioId);
    const savedDefault = tracker.defaults.categoryDefaults[catId];
    if (preferredModelId && preferredModelId !== savedDefault) {
      actions.switchSessionModel(catId, preferredModelId);
    }
  };

  const handleLaunchFromDiscoverStack = (stackId: string) => {
    handleSelectStack(stackId);
  };

  // Declarative per-experiment Solo gesture wiring (strictly guarded to gym-solo; resets cleanly on sibling tabs)
  useEffect(() => {
    if (discoverOpen || railTab !== "solo" || tracker.session.mode !== "gym-solo") return;
    // The plugin's bindings, with anything promoted into this scenario's saved defaults laid over them.
    const ops = resolveSoloScenarioBindingOps(
      tracker.session.actionBindings,
      mergeScenarioBindings(activePlugin.soloActionBindings, scenarioOverride),
    );
    for (const flip of ops.flips) {
      actions.flipSessionGesture(flip.actionId, flip.primitiveId);
    }
    for (const actionId of ops.disables) {
      actions.toggleSessionGesture(actionId, false);
    }
  }, [
    discoverOpen,
    railTab,
    tracker.session.mode,
    tracker.session.soloCategoryId,
    tracker.session.swapSeq,
    activeScenarioId,
    activePlugin,
    scenarioOverride,
    actions,
  ]);

  // Promoted tuning for this Solo scenario (calibration, action shapers): applied once per entry,
  // and again when a promotion changes it (the hub broadcasts defaults_updated).
  const appliedOverrideRef = useRef<string | null>(null);
  useEffect(() => {
    if (discoverOpen || railTab !== "solo" || tracker.session.mode !== "gym-solo") return;
    const key = `${activeScenarioId}|${tracker.session.swapSeq}|${JSON.stringify(scenarioOverride ?? null)}`;
    if (appliedOverrideRef.current === key) return;
    appliedOverrideRef.current = key;
    if (scenarioOverride?.calibrationOverrides && Object.keys(scenarioOverride.calibrationOverrides).length) {
      actions.updateCalibration(scenarioOverride.calibrationOverrides as Parameters<typeof actions.updateCalibration>[0]);
    }
    if (scenarioOverride?.actionShapers && Object.keys(scenarioOverride.actionShapers).length) {
      actions.updateSessionActionShapers(scenarioOverride.actionShapers as Parameters<typeof actions.updateSessionActionShapers>[0]);
    }
  }, [discoverOpen, railTab, tracker.session.mode, tracker.session.swapSeq, activeScenarioId, scenarioOverride, actions]);

  const soloModels = useMemo(
    () => getModelsForCategory(selectedCategoryId, tracker.engines),
    [selectedCategoryId, tracker.engines],
  );
  const currentSoloModelId =
    tracker.config.router[selectedCategoryId]?.primaryEngineId ??
    tracker.defaults.categoryDefaults[selectedCategoryId] ??
    "";
  const savedSoloDefaultId = tracker.defaults.categoryDefaults[selectedCategoryId] ?? "";

  const readySoloModels = useMemo(
    () =>
      soloModels.filter(
        (m) => m.available || m.id === currentSoloModelId || m.id === savedSoloDefaultId,
      ),
    [soloModels, currentSoloModelId, savedSoloDefaultId],
  );
  const offlineSoloCount = Math.max(0, soloModels.length - readySoloModels.length);
  const visibleSoloModels =
    showOfflineModels || readySoloModels.length === 0 ? soloModels : readySoloModels;

  const activeDimSupport = activeSoloDimension
    ? getModelDimensionSupport(currentSoloModelId, activeSoloDimension.id, tracker.engines)
    : "native";
  const suggestedNativeModel =
    !activeSoloDimension || activeDimSupport === "native"
      ? null
      : (findNativeModelsForDimension(activeSoloDimension.id, tracker.engines).find(
          (m) => m.available && m.id !== currentSoloModelId,
        ) ?? null);

  // Stack active categories (either from custom Sandbox handoff or from the active saved stack)
  const stackCategories: CategoryId[] = useMemo(() => {
    if (selectedStackId === null) {
      const active = Object.entries(tracker.config.router)
        .filter(([, slot]) => slot?.enabled)
        .map(([k]) => k as CategoryId);
      return active.length > 0 ? active : (tracker.session.sandboxDraft?.categories ?? ["hands"]);
    }
    return activeStack?.categories ?? ["hands"];
  }, [selectedStackId, tracker.config.router, tracker.session.sandboxDraft, activeStack]);

  const hasSandboxDraft = Boolean(
    tracker.session.sandboxDraft && tracker.session.sandboxDraft.categories.length > 0,
  );

  const activeContextTitle =
    railTab === "solo"
      ? (activeCategory?.name ?? selectedCategoryId)
      : (activeStack?.name ?? "Custom Sandbox Stack");

  const activeSoloModelName = getModelDisplayName(currentSoloModelId, tracker.engines);
  const savedSoloModelName = getModelDisplayName(savedSoloDefaultId, tracker.engines);
  const activeSoloModelNote =
    getHumanEngineNoteById(currentSoloModelId, tracker.engines) || activeCategory?.tagline || "";
  const activeSoloSuperpowers = useMemo(
    () => getModelSuperpowersById(currentSoloModelId, tracker.engines),
    [currentSoloModelId, tracker.engines],
  );
  const isSoloModelSwitched = Boolean(
    currentSoloModelId && currentSoloModelId !== savedSoloDefaultId,
  );
  const isSoloTuned = tracker.sessionDirtyDiff.tuningChanged;
  const hasUnsavedSolo = isSoloModelSwitched || isSoloTuned;

  const stackDiff = tracker.sessionDirtyDiff;
  const stackDiffSummary = useMemo(() => {
    if (!stackDiff.isDirty) return "";
    const bits: string[] = [];
    const expActions = getExperienceActions();
    for (const ch of stackDiff.changedModels.slice(0, 2)) {
      const catName = ch.categoryName || getCategory(ch.categoryId)?.shortName || ch.categoryId;
      const desc = getModelById(ch.testingModelId, tracker.engines);
      const shortModel = desc?.shortLabel || getModelDisplayName(ch.testingModelId, tracker.engines);
      bits.push(`${catName} → ${shortModel}`);
    }
    if (stackDiff.changedModels.length > 2) {
      bits.push(`+${stackDiff.changedModels.length - 2} models`);
    }
    for (const g of stackDiff.changedGestures.slice(0, 2)) {
      const actionLabel = expActions.find((a) => a.id === g.actionId)?.shortLabel ?? g.actionId;
      const gestureLabel = g.testingEnabled
        ? (getGesturePrimitive(g.testingPrimitiveId)?.shortLabel ?? g.testingPrimitiveId)
        : "Off";
      bits.push(`${actionLabel} → ${gestureLabel}`);
    }
    if (stackDiff.categoriesChanged) bits.push("Stack categories changed");
    if (stackDiff.tuningChanged) bits.push("Tuning adjusted");
    return bits.join(" · ") || "Stack customized";
  }, [stackDiff, tracker.engines]);

  const discoverTotalCount = useMemo(
    () => DISCOVER_GROUPS.reduce((sum, g) => sum + g.cards.length, 0),
    [],
  );

  return (
    <div
      className={
        workbenchOpen && !discoverOpen
          ? "grid grid-cols-1 gap-3.5 lg:grid-cols-[216px_minmax(0,1fr)] xl:grid-cols-[216px_minmax(0,1fr)_368px]"
          : "grid grid-cols-1 gap-4 lg:grid-cols-[232px_minmax(0,1fr)]"
      }
    >
      {/* LEFT CALM RAIL: Quick-Jump + Discover + Solo Categories | Stacked Situations */}
      <aside className="flex flex-col gap-2.5 rounded-2xl border border-white/[0.08] bg-[#0B0E17] p-2.5">
        <GymQuickJump
          onSelectDimension={(catId, scenId) => handleSelectSoloCategory(catId, scenId)}
          onSelectStack={(stackId) => handleSelectStack(stackId)}
        />
        <button
          type="button"
          aria-pressed={discoverOpen}
          onClick={() => setDiscoverOpen((v) => !v)}
          className={`flex w-full items-center justify-between rounded-xl border px-2.5 py-2 text-[12px] font-medium transition ${
            discoverOpen
              ? "border-white/25 bg-white text-[#07090F] shadow-sm"
              : "border-white/[0.08] bg-[#07090F] text-white/80 hover:border-white/18 hover:bg-white/[0.04] hover:text-white"
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            <Compass size={13} />
            Discover
          </span>
          <span
            className={`rounded-md px-1.5 py-0.5 font-mono text-[9.5px] ${
              discoverOpen ? "bg-black/10 text-[#07090F]/75" : "bg-white/[0.05] text-white/45"
            }`}
          >
            {discoverTotalCount} ideas
          </span>
        </button>
        <div className="space-y-1">
          <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/[0.08] bg-[#07090F] p-0.5 text-[11.5px]">
            <button
              type="button"
              onClick={() => handleSelectSoloCategory(selectedCategoryId)}
              className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium transition ${
                !discoverOpen && railTab === "solo"
                  ? "bg-white text-[#07090F]"
                  : "text-white/60 hover:text-white"
              }`}
            >
              <Sparkles size={11} />
              Solo
            </button>
            <button
              type="button"
              onClick={() => handleSelectStack(selectedStackId)}
              className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium transition ${
                !discoverOpen && railTab === "stacks"
                  ? "bg-white text-[#07090F]"
                  : "text-white/60 hover:text-white"
              }`}
            >
              <Layers size={11} />
              Stacks
            </button>
          </div>
          <p className="px-1 text-center text-[10px] text-white/42">
            {discoverOpen
              ? "Browse by outcome, zero setup"
              : railTab === "solo"
                ? "Pick & test 1 AI model"
                : "Models + gestures saved together"}
          </p>
        </div>

        {railTab === "solo" ? (
          <div className="max-h-[calc(100svh-160px)] space-y-2.5 overflow-y-auto pr-0.5">
            {CATEGORY_GROUPS.map((grp) => {
              const items = categories.filter((c) => c.group === grp.id);
              if (items.length === 0) return null;
              const containsActive = items.some((c) => c.id === selectedCategoryId);
              const isCollapsed = Boolean(collapsedGroups[grp.id]) && !containsActive;
              return (
                <div key={grp.id} className="space-y-1">
                  <button
                    type="button"
                    onClick={() => toggleGroupCollapsed(grp.id)}
                    className="flex w-full items-center justify-between rounded-lg px-2 py-0.5 text-[10px] font-semibold tracking-wider text-white/45 uppercase transition hover:bg-white/[0.04] hover:text-white/75"
                  >
                    <span className="inline-flex items-center gap-1">
                      {isCollapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />}
                      {grp.title}
                    </span>
                    <span className="font-mono text-[9px] text-white/30">{items.length}</span>
                  </button>
                  {!isCollapsed &&
                    items.map((cat) => {
                      const active = selectedCategoryId === cat.id;
                      const defModel = tracker.defaults.categoryDefaults[cat.id];
                      const lensCount = getCategoryDimensions(cat.id).length;
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => handleSelectSoloCategory(cat.id)}
                          className={`flex w-full flex-col rounded-xl border px-2.5 py-2 text-left transition ${
                            active
                              ? "border-white/22 bg-white/[0.09] text-white"
                              : "border-transparent text-white/70 hover:bg-white/[0.04] hover:text-white"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-[12px] font-medium">{cat.shortName}</span>
                            <div className="flex shrink-0 items-center gap-1">
                              {lensCount > 1 && (
                                <span
                                  title={`${lensCount} interactive views for ${cat.name}`}
                                  className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] text-white/45"
                                >
                                  {lensCount} views
                                </span>
                              )}
                              {!cat.builtIn && (
                                <span className="rounded bg-emerald-400/15 px-1 py-0.5 text-[9px] text-emerald-300">
                                  Custom
                                </span>
                              )}
                            </div>
                          </div>
                          <span className="truncate font-mono text-[9.5px] text-white/42">
                            {getModelDisplayName(defModel, tracker.engines)}
                          </span>
                        </button>
                      );
                    })}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="max-h-[calc(100svh-160px)] space-y-2.5 overflow-y-auto pr-0.5">
            {(hasSandboxDraft || selectedStackId === null) && (
              <button
                type="button"
                onClick={() => handleSelectStack(null)}
                className={`flex w-full flex-col rounded-xl border px-2.5 py-2 text-left transition ${
                  selectedStackId === null
                    ? "border-emerald-400/45 bg-emerald-500/12 text-white"
                    : "border-white/[0.08] bg-white/[0.02] text-white/75 hover:border-white/18 hover:text-white"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-[12px] font-medium">Custom Sandbox Stack</span>
                  <span className="rounded bg-emerald-400/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                    Sandbox
                  </span>
                </div>
                <span className="mt-0.5 truncate text-[9.5px] text-white/50">
                  {(tracker.session.sandboxDraft?.categories ?? stackCategories)
                    .map((c) => getCategory(c)?.shortName ?? c)
                    .join(" + ")}
                </span>
              </button>
            )}

            {STACK_GROUPS.map((grp) => {
              const items = tracker.defaults.stacks.filter((s) => getStackGroupId(s) === grp.id);
              const includeSunOrb = grp.id === "ar-creative";
              const totalCount = items.length + (includeSunOrb ? 1 : 0);
              if (totalCount === 0) return null;
              const containsActive =
                items.some((s) => selectedStackId === s.id && scenarioOverrideId === null) ||
                (includeSunOrb && scenarioOverrideId === "stack-sun-orb");
              const collapseKey = `stack:${grp.id}`;
              const isCollapsed = Boolean(collapsedGroups[collapseKey]) && !containsActive;

              return (
                <div key={grp.id} className="space-y-1">
                  <button
                    type="button"
                    title={grp.subtitle}
                    onClick={() => toggleGroupCollapsed(collapseKey)}
                    className="flex w-full items-center justify-between rounded-lg px-2 py-0.5 text-[10px] font-semibold tracking-wider text-white/45 uppercase transition hover:bg-white/[0.04] hover:text-white/75"
                  >
                    <span className="inline-flex items-center gap-1">
                      {isCollapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />}
                      {grp.title}
                    </span>
                    <span className="font-mono text-[9px] text-white/30">{totalCount}</span>
                  </button>

                  {!isCollapsed &&
                    items.map((stack) => {
                      const active = selectedStackId === stack.id && scenarioOverrideId === null;
                      const isConsumer = tracker.defaults.activeConsumerStackId === stack.id;
                      const humanCats = stack.categories
                        .map((c) => getCategory(c)?.shortName ?? c)
                        .join(" + ");
                      return (
                        <div key={stack.id} className="space-y-1">
                          <button
                            type="button"
                            title={
                              stack.purpose
                                ? `${stack.purpose}${stack.tagline ? ` — ${stack.tagline}` : ""}`
                                : stack.tagline
                            }
                            onClick={() => handleSelectStack(stack.id)}
                            className={`flex w-full flex-col rounded-xl border px-2.5 py-2 text-left transition ${
                              active
                                ? "border-white/22 bg-white/[0.09] text-white"
                                : "border-transparent text-white/70 hover:bg-white/[0.04] hover:text-white"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate text-[12px] font-medium">{stack.name}</span>
                            </div>
                            <div className="mt-0.5 flex items-center justify-between gap-1">
                              <span className="truncate text-[9.5px] text-white/45">
                                {humanCats}
                              </span>
                              {isConsumer && (
                                <span className="shrink-0 rounded bg-emerald-400/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                                  {consumerName}
                                </span>
                              )}
                            </div>
                          </button>

                          {/* First-class shortcut for Luminous Sun Orb AR grouped cleanly beside Depth Brush */}
                          {includeSunOrb && stack.id === "depth-creative" && (
                            <button
                              type="button"
                              title="Hands + Live Depth Fusion — closer hand intensifies a glowing AR solar orb"
                              onClick={() => handleSelectStack("depth-creative", "stack-sun-orb")}
                              className={`flex w-full flex-col rounded-xl border px-2.5 py-2 text-left transition ${
                                scenarioOverrideId === "stack-sun-orb"
                                  ? "border-white/22 bg-white/[0.09] text-white"
                                  : "border-transparent text-white/70 hover:bg-white/[0.04] hover:text-white"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="truncate text-[12px] font-medium">
                                  Luminous Sun Orb AR
                                </span>
                                <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[9px] text-amber-200">
                                  AR
                                </span>
                              </div>
                              <span className="mt-0.5 truncate text-[9.5px] text-white/45">
                                Hands + Depth
                              </span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                </div>
              );
            })}
          </div>
        )}
      </aside>

      {/* RIGHT MAIN STAGE COLUMN: Discover Gallery OR Model Bar + Unified Interactive Playground */}
      <div className="flex min-w-0 flex-col gap-2.5">
        {discoverOpen ? (
          <GymDiscoverGallery
            onLaunchSolo={handleLaunchFromDiscoverSolo}
            onLaunchStack={handleLaunchFromDiscoverStack}
            onClose={() => setDiscoverOpen(false)}
          />
        ) : (
          <>
            {/* TOP MODEL BAR (Constant-height monochrome card — Row 1: Models, Row 2: Unlocks OR inline Save/Reset) */}
            {railTab === "solo" ? (
              <div className="rounded-2xl border border-white/[0.08] bg-[#0B0E17] px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2.5">
                  <div className="relative flex min-w-0 flex-1 items-center">
                    <span
                      title="Pick which AI model reads the camera feed"
                      className="mr-2 shrink-0 text-[11px] font-medium text-white/45"
                    >
                      Model
                    </span>
                    <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pr-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                      {visibleSoloModels.map((eng) => (
                        <VerifiedModelPill
                          key={eng.id}
                          modelId={eng.id}
                          descriptor={eng}
                          engines={tracker.engines}
                          routingStatus={tracker.summary.routingStatus[selectedCategoryId]}
                          serviceConnected={tracker.serviceConnected}
                          localSupported={tracker.bridgeLocalSupported}
                          selected={currentSoloModelId === eng.id}
                          isDefault={savedSoloDefaultId === eng.id}
                          onClick={() => actions.switchSessionModel(selectedCategoryId, eng.id)}
                        />
                      ))}
                      {offlineSoloCount > 0 && (
                        <button
                          type="button"
                          title="Show models that aren't live yet (requires Local Router :8770 or `make setup-all` — not errors)"
                          onClick={() => setShowOfflineModels((v) => !v)}
                          className="inline-flex shrink-0 items-center whitespace-nowrap rounded-xl border border-white/[0.09] bg-white/[0.02] px-2.5 py-1.5 text-[11px] text-white/50 transition hover:border-amber-400/30 hover:text-amber-100/85"
                        >
                          {showOfflineModels ? "Hide not live" : `+ ${offlineSoloCount} not live`}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={onOpenHardwareModal}
                        title="Register a new model or download weights"
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-dashed border-white/15 px-2.5 py-1.5 text-[11px] text-white/55 transition hover:border-white/30 hover:text-white"
                      >
                        <Plus size={11} /> Add
                      </button>
                    </div>
                    <div className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-[#0B0E17] to-transparent" />
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      aria-pressed={workbenchOpen && workbenchTab === "tune"}
                      onClick={() => toggleWorkbench("tune")}
                      className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                        workbenchOpen && workbenchTab === "tune"
                          ? "border-emerald-400/50 bg-emerald-500/18 text-emerald-100"
                          : "border-white/12 bg-white/[0.04] text-white/85 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <SlidersHorizontal size={12} />
                      Tune
                      {isSoloTuned && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />}
                    </button>
                    <button
                      type="button"
                      aria-pressed={workbenchOpen && workbenchTab === "xray"}
                      onClick={() => toggleWorkbench("xray")}
                      className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                        workbenchOpen && workbenchTab === "xray"
                          ? "border-sky-400/50 bg-sky-500/18 text-sky-100"
                          : "border-white/12 bg-white/[0.04] text-white/85 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <Activity size={12} />
                      X-Ray
                    </button>
                    <button
                      type="button"
                      onClick={() => onJumpToCompare("solo", selectedCategoryId)}
                      className="inline-flex items-center gap-1 rounded-xl border border-white/12 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-white/80 transition hover:bg-white/10 hover:text-white"
                    >
                      <GitCompareArrows size={12} />
                      Compare
                    </button>
                    {onForkToProject && (
                      <button
                        type="button"
                        data-testid="gym-fork-project-btn"
                        onClick={() => {
                          const curModel =
                            tracker.config.router[selectedCategoryId]?.primaryEngineId ??
                            tracker.defaults.categoryDefaults[selectedCategoryId];
                          onForkToProject({
                            suggestedName: `${getCategory(selectedCategoryId)?.shortName ?? selectedCategoryId} App`,
                            blueprintId: suggestBlueprintForStack(null, [selectedCategoryId]),
                            categories: [selectedCategoryId],
                            ...(curModel ? { models: { [selectedCategoryId]: curModel } } : {}),
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border border-emerald-400/35 bg-emerald-500/12 px-2.5 py-1.5 text-[11px] font-medium text-emerald-100 transition hover:bg-emerald-500/22"
                      >
                        <FolderPlus size={12} />
                        Fork to Project
                      </button>
                    )}
                  </div>
                </div>

                {/* Constant-height monochrome Row 2 (Zero blue box · Zero layout jump) */}
                <div className="mt-2 flex min-h-[26px] items-center justify-between gap-2 border-t border-white/[0.06] pt-1.5 text-[11px]">
                  {hasUnsavedSolo ? (
                    <>
                      <div className="flex min-w-0 items-center gap-2 text-white/75">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-white/70" />
                        <span className="truncate">
                          {isSoloModelSwitched && isSoloTuned ? (
                            <>
                              Previewing <strong className="font-medium text-white">{activeSoloModelName}</strong>{" "}
                              with adjusted tuning · default is {savedSoloModelName}
                            </>
                          ) : isSoloModelSwitched ? (
                            <>
                              Previewing <strong className="font-medium text-white">{activeSoloModelName}</strong> ·
                              default is {savedSoloModelName}
                            </>
                          ) : (
                            <>
                              Tuning adjusted for{" "}
                              <strong className="font-medium text-white">{activeSoloModelName}</strong>
                            </>
                          )}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => actions.revertSession()}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-white/75 transition hover:bg-white/10 hover:text-white"
                        >
                          <RotateCcw size={10} />
                          Reset
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            actions.saveSessionAsCategoryDefault(selectedCategoryId);
                            flashSoloDefaultSaved();
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-0.5 text-[10.5px] font-semibold text-[#07090F] transition hover:bg-white/90"
                        >
                          <Star size={10} className="fill-current" />
                          Make Default
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex min-w-0 items-center gap-2 overflow-hidden text-[10.5px]">
                        {activeSoloSuperpowers.length > 0 ? (
                          <>
                            <span className="shrink-0 font-medium text-white/38">
                              Tracks
                            </span>
                            <span className="min-w-0 truncate text-white/62">
                              {activeSoloSuperpowers.slice(0, 3).join(" · ")}
                            </span>
                          </>
                        ) : (
                          <span className="min-w-0 truncate text-white/55">
                            {activeSoloModelNote}
                          </span>
                        )}
                      </div>
                      {soloDefaultSaved ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-emerald-300">
                          <Check size={11} /> Saved as default
                        </span>
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-white/40">
                          <Star size={10} className="fill-amber-300/80 text-amber-300/80" />
                          Saved default
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-white/[0.08] bg-[#0B0E17] px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    <span
                      title="Multiple AI models running together for this stack"
                      className="mr-1 shrink-0 text-[11px] font-medium text-white/45"
                    >
                      Models
                    </span>
                    {stackCategories.map((catId) => {
                      const cat = getCategory(catId);
                      const opts = getModelsForCategory(catId, tracker.engines);
                      const curModelId =
                        tracker.config.router[catId]?.primaryEngineId ??
                        tracker.defaults.categoryDefaults[catId] ??
                        "";
                      const isPinned = Boolean(activeStack?.modelOverrides?.[catId]);
                      const status = tracker.summary.routingStatus[catId];
                      const isBusy = status?.state === "switching" || status?.state === "warming";
                      const unavailPres =
                        status?.state === "unavailable"
                          ? getUnavailablePresentation(status, {
                              serviceConnected: tracker.serviceConnected,
                              localSupported: tracker.bridgeLocalSupported,
                            })
                          : null;
                      const isNotLive = Boolean(unavailPres?.isNotLive);
                      const isErrorFault =
                        status?.state === "fallback" ||
                        (status?.state === "unavailable" && !isNotLive);
                      const isOnDemand = status?.state === "on-demand";
                      const latMs =
                        status?.latencyMs != null && status.latencyMs > 0
                          ? Math.round(status.latencyMs)
                          : null;
                      return (
                        <div
                          key={catId}
                          title={
                            unavailPres
                              ? `${unavailPres.isNotLive ? "Not live (not a bug)" : "Error"}: ${unavailPres.headline}${unavailPres.hint ? ` · ${unavailPres.hint}` : ""}`
                              : undefined
                          }
                          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 py-1 text-[11px] transition ${
                            isErrorFault
                              ? "border-rose-400/35 bg-rose-500/10"
                              : isNotLive
                                ? "border-amber-400/35 bg-amber-500/10"
                                : isBusy
                                  ? "border-sky-400/35 bg-sky-500/10"
                                  : "border-white/[0.09] bg-white/[0.03]"
                          }`}
                        >
                          {isBusy ? (
                            <Loader2 size={11} className="shrink-0 animate-spin text-sky-300" />
                          ) : (
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                isErrorFault
                                  ? "bg-rose-400"
                                  : isNotLive
                                    ? "bg-amber-400"
                                    : isOnDemand
                                      ? "bg-indigo-300"
                                      : "bg-emerald-400"
                              }`}
                            />
                          )}
                          <span className="font-medium text-white/60">{cat?.shortName ?? catId}</span>
                          <select
                            aria-label={`Model for ${cat?.name ?? catId}`}
                            value={curModelId}
                            onChange={(e) => actions.switchSessionModel(catId, e.target.value)}
                            className="cursor-pointer bg-transparent font-medium text-white outline-none"
                          >
                            {opts.map((opt) => (
                              <option key={opt.id} value={opt.id} className="bg-[#0B0E17] text-white">
                                {getHumanEngineNameById(opt.id, tracker.engines)}
                                {!opt.available ? " (not live)" : ""}
                              </option>
                            ))}
                          </select>
                          {isBusy ? (
                            <span className="font-mono text-[9.5px] font-medium text-sky-300">
                              {status?.state === "switching" ? "Switching…" : "Loading…"}
                            </span>
                          ) : isErrorFault ? (
                            <span className="rounded bg-rose-400/20 px-1 py-0.5 font-mono text-[9px] font-medium text-rose-200">
                              {status?.state === "fallback" ? "Fallback" : unavailPres?.pillBadge ?? "Error"}
                            </span>
                          ) : isNotLive && unavailPres ? (
                            <span className="rounded bg-amber-400/20 px-1 py-0.5 font-mono text-[9px] font-medium text-amber-200">
                              {unavailPres.pillBadge}
                            </span>
                          ) : isOnDemand ? (
                            <span className="rounded bg-indigo-400/18 px-1 py-0.5 font-mono text-[9px] text-indigo-200">
                              Ready
                            </span>
                          ) : latMs !== null ? (
                            <span className="font-mono text-[9.5px] text-white/45 tabular-nums">
                              {latMs}ms
                            </span>
                          ) : null}
                          <span className="rounded bg-white/[0.06] px-1 py-0.5 text-[9px] text-white/45">
                            {selectedStackId === null ? "Sandbox" : isPinned ? "Pinned" : "Inherited"}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      aria-pressed={workbenchOpen && workbenchTab === "tune"}
                      onClick={() => toggleWorkbench("tune")}
                      className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                        workbenchOpen && workbenchTab === "tune"
                          ? "border-emerald-400/50 bg-emerald-500/18 text-emerald-100"
                          : "border-white/12 bg-white/[0.04] text-white/85 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <SlidersHorizontal size={12} />
                      Tune
                      {tracker.sessionDirtyDiff.tuningChanged && (
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-pressed={workbenchOpen && workbenchTab === "xray"}
                      onClick={() => toggleWorkbench("xray")}
                      className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                        workbenchOpen && workbenchTab === "xray"
                          ? "border-sky-400/50 bg-sky-500/18 text-sky-100"
                          : "border-white/12 bg-white/[0.04] text-white/85 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <Activity size={12} />
                      X-Ray
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onJumpToCompare("stacked", selectedStackId === null ? "__sandbox__" : (activeStack?.id ?? "sky-navigation"))
                      }
                      className="inline-flex items-center gap-1 rounded-xl border border-white/12 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-white/80 transition hover:bg-white/10 hover:text-white"
                    >
                      <GitCompareArrows size={12} />
                      Compare Stack
                    </button>
                    {onForkToProject && (
                      <button
                        type="button"
                        data-testid="gym-stack-fork-project-btn"
                        onClick={() => {
                          const models: Partial<Record<CategoryId, string>> = {};
                          for (const cId of stackCategories) {
                            const eng = tracker.config.router[cId]?.primaryEngineId;
                            if (eng) models[cId] = eng;
                          }
                          onForkToProject({
                            suggestedName: activeStack?.name ? `${activeStack.name} App` : "Stacked Spatial App",
                            blueprintId: suggestBlueprintForStack(activeStack?.id ?? selectedStackId, stackCategories),
                            categories: [...stackCategories],
                            models,
                            recipe: tracker.activeRecipe,
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border border-emerald-400/35 bg-emerald-500/12 px-2.5 py-1.5 text-[11px] font-medium text-emerald-100 transition hover:bg-emerald-500/22"
                      >
                        <FolderPlus size={12} />
                        Fork to Project
                      </button>
                    )}
                  </div>
                </div>

                {/* Constant-height monochrome Row 2 for Stacks (Zero floating SessionDirtyBar) */}
                <div className="mt-2 flex min-h-[26px] items-center justify-between gap-2 border-t border-white/[0.06] pt-1.5 text-[11px]">
                  {stackDiff.isDirty ? (
                    <>
                      <div className="flex min-w-0 items-center gap-2 text-white/75">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-white/70" />
                        <span className="truncate">{stackDiffSummary}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {namingNewStack ? (
                          <form
                            className="flex items-center gap-1"
                            onSubmit={(e) => {
                              e.preventDefault();
                              const trimmed = newStackName.trim();
                              if (!trimmed) return;
                              actions.saveSessionToStack(undefined, trimmed);
                              setNamingNewStack(false);
                              setNewStackName("");
                              flashStackSaved();
                            }}
                          >
                            <input
                              type="text"
                              autoFocus
                              value={newStackName}
                              onChange={(e) => setNewStackName(e.target.value)}
                              placeholder="New stack name…"
                              className="h-[22px] w-32 rounded-md border border-white/20 bg-black/60 px-2 text-[10.5px] text-white outline-none focus:border-white/50"
                            />
                            <button
                              type="submit"
                              className="rounded-md bg-white px-2 py-0.5 text-[10.5px] font-semibold text-[#07090F] transition hover:bg-white/90"
                            >
                              Create
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setNamingNewStack(false);
                                setNewStackName("");
                              }}
                              className="rounded-md px-1.5 py-0.5 text-[10.5px] text-white/55 hover:text-white"
                            >
                              Cancel
                            </button>
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => actions.revertSession()}
                              className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-white/75 transition hover:bg-white/10 hover:text-white"
                            >
                              <RotateCcw size={10} />
                              Reset
                            </button>
                            {selectedStackId && (
                              <button
                                type="button"
                                onClick={() => {
                                  actions.saveSessionToStack(selectedStackId);
                                  flashStackSaved();
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-0.5 text-[10.5px] font-semibold text-[#07090F] transition hover:bg-white/90"
                              >
                                <Save size={10} />
                                Save to Stack
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setNamingNewStack(true)}
                              className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-white/80 transition hover:bg-white/10 hover:text-white"
                            >
                              <Plus size={10} />
                              New
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 truncate text-[10.5px] text-white/55">
                        {activeStack?.purpose ? (
                          <>
                            <span className="text-white/80">{activeStack.purpose}</span>
                            <span className="mx-1.5 text-white/25">·</span>
                            <span>
                              {stackCategories.length} model{stackCategories.length === 1 ? "" : "s"} running
                              together
                            </span>
                          </>
                        ) : (
                          <>
                            Running{" "}
                            <strong className="font-medium text-white/80">
                              {stackCategories.length} model{stackCategories.length === 1 ? "" : "s"}
                            </strong>{" "}
                            together for <span className="text-emerald-200">{activeContextTitle}</span>
                          </>
                        )}
                      </span>
                      {stackSavedNotice ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-emerald-300">
                          <Check size={11} /> Saved to stack
                        </span>
                      ) : (
                        <span className="shrink-0 text-[10px] text-white/40">
                          Changes stay in Gym until saved
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}

            {/* ZONE 2: ONE UNIFIED 60FPS PLAYGROUND CARD (Experiment Pills in header · Hero Canvas · Gestures in footer) */}
            <ValidationHeroStage
              scenarioId={activeScenarioId}
              customCategoryId={railTab === "solo" ? selectedCategoryId : undefined}
              backdropMode={backdropMode}
              onChangeBackdropMode={setBackdropOverride}
              intendedGesture={intendedGesture}
              onTelemetryUpdate={setTelemetry}
              resetSignal={resetSignal}
              onOpenDataset={onOpenDataset}
              viewTabs={
                railTab === "solo" && soloDimensions.length > 1 ? (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span
                      title="Different interactive experiments for the active model above — switching keeps the same model running"
                      className="text-[12px] font-medium text-white/50"
                    >
                      Experiment
                    </span>
                    <div
                      role="tablist"
                      aria-label={`${activeCategory?.name ?? "Category"} experiments`}
                      className="flex flex-wrap items-center gap-1 rounded-2xl border border-white/[0.08] bg-[#07090F] p-1"
                    >
                      {soloDimensions.map((dim) => {
                        const isSelected = activeScenarioId === dim.gymScenarioId;
                        const sup = getModelDimensionSupport(currentSoloModelId, dim.id, tracker.engines);
                        return (
                          <button
                            key={dim.id}
                            type="button"
                            role="tab"
                            aria-selected={isSelected}
                            title={
                              sup === "derived"
                                ? `${dim.tagline} (estimated by ${activeSoloModelName})`
                                : sup === "unsupported"
                                  ? `${dim.tagline} (not supported by ${activeSoloModelName})`
                                  : dim.tagline
                            }
                            onClick={() => {
                              setScenarioOverrideId(dim.gymScenarioId);
                              setBackdropOverride(null);
                            }}
                            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12px] font-medium transition ${
                              isSelected
                                ? "bg-white text-[#07090F] shadow-sm"
                                : sup === "unsupported"
                                  ? "text-white/40 hover:bg-white/[0.05] hover:text-white/75"
                                  : "text-white/75 hover:bg-white/[0.07] hover:text-white"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                sup === "native"
                                  ? isSelected
                                    ? "bg-emerald-600"
                                    : "bg-emerald-400"
                                  : sup === "derived"
                                    ? "bg-amber-400"
                                    : "bg-white/30"
                              }`}
                            />
                            <span>{dim.shortLabel}</span>
                            {sup === "derived" && (
                              <span
                                className={`rounded px-1 text-[9px] font-semibold ${
                                  isSelected ? "bg-amber-500/20 text-amber-900" : "bg-amber-400/15 text-amber-200"
                                }`}
                              >
                                Est.
                              </span>
                            )}
                            {sup === "unsupported" && (
                              <span
                                className={`rounded px-1 text-[9px] font-semibold uppercase ${
                                  isSelected ? "bg-black/15 text-black/70" : "bg-white/10 text-white/45"
                                }`}
                              >
                                N/A
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : undefined
              }
              viewBanner={
                railTab === "solo" &&
                activeDimSupport !== "native" &&
                suggestedNativeModel &&
                activeSoloDimension ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/20 bg-amber-500/[0.08] px-3 py-1.5 text-[10.5px] text-amber-100">
                    <span>
                      <strong>{activeSoloModelName}</strong>{" "}
                      {activeDimSupport === "derived"
                        ? "only estimates"
                        : "doesn’t directly track"}{" "}
                      <strong>{activeSoloDimension.shortLabel}</strong> — switch to{" "}
                      {suggestedNativeModel.shortLabel} for full native tracking.
                    </span>
                    <button
                      type="button"
                      onClick={() => actions.switchSessionModel(selectedCategoryId, suggestedNativeModel.id)}
                      className="shrink-0 rounded-lg bg-emerald-400 px-2.5 py-0.5 text-[10px] font-semibold text-[#05080D] transition hover:bg-emerald-300"
                    >
                      Switch to {suggestedNativeModel.shortLabel}
                    </button>
                  </div>
                ) : undefined
              }
              footer={
                <GestureFlipStrip
                  embedded
                  mode={railTab === "solo" ? "solo" : "stack"}
                  soloCategoryId={railTab === "solo" ? selectedCategoryId : undefined}
                  activeSourceLabel={
                    railTab === "solo"
                      ? activeSoloModelName
                      : `${stackCategories.length} models`
                  }
                  relevantActions={activePlugin.relevantActions}
                  statusLine={telemetry?.scenarioStatusLine}
                  onOpenControls={railTab === "stacks" ? () => setControlsOpen(true) : undefined}
                />
              }
            />
            {/* The Gym's QA zone: this scenario's studies, worked to a promoted result. */}
            <GymStudiesZone scenarioId={activeScenarioId} contextTitle={activeContextTitle} />
          </>
        )}
      </div>

      {/* NON-BLOCKING SIDE-BY-SIDE LIVE WORKBENCH DOCK (Tune | Live X-Ray | Grade — stays open while running!) */}
      {workbenchOpen && !discoverOpen && (
        <GymWorkbenchDock
          activeTab={workbenchTab}
          onChangeTab={setWorkbenchTab}
          onClose={() => setWorkbenchOpen(false)}
          contextTitle={activeContextTitle}
          categories={railTab === "solo" ? [selectedCategoryId] : stackCategories}
          stackId={railTab === "stacks" ? selectedStackId : null}
          telemetry={telemetry}
          onResetArena={() => setResetSignal((n) => n + 1)}
          onOpenLens={(catId, scenId) => handleSelectSoloCategory(catId, scenId)}
        />
      )}

      {/* STACK GESTURE EDITOR DRAWER (Opened via Edit Gestures on Stacks) */}
      {controlsOpen && railTab === "stacks" && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-sm"
          onClick={() => setControlsOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Gestures · ${activeContextTitle}`}
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-[430px] flex-col border-l border-white/[0.12] bg-[#090C14] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <SlidersHorizontal size={13} className="text-emerald-300" />
                  <h3 className="truncate text-[13px] font-semibold text-white">
                    Gestures · {activeContextTitle}
                  </h3>
                </div>
                <p className="mt-0.5 truncate text-[10.5px] text-white/50">
                  Changes save to this stack when you click Save to Stack
                </p>
              </div>
              <button
                type="button"
                aria-label="Close Gestures drawer"
                onClick={() => setControlsOpen(false)}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white"
              >
                <X size={15} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3.5">
              <GymInspectorPanel
                scenarioId={activeScenarioId}
                contextTitle={activeContextTitle}
                relevantActions={activePlugin.relevantActions}
                telemetry={telemetry}
                intendedGesture={intendedGesture}
                onSelectIntendedGesture={setIntendedGesture}
                onResetArena={() => setResetSignal((n) => n + 1)}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
