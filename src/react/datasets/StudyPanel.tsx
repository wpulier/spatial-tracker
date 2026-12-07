/**
 * A study, for the person (Studio's Studies tab, right side):
 * - 6-step QA loop progress + clear "Next step" callout
 * - Goal & Issues in the person's words
 * - Blind-safe Experiments & Results summary (strictly hidden until ≥1 clip has locked gold labels)
 * - Footage requests & clips with direct `Label` links on non-gold recordings
 */
import { ArrowRight, Check, Cpu, ExternalLink, FlaskConical, ShieldCheck, Video } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchStudyRecord, studyRecordLink, type StudyRecord } from "./studies-api";

export interface StudyPanelProps {
  serviceUrl: string;
  studyRef: string;
  onSelectVideo: (id: string) => void;
  onOpenTrain?: () => void;
}

export function StudyPanel({ serviceUrl, studyRef, onSelectVideo, onOpenTrain }: StudyPanelProps) {
  const [rec, setRec] = useState<StudyRecord | null>(null);
  useEffect(() => {
    let alive = true;
    setRec(null);
    void fetchStudyRecord(serviceUrl, studyRef).then((r) => alive && setRec(r));
    return () => {
      alive = false;
    };
  }, [serviceUrl, studyRef]);

  if (!rec) {
    return (
      <div className="grid min-h-[280px] place-items-center rounded-[6px] border border-[#333333] bg-[#242424] text-xs text-[#888888]">
        Loading the study…
      </div>
    );
  }

  const base = serviceUrl.replace(/\/+$/, "");
  const pains = rec.feel?.pains?.length
    ? rec.feel.pains.map((p) => p.text)
    : rec.clips.map((c) => c.context?.feelsWrong).filter((x): x is string => Boolean(x));
  const gym = Boolean(rec.study.defaultsTarget);
  const open = rec.requests.filter((r) => r.state === "open");
  const page = `${base}/api/studies/${studyRef}/index.html`;

  const loopSteps = rec.loop ?? [];
  const currentStep = loopSteps.find((s) => s.current) ?? loopSteps.find((s) => s.state === "you") ?? null;
  const goldClips =
    rec.readiness?.goldClips ??
    rec.counts?.VALID ??
    rec.clips.filter((c) => c.status.status === "VALID").length;
  const activeExperiments = (rec.experiments ?? []).filter((e) => !e.withdrawn);
  const hasLockedGold = goldClips > 0;

  const sectionLabel = "font-mono text-[10px] font-medium uppercase tracking-wider text-[#777777]";

  return (
    <div
      data-testid="study-panel"
      className="space-y-5 rounded-[6px] border border-[#333333] bg-[#242424] p-5 text-[#dddddd]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#2c2c2c] pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[18px] font-semibold leading-tight text-[#e8e8e8]">
              {rec.study.title || rec.study.id}
            </h2>
            {rec.readiness && (
              <span
                className={`inline-flex items-center gap-1 rounded-[4px] border px-2 py-0.5 font-mono text-[10px] ${
                  rec.readiness.state === "ready"
                    ? "border-[#32b877]/45 bg-[#32b877]/12 text-[#7ce2ad]"
                    : rec.readiness.state === "needs-context"
                      ? "border-rose-400/40 bg-rose-500/10 text-rose-200"
                      : "border-amber-400/40 bg-amber-500/10 text-amber-200"
                }`}
              >
                {rec.readiness.label}
              </span>
            )}
          </div>
          <p className="mt-1.5 max-w-[54em] text-[13px] leading-relaxed text-[#cccccc]">
            {rec.study.question}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {onOpenTrain && (
            <button
              type="button"
              data-testid="study-open-train-btn"
              onClick={onOpenTrain}
              className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-1.5 text-[11px] font-medium text-[#dddddd] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
            >
              <Cpu size={11} className="text-[#ff7a2c]" />
              Train on this Study
              <ArrowRight size={11} />
            </button>
          )}
          <a
            href={`${page}#system`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-1.5 text-[11px] font-medium text-[#aaaaaa] transition hover:border-[#555555] hover:text-[#e8e8e8]"
          >
            System <ExternalLink size={11} />
          </a>
        </div>
      </div>

      {/* 6-Step QA Loop Strip + Plain-English Next Action */}
      {loopSteps.length > 0 && (
        <section data-testid="study-loop-strip" className="space-y-2">
          <div className={sectionLabel}>QA Study Loop</div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
            {loopSteps.map((st) => {
              const isDone = st.state === "done";
              const isYou = st.state === "you";
              const isCurrent = st.current;
              return (
                <div
                  key={st.id || `${st.label}-${st.n}`}
                  title={st.detail || st.todo || undefined}
                  className={`rounded-[4px] border px-2 py-1.5 text-[10.5px] ${
                    isCurrent
                      ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                      : isDone
                        ? "border-[#32b877]/35 bg-[#1f2622] text-[#dddddd]"
                        : "border-[#2c2c2c] bg-[#202020] text-[#888888]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 font-mono text-[9.5px]">
                    <span>{st.n}. {st.label}</span>
                    {isDone ? (
                      <Check size={10} className="shrink-0 text-[#32b877]" />
                    ) : isYou ? (
                      <span className="h-1.5 w-1.5 rounded-full bg-[#ff7a2c]" />
                    ) : null}
                  </div>
                  <div
                    className={`mt-0.5 truncate text-[9.5px] ${
                      isYou ? "text-[#ff7a2c]" : isDone ? "text-[#7ce2ad]" : "text-[#777777]"
                    }`}
                  >
                    {isDone ? "Done" : isYou ? "Your turn" : st.state === "agent" ? "Agent" : "Waiting"}
                  </div>
                </div>
              );
            })}
          </div>
          {(currentStep?.todo || rec.readiness?.next) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[#333333] bg-[#202020] px-3 py-2 text-[11.5px]">
              <span className="text-[#dddddd]">
                <strong className="font-semibold text-[#ff7a2c]">Next: </strong>
                {currentStep?.todo || rec.readiness?.next}
              </span>
              {currentStep?.href && (
                <a
                  href={`${page}${currentStep.href}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px] text-[#ff7a2c] hover:underline"
                >
                  Open step <ExternalLink size={10} />
                </a>
              )}
            </div>
          )}
        </section>
      )}

      {/* Blind-Safe Experiments & Results Card */}
      <section data-testid="study-experiments-summary" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className={sectionLabel}>Experiments &amp; Grades</span>
          <a
            href={page}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-mono text-[10px] text-[#aaaaaa] hover:text-[#ff7a2c]"
          >
            Full report <ExternalLink size={10} />
          </a>
        </div>

        {!hasLockedGold ? (
          <div className="flex items-center gap-2 rounded-[4px] border border-[#333333] bg-[#202020] px-3 py-2.5 text-[11.5px] text-[#999999]">
            <ShieldCheck size={13} className="shrink-0 text-[#777777]" />
            <span>
              Blind gold pass active — experiment scores stay hidden until at least one recording has locked gold labels.
            </span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-[#333333] bg-[#202020] px-3 py-2.5 text-[11.5px]">
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
              <span className="inline-flex items-center gap-1 text-[#7ce2ad]">
                <FlaskConical size={11} />
                {activeExperiments.length} experiment{activeExperiments.length === 1 ? "" : "s"}
              </span>
              <span className="text-[#555555]">·</span>
              <span className="text-[#bbbbbb]">
                {goldClips} gold clip{goldClips === 1 ? "" : "s"}
              </span>
              {rec.readiness?.best && (
                <>
                  <span className="text-[#555555]">·</span>
                  <span className="rounded-[3px] border border-[#32b877]/45 bg-[#32b877]/12 px-1.5 py-0.5 text-[#7ce2ad]">
                    Best {rec.readiness.best.grade ?? "—"} ({rec.readiness.best.mean})
                  </span>
                </>
              )}
              {rec.readiness?.asRecorded && (
                <span className="rounded-[3px] border border-[#333333] bg-[#242424] px-1.5 py-0.5 text-[#aaaaaa]">
                  As recorded {rec.readiness.asRecorded.grade ?? "—"} ({rec.readiness.asRecorded.mean})
                </span>
              )}
            </div>
            <a
              href={page}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#242424] px-2.5 py-1 text-[10.5px] font-medium text-[#e8e8e8] transition hover:border-[#ff7a2c]"
            >
              View Experiments <ExternalLink size={10} />
            </a>
          </div>
        )}
      </section>

      {/* Issues in the Person's Words */}
      <section>
        <div className={sectionLabel}>Issues Reported</div>
        {pains.length ? (
          <ul className="mt-1.5 max-w-[54em] list-disc space-y-1 pl-5 text-[12.5px] leading-relaxed text-[#cccccc]">
            {pains.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[12px] text-[#777777]">
            Recorded notes appear here after you capture a take and note what felt off.
          </p>
        )}
      </section>

      {/* Footage Requests + Clips with Direct Label Links */}
      <section className="space-y-2.5">
        <div className={sectionLabel}>Footage ({rec.clips.length})</div>
        {open.map((r) => (
          <div
            key={r.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[#ff7a2c]/40 bg-[#23201e] p-3"
          >
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold text-[#e8e8e8]">Record {r.id}</div>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-[#bbbbbb]">{r.ask}</p>
            </div>
            {gym && (
              <a
                href={studyRecordLink(studyRef, r.id)}
                className="shrink-0 rounded-[4px] bg-[#ff7a2c] px-3 py-1.5 text-[11.5px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
              >
                Record
              </a>
            )}
          </div>
        ))}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {rec.clips.map((c) => {
            const isGold = c.status.status === "VALID";
            const isInvalid = c.status.status === "INVALID";
            return (
              <div
                key={c.id}
                className="flex items-center gap-2 rounded-[6px] border border-[#333333] bg-[#202020] p-2.5 transition hover:border-[#555555]"
              >
                <button
                  type="button"
                  onClick={() => onSelectVideo(c.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <Video size={13} className="shrink-0 text-[#777777]" />
                  <span className="line-clamp-1 flex-1 text-[12px] font-medium text-[#e8e8e8]">
                    {c.title}
                  </span>
                </button>
                <span
                  className={`shrink-0 font-mono text-[10px] ${
                    isGold ? "text-[#7ce2ad]" : isInvalid ? "text-rose-300" : "text-amber-200/85"
                  }`}
                >
                  {isGold ? "Gold" : isInvalid ? "Invalid" : "Not gold"}
                </span>
                {!isGold && (
                  <a
                    href={`${base}/api/datasets/${encodeURIComponent(c.id)}/label`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-[3px] border border-[#ff7a2c]/50 bg-[#23201e] px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-[#ff7a2c] transition hover:bg-[#ff7a2c] hover:text-[#1d1d1d]"
                  >
                    Label <ExternalLink size={9} />
                  </a>
                )}
              </div>
            );
          })}
          {rec.clips.length === 0 && (
            <div className="col-span-full rounded-[4px] border border-dashed border-[#333333] bg-[#202020] p-3 text-[11.5px] text-[#888888]">
              No recordings in this study yet — press <strong className="text-[#dddddd]">Rec</strong> in Gym or Sandbox to capture your first take.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
