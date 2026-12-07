/**
 * Single Canonical 3-Tier Defaults Store for @spatial-tracker/sdk.
 *
 * Replaces the fragmented legacy stores (`profiles.ts`, `uxProfiles` localStorage,
 * and duplicated Python `BUILTIN_BACKEND_PROFILES`) with one unmistakable hierarchy:
 *
 *   Tier 1 · Category Defaults   — 1 winning model per category (all 12+ categories)
 *   Tier 2 · Stacked Situations  — Named multi-category contexts inheriting Tier 1 unless explicitly pinned
 *   Tier 3 · Gesture -> Action   — Action -> GesturePrimitive bindings (auto-linked to multi-category backing models)
 *   Consumer Target              — `activeConsumerStackId` strictly insulated from Lab session experimentation!
 */

import {
  ALL_MODALITIES,
  DEFAULT_CALIBRATION,
  DEFAULT_COMFORT_BOX,
  DEFAULT_LAYERS,
  DEFAULT_ROUTER_CONFIG,
  type ActionChannelId,
  type AimBinding,
  type CategoryId,
  type CloseBinding,
  type ComfortBoxRect,
  type ExperienceActionId,
  type GesturePrimitiveId,
  type GrabThrowBinding,
  type PanBinding,
  type PointerMappingMode,
  type RouterConfigMap,
  type RouterEngineDescriptor,
  type SelectBinding,
  type SpatialCalibrationConfig,
  type SpatialLayerVisibility,
  type UxProfileConfig,
  type WalkDepthBinding,
  type ZoomBinding,
} from "../protocol";
import {
  BUILTIN_CATEGORIES,
  getAllCategoryIds,
  getCategory,
  getGesturePrimitive,
  getModelDisplayName,
} from "./registry";
import {
  DEFAULT_ACTION_SHAPERS,
  mergeActionShapers,
  ZOOM_CURVE_PRESETS,
  type ActionShapersConfig,
  type ModelParamsMap,
} from "./serving-controls";

export interface StackActionBinding {
  enabled: boolean;
  primitiveId: GesturePrimitiveId;
}

export interface StackInteractionConfig {
  pointerMapping: PointerMappingMode;
  comfortBox: ComfortBoxRect;
  restZoneBottomY: number;
  requirePalmFacing: boolean;
  bimanualGraceMs: number;
  adaptiveIdleNeutral: boolean;
}

export type StackGroupId =
  | "steering"
  | "hands-free"
  | "ar-creative"
  | "avatars"
  | "smart-room"
  | "custom";

export const STACK_GROUPS: ReadonlyArray<{
  id: StackGroupId;
  title: string;
  subtitle: string;
}> = [
  {
    id: "steering",
    title: "Steering & Controls",
    subtitle: "Hand aiming, rotation, zoom & desk precision",
  },
  {
    id: "hands-free",
    title: "Hands-Free",
    subtitle: "Control with eyes, head tilt, voice & sound",
  },
  {
    id: "ar-creative",
    title: "AR & Creative",
    subtitle: "Desk physics, depth brushes & room-lit AR",
  },
  {
    id: "avatars",
    title: "Avatars & Body",
    subtitle: "Full-body mocap & expressive puppetry",
  },
  {
    id: "smart-room",
    title: "Smart Room & AI",
    subtitle: "Multi-person lock, dark rooms, objects & framing",
  },
  {
    id: "custom",
    title: "Custom",
    subtitle: "Stacks you built and saved",
  },
];

export interface StackedSituationDefault {
  id: string;
  name: string;
  group?: StackGroupId;
  purpose: string;
  tagline: string;
  /** Categories enabled when running this stack */
  categories: CategoryId[];
  /** Only explicitly pinned per-stack overrides; omitted categories inherit `categoryDefaults`! */
  modelOverrides: Partial<Record<CategoryId, string>>;
  /** Decoupled Action -> GesturePrimitive bindings */
  actionBindings: Record<string, StackActionBinding>;
  interactionConfig: StackInteractionConfig;
  /** Matching Gym scenario plugin ID */
  gymScenarioId: string;
  calibrationOverrides?: Partial<SpatialCalibrationConfig>;
  /** Optional per-stack serving parameter pins (inherits Tier-1 `modelParams` unless pinned) */
  modelParamOverrides?: ModelParamsMap;
  /** Optional per-stack ergonomic shapers (progressive zoom curve, pan accel, gaze fixation) */
  actionShapers?: Partial<ActionShapersConfig>;
  promotedBenchmarkNote?: string | null;
  builtIn?: boolean;
}

/**
 * Saved settings for one Solo Gym scenario (e.g. "solo-hands"), laid over the scenario plugin's own
 * `soloActionBindings` and the session's calibration when the scenario is entered. Written by QA
 * promotion (`POST /api/studies/tracker/gym/<scenario>/promote`, service/datasets/scenario_defaults.py)
 * so a winning experiment becomes what that scenario runs with.
 */
export interface GymScenarioOverride {
  /** Per action: only the fields that were promoted (e.g. { select: { primitiveId: "pinch-release" } }). */
  actionBindings?: Record<string, Partial<StackActionBinding>>;
  calibrationOverrides?: Record<string, unknown>;
  actionShapers?: Partial<ActionShapersConfig>;
  /** Which study run this came from. */
  promotedNote?: string;
}

export interface SpatialDefaultsState {
  schemaVersion: 2 | 3 | 4;
  /** Tier 1: Winning model ID per category */
  categoryDefaults: Record<string, string>;
  /** Tier 1: Saved per-model / per-category serving controls (resolution, conf, MPS, EMA, VAD hangover) */
  modelParams?: ModelParamsMap;
  /** Tier 2: Named stacked situations */
  stacks: StackedSituationDefault[];
  /** Explicit consumer app default stack (completely insulated from Gym/Sandbox preview!) */
  activeConsumerStackId: string;
  /** Promoted per-scenario settings for Solo Gym scenarios, keyed by scenario id. */
  gymScenarioOverrides?: Record<string, GymScenarioOverride>;
}

export const DEFAULT_INTERACTION_CONFIG: StackInteractionConfig = {
  pointerMapping: "comfort-box",
  comfortBox: DEFAULT_COMFORT_BOX,
  restZoneBottomY: 0.88,
  requirePalmFacing: false,
  bimanualGraceMs: 140,
  adaptiveIdleNeutral: true,
};

