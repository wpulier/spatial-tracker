/**
 * Single Source of Truth Perception Registry for @spatial-tracker/sdk.
 *
 * Guardrail #1: Pure metadata + empty runtime plugin maps ONLY —
 * NEVER statically imports `gym/`, `browser-plugins/`, `overlays/`, or Studio UI,
 * preserving the <10ms root bundle split for `@spatial-tracker/sdk/provider`.
 */

import {
  ALL_MODALITIES,
  BROWSER_ENGINE_CATALOG,
  EXTERNAL_ENGINE_CATALOG,
  type CategoryId,
  type ExperienceActionId,
  type GesturePrimitiveId,
  type ModalityGroupId,
  type RecordedScenarioId,
  type RouterEngineDescriptor,
  type SpatialFrame,
  type SpatialLayerVisibility,
} from "../protocol";
import type {
  CategoryMetricScorer,
  GymScenarioPlugin,
  OverlayRendererPlugin,
} from "./plugin-types";
import {
  BUILTIN_DIMENSIONS,
  findNativeModelsForDimension,
  getAllDimensions,
  getCategoryDimensions,
  getDimensionById,
  getDimensionByScenarioId,
  getModelDimensionSupport,
  KNOWN_BACKEND_DIMENSION_SUPPORT,
  readFrameSignalPath,
  type CapabilityDimensionDef,
} from "./dimensions";

import {
  MANIFEST_BACKEND_MODELS,
  MANIFEST_DOWNLOAD_KEYS,
  MANIFEST_LEGACY_ENGINE_ALIASES,
  MANIFEST_MODALITIES,
  MANIFEST_VERSION,
  type BackendModelManifestEntry,
  type BackendWorkerPool,
  type DownloadKeyManifestEntry,
} from "./generated-manifest";

export {
  BUILTIN_DIMENSIONS,
  findNativeModelsForDimension,
  getAllDimensions,
  getCategoryDimensions,
  getDimensionById,
  getDimensionByScenarioId,
  getModelDimensionSupport,
  KNOWN_BACKEND_DIMENSION_SUPPORT,
  MANIFEST_BACKEND_MODELS,
  MANIFEST_DOWNLOAD_KEYS,
  MANIFEST_LEGACY_ENGINE_ALIASES,
  MANIFEST_MODALITIES,
  MANIFEST_VERSION,
  readFrameSignalPath,
  type BackendModelManifestEntry,
  type BackendWorkerPool,
  type CapabilityDimensionDef,
  type DownloadKeyManifestEntry,
};

const BACKEND_MANIFEST_BY_ID = new Map<string, BackendModelManifestEntry>(
  MANIFEST_BACKEND_MODELS.map((m) => [m.id, m]),
);

export function resolveLegacyEngineId(modelId: string): string {
  return MANIFEST_LEGACY_ENGINE_ALIASES[modelId] ?? modelId;
}

export function getBackendModelManifestEntry(
  modelId: string | null | undefined,
): BackendModelManifestEntry | undefined {
  if (!modelId) return undefined;
  return BACKEND_MANIFEST_BY_ID.get(resolveLegacyEngineId(modelId));
}

// ---------------------------------------------------------------------------
// 1. Declarative Category Registry (20 Built-ins + Dynamic Custom Categories)
// ---------------------------------------------------------------------------

export interface CategoryDefinition {
  readonly id: CategoryId;
  readonly name: string;
  readonly shortName: string;
  readonly group: ModalityGroupId;
  readonly tagline: string;
  readonly accentClass: string;
  readonly defaultModelId: string;
  readonly soloGymId: string;
  /** Optional multi-lens Gym scenario IDs (auto-populated from CapabilityDimensions when omitted) */
  readonly soloGymIds?: readonly string[];
  /** Delineated perceptual dimensions belonging to this category */
  readonly dimensions?: readonly CapabilityDimensionDef[];
  readonly visualLayers: ReadonlyArray<keyof SpatialLayerVisibility>;
  readonly contextualTool?:
    | "objects-prompt"
    | "vlm-ask"
    | "mic-vad"
    | "dark-boost"
    | "operator-lock"
    | "grounding-prompt"
    | "point-track-seed"
    | "capture-3d";
  readonly recommendedClip: Exclude<RecordedScenarioId, "captured" | "uploaded">;
  readonly builtIn?: boolean;
  readonly hasFrameData?: (frame: SpatialFrame) => boolean;
}

export const CATEGORY_GROUPS: ReadonlyArray<{
  id: ModalityGroupId;
  title: string;
  subtitle: string;
}> = [
  { id: "human", title: "Human", subtitle: "Hands, face & gaze, 3D body & people lock" },
  { id: "scene", title: "Scene & Depth", subtitle: "Depth maps, person cutouts, objects & motion" },
  { id: "world", title: "Room & AI", subtitle: "Room lines, OCR & Scene AI, voice & low-light" },
  { id: "bio", title: "Bio & Signals", subtitle: "Acoustic triggers, affect/nod, contactless rPPG & room light" },
  { id: "frontier", title: "Spatial Frontier", subtitle: "Click-to-track, visual grounding, 3D capture & pets/docs" },
  { id: "custom", title: "Custom", subtitle: "User & external worker perception categories" },
] as const;

