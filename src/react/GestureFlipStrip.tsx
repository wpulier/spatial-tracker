"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, AlertTriangle, Check, SlidersHorizontal, X } from "lucide-react";
import {
  getCategory,
  getModelsForCategory,
  getPrimitivesForAction,
  resolveActionBindingsTable,
  type ResolvedActionRow,
} from "../core/registry";
import type { CategoryId, ExperienceActionId } from "../protocol";
import { useLiveGestureState } from "./ActiveGesturePill";
import { getHumanEngineNameById } from "./human-labels";
import { useSpatialTracker } from "./provider";

export interface GestureFlipStripProps {
  /**
   * - `"solo"`: Calm read-only test note (Solo tests 1 AI model and does not save gestures).
   * - `"stack"`: Calm live gesture recipe tags + single `Edit Gestures` button (Stacks own & save gestures).
   */
  mode?: "solo" | "stack";
  /** Active solo category ID (used in `"solo"` mode for contextual 1-click aim toggles like Eye Gaze <-> Head Tilt) */
  soloCategoryId?: CategoryId;
  /** Which actions to surface cleanly for this scenario (empty = raw live-data view) */
  relevantActions?: readonly ExperienceActionId[];
  /** Live scenario status line from the 60fps Gym stage */
  statusLine?: string;
  /** Human name of the active model(s) streaming into this view */
  activeSourceLabel?: string;
  /** When true, omits outer card chrome so the strip sits seamlessly inside ValidationHeroStage's footer */
  embedded?: boolean;
  /** Optional toggle for the non-blocking side-by-side Live X-Ray workbench dock */
  onToggleXRay?: () => void;
  /** True when the side-by-side Live X-Ray dock is currently open */
  xrayOpen?: boolean;
  /** Opens the Stack Gesture Editor drawer (only surfaced in `"stack"` mode) */
  onOpenControls?: () => void;
  /** Backward-compatible alias for `onOpenControls` */
  onOpenDiagnostics?: () => void;
}

/**
 * Calm, zero-cockpit footer strip attached to the bottom of the Gym card:
 * - Solo Mode: quiet 1-line readout of the built-in test controls (no dropdowns or giant drawer),
 *   plus a single subtle toggle when a category has two natural test modes (e.g. Eye Gaze / Head Tilt).
 * - Stack Mode: serene single-row live gesture tags that light up when performed,
 *   plus one `Edit Gestures` button (clicking any tag also lets you quick-swap that gesture).
 */
