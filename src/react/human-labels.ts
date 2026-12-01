import type { ModalityGroupId, ModalityId, RouterEngineDescriptor } from "../protocol";

export interface HumanCategoryMeta {
  id: ModalityId;
  group: ModalityGroupId;
  name: string;
  shortName: string;
  whatItDoes: string;
  accent: string;
}

export const HUMAN_GROUP_META: ReadonlyArray<{
  id: ModalityGroupId;
  title: string;
  subtitle: string;
  modalities: readonly ModalityId[];
}> = [
  {
    id: "human",
    title: "Human Tracking",
    subtitle: "Hands, eyes, expressions, full body & multi-person lock",
    modalities: ["hands", "face", "pose", "subjects"],
  },
  {
    id: "scene",
    title: "Scene, Depth & Objects",
    subtitle: "Distance maps, person cutouts, objects & motion flow",
    modalities: ["depth", "segmentation", "objects", "motion"],
  },
  {
    id: "world",
    title: "Room, Voice & Low-Light",
    subtitle: "Desk/wall lines, text reading, voice lock & dark-room boost",
    modalities: ["geometry", "semantics", "audio", "preprocess"],
  },
  {
    id: "bio",
    title: "Bio & Signals",
    subtitle: "Acoustic snap/clap/knock, affect/nod, contactless rPPG & room light",
    modalities: ["acoustic", "affect", "biometrics", "optics"],
  },
  {
    id: "frontier",
    title: "Spatial Frontier",
    subtitle: "Click-to-track anything, phrase pointing, 3D capture & pets/docs",
    modalities: ["pointTrack", "grounding", "scene3d", "wildlifeDocs"],
  },
] as const;

