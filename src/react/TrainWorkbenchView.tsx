"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, Cpu, Database, Plus, Sparkles, X } from "lucide-react";
import { useSpatialTracker } from "./provider";
import { TrainStudioPanel, type TrainGearTab } from "./TrainStudioPanel";
import {
  createStudy,
  fetchAllStudies,
  studyRef,
  toStudyId,
  type StudySummary,
} from "./datasets/studies-api";

export interface TrainStudyTarget {
  projectId: string;
  surface: string;
  studyId: string;
}

export interface TrainWorkbenchViewProps {
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  initialGear?: TrainGearTab;
  initialStudy?: TrainStudyTarget | null;
  onTestCustomModelInSandbox: (
    projectId: string,
    modelId?: string,
    kind?: string,
    featureProfile?: string,
  ) => void;
  onOpenTeachInSandbox: (projectId?: string) => void;
  onOpenStudies: (studyRefStr?: string | null) => void;
}

/**
 * First-class Custom AI Training Workbench (`Train` top-bar tab).
 * Keeps training clutter-free (no permanent Studies/Clips file tree), surfaces an inline
 * Source Study picker + "+ New Study" creator for Gesture/Detector modes, and embeds
 * `TrainStudioPanel` cleanly for all 3 training gears.
 *
 * Studio-only component (fenced in `src/boundary.test.ts`).
 */
