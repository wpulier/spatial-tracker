"use client";

/**
 * QA studies for one project, inside Studio › Powering (docs/QA_STUDIES.md).
 *
 * One row per study: is it ready for QA or still just raw footage, how its runs grade against gold,
 * and a link to its review page. Expanding a row lists the footage (with each clip's gold state and
 * labelling link), lets you add footage recorded outside the app, and shows the baseline command.
 */
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ExternalLink, Plus, Upload } from "lucide-react";
import { useSpatialTracker } from "./provider";
import {
  addFootageToStudy,
  clipPageUrl,
  createStudy,
  fetchProjectStudies,
  studyPageUrl,
  toStudyId,
  type StudyClipChip,
  type StudyReadinessState,
  type StudySummary,
} from "./datasets/studies-api";

const READINESS_STYLE: Record<StudyReadinessState, string> = {
  "needs-context": "border border-rose-400/35 bg-rose-500/12 text-rose-200",
  ready: "border border-[#32b877]/40 bg-[#32b877]/12 text-[#7ce2ad]",
  "needs-baseline": "border border-[#ff7a2c]/40 bg-[#23201e] text-[#ff7a2c]",
  "needs-gold": "border border-amber-400/35 bg-amber-500/12 text-amber-200",
  empty: "border border-[#333333] bg-[#202020] text-[#888888]",
};

const CHIP_STYLE: Record<StudyClipChip, string> = {
  GOLD: "border-[#32b877]/45 text-[#7ce2ad]",
  LABELLING: "border-amber-400/40 text-amber-200",
  RAW: "border-[#333333] text-[#888888]",
  INVALID: "border-rose-400/45 text-rose-300",
};

const inputCls =
  "rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2.5 py-1.5 text-[12px] text-[#e8e8e8] outline-none placeholder:text-[#666666] focus:border-[#ff7a2c]";
const buttonCls =
  "inline-flex items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-1.5 text-[11.5px] font-medium text-[#dddddd] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8] disabled:cursor-not-allowed disabled:opacity-40";

export function readinessOf(s: StudySummary): { state: StudyReadinessState; label: string } {
  if (s.readiness) return { state: s.readiness.state, label: s.readiness.label };
  if (!s.clipCount) return { state: "empty", label: "Empty" };
  return s.counts.VALID > 0 ? { state: "ready", label: "Ready for QA" } : { state: "needs-gold", label: "Needs gold" };
}

function gradeLine(s: StudySummary): string | null {
  const r = s.readiness;
  if (!r || (!r.best && !r.asRecorded)) return null;
  const parts = [];
  if (r.best) parts.push(`Best ${r.best.grade ?? "—"} (${r.best.mean})`);
  if (r.asRecorded) parts.push(`As recorded ${r.asRecorded.grade ?? "—"} (${r.asRecorded.mean})`);
  return parts.join(" · ");
}

