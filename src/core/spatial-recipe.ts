/**
 * Pure Declarative Spatial Recipe Runner (`src/core/spatial-recipe.ts`).
 *
 * ZERO React, DOM, Three.js, GPU, or network I/O — executes strictly downstream of
 * `SpatialGestureEngine.update()` (never mutates `engine_tape` inputs) and runs identically
 * in Hub sessions, standalone static web deploys (`serviceUrl: null`), and headless tests.
 *
 * Evaluates:
 * 1. `zones`: 2D polygons, oriented tripwires, and 3D calibrated-surface proximity slabs.
 * 2. `signalChains`: named CHOP-style `SignalBus` DSP chains over canonical & zone signals.
 * 3. `routerGates`: declarative wake/on-demand gate rules returning pure `gateRequests`
 *    (side effects, keep-alive windows, cooldowns & single-in-flight guards live in `FramePipeline`).
 */

import type { CategoryId, SpatialFrame, SpatialGestureKind } from "../protocol";
import {
  extractCanonicalSignals,
  SignalBus,
  type SignalOperatorSpec,
} from "../processors/signal-bus";
import type { SpatialCoordinateGraph } from "./spatial-transforms";
import {
  SpatialZoneEvaluator,
  type SpatialZoneDefinition,
  type SpatialZoneState,
} from "./spatial-zones";

export type OnDemandGateTarget = "vlm" | "grounding" | "scene3d";

export interface RouterGateRule {
  id: string;
  label: string;
  when:
    | {
        kind: "zone";
        zoneId: string;
        trigger: "inside" | "entered" | "dwell" | "crossed";
        minDwellMs?: number;
      }
    | {
        kind: "signal";
        channel: string;
        op: ">" | ">=" | "<" | "<=";
        value: number;
        holdMs?: number;
      }
    | {
        kind: "gesture";
        gesture: SpatialGestureKind;
      }
    | {
        kind: "customEvent";
        modelId: string;
        event: string;
        minConfidence?: number;
      };
  then: {
    enableModalities?: CategoryId[];
    triggerOnDemand?: OnDemandGateTarget;
    keepAliveMs?: number;
    /** Minimum interval between on-demand triggers (enforced in FramePipeline, min 500ms, default 2000ms) */
    cooldownMs?: number;
  };
}

export interface SpatialRecipeSignalChain {
  outputChannel: string;
  sourceChannel: string;
  operators: SignalOperatorSpec[];
}

export interface SpatialProjectRecipe {
  version: 1;
  zones: SpatialZoneDefinition[];
  signalChains: SpatialRecipeSignalChain[];
  routerGates: RouterGateRule[];
}

export interface SpatialRecipeGateRequest {
  ruleId: string;
  enableModalities?: CategoryId[];
  triggerOnDemand?: OnDemandGateTarget;
  keepAliveMs: number;
  cooldownMs: number;
}

export interface SpatialRecipeStepOutput {
  zones: Record<string, SpatialZoneState>;
  signals: Record<string, number>;
  gateRequests: SpatialRecipeGateRequest[];
}

export function createEmptySpatialRecipe(): SpatialProjectRecipe {
  return {
    version: 1,
    zones: [],
    signalChains: [],
    routerGates: [],
  };
}

/** Returns all modality IDs controlled by at least one `routerGates[].then.enableModalities` rule. */
export function getRecipeGatedModalities(
  recipe: SpatialProjectRecipe | null | undefined,
): Set<CategoryId> {
  const gated = new Set<CategoryId>();
  if (!recipe?.routerGates) return gated;
  for (const rule of recipe.routerGates) {
    for (const cat of rule.then?.enableModalities ?? []) {
      gated.add(cat);
    }
  }
  return gated;
}

function compareScalar(val: number, op: ">" | ">=" | "<" | "<=", target: number): boolean {
  switch (op) {
    case ">":
      return val > target;
    case ">=":
      return val >= target;
    case "<":
      return val < target;
    case "<=":
      return val <= target;
  }
}

export class SpatialRecipeRunner {
  private recipe: SpatialProjectRecipe | null = null;
  private readonly zoneEvaluator = new SpatialZoneEvaluator();
  private readonly signalBus = new SignalBus({ historyLength: 180 });
  private readonly signalHoldMs = new Map<string, number>();

  constructor(recipe?: SpatialProjectRecipe | null) {
    if (recipe) this.setRecipe(recipe);
  }

  getRecipe(): SpatialProjectRecipe | null {
    return this.recipe;
  }

  setRecipe(recipe: SpatialProjectRecipe | null): void {
    this.recipe = recipe;
    this.signalHoldMs.clear();
    // Rebuild SignalBus chains cleanly
    const prevKeys = this.signalBus.getChannelKeys();
    for (const k of prevKeys) {
      this.signalBus.removeChain(k);
    }
    this.signalBus.reset();
    if (recipe?.signalChains) {
      for (const ch of recipe.signalChains) {
        if (ch.outputChannel?.trim() && ch.sourceChannel?.trim()) {
          this.signalBus.defineChain(
            ch.outputChannel.trim(),
            ch.sourceChannel.trim(),
            ch.operators ?? [],
          );
        }
      }
    }
    if (!recipe) {
      this.zoneEvaluator.reset();
    }
  }

