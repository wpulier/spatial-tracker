"use client";

import { useEffect, useRef, useState } from "react";
import {
  Check,
  Download,
  Loader2,
  Play,
  RotateCw,
  SlidersHorizontal,
  Star,
  Wrench,
} from "lucide-react";
import { isBackendEngineId } from "../core/engine-id";
import { getModelRuntimeTag, type CategoryDefinition } from "../core/registry";
import type {
  CategoryId,
  CategoryRoutingStatus,
  RouterEngineDescriptor,
} from "../protocol";
import {
  findDownloadSpecForModel,
  getModelLoadingPhase,
  isCustomModelId,
  isGatedSleepStatus,
} from "../runtime/model-loading-presenter";
import {
  getUnavailablePresentation,
  type UnavailablePresentation,
} from "../runtime/model-switch-controller";
import { getHumanEngineNameById } from "./human-labels";

export interface SandboxCategoryRowProps {
  category: CategoryDefinition;
  enabled: boolean;
  modelId: string;
  savedDefaultId: string;
  options: RouterEngineDescriptor[];
  engines: RouterEngineDescriptor[];
  status: CategoryRoutingStatus | undefined;
  running: boolean;
  serviceConnected: boolean;
  serviceState: string;
  bridgeLocalSupported: boolean;
  bridgeStarting: boolean;
  installingModelKey: string | null;
  effectiveStackMode: "solo" | "stack";
  onDemandActive?: boolean;
  onDemandVerb?: string;
  /** Live router slot lookup (prevents stale closure races after async weight downloads) */
  getLatestSlot: (catId: CategoryId) => { enabled?: boolean; primaryEngineId?: string } | undefined;
  onToggleRow: (catId: CategoryId, currentlyEnabled: boolean) => void;
  onSolo: (catId: CategoryId) => void;
  onSwitchModel: (catId: CategoryId, nextModelId: string) => void;
  onOpenTune: (catId: CategoryId) => void;
  onSaveDefault: (catId: CategoryId) => void;
  onInstallDownloadKey: (key: string) => Promise<{ ok: boolean; error?: string }>;
  onStartLocalService: () => Promise<unknown> | void;
  onRetryModel: (catId: CategoryId, modelId: string) => Promise<unknown> | void;
  onOpenHardwareModal: () => void;
}

function buildStandbyUnavailable(
  modelId: string,
  descriptor: RouterEngineDescriptor | undefined,
  serviceConnected: boolean,
  bridgeLocalSupported: boolean,
): UnavailablePresentation | null {
  if (!descriptor || descriptor.available) return null;
  if (isBackendEngineId(modelId) && !serviceConnected) {
    return {
      isNotLive: true,
      kind: "router-offline",
      pillBadge: "Not Live",
      headline: bridgeLocalSupported
        ? "Local Hub (:8770) is stopped"
        : "Requires Local Mac Hub (:8770)",
      hint: bridgeLocalSupported ? "Click Start :8770 or run `make`" : "Run `make` locally on your Mac",
    };
  }
  if (modelId === "backend:arkit-vmc-body" || modelId.startsWith("external:")) {
    return {
      isNotLive: true,
      kind: "awaiting-input",
      pillBadge: "Waiting",
      headline: "Waiting for external stream",
      hint: "Stream VMC/OSC packets to UDP :39539",
    };
  }
  return {
    isNotLive: true,
    kind: "setup-required",
    pillBadge: "Needs Setup",
    headline:
      descriptor.statusDetail ||
      (isCustomModelId(modelId)
        ? "Custom model artifact not found"
        : "Weights not installed yet on Local Hub (:8770)"),
    hint: "Download weights or open Models",
  };
}

/**
 * Tactile Sandbox Category Stacker row with crystal-clear model toggle & loading UX:
 * - Responds at 0ms with a clipped 2px burnt-tangerine sliding rail & real runtime phase copy
 * - Pulses #32b877 emerald for 450ms when the first verified live frame lands
 * - Surfaces inline 1-click Download (~MB), Start :8770, Retry, or Setup when a model is not live
 * - Syncs download concurrency with global `installingModelKey` and guards auto-retry against mid-download model switches
 */
