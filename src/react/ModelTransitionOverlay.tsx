"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Check, Film, Loader2, Play, PowerOff, Radio, RotateCw, SlidersHorizontal, Wrench } from "lucide-react";
import type { CategoryId, CategoryRoutingStatus } from "../protocol";
import { getModelLoadingPhase } from "../runtime/model-loading-presenter";
import { getUnavailablePresentation } from "../runtime/model-switch-controller";
import { isBackendEngineId } from "../core/engine-id";
import { getHumanEngineNameById } from "./human-labels";
import { useSpatialTracker } from "./provider";

/** Suppress stage HUD flashing for ultra-fast warm swaps (e.g. Apple Vision ANE < 160ms). */
const STAGE_BUSY_GRACE_MS = 160;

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
  const [graceElapsedKey, setGraceElapsedKey] = useState<string | null>(null);
  const [liveFlash, setLiveFlash] = useState<{ label: string; latencyMs: number | null } | null>(null);
  const prevBusyModelRef = useRef<{ cat: string; modelId: string; name: string; shownOnStage: boolean } | null>(null);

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
      // Prioritize a model actively warming/compiling over one still in initial switching
      const chosen = busy.find((e) => e.status.state === "warming") ?? busy[0];
      const p = chosen.status;
      const isReconnectingRouter =
        tracker.serviceState === "reconnecting" && isBackendEngineId(p.requestedModelId);
      return {
        kind: "busy",
        cat: chosen.cat,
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
  const busyBypassGrace = Boolean(isBusy && notice.actionVerb);
  const busyKey = isBusy ? `${busyCat}:${busyModelId}:${notice.primary.epoch}` : "";
  const showBusyOnStage = Boolean(
    isBusy && (busyBypassGrace || graceElapsedKey === busyKey),
  );

  // Keep latest routingStatus in a ref (updated before the main transition effect below)
  // so 60fps telemetry object churn NEVER resets the 160ms grace timer, 150ms elapsed ticker, or 500ms liveFlash!
  const routingStatusRef = useRef(tracker.summary.routingStatus);
  useEffect(() => {
    routingStatusRef.current = tracker.summary.routingStatus;
  }, [tracker.summary.routingStatus]);

  // Smooth elapsed-second counter ONLY while busy + 160ms anti-flicker grace + 500ms emerald confirmation when visible load lands
  useEffect(() => {
    if (!tracker.running) {
      prevBusyModelRef.current = null;
      const t = window.setTimeout(() => {
        setElapsedMs(0);
        setGraceElapsedKey(null);
        setLiveFlash(null);
      }, 0);
      return () => window.clearTimeout(t);
    }

    if (isBusy && busyModelId) {
      const sameModel =
        prevBusyModelRef.current?.cat === busyCat &&
        prevBusyModelRef.current?.modelId === busyModelId;
      const alreadyShown = Boolean(
        busyBypassGrace || (sameModel && prevBusyModelRef.current?.shownOnStage),
      );
      prevBusyModelRef.current = {
        cat: busyCat,
        modelId: busyModelId,
        name: busyModelName,
        shownOnStage: alreadyShown,
      };
      const resetT = sameModel
        ? null
        : window.setTimeout(() => {
            setElapsedMs(0);
            setLiveFlash(null);
            if (!busyBypassGrace) setGraceElapsedKey(null);
          }, 0);
      const graceT = alreadyShown
        ? window.setTimeout(() => setGraceElapsedKey(busyKey), 0)
        : window.setTimeout(() => {
            if (prevBusyModelRef.current?.modelId === busyModelId) {
              prevBusyModelRef.current.shownOnStage = true;
            }
            setGraceElapsedKey(busyKey);
          }, STAGE_BUSY_GRACE_MS);
      const tickId = window.setInterval(() => {
        setElapsedMs((prev) => prev + 150);
      }, 150);
      return () => {
        if (resetT !== null) window.clearTimeout(resetT);
        window.clearTimeout(graceT);
        window.clearInterval(tickId);
      };
    }

    // Just finished being busy -> only flash stage confirmation if the user saw the stage loading state
    const prev = prevBusyModelRef.current;
    prevBusyModelRef.current = null;
    if (prev && prev.cat && prev.shownOnStage) {
      const landed = routingStatusRef.current[prev.cat];
      if (landed && landed.state === "live" && landed.requestedModelId === prev.modelId) {
        const lat = landed.latencyMs != null && landed.latencyMs > 0 ? Math.round(landed.latencyMs) : null;
        const startT = window.setTimeout(() => {
          setElapsedMs(0);
          setGraceElapsedKey(null);
          setLiveFlash({ label: prev.name, latencyMs: lat });
        }, 0);
        const endT = window.setTimeout(() => setLiveFlash(null), 500);
        return () => {
          window.clearTimeout(startT);
          window.clearTimeout(endT);
        };
      }
    }
    const clearT = window.setTimeout(() => {
      setElapsedMs(0);
      setGraceElapsedKey(null);
    }, 0);
    return () => window.clearTimeout(clearT);
  }, [
    tracker.running,
    isBusy,
    busyBypassGrace,
    busyKey,
    busyCat,
    busyModelId,
    busyModelName,
  ]);

  if (!tracker.running) return null;

  // Brief emerald confirmation pill right after a visible swap finishes
  if (!notice && liveFlash) {
    return (
      <div
        data-testid="model-transition-overlay"
        data-transition-state="live-confirmed"
        className={`pointer-events-none absolute ${posClass} z-20 inline-flex items-center gap-1.5 rounded-[4px] border border-[#32b877]/55 bg-[#1d1d1d]/92 px-2.5 py-1 font-mono text-[10px] font-medium text-[#e8e8e8] shadow-[0_8px_22px_rgba(0,0,0,0.5)] backdrop-blur-md ${className}`}
      >
        <Check size={11} className="shrink-0 text-[#32b877]" />
        <span className="max-w-[160px] truncate">{liveFlash.label}</span>
        <span className="text-[#7ce2ad] tabular-nums">
          {liveFlash.latencyMs !== null ? `· ${liveFlash.latencyMs}ms` : "· Live"}
        </span>
      </div>
    );
  }

  if (!notice) return null;

  if (notice.kind === "busy") {
    if (!showBusyOnStage) return null;

    const isSwitching = notice.primary.state === "switching";
    const isReconnecting = notice.actionVerb === "Reconnecting";
    const descriptor = tracker.engines.find((e) => e.id === notice.primary.requestedModelId);
    const phase = getModelLoadingPhase({
      modelId: notice.primary.requestedModelId,
      status: notice.primary,
      descriptor,
      elapsedMs,
      isReconnecting,
      actionVerb: isReconnecting ? undefined : notice.actionVerb,
    });
    const extraLabel = notice.extraBusyCount > 0 ? ` +${notice.extraBusyCount}` : "";
    const verb =
      notice.actionVerb ??
      (phase.kind === "downloading"
        ? "Downloading"
        : phase.kind === "compiling"
          ? "Compiling"
          : isSwitching
            ? "Switching"
            : "Warming");

    return (
      <>
        {/* Subtle non-blocking Direction B warm-tangerine top shimmer rail */}
        <div
          aria-hidden="true"
          data-testid="stage-loading-rail"
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[2px] overflow-hidden bg-[#ff7a2c]/15"
        >
          <div className="st-shimmer-rail h-full w-1/2 animate-pulse rounded-full bg-gradient-to-r from-transparent via-[#ff7a2c] to-transparent" />
        </div>

        <div
          data-testid="model-transition-overlay"
          data-transition-state={notice.primary.state}
          className={`pointer-events-none absolute ${posClass} z-20 inline-flex max-w-[min(92%,380px)] items-center gap-1.5 rounded-[4px] border border-[#ff7a2c]/50 bg-[#1d1d1d]/92 px-2.5 py-1 font-mono text-[10px] font-medium text-[#e8e8e8] shadow-[0_8px_22px_rgba(0,0,0,0.52)] backdrop-blur-md ${className}`}
        >
          <Loader2 size={11} className="shrink-0 animate-spin text-[#ff7a2c]" />
          <span className="truncate">
            {verb} {notice.modelName}
            {extraLabel}
          </span>
          {!compact && notice.runtimeTag && (
            <span className="shrink-0 rounded-[3px] bg-[#2c2c2c] px-1 py-0.2 text-[9px] text-[#cccccc]">
              {notice.runtimeTag}
            </span>
          )}
          {!compact && phase.stageHint && (
            <span className="shrink-0 text-[#aaaaaa]">· {phase.stageHint}</span>
          )}
          {phase.elapsedLabel && (
            <span className="shrink-0 text-[#ff7a2c] tabular-nums">
              · {phase.elapsedLabel}
            </span>
          )}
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
      ? "border-[#444444] bg-[#1d1d1d]/94 text-[#dddddd]"
      : pres.isNotLive
        ? "border-amber-400/45 bg-[#1d1d1d]/94 text-amber-100"
        : "border-rose-400/45 bg-[#1d1d1d]/94 text-rose-100";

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
        className={`absolute ${posClass} z-20 inline-flex max-w-[min(94%,460px)] items-center gap-1.5 rounded-[4px] border px-2.5 py-1 text-[10px] font-medium shadow-[0_10px_28px_rgba(0,0,0,0.55)] backdrop-blur-md ${containerTone} ${className}`}
      >
        {isRouterOffline ? (
          <PowerOff size={11} className="shrink-0 text-amber-300" />
        ) : isSetupRequired ? (
          <Wrench size={11} className="shrink-0 text-amber-300" />
        ) : isAwaitingInput ? (
          <Radio size={11} className="shrink-0 text-[#aaaaaa]" />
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
              className="inline-flex shrink-0 items-center gap-0.5 rounded-[3px] bg-[#ff7a2c] px-2 py-0.5 text-[9.5px] font-semibold text-[#1d1d1d] hover:opacity-90 disabled:opacity-50"
            >
              <Play size={8} />
              {tracker.bridgeStarting ? "Starting…" : "Start :8770"}
            </button>
            <button
              type="button"
              onClick={() => void tracker.retryCategoryModel(notice.cat, notice.primary.requestedModelId)}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-[3px] border border-[#444444] bg-[#2a2a2a] px-2 py-0.5 text-[9.5px] font-medium text-[#e8e8e8] hover:border-[#666666]"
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
                className="inline-flex shrink-0 items-center gap-0.5 rounded-[3px] border border-[#444444] bg-[#2a2a2a] px-2 py-0.5 text-[9.5px] font-medium text-[#e8e8e8] hover:border-[#666666]"
              >
                <RotateCw size={8} />
                Retry
              </button>
            )}
            {onOpenHardwareModal && (
              <button
                type="button"
                onClick={onOpenHardwareModal}
                className={`inline-flex shrink-0 items-center gap-0.5 rounded-[3px] px-2 py-0.5 text-[9.5px] font-medium ${
                  isSetupRequired
                    ? "bg-[#ff7a2c] font-semibold text-[#1d1d1d] hover:opacity-90"
                    : "border border-[#444444] bg-[#2a2a2a] text-[#e8e8e8] hover:border-[#666666]"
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
        className={`pointer-events-none absolute ${posClass} z-20 inline-flex max-w-[min(90%,280px)] items-center gap-1.5 rounded-[4px] border border-amber-400/45 bg-[#1d1d1d]/92 px-2.5 py-1 font-mono text-[10px] font-medium text-amber-100 backdrop-blur-md ${className}`}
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
      className={`pointer-events-none absolute ${posClass} z-20 inline-flex items-center gap-1.5 rounded-[4px] border border-amber-400/35 bg-[#1d1d1d]/90 px-2.5 py-0.5 font-mono text-[10px] font-medium text-amber-200 backdrop-blur-md ${className}`}
    >
      <Film size={10} className="shrink-0 text-amber-300" />
      <span>Demo Clip · Synthetic</span>
    </div>
  );
}
