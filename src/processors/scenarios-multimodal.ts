import {
  decodeUint8Base64,
  sampleDepthGridAt,
  type ActionChannelId,
  type ModalityId,
  type RecordedScenarioId,
  type SpatialFrame,
  type SpatialLineSegment,
  type UxProfileConfig,
  type Vec2,
} from "../protocol";
import { extractFootPoints, extractPoseBoneLengths } from "./kinematics";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export type ValidationScenarioId =
  | "depth-brush"
  | "sun-orb"
  | "ar-tabletop"
  | "point-select"
  | "nav-mastery"
  | "mocap-flow"
  | "clumsy-gauntlet"
  | "multi-person-lock"
  | "matting-cutout"
  | "objects-6dof-ai"
  | "room-geometry-flow"
  | "dark-room-audio";

export type ScenarioGroupId = "interaction" | "perception";

export type StageBackdropMode = "ar-camera" | "canvas-pip";

export interface ScenarioAbcOption {
  slot: "A" | "B" | "C";
  label: string;
  detail: string;
  routerOverrides?: Partial<Record<ModalityId, string>>;
  uxProfileId?: string;
  uxBindingPatch?: Partial<UxProfileConfig["bindings"]>;
  calibrationPatch?: { darkRoomBoost?: boolean };
}

export interface ValidationScenarioMeta {
  id: ValidationScenarioId;
  group: ScenarioGroupId;
  shortTitle: string;
  title: string;
  tagline: string;
  defaultBackdrop: StageBackdropMode;
  requiredModalities: ModalityId[];
  recommendedChannels: ActionChannelId[];
  recommendedRecordedClip: Exclude<RecordedScenarioId, "uploaded" | "captured">;
  abcOptions: readonly [ScenarioAbcOption, ScenarioAbcOption, ScenarioAbcOption];
}

