import type {
  CategoryRoutingStatus,
  RouterEngineDescriptor,
} from "../protocol";
import { isBackendEngineId } from "../core/engine-id";
import {
  MANIFEST_BACKEND_MODELS,
  MANIFEST_DOWNLOAD_KEYS,
  MANIFEST_LEGACY_ENGINE_ALIASES,
  type BackendModelManifestEntry,
  type BackendWorkerPool,
  type DownloadKeyManifestEntry,
} from "../core/generated-manifest";

export interface ModelDownloadSpec {
  readonly key: string;
  readonly sizeLabel: string;
  readonly rawSize: string;
  readonly downloadable: boolean;
}

export type ModelLoadingPhaseKind =
  | "downloading"
  | "reconnecting"
  | "on-demand-running"
  | "switching"
  | "warming"
  | "compiling";

export interface ModelLoadingPhase {
  readonly kind: ModelLoadingPhaseKind;
  /** Compact status badge for pills & row right-hand slot */
  readonly shortBadge: string;
  /** Human-readable loading description for expanded row metadata line */
  readonly detailLine: string;
  /** Optional concise qualifier shown on stage HUD during long loads */
  readonly stageHint: string | null;
  /** Tabular elapsed seconds ("" when < 500ms) */
  readonly elapsedLabel: string;
}

const BACKEND_MODEL_BY_ID: ReadonlyMap<string, BackendModelManifestEntry> = new Map(
  MANIFEST_BACKEND_MODELS.map((entry) => [entry.id, entry]),
);

const DOWNLOAD_BY_ENGINE_ID: ReadonlyMap<
  string,
  { key: string; entry: DownloadKeyManifestEntry }
> = new Map(
  Object.entries(MANIFEST_DOWNLOAD_KEYS).map(([key, entry]) => [
    entry.engineId,
    { key, entry },
  ]),
);

const CUSTOM_MODEL_PREFIX_RE =
  /^(?:custom(?:-[a-z0-9]+)?|backend:custom(?:-[a-z0-9]+)?|external):/i;

const GENERIC_REASON_RE =
  /^(?:switching model|waiting for first frame|loading|warming)\.{0,3}$/i;

/**
 * Recognizes local custom-trained ONNX models (`custom-detector:*`, `custom-fewshot:*`,
 * `custom-temporal:*`, `backend:custom-*`, `external:*`) so they are never misclassified
 * as missing downloadable Hub weights.
 */
export function isCustomModelId(modelId: string | undefined | null): boolean {
  if (!modelId) return false;
  return CUSTOM_MODEL_PREFIX_RE.test(modelId.trim());
}

/**
 * Resolves a manifest backend model entry (following legacy engine aliases).
 * Always returns `null` for browser models and local custom-trained models.
 */
export function findManifestBackendModel(
  modelId: string | undefined | null,
): BackendModelManifestEntry | null {
  if (!modelId || isCustomModelId(modelId)) return null;
  const resolved = MANIFEST_LEGACY_ENGINE_ALIASES[modelId] ?? modelId;
  return BACKEND_MODEL_BY_ID.get(resolved) ?? null;
}

function extractCompactSizeLabel(rawSize: string): string {
  const m = rawSize.match(/~?\d+(?:\.\d+)?\s*(?:KB|MB|GB)/i);
  if (m) return m[0].replace(/\s+/g, " ");
  const trimmed = rawSize.trim();
  return trimmed.length > 18 ? `${trimmed.slice(0, 17)}…` : trimmed;
}

/**
 * Resolves the Hub weight download key & human size label for a model.
 * Looks up `MANIFEST_BACKEND_MODELS` first and skips all `custom-*:` / browser models.
 */
export function findDownloadSpecForModel(
  modelId: string | undefined | null,
): ModelDownloadSpec | null {
  if (!modelId || isCustomModelId(modelId) || !isBackendEngineId(modelId)) {
    return null;
  }
  const manifestEntry = findManifestBackendModel(modelId);
  if (manifestEntry?.downloadKey) {
    const dl = MANIFEST_DOWNLOAD_KEYS[manifestEntry.downloadKey];
    if (dl) {
      return {
        key: manifestEntry.downloadKey,
        sizeLabel: extractCompactSizeLabel(dl.size),
        rawSize: dl.size,
        downloadable: dl.downloadable,
      };
    }
  }
  const resolved = MANIFEST_LEGACY_ENGINE_ALIASES[modelId] ?? modelId;
  const fallback = DOWNLOAD_BY_ENGINE_ID.get(resolved);
  if (!fallback) return null;
  return {
    key: fallback.key,
    sizeLabel: extractCompactSizeLabel(fallback.entry.size),
    rawSize: fallback.entry.size,
    downloadable: fallback.entry.downloadable,
  };
}

/**
 * Returns true when a category is intentionally sleeping at 0% GPU because
 * a Spatial Recipe conditional gate hasn't woken it yet.
 */
