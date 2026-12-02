/**
 * Session capture entrypoint (`@spatial-tracker/sdk/capture`).
 *
 * Lets any app that consumes the tracker record test footage in place: the original camera video,
 * the overlay video, the live trace and session metadata go to the hub's dataset vault as separate
 * files, optionally into a QA study (docs/QA_STUDIES.md). No Studio, Three.js, MediaPipe or ONNX imports.
 */
export {
  DualSessionRecorder,
  serializeFrameToTraceRow,
  type DualCaptureFlag,
  type DualCaptureResult,
  type DualSessionRecorderOptions,
} from "./react/datasets/dual-session-recorder";
export {
  buildRecordedSessionForm,
  uploadRecordedSession,
  type UploadRecordedSessionResult,
} from "./react/datasets/upload-recorded-session";
export {
  useSessionRecorder,
  type SessionRecorderState,
  type UseSessionRecorderOptions,
} from "./react/datasets/use-session-recorder";
export {
  clipPageUrl,
  createStudy,
  fetchStudies,
  studyPageUrl,
  toStudyId,
  type FootageRequest,
  type NewStudy,
  type StudySummary,
} from "./react/datasets/studies-api";
export type { SpatialOverlayCaptureRefs } from "./react/SpatialOverlayCanvas";
