"use client";

import { useEffect, useRef, useState } from "react";
import {
  Check,
  Columns2,
  Film,
  Layers,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Star,
  Trophy,
  Upload,
  Video,
} from "lucide-react";
import {
  getCategories,
  getCategory,
  getCategoryDimensions,
  getModelDimensionSupport,
  getModelsForCategory,
} from "../core/registry";
import {
  buildServingPresetPatch,
  DEFAULT_ACTION_SHAPERS,
  ZOOM_CURVE_PRESETS,
  type ServingQualityPreset,
  type ZoomCurvePresetId,
} from "../core/serving-controls";
import type { AbcSlotId, CategoryId } from "../protocol";
import { getHumanEngineNameById } from "./human-labels";
import { BlackmagicConnectCard } from "./BlackmagicConnectCard";
import { ModelTransitionOverlay } from "./ModelTransitionOverlay";
import { useSpatialTracker } from "./provider";
import { SpatialOverlayCanvas } from "./SpatialOverlayCanvas";

export interface CompareViewProps {
  initialKind?: "solo" | "stacked";
  initialTargetId?: string;
}

const SLOTS: readonly AbcSlotId[] = ["A", "B", "C"];

/**
 * Calm Solo + Stacked A/B/C Method Comparison Lab:
 * - Supports Solo Category A/B/C (all 12 built-ins + custom categories, strictly isolated)
 * - Supports Stacked Situation A/B/C (saved stacks + live Custom Sandbox Stack) with editable per-category contenders
 * - Promotes real-pixel clips (`Rec 6s Real Clip` & `Upload Video`) alongside synthetic Demo Clips
 * - Displays honest Latency, FPS, Jitter, Starvation % / Verified % + 1-click `Set as Default ★`
 */
