"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  Eye,
  Film,
  FlaskConical,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Zap,
} from "lucide-react";
import { useSpatialTracker } from "../provider";
import { TrainStudioPanel, type TrainGearTab } from "../TrainStudioPanel";
import { StudiesTree } from "./StudiesTree";
import { StudyPanel } from "./StudyPanel";
import { createStudy, fetchAllStudies, studyRef, toStudyId, type StudySummary } from "./studies-api";
import {
  datasetFileUrl,
  deleteDataset,
  fetchDatasetCatalog,
  fetchDatasetDetail,
  ingestDatasetForm,
  patchDatasetTimeline,
  promoteDataset,
  runDatasetEval,
  startForgeDataset,
  type DatasetCatalog,
  type DatasetDetail,
  type DatasetEval,
  type DatasetStage,
  type DatasetSummary,
  type ForgeJobStatus,
} from "./dataset-api";

export interface DatasetsViewProps {
  initialDatasetId?: string | null;
  initialStudyRef?: string | null;
  activeProjectId?: string | null;
  initialWorkbenchMode?: "study" | "train";
  initialTrainGear?: TrainGearTab;
  onLoadIntoGym?: (videoUrl: string, title: string) => void;
  onLoadIntoSandbox?: (videoUrl: string, title: string) => void;
  onTestCustomModelInSandbox?: (
    projectId: string,
    modelId?: string,
    kind?: string,
    featureProfile?: string,
  ) => void;
  onOpenTeachInSandbox?: (projectId: string) => void;
  onOpenTrainTab?: (
    study?: { projectId: string; surface: string; studyId: string } | null,
    gear?: TrainGearTab,
  ) => void;
  onUntaggedCountChange?: (count: number) => void;
}

type StageViewMode = "raw" | "split" | "loupe";
type LowerTab = "cues" | "eval" | "audit" | "rubric";

const STATE_BAR_CLASS: Record<string, string> = {
  rest: "bg-slate-500",
  palm: "bg-sky-400",
  pinch: "bg-amber-400",
  double_pinch: "bg-purple-400",
  depth_poke: "bg-emerald-400",
  head_shake: "bg-rose-400",
};

const STATE_PILL_CLASS: Record<string, string> = {
  rest: "border-slate-500/40 bg-slate-500/15 text-slate-200",
  palm: "border-sky-400/40 bg-sky-500/15 text-sky-200",
  pinch: "border-amber-400/45 bg-amber-500/18 text-amber-200",
  double_pinch: "border-purple-400/50 bg-purple-500/20 text-purple-200",
  depth_poke: "border-emerald-400/45 bg-emerald-500/18 text-emerald-200",
  head_shake: "border-rose-400/45 bg-rose-500/18 text-rose-200",
};

const STATE_SHORT_LABEL: Record<string, string> = {
  rest: "REST",
  palm: "PALM",
  pinch: "PINCH",
  double_pinch: "ZOOM",
  depth_poke: "POKE",
  head_shake: "SHAKE",
  hijack_attempt: "HIJACK",
  bystander_present: "MULTI",
  primary_only: "SOLO",
  empty: "EMPTY",
};

const STAGE_BADGE_CLASS: Record<DatasetStage, string> = {
  verified: "border-emerald-400/45 bg-emerald-500/15 text-emerald-200",
  staging: "border-sky-400/45 bg-sky-500/15 text-sky-200",
  untagged: "border-amber-400/45 bg-amber-500/15 text-amber-200",
};

function pad4(n: number): string {
  return String(Math.max(1, Math.round(n))).padStart(4, "0");
}

function fmtTc(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = (s - m * 60).toFixed(3).padStart(6, "0");
  return `${String(m).padStart(2, "0")}:${rem}`;
}

