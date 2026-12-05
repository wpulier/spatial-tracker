import type { MutableSpatialStreamChannel } from "../../channel";
import { extractNativeAneCameraTasks } from "../../processors/lane-scheduler";
import {
  DEFAULT_TRACKER_CONFIG,
  type AbcMethodMetrics,
  type AbcSlotId,
  type ArenaHitContext,
  type CategoryId,
  type RecordedScenarioId,
  type RouterEngineDescriptor,
  type RouterSlotConfig,
  type SpatialCalibrationConfig,
  type SpatialLayerVisibility,
  type SpatialTrackerConfig,
  type TrackerSourceKind,
} from "../../protocol";
import type { SpatialTrackerServiceClient, TrackerServiceHealth } from "../../sources/backend-client";
import {
  TrackerPhoneQrReceiver,
  type TrackerPhoneQrSnapshot,
} from "../../sources/phone-qr-source";
import {
  BUILTIN_RECORDED_SCENARIOS,
  recordWebcamVideoClip,
} from "../../sources/recorded-video-source";
import {
  listVideoInputDevices,
  startWebcamStream,
  stopMediaStream,
  type WebcamDeviceOption,
} from "../../sources/webcam-source";
import { WebAudioVadSource } from "../../sources/webaudio-vad-source";
import { writeStoredConfig } from "../config-storage";
import {
  EMPTY_TELEMETRY_SUMMARY,
  type DomainCoverageEntry,
  type PipelineTelemetryUpdate,
  type SpatialRuntimePipeline,
  type SpatialTrackerTelemetrySummary,
} from "../frame-pipeline";
import type { ConnectionController } from "./connection-controller";
import type { ProjectsDefaultsController } from "./projects-defaults-controller";
import { deriveBlackmagicSourceLabel, EMPTY_PHONE_QR } from "./types";

export interface CameraSourceHost {
  readonly channel: MutableSpatialStreamChannel;
  readonly serviceClient: SpatialTrackerServiceClient;
  readonly signalingUrl: string;
  readonly phoneJoinPath: string;
  readonly projectsDefaults: ProjectsDefaultsController;
  readonly connection: ConnectionController;
  getPipeline: () => SpatialRuntimePipeline;
  onStopLabCleanup: () => void;
  onAbcMetricsFromPipeline: (metrics: Record<AbcSlotId, AbcMethodMetrics> | null) => void;
  notify: () => void;
}

/**
 * Headless controller managing camera/video sources (Webcam, Blackmagic SRT `&role=infer`,
 * Native ANE 60fps, Phone QR WebRTC, Recorded/Uploaded/Captured Video, Synthetic, SSE),
 * Audio VAD, Neutral Calibration, Requested Signals, and Router/Layer/Calibration mutations.
 */
export class CameraSourceController {
  public running = false;
  public videoStream: MediaStream | null = null;
  public previewSource: HTMLVideoElement | HTMLCanvasElement | null = null;
  public sourceLabel: string | null = null;
  public error: string | null = null;
  public webcamDevices: WebcamDeviceOption[] = [];
  public selectedWebcamId = "";
  public phoneQr: TrackerPhoneQrSnapshot = EMPTY_PHONE_QR;

  public browserRuntimeStatuses: Record<
    string,
    { status: RouterEngineDescriptor["status"]; detail: string; avgLatencyMs: number | null }
  > = {};
  public summary: SpatialTrackerTelemetrySummary = EMPTY_TELEMETRY_SUMMARY;
  public recordingClip = false;
  public recordedFramesCount = 0;
  public replayingClip = false;

  public recordedScenario: RecordedScenarioId = "viewport-navigation";
  public playbackPlaying = true;
  public playbackTimeSec = 0;
  public playbackDurationSec = 12;
  public playbackSpeed: 0.5 | 1 | 1.5 = 1;
  public playbackLoop = true;
  public videoEnded = false;
  public recordedPhaseLabel: string | null = null;
  public uploadedVideoName: string | null = null;
  public activeVaultClipId: string | null = null;
  public activeVaultTraceUrl: string | null = null;
  public capturedClipReady = false;
  public capturingVideoClip = false;

  public audioVadActive = false;
  public audioVadError: string | null = null;
  public requestedSignals: readonly string[] = [];
  public manualRequestedSignals: readonly string[] = [];
  public testedDomains: Record<string, DomainCoverageEntry> = {};
  public neutralCalibrating = false;
  public neutralCalibrated = false;
  public neutralCalibrationProgress = 0;

  private phoneQrReceiver: TrackerPhoneQrReceiver | null = null;
  private uploadedVideoUrl: string | null = null;
  private uploadedVideoUrlOwned = false;
  private capturedVideoUrl: string | null = null;
  private ownedClipStream: MediaStream | null = null;
  private clipRecordAbort: AbortController | null = null;
  private startSeq = 0;
  private disposed = false;
  private browserStatusesSig = "";
  private nativeAneSig = "";
  private nativeAneTimer: ReturnType<typeof setTimeout> | null = null;
  private manualSignalsSet = new Set<string>();
  private autoSignalsMap = new Map<string, readonly string[]>();

  private activeHeadlessBmKey = "";
  private activeHeadlessBmImg: HTMLImageElement | null = null;

  constructor(private readonly host: CameraSourceHost) {}

  onMount(): void {
    this.disposed = false;
  }

  setSourceLabel(label: string | null): void {
    if (this.sourceLabel === label) return;
    this.sourceLabel = label;
    this.host.notify();
  }

  setError(err: string | null): void {
    if (this.error === err) return;
    this.error = err;
    this.host.notify();
  }

  setTestedDomains(domains: Record<string, DomainCoverageEntry>): void {
    this.testedDomains = domains;
    this.host.notify();
  }