function makeBindings(
  overrides: Partial<Record<ActionChannelId, Partial<StackActionBinding>>> = {},
): Record<string, StackActionBinding> {
  const base: Record<ActionChannelId, StackActionBinding> = {
    aim: { enabled: true, primitiveId: "palm-center" },
    select: { enabled: true, primitiveId: "pinch-release" },
    pan: { enabled: true, primitiveId: "pinch-drag" },
    zoom: { enabled: true, primitiveId: "two-hand-pinch" },
    grabThrow: { enabled: true, primitiveId: "pinch-grab" },
    close: { enabled: true, primitiveId: "swipe-away" },
    walkDepth: { enabled: false, primitiveId: "proxemic-scale" },
  };
  for (const [k, patch] of Object.entries(overrides) as Array<
    [ActionChannelId, Partial<StackActionBinding>]
  >) {
    base[k] = { ...base[k], ...patch };
  }
  return base;
}

export function createDefaultCategoryMap(): Record<string, string> {
  const map: Record<string, string> = {};
  for (const cat of BUILTIN_CATEGORIES) {
    map[cat.id] = cat.defaultModelId;
  }
  return map;
}

export const BUILTIN_STACKS: readonly StackedSituationDefault[] = [
  {
    id: "sky-navigation",
    name: "Sky Navigation (Pinch Rotate + 2H Zoom)",
    group: "steering",
    purpose: "Touchless Sky & 3D Viewport Steering",
    tagline: "Open hand aims, 1-hand pinch-drag rotates 1:1, 2-hand pinch zooms, quick pinch taps, swipe clears.",
    categories: ["hands"],
    modelOverrides: {},
    actionBindings: makeBindings(),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-sky-nav",
    calibrationOverrides: {
      kinematicFilter: "one-euro",
      minCutoffHz: 1.4,
      betaSpeed: 0.08,
      deadzone: 0.06,
      pinchThreshold: 0.055,
      palmAnchoredDragClutch: true,
      immediateAimAfterRelease: true,
      ignoreUnboundFistHandSwitch: true,
      allowMovingPinchEntry: true,
      stabilizeSkyMotion: true,
    },
    actionShapers: {
      zoom: { ...ZOOM_CURVE_PRESETS["sky-telescope"] },
    },
    builtIn: true,
  },
  {
    id: "expert-sky-solo",
    name: "Solo Sky Control (Expert)",
    group: "steering",
    purpose: "Zero-Overlap Single-Operator 5-Channel Sky Stack",
    tagline: "Single-person lock, Open Palm aim, 1H pinch curtain-pan, 0ms 2H zoom, Depth Push select, Head Shake deselect.",
    categories: ["hands", "face", "depth", "subjects"],
    modelOverrides: {
      hands: "backend:mediapipe-hands",
      face: "backend:apple-vision-face",
      depth: "backend:da2-coreml",
      subjects: "backend:botsort",
    },
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "palm-center" },
      select: { enabled: true, primitiveId: "depth-poke" },
      pan: { enabled: true, primitiveId: "pinch-drag" },
      zoom: { enabled: true, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: false, primitiveId: "fist-grab" },
      close: { enabled: true, primitiveId: "shake-cancel" },
      walkDepth: { enabled: false, primitiveId: "dense-depth" },
    }),
    interactionConfig: {
      ...DEFAULT_INTERACTION_CONFIG,
      bimanualGraceMs: 48,
      restZoneBottomY: 0.9,
      requirePalmFacing: false,
    },
    calibrationOverrides: {
      operatorLockMode: "auto-active",
      pinchThreshold: 0.055,
      maxSubjects: 4,
    },
    actionShapers: {
      zoom: ZOOM_CURVE_PRESETS["sky-telescope"],
    },
    gymScenarioId: "stack-sky-nav",
    builtIn: true,
  },
  {
    id: "open-hand-depth",
    name: "Open Hand + Depth Push",
    group: "steering",
    purpose: "Zero-Clash Open-Hand Aim + Depth Poke Select",
    tagline: "Open hand aims, push hand forward (Depth) to click, pinch-drag rotates, 2-hand pinch zooms.",
    categories: ["hands", "depth"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "palm-center" },
      select: { enabled: true, primitiveId: "depth-poke" },
      pan: { enabled: true, primitiveId: "pinch-drag" },
      zoom: { enabled: true, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: true, primitiveId: "fist-grab" },
      close: { enabled: true, primitiveId: "swipe-away" },
      walkDepth: { enabled: false, primitiveId: "dense-depth" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-sky-nav",
    builtIn: true,
  },
  {
    id: "relaxed-fist-pan",
    name: "Relaxed Hand (Fist Drag + Instant Pinch)",
    group: "steering",
    purpose: "Ergonomic Desk Precision & 0ms Pinch Click",
    tagline: "Comfort-box relaxed hand aim, 0ms pinch click, true 4-finger fist 1:1 drag, 2-hand pinch zoom.",
    categories: ["hands"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "relaxed-hand" },
      select: { enabled: true, primitiveId: "pinch-down" },
      pan: { enabled: true, primitiveId: "fist-drag" },
      zoom: { enabled: true, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: true, primitiveId: "pinch-grab" },
      close: { enabled: true, primitiveId: "swipe-away" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG, restZoneBottomY: 0.86 },
    gymScenarioId: "stack-clumsy-gauntlet",
    builtIn: true,
  },
  {
    id: "ar-tabletop",
    name: "AR Tabletop Pick-Up & Throw",
    group: "ar-creative",
    purpose: "Desk-Anchored Object Manipulation",
    tagline: "Hands + Room Lines lock a real desk plane so you pick up, drop, or throw digital blocks 1:1.",
    categories: ["hands", "geometry"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "relaxed-hand" },
      select: { enabled: false, primitiveId: "pinch-down" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: false, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: true, primitiveId: "pinch-grab" },
      close: { enabled: true, primitiveId: "swipe-away" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG, pointerMapping: "full-frame" },
    gymScenarioId: "stack-ar-tabletop",
    builtIn: true,
  },
  {
    id: "edge-surfaces",
    name: "Edge Lock & Physics Surfaces",
    group: "ar-creative",
    purpose: "Structural Edges + Depth/Normal Filter + Person Mask + Homography",
    tagline: "Locks physical room ledges, ramps, walls & curved contours with foreground masking for real-time bounce physics.",
    categories: ["hands", "geometry", "depth", "segmentation", "motion"],
    modelOverrides: {
      geometry: "backend:mlsd-lines",
    },
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "relaxed-hand" },
      select: { enabled: false, primitiveId: "pinch-down" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: false, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: true, primitiveId: "pinch-grab" },
      close: { enabled: false, primitiveId: "swipe-away" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG, pointerMapping: "full-frame" },
    gymScenarioId: "stack-ar-tabletop",
    builtIn: true,
  },
  {
    id: "depth-creative",
    name: "Depth Brush & Sun Orb",
    group: "ar-creative",
    purpose: "Hands + Live Depth Fusion",
    tagline: "Closer hand creates thicker strokes or a brighter solar corona — exposes Z-jitter immediately.",
    categories: ["hands", "depth"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "relaxed-hand" },
      select: { enabled: true, primitiveId: "pinch-down" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: false, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: false, primitiveId: "pinch-grab" },
      close: { enabled: false, primitiveId: "open-palm-hold" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-depth-brush",
    builtIn: true,
  },
  {
    id: "multi-person-room",
    name: "Multi-Person Smart Room",
    group: "smart-room",
    purpose: "2–8 People + Operator Lock + Active Speaker",
    tagline: "Tracks multiple people simultaneously, rejects bystander hijacks, and locks onto the active speaker.",
    categories: ["subjects", "segmentation", "pose", "hands", "face", "audio"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "relaxed-hand" },
      select: { enabled: true, primitiveId: "pinch-release" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-smart-room",
    calibrationOverrides: {
      operatorLockMode: "auto-active",
      maxSubjects: 6,
    },
    builtIn: true,
  },
  {
    id: "dark-room-3wall",
    name: "Dark Room & 3-Wall Projector",
    group: "smart-room",
    purpose: "Low-Light Multi-Wall Tracking & Anti-Hijack",
    tagline: "Adaptive Low-Light Boost + Room Lines + Hands + People Lock keep steering rock-solid in dark rooms.",
    categories: ["preprocess", "hands", "geometry", "subjects"],
    modelOverrides: {},
    actionBindings: makeBindings(),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-dark-3wall",
    calibrationOverrides: {
      darkRoomBoost: true,
      operatorLockMode: "auto-active",
      kinematicFilter: "kalman-ca-predictive",
    },
    builtIn: true,
  },
  {
    id: "hands-free-gaze",
    name: "Hands-Free Head, Eyes & Voice",
    group: "hands-free",
    purpose: "Zero-Hands Steering via Head/Iris Gaze + Dwell/Brow",
    tagline: "Steer with head tilt or iris gaze, click via dwell or brow raise, and zoom by leaning closer.",
    categories: ["face", "audio"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "head-steer" },
      select: { enabled: true, primitiveId: "dwell-hold" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: true, primitiveId: "walk-depth" },
      grabThrow: { enabled: false, primitiveId: "pinch-grab" },
      close: { enabled: false, primitiveId: "swipe-away" },
      walkDepth: { enabled: false, primitiveId: "proxemic-scale" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG, restZoneBottomY: 0.92 },
    gymScenarioId: "stack-sky-nav",
    builtIn: true,
  },
  {
    id: "workspace-ai",
    name: "Workspace Objects, Tags & Scene AI",
    group: "smart-room",
    purpose: "Open-Vocab Object ID, 6DoF AprilTags, OCR & VLM",
    tagline: "Recognizes held objects and AprilTags, reads live text via OCR, and answers visual scene questions.",
    categories: ["objects", "semantics", "hands"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "relaxed-hand" },
      grabThrow: { enabled: true, primitiveId: "pinch-grab" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: false, primitiveId: "two-hand-pinch" },
      close: { enabled: false, primitiveId: "open-palm-hold" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-workspace-ai",
    calibrationOverrides: {
      openVocabPrompts: ["person", "cup", "phone", "laptop", "book", "bottle"],
    },
    builtIn: true,
  },
  {
    id: "look-and-snap",
    name: "Look & Snap Hands-Free",
    group: "hands-free",
    purpose: "Zero-Hands Eye/Head Aim + Snap/Knock/Nod Control",
    tagline: "Look at any target, snap fingers or nod YES to select, and shake head NO to dismiss.",
    categories: ["face", "acoustic", "affect"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "head-steer" },
      select: { enabled: true, primitiveId: "look-snap" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: false, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: false, primitiveId: "pinch-grab" },
      close: { enabled: true, primitiveId: "shake-cancel" },
      walkDepth: { enabled: false, primitiveId: "proxemic-scale" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG, restZoneBottomY: 0.94 },
    gymScenarioId: "stack-look-and-snap",
    calibrationOverrides: {
      enableAudioVad: true,
    },
    builtIn: true,
  },
  {
    id: "say-point-track",
    name: "Say → Point → Track Anything",
    group: "smart-room",
    purpose: "Phrase Grounding + Instant Sticky Object Lock",
    tagline: "Type or say an object name to pinpoint it in the room, then stick a live AR tracker onto it.",
    categories: ["acoustic", "grounding", "pointTrack", "hands"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "relaxed-hand" },
      select: { enabled: true, primitiveId: "point-snap" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: false, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: false, primitiveId: "pinch-grab" },
      close: { enabled: true, primitiveId: "swipe-away" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-say-point-track",
    calibrationOverrides: {
      groundingPrompt: "point to the phone",
    },
    builtIn: true,
  },
  {
    id: "bio-studio-ar",
    name: "Real-Light AR + Biometrics",
    group: "ar-creative",
    purpose: "Room-Lit 3D AR + Contactless Pulse & Depth",
    tagline: "Fuses spherical room light, live depth, hands & contactless rPPG heart rate into one reactive AR stage.",
    categories: ["hands", "depth", "optics", "biometrics", "face"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "palm-center" },
      select: { enabled: true, primitiveId: "pinch-down" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: true, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: false, primitiveId: "pinch-grab" },
      close: { enabled: false, primitiveId: "open-palm-hold" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-bio-studio-ar",
    builtIn: true,
  },
  {
    id: "puppet-theatre",
    name: "Puppet Theatre (Face + 5-Finger + Body)",
    group: "avatars",
    purpose: "Expressive 52-Blendshape + Chord + Mocap Avatar",
    tagline: "Drives a live digital avatar puppet using all 52 ARKit facial muscles, 5-finger thumb chords & body pose.",
    categories: ["face", "hands", "pose"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "palm-center" },
      select: { enabled: true, primitiveId: "thumb-middle-chord" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: true, primitiveId: "wrist-roll-dial" },
      grabThrow: { enabled: false, primitiveId: "pinch-grab" },
      close: { enabled: false, primitiveId: "open-palm-hold" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-puppet-theatre",
    builtIn: true,
  },
  {
    id: "relight-ar",
    name: "Relit PBR AR + Depth Occlusion",
    group: "ar-creative",
    purpose: "Real-Room Light Match + Foreground Cutout Occlusion",
    tagline: "Matches virtual PBR chrome shading to room Kelvin & lightDir while Depth + Segmentation occludes behind your body.",
    categories: ["depth", "optics", "segmentation"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: false, primitiveId: "palm-center" },
      select: { enabled: false, primitiveId: "pinch-down" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: false, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: false, primitiveId: "pinch-grab" },
      close: { enabled: false, primitiveId: "open-palm-hold" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-relight-ar",
    builtIn: true,
  },
  {
    id: "hands-free-cockpit",
    name: "Zero-Hands Eye-Gaze + Wink / Sound Cockpit",
    group: "hands-free",
    purpose: "Accessibility & Zero-Touch Multimodal Control",
    tagline: "Aim with binocular iris gaze and fire actions via Wink, Cheek Puff, YAMNet custom sound, or Silero voice gate.",
    categories: ["face", "acoustic", "audio"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "eye-gaze" },
      select: { enabled: true, primitiveId: "wink-left" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: false, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: false, primitiveId: "pinch-grab" },
      close: { enabled: true, primitiveId: "cheek-puff-trigger" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG, restZoneBottomY: 0.94 },
    gymScenarioId: "stack-hands-free-cockpit",
    calibrationOverrides: {
      enableAudioVad: true,
    },
    builtIn: true,
  },
  {
    id: "director-cam",
    name: "Director Cam (Auto-Framing + Level + Aesthetics)",
    group: "smart-room",
    purpose: "Intelligent Cinema Crop & Framing Coach",
    tagline: "Keeps the Primary Operator framed on Rule-of-Thirds while measuring Gravity Horizon tilt & Apple Aesthetics.",
    categories: ["subjects", "optics", "geometry"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: false, primitiveId: "palm-center" },
      select: { enabled: false, primitiveId: "pinch-down" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: false, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: false, primitiveId: "pinch-grab" },
      close: { enabled: false, primitiveId: "open-palm-hold" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-director-cam",
    calibrationOverrides: {
      operatorLockMode: "auto-active",
    },
    builtIn: true,
  },
  {
    id: "projector-avatar",
    name: "Projector Full-Body Avatar & Actions",
    group: "avatars",
    purpose: "Walk-In 3D Avatar Mirror + Zero Foot-Skate + Live Actions",
    tagline:
      "Fuses 3D Body (ARKit-91 / Vision 3D / SMPL-X / RTMW3D), Hands, Face Expressions, People Lock & Dark-Room Boost into a floor-grounded 3D avatar with causal body actions.",
    categories: ["pose", "hands", "face", "subjects", "objects", "preprocess"],
    modelOverrides: {},
    actionBindings: makeBindings({
      aim: { enabled: true, primitiveId: "relaxed-hand" },
      select: { enabled: true, primitiveId: "pinch-down" },
      pan: { enabled: false, primitiveId: "fist-drag" },
      zoom: { enabled: false, primitiveId: "two-hand-pinch" },
      grabThrow: { enabled: true, primitiveId: "pinch-grab" },
      close: { enabled: false, primitiveId: "open-palm-hold" },
      walkDepth: { enabled: true, primitiveId: "body-3d-depth" },
    }),
    interactionConfig: { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: "stack-projector-avatar",
    calibrationOverrides: {
      kinematicFilter: "ik-bone-constrained",
      operatorLockMode: "auto-active",
      darkRoomBoost: true,
      maxSubjects: 4,
    },
    builtIn: true,
  },
];

export function createFactoryDefaultsState(): SpatialDefaultsState {
  return {
    schemaVersion: 4,
    categoryDefaults: createDefaultCategoryMap(),
    modelParams: {},
    stacks: BUILTIN_STACKS.map((s) => ({
      ...s,
      categories: [...s.categories],
      modelOverrides: { ...s.modelOverrides },
      actionBindings: Object.fromEntries(
        Object.entries(s.actionBindings).map(([k, v]) => [k, { ...v }]),
      ),
      interactionConfig: {
        ...s.interactionConfig,
        comfortBox: { ...s.interactionConfig.comfortBox },
      },
      calibrationOverrides: s.calibrationOverrides ? { ...s.calibrationOverrides } : undefined,
      modelParamOverrides: s.modelParamOverrides ? { ...s.modelParamOverrides } : undefined,
      actionShapers: s.actionShapers
        ? {
            ...s.actionShapers,
            zoom: s.actionShapers.zoom ? { ...s.actionShapers.zoom } : undefined,
            pan: s.actionShapers.pan ? { ...s.actionShapers.pan } : undefined,
            gaze: s.actionShapers.gaze ? { ...s.actionShapers.gaze } : undefined,
          }
        : undefined,
    })),
    activeConsumerStackId: "sky-navigation",
  };
}

// ---------------------------------------------------------------------------
// Pure Resolution Helpers
// ---------------------------------------------------------------------------

export function getStackGroupId(
  stack: Pick<StackedSituationDefault, "id" | "group" | "builtIn">,
): StackGroupId {
  if (stack.group) return stack.group;
  const builtin = BUILTIN_STACKS.find((b) => b.id === stack.id);
  if (builtin?.group) return builtin.group;
  return stack.builtIn === false ? "custom" : "steering";
}

export function getStackGroupMeta(groupId: StackGroupId): {
  id: StackGroupId;
  title: string;
  subtitle: string;
} {
  return STACK_GROUPS.find((g) => g.id === groupId) ?? STACK_GROUPS[STACK_GROUPS.length - 1];
}

export function findStack(
  state: SpatialDefaultsState,
  stackId: string,
): StackedSituationDefault | undefined {
  return state.stacks.find((s) => s.id === stackId);
}

export function getActiveConsumerStack(state: SpatialDefaultsState): StackedSituationDefault {
  return findStack(state, state.activeConsumerStackId) ?? state.stacks[0] ?? BUILTIN_STACKS[0];
}

export function resolveModelForStack(
  state: SpatialDefaultsState,
  stackId: string,
  categoryId: CategoryId,
): { modelId: string; source: "stack-override" | "category-default" } {
  const stack = findStack(state, stackId);
  const pinned = stack?.modelOverrides?.[categoryId];
  if (pinned) {
    return { modelId: pinned, source: "stack-override" };
  }
  const catDefault =
    state.categoryDefaults[categoryId] ??
    getCategory(categoryId)?.defaultModelId ??
    DEFAULT_ROUTER_CONFIG[categoryId as keyof typeof DEFAULT_ROUTER_CONFIG]?.primaryEngineId ??
    "browser:mediapipe-hands";
  return { modelId: catDefault, source: "category-default" };
}

/**
 * Projects a StackedSituationDefault's decoupled `actionBindings` onto the
 * ergonomic `UxProfileConfig` contract consumed by `SpatialGestureEngine`.
 */
export function stackToUxProfile(
  stack: Pick<StackedSituationDefault, "id" | "name" | "tagline" | "actionBindings" | "interactionConfig">,
): UxProfileConfig {
  const b = stack.actionBindings;
  const pick = <T extends string>(action: ActionChannelId, fallback: T): T =>
    (b[action]?.primitiveId as T | undefined) ?? fallback;
  return {
    id: stack.id,
    name: stack.name,
    description: stack.tagline,
    enabledChannels: {
      aim: Boolean(b.aim?.enabled),
      select: Boolean(b.select?.enabled),
      pan: Boolean(b.pan?.enabled),
      zoom: Boolean(b.zoom?.enabled),
      grabThrow: Boolean(b.grabThrow?.enabled),
      close: Boolean(b.close?.enabled),
      walkDepth: Boolean(b.walkDepth?.enabled),
    },
    bindings: {
      aim: pick<AimBinding>("aim", "palm-center"),
      select: pick<SelectBinding>("select", "pinch-release"),
      pan: pick<PanBinding>("pan", "pinch-drag"),
      zoom: pick<ZoomBinding>("zoom", "two-hand-pinch"),
      grabThrow: pick<GrabThrowBinding>("grabThrow", "pinch-grab"),
      close: pick<CloseBinding>("close", "swipe-away"),
      walkDepth: pick<WalkDepthBinding>("walkDepth", "proxemic-scale"),
    },
    pointerMapping: stack.interactionConfig.pointerMapping,
    comfortBox: { ...stack.interactionConfig.comfortBox },
    restZoneBottomY: stack.interactionConfig.restZoneBottomY,
    requirePalmFacing: stack.interactionConfig.requirePalmFacing,
    bimanualGraceMs: stack.interactionConfig.bimanualGraceMs,
    adaptiveIdleNeutral: stack.interactionConfig.adaptiveIdleNeutral,
  };
}

export function buildLayersForCategories(
  enabledCategories: ReadonlySet<CategoryId>,
  opts?: { consumerClean?: boolean },
): SpatialLayerVisibility {
  const layers: SpatialLayerVisibility = {
    ...DEFAULT_LAYERS,
    camera: true,
    hands: false,
    face: false,
    pose: false,
    depth: false,
    edges: false,
    lines: false,
    segmentation: false,
    reticle: !opts?.consumerClean,
    subjects: false,
    objects: false,
    mattingCutout: false,
    bodyParts: false,
    flow: false,
    points: false,
    ocr: false,
    fiducials: false,
    gazeTarget: false,
    horizon3d: false,
    saliency: false,
    pointTrack: false,
    grounding: false,
    wildlifeDocs: false,
  };
  for (const catId of enabledCategories) {
    if (opts?.consumerClean && catId !== "hands" && catId !== "face" && catId !== "pose") {
      // Consumer overlay stays calm (never leaks purple depth washes or edge clutter)
      continue;
    }
    const def = getCategory(catId);
    if (!def) continue;
    for (const key of def.visualLayers) {
      layers[key] = true;
    }
  }
  return layers;
}

export interface ResolvedStackRuntime {
  stack: StackedSituationDefault;
  router: RouterConfigMap;
  layers: SpatialLayerVisibility;
  uxProfile: UxProfileConfig;
  calibration: SpatialCalibrationConfig;
  resolvedModels: Record<string, { modelId: string; source: "stack-override" | "category-default" }>;
}

/**
 * Resolves a Stacked Situation into concrete runtime `RouterConfigMap`, `SpatialLayerVisibility`,
 * `UxProfileConfig`, and `SpatialCalibrationConfig` — honoring Tier 1 defaults + Tier 2 pins,
 * and gracefully falling back ONLY when `allowOfflineFallback` is true (e.g. production consumer).
 */
export function resolveStackRuntime(
  state: SpatialDefaultsState,
  stackId: string,
  catalog: readonly RouterEngineDescriptor[] = [],
  opts?: {
    baseCalibration?: SpatialCalibrationConfig;
    consumerClean?: boolean;
    allowOfflineFallback?: boolean;
  },
): ResolvedStackRuntime {
  const stack = findStack(state, stackId) ?? getActiveConsumerStack(state);
  const enabledCats = new Set<CategoryId>(stack.categories);

  // Also ensure any enabled gesture primitive's requiredCategories are included!
  for (const binding of Object.values(stack.actionBindings)) {
    if (!binding?.enabled) continue;
    const prim = getGesturePrimitive(binding.primitiveId);
    if (prim && prim.id !== "dwell-hold") {
      for (const req of prim.requiredCategories) enabledCats.add(req);
    }
  }

  const router: RouterConfigMap = {} as RouterConfigMap;
  const resolvedModels: Record<string, { modelId: string; source: "stack-override" | "category-default" }> = {};
  const allCatIds = new Set<CategoryId>([...ALL_MODALITIES, ...getAllCategoryIds(), ...enabledCats]);

  for (const catId of allCatIds) {
    const resolved = resolveModelForStack(state, stack.id, catId);
    let primaryId = resolved.modelId;
    const baseSlot = DEFAULT_ROUTER_CONFIG[catId as keyof typeof DEFAULT_ROUTER_CONFIG];
    let fallbackId: string | null = baseSlot?.fallbackEngineId ?? null;

    if (opts?.allowOfflineFallback && catalog.length > 0) {
      const desc = catalog.find((e) => e.id === primaryId);
      if (desc && !desc.available) {
        const readyBrowser = catalog.find(
          (e) => e.modality === catId && e.available && e.location === "browser",
        );
        if (readyBrowser) {
          fallbackId = readyBrowser.id;
          primaryId = readyBrowser.id;
        }
      }
    }

    resolvedModels[catId] = { modelId: primaryId, source: resolved.source };
    router[catId] = {
      enabled: enabledCats.has(catId),
      primaryEngineId: primaryId,
      fallbackEngineId: fallbackId,
      compareEngineId: null,
    };
  }

  const baseCal = opts?.baseCalibration ?? DEFAULT_CALIBRATION;
  const mergedModelParams: ModelParamsMap = {};
  for (const [k, v] of Object.entries(state.modelParams ?? {})) {
    mergedModelParams[k] = { ...v };
  }
  for (const [k, v] of Object.entries(stack.modelParamOverrides ?? {})) {
    mergedModelParams[k] = { ...(mergedModelParams[k] ?? {}), ...v };
  }
  const mergedShapers = mergeActionShapers(
    DEFAULT_ACTION_SHAPERS,
    stack.actionShapers ?? stack.calibrationOverrides?.actionShapers,
  );
  const calibration: SpatialCalibrationConfig = {
    ...baseCal,
    ...(stack.calibrationOverrides ?? {}),
    mirrorX: baseCal.mirrorX,
    modelParams: mergedModelParams,
    actionShapers: mergedShapers,
  };

  return {
    stack,
    router,
    layers: buildLayersForCategories(enabledCats, { consumerClean: opts?.consumerClean }),
    uxProfile: stackToUxProfile(stack),
    calibration,
    resolvedModels,
  };
}

// ---------------------------------------------------------------------------
// Pure Immutable Mutators
// ---------------------------------------------------------------------------

export function setModelParams(
  state: SpatialDefaultsState,
  targetId: string,
  patch: Record<string, unknown>,
): SpatialDefaultsState {
  const prevMap = state.modelParams ?? {};
  const nextEntry = { ...(prevMap[targetId] ?? {}), ...patch };
  return {
    ...state,
    modelParams: {
      ...prevMap,
      [targetId]: nextEntry,
    },
  };
}

export function setStackActionShapers(
  state: SpatialDefaultsState,
  stackId: string,
  patch: Partial<ActionShapersConfig>,
): SpatialDefaultsState {
  return {
    ...state,
    stacks: state.stacks.map((s) => {
      if (s.id !== stackId) return s;
      const merged = mergeActionShapers(
        mergeActionShapers(DEFAULT_ACTION_SHAPERS, s.actionShapers),
        patch,
      );
      return { ...s, actionShapers: merged };
    }),
  };
}

export function setStackModelParamOverride(
  state: SpatialDefaultsState,
  stackId: string,
  targetId: string,
  patch: Record<string, unknown> | null,
): SpatialDefaultsState {
  return {
    ...state,
    stacks: state.stacks.map((s) => {
      if (s.id !== stackId) return s;
      const nextOv = { ...(s.modelParamOverrides ?? {}) };
      if (patch === null) {
        delete nextOv[targetId];
      } else {
        nextOv[targetId] = { ...(nextOv[targetId] ?? {}), ...patch };
      }
      return { ...s, modelParamOverrides: nextOv };
    }),
  };
}

export function setCategoryDefault(
  state: SpatialDefaultsState,
  categoryId: CategoryId,
  modelId: string,
): SpatialDefaultsState {
  return {
    ...state,
    categoryDefaults: {
      ...state.categoryDefaults,
      [categoryId]: modelId,
    },
  };
}

export function setStackModelOverride(
  state: SpatialDefaultsState,
  stackId: string,
  categoryId: CategoryId,
  modelId: string | null,
): SpatialDefaultsState {
  return {
    ...state,
    stacks: state.stacks.map((s) => {
      if (s.id !== stackId) return s;
      const nextOverrides = { ...s.modelOverrides };
      if (modelId === null || modelId === state.categoryDefaults[categoryId]) {
        delete nextOverrides[categoryId];
      } else {
        nextOverrides[categoryId] = modelId;
      }
      return { ...s, modelOverrides: nextOverrides };
    }),
  };
}

export function setStackCategories(
  state: SpatialDefaultsState,
  stackId: string,
  categories: CategoryId[],
): SpatialDefaultsState {
  const unique = Array.from(new Set(categories));
  return {
    ...state,
    stacks: state.stacks.map((s) => (s.id === stackId ? { ...s, categories: unique } : s)),
  };
}

export function setStackActionBinding(
  state: SpatialDefaultsState,
  stackId: string,
  actionId: ExperienceActionId,
  patch: Partial<StackActionBinding>,
): SpatialDefaultsState {
  return {
    ...state,
    stacks: state.stacks.map((s) => {
      if (s.id !== stackId) return s;
      const prev = s.actionBindings[actionId] ?? { enabled: false, primitiveId: "pinch-down" };
      const nextBinding: StackActionBinding = { ...prev, ...patch };
      const nextCategories = new Set<CategoryId>(s.categories);
      if (nextBinding.enabled) {
        const prim = getGesturePrimitive(nextBinding.primitiveId);
        if (prim && prim.id !== "dwell-hold") {
          for (const cat of prim.requiredCategories) nextCategories.add(cat);
        }
      }
      return {
        ...s,
        categories: Array.from(nextCategories),
        actionBindings: {
          ...s.actionBindings,
          [actionId]: nextBinding,
        },
      };
    }),
  };
}

export function setStackInteractionConfig(
  state: SpatialDefaultsState,
  stackId: string,
  patch: Partial<StackInteractionConfig>,
): SpatialDefaultsState {
  return {
    ...state,
    stacks: state.stacks.map((s) =>
      s.id === stackId
        ? { ...s, interactionConfig: { ...s.interactionConfig, ...patch } }
        : s,
    ),
  };
}

export function setActiveConsumerStack(
  state: SpatialDefaultsState,
  stackId: string,
): SpatialDefaultsState {
  if (!findStack(state, stackId)) return state;
  return { ...state, activeConsumerStackId: stackId };
}

export function updateStackFromSession(
  state: SpatialDefaultsState,
  stackId: string,
  params: {
    categories: CategoryId[];
    selectedModels: Partial<Record<CategoryId, string>>;
    actionBindings?: Record<string, StackActionBinding>;
    interactionConfig?: StackInteractionConfig;
    calibrationOverrides?: Partial<SpatialCalibrationConfig>;
    modelParamOverrides?: ModelParamsMap;
    actionShapers?: Partial<ActionShapersConfig>;
    promotedBenchmarkNote?: string | null;
  },
): SpatialDefaultsState {
  return {
    ...state,
    stacks: state.stacks.map((s) => {
      if (s.id !== stackId) return s;
      const nextOverrides: Partial<Record<CategoryId, string>> = {};
      for (const cat of params.categories) {
        const chosen = params.selectedModels[cat];
        if (chosen && chosen !== state.categoryDefaults[cat]) {
          nextOverrides[cat] = chosen;
        }
      }
      return {
        ...s,
        categories: Array.from(new Set(params.categories)),
        modelOverrides: nextOverrides,
        actionBindings: params.actionBindings ?? s.actionBindings,
        interactionConfig: params.interactionConfig ?? s.interactionConfig,
        calibrationOverrides: params.calibrationOverrides
          ? { ...(s.calibrationOverrides ?? {}), ...params.calibrationOverrides }
          : s.calibrationOverrides,
        modelParamOverrides: params.modelParamOverrides
          ? { ...(s.modelParamOverrides ?? {}), ...params.modelParamOverrides }
          : s.modelParamOverrides,
        actionShapers: params.actionShapers
          ? mergeActionShapers(
              mergeActionShapers(DEFAULT_ACTION_SHAPERS, s.actionShapers),
              params.actionShapers,
            )
          : s.actionShapers,
        promotedBenchmarkNote:
          params.promotedBenchmarkNote !== undefined
            ? params.promotedBenchmarkNote
            : s.promotedBenchmarkNote,
      };
    }),
  };
}

export function saveSessionAsNewStack(
  state: SpatialDefaultsState,
  params: {
    name: string;
    purpose?: string;
    categories: CategoryId[];
    selectedModels: Partial<Record<CategoryId, string>>;
    actionBindings: Record<string, StackActionBinding>;
    interactionConfig?: StackInteractionConfig;
    calibrationOverrides?: Partial<SpatialCalibrationConfig>;
    modelParamOverrides?: ModelParamsMap;
    actionShapers?: Partial<ActionShapersConfig>;
    gymScenarioId?: string;
  },
): { nextState: SpatialDefaultsState; created: StackedSituationDefault } {
  const cleanName = params.name.trim() || "Custom Stack";
  const slug = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const id = `stack-${slug || "custom"}-${Date.now().toString(36).slice(-4)}`;
  const overrides: Partial<Record<CategoryId, string>> = {};
  for (const cat of params.categories) {
    const chosen = params.selectedModels[cat];
    if (chosen && chosen !== state.categoryDefaults[cat]) {
      overrides[cat] = chosen;
    }
  }
  const created: StackedSituationDefault = {
    id,
    name: cleanName,
    group: "custom",
    purpose: params.purpose?.trim() || `${params.categories.length}-category custom stack`,
    tagline: `Custom stack (${params.categories.join(" + ")})`,
    categories: Array.from(new Set(params.categories)),
    modelOverrides: overrides,
    actionBindings: Object.fromEntries(
      Object.entries(params.actionBindings).map(([k, v]) => [k, { ...v }]),
    ),
    interactionConfig: params.interactionConfig
      ? { ...params.interactionConfig }
      : { ...DEFAULT_INTERACTION_CONFIG },
    gymScenarioId: params.gymScenarioId ?? "stack-custom",
    calibrationOverrides: params.calibrationOverrides ? { ...params.calibrationOverrides } : undefined,
    modelParamOverrides: params.modelParamOverrides ? { ...params.modelParamOverrides } : undefined,
    actionShapers: params.actionShapers
      ? mergeActionShapers(DEFAULT_ACTION_SHAPERS, params.actionShapers)
      : undefined,
    builtIn: false,
  };
  return {
    created,
    nextState: {
      ...state,
      stacks: [...state.stacks, created],
    },
  };
}

export function deleteCustomStack(
  state: SpatialDefaultsState,
  stackId: string,
): SpatialDefaultsState {
  const target = findStack(state, stackId);
  if (!target || target.builtIn) return state;
  const remaining = state.stacks.filter((s) => s.id !== stackId);
  const nextActive =
    state.activeConsumerStackId === stackId ? "sky-navigation" : state.activeConsumerStackId;
  return {
    ...state,
    stacks: remaining,
    activeConsumerStackId: nextActive,
  };
}

export function resetStackToFactory(
  state: SpatialDefaultsState,
  stackId: string,
): SpatialDefaultsState {
  const builtin = BUILTIN_STACKS.find((s) => s.id === stackId);
  if (!builtin) return state;
  return {
    ...state,
    stacks: state.stacks.map((s) => (s.id === stackId ? { ...builtin } : s)),
  };
}

export function exportStackRecipe(
  state: SpatialDefaultsState,
  stackId: string,
  catalog: readonly RouterEngineDescriptor[] = [],
  serviceUrl = "http://127.0.0.1:8770",
): string {
  const stack = findStack(state, stackId) ?? getActiveConsumerStack(state);
  const resolvedModels: Record<string, { modelId: string; name: string; source: string }> = {};
  for (const cat of stack.categories) {
    const r = resolveModelForStack(state, stack.id, cat);
    resolvedModels[cat] = {
      modelId: r.modelId,
      name: getModelDisplayName(r.modelId, catalog),
      source: r.source,
    };
  }
  const payload = {
    schemaVersion: 2,
    kind: "spatial-tracker-stack-recipe",
    stackId: stack.id,
    name: stack.name,
    purpose: stack.purpose,
    categories: stack.categories,
    resolvedModels,
    actionBindings: stack.actionBindings,
    interactionConfig: stack.interactionConfig,
    calibrationOverrides: stack.calibrationOverrides ?? {},
  };
  return [
    `// === Spatial Tracker Stack Recipe: ${stack.name} ===`,
    `// 1. Apply in @spatial-tracker/sdk`,
    `tracker.setActiveConsumerStack("${stack.id}");`,
    ``,
    `// 2. Sync to Local Perception Router (${serviceUrl})`,
    `curl -X POST ${serviceUrl}/api/defaults -H "Content-Type: application/json" -d '${JSON.stringify({ activeConsumerStackId: stack.id })}'`,
    ``,
    `// 3. Portable Recipe JSON`,
    JSON.stringify(payload, null, 2),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Persistent Browser Store (with 1-Time Migration from Legacy v1/v2 Keys)
// ---------------------------------------------------------------------------

const DEFAULTS_STORAGE_KEY = "spatial-tracker-defaults-v2";
const LEGACY_UX_KEY = "spatial-tracker-ux-profiles-v2";
const LEGACY_CONFIG_KEY = "spatial-tracker-config-v1";

const defaultsListeners = new Set<() => void>();
const SERVER_DEFAULTS: SpatialDefaultsState = createFactoryDefaultsState();
let cachedDefaultsRaw: string | null | undefined;
let cachedDefaultsVal: SpatialDefaultsState = SERVER_DEFAULTS;

export function subscribeStoredDefaults(cb: () => void): () => void {
  defaultsListeners.add(cb);
  return () => defaultsListeners.delete(cb);
}

export function getServerDefaults(): SpatialDefaultsState {
  return SERVER_DEFAULTS;
}

export function normalizeLoadedDefaults(raw: Partial<SpatialDefaultsState>): SpatialDefaultsState {
  const factory = createFactoryDefaultsState();
  const isLegacySchema = (raw.schemaVersion ?? 0) < 4;
  const categoryDefaults: Record<string, string> = {
    ...factory.categoryDefaults,
    ...(raw.categoryDefaults ?? {}),
  };
  // Clean up any stale retired aliases from earlier versions
  for (const [cat, mid] of Object.entries(categoryDefaults)) {
    if (mid === "browser:depth-heuristic") categoryDefaults[cat] = "browser:depth-proxy";
    if (mid === "backend:opencv-edges-lines") categoryDefaults[cat] = "backend:opencv-canny-hough";
    if (mid === "backend:video-depth-anything") categoryDefaults[cat] = "backend:depth-anything-v2-onnx";
  }

  const incomingStacks = Array.isArray(raw.stacks) ? raw.stacks : [];
  const incomingById = new Map(incomingStacks.filter((s) => s?.id).map((s) => [s.id, s]));
  const mergedStacks: StackedSituationDefault[] = [];
  const seen = new Set<string>();
  for (const b of factory.stacks) {
    const saved = incomingById.get(b.id);
    if (saved) {
      const mergedBindings: Record<string, StackActionBinding> = {
        ...b.actionBindings,
        ...(saved.actionBindings ?? {}),
      };
      // One-time non-destructive v3 -> v4 migration: heal legacy built-in gesture binding conflicts
      // while preserving 100% of user custom stacks, category default models, pins, and serving params.
      if (isLegacySchema) {
        const aimPrim = mergedBindings.aim?.enabled ? mergedBindings.aim.primitiveId : null;
        if (
          mergedBindings.close?.primitiveId === "open-palm-hold" &&
          (aimPrim === "palm-center" || aimPrim === "relaxed-hand")
        ) {
          mergedBindings.close = { ...mergedBindings.close, primitiveId: "swipe-away" };
        }
        if (
          b.id === "multi-person-room" &&
          mergedBindings.select?.enabled &&
          mergedBindings.select.primitiveId === "pinch-down" &&
          mergedBindings.pan?.enabled &&
          mergedBindings.pan.primitiveId === "pinch-drag"
        ) {
          mergedBindings.select = { ...mergedBindings.select, primitiveId: "pinch-release" };
        }
        if (
          b.id === "hands-free-gaze" &&
          mergedBindings.zoom?.enabled &&
          mergedBindings.zoom.primitiveId === "walk-depth" &&
          mergedBindings.walkDepth?.enabled
        ) {
          mergedBindings.walkDepth = { ...mergedBindings.walkDepth, enabled: false };
        }
      }
      mergedStacks.push({
        ...b,
        ...saved,
        group: b.group,
        builtIn: true,
        actionBindings: mergedBindings,
        interactionConfig: { ...b.interactionConfig, ...(saved.interactionConfig ?? {}) },
        modelParamOverrides: saved.modelParamOverrides
          ? { ...(b.modelParamOverrides ?? {}), ...saved.modelParamOverrides }
          : b.modelParamOverrides,
        actionShapers: saved.actionShapers
          ? mergeActionShapers(
              mergeActionShapers(DEFAULT_ACTION_SHAPERS, b.actionShapers),
              saved.actionShapers,
            )
          : b.actionShapers,
      });
    } else {
      mergedStacks.push(b);
    }
    seen.add(b.id);
  }
  for (const s of incomingStacks) {
    if (s?.id && !seen.has(s.id)) {
      mergedStacks.push({
        ...s,
        group: s.group ?? "custom",
        builtIn: false,
        interactionConfig: { ...DEFAULT_INTERACTION_CONFIG, ...(s.interactionConfig ?? {}) },
      });
    }
  }

  const activeConsumerStackId =
    raw.activeConsumerStackId && mergedStacks.some((s) => s.id === raw.activeConsumerStackId)
      ? raw.activeConsumerStackId
      : factory.activeConsumerStackId;

  const modelParams: ModelParamsMap = {};
  if (raw.modelParams && typeof raw.modelParams === "object") {
    for (const [k, v] of Object.entries(raw.modelParams)) {
      if (v && typeof v === "object") modelParams[k] = { ...v };
    }
  }

  // Kept verbatim: QA promotion writes these on the hub, and Studio's whole-document save must not drop them.
  const gymScenarioOverrides: Record<string, GymScenarioOverride> = {};
  if (raw.gymScenarioOverrides && typeof raw.gymScenarioOverrides === "object") {
    for (const [k, v] of Object.entries(raw.gymScenarioOverrides)) {
      if (v && typeof v === "object") gymScenarioOverrides[k] = JSON.parse(JSON.stringify(v)) as GymScenarioOverride;
    }
  }

  return {
    schemaVersion: 4,
    categoryDefaults,
    modelParams,
    stacks: mergedStacks,
    activeConsumerStackId,
    ...(Object.keys(gymScenarioOverrides).length ? { gymScenarioOverrides } : {}),
  };
}

function migrateLegacyDefaults(): SpatialDefaultsState {
  const factory = createFactoryDefaultsState();
  if (typeof window === "undefined") return factory;
  try {
    const legacyCfgRaw = window.localStorage.getItem(LEGACY_CONFIG_KEY);
    if (legacyCfgRaw) {
      const legacyCfg = JSON.parse(legacyCfgRaw) as {
        router?: Record<string, { primaryEngineId?: string }>;
      };
      if (legacyCfg?.router) {
        for (const mod of ALL_MODALITIES) {
          const eid = legacyCfg.router[mod]?.primaryEngineId;
          if (eid) factory.categoryDefaults[mod] = eid;
        }
      }
    }
    const legacyUxRaw = window.localStorage.getItem(LEGACY_UX_KEY);
    if (legacyUxRaw) {
      const legacyUx = JSON.parse(legacyUxRaw) as { activeId?: string };
      if (legacyUx?.activeId === "open-hand-depth") {
        factory.activeConsumerStackId = "open-hand-depth";
      } else if (legacyUx?.activeId === "relaxed-hand") {
        factory.activeConsumerStackId = "relaxed-fist-pan";
      } else if (legacyUx?.activeId === "hands-free-gameface") {
        factory.activeConsumerStackId = "hands-free-gaze";
      }
    }
  } catch {
    // ignore malformed legacy state
  }
  return normalizeLoadedDefaults(factory);
}

export function getClientDefaults(): SpatialDefaultsState {
  if (typeof window === "undefined") return SERVER_DEFAULTS;
  try {
    const raw = window.localStorage.getItem(DEFAULTS_STORAGE_KEY);
    if (raw === cachedDefaultsRaw) return cachedDefaultsVal;
    cachedDefaultsRaw = raw;
    if (!raw) {
      cachedDefaultsVal = migrateLegacyDefaults();
      return cachedDefaultsVal;
    }
    const parsed = JSON.parse(raw) as Partial<SpatialDefaultsState>;
    cachedDefaultsVal = normalizeLoadedDefaults(parsed);
    return cachedDefaultsVal;
  } catch {
    cachedDefaultsVal = SERVER_DEFAULTS;
    return cachedDefaultsVal;
  }
}

export function writeStoredDefaults(next: SpatialDefaultsState): void {
  const normalized = normalizeLoadedDefaults(next);
  cachedDefaultsVal = normalized;
  if (typeof window !== "undefined") {
    try {
      const serialized = JSON.stringify(normalized);
      cachedDefaultsRaw = serialized;
      window.localStorage.setItem(DEFAULTS_STORAGE_KEY, serialized);
    } catch {
      // ignore storage quota errors
    }
  }
  for (const cb of defaultsListeners) cb();
}
