"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, PowerOff, Radio, Sparkles, Star, Wrench } from "lucide-react";
import type { CategoryRoutingStatus, RouterEngineDescriptor } from "../protocol";
import { getModelLoadingPhase } from "../runtime/model-loading-presenter";
import { getUnavailablePresentation } from "../runtime/model-switch-controller";
import { getHumanEngineNameById } from "./human-labels";

export interface VerifiedModelPillProps {
  modelId: string;
  descriptor?: RouterEngineDescriptor;
  engines: RouterEngineDescriptor[];
  routingStatus?: CategoryRoutingStatus;
  serviceConnected?: boolean;
  localSupported?: boolean;
  selected?: boolean;
  isDefault?: boolean;
  isPinned?: boolean;
  disabled?: boolean;
  compact?: boolean;
  onClick?: () => void;
}

function runtimeShortBadge(descriptor?: RouterEngineDescriptor, runtimeTag?: string): string {
  const tag = runtimeTag || descriptor?.runtimeTag;
  if (tag) {
    if (tag.toLowerCase().includes("ane") || tag.toLowerCase().includes("apple")) return "ANE";
    if (tag.toLowerCase().includes("coreml")) return "CoreML";
    if (tag.toLowerCase().includes("webgpu")) return "WebGPU";
    if (tag.toLowerCase().includes("wasm")) return "WASM";
    if (tag.toLowerCase().includes("onnx")) return "ONNX";
    if (tag.toLowerCase().includes("cv") || tag.toLowerCase().includes("opencv")) return "CV";
    if (tag.toLowerCase().includes("ts") || tag.toLowerCase().includes("browser")) return "Browser";
    return tag.slice(0, 8);
  }
  if (descriptor?.runtime === "apple-vision-ane") return "ANE";
  if (descriptor?.runtime === "coreml-native" || descriptor?.runtime === "coreml-ep") return "CoreML";
  if (descriptor?.runtime === "mlx") return "MLX";
  if (descriptor?.runtime === "onnx") return "ONNX";
  if (descriptor?.runtime === "opencv") return "CV";
  if (descriptor?.runtime === "external") return "Custom";
  return "Browser";
}

/**
 * Calm, trustworthy model selector pill (Guardrail #3):
 * - Displays static model name + runtime badge + latency (`Apple Vision · ANE · 8ms`)
 * - Briefly pulses a subtle 300ms emerald confirmation ring when a real epoch swap completes
 * - Shows `Loading…` / `Simulated` / `Fallback` / `Unavailable` ONLY when active
 * - Keeps `framesFromModel` strictly in hover tooltip (zero ticking counters on visible UI)
 */