function AddFootage({ study, serviceUrl, onDone }: { study: StudySummary; serviceUrl: string; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [mirror, setMirror] = useState<"" | "1" | "0">("");
  const [performed, setPerformed] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const submit = async () => {
    if (!file || !mirror) return;
    setBusy(true);
    setNote(null);
    const performedMap: Record<string, string> = {};
    for (const pair of performed.split(",")) {
      const [k, v] = pair.split("=").map((x) => x.trim());
      if (k && v) performedMap[k] = v;
    }
    const res = await addFootageToStudy(serviceUrl, {
      projectId: study.projectId,
      surface: study.surface,
      study: study.id,
      file,
      mirrorX: mirror === "1",
      performed: performedMap,
    });
    setBusy(false);
    setNote(res.ok ? `Added as ${res.datasetId}. Not gold yet: label it next.` : res.error || "Upload failed");
    if (res.ok) {
      setFile(null);
      onDone();
    }
  };

  return (
    <div className="space-y-2 rounded-[6px] border border-[#333333] bg-[#202020] p-3">
      <div className="text-[12px] font-medium text-white/70">Add footage recorded outside the app</div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="file"
          accept="video/*"
          aria-label={`Footage for ${study.title || study.id}`}
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="max-w-[240px] text-[11.5px] text-white/60 file:mr-2 file:rounded-full file:border-0 file:bg-white/[0.08] file:px-3 file:py-1 file:text-[11.5px] file:text-white/80"
        />
        <select aria-label="Was the footage mirrored?" value={mirror} onChange={(e) => setMirror(e.target.value as "" | "1" | "0")} className={inputCls}>
          <option value="" className="bg-[#242424]">Mirrored? (required)</option>
          <option value="1" className="bg-[#242424]">Mirrored (selfie view)</option>
          <option value="0" className="bg-[#242424]">Not mirrored</option>
        </select>
        <input
          aria-label="What was performed"
          placeholder="performed, e.g. select=pinch-down"
          value={performed}
          onChange={(e) => setPerformed(e.target.value)}
          className={`${inputCls} w-[230px]`}
        />
        <button type="button" disabled={!file || !mirror || busy} onClick={() => void submit()} className={buttonCls}>
          <Upload size={12} /> {busy ? "Uploading…" : "Add"}
        </button>
      </div>
      {note && <div className="text-[11.5px] text-white/55">{note}</div>}
    </div>
  );
}

/** What a new study starts with when it's created from a particular place (e.g. the Gym's current scenario). */
export interface NewStudyDefaults {
  surface?: string;
  kinds?: string[];
  defaultsTarget?: Record<string, string>;
  /** Shown above the form: what the new study will be tied to. */
  note?: string;
}

function NewStudyForm({
  projectId,
  surfaces,
  serviceUrl,
  onDone,
  defaults,
}: {
  projectId: string;
  surfaces: string[];
  serviceUrl: string;
  onDone: (id: string) => void;
  defaults?: NewStudyDefaults;
}) {
  const [title, setTitle] = useState("");
  const [question, setQuestion] = useState("");
  const [surface, setSurface] = useState(defaults?.surface ?? surfaces[0] ?? "app");
  const [kinds, setKinds] = useState((defaults?.kinds?.length ? defaults.kinds : ["select", "dismiss"]).join(", "));
  const [mode, setMode] = useState<"event_windows" | "frame_exact">("event_windows");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = toStudyId(title);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const res = await createStudy(serviceUrl, {
      projectId,
      surface: toStudyId(surface) || "app",
      id,
      title: title.trim(),
      question: question.trim(),
      labels: { mode, kinds: kinds.split(",").map((k) => k.trim().toLowerCase().replace(/\s+/g, "_")).filter(Boolean) },
      ...(defaults?.defaultsTarget ? { defaultsTarget: defaults.defaultsTarget } : {}),
      by: "Studio",
    });
    setBusy(false);
    if (res.ok) onDone(id);
    else setError(res.error || "Couldn't create the study");
  };

  return (
    <div className="space-y-2.5 rounded-[6px] border border-[#333333] bg-[#202020] p-3.5">
      <div className="text-[12.5px] font-semibold text-[#e8e8e8]">New study</div>
      {defaults?.note && <div className="text-[11px] text-[#888888]">{defaults.note}</div>}
      <div className="grid gap-2 sm:grid-cols-2">
        <input aria-label="Study title" placeholder="Title, e.g. Two hands, one cursor" value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} />
        <input aria-label="Screen" placeholder="Screen, e.g. motor" value={surface} onChange={(e) => setSurface(e.target.value)} className={inputCls} />
      </div>
      <input
        aria-label="Study question"
        placeholder="The question, e.g. With two hands up, which hand aims?"
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        className={`${inputCls} w-full`}
      />
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Label kinds" placeholder="label kinds, comma separated" value={kinds} onChange={(e) => setKinds(e.target.value)} className={`${inputCls} w-[260px]`} />
        <select aria-label="Label mode" value={mode} onChange={(e) => setMode(e.target.value as "event_windows" | "frame_exact")} className={inputCls}>
          <option value="event_windows" className="bg-[#242424]">IN/OUT windows</option>
          <option value="frame_exact" className="bg-[#242424]">Frame by frame</option>
        </select>
        <button type="button" disabled={!id || question.trim().length < 8 || busy} onClick={() => void submit()} className={buttonCls}>
          {busy ? "Creating…" : `Create ${id || "study"}`}
        </button>
      </div>
      {error && <div className="text-[11.5px] text-rose-300">{error}</div>}
    </div>
  );
}

