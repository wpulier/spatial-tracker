import type { GymScenarioPlugin } from "../../../core/plugin-types";
import type { BodyActionKind, BodyLocomotionState } from "../../../protocol";

interface PoseAvatarState {
  locomotion: BodyLocomotionState;
  activeActions: BodyActionKind[];
  footSkateMmPerSec: number;
  hasNativeRotations: boolean;
  sourceRig: string;
  eventCount: number;
}

export const soloPoseAvatarScenario: GymScenarioPlugin<PoseAvatarState> = {
  id: "solo-pose-avatar",
  kind: "solo",
  dimensionId: "pose:avatar-3d",
  requestedSignals: ["jointRotations", "avatar3d", "bodyActions"],
  title: "3D Avatar Mirror & Action Stage",
  shortTitle: "3D Avatar",
  tagline:
    "Live 55-bone 3D humanoid / .VRM / .GLB mirror with zero-skate foot locking, 360° continuity, VMC relay & body actions",
  coachingText:
    "Walk in front of the camera — jump, squat, wave, spin 360°, or drop a .vrm/.glb avatar right onto the 3D stage",
  categories: ["pose"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "full-body-feet-mocap",
  badge: "3D",
  useAvatar3DStage: true,
  stageTools: ["avatar-3d-stage", "projector-calibrate", "vmc-output"],
  stageLayerOverrides: { pose: true },
  hideGlobalReticle: true,
  createState: () => ({
    locomotion: "idle",
    activeActions: [],
    footSkateMmPerSec: 0,
    hasNativeRotations: false,
    sourceRig: "—",
    eventCount: 0,
  }),
  step: (state, frame) => {
    const av = frame.avatar;
    const act = frame.bodyActions;
    if (av) {
      state.footSkateMmPerSec = av.footSkateMmPerSec;
      state.hasNativeRotations = av.hasNativeRotations;
      state.sourceRig = av.sourceRig;
    }
    if (act) {
      state.locomotion = act.locomotion;
      state.activeActions = act.activeActions;
      state.eventCount = act.events.length;
    }
    const actionsTxt =
      state.activeActions.length > 0 ? ` · Actions: ${state.activeActions.join(", ")}` : "";
    return {
      statusLine: `${state.sourceRig} · ${state.locomotion.toUpperCase()} · Foot Skate ${state.footSkateMmPerSec.toFixed(1)} mm/s${state.hasNativeRotations ? " · 6DoF Quats" : ""}${actionsTxt}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: () => {
    // Primary 3D rendering is owned by `<AvatarMirror3DStage />` via raw Three.js.
  },
};
