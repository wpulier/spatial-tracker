/**
 * First-Class Multi-Dimensional Capability Identity Registry for @spatial-tracker/sdk.
 *
 * Guardrail #1: Pure metadata ONLY — zero static imports of React, MediaPipe, ONNX,
 * Gym scenarios, or Canvas overlays.
 *
 * Expands every category from "one thing" into its complete set of delineated perceptual
 * dimensions, driving:
 *   1. Gym Multi-Lens Switcher + 1-click "Switch to Native Model"
 *   2. ⌘K Capability Quick-Jump across all categories, dimensions & lenses
 *   3. Universal Model X-Ray / All Raw Signals panel (zero hidden data points!)
 *   4. Dimension-aware Compare A/B/C scoring
 *   5. Demand-driven `requestedSignals[]` wire-budget gating
 */

import type {
  CategoryId,
  DimensionSupportLevel,
  RouterEngineDescriptor,
} from "../protocol";

export interface CapabilityDimensionDef {
  readonly id: string;
  readonly categoryId: CategoryId;
  readonly label: string;
  readonly shortLabel: string;
  readonly tagline: string;
  readonly gymScenarioId: string;
  /** Dot-paths on SpatialFrame inspected live by Model X-Ray */
  readonly signalPaths: readonly string[];
  /** Demand-gated heavy payload tokens subscribed when this dimension is active */
  readonly requestedSignals?: readonly string[];
  /** Optional Compare A/B/C metric axis label */
  readonly compareMetricKey?: string;
  readonly badge?: string;
  readonly keywords?: readonly string[];
}

