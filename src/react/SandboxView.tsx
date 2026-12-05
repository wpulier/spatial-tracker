"use client";

import { useRef, useState } from "react";
import {
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  GitCompareArrows,
  Layers,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Moon,
  Plus,
  PowerOff,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
} from "lucide-react";
import {
  CATEGORY_GROUPS,
  getCategories,
  getModelRuntimeTag,
  getModelsForCategory,
} from "../core/registry";
import { createEmptySpatialRecipe } from "../core/spatial-recipe";
import type { CategoryId, SpatialLayerVisibility } from "../protocol";
import { getUnavailablePresentation } from "../runtime/model-switch-controller";
import { ActiveGesturePill } from "./ActiveGesturePill";
import type { ForkToProjectSeed } from "./ForkToProjectModal";
import { BlackmagicConnectCard } from "./BlackmagicConnectCard";
import {
  ExemplarPackStrip,
  ExemplarTeachOverlay,
  type ExemplarPackResponse,
} from "./ExemplarTeachOverlay";
import { getHumanEngineNameById } from "./human-labels";
import { ModelSignalsXRay } from "./ModelSignalsXRay";
import { ModelTransitionOverlay } from "./ModelTransitionOverlay";
import { useSpatialTracker } from "./provider";
import { RecipeFlowPanel } from "./RecipeFlowPanel";
import { ServingTuneDrawer } from "./ServingTuneDrawer";
import { SessionDirtyBar } from "./SessionDirtyBar";
import { SpatialOverlayCanvas, type SpatialOverlayCaptureRefs } from "./SpatialOverlayCanvas";
import { ZoneDrawOverlay } from "./ZoneDrawOverlay";
import { SessionRecordControl } from "./datasets/SessionRecordControl";

export interface SandboxViewProps {
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  onTestStackInGym: () => void;
  onCompareStack: () => void;
  onOpenHardwareModal: () => void;
  onOpenDataset?: (datasetId: string) => void;
  onForkToProject?: (seed: ForkToProjectSeed) => void;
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
  onTestStackInGym,
  onCompareStack,
  onOpenHardwareModal,
  onOpenDataset,
  onForkToProject,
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
  const [teachingExemplar, setTeachingExemplar] = useState(false);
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

  const hasEnabled = (id: CategoryId) => Boolean(tracker.config.router[id]?.enabled);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      {/* LEFT: STICKY LIVE PREVIEW + ACTIVE STACK BAR + CONTEXTUAL INLINE TOOLS */}
      <div className="flex min-w-0 flex-col gap-3">
        <SessionDirtyBar stackId={tracker.session.activeStackId} />

