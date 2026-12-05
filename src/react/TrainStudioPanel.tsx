"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Box,
  Check,
  Cpu,
  Download,
  ExternalLink,
  Loader2,
  Play,
  Rocket,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import type { TemporalFeatureProfile } from "../core/temporal-features";
import { useSpatialTracker } from "./provider";

export interface TrainStudioPanelProps {
  serviceUrl: string;
  projectId: string;
  surface: string;
  studyId: string;
  onTestInSandbox?: (modelId?: string, kind?: string) => void;
}

type TrainGearTab = "gear1-temporal" | "gear2-fewshot" | "gear3-detector";

interface SplitPreview {
  trainClipIds: string[];
  evalClipIds: string[];
  clipStatuses: Record<string, string>;
  promotable: boolean;
  promotableBlockers: string[];
}

interface ClipBoxesInfo {
  clipId: string;
  hasBoxes: boolean;
  locked: boolean;
  tampered: boolean;
  frameCount: number;
  confirmedFrameCount: number;
  boxCount: number;
  confirmedBy?: string | null;
  classes: string[];
}

interface BoxesSummaryResponse {
  ok: boolean;
  clips: ClipBoxesInfo[];
  classes: string[];
  totalFrames: number;
  totalBoxes: number;
  lockedClipCount: number;
  split?: {
    trainClipIds: string[];
    evalClipIds: string[];
    promotable: boolean;
    promotableBlockers: string[];
  } | null;
}

interface DetectorEngineOption {
  id: string;
  label: string;
  available: boolean;
  hasMasks?: boolean;
  default?: boolean;
  optional?: boolean;
}

interface TrainerJobSummary {
  jobId: string;
  kind: string;
  status: "running" | "completed" | "failed" | "cancelled";
  progress: number;
  epoch: number;
  totalEpochs: number;
  loss: number | null;
  valF1: number | null;
  valAcc: number | null;
  error?: string | null;
  result?: {
    modelId?: string;
    sizeBytes?: number;
    promotable?: boolean;
    metrics?: { evalMacroF1?: number; evalAccuracy?: number; map50?: number; msPerFrame?: number; durationSec?: number };
  } | null;
}

interface CustomModelRecord {
  id: string;
  name: string;
  kind: string;
  projectId: string;
  featureProfile?: string;
  outputFormat?: string;
  sizeBytes?: number;
  onnxSizeKb?: number;
  classes?: string[];
  promotable?: boolean;
  promotableBlockers?: string[];
  metrics?: {
    evalMacroF1?: number;
    evalAccuracy?: number;
    map50?: number;
    msPerFrame?: number;
    accuracy?: number;
    durationSec?: number;
  };
}

/**
 * Calm 5-Step Local Custom Training Studio Panel supporting all 3 training gears:
 *   - Gear 1 · Temporal ONNX (5-30s, <200 KB 1D-TCN)
 *   - Gear 2 · Few-Shot ONNX (10-30s, standalone-web crop classifier from project exemplar pack)
 *   - Gear 3 · Object / Mask Detector (local MPS YOLO26n/YOLO11n/RF-DETR, keyframe lock, COCO/YOLO zip & ONNX import)
 *
 * Studio-only component (fenced in `src/boundary.test.ts`).
 */
