/**
 * AUTO-GENERATED from `manifest/spatial-tracker-manifest.json` via `make manifest-sync`.
 * Do NOT hand-edit — update Python plugins / manifest generator and re-run `make manifest-sync`.
 */

import type { DimensionSupportLevel, ModalityId } from "../protocol";

export type BackendWorkerPool = "ane" | "inproc-fast" | "worker-onnx" | "worker-heavy";

export interface BackendModelManifestEntry {
  readonly id: string;
  readonly category: ModalityId;
  readonly label: string;
  readonly shortLabel: string;
  readonly runtime: string;
  readonly runtimeTag: string;
  readonly lane: string;
  readonly tier: string;
  readonly backendTask: string;
  readonly extraTasks: readonly string[];
  readonly aneTask: string | null;
  readonly downloadKey: string | null;
  readonly multiSubject: boolean;
  readonly workerPool: BackendWorkerPool;
  readonly dimensionSupport?: Readonly<Record<string, DimensionSupportLevel>>;
}

export interface DownloadKeyManifestEntry {
  readonly filename: string;
  readonly modality: string;
  readonly engineId: string;
  readonly size: string;
  readonly downloadable: boolean;
}

export const MANIFEST_VERSION = 1 as const;

export const MANIFEST_MODALITIES: readonly ModalityId[] = [
  "hands",
  "face",
  "pose",
  "subjects",
  "segmentation",
  "depth",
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
  "wildlifeDocs"
] as const;

export const MANIFEST_LEGACY_ENGINE_ALIASES: Readonly<Record<string, string>> = {
  "backend:video-depth-anything": "backend:depth-anything-v2-onnx"
} as const;

export const MANIFEST_DOWNLOAD_KEYS: Readonly<Record<string, DownloadKeyManifestEntry>> = {
  "da2-coreml": {
    "filename": "DepthAnythingV2SmallF16.mlpackage",
    "modality": "depth",
    "engineId": "backend:da2-coreml",
    "size": "~48 MB FP16 .mlpackage (ANE)",
    "downloadable": true
  },
  "da2-metric-indoor": {
    "filename": "da2-metric-indoor-small",
    "modality": "depth",
    "engineId": "backend:da2-metric-indoor",
    "size": "~95 MB FP16 (MPS Meters)",
    "downloadable": true
  },
  "da3-small": {
    "filename": "depth-anything-v2-small-fp16.onnx",
    "modality": "depth",
    "engineId": "backend:depth-anything-v2-onnx",
    "size": "~47 MB FP16 ONNX",
    "downloadable": true
  },
  "da3-onnx": {
    "filename": "da3-small-onnx",
    "modality": "depth",
    "engineId": "backend:depth-anything-v3",
    "size": "~100 MB FP32 ONNX",
    "downloadable": true
  },
  "da3-coreml": {
    "filename": "DepthAnything3Small.mlpackage",
    "modality": "depth",
    "engineId": "backend:da3-coreml",
    "size": "~66 MB FP16 .mlpackage (ANE)",
    "downloadable": true
  },
  "moge-2": {
    "filename": "moge2.onnx",
    "modality": "depth",
    "engineId": "backend:moge2",
    "size": "~95 MB ONNX",
    "downloadable": false
  },
  "depth-pro-2": {
    "filename": "DepthPro2.mlpackage",
    "modality": "depth",
    "engineId": "backend:apple-depth-pro",
    "size": "CoreML .mlpackage",
    "downloadable": false
  },
  "rvm-mobilenetv3": {
    "filename": "rvm_mobilenetv3_fp32.onnx",
    "modality": "segmentation",
    "engineId": "backend:rvm",
    "size": "~15 MB FP32 ONNX",
    "downloadable": true
  },
  "birefnet-lite": {
    "filename": "birefnet-lite.onnx",
    "modality": "segmentation",
    "engineId": "backend:birefnet-lite",
    "size": "~95 MB FP16/ONNX",
    "downloadable": false
  },
  "sapiens-parts": {
    "filename": "sapiens-0.3b-seg.onnx",
    "modality": "segmentation",
    "engineId": "backend:sapiens-parts",
    "size": "~180 MB ONNX",
    "downloadable": false
  },
  "efficienttam": {
    "filename": "efficienttam.onnx",
    "modality": "segmentation",
    "engineId": "backend:efficienttam",
    "size": "~38 MB ONNX",
    "downloadable": false
  },
  "edgetam": {
    "filename": "edgetam.onnx",
    "modality": "segmentation",
    "engineId": "backend:edgetam",
    "size": "~42 MB ONNX",
    "downloadable": false
  },
  "yolo26n": {
    "filename": "yolo26n.onnx",
    "modality": "objects",
    "engineId": "backend:yolo26",
    "size": "~10 MB ONNX",
    "downloadable": false
  },
  "yoloe26": {
    "filename": "yoloe-26s.onnx",
    "modality": "objects",
    "engineId": "backend:yoloe-26",
    "size": "~28 MB ONNX",
    "downloadable": false
  },
  "rf-detr": {
    "filename": "rf-detr-nano.onnx",
    "modality": "objects",
    "engineId": "backend:rf-detr",
    "size": "~45 MB ONNX",
    "downloadable": false
  },
  "dfine-seg": {
    "filename": "dfine-seg.onnx",
    "modality": "objects",
    "engineId": "backend:dfine-seg",
    "size": "~42 MB ONNX",
    "downloadable": false
  },
  "wilor-mini": {
    "filename": "wilor-mini.onnx",
    "modality": "hands",
    "engineId": "backend:wilor-mini",
    "size": "~95 MB ONNX",
    "downloadable": false
  },
  "hamba": {
    "filename": "hamba.onnx",
    "modality": "hands",
    "engineId": "backend:hamba",
    "size": "~75 MB ONNX",
    "downloadable": false
  },
  "unigaze": {
    "filename": "unigaze.onnx",
    "modality": "face",
    "engineId": "backend:unigaze",
    "size": "~45 MB ONNX",
    "downloadable": false
  },
  "gaze-lle": {
    "filename": "gaze_lle.onnx",
    "modality": "face",
    "engineId": "backend:gaze-lle",
    "size": "~65 MB ONNX",
    "downloadable": false
  },
  "3ddfa-v3": {
    "filename": "3ddfa_v3.onnx",
    "modality": "face",
    "engineId": "backend:3ddfa-v3",
    "size": "~52 MB ONNX",
    "downloadable": false
  },
  "l2cs-gaze": {
    "filename": "l2cs_gaze.onnx",
    "modality": "face",
    "engineId": "backend:l2cs-gaze",
    "size": "~45 MB ONNX",
    "downloadable": false
  },
  "pear-smplx": {
    "filename": "pear_ehms.onnx",
    "modality": "pose",
    "engineId": "backend:pear-smplx",
    "size": "~160 MB ONNX / TorchScript",
    "downloadable": false
  },
  "nlf-s": {
    "filename": "nlf-s.onnx",
    "modality": "pose",
    "engineId": "backend:nlf-s",
    "size": "~88 MB ONNX / TorchScript",
    "downloadable": false
  },
  "sat-hmr": {
    "filename": "sat_hmr.onnx",
    "modality": "pose",
    "engineId": "backend:sat-hmr",
    "size": "~190 MB ONNX / TorchScript",
    "downloadable": false
  },
  "skateformer-online": {
    "filename": "skateformer_online.onnx",
    "modality": "pose",
    "engineId": "backend:skateformer-online",
    "size": "~12 MB ONNX",
    "downloadable": false
  },
  "neuflow-v2": {
    "filename": "neuflow_v2.onnx",
    "modality": "motion",
    "engineId": "backend:neuflow-v2",
    "size": "~18 MB ONNX",
    "downloadable": false
  },
  "dsine": {
    "filename": "dsine.onnx",
    "modality": "geometry",
    "engineId": "backend:dsine-normals",
    "size": "~60 MB ONNX",
    "downloadable": false
  },
  "mlsd-lines": {
    "filename": "mlsd_large_512.onnx",
    "modality": "geometry",
    "engineId": "backend:mlsd-lines",
    "size": "~6 MB ONNX (CoreML EP)",
    "downloadable": true
  },
  "teed-edges": {
    "filename": "teed.onnx",
    "modality": "geometry",
    "engineId": "backend:teed-edges",
    "size": "~243 KB ONNX (MIT)",
    "downloadable": true
  },
  "deeplsd-lines": {
    "filename": "deeplsd_wireframe.onnx",
    "modality": "geometry",
    "engineId": "backend:deeplsd-lines",
    "size": "~33 MB ONNX (CoreML EP)",
    "downloadable": true
  },
  "silero-vad": {
    "filename": "silero_vad.onnx",
    "modality": "audio",
    "engineId": "backend:silero-vad",
    "size": "~2 MB ONNX",
    "downloadable": true
  },
  "zero-dce-plus": {
    "filename": "zero_dce_plus.onnx",
    "modality": "preprocess",
    "engineId": "backend:zero-dce-plus",
    "size": "~1 MB ONNX",
    "downloadable": false
  },
  "yamnet": {
    "filename": "yamnet.tflite",
    "modality": "acoustic",
    "engineId": "backend:yamnet-events",
    "size": "~4 MB TFLite",
    "downloadable": true
  },
  "yoloe26m": {
    "filename": "yoloe-26m-seg.pt",
    "modality": "objects",
    "engineId": "backend:yoloe-26m",
    "size": "~52 MB PyTorch/MPS",
    "downloadable": false
  },
  "rmbg-2": {
    "filename": "rmbg-2.0.onnx",
    "modality": "segmentation",
    "engineId": "backend:rmbg-2",
    "size": "~180 MB ONNX",
    "downloadable": false
  },
  "hsemotion": {
    "filename": "hsemotion.onnx",
    "modality": "affect",
    "engineId": "backend:hsemotion",
    "size": "~16 MB ONNX",
    "downloadable": false
  },
  "rhythmformer": {
    "filename": "rhythmformer.onnx",
    "modality": "biometrics",
    "engineId": "backend:rhythmformer-rppg",
    "size": "~32 MB ONNX",
    "downloadable": false
  },
  "cotracker3": {
    "filename": "cotracker3.onnx",
    "modality": "pointTrack",
    "engineId": "backend:cotracker3",
    "size": "~95 MB ONNX",
    "downloadable": false
  },
  "geocalib": {
    "filename": "geocalib.onnx",
    "modality": "geometry",
    "engineId": "backend:geocalib",
    "size": "~65 MB ONNX",
    "downloadable": false
  },
  "apple-sharp": {
    "filename": "sharp_installed.marker",
    "modality": "scene3d",
    "engineId": "backend:apple-sharp-splat",
    "size": "PyTorch MPS package",
    "downloadable": false
  },
  "vggt-3d": {
    "filename": "vggt-1b.pt",
    "modality": "scene3d",
    "engineId": "backend:vggt-3d",
    "size": "~2.0 GB MPS",
    "downloadable": false
  }
};

