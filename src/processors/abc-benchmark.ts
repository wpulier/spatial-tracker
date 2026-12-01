import {
  DEFAULT_LAYERS,
  decodeUint8Base64,
  type AbcDomainMetrics,
  type AbcMethodMetrics,
  type AbcMethodProfile,
  type AbcSlotId,
  type AbcSuiteId,
  type CategoryId,
  type KinematicFilterMode,
  type ModalityId,
  type RecordedScenarioId,
  type RouterConfigMap,
  type RouterEngineDescriptor,
  type SmoothingProfileId,
  type SpatialFrame,
  type SpatialLayerVisibility,
  type SpatialTrackerConfig,
} from "../protocol";
import {
  getCategory,
  getCategoryScorer,
  getDimensionById,
  getModelDimensionSupport,
  getModelDisplayName,
  getModelsForCategory,
  readFrameSignalPath,
} from "../core/registry";
import { resolveModelForStack, type SpatialDefaultsState, type StackedSituationDefault } from "../core/defaults-store";
import { DEFAULT_ACTION_SHAPERS, mergeActionShapers } from "../core/serving-controls";
import { extractFootPoints, extractPoseBoneLengths } from "./kinematics";

export const ABC_SLOTS: readonly AbcSlotId[] = ["A", "B", "C"] as const;

export const SMOOTHING_PRESETS: Record<
  SmoothingProfileId,
  {
    label: string;
    description: string;
    minCutoffHz: number;
    betaSpeed: number;
    deadzone: number;
  }
> = {
  raw: {
    label: "Raw (Unfiltered)",
    description: "Zero smoothing — exposes raw detector jitter & minimum phase lag",
    minCutoffHz: 28.0,
    betaSpeed: 1.0,
    deadzone: 0.015,
  },
  snappy: {
    label: "Snappy One-Euro",
    description: "Fast response for rapid swipes & high-speed pointing",
    minCutoffHz: 2.8,
    betaSpeed: 0.24,
    deadzone: 0.035,
  },
  balanced: {
    label: "Balanced One-Euro",
    description: "Adaptive sweet spot — steady hover + crisp flicks",
    minCutoffHz: 1.4,
    betaSpeed: 0.08,
    deadzone: 0.06,
  },
  cinema: {
    label: "Cinema Smooth",
    description: "Heavy micro-jitter rejection for pinpoint target selection",
    minCutoffHz: 0.65,
    betaSpeed: 0.025,
    deadzone: 0.085,
  },
};

export interface AbcSuiteDefinition {
  id: AbcSuiteId;
  title: string;
  shortTitle: string;
  description: string;
  recommendedScenario: Exclude<RecordedScenarioId, "captured" | "uploaded">;
  /** Target product profile ID suggested when promoting a winner */
  defaultTargetProfileId: string;
  /** Primary metric labels highlighted on the A/B/C cards */
  metricKeys: readonly string[];
  methods: Record<AbcSlotId, AbcMethodProfile>;
}

function makeProfile(
  id: AbcSlotId,
  suiteId: AbcSuiteId,
  name: string,
  tagline: string,
  opts: {
    engines?: Partial<Record<CategoryId, string>>;
    handEngineId?: string;
    poseEngineId?: string;
    geometryEngineId?: string;
    smoothingProfile?: SmoothingProfileId;
    kinematicFilter?: KinematicFilterMode;
    pinchThreshold?: number;
    edgeThreshold?: number;
    panGain?: number;
    zoomGain?: number;
    darkRoomBoost?: boolean;
  },
): AbcMethodProfile {
  const sp = opts.smoothingProfile ?? "balanced";
  const preset = SMOOTHING_PRESETS[sp];
  return {
    id,
    suiteId,
    name,
    tagline,
    handEngineId: opts.handEngineId ?? opts.engines?.hands ?? "browser:mediapipe-hands",
    poseEngineId: opts.poseEngineId ?? opts.engines?.pose ?? "browser:mediapipe-holistic",
    geometryEngineId: opts.geometryEngineId ?? opts.engines?.geometry ?? "browser:sobel-hough",
    engines: opts.engines,
    smoothingProfile: sp,
    kinematicFilter: opts.kinematicFilter ?? (sp === "raw" ? "raw" : "one-euro"),
    minCutoffHz: preset.minCutoffHz,
    betaSpeed: preset.betaSpeed,
    deadzone: preset.deadzone,
    pinchThreshold: opts.pinchThreshold ?? 0.055,
    edgeThreshold: opts.edgeThreshold ?? 44,
    panGain: opts.panGain ?? 1.05,
    zoomGain: opts.zoomGain ?? 1.05,
    darkRoomBoost: opts.darkRoomBoost,
  };
}

/**
 * Legacy default A/B/C methods preserved identically for zero regressions!
 */
export const DEFAULT_ABC_METHODS: Record<AbcSlotId, AbcMethodProfile> = {
  A: {
    id: "A",
    suiteId: "hands",
    name: "Balanced WebGPU",
    tagline: "MediaPipe Hands + Adaptive One-Euro (Default)",
    handEngineId: "browser:mediapipe-hands",
    poseEngineId: "browser:mediapipe-holistic",
    geometryEngineId: "browser:sobel-hough",
    engines: { hands: "browser:mediapipe-hands" },
    smoothingProfile: "balanced",
    kinematicFilter: "one-euro",
    minCutoffHz: SMOOTHING_PRESETS.balanced.minCutoffHz,
    betaSpeed: SMOOTHING_PRESETS.balanced.betaSpeed,
    deadzone: SMOOTHING_PRESETS.balanced.deadzone,
    pinchThreshold: 0.055,
    edgeThreshold: 44,
    panGain: 1.05,
    zoomGain: 1.05,
  },
  B: {
    id: "B",
    suiteId: "hands",
    name: "Apple ANE / Snappy",
    tagline: "macOS Neural Engine (:8770) + ELSED Lines + Snappy Filter",
    handEngineId: "backend:apple-vision-hands",
    poseEngineId: "backend:apple-vision-body3d",
    geometryEngineId: "backend:elsed-lines",
    engines: { hands: "backend:apple-vision-hands", pose: "backend:apple-vision-body3d", geometry: "backend:elsed-lines" },
    smoothingProfile: "snappy",
    kinematicFilter: "kalman-ca-predictive",
    minCutoffHz: SMOOTHING_PRESETS.snappy.minCutoffHz,
    betaSpeed: SMOOTHING_PRESETS.snappy.betaSpeed,
    deadzone: SMOOTHING_PRESETS.snappy.deadzone,
    pinchThreshold: 0.06,
    edgeThreshold: 32,
    panGain: 1.25,
    zoomGain: 1.2,
  },
  C: {
    id: "C",
    suiteId: "hands",
    name: "Cinema Precision",
    tagline: "RTMW3D 133-pt / WebGPU + Ultra-Steady Hover Smoothing",
    handEngineId: "browser:mediapipe-hands",
    poseEngineId: "backend:rtmw3d",
    geometryEngineId: "backend:opencv-canny-hough",
    engines: { hands: "browser:mediapipe-hands", pose: "backend:rtmw3d", geometry: "backend:opencv-canny-hough" },
    smoothingProfile: "cinema",
    kinematicFilter: "one-euro",
    minCutoffHz: SMOOTHING_PRESETS.cinema.minCutoffHz,
    betaSpeed: SMOOTHING_PRESETS.cinema.betaSpeed,
    deadzone: SMOOTHING_PRESETS.cinema.deadzone,
    pinchThreshold: 0.05,
    edgeThreshold: 62,
    panGain: 0.88,
    zoomGain: 0.9,
  },
};

/**
 * Complete 12-Domain + Composite Pipeline Grouped A/B/C Evaluation Suites.
 * Every single perception category has dedicated contenders, matched test footage,
 * domain-specific quantitative scoring, and 1-click Promotion -> Product Default!
 */