export function GestureFlipStrip({
  mode = "stack",
  soloCategoryId,
  relevantActions,
  statusLine,
  activeSourceLabel,
  embedded = false,
  onToggleXRay,
  xrayOpen = false,
  onOpenControls,
  onOpenDiagnostics,
}: GestureFlipStripProps) {
  const tracker = useSpatialTracker();
  const liveGesture = useLiveGestureState();
  const [openActionId, setOpenActionId] = useState<ExperienceActionId | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openActionId) return;
    const onDown = (e: MouseEvent) => {
      if (stripRef.current && !stripRef.current.contains(e.target as Node)) {
        setOpenActionId(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [openActionId]);

  const rows = resolveActionBindingsTable({
    actionBindings: tracker.session.actionBindings,
    resolveModel: (categoryId: CategoryId) => {
      const slot = tracker.config.router[categoryId];
      const modelId =
        slot?.primaryEngineId ??
        tracker.defaults.categoryDefaults[categoryId] ??
        "";
      return { modelId, source: "session-preview" };
    },
    catalog: tracker.engines,
  });

  const visibleRows: ResolvedActionRow[] =
    relevantActions && relevantActions.length > 0
      ? rows.filter((r) => relevantActions.includes(r.action.id))
      : [];

  const activeRows = visibleRows.filter((r) => r.enabled);
  const openEditor = onOpenControls ?? onOpenDiagnostics;

  // --- SOLO MODE: Ultra-calm read-only test note (Solo tests 1 AI model; gestures live on Stacks) ---
  if (mode === "solo") {
    const faceAimPrim = tracker.session.actionBindings.aim?.primitiveId;
    const showFaceAimSwitch =
      soloCategoryId === "face" && visibleRows.some((r) => r.action.id === "aim");

    return (
      <div
        ref={stripRef}
        className={
          embedded
            ? "flex flex-wrap items-center justify-between gap-2 px-3.5 py-2"
            : "flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/[0.08] bg-[#0B0E17] px-3.5 py-2"
        }
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[11px] text-white/60">
          {activeRows.length > 0 ? (
            <>
              <span className="shrink-0 text-white/40">Test controls</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {activeRows.map((row) => {
                  const isFiring =
                    tracker.running && liveGesture.active && liveGesture.channel === row.action.id;
                  const inputLabel = row.primitive?.shortLabel ?? "Active";
                  return (
                    <span
                      key={row.action.id}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11px] transition ${
                        isFiring
                          ? "border-emerald-400/50 bg-emerald-500/15 text-white"
                          : "border-white/[0.07] bg-white/[0.03] text-white/75"
                      }`}
                    >
                      {isFiring && (
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: liveGesture.accentHex }}
                        />
                      )}
                      <span className="font-medium text-white/90">{inputLabel}</span>
                      <span className="text-white/40">to {row.action.shortLabel.toLowerCase()}</span>
                    </span>
                  );
                })}
              </div>
              {showFaceAimSwitch && (
                <button
                  type="button"
                  onClick={() =>
                    tracker.flipSessionGesture(
                      "aim",
                      faceAimPrim === "eye-gaze" ? "head-steer" : "eye-gaze",
                    )
                  }
                  className="rounded-lg border border-white/[0.09] bg-white/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-sky-200/90 transition hover:border-sky-400/40 hover:bg-sky-500/15 hover:text-white"
                >
                  {faceAimPrim === "eye-gaze" ? "Try Head Tilt" : "Try Eye Gaze"}
                </button>
              )}
            </>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-white/60">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    tracker.running ? "bg-emerald-400" : "bg-white/30"
                  }`}
                />
                {activeSourceLabel ? `Live from ${activeSourceLabel}` : "Live reading"}
              </span>
              {statusLine && (
                <>
                  <span className="text-white/25">·</span>
                  <span className="truncate text-white/80">{statusLine}</span>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {activeRows.length > 0 && statusLine && (
            <span className="hidden max-w-[300px] truncate font-mono text-[10px] text-white/45 md:inline">
              {statusLine}
            </span>
          )}
          {onToggleXRay && (
            <button
              type="button"
              aria-pressed={xrayOpen}
              onClick={onToggleXRay}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px] font-medium transition ${
                xrayOpen
                  ? "border-sky-400/50 bg-sky-500/18 text-sky-100"
                  : "border-white/12 bg-white/[0.04] text-white/85 hover:bg-white/[0.09]"
              }`}
            >
              <Activity size={11} className={xrayOpen ? "text-sky-300" : "text-emerald-300"} />
              X-Ray
            </button>
          )}
        </div>
      </div>
    );
  }

  // --- STACK MODE: Serene single-row live gesture recipe + ONE `Edit Gestures` button ---
  return (
    <div
      ref={stripRef}
      className={
        embedded
          ? "flex items-center justify-between gap-2.5 px-3.5 py-2"
          : "flex items-center justify-between gap-2.5 rounded-2xl border border-white/[0.08] bg-[#0B0E17] px-3.5 py-2"
      }
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {activeRows.length > 0 ? (
          <>
            <span
              title="Gestures saved on this stack — click any tag to swap, or click Edit Gestures"
              className="mr-1 shrink-0 text-[11px] font-medium text-white/40"
            >
              Gestures
            </span>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {activeRows.map((row) => {
                const isOpen = openActionId === row.action.id;
                const isFiring =
                  tracker.running && liveGesture.active && liveGesture.channel === row.action.id;
                const hasWarning = Boolean(row.conflictWarning || row.capabilityWarning);
                const inputLabel = row.primitive?.shortLabel ?? "Active";

                return (
                  <div key={row.action.id} className="relative">
                    <button
                      type="button"
                      title={`${inputLabel} → ${row.action.label} (click to change)`}
                      onClick={() => setOpenActionId(isOpen ? null : row.action.id)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11px] leading-tight transition ${
                        isOpen
                          ? "border-white/30 bg-white/[0.12] text-white"
                          : isFiring
                            ? "border-emerald-400/60 bg-emerald-500/18 text-white shadow-[0_0_14px_rgba(52,211,153,0.18)]"
                            : hasWarning
                              ? "border-amber-400/35 bg-amber-500/[0.09] text-amber-100 hover:bg-amber-500/15"
                              : "border-white/[0.07] bg-white/[0.03] text-white/80 hover:border-white/18 hover:bg-white/[0.07] hover:text-white"
                      }`}
                    >
                      {isFiring && (
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: liveGesture.accentHex }}
                        />
                      )}
                      <span className="font-medium text-white/95">{inputLabel}</span>
                      <span className="text-white/30">·</span>
                      <span className="text-white/50">{row.action.shortLabel}</span>
                      {hasWarning && <AlertTriangle size={10} className="shrink-0 text-amber-300" />}
                    </button>

                    {isOpen && (
                      <div className="absolute bottom-10 left-0 z-50 w-[315px] rounded-2xl border border-white/[0.14] bg-[#0B0F1A]/98 p-3 text-white shadow-[0_24px_64px_rgba(0,0,0,0.82)] backdrop-blur-2xl">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div>
                            <div className="text-[12px] font-semibold text-white">
                              How to {row.action.shortLabel}
                            </div>
                            <div className="text-[10px] text-white/50">{row.action.hint}</div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                tracker.toggleSessionGesture(row.action.id, !row.enabled)
                              }
                              className={`rounded-lg border px-2 py-0.5 text-[10px] font-semibold transition ${
                                row.enabled
                                  ? "border-emerald-400/40 bg-emerald-500/18 text-emerald-200"
                                  : "border-white/12 bg-white/[0.05] text-white/55"
                              }`}
                            >
                              {row.enabled ? "ON" : "OFF"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setOpenActionId(null)}
                              className="grid h-6 w-6 place-items-center rounded-md text-white/50 hover:bg-white/10 hover:text-white"
                            >
                              <X size={12} />
                            </button>
                          </div>
                        </div>

                        <div className="mb-2.5 space-y-1">
                          <div className="text-[10px] font-medium tracking-wide text-white/45 uppercase">
                            Choose gesture
                          </div>
                          {getPrimitivesForAction(row.action.id).map((prim) => {
                            const active = row.primitive?.id === prim.id;
                            const missingCats =
                              prim.id === "dwell-hold"
                                ? []
                                : prim.requiredCategories.filter(
                                    (catId) => !tracker.config.router[catId]?.enabled,
                                  );
                            const missingNames = missingCats
                              .map((c) => getCategory(c)?.shortName ?? c)
                              .join(" + ");
                            const reqNames =
                              prim.id === "dwell-hold"
                                ? "active cursor"
                                : prim.requiredCategories
                                    .map((c) => getCategory(c)?.shortName ?? c)
                                    .join(" + ");
                            return (
                              <button
                                key={prim.id}
                                type="button"
                                onClick={() => {
                                  tracker.flipSessionGesture(row.action.id, prim.id);
                                  if (!row.enabled) tracker.toggleSessionGesture(row.action.id, true);
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left transition ${
                                  active
                                    ? "border-emerald-400/45 bg-emerald-500/14 text-white"
                                    : "border-white/[0.06] bg-white/[0.02] text-white/75 hover:border-white/14 hover:bg-white/[0.06]"
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="text-[11px] font-medium">{prim.label}</div>
                                  <div className="truncate text-[9.5px] text-white/45">
                                    {prim.cue} ·{" "}
                                    {missingNames ? (
                                      <span className="text-amber-300/90">
                                        also turns on {missingNames}
                                      </span>
                                    ) : (
                                      <span>uses {reqNames}</span>
                                    )}
                                  </div>
                                </div>
                                {active && <Check size={12} className="shrink-0 text-emerald-300" />}
                              </button>
                            );
                          })}
                        </div>

                        {row.backingModels.length > 0 && (
                          <div className="space-y-1.5 border-t border-white/[0.08] pt-2.5">
                            <div className="text-[10px] font-medium tracking-wide text-white/45 uppercase">
                              Powered by
                            </div>
                            {row.backingModels.map((bm) => {
                              const options = getModelsForCategory(bm.categoryId, tracker.engines);
                              return (
                                <div
                                  key={bm.categoryId}
                                  className="flex items-center justify-between gap-2"
                                >
                                  <span className="text-[10.5px] font-medium text-white/65">
                                    {bm.categoryName}
                                  </span>
                                  <select
                                    value={bm.modelId}
                                    onChange={(e) =>
                                      tracker.switchSessionModel(bm.categoryId, e.target.value)
                                    }
                                    className="max-w-[180px] rounded-lg border border-white/12 bg-black/50 px-2 py-1 text-[10.5px] text-white outline-none focus:border-emerald-400/50"
                                  >
                                    {options.map((opt) => (
                                      <option
                                        key={opt.id}
                                        value={opt.id}
                                        className="bg-[#0B0F1A] text-white"
                                      >
                                        {getHumanEngineNameById(opt.id, tracker.engines)}
                                        {!opt.available ? " (offline)" : ""}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {(row.conflictWarning || row.capabilityWarning) && (
                          <div className="mt-2.5 rounded-xl border border-amber-400/30 bg-amber-500/10 p-2 text-[10px] leading-snug text-amber-100">
                            {row.conflictWarning || row.capabilityWarning}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className="flex min-w-0 items-center gap-2 text-[11px] text-white/65">
            <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-white/60">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  tracker.running ? "bg-emerald-400" : "bg-white/30"
                }`}
              />
              {activeSourceLabel ? `Live from ${activeSourceLabel}` : "Live reading"}
            </span>
            {statusLine && (
              <>
                <span className="text-white/25">·</span>
                <span className="truncate text-white/80">{statusLine}</span>
              </>
            )}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {activeRows.length > 0 && statusLine && (
          <span className="hidden max-w-[240px] truncate font-mono text-[10px] text-white/45 xl:inline">
            {statusLine}
          </span>
        )}
        {onToggleXRay && (
          <button
            type="button"
            aria-pressed={xrayOpen}
            onClick={onToggleXRay}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px] font-medium transition ${
              xrayOpen
                ? "border-sky-400/50 bg-sky-500/18 text-sky-100 shadow-[0_0_16px_rgba(56,189,248,0.16)]"
                : "border-white/12 bg-white/[0.04] text-white/85 hover:border-white/22 hover:bg-white/[0.09] hover:text-white"
            }`}
          >
            <Activity size={11} className={xrayOpen ? "text-sky-300" : "text-emerald-300"} />
            Live X-Ray
          </button>
        )}
        {openEditor && (
          <button
            type="button"
            onClick={openEditor}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.05] px-2.5 py-1 text-[11px] font-medium text-white/85 transition hover:border-white/24 hover:bg-white/[0.10] hover:text-white"
          >
            <SlidersHorizontal size={11} />
            Edit Gestures
          </button>
        )}
      </div>
    </div>
  );
}
