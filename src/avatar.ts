/**
 * `@spatial-tracker/sdk/avatar` — Dedicated Full-Body 3D Avatar Mirror, Action & Projector Calibration Entrypoint.
 *
 * Kept separate from `@spatial-tracker/sdk/provider` so host apps that don't render
 * 3D avatars never pull Three.js or `@pixiv/three-vrm` into their base bundle.
 */

export * from "./processors/kinematics-3d";
export * from "./processors/avatar-solver";
export * from "./processors/action-engine";
export * from "./processors/projector-calibration";
export {
  AvatarMirror3DStage,
  type AvatarMirror3DStageProps,
} from "./react/AvatarMirror3DStage";
