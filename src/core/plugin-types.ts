/**
 * Pure TypeScript plugin contracts for @spatial-tracker/sdk.
 *
 * ZERO static imports of React, MediaPipe, ONNX, Gym scenarios, or Canvas overlays —
 * safe to import from `@spatial-tracker/sdk/provider` at app root with <1 KB overhead.
 */

import type { SpatialBinaryFieldEntry } from "../runtime/binary-field-codec";
import type {
  ArenaHitContext,
  CategoryId,
  CategoryRoutingStatus,
  CustomCategoryOutput,
  EngineStatus,
  ExperienceActionId,
  GesturePrimitiveId,
  RecordedScenarioId,
  RouterEngineDescriptor,
  SpatialAcousticState,
  SpatialAffectState,
  SpatialBiometricsState,
  SpatialCalibrationConfig,
  SpatialDepthField,
  SpatialEdgeField,
  SpatialFace,
  SpatialFrame,
  SpatialGroundingState,
  SpatialHand,
  SpatialLayerVisibility,
  SpatialLineSegment,
  SpatialMaskField,
  SpatialNormalField,
  SpatialObject,
  SpatialOpticsState,
  SpatialPointTrackState,
  SpatialPose,
  SpatialPreprocessMeta,
  SpatialScene3DState,
  SpatialWildlifeDocsState,
  Vec2,
} from "../protocol";

// ---------------------------------------------------------------------------
// 1. Browser Engine Execution Plugin Contract
// ---------------------------------------------------------------------------

export interface BrowserPluginAssetOptions {
  wasmBaseUrl?: string;
  handModelUrl?: string;
  faceModelUrl?: string;
  holisticModelUrl?: string;
  depthOnnxUrl?: string;
}

export interface BrowserEngineRuntimeInfo {
  status: EngineStatus;
  detail: string;
  avgLatencyMs: number | null;
}

export interface BrowserFrameInput {
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;
  timestampMs: number;
  calibration: SpatialCalibrationConfig;
  aspectRatio: number;
  rgba160?: Uint8ClampedArray | null;
  skipMediaPipe?: boolean;
  /** Latest hands already produced this tick (e.g. by hands plugin before depth-proxy) */
  handsSoFar?: SpatialHand[];
  /** Latest face already produced this tick (e.g. by face plugin before affect/biometrics) */
  faceSoFar?: SpatialFace | null;
  facesSoFar?: SpatialFace[];
  /** Effective per-model serving controls resolved from Defaults + active Session */
  modelParams?: Record<string, unknown>;
  /** Exact category subset this plugin was scheduled to serve on this frame (lets multi-category plugins skip unused heads!) */
  requestedCategories?: ReadonlySet<CategoryId>;
  /** Demand-gated heavy signal tokens subscribed by active lens/X-Ray (empty = fast-path 60Hz!) */
  requestedSignals?: ReadonlySet<string>;
}

export interface BrowserFramePatch {
  hands?: SpatialHand[];
  face?: SpatialFace | null;
  faces?: SpatialFace[];
  pose?: SpatialPose | null;
  poses?: SpatialPose[];
  depth?: SpatialDepthField | null;
  normals?: SpatialNormalField | null;
  edges?: SpatialEdgeField | null;
  lines?: SpatialLineSegment[];
  segmentation?: SpatialMaskField | null;
  objects?: SpatialObject[];
  preprocess?: SpatialPreprocessMeta | null;
  acoustic?: SpatialAcousticState | null;
  affect?: SpatialAffectState | null;
  biometrics?: SpatialBiometricsState | null;
  optics?: SpatialOpticsState | null;
  pointTrack?: SpatialPointTrackState | null;
  grounding?: SpatialGroundingState | null;
  scene3d?: SpatialScene3DState | null;
  wildlifeDocs?: SpatialWildlifeDocsState | null;
  customOutputs?: Record<string, CustomCategoryOutput>;
  activeEngines?: Partial<Record<CategoryId, string>>;
  routingStatus?: Record<string, CategoryRoutingStatus>;
  timingsMs?: Record<string, number>;
  /** Raw typed binary fields emitted directly by local browser WebGPU/WASM plugins (zero base64) */
  binaryFields?: SpatialBinaryFieldEntry[];
}