export const BUILTIN_DIMENSIONS: readonly CapabilityDimensionDef[] = [
  // 1. HANDS (3 lenses)
  {
    id: "hands:cursor",
    categoryId: "hands",
    label: "2D Pointer, Pinch & Click Precision",
    shortLabel: "Precision Rings",
    tagline: "Comfort-box aiming, Heisenberg pinch-click & throughput (ISO 9241-9)",
    gymScenarioId: "solo-hands",
    signalPaths: ["hands[0].palmCenter", "hands[0].indexTip", "hands[0].pinchDistance", "hands[0].openness"],
    compareMetricKey: "jitter",
    keywords: ["pinch", "cursor", "aim", "click", "fitts", "rings"],
  },
  {
    id: "hands:chords",
    categoryId: "hands",
    label: "5-Finger Chords, 7 Hand Signs & Wrist Dial",
    shortLabel: "Chords & Signs",
    tagline: "4 thumb-finger chord buttons, 5 curl bars, wrist-roll rotary dial, palm flip & 7 canonical signs",
    gymScenarioId: "solo-hands-chords",
    signalPaths: [
      "hands[0].fingerCurls",
      "hands[0].pinchDistances",
      "hands[0].wristRollDeg",
      "hands[0].palmFacing",
      "hands[0].semanticGesture",
    ],
    compareMetricKey: "signs",
    badge: "SYNTH",
    keywords: ["chord", "piano", "synth", "wrist", "dial", "knob", "thumb up", "victory", "signs", "palm", "curl"],
  },
  {
    id: "hands:skeleton-3d",
    categoryId: "hands",
    label: "3D Hand Skeleton, Flexion & Micro-Tremor",
    shortLabel: "3D & Tremor",
    tagline: "Front/Side/Top metric 3D skeletons, PIP/DIP joint angles, pinch tremor Hz & 2-hand caliper",
    gymScenarioId: "solo-hands-3d",
    signalPaths: [
      "hands[0].worldLandmarks",
      "hands[0].fingerFlexionDeg",
      "hands[0].tremorHz",
      "hands[0].handedness",
    ],
    compareMetricKey: "depth3d",
    badge: "3D",
    keywords: ["3d", "world", "ortho", "flexion", "tremor", "hz", "caliper", "clap", "chirality"],
  },

  // 2. FACE & EYE GAZE (3 lenses)
  {
    id: "face:eye-gaze",
    categoryId: "face",
    label: "Binocular Iris Eye Gaze & Head Steer",
    shortLabel: "Eye Gaze",
    tagline: "478-pt iris / binocular pupil eye aiming & deadzoned head steer",
    gymScenarioId: "solo-face",
    signalPaths: ["face.gaze.screenNorm", "face.gaze.yawDeg", "face.gaze.pitchDeg", "face.gaze.confidence"],
    compareMetricKey: "gazeJitterDeg",
    keywords: ["gaze", "eye", "iris", "pupil", "look", "visionos", "head steer"],
  },
  {
    id: "face:expressions-52",
    categoryId: "face",
    label: "52-Blendshape Facial Expressions Studio",
    shortLabel: "52 Expressions",
    tagline: "All 52 ARKit facial muscles, live mimic puppet, speech visemes, L/R asymmetry & Mirror Challenge",
    gymScenarioId: "solo-face-expressions",
    signalPaths: [
      "face.blendshapes",
      "face.supportedBlendshapes",
      "face.expressionSource",
      "face.viseme",
      "face.asymmetryScore",
      "face.expressionVelocity",
    ],
    compareMetricKey: "blendshapeCount",
    badge: "52 BS",
    keywords: ["expression", "expressions", "52", "arkit", "blendshape", "smile", "brow", "wink", "cheek", "puff", "jaw", "viseme", "puppet", "lips", "sneer"],
  },
  {
    id: "face:head-6dof",
    categoryId: "face",
    label: "6DoF Head 3D Window, Iris Distance & Bio X-Ray",
    shortLabel: "Head 3D & Bio",
    tagline: "Off-axis 3D parallax window, 11.7mm iris metric distance (cm), 478-pt wireframe, InsightFace Age/Gender & Vision Quality",
    gymScenarioId: "solo-face-head3d",
    signalPaths: [
      "face.transformMatrix",
      "face.yawDeg",
      "face.pitchDeg",
      "face.rollDeg",
      "face.metricDistanceCm",
      "face.captureQuality",
      "face.age",
      "face.gender",
      "face.reIdSimilarity",
      "face.embeddingNorm",
      "face.landmarks",
    ],
    requestedSignals: ["faceMesh478"],
    compareMetricKey: "wideAngleLockPct",
    badge: "6DoF",
    keywords: ["head", "6dof", "parallax", "window", "478", "mesh", "wireframe", "ipd", "cm", "distance", "age", "gender", "quality", "reid", "insightface"],
  },

  // 3. POSE / 3D BODY (3 lenses)
  {
    id: "pose:walk-corridor",
    categoryId: "pose",
    label: "Walk-Depth Corridor & Bone Stability",
    shortLabel: "Walk Corridor",
    tagline: "Step forward/back corridor, bone-length variance & foot-skate stability",
    gymScenarioId: "solo-pose",
    signalPaths: ["pose.landmarks", "pose.rootMeters", "pose.hasFeet", "pose.rigFormat"],
    compareMetricKey: "boneLengthVariancePct",
    keywords: ["walk", "corridor", "mocap", "skeleton", "feet", "skate"],
  },
  {
    id: "pose:biomechanics",
    categoryId: "pose",
    label: "Joint Goniometer, Height, Posture & Floorplan (133-pt)",
    shortLabel: "Biomechanics",
    tagline: "Elbow/knee/spine angles, Vision measured height (m), desk slouch coach, 6-pt gait/jump & floorplan (X,Z)",
    gymScenarioId: "solo-pose-biomechanics",
    signalPaths: [
      "pose.bodyHeightM",
      "pose.heightEstimation",
      "pose.jointAnglesDeg",
      "pose.postureMetrics",
      "pose.footContact",
      "pose.cameraOriginMatrix",
      "pose.jointRotations",
    ],
    requestedSignals: ["jointRotations"],
    compareMetricKey: "jointVisibilityPct",
    badge: "133pt",
    keywords: ["height", "meters", "posture", "slouch", "ergonomics", "goniometer", "angle", "elbow", "knee", "gait", "jump", "floorplan", "133", "rotations"],
  },
  {
    id: "pose:avatar-3d",
    categoryId: "pose",
    label: "3D Avatar Mirror, Zero Foot-Skate & Actions",
    shortLabel: "3D Avatar",
    tagline: "World-grounded 55-bone 3D avatar retargeting, Two-Bone IK foot-locking, VRM/GLB mirror & causal body actions",
    gymScenarioId: "solo-pose-avatar",
    signalPaths: [
      "avatar.rootPositionM",
      "avatar.bones",
      "avatar.footLock",
      "avatar.footSkateMmPerSec",
      "avatar.hasNativeRotations",
      "bodyActions.locomotion",
      "bodyActions.activeActions",
    ],
    requestedSignals: ["jointRotations", "avatar3d", "bodyActions"],
    compareMetricKey: "footSkateMmPerSec",
    badge: "AVATAR",
    keywords: ["avatar", "vrm", "smplx", "arkit", "mocap", "foot lock", "projector", "actions", "mirror", "3d"],
  },

  // 4. SUBJECTS (2 lenses)
  {
    id: "subjects:operator-lock",
    categoryId: "subjects",
    label: "Multi-Person Lock & Anti-Hijack",
    shortLabel: "Operator Lock",
    tagline: "Persistent Track IDs & bystander hijack rejection",
    gymScenarioId: "solo-subjects",
    signalPaths: ["subjects", "primarySubjectId"],
    compareMetricKey: "operatorLockStabilityPct",
    keywords: ["people", "crowd", "operator", "pin", "hijack", "botsort"],
  },
  {
    id: "subjects:room-radar",
    categoryId: "subjects",
    label: "Top-Down Room Radar, Velocity & Re-ID Gallery",
    shortLabel: "Room Radar",
    tagline: "Bird's-eye floorplan, per-person velocity arrows (vx, vy), dwell timers & Re-ID cosine matches",
    gymScenarioId: "solo-subjects-radar",
    signalPaths: ["subjects[0].worldPositionM", "subjects[0].velocity", "subjects[0].dwellSec", "subjects[0].reIdSimilarity"],
    compareMetricKey: "reIdRecoveryPct",
    badge: "RADAR",
    keywords: ["radar", "floorplan", "velocity", "dwell", "reid", "gallery", "crossing"],
  },

  // 5. DEPTH (2 lenses)
  {
    id: "depth:rangefinder",
    categoryId: "depth",
    label: "Depth Map & Z-Proximity Rangefinder",
    shortLabel: "Rangefinder",
    tagline: "Dense pixel depth probes, dynamic range & Z-flicker RMS",
    gymScenarioId: "solo-depth",
    signalPaths: ["depth.gridBase64", "depth.subjectDepthNorm", "depth.subjectDepthM", "depth.nearM", "depth.farM"],
    compareMetricKey: "depthTemporalFlicker",
    keywords: ["depth", "proximity", "z", "flicker", "heatmap"],
  },
  {
    id: "depth:slice-normals",
    categoryId: "depth",
    label: "Z-Slice, Flashlight Normals, 2-Click 3D Ruler & Bokeh",
    shortLabel: "Slice & Normals",
    tagline: "Focal-plane Z-slicer, 3-layer parallax, 3D surface normals flashlight, glass wall, 2-point 3D ruler & tilt-shift bokeh",
    gymScenarioId: "solo-depth-slice",
    signalPaths: ["depth.gridBase64", "normals.rgbBase64", "depth.mode"],
    requestedSignals: ["depthNormals"],
    compareMetricKey: "depthDynamicRange",
    badge: "3D FX",
    keywords: ["slice", "normal", "normals", "flashlight", "relight", "glass", "wall", "ruler", "bokeh", "parallax", "contour"],
  },

  // 6. SEGMENTATION (2 lenses)
  {
    id: "segmentation:cutout",
    categoryId: "segmentation",
    label: "Cinema Body Matting & Cutout",
    shortLabel: "Cutout",
    tagline: "Real-time person segmentation, 4-person instances & backdrop swap",
    gymScenarioId: "solo-segmentation",
    signalPaths: ["segmentation.gridBase64", "segmentation.coverage", "instanceMasks.instances"],
    compareMetricKey: "maskTemporalIou",
    keywords: ["cutout", "mask", "matting", "rvm", "person", "green screen"],
  },
  {
    id: "segmentation:alpha-fx",
    categoryId: "segmentation",
    label: "4× Hair-Alpha Loupe, RVM Halo-Free Swap & PNG Stickers",
    shortLabel: "Loupe & Stickers",
    tagline: "Magnified soft-alpha edge histogram, RVM clean foreground RGB & 1-click transparent PNG sticker export",
    gymScenarioId: "solo-segmentation-fx",
    signalPaths: [
      "segmentation.isAlphaMatte",
      "segmentation.softAlphaFraction",
      "segmentation.foregroundRgbBase64",
      "segmentation.motionEnergyDelta",
    ],
    requestedSignals: ["rvmFgr"],
    compareMetricKey: "alphaEdgeSharpness",
    badge: "PNG",
    keywords: ["hair", "loupe", "alpha", "sticker", "png", "export", "fgr", "foreground", "lift"],
  },

  // 7. OBJECTS (2 lenses)
  {
    id: "objects:detect",
    categoryId: "objects",
    label: "Objects, Open-Vocab Prompts & Tags",
    shortLabel: "Objects & Tags",
    tagline: "YOLO26 80-class, YOLOE-26 custom text prompts & AprilTag IDs",
    gymScenarioId: "solo-objects",
    signalPaths: ["objects", "semantics.fiducials"],
    compareMetricKey: "objectsPerFrame",
    keywords: ["yolo", "yoloe", "object", "prompt", "detect"],
  },
  {
    id: "objects:6dof-wand",
    categoryId: "objects",
    label: "6DoF AprilTag Cube, YOLOE Masks, Visual Search & HOI Graph",
    shortLabel: "6DoF & Exemplar",
    tagline: "3D wireframe cube on AprilTag (Shepperd quat), YOLOE pixel masks, Draw-a-Box visual exemplar, HOI HELD/GAZED & QR decoder",
    gymScenarioId: "solo-objects-6dof-wand",
    signalPaths: [
      "objects[0].pose6DoF",
      "objects[0].instanceMaskId",
      "objects[0].heldBySubjectId",
      "objects[0].gazedBySubjectIds",
      "semantics.fiducials[0].payload",
    ],
    requestedSignals: ["yoloeMasks"],
    compareMetricKey: "has6DoF",
    badge: "6DoF",
    keywords: ["apriltag", "aruco", "cube", "wand", "6dof", "quaternion", "exemplar", "visual search", "mask", "hoi", "held", "gazed", "qr", "barcode"],
  },

  // 8. MOTION (2 lenses)
  {
    id: "motion:flow",
    categoryId: "motion",
    label: "Optical Flow & Point Trails",
    shortLabel: "Flow & Trails",
    tagline: "Dense velocity compass & PyrLK moving point trails",
    gymScenarioId: "solo-motion",
    signalPaths: ["motionFlow.meanVx", "motionFlow.meanVy", "motionFlow.vectors", "trackedPoints"],
    compareMetricKey: "flowSmoothness",
    keywords: ["flow", "optical", "trails", "lk", "farneback"],
  },
  {
    id: "motion:physics",
    categoryId: "motion",
    label: "Fluid Wind Tunnel, Loom/TTC, Curl, Throws & Camera Ego-Motion",
    shortLabel: "Flow Physics",
    tagline: "16×9 fluid vortex field, optical expansion/loom TTC radar, curl/spin gauge, 10s heatmap, Vision trajectories & homography",
    gymScenarioId: "solo-motion-physics",
    signalPaths: [
      "motionFlow.divergence",
      "motionFlow.curl",
      "motionFlow.foe",
      "motionFlow.ttcSec",
      "motionFlow.trajectories",
      "motionFlow.homographyDelta",
    ],
    requestedSignals: ["flowPhysics", "trajectories", "homography"],
    compareMetricKey: "pointSurvivalPct",
    badge: "PHYS",
    keywords: ["fluid", "wind", "vortex", "loom", "ttc", "divergence", "curl", "spin", "trajectory", "throw", "parabola", "homography", "shake", "stabilizer", "heatmap"],
  },

  // 9. GEOMETRY (2 lenses)
  {
    id: "geometry:lines-horizon",
    categoryId: "geometry",
    label: "Room Lines & Gravity Horizon",
    shortLabel: "Room Lines",
    tagline: "Desk/wall edges, straight segments & roll/pitch horizon",
    gymScenarioId: "solo-geometry",
    signalPaths: ["edges.density", "lines", "calibration3d.rollDeg", "calibration3d.pitchDeg"],
    compareMetricKey: "lineStabilityPct",
    keywords: ["lines", "edges", "horizon", "elsed", "hough", "desk", "wall"],
  },
  {
    id: "geometry:manhattan-vp",
    categoryId: "geometry",
    label: "3-Axis Manhattan VP, SVG Contours & Rectified Whiteboard",
    shortLabel: "Architect & SVG",
    tagline: "3 orthogonal vanishing points + real VFOV, ANE horizon bubble level, vector SVG contour export & flattened screen/whiteboard",
    gymScenarioId: "solo-geometry-architect",
    signalPaths: [
      "calibration3d.vanishingPoints",
      "calibration3d.vfovDeg",
      "calibration3d.rectangles",
      "calibration3d.contours",
      "lines[0].axisGroup",
    ],
    requestedSignals: ["contoursSvg", "rectangles"],
    compareMetricKey: "hasGravityCal",
    badge: "SVG",
    keywords: ["manhattan", "vanishing", "vfov", "focal", "bubble", "level", "svg", "contour", "contours", "rectangle", "whiteboard", "rectify"],
  },

  // 10. SEMANTICS (2 lenses)
  {
    id: "semantics:ocr-vlm",
    categoryId: "semantics",
    label: "Live OCR Text & Scene AI (VLM)",
    shortLabel: "OCR & VLM",
    tagline: "Live on-device text reading & natural-language scene Q&A",
    gymScenarioId: "solo-semantics",
    signalPaths: ["semantics.ocrBlocks", "semantics.vlmAnswer", "semantics.caption"],
    compareMetricKey: "ocrWordStabilityPct",
    keywords: ["ocr", "text", "vlm", "ask ai", "caption", "read"],
  },
  {
    id: "semantics:scene-desk",
    categoryId: "semantics",
    label: "1,000-Class Scene Tagger, Rotated OCR Entities & VLM Tok/s",
    shortLabel: "Scene Tags & Desk",
    tagline: "Zero-weight Apple Vision 1,000-class room/object tags, rotated 4-pt OCR URL/email extractor & real MLX tok/s + TTFT",
    gymScenarioId: "solo-semantics-live-desk",
    signalPaths: ["semantics.sceneTags", "semantics.ocrBlocks[0].quad", "semantics.vlmStats"],
    requestedSignals: ["sceneTags"],
    compareMetricKey: "ttftMs",
    badge: "1K TAGS",
    keywords: ["tags", "classify", "taxonomy", "1000", "entities", "url", "email", "redact", "tps", "tokens", "vram", "ttft"],
  },

  // 11. AUDIO (2 lenses)
  {
    id: "audio:vad-gate",
    categoryId: "audio",
    label: "Voice Activity Gate & Speaker Lock",
    shortLabel: "Voice VAD",
    tagline: "Real-time mic speech gate & active speaker arbitration",
    gymScenarioId: "solo-audio",
    signalPaths: ["audio.vadActive", "audio.rmsDb", "audio.activeSpeakerTrackId"],
    compareMetricKey: "vadLatencyMs",
    keywords: ["voice", "mic", "vad", "silero", "speaker"],
  },
  {
    id: "audio:speech-pitch",
    categoryId: "audio",
    label: "Silero Probability Scope, Voice Pitch Tuner & Lip-Sync",
    shortLabel: "Scope & Pitch",
    tagline: "Continuous Silero vadProb oscilloscope, F0 musical pitch tuner, band energy & lip-openness × voice correlator",
    gymScenarioId: "solo-audio-speech-lab",
    signalPaths: ["audio.vadProb", "audio.pitchHz", "audio.spectralCentroidHz", "audio.bandEnergy", "audio.speakerScores"],
    compareMetricKey: "speakerLockPct",
    badge: "PITCH",
    keywords: ["silero", "probability", "oscilloscope", "pitch", "f0", "tuner", "musical", "lipsync", "spectrum", "cadence"],
  },

  // 12. PREPROCESS (2 lenses)
  {
    id: "preprocess:dark-boost",
    categoryId: "preprocess",
    label: "Low-Light Boost & Dark-Room Lock",
    shortLabel: "Low-Light",
    tagline: "Adaptive dark-room brightness lift & tracking lock rate",
    gymScenarioId: "solo-preprocess",
    signalPaths: ["preprocess.meanLuma", "preprocess.boostApplied", "preprocess.addedLatencyMs"],
    compareMetricKey: "lowLightLockLiftPct",
    keywords: ["dark", "low light", "clahe", "gamma", "luma"],
  },
  {
    id: "preprocess:exposure-scope",
    categoryId: "preprocess",
    label: "Split Exposure Wipe, 32-Bin Histogram & Broadcast Zebras",
    shortLabel: "Exposure Scopes",
    tagline: "Before/after boost curtain, luma histogram, shadow/highlight clip %, contrast lift, applied gamma & sharpness",
    gymScenarioId: "solo-preprocess-exposure",
    signalPaths: [
      "preprocess.appliedGamma",
      "preprocess.enhancedMeanLuma",
      "preprocess.contrastLift",
      "preprocess.shadowClipPct",
      "preprocess.highlightClipPct",
      "preprocess.sharpness",
      "preprocess.lumaHistogram",
    ],
    requestedSignals: ["lumaHistogram"],
    compareMetricKey: "addedLatencyMs",
    badge: "SCOPE",
    keywords: ["histogram", "exposure", "zebra", "zebras", "shadows", "highlights", "waveform", "contrast", "split"],
  },

  // 13. ACOUSTIC (2 lenses)
  {
    id: "acoustic:transients",
    categoryId: "acoustic",
    label: "Snap-Shot Acoustic Target Range",
    shortLabel: "Snap & Knock",
    tagline: "Finger snap, clap, desk knock & double-knock triggers",
    gymScenarioId: "solo-acoustic",
    signalPaths: ["acoustic.triggers", "acoustic.lastTriggerKind", "acoustic.transcript"],
    keywords: ["snap", "clap", "knock", "double knock", "acoustic", "speech"],
  },
  {
    id: "acoustic:yamnet-521",
    categoryId: "acoustic",
    label: "521-Class YAMNet Sound Radar & Custom Trigger Mapper",
    shortLabel: "521 Sound Radar",
    tagline: "Live top-20 AudioSet radar (laughter, typing, doorbell, dog bark, music, cough) & custom sound-to-action trigger builder",
    gymScenarioId: "solo-acoustic-radar",
    signalPaths: ["acoustic.topClasses", "acoustic.triggers", "acoustic.command"],
    requestedSignals: ["yamnetTop20"],
    badge: "521 CLS",
    keywords: ["yamnet", "521", "audioset", "sound", "laughter", "typing", "doorbell", "bark", "music", "cough", "radar", "fft"],
  },

  // 14. AFFECT (2 lenses — directly links 52 Expressions Studio!)
  {
    id: "affect:nod-affect",
    categoryId: "affect",
    label: "Nod/Shake Reflex, Mood Quadrant & Fatigue",
    shortLabel: "Nod & Affect",
    tagline: "Head-nod YES, head-shake NO, valence/arousal quadrant, focus & PERCLOS blink fatigue",
    gymScenarioId: "solo-affect",
    signalPaths: [
      "affect.nodSeq",
      "affect.shakeSeq",
      "affect.valence",
      "affect.arousal",
      "affect.focusScore",
      "affect.fatigueScore",
      "affect.blinkRatePerMin",
      "affect.dominantEmotion",
    ],
    keywords: ["nod", "shake", "emotion", "valence", "arousal", "fatigue", "blink", "focus", "mood"],
  },
  {
    id: "affect:expressions-52",
    categoryId: "affect",
    label: "52-Blendshape Facial Expressions Studio",
    shortLabel: "52 Expressions",
    tagline: "Inspect every individual ARKit facial muscle driving valence, arousal, blinks & visemes",
    gymScenarioId: "solo-face-expressions",
    signalPaths: ["face.blendshapes", "face.supportedBlendshapes", "face.viseme"],
    badge: "52 BS",
    keywords: ["expressions", "52", "arkit", "blendshapes", "muscles"],
  },

  // 15. BIOMETRICS (2 lenses)
  {
    id: "biometrics:pulse-halo",
    categoryId: "biometrics",
    label: "Contactless Pulse & PPG Waveform",
    shortLabel: "Pulse Halo",
    tagline: "Webcam rPPG heart rate (BPM), HRV & respiratory wave from face ROI",
    gymScenarioId: "solo-biometrics",
    signalPaths: ["biometrics.bpm", "biometrics.hrvMs", "biometrics.breathingRpm", "biometrics.snr", "biometrics.waveform"],
    keywords: ["rppg", "heart", "bpm", "pulse", "biometrics"],
  },
  {
    id: "biometrics:breath-hrv",
    categoryId: "biometrics",
    label: "Coherent Breath-Pacer & HRV Coherence",
    shortLabel: "Breath & HRV",
    tagline: "Guided resonant breathing ring, RR-interval variability tachogram & signal SNR coach",
    gymScenarioId: "solo-biometrics-breath",
    signalPaths: ["biometrics.breathingRpm", "biometrics.hrvMs", "biometrics.bpm", "biometrics.roiBox"],
    badge: "HRV",
    keywords: ["breath", "pacer", "coherence", "hrv", "tachogram", "biofeedback"],
  },

  // 16. OPTICS (2 lenses)
  {
    id: "optics:light-probe",
    categoryId: "optics",
    label: "Real-Light Chrome Sphere & Lens Health",
    shortLabel: "Light & Lens",
    tagline: "Spherical room light direction, Kelvin temperature, sharpness & lens smudge",
    gymScenarioId: "solo-optics",
    signalPaths: ["optics.lightDir", "optics.kelvin", "optics.sharpness", "optics.smudgeScore", "optics.aestheticsScore"],
    keywords: ["light", "kelvin", "smudge", "lens", "sharpness", "aesthetics"],
  },
  {
    id: "optics:saliency-studio",
    categoryId: "optics",
    label: "Objectness vs Attention Saliency, Materials & Flicker",
    shortLabel: "Saliency & Flicker",
    tagline: "Compare Chrome/Matte/Glass AR materials, Vision Objectness vs Attention saliency side-by-side, aesthetics coach & 50/60Hz flicker",
    gymScenarioId: "solo-optics-studio",
    signalPaths: [
      "optics.saliencyGridBase64",
      "optics.objectnessGridBase64",
      "optics.salientBoxes",
      "optics.objectnessBoxes",
      "optics.flickerHz",
      "optics.aestheticsScore",
    ],
    requestedSignals: ["objectnessSaliency"],
    badge: "DUAL MAP",
    keywords: ["saliency", "objectness", "attention", "flicker", "50hz", "60hz", "material", "glass", "matte", "framing"],
  },

  // 17. POINT TRACK (2 lenses)
  {
    id: "pointTrack:sticky-pin",
    categoryId: "pointTrack",
    label: "Sticky AR Tag — Click-to-Track Anything",
    shortLabel: "Sticky Pin",
    tagline: "Click any pixel/object to attach a persistent AR pin & motion ribbon",
    gymScenarioId: "solo-pointTrack",
    signalPaths: ["pointTrack.active", "pointTrack.bbox", "pointTrack.confidence", "pointTrack.trail"],
    keywords: ["track", "pin", "sticky", "ncc", "csrt"],
  },
  {
    id: "pointTrack:ruler-speed",
    categoryId: "pointTrack",
    label: "Multi-Pin AR Distance Ruler, Metric Speed & Occlusion Timer",
    shortLabel: "Ruler & Speed",
    tagline: "Drop 2+ reference pins to measure live relative distance, depth-fused speed (m/s) & occlusion recovery stopwatch",
    gymScenarioId: "solo-pointTrack-ruler",
    signalPaths: ["pointTrack.points", "pointTrack.trail", "pointTrack.confidence", "depth.subjectDepthNorm"],
    badge: "RULER",
    keywords: ["ruler", "distance", "speed", "stopwatch", "occlusion", "multi pin"],
  },

  // 18. GROUNDING (2 lenses)
  {
    id: "grounding:phrase-locate",
    categoryId: "grounding",
    label: "Spatial Scavenger — Phrase Pointing & Boxes",
    shortLabel: "Phrase Locate",
    tagline: "Type a natural phrase to locate exact pixel points or bounding boxes",
    gymScenarioId: "solo-grounding",
    signalPaths: ["grounding.prompt", "grounding.points", "grounding.boxes", "grounding.answer"],
    keywords: ["grounding", "molmo", "qwen", "florence", "point to"],
  },
  {
    id: "grounding:click-ask-loop",
    categoryId: "grounding",
    label: "Click-to-Ask Reverse Grounding, Count 1..N & Ground→Track",
    shortLabel: "Click-to-Ask",
    tagline: "Click any pixel for VLM identification, numbered 1..N Molmo count audit & 1-click Ground→Sticky Track bridge",
    gymScenarioId: "solo-grounding-loop",
    signalPaths: ["grounding.points", "grounding.boxes", "grounding.answer", "grounding.latencyMs"],
    badge: "LOOP",
    keywords: ["click to ask", "reverse", "count", "bridge", "seed track", "identify"],
  },

  // 19. SCENE 3D (2 lenses)
  {
    id: "scene3d:freeze-orbit",
    categoryId: "scene3d",
    label: "Freeze-Frame 3D Room Orbit",
    shortLabel: "Freeze Orbit",
    tagline: "Capture a 3D colored point cloud or Gaussian Splat and orbit live",
    gymScenarioId: "solo-scene3d",
    signalPaths: ["scene3d.points", "scene3d.mode", "scene3d.pointCount", "scene3d.plyPath"],
    keywords: ["3d", "point cloud", "splat", "orbit", "sharp", "vggt"],
  },
  {
    id: "scene3d:live-relief",
    categoryId: "scene3d",
    label: "Live 3D Depth Relief Mesh, Contours & .PLY Export",
    shortLabel: "Live Relief & PLY",
    tagline: "Real-time streaming 3D wireframe depth relief (no freeze!), elevation contour shader & 1-click .PLY file download",
    gymScenarioId: "solo-scene3d-relief",
    signalPaths: ["scene3d.points", "depth.gridBase64", "scene3d.plyPath"],
    badge: ".PLY",
    keywords: ["ply", "export", "relief", "mesh", "elevation", "contour", "streaming 3d"],
  },

  // 20. WILDLIFE & DOCS (2 lenses)
  {
    id: "wildlifeDocs:scanner",
    categoryId: "wildlifeDocs",
    label: "Pet Skeleton & Document Scanner",
    shortLabel: "Pets & Docs",
    tagline: "Apple Vision 25-joint cat/dog skeleton & perspective page quad",
    gymScenarioId: "solo-wildlifeDocs",
    signalPaths: ["wildlifeDocs.animals", "wildlifeDocs.documentQuad", "wildlifeDocs.paragraphs", "wildlifeDocs.tables"],
    keywords: ["pet", "cat", "dog", "animal", "document", "receipt", "page"],
  },
  {
    id: "wildlifeDocs:table-pet-lab",
    categoryId: "wildlifeDocs",
    label: "Table-to-Markdown/CSV, Deskewed Page & Pet Activity",
    shortLabel: "Tables & Pet Mood",
    tagline: "Structured document tables → 1-click Markdown/CSV copy, perspective-deskewed preview & pet posture/tail activity classifier",
    gymScenarioId: "solo-wildlifeDocs-studio",
    signalPaths: ["wildlifeDocs.tables", "wildlifeDocs.documentQuad", "wildlifeDocs.animals[0].joints"],
    badge: "MD/CSV",
    keywords: ["table", "markdown", "csv", "deskew", "pet posture", "tail", "sitting", "standing"],
  },
];

