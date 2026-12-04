/**
 * Canonical single-home defaults JSON bridge for consumer apps (`src/tracker-project.defaults.json`).
 *
 * Every app powered by `@spatial-tracker/sdk` can store its tunable models, serving parameters,
 * calibration, action shapers, and gesture bindings in one JSON file that both the app runtime
 * and QA promotion (`--promote-run`) read and update.
 */

import type {
  CategoryId,
  ExperienceActionId,
  SpatialCalibrationConfig,
} from "../protocol";
import type { StackActionBinding, StackInteractionConfig } from "./defaults-store";
import type { SpatialProjectManifest } from "./projects-store";
import type { SpatialCoordinateGraph } from "./spatial-transforms";
import {
  ZOOM_CURVE_PRESETS,
  type ActionShapersConfig,
  type ModelParamsMap,
  type ZoomCurvePresetId,
} from "./serving-controls";

export interface ProjectDefaultsFile {
  schemaVersion: "1.0" | string;
  id: string;
  label?: string;
  projectId: string;
  /** Optional explicit content fingerprint (computed deterministically if omitted) */
  bundledHash?: string;
  categories?: CategoryId[];
  modelOverrides?: Partial<Record<CategoryId, string>>;
  modelParamOverrides?: ModelParamsMap;
  actions?: ExperienceActionId[];
  actionBindings?: Partial<Record<ExperienceActionId, StackActionBinding>>;
  activeStackId?: string | null;
  interactionConfig?: Partial<StackInteractionConfig>;
  calibrationOverrides?: Partial<SpatialCalibrationConfig>;
  /** Optional bundled physical coordinate-space graph for standalone web-ported installations */
  coordinateGraph?: SpatialCoordinateGraph;
  zoomCurvePreset?: ZoomCurvePresetId | string;
  actionShapers?: Omit<Partial<ActionShapersConfig>, "zoom"> & {
    zoom?: Partial<ActionShapersConfig["zoom"]>;
  };
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(",")}}`;
}

/**
 * Computes a deterministic content fingerprint for a bundled `ProjectDefaultsFile`
 * so redeployed apps cleanly supersede stale browser `localStorage` project caches.
 */
export function computeProjectDefaultsHash(defaults: ProjectDefaultsFile): string {
  const { bundledHash: _ignored, ...rest } = defaults;
  const serialized = canonicalStringify(rest);
  let hash = 0x811c9dc5;
  for (let i = 0; i < serialized.length; i++) {
    hash ^= serialized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `fnv1a-${hash.toString(16).padStart(8, "0")}`;
}

export interface ProjectManifestMeta {
  /** Overrides `defaults.projectId` if provided */
  id?: string;
  name: string;
  description: string;
  url?: string;
  launchPath?: string;
  /** Overrides `defaults.categories` (otherwise inferred from `defaults.categories` or `modelOverrides` keys) */
  categories?: CategoryId[];
  /** Overrides `defaults.actions` (otherwise inferred from `defaults.actions` or `actionBindings` keys) */
  actions?: ExperienceActionId[];
  repoPath?: string;
  defaultsPath?: string;
  qaDir?: string;
  surfaces?: string[];
}

/**
 * Builds a strongly typed `SpatialProjectManifest` directly from a repo's single-home
 * `tracker-project.defaults.json` file plus human metadata.
 */
export function manifestFromDefaults(
  defaults: ProjectDefaultsFile,
  meta: ProjectManifestMeta,
): SpatialProjectManifest {
  const id = (meta.id ?? defaults.projectId).trim().toLowerCase();
  const inferredCats = (
    meta.categories ??
    defaults.categories ??
    (Object.keys(defaults.modelOverrides ?? {}) as CategoryId[])
  ).filter(Boolean);
  const categories: CategoryId[] = inferredCats.length > 0 ? Array.from(new Set(inferredCats)) : ["hands"];

  const inferredActions =
    meta.actions ??
    defaults.actions ??
    (defaults.actionBindings ? (Object.keys(defaults.actionBindings) as ExperienceActionId[]) : []);
  const actions: ExperienceActionId[] = Array.from(new Set(inferredActions));

  const recommendedModels: Partial<Record<CategoryId, string>> = {};
  if (defaults.modelOverrides) {
    for (const [k, v] of Object.entries(defaults.modelOverrides)) {
      if (typeof v === "string" && v.trim()) {
        recommendedModels[k as CategoryId] = v.trim();
      }
    }
  }

  let defaultActionShapers: Partial<ActionShapersConfig> | undefined;
  const presetKey = defaults.zoomCurvePreset;
  const zoomPreset =
    presetKey && presetKey in ZOOM_CURVE_PRESETS
      ? ZOOM_CURVE_PRESETS[presetKey as keyof typeof ZOOM_CURVE_PRESETS]
      : undefined;
  if (defaults.actionShapers || zoomPreset) {
    const { zoom: zoomOverride, ...restShapers } = defaults.actionShapers ?? {};
    defaultActionShapers = {
      ...restShapers,
      ...(zoomPreset || zoomOverride
        ? {
            zoom: {
              ...(zoomPreset ?? {}),
              ...(zoomOverride ?? {}),
            } as ActionShapersConfig["zoom"],
          }
        : {}),
    };
  }

  const defaultModelParams: ModelParamsMap | undefined =
    defaults.modelParamOverrides && Object.keys(defaults.modelParamOverrides).length > 0
      ? Object.fromEntries(
          Object.entries(defaults.modelParamOverrides).map(([k, v]) => [k, { ...v }]),
        )
      : undefined;

  const defaultCalibration: Partial<SpatialCalibrationConfig> | undefined =
    defaults.calibrationOverrides || defaultModelParams
      ? {
          ...(defaults.calibrationOverrides ?? {}),
          ...(defaultModelParams ? { modelParams: { ...defaultModelParams } } : {}),
        }
      : undefined;

  const bundledHash = defaults.bundledHash?.trim() || computeProjectDefaultsHash(defaults);

  return {
    id,
    name: meta.name,
    description: meta.description,
    ...(meta.url ? { url: meta.url } : {}),
    ...(meta.launchPath ? { launchPath: meta.launchPath } : {}),
    categories,
    ...(Object.keys(recommendedModels).length > 0 ? { recommendedModels } : {}),
    ...(defaultModelParams ? { defaultModelParams } : {}),
    actions,
    ...(defaults.actionBindings && Object.keys(defaults.actionBindings).length > 0
      ? { defaultActionBindings: { ...defaults.actionBindings } }
      : {}),
    ...(defaults.activeStackId !== undefined ? { defaultStackId: defaults.activeStackId } : {}),
    ...(defaults.interactionConfig ? { defaultInteractionConfig: { ...defaults.interactionConfig } } : {}),
    ...(defaultCalibration ? { defaultCalibration } : {}),
    ...(defaultActionShapers ? { defaultActionShapers } : {}),
    bundledHash,
    ...(meta.repoPath ? { repoPath: meta.repoPath } : {}),
    ...(meta.defaultsPath ? { defaultsPath: meta.defaultsPath } : {}),
    ...(meta.qaDir ? { qaDir: meta.qaDir } : {}),
    ...(meta.surfaces ? { surfaces: [...meta.surfaces] } : {}),
  };
}