  handleTelemetry(u: PipelineTelemetryUpdate): void {
    this.summary = u.summary;

    const bsSig = Object.entries(u.browserStatuses)
      .map(([id, s]) => `${id}:${s.status}:${s.avgLatencyMs != null ? Math.round(s.avgLatencyMs) : ""}`)
      .join("|");
    if (bsSig !== this.browserStatusesSig) {
      this.browserStatusesSig = bsSig;
      this.browserRuntimeStatuses = u.browserStatuses;
    }

    if (this.host.projectsDefaults.config.sourceKind === "recorded-video") {
      this.playbackTimeSec = u.playbackTimeSec;
      this.playbackDurationSec = u.playbackDurationSec;
      if (u.recordedPhaseLabel !== null) {
        this.recordedPhaseLabel = u.recordedPhaseLabel;
      }
    }

    this.host.onAbcMetricsFromPipeline(u.abcMetrics);

    if (u.testedDomains) {
      this.testedDomains = u.testedDomains;
    }
    this.neutralCalibrating = u.neutralCalibrating;
    this.neutralCalibrated = u.neutralCalibrated;
    this.neutralCalibrationProgress = u.neutralCalibrationProgress;
    if (u.recordingClipFinishedCount !== undefined) {
      this.recordingClip = false;
      this.recordedFramesCount = u.recordingClipFinishedCount;
    }
    this.host.notify();
  }

  reconcileHeadlessBlackmagicImage(): void {
    const cfg = this.host.projectsDefaults.config;
    const bmLive = this.host.connection.getBlackmagicLive();
    const shouldAttach =
      this.running &&
      cfg.sourceKind === "blackmagic" &&
      bmLive &&
      typeof Image !== "undefined";

    const nextKey = shouldAttach ? `bm:${this.host.connection.mjpegNonce}` : "";
    if (nextKey === this.activeHeadlessBmKey) return;

    this.detachHeadlessBlackmagicImage();
    this.activeHeadlessBmKey = nextKey;

    if (!shouldAttach) return;

    const p = this.host.getPipeline();
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onerror = () => {
      this.host.connection.refreshBlackmagicStream();
    };
    img.src = this.host.serviceClient.videoStreamUrl(this.host.connection.mjpegNonce, "infer");
    this.activeHeadlessBmImg = img;
    p.headlessImg = img;
  }

  private detachHeadlessBlackmagicImage(): void {
    const img = this.activeHeadlessBmImg;
    if (img) {
      img.onerror = null;
      img.src = "";
      const p = this.host.getPipeline();
      if (p.headlessImg === img) {
        p.headlessImg = null;
      }
      this.activeHeadlessBmImg = null;
    }
    this.activeHeadlessBmKey = "";
  }

  scheduleNativeAneReconfig(): void {
    const cfg = this.host.projectsDefaults.config;
    if (!this.running || cfg.sourceKind !== "native-ane") return;
    if (!this.host.connection.serviceHealth?.ok || typeof window === "undefined") return;
    if (this.nativeAneTimer !== null) clearTimeout(this.nativeAneTimer);
    this.nativeAneTimer = setTimeout(() => {
      this.nativeAneTimer = null;
      const liveCfg = this.host.projectsDefaults.config;
      const { tasks, signature } = extractNativeAneCameraTasks(liveCfg);
      const sigPart = [...this.requestedSignals].sort().join(",");
      const nextSig = `${signature}|${liveCfg.calibration.mirrorX ? "m1" : "m0"}|${sigPart}`;
      if (nextSig === this.nativeAneSig) return;
      this.nativeAneSig = nextSig;
      void this.host.serviceClient
        .startNativeCamera({
          tasks: tasks.length > 0 ? tasks : ["hands"],
          mirrorX: liveCfg.calibration.mirrorX,
          requestedSignals: [...this.requestedSignals],
        })
        .catch(() => {
          this.nativeAneSig = "";
        });
    }, 180);
  }

  private attachHeadlessStream(stream: MediaStream | null): void {
    this.videoStream = stream;
    if (typeof document === "undefined") return;
    const p = this.host.getPipeline();
    if (stream) {
      if (!p.headlessVideo) {
        const vid = document.createElement("video");
        vid.muted = true;
        vid.playsInline = true;
        vid.autoplay = true;
        p.headlessVideo = vid;
      }
      p.headlessVideo.srcObject = stream;
      void p.headlessVideo.play().catch(() => {});
    } else if (p.headlessVideo) {
      p.headlessVideo.srcObject = null;
    }
  }

  private pauseRecordedVideo(): void {
    try {
      this.host.getPipeline().recordedVideoEl?.pause();
    } catch {
      // ignore
    }
  }

  stop(): void {
    this.startSeq += 1;
    this.host.onStopLabCleanup();
    this.running = false;
    const p = this.host.getPipeline();
    p.stopLoop();
    p.disconnectSse();

    const cfg = this.host.projectsDefaults.config;
    if (cfg.sourceKind === "native-ane" && this.host.connection.serviceHealth?.ok) {
      void this.host.serviceClient.stopNativeCamera().catch(() => {});
    }
    if (cfg.sourceKind === "blackmagic" && this.host.connection.serviceHealth?.ok) {
      void this.host.serviceClient.setBlackmagicActive(false).catch(() => {});
    }
    stopMediaStream(this.videoStream);
    this.attachHeadlessStream(null);
    this.pauseRecordedVideo();
    this.previewSource = null;
    this.phoneQrReceiver?.stop(false);
    this.detachHeadlessBlackmagicImage();
    if (p.headlessImg) {
      p.headlessImg.src = "";
      p.headlessImg = null;
    }
    p.replayingClip = false;
    this.replayingClip = false;
    p.recordingClip = false;
    this.recordingClip = false;
    this.sourceLabel = null;
    this.recordedPhaseLabel = null;
    p.flushAllCategories();
    if (this.nativeAneTimer !== null) {
      clearTimeout(this.nativeAneTimer);
      this.nativeAneTimer = null;
    }
    this.nativeAneSig = "";
    p.audioVad?.stop();
    this.audioVadActive = false;
    this.host.channel.reset();
    this.summary = EMPTY_TELEMETRY_SUMMARY;
    this.host.connection.syncRuntimeSideEffects();
    this.host.notify();
  }

