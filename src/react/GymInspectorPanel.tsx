"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Download,
  Shield,
  Sliders,
  Trash2,
  Upload,
} from "lucide-react";
import {
  analyzeProfileConflicts,
  type ValidationScenarioId,
} from "../processors/scenarios-multimodal";
import {
  ALL_ACTION_CHANNELS,
  type ActionChannelId,
  type AimBinding,
  type CloseBinding,
  type ExperienceActionId,
  type GrabThrowBinding,
  type PanBinding,
  type PointerMappingMode,
  type SelectBinding,
  type SpatialGestureKind,
  type WalkDepthBinding,
  type ZoomBinding,
} from "../protocol";
import { useLiveGestureState } from "./ActiveGesturePill";
import { useSpatialTracker } from "./provider";
import type { StageTelemetrySnapshot } from "./ValidationHeroStage";

export interface GymInspectorPanelProps {
  scenarioId: ValidationScenarioId | (string & {});
  /** Exact Gym context name (e.g. "Face & Gaze" or "Sky Navigation") */
  contextTitle?: string;
  /** Actions relevant to the current Gym scenario (shown first; extras collapse cleanly) */
  relevantActions?: readonly ExperienceActionId[];
  onSelectScenario?: (id: ValidationScenarioId) => void;
  telemetry: StageTelemetrySnapshot | null;
  intendedGesture: SpatialGestureKind | null;
  onSelectIntendedGesture: (g: SpatialGestureKind | null) => void;
  onResetArena: () => void;
  onActionFeedback?: (message: string) => void;
}

const CHANNEL_META: Record<ActionChannelId, { label: string; hint: string }> = {
  aim: { label: "Move Cursor", hint: "Point, gaze, or tilt head to steer" },
  select: { label: "Click / Select", hint: "Pinch, dwell, wink, or poke to confirm" },
  pan: { label: "Pan / Drag", hint: "Slide the viewport or rotate the sky" },
  zoom: { label: "Zoom In / Out", hint: "2-hand spread, wrist dial, or lean in" },
  grabThrow: { label: "Pick Up / Throw", hint: "Grab cards & release with momentum" },
  close: { label: "Close / Clear", hint: "Swipe away or shake head to dismiss" },
  walkDepth: { label: "Step Forward / Back", hint: "Move closer or farther in 3D space" },
};

/**
 * Redesigned Human-First Controls & Presets Panel (formerly "Actions & Defaults"):
 * - Clearly anchored to the active Gym scenario & shows which action is firing LIVE
 * - Surfaces relevant actions first (collapsing unused OFF channels into "+ More actions")
 * - Replaces the 18-pill preset wall with a sleek 1-line Preset Switcher + Save/JSON bar
 */