export const ABC_SUITES: Record<AbcSuiteId, AbcSuiteDefinition> = {
  hands: {
    id: "hands",
    title: "Hands, 3D Fingers & Gestures",
    shortTitle: "Hands",
    description: "Compare hand detectors & kinematic filters (One-Euro vs Predictive Kalman vs Cinema)",
    recommendedScenario: "viewport-navigation",
    defaultTargetProfileId: "hands-viewport-control",
    metricKeys: ["avgFps", "avgLatencyMs", "pointerJitterPx", "detectionRatePct"],
    methods: DEFAULT_ABC_METHODS,
  },
  pose: {
    id: "pose",
    title: "Whole-Body 3D Mocap & Feet",
    shortTitle: "Mocap+Feet",
    description: "Compare Holistic 33 vs Apple Body3D 17m vs RTMW3D 133-pt (with feet & IK bone-length lock!)",
    recommendedScenario: "full-body-feet-mocap",
    defaultTargetProfileId: "whole-body-feet-mocap",
    metricKeys: ["avgFps", "avgLatencyMs", "boneLengthVariancePct", "footSkatePx"],
    methods: {
      A: makeProfile("A", "pose", "MP Holistic 33", "Browser 33-pt body + feet (One-Euro)", {
        engines: { pose: "browser:mediapipe-holistic" },
        smoothingProfile: "balanced",
        kinematicFilter: "one-euro",
      }),
      B: makeProfile("B", "pose", "Apple Body3D ANE", "17 metric 3D joints in meters on ANE", {
        engines: { pose: "backend:apple-vision-body3d" },
        smoothingProfile: "snappy",
        kinematicFilter: "ik-bone-constrained",
      }),
      C: makeProfile("C", "pose", "RTMW3D 133 + IK", "Multi-person 133-pt (body+6 feet+42 hands) + Bone IK", {
        engines: { pose: "backend:rtmw3d" },
        smoothingProfile: "cinema",
        kinematicFilter: "ik-bone-constrained",
      }),
    },
  },
  subjects: {
    id: "subjects",
    title: "Multi-Subject MOT, Re-ID & Operator Lock",
    shortTitle: "Multi-Person",
    description: "Compare ID-switch resistance & anti-hijack lock when multiple people cross in frame",
    recommendedScenario: "multi-person-crossing",
    defaultTargetProfileId: "multi-person-room",
    metricKeys: ["avgFps", "idSwitches", "operatorLockStabilityPct", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "subjects", "TS IoU SceneGraph", "Zero-install pure-TS multi-subject tracker", {
        engines: { subjects: "browser:iou-tracker", pose: "browser:mediapipe-holistic" },
      }),
      B: makeProfile("B", "subjects", "BoT-SORT + CMC", "Kalman + camera-motion compensated multi-person MOT", {
        engines: { subjects: "backend:botsort", pose: "backend:apple-vision-body2d" },
      }),
      C: makeProfile("C", "subjects", "BoT-SORT + Re-ID", "Persistent Face/Body Re-ID (AdaFace/OSNet)", {
        engines: { subjects: "backend:botsort-reid", pose: "backend:rtmw3d" },
      }),
    },
  },
  segmentation: {
    id: "segmentation",
    title: "Body Segmentation, Instances & Hair Matting",
    shortTitle: "Matting/Seg",
    description: "Judge multi-person separation, temporal mask IoU & hair-strand alpha sharpness (use Split-Wipe!)",
    recommendedScenario: "multi-person-crossing",
    defaultTargetProfileId: "cinema-body-matting",
    metricKeys: ["avgFps", "avgLatencyMs", "maskTemporalIou", "alphaEdgeSharpness"],
    methods: {
      A: makeProfile("A", "segmentation", "MP Holistic Mask", "Browser binary silhouette mask", {
        engines: { segmentation: "browser:mediapipe-holistic" },
      }),
      B: makeProfile("B", "segmentation", "Apple 4-Person ANE", "Zero-download macOS VNGeneratePersonInstanceMask", {
        engines: { segmentation: "backend:apple-vision-person-instances" },
      }),
      C: makeProfile("C", "segmentation", "RVM Hair Alpha", "Recurrent 60fps hair-strand video matting (or BiRefNet)", {
        engines: { segmentation: "backend:rvm" },
      }),
    },
  },
  depth: {
    id: "depth",
    title: "Monocular, Video & Metric 3D Depth",
    shortTitle: "Depth 3D",
    description: "Compare Metric Indoor MPS (Meters) vs Apple CoreML ANE vs Depth Proxy",
    recommendedScenario: "room-geometry",
    defaultTargetProfileId: "depth-3d-spatial",
    metricKeys: ["avgFps", "avgLatencyMs", "depthTemporalFlicker", "depthDynamicRange"],
    methods: {
      A: makeProfile("A", "depth", "Metric Indoor (MPS)", "True physical meters on Apple Metal GPU (~22ms, 0 pumping)", {
        engines: { depth: "backend:da2-metric-indoor" },
      }),
      B: makeProfile("B", "depth", "Apple CoreML (ANE)", "Official Apple FP16 Depth V2 Small on ANE (~26ms @ 518px)", {
        engines: { depth: "backend:da2-coreml" },
      }),
      C: makeProfile("C", "depth", "Depth Proxy (<1ms)", "Pure-TS body + hand closeness heatmap with temporal EMA", {
        engines: { depth: "browser:depth-proxy" },
      }),
    },
  },
  face: {
    id: "face",
    title: "Face Mesh, Micro-Expressions & Eye Gaze",
    shortTitle: "Face/Gaze",
    description: "Compare multi-face tracking, wide-angle yaw lock (>45°) & gaze jitter (deg RMS)",
    recommendedScenario: "wide-angle-face-gaze",
    defaultTargetProfileId: "face-gaze-avatar",
    metricKeys: ["avgFps", "avgLatencyMs", "gazeJitterDeg", "wideAngleLockPct"],
    methods: {
      A: makeProfile("A", "face", "MP Face 4x + Iris", "Browser 478-pt + 52 ARKit blendshapes + iris gaze", {
        engines: { face: "browser:mediapipe-face" },
      }),
      B: makeProfile("B", "face", "Apple Vision Face", "Native ANE multi-face + pupil-relative gaze", {
        engines: { face: "backend:apple-vision-face" },
      }),
      C: makeProfile("C", "face", "UniGaze / 3DDFA", "Low-light MAE gaze & wide-angle 3D alignment", {
        engines: { face: "backend:unigaze" },
      }),
    },
  },
  objects: {
    id: "objects",
    title: "Real-Time Object ID, Open-Vocab & 6DoF",
    shortTitle: "Objects/6DoF",
    description: "Compare closed-set YOLO26 vs open-vocab YOLOE-26 vs RF-DETR & AprilTag 6DoF",
    recommendedScenario: "workspace-objects-tags",
    defaultTargetProfileId: "object-id-workspace",
    metricKeys: ["avgFps", "avgLatencyMs", "objectsPerFrame", "labelStabilityPct"],
    methods: {
      A: makeProfile("A", "objects", "AprilTag + Barcodes", "Zero-download sub-mm 6DoF fiducials & QR (<2ms)", {
        engines: { objects: "backend:apriltag-aruco" },
      }),
      B: makeProfile("B", "objects", "YOLO26 NMS-Free", "Ultra-fast end-to-end 80-class detection + masks", {
        engines: { objects: "backend:yolo26" },
      }),
      C: makeProfile("C", "objects", "YOLOE-26 Open-Vocab", "Type any object name / prompt-free zero-shot ID", {
        engines: { objects: "backend:yoloe-26" },
      }),
    },
  },
  motion: {
    id: "motion",
    title: "Optical Flow & Causal Point Tracking",
    shortTitle: "Flow/Points",
    description: "Compare ANE Optical Flow vs OpenCV Farneback+LK vs NeuFlow v2 / TAPNext++",
    recommendedScenario: "room-geometry",
    defaultTargetProfileId: "motion-point-tracking",
    metricKeys: ["avgFps", "avgLatencyMs", "pointSurvivalPct", "flowSmoothness"],
    methods: {
      A: makeProfile("A", "motion", "OpenCV Flow + LK", "Fast C++ Farneback flow + Lucas-Kanade tracks", {
        engines: { motion: "backend:opencv-flow-lk" },
      }),
      B: makeProfile("B", "motion", "Apple Vision Flow", "Zero-download macOS ANE VNGenerateOpticalFlow", {
        engines: { motion: "backend:apple-vision-flow" },
      }),
      C: makeProfile("C", "motion", "NeuFlow v2 / TAPNext", "Neural optical flow & causal re-detecting tracks", {
        engines: { motion: "backend:neuflow-v2" },
      }),
    },
  },
  geometry: {
    id: "geometry",
    title: "Edges, Wireframes & 3D Room Calibration",
    shortTitle: "Geometry/3D",
    description: "Compare Browser Sobel vs OpenCV Canny+Hough vs Sub-Pixel ELSED + GeoCalib",
    recommendedScenario: "room-geometry",
    defaultTargetProfileId: "room-projector-3wall",
    metricKeys: ["avgFps", "avgLatencyMs", "lineStabilityPct", "edgeDensity"],
    methods: {
      A: makeProfile("A", "geometry", "Sobel + Hough TS", "Zero-install browser <3ms structural edges & lines", {
        engines: { geometry: "browser:sobel-hough" },
        edgeThreshold: 44,
      }),
      B: makeProfile("B", "geometry", "OpenCV Canny+Hough", "Native C++ ~1.2ms edge & probabilistic Hough", {
        engines: { geometry: "backend:opencv-canny-hough" },
        edgeThreshold: 40,
      }),
      C: makeProfile("C", "geometry", "ELSED + GeoCalib", "Sub-pixel architectural wireframes + gravity horizon", {
        engines: { geometry: "backend:elsed-lines" },
        edgeThreshold: 32,
      }),
    },
  },
  semantics: {
    id: "semantics",
    title: "On-Device VLM, OCR & Temporal Actions",
    shortTitle: "VLM/OCR",
    description: "Compare Native ANE OCR vs MLX SmolVLM2 vs Apple FastVLM / Qwen3-VL",
    recommendedScenario: "workspace-objects-tags",
    defaultTargetProfileId: "semantic-ai-copilot",
    metricKeys: ["avgLatencyMs", "ttftMs", "ocrWordStabilityPct", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "semantics", "Apple Vision OCR", "Zero-download macOS ANE live text recognition", {
        engines: { semantics: "backend:apple-vision-ocr" },
      }),
      B: makeProfile("B", "semantics", "MLX SmolVLM2", "Continuous Apple Silicon Unified-Memory VLM", {
        engines: { semantics: "backend:mlx-smolvlm2" },
      }),
      C: makeProfile("C", "semantics", "MLX FastVLM / Qwen3", "High-res token-slashed VLM + dense reasoning", {
        engines: { semantics: "backend:mlx-fastvlm" },
      }),
    },
  },
  audio: {
    id: "audio",
    title: "Audio-Visual VAD & Active Speaker",
    shortTitle: "Audio/ASD",
    description: "Compare WebAudio+Blendshape lip-sync vs Silero VAD vs Light-ASD multi-speaker",
    recommendedScenario: "wide-angle-face-gaze",
    defaultTargetProfileId: "multi-person-room",
    metricKeys: ["avgLatencyMs", "speakerLockPct", "vadLatencyMs", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "audio", "WebAudio + LipSync", "Browser mic energy fused with jaw/mouth blendshapes", {
        engines: { audio: "browser:webaudio-vad", face: "browser:mediapipe-face" },
      }),
      B: makeProfile("B", "audio", "Silero VAD ONNX", "<1ms neural voice activity gate + face binding", {
        engines: { audio: "backend:silero-vad", face: "backend:apple-vision-face" },
      }),
      C: makeProfile("C", "audio", "Light-ASD Multi", "Audio-visual active speaker scoring across 4+ faces", {
        engines: { audio: "backend:light-asd", face: "backend:apple-vision-face" },
      }),
    },
  },
  preprocess: {
    id: "preprocess",
    title: "Dark-Room Enhancement & Conditioning",
    shortTitle: "Dark-Room",
    description: "Measure low-light detection lock lift: Raw vs Adaptive CLAHE+Gamma vs Zero-DCE++",
    recommendedScenario: "dark-room-lowlight",
    defaultTargetProfileId: "room-projector-3wall",
    metricKeys: ["avgFps", "addedLatencyMs", "lowLightLockLiftPct", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "preprocess", "Raw (No Boost)", "Baseline unmodified dim sensor pixels", {
        engines: { preprocess: "browser:canvas-clahe-gamma" },
        darkRoomBoost: false,
      }),
      B: makeProfile("B", "preprocess", "CLAHE + Gamma", "Fast <1.5ms inference-only luminance lift", {
        engines: { preprocess: "backend:opencv-clahe-gamma" },
        darkRoomBoost: true,
      }),
      C: makeProfile("C", "preprocess", "Zero-DCE++ ONNX", "Neural zero-reference low-light curve enhancement", {
        engines: { preprocess: "backend:zero-dce-plus" },
        darkRoomBoost: true,
      }),
    },
  },
  acoustic: {
    id: "acoustic",
    title: "Acoustic Triggers & Local Speech",
    shortTitle: "Acoustic",
    description: "Compare WebAudio Snap/Clap/Knock vs YAMNet 521-Class vs MLX Moonshine",
    recommendedScenario: "viewport-navigation",
    defaultTargetProfileId: "look-and-snap",
    metricKeys: ["avgFps", "avgLatencyMs", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "acoustic", "WebAudio Transients", "Zero-download FFT snap/clap/knock classifier", {
        engines: { acoustic: "browser:webaudio-acoustic" },
      }),
      B: makeProfile("B", "acoustic", "YAMNet 521-Class", "Neural AudioSet classifier on :8770", {
        engines: { acoustic: "backend:yamnet-events" },
      }),
      C: makeProfile("C", "acoustic", "MLX Moonshine STT", "Apple Silicon local speech command ASR", {
        engines: { acoustic: "backend:mlx-moonshine" },
      }),
    },
  },
  affect: {
    id: "affect",
    title: "Affect, Nod/Shake & Fatigue",
    shortTitle: "Affect",
    description: "Compare 52-Blendshape Affect + Nod/Shake vs HSEmotion",
    recommendedScenario: "wide-angle-face-gaze",
    defaultTargetProfileId: "look-and-snap",
    metricKeys: ["avgFps", "avgLatencyMs", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "affect", "ARKit 52 + Nod/Shake", "Browser 52-blendshape emotion & nod/shake FSM", {
        engines: { affect: "browser:arkit-affect-52", face: "browser:mediapipe-face" },
      }),
      B: makeProfile("B", "affect", "HSEmotion ONNX", "Dedicated neural facial expression classifier", {
        engines: { affect: "backend:hsemotion" },
      }),
      C: makeProfile("C", "affect", "ARKit 52 + ANE Face", "Hybrid affect with Apple Vision face tracking", {
        engines: { affect: "browser:arkit-affect-52", face: "backend:apple-vision-face" },
      }),
    },
  },
  biometrics: {
    id: "biometrics",
    title: "Contactless Biometrics (rPPG)",
    shortTitle: "Biometrics",
    description: "Compare Browser POS/CHROM rPPG vs Neural RhythmFormer rPPG",
    recommendedScenario: "wide-angle-face-gaze",
    defaultTargetProfileId: "bio-studio-ar",
    metricKeys: ["avgFps", "avgLatencyMs", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "biometrics", "POS/CHROM rPPG TS", "Zero-download browser forehead/cheek PPG", {
        engines: { biometrics: "browser:rppg-pos-chrom", face: "browser:mediapipe-face" },
      }),
      B: makeProfile("B", "biometrics", "RhythmFormer rPPG", "Neural temporal transformer pulse estimator", {
        engines: { biometrics: "backend:rhythmformer-rppg" },
      }),
      C: makeProfile("C", "biometrics", "POS/CHROM + ANE Face", "Browser PPG with Apple Vision face ROI", {
        engines: { biometrics: "browser:rppg-pos-chrom", face: "backend:apple-vision-face" },
      }),
    },
  },
  optics: {
    id: "optics",
    title: "Room Light, Saliency & Lens Health",
    shortTitle: "Optics",
    description: "Compare Chrome Light Probe vs Apple Vision Saliency vs Aesthetics/Smudge",
    recommendedScenario: "room-geometry",
    defaultTargetProfileId: "bio-studio-ar",
    metricKeys: ["avgFps", "avgLatencyMs", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "optics", "Chrome Light Probe", "<1ms spherical light vector, Kelvin & focus", {
        engines: { optics: "browser:canvas-light-probe" },
      }),
      B: makeProfile("B", "optics", "Apple Vision Saliency", "Zero-download macOS ANE attention heatmap", {
        engines: { optics: "backend:apple-vision-saliency" },
      }),
      C: makeProfile("C", "optics", "Apple Aesthetics+Smudge", "macOS ANE aesthetics & lens smudge detector", {
        engines: { optics: "backend:apple-vision-aesthetics" },
      }),
    },
  },
  pointTrack: {
    id: "pointTrack",
    title: "Click-to-Track Anything",
    shortTitle: "Point Track",
    description: "Compare Browser NCC Pin vs Apple Vision VNTrackObject vs OpenCV CSRT",
    recommendedScenario: "workspace-objects-tags",
    defaultTargetProfileId: "say-point-track",
    metricKeys: ["avgFps", "avgLatencyMs", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "pointTrack", "Browser NCC Pin", "Zero-download <2ms template click-to-track", {
        engines: { pointTrack: "browser:point-track-ncc" },
      }),
      B: makeProfile("B", "pointTrack", "Apple Vision Track", "Native macOS ANE VNTrackObjectRequest", {
        engines: { pointTrack: "backend:apple-vision-track" },
      }),
      C: makeProfile("C", "pointTrack", "OpenCV CSRT Track", "Occlusion-resilient CSRT + LK pin tracker", {
        engines: { pointTrack: "backend:opencv-csrt-track" },
      }),
    },
  },
  grounding: {
    id: "grounding",
    title: "Visual Grounding & Pointing",
    shortTitle: "Grounding",
    description: "Compare MLX Molmo Pointing vs MLX Qwen Grounding vs Florence-2 WebGPU",
    recommendedScenario: "workspace-objects-tags",
    defaultTargetProfileId: "say-point-track",
    metricKeys: ["avgLatencyMs", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "grounding", "MLX Molmo Pointing", "Pixel-exact <point> coordinates on M3 Max", {
        engines: { grounding: "backend:mlx-molmo" },
      }),
      B: makeProfile("B", "grounding", "MLX Qwen Grounding", "2D bounding-box grounding & counting on M3 Max", {
        engines: { grounding: "backend:mlx-qwen-grounding" },
      }),
      C: makeProfile("C", "grounding", "Florence-2 WebGPU", "Lazy browser WebGPU phrase grounding", {
        engines: { grounding: "browser:florence2-webgpu" },
      }),
    },
  },
  scene3d: {
    id: "scene3d",
    title: "3D Scene & Gaussian Splat Capture",
    shortTitle: "3D Scene",
    description: "Compare Live Depth->3D Point Cloud vs Apple SHARP Splat vs VGGT 3D",
    recommendedScenario: "room-geometry",
    defaultTargetProfileId: "bio-studio-ar",
    metricKeys: ["avgLatencyMs", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "scene3d", "Depth -> 3D Cloud", "Instant <45ms colored 3D point cloud", {
        engines: { scene3d: "backend:depth-pointcloud-3d" },
      }),
      B: makeProfile("B", "scene3d", "Apple SHARP Splat", "<1s photorealistic 3D Gaussian Splat (.PLY)", {
        engines: { scene3d: "backend:apple-sharp-splat" },
      }),
      C: makeProfile("C", "scene3d", "VGGT Multi-View 3D", "Multi-view feed-forward 3D scene geometry", {
        engines: { scene3d: "backend:vggt-3d" },
      }),
    },
  },
  wildlifeDocs: {
    id: "wildlifeDocs",
    title: "Pets & Document Scanner",
    shortTitle: "Pets & Docs",
    description: "Compare Apple Vision Document Scanner vs 25-Joint Cat/Dog Animal Pose",
    recommendedScenario: "workspace-objects-tags",
    defaultTargetProfileId: "workspace-ai",
    metricKeys: ["avgFps", "avgLatencyMs", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "wildlifeDocs", "Apple Vision Docs", "Zero-download perspective page quad & tables", {
        engines: { wildlifeDocs: "backend:apple-vision-document" },
      }),
      B: makeProfile("B", "wildlifeDocs", "Apple Animal Pose", "Zero-download 25-joint cat & dog skeleton", {
        engines: { wildlifeDocs: "backend:apple-vision-animal-pose" },
      }),
      C: makeProfile("C", "wildlifeDocs", "Apple Docs + OCR", "Combined document quad & structured OCR", {
        engines: { wildlifeDocs: "backend:apple-vision-document", semantics: "backend:apple-vision-ocr" },
      }),
    },
  },
  pipeline: {
    id: "pipeline",
    title: "Full Composite Product Pipeline",
    shortTitle: "Full Pipeline",
    description: "End-to-end A/B/C comparison across Browser WebGPU vs Apple ANE vs Full SOTA Stack",
    recommendedScenario: "multi-person-crossing",
    defaultTargetProfileId: "multi-person-room",
    metricKeys: ["avgFps", "avgLatencyMs", "pointerJitterPx", "detectionRatePct"],
    methods: {
      A: makeProfile("A", "pipeline", "Zero-Install Browser", "100% Chrome WebGPU (Hands + Face + Holistic + Proxy)", {
        engines: {
          hands: "browser:mediapipe-hands",
          pose: "browser:mediapipe-holistic",
          depth: "browser:depth-proxy",
          subjects: "browser:iou-tracker",
          geometry: "browser:sobel-hough",
        },
        smoothingProfile: "balanced",
      }),
      B: makeProfile("B", "pipeline", "Apple ANE Fast-Path", "Native macOS ANE (6-Hand + 4-Person Seg + Body3D + ELSED)", {
        engines: {
          hands: "backend:apple-vision-hands",
          pose: "backend:apple-vision-body3d",
          segmentation: "backend:apple-vision-person-instances",
          subjects: "backend:botsort",
          geometry: "backend:elsed-lines",
        },
        smoothingProfile: "snappy",
        kinematicFilter: "kalman-ca-predictive",
      }),
      C: makeProfile("C", "pipeline", "Full SOTA Stack", "RTMW3D 133+Feet + RVM Hair + Depth V2 ONNX + YOLOE-26", {
        engines: {
          hands: "backend:apple-vision-hands",
          pose: "backend:rtmw3d",
          segmentation: "backend:rvm",
          depth: "backend:depth-anything-v2-onnx",
          objects: "backend:yoloe-26",
          subjects: "backend:botsort-reid",
        },
        smoothingProfile: "cinema",
        kinematicFilter: "ik-bone-constrained",
      }),
    },
  },
};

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

