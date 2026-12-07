"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Box,
  Check,
  Cpu,
  Crosshair,
  Download,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  Rocket,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import type { TemporalFeatureProfile } from "../core/temporal-features";
import type { ExemplarPackResponse } from "./ExemplarTeachOverlay";
import { useSpatialTracker } from "./provider";

export type TrainGearTab = "gear1-temporal" | "gear2-fewshot" | "gear3-detector";

export interface TrainStudioPanelProps {
  serviceUrl: string;
  projectId: string;
  surface?: string | null;
  studyId?: string | null;
  initialGear?: TrainGearTab;
  onCreateStudy?: () => void;
  onTestInSandbox?: (modelId?: string, kind?: string, featureProfile?: string) => void;
  onOpenTeachInSandbox?: (projectId: string) => void;
}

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
    kind?: string;
    featureProfile?: string;
    sizeBytes?: number;
    promotable?: boolean;
    metrics?: {
      evalMacroF1?: number;
      evalAccuracy?: number;
      map50?: number;
      msPerFrame?: number;
      accuracy?: number;
      durationSec?: number;
    };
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
  coremlPath?: string | null;
  aneCoremlAvailable?: boolean;
  metrics?: {
    evalMacroF1?: number;
    evalAccuracy?: number;
    map50?: number;
    msPerFrame?: number;
    accuracy?: number;
    durationSec?: number;
  };
}

const TRAINING_MODES: readonly {
  id: TrainGearTab;
  title: string;
  subtitle: string;
  meta: string;
}[] = [
  {
    id: "gear1-temporal",
    title: "Custom Gesture / Action",
    subtitle: "Learn a movement or pose sequence from this study's clips",
    meta: "~15s · Browser + Hub",
  },
  {
    id: "gear2-fewshot",
    title: "Teach an Object",
    subtitle: "Snap 2+ objects live in Sandbox, then bake a tiny portable classifier",
    meta: "Instant · No box labeling",
  },
  {
    id: "gear3-detector",
    title: "Custom Object Detector",
    subtitle: "Draw boxes on clip frames to train a YOLO / CoreML ANE detector",
    meta: "Local MPS · COCO/YOLO",
  },
];

function shortClipLabel(clipId: string): string {
  const parts = clipId.split("-");
  if (parts.length >= 3) {
    return `${parts[0]} · ${parts.slice(-2).join("-")}`;
  }
  return clipId;
}

function modelKindLabel(kind: string): string {
  if (kind === "custom-temporal") return "Gesture / Action";
  if (kind === "custom-fewshot") return "Taught Object";
  if (kind === "custom-detector") return "Object Detector";
  return kind;
}

/**
 * Guided Local Custom Model Training Studio supporting all 3 training modes:
 *   - Custom Gesture / Action (Gear 1 · Temporal ONNX, ~15s, <200 KB 1D-TCN)
 *   - Teach an Object (Gear 2 · Few-Shot ONNX from project exemplar snapshots)
 *   - Custom Object Detector (Gear 3 · Local MPS YOLO/RF-DETR + CoreML ANE + COCO/YOLO interop)
 *
 * Studio-only component (fenced in `src/boundary.test.ts`).
 */
