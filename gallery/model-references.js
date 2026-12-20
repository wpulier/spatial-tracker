// Additional evidence lives outside the selectable Studio registry. Preserve that distinction
// even when a weight has an engine-like identifier or a runner refers to several checkpoints.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const repo = "https://github.com/wpulier/spatial-tracker/blob/main/";
const weights = "service/scripts/fetch_models.py";
const worker = "src/processors/browser-plugins/transformers-webgpu.worker.ts";
const runner = (name) => "service/router/runners/" + name + "_runner.py";
const training = (name) => "service/trainer/" + name + "_trainer.py";
const tf = "https://github.com/tensorflow/tfjs-models/blob/master/pose-detection/README.md";
const insight = "https://github.com/deepinsight/insightface/blob/master/model_zoo/README.md";
const vlm = runner("vlm_audio");
const objects = runner("objects_hoi");
const grounding = runner("grounding");
const audio = runner("acoustic_speech");
const mocap = runner("mocap");
const point = runner("point_track");
const gear3 = training("detector");
const repoFile = (path) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const source = (path) => (path.startsWith("https:") ? path : repo + path);

// Names found in the source, historical selectors and alternative weight filenames.
// These are search terms, never additional routing aliases.
const terms = {
  "browser:mediapipe-face":
    "Face Mesh | Face Landmarker | face_landmarker.task | browser:mediapipe-facemesh | backend:mediapipe-face",
  "browser:mediapipe-hands": "Hand Landmarker | hand_landmarker.task",
  "browser:mediapipe-holistic": "MediaPipe Holistic Landmarker | holistic_landmarker.task",
  "browser:mediapipe-gesture": "Gesture Recognizer | gesture_recognizer.task",
  "browser:depth-proxy": "browser:depth-heuristic | browser:depth",
  "browser:canvas-clahe-gamma": "browser:exposure",
  "browser:depth-anything-webgpu": "onnx-community/depth-anything-v2-small | model_fp16.onnx",
  "mediapipe-hands": "backend:mediapipe-hands-py | hand_landmarker.task",
  "insightface-reid": "backend:insightface-buffalo | buffalo_s",
  "apple-vision-ocr": "Vision text recognition",
  "wilor-mini": "wilor_mini.onnx | MANO",
  hamba: "hamba.pt | hamba_hands.onnx | Graph-Mamba",
  "l2cs-gaze": "L2CS-Net",
  "da2-coreml":
    "backend:da2-coreml-small | DepthAnythingV2Small.mlpackage | apple/coreml-depth-anything-v2-small",
  "da3-coreml":
    "DepthAnythingV3_small_504.mlpackage | DA3Small.mlpackage | mlboydaisuke/Depth-Anything-3-Small-CoreML",
  "da2-metric-indoor": "depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf",
  "depth-anything-v2-onnx":
    "onnx-community/depth-anything-v2-small | depth_anything_v2.onnx | depth-anything-v2-small.onnx | model_fp16.onnx",
  "depth-anything-v3":
    "backend:depth-anything-3 | onnx-community/depth-anything-v3-small | depth-anything-v3-small.onnx | da3-small.onnx | depth-anything-3.onnx | da3-small-onnx/onnx/model.onnx",
  "neuflow-v2": "neuflow_mixed.onnx",
  "opencv-flow-lk": "Lucas Kanade | Farneback",
  "opencv-canny-hough": "backend:opencv-edges-lines",
  "mlsd-lines": "M-LSD Large | model_512x512_large.onnx",
  rvm: "Robust Video Matting | RVM MobileNetV3 | rvm_mobilenetv3_fp16.onnx",
  "sapiens-parts": "Meta Sapiens 0.3B",
  "rmbg-2": "briaai/RMBG-2.0",
  "rf-detr": "RF-DETR Nano",
  "dfine-seg": "dfine.onnx",
  "yoloe-26": "backend:yoloe-26s | yoloe-26s-seg.pt",
  "pear-smplx": "Pixel-Talk/PEAR | pear.onnx | pear_ehms.pt",
  "nlf-s": "Neural Localizer Fields | sarandi/nlf | nlf_s.pt | nlf-s.pt",
  "sat-hmr": "sat_hmr.pt | scale-adaptive SMPL-X",
  cotracker3: "cotracker3.pth | CoTracker3 Online",
  "mlx-smolvlm2": "backend:mlx-vlm | backend:vlm-mlx",
  hsemotion: "enet_b0_8_best_afew",
  "vggt-3d": "VGGT-1B",
  "external:sam3d-body": "backend:sam3d-body | SAM 3D Body | MHR",
  "external:sam3-pcs": "SAM3 | SAM 3 | Segment Anything 3.1",
  "external:foundationpose": "backend:foundationpose | FoundationPose",
  "external:gvhmr": "backend:gvhmr",
  "external:iphone-lidar": "backend:iphone-lidar",
  "external:vggt-slam": "backend:vggt-slam",
  "external:vjepa2": "backend:vjepa-2 | V-JEPA 2",
};
const routingNotes = {
  "browser:florence2-webgpu":
    "The Florence-2 selector sends zero-shot detection to Xenova/owlvit-base-patch32 (OWL-ViT). Credit the loaded checkpoint.",
  "backend:mlx-qwen3-vl":
    "The scene runner maps this ID to mlx-community/Qwen2.5-VL-3B-Instruct-4bit. Verify the loaded version.",
  "backend:mlx-fastvlm":
    "The scene runner names FastVLM. The grounding helper maps this ID to Qwen2-VL-2B. Verify which path was called.",
  "backend:rtmo":
    "The runner requests rtmlib BodyWithFeet or Body. Inspect the actual pose model before attributing results to RTMO.",
  "backend:yolo26": "Weight resolution can select YOLO11n or YOLOv8n. Record the resolved file.",
  "backend:yoloe-26":
    "Verify which small YOLOE checkpoint is available. Older 11s and v8s weights are accepted.",
  "backend:yoloe-26m": "Check for the 11m fallback before crediting 26m.",
  "backend:depth-anything-v2-onnx": "The legacy download key da3-small points at a V2 FP16 model.",
};

