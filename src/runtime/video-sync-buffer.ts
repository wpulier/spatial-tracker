/**
 * Opt-in Video Frame Sync Ring Buffer (`VideoFrameSyncBuffer`) + Kinematic Forward Prediction.
 *
 * Domain-agnostic, zero-React, strictly opt-in: never allocates VideoFrame/ImageBitmap handles
 * unless a visual stage explicitly instantiates and calls `push()`.
 *
 * Two explicit sync policies:
 * - `"frame-locked"` (for AR mirrors, body-swap, relighting): pairs inference from source frame `N`
 *   with buffered video frame `N`, anchored by an explicit `anchorPolicy` and bounded by `maxDelayMs`.
 *   Explicitly degrades to `"lowest-latency"` with `degradedReason: "mjpeg-unindexed"` when the source
 *   carries no frame IDs (e.g., `/api/video.mjpeg` for Blackmagic or native ANE).
 * - `"lowest-latency"` (for responsive motor apps): always presents the newest video surface and
 *   exposes `predictKinematicPosition()` using exact `(now - captureTsMs)` latency deltas.
 */
import type { CategoryId, SpatialFrameTiming, Vec2 } from "../protocol";

export type VideoSyncMode = "frame-locked" | "lowest-latency";

export type VideoSyncAnchorPolicy =
  | { kind: "modality"; modality: CategoryId }
  | { kind: "min-modalities"; modalities: readonly CategoryId[] };

export type VideoSyncSurface =
  | VideoFrame
  | ImageBitmap
  | HTMLCanvasElement
  | HTMLVideoElement
  | HTMLImageElement;

export interface BufferedVideoFrame {
  sourceFrameId: number;
  captureTsMs: number;
  width: number;
  height: number;
  surface: VideoSyncSurface;
  /** True when the ring buffer owns this handle and must call `.close()` on eviction/dispose */
  owned: boolean;
}

export interface SyncedVideoResult {
  surface: VideoSyncSurface;
  sourceFrameId: number;
  captureTsMs: number;
  width: number;
  height: number;
  skewFrames: number;
  effectiveMode: VideoSyncMode;
  degradedReason?: "mjpeg-unindexed" | "max-delay-clamped" | "buffer-miss";
}

export interface VideoFrameSyncBufferOptions {
  /** Maximum buffered frames in the ring (default 8; clamped to 2..32) */
  maxFrames?: number;
  /** Default sync mode (default `"frame-locked"`) */
  mode?: VideoSyncMode;
  /** Maximum tolerable video display delay before clamping to a newer frame (default 120ms) */
  maxDelayMs?: number;
  /** Default modality anchor policy when async lanes report different sourceFrameIds */
  anchorPolicy?: VideoSyncAnchorPolicy;
  /** Optional custom surface cloner (for deterministic tests or WebCodecs VideoFrame capture) */
  captureSurface?: (
    source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
    width: number,
    height: number,
  ) => { surface: VideoSyncSurface; owned: boolean } | null;
}

function closeSurfaceIfOwned(entry: BufferedVideoFrame): void {
  if (!entry.owned) return;
  const s = entry.surface as { close?: () => void };
  if (typeof s.close === "function") {
    try {
      s.close();
    } catch {
      // ignore already-closed handle
    }
  }
}

function resolveSourceDims(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
): { width: number; height: number } {
  if (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) {
    return { width: source.naturalWidth || source.width, height: source.naturalHeight || source.height };
  }
  return { width: (source as HTMLCanvasElement).width, height: (source as HTMLCanvasElement).height };
}

function defaultCaptureSurface(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  width: number,
  height: number,
): { surface: VideoSyncSurface; owned: boolean } | null {
  if (width <= 0 || height <= 0) return null;
  if (typeof VideoFrame !== "undefined") {
    try {
      const vf = new VideoFrame(source as CanvasImageSource);
      return { surface: vf, owned: true };
    } catch {
      // fall back to canvas snapshot
    }
  }
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    const ctx = c.getContext("2d");
    if (ctx) {
      try {
        ctx.drawImage(source as CanvasImageSource, 0, 0, width, height);
        return { surface: c, owned: false };
      } catch {
        return null;
      }
    }
  }
  return { surface: source, owned: false };
}

