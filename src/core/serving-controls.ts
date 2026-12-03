/**
 * Declarative Model Serving Controls & Ergonomic Action Shapers for @spatial-tracker/sdk.
 *
 * Pure TypeScript (zero React/WASM/host imports) so `@spatial-tracker/sdk/provider`
 * keeps its <1 KB root footprint while giving EVERY model category and continuous
 * gesture first-class, schema-driven tuning with verified `appliedParams` feedback.
 */

import type { CategoryId } from "../protocol";

// ---------------------------------------------------------------------------
// 1. Declarative Serving Control Schema (Per-Model / Per-Category)
// ---------------------------------------------------------------------------

export type ServingQualityPreset = "speed" | "balanced" | "precision";

export interface ServingControlOption {
  value: string | number;
  label: string;
}

export interface ServingControlSpec {
  readonly key: string;
  readonly label: string;
  readonly hint: string;
  readonly kind: "number" | "select" | "boolean";
  readonly defaultValue: number | string | boolean;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
  readonly options?: readonly ServingControlOption[];
  /** Optional allowlist of engine IDs (or prefixes ending with `*`). Omit to apply to all models in category. */
  readonly appliesTo?: readonly string[];
}

export type ModelParamsMap = Record<string, Record<string, unknown>>;

// ---------------------------------------------------------------------------
// 2. Ergonomic Action Shapers (Progressive Curves, Accel, Fixation Lock)
// ---------------------------------------------------------------------------

export type ZoomCurvePresetId = "fine" | "sky-telescope" | "deep-space" | "custom";
export type ZoomReferenceMode = "body-head" | "screen-span";

export interface ZoomCurveConfig {
  presetId: ZoomCurvePresetId;
  /** `body-head` scales pulls by live head/shoulder/hand size (distance-invariant!). */
  referenceMode: ZoomReferenceMode;
  /** Deadzone in reference units (head-widths or screen fraction) around engage span */
  deadzoneUnits: number;
  /** Zoom multiplier at small pull (0.45 head-widths / ~7cm wider than engage) */
  smallPullMult: number;
  /** Zoom multiplier at 1.0 head-width (~16cm wider) */
  headWidthMult: number;
  /** Zoom multiplier at 1.0 shoulder-width (~2.2 head-widths / ~36cm wider) */
  shoulderWidthMult: number;
  /** Zoom multiplier at wide-arm spread (~3.2 head-widths) */
  wideArmsMult: number;
  /** When true, releasing pinch holds current zoom so you can ratchet even deeper */
  releaseClutchHold: boolean;
}

export type PanCurvePresetId = "linear" | "precision-accel" | "fast-sweep";

export interface PanCurveConfig {
  presetId: PanCurvePresetId;
  baseGain: number;
  /** 0 = pure 1:1 linear; >0 adds trackpad-style velocity boost for fast sweeps */
  accelStrength: number;
  accelExponent: number;
  deadzone: number;
}

export interface GazeShaperConfig {
  /** Freeze micro-saccade jitter when eyes dwell; snap instantly on real saccade jumps */
  fixationLockEnabled: boolean;
  saccadeJumpThreshold: number;
  gainX: number;
  gainY: number;
  headSteerDeadzoneDeg: number;
  headSteerExponent: number;
}

export interface ActionShapersConfig {
  zoom: ZoomCurveConfig;
  pan: PanCurveConfig;
  gaze: GazeShaperConfig;
  depthPokeTrigger: number;
  walkDepthExponent: number;
}

export const ZOOM_CURVE_PRESETS: Record<
  Exclude<ZoomCurvePresetId, "custom">,
  ZoomCurveConfig
> = {
  fine: {
    presetId: "fine",
    referenceMode: "body-head",
    deadzoneUnits: 0.06,
    smallPullMult: 3,
    headWidthMult: 8,
    shoulderWidthMult: 20,
    wideArmsMult: 45,
    releaseClutchHold: true,
  },
  "sky-telescope": {
    presetId: "sky-telescope",
    referenceMode: "body-head",
    deadzoneUnits: 0.038,
    smallPullMult: 10,
    headWidthMult: 30,
    shoulderWidthMult: 100,
    wideArmsMult: 300,
    releaseClutchHold: true,
  },
  "deep-space": {
    presetId: "deep-space",
    referenceMode: "body-head",
    deadzoneUnits: 0.05,
    smallPullMult: 20,
    headWidthMult: 80,
    shoulderWidthMult: 300,
    wideArmsMult: 900,
    releaseClutchHold: true,
  },
};

