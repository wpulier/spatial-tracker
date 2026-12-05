"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Copy, FolderPlus, Globe, Layers, Loader2, Sparkles, X } from "lucide-react";
import {
  getProjectBlueprint,
  PROJECT_BLUEPRINTS,
  type ProjectBlueprintId,
} from "../core/project-blueprints";
import type { SpatialProjectRecipe } from "../core/spatial-recipe";
import type { CategoryId } from "../protocol";
import type { SpawnProjectResult } from "../sources/backend-client";
import { useSpatialTracker } from "./provider";

export interface ForkToProjectSeed {
  suggestedName?: string;
  blueprintId?: ProjectBlueprintId;
  categories?: CategoryId[];
  models?: Partial<Record<CategoryId, string>>;
  productionModels?: Partial<Record<CategoryId, string | null>>;
  actions?: string[];
  recipe?: SpatialProjectRecipe | null;
}

export interface ForkToProjectModalProps {
  open: boolean;
  seed?: ForkToProjectSeed | null;
  onClose: () => void;
  /** Optional callback invoked when user clicks "Open Project Context" after spawn */
  onOpenProjectContext?: (projectId: string) => void;
}

function slugify(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/**
 * Calm 1-screen "Show What's Possible -> Fork to Project" modal.
 * Spawns a clean sibling consumer repo via `POST /api/projects/spawn` (CSRF-guarded)
 * pre-wired with `tracker-project.defaults.json`, `productionModels`, optional `recipe`,
 * `src/lib/runtime-mode.ts` (`serviceUrl: null` standalone support), and starter QA studies.
 *
 * Studio-only component (fenced in `src/boundary.test.ts`).
 */
export function ForkToProjectModal({
  open,
  seed = null,
  onClose,
  onOpenProjectContext,
}: ForkToProjectModalProps) {
  const tracker = useSpatialTracker();
  const [blueprintId, setBlueprintId] = useState<ProjectBlueprintId>(
    seed?.blueprintId ?? "hand-ui-cursor",
  );
  const [name, setName] = useState(seed?.suggestedName ?? "My Spatial App");
  const [slug, setSlug] = useState(slugify(seed?.suggestedName ?? "my-spatial-app"));
  const [slugTouched, setSlugTouched] = useState(false);
  const [runtimeMode, setRuntimeMode] = useState<"hybrid" | "standalone" | "local">("hybrid");
  const [spawning, setSpawning] = useState(false);
  const [result, setResult] = useState<SpawnProjectResult | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  useEffect(() => {
    if (!open) return;
    setBlueprintId(seed?.blueprintId ?? "hand-ui-cursor");
    const initName = seed?.suggestedName || "My Spatial App";
    setName(initName);
    setSlug(slugify(initName) || "my-spatial-app");
    setSlugTouched(false);
    setResult(null);
    setCopiedCmd(false);
  }, [open, seed]);

  const blueprint = useMemo(
    () => getProjectBlueprint(blueprintId) ?? PROJECT_BLUEPRINTS[0],
    [blueprintId],
  );

  const effectiveCategories = useMemo<CategoryId[]>(() => {
    const matchesSeedBlueprint = !seed?.blueprintId || blueprintId === seed.blueprintId;
    if ((blueprintId === "custom-recipe" || matchesSeedBlueprint) && seed?.categories && seed.categories.length > 0) {
      return Array.from(new Set([...blueprint.categories, ...seed.categories]));
    }
    return blueprint.categories;
  }, [blueprint, blueprintId, seed]);

  const effectiveModels = useMemo<Partial<Record<CategoryId, string>>>(() => {
    const matchesSeedBlueprint = !seed?.blueprintId || blueprintId === seed.blueprintId;
    if (blueprintId === "custom-recipe") {
      return seed?.models ?? blueprint.modelOverrides;
    }
    if (matchesSeedBlueprint && seed?.models) {
      return { ...blueprint.modelOverrides, ...seed.models };
    }
    return blueprint.modelOverrides;
  }, [blueprint, blueprintId, seed]);

  const effectiveRecipe = useMemo<SpatialProjectRecipe | null>(() => {
    if (blueprintId === "custom-recipe" && seed?.recipe) return seed.recipe;
    return blueprint.recipe ?? null;
  }, [blueprint, blueprintId, seed]);

  if (!open) return null;

  const validSlug = /^[a-z0-9][a-z0-9-]{1,48}$/.test(slug);
  const canSpawn = validSlug && tracker.serviceConnected && !spawning;

  const handleSpawn = async () => {
    if (!canSpawn) return;
    setSpawning(true);
    setResult(null);
    try {
      const res = await tracker.spawnProject({
        slug,
        name: name.trim() || slug,
        description: blueprint.description,
        blueprint: blueprintId,
        runtimeMode,
        categories: effectiveCategories,
        models: effectiveModels,
        productionModels:
          blueprintId === "custom-recipe" ? seed?.productionModels : blueprint.productionModels,
        actions: blueprintId === "custom-recipe" ? seed?.actions : blueprint.actions,
        recipe: effectiveRecipe ? (effectiveRecipe as unknown as Record<string, unknown>) : null,
      });
      setResult(res);
    } finally {
      setSpawning(false);
    }
  };

  return (
    <div
      data-testid="fork-to-project-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
    >
      <div className="w-full max-w-[540px] rounded-2xl border border-white/14 bg-[#242424] p-5 text-white shadow-[0_32px_96px_rgba(0,0,0,0.85)]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[#e8e8e8]">
              <FolderPlus size={15} className="text-[#ff7a2c]" />
              Fork to Standalone Project
            </div>
            <p className="mt-0.5 text-[11.5px] text-white/55">
              Spawns an independent sibling repo with single-home defaults, web fallbacks, and QA studies.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close Fork to Project modal"
            onClick={onClose}
            className="grid h-7 w-7 place-items-center rounded-lg text-white/50 hover:bg-white/10 hover:text-white"
          >
            <X size={14} />
          </button>
        </div>

        {!result?.ok ? (
          <div className="mt-4 space-y-3.5">
            {/* Blueprint Picker */}
            <div>
              <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wide text-white/45">
                Blueprint
              </label>
              <select
                aria-label="Project blueprint"
                value={blueprintId}
                onChange={(e) => setBlueprintId(e.target.value as ProjectBlueprintId)}
                className="w-full rounded-xl border border-white/12 bg-black/45 px-3 py-2 text-[12px] text-white outline-none focus:border-emerald-400/50"
              >
                {PROJECT_BLUEPRINTS.map((bp) => (
                  <option key={bp.id} value={bp.id} className="bg-[#242424]">
                    {bp.name} — {bp.tagline}
                  </option>
                ))}
              </select>
            </div>

            {/* Name + Slug */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wide text-white/45">
                  Project Name
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (!slugTouched) setSlug(slugify(e.target.value));
                  }}
                  className="w-full rounded-xl border border-white/12 bg-black/45 px-3 py-1.5 text-[12px] text-white outline-none focus:border-emerald-400/50"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wide text-white/45">
                  Folder Slug (`../&lt;slug&gt;`)
                </label>
                <input
                  type="text"
                  value={slug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setSlug(slugify(e.target.value));
                  }}
                  className="w-full rounded-xl border border-white/12 bg-black/45 px-3 py-1.5 font-mono text-[12px] text-white outline-none focus:border-emerald-400/50"
                />
              </div>
            </div>

            {/* Runtime Target */}
            <div>
              <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wide text-white/45">
                Runtime Target
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setRuntimeMode("hybrid")}
                  className={`rounded-[6px] border px-3 py-2 text-left text-[11.5px] transition ${
                    runtimeMode === "hybrid"
                      ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                      : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:text-[#e8e8e8]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Globe size={12} className={runtimeMode === "hybrid" ? "text-[#ff7a2c]" : ""} /> Hub + Standalone Web
                  </div>
                  <div className="mt-0.5 text-[10px] text-[#888888]">
                    Local :8770 in dev, zero-network web fallback on deploy
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setRuntimeMode("local")}
                  className={`rounded-[6px] border px-3 py-2 text-left text-[11.5px] transition ${
                    runtimeMode === "local"
                      ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                      : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:text-[#e8e8e8]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Layers size={12} className={runtimeMode === "local" ? "text-[#ff7a2c]" : ""} /> Local Hub Only
                  </div>
                  <div className="mt-0.5 text-[10px] text-[#888888]">
                    Mac ANE, CoreML, MLX &amp; Blackmagic installation focus
                  </div>
                </button>
              </div>
            </div>

            {/* Capability Summary Chips */}
            <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-2.5">
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-white/45">
                Bundled Capabilities
              </div>
              <div className="flex flex-wrap gap-1.5">
                {effectiveCategories.map((c) => (
                  <span
                    key={c}
                    className="rounded-md border border-white/12 bg-black/40 px-2 py-0.5 font-mono text-[10px] text-white/80"
                  >
                    {c}
                  </span>
                ))}
                {blueprint.optionalSubpaths.map((sp) => (
                  <span
                    key={sp}
                    className="rounded-md border border-violet-400/30 bg-violet-500/15 px-2 py-0.5 font-mono text-[10px] text-violet-200"
                  >
                    sdk{sp}
                  </span>
                ))}
                {effectiveRecipe && (
                  <span className="rounded-md border border-emerald-400/30 bg-emerald-500/12 px-2 py-0.5 font-mono text-[10px] text-emerald-200">
                    {effectiveRecipe.zones.length} zones · {effectiveRecipe.routerGates.length} gates
                  </span>
                )}
              </div>
            </div>

            {result?.error && (
              <div className="rounded-xl border border-rose-400/35 bg-rose-500/12 px-3 py-2 text-[11px] text-rose-200">
                {result.error}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-white/12 bg-white/[0.04] px-3.5 py-1.5 text-[12px] text-white/75 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-spawn-project-btn"
                disabled={!canSpawn}
                onClick={() => void handleSpawn()}
                className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#ff7a2c] px-4 py-1.5 text-[12px] font-semibold text-[#1d1d1d] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {spawning ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                {spawning ? "Spawning Repo…" : "Create Project Repo"}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/12 p-3 text-[12px] text-emerald-100">
              <div className="flex items-center gap-1.5 font-semibold">
                <Check size={14} /> Spawned `{result.projectId}` & registered with Hub
              </div>
              <div className="mt-1 font-mono text-[11px] text-emerald-200/80">{result.repoPath}</div>
            </div>

            {result.commands && (
              <div className="rounded-xl border border-white/10 bg-black/50 p-3">
                <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-wide text-white/45">
                  <span>Start Command</span>
                  <button
                    type="button"
                    onClick={() => {
                      const cmd = `${result.commands!.install} && npm run dev`;
                      void navigator.clipboard?.writeText(cmd);
                      setCopiedCmd(true);
                      window.setTimeout(() => setCopiedCmd(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 text-white/70 hover:text-white"
                  >
                    {copiedCmd ? <Check size={11} /> : <Copy size={11} />}
                    {copiedCmd ? "Copied" : "Copy"}
                  </button>
                </div>
                <code className="block font-mono text-[11px] text-emerald-300">
                  {result.commands.install} && npm run dev
                </code>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-white/12 bg-white/[0.04] px-3.5 py-1.5 text-[12px] text-white/75 hover:text-white"
              >
                Close
              </button>
              {onOpenProjectContext && result.projectId && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenProjectContext(result.projectId!);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#ff7a2c] px-4 py-1.5 text-[12px] font-semibold text-[#1d1d1d] hover:opacity-90"
                >
                  Open Project Context
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
