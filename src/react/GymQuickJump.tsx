"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Layers, Search, Sparkles, X } from "lucide-react";
import { getStackGroupId, getStackGroupMeta } from "../core/defaults-store";
import {
  getAllDimensions,
  getCategories,
  getCategory,
  getModelDimensionSupport,
  type CapabilityDimensionDef,
} from "../core/registry";
import type { CategoryId } from "../protocol";
import { useSpatialTracker } from "./provider";

export interface GymQuickJumpProps {
  onSelectDimension: (categoryId: CategoryId, scenarioId: string) => void;
  onSelectStack: (stackId: string) => void;
}

interface QuickJumpItem {
  id: string;
  kind: "dimension" | "category" | "stack";
  title: string;
  subtitle: string;
  groupLabel: string;
  badge?: string;
  searchBlob: string;
  categoryId?: CategoryId;
  scenarioId?: string;
  stackId?: string;
}

/**
 * ⌘K Quick-Jump Palette for discovering all 41 perception dimensions,
 * 20 categories, and stacked showcase rigs in 1 keystroke.
 */
export function GymQuickJump({ onSelectDimension, onSelectStack }: GymQuickJumpProps) {
  const tracker = useSpatialTracker();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === "Escape" && open) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const items = useMemo<QuickJumpItem[]>(() => {
    const out: QuickJumpItem[] = [];
    const dims: readonly CapabilityDimensionDef[] = getAllDimensions();
    for (const d of dims) {
      const cat = getCategory(d.categoryId);
      const defModel = tracker.defaults.categoryDefaults[d.categoryId] ?? cat?.defaultModelId ?? "";
      const support = defModel ? getModelDimensionSupport(defModel, d.id, tracker.engines) : "native";
      out.push({
        id: `dim:${d.id}`,
        kind: "dimension",
        title: d.label,
        subtitle: d.tagline,
        groupLabel: cat?.shortName ?? d.categoryId,
        badge: d.badge ?? (support === "native" ? "Native" : support === "derived" ? "Proxy" : undefined),
        searchBlob: [
          d.label,
          d.shortLabel,
          d.tagline,
          d.categoryId,
          cat?.name ?? "",
          ...(d.keywords ?? []),
        ]
          .join(" ")
          .toLowerCase(),
        categoryId: d.categoryId,
        scenarioId: d.gymScenarioId,
      });
    }

    for (const stack of tracker.defaults.stacks) {
      const grp = getStackGroupMeta(getStackGroupId(stack));
      const humanCats = stack.categories.map((c) => getCategory(c)?.shortName ?? c);
      out.push({
        id: `stack:${stack.id}`,
        kind: "stack",
        title: stack.name,
        subtitle: stack.purpose || stack.tagline,
        groupLabel: `Stack · ${grp.title}`,
        badge: grp.title,
        searchBlob: [
          stack.name,
          stack.tagline,
          stack.purpose,
          grp.title,
          grp.subtitle,
          ...stack.categories,
          ...humanCats,
        ]
          .join(" ")
          .toLowerCase(),
        stackId: stack.id,
      });
    }

    for (const cat of getCategories()) {
      if (out.some((i) => i.kind === "dimension" && i.categoryId === cat.id)) continue;
      out.push({
        id: `cat:${cat.id}`,
        kind: "category",
        title: cat.name,
        subtitle: cat.tagline,
        groupLabel: cat.shortName,
        searchBlob: `${cat.name} ${cat.shortName} ${cat.tagline} ${cat.id}`.toLowerCase(),
        categoryId: cat.id,
        scenarioId: cat.soloGymId,
      });
    }
    return out;
  }, [tracker.defaults.categoryDefaults, tracker.defaults.stacks, tracker.engines]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 18);
    const tokens = q.split(/\s+/).filter(Boolean);
    return items
      .filter((item) => tokens.every((tok) => item.searchBlob.includes(tok)))
      .slice(0, 24);
  }, [items, query]);

  const safeIdx = Math.min(selectedIdx, Math.max(0, filtered.length - 1));

  const pickItem = (item: QuickJumpItem) => {
    if (item.kind === "stack" && item.stackId) {
      onSelectStack(item.stackId);
    } else if (item.categoryId && item.scenarioId) {
      onSelectDimension(item.categoryId, item.scenarioId);
    }
    setOpen(false);
    setQuery("");
  };

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setQuery("");
          setSelectedIdx(0);
          setOpen(true);
        }}
        className="flex w-full items-center justify-between gap-2 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-1.5 text-[11px] text-[#888888] transition hover:border-[#555555] hover:text-[#e8e8e8]"
      >
        <span className="inline-flex items-center gap-1.5 truncate">
          <Search size={11} className="shrink-0 text-[#888888]" />
          <span className="truncate">Search models or views…</span>
        </span>
        <kbd className="shrink-0 rounded-[3px] border border-[#333333] bg-[#272727] px-1 py-0.25 font-mono text-[9px] text-[#777777]">
          ⌘K
        </kbd>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 px-4 pt-[12vh] backdrop-blur-sm"
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full max-w-[540px] overflow-hidden rounded-[6px] border border-[#333333] bg-[#242424] shadow-[0_24px_80px_rgba(0,0,0,0.75)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-[#333333] px-3.5 py-2.5">
              <Search size={13} className="shrink-0 text-[#ff7a2c]" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelectedIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSelectedIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter" && filtered[safeIdx]) {
                    e.preventDefault();
                    pickItem(filtered[safeIdx]);
                  }
                }}
                placeholder="Search models, views & signals (e.g. expressions, chords, 3D ruler, horizon)…"
                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-white outline-none placeholder:text-white/40"
              />
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="grid h-6 w-6 place-items-center rounded-lg text-white/50 hover:bg-white/10 hover:text-white"
              >
                <X size={13} />
              </button>
            </div>

            <div className="max-h-[54vh] overflow-y-auto p-1.5">
              {filtered.length === 0 ? (
                <div className="px-3 py-8 text-center text-[11.5px] text-white/45">
                  No lenses matched “{query}”. Try “expressions”, “chords”, “normals”, “biomechanics”, or “puppet”.
                </div>
              ) : (
                filtered.map((item, idx) => {
                  const active = idx === safeIdx;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setSelectedIdx(idx)}
                      onClick={() => pickItem(item)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition ${
                        active ? "bg-white/[0.09] text-white" : "text-white/75 hover:bg-white/[0.04]"
                      }`}
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        <span className="mt-0.5 shrink-0 text-emerald-300/85">
                          {item.kind === "stack" ? <Layers size={12} /> : <Sparkles size={12} />}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[12px] font-medium text-white">
                              {item.title}
                            </span>
                            {item.badge && (
                              <span className="shrink-0 rounded bg-emerald-400/14 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-200">
                                {item.badge}
                              </span>
                            )}
                          </div>
                          <div className="truncate text-[10.5px] text-white/48">{item.subtitle}</div>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[9.5px] text-white/40">
                        {item.groupLabel}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between border-t border-[#333333] bg-[#1d1d1d] px-3.5 py-1.5 font-mono text-[9.5px] text-[#777777]">
              <span>{items.length} lenses & stacks indexed</span>
              <span>↑↓ navigate · ↵ open · esc close</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
