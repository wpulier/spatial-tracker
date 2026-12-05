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

export type StudioTabId = "gym" | "sandbox" | "compare" | "datasets" | "defaults" | "powering";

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

const NAV_TABS: ReadonlyArray<{
  id: StudioTabId;
  label: string;
  icon: typeof Sparkles;
}> = [
  { id: "gym", label: "Gym", icon: Sparkles },
  { id: "sandbox", label: "Sandbox", icon: FlaskConical },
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
      ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
      : isReconnecting
        ? "animate-pulse bg-amber-400"
        : !tracker.serviceConnected || bmFfmpegMissing
          ? "bg-rose-400"
          : tracker.running
            ? "animate-pulse bg-amber-400"
            : "bg-amber-400/70"
    : tracker.serviceConnected
      ? "bg-emerald-400"
      : isReconnecting
        ? "animate-pulse bg-amber-400"
        : tracker.bridgeLocalSupported
          ? "bg-amber-400/85"
          : "bg-white/25";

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
    <header className="sticky top-0 z-40 h-[52px] border-b border-white/[0.08] bg-[#07090F]/90 backdrop-blur-2xl">
      <div className="mx-auto flex h-full max-w-[1520px] items-center justify-between gap-3 px-4">
        {/* Left: Calm Brand + Live Status Dot */}
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-white/12 bg-white/[0.05] text-emerald-300">
            <ScanLine size={14} />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold tracking-tight text-white">
              Spatial Tracker
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] text-white/70">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  bmWaiting
                    ? isReconnecting
                      ? "animate-pulse bg-amber-400"
                      : !tracker.serviceConnected || bmFfmpegMissing
                        ? "bg-rose-400"
                        : "animate-pulse bg-amber-400"
                    : tracker.running
                      ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
                      : "bg-white/30"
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

            {onSelectProjectContext && (
              <div ref={contextMenuRef} className="relative">
                <button
                  type="button"
                  data-testid="studio-project-context-switcher"
                  aria-expanded={contextMenuOpen}
                  onClick={() => setContextMenuOpen((v) => !v)}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-medium transition ${
                    focusedProject
                      ? "border-emerald-400/35 bg-emerald-500/12 text-emerald-100 hover:bg-emerald-500/20"
                      : "border-white/10 bg-white/[0.03] text-white/70 hover:border-white/20 hover:text-white"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      focusedProject
                        ? isProjectLive(focusedProject)
                          ? "bg-emerald-400"
                          : "bg-sky-300"
                        : "bg-white/35"
                    }`}
                  />
                  <span className="max-w-[120px] truncate">
                    {focusedProject ? focusedProject.name : "Global Studio"}
                  </span>
                  <ChevronDown size={11} className="opacity-65" />
                </button>

                {contextMenuOpen && (
                  <div className="absolute top-9 left-0 z-50 w-[250px] rounded-2xl border border-white/[0.12] bg-[#0B0F19]/96 p-1.5 text-white shadow-[0_24px_64px_rgba(0,0,0,0.75)] backdrop-blur-2xl">
                    <button
                      type="button"
                      onClick={() => {
                        setContextMenuOpen(false);
                        onSelectProjectContext(null);
                      }}
                      className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[11.5px] transition ${
                        !focusedProject
                          ? "bg-white/10 font-semibold text-white"
                          : "text-white/70 hover:bg-white/[0.06] hover:text-white"
                      }`}
                    >
                      <span>Global Studio</span>
                      <span className="font-mono text-[9.5px] text-white/40">All</span>
                    </button>

                    {tracker.projects.length > 0 && (
                      <div className="my-1 border-t border-white/[0.08] pt-1">
                        <div className="px-2.5 pb-1 font-mono text-[9.5px] uppercase tracking-wide text-white/40">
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
                              className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[11.5px] transition ${
                                selected
                                  ? "bg-emerald-500/18 font-semibold text-emerald-100"
                                  : "text-white/80 hover:bg-white/[0.06] hover:text-white"
                              }`}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    live ? "bg-emerald-400" : "bg-white/30"
                                  }`}
                                />
                                <span className="truncate">{proj.name}</span>
                              </span>
                              <span className="shrink-0 font-mono text-[9.5px] text-white/45">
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
            )}
          </div>
        </div>

        {/* Center: 4 Clean Top-Level Pills */}
        <nav
          aria-label="Spatial Tracker workspace"
          className="flex items-center gap-0.5 rounded-xl border border-white/[0.09] bg-white/[0.03] p-0.5"
        >
          {NAV_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onChangeTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition ${
                  active
                    ? "bg-white text-[#07090F] shadow-sm"
                    : "text-white/65 hover:bg-white/[0.06] hover:text-white"
                }`}
              >
                <Icon size={13} />
                <span>{tab.label}</span>
                {tab.id === "datasets" && untaggedDatasetsCount > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.25 font-mono text-[9.5px] font-semibold ${
                      active
                        ? "bg-amber-500/25 text-amber-900"
                        : "bg-amber-400/20 text-amber-200"
                    }`}
                  >
                    {untaggedDatasetsCount}
                  </span>
                )}
                {tab.id === "powering" && tracker.projects.length > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.25 font-mono text-[9.5px] font-semibold ${
                      active
                        ? "bg-emerald-500/20 text-emerald-900"
                        : "bg-emerald-400/15 text-emerald-300"
                    }`}
                  >
                    {tracker.projects.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Right: Unified Camera & Router Popover + Start/Stop + Consumer Action */}
        <div className="flex items-center gap-2">
          <div ref={popoverRef} className="relative">
            <button
              type="button"
              data-testid="studio-source-picker"
              aria-expanded={popoverOpen}
              onClick={() => setPopoverOpen((v) => !v)}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.04] px-2.5 text-[11.5px] font-medium text-white/85 transition hover:border-white/20 hover:bg-white/[0.08]"
            >
              <Camera size={13} className="text-white/65" />
              <span className="max-w-[148px] truncate">{activeSourceLabel}</span>
              <span
                className={`h-1.5 w-1.5 rounded-full ${sourceDotClass}`}
                title={sourceDotTitle}
              />
              <ChevronDown size={12} className="text-white/50" />
            </button>

            {popoverOpen && (
              <div className="absolute top-10 right-0 z-50 w-[330px] rounded-2xl border border-white/[0.12] bg-[#0B0F19]/96 p-3 text-white shadow-[0_24px_64px_rgba(0,0,0,0.75)] backdrop-blur-2xl">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-semibold tracking-wide text-white/60 uppercase">
                    Camera Source
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setPopoverOpen(false);
                      onOpenHardwareModal();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.05] px-2 py-0.5 text-[10.5px] text-white/80 hover:bg-white/10"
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
                        className={`flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition ${
                          active
                            ? "border-emerald-400/40 bg-emerald-500/12 text-white"
                            : "border-transparent bg-white/[0.02] text-white/75 hover:border-white/10 hover:bg-white/[0.06]"
                        }`}
                      >
                        <Icon size={14} className={active ? "text-emerald-300" : "text-white/55"} />
                        <div className="min-w-0 flex-1">
                          <div className="text-[11.5px] font-medium">{opt.label}</div>
                          <div className="truncate text-[10px] text-white/48">{opt.hint}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Webcam Device Picker */}
                {tracker.webcamDevices.length > 1 && (
                  <div className="mt-2.5 border-t border-white/[0.08] pt-2.5">
                    <label className="mb-1 block text-[10px] font-medium text-white/55">
                      Webcam Device
                    </label>
                    <select
                      value={tracker.selectedWebcamId}
                      onChange={(e) => void tracker.selectWebcamDevice(e.target.value)}
                      className="w-full rounded-lg border border-white/12 bg-black/50 px-2 py-1.5 text-[11px] text-white outline-none"
                    >
                      {tracker.webcamDevices.map((d) => (
                        <option key={d.deviceId} value={d.deviceId} className="bg-[#0B0F19]">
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
                  <div className="mt-2.5 flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.04] p-2">
                    <img
                      src={tracker.phoneQr.qrSvgUri}
                      alt="Phone camera QR code"
                      className="h-16 w-16 rounded-lg bg-white p-1"
                    />
                    <div className="min-w-0 flex-1 text-[10.5px]">
                      <div className="font-semibold text-white">
                        Room {tracker.phoneQr.roomCode}
                      </div>
                      <div className="text-white/55">{tracker.phoneQr.state}</div>
                    </div>
                  </div>
                )}

                {/* Demo Clip Picker when on Recorded Video */}
                {tracker.config.sourceKind === "recorded-video" && (
                  <div className="mt-2.5 border-t border-white/[0.08] pt-2.5">
                    <label className="mb-1 block text-[10px] font-medium text-white/55">
                      Demo Clip
                    </label>
                    <select
                      value={tracker.recordedScenario}
                      onChange={(e) =>
                        void tracker.selectRecordedScenario(
                          e.target.value as typeof tracker.recordedScenario,
                        )
                      }
                      className="w-full rounded-lg border border-white/12 bg-black/50 px-2 py-1.5 text-[11px] text-white outline-none"
                    >
                      {BUILTIN_RECORDED_SCENARIOS.map((s) => (
                        <option key={s.id} value={s.id} className="bg-[#0B0F19]">
                          {s.title}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Local :8770 Router Strip */}
                <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-2.5 py-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        tracker.serviceConnected
                          ? "bg-emerald-400"
                          : isReconnecting
                            ? "animate-pulse bg-amber-400"
                            : tracker.bridgeLocalSupported
                              ? "bg-amber-400"
                              : "bg-white/30"
                      }`}
                    />
                    <div>
                      <div className="font-medium text-white">
                        Local Router :8770
                      </div>
                      <div className="text-[10px] text-white/50">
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
                      className="rounded-lg border border-white/12 px-2 py-1 text-[10px] text-white/75 hover:bg-white/10"
                    >
                      Stop
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={tracker.bridgeStarting}
                      onClick={() => void tracker.startLocalService()}
                      className="rounded-lg bg-emerald-400 px-2.5 py-1 text-[10px] font-semibold text-[#05080D] hover:bg-emerald-300 disabled:opacity-50"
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
            onClick={() => (tracker.running ? tracker.stop() : void tracker.smartStart())}
            className={`inline-flex h-8 items-center gap-1.5 rounded-xl px-3 text-[11.5px] font-semibold transition ${
              tracker.running
                ? "border border-rose-400/35 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                : "bg-emerald-400 text-[#05080D] hover:bg-emerald-300"
            }`}
          >
            {tracker.running ? <Square size={11} /> : <Play size={11} />}
            <span>{tracker.running ? "Stop" : "Start"}</span>
          </button>

          {consumerAction}
        </div>
      </div>
    </header>
  );
}
