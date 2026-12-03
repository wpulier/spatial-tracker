"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type { SpatialStreamChannel } from "../channel";
import {
  DEFAULT_EDGE_LOCK_OPTIONS,
  EdgeLockEngine,
  type EdgeLockOptions,
  type SurfaceColliderSegment,
} from "../processors/edge-lock";
import type { SpatialEdgeLockMode, SpatialEdgeLockState, SpatialSurface, Vec2 } from "../protocol";
import { useOptionalSpatialTracker } from "./provider";

export interface UseEdgeLockOptions extends Partial<EdgeLockOptions> {
  /** Optional explicit channel; defaults to nearest <SpatialTrackerProvider /> channel */
  channel?: SpatialStreamChannel | null;
  /** UI state refresh interval in ms (default 180ms = ~5.5 Hz; refs update every frame at 60 fps) */
  uiRefreshMs?: number;
}

export interface UseEdgeLockResult {
  /** Live 60 fps ref for physics loops & Canvas2D renderers (zero React re-render cost) */
  stateRef: MutableRefObject<SpatialEdgeLockState>;
  /** Live 60 fps ref of stabilized/locked surfaces */
  surfacesRef: MutableRefObject<SpatialSurface[]>;
  /** Live 60 fps ref of active physics collider segments (excludes disabled surfaces) */
  collidersRef: MutableRefObject<SurfaceColliderSegment[]>;
  /** Underlying pure-TS EdgeLockEngine instance */
  engine: EdgeLockEngine;
  /** Low-rate reactive UI snapshot */
  mode: SpatialEdgeLockMode;
  surfaces: SpatialSurface[];
  surfaceCount: number;
  activeColliderCount: number;
  scanFrames: number;
  stability: number;
  homographyTracked: boolean;
  foregroundMaskedCount: number;
  options: EdgeLockOptions;
  /** Controls (referentially stable) */
  lock: () => void;
  unlock: () => void;
  rescan: () => void;
  clear: () => void;
  toggleSurface: (id: string) => void;
  toggleOneWay: (id: string) => void;
  removeSurface: (id: string) => void;
  addManualSurface: (a: Vec2, b: Vec2) => SpatialSurface;
  findNearestSurface: (pt: Vec2, maxDistNorm?: number) => SpatialSurface | null;
  setOptions: (patch: Partial<EdgeLockOptions>) => void;
}

/**
 * Zero-re-render 60 fps Edge Detection + Temporal Edge Lock hook for any Spatial Tracker consumer app.
 *
 * Subscribes directly to `tracker.channel`, runs `EdgeLockEngine` on every frame (foreground exclusion,
 * collinear stitching, depth-discontinuity scoring, temporal hysteresis & homography drift tracking),
 * and exposes both synchronous 60 fps refs (`surfacesRef`, `collidersRef`) and calm UI controls.
 */
export function useEdgeLock(opts?: UseEdgeLockOptions): UseEdgeLockResult {
  const ctxTracker = useOptionalSpatialTracker();
  const channel = opts?.channel ?? ctxTracker?.channel ?? null;
  const uiRefreshMs = opts?.uiRefreshMs ?? 180;

  const engineRef = useRef<EdgeLockEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new EdgeLockEngine(opts);
  }
  const engine = engineRef.current;

  const initialState = engine.getState();
  const stateRef = useRef<SpatialEdgeLockState>(initialState);
  const surfacesRef = useRef<SpatialSurface[]>(initialState.surfaces);
  const collidersRef = useRef<SurfaceColliderSegment[]>(engine.getActiveColliders());

  const [uiState, setUiState] = useState<SpatialEdgeLockState>(initialState);
  const [optionsState, setOptionsState] = useState<EdgeLockOptions>(() => ({
    ...DEFAULT_EDGE_LOCK_OPTIONS,
    ...opts,
  }));

  const syncRefsAndUi = useCallback(
    (next: SpatialEdgeLockState, forceUi: boolean) => {
      stateRef.current = next;
      surfacesRef.current = next.surfaces;
      collidersRef.current = engine.getActiveColliders();
      if (forceUi) {
        setUiState(next);
      }
    },
    [engine],
  );

  useEffect(() => {
    if (!channel) return;
    let lastUiAt = 0;
    const unsub = channel.subscribe((frame) => {
      const next = engine.update(frame);
      stateRef.current = next;
      surfacesRef.current = next.surfaces;
      collidersRef.current = engine.getActiveColliders();
      const now = performance.now();
      if (now - lastUiAt >= uiRefreshMs) {
        lastUiAt = now;
        setUiState(next);
      }
    });
    return unsub;
  }, [channel, engine, uiRefreshMs]);

  const lock = useCallback(() => {
    syncRefsAndUi(engine.lock(), true);
  }, [engine, syncRefsAndUi]);

  const unlock = useCallback(() => {
    syncRefsAndUi(engine.unlock(), true);
  }, [engine, syncRefsAndUi]);

  const rescan = useCallback(() => {
    syncRefsAndUi(engine.rescan(), true);
  }, [engine, syncRefsAndUi]);

  const clear = useCallback(() => {
    syncRefsAndUi(engine.clear(), true);
  }, [engine, syncRefsAndUi]);

  const toggleSurface = useCallback(
    (id: string) => {
      syncRefsAndUi(engine.toggleSurface(id), true);
    },
    [engine, syncRefsAndUi],
  );

  const toggleOneWay = useCallback(
    (id: string) => {
      syncRefsAndUi(engine.toggleOneWay(id), true);
    },
    [engine, syncRefsAndUi],
  );

  const removeSurface = useCallback(
    (id: string) => {
      syncRefsAndUi(engine.removeSurface(id), true);
    },
    [engine, syncRefsAndUi],
  );

  const addManualSurface = useCallback(
    (a: Vec2, b: Vec2) => {
      const added = engine.addManualSurface(a, b);
      syncRefsAndUi(engine.getState(), true);
      return added;
    },
    [engine, syncRefsAndUi],
  );

  const findNearestSurface = useCallback(
    (pt: Vec2, maxDistNorm?: number) => engine.findNearestSurface(pt, maxDistNorm),
    [engine],
  );

  const setOptions = useCallback(
    (patch: Partial<EdgeLockOptions>) => {
      engine.setOptions(patch);
      setOptionsState(engine.getOptions());
      syncRefsAndUi(engine.getState(), true);
    },
    [engine, syncRefsAndUi],
  );

  const activeColliderCount = useMemo(
    () => uiState.surfaces.filter((s) => s.enabled !== false).length,
    [uiState.surfaces],
  );

  return {
    stateRef,
    surfacesRef,
    collidersRef,
    engine,
    mode: uiState.mode,
    surfaces: uiState.surfaces,
    surfaceCount: uiState.surfaces.length,
    activeColliderCount,
    scanFrames: uiState.scanFrames,
    stability: uiState.stability,
    homographyTracked: uiState.homographyTracked,
    foregroundMaskedCount: uiState.foregroundMaskedCount,
    options: optionsState,
    lock,
    unlock,
    rescan,
    clear,
    toggleSurface,
    toggleOneWay,
    removeSurface,
    addManualSurface,
    findNearestSurface,
    setOptions,
  };
}
