/**
 * A study, for the person (Studio's Studies tab, right side): the goal, the issues in their words, and the
 * footage: what to record next (Record opens exactly that test) and the videos it has. Nothing else; the
 * agents' material is the study page's System tab.
 */
import { ExternalLink, Video } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchStudyRecord, studyRecordLink, type StudyRecord } from "./studies-api";

export function StudyPanel({ serviceUrl, studyRef, onSelectVideo }: { serviceUrl: string; studyRef: string; onSelectVideo: (id: string) => void }) {
  const [rec, setRec] = useState<StudyRecord | null>(null);
  useEffect(() => {
    let alive = true;
    setRec(null);
    void fetchStudyRecord(serviceUrl, studyRef).then((r) => alive && setRec(r));
    return () => {
      alive = false;
    };
  }, [serviceUrl, studyRef]);

  if (!rec) return <div className="grid min-h-[320px] place-items-center rounded-[6px] border border-[#333333] bg-[#242424] text-xs text-white/55">Loading the study…</div>;
  const pains = rec.feel?.pains?.length ? rec.feel.pains.map((p) => p.text) : rec.clips.map((c) => c.context?.feelsWrong).filter((x): x is string => Boolean(x));
  const gym = Boolean(rec.study.defaultsTarget);
  const open = rec.requests.filter((r) => r.state === "open");
  const page = `${serviceUrl.replace(/\/+$/, "")}/api/studies/${studyRef}/index.html`;
  const label = "text-[11px] font-semibold text-white/45";
  return (
    <div className="space-y-6 rounded-[6px] border border-[#333333] bg-[#242424] p-6">
      <div className="flex items-start justify-between gap-4">
        <h2 className="text-[20px] font-semibold leading-tight text-white">{rec.study.title || rec.study.id}</h2>
        <a href={`${page}#system`} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-[11px] text-white/45 hover:text-white">
          System <ExternalLink size={11} />
        </a>
      </div>
      <section>
        <div className={label}>Goal</div>
        <p className="mt-1 max-w-[52em] text-[14px] leading-relaxed text-white/90">{rec.study.question}</p>
      </section>
      <section>
        <div className={label}>Issues</div>
        {pains.length ? (
          <ul className="mt-1 max-w-[52em] list-disc space-y-1 pl-5 text-[13.5px] leading-relaxed text-white/85">
            {pains.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[12.5px] text-white/50">You're asked after each recording.</p>
        )}
      </section>
      <section className="space-y-3">
        <div className={label}>Footage</div>
        {open.map((r) => (
          <div key={r.id} className="flex items-center justify-between gap-4 rounded-xl bg-white/[0.05] p-3.5">
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-white">Record {r.id}</div>
              <p className="mt-0.5 text-[12px] leading-relaxed text-white/60">{r.ask}</p>
            </div>
            {gym && (
              <a href={studyRecordLink(studyRef, r.id)} className="shrink-0 rounded-[4px] bg-[#ff7a2c] px-3.5 py-2 text-[12px] font-semibold text-[#1d1d1d] transition hover:opacity-90">
                Record
              </a>
            )}
          </div>
        ))}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {rec.clips.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => onSelectVideo(c.id)}
              className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 text-left hover:border-white/20"
            >
              <Video size={14} className="shrink-0 text-white/50" />
              <span className="line-clamp-1 flex-1 text-[12.5px] text-white">{c.title}</span>
              <span className={`text-[10.5px] ${c.status.status === "VALID" ? "text-emerald-300" : "text-white/45"}`}>{c.status.status === "VALID" ? "Gold" : "Not gold yet"}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
