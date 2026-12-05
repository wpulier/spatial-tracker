"use client";

import { useEffect, useState } from "react";
import { Activity, Pentagon, Plus, Trash2, Zap } from "lucide-react";
import {
  createEmptySpatialRecipe,
  type OnDemandGateTarget,
  type RouterGateRule,
  type SpatialProjectRecipe,
} from "../core/spatial-recipe";
import type { SpatialZoneState } from "../core/spatial-zones";
import type { CategoryId } from "../protocol";
import { useSpatialTracker } from "./provider";

export interface RecipeFlowPanelProps {
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  drawingZones: boolean;
  onToggleDrawZones: () => void;
}

/**
 * Calm 3-Column Declarative Spatial Recipe Flow Strip:
 * `1. Models & Gates -> 2. Zones & Signal Chains -> 3. Live Events & Outputs`
 *
 * Designed as a scannable horizontal strip (zero node spaghetti) with live pulse feedback
 * from the active `SpatialFrame`. Studio-only (guarded in `src/boundary.test.ts`).
 */
export function RecipeFlowPanel({
  activeProjectId = null,
  activeProjectName = null,
  drawingZones,
  onToggleDrawZones,
}: RecipeFlowPanelProps) {
  const tracker = useSpatialTracker();
  const recipe: SpatialProjectRecipe = tracker.activeRecipe ?? createEmptySpatialRecipe();
  const [liveZones, setLiveZones] = useState<Record<string, SpatialZoneState>>({});
  const [liveSignals, setLiveSignals] = useState<Record<string, number>>({});

  // Throttled (~8Hz) subscription to live frame zones & recipe signals without 60Hz React churn
  useEffect(() => {
    let lastPaint = 0;
    return tracker.channel.subscribe((frame) => {
      const now = performance.now();
      if (now - lastPaint < 120) return;
      lastPaint = now;
      setLiveZones(frame.zones ?? {});
      setLiveSignals(frame.recipeSignals ?? {});
    });
  }, [tracker.channel]);

  const commitRecipe = (next: SpatialProjectRecipe) => {
    if (activeProjectId) {
      tracker.setProjectRecipe(activeProjectId, next);
    } else {
      tracker.setActiveRecipe(next);
    }
  };

  const addQuickGate = () => {
    const firstZone = recipe.zones[0];
    const id = `gate-${Date.now().toString(36).slice(-4)}`;
    const newRule: RouterGateRule = firstZone
      ? {
          id,
          label: `Wake Objects in ${firstZone.label}`,
          when: { kind: "zone", zoneId: firstZone.id, trigger: "inside" },
          then: { enableModalities: ["objects" as CategoryId], keepAliveMs: 3000, cooldownMs: 2000 },
        }
      : {
          id,
          label: "Pinch → Query VLM",
          when: { kind: "gesture", gesture: "pinch-tap" },
          then: { triggerOnDemand: "vlm" as OnDemandGateTarget, keepAliveMs: 3000, cooldownMs: 2500 },
        };
    commitRecipe({
      ...recipe,
      routerGates: [...recipe.routerGates, newRule],
    });
  };

  const addQuickChain = () => {
    const firstZone = recipe.zones[0];
    const outputChannel = firstZone
      ? `recipe.${firstZone.id}.smooth`
      : `recipe.pinch.smooth.${recipe.signalChains.length + 1}`;
    const sourceChannel = firstZone ? `zone.${firstZone.id}.inside` : "controls.pinchStrength";
    commitRecipe({
      ...recipe,
      signalChains: [
        ...recipe.signalChains,
        {
          outputChannel,
          sourceChannel,
          operators: [{ type: "ema", alpha: 0.25 }, { type: "clamp", min: 0, max: 1 }],
        },
      ],
    });
  };

  const addQuickSurfaceZone = () => {
    const idx = recipe.zones.length + 1;
    commitRecipe({
      ...recipe,
      zones: [
        ...recipe.zones,
        {
          id: `wall-slab-${idx}`,
          label: `Wall Slab ${idx}`,
          kind: "surface-3d",
          surfaceId: "wall-main",
          minDistM: 0,
          maxDistM: 0.35,
          targets: ["hand-index", "hand-palm"],
          color: "#a78bfa",
        },
      ],
    });
  };

  const removeZone = (zoneId: string) => {
    commitRecipe({
      ...recipe,
      zones: recipe.zones.filter((z) => z.id !== zoneId),
      routerGates: recipe.routerGates.filter(
        (g) => !(g.when.kind === "zone" && g.when.zoneId === zoneId),
      ),
    });
  };

  const removeGate = (ruleId: string) => {
    commitRecipe({
      ...recipe,
      routerGates: recipe.routerGates.filter((g) => g.id !== ruleId),
    });
  };

  const removeChain = (outputChannel: string) => {
    commitRecipe({
      ...recipe,
      signalChains: recipe.signalChains.filter((c) => c.outputChannel !== outputChannel),
    });
  };

  const totalItems =
    recipe.zones.length + recipe.signalChains.length + recipe.routerGates.length;

  return (
    <div
      data-testid="recipe-flow-panel"
      className="rounded-2xl border border-white/[0.08] bg-[#0B0E17] p-3 text-white"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[12px] font-semibold tracking-tight text-white">
            Spatial Recipe Flow
          </span>
          <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-white/60">
            {activeProjectName ? `${activeProjectName} · ` : ""}
            {totalItems === 0
              ? "Empty"
              : `${recipe.zones.length} zones · ${recipe.signalChains.length} chains · ${recipe.routerGates.length} gates`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="toggle-zone-draw-btn"
            onClick={onToggleDrawZones}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              drawingZones
                ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-100"
                : "border-white/12 bg-white/[0.04] text-white/80 hover:border-white/25 hover:text-white"
            }`}
          >
            <Pentagon size={11} />
            {drawingZones ? "Drawing Zones…" : "Draw 2D Zone / Tripwire"}
          </button>
          <button
            type="button"
            onClick={addQuickSurfaceZone}
            className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 text-[10.5px] text-white/75 hover:border-white/25 hover:text-white"
          >
            <Plus size={10} />
            3D Slab
          </button>
          <button
            type="button"
            onClick={addQuickChain}
            className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 text-[10.5px] text-white/75 hover:border-white/25 hover:text-white"
          >
            <Plus size={10} />
            Signal Chain
          </button>
          <button
            type="button"
            onClick={addQuickGate}
            className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 text-[10.5px] text-white/75 hover:border-white/25 hover:text-white"
          >
            <Plus size={10} />
            Router Gate
          </button>
        </div>
      </div>

      {/* 3-Column Scannable Flow Strip */}
      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
        {/* Column 1: Models & Conditional Gates */}
        <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-2.5">
          <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-white/50">
            <Zap size={11} className="text-amber-300" />
            1. Models & Gates
          </div>
          {recipe.routerGates.length === 0 ? (
            <p className="text-[11px] text-white/40">
              Add a gate to keep heavy models at 0% GPU until a zone, signal, or gesture fires.
            </p>
          ) : (
            <div className="space-y-1.5">
              {recipe.routerGates.map((g) => {
                const whenText =
                  g.when.kind === "zone"
                    ? `${g.when.zoneId} (${g.when.trigger})`
                    : g.when.kind === "signal"
                      ? `${g.when.channel} ${g.when.op} ${g.when.value}`
                      : `gesture:${g.when.gesture}`;
                const thenText = g.then.triggerOnDemand
                  ? `trigger ${g.then.triggerOnDemand}`
                  : `wake ${(g.then.enableModalities ?? []).join(", ")}`;
                const zoneActive =
                  g.when.kind === "zone" && Boolean(liveZones[g.when.zoneId]?.inside);
                return (
                  <div
                    key={g.id}
                    className="flex items-start justify-between gap-2 rounded-lg border border-white/[0.07] bg-black/35 px-2 py-1.5 text-[10.5px]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium text-white">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            zoneActive ? "bg-emerald-400 shadow-[0_0_8px_#34d399]" : "bg-white/25"
                          }`}
                        />
                        <span className="truncate">{g.label}</span>
                      </div>
                      <div className="truncate font-mono text-[9.5px] text-white/50">
                        {whenText} → {thenText}
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove gate ${g.label}`}
                      onClick={() => removeGate(g.id)}
                      className="text-white/35 hover:text-rose-300"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Column 2: 2D/3D Zones & Signal Chains */}
        <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-2.5">
          <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-white/50">
            <Pentagon size={11} className="text-emerald-300" />
            2. Zones & Signal Chains
          </div>
          {recipe.zones.length === 0 && recipe.signalChains.length === 0 ? (
            <p className="text-[11px] text-white/40">
              Draw polygons, tripwires, or 3D surface slabs on the stage, or attach SignalBus DSP chains.
            </p>
          ) : (
            <div className="space-y-1.5">
              {recipe.zones.map((z) => {
                const st = liveZones[z.id];
                const inside = Boolean(st?.inside);
                return (
                  <div
                    key={z.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-black/35 px-2 py-1.5 text-[10.5px]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium text-white">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            inside ? "bg-emerald-400 shadow-[0_0_8px_#34d399]" : "bg-white/25"
                          }`}
                        />
                        <span className="truncate">{z.label}</span>
                        <span className="font-mono text-[9px] text-white/40">{z.kind}</span>
                      </div>
                      <div className="font-mono text-[9.5px] text-white/50">
                        {z.kind === "line-2d"
                          ? `crosses: ${st?.crossCount ?? 0}`
                          : inside
                            ? `INSIDE · ${((st?.dwellMs ?? 0) / 1000).toFixed(1)}s`
                            : `targets: ${z.targets.join(", ")}`}
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove zone ${z.label}`}
                      onClick={() => removeZone(z.id)}
                      className="text-white/35 hover:text-rose-300"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
              {recipe.signalChains.map((c) => {
                const val = liveSignals[c.outputChannel];
                return (
                  <div
                    key={c.outputChannel}
                    className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-black/35 px-2 py-1.5 text-[10.5px]"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[10px] text-sky-200">
                        {c.outputChannel}
                      </div>
                      <div className="truncate font-mono text-[9.5px] text-white/45">
                        {c.sourceChannel} ({c.operators.map((o) => o.type).join(" → ")})
                        {typeof val === "number" ? ` = ${val.toFixed(2)}` : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove chain ${c.outputChannel}`}
                      onClick={() => removeChain(c.outputChannel)}
                      className="text-white/35 hover:text-rose-300"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Column 3: Live Events & Outputs */}
        <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-2.5">
          <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-white/50">
            <Activity size={11} className="text-sky-300" />
            3. Events & Outputs
          </div>
          {Object.keys(liveZones).length === 0 && Object.keys(liveSignals).length === 0 ? (
            <p className="text-[11px] text-white/40">
              Live zone state (`frame.zones`) and smoothed recipe scalars (`frame.recipeSignals`) stream here identically on Hub & Web.
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {Object.values(liveZones).map((z) => (
                <span
                  key={z.id}
                  className={`rounded-md border px-2 py-0.5 font-mono text-[10px] ${
                    z.inside || z.crossedThisFrame
                      ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200"
                      : "border-white/10 bg-black/35 text-white/55"
                  }`}
                >
                  {z.label || z.id}:{" "}
                  {z.kind === "line-2d"
                    ? `×${z.crossCount}`
                    : z.inside
                      ? `IN ${(z.dwellMs / 1000).toFixed(1)}s`
                      : "OUT"}
                </span>
              ))}
              {Object.entries(liveSignals).map(([k, v]) => (
                <span
                  key={k}
                  className="rounded-md border border-sky-400/25 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-200"
                >
                  {k}: {v.toFixed(2)}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
