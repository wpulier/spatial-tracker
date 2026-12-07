/**
 * @spatial-tracker/sdk — Universal Real-Time Perception Router Protocol (v1 + Additive v2 Scene Graph)
 *
 * 100% domain-agnostic contract shared by Chrome WebGPU/WASM engines,
 * macOS Apple Vision ANE + CoreML daemons, Python ONNX CoreML EP / MLX / OpenCV
 * services, external POST /api/frame workers, and any downstream app adapter.
 *
 * Covers all 12 real-time perception domains:
 *   hands · face · pose · depth · segmentation · geometry ·
 *   subjects · objects · motion · semantics · audio · preprocess
 */

export const SPATIAL_SCHEMA_VERSION = 1 as const;

import type {
  ActionShapersConfig,
  ModelParamsMap,
  ServingControlSpec,
} from "./core/serving-controls";
import type { SpatialZoneState } from "./core/spatial-zones";

export const MEDIAPIPE_TASKS_VISION_VERSION = "0.10.17" as const;

export const DEFAULT_MEDIAPIPE_WASM_BASE_URL =
  `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_TASKS_VISION_VERSION}/wasm`;

export const DEFAULT_MEDIAPIPE_MODELS = {
  hands:
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
  face:
    "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
  holistic:
    "https://storage.googleapis.com/mediapipe-models/holistic_landmarker/holistic_landmarker/float16/1/holistic_landmarker.task",
  depthOnnx:
    "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model_fp16.onnx",
} as const;

export const DEFAULT_TRACKER_SERVICE_URL = "http://127.0.0.1:8770";

export type ModalityId =
  | "hands"
  | "face"
  | "pose"
  | "depth"
  | "segmentation"
  | "geometry"
  | "subjects"
  | "objects"
  | "motion"
  | "semantics"
  | "audio"
  | "preprocess"
  | "acoustic"
  | "affect"
  | "biometrics"
  | "optics"
  | "pointTrack"
  | "grounding"
  | "scene3d"
  | "wildlifeDocs";

/** Extensible category ID — preserves autocomplete for all 20 built-ins while supporting runtime custom categories */
export type CategoryId = ModalityId | (string & {});

export const ALL_MODALITIES: readonly ModalityId[] = [
  "hands",
  "face",
  "pose",
  "subjects",
  "segmentation",
  "depth",
  "objects",
  "motion",
  "geometry",
  "semantics",
  "audio",
  "preprocess",
  "acoustic",
  "affect",
  "biometrics",
  "optics",
  "pointTrack",
  "grounding",
  "scene3d",
  "wildlifeDocs",
] as const;

export type ModalityGroupId = "human" | "scene" | "world" | "bio" | "frontier" | "custom";

export const MODALITY_GROUPS: Record<Exclude<ModalityGroupId, "custom">, readonly ModalityId[]> = {
  human: ["hands", "pose", "face", "subjects"],
  scene: ["segmentation", "depth", "objects", "motion"],
  world: ["geometry", "semantics", "audio", "preprocess"],
  bio: ["acoustic", "affect", "biometrics", "optics"],
  frontier: ["pointTrack", "grounding", "scene3d", "wildlifeDocs"],
} as const;

export type TrackerSourceKind =
  | "webcam"
  | "native-ane"
  | "recorded-video"
  | "phone-qr"
  | "blackmagic"
  | "backend-stream"
  | "synthetic";

export type AbcSlotId = "A" | "B" | "C";

export const ABC_SLOTS: readonly AbcSlotId[] = ["A", "B", "C"] as const;

export type AbcSuiteId = ModalityId | "pipeline";

export const ALL_ABC_SUITE_IDS: readonly AbcSuiteId[] = [
  "hands",
  "pose",
  "subjects",
  "segmentation",
  "depth",
  "face",
  "objects",
  "motion",
  "geometry",
  "semantics",
  "audio",
  "preprocess",
  "acoustic",
  "affect",
  "biometrics",
  "optics",
  "pointTrack",
  "grounding",
  "scene3d",
  "wildlifeDocs",
  "pipeline",
] as const;

export type SmoothingProfileId = "raw" | "snappy" | "balanced" | "cinema";

export type KinematicFilterMode =
  | "raw"
  | "one-euro"
  | "kalman-cv"
  | "kalman-ca-predictive"
  | "ik-bone-constrained";

export type OperatorLockMode = "auto-active" | "pinned-subject" | "multi-user";

export interface ComfortBoxRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const DEFAULT_COMFORT_BOX: ComfortBoxRect = {
  left: 0.16,
  right: 0.84,
  top: 0.16,
  bottom: 0.78,
};

export type PointerMappingMode = "comfort-box" | "full-frame" | "relative-trackpad";

export type HandRigKind = "mediapipe-3d" | "rtmw3d-3d" | "vision-2d" | "generic-2d";

export interface FingerCurlVector {
  thumb: number;
  index: number;
  middle: number;
  ring: number;
  pinky: number;
}

export interface HandAnatomy {
  fingerCurls: FingerCurlVector;
  pinchRatio: number;
  pinchClosingVel: number;
  palmFacing: number;
  inComfortZone: boolean;
  inRestZone: boolean;
  confidence: number;
  sourceRig: HandRigKind;
}

export const ALL_ACTION_CHANNELS = [
  "aim",
  "select",
  "pan",
  "zoom",
  "grabThrow",
  "close",
  "walkDepth",
] as const;

export type ActionChannelId = (typeof ALL_ACTION_CHANNELS)[number];

/** Extensible Experience Action ID (7 built-in viewport/sky actions + arbitrary custom stack actions) */
export type ExperienceActionId = ActionChannelId | (string & {});

export type GestureFsmState = "idle" | "arming" | "active" | "cooldown";

export type FaceGestureKind =
  | "neutral"
  | "left-wink"
  | "right-wink"
  | "brow-raise"
  | "mouth-open";

export type BodyGestureKind =
  | "neutral"
  | "lean-in"
  | "lean-out"
  | "hands-engaged"
  | "hands-rested";

export type AimBinding = "relaxed-hand" | "index-ray" | "palm-center" | "eye-gaze" | "head-steer";
export type SelectBinding =
  | "depth-poke"
  | "depth-glass-poke"
  | "pinch-down"
  | "pinch-release"
  | "thumb-middle-chord"
  | "thumb-ring-chord"
  | "thumb-pinky-chord"
  | "dwell-hold"
  | "brow-raise"
  | "wink"
  | "wink-left"
  | "wink-right"
  | "cheek-puff-trigger"
  | "jaw-drop-trigger"
  | "gaze-pinch"
  | "look-snap"
  | "point-snap"
  | "double-knock"
  | "nod-confirm"
  | "voice-command"
  | "yamnet-custom-sound";
export type PanBinding = "pinch-drag" | "fist-drag" | "fist-velocity";
export type ZoomBinding = "two-hand-pinch" | "two-hand-palm" | "walk-depth" | "wrist-roll-dial";
export type GrabThrowBinding = "pinch-grab" | "fist-grab";
export type CloseBinding = "open-palm-hold" | "swipe-away" | "shake-cancel" | "flow-loom-brake";
export type WalkDepthBinding = "proxemic-scale" | "body-3d-depth" | "dense-depth";

export type BuiltinGesturePrimitiveId =
  | AimBinding
  | SelectBinding
  | PanBinding
  | ZoomBinding
  | GrabThrowBinding
  | CloseBinding
  | WalkDepthBinding;

/** Extensible Gesture Primitive ID (reusable single- or multi-category signal detectors) */
export type GesturePrimitiveId = BuiltinGesturePrimitiveId | (string & {});

export interface ArenaHitContext {
  hoveringGrabbable?: boolean;
  hoveredObjectId?: string | null;
  /** True when the cursor is hovering an interactive click target (e.g. active green ring in Point -> Select) */
  hoveringTarget?: boolean;
  /** True in target-ring tests so dwell-hold only fires on targets instead of spamming misses on empty background */
  suppressFreeSpaceDwell?: boolean;
  /** True during continuous pinch-to-draw scenarios (e.g. Depth Brush) so Heisenberg click-freeze never blocks painting */
  continuousStrokeMode?: boolean;
}

export interface SpatialThrowEvent {
  seq: number;
  velocity: Vec2;
  speed: number;
  isThrow: boolean;
  origin: Vec2;
}

export interface GestureDiagnostics {
  fsmState: GestureFsmState;
  armingCandidate: SpatialGestureKind | null;
  armingProgress: number;
  cooldownRemainingMs: number;
  bimanualGraceActive: boolean;
  blockReason: string | null;
  rawPose: SpatialGestureKind;
  activeChannel: ActionChannelId | null;
  heisenbergFrozen: boolean;
  lastPinchDriftPx: number | null;
  activationLatencyMs: number | null;
  primaryHandAnatomy: HandAnatomy | null;
  secondaryHandAnatomy: HandAnatomy | null;
  faceGesture: FaceGestureKind;
  faceSpeechLocked: boolean;
  bodyGesture: BodyGestureKind;
  proxemicRatio: number;
  requiredCapabilityWarning: string | null;
}

export interface UxProfileConfig {
  id: string;
  name: string;
  description: string;
  enabledChannels: Record<ActionChannelId, boolean>;
  bindings: {
    aim: AimBinding;
    select: SelectBinding;
    pan: PanBinding;
    zoom: ZoomBinding;
    grabThrow: GrabThrowBinding;
    close: CloseBinding;
    walkDepth: WalkDepthBinding;
  };
  pointerMapping: PointerMappingMode;
  comfortBox: ComfortBoxRect;
  restZoneBottomY: number;
  requirePalmFacing: boolean;
  bimanualGraceMs: number;
  adaptiveIdleNeutral: boolean;
}

export const DEFAULT_UX_PROFILE: UxProfileConfig = {
  id: "relaxed-hand",
  name: "Relaxed Hand (Ergonomic)",
  description: "Comfort-box knuckle aim, 1:1 fist-drag pan, Heisenberg pinch-click & 2-hand pinch zoom.",
  enabledChannels: {
    aim: true,
    select: true,
    pan: true,
    zoom: true,
    grabThrow: true,
    close: true,
    walkDepth: false,
  },
  bindings: {
    aim: "relaxed-hand",
    select: "pinch-down",
    pan: "fist-drag",
    zoom: "two-hand-pinch",
    grabThrow: "pinch-grab",
    close: "swipe-away",
    walkDepth: "proxemic-scale",
  },
  pointerMapping: "comfort-box",
  comfortBox: DEFAULT_COMFORT_BOX,
  restZoneBottomY: 0.86,
  requirePalmFacing: false,
  bimanualGraceMs: 140,
  adaptiveIdleNeutral: true,
};

export const SKY_HAND_CLASSIC_PROFILE: UxProfileConfig = {
  id: "sky-hand-classic",
  name: "Sky Hand (Pinch Rotate + 2H Zoom)",
  description:
    "Open hand aims, 1-hand pinch & drag rotates the sky 1:1, 2-hand pinch zooms, quick pinch tap selects, swipe clears.",
  enabledChannels: {
    aim: true,
    select: true,
    pan: true,
    zoom: true,
    grabThrow: true,
    close: true,
    walkDepth: false,
  },
  bindings: {
    aim: "palm-center",
    select: "pinch-release",
    pan: "pinch-drag",
    zoom: "two-hand-pinch",
    grabThrow: "pinch-grab",
    close: "swipe-away",
    walkDepth: "proxemic-scale",
  },
  pointerMapping: "comfort-box",
  comfortBox: DEFAULT_COMFORT_BOX,
  restZoneBottomY: 0.88,
  requirePalmFacing: false,
  bimanualGraceMs: 140,
  adaptiveIdleNeutral: true,
};

export const OPEN_HAND_DEPTH_PROFILE: UxProfileConfig = {
  id: "open-hand-depth",
  name: "Open Hand + Depth Push",
  description:
    "Open hand glides cursor, push open hand forward (Depth Map) to click, pinch-drag rotates, 2-hand pinch zooms.",
  enabledChannels: {
    aim: true,
    select: true,
    pan: true,
    zoom: true,
    grabThrow: true,
    close: true,
    walkDepth: false,
  },
  bindings: {
    aim: "palm-center",
    select: "depth-poke",
    pan: "pinch-drag",
    zoom: "two-hand-pinch",
    grabThrow: "fist-grab",
    close: "swipe-away",
    walkDepth: "dense-depth",
  },
  pointerMapping: "comfort-box",
  comfortBox: DEFAULT_COMFORT_BOX,
  restZoneBottomY: 0.88,
  requirePalmFacing: false,
  bimanualGraceMs: 140,
  adaptiveIdleNeutral: true,
};

