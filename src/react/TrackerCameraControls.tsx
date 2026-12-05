"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Camera, Film, QrCode, Radio, Sparkles, Video } from "lucide-react";
import type { CategoryId, TrackerSourceKind } from "../protocol";
import { BlackmagicConnectCard } from "./BlackmagicConnectCard";
import { useSpatialTracker, useSpatialTrackerActions } from "./provider";
import { useStackHealth, type StackLaneHealthSnapshot } from "./useStackHealth";

export interface TrackerCameraControlsProps {
  /** Visual theme matching `TrackerServiceBadge` */
  theme?: "dark" | "light";
  /** Optional explicit categories (defaults to active project's effective categories) */
  categories?: readonly CategoryId[];
  /** Optional callback to close an enclosing popover */
  onClose?: () => void;
}

interface VaultClipItem {
  id: string;
  label: string;
  playbackUrl: string;
}

const SOURCE_TABS: ReadonlyArray<{
  id: TrackerSourceKind;
  label: string;
  standaloneLabel?: string;
  icon: typeof Camera;
  requiresHub?: boolean;
  hideInStandalone?: boolean;
}> = [
  { id: "webcam", label: "Webcam", icon: Camera },
  { id: "native-ane", label: "Mac ANE", icon: Sparkles, requiresHub: true, hideInStandalone: true },
  { id: "blackmagic", label: "Blackmagic", icon: Radio, requiresHub: true, hideInStandalone: true },
  { id: "phone-qr", label: "Phone QR", icon: QrCode, hideInStandalone: true },
  { id: "recorded-video", label: "Vault/Clip", standaloneLabel: "Sample Clip", icon: Film },
];

function laneDotClass(state: StackLaneHealthSnapshot["uiState"]): string {
  switch (state) {
    case "live":
      return "bg-emerald-500";
    case "switching":
    case "warming":
      return "bg-sky-400 animate-pulse";
    case "fallback":
    case "simulated":
    case "source-mismatch":
      return "bg-amber-400";
    case "unavailable":
      return "bg-rose-500";
    default:
      return "bg-zinc-400/60";
  }
}

function laneBadgeText(snap: StackLaneHealthSnapshot): string {
  switch (snap.uiState) {
    case "live":
      return snap.latencyMs != null ? `Live · ${Math.round(snap.latencyMs)}ms` : "Live";
    case "switching":
      return "Switching…";
    case "warming":
      return "Warming…";
    case "fallback":
      return "On-Device";
    case "simulated":
      return "Sample";
    case "source-mismatch":
      return "Needs Backend";
    case "unavailable":
      return "Unavailable";
    default:
      return "Ready";
  }
}

/**
 * Universal, domain-agnostic Camera Feed & Multi-Category Lane Health panel for any consumer app.
 * Exposes all 5 Spatial Tracker feed sources (Webcam, Mac ANE 60fps, Blackmagic SRT, Phone QR,
 * and Dataset Vault / Sample Clip replay) plus live per-category status and 1-click ANE recovery.
 */