export const VALIDATION_SCENARIOS: readonly ValidationScenarioMeta[] = [
  {
    id: "depth-brush",
    group: "interaction",
    shortTitle: "Depth Brush",
    title: "Depth Brush Studio",
    tagline: "Paint with live depth: closer = thicker glowing stroke, farther = razor-thin line",
    defaultBackdrop: "canvas-pip",
    requiredModalities: ["hands", "depth"],
    recommendedChannels: ["aim", "select"],
    recommendedRecordedClip: "viewport-navigation",
    abcOptions: [
      {
        slot: "A",
        label: "Depth Proxy",
        detail: "<1ms Pure-TS foreground depth",
        routerOverrides: { depth: "browser:depth-proxy" },
        uxBindingPatch: { aim: "relaxed-hand" },
      },
      {
        slot: "B",
        label: "DA-V2 WebGPU",
        detail: "On-device Depth Anything V2 ONNX",
        routerOverrides: { depth: "browser:depth-anything-webgpu" },
        uxBindingPatch: { aim: "relaxed-hand" },
      },
      {
        slot: "C",
        label: "DA3 Neural",
        detail: "Video Depth Anything / DA3-Small via :8770 CoreML EP",
        routerOverrides: { depth: "backend:depth-anything-v2-onnx" },
        uxBindingPatch: { aim: "relaxed-hand" },
      },
    ],
  },
  {
    id: "sun-orb",
    group: "interaction",
    shortTitle: "Sun Orb",
    title: "Luminous Sun Orb (Tracking + Depth Fusion)",
    tagline: "Hold a glowing sun in your real hand — closer = brighter corona, instantly revealing Z-jitter & lag",
    defaultBackdrop: "ar-camera",
    requiredModalities: ["hands", "depth"],
    recommendedChannels: ["aim", "grabThrow"],
    recommendedRecordedClip: "viewport-navigation",
    abcOptions: [
      {
        slot: "A",
        label: "MP + Proxy",
        detail: "MediaPipe WebGPU + Depth Proxy",
        routerOverrides: { hands: "browser:mediapipe-hands", depth: "browser:depth-proxy" },
        uxBindingPatch: { aim: "relaxed-hand" },
      },
      {
        slot: "B",
        label: "ANE + DA3",
        detail: "Apple Vision ANE + DA3-Small CoreML EP",
        routerOverrides: { hands: "backend:apple-vision-hands", depth: "backend:depth-anything-v2-onnx" },
        uxBindingPatch: { aim: "relaxed-hand" },
      },
      {
        slot: "C",
        label: "MP + DA-V2",
        detail: "MediaPipe WebGPU + DA-V2 ONNX",
        routerOverrides: { hands: "browser:mediapipe-hands", depth: "browser:depth-anything-webgpu" },
        uxBindingPatch: { aim: "relaxed-hand" },
      },
    ],
  },
  {
    id: "ar-tabletop",
    group: "interaction",
    shortTitle: "AR Tabletop",
    title: "AR Tabletop Pick-Up, Drop & Throw",
    tagline: "Digital blocks sit on your real ELSED/Hough desk line — pick up 1:1 in hand, soft-drop in bin, or toss into hoop",
    defaultBackdrop: "ar-camera",
    requiredModalities: ["hands", "geometry"],
    recommendedChannels: ["aim", "grabThrow", "close"],
    recommendedRecordedClip: "workspace-objects-tags",
    abcOptions: [
      {
        slot: "A",
        label: "Pinch + Sobel",
        detail: "Relaxed Pinch Grab + Browser Sobel/Hough",
        routerOverrides: { geometry: "browser:sobel-hough" },
        uxBindingPatch: { aim: "relaxed-hand", grabThrow: "pinch-grab" },
      },
      {
        slot: "B",
        label: "Pinch + ELSED",
        detail: "Relaxed Pinch Grab + Sub-pixel ELSED (:8770)",
        routerOverrides: { geometry: "backend:elsed-lines" },
        uxBindingPatch: { aim: "relaxed-hand", grabThrow: "pinch-grab" },
      },
      {
        slot: "C",
        label: "Fist + Lookback",
        detail: "4-Finger Fist Grab + 50ms Lookback Throw",
        routerOverrides: { geometry: "browser:sobel-hough" },
        uxBindingPatch: { aim: "relaxed-hand", grabThrow: "fist-grab" },
      },
    ],
  },
  {
    id: "point-select",
    group: "interaction",
    shortTitle: "Point → Select",
    title: "Open Hand Aim + Depth Push Select (ISO 9241-9)",
    tagline: "Zero-clash aiming & clicking: Open Hand aims, Depth Map push clicks — leaving Pinch-Drag and 2-Hand Pinch Zoom 100% separate",
    defaultBackdrop: "canvas-pip",
    requiredModalities: ["hands", "depth"],
    recommendedChannels: ["aim", "select"],
    recommendedRecordedClip: "jitter-precision",
    abcOptions: [
      {
        slot: "A",
        label: "Open Hand + Depth Push",
        detail: "Open hand glides cursor, push hand forward (Depth Map) to click — zero pinch clash",
        routerOverrides: { hands: "browser:mediapipe-hands", depth: "backend:depth-anything-v2-onnx" },
        uxProfileId: "open-hand-depth",
        uxBindingPatch: { aim: "palm-center", select: "depth-poke" },
      },
      {
        slot: "B",
        label: "Hand + Pinch",
        detail: "Move your hand comfortably to aim, pinch thumb & index to click",
        uxProfileId: "relaxed-hand",
        uxBindingPatch: { aim: "relaxed-hand", select: "pinch-down" },
      },
      {
        slot: "C",
        label: "Head + Dwell",
        detail: "Hands-free: aim by tilting your head, hold steady to click",
        routerOverrides: { face: "browser:mediapipe-face" },
        uxProfileId: "hands-free-gameface",
        uxBindingPatch: { aim: "head-steer", select: "dwell-hold" },
      },
    ],
  },
  {
    id: "nav-mastery",
    group: "interaction",
    shortTitle: "Zoom · Pan · Close",
    title: "Navigation Mastery (Anchored Zoom, 1:1 Pan & Safe Close)",
    tagline: "Single out Zoom, Pan, or Close — or pair them together to eliminate cross-gesture drift & release flashes",
    defaultBackdrop: "canvas-pip",
    requiredModalities: ["hands"],
    recommendedChannels: ["aim", "select", "pan", "zoom", "close"],
    recommendedRecordedClip: "viewport-navigation",
    abcOptions: [
      {
        slot: "A",
        label: "Pinch-Drag + 2H",
        detail: "VisionOS Pinch 1:1 Drag + 2-Hand Pinch Zoom",
        uxBindingPatch: { aim: "relaxed-hand", pan: "pinch-drag", zoom: "two-hand-pinch", select: "pinch-release" },
      },
      {
        slot: "B",
        label: "4-Fist + 2H Pinch",
        detail: "True 4-Finger Fist 1:1 Drag + Zero-Lag Pinch",
        uxBindingPatch: { aim: "relaxed-hand", pan: "fist-drag", zoom: "two-hand-pinch", select: "pinch-down" },
      },
      {
        slot: "C",
        label: "Joystick + Palms",
        detail: "Legacy Fist Velocity Stick + 2-Hand Palms",
        uxBindingPatch: { aim: "relaxed-hand", pan: "fist-velocity", zoom: "two-hand-palm", select: "pinch-down" },
      },
    ],
  },
  {
    id: "mocap-flow",
    group: "interaction",
    shortTitle: "3D Mocap & Flow",
    title: "3D Mocap (Body + Feet + Multi-Person) & Flow Stage",
    tagline: "Full-body skeleton puppet with bone-length stability, foot-skate meter, Walk Corridor & optical flow field",
    defaultBackdrop: "canvas-pip",
    requiredModalities: ["pose", "motion", "face", "subjects"],
    recommendedChannels: ["walkDepth", "aim"],
    recommendedRecordedClip: "full-body-feet-mocap",
    abcOptions: [
      {
        slot: "A",
        label: "Holistic 33-pt",
        detail: "Browser MediaPipe Holistic (with feet)",
        routerOverrides: { pose: "browser:mediapipe-holistic" },
      },
      {
        slot: "B",
        label: "Vision 3D 17m",
        detail: "Apple Vision 3D Body Pose (meters ANE)",
        routerOverrides: { pose: "backend:apple-vision-body3d" },
      },
      {
        slot: "C",
        label: "RTMW3D + Flow",
        detail: "RTMW3D 133-pt Whole-Body + Farneback/LK Flow",
        routerOverrides: { pose: "backend:rtmw3d", motion: "backend:opencv-flow-lk" },
      },
    ],
  },
  {
    id: "clumsy-gauntlet",
    group: "interaction",
    shortTitle: "Clumsy Gauntlet",
    title: "Clumsy-User Anti-Collision Gauntlet (All Channels ON)",
    tagline: "5s Neutral/Fidget/Talk shield + chained real-world sequence producing your Clumsy-Proof Grade & Confusion Matrix",
    defaultBackdrop: "canvas-pip",
    requiredModalities: ["hands", "face", "pose"],
    recommendedChannels: ["aim", "select", "pan", "zoom", "grabThrow", "close", "walkDepth"],
    recommendedRecordedClip: "jitter-precision",
    abcOptions: [
      {
        slot: "A",
        label: "Desk Precision",
        detail: "Zero-Lag Pinch + 4-Finger Fist + 2H Pinch",
        uxProfileId: "relaxed-hand",
      },
      {
        slot: "B",
        label: "VisionOS Gaze",
        detail: "Eye-Gaze + Lap Pinch-Drag + 2H Pinch",
        uxProfileId: "visionos-gaze",
      },
      {
        slot: "C",
        label: "Hands-Free",
        detail: "Head Steer + Brow Select + Walk Depth",
        uxProfileId: "hands-free-gameface",
      },
    ],
  },
  // -------------------------------------------------------------------------
  // 5 Dedicated SOTA Computer Vision Perception Playgrounds (Domains 4–12)
  // -------------------------------------------------------------------------
  {
    id: "multi-person-lock",
    group: "perception",
    shortTitle: "Multi-Person Lock",
    title: "Multi-Person Crowd, Re-ID & Anti-Hijack Operator Lock",
    tagline: "Track multiple people simultaneously, click any person to pin Primary Operator, and prove bystander waves cannot hijack control",
    defaultBackdrop: "ar-camera",
    requiredModalities: ["subjects", "segmentation", "hands", "face", "pose"],
    recommendedChannels: ["aim", "select"],
    recommendedRecordedClip: "multi-person-crossing",
    abcOptions: [
      {
        slot: "A",
        label: "TS IoU Tracker",
        detail: "Zero-download Browser IoU multi-person lock",
        routerOverrides: { subjects: "browser:iou-tracker", segmentation: "browser:mediapipe-holistic" },
      },
      {
        slot: "B",
        label: "BoT-SORT + ANE",
        detail: "BoT-SORT Multi-Object Tracking + 4-Person ANE instances",
        routerOverrides: {
          subjects: "backend:botsort",
          segmentation: "backend:apple-vision-person-instances",
        },
      },
      {
        slot: "C",
        label: "BoT-SORT + Re-ID",
        detail: "Appearance Re-ID + InsightFace identity recovery after crossings",
        routerOverrides: {
          subjects: "backend:botsort-reid",
          face: "backend:insightface-reid",
          segmentation: "backend:apple-vision-person-instances",
        },
      },
    ],
  },
  {
    id: "matting-cutout",
    group: "perception",
    shortTitle: "Body Matting",
    title: "Cinema Body Matting, 4-Person Cutout & Hair Alpha",
    tagline: "Inspect hair-strand alpha cutouts, per-person colored instance masks & background replacement with temporal IoU scoring",
    defaultBackdrop: "ar-camera",
    requiredModalities: ["segmentation", "depth", "subjects"],
    recommendedChannels: [],
    recommendedRecordedClip: "multi-person-crossing",
    abcOptions: [
      {
        slot: "A",
        label: "Holistic Mask",
        detail: "Browser MediaPipe Holistic person mask",
        routerOverrides: { segmentation: "browser:mediapipe-holistic" },
      },
      {
        slot: "B",
        label: "4-Person ANE",
        detail: "macOS 15+ Apple Vision 4-person instance masks",
        routerOverrides: { segmentation: "backend:apple-vision-person-instances" },
      },
      {
        slot: "C",
        label: "RVM Hair Alpha",
        detail: "RobustVideoMatting recurrent temporal hair-strand alpha",
        routerOverrides: { segmentation: "backend:rvm" },
      },
    ],
  },
  {
    id: "objects-6dof-ai",
    group: "perception",
    shortTitle: "Objects · 6DoF · AI",
    title: "Real-Time Object ID, 6DoF Fiducials, HOI & Live OCR / VLM",
    tagline: "Detect open-vocab objects & AprilTag 6DoF metric poses, highlight held/gazed objects, read text via ANE OCR, and ask MLX VLM",
    defaultBackdrop: "ar-camera",
    requiredModalities: ["objects", "semantics", "hands"],
    recommendedChannels: ["aim", "grabThrow"],
    recommendedRecordedClip: "workspace-objects-tags",
    abcOptions: [
      {
        slot: "A",
        label: "AprilTag + OCR",
        detail: "6DoF metric AprilTag/ArUco pose + Apple Vision ANE OCR",
        routerOverrides: {
          objects: "backend:apriltag-aruco",
          semantics: "backend:apple-vision-ocr",
        },
      },
      {
        slot: "B",
        label: "YOLO26 + OCR",
        detail: "Real-time YOLO26 NMS-free object ID + ANE OCR",
        routerOverrides: {
          objects: "backend:yolo26",
          semantics: "backend:apple-vision-ocr",
        },
      },
      {
        slot: "C",
        label: "YOLOE-26 + VLM",
        detail: "Open-Vocabulary promptable object ID + On-Device MLX VLM",
        routerOverrides: {
          objects: "backend:yoloe-26",
          semantics: "backend:mlx-smolvlm2",
        },
      },
    ],
  },
  {
    id: "room-geometry-flow",
    group: "perception",
    shortTitle: "Room 3D & Flow",
    title: "3D Room Wireframes, GeoCalib Horizon & Optical Flow",
    tagline: "Extract sub-pixel walls/desks, live gravity horizon roll/pitch, and dense 16×9 optical flow vectors with point trajectories",
    defaultBackdrop: "ar-camera",
    requiredModalities: ["geometry", "motion", "depth"],
    recommendedChannels: [],
    recommendedRecordedClip: "room-geometry",
    abcOptions: [
      {
        slot: "A",
        label: "Sobel Browser",
        detail: "Zero-download Browser Sobel + Hough lines",
        routerOverrides: { geometry: "browser:sobel-hough" },
      },
      {
        slot: "B",
        label: "Canny + Flow/LK",
        detail: "OpenCV Canny/Hough + Farneback/LK optical flow & point tracks",
        routerOverrides: {
          geometry: "backend:opencv-edges-lines",
          motion: "backend:opencv-flow-lk",
        },
      },
      {
        slot: "C",
        label: "ELSED + ANE Flow",
        detail: "Sub-pixel ELSED + GeoCalib horizon + Apple Vision ANE Optical Flow",
        routerOverrides: {
          geometry: "backend:elsed-lines",
          motion: "backend:apple-vision-flow",
        },
      },
    ],
  },
  {
    id: "dark-room-audio",
    group: "perception",
    shortTitle: "Dark Room & Voice",
    title: "Dark-Room Low-Light Boost & Audio-Visual Voice Lock",
    tagline: "Compare tracking lock in dark projector rooms with CLAHE+γ boost, plus live Microphone VAD + lip-sync active-speaker arbitration",
    defaultBackdrop: "ar-camera",
    requiredModalities: ["preprocess", "audio", "face", "hands", "subjects"],
    recommendedChannels: ["aim", "select"],
    recommendedRecordedClip: "dark-room-lowlight",
    abcOptions: [
      {
        slot: "A",
        label: "Raw Dim Feed",
        detail: "No low-light boost (baseline comparison)",
        routerOverrides: { preprocess: "browser:canvas-clahe-gamma" },
        calibrationPatch: { darkRoomBoost: false },
      },
      {
        slot: "B",
        label: "CLAHE + γ (<2ms)",
        detail: "Inference-only adaptive CLAHE + gamma lift + WebAudio Mic VAD",
        routerOverrides: {
          preprocess: "backend:opencv-clahe-gamma",
          audio: "browser:webaudio-vad",
        },
        calibrationPatch: { darkRoomBoost: true },
      },
      {
        slot: "C",
        label: "Zero-DCE++ + VAD",
        detail: "Neural Zero-DCE++ dark-room enhancement + Active Speaker Lock",
        routerOverrides: {
          preprocess: "backend:zero-dce-plus",
          audio: "browser:webaudio-vad",
        },
        calibrationPatch: { darkRoomBoost: true },
      },
    ],
  },
] as const;