export const BUILTIN_UX_PROFILES: readonly UxProfileConfig[] = [
  SKY_HAND_CLASSIC_PROFILE,
  OPEN_HAND_DEPTH_PROFILE,
  DEFAULT_UX_PROFILE,
  {
    id: "visionos-gaze",
    name: "VisionOS Eye-Gaze + Pinch",
    description: "Look to aim via 478-pt iris gaze; relaxed lap pinch selects or 1:1 drags.",
    enabledChannels: {
      aim: true,
      select: true,
      pan: true,
      zoom: true,
      grabThrow: true,
      close: true,
      walkDepth: false,
    },
    bindings: {
      aim: "eye-gaze",
      select: "pinch-down",
      pan: "pinch-drag",
      zoom: "two-hand-pinch",
      grabThrow: "pinch-grab",
      close: "open-palm-hold",
      walkDepth: "proxemic-scale",
    },
    pointerMapping: "comfort-box",
    comfortBox: DEFAULT_COMFORT_BOX,
    restZoneBottomY: 0.92,
    requirePalmFacing: false,
    bimanualGraceMs: 140,
    adaptiveIdleNeutral: true,
  },
  {
    id: "classic-joystick",
    name: "Classic Index + Fist Stick",
    description: "Full-frame index-ray pointing, velocity-joystick fist pan & 2-hand palm spread zoom.",
    enabledChannels: {
      aim: true,
      select: true,
      pan: true,
      zoom: true,
      grabThrow: false,
      close: true,
      walkDepth: false,
    },
    bindings: {
      aim: "index-ray",
      select: "pinch-down",
      pan: "fist-velocity",
      zoom: "two-hand-palm",
      grabThrow: "fist-grab",
      close: "open-palm-hold",
      walkDepth: "proxemic-scale",
    },
    pointerMapping: "full-frame",
    comfortBox: DEFAULT_COMFORT_BOX,
    restZoneBottomY: 0.94,
    requirePalmFacing: false,
    bimanualGraceMs: 0,
    adaptiveIdleNeutral: false,
  },
  {
    id: "hands-free-gameface",
    name: "Hands-Free Head + Brow/Walk",
    description: "Head-steer cursor, speech-locked brow-raise select & proxemic walk-in zoom.",
    enabledChannels: {
      aim: true,
      select: true,
      pan: false,
      zoom: true,
      grabThrow: false,
      close: false,
      walkDepth: true,
    },
    bindings: {
      aim: "head-steer",
      select: "brow-raise",
      pan: "fist-drag",
      zoom: "walk-depth",
      grabThrow: "pinch-grab",
      close: "open-palm-hold",
      walkDepth: "proxemic-scale",
    },
    pointerMapping: "comfort-box",
    comfortBox: DEFAULT_COMFORT_BOX,
    restZoneBottomY: 0.9,
    requirePalmFacing: false,
    bimanualGraceMs: 140,
    adaptiveIdleNeutral: true,
  },
];

export type RecordedScenarioId =
  | "viewport-navigation"
  | "room-geometry"
  | "jitter-precision"
  | "multi-person-crossing"
  | "full-body-feet-mocap"
  | "workspace-objects-tags"
  | "wide-angle-face-gaze"
  | "dark-room-lowlight"
  | "captured"
  | "uploaded";

export interface AbcMethodProfile {
  id: AbcSlotId;
  name: string;
  tagline: string;
  /** Optional suite scope this method targets (defaults to hands/pipeline) */
  suiteId?: AbcSuiteId;
  handEngineId: string;
  poseEngineId: string;
  geometryEngineId: string;
  /** Generalized per-category engine overrides across all built-in and custom categories */
  engines?: Partial<Record<CategoryId, string>>;
  smoothingProfile: SmoothingProfileId;
  kinematicFilter?: KinematicFilterMode;
  minCutoffHz: number;
  betaSpeed: number;
  deadzone: number;
  pinchThreshold: number;
  edgeThreshold: number;
  panGain: number;
  zoomGain: number;
  darkRoomBoost?: boolean;
  /** Optional per-model serving parameter variant for A/B/C testing (e.g., MPS vs CPU, 384px vs 640px) */
  modelParams?: ModelParamsMap;
  /** Optional response curve / shaper variant for A/B/C testing (e.g., Fine vs Sky 10/30/100x zoom) */
  actionShapers?: Partial<ActionShapersConfig>;
}

export interface AbcDomainMetrics {
  /** Pose / Mocap */
  boneLengthVariancePct?: number | null;
  footSkatePx?: number | null;
  /** World-grounded 3D avatar foot-skate metric (mm/s) */
  footSkateMmPerSec?: number | null;
  /** True when active pose engine provides native 6DoF bone quaternions (ARKit / SMPL-X / Vision3D) */
  hasNativeRotations?: boolean | null;
  jointVisibilityPct?: number | null;
  multiPersonCount?: number | null;
  /** Multi-Subject MOT / Re-ID */
  idSwitches?: number | null;
  reIdRecoveryPct?: number | null;
  operatorLockStabilityPct?: number | null;
  /** Segmentation & Hair Matting */
  maskTemporalIou?: number | null;
  alphaEdgeSharpness?: number | null;
  instanceCount?: number | null;
  /** Depth */
  depthTemporalFlicker?: number | null;
  depthDynamicRange?: number | null;
  isMetricDepth?: boolean | null;
  /** Face & Gaze */
  gazeJitterDeg?: number | null;
  wideAngleLockPct?: number | null;
  blendshapeCount?: number | null;
  /** Objects & HOI */
  objectsPerFrame?: number | null;
  labelStabilityPct?: number | null;
  has6DoF?: boolean | null;
  /** Motion & Point Tracking */
  pointSurvivalPct?: number | null;
  reDetections?: number | null;
  flowSmoothness?: number | null;
  /** Geometry & Calibration */
  lineStabilityPct?: number | null;
  edgeDensity?: number | null;
  hasGravityCal?: boolean | null;
  /** Semantics / VLM / OCR */
  ttftMs?: number | null;
  ocrWordStabilityPct?: number | null;
  /** Audio / ASD */
  speakerLockPct?: number | null;
  vadLatencyMs?: number | null;
  /** Preprocess / Dark-Room */
  lowLightLockLiftPct?: number | null;
  addedLatencyMs?: number | null;
  fastLaneStarvationPct?: number | null;
  verifiedFramePct?: number | null;
  fallbackFrames?: number | null;
}

export interface AbcMethodMetrics {
  id: AbcSlotId;
  suiteId?: AbcSuiteId;
  frames: number;
  durationSec: number;
  avgFps: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  pointerJitterPx: number;
  detectionRatePct: number;
  pinchCount: number;
  activeEngineLabel: string;
  score: number;
  domainMetrics?: AbcDomainMetrics;
}

export function createEmptyMethodMetrics(
  id: AbcSlotId,
  suiteId: AbcSuiteId = "hands",
): AbcMethodMetrics {
  return {
    id,
    suiteId,
    frames: 0,
    durationSec: 0,
    avgFps: 0,
    avgLatencyMs: 0,
    p95LatencyMs: 0,
    pointerJitterPx: 0,
    detectionRatePct: 0,
    pinchCount: 0,
    activeEngineLabel: "—",
    score: 0,
    domainMetrics: {},
  };
}

export function createEmptyMetricsMap(
  suiteId: AbcSuiteId = "hands",
): Record<AbcSlotId, AbcMethodMetrics> {
  return {
    A: createEmptyMethodMetrics("A", suiteId),
    B: createEmptyMethodMetrics("B", suiteId),
    C: createEmptyMethodMetrics("C", suiteId),
  };
}

export type EngineRuntime =
  | "browser-webgpu"
  | "browser-wasm"
  | "browser-cpu"
  | "apple-vision-ane"
  | "coreml-native"
  | "coreml-ep"
  | "mlx"
  | "onnx"
  | "opencv"
  | "webaudio"
  | "external";

export type EngineStatus =
  | "ready"
  | "active"
  | "loading"
  | "lazy"
  | "downloadable"
  | "needs-setup"
  | "missing-weights"
  | "offline"
  | "error";

export type EngineAvailabilityTier = "ready" | "downloadable" | "exportable" | "external";

export type EngineLane = "fast-60hz" | "medium-25hz" | "slow-3hz" | "on-demand";

export type CategoryRoutingState =
  | "switching"
  | "warming"
  | "live"
  | "fallback"
  | "unavailable"
  | "on-demand"
  | "simulated";

/**
 * Distinguishes expected "not live yet" states (NOT a bug) from genuine runtime failures:
 * - `router-offline`: Local :8770 router isn't running or is restarting (run `make` or click Start :8770)
 * - `setup-required`: Model weights or optional Python package not installed yet (run `make setup-all`)
 * - `awaiting-input`: External stream/device hasn't connected yet (e.g., ARKit/VMC UDP or Push ingest)
 * - `error`: Genuine model failure or timeout while the service is live
 */
export type RoutingUnavailableKind =
  | "router-offline"
  | "setup-required"
  | "awaiting-input"
  | "error";

export interface CategoryRoutingStatus {
  requestedModelId: string;
  actualModelId: string | null;
  /** Concise runtime execution badge (e.g. "WebGPU", "Apple ANE", "Python ORT", "OpenCV", "MLX", "Simulated") */
  runtimeTag: string;
  state: CategoryRoutingState;
  epoch: number;
  /** Monotonic counter resetting to 0 on every model switch — proves verified execution from the new model */
  framesFromModel: number;
  latencyMs: number | null;
  /** Optional model output signature (e.g. "21pt-3D", "ANE-2D", "133pt+feet", "64×36 ONNX") */
  signature?: string | null;
  reason?: string;
  /** Structured non-bug vs error classification when `state === "unavailable"` */
  unavailableKind?: RoutingUnavailableKind;
  /** Concrete next-step hint when not live (e.g. "Run `make` or click Start :8770") */
  remediationHint?: string;
  /** Structured confirmation of parameters actually applied by the running model (zero console spam) */
  appliedParams?: Record<string, unknown>;
  /** Parameters provided by the session that this active model does not consume (e.g. openVocabPrompts on AprilTag) */
  ignoredParams?: string[];
  /** Number of detections/primitives produced on the latest execution (distinguishes 0 hits from stalled) */
  detectionsCount?: number;
  /** Latest non-fatal runner error captured structurally instead of silently swallowed */
  lastError?: string | null;
}

export interface ModelAuditEntry {
  id: string;
  category: CategoryId;
  shortLabel: string;
  runtimeTag: string;
  available: boolean;
  runs: number;
  nonEmptyRuns: number;
  errors: number;
  lastError: string | null;
  p50Ms: number | null;
  p95Ms: number | null;
  lastMs: number | null;
  effectiveHz: number | null;
  lastDetections: number | null;
  appliedParams: Record<string, unknown>;
  ignoredParams: string[];
  contractOk: boolean;
}

export interface BackendAuditReport {
  ok: boolean;
  generatedAtMs: number;
  models: ModelAuditEntry[];
}

export interface CustomCategoryOutput {
  engineId?: string;
  label?: string;
  scalar?: number | null;
  scalarUnit?: string;
  boxes?: Array<{ x: number; y: number; w: number; h: number; label?: string; score?: number; color?: string }>;
  points?: Array<{ x: number; y: number; label?: string; color?: string }>;
  labels?: string[];
  heatmapBase64?: string;
  width?: number;
  height?: number;
  raw?: Record<string, unknown>;
}

export type DimensionSupportLevel = "native" | "derived" | "unsupported";

export interface RouterEngineDescriptor {
  id: string;
  modality: CategoryId;
  label: string;
  shortLabel: string;
  /** Self-describing plain-English display name & note so plugins never need manual human-labels entries */
  displayName?: string;
  plainNote?: string;
  runtimeTag?: string;
  signature?: string;
  /** Optional backend /api/infer task key for dynamic lane scheduling */
  backendTask?: string;
  /** Optional optimal capture width in px for local inference (avoids low-res starvation on OCR/YOLO/AprilTag) */
  preferredInputWidth?: number;
  /** Optional model-declared serving controls auto-rendered in the Tune drawer */
  servingControls?: readonly ServingControlSpec[];
  /** Optional capability tags checked by multi-category gesture primitives (e.g. "iris-gaze", "blendshapes-52", "dense-depth", "pose-3d") */
  capabilities?: readonly string[];
  /** First-class per-dimension support contract (`native` | `derived` | `unsupported`) */
  dimensionSupport?: Readonly<Record<string, DimensionSupportLevel>>;
  /** Idle memory teardown TTL in ms for heavy models */
  idleTtlMs?: number;
  runtime: EngineRuntime;
  location: "browser" | "backend" | "external";
  available: boolean;
  status: EngineStatus;
  statusDetail: string;
  /** Honest deployment tier so nothing is hidden or fake */
  tier?: EngineAvailabilityTier;
  /** Execution cadence lane on Apple Silicon / local router */
  lane?: EngineLane;
  /** Execution worker pool on local router (`ane` | `inproc-fast` | `worker-onnx` | `worker-heavy`) */
  workerPool?: "ane" | "inproc-fast" | "worker-onnx" | "worker-heavy";
  /** Optional 1-click download model key for POST /api/models/install */
  downloadKey?: string | null;
  setupCommand?: string;
  avgLatencyMs?: number | null;
  p95LatencyMs?: number | null;
  fps?: number | null;
  notes: string;
}

export interface RouterSlotConfig {
  enabled: boolean;
  primaryEngineId: string;
  fallbackEngineId: string | null;
  compareEngineId: string | null;
}

export type RouterConfigMap = Record<ModalityId, RouterSlotConfig> &
  Record<string, RouterSlotConfig>;

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface NormBBox {
  x: number;
  y: number;
  w: number;
  h: number;
  score?: number;
}