export const BUILTIN_CATEGORIES: readonly CategoryDefinition[] = [
  {
    id: "hands",
    name: "Hand Tracking",
    shortName: "Hands",
    group: "human",
    tagline: "21 finger joints for pointing, pinching, fists & grabbing",
    accentClass: "text-emerald-300",
    defaultModelId: "browser:mediapipe-hands",
    soloGymId: "solo-hands",
    visualLayers: ["hands"],
    recommendedClip: "viewport-navigation",
    builtIn: true,
    hasFrameData: (f) => f.hands.length > 0,
  },
  {
    id: "face",
    name: "Face & Eye Gaze",
    shortName: "Face & Gaze",
    group: "human",
    tagline: "Head-tilt steering, winks, iris eye gaze & 52 facial expressions",
    accentClass: "text-sky-300",
    defaultModelId: "browser:mediapipe-face",
    soloGymId: "solo-face-head-steer",
    visualLayers: ["face"],
    recommendedClip: "wide-angle-face-gaze",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.face || (f.faces && f.faces.length > 0)),
  },
  {
    id: "pose",
    name: "Full-Body 3D Mocap",
    shortName: "3D Body",
    group: "human",
    tagline: "Whole-body 2D/3D skeleton, feet & walk-depth tracking",
    accentClass: "text-violet-300",
    defaultModelId: "browser:mediapipe-holistic",
    soloGymId: "solo-pose",
    visualLayers: ["pose"],
    recommendedClip: "full-body-feet-mocap",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.pose || (f.poses && f.poses.length > 0)),
  },
  {
    id: "subjects",
    name: "Multi-Person Lock",
    shortName: "People Lock",
    group: "human",
    tagline: "Persistent person IDs & anti-hijack primary operator lock",
    accentClass: "text-teal-300",
    defaultModelId: "browser:iou-tracker",
    soloGymId: "solo-subjects",
    visualLayers: ["subjects"],
    contextualTool: "operator-lock",
    recommendedClip: "multi-person-crossing",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.subjects && f.subjects.length > 0),
  },
  {
    id: "depth",
    name: "Depth Map",
    shortName: "Depth",
    group: "scene",
    tagline: "Pixel closeness & proximity distance from the camera",
    accentClass: "text-amber-300",
    defaultModelId: "browser:depth-proxy",
    soloGymId: "solo-depth",
    visualLayers: ["depth"],
    recommendedClip: "room-geometry",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.depth),
  },
  {
    id: "segmentation",
    name: "Person Cutout",
    shortName: "Cutout",
    group: "scene",
    tagline: "Real-time person masks, 4-person instances & hair alpha matting",
    accentClass: "text-fuchsia-300",
    defaultModelId: "browser:mediapipe-holistic",
    soloGymId: "solo-segmentation",
    visualLayers: ["segmentation"],
    recommendedClip: "multi-person-crossing",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.segmentation || f.instanceMasks || f.bodyParts),
  },
  {
    id: "objects",
    name: "Objects & Tags",
    shortName: "Objects",
    group: "scene",
    tagline: "Everyday objects, custom prompts & 6DoF AprilTag markers",
    accentClass: "text-orange-300",
    defaultModelId: "backend:yoloe-26",
    soloGymId: "solo-objects",
    visualLayers: ["objects", "fiducials"],
    contextualTool: "objects-prompt",
    recommendedClip: "workspace-objects-tags",
    builtIn: true,
    hasFrameData: (f) =>
      Boolean(
        (f.objects && f.objects.length > 0) ||
          (f.semantics?.fiducials && f.semantics.fiducials.length > 0),
      ),
  },
  {
    id: "motion",
    name: "Motion & Flow",
    shortName: "Motion",
    group: "scene",
    tagline: "Dense optical flow velocity vectors & moving point trails",
    accentClass: "text-indigo-300",
    defaultModelId: "backend:opencv-flow-lk",
    soloGymId: "solo-motion",
    visualLayers: ["flow", "points"],
    recommendedClip: "viewport-navigation",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.motionFlow || f.trackedPoints.length > 0),
  },
  {
    id: "geometry",
    name: "Desk & Wall Lines",
    shortName: "Room Lines",
    group: "world",
    tagline: "Sharp edges, desk planes, wall wireframes & gravity horizon",
    accentClass: "text-cyan-300",
    defaultModelId: "browser:sobel-hough",
    soloGymId: "solo-geometry",
    visualLayers: ["edges", "lines", "horizon3d"],
    recommendedClip: "room-geometry",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.lines.length > 0 || f.edges || f.calibration3d),
  },
  {
    id: "semantics",
    name: "Text & Scene AI",
    shortName: "Scene AI",
    group: "world",
    tagline: "Live on-device text reading (OCR) & visual scene Q&A",
    accentClass: "text-pink-300",
    defaultModelId: "backend:apple-vision-ocr",
    soloGymId: "solo-semantics",
    visualLayers: ["ocr"],
    contextualTool: "vlm-ask",
    recommendedClip: "workspace-objects-tags",
    builtIn: true,
    hasFrameData: (f) =>
      Boolean(
        f.semantics &&
          ((f.semantics.ocrBlocks?.length ?? 0) > 0 ||
            f.semantics.caption ||
            f.semantics.vlmAnswer),
      ),
  },
  {
    id: "audio",
    name: "Voice Activity",
    shortName: "Voice",
    group: "world",
    tagline: "Speech detection & lip-sync active speaker arbitration",
    accentClass: "text-lime-300",
    defaultModelId: "browser:webaudio-vad",
    soloGymId: "solo-audio",
    visualLayers: [],
    contextualTool: "mic-vad",
    recommendedClip: "dark-room-lowlight",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.audio),
  },
  {
    id: "preprocess",
    name: "Low-Light Boost",
    shortName: "Low-Light",
    group: "world",
    tagline: "Inference-only brightness lift for dim rooms",
    accentClass: "text-slate-300",
    defaultModelId: "browser:canvas-clahe-gamma",
    soloGymId: "solo-preprocess",
    visualLayers: [],
    contextualTool: "dark-boost",
    recommendedClip: "dark-room-lowlight",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.preprocess),
  },
  // Bio & Signals (4)
  {
    id: "acoustic",
    name: "Acoustic Triggers & Speech",
    shortName: "Acoustic",
    group: "bio",
    tagline: "Finger snap, clap, desk double-knock & local speech commands",
    accentClass: "text-yellow-300",
    defaultModelId: "browser:webaudio-acoustic",
    soloGymId: "solo-acoustic",
    visualLayers: [],
    contextualTool: "mic-vad",
    recommendedClip: "viewport-navigation",
    builtIn: true,
    hasFrameData: (f) =>
      Boolean(
        f.acoustic &&
          (f.acoustic.triggers.length > 0 ||
            f.acoustic.transcript ||
            f.acoustic.lastTriggerKind ||
            (f.acoustic.topClasses?.length ?? 0) > 0),
      ),
  },
  {
    id: "affect",
    name: "Affect, Nod & Fatigue",
    shortName: "Affect",
    group: "bio",
    tagline: "Valence/arousal, head-nod YES, head-shake NO, blink rate & focus",
    accentClass: "text-rose-300",
    defaultModelId: "browser:arkit-affect-52",
    soloGymId: "solo-affect",
    visualLayers: ["face"],
    recommendedClip: "wide-angle-face-gaze",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.affect),
  },
  {
    id: "biometrics",
    name: "Contactless Biometrics (rPPG)",
    shortName: "Biometrics",
    group: "bio",
    tagline: "Webcam heart rate (BPM), HRV & breathing rate from face micro-pulse",
    accentClass: "text-red-300",
    defaultModelId: "browser:rppg-pos-chrom",
    soloGymId: "solo-biometrics",
    visualLayers: ["face"],
    recommendedClip: "wide-angle-face-gaze",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.biometrics && (f.biometrics.waveform.length > 0 || f.biometrics.bpm !== null)),
  },
  {
    id: "optics",
    name: "Room Light, Saliency & Lens",
    shortName: "Optics & Light",
    group: "bio",
    tagline: "Real-time light vector, Kelvin temp, saliency heatmap & lens smudge",
    accentClass: "text-amber-200",
    defaultModelId: "browser:canvas-light-probe",
    soloGymId: "solo-optics",
    visualLayers: ["saliency"],
    recommendedClip: "room-geometry",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.optics),
  },
  // Spatial Frontier (4)
  {
    id: "pointTrack",
    name: "Click-to-Track Anything",
    shortName: "Point Track",
    group: "frontier",
    tagline: "Click any object or spot to stick a live AR tag & trail onto it",
    accentClass: "text-emerald-200",
    defaultModelId: "browser:point-track-ncc",
    soloGymId: "solo-pointTrack",
    visualLayers: ["pointTrack"],
    contextualTool: "point-track-seed",
    recommendedClip: "workspace-objects-tags",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.pointTrack && (f.pointTrack.active || f.pointTrack.bbox || f.pointTrack.trail.length > 0)),
  },
  {
    id: "grounding",
    name: "Visual Grounding & Pointing",
    shortName: "Grounding",
    group: "frontier",
    tagline: "Type a natural phrase and watch AI point exact pixels or boxes",
    accentClass: "text-sky-200",
    defaultModelId: "backend:mlx-molmo",
    soloGymId: "solo-grounding",
    visualLayers: ["grounding"],
    contextualTool: "grounding-prompt",
    recommendedClip: "workspace-objects-tags",
    builtIn: true,
    hasFrameData: (f) =>
      Boolean(
        f.grounding &&
          (f.grounding.points.length > 0 || f.grounding.boxes.length > 0 || f.grounding.answer),
      ),
  },
  {
    id: "scene3d",
    name: "3D Scene & Splat Capture",
    shortName: "3D Scene",
    group: "frontier",
    tagline: "Freeze-frame 3D point cloud or Gaussian Splat capture & orbit",
    accentClass: "text-purple-300",
    defaultModelId: "backend:depth-pointcloud-3d",
    soloGymId: "solo-scene3d",
    visualLayers: ["depth"],
    contextualTool: "capture-3d",
    recommendedClip: "room-geometry",
    builtIn: true,
    hasFrameData: (f) => Boolean(f.scene3d && f.scene3d.points.length > 0),
  },
  {
    id: "wildlifeDocs",
    name: "Pets & Document Scanner",
    shortName: "Pets & Docs",
    group: "frontier",
    tagline: "25-joint cat/dog animal pose & perspective-corrected document tables",
    accentClass: "text-teal-200",
    defaultModelId: "backend:apple-vision-document",
    soloGymId: "solo-wildlifeDocs",
    visualLayers: ["wildlifeDocs"],
    recommendedClip: "workspace-objects-tags",
    builtIn: true,
    hasFrameData: (f) =>
      Boolean(
        f.wildlifeDocs &&
          (f.wildlifeDocs.animals.length > 0 ||
            (f.wildlifeDocs.documentQuad?.length ?? 0) >= 4 ||
            (f.wildlifeDocs.paragraphs?.length ?? 0) > 0),
      ),
  },
];

