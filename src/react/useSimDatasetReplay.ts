"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { SpatialFrame } from "../protocol";
import { useSpatialTracker, useSpatialTrackerActions } from "./provider";

export interface SimDatasetReplayParams {
  clipId: string;
  mirror: boolean | null;
  loop: boolean;
  autoplay: boolean;
  speed: 0.5 | 1 | 1.5;
  mediaUrl: string;
}

export interface SpatialSimTraceEntry {
  frameSeq: number;
  timestampMs: number;
  playbackTimeSec: number;
  handsCount: number;
  hasPose: boolean;
  gesture: string;
  poseRigFormat: string | null;
  hands: Array<{
    handedness: string;
    pinchDistance: number;
    openness: number;
    palmCenter: { x: number; y: number };
  }>;
}

export interface SpatialSimWindowTap {
  clipId: string;
  running: boolean;
  ended: boolean;
  frameCount: number;
  latestFrame: SpatialFrame | null;
  trace: SpatialSimTraceEntry[];
}

export interface UseSimDatasetReplayResult {
  active: boolean;
  params: SimDatasetReplayParams | null;
  loading: boolean;
  error: string | null;
}

export function parseSimDatasetQuery(
  search: string,
  serviceUrl: string,
): SimDatasetReplayParams | null {
  const sp = new URLSearchParams(search);
  const rawClip = sp.get("simDataset")?.trim();
  if (!rawClip) return null;

  const mirrorRaw = sp.get("mirror");
  const mirror =
    mirrorRaw === "1" || mirrorRaw === "true"
      ? true
      : mirrorRaw === "0" || mirrorRaw === "false"
        ? false
        : null;
  const loopRaw = sp.get("loop");
  const loop = loopRaw === "1" || loopRaw === "true";
  const autoplayRaw = sp.get("autoplay");
  const autoplay = autoplayRaw === null ? true : autoplayRaw !== "0" && autoplayRaw !== "false";
  const speedRaw = Number(sp.get("speed") ?? "1");
  const speed: 0.5 | 1 | 1.5 = speedRaw === 0.5 ? 0.5 : speedRaw === 1.5 ? 1.5 : 1;

  const base = serviceUrl.replace(/\/+$/, "");
  const mediaUrl = `${base}/api/datasets/${encodeURIComponent(rawClip)}/files/playback.mp4`;
  return { clipId: rawClip, mirror, loop, autoplay, speed, mediaUrl };
}

/**
 * Standardized app-side hook for replaying Dataset Vault clips "as if live" via `?simDataset=<clipId>`.
 *
 * Automatically loads `:8770/api/datasets/<clipId>/media/playback.mp4` into the active tracker
 * pipeline and publishes a read-only `window.__spatialSim` trace tap for automated `sim-live` QA runners.
 */
export function useSimDatasetReplay(opts?: { maxTraceFrames?: number }): UseSimDatasetReplayResult {
  const tracker = useSpatialTracker();
  const actions = useSpatialTrackerActions();
  const maxTrace = opts?.maxTraceFrames ?? 6000;

  const params = useMemo(() => {
    if (typeof window === "undefined") return null;
    return parseSimDatasetQuery(window.location.search, tracker.serviceUrl);
  }, [tracker.serviceUrl]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const launchedRef = useRef<string | null>(null);
  const playbackTimeRef = useRef(0);
  playbackTimeRef.current = tracker.playbackTimeSec;

  const tapRef = useRef<SpatialSimWindowTap | null>(null);

  useEffect(() => {
    if (!params || typeof window === "undefined") return;
    const tap: SpatialSimWindowTap = {
      clipId: params.clipId,
      running: tracker.running,
      ended: tracker.videoEnded,
      frameCount: 0,
      latestFrame: null,
      trace: [],
    };
    tapRef.current = tap;
    (window as unknown as { __spatialSim?: SpatialSimWindowTap }).__spatialSim = tap;

    const unsub = tracker.channel.subscribe((frame) => {
      tap.frameCount += 1;
      tap.latestFrame = frame;
      if (tap.trace.length < maxTrace) {
        tap.trace.push({
          frameSeq: frame.frameSeq,
          timestampMs: frame.timestampMs,
          playbackTimeSec: playbackTimeRef.current,
          handsCount: frame.hands.length,
          hasPose: Boolean(frame.pose),
          gesture: frame.controls.gesture,
          poseRigFormat: frame.pose?.rigFormat ?? null,
          hands: frame.hands.map((h) => ({
            handedness: h.handedness,
            pinchDistance: h.pinchDistance,
            openness: h.openness,
            palmCenter: { x: h.palmCenter.x, y: h.palmCenter.y },
          })),
        });
      }
    });

    return () => {
      unsub();
      if ((window as unknown as { __spatialSim?: SpatialSimWindowTap }).__spatialSim === tap) {
        delete (window as unknown as { __spatialSim?: SpatialSimWindowTap }).__spatialSim;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params?.clipId, tracker.channel, maxTrace]);

  useEffect(() => {
    if (tapRef.current) {
      tapRef.current.running = tracker.running;
      tapRef.current.ended = tracker.videoEnded;
    }
  }, [tracker.running, tracker.videoEnded]);

  useEffect(() => {
    if (!params) return;
    if (launchedRef.current === params.mediaUrl) return;
    launchedRef.current = params.mediaUrl;
    let cancelled = false;

    setLoading(true);
    setError(null);
    // Defer to a macrotask so parent <SpatialTrackerProvider>'s `store.mount()` finishes
    // committing first (especially across React 19 <StrictMode> double-mount).
    const timer = setTimeout(() => {
      if (cancelled) return;
      if (params.mirror !== null) {
        actions.updateCalibration({ mirrorX: params.mirror });
      }
      actions.setPlaybackLoop(params.loop);

      void actions
        .loadVideoUrl(params.mediaUrl, `Vault · ${params.clipId}`, {
          loop: params.loop,
          playbackRate: params.speed,
          autoPlay: params.autoplay,
        })
        .then(() => {
          if (!cancelled) setLoading(false);
        })
        .catch((err) => {
          if (!cancelled) {
            setLoading(false);
            setError(err instanceof Error ? err.message : "Failed to load vault clip.");
          }
        });
    }, 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (launchedRef.current === params.mediaUrl) {
        launchedRef.current = null;
      }
    };
  }, [params, actions]);

  return {
    active: Boolean(params),
    params,
    loading,
    error,
  };
}