export const PAN_CURVE_PRESETS: Record<PanCurvePresetId, PanCurveConfig> = {
  linear: {
    presetId: "linear",
    baseGain: 1.0,
    accelStrength: 0,
    accelExponent: 1.4,
    deadzone: 0.002,
  },
  "precision-accel": {
    presetId: "precision-accel",
    baseGain: 0.92,
    accelStrength: 1.15,
    accelExponent: 1.55,
    deadzone: 0.0015,
  },
  "fast-sweep": {
    presetId: "fast-sweep",
    baseGain: 1.25,
    accelStrength: 1.85,
    accelExponent: 1.45,
    deadzone: 0.001,
  },
};

export const DEFAULT_GAZE_SHAPER: GazeShaperConfig = {
  fixationLockEnabled: true,
  saccadeJumpThreshold: 0.11,
  gainX: 1.0,
  gainY: 1.0,
  headSteerDeadzoneDeg: 3.5,
  headSteerExponent: 1.4,
};

export const DEFAULT_ACTION_SHAPERS: ActionShapersConfig = {
  zoom: { ...ZOOM_CURVE_PRESETS["sky-telescope"] },
  pan: { ...PAN_CURVE_PRESETS["precision-accel"] },
  gaze: { ...DEFAULT_GAZE_SHAPER },
  depthPokeTrigger: 0.115,
  walkDepthExponent: 1.45,
};

export function mergeActionShapers(
  base: ActionShapersConfig = DEFAULT_ACTION_SHAPERS,
  patch?: Partial<ActionShapersConfig> | null,
): ActionShapersConfig {
  if (!patch) {
    return {
      zoom: { ...base.zoom },
      pan: { ...base.pan },
      gaze: { ...base.gaze },
      depthPokeTrigger: base.depthPokeTrigger,
      walkDepthExponent: base.walkDepthExponent,
    };
  }
  return {
    zoom: { ...base.zoom, ...(patch.zoom ?? {}) },
    pan: { ...base.pan, ...(patch.pan ?? {}) },
    gaze: { ...base.gaze, ...(patch.gaze ?? {}) },
    depthPokeTrigger: patch.depthPokeTrigger ?? base.depthPokeTrigger,
    walkDepthExponent: patch.walkDepthExponent ?? base.walkDepthExponent,
  };
}

// ---------------------------------------------------------------------------
// 3. Built-In Model Serving Control Schemas (2–4 Highest-Leverage Knobs Each)
// ---------------------------------------------------------------------------