// ---------------------------------------------------------------------------
// 1. Depth Brush Studio State & Stepper
// ---------------------------------------------------------------------------
export interface DepthBrushPoint {
  x: number;
  y: number;
  depth: number; // 0 (far/thin) .. 1 (close/thick)
  widthPx: number;
  hue: string;
}

export interface DepthBrushState {
  strokes: DepthBrushPoint[][];
  activeStroke: DepthBrushPoint[] | null;
  currentDepth: number;
  previewWidthPx: number;
  isPainting: boolean;
  depthSource: "dense-depth" | "hand-scale-fallback";
  depthHistory: number[];
  flickerRms: number;
  minObserved: number;
  maxObserved: number;
}

export function createDepthBrushState(): DepthBrushState {
  return {
    strokes: [],
    activeStroke: null,
    currentDepth: 0.5,
    previewWidthPx: 16.5,
    isPainting: false,
    depthSource: "hand-scale-fallback",
    depthHistory: [],
    flickerRms: 0,
    minObserved: 1,
    maxObserved: 0,
  };
}

export function stepDepthBrush(state: DepthBrushState, frame: SpatialFrame): DepthBrushState {
  const ptr = frame.controls.pointer;
  const hand = frame.hands[0];
  let sampled: number | null = null;
  let source: DepthBrushState["depthSource"] = "hand-scale-fallback";

  // Sample dense depth at the hand's REAL camera-space coordinates (not Comfort-Box remapped cursor!)
  const depthSamplePt = hand ? hand.indexTip ?? hand.palmCenter : ptr;
  if (depthSamplePt && frame.depth) {
    sampled = sampleDepthGridAt(frame.depth, depthSamplePt.x, depthSamplePt.y, 1);
    if (sampled !== null) source = "dense-depth";
  }
  if (sampled === null && hand) {
    sampled = clamp((hand.scaleNorm - 0.07) / 0.24, 0, 1);
    source = "hand-scale-fallback";
  }
  const depthVal = sampled ?? state.currentDepth;
  const widthPx = Number((3.5 + depthVal * 26).toFixed(1));

  const hist = state.depthHistory;
  hist.push(depthVal);
  if (hist.length > 45) hist.shift();
  let flickerRms = state.flickerRms;
  if (hist.length >= 4) {
    let sq = 0;
    let count = 0;
    for (let i = 2; i < hist.length; i++) {
      // Second-difference RMS isolates high-frequency Z-flicker from smooth depth ramps!
      const d2 = hist[i] - 2 * hist[i - 1] + hist[i - 2];
      sq += d2 * d2;
      count++;
    }
    flickerRms = Number((Math.sqrt(sq / Math.max(1, count)) * 100).toFixed(2));
  }

  // Paint while pinching or dragging (Heisenberg freeze is automatically bypassed in continuousStrokeMode)
  const painting = Boolean(
    ptr &&
      (frame.controls.pinchStrength > 0.5 ||
        frame.controls.gesture === "pinch-tap" ||
        frame.controls.gesture === "grab-pan"),
  );

  if (painting && ptr) {
    const hue = depthVal > 0.68 ? "#facc15" : depthVal > 0.38 ? "#34d399" : "#38bdf8";
    const pt: DepthBrushPoint = { x: ptr.x, y: ptr.y, depth: depthVal, widthPx, hue };
    if (!state.activeStroke) {
      state.activeStroke = [pt];
    } else {
      const prev = state.activeStroke[state.activeStroke.length - 1];
      if (Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.004) {
        state.activeStroke.push(pt);
        if (state.activeStroke.length > 240) state.activeStroke.shift();
      }
    }
  } else if (state.activeStroke) {
    if (state.activeStroke.length >= 2) {
      state.strokes.push(state.activeStroke);
      if (state.strokes.length > 18) state.strokes.shift();
    }
    state.activeStroke = null;
  }

  state.currentDepth = depthVal;
  state.previewWidthPx = widthPx;
  state.isPainting = painting;
  state.depthSource = source;
  state.flickerRms = flickerRms;
  state.minObserved = Math.min(state.minObserved, depthVal);
  state.maxObserved = Math.max(state.maxObserved, depthVal);
  return state;
}

// ---------------------------------------------------------------------------
// 2. Luminous Sun Orb (Tracking + Depth Fusion)
// ---------------------------------------------------------------------------
export interface SunOrbState {
  x: number;
  y: number;
  fusedDepth: number; // 0 (far/dim) .. 1 (near/blazing)
  denseDepthSample: number | null;
  handScaleSample: number | null;
  coronaRadiusPx: number;
  brightness: number;
  zHistory: number[];
  zJitterRms: number;
  tracked: boolean;
}

export function createSunOrbState(): SunOrbState {
  return {
    x: 0.5,
    y: 0.5,
    fusedDepth: 0.45,
    denseDepthSample: null,
    handScaleSample: null,
    coronaRadiusPx: 72,
    brightness: 0.55,
    zHistory: [],
    zJitterRms: 0,
    tracked: false,
  };
}

