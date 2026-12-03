/**
 * Studio-only Simultaneous Dual-Stream Session Recorder:
 * Captures 3 time-locked streams from any live Gym or Sandbox session:
 *   1. `raw.webm`         — Clean untouched camera footage (unmirrored, zero overlays)
 *   2. `overlay.webm`     — Exact composited Vision + Gym/Sandbox overlay video
 *   3. `live_trace.jsonl` — Synchronized per-frame SpatialFrame + gesture/controls telemetry
 *
 * Works across ALL Spatial Tracker sources (Webcam, Blackmagic SRT MJPEG, Apple ANE,
 * Phone QR WebRTC, and Recorded Clips) with zero leaks on unmount/disposal.
 */
import type { SpatialStreamChannel } from "../../channel";
import { freshReadouts } from "../../core/readout";
import type { SpatialFrame } from "../../protocol";
import type { SpatialOverlayCaptureRefs } from "../SpatialOverlayCanvas";

export interface DualCaptureFlag {
  tMs: number;
  frameSeq: number;
  gesture: string;
  note: string;
}

export interface DualCaptureResult {
  rawBlob: Blob;
  overlayBlob: Blob;
  /** What the person actually saw: the browser tab (or screen) they were looking at, if captured. */
  screenBlob?: Blob | null;
  liveTraceJsonl: string;
  frameCount: number;
  durationMs: number;
  width: number;
  height: number;
  flags: DualCaptureFlag[];
  meta: Record<string, unknown>;
}

export interface DualSessionRecorderOptions {
  channel: SpatialStreamChannel;
  getOverlayRefs: () => SpatialOverlayCaptureRefs | null;
  getPreviewSource: () => HTMLVideoElement | HTMLCanvasElement | null;
  getStageCanvas?: () => HTMLCanvasElement | null;
  getMirrorX: () => boolean;
  /**
   * The screen the person is looking at (from requestScreenCapture(), asked for in the Record click):
   * recorded beside the camera and overlay as `screen.*`, so "it wasn't working" can be checked against
   * what was actually on screen. Its tracks are stopped when the recording stops.
   */
  screenStream?: MediaStream | null;
  /** Metadata attached to session_meta.json (kept beside the original video, never used to draft labels) */
  meta: {
    title?: string;
    /** "app-capture" = recorded inside an app that consumes the tracker (e.g. Telescope /motor). */
    origin: "gym-capture" | "sandbox-capture" | "app-capture";
    schemaId: string;
    scenarioId?: string | null;
    activeModels?: Record<string, string>;
    calibration?: Record<string, unknown>;
    tags?: string[];
    /** Vault id to file the clip under, e.g. the goal's clip id (`select-dismiss-desk`). */
    datasetId?: string;
    /** Capture-script clip this recording performs (docs/CAPTURE_PROTOCOL.md). */
    scriptId?: string;
    /** Vault split; holdout clips are never used for tuning. */
    datasetSplit?: "train" | "holdout";
    /** Tracker project the consuming app registered (manifest id). */
    projectId?: string;
    /** The consuming app and the code it ran (commit, dirty tree, bundled tracker SDK build). */
    app?: { name: string; commit?: string | null; dirty?: boolean | null; sdk?: string | null };
    /** Snapshot of the project defaults the app ran with during the recording. */
    recipe?: Record<string, unknown>;
    /** Studio Gym: the scenario's saved defaults (fresh entry, nothing tuned live): the study's baseline. */
    savedRecipe?: Record<string, unknown>;
    /** Camera source the live session used (webcam, blackmagic, phone, recorded file...). */
    recordedFrom?: string;
    /**
     * QA study to file the recording under (docs/QA_STUDIES.md): with projectId, the clip lands in
     * `projects/<projectId>/<surface>/<study>/footage/`. A study that doesn't exist yet is created.
     */
    surface?: string;
    study?: string;
    /** The study's footage request this recording answers (e.g. "r2"). */
    studyRequest?: string;
    /** Used only when the study is created by this recording. */
    studyTitle?: string;
    studyQuestion?: string;
    /** Who is on camera / pressed Record (a person's name, never an agent). */
    recordedBy?: string;
    /** Used only when the study is created by this recording: what to label, and where its defaults live. */
    studyLabels?: { kinds: string[]; howTo?: string };
    defaultsTarget?: Record<string, string>;
    /** Gesture per action that was live, e.g. { select: "pinch-down" }. */
    performed?: Record<string, string>;
    /** Studio Gym: which scenario / stack / category was running. */
    gym?: Record<string, string | null>;
    /**
     * The person's own words, if given before upload. Absent means not given (never guessed):
     * the study's pages then ask for it (POST /api/datasets/<id>/context fills it in later).
     */
    context?: { goal?: string; feelsWrong?: string; expected?: string };
  };
  fps?: number;
  maxWidth?: number;
  maxHeight?: number;
  onTick?: (elapsedMs: number, traceFrames: number, flagCount: number) => void;
}

