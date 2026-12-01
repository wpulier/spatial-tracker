"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Aperture,
  Check,
  Copy,
  Film,
  Play,
  QrCode,
  Radio,
  RefreshCw,
  Server,
  Video,
} from "lucide-react";
import { renderTrackerQrDataUri } from "../sources/qr-svg";
import { useSpatialTracker } from "./provider";

export interface BlackmagicConnectCardProps {
  /** "stage" renders the centered stage overlay when waiting for video; "popover" renders a compact panel inside the camera picker. */
  variant?: "stage" | "popover";
  /** Optional callback when user switches away from Blackmagic inside a popover */
  onClosePopover?: () => void;
}

const STAGE_LABELS: Record<string, string> = {
  explicit: "Checking pinned iPhone IP…",
  usb: "Checking USB Hotspot (172.20.10.1)…",
  remembered: "Reconnecting to last iPhone…",
  "lan-scan": "Scanning Wi-Fi LAN (:4444)…",
  bonjour: "Scanning Bonjour (_http._tcp)…",
  "subnet-scan": "Deep scanning Wi-Fi subnet…",
  found: "iPhone found — starting SRT…",
};

/**
 * Guided Blackmagic Camera SRT connection & diagnostics card for Spatial Tracker.
 * Mirrors proven 3-step auto-discovery, 1-time QR profile import, direct IP fallback,
 * and live cadence telemetry while keeping @spatial-tracker/sdk 100% standalone.
 */