export function stepSunOrb(state: SunOrbState, frame: SpatialFrame): SunOrbState {
  const hand = frame.hands[0];
  const ptr = hand ? hand.palmCenter : frame.controls.pointer;
  if (!ptr) {
    state.tracked = false;
    state.fusedDepth = state.fusedDepth * 0.94 + 0.35 * 0.06;
    state.coronaRadiusPx = 36 + state.fusedDepth * 115;
    state.brightness = 0.25 + state.fusedDepth * 0.75;
    return state;
  }

  state.tracked = true;
  state.x = ptr.x;
  state.y = ptr.y;

  const dense = frame.depth ? sampleDepthGridAt(frame.depth, ptr.x, ptr.y, 2) : null;
  const handScale = hand ? clamp((hand.scaleNorm - 0.07) / 0.24, 0, 1) : null;
  state.denseDepthSample = dense;
  state.handScaleSample = handScale;

  const rawFused =
    dense !== null && handScale !== null
      ? dense * 0.58 + handScale * 0.42
      : dense !== null
        ? dense
        : (handScale ?? 0.5);

  state.fusedDepth = state.fusedDepth * 0.65 + rawFused * 0.35;
  state.coronaRadiusPx = Number((28 + state.fusedDepth * 128).toFixed(1));
  state.brightness = Number((0.2 + state.fusedDepth * 0.8).toFixed(3));

  state.zHistory.push(rawFused);
  if (state.zHistory.length > 45) state.zHistory.shift();
  if (state.zHistory.length >= 4) {
    let sq = 0;
    let n = 0;
    for (let i = 2; i < state.zHistory.length; i++) {
      const d2 = state.zHistory[i] - 2 * state.zHistory[i - 1] + state.zHistory[i - 2];
      sq += d2 * d2;
      n++;
    }
    state.zJitterRms = Number((Math.sqrt(sq / Math.max(1, n)) * 100).toFixed(2));
  }
  return state;
}

// ---------------------------------------------------------------------------
// 3. AR Tabletop Pick-Up, Soft-Drop & Lookback Throw Physics Arena
// ---------------------------------------------------------------------------
export interface TabletopObject {
  id: string;
  label: string;
  shape: "cube" | "orb" | "prism";
  color: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number; // normalized viewport radius
  held: boolean;
  settledInBin: boolean;
  scoredInHoop: boolean;
}

export interface TabletopArenaState {
  tableY: number;
  tableLineDetected: boolean;
  objects: TabletopObject[];
  heldObjectId: string | null;
  hoveredObjectId: string | null;
  softDropBin: { x: number; y: number; w: number; h: number };
  throwHoop: { x: number; y: number; r: number };
  softDropsScored: number;
  throwsScored: number;
  lastThrowSeq: number;
  lastReleaseKind: "none" | "soft-drop" | "throw";
  lastReleaseSpeed: number;
}

export function createTabletopArenaState(tableY = 0.76): TabletopArenaState {
  return {
    tableY,
    tableLineDetected: false,
    objects: [
      {
        id: "cube-drop",
        label: "Drop Cube",
        shape: "cube",
        color: "#34d399",
        x: 0.25,
        y: tableY - 0.045,
        vx: 0,
        vy: 0,
        radius: 0.045,
        held: false,
        settledInBin: false,
        scoredInHoop: false,
      },
      {
        id: "orb-throw",
        label: "Throw Orb",
        shape: "orb",
        color: "#f59e0b",
        x: 0.42,
        y: tableY - 0.042,
        vx: 0,
        vy: 0,
        radius: 0.042,
        held: false,
        settledInBin: false,
        scoredInHoop: false,
      },
      {
        id: "prism-ar",
        label: "AR Prism",
        shape: "prism",
        color: "#38bdf8",
        x: 0.56,
        y: tableY - 0.044,
        vx: 0,
        vy: 0,
        radius: 0.044,
        held: false,
        settledInBin: false,
        scoredInHoop: false,
      },
    ],
    heldObjectId: null,
    hoveredObjectId: null,
    softDropBin: { x: 0.72, y: tableY - 0.09, w: 0.18, h: 0.09 },
    throwHoop: { x: 0.82, y: 0.28, r: 0.075 },
    softDropsScored: 0,
    throwsScored: 0,
    lastThrowSeq: 0,
    lastReleaseKind: "none",
    lastReleaseSpeed: 0,
  };
}

/** Finds dominant horizontal desk/table edge from live ELSED / OpenCV / Sobel-Hough line segments */
export function detectTableEdgeY(lines: readonly SpatialLineSegment[]): number | null {
  let bestY: number | null = null;
  let bestScore = 0;
  for (const seg of lines) {
    const dx = seg.x2 - seg.x1;
    const dy = seg.y2 - seg.y1;
    const len = Math.hypot(dx, dy);
    if (len < 0.16) continue;
    const angle = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI);
    const horizontalErr = Math.min(angle, Math.abs(180 - angle));
    if (horizontalErr > 16) continue;
    const midY = (seg.y1 + seg.y2) * 0.5;
    if (midY < 0.52 || midY > 0.9) continue;
    const score = len * Math.max(0.2, seg.strength) * (1 - horizontalErr / 20);
    if (score > bestScore) {
      bestScore = score;
      bestY = midY;
    }
  }
  return bestY;
}