export function isGatedSleepStatus(
  status: CategoryRoutingStatus | undefined,
): boolean {
  if (!status || status.state !== "on-demand") return false;
  return /sleeping|recipe gate|0%\s*gpu/i.test(status.reason ?? "");
}

export function formatElapsedSec(elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 500) return "";
  return `${(elapsedMs / 1000).toFixed(1)}s`;
}

function resolveHeavyRuntimeName(
  manifestEntry: BackendModelManifestEntry | null,
  descriptor?: RouterEngineDescriptor,
  runtimeTag?: string,
): string {
  const rt = (
    manifestEntry?.runtime ||
    descriptor?.runtime ||
    runtimeTag ||
    ""
  ).toLowerCase();
  if (rt.includes("coreml")) return "CoreML";
  if (rt.includes("mlx")) return "MLX";
  if (rt.includes("mps") || rt.includes("torch") || rt.includes("pytorch")) {
    return "PyTorch MPS";
  }
  if (rt.includes("onnx")) return "ONNX";
  return runtimeTag || "heavy worker";
}

function cleanPluginReason(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (trimmed.length <= 54) return trimmed;
  return `${trimmed.slice(0, 53)}…`;
}

export interface ModelLoadingPhaseInput {
  modelId: string;
  status?: CategoryRoutingStatus;
  descriptor?: RouterEngineDescriptor;
  elapsedMs?: number;
  isDownloading?: boolean;
  downloadSizeLabel?: string | null;
  isReconnecting?: boolean;
  actionVerb?: string;
}

/**
 * Single source of truth for model loading / warming / downloading phase copy
 * across Sandbox Category Stacker, ModelTransitionOverlay, VerifiedModelPill,
 * Gym Stack pills, and Compare A/B/C cards.
 */