export interface SpatialLandmark extends Vec3 {
  visibility?: number;
  presence?: number;
}

export interface SpatialHand {
  id: string;
  /** Optional owning subject track ID in multi-person rooms */
  subjectTrackId?: string | null;
  handedness: "Left" | "Right" | "Unknown";
  score: number;
  /** 21 normalized viewport landmarks (x, y in 0..1, z relative) */
  landmarks: SpatialLandmark[];
  /** Optional 21 metric 3D world landmarks (meters relative to wrist) */
  worldLandmarks?: SpatialLandmark[];
  /** Optional parametric MANO pose parameters (e.g., from WiLoR-mini / Hamba) */
  manoPose?: number[];
  /** Optional classified dynamic gesture label (e.g., from HaGRID / MediaPipe GestureRecognizer) */
  semanticGesture?: string | null;
  semanticGestureScore?: number | null;
  /** Normalized thumb-index tip distance (0 = touching) */
  pinchDistance: number;
  /** All 4 scale-normalized thumb-to-fingertip chord distances (index, middle, ring, pinky) */
  pinchDistances?: { index: number; middle: number; ring: number; pinky: number };
  /** Wrist roll rotation angle in degrees (-180..+180) */
  wristRollDeg?: number;
  /** Per-finger anatomical PIP/DIP joint flexion angles in degrees */
  fingerFlexionDeg?: {
    index: { pip: number; dip: number };
    middle: { pip: number; dip: number };
    ring: { pip: number; dip: number };
    pinky: { pip: number; dip: number };
  };
  /** Optional fine-motor pinch micro-tremor frequency estimate (Hz) */
  tremorHz?: number | null;
  /** Normalized openness 0 (closed fist) .. 1 (splayed open palm) */
  openness: number;
  /** Center of palm in viewport coords (0..1) */
  palmCenter: Vec2;
  /** Dominant pointing fingertip (index tip) in viewport coords (0..1) */
  indexTip: Vec2;
  /** Estimated hand scale proxy for relative depth (wrist to middle MCP) */
  scaleNorm: number;
  /** Optional biomechanical 3D/2D anatomy fields populated by extractHandAnatomy */
  fingerCurls?: FingerCurlVector;
  pinchRatio?: number;
  palmFacing?: number;
  inEngagementZone?: boolean;
  /** Engine ID that produced this hand observation */
  engineId?: string;
}

export interface SpatialGaze {
  yawDeg: number;
  pitchDeg: number;
  screenNorm?: Vec2;
  /** Scene-level gaze target (e.g., Gaze-LLE in-frame target + probability) */
  inFrameProb?: number;
  targetObjectId?: string | null;
  confidence: number;
}

export interface SpatialFace {
  id?: string;
  subjectTrackId?: string | null;
  /** Optional persistent identity ID/name from InsightFace AdaFace/ArcFace */
  identityId?: string | null;
  displayName?: string | null;
  /** Normalized face center (0..1) */
  center: Vec2;
  /** Optional normalized face bounding box */
  bbox?: NormBBox;
  /** Relative face bounding scale (proxy for distance to camera) */
  scaleNorm: number;
  /** Head Euler angles in degrees */
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  /** Optional 4x4 row-major facial transformation matrix */
  transformMatrix?: number[];
  /** Optional 52 ARKit-compatible blendshapes (0..1) */
  blendshapes?: Record<string, number>;
  /** Zero-trust allowlist of blendshapes genuinely emitted by this model (undefined = all 52 ARKit) */
  supportedBlendshapes?: readonly string[];
  /** Origin of expression signals (`arkit-52` native vs geometric proxies) */
  expressionSource?: "arkit-52" | "vision-76" | "geometry-106";
  /** Optional Facial Action Units (e.g., AU-SMIRK) */
  actionUnits?: Record<string, number>;
  /** Metric camera-to-face distance in cm estimated from 11.7mm biological iris / IPD */
  metricDistanceCm?: number | null;
  /** Derived speech viseme label (A, E, I, O, U, M, F, Rest) */
  viseme?: string | null;
  /** Left/right facial expression asymmetry score (0 = symmetric .. 1 = strong asymmetric) */
  asymmetryScore?: number | null;
  /** Instantaneous micro-expression muscle velocity (sum |Δbs|/Δt) */
  expressionVelocity?: number | null;
  /** Apple Vision VNDetectFaceCaptureQualityRequest score (0..1) */
  captureQuality?: number | null;
  /** InsightFace buffalo_s demographic & Re-ID quality telemetry */
  age?: number | null;
  gender?: string | null;
  reIdSimilarity?: number | null;
  embeddingNorm?: number | null;
  /** Optional refined 2-stage eye gaze or scene gaze target */
  gaze?: SpatialGaze;
  /** Optional key landmarks (subset 25/68/76/106 or demand-gated full 478) */
  landmarks?: SpatialLandmark[];
  engineId?: string;
}

export type Quat4 = [number, number, number, number];

export type HumanoidBoneName =
  | "hips"
  | "spine"
  | "chest"
  | "upperChest"
  | "neck"
  | "head"
  | "leftShoulder"
  | "leftUpperArm"
  | "leftLowerArm"
  | "leftHand"
  | "rightShoulder"
  | "rightUpperArm"
  | "rightLowerArm"
  | "rightHand"
  | "leftUpperLeg"
  | "leftLowerLeg"
  | "leftFoot"
  | "leftToes"
  | "rightUpperLeg"
  | "rightLowerLeg"
  | "rightFoot"
  | "rightToes"
  | "leftThumbMetacarpal"
  | "leftThumbProximal"
  | "leftThumbDistal"
  | "leftIndexProximal"
  | "leftIndexIntermediate"
  | "leftIndexDistal"
  | "leftMiddleProximal"
  | "leftMiddleIntermediate"
  | "leftMiddleDistal"
  | "leftRingProximal"
  | "leftRingIntermediate"
  | "leftRingDistal"
  | "leftLittleProximal"
  | "leftLittleIntermediate"
  | "leftLittleDistal"
  | "rightThumbMetacarpal"
  | "rightThumbProximal"
  | "rightThumbDistal"
  | "rightIndexProximal"
  | "rightIndexIntermediate"
  | "rightIndexDistal"
  | "rightMiddleProximal"
  | "rightMiddleIntermediate"
  | "rightMiddleDistal"
  | "rightRingProximal"
  | "rightRingIntermediate"
  | "rightRingDistal"
  | "rightLittleProximal"
  | "rightLittleIntermediate"
  | "rightLittleDistal";

export type PoseRigFormat =
  | "mediapipe-33"
  | "apple-vision-17"
  | "apple-vision-19"
  | "arkit-91"
  | "rtmw-133"
  | "halpe-26"
  | "sapiens-308"
  | "mhr"
  | "smplx"
  | "custom";

export interface SpatialJointRotationEntry {
  bone?: HumanoidBoneName;
  joint?: string;
  quat?: Quat4;
  eulerDeg?: Vec3;
  confidence?: number;
}

export interface SpatialSmplxParams {
  /** 21 body joints * 3 axis-angle floats */
  bodyPoseAxisAngle: number[];
  /** Root global orientation (3 axis-angle floats) */
  globalOrient: number[];
  /** Root metric translation in meters */
  transl: Vec3;
  /** Optional 10-dim SMPL-X shape betas */
  betas?: number[];
  /** Optional 15-joint * 3 left hand axis-angle */
  leftHandPose?: number[];
  /** Optional 15-joint * 3 right hand axis-angle */
  rightHandPose?: number[];
  /** Optional FLAME / SMPL-X facial expression vector */
  expression?: number[];
}

export interface SpatialPose {
  id?: string;
  subjectTrackId?: string | null;
  rigFormat: PoseRigFormat;
  /** Normalized 2D/2.5D joints in viewport space (0..1) */
  landmarks: SpatialLandmark[];
  /** Optional metric 3D joints in meters */
  worldLandmarks?: SpatialLandmark[];
  /** Optional root translation in meters */
  rootMeters?: Vec3;
  /** Apple Vision 3D Body / ARKit measured height in meters & estimation mode */
  bodyHeightM?: number | null;
  heightEstimation?: "measured" | "reference";
  /** Apple Vision 3D Body 4x4 root-to-camera extrinsic matrix */
  cameraOriginMatrix?: number[];
  /** Anatomical joint angles (deg): leftElbow, rightElbow, leftKnee, rightKnee, leftShoulder, rightShoulder, spineTilt */
  jointAnglesDeg?: Record<string, number>;
  /** Demand-gated 3D joint rotations (canonical named bone quats, legacy Euler entries, or raw Swift Quat4 tuples) */
  jointRotations?: Array<SpatialJointRotationEntry | Quat4>;
  /** Raw index-aligned unit quaternions [qx, qy, qz, qw] (e.g. Apple Vision 17-joint localPosition) */
  localQuats?: Quat4[];
  /** Named bone quaternion map emitted natively by ARKit / VMC / SMPL-X runners */
  boneQuats?: Partial<Record<HumanoidBoneName, Quat4>>;
  /** Optional parametric SMPL-X / EHM-s pose & shape vector (PEAR / NLF-S+smplfitter / SAT-HMR) */
  smplx?: SpatialSmplxParams | null;
  /** Optional LiDAR / IMU floor normal & height from ARKit companion sender */
  floorPlane?: { normal: Vec3; yOffsetM: number } | null;
  /** Ergonomic desk posture telemetry */
  postureMetrics?: { forwardHeadDeg: number; shoulderTiltDeg: number; slouchScore: number };
  /** Foot ground-contact booleans for gait & jump detection */
  footContact?: { left: boolean; right: boolean };
  /** Stage floor-zone status from 3D stage-box arbitrator */
  stageZone?: "inside" | "entering" | "outside";
  /** Optional normalized bounding box around skeleton */
  bbox?: NormBBox;
  /** True when foot/toe keypoints are present (e.g., rtmw-133, halpe-26, mediapipe-33, arkit-91, smplx) */
  hasFeet?: boolean;
  /** True when `worldLandmarks` and anatomical L/R labels were already extracted from a horizontally mirrored frame */
  worldMirrored?: boolean;
  score: number;
  engineId?: string;
}

export interface SpatialAvatarFootLock {
  locked: boolean;
  weight: number;
  anchorM: Vec3;
  contactSpeedMs: number;
}

export interface SpatialAvatarPose {
  subjectTrackId: string | null;
  sourceRig: PoseRigFormat;
  engineId: string;
  /** Gravity-aligned world root (pelvis) position in meters (Y=0 is physical floor) */
  rootPositionM: Vec3;
  /** Gravity-aligned world root orientation unit quaternion [qx, qy, qz, qw] */
  rootRotationQuat: Quat4;
  /** Canonical 55-bone local-space VRM/Humanoid unit quaternions */
  bones: Partial<Record<HumanoidBoneName, Quat4>>;
  /** World-space bone orientations (e.g. head, chest) for non-hierarchical world-space renderers */
  worldBones?: Partial<Record<HumanoidBoneName, Quat4>>;
  /** Solved world-space joint positions (meters, Y=0 floor) for fast 3D rendering & IK inspection */
  worldJointsM: Partial<Record<HumanoidBoneName, Vec3>>;
  /** True when hips/knees/ankles are genuinely visible in-frame; false in seated/upper-body desk framing */
  lowerBodyTracked?: boolean;
  /** Auto-calibrated standing height in meters (zero T-pose required) */
  scaleHeightM: number;
  /** Smooth walk-in / walk-out opacity & blend factor (0..1) */
  presenceAlpha: number;
  /** True when torso faces camera; false when turned away (360° spin continuity) */
  facingCamera: boolean;
  /** Continuously unwrapped pelvis yaw in degrees */
  turnYawDeg: number;
  /** True when rotations came directly from ARKit / SMPL-X / Vision3D quats vs analytical IK */
  hasNativeRotations: boolean;
  /** Contact-aware Two-Bone IK foot-locking status */
  footLock: {
    left: SpatialAvatarFootLock;
    right: SpatialAvatarFootLock;
  };
  /** Instantaneous planted foot-skate drift telemetry in mm/s */
  footSkateMmPerSec: number;
  stageZone: "inside" | "entering" | "outside";
  /** Optional fused 52 ARKit facial blendshapes */
  blendshapes?: Record<string, number>;
}

export type BodyLocomotionState =
  | "idle"
  | "walking"
  | "running"
  | "strafing"
  | "crouching"
  | "sitting"
  | "jumping"
  | "airborne"
  | "landing";

export type BodyActionKind =
  | "walk-in"
  | "walk-out"
  | "jump"
  | "squat"
  | "wave-left"
  | "wave-right"
  | "clap"
  | "raise-both-hands"
  | "swipe-left"
  | "swipe-right"
  | "punch"
  | "kick"
  | "spin-360"
  | "bow"
  | "point-at-wall"
  | "touch-wall"
  | "hold-prop";

export interface SpatialBodyActionEvent {
  seq: number;
  kind: BodyActionKind;
  confidence: number;
  startedAtMs: number;
  wallUv?: Vec2 | null;
  objectLabel?: string | null;
}

