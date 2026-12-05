"use client";

import { useMemo } from "react";
import {
  getProjectEffectiveCategories,
  resolveModelForProject,
  type ResolvedProjectModel,
  type SpatialProjectConfigRecord,
} from "../core/projects-store";
import { getCategory, getModelDisplayName, getModelsForCategory } from "../core/registry";
import { hasCustomBrowserBundle, isBackendEngineId } from "../core/engine-id";
import type { SpatialDefaultsState } from "../core/defaults-store";
import type {
  CategoryId,
  CategoryRoutingStatus,
  RouterConfigMap,
  RouterEngineDescriptor,
  TrackerSourceKind,
} from "../protocol";
import { useSpatialTracker } from "./provider";

export type StackLaneUiState =
  | "live"
  | "switching"
  | "warming"
  | "fallback"
  | "simulated"
  | "source-mismatch"
  | "unavailable"
  | "idle";

export interface StackLaneHealthSnapshot {
  categoryId: CategoryId;
  label: string;
  requestedModelId: string;
  requestedModelName: string;
  actualModelId: string | null;
  actualModelName: string | null;
  source: "project-override" | "tracker-default" | "production-override";
  uiState: StackLaneUiState;
  latencyMs: number | null;
  reason: string | null;
  /** True when `sourceKind === "native-ane"` cannot execute a requested `browser:*` model */
  blockedByNativeAneSource: boolean;
  /** Highest-priority currently ready backend model for this category (if any) */
  recommendedBackendModelId: string | null;
}

/**
 * Picks the best currently available backend model for any category by checking live
 * engine availability (`available === true && location === "backend"`), preferring
 * fast ANE / real-time lanes first.
 */
export function pickBestAvailableBackendModel(
  categoryId: CategoryId,
  engines: readonly RouterEngineDescriptor[],
): string | null {
  const ready = engines.filter(
    (e) => e.modality === categoryId && e.available && e.location === "backend",
  );
  if (ready.length === 0) return null;

  const score = (e: RouterEngineDescriptor): number => {
    let s = 0;
    if (e.workerPool === "ane" || e.runtime === "apple-vision-ane") s += 40;
    else if (e.workerPool === "inproc-fast") s += 30;
    else if (e.workerPool === "worker-onnx") s += 20;
    else s += 10;
    if (e.lane === "fast-60hz") s += 15;
    else if (e.lane === "medium-25hz") s += 8;
    if (e.status === "ready" || e.status === "active") s += 5;
    return s;
  };

  const sorted = [...ready].sort((a, b) => score(b) - score(a));
  return sorted[0]?.id ?? null;
}