export function TrainStudioPanel({
  serviceUrl,
  projectId,
  surface,
  studyId,
  onTestInSandbox,
}: TrainStudioPanelProps) {
  const tracker = useSpatialTracker();
  const base = serviceUrl.replace(/\/+$/, "");

  const [gear, setGear] = useState<TrainGearTab>("gear1-temporal");
  const [split, setSplit] = useState<SplitPreview | null>(null);
  const [splitError, setSplitError] = useState<string | null>(null);
  const [boxesSummary, setBoxesSummary] = useState<BoxesSummaryResponse | null>(null);
  const [engines, setEngines] = useState<DetectorEngineOption[]>([]);
  const [modelName, setModelName] = useState(`${projectId}-${studyId}`);
  const [featureProfile, setFeatureProfile] = useState<TemporalFeatureProfile>("hand-v1");
  const [detectorEngine, setDetectorEngine] = useState("yolo26n");
  const [epochs, setEpochs] = useState(25);
  const [detectorEpochs, setDetectorEpochs] = useState(15);
  const [activeJob, setActiveJob] = useState<TrainerJobSummary | null>(null);
  const [models, setModels] = useState<CustomModelRecord[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // External ONNX import form state
  const [importOpen, setImportOpen] = useState(false);
  const [importName, setImportName] = useState("");
  const [importClasses, setImportClasses] = useState("");
  const [importFormat, setImportFormat] = useState<"auto" | "yolo-e2e" | "yolo-v8" | "rf-detr">("auto");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [allowExploratoryPromote, setAllowExploratoryPromote] = useState(false);

  const studyPath = `${encodeURIComponent(projectId)}/${encodeURIComponent(surface)}/${encodeURIComponent(studyId)}`;

  const refreshData = useCallback(async () => {
    if (!tracker.serviceConnected) return;
    try {
      const [spRes, boxRes, engRes, modRes, jobsRes] = await Promise.all([
        fetch(`${base}/api/trainer/studies/${studyPath}/split-preview`, { cache: "no-store" }),
        fetch(`${base}/api/trainer/studies/${studyPath}/boxes-summary`, { cache: "no-store" }),
        fetch(`${base}/api/trainer/engines`, { cache: "no-store" }),
        fetch(`${base}/api/trainer/models?projectId=${encodeURIComponent(projectId)}`, { cache: "no-store" }),
        fetch(`${base}/api/trainer/jobs`, { cache: "no-store" }),
      ]);
      if (spRes.ok) {
        const sp = (await spRes.json()) as { ok?: boolean; error?: string } & SplitPreview;
        if (sp.ok) {
          setSplit(sp);
          setSplitError(null);
        } else {
          setSplit(null);
          setSplitError(sp.error ?? null);
        }
      } else {
        let msg = `Split preview unavailable (HTTP ${spRes.status})`;
        try {
          const errDoc = (await spRes.json()) as { error?: string };
          if (errDoc.error) msg = errDoc.error;
        } catch {
          // keep status message
        }
        setSplit(null);
        setSplitError(msg);
      }
      if (boxRes.ok) {
        const bx = (await boxRes.json()) as BoxesSummaryResponse;
        setBoxesSummary(bx.ok ? bx : null);
      } else {
        setBoxesSummary(null);
      }
      if (engRes.ok) {
        const eg = (await engRes.json()) as { ok?: boolean; engines?: DetectorEngineOption[] };
        if (eg.ok && eg.engines) {
          setEngines(eg.engines);
          setDetectorEngine((cur) => {
            if (eg.engines!.some((e) => e.id === cur && e.available)) return cur;
            const firstAvail = eg.engines!.find((e) => e.available);
            return firstAvail ? firstAvail.id : cur;
          });
        }
      }
      if (modRes.ok) {
        const md = (await modRes.json()) as { ok?: boolean; models?: CustomModelRecord[] };
        setModels(md.models ?? []);
      }
      if (jobsRes.ok) {
        const jd = (await jobsRes.json()) as { ok?: boolean; jobs?: TrainerJobSummary[] };
        const running = (jd.jobs ?? []).find((j) => j.status === "running");
        if (running) setActiveJob(running);
      }
    } catch {
      // ignore transient offline probes
    }
  }, [base, projectId, studyPath, tracker.serviceConnected]);

  useEffect(() => {
    setModelName(`${projectId}-${studyId}`);
    setSplit(null);
    setSplitError(null);
    setBoxesSummary(null);
    void refreshData();
  }, [projectId, studyId, refreshData]);

  // Apply instant Hub WS/SSE `trainer.*` push events immediately (zero lag!)
  useEffect(() => {
    const ev = tracker.latestTrainerEvent;
    if (!ev || !ev.jobId) return;
    setActiveJob((prev) => {
      if (prev && prev.jobId !== ev.jobId && prev.status === "running") return prev;
      const status: TrainerJobSummary["status"] =
        ev.type === "trainer.completed"
          ? "completed"
          : ev.type === "trainer.failed"
            ? "failed"
            : ev.type === "trainer.cancelled"
              ? "cancelled"
              : "running";
      return {
        jobId: ev.jobId!,
        kind: ev.kind ?? prev?.kind ?? "temporal",
        status,
        progress: typeof ev.progress === "number" ? ev.progress : status === "completed" ? 1 : (prev?.progress ?? 0),
        epoch: typeof ev.epoch === "number" ? ev.epoch : (prev?.epoch ?? 0),
        totalEpochs: typeof ev.totalEpochs === "number" ? ev.totalEpochs : (prev?.totalEpochs ?? 0),
        loss: ev.loss !== undefined ? ev.loss : (prev?.loss ?? null),
        valF1: ev.valF1 !== undefined ? ev.valF1 : (prev?.valF1 ?? null),
        valAcc: ev.valAcc !== undefined ? ev.valAcc : (prev?.valAcc ?? null),
        error: ev.error ?? (status === "running" ? null : prev?.error ?? null),
        result: (ev.result as TrainerJobSummary["result"]) ?? prev?.result ?? null,
      };
    });
    if (ev.type === "trainer.completed" || ev.type === "trainer.failed" || ev.type === "trainer.cancelled") {
      void refreshData();
    }
  }, [tracker.latestTrainerEvent, refreshData]);

  // Calm safety-net fallback poll ONLY while a job is running (keyed on jobId + status, never torn down on ticks)
  const runningJobId = activeJob?.status === "running" ? activeJob.jobId : null;
  useEffect(() => {
    if (!runningJobId) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`${base}/api/trainer/jobs/${encodeURIComponent(runningJobId)}`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const body = (await res.json()) as { ok?: boolean; job?: TrainerJobSummary };
        if (body.job) {
          setActiveJob(body.job);
          if (body.job.status !== "running") {
            void refreshData();
          }
        }
      } catch {
        // ignore transient poll errors
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [runningJobId, base, refreshData]);

  const handleStartTemporalTrain = async () => {
    setError(null);
    setNotice(null);
    setBusyAction("train");
    try {
      const res = await fetch(`${base}/api/trainer/temporal`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SpatialTracker": "control" },
        body: JSON.stringify({
          projectId,
          surface,
          studyId,
          modelName: modelName.trim() || `${projectId}-${studyId}`,
          featureProfile,
          epochs,
          trainClipIds: split?.trainClipIds,
          evalClipIds: split?.evalClipIds,
        }),
      });
      const body = (await res.json()) as { ok?: boolean; job?: TrainerJobSummary; error?: string };
      if (!res.ok || !body.ok || !body.job) {
        setError(body.error ?? `Trainer returned HTTP ${res.status}`);
      } else {
        setActiveJob(body.job);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed starting training job");
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartFewShotTrain = async () => {
    setError(null);
    setNotice(null);
    setBusyAction("fewshot");
    try {
      const res = await fetch(`${base}/api/trainer/fewshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SpatialTracker": "control" },
        body: JSON.stringify({
          projectId,
          modelName: modelName.trim() || `${projectId}-exemplars`,
          epochs: 20,
        }),
      });
      const body = (await res.json()) as { ok?: boolean; job?: TrainerJobSummary; error?: string };
      if (!res.ok || !body.ok || !body.job) {
        setError(body.error ?? `Few-shot trainer returned HTTP ${res.status}`);
      } else {
        setActiveJob(body.job);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed starting few-shot training");
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartDetectorTrain = async () => {
    setError(null);
    setNotice(null);
    setBusyAction("detector");
    try {
      const res = await fetch(`${base}/api/trainer/detector`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SpatialTracker": "control" },
        body: JSON.stringify({
          projectId,
          surface,
          studyId,
          modelName: modelName.trim() || `${projectId}-${studyId}-det`,
          engine: detectorEngine,
          epochs: detectorEpochs,
          trainClipIds: boxesSummary?.split?.trainClipIds,
          evalClipIds: boxesSummary?.split?.evalClipIds,
        }),
      });
      const body = (await res.json()) as { ok?: boolean; job?: TrainerJobSummary; error?: string };
      if (!res.ok || !body.ok || !body.job) {
        setError(body.error ?? `Detector trainer returned HTTP ${res.status}`);
      } else {
        setActiveJob(body.job);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed starting detector training");
    } finally {
      setBusyAction(null);
    }
  };

  const handleAssistKeyframes = async (clipId: string) => {
    setError(null);
    setNotice(null);
    setBusyAction(`assist:${clipId}`);
    try {
      const res = await fetch(`${base}/api/datasets/${encodeURIComponent(clipId)}/keyframes/assist`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SpatialTracker": "control" },
        body: JSON.stringify({ maxFrames: 30 }),
      });
      const body = (await res.json()) as { ok?: boolean; frameCount?: number; error?: string };
      if (!res.ok || !body.ok) {
        setError(body.error ?? `Assist failed (${res.status})`);
      } else {
        setNotice(`Extracted ${body.frameCount ?? 0} diverse keyframes for ${clipId}`);
        void refreshData();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Assist keyframes failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadExportZip = async (fmt: "coco" | "yolo") => {
    setError(null);
    setNotice(null);
    setBusyAction(`export:${fmt}`);
    try {
      const res = await fetch(`${base}/api/trainer/studies/${studyPath}/export?format=${fmt}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        let msg = `Export failed (HTTP ${res.status})`;
        try {
          const errBody = (await res.json()) as { error?: string };
          if (errBody.error) msg = errBody.error;
        } catch {
          // keep status message
        }
        setError(msg);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${projectId}-${studyId}-${fmt}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(`Downloaded ${fmt.toUpperCase()} dataset zip.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Dataset export failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportOnnx = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importFile) {
      setError("Choose an .onnx model file first.");
      return;
    }
    const cleanClasses = importClasses
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setError(null);
    setNotice(null);
    setBusyAction("import");
    try {
      const qs = new URLSearchParams({
        projectId,
        modelName: importName.trim() || importFile.name.replace(/\.onnx$/i, ""),
        outputFormat: importFormat,
        ...(cleanClasses.length > 0 ? { classes: cleanClasses.join(",") } : {}),
      });
      const res = await fetch(`${base}/api/trainer/models/import?${qs.toString()}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-SpatialTracker": "control",
        },
        body: importFile,
      });
      const body = (await res.json()) as { ok?: boolean; modelId?: string; error?: string };
      if (!res.ok || !body.ok) {
        setError(body.error ?? `Import failed (${res.status})`);
      } else {
        setNotice(`Imported ${body.modelId} and hot-synced to Hub worker.`);
        setImportOpen(false);
        setImportFile(null);
        setImportName("");
        setImportClasses("");
        void refreshData();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "External ONNX import failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancel = async () => {
    if (!activeJob) return;
    setBusyAction("cancel");
    try {
      await fetch(`${base}/api/trainer/jobs/${encodeURIComponent(activeJob.jobId)}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SpatialTracker": "control" },
        body: "{}",
      });
      void refreshData();
    } finally {
      setBusyAction(null);
    }
  };

  const handlePromote = async (model: CustomModelRecord) => {
    setError(null);
    setNotice(null);
    if (!model.promotable && !allowExploratoryPromote) {
      setError(
        "This model is exploratory (missing locked VALID held-out gold). Check 'Allow exploratory promote' below to override.",
      );
      return;
    }
    setBusyAction(`promote:${model.id}`);
    try {
      const targetProj = tracker.projects.find((p) => p.id === projectId);
      const res = await fetch(`${base}/api/trainer/models/${encodeURIComponent(model.id)}/promote`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SpatialTracker": "control" },
        body: JSON.stringify({
          projectId,
          allowExploratory: !model.promotable && allowExploratoryPromote,
          ...(targetProj?.bundledHash ? { expectedBundledHash: targetProj.bundledHash } : {}),
        }),
      });
      const body = (await res.json()) as { ok?: boolean; publicUrl?: string; error?: string };
      if (!res.ok || !body.ok) {
        setError(body.error ?? `Promote failed (${res.status})`);
      } else {
        setNotice(`Promoted to ${body.publicUrl ?? "project"}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Promote failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteModel = async (modelId: string) => {
    setBusyAction(`delete:${modelId}`);
    try {
      await fetch(`${base}/api/trainer/models/${encodeURIComponent(modelId)}`, {
        method: "DELETE",
        headers: { "X-SpatialTracker": "control" },
      });
      void refreshData();
    } finally {
      setBusyAction(null);
    }
  };

  const activeBadgeReady =
    gear === "gear3-detector" ? Boolean(boxesSummary?.split?.promotable) : Boolean(split?.promotable);

  return (
    <section
      data-testid="train-studio-panel"
      className="mt-4 rounded-2xl border border-white/[0.09] bg-[#0B0F19] p-4 text-white"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-white">
            <Cpu size={14} className="text-emerald-300" />
            Custom Model Training
          </div>
          <p className="mt-0.5 text-[11px] text-white/50">
            Isolated local worker on Apple Silicon — trains portable ONNX models for both Hub and standalone web deploys.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "gear1-temporal", label: "Gear 1 · Temporal" },
              { id: "gear2-fewshot", label: "Gear 2 · Few-Shot" },
              { id: "gear3-detector", label: "Gear 3 · Object Detector" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`train-tab-${tab.id}`}
              onClick={() => setGear(tab.id)}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                gear === tab.id
                  ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-100"
                  : "border-white/10 bg-white/[0.03] text-white/60 hover:text-white"
              }`}
            >
              {tab.label}
            </button>
          ))}

          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] ${
              activeBadgeReady
                ? "border-emerald-400/35 bg-emerald-500/12 text-emerald-200"
                : "border-amber-400/35 bg-amber-500/12 text-amber-200"
            }`}
          >
            {activeBadgeReady ? <ShieldCheck size={11} /> : <AlertTriangle size={11} />}
            {activeBadgeReady ? "Gold Held-Out Ready" : "Exploratory Split"}
          </span>
        </div>
      </div>

      {/* GEAR 1 · TEMPORAL 1D-TCN */}
      {gear === "gear1-temporal" && (
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-[11px]">
            <div className="font-semibold text-white/75">1. Clip Split (Zero Leakage)</div>
            {split ? (
              <div className="mt-1.5 space-y-1 font-mono text-[10.5px] text-white/65">
                <div>Train clips: {split.trainClipIds.length}</div>
                <div>Held-out eval: {split.evalClipIds.length}</div>
                {split.promotableBlockers.length > 0 && (
                  <div className="mt-1 text-[10px] text-amber-200/85">{split.promotableBlockers[0]}</div>
                )}
              </div>
            ) : (
              <div className="mt-1.5 text-white/45">{splitError ?? "Record at least 1 clip in this study to train."}</div>
            )}
          </div>

          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-[11px]">
            <div className="font-semibold text-white/75">2. Modality Feature Profile</div>
            <div className="mt-1.5 space-y-1.5">
              <select
                aria-label="Feature profile"
                value={featureProfile}
                onChange={(e) => setFeatureProfile(e.target.value as TemporalFeatureProfile)}
                className="w-full rounded-lg border border-white/12 bg-black/50 px-2 py-1 text-[11px] text-white outline-none"
              >
                <option value="hand-v1" className="bg-[#0B0F19]">hand-v1 (76D · 3D hand + curls + pinch)</option>
                <option value="pose-v1" className="bg-[#0B0F19]">pose-v1 (42D · upper-body joints)</option>
                <option value="hand+pose-v1" className="bg-[#0B0F19]">hand+pose-v1 (118D · combined)</option>
                <option value="face-bs-v1" className="bg-[#0B0F19]">face-bs-v1 (58D · 52 blendshapes + Euler)</option>
              </select>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={modelName}
                  onChange={(e) => setModelName(e.target.value)}
                  placeholder="Model name"
                  className="min-w-0 flex-1 rounded-lg border border-white/12 bg-black/50 px-2 py-1 text-[11px] text-white outline-none"
                />
                <input
                  type="number"
                  min={5}
                  max={120}
                  value={epochs}
                  onChange={(e) => setEpochs(Math.max(5, Math.min(120, Number(e.target.value) || 25)))}
                  className="w-16 rounded-lg border border-white/12 bg-black/50 px-2 py-1 font-mono text-[11px] text-white outline-none"
                  title="Training epochs"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-[11px]">
            <div className="font-semibold text-white/75">3. Train Locally (~15s)</div>
            <div className="mt-2 flex items-center gap-2">
              {activeJob?.status === "running" ? (
                <button
                  type="button"
                  onClick={() => void handleCancel()}
                  disabled={busyAction === "cancel"}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 font-semibold text-rose-100 hover:bg-rose-500/25"
                >
                  <Square size={11} />
                  Cancel ({Math.round(activeJob.progress * 100)}%)
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="start-temporal-train-btn"
                  disabled={!split || busyAction === "train"}
                  onClick={() => void handleStartTemporalTrain()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-400 px-3 py-1.5 font-semibold text-[#05080D] transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {busyAction === "train" ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                  Train Temporal Model
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* GEAR 2 · FEW-SHOT CLASSIFIER FROM EXEMPLAR PACK */}
      {gear === "gear2-fewshot" && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-[11px]">
          <div className="max-w-xl space-y-1">
            <div className="inline-flex items-center gap-1.5 font-semibold text-orange-200">
              <Sparkles size={12} /> Portable Few-Shot Classifier (from Project Exemplar Pack)
            </div>
            <p className="text-white/60">
              Teach ≥2 custom props or states via <span className="text-white">Sandbox → Teach Object</span>, then bake a
              &lt;250 KB self-contained ONNX crop classifier runnable directly in standalone web apps.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              placeholder="Classifier name"
              className="w-44 rounded-lg border border-white/12 bg-black/50 px-2.5 py-1.5 text-[11px] text-white outline-none"
            />
            <button
              type="button"
              disabled={busyAction === "fewshot" || activeJob?.status === "running"}
              onClick={() => void handleStartFewShotTrain()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-orange-400 px-3 py-1.5 font-semibold text-[#05080D] hover:bg-orange-300 disabled:opacity-45"
            >
              {busyAction === "fewshot" ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
              Train Few-Shot ONNX
            </button>
          </div>
        </div>
      )}

      {/* GEAR 3 · OBJECT / MASK DETECTOR + COCO/YOLO INTEROP */}
      {gear === "gear3-detector" && (
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {/* Step 1: Keyframes & Lock Status */}
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white/75">1. Keyframe Boxes &amp; Gold Locks</span>
                <span className="font-mono text-[10px] text-white/50">
                  {boxesSummary ? `${boxesSummary.totalBoxes} boxes · ${boxesSummary.lockedClipCount} locked` : "—"}
                </span>
              </div>
              <div className="mt-2 max-h-32 space-y-1 overflow-y-auto">
                {(boxesSummary?.clips ?? []).map((c) => (
                  <div
                    key={c.clipId}
                    className="flex items-center justify-between gap-1.5 rounded-lg border border-white/[0.06] bg-black/30 px-2 py-1 text-[10.5px]"
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-mono text-white/85">{c.clipId}</span>
                      <span className="ml-1.5 text-[9.5px] text-white/45">
                        {c.frameCount}f · {c.boxCount}b {c.locked ? "🔒" : c.tampered ? "⚠️" : ""}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {c.frameCount === 0 && (
                        <button
                          type="button"
                          disabled={busyAction === `assist:${c.clipId}`}
                          onClick={() => void handleAssistKeyframes(c.clipId)}
                          className="rounded border border-sky-400/35 bg-sky-500/12 px-1.5 py-0.5 text-[9.5px] text-sky-100 hover:bg-sky-500/22"
                        >
                          Assist
                        </button>
                      )}
                      <a
                        href={`${base}/api/datasets/${encodeURIComponent(c.clipId)}/label-boxes`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 rounded border border-white/15 bg-white/[0.05] px-1.5 py-0.5 text-[9.5px] text-white/80 hover:bg-white/12"
                      >
                        Label <ExternalLink size={9} />
                      </a>
                    </div>
                  </div>
                ))}
                {(boxesSummary?.clips ?? []).length === 0 && (
                  <div className="text-white/45">Record study clips first, then extract &amp; label keyframes.</div>
                )}
              </div>
            </div>

            {/* Step 2: Engine & Split */}
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-[11px]">
              <div className="font-semibold text-white/75">2. Local Detector Engine (ORT CoreML / WebGPU)</div>
              <div className="mt-1.5 space-y-1.5">
                <select
                  aria-label="Detector engine"
                  value={detectorEngine}
                  onChange={(e) => setDetectorEngine(e.target.value)}
                  className="w-full rounded-lg border border-white/12 bg-black/50 px-2 py-1 text-[11px] text-white outline-none"
                >
                  {(engines.length > 0
                    ? engines
                    : [{ id: "yolo26n", label: "YOLO26n (Local MPS · NMS-free ONNX)", available: true }]
                  ).map((eng) => (
                    <option key={eng.id} value={eng.id} disabled={!eng.available} className="bg-[#0B0F19]">
                      {eng.label}
                      {!eng.available ? " (not installed)" : ""}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={modelName}
                    onChange={(e) => setModelName(e.target.value)}
                    placeholder="Detector name"
                    className="min-w-0 flex-1 rounded-lg border border-white/12 bg-black/50 px-2 py-1 text-[11px] text-white outline-none"
                  />
                  <input
                    type="number"
                    min={2}
                    max={100}
                    value={detectorEpochs}
                    onChange={(e) => setDetectorEpochs(Math.max(2, Math.min(100, Number(e.target.value) || 15)))}
                    className="w-16 rounded-lg border border-white/12 bg-black/50 px-2 py-1 font-mono text-[11px] text-white outline-none"
                    title="Detector epochs"
                  />
                </div>
                {boxesSummary?.split && (
                  <div className="font-mono text-[10px] text-white/55">
                    Train: {boxesSummary.split.trainClipIds.length} clip(s) · Eval: {boxesSummary.split.evalClipIds.length} clip(s)
                  </div>
                )}
              </div>
            </div>

            {/* Step 3: Train OR Open COCO/YOLO Interop */}
            <div className="flex flex-col justify-between rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-[11px]">
              <div className="font-semibold text-white/75">3. Train Local MPS or Open Interop</div>
              <div className="mt-2 space-y-2">
                {activeJob?.status === "running" ? (
                  <button
                    type="button"
                    onClick={() => void handleCancel()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 font-semibold text-rose-100"
                  >
                    <Square size={11} /> Cancel ({Math.round(activeJob.progress * 100)}%)
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="start-detector-train-btn"
                    disabled={!boxesSummary?.split || busyAction === "detector"}
                    onClick={() => void handleStartDetectorTrain()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-400 px-3 py-1.5 font-semibold text-[#05080D] hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {busyAction === "detector" ? <Loader2 size={12} className="animate-spin" /> : <Box size={12} />}
                    Train Local Detector
                  </button>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction === "export:coco"}
                    onClick={() => void handleDownloadExportZip("coco")}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 text-[10px] text-white/80 hover:bg-white/10 disabled:opacity-50"
                  >
                    <Download size={10} /> COCO Zip
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === "export:yolo"}
                    onClick={() => void handleDownloadExportZip("yolo")}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2 py-1 text-[10px] text-white/80 hover:bg-white/10 disabled:opacity-50"
                  >
                    <Download size={10} /> YOLO Zip
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportOpen((v) => !v)}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-sky-400/35 bg-sky-500/12 px-2 py-1 text-[10px] text-sky-100 hover:bg-sky-500/22"
                  >
                    <Upload size={10} /> Import ONNX
                  </button>
                </div>
              </div>
            </div>
          </div>

          {importOpen && (
            <form
              onSubmit={handleImportOnnx}
              className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-400/30 bg-sky-500/[0.06] p-3 text-[11px]"
            >
              <input
                type="file"
                accept=".onnx"
                onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
                className="text-[10.5px] text-white/75"
              />
              <input
                type="text"
                value={importName}
                onChange={(e) => setImportName(e.target.value)}
                placeholder="Model name"
                className="w-36 rounded-lg border border-white/15 bg-black/50 px-2 py-1 text-white outline-none"
              />
              <input
                type="text"
                value={importClasses}
                onChange={(e) => setImportClasses(e.target.value)}
                placeholder="Classes (comma-separated: mug, wand)"
                className="min-w-[200px] flex-1 rounded-lg border border-white/15 bg-black/50 px-2 py-1 text-white outline-none"
              />
              <select
                value={importFormat}
                onChange={(e) => setImportFormat(e.target.value as "auto" | "yolo-e2e" | "yolo-v8" | "rf-detr")}
                className="rounded-lg border border-white/15 bg-black/50 px-2 py-1 text-white outline-none"
              >
                <option value="auto" className="bg-[#0B0F19]">Auto format</option>
                <option value="yolo-e2e" className="bg-[#0B0F19]">YOLO26 E2E</option>
                <option value="yolo-v8" className="bg-[#0B0F19]">YOLOv8 / v11</option>
                <option value="rf-detr" className="bg-[#0B0F19]">RF-DETR</option>
              </select>
              <button
                type="submit"
                disabled={busyAction === "import"}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-400 px-3 py-1 font-semibold text-[#05080D] hover:bg-sky-300 disabled:opacity-50"
              >
                {busyAction === "import" ? <Loader2 size={11} className="animate-spin" /> : <Upload size={11} />}
                Validate &amp; Register
              </button>
            </form>
          )}
        </div>
      )}

      {/* Live Job Progress Strip (Shared across all 3 Gears) */}
      {activeJob && (
        <div className="mt-3 space-y-1 rounded-xl border border-white/[0.08] bg-black/35 px-3 py-2 font-mono text-[10px] text-white/70">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full bg-emerald-400 transition-all"
              style={{ width: `${Math.round((activeJob.progress || 0) * 100)}%` }}
            />
          </div>
          <div className="flex justify-between">
            <span>
              [{activeJob.kind}] {activeJob.status} · ep {activeJob.epoch}/{activeJob.totalEpochs}
            </span>
            <span>
              {activeJob.valF1 !== null ? `F1 ${activeJob.valF1.toFixed(2)}` : ""}
              {activeJob.loss !== null ? ` · loss ${activeJob.loss.toFixed(3)}` : ""}
              {activeJob.error ? ` · ${activeJob.error}` : ""}
            </span>
          </div>
        </div>
      )}

      {error && (
        <div className="mt-2.5 rounded-xl border border-rose-400/35 bg-rose-500/12 px-3 py-2 text-[11px] text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-500/12 px-3 py-1.5 text-[11px] text-emerald-200">
          <Check size={12} /> {notice}
        </div>
      )}

      {/* Step 4 & 5: Trained Models Scoreboard & Promote */}
      {models.length > 0 && (
        <div className="mt-3 space-y-2 border-t border-white/[0.07] pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-white/45">
              4 &amp; 5. Trained &amp; Imported Models ({models.length})
            </div>
            {models.some((m) => !m.promotable) && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[10.5px] text-amber-200/80">
                <input
                  type="checkbox"
                  checked={allowExploratoryPromote}
                  onChange={(e) => setAllowExploratoryPromote(e.target.checked)}
                  className="rounded border-amber-400/50 bg-black/50 accent-amber-400"
                />
                Allow exploratory promote (unverified gold)
              </label>
            )}
          </div>
          {models.map((m) => {
            const kb =
              typeof m.onnxSizeKb === "number"
                ? m.onnxSizeKb
                : typeof m.sizeBytes === "number"
                  ? m.sizeBytes / 1024
                  : null;
            return (
              <div
                key={m.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-black/35 px-3 py-2 text-[11px]"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 font-medium text-white">
                    <span>{m.name}</span>
                    <span className="font-mono text-[10px] text-white/45">{m.id}</span>
                    {kb !== null && (
                      <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 font-mono text-[9.5px] text-white/60">
                        {kb.toFixed(1)} KB
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-white/55">
                    {m.metrics?.map50 !== undefined
                      ? `Held-out mAP@50: ${m.metrics.map50.toFixed(3)} · ${m.metrics.msPerFrame ?? 0}ms/f`
                      : m.metrics?.evalMacroF1 !== undefined
                        ? `Held-out F1: ${m.metrics.evalMacroF1.toFixed(3)} · Acc: ${(m.metrics.evalAccuracy ?? 0).toFixed(3)}`
                        : m.metrics?.accuracy !== undefined
                          ? `Few-shot Acc: ${m.metrics.accuracy.toFixed(3)}`
                          : "Ready"}
                    {!m.promotable ? " · exploratory (needs locked eval gold)" : " · VALID gold verified"}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {onTestInSandbox && (
                    <button
                      type="button"
                      onClick={() => onTestInSandbox(m.id, m.kind)}
                      className="rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[10.5px] text-white/80 hover:bg-white/10"
                    >
                      Test in Sandbox
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyAction === `promote:${m.id}` || (!m.promotable && !allowExploratoryPromote)}
                    onClick={() => void handlePromote(m)}
                    title={
                      !m.promotable && !allowExploratoryPromote
                        ? "Lock VALID held-out gold or enable 'Allow exploratory promote'"
                        : "Copy ONNX + meta into project repo and update defaults"
                    }
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[10.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-45 ${
                      m.promotable
                        ? "bg-emerald-400 text-[#05080D] hover:bg-emerald-300"
                        : "bg-amber-400 text-[#05080D] hover:bg-amber-300"
                    }`}
                  >
                    <Rocket size={11} />
                    {m.promotable ? "Promote to Project" : "Promote (Exploratory)"}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete model ${m.name}`}
                    onClick={() => void handleDeleteModel(m.id)}
                    className="rounded-lg border border-white/10 p-1 text-white/45 hover:border-rose-400/40 hover:text-rose-300"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
