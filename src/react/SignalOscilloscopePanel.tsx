"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Radio, Search, Waves } from "lucide-react";
import {
  SignalBus,
  type SignalOperatorSpec,
} from "../processors/signal-bus";
import type { SpatialFrame } from "../protocol";
import { SpatialTrackerServiceClient, type TrackerOscStatus } from "../sources/backend-client";
import { useSpatialTracker } from "./provider";

type ScopeFilterPreset = "oneEuro" | "ema" | "slope" | "raw";

const TRACE_COLORS = [
  "#34d399", // emerald
  "#38bdf8", // sky
  "#fbbf24", // amber
  "#f472b6", // pink
  "#a78bfa", // violet
  "#fb7185", // rose
];

const DEFAULT_PINNED_CHANNELS = [
  "controls.pointer.x",
  "controls.pinchStrength",
  "hand.right.pinch",
  "depth.subjectNorm",
];

const SIGNAL_PACKS: readonly {
  id: string;
  label: string;
  channels: readonly string[];
}[] = [
  {
    id: "hand",
    label: "Hand & Pinch",
    channels: ["controls.pointer.x", "controls.pointer.y", "controls.pinchStrength", "hand.right.pinch"],
  },
  {
    id: "depth-motion",
    label: "Depth & Motion",
    channels: ["depth.subjectNorm", "motion.energy", "motion.loom", "controls.zoom"],
  },
  {
    id: "zones-custom",
    label: "Zones & Custom",
    channels: [],
  },
];

function channelToOscAddress(key: string, busStream: boolean): string {
  const prefix = busStream ? "/st/bus" : "/st/raw";
  return `${prefix}/${key.replace(/\./g, "/")}`;
}

function presetToOps(preset: ScopeFilterPreset): SignalOperatorSpec[] {
  switch (preset) {
    case "oneEuro":
      return [{ type: "oneEuro", minCutoff: 1.4, beta: 0.05 }];
    case "ema":
      return [{ type: "ema", alpha: 0.2 }];
    case "slope":
      return [{ type: "oneEuro", minCutoff: 2.0, beta: 0.04 }, { type: "slope", scale: 0.25 }];
    case "raw":
    default:
      return [];
  }
}

interface ModalityLatencyRow {
  modality: string;
  latencyMs: number;
  skewFrames: number;
}

/**
 * Studio-only 60Hz Multi-Channel Oscilloscope (`CHOP` Trail Viewer) + Latency Skew Bars + OSC Control.
 * Never exported from `@spatial-tracker/sdk/provider`, `/overlay`, `/phone`, `/capture`, or `/gpu`.
 */