export interface BrowserPluginContext {
  assets: BrowserPluginAssetOptions;
  setStatus(id: string, status: EngineStatus, detail: string, latencyMs?: number): void;
  loadVisionFileset(): Promise<{ mp: typeof import("@mediapipe/tasks-vision"); fileset: unknown }>;
  runSyncGuarded<T>(fn: () => T): T;
  runAsyncGuarded<T>(fn: () => Promise<T>): Promise<T>;
}

export interface BrowserEnginePlugin {
  readonly descriptor: RouterEngineDescriptor;
  readonly categoryId: CategoryId;
  /** Optional additional categories populated by a single-pass model (e.g. Holistic -> pose, hands, segmentation) */
  readonly producesCategories?: readonly CategoryId[];
  /** True when the plugin consumes the shared 160x90 RGBA downsampled buffer */
  readonly needsRgba?: boolean;
  /** True when this plugin should be skipped during procedural synthetic demo canvas frames */
  readonly skipOnProceduralCanvas?: boolean;
  /** Idle teardown TTL (ms) for heavy WebGPU/WASM/ONNX plugins */
  readonly idleTtlMs?: number;
  isLoaded(): boolean;
  isWarming(): boolean;
  warmup?(ctx: BrowserPluginContext): void;
  runFrame(input: BrowserFrameInput, ctx: BrowserPluginContext): BrowserFramePatch | null;
  /** Immediate output/buffer reset called synchronously on model switch */
  flush?(): void;
  /** Releases GPU/WASM/ONNX memory when idle or unmounted */
  dispose(): void;
}

// ---------------------------------------------------------------------------
// 2. Canvas Overlay Renderer Plugin Contract
// ---------------------------------------------------------------------------

export interface OverlayCoverRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverlayDrawContext {
  ctx: CanvasRenderingContext2D;
  offscreen: HTMLCanvasElement;
  frame: SpatialFrame;
  layers: SpatialLayerVisibility;
  width: number;
  height: number;
  compact: boolean;
  splitWipe: { enabled: boolean; x: number };
  /** Exact CSS `object-cover` draw rect matching the underlying camera `<video>`/`<img>` on wide/tall viewports */
  coverRect?: OverlayCoverRect;
}

export interface OverlayRendererPlugin {
  readonly id: string;
  readonly categoryId: CategoryId;
  /** Lower draws underneath (10=depth, 20=segmentation, 50=geometry/flow, 70=subjects/objects/pose, 90=hands/reticle, 95=custom) */
  readonly zOrder: number;
  isVisible(layers: SpatialLayerVisibility, frame: SpatialFrame): boolean;
  draw(drawCtx: OverlayDrawContext): void;
}

// ---------------------------------------------------------------------------
// 3. Modular Gym Scenario Plugin Contract
// ---------------------------------------------------------------------------

export type StageBackdropMode = "ar-camera" | "canvas-pip";

export type GymStageToolId =
  | "matting-backdrop"
  | "center-head"
  | "mic-vad"
  | "ask-ai"
  | "table-lock"
  | "operator-pin"
  | "objects-prompt"
  | "dark-boost"
  | "grounding-prompt"
  | "point-track-seed"
  | "capture-3d"
  | "audio-synth"
  | "depth-slice"
  | "depth-poke"
  | "wireframe-toggle"
  | "copy-export"
  | "exemplar-box"
  | "yamnet-picker"
  | "avatar-3d-stage"
  | "projector-calibrate"
  | "vmc-output";

export interface GymViewport {
  width: number;
  height: number;
  srcWidth: number;
  srcHeight: number;
  isAr: boolean;
  toPt: (nx: number, ny: number) => { x: number; y: number };
}

export interface GymGauntletContext {
  step: string;
  stepIndex: number;
  progress: number;
  completed: boolean;
  prompt: string;
}