export function TrackerCameraControls({
  theme = "dark",
  categories,
  onClose,
}: TrackerCameraControlsProps) {
  const tracker = useSpatialTracker();
  const actions = useSpatialTrackerActions();
  const lanes = useStackHealth(categories);
  const [vaultClips, setVaultClips] = useState<VaultClipItem[]>([]);
  const [loadingClips, setLoadingClips] = useState(false);

  const isStandalone = tracker.isStandalone;
  const isLight = theme === "light";
  const sourceKind = tracker.config.sourceKind;
  const visibleSourceTabs = isStandalone
    ? SOURCE_TABS.filter((t) => !t.hideInStandalone)
    : SOURCE_TABS;
  const mismatchLanes = isStandalone ? [] : lanes.filter((l) => l.blockedByNativeAneSource);
  const projectId = tracker.activeProject?.id ?? null;

  useEffect(() => {
    if (isStandalone || sourceKind !== "recorded-video" || !tracker.serviceConnected) return;
    let cancelled = false;
    setLoadingClips(true);
    const base = tracker.serviceUrl.replace(/\/+$/, "");
    void fetch(`${base}/api/datasets`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { datasets?: Array<{ id?: string; title?: string; name?: string }> } | null) => {
        if (cancelled || !data || !Array.isArray(data.datasets)) return;
        const seen = new Set<string>();
        const items: VaultClipItem[] = [];
        for (const d of data.datasets) {
          if (typeof d?.id !== "string" || !d.id || seen.has(d.id)) continue;
          seen.add(d.id);
          items.push({
            id: d.id,
            label: d.title || d.name || d.id,
            playbackUrl: `${base}/api/datasets/${encodeURIComponent(d.id)}/files/playback.mp4`,
          });
          if (items.length >= 12) break;
        }
        setVaultClips(items);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingClips(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isStandalone, sourceKind, tracker.serviceConnected, tracker.serviceUrl]);

  const handleSelectSource = (next: TrackerSourceKind) => {
    void actions.setSourceKind(next).then(() => {
      if (next === "phone-qr") {
        void actions.startPhoneQrRoom(false);
      } else if (next === "blackmagic" && tracker.serviceConnected && !tracker.blackmagicLive) {
        void actions.connectBlackmagic();
      }
    });
  };

  const handleFixAneMismatches = () => {
    if (!projectId) return;
    for (const lane of mismatchLanes) {
      if (lane.recommendedBackendModelId) {
        actions.setProjectModelOverride(projectId, lane.categoryId, lane.recommendedBackendModelId);
      }
    }
  };

  const isLocalHttp =
    typeof window !== "undefined" &&
    window.location.protocol === "http:" &&
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1";

  return (
    <div className="space-y-3">
      {/* Camera Feed Selector */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className={`text-[11px] font-medium ${isLight ? "text-[#6E6E73]" : "text-white/55"}`}>
            Camera Feed
          </span>
          <span className={`text-[10.5px] ${isLight ? "text-[#86868B]" : "text-white/40"}`}>
            {tracker.sourceLabel || sourceKind}
          </span>
        </div>

        <div
          className={`grid ${visibleSourceTabs.length <= 2 ? "grid-cols-2" : "grid-cols-3"} gap-1 rounded-xl p-1 ${
            isLight ? "bg-[#F5F5F7]" : "bg-white/[0.04]"
          }`}
        >
          {visibleSourceTabs.map((tab) => {
            const Icon = tab.icon;
            const active = sourceKind === tab.id;
            const disabled = Boolean(tab.requiresHub && !tracker.serviceConnected);
            const tabLabel = isStandalone && tab.standaloneLabel ? tab.standaloneLabel : tab.label;
            return (
              <button
                key={tab.id}
                type="button"
                disabled={disabled}
                onClick={() => handleSelectSource(tab.id)}
                className={`inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  active
                    ? isLight
                      ? "bg-white text-[#1D1D1F] shadow-sm"
                      : "bg-white text-[#07090F]"
                    : isLight
                      ? "text-[#515154] hover:bg-black/[0.04]"
                      : "text-white/65 hover:bg-white/[0.07] hover:text-white"
                }`}
              >
                <Icon size={11} />
                <span className="truncate">{tabLabel}</span>
              </button>
            );
          })}
        </div>

        {/* Webcam device dropdown when multiple cameras exist */}
        {sourceKind === "webcam" && tracker.webcamDevices.length > 1 && (
          <select
            aria-label="Select webcam device"
            value={tracker.selectedWebcamId}
            onChange={(e) => void actions.selectWebcamDevice(e.target.value)}
            className={`w-full rounded-xl border px-2.5 py-1.5 text-[11.5px] outline-none ${
              isLight
                ? "border-black/[0.09] bg-[#F5F5F7] text-[#1D1D1F]"
                : "border-white/12 bg-black/50 text-white"
            }`}
          >
            {tracker.webcamDevices.map((dev) => (
              <option key={dev.deviceId} value={dev.deviceId}>
                {dev.label || "Camera"}
              </option>
            ))}
          </select>
        )}

        {/* Blackmagic SRT guided connection */}
        {!isStandalone && sourceKind === "blackmagic" && (
          <div className={isLight ? "rounded-xl bg-[#0B0F19] p-2.5 text-white" : ""}>
            <BlackmagicConnectCard variant="popover" onClosePopover={onClose} />
          </div>
        )}

        {/* Phone QR WebRTC panel */}
        {!isStandalone && sourceKind === "phone-qr" && (
          <div
            className={`space-y-2 rounded-xl border p-2.5 text-[11px] ${
              isLight
                ? "border-black/[0.08] bg-[#F5F5F7] text-[#1D1D1F]"
                : "border-white/10 bg-white/[0.03] text-white/85"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">
                {tracker.phoneQr.roomCode ? `Room ${tracker.phoneQr.roomCode}` : "Phone QR WebRTC"}
              </span>
              <button
                type="button"
                onClick={() => void actions.startPhoneQrRoom(true)}
                className={`rounded-lg px-2 py-0.5 text-[10.5px] font-medium ${
                  isLight ? "bg-black/10 hover:bg-black/15" : "bg-white/10 hover:bg-white/15"
                }`}
              >
                New Room
              </button>
            </div>
            {tracker.phoneQr.qrSvgUri && (
              <div className="flex items-center gap-2.5">
                <img
                  src={tracker.phoneQr.qrSvgUri}
                  alt="Phone camera QR code"
                  className="h-20 w-20 rounded-lg bg-white p-1"
                />
                <div className="min-w-0 space-y-1 text-[10.5px] opacity-80">
                  <div>Scan on your phone to stream over WebRTC.</div>
                  <div className="opacity-75">
                    {isLocalHttp
                      ? "Tip: iOS Safari needs HTTPS for WebRTC; use Blackmagic SRT on plain HTTP."
                      : "For plain LAN HTTP without HTTPS, Blackmagic SRT is recommended."}
                  </div>
                </div>
              </div>
            )}
            {tracker.phoneQr.error && (
              <div className="text-[10.5px] text-rose-400">{tracker.phoneQr.error}</div>
            )}
          </div>
        )}

        {/* Recorded / Vault clip picker */}
        {sourceKind === "recorded-video" && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void actions.selectRecordedScenario("viewport-navigation")}
                className={`inline-flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium ${
                  isLight
                    ? "border-black/10 bg-[#F5F5F7] text-[#1D1D1F] hover:bg-black/[0.06]"
                    : "border-white/12 bg-white/[0.05] text-white/85 hover:bg-white/10"
                }`}
              >
                <Video size={11} />
                Built-in Sample
              </button>
            </div>
            {!isStandalone && tracker.serviceConnected && (
              <select
                aria-label="Replay Dataset Vault clip"
                defaultValue=""
                disabled={loadingClips}
                onChange={(e) => {
                  const chosen = vaultClips.find((c) => c.id === e.target.value);
                  if (chosen) {
                    void actions.loadVideoUrl(chosen.playbackUrl, `Vault · ${chosen.label}`, {
                      loop: true,
                      autoPlay: true,
                    });
                  }
                }}
                className={`w-full rounded-xl border px-2.5 py-1.5 text-[11.5px] outline-none ${
                  isLight
                    ? "border-black/[0.09] bg-[#F5F5F7] text-[#1D1D1F]"
                    : "border-white/12 bg-black/50 text-white"
                }`}
              >
                <option value="">
                  {loadingClips
                    ? "Loading Vault clips…"
                    : vaultClips.length > 0
                      ? "Load a Dataset Vault clip…"
                      : "No Vault clips found yet"}
                </option>
                {vaultClips.map((clip) => (
                  <option key={clip.id} value={clip.id}>
                    {clip.label}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>

      {/* ANE vs browser:* mismatch recovery banner */}
      {mismatchLanes.length > 0 && projectId && (
        <div
          className={`flex items-start justify-between gap-2 rounded-xl border p-2 text-[11px] ${
            isLight
              ? "border-amber-500/30 bg-amber-50 text-amber-900"
              : "border-amber-400/25 bg-amber-500/10 text-amber-100"
          }`}
        >
          <div className="flex items-start gap-1.5">
            <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-400" />
            <span>
              Mac ANE camera skips browser models (
              {mismatchLanes.map((l) => l.label).join(", ")}).
            </span>
          </div>
          {mismatchLanes.some((l) => l.recommendedBackendModelId) && (
            <button
              type="button"
              onClick={handleFixAneMismatches}
              className="shrink-0 rounded-lg bg-amber-400 px-2 py-1 text-[10.5px] font-semibold text-[#07090F] hover:bg-amber-300"
            >
              Use Mac
            </button>
          )}
        </div>
      )}

      {/* Live Per-Category Lane Health */}
      {lanes.length > 0 && (
        <div className="space-y-1">
          <div className={`text-[11px] font-medium ${isLight ? "text-[#6E6E73]" : "text-white/50"}`}>
            Active Stack Lanes
          </div>
          <div className="space-y-1">
            {lanes.map((lane) => (
              <div
                key={lane.categoryId}
                className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-[11px] ${
                  isLight ? "bg-[#F5F5F7]" : "bg-white/[0.03]"
                }`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${laneDotClass(lane.uiState)}`} />
                  <span className="font-medium">{lane.label}</span>
                  <span className="truncate opacity-55">
                    {lane.actualModelName ?? lane.requestedModelName}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[10px] opacity-75">
                  {laneBadgeText(lane)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
