"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Cpu, Crosshair, Loader2, Power, Trash2, X } from "lucide-react";
import { computeCoverRect } from "./overlays/heatmap-helpers";
import type { SpatialOverlayCaptureRefs } from "./SpatialOverlayCanvas";

export interface ExemplarPackItem {
  id: string;
  label: string;
  imageFile: string;
  imageUrl: string;
  bboxNorm: { x: number; y: number; w: number; h: number };
  threshold: number;
  sourceClipId?: string | null;
  timeSec?: number | null;
  createdAtMs: number;
}

export interface ExemplarPackResponse {
  ok: boolean;
  projectId: string;
  active: boolean;
  activeEngineId?: string | null;
  manifestHash: string;
  vpeCaches: string[];
  items: ExemplarPackItem[];
}

export interface ExemplarTeachOverlayProps {
  active: boolean;
  cameraRunning?: boolean;
  serviceUrl: string;
  projectId: string;
  engineId?: string | null;
  sourceWidth: number;
  sourceHeight: number;
  mirrorX?: boolean;
  previewSource?: HTMLVideoElement | HTMLCanvasElement | null;
  captureRefs?: React.RefObject<SpatialOverlayCaptureRefs | null>;
  onSaved: (pack: ExemplarPackResponse) => void;
  onClose: () => void;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function captureCurrentFrameBase64(
  captureRefs?: React.RefObject<SpatialOverlayCaptureRefs | null>,
  previewSource?: HTMLVideoElement | HTMLCanvasElement | null,
  mirrorX = false,
): string | null {
  try {
    const refs = captureRefs?.current;
    const vid = refs?.videoEl;
    const img = refs?.mjpegImgEl;
    let srcW = 0;
    let srcH = 0;
    let drawTarget: CanvasImageSource | null = null;
    let shouldFlip = false;
    if (previewSource instanceof HTMLVideoElement && previewSource.videoWidth > 0 && previewSource.videoHeight > 0) {
      srcW = previewSource.videoWidth;
      srcH = previewSource.videoHeight;
      drawTarget = previewSource;
      shouldFlip = mirrorX;
    } else if (previewSource instanceof HTMLCanvasElement && previewSource.width > 0 && previewSource.height > 0) {
      srcW = previewSource.width;
      srcH = previewSource.height;
      drawTarget = previewSource;
      // Match SpatialOverlayCanvas: procedural HTMLCanvasElement preview is NOT CSS-mirrored
      shouldFlip = false;
    } else if (vid && vid.videoWidth > 0 && vid.videoHeight > 0) {
      srcW = vid.videoWidth;
      srcH = vid.videoHeight;
      drawTarget = vid;
      shouldFlip = mirrorX;
    } else if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      srcW = img.naturalWidth;
      srcH = img.naturalHeight;
      drawTarget = img;
      shouldFlip = mirrorX;
    }
    if (!drawTarget || srcW <= 0 || srcH <= 0) return null;
    const maxW = 960;
    const scale = srcW > maxW ? maxW / srcW : 1;
    const cw = Math.max(32, Math.round(srcW * scale));
    const ch = Math.max(32, Math.round(srcH * scale));
    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    if (shouldFlip) {
      ctx.translate(cw, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(drawTarget, 0, 0, cw, ch);
    return canvas.toDataURL("image/jpeg", 0.86);
  } catch {
    // Tainted cross-origin canvas or headless env — Hub falls back to its live JPEG!
    return null;
  }
}

/**
 * Interactive drag-a-box Visual Exemplar Teach Overlay for Studio Sandbox.
 * Aligns drawn boxes 1:1 with normalized `[0..1]` perception coordinates via `computeCoverRect`.
 */
export function ExemplarTeachOverlay({
  active,
  cameraRunning = true,
  serviceUrl,
  projectId,
  engineId = null,
  sourceWidth,
  sourceHeight,
  mirrorX = false,
  previewSource = null,
  captureRefs,
  onSaved,
  onClose,
}: ExemplarTeachOverlayProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [boxSize, setBoxSize] = useState({ w: 640, h: 360 });
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [draftBox, setDraftBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [capturedImage, setCapturedImage] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [threshold, setThreshold] = useState(0.3);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) {
      setDragStart(null);
      setDraftBox(null);
      setCapturedImage(null);
      setLabel("");
      setError(null);
      return;
    }
    const el = surfaceRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBoxSize({ w: rect.width, h: rect.height });
      }
    };
    update();
    if (typeof ResizeObserver !== "undefined") {
      const obs = new ResizeObserver(update);
      obs.observe(el);
      return () => obs.disconnect();
    }
  }, [active]);

  if (!active) return null;

  const cover = computeCoverRect(boxSize.w, boxSize.h, sourceWidth, sourceHeight);

  const clientToNorm = (clientX: number, clientY: number) => {
    const el = surfaceRef.current;
    if (!el) return { x: 0.5, y: 0.5 };
    const rect = el.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const c = computeCoverRect(rect.width, rect.height, sourceWidth, sourceHeight);
    return {
      x: clamp01((px - c.x) / Math.max(1, c.width)),
      y: clamp01((py - c.y) / Math.max(1, c.height)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-teach-ui='1']")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = clientToNorm(e.clientX, e.clientY);
    setDragStart(pt);
    setDraftBox({ x: pt.x, y: pt.y, w: 0.01, h: 0.01 });
    setCapturedImage(captureCurrentFrameBase64(captureRefs, previewSource, mirrorX));
    setError(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStart) return;
    const pt = clientToNorm(e.clientX, e.clientY);
    const x = Math.min(dragStart.x, pt.x);
    const y = Math.min(dragStart.y, pt.y);
    const w = Math.max(0.01, Math.abs(pt.x - dragStart.x));
    const h = Math.max(0.01, Math.abs(pt.y - dragStart.y));
    setDraftBox({ x, y, w, h });
  };

  const handlePointerUp = () => {
    if (!dragStart) return;
    setDragStart(null);
    if (draftBox && (draftBox.w < 0.025 || draftBox.h < 0.025)) {
      // Single click fallback: expand to a crisp 16% box clamped cleanly inside [0, 1]
      const w = 0.16;
      const h = 0.22;
      setDraftBox({
        x: Math.max(0, Math.min(1 - w, draftBox.x - w / 2)),
        y: Math.max(0, Math.min(1 - h, draftBox.y - h / 2)),
        w,
        h,
      });
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftBox) return;
    const cleanLabel = label.trim();
    if (!cleanLabel) {
      setError("Enter a short name for this object (e.g. controller, mug, prop).");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const base = serviceUrl.replace(/\/$/, "");
      const res = await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}/exemplars`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-SpatialTracker": "control",
        },
        body: JSON.stringify({
          label: cleanLabel,
          bboxNorm: draftBox,
          threshold,
          mirrorX,
          engineId: engineId || undefined,
          imageBase64: capturedImage || undefined,
          activate: true,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        pack?: ExemplarPackResponse;
        loadResult?: { ok?: boolean; error?: string; deferred?: boolean; reason?: string } | null;
      };
      if (!res.ok || !json.ok || !json.pack) {
        throw new Error(json.error || `Failed to save exemplar (${res.status})`);
      }
      if (json.loadResult && json.loadResult.ok === false && json.loadResult.error) {
        onSaved(json.pack);
        setError(`Saved to disk, but YOLOE activation failed: ${json.loadResult.error}`);
        return;
      }
      onSaved(json.pack);
      setDraftBox(null);
      setCapturedImage(null);
      setLabel("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save exemplar");
    } finally {
      setSaving(false);
    }
  };

  const svgRect = draftBox
    ? {
        x: cover.x + draftBox.x * cover.width,
        y: cover.y + draftBox.y * cover.height,
        w: draftBox.w * cover.width,
        h: draftBox.h * cover.height,
      }
    : null;

  return (
    <div
      ref={surfaceRef}
      data-testid="exemplar-teach-overlay"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className="absolute inset-0 z-30 cursor-crosshair select-none"
    >
      {/* Frozen snapshot backdrop while dragging/naming so motion never desyncs box vs reference frame */}
      {capturedImage && draftBox && (
        <img
          src={capturedImage}
          alt="Frozen reference frame"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover"
        />
      )}
      {/* Drawn visual prompt box */}
      <svg className="pointer-events-none absolute inset-0 h-full w-full">
        {svgRect && (
          <g>
            <rect
              x={svgRect.x}
              y={svgRect.y}
              width={svgRect.w}
              height={svgRect.h}
              fill="rgba(251, 146, 60, 0.14)"
              stroke="#fb923c"
              strokeWidth={2}
              strokeDasharray="5 3"
              rx={4}
            />
            {label.trim() && (
              <text
                x={svgRect.x + 6}
                y={Math.max(16, svgRect.y - 6)}
                fill="#fed7aa"
                fontSize={11}
                fontWeight={600}
              >
                {label.trim()}
              </text>
            )}
          </g>
        )}
      </svg>

      {/* Top hint bar */}
      <div
        data-teach-ui="1"
        className="absolute top-2.5 right-2.5 left-2.5 flex items-center justify-between gap-2 rounded-[6px] border border-[#ff7a2c]/50 bg-[#1d1d1d]/94 px-3 py-1.5 text-[11px] backdrop-blur-md"
      >
        <div className="flex flex-wrap items-center gap-2 text-[#e8e8e8]">
          <Crosshair size={13} className="shrink-0 text-[#ff7a2c]" />
          <span className="font-semibold">Teach Object ({projectId})</span>
          <span className="text-[#aaaaaa]">
            {cameraRunning
              ? "Drag a box around any object — freezes the frame so you can name it cleanly."
              : "Start your camera above first, then drag a box around any object to teach it."}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#242424] px-2 py-0.5 text-[10.5px] text-[#dddddd] hover:border-[#555555]"
        >
          <X size={11} /> Done
        </button>
      </div>

      {/* Bottom commit form once a box is drawn */}
      {draftBox && !dragStart && (
        <form
          data-teach-ui="1"
          onSubmit={handleSave}
          className="absolute right-2.5 bottom-2.5 left-2.5 flex flex-wrap items-center gap-2 rounded-[6px] border border-[#ff7a2c]/60 bg-[#1d1d1d]/95 px-3 py-2 text-[11px] shadow-xl backdrop-blur-md"
        >
          <input
            type="text"
            autoFocus
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Object label (e.g. controller, mug, laser-wand)…"
            className="min-w-[180px] flex-1 rounded-[4px] border border-[#333333] bg-[#141414] px-2.5 py-1 text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
          />
          <label className="flex items-center gap-1.5 text-[10.5px] text-[#aaaaaa]">
            <span>Conf {Math.round(threshold * 100)}%</span>
            <input
              type="range"
              min={0.15}
              max={0.85}
              step={0.05}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="w-20 accent-[#ff7a2c]"
            />
          </label>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1 rounded-[4px] bg-[#ff7a2c] px-3 py-1 font-semibold text-[#1d1d1d] hover:opacity-90 disabled:opacity-50"
          >
            {saving ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
            Save to Project
          </button>
          <button
            type="button"
            onClick={() => setDraftBox(null)}
            className="rounded-[4px] border border-[#333333] px-2 py-1 text-[#aaaaaa] hover:text-[#e8e8e8]"
          >
            Redraw
          </button>
          {error && <div className="w-full text-[10.5px] text-rose-300">{error}</div>}
        </form>
      )}
    </div>
  );
}

export interface ExemplarPackStripProps {
  serviceUrl: string;
  projectId: string;
  engineId?: string | null;
  cameraRunning?: boolean;
  teaching: boolean;
  pack: ExemplarPackResponse | null;
  trainerEvent?: {
    type?: string;
    jobId?: string;
    kind?: string;
    progress?: number;
    error?: string | null;
  } | null;
  onPackChange: (pack: ExemplarPackResponse | null) => void;
  onToggleTeach: () => void;
  onOpenTrainingStudio?: () => void;
}

/**
 * Compact thumbnail chip bar for a project's persistent visual exemplar pack (Gear 2).
 */
export function ExemplarPackStrip({
  serviceUrl,
  projectId,
  engineId = null,
  cameraRunning = true,
  teaching,
  pack,
  trainerEvent = null,
  onPackChange,
  onToggleTeach,
  onOpenTrainingStudio,
}: ExemplarPackStripProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [fewShotMsg, setFewShotMsg] = useState<string | null>(null);
  const [fewShotJobId, setFewShotJobId] = useState<string | null>(null);
  const thresholdTimersRef = useRef<Map<string, number>>(new Map());
  const base = serviceUrl.replace(/\/$/, "");

  useEffect(() => {
    const timers = thresholdTimersRef.current;
    return () => {
      for (const tid of timers.values()) window.clearTimeout(tid);
      timers.clear();
    };
  }, []);

  const refreshPack = useCallback(async () => {
    try {
      const res = await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}/exemplars`);
      if (res.ok) {
        const json = (await res.json()) as ExemplarPackResponse;
        if (json.ok) onPackChange(json);
      }
    } catch {
      // Offline / standalone mode — keep quiet
    }
  }, [base, projectId, onPackChange]);

  useEffect(() => {
    void refreshPack();
  }, [refreshPack]);

  const items = pack?.items ?? [];
  const uniqueClasses = Array.from(new Set(items.map((it) => it.label)));

  const handleToggleActive = async () => {
    setBusyId("__active__");
    try {
      const nextActive = !(pack?.active ?? false);
      const res = await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}/exemplars/activate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-SpatialTracker": "control",
        },
        body: JSON.stringify({ active: nextActive, clear: !nextActive, engineId: engineId || undefined }),
      });
      const json = (await res.json()) as { ok?: boolean; pack?: ExemplarPackResponse };
      if (json.ok && json.pack) onPackChange(json.pack);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (exId: string) => {
    setBusyId(exId);
    try {
      const res = await fetch(
        `${base}/api/projects/${encodeURIComponent(projectId)}/exemplars/${encodeURIComponent(exId)}`,
        {
          method: "DELETE",
          headers: { "X-SpatialTracker": "control" },
        },
      );
      const json = (await res.json()) as { ok?: boolean; pack?: ExemplarPackResponse };
      if (json.ok && json.pack) onPackChange(json.pack);
    } finally {
      setBusyId(null);
    }
  };

  const handleThreshold = (exId: string, nextVal: number) => {
    // Optimistically update slider UI immediately; debounce server POST by 150ms
    if (pack) {
      onPackChange({
        ...pack,
        items: pack.items.map((it) => (it.id === exId ? { ...it, threshold: nextVal } : it)),
      });
    }
    const prevTimer = thresholdTimersRef.current.get(exId);
    if (prevTimer !== undefined) window.clearTimeout(prevTimer);
    const tid = window.setTimeout(async () => {
      thresholdTimersRef.current.delete(exId);
      try {
        const res = await fetch(
          `${base}/api/projects/${encodeURIComponent(projectId)}/exemplars/${encodeURIComponent(exId)}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-SpatialTracker": "control",
            },
            body: JSON.stringify({ threshold: nextVal }),
          },
        );
        const json = (await res.json()) as { ok?: boolean; pack?: ExemplarPackResponse };
        if (json.ok && json.pack) onPackChange(json.pack);
      } catch {
        // ignore transient drag error
      }
    }, 150);
    thresholdTimersRef.current.set(exId, tid);
  };

  const handleTrainFewShot = async () => {
    setBusyId("__fewshot__");
    setFewShotMsg(null);
    try {
      const res = await fetch(`${base}/api/trainer/fewshot`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-SpatialTracker": "control",
        },
        body: JSON.stringify({
          projectId,
          modelName: `${projectId}-exemplars`,
          epochs: 18,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        jobId?: string;
        job?: { id?: string };
      };
      if (!res.ok || !json.ok) {
        setFewShotMsg(json.error || "Few-shot job failed to start");
      } else {
        const jid = json.jobId ?? json.job?.id ?? "running";
        setFewShotJobId(jid);
        setFewShotMsg(`Baking portable ONNX classifier (${jid})…`);
      }
    } catch (err) {
      setFewShotMsg(err instanceof Error ? err.message : "Few-shot request failed");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mt-2 space-y-1.5 rounded-[4px] border border-[#2c2c2c] bg-[#202020] px-2.5 py-2 text-[11px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="teach-object-btn"
            onClick={onToggleTeach}
            className={`inline-flex items-center gap-1 rounded-[4px] border px-2.5 py-1 text-[11px] font-medium transition ${
              teaching
                ? "border-[#ff7a2c] bg-[#ff7a2c] text-[#1d1d1d]"
                : "border-[#333333] bg-[#242424] text-[#dddddd] hover:border-[#ff7a2c]"
            }`}
          >
            <Crosshair size={11} />
            {teaching ? "Drag Box on Video…" : "Teach Object"}
          </button>

          {items.length === 0 && (
            <span className="text-[10.5px] text-[#888888]">
              {cameraRunning
                ? "Drag a box around any custom prop — detects live instantly, or bake a web model with 2+ objects."
                : "Start camera above to freeze a frame and teach custom props."}
            </span>
          )}

          {items.length > 0 && (
            <button
              type="button"
              disabled={busyId === "__active__"}
              onClick={() => void handleToggleActive()}
              className={`inline-flex items-center gap-1 rounded-[4px] border px-2 py-1 text-[10.5px] font-medium transition ${
                pack?.active
                  ? "border-[#32b877]/45 bg-[#32b877]/12 text-[#7ce2ad]"
                  : "border-[#333333] bg-[#242424] text-[#aaaaaa] hover:text-[#e8e8e8]"
              }`}
              title="Toggle persistent visual exemplar pack (decoupled from text prompts)"
            >
              <Power size={10} />
              {pack?.active ? `Pack Active (${uniqueClasses.length})` : `Activate Pack (${items.length})`}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {uniqueClasses.length >= 2 && (
            <button
              type="button"
              disabled={busyId === "__fewshot__"}
              onClick={() => void handleTrainFewShot()}
              className="inline-flex items-center gap-1 rounded-[4px] border border-[#ff7a2c]/50 bg-[#23201e] px-2 py-1 text-[10.5px] font-medium text-[#ff7a2c] hover:bg-[#ff7a2c]/15 disabled:opacity-50"
              title="Train a standalone-web portable few-shot ONNX classifier from these exemplar crops"
            >
              {busyId === "__fewshot__" ? <Loader2 size={10} className="animate-spin" /> : <Cpu size={10} />}
              Bake Web ONNX
            </button>
          )}
          {onOpenTrainingStudio && (
            <button
              type="button"
              onClick={onOpenTrainingStudio}
              className="rounded-[4px] border border-[#333333] bg-[#242424] px-2 py-1 text-[10.5px] text-[#aaaaaa] transition hover:border-[#555555] hover:text-[#e8e8e8]"
            >
              Training Studio →
            </button>
          )}
        </div>
      </div>

      {(fewShotMsg || (fewShotJobId && trainerEvent?.jobId === fewShotJobId)) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[#333333] bg-[#1c1c1c] px-2 py-1 text-[10.5px] text-[#dddddd]">
          <span>
            {fewShotJobId && trainerEvent?.jobId === fewShotJobId
              ? trainerEvent.type === "trainer.completed"
                ? "✓ Portable Few-Shot ONNX ready — open Training Studio to test or ship."
                : trainerEvent.type === "trainer.failed"
                  ? `Training failed: ${trainerEvent.error || "check Training Studio"}`
                  : `Baking portable Few-Shot ONNX… ${Math.round((trainerEvent.progress ?? 0) * 100)}%`
              : fewShotMsg}
          </span>
          {onOpenTrainingStudio && (
            <button
              type="button"
              onClick={onOpenTrainingStudio}
              className="shrink-0 font-mono text-[10px] font-medium text-[#ff7a2c] hover:underline"
            >
              Open Train →
            </button>
          )}
        </div>
      )}

      {items.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {items.map((it) => (
            <div
              key={it.id}
              className="flex items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#242424] py-1 pr-1.5 pl-1"
            >
              <img
                src={`${base}${it.imageUrl}`}
                alt={it.label}
                style={{
                  objectPosition: `${Math.round((it.bboxNorm.x + it.bboxNorm.w / 2) * 100)}% ${Math.round((it.bboxNorm.y + it.bboxNorm.h / 2) * 100)}%`,
                }}
                className="h-7 w-7 rounded-[3px] border border-[#333333] object-cover"
              />
              <div className="flex flex-col leading-tight">
                <span className="text-[10.5px] font-medium text-[#e8e8e8]">{it.label}</span>
                <label className="flex items-center gap-1 text-[9.5px] text-[#888888]">
                  <span>{Math.round(it.threshold * 100)}%</span>
                  <input
                    type="range"
                    min={0.15}
                    max={0.85}
                    step={0.05}
                    value={it.threshold}
                    onChange={(e) => void handleThreshold(it.id, Number(e.target.value))}
                    className="h-1 w-12 accent-[#ff7a2c]"
                  />
                </label>
              </div>
              <button
                type="button"
                disabled={busyId === it.id}
                onClick={() => void handleDelete(it.id)}
                className="rounded p-0.5 text-[#777777] hover:bg-[#333333] hover:text-rose-300"
                title={`Remove ${it.label}`}
              >
                <Trash2 size={10} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