export function createEmptyMethodMetrics(id: AbcSlotId, suiteId?: AbcSuiteId): AbcMethodMetrics {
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

export function createEmptyMetricsMap(suiteId?: AbcSuiteId): Record<AbcSlotId, AbcMethodMetrics> {
  return {
    A: createEmptyMethodMetrics("A", suiteId),
    B: createEmptyMethodMetrics("B", suiteId),
    C: createEmptyMethodMetrics("C", suiteId),
  };
}

/**
 * Applies a Method A/B/C profile cleanly onto a SpatialTrackerConfig.
 * - Supports arbitrary built-in AND custom registered `CategoryId`s in `method.engines`.
 * - When `opts.isolate === true` (used by Compare mode), disables all unrelated categories
 *   and resets unrelated visual layers so Solo & Stacked A/B/C runs never suffer Sandbox bleed!
 */
export function applyMethodToConfig(
  prev: SpatialTrackerConfig,
  method: AbcMethodProfile,
  backendAvailableIds?: ReadonlySet<string>,
  opts?: { isolate?: boolean },
): SpatialTrackerConfig {
  const isolate = Boolean(opts?.isolate);
  const pickEngine = (preferred: string, fallback: string) => {
    if (preferred.startsWith("browser:")) return preferred;
    if (backendAvailableIds && backendAvailableIds.has(preferred)) return preferred;
    return preferred || fallback;
  };

  const engineEntries = method.engines
    ? (Object.entries(method.engines).filter(([, eng]) => Boolean(eng)) as Array<[CategoryId, string]>)
    : [];
  const hasExplicitEngines = engineEntries.length > 0;

  const nextRouter: RouterConfigMap = {} as RouterConfigMap;
  for (const [k, slot] of Object.entries(prev.router)) {
    nextRouter[k] = {
      ...slot,
      enabled: isolate ? false : slot.enabled,
    };
  }

  // Legacy fallback when a method doesn't declare explicit `method.engines`
  if (!hasExplicitEngines) {
    nextRouter.hands = {
      ...nextRouter.hands,
      enabled:
        method.suiteId === undefined || method.suiteId === "hands" || method.suiteId === "pipeline"
          ? true
          : nextRouter.hands.enabled,
      primaryEngineId: pickEngine(method.handEngineId, "browser:mediapipe-hands"),
      fallbackEngineId: "browser:mediapipe-hands",
    };
    nextRouter.pose = {
      ...nextRouter.pose,
      primaryEngineId: pickEngine(method.poseEngineId, "browser:mediapipe-holistic"),
      fallbackEngineId: "browser:mediapipe-holistic",
    };
    nextRouter.geometry = {
      ...nextRouter.geometry,
      primaryEngineId: pickEngine(method.geometryEngineId, "browser:sobel-hough"),
      fallbackEngineId: "browser:sobel-hough",
    };
  }

  const nextLayers: SpatialLayerVisibility = isolate
    ? {
        ...DEFAULT_LAYERS,
        camera: true,
        hands: false,
        face: false,
        gazeTarget: false,
        pose: false,
        depth: false,
        edges: false,
        lines: false,
        flow: false,
        points: false,
        segmentation: false,
        mattingCutout: false,
        subjects: false,
        objects: false,
        ocr: false,
        fiducials: false,
        horizon3d: false,
        reticle: true,
      }
    : { ...prev.layers };

  if (hasExplicitEngines) {
    for (const [cat, eng] of engineEntries) {
      const existing = nextRouter[cat];
      nextRouter[cat] = {
        enabled: true,
        primaryEngineId: pickEngine(eng, existing?.fallbackEngineId ?? eng),
        fallbackEngineId: existing?.fallbackEngineId ?? null,
        compareEngineId: null,
      };
      const catMeta = getCategory(cat);
      if (catMeta && catMeta.visualLayers.length > 0) {
        for (const lk of catMeta.visualLayers) {
          nextLayers[lk] = true;
        }
      } else if (cat === "geometry") {
        nextLayers.edges = true;
        nextLayers.lines = true;
      } else if (cat === "motion") {
        nextLayers.flow = true;
        nextLayers.points = true;
      } else if (cat === "semantics") {
        nextLayers.ocr = true;
      } else if (cat === "objects") {
        nextLayers.objects = true;
        nextLayers.fiducials = true;
      } else if (
        cat === "hands" ||
        cat === "face" ||
        cat === "pose" ||
        cat === "depth" ||
        cat === "segmentation" ||
        cat === "subjects"
      ) {
        nextLayers[cat as keyof SpatialLayerVisibility] = true;
      }
    }
  }

  const mergedModelParams: Record<string, Record<string, unknown>> = {
    ...(prev.calibration.modelParams ?? {}),
  };
  if (method.modelParams) {
    for (const [k, v] of Object.entries(method.modelParams)) {
      mergedModelParams[k] = { ...(mergedModelParams[k] ?? {}), ...v };
    }
  }
  const mergedActionShapers = method.actionShapers
    ? mergeActionShapers(
        mergeActionShapers(DEFAULT_ACTION_SHAPERS, prev.calibration.actionShapers),
        method.actionShapers,
      )
    : prev.calibration.actionShapers;

  return {
    ...prev,
    router: nextRouter,
    layers: nextLayers,
    calibration: {
      ...prev.calibration,
      kinematicFilter: method.kinematicFilter ?? prev.calibration.kinematicFilter,
      minCutoffHz: method.minCutoffHz,
      betaSpeed: method.betaSpeed,
      deadzone: method.deadzone,
      pinchThreshold: method.pinchThreshold,
      edgeThreshold: method.edgeThreshold,
      panGain: method.panGain,
      zoomGain: method.zoomGain,
      darkRoomBoost:
        method.darkRoomBoost ??
        (isolate ? Boolean(nextRouter.preprocess?.enabled) : prev.calibration.darkRoomBoost),
      modelParams: mergedModelParams,
      actionShapers: mergedActionShapers,
    },
  };
}

interface SlotAccumulator {
  frames: number;
  detectedFrames: number;
  firstTsMs: number | null;
  lastTsMs: number | null;
  latencies: number[];
  pPrev2: { x: number; y: number } | null;
  pPrev1: { x: number; y: number } | null;
  jitterSqSum: number;
  jitterSamples: number;
  lastTapSeq: number | null;
  pinchCount: number;
  activeEngineLabel: string;
  // Domain-specific accumulators
  boneSum: Record<string, number>;
  boneSqSum: Record<string, number>;
  boneCount: Record<string, number>;
  prevFeet: Array<{ x: number; y: number }> | null;
  footSkateSum: number;
  footSkateSamples: number;
  jointVisSum: number;
  jointVisSamples: number;
  maxSubjectsSeen: number;
  prevSubjectIds: Set<string>;
  idSwitchCount: number;
  prevPrimaryId: string | null;
  operatorLockHoldFrames: number;
  prevMaskBytes: Uint8Array | null;
  maskIouSum: number;
  maskIouSamples: number;
  alphaMidSum: number;
  alphaMidSamples: number;
  maxInstances: number;
  prevDepthBytes: Uint8Array | null;
  depthFlickerSum: number;
  depthFlickerSamples: number;
  depthRangeSum: number;
  depthRangeSamples: number;
  sawMetricDepth: boolean;
  prevGaze: { yaw: number; pitch: number } | null;
  gazeDeltaSqSum: number;
  gazeSamples: number;
  wideAngleFrames: number;
  maxBlendshapes: number;
  objectsSum: number;
  prevObjLabels: Set<string>;
  objOverlapSum: number;
  objOverlapSamples: number;
  saw6DoF: boolean;
  prevPointIds: Set<string>;
  pointSurvivalSum: number;
  pointSurvivalSamples: number;
  flowMagSum: number;
  flowSamples: number;
  lineCountPrev: number | null;
  lineStabSum: number;
  lineStabSamples: number;
  edgeDensitySum: number;
  edgeDensitySamples: number;
  sawGravityCal: boolean;
  ocrWordFrames: number;
  speakerFrames: number;
  addedPreprocMsSum: number;
  addedPreprocSamples: number;
  darkBoostFrames: number;
  // Stacked starvation & zero-trust verification
  starvedFrames: number;
  verifiedFrames: number;
  fallbackFrames: number;
  // Dimension-specialized observables (all 41 dimensions!)
  dimSignalHitSum: number;
  dimSignalSamples: number;
  worldHandsFrames: number;
  depthNormalsFrames: number;
  cleanFgrFrames: number;
  flowPhysicsFrames: number;
  sceneTagsFrames: number;
  avatarFootSkateMmSum: number;
  avatarFootSkateSamples: number;
  nativeRotFrames: number;
}

function emptyAcc(): SlotAccumulator {
  return {
    frames: 0,
    detectedFrames: 0,
    firstTsMs: null,
    lastTsMs: null,
    latencies: [],
    pPrev2: null,
    pPrev1: null,
    jitterSqSum: 0,
    jitterSamples: 0,
    lastTapSeq: null,
    pinchCount: 0,
    activeEngineLabel: "—",
    boneSum: {},
    boneSqSum: {},
    boneCount: {},
    prevFeet: null,
    footSkateSum: 0,
    footSkateSamples: 0,
    jointVisSum: 0,
    jointVisSamples: 0,
    maxSubjectsSeen: 0,
    prevSubjectIds: new Set<string>(),
    idSwitchCount: 0,
    prevPrimaryId: null,
    operatorLockHoldFrames: 0,
    prevMaskBytes: null,
    maskIouSum: 0,
    maskIouSamples: 0,
    alphaMidSum: 0,
    alphaMidSamples: 0,
    maxInstances: 0,
    prevDepthBytes: null,
    depthFlickerSum: 0,
    depthFlickerSamples: 0,
    depthRangeSum: 0,
    depthRangeSamples: 0,
    sawMetricDepth: false,
    prevGaze: null,
    gazeDeltaSqSum: 0,
    gazeSamples: 0,
    wideAngleFrames: 0,
    maxBlendshapes: 0,
    objectsSum: 0,
    prevObjLabels: new Set<string>(),
    objOverlapSum: 0,
    objOverlapSamples: 0,
    saw6DoF: false,
    prevPointIds: new Set<string>(),
    pointSurvivalSum: 0,
    pointSurvivalSamples: 0,
    flowMagSum: 0,
    flowSamples: 0,
    lineCountPrev: null,
    lineStabSum: 0,
    lineStabSamples: 0,
    edgeDensitySum: 0,
    edgeDensitySamples: 0,
    sawGravityCal: false,
    ocrWordFrames: 0,
    speakerFrames: 0,
    addedPreprocMsSum: 0,
    addedPreprocSamples: 0,
    darkBoostFrames: 0,
    starvedFrames: 0,
    verifiedFrames: 0,
    fallbackFrames: 0,
    dimSignalHitSum: 0,
    dimSignalSamples: 0,
    worldHandsFrames: 0,
    depthNormalsFrames: 0,
    cleanFgrFrames: 0,
    flowPhysicsFrames: 0,
    sceneTagsFrames: 0,
    avatarFootSkateMmSum: 0,
    avatarFootSkateSamples: 0,
    nativeRotFrames: 0,
  };
}

interface DimensionScoreExtras {
  targetDimensionId?: string | null;
  dimCoverageRatio?: number | null;
  worldHandsRatio?: number;
  depthNormalsRatio?: number;
  cleanFgrRatio?: number;
  flowPhysicsRatio?: number;
  sceneTagsRatio?: number;
  nativeRotRatio?: number;
}

function computeCompositeScore(params: {
  suiteId: AbcSuiteId;
  frames: number;
  avgFps: number;
  avgLatencyMs: number;
  pointerJitterPx: number;
  hasJitterSamples: boolean;
  detectionRatePct: number;
  domain: AbcDomainMetrics;
  dim?: DimensionScoreExtras;
}): number {
  if (params.frames < 3 || params.detectionRatePct <= 0) return 0;
  const lockScore = Math.max(0, Math.min(1, params.detectionRatePct / 100));
  const latencyScore = Math.exp(-Math.max(0, params.avgLatencyMs - 2) / 28);
  const fpsScore = Math.max(0, Math.min(1, params.avgFps / 30));
  const jitterScore = params.hasJitterSamples ? Math.exp(-params.pointerJitterPx / 8.5) : 0.4;

  // Dimension-specialized scoring when a specific CapabilityDimension is selected in Compare A/B/C!
  const dimId = params.dim?.targetDimensionId ?? null;
  const dimCov = params.dim?.dimCoverageRatio ?? null;
  if (dimId) {
    switch (dimId) {
      case "face:expressions-52": {
        // Heavily reward genuine 52/52 ARKit blendshape coverage over partial proxies (Zero-Trust!)
        const blendCov = Math.min(1, (params.domain.blendshapeCount ?? 0) / 52);
        return Math.round(blendCov * 55 + lockScore * 20 + latencyScore * 15 + fpsScore * 10);
      }
      case "face:eye-gaze": {
        const gazeStab =
          params.domain.gazeJitterDeg != null
            ? Math.exp(-params.domain.gazeJitterDeg / 4.0)
            : 0.25;
        return Math.round(gazeStab * 42 + lockScore * 28 + latencyScore * 20 + fpsScore * 10);
      }
      case "face:head-6dof": {
        const wide = (params.domain.wideAngleLockPct ?? 0) / 100;
        const cov = dimCov ?? 0.5;
        return Math.round(cov * 35 + wide * 15 + lockScore * 22 + latencyScore * 18 + fpsScore * 10);
      }
      case "hands:skeleton-3d": {
        const w3d = params.dim?.worldHandsRatio ?? 0;
        return Math.round(w3d * 40 + jitterScore * 22 + lockScore * 16 + latencyScore * 12 + fpsScore * 10);
      }
      case "hands:chords": {
        const cov = dimCov ?? 0.5;
        return Math.round(cov * 40 + lockScore * 25 + latencyScore * 20 + fpsScore * 15);
      }
      case "pose:biomechanics": {
        const vis = (params.domain.jointVisibilityPct ?? 60) / 100;
        const cov = dimCov ?? 0.5;
        const boneScore =
          params.domain.boneLengthVariancePct != null
            ? Math.exp(-params.domain.boneLengthVariancePct / 12)
            : 0.6;
        return Math.round(cov * 32 + vis * 24 + boneScore * 19 + latencyScore * 15 + fpsScore * 10);
      }
      case "pose:avatar-3d": {
        // Reward planted zero-foot-skate (mm/s) and native 6DoF bone rotations (ARKit / SMPL-X / Vision 3D)
        const skateMm = params.domain.footSkateMmPerSec;
        const skateScore =
          skateMm != null
            ? Math.exp(-Math.max(0, skateMm) / 35)
            : params.domain.footSkatePx != null
              ? Math.exp(-params.domain.footSkatePx / 18)
              : 0.5;
        const nativeRot = params.dim?.nativeRotRatio ?? (params.domain.hasNativeRotations ? 1 : 0);
        const cov = dimCov ?? 0.5;
        return Math.round(
          skateScore * 34 + nativeRot * 26 + cov * 15 + lockScore * 10 + latencyScore * 9 + fpsScore * 6,
        );
      }
      case "subjects:room-radar": {
        const cov = dimCov ?? 0.5;
        const swPenalty = Math.exp(-(params.domain.idSwitches ?? 0) / 3);
        return Math.round(cov * 35 + swPenalty * 25 + lockScore * 20 + latencyScore * 10 + fpsScore * 10);
      }
      case "depth:slice-normals": {
        const dyn = Math.min(1, (params.domain.depthDynamicRange ?? 0.5) / 0.75);
        const normRatio = params.dim?.depthNormalsRatio ?? 0;
        const antiFlicker = Math.exp(-(params.domain.depthTemporalFlicker ?? 8) / 14);
        return Math.round(dyn * 28 + normRatio * 27 + antiFlicker * 20 + latencyScore * 15 + fpsScore * 10);
      }
      case "segmentation:alpha-fx": {
        const alpha = Math.min(1, (params.domain.alphaEdgeSharpness ?? 0.4) / 0.85);
        const fgr = params.dim?.cleanFgrRatio ?? 0;
        const iou = params.domain.maskTemporalIou ?? 0.6;
        return Math.round(alpha * 35 + fgr * 22 + iou * 18 + latencyScore * 15 + fpsScore * 10);
      }
      case "objects:6dof-wand": {
        const poseBonus = params.domain.has6DoF ? 1 : 0;
        const cov = dimCov ?? 0.4;
        const stab = (params.domain.labelStabilityPct ?? 70) / 100;
        return Math.round(poseBonus * 35 + cov * 25 + stab * 15 + latencyScore * 15 + fpsScore * 10);
      }
      case "motion:physics": {
        const phys = params.dim?.flowPhysicsRatio ?? 0;
        const surv = (params.domain.pointSurvivalPct ?? 70) / 100;
        return Math.round(phys * 35 + surv * 25 + lockScore * 15 + latencyScore * 15 + fpsScore * 10);
      }
      case "geometry:architect": {
        const grav = params.domain.hasGravityCal ? 1 : 0;
        const cov = dimCov ?? 0.5;
        const stab = (params.domain.lineStabilityPct ?? 75) / 100;
        return Math.round(grav * 25 + cov * 30 + stab * 20 + latencyScore * 15 + fpsScore * 10);
      }
      case "semantics:live-desk":
      case "semantics:scene-tags": {
        const tags = params.dim?.sceneTagsRatio ?? 0;
        const cov = dimCov ?? 0.5;
        return Math.round(tags * 30 + cov * 25 + lockScore * 20 + latencyScore * 15 + fpsScore * 10);
      }
      default:
        // Blend live dimension signalPaths coverage into the category formula below
        break;
    }
  }

  let baseScore: number;
  switch (params.suiteId) {
    case "pose": {
      const boneScore =
        params.domain.boneLengthVariancePct != null
          ? Math.exp(-params.domain.boneLengthVariancePct / 12)
          : 0.6;
      const footScore =
        params.domain.footSkatePx != null
          ? Math.exp(-params.domain.footSkatePx / 18)
          : 0.55;
      baseScore = Math.round(lockScore * 30 + boneScore * 25 + footScore * 20 + latencyScore * 15 + fpsScore * 10);
      break;
    }
    case "subjects": {
      const swPenalty = Math.exp(-(params.domain.idSwitches ?? 0) / 3);
      const hold = (params.domain.operatorLockStabilityPct ?? 80) / 100;
      baseScore = Math.round(lockScore * 25 + swPenalty * 35 + hold * 20 + latencyScore * 10 + fpsScore * 10);
      break;
    }
    case "segmentation": {
      const iou = params.domain.maskTemporalIou ?? 0.6;
      const alpha = Math.min(1, (params.domain.alphaEdgeSharpness ?? 0.4) / 0.85);
      baseScore = Math.round(lockScore * 20 + iou * 35 + alpha * 20 + latencyScore * 15 + fpsScore * 10);
      break;
    }
    case "depth": {
      const flicker = params.domain.depthTemporalFlicker ?? 8;
      const antiFlicker = Math.exp(-flicker / 14);
      const dyn = Math.min(1, (params.domain.depthDynamicRange ?? 0.5) / 0.75);
      const metricBonus = params.domain.isMetricDepth ? 0.08 : 0;
      baseScore = Math.min(100, Math.round((lockScore * 20 + antiFlicker * 35 + dyn * 20 + latencyScore * 15 + fpsScore * 10) * (1 + metricBonus)));
      break;
    }
    case "face": {
      const gazeStab =
        params.domain.gazeJitterDeg != null
          ? Math.exp(-params.domain.gazeJitterDeg / 4.5)
          : 0.6;
      const blendBonus = Math.min(1, (params.domain.blendshapeCount ?? 0) / 52);
      baseScore = Math.round(lockScore * 28 + gazeStab * 30 + blendBonus * 17 + latencyScore * 15 + fpsScore * 10);
      break;
    }
    case "objects": {
      const stab = (params.domain.labelStabilityPct ?? 70) / 100;
      const countScore = Math.min(1, (params.domain.objectsPerFrame ?? 0) / 3);
      baseScore = Math.round(lockScore * 25 + stab * 30 + countScore * 20 + latencyScore * 15 + fpsScore * 10);
      break;
    }
    case "motion": {
      const surv = (params.domain.pointSurvivalPct ?? 70) / 100;
      baseScore = Math.round(lockScore * 25 + surv * 40 + latencyScore * 20 + fpsScore * 15);
      break;
    }
    case "geometry": {
      const stab = (params.domain.lineStabilityPct ?? 75) / 100;
      baseScore = Math.round(lockScore * 25 + stab * 35 + latencyScore * 25 + fpsScore * 15);
      break;
    }
    default: {
      // Classic hands / pipeline formula preserved 100% identically!
      baseScore = Math.round(lockScore * 35 + jitterScore * 30 + latencyScore * 20 + fpsScore * 15);
      break;
    }
  }
  if (dimId && dimCov !== null) {
    return Math.min(100, Math.round(baseScore * 0.65 + dimCov * 35));
  }
  return baseScore;
}

/**
 * Pure, zero-DOM real-time 12-Domain A/B/C Method Benchmarker.
 * Measures universal latency/FPS/lock PLUS domain-specific precision metrics per slot.
 */
export class AbcBenchmarkCollector {
  private suiteId: AbcSuiteId = "hands";
  private focusCategories: CategoryId[] = [];
  private targetDimensionId: string | null = null;
  private acc: Record<AbcSlotId, SlotAccumulator> = {
    A: emptyAcc(),
    B: emptyAcc(),
    C: emptyAcc(),
  };

  setSuite(
    suiteId: AbcSuiteId,
    focusCategories: CategoryId[] = [],
    targetDimensionId: string | null = null,
  ): void {
    const focusChanged =
      focusCategories.length !== this.focusCategories.length ||
      focusCategories.some((c, i) => c !== this.focusCategories[i]);
    if (
      this.suiteId !== suiteId ||
      focusChanged ||
      this.targetDimensionId !== targetDimensionId
    ) {
      this.suiteId = suiteId;
      this.focusCategories = [...focusCategories];
      this.targetDimensionId = targetDimensionId;
      this.reset();
    }
  }

  getSuite(): AbcSuiteId {
    return this.suiteId;
  }

  getDimensionId(): string | null {
    return this.targetDimensionId;
  }

  reset(slotId?: AbcSlotId): void {
    if (slotId) {
      this.acc[slotId] = emptyAcc();
      return;
    }
    this.acc = { A: emptyAcc(), B: emptyAcc(), C: emptyAcc() };
  }

  recordFrame(slotId: AbcSlotId, frame: SpatialFrame, latencyMs: number): AbcMethodMetrics {
    const a = this.acc[slotId];
    const ts = frame.timestampMs || 0;
    const prevTsMs = a.lastTsMs;
    if (a.firstTsMs === null) a.firstTsMs = ts;
    a.lastTsMs = ts;
    a.frames += 1;

    const detected = this.isDetectedForSuite(frame);
    if (detected) a.detectedFrames += 1;

    if (Number.isFinite(latencyMs) && latencyMs >= 0) {
      a.latencies.push(latencyMs);
      if (a.latencies.length > 240) a.latencies.shift();
    }

    // Universal pointer second-difference RMS jitter (1080p normalized)
    const ptr = frame.controls.pointer;
    if (frame.controls.active && ptr) {
      const cur = { x: ptr.x * 1920, y: ptr.y * 1080 };
      if (a.pPrev2 && a.pPrev1) {
        const jump1 = Math.hypot(a.pPrev1.x - a.pPrev2.x, a.pPrev1.y - a.pPrev2.y);
        const jump2 = Math.hypot(cur.x - a.pPrev1.x, cur.y - a.pPrev1.y);
        if (jump1 < 180 && jump2 < 180) {
          const ax = cur.x - 2 * a.pPrev1.x + a.pPrev2.x;
          const ay = cur.y - 2 * a.pPrev1.y + a.pPrev2.y;
          a.jitterSqSum += ax * ax + ay * ay;
          a.jitterSamples += 1;
        }
      }
      a.pPrev2 = a.pPrev1;
      a.pPrev1 = cur;
    } else {
      a.pPrev2 = null;
      a.pPrev1 = null;
    }

    if (a.lastTapSeq !== null && frame.controls.primaryTapSeq > a.lastTapSeq) {
      a.pinchCount += frame.controls.primaryTapSeq - a.lastTapSeq;
    }
    a.lastTapSeq = frame.controls.primaryTapSeq;

    // 1. Pose / Mocap metrics: bone-length invariance + foot-skate
    const primaryPose = frame.pose ?? frame.poses?.[0] ?? null;
    if (primaryPose && primaryPose.landmarks.length > 0) {
      const bones = extractPoseBoneLengths(primaryPose);
      for (const [k, len] of Object.entries(bones)) {
        a.boneSum[k] = (a.boneSum[k] ?? 0) + len;
        a.boneSqSum[k] = (a.boneSqSum[k] ?? 0) + len * len;
        a.boneCount[k] = (a.boneCount[k] ?? 0) + 1;
      }
      const visVals = primaryPose.landmarks.map((l) => l.visibility ?? 1);
      a.jointVisSum += visVals.reduce((s, v) => s + v, 0) / visVals.length;
      a.jointVisSamples += 1;

      const feet = extractFootPoints(primaryPose);
      if (feet.length > 0 && a.prevFeet && a.prevFeet.length === feet.length) {
        let step = 0;
        for (let i = 0; i < feet.length; i++) {
          step += Math.hypot((feet[i].x - a.prevFeet[i].x) * 1920, (feet[i].y - a.prevFeet[i].y) * 1080);
        }
        a.footSkateSum += step / feet.length;
        a.footSkateSamples += 1;
      }
      a.prevFeet = feet.length > 0 ? feet : null;
      const hasNativeRot = Boolean(
        frame.avatar?.hasNativeRotations ||
          primaryPose.rigFormat === "arkit-91" ||
          primaryPose.rigFormat === "smplx" ||
          (primaryPose.localQuats && primaryPose.localQuats.length > 0) ||
          (primaryPose.boneQuats && Object.keys(primaryPose.boneQuats).length > 0) ||
          (primaryPose.jointRotations && primaryPose.jointRotations.length > 0),
      );
      if (hasNativeRot) a.nativeRotFrames += 1;
    }
    if (frame.avatar && Number.isFinite(frame.avatar.footSkateMmPerSec)) {
      a.avatarFootSkateMmSum += Math.max(0, frame.avatar.footSkateMmPerSec);
      a.avatarFootSkateSamples += 1;
    }

    // 2. Multi-Subject MOT / Operator Lock metrics
    const subs = frame.subjects ?? [];
    if (subs.length > a.maxSubjectsSeen) a.maxSubjectsSeen = subs.length;
    if (subs.length > 0) {
      const curIds = new Set(subs.map((s) => s.trackId));
      if (a.prevSubjectIds.size > 0 && curIds.size === a.prevSubjectIds.size) {
        for (const id of curIds) {
          if (!a.prevSubjectIds.has(id)) a.idSwitchCount += 1;
        }
      }
      a.prevSubjectIds = curIds;
      const primId = frame.primarySubjectId ?? subs.find((s) => s.isPrimaryOperator)?.trackId ?? null;
      if (primId && primId === a.prevPrimaryId) a.operatorLockHoldFrames += 1;
      a.prevPrimaryId = primId;
    }

    // 3. Segmentation & Hair Alpha Matting metrics
    const segGrid = frame.segmentation?.gridBase64 || frame.instanceMasks?.alphaBase64 || frame.instanceMasks?.idMapBase64;
    if (segGrid) {
      const bytes = decodeUint8Base64(segGrid);
      if (bytes.length > 0) {
        if (a.prevMaskBytes && a.prevMaskBytes.length === bytes.length) {
          let inter = 0;
          let union = 0;
          for (let i = 0; i < bytes.length; i += 2) {
            const p = a.prevMaskBytes[i] > 64;
            const c = bytes[i] > 64;
            if (p && c) inter += 1;
            if (p || c) union += 1;
          }
          if (union > 0) {
            a.maskIouSum += inter / union;
            a.maskIouSamples += 1;
          }
        }
        a.prevMaskBytes = bytes;

        // Soft alpha matte exhibits rich intermediate values (20..235) along hair/edge contours
        let softEdges = 0;
        let fgCount = 0;
        for (let i = 0; i < bytes.length; i += 2) {
          if (bytes[i] > 20) fgCount += 1;
          if (bytes[i] > 18 && bytes[i] < 236) softEdges += 1;
        }
        const softRatio = fgCount > 10 ? Math.min(1, (softEdges / fgCount) * 3.5) : 0;
        a.alphaMidSum += frame.segmentation?.isAlphaMatte ? Math.max(0.65, softRatio) : softRatio;
        a.alphaMidSamples += 1;
      }
      const instCnt = frame.instanceMasks?.instances.length ?? frame.segmentation?.instanceCount ?? 0;
      if (instCnt > a.maxInstances) a.maxInstances = instCnt;
    }

    // 4. Depth metrics: temporal anti-flicker & dynamic range
    if (frame.depth?.gridBase64) {
      const bytes = decodeUint8Base64(frame.depth.gridBase64);
      if (bytes.length > 0) {
        if (a.prevDepthBytes && a.prevDepthBytes.length === bytes.length) {
          let sq = 0;
          let cnt = 0;
          for (let i = 0; i < bytes.length; i += 4) {
            const d = bytes[i] - a.prevDepthBytes[i];
            sq += d * d;
            cnt += 1;
          }
          if (cnt > 0) {
            a.depthFlickerSum += Math.sqrt(sq / cnt);
            a.depthFlickerSamples += 1;
          }
        }
        a.prevDepthBytes = bytes;
        let lo = 255;
        let hi = 0;
        for (let i = 0; i < bytes.length; i += 4) {
          if (bytes[i] < lo) lo = bytes[i];
          if (bytes[i] > hi) hi = bytes[i];
        }
        a.depthRangeSum += (hi - lo) / 255;
        a.depthRangeSamples += 1;
      }
      if (frame.depth.mode === "metric") a.sawMetricDepth = true;
    }

    // 5. Face & Gaze metrics (Zero-Trust: prefer explicit `supportedBlendshapes.length` over proxy keys!)
    if (frame.face) {
      if (Math.abs(frame.face.yawDeg) >= 35) a.wideAngleFrames += 1;
      const bCnt =
        frame.face.supportedBlendshapes && frame.face.supportedBlendshapes.length > 0
          ? frame.face.supportedBlendshapes.length
          : frame.face.blendshapes
            ? Object.keys(frame.face.blendshapes).length
            : 0;
      if (bCnt > a.maxBlendshapes) a.maxBlendshapes = bCnt;
      if (frame.face.gaze) {
        const curG = { yaw: frame.face.gaze.yawDeg, pitch: frame.face.gaze.pitchDeg };
        if (a.prevGaze) {
          const dy = curG.yaw - a.prevGaze.yaw;
          const dp = curG.pitch - a.prevGaze.pitch;
          a.gazeDeltaSqSum += dy * dy + dp * dp;
          a.gazeSamples += 1;
        }
        a.prevGaze = curG;
      }
    }

    // 6. Objects & 6DoF metrics
    const objs = frame.objects ?? [];
    const fids = frame.semantics?.fiducials ?? [];
    const totalObjs = objs.length + fids.length;
    a.objectsSum += totalObjs;
    if (objs.some((o) => Boolean(o.pose6DoF)) || fids.some((f) => Boolean(f.pose6DoF))) {
      a.saw6DoF = true;
    }
    if (totalObjs > 0) {
      const lbls = new Set([...objs.map((o) => o.label), ...fids.map((f) => `${f.family}:${f.id}`)]);
      if (a.prevObjLabels.size > 0) {
        let shared = 0;
        for (const l of lbls) if (a.prevObjLabels.has(l)) shared += 1;
        a.objOverlapSum += shared / Math.max(lbls.size, a.prevObjLabels.size);
        a.objOverlapSamples += 1;
      }
      a.prevObjLabels = lbls;
    }

    // 7. Motion & Point Tracking metrics
    if (frame.trackedPoints.length > 0) {
      const ids = new Set(frame.trackedPoints.map((p) => p.id));
      if (a.prevPointIds.size > 0) {
        let kept = 0;
        for (const id of ids) if (a.prevPointIds.has(id)) kept += 1;
        a.pointSurvivalSum += kept / a.prevPointIds.size;
        a.pointSurvivalSamples += 1;
      }
      a.prevPointIds = ids;
    }
    if (frame.motionFlow) {
      a.flowMagSum += frame.motionFlow.magnitude;
      a.flowSamples += 1;
    }

    // 8. Geometry / Edges / Calibration metrics
    if (frame.lines.length > 0 || frame.edges) {
      if (a.lineCountPrev !== null) {
        const diff = Math.abs(frame.lines.length - a.lineCountPrev);
        a.lineStabSum += Math.max(0, 1 - diff / Math.max(4, a.lineCountPrev));
        a.lineStabSamples += 1;
      }
      a.lineCountPrev = frame.lines.length;
      if (frame.edges) {
        a.edgeDensitySum += frame.edges.density;
        a.edgeDensitySamples += 1;
      }
    }
    if (frame.calibration3d) a.sawGravityCal = true;

    // 9. Semantics / Audio / Preprocess
    if (frame.semantics && ((frame.semantics.ocrBlocks?.length ?? 0) > 0 || frame.semantics.caption || frame.semantics.vlmAnswer)) {
      a.ocrWordFrames += 1;
    }
    if (frame.audio?.activeSpeakerTrackId || frame.audio?.vadActive) {
      a.speakerFrames += 1;
    }
    if (frame.preprocess) {
      a.addedPreprocMsSum += frame.preprocess.addedLatencyMs;
      a.addedPreprocSamples += 1;
      if (frame.preprocess.boostApplied) a.darkBoostFrames += 1;
    }

    // 10. Stacked fast-lane starvation + Zero-Trust verification accounting
    const rsMap = frame.routingStatus ?? {};
    const rsValues = Object.values(rsMap);
    if (rsValues.some((r) => r.state === "fallback" || r.state === "unavailable")) {
      a.fallbackFrames += 1;
    } else if (rsValues.some((r) => r.state === "live") || detected) {
      a.verifiedFrames += 1;
    }
    if (prevTsMs !== null && ts - prevTsMs > 55) {
      // Frame gap > 55ms (< 18 fps) indicates fast-lane starvation under stacked load
      a.starvedFrames += 1;
    }

    // 11. Dimension-specialized observables (zero-trust live signalPaths hit rate!)
    if (frame.hands.some((h) => Boolean(h.worldLandmarks && h.worldLandmarks.length >= 21))) {
      a.worldHandsFrames += 1;
    }
    if (frame.normals?.rgbBase64) a.depthNormalsFrames += 1;
    if (frame.segmentation?.foregroundRgbBase64) a.cleanFgrFrames += 1;
    if (frame.motionFlow && (frame.motionFlow.divergence != null || frame.motionFlow.curl != null)) {
      a.flowPhysicsFrames += 1;
    }
    if ((frame.semantics?.sceneTags?.length ?? 0) > 0) a.sceneTagsFrames += 1;
    if (this.targetDimensionId) {
      const dimDef = getDimensionById(this.targetDimensionId);
      if (dimDef && dimDef.signalPaths.length > 0) {
        let hits = 0;
        for (const p of dimDef.signalPaths) {
          const val = readFrameSignalPath(frame, p);
          if (val !== null && val !== undefined && (!Array.isArray(val) || val.length > 0)) {
            hits += 1;
          }
        }
        a.dimSignalHitSum += hits / dimDef.signalPaths.length;
        a.dimSignalSamples += 1;
      }
    }

    const focusMod: CategoryId =
      this.focusCategories[0] ?? (this.suiteId === "pipeline" ? "hands" : this.suiteId);
    const eng =
      frame.activeEngines[focusMod] ??
      frame.activeEngines.hands ??
      frame.activeEngines.pose ??
      frame.activeEngines.geometry;
    if (eng) {
      a.activeEngineLabel = eng.includes(":") ? eng.split(":")[1] : eng;
    }

    return this.getMetrics(slotId);
  }

  private isDetectedForSuite(frame: SpatialFrame): boolean {
    if (this.focusCategories.length > 0 && this.suiteId === "pipeline") {
      return this.focusCategories.some((cat) => {
        if (frame.customOutputs && frame.customOutputs[cat]) return true;
        if (frame.routingStatus?.[cat]?.state === "live") return true;
        if (frame.activeEngines[cat]) return true;
        return false;
      });
    }
    switch (this.suiteId) {
      case "pose":
        return Boolean(frame.pose || (frame.poses && frame.poses.length > 0));
      case "subjects":
        return Boolean((frame.subjects && frame.subjects.length > 0) || frame.hands.length > 0 || frame.pose);
      case "segmentation":
        return Boolean(frame.segmentation || frame.instanceMasks || frame.bodyParts);
      case "depth":
        return Boolean(frame.depth);
      case "face":
        return Boolean(frame.face || (frame.faces && frame.faces.length > 0));
      case "objects":
        return Boolean((frame.objects && frame.objects.length > 0) || (frame.semantics?.fiducials && frame.semantics.fiducials.length > 0));
      case "motion":
        return Boolean(frame.motionFlow || frame.trackedPoints.length > 0);
      case "geometry":
        return Boolean(frame.lines.length > 0 || frame.edges || frame.calibration3d);
      case "semantics":
        return Boolean(
          frame.semantics &&
            ((frame.semantics.ocrBlocks?.length ?? 0) > 0 ||
              frame.semantics.caption ||
              frame.semantics.vlmAnswer),
        );
      case "audio":
        return Boolean(frame.audio);
      case "preprocess":
        return Boolean(frame.hands.length > 0 || frame.pose || frame.face || frame.preprocess);
      default: {
        const scorer = getCategoryScorer(this.suiteId);
        if (scorer) return scorer.hasData(frame);
        if (frame.customOutputs && Object.keys(frame.customOutputs).length > 0) return true;
        return frame.hands.length > 0 || frame.pose !== null || frame.face !== null || frame.lines.length > 0;
      }
    }
  }

  getMetrics(slotId: AbcSlotId): AbcMethodMetrics {
    const a = this.acc[slotId];
    if (a.frames === 0) return createEmptyMethodMetrics(slotId, this.suiteId);
    const durationSec =
      a.firstTsMs !== null && a.lastTsMs !== null && a.lastTsMs > a.firstTsMs
        ? (a.lastTsMs - a.firstTsMs) / 1000
        : a.frames / 30;
    const avgFps = durationSec > 0.05 ? Math.min(120, Math.round((a.frames / durationSec) * 10) / 10) : 0;

    let avgLatencyMs = 0;
    let p95LatencyMs = 0;
    if (a.latencies.length > 0) {
      const sorted = [...a.latencies].sort((x, y) => x - y);
      avgLatencyMs = Number((sorted.reduce((s, v) => s + v, 0) / sorted.length).toFixed(1));
      p95LatencyMs = Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))].toFixed(1));
    }

    const pointerJitterPx =
      a.jitterSamples > 0
        ? Number(Math.sqrt(a.jitterSqSum / a.jitterSamples).toFixed(2))
        : 0;
    const detectionRatePct = Math.round((a.detectedFrames / a.frames) * 100);

    // Compute bone-length coefficient of variation (%)
    let boneCvSum = 0;
    let boneKeys = 0;
    for (const k of Object.keys(a.boneCount)) {
      const n = a.boneCount[k];
      if (n < 4) continue;
      const mean = a.boneSum[k] / n;
      if (mean <= 1e-4) continue;
      const variance = Math.max(0, a.boneSqSum[k] / n - mean * mean);
      boneCvSum += (Math.sqrt(variance) / mean) * 100;
      boneKeys += 1;
    }

    const domainMetrics: AbcDomainMetrics = {
      boneLengthVariancePct: boneKeys > 0 ? Number((boneCvSum / boneKeys).toFixed(1)) : null,
      footSkatePx: a.footSkateSamples > 0 ? Number((a.footSkateSum / a.footSkateSamples).toFixed(1)) : null,
      footSkateMmPerSec:
        a.avatarFootSkateSamples > 0
          ? Number((a.avatarFootSkateMmSum / a.avatarFootSkateSamples).toFixed(1))
          : null,
      hasNativeRotations: a.nativeRotFrames > 0 ? true : a.frames > 0 ? false : null,
      jointVisibilityPct: a.jointVisSamples > 0 ? Math.round((a.jointVisSum / a.jointVisSamples) * 100) : null,
      multiPersonCount: a.maxSubjectsSeen || null,
      idSwitches: a.maxSubjectsSeen > 0 ? a.idSwitchCount : null,
      operatorLockStabilityPct: a.frames > 1 ? Math.round((a.operatorLockHoldFrames / Math.max(1, a.frames - 1)) * 100) : null,
      maskTemporalIou: a.maskIouSamples > 0 ? Number((a.maskIouSum / a.maskIouSamples).toFixed(2)) : null,
      alphaEdgeSharpness: a.alphaMidSamples > 0 ? Number((a.alphaMidSum / a.alphaMidSamples).toFixed(2)) : null,
      instanceCount: a.maxInstances || null,
      depthTemporalFlicker: a.depthFlickerSamples > 0 ? Number((a.depthFlickerSum / a.depthFlickerSamples).toFixed(1)) : null,
      depthDynamicRange: a.depthRangeSamples > 0 ? Number((a.depthRangeSum / a.depthRangeSamples).toFixed(2)) : null,
      isMetricDepth: a.sawMetricDepth || null,
      gazeJitterDeg: a.gazeSamples > 0 ? Number(Math.sqrt(a.gazeDeltaSqSum / a.gazeSamples).toFixed(2)) : null,
      wideAngleLockPct: a.frames > 0 && a.wideAngleFrames > 0 ? Math.round((a.wideAngleFrames / a.frames) * 100) : null,
      blendshapeCount: a.maxBlendshapes || null,
      objectsPerFrame: a.frames > 0 ? Number((a.objectsSum / a.frames).toFixed(1)) : null,
      labelStabilityPct: a.objOverlapSamples > 0 ? Math.round((a.objOverlapSum / a.objOverlapSamples) * 100) : null,
      has6DoF: a.saw6DoF || null,
      pointSurvivalPct: a.pointSurvivalSamples > 0 ? Math.round((a.pointSurvivalSum / a.pointSurvivalSamples) * 100) : null,
      flowSmoothness: a.flowSamples > 0 ? Number((a.flowMagSum / a.flowSamples).toFixed(3)) : null,
      lineStabilityPct: a.lineStabSamples > 0 ? Math.round((a.lineStabSum / a.lineStabSamples) * 100) : null,
      edgeDensity: a.edgeDensitySamples > 0 ? Number((a.edgeDensitySum / a.edgeDensitySamples).toFixed(3)) : null,
      hasGravityCal: a.sawGravityCal || null,
      ttftMs: avgLatencyMs || null,
      ocrWordStabilityPct: a.frames > 0 ? Math.round((a.ocrWordFrames / a.frames) * 100) : null,
      speakerLockPct: a.frames > 0 ? Math.round((a.speakerFrames / a.frames) * 100) : null,
      vadLatencyMs: avgLatencyMs || null,
      addedLatencyMs: a.addedPreprocSamples > 0 ? Number((a.addedPreprocMsSum / a.addedPreprocSamples).toFixed(2)) : null,
      lowLightLockLiftPct: a.darkBoostFrames > 0 ? detectionRatePct : null,
      fastLaneStarvationPct: a.frames > 1 ? Math.round((a.starvedFrames / (a.frames - 1)) * 100) : 0,
      verifiedFramePct: a.frames > 0 ? Math.round((a.verifiedFrames / a.frames) * 100) : 0,
      fallbackFrames: a.fallbackFrames,
    };

    const rawScore = computeCompositeScore({
      suiteId: this.suiteId,
      frames: a.frames,
      avgFps,
      avgLatencyMs,
      pointerJitterPx,
      hasJitterSamples: a.jitterSamples > 0,
      detectionRatePct,
      domain: domainMetrics,
      dim: this.targetDimensionId
        ? {
            targetDimensionId: this.targetDimensionId,
            dimCoverageRatio: a.dimSignalSamples > 0 ? a.dimSignalHitSum / a.dimSignalSamples : null,
            worldHandsRatio: a.frames > 0 ? a.worldHandsFrames / a.frames : 0,
            depthNormalsRatio: a.frames > 0 ? a.depthNormalsFrames / a.frames : 0,
            cleanFgrRatio: a.frames > 0 ? a.cleanFgrFrames / a.frames : 0,
            flowPhysicsRatio: a.frames > 0 ? a.flowPhysicsFrames / a.frames : 0,
            sceneTagsRatio: a.frames > 0 ? a.sceneTagsFrames / a.frames : 0,
            nativeRotRatio: a.frames > 0 ? a.nativeRotFrames / a.frames : 0,
          }
        : undefined,
    });
    // Zero-Trust penalty: contenders that silently fall back or starve fast-lane lose points honestly
    const fallbackPenalty = a.frames > 0 ? Math.round((a.fallbackFrames / a.frames) * 28) : 0;
    const starvationPenalty =
      this.suiteId === "pipeline" && (domainMetrics.fastLaneStarvationPct ?? 0) > 15
        ? Math.min(20, Math.round(((domainMetrics.fastLaneStarvationPct ?? 0) - 15) * 0.4))
        : 0;
    const score = Math.max(0, rawScore - fallbackPenalty - starvationPenalty);

    return {
      id: slotId,
      suiteId: this.suiteId,
      frames: a.frames,
      durationSec: Number(durationSec.toFixed(1)),
      avgFps,
      avgLatencyMs,
      p95LatencyMs,
      pointerJitterPx,
      detectionRatePct,
      pinchCount: a.pinchCount,
      activeEngineLabel: a.activeEngineLabel,
      score,
      domainMetrics,
    };
  }

  snapshot(): Record<AbcSlotId, AbcMethodMetrics> {
    return {
      A: this.getMetrics("A"),
      B: this.getMetrics("B"),
      C: this.getMetrics("C"),
    };
  }
}

