"use client";

import { useEffect, useRef, useState } from "react";
import {
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Crosshair,
  FolderPlus,
  GitCompareArrows,
  Layers,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Moon,
  Pentagon,
  Plus,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Waves,
  X,
} from "lucide-react";
import {
  CATEGORY_GROUPS,
  getCategories,
  getModelsForCategory,
} from "../core/registry";
import { createEmptySpatialRecipe } from "../core/spatial-recipe";
import type { CategoryId, CustomCategoryOutput, SpatialLayerVisibility } from "../protocol";
import { findDownloadSpecForModel } from "../runtime/model-loading-presenter";
import { ActiveGesturePill } from "./ActiveGesturePill";
import type { ForkToProjectSeed } from "./ForkToProjectModal";
import { BlackmagicConnectCard } from "./BlackmagicConnectCard";
import {
  ExemplarPackStrip,
  ExemplarTeachOverlay,
  type ExemplarPackResponse,
} from "./ExemplarTeachOverlay";
import { ModelSignalsXRay } from "./ModelSignalsXRay";
import { ModelTransitionOverlay } from "./ModelTransitionOverlay";
import { useSpatialTracker } from "./provider";
import { RecipeFlowPanel } from "./RecipeFlowPanel";
import { SandboxCategoryRow } from "./SandboxCategoryRow";
import { ServingTuneDrawer } from "./ServingTuneDrawer";
import { SessionDirtyBar } from "./SessionDirtyBar";
import { SignalOscilloscopePanel } from "./SignalOscilloscopePanel";
import { SpatialOverlayCanvas, type SpatialOverlayCaptureRefs } from "./SpatialOverlayCanvas";
import type { TrainGearTab } from "./TrainStudioPanel";
import { ZoneDrawOverlay } from "./ZoneDrawOverlay";
import { SessionRecordControl } from "./datasets/SessionRecordControl";

export interface SandboxLaunchIntent {
  kind: "teach-object" | "spatial-recipe";
  seq: number;
}

export interface SandboxViewProps {
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  launchIntent?: SandboxLaunchIntent | null;
  onTestStackInGym: () => void;
  onCompareStack: () => void;
  onOpenHardwareModal: () => void;
  onOpenDataset?: (datasetId: string) => void;
  onForkToProject?: (seed: ForkToProjectSeed) => void;
  onOpenTrainingStudio?: (gear?: TrainGearTab) => void;
}

const LAYER_TOGGLES: ReadonlyArray<{ key: keyof SpatialLayerVisibility; label: string }> = [
  { key: "hands", label: "Hands" },
  { key: "face", label: "Face & Gaze" },
  { key: "pose", label: "3D Body" },
  { key: "subjects", label: "People Boxes" },
  { key: "depth", label: "Depth Map" },
  { key: "segmentation", label: "Cutout" },
  { key: "objects", label: "Objects" },
  { key: "lines", label: "Room Lines" },
  { key: "flow", label: "Optical Flow" },
  { key: "ocr", label: "OCR Text" },
  { key: "saliency", label: "Saliency" },
  { key: "pointTrack", label: "Sticky Pin" },
  { key: "grounding", label: "Grounding Pins" },
  { key: "wildlifeDocs", label: "Pets & Docs" },
  { key: "gestureConnections", label: "Gesture Bands" },
  { key: "zones", label: "Spatial Zones" },
];

/**
 * Calm, zero-sub-tab Sandbox Stacker:
 * - Left: Sticky 16:9 Live Preview + Active Stack Bar + contextual controls ONLY for enabled categories
 * - Right: Sleek Category Stacker with instant ON/OFF + verified model selector + Add Model button
 */
