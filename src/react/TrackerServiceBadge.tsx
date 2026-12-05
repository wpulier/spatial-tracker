"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Copy, ExternalLink, RefreshCw } from "lucide-react";
import {
  getProjectEffectiveCategories,
  resolveModelForProject,
} from "../core/projects-store";
import {
  getCategory,
  getModelDisplayName,
  getModelsForCategory,
} from "../core/registry";
import type { CategoryId } from "../protocol";
import { getHumanEngineNameById } from "./human-labels";
import { useSpatialTracker } from "./provider";
import { TrackerCameraControls } from "./TrackerCameraControls";

export interface TrackerServiceBadgeProps {
  /** Optional explicit project ID (defaults to `tracker.activeProject?.id`) */
  projectId?: string;
  /** Optional override URL for Tracker Studio (defaults to `${serviceUrl}/studio/?tab=powering&project=<id>`) */
  studioHref?: string;
  /** Visual theme ("dark" for dark workspaces, "light" for airy Apple-style apps) */
  theme?: "dark" | "light";
  /** Minimal non-devy pill label ("Tracker" / "On-Device") hiding port/model jargon inside the popover */
  minimal?: boolean;
  /** Render the universal camera feed switcher (Webcam / Mac ANE / Blackmagic / Phone QR / Vault Clip) + lane health */
  showCameraControls?: boolean;
  /** Optional extra controls rendered cleanly inside the popover (e.g., camera source picker) */
  popoverExtra?: ReactNode;
  className?: string;
}

/**
 * Plug-and-play Tracker status pill for any independent project powered by @spatial-tracker/sdk.
 *
 * Reuses the existing `"Not Live"` (non-error) connection state from `ServiceConnectionMonitor`:
 * - Emerald dot when `:8770` Local Router is live
 * - Calm Amber dot when running on-device in browser mode
 */
