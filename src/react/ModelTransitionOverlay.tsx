"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Check, Film, Loader2, Play, PowerOff, Radio, RotateCw, SlidersHorizontal, Wrench } from "lucide-react";
import type { CategoryId, CategoryRoutingStatus } from "../protocol";
import { getUnavailablePresentation } from "../runtime/model-switch-controller";
import { isBackendEngineId } from "../core/engine-id";
import { getHumanEngineNameById } from "./human-labels";
import { useSpatialTracker } from "./provider";

export interface ModelTransitionOverlayProps {
  /** Limit transition monitoring to specific categories (defaults to all enabled router categories) */
  categories?: readonly CategoryId[];
  /** Compact mode for small PiP cards (e.g. /motor overlay) */
  compact?: boolean;
  /** Corner placement (use `"top-left"` on 3D Avatar stages to stay clear of top-right 3D controls) */
  position?: "top-right" | "top-left";
  /** Optional callback to open the Models & Hardware modal directly from an unavailable notice */
  onOpenHardwareModal?: () => void;
  className?: string;
}

interface ResolvedNotice {
  kind: "busy" | "unavailable" | "fallback" | "simulated";
  cat: CategoryId;
  primary: CategoryRoutingStatus;
  extraBusyCount: number;
  modelName: string;
  actualModelName: string | null;
  runtimeTag: string;
  actionVerb?: string;
}

/**
 * Shared, non-blocking model-switching & loading transition overlay.
 *
 * - Completely invisible (`null`) during steady-state `live` or idle `on-demand` operation (0% clutter)
 * - Shows a calm top shimmer bar + crisp model-loading pill with live elapsed seconds during swaps/cold loads/queries
 * - Flashes a brief 420ms emerald confirmation pill when the first verified live frame arrives
 * - Surfaces honest remediation actions (`Start :8770`, `Retry`, `Models`) when unavailable
 */