export const MANIFEST_BACKEND_MODELS: readonly BackendModelManifestEntry[] = [
  {
    "id": "backend:apple-vision-hands",
    "category": "hands",
    "label": "Apple Vision 6-Hand Pose (macOS ANE)",
    "shortLabel": "Apple Vision Hands",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "hands",
    "extraTasks": [],
    "aneTask": "hands",
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "ane",
    "dimensionSupport": {
      "hands:cursor": "native",
      "hands:chords": "native",
      "hands:signs": "derived",
      "hands:skeleton-3d": "derived"
    }
  },
  {
    "id": "backend:mediapipe-hands",
    "category": "hands",
    "label": "MediaPipe Hands (Python Local)",
    "shortLabel": "Python MP Hands",
    "runtime": "onnx",
    "runtimeTag": "Python",
    "lane": "fast-60hz",
    "tier": "downloadable",
    "backendTask": "mediapipe-hands",
    "extraTasks": [
      "hands"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "hands:cursor": "native",
      "hands:chords": "native",
      "hands:signs": "derived",
      "hands:skeleton-3d": "native"
    }
  },
  {
    "id": "backend:wilor-mini",
    "category": "hands",
    "label": "WiLoR-mini 3D MANO Hands (ONNX)",
    "shortLabel": "WiLoR-mini",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "wilor-mini",
    "extraTasks": [
      "hands"
    ],
    "aneTask": null,
    "downloadKey": "wilor-mini",
    "multiSubject": true,
    "workerPool": "worker-heavy"
  },
  {
    "id": "backend:hamba",
    "category": "hands",
    "label": "Hamba Graph-Mamba 3D Hands (SSM)",
    "shortLabel": "Hamba SSM",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "hamba",
    "extraTasks": [
      "hands"
    ],
    "aneTask": null,
    "downloadKey": "hamba",
    "multiSubject": true,
    "workerPool": "worker-heavy"
  },
  {
    "id": "backend:apple-vision-face",
    "category": "face",
    "label": "Apple Vision Multi-Face + Iris Gaze (ANE)",
    "shortLabel": "Apple Vision Face",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "face",
    "extraTasks": [],
    "aneTask": "face",
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "ane",
    "dimensionSupport": {
      "face:eye-gaze": "native",
      "face:expressions-52": "derived",
      "face:head-6dof": "native",
      "face:mesh-478": "derived",
      "face:metric-ipd": "derived",
      "face:visemes": "derived",
      "face:identity-reid": "unsupported",
      "face:bio-quality": "native"
    }
  },
  {
    "id": "backend:insightface-reid",
    "category": "face",
    "label": "InsightFace Multi-Face + 512-d ArcFace Re-ID",
    "shortLabel": "InsightFace Re-ID",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "slow-3hz",
    "tier": "downloadable",
    "backendTask": "insightface",
    "extraTasks": [
      "face"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "face:eye-gaze": "unsupported",
      "face:expressions-52": "derived",
      "face:head-6dof": "native",
      "face:mesh-478": "derived",
      "face:metric-ipd": "derived",
      "face:visemes": "derived",
      "face:identity-reid": "native",
      "face:bio-quality": "native"
    }
  },
  {
    "id": "backend:unigaze",
    "category": "face",
    "label": "UniGaze Self-Supervised MAE Eye Gaze",
    "shortLabel": "UniGaze MAE",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "gaze",
    "extraTasks": [
      "face"
    ],
    "aneTask": null,
    "downloadKey": "unigaze",
    "multiSubject": false,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:gaze-lle",
    "category": "face",
    "label": "Gaze-LLE Scene Gaze Target Heatmap",
    "shortLabel": "Gaze-LLE",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "gaze",
    "extraTasks": [
      "face"
    ],
    "aneTask": null,
    "downloadKey": "gaze-lle",
    "multiSubject": false,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:3ddfa-v3",
    "category": "face",
    "label": "3DDFA-V3 Wide-Angle 3D Face Alignment",
    "shortLabel": "3DDFA-V3",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "gaze",
    "extraTasks": [
      "face"
    ],
    "aneTask": null,
    "downloadKey": "3ddfa-v3",
    "multiSubject": false,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:l2cs-gaze",
    "category": "face",
    "label": "2-Stage L2CS-Net True Eye Gaze (ONNX)",
    "shortLabel": "L2CS Gaze",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "gaze",
    "extraTasks": [
      "face"
    ],
    "aneTask": null,
    "downloadKey": "l2cs-gaze",
    "multiSubject": false,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:apple-vision-body3d",
    "category": "pose",
    "label": "Apple Vision 3D Body Pose (17 Metric Joints \u00b7 ANE)",
    "shortLabel": "Apple Vision 3D",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "medium-25hz",
    "tier": "ready",
    "backendTask": "body3d",
    "extraTasks": [
      "pose"
    ],
    "aneTask": "body3d",
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "ane",
    "dimensionSupport": {
      "pose:walk-corridor": "native",
      "pose:biomechanics": "native",
      "pose:avatar-3d": "native"
    }
  },
  {
    "id": "backend:apple-vision-body2d",
    "category": "pose",
    "label": "Apple Vision Multi-Person 2D Body Pose (19pt \u00b7 ANE)",
    "shortLabel": "Apple Vision 2D",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "body2d",
    "extraTasks": [
      "pose"
    ],
    "aneTask": "body2d",
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "ane",
    "dimensionSupport": {
      "pose:walk-corridor": "native",
      "pose:biomechanics": "derived",
      "pose:avatar-3d": "unsupported"
    }
  },
  {
    "id": "backend:arkit-vmc-body",
    "category": "pose",
    "label": "iPhone ARKit + LiDAR 91-Joint (VMC/OSC 60Hz)",
    "shortLabel": "ARKit 91-Joint",
    "runtime": "external",
    "runtimeTag": "ARKit/VMC",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "arkit-vmc",
    "extraTasks": [
      "pose"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "pose:walk-corridor": "native",
      "pose:biomechanics": "native",
      "pose:avatar-3d": "native"
    }
  },
  {
    "id": "backend:rtmw3d",
    "category": "pose",
    "label": "RTMW3D-x 133-pt Whole-Body + Feet + Hands",
    "shortLabel": "RTMW3D 133-pt",
    "runtime": "coreml-ep",
    "runtimeTag": "ORT/CoreML",
    "lane": "medium-25hz",
    "tier": "downloadable",
    "backendTask": "rtmw3d",
    "extraTasks": [
      "pose"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "pose:walk-corridor": "native",
      "pose:biomechanics": "native",
      "pose:avatar-3d": "derived"
    }
  },
  {
    "id": "backend:rtmo",
    "category": "pose",
    "label": "RTMO One-Stage Crowd Pose (rtmlib)",
    "shortLabel": "RTMO Crowd",
    "runtime": "coreml-ep",
    "runtimeTag": "ORT",
    "lane": "medium-25hz",
    "tier": "downloadable",
    "backendTask": "rtmo",
    "extraTasks": [
      "pose"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "pose:walk-corridor": "native",
      "pose:biomechanics": "native",
      "pose:avatar-3d": "unsupported"
    }
  },
  {
    "id": "backend:pear-smplx",
    "category": "pose",
    "label": "PEAR Unified SMPL-X + FLAME Avatar (SIGGRAPH '26)",
    "shortLabel": "PEAR SMPL-X",
    "runtime": "onnx",
    "runtimeTag": "MPS/ORT",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "pear-smplx",
    "extraTasks": [
      "pose"
    ],
    "aneTask": null,
    "downloadKey": "pear-smplx",
    "multiSubject": false,
    "workerPool": "worker-heavy",
    "dimensionSupport": {
      "pose:walk-corridor": "native",
      "pose:biomechanics": "native",
      "pose:avatar-3d": "native"
    }
  },
  {
    "id": "backend:nlf-s",
    "category": "pose",
    "label": "Neural Localizer Fields NLF-S (3D Body+SMPL-X)",
    "shortLabel": "NLF-S 3D",
    "runtime": "onnx",
    "runtimeTag": "MPS/ORT",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "nlf-s",
    "extraTasks": [
      "pose"
    ],
    "aneTask": null,
    "downloadKey": "nlf-s",
    "multiSubject": true,
    "workerPool": "worker-heavy",
    "dimensionSupport": {
      "pose:walk-corridor": "native",
      "pose:biomechanics": "native",
      "pose:avatar-3d": "native"
    }
  },
  {
    "id": "backend:sat-hmr",
    "category": "pose",
    "label": "SAT-HMR Multi-Person 3D SMPL-X (CVPR '25)",
    "shortLabel": "SAT-HMR Multi",
    "runtime": "onnx",
    "runtimeTag": "MPS/ORT",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "sat-hmr",
    "extraTasks": [
      "pose"
    ],
    "aneTask": null,
    "downloadKey": "sat-hmr",
    "multiSubject": true,
    "workerPool": "worker-heavy",
    "dimensionSupport": {
      "pose:walk-corridor": "native",
      "pose:biomechanics": "native",
      "pose:avatar-3d": "native"
    }
  },
  {
    "id": "backend:botsort",
    "category": "subjects",
    "label": "BoT-SORT Kalman + Velocity Multi-Person MOT",
    "shortLabel": "BoT-SORT MOT",
    "runtime": "python",
    "runtimeTag": "Python",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "subjects",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "subjects:operator-lock": "native",
      "subjects:room-radar": "native"
    }
  },
  {
    "id": "backend:botsort-reid",
    "category": "subjects",
    "label": "BoT-SORT + Persistent Appearance / Face Re-ID",
    "shortLabel": "BoT-SORT Re-ID",
    "runtime": "python",
    "runtimeTag": "Python",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "subjects",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "subjects:operator-lock": "native",
      "subjects:room-radar": "native"
    }
  },
  {
    "id": "backend:bytetrack",
    "category": "subjects",
    "label": "ByteTrack High-Speed IoU Multi-Person Tracker",
    "shortLabel": "ByteTrack",
    "runtime": "python",
    "runtimeTag": "Python",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "subjects",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "subjects:operator-lock": "native",
      "subjects:room-radar": "derived"
    }
  },
  {
    "id": "backend:apple-vision-person-instances",
    "category": "segmentation",
    "label": "Apple Vision 4-Person Instance Masks (ANE)",
    "shortLabel": "Vision 4-Person",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "person-instances",
    "extraTasks": [
      "segmentation"
    ],
    "aneTask": "person-instances",
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "ane",
    "dimensionSupport": {
      "segmentation:cutout": "native",
      "segmentation:alpha-fx": "native"
    }
  },
  {
    "id": "backend:apple-vision-foreground-lift",
    "category": "segmentation",
    "label": "Apple Vision Foreground Object Lift (ANE)",
    "shortLabel": "Vision Obj Lift",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "foreground",
    "extraTasks": [
      "segmentation"
    ],
    "aneTask": "foreground",
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "ane",
    "dimensionSupport": {
      "segmentation:cutout": "native",
      "segmentation:alpha-fx": "native"
    }
  },
  {
    "id": "backend:apple-vision-seg",
    "category": "segmentation",
    "label": "Apple Vision Person Silhouette (ANE)",
    "shortLabel": "Vision Silhouette",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "seg",
    "extraTasks": [
      "segmentation"
    ],
    "aneTask": "seg",
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "segmentation:cutout": "native",
      "segmentation:alpha-fx": "derived"
    }
  },
  {
    "id": "backend:rvm",
    "category": "segmentation",
    "label": "RobustVideoMatting Hair-Strand Alpha (ONNX)",
    "shortLabel": "RVM Hair Alpha",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "downloadable",
    "backendTask": "rvm",
    "extraTasks": [
      "segmentation"
    ],
    "aneTask": null,
    "downloadKey": "rvm-mobilenetv3",
    "multiSubject": false,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "segmentation:cutout": "native",
      "segmentation:alpha-fx": "native"
    }
  },
  {
    "id": "backend:birefnet-lite",
    "category": "segmentation",
    "label": "BiRefNet-lite High-Res Dichotomous Matting (ONNX)",
    "shortLabel": "BiRefNet-lite",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "slow-3hz",
    "tier": "exportable",
    "backendTask": "birefnet",
    "extraTasks": [
      "segmentation"
    ],
    "aneTask": null,
    "downloadKey": "birefnet-lite",
    "multiSubject": false,
    "workerPool": "worker-heavy"
  },
  {
    "id": "backend:sapiens-parts",
    "category": "segmentation",
    "label": "Meta Sapiens-0.3B 28-Class Body-Part Parser (ONNX)",
    "shortLabel": "Sapiens 28-Part",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "slow-3hz",
    "tier": "exportable",
    "backendTask": "sapiens-parts",
    "extraTasks": [
      "segmentation"
    ],
    "aneTask": null,
    "downloadKey": "sapiens-parts",
    "multiSubject": true,
    "workerPool": "worker-heavy"
  },
  {
    "id": "backend:da2-metric-indoor",
    "category": "depth",
    "label": "Depth Anything V2 Metric Indoor (MPS \u00b7 Meters)",
    "shortLabel": "DA-V2 Metric",
    "runtime": "pytorch-mps",
    "runtimeTag": "MPS",
    "lane": "fast-60hz",
    "tier": "downloadable",
    "backendTask": "depth",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "da2-metric-indoor",
    "multiSubject": false,
    "workerPool": "worker-heavy",
    "dimensionSupport": {
      "depth:rangefinder": "native",
      "depth:slice-normals": "native"
    }
  },
  {
    "id": "backend:da2-coreml",
    "category": "depth",
    "label": "Apple CoreML Depth Anything V2 Small (ANE 518px)",
    "shortLabel": "DA-V2 CoreML ANE",
    "runtime": "coreml-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "downloadable",
    "backendTask": "depth",
    "extraTasks": [
      "coreml-depth-v2"
    ],
    "aneTask": "coreml-depth-v2",
    "downloadKey": "da2-coreml",
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "depth:rangefinder": "native",
      "depth:slice-normals": "native"
    }
  },
  {
    "id": "backend:da3-coreml",
    "category": "depth",
    "label": "Depth Anything V3 Small CoreML (ANE 504px)",
    "shortLabel": "DA3 CoreML ANE",
    "runtime": "coreml-ane",
    "runtimeTag": "ANE",
    "lane": "medium-25hz",
    "tier": "downloadable",
    "backendTask": "depth",
    "extraTasks": [
      "coreml-depth",
      "coreml-depth-v3"
    ],
    "aneTask": "coreml-depth",
    "downloadKey": "da3-coreml",
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "depth:rangefinder": "native",
      "depth:slice-normals": "native"
    }
  },
  {
    "id": "backend:depth-anything-v2-onnx",
    "category": "depth",
    "label": "Depth Anything V2 Small (FP16 Temporal ONNX)",
    "shortLabel": "Depth Anything V2",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "downloadable",
    "backendTask": "depth",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "da3-small",
    "multiSubject": false,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "depth:rangefinder": "native",
      "depth:slice-normals": "native"
    }
  },
  {
    "id": "backend:depth-anything-v3",
    "category": "depth",
    "label": "Depth Anything V3 Small (Real DA3 ONNX)",
    "shortLabel": "Depth Anything V3",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "downloadable",
    "backendTask": "depth",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "da3-onnx",
    "multiSubject": false,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "depth:rangefinder": "native",
      "depth:slice-normals": "native"
    }
  },
  {
    "id": "backend:moge2",
    "category": "depth",
    "label": "MoGe-2 Metric Geometry + Surface Normals (ONNX)",
    "shortLabel": "MoGe-2 Metric",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "depth",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "moge-2",
    "multiSubject": false,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "depth:rangefinder": "native",
      "depth:slice-normals": "native"
    }
  },
  {
    "id": "backend:apple-depth-pro",
    "category": "depth",
    "label": "Apple Depth Pro 2 Metric Depth (CoreML ANE)",
    "shortLabel": "Depth Pro 2",
    "runtime": "coreml-ane",
    "runtimeTag": "ANE",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "depth",
    "extraTasks": [
      "coreml-depth-pro"
    ],
    "aneTask": "coreml-depth-pro",
    "downloadKey": "depth-pro-2",
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "depth:rangefinder": "native",
      "depth:slice-normals": "native"
    }
  },
  {
    "id": "backend:apriltag-aruco",
    "category": "objects",
    "label": "AprilTag 36h11 + ArUco 4x4 6DoF Pose (OpenCV <2ms)",
    "shortLabel": "AprilTag 6DoF",
    "runtime": "opencv",
    "runtimeTag": "OpenCV",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "apriltag",
    "extraTasks": [
      "objects"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "objects:detect": "derived",
      "objects:6dof-wand": "native"
    }
  },
  {
    "id": "backend:apple-vision-barcodes",
    "category": "objects",
    "label": "Apple Vision QR & 1D/2D Barcode Scanner (ANE)",
    "shortLabel": "Vision Barcodes",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "barcodes",
    "extraTasks": [
      "objects"
    ],
    "aneTask": "barcodes",
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "ane",
    "dimensionSupport": {
      "objects:detect": "derived",
      "objects:6dof-wand": "native"
    }
  },
  {
    "id": "backend:yoloe-26",
    "category": "objects",
    "label": "YOLOE-26 Real-Time Open-Vocabulary Object ID",
    "shortLabel": "YOLOE-26 Open",
    "runtime": "onnx",
    "runtimeTag": "Ultralytics",
    "lane": "slow-3hz",
    "tier": "exportable",
    "backendTask": "yoloe-26",
    "extraTasks": [
      "objects"
    ],
    "aneTask": null,
    "downloadKey": "yoloe26",
    "multiSubject": true,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "objects:detect": "native",
      "objects:6dof-wand": "native"
    }
  },
  {
    "id": "backend:yolo26",
    "category": "objects",
    "label": "YOLO26 End-to-End NMS-Free 80-Class Detection",
    "shortLabel": "YOLO26 Nano",
    "runtime": "onnx",
    "runtimeTag": "Ultralytics",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "yolo26",
    "extraTasks": [
      "objects"
    ],
    "aneTask": null,
    "downloadKey": "yolo26n",
    "multiSubject": true,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "objects:detect": "native",
      "objects:6dof-wand": "derived"
    }
  },
  {
    "id": "backend:rf-detr",
    "category": "objects",
    "label": "RF-DETR-Nano Real-Time Transformer Detector",
    "shortLabel": "RF-DETR",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "objects",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "rf-detr",
    "multiSubject": true,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:dfine-seg",
    "category": "objects",
    "label": "D-FINE Dense Transformer Object + Mask",
    "shortLabel": "D-FINE Seg",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "objects",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "dfine-seg",
    "multiSubject": true,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:opencv-flow-lk",
    "category": "motion",
    "label": "OpenCV Farneback Dense Flow + 12-Frame LK Point Trails",
    "shortLabel": "OpenCV Flow + LK",
    "runtime": "opencv",
    "runtimeTag": "OpenCV",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "flow",
    "extraTasks": [
      "motion"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "motion:flow": "native",
      "motion:physics": "native"
    }
  },
  {
    "id": "backend:apple-vision-flow",
    "category": "motion",
    "label": "Apple Vision Optical Flow (macOS ANE)",
    "shortLabel": "Apple Vision Flow",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "medium-25hz",
    "tier": "ready",
    "backendTask": "flow",
    "extraTasks": [
      "motion"
    ],
    "aneTask": "flow",
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "motion:flow": "native",
      "motion:physics": "native"
    }
  },
  {
    "id": "backend:neuflow-v2",
    "category": "motion",
    "label": "NeuFlow v2 Neural Optical Flow (ONNX)",
    "shortLabel": "NeuFlow v2",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "flow",
    "extraTasks": [
      "motion"
    ],
    "aneTask": null,
    "downloadKey": "neuflow-v2",
    "multiSubject": false,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:elsed-lines",
    "category": "geometry",
    "label": "ELSED / Sub-Pixel LSD Wireframes + GeoCalib Horizon",
    "shortLabel": "ELSED + Horizon",
    "runtime": "opencv",
    "runtimeTag": "OpenCV",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "geometry",
    "extraTasks": [
      "edges",
      "lines"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "geometry:lines-horizon": "native",
      "geometry:manhattan-vp": "native"
    }
  },
  {
    "id": "backend:opencv-canny-hough",
    "category": "geometry",
    "label": "OpenCV Canny Edges + HoughLinesP (Local CPU)",
    "shortLabel": "OpenCV Canny+Lines",
    "runtime": "opencv",
    "runtimeTag": "OpenCV",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "geometry",
    "extraTasks": [
      "edges",
      "lines"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "geometry:lines-horizon": "native",
      "geometry:manhattan-vp": "native"
    }
  },
  {
    "id": "backend:mlsd-lines",
    "category": "geometry",
    "label": "M-LSD 512 Structural Wireframes (CoreML/ONNX)",
    "shortLabel": "M-LSD Structural",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "downloadable",
    "backendTask": "geometry",
    "extraTasks": [
      "edges",
      "lines"
    ],
    "aneTask": null,
    "downloadKey": "mlsd-lines",
    "multiSubject": false,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "geometry:lines-horizon": "native",
      "geometry:manhattan-vp": "native"
    }
  },
  {
    "id": "backend:teed-edges",
    "category": "geometry",
    "label": "TEED 58K Neural Structural Edges + Contours (ONNX)",
    "shortLabel": "TEED Neural Edges",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "fast-60hz",
    "tier": "downloadable",
    "backendTask": "geometry",
    "extraTasks": [
      "edges",
      "lines"
    ],
    "aneTask": null,
    "downloadKey": "teed-edges",
    "multiSubject": false,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "geometry:lines-horizon": "native",
      "geometry:manhattan-vp": "native"
    }
  },
  {
    "id": "backend:deeplsd-lines",
    "category": "geometry",
    "label": "DeepLSD Wireframe Attraction Field (ETH Zurich \u00b7 CoreML/ONNX)",
    "shortLabel": "DeepLSD Precision",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "downloadable",
    "backendTask": "geometry",
    "extraTasks": [
      "edges",
      "lines"
    ],
    "aneTask": null,
    "downloadKey": "deeplsd-lines",
    "multiSubject": false,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "geometry:lines-horizon": "native",
      "geometry:manhattan-vp": "native"
    }
  },
  {
    "id": "backend:dsine-normals",
    "category": "geometry",
    "label": "DSINE Per-Pixel Surface Normals (ONNX)",
    "shortLabel": "DSINE Normals",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "geometry",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "dsine",
    "multiSubject": false,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:apple-vision-ocr",
    "category": "semantics",
    "label": "Apple Vision Live OCR + QR/Barcodes (ANE)",
    "shortLabel": "Apple Vision OCR",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "ocr",
    "extraTasks": [
      "semantics"
    ],
    "aneTask": "ocr",
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "semantics:ocr-vlm": "native",
      "semantics:scene-desk": "native"
    }
  },
  {
    "id": "backend:apple-vision-classify",
    "category": "semantics",
    "label": "Apple Vision 1,000-Class Scene Classifier (ANE)",
    "shortLabel": "Vision 1K Tags",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "medium-25hz",
    "tier": "ready",
    "backendTask": "scene-classify",
    "extraTasks": [
      "semantics"
    ],
    "aneTask": "scene-classify",
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "semantics:ocr-vlm": "derived",
      "semantics:scene-desk": "native"
    }
  },
  {
    "id": "backend:mlx-smolvlm2",
    "category": "semantics",
    "label": "MLX SmolVLM2-500M Continuous Video VLM",
    "shortLabel": "MLX SmolVLM2",
    "runtime": "mlx",
    "runtimeTag": "MLX",
    "lane": "slow-3hz",
    "tier": "downloadable",
    "backendTask": "vlm",
    "extraTasks": [
      "semantics"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "worker-heavy",
    "dimensionSupport": {
      "semantics:ocr-vlm": "native",
      "semantics:scene-desk": "native"
    }
  },
  {
    "id": "backend:mlx-fastvlm",
    "category": "semantics",
    "label": "Apple FastVLM-0.5B Token-Slashed VLM (MLX)",
    "shortLabel": "MLX FastVLM",
    "runtime": "mlx",
    "runtimeTag": "MLX",
    "lane": "slow-3hz",
    "tier": "downloadable",
    "backendTask": "vlm",
    "extraTasks": [
      "semantics"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "worker-heavy",
    "dimensionSupport": {
      "semantics:ocr-vlm": "native",
      "semantics:scene-desk": "native"
    }
  },
  {
    "id": "backend:mlx-qwen3-vl",
    "category": "semantics",
    "label": "MLX Qwen2.5/3-VL Dense Visual Reasoning (4-bit)",
    "shortLabel": "MLX Qwen-VL",
    "runtime": "mlx",
    "runtimeTag": "MLX",
    "lane": "slow-3hz",
    "tier": "downloadable",
    "backendTask": "vlm",
    "extraTasks": [
      "semantics"
    ],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "worker-heavy",
    "dimensionSupport": {
      "semantics:ocr-vlm": "native",
      "semantics:scene-desk": "native"
    }
  },
  {
    "id": "backend:silero-vad",
    "category": "audio",
    "label": "Silero VAD Neural Voice Gate (ONNX <1ms)",
    "shortLabel": "Silero VAD",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "fast-60hz",
    "tier": "downloadable",
    "backendTask": "audio",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "silero-vad",
    "multiSubject": false,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "audio:vad-gate": "native",
      "audio:speech-pitch": "native"
    }
  },
  {
    "id": "backend:light-asd",
    "category": "audio",
    "label": "Light-ASD Multi-Person Active Speaker Detection",
    "shortLabel": "Light-ASD",
    "runtime": "python",
    "runtimeTag": "Python",
    "lane": "medium-25hz",
    "tier": "ready",
    "backendTask": "audio",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": true,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "audio:vad-gate": "derived",
      "audio:speech-pitch": "native"
    }
  },
  {
    "id": "backend:opencv-clahe-gamma",
    "category": "preprocess",
    "label": "Adaptive LAB CLAHE + Luminance Gamma (<1.5ms)",
    "shortLabel": "Dark CLAHE+Gamma",
    "runtime": "opencv",
    "runtimeTag": "OpenCV",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "preprocess",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "preprocess:dark-boost": "native",
      "preprocess:exposure-scope": "native"
    }
  },
  {
    "id": "backend:zero-dce-plus",
    "category": "preprocess",
    "label": "Zero-DCE++ Neural Low-Light Enhancement (ONNX)",
    "shortLabel": "Zero-DCE++",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "preprocess",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "zero-dce-plus",
    "multiSubject": false,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:rmbg-2",
    "category": "segmentation",
    "label": "RMBG-2.0 Studio Object & Hair Cutout (ONNX)",
    "shortLabel": "RMBG-2.0",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "seg",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "rmbg-2",
    "multiSubject": false,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:yoloe-26m",
    "category": "objects",
    "label": "YOLOE-26m High-Recall Open-Vocab (MPS)",
    "shortLabel": "YOLOE-26m",
    "runtime": "onnx",
    "runtimeTag": "MPS",
    "lane": "slow-3hz",
    "tier": "exportable",
    "backendTask": "yoloe-26m",
    "extraTasks": [
      "objects"
    ],
    "aneTask": null,
    "downloadKey": "yoloe26m",
    "multiSubject": true,
    "workerPool": "worker-heavy"
  },
  {
    "id": "backend:geocalib",
    "category": "geometry",
    "label": "GeoCalib Single-Image Gravity & FoV (ONNX)",
    "shortLabel": "GeoCalib",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "geometry",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "geocalib",
    "multiSubject": false,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:yamnet-events",
    "category": "acoustic",
    "label": "YAMNet 521-Class AudioSet Sound Events (TFLite)",
    "shortLabel": "YAMNet 521",
    "runtime": "onnx",
    "runtimeTag": "TFLite",
    "lane": "medium-25hz",
    "tier": "downloadable",
    "backendTask": "acoustic",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "yamnet",
    "multiSubject": false,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "acoustic:transients": "native",
      "acoustic:yamnet-521": "native"
    }
  },
  {
    "id": "backend:mlx-moonshine",
    "category": "acoustic",
    "label": "Apple MLX Moonshine Tiny Speech Commands",
    "shortLabel": "MLX Moonshine",
    "runtime": "mlx",
    "runtimeTag": "MLX Audio",
    "lane": "on-demand",
    "tier": "ready",
    "backendTask": "acoustic",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "worker-heavy",
    "dimensionSupport": {
      "acoustic:transients": "derived",
      "acoustic:yamnet-521": "unsupported"
    }
  },
  {
    "id": "backend:mlx-parakeet-tdt",
    "category": "acoustic",
    "label": "Apple MLX Parakeet-TDT-0.6B ASR",
    "shortLabel": "MLX Parakeet",
    "runtime": "mlx",
    "runtimeTag": "MLX Audio",
    "lane": "on-demand",
    "tier": "ready",
    "backendTask": "acoustic",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "worker-heavy",
    "dimensionSupport": {
      "acoustic:transients": "derived",
      "acoustic:yamnet-521": "unsupported"
    }
  },
  {
    "id": "backend:hsemotion",
    "category": "affect",
    "label": "HSEmotion Facial Expression & Valence AI (ONNX)",
    "shortLabel": "HSEmotion",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "affect",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "hsemotion",
    "multiSubject": false,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:rhythmformer-rppg",
    "category": "biometrics",
    "label": "RhythmFormer Neural Contactless rPPG (ONNX)",
    "shortLabel": "RhythmFormer",
    "runtime": "onnx",
    "runtimeTag": "ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "biometrics",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "rhythmformer",
    "multiSubject": false,
    "workerPool": "worker-onnx"
  },
  {
    "id": "backend:opencv-light-probe",
    "category": "optics",
    "label": "OpenCV LAB Spherical Light & Focus Probe (<2ms)",
    "shortLabel": "OpenCV Light Probe",
    "runtime": "opencv",
    "runtimeTag": "OpenCV",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "optics",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "optics:light-probe": "native",
      "optics:saliency-studio": "derived"
    }
  },
  {
    "id": "backend:apple-vision-saliency",
    "category": "optics",
    "label": "Apple Vision Attention Saliency Heatmap (ANE)",
    "shortLabel": "Apple Saliency",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "saliency",
    "extraTasks": [
      "optics"
    ],
    "aneTask": "saliency",
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "optics:light-probe": "derived",
      "optics:saliency-studio": "native"
    }
  },
  {
    "id": "backend:apple-vision-aesthetics",
    "category": "optics",
    "label": "Apple Vision Aesthetics & Lens Smudge (macOS ANE)",
    "shortLabel": "Apple Aesthetics",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "medium-25hz",
    "tier": "ready",
    "backendTask": "aesthetics",
    "extraTasks": [
      "optics"
    ],
    "aneTask": "aesthetics",
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "optics:light-probe": "native",
      "optics:saliency-studio": "native"
    }
  },
  {
    "id": "backend:apple-vision-track",
    "category": "pointTrack",
    "label": "Apple Vision Stateful Object Tracker (ANE)",
    "shortLabel": "Apple Track ANE",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "track-object",
    "extraTasks": [
      "pointTrack"
    ],
    "aneTask": "track-object",
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "pointTrack:sticky-pin": "native",
      "pointTrack:ruler-speed": "native"
    }
  },
  {
    "id": "backend:opencv-csrt-track",
    "category": "pointTrack",
    "label": "OpenCV CSRT + Lucas-Kanade Sticky Pin Tracker",
    "shortLabel": "OpenCV CSRT",
    "runtime": "opencv",
    "runtimeTag": "OpenCV",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "pointTrack",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "inproc-fast",
    "dimensionSupport": {
      "pointTrack:sticky-pin": "native",
      "pointTrack:ruler-speed": "native"
    }
  },
  {
    "id": "backend:cotracker3",
    "category": "pointTrack",
    "label": "CoTracker3 Dense Online Multi-Point Tracker",
    "shortLabel": "CoTracker3",
    "runtime": "onnx",
    "runtimeTag": "MPS/ONNX",
    "lane": "medium-25hz",
    "tier": "exportable",
    "backendTask": "pointTrack",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "cotracker3",
    "multiSubject": false,
    "workerPool": "worker-heavy"
  },
  {
    "id": "backend:mlx-molmo",
    "category": "grounding",
    "label": "Apple MLX Molmo Pixel-Exact Pointing",
    "shortLabel": "MLX Molmo",
    "runtime": "mlx",
    "runtimeTag": "MLX VLM",
    "lane": "on-demand",
    "tier": "ready",
    "backendTask": "grounding",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "worker-heavy",
    "dimensionSupport": {
      "grounding:phrase-locate": "native",
      "grounding:click-ask-loop": "native"
    }
  },
  {
    "id": "backend:mlx-qwen-grounding",
    "category": "grounding",
    "label": "Apple MLX Qwen-VL 2D Box Grounding",
    "shortLabel": "MLX Qwen Ground",
    "runtime": "mlx",
    "runtimeTag": "MLX VLM",
    "lane": "on-demand",
    "tier": "ready",
    "backendTask": "grounding",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "worker-heavy",
    "dimensionSupport": {
      "grounding:phrase-locate": "native",
      "grounding:click-ask-loop": "native"
    }
  },
  {
    "id": "backend:depth-pointcloud-3d",
    "category": "scene3d",
    "label": "Live Depth -> 3D Room Point Cloud (<45ms)",
    "shortLabel": "Depth->3D Cloud",
    "runtime": "onnx",
    "runtimeTag": "ONNX 3D",
    "lane": "on-demand",
    "tier": "ready",
    "backendTask": "scene3d",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "worker-onnx",
    "dimensionSupport": {
      "scene3d:freeze-orbit": "native",
      "scene3d:live-relief": "native"
    }
  },
  {
    "id": "backend:apple-sharp-splat",
    "category": "scene3d",
    "label": "Apple SHARP Sub-Second 3D Gaussian Splat (.PLY)",
    "shortLabel": "Apple SHARP",
    "runtime": "mlx",
    "runtimeTag": "MPS 3DGS",
    "lane": "on-demand",
    "tier": "exportable",
    "backendTask": "scene3d",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "apple-sharp",
    "multiSubject": false,
    "workerPool": "worker-heavy"
  },
  {
    "id": "backend:vggt-3d",
    "category": "scene3d",
    "label": "VGGT-1B Feed-Forward Multi-View 3D Scene",
    "shortLabel": "VGGT 3D",
    "runtime": "onnx",
    "runtimeTag": "MPS 3D",
    "lane": "on-demand",
    "tier": "exportable",
    "backendTask": "scene3d",
    "extraTasks": [],
    "aneTask": null,
    "downloadKey": "vggt-3d",
    "multiSubject": false,
    "workerPool": "worker-heavy"
  },
  {
    "id": "backend:apple-vision-document",
    "category": "wildlifeDocs",
    "label": "Apple Vision Document & Table Scanner (ANE)",
    "shortLabel": "Apple Docs ANE",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "medium-25hz",
    "tier": "ready",
    "backendTask": "document",
    "extraTasks": [
      "wildlifeDocs"
    ],
    "aneTask": "document",
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "wildlifeDocs:scanner": "native",
      "wildlifeDocs:table-pet-lab": "native"
    }
  },
  {
    "id": "backend:apple-vision-animal-pose",
    "category": "wildlifeDocs",
    "label": "Apple Vision 25-Joint Cat & Dog Skeleton (ANE)",
    "shortLabel": "Apple Pets ANE",
    "runtime": "apple-vision-ane",
    "runtimeTag": "ANE",
    "lane": "fast-60hz",
    "tier": "ready",
    "backendTask": "animal-pose",
    "extraTasks": [
      "wildlifeDocs"
    ],
    "aneTask": "animal-pose",
    "downloadKey": null,
    "multiSubject": false,
    "workerPool": "ane",
    "dimensionSupport": {
      "wildlifeDocs:scanner": "native",
      "wildlifeDocs:table-pet-lab": "native"
    }
  }
];

