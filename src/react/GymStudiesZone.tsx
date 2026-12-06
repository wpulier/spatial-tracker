"use client";

/**
 * Minimalist Gym Studies panel (below the Gym stage):
 * - Quiet header ("Studies", optional collapsed "N local changes" indicator, subtle "+ New")
 * - Compact single-line rows: clicking a row selects it as the active recording target (synced live
 *   with the Stage Record Bar above); tiny icon buttons open the full study page or expand clips/requests.
 */
import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, ChevronDown, Plus, Upload } from "lucide-react";
import { createFactoryDefaultsState } from "../core/defaults-store";
import {
  getGymRecordTarget,
  gymContextKey,
  gymLabelKinds,
  setGymRecordTarget,
  studyBelongsToGymContext,
  subscribeGymRecordTarget,
  toGymStudyId,
  unshippedDefaults,
  GYM_PROJECT_ID,
  GYM_SURFACE,
} from "../core/gym-study";
import { getOrFallbackGymScenario } from "../gym";
import { useSpatialTracker } from "./provider";
import {
  addFootageToStudy,
  clipPageUrl,
  createStudy,
  fetchProjectStudies,
  studyPageUrl,
  toStudyId,
  type StudyClipChip,
  type StudySummary,
} from "./datasets/studies-api";

const CHIP_TONE: Record<StudyClipChip, string> = {
  GOLD: "bg-[#363636] text-[#e8e8e8]",
  LABELLING: "bg-[#d29922]/15 text-[#e6b450]",
  RAW: "bg-[#2e2e2e] text-[#888888]",
  INVALID: "bg-rose-500/15 text-rose-300",
};

