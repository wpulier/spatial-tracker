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
import { getModelLoadingPhase } from "../runtime/model-loading-presenter";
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

  // Track active contender card loading elapsed time cleanly
  const activeContenderCats: CategoryId[] =
    kind === "solo" ? [targetId as CategoryId] : stackedCategories;
  const activeContenderBusyCat =
    tracker.running
      ? (activeContenderCats.find((cId) => {
          const st = tracker.summary.routingStatus[cId]?.state;
          return st === "warming" || st === "switching";
        }) ?? null)
      : null;
  const isActiveContenderWarming =
    Boolean(activeContenderBusyCat) ||
    (tracker.abcBenchmarkRunning && tracker.abcBenchmarkPhase === "warming");
  const activeBusyStatus = activeContenderBusyCat
    ? tracker.summary.routingStatus[activeContenderBusyCat]
    : undefined;
  const activeBusyKey = isActiveContenderWarming
    ? `${tracker.activeMethodId}:${activeContenderBusyCat ?? "bench"}:${activeBusyStatus?.requestedModelId ?? ""}:${activeBusyStatus?.epoch ?? 0}`
    : "";
  const [activeLoadElapsedMs, setActiveLoadElapsedMs] = useState(0);

  useEffect(() => {
    if (!isActiveContenderWarming) {
      const clearT = window.setTimeout(() => setActiveLoadElapsedMs(0), 0);
      return () => window.clearTimeout(clearT);
    }
    const resetT = window.setTimeout(() => setActiveLoadElapsedMs(0), 0);
    const tickId = window.setInterval(() => {
      setActiveLoadElapsedMs((prev) => prev + 150);
    }, 150);
    return () => {
      window.clearTimeout(resetT);
      window.clearInterval(tickId);
    };
  }, [isActiveContenderWarming, activeBusyKey]);

  const activeBusyModelId =
    activeBusyStatus?.requestedModelId ??
    (activeContenderBusyCat
      ? getSlotModelId(tracker.activeMethodId, activeContenderBusyCat)
      : "");
  const activeBusyPhase = isActiveContenderWarming
    ? getModelLoadingPhase({
        modelId: activeBusyModelId,
        status: activeBusyStatus,
        descriptor: tracker.engines.find((e) => e.id === activeBusyModelId),
        elapsedMs: activeLoadElapsedMs,
      })
    : null;

  return (
    <div className="space-y-3">
      {/* TOP BAR: Solo | Stacked + Target Selector + Split/Ghost + Run Auto-Test */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[#333333] bg-[#242424] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-[4px] border border-[#333333] bg-[#1c1c1c] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => handleKindChange("solo")}
              className={`inline-flex items-center gap-1 rounded-[3px] px-2.5 py-1 font-medium transition ${
                kind === "solo"
                  ? "bg-[#333333] text-[#e8e8e8]"
                  : "text-[#888888] hover:text-[#e8e8e8]"
              }`}
            >
              <Sparkles size={10} />
              Solo Category
            </button>
            <button
              type="button"
              onClick={() => handleKindChange("stacked")}
              className={`inline-flex items-center gap-1 rounded-[3px] px-2.5 py-1 font-medium transition ${
                kind === "stacked"
                  ? "bg-[#333333] text-[#e8e8e8]"
                  : "text-[#888888] hover:text-[#e8e8e8]"
              }`}
            >
              <Layers size={10} />
              Stacked Situation
            </button>
          </div>

          <select
            aria-label="Compare target"
            value={targetId}
            onChange={(e) => handleTargetChange(e.target.value)}
            className="h-7 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2.5 text-[11.5px] font-medium text-[#e8e8e8] outline-none hover:border-[#555555] focus:border-[#ff7a2c]"
          >
            {kind === "solo" ? (
              categories.map((c) => (
                <option key={c.id} value={c.id} className="bg-[#242424] text-[#e8e8e8]">
                  {c.name}
                </option>
              ))
            ) : (
              <>
                {hasSandboxDraft && (
                  <option value="__sandbox__" className="bg-[#242424] text-[#e8e8e8]">
                    Current Sandbox Stack
                  </option>
                )}
                {stacks.map((s) => (
                  <option key={s.id} value={s.id} className="bg-[#242424] text-[#e8e8e8]">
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
            className={`inline-flex h-7 items-center gap-1 rounded-[4px] border px-2.5 text-[11px] font-medium transition ${
              tracker.splitWipeEnabled
                ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:border-[#555555] hover:text-[#e8e8e8]"
            }`}
          >
            <Columns2 size={11} />
            Split-Wipe A|B
          </button>

          <button
            type="button"
            onClick={() => tracker.setGhostCompareEnabled(!tracker.ghostCompareEnabled)}
            className={`inline-flex h-7 items-center gap-1 rounded-[4px] border px-2.5 text-[11px] font-medium transition ${
              tracker.ghostCompareEnabled
                ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:border-[#555555] hover:text-[#e8e8e8]"
            }`}
          >
            Overlay A+B
          </button>

          {tracker.abcBenchmarkRunning ? (
            <button
              type="button"
              onClick={() => tracker.cancelAbcBenchmark()}
              className="inline-flex h-7 items-center gap-1.5 rounded-[4px] border border-rose-400/40 bg-rose-500/15 px-3 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
            >
              <Square size={10} />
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
              className="inline-flex h-7 items-center gap-1.5 rounded-[4px] bg-[#ff7a2c] px-3 text-[11px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
            >
              <Play size={10} fill="currentColor" />
              Run A → B → C
            </button>
          )}
        </div>
      </div>

      {/* DIMENSION-AWARE COMPARE PILL STRIP (Solo mode with >1 dimension) */}
      {kind === "solo" && soloDimensions.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-[6px] border border-[#333333] bg-[#242424] px-3 py-1.5">
          <span className="mr-1 font-mono text-[10px] text-[#777777]">Dimension</span>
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
                className={`rounded-[4px] border px-2 py-0.5 text-[11px] font-medium transition ${
                  active
                    ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                    : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:border-[#555555] hover:text-[#e8e8e8]"
                }`}
              >
                {dim.shortLabel}
              </button>
            );
          })}
        </div>
      )}

      {/* REPLAY DECK + HORIZONTAL LIVE PREVIEW */}
      <div className="overflow-hidden rounded-[6px] border border-[#333333] bg-[#1d1d1d]">
        <div className="relative h-[clamp(260px,42svh,460px)] w-full bg-[#141414]">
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

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#2c2c2c] bg-[#242424] px-3 py-1.5 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={tracker.capturingVideoClip}
              onClick={() => void tracker.captureWebcamVideoClip(6000)}
              className="inline-flex h-6 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#2c2c2c] px-2 font-medium text-[#e8e8e8] transition hover:border-[#ff7a2c] disabled:opacity-50"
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
              className="inline-flex h-6 items-center gap-1 rounded-[4px] border border-transparent px-2 font-medium text-[#aaaaaa] transition hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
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
              className="inline-flex h-6 items-center gap-1 rounded-[4px] border border-transparent px-2 font-medium text-[#aaaaaa] transition hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
            >
              <Film size={11} />
              Demo Clip
            </button>

            {tracker.config.sourceKind === "recorded-video" && (
              <span className="font-mono text-[10px] text-[#888888]">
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
                  className="inline-flex h-6 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 text-[#dddddd] hover:border-[#555555]"
                >
                  {tracker.playbackPlaying ? <Pause size={10} /> : <Play size={10} />}
                  {tracker.playbackPlaying ? "Pause" : "Play"}
                </button>
                <span className="font-mono text-[10px] text-[#888888]">
                  {tracker.playbackTimeSec.toFixed(1)}s / {tracker.playbackDurationSec.toFixed(1)}s
                </span>
              </>
            )}
            <button
              type="button"
              onClick={() => tracker.resetAbcMetrics()}
              title="Reset benchmark metrics"
              className="grid h-6 w-6 place-items-center rounded-[4px] border border-transparent text-[#888888] hover:border-[#333333] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
            >
              <RotateCcw size={11} />
            </button>
          </div>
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
          const isSlotLoading =
            (isActive && Boolean(activeContenderBusyCat)) ||
            (isRunningSlot && tracker.abcBenchmarkPhase === "warming");
          const soloModelId = kind === "solo" ? getSlotModelId(slot, targetId as CategoryId) : "";
          const activeLiveLatencyMs =
            isActive && tracker.running && !isSlotLoading
              ? activeContenderCats.reduce((sum, cId) => {
                  const st = tracker.summary.routingStatus[cId];
                  const ms = st?.state === "live" && st.latencyMs != null && st.latencyMs > 0 ? st.latencyMs : 0;
                  return sum + ms;
                }, 0)
              : 0;

          return (
            <div
              key={slot}
              onClick={() => tracker.selectMethod(slot)}
              className={`relative cursor-pointer overflow-hidden rounded-[6px] border p-3.5 transition ${
                isActive
                  ? isSlotLoading
                    ? "border-[#ff7a2c]/70 bg-[#25211e]"
                    : "border-[#ff7a2c] bg-[#23201e]"
                  : "border-[#333333] bg-[#242424] hover:border-[#555555]"
              }`}
            >
              {isSlotLoading && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-[#ff7a2c]/15"
                >
                  <div className="st-shimmer-rail h-full w-1/2 animate-pulse rounded-full bg-gradient-to-r from-transparent via-[#ff7a2c] to-transparent" />
                </div>
              )}
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`grid h-6 w-6 place-items-center rounded-[4px] font-mono text-[11px] font-semibold ${
                      isActive
                        ? "bg-[#ff7a2c] text-[#1d1d1d]"
                        : "bg-[#2c2c2c] text-[#bbbbbb]"
                    }`}
                  >
                    {slot}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-[12.5px] font-semibold text-[#e8e8e8]">
                      {method?.name ?? `Slot ${slot}`}
                    </div>
                    <div className="truncate text-[10px] text-[#888888]">
                      {isSlotLoading && activeBusyPhase
                        ? activeBusyPhase.detailLine
                        : method?.tagline || "Click to preview live"}
                    </div>
                  </div>
                </div>

                {kind === "solo" && activeDimension && soloModelId && (() => {
                  const sup = getModelDimensionSupport(soloModelId, activeDimension.id, tracker.engines);
                  return (
                    <span
                      className={`shrink-0 font-mono text-[9.5px] uppercase ${
                        sup === "native"
                          ? "text-[#7ce2ad]"
                          : sup === "derived"
                            ? "text-amber-200"
                            : "text-rose-300"
                      }`}
                    >
                      {sup === "native" ? "Native ✓" : sup === "derived" ? "Proxy ~" : "N/A ✕"}
                    </span>
                  );
                })()}

                {isSlotLoading && activeBusyPhase ? (
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-[#ff7a2c] tabular-nums">
                    <Loader2 size={11} className="shrink-0 animate-spin" />
                    {activeBusyPhase.elapsedLabel || activeBusyPhase.shortBadge}
                  </span>
                ) : isRunningSlot ? (
                  <Loader2 size={13} className="shrink-0 animate-spin text-[#ff7a2c]" />
                ) : isWinner ? (
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] font-semibold text-[#ff7a2c]">
                    <Trophy size={10} /> Winner
                  </span>
                ) : isActive && activeLiveLatencyMs > 0 ? (
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-[#aaaaaa] tabular-nums">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#32b877]" />
                    {Math.round(activeLiveLatencyMs)} ms
                  </span>
                ) : null}
              </div>

              {/* Direct Model Picker in Solo Mode */}
              {kind === "solo" && soloOptions.length > 0 && (
                <div
                  className="mt-2.5"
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
                    className="w-full rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1.5 text-[11px] text-[#e8e8e8] outline-none hover:border-[#555555] focus:border-[#ff7a2c]"
                  >
                    {soloOptions.map((opt) => (
                      <option key={opt.id} value={opt.id} className="bg-[#242424] text-[#e8e8e8]">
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
                  className="mt-2.5 space-y-1.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  {stackedCategories.map((catId) => {
                    const cat = getCategory(catId);
                    const opts = getModelsForCategory(catId, tracker.engines);
                    const val = getSlotModelId(slot, catId);
                    return (
                      <div key={catId} className="flex items-center justify-between gap-2">
                        <span className="w-20 shrink-0 truncate text-[10.5px] font-medium text-[#888888]">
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
                          className="min-w-0 flex-1 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1 text-[10.5px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                        >
                          {opts.map((opt) => (
                            <option key={opt.id} value={opt.id} className="bg-[#242424] text-[#e8e8e8]">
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
                  className="min-w-0 flex-1 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1 text-[10px] text-[#bbbbbb] outline-none focus:border-[#ff7a2c]"
                >
                  <option value="default" className="bg-[#242424] text-[#e8e8e8]">
                    Serving: Default
                  </option>
                  <option value="speed" className="bg-[#242424] text-[#e8e8e8]">
                    Serving: Speed
                  </option>
                  <option value="balanced" className="bg-[#242424] text-[#e8e8e8]">
                    Serving: Balanced
                  </option>
                  <option value="precision" className="bg-[#242424] text-[#e8e8e8]">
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
                    className="min-w-0 flex-1 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1 text-[10px] text-[#dddddd] outline-none focus:border-[#ff7a2c]"
                  >
                    <option value="fine" className="bg-[#242424] text-[#e8e8e8]">
                      Zoom: Fine 3·8·20×
                    </option>
                    <option value="sky-telescope" className="bg-[#242424] text-[#e8e8e8]">
                      Zoom: Wide 10·30·100×
                    </option>
                    <option value="deep-space" className="bg-[#242424] text-[#e8e8e8]">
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
                    className="min-w-0 flex-1 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1 text-[11px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                  />
                  <button
                    type="submit"
                    className="rounded-[4px] bg-[#ff7a2c] px-2.5 py-1 text-[10.5px] font-semibold text-[#1d1d1d] hover:opacity-90"
                  >
                    Save
                  </button>
                </form>
              )}

              {/* Honest Metrics Grid */}
              <div className="mt-3 grid grid-cols-3 gap-2 rounded-[4px] border border-[#2c2c2c] bg-[#202020] p-2 text-center font-mono">
                <div>
                  <div className="text-[12px] font-semibold text-[#e8e8e8]">
                    {metrics?.frames ? `${metrics.avgFps}` : "—"}
                  </div>
                  <div className="text-[9px] text-[#777777]">FPS</div>
                </div>
                <div>
                  <div className="text-[12px] font-semibold text-[#e8e8e8]">
                    {metrics?.frames ? `${metrics.avgLatencyMs}ms` : "—"}
                  </div>
                  <div className="text-[9px] text-[#777777]">Latency</div>
                </div>
                <div>
                  <div className="text-[12px] font-semibold text-[#e8e8e8]">
                    {metrics?.frames ? `${metrics.pointerJitterPx}px` : "—"}
                  </div>
                  <div className="text-[9px] text-[#777777]">Jitter</div>
                </div>
              </div>

              {metrics?.domainMetrics && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-[#888888]">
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
                          : "text-[#888888]"
                      }
                    >
                      Starvation {metrics.domainMetrics.fastLaneStarvationPct}%
                    </span>
                  )}
                </div>
              )}

              <div className="mt-3 flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] text-[#777777]">
                  {metrics?.frames ? `${metrics.frames} frames` : "Not sampled yet"}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    promoteSlotToDefault(slot);
                  }}
                  className={`inline-flex items-center gap-1 rounded-[4px] px-2.5 py-1 text-[11px] font-semibold transition ${
                    promotedSlot === slot
                      ? "bg-[#32b877] text-[#1d1d1d]"
                      : "border border-[#333333] bg-[#202020] text-[#dddddd] hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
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
        <div className="rounded-[6px] border border-[#ff7a2c]/40 bg-[#23201e] px-3.5 py-2 text-[11.5px] text-[#e8e8e8]">
          <strong className="font-semibold text-[#ff7a2c]">Winner ({tracker.abcWinner.winnerId}):</strong>{" "}
          {tracker.abcWinner.reason}
        </div>
      )}
    </div>
  );
}
