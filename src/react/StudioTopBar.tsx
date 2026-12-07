"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Camera,
  ChevronDown,
  Cpu,
  Database,
  Film,
  FlaskConical,
  GitCompareArrows,
  Home,
  Play,
  Plug,
  QrCode,
  Radio,
  ScanLine,
  SlidersHorizontal,
  Sparkles,
  Square,
  Star,
  Video,
} from "lucide-react";
import { BUILTIN_RECORDED_SCENARIOS } from "../sources/recorded-video-source";
import { isProjectLive } from "../core/projects-store";
import type { TrackerSourceKind } from "../protocol";
import { BlackmagicConnectCard } from "./BlackmagicConnectCard";
import { useSpatialTracker } from "./provider";

export type StudioTabId =
  | "home"
  | "gym"
  | "sandbox"
  | "train"
  | "compare"
  | "datasets"
  | "defaults"
  | "powering";

export interface StudioTopBarProps {
  activeTab: StudioTabId;
  onChangeTab: (tab: StudioTabId) => void;
  onOpenHardwareModal: () => void;
  untaggedDatasetsCount?: number;
  consumerAction?: ReactNode;
  /** Currently focused Project Context ID (`null` = Global Studio) */
  activeProjectContextId?: string | null;
  onSelectProjectContext?: (projectId: string | null) => void;
}

const PRIMARY_NAV_TABS: ReadonlyArray<{
  id: StudioTabId;
  label: string;
  icon: typeof Sparkles;
}> = [
  { id: "home", label: "Home", icon: Home },
  { id: "gym", label: "Gym", icon: Sparkles },
  { id: "sandbox", label: "Sandbox", icon: FlaskConical },
  { id: "train", label: "Train", icon: Cpu },
];

const SECONDARY_NAV_TABS: ReadonlyArray<{
  id: StudioTabId;
  label: string;
  icon: typeof Sparkles;
}> = [
  { id: "compare", label: "Compare", icon: GitCompareArrows },
  { id: "datasets", label: "Studies", icon: Database },
  { id: "defaults", label: "Defaults", icon: Star },
  { id: "powering", label: "Powering", icon: Plug },
];

const SOURCE_OPTIONS: ReadonlyArray<{
  id: TrackerSourceKind;
  label: string;
  hint: string;
  icon: typeof Video;
}> = [
  { id: "webcam", label: "Webcam", hint: "Browser WebGPU / MediaPipe", icon: Video },
  { id: "native-ane", label: "Apple ANE (:8770)", hint: "60fps Neural Engine router", icon: Cpu },
  { id: "blackmagic", label: "Blackmagic iPhone", hint: "LAN camera bridge via :8770", icon: Radio },
  { id: "phone-qr", label: "Phone QR Stream", hint: "Scan QR for wireless WebRTC", icon: QrCode },
  { id: "recorded-video", label: "Demo Clip", hint: "Deterministic synthetic test clip", icon: Film },
];

/**
 * Single clean 52px Studio header:
 * Brand + calm FPS dot | 4 centered pills (Gym · Sandbox · Compare · Defaults) |
 * Unified Camera & Router popover | Start/Stop | optional host consumerAction.
 */
