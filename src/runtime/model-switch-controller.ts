import type {
  CategoryId,
  CategoryRoutingState,
  CategoryRoutingStatus,
  RouterConfigMap,
  RouterEngineDescriptor,
  RoutingUnavailableKind,
} from "../protocol";
import { getModelRuntimeTag } from "../core/registry";
import { hasCustomBrowserBundle, isBackendEngineId } from "../core/engine-id";

const ROUTER_UNREACHABLE_RE =
  /failed to fetch|load failed|networkerror|err_connection|econnrefused|fetch failed|connection refused|router.*offline|router.*not running|the internet connection appears to be offline/i;

const SETUP_REQUIRED_RE =
  /not installed|missing weights|export|pip install|requires \.venv|download|fetch_models|make setup|make tracker-setup|weights not/i;

export function isRouterUnreachableMessage(rawMsg: string): boolean {
  return ROUTER_UNREACHABLE_RE.test(rawMsg);
}

/**
 * Classifies a backend transport/runtime error so offline/restarting services are
 * clearly surfaced as "Not live" (NOT a bug) instead of raw browser `Failed to fetch`.
 */
export function classifyBackendError(
  rawMsg: string,
  timeoutSec?: number,
): { kind: RoutingUnavailableKind; message: string; remediationHint?: string } {
  if (isRouterUnreachableMessage(rawMsg)) {
    return {
      kind: "router-offline",
      message: "Local Router (:8770) is not running",
      remediationHint: "Run `make` or click Start :8770",
    };
  }
  if (/abort|timed out|timeout/i.test(rawMsg)) {
    return {
      kind: "error",
      message: timeoutSec ? `Timed out after ${timeoutSec}s` : "Model request timed out",
    };
  }
  if (SETUP_REQUIRED_RE.test(rawMsg)) {
    return {
      kind: "setup-required",
      message: rawMsg.slice(0, 120),
      remediationHint: "Run `make setup-all` or open Models",
    };
  }
  return {
    kind: "error",
    message: rawMsg.slice(0, 120),
  };
}

export interface UnavailablePresentation {
  /** True when the state is expected "not live yet" (not a bug); false for genuine errors */
  isNotLive: boolean;
  kind: RoutingUnavailableKind;
  /** Short pill badge text ("Not Live", "Needs Setup", "Waiting", "Error") */
  pillBadge: string;
  /** Human-readable explanation shown in overlay & tooltips */
  headline: string;
  /** Optional concise remediation command/action hint */
  hint: string | null;
}

/**
 * Single source of truth for displaying `unavailable` status across VerifiedModelPill,
 * ModelTransitionOverlay, GymView, and SandboxView — keeping "Not live" visually distinct
 * from actual bugs/errors.
 */
export function getUnavailablePresentation(
  status: CategoryRoutingStatus | undefined,
  opts?: { serviceConnected?: boolean; localSupported?: boolean },
): UnavailablePresentation {
  const rawReason = status?.reason ?? status?.lastError ?? "";
  const isBackend = isBackendEngineId(status?.requestedModelId);
  const kind: RoutingUnavailableKind =
    status?.unavailableKind ??
    (isBackend && (opts?.serviceConnected === false || isRouterUnreachableMessage(rawReason))
      ? "router-offline"
      : SETUP_REQUIRED_RE.test(rawReason)
        ? "setup-required"
        : status?.requestedModelId === "backend:arkit-vmc-body" ||
            status?.requestedModelId?.startsWith("external:")
          ? "awaiting-input"
          : "error");

  if (kind === "router-offline") {
    const canStartHere = opts?.localSupported !== false;
    return {
      isNotLive: true,
      kind,
      pillBadge: "Not Live",
      headline: canStartHere
        ? "Not live — Local Router (:8770) is stopped"
        : "Requires Local Mac Router (:8770)",
      hint: status?.remediationHint ?? (canStartHere ? "Click Start :8770 or run `make`" : "Run `make` locally on your Mac"),
    };
  }
  if (kind === "setup-required") {
    return {
      isNotLive: true,
      kind,
      pillBadge: "Needs Setup",
      headline: rawReason || "Not installed yet on Local Router (:8770)",
      hint: status?.remediationHint ?? "Run `make setup-all` or open Models",
    };
  }
  if (kind === "awaiting-input") {
    return {
      isNotLive: true,
      kind,
      pillBadge: "Waiting",
      headline: rawReason || "Waiting for external camera/device stream",
      hint: status?.remediationHint ?? null,
    };
  }
  return {
    isNotLive: false,
    kind: "error",
    pillBadge: "Error",
    headline: rawReason || "Model error",
    hint: status?.remediationHint ?? null,
  };
}