export const BUILTIN_SERVING_CONTROLS: Record<string, readonly ServingControlSpec[]> = {
  hands: [
    {
      key: "maxHands",
      label: "Max Hands",
      hint: "2 hands in solo mode cuts ANE & MediaPipe latency significantly",
      kind: "select",
      defaultValue: 2,
      options: [
        { value: 2, label: "2 (Solo Fast)" },
        { value: 4, label: "4 (2 People)" },
        { value: 6, label: "6 (Multi-User)" },
      ],
    },
    {
      key: "minConfidence",
      label: "Detection Confidence",
      hint: "Lower catches fast/dim hands; higher rejects false positives",
      kind: "number",
      defaultValue: 0.55,
      min: 0.25,
      max: 0.85,
      step: 0.05,
      appliesTo: [
        "browser:mediapipe-hands",
        "browser:mediapipe-gesture",
        "backend:mediapipe-hands",
      ],
    },
    {
      key: "inputWidth",
      label: "Inference Width",
      hint: "Higher resolution sharpens distant finger articulation on local models",
      kind: "select",
      defaultValue: 512,
      options: [
        { value: 384, label: "384px (Speed)" },
        { value: 512, label: "512px (Balanced)" },
        { value: 640, label: "640px (Precision)" },
      ],
      appliesTo: ["backend:*"],
    },
  ],
  face: [
    {
      key: "inputWidth",
      label: "Inference Width",
      hint: "Higher resolution dramatically improves iris pupil gaze precision",
      kind: "select",
      defaultValue: 640,
      options: [
        { value: 448, label: "448px (Speed)" },
        { value: 640, label: "640px (Balanced)" },
        { value: 768, label: "768px (Crisp Iris)" },
      ],
      appliesTo: ["backend:*"],
    },
    {
      key: "maxFaces",
      label: "Max Faces",
      hint: "1 face focuses MediaPipe compute on the primary operator",
      kind: "select",
      defaultValue: 2,
      options: [
        { value: 1, label: "1 (Solo Fast)" },
        { value: 2, label: "2 Faces" },
        { value: 4, label: "4 Faces" },
      ],
      appliesTo: ["browser:mediapipe-face"],
    },
  ],
  pose: [
    {
      key: "ikSmoothing",
      label: "IK Bone & Foot-Lock Stabilizer",
      hint: "Enforces anatomical limb-length & Two-Bone IK foot pinning to eliminate skating",
      kind: "boolean",
      defaultValue: true,
    },
    {
      key: "device",
      label: "Accelerator",
      hint: "Use CoreML / Apple MPS GPU for real-time 25–60Hz 3D mocap",
      kind: "select",
      defaultValue: "auto",
      options: [
        { value: "auto", label: "Auto (CoreML / MPS)" },
        { value: "coreml", label: "CoreML EP" },
        { value: "mps", label: "Apple MPS GPU" },
        { value: "cpu", label: "CPU Only" },
      ],
      appliesTo: ["backend:rtmw3d", "backend:rtmo", "backend:pear-smplx", "backend:nlf-s", "backend:sat-hmr"],
    },
    {
      key: "rtmMode",
      label: "Whole-Body Detail",
      hint: "Lightweight runs ~2× faster for mirror feel; Balanced sharpens feet & fingers",
      kind: "select",
      defaultValue: "balanced",
      options: [
        { value: "lightweight", label: "Lightweight (Fast)" },
        { value: "balanced", label: "Balanced" },
        { value: "performance", label: "Performance" },
      ],
      appliesTo: ["backend:rtmw3d", "backend:rtmo"],
    },
    {
      key: "inputWidth",
      label: "Inference Width",
      hint: "Higher resolution resolves ankles, feet, and distant bodies cleanly",
      kind: "select",
      defaultValue: 512,
      options: [
        { value: 384, label: "384px (Speed)" },
        { value: 512, label: "512px (Balanced)" },
        { value: 640, label: "640px (Precision)" },
      ],
      appliesTo: ["backend:*"],
    },
  ],
  depth: [
    {
      key: "inputSize",
      label: "Neural Resolution",
      hint: "Controls neural input crop size (higher = sharper hand/finger edges)",
      kind: "select",
      defaultValue: 256,
      options: [
        { value: 192, label: "192px (Fast)" },
        { value: 256, label: "256px (Balanced)" },
        { value: 384, label: "384px (Sharp)" },
      ],
      appliesTo: [
        "browser:depth-anything-webgpu",
        "backend:depth-anything-v2-onnx",
        "backend:depth-anything-v3",
        "backend:da2-metric-indoor",
      ],
    },
    {
      key: "temporalAlpha",
      label: "Z-Smoothing",
      hint: "Higher responds faster; lower produces silky flicker-free depth",
      kind: "number",
      defaultValue: 0.36,
      min: 0.15,
      max: 0.9,
      step: 0.05,
    },
    {
      key: "nearPercentile",
      label: "Far Floor Clip",
      hint: "Clips distant background so full depth precision focuses on desk/hands",
      kind: "number",
      defaultValue: 2,
      min: 0,
      max: 45,
      step: 1,
      unit: "%",
    },
    {
      key: "farPercentile",
      label: "Near Ceiling Clip",
      hint: "Upper percentile clamp preventing bright outlier saturation",
      kind: "number",
      defaultValue: 98,
      min: 60,
      max: 100,
      step: 1,
      unit: "%",
    },
  ],
  segmentation: [
    {
      key: "segQuality",
      label: "Cutout Quality",
      hint: "ANE segmentation quality level (Fast = 60Hz, Accurate = crisp edges)",
      kind: "select",
      defaultValue: "balanced",
      options: [
        { value: "fast", label: "Fast (60Hz)" },
        { value: "balanced", label: "Balanced" },
        { value: "accurate", label: "Accurate" },
      ],
      appliesTo: ["backend:apple-vision-seg"],
    },
    {
      key: "rvmDownsample",
      label: "Hair Matting Detail",
      hint: "RVM internal resolution scale (0.25 = ultra-fast, 0.50 = hair strands)",
      kind: "select",
      defaultValue: 0.5,
      options: [
        { value: 0.25, label: "0.25× (Fast)" },
        { value: 0.375, label: "0.38× (Balanced)" },
        { value: 0.5, label: "0.50× (Hair Detail)" },
      ],
      appliesTo: ["backend:rvm"],
    },
    {
      key: "inputWidth",
      label: "Inference Width",
      hint: "Higher resolution produces finer silhouette boundaries",
      kind: "select",
      defaultValue: 512,
      options: [
        { value: 384, label: "384px (Speed)" },
        { value: 512, label: "512px (Balanced)" },
        { value: 640, label: "640px (Crisp)" },
      ],
      appliesTo: ["backend:*"],
    },
  ],
  objects: [
    {
      key: "device",
      label: "Accelerator",
      hint: "Apple Silicon Metal GPU (MPS) accelerates YOLO26 & YOLOE-26 by 3–6×",
      kind: "select",
      defaultValue: "auto",
      options: [
        { value: "auto", label: "Auto (MPS GPU)" },
        { value: "mps", label: "Apple MPS GPU" },
        { value: "cpu", label: "CPU Only" },
      ],
      appliesTo: ["backend:yolo26", "backend:yoloe-26", "backend:yoloe-26m"],
    },
    {
      key: "conf",
      label: "Confidence",
      hint: "Minimum detection score before emitting a bounding box (lower ~0.18 catches custom open-vocab objects cleanly)",
      kind: "number",
      defaultValue: 0.32,
      min: 0.08,
      max: 0.8,
      step: 0.02,
      appliesTo: ["backend:yolo26", "backend:yoloe-26", "backend:yoloe-26m", "backend:rf-detr", "backend:dfine-seg"],
    },
    {
      key: "imgsz",
      label: "Detector Size",
      hint: "Higher resolution spots smaller held-up & desk objects at slight latency cost",
      kind: "select",
      defaultValue: 512,
      options: [
        { value: 384, label: "384px (Fast)" },
        { value: 512, label: "512px (Balanced)" },
        { value: 640, label: "640px (Small Objects)" },
      ],
      appliesTo: ["backend:yolo26", "backend:yoloe-26", "backend:yoloe-26m"],
    },
    {
      key: "tagSizeM",
      label: "Physical Tag Width",
      hint: "Real-world AprilTag/ArUco side length for exact 6DoF metric depth",
      kind: "number",
      defaultValue: 0.12,
      min: 0.02,
      max: 0.4,
      step: 0.01,
      unit: "m",
      appliesTo: ["backend:apriltag-aruco"],
    },
    {
      key: "inputWidth",
      label: "Frame Width",
      hint: "Higher camera capture width feeds sharper pixels to YOLO & AprilTag",
      kind: "select",
      defaultValue: 640,
      options: [
        { value: 448, label: "448px (Fast)" },
        { value: 640, label: "640px (Balanced)" },
        { value: 896, label: "896px (Small Tags)" },
      ],
      appliesTo: ["backend:*"],
    },
  ],
  geometry: [
    {
      key: "scoreThreshold",
      label: "Line Confidence",
      hint: "Minimum M-LSD wireframe score (lower catches subtle ledges; higher keeps only bold structure)",
      kind: "number",
      defaultValue: 0.22,
      min: 0.08,
      max: 0.75,
      step: 0.02,
      appliesTo: ["backend:mlsd-lines"],
    },
    {
      key: "edgeThreshold",
      label: "Edge Sensitivity",
      hint: "Lower detects faint desk lines; higher keeps only bold room edges",
      kind: "number",
      defaultValue: 44,
      min: 14,
      max: 140,
      step: 2,
    },
    {
      key: "minLineLength",
      label: "Min Line Length",
      hint: "Filters short clutter segments to lock clean walls & tabletops",
      kind: "number",
      defaultValue: 18,
      min: 8,
      max: 64,
      step: 2,
      unit: "px",
    },
    {
      key: "inputWidth",
      label: "Inference Width",
      hint: "Higher resolution unlocks sub-pixel ELSED straight lines",
      kind: "select",
      defaultValue: 640,
      options: [
        { value: 384, label: "384px (Fast)" },
        { value: 640, label: "640px (Crisp Lines)" },
      ],
      appliesTo: ["backend:*"],
    },
  ],
  motion: [
    {
      key: "maxPoints",
      label: "Tracked Points",
      hint: "Number of Shi-Tomasi corners tracked with optical-flow trails",
      kind: "number",
      defaultValue: 20,
      min: 8,
      max: 48,
      step: 4,
      appliesTo: ["backend:opencv-flow-lk"],
    },
    {
      key: "inputWidth",
      label: "Inference Width",
      hint: "Compact width keeps dense optical flow >40fps",
      kind: "select",
      defaultValue: 384,
      options: [
        { value: 320, label: "320px (Ultra Fast)" },
        { value: 384, label: "384px (Balanced)" },
        { value: 512, label: "512px (Fine Flow)" },
      ],
      appliesTo: ["backend:*"],
    },
  ],
  semantics: [
    {
      key: "ocrLevel",
      label: "OCR Accuracy",
      hint: "Accurate mode reads small printed labels cleanly on Apple Silicon ANE",
      kind: "select",
      defaultValue: "accurate",
      options: [
        { value: "fast", label: "Fast (60Hz)" },
        { value: "accurate", label: "Accurate (Small Text)" },
      ],
      appliesTo: ["backend:apple-vision-ocr"],
    },
    {
      key: "ocrLangCorrection",
      label: "Language Correction",
      hint: "Fixes noisy OCR letters using Apple's on-device language model",
      kind: "boolean",
      defaultValue: true,
      appliesTo: ["backend:apple-vision-ocr"],
    },
    {
      key: "inputWidth",
      label: "Capture Width",
      hint: "OCR & VLM need crisp text pixels (768–960px recommended)",
      kind: "select",
      defaultValue: 896,
      options: [
        { value: 512, label: "512px (Fast)" },
        { value: 768, label: "768px (Balanced)" },
        { value: 960, label: "960px (Readable Text)" },
      ],
      appliesTo: ["backend:*"],
    },
    {
      key: "vlmMaxTokens",
      label: "VLM Max Tokens",
      hint: "Shorter answers return dramatically faster on MLX",
      kind: "number",
      defaultValue: 72,
      min: 24,
      max: 160,
      step: 8,
      appliesTo: ["backend:mlx-fastvlm", "backend:mlx-smolvlm2", "backend:mlx-qwen3-vl", "backend:moondream2"],
    },
  ],
  audio: [
    {
      key: "vadThreshold",
      label: "Speech Threshold",
      hint: "Silero VAD probability required to trigger active speech",
      kind: "number",
      defaultValue: 0.45,
      min: 0.15,
      max: 0.85,
      step: 0.05,
    },
    {
      key: "hangoverMs",
      label: "Speech Hangover",
      hint: "Holds speech active across brief pauses so words never chop",
      kind: "number",
      defaultValue: 280,
      min: 0,
      max: 800,
      step: 40,
      unit: "ms",
    },
  ],
  preprocess: [
    {
      key: "triggerLuma",
      label: "Auto-Boost Below Luma",
      hint: "Automatically engages CLAHE + gamma when scene brightness falls below this",
      kind: "number",
      defaultValue: 65,
      min: 20,
      max: 140,
      step: 5,
    },
    {
      key: "claheClipLimit",
      label: "CLAHE Contrast Lift",
      hint: "Higher boosts dark shadows more aggressively (watch noise floor)",
      kind: "number",
      defaultValue: 2.6,
      min: 1.0,
      max: 6.0,
      step: 0.2,
    },
    {
      key: "gammaFloor",
      label: "Shadow Lift Gamma",
      hint: "Lower gamma brightens deep shadows stronger in dark rooms",
      kind: "number",
      defaultValue: 0.42,
      min: 0.25,
      max: 0.85,
      step: 0.03,
    },
  ],
  subjects: [
    {
      key: "maxSubjects",
      label: "Max People",
      hint: "Maximum simultaneous people tracked in scene graph",
      kind: "number",
      defaultValue: 6,
      min: 1,
      max: 12,
      step: 1,
    },
    {
      key: "operatorPriority",
      label: "Main-Person Lock",
      hint: "Foreground-first prioritizes the primary person closest to camera over background bystanders",
      kind: "select",
      defaultValue: "foreground-first",
      options: [
        { value: "foreground-first", label: "Foreground Main Person" },
        { value: "active-hands", label: "Active Raised Hands" },
        { value: "center-frame", label: "Center Frame" },
      ],
    },
  ],
};