export function resolveStackHealthSnapshots(params: {
  categories: readonly CategoryId[];
  defaults: SpatialDefaultsState;
  project: SpatialProjectConfigRecord | null;
  router: RouterConfigMap;
  routingStatus: Record<string, CategoryRoutingStatus>;
  engines: readonly RouterEngineDescriptor[];
  sourceKind: TrackerSourceKind;
  running: boolean;
  serviceConnected: boolean;
  isStandalone?: boolean;
}): StackLaneHealthSnapshot[] {
  const {
    categories,
    defaults,
    project,
    router,
    routingStatus,
    engines,
    sourceKind,
    running,
    serviceConnected,
    isStandalone = false,
  } = params;

  return categories.map((categoryId) => {
    const label = getCategory(categoryId)?.shortName ?? categoryId;
    const resolved =
      isStandalone || !project
        ? {
            modelId:
              router[categoryId]?.primaryEngineId ??
              defaults.categoryDefaults[categoryId] ??
              getCategory(categoryId)?.defaultModelId ??
              "",
            source: (isStandalone ? "production-override" : "tracker-default") as ResolvedProjectModel["source"],
          }
        : resolveModelForProject(defaults, project, categoryId);
    const requestedModelId = resolved.modelId;
    const requestedModelName = getModelDisplayName(requestedModelId, engines);
    const status = routingStatus[categoryId];
    const actualModelId = status?.actualModelId ?? null;
    const actualModelName = actualModelId ? getModelDisplayName(actualModelId, engines) : null;
    const blockedByNativeAneSource =
      sourceKind === "native-ane" && requestedModelId.startsWith("browser:");
    const recommendedBackendModelId = serviceConnected
      ? pickBestAvailableBackendModel(categoryId, engines)
      : null;

    let uiState: StackLaneUiState = "idle";
    let reason: string | null = status?.reason ?? status?.remediationHint ?? null;

    if (blockedByNativeAneSource) {
      uiState = "source-mismatch";
      reason = "Mac ANE camera requires a backend model for this lane.";
    } else if (!running) {
      const desc = getModelsForCategory(categoryId, engines).find((m) => m.id === requestedModelId);
      const hasStandaloneBundle = hasCustomBrowserBundle(
        requestedModelId,
        project?.modelParamOverrides,
      );
      if (isBackendEngineId(requestedModelId) && !hasStandaloneBundle && !serviceConnected) {
        uiState = "fallback";
        reason = "Hub :8770 offline — will fall back to on-device browser model when started.";
      } else if (desc && !desc.available && !hasStandaloneBundle) {
        uiState = "unavailable";
        reason = desc.statusDetail || "Model not currently available on this machine.";
      } else {
        uiState = "idle";
      }
    } else if (status) {
      switch (status.state) {
        case "live":
          uiState = "live";
          break;
        case "switching":
          uiState = "switching";
          break;
        case "warming":
          uiState = "warming";
          break;
        case "fallback":
          uiState = "fallback";
          break;
        case "simulated":
          uiState = "simulated";
          break;
        case "unavailable":
          uiState = "unavailable";
          break;
        default:
          uiState = "idle";
      }
    } else if (
      isBackendEngineId(requestedModelId) &&
      !hasCustomBrowserBundle(
        requestedModelId,
        project?.modelParamOverrides,
      ) &&
      !serviceConnected
    ) {
      uiState = "fallback";
      reason = "Running on-device browser fallback while :8770 is offline.";
    }

    return {
      categoryId,
      label,
      requestedModelId,
      requestedModelName,
      actualModelId,
      actualModelName,
      source: resolved.source,
      uiState,
      latencyMs: status?.latencyMs ?? null,
      reason,
      blockedByNativeAneSource,
      recommendedBackendModelId,
    };
  });
}

/**
 * Generalized per-category stack health hook for any consumer app regardless of which
 * of the 20 modalities it declares.
 */
export function useStackHealth(categories?: readonly CategoryId[]): StackLaneHealthSnapshot[] {
  const tracker = useSpatialTracker();
  const effectiveCategories = useMemo<readonly CategoryId[]>(() => {
    if (categories && categories.length > 0) return categories;
    if (tracker.isStandalone) {
      const enabled = Object.entries(tracker.config.router)
        .filter(([, slot]) => Boolean(slot?.enabled))
        .map(([cat]) => cat as CategoryId);
      if (enabled.length > 0) return enabled;
    }
    if (tracker.activeProject) return getProjectEffectiveCategories(tracker.activeProject);
    const enabled = Object.entries(tracker.config.router)
      .filter(([, slot]) => Boolean(slot?.enabled))
      .map(([cat]) => cat as CategoryId);
    return enabled.length > 0 ? enabled : ["hands"];
  }, [categories, tracker.isStandalone, tracker.activeProject, tracker.config.router]);

  return useMemo(
    () =>
      resolveStackHealthSnapshots({
        categories: effectiveCategories,
        defaults: tracker.defaults,
        project: tracker.activeProject,
        router: tracker.config.router,
        routingStatus: tracker.summary.routingStatus,
        engines: tracker.engines,
        sourceKind: tracker.config.sourceKind,
        running: tracker.running,
        serviceConnected: tracker.serviceConnected,
        isStandalone: tracker.isStandalone,
      }),
    [
      effectiveCategories,
      tracker.defaults,
      tracker.activeProject,
      tracker.config.router,
      tracker.summary.routingStatus,
      tracker.engines,
      tracker.config.sourceKind,
      tracker.running,
      tracker.serviceConnected,
      tracker.isStandalone,
    ],
  );
}
