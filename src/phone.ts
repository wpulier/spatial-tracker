/**
 * Lightweight phone camera WebRTC sender entrypoint (`@spatial-tracker/sdk/phone`).
 *
 * Exports only `<SpatialTrackerPhoneSender />` with zero Studio, Three.js,
 * MediaPipe, or ONNX imports so downstream apps can host QR phone capture
 * routes with a tiny bundle.
 */

export {
  SpatialTrackerPhoneSender,
  type SpatialTrackerPhoneSenderProps,
} from "./react/SpatialTrackerPhoneSender";