export function stepTabletopArena(
  state: TabletopArenaState,
  frame: SpatialFrame,
  dtSec: number,
  lockTableLine = false,
): TabletopArenaState {
  const safeDt = clamp(dtSec, 0.004, 0.06);

  // 1. Snap tabletop plane smoothly to detected horizontal ELSED/Hough line
  if (!lockTableLine && frame.lines.length > 0) {
    const detected = detectTableEdgeY(frame.lines);
    if (detected !== null) {
      state.tableY = state.tableY * 0.88 + detected * 0.12;
      state.tableLineDetected = true;
      state.softDropBin.y = state.tableY - state.softDropBin.h;
    }
  }

  // 2. Hit-test using actual 1:1 fingertip pinch midpoint when a hand is in view
  //    (so your real pinching fingers grab the exact AR block on screen — never hijacked by eye-gaze!)
  const primaryHand = frame.hands[0] ?? null;
  const thumbTip = primaryHand?.landmarks[4] ?? null;
  const indexTip = primaryHand?.landmarks[8] ?? null;
  const handPinchPt =
    thumbTip && indexTip
      ? { x: (thumbTip.x + indexTip.x) * 0.5, y: (thumbTip.y + indexTip.y) * 0.5 }
      : primaryHand?.indexTip ?? primaryHand?.palmCenter ?? null;
  const ptr = handPinchPt ?? frame.controls.pointer ?? null;
  let hovered: TabletopObject | null = null;
  if (ptr) {
    let bestD = Infinity;
    for (const obj of state.objects) {
      const d = Math.hypot(obj.x - ptr.x, obj.y - ptr.y);
      if (d <= obj.radius + 0.065 && d < bestD) {
        bestD = d;
        hovered = obj;
      }
    }
  }
  state.hoveredObjectId = hovered?.id ?? null;

  // 3. Handle Grab & 50ms Lookback Release / Throw!
  const directFingertipPinch = Boolean(
    primaryHand &&
      frame.controls.pinchStrength >= 0.52 &&
      (hovered !== null || state.heldObjectId !== null),
  );
  const grabbing = Boolean(frame.controls.grabActive) || directFingertipPinch;
  if (grabbing && ptr) {
    if (!state.heldObjectId && hovered) {
      state.heldObjectId = hovered.id;
      hovered.held = true;
      hovered.settledInBin = false;
      hovered.scoredInHoop = false;
    }
    if (state.heldObjectId) {
      const obj = state.objects.find((o) => o.id === state.heldObjectId);
      if (obj) {
        obj.held = true;
        obj.x = clamp(ptr.x, 0.04, 0.96);
        obj.y = clamp(ptr.y, 0.06, state.tableY - obj.radius);
        obj.vx = 0;
        obj.vy = 0;
      }
    }
  } else if (state.heldObjectId) {
    const obj = state.objects.find((o) => o.id === state.heldObjectId);
    const te = frame.controls.throwEvent;
    if (obj) {
      obj.held = false;
      if (te && te.seq > state.lastThrowSeq) {
        state.lastThrowSeq = te.seq;
        state.lastReleaseSpeed = te.speed;
        state.lastReleaseKind = te.isThrow ? "throw" : "soft-drop";
        if (te.isThrow) {
          obj.vx = te.velocity.x * 0.85;
          obj.vy = te.velocity.y * 0.85;
        } else {
          // Gentle soft drop: zero horizontal fling!
          obj.vx = 0;
          obj.vy = 0.04;
        }
      }
    }
    state.heldObjectId = null;
  }

  // 4. Step 2D rigid-body physics (gravity, wall bounce, table landing, bin & hoop scoring)
  const gravity = 1.65; // viewport units / s^2
  for (const obj of state.objects) {
    if (obj.held) continue;
    obj.vy += gravity * safeDt;
    obj.x += obj.vx * safeDt;
    obj.y += obj.vy * safeDt;

    // Wall bounces
    if (obj.x < obj.radius) {
      obj.x = obj.radius;
      obj.vx = Math.abs(obj.vx) * 0.62;
    } else if (obj.x > 1 - obj.radius) {
      obj.x = 1 - obj.radius;
      obj.vx = -Math.abs(obj.vx) * 0.62;
    }
    if (obj.y < obj.radius) {
      obj.y = obj.radius;
      obj.vy = Math.abs(obj.vy) * 0.5;
    }

    // Table floor collision
    const floorY = state.tableY - obj.radius;
    if (obj.y >= floorY) {
      obj.y = floorY;
      if (Math.abs(obj.vy) > 0.18) {
        obj.vy = -obj.vy * 0.34;
      } else {
        obj.vy = 0;
      }
      obj.vx *= 0.82;
      if (Math.abs(obj.vx) < 0.015) obj.vx = 0;
    }

    // Check Soft-Drop Bin completion (calmly settled inside bin!)
    const bin = state.softDropBin;
    const insideBin =
      obj.x >= bin.x &&
      obj.x <= bin.x + bin.w &&
      obj.y + obj.radius >= bin.y &&
      obj.y <= state.tableY + 0.02 &&
      Math.hypot(obj.vx, obj.vy) < 0.14;
    if (insideBin && !obj.settledInBin) {
      obj.settledInBin = true;
      state.softDropsScored += 1;
    }

    // Check AR Throw Hoop swish!
    const hoop = state.throwHoop;
    const dHoop = Math.hypot(obj.x - hoop.x, obj.y - hoop.y);
    if (dHoop <= hoop.r && !obj.scoredInHoop && Math.hypot(obj.vx, obj.vy) > 0.18) {
      obj.scoredInHoop = true;
      state.throwsScored += 1;
    }
  }

  return state;
}

// ---------------------------------------------------------------------------
// 4. ISO 9241-9 Fitts' Law Ring (Point -> Separate Select Showdown)
// ---------------------------------------------------------------------------
export interface FittsRingTarget {
  index: number;
  x: number;
  y: number;
  radius: number;
}

export interface FittsRingState {
  targets: FittsRingTarget[];
  activeOrderIdx: number;
  hoverSinceMs: number | null;
  hoverLocked: boolean;
  hits: number;
  misses: number;
  prematureSelects: number;
  lastTapSeq: number;
  trialStartMs: number;
  heisenbergSlipsPx: number[];
  movementTimesSec: number[];
  throughputBitsPerSec: number;
  lastHitOffsetPx: number | null;
}

// Standard ISO 9241-9 alternating across-circle target traversal order for 8 targets
const ISO_RING_ORDER = [0, 4, 1, 5, 2, 6, 3, 7] as const;

export function createFittsRingState(): FittsRingState {
  const targets: FittsRingTarget[] = [];
  const ringR = 0.28;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 - Math.PI * 0.5;
    targets.push({
      index: i,
      x: 0.5 + Math.cos(a) * ringR * 0.78, // aspect-compensated visual circle
      y: 0.5 + Math.sin(a) * ringR,
      radius: 0.048,
    });
  }
  return {
    targets,
    activeOrderIdx: 0,
    hoverSinceMs: null,
    hoverLocked: false,
    hits: 0,
    misses: 0,
    prematureSelects: 0,
    lastTapSeq: 0,
    trialStartMs: 0,
    heisenbergSlipsPx: [],
    movementTimesSec: [],
    throughputBitsPerSec: 0,
    lastHitOffsetPx: null,
  };
}

export function stepFittsRing(state: FittsRingState, frame: SpatialFrame): FittsRingState {
  const now = frame.timestampMs || 0;
  if (state.trialStartMs === 0 && now > 0) state.trialStartMs = now;

  const targetIdx = ISO_RING_ORDER[state.activeOrderIdx % ISO_RING_ORDER.length];
  const target = state.targets[targetIdx];
  const ptr = frame.controls.pointer;

  const dist = ptr ? Math.hypot(ptr.x - target.x, ptr.y - target.y) : Infinity;
  const inside = dist <= target.radius * 1.38;

  if (inside) {
    if (state.hoverSinceMs === null) state.hoverSinceMs = now;
    if (now - state.hoverSinceMs >= 220) state.hoverLocked = true;
  } else {
    state.hoverSinceMs = null;
    state.hoverLocked = false;
  }

  if (frame.controls.primaryTapSeq > state.lastTapSeq) {
    state.lastTapSeq = frame.controls.primaryTapSeq;
    const slip = frame.controls.diagnostics?.lastPinchDriftPx;
    if (typeof slip === "number" && Number.isFinite(slip)) {
      state.heisenbergSlipsPx.push(slip);
      if (state.heisenbergSlipsPx.length > 24) state.heisenbergSlipsPx.shift();
    }
    state.lastHitOffsetPx = Number((dist * 1000).toFixed(1));

    if (inside) {
      state.hits += 1;
      const mt = clamp((now - state.trialStartMs) / 1000, 0.15, 10);
      state.movementTimesSec.push(mt);
      if (state.movementTimesSec.length > 16) state.movementTimesSec.shift();
      // ISO 9241-9 Index of Difficulty: log2(D / W + 1) with D = 0.56, W = 0.096 -> ID ~ 2.77 bits
      const idBits = Math.log2(0.56 / (target.radius * 2) + 1);
      const meanMt =
        state.movementTimesSec.reduce((a, b) => a + b, 0) / state.movementTimesSec.length;
      state.throughputBitsPerSec = Number((idBits / Math.max(0.15, meanMt)).toFixed(2));
      state.activeOrderIdx = (state.activeOrderIdx + 1) % ISO_RING_ORDER.length;
      state.hoverSinceMs = null;
      state.hoverLocked = false;
      state.trialStartMs = now;
    } else {
      state.misses += 1;
    }
  }

  return state;
}

// ---------------------------------------------------------------------------
// 5. Navigation Mastery (Anchored Zoom + 1:1 Pan + Safe Close Cards)
// ---------------------------------------------------------------------------
export interface NavMasteryState {
  panX: number;
  panY: number;
  zoom: number;
  visitedBeacons: string[];
  zoomInReached: boolean;
  zoomOutReached: boolean;
  openCards: Array<{ id: string; title: string; closed: boolean }>;
  lastDismissSeq: number;
}

export const NAV_BEACONS = [
  { id: "north", label: "North Beacon", x: 0.0, y: -0.42, color: "#38bdf8" },
  { id: "east", label: "East Target (Zoom In)", x: 0.44, y: 0.0, color: "#facc15" },
  { id: "south", label: "South Beacon", x: 0.0, y: 0.42, color: "#34d399" },
  { id: "west", label: "West Beacon", x: -0.44, y: 0.0, color: "#c084fc" },
] as const;