  async start(overrideSource?: TrackerSourceKind): Promise<void> {
    if (this.disposed) return;
    const mySeq = ++this.startSeq;
    const targetSource = overrideSource ?? this.host.projectsDefaults.config.sourceKind;
    if (overrideSource && overrideSource !== this.host.projectsDefaults.config.sourceKind) {
      this.host.projectsDefaults.persistStoredConfig((prev) => ({
        ...prev,
        sourceKind: overrideSource,
      }));
    }
    if (targetSource !== "recorded-video") {
      this.activeVaultClipId = null;
      this.activeVaultTraceUrl = null;
    }
    this.error = null;
    this.host.getPipeline().stopLoop();
    this.host.notify();

    const router = await this.host.getPipeline().ensureBrowserRouterLoaded();
    if (this.disposed || mySeq !== this.startSeq) return;
    this.browserRuntimeStatuses = router.getRuntimeStatuses();
    this.host.notify();

    const curHealth = this.host.connection.serviceHealth;
    if (targetSource !== "native-ane" && curHealth?.nativeCamera?.active) {
      void this.host.serviceClient.stopNativeCamera().catch(() => {});
    }
    if (targetSource !== "blackmagic" && curHealth?.ok && curHealth.blackmagicActive) {
      void this.host.serviceClient.setBlackmagicActive(false).catch(() => {});
    }

    if (
      this.host.connection.standalone &&
      (targetSource === "native-ane" || targetSource === "blackmagic" || targetSource === "backend-stream")
    ) {
      this.running = false;
      this.sourceLabel = null;
      this.error = `Source "${targetSource}" requires the local Spatial Tracker Hub and is unavailable in standalone browser mode.`;
      this.host.notify();
      return;
    }

    if (targetSource === "native-ane") {
      stopMediaStream(this.videoStream);
      this.attachHeadlessStream(null);
      this.pauseRecordedVideo();
      this.previewSource = null;
      this.phoneQrReceiver?.stop(false);
      const h = await this.host.connection.probeService();
      if (this.disposed || mySeq !== this.startSeq) return;
      if (!h?.ok) {
        this.running = false;
        this.sourceLabel = null;
        this.error = "Local Spatial Router (:8770) is offline. Run `make` to enable Native 60fps ANE.";
        this.host.connection.syncRuntimeSideEffects();
        this.host.notify();
        return;
      }
      const cfg = this.host.projectsDefaults.config;
      const { tasks } = extractNativeAneCameraTasks(cfg);
      const activeTasks = tasks.length > 0 ? tasks : ["hands"];
      const sigPart = [...this.requestedSignals].sort().join(",");
      this.nativeAneSig = `${activeTasks.join(",")}|${cfg.calibration.mirrorX ? "m1" : "m0"}|${sigPart}`;
      try {
        const camRes = await this.host.serviceClient.startNativeCamera({
          tasks: activeTasks,
          mirrorX: cfg.calibration.mirrorX,
          requestedSignals: [...this.requestedSignals],
        });
        if (this.disposed || mySeq !== this.startSeq) {
          void this.host.serviceClient.stopNativeCamera().catch(() => {});
          return;
        }
        if (!camRes.ok) throw new Error(camRes.error || "Could not start Native ANE camera.");
        this.host.connection.bumpMjpegNonce();
        this.host.getPipeline().connectSse();
        this.sourceLabel = `Native ANE 60fps · ${camRes.deviceName || "Mac Camera"}`;
        this.running = true;
        this.host.getPipeline().startLoop();
      } catch (err) {
        this.nativeAneSig = "";
        if (this.disposed || mySeq !== this.startSeq) return;
        this.running = false;
        this.sourceLabel = null;
        this.error = err instanceof Error ? err.message : "Native ANE camera permission denied.";
      }
      this.host.connection.syncRuntimeSideEffects();
      this.host.notify();
      return;
    }

    if (targetSource === "synthetic") {
      stopMediaStream(this.videoStream);
      this.attachHeadlessStream(null);
      this.pauseRecordedVideo();
      this.previewSource = null;
      this.phoneQrReceiver?.stop(false);
      const gen = await this.host.getPipeline().ensureSyntheticLoaded();
      if (this.disposed || mySeq !== this.startSeq) return;
      gen.reset();
      this.sourceLabel = "Synthetic Multi-Modality Signal";
      this.running = true;
      this.host.getPipeline().startLoop();
      this.host.connection.syncRuntimeSideEffects();
      this.host.notify();
      return;
    }

    if (targetSource === "recorded-video") {
      stopMediaStream(this.videoStream);
      this.attachHeadlessStream(null);
      this.phoneQrReceiver?.stop(false);
      const p = this.host.getPipeline();
      const scenId = p.recordedScenario;
      const isFileClip = scenId === "uploaded" || scenId === "captured";
      const clipUrl = scenId === "uploaded" ? this.uploadedVideoUrl : this.capturedVideoUrl;
      if (isFileClip && clipUrl && typeof document !== "undefined") {
        this.pauseRecordedVideo();
        const vid = document.createElement("video");
        vid.crossOrigin = "anonymous";
        vid.muted = true;
        vid.playsInline = true;
        vid.loop = p.playbackLoop;
        vid.playbackRate = p.playbackSpeed;
        vid.preload = "auto";
        vid.src = clipUrl;
        this.videoEnded = false;
        vid.onloadedmetadata = () => {
          if (this.disposed || mySeq !== this.startSeq) return;
          if (Number.isFinite(vid.duration) && vid.duration > 0) {
            p.playbackDurationSec = vid.duration;
            this.playbackDurationSec = vid.duration;
            this.host.notify();
          }
        };
        vid.onended = () => {
          if (this.disposed || mySeq !== this.startSeq) return;
          if (!vid.loop) {
            this.videoEnded = true;
            this.playbackPlaying = false;
            p.playbackPlaying = false;
            this.host.notify();
          }
        };
        p.recordedVideoEl = vid;
        p.recordedVideoFrameSeq = 0;
        p.forceNextRecordedFrame = true;
        const vidWithRvfc = vid as HTMLVideoElement & {
          requestVideoFrameCallback?: (cb: () => void) => number;
        };
        if (typeof vidWithRvfc.requestVideoFrameCallback === "function") {
          const onVideoFrame = () => {
            if (this.disposed || mySeq !== this.startSeq || p.recordedVideoEl !== vid) return;
            p.recordedVideoFrameSeq += 1;
            vidWithRvfc.requestVideoFrameCallback?.(onVideoFrame);
          };
          vidWithRvfc.requestVideoFrameCallback(onVideoFrame);
        }
        this.previewSource = vid;
        p.playbackPlaying = true;
        this.playbackPlaying = true;
        await vid.play().catch(() => {});
        if (this.disposed || mySeq !== this.startSeq) {
          vid.pause();
          vid.removeAttribute("src");
          return;
        }
        this.sourceLabel =
          scenId === "uploaded"
            ? `Sim Clip · ${this.uploadedVideoName ?? "Uploaded"}`
            : "Real Webcam Clip (6s)";
      } else {
        this.pauseRecordedVideo();
        if (isFileClip) {
          p.recordedScenario = "viewport-navigation";
          this.recordedScenario = "viewport-navigation";
        }
        if (!p.recordedCanvas && typeof document !== "undefined") {
          p.recordedCanvas = document.createElement("canvas");
        }
        const meta =
          BUILTIN_RECORDED_SCENARIOS.find((s) => s.id === p.recordedScenario) ??
          BUILTIN_RECORDED_SCENARIOS[0];
        p.playbackDurationSec = meta.durationSec;
        this.playbackDurationSec = meta.durationSec;
        p.playbackPlaying = true;
        this.playbackPlaying = true;
        this.previewSource = p.recordedCanvas;
        this.sourceLabel = `Demo Clip · ${meta.title}`;
      }
      this.running = true;
      p.startLoop();
      this.host.connection.syncRuntimeSideEffects();
      this.host.notify();
      return;
    }

    if (targetSource === "webcam") {
      stopMediaStream(this.videoStream);
      this.attachHeadlessStream(null);
      this.pauseRecordedVideo();
      this.previewSource = null;
      this.phoneQrReceiver?.stop(false);
      try {
        const res = await startWebcamStream(this.selectedWebcamId || undefined);
        if (this.disposed || mySeq !== this.startSeq) {
          stopMediaStream(res.stream);
          return;
        }
        this.attachHeadlessStream(res.stream);
        this.webcamDevices = res.devices;
        this.selectedWebcamId = res.deviceId;
        this.sourceLabel = res.label;
        this.running = true;
        this.host.getPipeline().startLoop();
      } catch (err) {
        if (this.disposed || mySeq !== this.startSeq) return;
        this.running = false;
        this.sourceLabel = null;
        this.error = err instanceof Error ? err.message : "Camera permission denied or unavailable.";
      }
      this.host.connection.syncRuntimeSideEffects();
      this.host.notify();
      return;
    }

    if (targetSource === "phone-qr") {
      stopMediaStream(this.videoStream);
      this.attachHeadlessStream(null);
      this.pauseRecordedVideo();
      this.previewSource = null;
      if (!this.phoneQrReceiver) {
        this.phoneQrReceiver = new TrackerPhoneQrReceiver(
          this.host.signalingUrl,
          this.host.phoneJoinPath,
          (snap) => {
            if (this.disposed) {
              if (snap.stream) stopMediaStream(snap.stream);
              return;
            }
            this.phoneQr = snap;
            if (snap.stream && snap.stream !== this.videoStream) {
              this.attachHeadlessStream(snap.stream);
              this.sourceLabel = snap.label || "Phone Camera QR";
            } else if (!snap.stream && this.videoStream) {
              this.attachHeadlessStream(null);
            }
            if (snap.error) this.error = snap.error;
            this.host.notify();
          },
        );
      }
      const receiver = this.phoneQrReceiver;
      await receiver.start(false);
      if (this.disposed || mySeq !== this.startSeq || this.phoneQrReceiver !== receiver) {
        receiver.dispose();
        return;
      }
      this.sourceLabel = "Phone Camera QR";
      this.running = true;
      this.host.getPipeline().startLoop();
      this.host.connection.syncRuntimeSideEffects();
      this.host.notify();
      return;
    }

    if (targetSource === "blackmagic") {
      stopMediaStream(this.videoStream);
      this.attachHeadlessStream(null);
      this.pauseRecordedVideo();
      this.previewSource = null;
      this.phoneQrReceiver?.stop(false);
      this.host.getPipeline().disconnectSse();
      this.host.connection.setBlackmagicError(null);
      this.host.connection.setBlackmagicNote(null);
      this.running = true;
      this.sourceLabel = "Blackmagic · Connecting…";
      this.host.getPipeline().startLoop();
      this.host.connection.syncRuntimeSideEffects();
      this.host.notify();

      let h: TrackerServiceHealth | null = await this.host.connection.probeService();
      if (this.disposed || mySeq !== this.startSeq) return;
      if (!h?.ok && this.host.connection.getMonitorLocalSupported()) {
        h = await this.host.connection.startLocalServiceAndProbe();
        if (this.disposed || mySeq !== this.startSeq) return;
      }
      if (!h?.ok) {
        this.sourceLabel = "Blackmagic · Offline";
        this.host.connection.syncRuntimeSideEffects();
        this.host.notify();
        return;
      }
      this.sourceLabel = deriveBlackmagicSourceLabel(h, null);
      this.host.connection.syncRuntimeSideEffects();
      this.host.notify();
      void this.host.serviceClient.setBlackmagicActive(true).catch(() => {});
      if (h.cameraLive) {
        this.host.connection.bumpMjpegNonce();
      } else {
        this.host.connection.setBlackmagicBusy(true);
        void this.host.serviceClient
          .discoverPhone()
          .then((disc) => {
            if (!this.host.connection.isMounted() || mySeq !== this.startSeq) return;
            if (disc.doctor) this.host.connection.setBlackmagicDoctor(disc.doctor);
            if (disc.doctor?.live) this.host.connection.bumpMjpegNonce();
            this.sourceLabel = deriveBlackmagicSourceLabel(
              this.host.connection.serviceHealth,
              disc.doctor ?? null,
            );
            this.host.notify();
          })
          .catch((err) => {
            if (this.host.connection.isMounted() && mySeq === this.startSeq) {
              this.host.connection.setBlackmagicError(
                err instanceof Error ? err.message : "Discovery error",
              );
            }
          })
          .finally(() => {
            if (this.host.connection.isMounted()) {
              this.host.connection.setBlackmagicBusy(false);
            }
          });
      }
      return;
    }

    if (targetSource === "backend-stream") {
      stopMediaStream(this.videoStream);
      this.attachHeadlessStream(null);
      this.pauseRecordedVideo();
      this.previewSource = null;
      this.phoneQrReceiver?.stop(false);
      void this.host.connection.probeService();
      this.host.getPipeline().connectSse();
      this.sourceLabel = "Local Router SSE (:8770)";
      this.running = true;
      this.host.getPipeline().startLoop();
      this.host.connection.syncRuntimeSideEffects();
      this.host.notify();
    }
  }

