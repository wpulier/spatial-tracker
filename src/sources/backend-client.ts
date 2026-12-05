import {
  STFD_MIME,
  decodeStfdPacket,
  type DecodedStfdPacket,
  type SpatialBinaryFieldEntry,
} from "../runtime/binary-field-codec";
import type { ProjectDefaultsFile } from "../core/project-defaults";
import type {
  SpatialProjectConfigRecord,
  SpatialProjectManifest,
} from "../core/projects-store";
import type { ReadoutFrame } from "../core/readout";
import type { SpatialCoordinateGraph } from "../core/spatial-transforms";
import {
  DEFAULT_TRACKER_SERVICE_URL,
  type BackendAuditReport,
  type CategoryId,
  type CategoryRoutingStatus,
  type CustomCategoryOutput,
  type ModalityId,
  type OperatorLockMode,
  type ProjectorStageCalibration,
  type RouterEngineDescriptor,
  type RouterSlotConfig,
  type SpatialAvatarPose,
  type SpatialFrame,
  type SpatialProductProfile,
} from "../protocol";

export interface VmcBridgeStatus {
  ok?: boolean;
  running: boolean;
  listenHost?: string;
  listenPort: number;
  packetsReceived: number;
  framesEmitted: number;
  lastPacketAtMs?: number | null;
  lastSender?: string | null;
  activeBones?: number;
  outboundEnabled: boolean;
  outboundHost: string;
  outboundPort: number;
  outboundPacketsSent?: number;
  lastError?: string | null;
}

export interface TrackerBlackmagicCadence {
  fps: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxGapMs: number | null;
  gaps?: number;
  even: boolean;
  windowS?: number;
}

export interface TrackerBlackmagicPhoneState {
  reachable?: boolean;
  name?: string;
  model?: string | null;
  app?: string | null;
  via?: string | null;
  link?: string | null;
  battery?: number | null;
  fps?: string | null;
  autofocus?: boolean | null;
  focalLength?: number | null;
  stabilization?: boolean | null;
  autoExposure?: string | null;
  iso?: number | null;
  shutter?: number | null;
  whiteBalance?: number | null;
  streaming?: boolean;
  streamStatus?: string | null;
  bitrate?: number | null;
  platform?: string | null;
  server?: string | null;
  quality?: string | null;
  needsSettings?: boolean;
  explicitHost?: string | null;
  rememberedHost?: string | null;
  excludedHost?: string | null;
  allowUsb?: boolean;
  discoveryStage?: string | null;
  discoveryIssue?: string | null;
  addresses?: { wifi?: string | null; usb?: string | null };
  error?: string | null;
}

export interface TrackerBlackmagicDoctorItem {
  id: string;
  title: string;
  ok: boolean | null;
  evidence: string;
}

export interface TrackerBlackmagicDoctor {
  ok?: boolean;
  source?: string;
  active?: boolean;
  via?: string | null;
  live: boolean;
  mode?: "live" | "starting" | "connect" | "problem" | "off";
  headline: string;
  steps?: string[];
  items?: TrackerBlackmagicDoctorItem[];
  macWifiIp?: string | null;
  macUsbIp?: string | null;
  srtPort?: number;
  ffmpegAvailable?: boolean;
  ffmpegRunning?: boolean;
  settingsUrl?: string | null;
  settingsFilename?: string | null;
  settingsServerReady?: boolean;
  discoveryStage?: string | null;
  discoveryIssue?: string | null;
  rememberedHost?: string | null;
  explicitHost?: string | null;
  needsSettings?: boolean;
  streamStatus?: string | null;
  platform?: string | null;
  server?: string | null;
  quality?: string | null;
  cadence?: TrackerBlackmagicCadence;
  phone?: TrackerBlackmagicPhoneState;
}

export interface SpawnProjectRequest {
  slug: string;
  name?: string;
  description?: string;
  blueprint?: string;
  template?: "vite-react" | "nextjs-app" | "headless-python";
  runtimeMode?: "hybrid" | "standalone" | "local";
  port?: number;
  categories?: CategoryId[];
  models?: Partial<Record<CategoryId, string>>;
  productionModels?: Partial<Record<CategoryId, string | null>>;
  actions?: string[];
  recipe?: Record<string, unknown> | null;
}

export interface SpawnProjectResult {
  ok: boolean;
  status?: number;
  conflict?: boolean;
  error?: string;
  projectId?: string;
  repoPath?: string;
  port?: number;
  blueprintId?: string | null;
  filesWritten?: string[];
  commands?: { install: string; dev: string };
  project?: SpatialProjectConfigRecord;
  projects?: SpatialProjectConfigRecord[];
}

export interface WriteProjectDefaultsResult {
  ok: boolean;
  status?: number;
  conflict?: boolean;
  projectId?: string;
  bundledHash?: string;
  defaultsPath?: string;
  diskBundledHash?: string;
  expectedBundledHash?: string;
  diskDefaults?: ProjectDefaultsFile;
  defaults?: ProjectDefaultsFile;
  project?: SpatialProjectConfigRecord;
  projects?: SpatialProjectConfigRecord[];
  error?: string;
}