export function CompareView({
  initialKind = "solo",
  initialTargetId = "hands",
}: CompareViewProps) {
  const tracker = useSpatialTracker();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [kind, setKind] = useState<"solo" | "stacked">(initialKind);
  const [targetId, setTargetId] = useState<string>(initialTargetId);
  const [selectedDimensionId, setSelectedDimensionId] = useState<string | null>(null);
  const [promotedSlot, setPromotedSlot] = useState<AbcSlotId | null>(null);
  const [savingSandboxSlot, setSavingSandboxSlot] = useState<AbcSlotId | null>(null);
  const [newStackName, setNewStackName] = useState("");
  const [slotServingPreset, setSlotServingPreset] = useState<
    Record<AbcSlotId, ServingQualityPreset | "default">
  >({ A: "default", B: "default", C: "default" });

  const categories = getCategories();
  const stacks = tracker.defaults.stacks;
  const hasSandboxDraft = Boolean(
    (tracker.session.sandboxDraft && tracker.session.sandboxDraft.categories.length > 0) ||
      targetId === "__sandbox__",
  );

  const handleKindChange = (nextKind: "solo" | "stacked") => {
    const nextTarget =
      nextKind === "solo" ? (categories[0]?.id ?? "hands") : (stacks[0]?.id ?? "sky-navigation");
    setKind(nextKind);
    setTargetId(nextTarget);
    setSelectedDimensionId(null);
    setSavingSandboxSlot(null);
    setSlotServingPreset({ A: "default", B: "default", C: "default" });
    tracker.selectDynamicCompareSuite(nextKind, nextTarget);
  };

  const handleTargetChange = (nextTarget: string) => {
    setTargetId(nextTarget);
    setSelectedDimensionId(null);
    setSavingSandboxSlot(null);
    setSlotServingPreset({ A: "default", B: "default", C: "default" });
    tracker.selectDynamicCompareSuite(kind, nextTarget);
  };

  const soloDimensions = kind === "solo" ? getCategoryDimensions(targetId as CategoryId) : [];
  const activeDimension =
    kind === "solo"
      ? (soloDimensions.find((d) => d.id === selectedDimensionId) ?? soloDimensions[0] ?? null)
      : null;

  const setAutoRequestedSignalsFn = tracker.setAutoRequestedSignals;
  const activeDimSignalsKey = (activeDimension?.requestedSignals ?? []).join(",");
  useEffect(() => {
    const sigs = activeDimSignalsKey ? activeDimSignalsKey.split(",") : [];
    setAutoRequestedSignalsFn("compare-view", sigs);
    return () => setAutoRequestedSignalsFn("compare-view", []);
  }, [activeDimSignalsKey, setAutoRequestedSignalsFn]);

  const getSlotModelId = (slot: AbcSlotId, catId: CategoryId): string => {
    const method = tracker.abcMethods[slot];
    if (!method) return "";
    const fromMap = method.engines?.[catId];
    if (fromMap) return fromMap;
    if (catId === "hands") return method.handEngineId;
    if (catId === "pose") return method.poseEngineId;
    if (catId === "geometry") return method.geometryEngineId;
    return "";
  };

  const getStackCategoriesForCompare = (): CategoryId[] => {
    if (targetId === "__sandbox__") {
      const fromSlot = Object.keys(tracker.abcMethods.A?.engines ?? {});
      if (fromSlot.length > 0) return fromSlot;
      return tracker.session.sandboxDraft?.categories ?? ["hands"];
    }
    const stack = stacks.find((s) => s.id === targetId);
    if (stack && stack.categories.length > 0) return stack.categories;
    return Object.keys(tracker.abcMethods.A?.engines ?? {});
  };

  const promoteSlotToDefault = (slot: AbcSlotId) => {
    const method = tracker.abcMethods[slot];
    if (!method) return;
    if (kind === "solo") {
      const catId = targetId as CategoryId;
      const modelId = getSlotModelId(slot, catId);
      if (modelId) {
        tracker.setCategoryDefault(catId, modelId);
        const tunedParams = method.modelParams?.[modelId];
        if (tunedParams && Object.keys(tunedParams).length > 0) {
          tracker.setDefaultModelParams(modelId, tunedParams);
        }
        if (method.actionShapers) {
          tracker.setDefaultStackActionShapers(
            tracker.activeConsumerStack.id,
            method.actionShapers,
          );
        }
        setPromotedSlot(slot);
        window.setTimeout(() => setPromotedSlot(null), 2000);
      }
    } else if (targetId === "__sandbox__") {
      setSavingSandboxSlot(slot);
      setNewStackName(`Sandbox Stack (${slot})`);
    } else {
      const stack = stacks.find((s) => s.id === targetId);
      if (stack) {
        const engineEntries = Object.entries(method.engines ?? {});
        if (engineEntries.length > 0) {
          for (const [catId, modelId] of engineEntries) {
            if (modelId) tracker.pinStackModel(stack.id, catId, modelId);
          }
        } else {
          if (method.handEngineId) tracker.pinStackModel(stack.id, "hands", method.handEngineId);
        }
        if (method.modelParams) {
          for (const [mid, patch] of Object.entries(method.modelParams)) {
            if (patch && Object.keys(patch).length > 0) {
              tracker.setDefaultStackModelParamOverride(stack.id, mid, patch);
            }
          }
        }
        if (method.actionShapers) {
          tracker.setDefaultStackActionShapers(stack.id, method.actionShapers);
        }
        setPromotedSlot(slot);
        window.setTimeout(() => setPromotedSlot(null), 2000);
      }
    }
  };

  const activeCategory = kind === "solo" ? getCategory(targetId as CategoryId) : null;
  const soloOptions = activeCategory
    ? getModelsForCategory(activeCategory.id, tracker.engines)
    : [];
  const stackedCategories = kind === "stacked" ? getStackCategoriesForCompare() : [];

  return (
    <div className="space-y-4">
      {/* TOP BAR: Solo | Stacked + Target Selector + Split/Ghost + Run Auto-Test */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-white/[0.08] bg-[#0B0E17] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-xl border border-white/[0.08] bg-[#07090F] p-0.5 text-[11.5px]">
            <button
              type="button"
              onClick={() => handleKindChange("solo")}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition ${
                kind === "solo"
                  ? "bg-white text-[#07090F]"
                  : "text-white/60 hover:text-white"
              }`}
            >
              <Sparkles size={11} />
              Solo Category
            </button>
            <button
              type="button"
              onClick={() => handleKindChange("stacked")}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition ${
                kind === "stacked"
                  ? "bg-white text-[#07090F]"
                  : "text-white/60 hover:text-white"
              }`}
            >
              <Layers size={11} />
              Stacked Situation
            </button>
          </div>

          <select
            aria-label="Compare target"
            value={targetId}
            onChange={(e) => handleTargetChange(e.target.value)}
            className="rounded-xl border border-white/14 bg-black/45 px-3 py-1.5 text-[12px] font-medium text-white outline-none focus:border-emerald-400/50"
          >
            {kind === "solo" ? (
              categories.map((c) => (
                <option key={c.id} value={c.id} className="bg-[#0B0E17] text-white">
                  {c.name}
                </option>
              ))
            ) : (
              <>
                {hasSandboxDraft && (
                  <option value="__sandbox__" className="bg-[#0B0E17] text-white">
                    Current Sandbox Stack
                  </option>
                )}
                {stacks.map((s) => (
                  <option key={s.id} value={s.id} className="bg-[#0B0E17] text-white">
                    {s.name}
                  </option>
                ))}
              </>
            )}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => tracker.setSplitWipeEnabled(!tracker.splitWipeEnabled)}
            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
              tracker.splitWipeEnabled
                ? "border-sky-400/45 bg-sky-500/18 text-sky-100"
                : "border-white/12 bg-white/[0.04] text-white/75 hover:text-white"
            }`}
          >
            <Columns2 size={12} />
            Split-Wipe A|B
          </button>

          <button
            type="button"
            onClick={() => tracker.setGhostCompareEnabled(!tracker.ghostCompareEnabled)}
            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
              tracker.ghostCompareEnabled
                ? "border-violet-400/45 bg-violet-500/18 text-violet-100"
                : "border-white/12 bg-white/[0.04] text-white/75 hover:text-white"
            }`}
          >
            Overlay A+B
          </button>

          {tracker.abcBenchmarkRunning ? (
            <button
              type="button"
              onClick={() => tracker.cancelAbcBenchmark()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 text-[11.5px] font-semibold text-rose-200 hover:bg-rose-500/25"
            >
              <Square size={11} />
              Stop (
              {tracker.abcBenchmarkPhase === "warming"
                ? `Warming ${tracker.abcBenchmarkStage ?? "…"}`
                : `Measuring ${tracker.abcBenchmarkStage ?? "…"}`}
              )
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void tracker.runAbcBenchmark()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-400 px-3.5 py-1.5 text-[11.5px] font-semibold text-[#05080D] transition hover:bg-emerald-300"
            >
              <Play size={11} />
              Run A → B → C
            </button>
          )}
        </div>
      </div>

      {/* DIMENSION-AWARE COMPARE PILL STRIP (Solo mode with >1 dimension) */}
      {kind === "solo" && soloDimensions.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/[0.08] bg-[#0B0E17] px-3.5 py-2">
          <span className="mr-1 text-[10.5px] font-semibold text-white/50">Compare Dimension:</span>
          {soloDimensions.map((dim) => {
            const active = activeDimension?.id === dim.id;
            return (
              <button
                key={dim.id}
                type="button"
                title={dim.tagline}
                onClick={() => {
                  setSelectedDimensionId(dim.id);
                  tracker.selectDynamicCompareSuite("solo", targetId, dim.id);
                }}
                className={`rounded-xl border px-2.5 py-1 text-[11px] font-medium transition ${
                  active
                    ? "border-white/25 bg-white text-[#07090F]"
                    : "border-white/[0.09] bg-white/[0.03] text-white/75 hover:border-white/20 hover:text-white"
                }`}
              >
                {dim.shortLabel}
              </button>
            );
          })}
        </div>
      )}

      {/* REPLAY DECK + LIVE PREVIEW */}
      <div className="overflow-hidden rounded-2xl border border-white/[0.10] bg-[#070910]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0C0F18] px-3.5 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={tracker.capturingVideoClip}
              onClick={() => void tracker.captureWebcamVideoClip(6000)}
              className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 font-semibold text-[#07090F] transition hover:bg-emerald-300 disabled:opacity-50"
            >
              {tracker.capturingVideoClip ? (
                <Loader2 size={11} className="animate-spin" />
              ) : (
                <Video size={11} />
              )}
              {tracker.capturingVideoClip ? "Recording 6s…" : "Rec 6s Real Clip"}
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="video/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void tracker.loadUploadedVideoFile(file);
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.05] px-2.5 py-1 font-medium text-white/85 hover:bg-white/10"
            >
              <Upload size={11} />
              Upload Video
            </button>

            <button
              type="button"
              onClick={() =>
                void tracker.selectRecordedScenario(
                  activeCategory?.recommendedClip ?? "viewport-navigation",
                )
              }
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1 font-medium text-white/70 hover:bg-white/10 hover:text-white"
            >
              <Film size={11} />
              Demo Clip
            </button>

            {tracker.config.sourceKind === "recorded-video" && (
              <span className="rounded-md border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">
                {tracker.recordedScenario === "captured" || tracker.recordedScenario === "uploaded"
                  ? "Real Pixels"
                  : "Simulated Demo"}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {tracker.config.sourceKind === "recorded-video" && (
              <>
                <button
                  type="button"
                  onClick={() => tracker.setPlaybackPlaying(!tracker.playbackPlaying)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.05] px-2 py-1 text-white/85 hover:bg-white/10"
                >
                  {tracker.playbackPlaying ? <Pause size={11} /> : <Play size={11} />}
                  {tracker.playbackPlaying ? "Pause" : "Play"}
                </button>
                <span className="font-mono text-[10px] text-white/55">
                  {tracker.playbackTimeSec.toFixed(1)}s / {tracker.playbackDurationSec.toFixed(1)}s
                </span>
              </>
            )}
            <button
              type="button"
              onClick={() => tracker.resetAbcMetrics()}
              title="Reset benchmark metrics"
              className="grid h-6 w-6 place-items-center rounded-lg border border-white/12 bg-white/[0.05] text-white/70 hover:text-white"
            >
              <RotateCcw size={11} />
            </button>
          </div>
        </div>

        <div className="relative h-[clamp(260px,38svh,420px)] w-full bg-[#05070D]">
          <SpatialOverlayCanvas
            channel={tracker.channel}
            videoStream={tracker.videoStream}
            mjpegUrl={tracker.mjpegUrl}
            onMjpegError={tracker.refreshBlackmagicStream}
            previewSource={tracker.previewSource}
            layers={tracker.config.layers}
            mirrorX={tracker.config.calibration.mirrorX}
            splitWipeEnabled={tracker.splitWipeEnabled}
            splitWipeX={tracker.splitWipeX}
            onChangeSplitWipeX={tracker.setSplitWipeX}
            className="h-full w-full"
          />
          <ModelTransitionOverlay />
          {tracker.running &&
            tracker.config.sourceKind === "blackmagic" &&
            !tracker.blackmagicLive && <BlackmagicConnectCard variant="stage" />}
        </div>
      </div>

      {/* 3 CALM A / B / C CONTENDER CARDS */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {SLOTS.map((slot) => {
          const method = tracker.abcMethods[slot];
          const metrics = tracker.abcMetrics[slot];
          const isActive = tracker.activeMethodId === slot;
          const isWinner = tracker.abcWinner?.winnerId === slot;
          const isRunningSlot = tracker.abcBenchmarkRunning && tracker.abcBenchmarkStage === slot;
          const soloModelId = kind === "solo" ? getSlotModelId(slot, targetId as CategoryId) : "";

          return (
            <div
              key={slot}
              onClick={() => tracker.selectMethod(slot)}
              className={`cursor-pointer rounded-2xl border p-4 transition ${
                isActive
                  ? "border-white/30 bg-white/[0.07] shadow-[0_12px_36px_rgba(0,0,0,0.35)]"
                  : "border-white/[0.08] bg-[#0B0E17] hover:border-white/18"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`grid h-6 w-6 place-items-center rounded-lg font-mono text-[11px] font-bold ${
                      isActive
                        ? "bg-white text-[#07090F]"
                        : "bg-white/[0.08] text-white/75"
                    }`}
                  >
                    {slot}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-[12.5px] font-semibold text-white">
                      {method?.name ?? `Slot ${slot}`}
                    </div>
                    <div className="truncate text-[10px] text-white/48">
                      {method?.tagline || "Click to preview live"}
                    </div>
                  </div>
                </div>

                {kind === "solo" && activeDimension && soloModelId && (() => {
                  const sup = getModelDimensionSupport(soloModelId, activeDimension.id, tracker.engines);
                  return (
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                        sup === "native"
                          ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200"
                          : sup === "derived"
                            ? "border-amber-400/35 bg-amber-500/15 text-amber-200"
                            : "border-rose-400/35 bg-rose-500/15 text-rose-200"
                      }`}
                    >
                      {sup === "native" ? "Native ✓" : sup === "derived" ? "Proxy ~" : "N/A ✕"}
                    </span>
                  );
                })()}

                {isWinner && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                    <Trophy size={10} /> Winner
                  </span>
                )}
                {isRunningSlot && (
                  <Loader2 size={14} className="shrink-0 animate-spin text-sky-300" />
                )}
              </div>

              {/* Direct Model Picker in Solo Mode */}
              {kind === "solo" && soloOptions.length > 0 && (
                <div
                  className="mt-3"
                  onClick={(e) => e.stopPropagation()}
                >
                  <select
                    aria-label={`Contender ${slot} model`}
                    value={soloModelId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      tracker.updateMethod(slot, {
                        name: getHumanEngineNameById(nextId, tracker.engines),
                        ...(targetId === "hands" ? { handEngineId: nextId } : {}),
                        ...(targetId === "pose" ? { poseEngineId: nextId } : {}),
                        ...(targetId === "geometry" ? { geometryEngineId: nextId } : {}),
                        engines: {
                          [targetId]: nextId,
                        },
                      });
                      if (isActive) tracker.selectMethod(slot);
                    }}
                    className="w-full rounded-xl border border-white/12 bg-black/45 px-2.5 py-1.5 text-[11px] text-white outline-none focus:border-emerald-400/50"
                  >
                    {soloOptions.map((opt) => (
                      <option key={opt.id} value={opt.id} className="bg-[#0B0E17] text-white">
                        {getHumanEngineNameById(opt.id, tracker.engines)}
                        {!opt.available ? " (offline)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Editable Per-Category Model Pickers in Stacked Mode */}
              {kind === "stacked" && stackedCategories.length > 0 && (
                <div
                  className="mt-3 space-y-1.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  {stackedCategories.map((catId) => {
                    const cat = getCategory(catId);
                    const opts = getModelsForCategory(catId, tracker.engines);
                    const val = getSlotModelId(slot, catId);
                    return (
                      <div key={catId} className="flex items-center justify-between gap-2">
                        <span className="w-20 shrink-0 truncate text-[10.5px] font-medium text-white/55">
                          {cat?.shortName ?? catId}
                        </span>
                        <select
                          aria-label={`Contender ${slot} ${cat?.name ?? catId} model`}
                          value={val}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            tracker.updateMethod(slot, {
                              ...(catId === "hands" ? { handEngineId: nextId } : {}),
                              ...(catId === "pose" ? { poseEngineId: nextId } : {}),
                              ...(catId === "geometry" ? { geometryEngineId: nextId } : {}),
                              engines: {
                                ...(method?.engines ?? {}),
                                [catId]: nextId,
                              },
                            });
                            if (isActive) tracker.selectMethod(slot);
                          }}
                          className="min-w-0 flex-1 rounded-lg border border-white/12 bg-black/45 px-2 py-1 text-[10.5px] text-white outline-none focus:border-emerald-400/50"
                        >
                          {opts.map((opt) => (
                            <option key={opt.id} value={opt.id} className="bg-[#0B0E17] text-white">
                              {getHumanEngineNameById(opt.id, tracker.engines)}
                              {!opt.available ? " (offline)" : ""}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Compact Serving Preset & Zoom Curve A/B/C Variant Selector */}
              <div
                className="mt-2 flex flex-wrap items-center gap-1.5"
                onClick={(e) => e.stopPropagation()}
              >
                <select
                  aria-label={`Contender ${slot} serving preset`}
                  value={slotServingPreset[slot]}
                  onChange={(e) => {
                    const preset = e.target.value as ServingQualityPreset | "default";
                    setSlotServingPreset((prev) => ({ ...prev, [slot]: preset }));
                    if (preset === "default") {
                      tracker.updateMethod(slot, { modelParams: undefined });
                    } else {
                      const cats: CategoryId[] =
                        kind === "solo" ? [targetId as CategoryId] : stackedCategories;
                      const nextParams: Record<string, Record<string, unknown>> = {};
                      for (const catId of cats) {
                        const mid = getSlotModelId(slot, catId);
                        if (!mid) continue;
                        const patch = buildServingPresetPatch(catId, mid, preset);
                        if (Object.keys(patch).length > 0) nextParams[mid] = patch;
                      }
                      tracker.updateMethod(slot, { modelParams: nextParams });
                    }
                    if (isActive) tracker.selectMethod(slot);
                  }}
                  className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/40 px-2 py-1 text-[10px] text-white/80 outline-none focus:border-emerald-400/50"
                >
                  <option value="default" className="bg-[#0B0E17] text-white">
                    Serving: Default
                  </option>
                  <option value="speed" className="bg-[#0B0E17] text-white">
                    Serving: Speed
                  </option>
                  <option value="balanced" className="bg-[#0B0E17] text-white">
                    Serving: Balanced
                  </option>
                  <option value="precision" className="bg-[#0B0E17] text-white">
                    Serving: Precision
                  </option>
                </select>

                {((kind === "solo" && targetId === "hands") ||
                  (kind === "stacked" && stackedCategories.includes("hands"))) && (
                  <select
                    aria-label={`Contender ${slot} zoom curve`}
                    value={method?.actionShapers?.zoom?.presetId ?? "sky-telescope"}
                    onChange={(e) => {
                      const zPreset = e.target.value as Exclude<ZoomCurvePresetId, "custom">;
                      tracker.updateMethod(slot, {
                        actionShapers: {
                          ...DEFAULT_ACTION_SHAPERS,
                          ...(method?.actionShapers ?? {}),
                          zoom: { ...ZOOM_CURVE_PRESETS[zPreset] },
                        },
                      });
                      if (isActive) tracker.selectMethod(slot);
                    }}
                    className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/40 px-2 py-1 text-[10px] text-emerald-200/90 outline-none focus:border-emerald-400/50"
                  >
                    <option value="fine" className="bg-[#0B0E17] text-white">
                      Zoom: Fine 3·8·20×
                    </option>
                    <option value="sky-telescope" className="bg-[#0B0E17] text-white">
                      Zoom: Wide 10·30·100×
                    </option>
                    <option value="deep-space" className="bg-[#0B0E17] text-white">
                      Zoom: Ultra 20·80·300×
                    </option>
                  </select>
                )}
              </div>

              {/* Inline Name Prompt when Promoting a Winning Sandbox Stack */}
              {savingSandboxSlot === slot && (
                <form
                  onClick={(e) => e.stopPropagation()}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = newStackName.trim();
                    if (!trimmed) return;
                    tracker.selectMethod(slot);
                    const created = tracker.saveSessionToStack(undefined, trimmed);
                    setSavingSandboxSlot(null);
                    setTargetId(created.id);
                    setPromotedSlot(slot);
                    window.setTimeout(() => setPromotedSlot(null), 2000);
                  }}
                  className="mt-2.5 flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    autoFocus
                    value={newStackName}
                    onChange={(e) => setNewStackName(e.target.value)}
                    placeholder="Stack name…"
                    className="min-w-0 flex-1 rounded-lg border border-white/20 bg-black/50 px-2 py-1 text-[11px] text-white outline-none focus:border-emerald-400/60"
                  />
                  <button
                    type="submit"
                    className="rounded-lg bg-emerald-400 px-2.5 py-1 text-[10.5px] font-semibold text-[#05080D] hover:bg-emerald-300"
                  >
                    Save
                  </button>
                </form>
              )}

              {/* Honest Metrics Grid */}
              <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl border border-white/[0.06] bg-black/30 p-2.5 text-center font-mono">
                <div>
                  <div className="text-[12px] font-semibold text-white">
                    {metrics?.frames ? `${metrics.avgFps}` : "—"}
                  </div>
                  <div className="text-[9px] text-white/45">FPS</div>
                </div>
                <div>
                  <div className="text-[12px] font-semibold text-white">
                    {metrics?.frames ? `${metrics.avgLatencyMs}ms` : "—"}
                  </div>
                  <div className="text-[9px] text-white/45">Latency</div>
                </div>
                <div>
                  <div className="text-[12px] font-semibold text-white">
                    {metrics?.frames ? `${metrics.pointerJitterPx}px` : "—"}
                  </div>
                  <div className="text-[9px] text-white/45">Jitter</div>
                </div>
              </div>

              {metrics?.domainMetrics && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-white/55">
                  <span>
                    Verified{" "}
                    {typeof metrics.domainMetrics.verifiedFramePct === "number"
                      ? `${metrics.domainMetrics.verifiedFramePct}%`
                      : `${metrics.detectionRatePct}%`}
                  </span>
                  {typeof metrics.domainMetrics.fastLaneStarvationPct === "number" && (
                    <span
                      className={
                        metrics.domainMetrics.fastLaneStarvationPct > 15
                          ? "text-rose-300"
                          : "text-white/50"
                      }
                    >
                      Starvation {metrics.domainMetrics.fastLaneStarvationPct}%
                    </span>
                  )}
                </div>
              )}

              <div className="mt-3 flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] text-white/40">
                  {metrics?.frames ? `${metrics.frames} frames` : "Not sampled yet"}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    promoteSlotToDefault(slot);
                  }}
                  className={`inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-semibold transition ${
                    promotedSlot === slot
                      ? "bg-emerald-400 text-[#05080D]"
                      : "border border-white/14 bg-white/[0.06] text-white hover:bg-white hover:text-[#07090F]"
                  }`}
                >
                  {promotedSlot === slot ? (
                    <>
                      <Check size={11} /> Default Set
                    </>
                  ) : (
                    <>
                      <Star size={11} /> Set Default
                    </>
                  )}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {tracker.abcWinner && (
        <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/[0.08] px-4 py-2.5 text-[11.5px] text-emerald-100">
          <strong className="font-semibold">Winner ({tracker.abcWinner.winnerId}):</strong>{" "}
          {tracker.abcWinner.reason}
        </div>
      )}
    </div>
  );
}