export interface SpatialBodyActionState {
  locomotion: BodyLocomotionState;
  stance: "standing" | "crouching" | "sitting" | "leaning" | "arms-raised" | "airborne";
  activeActions: BodyActionKind[];
  events: SpatialBodyActionEvent[];
  wallCursor?: {
    u: number;
    v: number;
    distanceM: number;
    hand: "Left" | "Right" | "Gaze";
    confidence: number;
  } | null;
  /** Optional neural causal classifier prediction (SkateFormer / InfoGCN) */
  neuralAction?: { label: string; confidence: number; engineId: string } | null;
  engineId?: string;
}

export interface ProjectorStageCalibration {
  calibratedAtMs: number;
  source: "apriltag-4corner" | "arkit-lidar" | "manual";
  wallPlane: {
    originM: Vec3;
    normal: Vec3;
    rightAxis: Vec3;
    upAxis: Vec3;
    widthM: number;
    heightM: number;
  };
  floorPlane: {
    normal: Vec3;
    yOffsetM: number;
  };
  /** Active performer 3D floor bounding box in room meters */
  stageBoxM: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };
  cameraIntrinsics?: { fxNorm: number; fyNorm: number };
  mirrorMode: boolean;
}

export interface SpatialDepthField {
  width: number;
  height: number;
  /** Base64-encoded Uint8Array (length = width * height, 0 = far, 255 = near) */
  gridBase64: string;
  mode: "proxy" | "relative" | "metric";
  /** Foreground subject normalized closeness 0 (far) .. 1 (very near) */
  subjectDepthNorm: number;
  /** Optional metric estimates when running Depth Pro 2 / DA3-Metric / MoGe-2 / LiDAR */
  subjectDepthM?: number | null;
  nearM?: number | null;
  farM?: number | null;
  engineId?: string;
}

export interface SpatialEdgeField {
  width: number;
  height: number;
  /** Base64-encoded Uint8Array (length = width * height, edge magnitude 0..255) */
  gridBase64: string;
  /** Mean normalized edge density 0..1 */
  density: number;
  engineId?: string;
}

export interface SpatialLineSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  angleDeg: number;
  strength: number;
  /** Optional LSD stroke width (px) & Number of False Alarms statistical confidence */
  widthPx?: number;
  nfa?: number;
  /** Optional Manhattan 3D vanishing-point axis assignment */
  axisGroup?: "x" | "y" | "z" | "other";
}

export type SpatialSurfaceKind = "ledge" | "ramp" | "wall" | "contour";

export interface SpatialSurface {
  /** Stable persistent ID across frames (survives jitter & brief occlusion) */
  id: string;
  /** Ordered polyline vertices in normalized camera space (0..1) */
  points: Vec2[];
  /** Unit surface normal pointing toward the upward / bounce side in normalized camera coords */
  normal: Vec2;
  /** Orientation angle in degrees (0=horizontal, 90=vertical) */
  angleDeg: number;
  /** Semantic physics class relative to gravity/horizon */
  kind: SpatialSurfaceKind;
  /** Total normalized polyline length */
  lengthNorm: number;
  /** Combined temporal persistence & detector confidence (0..1) */
  confidence: number;
  /** Accumulated frames supporting this edge */
  hits: number;
  /** True when frozen/locked as a persistent collider surface */
  locked: boolean;
  /** False when explicitly toggled off by the user/app without deleting */
  enabled?: boolean;
  /** True when manually drawn by the user instead of vision-detected */
  manual?: boolean;
  /** Optional estimated depth closeness (0=far..1=near) sampled along the edge from frame.depth */
  depthNorm?: number | null;
  /** Depth discontinuity contrast across the edge normal (high=real foreground ledge, low=flat texture) */
  depthContrast?: number | null;
  /** Surface normal angle fold (degrees) across the edge normal from `frame.normals` (high=real corner crease) */
  normalFoldDeg?: number | null;
  /** True when horizontal ledges act as one-way jump-through platforms (objects pass upward and land on top) */
  oneWay?: boolean;
  /** Recommended minimum normalized collider capsule thickness */
  thicknessNorm?: number;
  /** True when a foreground person/hand currently overlaps this locked surface */
  occludedByForeground?: boolean;
}

export type SpatialEdgeLockMode = "scanning" | "locked";

export interface SpatialEdgeLockState {
  mode: SpatialEdgeLockMode;
  /** Number of frames accumulated since last clear/rescan */
  scanFrames: number;
  /** Stabilized / locked surfaces ready for rendering & physics collision */
  surfaces: SpatialSurface[];
  /** True when camera homography is actively warping locked surfaces */
  homographyTracked: boolean;
  /** Mean stability/confidence 0..1 across active surfaces */
  stability: number;
  /** Candidate segments rejected on the latest tick because they overlapped foreground person/hands */
  foregroundMaskedCount: number;
}

export interface SpatialMaskField {
  width: number;
  height: number;
  /** Base64-encoded Uint8Array (0..255 foreground confidence / hair-level alpha matte) */
  gridBase64: string;
  instanceCount: number;
  coverage: number;
  /** True when continuous sub-pixel alpha matting (RVM / BiRefNet / SAM2Matting) vs binary mask */
  isAlphaMatte?: boolean;
  /** Demand-gated RVM decontaminated foreground RGB JPEG (base64) for halo-free compositing */
  foregroundRgbBase64?: string | null;
  /** Soft hair-alpha band fraction (0.05 < alpha < 0.95) */
  softAlphaFraction?: number | null;
  /** Recurrent temporal motion energy delta (||r4_t - r4_{t-1}||) */
  motionEnergyDelta?: number | null;
  engineId?: string;
}

export interface SpatialInstanceMaskEntry {
  instanceId: number;
  kind: "person" | "object";
  subjectTrackId?: string | null;
  objectTrackId?: string | null;
  label?: string;
  bbox: NormBBox;
  coverage: number;
}

export interface SpatialInstanceMaskSet {
  width: number;
  height: number;
  /** Base64-encoded Uint8Array where 0=background and 1..N=instanceId */
  idMapBase64: string;
  /** Optional continuous 0..255 alpha matte for hair-strand compositing */
  alphaBase64?: string | null;
  instances: SpatialInstanceMaskEntry[];
  engineId?: string;
}

export interface SpatialBodyPartMap {
  width: number;
  height: number;
  /** Base64-encoded Uint8Array class IDs (0..27 for Sapiens 28-class parsing) */
  classMapBase64: string;
  classLabels: string[];
  engineId?: string;
}

export interface SpatialTrackedPoint {
  id: string;
  x: number;
  y: number;
  z?: number;
  vx: number;
  vy: number;
  /** Optional recent trail in normalized viewport coords for visualization */
  trail?: Vec2[];
  occluded: boolean;
  confidence: number;
}

export interface SpatialFlowField {
  width: number;
  height: number;
  meanVx: number;
  meanVy: number;
  magnitude: number;
  /** Optional coarse 16x9 velocity vector grid for live overlay arrows */
  gridCols?: number;
  gridRows?: number;
  vectors?: Array<{ vx: number; vy: number }>;
  /** Demand-gated differential flow physics: optical expansion/loom (div), spin/vorticity (curl), FOE & TTC */
  divergence?: number;
  curl?: number;
  foe?: Vec2 | null;
  ttcSec?: number | null;
  /** Demand-gated Apple Vision parabolic throw trajectories */
  trajectories?: Array<{ points: Vec2[]; confidence: number }>;
  /** Demand-gated Apple Vision homographic camera ego-motion delta */
  homographyDelta?: { dx: number; dy: number; scale: number; rotDeg: number };
  engineId?: string;
}

export interface SpatialNormalField {
  width: number;
  height: number;
  /** Compact RGB-encoded base64 normal map (width * height * 3) */
  rgbBase64: string;
  engineId?: string;
}

export interface SpatialPose6DoF {
  positionM: Vec3;
  /** Unit quaternion [x, y, z, w] */
  rotationQuat: [number, number, number, number];
  /** Euler angles (roll, pitch, yaw in degrees) */
  eulerDeg?: Vec3;
  /** PnP pixel reprojection error */
  reprojErrorPx?: number | null;
  sizeM?: Vec3;
}

export interface SpatialObject {
  trackId: string;
  label: string;
  score: number;
  bbox: NormBBox;
  orientedBox?: { cx: number; cy: number; w: number; h: number; angleDeg: number };
  instanceMaskId?: number | null;
  pose6DoF?: SpatialPose6DoF | null;
  /** Hand-Object Interaction (HOI) link to the subject holding/touching this object */
  heldBySubjectId?: string | null;
  /** Subjects currently gazing at this object (Gaze-LLE / ray intersection) */
  gazedBySubjectIds?: string[];
  promptSource?: "closed-set" | "text-prompt" | "visual-exemplar" | "prompt-free" | "fiducial";
  /** Project ID when detected via a persistent Gear 2 visual exemplar pack */
  exemplarPackId?: string;
  engineId?: string;
}

export interface SpatialFiducial {
  family: string;
  id: number;
  corners: Vec2[];
  center: Vec2;
  pose6DoF?: SpatialPose6DoF | null;
  payload?: string | null;
}

export interface SpatialOcrBlock {
  text: string;
  bbox: NormBBox;
  /** Optional 4-point rotated quadrilateral corners (TL, TR, BR, BL) */
  quad?: Vec2[];
  confidence: number;
}

export interface SpatialSceneSemantics {
  updatedAtMs: number;
  caption?: string | null;
  vlmPrompt?: string | null;
  vlmAnswer?: string | null;
  ocrBlocks?: SpatialOcrBlock[];
  fiducials?: SpatialFiducial[];
  /** Demand-gated Apple Vision 1,000-class scene taxonomy tags */
  sceneTags?: Array<{ label: string; score: number }>;
  /** MLX VLM generation performance telemetry */
  vlmStats?: {
    promptTps?: number | null;
    genTps?: number | null;
    tokens?: number | null;
    peakMemGb?: number | null;
    ttftMs?: number | null;
  };
  actionSummary?: string | null;
  engineId?: string;
}

export interface SpatialAudioState {
  vadActive: boolean;
  /** Continuous neural Silero VAD speech probability (0..1) */
  vadProb?: number;
  rmsDb: number;
  /** Estimated fundamental vocal pitch F0 (Hz) */
  pitchHz?: number | null;
  spectralCentroidHz?: number | null;
  bandEnergy?: { low: number; voice: number; high: number };
  activeSpeakerTrackId?: string | null;
  speakerScores: Record<string, number>;
  lastTranscript?: string | null;
  engineId?: string;
}

export interface SpatialCameraCalibration3D {
  fxNorm: number;
  fyNorm: number;
  rollDeg: number;
  pitchDeg: number;
  gravityVec: Vec3;
  horizonYNorm: number;
  /** Solved 3-axis Manhattan vanishing points & real vertical FOV */
  vanishingPoints?: Vec2[];
  vfovDeg?: number | null;
  /** Demand-gated Apple Vision planar desk/monitor/whiteboard rectangles */
  rectangles?: Array<{ corners: Vec2[]; confidence: number }>;
  /** Demand-gated Apple Vision topological vector contours (SVG ready) */
  contours?: Array<{ points: Vec2[] }>;
  engineId?: string;
}

export interface SpatialPreprocessMeta {
  mode: string;
  meanLuma: number;
  boostApplied: boolean;
  addedLatencyMs: number;
  appliedGamma?: number;
  enhancedMeanLuma?: number;
  contrastLift?: number;
  shadowClipPct?: number;
  highlightClipPct?: number;
  sharpness?: number;
  kelvin?: number;
  /** Demand-gated 32-bin luminance histogram (normalized 0..1) */
  lumaHistogram?: number[];
  engineId?: string;
}

export type AcousticTriggerKind =
  | "snap"
  | "clap"
  | "knock"
  | "double-knock"
  | "whistle"
  | "speech";

export interface SpatialAcousticTrigger {
  kind: AcousticTriggerKind;
  score: number;
  atMs: number;
  label?: string;
}

export interface SpatialAcousticState {
  triggers: SpatialAcousticTrigger[];
  transcript?: string | null;
  command?: string | null;
  lastTriggerKind?: AcousticTriggerKind | null;
  lastTriggerAtMs?: number | null;
  topClasses?: Array<{ label: string; score: number }>;
  engineId?: string;
}

export interface SpatialAffectState {
  nodSeq: number;
  shakeSeq: number;
  /** Emotional valence -1 (negative) .. +1 (positive) */
  valence: number;
  /** Emotional arousal 0 (calm) .. 1 (excited) */
  arousal: number;
  /** Visual attention / focus 0..1 */
  focusScore: number;
  /** Eye-closure / yawn fatigue index 0..1 */
  fatigueScore: number;
  blinkRatePerMin: number;
  dominantEmotion: string;
  engineId?: string;
}

export interface SpatialBiometricsState {
  bpm: number | null;
  hrvMs: number | null;
  breathingRpm: number | null;
  snr: number;
  /** Normalized 0..1 PPG pulse waveform (up to 64 samples) */
  waveform: number[];
  roiBox?: NormBBox;
  ready: boolean;
  engineId?: string;
}