export function TrackerServiceBadge({
  projectId,
  studioHref,
  theme = "dark",
  minimal = false,
  showCameraControls = false,
  popoverExtra,
  className = "",
}: TrackerServiceBadgeProps) {
  const tracker = useSpatialTracker();
  const [open, setOpen] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const pid = projectId?.trim().toLowerCase() ?? tracker.activeProject?.id ?? null;
  const project =
    (pid ? tracker.projects.find((p) => p.id === pid) : null) ??
    tracker.activeProject;
  const isStandalone = tracker.isStandalone;
  const effectiveCats: CategoryId[] = (() => {
    if (isStandalone) {
      const enabled = Object.entries(tracker.config.router)
        .filter(([, slot]) => Boolean(slot?.enabled))
        .map(([cat]) => cat as CategoryId);
      if (enabled.length > 0) return enabled;
    }
    return project ? getProjectEffectiveCategories(project) : ["hands"];
  })();
  const primaryCat = effectiveCats[0] ?? "hands";
  const primaryModelId = isStandalone
    ? (tracker.config.router[primaryCat]?.primaryEngineId ?? "browser:mediapipe-hands")
    : project
      ? resolveModelForProject(tracker.defaults, project, primaryCat).modelId
      : (tracker.config.router[primaryCat]?.primaryEngineId ??
        tracker.defaults.categoryDefaults[primaryCat] ??
        "browser:mediapipe-hands");
  const primaryModelName = getModelDisplayName(primaryModelId, tracker.engines);

  const isChecking = !isStandalone && (tracker.serviceState === "checking" || tracker.serviceState === "reconnecting");
  const isOnline = !isStandalone && tracker.serviceConnected;
  const isLight = theme === "light";
  const powerHref =
    studioHref ??
    (pid
      ? `${tracker.serviceUrl.replace(/\/+$/, "")}/studio/?tab=powering&project=${encodeURIComponent(pid)}`
      : tracker.studioUrl);

  const pillLabel = isStandalone
    ? minimal
      ? "On-Device"
      : `On-Device · ${primaryModelName}`
    : minimal
      ? isOnline
        ? "Tracker"
        : isChecking
          ? "Connecting"
          : "On-Device"
      : isOnline
        ? `Tracker :8770 Live · ${primaryModelName}`
        : isChecking
          ? "Checking Tracker :8770…"
          : `Tracker Not Live · Browser (${primaryModelName})`;

  return (
    <div ref={ref} className={`relative inline-flex ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex h-8 items-center gap-2 rounded-full border px-3 text-[12px] font-medium transition ${
          isLight
            ? "border-black/[0.08] bg-white/80 text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:bg-white"
            : isOnline || isStandalone
              ? "border-emerald-400/25 bg-emerald-500/[0.08] text-emerald-100 hover:bg-emerald-500/15"
              : "border-amber-400/25 bg-amber-500/[0.08] text-amber-100 hover:bg-amber-500/15"
        }`}
      >
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${
            isOnline || isStandalone
              ? "bg-emerald-500"
              : isChecking
                ? "animate-pulse bg-amber-400"
                : "bg-amber-400"
          }`}
        />
        <span className="truncate">{pillLabel}</span>
        <ChevronDown size={12} className="shrink-0 opacity-50" />
      </button>

      {open && (
        <div
          className={`absolute top-10 right-0 z-50 ${showCameraControls ? "w-[336px]" : "w-[308px]"} rounded-2xl border p-4 backdrop-blur-2xl ${
            isLight
              ? "border-black/[0.08] bg-white/95 text-[#1D1D1F] shadow-[0_20px_50px_rgba(15,23,42,0.14)]"
              : "border-white/[0.12] bg-[#0B0F19]/96 text-white shadow-[0_24px_64px_rgba(0,0,0,0.75)]"
          }`}
        >
          {/* Connection Header */}
          <div
            className={`flex items-start justify-between gap-2 border-b pb-3 ${
              isLight ? "border-black/[0.06]" : "border-white/[0.08]"
            }`}
          >
            <div>
              <div className="flex items-center gap-2 text-[13px] font-semibold">
                <span
                  className={`h-2 w-2 rounded-full ${
                    isOnline || isStandalone ? "bg-emerald-500" : "bg-amber-400"
                  }`}
                />
                {isStandalone
                  ? "On-Device Tracking"
                  : isOnline
                    ? "Spatial Tracker Connected"
                    : "Running On-Device"}
              </div>
              <p
                className={`mt-0.5 text-[11.5px] leading-snug ${
                  isLight ? "text-[#6E6E73]" : "text-white/55"
                }`}
              >
                {isStandalone
                  ? "Running privately in your browser with local models."
                  : isOnline
                    ? "Synced with Spatial Tracker for shared models and local acceleration."
                    : "Tracking works directly in your browser. Start Spatial Tracker for local Mac models."}
              </p>
            </div>
            {!isStandalone && (
              <button
                type="button"
                title="Check connection"
                onClick={() => void tracker.probeService({ silent: false })}
                className={`rounded-full p-1.5 transition ${
                  isLight
                    ? "text-[#6E6E73] hover:bg-black/[0.05] hover:text-[#1D1D1F]"
                    : "border border-white/12 bg-white/[0.04] text-white/70 hover:bg-white/10 hover:text-white"
                }`}
              >
                <RefreshCw size={12} />
              </button>
            )}
          </div>

          {/* Built-in Universal Camera Feed & Lane Health Controls (opt-in) */}
          {showCameraControls && (
            <div
              className={`mt-3 border-b pb-3 ${
                isLight ? "border-black/[0.06]" : "border-white/[0.08]"
              }`}
            >
              <TrackerCameraControls
                theme={theme}
                categories={effectiveCats}
                onClose={() => setOpen(false)}
              />
            </div>
          )}

          {/* Optional extra controls (e.g., Camera source selector) */}
          {popoverExtra && (
            <div
              className={`mt-3 border-b pb-3 ${
                isLight ? "border-black/[0.06]" : "border-white/[0.08]"
              }`}
            >
              {popoverExtra}
            </div>
          )}

          {/* Clean Model Selector */}
          {project && (
            <div
              className={`mt-3 space-y-2 border-b pb-3 ${
                isLight ? "border-black/[0.06]" : "border-white/[0.08]"
              }`}
            >
              <div
                className={`text-[11px] font-medium ${
                  isLight ? "text-[#6E6E73]" : "text-white/50"
                }`}
              >
                Tracking Model
              </div>
              {effectiveCats.map((catId) => {
                const resolved = isStandalone
                  ? {
                      modelId:
                        tracker.config.router[catId]?.primaryEngineId ??
                        resolveModelForProject(tracker.defaults, project, catId).modelId,
                      source: "production-override" as const,
                    }
                  : resolveModelForProject(tracker.defaults, project, catId);
                const isPinned = isStandalone ? true : resolved.source === "project-override";
                const catName = getCategory(catId)?.shortName ?? catId;
                const trackerDefId =
                  tracker.defaults.categoryDefaults[catId] ??
                  getCategory(catId)?.defaultModelId ??
                  "";
                const allOpts = getModelsForCategory(catId, tracker.engines);
                const opts = isStandalone
                  ? allOpts.filter((opt) => opt.location === "browser")
                  : allOpts;
                return (
                  <div key={catId} className="flex items-center justify-between gap-2">
                    <span
                      className={`text-[12px] font-medium ${
                        isLight ? "text-[#1D1D1F]" : "text-white/80"
                      }`}
                    >
                      {catName}
                    </span>
                    <select
                      aria-label={`${project.name} ${catName} model`}
                      value={isPinned ? resolved.modelId : "__inherit__"}
                      onChange={(e) =>
                        tracker.setProjectModelOverride(
                          project.id,
                          catId,
                          e.target.value === "__inherit__" ? null : e.target.value,
                        )
                      }
                      className={`max-w-[190px] rounded-xl border px-2.5 py-1.5 text-[12px] font-medium outline-none transition ${
                        isLight
                          ? "border-black/[0.09] bg-[#F5F5F7] text-[#1D1D1F] focus:border-[#0071E3]"
                          : "border-white/12 bg-black/50 text-white focus:border-emerald-400/50"
                      }`}
                    >
                      <option value="__inherit__">
                        {isStandalone
                          ? `Default (${getModelDisplayName(trackerDefId, tracker.engines)})`
                          : `Tracker Default (${getModelDisplayName(trackerDefId, tracker.engines)})`}
                      </option>
                      {opts.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {getHumanEngineNameById(opt.id, tracker.engines)}
                          {!opt.available ? " (Offline)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          )}

          {/* Footer Action (hidden in standalone browser-only mode) */}
          {!isStandalone && (
            <div className="mt-3 flex items-center justify-between gap-2">
              {isOnline ? (
                <a
                  href={powerHref}
                  target="_blank"
                  rel="noreferrer"
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-medium transition ${
                    isLight
                      ? "bg-[#1D1D1F] text-white hover:bg-black"
                      : "bg-emerald-400 font-semibold text-[#05080D] hover:bg-emerald-300"
                  }`}
                >
                  <span>Open in Spatial Tracker</span>
                  <ExternalLink size={12} />
                </a>
              ) : tracker.bridgeLocalSupported ? (
                <button
                  type="button"
                  disabled={tracker.bridgeStarting}
                  onClick={() => void tracker.startLocalService()}
                  className={`inline-flex flex-1 items-center justify-center rounded-full px-3.5 py-2 text-[12px] font-medium transition disabled:opacity-50 ${
                    isLight
                      ? "bg-[#1D1D1F] text-white hover:bg-black"
                      : "bg-emerald-400 font-semibold text-[#05080D] hover:bg-emerald-300"
                  }`}
                >
                  {tracker.bridgeStarting ? "Starting Tracker…" : "Start Spatial Tracker"}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText("make tracker");
                    setCopiedCmd(true);
                    window.setTimeout(() => setCopiedCmd(false), 1600);
                  }}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border px-3 py-1.5 text-[11.5px] font-medium transition ${
                    isLight
                      ? "border-black/10 bg-[#F5F5F7] text-[#1D1D1F] hover:bg-black/[0.06]"
                      : "border-white/12 bg-white/[0.05] text-white/85 hover:bg-white/10"
                  }`}
                >
                  {copiedCmd ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                  {copiedCmd ? "Copied start command" : "Copy start command"}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
