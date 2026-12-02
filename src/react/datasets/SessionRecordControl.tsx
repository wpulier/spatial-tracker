"use client";

import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { Check, Circle, Flag, FolderOpen, Loader2, Square } from "lucide-react";
import { useSpatialTracker } from "../provider";
import type { SpatialOverlayCaptureRefs } from "../SpatialOverlayCanvas";
import { DualSessionRecorder } from "./dual-session-recorder";
import { uploadRecordedSession } from "./upload-recorded-session";

export interface SessionRecordControlProps {
  origin: "gym-capture" | "sandbox-capture";
  scenarioId?: string | null;
  schemaId?: string;
  overlayCaptureRefs: MutableRefObject<SpatialOverlayCaptureRefs | null>;
  stageCanvasRef?: MutableRefObject<HTMLCanvasElement | null>;
  onOpenDataset?: (datasetId: string) => void;
}

function fmtElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Compact 1-click Dual-Stream Recorder (`Raw Original` + `Vision Overlay` + `Live Trace`)
 * mounted inside both Gym (`ValidationHeroStage`) and Sandbox (`SandboxView`).
 */
export function SessionRecordControl({
  origin,
  scenarioId = null,
  schemaId = "hand-4state-v1",
  overlayCaptureRefs,
  stageCanvasRef,
  onOpenDataset,
}: SessionRecordControlProps) {
  const tracker = useSpatialTracker();
  const recorderRef = useRef<DualSessionRecorder | null>(null);
  const mirrorRef = useRef(tracker.config.calibration.mirrorX);
  const previewRef = useRef(tracker.previewSource);

  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [traceCount, setTraceCount] = useState(0);
  const [flagCount, setFlagCount] = useState(0);
  const [flagFlash, setFlagFlash] = useState(false);
  const [savedToast, setSavedToast] = useState<{ id: string; frames: number } | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    mirrorRef.current = tracker.config.calibration.mirrorX;
    previewRef.current = tracker.previewSource;
  }, [tracker.config.calibration.mirrorX, tracker.previewSource]);

  // Dispose safely on unmount
  useEffect(() => {
    return () => {
      recorderRef.current?.dispose();
      recorderRef.current = null;
    };
  }, []);

  // Global `F` hotkey to flag a glitch moment while recording
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      if (e.key.toLowerCase() === "f" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        handleFlag();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [recording]);

  const handleFlag = () => {
    const rec = recorderRef.current;
    if (!rec || !rec.isRecording) return;
    rec.flagMoment("Flagged during live test");
    setFlagFlash(true);
    window.setTimeout(() => setFlagFlash(false), 600);
  };

  const handleStart = () => {
    setErrMsg(null);
    setSavedToast(null);
    const activeModels: Record<string, string> = {};
    for (const [cat, slot] of Object.entries(tracker.config.router)) {
      if (slot?.enabled && slot.primaryEngineId) {
        activeModels[cat] = slot.primaryEngineId;
      }
    }
    const labelBase = scenarioId ? `${origin === "gym-capture" ? "gym" : "sandbox"}-${scenarioId}` : origin;
    const rec = new DualSessionRecorder({
      channel: tracker.channel,
      getOverlayRefs: () => overlayCaptureRefs.current,
      getPreviewSource: () => previewRef.current,
      getStageCanvas: () => stageCanvasRef?.current ?? null,
      getMirrorX: () => mirrorRef.current,
      meta: {
        title: `${labelBase} (${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`,
        origin,
        schemaId,
        scenarioId,
        activeModels,
        calibration: {
          kinematicFilter: tracker.config.calibration.kinematicFilter,
          pinchThreshold: tracker.config.calibration.pinchThreshold,
          mirrorX: tracker.config.calibration.mirrorX,
          operatorLockMode: tracker.config.calibration.operatorLockMode,
        },
        tags: [origin === "gym-capture" ? "gym" : "sandbox", ...(scenarioId ? [scenarioId] : [])],
      },
      onTick: (ms, frames, flags) => {
        setElapsedMs(ms);
        setTraceCount(frames);
        setFlagCount(flags);
      },
    });
    try {
      rec.start();
      recorderRef.current = rec;
      setElapsedMs(0);
      setTraceCount(0);
      setFlagCount(0);
      setRecording(true);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Could not start dual recording");
    }
  };

  const handleStop = async () => {
    const rec = recorderRef.current;
    if (!rec) return;
    setRecording(false);
    setSaving(true);
    try {
      const result = await rec.stop();
      recorderRef.current = null;

      const uploaded = await uploadRecordedSession(tracker.serviceUrl, result);
      if (!uploaded.ok || !uploaded.datasetId) {
        throw new Error(uploaded.error || "Hub :8770 upload failed");
      }
      setSavedToast({ id: uploaded.datasetId, frames: result.frameCount });
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Failed to save dual capture");
    } finally {
      setSaving(false);
    }
  };

  if (saving) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-2.5 py-1 text-[10.5px] font-medium text-sky-200">
        <Loader2 size={11} className="animate-spin" />
        Saving Raw + Overlay…
      </span>
    );
  }

  if (recording) {
    return (
      <div className="inline-flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => void handleStop()}
          title="Stop recording and save Raw + Overlay + Live Trace to Untagged Datasets"
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/60 bg-rose-500/25 px-2.5 py-1 font-mono text-[10.5px] font-semibold text-rose-100 hover:bg-rose-500/35"
        >
          <span className="h-2 w-2 animate-pulse rounded-full bg-rose-400" />
          <Square size={10} className="fill-current" />
          {fmtElapsed(elapsedMs)} · {traceCount}f
        </button>
        <button
          type="button"
          onClick={handleFlag}
          title="Flag a glitch/nuance moment at this exact timestamp (Hotkey: F)"
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
            flagFlash
              ? "border-amber-300 bg-amber-400/30 text-amber-100"
              : "border-amber-400/35 bg-amber-500/12 text-amber-200 hover:bg-amber-500/25"
          }`}
        >
          <Flag size={10} />
          Flag (F){flagCount > 0 ? ` · ${flagCount}` : ""}
        </button>
      </div>
    );
  }

  return (
    <div className="inline-flex items-center gap-1.5">
      <button
        type="button"
        disabled={!tracker.running}
        onClick={handleStart}
        title={
          tracker.running
            ? "Record Raw Original + Vision Overlay + Live Trace straight to Untagged Datasets"
            : "Start camera first to record a test session"
        }
        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[10.5px] font-medium transition ${
          tracker.running
            ? "border-rose-400/35 bg-rose-500/12 text-rose-200 hover:border-rose-400/60 hover:bg-rose-500/22"
            : "cursor-not-allowed border-white/10 bg-white/[0.03] text-white/35"
        }`}
      >
        <Circle size={9} className="fill-rose-400 text-rose-400" />
        Rec Test
      </button>

      {savedToast && (
        <button
          type="button"
          onClick={() => {
            onOpenDataset?.(savedToast.id);
            setSavedToast(null);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-500/18 px-2.5 py-1 text-[10.5px] font-medium text-emerald-200 hover:bg-emerald-500/28"
        >
          <Check size={11} />
          Saved ({savedToast.frames}f)
          <FolderOpen size={10} />
          Open →
        </button>
      )}

      {errMsg && (
        <span className="max-w-[220px] truncate rounded-md border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-200" title={errMsg}>
          {errMsg}
        </span>
      )}
    </div>
  );
}