export interface SpatialOpticsState {
  /** Normalized 3D directional light vector (x right, y up, z toward camera) */
  lightDir: Vec3;
  /** Estimated color temperature in Kelvin (2500..9000K) */
  kelvin: number;
  /** Sharpness / focus score 0..1 */
  sharpness: number;
  /** Lens smudge / haze score 0..1 (higher = smudged/hazy) */
  smudgeScore: number;
  /** Optional Apple Vision image aesthetics score -1..+1 */
  aestheticsScore: number | null;
  /** Optional 32x18 attention saliency heatmap (Uint8 base64) */
  saliencyGridBase64?: string;
  saliencyWidth?: number;
  saliencyHeight?: number;
  salientBoxes?: NormBBox[];
  /** Demand-gated Apple Vision objectness saliency heatmap & boxes (side-by-side vs attention!) */
  objectnessGridBase64?: string;
  objectnessBoxes?: NormBBox[];
  /** Estimated indoor AC lighting flicker frequency (50 / 60 Hz or null if steady) */
  flickerHz?: number | null;
  engineId?: string;
}

export interface SpatialPointTrackState {
  active: boolean;
  seedPoint: Vec2 | null;
  bbox: NormBBox | null;
  confidence: number;
  trail: Vec2[];
  maskGridBase64?: string;
  maskWidth?: number;
  maskHeight?: number;
  points?: Array<{ id: string; x: number; y: number; visible: boolean }>;
  engineId?: string;
}

export interface SpatialGroundingState {
  prompt: string;
  points: Array<{ x: number; y: number; label: string; score?: number }>;
  boxes: Array<{ x: number; y: number; w: number; h: number; label: string; score?: number }>;
  answer?: string | null;
  latencyMs?: number;
  engineId?: string;
}

export interface SpatialScene3DPoint {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
  size?: number;
}

export interface SpatialScene3DState {
  points: SpatialScene3DPoint[];
  mode: "pointcloud" | "gaussian-splat";
  capturedAtMs: number;
  plyPath?: string | null;
  pointCount?: number;
  engineId?: string;
}

export interface SpatialAnimalPose {
  species: string;
  score: number;
  bbox?: NormBBox;
  joints: Array<{ name: string; x: number; y: number; confidence: number }>;
}

export interface SpatialWildlifeDocsState {
  animals: SpatialAnimalPose[];
  documentQuad?: Vec2[] | null;
  paragraphs?: string[];
  tables?: string[][][];
  engineId?: string;
}

export type SpatialGestureKind =
  | "idle"
  | "point"
  | "grab-pan"
  | "two-hand-scale"
  | "pinch-tap"
  | "open-palm";

export type GestureConnectionTopology =
  | "span"
  | "tether"
  | "point"
  | "arc"
  | "depth-axis"
  | "pulse";

export type GestureConnectionPhase = "approaching" | "locked" | "grace";

export interface GestureConnectionMetric {
  value: number;
  unit: string;
  normalized: number;
  band?: string;
}

/**
 * First-class physical spatial gesture reference established by `SpatialGestureEngine`.
 * Unifies elastic 2-hand zoom bands, pan anchor tethers, fingertip pinch bridges,
 * radial hold arcs, depth springs, and discrete confirmation pulses under one contract.
 */
export interface SpatialGestureConnection {
  channel: ActionChannelId;
  primitiveId: GesturePrimitiveId;
  topology: GestureConnectionTopology;
  phase: GestureConnectionPhase;
  /** "camera" = raw normalized camera coords (0..1); "viewport" = comfort-box remapped coords (0..1) */
  coordSpace: "camera" | "viewport";
  pointA: Vec2;
  pointB?: Vec2;
  anchorSpanNorm?: number;
  liveSpanNorm?: number;
  metric?: GestureConnectionMetric;
  label: string;
}

export interface SpatialControlSignals {
  active: boolean;
  /** Normalized 2D cursor (0..1, 0..1) from dominant pointer */
  pointer: { x: number; y: number; confidence: number } | null;
  /** Normalized pan velocity (-1..+1, -1..+1) from 1-hand grab-drag */
  panVelocity: Vec2;
  /** Optional per-frame direct 1:1 viewport drag delta */
  panDelta?: Vec2;
  /** Normalized scale/zoom velocity (-1..+1) from 2-hand spread/pinch or walk-depth */
  scaleVelocity: number;
  /** Exact frame-rate-independent log-zoom delta (`ln(mult_t / mult_{t-1})`) for anchored 2-hand progressive zoom */
  scaleDeltaLog?: number;
  /** Live anthropometric 2-hand zoom telemetry (drives live visual curve gauge with zero duplicate math) */
  zoomTelemetry?: {
    spanUnits: number;
    targetMultiplier: number;
    activeBand: "deadzone" | "fine" | "head" | "shoulder" | "wide";
    bodyRefSource: string;
  } | null;
  /** Normalized head/body parallax (-1..+1) */
  headParallax: Vec3;
  /** Current semantic gesture */
  gesture: SpatialGestureKind;
  /** Pinch closure 0..1 for tactile cursor feedback */
  pinchStrength: number;
  /** Edge-triggered discrete event counters */
  primaryTapSeq: number;
  dismissSeq: number;
  resetViewSeq: number;
  /** Optional v2 ergonomic HCI / grab-throw / proxemic / diagnostic channels */
  grabActive?: boolean;
  throwEvent?: SpatialThrowEvent | null;
  walkDepthNorm?: number;
  walkDepthDelta?: number;
  faceGesture?: FaceGestureKind;
  bodyGesture?: BodyGestureKind;
  diagnostics?: GestureDiagnostics | null;
  /** Active physical gesture connection reference (zoom band, pan tether, pinch contact, charge arc, etc.) */
  connection?: SpatialGestureConnection | null;
  /** Extensible outputs emitted by custom registered Gesture Primitives -> Experience Actions */
  customActions?: Record<string, { active: boolean; value?: number; seq?: number }>;
}

export interface SpatialSubject {
  /** Persistent multi-frame track ID from BoT-SORT / ByteTrack / IoU / SAM3 */
  trackId: string;
  /** Optional persistent identity hash/label from InsightFace / HAT-ReID */
  identityId?: string | null;
  displayName?: string | null;
  /** Distinct UI color hex assigned stably per trackId */
  accentColor: string;
  /** True for the currently locked Primary Operator */
  isPrimaryOperator: boolean;
  operatorScore: number;
  bbox: NormBBox;
  worldPositionM?: Vec3 | null;
  /** Per-subject 2D velocity in viewport units/sec */
  velocity?: Vec2;
  /** Seconds continuously tracked */
  dwellSec?: number;
  /** InsightFace gallery Re-ID cosine similarity */
  reIdSimilarity?: number | null;
  pose?: SpatialPose | null;
  face?: SpatialFace | null;
  hands: SpatialHand[];
  instanceMaskId?: number | null;
  speaking?: { active: boolean; probability: number };
  action?: { label: string; confidence: number } | null;
  controls: SpatialControlSignals;
}

export interface EngineCompareSnapshot {
  modality: ModalityId;
  primaryEngineId: string;
  compareEngineId: string;
  primaryLatencyMs: number | null;
  compareLatencyMs: number | null;
  primarySummary: string;
  compareSummary: string;
  deltaPx?: number | null;
}

export interface SplitWipeVisualCompare {
  mode: "ghost" | "split-wipe";
  /** Normalized split divider X position (0..1) */
  splitX: number;
  labelA: string;
  labelB: string;
  altDepth?: SpatialDepthField | null;
  altMask?: SpatialMaskField | null;
  altEdges?: SpatialEdgeField | null;
  altLines?: SpatialLineSegment[];
}

export interface ModalityFrameTiming {
  /** Monotonic ID of the source video frame that produced this modality output */
  sourceFrameId: number;
  /** Capture timestamp (ms) of the source frame that produced this modality output */
  captureTsMs: number;
  /** End-to-end latency from capture to frame publish (ms) */
  latencyMs: number;
}

export interface SpatialFrameTiming {
  /** Monotonic ID of the latest source video frame processed by the pipeline */
  sourceFrameId: number;
  /** Capture timestamp (ms) of the latest source video frame */
  captureTsMs: number;
  /** True when live video frames carry correlated IDs (webcam/recorded/phone-qr); false for unindexed MJPEG */
  videoFrameIndexed: boolean;
  /** Per-modality provenance exposing exact async lane frame skew & end-to-end latency */
  modalityFrames?: Partial<Record<CategoryId, ModalityFrameTiming>>;
}

export interface SpatialFrame {
  schemaVersion: typeof SPATIAL_SCHEMA_VERSION;
  frameSeq: number;
  timestampMs: number;
  /** Optional frame correlation & per-modality latency provenance (additive; omitted by legacy emitters) */
  timing?: SpatialFrameTiming;
  source: {
    kind: TrackerSourceKind;
    width: number;
    height: number;
    fps: number;
    mirrored: boolean;
  };
  /** Legacy v1 primary-operator projections (100% backward compatible!) */
  hands: SpatialHand[];
  face: SpatialFace | null;
  pose: SpatialPose | null;
  depth: SpatialDepthField | null;
  edges: SpatialEdgeField | null;
  lines: SpatialLineSegment[];
  segmentation: SpatialMaskField | null;
  trackedPoints: SpatialTrackedPoint[];
  motionFlow: SpatialFlowField | null;
  normals: SpatialNormalField | null;
  controls: SpatialControlSignals;
  /** Additive v2 Multi-Subject & Multi-Object Scene Graph */
  subjects?: SpatialSubject[];
  primarySubjectId?: string | null;
  faces?: SpatialFace[];
  poses?: SpatialPose[];
  objects?: SpatialObject[];
  instanceMasks?: SpatialInstanceMaskSet | null;
  bodyParts?: SpatialBodyPartMap | null;
  semantics?: SpatialSceneSemantics | null;
  audio?: SpatialAudioState | null;
  calibration3d?: SpatialCameraCalibration3D | null;
  preprocess?: SpatialPreprocessMeta | null;
  /** Frontier v3 modalities (Bio & Signals + Spatial Frontier) */
  acoustic?: SpatialAcousticState | null;
  affect?: SpatialAffectState | null;
  biometrics?: SpatialBiometricsState | null;
  optics?: SpatialOpticsState | null;
  pointTrack?: SpatialPointTrackState | null;
  grounding?: SpatialGroundingState | null;
  scene3d?: SpatialScene3DState | null;
  wildlifeDocs?: SpatialWildlifeDocsState | null;
  /** World-grounded 3D humanoid avatar & causal full-body action layer */
  avatar?: SpatialAvatarPose | null;
  avatars?: SpatialAvatarPose[];
  bodyActions?: SpatialBodyActionState | null;
  stageCalibration?: ProjectorStageCalibration | null;
  /** Stabilized / locked collision surfaces extracted from geometry edges, depth & homography */
  surfaces?: SpatialSurface[];
  edgeLock?: SpatialEdgeLockState | null;
  /** Declarative 2D/3D spatial zone states & recipe SignalBus outputs (omitted when no recipe is active) */
  zones?: Record<string, SpatialZoneState>;
  recipeSignals?: Record<string, number>;
  /** Active engines, verified routing statuses, custom category outputs & benchmarking metadata */
  activeEngines: Partial<Record<CategoryId, string>>;
  routingStatus?: Record<string, CategoryRoutingStatus>;
  customOutputs?: Record<string, CustomCategoryOutput>;
  compare?: EngineCompareSnapshot | null;
  /** Optional ghost overlay from a secondary A/B/C method running in parallel */
  ghostHands?: SpatialHand[];
  ghostPointer?: { x: number; y: number; label: string } | null;
  compareVisual?: SplitWipeVisualCompare | null;
  timingsMs: Record<string, number>;
}

export interface SpatialLayerVisibility {
  camera: boolean;
  hands: boolean;
  face: boolean;
  pose: boolean;
  depth: boolean;
  edges: boolean;
  lines: boolean;
  segmentation: boolean;
  reticle: boolean;
  /** Additive v2 layers */
  subjects: boolean;
  objects: boolean;
  mattingCutout: boolean;
  bodyParts: boolean;
  flow: boolean;
  points: boolean;
  ocr: boolean;
  fiducials: boolean;
  gazeTarget: boolean;
  horizon3d: boolean;
  /** Additive v3 frontier layers */
  saliency: boolean;
  pointTrack: boolean;
  grounding: boolean;
  wildlifeDocs: boolean;
  /** Render physical gesture connections (elastic zoom band, pan tether, pinch bridge). Defaults true. */
  gestureConnections?: boolean;
  /** Render stabilized / locked edge surfaces. Defaults true. */
  surfaces?: boolean;
  /** Render declarative 2D/3D spatial zones & tripwires. Defaults true when `frame.zones` is present. */
  zones?: boolean;
}