export function expandModels(engines, categories, manifest, tasks) {
  const ids = new Set(engines.map((m) => m.id));
  const downloads = Object.entries(manifest.downloadKeys).map(([key, d]) => ({
    key,
    ...d,
    source: source(weights),
    registered: ids.has(d.engineId),
  }));
  for (const m of engines) {
    m.files = downloads.filter((d) => d.engineId === m.id);
    m.searchTerms = (terms[m.id.replace(/^backend:/, "")] || "").split(" | ").filter(Boolean);
    m.routingNote = routingNotes[m.id];
  }
  const references = [];
  const add = (id, title, kind, cats, path, description, engines = "", names = "", meta = {}) => {
    const related = engines
      .split(" ")
      .filter(Boolean)
      .map((e) => (e.includes(":") ? e : "backend:" + e));
    references.push({
      id,
      title,
      kind,
      categories: cats.split(" ").filter(Boolean),
      source: source(path),
      description,
      engines: related,
      terms: names.split(" | ").filter(Boolean),
      page: "./#reference/" + id,
      ...meta,
    });
  };
  const exportOnly = {
    efficienttam: [
      "EfficientTAM Ti-512",
      "Modular video mask tracking. The catalog specifies an ONNX export.",
      weights,
    ],
    edgetam: [
      "EdgeTAM",
      "The point tracker checks for an exported mask tracking model. A file check alone does not establish that it runs.",
      point,
    ],
    "skateformer-online": [
      "SkateFormer Online",
      "The skeleton action runner expects rolling windows of 32 frames, 25 joints and three coordinates.",
      runner("action"),
    ],
  };
  for (const file of downloads.filter((f) => !f.registered)) {
    if (!exportOnly[file.key]) throw Error("Describe unregistered model " + file.key);
    const [title, desc, path] = exportOnly[file.key];
    add(
      file.key,
      title,
      "Export only",
      file.modality + (file.modality === "segmentation" ? " pointTrack" : ""),
      path,
      desc,
      "",
      file.engineId,
      { file },
    );
  }
  const checkpoint = (id, name, cat, path, desc, engine, model, kind = "Checkpoint") =>
    add(id, name, kind, cat, path, desc, engine, model, { checkpoint: model });
  checkpoint(
    "owlvit",
    "OWL-ViT Base Patch32",
    "grounding",
    worker,
    routingNotes["browser:florence2-webgpu"],
    "browser:florence2-webgpu",
    "Xenova/owlvit-base-patch32",
  );
  checkpoint(
    "rmbg14",
    "RMBG 1.4",
    "segmentation",
    worker,
    "Foreground masks in the browser. The Hub has a separate 2.0 option.",
    "browser:rmbg-webgpu",
    "briaai/RMBG-1.4",
  );
  checkpoint(
    "moonshine-onnx",
    "Moonshine Tiny ONNX",
    "acoustic",
    worker,
    "Browser speech recognition with WebGPU or WASM.",
    "browser:moonshine-webgpu",
    "onnx-community/moonshine-tiny-ONNX",
  );
  checkpoint(
    "moonshine-mlx",
    "Moonshine Tiny MLX",
    "acoustic",
    audio,
    "Local speech recognition via MLX Audio.",
    "mlx-moonshine",
    "mlx-community/moonshine-tiny-mlx",
  );
  checkpoint(
    "parakeet",
    "Parakeet TDT 0.6B v2",
    "acoustic",
    audio,
    "Speech transcription in the Apple Silicon audio runner.",
    "mlx-parakeet-tdt",
    "mlx-community/parakeet-tdt-0.6b-v2",
  );
  checkpoint(
    "smolvlm2",
    "SmolVLM2 500M Video",
    "semantics",
    vlm,
    "Answer questions about the current scene from local snapshots.",
    "mlx-smolvlm2",
    "mlx-community/SmolVLM2-500M-Video-Instruct-mlx",
  );
  checkpoint(
    "fastvlm",
    "FastVLM 0.5B BF16",
    "semantics",
    vlm,
    "The scene model selected for FastVLM on Apple Silicon.",
    "mlx-fastvlm",
    "mlx-community/FastVLM-0.5B-bf16",
  );
  checkpoint(
    "moondream2",
    "Moondream2 4-bit",
    "semantics",
    vlm,
    "The MLX lookup table contains backend:moondream2. Studio has no separate selector for it.",
    "",
    "mlx-community/moondream2-4bit",
    "Runner only",
  );
  checkpoint(
    "molmo",
    "Molmo 7B-D 0924",
    "grounding",
    grounding,
    "Predict point coordinates for objects described in text.",
    "mlx-molmo",
    "mlx-community/Molmo-7B-D-0924-4bit",
  );
  checkpoint(
    "qwen2",
    "Qwen2-VL 2B Instruct",
    "grounding",
    grounding,
    "The grounding helper maps the FastVLM ID to this checkpoint. Check the call path before running.",
    "mlx-fastvlm",
    "mlx-community/Qwen2-VL-2B-Instruct-4bit",
  );
  checkpoint(
    "qwen25",
    "Qwen2.5-VL 3B Instruct",
    "semantics grounding",
    vlm,
    "Configured for scene questions and the default Qwen grounding path.",
    "mlx-qwen3-vl mlx-qwen-grounding",
    "mlx-community/Qwen2.5-VL-3B-Instruct-4bit",
  );
  add(
    "qwen3",
    "Qwen3-VL",
    "Research",
    "semantics grounding",
    "service/requirements-sota.txt",
    "Named in setup documentation. Confirm a matching checkpoint before testing this version.",
    "mlx-qwen3-vl mlx-qwen-grounding",
  );
  for (const [name, file, engine] of [
    ["YOLO26n", "yolo26n.pt", "yolo26"],
    ["YOLO11n", "yolo11n.pt", "yolo26"],
    ["YOLOv8n", "yolov8n.pt", "yolo26"],
    ["YOLOE-26s Seg", "yoloe-26s-seg.pt", "yoloe-26"],
    ["YOLOE-11s Seg", "yoloe-11s-seg.pt", "yoloe-26"],
    ["YOLOE-v8s Seg", "yoloe-v8s-seg.pt", "yoloe-26"],
    ["YOLOE-26m Seg", "yoloe-26m-seg.pt", "yoloe-26m"],
    ["YOLOE-11m Seg", "yoloe-11m-seg.pt", "yoloe-26m"],
  ])
    checkpoint(
      file.slice(0, -3),
      name,
      "objects",
      objects,
      engine === "yolo26"
        ? "Candidate weights for closed-set object detection."
        : "Candidate weights for open-vocabulary detection and segmentation.",
      engine,
      file,
      file.includes("26") ? "Checkpoint" : "Fallback",
    );
  add(
    "mobileclip",
    "MobileCLIP2-B",
    "Component",
    "objects",
    objects,
    "Text encoder weights found alongside local YOLOE files. Check the exact encoder before testing prompts.",
    "yoloe-26 yoloe-26m",
    "mobileclip2_b.ts",
  );
  add(
    "vision-geometry",
    "Apple Vision Geometry",
    "Runner only",
    "geometry",
    "service/router/engine_router.py",
    "The Hub associates rectangles, contours and horizon observations with this calibration output.",
    "",
    "backend:apple-vision-geometry",
  );
  add(
    "rtmpose",
    "RTMPose",
    "Component",
    "pose",
    mocap,
    "RTMLib body pose stage. Check which body layout the installed library returns.",
    "rtmo rtmw3d",
    "BodyWithFeet | Wholebody | lightweight | balanced | performance",
  );
  add(
    "rtmw3dx",
    "RTMW3D-x",
    "Checkpoint",
    "pose",
    mocap,
    "Wholebody3d pose network used with a separate detector.",
    "rtmw3d",
  );
  add(
    "yolox",
    "YOLOX",
    "Component",
    "pose subjects",
    mocap,
    "Person detection stage ahead of RTMLib pose estimation.",
    "rtmw3d rtmo",
    "yolox_m",
  );
  add(
    "mobilegaze",
    "MobileGaze",
    "Export option",
    "face",
    weights,
    "Alternative export mentioned for two-stage gaze estimation.",
    "l2cs-gaze",
  );
  add(
    "dinov2",
    "DINOv2",
    "Component",
    "face",
    weights,
    "Backbone identified in the Gaze-LLE export notes.",
    "gaze-lle",
  );
  add(
    "repvit",
    "RepViT",
    "Component",
    "segmentation pointTrack",
    weights,
    "EdgeTAM export notes pair this backbone with a 2D Spatial Perceiver.",
    "",
    "EdgeTAM | 2D Spatial Perceiver",
  );
  add(
    "sam2",
    "SAM 2",
    "Research",
    "segmentation pointTrack",
    point,
    "Video object segmentation family mentioned by the point tracking runner.",
    "",
    "SAM2 | Segment Anything 2",
  );
  add(
    "mano",
    "MANO",
    "Component",
    "hands",
    weights,
    "Hand shape and pose representation in the WiLoR export.",
    "wilor-mini",
  );
  add(
    "smplx",
    "SMPL-X",
    "Component",
    "pose",
    weights,
    "Parametric body representation in the PEAR and SAT-HMR exports.",
    "pear-smplx sat-hmr",
    "SMPL | SMPLX | smplfitter",
  );
  add(
    "flame",
    "FLAME",
    "Component",
    "face pose",
    weights,
    "Scaled face model listed alongside SMPL-X in the PEAR export.",
    "pear-smplx",
  );
  for (const [id, title, desc, file] of [
    ["scrfd", "SCRFD 500M", "Locate faces before alignment.", "det_500m.onnx"],
    ["arcface", "ArcFace · MobileFaceNet", "Compute a face embedding for the Re-ID stage.", "w600k_mbf.onnx"],
    [
      "insight106",
      "InsightFace 106-point 2D",
      "Align facial features using 106 image landmarks.",
      "2d106det.onnx",
    ],
    ["insight68", "InsightFace 68-point 3D", "Estimate a 68-point facial landmark layout.", "1k3d68.onnx"],
    [
      "genderage",
      "InsightFace GenderAge",
      "Attribute file in the model pack. Its presence does not establish that the Hub uses its output.",
      "genderage.onnx",
    ],
  ])
    add(id, title, "Component", "face", insight, desc, "insightface-reid", "buffalo_s | " + file);

  add(
    "temporal-tcn",
    "Gear 1 · Compact Temporal TCN",
    "Training",
    "hands pose",
    training("temporal"),
    "Train a 1D temporal classifier over recorded feature windows.",
    "",
    "CompactTemporalTCN | 1D-TCN | temporal gestures | ONNX",
  );
  add(
    "compact-fewshot",
    "Gear 2 · Compact Few-Shot CNN",
    "Training",
    "objects",
    training("fewshot"),
    "Train a compact convolutional network with a cosine classification head.",
    "",
    "CompactFewShotNet | MobileNet | fewshot",
  );
  add(
    "yoloe-vpe",
    "Gear 2 · YOLOE visual prompts",
    "Training",
    "objects",
    objects,
    "Use exemplar packs with a compatible YOLOE model. Record the checkpoint used to create the visual embeddings.",
    "yoloe-26 yoloe-26m",
    "VPE | zero shot",
  );
  const trainers = [
    ["yolo26n", "YOLO26n", "Local object detection.", "yolo26"],
    ["yolo11n", "YOLO11n", "An alternative Ultralytics detector.", "yolo26"],
    ["yolo26n-seg", "YOLO26n Seg", "Train boxes and instance masks.", ""],
    ["rf-detr-nano", "RF-DETR Nano", "Requires the optional RF-DETR package.", "rf-detr"],
    [
      "tiny-onnx",
      "Tiny Local Detector",
      "Small offline detector for testing the ONNX training pipeline.",
      "",
    ],
  ];
  for (const [key, title, description, link] of trainers)
    add(
      "train-" + key,
      "Gear 3 · " + title,
      "Training",
      key.endsWith("seg") ? "objects segmentation" : "objects",
      gear3,
      description,
      link,
      key,
      { trainingId: key },
    );
  add(
    "yolo11n-seg",
    "YOLO11n Seg",
    "Research",
    "objects segmentation",
    gear3,
    "Named in trainer notes. Check available engines before planning a training run.",
  );
  add(
    "raft",
    "RAFT optical flow",
    "Example",
    "motion",
    "src/core/project-portability.test.ts",
    "An example model ID in project portability tests. Requires a separate implementation.",
    "",
    "backend:raft-optical-flow",
  );
  add(
    "flir",
    "FLIR Lepton thermal camera",
    "Example",
    "",
    "service/tests/test_hub_extensibility.py",
    "Custom thermal category and push-based worker example in the Hub tests.",
    "external:ingest",
    "thermal-ir | external:flir-lepton | external:flir-thermal | external:thermal-v1 | backend:thermal-cam | browser:thermal-demo",
  );
  add(
    "rppg-worker",
    "Custom rPPG worker",
    "Example",
    "biometrics",
    "src/react/ModelsHardwareModal.tsx",
    "Example external model ID shown when registering a worker.",
    "external:ingest",
    "external:rppg-v1",
  );
  add(
    "throw-example",
    "Custom throw and swing models",
    "Example",
    "pose",
    "docs/UPSTREAM_PROPOSALS.md",
    "Example IDs in proposal documentation and tests. No pretrained weights are supplied.",
    "external:ingest",
    "backend:fast-throw-pose | backend:fast-swing-pose | backend:fast-ball-3d",
  );
  for (const variant of ["SinglePose Lightning", "SinglePose Thunder", "MultiPose Lightning"])
    add(
      "movenet-" + variant.toLowerCase().replace(" ", "-"),
      "MoveNet " + variant,
      "Research",
      "pose",
      tf,
      "TensorFlow.js pose alternative. Check wrist landmarks on the same frame as the MediaPipe comparison.",
      "",
      "MoveNet | " + variant,
      { guide: "pose_landmarker" },
    );
  add(
    "blazepose",
    "BlazePose",
    "Research",
    "pose",
    tf,
    "Pose estimation alternative for evaluating body joints across frames.",
    "",
    "GHUM",
    { guide: "pose_landmarker" },
  );
  add(
    "posenet",
    "PoseNet",
    "Research",
    "pose",
    tf,
    "TensorFlow.js pose estimation reference. Check the keypoint layout when comparing skeletons.",
    "",
    "",
    { guide: "pose_landmarker" },
  );
  const speech =
    "Visual speech research. Verify the language and checkpoint with an authorized, independently transcribed sample. Record uncertainty.";
  add(
    "av-hubert",
    "AV-HuBERT",
    "Research",
    "face acoustic",
    "https://github.com/facebookresearch/av_hubert",
    speech,
    "",
    "German AV-HuBERT | lip reading | lipreading | visual speech | audio-visual",
  );
  add(
    "glips",
    "GLips · video-only classifier",
    "Research",
    "face acoustic",
    "https://aclanthology.org/2022.lrec-1.737/",
    "German visual speech research. The source describes the dataset. Check the classifier vocabulary before comparing outputs.",
    "",
    "Lipread | video_only | lip reading | lipreading | German visual speech | GLips 500",
  );
  add(
    "multivsr",
    "MultiVSR",
    "Research",
    "face acoustic",
    "https://github.com/Sindhu-Hegde/multivsr",
    speech,
    "",
    "multilingual lipreading | lip reading | visual speech recognition",
  );
  // Reuse the published comparison settings and benchmark records, including tasks
  // that have no corresponding Studio category (e.g. language and retrieval).
  const crosswalk = {
    holistic_landmarker: "hands pose segmentation",
    text_to_speech: "acoustic",
    interactive_segmenter: "segmentation",
    mask_tracker: "pointTrack segmentation",
    image_embedder: "semantics",
  };
  const seen = new Set();
  for (const task of tasks) {
    const cats = crosswalk[task.id] || task.category || "";
    for (const option of task.models || []) {
      if (seen.has(option.url)) continue;
      seen.add(option.url);
      const guides = tasks.filter((t) => t.models?.some((m) => m.url === option.url)).map((t) => t.id);
      add(
        option.url.split("/").pop().replace(".task", "").replaceAll("_", "-"),
        option.name,
        "Web comparison",
        option.api === "HolisticLandmarker" ? crosswalk.holistic_landmarker : cats,
        task.url,
        "Choose this model in the browser comparison. Run the sample or use your own image or video.",
        "",
        "MediaPipe | " +
          option.url +
          " | " +
          option.api +
          " | " +
          (tasks.find((t) => t.title === option.name)?.providerBenchmark || ""),
        { guide: task.id, guides, option },
      );
    }
    if (!task.providerBenchmark || ["hand_landmarker", "gesture_recognizer"].includes(task.id)) continue;
    add(
      "benchmark-" + task.id,
      task.providerBenchmark.split(" · ")[0],
      "Provider benchmark",
      cats,
      task.url,
      task.desc,
      "",
      "MediaPipe | " + task.title + " | " + task.group,
      { guide: task.id, benchmark: task.providerBenchmark },
    );
  }
  references.sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  for (const ref of references) {
    const category = categories.find((c) => c.id === ref.categories[0]);
    const guide = tasks.find((t) => t.id === ref.guide);
    const demo = ref.kind === "Web comparison" || ref.kind === "Provider benchmark";
    ref.test = demo
      ? guide.test
      : ref.kind === "Training"
        ? "Check trainer availability and export format first. Use synthetic fixtures to verify the input and output contract."
        : ref.kind === "Research" || ref.kind === "Example"
          ? ref.description
          : "Verify the exact file, inputs and dependencies in the source. If a compatible runner is installed, use synthetic data to check its output shape and report the actual model.";
    ref.action = demo ? guide.action : ref.kind === "Training" ? "check-trainer" : "inspect-source";
    if (
      (ref.categories.length && !category) ||
      ref.categories.some((k) => !categories.some((c) => c.id === k)) ||
      ref.engines.some((e) => !ids.has(e)) ||
      (ref.guide && !guide)
    )
      throw Error("Broken reference " + ref.id);
  }
  if (new Set(references.map((r) => r.id)).size !== references.length)
    throw Error("Duplicate model reference");
  for (const m of engines) m.references = references.filter((r) => r.engines.includes(m.id)).map((r) => r.id);
  for (const c of categories)
    c.references = references.filter((r) => r.categories.includes(c.id)).map((r) => r.id);
  const inventory = JSON.stringify({ engines, references });
  for (const file of [vlm, grounding, audio, worker, objects, weights]) {
    const ids =
      repoFile(file).match(/(?:mlx-community|Xenova|onnx-community|briaai)\/[\w.-]+|\byolo[\w-]+\.pt/g) || [];
    for (const id of ids) if (!inventory.includes(id)) throw Error("Unlisted weight in " + file + ": " + id);
  }
  for (const [, id] of repoFile(gear3).matchAll(/"id": "([\w-]+)"/g))
    if (!references.some((r) => r.trainingId === id)) throw Error("Unlisted detector trainer " + id);
  for (const [alias, id] of Object.entries(manifest.legacyEngineAliases))
    if (!engines.find((m) => m.id === id)?.aliases.includes(alias)) throw Error("Unlisted alias " + alias);
  return { downloads, references };
}