export function pickAbcWinner(
  metrics: Record<AbcSlotId, AbcMethodMetrics>,
  targetDimensionId?: string | null,
): { winnerId: AbcSlotId; reason: string } | null {
  const evaluated = ABC_SLOTS.map((id) => metrics[id]).filter(
    (m) => m.frames >= 8 && m.detectionRatePct > 0 && m.score > 0,
  );
  if (evaluated.length === 0) return null;
  evaluated.sort((a, b) => b.score - a.score || a.pointerJitterPx - b.pointerJitterPx);
  const top = evaluated[0];
  const reasons: string[] = [];
  if (targetDimensionId === "face:expressions-52" && top.domainMetrics?.blendshapeCount != null) {
    reasons.push(`${top.domainMetrics.blendshapeCount}/52 blendshapes`);
  } else if (targetDimensionId === "face:eye-gaze" && top.domainMetrics?.gazeJitterDeg != null) {
    reasons.push(`gaze jitter ${top.domainMetrics.gazeJitterDeg}°`);
  } else if (targetDimensionId === "objects:6dof-wand" && top.domainMetrics?.has6DoF) {
    reasons.push("6DoF pose");
  } else if (targetDimensionId === "segmentation:alpha-fx" && top.domainMetrics?.alphaEdgeSharpness != null) {
    reasons.push(`alpha edge ${top.domainMetrics.alphaEdgeSharpness}`);
  } else if (targetDimensionId === "depth:slice-normals" && top.domainMetrics?.depthDynamicRange != null) {
    reasons.push(`dyn range ${top.domainMetrics.depthDynamicRange}`);
  } else if (targetDimensionId === "pose:avatar-3d") {
    if (top.domainMetrics?.footSkateMmPerSec != null) {
      reasons.push(`foot skate ${top.domainMetrics.footSkateMmPerSec} mm/s`);
    }
    if (top.domainMetrics?.hasNativeRotations) {
      reasons.push("native 6DoF quats");
    }
  }
  if (top.domainMetrics?.boneLengthVariancePct != null && top.suiteId === "pose") {
    reasons.push(`bone var ${top.domainMetrics.boneLengthVariancePct}%`);
  }
  if (top.domainMetrics?.maskTemporalIou != null && top.suiteId === "segmentation") {
    reasons.push(`IoU ${top.domainMetrics.maskTemporalIou}`);
  }
  if (top.domainMetrics?.depthTemporalFlicker != null && top.suiteId === "depth") {
    reasons.push(`flicker ${top.domainMetrics.depthTemporalFlicker}`);
  }
  if (top.domainMetrics?.idSwitches != null && top.suiteId === "subjects") {
    reasons.push(`${top.domainMetrics.idSwitches} ID switches`);
  }
  if (top.pointerJitterPx > 0 && top.pointerJitterPx <= 3.5) {
    reasons.push(`lowest jitter (${top.pointerJitterPx.toFixed(1)} px)`);
  }
  if (top.avgLatencyMs <= 12) reasons.push(`fast ${top.avgLatencyMs.toFixed(1)} ms`);
  if (top.detectionRatePct >= 90) reasons.push(`${top.detectionRatePct}% lock`);
  return {
    winnerId: top.id,
    reason: reasons.length > 0 ? reasons.join(" · ") : `Score ${top.score}/100`,
  };
}