  async smartStart(): Promise<void> {
    if (this.running || this.disposed) return;
    const preSeq = this.startSeq;
    const preferred = this.host.projectsDefaults.config.sourceKind;
    if (this.host.connection.standalone) {
      if (preferred === "recorded-video" || preferred === "synthetic" || preferred === "phone-qr") {
        await this.start(preferred);
        return;
      }
      await this.start("webcam");
      return;
    }
    if (
      preferred === "blackmagic" ||
      preferred === "phone-qr" ||
      preferred === "recorded-video" ||
      preferred === "synthetic"
    ) {
      await this.start(preferred);
      return;
    }
    const h = await this.host.connection.probeService();
    if (this.disposed || preSeq !== this.startSeq) return;
    if (preferred === "native-ane" && h?.ok) {
      await this.start("native-ane");
      return;
    }
    if (h?.ok && h.cameraLive) {
      await this.start("blackmagic");
      return;
    }
    await this.start("webcam");
  }

  async setSourceKind(next: TrackerSourceKind): Promise<void> {
    this.host.projectsDefaults.persistStoredConfig((prev) => ({ ...prev, sourceKind: next }));
    if (this.running && !this.disposed) await this.start(next);
  }

  async refreshWebcamDevices(): Promise<void> {
    const devs = await listVideoInputDevices();
    if (this.disposed) return;
    this.webcamDevices = devs;
    this.host.notify();
  }

