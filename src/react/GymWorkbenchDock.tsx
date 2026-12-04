"use client";

import { useState } from "react";
import {
  Activity,
  Award,
  Check,
  Copy,
  Flag,
  RotateCcw,
  SlidersHorizontal,
  Waves,
  X,
} from "lucide-react";
import { getCategory } from "../core/registry";
import { MATRIX_GESTURES } from "../processors/gym-evaluator";
import type { CategoryId, SpatialGestureKind } from "../protocol";
import { getHumanEngineNameById } from "./human-labels";
import { ModelSignalsXRay } from "./ModelSignalsXRay";
import { useSpatialTracker } from "./provider";
import { ServingTunePanel } from "./ServingTuneDrawer";
import { SignalOscilloscopePanel } from "./SignalOscilloscopePanel";
import type { StageTelemetrySnapshot } from "./ValidationHeroStage";

export type GymWorkbenchTab = "tune" | "xray" | "scope" | "grade";

export interface GymWorkbenchDockProps {
  /** Active dock tab ("tune" | "xray" | "scope" | "grade") */
  activeTab: GymWorkbenchTab;
  onChangeTab: (tab: GymWorkbenchTab) => void;
  onClose: () => void;
  /** Exact Gym context title so the user always knows what they are inspecting/tuning */
  contextTitle: string;
  contextSubtitle?: string;
  /** Categories active in this Solo lens or Stack */
  categories: readonly CategoryId[];
  /** Active stack ID when in Stacks mode (null in Solo mode) */
  stackId: string | null;
  /** Live stage telemetry for the Grade & Flight Recorder tab */
  telemetry: StageTelemetrySnapshot | null;
  onResetArena: () => void;
  onOpenLens?: (categoryId: CategoryId, scenarioId: string) => void;
}

const SHORT_GESTURE: Record<SpatialGestureKind, string> = {
  idle: "Idle",
  point: "Aim",
  "pinch-tap": "Click",
  "grab-pan": "Drag",
  "two-hand-scale": "Zoom",
  "open-palm": "Close",
};

/**
 * Non-blocking, side-by-side Live Gym Workbench Dock (`Tune` | `X-Ray` | `Grade`):
 * - Stays OPEN right next to the live 60fps Gym stage while you move in front of the camera
 * - Anchors cleanly to the active Solo model or Stack (with shared category focus pills)
 * - Separates Model Serving & Curves (`Tune`), Live Visual Signals (`X-Ray`),
 *   and Accuracy / Misfire Flight Recorder (`Grade`) into crisp, scannable tabs
 */
