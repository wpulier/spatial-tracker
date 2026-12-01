"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, PowerOff, Radio, Sparkles, Star, Wrench } from "lucide-react";
import type { CategoryRoutingStatus, RouterEngineDescriptor } from "../protocol";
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
      className={`group inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border transition-all duration-200 ${
        compact ? "px-2.5 py-1 text-[11px]" : "px-3 py-1.5 text-[11.5px]"
      } ${
        swapPulse
          ? "border-emerald-300 bg-emerald-400/20 text-white shadow-[0_0_0_2px_rgba(52,211,153,0.45)]"
          : selected
            ? isErrorFault
              ? "border-rose-400/50 bg-rose-500/15 text-rose-100"
              : isNotLive
                ? unavailPres?.kind === "awaiting-input"
                  ? "border-indigo-400/45 bg-indigo-500/12 text-indigo-100"
                  : "border-amber-400/45 bg-amber-500/12 text-amber-100"
                : "border-white/30 bg-white/[0.11] text-white shadow-[0_6px_20px_rgba(0,0,0,0.28)]"
            : unavailable
              ? "border-white/[0.06] bg-white/[0.02] text-white/45 hover:border-amber-400/25 hover:text-white/75"
              : "border-white/[0.08] bg-white/[0.03] text-white/75 hover:border-white/18 hover:bg-white/[0.07] hover:text-white"
      } disabled:cursor-not-allowed disabled:opacity-45`}
    >
      {/* Calm status indicator dot */}
      {isBusy ? (
        <Loader2 size={11} className="shrink-0 animate-spin text-sky-300" />
      ) : isErrorFault ? (
        <AlertCircle size={11} className="shrink-0 text-rose-300" />
      ) : isNotLive ? (
        unavailPres?.kind === "setup-required" ? (
          <Wrench size={11} className="shrink-0 text-amber-300" />
        ) : unavailPres?.kind === "awaiting-input" ? (
          <Radio size={11} className="shrink-0 text-indigo-300" />
        ) : (
          <PowerOff size={11} className="shrink-0 text-amber-300" />
        )
      ) : selected ? (
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            isSim
              ? "bg-amber-400"
              : state === "live"
                ? "bg-emerald-400"
                : "bg-sky-300"
          }`}
        />
      ) : null}

      <span className="truncate font-medium">{label}</span>

      <span className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 font-mono text-[9.5px] text-white/55">
        {runtimeBadge}
        {latencyMs !== null && !isBusy && !isNotLive ? ` · ${latencyMs}ms` : ""}
      </span>

      {isBusy && (
        <span className="shrink-0 text-[9.5px] font-medium text-sky-300">
          {state === "switching" ? "Switching…" : "Loading…"}
        </span>
      )}
      {isOnDemand && (
        <span className="shrink-0 rounded bg-indigo-400/18 px-1 py-0.5 text-[9px] font-medium text-indigo-200">
          Ready
        </span>
      )}
      {isSim && (
        <span className="shrink-0 rounded bg-amber-400/15 px-1 py-0.5 text-[9px] font-medium text-amber-200">
          Simulated
        </span>
      )}
      {state === "fallback" && (
        <span className="shrink-0 rounded bg-rose-400/20 px-1 py-0.5 text-[9px] font-medium text-rose-200">
          Fallback
        </span>
      )}
      {state === "unavailable" && unavailPres && (
        <span
          className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-medium ${
            !unavailPres.isNotLive
              ? "bg-rose-400/20 text-rose-200"
              : unavailPres.kind === "awaiting-input"
                ? "bg-indigo-400/20 text-indigo-200"
                : "bg-amber-400/20 text-amber-200"
          }`}
        >
          {unavailPres.pillBadge}
        </span>
      )}

      {isDefault && (
        <Star
          size={11}
          className="shrink-0 fill-amber-300 text-amber-300"
          aria-label="Category default"
        />
      )}
      {isPinned && !isDefault && (
        <Sparkles size={10} className="shrink-0 text-sky-300" aria-label="Pinned in stack" />
      )}
    </button>
  );
}