export function SandboxView({
  activeProjectId = null,
  activeProjectName = null,
  launchIntent = null,
  onTestStackInGym,
  onCompareStack,
  onOpenHardwareModal,
  onOpenDataset,
  onForkToProject,
  onOpenTrainingStudio,
}: SandboxViewProps) {
  const tracker = useSpatialTracker();
  const overlayCaptureRefs = useRef<SpatialOverlayCaptureRefs | null>(null);
  const [layersOpen, setLayersOpen] = useState(false);
  const [tuneCategory, setTuneCategory] = useState<CategoryId | null>(null);
  const [tuneOpen, setTuneOpen] = useState(false);
  const [savingStack, setSavingStack] = useState(false);
  const [stackName, setStackName] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [drawingZones, setDrawingZones] = useState(false);
  const [teachingExemplar, setTeachingExemplar] = useState(
    () => launchIntent?.kind === "teach-object",
  );
  const [recipeDefaultOpen, setRecipeDefaultOpen] = useState(
    () => launchIntent?.kind === "spatial-recipe",
  );
  const handledLaunchSeqRef = useRef<number>(launchIntent?.seq ?? 0);
  useEffect(() => {
    if (!launchIntent || launchIntent.seq === handledLaunchSeqRef.current) return;
    handledLaunchSeqRef.current = launchIntent.seq;
    if (launchIntent.kind === "teach-object") {
      setDrawingZones(false);
      setTeachingExemplar(true);
    } else if (launchIntent.kind === "spatial-recipe") {
      setTeachingExemplar(false);
      setRecipeDefaultOpen(true);
    }
  }, [launchIntent]);
  const [exemplarPack, setExemplarPack] = useState<ExemplarPackResponse | null>(null);
  const exemplarProjectId = activeProjectId ?? "studio";
  const prevExemplarProjRef = useRef(exemplarProjectId);
  if (prevExemplarProjRef.current !== exemplarProjectId) {
    prevExemplarProjRef.current = exemplarProjectId;
    if (exemplarPack !== null) setExemplarPack(null);
  }
  const promptsJoined = tracker.config.calibration.openVocabPrompts.join(", ");
  const [objectPromptOverride, setObjectPromptOverride] = useState<{ base: string; value: string } | null>(null);
  const objectPrompt =
    objectPromptOverride && objectPromptOverride.base === promptsJoined
      ? objectPromptOverride.value
      : promptsJoined;
  const setObjectPrompt = (val: string) =>
    setObjectPromptOverride({ base: promptsJoined, value: val });
  const [groundingPrompt, setGroundingPrompt] = useState(
    () => tracker.config.calibration.groundingPrompt ?? "point to the phone",
  );
  const [vlmPrompt, setVlmPrompt] = useState("Briefly describe the workspace and objects visible.");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [xrayOpen, setXrayOpen] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const scopeDrawerRef = useRef<HTMLDivElement | null>(null);
  const toggleGroupCollapsed = (groupId: string) =>
    setCollapsedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));

  const objectsModelId = tracker.config.router.objects?.primaryEngineId ?? "";
  const isOpenVocabModel =
    objectsModelId === "backend:yoloe-26" || objectsModelId === "backend:yoloe-26m";
  const objectsRouting = tracker.summary.routingStatus.objects;
  const activeExemplarPackId =
    typeof objectsRouting?.appliedParams?.activeExemplarPackId === "string"
      ? (objectsRouting.appliedParams.activeExemplarPackId as string)
      : null;
  const activeExemplarLabels = Array.isArray(objectsRouting?.appliedParams?.activeExemplarLabels)
    ? (objectsRouting.appliedParams.activeExemplarLabels as string[])
    : [];
  const exemplarPackBound = Boolean(activeExemplarPackId && objectsRouting?.appliedParams?.exemplarBound);
  const appliedObjPrompts = Array.isArray(objectsRouting?.appliedParams?.openVocabPrompts)
    ? (objectsRouting.appliedParams.openVocabPrompts as string[])
    : [];
  const promptsSynced =
    isOpenVocabModel &&
    !exemplarPackBound &&
    appliedObjPrompts.length > 0 &&
    appliedObjPrompts.join("|") === tracker.config.calibration.openVocabPrompts.join("|");
  const preferredYoloeId = tracker.engines.find((e) => e.id === "backend:yoloe-26" && e.available)
    ? "backend:yoloe-26"
    : tracker.engines.find((e) => e.id === "backend:yoloe-26m" && e.available)
      ? "backend:yoloe-26m"
      : null;

  const applySandboxObjectPrompts = (rawText: string) => {
    const parsed = rawText
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsed.length === 0) return;
    if (!isOpenVocabModel && preferredYoloeId) {
      tracker.switchSessionModel("objects", preferredYoloeId);
    }
    tracker.updateCalibration({ openVocabPrompts: parsed });
  };

  const categories = getCategories();
  const enabledCategories = categories.filter((c) => tracker.config.router[c.id]?.enabled);
  const [stackModePref, setStackModePref] = useState<"solo" | "stack">(() =>
    enabledCategories.length > 1 ? "stack" : "solo",
  );
  const effectiveStackMode: "solo" | "stack" =
    enabledCategories.length > 1 ? "stack" : stackModePref;

  const totalActiveLatencyMs = enabledCategories.reduce((sum, c) => {
    const ms = tracker.summary.routingStatus[c.id]?.latencyMs;
    return sum + (typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : 0);
  }, 0);

  const latestRouterRef = useRef(tracker.config.router);
  useEffect(() => {
    latestRouterRef.current = tracker.config.router;
  }, [tracker.config.router]);
  const getLatestSlot = (catId: CategoryId) => latestRouterRef.current[catId];

  const busyEnabledCount = enabledCategories.filter((c) => {
    const st = tracker.summary.routingStatus[c.id];
    const mId =
      tracker.config.router[c.id]?.primaryEngineId ??
      tracker.defaults.categoryDefaults[c.id] ??
      c.defaultModelId ??
      "";
    const dlSpec = findDownloadSpecForModel(mId);
    const downloading = Boolean(dlSpec && tracker.installingModelKey === dlSpec.key);
    const onDemandBusy =
      (c.id === "grounding" && tracker.groundingLoading) ||
      (c.id === "scene3d" && tracker.scene3dLoading) ||
      (c.id === "semantics" && tracker.vlmLoading);
    return (
      downloading ||
      (tracker.running &&
        (st?.state === "switching" || st?.state === "warming" || onDemandBusy))
    );
  }).length;
  const liveEnabledCount = enabledCategories.filter(
    (c) => tracker.running && tracker.summary.routingStatus[c.id]?.state === "live",
  ).length;

  const hasEnabled = (id: CategoryId) => Boolean(tracker.config.router[id]?.enabled);

  // Active custom temporal sidecars (enabled via `custom-temporal:*` modelParams) + throttled live scores
  const activeTemporalSidecars = Object.entries(tracker.config.calibration.modelParams ?? {})
    .filter(([id, params]) => id.startsWith("custom-temporal:") && params?.enabled)
    .map(([id]) => id);
  const [liveCustomOutputs, setLiveCustomOutputs] = useState<
    Record<string, CustomCategoryOutput>
  >({});
  useEffect(() => {
    if (activeTemporalSidecars.length === 0) return;
    let lastPaint = 0;
    return tracker.channel.subscribe((frame) => {
      const now = performance.now();
      if (now - lastPaint < 120) return;
      lastPaint = now;
      if (frame.customOutputs) setLiveCustomOutputs(frame.customOutputs);
    });
  }, [activeTemporalSidecars.length, tracker.channel]);

  const handleRowActivate = (catId: CategoryId, currentlyEnabled: boolean) => {
    if (effectiveStackMode === "solo") {
      if (currentlyEnabled) {
        tracker.toggleSessionCategory(catId, false);
      } else {
        tracker.soloSessionCategory(catId);
      }
    } else {
      tracker.toggleSessionCategory(catId, !currentlyEnabled);
    }
  };

  return (
    <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1fr)_356px]">
      {/* LEFT: HORIZONTAL 16:9 STAGE + SLIM STAGE FOOTER + COLLAPSIBLE RECIPE & X-RAY */}
      <div className="flex min-w-0 flex-col gap-2.5">
        <SessionDirtyBar stackId={tracker.session.activeStackId} />

        <div className="overflow-visible rounded-[6px] border border-[#333333] bg-[#1d1d1d]">
          {/* Horizontal 16:9 Live Preview Canvas (Uncropped desktop camera framing) */}
          <div className="relative aspect-video w-full overflow-hidden rounded-t-[5px] bg-[#141414]">
            <SpatialOverlayCanvas
              channel={tracker.channel}
              videoStream={tracker.videoStream}
              mjpegUrl={tracker.mjpegUrl}
              onMjpegError={tracker.refreshBlackmagicStream}
              previewSource={tracker.previewSource}
              layers={tracker.config.layers}
              mirrorX={tracker.config.calibration.mirrorX}
              captureRefs={overlayCaptureRefs}
              className="h-full w-full"
            />
            <ActiveGesturePill
              variant="floating"
              showTelemetry
              perceptionOnly={!hasEnabled("hands") && !hasEnabled("face") && !hasEnabled("pose")}
              className="pointer-events-none absolute top-2.5 left-2.5 z-20"
            />
            <ModelTransitionOverlay onOpenHardwareModal={onOpenHardwareModal} />
            <ZoneDrawOverlay
              active={drawingZones}
              sourceWidth={tracker.channel.getLatestFrame()?.source.width || 1280}
              sourceHeight={tracker.channel.getLatestFrame()?.source.height || 720}
              zones={tracker.activeRecipe?.zones ?? []}
              onAddZone={(zone) => {
                const activeProj = activeProjectId
                  ? tracker.projects.find((p) => p.id === activeProjectId)
                  : null;
                const cur =
                  (activeProjectId ? (activeProj?.recipe ?? tracker.activeRecipe) : tracker.activeRecipe) ??
                  createEmptySpatialRecipe();
                const next = { ...cur, zones: [...cur.zones, zone] };
                if (activeProjectId) {
                  tracker.setProjectRecipe(activeProjectId, next);
                } else {
                  tracker.setActiveRecipe(next);
                }
              }}
              onRemoveZone={(zoneId) => {
                const activeProj = activeProjectId
                  ? tracker.projects.find((p) => p.id === activeProjectId)
                  : null;
                const cur =
                  (activeProjectId ? (activeProj?.recipe ?? tracker.activeRecipe) : tracker.activeRecipe) ??
                  createEmptySpatialRecipe();
                const next = {
                  ...cur,
                  zones: cur.zones.filter((z) => z.id !== zoneId),
                  routerGates: cur.routerGates.filter(
                    (g) => !(g.when.kind === "zone" && g.when.zoneId === zoneId),
                  ),
                };
                if (activeProjectId) {
                  tracker.setProjectRecipe(activeProjectId, next);
                } else {
                  tracker.setActiveRecipe(next);
                }
              }}
              onClose={() => setDrawingZones(false)}
            />
            <ExemplarTeachOverlay
              active={teachingExemplar}
              cameraRunning={tracker.running}
              serviceUrl={tracker.serviceUrl ?? ""}
              projectId={exemplarProjectId}
              engineId={isOpenVocabModel ? objectsModelId : preferredYoloeId}
              sourceWidth={tracker.channel.getLatestFrame()?.source.width || 1280}
              sourceHeight={tracker.channel.getLatestFrame()?.source.height || 720}
              mirrorX={tracker.config.calibration.mirrorX}
              previewSource={tracker.previewSource}
              captureRefs={overlayCaptureRefs}
              onSaved={(nextPack) => {
                setExemplarPack(nextPack);
                setSavedNotice(`Taught object in "${exemplarProjectId}" pack (${nextPack.items.length} saved)`);
                window.setTimeout(() => setSavedNotice(null), 2200);
              }}
              onClose={() => setTeachingExemplar(false)}
            />
            {tracker.running &&
              tracker.config.sourceKind === "blackmagic" &&
              !tracker.blackmagicLive && <BlackmagicConnectCard variant="stage" />}
            {!tracker.running && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#141414]/82 p-6 text-center backdrop-blur-sm">
                <p className="text-[13px] font-medium text-[#e8e8e8]">
                  Start your camera above to run live models
                </p>
                <p className="mt-1 text-[11px] text-[#888888]">
                  Click any category on the right to solo or stack models — changes stay isolated from your defaults.
                </p>
              </div>
            )}
          </div>

          {/* Slim Single-Row Stage Action Bar */}
          <div className="relative flex flex-wrap items-center justify-between gap-2 rounded-b-[5px] border-t border-[#2c2c2c] bg-[#242424] px-2.5 py-1.5">
            {/* Left: Direct Stage Tools */}
            <div className="relative flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setLayersOpen((v) => !v)}
                className={`inline-flex h-7 items-center gap-1.5 rounded-[4px] border px-2 text-[11px] transition ${
                  layersOpen
                    ? "border-[#555555] bg-[#2c2c2c] text-[#e8e8e8]"
                    : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                }`}
              >
                <Layers size={11} />
                Layers
              </button>

              <button
                type="button"
                onClick={() =>
                  setDrawingZones((v) => {
                    const next = !v;
                    if (next) setTeachingExemplar(false);
                    return next;
                  })
                }
                className={`inline-flex h-7 items-center gap-1.5 rounded-[4px] border px-2 text-[11px] transition ${
                  drawingZones
                    ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                    : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                }`}
              >
                <Pentagon size={11} />
                Zones
              </button>

              {tracker.serviceUrl && (
                <button
                  type="button"
                  data-testid="sandbox-bar-teach-btn"
                  title="Hold any real prop up to the camera and drag a box to detect it live"
                  onClick={() => {
                    setDrawingZones(false);
                    if (!hasEnabled("objects")) {
                      tracker.toggleSessionCategory("objects", true);
                    }
                    if (!isOpenVocabModel && preferredYoloeId) {
                      tracker.switchSessionModel("objects", preferredYoloeId);
                    }
                    setTeachingExemplar((v) => !v);
                  }}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-[4px] border px-2 text-[11px] transition ${
                    teachingExemplar
                      ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                      : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                  }`}
                >
                  <Crosshair size={11} />
                  Teach Object
                  {(exemplarPack?.items.length ?? 0) > 0 && (
                    <span className="rounded-[3px] bg-[#ff7a2c]/20 px-1 font-mono text-[9.5px] text-[#ff7a2c]">
                      {exemplarPack!.items.length}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                data-testid="sandbox-bar-scope-btn"
                title="Open 60 Hz CHOP Signal Oscilloscope & TouchDesigner OSC Streamer"
                onClick={() => {
                  setScopeOpen((prev) => {
                    const next = !prev;
                    if (next) {
                      window.setTimeout(() => {
                        scopeDrawerRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
                      }, 40);
                    }
                    return next;
                  });
                }}
                className={`inline-flex h-7 items-center gap-1.5 rounded-[4px] border px-2 text-[11px] transition ${
                  scopeOpen
                    ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                    : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                }`}
              >
                <Waves size={11} />
                Scope / OSC
              </button>

              <button
                type="button"
                onClick={() => {
                  setTuneCategory(enabledCategories[0]?.id ?? "hands");
                  setTuneOpen(true);
                }}
                className="inline-flex h-7 items-center gap-1.5 rounded-[4px] border border-transparent px-2 text-[11px] text-[#aaaaaa] transition hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
              >
                <SlidersHorizontal size={11} />
                Tune
                {tracker.sessionDirtyDiff.tuningChanged && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[#ff7a2c]" />
                )}
              </button>

              <SessionRecordControl
                origin="sandbox-capture"
                scenarioId={tracker.session.activeStackId ?? "custom-stack"}
                overlayCaptureRefs={overlayCaptureRefs}
                onOpenDataset={onOpenDataset}
              />

              {layersOpen && (
                <div className="absolute bottom-9 left-0 z-40 w-[236px] rounded-[6px] border border-[#333333] bg-[#242424] p-2.5 shadow-[0_16px_40px_rgba(0,0,0,0.65)]">
                  <div className="mb-1.5 font-mono text-[9.5px] tracking-wider text-[#888888] uppercase">
                    Visual Overlays
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    {LAYER_TOGGLES.map((l) => {
                      const on =
                        l.key === "zones"
                          ? tracker.config.layers.zones !== false
                          : Boolean(tracker.config.layers[l.key]);
                      return (
                        <button
                          key={l.key}
                          type="button"
                          onClick={() => tracker.toggleLayer(l.key)}
                          className={`rounded-[4px] border px-2 py-1 text-left text-[10.5px] transition ${
                            on
                              ? "border-[#ff7a2c]/70 bg-[#23201e] text-[#e8e8e8]"
                              : "border-[#2c2c2c] bg-[#202020] text-[#888888] hover:border-[#444444] hover:text-[#dddddd]"
                          }`}
                        >
                          {l.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Right: Stack Presets & Workflow Handoffs */}
            <div className="flex flex-wrap items-center gap-1">
              <select
                aria-label="Load saved stack into Sandbox"
                value=""
                onChange={(e) => {
                  const id = e.target.value;
                  if (id) tracker.enterSandbox(id);
                }}
                className="h-7 rounded-[4px] border border-transparent bg-transparent px-2 font-mono text-[10.5px] text-[#aaaaaa] outline-none transition hover:border-[#333333] hover:bg-[#2c2c2c] hover:text-[#e8e8e8] focus:border-[#ff7a2c]"
              >
                <option value="" className="bg-[#242424] text-[#888888]">
                  Load Stack…
                </option>
                {tracker.defaults.stacks.map((s) => (
                  <option key={s.id} value={s.id} className="bg-[#242424] text-[#e8e8e8]">
                    {s.name}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => setSavingStack((v) => !v)}
                className={`inline-flex h-7 items-center gap-1 rounded-[4px] border px-2 text-[11px] transition ${
                  savingStack
                    ? "border-[#555555] bg-[#2c2c2c] text-[#e8e8e8]"
                    : "border-transparent text-[#aaaaaa] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                }`}
              >
                <Save size={11} />
                Save Stack
              </button>

              {activeProjectId && (
                <button
                  type="button"
                  onClick={() => {
                    tracker.applySessionToProject(activeProjectId);
                    setSavedNotice(`Applied to ${activeProjectName ?? activeProjectId}`);
                    window.setTimeout(() => setSavedNotice(null), 2400);
                  }}
                  title="Apply current Sandbox categories, models, and serving params to the focused project"
                  className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 text-[11px] font-medium text-[#dddddd] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
                >
                  <Save size={11} />
                  Apply to {activeProjectName ?? activeProjectId}
                </button>
              )}

              <button
                type="button"
                onClick={onCompareStack}
                className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-transparent px-2 text-[11px] text-[#aaaaaa] transition hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
              >
                <GitCompareArrows size={11} />
                Compare
              </button>

              {onForkToProject && (
                <button
                  type="button"
                  data-testid="sandbox-fork-project-btn"
                  onClick={() => {
                    const models: Partial<Record<CategoryId, string>> = {};
                    for (const c of enabledCategories) {
                      const eng = tracker.config.router[c.id]?.primaryEngineId;
                      if (eng) models[c.id] = eng;
                    }
                    const activeProj = activeProjectId
                      ? tracker.projects.find((p) => p.id === activeProjectId)
                      : null;
                    onForkToProject({
                      suggestedName: activeProjectName ? `${activeProjectName} Fork` : "Custom Spatial App",
                      blueprintId: "custom-recipe",
                      categories: enabledCategories.map((c) => c.id),
                      models,
                      productionModels: activeProj?.productionModels,
                      actions: activeProj?.actions,
                      recipe: activeProj?.recipe ?? tracker.activeRecipe,
                    });
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-transparent px-2 text-[11px] text-[#aaaaaa] transition hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                >
                  <FolderPlus size={11} />
                  Fork to Project
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  tracker.handoffSandboxToGym();
                  onTestStackInGym();
                }}
                className="inline-flex h-7 items-center gap-1 rounded-[4px] bg-[#ff7a2c] px-2.5 text-[11px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
              >
                <Sparkles size={11} />
                Test Stack in Gym
              </button>
            </div>
          </div>

          {/* Save Stack Inline Drawer (Only when clicked) */}
          {savingStack && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = stackName.trim();
                if (!trimmed) return;
                tracker.saveSessionToStack(undefined, trimmed);
                setSavingStack(false);
                setStackName("");
                setSavedNotice(`Saved stack "${trimmed}"`);
                window.setTimeout(() => setSavedNotice(null), 2200);
              }}
              className="flex items-center gap-2 border-t border-[#2c2c2c] bg-[#202020] px-3 py-2 text-[11.5px]"
            >
              <input
                type="text"
                autoFocus
                value={stackName}
                onChange={(e) => setStackName(e.target.value)}
                placeholder="Name this stacked situation (e.g. Studio Desk AR)…"
                className="min-w-0 flex-1 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2.5 py-1 text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
              />
              <button
                type="submit"
                className="rounded-[4px] bg-[#ff7a2c] px-3 py-1 text-[11px] font-semibold text-[#1d1d1d] hover:opacity-90"
              >
                Save to Defaults
              </button>
            </form>
          )}

          {savedNotice && (
            <div className="flex items-center gap-1.5 border-t border-[#32b877]/30 bg-[#32b877]/10 px-3 py-1.5 text-[11px] text-[#7ce2ad]">
              <Check size={12} /> {savedNotice}
            </div>
          )}
        </div>

        {/* Active Custom Gestures (Temporal ONNX Sidecars) */}
        {activeTemporalSidecars.length > 0 && (
          <div
            data-testid="sandbox-temporal-sidecars"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[#ff7a2c]/35 bg-[#23201e] px-3 py-2 text-[11px]"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-[#ff7a2c]">
                <Cpu size={11} />
                Active Custom Gestures
              </span>
              {activeTemporalSidecars.map((modelId) => {
                const live = liveCustomOutputs[modelId];
                const shortName = modelId.split(":").slice(-1)[0] || modelId;
                return (
                  <span
                    key={modelId}
                    className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#202020] px-2 py-0.5 font-mono text-[10px] text-[#e8e8e8]"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-[#32b877]" />
                    <span>{shortName}</span>
                    {live?.label && (
                      <span className="text-[#7ce2ad]">
                        · {live.label}
                        {typeof live.scalar === "number" ? ` ${Math.round(live.scalar * 100)}%` : ""}
                      </span>
                    )}
                    <button
                      type="button"
                      aria-label={`Disable ${shortName}`}
                      onClick={() => tracker.updateSessionModelParams(modelId, { enabled: false })}
                      className="ml-0.5 text-[#888888] hover:text-[#e8e8e8]"
                    >
                      <X size={10} />
                    </button>
                  </span>
                );
              })}
            </div>
            {onOpenTrainingStudio && (
              <button
                type="button"
                onClick={() => onOpenTrainingStudio("gear1-temporal")}
                className="font-mono text-[10px] text-[#ff7a2c] hover:underline"
              >
                Open Train →
              </button>
            )}
          </div>
        )}

        {/* Declarative Spatial Recipe Collapsible Drawer (Collapsed by default, auto-opens on launch intent) */}
        <RecipeFlowPanel
          key={recipeDefaultOpen ? "recipe-open" : "recipe-closed"}
          activeProjectId={activeProjectId}
          activeProjectName={activeProjectName}
          drawingZones={drawingZones}
          defaultOpen={recipeDefaultOpen}
          onToggleDrawZones={() =>
            setDrawingZones((v) => {
              const next = !v;
              if (next) setTeachingExemplar(false);
              return next;
            })
          }
        />

        {/* CONTEXTUAL CONTROLS (Rendered ONLY when that category is actually ON!) */}
        {(hasEnabled("objects") ||
          hasEnabled("semantics") ||
          hasEnabled("grounding") ||
          hasEnabled("scene3d") ||
          hasEnabled("audio") ||
          hasEnabled("acoustic") ||
          hasEnabled("preprocess") ||
          hasEnabled("subjects")) && (
          <div className="space-y-2 rounded-[6px] border border-[#333333] bg-[#242424] p-3">
            {hasEnabled("objects") && (
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="w-24 shrink-0 font-medium text-[#ff7a2c]">Objects Prompt</span>
                  <input
                    type="text"
                    value={objectPrompt}
                    onChange={(e) => setObjectPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") applySandboxObjectPrompts(objectPrompt);
                    }}
                    placeholder="phone, cup, bottle, glasses, pen"
                    className="min-w-0 flex-1 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2.5 py-1 text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                  />
                  <button
                    type="button"
                    onClick={() => applySandboxObjectPrompts(objectPrompt)}
                    className="rounded-[4px] border border-[#333333] bg-[#2c2c2c] px-2.5 py-1 font-medium text-[#e8e8e8] hover:border-[#ff7a2c]"
                  >
                    Apply
                  </button>
                </div>
                <div className="pl-[104px] text-[10px]">
                  {isOpenVocabModel ? (
                    <span
                      className={
                        objectsRouting?.lastError
                          ? "text-rose-300"
                          : exemplarPackBound || promptsSynced
                            ? "text-[#7ce2ad]"
                            : "text-[#aaaaaa]"
                      }
                    >
                      {objectsRouting?.lastError
                        ? `Prompt error: ${objectsRouting.lastError}`
                        : exemplarPackBound
                          ? `● Visual Pack Active (${activeExemplarPackId}: ${activeExemplarLabels.join(", ") || "bound"})`
                          : promptsSynced
                            ? `● Active on YOLOE-26 (${appliedObjPrompts.join(", ")})`
                            : "◌ Encoding custom prompts on YOLOE-26…"}
                    </span>
                  ) : (
                    <span className="text-amber-200/85">
                      {preferredYoloeId
                        ? "Fixed-class detector active — click Apply to auto-switch to YOLOE-26 Open."
                        : "Fixed-class detector active (install YOLOE-26 weights for open-vocab prompts)."}
                    </span>
                  )}
                </div>
                {tracker.serviceUrl && (
                  <ExemplarPackStrip
                    serviceUrl={tracker.serviceUrl}
                    projectId={exemplarProjectId}
                    engineId={isOpenVocabModel ? objectsModelId : preferredYoloeId}
                    cameraRunning={tracker.running}
                    teaching={teachingExemplar}
                    pack={exemplarPack}
                    trainerEvent={tracker.latestTrainerEvent}
                    onPackChange={setExemplarPack}
                    onOpenTrainingStudio={
                      onOpenTrainingStudio ? () => onOpenTrainingStudio("gear2-fewshot") : undefined
                    }
                    onToggleTeach={() => {
                      setDrawingZones(false);
                      if (!isOpenVocabModel && preferredYoloeId) {
                        tracker.switchSessionModel("objects", preferredYoloeId);
                      }
                      setTeachingExemplar((v) => !v);
                    }}
                  />
                )}
              </div>
            )}

            {hasEnabled("grounding") && (
              <div className="flex items-center gap-2 text-[11px]">
                <span className="inline-flex w-24 shrink-0 items-center gap-1 font-medium text-[#dddddd]">
                  <Search size={11} className="text-[#888888]" /> Grounding
                </span>
                <input
                  type="text"
                  value={groundingPrompt}
                  onChange={(e) => setGroundingPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && groundingPrompt.trim()) {
                      void tracker.queryGrounding(groundingPrompt.trim());
                    }
                  }}
                  placeholder="point to my phone, coffee cup, lamp…"
                  className="min-w-0 flex-1 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2.5 py-1 text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                />
                <button
                  type="button"
                  disabled={tracker.groundingLoading || !groundingPrompt.trim()}
                  onClick={() => void tracker.queryGrounding(groundingPrompt.trim())}
                  className="rounded-[4px] border border-[#333333] bg-[#2c2c2c] px-2.5 py-1 font-medium text-[#e8e8e8] hover:border-[#ff7a2c] disabled:opacity-50"
                >
                  {tracker.groundingLoading ? "Locating…" : "Locate"}
                </button>
              </div>
            )}

            {hasEnabled("semantics") && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="w-24 shrink-0 font-medium text-[#dddddd]">Ask Scene AI</span>
                  <input
                    type="text"
                    value={vlmPrompt}
                    onChange={(e) => setVlmPrompt(e.target.value)}
                    className="min-w-0 flex-1 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2.5 py-1 text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                  />
                  <button
                    type="button"
                    disabled={tracker.vlmLoading}
                    onClick={() => void tracker.queryVlm(vlmPrompt)}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#2c2c2c] px-2.5 py-1 font-medium text-[#e8e8e8] hover:border-[#ff7a2c] disabled:opacity-50"
                  >
                    <MessageSquare size={11} />
                    {tracker.vlmLoading ? "Asking…" : "Ask"}
                  </button>
                </div>
                {tracker.vlmAnswer && (
                  <div className="rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-1.5 text-[11px] text-[#dddddd]">
                    {tracker.vlmAnswer}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {(hasEnabled("audio") || hasEnabled("acoustic")) && (
                <button
                  type="button"
                  onClick={() =>
                    tracker.audioVadActive ? tracker.stopAudioVad() : void tracker.startAudioVad()
                  }
                  className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1 text-[11px] font-medium transition ${
                    tracker.audioVadActive
                      ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                      : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:border-[#555555] hover:text-[#e8e8e8]"
                  }`}
                >
                  {tracker.audioVadActive ? <Mic size={11} /> : <MicOff size={11} />}
                  {tracker.audioVadActive ? "Microphone Active" : "Enable Microphone"}
                </button>
              )}

              {hasEnabled("scene3d") && (
                <button
                  type="button"
                  disabled={tracker.scene3dLoading}
                  onClick={() => void tracker.captureScene3d()}
                  className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-1 text-[11px] font-medium text-[#dddddd] hover:border-[#ff7a2c] hover:text-[#e8e8e8] disabled:opacity-50"
                >
                  <Box size={11} />
                  {tracker.scene3dLoading ? "Capturing 3D…" : "Capture 3D"}
                </button>
              )}

              {hasEnabled("preprocess") && (
                <button
                  type="button"
                  onClick={() =>
                    tracker.updateCalibration({
                      darkRoomBoost: !tracker.config.calibration.darkRoomBoost,
                    })
                  }
                  className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1 text-[11px] font-medium transition ${
                    tracker.config.calibration.darkRoomBoost
                      ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                      : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:border-[#555555] hover:text-[#e8e8e8]"
                  }`}
                >
                  <Moon size={11} />
                  {tracker.config.calibration.darkRoomBoost
                    ? "Low-Light Boost ON"
                    : "Low-Light Boost OFF"}
                </button>
              )}

              {hasEnabled("subjects") &&
                tracker.summary.subjectsPreview.map((sub) => {
                  const isPinned =
                    tracker.config.calibration.operatorLockMode === "pinned-subject" &&
                    tracker.config.calibration.pinnedSubjectId === sub.trackId;
                  return (
                    <button
                      key={sub.trackId}
                      type="button"
                      onClick={() => tracker.pinSubject(isPinned ? null : sub.trackId)}
                      className={`inline-flex items-center gap-1 rounded-[4px] border px-2 py-1 text-[10.5px] font-medium transition ${
                        sub.isPrimaryOperator
                          ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                          : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:border-[#555555] hover:text-[#e8e8e8]"
                      }`}
                    >
                      {isPinned ? "Unpin" : "Pin"} {sub.displayName || sub.trackId}{" "}
                      {isPinned ? "🔒" : sub.isPrimaryOperator ? "★" : ""}
                    </button>
                  );
                })}
            </div>
          </div>
        )}

        {/* MODEL SIGNALS X-RAY COLLAPSIBLE DRAWER */}
        <div className="rounded-[6px] border border-[#2c2c2c] bg-[#242424] overflow-hidden">
          <button
            type="button"
            aria-expanded={xrayOpen}
            onClick={() => setXrayOpen((v) => !v)}
            className="flex h-[38px] w-full items-center justify-between px-3 text-left transition hover:bg-[#282828]"
          >
            <span className="inline-flex items-center gap-2 text-[12px] font-semibold text-[#e8e8e8]">
              {xrayOpen ? (
                <ChevronDown size={13} className="text-[#ff7a2c]" />
              ) : (
                <ChevronRight size={13} className="text-[#888888]" />
              )}
              Model Signals X-Ray
            </span>
            <span className="font-mono text-[10px] text-[#888888]">
              {enabledCategories.length} active
            </span>
          </button>
          {xrayOpen && (
            <div className="border-t border-[#2c2c2c] p-3">
              <ModelSignalsXRay
                categories={enabledCategories.map((c) => c.id)}
                compact
              />
            </div>
          )}
        </div>

        {/* 60Hz CHOP SIGNAL SCOPE & OSC COLLAPSIBLE DRAWER */}
        <div
          ref={scopeDrawerRef}
          data-testid="sandbox-scope-drawer"
          className="overflow-hidden rounded-[6px] border border-[#2c2c2c] bg-[#242424]"
        >
          <button
            type="button"
            aria-expanded={scopeOpen}
            onClick={() => setScopeOpen((v) => !v)}
            className="flex h-[38px] w-full items-center justify-between px-3 text-left transition hover:bg-[#282828]"
          >
            <span className="inline-flex items-center gap-2 text-[12px] font-semibold text-[#e8e8e8]">
              {scopeOpen ? (
                <ChevronDown size={13} className="text-[#ff7a2c]" />
              ) : (
                <ChevronRight size={13} className="text-[#888888]" />
              )}
              60Hz Signal Scope &amp; OSC
            </span>
            <span className="font-mono text-[10px] text-[#888888]">
              CHOP · UDP :9000
            </span>
          </button>
          {scopeOpen && (
            <div className="border-t border-[#2c2c2c]">
              <SignalOscilloscopePanel />
            </div>
          )}
        </div>
      </div>

      {/* RIGHT: REAL 6-GROUP CATEGORY STACKER (SOLO / STACK MODE, ALL 20+ CATEGORIES PRESERVED) */}
      <aside className="flex flex-col rounded-[6px] border border-[#333333] bg-[#272727] p-3 lg:sticky lg:top-[60px] lg:max-h-[calc(100svh-72px)]">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <h2 className="text-[13px] font-semibold text-[#e8e8e8]">Category Stacker</h2>
          <div className="flex items-center gap-1.5">
            <div
              role="tablist"
              aria-label="Stack mode"
              className="inline-flex rounded-[4px] border border-[#333333] bg-[#202020] p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={effectiveStackMode === "solo"}
                title="Run one category at a time"
                onClick={() => {
                  setStackModePref("solo");
                  if (enabledCategories.length > 1) {
                    tracker.soloSessionCategory(enabledCategories[0].id);
                  } else if (enabledCategories.length === 0) {
                    tracker.soloSessionCategory("hands");
                  }
                }}
                className={`h-[22px] rounded-[3px] px-2 font-mono text-[10px] transition ${
                  effectiveStackMode === "solo"
                    ? "bg-[#333333] text-[#e8e8e8]"
                    : "text-[#888888] hover:text-[#e8e8e8]"
                }`}
              >
                Solo
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveStackMode === "stack"}
                title="Layer multiple categories together"
                onClick={() => setStackModePref("stack")}
                className={`h-[22px] rounded-[3px] px-2 font-mono text-[10px] transition ${
                  effectiveStackMode === "stack"
                    ? "bg-[#333333] text-[#e8e8e8]"
                    : "text-[#888888] hover:text-[#e8e8e8]"
                }`}
              >
                Stack
              </button>
            </div>

            {enabledCategories.length > 0 && (
              <button
                type="button"
                onClick={() => tracker.clearSessionCategories()}
                title="Turn all categories OFF"
                className="px-1 font-mono text-[10px] text-[#888888] transition hover:text-[#e8e8e8]"
              >
                All Off
              </button>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-0.5">
          {CATEGORY_GROUPS.map((grp) => {
            const items = categories.filter((c) => c.group === grp.id);
            if (items.length === 0) return null;
            const activeInGroup = items.filter((c) => tracker.config.router[c.id]?.enabled).length;
            const isCollapsed = Boolean(collapsedGroups[grp.id]) && activeInGroup === 0;
            return (
              <div key={grp.id} className="space-y-1">
                <button
                  type="button"
                  onClick={() => toggleGroupCollapsed(grp.id)}
                  className="flex w-full items-center justify-between rounded-[4px] px-1 py-0.5 font-mono text-[9.5px] font-medium tracking-wider text-[#777777] uppercase transition hover:text-[#bbbbbb]"
                >
                  <span className="inline-flex items-center gap-1">
                    {isCollapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />}
                    {grp.title}
                  </span>
                  <span className={activeInGroup > 0 ? "text-[#ff7a2c]" : "text-[#666666]"}>
                    {activeInGroup > 0 ? `${activeInGroup}/${items.length}` : items.length}
                  </span>
                </button>
                {!isCollapsed &&
                  items.map((cat) => {
                    const slot = tracker.config.router[cat.id];
                    const enabled = Boolean(slot?.enabled);
                    const savedDefaultId = tracker.defaults.categoryDefaults[cat.id] ?? cat.defaultModelId;
                    const modelId = slot?.primaryEngineId ?? savedDefaultId ?? "";
                    const options = getModelsForCategory(cat.id, tracker.engines);
                    const onDemandActive =
                      (cat.id === "grounding" && tracker.groundingLoading) ||
                      (cat.id === "scene3d" && tracker.scene3dLoading) ||
                      (cat.id === "semantics" && tracker.vlmLoading);
                    const onDemandVerb =
                      cat.id === "grounding"
                        ? "Locating"
                        : cat.id === "scene3d"
                          ? "Capturing 3D"
                          : cat.id === "semantics"
                            ? "Querying"
                            : undefined;

                    return (
                      <SandboxCategoryRow
                        key={cat.id}
                        category={cat}
                        enabled={enabled}
                        modelId={modelId}
                        savedDefaultId={savedDefaultId}
                        options={options}
                        engines={tracker.engines}
                        status={tracker.summary.routingStatus[cat.id]}
                        running={tracker.running}
                        serviceConnected={tracker.serviceConnected}
                        serviceState={tracker.serviceState}
                        bridgeLocalSupported={tracker.bridgeLocalSupported}
                        bridgeStarting={tracker.bridgeStarting}
                        installingModelKey={tracker.installingModelKey}
                        effectiveStackMode={effectiveStackMode}
                        onDemandActive={onDemandActive}
                        onDemandVerb={onDemandVerb}
                        getLatestSlot={getLatestSlot}
                        onToggleRow={handleRowActivate}
                        onSolo={(catId) => {
                          setStackModePref("solo");
                          tracker.soloSessionCategory(catId);
                        }}
                        onSwitchModel={(catId, nextId) => tracker.switchSessionModel(catId, nextId)}
                        onOpenTune={(catId) => {
                          setTuneCategory(catId);
                          setTuneOpen(true);
                        }}
                        onSaveDefault={(catId) => tracker.saveSessionAsCategoryDefault(catId)}
                        onInstallDownloadKey={(key) => tracker.installBackendModel(key)}
                        onStartLocalService={() => tracker.startLocalService()}
                        onRetryModel={(catId, mId) => tracker.retryCategoryModel(catId, mId)}
                        onOpenHardwareModal={onOpenHardwareModal}
                      />
                    );
                  })}
              </div>
            );
          })}
        </div>

        {/* Quiet Stacker Footer */}
        <div className="mt-2.5 flex items-center justify-between border-t border-[#333333] pt-2 font-mono text-[10px] text-[#888888] tabular-nums">
          <span>
            {enabledCategories.length === 0 ? (
              "Idle"
            ) : busyEnabledCount > 0 ? (
              <span className="inline-flex items-center gap-1.5 text-[#ff7a2c]">
                <Loader2 size={10} className="shrink-0 animate-spin" />
                {enabledCategories.length === 1
                  ? tracker.installingModelKey
                    ? "Downloading…"
                    : "Warming…"
                  : `${liveEnabledCount}/${enabledCategories.length} live · ${busyEnabledCount} warming…`}
              </span>
            ) : enabledCategories.length === 1 ? (
              <>
                {effectiveStackMode === "solo" ? "Solo" : "1 active"}
                {totalActiveLatencyMs > 0 ? (
                  <>
                    {" · "}
                    <strong className="font-normal text-[#dddddd]">
                      {Math.round(totalActiveLatencyMs)} ms
                    </strong>
                  </>
                ) : null}
              </>
            ) : (
              <>
                <strong className="font-normal text-[#dddddd]">{enabledCategories.length} active</strong>
                {totalActiveLatencyMs > 0 ? ` · ${Math.round(totalActiveLatencyMs)} ms` : ""}
              </>
            )}
          </span>

          <button
            type="button"
            onClick={onOpenHardwareModal}
            className="inline-flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[10px] text-[#aaaaaa] transition hover:bg-[#333333] hover:text-[#e8e8e8]"
          >
            <Plus size={10} />
            Model
          </button>
        </div>
      </aside>

      <ServingTuneDrawer
        open={tuneOpen}
        onClose={() => setTuneOpen(false)}
        mode="session"
        categories={
          enabledCategories.length > 0
            ? enabledCategories.map((c) => c.id)
            : [tuneCategory ?? "hands"]
        }
        initialCategoryId={tuneCategory ?? enabledCategories[0]?.id ?? "hands"}
        stackId={tracker.session.activeStackId}
        title="Tune Sandbox Models & Feel"
      />
    </div>
  );
}
