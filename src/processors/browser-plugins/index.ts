import type { BrowserEnginePlugin } from "../../core/plugin-types";
import { ArkitAffectPlugin } from "./arkit-affect.plugin";
import { DarkBoostPlugin } from "./dark-boost.plugin";
import { DepthAnythingWebGpuPlugin } from "./depth-anything-webgpu.plugin";
import { DepthProxyPlugin } from "./depth-proxy.plugin";
import { CanvasLightProbePlugin } from "./light-probe.plugin";
import { MediaPipeFacePlugin } from "./mediapipe-face.plugin";
import { MediaPipeGesturePlugin } from "./mediapipe-gesture.plugin";
import { MediaPipeHandsPlugin } from "./mediapipe-hands.plugin";
import { MediaPipeHolisticPlugin } from "./mediapipe-holistic.plugin";
import { PointTrackNccPlugin } from "./point-track-ncc.plugin";
import { RppgBiometricsPlugin } from "./rppg-biometrics.plugin";
import { SobelHoughPlugin } from "./sobel-hough.plugin";
import {
  Florence2WebGpuPlugin,
  RmbgWebGpuPlugin,
  disposeSharedWebGpuWorker,
  runWebGpuGroundingQuery,
  runWebGpuMoonshineStt,
} from "./webgpu-worker-bridge";

/**
 * Dynamically imported by `BrowserPerceptionRouter` ONLY when a live session starts
 * (preserving Guardrail #1: 0 KB root bundle overhead in `@spatial-tracker/sdk/provider`).
 */
export function createDefaultBrowserPlugins(): BrowserEnginePlugin[] {
  return [
    new DarkBoostPlugin(),
    new MediaPipeHolisticPlugin(),
    new MediaPipeHandsPlugin(),
    new MediaPipeGesturePlugin(),
    new MediaPipeFacePlugin(),
    new SobelHoughPlugin(),
    new DepthProxyPlugin(),
    new DepthAnythingWebGpuPlugin(),
    new ArkitAffectPlugin(),
    new RppgBiometricsPlugin(),
    new CanvasLightProbePlugin(),
    new PointTrackNccPlugin(),
    new RmbgWebGpuPlugin(),
    new Florence2WebGpuPlugin(),
  ];
}

export {
  ArkitAffectPlugin,
  CanvasLightProbePlugin,
  DarkBoostPlugin,
  DepthAnythingWebGpuPlugin,
  DepthProxyPlugin,
  Florence2WebGpuPlugin,
  MediaPipeFacePlugin,
  MediaPipeGesturePlugin,
  MediaPipeHandsPlugin,
  MediaPipeHolisticPlugin,
  PointTrackNccPlugin,
  RmbgWebGpuPlugin,
  RppgBiometricsPlugin,
  SobelHoughPlugin,
  disposeSharedWebGpuWorker,
  runWebGpuGroundingQuery,
  runWebGpuMoonshineStt,
};