export function StudiesSection({
  projectId,
  title = "QA Studies",
  blurb = "One question per study, answered with real footage. A recording counts once a person locks its gold labels.",
  newStudyDefaults,
  onCreated,
  filter,
  rowExtra,
}: {
  projectId: string;
  title?: string;
  blurb?: string;
  newStudyDefaults?: NewStudyDefaults;
  onCreated?: (studyId: string) => void;
  /** Show only some studies (e.g. the Gym zone: the ones for the scenario on stage). */
  filter?: (s: StudySummary) => boolean;
  /** Extra controls at the end of a row (e.g. "Record here"). */
  rowExtra?: (s: StudySummary) => ReactNode;
}) {
  const tracker = useSpatialTracker();
  const [studies, setStudies] = useState<StudySummary[] | null | "unsupported">(null);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!tracker.serviceConnected) return;
    let cancelled = false;
    fetchProjectStudies(tracker.serviceUrl, projectId).then((list) => {
      if (!cancelled) setStudies(list === null ? "unsupported" : list);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, tracker.serviceConnected, tracker.serviceUrl, tracker.qaRevision, reload]);

  const list = (Array.isArray(studies) ? studies : []).filter((s) => !filter || filter(s));
  const surfaces = [...new Set(list.map((s) => s.surface))];

  return (
    <div className="space-y-2.5" data-testid="studies-section">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div>
          <div className="text-[12px] font-medium text-white/55">{title}</div>
          <div className="text-[11px] text-white/38">{blurb}</div>
        </div>
        {tracker.serviceConnected && studies !== "unsupported" && (
          <button type="button" onClick={() => setCreating((v) => !v)} className={buttonCls}>
            <Plus size={12} /> New study
          </button>
        )}
      </div>

      {!tracker.serviceConnected ? (
        <div className="rounded-[6px] border border-[#333333] bg-[#202020] px-3.5 py-3 text-[12px] text-[#888888]">
          Start the hub to see this project's studies.
        </div>
      ) : studies === "unsupported" ? (
        <div className="rounded-[6px] border border-[#333333] bg-[#202020] px-3.5 py-3 text-[12px] text-[#888888]">
          This hub predates QA studies. Restart it on a newer spatial-tracker build.
        </div>
      ) : (
        <>
          {creating && (
            <NewStudyForm
              projectId={projectId}
              surfaces={surfaces}
              serviceUrl={tracker.serviceUrl}
              defaults={newStudyDefaults}
              onDone={(id) => {
                setCreating(false);
                setReload((n) => n + 1);
                onCreated?.(id);
              }}
            />
          )}
          <div className="divide-y divide-[#2c2c2c] overflow-hidden rounded-[6px] border border-[#333333] bg-[#202020]">
            {studies === null && <div className="px-3.5 py-3 text-[12px] text-[#777777]">Loading studies…</div>}
            {Array.isArray(studies) && list.length === 0 && (
              <div className="px-3.5 py-3 text-[12px] text-[#888888]">No studies yet. Create one, or record into one from the app.</div>
            )}
            {list.map((s) => {
              const r = readinessOf(s);
              const grades = gradeLine(s);
              const raw = (s.clips || []).filter((c) => c.chip === "RAW" || c.chip === "LABELLING").length;
              const isOpen = open === `${s.surface}/${s.id}`;
              return (
                <div key={`${s.surface}/${s.id}`} data-testid={`study-row-${s.id}`}>
                  <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
                    <button
                      type="button"
                      onClick={() => setOpen(isOpen ? null : `${s.surface}/${s.id}`)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-semibold text-[#e8e8e8]">{s.title || s.id}</span>
                        <span className={`rounded-[4px] px-2 py-0.5 font-mono text-[10px] font-medium ${READINESS_STYLE[r.state]}`}>{r.label}</span>
                        <span className="font-mono text-[10px] text-[#777777]">{s.surface}</span>
                      </div>
                      <div className="mt-0.5 line-clamp-2 text-[11.5px] text-[#888888]">{s.question}</div>
                      <div className="mt-1 font-mono text-[10.5px] text-[#aaaaaa]">
                        {s.counts.VALID} gold · {raw} not gold yet{s.counts.INVALID ? ` · ${s.counts.INVALID} invalid` : ""}
                        {grades ? ` · ${grades}` : ""}
                        {s.openRequests.length ? ` · ${s.openRequests.length} footage request(s) open` : ""}
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5">
                      {rowExtra?.(s)}
                      <a
                        href={studyPageUrl(tracker.serviceUrl, s)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-7 items-center gap-1 rounded-[4px] bg-[#ff7a2c] px-2.5 text-[11px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
                      >
                        Open <ExternalLink size={11} />
                      </a>
                      <button
                        type="button"
                        aria-label={isOpen ? "Hide footage" : "Show footage"}
                        onClick={() => setOpen(isOpen ? null : `${s.surface}/${s.id}`)}
                        className="rounded-[4px] p-1 text-[#888888] hover:bg-[#2c2c2c] hover:text-[#e8e8e8]"
                      >
                        <ChevronDown size={15} className={isOpen ? "rotate-180 transition" : "transition"} />
                      </button>
                    </div>
                  </div>
                  {isOpen && (
                    <div className="space-y-3 border-t border-[#2c2c2c] bg-[#1c1c1c] px-3.5 py-3">
                      {s.readiness?.next && <div className="text-[11.5px] text-[#bbbbbb]">Next: {s.readiness.next}</div>}
                      {(s.arena || []).length > 0 && (
                        <div className="rounded-[4px] border border-[#333333] bg-[#202020] px-3 py-2" data-testid={`study-arena-${s.id}`}>
                          <div className="mb-1 text-[11px] font-semibold text-[#dddddd]">
                            {s.readiness?.arenaReady ? "A good arena for QA" : "Not a good arena for QA yet"}
                          </div>
                          {(s.arena || []).map((i) => (
                            <div key={i.id} className="flex gap-2 text-[11px]">
                              <span className={i.ok ? "text-[#32b877]" : i.required ? "text-rose-300" : "text-amber-300"}>{i.ok ? "✓" : i.required ? "✗" : "!"}</span>
                              <span className={i.ok ? "text-[#888888]" : "text-[#dddddd]"}>
                                {i.label}
                                {!i.ok && i.next ? <span className="text-[#777777]"> · {i.next}</span> : null}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="space-y-1.5">
                        {(s.clips || []).length === 0 && <div className="text-[11.5px] text-[#777777]">No footage in this study yet.</div>}
                        {(s.clips || []).map((c) => (
                          <div key={c.id} className="flex flex-wrap items-center gap-2 text-[11.5px]">
                            <span className={`rounded-[3px] border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold ${CHIP_STYLE[c.chip]}`}>{c.chip}</span>
                            <span className="min-w-0 truncate text-[#dddddd]">{c.title}</span>
                            {c.asRecordedGrade && <span className="font-mono text-[10.5px] text-[#888888]">as recorded {c.asRecordedGrade}</span>}
                            {(c.contextMissing || []).length > 0 && (
                              <span className="text-[10.5px] text-rose-300/90">not said: {(c.contextMissing || []).map((k) => (k === "goal" ? "what you were trying" : "what felt wrong")).join(", ")}</span>
                            )}
                            <span className="ml-auto flex gap-3 font-mono text-[10.5px]">
                              {c.chip !== "GOLD" && c.chip !== "INVALID" && (
                                <a className="text-[#ff7a2c] hover:underline" href={clipPageUrl(tracker.serviceUrl, c.id).replace(/\/page$/, "/label")} target="_blank" rel="noreferrer">
                                  Label
                                </a>
                              )}
                              <a className="text-[#aaaaaa] hover:text-[#e8e8e8]" href={clipPageUrl(tracker.serviceUrl, c.id)} target="_blank" rel="noreferrer">
                                Review
                              </a>
                            </span>
                          </div>
                        ))}
                      </div>
                      {s.openRequests.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11.5px] font-medium text-white/60">Footage this study is asking for</div>
                          {s.openRequests.map((q) => (
                            <div key={q.id} className="text-[11.5px] text-white/50">
                              <span className="font-mono text-white/35">{q.id}</span> {q.ask}
                            </div>
                          ))}
                        </div>
                      )}
                      <AddFootage study={s} serviceUrl={tracker.serviceUrl} onDone={() => setReload((n) => n + 1)} />
                      {r.state !== "empty" && (
                        <div className="text-[11px] text-white/40">
                          Baseline for footage without a run (in spatial-tracker):{" "}
                          <code className="select-all text-white/60">
                            node scripts/eval-footage.mjs --study {s.projectId}/{s.surface}/{s.id} --baseline --goal &lt;app&gt;/qa/{s.surface}.goal.json
                          </code>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