  async selectWebcamDevice(deviceId: string): Promise<void> {
    this.selectedWebcamId = deviceId;
    this.host.notify();
    if (this.running && !this.disposed && this.host.projectsDefaults.config.sourceKind === "webcam") {
      const mySeq = ++this.startSeq;
      try {
        stopMediaStream(this.videoStream);
        const res = await startWebcamStream(deviceId);
        if (this.disposed || mySeq !== this.startSeq) {
          stopMediaStream(res.stream);
          return;
        }
        this.attachHeadlessStream(res.stream);
        this.webcamDevices = res.devices;
        this.sourceLabel = res.label;
      } catch (err) {
        if (this.disposed || mySeq !== this.startSeq) return;
        this.error = err instanceof Error ? err.message : "Could not switch camera.";
      }
      this.host.notify();
    }
  }

  async startPhoneQrRoom(forceNew = false): Promise<void> {
    if (this.disposed) return;
    const mySeq = this.startSeq;
    if (!this.phoneQrReceiver) {
      this.phoneQrReceiver = new TrackerPhoneQrReceiver(
        this.host.signalingUrl,
        this.host.phoneJoinPath,
        (snap) => {
          if (this.disposed) {
            if (snap.stream) stopMediaStream(snap.stream);
            return;
          }
          this.phoneQr = snap;
          if (snap.stream && snap.stream !== this.videoStream) {
            this.attachHeadlessStream(snap.stream);
            this.sourceLabel = snap.label || "Phone Camera QR";
          }
          this.host.notify();
        },
      );
    }
    const receiver = this.phoneQrReceiver;
    await receiver.start(forceNew);
    if (this.disposed || mySeq !== this.startSeq || this.phoneQrReceiver !== receiver) {
      receiver.dispose();
    }
  }

  // Router / Layers / Calibration Compatibility Mutations
  updateSlot(modality: CategoryId, patch: Partial<RouterSlotConfig>): void {
    const pd = this.host.projectsDefaults;
    if (pd.session.mode !== "consumer") {
      const prev = pd.session;
      const curSlot = prev.router[modality] ?? {
        enabled: false,
        primaryEngineId: pd.defaults.categoryDefaults[modality] ?? "",
        fallbackEngineId: null,
        compareEngineId: null,
      };
      const nextSlot = { ...curSlot, ...patch };
      pd.commitSession({ ...prev, router: { ...prev.router, [modality]: nextSlot } });
    } else {
      if (patch.primaryEngineId) {
        pd.setCategoryDefault(modality, patch.primaryEngineId);
      }
      pd.persistStoredConfig((prev) => ({
        ...prev,
        router: {
          ...prev.router,
          [modality]: {
            ...(prev.router[modality] ?? {
              enabled: false,
              primaryEngineId: "",
              fallbackEngineId: null,
              compareEngineId: null,
            }),
            ...patch,
          },
        },
      }));
    }
    if (patch.primaryEngineId || patch.enabled !== undefined) {
      const finalEnabled = patch.enabled ?? pd.config.router[modality]?.enabled ?? false;
      if (!finalEnabled) {
        this.host.getPipeline().flushAndDisableCategory(modality);
      } else {
        this.host
          .getPipeline()
          .flushAndSwitchCategory(
            modality,
            patch.primaryEngineId ?? pd.config.router[modality]?.primaryEngineId ?? "",
          );
      }
      this.scheduleNativeAneReconfig();
    }
    if (this.host.connection.serviceHealth?.ok) {
      void this.host.serviceClient.updateRouter({ routing: { [modality]: patch } }).catch(() => {});
    }
  }

