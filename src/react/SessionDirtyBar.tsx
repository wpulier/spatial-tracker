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
      <div className="flex items-center justify-between gap-2 rounded-[6px] border border-[#32b877]/35 bg-[#32b877]/10 px-3 py-1.5 text-[11px] text-[#7ce2ad]">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Check size={12} /> Saved to Defaults
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[#333333] bg-[#242424] px-3 py-1.5 text-[11px]">
      <div className="flex min-w-0 items-center gap-2">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#ff7a2c]" />
        <span className="font-medium text-[#e8e8e8]">Testing changes:</span>
        <span className="truncate text-[#aaaaaa]">
          {summaryBits.join(" · ") || "Session customized"}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => tracker.revertSession()}
          className="inline-flex h-6 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 text-[10.5px] font-medium text-[#bbbbbb] transition hover:border-[#555555] hover:text-[#e8e8e8]"
        >
          <RotateCcw size={10} />
          Reset
        </button>

        {soloCategoryId ? (
          <button
            type="button"
            onClick={() => {
              tracker.saveSessionAsCategoryDefault(soloCategoryId);
              flashSaved("Saved Category Default");
            }}
            className="inline-flex h-6 items-center gap-1 rounded-[4px] bg-[#ff7a2c] px-2.5 text-[10.5px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
          >
            <Star size={10} className="fill-current" />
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
              className="h-6 w-36 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 text-[11px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
            />
            <button
              type="submit"
              className="h-6 rounded-[4px] bg-[#ff7a2c] px-2.5 text-[10.5px] font-semibold text-[#1d1d1d] hover:opacity-90"
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => setNamingNew(false)}
              className="h-6 rounded-[4px] px-1.5 text-[10.5px] text-[#888888] hover:text-[#e8e8e8]"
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
                className="inline-flex h-6 items-center gap-1 rounded-[4px] bg-[#ff7a2c] px-2.5 text-[10.5px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
              >
                <Save size={10} />
                Save to Stack
              </button>
            )}
            <button
              type="button"
              onClick={() => setNamingNew(true)}
              className="inline-flex h-6 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 text-[10.5px] font-medium text-[#dddddd] transition hover:border-[#555555] hover:text-[#e8e8e8]"
            >
              <Plus size={10} />
              Save as New Stack
            </button>
          </>
        )}
      </div>
    </div>
  );
}