export function BlackmagicConnectCard({
  variant = "stage",
  onClosePopover,
}: BlackmagicConnectCardProps) {
  const tracker = useSpatialTracker();
  const [showQr, setShowQr] = useState(false);
  const [showIpForm, setShowIpForm] = useState(false);
  const [ipDraft, setIpDraft] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const health = tracker.serviceHealth;
  const doctor = tracker.blackmagicDoctor;
  const phone = doctor?.phone ?? health?.phone ?? null;
  const isOnline = tracker.serviceConnected;
  const isReconnecting = tracker.serviceState === "reconnecting";
  const isLive = tracker.blackmagicLive;
  const ffmpegMissing = isOnline && (doctor?.ffmpegAvailable === false || health?.ffmpegAvailable === false);
  const needsSettings = Boolean(doctor?.needsSettings || phone?.needsSettings);
  const reachable = Boolean(phone?.reachable);
  const settingsUrl = doctor?.settingsUrl ?? health?.settingsUrl ?? null;
  const settingsFilename = doctor?.settingsFilename ?? health?.settingsFilename ?? "00-Tracker-Mac.xml";
  const discoveryStage = doctor?.discoveryStage ?? phone?.discoveryStage ?? null;
  const discoveryStageText = discoveryStage ? STAGE_LABELS[discoveryStage] ?? null : null;
  const discoveryIssue = doctor?.discoveryIssue ?? phone?.discoveryIssue ?? null;
  const cadence = doctor?.cadence ?? health?.cadence ?? null;

  const qrDataUri = useMemo(() => {
    if (!settingsUrl) return null;
    try {
      return renderTrackerQrDataUri(settingsUrl, 4);
    } catch {
      return null;
    }
  }, [settingsUrl]);

  const qrImgSrc = qrDataUri ?? (settingsUrl ? tracker.blackmagicSettingsQrUrl : null);

  const handleCopySettingsLink = () => {
    if (!settingsUrl || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(settingsUrl);
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 1800);
  };

  const handleSubmitIp = (e: React.FormEvent) => {
    e.preventDefault();
    void tracker.setBlackmagicPhoneHost(ipDraft.trim());
  };

  // Compact variant inside StudioTopBar camera popover (works both while connecting & while live!)
  if (variant === "popover") {
    return (
      <div className="mt-2.5 space-y-2 border-t border-white/[0.08] pt-2.5 text-[10.5px]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                isLive
                  ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
                  : isReconnecting
                    ? "animate-pulse bg-amber-400"
                    : ffmpegMissing || !isOnline
                      ? "bg-rose-400"
                      : "animate-pulse bg-amber-400"
              }`}
            />
            <span className="truncate font-medium text-white">
              {isLive
                ? `Live · ${phone?.via === "usb" ? "USB" : "Wi-Fi"}`
                : isReconnecting
                  ? "Reconnecting to :8770…"
                  : !isOnline
                    ? "Router :8770 Offline"
                    : ffmpegMissing
                      ? "FFmpeg SRT Missing"
                      : needsSettings
                        ? "1-Time QR Import Needed"
                        : reachable
                          ? "Starting SRT Video…"
                          : "Waiting for iPhone App"}
            </span>
          </div>
          {isLive && cadence?.fps ? (
            <span className="shrink-0 font-mono text-[9.5px] text-emerald-300">
              {Math.round(cadence.fps)} fps
              {cadence.p95Ms != null ? ` · ${Math.round(cadence.p95Ms)}ms` : ""}
              {phone?.battery != null ? ` · ${phone.battery}%` : ""}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!isOnline ? (
            <button
              type="button"
              disabled={tracker.bridgeStarting}
              onClick={() => void tracker.connectBlackmagic()}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-400 px-2.5 py-1 text-[10px] font-semibold text-[#05080D] hover:bg-emerald-300 disabled:opacity-50"
            >
              <Server size={10} />
              {tracker.bridgeStarting ? "Starting…" : "Start & Connect"}
            </button>
          ) : (
            <button
              type="button"
              disabled={tracker.blackmagicBusy}
              onClick={() =>
                void (isLive || reachable
                  ? tracker.restartBlackmagic(true)
                  : tracker.connectBlackmagic())
              }
              className="inline-flex items-center gap-1 rounded-lg bg-amber-400 px-2.5 py-1 text-[10px] font-semibold text-[#05080D] hover:bg-amber-300 disabled:opacity-50"
            >
              <RefreshCw size={10} className={tracker.blackmagicBusy ? "animate-spin" : ""} />
              {tracker.blackmagicBusy
                ? "Connecting…"
                : isLive || reachable
                  ? "Restart Video"
                  : "Connect Now"}
            </button>
          )}

          {isOnline && (
            <button
              type="button"
              onClick={() => setShowQr((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-medium transition ${
                showQr || needsSettings
                  ? "border-amber-300/50 bg-amber-400/18 text-amber-100"
                  : "border-white/12 bg-white/[0.04] text-white/80 hover:bg-white/10"
              }`}
            >
              <QrCode size={10} />
              Setup QR
            </button>
          )}

          {isLive && (
            <button
              type="button"
              disabled={tracker.blackmagicBusy}
              onClick={() =>
                void tracker.actBlackmagicPhone(
                  phone?.autoExposure === "Off" ? "auto" : "lock-tracking",
                )
              }
              title={
                phone?.autoExposure === "Off"
                  ? "Restore Auto exposure & continuous autofocus"
                  : "Lock 1/120s manual shutter, ISO 1600, 5000K WB to eliminate motion blur"
              }
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-medium transition disabled:opacity-50 ${
                phone?.autoExposure === "Off"
                  ? "border-amber-400/45 bg-amber-400/18 text-amber-100 hover:bg-amber-400/26"
                  : "border-sky-400/35 bg-sky-500/12 text-sky-100 hover:bg-sky-500/22"
              }`}
            >
              <Aperture size={10} />
              {phone?.autoExposure === "Off" ? "Auto Exp" : "Lock 1/120s"}
            </button>
          )}
        </div>

        {isLive && reachable && (
          <div className="flex items-center justify-between gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.025] px-2 py-1">
            <span className="text-[9.5px] font-medium text-white/55">iPhone Lens</span>
            <div className="flex items-center gap-1">
              {[13, 24, 48].map((mm) => {
                const active =
                  phone?.focalLength != null && Math.abs(phone.focalLength - mm) <= 4;
                return (
                  <button
                    key={mm}
                    type="button"
                    disabled={tracker.blackmagicBusy}
                    onClick={() => void tracker.actBlackmagicPhone("lens", mm)}
                    className={`rounded-md px-1.5 py-0.5 font-mono text-[9.5px] transition disabled:opacity-50 ${
                      active
                        ? "bg-amber-400/25 font-semibold text-amber-100 ring-1 ring-amber-300/45"
                        : "bg-white/[0.05] text-white/70 hover:bg-white/12 hover:text-white"
                    }`}
                  >
                    {mm}mm
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {isOnline && (showQr || needsSettings) && qrImgSrc && (
          <div className="flex items-center gap-2.5 rounded-xl border border-amber-400/30 bg-amber-400/[0.06] p-2">
            <img
              src={qrImgSrc}
              alt="Scan with iPhone to import Tracker SRT profile"
              className="h-16 w-16 shrink-0 rounded-lg bg-white p-1"
            />
            <div className="min-w-0 flex-1 space-y-1 text-[9.5px] leading-snug text-white/80">
              <div className="font-semibold text-amber-200">{settingsFilename}</div>
              <div>Scan → Download → Blackmagic ⚙ Live Stream › Import Stream Settings</div>
              {settingsUrl && (
                <button
                  type="button"
                  onClick={handleCopySettingsLink}
                  className="inline-flex items-center gap-1 rounded border border-white/15 bg-white/8 px-1.5 py-0.5 text-[9px] text-white/85 hover:bg-white/15"
                >
                  {copiedLink ? <Check size={9} /> : <Copy size={9} />}
                  {copiedLink ? "Copied!" : "Copy Safari Link"}
                </button>
              )}
            </div>
          </div>
        )}

        {isOnline && !isLive && (
          <form onSubmit={handleSubmitIp} className="flex items-center gap-1.5">
            <input
              type="text"
              aria-label="Direct iPhone IP"
              value={ipDraft}
              onChange={(e) => setIpDraft(e.target.value)}
              placeholder={
                phone?.explicitHost ||
                (phone?.rememberedHost ? `Last: ${phone.rememberedHost}` : "Direct iPhone IP…")
              }
              className="min-w-0 flex-1 rounded-lg border border-white/12 bg-black/50 px-2 py-1 font-mono text-[10px] text-white outline-none placeholder:text-white/35 focus:border-amber-400/50"
            />
            <button
              type="submit"
              disabled={tracker.blackmagicBusy || !ipDraft.trim()}
              className="shrink-0 rounded-lg border border-amber-400/35 bg-amber-400/15 px-2 py-1 text-[10px] font-medium text-amber-100 hover:bg-amber-400/25 disabled:opacity-40"
            >
              Pin IP
            </button>
            {phone?.explicitHost && (
              <button
                type="button"
                disabled={tracker.blackmagicBusy}
                onClick={() => {
                  setIpDraft("");
                  void tracker.setBlackmagicPhoneHost("");
                }}
                className="shrink-0 rounded-lg border border-white/12 px-1.5 py-1 text-[9.5px] text-white/70 hover:bg-white/10"
              >
                Auto
              </button>
            )}
          </form>
        )}

        {(tracker.blackmagicError || tracker.blackmagicNote || health?.lastError) && (
          <div
            className={`rounded-lg px-2 py-1 text-[9.5px] leading-snug ${
              tracker.blackmagicError || ffmpegMissing
                ? "border border-rose-400/30 bg-rose-950/50 text-rose-200"
                : "border border-white/10 bg-white/[0.04] text-white/75"
            }`}
          >
            {tracker.blackmagicError || (ffmpegMissing ? health?.lastError : null) || tracker.blackmagicNote}
          </div>
        )}
      </div>
    );
  }

  // Full stage overlay variant (shown cleanly over stage when Blackmagic is active but not yet streaming frames)
  const headline = tracker.bridgeStarting
    ? "Starting Local Router (:8770)…"
    : isReconnecting
      ? "Reconnecting to Local Router (:8770)…"
      : !isOnline
        ? "Local Router (:8770) Offline"
        : ffmpegMissing
          ? "Install SRT-Capable FFmpeg"
          : tracker.blackmagicBusy
            ? reachable
              ? `Starting SRT video from ${phone?.model || phone?.name || "iPhone"}…`
              : discoveryStageText || "Looking for your iPhone on USB & Wi-Fi…"
            : doctor?.headline || "Open Blackmagic Camera on iPhone";

  const showQrCard = isOnline && !ffmpegMissing && (showQr || needsSettings);

  return (
    <div
      data-testid="blackmagic-connect-card"
      className="absolute inset-0 z-30 flex items-center justify-center overflow-y-auto bg-[#05070D]/88 p-4 backdrop-blur-md"
    >
      <div className="flex max-h-full w-full max-w-[460px] flex-col items-center gap-3 overflow-y-auto rounded-2xl border border-white/[0.12] bg-[#0A0E18]/96 p-5 text-center shadow-[0_24px_72px_rgba(0,0,0,0.75)]">
        {/* Status Icon + Headline */}
        <div className="flex flex-col items-center gap-1.5">
          <div
            className={`grid h-10 w-10 place-items-center rounded-full border ${
              isReconnecting
                ? "border-amber-400/35 bg-amber-500/12 text-amber-300"
                : ffmpegMissing || !isOnline
                  ? "border-rose-400/35 bg-rose-500/12 text-rose-300"
                  : reachable
                    ? "border-emerald-400/35 bg-emerald-500/12 text-emerald-300"
                    : "border-amber-400/35 bg-amber-500/12 text-amber-300"
            }`}
          >
            {!isReconnecting && (ffmpegMissing || !isOnline) ? (
              <AlertTriangle size={18} />
            ) : (
              <Radio size={18} className="animate-pulse" />
            )}
          </div>
          <h3 className="text-[14px] font-semibold tracking-tight text-white">{headline}</h3>
          {isOnline && !ffmpegMissing && discoveryStageText && !reachable && (
            <span className="font-mono text-[10px] text-amber-200/85">{discoveryStageText}</span>
          )}
        </div>

        {/* 3-Step Live Connection Progress Bar */}
        <div className="flex flex-wrap items-center justify-center gap-1.5 font-mono text-[10px]">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 ${
              isOnline && !ffmpegMissing
                ? "border-emerald-400/35 bg-emerald-500/12 text-emerald-200"
                : tracker.bridgeStarting || isReconnecting
                  ? "border-amber-400/35 bg-amber-500/12 text-amber-200"
                  : "border-rose-400/35 bg-rose-500/12 text-rose-200"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isOnline && !ffmpegMissing
                  ? "bg-emerald-400"
                  : tracker.bridgeStarting
                    ? "animate-pulse bg-amber-400"
                    : "bg-rose-400"
              }`}
            />
            1. Router &amp; SRT
          </span>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 ${
              reachable
                ? "border-emerald-400/35 bg-emerald-500/12 text-emerald-200"
                : isOnline && !ffmpegMissing
                  ? "border-amber-400/35 bg-amber-500/12 text-amber-200"
                  : "border-white/10 bg-white/[0.03] text-white/40"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                reachable
                  ? "bg-emerald-400"
                  : isOnline && !ffmpegMissing
                    ? "animate-pulse bg-amber-400"
                    : "bg-white/25"
              }`}
            />
            {reachable
              ? `2. iPhone (${phone?.via === "usb" ? "USB" : "Wi-Fi"})`
              : "2. iPhone App"}
          </span>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 ${
              reachable && !needsSettings
                ? "border-amber-400/35 bg-amber-500/12 text-amber-200"
                : needsSettings
                  ? "border-amber-400/45 bg-amber-500/15 text-amber-100"
                  : "border-white/10 bg-white/[0.03] text-white/40"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                reachable ? "animate-pulse bg-amber-400" : "bg-white/25"
              }`}
            />
            {needsSettings ? "3. Scan 1-Time QR" : reachable ? "3. Starting SRT…" : "3. Live Video"}
          </span>
        </div>

        {/* Primary Action Row (hidden above QR when QR setup is shown) */}
        {!showQrCard && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {!isOnline ? (
              <button
                type="button"
                disabled={tracker.bridgeStarting}
                onClick={() => void tracker.connectBlackmagic()}
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400 px-5 py-1.5 text-[11.5px] font-semibold text-[#05080D] shadow-lg shadow-emerald-400/20 transition hover:bg-emerald-300 disabled:opacity-55"
              >
                {tracker.bridgeStarting ? (
                  <RefreshCw size={12} className="animate-spin" />
                ) : (
                  <Server size={12} />
                )}
                {tracker.bridgeStarting ? "Starting :8770…" : "Start Local Router (:8770)"}
              </button>
            ) : ffmpegMissing ? (
              <button
                type="button"
                disabled={tracker.blackmagicBusy}
                onClick={() => void tracker.restartBlackmagic(false)}
                className="inline-flex items-center gap-1.5 rounded-full bg-amber-400 px-5 py-1.5 text-[11.5px] font-semibold text-[#05080D] hover:bg-amber-300 disabled:opacity-55"
              >
                <RefreshCw size={12} className={tracker.blackmagicBusy ? "animate-spin" : ""} />
                Re-check FFmpeg SRT
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={tracker.blackmagicBusy}
                  onClick={() =>
                    void (reachable ? tracker.restartBlackmagic(true) : tracker.connectBlackmagic())
                  }
                  className="inline-flex items-center gap-1.5 rounded-full bg-amber-400 px-5 py-1.5 text-[11.5px] font-semibold text-[#05080D] shadow-lg shadow-amber-400/20 transition hover:bg-amber-300 disabled:opacity-55"
                >
                  {tracker.blackmagicBusy ? (
                    <RefreshCw size={12} className="animate-spin" />
                  ) : (
                    <Play size={12} />
                  )}
                  {tracker.blackmagicBusy
                    ? "Connecting…"
                    : reachable
                      ? "Restart Video"
                      : "Connect Blackmagic"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowQr(true)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] px-3.5 py-1.5 text-[11px] font-medium text-white/85 hover:bg-white/12"
                >
                  <QrCode size={12} />
                  Setup QR
                </button>
              </>
            )}
          </div>
        )}

        {/* CASE 1: Local Router (:8770) Offline */}
        {!isOnline && (
          <div className="w-full space-y-2 rounded-xl border border-white/10 bg-white/[0.03] p-3 text-left text-[11px] text-white/75">
            <p className="leading-snug">
              Blackmagic Camera streams low-latency SRT video directly to the local Spatial Router
              on <code className="font-mono text-white/90">:8770</code> (UDP{" "}
              <code className="font-mono text-white/90">:9720</code>).
            </p>
            {!tracker.bridgeLocalSupported && (
              <div className="flex items-center gap-1.5">
                <code className="min-w-0 flex-1 truncate rounded-lg bg-black/55 px-2.5 py-1.5 font-mono text-[10px] text-emerald-200">
                  make
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText("make");
                    setCopiedCmd(true);
                    window.setTimeout(() => setCopiedCmd(false), 1600);
                  }}
                  className="shrink-0 rounded-lg border border-white/15 bg-white/8 px-2.5 py-1 text-[10px] text-white/85 hover:bg-white/15"
                >
                  {copiedCmd ? "Copied!" : "Copy"}
                </button>
              </div>
            )}
          </div>
        )}

        {/* CASE 2: FFmpeg with SRT Missing */}
        {ffmpegMissing && (
          <div className="w-full space-y-2 rounded-xl border border-rose-400/30 bg-rose-950/35 p-3 text-left text-[11px] text-rose-100">
            <div className="font-semibold">SRT-enabled FFmpeg not found on this Mac</div>
            <p className="text-[10.5px] leading-snug text-rose-100/80">
              Standard Homebrew <code className="font-mono">ffmpeg</code> omits the SRT protocol.
              Install <code className="font-mono">ffmpeg-full</code> once and restart:
            </p>
            <div className="flex items-center gap-1.5">
              <code className="min-w-0 flex-1 truncate rounded-lg bg-black/55 px-2.5 py-1.5 font-mono text-[10px] text-amber-200">
                brew install ffmpeg-full
              </code>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText("brew install ffmpeg-full");
                  setCopiedCmd(true);
                  window.setTimeout(() => setCopiedCmd(false), 1600);
                }}
                className="shrink-0 rounded-lg border border-white/15 bg-white/8 px-2.5 py-1 text-[10px] text-white/85 hover:bg-white/15"
              >
                {copiedCmd ? "Copied!" : "Copy"}
              </button>
            </div>
          </div>
        )}

        {/* CASE 3: 1-Time QR Setup for Tracker SRT (:9720) */}
        {showQrCard && (
          <div className="w-full space-y-2.5 rounded-xl border border-amber-400/35 bg-amber-400/[0.06] p-3 text-left">
            <div className="flex items-center gap-3">
              <div className="flex shrink-0 flex-col items-center gap-1 rounded-xl bg-white p-1.5 shadow-md">
                {qrImgSrc ? (
                  <img
                    src={qrImgSrc}
                    alt={`QR code to import ${settingsFilename}`}
                    className="h-24 w-24"
                  />
                ) : (
                  <div className="grid h-24 w-24 place-items-center text-center font-mono text-[9px] text-slate-600">
                    Connect Wi-Fi or USB for QR
                  </div>
                )}
                <span className="font-mono text-[8.5px] font-semibold text-slate-700">
                  Scan with iPhone
                </span>
              </div>

              <div className="min-w-0 flex-1 space-y-1 text-[10.5px] leading-snug text-white/80">
                <div className="font-semibold text-amber-200">
                  {doctor?.macWifiIp
                    ? `1-Time Tracker SRT Setup (${doctor.macWifiIp})`
                    : "1-Time Tracker SRT Setup on iPhone"}
                </div>
                <ol className="list-decimal space-y-0.5 pl-4 text-[10px] text-white/75">
                  <li>
                    Scan QR with iPhone Camera (or paste link in iPhone Safari) → tap{" "}
                    <strong className="text-white">Download</strong>
                  </li>
                  <li>
                    In Blackmagic Camera: <strong className="text-white">⚙ Settings</strong> →{" "}
                    <strong className="text-white">Live Stream › Platform › Import Stream Settings</strong>{" "}
                    → tap <strong className="font-mono text-amber-200">{settingsFilename}</strong>
                  </li>
                  <li>
                    Return to the <strong className="text-white">Camera</strong> tab — video starts
                    automatically!
                  </li>
                </ol>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-white/10 pt-2">
              {settingsUrl && (
                <button
                  type="button"
                  onClick={handleCopySettingsLink}
                  className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/8 px-2.5 py-1 text-[10px] text-white/85 hover:bg-white/15"
                >
                  {copiedLink ? <Check size={10} /> : <Copy size={10} />}
                  {copiedLink ? "Copied link!" : "Copy link for iPhone Safari"}
                </button>
              )}
              <div className="ml-auto flex items-center gap-1.5">
                {!needsSettings && (
                  <button
                    type="button"
                    onClick={() => setShowQr(false)}
                    className="rounded-full border border-white/12 px-2.5 py-1 text-[10px] text-white/65 hover:text-white"
                  >
                    Back
                  </button>
                )}
                <button
                  type="button"
                  disabled={tracker.blackmagicBusy}
                  onClick={() => void tracker.connectBlackmagic()}
                  className="inline-flex items-center gap-1 rounded-full bg-amber-400 px-3 py-1 text-[10px] font-semibold text-[#05080D] hover:bg-amber-300 disabled:opacity-50"
                >
                  <RefreshCw size={10} className={tracker.blackmagicBusy ? "animate-spin" : ""} />
                  I&apos;ve Imported It — Connect
                </button>
              </div>
            </div>
          </div>
        )}

        {/* CASE 4: Router Online & FFmpeg Ready, waiting for iPhone App */}
        {isOnline && !ffmpegMissing && !reachable && !showQrCard && (
          <div className="w-full space-y-2 rounded-xl border border-white/10 bg-white/[0.035] p-3 text-left text-[10.5px] leading-snug text-white/75">
            {discoveryIssue ? (
              <div className="space-y-1 text-amber-200">
                <div className="font-semibold">macOS blocked local network scan</div>
                <p className="text-[10px] text-amber-100/80">{discoveryIssue}</p>
              </div>
            ) : (
              <>
                <div className="font-semibold text-white/90">
                  Inside the Blackmagic Camera app (not iPhone Settings):
                </div>
                <ol className="list-decimal space-y-0.5 pl-4 text-[10px] text-white/75">
                  <li>
                    Open <strong className="text-white">Blackmagic Camera</strong> &amp; tap{" "}
                    <strong className="text-white">⚙ Settings</strong> (bottom right)
                  </li>
                  <li>
                    Scroll to <strong className="text-white">Network Access</strong> → turn{" "}
                    <strong className="text-emerald-300">HTTP Server ON</strong>
                  </li>
                  <li>
                    Turn <strong className="text-white">Remote Camera Control</strong>{" "}
                    <strong className="text-amber-200">OFF</strong>
                  </li>
                  <li>
                    Keep the app open on the same Wi-Fi
                    {doctor?.macWifiIp ? ` (${doctor.macWifiIp})` : ""} — or plug in a{" "}
                    <strong className="text-white">USB cable</strong> (Personal Hotspot ON)
                  </li>
                </ol>
              </>
            )}

            <div className="pt-1">
              {showIpForm || phone?.explicitHost || discoveryIssue ? (
                <form onSubmit={handleSubmitIp} className="space-y-1">
                  <div className="text-[9.5px] text-white/45">
                    Find iPhone IP in iPhone Settings › Wi-Fi › tap ⓘ
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      aria-label="Direct iPhone IP address"
                      type="text"
                      placeholder={
                        phone?.explicitHost ||
                        (phone?.rememberedHost
                          ? `Last: ${phone.rememberedHost}`
                          : "e.g. 192.168.82.114")
                      }
                      value={ipDraft}
                      onChange={(e) => setIpDraft(e.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/55 px-2.5 py-1 font-mono text-[10px] text-white outline-none placeholder:text-white/35 focus:border-amber-400/50"
                    />
                    <button
                      type="submit"
                      disabled={tracker.blackmagicBusy || !ipDraft.trim()}
                      className="shrink-0 rounded-lg bg-amber-400/20 px-2.5 py-1 text-[10px] font-medium text-amber-200 ring-1 ring-amber-300/40 hover:bg-amber-400/30 disabled:opacity-40"
                    >
                      Connect IP
                    </button>
                    {phone?.explicitHost && (
                      <button
                        type="button"
                        disabled={tracker.blackmagicBusy}
                        onClick={() => {
                          setIpDraft("");
                          void tracker.setBlackmagicPhoneHost("");
                        }}
                        className="shrink-0 rounded-lg border border-white/15 bg-white/8 px-2 py-1 text-[10px] text-white/70 hover:bg-white/14"
                      >
                        Auto
                      </button>
                    )}
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowIpForm(true)}
                  className="text-[10px] text-amber-300/85 underline underline-offset-2 hover:text-amber-200"
                >
                  Still not connecting? Enter iPhone IP directly
                </button>
              )}
            </div>
          </div>
        )}

        {/* CASE 5: iPhone Reachable — Starting SRT Video (or quality/stream warning) */}
        {isOnline && !ffmpegMissing && reachable && !showQrCard && (
          <div
            className={`w-full space-y-1 rounded-xl border p-3 text-left text-[10.5px] ${
              phone?.error
                ? "border-amber-400/35 bg-amber-400/[0.08] text-amber-100"
                : "border-emerald-400/30 bg-emerald-500/[0.08] text-emerald-100"
            }`}
          >
            <div className="font-semibold">
              {phone?.error
                ? "One quick setting on iPhone:"
                : `Connected to ${phone?.model || phone?.name || "iPhone"} over ${phone?.via === "usb" ? "USB" : "Wi-Fi"}`}
            </div>
            <p className="text-[10px] leading-relaxed opacity-85">
              {phone?.error ||
                `Starting live SRT stream on UDP :${doctor?.srtPort ?? 9720} (usually 1–3 seconds). If iPhone Mirroring is open on your Mac, close it so iOS releases the camera.`}
            </p>
          </div>
        )}

        {/* Live Error / Note Banner */}
        {(tracker.blackmagicError || tracker.blackmagicNote) && (
          <p
            className={`w-full rounded-lg px-2.5 py-1.5 text-[10px] ${
              tracker.blackmagicError
                ? "border border-rose-400/35 bg-rose-950/50 text-rose-200"
                : "border border-white/12 bg-white/[0.04] text-white/80"
            }`}
          >
            {tracker.blackmagicError || tracker.blackmagicNote}
          </p>
        )}

        {/* Quick Alternative Sources (never trap the user) */}
        <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5 text-[10px] text-white/48">
          <button
            type="button"
            onClick={() => {
              onClosePopover?.();
              void tracker.start("webcam");
            }}
            className="inline-flex items-center gap-1 underline decoration-white/25 underline-offset-2 hover:text-white/85"
          >
            <Video size={10} /> Use Webcam
          </button>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => {
              onClosePopover?.();
              void tracker.start("phone-qr");
            }}
            className="underline decoration-white/25 underline-offset-2 hover:text-white/85"
          >
            Phone QR Stream
          </button>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => {
              onClosePopover?.();
              void tracker.selectRecordedScenario(tracker.recordedScenario);
            }}
            className="inline-flex items-center gap-1 underline decoration-white/25 underline-offset-2 hover:text-white/85"
          >
            <Film size={10} /> Demo Clip
          </button>
        </div>
      </div>
    </div>
  );
}
