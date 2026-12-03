export * from "./protocol";
export type {
  BrowserEnginePlugin,
  BrowserEngineRuntimeInfo,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginAssetOptions,
  BrowserPluginContext,
  CategoryMetricScorer,
  GymGauntletContext,
  GymScenarioPlugin,
  GymStageToolId,
  GymStepContext,
  GymStepResult,
  GymViewport,
  OverlayDrawContext,
  OverlayRendererPlugin,
  StageBackdropMode,
} from "./core/plugin-types";
export * from "./core/registry";
export * from "./core/serving-controls";
export * from "./core/defaults-store";
export * from "./core/projects-store";
export * from "./core/session-store";
export * from "./channel";
export * from "./processors/one-euro";
export * from "./processors/kinematics";
export * from "./processors/kinematics-3d";
export * from "./processors/avatar-solver";
export * from "./processors/action-engine";
export * from "./processors/projector-calibration";
export * from "./processors/response-curves";
export * from "./processors/hand-anatomy";
export * from "./processors/face-body-gestures";
export * from "./processors/gesture-engine";
export * from "./processors/scenarios-multimodal";
export * from "./processors/gym-evaluator";
export * from "./processors/subject-tracker";
export * from "./processors/edges-lines-processor";
export * from "./processors/edge-lock";
export * from "./processors/lane-scheduler";
export * from "./processors/abc-benchmark";
export * from "./sources/qr-svg";
export * from "./sources/webcam-source";
export * from "./sources/phone-qr-source";
export * from "./sources/recorded-video-source";
export * from "./sources/webaudio-vad-source";
export * from "./sources/backend-client";
export { TrackerStore } from "./runtime/tracker-store";
export type { TrackerStoreOptions } from "./runtime/controllers/types";
export * from "./react/provider";
export { SpatialOverlayCanvas, type SpatialOverlayCanvasProps } from "./react/SpatialOverlayCanvas";
export { BlackmagicConnectCard, type BlackmagicConnectCardProps } from "./react/BlackmagicConnectCard";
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
  useEdgeLock,
  type UseEdgeLockOptions,
  type UseEdgeLockResult,
} from "./react/useEdgeLock";
export { VerifiedModelPill, type VerifiedModelPillProps } from "./react/VerifiedModelPill";
export { SessionDirtyBar, type SessionDirtyBarProps } from "./react/SessionDirtyBar";
export { StudioTopBar, type StudioTabId, type StudioTopBarProps } from "./react/StudioTopBar";
export { GestureFlipStrip, type GestureFlipStripProps } from "./react/GestureFlipStrip";
export {
  ValidationHeroStage,
  type StageTelemetrySnapshot,
  type ValidationHeroStageProps,
  type VerdictRedFlashMap,
} from "./react/ValidationHeroStage";
export { GymInspectorPanel, type GymInspectorPanelProps } from "./react/GymInspectorPanel";
export { GymQuickJump, type GymQuickJumpProps } from "./react/GymQuickJump";
export { ModelSignalsXRay, type ModelSignalsXRayProps } from "./react/ModelSignalsXRay";
export { ServingTuneDrawer, type ServingTuneDrawerProps } from "./react/ServingTuneDrawer";
export { GymView, type GymViewProps } from "./react/GymView";
export { SandboxView, type SandboxViewProps } from "./react/SandboxView";
export { CompareView, type CompareViewProps } from "./react/CompareView";
export { DefaultsHubView, type DefaultsHubViewProps } from "./react/DefaultsHubView";
export { PoweringView, type PoweringViewProps } from "./react/PoweringView";
export { TrackerServiceBadge, type TrackerServiceBadgeProps } from "./react/TrackerServiceBadge";
export { ProjectGestureBar, type ProjectGestureBarProps } from "./react/ProjectGestureBar";
export {
  HandOrthoTriViewCanvas,
  type HandOrthoTriViewCanvasProps,
} from "./react/HandOrthoTriViewCanvas";
export {
  drawHandOrthoPanel,
  HAND_ORTHO_BONES,
  type DrawHandOrthoPanelOptions,
  type HandOrthoRenderEntry,
} from "./react/overlays/hand-ortho-renderer";
export { ModelsHardwareModal, type ModelsHardwareModalProps } from "./react/ModelsHardwareModal";
export {
  SpatialTrackerStudio,
  type SpatialTrackerStudioProps,
} from "./react/SpatialTrackerStudio";
export {
  SpatialTrackerPhoneSender,
  type SpatialTrackerPhoneSenderProps,
} from "./react/SpatialTrackerPhoneSender";