/**
 * Per-model serving parameter defaults layered on top of category defaults so every model
 * starts in its genuine performance sweet spot the instant you switch to it.
 */
export const MODEL_PARAM_DEFAULTS: Record<string, Record<string, unknown>> = {
  // Open-vocab CLIP cosine scores on held-up everyday objects typically sit in 0.16..0.34
  "backend:yoloe-26": { conf: 0.18, imgsz: 640, inputWidth: 640, device: "auto" },
  "backend:yoloe-26m": { conf: 0.18, imgsz: 640, inputWidth: 640, device: "auto" },
  "backend:yolo26": { conf: 0.32, imgsz: 512, inputWidth: 640, device: "auto" },
  "backend:botsort": { maxSubjects: 6, operatorPriority: "foreground-first" },
  "backend:botsort-reid": { maxSubjects: 6, operatorPriority: "foreground-first" },
  "backend:bytetrack": { maxSubjects: 6, operatorPriority: "foreground-first" },
  "browser:iou-tracker": { maxSubjects: 6, operatorPriority: "foreground-first" },
};

export interface BrowserHelperSpec {
  readonly category: CategoryId;
  readonly pluginId: string;
}

export interface BackendHelperSpec {
  readonly category: CategoryId;
  readonly task: string;
  readonly engineId: string;
  readonly lane: "fast" | "medium" | "heavy";
  /** Optional fallback engine if the primary helper engine isn't installed on :8770 */
  readonly fallbackEngineId?: string;
  readonly fallbackTask?: string;
  readonly optional?: boolean;
}