// ---------------------------------------------------------------------------
// 2. Decoupled Gesture Primitives (Multi-Category!) -> Experience Actions
// ---------------------------------------------------------------------------

export type GestureSignalKind = "cursor" | "trigger" | "drag" | "scale" | "proximity" | "dismiss";

export interface GesturePrimitiveSpec {
  readonly id: GesturePrimitiveId;
  readonly label: string;
  readonly shortLabel: string;
  readonly cue: string;
  readonly signalKind: GestureSignalKind;
  /** Supports BOTH single-category and stacked multi-category gestures (e.g. depth-poke -> ["hands", "depth"]) */
  readonly requiredCategories: readonly CategoryId[];
  readonly primaryCategory: CategoryId;
  /** Optional capability requirements per backing category */
  readonly requiredCapabilities?: Readonly<Partial<Record<CategoryId, readonly string[]>>>;
  /** Optional custom evaluator for dynamically registered Gesture Primitives */
  readonly evaluate?: (
    frame: SpatialFrame,
    state: Record<string, unknown>,
  ) => { active: boolean; value?: number; triggered?: boolean };
}

export interface ExperienceActionSpec {
  readonly id: ExperienceActionId;
  readonly label: string;
  readonly shortLabel: string;
  readonly acceptsSignalKind: GestureSignalKind;
  readonly hint: string;
  readonly builtIn?: boolean;
}