export const MANIFEST_BACKEND_DIMENSION_SUPPORT: Readonly<Record<string, Readonly<Record<string, DimensionSupportLevel>>>> = {
  "backend:apple-vision-hands": {
    "hands:cursor": "native",
    "hands:chords": "native",
    "hands:signs": "derived",
    "hands:skeleton-3d": "derived"
  },
  "backend:mediapipe-hands": {
    "hands:cursor": "native",
    "hands:chords": "native",
    "hands:signs": "derived",
    "hands:skeleton-3d": "native"
  },
  "backend:apple-vision-face": {
    "face:eye-gaze": "native",
    "face:expressions-52": "derived",
    "face:head-6dof": "native",
    "face:mesh-478": "derived",
    "face:metric-ipd": "derived",
    "face:visemes": "derived",
    "face:identity-reid": "unsupported",
    "face:bio-quality": "native"
  },
  "backend:insightface-reid": {
    "face:eye-gaze": "unsupported",
    "face:expressions-52": "derived",
    "face:head-6dof": "native",
    "face:mesh-478": "derived",
    "face:metric-ipd": "derived",
    "face:visemes": "derived",
    "face:identity-reid": "native",
    "face:bio-quality": "native"
  },
  "backend:apple-vision-body3d": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "native"
  },
  "backend:apple-vision-body2d": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "derived",
    "pose:avatar-3d": "unsupported"
  },
  "backend:arkit-vmc-body": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "native"
  },
  "backend:rtmw3d": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "derived"
  },
  "backend:rtmo": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "unsupported"
  },
  "backend:pear-smplx": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "native"
  },
  "backend:nlf-s": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "native"
  },
  "backend:sat-hmr": {
    "pose:walk-corridor": "native",
    "pose:biomechanics": "native",
    "pose:avatar-3d": "native"
  },
  "backend:botsort": {
    "subjects:operator-lock": "native",
    "subjects:room-radar": "native"
  },
  "backend:botsort-reid": {
    "subjects:operator-lock": "native",
    "subjects:room-radar": "native"
  },
  "backend:bytetrack": {
    "subjects:operator-lock": "native",
    "subjects:room-radar": "derived"
  },
  "backend:apple-vision-person-instances": {
    "segmentation:cutout": "native",
    "segmentation:alpha-fx": "native"
  },
  "backend:apple-vision-foreground-lift": {
    "segmentation:cutout": "native",
    "segmentation:alpha-fx": "native"
  },
  "backend:apple-vision-seg": {
    "segmentation:cutout": "native",
    "segmentation:alpha-fx": "derived"
  },
  "backend:rvm": {
    "segmentation:cutout": "native",
    "segmentation:alpha-fx": "native"
  },
  "backend:da2-metric-indoor": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native"
  },
  "backend:da2-coreml": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native"
  },
  "backend:da3-coreml": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native"
  },
  "backend:depth-anything-v2-onnx": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native"
  },
  "backend:depth-anything-v3": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native"
  },
  "backend:moge2": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native"
  },
  "backend:apple-depth-pro": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native"
  },
  "backend:apriltag-aruco": {
    "objects:detect": "derived",
    "objects:6dof-wand": "native"
  },
  "backend:apple-vision-barcodes": {
    "objects:detect": "derived",
    "objects:6dof-wand": "native"
  },
  "backend:yoloe-26": {
    "objects:detect": "native",
    "objects:6dof-wand": "native"
  },
  "backend:yolo26": {
    "objects:detect": "native",
    "objects:6dof-wand": "derived"
  },
  "backend:opencv-flow-lk": {
    "motion:flow": "native",
    "motion:physics": "native"
  },
  "backend:apple-vision-flow": {
    "motion:flow": "native",
    "motion:physics": "native"
  },
  "backend:elsed-lines": {
    "geometry:lines-horizon": "native",
    "geometry:manhattan-vp": "native"
  },
  "backend:opencv-canny-hough": {
    "geometry:lines-horizon": "native",
    "geometry:manhattan-vp": "native"
  },
  "backend:mlsd-lines": {
    "geometry:lines-horizon": "native",
    "geometry:manhattan-vp": "native"
  },
  "backend:teed-edges": {
    "geometry:lines-horizon": "native",
    "geometry:manhattan-vp": "native"
  },
  "backend:deeplsd-lines": {
    "geometry:lines-horizon": "native",
    "geometry:manhattan-vp": "native"
  },
  "backend:apple-vision-ocr": {
    "semantics:ocr-vlm": "native",
    "semantics:scene-desk": "native"
  },
  "backend:apple-vision-classify": {
    "semantics:ocr-vlm": "derived",
    "semantics:scene-desk": "native"
  },
  "backend:mlx-smolvlm2": {
    "semantics:ocr-vlm": "native",
    "semantics:scene-desk": "native"
  },
  "backend:mlx-fastvlm": {
    "semantics:ocr-vlm": "native",
    "semantics:scene-desk": "native"
  },
  "backend:mlx-qwen3-vl": {
    "semantics:ocr-vlm": "native",
    "semantics:scene-desk": "native"
  },
  "backend:silero-vad": {
    "audio:vad-gate": "native",
    "audio:speech-pitch": "native"
  },
  "backend:light-asd": {
    "audio:vad-gate": "derived",
    "audio:speech-pitch": "native"
  },
  "backend:opencv-clahe-gamma": {
    "preprocess:dark-boost": "native",
    "preprocess:exposure-scope": "native"
  },
  "backend:yamnet-events": {
    "acoustic:transients": "native",
    "acoustic:yamnet-521": "native"
  },
  "backend:mlx-moonshine": {
    "acoustic:transients": "derived",
    "acoustic:yamnet-521": "unsupported"
  },
  "backend:mlx-parakeet-tdt": {
    "acoustic:transients": "derived",
    "acoustic:yamnet-521": "unsupported"
  },
  "backend:opencv-light-probe": {
    "optics:light-probe": "native",
    "optics:saliency-studio": "derived"
  },
  "backend:apple-vision-saliency": {
    "optics:light-probe": "derived",
    "optics:saliency-studio": "native"
  },
  "backend:apple-vision-aesthetics": {
    "optics:light-probe": "native",
    "optics:saliency-studio": "native"
  },
  "backend:apple-vision-track": {
    "pointTrack:sticky-pin": "native",
    "pointTrack:ruler-speed": "native"
  },
  "backend:opencv-csrt-track": {
    "pointTrack:sticky-pin": "native",
    "pointTrack:ruler-speed": "native"
  },
  "backend:mlx-molmo": {
    "grounding:phrase-locate": "native",
    "grounding:click-ask-loop": "native"
  },
  "backend:mlx-qwen-grounding": {
    "grounding:phrase-locate": "native",
    "grounding:click-ask-loop": "native"
  },
  "backend:depth-pointcloud-3d": {
    "scene3d:freeze-orbit": "native",
    "scene3d:live-relief": "native"
  },
  "backend:apple-vision-document": {
    "wildlifeDocs:scanner": "native",
    "wildlifeDocs:table-pet-lab": "native"
  },
  "backend:apple-vision-animal-pose": {
    "wildlifeDocs:scanner": "native",
    "wildlifeDocs:table-pet-lab": "native"
  },
  "backend:video-depth-anything": {
    "depth:rangefinder": "native",
    "depth:slice-normals": "native"
  }
};
