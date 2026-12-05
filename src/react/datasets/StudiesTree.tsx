/**
 * Studies (Studio's Studies tab, left side): the Gym and each project, their studies, and each study's videos.
 * A study is one goal worked on until it measurably improves; its videos are the footage it's worked on with.
 * Videos not filed in any study sit at the bottom.
 */
import { ChevronDown, ChevronRight, Dumbbell, FolderOpen, Video } from "lucide-react";
import type { DatasetSummary } from "./dataset-api";
import { studyRef, type StudySummary } from "./studies-api";

export function StudiesTree({
  studies,
  datasets,
  selectedStudy,
  selectedVideo,
  onSelectStudy,
  onSelectVideo,
}: {
  studies: StudySummary[];
  datasets: DatasetSummary[];
  selectedStudy: string | null;
  selectedVideo: string | null;
  onSelectStudy: (ref: string) => void;
  onSelectVideo: (id: string, ref: string | null) => void;
}) {
  const groups = new Map<string, { label: string; gym: boolean; studies: StudySummary[] }>();
  for (const s of studies) {
    const gym = s.projectId === "tracker" && s.surface === "gym";
    const key = gym ? "gym" : `${s.projectId}/${s.surface}`;
    if (!groups.has(key)) groups.set(key, { label: gym ? "Gym" : `${s.projectId} / ${s.surface}`, gym, studies: [] });
    groups.get(key)!.studies.push(s);
  }
  const ordered = [...groups.entries()].sort(([a], [b]) => (a === "gym" ? -1 : b === "gym" ? 1 : a.localeCompare(b)));
  const videosOf = (ref: string) => datasets.filter((d) => d.study && studyRef(d.study) === ref);
  const loose = datasets.filter((d) => !d.study);

  const videoRow = (d: DatasetSummary, ref: string | null) => (
    <button
      key={d.id}
      type="button"
      onClick={() => onSelectVideo(d.id, ref)}
      className={`flex w-full items-center gap-2 rounded-[4px] px-2 py-1.5 text-left text-[11.5px] transition ${
        d.id === selectedVideo ? "bg-[#23201e] text-[#e8e8e8]" : "text-[#bbbbbb] hover:bg-[#202020] hover:text-[#e8e8e8]"
      }`}
    >
      <Video size={11} className="shrink-0 text-[#777777]" />
      <span className="line-clamp-1 flex-1">{d.title}</span>
      <span
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
          d.clipStatus?.status === "VALID" ? "bg-[#32b877]" : d.clipStatus?.status === "INVALID" ? "bg-rose-400" : "bg-[#585858]"
        }`}
        title={d.clipStatus?.status === "VALID" ? "Gold" : d.clipStatus?.status === "INVALID" ? "Labels changed: not trusted" : "Not gold yet"}
      />
    </button>
  );

  return (
    <div className="space-y-3.5">
      {ordered.map(([key, g]) => (
        <div key={key}>
          <div className="mb-1.5 flex items-center gap-1.5 px-1 font-mono text-[10px] font-medium uppercase tracking-wider text-[#777777]">
            {g.gym ? <Dumbbell size={10} /> : <FolderOpen size={10} />} {g.label}
          </div>
          <div className="space-y-1">
            {g.studies.map((s) => {
              const ref = studyRef(s);
              const open = ref === selectedStudy;
              const next = (s.loop || []).find((x) => x.state === "you");
              const vids = videosOf(ref);
              return (
                <div key={ref} className={`rounded-[6px] border ${open ? "border-[#ff7a2c] bg-[#23201e]" : "border-[#333333] bg-[#202020]"}`}>
                  <button type="button" onClick={() => onSelectStudy(ref)} className="flex w-full items-start gap-2 p-2.5 text-left">
                    {open ? <ChevronDown size={12} className="mt-0.5 shrink-0 text-[#ff7a2c]" /> : <ChevronRight size={12} className="mt-0.5 shrink-0 text-[#777777]" />}
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-[12px] font-semibold text-[#e8e8e8]">{s.title || s.id}</span>
                      <span className="mt-0.5 block text-[10.5px] text-[#888888]">
                        {vids.length} video{vids.length === 1 ? "" : "s"}
                        {next ? <span className="text-[#ff7a2c]"> · Next: {next.todo || next.short}</span> : null}
                      </span>
                    </span>
                  </button>
                  {open && vids.length > 0 && <div className="space-y-0.5 px-1.5 pb-1.5">{vids.map((d) => videoRow(d, ref))}</div>}
                </div>
              );
            })}
          </div>
        </div>
      ))}
      {loose.length > 0 && (
        <div>
          <div className="mb-1.5 px-1 font-mono text-[10px] font-medium uppercase tracking-wider text-[#777777]">Not in a study</div>
          <div className="space-y-0.5">{loose.map((d) => videoRow(d, null))}</div>
        </div>
      )}
      {!studies.length && !loose.length && (
        <div className="rounded-[6px] border border-dashed border-[#333333] p-4 text-center text-[11.5px] text-[#888888]">
          No studies yet. Record from the Gym and the recording starts one.
        </div>
      )}
    </div>
  );
}