export function VerifiedModelPill({
  modelId,
  descriptor,
  engines,
  routingStatus,
  serviceConnected,
  localSupported,
  selected = false,
  isDefault = false,
  isPinned = false,
  disabled = false,
  compact = false,
  onClick,
}: VerifiedModelPillProps) {
  const label = descriptor?.shortLabel || getHumanEngineNameById(modelId, engines);
  const matchesSelected =
    selected && routingStatus && routingStatus.requestedModelId === modelId;
  const state = matchesSelected ? routingStatus.state : null;
  const latencyMs =
    matchesSelected && routingStatus.latencyMs != null && routingStatus.latencyMs > 0
      ? Math.round(routingStatus.latencyMs)
      : descriptor?.avgLatencyMs != null && descriptor.avgLatencyMs > 0
        ? Math.round(descriptor.avgLatencyMs)
        : null;
  const runtimeBadge = runtimeShortBadge(
    descriptor,
    matchesSelected ? routingStatus.runtimeTag : undefined,
  );

  // Brief 300ms emerald swap confirmation ring when a real live model epoch lands
  const [swapPulse, setSwapPulse] = useState(false);
  const lastLiveEpochRef = useRef<number | null>(null);
  const liveEpoch =
    matchesSelected && routingStatus.state === "live" ? routingStatus.epoch : null;

  useEffect(() => {
    if (liveEpoch === null) return;
    if (lastLiveEpochRef.current !== null && lastLiveEpochRef.current !== liveEpoch) {
      const startTimer = window.setTimeout(() => setSwapPulse(true), 0);
      const endTimer = window.setTimeout(() => setSwapPulse(false), 320);
      lastLiveEpochRef.current = liveEpoch;
      return () => {
        window.clearTimeout(startTimer);
        window.clearTimeout(endTimer);
      };
    }
    lastLiveEpochRef.current = liveEpoch;
  }, [liveEpoch]);

  const unavailable = descriptor ? !descriptor.available : false;
  const isBusy = state === "switching" || state === "warming";
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (!isBusy) {
      const clearT = window.setTimeout(() => setElapsedMs(0), 0);
      return () => window.clearTimeout(clearT);
    }
    const resetT = window.setTimeout(() => setElapsedMs(0), 0);
    const tickId = window.setInterval(() => {
      setElapsedMs((prev) => prev + 150);
    }, 150);
    return () => {
      window.clearTimeout(resetT);
      window.clearInterval(tickId);
    };
  }, [isBusy, modelId, routingStatus?.epoch]);

  const loadingPhase = isBusy
    ? getModelLoadingPhase({
        modelId,
        status: routingStatus,
        descriptor,
        elapsedMs,
      })
    : null;

  const unavailPres =
    state === "unavailable"
      ? getUnavailablePresentation(routingStatus, { serviceConnected, localSupported })
      : null;
  const isNotLive = Boolean(unavailPres?.isNotLive);
  const isErrorFault =
    state === "fallback" || (state === "unavailable" && !isNotLive);
  const isSim = state === "simulated";
  const isOnDemand = state === "on-demand";

  const tooltipLines = [
    `${descriptor?.label ?? label} (${modelId})`,
    descriptor?.notes ?? "",
    unavailPres
      ? `${unavailPres.isNotLive ? "Not live (not a bug)" : "Error"}: ${unavailPres.headline}${unavailPres.hint ? ` · ${unavailPres.hint}` : ""}`
      : matchesSelected
        ? `Status: ${routingStatus.state} · Verified frames: ${routingStatus.framesFromModel} · Epoch #${routingStatus.epoch}`
        : unavailable
          ? `Not live yet (not a bug): ${descriptor?.statusDetail || "Requires Local Router (:8770) or `make setup-all`"}`
          : "Click to run this model in the active session",
  ].filter(Boolean);

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={tooltipLines.join("\n")}
      className={`group relative inline-flex shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-[4px] border transition-all duration-150 ${
        compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-[11.5px]"
      } ${
        swapPulse
          ? "border-[#32b877] bg-[#1f2622] text-[#e8e8e8] shadow-[0_0_0_1px_rgba(50,184,119,0.35)]"
          : selected
            ? isErrorFault
              ? "border-rose-400/50 bg-rose-500/12 text-rose-100"
              : isNotLive
                ? unavailPres?.kind === "awaiting-input"
                  ? "border-indigo-400/45 bg-indigo-500/10 text-indigo-100"
                  : "border-amber-400/45 bg-amber-500/10 text-amber-100"
                : isBusy
                  ? "border-[#ff7a2c]/70 bg-[#25211e] text-[#e8e8e8]"
                  : "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
            : unavailable
              ? "border-[#2c2c2c] bg-[#202020] text-[#777777] hover:border-amber-400/30 hover:text-[#bbbbbb]"
              : "border-[#333333] bg-[#202020] text-[#bbbbbb] hover:border-[#555555] hover:text-[#e8e8e8]"
      } disabled:cursor-not-allowed disabled:opacity-45`}
    >
      {isBusy && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-[#ff7a2c]/15"
        >
          <span className="st-shimmer-rail block h-full w-1/2 animate-pulse rounded-full bg-gradient-to-r from-transparent via-[#ff7a2c] to-transparent" />
        </span>
      )}
      {/* Calm status indicator dot */}
      {isBusy ? (
        <Loader2 size={10} className="shrink-0 animate-spin text-[#ff7a2c]" />
      ) : isErrorFault ? (
        <AlertCircle size={10} className="shrink-0 text-rose-300" />
      ) : isNotLive ? (
        unavailPres?.kind === "setup-required" ? (
          <Wrench size={10} className="shrink-0 text-amber-300" />
        ) : unavailPres?.kind === "awaiting-input" ? (
          <Radio size={10} className="shrink-0 text-indigo-300" />
        ) : (
          <PowerOff size={10} className="shrink-0 text-amber-300" />
        )
      ) : selected ? (
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            isSim
              ? "bg-amber-400"
              : state === "live"
                ? "bg-[#32b877]"
                : "bg-[#ff7a2c]"
          }`}
        />
      ) : null}

      <span className="truncate font-medium">{label}</span>

      <span className={`shrink-0 font-mono text-[9.5px] ${selected ? "text-[#aaaaaa]" : "text-[#777777]"}`}>
        {runtimeBadge}
        {latencyMs !== null && !isBusy && !isNotLive ? ` · ${latencyMs}ms` : ""}
      </span>

      {isBusy && loadingPhase && (
        <span
          className="shrink-0 font-mono text-[9.5px] text-[#ff7a2c] tabular-nums"
          title={loadingPhase.detailLine}
        >
          {loadingPhase.elapsedLabel || loadingPhase.shortBadge}
        </span>
      )}
      {isOnDemand && (
        <span className="shrink-0 font-mono text-[9px] text-[#aaaaaa]">Ready</span>
      )}
      {isSim && (
        <span className="shrink-0 font-mono text-[9px] text-amber-200">Simulated</span>
      )}
      {state === "fallback" && (
        <span className="shrink-0 font-mono text-[9px] text-rose-200">Fallback</span>
      )}
      {state === "unavailable" && unavailPres && (
        <span
          className={`shrink-0 font-mono text-[9px] ${
            !unavailPres.isNotLive
              ? "text-rose-200"
              : unavailPres.kind === "awaiting-input"
                ? "text-indigo-200"
                : "text-amber-200"
          }`}
        >
          {unavailPres.pillBadge}
        </span>
      )}

      {isDefault && (
        <Star
          size={10}
          className="shrink-0 fill-[#ff7a2c] text-[#ff7a2c]"
          aria-label="Category default"
        />
      )}
      {isPinned && !isDefault && (
        <Sparkles size={10} className="shrink-0 text-[#ff7a2c]" aria-label="Pinned in stack" />
      )}
    </button>
  );
}
