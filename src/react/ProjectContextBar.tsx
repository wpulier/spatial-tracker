"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronDown,
  Film,
  Globe,
  RefreshCw,
  Save,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  analyzeProjectPortability,
  type PortabilityStatusKind,
} from "../core/project-portability";
import { isProjectLive, type SpatialProjectConfigRecord } from "../core/projects-store";
import { checkPasses, type ReadoutFrame } from "../core/readout";
import type { CategoryId } from "../protocol";
import type { WriteProjectDefaultsResult } from "../sources/backend-client";
import { datasetFileUrl } from "./datasets/dataset-api";
import { fetchProjectStudies, type StudyClipSummary, type StudySummary } from "./datasets/studies-api";
import { getHumanEngineNameById } from "./human-labels";
import { useSpatialTracker } from "./provider";

export interface ProjectContextBarProps {
  project: SpatialProjectConfigRecord;
  /** Optional callback invoked when user loads a Vault clip and wants a visible stage tab */
  onEnsureStageTab?: () => void;
  /** Exit back to Global Studio */
  onExitContext: () => void;
}

interface TraceReadoutPoint {
  tSec: number;
  readout: ReadoutFrame;
}

interface ClipOption {
  clipId: string;
  title: string;
  studyTitle: string;
  chip: StudyClipSummary["chip"];
}

function parseTraceReadouts(ndjsonText: string): TraceReadoutPoint[] {
  const out: TraceReadoutPoint[] = [];
  for (const rawLine of ndjsonText.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const row = JSON.parse(line) as {
        videoTimeSec?: unknown;
        tMs?: unknown;
        readout?: unknown;
      };
      if (!row.readout) continue;
      const tSec =
        typeof row.videoTimeSec === "number" && Number.isFinite(row.videoTimeSec)
          ? row.videoTimeSec
          : typeof row.tMs === "number" && Number.isFinite(row.tMs)
            ? row.tMs / 1000
            : null;
      if (tSec === null) continue;
      const candidate = Array.isArray(row.readout)
        ? (row.readout[row.readout.length - 1] as ReadoutFrame | undefined)
        : (row.readout as ReadoutFrame);
      if (candidate && typeof candidate === "object" && typeof candidate.verdict === "string") {
        out.push({ tSec, readout: candidate });
      }
    } catch {
      // skip malformed line
    }
  }
  return out;
}

function findReadoutAtTime(points: readonly TraceReadoutPoint[], timeSec: number): ReadoutFrame | null {
  if (points.length === 0) return null;
  let lo = 0;
  let hi = points.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].tSec <= timeSec + 0.05) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best >= 0 ? points[best].readout : points[0].readout;
}

function verdictToneClass(verdict: string): string {
  const v = verdict.trim().toLowerCase();
  if (v === "green" || v === "ok" || v === "pass" || v === "ready") {
    return "border-[#32b877]/35 bg-[#32b877]/12 text-[#7ce2ad]";
  }
  if (v === "red" || v === "fail" || v === "error" || v === "blocked") {
    return "border-rose-400/35 bg-rose-500/12 text-rose-200";
  }
  return "border-amber-400/35 bg-amber-500/12 text-amber-200";
}

function statusPillLabel(status: PortabilityStatusKind): { label: string; cls: string } {
  switch (status) {
    case "web-ready":
      return { label: "Browser", cls: "text-[#7ce2ad] bg-[#32b877]/12 border-[#32b877]/25" };
    case "production-pinned":
      return { label: "Web Pin", cls: "text-[#7ce2ad] bg-[#32b877]/15 border-[#32b877]/30" };
    case "browser-fallback":
      return { label: "Fallback", cls: "text-[#dddddd] bg-[#2a2a2a] border-[#444444]" };
    case "web-disabled":
      return { label: "Off on Web", cls: "text-[#888888] bg-[#202020] border-[#333333]" };
    case "hub-only-no-browser":
      return { label: "Hub Only", cls: "text-amber-200 bg-amber-500/12 border-amber-400/35" };
  }
}