  reset(): void {
    this.zoneEvaluator.reset();
    this.signalBus.reset();
    this.signalHoldMs.clear();
  }

  /**
   * 100% pure synchronous evaluation step:
   * - Evaluates zones, SignalBus chains, and gate predicates.
   * - Performs ZERO network/async I/O; returns `gateRequests` for `FramePipeline` to execute
   *   under strict per-rule cooldowns and single-in-flight guards.
   */
  step(
    frame: SpatialFrame,
    dtSec = 1 / 60,
    coordGraph?: SpatialCoordinateGraph | null,
  ): SpatialRecipeStepOutput {
    const recipe = this.recipe;
    if (!recipe) {
      return { zones: {}, signals: {}, gateRequests: [] };
    }

    const safeDtSec = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(0.5, dtSec) : 1 / 60;
    const dtMs = safeDtSec * 1000;

    // 1. Evaluate 2D/3D zones
    const zones =
      recipe.zones.length > 0
        ? this.zoneEvaluator.evaluate(recipe.zones, frame, safeDtSec, coordGraph)
        : {};

    // 2. Evaluate SignalBus chains over canonical signals + zone metrics
    const baseScalars = extractCanonicalSignals(frame);
    for (const [zid, zs] of Object.entries(zones)) {
      baseScalars[`zone.${zid}.inside`] = zs.inside ? 1 : 0;
      baseScalars[`zone.${zid}.dwellSec`] = zs.dwellMs / 1000;
      baseScalars[`zone.${zid}.crossCount`] = zs.crossCount;
      baseScalars[`zone.${zid}.matchedCount`] = zs.matchedCount;
    }

    const allBusValues = this.signalBus.ingestScalars(baseScalars, safeDtSec);
    const signals: Record<string, number> = {};
    for (const ch of recipe.signalChains) {
      const outKey = ch.outputChannel?.trim();
      if (!outKey) continue;
      const v = allBusValues[outKey];
      if (typeof v === "number" && Number.isFinite(v)) {
        signals[outKey] = v;
      }
    }

    // 3. Evaluate declarative router gate rules
    const gateRequests: SpatialRecipeGateRequest[] = [];
    for (const rule of recipe.routerGates) {
      let matched = false;
      if (rule.when.kind === "zone") {
        const zs = zones[rule.when.zoneId];
        if (zs) {
          switch (rule.when.trigger) {
            case "inside":
              matched = zs.inside;
              break;
            case "entered":
              matched = zs.entered;
              break;
            case "dwell":
              matched = zs.inside && zs.dwellMs >= Math.max(0, rule.when.minDwellMs ?? 500);
              break;
            case "crossed":
              matched = zs.crossedThisFrame !== null;
              break;
          }
        }
      } else if (rule.when.kind === "signal") {
        const val = allBusValues[rule.when.channel];
        const okNow = typeof val === "number" && Number.isFinite(val) && compareScalar(val, rule.when.op, rule.when.value);
        if (okNow) {
          const nextHold = (this.signalHoldMs.get(rule.id) ?? 0) + dtMs;
          this.signalHoldMs.set(rule.id, nextHold);
          matched = nextHold >= Math.max(0, rule.when.holdMs ?? 0);
        } else {
          this.signalHoldMs.set(rule.id, 0);
          matched = false;
        }
      } else if (rule.when.kind === "gesture") {
        matched = frame.controls?.gesture === rule.when.gesture;
      } else if (rule.when.kind === "customEvent") {
        const co = frame.customOutputs?.[rule.when.modelId];
        if (co) {
          const raw = co.raw as { activeEvent?: string | null; confidence?: number } | undefined;
          const activeEv = raw?.activeEvent ?? (co.labels?.[0] ?? null);
          const conf = typeof raw?.confidence === "number" ? raw.confidence : (co.scalar ?? 1);
          const minConf = rule.when.minConfidence ?? 0;
          matched = activeEv === rule.when.event && conf >= minConf;
        }
      }

      if (matched) {
        gateRequests.push({
          ruleId: rule.id,
          ...(rule.then.enableModalities && rule.then.enableModalities.length > 0
            ? { enableModalities: [...rule.then.enableModalities] }
            : {}),
          ...(rule.then.triggerOnDemand ? { triggerOnDemand: rule.then.triggerOnDemand } : {}),
          keepAliveMs: Math.max(250, rule.then.keepAliveMs ?? 3000),
          cooldownMs: Math.max(500, rule.then.cooldownMs ?? 2000),
        });
      }
    }

    return { zones, signals, gateRequests };
  }
}