export function getModelLoadingPhase(
  input: ModelLoadingPhaseInput,
): ModelLoadingPhase {
  const elapsedMs = Math.max(0, input.elapsedMs ?? 0);
  const elapsedLabel = formatElapsedSec(elapsedMs);

  // 1. Explicit inline weight download running on :8770
  if (input.isDownloading) {
    const sizeBit = input.downloadSizeLabel ? ` ${input.downloadSizeLabel}` : "";
    return {
      kind: "downloading",
      shortBadge: "Downloading…",
      detailLine: `Downloading${sizeBit} weights…`,
      stageHint: "Downloading weights",
      elapsedLabel,
    };
  }

  // 2. Local Hub (:8770) momentarily reconnecting mid-stream
  if (input.isReconnecting) {
    return {
      kind: "reconnecting",
      shortBadge: "Reconnecting…",
      detailLine: "Reconnecting to Local Hub (:8770)…",
      stageHint: null,
      elapsedLabel,
    };
  }

  // 3. Explicit on-demand trigger (Grounding / Scene3D / VLM)
  if (input.actionVerb) {
    return {
      kind: "on-demand-running",
      shortBadge: `${input.actionVerb}…`,
      detailLine: `${input.actionVerb} active frame…`,
      stageHint: elapsedMs >= 2500 ? "First-run inference" : null,
      elapsedLabel,
    };
  }

  const rawReason = (input.status?.reason ?? "").trim();
  const hasDescriptiveReason =
    rawReason.length > 0 && !GENERIC_REASON_RE.test(rawReason);

  // 4. Applying updated parameters (e.g. Serving Tune or YOLOE prompts)
  if (hasDescriptiveReason && /applying|updated settings|prompt/i.test(rawReason)) {
    return {
      kind: "warming",
      shortBadge: "Updating…",
      detailLine: cleanPluginReason(rawReason),
      stageHint: null,
      elapsedLabel,
    };
  }

  // 5. Explicit download / fetch reported by browser plugin or worker
  if (hasDescriptiveReason && /download|fetch/i.test(rawReason)) {
    return {
      kind: "downloading",
      shortBadge: "Downloading…",
      detailLine: cleanPluginReason(rawReason),
      stageHint: "Downloading weights",
      elapsedLabel,
    };
  }

  // 6. Local custom-trained models (Gear 1 / 2 / 3)
  if (isCustomModelId(input.modelId)) {
    if (elapsedMs < 350) {
      return {
        kind: "switching",
        shortBadge: "Switching…",
        detailLine: "Starting custom model…",
        stageHint: null,
        elapsedLabel,
      };
    }
    return {
      kind: "warming",
      shortBadge: "Warming…",
      detailLine:
        elapsedMs >= 2500
          ? "Warming custom ONNX session…"
          : "Loading custom model…",
      stageHint: null,
      elapsedLabel,
    };
  }

  const manifestEntry = findManifestBackendModel(input.modelId);
  const runtimeTag =
    input.status?.runtimeTag ||
    input.descriptor?.runtimeTag ||
    manifestEntry?.runtimeTag ||
    "";

  // 7. Backend Hub models classified cleanly by exact BackendWorkerPool
  if (isBackendEngineId(input.modelId)) {
    const pool: BackendWorkerPool | null = manifestEntry?.workerPool ?? null;

    if (pool === "ane") {
      const isCoreMlAne = (manifestEntry?.runtime || "").toLowerCase().includes("coreml");
      if (isCoreMlAne && elapsedMs >= 2500) {
        return {
          kind: "compiling",
          shortBadge: "Compiling…",
          detailLine: "First-run CoreML compile · cached after load",
          stageHint: "First-run compile",
          elapsedLabel,
        };
      }
      return {
        kind: elapsedMs < 350 ? "switching" : "warming",
        shortBadge: elapsedMs < 350 ? "Switching…" : "Warming…",
        detailLine:
          elapsedMs < 350
            ? isCoreMlAne
              ? "Warming CoreML ANE…"
              : "Warming ANE…"
            : elapsedMs >= 3500
              ? "Initializing Apple Vision…"
              : "Waiting for ANE frame…",
        stageHint: null,
        elapsedLabel,
      };
    }

    if (pool === "inproc-fast") {
      const isOpenCv = (manifestEntry?.runtime || "").toLowerCase().includes("opencv");
      return {
        kind: elapsedMs < 350 ? "switching" : "warming",
        shortBadge: elapsedMs < 350 ? "Switching…" : "Warming…",
        detailLine:
          elapsedMs < 350
            ? isOpenCv
              ? "Starting OpenCV…"
              : "Starting fast tracker…"
            : "Waiting for first frame…",
        stageHint: null,
        elapsedLabel,
      };
    }

    if (pool === "worker-onnx") {
      return {
        kind: elapsedMs < 350 ? "switching" : "warming",
        shortBadge: elapsedMs < 350 ? "Switching…" : "Warming…",
        detailLine:
          elapsedMs < 400
            ? "Starting ONNX worker…"
            : elapsedMs < 2500
              ? "Warming ONNX session…"
              : "Initializing ONNX runtime…",
        stageHint: elapsedMs >= 2500 ? "Warming ONNX" : null,
        elapsedLabel,
      };
    }

    if (pool === "worker-heavy") {
      const rtName = resolveHeavyRuntimeName(
        manifestEntry,
        input.descriptor,
        runtimeTag,
      );
      if (elapsedMs >= 2500) {
        return {
          kind: "compiling",
          shortBadge: "Compiling…",
          detailLine: "First-run compile · cached after load",
          stageHint: "First-run compile",
          elapsedLabel,
        };
      }
      return {
        kind: elapsedMs < 350 ? "switching" : "warming",
        shortBadge: elapsedMs < 350 ? "Switching…" : "Warming…",
        detailLine:
          elapsedMs < 400
            ? "Starting worker…"
            : `Loading into ${rtName}…`,
        stageHint: null,
        elapsedLabel,
      };
    }

    // Unlisted/dynamic backend engine fallback
    return {
      kind: elapsedMs < 350 ? "switching" : "warming",
      shortBadge: elapsedMs < 350 ? "Switching…" : "Warming…",
      detailLine: hasDescriptiveReason
        ? cleanPluginReason(rawReason)
        : elapsedMs >= 2500
          ? "First-run compile · cached after load"
          : "Warming Hub worker…",
      stageHint: elapsedMs >= 2500 ? "Warming worker" : null,
      elapsedLabel,
    };
  }

  // 8. Browser models (MediaPipe WASM / WebGPU / ONNX Web)
  const isWebGpu = /webgpu|gpu/i.test(runtimeTag);
  if (hasDescriptiveReason) {
    return {
      kind: elapsedMs >= 2500 ? "compiling" : "warming",
      shortBadge: elapsedMs >= 2500 ? "Compiling…" : "Loading…",
      detailLine: cleanPluginReason(rawReason),
      stageHint:
        elapsedMs >= 2500
          ? isWebGpu
            ? "Compiling WebGPU"
            : "Initializing browser model"
          : null,
      elapsedLabel,
    };
  }

  if (elapsedMs >= 2500) {
    return {
      kind: "compiling",
      shortBadge: "Compiling…",
      detailLine: isWebGpu
        ? "Compiling WebGPU shaders · cached after load"
        : "Downloading / initializing browser model…",
      stageHint: isWebGpu ? "Compiling WebGPU" : "Initializing model",
      elapsedLabel,
    };
  }

  return {
    kind: elapsedMs < 350 ? "switching" : "warming",
    shortBadge: elapsedMs < 350 ? "Switching…" : "Loading…",
    detailLine:
      elapsedMs < 400
        ? "Loading browser model…"
        : isWebGpu
          ? "Warming WebGPU runtime…"
          : "Initializing browser runtime…",
    stageHint: null,
    elapsedLabel,
  };
}