/**
 * Calm, Project-Scoped Perfection Strip rendered when Studio is focused on a registered project.
 *
 * Unifies:
 * - Vault Study Clip Looper (`GET /api/studies?projectId=<id>` -> `loadVaultClip()`)
 * - Trace-synced `row.readout` verdicts (on Vault clips) + live Hub-relayed cross-tab readouts
 * - Local Hub <-> Standalone Web Portability Pill & inline `productionModels` editor
 * - 409-safe `Save to Repo` (`POST /api/projects/<id>/write-defaults`) + `Reload from Disk`
 *
 * Studio-only component (explicitly guarded in `src/boundary.test.ts`).
 */
export function ProjectContextBar({
  project,
  onEnsureStageTab,
  onExitContext,
}: ProjectContextBarProps) {
  const tracker = useSpatialTracker();
  const [studies, setStudies] = useState<StudySummary[]>([]);
  const [loadingClip, setLoadingClip] = useState(false);
  const [traceReadouts, setTraceReadouts] = useState<TraceReadoutPoint[]>([]);
  const [initialLiveReadout, setInitialLiveReadout] = useState<ReadoutFrame | null>(null);
  const [parityOpen, setParityOpen] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<WriteProjectDefaultsResult | null>(null);
  const parityRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const clipReqSeqRef = useRef(0);
  const clipAbortRef = useRef<AbortController | null>(null);
  const syncReqSeqRef = useRef(0);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clipReqSeqRef.current += 1;
      syncReqSeqRef.current += 1;
      clipAbortRef.current?.abort();
      clipAbortRef.current = null;
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

  const live = isProjectLive(project);
  const canWriteRepo = Boolean(project.repoPath && project.defaultsPath && tracker.serviceConnected);

  // Close parity popover on outside click
  useEffect(() => {
    if (!parityOpen) return;
    const onDown = (e: MouseEvent) => {
      if (parityRef.current && !parityRef.current.contains(e.target as Node)) {
        setParityOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [parityOpen]);

  // Fetch this project's QA studies (`?projectId=<id>`) for the Vault clip looper
  useEffect(() => {
    if (!tracker.serviceConnected || tracker.isStandalone) {
      setStudies([]);
      return;
    }
    let alive = true;
    void fetchProjectStudies(tracker.serviceUrl, project.id)
      .then((list) => {
        if (alive) setStudies(list ?? []);
      })
      .catch(() => {
        if (alive) setStudies([]);
      });
    return () => {
      alive = false;
    };
  }, [tracker.serviceConnected, tracker.isStandalone, tracker.serviceUrl, project.id, tracker.qaRevision]);

  // Seed live relayed readout on project focus (subsequent updates arrive via :8771/?channel=control)
  useEffect(() => {
    if (!tracker.serviceConnected || tracker.isStandalone) {
      setInitialLiveReadout(null);
      return;
    }
    let alive = true;
    const base = tracker.serviceUrl.replace(/\/+$/, "");
    void fetch(`${base}/api/projects/${encodeURIComponent(project.id)}/readout`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { ok?: boolean; readout?: ReadoutFrame | null } | null) => {
        if (alive) setInitialLiveReadout(body?.readout ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [tracker.serviceConnected, tracker.isStandalone, tracker.serviceUrl, project.id]);

  // Fetch live_trace.jsonl whenever a Vault clip is active so row.readout stays synced to playbackTimeSec
  useEffect(() => {
    const traceUrl = tracker.activeVaultTraceUrl;
    if (!traceUrl) {
      setTraceReadouts([]);
      return;
    }
    const ctrl = new AbortController();
    void fetch(traceUrl, { cache: "no-store", signal: ctrl.signal })
      .then((r) => (r.ok ? r.text() : ""))
      .then((text) => {
        if (!ctrl.signal.aborted) {
          setTraceReadouts(text ? parseTraceReadouts(text) : []);
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setTraceReadouts([]);
      });
    return () => ctrl.abort();
  }, [tracker.activeVaultTraceUrl]);

  // Clear transient conflict/notices and cancel in-flight clip loads when switching project
  useEffect(() => {
    clipReqSeqRef.current += 1;
    syncReqSeqRef.current += 1;
    clipAbortRef.current?.abort();
    clipAbortRef.current = null;
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setLoadingClip(false);
    setSyncBusy(false);
    setConflict(null);
    setSyncNotice(null);
    setSyncError(null);
  }, [project.id]);

  const clipOptions = useMemo<ClipOption[]>(() => {
    const out: ClipOption[] = [];
    for (const st of studies) {
      const studyTitle = st.title || st.id;
      for (const clip of st.clips ?? []) {
        out.push({
          clipId: clip.id,
          title: clip.title || clip.id,
          studyTitle,
          chip: clip.chip,
        });
      }
    }
    return out;
  }, [studies]);

  const portability = useMemo(
    () => analyzeProjectPortability(project, tracker.defaults, tracker.engines),
    [project, tracker.defaults, tracker.engines],
  );

  const activeVaultMode = Boolean(
    tracker.config.sourceKind === "recorded-video" && tracker.activeVaultClipId,
  );
  const activeReadout: ReadoutFrame | null = activeVaultMode
    ? findReadoutAtTime(traceReadouts, tracker.playbackTimeSec)
    : (tracker.latestProjectReadouts[project.id] ?? initialLiveReadout);

  const compactChecks = useMemo(() => {
    if (!activeReadout) return [];
    const list = [
      ...(activeReadout.checks ?? []),
      ...(activeReadout.subjects ?? []).flatMap((s) =>
        s.checks.map((c) => ({ ...c, id: `${s.id}:${c.id}` })),
      ),
    ];
    return list.slice(0, 4);
  }, [activeReadout]);

  const handleSelectVaultClip = async (clipId: string) => {
    if (!clipId) return;
    const reqSeq = ++clipReqSeqRef.current;
    clipAbortRef.current?.abort();
    const ctrl = new AbortController();
    clipAbortRef.current = ctrl;

    const found = clipOptions.find((c) => c.clipId === clipId);
    const base = tracker.serviceUrl.replace(/\/+$/, "");
    setLoadingClip(true);
    try {
      let mediaRel = "playback.mp4";
      let hasLiveTrace = true;
      try {
        const detailRes = await fetch(`${base}/api/datasets/${encodeURIComponent(clipId)}`, {
          cache: "no-store",
          signal: ctrl.signal,
        });
        if (detailRes.ok) {
          const detail = (await detailRes.json()) as {
            summary?: {
              media?: { playbackFile?: string | null; rawFile?: string | null };
              hasLiveTrace?: boolean;
            };
          };
          mediaRel =
            detail.summary?.media?.playbackFile ??
            detail.summary?.media?.rawFile ??
            "playback.mp4";
          if (typeof detail.summary?.hasLiveTrace === "boolean") {
            hasLiveTrace = detail.summary.hasLiveTrace;
          }
        }
      } catch {
        if (ctrl.signal.aborted) return;
        // Fallback cleanly to playback.mp4 when detail metadata is temporarily unavailable
      }

      if (!mountedRef.current || clipReqSeqRef.current !== reqSeq) return;

      const videoUrl = datasetFileUrl(tracker.serviceUrl, clipId, mediaRel);
      const traceUrl = hasLiveTrace
        ? datasetFileUrl(tracker.serviceUrl, clipId, "live_trace.jsonl")
        : null;

      onEnsureStageTab?.();
      await tracker.loadVaultClip({
        clipId,
        videoUrl,
        title: found ? `${found.studyTitle} · ${found.title}` : clipId,
        traceUrl,
        loop: true,
        autoPlay: true,
      });
    } finally {
      if (mountedRef.current && clipReqSeqRef.current === reqSeq) {
        setLoadingClip(false);
      }
    }
  };

  const scheduleNoticeClear = (expectedText: string, delayMs: number) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      if (!mountedRef.current) return;
      setSyncNotice((prev) => (prev === expectedText ? null : prev));
    }, delayMs);
  };

  const handleSaveToRepo = async (force = false) => {
    const reqSeq = ++syncReqSeqRef.current;
    setSyncBusy(true);
    setSyncError(null);
    setSyncNotice(null);
    try {
      const res = await tracker.writeProjectDefaultsToRepo(project.id, {
        expectedBundledHash: force ? undefined : (project.bundledHash ?? undefined),
        force,
      });
      if (!mountedRef.current || syncReqSeqRef.current !== reqSeq) return;
      if (res.ok) {
        setConflict(null);
        const msg = `Synced (${(res.bundledHash ?? "").slice(0, 14)})`;
        setSyncNotice(msg);
        scheduleNoticeClear(msg, 3200);
      } else if (res.conflict || res.status === 409) {
        setConflict(res);
      } else {
        setSyncError(res.error ?? "Failed to write defaults file");
      }
    } finally {
      if (mountedRef.current && syncReqSeqRef.current === reqSeq) {
        setSyncBusy(false);
      }
    }
  };

  const handleReloadFromDisk = async () => {
    const reqSeq = ++syncReqSeqRef.current;
    setSyncBusy(true);
    setSyncError(null);
    try {
      const res = await tracker.reloadProjectDefaultsFromRepo(project.id);
      if (!mountedRef.current || syncReqSeqRef.current !== reqSeq) return;
      if (res.ok) {
        setConflict(null);
        const msg = "Reloaded from disk";
        setSyncNotice(msg);
        scheduleNoticeClear(msg, 2600);
      } else {
        setSyncError(res.error ?? "Failed to reload defaults from disk");
      }
    } finally {
      if (mountedRef.current && syncReqSeqRef.current === reqSeq) {
        setSyncBusy(false);
      }
    }
  };

  const parityTone =
    portability.hubOnlyCount > 0
      ? "border-amber-400/35 bg-amber-500/10 text-amber-200"
      : portability.fallbackCount > 0
        ? "border-[#444444] bg-[#202020] text-[#dddddd]"
        : "border-[#333333] bg-[#202020] text-[#bbbbbb]";

  const parityLabel =
    portability.hubOnlyCount > 0
      ? `${portability.hubOnlyCount} Hub-Only`
      : portability.fallbackCount > 0
        ? `Web Fallback (${portability.webReadyCount + portability.fallbackCount}/${portability.categories.length})`
        : `Web Ready (${portability.webReadyCount}/${portability.categories.length})`;

  return (
    <section
      data-testid="project-context-bar"
      aria-label={`Project Context: ${project.name}`}
      className="mb-2.5 rounded-[6px] border border-[#333333] bg-[#242424] px-3 py-1.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Left: Compact Project Identity + Vault Study Clip Looper */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 pr-1">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                live ? "bg-[#32b877]" : "bg-[#585858]"
              }`}
            />
            <span className="max-w-[150px] truncate text-[12px] font-semibold text-[#e8e8e8]">
              {project.name}
            </span>
            <span className="font-mono text-[10px] text-[#777777]">
              {project.categories.length} {project.categories.length === 1 ? "cat" : "cats"}
            </span>
          </div>

          <span className="h-3.5 w-px bg-[#333333]" />

          <button
            type="button"
            onClick={() => {
              onEnsureStageTab?.();
              tracker.enterProjectSandbox(project.id);
            }}
            title="Load this project's categories, models, and serving params into Sandbox"
            className="inline-flex h-6 items-center gap-1 rounded-[4px] border border-transparent px-2 text-[11px] font-medium text-[#aaaaaa] transition hover:border-[#333333] hover:bg-[#2a2a2a] hover:text-[#e8e8e8]"
          >
            <SlidersHorizontal size={11} />
            Load Config
          </button>

          {/* Vault Study Clip Looper */}
          <div className="flex items-center gap-1.5">
            <div className="relative flex items-center">
              <Film size={11} className="pointer-events-none absolute left-2 text-[#888888]" />
              <select
                aria-label="Loop project study clip"
                aria-busy={loadingClip}
                disabled={clipOptions.length === 0}
                value={activeVaultMode ? (tracker.activeVaultClipId ?? "") : ""}
                onChange={(e) => void handleSelectVaultClip(e.target.value)}
                className="h-6 max-w-[230px] truncate rounded-[4px] border border-[#333333] bg-[#1c1c1c] pr-2 pl-6 font-mono text-[10.5px] text-[#dddddd] outline-none hover:border-[#555555] focus:border-[#ff7a2c] disabled:opacity-50"
              >
                <option value="" className="bg-[#242424] text-[#888888]">
                  {clipOptions.length > 0
                    ? `Loop Study Clip (${clipOptions.length})…`
                    : "No study clips yet"}
                </option>
                {clipOptions.map((c) => (
                  <option key={c.clipId} value={c.clipId} className="bg-[#242424] text-[#e8e8e8]">
                    [{c.chip}] {c.studyTitle} · {c.title}
                  </option>
                ))}
              </select>
            </div>

            {activeVaultMode && (
              <button
                type="button"
                onClick={() => void tracker.start("webcam")}
                className="inline-flex h-6 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2 text-[10.5px] font-medium text-[#dddddd] transition hover:border-[#555555] hover:text-[#e8e8e8]"
              >
                <Camera size={11} />
                Live Camera
              </button>
            )}
          </div>
        </div>

        {/* Center: Trace-Synced or Hub-Relayed Readout Strip */}
        {activeReadout && (
          <div
            data-testid="project-readout-strip"
            className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-0.5"
          >
            <span className="font-mono text-[9.5px] uppercase tracking-wide text-[#777777]">
              {activeVaultMode ? "Clip" : "Live"}
            </span>
            <span
              className={`rounded-[3px] border px-1.5 py-0.25 font-mono text-[10px] font-medium ${verdictToneClass(
                activeReadout.verdict,
              )}`}
            >
              {activeReadout.verdict}
            </span>
            {activeReadout.reason && activeReadout.reason !== activeReadout.verdict && (
              <span className="font-mono text-[10px] text-[#aaaaaa]">{activeReadout.reason}</span>
            )}
            {compactChecks.map((c) => {
              const pass = checkPasses(c, Boolean(activeReadout.holding));
              const val =
                typeof c.value === "number" && Number.isFinite(c.value)
                  ? Math.abs(c.value) >= 10
                    ? c.value.toFixed(1)
                    : c.value.toFixed(2)
                  : "?";
              return (
                <span
                  key={c.id}
                  className={`rounded-[3px] px-1.5 py-0.25 font-mono text-[9.5px] ${
                    pass === true
                      ? "bg-[#32b877]/12 text-[#7ce2ad]"
                      : pass === false
                        ? "bg-rose-500/15 text-rose-200"
                        : "bg-[#242424] text-[#aaaaaa]"
                  }`}
                >
                  {c.id} {val}
                  {c.unit ?? ""}
                  {pass === true ? " ✓" : pass === false ? " ✗" : ""}
                </span>
              );
            })}
          </div>
        )}

        {/* Right: Hub <-> Web Parity Pill + Save to Repo + Exit */}
        <div className="flex items-center gap-1.5">
          {/* Hub <-> Standalone Web Portability Popover */}
          <div ref={parityRef} className="relative">
            <button
              type="button"
              data-testid="project-parity-pill"
              aria-expanded={parityOpen}
              onClick={() => setParityOpen((v) => !v)}
              className={`inline-flex h-6 items-center gap-1.5 rounded-[4px] border px-2 font-mono text-[10.5px] transition hover:border-[#555555] ${parityTone}`}
            >
              <Globe size={11} className={portability.hubOnlyCount === 0 ? "text-[#32b877]" : ""} />
              <span>{parityLabel}</span>
              <ChevronDown size={10} className="opacity-70" />
            </button>

            {parityOpen && (
              <div className="absolute top-8 right-0 z-50 w-[390px] rounded-[6px] border border-[#333333] bg-[#242424] p-3.5 text-[#dddddd] shadow-[0_18px_48px_rgba(0,0,0,0.7)]">
                <div className="flex items-center justify-between gap-2 pb-2">
                  <div>
                    <div className="text-[12px] font-semibold text-[#e8e8e8]">
                      Local Hub ↔ Standalone Web Parity
                    </div>
                    <div className="text-[10.5px] text-[#888888]">
                      Pin explicit browser models (or disable Hub-only categories) for static web deploys.
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Close parity panel"
                    onClick={() => setParityOpen(false)}
                    className="grid h-6 w-6 place-items-center rounded-[4px] text-[#888888] hover:bg-[#2a2a2a] hover:text-[#e8e8e8]"
                  >
                    <X size={13} />
                  </button>
                </div>

                <div className="space-y-1.5 border-t border-[#333333] pt-2.5">
                  {portability.categories.map((row) => {
                    const pill = statusPillLabel(row.status);
                    const hasExplicitPin = Boolean(
                      project.productionModels &&
                        Object.prototype.hasOwnProperty.call(project.productionModels, row.category),
                    );
                    const selectVal = hasExplicitPin
                      ? project.productionModels![row.category] === null
                        ? "__off__"
                        : (project.productionModels![row.category] ?? "__auto__")
                      : "__auto__";

                    return (
                      <div
                        key={row.category}
                        className="rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11.5px] font-medium text-[#e8e8e8]">
                                {row.categoryLabel}
                              </span>
                              <span
                                className={`rounded-[3px] border px-1.5 py-0.25 font-mono text-[9.5px] ${pill.cls}`}
                              >
                                {pill.label}
                              </span>
                            </div>
                            <div className="truncate font-mono text-[10px] text-[#888888]">
                              Local: {getHumanEngineNameById(row.localModelId, tracker.engines)}
                            </div>
                          </div>

                          <select
                            aria-label={`Standalone web model for ${row.categoryLabel}`}
                            value={selectVal}
                            onChange={(e) => {
                              const raw = e.target.value;
                              const next: string | null | "__auto__" =
                                raw === "__auto__" ? "__auto__" : raw === "__off__" ? null : raw;
                              tracker.setProjectProductionModel(
                                project.id,
                                row.category as CategoryId,
                                next,
                              );
                            }}
                            className="max-w-[165px] rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1 text-[10.5px] text-[#e8e8e8] outline-none hover:border-[#555555] focus:border-[#ff7a2c]"
                          >
                            <option value="__auto__" className="bg-[#242424]">
                              Auto ({row.webModelId ? getHumanEngineNameById(row.webModelId, tracker.engines) : "None"})
                            </option>
                            {row.browserOptions.map((opt) => (
                              <option key={opt.id} value={opt.id} className="bg-[#242424]">
                                {opt.label}
                              </option>
                            ))}
                            <option value="__off__" className="bg-[#242424]">
                              Disable on Web
                            </option>
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Save to Repo (409-safe) */}
          <button
            type="button"
            data-testid="save-project-repo-btn"
            disabled={!canWriteRepo || syncBusy}
            onClick={() => void handleSaveToRepo(false)}
            title={
              canWriteRepo
                ? `Write project settings to ${project.defaultsPath}`
                : "Register project with repoPath and defaultsPath while Hub is online to enable two-way repo sync"
            }
            className="inline-flex h-6 items-center gap-1.5 rounded-[4px] bg-[#ff7a2c] px-2.5 text-[11px] font-semibold text-[#1d1d1d] transition hover:opacity-90 disabled:cursor-not-allowed disabled:bg-[#2c2c2c] disabled:text-[#666666]"
          >
            {syncBusy ? (
              <RefreshCw size={11} className="animate-spin" />
            ) : syncNotice ? (
              <Check size={11} />
            ) : (
              <Save size={11} />
            )}
            <span>{syncNotice ?? "Save to Repo"}</span>
          </button>

          <button
            type="button"
            aria-label="Exit Project Context"
            title="Exit Project Context (return to Global Studio)"
            onClick={onExitContext}
            className="grid h-6 w-6 place-items-center rounded-[4px] border border-transparent text-[#888888] transition hover:border-[#333333] hover:bg-[#2a2a2a] hover:text-[#e8e8e8]"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {/* Inline 409 Conflict Resolution Banner */}
      {conflict && (
        <div
          data-testid="project-sync-conflict"
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-amber-400/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-100"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={13} className="shrink-0 text-amber-300" />
            <span>
              <strong className="font-semibold">{project.defaultsPath}</strong> changed on disk
              outside Studio
              {conflict.diskBundledHash ? (
                <span className="ml-1 font-mono text-[10px] text-amber-200/80">
                  ({conflict.diskBundledHash})
                </span>
              ) : null}
              .
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={syncBusy}
              onClick={() => void handleReloadFromDisk()}
              className="rounded-[4px] border border-amber-300/35 bg-[#1c1c1c] px-2 py-0.5 text-[10.5px] font-medium text-amber-100 hover:bg-[#242424]"
            >
              Reload from Disk
            </button>
            <button
              type="button"
              disabled={syncBusy}
              onClick={() => void handleSaveToRepo(true)}
              className="rounded-[4px] bg-amber-400 px-2 py-0.5 text-[10.5px] font-semibold text-[#1d1d1d] hover:bg-amber-300"
            >
              Overwrite Disk
            </button>
            <button
              type="button"
              onClick={() => setConflict(null)}
              className="rounded-[4px] px-1.5 py-0.5 text-[10.5px] text-amber-200/75 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Inline Sync Error */}
      {syncError && !conflict && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-[4px] border border-rose-400/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
          <span>{syncError}</span>
          <button
            type="button"
            onClick={() => setSyncError(null)}
            className="text-rose-200/70 hover:text-white"
          >
            <X size={12} />
          </button>
        </div>
      )}
    </section>
  );
}