export function createNavMasteryState(): NavMasteryState {
  return {
    panX: 0,
    panY: 0,
    zoom: 1.0,
    visitedBeacons: [],
    zoomInReached: false,
    zoomOutReached: false,
    openCards: [
      { id: "card-1", title: "Overlay Card #1", closed: false },
      { id: "card-2", title: "Overlay Card #2", closed: false },
      { id: "card-3", title: "Overlay Card #3", closed: false },
    ],
    lastDismissSeq: 0,
  };
}

export function stepNavMastery(
  state: NavMasteryState,
  frame: SpatialFrame,
  dtSec: number,
): NavMasteryState {
  const c = frame.controls;
  const safeDt = clamp(dtSec, 0.004, 0.06);

  if (c.panDelta && (Math.abs(c.panDelta.x) > 1e-4 || Math.abs(c.panDelta.y) > 1e-4)) {
    state.panX = clamp(state.panX + c.panDelta.x / Math.max(0.5, state.zoom), -0.75, 0.75);
    state.panY = clamp(state.panY + c.panDelta.y / Math.max(0.5, state.zoom), -0.75, 0.75);
  } else if (Math.abs(c.panVelocity.x) > 0.015 || Math.abs(c.panVelocity.y) > 0.015) {
    state.panX = clamp(state.panX - c.panVelocity.x * safeDt * 0.55, -0.75, 0.75);
    state.panY = clamp(state.panY - c.panVelocity.y * safeDt * 0.55, -0.75, 0.75);
  }

  const directLogZoom =
    typeof c.scaleDeltaLog === "number" && Number.isFinite(c.scaleDeltaLog) && Math.abs(c.scaleDeltaLog) > 1e-4
      ? c.scaleDeltaLog
      : null;
  if (directLogZoom !== null || Math.abs(c.scaleVelocity) > 0.015) {
    const oldZoom = state.zoom;
    const stepLog = directLogZoom !== null ? directLogZoom : c.scaleVelocity * safeDt * 1.45;
    const nextZoom = clamp(oldZoom * Math.exp(stepLog), 0.25, 150);
    // Anchored zoom: keep the world coordinate under `c.pointer` stationary!
    if (c.pointer) {
      const px = c.pointer.x - 0.5;
      const py = c.pointer.y - 0.5;
      const factor = 1 / nextZoom - 1 / oldZoom;
      state.panX = clamp(state.panX + px * factor, -0.75, 0.75);
      state.panY = clamp(state.panY + py * factor, -0.75, 0.75);
    }
    state.zoom = nextZoom;
  }

  if (state.zoom >= 2.2) state.zoomInReached = true;
  if (state.zoom <= 0.75) state.zoomOutReached = true;

  for (const b of NAV_BEACONS) {
    const screenDx = (b.x + state.panX) * state.zoom;
    const screenDy = (b.y + state.panY) * state.zoom;
    if (Math.hypot(screenDx, screenDy) < 0.14 && !state.visitedBeacons.includes(b.id)) {
      state.visitedBeacons.push(b.id);
    }
  }

  if (c.dismissSeq > state.lastDismissSeq) {
    state.lastDismissSeq = c.dismissSeq;
    const firstOpen = state.openCards.find((card) => !card.closed);
    if (firstOpen) firstOpen.closed = true;
  }

  return state;
}

// ---------------------------------------------------------------------------
// 6. 3D Mocap, Walk Corridor & Motion-Flow Reactive Particles
// ---------------------------------------------------------------------------
export interface FlowParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  hue: string;
}

export interface MocapFlowState {
  corridorDepth: number; // 0..10 meters virtual travel
  walkedForwardGate: boolean;
  steppedBackGate: boolean;
  particles: FlowParticle[];
  boneLengthVariancePct: number;
  footSkatePx: number;
  multiPersonCount: number;
  hasFeet: boolean;
  prevBoneLengths: Record<string, number>;
  prevFootPts: Vec2[];
}

export function createMocapFlowState(): MocapFlowState {
  const palette = ["#34d399", "#38bdf8", "#a78bfa", "#facc15"];
  const particles: FlowParticle[] = Array.from({ length: 48 }, (_, i) => ({
    x: ((i * 37) % 100) / 100,
    y: ((i * 53 + 17) % 100) / 100,
    vx: 0,
    vy: 0,
    hue: palette[i % palette.length],
  }));
  return {
    corridorDepth: 3.0,
    walkedForwardGate: false,
    steppedBackGate: false,
    particles,
    boneLengthVariancePct: 0,
    footSkatePx: 0,
    multiPersonCount: 0,
    hasFeet: false,
    prevBoneLengths: {},
    prevFootPts: [],
  };
}

export function stepMocapFlow(
  state: MocapFlowState,
  frame: SpatialFrame,
  dtSec: number,
): MocapFlowState {
  const safeDt = clamp(dtSec, 0.004, 0.06);
  const wn = frame.controls.walkDepthNorm ?? 0;
  if (Math.abs(wn) > 0.04) {
    state.corridorDepth = clamp(state.corridorDepth + wn * safeDt * 2.2, 0.4, 8.0);
  }
  if (state.corridorDepth >= 4.4) state.walkedForwardGate = true;
  if (state.corridorDepth <= 1.8) state.steppedBackGate = true;

  // Live Mocap Quality Metrics (Bone-Length Variance, Foot-Skate & Multi-Person Count)
  const poses = frame.poses && frame.poses.length > 0 ? frame.poses : frame.pose ? [frame.pose] : [];
  state.multiPersonCount = Math.max(poses.length, frame.subjects?.length ?? 0);
  const primaryPose = frame.pose ?? poses[0] ?? null;
  if (primaryPose) {
    const bones = extractPoseBoneLengths(primaryPose);
    let relDiffSum = 0;
    let relCount = 0;
    for (const [k, len] of Object.entries(bones)) {
      const prevLen = state.prevBoneLengths[k];
      if (prevLen !== undefined && prevLen > 1e-4) {
        relDiffSum += Math.abs(len - prevLen) / prevLen;
        relCount++;
      }
      state.prevBoneLengths[k] = len;
    }
    if (relCount > 0) {
      const pct = (relDiffSum / relCount) * 100;
      state.boneLengthVariancePct = Number((state.boneLengthVariancePct * 0.8 + pct * 0.2).toFixed(2));
    }

    const footPts = extractFootPoints(primaryPose);
    state.hasFeet = footPts.length >= 2;
    if (footPts.length > 0 && state.prevFootPts.length === footPts.length) {
      let skate = 0;
      for (let i = 0; i < footPts.length; i++) {
        skate += Math.hypot(footPts[i].x - state.prevFootPts[i].x, footPts[i].y - state.prevFootPts[i].y) * 720;
      }
      const meanPx = skate / footPts.length;
      state.footSkatePx = Number((state.footSkatePx * 0.78 + meanPx * 0.22).toFixed(1));
    }
    state.prevFootPts = footPts;
  }

  const flow = frame.motionFlow;
  const hand = frame.hands[0];

  for (const p of state.particles) {
    if (flow) {
      p.vx = p.vx * 0.85 + flow.meanVx * 0.25;
      p.vy = p.vy * 0.85 + flow.meanVy * 0.25;
    }
    if (hand) {
      const dx = p.x - hand.palmCenter.x;
      const dy = p.y - hand.palmCenter.y;
      const d = Math.hypot(dx, dy);
      if (d < 0.16 && d > 0.005) {
        const push = (0.16 - d) * 1.4;
        p.vx += (dx / d) * push * safeDt * 18;
        p.vy += (dy / d) * push * safeDt * 18;
      }
    }
    p.x = (p.x + p.vx * safeDt + 1) % 1;
    p.y = (p.y + p.vy * safeDt + 1) % 1;
    p.vx *= 0.94;
    p.vy *= 0.94;
  }

  return state;
}

// ---------------------------------------------------------------------------
// 7. Multi-Person Crowd, Re-ID & Anti-Hijack Operator Lock State & Stepper
// ---------------------------------------------------------------------------
export interface MultiPersonLockState {
  subjectsCount: number;
  peakSubjectsCount: number;
  primaryTrackId: string | null;
  lastPrimaryTrackId: string | null;
  idSwitches: number;
  bystanderWavesBlocked: number;
  framesSeen: number;
  lockedFrames: number;
  lockStabilityPct: number;
  activeSpeakerTrackId: string | null;
}

