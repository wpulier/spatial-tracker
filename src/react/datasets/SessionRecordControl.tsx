"use client";

import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { Check, Circle, ExternalLink, Flag, FolderOpen, Loader2, Square } from "lucide-react";
import { getGymRecordTarget, gymContextKey, gymStudyStamp, savedScenarioRecipe, type GymStudyStamp } from "../../core/gym-study";
import { getOrFallbackGymScenario } from "../../gym";
import { useSpatialTracker } from "../provider";
import type { SpatialOverlayCaptureRefs } from "../SpatialOverlayCanvas";
import { DualSessionRecorder, requestScreenCapture } from "./dual-session-recorder";
import { defaultRequestChoice, fetchProjectStudies, readStudyLink, saveClipContext, studyPageUrl, type FootageRequest } from "./studies-api";
import { uploadRecordedSession } from "./upload-recorded-session";

export interface SessionRecordControlProps {
  origin: "gym-capture" | "sandbox-capture";
  scenarioId?: string | null;
  /** Shown as the Gym study's title when this recording creates it. */
  scenarioTitle?: string | null;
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
  scenarioTitle = null,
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
  const [savedToast, setSavedToast] = useState<{ id: string; frames: number; study: GymStudyStamp | null } | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const studyRef = useRef<GymStudyStamp | null>(null);
  // Also record the screen the person is looking at (what actually moved, or didn't). Remembered per viewer.
  const [withScreen, setWithScreen] = useState<boolean>(() => {
    try {
      return globalThis.localStorage?.getItem("spatial-tracker-rec-screen") !== "0";
    } catch {
      return true;
    }
  });
  // After a Gym recording: ask what the person was trying to do and what felt wrong (skippable;
  // skipped answers stay explicitly "not given" and the study keeps asking).
  const [ask, setAsk] = useState<{ id: string; goal: string; feelsWrong: string; state: "open" | "saving" | "saved" | "skipped" } | null>(null);
  // Gym: the study's footage requests a new recording can answer, and which one the next take is for.
  // Linking the take to its request is what lets a pre-registered experiment find it (docs/QA_STUDIES.md §4).
  const [requests, setRequests] = useState<FootageRequest[]>([]);
  // A study link (?request=<id>) preselects the request it was opened for.
  const [requestChoice, setRequestChoice] = useState(() => (typeof window !== "undefined" ? readStudyLink(window.location.search)?.request || "" : ""));