export interface ModelUpstreamRequirement {
  /** Upstream categories whose user-enabled output satisfies this model without needing internal helpers */
  readonly satisfiedByCategories: readonly CategoryId[];
  /** Browser helper plugins auto-run internally (zero UI/overlay leak) when running browser-side */
  readonly browserHelpers?: readonly BrowserHelperSpec[];
  /** Backend helper tasks auto-dispatched internally (zero UI/overlay leak) when running backend-side */
  readonly backendHelpers?: readonly BackendHelperSpec[];
}

/**
 * Declarative Upstream Prerequisite Registry.
 * Ensures consumer/fusion models (Multi-Person Lock, Affect, rPPG Biometrics) ALWAYS receive
 * upstream person/face detections even when soloed or toggled on independently in Sandbox.
 */
export function getModelUpstreamRequirements(
  categoryId: CategoryId,
  modelId: string,
): ModelUpstreamRequirement | null {
  if (categoryId === "subjects") {
    if (modelId === "backend:botsort-reid") {
      return {
        satisfiedByCategories: [],
        browserHelpers: [
          { category: "pose", pluginId: "browser:mediapipe-holistic" },
          { category: "face", pluginId: "browser:mediapipe-face" },
        ],
        backendHelpers: [
          {
            category: "pose",
            task: "body2d",
            engineId: "backend:apple-vision-body2d",
            lane: "fast",
            fallbackEngineId: "backend:yolo26",
            fallbackTask: "yolo26",
          },
          {
            category: "segmentation",
            task: "person-instances",
            engineId: "backend:apple-vision-person-instances",
            lane: "fast",
            optional: true,
          },
          {
            category: "face",
            task: "face",
            engineId: "backend:apple-vision-face",
            lane: "fast",
            optional: true,
          },
          {
            category: "face",
            task: "insightface",
            engineId: "backend:insightface-reid",
            lane: "heavy",
            optional: true,
          },
        ],
      };
    }
    return {
      satisfiedByCategories: ["pose", "segmentation", "face"],
      browserHelpers: [
        { category: "pose", pluginId: "browser:mediapipe-holistic" },
        { category: "face", pluginId: "browser:mediapipe-face" },
      ],
      backendHelpers: [
        {
          category: "pose",
          task: "body2d",
          engineId: "backend:apple-vision-body2d",
          lane: "fast",
          fallbackEngineId: "backend:yolo26",
          fallbackTask: "yolo26",
        },
        {
          category: "segmentation",
          task: "person-instances",
          engineId: "backend:apple-vision-person-instances",
          lane: "fast",
          optional: true,
        },
        {
          category: "face",
          task: "face",
          engineId: "backend:apple-vision-face",
          lane: "fast",
          optional: true,
        },
      ],
    };
  }

  if (categoryId === "affect" || categoryId === "biometrics") {
    return {
      satisfiedByCategories: ["face"],
      browserHelpers: [{ category: "face", pluginId: "browser:mediapipe-face" }],
    };
  }

  // Depth Proxy relies on tracked hand & face proximity — auto-run silent internal helpers
  // in Solo Depth Gym (where Hands is OFF) with zero overlay/status leakage!
  if (categoryId === "depth" && modelId === "browser:depth-proxy") {
    return {
      satisfiedByCategories: ["hands"],
      browserHelpers: [
        { category: "hands", pluginId: "browser:mediapipe-hands" },
        { category: "face", pluginId: "browser:mediapipe-face" },
      ],
    };
  }

  return null;
}