export function StudioTopBar({
  activeTab,
  onChangeTab,
  onOpenHardwareModal,
  untaggedDatasetsCount = 0,
  consumerAction,
  activeProjectContextId = null,
  onSelectProjectContext,
}: StudioTopBarProps) {
  const tracker = useSpatialTracker();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!popoverOpen && !contextMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [popoverOpen, contextMenuOpen]);

  const focusedProject = activeProjectContextId
    ? (tracker.projects.find((p) => p.id === activeProjectContextId) ?? null)
    : null;

  const activeSourceLabel =
    tracker.sourceLabel ||
    SOURCE_OPTIONS.find((s) => s.id === tracker.config.sourceKind)?.label ||
    "Camera";

  const isBlackmagicSource = tracker.config.sourceKind === "blackmagic";
  const bmFfmpegMissing =
    tracker.serviceConnected &&
    (tracker.blackmagicDoctor?.ffmpegAvailable === false ||
      tracker.serviceHealth?.ffmpegAvailable === false);
  const bmWaiting = tracker.running && isBlackmagicSource && !tracker.blackmagicLive;

  const isReconnecting = tracker.serviceState === "reconnecting";

  const sourceDotClass = isBlackmagicSource
    ? tracker.blackmagicLive
      ? "bg-[#32b877]"
      : isReconnecting
        ? "animate-pulse bg-amber-400"
        : !tracker.serviceConnected || bmFfmpegMissing
          ? "bg-rose-400"
          : tracker.running
            ? "animate-pulse bg-amber-400"
            : "bg-amber-400/70"
    : tracker.serviceConnected
      ? "bg-[#32b877]"
      : isReconnecting
        ? "animate-pulse bg-amber-400"
        : tracker.bridgeLocalSupported
          ? "bg-amber-400/85"
          : "bg-[#585858]";

  const sourceDotTitle = isBlackmagicSource
    ? tracker.blackmagicLive
      ? `Blackmagic SRT Live${tracker.blackmagicDoctor?.via ? ` (${tracker.blackmagicDoctor.via})` : ""}`
      : isReconnecting
        ? "Reconnecting to Local Router (:8770)…"
        : !tracker.serviceConnected
          ? "Local Router (:8770) Offline"
          : bmFfmpegMissing
            ? "FFmpeg with SRT support not found"
            : tracker.blackmagicDoctor?.headline || "Connecting to Blackmagic Camera…"
    : tracker.serviceConnected
      ? ":8770 Local Router Online"
      : isReconnecting
        ? "Reconnecting to Local Router (:8770)…"
        : tracker.bridgeLocalSupported
          ? "Local Router (:8770) not live — click to start or run `make`"
          : "Browser-Only Mode (run `make` locally for Mac ANE / CoreML)";

  return (
    <header className="sticky top-0 z-40 h-[48px] border-b border-[#2c2c2c] bg-[#1d1d1d]">
      <div className="mx-auto flex h-full max-w-[1680px] items-center justify-between gap-3 px-3">
        {/* Left: Calm Brand (clicks Home) + Project Context Switcher */}
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            data-testid="studio-brand-home-btn"
            onClick={() => onChangeTab("home")}
            className="flex items-center gap-1.5 whitespace-nowrap rounded-[4px] px-1 py-0.5 text-[#e8e8e8] transition hover:text-[#ff7a2c]"
            title="Go to Home Launchpad"
          >
            <ScanLine size={13} className="shrink-0 text-[#aaaaaa]" />
            <span className="text-[12px] font-semibold tracking-tight">Spatial Tracker</span>
          </button>

          {onSelectProjectContext && (
            <>
              <span className="select-none text-[12px] text-[#555555]">/</span>
              <div ref={contextMenuRef} className="relative">
                <button
                  type="button"
                  data-testid="studio-project-context-switcher"
                  aria-expanded={contextMenuOpen}
                  onClick={() => setContextMenuOpen((v) => !v)}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-[4px] border px-2 font-mono text-[11px] transition ${
                    focusedProject
                      ? "border-[#333333] bg-[#242424] text-[#e8e8e8] hover:border-[#555555]"
                      : "border-transparent text-[#aaaaaa] hover:border-[#333333] hover:bg-[#242424] hover:text-[#e8e8e8]"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      focusedProject
                        ? isProjectLive(focusedProject)
                          ? "bg-[#32b877]"
                          : "bg-[#ff7a2c]"
                        : "bg-[#585858]"
                    }`}
                  />
                  <span className="max-w-[130px] truncate">
                    {focusedProject ? focusedProject.name : "Global Studio"}
                  </span>
                  <ChevronDown size={11} className="text-[#888888]" />
                </button>

                {contextMenuOpen && (
                  <div className="absolute top-8 left-0 z-50 w-[248px] rounded-[6px] border border-[#333333] bg-[#242424] p-1 text-[#dddddd] shadow-[0_16px_40px_rgba(0,0,0,0.6)]">
                    <button
                      type="button"
                      onClick={() => {
                        setContextMenuOpen(false);
                        onSelectProjectContext(null);
                      }}
                      className={`flex w-full items-center justify-between rounded-[4px] px-2.5 py-1.5 text-left text-[11.5px] transition ${
                        !focusedProject
                          ? "bg-[#23201e] font-semibold text-[#e8e8e8]"
                          : "text-[#aaaaaa] hover:bg-[#2a2a2a] hover:text-[#e8e8e8]"
                      }`}
                    >
                      <span>Global Studio</span>
                      <span className="font-mono text-[10px] text-[#777777]">All</span>
                    </button>

                    {tracker.projects.length > 0 && (
                      <div className="mt-1 border-t border-[#333333] pt-1">
                        <div className="px-2.5 pb-1 font-mono text-[9.5px] uppercase tracking-wide text-[#777777]">
                          Project Contexts
                        </div>
                        {tracker.projects.map((proj) => {
                          const selected = focusedProject?.id === proj.id;
                          const live = isProjectLive(proj);
                          return (
                            <button
                              key={proj.id}
                              type="button"
                              onClick={() => {
                                setContextMenuOpen(false);
                                onSelectProjectContext(proj.id);
                              }}
                              className={`flex w-full items-center justify-between gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-[11.5px] transition ${
                                selected
                                  ? "bg-[#23201e] font-semibold text-[#e8e8e8]"
                                  : "text-[#bbbbbb] hover:bg-[#2a2a2a] hover:text-[#e8e8e8]"
                              }`}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    live ? "bg-[#32b877]" : "bg-[#585858]"
                                  }`}
                                />
                                <span className="truncate">{proj.name}</span>
                              </span>
                              <span className="shrink-0 font-mono text-[9.5px] text-[#777777]">
                                {proj.categories.length}c
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Center: Clean Borderless Nav Tabs (Play & Build | Lab & Apps) */}
        <nav
          aria-label="Spatial Tracker workspace"
          className="flex h-full items-stretch gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {PRIMARY_NAV_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onChangeTab(tab.id)}
                className={`relative inline-flex items-center gap-1.5 px-2.5 text-[11.5px] transition whitespace-nowrap ${
                  active
                    ? "font-semibold text-[#e8e8e8]"
                    : "text-[#888888] hover:text-[#e8e8e8]"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute right-2 bottom-0 left-2 h-[2px] bg-[#ff7a2c] transition-opacity ${
                    active ? "opacity-100" : "opacity-0"
                  }`}
                />
              </button>
            );
          })}

          <span
            aria-hidden="true"
            className="mx-1.5 h-4 w-px self-center bg-[#333333]"
          />

          {SECONDARY_NAV_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onChangeTab(tab.id)}
                className={`relative inline-flex items-center gap-1.5 px-2.5 text-[11.5px] transition whitespace-nowrap ${
                  active
                    ? "font-semibold text-[#e8e8e8]"
                    : "text-[#888888] hover:text-[#e8e8e8]"
                }`}
              >
                <span>{tab.label}</span>
                {tab.id === "datasets" && untaggedDatasetsCount > 0 && (
                  <span className="font-mono text-[9.5px] text-[#ff7a2c]">
                    {untaggedDatasetsCount}
                  </span>
                )}
                {tab.id === "powering" && tracker.projects.length > 0 && (
                  <span className="font-mono text-[9.5px] text-[#888888]">
                    {tracker.projects.length}
                  </span>
                )}
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute right-2 bottom-0 left-2 h-[2px] bg-[#ff7a2c] transition-opacity ${
                    active ? "opacity-100" : "opacity-0"
                  }`}
                />
              </button>
            );
          })}
        </nav>

        {/* Right: Quiet FPS Readout + Camera Source + Hardware Icon + Start/Stop */}
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-1 font-mono text-[10px] text-[#aaaaaa] whitespace-nowrap">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                bmWaiting
                  ? isReconnecting
                    ? "animate-pulse bg-amber-400"
                    : !tracker.serviceConnected || bmFfmpegMissing
                      ? "bg-rose-400"
                      : "animate-pulse bg-amber-400"
                  : tracker.running
                    ? "bg-[#32b877]"
                    : "bg-[#585858]"
              }`}
            />
            {bmWaiting
              ? isReconnecting
                ? "Reconnecting…"
                : !tracker.serviceConnected
                  ? "Offline"
                  : bmFfmpegMissing
                    ? "Setup"
                    : "Connecting…"
              : tracker.running
                ? `${tracker.summary.fps} FPS`
                : "Standby"}
          </span>

          <div ref={popoverRef} className="relative">
            <button
              type="button"
              data-testid="studio-source-picker"
              aria-expanded={popoverOpen}
              onClick={() => setPopoverOpen((v) => !v)}
              className="inline-flex h-7 items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#242424] px-2 font-mono text-[10.5px] text-[#dddddd] transition hover:border-[#555555] hover:text-[#e8e8e8]"
            >
              <Camera size={12} className="text-[#888888]" />
              <span className="max-w-[140px] truncate">{activeSourceLabel}</span>
              <span
                className={`h-1.5 w-1.5 rounded-full ${sourceDotClass}`}
                title={sourceDotTitle}
              />
              <ChevronDown size={11} className="text-[#888888]" />
            </button>

            {popoverOpen && (
              <div className="absolute top-8 right-0 z-50 w-[330px] rounded-[6px] border border-[#333333] bg-[#242424] p-3 text-[#dddddd] shadow-[0_18px_48px_rgba(0,0,0,0.65)]">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-mono text-[10px] font-medium tracking-wide text-[#888888] uppercase">
                    Camera Source
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setPopoverOpen(false);
                      onOpenHardwareModal();
                    }}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 py-0.5 text-[10.5px] text-[#bbbbbb] hover:border-[#555555] hover:text-[#e8e8e8]"
                  >
                    <SlidersHorizontal size={10} />
                    Models & Hardware
                  </button>
                </div>

                <div className="space-y-1">
                  {SOURCE_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const active = tracker.config.sourceKind === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setPopoverOpen(false);
                          if (opt.id === "recorded-video") {
                            void tracker.selectRecordedScenario(tracker.recordedScenario);
                          } else {
                            void tracker.start(opt.id);
                          }
                        }}
                        className={`flex w-full items-center gap-2.5 rounded-[4px] border px-2.5 py-2 text-left transition ${
                          active
                            ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                            : "border-transparent bg-[#202020] text-[#bbbbbb] hover:border-[#444444] hover:text-[#e8e8e8]"
                        }`}
                      >
                        <Icon size={13} className={active ? "text-[#ff7a2c]" : "text-[#888888]"} />
                        <div className="min-w-0 flex-1">
                          <div className="text-[11.5px] font-medium">{opt.label}</div>
                          <div className="truncate text-[10px] text-[#888888]">{opt.hint}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Webcam Device Picker */}
                {tracker.webcamDevices.length > 1 && (
                  <div className="mt-2.5 border-t border-[#333333] pt-2.5">
                    <label className="mb-1 block font-mono text-[10px] text-[#888888]">
                      Webcam Device
                    </label>
                    <select
                      value={tracker.selectedWebcamId}
                      onChange={(e) => void tracker.selectWebcamDevice(e.target.value)}
                      className="w-full rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1.5 text-[11px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                    >
                      {tracker.webcamDevices.map((d) => (
                        <option key={d.deviceId} value={d.deviceId} className="bg-[#242424]">
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Blackmagic SRT Status, Quick QR, Direct IP & Shutter Lock */}
                {tracker.config.sourceKind === "blackmagic" && (
                  <BlackmagicConnectCard
                    variant="popover"
                    onClosePopover={() => setPopoverOpen(false)}
                  />
                )}

                {/* Phone QR Display when Phone QR is active */}
                {tracker.config.sourceKind === "phone-qr" && tracker.phoneQr.qrSvgUri && (
                  <div className="mt-2.5 flex items-center gap-3 rounded-[4px] border border-[#333333] bg-[#202020] p-2">
                    <img
                      src={tracker.phoneQr.qrSvgUri}
                      alt="Phone camera QR code"
                      className="h-16 w-16 rounded-[4px] bg-white p-1"
                    />
                    <div className="min-w-0 flex-1 text-[10.5px]">
                      <div className="font-semibold text-[#e8e8e8]">
                        Room {tracker.phoneQr.roomCode}
                      </div>
                      <div className="text-[#888888]">{tracker.phoneQr.state}</div>
                    </div>
                  </div>
                )}

                {/* Demo Clip Picker when on Recorded Video */}
                {tracker.config.sourceKind === "recorded-video" && (
                  <div className="mt-2.5 border-t border-[#333333] pt-2.5">
                    <label className="mb-1 block font-mono text-[10px] text-[#888888]">
                      Demo Clip
                    </label>
                    <select
                      value={tracker.recordedScenario}
                      onChange={(e) =>
                        void tracker.selectRecordedScenario(
                          e.target.value as typeof tracker.recordedScenario,
                        )
                      }
                      className="w-full rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1.5 text-[11px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                    >
                      {BUILTIN_RECORDED_SCENARIOS.map((s) => (
                        <option key={s.id} value={s.id} className="bg-[#242424]">
                          {s.title}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Local :8770 Router Strip */}
                <div className="mt-2.5 flex items-center justify-between gap-2 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        tracker.serviceConnected
                          ? "bg-[#32b877]"
                          : isReconnecting
                            ? "animate-pulse bg-amber-400"
                            : tracker.bridgeLocalSupported
                              ? "bg-amber-400"
                              : "bg-[#585858]"
                      }`}
                    />
                    <div>
                      <div className="font-medium text-[#e8e8e8]">
                        Local Router :8770
                      </div>
                      <div className="text-[10px] text-[#888888]">
                        {tracker.serviceConnected
                          ? "ANE / CoreML Online"
                          : isReconnecting
                            ? "Reconnecting to :8770…"
                            : tracker.bridgeLocalSupported
                              ? "Not live — click Start or run `make`"
                              : "Browser Mode (run `make` locally)"}
                      </div>
                    </div>
                  </div>
                  {tracker.serviceConnected ? (
                    <button
                      type="button"
                      onClick={() => void tracker.stopLocalService()}
                      className="rounded-[4px] border border-[#333333] px-2 py-1 text-[10px] text-[#bbbbbb] hover:border-[#555555] hover:text-[#e8e8e8]"
                    >
                      Stop
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={tracker.bridgeStarting}
                      onClick={() => void tracker.startLocalService()}
                      className="rounded-[4px] bg-[#ff7a2c] px-2.5 py-1 text-[10px] font-semibold text-[#1d1d1d] hover:opacity-90 disabled:opacity-50"
                    >
                      {tracker.bridgeStarting ? "Starting…" : "Start"}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onOpenHardwareModal}
            title="Models & Hardware (:8770)"
            aria-label="Models and Hardware"
            className="grid h-7 w-7 place-items-center rounded-[4px] border border-transparent text-[#888888] transition hover:border-[#333333] hover:bg-[#242424] hover:text-[#e8e8e8]"
          >
            <Cpu size={13} />
          </button>

          <button
            type="button"
            onClick={() => (tracker.running ? tracker.stop() : void tracker.smartStart())}
            className={`inline-flex h-7 items-center gap-1.5 rounded-[4px] px-2.5 font-mono text-[10.5px] uppercase tracking-wide transition ${
              tracker.running
                ? "border border-[#333333] bg-[#272727] text-[#e8e8e8] hover:border-[#555555]"
                : "bg-[#ff7a2c] font-semibold text-[#1d1d1d] hover:opacity-90"
            }`}
          >
            {tracker.running ? <Square size={9} fill="currentColor" /> : <Play size={9} fill="currentColor" />}
            <span>{tracker.running ? "Stop" : "Start"}</span>
          </button>

          {consumerAction}
        </div>
      </div>
    </header>
  );
}