export interface ModelSwitchFlushHooks {
  flushBackendCache: (categoryId: CategoryId) => void;
  flushSseCategory: (categoryId: CategoryId) => void;
  flushBrowserCategory: (categoryId: CategoryId) => void;
  resetGestureCategory: (categoryId: CategoryId) => void;
}

interface CategorySwitchTrack {
  epoch: number;
  requestedModelId: string;
  framesFromModel: number;
  swappedAtMs: number;
  firstVerifiedAtMs: number | null;
}

/**
 * Enforces the Zero-Trust Model Switching Contract across every zone (Gym, Sandbox, Compare, Consumer):
 * 1. Atomic epoch increment + synchronous flush of backend lane cache, SSE buffer, browser plugin cache,
 *    and category-specific gesture smoother transients.
 * 2. Zero stale frames survive across a swap: immediately reports `state: "switching"` with
 *    `actualModelId: null` and `framesFromModel: 0` until the newly requested model genuinely produces output.
 * 3. Honest state classification (`live`, `warming`, `switching`, `simulated`, `fallback`, `unavailable`).
 */
export class ModelSwitchController {
  private tracks = new Map<CategoryId, CategorySwitchTrack>();

  getEpoch(categoryId: CategoryId): number {
    return this.tracks.get(categoryId)?.epoch ?? 0;
  }

  getFramesFromModel(categoryId: CategoryId): number {
    return this.tracks.get(categoryId)?.framesFromModel ?? 0;
  }

  getLastVerifiedSwapAtMs(categoryId: CategoryId): number | null {
    return this.tracks.get(categoryId)?.firstVerifiedAtMs ?? null;
  }

  /**
   * Removes tracking state when a category is toggled OFF so no phantom
   * `"switching"` status is ever emitted for a disabled category.
   */
  clearCategory(categoryId: CategoryId): void {
    this.tracks.delete(categoryId);
  }

  /**
   * Synchronously performs an atomic model switch on `categoryId`, returning an immediate
   * `switching` status so any UI pill or overlay clears old data on the very next frame.
   */
  switchModel(
    categoryId: CategoryId,
    nextModelId: string,
    nowMs: number,
    hooks: ModelSwitchFlushHooks,
    catalog?: readonly RouterEngineDescriptor[],
  ): CategoryRoutingStatus {
    const prev = this.tracks.get(categoryId);
    const nextEpoch = (prev?.epoch ?? 0) + 1;
    this.tracks.set(categoryId, {
      epoch: nextEpoch,
      requestedModelId: nextModelId,
      framesFromModel: 0,
      swappedAtMs: nowMs,
      firstVerifiedAtMs: null,
    });

    hooks.flushBackendCache(categoryId);
    hooks.flushSseCategory(categoryId);
    hooks.flushBrowserCategory(categoryId);
    hooks.resetGestureCategory(categoryId);

    const desc = catalog?.find((e) => e.id === nextModelId);
    const isOnDemand = desc?.lane === "on-demand";

    return {
      requestedModelId: nextModelId,
      actualModelId: null,
      runtimeTag: getModelRuntimeTag(nextModelId, catalog),
      state: isOnDemand ? "on-demand" : "switching",
      epoch: nextEpoch,
      framesFromModel: 0,
      latencyMs: null,
      reason: isOnDemand ? "Ready — trigger on demand" : "Switching model…",
    };
  }