  updateRouterBatch(routingPatch: Record<string, Partial<RouterSlotConfig> | undefined>): void {
    const pd = this.host.projectsDefaults;
    if (pd.session.mode !== "consumer") {
      const prev = pd.session;
      const nextRouter = { ...prev.router };
      for (const [cat, p] of Object.entries(routingPatch)) {
        if (!p) continue;
        const cur = nextRouter[cat] ?? {
          enabled: false,
          primaryEngineId: pd.defaults.categoryDefaults[cat] ?? "",
          fallbackEngineId: null,
          compareEngineId: null,
        };
        nextRouter[cat] = { ...cur, ...p };
      }
      pd.commitSession({ ...prev, router: nextRouter });
    } else {
      pd.persistStoredConfig((prev) => {
        const nextRouter = { ...prev.router };
        for (const [cat, p] of Object.entries(routingPatch)) {
          if (!p) continue;
          nextRouter[cat] = {
            ...(nextRouter[cat] ?? {
              enabled: false,
              primaryEngineId: "",
              fallbackEngineId: null,
              compareEngineId: null,
            }),
            ...p,
          };
        }
        return { ...prev, router: nextRouter };
      });
    }
    for (const [cat, p] of Object.entries(routingPatch)) {
      if (!p) continue;
      const finalEnabled = p.enabled ?? pd.config.router[cat]?.enabled ?? false;
      if (!finalEnabled) {
        this.host.getPipeline().flushAndDisableCategory(cat);
      } else {
        this.host
          .getPipeline()
          .flushAndSwitchCategory(cat, p.primaryEngineId ?? pd.config.router[cat]?.primaryEngineId ?? "");
      }
    }
    this.scheduleNativeAneReconfig();
  }

  updateLayers(patch: Partial<SpatialLayerVisibility>): void {
    const pd = this.host.projectsDefaults;
    if (pd.session.mode !== "consumer") {
      pd.commitSession({ ...pd.session, layers: { ...pd.session.layers, ...patch } });
    }
    pd.persistStoredConfig((prev) => ({ ...prev, layers: { ...prev.layers, ...patch } }));
  }

  toggleLayer(layer: keyof SpatialLayerVisibility): void {
    this.updateLayers({ [layer]: !this.host.projectsDefaults.config.layers[layer] });
  }

  updateCalibration(patch: Partial<SpatialCalibrationConfig>): void {
    const pd = this.host.projectsDefaults;
    if (pd.session.mode !== "consumer") {
      pd.commitSession({ ...pd.session, calibration: { ...pd.session.calibration, ...patch } });
    }
    pd.persistStoredConfig((prev) => ({ ...prev, calibration: { ...prev.calibration, ...patch } }));
    if (patch.openVocabPrompts !== undefined) {
      this.host.getPipeline().flushCategoryForConfigChange("objects", "Encoding custom prompts…");
    }
    if (patch.edgeThreshold !== undefined) {
      this.host.getPipeline().flushCategoryForConfigChange("geometry");
    }
    if (patch.mirrorX !== undefined) this.scheduleNativeAneReconfig();
    if (this.host.connection.serviceHealth?.ok) {
      void this.host.serviceClient
        .updateRouter({
          mirrorX: patch.mirrorX,
          edgeThreshold: patch.edgeThreshold,
          darkRoomBoost: patch.darkRoomBoost,
          openVocabPrompts: patch.openVocabPrompts,
          vlmPrompt: patch.vlmPrompt,
          operatorLockMode: patch.operatorLockMode,
          pinnedSubjectId: patch.pinnedSubjectId,
        })
        .catch(() => {});
    }
  }

  resetConfig(): void {
    writeStoredConfig(DEFAULT_TRACKER_CONFIG);
    this.host.projectsDefaults.resetDefaults();
  }

  // Recorded Video Deck & Clip Recording
  startClipRecording(): void {
    const p = this.host.getPipeline();
    p.recordedClip = [];
    p.recordingClip = true;
    this.recordingClip = true;
    this.recordedFramesCount = 0;
    this.host.notify();
  }

  stopClipRecording(): void {
    const p = this.host.getPipeline();
    p.recordingClip = false;
    this.recordingClip = false;
    this.recordedFramesCount = p.recordedClip.length;
    this.host.notify();
  }

  toggleClipReplay(): void {
    const p = this.host.getPipeline();
    if (p.recordedClip.length === 0) return;
    p.replayingClip = !p.replayingClip;
    p.replayIndex = 0;
    this.replayingClip = p.replayingClip;
    this.host.notify();
  }

  async selectRecordedScenario(id: RecordedScenarioId): Promise<void> {
    const p = this.host.getPipeline();
    p.recordedScenario = id;
    this.recordedScenario = id;
    p.playbackTimeSec = 0;
    this.playbackTimeSec = 0;
    this.host.notify();
    await this.start("recorded-video");
  }

  setPlaybackPlaying(playing: boolean): void {
    const p = this.host.getPipeline();
    p.playbackPlaying = playing;
    this.playbackPlaying = playing;
    if (playing) this.videoEnded = false;
    if (p.recordedVideoEl) {
      if (playing) void p.recordedVideoEl.play().catch(() => {});
      else p.recordedVideoEl.pause();
    }
    this.host.notify();
  }

