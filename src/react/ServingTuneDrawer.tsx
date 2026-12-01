"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Gauge, RotateCcw, SlidersHorizontal, Sparkles, Star, X } from "lucide-react";
import { resolveModelForStack } from "../core/defaults-store";
import { getCategory, getModelDisplayName } from "../core/registry";
import {
  DEFAULT_ACTION_SHAPERS,
  getServingControlsForModel,
  mergeActionShapers,
  PAN_CURVE_PRESETS,
  resolveEffectiveModelParams,
  ZOOM_CURVE_PRESETS,
  type ActionShapersConfig,
  type PanCurvePresetId,
  type ServingControlSpec,
  type ServingQualityPreset,
  type ZoomCurveConfig,
  type ZoomCurvePresetId,
} from "../core/serving-controls";
import {
  sampleZoomCurvePoints,
  ZOOM_LANDMARKS_HEAD_UNITS,
} from "../processors/response-curves";
import type { CategoryId, SpatialControlSignals } from "../protocol";
import { useSpatialTracker } from "./provider";

export interface ServingTunePanelProps {
  /** "session" edits ephemeral Lab session non-destructively; "defaults" writes directly to saved defaults */
  mode?: "session" | "defaults";
  /** Active categories shown in this tuning session */
  categories: readonly CategoryId[];
  /** Optional focused category when opening */
  initialCategoryId?: CategoryId;
  /** Optional controlled category selection (used by docked workbench to sync Tune & X-Ray) */
  focusedCategoryId?: CategoryId;
  onChangeFocusedCategory?: (catId: CategoryId) => void;
  /** Hide internal category tabs when the parent workbench renders shared category pills */
  hideCategoryTabs?: boolean;
  /** Optional stack ID when editing a specific stack */
  stackId?: string | null;
  /** Optional Done callback for defaults mode */
  onDone?: () => void;
  /** Compact density for side-by-side live dock */
  compact?: boolean;
}

export interface ServingTuneDrawerProps {
  open: boolean;
  onClose: () => void;
  /** "session" edits ephemeral Lab session non-destructively; "defaults" writes directly to saved defaults */
  mode?: "session" | "defaults";
  /** Active categories shown in this tuning session */
  categories: readonly CategoryId[];
  /** Optional focused category when opening the drawer */
  initialCategoryId?: CategoryId;
  /** Optional stack ID when editing a specific stack */
  stackId?: string | null;
  /** Optional drawer header title */
  title?: string;
}

const QUALITY_PRESETS: ReadonlyArray<{
  id: ServingQualityPreset;
  label: string;
  hint: string;
}> = [
  { id: "speed", label: "Speed", hint: "Lowest latency" },
  { id: "balanced", label: "Balanced", hint: "Sweet spot" },
  { id: "precision", label: "Precision", hint: "Max detail" },
];

const ZOOM_PRESET_BUTTONS: ReadonlyArray<{
  id: Exclude<ZoomCurvePresetId, "custom">;
  label: string;
  sub: string;
}> = [
  { id: "fine", label: "Fine", sub: "3 · 8 · 20×" },
  { id: "sky-telescope", label: "Wide Range", sub: "10 · 30 · 100×" },
  { id: "deep-space", label: "Ultra Zoom", sub: "20 · 80 · 300×" },
];

const PAN_PRESET_BUTTONS: ReadonlyArray<{
  id: PanCurvePresetId;
  label: string;
  sub: string;
}> = [
  { id: "linear", label: "Linear 1:1", sub: "Direct" },
  { id: "precision-accel", label: "Precision Accel", sub: "Slow fine, fast sweep" },
  { id: "fast-sweep", label: "Fast Sweep", sub: "High glide" },
];

function formatAppliedParams(applied?: Record<string, unknown> | null): string[] {
  if (!applied) return [];
  const parts: string[] = [];
  for (const [k, v] of Object.entries(applied)) {
    if (v === undefined || v === null) continue;
    if (typeof v === "boolean") {
      parts.push(`${k}=${v ? "on" : "off"}`);
    } else if (typeof v === "number") {
      parts.push(`${k}=${Number.isInteger(v) ? v : v.toFixed(2)}`);
    } else {
      parts.push(`${k}=${String(v)}`);
    }
  }
  return parts;
}

