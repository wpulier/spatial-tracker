/**
 * Pure Local Hub <-> Standalone Web Portability Analyzer (`src/core/project-portability.ts`).
 *
 * ZERO React, DOM, Three.js, GPU, or ONNX imports — safe inside `@spatial-tracker/sdk/provider`
 * and `src/core/*`. Evaluates every active category in a project against its `modelOverrides`,
 * `productionModels`, `DEFAULT_ROUTER_CONFIG` browser fallbacks, and browser engine catalog so
 * developers see exact standalone web deploy readiness while designing in Studio.
 */

import {
  DEFAULT_ROUTER_CONFIG,
  type CategoryId,
  type RouterEngineDescriptor,
} from "../protocol";
import type { SpatialDefaultsState } from "./defaults-store";
import type { ProjectDefaultsFile } from "./project-defaults";
import {
  getProjectEffectiveCategories,
  resolveModelForProject,
  type SpatialProjectConfigRecord,
} from "./projects-store";
import { getCategory, getModelsForCategory, mergeModelCatalog } from "./registry";
import { hasCustomBrowserBundle } from "./engine-id";

export type PortabilityStatusKind =
  | "web-ready"
  | "production-pinned"
  | "browser-fallback"
  | "web-disabled"
  | "hub-only-no-browser";

export interface CategoryPortabilityStatus {
  category: CategoryId;
  categoryLabel: string;
  localModelId: string;
  webModelId: string | null;
  status: PortabilityStatusKind;
  /** Available browser models that can be selected in `productionModels` for this category */
  browserOptions: Array<{ id: string; label: string }>;
  warning?: string;
}

export interface ProjectPortabilityReport {
  /** True when zero enabled categories are stranded on Hub-only models with no browser fallback or explicit web-disable */
  readyForWebDeploy: boolean;
  webReadyCount: number;
  fallbackCount: number;
  disabledOnWebCount: number;
  hubOnlyCount: number;
  categories: CategoryPortabilityStatus[];
  warnings: string[];
}

function isProjectRecord(
  input: ProjectDefaultsFile | SpatialProjectConfigRecord,
): input is SpatialProjectConfigRecord {
  return "modelOverrides" in input && "actions" in input && "updatedAtMs" in input;
}

export function getBrowserModelsForCategory(
  categoryId: CategoryId,
  catalog?: readonly RouterEngineDescriptor[],
): RouterEngineDescriptor[] {
  const effectiveCatalog =
    catalog && catalog.length > 0 ? catalog : mergeModelCatalog([], {});
  return getModelsForCategory(categoryId, effectiveCatalog).filter(
    (m) => m.location === "browser" || m.id.startsWith("browser:"),
  );
}

export function resolveWebProductionModel(
  categoryId: CategoryId,
  localModelId: string,
  productionModels?: Partial<Record<CategoryId, string | null>> | null,
  catalog?: readonly RouterEngineDescriptor[],
  modelParamOverrides?: Record<string, Record<string, unknown>> | null,
): { webModelId: string | null; status: PortabilityStatusKind; warning?: string } {
  const browserModels = getBrowserModelsForCategory(categoryId, catalog);
  const browserIds = new Set(browserModels.map((m) => m.id));
  const hasExplicitPin = Boolean(
    productionModels && Object.prototype.hasOwnProperty.call(productionModels, categoryId),
  );
  const pinnedVal = hasExplicitPin ? productionModels![categoryId] : undefined;

  if (hasExplicitPin && pinnedVal === null) {
    return {
      webModelId: null,
      status: "web-disabled",
    };
  }

  if (typeof pinnedVal === "string" && pinnedVal.trim()) {
    const clean = pinnedVal.trim();
    if (!clean.startsWith("browser:") && !browserIds.has(clean)) {
      return {
        webModelId: null,
        status: "hub-only-no-browser",
        warning: `productionModels.${categoryId} points to non-browser model "${clean}"`,
      };
    }
    return {
      webModelId: clean,
      status: "production-pinned",
    };
  }

  if (
    localModelId.startsWith("browser:") ||
    browserIds.has(localModelId) ||
    hasCustomBrowserBundle(localModelId, modelParamOverrides)
  ) {
    return {
      webModelId: localModelId,
      status: "web-ready",
    };
  }

  const baseSlot = DEFAULT_ROUTER_CONFIG[categoryId as keyof typeof DEFAULT_ROUTER_CONFIG];
  if (baseSlot?.fallbackEngineId && baseSlot.fallbackEngineId.startsWith("browser:")) {
    return {
      webModelId: baseSlot.fallbackEngineId,
      status: "browser-fallback",
      warning: `${categoryId} uses ${localModelId} locally; standalone web falls back to ${baseSlot.fallbackEngineId}`,
    };
  }

  if (browserModels.length > 0) {
    return {
      webModelId: browserModels[0].id,
      status: "browser-fallback",
      warning: `${categoryId} uses ${localModelId} locally; pin productionModels.${categoryId} = "${browserModels[0].id}" (or null) for deterministic web deploys`,
    };
  }

  return {
    webModelId: null,
    status: "hub-only-no-browser",
    warning: `${categoryId} (${localModelId}) has no browser engine; set productionModels.${categoryId} = null or remove it for standalone web deploys`,
  };
}

