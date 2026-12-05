"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Copy,
  Cpu,
  Download,
  Loader2,
  Plus,
  RefreshCw,
  ScrollText,
  Server,
  X,
} from "lucide-react";
import { getCategories } from "../core/registry";
import {
  getBrowserDiagnosticEvents,
  type BrowserDiagnosticEvent,
} from "../processors/browser-plugins/mediapipe-runtime-guard";
import type { CategoryId, ModalityGroupId } from "../protocol";
import { useSpatialTracker } from "./provider";

interface HubLogEntry {
  seq: number;
  tsMs: number;
  iso: string;
  level: "info" | "warn" | "error";
  source: string;
  event: string;
  message: string;
  detail?: string;
  repeatCount?: number;
}

export interface ModelsHardwareModalProps {
  open: boolean;
  onClose: () => void;
  defaultTab?: "hardware" | "weights" | "custom";
}

export function ModelsHardwareModal({
  open,
  onClose,
  defaultTab = "custom",
}: ModelsHardwareModalProps) {
  const tracker = useSpatialTracker();
  const [tab, setTab] = useState<"hardware" | "weights" | "custom">(defaultTab);

  // Add Custom Category / Model form state
  const [mode, setMode] = useState<"existing" | "new">("new");
  const [existingCategory, setExistingCategory] = useState<CategoryId>("hands");
  const [newCatId, setNewCatId] = useState("heart-rate");
  const [newCatName, setNewCatName] = useState("Heart Rate (rPPG)");
  const [newCatGroup, setNewCatGroup] = useState<ModalityGroupId>("custom");
  const [newCatTagline, setNewCatTagline] = useState("Contactless pulse & stress estimation from face ROI");
  const [modelId, setModelId] = useState("external:rppg-v1");
  const [modelLabel, setModelLabel] = useState("rPPG Pulse Worker");
  const [runtimeTag, setRuntimeTag] = useState("External Worker");
  const [registering, setRegistering] = useState(false);
  const [registeredId, setRegisteredId] = useState<string | null>(null);
  const [copiedCurl, setCopiedCurl] = useState(false);

  // Compact Hub + Browser Logs state (loaded only when Router :8770 tab is open)
  const [hubLogs, setHubLogs] = useState<HubLogEntry[]>([]);
  const [hubLogPath, setHubLogPath] = useState<string | null>(null);
  const [browserLogs, setBrowserLogs] = useState<readonly BrowserDiagnosticEvent[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsFilter, setLogsFilter] = useState<"all" | "issues">("all");
  const [copiedDiag, setCopiedDiag] = useState(false);

  const loadDiagnosticLogs = useCallback(async () => {
    setBrowserLogs(getBrowserDiagnosticEvents(40));
    if (!tracker.serviceConnected) {
      setHubLogs([]);
      return;
    }
    setLogsLoading(true);
    try {
      const res = await fetch(`${tracker.serviceUrl}/api/logs?limit=60`);
      if (res.ok) {
        const data = (await res.json()) as {
          ok?: boolean;
          logPath?: string;
          entries?: HubLogEntry[];
        };
        if (Array.isArray(data.entries)) setHubLogs(data.entries);
        if (typeof data.logPath === "string") setHubLogPath(data.logPath);
      }
    } catch {
      // keep existing logs cleanly on transient offline
    } finally {
      setLogsLoading(false);
    }
  }, [tracker.serviceConnected, tracker.serviceUrl]);

  useEffect(() => {
    if (!open || tab !== "hardware") return;
    void loadDiagnosticLogs();
  }, [open, tab, loadDiagnosticLogs]);

  const handleCopyDiagnosticBundle = async () => {
    const clientEvents = getBrowserDiagnosticEvents(50);
    let health: unknown = null;
    let auditErrors: unknown = null;
    let serverLogs: unknown = hubLogs.slice(-50);
    if (tracker.serviceConnected) {
      try {
        const [hRes, aRes, lRes] = await Promise.all([
          fetch(`${tracker.serviceUrl}/api/health`),
          fetch(`${tracker.serviceUrl}/api/audit`),
          fetch(`${tracker.serviceUrl}/api/logs?limit=50`),
        ]);
        if (hRes.ok) health = await hRes.json();
        if (aRes.ok) {
          const audit = (await aRes.json()) as {
            models?: Array<{ id: string; errors?: number; lastError?: string | null; p95Ms?: number | null }>;
          };
          auditErrors = (audit.models ?? []).filter((m) => (m.errors ?? 0) > 0 || m.lastError);
        }
        if (lRes.ok) {
          const logs = (await lRes.json()) as { entries?: HubLogEntry[] };
          if (Array.isArray(logs.entries)) serverLogs = logs.entries;
        }
      } catch {
        // fallback to client snapshot
      }
    }
    const bundle = {
      capturedAt: new Date().toISOString(),
      serviceUrl: tracker.serviceUrl,
      serviceConnected: tracker.serviceConnected,
      health,
      auditErrors,
      hubLogs: serverLogs,
      browserEvents: clientEvents,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(bundle, null, 2));
      setCopiedDiag(true);
      window.setTimeout(() => setCopiedDiag(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  if (!open) return null;

  const categories = getCategories();
  const targetCatId = mode === "new" ? newCatId.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-") : existingCategory;
  const curlSnippet = `curl -X POST ${tracker.serviceUrl}/api/frame \\
  -H 'Content-Type: application/json' \\
  -d '${JSON.stringify({
    activeEngines: { [targetCatId || "custom-metric"]: modelId.trim() || "external:my-model" },
    customOutputs: {
      [targetCatId || "custom-metric"]: {
        label: "Active",
        scalar: 72.4,
        scalarUnit: "bpm",
        boxes: [{ x: 0.3, y: 0.2, w: 0.4, h: 0.5, label: modelLabel.trim() || "ROI", score: 0.96 }],
      },
    },
  })}'`;

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetCatId || !modelId.trim() || !modelLabel.trim()) return;
    setRegistering(true);
    try {
      await tracker.registerCustomModel({
        category:
          mode === "new"
            ? {
                id: targetCatId,
                name: newCatName.trim() || targetCatId,
                group: newCatGroup,
                tagline: newCatTagline.trim() || undefined,
              }
            : undefined,
        model: {
          id: modelId.trim(),
          modality: targetCatId,
          label: modelLabel.trim(),
          shortLabel: modelLabel.trim().slice(0, 18),
          runtimeTag: runtimeTag.trim() || "External",
        },
      });
      setRegisteredId(modelId.trim());
    } finally {
      setRegistering(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md">
      <div className="flex max-h-[86vh] w-full max-w-[680px] flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#242424] text-white shadow-[0_32px_96px_rgba(0,0,0,0.8)]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <div>
            <h2 className="text-[14px] font-semibold text-white">Models & Local Hardware</h2>
            <p className="text-[11px] text-white/55">
              Register new model categories, download local CoreML/ONNX weights, or manage the :8770 router.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid h-7 w-7 place-items-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white"
          >
            <X size={15} />
          </button>
        </div>

        {/* Clean 3-tab switcher */}
        <div className="flex gap-1 border-b border-[#333333] bg-[#1d1d1d] px-5 py-2">
          {(
            [
              { id: "custom", label: "Add Category / Model", icon: Plus },
              { id: "weights", label: `Local Weights (${tracker.backendModels.length})`, icon: Download },
              { id: "hardware", label: "Router :8770 & Bench", icon: Cpu },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-medium transition ${
                  tab === t.id
                    ? "bg-[#333333] text-[#e8e8e8]"
                    : "text-white/60 hover:bg-white/[0.06] hover:text-white"
                }`}
              >
                <Icon size={12} />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {tab === "custom" && (
            <form onSubmit={(e) => void handleRegister(e)} className="space-y-4">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setMode("new")}
                  className={`flex-1 rounded-xl border px-3 py-2 text-[11.5px] font-medium transition ${
                    mode === "new"
                      ? "border-emerald-400/45 bg-emerald-500/12 text-white"
                      : "border-white/10 bg-white/[0.03] text-white/60 hover:text-white"
                  }`}
                >
                  New Category + Model
                </button>
                <button
                  type="button"
                  onClick={() => setMode("existing")}
                  className={`flex-1 rounded-xl border px-3 py-2 text-[11.5px] font-medium transition ${
                    mode === "existing"
                      ? "border-emerald-400/45 bg-emerald-500/12 text-white"
                      : "border-white/10 bg-white/[0.03] text-white/60 hover:text-white"
                  }`}
                >
                  Add Model to Existing Category
                </button>
              </div>

              {mode === "new" ? (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-[10.5px] text-white/60">Category Slug</label>
                    <input
                      type="text"
                      value={newCatId}
                      onChange={(e) => setNewCatId(e.target.value)}
                      className="w-full rounded-xl border border-white/12 bg-black/40 px-3 py-2 font-mono text-[11.5px] text-white outline-none focus:border-emerald-400/50"
                      placeholder="e.g. heart-rate"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10.5px] text-white/60">Display Name</label>
                    <input
                      type="text"
                      value={newCatName}
                      onChange={(e) => setNewCatName(e.target.value)}
                      className="w-full rounded-xl border border-white/12 bg-black/40 px-3 py-2 text-[11.5px] text-white outline-none focus:border-emerald-400/50"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10.5px] text-white/60">Group</label>
                    <select
                      value={newCatGroup}
                      onChange={(e) => setNewCatGroup(e.target.value as ModalityGroupId)}
                      className="w-full rounded-xl border border-white/12 bg-black/40 px-3 py-2 text-[11.5px] text-white outline-none"
                    >
                      <option value="custom" className="bg-[#242424]">Custom</option>
                      <option value="human" className="bg-[#242424]">Human</option>
                      <option value="scene" className="bg-[#242424]">Scene & Depth</option>
                      <option value="world" className="bg-[#242424]">Room & AI</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[10.5px] text-white/60">Tagline</label>
                    <input
                      type="text"
                      value={newCatTagline}
                      onChange={(e) => setNewCatTagline(e.target.value)}
                      className="w-full rounded-xl border border-white/12 bg-black/40 px-3 py-2 text-[11.5px] text-white outline-none focus:border-emerald-400/50"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-[10.5px] text-white/60">Target Category</label>
                  <select
                    value={existingCategory}
                    onChange={(e) => setExistingCategory(e.target.value)}
                    className="w-full rounded-xl border border-white/12 bg-black/40 px-3 py-2 text-[11.5px] text-white outline-none"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id} className="bg-[#242424]">
                        {c.name} ({c.id})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block text-[10.5px] text-white/60">Model ID</label>
                  <input
                    type="text"
                    value={modelId}
                    onChange={(e) => setModelId(e.target.value)}
                    className="w-full rounded-xl border border-white/12 bg-black/40 px-3 py-2 font-mono text-[11px] text-white outline-none focus:border-emerald-400/50"
                    placeholder="external:my-model"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10.5px] text-white/60">Model Label</label>
                  <input
                    type="text"
                    value={modelLabel}
                    onChange={(e) => setModelLabel(e.target.value)}
                    className="w-full rounded-xl border border-white/12 bg-black/40 px-3 py-2 text-[11.5px] text-white outline-none focus:border-emerald-400/50"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10.5px] text-white/60">Runtime Badge</label>
                  <input
                    type="text"
                    value={runtimeTag}
                    onChange={(e) => setRuntimeTag(e.target.value)}
                    className="w-full rounded-xl border border-white/12 bg-black/40 px-3 py-2 text-[11.5px] text-white outline-none focus:border-emerald-400/50"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                {registeredId ? (
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-emerald-300">
                    <Check size={13} /> Registered {registeredId} — live across Gym, Sandbox & Defaults!
                  </span>
                ) : (
                  <span className="text-[11px] text-white/50">
                    Immediately appears in Gym, Sandbox, Compare & Defaults.
                  </span>
                )}
                <button
                  type="submit"
                  disabled={registering}
                  className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#ff7a2c] px-4 py-2 text-[11.5px] font-semibold text-[#1d1d1d] hover:opacity-90 disabled:opacity-50"
                >
                  {registering ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
                  Register Model
                </button>
              </div>

              {/* Copyable Push Snippet */}
              <div className="rounded-xl border border-white/[0.08] bg-black/40 p-3">
                <div className="mb-1.5 flex items-center justify-between text-[10.5px] text-white/60">
                  <span>Stream live custom outputs via HTTP POST /api/frame</span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(curlSnippet);
                      setCopiedCurl(true);
                      window.setTimeout(() => setCopiedCurl(false), 1600);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-white/12 px-2 py-0.5 text-[10px] text-white/80 hover:bg-white/10"
                  >
                    {copiedCurl ? <Check size={10} /> : <Copy size={10} />}
                    {copiedCurl ? "Copied" : "Copy curl"}
                  </button>
                </div>
                <pre className="overflow-x-auto font-mono text-[10px] leading-relaxed text-emerald-200/85">
                  {curlSnippet}
                </pre>
              </div>
            </form>
          )}

          {tab === "weights" && (
            <div className="space-y-2">
              {!tracker.serviceConnected ? (
                <div className="flex flex-col items-center gap-2.5 rounded-xl border border-amber-400/25 bg-amber-500/[0.07] p-4 text-center text-[12px] text-amber-100/90">
                  <div>
                    Local Router (<code className="font-mono">:8770</code>) is not live right now (not a bug).
                    Start it to inspect &amp; install ONNX/CoreML model weights, or run{" "}
                    <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-[11px] text-amber-200">
                      make setup-all
                    </code>{" "}
                    &amp;{" "}
                    <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-[11px] text-amber-200">
                      make live
                    </code>
                    .
                  </div>
                  {tracker.bridgeLocalSupported && (
                    <button
                      type="button"
                      disabled={tracker.bridgeStarting}
                      onClick={() => void tracker.startLocalService()}
                      className="rounded-[4px] bg-[#ff7a2c] px-3 py-1.5 text-[11px] font-semibold text-[#1d1d1d] hover:opacity-90 disabled:opacity-50"
                    >
                      {tracker.bridgeStarting ? "Starting :8770…" : "Start Router (:8770)"}
                    </button>
                  )}
                </div>
              ) : tracker.backendModels.length === 0 ? (
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4 text-center text-[12px] text-white/65">
                  No optional model weights reported by `:8770`.
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-[11px] text-white/60">
                    One-command terminal setup:{" "}
                    <code className="rounded bg-black/45 px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-200">
                      make setup-all
                    </code>{" "}
                    installs every auto-downloadable SOTA weight. Manual-export slots are optional and not bugs.
                  </div>
                  {tracker.backendModels.map((m) => (
                    <div
                      key={m.key}
                      className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-[12px] font-medium text-white">
                          <span>{m.filename}</span>
                          <span className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[9.5px] text-white/55">
                            {m.modality} · {m.size}
                          </span>
                        </div>
                        <div className="truncate text-[10.5px] text-white/50">{m.notes}</div>
                      </div>
                      {m.installed ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/12 px-2.5 py-1 text-[10.5px] font-medium text-emerald-200">
                          <Check size={11} /> Installed
                        </span>
                      ) : m.downloadable === false ? (
                        <span
                          title={m.notes}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-400/25 bg-amber-500/10 px-2.5 py-1 text-[10.5px] font-medium text-amber-200/90"
                        >
                          Manual Export
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={tracker.installingModelKey !== null}
                          onClick={() => void tracker.installBackendModel(m.key)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[10.5px] font-semibold text-[#07090F] hover:bg-emerald-300 disabled:opacity-50"
                        >
                          {tracker.installingModelKey === m.key ? (
                            <Loader2 size={11} className="animate-spin" />
                          ) : (
                            <Download size={11} />
                          )}
                          Install
                        </button>
                      )}
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          {tab === "hardware" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.03] p-4">
                <div className="flex items-center gap-3">
                  <div
                    className={`grid h-10 w-10 place-items-center rounded-xl border ${
                      tracker.serviceConnected
                        ? "border-emerald-400/35 bg-emerald-500/12 text-emerald-300"
                        : tracker.serviceState === "reconnecting"
                          ? "border-amber-400/40 bg-amber-500/12 text-amber-300"
                          : "border-white/10 bg-white/[0.04] text-white/45"
                    }`}
                  >
                    <Server size={18} />
                  </div>
                  <div>
                    <div className="text-[13px] font-semibold text-white">
                      Local Neural Router ({tracker.serviceUrl})
                    </div>
                    <div className="text-[11px] text-white/55">
                      {tracker.serviceConnected
                        ? `Online · ${tracker.engines.filter((e) => e.available).length} models ready`
                        : tracker.serviceState === "reconnecting"
                          ? "Reconnecting to :8770…"
                          : "Offline — browser models still run locally"}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void tracker.probeService()}
                    className="inline-flex items-center gap-1 rounded-xl border border-white/12 px-3 py-1.5 text-[11px] text-white/80 hover:bg-white/10"
                  >
                    <RefreshCw size={11} /> Probe
                  </button>
                  {tracker.serviceConnected ? (
                    <button
                      type="button"
                      onClick={() => void tracker.stopLocalService()}
                      className="rounded-xl border border-rose-400/35 bg-rose-500/15 px-3 py-1.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
                    >
                      Stop Router
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={tracker.bridgeStarting}
                      onClick={() => void tracker.startLocalService()}
                      className="rounded-[4px] bg-[#ff7a2c] px-3 py-1.5 text-[11px] font-semibold text-[#1d1d1d] hover:opacity-90 disabled:opacity-50"
                    >
                      {tracker.bridgeStarting ? "Starting…" : "Start Router"}
                    </button>
                  )}
                </div>
              </div>

              {tracker.serviceConnected && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] font-medium text-white/75">
                      On-Device Hardware Latency Probe
                    </span>
                    <button
                      type="button"
                      disabled={tracker.backendBenchRunning}
                      onClick={() => void tracker.runBackendHardwareBenchmark()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/12 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-50"
                    >
                      {tracker.backendBenchRunning ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <Cpu size={11} />
                      )}
                      {tracker.backendBenchRunning ? "Probing…" : "Run Hardware Probe"}
                    </button>
                  </div>

                  {tracker.backendBenchResults.length > 0 && (
                    <div className="grid grid-cols-2 gap-2">
                      {tracker.backendBenchResults.map((r) => (
                        <div
                          key={`${r.modality}:${r.engineId}`}
                          className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2 text-[11px]"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-white">{r.engineId}</div>
                            <div className="text-[10px] text-white/45">{r.modality}</div>
                          </div>
                          <div className="text-right font-mono text-[10.5px] text-emerald-300">
                            {r.avgLatencyMs.toFixed(1)}ms
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Compact Unified Hub + Browser Event Logs + 1-Click Diagnostic Copy */}
              <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ScrollText size={13} className="text-white/65" />
                    <span className="text-[11.5px] font-semibold text-white">
                      Hub &amp; Browser Logs
                    </span>
                    {hubLogPath && (
                      <span
                        title={hubLogPath}
                        className="hidden max-w-[200px] truncate font-mono text-[9.5px] text-white/40 sm:inline"
                      >
                        {hubLogPath.replace(/^\/Users\/[^/]+/, "~")}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="flex items-center rounded-lg border border-white/10 bg-[#1c1c1c] p-0.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setLogsFilter("all")}
                        className={`rounded-md px-2 py-0.5 font-medium transition ${
                          logsFilter === "all" ? "bg-[#333333] text-[#e8e8e8]" : "text-white/60 hover:text-white"
                        }`}
                      >
                        All
                      </button>
                      <button
                        type="button"
                        onClick={() => setLogsFilter("issues")}
                        className={`rounded-md px-2 py-0.5 font-medium transition ${
                          logsFilter === "issues" ? "bg-[#333333] text-[#e8e8e8]" : "text-white/60 hover:text-white"
                        }`}
                      >
                        Warn &amp; Err
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadDiagnosticLogs()}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/12 px-2 py-1 text-[10.5px] text-white/75 hover:bg-white/10 hover:text-white"
                    >
                      <RefreshCw size={10} className={logsLoading ? "animate-spin" : ""} />
                      Refresh
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyDiagnosticBundle()}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[10.5px] font-medium text-white transition hover:bg-white/12"
                    >
                      {copiedDiag ? <Check size={10} className="text-emerald-300" /> : <Copy size={10} />}
                      {copiedDiag ? "Copied Bundle" : "Copy Diagnostic Bundle"}
                    </button>
                  </div>
                </div>

                {(() => {
                  const combined = [
                    ...hubLogs.map((e) => ({ ...e, origin: "hub" as const })),
                    ...browserLogs.map((e) => ({ ...e, origin: "browser" as const })),
                  ]
                    .filter((e) => (logsFilter === "issues" ? e.level !== "info" : true))
                    .sort((a, b) => b.tsMs - a.tsMs)
                    .slice(0, 40);

                  if (combined.length === 0) {
                    return (
                      <div className="rounded-xl border border-white/[0.06] bg-black/30 px-3 py-3 text-center text-[11px] text-white/45">
                        {logsFilter === "issues"
                          ? "Clean slate — zero warnings or errors recorded."
                          : tracker.serviceConnected
                            ? "No Hub or browser events recorded yet."
                            : "Router :8770 offline — browser runtime events will appear here."}
                      </div>
                    );
                  }

                  return (
                    <div className="max-h-44 space-y-1 overflow-y-auto rounded-xl border border-white/[0.06] bg-black/35 p-2 font-mono text-[10px]">
                      {combined.map((entry) => {
                        const timeStr = entry.iso.slice(11, 19);
                        const levelCls =
                          entry.level === "error"
                            ? "text-rose-300"
                            : entry.level === "warn"
                              ? "text-amber-300"
                              : "text-white/45";
                        return (
                          <div
                            key={`${entry.origin}-${entry.seq}-${entry.tsMs}`}
                            className="flex items-start gap-2 rounded-md px-1.5 py-0.5 hover:bg-white/[0.03]"
                          >
                            <span className="shrink-0 text-white/35">{timeStr}</span>
                            <span className={`w-9 shrink-0 font-semibold uppercase ${levelCls}`}>
                              {entry.level}
                            </span>
                            <span className="shrink-0 text-sky-300/80">[{entry.source}]</span>
                            <span className="min-w-0 flex-1 break-words text-white/80">
                              {entry.message}
                              {entry.repeatCount && entry.repeatCount > 1 ? (
                                <span className="ml-1.5 rounded bg-white/10 px-1 text-[9px] text-white/60">
                                  ×{entry.repeatCount}
                                </span>
                              ) : null}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