/** Default optimal backend capture width per model ID (prevents 384px starvation on OCR/YOLO/AprilTag!) */
export const DEFAULT_MODEL_INPUT_WIDTH: Record<string, number> = {
  "backend:apple-vision-hands": 512,
  "backend:mediapipe-hands": 512,
  "backend:apple-vision-face": 640,
  "backend:insightface-reid": 640,
  "backend:unigaze": 640,
  "backend:apple-vision-body2d": 512,
  "backend:apple-vision-body3d": 512,
  "backend:arkit-vmc-body": 512,
  "backend:pear-smplx": 512,
  "backend:nlf-s": 512,
  "backend:sat-hmr": 512,
  "backend:wilor-mini": 512,
  "backend:rtmw3d": 512,
  "backend:rtmo": 512,
  "backend:apple-vision-seg": 512,
  "backend:apple-vision-person-instances": 512,
  "backend:apple-vision-foreground-lift": 512,
  "backend:rvm": 512,
  "backend:da2-coreml": 512,
  "backend:da3-coreml": 512,
  "backend:da2-metric-indoor": 384,
  "backend:depth-anything-v2-onnx": 384,
  "backend:depth-anything-v3": 384,
  "backend:yolo26": 640,
  "backend:yoloe-26": 640,
  "backend:yoloe-26m": 640,
  "backend:apriltag-aruco": 768,
  "backend:opencv-flow-lk": 384,
  "backend:apple-vision-flow": 384,
  "backend:elsed-lines": 640,
  "backend:opencv-canny-hough": 448,
  "backend:apple-vision-ocr": 896,
  "backend:mlx-fastvlm": 768,
  "backend:mlx-smolvlm2": 768,
  "backend:mlx-qwen3-vl": 768,
  "backend:moondream2": 768,
  "backend:opencv-clahe-gamma": 512,
};