/**
 * Resolves the target `sourceFrameId` from per-modality timing provenance using `anchorPolicy`.
 */
export function resolveAnchorSourceFrameId(
  timing: SpatialFrameTiming | null | undefined,
  anchorPolicy?: VideoSyncAnchorPolicy,
): number | null {
  if (!timing) return null;
  const modFrames = timing.modalityFrames;
  if (!modFrames || !anchorPolicy) {
    return timing.sourceFrameId;
  }
  if (anchorPolicy.kind === "modality") {
    return modFrames[anchorPolicy.modality]?.sourceFrameId ?? timing.sourceFrameId;
  }
  let minId: number | null = null;
  for (const mod of anchorPolicy.modalities) {
    const id = modFrames[mod]?.sourceFrameId;
    if (typeof id === "number") {
      minId = minId === null ? id : Math.min(minId, id);
    }
  }
  return minId ?? timing.sourceFrameId;
}

export class VideoFrameSyncBuffer {
  private readonly maxFrames: number;
  private mode: VideoSyncMode;
  private readonly maxDelayMs: number;
  private anchorPolicy?: VideoSyncAnchorPolicy;
  private readonly captureSurfaceFn: NonNullable<VideoFrameSyncBufferOptions["captureSurface"]>;
  private entries: BufferedVideoFrame[] = [];
  private disposed = false;

  constructor(opts: VideoFrameSyncBufferOptions = {}) {
    this.maxFrames = Math.max(2, Math.min(32, Math.round(opts.maxFrames ?? 8)));
    this.mode = opts.mode ?? "frame-locked";
    this.maxDelayMs = Math.max(16, opts.maxDelayMs ?? 120);
    this.anchorPolicy = opts.anchorPolicy;
    this.captureSurfaceFn = opts.captureSurface ?? defaultCaptureSurface;
  }

  getMode(): VideoSyncMode {
    return this.mode;
  }

  setMode(mode: VideoSyncMode): void {
    this.mode = mode;
  }

  setAnchorPolicy(policy: VideoSyncAnchorPolicy | undefined): void {
    this.anchorPolicy = policy;
  }

  size(): number {
    return this.entries.length;
  }

  /**
   * Captures a snapshot of `sourceEl` keyed by monotonic `sourceFrameId`.
   * Evicts the oldest entry beyond `maxFrames`, calling `.close()` on owned handles.
   */
  push(
    sourceEl: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
    sourceFrameId: number,
    captureTsMs: number,
  ): boolean {
    if (this.disposed) return false;
    const latest = this.entries[this.entries.length - 1];
    if (latest && latest.sourceFrameId === sourceFrameId) {
      return false;
    }
    const { width, height } = resolveSourceDims(sourceEl);
    if (width <= 0 || height <= 0) return false;

    const captured = this.captureSurfaceFn(sourceEl, width, height);
    if (!captured) return false;

    this.pushSurface({
      sourceFrameId,
      captureTsMs,
      width,
      height,
      surface: captured.surface,
      owned: captured.owned,
    });
    return true;
  }

  /** Directly inserts a pre-captured surface entry (useful for zero-copy pipelines and unit tests). */
  pushSurface(entry: BufferedVideoFrame): void {
    if (this.disposed) {
      closeSurfaceIfOwned(entry);
      return;
    }
    this.entries.push(entry);
    while (this.entries.length > this.maxFrames) {
      const evicted = this.entries.shift();
      if (evicted) closeSurfaceIfOwned(evicted);
    }
  }