export function TrainWorkbenchView({
  activeProjectId = null,
  activeProjectName = null,
  initialGear,
  initialStudy = null,
  onTestCustomModelInSandbox,
  onOpenTeachInSandbox,
  onOpenStudies,
}: TrainWorkbenchViewProps) {
  const tracker = useSpatialTracker();
  const serviceUrl = tracker.serviceUrl;

  const [studies, setStudies] = useState<StudySummary[]>([]);
  const [selectedRef, setSelectedRef] = useState<string>(
    () => (initialStudy ? `${initialStudy.projectId}/${initialStudy.surface}/${initialStudy.studyId}` : ""),
  );
  const [newStudyOpen, setNewStudyOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newQuestion, setNewQuestion] = useState("");
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  useEffect(() => {
    if (initialStudy) {
      setSelectedRef(`${initialStudy.projectId}/${initialStudy.surface}/${initialStudy.studyId}`);
    }
  }, [initialStudy]);

  const loadStudies = useCallback(
    async (signal?: AbortSignal) => {
      if (!tracker.serviceConnected) {
        setStudies([]);
        return;
      }
      try {
        const all = (await fetchAllStudies(serviceUrl)) ?? [];
        if (signal?.aborted) return;
        setStudies(all);
        setSelectedRef((prev) => {
          if (prev && all.some((s) => studyRef(s) === prev)) return prev;
          if (activeProjectId) {
            const matchProj = all.find((s) => s.projectId === activeProjectId);
            if (matchProj) return studyRef(matchProj);
          }
          return all[0] ? studyRef(all[0]) : "";
        });
      } catch {
        if (!signal?.aborted) setStudies([]);
      }
    },
    [tracker.serviceConnected, serviceUrl, activeProjectId],
  );

  useEffect(() => {
    const ac = new AbortController();
    void loadStudies(ac.signal);
    return () => ac.abort();
  }, [loadStudies, tracker.qaRevision]);

  const activeStudyObj = useMemo(
    () => studies.find((s) => studyRef(s) === selectedRef) ?? null,
    [studies, selectedRef],
  );

  const effectiveProjectId =
    activeStudyObj?.projectId ?? initialStudy?.projectId ?? activeProjectId ?? "studio";
  const effectiveSurface = activeStudyObj?.surface ?? initialStudy?.surface ?? null;
  const effectiveStudyId = activeStudyObj?.id ?? initialStudy?.studyId ?? null;

  const handleCreateStudy = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = newTitle.trim();
    const id = toStudyId(cleanTitle);
    const question = newQuestion.trim();
    if (!id || question.length < 6) {
      setCreateErr("Enter a short name and a 1-sentence goal (6+ characters).");
      return;
    }
    setCreating(true);
    setCreateErr(null);
    try {
      const proj = activeProjectId ?? "studio";
      const res = await createStudy(serviceUrl, {
        projectId: proj,
        surface: "main",
        id,
        title: cleanTitle,
        question,
      });
      if (!res.ok) {
        setCreateErr(res.error ?? "Failed creating study");
      } else {
        setNewTitle("");
        setNewQuestion("");
        setNewStudyOpen(false);
        const createdRef = `${proj}/main/${id}`;
        setSelectedRef(createdRef);
        await loadStudies();
      }
    } finally {
      setCreating(false);
    }
  };

  return (
    <div
      data-testid="train-workbench-view"
      className="mx-auto flex w-full max-w-[1200px] flex-col gap-4 px-1 pt-2 pb-8"
    >
      {/* Clean Header & Study Context Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[#2b2b2b] bg-[#242424] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Cpu size={14} className="shrink-0 text-[#ff7a2c]" />
            <h1 className="text-[15px] font-bold tracking-tight text-[#e8e8e8]">
              Teach &amp; Train Custom AI
            </h1>
            {activeProjectName && (
              <span className="rounded-[3px] border border-[#333333] bg-[#202020] px-1.5 py-0.5 font-mono text-[10px] text-[#aaaaaa]">
                {activeProjectName}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11.5px] text-[#888888]">
            Hold up any desk prop to teach it in 10 seconds, or train a local Apple Silicon gesture or YOLO / CoreML ANE detector.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Compact Inline Source Study Picker (for Gesture & Detector modes) */}
          <div className="flex items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#202020] px-2 py-1 text-[11px]">
            <span className="font-mono text-[10px] text-[#777777]">Study</span>
            <select
              aria-label="Training source study"
              data-testid="train-study-select"
              value={selectedRef}
              onChange={(e) => setSelectedRef(e.target.value)}
              className="max-w-[200px] cursor-pointer bg-transparent text-[11px] font-medium text-[#e8e8e8] outline-none"
            >
              {studies.length === 0 ? (
                <option value="" className="bg-[#242424]">
                  None yet (Teach Object works now)
                </option>
              ) : (
                studies.map((s) => {
                  const ref = studyRef(s);
                  return (
                    <option key={ref} value={ref} className="bg-[#242424]">
                      {s.projectId} / {s.title || s.id}
                    </option>
                  );
                })
              )}
            </select>
          </div>

          <button
            type="button"
            data-testid="train-new-study-btn"
            onClick={() => {
              setNewStudyOpen((v) => !v);
              setCreateErr(null);
            }}
            className={`inline-flex h-7 items-center gap-1 rounded-[4px] border px-2.5 text-[11px] font-medium transition ${
              newStudyOpen
                ? "border-[#ff7a2c] bg-[#23201e] text-[#ff7a2c]"
                : "border-[#333333] bg-[#202020] text-[#dddddd] hover:border-[#555555] hover:text-[#e8e8e8]"
            }`}
          >
            {newStudyOpen ? <X size={11} /> : <Plus size={11} />}
            New Study
          </button>

          <button
            type="button"
            data-testid="train-open-studies-btn"
            onClick={() => onOpenStudies(selectedRef || null)}
            className="inline-flex h-7 items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 text-[11px] font-medium text-[#aaaaaa] transition hover:border-[#555555] hover:text-[#e8e8e8]"
          >
            <Database size={11} />
            QA Studies &amp; Clips
            <ArrowRight size={10} />
          </button>
        </div>
      </div>

      {/* Inline "+ New Study" Drawer (Collapsed until clicked) */}
      {newStudyOpen && (
        <form
          onSubmit={handleCreateStudy}
          data-testid="train-new-study-form"
          className="flex flex-wrap items-end gap-2.5 rounded-[6px] border border-[#ff7a2c]/45 bg-[#23201e] px-4 py-3 text-[11px]"
        >
          <label className="min-w-[180px] flex-1">
            <span className="mb-1 block text-[10px] font-medium text-[#bbbbbb]">Study name</span>
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="e.g. desk-snap-gesture"
              className="w-full rounded-[4px] border border-[#333333] bg-[#171717] px-2.5 py-1.5 text-[11.5px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
            />
          </label>
          <label className="min-w-[260px] flex-[1.6]">
            <span className="mb-1 block text-[10px] font-medium text-[#bbbbbb]">
              What should this model recognize?
            </span>
            <input
              type="text"
              value={newQuestion}
              onChange={(e) => setNewQuestion(e.target.value)}
              placeholder="e.g. Detect crisp finger snaps without false firing on waving"
              className="w-full rounded-[4px] border border-[#333333] bg-[#171717] px-2.5 py-1.5 text-[11.5px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
            />
          </label>
          <button
            type="submit"
            disabled={creating}
            className="inline-flex h-[30px] items-center gap-1 rounded-[4px] bg-[#ff7a2c] px-3.5 text-[11px] font-semibold text-[#1d1d1d] transition hover:opacity-90 disabled:opacity-50"
          >
            <Sparkles size={11} />
            {creating ? "Creating…" : "Create Study"}
          </button>
          {createErr && <div className="w-full text-[10.5px] text-rose-300">{createErr}</div>}
        </form>
      )}

      {/* Calm 3-Step Visual Rhythm Cue */}
      <div className="grid grid-cols-1 gap-2 rounded-[6px] border border-[#2c2c2c] bg-[#1d1d1d] px-4 py-2.5 text-[11px] text-[#aaaaaa] sm:grid-cols-3">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#ff7a2c]/45 bg-[#23201e] font-mono text-[10px] font-semibold text-[#ff7a2c]">
            1
          </span>
          <span>
            <strong className="font-medium text-[#e8e8e8]">Capture or hold up</strong> a prop or gesture
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#333333] bg-[#242424] font-mono text-[10px] font-semibold text-[#dddddd]">
            2
          </span>
          <span>
            <strong className="font-medium text-[#e8e8e8]">Train locally</strong> in seconds on Apple Silicon
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#32b877]/45 bg-[#1f2622] font-mono text-[10px] font-semibold text-[#32b877]">
            3
          </span>
          <span>
            <strong className="font-medium text-[#e8e8e8]">Test live in Sandbox</strong> &amp; ship portable ONNX
          </span>
        </div>
      </div>

      {/* Unified 3-Gear Local Training Studio */}
      <TrainStudioPanel
        serviceUrl={serviceUrl}
        projectId={effectiveProjectId}
        surface={effectiveSurface}
        studyId={effectiveStudyId}
        initialGear={initialGear}
        onCreateStudy={() => setNewStudyOpen(true)}
        onTestInSandbox={(modelId, kind, featureProfile) =>
          onTestCustomModelInSandbox(effectiveProjectId, modelId, kind, featureProfile)
        }
        onOpenTeachInSandbox={(pid) => onOpenTeachInSandbox(pid)}
      />
    </div>
  );
}