export interface TrackerServiceHealth {
  ok: boolean;
  owner: "tracker" | string;
  version: number;
  pid?: number;
  bootId?: string;
  port: number;
  wsPort?: number | null;
  controlWsChannel?: string | null;
  fieldsWsChannel?: string | null;
  binaryFieldsProtocol?: string | null;
  vmcPort?: number | null;
  srtPort: number;
  settingsPort: number;
  settingsServerReady?: boolean;
  capabilities: string[];
  cameraState: string;
  cameraLive: boolean;
  blackmagicActive?: boolean;
  ffmpegAvailable?: boolean;
  ffmpegRunning?: boolean;
  frameCount: number;
  captureFrames?: number;
  lastFrameAgeSeconds?: number | null;
  fps: number;
  cadence?: TrackerBlackmagicCadence;
  lastError?: string | null;
  ws?: {
    running?: boolean;
    active?: boolean;
    port?: number;
    clients?: number;
    controlClients?: number;
    fieldsClients?: number;
    controlChannel?: string;
    fieldsChannel?: string;
    binaryFieldsProtocol?: string;
    framesSent?: number;
  };
  vmc?: VmcBridgeStatus;
  workers?: {
    mode?: "subprocess" | "inproc" | string;
    pools?: Record<
      string,
      {
        alive?: boolean;
        pid?: number | null;
        starts?: number;
        crashes?: number;
        inflight?: number;
        requests?: number;
        idleTtlSec?: number;
        lastUsedAgeSec?: number | null;
        lastError?: string | null;
        lastCrashAtMs?: number | null;
      }
    >;
  };
  phone?: TrackerBlackmagicPhoneState;
  nativeCamera?: {
    available?: boolean;
    active?: boolean;
    deviceName?: string | null;
    lastError?: string | null;
  };
  settingsUrl?: string | null;
  settingsFilename?: string | null;
  studioUrl?: string | null;
  studioReady?: boolean;
  projectCount?: number;
  osc?: TrackerOscStatus;
}

export interface TrackerOscStatus {
  ok?: boolean;
  enabled: boolean;
  host: string;
  port: number;
  maxHz: number;
  prefixes: string[];
  rawNamespace: string;
  busNamespace: string;
  rawPacketsSent: number;
  busPacketsSent: number;
  messagesSent: number;
  lastError: string | null;
  updatedAtMs?: number;
}

export interface TrackerRouterStateResponse {
  ok: boolean;
  engines: RouterEngineDescriptor[];
  routing: Partial<Record<ModalityId, RouterSlotConfig>>;
  activeModalities: ModalityId[];
  activeProfileId?: string | null;
  mirrorX?: boolean;
  edgeThreshold?: number;
  darkRoomBoost?: boolean;
  openVocabPrompts?: string[];
  vlmPrompt?: string;
  operatorLockMode?: OperatorLockMode;
  pinnedSubjectId?: string | null;
}

export interface BackendModelSlot {
  key: string;
  filename: string;
  modality: ModalityId;
  engineId: string;
  size: string;
  installed: boolean;
  sizeBytes?: number | null;
  downloadable: boolean;
  notes: string;
}

export interface BackendInferResponse {
  ok: boolean;
  /** Optional echoed source frame correlation ID from the request */
  sourceFrameId?: number;
  /** Optional echoed capture timestamp (ms) from the request */
  captureTsMs?: number;
  /** Optional Hub-stamped frame correlation metadata */
  timing?: SpatialFrame["timing"];
  hands?: SpatialFrame["hands"];
  face?: SpatialFrame["face"];
  faces?: SpatialFrame["faces"];
  pose?: SpatialFrame["pose"];
  poses?: SpatialFrame["poses"];
  subjects?: SpatialFrame["subjects"];
  primarySubjectId?: SpatialFrame["primarySubjectId"];
  depth?: SpatialFrame["depth"];
  normals?: SpatialFrame["normals"];
  segmentation?: SpatialFrame["segmentation"];
  instanceMasks?: SpatialFrame["instanceMasks"];
  bodyParts?: SpatialFrame["bodyParts"];
  edges?: SpatialFrame["edges"];
  lines?: SpatialFrame["lines"];
  objects?: SpatialFrame["objects"];
  motionFlow?: SpatialFrame["motionFlow"];
  trackedPoints?: SpatialFrame["trackedPoints"];
  semantics?: SpatialFrame["semantics"];
  audio?: SpatialFrame["audio"];
  calibration3d?: SpatialFrame["calibration3d"];
  preprocess?: SpatialFrame["preprocess"];
  acoustic?: SpatialFrame["acoustic"];
  affect?: SpatialFrame["affect"];
  biometrics?: SpatialFrame["biometrics"];
  optics?: SpatialFrame["optics"];
  pointTrack?: SpatialFrame["pointTrack"];
  grounding?: SpatialFrame["grounding"];
  scene3d?: SpatialFrame["scene3d"];
  wildlifeDocs?: SpatialFrame["wildlifeDocs"];
  customOutputs?: Record<string, CustomCategoryOutput>;
  routingStatus?: Record<string, CategoryRoutingStatus>;
  activeEngines?: SpatialFrame["activeEngines"];
  timingsMs?: Record<string, number>;
  /** Raw typed binary fields decoded from an `application/x-stfd` response */
  binaryFields?: SpatialBinaryFieldEntry[];
}

export type TrackerErrorKind = "aborted" | "timeout" | "unreachable" | "http" | "server";

export interface TrackerTransportEvent {
  ok: boolean;
  kind?: TrackerErrorKind;
  pathname: string;
  status?: number;
}

const UNREACHABLE_ERROR_RE =
  /failed to fetch|load failed|networkerror|err_connection|econnrefused|fetch failed|connection refused|the internet connection appears to be offline|local router.*unreachable/i;

export class TrackerTransportError extends Error {
  readonly kind: TrackerErrorKind;
  readonly status?: number;
  readonly pathname?: string;

  constructor(
    kind: TrackerErrorKind,
    message: string,
    opts?: { status?: number; pathname?: string; cause?: unknown },
  ) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "TrackerTransportError";
    this.kind = kind;
    this.status = opts?.status;
    this.pathname = opts?.pathname;
  }
}