export const HUMAN_CATEGORY_META: Record<ModalityId, HumanCategoryMeta> = {
  hands: {
    id: "hands",
    group: "human",
    name: "Hand Tracking",
    shortName: "Hands",
    whatItDoes: "Tracks 21 finger joints for pointing, pinching, fists & grabbing",
    accent: "text-emerald-300",
  },
  face: {
    id: "face",
    group: "human",
    name: "Face & Eye Gaze",
    shortName: "Face & Gaze",
    whatItDoes: "Tracks eye aiming, head angle, blinks, winks & 52 expressions",
    accent: "text-sky-300",
  },
  pose: {
    id: "pose",
    group: "human",
    name: "Full-Body 3D Mocap",
    shortName: "3D Mocap",
    whatItDoes: "Tracks shoulders, arms, torso, legs & feet in 3D space",
    accent: "text-violet-300",
  },
  subjects: {
    id: "subjects",
    group: "human",
    name: "Multi-Person Lock",
    shortName: "People",
    whatItDoes: "Tracks multiple people and locks control to one primary operator",
    accent: "text-teal-300",
  },
  depth: {
    id: "depth",
    group: "scene",
    name: "Depth Map",
    shortName: "Depth",
    whatItDoes: "Measures how close or far every pixel is from the camera",
    accent: "text-amber-300",
  },
  segmentation: {
    id: "segmentation",
    group: "scene",
    name: "Person Cutout & Mask",
    shortName: "Cutout",
    whatItDoes: "Separates people cleanly from the room background",
    accent: "text-fuchsia-300",
  },
  objects: {
    id: "objects",
    group: "scene",
    name: "Objects & Tags",
    shortName: "Objects",
    whatItDoes: "Recognizes everyday objects and 3D AprilTag/ArUco markers",
    accent: "text-orange-300",
  },
  motion: {
    id: "motion",
    group: "scene",
    name: "Motion & Optical Flow",
    shortName: "Motion",
    whatItDoes: "Tracks pixel motion speed and persistent moving point trails",
    accent: "text-indigo-300",
  },
  geometry: {
    id: "geometry",
    group: "world",
    name: "Desk & Wall Lines",
    shortName: "Room Lines",
    whatItDoes: "Detects sharp edges, desk surfaces, wall corners & horizons",
    accent: "text-cyan-300",
  },
  semantics: {
    id: "semantics",
    group: "world",
    name: "Text Reading & Scene AI",
    shortName: "Scene AI",
    whatItDoes: "Reads text in view (OCR) and answers questions about the scene",
    accent: "text-pink-300",
  },
  audio: {
    id: "audio",
    group: "world",
    name: "Voice Activity Lock",
    shortName: "Voice",
    whatItDoes: "Detects who is speaking using mic + lip-movement fusion",
    accent: "text-lime-300",
  },
  preprocess: {
    id: "preprocess",
    group: "world",
    name: "Low-Light Camera Boost",
    shortName: "Low-Light",
    whatItDoes: "Brightens dim rooms for tracking without changing your preview",
    accent: "text-slate-300",
  },
  acoustic: {
    id: "acoustic",
    group: "bio",
    name: "Acoustic Triggers & Speech",
    shortName: "Acoustic",
    whatItDoes: "Detects finger snaps, claps, desk double-knocks & local voice commands",
    accent: "text-yellow-300",
  },
  affect: {
    id: "affect",
    group: "bio",
    name: "Affect, Nod & Fatigue",
    shortName: "Affect",
    whatItDoes: "Reads head nod YES, head shake NO, expressions, blink rate & focus",
    accent: "text-rose-300",
  },
  biometrics: {
    id: "biometrics",
    group: "bio",
    name: "Contactless Biometrics (rPPG)",
    shortName: "Biometrics",
    whatItDoes: "Estimates heart rate (BPM), HRV & breathing rate from face micro-pulse",
    accent: "text-red-300",
  },
  optics: {
    id: "optics",
    group: "bio",
    name: "Room Light, Saliency & Lens",
    shortName: "Optics & Light",
    whatItDoes: "Estimates room light direction, Kelvin temp, saliency heatmap & lens haze",
    accent: "text-amber-200",
  },
  pointTrack: {
    id: "pointTrack",
    group: "frontier",
    name: "Click-to-Track Anything",
    shortName: "Point Track",
    whatItDoes: "Click any object or point on screen to lock a persistent AR tag onto it",
    accent: "text-emerald-200",
  },
  grounding: {
    id: "grounding",
    group: "frontier",
    name: "Visual Grounding & Pointing",
    shortName: "Grounding",
    whatItDoes: "Type a natural phrase to pinpoint exact pixel coordinates or boxes",
    accent: "text-sky-200",
  },
  scene3d: {
    id: "scene3d",
    group: "frontier",
    name: "3D Scene & Splat Capture",
    shortName: "3D Scene",
    whatItDoes: "Captures a rotatable 3D point cloud or Gaussian splat of your room",
    accent: "text-purple-300",
  },
  wildlifeDocs: {
    id: "wildlifeDocs",
    group: "frontier",
    name: "Pets & Document Scanner",
    shortName: "Pets & Docs",
    whatItDoes: "Tracks 25-joint cat/dog skeletons & perspective-flattened document tables",
    accent: "text-teal-200",
  },
};