export function SandboxCategoryRow({
  category,
  enabled,
  modelId,
  savedDefaultId,
  options,
  engines,
  status,
  running,
  serviceConnected,
  serviceState,
  bridgeLocalSupported,
  bridgeStarting,
  installingModelKey,
  effectiveStackMode,
  onDemandActive = false,
  onDemandVerb,
  getLatestSlot,
  onToggleRow,
  onSolo,
  onSwitchModel,
  onOpenTune,
  onSaveDefault,
  onInstallDownloadKey,
  onStartLocalService,
  onRetryModel,
  onOpenHardwareModal,
}: SandboxCategoryRowProps) {
  const isDefaultModel = modelId === savedDefaultId;
  const selectedDescriptor = options.find((o) => o.id === modelId);
  const downloadSpec = findDownloadSpecForModel(modelId);
  const isDownloadingThis = Boolean(downloadSpec && installingModelKey === downloadSpec.key);
  const isAnotherDownloading = Boolean(
    installingModelKey && (!downloadSpec || installingModelKey !== downloadSpec.key),
  );
  const isReconnecting =
    serviceState === "reconnecting" && isBackendEngineId(modelId);

  const isRoutingBusy =
    enabled &&
    running &&
    (status?.state === "switching" || status?.state === "warming");
  const isOnDemandRunning = Boolean(enabled && running && onDemandActive);
  const isActiveLoading =
    enabled && (isDownloadingThis || isRoutingBusy || isOnDemandRunning);

  const isGatedSleep =
    enabled && running && !isDownloadingThis && isGatedSleepStatus(status);
  const isOnDemandIdle =
    enabled &&
    running &&
    !isDownloadingThis &&
    !isOnDemandRunning &&
    !isGatedSleep &&
    status?.state === "on-demand";
  const isSim = enabled && running && !isDownloadingThis && status?.state === "simulated";

  const unavailPres: UnavailablePresentation | null =
    enabled && !isDownloadingThis
      ? running
        ? status?.state === "unavailable"
          ? getUnavailablePresentation(status, {
              serviceConnected,
              localSupported: bridgeLocalSupported,
            })
          : null
        : buildStandbyUnavailable(
            modelId,
            selectedDescriptor,
            serviceConnected,
            bridgeLocalSupported,
          )
      : null;

  const isNotLive = Boolean(unavailPres?.isNotLive);
  const isErrorFault =
    enabled &&
    running &&
    !isDownloadingThis &&
    (status?.state === "fallback" ||
      (status?.state === "unavailable" && !isNotLive));

  const runtimeLabel =
    status?.runtimeTag || getModelRuntimeTag(modelId, engines);
  const latMs =
    status?.latencyMs != null && status.latencyMs > 0
      ? Math.round(status.latencyMs)
      : null;

  // Per-row elapsed loading timer + 450ms emerald confirmation pulse when frame #1 lands
  const [elapsedMs, setElapsedMs] = useState(0);
  const [justLanded, setJustLanded] = useState(false);
  const [downloadErrState, setDownloadErrState] = useState<{
    modelId: string;
    message: string;
  } | null>(null);
  const downloadError =
    downloadErrState && downloadErrState.modelId === modelId
      ? downloadErrState.message
      : null;

  const wasLoadingRef = useRef<{ modelId: string } | null>(null);
  const loadingKey = isActiveLoading
    ? `${modelId}:${isDownloadingThis ? "dl" : (status?.epoch ?? 0)}:${isOnDemandRunning ? "od" : ""}`
    : "";

  useEffect(() => {
    if (!enabled) {
      wasLoadingRef.current = null;
      const t = window.setTimeout(() => {
        setElapsedMs(0);
        setJustLanded(false);
      }, 0);
      return () => window.clearTimeout(t);
    }

    if (isActiveLoading) {
      const sameModel = wasLoadingRef.current?.modelId === modelId;
      wasLoadingRef.current = { modelId };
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

    // Loading finished -> check if this exact model landed cleanly in "live"
    const prev = wasLoadingRef.current;
    wasLoadingRef.current = null;
    if (
      prev &&
      prev.modelId === modelId &&
      running &&
      status?.state === "live" &&
      status.requestedModelId === modelId
    ) {
      const startT = window.setTimeout(() => {
        setElapsedMs(0);
        setJustLanded(true);
      }, 0);
      const endT = window.setTimeout(() => setJustLanded(false), 450);
      return () => {
        window.clearTimeout(startT);
        window.clearTimeout(endT);
      };
    }

    const clearT = window.setTimeout(() => setElapsedMs(0), 0);
    return () => window.clearTimeout(clearT);
  }, [
    enabled,
    running,
    isActiveLoading,
    loadingKey,
    modelId,
    status?.state,
    status?.requestedModelId,
  ]);

  const loadingPhase = isActiveLoading
    ? getModelLoadingPhase({
        modelId,
        status,
        descriptor: selectedDescriptor,
        elapsedMs,
        isDownloading: isDownloadingThis,
        downloadSizeLabel: downloadSpec?.sizeLabel ?? null,
        isReconnecting,
        actionVerb: isOnDemandRunning ? onDemandVerb : undefined,
      })
    : null;

  const handleInlineDownload = async () => {
    if (!downloadSpec || !downloadSpec.downloadable || installingModelKey !== null) {
      return;
    }
    const targetModelId = modelId;
    setDownloadErrState(null);
    const res = await onInstallDownloadKey(downloadSpec.key);
    if (!res.ok) {
      setDownloadErrState({
        modelId: targetModelId,
        message: res.error || "Download failed",
      });
      return;
    }
    // Only auto-start the model if the user hasn't toggled off or switched away mid-download
    const latest = getLatestSlot(category.id);
    if (latest?.enabled && latest.primaryEngineId === targetModelId) {
      void onRetryModel(category.id, targetModelId);
    }
  };

  const canInlineDownload = Boolean(
    downloadSpec?.downloadable && serviceConnected,
  );
  const showRemediationStrip = Boolean(
    enabled &&
      !isActiveLoading &&
      (downloadError || isErrorFault || isNotLive),
  );

  const rowSurfaceClass = !enabled
    ? "border-[#2c2c2c] bg-[#202020] py-1.5 hover:border-[#555555]"
    : justLanded
      ? "border-[#32b877]/75 bg-[#1f2622] py-2"
      : isErrorFault
        ? "border-rose-400/45 bg-[#261e20] py-2"
        : isActiveLoading
          ? "border-[#ff7a2c]/65 bg-[#25211e] py-2"
          : isNotLive
            ? "border-amber-400/40 bg-[#24211c] py-2"
            : "border-[#ff7a2c] bg-[#23201e] py-2";

  const rowStateAttr = !enabled
    ? "off"
    : isDownloadingThis
      ? "downloading"
      : isActiveLoading
        ? loadingPhase?.kind ?? "warming"
        : justLanded
          ? "live-confirmed"
          : isErrorFault
            ? "error"
            : isNotLive
              ? unavailPres?.kind ?? "not-live"
              : !running
                ? "standby"
                : isGatedSleep
                  ? "gated-sleep"
                  : isOnDemandIdle
                    ? "on-demand"
                    : status?.state ?? "active";

  return (
    <div
      data-testid={`sandbox-cat-row-${category.id}`}
      data-row-state={rowStateAttr}
      className={`group relative overflow-hidden rounded-[6px] border px-2.5 transition-colors duration-150 ${rowSurfaceClass}`}
    >
      {/* Clipped 2px burnt-tangerine indeterminate loading rail along bottom edge */}
      {isActiveLoading && (
        <div
          aria-hidden="true"
          data-testid={`row-loading-rail-${category.id}`}
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-[#ff7a2c]/15"
        >
          <div className="st-shimmer-rail h-full rounded-full" />
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-pressed={enabled}
          onClick={() => onToggleRow(category.id, enabled)}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          {/* Tactile hardware switch */}
          <span
            aria-hidden="true"
            className={`relative inline-block h-[16px] w-[28px] shrink-0 rounded-[4px] transition-colors ${
              enabled ? "bg-[#ff7a2c]" : "bg-[#585858]"
            }`}
          >
            <span
              className={`absolute top-[2.5px] left-[2.5px] h-[11px] w-[11px] rounded-[2px] bg-[#e8e8e8] transition-transform ${
                enabled ? "translate-x-[12px]" : "translate-x-0"
              }`}
            />
          </span>
          <span
            className={`truncate text-[12.5px] transition ${
              enabled
                ? "font-semibold text-[#e8e8e8]"
                : "font-normal text-[#bbbbbb] group-hover:text-[#e8e8e8]"
            }`}
          >
            {category.shortName}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {effectiveStackMode === "stack" && (
            <button
              type="button"
              onClick={() => onSolo(category.id)}
              title={`Run ONLY ${category.name} (turns all others OFF)`}
              className="rounded-[3px] border border-[#333333] bg-[#242424] px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#aaaaaa] opacity-0 transition hover:border-[#ff7a2c] hover:text-[#ff7a2c] group-hover:opacity-100 focus-visible:opacity-100"
            >
              Solo
            </button>
          )}
          {enabled && (
            <span className="font-mono text-[10px] text-[#aaaaaa] tabular-nums">
              {isActiveLoading && loadingPhase ? (
                <span
                  data-testid={`row-loading-status-${category.id}`}
                  className="inline-flex items-center gap-1 text-[#ff7a2c]"
                >
                  <Loader2 size={10} className="shrink-0 animate-spin" />
                  <span>{loadingPhase.elapsedLabel || loadingPhase.shortBadge}</span>
                </span>
              ) : justLanded ? (
                <span
                  data-testid={`row-live-confirmed-${category.id}`}
                  className="inline-flex items-center gap-1 font-medium text-[#7ce2ad]"
                >
                  <Check size={10} className="shrink-0 text-[#32b877]" />
                  <span>{latMs !== null ? `${latMs} ms` : "Live"}</span>
                </span>
              ) : isErrorFault ? (
                <span className="text-rose-300" title={unavailPres?.headline}>
                  {status?.state === "fallback"
                    ? "Fallback"
                    : unavailPres?.pillBadge ?? "Error"}
                </span>
              ) : isNotLive && unavailPres ? (
                <span
                  className="text-amber-200"
                  title={`Not live (not a bug): ${unavailPres.headline}${unavailPres.hint ? ` · ${unavailPres.hint}` : ""}`}
                >
                  {unavailPres.pillBadge}
                </span>
              ) : !running ? (
                <span className="text-[#777777]">Standby</span>
              ) : isGatedSleep ? (
                <span className="inline-flex items-center gap-1 text-[#888888]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#666666]" />
                  Sleeping
                </span>
              ) : isOnDemandIdle ? (
                <span className="text-[#999999]">On demand</span>
              ) : isSim ? (
                <span className="text-amber-200">Sim</span>
              ) : status?.state === "live" ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#32b877]" />
                  <span>{latMs !== null ? `${latMs} ms` : "Live"}</span>
                </span>
              ) : latMs !== null ? (
                `${latMs} ms`
              ) : null}
            </span>
          )}
        </div>
      </div>

      {enabled && (
        <div className="mt-2 space-y-1.5 pl-[38px]">
          <div className="flex items-center gap-1">
            <select
              aria-label={`${category.name} model`}
              value={modelId}
              onChange={(e) => onSwitchModel(category.id, e.target.value)}
              className="h-6 min-w-0 flex-1 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-1.5 text-[11px] text-[#dddddd] outline-none hover:border-[#555555] focus:border-[#ff7a2c]"
            >
              {options.map((opt) => (
                <option key={opt.id} value={opt.id} className="bg-[#242424] text-[#e8e8e8]">
                  {opt.id === savedDefaultId ? "★ " : ""}
                  {getHumanEngineNameById(opt.id, engines)}
                  {!opt.available ? " (not live)" : ""}
                </option>
              ))}
            </select>

            <button
              type="button"
              title={`Tune serving parameters for ${category.name}`}
              onClick={() => onOpenTune(category.id)}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-1.5 text-[10px] text-[#aaaaaa] transition hover:border-[#555555] hover:text-[#e8e8e8]"
            >
              <SlidersHorizontal size={10} />
              Tune
            </button>

            {!isDefaultModel && (
              <button
                type="button"
                title={`Set as ${category.name} Default`}
                onClick={() => onSaveDefault(category.id)}
                className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-[4px] bg-[#ff7a2c] px-1.5 text-[10px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
              >
                <Star size={9} className="fill-current" />
                Default
              </button>
            )}
          </div>

          {/* Constant-height metadata / live loading phase line */}
          <div className="flex items-center justify-between gap-2 font-mono text-[9.5px] text-[#888888]">
            {isActiveLoading && loadingPhase ? (
              <>
                <span
                  data-testid={`row-loading-detail-${category.id}`}
                  className="truncate text-[#ff7a2c]"
                >
                  {loadingPhase.detailLine}
                </span>
                {runtimeLabel && (
                  <span className="shrink-0 text-[#777777]">{runtimeLabel}</span>
                )}
              </>
            ) : isGatedSleep ? (
              <>
                <span className="truncate text-[#888888]">
                  0% GPU · Waiting for recipe gate
                </span>
                <span className="shrink-0 text-[#666666]">{runtimeLabel}</span>
              </>
            ) : !running && !isNotLive ? (
              <>
                <span className="truncate text-[#888888]">
                  {runtimeLabel} · Ready when camera starts
                </span>
                {isDefaultModel && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[#777777]">
                    <Star size={8} className="fill-current" /> Default
                  </span>
                )}
              </>
            ) : (
              <>
                <span className="truncate text-[#ff7a2c]/90">
                  {runtimeLabel}
                  {isOnDemandIdle ? " · Trigger below" : ""}
                </span>
                {isDefaultModel && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[#777777]">
                    <Star size={8} className="fill-current" /> Default
                  </span>
                )}
              </>
            )}
          </div>

          {/* Compact 1-line inline recovery strip when weights/Hub/runtime need attention */}
          {showRemediationStrip && (
            <div
              data-testid={`row-remediation-${category.id}`}
              className="flex items-center justify-between gap-2 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1 text-[10px]"
            >
              {downloadError ? (
                <>
                  <span className="truncate text-rose-300" title={downloadError}>
                    {downloadError}
                  </span>
                  {canInlineDownload && (
                    <button
                      type="button"
                      disabled={isAnotherDownloading}
                      onClick={() => void handleInlineDownload()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[#444444] bg-[#242424] px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-[#e8e8e8] transition hover:border-[#ff7a2c] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <RotateCw size={9} />
                      Retry
                    </button>
                  )}
                </>
              ) : unavailPres?.kind === "router-offline" ? (
                <>
                  <span className="truncate text-amber-200/90">
                    {bridgeLocalSupported ? "Hub :8770 stopped" : "Requires local Hub (:8770)"}
                  </span>
                  {bridgeLocalSupported && (
                    <button
                      type="button"
                      disabled={bridgeStarting}
                      onClick={() => void onStartLocalService()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-[3px] bg-[#ff7a2c] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-[#1d1d1d] transition hover:opacity-90 disabled:opacity-50"
                    >
                      <Play size={8} className="fill-current" />
                      {bridgeStarting ? "Starting…" : "Start :8770"}
                    </button>
                  )}
                </>
              ) : unavailPres?.kind === "setup-required" ? (
                canInlineDownload && downloadSpec ? (
                  <>
                    <span className="truncate text-amber-200/90">
                      {isAnotherDownloading ? "Download queued…" : "Weights not downloaded"}
                    </span>
                    <button
                      type="button"
                      data-testid={`row-download-btn-${category.id}`}
                      disabled={isAnotherDownloading}
                      title={
                        isAnotherDownloading
                          ? "Another model download is in progress"
                          : `Download ${downloadSpec.rawSize} into Local Hub (:8770)`
                      }
                      onClick={() => void handleInlineDownload()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-[3px] bg-[#ff7a2c] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-[#1d1d1d] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Download size={9} />
                      Download ({downloadSpec.sizeLabel})
                    </button>
                  </>
                ) : (
                  <>
                    <span className="truncate text-amber-200/90" title={unavailPres.headline}>
                      {unavailPres.headline}
                    </span>
                    <button
                      type="button"
                      onClick={onOpenHardwareModal}
                      className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-amber-400/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-amber-200 transition hover:bg-amber-500/20"
                    >
                      <Wrench size={9} />
                      Setup…
                    </button>
                  </>
                )
              ) : unavailPres?.kind === "awaiting-input" ? (
                <span className="truncate text-[#aaaaaa]">
                  {unavailPres.headline}
                </span>
              ) : (
                <>
                  <span
                    className="truncate text-rose-300"
                    title={unavailPres?.headline || status?.reason || "Model error"}
                  >
                    {status?.state === "fallback"
                      ? "Fallback model active"
                      : unavailPres?.headline || "Model error"}
                  </span>
                  <button
                    type="button"
                    onClick={() => void onRetryModel(category.id, modelId)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-rose-400/40 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-rose-200 transition hover:bg-rose-500/20"
                  >
                    <RotateCw size={9} />
                    Retry
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