export interface SpatialCalibrationConfig {
  mirrorX: boolean;
  panGain: number;
  zoomGain: number;
  deadzone: number;
  minCutoffHz: number;
  betaSpeed: number;
  pinchThreshold: number;
  edgeThreshold: number;
  /** Additive v2 controls */
  operatorLockMode: OperatorLockMode;
  pinnedSubjectId: string | null;
  maxSubjects: number;
  kinematicFilter: KinematicFilterMode;
  darkRoomBoost: boolean;
  openVocabPrompts: string[];
  vlmPrompt: string;
  enableAudioVad: boolean;
  splitWipeEnabled: boolean;
  splitWipeX: number;
  /** Additive v3 frontier controls */
  groundingPrompt?: string;
  trackSeedPoint?: Vec2 | null;
  acousticTriggers?: AcousticTriggerKind[];
  /** User-selected custom AudioSet class names from all 521 YAMNet labels */
  customYamnetClasses?: string[];
  /** Demand-gated heavy signal tokens subscribed by active Gym lens / X-Ray drawer */
  requestedSignals?: string[];
  /** Per-model / per-category serving controls (resolution, confidence, MPS device, EMA, hangover) */
  modelParams?: ModelParamsMap;
  /** Per-stack ergonomic response curves & action shapers (progressive zoom, pan accel, gaze fixation) */
  actionShapers?: Partial<ActionShapersConfig>;
  /** Optional calibrated projector wall, floor plane, and 3D stage box */
  stageCalibration?: ProjectorStageCalibration | null;
  /**
   * Pinch math: a hand whose 21 joints all say visibility 0 isn't reporting visibility (browser
   * MediaPipe leaves it at 0), so treat its joints as seen. Off (default): the gesture engine reads
   * them as hidden and judges the thumb–index pinch on monocular depth alone, which misses curled
   * pinches with the back of the hand to the camera. Gesture engine only (tape-replayable); pinch
   * distances the hand builder bakes upstream are unchanged. See docs/REPLAY_FIDELITY.md.
   */
  ignoreAllZeroVisibility?: boolean;
  /**
   * Pinch math: the "finger pointing at the camera" rule, which refuses a pinch on a large
   * thumb–index depth gap alone, also needs a straight finger (as its other branch does). Off
   * (default): a curled pinch whose monocular depth jumps on a single frame reads as pointing, and
   * the grab drops mid-pinch. Gesture engine only (tape-replayable). See docs/REPLAY_FIDELITY.md.
   */
  pointingNeedsStraightFinger?: boolean;
  /**
   * Shared pinch select + drag: anchor the pinch-to-drag clutch deadzone on palm translation
   * instead of fingertip pointer movement, and don't start a new drag while fingers are already
   * snapping open to release. Off (default): fingertip curl during a quick pinch moves past the
   * 1.5% clutch and turns clicks into pans. Gesture engine only (tape-replayable).
   */
  palmAnchoredDragClutch?: boolean;
  /**
   * Post-release aim cursor: keep the passive aim reticle live through release cooldown (without
   * unlocking action re-triggers), transition non-tap releases straight to aim, and close the
   * pinch-exit-to-index-point gap so relaxed open fingers return immediately to the cursor.
   * Gesture engine only (tape-replayable).
   */
  immediateAimAfterRelease?: boolean;
  /**
   * Two-hand-visible 1-hand routing: never switch single-hand focus to a secondary hand just
   * because it is curled like a fist when fist isn't bound to any enabled channel, and prefer an
   * actively aiming hand over an idle resting hand. Gesture engine only (tape-replayable).
   */
  ignoreUnboundFistHandSwitch?: boolean;
  /**
   * Moving OK-sign pinch entry: don't let the lateral open-hand wave shield reject firm moving
   * pinches (when back 3 fingers are relaxed open) unless swipe-away close is bound and pinch
   * contact is marginal. Off (default): fast pinch-drags with open back fingers stall in arming
   * for 150–500 ms. Gesture engine only (tape-replayable).
   */
  allowMovingPinchEntry?: boolean;
  /**
   * Sky & cursor anti-jitter stabilization: smooth low-speed pointer cutoff, keep two-hand single
   * aim focus glued to the active hand while closing into a pinch (eliminating 1-frame cursor
   * teleports to an idle opposite hand), drive pinch-drag pan from the filtered pointer with
   * release-kick damping and per-frame whip caps, and rate-smooth 2-hand zoom steps. Off (default)
   * preserves exact replay of legacy tapes. Gesture engine only (tape-replayable).
   */
  stabilizeSkyMotion?: boolean;
}

export interface SpatialTrackerConfig {
  sourceKind: TrackerSourceKind;
  router: RouterConfigMap;
  layers: SpatialLayerVisibility;
  calibration: SpatialCalibrationConfig;
  activeProfileId?: string | null;
}

export interface SpatialProductProfile {
  id: string;
  name: string;
  purpose: string;
  tagline: string;
  category: "interaction" | "mocap" | "multi-subject" | "visual-fx" | "spatial-3d" | "ai-world";
  recommendedSource?: TrackerSourceKind;
  /** Optional linked Gesture / Interaction UX Profile ID (e.g. "relaxed-hand", "visionos-gaze") */
  recommendedUxProfileId?: string;
  enabledModalities: ModalityId[];
  routerOverrides: Partial<Record<ModalityId, Partial<RouterSlotConfig>>>;
  layerOverrides: Partial<SpatialLayerVisibility>;
  calibrationOverrides: Partial<SpatialCalibrationConfig>;
  /** Populated when promoted from a real A/B/C evaluation run */
  promotedFromBenchmark?: {
    suiteId: AbcSuiteId;
    score: number;
    avgLatencyMs: number;
    avgFps: number;
    promotedAtIso: string;
  } | null;
  builtIn?: boolean;
}

export const DEFAULT_CALIBRATION: SpatialCalibrationConfig = {
  mirrorX: true,
  panGain: 1.0,
  zoomGain: 1.0,
  deadzone: 0.06,
  minCutoffHz: 1.4,
  betaSpeed: 0.08,
  pinchThreshold: 0.055,
  edgeThreshold: 44,
  operatorLockMode: "auto-active",
  pinnedSubjectId: null,
  maxSubjects: 4,
  kinematicFilter: "one-euro",
  darkRoomBoost: false,
  openVocabPrompts: ["person", "cup", "phone", "laptop", "book", "bottle"],
  vlmPrompt: "Briefly describe the people, objects, and actions in this scene.",
  enableAudioVad: false,
  splitWipeEnabled: false,
  splitWipeX: 0.5,
  groundingPrompt: "point to the phone",
  trackSeedPoint: null,
  acousticTriggers: ["snap", "clap", "knock", "double-knock"],
};

export const DEFAULT_LAYERS: SpatialLayerVisibility = {
  camera: true,
  hands: true,
  face: false,
  pose: false,
  depth: false,
  edges: false,
  lines: false,
  segmentation: false,
  reticle: true,
  subjects: false,
  objects: false,
  mattingCutout: false,
  bodyParts: false,
  flow: false,
  points: false,
  ocr: false,
  fiducials: false,
  gazeTarget: true,
  horizon3d: false,
  saliency: false,
  pointTrack: false,
  grounding: false,
  wildlifeDocs: false,
  gestureConnections: true,
  surfaces: true,
};

export const DEFAULT_ROUTER_CONFIG: RouterConfigMap = {
  hands: {
    enabled: true,
    primaryEngineId: "browser:mediapipe-hands",
    fallbackEngineId: "browser:mediapipe-hands",
    compareEngineId: null,
  },
  face: {
    enabled: false,
    primaryEngineId: "browser:mediapipe-face",
    fallbackEngineId: null,
    compareEngineId: null,
  },
  pose: {
    enabled: false,
    primaryEngineId: "browser:mediapipe-holistic",
    fallbackEngineId: null,
    compareEngineId: null,
  },
  subjects: {
    enabled: false,
    primaryEngineId: "browser:iou-tracker",
    fallbackEngineId: "browser:iou-tracker",
    compareEngineId: null,
  },
  segmentation: {
    enabled: false,
    primaryEngineId: "browser:mediapipe-holistic",
    fallbackEngineId: null,
    compareEngineId: null,
  },
  depth: {
    enabled: false,
    primaryEngineId: "browser:depth-proxy",
    fallbackEngineId: "browser:depth-proxy",
    compareEngineId: null,
  },
  objects: {
    enabled: false,
    primaryEngineId: "backend:yolo26",
    fallbackEngineId: null,
    compareEngineId: null,
  },
  motion: {
    enabled: false,
    primaryEngineId: "backend:opencv-flow-lk",
    fallbackEngineId: null,
    compareEngineId: null,
  },
  geometry: {
    enabled: false,
    primaryEngineId: "browser:sobel-hough",
    fallbackEngineId: "browser:sobel-hough",
    compareEngineId: null,
  },
  semantics: {
    enabled: false,
    primaryEngineId: "backend:apple-vision-ocr",
    fallbackEngineId: null,
    compareEngineId: null,
  },
  audio: {
    enabled: false,
    primaryEngineId: "browser:webaudio-vad",
    fallbackEngineId: "browser:webaudio-vad",
    compareEngineId: null,
  },
  preprocess: {
    enabled: false,
    primaryEngineId: "browser:canvas-clahe-gamma",
    fallbackEngineId: "browser:canvas-clahe-gamma",
    compareEngineId: null,
  },
  acoustic: {
    enabled: false,
    primaryEngineId: "browser:webaudio-acoustic",
    fallbackEngineId: "browser:webaudio-acoustic",
    compareEngineId: null,
  },
  affect: {
    enabled: false,
    primaryEngineId: "browser:arkit-affect-52",
    fallbackEngineId: "browser:arkit-affect-52",
    compareEngineId: null,
  },
  biometrics: {
    enabled: false,
    primaryEngineId: "browser:rppg-pos-chrom",
    fallbackEngineId: "browser:rppg-pos-chrom",
    compareEngineId: null,
  },
  optics: {
    enabled: false,
    primaryEngineId: "browser:canvas-light-probe",
    fallbackEngineId: "browser:canvas-light-probe",
    compareEngineId: null,
  },
  pointTrack: {
    enabled: false,
    primaryEngineId: "browser:point-track-ncc",
    fallbackEngineId: "browser:point-track-ncc",
    compareEngineId: null,
  },
  grounding: {
    enabled: false,
    primaryEngineId: "backend:mlx-molmo",
    fallbackEngineId: "browser:florence2-webgpu",
    compareEngineId: null,
  },
  scene3d: {
    enabled: false,
    primaryEngineId: "backend:depth-pointcloud-3d",
    fallbackEngineId: null,
    compareEngineId: null,
  },
  wildlifeDocs: {
    enabled: false,
    primaryEngineId: "backend:apple-vision-document",
    fallbackEngineId: null,
    compareEngineId: null,
  },
};

export const DEFAULT_TRACKER_CONFIG: SpatialTrackerConfig = {
  sourceKind: "webcam",
  router: DEFAULT_ROUTER_CONFIG,
  layers: DEFAULT_LAYERS,
  calibration: DEFAULT_CALIBRATION,
  activeProfileId: "hands-viewport-control",
};

export const ARKIT_52_BLENDSHAPE_GROUPS = [
  {
    id: "brows",
    label: "Brows",
    accent: "#38bdf8",
    keys: ["browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight"],
  },
  {
    id: "eyes",
    label: "Eyes & Gaze",
    accent: "#a78bfa",
    keys: [
      "eyeBlinkLeft", "eyeBlinkRight", "eyeWideLeft", "eyeWideRight",
      "eyeSquintLeft", "eyeSquintRight", "eyeLookInLeft", "eyeLookInRight",
      "eyeLookOutLeft", "eyeLookOutRight", "eyeLookUpLeft", "eyeLookUpRight",
      "eyeLookDownLeft", "eyeLookDownRight",
    ],
  },
  {
    id: "mouth",
    label: "Mouth & Lips",
    accent: "#34d399",
    keys: [
      "mouthSmileLeft", "mouthSmileRight", "mouthFrownLeft", "mouthFrownRight",
      "mouthFunnel", "mouthPucker", "mouthLeft", "mouthRight",
      "mouthClose", "mouthDimpleLeft", "mouthDimpleRight",
      "mouthStretchLeft", "mouthStretchRight", "mouthRollLower", "mouthRollUpper",
      "mouthShrugLower", "mouthShrugUpper", "mouthPressLeft", "mouthPressRight",
      "mouthLowerDownLeft", "mouthLowerDownRight", "mouthUpperUpLeft", "mouthUpperUpRight",
    ],
  },
  {
    id: "jaw",
    label: "Jaw",
    accent: "#f59e0b",
    keys: ["jawOpen", "jawForward", "jawLeft", "jawRight"],
  },
  {
    id: "cheeks",
    label: "Cheeks & Nose",
    accent: "#fb7185",
    keys: [
      "cheekPuff", "cheekSquintLeft", "cheekSquintRight",
      "noseSneerLeft", "noseSneerRight", "tongueOut",
    ],
  },
] as const;

export const ALL_ARKIT_52_BLENDSHAPES: readonly string[] = ARKIT_52_BLENDSHAPE_GROUPS.flatMap(
  (g) => [...g.keys],
);