export function DatasetsView({
  initialDatasetId = null,
  initialStudyRef = null,
  activeProjectId = null,
  initialWorkbenchMode = "study",
  initialTrainGear,
  onLoadIntoGym,
  onLoadIntoSandbox,
  onTestCustomModelInSandbox,
  onOpenTeachInSandbox,
  onOpenTrainTab,
  onUntaggedCountChange,
}: DatasetsViewProps) {
  const tracker = useSpatialTracker();
  const serviceUrl = tracker.serviceUrl;

  const [workbenchMode, setWorkbenchMode] = useState<"study" | "train">(initialWorkbenchMode);
  const [trainGearOverride, setTrainGearOverride] = useState<TrainGearTab | undefined>(initialTrainGear);
  const [newStudyOpen, setNewStudyOpen] = useState(false);
  const [newStudyTitle, setNewStudyTitle] = useState("");
  const [newStudyQuestion, setNewStudyQuestion] = useState("");
  const [newStudyBusy, setNewStudyBusy] = useState(false);
  const [newStudyError, setNewStudyError] = useState<string | null>(null);

  useEffect(() => {
    setWorkbenchMode(initialWorkbenchMode);
  }, [initialWorkbenchMode]);

  useEffect(() => {
    if (initialTrainGear) setTrainGearOverride(initialTrainGear);
  }, [initialTrainGear]);

  const [catalog, setCatalog] = useState<DatasetCatalog | null>(null);
  const [loadingCat, setLoadingCat] = useState(true);
  const [catError, setCatError] = useState<string | null>(null);
  const [stageFilter, setStageFilter] = useState<"all" | DatasetStage>("all");
  const [selectedId, setSelectedId] = useState<string | null>(initialDatasetId);
  // Studies first (docs/QA_STUDIES.md): the Gym and each project, their studies, each study's videos.
  const [studies, setStudies] = useState<StudySummary[]>([]);
  const [selectedStudy, setSelectedStudy] = useState<string | null>(initialStudyRef);
  useEffect(() => {
    if (initialStudyRef) setSelectedStudy(initialStudyRef);
  }, [initialStudyRef]);
  const [detail, setDetail] = useState<DatasetDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Import state
  const [importOpen, setImportOpen] = useState(false);
  const [importSchema, setImportSchema] = useState("hand-4state-v1");
  const [importTitle, setImportTitle] = useState("");
  const [importRawFile, setImportRawFile] = useState<File | null>(null);
  const [importOverlayFile, setImportOverlayFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);

  // Playback & Loupe state
  const rawVideoRef = useRef<HTMLVideoElement | null>(null);
  const ovVideoRef = useRef<HTMLVideoElement | null>(null);
  const telCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeLRef = useRef<HTMLCanvasElement | null>(null);
  const loupeRRef = useRef<HTMLCanvasElement | null>(null);
  const loupeImgCacheRef = useRef<{ src: string; img: HTMLImageElement } | null>(null);

  const [viewMode, setViewMode] = useState<StageViewMode>("raw");
  const [lowerTab, setLowerTab] = useState<LowerTab>("cues");
  const [playing, setPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<0.25 | 0.5 | 1 | 1.5>(1);
  const [curFrame, setCurFrame] = useState(1);
  const [hideSkewRows, setHideSkewRows] = useState(false);
  const [selectedEvalId, setSelectedEvalId] = useState<string | null>(null);
  const [manualLoupePt, setManualLoupePt] = useState<{ x: number; y: number } | null>(null);

  // Action feedback
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [newEdgeCat, setNewEdgeCat] = useState("near_contact_excluded");
  const [newEdgeHand, setNewEdgeHand] = useState("L");
  const [newEdgeNote, setNewEdgeNote] = useState("");

  const flashNotice = useCallback((msg: string) => {
    setActionNotice(msg);
    window.setTimeout(() => setActionNotice((prev) => (prev === msg ? null : prev)), 3200);
  }, []);

  const refreshCatalog = useCallback(async () => {
    try {
      const cat = await fetchDatasetCatalog(serviceUrl);
      setCatalog(cat);
      setCatError(null);
      onUntaggedCountChange?.(cat.counts.untagged ?? 0);
      const all = (await fetchAllStudies(serviceUrl)) ?? [];
      setStudies(all);
      const wanted = initialDatasetId ? cat.datasets.find((d) => d.id === initialDatasetId) : null;
      setSelectedId((prev) => {
        if (prev && cat.datasets.some((d) => d.id === prev)) return prev;
        return wanted ? wanted.id : null;
      });
      // Open on a study: the one a linked video belongs to, else the first that needs the person.
      setSelectedStudy((prev) => {
        if (prev && all.some((x) => studyRef(x) === prev)) return prev;
        if (wanted?.study) return studyRef(wanted.study);
        // In the order the list shows them: the Gym first, then projects.
        const shown = [...all].sort((a, b) => Number(!(a.projectId === "tracker" && a.surface === "gym")) - Number(!(b.projectId === "tracker" && b.surface === "gym")));
        const first = shown.find((x) => (x.loop || []).some((st) => st.state === "you")) || shown[0];
        return first ? studyRef(first) : null;
      });
    } catch (err) {
      setCatError(err instanceof Error ? err.message : "Could not reach :8770/api/datasets");
    } finally {
      setLoadingCat(false);
    }
  }, [serviceUrl, initialDatasetId, onUntaggedCountChange]);

  const refreshDetail = useCallback(
    async (id: string) => {
      setLoadingDetail(true);
      try {
        const det = await fetchDatasetDetail(serviceUrl, id);
        setDetail(det);
        setCurFrame(1);
        setPlaying(false);
        setManualLoupePt(null);
        setViewMode(det.summary.hasOverlay ? "split" : "raw");
        setSelectedEvalId(det.evals[0]?.id ?? null);
      } catch (err) {
        setCatError(err instanceof Error ? err.message : "Failed to load dataset detail");
      } finally {
        setLoadingDetail(false);
      }
    },
    [serviceUrl],
  );

  useEffect(() => {
    void refreshCatalog();
  }, [refreshCatalog]);

  useEffect(() => {
    if (initialDatasetId) setSelectedId(initialDatasetId);
  }, [initialDatasetId]);

  useEffect(() => {
    if (selectedId) {
      void refreshDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, refreshDetail]);

  // Poll active forge jobs cleanly while any job is running
  const activeJob: ForgeJobStatus | null = useMemo(() => {
    if (!selectedId) return null;
    return catalog?.jobs?.[selectedId] ?? detail?.job ?? null;
  }, [catalog, detail, selectedId]);

  const anyRunningJob = useMemo(() => {
    const jobs = Object.values(catalog?.jobs ?? {});
    return jobs.some((j) => j.status === "running") || activeJob?.status === "running";
  }, [catalog, activeJob]);

  useEffect(() => {
    if (!anyRunningJob) return;
    const id = window.setInterval(() => {
      void refreshCatalog();
      if (selectedId) void fetchDatasetDetail(serviceUrl, selectedId).then(setDetail).catch(() => {});
    }, 1000);
    return () => window.clearInterval(id);
  }, [anyRunningJob, refreshCatalog, selectedId, serviceUrl]);

  const timeline = detail?.timeline ?? null;
  const totalFrames = timeline?.sourceVideo.totalFrames ?? 0;
  const durationSec = Math.max(0.05, timeline?.sourceVideo.durationSec ?? 0.05);
  const currentFrameRow = timeline && curFrame >= 1 && curFrame <= timeline.frames.length ? timeline.frames[curFrame - 1] : null;
  const currentSegment = useMemo(() => {
    if (!timeline || !currentFrameRow) return null;
    return timeline.segments[currentFrameRow[2] - 1] ?? null;
  }, [timeline, currentFrameRow]);

  // Live results (ACTUAL track, scrubber readout, scorecards) stay hidden until labels are locked.
  const activeEval: DatasetEval | null = useMemo(() => {
    if (!detail?.summary.labelsLocked || !detail?.evals.length) return null;
    return detail.evals.find((e) => e.id === selectedEvalId) ?? detail.evals[0] ?? null;
  }, [detail, selectedEvalId]);

  const timeToFrame = useCallback(
    (t: number): number => {
      if (!timeline || timeline.frames.length === 0) return 1;
      if (t <= 0) return 1;
      let lo = 0;
      let hi = timeline.frames.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (timeline.frames[mid][1] <= t + 0.004) lo = mid;
        else hi = mid - 1;
      }
      return lo + 1;
    },
    [timeline],
  );

  const seekToFrame = useCallback(
    (fn: number, pauseFirst = false) => {
      if (!timeline || totalFrames <= 0) return;
      const clamped = Math.max(1, Math.min(totalFrames, fn));
      const vid = rawVideoRef.current;
      const ov = ovVideoRef.current;
      if (pauseFirst && vid && !vid.paused) {
        vid.pause();
        ov?.pause();
        setPlaying(false);
      }
      const pts = timeline.frames[clamped - 1]?.[1] ?? 0;
      const targetT = Math.min(durationSec - 0.002, pts + 0.002);
      if (vid) vid.currentTime = targetT;
      if (ov) ov.currentTime = targetT;
      setCurFrame(clamped);
    },
    [timeline, totalFrames, durationSec],
  );

  // Sync playback RAF loop
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const vid = rawVideoRef.current;
      const ov = ovVideoRef.current;
      if (vid && !vid.paused && !vid.ended) {
        if (ov && Math.abs(ov.currentTime - vid.currentTime) > 0.06) {
          ov.currentTime = vid.currentTime;
        }
        setCurFrame(timeToFrame(vid.currentTime));
        raf = requestAnimationFrame(tick);
      } else {
        setPlaying(false);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, timeToFrame]);

  // Draw Telemetry Canvas (L/R curves + 0.12–0.16 overlap band + nuance dots + playhead)
  useEffect(() => {
    const canvas = telCanvasRef.current;
    if (!canvas || !timeline) return;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth || 800;
    const H = 76;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // State bands
    for (const seg of timeline.segments) {
      const x0 = (seg.inSec / durationSec) * W;
      const x1 = (seg.outSec / durationSec) * W;
      if (seg.state === "pinch") {
        ctx.fillStyle = "rgba(245, 158, 11, 0.11)";
        ctx.fillRect(x0, 0, Math.max(1.5, x1 - x0), H);
      } else if (seg.state === "double_pinch") {
        ctx.fillStyle = "rgba(192, 132, 252, 0.14)";
        ctx.fillRect(x0, 0, Math.max(1.5, x1 - x0), H);
      }
    }

    const mapY = (pr: number) => H - 9 - (Math.min(1.15, Math.max(0, pr)) / 1.15) * (H - 16);
    const yHi = mapY(0.16);
    const yLo = mapY(0.12);
    ctx.fillStyle = "rgba(255,255,255,0.09)";
    ctx.fillRect(0, yHi, W, yLo - yHi);

    const plot = (col: 5 | 6, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      let started = false;
      for (const r of timeline.frames) {
        const val = r[col];
        if (val == null || val > 1.5) {
          started = false;
          continue;
        }
        const x = (r[1] / durationSec) * W;
        const y = mapY(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    };
    plot(5, "#38bdf8");
    plot(6, "#fb7185");

    // Nuance audit markers along bottom edge
    for (const ec of timeline.nuanceAudit?.edgeCases ?? []) {
      const pts = timeline.frames[ec.frame - 1]?.[1] ?? 0;
      const x = (pts / durationSec) * W;
      ctx.fillStyle =
        ec.category === "near_contact_excluded"
          ? "#fb7185"
          : ec.category === "staggered_skew"
            ? "#f59e0b"
            : ec.category === "flat_pad_pinch"
              ? "#34d399"
              : "#38bdf8";
      ctx.beginPath();
      ctx.arc(x, H - 4, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Playhead
    const curSec = currentFrameRow?.[1] ?? 0;
    const px = (curSec / durationSec) * W;
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, H);
    ctx.stroke();
  }, [timeline, durationSec, currentFrameRow]);

  // Draw live 3.5x Finger Loupe whenever viewMode === "loupe"
  useEffect(() => {
    if (viewMode !== "loupe" || !detail || !timeline || !currentFrameRow) return;
    const src = datasetFileUrl(serviceUrl, detail.summary.id, `frames/frame_${pad4(curFrame)}.jpg`);
    const renderLoupes = (img: HTMLImageElement) => {
      const drawOne = (canvas: HTMLCanvasElement | null, cxNorm: number | null, cyNorm: number) => {
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        const cw = canvas.width;
        const ch = canvas.height;
        ctx.fillStyle = "#080a10";
        ctx.fillRect(0, 0, cw, ch);
        if (cxNorm == null || img.naturalWidth <= 0) {
          ctx.fillStyle = "rgba(255,255,255,0.45)";
          ctx.font = "12px ui-monospace, monospace";
          ctx.fillText("Hand not detected on this frame", 16, ch / 2);
          return;
        }
        const W = img.naturalWidth;
        const H = img.naturalHeight;
        // 3.5x magnification around center point
        const cropW = Math.round(cw / 3.2);
        const cropH = Math.round(ch / 3.2);
        const px = (manualLoupePt ? manualLoupePt.x : cxNorm) * W;
        const py = (manualLoupePt ? manualLoupePt.y : cyNorm) * H;
        const sx = Math.max(0, Math.min(W - cropW, Math.round(px - cropW / 2)));
        const sy = Math.max(0, Math.min(H - cropH, Math.round(py - cropH / 2)));
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, sx, sy, cropW, cropH, 0, 0, cw, ch);
      };
      drawOne(loupeLRef.current, currentFrameRow[7], 0.42);
      drawOne(loupeRRef.current, currentFrameRow[8], 0.45);
    };

    if (loupeImgCacheRef.current?.src === src && loupeImgCacheRef.current.img.complete) {
      renderLoupes(loupeImgCacheRef.current.img);
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      loupeImgCacheRef.current = { src, img };
      renderLoupes(img);
    };
    img.src = src;
  }, [viewMode, detail, timeline, currentFrameRow, curFrame, serviceUrl, manualLoupePt]);

  // Quick-toggle L or R physical contact on the current frame
  const handleToggleHandContact = useCallback(
    async (side: "L" | "R" | "rest") => {
      if (!detail || !currentFrameRow) return;
      setBusyAction("patching");
      try {
        const curL = currentFrameRow[3] === 1;
        const curR = currentFrameRow[4] === 1;
        const ov =
          side === "rest"
            ? { inFrame: curFrame, outFrame: curFrame, state: "rest", leftPinched: false, rightPinched: false }
            : side === "L"
              ? { inFrame: curFrame, outFrame: curFrame, leftPinched: !curL, rightPinched: curR }
              : { inFrame: curFrame, outFrame: curFrame, leftPinched: curL, rightPinched: !curR };
        const res = await patchDatasetTimeline(serviceUrl, detail.summary.id, { frameOverrides: [ov] });
        if (!res.ok) throw new Error(res.error || "Patch failed");
        await refreshDetail(detail.summary.id);
        setCurFrame(curFrame);
        flashNotice(`Updated F${pad4(curFrame)} (${side === "rest" ? "Rest" : `${side} toggled`})`);
      } catch (err) {
        flashNotice(err instanceof Error ? err.message : "Failed to patch frame");
      } finally {
        setBusyAction(null);
      }
    },
    [detail, currentFrameRow, curFrame, serviceUrl, refreshDetail, flashNotice],
  );

  // Keyboard shortcuts while inspecting a dataset
  useEffect(() => {
    if (!timeline) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
      if (e.code === "Space") {
        e.preventDefault();
        const vid = rawVideoRef.current;
        if (!vid) return;
        if (vid.paused) {
          void vid.play().catch(() => {});
          void ovVideoRef.current?.play().catch(() => {});
          setPlaying(true);
        } else {
          vid.pause();
          ovVideoRef.current?.pause();
          setPlaying(false);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekToFrame(curFrame - (e.shiftKey ? 10 : 1), true);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekToFrame(curFrame + (e.shiftKey ? 10 : 1), true);
      } else if (e.key === "[" && currentSegment) {
        const prev = timeline.segments[Math.max(0, currentSegment.index - 2)];
        if (prev) seekToFrame(prev.inFrame, true);
      } else if (e.key === "]" && currentSegment) {
        const nxt = timeline.segments[Math.min(timeline.segments.length - 1, currentSegment.index)];
        if (nxt) seekToFrame(nxt.inFrame, true);
      } else if (e.key === "1") {
        void handleToggleHandContact("L");
      } else if (e.key === "2") {
        void handleToggleHandContact("R");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [timeline, curFrame, currentSegment, seekToFrame, handleToggleHandContact]);

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importRawFile) return;
    setImporting(true);
    try {
      const form = new FormData();
      form.append(
        "meta",
        new Blob(
          [
            JSON.stringify({
              title: importTitle.trim() || importRawFile.name.replace(/\.[^.]+$/, ""),
              schemaId: importSchema,
              origin: "studio-import",
            }),
          ],
          { type: "application/json" },
        ),
      );
      form.append("raw", importRawFile, importRawFile.name);
      if (importOverlayFile) {
        form.append("overlay", importOverlayFile, importOverlayFile.name);
      }
      const res = await ingestDatasetForm(serviceUrl, form);
      if (!res.ok || !res.summary) throw new Error(res.error || "Import failed");
      setImportOpen(false);
      setImportRawFile(null);
      setImportOverlayFile(null);
      setImportTitle("");
      await refreshCatalog();
      setSelectedId(res.summary.id);
      flashNotice(`Imported '${res.summary.title}' into Untagged — ready to Forge A→Z!`);
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "Import failed");
    } finally {
      setImporting(false);
    }
  };

  const handleForge = async (ds: DatasetSummary) => {
    setBusyAction("forging");
    try {
      const res = await startForgeDataset(serviceUrl, ds.id, ds.schemaId);
      if (!res.ok) throw new Error(res.error || "Failed to launch Forge");
      flashNotice(`Started A→Z Forge for ${ds.id}…`);
      await refreshCatalog();
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "Forge failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handlePromote = async (force = false) => {
    if (!detail) return;
    setBusyAction("promoting");
    try {
      const res = await promoteDataset(serviceUrl, detail.summary.id, force);
      if (!res.ok) {
        flashNotice(res.error || "Rubric checks failed — see Quality Rubric tab");
        setLowerTab("rubric");
      } else {
        flashNotice(`Promoted '${detail.summary.id}' to Verified Golden Benchmark ★`);
      }
      await refreshCatalog();
      await refreshDetail(detail.summary.id);
    } finally {
      setBusyAction(null);
    }
  };

  const handleScoreLiveTrace = async () => {
    if (!detail) return;
    setBusyAction("evaluating");
    try {
      const res = await runDatasetEval(serviceUrl, detail.summary.id, { source: "live-capture" });
      if (!res.ok || !res.eval) throw new Error(res.error || "Eval failed");
      await refreshDetail(detail.summary.id);
      setSelectedEvalId(res.eval.id);
      setLowerTab("eval");
      flashNotice(`Scored Live Trace: Macro F1 = ${res.eval.metrics.macroF1}% (Debounced ${res.eval.metrics.debouncedMacroF1}%)`);
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "Evaluation failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleUploadTraceEval = async (file: File) => {
    if (!detail) return;
    setBusyAction("evaluating");
    try {
      const text = await file.text();
      let parsed: unknown[];
      const trimmed = text.trim();
      if (trimmed.startsWith("[")) {
        parsed = JSON.parse(trimmed) as unknown[];
      } else if (trimmed.startsWith("{")) {
        const obj = JSON.parse(trimmed) as { trace?: unknown[]; rows?: unknown[] };
        parsed = obj.trace ?? obj.rows ?? [];
      } else {
        parsed = trimmed
          .split(/\r?\n/)
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l));
      }
      const res = await runDatasetEval(serviceUrl, detail.summary.id, {
        source: file.name.replace(/\.[^.]+$/, ""),
        trace: parsed,
        notes: `Uploaded trace file: ${file.name}`,
      });
      if (!res.ok || !res.eval) throw new Error(res.error || "Eval failed");
      await refreshDetail(detail.summary.id);
      setSelectedEvalId(res.eval.id);
      setLowerTab("eval");
      flashNotice(`Scored '${file.name}': Macro F1 = ${res.eval.metrics.macroF1}%`);
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : "Could not parse uploaded trace");
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddEdgeCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !currentFrameRow) return;
    setBusyAction("patching");
    try {
      const pr = newEdgeHand === "L" ? currentFrameRow[5] : currentFrameRow[6];
      const res = await patchDatasetTimeline(serviceUrl, detail.summary.id, {
        addEdgeCase: {
          category: newEdgeCat,
          frame: curFrame,
          endFrame: curFrame,
          hand: newEdgeHand,
          visionPinchRatio: pr,
          trueState: currentSegment?.state,
          title: `F${pad4(curFrame)} · ${newEdgeHand}:${pr != null ? pr.toFixed(3) : "--"} (${newEdgeCat})`,
          detail: newEdgeNote.trim() || "Verified at 3.5x loupe in Studio Datasets workbench.",
        },
      });
      if (!res.ok) throw new Error(res.error || "Failed to add callout");
      setNewEdgeNote("");
      await refreshDetail(detail.summary.id);
      flashNotice(`Added nuance callout at F${pad4(curFrame)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const visibleDatasets = useMemo(() => {
    const all = catalog?.datasets ?? [];
    if (stageFilter === "all") return all;
    return all.filter((d) => d.stage === stageFilter);
  }, [catalog, stageFilter]);

  const rawPlaybackUrl = detail?.summary.media.playbackFile
    ? datasetFileUrl(serviceUrl, detail.summary.id, detail.summary.media.playbackFile)
    : null;
  // Blind gold pass: whoever marks IN/OUT must not see what the live system did. The recorded
  // overlay and live-trace scores stay hidden until a person has confirmed (locked) the labels.
  const labelsLocked = Boolean(detail?.summary.labelsLocked);
  const overlayPlaybackUrl = labelsLocked && detail?.summary.media.overlayPlaybackFile
    ? datasetFileUrl(serviceUrl, detail.summary.id, detail.summary.media.overlayPlaybackFile)
    : null;
  const liveHiddenNote = detail && !labelsLocked && (detail.summary.hasOverlay || detail.summary.hasLiveTrace)
    ? "Blind gold pass: the live overlay and live-trace scores stay hidden until a person confirms these labels."
    : null;

  const handleCreateQuickStudy = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = toStudyId(newStudyTitle);
    if (!id || newStudyQuestion.trim().length < 8) return;
    setNewStudyBusy(true);
    setNewStudyError(null);
    const targetProject = activeProjectId ?? "studio";
    const res = await createStudy(serviceUrl, {
      projectId: targetProject,
      surface: "sandbox",
      id,
      title: newStudyTitle.trim(),
      question: newStudyQuestion.trim(),
      labels: { mode: "event_windows", kinds: ["trigger", "negative"] },
      by: "Studio",
    });
    setNewStudyBusy(false);
    if (!res.ok) {
      setNewStudyError(res.error || "Could not create study");
      return;
    }
    setNewStudyOpen(false);
    setNewStudyTitle("");
    setNewStudyQuestion("");
    const ref = `${targetProject}/sandbox/${id}`;
    setSelectedStudy(ref);
    setSelectedId(null);
    await refreshCatalog();
    flashNotice(`Created study "${id}" in ${targetProject}`);
  };

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-[300px_minmax(0,1fr)]">
      {/* LEFT VAULT RAIL */}
      <aside className="flex flex-col gap-3">
        <div className="rounded-[6px] border border-[#333333] bg-[#272727] p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Database size={13} className="text-[#ff7a2c]" />
              <span className="text-[12.5px] font-semibold text-[#e8e8e8]">Studies</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="studies-new-btn"
                onClick={() => {
                  setNewStudyOpen((v) => !v);
                  setImportOpen(false);
                }}
                className={`inline-flex items-center gap-1 rounded-[4px] border px-2 py-1 text-[10.5px] font-medium transition ${
                  newStudyOpen
                    ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                    : "border-[#333333] bg-[#202020] text-[#dddddd] hover:border-[#ff7a2c]"
                }`}
              >
                <Plus size={11} /> New
              </button>
              <button
                type="button"
                onClick={() => {
                  setImportOpen((v) => !v);
                  setNewStudyOpen(false);
                }}
                className={`inline-flex items-center gap-1 rounded-[4px] border px-2 py-1 text-[10.5px] font-medium transition ${
                  importOpen
                    ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                    : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:border-[#555555] hover:text-[#e8e8e8]"
                }`}
              >
                <Upload size={11} /> Import
              </button>
              <button
                type="button"
                onClick={() => void refreshCatalog()}
                title="Refresh Studies"
                className="grid h-6 w-6 place-items-center rounded-[4px] border border-[#333333] bg-[#202020] text-[#aaaaaa] hover:border-[#555555] hover:text-[#e8e8e8]"
              >
                <RefreshCw size={11} />
              </button>
            </div>
          </div>

          {newStudyOpen && (
            <form
              onSubmit={(e) => void handleCreateQuickStudy(e)}
              className="mt-2.5 space-y-2 rounded-[6px] border border-[#333333] bg-[#202020] p-2.5 text-[11px]"
            >
              <div className="font-semibold text-[#e8e8e8]">
                New Study ({activeProjectId ?? "studio"})
              </div>
              <input
                type="text"
                value={newStudyTitle}
                onChange={(e) => setNewStudyTitle(e.target.value)}
                placeholder="Title (e.g. Desk Snap Gesture)…"
                className="w-full rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1 text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
              />
              <input
                type="text"
                value={newStudyQuestion}
                onChange={(e) => setNewStudyQuestion(e.target.value)}
                placeholder="Goal / question (min 8 chars)…"
                className="w-full rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1 text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
              />
              {newStudyError && <div className="text-[10.5px] text-rose-300">{newStudyError}</div>}
              <button
                type="submit"
                disabled={newStudyBusy || !toStudyId(newStudyTitle) || newStudyQuestion.trim().length < 8}
                className="w-full rounded-[4px] bg-[#ff7a2c] py-1.5 text-[11px] font-semibold text-[#1d1d1d] hover:opacity-90 disabled:opacity-40"
              >
                {newStudyBusy ? "Creating…" : "Create Study"}
              </button>
            </form>
          )}


          {importOpen && (
            <form onSubmit={(e) => void handleImportSubmit(e)} className="mt-2.5 space-y-2 rounded-xl border border-white/12 bg-black/45 p-2.5 text-[11px]">
              <div className="font-semibold text-white">Import Footage to Untagged</div>
              <input
                type="text"
                value={importTitle}
                onChange={(e) => setImportTitle(e.target.value)}
                placeholder="Optional session title…"
                className="w-full rounded-lg border border-white/12 bg-black/50 px-2 py-1 text-white outline-none focus:border-emerald-400/50"
              />
              <select
                value={importSchema}
                onChange={(e) => setImportSchema(e.target.value)}
                className="w-full rounded-lg border border-white/12 bg-[#242424] px-2 py-1 text-white outline-none"
              >
                {(catalog?.schemas ?? [{ id: "hand-4state-v1", name: "4-State Hand Gesture Grammar" }]).map((sc) => (
                  <option key={sc.id} value={sc.id}>
                    {sc.name}
                  </option>
                ))}
              </select>
              <label className="block text-[10.5px] text-white/70">
                Raw Footage (.mov / .mp4 / .webm)*
                <input
                  type="file"
                  accept="video/*"
                  required
                  onChange={(e) => setImportRawFile(e.target.files?.[0] ?? null)}
                  className="mt-1 block w-full text-[10.5px] text-white/80"
                />
              </label>
              <label className="block text-[10.5px] text-white/60">
                Paired Overlay Video (optional)
                <input
                  type="file"
                  accept="video/*"
                  onChange={(e) => setImportOverlayFile(e.target.files?.[0] ?? null)}
                  className="mt-1 block w-full text-[10.5px] text-white/80"
                />
              </label>
              <button
                type="submit"
                disabled={importing || !importRawFile}
                className="w-full rounded-lg bg-[#ff7a2c] py-1.5 text-[11px] font-semibold text-[#1d1d1d] hover:opacity-90 disabled:opacity-40"
              >
                {importing ? "Uploading to Vault…" : "Upload to Untagged"}
              </button>
            </form>
          )}

          {catError && (
            <div className="mt-2 rounded-lg border border-rose-400/35 bg-rose-500/12 p-2 text-[11px] text-rose-200">
              {catError}
            </div>
          )}

          <div className="mt-3 max-h-[calc(100vh-200px)] overflow-y-auto pr-0.5">
            {loadingCat ? (
              <div className="flex items-center gap-2 py-6 text-xs text-white/55">
                <Loader2 size={13} className="animate-spin" /> Loading studies…
              </div>
            ) : (
              <StudiesTree
                studies={studies}
                datasets={catalog?.datasets ?? []}
                selectedStudy={selectedStudy}
                selectedVideo={selectedId}
                onSelectStudy={(ref) => {
                  setSelectedStudy(ref);
                  setSelectedId(null);
                }}
                onSelectVideo={(id, ref) => {
                  setSelectedStudy(ref);
                  setSelectedId(id);
                }}
              />
            )}
          </div>
        </div>
      </aside>

      {/* RIGHT WORKBENCH */}
      <section className="flex min-w-0 flex-col gap-3">
        {/* Clean Mode Switch: Study & Experiments | Train Custom Model */}
        {!selectedId && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[#333333] bg-[#242424] px-3 py-2">
            <div
              role="tablist"
              aria-label="Studies workspace mode"
              className="inline-flex rounded-[4px] border border-[#333333] bg-[#1c1c1c] p-0.5 text-[11px]"
            >
              <button
                type="button"
                role="tab"
                data-testid="studies-mode-study"
                aria-selected={workbenchMode === "study"}
                onClick={() => setWorkbenchMode("study")}
                className={`inline-flex items-center gap-1.5 rounded-[3px] px-2.5 py-1 font-medium transition ${
                  workbenchMode === "study"
                    ? "bg-[#333333] text-[#e8e8e8]"
                    : "text-[#888888] hover:text-[#e8e8e8]"
                }`}
              >
                <FlaskConical size={11} />
                Study &amp; Experiments
              </button>
              <button
                type="button"
                role="tab"
                data-testid="studies-mode-train"
                aria-selected={workbenchMode === "train"}
                onClick={() => setWorkbenchMode("train")}
                className={`inline-flex items-center gap-1.5 rounded-[3px] px-2.5 py-1 font-medium transition ${
                  workbenchMode === "train"
                    ? "bg-[#333333] text-[#e8e8e8]"
                    : "text-[#888888] hover:text-[#e8e8e8]"
                }`}
              >
                <Cpu size={11} className={workbenchMode === "train" ? "text-[#ff7a2c]" : ""} />
                Train Custom Model
              </button>
            </div>
            <span className="font-mono text-[10px] text-[#777777]">
              {selectedStudy
                ? selectedStudy
                : `Project: ${activeProjectId ?? "studio"} · Teach Objects & ONNX ready`}
            </span>
          </div>
        )}

        {actionNotice && (
          <div className="flex items-center justify-between rounded-[6px] border border-[#32b877]/40 bg-[#1f2622] px-3.5 py-2 text-[12px] text-[#7ce2ad]">
            <span>{actionNotice}</span>
            <button type="button" onClick={() => setActionNotice(null)} className="text-[#aaaaaa] hover:text-[#e8e8e8]">
              ✕
            </button>
          </div>
        )}

        {!selectedId && workbenchMode === "train" && (() => {
          const [projId, surfId, stId] = selectedStudy ? selectedStudy.split("/") : [];
          const resolvedProject = projId || activeProjectId || "studio";
          return (
            <TrainStudioPanel
              serviceUrl={serviceUrl}
              projectId={resolvedProject}
              surface={surfId || null}
              studyId={stId || null}
              initialGear={trainGearOverride}
              onCreateStudy={() => setNewStudyOpen(true)}
              onTestInSandbox={
                onTestCustomModelInSandbox
                  ? (modelId, kind, featureProfile) =>
                      onTestCustomModelInSandbox(resolvedProject, modelId, kind, featureProfile)
                  : undefined
              }
              onOpenTeachInSandbox={onOpenTeachInSandbox}
            />
          );
        })()}

        {!selectedId && workbenchMode === "study" && selectedStudy && (
          <StudyPanel
            serviceUrl={serviceUrl}
            studyRef={selectedStudy}
            onSelectVideo={(id) => setSelectedId(id)}
            onOpenTrain={() => {
              if (onOpenTrainTab) {
                const [projId, surfId, stId] = selectedStudy.split("/");
                onOpenTrainTab(
                  projId && surfId && stId
                    ? { projectId: projId, surface: surfId, studyId: stId }
                    : null,
                  "gear1-temporal",
                );
              } else {
                setWorkbenchMode("train");
              }
            }}
          />
        )}

        {selectedStudy && selectedId && (
          <button type="button" onClick={() => setSelectedId(null)} className="self-start font-mono text-[11px] text-[#ff7a2c] hover:underline">
            ‹ Back to study
          </button>
        )}

        {!selectedStudy && !detail && !loadingDetail && workbenchMode === "study" && (
          <div className="grid min-h-[380px] place-items-center rounded-[6px] border border-[#333333] bg-[#242424] p-8 text-center">
            <div className="max-w-md space-y-3">
              <Database size={24} className="mx-auto text-[#ff7a2c]" />
              <h2 className="text-[14px] font-semibold text-[#e8e8e8]">Studies &amp; Custom Model Training</h2>
              <p className="text-[12px] leading-relaxed text-[#888888]">
                Create a study to measure and improve gestures on real footage — or switch straight to{" "}
                <strong className="font-medium text-[#dddddd]">Train Custom Model</strong> to bake taught Sandbox objects or import an .onnx detector.
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setNewStudyOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#202020] px-3 py-1.5 text-[11.5px] font-medium text-[#e8e8e8] transition hover:border-[#ff7a2c]"
                >
                  <Plus size={12} /> Create First Study
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenTrainTab) {
                      onOpenTrainTab(null, "gear2-fewshot");
                    } else {
                      setTrainGearOverride("gear2-fewshot");
                      setWorkbenchMode("train");
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#ff7a2c] px-3 py-1.5 text-[11.5px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
                >
                  <Cpu size={12} /> Open Custom Trainer
                </button>
              </div>
            </div>
          </div>
        )}

        {loadingDetail && !detail && (
          <div className="grid min-h-[320px] place-items-center rounded-2xl border border-white/[0.09] bg-[#242424] text-xs text-white/60">
            <span className="inline-flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" /> Loading dataset…
            </span>
          </div>
        )}

        {detail && (
          <>
            {/* HEADER CARD */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.09] bg-[#242424] px-4 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-[14px] font-semibold text-white">{detail.summary.title}</h2>
                  <span className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${STAGE_BADGE_CLASS[detail.summary.stage]}`}>
                    {detail.summary.stage === "verified" ? "★ VERIFIED" : detail.summary.stage} · r{detail.summary.revision}
                  </span>
                  <span className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-white/65">
                    {detail.summary.schemaId}
                  </span>
                </div>
                <div className="mt-1 font-mono text-[11px] text-white/55">
                  {detail.summary.id} · {detail.summary.totalFrames}f · {detail.summary.durationSec.toFixed(2)}s · {detail.summary.fps.toFixed(2)} fps
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(detail.summary.stage === "untagged" || !timeline) && (
                  <button
                    type="button"
                    disabled={busyAction === "forging" || activeJob?.status === "running"}
                    onClick={() => void handleForge(detail.summary)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#ff7a2c] px-3 py-1.5 text-[11.5px] font-semibold text-[#1d1d1d] hover:opacity-90 disabled:opacity-50"
                  >
                    {activeJob?.status === "running" ? <Loader2 size={12} className="animate-spin" /> : <Zap size={12} />}
                    {activeJob?.status === "running" ? `Forging ${activeJob.percent}%…` : "Forge A→Z (Frames + Oracle + Audit)"}
                  </button>
                )}

                {rawPlaybackUrl && onLoadIntoGym && (
                  <button
                    type="button"
                    onClick={() => onLoadIntoGym(rawPlaybackUrl, detail.summary.title)}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-400/35 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25"
                  >
                    <Sparkles size={11} /> Test in Gym
                  </button>
                )}
                {rawPlaybackUrl && onLoadIntoSandbox && (
                  <button
                    type="button"
                    onClick={() => onLoadIntoSandbox(rawPlaybackUrl, detail.summary.title)}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-white/80 hover:bg-white/10"
                  >
                    <FlaskConical size={11} /> Sandbox
                  </button>
                )}
                {detail.summary.hasTimeline && (
                  <a
                    href={`${serviceUrl.replace(/\/+$/, "")}/api/datasets/${encodeURIComponent(detail.summary.id)}/spotcheck`}
                    target="_blank"
                    rel="noreferrer"
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium ${
                      detail.summary.humanVerified
                        ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                        : "border-amber-400/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                    }`}
                  >
                    <ShieldCheck size={11} />{" "}
                    {detail.summary.humanVerified
                      ? `Human Verified (${detail.summary.humanSpotCheck?.agreementPct ?? 100}%)`
                      : "Blind Spot-Check (50f)"}
                  </a>
                )}
                {detail.summary.hasInspector && (
                  <a
                    href={datasetFileUrl(serviceUrl, detail.summary.id, "inspector.html")}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-white/80 hover:bg-white/10"
                  >
                    <ExternalLink size={11} /> Standalone HTML
                  </a>
                )}
                {detail.summary.stage === "staging" && timeline && (
                  <button
                    type="button"
                    disabled={busyAction === "promoting"}
                    onClick={() => void handlePromote(false)}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#ff7a2c] px-2.5 py-1.5 text-[11px] font-semibold text-[#1d1d1d] hover:opacity-90"
                  >
                    <ShieldCheck size={12} /> Promote Verified
                  </button>
                )}
                {detail.summary.stage !== "verified" && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!window.confirm(`Delete dataset '${detail.summary.id}'?`)) return;
                      void deleteDataset(serviceUrl, detail.summary.id).then(() => {
                        setSelectedId(null);
                        void refreshCatalog();
                      });
                    }}
                    title="Delete dataset"
                    className="grid h-7 w-7 place-items-center rounded-lg border border-rose-400/25 bg-rose-500/10 text-rose-300 hover:bg-rose-500/25"
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            </div>

            {/* ACTIVE FORGE PROGRESS BANNER */}
            {activeJob?.status === "running" && (
              <div className="rounded-xl border border-sky-400/35 bg-sky-500/10 px-4 py-3">
                <div className="flex items-center justify-between text-xs text-sky-100">
                  <span className="inline-flex items-center gap-2 font-semibold">
                    <Loader2 size={13} className="animate-spin" /> {activeJob.message}
                  </span>
                  <span className="font-mono">{activeJob.percent}%</span>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-black/40">
                  <div className="h-full bg-sky-400 transition-all" style={{ width: `${activeJob.percent}%` }} />
                </div>
              </div>
            )}

            {liveHiddenNote && (
              <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-100">
                {liveHiddenNote}
              </div>
            )}

            {/* UNTAGGED RAW PREVIEW (before Forge) */}
            {!timeline && rawPlaybackUrl && (
              <div className="rounded-2xl border border-white/[0.09] bg-[#242424] p-4">
                <div className={`grid gap-3 ${overlayPlaybackUrl ? "grid-cols-1 md:grid-cols-2" : "grid-cols-1"}`}>
                  <div>
                    <div className="mb-1.5 font-mono text-[10.5px] text-white/60">RAW ORIGINAL CAPTURE</div>
                    <video src={rawPlaybackUrl} controls playsInline className="aspect-video w-full rounded-xl bg-black" />
                  </div>
                  {overlayPlaybackUrl && (
                    <div>
                      <div className="mb-1.5 font-mono text-[10.5px] text-purple-200">RECORDED VISION OVERLAY</div>
                      <video src={overlayPlaybackUrl} controls playsInline className="aspect-video w-full rounded-xl bg-black" />
                    </div>
                  )}
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-black/35 px-3.5 py-2.5 text-xs text-white/70">
                  <span>
                    Ready to extract 1:1 native-FPS image sequence, run independent Apple Vision ANE oracle, generate 3.0× microscope audit sheets, and score captured live trace.
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleForge(detail.summary)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#ff7a2c] px-3 py-1.5 font-semibold text-[#1d1d1d] hover:opacity-90"
                  >
                    <Zap size={12} /> Run A→Z Forge Now
                  </button>
                </div>
              </div>
            )}

            {/* FULL FORGED WORKBENCH */}
            {timeline && (
              <>
                {/* SYNCED MULTI-VIEW STAGE */}
                <div className="overflow-hidden rounded-2xl border border-white/[0.09] bg-[#1d1d1d]">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#242424] px-3.5 py-2">
                    <div className="flex items-center gap-1.5">
                      <div className="inline-flex rounded-lg border border-white/10 bg-black/40 p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setViewMode("raw")}
                          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                            viewMode === "raw" ? "bg-[#333333] text-[#e8e8e8]" : "text-white/65 hover:text-white"
                          }`}
                        >
                          <Film size={11} /> Raw Video
                        </button>
                        {overlayPlaybackUrl && (
                          <button
                            type="button"
                            onClick={() => setViewMode("split")}
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                              viewMode === "split" ? "bg-[#333333] text-[#e8e8e8]" : "text-white/65 hover:text-white"
                            }`}
                          >
                            <Columns2 size={11} /> Raw | Overlay Split
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setViewMode("loupe")}
                          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                            viewMode === "loupe" ? "bg-[#333333] text-[#e8e8e8]" : "text-white/65 hover:text-white"
                          }`}
                        >
                          <Search size={11} /> 3.5× Finger Loupe
                        </button>
                      </div>
                    </div>

                    {/* Pixel-truth quick edit controls */}
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
                      <span className="text-white/45">Frame Truth:</span>
                      <button
                        type="button"
                        disabled={busyAction === "patching"}
                        onClick={() => void handleToggleHandContact("L")}
                        title="Toggle Screen-Left contact on this exact frame (Hotkey: 1)"
                        className={`rounded-md border px-2 py-0.5 font-bold ${
                          currentFrameRow?.[3] === 1
                            ? "border-amber-400/60 bg-amber-500/25 text-amber-100"
                            : "border-sky-400/35 bg-sky-500/12 text-sky-200"
                        }`}
                      >
                        L: {currentFrameRow?.[3] === 1 ? "TOUCH" : "OPEN"} ({currentFrameRow?.[5]?.toFixed(2) ?? "--"})
                      </button>
                      <button
                        type="button"
                        disabled={busyAction === "patching"}
                        onClick={() => void handleToggleHandContact("R")}
                        title="Toggle Screen-Right contact on this exact frame (Hotkey: 2)"
                        className={`rounded-md border px-2 py-0.5 font-bold ${
                          currentFrameRow?.[4] === 1
                            ? "border-amber-400/60 bg-amber-500/25 text-amber-100"
                            : "border-sky-400/35 bg-sky-500/12 text-sky-200"
                        }`}
                      >
                        R: {currentFrameRow?.[4] === 1 ? "TOUCH" : "OPEN"} ({currentFrameRow?.[6]?.toFixed(2) ?? "--"})
                      </button>
                      <button
                        type="button"
                        disabled={busyAction === "patching"}
                        onClick={() => void handleToggleHandContact("rest")}
                        className="rounded-md border border-white/12 bg-white/[0.04] px-2 py-0.5 text-white/70 hover:text-white"
                      >
                        Rest
                      </button>
                    </div>
                  </div>

                  {/* VIDEO / SPLIT / 3.5x LOUPE VIEWPORT */}
                  {viewMode === "loupe" ? (
                    <div className="grid grid-cols-1 gap-3 bg-[#141414] p-3 md:grid-cols-3">
                      <div className="flex flex-col gap-1.5">
                        <div className="flex justify-between font-mono text-[10.5px] text-white/60">
                          <span>CLICK FRAME TO AIM LOUPE</span>
                          {manualLoupePt && (
                            <button type="button" onClick={() => setManualLoupePt(null)} className="text-sky-300 hover:underline">
                              Auto-Track
                            </button>
                          )}
                        </div>
                        <div className="relative aspect-video overflow-hidden rounded-xl border border-white/12 bg-black">
                          <img
                            src={datasetFileUrl(serviceUrl, detail.summary.id, `frames/frame_${pad4(curFrame)}.jpg`)}
                            alt={`Frame ${curFrame}`}
                            onClick={(e) => {
                              const r = e.currentTarget.getBoundingClientRect();
                              setManualLoupePt({
                                x: (e.clientX - r.left) / r.width,
                                y: (e.clientY - r.top) / r.height,
                              });
                            }}
                            className="h-full w-full cursor-crosshair object-contain"
                          />
                        </div>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <div className="font-mono text-[10.5px] text-sky-300">
                          3.5× SCREEN-LEFT · {currentFrameRow?.[3] ? "TOUCH" : "OPEN"} (pr={currentFrameRow?.[5]?.toFixed(3) ?? "--"})
                        </div>
                        <canvas ref={loupeLRef} width={420} height={280} className="aspect-[3/2] w-full rounded-xl border border-white/12 bg-black" />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <div className="font-mono text-[10.5px] text-rose-300">
                          3.5× SCREEN-RIGHT · {currentFrameRow?.[4] ? "TOUCH" : "OPEN"} (pr={currentFrameRow?.[6]?.toFixed(3) ?? "--"})
                        </div>
                        <canvas ref={loupeRRef} width={420} height={280} className="aspect-[3/2] w-full rounded-xl border border-white/12 bg-black" />
                      </div>
                    </div>
                  ) : (
                    <div className={`grid bg-black ${viewMode === "split" && overlayPlaybackUrl ? "grid-cols-1 gap-0.5 md:grid-cols-2" : "grid-cols-1"}`}>
                      <div className="relative aspect-video max-h-[420px] w-full bg-black">
                        {rawPlaybackUrl && (
                          <video
                            ref={rawVideoRef}
                            src={rawPlaybackUrl}
                            poster={
                              detail.summary.hasTimeline
                                ? datasetFileUrl(serviceUrl, detail.summary.id, "frames/frame_0001.jpg")
                                : undefined
                            }
                            playsInline
                            preload="auto"
                            className="h-full w-full object-contain"
                            onEnded={() => setPlaying(false)}
                          />
                        )}
                        <div className="pointer-events-none absolute top-2.5 left-2.5 flex items-center gap-2 rounded-lg border border-white/15 bg-black/75 px-2.5 py-1 backdrop-blur-md">
                          {currentSegment && (
                            <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${STATE_PILL_CLASS[currentSegment.state] ?? ""}`}>
                              {currentSegment.label}
                            </span>
                          )}
                          <span className="font-mono text-[11px] font-bold text-white">{currentSegment?.id}</span>
                          {currentSegment?.intentRole === "transition_skew" && (
                            <span className="rounded bg-amber-500/25 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-amber-200">
                              SKEW {currentSegment.frameCount}f
                            </span>
                          )}
                        </div>
                        <span className="pointer-events-none absolute right-2.5 bottom-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9.5px] text-white/75">
                          RAW ORIGINAL
                        </span>
                      </div>
                      {viewMode === "split" && overlayPlaybackUrl && (
                        <div className="relative aspect-video max-h-[420px] w-full bg-black">
                          <video
                            ref={ovVideoRef}
                            src={overlayPlaybackUrl}
                            playsInline
                            muted
                            preload="auto"
                            className="h-full w-full object-contain"
                          />
                          {activeEval && (
                            <div className="pointer-events-none absolute top-2.5 left-2.5 rounded-lg border border-white/15 bg-black/75 px-2.5 py-1 font-mono text-[10.5px] text-purple-200 backdrop-blur-md">
                              ACTUAL: {activeEval.predictedStates[curFrame - 1] ?? "--"}
                            </div>
                          )}
                          <span className="pointer-events-none absolute right-2.5 bottom-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9.5px] text-purple-200">
                            RECORDED VISION OVERLAY
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* TRANSPORT BAR */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-[#242424] px-3.5 py-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const vid = rawVideoRef.current;
                          if (!vid) return;
                          if (vid.paused) {
                            vid.playbackRate = playbackRate;
                            if (ovVideoRef.current) ovVideoRef.current.playbackRate = playbackRate;
                            void vid.play().catch(() => {});
                            void ovVideoRef.current?.play().catch(() => {});
                            setPlaying(true);
                          } else {
                            vid.pause();
                            ovVideoRef.current?.pause();
                            setPlaying(false);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-1 text-[11.5px] font-semibold text-[#07090F] hover:bg-white/90"
                      >
                        {playing ? <Pause size={12} /> : <Play size={12} />}
                        {playing ? "Pause" : "Play"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!currentSegment) return;
                          const prev = timeline.segments[Math.max(0, currentSegment.index - 2)];
                          if (prev) seekToFrame(prev.inFrame, true);
                        }}
                        className="rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 text-[11px] text-white/80 hover:bg-white/10"
                      >
                        <ChevronLeft size={12} className="inline" /> Seg
                      </button>
                      <button
                        type="button"
                        onClick={() => seekToFrame(curFrame - 1, true)}
                        className="rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 font-mono text-[11px] text-white/80 hover:bg-white/10"
                      >
                        −1f
                      </button>
                      <button
                        type="button"
                        onClick={() => seekToFrame(curFrame + 1, true)}
                        className="rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 font-mono text-[11px] text-white/80 hover:bg-white/10"
                      >
                        +1f
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!currentSegment) return;
                          const nxt = timeline.segments[Math.min(timeline.segments.length - 1, currentSegment.index)];
                          if (nxt) seekToFrame(nxt.inFrame, true);
                        }}
                        className="rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 text-[11px] text-white/80 hover:bg-white/10"
                      >
                        Seg <ChevronRight size={12} className="inline" />
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="inline-flex rounded-lg border border-white/10 bg-black/40 p-0.5 font-mono text-[10.5px]">
                        {([0.25, 0.5, 1, 1.5] as const).map((r) => (
                          <button
                            key={r}
                            type="button"
                            onClick={() => {
                              setPlaybackRate(r);
                              if (rawVideoRef.current) rawVideoRef.current.playbackRate = r;
                              if (ovVideoRef.current) ovVideoRef.current.playbackRate = r;
                            }}
                            className={`rounded px-1.5 py-0.5 ${playbackRate === r ? "bg-white/15 text-white" : "text-white/50 hover:text-white"}`}
                          >
                            {r}×
                          </button>
                        ))}
                      </div>
                      <span className="rounded-lg border border-white/10 bg-black/45 px-2.5 py-1 font-mono text-[11.5px] text-white">
                        F{pad4(curFrame)} <span className="text-white/40">/ {totalFrames}</span> · {fmtTc(currentFrameRow?.[1] ?? 0)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 3-LAYER SYNCHRONIZED TIMELINE: TRUTH + ACTUAL + DIFF + TELEMETRY */}
                <div className="space-y-2 rounded-2xl border border-white/[0.09] bg-[#242424] p-3.5">
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="font-mono font-semibold tracking-wider text-white/60 uppercase">
                      Track 1 · Pixel-Verified Ground Truth ({timeline.segments.length} segs)
                    </span>
                    <span className="font-mono text-white/45">
                      {currentSegment ? `${currentSegment.id}: IN F${pad4(currentSegment.inFrame)} → OUT F${pad4(currentSegment.outFrame)} (${currentSegment.durationSec.toFixed(2)}s)` : ""}
                    </span>
                  </div>

                  {/* Track 1: Ground Truth Ribbon */}
                  <div
                    className="relative flex h-9 w-full cursor-ew-resize overflow-hidden rounded-lg border border-white/10 bg-black/50"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
                      seekToFrame(timeToFrame(ratio * durationSec), true);
                    }}
                  >
                    {timeline.segments.map((seg) => {
                      const pct = (seg.durationSec / durationSec) * 100;
                      const isCur = currentSegment?.index === seg.index;
                      return (
                        <div
                          key={seg.id}
                          style={{ width: `${pct}%` }}
                          title={`${seg.id} · ${seg.label} (F${pad4(seg.inFrame)}–F${pad4(seg.outFrame)}, ${seg.durationSec.toFixed(2)}s)`}
                          className={`flex h-full items-center justify-center overflow-hidden border-r border-black/40 font-mono text-[9.5px] font-bold text-black/80 ${
                            STATE_BAR_CLASS[seg.state] ?? "bg-slate-500"
                          } ${isCur ? "ring-2 ring-inset ring-white" : ""}`}
                        >
                          {pct > 3.5 ? (STATE_SHORT_LABEL[seg.state] ?? seg.state.toUpperCase().slice(0, 6)) : ""}
                        </div>
                      );
                    })}
                    <div
                      className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_8px_#fff]"
                      style={{ left: `${((currentFrameRow?.[1] ?? 0) / durationSec) * 100}%` }}
                    />
                  </div>

                  {/* Track 2 & 3: Actual Vision + Diff Ribbon (shown whenever an eval exists!) */}
                  {activeEval && (
                    <>
                      <div className="flex items-center justify-between pt-0.5 font-mono text-[10px] text-white/55">
                        <span>TRACK 2 · ACTUAL VISION ({activeEval.source})</span>
                        <span>
                          F1 <strong className="text-emerald-300">{activeEval.metrics.macroF1}%</strong> · Debounced{" "}
                          <strong className="text-sky-300">{activeEval.metrics.debouncedMacroF1}%</strong>
                        </span>
                      </div>
                      <div className="relative flex h-5 w-full overflow-hidden rounded-md border border-white/10 bg-black/50">
                        {activeEval.actualSegments.map((aseg, idx) => (
                          <div
                            key={`${aseg.inFrame}-${idx}`}
                            style={{ width: `${(aseg.frameCount / totalFrames) * 100}%` }}
                            title={`Actual: ${aseg.state} (F${pad4(aseg.inFrame)}–F${pad4(aseg.outFrame)})`}
                            className={`h-full border-r border-black/30 opacity-85 ${STATE_BAR_CLASS[aseg.state] ?? "bg-slate-500"}`}
                          />
                        ))}
                        <div
                          className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white"
                          style={{ left: `${((currentFrameRow?.[1] ?? 0) / durationSec) * 100}%` }}
                        />
                      </div>

                      <div className="flex items-center justify-between font-mono text-[10px] text-white/55">
                        <span>TRACK 3 · TRUTH-VS-ACTUAL DIFF (CLICK ANY RED BAR TO JUMP)</span>
                        <span className="text-rose-300">{activeEval.disagreements.length} disagreement spans</span>
                      </div>
                      <div className="relative flex h-4 w-full overflow-hidden rounded-md border border-white/10 bg-emerald-500/35">
                        {activeEval.disagreements.map((err) => {
                          const leftPct = ((err.inFrame - 1) / totalFrames) * 100;
                          const widthPct = Math.max(0.45, (err.frameCount / totalFrames) * 100);
                          const color =
                            err.kind === "skew_edge"
                              ? "bg-amber-400"
                              : err.kind === "false_negative"
                                ? "bg-orange-500"
                                : "bg-rose-500";
                          return (
                            <button
                              key={err.id}
                              type="button"
                              onClick={() => seekToFrame(err.inFrame, true)}
                              style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                              title={`${err.id} (${err.kind}): Truth=${err.truthState} vs Actual=${err.predictedState} at F${pad4(err.inFrame)}–F${pad4(err.outFrame)}`}
                              className={`absolute top-0 bottom-0 cursor-pointer ${color} hover:brightness-125`}
                            />
                          );
                        })}
                        <div
                          className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white"
                          style={{ left: `${((currentFrameRow?.[1] ?? 0) / durationSec) * 100}%` }}
                        />
                      </div>
                    </>
                  )}

                  {/* Telemetry Canvas */}
                  <div
                    className="relative cursor-ew-resize overflow-hidden rounded-lg border border-white/10 bg-[#1c1c1c]"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
                      seekToFrame(timeToFrame(ratio * durationSec), true);
                    }}
                  >
                    <canvas ref={telCanvasRef} height={76} className="block h-[76px] w-full" />
                    <div className="pointer-events-none absolute top-1 left-2 flex gap-3 rounded bg-black/65 px-2 py-0.5 font-mono text-[9.5px] text-white/65">
                      <span className="text-sky-300">─ L Ratio</span>
                      <span className="text-rose-300">─ R Ratio</span>
                      <span className="text-white/50">░ 0.12–0.16 Overlap</span>
                    </div>
                  </div>
                </div>

                {/* LOWER TABS */}
                <div className="overflow-hidden rounded-2xl border border-white/[0.09] bg-[#242424]">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-3.5 py-2">
                    <div className="inline-flex rounded-xl border border-white/10 bg-black/40 p-0.5 text-[11.5px]">
                      {(
                        [
                          ["cues", `IN/OUT Cue Sheet (${timeline.segments.length})`],
                          ["eval", `Truth vs Actual (${detail.evals.length})`],
                          ["audit", `Nuance & Microscope (${timeline.nuanceAudit?.edgeCases?.length ?? 0})`],
                          ["rubric", `Rubric (${detail.rubricReport?.passedCount ?? 0}/${detail.rubricReport?.totalChecks ?? 5})`],
                        ] as const
                      ).map(([tabId, label]) => (
                        <button
                          key={tabId}
                          type="button"
                          onClick={() => setLowerTab(tabId)}
                          className={`rounded-lg px-3 py-1 font-medium transition ${
                            lowerTab === tabId ? "bg-[#333333] text-[#e8e8e8]" : "text-white/65 hover:text-white"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {lowerTab === "cues" && (
                      <div className="inline-flex rounded-lg border border-white/10 bg-black/40 p-0.5 text-[10.5px]">
                        <button
                          type="button"
                          onClick={() => setHideSkewRows(false)}
                          className={`rounded px-2 py-0.5 ${!hideSkewRows ? "bg-white/15 text-white" : "text-white/55"}`}
                        >
                          All {timeline.segments.length} Physical
                        </button>
                        <button
                          type="button"
                          onClick={() => setHideSkewRows(true)}
                          className={`rounded px-2 py-0.5 ${hideSkewRows ? "bg-white/15 text-white" : "text-white/55"}`}
                        >
                          {timeline.summary.primarySegmentCount ?? timeline.segments.length} Primary Only
                        </button>
                      </div>
                    )}
                  </div>

                  {/* TAB 1: CUE SHEET */}
                  {lowerTab === "cues" && (
                    <div className="max-h-[420px] overflow-auto">
                      <table className="w-full border-collapse text-left text-[11.5px]">
                        <thead className="sticky top-0 bg-[#202020] text-[10px] tracking-wider text-white/45 uppercase">
                          <tr>
                            <th className="px-3 py-2">Seg</th>
                            <th className="px-3 py-2">State &amp; L/R</th>
                            <th className="px-3 py-2">IN</th>
                            <th className="px-3 py-2">OUT</th>
                            <th className="px-3 py-2">Dur</th>
                            <th className="px-3 py-2">Hands, Motion &amp; Audit Note</th>
                          </tr>
                        </thead>
                        <tbody>
                          {timeline.segments
                            .filter((s) => !hideSkewRows || s.intentRole !== "transition_skew")
                            .map((s) => {
                              const active = currentSegment?.index === s.index;
                              return (
                                <tr
                                  key={s.id}
                                  onClick={() => seekToFrame(s.inFrame, true)}
                                  className={`cursor-pointer border-t border-white/[0.06] transition hover:bg-white/[0.04] ${
                                    active ? "bg-sky-500/12" : s.intentRole === "transition_skew" ? "bg-amber-500/[0.04]" : ""
                                  }`}
                                >
                                  <td className="px-3 py-2 font-mono font-bold text-white/75">{s.id}</td>
                                  <td className="px-3 py-2">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${STATE_PILL_CLASS[s.state] ?? ""}`}>
                                        {s.label}
                                      </span>
                                      {s.intentRole === "transition_skew" && (
                                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-amber-200">
                                          SKEW {s.frameCount}f
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="px-3 py-2 font-mono">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        seekToFrame(s.inFrame, true);
                                      }}
                                      className="rounded border border-white/12 bg-black/40 px-1.5 py-0.5 text-white hover:border-white/30"
                                    >
                                      F{pad4(s.inFrame)}
                                    </button>
                                    <div className="mt-0.5 text-[10px] text-white/45">{s.inTimecode}</div>
                                  </td>
                                  <td className="px-3 py-2 font-mono">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        seekToFrame(s.outFrame, true);
                                      }}
                                      className="rounded border border-white/12 bg-black/40 px-1.5 py-0.5 text-white hover:border-white/30"
                                    >
                                      F{pad4(s.outFrame)}
                                    </button>
                                    <div className="mt-0.5 text-[10px] text-white/45">{s.outTimecode}</div>
                                  </td>
                                  <td className="px-3 py-2 font-mono">
                                    <div className="font-semibold text-white">{s.durationSec.toFixed(2)}s</div>
                                    <div className="text-[10px] text-white/45">{s.frameCount}f</div>
                                  </td>
                                  <td className="px-3 py-2">
                                    <div className="text-white/90">{s.activeHands} · {s.motionDetail}</div>
                                    {s.validationNote && <div className="text-[10.5px] text-white/50">{s.validationNote}</div>}
                                  </td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* TAB 2: TRUTH VS ACTUAL EVAL & SCORECARD (hidden until the labels are locked) */}
                  {lowerTab === "eval" && !labelsLocked && (
                    <div className="p-3.5 text-xs text-white/70">
                      Live results stay hidden until a person confirms these labels, so the gold pass isn't shaped by what the
                      system did. Run the spot-check (frame labels) or confirm every event window first.
                    </div>
                  )}
                  {lowerTab === "eval" && labelsLocked && (
                    <div className="space-y-3 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {detail.evals.length > 0 && (
                            <select
                              value={activeEval?.id ?? ""}
                              onChange={(e) => setSelectedEvalId(e.target.value)}
                              className="rounded-lg border border-white/12 bg-black/45 px-2.5 py-1.5 font-mono text-[11px] text-white outline-none"
                            >
                              {detail.evals.map((ev) => (
                                <option key={ev.id} value={ev.id} className="bg-[#242424]">
                                  {ev.source} · F1 {ev.metrics.macroF1}% ({ev.id})
                                </option>
                              ))}
                            </select>
                          )}
                          {detail.summary.hasLiveTrace && (
                            <button
                              type="button"
                              disabled={busyAction === "evaluating"}
                              onClick={() => void handleScoreLiveTrace()}
                              className="inline-flex items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25"
                            >
                              <Zap size={11} /> Score Captured Live Trace
                            </button>
                          )}
                          <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25">
                            <Upload size={11} /> Score trace.json / .jsonl
                            <input
                              type="file"
                              accept=".json,.jsonl"
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) void handleUploadTraceEval(f);
                                e.target.value = "";
                              }}
                            />
                          </label>
                        </div>

                        {activeEval && (
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(activeEval.markdownReport);
                              flashNotice("Copied Markdown Truth-vs-Actual Scorecard!");
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] text-white/80 hover:bg-white/10"
                          >
                            <Copy size={11} /> Copy Scorecard
                          </button>
                        )}
                      </div>

                      {!activeEval ? (
                        <div className="rounded-xl border border-dashed border-white/12 p-6 text-center text-xs text-white/55">
                          No evaluations scored yet. Upload a <code className="text-emerald-300">trace.json</code> (e.g. from Telescope <code className="text-sky-300">sim-footage.mjs</code>) or score a dual-captured Gym/Sandbox session above!
                        </div>
                      ) : (
                        <>
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                            {[
                              ["Strict Macro F1", `${activeEval.metrics.macroF1}%`, `Acc ${activeEval.metrics.frameAccuracy}%`, "text-emerald-300"],
                              ["Debounced F1", `${activeEval.metrics.debouncedMacroF1}%`, "Excl. 1–2f skew", "text-sky-300"],
                              ["Soft-Palm Reject", activeEval.metrics.nuance.softPalmRejectionRate != null ? `${activeEval.metrics.nuance.softPalmRejectionRate}%` : "n/a", `${activeEval.metrics.nuance.softPalmFrames}f`, "text-sky-200"],
                              ["Near-Contact Rej", activeEval.metrics.nuance.nearContactRejectionRate != null ? `${activeEval.metrics.nuance.nearContactRejectionRate}%` : "n/a", `${activeEval.metrics.nuance.nearContactFrames}f`, "text-rose-300"],
                              ["Flat-Pad Recall", activeEval.metrics.nuance.flatPadRecallRate != null ? `${activeEval.metrics.nuance.flatPadRecallRate}%` : "n/a", `${activeEval.metrics.nuance.flatPadFrames}f`, "text-emerald-200"],
                              ["Onset / Release", `${activeEval.metrics.latencies.onsetMedianMs ?? "--"}ms`, `Rel ${activeEval.metrics.latencies.releaseMedianMs ?? "--"}ms`, "text-amber-200"],
                            ].map(([k, v, sub, cls]) => (
                              <div key={k} className="rounded-xl border border-white/[0.08] bg-black/35 p-2.5">
                                <div className="text-[10px] font-medium text-white/50">{k}</div>
                                <div className={`mt-0.5 font-mono text-base font-bold ${cls}`}>{v}</div>
                                <div className="font-mono text-[10px] text-white/45">{sub}</div>
                              </div>
                            ))}
                          </div>

                          <div className="space-y-1.5">
                            <div className="font-mono text-[10.5px] font-semibold text-white/60 uppercase">
                              Disagreements ({activeEval.disagreements.length} spans — click to jump)
                            </div>
                            <div className="max-h-[220px] space-y-1 overflow-y-auto">
                              {activeEval.disagreements.length === 0 ? (
                                <div className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-200">
                                  Zero disagreements — 100.0% frame-exact match!
                                </div>
                              ) : (
                                activeEval.disagreements.slice(0, 40).map((err) => (
                                  <button
                                    key={err.id}
                                    type="button"
                                    onClick={() => seekToFrame(err.inFrame, true)}
                                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-white/[0.025] px-3 py-1.5 text-left font-mono text-[11px] hover:border-rose-400/40 hover:bg-rose-500/10"
                                  >
                                    <span className="flex items-center gap-2">
                                      <span className="font-bold text-rose-300">{err.id}</span>
                                      <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/80">{err.kind}</span>
                                      <span className="text-white">
                                        F{pad4(err.inFrame)}–F{pad4(err.outFrame)} ({err.frameCount}f)
                                      </span>
                                    </span>
                                    <span className="text-white/75">
                                      Truth <strong className="text-emerald-300">{err.truthState}</strong> ≠ Actual{" "}
                                      <strong className="text-rose-300">{err.predictedState}</strong>
                                    </span>
                                  </button>
                                ))
                              )}
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {/* TAB 3: NUANCE & MICROSCOPE AUDIT */}
                  {lowerTab === "audit" && (
                    <div className="space-y-3 p-3.5">
                      {/* Candidate Review Bar */}
                      {detail.candidates && detail.candidates.items.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-400/25 bg-sky-500/10 px-3 py-2 text-xs">
                          <span className="text-sky-100">
                            Edge Candidates:{" "}
                            <strong>
                              {detail.candidates.items.filter((c) => c.reviewed).length} / {detail.candidates.items.length}
                            </strong>{" "}
                            signed off
                          </span>
                          {detail.candidates.items.some((c) => !c.reviewed) && (
                            <button
                              type="button"
                              onClick={async () => {
                                setBusyAction("patching");
                                await patchDatasetTimeline(serviceUrl, detail.summary.id, { reviewAll: true });
                                await refreshDetail(detail.summary.id);
                                setBusyAction(null);
                                flashNotice("Marked all edge candidates reviewed!");
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-sky-400 px-2.5 py-1 text-[11px] font-semibold text-[#05080D] hover:bg-sky-300"
                            >
                              <Check size={11} /> Sign Off All Reviewed
                            </button>
                          )}
                        </div>
                      )}

                      {/* Add Nuance Callout at current frame */}
                      <form onSubmit={(e) => void handleAddEdgeCase(e)} className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-black/35 p-2.5 text-[11px]">
                        <span className="font-mono text-white/60">Tag F{pad4(curFrame)}:</span>
                        <select
                          value={newEdgeCat}
                          onChange={(e) => setNewEdgeCat(e.target.value)}
                          className="rounded-lg border border-white/12 bg-[#242424] px-2 py-1 text-white"
                        >
                          <option value="near_contact_excluded">Excluded Near-Contact</option>
                          <option value="soft_palm">Soft-Hand Palm</option>
                          <option value="flat_pad_pinch">Flat-Pad Pinch</option>
                          <option value="staggered_skew">Staggered Skew</option>
                        </select>
                        <select
                          value={newEdgeHand}
                          onChange={(e) => setNewEdgeHand(e.target.value)}
                          className="rounded-lg border border-white/12 bg-[#242424] px-2 py-1 text-white"
                        >
                          <option value="L">L</option>
                          <option value="R">R</option>
                          <option value="Both">Both</option>
                        </select>
                        <input
                          type="text"
                          value={newEdgeNote}
                          onChange={(e) => setNewEdgeNote(e.target.value)}
                          placeholder="Pixel-verified nuance note…"
                          className="min-w-[180px] flex-1 rounded-lg border border-white/12 bg-black/45 px-2.5 py-1 text-white outline-none"
                        />
                        <button type="submit" className="rounded-lg bg-white/15 px-2.5 py-1 font-semibold text-white hover:bg-white/25">
                          + Add Callout
                        </button>
                      </form>

                      {/* Nuance Edge-Case Cards */}
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                        {(timeline.nuanceAudit?.edgeCases ?? []).map((ec) => (
                          <button
                            key={ec.id}
                            type="button"
                            onClick={() => {
                              seekToFrame(ec.frame, true);
                              setViewMode("loupe");
                            }}
                            className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-2.5 text-left hover:border-white/25 hover:bg-white/[0.05]"
                          >
                            <div className="flex items-center justify-between font-mono text-[10px]">
                              <span className="rounded bg-white/10 px-1.5 py-0.5 text-white/80 uppercase">{ec.category}</span>
                              <span className="text-sky-300">
                                F{pad4(ec.frame)} · {ec.hand}:{ec.visionPinchRatio?.toFixed(3) ?? "--"} · <Eye size={10} className="inline" /> 3.5×
                              </span>
                            </div>
                            <div className="mt-1 text-[11.5px] font-semibold text-white">{ec.title}</div>
                            <div className="mt-0.5 text-[11px] text-white/60">{ec.detail}</div>
                          </button>
                        ))}
                      </div>

                      {/* Auto-generated Microscope & Overview Contact Sheets */}
                      {detail.auditSheets.length > 0 && (
                        <div className="space-y-2 pt-2">
                          <div className="font-mono text-[10.5px] font-semibold text-white/60 uppercase">
                            Generated Audit Contact Sheets
                          </div>
                          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                            {detail.auditSheets.map((rel) => (
                              <a
                                key={rel}
                                href={datasetFileUrl(serviceUrl, detail.summary.id, rel)}
                                target="_blank"
                                rel="noreferrer"
                                className="overflow-hidden rounded-xl border border-white/12 bg-black/50 hover:border-white/30"
                              >
                                <div className="border-b border-white/10 px-2.5 py-1 font-mono text-[10.5px] text-white/75">{rel} ↗</div>
                                <img
                                  src={datasetFileUrl(serviceUrl, detail.summary.id, rel)}
                                  alt={rel}
                                  className="max-h-[260px] w-full object-contain"
                                />
                              </a>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* TAB 4: QUALITY RUBRIC GATE */}
                  {lowerTab === "rubric" && detail.rubricReport && (
                    <div className="space-y-2.5 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs">
                          {detail.rubricReport.passed ? (
                            <CheckCircle2 size={15} className="text-emerald-400" />
                          ) : (
                            <AlertTriangle size={15} className="text-amber-400" />
                          )}
                          <span className="font-semibold text-white">
                            Quality Benchmark Score: {detail.rubricReport.score}% ({detail.rubricReport.passedCount}/{detail.rubricReport.totalChecks} checks)
                          </span>
                        </div>
                        {detail.summary.stage === "staging" && (
                          <button
                            type="button"
                            disabled={!detail.rubricReport.passed || busyAction === "promoting"}
                            onClick={() => void handlePromote(false)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#ff7a2c] px-3 py-1.5 text-xs font-semibold text-[#1d1d1d] hover:opacity-90 disabled:opacity-40"
                          >
                            <ShieldCheck size={13} /> Promote to Verified ★
                          </button>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        {detail.rubricReport.checks.map((ch) => (
                          <div
                            key={ch.id}
                            className={`flex items-start justify-between gap-3 rounded-xl border px-3 py-2 text-xs ${
                              ch.passed
                                ? "border-emerald-400/25 bg-emerald-500/[0.06]"
                                : "border-amber-400/35 bg-amber-500/[0.08]"
                            }`}
                          >
                            <div>
                              <div className="font-semibold text-white">{ch.name}</div>
                              <div className="text-[11px] text-white/65">{ch.detail}</div>
                            </div>
                            <span className={`shrink-0 font-mono text-[10.5px] font-bold ${ch.passed ? "text-emerald-300" : "text-amber-300"}`}>
                              {ch.passed ? "PASS" : "ACTION NEEDED"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}