  /**
   * Resolves the video surface matching `timing` under the requested sync mode:
   * - `"lowest-latency"`: always returns the newest buffered frame.
   * - `"frame-locked"`: matches `resolveAnchorSourceFrameId(timing, anchorPolicy)`, clamping delay
   *   to `maxDelayMs` and explicitly degrading to `"lowest-latency"` on unindexed MJPEG sources.
   */
  resolve(
    timing: SpatialFrameTiming | null | undefined,
    opts?: {
      mode?: VideoSyncMode;
      anchorPolicy?: VideoSyncAnchorPolicy;
      nowMs?: number;
    },
  ): SyncedVideoResult | null {
    if (this.entries.length === 0) return null;
    const newest = this.entries[this.entries.length - 1];
    const requestedMode = opts?.mode ?? this.mode;

    if (requestedMode === "lowest-latency") {
      return {
        surface: newest.surface,
        sourceFrameId: newest.sourceFrameId,
        captureTsMs: newest.captureTsMs,
        width: newest.width,
        height: newest.height,
        skewFrames: 0,
        effectiveMode: "lowest-latency",
      };
    }

    if (timing && timing.videoFrameIndexed === false) {
      return {
        surface: newest.surface,
        sourceFrameId: newest.sourceFrameId,
        captureTsMs: newest.captureTsMs,
        width: newest.width,
        height: newest.height,
        skewFrames: 0,
        effectiveMode: "lowest-latency",
        degradedReason: "mjpeg-unindexed",
      };
    }

    const targetId = resolveAnchorSourceFrameId(timing, opts?.anchorPolicy ?? this.anchorPolicy);
    if (targetId === null) {
      return {
        surface: newest.surface,
        sourceFrameId: newest.sourceFrameId,
        captureTsMs: newest.captureTsMs,
        width: newest.width,
        height: newest.height,
        skewFrames: 0,
        effectiveMode: "lowest-latency",
        degradedReason: "buffer-miss",
      };
    }

    const nowMs = opts?.nowMs ?? newest.captureTsMs;
    const minAllowedTs = nowMs - this.maxDelayMs;

    // Exact match or nearest frame <= targetId
    let best: BufferedVideoFrame | null = null;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (e.sourceFrameId <= targetId) {
        best = e;
        break;
      }
    }

    if (!best) {
      const oldest = this.entries[0];
      return {
        surface: oldest.surface,
        sourceFrameId: oldest.sourceFrameId,
        captureTsMs: oldest.captureTsMs,
        width: oldest.width,
        height: oldest.height,
        skewFrames: Math.max(0, oldest.sourceFrameId - targetId),
        effectiveMode: "frame-locked",
        degradedReason: "buffer-miss",
      };
    }

    // Clamp delay if the anchor lane is lagging beyond maxDelayMs
    if (best.captureTsMs < minAllowedTs) {
      const clamped =
        this.entries.find((e) => e.captureTsMs >= minAllowedTs) ?? newest;
      return {
        surface: clamped.surface,
        sourceFrameId: clamped.sourceFrameId,
        captureTsMs: clamped.captureTsMs,
        width: clamped.width,
        height: clamped.height,
        skewFrames: Math.max(0, clamped.sourceFrameId - targetId),
        effectiveMode: "frame-locked",
        degradedReason: "max-delay-clamped",
      };
    }

    return {
      surface: best.surface,
      sourceFrameId: best.sourceFrameId,
      captureTsMs: best.captureTsMs,
      width: best.width,
      height: best.height,
      skewFrames: Math.max(0, targetId - best.sourceFrameId),
      effectiveMode: "frame-locked",
    };
  }

  clear(): void {
    for (const entry of this.entries) {
      closeSurfaceIfOwned(entry);
    }
    this.entries = [];
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }
}

/**
 * Pure kinematic forward prediction for `"lowest-latency"` responsive motor consumers.
 * Advances a 2D point by `vel * min(latencyMs, maxHorizonMs)` (with clamped bounds).
 */
export function predictKinematicPosition(
  pos: Vec2,
  velPerSec: Vec2,
  latencyMs: number,
  maxHorizonMs = 45,
): Vec2 {
  if (!Number.isFinite(latencyMs) || latencyMs <= 0) {
    return { x: pos.x, y: pos.y };
  }
  const dtSec = Math.min(Math.max(0, latencyMs), Math.max(0, maxHorizonMs)) / 1000;
  const vx = Number.isFinite(velPerSec.x) ? velPerSec.x : 0;
  const vy = Number.isFinite(velPerSec.y) ? velPerSec.y : 0;
  return {
    x: pos.x + vx * dtSec,
    y: pos.y + vy * dtSec,
  };
}