  useEffect(() => {
    if (origin !== "gym-capture" || !scenarioId || recording) return;
    const stamp = gymStudyStamp(tracker.session, {
      scenarioId,
      scenarioTitle,
      studyId: getGymRecordTarget(gymContextKey(tracker.session, scenarioId)),
    });
    if (!stamp) {
      setRequests([]);
      return;
    }
    let live = true;
    void fetchProjectStudies(tracker.serviceUrl, stamp.projectId).then((studies) => {
      if (!live) return;
      const study = studies?.find((x) => x.surface === stamp.surface && x.id === stamp.study);
      const active = study?.activeRequests ?? study?.openRequests ?? [];
      setRequests(active);
      setRequestChoice((cur) => defaultRequestChoice(active, cur));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the study depends only on these session fields
  }, [origin, scenarioId, scenarioTitle, recording, savedToast, tracker.serviceUrl, tracker.session.mode, tracker.session.activeStackId, tracker.session.soloCategoryId]);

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

  const handleStart = async () => {
    // The browser only offers screen capture inside the click: ask before anything else.
    const screenStream = withScreen ? await requestScreenCapture() : null;
    if (withScreen && !screenStream) setErrMsg("Screen not recorded (not shared); recording camera, overlay and trace.");
    else setErrMsg(null);
    setSavedToast(null);
    setAsk(null);
    const activeModels: Record<string, string> = {};
    for (const [cat, slot] of Object.entries(tracker.config.router)) {
      if (slot?.enabled && slot.primaryEngineId) {
        activeModels[cat] = slot.primaryEngineId;
      }
    }
    const labelBase = scenarioId ? `${origin === "gym-capture" ? "gym" : "sandbox"}-${scenarioId}` : origin;
    // Gym recordings file into the study for what was running (tracker/gym/<scenario | stack>),
    // with the full live settings so a winning experiment can be promoted back into them.
    const stamp =
      origin === "gym-capture" && scenarioId
        ? gymStudyStamp(tracker.session, {
            scenarioId,
            scenarioTitle,
            stackName: tracker.defaults.stacks.find((s) => s.id === tracker.session.activeStackId)?.name ?? null,
            // The Gym zone's "Record into" choice for this scenario (a study started from a goal), if any.
            studyId: getGymRecordTarget(gymContextKey(tracker.session, scenarioId)),
          })
        : null;
    studyRef.current = stamp;
    const rec = new DualSessionRecorder({
      screenStream,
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
        ...(stamp
          ? {
              projectId: stamp.projectId,
              surface: stamp.surface,
              study: stamp.study,
              studyTitle: stamp.studyTitle,
              studyLabels: stamp.studyLabels,
              ...(requestChoice ? { studyRequest: requestChoice } : {}),
              defaultsTarget: stamp.defaultsTarget,
              recipe: stamp.recipe as unknown as Record<string, unknown>,
              // What the scenario runs with on a fresh entry: the baseline, apart from anything tuned live.
              savedRecipe: (savedScenarioRecipe(
                tracker.session,
                tracker.defaults,
                scenarioId as string,
                getOrFallbackGymScenario(scenarioId as string).soloActionBindings as never,
              ) ?? undefined) as unknown as Record<string, unknown> | undefined,
              performed: stamp.performed,
              gym: stamp.gym,
              recordedFrom: String(tracker.config.sourceKind ?? "camera"),
            }
          : {}),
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
      setSavedToast({ id: uploaded.datasetId, frames: result.frameCount, study: studyRef.current });
      if (studyRef.current) setAsk({ id: uploaded.datasetId, goal: "", feelsWrong: "", state: "open" });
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
          title={origin === "gym-capture" ? "Stop and save the original video, overlay and live trace into this scenario's QA study" : "Stop recording and save Raw + Overlay + Live Trace to Untagged Datasets"}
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
    <div className="relative inline-flex items-center gap-1.5">
      <label
        className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-white/55"
        title="Also record the screen you're looking at (the browser asks which tab; pick this one)"
      >
        <input
          type="checkbox"
          checked={withScreen}
          onChange={(e) => {
            setWithScreen(e.target.checked);
            try {
              globalThis.localStorage?.setItem("spatial-tracker-rec-screen", e.target.checked ? "1" : "0");
            } catch {
              // per-viewer convenience only
            }
          }}
          className="h-3 w-3 accent-rose-400"
        />
        Screen
      </label>
      {origin === "gym-capture" && requests.length > 0 && (
        <label className="inline-flex items-center gap-1 text-[10.5px] text-white/55" title="The footage request this take answers (shown on the study page)">
          For
          <select
            value={requestChoice}
            onChange={(e) => setRequestChoice(e.target.value)}
            className="max-w-[14rem] truncate rounded-md border border-white/15 bg-white/[0.05] px-1.5 py-0.5 text-[10.5px] text-white/80"
          >
            <option value="">No request</option>
            {requests.map((r) => (
              <option key={r.id} value={r.id} title={r.ask}>
                {r.id}: {r.ask.length > 48 ? `${r.ask.slice(0, 47)}…` : r.ask}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        type="button"
        disabled={!tracker.running}
        onClick={() => void handleStart()}
        title={
          tracker.running
            ? origin === "gym-capture"
              ? "Record the original video, overlay and live trace into this scenario's QA study (the zone under the stage picks which)"
              : "Record Raw Original + Vision Overlay + Live Trace straight to Untagged Datasets"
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

      {savedToast?.study && (
        <a
          href={studyPageUrl(tracker.serviceUrl, { projectId: savedToast.study.projectId, surface: savedToast.study.surface, id: savedToast.study.study })}
          target="_blank"
          rel="noreferrer"
          title="This recording's QA study: its goal, gold status and what it still needs"
          className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.05] px-2 py-1 text-[10.5px] text-white/75 hover:bg-white/[0.1]"
        >
          Study {savedToast.study.study} <ExternalLink size={10} />
        </a>
      )}

      {ask && ask.state !== "skipped" && (
        <div
          data-testid="gym-context-ask"
          className="absolute right-0 top-full z-40 mt-2 w-[320px] space-y-2 rounded-[6px] border border-[#333333] bg-[#242424] p-3 text-[11.5px] text-[#dddddd] shadow-xl"
        >
          {ask.state === "saved" ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-emerald-300">Saved with the recording.</span>
              <button type="button" className="text-white/50 hover:text-white" onClick={() => setAsk(null)}>
                Close
              </button>
            </div>
          ) : (
            <>
              <div className="font-medium">In your words (agents read this; nothing is guessed)</div>
              <label className="block space-y-1">
                <span className="text-white/60">What were you trying to do?</span>
                <textarea
                  rows={2}
                  value={ask.goal}
                  onChange={(e) => setAsk({ ...ask, goal: e.target.value })}
                  className="w-full rounded-md border border-white/15 bg-white/[0.05] px-2 py-1 text-white outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-white/60">What felt wrong? (&quot;nothing&quot; is a fine answer)</span>
                <textarea
                  rows={2}
                  value={ask.feelsWrong}
                  onChange={(e) => setAsk({ ...ask, feelsWrong: e.target.value })}
                  className="w-full rounded-md border border-white/15 bg-white/[0.05] px-2 py-1 text-white outline-none"
                />
              </label>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  title="Leave them empty: the study will say they weren't given and keep asking"
                  className="rounded-md px-2 py-1 text-white/55 hover:text-white"
                  onClick={() => setAsk({ ...ask, state: "skipped" })}
                >
                  Skip
                </button>
                <button
                  type="button"
                  disabled={ask.state === "saving" || (!ask.goal.trim() && !ask.feelsWrong.trim())}
                  className="rounded-md bg-white px-2.5 py-1 font-semibold text-[#07090F] disabled:opacity-40"
                  onClick={async () => {
                    setAsk({ ...ask, state: "saving" });
                    const res = await saveClipContext(tracker.serviceUrl, ask.id, {
                      ...(ask.goal.trim() ? { goal: ask.goal.trim() } : {}),
                      ...(ask.feelsWrong.trim() ? { feelsWrong: ask.feelsWrong.trim() } : {}),
                      by: "person (Studio Gym)",
                    });
                    if (res.ok) setAsk({ ...ask, state: "saved" });
                    else {
                      setErrMsg(res.error || "Couldn't save your notes");
                      setAsk({ ...ask, state: "open" });
                    }
                  }}
                >
                  Save
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {errMsg && (
        <span className="max-w-[220px] truncate rounded-md border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-200" title={errMsg}>
          {errMsg}
        </span>
      )}
    </div>
  );
}