/**
 * Shift trace rows recorded against `start()` onto the original video's clock, whose 0 is the
 * recorder's first encoded frame (`offsetMs` later). Rows from before the video began are dropped.
 */
export function rebaseTraceToVideoStart(rows: Record<string, unknown>[], offsetMs: number): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const r of rows) {
    const t = Number(r.tMs ?? 0) - offsetMs;
    if (t < -50) continue;
    const tMs = Math.max(0, t);
    out.push({ ...r, tMs: Number(tMs.toFixed(1)), videoTimeSec: Number((tMs / 1000).toFixed(4)) });
  }
  return out;
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "video/webm";
  }
  const candidates = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm;codecs=h264",
    "video/webm",
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c)) return c;
  }
  return "video/webm";
}

function getSourceDims(el: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null): { w: number; h: number } {
  if (!el) return { w: 0, h: 0 };
  if (typeof HTMLVideoElement !== "undefined" && el instanceof HTMLVideoElement) {
    return { w: el.videoWidth, h: el.videoHeight };
  }
  if (typeof HTMLImageElement !== "undefined" && el instanceof HTMLImageElement) {
    return { w: el.naturalWidth || el.width, h: el.naturalHeight || el.height };
  }
  return { w: (el as HTMLCanvasElement).width || 0, h: (el as HTMLCanvasElement).height || 0 };
}