const HUMAN_ENGINE_NAMES: Record<string, { name: string; plainNote: string }> = {
  // Hands
  "browser:mediapipe-hands": {
    name: "Chrome 3D Hands",
    plainNote: "Fast in-browser 3D hand skeleton — great default for webcams",
  },
  "backend:apple-vision-hands": {
    name: "Mac Neural Engine Hands",
    plainNote: "Ultra-fast Apple Silicon ANE hand tracking via :8770",
  },
  "backend:wilor-mini": {
    name: "3D Sculpted Hand Mesh (WiLoR)",
    plainNote: "Full 3D MANO hand surface mesh for precision grasping",
  },
  "backend:hamba": {
    name: "Occlusion-Proof 3D Hands (Hamba)",
    plainNote: "State-space 3D hand reconstruction even when fingers overlap",
  },
  "backend:mediapipe-hands": {
    name: "Python MediaPipe Hands",
    plainNote: "Server-side MediaPipe hand pipeline on :8770",
  },
  "backend:mediapipe-hands-py": {
    name: "Python MediaPipe Hands",
    plainNote: "Server-side MediaPipe hand pipeline on :8770",
  },
  // Face & Gaze
  "browser:mediapipe-face": {
    name: "Chrome Face + Eye Gaze",
    plainNote: "Up to 4 faces: 478-pt eye aiming, head pose, winks & 52 expressions",
  },
  "backend:apple-vision-face": {
    name: "Mac Neural Engine Face",
    plainNote: "Fast Apple Silicon multi-face landmarks, head tilt & pupil gaze",
  },
  "backend:insightface-reid": {
    name: "Persistent Face Re-ID (InsightFace)",
    plainNote: "Remembers who each person is even if they leave and return",
  },
  "backend:unigaze": {
    name: "Precision Eye Gaze (UniGaze)",
    plainNote: "Low-light & glasses-robust self-supervised MAE eye gaze",
  },
  "backend:gaze-lle": {
    name: "Scene Gaze Target (Gaze-LLE)",
    plainNote: "Predicts which object or person on screen someone is looking at",
  },
  "backend:3ddfa-v3": {
    name: "3D Dense Face Mesh (3DDFA-V3)",
    plainNote: "High-detail 3D face geometry & extreme head angle tracking",
  },
  "backend:l2cs-gaze": {
    name: "Wide-Angle Gaze (L2CS)",
    plainNote: "Lightweight 3D gaze angle estimator for wide head turns",
  },
  // Body Pose
  "browser:mediapipe-holistic": {
    name: "Chrome Full Body + Hands",
    plainNote: "All-in-one browser body, feet, hands & person silhouette",
  },
  "backend:apple-vision-body3d": {
    name: "Mac 3D Body in Meters",
    plainNote: "Real metric 3D body height & distance on Apple Neural Engine",
  },
  "backend:apple-vision-body2d": {
    name: "Mac Multi-Person 2D Body",
    plainNote: "Fast multi-person 19-joint skeleton on Apple Neural Engine",
  },
  "backend:rtmw3d": {
    name: "133-Point Whole-Body + Feet (RTMW3D)",
    plainNote: "Body + hands + 6 foot points simultaneously on Apple Silicon",
  },
  "backend:rtmo": {
    name: "Crowd Multi-Person Pose (RTMO)",
    plainNote: "One-stage crowd skeleton tracker whose speed stays flat for 4–8 people",
  },
  "backend:nlf-s": {
    name: "Metric 3D Body Mesh (NLF-S)",
    plainNote: "SMPL-X 3D body surface in metric coordinates",
  },
  "backend:sam3d-body": {
    name: "Studio Body Rig (SAM3D)",
    plainNote: "High-fidelity multi-person 3D rig (heavyweight)",
  },
  "backend:gvhmr": {
    name: "World-Space Mocap (GVHMR)",
    plainNote: "Gravity-aligned 3D human motion in room coordinates",
  },
  // Depth
  "browser:depth-proxy": {
    name: "Fast Depth Estimate",
    plainNote: "Instant <1ms body + hand proximity heatmap (works solo & stacked)",
  },
  "browser:depth-anything-webgpu": {
    name: "Chrome AI Depth (DA-V2 FP16)",
    plainNote: "Smooth FP16 neural depth map running directly in Chrome WebGPU",
  },
  "backend:da2-metric-indoor": {
    name: "Metric Indoor Depth (MPS · Meters)",
    plainNote: "Real distance in meters on Apple Metal GPU (~22ms) — zero color pumping",
  },
  "backend:da2-coreml": {
    name: "Apple CoreML Depth V2 (ANE 518px)",
    plainNote: "Official Apple FP16 neural depth directly on Apple Neural Engine (~26ms)",
  },
  "backend:depth-anything-v2-onnx": {
    name: "Mac Depth V2 (FP16 ONNX)",
    plainNote: "Clean FP16 Depth Anything V2 Small with motion-adaptive anti-flicker",
  },
  "backend:video-depth-anything": {
    name: "Mac AI Video Depth (DA-V2 FP16)",
    plainNote: "Temporally stabilized neural depth via :8770",
  },
  "backend:depth-anything-v3": {
    name: "Mac Neural Depth V3 (DA3 ONNX)",
    plainNote: "Real Depth Anything V3 Small ONNX with depth-to-closeness stabilization",
  },
  "backend:da3-coreml": {
    name: "Apple CoreML Depth V3 (ANE 504px)",
    plainNote: "Depth Anything V3 Small native .mlpackage on Apple Neural Engine",
  },
  "backend:moge2": {
    name: "Metric 3D Surface Depth (MoGe-2)",
    plainNote: "Scale-accurate depth + 3D point cloud geometry",
  },
  "backend:apple-depth-pro": {
    name: "Apple Depth Pro 2 (Meters)",
    plainNote: "Sharp-edge metric depth in meters on Apple Silicon",
  },
  "backend:iphone-lidar": {
    name: "iPhone LiDAR Depth",
    plainNote: "True hardware laser depth streamed from iPhone Pro",
  },
  // Segmentation
  "backend:apple-vision-seg": {
    name: "Mac Person Silhouette (ANE)",
    plainNote: "Fast real-time foreground person mask on Apple Silicon",
  },
  "backend:apple-vision-person-instances": {
    name: "Mac 4-Person Cutout (ANE)",
    plainNote: "Separate color-coded masks for up to 4 people simultaneously",
  },
  "backend:apple-vision-foreground-lift": {
    name: "Mac Any-Object Lift (ANE)",
    plainNote: "Lifts any held object or foreground subject cleanly on ANE",
  },
  "backend:rvm": {
    name: "Cinema Hair Cutout (RVM)",
    plainNote: "Recurrent hair-strand alpha matting for studio-grade cutouts",
  },
  "backend:birefnet-lite": {
    name: "Razor-Edge Cutout (BiRefNet)",
    plainNote: "High-resolution dichotomous matting for people & crisp objects",
  },
  "backend:sapiens-parts": {
    name: "28 Body-Part Parser (Sapiens)",
    plainNote: "Segments hair, face, left/right hands, feet, arms & clothing",
  },
  "backend:efficienttam": {
    name: "Video Object Mask (EfficientTAM)",
    plainNote: "Tracks any clicked object mask cleanly across frames",
  },
  "backend:edgetam": {
    name: "Fast Object Mask (EdgeTAM)",
    plainNote: "Ultra-fast on-device SAM2-class video segmentation",
  },
  // Geometry
  "browser:sobel-hough": {
    name: "Chrome Fast Edges & Lines",
    plainNote: "Instant <2ms desk edges and room lines in Chrome",
  },
  "backend:opencv-canny-hough": {
    name: "OpenCV Sharp Edges & Lines",
    plainNote: "Crisp C++ edge map and straight line detection via :8770",
  },
  "backend:elsed-lines": {
    name: "Sub-Pixel Desk & Wall Lines (ELSED)",
    plainNote: "Ultra-clean architectural lines — best for AR Tabletop & 3-Wall",
  },
  "backend:dsine-normals": {
    name: "3D Surface Normals (DSINE)",
    plainNote: "Per-pixel surface orientation for realistic AR lighting",
  },
  "backend:vggt-slam": {
    name: "3D Room Camera Tracking (VGGT)",
    plainNote: "Multi-view 3D scene reconstruction & camera pose",
  },
  // Motion
  "backend:opencv-flow-lk": {
    name: "Smooth Optical Flow + Trails",
    plainNote: "Live motion vectors & tracked moving points (Farneback + LK)",
  },
  "backend:neuflow-v2": {
    name: "Neural Optical Flow (NeuFlow)",
    plainNote: "High-speed dense neural motion flow via CoreML/OpenCV",
  },
  "backend:apple-vision-flow": {
    name: "Mac Optical Flow (ANE)",
    plainNote: "Native Apple Neural Engine dense motion field",
  },
  // Subjects / Objects / Semantics / Audio / Preprocess
  "browser:iou-tracker": {
    name: "Chrome Multi-Person Tracker",
    plainNote: "Assigns persistent person IDs & prevents bystander hijack",
  },
  "backend:botsort": {
    name: "Pro Multi-Person Lock (BoT-SORT)",
    plainNote: "Velocity Kalman multi-subject tracking + Operator Lock on :8770",
  },
  "backend:botsort-reid": {
    name: "Multi-Person Lock + Re-ID",
    plainNote: "Keeps the same Person ID across crossings & re-entries",
  },
  "backend:bytetrack": {
    name: "High-Speed Crowd Tracker (ByteTrack)",
    plainNote: "Ultra-fast IoU multi-person baseline for A/B/C comparisons",
  },
  "backend:apriltag-aruco": {
    name: "3D Fiducial Markers (AprilTag)",
    plainNote: "Sub-millimeter 6DoF pose tracking from printed tags (<2ms)",
  },
  "backend:yolo26": {
    name: "Fast 80-Object Finder (YOLO26)",
    plainNote: "NMS-free real-time detector for 80 everyday object categories",
  },
  "backend:yoloe-26": {
    name: "Open-Vocab Object Finder (YOLOE)",
    plainNote: "Detects any custom object you type (cup, phone, eyepiece, etc.)",
  },
  "backend:rf-detr": {
    name: "Transformer Object Finder (RF-DETR)",
    plainNote: "Apache 2.0 DINOv2-backed real-time transformer object detector",
  },
  "backend:dfine-seg": {
    name: "Precision Object Masks (D-FINE)",
    plainNote: "Fine-grained transformer detector with tight object masks",
  },
  "backend:foundationpose": {
    name: "6DoF Object Tracking (FoundationPose)",
    plainNote: "Full 3D position & rotation tracking of rigid objects",
  },
  "backend:apple-vision-ocr": {
    name: "Mac Live Text Reader (OCR)",
    plainNote: "Reads labels, screens & QR codes directly on Apple Neural Engine",
  },
  "backend:mlx-smolvlm2": {
    name: "Continuous Scene AI (SmolVLM2 MLX)",
    plainNote: "On-device Apple Silicon video VLM running async without slowing FPS",
  },
  "backend:mlx-fastvlm": {
    name: "Fast Scene AI (Apple FastVLM MLX)",
    plainNote: "Token-slashed Apple Silicon VLM for fast visual Q&A",
  },
  "backend:mlx-qwen3-vl": {
    name: "Deep Scene AI (Qwen-VL MLX)",
    plainNote: "4-bit quantized dense visual reasoning & counting on Mac",
  },
  "backend:mlx-vlm": {
    name: "Local Scene AI (MLX VLM)",
    plainNote: "Ask natural-language questions about what the camera sees",
  },
  "backend:vjepa-2": {
    name: "Action Understanding (V-JEPA)",
    plainNote: "Recognizes high-level physical actions in video",
  },
  "browser:webaudio-vad": {
    name: "Chrome Voice Activity (Mic)",
    plainNote: "Detects live speech & pairs with lip motion to lock speaker",
  },
  "backend:silero-vad": {
    name: "Neural Voice Gate (Silero VAD)",
    plainNote: "Ultra-fast <1ms neural voice activity detector",
  },
  "backend:light-asd": {
    name: "Multi-Person Active Speaker",
    plainNote: "Scores who is speaking across multiple faces in a room",
  },
  "browser:canvas-clahe-gamma": {
    name: "Chrome Low-Light Boost",
    plainNote: "Brightens dim webcam frames before detection",
  },
  "backend:opencv-clahe-gamma": {
    name: "Mac Adaptive Dark-Room Boost",
    plainNote: "LAB CLAHE + gamma brightening for dark rooms (<2ms)",
  },
  "backend:zero-dce-plus": {
    name: "Neural Low-Light Curve (Zero-DCE++)",
    plainNote: "Zero-reference neural dark-room enhancer ONNX",
  },
  "browser:mediapipe-gesture": {
    name: "Chrome Hand Sign Classifier",
    plainNote: "21-pt hands + 7 canonical gestures (Thumb Up, Victory, Fist, Palm, Point)",
  },
  "browser:webaudio-acoustic": {
    name: "Chrome Snap, Clap & Knock",
    plainNote: "Zero-download FFT transient detector for snaps, claps & double-knocks",
  },
  "browser:moonshine-webgpu": {
    name: "Chrome Voice Commands (Moonshine WebGPU)",
    plainNote: "Off-main-thread local speech-to-text in Chrome WebGPU Worker",
  },
  "backend:yamnet-events": {
    name: "521-Class Sound Events (YAMNet)",
    plainNote: "MediaPipe AudioSet neural classifier for snaps, claps, knocks & bells",
  },
  "backend:mlx-moonshine": {
    name: "Apple MLX Speech (Moonshine)",
    plainNote: "Ultra-fast local Apple Silicon voice command transcription via mlx-audio",
  },
  "backend:mlx-parakeet-tdt": {
    name: "Apple MLX Speech (Parakeet TDT)",
    plainNote: "High-accuracy local Apple Silicon ASR via mlx-audio",
  },
  "browser:arkit-affect-52": {
    name: "Chrome Affect, Nod & Shake",
    plainNote: "52-blendshape emotion, head-nod YES, head-shake NO & blink fatigue",
  },
  "backend:hsemotion": {
    name: "Facial Emotion AI (HSEmotion)",
    plainNote: "Dedicated neural facial expression & valence/arousal classifier",
  },
  "browser:rppg-pos-chrom": {
    name: "Chrome Contactless Pulse (rPPG)",
    plainNote: "Zero-download POS/CHROM webcam heart rate (BPM), HRV & breathing",
  },
  "backend:rhythmformer-rppg": {
    name: "Neural Heart Rate (RhythmFormer rPPG)",
    plainNote: "Transformer-based contactless heart rate & pulse waveform model",
  },
  "browser:canvas-light-probe": {
    name: "Chrome Real-Light & Lens Probe",
    plainNote: "<1ms room light vector, Kelvin color temperature, sharpness & haze",
  },
  "backend:opencv-light-probe": {
    name: "OpenCV Light & Focus Probe",
    plainNote: "Fast LAB spherical light direction, Kelvin temperature & Laplacian focus",
  },
  "backend:apple-vision-saliency": {
    name: "Mac Attention Saliency (ANE)",
    plainNote: "Zero-download Apple Vision attention heatmap & salient regions on ANE",
  },
  "backend:apple-vision-aesthetics": {
    name: "Mac Aesthetics & Lens Smudge (ANE)",
    plainNote: "Zero-download macOS image aesthetics score & lens smudge/haze detector",
  },
  "browser:point-track-ncc": {
    name: "Chrome Click-to-Track Pin",
    plainNote: "Zero-download NCC template tracker — click any object to stick a pin",
  },
  "backend:apple-vision-track": {
    name: "Mac Sticky Object Track (ANE)",
    plainNote: "Zero-download Apple Vision VNTrackObjectRequest stateful box tracker",
  },
  "backend:opencv-csrt-track": {
    name: "OpenCV CSRT + LK Pin Tracker",
    plainNote: "Occlusion-resilient CSRT bounding box & sticky point tracker",
  },
  "backend:cotracker3": {
    name: "Dense Multi-Point Track (CoTracker3)",
    plainNote: "Tracks arbitrary clicked points through temporary occlusions",
  },
  "browser:florence2-webgpu": {
    name: "Chrome Phrase Grounding (Florence-2)",
    plainNote: "Lazy WebGPU Worker phrase-to-box visual grounding directly in Chrome",
  },
  "backend:mlx-molmo": {
    name: "Pixel-Exact Pointing (Molmo MLX)",
    plainNote: "Apple Silicon MLX model that points to exact (x, y) pixels from a phrase",
  },
  "backend:mlx-qwen-grounding": {
    name: "Phrase Grounding Boxes (Qwen-VL MLX)",
    plainNote: "Apple Silicon MLX 2D bounding-box grounding & object counting",
  },
  "backend:depth-pointcloud-3d": {
    name: "Live Depth -> 3D Point Cloud",
    plainNote: "Instant colored 3D room point cloud projected from live depth in <45ms",
  },
  "backend:apple-sharp-splat": {
    name: "Apple SHARP 3D Gaussian Splat",
    plainNote: "Sub-second single-photo photorealistic 3D Gaussian Splat (.PLY)",
  },
  "backend:vggt-3d": {
    name: "Multi-View 3D Scene (VGGT)",
    plainNote: "Feed-forward multi-view camera poses & dense 3D room geometry",
  },
  "backend:apple-vision-animal-pose": {
    name: "Mac Cat & Dog Skeleton (ANE)",
    plainNote: "Zero-download 25-joint Apple Vision animal body pose tracker",
  },
  "backend:apple-vision-document": {
    name: "Mac Document & Table Scanner (ANE)",
    plainNote: "Zero-download perspective page quad & structured text/table reader",
  },
  "browser:rmbg-webgpu": {
    name: "Chrome AI Cutout (RMBG WebGPU)",
    plainNote: "Lazy WebGPU Worker neural foreground & object cutout",
  },
  "backend:rmbg-2": {
    name: "Studio Cutout (RMBG-2.0)",
    plainNote: "High-precision BiRefNet-class foreground & object alpha cutout",
  },
  "backend:yoloe-26m": {
    name: "Open-Vocab Medium (YOLOE-26m MPS)",
    plainNote: "Higher-recall Apple M3 Max MPS open-vocabulary object detector",
  },
};