// Dynamic extension registry for custom models/categories
const customServingControls = new Map<string, ServingControlSpec[]>();

export function registerServingControls(
  targetId: string,
  specs: readonly ServingControlSpec[],
): void {
  customServingControls.set(targetId, [...specs]);
}

function specAppliesToModel(spec: ServingControlSpec, modelId: string): boolean {
  if (!spec.appliesTo || spec.appliesTo.length === 0) return true;
  return spec.appliesTo.some((rule) =>
    rule.endsWith("*") ? modelId.startsWith(rule.slice(0, -1)) : rule === modelId,
  );
}

/**
 * Returns the exact 2–4 serving controls relevant to `(categoryId, modelId)`.
 * Merges built-in category schemas with any dynamically registered custom controls.
 */
export function getServingControlsForModel(
  categoryId: CategoryId,
  modelId: string,
): ServingControlSpec[] {
  const catSpecs = BUILTIN_SERVING_CONTROLS[categoryId] ?? [];
  const customCat = customServingControls.get(categoryId) ?? [];
  const customModel = customServingControls.get(modelId) ?? [];
  const merged = new Map<string, ServingControlSpec>();
  for (const s of [...catSpecs, ...customCat]) {
    if (specAppliesToModel(s, modelId)) merged.set(s.key, s);
  }
  for (const s of customModel) {
    merged.set(s.key, s);
  }
  return Array.from(merged.values());
}