function isDrawableReady(el: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null): boolean {
  if (!el) return false;
  if (typeof HTMLVideoElement !== "undefined" && el instanceof HTMLVideoElement) {
    return el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0;
  }
  if (typeof HTMLImageElement !== "undefined" && el instanceof HTMLImageElement) {
    return el.complete && (el.naturalWidth || el.width) > 0;
  }
  return (el as HTMLCanvasElement).width > 0 && (el as HTMLCanvasElement).height > 0;
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  el: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  w: number,
  h: number,
  mirrorX: boolean,
): void {
  const { w: sw, h: sh } = getSourceDims(el);
  if (sw <= 0 || sh <= 0) return;
  const scale = Math.max(w / sw, h / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  const dx = (w - dw) * 0.5;
  const dy = (h - dh) * 0.5;
  ctx.save();
  if (mirrorX) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(el, dx, dy, dw, dh);
  ctx.restore();
}

export function serializeFrameToTraceRow(
  frame: SpatialFrame,
  tMs: number,
  flagged: boolean,
  uniqueHandsTick?: number,
): Record<string, unknown> {
  const hands = (frame.hands ?? []).map((h) => ({
    id: h.id,
    handedness: h.handedness,
    score: Number((h.score ?? 0).toFixed(3)),
    cx: Number((h.palmCenter?.x ?? 0.5).toFixed(4)),
    cy: Number((h.palmCenter?.y ?? 0.5).toFixed(4)),
    pinchDistance: Number((h.pinchDistance ?? 0).toFixed(4)),
    pinchRatio:
      h.pinchRatio != null
        ? Number(h.pinchRatio.toFixed(4))
        : h.scaleNorm > 0.005
          ? Number(((h.pinchDistance ?? 0) / h.scaleNorm).toFixed(4))
          : null,
    openness: Number((h.openness ?? 0).toFixed(3)),
    inRestZone: h.inEngagementZone === false,
  }));

  const controls = frame.controls;
  const activeChannel =
    controls?.diagnostics?.activeChannel ?? controls?.connection?.channel ?? null;
  const pinchActive = Boolean(
    controls?.grabActive ||
      controls?.gesture === "grab-pan" ||
      controls?.gesture === "pinch-tap" ||
      activeChannel === "pan",
  );
  const twoHandScaleActive = Boolean(
    controls?.gesture === "two-hand-scale" || activeChannel === "zoom",
  );

  return {
    seq: frame.frameSeq,
    tMs: Number(tMs.toFixed(1)),
    videoTimeSec: Number((tMs / 1000).toFixed(4)),
    fps: frame.source?.fps ?? 0,
    gesture: controls?.gesture ?? "idle",
    activeChannel,
    handsCount: hands.length,
    uniqueHandsTick: uniqueHandsTick ?? frame.frameSeq,
    subjectsCount: frame.subjects?.length ?? 0,
    primarySubjectId: frame.primarySubjectId ?? null,
    selectSeq: controls?.primaryTapSeq ?? 0,
    deselectSeq: controls?.dismissSeq ?? 0,
    connectionLabel: controls?.connection?.label ?? null,
    connectionPhase: controls?.connection?.phase ?? null,
    blockReason: controls?.diagnostics?.blockReason ?? null,
    bimanualGraceActive: Boolean(controls?.diagnostics?.bimanualGraceActive),
    pointerNorm: controls?.pointer
      ? {
          x: Number(controls.pointer.x.toFixed(4)),
          y: Number(controls.pointer.y.toFixed(4)),
        }
      : null,
    scaleDeltaLog: Number((controls?.scaleDeltaLog ?? 0).toFixed(5)),
    activeEngines: frame.activeEngines ?? {},
    hands,
    controls: controls
      ? {
          gesture: controls.gesture,
          activeChannel,
          pinchActive,
          twoHandScaleActive,
          pointerX: Number((controls.pointer?.x ?? 0.5).toFixed(4)),
          pointerY: Number((controls.pointer?.y ?? 0.5).toFixed(4)),
          pinchStrength: Number((controls.pinchStrength ?? 0).toFixed(3)),
        }
      : null,
    flagged,
  };
}

export class DualSessionRecorder {
  private recording = false;
  private disposed = false;
  private t0PerfMs = 0;
  private t0EpochMs = 0;
  private width = 1280;
  private height = 720;

  private rawCanvas: HTMLCanvasElement | null = null;
  private ovCanvas: HTMLCanvasElement | null = null;
  private rawRecorder: MediaRecorder | null = null;
  private ovRecorder: MediaRecorder | null = null;
  private screenRecorder: MediaRecorder | null = null;
  private screenChunks: Blob[] = [];
  private screenStartPerfMs: number | null = null;
  private screenEndedPerfMs: number | null = null;
  private rawChunks: Blob[] = [];
  private ovChunks: Blob[] = [];
  private traceRows: Record<string, unknown>[] = [];
  /** performance.now() when the raw recorder actually started: the original video's time 0. */
  private videoStartPerfMs: number | null = null;
  private flags: DualCaptureFlag[] = [];
  private pendingFlag = false;
  private lastSeq = -1;
  private lastFrame: SpatialFrame | null = null;
  private rafId: number | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private unsubChannel: (() => void) | null = null;

  constructor(private readonly opts: DualSessionRecorderOptions) {}

  get isRecording(): boolean {
    return this.recording;
  }

  private resolvePrimaryCameraEl(): HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null {
    const preview = this.opts.getPreviewSource();
    if (isDrawableReady(preview)) return preview;
    const refs = this.opts.getOverlayRefs();
    if (refs?.videoEl && isDrawableReady(refs.videoEl)) return refs.videoEl;
    if (refs?.mjpegImgEl && isDrawableReady(refs.mjpegImgEl)) return refs.mjpegImgEl;
    return null;
  }

  start(): void {
    if (this.recording || this.disposed) return;
    if (typeof document === "undefined" || typeof MediaRecorder === "undefined") {
      throw new Error("Dual-stream session recording requires a browser with MediaRecorder.");
    }

    const camEl = this.resolvePrimaryCameraEl();
    const { w: sw, h: sh } = getSourceDims(camEl);
    const maxW = this.opts.maxWidth ?? 1280;
    const maxH = this.opts.maxHeight ?? 720;
    if (sw > 0 && sh > 0) {
      const scale = Math.min(1, maxW / sw, maxH / sh);
      this.width = Math.max(320, Math.round((sw * scale) / 2) * 2);
      this.height = Math.max(180, Math.round((sh * scale) / 2) * 2);
    } else {
      this.width = maxW;
      this.height = maxH;
    }

    const fps = this.opts.fps ?? 30;
    this.rawCanvas = document.createElement("canvas");
    this.rawCanvas.width = this.width;
    this.rawCanvas.height = this.height;

    this.ovCanvas = document.createElement("canvas");
    this.ovCanvas.width = this.width;
    this.ovCanvas.height = this.height;

    const rawStream = this.rawCanvas.captureStream(fps);
    const ovStream = this.ovCanvas.captureStream(fps);
    const mimeType = pickRecorderMimeType();

    this.rawChunks = [];
    this.ovChunks = [];
    this.traceRows = [];
    this.videoStartPerfMs = null;
    this.flags = [];
    this.pendingFlag = false;
    this.lastSeq = -1;
    this.lastFrame = this.opts.channel.getLatestFrame();
    this.t0PerfMs = performance.now();
    this.t0EpochMs = Date.now();

    const recOpts: MediaRecorderOptions = {
      mimeType,
      videoBitsPerSecond: 4_500_000,
    };
    this.rawRecorder = new MediaRecorder(rawStream, recOpts);
    this.ovRecorder = new MediaRecorder(ovStream, recOpts);
    // The video's first frame is encoded when the recorder starts, not when start() was called.
    this.rawRecorder.onstart = () => {
      if (this.videoStartPerfMs === null) this.videoStartPerfMs = performance.now();
    };

    this.rawRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.rawChunks.push(ev.data);
    };
    this.ovRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.ovChunks.push(ev.data);
    };

    // Draw initial frame synchronously before start() so Frame 0 is never black
    this.drawDualFrame();

    this.rawRecorder.start(250);
    this.ovRecorder.start(250);
    this.startScreen(mimeType);
    this.recording = true;

    // Subscribe directly to SpatialStreamChannel for zero-re-render per-frame trace capture
    let uniqueHandsTick = 0;
    let prevHandsSig = "";
    this.unsubChannel = this.opts.channel.subscribe((frame) => {
      if (!this.recording) return;
      this.lastFrame = frame;
      if (frame.frameSeq === this.lastSeq) return;
      this.lastSeq = frame.frameSeq;
      const sig = (frame.hands ?? [])
        .map((h) => `${h.palmCenter?.x?.toFixed(4) ?? ""},${h.palmCenter?.y?.toFixed(4) ?? ""},${h.pinchDistance?.toFixed(4) ?? ""}`)
        .join("|");
      if (sig && sig !== prevHandsSig) {
        uniqueHandsTick++;
        prevHandsSig = sig;
      }
      const tMs = Math.max(0, performance.now() - this.t0PerfMs);
      const row = serializeFrameToTraceRow(frame, tMs, this.pendingFlag, uniqueHandsTick);
      // The app's own verdicts (core/readout.ts), newest per readout, frame-aligned with this row.
      const readouts = freshReadouts(performance.now());
      if (readouts.length) row.readout = readouts.length === 1 ? readouts[0] : readouts;
      this.pendingFlag = false;
      this.traceRows.push(row);
    });

    const loop = () => {
      if (!this.recording) return;
      this.drawDualFrame();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);

    this.tickTimer = setInterval(() => {
      if (!this.recording) return;
      this.opts.onTick?.(performance.now() - this.t0PerfMs, this.traceRows.length, this.flags.length);
    }, 200);
  }

  private drawDualFrame(): void {
    const rawCtx = this.rawCanvas?.getContext("2d");
    const ovCtx = this.ovCanvas?.getContext("2d");
    if (!rawCtx || !ovCtx) return;

    const w = this.width;
    const h = this.height;
    const camEl = this.resolvePrimaryCameraEl();
    const refs = this.opts.getOverlayRefs();
    const stageEl = this.opts.getStageCanvas?.() ?? null;
    const mirrorX = this.opts.getMirrorX();

    // 1. RAW STREAM: Clean, unmirrored, zero-overlay original camera image
    rawCtx.fillStyle = "#000000";
    rawCtx.fillRect(0, 0, w, h);
    if (camEl) {
      try {
        drawCover(rawCtx, camEl, w, h, false);
      } catch {
        // Ignore transient CORS/not-ready frames
      }
    }

    // 2. OVERLAY STREAM: Exact composited Vision + Gym/Sandbox canvas
    ovCtx.fillStyle = "#05070D";
    ovCtx.fillRect(0, 0, w, h);
    if (camEl) {
      try {
        drawCover(ovCtx, camEl, w, h, mirrorX);
      } catch {
        // ignore
      }
    }
    if (refs?.overlayCanvasEl && refs.overlayCanvasEl.width > 0 && refs.overlayCanvasEl.height > 0) {
      try {
        ovCtx.drawImage(refs.overlayCanvasEl, 0, 0, w, h);
      } catch {
        // ignore
      }
    }
    if (stageEl && stageEl.width > 0 && stageEl.height > 0) {
      try {
        ovCtx.drawImage(stageEl, 0, 0, w, h);
      } catch {
        // ignore
      }
    }

    // Subtle top-right HUD telemetry strip inside overlay recording for instant diff orientation
    const tSec = Math.max(0, (performance.now() - this.t0PerfMs) / 1000);
    const gest = this.lastFrame?.controls?.gesture ?? "idle";
    const ch =
      this.lastFrame?.controls?.diagnostics?.activeChannel ??
      this.lastFrame?.controls?.connection?.channel ??
      "";
    const label = `OVERLAY · ${tSec.toFixed(2)}s · ${gest}${ch ? ` (${ch})` : ""}`;
    ovCtx.save();
    ovCtx.font = "600 13px ui-monospace, SFMono-Regular, Menlo, monospace";
    const tw = ovCtx.measureText(label).width;
    ovCtx.fillStyle = "rgba(6, 8, 14, 0.78)";
    ovCtx.fillRect(w - tw - 24, 12, tw + 14, 24);
    ovCtx.fillStyle = "#6ee7b7";
    ovCtx.fillText(label, w - tw - 17, 28);
    ovCtx.restore();
  }

  flagMoment(note = "flagged glitch"): DualCaptureFlag {
    const tMs = this.recording ? Math.max(0, performance.now() - this.t0PerfMs) : 0;
    const flag: DualCaptureFlag = {
      tMs: Number(tMs.toFixed(1)),
      frameSeq: Math.max(0, this.lastSeq),
      gesture: this.lastFrame?.controls?.gesture ?? "idle",
      note,
    };
    this.flags.push(flag);
    this.pendingFlag = true;
    this.opts.onTick?.(tMs, this.traceRows.length, this.flags.length);
    return flag;
  }

  private startScreen(mimeType: string | undefined): void {
    const stream = this.opts.screenStream;
    this.screenChunks = [];
    this.screenStartPerfMs = null;
    this.screenEndedPerfMs = null;
    const track = stream?.getVideoTracks()[0];
    if (!stream || !track || track.readyState !== "live") return;
    try {
      this.screenRecorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3_000_000 });
    } catch {
      this.screenRecorder = new MediaRecorder(stream);
    }
    this.screenRecorder.onstart = () => {
      if (this.screenStartPerfMs === null) this.screenStartPerfMs = performance.now();
    };
    this.screenRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.screenChunks.push(ev.data);
    };
    // The person can stop sharing from the browser bar; the rest of the recording carries on.
    track.addEventListener("ended", () => {
      if (this.screenEndedPerfMs === null) this.screenEndedPerfMs = performance.now();
    });
    this.screenRecorder.start(250);
  }

  async stop(): Promise<DualCaptureResult> {
    if (!this.recording) {
      throw new Error("Recorder is not active.");
    }
    this.recording = false;
    const stopPerfMs = performance.now();

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.unsubChannel?.();
    this.unsubChannel = null;

    const stopOne = (rec: MediaRecorder | null): Promise<void> =>
      new Promise((resolve) => {
        if (!rec || rec.state === "inactive") {
          resolve();
          return;
        }
        rec.onstop = () => resolve();
        rec.onerror = () => resolve();
        try {
          rec.stop();
        } catch {
          resolve();
        }
      });

    await Promise.all([stopOne(this.rawRecorder), stopOne(this.ovRecorder), stopOne(this.screenRecorder)]);
    const mime = this.rawRecorder?.mimeType || "video/webm";
    const rawBlob = new Blob(this.rawChunks, { type: mime });
    const overlayBlob = new Blob(this.ovChunks, { type: mime });
    const screenTrack = this.opts.screenStream?.getVideoTracks()[0];
    const screenSurface = (screenTrack?.getSettings?.() as { displaySurface?: string } | undefined)?.displaySurface ?? null;
    const screenBlob = this.screenChunks.length ? new Blob(this.screenChunks, { type: this.screenRecorder?.mimeType || mime }) : null;
    this.opts.screenStream?.getTracks().forEach((t) => t.stop());
    this.screenRecorder = null;

    this.rawRecorder = null;
    this.ovRecorder = null;
    this.rawCanvas = null;
    this.ovCanvas = null;

    // Trace and flags on the original video's clock (0 = the recorder's first frame).
    const videoStartOffsetMs = this.videoStartPerfMs === null ? 0 : Math.max(0, this.videoStartPerfMs - this.t0PerfMs);
    const rows = rebaseTraceToVideoStart(this.traceRows, videoStartOffsetMs);
    const flags = this.flags.map((f) => ({ ...f, tMs: Number(Math.max(0, f.tMs - videoStartOffsetMs).toFixed(1)) }));
    const durationMs = Math.max(0, stopPerfMs - this.t0PerfMs - videoStartOffsetMs);
    const traceLines = rows.map((r) => JSON.stringify(r));

    const screenMeta = screenBlob
      ? {
          screenCaptured: true,
          screenSurface,
          // Where screen.*'s first frame sits on the original video's clock (ms; usually a few tens).
          screenStartOffsetMs:
            this.screenStartPerfMs === null || this.videoStartPerfMs === null ? null : Math.round(this.screenStartPerfMs - this.videoStartPerfMs),
          screenEndedEarlyMs:
            this.screenEndedPerfMs === null ? null : Math.round(this.screenEndedPerfMs - (this.videoStartPerfMs ?? this.t0PerfMs)),
        }
      : { screenCaptured: false };
    return {
      rawBlob,
      overlayBlob,
      screenBlob,
      liveTraceJsonl: traceLines.join("\n") + (traceLines.length ? "\n" : ""),
      frameCount: traceLines.length,
      durationMs: Math.round(durationMs),
      width: this.width,
      height: this.height,
      flags,
      meta: {
        ...this.opts.meta,
        t0EpochMs: this.t0EpochMs + videoStartOffsetMs,
        videoStartOffsetMs: Math.round(videoStartOffsetMs),
        durationMs: Math.round(durationMs),
        width: this.width,
        height: this.height,
        mirrorX: this.opts.getMirrorX(),
        traceFrames: traceLines.length,
        userFlags: flags,
        ...screenMeta,
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.recording) {
      void this.stop().catch(() => {});
    }
  }
}

/**
 * Ask the browser for the screen the person is looking at (Chrome offers this tab first). Call it from the
 * Record click itself (browsers require a user gesture); null if refused or unsupported.
 */
export async function requestScreenCapture(): Promise<MediaStream | null> {
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  if (!md?.getDisplayMedia) return null;
  try {
    return await md.getDisplayMedia({
      video: { frameRate: 30 },
      audio: false,
      // Chrome: put the current tab first and allow picking it.
      preferCurrentTab: true,
      selfBrowserSurface: "include",
    } as DisplayMediaStreamOptions);
  } catch {
    return null;
  }
}
