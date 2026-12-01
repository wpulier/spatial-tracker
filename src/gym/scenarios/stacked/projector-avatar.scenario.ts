import type { GymScenarioPlugin } from "../../../core/plugin-types";
import type { BodyActionKind, BodyLocomotionState } from "../../../protocol";

interface ProjectorAvatarStackState {
  locomotion: BodyLocomotionState;
  activeActions: BodyActionKind[];
  footSkateMmPerSec: number;
  stageZone: "inside" | "entering" | "outside";
  subjectsCount: number;
  handsCount: number;
  hasFace: boolean;
}

export const stackProjectorAvatarScenario: GymScenarioPlugin<ProjectorAvatarStackState> = {
  id: "stack-projector-avatar",
  kind: "stacked",
  title: "Projector Full-Body Avatar",
  shortTitle: "Projector Avatar",
  tagline:
    "Walk-in full-body 3D avatar mirror with finger curls, 52 face expressions, stage-box bystander gating, 4-corner wall calibration & dark-room boost",
  coachingText:
    "Walk into the projector stage — wave, jump, point at the wall, or click Calibrate Wall & 1/120s Preset for iPhone dark-room lock",
  categories: ["pose", "hands", "face", "subjects", "objects", "preprocess"],
  requestedSignals: ["jointRotations", "avatar3d", "bodyActions"],
  defaultStackId: "projector-avatar",
  defaultBackdrop: "canvas-pip",
  recommendedClip: "full-body-feet-mocap",
  badge: "3D",
  useAvatar3DStage: true,
  stageTools: ["avatar-3d-stage", "projector-calibrate", "vmc-output", "operator-pin", "dark-boost"],
  stageLayerOverrides: { pose: true, hands: true, subjects: true, fiducials: true },
  hideGlobalReticle: true,
  createState: () => ({
    locomotion: "idle",
    activeActions: [],
    footSkateMmPerSec: 0,
    stageZone: "outside",
    subjectsCount: 0,
    handsCount: 0,
    hasFace: false,
  }),
  step: (state, frame) => {
    const av = frame.avatar;
    const act = frame.bodyActions;
    if (av) {
      state.footSkateMmPerSec = av.footSkateMmPerSec;
      state.stageZone = av.stageZone;
    }
    if (act) {
      state.locomotion = act.locomotion;
      state.activeActions = act.activeActions;
    }
    state.subjectsCount = frame.subjects?.length ?? 0;
    state.handsCount = frame.hands.length;
    state.hasFace = Boolean(frame.face);
    const actionsTxt =
      state.activeActions.length > 0 ? ` · ${state.activeActions.join(", ")}` : "";
    return {
      statusLine: `Stage ${state.stageZone.toUpperCase()} · ${state.locomotion} · Skate ${state.footSkateMmPerSec.toFixed(1)} mm/s · Hands ${state.handsCount} · Face ${state.hasFace ? "ON" : "—"} · Subjects ${state.subjectsCount}${actionsTxt}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: () => {
    // Primary 3D rendering is owned by `<AvatarMirror3DStage />` via raw Three.js.
  },
};