export interface GymStepContext {
  dtSec: number;
  nowMs: number;
  tableLocked: boolean;
  mattingBackdrop: "live-tint" | "checker" | "studio-blue" | "neon-grid";
  darkRoomBoost: boolean;
  gauntlet?: GymGauntletContext;
  scorecardGrade?: string;
  vlmAnswer?: string | null;
  customCategoryId?: CategoryId;
  orbitYawDeg?: number;
  orbitPitchDeg?: number;
  /** Optional stage interaction state for multi-lens creative tools */
  audioSynthEnabled?: boolean;
  wireframeEnabled?: boolean;
  depthSliceRange?: readonly [number, number];
  /** Relative forward Z-push delta (0.06..0.28) required to trigger a depth push-click */
  depthPokeDelta?: number;
  /** Incrementing sequence token requesting immediate body-plane recalibration */
  depthPokeRecalSeq?: number;
  stageClickPt?: Vec2 | null;
  stageClickSeq?: number;
  exportTriggerSeq?: number;
  /** Optional live camera/video preview source for full-color transparent PNG sticker export */
  previewSource?: HTMLVideoElement | HTMLCanvasElement | null;
  mirrorX?: boolean;
}

export interface GymStepResult {
  statusLine: string;
  hitContext?: ArenaHitContext;
}

export interface GymScenarioPlugin<TState = unknown> {
  readonly id: string;
  readonly kind: "solo" | "stacked";
  readonly title: string;
  readonly shortTitle: string;
  readonly tagline: string;
  readonly coachingText: string;
  /** Categories exercised by this game (1 for solo, N for stacked) */
  readonly categories: readonly CategoryId[];
  /** Optional CapabilityDimension ID this lens validates */
  readonly dimensionId?: string;
  /** Demand-gated heavy signal tokens required while this lens is mounted */
  readonly requestedSignals?: readonly string[];
  readonly defaultBackdrop: StageBackdropMode;
  readonly recommendedClip: Exclude<RecordedScenarioId, "captured" | "uploaded">;
  /** Optional linked Stack Default ID for stacked gym scenarios */
  readonly defaultStackId?: string;
  /** Which experience actions should be shown in the inline GestureFlipStrip */
  readonly relevantActions?: readonly ExperienceActionId[];
  /**
   * Optional declarative ephemeral gesture bindings for Solo Experiments.
   * When present, GymView applies ONLY these channels via `useSpatialTrackerActions()`
   * while `session.mode === "gym-solo"`; switching to a sibling tab without
   * `soloActionBindings` cleanly disables unused channels so nothing sticks.
   */
  readonly soloActionBindings?: Readonly<
    Partial<Record<ExperienceActionId, { enabled: boolean; primitiveId: GesturePrimitiveId }>>
  >;
  /** Optional contextual 1-click tools rendered in the stage header */
  readonly stageTools?: readonly GymStageToolId[];
  /** Optional badge shown softly on the rail item (e.g. "AR") */
  readonly badge?: string;
  /** When true, hides the default floating spatial reticle (e.g. Sun Orb where the orb IS your hand) */
  readonly hideGlobalReticle?: boolean;
  /** When true, locks the reticle pixel-accurately to pinching fingertips in AR space */
  readonly arHandPinchReticle?: boolean;
  /** Optional stage-specific overlay layer overrides for clean-room backdrop/PiP */
  readonly stageLayerOverrides?: Partial<SpatialLayerVisibility>;
  /** When true, mounts the lazy Three.js 3D Avatar Mirror stage inside ValidationHeroStage */
  readonly useAvatar3DStage?: boolean;
  createState(): TState;
  step(state: TState, frame: SpatialFrame, ctx: GymStepContext): GymStepResult;
  render(
    ctx: CanvasRenderingContext2D,
    state: TState,
    frame: SpatialFrame,
    viewport: GymViewport,
  ): void;
}

// ---------------------------------------------------------------------------
// 4. Pluggable A/B/C Category Scorer Contract
// ---------------------------------------------------------------------------

export interface CategoryMetricScorer {
  readonly categoryId: CategoryId;
  hasData(frame: SpatialFrame): boolean;
  /** Returns a concise 1-line stability readout for A/B/C contender cards */
  summarize?(metrics: Record<string, unknown>): string | null;
}