export function isTransportUnreachableError(err: unknown): boolean {
  if (err instanceof TrackerTransportError) {
    return err.kind === "unreachable";
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return UNREACHABLE_ERROR_RE.test(msg);
}

export function classifyTransportError(
  err: unknown,
  opts?: { timeoutMs?: number; pathname?: string; endpointLabel?: string },
): TrackerTransportError {
  if (err instanceof TrackerTransportError) {
    return err;
  }
  const rawMsg = err instanceof Error ? err.message : String(err ?? "Tracker transport error");
  const isAbortName = err instanceof Error && err.name === "AbortError";
  if (isAbortName || /\babort(?:ed)?\b/i.test(rawMsg)) {
    return new TrackerTransportError("aborted", "Request aborted", {
      pathname: opts?.pathname,
      cause: err,
    });
  }
  if (/timed?\s*out|timeout/i.test(rawMsg)) {
    const timeoutSec =
      opts?.timeoutMs && opts.timeoutMs > 0 ? Math.max(1, Math.round(opts.timeoutMs / 1000)) : null;
    return new TrackerTransportError(
      "timeout",
      timeoutSec ? `Timed out after ${timeoutSec}s` : rawMsg,
      { pathname: opts?.pathname, cause: err },
    );
  }
  if (UNREACHABLE_ERROR_RE.test(rawMsg) || err instanceof TypeError) {
    const label = opts?.endpointLabel ?? ":8770";
    return new TrackerTransportError("unreachable", `Local Router (${label}) unreachable`, {
      pathname: opts?.pathname,
      cause: err,
    });
  }
  return new TrackerTransportError("server", rawMsg || "Tracker service error", {
    pathname: opts?.pathname,
    cause: err,
  });
}

export class SpatialTrackerServiceClient {
  private transportListener: ((event: TrackerTransportEvent) => void) | null = null;

  constructor(private readonly baseUrl = DEFAULT_TRACKER_SERVICE_URL) {}

  setTransportEventListener(listener: ((event: TrackerTransportEvent) => void) | null): void {
    this.transportListener = listener;
  }

  url(pathname: string): string {
    return `${this.baseUrl}${pathname}`;
  }

  private endpointLabel(): string {
    try {
      const parsed = new URL(this.baseUrl);
      return parsed.port ? `:${parsed.port}` : parsed.host;
    } catch {
      return ":8770";
    }
  }

  private emitTransport(event: TrackerTransportEvent, skip?: boolean): void {
    if (skip || !this.transportListener) return;
    try {
      this.transportListener(event);
    } catch {
      // never break RPC flow due to listener error
    }
  }

  private async executeJsonRequest<T>(
    pathname: string,
    init: RequestInit,
    opts?: {
      signal?: AbortSignal;
      timeoutMs?: number;
      throwOnOkFalse?: boolean;
      skipTransportEvent?: boolean;
      errorLabel?: string;
    },
  ): Promise<T> {
    const controller = new AbortController();
    const externalSignal = opts?.signal;
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        throw new TrackerTransportError("aborted", "Request aborted", { pathname });
      }
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const timeoutMs = opts?.timeoutMs ?? 0;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeoutMs)
        : null;

    try {
      let res: Response;
      try {
        res = await fetch(this.url(pathname), {
          ...init,
          signal: controller.signal,
        });
      } catch (err) {
        if (externalSignal?.aborted) {
          throw new TrackerTransportError("aborted", "Request aborted", { pathname, cause: err });
        }
        if (timedOut) {
          const timeoutSec = Math.max(1, Math.round(timeoutMs / 1000));
          throw new TrackerTransportError("timeout", `Timed out after ${timeoutSec}s`, {
            pathname,
            cause: err,
          });
        }
        const classified = classifyTransportError(err, {
          timeoutMs,
          pathname,
          endpointLabel: this.endpointLabel(),
        });
        if (classified.kind === "unreachable") {
          this.emitTransport(
            { ok: false, kind: "unreachable", pathname },
            opts?.skipTransportEvent,
          );
        }
        throw classified;
      }

      const parsed = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        phone?: { error?: string | null };
      };
      // Any HTTP response proves the router socket is reachable
      this.emitTransport({ ok: true, pathname, status: res.status }, opts?.skipTransportEvent);

      if (!res.ok) {
        const msg =
          parsed.error ||
          parsed.phone?.error ||
          `${opts?.errorLabel ?? "Tracker service HTTP"} (${res.status})`;
        throw new TrackerTransportError("http", msg, { status: res.status, pathname });
      }
      if (opts?.throwOnOkFalse !== false && parsed.ok === false) {
        const msg = parsed.error || `${opts?.errorLabel ?? "Tracker service error"} (${res.status})`;
        throw new TrackerTransportError("server", msg, { status: res.status, pathname });
      }
      return parsed as T;
    } finally {
      if (timer !== null) clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }

  private async getJson<T>(
    pathname: string,
    timeoutMs = 2200,
    opts?: { skipTransportEvent?: boolean },
  ): Promise<T> {
    return this.executeJsonRequest<T>(
      pathname,
      { cache: "no-store" },
      {
        timeoutMs,
        throwOnOkFalse: false,
        skipTransportEvent: opts?.skipTransportEvent,
        errorLabel: "Tracker service HTTP",
      },
    );
  }

  private async deleteJson<T>(pathname: string, timeoutMs = 4000): Promise<T> {
    return this.executeJsonRequest<T>(
      pathname,
      {
        method: "DELETE",
        cache: "no-store",
      },
      {
        timeoutMs,
        throwOnOkFalse: false,
        errorLabel: "Tracker DELETE",
      },
    );
  }

  private async postJson<T>(
    pathname: string,
    body?: Record<string, unknown>,
    opts?: { signal?: AbortSignal; timeoutMs?: number; throwOnOkFalse?: boolean; errorLabel?: string },
  ): Promise<T> {
    return this.executeJsonRequest<T>(
      pathname,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-SpatialTracker": "control",
        },
        body: JSON.stringify(body ?? {}),
      },
      {
        signal: opts?.signal,
        timeoutMs: opts?.timeoutMs,
        throwOnOkFalse: opts?.throwOnOkFalse ?? true,
        errorLabel: opts?.errorLabel ?? "Tracker service error",
      },
    );
  }

  health(): Promise<TrackerServiceHealth> {
    return this.getJson<TrackerServiceHealth>("/api/health", 2200, { skipTransportEvent: true });
  }

  warmup(engines?: string[]): Promise<{ ok: boolean; warmed?: unknown[]; skipped?: string[]; totalMs?: number }> {
    return this.postJson<{ ok: boolean; warmed?: unknown[]; skipped?: string[]; totalMs?: number }>(
      "/api/warmup",
      engines && engines.length > 0 ? { engines } : {},
      { timeoutMs: 12_000, throwOnOkFalse: false, errorLabel: "Tracker warmup" },
    );
  }

  doctor(quiet = false): Promise<TrackerBlackmagicDoctor> {
    return this.getJson<TrackerBlackmagicDoctor>(`/api/doctor${quiet ? "?quiet=1" : ""}`, 3200);
  }

  router(): Promise<TrackerRouterStateResponse> {
    return this.getJson<TrackerRouterStateResponse>("/api/router");
  }

  updateRouter(payload: {
    routing?: Partial<Record<ModalityId, Partial<RouterSlotConfig>>>;
    mirrorX?: boolean;
    edgeThreshold?: number;
    darkRoomBoost?: boolean;
    openVocabPrompts?: string[];
    vlmPrompt?: string;
    operatorLockMode?: OperatorLockMode;
    pinnedSubjectId?: string | null;
  }): Promise<TrackerRouterStateResponse> {
    return this.postJson<TrackerRouterStateResponse>("/api/router", payload as Record<string, unknown>);
  }

  getProfiles(): Promise<{ ok: boolean; activeProfileId?: string | null; profiles: SpatialProductProfile[] }> {
    return this.getJson("/api/profiles");
  }

  saveProfile(profile: SpatialProductProfile): Promise<{ ok: boolean; profiles: SpatialProductProfile[] }> {
    return this.postJson("/api/profiles", profile as unknown as Record<string, unknown>);
  }

  applyProfile(profileId: string): Promise<TrackerRouterStateResponse> {
    return this.postJson("/api/profiles/apply", { profileId });
  }

  getModels(): Promise<{ ok: boolean; models: BackendModelSlot[] }> {
    return this.getJson("/api/models");
  }

  getAudit(): Promise<BackendAuditReport> {
    return this.getJson<BackendAuditReport>("/api/audit");
  }

  installModel(key: string): Promise<{
    ok: boolean;
    key: string;
    installed: boolean;
    manualExportRequired?: boolean;
    error?: string;
    models?: BackendModelSlot[];
    engines?: RouterEngineDescriptor[];
  }> {
    return this.postJson("/api/models/install", { key });
  }

  queryVlm(payload: {
    prompt: string;
    jpegBase64?: string;
    engineId?: string;
  }): Promise<{
    ok: boolean;
    caption?: string;
    vlmAnswer?: string;
    ttftMs?: number;
    engineId?: string;
    error?: string;
  }> {
    return this.postJson("/api/vlm/query", payload);
  }

  queryGrounding(payload: {
    prompt: string;
    jpegBase64?: string;
    engineId?: string;
    mirrorX?: boolean;
    clickPoint?: { x: number; y: number };
  }): Promise<{
    ok: boolean;
    grounding?: SpatialFrame["grounding"];
    engineId?: string;
    latencyMs?: number;
    error?: string;
  }> {
    return this.postJson("/api/ground", payload);
  }

  setObjectExemplar(payload: {
    jpegBase64?: string;
    bbox?: [number, number, number, number];
    label?: string;
    clear?: boolean;
    mirrorX?: boolean;
  }): Promise<{
    ok: boolean;
    active?: boolean;
    label?: string | null;
    error?: string;
  }> {
    return this.postJson("/api/objects/exemplar", payload);
  }

  exportScene3dPly(payload?: {
    jpegBase64?: string;
    mirrorX?: boolean;
  }): Promise<{
    ok: boolean;
    ply?: string;
    pointCount?: number;
    filename?: string;
    error?: string;
  }> {
    return this.postJson("/api/scene3d/export-ply", payload ?? {});
  }

  seedPointTrack(payload: {
    x: number;
    y: number;
    w?: number;
    h?: number;
    clear?: boolean;
    jpegBase64?: string;
    engineId?: string;
    mirrorX?: boolean;
  }): Promise<{
    ok: boolean;
    pointTrack?: SpatialFrame["pointTrack"];
    engineId?: string;
    error?: string;
  }> {
    return this.postJson("/api/track/seed", payload);
  }

  captureScene3d(payload: {
    jpegBase64?: string;
    engineId?: string;
    mirrorX?: boolean;
  }): Promise<{
    ok: boolean;
    scene3d?: SpatialFrame["scene3d"];
    engineId?: string;
    latencyMs?: number;
    error?: string;
  }> {
    return this.postJson("/api/scene3d/capture", payload);
  }

  transcribeAudio(payload: {
    pcmSamples: number[];
    sampleRate?: number;
    engineId?: string;
    customClasses?: string[];
    requestedSignals?: string[];
  }): Promise<{
    ok: boolean;
    acoustic?: SpatialFrame["acoustic"];
    transcript?: string | null;
    command?: string | null;
    engineId?: string;
    latencyMs?: number;
    error?: string;
  }> {
    return this.postJson("/api/speech/transcribe", payload);
  }

  postAudio(payload: {
    rmsDb: number;
    vadActive?: boolean;
    activeSpeakerTrackId?: string | null;
    speakerScores?: Record<string, number>;
    lastTranscript?: string | null;
    pcmSamples?: number[];
    sampleRate?: number;
    vadThreshold?: number;
    hangoverMs?: number;
  }): Promise<{ ok: boolean; audio: SpatialFrame["audio"] }> {
    return this.postJson("/api/audio", payload);
  }

  runQuickBenchmark(): Promise<{
    ok: boolean;
    timestampMs: number;
    results: Array<{ modality: string; engineId: string; avgLatencyMs: number; fps: number; active: boolean }>;
  }> {
    return this.postJson("/api/benchmarks/run", {});
  }

  setPhoneHost(host: string): Promise<{
    ok?: boolean;
    phone?: TrackerBlackmagicPhoneState;
    doctor?: TrackerBlackmagicDoctor;
  }> {
    return this.postJson(
      "/api/phone-host",
      { host: host.trim() },
      { throwOnOkFalse: false, errorLabel: "Set phone host failed" },
    );
  }

  discoverPhone(): Promise<{
    ok?: boolean;
    phone?: TrackerBlackmagicPhoneState;
    doctor?: TrackerBlackmagicDoctor;
  }> {
    return this.postJson(
      "/api/discover",
      {},
      { timeoutMs: 12_000, throwOnOkFalse: false, errorLabel: "Discovery failed" },
    );
  }

  restartCamera(reset = false): Promise<{
    ok?: boolean;
    restarted?: boolean;
    doctor?: TrackerBlackmagicDoctor;
  }> {
    return this.postJson(`/api/restart${reset ? "?reset=1" : ""}`, { reset }, { timeoutMs: 10_000 });
  }

  setBlackmagicActive(active: boolean): Promise<{
    ok: boolean;
    active: boolean;
    doctor?: TrackerBlackmagicDoctor;
  }> {
    return this.postJson("/api/blackmagic/mode", { active }, { timeoutMs: 3000 });
  }

  actPhone(
    action: string,
    value?: string | number,
  ): Promise<{
    ok?: boolean;
    error?: string;
    phone?: TrackerBlackmagicPhoneState;
    doctor?: TrackerBlackmagicDoctor;
  }> {
    const body: Record<string, unknown> = { action };
    if (value !== undefined) body.value = value;
    return this.postJson("/api/phone", body, {
      timeoutMs: 4000,
      throwOnOkFalse: false,
      errorLabel: "Camera control failed",
    });
  }

  startNativeCamera(opts?: {
    tasks?: string[];
    mirrorX?: boolean;
    requestedSignals?: string[];
  }): Promise<{ ok: boolean; active: boolean; deviceName?: string | null; error?: string | null }> {
    return this.postJson("/api/native-camera", {
      action: "start",
      tasks: opts?.tasks ?? ["hands", "face", "body3d", "person-instances"],
      mirrorX: opts?.mirrorX ?? true,
      requestedSignals: opts?.requestedSignals ?? [],
    });
  }

  stopNativeCamera(): Promise<{ ok: boolean; active: boolean }> {
    return this.postJson("/api/native-camera", { action: "stop" });
  }

  pushExternalFrame(framePatch: Partial<SpatialFrame>): Promise<unknown> {
    return this.postJson("/api/frame", framePatch as unknown as Record<string, unknown>);
  }

  registerExternalModel(payload: {
    category?: {
      id: CategoryId;
      name: string;
      shortName?: string;
      group?: string;
      tagline?: string;
    };
    model: Partial<RouterEngineDescriptor> & {
      id: string;
      modality: CategoryId;
      label: string;
      shortLabel: string;
    };
  }): Promise<{ ok: boolean; engines: RouterEngineDescriptor[]; categories?: unknown[] }> {
    return this.postJson("/api/registry/register", payload as unknown as Record<string, unknown>);
  }

  getDefaults(): Promise<{ ok: boolean; defaults: Record<string, unknown> | null }> {
    return this.getJson("/api/defaults");
  }

  saveDefaults(defaults: Record<string, unknown>): Promise<{ ok: boolean; defaults: Record<string, unknown> }> {
    return this.postJson("/api/defaults", defaults);
  }

  getVmcStatus(): Promise<VmcBridgeStatus> {
    return this.getJson<VmcBridgeStatus>("/api/vmc/status");
  }

  getOscStatus(): Promise<TrackerOscStatus> {
    return this.getJson<TrackerOscStatus>("/api/osc");
  }

  configureOsc(payload: {
    enabled?: boolean;
    host?: string;
    port?: number;
    maxHz?: number;
    prefixes?: string[];
  }): Promise<TrackerOscStatus> {
    return this.postJson<TrackerOscStatus>("/api/osc", payload);
  }

  publishOscBus(channels: Record<string, number>): Promise<{ ok: boolean; sent: number }> {
    return this.postJson("/api/osc/publish", { channels });
  }

  configureVmcOutput(payload: {
    enabled: boolean;
    host?: string;
    port?: number;
  }): Promise<VmcBridgeStatus> {
    return this.postJson<VmcBridgeStatus>("/api/vmc/output", payload);
  }

  sendVmcAvatar(avatar: SpatialAvatarPose): Promise<{ ok: boolean; sent: boolean }> {
    return this.postJson("/api/vmc/send", {
      rootPositionM: avatar.rootPositionM,
      rootRotationQuat: avatar.rootRotationQuat,
      bones: avatar.bones,
      blendshapes: avatar.blendshapes ?? {},
    });
  }

  applyProjectorCameraPreset(opts?: {
    shutterDenom?: number;
    iso?: number;
    wbKelvin?: number;
    host?: string;
  }): Promise<{ ok: boolean; applied?: Record<string, unknown>; host?: string; error?: string }> {
    return this.postJson("/api/camera/projector-preset", opts ?? {});
  }

  getStageCalibration(opts?: {
    rigId?: string;
    projectId?: string | null;
  }): Promise<{
    ok: boolean;
    rigId?: string;
    projectId?: string | null;
    inheritedFromRig?: boolean;
    calibration: ProjectorStageCalibration | null;
    coordinateGraph?: SpatialCoordinateGraph | null;
    availableRigs?: string[];
  }> {
    const params = new URLSearchParams();
    if (opts?.rigId) params.set("rigId", opts.rigId);
    if (opts?.projectId) params.set("projectId", opts.projectId);
    const q = params.toString();
    return this.getJson(`/api/stage/calibration${q ? `?${q}` : ""}`);
  }

  saveStageCalibration(
    calibration: ProjectorStageCalibration | null,
    opts?: {
      rigId?: string;
      projectId?: string | null;
      coordinateGraph?: SpatialCoordinateGraph | null;
    },
  ): Promise<{
    ok: boolean;
    rigId?: string;
    projectId?: string | null;
    calibration: ProjectorStageCalibration | null;
    coordinateGraph?: SpatialCoordinateGraph | null;
    availableRigs?: string[];
  }> {
    return this.postJson("/api/stage/calibration", {
      calibration,
      ...(opts?.rigId ? { rigId: opts.rigId } : {}),
      ...(opts?.projectId !== undefined ? { projectId: opts.projectId } : {}),
      ...(opts?.coordinateGraph !== undefined ? { coordinateGraph: opts.coordinateGraph } : {}),
    });
  }

  inferFrame(
    payload: {
      jpegBase64?: string;
      useLatestFrame?: boolean;
      tasks: string[];
      engines?: Record<string, string>;
      mirrorX: boolean;
      edgeThreshold: number;
      broadcast?: boolean;
      darkRoomBoost?: boolean;
      openVocabPrompts?: string[];
      modelParams?: Record<string, Record<string, unknown>>;
      requestedSignals?: string[];
      helperModalities?: string[];
      sourceFrameId?: number;
      captureTsMs?: number;
    },
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<BackendInferResponse> {
    return this.postJson("/api/infer", payload, {
      signal: opts?.signal,
      timeoutMs: opts?.timeoutMs ?? 12_000,
    });
  }

  /**
   * Zero-Base64 binary JPEG inference (`POST /api/infer-bin`): sends raw `image/jpeg`
   * bytes directly in the HTTP body with lightweight JSON params in `X-Spatial-Params`.
   * Eliminates +33% Base64 wire bloat & sync main-thread `canvas.toDataURL` jank.
   */
  async inferFrameBinary(
    jpegBlob: Blob,
    meta: {
      tasks: string[];
      engines?: Record<string, string>;
      mirrorX: boolean;
      edgeThreshold: number;
      broadcast?: boolean;
      darkRoomBoost?: boolean;
      openVocabPrompts?: string[];
      modelParams?: Record<string, Record<string, unknown>>;
      requestedSignals?: string[];
      helperModalities?: string[];
      sourceFrameId?: number;
      captureTsMs?: number;
      fieldProfile?: "legacy" | "gpu-hq";
      omitLegacyBase64?: boolean;
    },
    opts?: { signal?: AbortSignal; timeoutMs?: number; acceptStfd?: boolean },
  ): Promise<BackendInferResponse> {
    if (!opts?.acceptStfd) {
      return this.executeJsonRequest<BackendInferResponse>(
        "/api/infer-bin",
        {
          method: "POST",
          headers: {
            "Content-Type": "image/jpeg",
            "X-SpatialTracker": "control",
            "X-Spatial-Params": JSON.stringify(meta),
          },
          body: jpegBlob,
        },
        {
          signal: opts?.signal,
          timeoutMs: opts?.timeoutMs ?? 12_000,
          throwOnOkFalse: true,
          errorLabel: "Tracker binary infer error",
        },
      );
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts?.timeoutMs ?? 12_000);
    const onExtAbort = () => ctrl.abort();
    if (opts?.signal) {
      if (opts.signal.aborted) ctrl.abort();
      else opts.signal.addEventListener("abort", onExtAbort, { once: true });
    }
    try {
      const resp = await fetch(this.url("/api/infer-bin"), {
        method: "POST",
        cache: "no-store",
        signal: ctrl.signal,
        headers: {
          "Content-Type": "image/jpeg",
          Accept: `${STFD_MIME}, application/json`,
          "X-SpatialTracker": "control",
          "X-Spatial-Params": JSON.stringify(meta),
        },
        body: jpegBlob,
      });
      if (!resp.ok) {
        throw new TrackerTransportError("http", `Tracker binary infer HTTP ${resp.status}`, {
          status: resp.status,
          pathname: "/api/infer-bin",
        });
      }
      const ctype = (resp.headers.get("content-type") ?? "").toLowerCase();
      if (ctype.includes(STFD_MIME)) {
        const buf = await resp.arrayBuffer();
        const decoded = decodeStfdPacket(buf);
        const patch = (decoded.header.patch ?? { ok: true }) as unknown as BackendInferResponse;
        if (decoded.fields.length > 0) {
          patch.binaryFields = decoded.fields;
        }
        return patch;
      }
      return (await resp.json()) as BackendInferResponse;
    } finally {
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onExtAbort);
    }
  }

  /**
   * Opens a dedicated `:8771/?channel=fields` binary WebSocket stream for `STFD/1` GPU planes
   * and immediately sends the requested client subscription mask.
   */
  openFieldsStream(handlers: {
    onPacket: (packet: DecodedStfdPacket) => void;
    onOpen?: () => void;
    onClose?: () => void;
    wsPort?: number;
    subscribe?: {
      modalities?: string[];
      signals?: string[];
      fields?: Record<string, string>;
      omitLegacyBase64?: boolean;
    };
  }): () => void {
    const baseWs = this.deriveWsUrl(handlers.wsPort);
    if (
      !baseWs ||
      typeof WebSocket === "undefined" ||
      typeof window === "undefined" ||
      /happy-dom|jsdom/i.test(typeof navigator !== "undefined" ? navigator.userAgent : "")
    ) {
      return () => {};
    }
    const sep = baseWs.includes("?") ? "&" : "?";
    const url = `${baseWs}${sep}channel=fields`;
    let closed = false;
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      ws.onopen = () => {
        if (closed) {
          ws?.close();
          return;
        }
        if (handlers.subscribe) {
          try {
            ws?.send(JSON.stringify({ type: "subscribe", ...handlers.subscribe }));
          } catch {
            // ignore send error on immediate close
          }
        }
        handlers.onOpen?.();
      };
      ws.onmessage = (ev) => {
        if (closed) return;
        if (ev.data instanceof ArrayBuffer) {
          try {
            handlers.onPacket(decodeStfdPacket(ev.data));
          } catch {
            // ignore malformed binary packet
          }
        }
      };
      ws.onclose = () => {
        if (!closed) handlers.onClose?.();
      };
    } catch {
      ws = null;
    }
    return () => {
      closed = true;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        try {
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
    };
  }

  videoStreamUrl(nonce: number, role?: "view" | "infer"): string {
    return this.url(`/api/video.mjpeg?t=${nonce}${role ? `&role=${role}` : ""}`);
  }

  snapshotUrl(nonce: number): string {
    return this.url(`/api/snapshot.jpg?t=${nonce}`);
  }

  settingsQrUrl(nonce: number): string {
    return this.url(`/api/settings-qr.svg?t=${nonce}`);
  }

  settingsXmlUrl(): string {
    return this.url("/api/settings.xml");
  }

  studioUrl(params?: { tab?: string; project?: string }): string {
    const qs = new URLSearchParams();
    if (params?.tab) qs.set("tab", params.tab);
    if (params?.project) qs.set("project", params.project);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.url(`/studio/${suffix}`);
  }

  listProjects(): Promise<{
    ok: boolean;
    projects: SpatialProjectConfigRecord[];
    defaults: Record<string, unknown> | null;
  }> {
    return this.getJson("/api/projects", 2500);
  }

  getProject(projectId: string): Promise<{
    ok: boolean;
    project?: SpatialProjectConfigRecord;
    defaults?: Record<string, unknown> | null;
    error?: string;
  }> {
    return this.getJson(`/api/projects/${encodeURIComponent(projectId)}`, 2500);
  }

  registerProject(manifest: SpatialProjectManifest): Promise<{
    ok: boolean;
    project?: SpatialProjectConfigRecord;
    projects?: SpatialProjectConfigRecord[];
    defaults?: Record<string, unknown> | null;
    error?: string;
  }> {
    return this.postJson("/api/projects/register", manifest as unknown as Record<string, unknown>, {
      timeoutMs: 3500,
      throwOnOkFalse: false,
    });
  }

  updateProject(
    projectId: string,
    patch: Partial<SpatialProjectConfigRecord> & { reset?: boolean },
  ): Promise<{
    ok: boolean;
    project?: SpatialProjectConfigRecord;
    projects?: SpatialProjectConfigRecord[];
    error?: string;
  }> {
    return this.postJson(
      `/api/projects/${encodeURIComponent(projectId)}`,
      patch as unknown as Record<string, unknown>,
      {
        timeoutMs: 3500,
        throwOnOkFalse: false,
      },
    );
  }

  heartbeatProject(
    projectId: string,
    url?: string,
  ): Promise<{ ok: boolean; projectId?: string; lastSeenAtMs?: number; updatedAtMs?: number }> {
    return this.postJson(
      `/api/projects/${encodeURIComponent(projectId)}/heartbeat`,
      url ? { url } : {},
      { timeoutMs: 2500, throwOnOkFalse: false },
    );
  }

  deleteProject(projectId: string): Promise<{
    ok: boolean;
    deletedId?: string;
    projects?: SpatialProjectConfigRecord[];
    error?: string;
  }> {
    return this.deleteJson(`/api/projects/${encodeURIComponent(projectId)}`, 3500);
  }

  async spawnProject(payload: SpawnProjectRequest): Promise<SpawnProjectResult> {
    const pathname = "/api/projects/spawn";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 35_000);
    try {
      const res = await fetch(this.url(pathname), {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          "Content-Type": "application/json",
          "X-SpatialTracker": "control",
        },
        body: JSON.stringify(payload),
      });
      this.emitTransport({ ok: true, pathname, status: res.status });
      let parsed: SpawnProjectResult;
      try {
        parsed = (await res.json()) as SpawnProjectResult;
      } catch {
        parsed = { ok: false, error: `Invalid JSON response (${res.status})` };
      }
      return {
        ...parsed,
        ok: Boolean(parsed.ok && res.ok),
        status: res.status,
        conflict: Boolean(parsed.conflict || res.status === 409),
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Failed spawning project" };
    } finally {
      clearTimeout(timer);
    }
  }

  async writeProjectDefaultsToRepo(
    projectId: string,
    opts?: {
      expectedBundledHash?: string | null;
      force?: boolean;
      patch?: Partial<SpatialProjectConfigRecord>;
    },
  ): Promise<WriteProjectDefaultsResult> {
    const pathname = `/api/projects/${encodeURIComponent(projectId)}/write-defaults`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(this.url(pathname), {
        method: "POST",
        cache: "no-store",
        signal: ctrl.signal,
        headers: {
          "Content-Type": "application/json",
          "X-SpatialTracker": "control",
        },
        body: JSON.stringify({
          ...(opts?.expectedBundledHash ? { expectedBundledHash: opts.expectedBundledHash } : {}),
          ...(opts?.force ? { force: true } : {}),
          ...(opts?.patch ? { patch: opts.patch } : {}),
        }),
      });
      this.emitTransport({ ok: true, pathname, status: res.status });
      let parsed: WriteProjectDefaultsResult;
      try {
        parsed = (await res.json()) as WriteProjectDefaultsResult;
      } catch {
        parsed = { ok: false, error: `Invalid JSON response (${res.status})` };
      }
      return {
        ...parsed,
        status: parsed.status ?? res.status,
      };
    } catch (err) {
      const classified = classifyTransportError(err, {
        timeoutMs: 5000,
        pathname,
        endpointLabel: this.endpointLabel(),
      });
      this.emitTransport({ ok: false, kind: classified.kind, pathname });
      return { ok: false, error: classified.message };
    } finally {
      clearTimeout(timer);
    }
  }

  reloadProjectDefaultsFromRepo(projectId: string): Promise<WriteProjectDefaultsResult> {
    return this.postJson<WriteProjectDefaultsResult>(
      `/api/projects/${encodeURIComponent(projectId)}/reload-defaults`,
      {},
      { timeoutMs: 4000, throwOnOkFalse: false },
    );
  }

  relayProjectReadout(
    projectId: string,
    readout: ReadoutFrame,
  ): Promise<{ ok: boolean; projectId?: string; relayed?: boolean }> {
    return this.executeJsonRequest(
      `/api/projects/${encodeURIComponent(projectId)}/readout`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-SpatialTracker": "control",
        },
        body: JSON.stringify({ readout }),
      },
      { timeoutMs: 1500, throwOnOkFalse: false, skipTransportEvent: true },
    );
  }

  getProjectReadout(
    projectId: string,
  ): Promise<{ ok: boolean; projectId?: string; readout: ReadoutFrame | null }> {
    return this.getJson(`/api/projects/${encodeURIComponent(projectId)}/readout`, 2000, {
      skipTransportEvent: true,
    });
  }

  private deriveWsUrl(explicitWsPort?: number): string | null {
    try {
      const parsed = new URL(this.baseUrl);
      const proto = parsed.protocol === "https:" ? "wss:" : "ws:";
      const basePort = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
      const wsPort = explicitWsPort && explicitWsPort > 0 ? explicitWsPort : basePort + 1;
      return `${proto}//${parsed.hostname}:${wsPort}/`;
    } catch {
      return null;
    }
  }

  controlWsUrl(explicitWsPort?: number | null): string | null {
    if (explicitWsPort === null) return null;
    const base = this.deriveWsUrl(explicitWsPort ?? undefined);
    if (!base) return null;
    return `${base}?channel=control`;
  }

  /**
   * Opens the live SpatialFrame telemetry stream.
   * Prefers binary/JSON WebSocket (`ws://<host>:<port+1>`, ~2–5 ms latency) with a strict
   * <= 800 ms connection timeout and silent automatic fallback to SSE (`/api/stream`),
   * ensuring zero console spam in offline or headless test environments.
   */
  openEventStream(handlers: {
    onFrame: (frame: SpatialFrame) => void;
    onOpen?: () => void;
    onError?: () => void;
    wsPort?: number;
    preferSse?: boolean;
  }): () => void {
    let closed = false;
    let activeEs: EventSource | null = null;
    let activeWs: WebSocket | null = null;
    let wsFallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const openSse = () => {
      if (closed || activeEs || typeof EventSource === "undefined") return;
      const es = new EventSource(this.url("/api/stream"));
      activeEs = es;
      es.onopen = () => {
        if (!closed) handlers.onOpen?.();
      };
      es.onerror = () => {
        if (!closed) handlers.onError?.();
      };
      es.onmessage = (ev) => {
        if (closed) return;
        try {
          const parsed = JSON.parse(String(ev.data)) as SpatialFrame;
          if (parsed && parsed.schemaVersion === 1) {
            handlers.onFrame(parsed);
          }
        } catch {
          // ignore malformed SSE chunk
        }
      };
    };

    const wsUrl = !handlers.preferSse ? this.deriveWsUrl(handlers.wsPort) : null;
    const canTryWs =
      Boolean(wsUrl) &&
      typeof WebSocket !== "undefined" &&
      typeof window !== "undefined" &&
      !/happy-dom|jsdom/i.test(typeof navigator !== "undefined" ? navigator.userAgent : "");

    if (canTryWs && wsUrl) {
      let wsConnected = false;
      const fallbackToSse = () => {
        if (wsFallbackTimer !== null) {
          clearTimeout(wsFallbackTimer);
          wsFallbackTimer = null;
        }
        if (activeWs) {
          const ws = activeWs;
          activeWs = null;
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          try {
            ws.close();
          } catch {
            // silent close
          }
        }
        if (!closed) openSse();
      };

      try {
        const ws = new WebSocket(wsUrl);
        activeWs = ws;
        wsFallbackTimer = setTimeout(() => {
          if (!wsConnected && !closed) {
            fallbackToSse();
          }
        }, 650);

        ws.onopen = () => {
          if (closed) {
            ws.close();
            return;
          }
          wsConnected = true;
          if (wsFallbackTimer !== null) {
            clearTimeout(wsFallbackTimer);
            wsFallbackTimer = null;
          }
          handlers.onOpen?.();
        };

        ws.onmessage = (ev) => {
          if (closed) return;
          try {
            const parsed = JSON.parse(String(ev.data)) as SpatialFrame;
            if (parsed && parsed.schemaVersion === 1) {
              handlers.onFrame(parsed);
            }
          } catch {
            // ignore malformed WS payload
          }
        };

        ws.onerror = () => {
          if (!wsConnected) {
            fallbackToSse();
          }
        };

        ws.onclose = () => {
          if (closed) return;
          if (!wsConnected) {
            fallbackToSse();
          } else {
            handlers.onError?.();
            // Seamless silent failover to SSE if WS drops mid-session
            fallbackToSse();
          }
        };
      } catch {
        fallbackToSse();
      }
    } else {
      openSse();
    }

    return () => {
      closed = true;
      if (wsFallbackTimer !== null) {
        clearTimeout(wsFallbackTimer);
        wsFallbackTimer = null;
      }
      if (activeWs) {
        activeWs.onopen = null;
        activeWs.onmessage = null;
        activeWs.onerror = null;
        activeWs.onclose = null;
        try {
          activeWs.close();
        } catch {
          // ignore
        }
        activeWs = null;
      }
      if (activeEs) {
        activeEs.close();
        activeEs = null;
      }
    };
  }
}