/**
 * Generates a portable Markdown & JSON Evaluation Scorecard for sharing or
 * promoting A/B/C findings into Product Defaults.
 */
export function buildEvaluationScorecardMarkdown(params: {
  suiteId: AbcSuiteId;
  scenarioLabel: string;
  methods: Record<AbcSlotId, AbcMethodProfile>;
  metrics: Record<AbcSlotId, AbcMethodMetrics>;
}): string {
  const suite = ABC_SUITES[params.suiteId];
  const win = pickAbcWinner(params.metrics);
  const rows = ABC_SLOTS.map((slot) => {
    const m = params.methods[slot];
    const r = params.metrics[slot];
    return `| **${slot}** (${m.name}) | ${r.activeEngineLabel} | ${r.avgFps} | ${r.avgLatencyMs} ms (p95 ${r.p95LatencyMs}) | ${r.detectionRatePct}% | **${r.score}/100** |`;
  });
  return [
    `# Spatial Perception A/B/C Scorecard — ${suite.title}`,
    `- **Scenario**: ${params.scenarioLabel}`,
    `- **Evaluated At**: ${new Date().toISOString()}`,
    win ? `- **Winner**: Method **${win.winnerId}** (${params.methods[win.winnerId].name}) — ${win.reason}` : `- **Winner**: Pending evaluation`,
    ``,
    `| Slot | Engine | FPS | Latency | Lock | Score |`,
    `| :--- | :--- | :-: | :-: | :-: | :-: |`,
    ...rows,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Registry-Driven Solo Category & Stacked Situation Compare Suite Builders
// ---------------------------------------------------------------------------

export interface DynamicCompareSuite {
  id: string;
  kind: "solo" | "stacked";
  title: string;
  subtitle: string;
  targetCategoryId?: CategoryId;
  targetDimensionId?: string;
  targetStackId?: string;
  suiteId: AbcSuiteId;
  recommendedScenario: Exclude<RecordedScenarioId, "captured" | "uploaded">;
  methods: Record<AbcSlotId, AbcMethodProfile>;
}

/**
 * Dynamically builds an A/B/C comparison suite for ANY built-in or custom registered category
 * directly from the live Perception Registry & catalog — optionally focused on a specific
 * `CapabilityDimensionDef` (ranking native contenders first!).
 */
export function buildSoloCompareSuite(
  categoryId: CategoryId,
  catalog: readonly RouterEngineDescriptor[],
  dimensionId?: string,
): DynamicCompareSuite {
  const builtin = (ABC_SUITES as Record<string, AbcSuiteDefinition | undefined>)[categoryId];
  const catMeta = getCategory(categoryId);
  const dim = dimensionId ? getDimensionById(dimensionId) : undefined;
  const available = getModelsForCategory(categoryId, catalog, { includeExternalIngest: false });

  // When a specific dimension is requested, sort models with `native` support first!
  if (dim && available.length > 0) {
    const rankOf = (m: RouterEngineDescriptor): number => {
      const sup = getModelDimensionSupport(m.id, dim.id, catalog);
      const supScore = sup === "native" ? 0 : sup === "derived" ? 1 : 2;
      return supScore * 10 + (m.available ? 0 : 5);
    };
    const sorted = [...available].sort((a, b) => rankOf(a) - rankOf(b));
    const pick = (idx: number) => sorted[idx] ?? sorted[0];
    const mkDim = (slot: AbcSlotId, idx: number, smoothing: SmoothingProfileId): AbcMethodProfile => {
      const desc = pick(idx);
      const mid = desc?.id ?? `external:${categoryId}`;
      const sup = getModelDimensionSupport(mid, dim.id, catalog);
      const supTag = sup === "native" ? "Native" : sup === "derived" ? "Proxy" : "Unsupported";
      return makeProfile(
        slot,
        builtin?.id ?? "pipeline",
        desc ? getModelDisplayName(desc.id, catalog) : `${catMeta?.name ?? categoryId} ${slot}`,
        `${supTag} for ${dim.shortLabel} · ${desc?.plainNote ?? desc?.notes ?? ""}`.trim(),
        {
          engines: { [categoryId]: mid } as Partial<Record<ModalityId, string>>,
          smoothingProfile: smoothing,
        },
      );
    };
    return {
      id: `solo:${categoryId}:${dim.id}`,
      kind: "solo",
      title: `${catMeta?.name ?? categoryId} — ${dim.label}`,
      subtitle: dim.tagline,
      targetCategoryId: categoryId,
      targetDimensionId: dim.id,
      suiteId: builtin?.id ?? "pipeline",
      recommendedScenario: builtin?.recommendedScenario ?? "viewport-navigation",
      methods: {
        A: mkDim("A", 0, "balanced"),
        B: mkDim("B", 1, "snappy"),
        C: mkDim("C", 2, "cinema"),
      },
    };
  }

  if (builtin) {
    return {
      id: `solo:${categoryId}`,
      kind: "solo",
      title: catMeta?.name ?? builtin.title,
      subtitle: builtin.description,
      targetCategoryId: categoryId,
      suiteId: builtin.id,
      recommendedScenario: builtin.recommendedScenario,
      methods: builtin.methods,
    };
  }

  const pick = (idx: number) => available[idx] ?? available[0];
  const mk = (slot: AbcSlotId, idx: number, smoothing: SmoothingProfileId): AbcMethodProfile => {
    const desc = pick(idx);
    const mid = desc?.id ?? `external:${categoryId}`;
    return makeProfile(
      slot,
      "pipeline",
      desc ? getModelDisplayName(desc.id, catalog) : `${catMeta?.name ?? categoryId} ${slot}`,
      desc?.plainNote ?? desc?.notes ?? `Custom ${categoryId} contender`,
      {
        engines: { [categoryId]: mid } as Partial<Record<ModalityId, string>>,
        smoothingProfile: smoothing,
      },
    );
  };

  return {
    id: `solo:${categoryId}`,
    kind: "solo",
    title: catMeta?.name ?? categoryId,
    subtitle: catMeta?.tagline ?? `Compare models registered under ${categoryId}`,
    targetCategoryId: categoryId,
    suiteId: "pipeline",
    recommendedScenario: "viewport-navigation",
    methods: {
      A: mk("A", 0, "balanced"),
      B: mk("B", 1, "snappy"),
      C: mk("C", 2, "cinema"),
    },
  };
}

/**
 * Builds a true Multi-Category Stacked Situation A/B/C suite comparing 3 complete
 * multi-model stacks (Current Default Stack vs Fast-Lane / ANE Stack vs Max-Precision Stack).
 */
export function buildStackCompareSuite(
  stack: StackedSituationDefault,
  defaults: SpatialDefaultsState,
  catalog: readonly RouterEngineDescriptor[],
): DynamicCompareSuite {
  const currentEngines: Record<string, string> = {};
  const fastEngines: Record<string, string> = {};
  const precisionEngines: Record<string, string> = {};

  for (const cat of stack.categories) {
    const models = getModelsForCategory(cat, catalog);
    const cur = resolveModelForStack(defaults, stack.id, cat).modelId || models[0]?.id;
    if (cur) currentEngines[cat] = cur;

    const fastPick =
      models.find((m) => m.available && m.lane === "fast-60hz" && m.location === "backend") ??
      models.find((m) => m.available && m.location === "browser") ??
      models[0];
    if (fastPick) fastEngines[cat] = fastPick.id;

    const precPick =
      models.find((m) => m.available && m.location === "backend" && m.lane !== "fast-60hz") ??
      models.find((m) => m.available && m.location === "backend") ??
      models[models.length - 1];
    if (precPick) precisionEngines[cat] = precPick.id;
  }

  return {
    id: `stack:${stack.id}`,
    kind: "stacked",
    title: stack.name,
    subtitle: `${stack.categories.length} categories stacked · measures combined FPS, fast-lane starvation & jitter`,
    targetStackId: stack.id,
    suiteId: "pipeline",
    recommendedScenario: "viewport-navigation",
    methods: {
      A: makeProfile("A", "pipeline", "Current Default Stack", "Active Tier-1/Tier-2 stack models", {
        engines: currentEngines,
        smoothingProfile: "balanced",
      }),
      B: makeProfile("B", "pipeline", "Fast-Lane / ANE Stack", "Lowest-latency 60Hz models across all categories", {
        engines: fastEngines,
        smoothingProfile: "snappy",
        kinematicFilter: "kalman-ca-predictive",
      }),
      C: makeProfile("C", "pipeline", "Max-Precision Stack", "Highest-fidelity neural models across lanes", {
        engines: precisionEngines,
        smoothingProfile: "cinema",
        kinematicFilter: "ik-bone-constrained",
      }),
    },
  };
}

/**
 * Builds a live Stacked A/B/C comparison suite directly from the user's current Sandbox stack!
 */
export function buildSandboxStackCompareSuite(params: {
  categories: CategoryId[];
  selectedModels: Partial<Record<CategoryId, string>>;
  defaults: SpatialDefaultsState;
  catalog: readonly RouterEngineDescriptor[];
}): DynamicCompareSuite {
  const cats: CategoryId[] = params.categories.length > 0 ? params.categories : ["hands"];
  const syntheticStack: StackedSituationDefault = {
    id: "__sandbox__",
    name: "Current Sandbox Stack",
    purpose: "Live custom stack assembled in Sandbox",
    tagline: cats.join(" + "),
    categories: cats,
    modelOverrides: params.selectedModels,
    actionBindings: {},
    interactionConfig: {
      pointerMapping: "comfort-box",
      comfortBox: { left: 0.16, right: 0.84, top: 0.16, bottom: 0.78 },
      restZoneBottomY: 0.88,
      requirePalmFacing: false,
      bimanualGraceMs: 140,
      adaptiveIdleNeutral: true,
    },
    gymScenarioId: "stack-custom",
    builtIn: false,
  };
  const base = buildStackCompareSuite(syntheticStack, params.defaults, params.catalog);
  // Ensure Slot A reflects the exact Sandbox models the user currently selected
  const sandboxEngines: Record<string, string> = {};
  for (const cat of cats) {
    sandboxEngines[cat] =
      params.selectedModels[cat] ??
      params.defaults.categoryDefaults[cat] ??
      getModelsForCategory(cat, params.catalog)[0]?.id ??
      "browser:mediapipe-hands";
  }
  return {
    ...base,
    id: "stack:__sandbox__",
    targetStackId: "__sandbox__",
    methods: {
      ...base.methods,
      A: makeProfile("A", "pipeline", "Your Sandbox Stack", "Exact active Sandbox models", {
        engines: sandboxEngines,
        smoothingProfile: "balanced",
      }),
    },
  };
}
