"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  FolderPlus,
  GitCompareArrows,
  Layers,
  Link2,
  Loader2,
  Maximize2,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Star,
  Waves,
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
import type {
  CategoryId,
  CategoryRoutingStatus,
  RouterEngineDescriptor,
  SpatialGestureKind,
} from "../protocol";
import { getModelLoadingPhase } from "../runtime/model-loading-presenter";
import { getUnavailablePresentation } from "../runtime/model-switch-controller";
import type { ForkToProjectSeed } from "./ForkToProjectModal";
import { GestureFlipStrip } from "./GestureFlipStrip";
import { resolveStudioGpuStageKind } from "./GpuScenarioStage";
import {
  CURATED_GYM_PLAYLIST_IDS,
  DISCOVER_GROUPS,
  findDiscoverCardById,
  GymDiscoverGallery,
  type DiscoverWorkflowId,
} from "./GymDiscoverGallery";
import { GymInspectorPanel } from "./GymInspectorPanel";
import { GymQuickJump } from "./GymQuickJump";
import { GymStudiesZone } from "./GymStudiesZone";
import { GymWorkbenchDock, type GymWorkbenchTab } from "./GymWorkbenchDock";
import { buildGymDeepLinkSearch, buildGymDeepLinkUrl } from "./gym-deep-link";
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
  onLaunchDiscoverWorkflow?: (workflow: DiscoverWorkflowId) => void;
  consumerName: string;
  initialMode?: "solo" | "stacks";
  initialSoloCategoryId?: CategoryId;
  /** `null` = Custom Sandbox Stack (`stack-custom`) */
  initialStackId?: string | null;
  /** Open on this scenario / experiment (e.g. a sim-live run of a study recorded in it). */
  initialScenarioId?: string | null;
  /** Open directly into the Discover gallery (`?discover=1`). */
  initialDiscoverOpen?: boolean;
  /** Open in distraction-free Focus Playground Mode (hides 20-item sidebar & engineering model bar until expanded). */
  initialFocusStage?: boolean;
  /** Optional callback to return straight to the Home Launchpad. */
  onBackToHome?: () => void;
  /** Optional stage backdrop override (`?backdrop=ar-camera|canvas-pip`). */
  initialBackdrop?: StageBackdropMode | null;
  /** Optional workbench dock tab to open on load (`?workbench=tune|xray|scope|grade`). */
  initialWorkbenchTab?: GymWorkbenchTab | null;
  /** Keep the browser URL query params synced with the active Gym item (default true). */
  syncUrl?: boolean;
  onGymTargetChange?: (target: {
    mode: "solo" | "stacks";
    categoryId: CategoryId;
    stackId: string | null;
  }) => void;
}

interface GymStackCategoryPillProps {
  catId: CategoryId;
  catShortName: string;
  catName: string;
  curModelId: string;
  options: RouterEngineDescriptor[];
  engines: RouterEngineDescriptor[];
  status: CategoryRoutingStatus | undefined;
  serviceConnected: boolean;
  localSupported: boolean;
  isSandbox: boolean;
  isPinned: boolean;
  onSwitchModel: (catId: CategoryId, nextModelId: string) => void;
}