export const BUILTIN_EXPERIENCE_ACTIONS: readonly ExperienceActionSpec[] = [
  { id: "aim", label: "Move Cursor", shortLabel: "Aim", acceptsSignalKind: "cursor", hint: "How you point or look at targets", builtIn: true },
  { id: "select", label: "Click / Select", shortLabel: "Click", acceptsSignalKind: "trigger", hint: "How you confirm a hovered target", builtIn: true },
  { id: "pan", label: "Pan / Rotate", shortLabel: "Pan", acceptsSignalKind: "drag", hint: "How you slide or rotate the canvas", builtIn: true },
  { id: "zoom", label: "Zoom In / Out", shortLabel: "Zoom", acceptsSignalKind: "scale", hint: "How you scale closer or wider", builtIn: true },
  { id: "grabThrow", label: "Pick Up / Throw", shortLabel: "Grab", acceptsSignalKind: "drag", hint: "How you carry, drop & toss objects", builtIn: true },
  { id: "close", label: "Close / Clear", shortLabel: "Close", acceptsSignalKind: "dismiss", hint: "How you dismiss cards or selections", builtIn: true },
  { id: "walkDepth", label: "Step Forward / Back", shortLabel: "Step", acceptsSignalKind: "proximity", hint: "Body proximity movement in 3D", builtIn: true },
] as const;