/**
 * Analyzes Local Hub vs. Standalone Web readiness for a `SpatialProjectConfigRecord`
 * or `ProjectDefaultsFile`.
 */
export function analyzeProjectPortability(
  target: ProjectDefaultsFile | SpatialProjectConfigRecord,
  globalDefaults: SpatialDefaultsState,
  catalog?: readonly RouterEngineDescriptor[],
): ProjectPortabilityReport {
  const effectiveCatalog =
    catalog && catalog.length > 0 ? catalog : mergeModelCatalog([], {});
  const categoriesList: CategoryId[] = isProjectRecord(target)
    ? getProjectEffectiveCategories(target)
    : target.categories && target.categories.length > 0
      ? [...target.categories]
      : ((Object.keys(target.modelOverrides ?? {}) as CategoryId[]).length > 0
          ? (Object.keys(target.modelOverrides ?? {}) as CategoryId[])
          : (["hands"] as CategoryId[]));

  const prodModels = target.productionModels ?? null;
  const rows: CategoryPortabilityStatus[] = [];
  const warnings: string[] = [];
  let webReadyCount = 0;
  let fallbackCount = 0;
  let disabledOnWebCount = 0;
  let hubOnlyCount = 0;

  for (const catId of categoriesList) {
    const localModelId = isProjectRecord(target)
      ? resolveModelForProject(globalDefaults, target, catId).modelId
      : (target.modelOverrides?.[catId] ??
          globalDefaults.categoryDefaults[catId] ??
          getCategory(catId)?.defaultModelId ??
          DEFAULT_ROUTER_CONFIG[catId as keyof typeof DEFAULT_ROUTER_CONFIG]?.primaryEngineId ??
          "browser:mediapipe-hands");

    const mpOverrides = (target as { modelParamOverrides?: Record<string, Record<string, unknown>> }).modelParamOverrides ?? null;
    const res = resolveWebProductionModel(catId, localModelId, prodModels, effectiveCatalog, mpOverrides);
    const browserOptions = getBrowserModelsForCategory(catId, effectiveCatalog).map((m) => ({
      id: m.id,
      label: m.shortLabel || m.label,
    }));

    if (res.status === "web-ready" || res.status === "production-pinned") {
      webReadyCount += 1;
    } else if (res.status === "browser-fallback") {
      fallbackCount += 1;
    } else if (res.status === "web-disabled") {
      disabledOnWebCount += 1;
    } else {
      hubOnlyCount += 1;
    }

    if (res.warning) {
      warnings.push(res.warning);
    }

    rows.push({
      category: catId,
      categoryLabel: getCategory(catId)?.shortName ?? catId,
      localModelId,
      webModelId: res.webModelId,
      status: res.status,
      browserOptions,
      ...(res.warning ? { warning: res.warning } : {}),
    });
  }

  return {
    readyForWebDeploy: hubOnlyCount === 0,
    webReadyCount,
    fallbackCount,
    disabledOnWebCount,
    hubOnlyCount,
    categories: rows,
    warnings,
  };
}
