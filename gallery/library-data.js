import {
  BROWSER_ENGINE_CATALOG,
  DEFAULT_MEDIAPIPE_MODELS,
  MEDIAPIPE_TASKS_VISION_VERSION,
} from "../src/protocol.ts";
import manifest from "../manifest/spatial-tracker-manifest.json";
const urls = {
  audio_classifier: [
    "Audio Classifier",
    "https://developers.google.com/edge/mediapipe/solutions/audio/audio_classifier",
  ],
  audio_transcriber: [
    "Audio Transcriber",
    "https://developers.google.com/edge/mediapipe/solutions/audio/audio_transcriber",
  ],
  text_to_speech: [
    "Text-to-Speech",
    "https://developers.google.com/edge/mediapipe/solutions/audio/text_to_speech",
  ],
  decision_maker: [
    "Decision Maker",
    "https://developers.google.com/edge/mediapipe/solutions/decision/decision_maker",
  ],
  semantic_retriever: [
    "Semantic Retriever",
    "https://developers.google.com/edge/mediapipe/solutions/retrieval/semantic_retriever",
  ],
  universal_embedder: [
    "Universal Embedder",
    "https://developers.google.com/edge/mediapipe/solutions/retrieval/universal_embedder",
  ],
  language_detector: [
    "Language Detector",
    "https://developers.google.com/edge/mediapipe/solutions/text/language_detector",
  ],
  text_classifier: [
    "Text Classifier",
    "https://developers.google.com/edge/mediapipe/solutions/text/text_classifier",
  ],
  text_embedder: [
    "Text Embedder",
    "https://developers.google.com/edge/mediapipe/solutions/text/text_embedder",
  ],
  text_proofreader: [
    "Text Proofreader",
    "https://developers.google.com/edge/mediapipe/solutions/text/text_proofreader",
  ],
  text_summarizer: [
    "Text Summarizer",
    "https://developers.google.com/edge/mediapipe/solutions/text/text_summarizer",
  ],
  face_detector: [
    "Face Detector",
    "https://developers.google.com/edge/mediapipe/solutions/vision/face_detector",
  ],
  face_landmarker: [
    "Face Landmarker",
    "https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker",
  ],
  gesture_recognizer: [
    "Gesture Recognizer",
    "https://developers.google.com/edge/mediapipe/solutions/vision/gesture_recognizer",
  ],
  hand_landmarker: [
    "Hand Landmarker",
    "https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker",
  ],
  holistic_landmarker: [
    "Holistic Landmarker",
    "https://developers.google.com/edge/mediapipe/solutions/vision/holistic_landmarker",
  ],
  image_classifier: [
    "Image Classifier",
    "https://developers.google.com/edge/mediapipe/solutions/vision/image_classifier",
  ],
  image_embedder: [
    "Image Embedder",
    "https://developers.google.com/edge/mediapipe/solutions/vision/image_embedder",
  ],
  image_segmenter: [
    "Image Segmenter",
    "https://developers.google.com/edge/mediapipe/solutions/vision/image_segmenter",
  ],
  interactive_segmenter: [
    "Interactive Segmenter",
    "https://developers.google.com/edge/mediapipe/solutions/vision/interactive_segmenter",
  ],
  mask_tracker: [
    "Mask Tracker",
    "https://developers.google.com/edge/mediapipe/solutions/vision/mask_tracker",
  ],
  object_detector: [
    "Object Detector",
    "https://developers.google.com/edge/mediapipe/solutions/vision/object_detector",
  ],
  pose_landmarker: [
    "Pose Landmarker",
    "https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker",
  ],
};
const sources = {
  Audio: "Identify sounds, transcribe speech and turn text into audio.",
  Decision: "Score choices against a set of rules.",
  Retrieval: "Find text and images by meaning, even when the words differ.",
  Text: "Detect languages, classify text, and improve a draft.",
  Vision: "Locate, track and separate people and objects in images and video.",
};
const spec = {
  audio_classifier: [
    "Identify birdsong, music and hundreds of other sounds with YAMNet.",
    "yamnet noise environmental recognition 521 sound",
    "Play a clip with two overlapping sounds. Check which labels persist when one sound stops.",
    "acoustic",
  ],
  audio_transcriber: [
    "Turn spoken audio into a transcript with punctuation and capital letters.",
    "speech to text ASR parakeet moonshine captions subtitles",
    "Use one short recording with a name and a number. Compare the words against a transcript you checked.",
    "acoustic",
  ],
  text_to_speech: [
    "Generate natural speech from text directly on a device.",
    "tts voice synthesize speak",
    "Listen to a sentence with a time, a date and a name. Check the pronunciation of each one.",
  ],
  decision_maker: [
    "Choose between options or grade a response against a checklist.",
    "routing rules rubrics boolean intent scoring",
    "Give two requests that differ by one important word. Check whether the expected decision changes.",
  ],
  semantic_retriever: [
    "Find relevant passages or pictures using an everyday description.",
    "RAG vector search image embeddinggemma",
    "Hide an exact keyword and check whether a paraphrase still finds the right item.",
  ],
  universal_embedder: [
    "Compare text, images and audio in a shared space.",
    "vector multimodal similarity embeddinggemma",
    "Pair a picture with a caption and an unrelated phrase. Check which pairing scores higher.",
  ],
  language_detector: [
    "Identify the language of a message, including short phrases.",
    "language identification multilingual",
    "Compare a short name with a full sentence. Look for an uncertain result on the name.",
  ],
  text_classifier: [
    "Classify sentiment or sort messages into custom categories.",
    "sentiment tone label analysis",
    "Change “I like it” to “I never liked it.” Check the label on both.",
  ],
  text_embedder: [
    "Measure whether two sentences express the same idea.",
    "vectors semantic similarity semantic search",
    "Compare two paraphrases and a sentence with the same words but the opposite meaning.",
  ],
  text_proofreader: [
    "Find grammar and spelling errors and suggest precise edits.",
    "proofread spelling grammar correction",
    "Include a brand name and a misspelling. Check that the spelling changes and the name stays intact.",
  ],
  text_summarizer: [
    "Turn a document into a short paragraph or a few key points.",
    "tldr condense minutes bullet points",
    "Use a paragraph with dates and exceptions. Check each claim in the summary against the original.",
  ],
  face_detector: [
    "Locate faces and key features in a photo or video.",
    "bounding box apple vision insightface",
    "Move a face partly out of view and inspect when the box disappears.",
    "face",
  ],
  face_landmarker: [
    "Map facial landmarks and expressions for avatars and effects.",
    "blendshapes face mesh eyes smile arkit head tracking",
    "Turn from side to side while blinking. Inspect the eye landmarks and the expression signals separately.",
    "face",
  ],
  gesture_recognizer: [
    "Recognize hand signs and track the joints involved.",
    "thumbs up gestures palm finger signs",
    "Alternate a sign with an idle hand. Check whether the sign clears when your hand relaxes.",
    "hands",
  ],
  hand_landmarker: [
    "Follow each finger and wrist as your hands move.",
    "hand tracking track fingers pinch fingertips tap pointing fingers air cursor",
    "Pause just before contact. Can you still see a gap between the two fingertips?",
    "hands",
  ],
  holistic_landmarker: [
    "Track the body, hands and face together in a single pass.",
    "full body whole person face hands motion capture",
    "Lift both hands in front of the face. Inspect which outputs remain available.",
    "pose",
  ],
  image_classifier: [
    "Assign labels to the main subject of a picture.",
    "image recognition imagenet apple vision labels",
    "Compare a close crop with a wide shot of the same object. Check the top labels.",
    "semantics",
  ],
  image_embedder: [
    "Find similar images by comparing their visual features.",
    "vectors reverse visual search photos",
    "Compare an original with a resized copy and an unrelated image. Check the order of the matches.",
  ],
  image_segmenter: [
    "Separate people, hair, clothing and backgrounds pixel by pixel.",
    "segmentation background removal cutout matting mask",
    "Inspect thin hair and fingers against a similar background. Look for holes at the edges.",
    "segmentation",
  ],
  interactive_segmenter: [
    "Select an object with a click or a short brush stroke.",
    "cutout mask click prompt scribble",
    "Click two nearby objects separately. Check whether the outline stays with your selection.",
  ],
  mask_tracker: [
    "Follow the outline of a selected object through a video.",
    "video segmentation masks tracking",
    "Choose an object before another passes in front. Check the mask when it returns.",
  ],
  object_detector: [
    "Find and label multiple objects in a single frame.",
    "yolo rf-detr bounding boxes detection",
    "Use two overlapping objects with labels both models support. Check for missing or duplicate boxes.",
    "objects",
  ],
  pose_landmarker: [
    "Track body joints through a workout, a dance or a gesture.",
    "pose tracking human movement body joints track wrists pull-ups pullups pullup workout exercise fitness yoga sports movenet blazepose elbows shoulders rtmo",
    "Pause at the top of a pull-up. Compare where each overlay places the right wrist against the bar.",
    "pose",
  ],
};
const groups = Object.keys(sources);
// Transcribed from the linked MediaPipe task pages on 2026-12-20.
// These are device-specific provider results, never scores from the local comparison.
const references = {
  audio_classifier: "YAMNet · Pixel 6 CPU · 12.29 ms",
  language_detector: "Language Detector · Pixel 6 CPU · 0.31 ms",
  text_classifier: "Average Word Embedding · Pixel 6 CPU · 0.14 ms",
  text_embedder: "Universal Sentence Encoder · Galaxy S26 Ultra CPU, 4 threads · 10 ms",
  text_proofreader: "Proofread 200M · 100 words · Pixel 10 Pro CPU · 980 ms end to end",
  text_summarizer: "Summarization 200M · 100 words · Pixel 10 Pro CPU · 900 ms end to end",
  face_detector: "BlazeFace short range · Pixel 6 CPU · 2.94 ms",
  gesture_recognizer: "Gesture Recognizer FP16 · Pixel 6 CPU · 16.76 ms",
  hand_landmarker: "Hand Landmarker Full FP16 · Pixel 6 CPU · 17.12 ms",
  image_classifier: "EfficientNet-Lite0 FP32 · Pixel 6 CPU · 23.52 ms",
  image_embedder: "MobileNet V3 Small · Pixel 6 CPU · 3.94 ms",
  image_segmenter: "Selfie Segmenter landscape · Pixel 6 CPU · 34.19 ms",
  interactive_segmenter: "MagicTouch · Pixel 10 CPU · 208.2 ms",
  mask_tracker: "EdgeTAM S256_m2 · 1 object · Pixel 11 Pro XL NPU · 14.35 ms end to end",
  object_detector: "SSD MobileNetV2 FP32 · Pixel 6 CPU · 36.30 ms",
};
const tasks = Object.keys(spec).map((id) => {
  const [desc, terms, test, category] = spec[id],
    [title, url] = urls[id];
  const group = groups.find((g) => url.includes("/" + g.toLowerCase() + "/"));
  const platforms = ["Web", "Android", "iOS", "macOS", "Python", "Flutter"].filter(
    (x) =>
      !(
        (x === "Web" && ["text_proofreader", "text_summarizer"].includes(id)) ||
        (x === "Flutter" && id === "mask_tracker")
      ),
  );
  const demo = platforms.includes("Web")
    ? "https://google-ai-edge.github.io/mediapipe-samples-web/#/" + group.toLowerCase() + "/" + id
    : null;
  return {
    id,
    title,
    url,
    group,
    desc,
    terms,
    test,
    category,
    platforms,
    demo,
    providerBenchmark: references[id] ?? null,
  };
});
const pose = "pose_landmarker",
  hand = "hand_landmarker";
