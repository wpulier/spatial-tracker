"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Cpu,
  Loader2,
  Play,
  Rocket,
  ShieldCheck,
  Square,
  Trash2,
} from "lucide-react";
import type { TemporalFeatureProfile } from "../core/temporal-features";
import { useSpatialTracker } from "./provider";

export interface TrainStudioPanelProps {
  serviceUrl: string;
  projectId: string;
  surface: string;
  studyId: string;
  onTestInSandbox?: () => void;
}

interface SplitPreview {
  trainClipIds: string[];
  evalClipIds: string[];
  clipStatuses: Record<string, string>;
  promotable: boolean;
  promotableBlockers: string[];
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
    metrics?: { evalMacroF1?: number; evalAccuracy?: number; durationSec?: number };
  } | null;
}

interface CustomModelRecord {
  id: string;
  name: string;
  kind: string;
  projectId: string;
  featureProfile?: string;
  sizeBytes?: number;
  classes?: string[];
  promotable?: boolean;
  promotableBlockers?: string[];
  metrics?: { evalMacroF1?: number; evalAccuracy?: number; durationSec?: number };
}

/**
 * Calm 5-Step Local Custom Training Studio Panel:
 *   1. Gold Footage Check -> 2. Train vs Held-Out Eval Split ->
 *   3. 1-Click Local Training (~15s) -> 4. Held-Out Eval Scoreboard ->
 *   5. 1-Click Promote to Project (copies `<id>.onnx` + updates defaults safely).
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

  const [split, setSplit] = useState<SplitPreview | null>(null);
  const [splitError, setSplitError] = useState<string | null>(null);
  const [modelName, setModelName] = useState(`${projectId}-${studyId}`);
  const [featureProfile, setFeatureProfile] = useState<TemporalFeatureProfile>("hand-v1");
  const [epochs, setEpochs] = useState(25);
  const [activeJob, setActiveJob] = useState<TrainerJobSummary | null>(null);
  const [models, setModels] = useState<CustomModelRecord[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshData = useCallback(async () => {
    if (!tracker.serviceConnected) return;
    try {
      const [spRes, modRes, jobsRes] = await Promise.all([
        fetch(
          `${base}/api/trainer/studies/${encodeURIComponent(projectId)}/${encodeURIComponent(surface)}/${encodeURIComponent(studyId)}/split-preview`,
          { cache: "no-store" },
        ),
        fetch(`${base}/api/trainer/models?projectId=${encodeURIComponent(projectId)}`, {
          cache: "no-store",
        }),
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
  }, [base, projectId, surface, studyId, tracker.serviceConnected]);

  useEffect(() => {
    setModelName(`${projectId}-${studyId}`);
    void refreshData();
  }, [projectId, studyId, refreshData]);

  // Poll active job progress smoothly until terminal state
  useEffect(() => {
    if (!activeJob || activeJob.status !== "running") return;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`${base}/api/trainer/jobs/${encodeURIComponent(activeJob.jobId)}`, {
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
    }, 650);
    return () => window.clearInterval(timer);
  }, [activeJob, base, refreshData]);

  const handleStartTemporalTrain = async () => {
    setError(null);
    setNotice(null);
    setBusyAction("train");
    try {
      const res = await fetch(`${base}/api/trainer/temporal`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-SpatialTracker": "control",
        },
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

  const handlePromote = async (modelId: string, allowExploratory = false) => {
    setError(null);
    setNotice(null);
    setBusyAction(`promote:${modelId}`);
    try {
      const res = await fetch(`${base}/api/trainer/models/${encodeURIComponent(modelId)}/promote`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SpatialTracker": "control" },
        body: JSON.stringify({ projectId, allowExploratory }),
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

  return (
    <section
      data-testid="train-studio-panel"
      className="mt-4 rounded-2xl border border-white/[0.09] bg-[#0B0F19] p-4 text-white"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-white">
            <Cpu size={14} className="text-emerald-300" />
            Custom Model Training (Gear 1 · Temporal ONNX)
          </div>
          <p className="mt-0.5 text-[11px] text-white/50">
            Trains a &lt;200 KB 1D-TCN in an isolated worker from this study&apos;s clips — runs at &lt;1ms on Hub &amp; standalone web.
          </p>
        </div>
        {split && (
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] ${
              split.promotable
                ? "border-emerald-400/35 bg-emerald-500/12 text-emerald-200"
                : "border-amber-400/35 bg-amber-500/12 text-amber-200"
            }`}
          >
            {split.promotable ? <ShieldCheck size={11} /> : <AlertTriangle size={11} />}
            {split.promotable ? "Gold Held-Out Ready" : "Exploratory Split"}
          </span>
        )}
      </div>

      {/* Step 1 & 2: Footage Split + Config */}
      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-[11px]">
          <div className="font-semibold text-white/75">1. Clip Split (Zero Leakage)</div>
          {split ? (
            <div className="mt-1.5 space-y-1 font-mono text-[10.5px] text-white/65">
              <div>Train clips: {split.trainClipIds.length}</div>
              <div>Held-out eval: {split.evalClipIds.length}</div>
              {split.promotableBlockers.length > 0 && (
                <div className="mt-1 text-[10px] text-amber-200/85">
                  {split.promotableBlockers[0]}
                </div>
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
          {activeJob && (
            <div className="mt-2 space-y-1 font-mono text-[10px] text-white/65">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full bg-emerald-400 transition-all"
                  style={{ width: `${Math.round((activeJob.progress || 0) * 100)}%` }}
                />
              </div>
              <div className="flex justify-between">
                <span>
                  {activeJob.status} · ep {activeJob.epoch}/{activeJob.totalEpochs}
                </span>
                <span>
                  {activeJob.valF1 !== null ? `F1 ${activeJob.valF1.toFixed(2)}` : ""}
                  {activeJob.loss !== null ? ` · loss ${activeJob.loss.toFixed(3)}` : ""}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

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
          <div className="text-[11px] font-semibold uppercase tracking-wide text-white/45">
            4 &amp; 5. Trained Models &amp; Promotion ({models.length})
          </div>
          {models.map((m) => (
            <div
              key={m.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-black/35 px-3 py-2 text-[11px]"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 font-medium text-white">
                  <span>{m.name}</span>
                  <span className="font-mono text-[10px] text-white/45">{m.id}</span>
                  {typeof m.sizeBytes === "number" && (
                    <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 font-mono text-[9.5px] text-white/60">
                      {(m.sizeBytes / 1024).toFixed(1)} KB
                    </span>
                  )}
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-white/55">
                  {m.metrics?.evalMacroF1 !== undefined
                    ? `Held-out F1: ${m.metrics.evalMacroF1.toFixed(3)} · Acc: ${(m.metrics.evalAccuracy ?? 0).toFixed(3)}`
                    : "Ready"}
                  {!m.promotable ? " · exploratory (needs VALID eval gold)" : " · VALID gold verified"}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {onTestInSandbox && (
                  <button
                    type="button"
                    onClick={onTestInSandbox}
                    className="rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[10.5px] text-white/80 hover:bg-white/10"
                  >
                    Test in Sandbox
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyAction === `promote:${m.id}`}
                  onClick={() => void handlePromote(m.id, !m.promotable)}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-400 px-2.5 py-1 text-[10.5px] font-semibold text-[#05080D] hover:bg-emerald-300 disabled:opacity-45"
                >
                  <Rocket size={11} />
                  Promote to Project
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
          ))}
        </div>
      )}
    </section>
  );
}