/**
 * Fallback static dimension-support table for known backend models so compatibility
 * badges remain 100% accurate even before `:8770` publishes `/api/engines`.
 */
export const KNOWN_BACKEND_DIMENSION_SUPPORT: Readonly<
  Record<string, Readonly<Record<string, DimensionSupportLevel>>>
> = {
  "backend:apple-vision-hands": {
    "hands:cursor": "native",
    "hands:chords": "native",
    "hands:signs": "derived",
    "hands:skeleton-3d": "derived",
  },
  "backend:mediapipe-hands": {
    "hands:cursor": "native",
    "hands:chords": "native",
    "hands:signs": "derived",
    "hands:skeleton-3d": "native",
  },
  "backend:apple-vision-face": {
    "face:eye-gaze": "native",
    "face:expressions-52": "derived",
    "face:head-6dof": "native",
    "face:mesh-478": "derived",
    "face:metric-ipd": "derived",
    "face:visemes": "derived",
    "face:identity-reid": "unsupported",
    "face:bio-quality": "native",
  },
  "backend:insightface-reid": {
    "face:eye-gaze": "unsupported",
    "face:expressions-52": "derived",
    "face:head-6dof": "native",
    "face:mesh-478": "derived",
    "face:metric-ipd": "derived",
    "face:visemes": "derived",
    "face:identity-reid": "native",
    "face:bio-quality": "native",
  },
  "backend:arkit-vmc-body": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "native",
  },
  "backend:pear-smplx": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "native",
  },
  "backend:nlf-s": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "native",
  },
  "backend:sat-hmr": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "native",
  },
  "backend:apple-vision-body3d": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "native",
  },
  "backend:apple-vision-body2d": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "derived",
    "pose:avatar-3d": "unsupported",
  },
  "backend:rtmw3d": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "derived",
  },
  "backend:rtmo": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "unsupported",
  },
  "browser:mediapipe-holistic": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "derived",
    "pose:avatar-3d": "derived",
  },
  "backend:botsort": {
    "subjects:operator-lock": "native",
    "subjects:room-radar": "native",
  },
  "backend:botsort-reid": {
    "subjects:operator-lock": "native",
    "subjects:room-radar": "native",
  },
  "backend:bytetrack": {
    "subjects:operator-lock": "native",
    "subjects:room-radar": "derived",
  },
  "backend:da2-metric-indoor": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native",
  },
  "backend:da2-coreml": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native",
  },
  "backend:da3-coreml": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native",
  },
  "backend:depth-anything-v2-onnx": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native",
  },
  "backend:video-depth-anything": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native",
  },
  "backend:depth-anything-v3": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native",
  },
  "backend:moge2": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native",
  },
  "backend:apple-depth-pro": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native",
  },
  "backend:rvm": {
    "segmentation:cutout": "native",
    "segmentation:alpha-fx": "native",
  },
  "backend:apple-vision-person-instances": {
    "segmentation:cutout": "native",
    "segmentation:alpha-fx": "native",
  },
  "backend:apple-vision-foreground-lift": {
    "segmentation:cutout": "native",
    "segmentation:alpha-fx": "native",
  },
  "backend:apple-vision-seg": {
    "segmentation:cutout": "native",
    "segmentation:alpha-fx": "derived",
  },
  "backend:yoloe-26": {
    "objects:detect": "native",
    "objects:6dof-wand": "native",
  },
  "backend:yolo26": {
    "objects:detect": "native",
    "objects:6dof-wand": "derived",
  },
  "backend:apriltag-aruco": {
    "objects:detect": "derived",
    "objects:6dof-wand": "native",
  },
  "backend:apple-vision-barcodes": {
    "objects:detect": "derived",
    "objects:6dof-wand": "native",
  },
  "backend:opencv-flow-lk": {
    "motion:flow": "native",
    "motion:physics": "native",
  },
  "backend:apple-vision-flow": {
    "motion:flow": "native",
    "motion:physics": "native",
  },
  "backend:elsed-lines": {
    "geometry:lines-horizon": "native",
    "geometry:manhattan-vp": "native",
  },
  "backend:opencv-canny-hough": {
    "geometry:lines-horizon": "native",
    "geometry:manhattan-vp": "native",
  },
  "backend:apple-vision-ocr": {
    "semantics:ocr-vlm": "native",
    "semantics:scene-desk": "native",
  },
  "backend:apple-vision-classify": {
    "semantics:ocr-vlm": "derived",
    "semantics:scene-desk": "native",
  },
  "backend:mlx-smolvlm2": {
    "semantics:ocr-vlm": "native",
    "semantics:scene-desk": "native",
  },
  "backend:mlx-fastvlm": {
    "semantics:ocr-vlm": "native",
    "semantics:scene-desk": "native",
  },
  "backend:mlx-qwen3-vl": {
    "semantics:ocr-vlm": "native",
    "semantics:scene-desk": "native",
  },
  "backend:silero-vad": {
    "audio:vad-gate": "native",
    "audio:speech-pitch": "native",
  },
  "backend:light-asd": {
    "audio:vad-gate": "derived",
    "audio:speech-pitch": "native",
  },
  "backend:opencv-clahe-gamma": {
    "preprocess:dark-boost": "native",
    "preprocess:exposure-scope": "native",
  },
  "backend:yamnet-events": {
    "acoustic:transients": "native",
    "acoustic:yamnet-521": "native",
  },
  "backend:mlx-moonshine": {
    "acoustic:transients": "derived",
    "acoustic:yamnet-521": "unsupported",
  },
  "backend:mlx-parakeet-tdt": {
    "acoustic:transients": "derived",
    "acoustic:yamnet-521": "unsupported",
  },
  "backend:opencv-light-probe": {
    "optics:light-probe": "native",
    "optics:saliency-studio": "derived",
  },
  "backend:apple-vision-saliency": {
    "optics:light-probe": "derived",
    "optics:saliency-studio": "native",
  },
  "backend:apple-vision-aesthetics": {
    "optics:light-probe": "native",
    "optics:saliency-studio": "native",
  },
  "backend:apple-vision-track": {
    "pointTrack:sticky-pin": "native",
    "pointTrack:ruler-speed": "native",
  },
  "backend:opencv-csrt-track": {
    "pointTrack:sticky-pin": "native",
    "pointTrack:ruler-speed": "native",
  },
  "backend:mlx-molmo": {
    "grounding:phrase-locate": "native",
    "grounding:click-ask-loop": "native",
  },
  "backend:mlx-qwen-grounding": {
    "grounding:phrase-locate": "native",
    "grounding:click-ask-loop": "native",
  },
  "backend:depth-pointcloud-3d": {
    "scene3d:freeze-orbit": "native",
    "scene3d:live-relief": "native",
  },
  "backend:apple-vision-document": {
    "wildlifeDocs:scanner": "native",
    "wildlifeDocs:table-pet-lab": "native",
  },
  "backend:apple-vision-animal-pose": {
    "wildlifeDocs:scanner": "native",
    "wildlifeDocs:table-pet-lab": "native",
  },
};

