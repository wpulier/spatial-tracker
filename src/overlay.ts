/**
 * Lightweight overlay entrypoint (`@spatial-tracker/sdk/overlay`).
 *
 * Exports ONLY the pure-Canvas <SpatialOverlayCanvas />, A/B/C slot constants,
 * and Product Profile catalog — zero imports of SpatialTrackerStudio, MediaPipe,
 * or ONNX — so downstream apps reveal the live tracker feed in < 50ms.
 */

export {
  SpatialOverlayCanvas,
  type SpatialOverlayCanvasProps,
} from "./react/SpatialOverlayCanvas";
export {
  ActiveGesturePill,
  useLiveGestureState,
  type ActiveGesturePillProps,
  type LiveGesturePillState,
} from "./react/ActiveGesturePill";
export {
  ModelTransitionOverlay,
  type ModelTransitionOverlayProps,
} from "./react/ModelTransitionOverlay";
export {
  drawGestureConnection,
  type DrawableGestureConnection,
  type GestureConnectionDrawOptions,
} from "./react/overlays/gesture-connection-overlay";
export {
  drawLockedSurfaces,
  type DrawLockedSurfacesOptions,
} from "./react/overlays/geometry-overlay";
export {
  computeCoverRect,
  resolveCoverRect,
} from "./react/overlays/heatmap-helpers";
export {
  drawHandOrthoPanel,
  HAND_ORTHO_BONES,
  type DrawHandOrthoPanelOptions,
  type HandOrthoRenderEntry,
} from "./react/overlays/hand-ortho-renderer";
export {
  HandOrthoTriViewCanvas,
  type HandOrthoTriViewCanvasProps,
} from "./react/HandOrthoTriViewCanvas";
export {
  TrackerServiceBadge,
  type TrackerServiceBadgeProps,
} from "./react/TrackerServiceBadge";
export {
  TrackerCameraControls,
  type TrackerCameraControlsProps,
} from "./react/TrackerCameraControls";
export {
  BlackmagicConnectCard,
  type BlackmagicConnectCardProps,
} from "./react/BlackmagicConnectCard";
export {
  ProjectGestureBar,
  type ProjectGestureBarProps,
} from "./react/ProjectGestureBar";
export { ABC_SLOTS, ALL_ABC_SUITE_IDS } from "./protocol";
export { BUILTIN_STACKS } from "./core/defaults-store";