  /**
   * Reconciles per-category routing truth for a freshly assembled frame.
   * Ensures `framesFromModel` only increments when output genuinely comes from the
   * currently requested model in the current epoch.
   */
  reconcile(params: {
    router: RouterConfigMap;
    activeEngines: Record<string, string | undefined>;
    browserStatus?: Record<string, CategoryRoutingStatus>;
    backendStatus?: Record<string, CategoryRoutingStatus>;
    timingsMs: Record<string, number>;
    nowMs: number;
    allowFallback: boolean;
    simulatedCategories?: ReadonlySet<CategoryId>;
    catalog?: readonly RouterEngineDescriptor[];
    backendOnline: boolean;
    backendAvailableIds?: ReadonlySet<string>;
    /** Modalities sleeping at 0% GPU because an active Spatial Recipe gate has not woken them yet */
    gatedSleepCategories?: ReadonlySet<CategoryId>;
    /** Effective per-model parameters (recognizes standalone custom ONNX bundles with `bundleUrl`) */
    modelParams?: Record<string, Record<string, unknown>> | null;
  }): Record<string, CategoryRoutingStatus> {
    const {
      router,
      activeEngines,
      browserStatus,
      backendStatus,
      timingsMs,
      nowMs,
      allowFallback,
      simulatedCategories,
      catalog,
      backendOnline,
      backendAvailableIds,
      gatedSleepCategories,
      modelParams,
    } = params;

    const out: Record<string, CategoryRoutingStatus> = {};

    for (const [cat, slot] of Object.entries(router)) {
      if (!slot?.enabled) continue;
      const requested = slot.primaryEngineId;
      let track = this.tracks.get(cat);
      if (!track || track.requestedModelId !== requested) {
        track = {
          epoch: (track?.epoch ?? 0) + 1,
          requestedModelId: requested,
          framesFromModel: 0,
          swappedAtMs: nowMs,
          firstVerifiedAtMs: null,
        };
        this.tracks.set(cat, track);
      }

      const actual = activeEngines[cat] ?? null;
      const srcStatus = backendStatus?.[cat] ?? browserStatus?.[cat];
      const runtimeTag = srcStatus?.runtimeTag ?? getModelRuntimeTag(actual ?? requested, catalog);
      const latency =
        (actual && typeof timingsMs[actual] === "number" ? timingsMs[actual] : null) ??
        srcStatus?.latencyMs ??
        null;

      // 1. Procedural synthetic demo clip data is ALWAYS honestly tagged `simulated`
      if (simulatedCategories?.has(cat)) {
        out[cat] = {
          requestedModelId: requested,
          actualModelId: null,
          runtimeTag: "Demo",
          state: "simulated",
          epoch: track.epoch,
          framesFromModel: 0,
          latencyMs: latency,
          signature: "Procedural Demo Clip",
          reason: "Demo clip (switch to Webcam or Real Clip to verify live models)",
        };
        continue;
      }

      // 1b. Gated asleep by Spatial Recipe (0% GPU until its zone/signal/gesture wakes it)
      if (gatedSleepCategories?.has(cat) && !actual) {
        out[cat] = {
          requestedModelId: requested,
          actualModelId: null,
          runtimeTag,
          state: "on-demand",
          epoch: track.epoch,
          framesFromModel: 0,
          latencyMs: null,
          reason: "Sleeping (0% GPU) — waiting for Spatial Recipe gate",
        };
        continue;
      }

      // 2. Explicit warming/unavailable/on-demand/switching reported by browser plugin, pipeline, or backend registry
      if (
        srcStatus &&
        (srcStatus.state === "warming" ||
          srcStatus.state === "unavailable" ||
          srcStatus.state === "on-demand" ||
          srcStatus.state === "switching")
      ) {
        if (srcStatus.state === "unavailable") {
          const isBackendReq =
            isBackendEngineId(requested) && !hasCustomBrowserBundle(requested, modelParams);
          const rawReason = srcStatus.reason ?? srcStatus.lastError ?? "";
          let unavailableKind: RoutingUnavailableKind | undefined = srcStatus.unavailableKind;
          let reason = srcStatus.reason;
          let remediationHint = srcStatus.remediationHint;

          if (!unavailableKind) {
            if (isBackendReq && (!backendOnline || isRouterUnreachableMessage(rawReason))) {
              unavailableKind = "router-offline";
              reason = "Local Router (:8770) is not running";
              remediationHint = "Run `make` or click Start :8770";
            } else if (SETUP_REQUIRED_RE.test(rawReason)) {
              unavailableKind = "setup-required";
              remediationHint = remediationHint ?? "Run `make setup-all` or open Models";
            } else {
              unavailableKind = "error";
            }
          }

          out[cat] = {
            ...srcStatus,
            requestedModelId: requested,
            epoch: track.epoch,
            framesFromModel: 0,
            unavailableKind,
            reason,
            remediationHint,
          };
          continue;
        }

        out[cat] = {
          ...srcStatus,
          requestedModelId: requested,
          epoch: track.epoch,
          framesFromModel: 0,
        };
        continue;
      }

      // 3. Verified live output from the exact requested model (or external push ingest)
      const isExactMatch =
        Boolean(actual) &&
        (actual === requested ||
          requested === "external:ingest" ||
          (requested === "backend:video-depth-anything" && actual === "backend:depth-anything-v2-onnx"));

      if (isExactMatch && actual) {
        track.framesFromModel += 1;
        if (track.framesFromModel === 1) {
          track.firstVerifiedAtMs = nowMs;
        }
        out[cat] = {
          requestedModelId: requested,
          actualModelId: actual,
          runtimeTag,
          state: "live",
          epoch: track.epoch,
          framesFromModel: track.framesFromModel,
          latencyMs: latency,
          signature: srcStatus?.signature ?? null,
          appliedParams: srcStatus?.appliedParams,
          ignoredParams: srcStatus?.ignoredParams,
          detectionsCount: srcStatus?.detectionsCount,
          lastError: srcStatus?.lastError,
        };
        continue;
      }

      // 4. Consumer fallback active (ONLY when allowFallback === true and a different engine produced output)
      if (actual && actual !== requested) {
        const state: CategoryRoutingState = allowFallback ? "fallback" : "unavailable";
        out[cat] = {
          requestedModelId: requested,
          actualModelId: allowFallback ? actual : null,
          runtimeTag: allowFallback ? getModelRuntimeTag(actual, catalog) : runtimeTag,
          state,
          epoch: track.epoch,
          framesFromModel: 0,
          latencyMs: allowFallback ? latency : null,
          reason: allowFallback
            ? `Using ${actual} fallback (${requested} offline)`
            : `Blocked silent fallback to ${actual}`,
        };
        continue;
      }

      // 5. No frame produced yet after swap: determine whether on-demand vs warming vs unavailable
      const isBackendModel =
        isBackendEngineId(requested) && !hasCustomBrowserBundle(requested, modelParams);
      const isKnownAvailable = !isBackendModel
        ? true
        : backendOnline && (!backendAvailableIds || backendAvailableIds.has(requested));
      const desc = catalog?.find((e) => e.id === requested);

      if (!isKnownAvailable) {
        const isAwaitingExternal =
          requested === "backend:arkit-vmc-body" || requested.startsWith("external:");
        const unavailableKind: RoutingUnavailableKind = !backendOnline
          ? "router-offline"
          : isAwaitingExternal
            ? "awaiting-input"
            : "setup-required";
        out[cat] = {
          requestedModelId: requested,
          actualModelId: null,
          runtimeTag,
          state: "unavailable",
          unavailableKind,
          epoch: track.epoch,
          framesFromModel: 0,
          latencyMs: null,
          reason: !backendOnline
            ? "Local Router (:8770) is not running"
            : desc?.statusDetail || "Model weights or plugin not installed on Local Router (:8770)",
          remediationHint: !backendOnline
            ? "Run `make` or click Start :8770"
            : isAwaitingExternal
              ? "Stream VMC/OSC packets to UDP :39539"
              : "Run `make setup-all` or open Models",
        };
      } else if (desc?.lane === "on-demand") {
        out[cat] = {
          requestedModelId: requested,
          actualModelId: null,
          runtimeTag,
          state: "on-demand",
          epoch: track.epoch,
          framesFromModel: 0,
          latencyMs: null,
          reason: "Ready — trigger on demand",
        };
      } else {
        const elapsedSinceSwap = nowMs - track.swappedAtMs;
        out[cat] = {
          requestedModelId: requested,
          actualModelId: null,
          runtimeTag,
          state: elapsedSinceSwap < 300 ? "switching" : "warming",
          epoch: track.epoch,
          framesFromModel: 0,
          latencyMs: null,
          reason: elapsedSinceSwap < 300 ? "Switching model…" : "Waiting for first frame…",
        };
      }
    }

    return out;
  }

  resetAll(): void {
    this.tracks.clear();
  }
}