const label = {
  hands: "Hands",
  pose: "Body pose",
  face: "Face",
  semantics: "Image understanding",
  objects: "Objects",
  motion: "Motion",
  optics: "Light",
  pointTrack: "Point tracking",
  geometry: "Geometry",
  grounding: "Visual grounding",
  depth: "Depth",
  scene3d: "3D scenes",
  subjects: "Tracking people",
  acoustic: "Sound and speech",
  affect: "Expressions",
  audio: "Voice activity",
  segmentation: "Segmentation",
  biometrics: "Biometrics",
  wildlifeDocs: "Animals and documents",
  preprocess: "Image adjustments",
};

const model = (name, api, url, config = {}) => ({
  name,
  api,
  url,
  config,
  version: MEDIAPIPE_TASKS_VISION_VERSION,
});
const poseModel = (size) =>
  model(
    "Pose Landmarker · " + size,
    "PoseLandmarker",
    `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${size.toLowerCase()}/float16/1/pose_landmarker_${size.toLowerCase()}.task`,
  );
const holistic = model("Holistic Landmarker", "HolisticLandmarker", DEFAULT_MEDIAPIPE_MODELS.holistic);
const comparisons = {
  [pose]: [poseModel("Full"), poseModel("Lite"), holistic, poseModel("Heavy")],
  [hand]: [
    model("Hand Landmarker", "HandLandmarker", DEFAULT_MEDIAPIPE_MODELS.hands, { numHands: 2 }),
    model(
      "Gesture Recognizer",
      "GestureRecognizer",
      "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task",
      { numHands: 2 },
    ),
    holistic,
  ],
};
const options = Object.fromEntries(Object.entries(comparisons).map(([k, v]) => [k, v.map((m) => m.name)]));
const engines = [
  ...BROWSER_ENGINE_CATALOG.map((m) => [m.id, m.modality, m.shortLabel, m.runtimeTag, "browser", m.label]),
  ...manifest.backendModels.map((m) => [m.id, m.category, m.shortLabel, m.runtime, m.tier, m.label]),
];
export { urls, engines, tasks, sources, spec, groups, label, pose, hand, options, comparisons };
export const catalog = {
  schemaVersion: 1,
  tasks: tasks.map(({ terms, ...t }) => ({
    ...t,
    page: "./#" + t.id,
    reference: t.url + ".md.txt",
    action: comparisons[t.id] ? "compare" : t.platforms.includes("Web") ? "provider-demo" : "setup",
    models: comparisons[t.id] ?? [],
  })),
  engines: engines.map(([id, category, title, runtime, tier]) => ({
    id,
    category,
    title,
    runtime,
    tier,
    action: "check-prerequisites",
    source:
      "https://github.com/wpulier/spatial-tracker/blob/main/" +
      (tier === "browser" ? "src/protocol.ts" : "manifest/spatial-tracker-manifest.json"),
  })),
  playwright: [
    "For action compare only, open the task page relative to this JSON in Chromium with WebGL. Keep inputs local.",
    "Use the included sample or setInputFiles on #media-file with a local image/video. Wait for #run:enabled.",
    "Use selectOption on [data-pick='0'] and [data-pick='1'] with two distinct zero-based indices into task.models. Each uses MediaPipe Tasks Vision, CPU, IMAGE mode, decoded orientation, a shared canvas and default thresholds unless specified.",
    "For video use the #timeline range in seconds. Wait for #run:enabled. Click #run, then wait for #report[data-state='done']. Inspect both statuses. An empty result, a failure and a detection are distinct.",
    "Capture the download from #export-run. Repeat at requested timestamps. Compare only like landmarks and preserve failures. Never infer accuracy without independent labels. To review use #import-run with matching input loaded.",
    "For provider-demo and setup follow the task reference on a supported platform. For check-prerequisites inspect the given registry source by exact ID before trying local setup.",
  ],
};