export function TrainStudioPanel({
  serviceUrl,
  projectId,
  surface = null,
  studyId = null,
  initialGear,
  onCreateStudy,
  onTestInSandbox,
  onOpenTeachInSandbox,
}: TrainStudioPanelProps) {
  const tracker = useSpatialTracker();
  const base = serviceUrl.replace(/\/+$/, "");
  const hasStudy = Boolean(surface && studyId);

  const [gear, setGear] = useState<TrainGearTab>(
    () => initialGear ?? (hasStudy ? "gear1-temporal" : "gear2-fewshot"),
  );
  const [split, setSplit] = useState<SplitPreview | null>(null);
  const [splitError, setSplitError] = useState<string | null>(null);
  const [boxesSummary, setBoxesSummary] = useState<BoxesSummaryResponse | null>(null);
  const [exemplarPack, setExemplarPack] = useState<ExemplarPackResponse | null>(null);
  const [engines, setEngines] = useState<DetectorEngineOption[]>([]);
  const [coremlExportAvailable, setCoremlExportAvailable] = useState(false);
  const [nativeAneWorkerReady, setNativeAneWorkerReady] = useState(false);
  const [modelName, setModelName] = useState(
    studyId ? `${projectId}-${studyId}` : `${projectId}-objects`,
  );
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

  const studyPath =
    surface && studyId
      ? `${encodeURIComponent(projectId)}/${encodeURIComponent(surface)}/${encodeURIComponent(studyId)}`
      : null;

  useEffect(() => {
    if (initialGear) setGear(initialGear);
  }, [initialGear]);

  const refreshData = useCallback(async () => {
    if (!tracker.serviceConnected) return;
    try {
      const [spRes, boxRes, exRes, engRes, modRes, jobsRes] = await Promise.all([
        studyPath
          ? fetch(`${base}/api/trainer/studies/${studyPath}/split-preview`, { cache: "no-store" })
          : Promise.resolve(null),
        studyPath
          ? fetch(`${base}/api/trainer/studies/${studyPath}/boxes-summary`, { cache: "no-store" })
          : Promise.resolve(null),
        fetch(`${base}/api/projects/${encodeURIComponent(projectId)}/exemplars`, { cache: "no-store" }),
        fetch(`${base}/api/trainer/engines`, { cache: "no-store" }),
        fetch(`${base}/api/trainer/models?projectId=${encodeURIComponent(projectId)}`, { cache: "no-store" }),
        fetch(`${base}/api/trainer/jobs`, { cache: "no-store" }),
      ]);
      if (spRes) {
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
      } else {
        setSplit(null);
        setSplitError(null);
      }
      if (boxRes) {
        if (boxRes.ok) {
          const bx = (await boxRes.json()) as BoxesSummaryResponse;
          setBoxesSummary(bx.ok ? bx : null);
        } else {
          setBoxesSummary(null);
        }
      } else {
        setBoxesSummary(null);
      }
      if (exRes.ok) {
        const ex = (await exRes.json()) as ExemplarPackResponse;
        setExemplarPack(ex.ok ? ex : null);
      } else {
        setExemplarPack(null);
      }
      if (engRes.ok) {
        const eg = (await engRes.json()) as {
          ok?: boolean;
          coremlExportAvailable?: boolean;
          nativeAneWorkerReady?: boolean;
          engines?: DetectorEngineOption[];
        };
        if (eg.ok) {
          setCoremlExportAvailable(Boolean(eg.coremlExportAvailable));
          setNativeAneWorkerReady(Boolean(eg.nativeAneWorkerReady));
          if (eg.engines) {
            setEngines(eg.engines);
            setDetectorEngine((cur) => {
              if (eg.engines!.some((e) => e.id === cur && e.available)) return cur;
              const firstAvail = eg.engines!.find((e) => e.available);
              return firstAvail ? firstAvail.id : cur;
            });
          }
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
    setModelName(studyId ? `${projectId}-${studyId}` : `${projectId}-objects`);
    setSplit(null);
    setSplitError(null);
    setBoxesSummary(null);
    setExemplarPack(null);
    void refreshData();
  }, [projectId, surface, studyId, refreshData]);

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
        progress:
          typeof ev.progress === "number"
            ? ev.progress
            : status === "completed"
              ? 1
              : (prev?.progress ?? 0),
        epoch: typeof ev.epoch === "number" ? ev.epoch : (prev?.epoch ?? 0),
        totalEpochs: typeof ev.totalEpochs === "number" ? ev.totalEpochs : (prev?.totalEpochs ?? 0),
        loss: ev.loss !== undefined ? ev.loss : (prev?.loss ?? null),
        valF1: ev.valF1 !== undefined ? ev.valF1 : (prev?.valF1 ?? null),
        valAcc: ev.valAcc !== undefined ? ev.valAcc : (prev?.valAcc ?? null),
        error: ev.error ?? (status === "running" ? null : (prev?.error ?? null)),
        result: (ev.result as TrainerJobSummary["result"]) ?? prev?.result ?? null,
      };
    });
    if (
      ev.type === "trainer.completed" ||
      ev.type === "trainer.failed" ||
      ev.type === "trainer.cancelled"
    ) {
      void refreshData();
    }
  }, [tracker.latestTrainerEvent, refreshData]);

  // Calm safety-net fallback poll ONLY while a job is running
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

  const exemplarItems = useMemo(() => exemplarPack?.items ?? [], [exemplarPack]);
  const uniqueExemplarClasses = useMemo(
    () => Array.from(new Set(exemplarItems.map((it) => it.label))),
    [exemplarItems],
  );
  const fewShotReady = uniqueExemplarClasses.length >= 2;

  const readinessBadge = useMemo(() => {
    if (gear === "gear2-fewshot") {
      return fewShotReady
        ? { ready: true, label: `${uniqueExemplarClasses.length} Objects Ready` }
        : {
            ready: false,
            label:
              uniqueExemplarClasses.length === 0
                ? "Teach 2+ Objects First"
                : "Teach 1 More Object",
          };
    }
    if (gear === "gear3-detector") {
      if (boxesSummary?.split?.promotable) {
        return { ready: true, label: "Gold Boxes Locked" };
      }
      if ((boxesSummary?.totalBoxes ?? 0) > 0) {
        return { ready: false, label: "Lock Gold to Promote" };
      }
      return { ready: false, label: "Needs Box Labels" };
    }
    if (split?.promotable) {
      return { ready: true, label: "Gold Split Ready" };
    }
    if (split) {
      return { ready: false, label: "Exploratory Split" };
    }
    return { ready: false, label: "Record Clips First" };
  }, [gear, fewShotReady, uniqueExemplarClasses.length, boxesSummary, split]);

  const handleStartTemporalTrain = async () => {
    if (!surface || !studyId) return;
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
    if (!surface || !studyId) return;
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
        setError(body.error ?? `Keyframe extraction failed (${res.status})`);
      } else {
        setNotice(`Extracted ${body.frameCount ?? 0} diverse keyframes — click Draw Boxes to label.`);
        void refreshData();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Keyframe extraction failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadExportZip = async (fmt: "coco" | "yolo") => {
    if (!studyPath) return;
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
        setNotice(`Imported ${body.modelId} and synced to Hub worker.`);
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
        "This model was trained without a locked held-out gold clip. Check 'Allow exploratory promote' below to ship it anyway.",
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
        setNotice(`Promoted to ${body.publicUrl ?? "project"} — ready in your app!`);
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

  const completedModel =
    activeJob?.status === "completed" && activeJob.result?.modelId
      ? (models.find((m) => m.id === activeJob.result?.modelId) ?? null)
      : null;

  const aneChipText =
    coremlExportAvailable && nativeAneWorkerReady
      ? "CoreML ANE + ONNX Ready"
      : nativeAneWorkerReady
        ? "ORT CoreML / WebGPU ONNX"
        : "ONNX + WebGPU";

  return (
    <section
      data-testid="train-studio-panel"
      className="rounded-[6px] border border-[#333333] bg-[#242424] p-4 text-[#e8e8e8]"
    >
      {/* Header + Honest Per-Mode Readiness Pill */}
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#2c2c2c] pb-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold tracking-tight text-[#e8e8e8]">
            <Cpu size={14} className="text-[#ff7a2c]" />
            Train a Custom Model
          </div>
          <p className="mt-0.5 text-[11.5px] text-[#888888]">
            Pick what you want the camera to recognize — trains locally on Apple Silicon and exports portable ONNX for both Hub and web deploys.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {gear === "gear3-detector" && (
            <span
              data-testid="train-ane-chip"
              title={
                coremlExportAvailable && nativeAneWorkerReady
                  ? "Trained box detectors export both portable ONNX and native Apple Neural Engine .mlpackage"
                  : "Trained detectors run on ORT CoreML & WebGPU ONNX. Install `coremltools` in .venv-tracker to also export native Swift ANE .mlpackage."
              }
              className={`inline-flex shrink-0 items-center gap-1 rounded-[4px] border px-2 py-0.5 font-mono text-[10px] ${
                coremlExportAvailable && nativeAneWorkerReady
                  ? "border-[#32b877]/40 bg-[#32b877]/12 text-[#7ce2ad]"
                  : "border-[#333333] bg-[#202020] text-[#aaaaaa]"
              }`}
            >
              <Cpu size={10} />
              {aneChipText}
            </span>
          )}
          <span
            data-testid="train-readiness-badge"
            className={`inline-flex shrink-0 items-center gap-1 rounded-[4px] border px-2 py-0.5 font-mono text-[10px] ${
              readinessBadge.ready
                ? "border-[#32b877]/40 bg-[#32b877]/12 text-[#7ce2ad]"
                : "border-amber-400/35 bg-amber-500/10 text-amber-200"
            }`}
          >
            {readinessBadge.ready ? <ShieldCheck size={11} /> : <AlertTriangle size={11} />}
            {readinessBadge.label}
          </span>
        </div>
      </div>

      {/* Intent-First 3-Card Mode Picker */}
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        {TRAINING_MODES.map((tab) => {
          const active = gear === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`train-tab-${tab.id}`}
              onClick={() => {
                setGear(tab.id);
                setError(null);
              }}
              className={`flex flex-col justify-between rounded-[6px] border px-3 py-2.5 text-left transition ${
                active
                  ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                  : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:border-[#555555] hover:text-[#e8e8e8]"
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[#e8e8e8]">{tab.title}</span>
                  <span
                    className={`font-mono text-[9.5px] ${
                      active ? "text-[#ff7a2c]" : "text-[#777777]"
                    }`}
                  >
                    {tab.meta}
                  </span>
                </div>
                <p className="mt-1 text-[11px] leading-snug text-[#888888]">{tab.subtitle}</p>
              </div>
            </button>
          );
        })}
      </div>

      {/* MODE 1 · CUSTOM GESTURE / ACTION (TEMPORAL 1D-TCN) */}
      {gear === "gear1-temporal" && (
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-[6px] border border-[#2c2c2c] bg-[#202020] p-3 text-[11px]">
            <div className="text-[11px] font-semibold text-[#dddddd]">1. Study Footage Split</div>
            <p className="mt-0.5 text-[10.5px] text-[#777777]">
              Clips never overlap between training and grading.
            </p>
            {split ? (
              <div className="mt-2 space-y-1 font-mono text-[10.5px] text-[#bbbbbb]">
                <div className="flex items-center justify-between">
                  <span className="text-[#888888]">Learn from</span>
                  <span>{split.trainClipIds.length} clip{split.trainClipIds.length === 1 ? "" : "s"}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#888888]">Held-out test</span>
                  <span>{split.evalClipIds.length} clip{split.evalClipIds.length === 1 ? "" : "s"}</span>
                </div>
                {split.promotableBlockers.length > 0 && (
                  <div className="mt-1.5 rounded-[4px] border border-amber-400/25 bg-amber-500/10 px-2 py-1 font-sans text-[10px] text-amber-200/90">
                    {split.promotableBlockers[0]}
                  </div>
                )}
              </div>
            ) : !hasStudy ? (
              <div className="mt-2 space-y-2 rounded-[4px] border border-[#2c2c2c] bg-[#1a1a1a] px-2.5 py-2 text-[10.5px] text-[#888888]">
                <p>Select a study on the left — or create one and record clips of your gesture.</p>
                {onCreateStudy && (
                  <button
                    type="button"
                    onClick={onCreateStudy}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#242424] px-2 py-1 text-[10px] font-medium text-[#e8e8e8] hover:border-[#ff7a2c]"
                  >
                    <Plus size={10} /> Create Study
                  </button>
                )}
              </div>
            ) : (
              <div className="mt-2 rounded-[4px] border border-[#2c2c2c] bg-[#1a1a1a] px-2.5 py-2 text-[10.5px] text-[#888888]">
                {splitError ?? "Record at least 1 clip in this study above, then come back here to train."}
              </div>
            )}
          </div>

          <div className="rounded-[6px] border border-[#2c2c2c] bg-[#202020] p-3 text-[11px]">
            <div className="text-[11px] font-semibold text-[#dddddd]">2. Signals &amp; Name</div>
            <div className="mt-2 space-y-2">
              <label className="block">
                <span className="mb-1 block text-[10px] font-medium text-[#888888]">What to track</span>
                <select
                  aria-label="Feature profile"
                  value={featureProfile}
                  onChange={(e) => setFeatureProfile(e.target.value as TemporalFeatureProfile)}
                  className="w-full rounded-[4px] border border-[#333333] bg-[#171717] px-2 py-1.5 text-[11px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                >
                  <option value="hand-v1" className="bg-[#242424]">
                    Hands — 3D fingers, curl &amp; pinch (76D)
                  </option>
                  <option value="pose-v1" className="bg-[#242424]">
                    Body Pose — upper-body joints (42D)
                  </option>
                  <option value="hand+pose-v1" className="bg-[#242424]">
                    Hands + Body combined (118D)
                  </option>
                  <option value="face-bs-v1" className="bg-[#242424]">
                    Face — 52 expressions &amp; head pose (58D)
                  </option>
                </select>
              </label>

              <div className="grid grid-cols-[minmax(0,1fr)_82px] gap-2">
                <label className="block min-w-0">
                  <span className="mb-1 block text-[10px] font-medium text-[#888888]">Model name</span>
                  <input
                    type="text"
                    aria-label="Model name"
                    value={modelName}
                    onChange={(e) => setModelName(e.target.value)}
                    placeholder="e.g. sky-select-pinch"
                    className="w-full rounded-[4px] border border-[#333333] bg-[#171717] px-2 py-1 text-[11px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] font-medium text-[#888888]">Epochs</span>
                  <input
                    type="number"
                    aria-label="Training epochs"
                    min={5}
                    max={120}
                    value={epochs}
                    onChange={(e) => setEpochs(Math.max(5, Math.min(120, Number(e.target.value) || 25)))}
                    className="w-full rounded-[4px] border border-[#333333] bg-[#171717] px-2 py-1 font-mono text-[11px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                    title="Number of training passes over your clips (25 is a fast default)"
                  />
                </label>
              </div>
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-[6px] border border-[#2c2c2c] bg-[#202020] p-3 text-[11px]">
            <div>
              <div className="text-[11px] font-semibold text-[#dddddd]">3. Train Locally (~15s)</div>
              <p className="mt-1 text-[10.5px] leading-relaxed text-[#777777]">
                Trains a tiny (&lt;200 KB) ONNX gesture model you can test live in Sandbox immediately.
              </p>
            </div>
            <div className="mt-3 flex items-center gap-2">
              {activeJob?.status === "running" ? (
                <button
                  type="button"
                  onClick={() => void handleCancel()}
                  disabled={busyAction === "cancel"}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-[4px] border border-rose-400/40 bg-rose-500/15 px-3 py-2 font-semibold text-rose-100 hover:bg-rose-500/25"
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
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-[4px] bg-[#ff7a2c] px-3 py-2 font-semibold text-[#1d1d1d] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {busyAction === "train" ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                  Train Gesture Model
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODE 2 · TEACH AN OBJECT (INSTANT EXEMPLARS + PORTABLE FEW-SHOT ONNX) */}
      {gear === "gear2-fewshot" && (
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          {/* Step 1: Taught Objects Pack Preview */}
          <div className="rounded-[6px] border border-[#2c2c2c] bg-[#202020] p-3 text-[11px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 font-semibold text-[#e8e8e8]">
                <Sparkles size={12} className="text-[#ff7a2c]" />
                1. Taught Objects for <span className="font-mono text-[#ff7a2c]">{projectId}</span>
              </div>
              <span className="font-mono text-[10px] text-[#888888]">
                {uniqueExemplarClasses.length} class{uniqueExemplarClasses.length === 1 ? "" : "es"} · {exemplarItems.length} snapshot{exemplarItems.length === 1 ? "" : "s"}
              </span>
            </div>

            {exemplarItems.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {exemplarItems.slice(0, 8).map((it) => (
                  <div
                    key={it.id}
                    className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#242424] py-1 pr-2 pl-1"
                  >
                    <img
                      src={`${base}${it.imageUrl}`}
                      alt={it.label}
                      style={{
                        objectPosition: `${Math.round((it.bboxNorm.x + it.bboxNorm.w / 2) * 100)}% ${Math.round((it.bboxNorm.y + it.bboxNorm.h / 2) * 100)}%`,
                      }}
                      className="h-6 w-6 rounded-[3px] border border-[#333333] object-cover"
                    />
                    <span className="text-[10.5px] font-medium text-[#e8e8e8]">{it.label}</span>
                  </div>
                ))}
                {exemplarItems.length > 8 && (
                  <span className="self-center font-mono text-[10px] text-[#888888]">
                    +{exemplarItems.length - 8} more
                  </span>
                )}
              </div>
            ) : (
              <p className="mt-2 text-[11px] leading-relaxed text-[#888888]">
                No objects taught yet. Hold any real prop up to the camera in Sandbox, drag a box around it, and give it a name — works live right away, or bake a standalone web classifier once you have 2+ objects.
              </p>
            )}

            {onOpenTeachInSandbox && (
              <div className="mt-2.5">
                <button
                  type="button"
                  data-testid="open-sandbox-teach-btn"
                  onClick={() => onOpenTeachInSandbox(projectId)}
                  className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#242424] px-2.5 py-1.5 text-[11px] font-medium text-[#e8e8e8] transition hover:border-[#ff7a2c] hover:bg-[#23201e]"
                >
                  <Crosshair size={11} className="text-[#ff7a2c]" />
                  {exemplarItems.length > 0 ? "Add More Objects in Sandbox" : "Open Sandbox to Teach Objects"}
                  <ArrowRight size={11} className="text-[#888888]" />
                </button>
              </div>
            )}
          </div>

          {/* Step 2: Bake Portable ONNX Classifier */}
          <div className="flex flex-col justify-between rounded-[6px] border border-[#2c2c2c] bg-[#202020] p-3 text-[11px]">
            <div>
              <div className="font-semibold text-[#dddddd]">2. Bake Portable Web Classifier</div>
              <p className="mt-1 text-[10.5px] text-[#777777]">
                Exports a &lt;250 KB self-contained ONNX model that runs in any browser without needing the local Mac Hub.
              </p>
              <label className="mt-2.5 block">
                <span className="mb-1 block text-[10px] font-medium text-[#888888]">Classifier name</span>
                <input
                  type="text"
                  aria-label="Classifier name"
                  value={modelName}
                  onChange={(e) => setModelName(e.target.value)}
                  placeholder="e.g. desk-props"
                  className="w-full rounded-[4px] border border-[#333333] bg-[#171717] px-2.5 py-1.5 text-[11px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                />
              </label>
            </div>
            <div className="mt-3">
              <button
                type="button"
                data-testid="start-fewshot-train-btn"
                disabled={!fewShotReady || busyAction === "fewshot" || activeJob?.status === "running"}
                onClick={() => void handleStartFewShotTrain()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-[4px] bg-[#ff7a2c] px-3 py-2 font-semibold text-[#1d1d1d] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busyAction === "fewshot" ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                {fewShotReady
                  ? `Train Classifier (${uniqueExemplarClasses.length} objects)`
                  : "Teach ≥2 Objects First"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODE 3 · CUSTOM OBJECT / MASK DETECTOR + COCO/YOLO INTEROP */}
      {gear === "gear3-detector" && (
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {/* Step 1: Keyframes & Lock Status */}
            <div className="rounded-[6px] border border-[#2c2c2c] bg-[#202020] p-3 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#dddddd]">1. Extract &amp; Draw Boxes</span>
                <span className="font-mono text-[10px] text-[#888888]">
                  {boxesSummary ? `${boxesSummary.totalBoxes} boxes · ${boxesSummary.lockedClipCount} locked` : "—"}
                </span>
              </div>
              <p className="mt-0.5 text-[10px] text-[#777777]">
                Extract frames from a clip, draw boxes around your objects, then lock gold.
              </p>
              <div className="mt-2 max-h-36 space-y-1.5 overflow-y-auto">
                {(boxesSummary?.clips ?? []).map((c) => (
                  <div
                    key={c.clipId}
                    className="flex items-center justify-between gap-1.5 rounded-[4px] border border-[#2c2c2c] bg-[#191919] px-2 py-1.5 text-[10.5px]"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[10.5px] text-[#e8e8e8]" title={c.clipId}>
                        {shortClipLabel(c.clipId)}
                      </div>
                      <div className="mt-0.5 text-[9.5px] text-[#888888]">
                        {c.frameCount === 0
                          ? "No frames extracted yet"
                          : `${c.frameCount} frames · ${c.boxCount} box${c.boxCount === 1 ? "" : "es"}${c.locked ? " · Locked ✓" : c.tampered ? " · Re-lock needed" : ""}`}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {c.frameCount === 0 && (
                        <button
                          type="button"
                          disabled={busyAction === `assist:${c.clipId}`}
                          onClick={() => void handleAssistKeyframes(c.clipId)}
                          title="Sample up to 30 diverse frames from this recording"
                          className="rounded-[4px] border border-[#ff7a2c]/45 bg-[#23201e] px-2 py-0.5 text-[10px] font-medium text-[#ff7a2c] hover:bg-[#ff7a2c]/15 disabled:opacity-50"
                        >
                          {busyAction === `assist:${c.clipId}` ? "Extracting…" : "Extract"}
                        </button>
                      )}
                      <a
                        href={`${base}/api/datasets/${encodeURIComponent(c.clipId)}/label-boxes`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 rounded-[4px] border border-[#333333] bg-[#242424] px-2 py-0.5 text-[10px] text-[#dddddd] hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
                      >
                        Draw Boxes <ExternalLink size={9} />
                      </a>
                    </div>
                  </div>
                ))}
                {(boxesSummary?.clips ?? []).length === 0 && (
                  <div className="space-y-2 rounded-[4px] border border-[#2c2c2c] bg-[#1a1a1a] px-2.5 py-2 text-[10.5px] text-[#888888]">
                    <p>
                      {hasStudy
                        ? "Record study clips above first, then extract frames and draw boxes here."
                        : "Select or create a study to label clip frames — or import an external .onnx on the right."}
                    </p>
                    {!hasStudy && onCreateStudy && (
                      <button
                        type="button"
                        onClick={onCreateStudy}
                        className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#242424] px-2 py-1 text-[10px] font-medium text-[#e8e8e8] hover:border-[#ff7a2c]"
                      >
                        <Plus size={10} /> Create Study
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Step 2: Engine & Split */}
            <div className="rounded-[6px] border border-[#2c2c2c] bg-[#202020] p-3 text-[11px]">
              <div className="font-semibold text-[#dddddd]">2. Architecture &amp; Name</div>
              <div className="mt-2 space-y-2">
                <label className="block">
                  <span className="mb-1 block text-[10px] font-medium text-[#888888]">
                    Detector engine
                  </span>
                  <select
                    aria-label="Detector engine"
                    value={detectorEngine}
                    onChange={(e) => setDetectorEngine(e.target.value)}
                    className="w-full rounded-[4px] border border-[#333333] bg-[#171717] px-2 py-1.5 text-[11px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                  >
                    {(engines.length > 0
                      ? engines
                      : [{ id: "yolo26n", label: "YOLO26n (Local MPS · Fast NMS-free ONNX)", available: true }]
                    ).map((eng) => (
                      <option key={eng.id} value={eng.id} disabled={!eng.available} className="bg-[#242424]">
                        {eng.label}
                        {!eng.available ? " (not installed)" : ""}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="grid grid-cols-[minmax(0,1fr)_82px] gap-2">
                  <label className="block min-w-0">
                    <span className="mb-1 block text-[10px] font-medium text-[#888888]">Detector name</span>
                    <input
                      type="text"
                      aria-label="Detector name"
                      value={modelName}
                      onChange={(e) => setModelName(e.target.value)}
                      placeholder="e.g. desk-props-det"
                      className="w-full rounded-[4px] border border-[#333333] bg-[#171717] px-2 py-1 text-[11px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[10px] font-medium text-[#888888]">Epochs</span>
                    <input
                      type="number"
                      aria-label="Detector epochs"
                      min={2}
                      max={100}
                      value={detectorEpochs}
                      onChange={(e) =>
                        setDetectorEpochs(Math.max(2, Math.min(100, Number(e.target.value) || 15)))
                      }
                      className="w-full rounded-[4px] border border-[#333333] bg-[#171717] px-2 py-1 font-mono text-[11px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                      title="Training passes over your labeled keyframes (15 is a good quick run)"
                    />
                  </label>
                </div>

                {boxesSummary?.split && (
                  <div className="font-mono text-[10px] text-[#888888]">
                    Train: {boxesSummary.split.trainClipIds.length} clip(s) · Held-out eval: {boxesSummary.split.evalClipIds.length} clip(s)
                  </div>
                )}
              </div>
            </div>

            {/* Step 3: Train OR Open COCO/YOLO Interop */}
            <div className="flex flex-col justify-between rounded-[6px] border border-[#2c2c2c] bg-[#202020] p-3 text-[11px]">
              <div>
                <div className="font-semibold text-[#dddddd]">3. Train or Import / Export</div>
                <p className="mt-1 text-[10.5px] text-[#777777]">
                  Train locally on Apple Silicon, or export boxes to Roboflow/Colab and import any custom `.onnx`.
                </p>
              </div>
              <div className="mt-3 space-y-2">
                {activeJob?.status === "running" ? (
                  <button
                    type="button"
                    onClick={() => void handleCancel()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-[4px] border border-rose-400/40 bg-rose-500/15 px-3 py-2 font-semibold text-rose-100"
                  >
                    <Square size={11} /> Cancel ({Math.round(activeJob.progress * 100)}%)
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="start-detector-train-btn"
                    disabled={!boxesSummary?.split || busyAction === "detector"}
                    onClick={() => void handleStartDetectorTrain()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-[4px] bg-[#ff7a2c] px-3 py-2 font-semibold text-[#1d1d1d] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {busyAction === "detector" ? <Loader2 size={12} className="animate-spin" /> : <Box size={12} />}
                    {boxesSummary?.split ? "Train Object Detector" : "Draw Boxes First"}
                  </button>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction === "export:coco" || (boxesSummary?.totalBoxes ?? 0) === 0}
                    onClick={() => void handleDownloadExportZip("coco")}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-[4px] border border-[#333333] bg-[#242424] px-2 py-1 text-[10px] text-[#bbbbbb] hover:border-[#555555] hover:text-[#e8e8e8] disabled:opacity-40"
                  >
                    <Download size={10} /> COCO Zip
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === "export:yolo" || (boxesSummary?.totalBoxes ?? 0) === 0}
                    onClick={() => void handleDownloadExportZip("yolo")}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-[4px] border border-[#333333] bg-[#242424] px-2 py-1 text-[10px] text-[#bbbbbb] hover:border-[#555555] hover:text-[#e8e8e8] disabled:opacity-40"
                  >
                    <Download size={10} /> YOLO Zip
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportOpen((v) => !v)}
                    className={`inline-flex flex-1 items-center justify-center gap-1 rounded-[4px] border px-2 py-1 text-[10px] transition ${
                      importOpen
                        ? "border-[#ff7a2c] bg-[#23201e] text-[#ff7a2c]"
                        : "border-[#333333] bg-[#242424] text-[#dddddd] hover:border-[#ff7a2c]"
                    }`}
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
              className="flex flex-wrap items-end gap-2 rounded-[6px] border border-[#ff7a2c]/35 bg-[#202020] p-3 text-[11px]"
            >
              <label className="block">
                <span className="mb-1 block text-[10px] text-[#888888]">ONNX file</span>
                <input
                  type="file"
                  accept=".onnx"
                  onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
                  className="text-[10.5px] text-[#bbbbbb]"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] text-[#888888]">Model name</span>
                <input
                  type="text"
                  value={importName}
                  onChange={(e) => setImportName(e.target.value)}
                  placeholder="my-detector"
                  className="w-36 rounded-[4px] border border-[#333333] bg-[#171717] px-2 py-1 text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                />
              </label>
              <label className="min-w-[200px] flex-1">
                <span className="mb-1 block text-[10px] text-[#888888]">Class names (comma-separated)</span>
                <input
                  type="text"
                  value={importClasses}
                  onChange={(e) => setImportClasses(e.target.value)}
                  placeholder="mug, wand, controller"
                  className="w-full rounded-[4px] border border-[#333333] bg-[#171717] px-2 py-1 text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] text-[#888888]">Format</span>
                <select
                  value={importFormat}
                  onChange={(e) =>
                    setImportFormat(e.target.value as "auto" | "yolo-e2e" | "yolo-v8" | "rf-detr")
                  }
                  className="rounded-[4px] border border-[#333333] bg-[#171717] px-2 py-1 text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
                >
                  <option value="auto" className="bg-[#242424]">Auto-detect</option>
                  <option value="yolo-e2e" className="bg-[#242424]">YOLO26 E2E</option>
                  <option value="yolo-v8" className="bg-[#242424]">YOLOv8 / v11</option>
                  <option value="rf-detr" className="bg-[#242424]">RF-DETR</option>
                </select>
              </label>
              <button
                type="submit"
                disabled={busyAction === "import"}
                className="inline-flex h-[28px] items-center gap-1 rounded-[4px] bg-[#ff7a2c] px-3 font-semibold text-[#1d1d1d] hover:opacity-90 disabled:opacity-50"
              >
                {busyAction === "import" ? <Loader2 size={11} className="animate-spin" /> : <Upload size={11} />}
                Validate &amp; Register
              </button>
            </form>
          )}
        </div>
      )}

      {/* Live Job Progress & Completion Strip (Shared across all 3 modes) */}
      {activeJob && (
        <div
          data-testid="train-job-strip"
          className={`relative mt-3 overflow-hidden rounded-[6px] border px-3 py-2 font-mono text-[10px] ${
            activeJob.status === "completed"
              ? "border-[#32b877]/45 bg-[#1f2622] text-[#e8e8e8]"
              : activeJob.status === "failed"
                ? "border-rose-400/45 bg-[#261e20] text-rose-200"
                : "border-[#ff7a2c]/45 bg-[#23201e] text-[#cccccc]"
          }`}
        >
          {activeJob.status === "running" && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-[#ff7a2c]/15"
            >
              <div className="st-shimmer-rail h-full w-1/2 animate-pulse rounded-full bg-gradient-to-r from-transparent via-[#ff7a2c] to-transparent" />
            </div>
          )}
          {activeJob.status === "completed" ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                <Check size={12} className="shrink-0 text-[#32b877]" />
                Training complete
                {activeJob.result?.modelId ? ` · ${activeJob.result.modelId}` : ""}
                {activeJob.result?.metrics?.map50 !== undefined
                  ? ` · mAP@50 ${(activeJob.result.metrics.map50 * 100).toFixed(1)}%`
                  : activeJob.result?.metrics?.evalMacroF1 !== undefined
                    ? ` · F1 ${(activeJob.result.metrics.evalMacroF1 * 100).toFixed(0)}%`
                    : ""}
              </span>
              {onTestInSandbox && activeJob.result?.modelId && (
                <button
                  type="button"
                  data-testid="train-complete-test-sandbox-btn"
                  onClick={() =>
                    onTestInSandbox(
                      activeJob.result?.modelId,
                      completedModel?.kind ?? activeJob.result?.kind ?? activeJob.kind,
                      completedModel?.featureProfile ?? activeJob.result?.featureProfile,
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-[4px] bg-[#ff7a2c] px-2.5 py-1 font-sans text-[10.5px] font-semibold text-[#1d1d1d] hover:opacity-90"
                >
                  Test Live in Sandbox <ArrowRight size={11} />
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#2c2c2c]">
                <div
                  className="h-full bg-[#ff7a2c] transition-all"
                  style={{ width: `${Math.round((activeJob.progress || 0) * 100)}%` }}
                />
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <span>
                  {activeJob.kind} · {activeJob.status} · epoch {activeJob.epoch}/{activeJob.totalEpochs}
                </span>
                <span>
                  {activeJob.valF1 !== null ? `F1 ${(activeJob.valF1 * 100).toFixed(0)}%` : ""}
                  {activeJob.loss !== null ? ` · loss ${activeJob.loss.toFixed(3)}` : ""}
                  {activeJob.error ? ` · ${activeJob.error}` : ""}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="mt-2.5 rounded-[6px] border border-rose-400/35 bg-rose-500/12 px-3 py-2 text-[11px] text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-[6px] border border-[#32b877]/35 bg-[#32b877]/12 px-3 py-1.5 text-[11px] text-[#7ce2ad]">
          <Check size={12} /> {notice}
        </div>
      )}

      {/* Trained & Imported Models Scoreboard (Test in Sandbox & Promote) */}
      {models.length > 0 && (
        <div className="mt-4 space-y-2 border-t border-[#2c2c2c] pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-mono text-[10.5px] font-semibold uppercase tracking-wide text-[#888888]">
              Your Trained Models ({models.length})
            </div>
            {models.some((m) => !m.promotable) && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[10.5px] text-amber-200/85">
                <input
                  type="checkbox"
                  checked={allowExploratoryPromote}
                  onChange={(e) => setAllowExploratoryPromote(e.target.checked)}
                  className="rounded border-amber-400/50 bg-[#171717] accent-[#ff7a2c]"
                />
                Allow promoting unverified exploratory models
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
                className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[#333333] bg-[#202020] px-3 py-2 text-[11px]"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 font-medium text-[#e8e8e8]">
                    <span>{m.name}</span>
                    <span className="rounded-[3px] border border-[#333333] bg-[#272727] px-1.5 py-0.25 text-[9.5px] text-[#aaaaaa]">
                      {modelKindLabel(m.kind)}
                    </span>
                    <span className="rounded-[3px] border border-[#333333] bg-[#242424] px-1.5 py-0.25 font-mono text-[9px] text-[#888888]">
                      {m.aneCoremlAvailable || m.coremlPath ? "ANE + ONNX" : "ONNX + WebGPU"}
                    </span>
                    {kb !== null && (
                      <span className="font-mono text-[9.5px] text-[#777777]">
                        {kb.toFixed(0)} KB
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-[#888888]">
                    {m.metrics?.map50 !== undefined
                      ? `mAP@50 ${(m.metrics.map50 * 100).toFixed(1)}% · ${m.metrics.msPerFrame ?? 0}ms/f`
                      : m.metrics?.evalMacroF1 !== undefined
                        ? `Held-out F1 ${(m.metrics.evalMacroF1 * 100).toFixed(0)}% · Acc ${((m.metrics.evalAccuracy ?? 0) * 100).toFixed(0)}%`
                        : m.metrics?.accuracy !== undefined
                          ? `Validation Acc ${(m.metrics.accuracy * 100).toFixed(0)}%`
                          : "Ready to test"}
                    {!m.promotable ? " · exploratory (needs locked gold)" : " · gold verified ✓"}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {onTestInSandbox && (
                    <button
                      type="button"
                      onClick={() => onTestInSandbox(m.id, m.kind, m.featureProfile)}
                      className="rounded-[4px] border border-[#333333] bg-[#242424] px-2.5 py-1 text-[10.5px] font-medium text-[#e8e8e8] hover:border-[#ff7a2c]"
                    >
                      Test Live in Sandbox
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyAction === `promote:${m.id}` || (!m.promotable && !allowExploratoryPromote)}
                    onClick={() => void handlePromote(m)}
                    title={
                      !m.promotable && !allowExploratoryPromote
                        ? "Lock a held-out gold clip or check 'Allow promoting unverified exploratory models'"
                        : "Bundle this ONNX model into your project repo and activate it in defaults"
                    }
                    className={`inline-flex items-center gap-1 rounded-[4px] px-2.5 py-1 text-[10.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
                      m.promotable
                        ? "bg-[#ff7a2c] text-[#1d1d1d] hover:opacity-90"
                        : "bg-amber-400 text-[#1d1d1d] hover:bg-amber-300"
                    }`}
                  >
                    <Rocket size={11} />
                    {m.promotable ? "Ship to Project" : "Ship (Exploratory)"}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete model ${m.name}`}
                    onClick={() => void handleDeleteModel(m.id)}
                    className="rounded-[4px] border border-[#333333] p-1 text-[#777777] hover:border-rose-400/40 hover:text-rose-300"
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