function ZoomCurveVisualizer({
  zoom,
  liveTelemetry,
}: {
  zoom: ZoomCurveConfig;
  liveTelemetry: SpatialControlSignals["zoomTelemetry"];
}) {
  const W = 312;
  const H = 128;
  const padL = 34;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxUnits = ZOOM_LANDMARKS_HEAD_UNITS.wideArms;
  const maxMult = Math.max(300, zoom.wideArmsMult * 1.15);
  const maxLog = Math.log10(maxMult);

  const toX = (units: number) =>
    padL + Math.max(0, Math.min(1, units / maxUnits)) * plotW;
  const toY = (mult: number) => {
    const safeMult = Math.max(1, mult);
    const norm = Math.log10(safeMult) / maxLog;
    return padT + (1 - Math.max(0, Math.min(1, norm))) * plotH;
  };

  const samples = useMemo(() => sampleZoomCurvePoints(zoom, 48, maxUnits), [zoom, maxUnits]);
  const { pathD, areaD } = useMemo(() => {
    if (samples.length === 0) return { pathD: "", areaD: "" };
    const xOf = (u: number) => padL + Math.max(0, Math.min(1, u / maxUnits)) * plotW;
    const yOf = (m: number) =>
      padT + (1 - Math.max(0, Math.min(1, Math.log10(Math.max(1, m)) / maxLog))) * plotH;
    const line = samples
      .map((pt, i) => `${i === 0 ? "M" : "L"}${xOf(pt.units).toFixed(1)},${yOf(pt.multiplier).toFixed(1)}`)
      .join(" ");
    const bottomY = (padT + plotH).toFixed(1);
    const firstX = xOf(samples[0].units).toFixed(1);
    const lastX = xOf(samples[samples.length - 1].units).toFixed(1);
    return { pathD: line, areaD: `${line} L${lastX},${bottomY} L${firstX},${bottomY} Z` };
  }, [samples, maxUnits, maxLog, plotW, plotH]);

  const landmarks = [
    { label: "Small", units: ZOOM_LANDMARKS_HEAD_UNITS.smallPull, mult: zoom.smallPullMult },
    { label: "Head", units: ZOOM_LANDMARKS_HEAD_UNITS.headWidth, mult: zoom.headWidthMult },
    { label: "Shoulders", units: ZOOM_LANDMARKS_HEAD_UNITS.shoulderWidth, mult: zoom.shoulderWidthMult },
  ];

  const yTicks = [1, 10, 30, 100, 300].filter((t) => t <= maxMult * 1.02);

  const liveUnits = liveTelemetry ? Math.abs(liveTelemetry.spanUnits) : null;
  const liveMult = liveTelemetry
    ? Math.max(1, liveTelemetry.targetMultiplier >= 1 ? liveTelemetry.targetMultiplier : 1 / Math.max(0.001, liveTelemetry.targetMultiplier))
    : null;

  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#060911] p-2.5">
      <div className="mb-1.5 flex items-center justify-between text-[10px]">
        <span className="font-medium text-white/65">
          Pull Distance ({zoom.referenceMode === "body-head" ? "Body Head-Widths" : "Screen Span"}) → Zoom
        </span>
        {liveTelemetry ? (
          <span className="font-mono font-semibold text-emerald-300">
            {liveTelemetry.spanUnits >= 0 ? "+" : ""}
            {liveTelemetry.spanUnits.toFixed(2)}h ·{" "}
            {liveTelemetry.targetMultiplier >= 1
              ? `${liveTelemetry.targetMultiplier.toFixed(1)}×`
              : `1/${(1 / Math.max(0.01, liveTelemetry.targetMultiplier)).toFixed(1)}×`}
          </span>
        ) : (
          <span className="font-mono text-white/40">Pinch with 2 hands to preview live</span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-[128px] w-full select-none"
        role="img"
        aria-label="Progressive zoom response curve"
      >
        <defs>
          <linearGradient id="st-zoom-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#34d399" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#34d399" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Horizontal log-zoom grid */}
        {yTicks.map((tick) => {
          const y = toY(tick);
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke="rgba(255,255,255,0.07)"
                strokeDasharray="2 3"
              />
              <text
                x={padL - 5}
                y={y + 3}
                textAnchor="end"
                className="fill-white/40 font-mono text-[8.5px]"
              >
                {tick}×
              </text>
            </g>
          );
        })}

        {/* Vertical body landmarks */}
        {landmarks.map((lm) => {
          const x = toX(lm.units);
          return (
            <g key={lm.label}>
              <line
                x1={x}
                y1={padT}
                x2={x}
                y2={padT + plotH}
                stroke="rgba(56,189,248,0.18)"
                strokeDasharray="2 3"
              />
              <text
                x={x}
                y={H - 6}
                textAnchor="middle"
                className="fill-white/50 text-[8.5px]"
              >
                {lm.label}
              </text>
            </g>
          );
        })}

        {/* Area & PCHIP curve */}
        <path d={areaD} fill="url(#st-zoom-fill)" />
        <path
          d={pathD}
          fill="none"
          stroke="#34d399"
          strokeWidth="2"
          strokeLinecap="round"
        />

        {/* Breakpoint handles */}
        {landmarks.map((lm) => {
          const x = toX(lm.units);
          const y = toY(lm.mult);
          return (
            <g key={`dot-${lm.label}`}>
              <circle
                cx={x}
                cy={y}
                r={3.5}
                fill="#070910"
                stroke="#34d399"
                strokeWidth="1.8"
              />
              <text
                x={x}
                y={Math.max(10, y - 7)}
                textAnchor="middle"
                className="fill-emerald-200 font-mono text-[8.5px] font-semibold"
              >
                {Math.round(lm.mult)}×
              </text>
            </g>
          );
        })}

        {/* Live two-hand telemetry dot */}
        {liveUnits !== null && liveMult !== null && (
          <g>
            <circle
              cx={toX(liveUnits)}
              cy={toY(liveMult)}
              r={8}
              fill="rgba(52,211,153,0.22)"
            />
            <circle
              cx={toX(liveUnits)}
              cy={toY(liveMult)}
              r={4}
              fill="#fef08a"
              stroke="#05080d"
              strokeWidth="1.5"
            />
          </g>
        )}
      </svg>

      {liveTelemetry?.bodyRefSource && (
        <div className="mt-1 flex items-center justify-between font-mono text-[9.5px] text-white/45">
          <span>Body scale: {liveTelemetry.bodyRefSource}</span>
          <span>Band: {liveTelemetry.activeBand}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Reusable live Model Serving & Ergonomic Response Curve panel:
 * Embeds cleanly inside the non-blocking Gym Live Workbench Dock (open while models run!)
 * and is wrapped by `ServingTuneDrawer` for Sandbox & Defaults.
 */
export function ServingTunePanel({
  mode = "session",
  categories,
  initialCategoryId,
  focusedCategoryId,
  onChangeFocusedCategory,
  hideCategoryTabs = false,
  stackId = null,
  onDone,
  compact = false,
}: ServingTunePanelProps) {
  const tracker = useSpatialTracker();
  const safeCategories: readonly CategoryId[] =
    categories.length > 0 ? categories : (["hands"] as const);

  const categoriesKey = safeCategories.join(",");
  const [selectedTab, setSelectedTab] = useState<{
    scopeKey: string;
    catId: CategoryId;
  } | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const [liveZoomTelemetry, setLiveZoomTelemetry] =
    useState<SpatialControlSignals["zoomTelemetry"]>(null);
  const [livePinchRatio, setLivePinchRatio] = useState<number | null>(null);

  const scopeKey = `${initialCategoryId ?? ""}|${categoriesKey}`;
  const internalFocusedCatId: CategoryId =
    selectedTab && selectedTab.scopeKey === scopeKey && safeCategories.includes(selectedTab.catId)
      ? selectedTab.catId
      : initialCategoryId && safeCategories.includes(initialCategoryId)
        ? initialCategoryId
        : safeCategories[0];
  const focusedCatId: CategoryId =
    focusedCategoryId && safeCategories.includes(focusedCategoryId)
      ? focusedCategoryId
      : internalFocusedCatId;

  const setFocusedCatId = (catId: CategoryId) => {
    setSelectedTab({ scopeKey, catId });
    onChangeFocusedCategory?.(catId);
  };

  // Lightweight ~12Hz channel subscription for live zoom curve dot while mounted
  useEffect(() => {
    let lastUpdate = 0;
    return tracker.channel.subscribe((frame) => {
      const now = frame.timestampMs || performance.now();
      if (now - lastUpdate < 80) return;
      lastUpdate = now;
      const zt = frame.controls?.zoomTelemetry ?? null;
      const pr = frame.controls?.diagnostics?.primaryHandAnatomy?.pinchRatio ?? null;
      setLivePinchRatio((prev) => {
        if (pr === null && prev === null) return prev;
        if (pr !== null && prev !== null && Math.abs(pr - prev) < 0.015) return prev;
        return pr;
      });
      setLiveZoomTelemetry((prev) => {
        if (!zt && !prev) return prev;
        if (
          zt &&
          prev &&
          Math.abs(zt.spanUnits - prev.spanUnits) < 0.01 &&
          Math.abs(zt.targetMultiplier - prev.targetMultiplier) < 0.05 &&
          zt.activeBand === prev.activeBand
        ) {
          return prev;
        }
        return zt ? { ...zt } : null;
      });
    });
  }, [tracker.channel]);

  const activeCatId = safeCategories.includes(focusedCatId)
    ? focusedCatId
    : safeCategories[0];
  const activeCat = getCategory(activeCatId);

  const targetStackId = stackId ?? tracker.session.activeStackId ?? tracker.activeConsumerStack.id;
  const targetStack =
    tracker.defaults.stacks.find((s) => s.id === targetStackId) ?? tracker.activeConsumerStack;

  const activeModelId =
    mode === "defaults"
      ? stackId
        ? resolveModelForStack(tracker.defaults, targetStack.id, activeCatId).modelId
        : (tracker.defaults.categoryDefaults[activeCatId] ?? activeCat?.defaultModelId ?? "")
      : (tracker.config.router[activeCatId]?.primaryEngineId ??
        tracker.defaults.categoryDefaults[activeCatId] ??
        "");

  const specs: ServingControlSpec[] = getServingControlsForModel(activeCatId, activeModelId);

  const effectiveParams =
    mode === "defaults"
      ? resolveEffectiveModelParams(
          activeCatId,
          activeModelId,
          tracker.defaults.modelParams,
          stackId ? targetStack.modelParamOverrides : null,
        )
      : resolveEffectiveModelParams(
          activeCatId,
          activeModelId,
          tracker.config.calibration.modelParams,
          null,
        );

  const activeShapers: ActionShapersConfig =
    mode === "defaults"
      ? mergeActionShapers(DEFAULT_ACTION_SHAPERS, targetStack.actionShapers)
      : mergeActionShapers(DEFAULT_ACTION_SHAPERS, tracker.config.calibration.actionShapers);

  const updateParam = (key: string, value: unknown) => {
    const patch = { [key]: value };
    if (mode === "defaults") {
      if (stackId) {
        tracker.setDefaultStackModelParamOverride(targetStack.id, activeModelId, patch);
      } else {
        tracker.setDefaultModelParams(activeModelId, patch);
      }
    } else {
      tracker.updateSessionModelParams(activeModelId, patch);
    }
  };

  const updateShapers = (patch: Partial<ActionShapersConfig>) => {
    if (mode === "defaults") {
      tracker.setDefaultStackActionShapers(targetStack.id, patch);
    } else {
      tracker.updateSessionActionShapers(patch);
    }
  };

  const updateZoom = (patch: Partial<ZoomCurveConfig>) => {
    const nextZoom: ZoomCurveConfig = {
      ...activeShapers.zoom,
      ...patch,
    };
    // Ensure monotonic ordering if user drags custom breakpoints
    if (patch.smallPullMult !== undefined) {
      nextZoom.headWidthMult = Math.max(nextZoom.headWidthMult, nextZoom.smallPullMult + 2);
      nextZoom.shoulderWidthMult = Math.max(nextZoom.shoulderWidthMult, nextZoom.headWidthMult + 5);
      nextZoom.wideArmsMult = Math.max(nextZoom.wideArmsMult, nextZoom.shoulderWidthMult * 2.2);
    } else if (patch.headWidthMult !== undefined) {
      nextZoom.smallPullMult = Math.min(nextZoom.smallPullMult, Math.max(2, nextZoom.headWidthMult - 2));
      nextZoom.shoulderWidthMult = Math.max(nextZoom.shoulderWidthMult, nextZoom.headWidthMult + 5);
      nextZoom.wideArmsMult = Math.max(nextZoom.wideArmsMult, nextZoom.shoulderWidthMult * 2.2);
    } else if (patch.shoulderWidthMult !== undefined) {
      nextZoom.headWidthMult = Math.min(nextZoom.headWidthMult, Math.max(4, nextZoom.shoulderWidthMult - 5));
      nextZoom.smallPullMult = Math.min(nextZoom.smallPullMult, Math.max(2, nextZoom.headWidthMult - 2));
      nextZoom.wideArmsMult = Math.max(nextZoom.shoulderWidthMult * 2.5, nextZoom.shoulderWidthMult + 50);
    }
    updateShapers({ zoom: nextZoom });
  };

  const showZoomAndPan =
    safeCategories.includes("hands") ||
    safeCategories.includes("pose") ||
    Boolean(stackId);
  const showGazeControls =
    safeCategories.includes("face") ||
    Boolean(stackId && targetStack.categories.includes("face"));
  const showDepthPoke = safeCategories.includes("depth");

  const routingStatus = tracker.summary.routingStatus[activeCatId];
  const appliedList = formatAppliedParams(routingStatus?.appliedParams);

  const handleSaveSession = () => {
    if (safeCategories.length === 1 && !stackId) {
      tracker.saveSessionAsCategoryDefault(safeCategories[0]);
    } else {
      tracker.saveSessionToStack(stackId ?? undefined);
    }
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1600);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Category Tabs (only when tuning multi-category stack & not hidden by parent workbench) */}
      {safeCategories.length > 1 && !hideCategoryTabs && (
        <div
          className={`flex flex-wrap gap-1 border-b border-white/[0.07] bg-[#0B0E17] ${
            compact ? "px-3 py-1.5" : "px-4 py-2"
          }`}
        >
          {safeCategories.map((catId) => {
            const cat = getCategory(catId);
            const active = catId === activeCatId;
            return (
              <button
                key={catId}
                type="button"
                onClick={() => setFocusedCatId(catId)}
                className={`rounded-lg px-2 py-0.5 text-[10.5px] font-medium transition ${
                  active
                    ? "bg-white text-[#07090F]"
                    : "border border-white/[0.08] bg-white/[0.03] text-white/65 hover:text-white"
                }`}
              >
                {cat?.shortName ?? catId}
              </button>
            );
          })}
        </div>
      )}

      {/* Scrollable Body */}
      <div className={`flex-1 space-y-4 overflow-y-auto ${compact ? "px-3 py-3" : "px-4 py-4"}`}>
          {/* SECTION A: MODEL SERVING CONTROLS */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-white/55 uppercase">
                <Gauge size={12} className="text-sky-300" />
                Model Serving
              </div>
              {specs.length > 0 && (
                <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-black/40 p-0.5">
                  {QUALITY_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      title={p.hint}
                      onClick={() =>
                        tracker.applyServingPreset(
                          activeCatId,
                          activeModelId,
                          p.id,
                          mode === "defaults" ? "defaults" : "session",
                        )
                      }
                      className="rounded-md px-2 py-0.5 text-[10px] font-medium text-white/70 transition hover:bg-white/12 hover:text-white"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {specs.length === 0 ? (
              <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5 text-[11px] text-white/55">
                This model runs at optimal native settings with zero extra knobs required.
              </div>
            ) : (
              <div className="space-y-2.5">
                {specs.map((spec) => {
                  const val = effectiveParams[spec.key] ?? spec.defaultValue;
                  return (
                    <div
                      key={spec.key}
                      className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`tune-${activeCatId}-${spec.key}`}
                          className="text-[11.5px] font-medium text-white"
                        >
                          {spec.label}
                        </label>
                        {spec.kind === "number" && (
                          <span className="font-mono text-[11px] font-semibold text-emerald-300">
                            {typeof val === "number"
                              ? Number.isInteger(spec.step ?? 1)
                                ? val
                                : val.toFixed(2)
                              : String(val)}
                            {spec.unit ?? ""}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[10px] text-white/45">{spec.hint}</p>

                      {spec.kind === "select" && spec.options && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {spec.options.map((opt) => {
                            const selected = String(val) === String(opt.value);
                            return (
                              <button
                                key={String(opt.value)}
                                type="button"
                                onClick={() => updateParam(spec.key, opt.value)}
                                className={`rounded-lg border px-2.5 py-1 text-[10.5px] font-medium transition ${
                                  selected
                                    ? "border-emerald-400/50 bg-emerald-500/18 text-emerald-100"
                                    : "border-white/10 bg-black/35 text-white/65 hover:border-white/25 hover:text-white"
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {spec.kind === "number" && (
                        <input
                          id={`tune-${activeCatId}-${spec.key}`}
                          type="range"
                          min={spec.min ?? 0}
                          max={spec.max ?? 1}
                          step={spec.step ?? 0.05}
                          value={typeof val === "number" ? val : Number(spec.defaultValue)}
                          onChange={(e) => updateParam(spec.key, Number(e.target.value))}
                          className="mt-2 h-1.5 w-full cursor-pointer accent-emerald-400"
                        />
                      )}

                      {spec.kind === "boolean" && (
                        <div className="mt-2">
                          <button
                            type="button"
                            onClick={() => updateParam(spec.key, !Boolean(val))}
                            className={`rounded-lg border px-2.5 py-1 text-[10.5px] font-semibold transition ${
                              Boolean(val)
                                ? "border-emerald-400/45 bg-emerald-500/18 text-emerald-100"
                                : "border-white/12 bg-black/35 text-white/55 hover:text-white"
                            }`}
                          >
                            {Boolean(val) ? "Enabled" : "Disabled"}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Verified Applied Params Echo */}
            {appliedList.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-emerald-400/25 bg-emerald-500/[0.08] px-3 py-2 text-[10px] text-emerald-200">
                <Check size={11} className="shrink-0 text-emerald-300" />
                <span className="font-semibold">Verified applied:</span>
                <span className="font-mono text-emerald-100/90">
                  {appliedList.join(" · ")}
                </span>
              </div>
            ) : (
              <div className="rounded-xl border border-white/[0.06] bg-white/[0.015] px-3 py-1.5 text-[10px] text-white/45">
                {tracker.running
                  ? "Runtime will confirm applied parameters on the next inference tick."
                  : "Start camera to see live verified hardware parameters."}
              </div>
            )}
          </section>

          {/* SECTION B: ERGONOMIC RESPONSE CURVES & FEEL */}
          {(showZoomAndPan || showGazeControls || showDepthPoke) && (
            <section className="space-y-3 border-t border-white/[0.08] pt-4">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-white/55 uppercase">
                <Sparkles size={12} className="text-emerald-300" />
                Response Curves &amp; Feel
              </div>

              {showZoomAndPan && (
                <div className="space-y-2.5">
                  {/* Pinch Click Sensitivity + Live Distal-Pad Ratio Meter */}
                  {safeCategories.includes("hands") && (() => {
                    const pinchThresh = tracker.config.calibration.pinchThreshold;
                    const enterRatio = Math.max(0.28, Math.min(0.44, 0.31 + (pinchThresh - 0.03) * 4.0));
                    const isPinchedNow = livePinchRatio !== null && livePinchRatio <= enterRatio;
                    const ratioPct =
                      livePinchRatio !== null
                        ? Math.max(0, Math.min(100, (1 - Math.max(0, livePinchRatio - 0.1) / 0.8) * 100))
                        : 0;
                    const lockPct = Math.max(0, Math.min(100, (1 - Math.max(0, enterRatio - 0.1) / 0.8) * 100));
                    return (
                      <div className="space-y-1.5 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
                        <div className="flex items-center justify-between text-[10.5px]">
                          <span className="font-medium text-white">Pinch Click Sensitivity</span>
                          <span
                            className={`font-mono font-semibold ${
                              isPinchedNow ? "text-emerald-300" : "text-white/70"
                            }`}
                          >
                            {livePinchRatio !== null
                              ? `${livePinchRatio.toFixed(2)} / ≤${enterRatio.toFixed(2)}`
                              : `Lock ≤ ${enterRatio.toFixed(2)}`}
                          </span>
                        </div>
                        <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                          {livePinchRatio !== null && (
                            <div
                              className={`h-full rounded-full transition-[width] duration-75 ${
                                isPinchedNow ? "bg-emerald-400" : "bg-amber-300/80"
                              }`}
                              style={{ width: `${ratioPct.toFixed(1)}%` }}
                            />
                          )}
                          <div
                            aria-hidden="true"
                            className="absolute inset-y-0 w-0.5 bg-white/80"
                            style={{ left: `${lockPct.toFixed(1)}%` }}
                          />
                        </div>
                        <input
                          aria-label="Pinch click sensitivity"
                          type="range"
                          min={0.03}
                          max={0.065}
                          step={0.0025}
                          value={pinchThresh}
                          onChange={(e) =>
                            tracker.updateCalibration({ pinchThreshold: Number(e.target.value) })
                          }
                          className="h-1.5 w-full cursor-pointer accent-emerald-400"
                        />
                        <div className="flex justify-between text-[9px] text-white/45">
                          <span>Tight (firm touch)</span>
                          <span>Relaxed (light pad touch)</span>
                        </div>
                      </div>
                    );
                  })()}

                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] font-medium text-white">
                      Two-Hand Progressive Zoom
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateZoom({
                          referenceMode:
                            activeShapers.zoom.referenceMode === "body-head"
                              ? "screen-span"
                              : "body-head",
                        })
                      }
                      className="rounded-lg border border-sky-400/35 bg-sky-500/12 px-2 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-500/20"
                    >
                      {activeShapers.zoom.referenceMode === "body-head"
                        ? "Body-Scaled"
                        : "Screen-Scaled"}
                    </button>
                  </div>

                  {/* Interactive PCHIP SVG Curve */}
                  <ZoomCurveVisualizer
                    zoom={activeShapers.zoom}
                    liveTelemetry={liveZoomTelemetry}
                  />

                  {/* 1-Click Curve Presets */}
                  <div className="grid grid-cols-3 gap-1.5">
                    {ZOOM_PRESET_BUTTONS.map((p) => {
                      const active = activeShapers.zoom.presetId === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() =>
                            updateShapers({
                              zoom: {
                                ...ZOOM_CURVE_PRESETS[p.id],
                                referenceMode: activeShapers.zoom.referenceMode,
                                releaseClutchHold: activeShapers.zoom.releaseClutchHold,
                              },
                            })
                          }
                          className={`rounded-xl border px-2 py-1.5 text-left transition ${
                            active
                              ? "border-emerald-400/50 bg-emerald-500/16 text-white"
                              : "border-white/[0.09] bg-white/[0.025] text-white/70 hover:border-white/20 hover:text-white"
                          }`}
                        >
                          <div className="text-[10.5px] font-semibold">{p.label}</div>
                          <div className="font-mono text-[9.5px] text-white/50">{p.sub}</div>
                        </button>
                      );
                    })}
                  </div>

                  {/* 3 Crisp Breakpoint Sliders */}
                  <div className="space-y-2 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
                    <div>
                      <div className="flex items-center justify-between text-[10.5px]">
                        <span className="text-white/75">Small Pull (fine nudge)</span>
                        <span className="font-mono font-semibold text-emerald-300">
                          {Math.round(activeShapers.zoom.smallPullMult)}×
                        </span>
                      </div>
                      <input
                        aria-label="Small pull zoom multiplier"
                        type="range"
                        min={2}
                        max={40}
                        step={1}
                        value={Math.round(activeShapers.zoom.smallPullMult)}
                        onChange={(e) =>
                          updateZoom({
                            presetId: "custom",
                            smallPullMult: Number(e.target.value),
                          })
                        }
                        className="mt-1 h-1.5 w-full cursor-pointer accent-emerald-400"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-[10.5px]">
                        <span className="text-white/75">Head Width (~1.0 head)</span>
                        <span className="font-mono font-semibold text-emerald-300">
                          {Math.round(activeShapers.zoom.headWidthMult)}×
                        </span>
                      </div>
                      <input
                        aria-label="Head width zoom multiplier"
                        type="range"
                        min={5}
                        max={120}
                        step={1}
                        value={Math.round(activeShapers.zoom.headWidthMult)}
                        onChange={(e) =>
                          updateZoom({
                            presetId: "custom",
                            headWidthMult: Number(e.target.value),
                          })
                        }
                        className="mt-1 h-1.5 w-full cursor-pointer accent-emerald-400"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-[10.5px]">
                        <span className="text-white/75">Shoulder Width (~2.2 heads)</span>
                        <span className="font-mono font-semibold text-emerald-300">
                          {Math.round(activeShapers.zoom.shoulderWidthMult)}×
                        </span>
                      </div>
                      <input
                        aria-label="Shoulder width zoom multiplier"
                        type="range"
                        min={15}
                        max={400}
                        step={5}
                        value={Math.round(activeShapers.zoom.shoulderWidthMult)}
                        onChange={(e) =>
                          updateZoom({
                            presetId: "custom",
                            shoulderWidthMult: Number(e.target.value),
                          })
                        }
                        className="mt-1 h-1.5 w-full cursor-pointer accent-emerald-400"
                      />
                    </div>
                  </div>

                  {/* Pan Acceleration */}
                  <div className="space-y-1.5 pt-1">
                    <span className="text-[11.5px] font-medium text-white">
                      Pan &amp; Drag Acceleration
                    </span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {PAN_PRESET_BUTTONS.map((p) => {
                        const active = activeShapers.pan.presetId === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() =>
                              updateShapers({ pan: { ...PAN_CURVE_PRESETS[p.id] } })
                            }
                            className={`rounded-xl border px-2 py-1.5 text-left transition ${
                              active
                                ? "border-sky-400/45 bg-sky-500/16 text-white"
                                : "border-white/[0.09] bg-white/[0.025] text-white/70 hover:border-white/20 hover:text-white"
                            }`}
                          >
                            <div className="text-[10.5px] font-semibold">{p.label}</div>
                            <div className="text-[9px] text-white/45">{p.sub}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* Gaze & Head Steer */}
              {showGazeControls && (
                <div className="space-y-2 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-medium text-white">
                        Gaze Fixation Lock
                      </div>
                      <div className="text-[9.5px] text-white/45">
                        Freezes eye micro-jitter during dwell; snaps instantly on saccades
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        updateShapers({
                          gaze: {
                            ...activeShapers.gaze,
                            fixationLockEnabled: !activeShapers.gaze.fixationLockEnabled,
                          },
                        })
                      }
                      className={`shrink-0 rounded-lg border px-2.5 py-1 text-[10px] font-semibold ${
                        activeShapers.gaze.fixationLockEnabled
                          ? "border-emerald-400/45 bg-emerald-500/18 text-emerald-100"
                          : "border-white/12 bg-black/35 text-white/55"
                      }`}
                    >
                      {activeShapers.gaze.fixationLockEnabled ? "ON" : "OFF"}
                    </button>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="text-white/70">Head-Tilt Deadzone</span>
                      <span className="font-mono text-emerald-300">
                        {activeShapers.gaze.headSteerDeadzoneDeg.toFixed(1)}°
                      </span>
                    </div>
                    <input
                      aria-label="Head-steer deadzone degrees"
                      type="range"
                      min={0}
                      max={10}
                      step={0.5}
                      value={activeShapers.gaze.headSteerDeadzoneDeg}
                      onChange={(e) =>
                        updateShapers({
                          gaze: {
                            ...activeShapers.gaze,
                            headSteerDeadzoneDeg: Number(e.target.value),
                          },
                        })
                      }
                      className="mt-1 h-1.5 w-full cursor-pointer accent-emerald-400"
                    />
                  </div>
                </div>
              )}

              {/* Depth Poke Sensitivity */}
              {showDepthPoke && (
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="text-white/75">Depth-Poke Trigger</span>
                    <span className="font-mono text-emerald-300">
                      {activeShapers.depthPokeTrigger.toFixed(3)}
                    </span>
                  </div>
                  <input
                    aria-label="Depth-poke trigger threshold"
                    type="range"
                    min={0.04}
                    max={0.16}
                    step={0.005}
                    value={activeShapers.depthPokeTrigger}
                    onChange={(e) =>
                      updateShapers({ depthPokeTrigger: Number(e.target.value) })
                    }
                    className="mt-1 h-1.5 w-full cursor-pointer accent-emerald-400"
                  />
                </div>
              )}
            </section>
          )}
        </div>

      {/* Footer */}
      <div
        className={`flex items-center justify-between gap-2 border-t border-white/[0.08] bg-[#0B0E17] ${
          compact ? "px-3 py-2.5" : "px-4 py-3"
        }`}
      >
        {mode === "defaults" ? (
          <>
            <span className="inline-flex items-center gap-1 text-[10.5px] text-emerald-200/80">
              <Check size={12} /> Saved directly to Defaults
            </span>
            {onDone && (
              <button
                type="button"
                onClick={onDone}
                className="rounded-xl bg-white px-3.5 py-1.5 text-[11px] font-semibold text-[#07090F] hover:bg-emerald-300"
              >
                Done
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => tracker.revertSession()}
              className="inline-flex items-center gap-1 rounded-xl border border-white/12 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-white/75 hover:bg-white/10 hover:text-white"
            >
              <RotateCcw size={11} />
              Reset
            </button>
            <button
              type="button"
              onClick={handleSaveSession}
              className={`inline-flex items-center gap-1 rounded-xl px-3.5 py-1.5 text-[11px] font-semibold transition ${
                savedFlash
                  ? "bg-emerald-400 text-[#05080D]"
                  : "bg-white text-[#07090F] hover:bg-emerald-300"
              }`}
            >
              {savedFlash ? (
                <>
                  <Check size={11} /> Saved
                </>
              ) : (
                <>
                  <Star size={11} className="fill-current" /> Save Default
                </>
              )}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Slide-over wrapper for `ServingTunePanel` used in Sandbox & Defaults.
 * (In Gym, `ServingTunePanel` embeds directly into the non-blocking side-by-side Live Workbench Dock!)
 */
export function ServingTuneDrawer({
  open,
  onClose,
  mode = "session",
  categories,
  initialCategoryId,
  stackId = null,
  title,
}: ServingTuneDrawerProps) {
  const tracker = useSpatialTracker();
  const safeCategories: readonly CategoryId[] =
    categories.length > 0 ? categories : (["hands"] as const);
  const [focusedCatId, setFocusedCatId] = useState<CategoryId | undefined>(initialCategoryId);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const activeCatId =
    focusedCatId && safeCategories.includes(focusedCatId)
      ? focusedCatId
      : initialCategoryId && safeCategories.includes(initialCategoryId)
        ? initialCategoryId
        : safeCategories[0];
  const activeCat = getCategory(activeCatId);
  const targetStackId = stackId ?? tracker.session.activeStackId ?? tracker.activeConsumerStack.id;
  const targetStack =
    tracker.defaults.stacks.find((s) => s.id === targetStackId) ?? tracker.activeConsumerStack;
  const activeModelId =
    mode === "defaults"
      ? stackId
        ? resolveModelForStack(tracker.defaults, targetStack.id, activeCatId).modelId
        : (tracker.defaults.categoryDefaults[activeCatId] ?? activeCat?.defaultModelId ?? "")
      : (tracker.config.router[activeCatId]?.primaryEngineId ??
        tracker.defaults.categoryDefaults[activeCatId] ??
        "");

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title ?? "Tune Model & Feel"}
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[420px] flex-col border-l border-white/[0.12] bg-[#090C14] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <SlidersHorizontal size={13} className="text-emerald-300" />
              <h3 className="truncate text-[13.5px] font-semibold text-white">
                {title ?? "Tune Model & Feel"}
              </h3>
            </div>
            <p className="mt-0.5 truncate text-[10.5px] text-white/50">
              {activeCat?.name ?? activeCatId} · {getModelDisplayName(activeModelId, tracker.engines)}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close Tune drawer"
            onClick={onClose}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white"
          >
            <X size={15} />
          </button>
        </div>

        <ServingTunePanel
          mode={mode}
          categories={safeCategories}
          initialCategoryId={initialCategoryId}
          focusedCategoryId={activeCatId}
          onChangeFocusedCategory={setFocusedCatId}
          stackId={stackId}
          onDone={onClose}
        />
      </div>
    </div>
  );
}