function GymStackCategoryPill({
  catId,
  catShortName,
  catName,
  curModelId,
  options,
  engines,
  status,
  serviceConnected,
  localSupported,
  isSandbox,
  isPinned,
  onSwitchModel,
}: GymStackCategoryPillProps) {
  const isBusy = status?.state === "switching" || status?.state === "warming";
  const [elapsedMs, setElapsedMs] = useState(0);
  const [justLanded, setJustLanded] = useState(false);
  const wasBusyRef = useRef<string | null>(null);

  useEffect(() => {
    if (isBusy) {
      const sameModel = wasBusyRef.current === curModelId;
      wasBusyRef.current = curModelId;
      const resetT = sameModel
        ? null
        : window.setTimeout(() => {
            setElapsedMs(0);
            setJustLanded(false);
          }, 0);
      const tickId = window.setInterval(() => {
        setElapsedMs((prev) => prev + 150);
      }, 150);
      return () => {
        if (resetT !== null) window.clearTimeout(resetT);
        window.clearInterval(tickId);
      };
    }

    const prev = wasBusyRef.current;
    wasBusyRef.current = null;
    if (
      prev &&
      prev === curModelId &&
      status?.state === "live" &&
      status.requestedModelId === curModelId
    ) {
      const startT = window.setTimeout(() => {
        setElapsedMs(0);
        setJustLanded(true);
      }, 0);
      const endT = window.setTimeout(() => setJustLanded(false), 400);
      return () => {
        window.clearTimeout(startT);
        window.clearTimeout(endT);
      };
    }

    const clearT = window.setTimeout(() => setElapsedMs(0), 0);
    return () => window.clearTimeout(clearT);
  }, [isBusy, curModelId, status?.state, status?.requestedModelId, status?.epoch]);

  const selectedDesc = options.find((o) => o.id === curModelId);
  const loadingPhase = isBusy
    ? getModelLoadingPhase({
        modelId: curModelId,
        status,
        descriptor: selectedDesc,
        elapsedMs,
      })
    : null;

  const unavailPres =
    status?.state === "unavailable"
      ? getUnavailablePresentation(status, { serviceConnected, localSupported })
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
      title={
        loadingPhase
          ? loadingPhase.detailLine
          : unavailPres
            ? `${unavailPres.isNotLive ? "Not live (not a bug)" : "Error"}: ${unavailPres.headline}${unavailPres.hint ? ` · ${unavailPres.hint}` : ""}`
            : undefined
      }
      className={`relative inline-flex shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-[4px] border px-2 py-1 text-[11px] transition-colors duration-150 ${
        justLanded
          ? "border-[#32b877]/75 bg-[#1f2622]"
          : isErrorFault
            ? "border-rose-400/35 bg-rose-500/10"
            : isNotLive
              ? "border-amber-400/35 bg-amber-500/10"
              : isBusy
                ? "border-[#ff7a2c]/65 bg-[#25211e]"
                : "border-[#333333] bg-[#202020]"
      }`}
    >
      {isBusy && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-[#ff7a2c]/15"
        >
          <span className="st-shimmer-rail block h-full w-1/2 animate-pulse rounded-full bg-gradient-to-r from-transparent via-[#ff7a2c] to-transparent" />
        </span>
      )}
      {isBusy ? (
        <Loader2 size={10} className="shrink-0 animate-spin text-[#ff7a2c]" />
      ) : justLanded ? (
        <Check size={10} className="shrink-0 text-[#32b877]" />
      ) : (
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            isErrorFault
              ? "bg-rose-400"
              : isNotLive
                ? "bg-amber-400"
                : isOnDemand
                  ? "bg-[#aaaaaa]"
                  : "bg-[#32b877]"
          }`}
        />
      )}
      <span className="font-medium text-[#888888]">{catShortName}</span>
      <select
        aria-label={`Model for ${catName}`}
        value={curModelId}
        onChange={(e) => onSwitchModel(catId, e.target.value)}
        className="cursor-pointer bg-transparent font-medium text-[#e8e8e8] outline-none"
      >
        {options.map((opt) => (
          <option key={opt.id} value={opt.id} className="bg-[#242424] text-[#e8e8e8]">
            {getHumanEngineNameById(opt.id, engines)}
            {!opt.available ? " (not live)" : ""}
          </option>
        ))}
      </select>
      {isBusy && loadingPhase ? (
        <span className="font-mono text-[9.5px] text-[#ff7a2c] tabular-nums">
          {loadingPhase.elapsedLabel || loadingPhase.shortBadge}
        </span>
      ) : isErrorFault ? (
        <span className="font-mono text-[9px] text-rose-300">
          {status?.state === "fallback" ? "Fallback" : unavailPres?.pillBadge ?? "Error"}
        </span>
      ) : isNotLive && unavailPres ? (
        <span className="font-mono text-[9px] text-amber-200">
          {unavailPres.pillBadge}
        </span>
      ) : isOnDemand ? (
        <span className="font-mono text-[9px] text-[#aaaaaa]">Ready</span>
      ) : latMs !== null ? (
        <span className="font-mono text-[9.5px] text-[#888888] tabular-nums">
          {latMs}ms
        </span>
      ) : null}
      <span className="font-mono text-[9px] text-[#666666]">
        {isSandbox ? "Sandbox" : isPinned ? "Pinned" : "Inherited"}
      </span>
    </div>
  );
}

export function GymView({
  onJumpToCompare,
  onOpenHardwareModal,
  onOpenDataset,
  onForkToProject,
  onLaunchDiscoverWorkflow,
  consumerName,
  initialMode,
  initialSoloCategoryId,
  initialStackId,
  initialScenarioId,
  initialDiscoverOpen,
  initialFocusStage,
  onBackToHome,
  initialBackdrop,
  initialWorkbenchTab,
  syncUrl = true,
  onGymTargetChange,
}: GymViewProps) {
  const tracker = useSpatialTracker();
  const actions = useSpatialTrackerActions();

  const [discoverOpen, setDiscoverOpen] = useState(Boolean(initialDiscoverOpen));
  const [focusStage, setFocusStage] = useState(Boolean(initialFocusStage && !initialDiscoverOpen));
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
  const [backdropOverride, setBackdropOverride] = useState<StageBackdropMode | null>(initialBackdrop ?? null);
  const [showOfflineModels, setShowOfflineModels] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [workbenchOpen, setWorkbenchOpen] = useState(Boolean(initialWorkbenchTab));
  const [workbenchTab, setWorkbenchTab] = useState<GymWorkbenchTab>(initialWorkbenchTab ?? "xray");
  const [linkCopied, setLinkCopied] = useState(false);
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

  const handleCopyDeepLink = () => {
    if (typeof window === "undefined") return;
    const url = buildGymDeepLinkUrl(
      window.location.href,
      {
        mode: railTab,
        categoryId: selectedCategoryId,
        stackId: selectedStackId,
        scenarioId: activeScenarioId,
        discover: discoverOpen,
        backdrop: backdropOverride,
        workbench: workbenchOpen ? workbenchTab : null,
      },
      tracker.defaults.stacks,
    );
    void navigator.clipboard?.writeText(url).catch(() => {});
    setLinkCopied(true);
    window.setTimeout(() => setLinkCopied(false), 1400);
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

  // Keep browser URL synced with the active Gym item so any item can be shared or bookmarked directly
  useEffect(() => {
    if (!syncUrl || typeof window === "undefined") return;
    const nextSearch = buildGymDeepLinkSearch(
      window.location.search,
      {
        mode: railTab,
        categoryId: selectedCategoryId,
        stackId: selectedStackId,
        scenarioId: activeScenarioId,
        discover: discoverOpen,
        backdrop: backdropOverride,
        workbench: workbenchOpen ? workbenchTab : null,
      },
      tracker.defaults.stacks,
    );
    if (nextSearch !== window.location.search) {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${nextSearch}${window.location.hash}`,
      );
    }
  }, [
    syncUrl,
    railTab,
    selectedCategoryId,
    selectedStackId,
    activeScenarioId,
    discoverOpen,
    backdropOverride,
    workbenchOpen,
    workbenchTab,
    tracker.defaults.stacks,
  ]);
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

  const playlistCards = useMemo(
    () =>
      CURATED_GYM_PLAYLIST_IDS.map((id) => findDiscoverCardById(id)).filter(
        (c): c is NonNullable<typeof c> => c !== null && c.target.kind !== "workflow",
      ),
    [],
  );

  const currentPlaylistIndex = useMemo(
    () =>
      playlistCards.findIndex((c) => {
        if (c.target.kind === "solo") {
          return railTab === "solo" && activeScenarioId === c.target.scenarioId;
        }
        if (c.target.kind === "stack") {
          return railTab === "stacks" && selectedStackId === c.target.stackId;
        }
        return false;
      }),
    [playlistCards, railTab, activeScenarioId, selectedStackId],
  );

  const nextPlaylistCard =
    playlistCards.length > 0
      ? playlistCards[(currentPlaylistIndex + 1 + playlistCards.length) % playlistCards.length]
      : null;

  const handleNextToy = () => {
    if (!nextPlaylistCard) return;
    if (nextPlaylistCard.target.kind === "solo") {
      handleLaunchFromDiscoverSolo(
        nextPlaylistCard.target.categoryId,
        nextPlaylistCard.target.scenarioId,
      );
    } else if (nextPlaylistCard.target.kind === "stack") {
      handleLaunchFromDiscoverStack(nextPlaylistCard.target.stackId);
    }
  };

  const isFocusedPlayground = focusStage && !discoverOpen;

  return (
    <div
      className={
        isFocusedPlayground
          ? workbenchOpen
            ? "mx-auto grid max-w-[1520px] grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_364px]"
            : "mx-auto flex max-w-[1260px] flex-col gap-2.5"
          : workbenchOpen && !discoverOpen
            ? "grid grid-cols-1 gap-3 lg:grid-cols-[216px_minmax(0,1fr)] xl:grid-cols-[216px_minmax(0,1fr)_364px]"
            : "grid grid-cols-1 gap-3 lg:grid-cols-[228px_minmax(0,1fr)]"
      }
    >
      {/* LEFT CALM RAIL: Quick-Jump + Discover + Solo Categories | Stacked Situations */}
      {!isFocusedPlayground && (
      <aside className="flex flex-col gap-2.5 rounded-[6px] border border-[#333333] bg-[#272727] p-2.5 lg:sticky lg:top-[60px] lg:max-h-[calc(100svh-72px)]">
        <GymQuickJump
          onSelectDimension={(catId, scenId) => handleSelectSoloCategory(catId, scenId)}
          onSelectStack={(stackId) => handleSelectStack(stackId)}
        />
        <button
          type="button"
          aria-pressed={discoverOpen}
          onClick={() => setDiscoverOpen((v) => !v)}
          className={`flex w-full items-center justify-between rounded-[4px] border px-2.5 py-1.5 text-[11.5px] font-medium transition ${
            discoverOpen
              ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
              : "border-[#333333] bg-[#202020] text-[#bbbbbb] hover:border-[#555555] hover:text-[#e8e8e8]"
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            <Compass size={12} className={discoverOpen ? "text-[#ff7a2c]" : "text-[#888888]"} />
            Discover
          </span>
          <span className="font-mono text-[9.5px] text-[#888888]">
            {discoverTotalCount} ideas
          </span>
        </button>
        <div className="space-y-1">
          <div className="grid grid-cols-2 gap-0.5 rounded-[4px] border border-[#333333] bg-[#202020] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => handleSelectSoloCategory(selectedCategoryId)}
              className={`inline-flex items-center justify-center gap-1 rounded-[3px] py-1 font-medium transition ${
                !discoverOpen && railTab === "solo"
                  ? "bg-[#333333] text-[#e8e8e8]"
                  : "text-[#888888] hover:text-[#e8e8e8]"
              }`}
            >
              <Sparkles size={10} />
              Solo
            </button>
            <button
              type="button"
              onClick={() => handleSelectStack(selectedStackId)}
              className={`inline-flex items-center justify-center gap-1 rounded-[3px] py-1 font-medium transition ${
                !discoverOpen && railTab === "stacks"
                  ? "bg-[#333333] text-[#e8e8e8]"
                  : "text-[#888888] hover:text-[#e8e8e8]"
              }`}
            >
              <Layers size={10} />
              Stacks
            </button>
          </div>
          <p className="px-1 text-center text-[10px] text-[#777777]">
            {discoverOpen
              ? "Browse by outcome, zero setup"
              : railTab === "solo"
                ? "Pick & test 1 AI model"
                : "Models + gestures saved together"}
          </p>
        </div>

        {railTab === "solo" ? (
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
            {CATEGORY_GROUPS.map((grp) => {
              const items = categories.filter((c) => c.group === grp.id);
              if (items.length === 0) return null;
              const containsActive = items.some((c) => c.id === selectedCategoryId);
              const isCollapsed = Boolean(collapsedGroups[grp.id]) && !containsActive;
              return (
                <div key={grp.id} className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => toggleGroupCollapsed(grp.id)}
                    className="flex w-full items-center justify-between rounded-[4px] px-1.5 py-0.5 font-mono text-[9.5px] font-medium tracking-wider text-[#777777] uppercase transition hover:text-[#bbbbbb]"
                  >
                    <span className="inline-flex items-center gap-1">
                      {isCollapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />}
                      {grp.title}
                    </span>
                    <span className="text-[#666666]">{items.length}</span>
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
                          className={`flex w-full flex-col rounded-[4px] border px-2 py-1.5 text-left transition ${
                            active
                              ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                              : "border-transparent text-[#bbbbbb] hover:bg-[#202020] hover:text-[#e8e8e8]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-[12px] font-medium">{cat.shortName}</span>
                            <div className="flex shrink-0 items-center gap-1">
                              {lensCount > 1 && (
                                <span
                                  title={`${lensCount} interactive views for ${cat.name}`}
                                  className="font-mono text-[9px] text-[#777777]"
                                >
                                  {lensCount} views
                                </span>
                              )}
                              {!cat.builtIn && (
                                <span className="font-mono text-[9px] text-[#ff7a2c]">
                                  Custom
                                </span>
                              )}
                            </div>
                          </div>
                          <span className="truncate font-mono text-[9.5px] text-[#777777]">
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
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
            {(hasSandboxDraft || selectedStackId === null) && (
              <button
                type="button"
                onClick={() => handleSelectStack(null)}
                className={`flex w-full flex-col rounded-[4px] border px-2 py-1.5 text-left transition ${
                  selectedStackId === null
                    ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                    : "border-[#333333] bg-[#202020] text-[#bbbbbb] hover:border-[#555555] hover:text-[#e8e8e8]"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-[12px] font-medium">Custom Sandbox Stack</span>
                  <span className="font-mono text-[9px] text-[#ff7a2c]">Sandbox</span>
                </div>
                <span className="mt-0.5 truncate text-[9.5px] text-[#888888]">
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
                <div key={grp.id} className="space-y-0.5">
                  <button
                    type="button"
                    title={grp.subtitle}
                    onClick={() => toggleGroupCollapsed(collapseKey)}
                    className="flex w-full items-center justify-between rounded-[4px] px-1.5 py-0.5 font-mono text-[9.5px] font-medium tracking-wider text-[#777777] uppercase transition hover:text-[#bbbbbb]"
                  >
                    <span className="inline-flex items-center gap-1">
                      {isCollapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />}
                      {grp.title}
                    </span>
                    <span className="text-[#666666]">{totalCount}</span>
                  </button>

                  {!isCollapsed &&
                    items.map((stack) => {
                      const active = selectedStackId === stack.id && scenarioOverrideId === null;
                      const isConsumer = tracker.defaults.activeConsumerStackId === stack.id;
                      const humanCats = stack.categories
                        .map((c) => getCategory(c)?.shortName ?? c)
                        .join(" + ");
                      return (
                        <div key={stack.id} className="space-y-0.5">
                          <button
                            type="button"
                            title={
                              stack.purpose
                                ? `${stack.purpose}${stack.tagline ? ` — ${stack.tagline}` : ""}`
                                : stack.tagline
                            }
                            onClick={() => handleSelectStack(stack.id)}
                            className={`flex w-full flex-col rounded-[4px] border px-2 py-1.5 text-left transition ${
                              active
                                ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                                : "border-transparent text-[#bbbbbb] hover:bg-[#202020] hover:text-[#e8e8e8]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate text-[12px] font-medium">{stack.name}</span>
                            </div>
                            <div className="mt-0.5 flex items-center justify-between gap-1">
                              <span className="truncate text-[9.5px] text-[#777777]">
                                {humanCats}
                              </span>
                              {isConsumer && (
                                <span className="shrink-0 font-mono text-[9px] text-[#32b877]">
                                  {consumerName}
                                </span>
                              )}
                            </div>
                          </button>

                          {includeSunOrb && stack.id === "depth-creative" && (
                            <button
                              type="button"
                              title="Hands + Live Depth Fusion — closer hand intensifies a glowing AR solar orb"
                              onClick={() => handleSelectStack("depth-creative", "stack-sun-orb")}
                              className={`flex w-full flex-col rounded-[4px] border px-2 py-1.5 text-left transition ${
                                scenarioOverrideId === "stack-sun-orb"
                                  ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                                  : "border-transparent text-[#bbbbbb] hover:bg-[#202020] hover:text-[#e8e8e8]"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="truncate text-[12px] font-medium">
                                  Luminous Sun Orb AR
                                </span>
                                <span className="font-mono text-[9px] text-[#ff7a2c]">AR</span>
                              </div>
                              <span className="mt-0.5 truncate text-[9.5px] text-[#777777]">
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
      )}

      {/* RIGHT MAIN STAGE COLUMN: Discover Gallery OR Focus Header / Model Bar + Unified Interactive Playground */}
      <div className="flex min-w-0 flex-col gap-2.5">
        {discoverOpen ? (
          <GymDiscoverGallery
            onLaunchSolo={handleLaunchFromDiscoverSolo}
            onLaunchStack={handleLaunchFromDiscoverStack}
            onLaunchWorkflow={(wf) => {
              setDiscoverOpen(false);
              if (wf === "scope-osc") {
                setWorkbenchTab("scope");
                setWorkbenchOpen(true);
                return;
              }
              onLaunchDiscoverWorkflow?.(wf);
            }}
            onClose={() => setDiscoverOpen(false)}
          />
        ) : (
          <>
            {/* FOCUS PLAYGROUND HEADER (Calm 40px strip when launched from Home) */}
            {isFocusedPlayground ? (
              <div
                data-testid="gym-focus-bar"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[#333333] bg-[#242424] px-3 py-1.5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {onBackToHome && (
                    <button
                      type="button"
                      data-testid="gym-focus-back-home-btn"
                      onClick={onBackToHome}
                      className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 text-[11px] font-medium text-[#dddddd] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
                    >
                      <ArrowLeft size={11} />
                      Home
                    </button>
                  )}
                  <span className="truncate text-[13px] font-semibold text-[#e8e8e8]">
                    {activePlugin.title}
                  </span>
                  {resolveStudioGpuStageKind(activeScenarioId) && (
                    <span className="rounded-[3px] border border-[#ff7a2c]/45 bg-[#23201e] px-1.5 py-0.25 font-mono text-[9px] font-semibold text-[#ff7a2c]">
                      GPU
                    </span>
                  )}
                  <span className="hidden truncate text-[11px] text-[#888888] md:inline">
                    · {activePlugin.tagline}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {nextPlaylistCard && (
                    <button
                      type="button"
                      data-testid="gym-focus-next-toy-btn"
                      onClick={handleNextToy}
                      title={`Next toy: ${nextPlaylistCard.title}`}
                      className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[#ff7a2c]/55 bg-[#23201e] px-2.5 text-[11px] font-medium text-[#ff7a2c] transition hover:bg-[#ff7a2c] hover:text-[#1d1d1d]"
                    >
                      Next Toy
                      <ArrowRight size={11} />
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="gym-scope-osc-btn"
                    aria-pressed={workbenchOpen && workbenchTab === "scope"}
                    onClick={() => toggleWorkbench("scope")}
                    className={`inline-flex h-7 items-center gap-1 rounded-[4px] border px-2 text-[11px] font-medium transition ${
                      workbenchOpen && workbenchTab === "scope"
                        ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                        : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                    }`}
                  >
                    <Waves size={11} />
                    Scope / OSC
                  </button>
                  <button
                    type="button"
                    data-testid="gym-copy-link-btn"
                    title="Copy direct link to this Gym view"
                    onClick={handleCopyDeepLink}
                    className={`inline-flex h-7 items-center gap-1 rounded-[4px] border border-transparent px-2 text-[11px] font-medium transition ${
                      linkCopied
                        ? "text-[#7ce2ad]"
                        : "text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                    }`}
                  >
                    {linkCopied ? <Check size={11} /> : <Link2 size={11} />}
                    {linkCopied ? "Copied" : "Link"}
                  </button>
                  <button
                    type="button"
                    data-testid="gym-focus-expand-controls-btn"
                    onClick={() => setFocusStage(false)}
                    className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 text-[11px] font-medium text-[#dddddd] transition hover:border-[#555555] hover:text-[#e8e8e8]"
                  >
                    <SlidersHorizontal size={11} />
                    Models &amp; Tune
                  </button>
                </div>
              </div>
            ) : (
            /* TOP MODEL BAR (Constant-height monochrome card — Row 1: Models, Row 2: Unlocks OR inline Save/Reset) */
            railTab === "solo" ? (
              <div className="rounded-[6px] border border-[#333333] bg-[#242424] px-3 py-2">
                <div className="flex items-center justify-between gap-2.5">
                  <div className="relative flex min-w-0 flex-1 items-center">
                    <span
                      title="Pick which AI model reads the camera feed"
                      className="mr-2 shrink-0 font-mono text-[10.5px] text-[#777777]"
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
                          className="inline-flex shrink-0 items-center whitespace-nowrap rounded-[4px] border border-[#333333] bg-[#202020] px-2 py-1 text-[10.5px] text-[#888888] transition hover:border-[#555555] hover:text-[#dddddd]"
                        >
                          {showOfflineModels ? "Hide not live" : `+ ${offlineSoloCount} not live`}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={onOpenHardwareModal}
                        title="Register a new model or download weights"
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border border-dashed border-[#444444] px-2 py-1 text-[10.5px] text-[#888888] transition hover:border-[#666666] hover:text-[#e8e8e8]"
                      >
                        <Plus size={11} /> Add
                      </button>
                    </div>
                    <div className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-[#242424] to-transparent" />
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-pressed={workbenchOpen && workbenchTab === "tune"}
                      onClick={() => toggleWorkbench("tune")}
                      className={`inline-flex h-7 items-center gap-1 rounded-[4px] border px-2 text-[11px] font-medium transition ${
                        workbenchOpen && workbenchTab === "tune"
                          ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                          : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                      }`}
                    >
                      <SlidersHorizontal size={11} />
                      Tune
                      {isSoloTuned && <span className="h-1.5 w-1.5 rounded-full bg-[#ff7a2c]" />}
                    </button>
                    <button
                      type="button"
                      aria-pressed={workbenchOpen && workbenchTab === "xray"}
                      onClick={() => toggleWorkbench("xray")}
                      className={`inline-flex h-7 items-center gap-1 rounded-[4px] border px-2 text-[11px] font-medium transition ${
                        workbenchOpen && workbenchTab === "xray"
                          ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                          : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                      }`}
                    >
                      <Activity size={11} />
                      X-Ray
                    </button>
                    <button
                      type="button"
                      data-testid="gym-scope-osc-btn"
                      aria-pressed={workbenchOpen && workbenchTab === "scope"}
                      title="Open 60 Hz CHOP Oscilloscope & TouchDesigner OSC Streamer"
                      onClick={() => toggleWorkbench("scope")}
                      className={`inline-flex h-7 items-center gap-1 rounded-[4px] border px-2 text-[11px] font-medium transition ${
                        workbenchOpen && workbenchTab === "scope"
                          ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                          : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                      }`}
                    >
                      <Waves size={11} />
                      Scope / OSC
                    </button>
                    <button
                      type="button"
                      onClick={() => onJumpToCompare("solo", selectedCategoryId)}
                      className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-transparent px-2 text-[11px] font-medium text-[#aaaaaa] transition hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                    >
                      <GitCompareArrows size={11} />
                      Compare
                    </button>
                    <button
                      type="button"
                      data-testid="gym-copy-link-btn"
                      title="Copy direct link to this Gym view"
                      onClick={handleCopyDeepLink}
                      className={`inline-flex h-7 items-center gap-1 rounded-[4px] border border-transparent px-2 text-[11px] font-medium transition ${
                        linkCopied
                          ? "text-[#7ce2ad]"
                          : "text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                      }`}
                    >
                      {linkCopied ? <Check size={11} /> : <Link2 size={11} />}
                      {linkCopied ? "Copied" : "Link"}
                    </button>
                    <button
                      type="button"
                      data-testid="gym-enter-focus-btn"
                      title="Collapse sidebar & model bar into Focus Playground Mode"
                      onClick={() => setFocusStage(true)}
                      className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-transparent px-2 text-[11px] font-medium text-[#aaaaaa] transition hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                    >
                      <Maximize2 size={11} />
                      Focus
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
                        className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 text-[11px] font-medium text-[#dddddd] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
                      >
                        <FolderPlus size={11} />
                        Fork to Project
                      </button>
                    )}
                  </div>
                </div>

                {/* Constant-height monochrome Row 2 (Zero blue box · Zero layout jump) */}
                <div className="mt-2 flex min-h-[24px] items-center justify-between gap-2 border-t border-[#2c2c2c] pt-1.5 text-[11px]">
                  {hasUnsavedSolo ? (
                    <>
                      <div className="flex min-w-0 items-center gap-2 text-[#bbbbbb]">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#ff7a2c]" />
                        <span className="truncate">
                          {isSoloModelSwitched && isSoloTuned ? (
                            <>
                              Previewing <strong className="font-medium text-[#e8e8e8]">{activeSoloModelName}</strong>{" "}
                              with adjusted tuning · default is {savedSoloModelName}
                            </>
                          ) : isSoloModelSwitched ? (
                            <>
                              Previewing <strong className="font-medium text-[#e8e8e8]">{activeSoloModelName}</strong> ·
                              default is {savedSoloModelName}
                            </>
                          ) : (
                            <>
                              Tuning adjusted for{" "}
                              <strong className="font-medium text-[#e8e8e8]">{activeSoloModelName}</strong>
                            </>
                          )}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => actions.revertSession()}
                          className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 py-0.5 text-[10.5px] font-medium text-[#bbbbbb] transition hover:border-[#555555] hover:text-[#e8e8e8]"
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
                          className="inline-flex items-center gap-1 rounded-[4px] bg-[#ff7a2c] px-2.5 py-0.5 text-[10.5px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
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
                            <span className="shrink-0 font-mono text-[#777777]">Tracks</span>
                            <span className="min-w-0 truncate text-[#aaaaaa]">
                              {activeSoloSuperpowers.slice(0, 3).join(" · ")}
                            </span>
                          </>
                        ) : (
                          <span className="min-w-0 truncate text-[#888888]">
                            {activeSoloModelNote}
                          </span>
                        )}
                      </div>
                      {soloDefaultSaved ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-[#7ce2ad]">
                          <Check size={11} /> Saved as default
                        </span>
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-[#777777]">
                          <Star size={10} className="fill-[#ff7a2c]/80 text-[#ff7a2c]/80" />
                          Saved default
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-[6px] border border-[#333333] bg-[#242424] px-3 py-2">
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    <span
                      title="Multiple AI models running together for this stack"
                      className="mr-1 shrink-0 font-mono text-[10.5px] text-[#777777]"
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
                      return (
                        <GymStackCategoryPill
                          key={catId}
                          catId={catId}
                          catShortName={cat?.shortName ?? catId}
                          catName={cat?.name ?? catId}
                          curModelId={curModelId}
                          options={opts}
                          engines={tracker.engines}
                          status={tracker.summary.routingStatus[catId]}
                          serviceConnected={tracker.serviceConnected}
                          localSupported={tracker.bridgeLocalSupported}
                          isSandbox={selectedStackId === null}
                          isPinned={isPinned}
                          onSwitchModel={(cId, mId) => actions.switchSessionModel(cId, mId)}
                        />
                      );
                    })}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-pressed={workbenchOpen && workbenchTab === "tune"}
                      onClick={() => toggleWorkbench("tune")}
                      className={`inline-flex h-7 items-center gap-1 rounded-[4px] border px-2 text-[11px] font-medium transition ${
                        workbenchOpen && workbenchTab === "tune"
                          ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                          : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                      }`}
                    >
                      <SlidersHorizontal size={11} />
                      Tune
                      {tracker.sessionDirtyDiff.tuningChanged && (
                        <span className="h-1.5 w-1.5 rounded-full bg-[#ff7a2c]" />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-pressed={workbenchOpen && workbenchTab === "xray"}
                      onClick={() => toggleWorkbench("xray")}
                      className={`inline-flex h-7 items-center gap-1 rounded-[4px] border px-2 text-[11px] font-medium transition ${
                        workbenchOpen && workbenchTab === "xray"
                          ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                          : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                      }`}
                    >
                      <Activity size={11} />
                      X-Ray
                    </button>
                    <button
                      type="button"
                      data-testid="gym-scope-osc-btn"
                      aria-pressed={workbenchOpen && workbenchTab === "scope"}
                      title="Open 60 Hz CHOP Oscilloscope & TouchDesigner OSC Streamer"
                      onClick={() => toggleWorkbench("scope")}
                      className={`inline-flex h-7 items-center gap-1 rounded-[4px] border px-2 text-[11px] font-medium transition ${
                        workbenchOpen && workbenchTab === "scope"
                          ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                          : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                      }`}
                    >
                      <Waves size={11} />
                      Scope / OSC
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onJumpToCompare("stacked", selectedStackId === null ? "__sandbox__" : (activeStack?.id ?? "sky-navigation"))
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-transparent px-2 text-[11px] font-medium text-[#aaaaaa] transition hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                    >
                      <GitCompareArrows size={11} />
                      Compare Stack
                    </button>
                    <button
                      type="button"
                      data-testid="gym-stack-copy-link-btn"
                      title="Copy direct link to this Gym stack"
                      onClick={handleCopyDeepLink}
                      className={`inline-flex h-7 items-center gap-1 rounded-[4px] border border-transparent px-2 text-[11px] font-medium transition ${
                        linkCopied
                          ? "text-[#7ce2ad]"
                          : "text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                      }`}
                    >
                      {linkCopied ? <Check size={11} /> : <Link2 size={11} />}
                      {linkCopied ? "Copied" : "Link"}
                    </button>
                    <button
                      type="button"
                      data-testid="gym-enter-focus-btn"
                      title="Collapse sidebar & model bar into Focus Playground Mode"
                      onClick={() => setFocusStage(true)}
                      className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-transparent px-2 text-[11px] font-medium text-[#aaaaaa] transition hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                    >
                      <Maximize2 size={11} />
                      Focus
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
                        className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 text-[11px] font-medium text-[#dddddd] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
                      >
                        <FolderPlus size={11} />
                        Fork to Project
                      </button>
                    )}
                  </div>
                </div>

                {/* Constant-height monochrome Row 2 for Stacks */}
                <div className="mt-2 flex min-h-[24px] items-center justify-between gap-2 border-t border-[#2c2c2c] pt-1.5 text-[11px]">
                  {stackDiff.isDirty ? (
                    <>
                      <div className="flex min-w-0 items-center gap-2 text-[#bbbbbb]">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#ff7a2c]" />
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
                              className="h-[22px] w-32 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 text-[10.5px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                            />
                            <button
                              type="submit"
                              className="rounded-[4px] bg-[#ff7a2c] px-2 py-0.5 text-[10.5px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
                            >
                              Create
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setNamingNewStack(false);
                                setNewStackName("");
                              }}
                              className="rounded-[4px] px-1.5 py-0.5 text-[10.5px] text-[#888888] hover:text-[#e8e8e8]"
                            >
                              Cancel
                            </button>
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => actions.revertSession()}
                              className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 py-0.5 text-[10.5px] font-medium text-[#bbbbbb] transition hover:border-[#555555] hover:text-[#e8e8e8]"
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
                                className="inline-flex items-center gap-1 rounded-[4px] bg-[#ff7a2c] px-2.5 py-0.5 text-[10.5px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
                              >
                                <Save size={10} />
                                Save to Stack
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setNamingNewStack(true)}
                              className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 py-0.5 text-[10.5px] font-medium text-[#dddddd] transition hover:border-[#555555]"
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
                      <span className="min-w-0 truncate text-[10.5px] text-[#888888]">
                        {activeStack?.purpose ? (
                          <>
                            <span className="text-[#dddddd]">{activeStack.purpose}</span>
                            <span className="mx-1.5 text-[#555555]">·</span>
                            <span>
                              {stackCategories.length} model{stackCategories.length === 1 ? "" : "s"} running
                              together
                            </span>
                          </>
                        ) : (
                          <>
                            Running{" "}
                            <strong className="font-medium text-[#dddddd]">
                              {stackCategories.length} model{stackCategories.length === 1 ? "" : "s"}
                            </strong>{" "}
                            together for <span className="text-[#ff7a2c]">{activeContextTitle}</span>
                          </>
                        )}
                      </span>
                      {stackSavedNotice ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-[#7ce2ad]">
                          <Check size={11} /> Saved to stack
                        </span>
                      ) : (
                        <span className="shrink-0 text-[10px] text-[#777777]">
                          Changes stay in Gym until saved
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            )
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
              standbyQuickActions={
                <>
                  <span className="mr-1 font-mono text-[9.5px] uppercase tracking-wider text-[#777777]">
                    Quick jump
                  </span>
                  <button
                    type="button"
                    data-testid="stage-quick-discover"
                    onClick={() => setDiscoverOpen(true)}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-[#ff7a2c]/45 bg-[#23201e] px-2.5 py-1 text-[11px] font-medium text-[#ff7a2c] transition hover:bg-[#ff7a2c] hover:text-[#1d1d1d]"
                  >
                    <Compass size={11} />
                    Explore {discoverTotalCount} Ideas
                  </button>
                  <button
                    type="button"
                    data-testid="stage-quick-flow-gpu"
                    onClick={() => handleLaunchFromDiscoverSolo("motion", "solo-motion-physics")}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-1 text-[11px] text-[#dddddd] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
                  >
                    <Sparkles size={11} className="text-[#ff7a2c]" />
                    Flow Particles (GPU)
                  </button>
                  <button
                    type="button"
                    data-testid="stage-quick-zones"
                    onClick={() => onLaunchDiscoverWorkflow?.("spatial-recipe")}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-1 text-[11px] text-[#dddddd] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
                  >
                    Zones &amp; Gates
                  </button>
                  <button
                    type="button"
                    data-testid="stage-quick-teach"
                    onClick={() => onLaunchDiscoverWorkflow?.("teach-object")}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-1 text-[11px] text-[#dddddd] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
                  >
                    Teach Object
                  </button>
                  <button
                    type="button"
                    data-testid="stage-quick-scope"
                    onClick={() => {
                      setWorkbenchTab("scope");
                      setWorkbenchOpen(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-1 text-[11px] text-[#dddddd] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
                  >
                    <Waves size={11} className="text-[#ff7a2c]" />
                    Scope / OSC
                  </button>
                </>
              }
              viewTabs={
                railTab === "solo" && soloDimensions.length > 1 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      title="Different interactive experiments for the active model above — switching keeps the same model running"
                      className="font-mono text-[10.5px] text-[#777777]"
                    >
                      Experiment
                    </span>
                    <div
                      role="tablist"
                      aria-label={`${activeCategory?.name ?? "Category"} experiments`}
                      className="flex flex-wrap items-center gap-0.5 rounded-[4px] border border-[#333333] bg-[#1c1c1c] p-0.5"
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
                            className={`inline-flex items-center gap-1.5 rounded-[3px] px-2.5 py-1 text-[11.5px] font-medium transition ${
                              isSelected
                                ? "bg-[#333333] text-[#e8e8e8]"
                                : sup === "unsupported"
                                  ? "text-[#666666] hover:text-[#aaaaaa]"
                                  : "text-[#aaaaaa] hover:bg-[#242424] hover:text-[#e8e8e8]"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                sup === "native"
                                  ? "bg-[#32b877]"
                                  : sup === "derived"
                                    ? "bg-amber-400"
                                    : "bg-[#585858]"
                              }`}
                            />
                            <span>{dim.shortLabel}</span>
                            {resolveStudioGpuStageKind(dim.gymScenarioId) && (
                              <span className="rounded-[2px] border border-[#ff7a2c]/45 bg-[#23201e] px-1 font-mono text-[8.5px] font-semibold text-[#ff7a2c]">
                                GPU
                              </span>
                            )}
                            {sup === "derived" && (
                              <span className="font-mono text-[9px] text-amber-300">Est.</span>
                            )}
                            {sup === "unsupported" && (
                              <span className="font-mono text-[9px] uppercase text-[#666666]">N/A</span>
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
                      className="shrink-0 rounded-[4px] bg-[#ff7a2c] px-2.5 py-0.5 text-[10px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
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
            {!isFocusedPlayground && (
              <GymStudiesZone scenarioId={activeScenarioId} contextTitle={activeContextTitle} />
            )}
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
            className="flex h-full w-full max-w-[430px] flex-col border-l border-[#333333] bg-[#242424] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#333333] px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <SlidersHorizontal size={13} className="text-[#ff7a2c]" />
                  <h3 className="truncate text-[13px] font-semibold text-[#e8e8e8]">
                    Gestures · {activeContextTitle}
                  </h3>
                </div>
                <p className="mt-0.5 truncate text-[10.5px] text-[#888888]">
                  Changes save to this stack when you click Save to Stack
                </p>
              </div>
              <button
                type="button"
                aria-label="Close Gestures drawer"
                onClick={() => setControlsOpen(false)}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-[4px] text-[#888888] hover:bg-[#333333] hover:text-[#e8e8e8]"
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
