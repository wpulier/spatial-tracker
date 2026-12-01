"use client";

import { useState } from "react";
import { Check, Plus, RotateCcw, Save, Star } from "lucide-react";
import {
  getCategory,
  getExperienceActions,
  getGesturePrimitive,
  getModelById,
  getModelDisplayName,
} from "../core/registry";
import { useSpatialTracker } from "./provider";

export interface SessionDirtyBarProps {
  /** Optional Solo Category promotion mode */
  soloCategoryId?: string | null;
  /** In Stacks Gym or Sandbox, offers "Save to Stack" + "Save as New Stack" */
  stackId?: string | null;
  onSavedNotice?: (msg: string) => void;
}

/**
 * Calm non-destructive promotion bar for Stacks & Sandbox.
 * ONLY rendered when the active ephemeral Lab session differs from saved defaults.
 */
export function SessionDirtyBar({
  soloCategoryId = null,
  stackId = null,
  onSavedNotice,
}: SessionDirtyBarProps) {
  const tracker = useSpatialTracker();
  const diff = tracker.sessionDirtyDiff;
  const [namingNew, setNamingNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [justSaved, setJustSaved] = useState(false);

  if (!diff.isDirty && !justSaved) return null;

  const actions = getExperienceActions();
  const summaryBits: string[] = [];
  for (const ch of diff.changedModels.slice(0, 2)) {
    const catName = ch.categoryName || getCategory(ch.categoryId)?.shortName || ch.categoryId;
    const desc = getModelById(ch.testingModelId, tracker.engines);
    const shortModel = desc?.shortLabel || getModelDisplayName(ch.testingModelId, tracker.engines);
    summaryBits.push(`${catName} → ${shortModel}`);
  }
  if (diff.changedModels.length > 2) {
    summaryBits.push(`+${diff.changedModels.length - 2} models`);
  }
  for (const g of diff.changedGestures.slice(0, 2)) {
    const actionLabel = actions.find((a) => a.id === g.actionId)?.shortLabel ?? g.actionId;
    const gestureLabel = g.testingEnabled
      ? (getGesturePrimitive(g.testingPrimitiveId)?.shortLabel ?? g.testingPrimitiveId)
      : "Off";
    summaryBits.push(`${actionLabel} → ${gestureLabel}`);
  }
  if (diff.categoriesChanged) {
    summaryBits.push("Stack categories changed");
  }
  if (diff.tuningChanged) {
    summaryBits.push("Tuning adjusted");
  }

  const flashSaved = (msg: string) => {
    setJustSaved(true);
    onSavedNotice?.(msg);
    window.setTimeout(() => setJustSaved(false), 1800);
  };

  if (justSaved && !diff.isDirty) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-1.5 text-[11.5px] text-emerald-200">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Check size={13} /> Saved to Defaults
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.12] bg-white/[0.04] px-3 py-1.5 text-[11.5px]">
      <div className="flex min-w-0 items-center gap-2">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-300" />
        <span className="font-medium text-white">Testing changes:</span>
        <span className="truncate text-white/70">
          {summaryBits.join(" · ") || "Session customized"}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => tracker.revertSession()}
          className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.05] px-2.5 py-1 text-[11px] font-medium text-white/75 transition hover:bg-white/10 hover:text-white"
        >
          <RotateCcw size={11} />
          Reset
        </button>

        {soloCategoryId ? (
          <button
            type="button"
            onClick={() => {
              tracker.saveSessionAsCategoryDefault(soloCategoryId);
              flashSaved("Saved Category Default");
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#07090F] transition hover:bg-emerald-300"
          >
            <Star size={11} className="fill-current" />
            Make Default
          </button>
        ) : namingNew ? (
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              const trimmed = newName.trim();
              if (!trimmed) return;
              tracker.saveSessionToStack(undefined, trimmed);
              setNamingNew(false);
              setNewName("");
              flashSaved(`Saved new stack "${trimmed}"`);
            }}
          >
            <input
              type="text"
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="New stack name…"
              className="w-36 rounded-lg border border-white/20 bg-black/50 px-2 py-1 text-[11px] text-white outline-none focus:border-emerald-400/60"
            />
            <button
              type="submit"
              className="rounded-lg bg-emerald-400 px-2.5 py-1 text-[11px] font-semibold text-[#05080D] hover:bg-emerald-300"
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => setNamingNew(false)}
              className="rounded-lg px-1.5 py-1 text-[11px] text-white/60 hover:text-white"
            >
              Cancel
            </button>
          </form>
        ) : (
          <>
            {stackId && (
              <button
                type="button"
                onClick={() => {
                  tracker.saveSessionToStack(stackId);
                  flashSaved("Saved Stack Default");
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#07090F] transition hover:bg-emerald-300"
              >
                <Save size={11} />
                Save to Stack
              </button>
            )}
            <button
              type="button"
              onClick={() => setNamingNew(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.07] px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-white/14"
            >
              <Plus size={11} />
              Save as New Stack
            </button>
          </>
        )}
      </div>
    </div>
  );
}