export function GymWorkbenchDock({
  activeTab,
  onChangeTab,
  onClose,
  contextTitle,
  contextSubtitle,
  categories,
  stackId,
  telemetry,
  onResetArena,
  onOpenLens,
}: GymWorkbenchDockProps) {
  const tracker = useSpatialTracker();
  const safeCategories: readonly CategoryId[] =
    categories.length > 0 ? categories : (["hands"] as const);
  const scopeKey = safeCategories.join(",");

  const [catSelection, setCatSelection] = useState<{
    scopeKey: string;
    value: CategoryId | "all";
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const selectedFilter: CategoryId | "all" =
    catSelection &&
    catSelection.scopeKey === scopeKey &&
    (catSelection.value === "all" || safeCategories.includes(catSelection.value))
      ? catSelection.value
      : safeCategories.length === 1
        ? safeCategories[0]
        : "all";

  const tuneFocusedCat: CategoryId =
    selectedFilter === "all" ? safeCategories[0] : selectedFilter;
  const xrayCategories: readonly CategoryId[] =
    selectedFilter === "all" ? safeCategories : [selectedFilter];

  const primaryCat = safeCategories[0];
  const primaryStatus = tracker.summary.routingStatus[primaryCat];
  const primaryModelId =
    primaryStatus?.actualModelId ??
    tracker.config.router[primaryCat]?.primaryEngineId ??
    tracker.defaults.categoryDefaults[primaryCat] ??
    "";

  const scorecard = telemetry?.scorecard ?? null;
  const hasAlerts =
    (scorecard?.crossGestureHijacks ?? 0) > 0 || tracker.misfireSnapshots.length > 0;

  const copyText = (id: string, text: string) => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    });
  };

  return (
    <aside
      data-testid="gym-workbench-dock"
      aria-label="Live Model Workbench"
      className="flex h-full max-h-[calc(100svh-124px)] flex-col overflow-hidden rounded-2xl border border-white/[0.11] bg-[#090C14] shadow-[0_20px_56px_rgba(0,0,0,0.45)] xl:sticky xl:top-[68px]"
    >
      {/* Context-Anchored Header (Always crystal-clear which Gym model/stack you're inspecting!) */}
      <div className="flex items-start justify-between gap-2 border-b border-white/[0.08] bg-[#0C101B] px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                tracker.running ? "bg-emerald-400 shadow-[0_0_8px_#34d399]" : "bg-white/30"
              }`}
            />
            <h3 className="truncate text-[12.5px] font-semibold text-white">{contextTitle}</h3>
          </div>
          <p className="mt-0.5 truncate font-mono text-[10px] text-white/50">
            {contextSubtitle ??
              (safeCategories.length === 1
                ? `${getHumanEngineNameById(primaryModelId, tracker.engines)}${
                    primaryStatus?.latencyMs != null
                      ? ` · ${Math.round(primaryStatus.latencyMs)}ms`
                      : ""
                  }`
                : `${safeCategories.length} models running live`)}
          </p>
        </div>
        <button
          type="button"
          aria-label="Close Live Workbench"
          onClick={onClose}
          className="grid h-6 w-6 shrink-0 place-items-center rounded-lg text-white/50 transition hover:bg-white/10 hover:text-white"
        >
          <X size={14} />
        </button>
      </div>

      {/* 4-Tab Switcher: Tune | X-Ray | Scope | Grade */}
      <div className="border-b border-white/[0.08] bg-[#0B0E17] px-3 py-2">
        <div className="grid grid-cols-4 gap-1 rounded-xl border border-white/[0.08] bg-[#07090F] p-0.5">
          <button
            type="button"
            onClick={() => onChangeTab("tune")}
            className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[10.5px] font-medium transition ${
              activeTab === "tune"
                ? "bg-white font-semibold text-[#07090E] shadow-sm"
                : "text-white/60 hover:text-white"
            }`}
          >
            <SlidersHorizontal size={11} />
            Tune
            {tracker.sessionDirtyDiff.tuningChanged && (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            )}
          </button>
          <button
            type="button"
            onClick={() => onChangeTab("xray")}
            className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[10.5px] font-medium transition ${
              activeTab === "xray"
                ? "bg-white font-semibold text-[#07090E] shadow-sm"
                : "text-white/60 hover:text-white"
            }`}
          >
            <Activity size={11} />
            X-Ray
          </button>
          <button
            type="button"
            onClick={() => onChangeTab("scope")}
            className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[10.5px] font-medium transition ${
              activeTab === "scope"
                ? "bg-white font-semibold text-[#07090E] shadow-sm"
                : "text-white/60 hover:text-white"
            }`}
          >
            <Waves size={11} />
            Scope
          </button>
          <button
            type="button"
            onClick={() => onChangeTab("grade")}
            className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[10.5px] font-medium transition ${
              activeTab === "grade"
                ? "bg-white font-semibold text-[#07090E] shadow-sm"
                : "text-white/60 hover:text-white"
            }`}
          >
            <Award size={11} />
            Grade
            {hasAlerts && <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />}
          </button>
        </div>

        {/* Shared Multi-Category Filter Pills (Stacks only, synced across Tune & X-Ray) */}
        {safeCategories.length > 1 && activeTab !== "grade" && activeTab !== "scope" && (
          <div className="mt-2 flex flex-wrap gap-1">
            {activeTab === "xray" && (
              <button
                type="button"
                onClick={() => setCatSelection({ scopeKey, value: "all" })}
                className={`rounded-lg px-2 py-0.5 text-[10px] font-medium transition ${
                  selectedFilter === "all"
                    ? "bg-emerald-400 font-semibold text-[#05080D]"
                    : "border border-white/[0.08] bg-white/[0.03] text-white/60 hover:text-white"
                }`}
              >
                All ({safeCategories.length})
              </button>
            )}
            {safeCategories.map((catId) => {
              const cat = getCategory(catId);
              const isSelected =
                activeTab === "tune" ? tuneFocusedCat === catId : selectedFilter === catId;
              return (
                <button
                  key={catId}
                  type="button"
                  onClick={() => setCatSelection({ scopeKey, value: catId })}
                  className={`rounded-lg px-2 py-0.5 text-[10px] font-medium transition ${
                    isSelected
                      ? "bg-emerald-400 font-semibold text-[#05080D]"
                      : "border border-white/[0.08] bg-white/[0.03] text-white/60 hover:text-white"
                  }`}
                >
                  {cat?.shortName ?? catId}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* TAB 1: TUNE (Model Serving + Ergonomic Curves — live while running!) */}
      {activeTab === "tune" && (
        <ServingTunePanel
          mode="session"
          categories={safeCategories}
          initialCategoryId={tuneFocusedCat}
          focusedCategoryId={tuneFocusedCat}
          onChangeFocusedCategory={(c) => setCatSelection({ scopeKey, value: c })}
          hideCategoryTabs
          stackId={stackId}
          compact
        />
      )}

      {/* TAB 2: LIVE X-RAY (Human-first visual telemetry for ALL active model signals!) */}
      {activeTab === "xray" && (
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <ModelSignalsXRay
            categories={xrayCategories}
            onOpenLens={onOpenLens}
            embedded
          />
        </div>
      )}

      {/* TAB 3: LIVE 60HZ SIGNAL SCOPE + OSC */}
      {activeTab === "scope" && <SignalOscilloscopePanel />}

      {/* TAB 3: GRADE & FLIGHT RECORDER (Accuracy scorecard, confusion matrix, Press F traces) */}
      {activeTab === "grade" && (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-[11px]">
          {/* Scorecard Hero */}
          <section className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#0B0F19] p-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[12px] font-semibold text-white">
                  Gesture Accuracy &amp; Collisions
                </div>
                <div className="text-[10px] text-white/48">
                  Live anti-hijack &amp; responsiveness grading
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="rounded-lg border border-emerald-400/35 bg-emerald-400/18 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-200">
                  Grade {scorecard?.grade ?? "—"}
                </span>
                <button
                  type="button"
                  onClick={onResetArena}
                  title="Reset scorecard counters"
                  className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] text-white/65 hover:text-white"
                >
                  <RotateCcw size={10} />
                  Clear
                </button>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-1.5 rounded-xl border border-white/[0.06] bg-[#070A12] p-2 font-mono text-[10px]">
              <div>
                <div className="text-[8.5px] text-white/42">FALSE %</div>
                <div
                  className={
                    (scorecard?.falsePositiveRatePct ?? 0) > 5
                      ? "font-semibold text-rose-300"
                      : "font-semibold text-emerald-300"
                  }
                >
                  {scorecard ? `${scorecard.falsePositiveRatePct}%` : "0%"}
                </div>
              </div>
              <div>
                <div className="text-[8.5px] text-white/42">HIJACKS</div>
                <div
                  className={
                    (scorecard?.crossGestureHijacks ?? 0) > 0
                      ? "font-semibold text-rose-300"
                      : "font-semibold text-emerald-300"
                  }
                >
                  {scorecard?.crossGestureHijacks ?? 0}
                </div>
              </div>
              <div>
                <div className="text-[8.5px] text-white/42">SPEED</div>
                <div className="font-semibold text-white/90">
                  {scorecard?.medianActivationLatencyMs != null
                    ? `${scorecard.medianActivationLatencyMs}ms`
                    : "—"}
                </div>
              </div>
              <div>
                <div className="text-[8.5px] text-white/42">SLIP</div>
                <div className="font-semibold text-white/90">
                  {scorecard?.avgHeisenbergDriftPx != null
                    ? `${scorecard.avgHeisenbergDriftPx}px`
                    : "—"}
                </div>
              </div>
            </div>

            {scorecard && scorecard.totalEvaluatedFrames > 0 ? (
              <div className="overflow-x-auto rounded-xl border border-white/[0.06] bg-[#070A12] p-2 font-mono text-[9px]">
                <table className="w-full border-collapse text-center">
                  <thead>
                    <tr className="text-white/45">
                      <th className="py-1 text-left">Goal \ Saw</th>
                      {MATRIX_GESTURES.map((g) => (
                        <th key={g} className="px-1 py-1">
                          {SHORT_GESTURE[g]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {MATRIX_GESTURES.map((row) => (
                      <tr key={row}>
                        <td className="py-1 text-left text-white/65">{SHORT_GESTURE[row]}</td>
                        {MATRIX_GESTURES.map((col) => {
                          const count = scorecard.confusion[row][col];
                          const isDiag = row === col;
                          return (
                            <td
                              key={col}
                              className={`rounded px-1 py-1 ${
                                count === 0
                                  ? "text-white/20"
                                  : isDiag
                                    ? "bg-emerald-500/22 font-bold text-emerald-200"
                                    : "bg-rose-500/30 font-bold text-rose-100"
                              }`}
                            >
                              {count || "·"}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-white/10 bg-black/25 px-3 py-2.5 text-[10px] leading-relaxed text-white/50">
                Perform gestures on stage (or run a Gesture Stack drill) to build a live collision matrix here.
              </div>
            )}

            {scorecard && scorecard.recentFalseTriggers.length > 0 && (
              <div className="space-y-1">
                <div className="text-[9.5px] font-medium text-rose-200/80">Recent False Triggers</div>
                {scorecard.recentFalseTriggers.slice(0, 4).map((ev) => (
                  <div
                    key={ev.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-rose-400/30 bg-rose-500/10 px-2 py-1 font-mono text-[9px] text-rose-100"
                  >
                    <span className="truncate">{ev.reason}</span>
                    <span className="shrink-0 text-rose-200/75">
                      p={ev.pinchRatio ?? "—"} i={ev.indexCurl ?? "—"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Misfire Flight Recorder (Press F) */}
          <section className="space-y-2 rounded-xl border border-white/[0.08] bg-[#0B0F19] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-white">
                <Flag size={12} className="text-rose-300" />
                Misfire Flight Recorder ({tracker.misfireSnapshots.length})
              </span>
              {tracker.misfireSnapshots.length > 0 && (
                <button
                  type="button"
                  onClick={tracker.clearMisfireSnapshots}
                  className="text-[10px] text-white/50 hover:text-white"
                >
                  Clear
                </button>
              )}
            </div>
            {tracker.misfireSnapshots.length === 0 ? (
              <p className="text-[10px] leading-relaxed text-white/50">
                Press{" "}
                <kbd className="rounded border border-white/15 bg-white/10 px-1.5 py-0.5 font-mono text-[9.5px] text-white">
                  F
                </kbd>{" "}
                anytime a gesture feels wrong to capture a 1.5s replay trace you can inspect or copy.
              </p>
            ) : (
              tracker.misfireSnapshots.slice(0, 4).map((snap) => (
                <div
                  key={snap.id}
                  className="space-y-1 rounded-xl border border-rose-400/25 bg-rose-500/[0.08] p-2.5 text-[10px]"
                >
                  <div className="flex items-center justify-between gap-1 font-mono text-[9.5px] text-rose-200">
                    <span>
                      {snap.profileName} · {snap.samples.length}f
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText(snap.id, JSON.stringify(snap, null, 2))}
                      className="inline-flex items-center gap-1 rounded bg-white/10 px-1.5 py-0.5 text-[9px] text-white hover:bg-white/20"
                    >
                      {copiedId === snap.id ? <Check size={9} /> : <Copy size={9} />}
                      {copiedId === snap.id ? "Copied" : "Copy Trace"}
                    </button>
                  </div>
                  <div className="leading-snug text-white/80">{snap.diagnosis}</div>
                </div>
              ))
            )}
          </section>
        </div>
      )}
    </aside>
  );
}