export const BROWSER_ENGINE_CATALOG: readonly RouterEngineDescriptor[] = [
  {
    id: "browser:mediapipe-hands",
    modality: "hands",
    label: "MediaPipe HandLandmarker (WebGPU/WASM · Up to 4 Hands)",
    shortLabel: "MediaPipe Hands",
    displayName: "Chrome 3D Hands",
    plainNote: "Fast in-browser 21-pt 3D hand skeleton — up to 4 hands",
    runtimeTag: "WebGPU",
    signature: "21pt-3D",
    capabilities: ["21pt-3d", "multi-hand"],
    dimensionSupport: {
      "hands:cursor": "native",
      "hands:chords": "native",
      "hands:signs": "derived",
      "hands:skeleton-3d": "native",
    },
    idleTtlMs: 25_000,
    runtime: "browser-webgpu",
    location: "browser",
    available: true,
    status: "lazy",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "Zero-install 21-pt 3D landmarks × up to 4 hands (multi-subject ready)",
    notes: "Fast 30–60 FPS client-side baseline with GPU→CPU automatic fallback.",
  },
  {
    id: "browser:mediapipe-holistic",
    modality: "pose",
    label: "MediaPipe HolisticLandmarker (553-pt WebGPU)",
    shortLabel: "MediaPipe Body",
    displayName: "Chrome Full Body + Hands",
    plainNote: "Single-pass browser 33-pt body (with feet), hands & person silhouette",
    runtimeTag: "WebGPU",
    signature: "33pt+mask",
    capabilities: ["pose-2d", "feet", "21pt-3d", "person-mask", "blendshapes-52"],
    dimensionSupport: {
      "pose:walk-corridor": "native",
      "pose:biomechanics": "native",
      "pose:height-3d": "unsupported",
      "hands:cursor": "native",
      "hands:chords": "native",
      "hands:skeleton-3d": "native",
      "segmentation:cutout": "native",
      "segmentation:alpha-fx": "derived",
    },
    idleTtlMs: 25_000,
    runtime: "browser-webgpu",
    location: "browser",
    available: true,
    status: "lazy",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "Unified 33 body (with feet!) + 478 face + 42 hands + person mask",
    notes: "Single-pass browser whole-body mocap + silhouette segmentation.",
  },
  {
    id: "browser:mediapipe-face",
    modality: "face",
    label: "MediaPipe FaceLandmarker (Multi-Face · 478-pt + 52 Blendshapes + Iris)",
    shortLabel: "MediaPipe Face",
    displayName: "Chrome Face + Eye Gaze",
    plainNote: "Up to 4 faces: 478-pt iris eye aiming, head angle, winks & 52 expressions",
    runtimeTag: "WebGPU",
    signature: "478pt+52bs",
    capabilities: ["iris-gaze", "blendshapes-52", "head-pose", "multi-face"],
    dimensionSupport: {
      "face:eye-gaze": "native",
      "face:expressions-52": "native",
      "face:head-6dof": "native",
      "face:mesh-478": "native",
      "face:metric-ipd": "native",
      "face:visemes": "derived",
      "face:identity-reid": "unsupported",
      "face:bio-quality": "unsupported",
    },
    idleTtlMs: 25_000,
    runtime: "browser-webgpu",
    location: "browser",
    available: true,
    status: "lazy",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "Up to 4 faces × 478 3D mesh + 52 ARKit blendshapes + real-time iris gaze",
    notes: "Zero-install head parallax, gaze aiming, lip-sync & ARKit facial expression stream.",
  },
  {
    id: "browser:iou-tracker",
    modality: "subjects",
    label: "Multi-Subject Scene Graph & Operator Lock (Pure TS)",
    shortLabel: "Scene Graph",
    displayName: "Chrome Multi-Person Lock",
    plainNote: "<0.5ms persistent person IDs & anti-hijack Operator Lock",
    runtimeTag: "TS CPU",
    signature: "IoU MOT",
    capabilities: ["multi-subject", "operator-lock"],
    dimensionSupport: {
      "subjects:operator-lock": "native",
      "subjects:room-radar": "derived",
    },
    runtime: "browser-cpu",
    location: "browser",
    available: true,
    status: "ready",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "<0.5ms persistent Track IDs, hand/face/pose binding & anti-hijack Operator Lock",
    notes: "Zero-dependency client MOT + per-subject isolated gesture engines.",
  },
  {
    id: "browser:sobel-hough",
    modality: "geometry",
    label: "Sobel Edges + Gradient Hough Lines (Pure TS)",
    shortLabel: "Sobel+Lines",
    displayName: "Chrome Fast Edges & Lines",
    plainNote: "Instant <2ms desk edges and straight room lines in browser",
    runtimeTag: "TS CPU",
    signature: "160×90 Sobel",
    capabilities: ["edges", "lines"],
    dimensionSupport: {
      "geometry:lines-horizon": "native",
      "geometry:manhattan-vp": "derived",
      "geometry:contours-svg": "unsupported",
    },
    runtime: "browser-cpu",
    location: "browser",
    available: true,
    status: "ready",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "Pure-TS <3ms edge field + geometric line segments (0 downloads)",
    notes: "Instant structural edges and dominant room/wall lines in browser.",
  },
  {
    id: "browser:depth-proxy",
    modality: "depth",
    label: "Real-Time Subject Depth Proxy (Pure TS)",
    shortLabel: "Depth Proxy",
    displayName: "Fast Depth Estimate",
    plainNote: "Instant <1ms foreground closeness proxy (zero downloads)",
    runtimeTag: "TS Proxy",
    signature: "Heuristic",
    capabilities: ["proxy-depth"],
    dimensionSupport: {
      "depth:rangefinder": "derived",
      "depth:slice-normals": "derived",
      "depth:ruler-bokeh": "derived",
    },
    runtime: "browser-cpu",
    location: "browser",
    available: true,
    status: "ready",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "<1ms foreground & hand-scale relative depth heatmap",
    notes: "Zero-download relative closeness & depth-zone signal.",
  },
  {
    id: "browser:depth-anything-webgpu",
    modality: "depth",
    label: "Depth Anything V2 Small FP16 ONNX (WebGPU/WASM)",
    shortLabel: "DA-V2 WebGPU",
    displayName: "Chrome AI Depth (DA-V2 FP16)",
    plainNote: "Silky FP16 neural monocular depth directly in Chrome WebGPU/WASM",
    runtimeTag: "WebGPU ONNX",
    signature: "96×54 FP16",
    capabilities: ["dense-depth", "neural-depth"],
    dimensionSupport: {
      "depth:rangefinder": "native",
      "depth:slice-normals": "native",
      "depth:ruler-bokeh": "native",
    },
    idleTtlMs: 25_000,
    runtime: "browser-webgpu",
    location: "browser",
    available: true,
    status: "lazy",
    tier: "ready",
    lane: "medium-25hz",
    statusDetail: "On-device neural monocular depth via onnxruntime-web (cached)",
    notes: "True neural monocular depth directly in Chrome without backend install.",
  },
  {
    id: "browser:webaudio-vad",
    modality: "audio",
    label: "WebAudio Mic VAD + Lip-Sync Speaker Arbitrator",
    shortLabel: "WebAudio VAD",
    displayName: "Chrome Voice Activity (Mic)",
    plainNote: "Opt-in live mic speech detection fused with lip movement",
    runtimeTag: "WebAudio",
    signature: "RMS+LipSync",
    capabilities: ["vad", "speaker-lock"],
    dimensionSupport: {
      "audio:vad-gate": "native",
      "audio:speech-pitch": "derived",
    },
    runtime: "webaudio",
    location: "browser",
    available: true,
    status: "lazy",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "Opt-in browser microphone VAD fused with 52-blendshape jaw/mouth motion",
    notes: "Identifies active speaker among multiple faces with zero backend dependencies.",
  },
  {
    id: "browser:canvas-clahe-gamma",
    modality: "preprocess",
    label: "Adaptive Dark-Room Gamma + Contrast Lift (Pure TS)",
    shortLabel: "Dark Boost",
    displayName: "Chrome Low-Light Boost",
    plainNote: "Inference-only <1ms gamma & contrast lift for dim rooms",
    runtimeTag: "TS CPU",
    signature: "Gamma Lift",
    capabilities: ["low-light-boost"],
    dimensionSupport: {
      "preprocess:dark-boost": "native",
      "preprocess:exposure-scope": "derived",
    },
    runtime: "browser-cpu",
    location: "browser",
    available: true,
    status: "ready",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "<1.5ms inference-only low-light boost for darkened rooms (display stays dim)",
    notes: "Auto-engages when mean luma drops below 65 so tracking stays locked in dark rooms.",
  },
  {
    id: "browser:mediapipe-gesture",
    modality: "hands",
    label: "MediaPipe GestureRecognizer (7 Canonical Hand Signs · WebGPU)",
    shortLabel: "MediaPipe Gestures",
    displayName: "Chrome Hand Sign Classifier",
    plainNote: "21-pt hands + Thumb Up, Victory, Open Palm, Closed Fist, Pointing Up & I Love You",
    runtimeTag: "WebGPU",
    signature: "21pt+7signs",
    capabilities: ["21pt-3d", "multi-hand", "semantic-gesture"],
    dimensionSupport: {
      "hands:cursor": "native",
      "hands:chords": "native",
      "hands:signs": "native",
      "hands:skeleton-3d": "native",
    },
    idleTtlMs: 25_000,
    runtime: "browser-webgpu",
    location: "browser",
    available: true,
    status: "lazy",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "Official @mediapipe/tasks-vision GestureRecognizer (landmarks + discrete hand signs)",
    notes: "Direct Compare A/B/C rival to HandLandmarker with built-in 7-class semantic hand gestures.",
  },
  {
    id: "browser:webaudio-acoustic",
    modality: "acoustic",
    label: "WebAudio Spectral Snap / Clap / Knock Classifier (Pure TS)",
    shortLabel: "Snap/Clap/Knock",
    displayName: "Chrome Snap, Clap & Knock",
    plainNote: "Zero-download <2ms finger snap, clap, desk knock & double-knock triggers (rejects speech)",
    runtimeTag: "WebAudio",
    signature: "FFT Transients",
    capabilities: ["acoustic-triggers", "snap", "clap", "knock", "double-knock"],
    dimensionSupport: {
      "acoustic:transients": "native",
      "acoustic:yamnet-521": "unsupported",
    },
    runtime: "webaudio",
    location: "browser",
    available: true,
    status: "lazy",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "Real-time FFT spectral flux + band energy classifier for snap, clap, knock & double-knock",
    notes: "Instant acoustic gesture triggers without downloading weights; works with browser mic.",
  },
  {
    id: "browser:moonshine-webgpu",
    modality: "acoustic",
    label: "Moonshine Tiny Speech-to-Text (WebGPU Worker)",
    shortLabel: "Moonshine WebGPU",
    displayName: "Chrome Voice Commands (WebGPU)",
    plainNote: "Off-main-thread local speech recognition in Chrome WebGPU (lazy-loaded)",
    runtimeTag: "WebGPU Worker",
    signature: "STT Local",
    capabilities: ["speech-to-text", "voice-command"],
    dimensionSupport: {
      "acoustic:transients": "derived",
      "acoustic:yamnet-521": "unsupported",
    },
    idleTtlMs: 45_000,
    runtime: "browser-webgpu",
    location: "browser",
    available: true,
    status: "lazy",
    tier: "ready",
    lane: "on-demand",
    statusDetail: "Transformers.js WebGPU Worker speech-to-text (downloads on first use)",
    notes: "Runs inside a dedicated Web Worker so main-thread tracking stays 60fps.",
  },
  {
    id: "browser:arkit-affect-52",
    modality: "affect",
    label: "52-Blendshape Affect + Nod/Shake & Fatigue (Pure TS)",
    shortLabel: "Affect 52 + Nod",
    displayName: "Chrome Affect, Nod & Shake",
    plainNote: "Valence/arousal, head-nod YES, head-shake NO, blink rate & focus score",
    runtimeTag: "TS CPU",
    signature: "52bs+Nod/Shake",
    capabilities: ["affect", "nod-confirm", "shake-cancel", "fatigue"],
    dimensionSupport: {
      "affect:nod-affect": "native",
      "face:expressions-52": "native",
    },
    runtime: "browser-cpu",
    location: "browser",
    available: true,
    status: "ready",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "Calibrated 52-blendshape emotion, nod/shake FSM & blink/fatigue monitor (0 downloads)",
    notes: "Fuses MediaPipe 52 ARKit blendshapes and head Euler kinematics into clean affect & nod/shake events.",
  },
  {
    id: "browser:rppg-pos-chrom",
    modality: "biometrics",
    label: "POS/CHROM Contactless rPPG Heart Rate & Breathing (Pure TS)",
    shortLabel: "rPPG POS/CHROM",
    displayName: "Chrome Contactless Pulse (rPPG)",
    plainNote: "Webcam heart rate (BPM), HRV & breathing rate from forehead/cheek micro-color pulse",
    runtimeTag: "TS DSP",
    signature: "POS/CHROM PPG",
    capabilities: ["rppg", "heart-rate", "breathing"],
    dimensionSupport: {
      "biometrics:pulse-halo": "native",
      "biometrics:breath-hrv": "native",
    },
    runtime: "browser-cpu",
    location: "browser",
    available: true,
    status: "ready",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "Zero-download Plane-Orthogonal-to-Skin (POS) + CHROM green-channel PPG on face ROI",
    notes: "Needs ~5–6s of steady face framing to lock onto 45–190 BPM pulse & respiratory waves.",
  },
  {
    id: "browser:canvas-light-probe",
    modality: "optics",
    label: "Spherical Light Probe + Focus & Haze Estimator (Pure TS)",
    shortLabel: "Room Light",
    displayName: "Chrome Real-Light & Lens Probe",
    plainNote: "Estimates room key-light direction, Kelvin color temp, focus sharpness & lens haze (<1ms)",
    runtimeTag: "TS CPU",
    signature: "Light+Kelvin",
    capabilities: ["light-probe", "sharpness", "smudge"],
    dimensionSupport: {
      "optics:light-probe": "native",
      "optics:saliency-studio": "derived",
    },
    runtime: "browser-cpu",
    location: "browser",
    available: true,
    status: "ready",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "<1ms 160x90 RGBA spherical luminance gradient, Kelvin white-balance & Laplacian focus",
    notes: "Powers real-light AR shading and camera health checks with zero downloads.",
  },
  {
    id: "browser:point-track-ncc",
    modality: "pointTrack",
    label: "Click-to-Track NCC Template Tracker (Pure TS)",
    shortLabel: "NCC Point Track",
    displayName: "Chrome Click-to-Track Pin",
    plainNote: "Click any object on screen to stick an AR pin & motion trail onto it (<2ms)",
    runtimeTag: "TS CPU",
    signature: "NCC Patch",
    capabilities: ["point-track", "click-seed"],
    dimensionSupport: {
      "pointTrack:sticky-pin": "native",
      "pointTrack:ruler-speed": "native",
    },
    runtime: "browser-cpu",
    location: "browser",
    available: true,
    status: "ready",
    tier: "ready",
    lane: "fast-60hz",
    statusDetail: "Zero-download multi-scale Normalized Cross-Correlation template tracker + 24-frame trail",
    notes: "Click anywhere on the stage to lock onto any object, coffee cup, phone or corner instantly.",
  },
  {
    id: "browser:rmbg-webgpu",
    modality: "segmentation",
    label: "RMBG-1.4 / BiRefNet Cutout (WebGPU Worker)",
    shortLabel: "RMBG WebGPU",
    displayName: "Chrome AI Cutout (WebGPU)",
    plainNote: "High-precision neural foreground & object cutout in a lazy WebGPU Worker",
    runtimeTag: "WebGPU Worker",
    signature: "Neural Alpha",
    capabilities: ["person-mask", "alpha-matte", "object-cutout"],
    dimensionSupport: {
      "segmentation:cutout": "native",
      "segmentation:alpha-fx": "native",
    },
    idleTtlMs: 45_000,
    runtime: "browser-webgpu",
    location: "browser",
    available: true,
    status: "lazy",
    tier: "ready",
    lane: "medium-25hz",
    statusDetail: "Transformers.js WebGPU Worker neural matting (downloads on first use)",
    notes: "Clean off-main-thread WebGPU cutout for people and handheld objects.",
  },
  {
    id: "browser:florence2-webgpu",
    modality: "grounding",
    label: "Florence-2 Visual Grounding + OCR (WebGPU Worker)",
    shortLabel: "Florence-2 WebGPU",
    displayName: "Chrome Phrase Grounding (WebGPU)",
    plainNote: "Type a phrase to locate boxes/points directly in Chrome WebGPU (lazy-loaded)",
    runtimeTag: "WebGPU Worker",
    signature: "Grounding Boxes",
    capabilities: ["visual-grounding", "pointing", "ocr"],
    dimensionSupport: {
      "grounding:phrase-locate": "native",
      "grounding:click-ask-loop": "derived",
    },
    idleTtlMs: 60_000,
    runtime: "browser-webgpu",
    location: "browser",
    available: true,
    status: "lazy",
    tier: "ready",
    lane: "on-demand",
    statusDetail: "Transformers.js WebGPU Worker phrase-to-box grounding (downloads on first use)",
    notes: "Zero-backend browser visual grounding fallback when :8770 MLX Molmo/Qwen is offline.",
  },
];