  seekPlayback(timeSec: number): void {
    const p = this.host.getPipeline();
    const clamped = Math.max(0, Math.min(p.playbackDurationSec, timeSec));
    p.playbackTimeSec = clamped;
    this.playbackTimeSec = clamped;
    this.videoEnded = false;
    p.forceNextRecordedFrame = true;
    if (p.recordedVideoEl) {
      try {
        p.recordedVideoEl.currentTime = clamped;
      } catch {
        // ignore
      }
    }
    this.host.notify();
  }

  restartPlayback(): void {
    this.seekPlayback(0);
    this.setPlaybackPlaying(true);
  }

  setPlaybackSpeed(speed: 0.5 | 1 | 1.5): void {
    const p = this.host.getPipeline();
    p.playbackSpeed = speed;
    this.playbackSpeed = speed;
    if (p.recordedVideoEl) p.recordedVideoEl.playbackRate = speed;
    this.host.notify();
  }

  setPlaybackLoop(loop: boolean): void {
    const p = this.host.getPipeline();
    p.playbackLoop = loop;
    this.playbackLoop = loop;
    if (p.recordedVideoEl) p.recordedVideoEl.loop = loop;
    this.host.notify();
  }

  async loadUploadedVideoFile(file: File): Promise<void> {
    if (this.uploadedVideoUrl && this.uploadedVideoUrlOwned) {
      URL.revokeObjectURL(this.uploadedVideoUrl);
    }
    this.activeVaultClipId = null;
    this.activeVaultTraceUrl = null;
    this.uploadedVideoUrl = URL.createObjectURL(file);
    this.uploadedVideoUrlOwned = true;
    this.uploadedVideoName = file.name;
    this.videoEnded = false;
    this.host.notify();
    await this.selectRecordedScenario("uploaded");
  }

  async loadVaultClip(opts: {
    clipId: string;
    videoUrl: string;
    title?: string;
    traceUrl?: string | null;
    loop?: boolean;
    playbackRate?: 0.5 | 1 | 1.5;
    autoPlay?: boolean;
  }): Promise<void> {
    await this.loadVideoUrlInternal(opts.videoUrl, opts.title ?? opts.clipId, {
      loop: opts.loop ?? true,
      playbackRate: opts.playbackRate ?? 1,
      autoPlay: opts.autoPlay ?? true,
      vaultClipId: opts.clipId,
      vaultTraceUrl: opts.traceUrl ?? null,
    });
  }

  async loadVideoUrl(
    url: string,
    name?: string,
    opts?: { loop?: boolean; playbackRate?: 0.5 | 1 | 1.5; autoPlay?: boolean },
  ): Promise<void> {
    await this.loadVideoUrlInternal(url, name, {
      ...opts,
      vaultClipId: null,
      vaultTraceUrl: null,
    });
  }

  private async loadVideoUrlInternal(
    url: string,
    name?: string,
    opts?: {
      loop?: boolean;
      playbackRate?: 0.5 | 1 | 1.5;
      autoPlay?: boolean;
      vaultClipId?: string | null;
      vaultTraceUrl?: string | null;
    },
  ): Promise<void> {
    this.activeVaultClipId = opts?.vaultClipId ?? null;
    this.activeVaultTraceUrl = opts?.vaultTraceUrl ?? null;
    if (this.uploadedVideoUrl && this.uploadedVideoUrlOwned) {
      URL.revokeObjectURL(this.uploadedVideoUrl);
    }
    const p = this.host.getPipeline();
    if (typeof opts?.loop === "boolean") {
      p.playbackLoop = opts.loop;
      this.playbackLoop = opts.loop;
    }
    if (opts?.playbackRate) {
      p.playbackSpeed = opts.playbackRate;
      this.playbackSpeed = opts.playbackRate;
    }
    this.uploadedVideoUrl = url;
    this.uploadedVideoUrlOwned = false;
    this.uploadedVideoName = name ?? url.split("/").pop()?.split("?")[0] ?? "Sim Clip";
    this.videoEnded = false;
    this.host.notify();
    await this.selectRecordedScenario("uploaded");
    if (opts?.autoPlay === false) {
      this.setPlaybackPlaying(false);
    }
  }

  async captureWebcamVideoClip(durationMs = 6000): Promise<void> {
    if (this.disposed) return;
    const mySeq = this.startSeq;
    // Cancel any previous clip recording before starting a new one
    this.clipRecordAbort?.abort();
    const abortCtrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    this.clipRecordAbort = abortCtrl;
    this.capturingVideoClip = true;
    this.error = null;
    this.host.notify();
    let ownedStream: MediaStream | null = null;
    try {
      let stream = this.videoStream;
      if (!stream) {
        const res = await startWebcamStream(this.selectedWebcamId || undefined);
        if (this.disposed || mySeq !== this.startSeq || abortCtrl?.signal.aborted) {
          stopMediaStream(res.stream);
          return;
        }
        stream = res.stream;
        ownedStream = res.stream;
        this.ownedClipStream = res.stream;
      }
      const recorded = await recordWebcamVideoClip(stream, durationMs, abortCtrl?.signal);
      if (this.disposed || mySeq !== this.startSeq || abortCtrl?.signal.aborted) {
        URL.revokeObjectURL(recorded.url);
        return;
      }
      if (this.capturedVideoUrl) URL.revokeObjectURL(this.capturedVideoUrl);
      this.capturedVideoUrl = recorded.url;
      this.capturedClipReady = true;
      this.host.notify();
      await this.selectRecordedScenario("captured");
    } catch (err) {
      if (!this.disposed && !abortCtrl?.signal.aborted) {
        this.error = err instanceof Error ? err.message : "Could not capture webcam clip.";
      }
    } finally {
      if (ownedStream) {
        stopMediaStream(ownedStream);
        if (this.ownedClipStream === ownedStream) {
          this.ownedClipStream = null;
        }
        ownedStream = null;
      }
      if (this.clipRecordAbort === abortCtrl) {
        this.clipRecordAbort = null;
      }
      this.capturingVideoClip = false;
      if (!this.disposed) this.host.notify();
    }
  }