export function SignalOscilloscopePanel() {
  const tracker = useSpatialTracker();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const busRef = useRef<SignalBus>(new SignalBus({ historyLength: 240 }));

  const [pinned, setPinned] = useState<string[]>(DEFAULT_PINNED_CHANNELS);
  const pinnedRef = useRef<string[]>(pinned);
  const [filterPreset, setFilterPreset] = useState<ScopeFilterPreset>("oneEuro");
  const [searchQuery, setSearchQuery] = useState("");
  const [availableKeys, setAvailableKeys] = useState<string[]>([]);
  const [latencyRows, setLatencyRows] = useState<ModalityLatencyRow[]>([]);
  const [oscStatus, setOscStatus] = useState<TrackerOscStatus | null>(null);
  const [oscHost, setOscHost] = useState("127.0.0.1");
  const [oscPort, setOscPort] = useState("9000");
  const [streamBusToOsc, setStreamBusToOsc] = useState(false);
  const [copiedOscKey, setCopiedOscKey] = useState<string | null>(null);
  const streamBusRef = useRef(false);

  const client = useMemo(
    () => (tracker.serviceUrl ? new SpatialTrackerServiceClient(tracker.serviceUrl) : null),
    [tracker.serviceUrl],
  );

  useEffect(() => {
    pinnedRef.current = pinned;
    const bus = busRef.current;
    const ops = presetToOps(filterPreset);
    for (const k of bus.getChannelKeys()) {
      bus.removeChain(k);
    }
    if (ops.length > 0) {
      for (const k of pinned) {
        bus.defineChain(k, k, ops);
      }
    }
  }, [pinned, filterPreset]);

  useEffect(() => {
    streamBusRef.current = streamBusToOsc;
  }, [streamBusToOsc]);

  useEffect(() => {
    if (!client || tracker.isStandalone) return;
    let alive = true;
    void client
      .getOscStatus()
      .then((st) => {
        if (!alive) return;
        setOscStatus(st);
        if (st.host) setOscHost(st.host);
        if (st.port) setOscPort(String(st.port));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [client, tracker.isStandalone]);

  useEffect(() => {
    const bus = busRef.current;
    let lastUiSync = 0;
    let lastOscPush = 0;

    const handleFrame = (frame: SpatialFrame) => {
      bus.ingestFrame(frame);
      const now = performance.now();

      if (now - lastUiSync >= 180) {
        lastUiSync = now;
        const keys = bus.getChannelKeys();
        setAvailableKeys((prev) =>
          prev.length === keys.length && prev.every((k, i) => k === keys[i]) ? prev : keys,
        );
        const timing = frame.timing;
        if (timing?.modalityFrames) {
          const baseFid = timing.sourceFrameId || 0;
          const rows: ModalityLatencyRow[] = [];
          for (const [mod, info] of Object.entries(timing.modalityFrames)) {
            if (!info) continue;
            const lat = Number.isFinite(info.latencyMs) ? info.latencyMs : 0;
            const skew =
              baseFid > 0 && typeof info.sourceFrameId === "number"
                ? Math.max(0, baseFid - info.sourceFrameId)
                : 0;
            rows.push({ modality: mod, latencyMs: Math.round(lat * 10) / 10, skewFrames: skew });
          }
          rows.sort((a, b) => b.latencyMs - a.latencyMs);
          setLatencyRows(rows.slice(0, 6));
        }
      }

      if (streamBusRef.current && client && now - lastOscPush >= 33) {
        lastOscPush = now;
        const payload = bus.getBusPublishPayload(pinnedRef.current);
        if (Object.keys(payload).length > 0) {
          void client.publishOscBus(payload).catch(() => {});
        }
      }
    };

    const unsub = tracker.channel.subscribe(handleFrame);
    handleFrame(tracker.channel.getLatestFrame());

    let rafId = 0;
    const paint = () => {
      rafId = window.requestAnimationFrame(paint);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.round(rect.width * dpr);
      const ph = Math.round(rect.height * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const w = rect.width;
      const h = rect.height;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = "#06080F";
      ctx.fillRect(0, 0, w, h);

      // Subtle oscilloscope grid
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        const y = (h * i) / 4;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      for (let i = 1; i < 6; i++) {
        const x = (w * i) / 6;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }

      const active = pinnedRef.current.slice(0, 6);
      const laneH = h / Math.max(1, active.length);
      for (let idx = 0; idx < active.length; idx++) {
        const key = active[idx];
        const snap = bus.getHistory(key);
        const color = TRACE_COLORS[idx % TRACE_COLORS.length];
        const top = idx * laneH;

        if (idx > 0) {
          ctx.strokeStyle = "rgba(255,255,255,0.08)";
          ctx.beginPath();
          ctx.moveTo(0, top);
          ctx.lineTo(w, top);
          ctx.stroke();
        }

        ctx.font = "10px ui-monospace, SFMono-Regular, monospace";
        ctx.fillStyle = color;
        const valText = snap ? snap.latestFiltered.toFixed(3) : "—";
        ctx.fillText(`${key}: ${valText}`, 6, top + 12);

        if (!snap || snap.count < 2) continue;

        let minV = Infinity;
        let maxV = -Infinity;
        for (let i = 0; i < snap.count; i++) {
          const r = snap.raw[i];
          const f = snap.filtered[i];
          if (r < minV) minV = r;
          if (r > maxV) maxV = r;
          if (f < minV) minV = f;
          if (f > maxV) maxV = f;
        }
        const span = Math.max(0.05, maxV - minV);
        const pad = span * 0.15;
        const lo = minV - pad;
        const hi = maxV + pad;
        const yFor = (v: number): number =>
          top + laneH - 4 - ((v - lo) / (hi - lo)) * Math.max(8, laneH - 18);

        // Raw dotted trace
        ctx.save();
        ctx.strokeStyle = `${color}55`;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        for (let i = 0; i < snap.count; i++) {
          const x = (i / Math.max(1, snap.capacity - 1)) * w;
          const y = yFor(snap.raw[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();

        // Filtered crisp trace
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let i = 0; i < snap.count; i++) {
          const x = (i / Math.max(1, snap.capacity - 1)) * w;
          const y = yFor(snap.filtered[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.restore();
    };

    rafId = window.requestAnimationFrame(paint);
    return () => {
      window.cancelAnimationFrame(rafId);
      unsub();
    };
  }, [tracker.channel, client]);

  const filteredChannels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return availableKeys.filter((k) => !q || k.toLowerCase().includes(q));
  }, [availableKeys, searchQuery]);

  const toggleChannel = (key: string) => {
    setPinned((prev) => {
      if (prev.includes(key)) return prev.filter((k) => k !== key);
      if (prev.length >= 6) return [...prev.slice(1), key];
      return [...prev, key];
    });
  };

  const applySignalPack = (packId: string) => {
    if (packId === "zones-custom") {
      const matched = availableKeys.filter(
        (k) => k.startsWith("zone.") || k.startsWith("recipe.") || k.startsWith("custom."),
      );
      setPinned(matched.length > 0 ? matched.slice(0, 6) : ["controls.pinchStrength", "controls.pointer.x"]);
      return;
    }
    const pack = SIGNAL_PACKS.find((p) => p.id === packId);
    if (pack) setPinned([...pack.channels]);
  };

  const copyOscAddress = (key: string) => {
    const addr = channelToOscAddress(key, streamBusToOsc);
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(addr);
    }
    setCopiedOscKey(key);
    window.setTimeout(() => setCopiedOscKey((cur) => (cur === key ? null : cur)), 1500);
  };

  const toggleOsc = async () => {
    if (!client) return;
    const nextEnabled = !(oscStatus?.enabled ?? false);
    const parsedPort = Number.parseInt(oscPort, 10);
    try {
      const st = await client.configureOsc({
        enabled: nextEnabled,
        host: oscHost.trim() || "127.0.0.1",
        port: Number.isFinite(parsedPort) ? parsedPort : 9000,
      });
      setOscStatus(st);
    } catch {
      // keep previous status
    }
  };

  return (
    <div
      data-testid="signal-oscilloscope-panel"
      className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3 text-[11px] text-[#dddddd]"
    >
      {/* 1-Click Signal Packs */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="font-mono text-[9.5px] uppercase tracking-wider text-[#888888]">
          Quick Packs
        </span>
        <div className="flex flex-wrap items-center gap-1">
          {SIGNAL_PACKS.map((pack) => (
            <button
              key={pack.id}
              type="button"
              data-testid={`scope-pack-${pack.id}`}
              onClick={() => applySignalPack(pack.id)}
              className="rounded-[4px] border border-[#333333] bg-[#202020] px-2 py-0.5 text-[10px] font-medium text-[#bbbbbb] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
            >
              {pack.label}
            </button>
          ))}
        </div>
      </div>

      {/* Live 60Hz Multi-Channel Oscilloscope Canvas */}
      <div className="overflow-hidden rounded-[6px] border border-[#333333] bg-[#1a1a1a]">
        <div className="flex items-center justify-between border-b border-[#2c2c2c] px-2.5 py-1.5">
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold text-[#ff7a2c]">
            <Waves size={11} />
            60Hz CHOP Scope ({pinned.length}/6)
          </span>
          <div className="flex items-center gap-1">
            {(["oneEuro", "ema", "slope", "raw"] as ScopeFilterPreset[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setFilterPreset(p)}
                className={`rounded-[3px] px-1.5 py-0.5 font-mono text-[9.5px] transition ${
                  filterPreset === p
                    ? "bg-[#ff7a2c] font-semibold text-[#1d1d1d]"
                    : "border border-[#333333] bg-[#242424] text-[#aaaaaa] hover:text-[#e8e8e8]"
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        </div>
        <canvas ref={canvasRef} className="h-[190px] w-full" />
        {/* Click any pinned trace to copy its TouchDesigner OSC path */}
        {pinned.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 border-t border-[#2c2c2c] bg-[#202020] px-2 py-1.5">
            {pinned.map((key, idx) => (
              <button
                key={key}
                type="button"
                onClick={() => copyOscAddress(key)}
                title={`Copy OSC path: ${channelToOscAddress(key, streamBusToOsc)}`}
                className="inline-flex items-center gap-1 rounded-[3px] border border-[#333333] bg-[#242424] px-1.5 py-0.5 font-mono text-[9px] text-[#dddddd] transition hover:border-[#ff7a2c]"
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: TRACE_COLORS[idx % TRACE_COLORS.length] }}
                />
                <span>{copiedOscKey === key ? `Copied ${channelToOscAddress(key, streamBusToOsc)}` : key}</span>
                {copiedOscKey === key ? <Check size={9} className="text-[#7ce2ad]" /> : <Copy size={9} className="text-[#777777]" />}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Per-Modality Latency & Frame-Skew Bars (Phase 1 Timing Provenance) */}
      {latencyRows.length > 0 && (
        <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-2.5">
          <div className="mb-1.5 flex items-center justify-between font-mono text-[9.5px] text-white/55">
            <span>Modality Latency &amp; Frame Skew</span>
            <span>ms / Δf</span>
          </div>
          <div className="space-y-1.5">
            {latencyRows.map((row) => {
              const pct = Math.min(100, Math.round((row.latencyMs / 80) * 100));
              const barColor =
                row.latencyMs > 45
                  ? "bg-rose-400"
                  : row.latencyMs > 22
                    ? "bg-amber-400"
                    : "bg-emerald-400";
              return (
                <div key={row.modality} className="space-y-0.5">
                  <div className="flex items-center justify-between font-mono text-[9.5px]">
                    <span className="text-white/75">{row.modality}</span>
                    <span className="text-white/60">
                      {row.latencyMs}ms · {row.skewFrames}f
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.07]">
                    <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Channel Picker */}
      <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-2.5">
        <div className="relative mb-2">
          <Search size={11} className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-white/40" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter channels (hand, face.bs, depth, controls...)"
            className="w-full rounded-lg border border-white/10 bg-[#1c1c1c] py-1 pr-2 pl-6 font-mono text-[10px] text-white placeholder:text-white/35 focus:border-emerald-400/50 focus:outline-none"
          />
        </div>
        <div className="flex max-h-[112px] flex-wrap gap-1 overflow-y-auto">
          {filteredChannels.length === 0 ? (
            <span className="font-mono text-[10px] text-white/40">
              Start tracking to discover active signal channels…
            </span>
          ) : (
            filteredChannels.map((key) => {
              const idx = pinned.indexOf(key);
              const active = idx >= 0;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => toggleChannel(key)}
                  className={`rounded-md border px-1.5 py-0.5 font-mono text-[9.5px] transition ${
                    active
                      ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-100"
                      : "border-white/10 bg-white/[0.03] text-white/60 hover:text-white"
                  }`}
                >
                  {key}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* 1-Click Split-Namespace OSC Out (/st/raw/* + /st/bus/*) */}
      {!tracker.isStandalone && client && (
        <div className="rounded-[6px] border border-[#333333] bg-[#202020] p-2.5">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold text-[#e8e8e8]">
              <Radio size={11} className={oscStatus?.enabled ? "text-[#32b877]" : "text-[#777777]"} />
              Stream OSC to TouchDesigner / Max
            </span>
            <button
              type="button"
              onClick={() => void toggleOsc()}
              className={`rounded-[4px] border px-2 py-0.5 font-mono text-[9.5px] font-semibold transition ${
                oscStatus?.enabled
                  ? "border-[#32b877]/50 bg-[#32b877]/15 text-[#7ce2ad]"
                  : "border-[#ff7a2c]/60 bg-[#ff7a2c] text-[#1d1d1d] hover:opacity-90"
              }`}
            >
              {oscStatus?.enabled ? "OSC Live" : "Enable OSC"}
            </button>
          </div>
          <p className="mb-2 text-[10px] text-[#888888]">
            Streams <code className="text-[#dddddd]">/st/raw/*</code> and filtered Scope traces to <code className="text-[#ff7a2c]">/st/bus/*</code> over UDP.
          </p>
          <div className="grid grid-cols-[1fr_72px] gap-1.5">
            <input
              type="text"
              value={oscHost}
              onChange={(e) => setOscHost(e.target.value)}
              aria-label="OSC Target Host"
              className="rounded-[4px] border border-[#333333] bg-[#171717] px-2 py-1 font-mono text-[10px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
            />
            <input
              type="text"
              value={oscPort}
              onChange={(e) => setOscPort(e.target.value)}
              aria-label="OSC Target Port"
              className="rounded-[4px] border border-[#333333] bg-[#171717] px-2 py-1 font-mono text-[10px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
            />
          </div>
          <label className="mt-2 flex cursor-pointer items-center gap-2 text-[10px] text-[#aaaaaa]">
            <input
              type="checkbox"
              checked={streamBusToOsc}
              onChange={(e) => setStreamBusToOsc(e.target.checked)}
              className="accent-[#ff7a2c]"
            />
            Also push filtered Scope traces to <code className="text-[#ff7a2c]">/st/bus/*</code>
          </label>
          {oscStatus && (
            <div className="mt-1.5 font-mono text-[9.5px] text-[#777777]">
              raw pkts: {oscStatus.rawPacketsSent} · bus pkts: {oscStatus.busPacketsSent} · msgs:{" "}
              {oscStatus.messagesSent}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