export function ModelTransitionOverlay({
  categories,
  compact = false,
  position = "top-right",
  onOpenHardwareModal,
  className = "",
}: ModelTransitionOverlayProps) {
  const tracker = useSpatialTracker();
  const posClass = position === "top-left" ? "top-2.5 left-2.5" : "top-2.5 right-2.5";
  const [elapsedMs, setElapsedMs] = useState(0);
  const [liveFlash, setLiveFlash] = useState<{ label: string; latencyMs: number | null } | null>(null);
  const prevBusyModelRef = useRef<{ cat: string; modelId: string; name: string } | null>(null);

  const trackedCategories = useMemo<CategoryId[]>(() => {
    if (categories && categories.length > 0) {
      return categories.filter((c) => {
        const forcePre = c === "preprocess" && tracker.config.calibration.darkRoomBoost;
        return Boolean(tracker.config.router[c]?.enabled || forcePre);
      });
    }
    return Object.entries(tracker.config.router)
      .filter(([cat, slot]) => Boolean(slot?.enabled || (cat === "preprocess" && tracker.config.calibration.darkRoomBoost)))
      .map(([cat]) => cat);
  }, [categories, tracker.config.router, tracker.config.calibration.darkRoomBoost]);

  const activeEntries = useMemo(() => {
    const rs = tracker.summary.routingStatus;
    return trackedCategories
      .map((cat) => ({ cat, status: rs[cat] }))
      .filter((item): item is { cat: CategoryId; status: CategoryRoutingStatus } => Boolean(item.status));
  }, [trackedCategories, tracker.summary.routingStatus]);

  const notice: ResolvedNotice | null = (() => {
    if (!tracker.running) return null;

    // Surface explicit on-demand MLX / WebGPU action loading cleanly while running
    const onDemandChecks: Array<{ cat: CategoryId; loading: boolean; verb: string }> = [
      { cat: "grounding", loading: tracker.groundingLoading, verb: "Locating" },
      { cat: "scene3d", loading: tracker.scene3dLoading, verb: "Capturing 3D" },
      { cat: "semantics", loading: tracker.vlmLoading, verb: "Querying" },
    ];
    for (const chk of onDemandChecks) {
      if (!chk.loading || !trackedCategories.includes(chk.cat)) continue;
      const reqId = tracker.config.router[chk.cat]?.primaryEngineId ?? "";
      const existing = tracker.summary.routingStatus[chk.cat];
      return {
        kind: "busy",
        cat: chk.cat,
        primary: existing ?? {
          requestedModelId: reqId,
          actualModelId: null,
          runtimeTag: "AI",
          state: "warming",
          epoch: 0,
          framesFromModel: 0,
          latencyMs: null,
        },
        extraBusyCount: 0,
        modelName: getHumanEngineNameById(reqId, tracker.engines),
        actualModelName: null,
        runtimeTag: existing?.runtimeTag ?? "AI",
        actionVerb: chk.verb,
      };
    }

    if (activeEntries.length === 0) return null;

    const busy = activeEntries.filter(
      (e) => e.status.state === "switching" || e.status.state === "warming",
    );
    if (busy.length > 0) {
      const p = busy[0].status;
      const isReconnectingRouter =
        tracker.serviceState === "reconnecting" && isBackendEngineId(p.requestedModelId);
      return {
        kind: "busy",
        cat: busy[0].cat,
        primary: p,
        extraBusyCount: busy.length - 1,
        modelName: getHumanEngineNameById(p.requestedModelId, tracker.engines),
        actualModelName: null,
        runtimeTag: p.runtimeTag,
        actionVerb: isReconnectingRouter ? "Reconnecting" : undefined,
      };
    }

    const unavail = activeEntries.find((e) => e.status.state === "unavailable");
    if (unavail) {
      const p = unavail.status;
      return {
        kind: "unavailable",
        cat: unavail.cat,
        primary: p,
        extraBusyCount: 0,
        modelName: getHumanEngineNameById(p.requestedModelId, tracker.engines),
        actualModelName: null,
        runtimeTag: p.runtimeTag,
      };
    }

    const fallback = activeEntries.find((e) => e.status.state === "fallback");
    if (fallback) {
      const p = fallback.status;
      return {
        kind: "fallback",
        cat: fallback.cat,
        primary: p,
        extraBusyCount: 0,
        modelName: getHumanEngineNameById(p.requestedModelId, tracker.engines),
        actualModelName: p.actualModelId
          ? getHumanEngineNameById(p.actualModelId, tracker.engines)
          : null,
        runtimeTag: p.runtimeTag,
      };
    }

    if (!compact) {
      const sim = activeEntries.find((e) => e.status.state === "simulated");
      if (sim) {
        const p = sim.status;
        return {
          kind: "simulated",
          cat: sim.cat,
          primary: p,
          extraBusyCount: 0,
          modelName: getHumanEngineNameById(p.requestedModelId, tracker.engines),
          actualModelName: null,
          runtimeTag: "Demo",
        };
      }
    }

    return null;
  })();

  const isBusy = notice?.kind === "busy";
  const busyCat = isBusy ? notice.cat : "";
  const busyModelId = isBusy ? notice.primary.requestedModelId : "";
  const busyModelName = isBusy ? notice.modelName : "";
  const busyKey = isBusy ? `${busyCat}:${busyModelId}:${notice.primary.epoch}` : "";

  // Smooth elapsed-second counter ONLY while busy + 420ms emerald "Live" confirmation when swap lands
  useEffect(() => {
    if (!tracker.running) {
      prevBusyModelRef.current = null;
      const t = window.setTimeout(() => {
        setElapsedMs(0);
        setLiveFlash(null);
      }, 0);
      return () => window.clearTimeout(t);
    }

    if (isBusy && busyModelId) {
      const sameModel =
        prevBusyModelRef.current?.cat === busyCat &&
        prevBusyModelRef.current?.modelId === busyModelId;
      prevBusyModelRef.current = {
        cat: busyCat,
        modelId: busyModelId,
        name: busyModelName,
      };
      const resetT = sameModel ? null : window.setTimeout(() => setElapsedMs(0), 0);
      const tickId = window.setInterval(() => {
        setElapsedMs((prev) => prev + 150);
      }, 150);
      return () => {
        if (resetT !== null) window.clearTimeout(resetT);
        window.clearInterval(tickId);
      };
    }

    // Just finished being busy -> check if the previously busy model is now live!
    const prev = prevBusyModelRef.current;
    prevBusyModelRef.current = null;
    if (prev && prev.cat) {
      const landed = tracker.summary.routingStatus[prev.cat];
      if (landed && landed.state === "live" && landed.requestedModelId === prev.modelId) {
        const lat = landed.latencyMs != null && landed.latencyMs > 0 ? Math.round(landed.latencyMs) : null;
        const startT = window.setTimeout(() => {
          setElapsedMs(0);
          setLiveFlash({ label: prev.name, latencyMs: lat });
        }, 0);
        const endT = window.setTimeout(() => setLiveFlash(null), 420);
        return () => {
          window.clearTimeout(startT);
          window.clearTimeout(endT);
        };
      }
    }
    const clearT = window.setTimeout(() => setElapsedMs(0), 0);
    return () => window.clearTimeout(clearT);
  }, [tracker.running, isBusy, busyKey, busyCat, busyModelId, busyModelName, tracker.summary.routingStatus]);

  if (!tracker.running) return null;

  // Brief emerald confirmation pill right after a real swap finishes
  if (!notice && liveFlash) {
    return (
      <div
        data-testid="model-transition-overlay"
        data-transition-state="live-confirmed"
        className={`pointer-events-none absolute ${posClass} z-20 inline-flex items-center gap-1.5 rounded-full border border-emerald-400/45 bg-emerald-950/82 px-2.5 py-1 font-mono text-[10px] font-semibold text-emerald-100 shadow-[0_8px_24px_rgba(0,0,0,0.45)] backdrop-blur-xl ${className}`}
      >
        <Check size={11} className="shrink-0 text-emerald-300" />
        <span className="max-w-[160px] truncate">{liveFlash.label}</span>
        <span className="text-emerald-300/85">
          {liveFlash.latencyMs !== null ? `· ${liveFlash.latencyMs}ms` : "· Live"}
        </span>
      </div>
    );
  }

  if (!notice) return null;

  if (notice.kind === "busy") {
    const isSwitching = notice.primary.state === "switching";
    const secLabel = elapsedMs >= 500 ? ` · ${(elapsedMs / 1000).toFixed(1)}s` : "";
    const extraLabel = notice.extraBusyCount > 0 ? ` +${notice.extraBusyCount}` : "";
    const verb = notice.actionVerb ?? (isSwitching ? "Switching" : "Loading");

    return (
      <>
        {/* Subtle non-blocking top shimmer line */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[2px] overflow-hidden bg-sky-400/15"
        >
          <div className="h-full w-1/2 animate-pulse rounded-full bg-gradient-to-r from-transparent via-sky-400 to-emerald-300" />
        </div>

        <div
          data-testid="model-transition-overlay"
          data-transition-state={notice.primary.state}
          className={`pointer-events-none absolute ${posClass} z-20 inline-flex max-w-[min(90%,310px)] items-center gap-1.5 rounded-full border border-sky-400/38 bg-[#07111F]/88 px-2.5 py-1 font-mono text-[10px] font-medium text-sky-100 shadow-[0_10px_28px_rgba(0,0,0,0.52)] backdrop-blur-xl ${className}`}
        >
          <Loader2 size={11} className="shrink-0 animate-spin text-sky-300" />
          <span className="truncate">
            {verb} {notice.modelName}
            {extraLabel}
          </span>
          {!compact && notice.runtimeTag && (
            <span className="shrink-0 rounded bg-sky-400/15 px-1 py-0.2 text-[9px] text-sky-200/90">
              {notice.runtimeTag}
            </span>
          )}
          {secLabel && <span className="shrink-0 text-sky-300/80 tabular-nums">{secLabel}</span>}
        </div>
      </>
    );
  }

  if (notice.kind === "unavailable") {
    const pres = getUnavailablePresentation(notice.primary, {
      serviceConnected: tracker.serviceConnected,
      localSupported: tracker.bridgeLocalSupported,
    });
    const isRouterOffline = pres.kind === "router-offline";
    const isSetupRequired = pres.kind === "setup-required";
    const isAwaitingInput = pres.kind === "awaiting-input";
    const showStartRouter =
      !compact &&
      isRouterOffline &&
      !tracker.serviceConnected &&
      tracker.bridgeLocalSupported &&
      isBackendEngineId(notice.primary.requestedModelId);

    const containerTone = isAwaitingInput
      ? "border-indigo-400/35 bg-[#0D1020]/90 text-indigo-100"
      : pres.isNotLive
        ? "border-amber-400/40 bg-[#1B1407]/92 text-amber-100"
        : "border-rose-400/40 bg-rose-950/88 text-rose-100";

    const tooltipText = [
      pres.isNotLive ? `${notice.modelName} is not live (not a bug)` : `${notice.modelName} error`,
      pres.headline,
      pres.hint ?? "",
    ]
      .filter(Boolean)
      .join(" — ");

    return (
      <div
        data-testid="model-transition-overlay"
        data-transition-state={pres.isNotLive ? pres.kind : "unavailable"}
        title={tooltipText}
        className={`absolute ${posClass} z-20 inline-flex max-w-[min(94%,460px)] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-medium shadow-[0_10px_28px_rgba(0,0,0,0.55)] backdrop-blur-xl ${containerTone} ${className}`}
      >
        {isRouterOffline ? (
          <PowerOff size={11} className="shrink-0 text-amber-300" />
        ) : isSetupRequired ? (
          <Wrench size={11} className="shrink-0 text-amber-300" />
        ) : isAwaitingInput ? (
          <Radio size={11} className="shrink-0 text-indigo-300" />
        ) : (
          <AlertCircle size={11} className="shrink-0 text-rose-300" />
        )}
        <span className="truncate">
          {pres.isNotLive ? (
            <>
              <strong className="font-semibold">{notice.modelName}</strong>
              {" · "}
              {pres.headline}
              {!compact && pres.hint && !showStartRouter ? ` · ${pres.hint}` : ""}
            </>
          ) : (
            <>
              {notice.modelName}: {pres.headline}
            </>
          )}
        </span>
        {showStartRouter ? (
          <>
            <button
              type="button"
              disabled={tracker.bridgeStarting}
              onClick={() => void tracker.startLocalService()}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-400 px-2 py-0.5 text-[9.5px] font-semibold text-[#05080D] hover:bg-emerald-300 disabled:opacity-50"
            >
              <Play size={8} />
              {tracker.bridgeStarting ? "Starting…" : "Start :8770"}
            </button>
            <button
              type="button"
              onClick={() => void tracker.retryCategoryModel(notice.cat, notice.primary.requestedModelId)}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-white/20 bg-white/10 px-2 py-0.5 text-[9.5px] font-medium text-white hover:bg-white/20"
            >
              <RotateCw size={8} />
              Retry
            </button>
          </>
        ) : !compact ? (
          <>
            {!isSetupRequired && (
              <button
                type="button"
                onClick={() => void tracker.retryCategoryModel(notice.cat, notice.primary.requestedModelId)}
                className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-white/20 bg-white/10 px-2 py-0.5 text-[9.5px] font-medium text-white hover:bg-white/20"
              >
                <RotateCw size={8} />
                Retry
              </button>
            )}
            {onOpenHardwareModal && (
              <button
                type="button"
                onClick={onOpenHardwareModal}
                className={`inline-flex shrink-0 items-center gap-0.5 rounded-full px-2 py-0.5 text-[9.5px] font-medium ${
                  isSetupRequired
                    ? "bg-amber-300 font-semibold text-[#0B0E17] hover:bg-amber-200"
                    : "border border-white/20 bg-white/10 text-white hover:bg-white/20"
                }`}
              >
                <SlidersHorizontal size={8} />
                {isSetupRequired ? "Setup / Models" : "Models"}
              </button>
            )}
          </>
        ) : null}
      </div>
    );
  }

  if (notice.kind === "fallback") {
    return (
      <div
        data-testid="model-transition-overlay"
        data-transition-state="fallback"
        className={`pointer-events-none absolute ${posClass} z-20 inline-flex max-w-[min(90%,280px)] items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-950/84 px-2.5 py-1 font-mono text-[10px] font-medium text-amber-100 backdrop-blur-xl ${className}`}
      >
        <AlertCircle size={10} className="shrink-0 text-amber-300" />
        <span className="truncate">
          Fallback: {notice.actualModelName ?? notice.modelName}
        </span>
      </div>
    );
  }

  // Simulated procedural Demo Clip notice
  return (
    <div
      data-testid="model-transition-overlay"
      data-transition-state="simulated"
      title="Procedural demo clip uses synthetic hand/face/pose motion. Switch to Webcam or Rec 6s Clip to test live model weights."
      className={`pointer-events-none absolute ${posClass} z-20 inline-flex items-center gap-1.5 rounded-full border border-amber-400/32 bg-amber-950/76 px-2.5 py-0.5 font-mono text-[10px] font-medium text-amber-200 backdrop-blur-xl ${className}`}
    >
      <Film size={10} className="shrink-0 text-amber-300" />
      <span>Demo Clip · Synthetic</span>
    </div>
  );
}