export const BUILTIN_GESTURE_PRIMITIVES: readonly GesturePrimitiveSpec[] = [
  // Cursor / Aim
  {
    id: "palm-center",
    label: "Open Hand (Palm)",
    shortLabel: "Open Hand",
    cue: "Glide open palm",
    signalKind: "cursor",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "relaxed-hand",
    label: "Relaxed Hand",
    shortLabel: "Relaxed Hand",
    cue: "Move comfortable hand",
    signalKind: "cursor",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "index-ray",
    label: "Index Finger Point",
    shortLabel: "Index Ray",
    cue: "Point index finger",
    signalKind: "cursor",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "head-steer",
    label: "Head Tilt",
    shortLabel: "Head Tilt",
    cue: "Tilt head to steer",
    signalKind: "cursor",
    requiredCategories: ["face"],
    primaryCategory: "face",
  },
  {
    id: "eye-gaze",
    label: "Eye Gaze",
    shortLabel: "Eye Gaze",
    cue: "Look with your eyes",
    signalKind: "cursor",
    requiredCategories: ["face"],
    primaryCategory: "face",
    requiredCapabilities: { face: ["iris-gaze"] },
  },
  // Trigger / Select (including stacked multi-category primitives!)
  {
    id: "depth-poke",
    label: "Push Forward (Depth)",
    shortLabel: "Depth Push",
    cue: "Push open hand toward camera",
    signalKind: "trigger",
    requiredCategories: ["hands", "depth"],
    primaryCategory: "depth",
  },
  {
    id: "pinch-down",
    label: "Instant Pinch",
    shortLabel: "Pinch",
    cue: "Pinch thumb & index",
    signalKind: "trigger",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "pinch-release",
    label: "Pinch Tap (on release)",
    shortLabel: "Pinch Tap",
    cue: "Quick pinch & release",
    signalKind: "trigger",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "gaze-pinch",
    label: "Look + Lap Pinch",
    shortLabel: "Gaze + Pinch",
    cue: "Look at target & pinch relaxed hand",
    signalKind: "trigger",
    requiredCategories: ["face", "hands"],
    primaryCategory: "face",
    requiredCapabilities: { face: ["iris-gaze"] },
  },
  {
    id: "dwell-hold",
    label: "Hold Still (Dwell)",
    shortLabel: "Hold Still",
    cue: "Pause cursor on target",
    signalKind: "trigger",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "brow-raise",
    label: "Eyebrow Raise",
    shortLabel: "Brow Raise",
    cue: "Lift eyebrows to click",
    signalKind: "trigger",
    requiredCategories: ["face"],
    primaryCategory: "face",
    requiredCapabilities: { face: ["blendshapes-52"] },
  },
  {
    id: "wink",
    label: "One-Eye Wink",
    shortLabel: "Wink",
    cue: "Wink one eye to click",
    signalKind: "trigger",
    requiredCategories: ["face"],
    primaryCategory: "face",
    requiredCapabilities: { face: ["blendshapes-52"] },
  },
  {
    id: "look-snap",
    label: "Look + Finger Snap",
    shortLabel: "Look+Snap",
    cue: "Look at target & snap fingers",
    signalKind: "trigger",
    requiredCategories: ["face", "acoustic"],
    primaryCategory: "acoustic",
  },
  {
    id: "point-snap",
    label: "Point + Finger Snap",
    shortLabel: "Point+Snap",
    cue: "Aim hand & snap fingers to fire",
    signalKind: "trigger",
    requiredCategories: ["hands", "acoustic"],
    primaryCategory: "acoustic",
  },
  {
    id: "double-knock",
    label: "Desk Double-Knock",
    shortLabel: "2x Knock",
    cue: "Tap desk twice to trigger",
    signalKind: "trigger",
    requiredCategories: ["acoustic"],
    primaryCategory: "acoustic",
  },
  {
    id: "nod-confirm",
    label: "Head Nod (Yes)",
    shortLabel: "Nod Yes",
    cue: "Nod head down-up to confirm",
    signalKind: "trigger",
    requiredCategories: ["face", "affect"],
    primaryCategory: "affect",
  },
  {
    id: "voice-command",
    label: "Spoken Command",
    shortLabel: "Voice Cmd",
    cue: "Say 'select', 'lock', or 'zoom'",
    signalKind: "trigger",
    requiredCategories: ["acoustic"],
    primaryCategory: "acoustic",
  },
  // Newly unlocked multi-dimensional triggers (4-finger chords, 52-blendshape face muscles, depth glass, YAMNet 521)
  {
    id: "thumb-middle-chord",
    label: "Thumb + Middle Chord",
    shortLabel: "Mid Chord",
    cue: "Tap thumb to middle finger",
    signalKind: "trigger",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "thumb-ring-chord",
    label: "Thumb + Ring Chord",
    shortLabel: "Ring Chord",
    cue: "Tap thumb to ring finger",
    signalKind: "trigger",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "thumb-pinky-chord",
    label: "Thumb + Pinky Chord",
    shortLabel: "Pinky Chord",
    cue: "Tap thumb to pinky finger",
    signalKind: "trigger",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "wink-left",
    label: "Left-Eye Wink",
    shortLabel: "Left Wink",
    cue: "Wink left eye to trigger",
    signalKind: "trigger",
    requiredCategories: ["face"],
    primaryCategory: "face",
    requiredCapabilities: { face: ["blendshapes-52"] },
  },
  {
    id: "wink-right",
    label: "Right-Eye Wink",
    shortLabel: "Right Wink",
    cue: "Wink right eye to trigger",
    signalKind: "trigger",
    requiredCategories: ["face"],
    primaryCategory: "face",
    requiredCapabilities: { face: ["blendshapes-52"] },
  },
  {
    id: "cheek-puff-trigger",
    label: "Cheek Puff (Hands-Free)",
    shortLabel: "Cheek Puff",
    cue: "Puff cheeks to trigger cleanly",
    signalKind: "trigger",
    requiredCategories: ["face"],
    primaryCategory: "face",
    requiredCapabilities: { face: ["blendshapes-52"] },
  },
  {
    id: "jaw-drop-trigger",
    label: "Jaw Drop (Speech-Guarded)",
    shortLabel: "Jaw Drop",
    cue: "Open mouth wide deliberately",
    signalKind: "trigger",
    requiredCategories: ["face"],
    primaryCategory: "face",
    requiredCapabilities: { face: ["blendshapes-52"] },
  },
  {
    id: "depth-glass-poke",
    label: "Depth Glass Wall Poke",
    shortLabel: "Glass Poke",
    cue: "Punch forward through Z-plane",
    signalKind: "trigger",
    requiredCategories: ["hands", "depth"],
    primaryCategory: "depth",
  },
  {
    id: "yamnet-custom-sound",
    label: "Custom YAMNet Sound (521-Class)",
    shortLabel: "YAMNet Sound",
    cue: "Any chosen AudioSet sound (bell, whistle, bark…)",
    signalKind: "trigger",
    requiredCategories: ["acoustic"],
    primaryCategory: "acoustic",
  },
  // Drag / Pan / Grab
  {
    id: "pinch-drag",
    label: "Pinch & Drag (1:1)",
    shortLabel: "Pinch Drag",
    cue: "Pinch and move hand",
    signalKind: "drag",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "fist-drag",
    label: "Closed Fist (1:1)",
    shortLabel: "Fist Drag",
    cue: "Make 4-finger fist and drag",
    signalKind: "drag",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "fist-velocity",
    label: "Fist Joystick",
    shortLabel: "Fist Stick",
    cue: "Hold fist off-center to glide",
    signalKind: "drag",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "pinch-grab",
    label: "Pinch Grab",
    shortLabel: "Pinch Grab",
    cue: "Pinch object to carry or toss",
    signalKind: "drag",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "fist-grab",
    label: "Closed Fist Grab",
    shortLabel: "Fist Grab",
    cue: "Close fist to carry or toss",
    signalKind: "drag",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  // Scale / Zoom
  {
    id: "two-hand-pinch",
    label: "2-Hand Pinch Spread",
    shortLabel: "2H Pinch",
    cue: "Pinch with both hands & spread",
    signalKind: "scale",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "two-hand-palm",
    label: "2-Hand Open Palms",
    shortLabel: "2H Palms",
    cue: "Spread open palms apart",
    signalKind: "scale",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "walk-depth",
    label: "Lean / Step Closer",
    shortLabel: "Step Zoom",
    cue: "Lean or step closer/back",
    signalKind: "scale",
    requiredCategories: ["pose"],
    primaryCategory: "pose",
  },
  {
    id: "wrist-roll-dial",
    label: "Wrist-Roll Rotary Dial",
    shortLabel: "Wrist Dial",
    cue: "Twist wrist clockwise / CCW like a focus knob",
    signalKind: "scale",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  // Dismiss / Close
  {
    id: "open-palm-hold",
    label: "Hold Open Palm",
    shortLabel: "Open Palm",
    cue: "Hold open palm steady to clear",
    signalKind: "dismiss",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "swipe-away",
    label: "Quick Swipe Away",
    shortLabel: "Swipe Away",
    cue: "Flick open hand sideways",
    signalKind: "dismiss",
    requiredCategories: ["hands"],
    primaryCategory: "hands",
  },
  {
    id: "shake-cancel",
    label: "Head Shake (No)",
    shortLabel: "Shake No",
    cue: "Shake head left-right to dismiss",
    signalKind: "dismiss",
    requiredCategories: ["face", "affect"],
    primaryCategory: "affect",
  },
  {
    id: "flow-loom-brake",
    label: "Optical Loom Brake",
    shortLabel: "Loom Brake",
    cue: "Quick lunge/wave toward camera to halt/clear",
    signalKind: "dismiss",
    requiredCategories: ["motion"],
    primaryCategory: "motion",
  },
  // Proximity / Walk Depth
  {
    id: "proxemic-scale",
    label: "Face Distance Scale",
    shortLabel: "Face Scale",
    cue: "Lean forward or back",
    signalKind: "proximity",
    requiredCategories: ["face"],
    primaryCategory: "face",
  },
  {
    id: "body-3d-depth",
    label: "3D Body Depth",
    shortLabel: "Body 3D",
    cue: "Walk closer or farther",
    signalKind: "proximity",
    requiredCategories: ["pose"],
    primaryCategory: "pose",
    requiredCapabilities: { pose: ["pose-3d"] },
  },
  {
    id: "dense-depth",
    label: "Dense Depth Map",
    shortLabel: "Depth Map",
    cue: "Move closer in depth field",
    signalKind: "proximity",
    requiredCategories: ["depth"],
    primaryCategory: "depth",
  },
];

// ---------------------------------------------------------------------------
// 3. Reactive Runtime Plugin Registry (Empty Maps Populated Lazily)
// ---------------------------------------------------------------------------

const registryListeners = new Set<() => void>();
let registryVersion = 0;

const customCategories = new Map<CategoryId, CategoryDefinition>();
const customModels = new Map<string, RouterEngineDescriptor>();
const customPrimitives = new Map<GesturePrimitiveId, GesturePrimitiveSpec>();
const customActions = new Map<ExperienceActionId, ExperienceActionSpec>();
const overlayRenderers = new Map<string, OverlayRendererPlugin>();
const gymScenarios = new Map<string, GymScenarioPlugin<unknown>>();
const categoryScorers = new Map<CategoryId, CategoryMetricScorer>();

function emitRegistryChange(): void {
  registryVersion += 1;
  for (const cb of registryListeners) cb();
}

export function subscribeRegistry(cb: () => void): () => void {
  registryListeners.add(cb);
  return () => registryListeners.delete(cb);
}

export function getRegistryVersion(): number {
  return registryVersion;
}

// --- Categories ---

export function registerCategory(def: CategoryDefinition): void {
  customCategories.set(def.id, { ...def, builtIn: false });
  emitRegistryChange();
}

export function unregisterCategory(id: CategoryId): void {
  if (customCategories.delete(id)) emitRegistryChange();
}

export function getCategories(): CategoryDefinition[] {
  const map = new Map<CategoryId, CategoryDefinition>();
  for (const c of BUILTIN_CATEGORIES) {
    const dims = c.dimensions ?? getCategoryDimensions(c.id);
    const gymIds =
      c.soloGymIds ??
      (dims.length > 0 ? Array.from(new Set([c.soloGymId, ...dims.map((d) => d.gymScenarioId)])) : [c.soloGymId]);
    map.set(c.id, { ...c, dimensions: dims, soloGymIds: gymIds });
  }
  for (const [id, c] of customCategories.entries()) map.set(id, c);
  return Array.from(map.values());
}

export function getCategory(id: CategoryId): CategoryDefinition | undefined {
  const custom = customCategories.get(id);
  if (custom) return custom;
  const builtin = BUILTIN_CATEGORIES.find((c) => c.id === id);
  if (!builtin) return undefined;
  const dims = builtin.dimensions ?? getCategoryDimensions(builtin.id);
  const gymIds =
    builtin.soloGymIds ??
    (dims.length > 0
      ? Array.from(new Set([builtin.soloGymId, ...dims.map((d) => d.gymScenarioId)]))
      : [builtin.soloGymId]);
  return { ...builtin, dimensions: dims, soloGymIds: gymIds };
}

export function getCategoryGymIds(cat: CategoryDefinition | undefined): readonly string[] {
  if (!cat) return ["solo-hands"];
  if (cat.soloGymIds && cat.soloGymIds.length > 0) return cat.soloGymIds;
  const dims = cat.dimensions ?? getCategoryDimensions(cat.id);
  if (dims.length > 0) {
    return Array.from(new Set([cat.soloGymId, ...dims.map((d) => d.gymScenarioId)]));
  }
  return [cat.soloGymId];
}

export function getAllCategoryIds(): CategoryId[] {
  return getCategories().map((c) => c.id);
}

// --- Models ---

export function registerModel(descriptor: RouterEngineDescriptor): void {
  customModels.set(descriptor.id, descriptor);
  // Auto-ensure category exists if an external worker registers a brand-new category!
  if (!getCategory(descriptor.modality)) {
    const niceName = descriptor.modality
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
    customCategories.set(descriptor.modality, {
      id: descriptor.modality,
      name: niceName,
      shortName: niceName,
      group: "custom",
      tagline: descriptor.plainNote || descriptor.notes || "Custom perception category",
      accentClass: "text-emerald-300",
      defaultModelId: descriptor.id,
      soloGymId: `solo-custom:${descriptor.modality}`,
      visualLayers: [],
      recommendedClip: "viewport-navigation",
      builtIn: false,
      hasFrameData: (f) => Boolean(f.customOutputs?.[descriptor.modality]),
    });
  }
  emitRegistryChange();
}

export function getCustomModels(): RouterEngineDescriptor[] {
  return Array.from(customModels.values());
}

export function mergeModelCatalog(
  backendModels: readonly RouterEngineDescriptor[] = [],
  browserRuntimeStatuses: Record<string, { status: RouterEngineDescriptor["status"]; detail: string; avgLatencyMs: number | null }> = {},
): RouterEngineDescriptor[] {
  const byId = new Map<string, RouterEngineDescriptor>();

  for (const b of BROWSER_ENGINE_CATALOG) {
    const rt = browserRuntimeStatuses[b.id];
    byId.set(b.id, {
      ...b,
      status: rt?.status ?? b.status,
      statusDetail: rt?.detail ?? b.statusDetail,
      avgLatencyMs: rt?.avgLatencyMs ?? b.avgLatencyMs ?? null,
    });
  }

  for (const eng of backendModels) {
    byId.set(eng.id, eng);
  }

  for (const custom of customModels.values()) {
    byId.set(custom.id, custom);
  }

  for (const ext of EXTERNAL_ENGINE_CATALOG) {
    if (!byId.has(ext.id)) byId.set(ext.id, ext);
  }

  return Array.from(byId.values());
}

export function getModelsForCategory(
  categoryId: CategoryId,
  catalog: readonly RouterEngineDescriptor[],
  opts?: { includeExternalIngest?: boolean },
): RouterEngineDescriptor[] {
  const out: RouterEngineDescriptor[] = [];
  for (const eng of catalog) {
    if (eng.id === "external:ingest") {
      if (opts?.includeExternalIngest) out.push({ ...eng, modality: categoryId });
      continue;
    }
    if (eng.modality === categoryId) {
      out.push(eng);
    } else if (
      eng.id === "browser:mediapipe-holistic" &&
      (categoryId === "hands" || categoryId === "segmentation")
    ) {
      out.push({ ...eng, modality: categoryId });
    }
  }
  return out;
}

export function getModelById(
  modelId: string | null | undefined,
  catalog?: readonly RouterEngineDescriptor[],
): RouterEngineDescriptor | undefined {
  if (!modelId) return undefined;
  return (
    catalog?.find((e) => e.id === modelId) ??
    customModels.get(modelId) ??
    BROWSER_ENGINE_CATALOG.find((e) => e.id === modelId) ??
    EXTERNAL_ENGINE_CATALOG.find((e) => e.id === modelId)
  );
}

export function getModelDisplayName(
  modelId: string | null | undefined,
  catalog?: readonly RouterEngineDescriptor[],
): string {
  if (!modelId) return "None";
  const found = catalog?.find((e) => e.id === modelId) ?? customModels.get(modelId);
  if (found?.shortLabel) return found.shortLabel;
  if (found?.displayName) return found.displayName;
  if (found?.label) return found.label;
  return modelId.includes(":") ? modelId.split(":")[1] : modelId;
}

export function getModelRuntimeTag(
  modelId: string | null | undefined,
  catalog?: readonly RouterEngineDescriptor[],
): string {
  if (!modelId) return "Off";
  const found = catalog?.find((e) => e.id === modelId) ?? customModels.get(modelId);
  if (found?.runtimeTag) return found.runtimeTag;
  switch (found?.runtime) {
    case "browser-webgpu":
      return "WebGPU";
    case "browser-wasm":
      return "WASM";
    case "browser-cpu":
      return "TS CPU";
    case "apple-vision-ane":
      return "Apple ANE";
    case "coreml-native":
    case "coreml-ep":
      return "CoreML";
    case "mlx":
      return "Apple MLX";
    case "onnx":
      return "Python ORT";
    case "opencv":
      return "OpenCV";
    case "webaudio":
      return "WebAudio";
    case "external":
      return "External";
    default:
      return modelId.startsWith("browser:") ? "Browser" : "Local :8770";
  }
}

// --- Gesture Primitives & Experience Actions ---

export function registerGesturePrimitive(spec: GesturePrimitiveSpec): void {
  customPrimitives.set(spec.id, spec);
  emitRegistryChange();
}

export function getGesturePrimitives(): GesturePrimitiveSpec[] {
  const map = new Map<GesturePrimitiveId, GesturePrimitiveSpec>();
  for (const p of BUILTIN_GESTURE_PRIMITIVES) map.set(p.id, p);
  for (const [id, p] of customPrimitives.entries()) map.set(id, p);
  return Array.from(map.values());
}

export function getGesturePrimitive(id: GesturePrimitiveId): GesturePrimitiveSpec | undefined {
  return customPrimitives.get(id) ?? BUILTIN_GESTURE_PRIMITIVES.find((p) => p.id === id);
}

export function registerExperienceAction(spec: ExperienceActionSpec): void {
  customActions.set(spec.id, { ...spec, builtIn: false });
  emitRegistryChange();
}

export function getExperienceActions(): ExperienceActionSpec[] {
  const map = new Map<ExperienceActionId, ExperienceActionSpec>();
  for (const a of BUILTIN_EXPERIENCE_ACTIONS) map.set(a.id, a);
  for (const [id, a] of customActions.entries()) map.set(id, a);
  return Array.from(map.values());
}

export function getPrimitivesForAction(actionId: ExperienceActionId): GesturePrimitiveSpec[] {
  const action = getExperienceActions().find((a) => a.id === actionId);
  if (!action) return [];
  // Keep built-in drag actions focused so Pan shows pan gestures and Grab shows grab gestures
  if (actionId === "pan") {
    return getGesturePrimitives().filter(
      (p) => p.id === "pinch-drag" || p.id === "fist-drag" || p.id === "fist-velocity" || (p.signalKind === "drag" && !p.id.endsWith("-grab")),
    );
  }
  if (actionId === "grabThrow") {
    return getGesturePrimitives().filter(
      (p) => p.id === "pinch-grab" || p.id === "fist-grab" || (p.signalKind === "drag" && p.id.endsWith("-grab")),
    );
  }
  return getGesturePrimitives().filter((p) => p.signalKind === action.acceptsSignalKind);
}

// --- Overlays, Gym Scenarios & Category Scorers (Lazily Populated!) ---

export function registerOverlayRenderer(
  plugin: OverlayRendererPlugin,
  opts?: { silent?: boolean },
): void {
  overlayRenderers.set(plugin.id, plugin);
  if (!opts?.silent) emitRegistryChange();
}

export function getOverlayRenderers(): OverlayRendererPlugin[] {
  return Array.from(overlayRenderers.values()).sort((a, b) => a.zOrder - b.zOrder);
}

export function registerGymScenario<TState = unknown>(
  plugin: GymScenarioPlugin<TState>,
  opts?: { silent?: boolean },
): void {
  gymScenarios.set(plugin.id, plugin as unknown as GymScenarioPlugin<unknown>);
  if (!opts?.silent) emitRegistryChange();
}

export function getGymScenarios(kind?: "solo" | "stacked"): GymScenarioPlugin<unknown>[] {
  const all = Array.from(gymScenarios.values());
  return kind ? all.filter((s) => s.kind === kind) : all;
}

export function getGymScenario(id: string): GymScenarioPlugin<unknown> | undefined {
  const direct = gymScenarios.get(id);
  if (direct) return direct;
  // Auto-resolve any dynamic custom category `solo-custom:<catId>` to the generic custom solo stage
  if (id.startsWith("solo-custom:")) {
    return gymScenarios.get("solo-custom");
  }
  return undefined;
}

export function registerCategoryScorer(scorer: CategoryMetricScorer): void {
  categoryScorers.set(scorer.categoryId, scorer);
  emitRegistryChange();
}

export function getCategoryScorer(categoryId: CategoryId): CategoryMetricScorer | undefined {
  return categoryScorers.get(categoryId);
}

// --- Multi-Category Action -> Gesture -> Backing Model Resolution & Clash Analysis ---

export interface ResolvedBackingModel {
  categoryId: CategoryId;
  categoryName: string;
  modelId: string;
  modelName: string;
  runtimeTag: string;
  source: "stack-override" | "category-default" | "session-preview";
  available: boolean;
  missingCapability: string | null;
}

export interface ResolvedActionRow {
  action: ExperienceActionSpec;
  enabled: boolean;
  primitive: GesturePrimitiveSpec | null;
  backingModels: ResolvedBackingModel[];
  conflictWarning: string | null;
  capabilityWarning: string | null;
}

export interface BindingConflictReport {
  actionId: ExperienceActionId;
  message: string;
}

/**
 * Pure gesture-binding conflict detector shared by `resolveActionBindingsTable` and tests.
 * Flags overlapping biomechanical bindings (e.g. Open-Hand Aim + Open-Palm Hold, Instant Pinch + Pinch Drag).
 */
export function detectBindingConflicts(
  actionBindings: Record<string, { enabled: boolean; primitiveId: GesturePrimitiveId }>,
): Record<string, string> {
  const enabledMap = new Map<ExperienceActionId, GesturePrimitiveId>();
  for (const [actionId, b] of Object.entries(actionBindings)) {
    if (b?.enabled) enabledMap.set(actionId, b.primitiveId);
  }
  const conflicts: Record<string, string> = {};

  if (enabledMap.get("select") === "pinch-down" && enabledMap.get("pan") === "pinch-drag") {
    const msg =
      "Instant Pinch conflicts with Pinch Drag — use Pinch Tap (on release), Depth Push, or Fist Drag.";
    conflicts.select = msg;
    conflicts.pan = msg;
  }
  if (enabledMap.get("pan") === "fist-drag" && enabledMap.get("grabThrow") === "fist-grab") {
    const msg =
      "Both Pan and Grab use Closed Fist — hover hit-testing separates them, or pair with Pinch Grab.";
    conflicts.pan = msg;
    conflicts.grabThrow = msg;
  }
  if (enabledMap.get("zoom") === "walk-depth" && enabledMap.has("walkDepth")) {
    const msg = "Both Zoom and Step Depth listen to lean/walk proximity.";
    conflicts.zoom = msg;
    conflicts.walkDepth = msg;
  }
  const aimPrim = enabledMap.get("aim");
  if (
    enabledMap.get("close") === "open-palm-hold" &&
    (aimPrim === "palm-center" || aimPrim === "relaxed-hand")
  ) {
    conflicts.close =
      "Open-Palm Hold shares the open-hand pose with Aim — hold flat & motionless to clear, or switch Close to Swipe Away.";
  }

  return conflicts;
}

export function resolveActionBindingsTable(params: {
  actionBindings: Record<string, { enabled: boolean; primitiveId: GesturePrimitiveId }>;
  resolveModel: (categoryId: CategoryId) => {
    modelId: string;
    source: "stack-override" | "category-default" | "session-preview";
  };
  catalog: readonly RouterEngineDescriptor[];
}): ResolvedActionRow[] {
  const { actionBindings, resolveModel, catalog } = params;
  const actions = getExperienceActions();
  const conflictMap = detectBindingConflicts(actionBindings);

  const getConflict = (actionId: ExperienceActionId): string | null =>
    conflictMap[actionId] ?? null;

  const rows: ResolvedActionRow[] = [];
  for (const action of actions) {
    const binding = actionBindings[action.id];
    if (!binding && !action.builtIn) continue;
    const enabled = Boolean(binding?.enabled);
    const prim = binding ? getGesturePrimitive(binding.primitiveId) ?? null : null;

    const backingModels: ResolvedBackingModel[] = [];
    let capabilityWarning: string | null = null;

    if (prim) {
      // Special case: dwell-hold inherits whatever category is driving aim
      const effectiveCats: readonly CategoryId[] =
        prim.id === "dwell-hold"
          ? getGesturePrimitive(actionBindings.aim?.primitiveId ?? "palm-center")?.requiredCategories ?? ["hands"]
          : prim.requiredCategories;

      for (const catId of effectiveCats) {
        const cat = getCategory(catId);
        const resolved = resolveModel(catId);
        const desc = catalog.find((e) => e.id === resolved.modelId);
        const reqCaps = prim.requiredCapabilities?.[catId] ?? [];
        let missingCap: string | null = null;
        if (reqCaps.length > 0 && desc?.capabilities) {
          for (const cap of reqCaps) {
            if (!desc.capabilities.includes(cap)) {
              missingCap = cap;
              break;
            }
          }
        }
        if (missingCap && !capabilityWarning) {
          capabilityWarning = `${getModelDisplayName(resolved.modelId, catalog)} lacks "${missingCap}" required for ${prim.shortLabel}.`;
        } else if (desc && !desc.available && !capabilityWarning) {
          capabilityWarning = `${getModelDisplayName(resolved.modelId, catalog)} is currently offline or missing weights.`;
        }
        backingModels.push({
          categoryId: catId,
          categoryName: cat?.shortName ?? String(catId),
          modelId: resolved.modelId,
          modelName: getModelDisplayName(resolved.modelId, catalog),
          runtimeTag: getModelRuntimeTag(resolved.modelId, catalog),
          source: resolved.source,
          available: desc ? desc.available : true,
          missingCapability: missingCap,
        });
      }
    }

    rows.push({
      action,
      enabled,
      primitive: prim,
      backingModels,
      conflictWarning: prim ? getConflict(action.id) : null,
      capabilityWarning: enabled ? capabilityWarning : null,
    });
  }

  return rows;
}

export function isBuiltinModality(id: CategoryId): id is (typeof ALL_MODALITIES)[number] {
  return (ALL_MODALITIES as readonly string[]).includes(id);
}

/** Testing helper: clears custom runtime registrations */
export function _resetCustomRegistryForTests(): void {
  customCategories.clear();
  customModels.clear();
  customPrimitives.clear();
  customActions.clear();
  emitRegistryChange();
}