export const EXTERNAL_ENGINE_CATALOG: readonly RouterEngineDescriptor[] = [
  {
    id: "external:ingest",
    modality: "hands",
    label: "External Worker (POST /api/frame)",
    shortLabel: "External API",
    runtime: "external",
    location: "external",
    available: true,
    status: "lazy",
    tier: "external",
    lane: "medium-25hz",
    statusDetail: "Push custom Python/Swift/Rust SpatialFrame patches to :8770/api/frame",
    notes: "Universal live hook for SAM 3.1, SAM 3D Body (MHR), GVHMR, FoundationPose, VGGT-SLAM, V-JEPA 2.1, iPhone LiDAR.",
  },
  {
    id: "external:sam3d-body",
    modality: "pose",
    label: "SAM 3D Body (MHR · Promptable Expressive Rig)",
    shortLabel: "SAM3D MHR",
    runtime: "external",
    location: "external",
    available: false,
    status: "needs-setup",
    tier: "external",
    lane: "slow-3hz",
    statusDetail: "Decoupled skeleton/shape Momentum Human Rig via external worker /api/frame",
    setupCommand: "POST :8770/api/frame (rigFormat: 'mhr')",
    notes: "2025/2026 promptable wild-clothing & occlusion-proof 3D body mesh recovery.",
  },
  {
    id: "external:gvhmr",
    modality: "pose",
    label: "GVHMR / CameraHMR (Gravity-Aligned World Mocap)",
    shortLabel: "GVHMR World",
    runtime: "external",
    location: "external",
    available: false,
    status: "needs-setup",
    tier: "external",
    lane: "medium-25hz",
    statusDetail: "World-grounded gravity-aligned SMPL-X mocap (no floating feet!)",
    setupCommand: "POST :8770/api/frame (rigFormat: 'smplx')",
    notes: "Recovers global trajectory + FoV-aligned feet grounded to the room floor.",
  },
  {
    id: "external:sam3-pcs",
    modality: "segmentation",
    label: "Meta SAM 3 / 3.1 (Concept Seg + 16-Obj Multiplexing)",
    shortLabel: "SAM 3.1",
    runtime: "external",
    location: "external",
    available: false,
    status: "needs-setup",
    tier: "external",
    lane: "medium-25hz",
    statusDetail: "Promptable Concept Segmentation & multiplexed multi-object video tracking",
    setupCommand: "POST :8770/api/frame (instanceMasks + objects)",
    notes: "Segments & tracks up to 16+ text/exemplar concepts simultaneously via memory bank.",
  },
  {
    id: "external:foundationpose",
    modality: "objects",
    label: "FoundationPose / EasyHOI (Zero-Shot 6DoF Object Pose)",
    shortLabel: "Foundation6D",
    runtime: "external",
    location: "external",
    available: false,
    status: "needs-setup",
    tier: "external",
    lane: "medium-25hz",
    statusDetail: "Zero-shot 6DoF pose (x,y,z,quat) of arbitrary CAD/scanned physical objects",
    setupCommand: "POST :8770/api/frame (objects[].pose6DoF)",
    notes: "Tracks physical handheld objects & hand-object contact in metric 3D.",
  },
  {
    id: "external:vggt-slam",
    modality: "geometry",
    label: "VGGT-SLAM 2.0 / DA3-Long / DROID-Splat (3D World)",
    shortLabel: "VGGT-SLAM",
    runtime: "external",
    location: "external",
    available: false,
    status: "needs-setup",
    tier: "external",
    lane: "slow-3hz",
    statusDetail: "Feed-forward multi-view pointmaps, camera 6DoF & 3DGS room reconstruction",
    setupCommand: "POST :8770/api/frame (calibration3d + normals)",
    notes: "Dense real-time monocular/multi-view SLAM without manual calibration.",
  },
  {
    id: "external:iphone-lidar",
    modality: "depth",
    label: "iPhone LiDAR + ARKit 6DoF Metric Stream",
    shortLabel: "iPhone LiDAR",
    runtime: "external",
    location: "external",
    available: false,
    status: "needs-setup",
    tier: "external",
    lane: "fast-60hz",
    statusDetail: "Hardware metric depth (meters) + ARKit camera pose via POST /api/frame",
    setupCommand: "POST :8770/api/frame (depth.mode: 'metric')",
    notes: "Eliminates monocular depth scale ambiguity with direct hardware ToF LiDAR.",
  },
  {
    id: "external:vjepa2",
    modality: "semantics",
    label: "Meta V-JEPA 2.1 (Dense Action & Motion Anticipation)",
    shortLabel: "V-JEPA 2.1",
    runtime: "external",
    location: "external",
    available: false,
    status: "needs-setup",
    tier: "external",
    lane: "slow-3hz",
    statusDetail: "Self-supervised dense video action understanding & anticipation worker",
    setupCommand: "POST :8770/api/frame (semantics.actionSummary)",
    notes: "Predicts fine-grained human actions & intentions over temporal windows.",
  },
];

export function createIdleControls(): SpatialControlSignals {
  return {
    active: false,
    pointer: null,
    panVelocity: { x: 0, y: 0 },
    scaleVelocity: 0,
    headParallax: { x: 0, y: 0, z: 0 },
    gesture: "idle",
    pinchStrength: 0,
    primaryTapSeq: 0,
    dismissSeq: 0,
    resetViewSeq: 0,
    connection: null,
  };
}

export function createEmptySpatialFrame(
  sourceKind: TrackerSourceKind = "webcam",
  mirrored = true,
): SpatialFrame {
  return {
    schemaVersion: SPATIAL_SCHEMA_VERSION,
    frameSeq: 0,
    timestampMs: 0,
    source: {
      kind: sourceKind,
      width: 0,
      height: 0,
      fps: 0,
      mirrored,
    },
    hands: [],
    face: null,
    pose: null,
    depth: null,
    edges: null,
    lines: [],
    segmentation: null,
    trackedPoints: [],
    motionFlow: null,
    normals: null,
    controls: createIdleControls(),
    subjects: [],
    primarySubjectId: null,
    faces: [],
    poses: [],
    objects: [],
    instanceMasks: null,
    bodyParts: null,
    semantics: null,
    audio: null,
    calibration3d: null,
    preprocess: null,
    acoustic: null,
    affect: null,
    biometrics: null,
    optics: null,
    pointTrack: null,
    grounding: null,
    scene3d: null,
    wildlifeDocs: null,
    avatar: null,
    avatars: [],
    bodyActions: null,
    stageCalibration: null,
    activeEngines: {},
    routingStatus: {},
    customOutputs: {},
    compare: null,
    compareVisual: null,
    timingsMs: {},
  };
}

export function encodeUint8Base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunk));
    binary += String.fromCharCode(...slice);
  }
  return typeof btoa === "function"
    ? btoa(binary)
    : Buffer.from(bytes).toString("base64");
}

export function decodeUint8Base64(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  if (typeof atob === "function") {
    const raw = atob(b64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, "base64"));
}

let cachedDepthB64 = "";
let cachedDepthBytes: Uint8Array | null = null;

/**
 * Fast, cached bilinear depth sampler on `SpatialDepthField.gridBase64`.
 * Returns normalized closeness 0 (far) .. 1 (very near), optionally averaged
 * across a small patch radius (in grid cells) to suppress single-pixel noise.
 */
export function sampleDepthGridAt(
  depth: SpatialDepthField | null | undefined,
  normX: number,
  normY: number,
  radiusCells = 1,
): number | null {
  if (!depth || !depth.gridBase64 || depth.width < 2 || depth.height < 2) {
    return depth ? Math.max(0, Math.min(1, depth.subjectDepthNorm)) : null;
  }
  if (depth.gridBase64 !== cachedDepthB64 || !cachedDepthBytes) {
    cachedDepthBytes = decodeUint8Base64(depth.gridBase64);
    cachedDepthB64 = depth.gridBase64;
  }
  const bytes = cachedDepthBytes;
  if (bytes.length < depth.width * depth.height) {
    return Math.max(0, Math.min(1, depth.subjectDepthNorm));
  }

  const cx = Math.max(0, Math.min(depth.width - 1, normX * (depth.width - 1)));
  const cy = Math.max(0, Math.min(depth.height - 1, normY * (depth.height - 1)));

  if (radiusCells <= 0) {
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    const x1 = Math.min(depth.width - 1, x0 + 1);
    const y1 = Math.min(depth.height - 1, y0 + 1);
    const fx = cx - x0;
    const fy = cy - y0;
    const v00 = bytes[y0 * depth.width + x0] / 255;
    const v10 = bytes[y0 * depth.width + x1] / 255;
    const v01 = bytes[y1 * depth.width + x0] / 255;
    const v11 = bytes[y1 * depth.width + x1] / 255;
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  }

  const r = Math.min(4, Math.max(1, Math.round(radiusCells)));
  const ix = Math.round(cx);
  const iy = Math.round(cy);
  let sum = 0;
  let wSum = 0;
  for (let dy = -r; dy <= r; dy++) {
    const py = iy + dy;
    if (py < 0 || py >= depth.height) continue;
    for (let dx = -r; dx <= r; dx++) {
      const px = ix + dx;
      if (px < 0 || px >= depth.width) continue;
      const w = 1 / (1 + dx * dx + dy * dy);
      sum += (bytes[py * depth.width + px] / 255) * w;
      wSum += w;
    }
  }
  return wSum > 0 ? sum / wSum : Math.max(0, Math.min(1, depth.subjectDepthNorm));
}