        <div className="overflow-hidden rounded-2xl border border-white/[0.10] bg-[#070910] shadow-[0_24px_64px_rgba(0,0,0,0.45)]">
          {/* Active Stack Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0C0F18] px-3.5 py-2">
            <div className="flex items-center gap-2 text-[11.5px]">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              <span className="font-semibold text-white">
                {enabledCategories.length} Active {enabledCategories.length === 1 ? "Category" : "Categories"}
              </span>
              <span className="hidden truncate font-mono text-[10px] text-white/45 sm:inline">
                {enabledCategories.map((c) => c.shortName).join(" + ") || "Toggle categories on the right"}
              </span>
            </div>

            <div className="relative flex flex-wrap items-center gap-1.5">
              <select
                aria-label="Load saved stack into Sandbox"
                value=""
                onChange={(e) => {
                  const id = e.target.value;
                  if (id) tracker.enterSandbox(id);
                }}
                className="rounded-lg border border-white/12 bg-black/45 px-2 py-1 text-[11px] font-medium text-white/80 outline-none hover:border-white/25"
              >
                <option value="" className="bg-[#0B0E17] text-white/60">
                  Load Stack…
                </option>
                {tracker.defaults.stacks.map((s) => (
                  <option key={s.id} value={s.id} className="bg-[#0B0E17] text-white">
                    {s.name}
                  </option>
                ))}
              </select>

              {enabledCategories.length > 0 && (
                <button
                  type="button"
                  onClick={() => tracker.clearSessionCategories()}
                  title="Turn all categories OFF"
                  className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1 text-[11px] font-medium text-white/65 hover:border-white/20 hover:text-white"
                >
                  <PowerOff size={11} />
                  All Off
                </button>
              )}

              <button
                type="button"
                onClick={() => setLayersOpen((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  layersOpen
                    ? "border-white/25 bg-white/12 text-white"
                    : "border-white/12 bg-white/[0.04] text-white/75 hover:text-white"
                }`}
              >
                <Layers size={11} />
                Layers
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
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-100 transition hover:bg-emerald-500/25"
                >
                  <Save size={11} />
                  Apply to {activeProjectName ?? activeProjectId}
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  tracker.handoffSandboxToGym();
                  onTestStackInGym();
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-400 px-2.5 py-1 text-[11px] font-semibold text-[#05080D] transition hover:bg-emerald-300"
              >
                <Sparkles size={11} />
                Test Stack in Gym
              </button>

              <button
                type="button"
                onClick={() => {
                  setTuneCategory(enabledCategories[0]?.id ?? "hands");
                  setTuneOpen(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-white/85 hover:bg-white/10"
              >
                <SlidersHorizontal size={11} />
                Tune
                {tracker.sessionDirtyDiff.tuningChanged && (
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                )}
              </button>

              <SessionRecordControl
                origin="sandbox-capture"
                scenarioId={tracker.session.activeStackId ?? "custom-stack"}
                overlayCaptureRefs={overlayCaptureRefs}
                onOpenDataset={onOpenDataset}
              />

              <button
                type="button"
                onClick={onCompareStack}
                className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-white/80 hover:bg-white/10"
              >
                <GitCompareArrows size={11} />
                Compare
              </button>

              <button
                type="button"
                onClick={() => setSavingStack((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-white/80 hover:bg-white/10"
              >
                <Save size={11} />
                Save Stack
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
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-medium text-emerald-100 hover:bg-emerald-500/22"
                >
                  <FolderPlus size={11} />
                  Fork to Project
                </button>
              )}

              {layersOpen && (
                <div className="absolute top-9 right-0 z-40 w-[230px] rounded-xl border border-white/14 bg-[#0B0F19]/98 p-2.5 shadow-2xl backdrop-blur-xl">
                  <div className="mb-1.5 text-[10px] font-semibold tracking-wider text-white/45 uppercase">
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
                          className={`rounded-lg border px-2 py-1 text-left text-[10.5px] transition ${
                            on
                              ? "border-emerald-400/40 bg-emerald-500/14 text-white"
                              : "border-white/[0.07] bg-white/[0.02] text-white/50 hover:text-white"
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
              className="flex items-center gap-2 border-b border-white/[0.08] bg-[#0A0E17] px-3.5 py-2 text-[11.5px]"
            >
              <input
                type="text"
                autoFocus
                value={stackName}
                onChange={(e) => setStackName(e.target.value)}
                placeholder="Name this stacked situation (e.g. Studio Desk AR)…"
                className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/45 px-2.5 py-1.5 text-white outline-none focus:border-emerald-400/50"
              />
              <button
                type="submit"
                className="rounded-lg bg-emerald-400 px-3 py-1.5 text-[11px] font-semibold text-[#05080D] hover:bg-emerald-300"
              >
                Save to Defaults
              </button>
            </form>
          )}

          {savedNotice && (
            <div className="flex items-center gap-1.5 border-b border-emerald-400/20 bg-emerald-500/10 px-3.5 py-1.5 text-[11px] text-emerald-200">
              <Check size={12} /> {savedNotice}
            </div>
          )}

          {/* 16:9 Live Preview Canvas */}
          <div className="relative aspect-video w-full bg-[#05070D]">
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
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#05070D]/80 p-6 text-center backdrop-blur-sm">
                <p className="text-[13px] font-medium text-white">
                  Start your camera above to stack live models
                </p>
                <p className="mt-1 text-[11px] text-white/55">
                  Toggle any combination of categories on the right — changes stay isolated from your saved defaults.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Declarative Spatial Recipe Flow Strip (Models & Gates -> Zones & Signal Chains -> Live Outputs) */}
        <RecipeFlowPanel
          activeProjectId={activeProjectId}
          activeProjectName={activeProjectName}
          drawingZones={drawingZones}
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
          <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-[#0B0E17] p-3">
            {hasEnabled("objects") && (
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="w-24 shrink-0 font-medium text-orange-300">Objects Prompt</span>
                  <input
                    type="text"
                    value={objectPrompt}
                    onChange={(e) => setObjectPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") applySandboxObjectPrompts(objectPrompt);
                    }}
                    placeholder="phone, cup, bottle, glasses, pen"
                    className="min-w-0 flex-1 rounded-lg border border-white/12 bg-black/40 px-2.5 py-1 text-white outline-none focus:border-orange-400/50"
                  />
                  <button
                    type="button"
                    onClick={() => applySandboxObjectPrompts(objectPrompt)}
                    className="rounded-lg border border-orange-400/35 bg-orange-500/15 px-2.5 py-1 font-medium text-orange-100 hover:bg-orange-500/25"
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
                            ? "text-emerald-300"
                            : "text-sky-300"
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
                    teaching={teachingExemplar}
                    pack={exemplarPack}
                    onPackChange={setExemplarPack}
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
                <span className="inline-flex w-24 shrink-0 items-center gap-1 font-medium text-sky-300">
                  <Search size={11} /> Grounding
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
                  className="min-w-0 flex-1 rounded-lg border border-white/12 bg-black/40 px-2.5 py-1 text-white outline-none focus:border-sky-400/50"
                />
                <button
                  type="button"
                  disabled={tracker.groundingLoading || !groundingPrompt.trim()}
                  onClick={() => void tracker.queryGrounding(groundingPrompt.trim())}
                  className="rounded-lg border border-sky-400/35 bg-sky-500/15 px-2.5 py-1 font-medium text-sky-100 hover:bg-sky-500/25 disabled:opacity-50"
                >
                  {tracker.groundingLoading ? "Locating…" : "Locate"}
                </button>
              </div>
            )}

            {hasEnabled("semantics") && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="w-24 shrink-0 font-medium text-pink-300">Ask Scene AI</span>
                  <input
                    type="text"
                    value={vlmPrompt}
                    onChange={(e) => setVlmPrompt(e.target.value)}
                    className="min-w-0 flex-1 rounded-lg border border-white/12 bg-black/40 px-2.5 py-1 text-white outline-none focus:border-pink-400/50"
                  />
                  <button
                    type="button"
                    disabled={tracker.vlmLoading}
                    onClick={() => void tracker.queryVlm(vlmPrompt)}
                    className="inline-flex items-center gap-1 rounded-lg border border-pink-400/35 bg-pink-500/15 px-2.5 py-1 font-medium text-pink-100 hover:bg-pink-500/25 disabled:opacity-50"
                  >
                    <MessageSquare size={11} />
                    {tracker.vlmLoading ? "Asking…" : "Ask"}
                  </button>
                </div>
                {tracker.vlmAnswer && (
                  <div className="rounded-lg border border-white/[0.07] bg-white/[0.03] px-2.5 py-1.5 text-[11px] text-white/80">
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
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                    tracker.audioVadActive
                      ? "border-lime-400/45 bg-lime-500/18 text-lime-100"
                      : "border-white/12 bg-white/[0.04] text-white/75 hover:text-white"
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
                  className="inline-flex items-center gap-1.5 rounded-lg border border-purple-400/40 bg-purple-500/15 px-2.5 py-1 text-[11px] font-medium text-purple-100 hover:bg-purple-500/25 disabled:opacity-50"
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
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                    tracker.config.calibration.darkRoomBoost
                      ? "border-amber-400/45 bg-amber-500/18 text-amber-100"
                      : "border-white/12 bg-white/[0.04] text-white/75 hover:text-white"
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
                      className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium ${
                        sub.isPrimaryOperator
                          ? "border-emerald-400/45 bg-emerald-500/18 text-emerald-100"
                          : "border-white/12 bg-white/[0.04] text-white/70 hover:text-white"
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
        {/* MODEL SIGNALS X-RAY DRAWER (Shows every live/demand-gated/unsupported signal on active stack) */}
        <div className="rounded-2xl border border-white/[0.08] bg-[#0B0E17] px-3 py-2">
          <button
            type="button"
            onClick={() => setXrayOpen((v) => !v)}
            className="flex w-full items-center justify-between text-[11px] font-medium text-white/80 hover:text-white"
          >
            <span className="inline-flex items-center gap-1.5">
              {xrayOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              Model Signals X-Ray ({enabledCategories.length} active)
            </span>
            <span className="font-mono text-[9.5px] text-white/45">
              {xrayOpen ? "Hide raw signals" : "Inspect live & demand-gated signals"}
            </span>
          </button>
          {xrayOpen && (
            <div className="mt-2">
              <ModelSignalsXRay
                categories={enabledCategories.map((c) => c.id)}
                compact
              />
            </div>
          )}
        </div>
      </div>

      {/* RIGHT: SLEEK 3-GROUP CATEGORY STACKER */}
      <aside className="flex flex-col gap-3 rounded-2xl border border-white/[0.08] bg-[#0B0E17] p-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[13px] font-semibold text-white">Category Stacker</h2>
            <p className="text-[10.5px] text-white/48">
              Turn categories on/off and swap live models
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenHardwareModal}
            className="inline-flex items-center gap-1 rounded-xl border border-white/12 bg-white/[0.05] px-2.5 py-1.5 text-[11px] font-medium text-white/85 hover:bg-white/12"
          >
            <Plus size={11} />
            Model
          </button>
        </div>

        <div className="max-h-[calc(100svh-180px)] space-y-3 overflow-y-auto pr-0.5">
          {CATEGORY_GROUPS.map((grp) => {
            const items = categories.filter((c) => c.group === grp.id);
            if (items.length === 0) return null;
            const activeInGroup = items.filter((c) => tracker.config.router[c.id]?.enabled).length;
            const isCollapsed = Boolean(collapsedGroups[grp.id]) && activeInGroup === 0;
            return (
              <div key={grp.id} className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => toggleGroupCollapsed(grp.id)}
                  className="flex w-full items-center justify-between rounded-lg px-1 py-0.5 text-[10px] font-semibold tracking-wider text-white/45 uppercase transition hover:bg-white/[0.04] hover:text-white/75"
                >
                  <span className="inline-flex items-center gap-1">
                    {isCollapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />}
                    {grp.title}
                  </span>
                  <span className="font-mono text-[9px] text-white/35">
                    {activeInGroup > 0 ? `${activeInGroup} on · ` : ""}
                    {items.length}
                  </span>
                </button>
                {!isCollapsed &&
                  items.map((cat) => {
                  const slot = tracker.config.router[cat.id];
                  const enabled = Boolean(slot?.enabled);
                  const savedDefaultId = tracker.defaults.categoryDefaults[cat.id] ?? cat.defaultModelId;
                  const modelId = slot?.primaryEngineId ?? savedDefaultId ?? "";
                  const isSoloed = enabled && enabledCategories.length === 1;
                  const isDefaultModel = modelId === savedDefaultId;
                  const options = getModelsForCategory(cat.id, tracker.engines);
                  const status = tracker.summary.routingStatus[cat.id];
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
                  const isSim = status?.state === "simulated";
                  const isOnDemand = status?.state === "on-demand";
                  const runtimeLabel =
                    status?.runtimeTag || getModelRuntimeTag(modelId, tracker.engines);

                  return (
                    <div
                      key={cat.id}
                      className={`rounded-xl border p-2.5 transition ${
                        enabled
                          ? "border-white/16 bg-white/[0.05]"
                          : "border-white/[0.05] bg-white/[0.015] opacity-70 hover:opacity-100"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => tracker.toggleSessionCategory(cat.id, !enabled)}
                          className="flex min-w-0 items-center gap-2 text-left"
                        >
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full transition ${
                              !enabled
                                ? "bg-white/20"
                                : isBusy
                                  ? "animate-pulse bg-sky-300"
                                  : isErrorFault
                                    ? "bg-rose-400"
                                    : isNotLive
                                      ? "bg-amber-400"
                                      : isSim
                                        ? "bg-amber-400"
                                        : isOnDemand
                                          ? "bg-indigo-300"
                                          : "bg-emerald-400"
                            }`}
                          />
                          <span className="truncate text-[12px] font-medium text-white">
                            {cat.shortName}
                          </span>
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => tracker.soloSessionCategory(cat.id)}
                            title={`Run ONLY ${cat.name} (turns all others OFF)`}
                            className={`rounded-lg border px-1.5 py-0.5 text-[10px] font-medium transition ${
                              isSoloed
                                ? "border-white/80 bg-white font-semibold text-[#07090F]"
                                : "border-white/10 bg-white/[0.03] text-white/55 hover:border-white/25 hover:text-white"
                            }`}
                          >
                            Solo
                          </button>
                          <button
                            type="button"
                            onClick={() => tracker.toggleSessionCategory(cat.id, !enabled)}
                            className={`rounded-lg border px-2 py-0.5 text-[10px] font-semibold transition ${
                              enabled
                                ? "border-emerald-400/40 bg-emerald-500/18 text-emerald-200"
                                : "border-white/10 bg-white/[0.04] text-white/45 hover:text-white"
                            }`}
                          >
                            {enabled ? "ON" : "OFF"}
                          </button>
                        </div>
                      </div>

                      {enabled && (
                        <div className="mt-2 space-y-1.5">
                          <div className="flex items-center justify-between gap-1.5">
                            <select
                              aria-label={`${cat.name} model`}
                              value={modelId}
                              onChange={(e) => tracker.switchSessionModel(cat.id, e.target.value)}
                              className="min-w-0 flex-1 rounded-lg border border-white/12 bg-black/45 px-2 py-1 text-[11px] text-white outline-none focus:border-emerald-400/50"
                            >
                              {options.map((opt) => (
                                <option key={opt.id} value={opt.id} className="bg-[#0B0E17] text-white">
                                  {opt.id === savedDefaultId ? "★ " : ""}
                                  {getHumanEngineNameById(opt.id, tracker.engines)}
                                  {!opt.available ? " (not live)" : ""}
                                </option>
                              ))}
                            </select>

                            <button
                              type="button"
                              title={`Tune serving parameters for ${cat.name}`}
                              onClick={() => {
                                setTuneCategory(cat.id);
                                setTuneOpen(true);
                              }}
                              className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 text-[10px] font-medium text-white/80 transition hover:bg-white/12 hover:text-white"
                            >
                              <SlidersHorizontal size={10} />
                              Tune
                            </button>

                            {!isDefaultModel && (
                              <button
                                type="button"
                                title={`Set as ${cat.name} Default`}
                                onClick={() => tracker.saveSessionAsCategoryDefault(cat.id)}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-white px-2 py-1 text-[10px] font-semibold text-[#07090F] transition hover:bg-emerald-300"
                              >
                                <Star size={10} className="fill-current" />
                                Default
                              </button>
                            )}
                          </div>

                          <div className="flex items-center justify-between gap-2 font-mono text-[9.5px] text-white/50">
                            <span className="inline-flex items-center gap-1.5 truncate">
                              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-white/65">
                                {runtimeLabel}
                              </span>
                              {isBusy ? (
                                <span className="inline-flex items-center gap-1 text-sky-300">
                                  <Loader2 size={9} className="animate-spin" />
                                  {status?.state === "switching" ? "Switching…" : "Loading…"}
                                </span>
                              ) : isErrorFault ? (
                                <span className="text-rose-300" title={unavailPres?.headline}>
                                  {status?.state === "fallback" ? "Fallback" : unavailPres?.pillBadge ?? "Error"}
                                </span>
                              ) : isNotLive && unavailPres ? (
                                <span
                                  className="text-amber-200"
                                  title={`Not live (not a bug): ${unavailPres.headline}${unavailPres.hint ? ` · ${unavailPres.hint}` : ""}`}
                                >
                                  {unavailPres.pillBadge}
                                </span>
                              ) : isOnDemand ? (
                                <span className="text-indigo-200">
                                  {status?.reason ?? "Ready · On demand"}
                                </span>
                              ) : isSim ? (
                                <span className="text-amber-200">Simulated</span>
                              ) : status?.latencyMs != null && status.latencyMs > 0 ? (
                                <span>{Math.round(status.latencyMs)}ms</span>
                              ) : null}
                            </span>

                            {isDefaultModel && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 text-amber-300/80">
                                <Star size={9} className="fill-current" /> Default
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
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
