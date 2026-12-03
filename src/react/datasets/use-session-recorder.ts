"use client";

/**
 * Record a live tracker session from inside any app that consumes the tracker.
 *
 * Wraps DualSessionRecorder: one call to `start()`, one to `stop()`, and the clip lands in the
 * hub's vault as `untagged/<id>/` with the original video, overlay video, live trace and
 * session metadata kept as separate files. The app supplies its own metadata (project, script
 * clip id, defaults snapshot) through `buildMeta`, which is read when recording starts.
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { SpatialStreamChannel } from "../../channel";
import type { SpatialOverlayCaptureRefs } from "../SpatialOverlayCanvas";
import { DualSessionRecorder, requestScreenCapture, type DualSessionRecorderOptions } from "./dual-session-recorder";
import { uploadRecordedSession } from "./upload-recorded-session";

export interface UseSessionRecorderOptions {
  channel: SpatialStreamChannel;
  /** Hub base URL, e.g. tracker.serviceUrl (http://127.0.0.1:8770). */
  serviceUrl: string;
  /** The camera element the tracker shows (tracker.previewSource). */
  previewSource: HTMLVideoElement | HTMLCanvasElement | null;
  /** Whether the live session mirrors the camera (tracker.config.calibration.mirrorX). */
  mirrorX: boolean;
  /** Optional: refs from <SpatialOverlayCanvas captureRefs={...}/> so the overlay video is recorded too. */
  overlayCaptureRefs?: MutableRefObject<SpatialOverlayCaptureRefs | null>;
  stageCanvasRef?: MutableRefObject<HTMLCanvasElement | null>;
  buildMeta: () => DualSessionRecorderOptions["meta"];
  /**
   * Also record the screen the person sees (asks the browser once per recording; they pick this tab).
   * Lets anyone check "it wasn't working" against what was actually on screen. Default off.
   */
  captureScreen?: boolean;
}

export interface SessionRecorderState {
  recording: boolean;
  saving: boolean;
  elapsedMs: number;
  traceFrames: number;
  flagCount: number;
  /** Set after a successful upload: the vault id the clip was filed under. */
  savedDatasetId: string | null;
  error: string | null;
  start: () => void | Promise<void>;
  stop: () => Promise<void>;
  flag: (note?: string) => void;
}

export function useSessionRecorder(options: UseSessionRecorderOptions): SessionRecorderState {
  const optsRef = useRef(options);
  optsRef.current = options;
  const recorderRef = useRef<DualSessionRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [traceFrames, setTraceFrames] = useState(0);
  const [flagCount, setFlagCount] = useState(0);
  const [savedDatasetId, setSavedDatasetId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () => () => {
      recorderRef.current?.dispose();
      recorderRef.current = null;
    },
    [],
  );

  const start = useCallback(async () => {
    if (recorderRef.current?.isRecording) return;
    setError(null);
    setSavedDatasetId(null);
    const o = optsRef.current;
    // Asked first, inside the Record click (the browser needs the gesture).
    const screenStream = o.captureScreen ? await requestScreenCapture() : null;
    const rec = new DualSessionRecorder({
      screenStream,
      channel: o.channel,
      getOverlayRefs: () => optsRef.current.overlayCaptureRefs?.current ?? null,
      getPreviewSource: () => optsRef.current.previewSource,
      getStageCanvas: () => optsRef.current.stageCanvasRef?.current ?? null,
      getMirrorX: () => optsRef.current.mirrorX,
      meta: o.buildMeta(),
      onTick: (ms, frames, flags) => {
        setElapsedMs(ms);
        setTraceFrames(frames);
        setFlagCount(flags);
      },
    });
    try {
      rec.start();
      recorderRef.current = rec;
      setElapsedMs(0);
      setTraceFrames(0);
      setFlagCount(0);
      setRecording(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start recording");
    }
  }, []);

  const stop = useCallback(async () => {
    const rec = recorderRef.current;
    if (!rec) return;
    setRecording(false);
    setSaving(true);
    try {
      const result = await rec.stop();
      recorderRef.current = null;
      const up = await uploadRecordedSession(optsRef.current.serviceUrl, result);
      if (!up.ok || !up.datasetId) throw new Error(up.error || "Upload failed");
      setSavedDatasetId(up.datasetId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the recording");
    } finally {
      setSaving(false);
    }
  }, []);

  const flag = useCallback((note = "Flagged during live test") => {
    const rec = recorderRef.current;
    if (rec?.isRecording) rec.flagMoment(note);
  }, []);

  return { recording, saving, elapsedMs, traceFrames, flagCount, savedDatasetId, error, start, stop, flag };
}