export function getHumanEngineInfo(eng: RouterEngineDescriptor): {
  name: string;
  plainNote: string;
  techTag: string;
} {
  const mapped = HUMAN_ENGINE_NAMES[eng.id];
  const techTag = eng.id.includes(":") ? eng.id.split(":")[1] : eng.id;
  return {
    name: mapped?.name ?? eng.shortLabel ?? eng.label,
    plainNote: mapped?.plainNote ?? eng.notes ?? eng.statusDetail,
    techTag,
  };
}

export function getHumanEngineNameById(
  engineId: string | undefined,
  catalog?: readonly RouterEngineDescriptor[],
): string {
  if (!engineId) return "None";
  const found = catalog?.find((e) => e.id === engineId);
  if (found?.shortLabel) return found.shortLabel;
  if (HUMAN_ENGINE_NAMES[engineId]) return HUMAN_ENGINE_NAMES[engineId].name;
  if (found) return found.label;
  return engineId.includes(":") ? engineId.split(":")[1] : engineId;
}

export function getHumanEngineNoteById(
  engineId: string | undefined,
  catalog?: readonly RouterEngineDescriptor[],
): string {
  if (!engineId) return "";
  const found = catalog?.find((e) => e.id === engineId);
  return (
    found?.plainNote ||
    HUMAN_ENGINE_NAMES[engineId]?.plainNote ||
    found?.notes ||
    found?.statusDetail ||
    ""
  );
}