  // Audio VAD, Neutral Calibration, Requested Signals & Frame Snapshots
  async startAudioVad(): Promise<void> {
    if (this.disposed) return;
    const mySeq = this.startSeq;
    this.audioVadError = null;
    const p = this.host.getPipeline();
    if (!p.audioVad) p.audioVad = new WebAudioVadSource();
    try {
      const startRes = await p.audioVad.start();
      if (this.disposed || mySeq !== this.startSeq) {
        p.audioVad.stop();
        return;
      }
      if (!startRes.ok) {
        this.audioVadActive = false;
        this.audioVadError = startRes.error ?? "Microphone permission denied.";
        this.host.notify();
        return;
      }
      this.audioVadActive = true;
      this.audioVadError = null;
      const currentAudioEngine =
        this.host.projectsDefaults.config.router.audio?.primaryEngineId || "browser:webaudio-vad";
      this.updateSlot("audio", { enabled: true, primaryEngineId: currentAudioEngine });
      this.updateCalibration({ enableAudioVad: true });
    } catch (err) {
      if (this.disposed || mySeq !== this.startSeq) return;
      this.audioVadActive = false;
      this.audioVadError = err instanceof Error ? err.message : "Microphone permission denied.";
    }
    this.host.notify();
  }

  stopAudioVad(): void {
    this.host.getPipeline().audioVad?.stop();
    this.audioVadActive = false;
    this.audioVadError = null;
    this.updateCalibration({ enableAudioVad: false });
    this.host.notify();
  }

  private syncMergedRequestedSignals(): void {
    const merged = new Set<string>(this.manualSignalsSet);
    for (const sigs of this.autoSignalsMap.values()) {
      for (const s of sigs) {
        if (typeof s === "string" && s.length > 0) merged.add(s);
      }
    }
    const unique = Array.from(merged).sort();
    const prev = this.requestedSignals;
    if (prev.length === unique.length && prev.every((v, i) => v === unique[i])) return;
    this.requestedSignals = unique;
    this.host.getPipeline().setRequestedSignals(unique);
    this.scheduleNativeAneReconfig();
    this.host.notify();
  }

  setRequestedSignals(signals: readonly string[]): void {
    this.manualSignalsSet = new Set(signals.filter((s) => typeof s === "string" && s.length > 0));
    this.manualRequestedSignals = Array.from(this.manualSignalsSet).sort();
    this.syncMergedRequestedSignals();
    this.host.notify();
  }

  setAutoRequestedSignals(scopeKey: string, signals: readonly string[]): void {
    const clean = signals.filter((s) => typeof s === "string" && s.length > 0);
    if (clean.length === 0) {
      this.autoSignalsMap.delete(scopeKey);
    } else {
      this.autoSignalsMap.set(scopeKey, clean);
    }
    this.syncMergedRequestedSignals();
  }

  toggleManualRequestedSignal(signalKey: string): void {
    if (!signalKey) return;
    const next = new Set(this.manualSignalsSet);
    if (next.has(signalKey)) next.delete(signalKey);
    else next.add(signalKey);
    this.manualSignalsSet = next;
    this.manualRequestedSignals = Array.from(next).sort();
    this.syncMergedRequestedSignals();
    this.host.notify();
  }

  calibrateNeutral(durationMs = 1800, leadInMs = 0): void {
    this.host.getPipeline().gestureEngine.startNeutralCalibration(performance.now(), durationMs, leadInMs);
    this.neutralCalibrating = true;
    this.neutralCalibrationProgress = 0;
    this.host.notify();
  }

  setArenaHitContext(ctx: ArenaHitContext): void {
    this.host.getPipeline().arenaHitContext = ctx;
  }

  captureSnapshotData(
    maxW = 640,
    maxH = 360,
  ): { jpegBase64?: string; rgba?: Uint8ClampedArray; width: number; height: number } {
    const srcEl = this.host
      .getPipeline()
      .getActiveSnapshotElement(this.host.projectsDefaults.config.sourceKind);
    if (!srcEl || typeof document === "undefined") return { width: 0, height: 0 };
    const snapCanvas = document.createElement("canvas");
    snapCanvas.width = maxW;
    snapCanvas.height = maxH;
    const ctx = snapCanvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { width: 0, height: 0 };
    try {
      ctx.drawImage(srcEl, 0, 0, maxW, maxH);
      const jpegBase64 = snapCanvas.toDataURL("image/jpeg", 0.84);
      const rgba = ctx.getImageData(0, 0, maxW, maxH).data;
      return { jpegBase64, rgba, width: maxW, height: maxH };
    } catch {
      return { width: 0, height: 0 };
    }
  }

  dispose(): void {
    // Invalidate EVERY outstanding async startup/camera/audio/video promise before tearing down
    this.disposed = true;
    this.startSeq += 1;
    this.running = false;
    this.audioVadActive = false;
    if (this.nativeAneTimer !== null) {
      clearTimeout(this.nativeAneTimer);
      this.nativeAneTimer = null;
    }
    if (
      this.host.projectsDefaults.config.sourceKind === "blackmagic" &&
      this.host.connection.serviceHealth?.ok
    ) {
      void this.host.serviceClient.setBlackmagicActive(false).catch(() => {});
    }
    this.detachHeadlessBlackmagicImage();
    this.clipRecordAbort?.abort();
    this.clipRecordAbort = null;
    stopMediaStream(this.ownedClipStream);
    this.ownedClipStream = null;
    stopMediaStream(this.videoStream);
    this.videoStream = null;
    this.previewSource = null;
    this.phoneQrReceiver?.dispose();
    this.phoneQrReceiver = null;
    if (this.uploadedVideoUrl) {
      if (this.uploadedVideoUrlOwned) URL.revokeObjectURL(this.uploadedVideoUrl);
      this.uploadedVideoUrl = null;
      this.uploadedVideoUrlOwned = false;
    }
    if (this.capturedVideoUrl) {
      URL.revokeObjectURL(this.capturedVideoUrl);
      this.capturedVideoUrl = null;
    }
  }
}