export function getDefaultModelParams(
  categoryId: CategoryId,
  modelId: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const spec of getServingControlsForModel(categoryId, modelId)) {
    out[spec.key] = spec.defaultValue;
  }
  const perModel = MODEL_PARAM_DEFAULTS[modelId];
  if (perModel) {
    Object.assign(out, perModel);
  }
  if (out.inputWidth === undefined && DEFAULT_MODEL_INPUT_WIDTH[modelId] !== undefined) {
    out.inputWidth = DEFAULT_MODEL_INPUT_WIDTH[modelId];
  }
  return out;
}

export function resolveEffectiveModelParams(
  categoryId: CategoryId,
  modelId: string,
  tier1Params?: ModelParamsMap | null,
  stackOverrides?: ModelParamsMap | null,
): Record<string, unknown> {
  return {
    ...getDefaultModelParams(categoryId, modelId),
    ...(tier1Params?.[categoryId] ?? {}),
    ...(tier1Params?.[modelId] ?? {}),
    ...(stackOverrides?.[categoryId] ?? {}),
    ...(stackOverrides?.[modelId] ?? {}),
  };
}

/**
 * Builds a clean 1-click Speed / Balanced / Precision serving preset patch for any model.
 */
export function buildServingPresetPatch(
  categoryId: CategoryId,
  modelId: string,
  preset: ServingQualityPreset,
): Record<string, unknown> {
  const specs = getServingControlsForModel(categoryId, modelId);
  const patch: Record<string, unknown> = {};
  for (const spec of specs) {
    if (spec.key === "inputWidth" && spec.options && spec.options.length > 0) {
      const idx =
        preset === "speed"
          ? 0
          : preset === "precision"
            ? spec.options.length - 1
            : Math.min(1, spec.options.length - 1);
      patch.inputWidth = spec.options[idx].value;
    } else if (spec.key === "inputSize" && spec.options && spec.options.length > 0) {
      const idx =
        preset === "speed"
          ? 0
          : preset === "precision"
            ? spec.options.length - 1
            : Math.min(1, spec.options.length - 1);
      patch.inputSize = spec.options[idx].value;
    } else if (spec.key === "imgsz" && spec.options && spec.options.length > 0) {
      const idx =
        preset === "speed"
          ? 0
          : preset === "precision"
            ? spec.options.length - 1
            : Math.min(1, spec.options.length - 1);
      patch.imgsz = spec.options[idx].value;
    } else if (spec.key === "segQuality") {
      patch.segQuality = preset === "speed" ? "fast" : preset === "precision" ? "accurate" : "balanced";
    } else if (spec.key === "ocrLevel") {
      patch.ocrLevel = preset === "speed" ? "fast" : "accurate";
    } else if (spec.key === "rvmDownsample") {
      patch.rvmDownsample = preset === "speed" ? 0.25 : preset === "precision" ? 0.5 : 0.375;
    } else if (spec.key === "maxHands") {
      patch.maxHands = preset === "speed" ? 2 : preset === "precision" ? 4 : 2;
    } else if (spec.key === "device") {
      patch.device = "auto";
    }
  }
  return patch;
}

export function getPreferredInputWidthForModel(
  categoryId: CategoryId,
  modelId: string,
  modelParams?: ModelParamsMap | null,
): number {
  const override =
    modelParams?.[modelId]?.inputWidth ?? modelParams?.[categoryId]?.inputWidth;
  if (typeof override === "number" && Number.isFinite(override) && override >= 256 && override <= 1280) {
    return Math.round(override);
  }
  return DEFAULT_MODEL_INPUT_WIDTH[modelId] ?? 448;
}

export function formatZoomCurveSummary(zoom: ZoomCurveConfig): string {
  const modeTag = zoom.referenceMode === "body-head" ? "Body" : "Screen";
  return `${zoom.smallPullMult}×·${zoom.headWidthMult}×·${zoom.shoulderWidthMult}× (${modeTag})`;
}