export function GymInspectorPanel({
  contextTitle,
  relevantActions,
  telemetry,
  onSelectIntendedGesture,
  onActionFeedback,
}: GymInspectorPanelProps) {
  const tracker = useSpatialTracker();
  const liveGesture = useLiveGestureState();
  const profile = tracker.activeUxProfile;
  const conflicts = analyzeProfileConflicts(profile);
  const diag = telemetry?.diagnostics ?? null;

  const [showOtherActions, setShowOtherActions] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);

  const announce = (msg: string) => {
    setProfileNotice(msg);
    onActionFeedback?.(msg);
    window.setTimeout(() => setProfileNotice((prev) => (prev === msg ? null : prev)), 2400);
  };

  const applyChannelPreset = (label: string, activeChannels: ActionChannelId[]) => {
    tracker.updateActiveUxProfile((prev) => {
      const nextEnabled = {} as Record<ActionChannelId, boolean>;
      for (const ch of ALL_ACTION_CHANNELS) {
        nextEnabled[ch] = activeChannels.includes(ch);
      }
      return { ...prev, enabledChannels: nextEnabled };
    });
    onSelectIntendedGesture(null);
    announce(`Listening → ${label}`);
  };

  const toggleChannel = (ch: ActionChannelId) => {
    const nextOn = !profile.enabledChannels[ch];
    tracker.updateActiveUxProfile((prev) => ({
      ...prev,
      enabledChannels: {
        ...prev.enabledChannels,
        [ch]: nextOn,
      },
    }));
    onActionFeedback?.(`${CHANNEL_META[ch].label} ${nextOn ? "ON" : "OFF"}`);
  };

  const relevantSet = new Set<string>(relevantActions ?? []);
  const hasScopedRelevance = relevantSet.size > 0 && relevantSet.size < ALL_ACTION_CHANNELS.length;

  // Always show relevant channels AND any currently enabled channel; fold the rest cleanly
  const primaryChannels: ActionChannelId[] = hasScopedRelevance
    ? ALL_ACTION_CHANNELS.filter((ch) => relevantSet.has(ch) || profile.enabledChannels[ch])
    : [...ALL_ACTION_CHANNELS];
  const hiddenChannels: ActionChannelId[] = hasScopedRelevance
    ? ALL_ACTION_CHANNELS.filter((ch) => !relevantSet.has(ch) && !profile.enabledChannels[ch])
    : [];

  const enabledCount = ALL_ACTION_CHANNELS.filter((ch) => profile.enabledChannels[ch]).length;
  const usesHeadOrEye =
    profile.enabledChannels.aim &&
    (profile.bindings.aim === "head-steer" || profile.bindings.aim === "eye-gaze");

  const quickPresets: Array<{ id: string; label: string; channels: ActionChannelId[] }> = [
    ...(hasScopedRelevance
      ? [
          {
            id: "stage",
            label: "Stage Fit",
            channels: ALL_ACTION_CHANNELS.filter((ch) => relevantSet.has(ch)),
          },
        ]
      : []),
    { id: "aim-click", label: "Aim + Click", channels: ["aim", "select"] },
    { id: "pan-zoom", label: "Pan + Zoom", channels: ["pan", "zoom"] },
    { id: "all", label: "All 7 On", channels: [...ALL_ACTION_CHANNELS] },
  ];

  const isPresetActive = (channels: ActionChannelId[]) =>
    ALL_ACTION_CHANNELS.every((ch) => profile.enabledChannels[ch] === channels.includes(ch));

  const renderChannelRow = (ch: ActionChannelId) => {
    const on = profile.enabledChannels[ch];
    const meta = CHANNEL_META[ch];
    const isFiring = tracker.running && liveGesture.active && liveGesture.channel === ch;

    return (
      <div
        key={ch}
        className={`flex items-center justify-between gap-2.5 rounded-xl border px-2.5 py-2 transition ${
          isFiring
            ? "border-emerald-400/60 bg-emerald-500/[0.12] shadow-[0_0_16px_rgba(52,211,153,0.14)]"
            : on
              ? "border-white/[0.10] bg-[#0B101B]"
              : "border-white/[0.05] bg-[#070A11] opacity-65 hover:opacity-100"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={`Toggle ${meta.label}`}
            onClick={() => toggleChannel(ch)}
            className={`shrink-0 rounded-lg border px-2 py-0.5 text-[9.5px] font-semibold transition ${
              on
                ? "border-emerald-400/45 bg-emerald-400/20 text-emerald-200"
                : "border-white/12 bg-white/[0.04] text-white/45 hover:text-white/80"
            }`}
          >
            {on ? "ON" : "OFF"}
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-white">
              <span className="truncate">{meta.label}</span>
              {isFiring && (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-400/20 px-1 py-0.5 font-mono text-[8.5px] font-bold text-emerald-200">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  LIVE
                </span>
              )}
            </div>
            <div className="truncate text-[9.5px] text-white/45">{meta.hint}</div>
          </div>
        </div>

        <div className="shrink-0">
          {ch === "aim" && (
            <select
              aria-label="Aim binding"
              value={profile.bindings.aim}
              onChange={(e) => {
                const val = e.target.value as AimBinding;
                tracker.updateActiveUxProfile((prev) => ({
                  ...prev,
                  bindings: { ...prev.bindings, aim: val },
                }));
              }}
              className="max-w-[144px] rounded-lg border border-white/12 bg-[#07090F] px-2 py-1 text-[10.5px] text-white outline-none focus:border-emerald-400/50"
            >
              <option value="palm-center">Open Hand (Palm)</option>
              <option value="relaxed-hand">Relaxed Hand</option>
              <option value="index-ray">Index Finger Point</option>
              <option value="head-steer">Head Tilt</option>
              <option value="eye-gaze">Eye Gaze</option>
            </select>
          )}
          {ch === "select" && (
            <select
              aria-label="Select binding"
              value={profile.bindings.select}
              onChange={(e) => {
                const val = e.target.value as SelectBinding;
                tracker.updateActiveUxProfile((prev) => ({
                  ...prev,
                  bindings: { ...prev.bindings, select: val },
                }));
              }}
              className="max-w-[144px] rounded-lg border border-white/12 bg-[#07090F] px-2 py-1 text-[10.5px] text-white outline-none focus:border-emerald-400/50"
            >
              <option value="pinch-down">Instant Pinch (0ms)</option>
              <option value="pinch-release">Pinch Tap (release)</option>
              <option value="depth-poke">Push Forward (Depth)</option>
              <option value="depth-glass-poke">Glass Wall Poke</option>
              <option value="dwell-hold">Hold Still (600ms)</option>
              <option value="brow-raise">Eyebrow Raise</option>
              <option value="wink">One-Eye Wink</option>
              <option value="wink-left">Left Eye Wink</option>
              <option value="wink-right">Right Eye Wink</option>
              <option value="cheek-puff-trigger">Cheek Puff</option>
              <option value="jaw-drop-trigger">Jaw Drop</option>
              <option value="thumb-middle-chord">Thumb + Middle</option>
              <option value="thumb-ring-chord">Thumb + Ring</option>
              <option value="thumb-pinky-chord">Thumb + Pinky</option>
              <option value="yamnet-custom-sound">Custom Sound</option>
            </select>
          )}
          {ch === "pan" && (
            <select
              aria-label="Pan binding"
              value={profile.bindings.pan}
              onChange={(e) => {
                const val = e.target.value as PanBinding;
                tracker.updateActiveUxProfile((prev) => ({
                  ...prev,
                  bindings: { ...prev.bindings, pan: val },
                }));
              }}
              className="max-w-[144px] rounded-lg border border-white/12 bg-[#07090F] px-2 py-1 text-[10.5px] text-white outline-none focus:border-emerald-400/50"
            >
              <option value="fist-drag">Closed Fist (1:1)</option>
              <option value="pinch-drag">Pinch &amp; Drag</option>
              <option value="fist-velocity">Fist Joystick</option>
            </select>
          )}
          {ch === "zoom" && (
            <select
              aria-label="Zoom binding"
              value={profile.bindings.zoom}
              onChange={(e) => {
                const val = e.target.value as ZoomBinding;
                tracker.updateActiveUxProfile((prev) => ({
                  ...prev,
                  bindings: { ...prev.bindings, zoom: val },
                }));
              }}
              className="max-w-[144px] rounded-lg border border-white/12 bg-[#07090F] px-2 py-1 text-[10.5px] text-white outline-none focus:border-emerald-400/50"
            >
              <option value="two-hand-pinch">2-Hand Pinch</option>
              <option value="two-hand-palm">2-Hand Palms</option>
              <option value="wrist-roll-dial">Wrist-Roll Dial</option>
              <option value="walk-depth">Lean Closer</option>
            </select>
          )}
          {ch === "grabThrow" && (
            <select
              aria-label="Grab and throw binding"
              value={profile.bindings.grabThrow}
              onChange={(e) => {
                const val = e.target.value as GrabThrowBinding;
                tracker.updateActiveUxProfile((prev) => ({
                  ...prev,
                  bindings: { ...prev.bindings, grabThrow: val },
                }));
              }}
              className="max-w-[144px] rounded-lg border border-white/12 bg-[#07090F] px-2 py-1 text-[10.5px] text-white outline-none focus:border-emerald-400/50"
            >
              <option value="pinch-grab">Pinch Grab</option>
              <option value="fist-grab">Closed Fist Grab</option>
            </select>
          )}
          {ch === "close" && (
            <select
              aria-label="Close binding"
              value={profile.bindings.close}
              onChange={(e) => {
                const val = e.target.value as CloseBinding;
                tracker.updateActiveUxProfile((prev) => ({
                  ...prev,
                  bindings: { ...prev.bindings, close: val },
                }));
              }}
              className="max-w-[144px] rounded-lg border border-white/12 bg-[#07090F] px-2 py-1 text-[10.5px] text-white outline-none focus:border-emerald-400/50"
            >
              <option value="swipe-away">Quick Swipe Away</option>
              <option value="open-palm-hold">Open Palm Hold</option>
              <option value="shake-cancel">Head Shake Cancel</option>
              <option value="flow-loom-brake">Optical-Flow Brake</option>
            </select>
          )}
          {ch === "walkDepth" && (
            <select
              aria-label="Walk depth binding"
              value={profile.bindings.walkDepth}
              onChange={(e) => {
                const val = e.target.value as WalkDepthBinding;
                tracker.updateActiveUxProfile((prev) => ({
                  ...prev,
                  bindings: { ...prev.bindings, walkDepth: val },
                }));
              }}
              className="max-w-[144px] rounded-lg border border-white/12 bg-[#07090F] px-2 py-1 text-[10.5px] text-white outline-none focus:border-emerald-400/50"
            >
              <option value="proxemic-scale">Shoulders + Face</option>
              <option value="body-3d-depth">3D Body Depth</option>
              <option value="dense-depth">Depth Map</option>
            </select>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 text-[11px]">
      {/* LIVE STATUS STRIP (Anchored cleanly to current Gym stage & active gesture!) */}
      <div className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#0B101B] px-3 py-2">
        <div className="min-w-0">
          <div className="text-[9.5px] font-medium tracking-wider text-white/45 uppercase">
            {contextTitle ? `Active on ${contextTitle}` : "Live Input Status"}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] font-semibold text-white">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{
                backgroundColor:
                  tracker.running && liveGesture.active ? liveGesture.accentHex : "rgba(255,255,255,0.28)",
              }}
            />
            <span className="truncate">
              {tracker.running
                ? liveGesture.active
                  ? liveGesture.label
                  : "Listening — make a gesture on camera"
                : "Camera standby"}
            </span>
          </div>
        </div>
        <span className="shrink-0 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[9.5px] text-emerald-300">
          {enabledCount}/7 on
        </span>
      </div>

      {/* SECTION 1: ACTIONS & GESTURE BINDINGS */}
      <section className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-[#0F131D] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-white">
            <Sliders size={12} className="text-emerald-300" />
            Gesture Actions
          </span>
          <div className="flex flex-wrap items-center gap-1">
            {quickPresets.map((preset) => {
              const active = isPresetActive(preset.channels);
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => applyChannelPreset(preset.label, preset.channels)}
                  className={`rounded-lg border px-2 py-0.5 text-[9.5px] font-medium transition ${
                    active
                      ? "border-white/90 bg-white font-semibold text-[#07090E]"
                      : "border-white/[0.08] bg-white/[0.03] text-white/65 hover:border-white/20 hover:text-white"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        {diag?.requiredCapabilityWarning && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-400/35 bg-amber-500/12 px-2.5 py-2 text-[10px] text-amber-100">
            <span>{diag.requiredCapabilityWarning}</span>
            <button
              type="button"
              onClick={() => {
                tracker.updateSlot("face", { enabled: true, primaryEngineId: "browser:mediapipe-face" });
                tracker.updateLayers({ face: true });
                announce("Enabled MediaPipe Face");
              }}
              className="shrink-0 rounded-lg bg-amber-300 px-2 py-0.5 text-[9.5px] font-semibold text-[#05080D]"
            >
              Enable Face
            </button>
          </div>
        )}

        <div className="space-y-1.5">{primaryChannels.map(renderChannelRow)}</div>

        {hiddenChannels.length > 0 && (
          <div className="pt-0.5">
            <button
              type="button"
              onClick={() => setShowOtherActions((v) => !v)}
              className="inline-flex items-center gap-1 text-[10px] font-medium text-white/50 hover:text-white/80"
            >
              {showOtherActions ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              {showOtherActions
                ? "Hide unused actions"
                : `More actions (${hiddenChannels.length} OFF)`}
            </button>
            {showOtherActions && (
              <div className="mt-1.5 space-y-1.5">{hiddenChannels.map(renderChannelRow)}</div>
            )}
          </div>
        )}

        {/* Ergonomics & Safety Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-2.5 text-[10px]">
          <label className="flex items-center gap-1.5 text-white/70">
            <span>Reach Zone:</span>
            <select
              aria-label="Pointer mapping mode"
              value={profile.pointerMapping}
              onChange={(e) => {
                const val = e.target.value as PointerMappingMode;
                tracker.updateActiveUxProfile((prev) => ({
                  ...prev,
                  pointerMapping: val,
                }));
              }}
              className="rounded-lg border border-white/12 bg-[#07090F] px-2 py-0.5 text-[10px] text-white"
            >
              <option value="comfort-box">Comfort Box (Relaxed)</option>
              <option value="full-frame">Full Camera (1:1 AR)</option>
              <option value="relative-trackpad">Trackpad (Relative)</option>
            </select>
          </label>

          <div className="flex items-center gap-2.5">
            {usesHeadOrEye && (
              <button
                type="button"
                onClick={() => tracker.calibrateNeutral(650)}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-400/35 bg-sky-500/12 px-2 py-0.5 text-[9.5px] font-semibold text-sky-100 hover:bg-sky-500/24"
              >
                <Crosshair size={10} />
                Center Neutral
              </button>
            )}
            <label
              className="flex cursor-pointer items-center gap-1 text-white/70"
              title="Require palm facing camera before Open Palm Close triggers"
            >
              <input
                type="checkbox"
                checked={profile.requirePalmFacing}
                onChange={(e) =>
                  tracker.updateActiveUxProfile((prev) => ({
                    ...prev,
                    requirePalmFacing: e.target.checked,
                  }))
                }
                className="accent-emerald-400"
              />
              <span>Palm Guard</span>
            </label>
          </div>
        </div>

        {/* Conflict Guardrails */}
        {conflicts.length > 0 && (
          <div className="space-y-1">
            {conflicts.map((c, idx) => (
              <div
                key={idx}
                className={`flex items-start gap-1.5 rounded-xl border px-2.5 py-1.5 text-[10px] leading-snug ${
                  c.severity === "caution"
                    ? "border-amber-400/35 bg-amber-500/12 text-amber-100"
                    : "border-sky-400/25 bg-sky-500/10 text-sky-100/90"
                }`}
              >
                {c.severity === "caution" ? (
                  <AlertTriangle size={12} className="mt-0.5 shrink-0 text-amber-300" />
                ) : (
                  <Shield size={12} className="mt-0.5 shrink-0 text-sky-300" />
                )}
                <span>{c.rule}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* SECTION 2: COMPACT PRESET SWITCHER & SAVE (No more 18-pill clutter!) */}
      <section className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-[#0F131D] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-white">
            <Bookmark size={12} className="text-emerald-300" />
            Control Presets
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                if (typeof navigator !== "undefined" && navigator.clipboard) {
                  void navigator.clipboard.writeText(tracker.exportUxProfileJson());
                }
                setCopiedJson(true);
                announce("Copied preset JSON");
                window.setTimeout(() => setCopiedJson(false), 1500);
              }}
              title="Copy active preset JSON"
              className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[9.5px] text-white/75 hover:bg-white/10"
            >
              {copiedJson ? <Check size={10} /> : <Download size={10} />}
              JSON
            </button>
            <button
              type="button"
              onClick={() => setImportOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[9.5px] text-white/75 hover:bg-white/10"
            >
              <Upload size={10} />
              Import
            </button>
          </div>
        </div>

        {/* Clean 1-Line Preset Dropdown */}
        <div className="flex items-center gap-1.5">
          <select
            aria-label="Switch active control preset"
            value={profile.id}
            onChange={(e) => {
              const chosen = tracker.uxProfiles.find((p) => p.id === e.target.value);
              if (chosen) {
                tracker.selectUxProfile(chosen.id);
                announce(`Switched preset → ${chosen.name}`);
              }
            }}
            className="min-w-0 flex-1 rounded-xl border border-white/12 bg-[#07090F] px-2.5 py-1.5 text-[11px] font-medium text-white outline-none focus:border-emerald-400/50"
          >
            {tracker.uxProfiles.map((p) => (
              <option key={p.id} value={p.id} className="bg-[#07090F] text-white">
                {p.name}
              </option>
            ))}
          </select>
          {profile.id.startsWith("custom-") && (
            <button
              type="button"
              onClick={() => {
                tracker.deleteUxProfile(profile.id);
                announce("Deleted custom preset");
              }}
              title="Delete this custom preset"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/[0.03] text-white/50 hover:border-rose-400/40 hover:text-rose-300"
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>

        {profile.description && (
          <p className="text-[10px] leading-snug text-white/50">{profile.description}</p>
        )}

        {/* Save Current Bindings as Custom Preset */}
        <div className="flex gap-1.5 pt-0.5">
          <input
            type="text"
            value={saveName}
            onChange={(e) => setSaveName(e.target.value)}
            placeholder="Name & save current bindings…"
            className="min-w-0 flex-1 rounded-xl border border-white/12 bg-[#07090F] px-2.5 py-1.5 text-[10.5px] text-white outline-none focus:border-emerald-400/50"
          />
          <button
            type="button"
            onClick={() => {
              const saved = tracker.saveUxProfileAs(saveName || `${profile.name} Tuned`);
              setSaveName("");
              announce(`Saved "${saved.name}" as active default`);
            }}
            className="shrink-0 rounded-xl bg-emerald-400 px-3 py-1.5 text-[10.5px] font-semibold text-[#05080D] transition hover:bg-emerald-300"
          >
            Save
          </button>
        </div>

        {profileNotice && <div className="text-[10px] font-medium text-emerald-300">{profileNotice}</div>}

        {importOpen && (
          <div className="space-y-1.5 border-t border-white/[0.07] pt-2">
            <textarea
              rows={3}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="Paste exported Preset JSON…"
              className="w-full rounded-xl border border-white/12 bg-[#07090F] p-2 font-mono text-[9.5px] text-white outline-none"
            />
            <button
              type="button"
              onClick={() => {
                const res = tracker.importUxProfileJson(importText);
                if (res.ok) {
                  setImportText("");
                  setImportOpen(false);
                  announce("Imported preset!");
                } else {
                  announce(res.error ?? "Import failed");
                }
              }}
              className="rounded-xl bg-sky-400 px-3 py-1 text-[10.5px] font-semibold text-[#05080D]"
            >
              Load JSON
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