function InlineUploadRow({
  study,
  serviceUrl,
  onDone,
  onClose,
}: {
  study: StudySummary;
  serviceUrl: string;
  onDone: () => void;
  onClose: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [mirror, setMirror] = useState<"1" | "0" | "">("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const submit = async () => {
    if (!file || !mirror) return;
    setBusy(true);
    setMsg(null);
    const res = await addFootageToStudy(serviceUrl, {
      projectId: study.projectId,
      surface: study.surface,
      study: study.id,
      file,
      mirrorX: mirror === "1",
      performed: {},
    });
    setBusy(false);
    if (res.ok) {
      setFile(null);
      onDone();
      onClose();
    } else {
      setMsg(res.error || "Upload failed");
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-[6px] border border-[#333333] bg-[#202020] px-2.5 py-2 text-[11px]">
      <input
        type="file"
        accept="video/*"
        aria-label={`Upload clip for ${study.title || study.id}`}
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        className="max-w-[210px] text-[11px] text-[#888888] file:mr-2 file:rounded-[4px] file:border file:border-[#333333] file:bg-[#2a2a2a] file:px-2 file:py-0.5 file:text-[10.5px] file:text-[#e8e8e8]"
      />
      <select
        aria-label="Was the footage mirrored?"
        value={mirror}
        onChange={(e) => setMirror(e.target.value as "" | "1" | "0")}
        className="h-[26px] rounded-[6px] border border-[#333333] bg-[#242424] px-2 text-[11px] text-[#e8e8e8] outline-none"
      >
        <option value="">Mirrored?</option>
        <option value="1">Mirrored</option>
        <option value="0">Not mirrored</option>
      </select>
      <button
        type="button"
        disabled={!file || !mirror || busy}
        onClick={() => void submit()}
        className="inline-flex h-[26px] items-center gap-1 rounded-[6px] border border-[#484848] bg-[#3a3a3a] px-2.5 text-[11px] font-medium text-[#e8e8e8] hover:bg-[#444444] disabled:opacity-40"
      >
        <Upload size={10} /> {busy ? "Uploading…" : "Add"}
      </button>
      <button
        type="button"
        onClick={onClose}
        className="ml-auto text-[11px] text-[#888888] hover:text-[#e8e8e8]"
      >
        Cancel
      </button>
      {msg && <span className="w-full text-[10.5px] text-rose-300">{msg}</span>}
    </div>
  );
}

export function GymStudiesZone({ scenarioId, contextTitle }: { scenarioId: string; contextTitle: string }) {
  const tracker = useSpatialTracker();
  const session = tracker.session;
  const key = gymContextKey(session, scenarioId);
  const [target, setTarget] = useState<string | null>(() => getGymRecordTarget(key));
  const [studies, setStudies] = useState<StudySummary[] | null | "unsupported">(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [uploadingFor, setUploadingFor] = useState<string | null>(null);
  const [showChanges, setShowChanges] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newQuestion, setNewQuestion] = useState("");
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    setTarget(getGymRecordTarget(key));
    return subscribeGymRecordTarget(() => setTarget(getGymRecordTarget(key)));
  }, [key]);

  useEffect(() => {
    if (!tracker.serviceConnected) return;
    let alive = true;
    void fetchProjectStudies(tracker.serviceUrl, GYM_PROJECT_ID).then((list) => {
      if (alive) setStudies(list === null ? "unsupported" : list);
    });
    return () => {
      alive = false;
    };
  }, [tracker.serviceConnected, tracker.serviceUrl, tracker.qaRevision, reload]);

  const defaultsTarget = useMemo((): ({ kind: string } & Record<string, string>) | null => {
    if (session.mode === "gym-solo" && session.soloCategoryId) {
      return { kind: "gym-solo", categoryId: String(session.soloCategoryId), scenarioId };
    }
    if (session.mode === "gym-stack" && session.activeStackId) {
      return { kind: "gym-stack", stackId: session.activeStackId, scenarioId };
    }
    return null;
  }, [session.mode, session.soloCategoryId, session.activeStackId, scenarioId]);

  const unshipped = useMemo(
    () =>
      defaultsTarget
        ? unshippedDefaults(
            tracker.defaults,
            createFactoryDefaultsState(),
            defaultsTarget,
            getOrFallbackGymScenario(scenarioId).soloActionBindings as Record<string, unknown> | undefined,
          )
        : [],
    [tracker.defaults, defaultsTarget, scenarioId],
  );

  if (!key || !defaultsTarget) return null;

  const ownStudy = toGymStudyId(defaultsTarget.kind === "gym-stack" ? defaultsTarget.stackId : scenarioId);
  const activeStudyId = target || ownStudy;
  const list = (Array.isArray(studies) ? studies : []).filter((s) =>
    studyBelongsToGymContext(s, session, scenarioId),
  );

  const choose = (id: string | null) => {
    const next = id && id !== ownStudy ? id : null;
    setGymRecordTarget(key, next);
    setTarget(next);
  };

  const handleCreate = async () => {
    const id = toStudyId(newTitle);
    if (!id || newQuestion.trim().length < 6) return;
    setCreatingBusy(true);
    setCreateErr(null);
    const res = await createStudy(tracker.serviceUrl, {
      projectId: GYM_PROJECT_ID,
      surface: GYM_SURFACE,
      id,
      title: newTitle.trim(),
      question: newQuestion.trim(),
      labels: { mode: "event_windows", kinds: gymLabelKinds(session.actionBindings) },
      defaultsTarget,
      by: "Studio",
    });
    setCreatingBusy(false);
    if (res.ok) {
      setCreating(false);
      setNewTitle("");
      setNewQuestion("");
      setReload((n) => n + 1);
      choose(id);
    } else {
      setCreateErr(res.error || "Couldn't create study");
    }
  };

  return (
    <section
      className="mt-3 rounded-[10px] border border-[#333333] bg-[#242424] px-3.5 py-3"
      data-testid="gym-studies-zone"
      aria-label={`Studies for ${contextTitle}`}
    >
      {/* Quiet Header */}
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[12px] font-medium tracking-[-0.01em] text-[#e8e8e8]">Studies</h2>
        <div className="flex items-center gap-2">
          {unshipped.length > 0 && (
            <button
              type="button"
              data-testid="gym-unshipped"
              aria-expanded={showChanges}
              onClick={() => setShowChanges((v) => !v)}
              title="Local saved defaults that differ from factory defaults"
              className="inline-flex items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-[11px] text-[#888888] transition hover:bg-[#282828] hover:text-[#e8e8e8]"
            >
              <span className="h-[6px] w-[6px] shrink-0 rounded-full bg-[#d29922]" aria-hidden="true" />
              {unshipped.length} local {unshipped.length === 1 ? "change" : "changes"}
            </button>
          )}
          {tracker.serviceConnected && studies !== "unsupported" && (
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              className="inline-flex h-[26px] items-center gap-1 rounded-[6px] border border-[#333333] bg-[#2a2a2a] px-2.5 text-[11px] font-medium text-[#e8e8e8] transition hover:border-[#464646] hover:bg-[#3a3a3a]"
            >
              <Plus size={11} />
              New
            </button>
          )}
        </div>
      </div>

      {/* On-demand quiet local-changes drawer */}
      {showChanges && unshipped.length > 0 && (
        <div className="mt-2 rounded-[8px] border border-[#333333] bg-[#202020] px-3 py-2 text-[11px] text-[#aaaaaa]">
          <div className="mb-1 text-[#cccccc]">Saved locally (not yet in factory defaults)</div>
          <ul className="space-y-0.5 font-mono text-[10.5px] text-[#888888]">
            {unshipped.slice(0, 8).map((c) => (
              <li key={c.path} className="truncate">
                {c.path}: {JSON.stringify(c.factory)} → {JSON.stringify(c.saved)}
              </li>
            ))}
            {unshipped.length > 8 && <li>+{unshipped.length - 8} more</li>}
          </ul>
        </div>
      )}

      {/* On-demand compact New Study form */}
      {creating && (
        <div className="mt-2.5 space-y-2 rounded-[8px] border border-[#333333] bg-[#202020] p-2.5">
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              aria-label="Study title"
              placeholder="Title (e.g. Select and drag)"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              className="h-[30px] rounded-[6px] border border-[#333333] bg-[#242424] px-2.5 text-[11.5px] text-[#e8e8e8] outline-none placeholder:text-[#666666] focus:border-[#4a4a4a]"
            />
            <input
              aria-label="Study question"
              placeholder="What should work here?"
              value={newQuestion}
              onChange={(e) => setNewQuestion(e.target.value)}
              className="h-[30px] rounded-[6px] border border-[#333333] bg-[#242424] px-2.5 text-[11.5px] text-[#e8e8e8] outline-none placeholder:text-[#666666] focus:border-[#4a4a4a]"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            {createErr && <span className="mr-auto text-[11px] text-rose-300">{createErr}</span>}
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="rounded-[6px] px-2 py-1 text-[11px] text-[#888888] hover:text-[#e8e8e8]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!toStudyId(newTitle) || newQuestion.trim().length < 6 || creatingBusy}
              onClick={() => void handleCreate()}
              className="h-[26px] rounded-[6px] border border-[#484848] bg-[#3a3a3a] px-2.5 text-[11px] font-medium text-[#e8e8e8] hover:bg-[#444444] disabled:opacity-40"
            >
              {creatingBusy ? "Creating…" : "Create"}
            </button>
          </div>
        </div>
      )}

      {/* Study Rows */}
      <div className="mt-2.5 space-y-2">
        {!tracker.serviceConnected ? (
          <div className="rounded-[8px] border border-[#333333] bg-[#202020] px-3 py-2.5 text-[11.5px] text-[#888888]">
            Connect the hub to view studies.
          </div>
        ) : studies === "unsupported" ? (
          <div className="rounded-[8px] border border-[#333333] bg-[#202020] px-3 py-2.5 text-[11.5px] text-[#888888]">
            Hub predates QA studies.
          </div>
        ) : studies === null ? (
          <div className="px-1 py-1 text-[11.5px] text-[#666666]">Loading…</div>
        ) : list.length === 0 ? (
          <div className="rounded-[8px] border border-dashed border-[#333333] px-3 py-2.5 text-[11.5px] text-[#888888]">
            No studies yet — press Record or click + New.
          </div>
        ) : (
          list.map((s) => {
            const isActive = s.id === activeStudyId;
            const isExpanded = expandedId === s.id;
            const reqs = s.openRequests ?? [];
            const bestGrade = s.readiness?.best?.grade ?? s.readiness?.asRecorded?.grade ?? null;
            const clips = s.clips ?? [];

            return (
              <article
                key={s.id}
                data-testid={`gym-study-row-${s.id}`}
                data-active={isActive ? "true" : "false"}
                className={`overflow-hidden rounded-[10px] border transition ${
                  isActive
                    ? "border-[#4a4a4a] bg-[#2a2a2a]"
                    : "border-[#383838] bg-[#282828] hover:border-[#444444]"
                }`}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => choose(s.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      choose(s.id);
                    }
                  }}
                  title={s.question || s.title || s.id}
                  className="relative flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5"
                >
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-2 left-0 top-2 w-[2px] rounded-[2px] bg-[#ff7a2c]"
                    />
                  )}
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className={`inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full border transition ${
                        isActive ? "border-[#ff7a2c]" : "border-[#555555]"
                      }`}
                    >
                      {isActive && <span className="h-[6px] w-[6px] rounded-full bg-[#ff7a2c]" />}
                    </span>
                    <span className="truncate text-[12px] font-medium tracking-[-0.01em] text-[#e8e8e8]">
                      {s.title || s.id}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    <div className="flex items-center gap-1.5 text-[11px] tabular-nums text-[#888888]">
                      <span>{s.counts.VALID} gold</span>
                      {bestGrade && (
                        <>
                          <span className="text-[#4a4a4a]">·</span>
                          <span>Best {bestGrade}</span>
                        </>
                      )}
                      {reqs.length > 0 && (
                        <span className="ml-0.5 rounded-[4px] bg-[#ff7a2c]/12 px-1.5 py-[2px] text-[10px] font-medium text-[#ff7a2c]">
                          {reqs[0].id}
                          {reqs.length > 1 ? ` +${reqs.length - 1}` : ""}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-0.5">
                      <a
                        href={studyPageUrl(tracker.serviceUrl, s)}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        title="Open full study page"
                        aria-label={`Open ${s.title || s.id}`}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] text-[#888888] transition hover:bg-white/[0.06] hover:text-[#e8e8e8]"
                      >
                        <ArrowUpRight size={13} />
                      </a>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedId(isExpanded ? null : s.id);
                        }}
                        title={isExpanded ? "Collapse" : "Show clips & requests"}
                        aria-label={isExpanded ? "Hide clips" : "Show clips"}
                        aria-expanded={isExpanded}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] text-[#888888] transition hover:bg-white/[0.06] hover:text-[#e8e8e8]"
                      >
                        <ChevronDown
                          size={13}
                          className={`transition-transform duration-150 ${isExpanded ? "rotate-180" : ""}`}
                        />
                      </button>
                    </div>
                  </div>
                </div>

                {isExpanded && (
                  <div className="space-y-1.5 border-t border-[#333333] bg-[#232323] py-2 pl-9 pr-3">
                    {clips.length === 0 ? (
                      <div className="text-[11px] text-[#666666]">No clips yet.</div>
                    ) : (
                      clips.map((c) => (
                        <div
                          key={c.id}
                          className="flex items-center justify-between gap-2 rounded-[6px] border border-[#333333] bg-[#292929] px-2 py-1.5 text-[11px]"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={`shrink-0 rounded-[3px] px-1.5 py-[2px] text-[9px] font-semibold tracking-[0.04em] ${CHIP_TONE[c.chip]}`}
                            >
                              {c.chip}
                            </span>
                            <span className="truncate tabular-nums text-[#e8e8e8]">{c.title || c.id}</span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2.5 text-[10.5px] text-[#888888]">
                            {c.asRecordedGrade && <span>Grade {c.asRecordedGrade}</span>}
                            {c.chip !== "GOLD" && c.chip !== "INVALID" && (
                              <a
                                href={clipPageUrl(tracker.serviceUrl, c.id).replace(/\/page$/, "/label")}
                                target="_blank"
                                rel="noreferrer"
                                className="text-[#cccccc] hover:text-white"
                              >
                                Label
                              </a>
                            )}
                            <a
                              href={clipPageUrl(tracker.serviceUrl, c.id)}
                              target="_blank"
                              rel="noreferrer"
                              className="hover:text-[#e8e8e8]"
                            >
                              Review
                            </a>
                          </div>
                        </div>
                      ))
                    )}

                    {reqs.map((r) => (
                      <div
                        key={r.id}
                        className="flex items-center justify-between gap-2 rounded-[6px] border border-dashed border-[#3d3d3d] px-2 py-1.5 text-[11px]"
                      >
                        <div className="flex min-w-0 items-center gap-2 text-[#888888]">
                          <strong className="shrink-0 font-medium text-[#e8e8e8]">{r.id}</strong>
                          <span className="truncate" title={r.ask}>
                            {r.ask}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setUploadingFor(uploadingFor === s.id ? null : s.id)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[11px] font-medium text-[#888888] transition hover:bg-white/[0.06] hover:text-[#e8e8e8]"
                        >
                          <Upload size={11} />
                          Upload
                        </button>
                      </div>
                    ))}

                    {reqs.length === 0 && (
                      <div className="flex justify-end pt-0.5">
                        <button
                          type="button"
                          onClick={() => setUploadingFor(uploadingFor === s.id ? null : s.id)}
                          className="inline-flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[11px] font-medium text-[#888888] transition hover:bg-white/[0.06] hover:text-[#e8e8e8]"
                        >
                          <Upload size={11} />
                          Upload clip
                        </button>
                      </div>
                    )}

                    {uploadingFor === s.id && (
                      <InlineUploadRow
                        study={s}
                        serviceUrl={tracker.serviceUrl}
                        onDone={() => setReload((n) => n + 1)}
                        onClose={() => setUploadingFor(null)}
                      />
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