export function createMultiPersonLockState(): MultiPersonLockState {
  return {
    subjectsCount: 0,
    peakSubjectsCount: 0,
    primaryTrackId: null,
    lastPrimaryTrackId: null,
    idSwitches: 0,
    bystanderWavesBlocked: 0,
    framesSeen: 0,
    lockedFrames: 0,
    lockStabilityPct: 100,
    activeSpeakerTrackId: null,
  };
}

export function stepMultiPersonLock(
  state: MultiPersonLockState,
  frame: SpatialFrame,
): MultiPersonLockState {
  const subs = frame.subjects ?? [];
  state.subjectsCount = subs.length;
  state.peakSubjectsCount = Math.max(state.peakSubjectsCount, subs.length);
  const primary = frame.primarySubjectId ?? subs.find((s) => s.isPrimaryOperator)?.trackId ?? null;
  state.primaryTrackId = primary;
  state.framesSeen += 1;

  if (primary) {
    state.lockedFrames += 1;
    if (state.lastPrimaryTrackId && state.lastPrimaryTrackId !== primary && subs.length > 1) {
      state.idSwitches += 1;
    }
    state.lastPrimaryTrackId = primary;
  }

  // Count frames where a bystander has visible hands/activity while operator stayed locked
  if (primary && subs.length > 1) {
    const bystanderActive = subs.some(
      (s) => !s.isPrimaryOperator && (s.hands.length > 0 || s.controls.active),
    );
    if (bystanderActive) state.bystanderWavesBlocked += 1;
  }

  state.lockStabilityPct =
    state.framesSeen > 0
      ? Number(
          clamp(
            (state.lockedFrames / state.framesSeen) * 100 - state.idSwitches * 8,
            0,
            100,
          ).toFixed(1),
        )
      : 100;
  state.activeSpeakerTrackId =
    frame.audio?.activeSpeakerTrackId ?? subs.find((s) => s.speaking?.active)?.trackId ?? null;
  return state;
}

// ---------------------------------------------------------------------------
// 8. Cinema Body Matting & 4-Person Cutout State & Stepper
// ---------------------------------------------------------------------------
export type MattingBackdropMode = "live-tint" | "checker" | "studio-blue" | "neon-grid";

export interface MattingCutoutState {
  backdropMode: MattingBackdropMode;
  maskTemporalIou: number;
  alphaEdgeSharpness: number;
  instanceCount: number;
  coveragePct: number;
  isAlphaMatte: boolean;
  engineLabel: string;
  prevMaskGrid: Uint8Array | null;
}

export function createMattingCutoutState(): MattingCutoutState {
  return {
    backdropMode: "checker",
    maskTemporalIou: 0,
    alphaEdgeSharpness: 0,
    instanceCount: 0,
    coveragePct: 0,
    isAlphaMatte: false,
    engineLabel: "Standby",
    prevMaskGrid: null,
  };
}

export function stepMattingCutout(
  state: MattingCutoutState,
  frame: SpatialFrame,
): MattingCutoutState {
  const seg = frame.segmentation;
  const inst = frame.instanceMasks;
  state.instanceCount = inst?.instances.length ?? seg?.instanceCount ?? 0;
  state.isAlphaMatte = Boolean(seg?.isAlphaMatte || inst?.alphaBase64);
  state.engineLabel =
    frame.activeEngines.segmentation ?? inst?.engineId ?? seg?.engineId ?? "Standby";

  const b64 = seg?.gridBase64 ?? inst?.alphaBase64 ?? inst?.idMapBase64;
  const w = seg?.width ?? inst?.width ?? 0;
  const h = seg?.height ?? inst?.height ?? 0;
  if (b64 && w > 2 && h > 2) {
    const bytes = decodeUint8Base64(b64);
    if (bytes.length >= w * h) {
      let fgCount = 0;
      let softEdgeCount = 0;
      let edgeGradSum = 0;
      let edgeCount = 0;
      for (let i = 0; i < w * h; i++) {
        const v = bytes[i];
        if (v > 32) fgCount++;
        if (v > 16 && v < 240) softEdgeCount++;
        if (i % w < w - 1) {
          const g = Math.abs(v - bytes[i + 1]);
          if (g > 18) {
            edgeGradSum += g;
            edgeCount++;
          }
        }
      }
      state.coveragePct = Number(((fgCount / (w * h)) * 100).toFixed(1));
      const sharpness =
        edgeCount > 0 ? clamp(edgeGradSum / edgeCount / 2.55, 0, 100) : softEdgeCount > 0 ? 60 : 0;
      state.alphaEdgeSharpness = Number(
        (state.alphaEdgeSharpness * 0.7 + sharpness * 0.3).toFixed(1),
      );

      if (state.prevMaskGrid && state.prevMaskGrid.length === w * h) {
        let inter = 0;
        let union = 0;
        for (let i = 0; i < w * h; i++) {
          const a = state.prevMaskGrid[i] > 64;
          const b = bytes[i] > 64;
          if (a && b) inter++;
          if (a || b) union++;
        }
        if (union > 0) {
          const iou = (inter / union) * 100;
          state.maskTemporalIou = Number((state.maskTemporalIou * 0.72 + iou * 0.28).toFixed(1));
        }
      }
      state.prevMaskGrid = bytes;
    }
  } else if (seg) {
    state.coveragePct = Number((seg.coverage * 100).toFixed(1));
  }
  return state;
}

// ---------------------------------------------------------------------------
// 9. Real-Time Object ID, 6DoF Fiducials, HOI & Live OCR/VLM State & Stepper
// ---------------------------------------------------------------------------
export interface Objects6DoFAiState {
  objectsCount: number;
  uniqueLabels: string[];
  heldObjectsCount: number;
  gazedObjectsCount: number;
  fiducialsCount: number;
  nearestTagMeters: number | null;
  ocrLineCount: number;
  latestOcrSample: string | null;
  latestVlmCaption: string | null;
}

export function createObjects6DoFAiState(): Objects6DoFAiState {
  return {
    objectsCount: 0,
    uniqueLabels: [],
    heldObjectsCount: 0,
    gazedObjectsCount: 0,
    fiducialsCount: 0,
    nearestTagMeters: null,
    ocrLineCount: 0,
    latestOcrSample: null,
    latestVlmCaption: null,
  };
}

export function stepObjects6DoFAi(
  state: Objects6DoFAiState,
  frame: SpatialFrame,
): Objects6DoFAiState {
  const objs = frame.objects ?? [];
  state.objectsCount = objs.length;
  const labelSet = new Set(state.uniqueLabels);
  let held = 0;
  let gazed = 0;
  let nearestM: number | null = null;

  for (const o of objs) {
    if (o.label) labelSet.add(o.label);
    if (o.heldBySubjectId) held++;
    if (o.gazedBySubjectIds && o.gazedBySubjectIds.length > 0) gazed++;
    if (o.pose6DoF && Number.isFinite(o.pose6DoF.positionM.z)) {
      const dist = Math.hypot(
        o.pose6DoF.positionM.x,
        o.pose6DoF.positionM.y,
        o.pose6DoF.positionM.z,
      );
      if (nearestM === null || dist < nearestM) nearestM = dist;
    }
  }
  const fids = frame.semantics?.fiducials ?? [];
  state.fiducialsCount = fids.length;
  for (const f of fids) {
    if (f.pose6DoF && Number.isFinite(f.pose6DoF.positionM.z)) {
      const dist = Math.hypot(
        f.pose6DoF.positionM.x,
        f.pose6DoF.positionM.y,
        f.pose6DoF.positionM.z,
      );
      if (nearestM === null || dist < nearestM) nearestM = dist;
    }
  }

  state.uniqueLabels = Array.from(labelSet).slice(-12);
  state.heldObjectsCount = held;
  state.gazedObjectsCount = gazed;
  state.nearestTagMeters = nearestM !== null ? Number(nearestM.toFixed(2)) : null;

  const ocr = frame.semantics?.ocrBlocks ?? [];
  state.ocrLineCount = ocr.length;
  if (ocr.length > 0) {
    state.latestOcrSample = ocr
      .slice(0, 3)
      .map((b) => b.text)
      .join(" · ");
  }
  if (frame.semantics?.vlmAnswer || frame.semantics?.caption) {
    state.latestVlmCaption = frame.semantics.vlmAnswer ?? frame.semantics.caption ?? null;
  }
  return state;
}