export function getAllDimensions(): readonly CapabilityDimensionDef[] {
  return BUILTIN_DIMENSIONS;
}

export function getCategoryDimensions(categoryId: CategoryId): readonly CapabilityDimensionDef[] {
  return BUILTIN_DIMENSIONS.filter((d) => d.categoryId === categoryId);
}

export function getDimensionById(id: string): CapabilityDimensionDef | undefined {
  return BUILTIN_DIMENSIONS.find((d) => d.id === id);
}

export function getDimensionByScenarioId(
  scenarioId: string,
  categoryId?: CategoryId,
): CapabilityDimensionDef | undefined {
  if (categoryId) {
    const exact = BUILTIN_DIMENSIONS.find(
      (d) => d.gymScenarioId === scenarioId && d.categoryId === categoryId,
    );
    if (exact) return exact;
  }
  return BUILTIN_DIMENSIONS.find((d) => d.gymScenarioId === scenarioId);
}

export function getModelDimensionSupport(
  modelId: string | null | undefined,
  dimensionId: string,
  catalog?: readonly RouterEngineDescriptor[],
): DimensionSupportLevel {
  if (!modelId) return "unsupported";
  const desc = catalog?.find((e) => e.id === modelId);
  if (desc?.dimensionSupport?.[dimensionId]) {
    return desc.dimensionSupport[dimensionId];
  }
  const known = KNOWN_BACKEND_DIMENSION_SUPPORT[modelId]?.[dimensionId];
  if (known) return known;
  // Default: a model registered for the dimension's category natively supports its primary lens
  const dim = getDimensionById(dimensionId);
  if (dim && desc && desc.modality === dim.categoryId) {
    const firstDim = getCategoryDimensions(dim.categoryId)[0];
    if (firstDim?.id === dimensionId) return "native";
    return "derived";
  }
  return "derived";
}

export function findNativeModelsForDimension(
  dimensionId: string,
  catalog: readonly RouterEngineDescriptor[],
): RouterEngineDescriptor[] {
  const dim = getDimensionById(dimensionId);
  if (!dim) return [];
  return catalog.filter(
    (e) =>
      e.available &&
      (e.modality === dim.categoryId ||
        (dim.categoryId === "affect" && e.modality === "face")) &&
      getModelDimensionSupport(e.id, dimensionId, catalog) === "native",
  );
}

/** Reads a dot/index path such as `face.gaze.screenNorm` or `hands[0].wristRollDeg` safely */
export function readFrameSignalPath(frame: unknown, path: string): unknown {
  if (!frame || typeof frame !== "object") return undefined;
  const parts = path.replace(/\[(\d+)\]/g, ".$1").split(".");
  let cur: unknown = frame;
  for (const part of parts) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}
