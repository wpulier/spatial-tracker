"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Power, X } from "lucide-react";
import {
  getExperienceActions,
  getGesturePrimitive,
  getPrimitivesForAction,
} from "../core/registry";
import type { ExperienceActionId, GesturePrimitiveId } from "../protocol";
import { useLiveGestureState } from "./ActiveGesturePill";
import { useSpatialTracker } from "./provider";

export interface ProjectGestureBarProps {
  /** Optional explicit project ID (defaults to `tracker.activeProject?.id`) */
  projectId?: string;
  /** Optional compact labels per action (e.g. `{ pan: "Pan Sky" }`) */
  actionLabels?: Partial<Record<ExperienceActionId, string>>;
  className?: string;
}

/**
 * Seamless inline gesture switcher for any gesture-enabled project (e.g., Telescope `/motor`).
 *
 * Clicking any gesture tile opens a compact inline selector right on the card to flip
 * gestures or toggle an action ON/OFF — persisting straight to the project's saved defaults
 * (`:8770` + `localStorage`) with instant next-frame effect and zero page navigation.
 */
export function ProjectGestureBar({
  projectId,
  actionLabels,
  className = "",
}: ProjectGestureBarProps) {
  const tracker = useSpatialTracker();
  const liveGesture = useLiveGestureState();
  const [editingAction, setEditingAction] = useState<ExperienceActionId | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!editingAction) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setEditingAction(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [editingAction]);

  const pid = projectId?.trim().toLowerCase() ?? tracker.activeProject?.id ?? null;
  const project =
    (pid ? tracker.projects.find((p) => p.id === pid) : null) ??
    tracker.activeProject;

  if (!project || project.actions.length === 0) return null;

  const allActions = getExperienceActions();
  const actionSpecs = project.actions
    .map((aid) => allActions.find((a) => a.id === aid))
    .filter((a): a is NonNullable<typeof a> => Boolean(a));

  const editingSpec = editingAction
    ? actionSpecs.find((a) => a.id === editingAction) ?? null
    : null;
  const editingBinding = editingAction ? project.actionBindings?.[editingAction] : null;
  const editingPrimitives = editingAction ? getPrimitivesForAction(editingAction) : [];

  return (
    <div ref={rootRef} className={`space-y-1.5 ${className}`}>
      <div
        className="grid gap-1"
        style={{
          gridTemplateColumns: `repeat(${Math.min(5, Math.max(1, actionSpecs.length))}, minmax(0, 1fr))`,
        }}
      >
        {actionSpecs.map((act) => {
          const binding = project.actionBindings?.[act.id];
          const enabled = Boolean(binding?.enabled);
          const prim = binding ? getGesturePrimitive(binding.primitiveId) : undefined;
          const firing =
            tracker.running &&
            liveGesture.active &&
            liveGesture.channel === act.id;
          const selected = editingAction === act.id;
          const displayAction = actionLabels?.[act.id] ?? act.shortLabel;

          return (
            <button
              key={act.id}
              type="button"
              onClick={() => setEditingAction((cur) => (cur === act.id ? null : act.id))}
              title={`Click to change ${displayAction} gesture`}
              className={`group rounded-lg border px-1.5 py-1 text-center transition ${
                selected
                  ? "border-sky-400/60 bg-sky-500/18 text-white"
                  : firing
                    ? "border-emerald-400/60 bg-emerald-400/18 text-white"
                    : enabled
                      ? "border-white/[0.08] bg-white/[0.03] text-white/75 hover:border-white/20 hover:bg-white/[0.07] hover:text-white"
                      : "border-white/[0.05] bg-white/[0.01] text-white/35 hover:border-white/15 hover:text-white/60"
              }`}
            >
              <div className="truncate text-[9.5px] font-semibold leading-tight">
                {enabled ? (prim?.shortLabel ?? "Active") : "Off"}
              </div>
              <div className="truncate text-[8.5px] opacity-60">{displayAction}</div>
            </button>
          );
        })}
      </div>

      {/* Inline Compact Gesture Switcher Drawer */}
      {editingSpec && editingAction && (
        <div className="rounded-xl border border-sky-400/30 bg-[#0B101C] p-2 shadow-[0_12px_32px_rgba(0,0,0,0.65)]">
          <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
            <span className="text-[10px] font-semibold tracking-wide text-sky-200 uppercase">
              {actionLabels?.[editingAction] ?? editingSpec.label}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  tracker.setProjectGestureEnabled(
                    project.id,
                    editingAction,
                    !editingBinding?.enabled,
                  )
                }
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[9.5px] font-semibold transition ${
                  editingBinding?.enabled
                    ? "border-emerald-400/40 bg-emerald-500/18 text-emerald-200"
                    : "border-white/12 bg-white/[0.05] text-white/55 hover:text-white"
                }`}
              >
                <Power size={9} />
                {editingBinding?.enabled ? "ON" : "OFF"}
              </button>
              <button
                type="button"
                aria-label="Close gesture picker"
                onClick={() => setEditingAction(null)}
                className="rounded-md p-0.5 text-white/50 hover:bg-white/10 hover:text-white"
              >
                <X size={11} />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-1">
            {editingPrimitives.map((p) => {
              const active =
                Boolean(editingBinding?.enabled) && editingBinding?.primitiveId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    tracker.setProjectGestureBinding(
                      project.id,
                      editingAction,
                      p.id as GesturePrimitiveId,
                    );
                    setEditingAction(null);
                  }}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-left text-[10.5px] transition ${
                    active
                      ? "border-emerald-400/45 bg-emerald-500/16 text-white"
                      : "border-transparent bg-white/[0.03] text-white/75 hover:border-white/12 hover:bg-white/[0.07] hover:text-white"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">{p.label}</div>
                    {p.requiredCategories.length > 0 && (
                      <div className="truncate font-mono text-[9px] text-white/40">
                        Uses {p.requiredCategories.join(" + ")}
                      </div>
                    )}
                  </div>
                  {active && <Check size={11} className="shrink-0 text-emerald-300" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