// ---------------------------------------------------------------------------
// 10. 3D Room Wireframes, GeoCalib Horizon & Optical Flow State & Stepper
// ---------------------------------------------------------------------------
export interface RoomGeometryFlowState {
  linesCount: number;
  dominantHorizonY: number;
  rollDeg: number;
  pitchDeg: number;
  fovDeg: number | null;
  lineStabilityPct: number;
  flowMagnitude: number;
  trackedPointsCount: number;
  prevLineCount: number;
}

export function createRoomGeometryFlowState(): RoomGeometryFlowState {
  return {
    linesCount: 0,
    dominantHorizonY: 0.5,
    rollDeg: 0,
    pitchDeg: 0,
    fovDeg: null,
    lineStabilityPct: 0,
    flowMagnitude: 0,
    trackedPointsCount: 0,
    prevLineCount: 0,
  };
}

export function stepRoomGeometryFlow(
  state: RoomGeometryFlowState,
  frame: SpatialFrame,
): RoomGeometryFlowState {
  const lines = frame.lines ?? [];
  state.linesCount = lines.length;
  const cal = frame.calibration3d;
  if (cal) {
    state.rollDeg = Number(cal.rollDeg.toFixed(1));
    state.pitchDeg = Number(cal.pitchDeg.toFixed(1));
    state.dominantHorizonY = clamp(cal.horizonYNorm, 0.1, 0.9);
    state.fovDeg =
      cal.fyNorm > 0.05
        ? Number(((2 * Math.atan(0.5 / cal.fyNorm) * 180) / Math.PI).toFixed(1))
        : null;
  } else if (lines.length > 0) {
    const deskY = detectTableEdgeY(lines);
    if (deskY !== null) state.dominantHorizonY = deskY;
    // Estimate roll from strongest horizontal line angle
    let bestAngle = 0;
    let bestLen = 0;
    for (const l of lines) {
      const len = Math.hypot(l.x2 - l.x1, l.y2 - l.y1);
      if (Math.abs(l.angleDeg) < 25 && len > bestLen) {
        bestLen = len;
        bestAngle = l.angleDeg;
      }
    }
    state.rollDeg = Number((state.rollDeg * 0.8 + bestAngle * 0.2).toFixed(1));
  }

  if (lines.length > 0 && state.prevLineCount > 0) {
    const ratio =
      Math.min(lines.length, state.prevLineCount) / Math.max(lines.length, state.prevLineCount);
    state.lineStabilityPct = Number((state.lineStabilityPct * 0.78 + ratio * 100 * 0.22).toFixed(1));
  } else if (lines.length > 0) {
    state.lineStabilityPct = 80;
  }
  state.prevLineCount = lines.length;

  const flow = frame.motionFlow;
  state.flowMagnitude = flow
    ? Number(Math.hypot(flow.meanVx, flow.meanVy).toFixed(3))
    : Number((state.flowMagnitude * 0.85).toFixed(3));
  state.trackedPointsCount = frame.trackedPoints?.length ?? 0;
  return state;
}

// ---------------------------------------------------------------------------
// 11. Dark-Room Low-Light Boost & Audio-Visual Voice Lock State & Stepper
// ---------------------------------------------------------------------------
export interface DarkRoomAudioState {
  meanLuma: number;
  boostApplied: boolean;
  preprocessMode: string;
  addedLatencyMs: number;
  framesTotal: number;
  framesWithLock: number;
  detectionLockPct: number;
  rmsDb: number;
  vadActive: boolean;
  activeSpeakerTrackId: string | null;
  rmsHistory: number[];
}

export function createDarkRoomAudioState(): DarkRoomAudioState {
  return {
    meanLuma: 120,
    boostApplied: false,
    preprocessMode: "passthrough",
    addedLatencyMs: 0,
    framesTotal: 0,
    framesWithLock: 0,
    detectionLockPct: 0,
    rmsDb: -90,
    vadActive: false,
    activeSpeakerTrackId: null,
    rmsHistory: [],
  };
}

export function stepDarkRoomAudio(
  state: DarkRoomAudioState,
  frame: SpatialFrame,
): DarkRoomAudioState {
  if (frame.preprocess) {
    state.meanLuma = Number(frame.preprocess.meanLuma.toFixed(1));
    state.boostApplied = frame.preprocess.boostApplied;
    state.preprocessMode = frame.preprocess.mode;
    state.addedLatencyMs = Number(frame.preprocess.addedLatencyMs.toFixed(2));
  }
  state.framesTotal += 1;
  const hasLock = frame.hands.length > 0 || Boolean(frame.face) || Boolean(frame.pose);
  if (hasLock) state.framesWithLock += 1;
  state.detectionLockPct = Number(
    ((state.framesWithLock / Math.max(1, state.framesTotal)) * 100).toFixed(1),
  );

  if (frame.audio) {
    state.rmsDb = Number(frame.audio.rmsDb.toFixed(1));
    state.vadActive = frame.audio.vadActive;
    state.activeSpeakerTrackId = frame.audio.activeSpeakerTrackId ?? null;
  } else {
    state.rmsDb = -90;
    state.vadActive = false;
  }
  state.rmsHistory.push(state.rmsDb);
  if (state.rmsHistory.length > 48) state.rmsHistory.shift();
  return state;
}

/**
 * Static Conflict Radar: warns when two enabled channels share overlapping gesture bindings
 * and explains the exact disambiguation rule separating them.
 */
export interface BindingConflictHint {
  channels: [ActionChannelId, ActionChannelId];
  severity: "info" | "caution";
  rule: string;
}

export function analyzeProfileConflicts(profile: UxProfileConfig): BindingConflictHint[] {
  const hints: BindingConflictHint[] = [];
  const e = profile.enabledChannels;
  const b = profile.bindings;

  if (e.select && e.pan && b.pan === "pinch-drag" && (b.select === "pinch-down" || b.select === "pinch-release")) {
    hints.push({
      channels: ["select", "pan"],
      severity: "info",
      rule: "Shared Pinch: quick tap (<2.6% move) fires Select on release; dragging >2.6% enters 1:1 Pan.",
    });
  }
  if (e.select && e.zoom && b.zoom === "two-hand-pinch" && (b.select === "pinch-down" || b.select === "pinch-release")) {
    hints.push({
      channels: ["select", "zoom"],
      severity: "info",
      rule: `Bimanual Entry Grace (${profile.bimanualGraceMs}ms) buffers Hand 1 pinch when 2 hands are visible.`,
    });
  }
  if (e.aim && e.select && b.aim === "index-ray" && (b.select === "pinch-down" || b.select === "pinch-release")) {
    hints.push({
      channels: ["aim", "select"],
      severity: "caution",
      rule: "Index-Ray + Pinch requires bending your index finger to click. Try Open Hand + Depth Push!",
    });
  }
  if (e.aim && e.close && b.aim === "palm-center" && b.close === "open-palm-hold") {
    hints.push({
      channels: ["aim", "close"],
      severity: "caution",
      rule: "Holding Open Hand to aim can trigger Open-Palm Close. Switch Close to Quick Swipe Away!",
    });
  }
  if (e.pan && e.grabThrow && b.pan === "pinch-drag" && b.grabThrow === "pinch-grab") {
    hints.push({
      channels: ["pan", "grabThrow"],
      severity: "info",
      rule: "Hit-Test Arbitration: Pinching over a grabbable object Grabs it; pinching empty space Pans.",
    });
  }
  return hints;
}
