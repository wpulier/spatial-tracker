"use client";

import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import {
  Check,
  ChevronDown,
  ExternalLink,
  Flag,
  FolderOpen,
  Loader2,
  Monitor,
  Square,
} from "lucide-react";
import {
  getGymRecordTarget,
  gymContextKey,
  gymStudyStamp,
  savedScenarioRecipe,
  setGymRecordTarget,
  studyBelongsToGymContext,
  subscribeGymRecordTarget,
  toGymStudyId,
  type GymStudyStamp,
} from "../../core/gym-study";
import { getOrFallbackGymScenario } from "../../gym";
import { useSpatialTracker } from "../provider";
import type { SpatialOverlayCaptureRefs } from "../SpatialOverlayCanvas";
import { DualSessionRecorder, requestScreenCapture } from "./dual-session-recorder";
import {
  defaultRequestChoice,
  fetchProjectStudies,
  readStudyLink,
  saveClipContext,
  studyPageUrl,
  type FootageRequest,
  type StudySummary,
} from "./studies-api";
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

function shortStudyTitle(title: string): string {
  // Trim trailing parenthetical context (e.g. "(Sky Navigation)") since the stage title is already on screen
  const stripped = title.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return stripped || title;
}

/**
 * Minimalist Dual-Stream Recorder (`Raw Original` + `Vision Overlay` + `Live Trace`)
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
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [traceCount, setTraceCount] = useState(0);
  const [flagCount, setFlagCount] = useState(0);
  const [flagFlash, setFlagFlash] = useState(false);
  const [savedToast, setSavedToast] = useState<{ id: string; frames: number; study: GymStudyStamp | null } | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const studyRef = useRef<GymStudyStamp | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [targetRev, setTargetRev] = useState(0);

  // Also record the screen the person is looking at. Remembered per viewer.
  const [withScreen, setWithScreen] = useState<boolean>(() => {
    try {
      return globalThis.localStorage?.getItem("spatial-tracker-rec-screen") !== "0";
    } catch {
      return true;
    }
  });

  // Post-recording quick note (skippable)
  const [ask, setAsk] = useState<{
    id: string;
    goal: string;
    feelsWrong: string;
    state: "open" | "saving" | "saved" | "skipped";
  } | null>(null);

  // All studies belonging to this Gym scenario/stack, plus active request choice
  const [contextStudies, setContextStudies] = useState<StudySummary[]>([]);
  const [requestChoice, setRequestChoice] = useState(() =>
    typeof window !== "undefined" ? readStudyLink(window.location.search)?.request || "" : "",
  );

  // Stay in instant sync when the user clicks a study row below the stage or opens a study deep link
  useEffect(() => subscribeGymRecordTarget(() => setTargetRev((n) => n + 1)), []);

  // Close target menu on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const ctxKey = scenarioId ? gymContextKey(tracker.session, scenarioId) : null;
  const chosenStudyId = getGymRecordTarget(ctxKey);
  const ownStudyId = useMemo(() => {
    if (!scenarioId) return null;
    if (tracker.session.mode === "gym-stack" && tracker.session.activeStackId) {
      return toGymStudyId(tracker.session.activeStackId);
    }
    if (tracker.session.mode === "gym-solo") {
      return toGymStudyId(scenarioId);
    }
    return null;
  }, [tracker.session.mode, tracker.session.activeStackId, scenarioId]);

  const effectiveStudyId = chosenStudyId || ownStudyId;

  useEffect(() => {
    if (origin !== "gym-capture" || !scenarioId || recording) return;
    const stamp = gymStudyStamp(tracker.session, {
      scenarioId,
      scenarioTitle,
      studyId: chosenStudyId,
    });
    if (!stamp) {
      setContextStudies([]);
      return;
    }
    let live = true;
    void fetchProjectStudies(tracker.serviceUrl, stamp.projectId).then((studies) => {
      if (!live) return;
      const mine = (studies || []).filter((x) =>
        studyBelongsToGymContext(x, tracker.session, scenarioId),
      );
      setContextStudies(mine);
      const active = mine.find((x) => x.id === stamp.study);
      const openReqs = active?.openRequests ?? [];
      setRequestChoice((cur) => defaultRequestChoice(openReqs, cur));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-fetch when context, target, or hub QA revision changes
  }, [
    origin,
    scenarioId,
    scenarioTitle,
    recording,
    savedToast,
    targetRev,
    chosenStudyId,
    tracker.serviceUrl,
    tracker.qaRevision,
    tracker.session.mode,
    tracker.session.activeStackId,
    tracker.session.soloCategoryId,
  ]);

  const activeStudy = useMemo(
    () => contextStudies.find((s) => s.id === effectiveStudyId) ?? contextStudies[0] ?? null,
    [contextStudies, effectiveStudyId],
  );
  const activeRequests: FootageRequest[] = useMemo(
    () => activeStudy?.openRequests ?? [],
    [activeStudy],
  );
  const selectedRequest = activeRequests.find((r) => r.id === requestChoice) ?? null;

  useEffect(() => {
    mirrorRef.current = tracker.config.calibration.mirrorX;
    previewRef.current = tracker.previewSource;
  }, [tracker.config.calibration.mirrorX, tracker.previewSource]);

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

  const handlePickTarget = (studyId: string, reqId: string) => {
    if (ctxKey) {
      setGymRecordTarget(ctxKey, studyId && studyId !== ownStudyId ? studyId : null);
    }
    setRequestChoice(reqId);
    setMenuOpen(false);
  };

  const handleStart = async () => {
    const screenStream = withScreen ? await requestScreenCapture() : null;
    if (withScreen && !screenStream) {
      setErrMsg("Screen not shared — recording camera & trace.");
    } else {
      setErrMsg(null);
    }
    setSavedToast(null);
    setAsk(null);
    setMenuOpen(false);
    const activeModels: Record<string, string> = {};
    for (const [cat, slot] of Object.entries(tracker.config.router)) {
      if (slot?.enabled && slot.primaryEngineId) {
        activeModels[cat] = slot.primaryEngineId;
      }
    }
    const labelBase = scenarioId ? `${origin === "gym-capture" ? "gym" : "sandbox"}-${scenarioId}` : origin;
    const stamp =
      origin === "gym-capture" && scenarioId
        ? gymStudyStamp(tracker.session, {
            scenarioId,
            scenarioTitle,
            stackName: tracker.defaults.stacks.find((s) => s.id === tracker.session.activeStackId)?.name ?? null,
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
      setErrMsg(err instanceof Error ? err.message : "Could not start recording");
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
        throw new Error(uploaded.error || "Hub upload failed");
      }
      setSavedToast({ id: uploaded.datasetId, frames: result.frameCount, study: studyRef.current });
      if (studyRef.current) setAsk({ id: uploaded.datasetId, goal: "", feelsWrong: "", state: "open" });
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Failed to save capture");
    } finally {
      setSaving(false);
    }
  };

  if (saving) {
    return (
      <span className="inline-flex h-[28px] items-center gap-1.5 rounded-[6px] border border-[#333333] bg-[#2a2a2a] px-2.5 text-[11px] font-medium text-[#e8e8e8]">
        <Loader2 size={11} className="animate-spin text-[#888888]" />
        Saving…
      </span>
    );
  }

  if (recording) {
    return (
      <div
        className="inline-flex h-[28px] items-center gap-1.5 rounded-[6px] border border-[#333333] bg-[#1f1f1f] pl-1.5 pr-1"
        aria-label="Recording in progress"
      >
        <span className="inline-flex items-center gap-1.5 rounded-[3px] bg-[#c9176e] px-1.5 py-[3px] font-mono text-[10px] font-medium leading-none tabular-nums text-white">
          <span className="h-[5px] w-[5px] animate-pulse rounded-full bg-white" />
          {fmtElapsed(elapsedMs)} · {traceCount}f
        </span>
        <button
          type="button"
          onClick={handleFlag}
          title="Flag a moment (Hotkey: F)"
          className={`inline-flex h-[22px] items-center gap-1 rounded-[4px] px-1.5 text-[11px] font-medium transition ${
            flagFlash
              ? "text-[#ff7a2c]"
              : "text-[#888888] hover:bg-[#2a2a2a] hover:text-[#e8e8e8]"
          }`}
        >
          <Flag size={10} />
          Flag{flagCount > 0 ? ` ${flagCount}` : ""}
        </button>
        <button
          type="button"
          onClick={() => void handleStop()}
          title="Stop and save recording"
          className="inline-flex h-[22px] items-center gap-1 rounded-[4px] border border-[#333333] bg-[#2a2a2a] px-2 text-[11px] font-medium text-[#e8e8e8] transition hover:bg-[#3a3a3a]"
        >
          <Square size={9} className="fill-current" />
          Stop
        </button>
      </div>
    );
  }

  const targetTitle = activeStudy
    ? shortStudyTitle(activeStudy.title || activeStudy.id)
    : effectiveStudyId || "";

  return (
    <div className="relative inline-flex items-center gap-1.5">
      {origin === "gym-capture" && contextStudies.length > 0 && (
        <div ref={menuWrapRef} className="relative">
          <button
            type="button"
            data-testid="gym-record-target-pill"
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
            title={
              selectedRequest
                ? `Recording into ${activeStudy?.title || activeStudy?.id} (${selectedRequest.id}: ${selectedRequest.ask})`
                : `Recording into ${activeStudy?.title || activeStudy?.id}`
            }
            className="inline-flex h-[28px] max-w-[175px] items-center gap-1.5 rounded-[6px] border border-[#333333] bg-[#2a2a2a] px-2.5 text-[11px] font-medium text-[#e8e8e8] transition hover:border-[#444444] hover:bg-[#2e2e2e] xl:max-w-[225px]"
          >
            <span className="h-[6px] w-[6px] shrink-0 rounded-full bg-[#ff7a2c]" aria-hidden="true" />
            <span className="truncate">{targetTitle}</span>
            {selectedRequest && (
              <span className="shrink-0 font-normal text-[#888888]">· {selectedRequest.id}</span>
            )}
            <ChevronDown
              size={11}
              className={`shrink-0 text-[#888888] transition-transform duration-150 ${menuOpen ? "rotate-180" : ""}`}
            />
          </button>

          {menuOpen && (
            <div
              role="listbox"
              aria-label="Recording target"
              data-testid="gym-record-target-menu"
              className="absolute right-0 top-[calc(100%+6px)] z-50 flex w-[290px] flex-col rounded-[10px] border border-[#333333] bg-[#242424] p-1.5 shadow-[0_14px_36px_rgba(0,0,0,0.55)]"
            >
              {contextStudies.map((s, idx) => {
                const reqs = s.openRequests ?? [];
                const isStudyActive = s.id === activeStudy?.id;
                const label = shortStudyTitle(s.title || s.id);
                return (
                  <div
                    key={s.id}
                    className={idx > 0 ? "mt-1.5 border-t border-[#303030] pt-1.5" : ""}
                  >
                    <div className="flex items-center justify-between gap-2 px-2 pb-1 text-[10.5px] font-medium text-[#888888]">
                      <span className="truncate">{label}</span>
                      <span className="shrink-0 tabular-nums text-[#666666]">{s.counts.VALID} gold</span>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {reqs.map((r) => {
                        const selected = isStudyActive && requestChoice === r.id;
                        return (
                          <button
                            key={`${s.id}:${r.id}`}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            title={r.ask}
                            onClick={() => handlePickTarget(s.id, r.id)}
                            className={`flex items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 text-left text-[11.5px] transition ${
                              selected ? "bg-[#2e2e2e] text-[#e8e8e8]" : "text-[#cccccc] hover:bg-[#2a2a2a]"
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                aria-hidden="true"
                                className={`h-[5px] w-[5px] shrink-0 rounded-full ${
                                  selected ? "bg-[#ff7a2c]" : "bg-transparent"
                                }`}
                              />
                              <span className="shrink-0 font-medium text-[#e8e8e8]">{r.id}</span>
                              {r.ask && (
                                <span className="truncate text-[11px] text-[#888888]">{r.ask}</span>
                              )}
                            </span>
                            <span className="shrink-0 rounded-[4px] bg-[#ff7a2c]/12 px-1.5 py-0.5 text-[9.5px] font-medium text-[#ff7a2c]">
                              Open
                            </span>
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        role="option"
                        aria-selected={isStudyActive && !requestChoice}
                        onClick={() => handlePickTarget(s.id, "")}
                        className={`flex items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 text-left text-[11px] transition ${
                          isStudyActive && !requestChoice
                            ? "bg-[#2e2e2e] text-[#e8e8e8]"
                            : "text-[#888888] hover:bg-[#2a2a2a] hover:text-[#cccccc]"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            className={`h-[5px] w-[5px] shrink-0 rounded-full ${
                              isStudyActive && !requestChoice ? "bg-[#ff7a2c]" : "bg-transparent"
                            }`}
                          />
                          <span className="truncate">General clip</span>
                        </span>
                        <span className="shrink-0 text-[10px] text-[#666666]">No req</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        aria-pressed={withScreen}
        onClick={() => {
          const next = !withScreen;
          setWithScreen(next);
          try {
            globalThis.localStorage?.setItem("spatial-tracker-rec-screen", next ? "1" : "0");
          } catch {
            // per-viewer convenience only
          }
        }}
        title={withScreen ? "Screen capture on (click to record camera only)" : "Screen capture off (click to also record screen)"}
        className={`inline-flex h-[28px] items-center gap-1.5 rounded-[6px] border px-2.5 text-[11px] font-medium transition ${
          withScreen
            ? "border-[#444444] bg-[#2a2a2a] text-[#e8e8e8]"
            : "border-[#333333] bg-transparent text-[#888888] hover:bg-[#2a2a2a] hover:text-[#e8e8e8]"
        }`}
      >
        <Monitor size={11} />
        Screen
      </button>

      <button
        type="button"
        disabled={!tracker.running}
        onClick={() => void handleStart()}
        title={
          tracker.running
            ? origin === "gym-capture" && activeStudy
              ? `Record into ${activeStudy.title || activeStudy.id}${selectedRequest ? ` (${selectedRequest.id})` : ""}`
              : "Record camera, overlay, and trace"
            : "Start camera first to record"
        }
        className={`inline-flex h-[28px] items-center gap-1.5 rounded-[6px] border px-3 text-[11px] font-medium transition ${
          tracker.running
            ? "border-[#484848] bg-[#3a3a3a] text-[#e8e8e8] hover:border-[#555555] hover:bg-[#424242] active:translate-y-[0.5px]"
            : "cursor-not-allowed border-[#2c2c2c] bg-[#222222] text-[#666666]"
        }`}
      >
        <span
          className={`h-[7px] w-[7px] shrink-0 rounded-full ${tracker.running ? "bg-[#bd1869]" : "bg-[#555555]"}`}
          aria-hidden="true"
        />
        Record
      </button>

      {(savedToast || (ask && ask.state !== "skipped")) && (
        <div
          data-testid="gym-context-ask"
          className="absolute right-0 top-[calc(100%+8px)] z-50 w-[300px] space-y-2.5 rounded-[10px] border border-[#333333] bg-[#242424] p-3 text-[11.5px] text-[#e8e8e8] shadow-[0_14px_36px_rgba(0,0,0,0.55)]"
        >
          {savedToast && (
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  onOpenDataset?.(savedToast.id);
                  setSavedToast(null);
                  setAsk(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-[6px] border border-[#3fb950]/40 bg-[#3fb950]/12 px-2 py-1 text-[11px] font-medium text-[#7ce2ad] hover:bg-[#3fb950]/20"
              >
                <Check size={11} />
                Saved · {savedToast.frames}f
                <FolderOpen size={10} />
              </button>
              <div className="flex items-center gap-1.5">
                {savedToast.study && (
                  <a
                    href={studyPageUrl(tracker.serviceUrl, {
                      projectId: savedToast.study.projectId,
                      surface: savedToast.study.surface,
                      id: savedToast.study.study,
                    })}
                    target="_blank"
                    rel="noreferrer"
                    title="Open study page"
                    className="inline-flex items-center gap-1 rounded-[6px] border border-[#333333] bg-[#2a2a2a] px-2 py-1 text-[11px] text-[#aaaaaa] hover:text-[#e8e8e8]"
                  >
                    Study <ExternalLink size={10} />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSavedToast(null);
                    setAsk(null);
                  }}
                  className="rounded-[4px] px-1.5 py-0.5 text-[11px] text-[#888888] hover:text-[#e8e8e8]"
                  aria-label="Dismiss saved notice"
                >
                  ×
                </button>
              </div>
            </div>
          )}

          {ask && ask.state === "saved" && (
            <div className="flex items-center justify-between gap-2 border-t border-[#303030] pt-2">
              <span className="text-[#7ce2ad]">Saved note with clip.</span>
              <button
                type="button"
                className="text-[#888888] hover:text-[#e8e8e8]"
                onClick={() => {
                  setAsk(null);
                  setSavedToast(null);
                }}
              >
                Close
              </button>
            </div>
          )}

          {ask && (ask.state === "open" || ask.state === "saving") && (
            <div className={savedToast ? "space-y-2 border-t border-[#303030] pt-2.5" : "space-y-2"}>
              <div className="text-[12px] font-medium text-[#e8e8e8]">Quick note (optional)</div>
              <label className="block space-y-1">
                <span className="text-[11px] text-[#888888]">What were you trying?</span>
                <textarea
                  rows={2}
                  value={ask.goal}
                  onChange={(e) => setAsk({ ...ask, goal: e.target.value })}
                  className="w-full rounded-[6px] border border-[#333333] bg-[#1f1f1f] px-2 py-1.5 text-[11.5px] text-[#e8e8e8] outline-none focus:border-[#4a4a4a]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-[#888888]">What felt off?</span>
                <textarea
                  rows={2}
                  value={ask.feelsWrong}
                  onChange={(e) => setAsk({ ...ask, feelsWrong: e.target.value })}
                  className="w-full rounded-[6px] border border-[#333333] bg-[#1f1f1f] px-2 py-1.5 text-[11.5px] text-[#e8e8e8] outline-none focus:border-[#4a4a4a]"
                />
              </label>
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  className="rounded-[6px] px-2.5 py-1 text-[11px] text-[#888888] hover:text-[#e8e8e8]"
                  onClick={() => setAsk({ ...ask, state: "skipped" })}
                >
                  Skip
                </button>
                <button
                  type="button"
                  disabled={ask.state === "saving" || (!ask.goal.trim() && !ask.feelsWrong.trim())}
                  className="rounded-[6px] border border-[#484848] bg-[#3a3a3a] px-2.5 py-1 text-[11px] font-medium text-[#e8e8e8] hover:bg-[#444444] disabled:opacity-40"
                  onClick={async () => {
                    setAsk({ ...ask, state: "saving" });
                    const res = await saveClipContext(tracker.serviceUrl, ask.id, {
                      ...(ask.goal.trim() ? { goal: ask.goal.trim() } : {}),
                      ...(ask.feelsWrong.trim() ? { feelsWrong: ask.feelsWrong.trim() } : {}),
                      by: "person (Studio Gym)",
                    });
                    if (res.ok) setAsk({ ...ask, state: "saved" });
                    else {
                      setErrMsg(res.error || "Couldn't save note");
                      setAsk({ ...ask, state: "open" });
                    }
                  }}
                >
                  Save
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {errMsg && (
        <span
          className="max-w-[200px] truncate rounded-[6px] border border-rose-400/35 bg-rose-500/12 px-2 py-0.5 text-[10.5px] text-rose-200"
          title={errMsg}
        >
          {errMsg}
        </span>
      )}
    </div>
  );
}
