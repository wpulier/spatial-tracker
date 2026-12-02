/**
 * Lazy registration entrypoint for all built-in Solo + Stacked GymScenarioPlugins.
 *
 * Guardrail #1: ONLY imported by Gym UI (`ValidationHeroStage` / `GymView`),
 * NEVER by `@spatial-tracker/sdk/provider` or `core/registry.ts`.
 */

import type { GymScenarioPlugin } from "../core/plugin-types";
import { getGymScenario, registerGymScenario } from "../core/registry";
import { soloAcousticScenario } from "./scenarios/solo/acoustic.scenario";
import { soloAcousticRadarScenario } from "./scenarios/solo/acoustic-radar.scenario";
import { soloAffectScenario } from "./scenarios/solo/affect.scenario";
import { soloAffectYesNoScenario } from "./scenarios/solo/affect-yesno.scenario";
import { soloAudioScenario } from "./scenarios/solo/audio.scenario";
import { soloAudioSpeechLabScenario } from "./scenarios/solo/audio-speech-lab.scenario";
import { soloBiometricsScenario } from "./scenarios/solo/biometrics.scenario";
import { soloBiometricsBreathScenario } from "./scenarios/solo/biometrics-breath.scenario";
import { soloCustomScenario } from "./scenarios/solo/custom-generic.scenario";
import { soloDepthScenario } from "./scenarios/solo/depth.scenario";
import { soloDepthPokeScenario } from "./scenarios/solo/depth-poke.scenario";
import { soloDepthSliceScenario } from "./scenarios/solo/depth-slice.scenario";
import { soloFaceScenario } from "./scenarios/solo/face.scenario";
import { soloFaceExpressionsScenario } from "./scenarios/solo/face-expressions.scenario";
import { soloFaceHead3dScenario } from "./scenarios/solo/face-head3d.scenario";
import { soloFaceHeadSteerScenario } from "./scenarios/solo/face-head-steer.scenario";
import { soloGeometryScenario } from "./scenarios/solo/geometry.scenario";
import { soloGeometryArchitectScenario } from "./scenarios/solo/geometry-architect.scenario";
import { soloGroundingScenario } from "./scenarios/solo/grounding.scenario";
import { soloGroundingLoopScenario } from "./scenarios/solo/grounding-loop.scenario";
import { soloHandsScenario } from "./scenarios/solo/hands.scenario";
import { soloHands3dScenario } from "./scenarios/solo/hands-3d.scenario";
import { soloHandsChordsScenario } from "./scenarios/solo/hands-chords.scenario";
import { soloHandsNavScenario } from "./scenarios/solo/hands-nav.scenario";
import { soloMotionScenario } from "./scenarios/solo/motion.scenario";
import { soloMotionPhysicsScenario } from "./scenarios/solo/motion-physics.scenario";
import { soloMotionSwipeScenario } from "./scenarios/solo/motion-swipe.scenario";
import { soloObjectsScenario } from "./scenarios/solo/objects.scenario";
import { soloObjects6DofWandScenario } from "./scenarios/solo/objects-6dof-wand.scenario";
import { soloObjectsTriggerScenario } from "./scenarios/solo/objects-trigger.scenario";
import { soloOpticsScenario } from "./scenarios/solo/optics.scenario";
import { soloOpticsStudioScenario } from "./scenarios/solo/optics-studio.scenario";
import { soloPointTrackScenario } from "./scenarios/solo/point-track.scenario";
import { soloPointTrackRulerScenario } from "./scenarios/solo/point-track-ruler.scenario";
import { soloPointTrackSliderScenario } from "./scenarios/solo/point-track-slider.scenario";
import { soloPoseScenario } from "./scenarios/solo/pose.scenario";
import { soloPoseAvatarScenario } from "./scenarios/solo/pose-avatar.scenario";
import { soloPoseBiomechanicsScenario } from "./scenarios/solo/pose-biomechanics.scenario";
import { soloPoseReachScenario } from "./scenarios/solo/pose-reach.scenario";
import { soloPreprocessScenario } from "./scenarios/solo/preprocess.scenario";
import { soloPreprocessExposureScenario } from "./scenarios/solo/preprocess-exposure.scenario";
import { soloScene3dScenario } from "./scenarios/solo/scene3d.scenario";
import { soloScene3DReliefScenario } from "./scenarios/solo/scene3d-relief.scenario";
import { soloSegmentationScenario } from "./scenarios/solo/segmentation.scenario";
import { soloSegmentationFxScenario } from "./scenarios/solo/segmentation-fx.scenario";
import { soloSemanticsScenario } from "./scenarios/solo/semantics.scenario";
import { soloSemanticsLiveDeskScenario } from "./scenarios/solo/semantics-live-desk.scenario";
import { soloSubjectsScenario } from "./scenarios/solo/subjects.scenario";
import { soloSubjectsRadarScenario } from "./scenarios/solo/subjects-radar.scenario";
import { soloWildlifeDocsScenario } from "./scenarios/solo/wildlife-docs.scenario";
import { soloWildlifeDocsStudioScenario } from "./scenarios/solo/wildlife-docs-studio.scenario";
import { stackArTabletopScenario } from "./scenarios/stacked/ar-tabletop.scenario";
import { stackBioStudioArScenario } from "./scenarios/stacked/bio-studio-ar.scenario";
import { stackClumsyGauntletScenario } from "./scenarios/stacked/clumsy-gauntlet.scenario";
import { stackCustomScenario } from "./scenarios/stacked/custom-stack.scenario";
import { stackDark3WallScenario } from "./scenarios/stacked/dark-3wall.scenario";
import { stackDepthBrushScenario } from "./scenarios/stacked/depth-brush.scenario";
import { stackDirectorCamScenario } from "./scenarios/stacked/director-cam.scenario";
import { stackHandsFreeCockpitScenario } from "./scenarios/stacked/hands-free-cockpit.scenario";
import { stackLookAndSnapScenario } from "./scenarios/stacked/look-and-snap.scenario";
import { stackProjectorAvatarScenario } from "./scenarios/stacked/projector-avatar.scenario";
import { stackPuppetTheatreScenario } from "./scenarios/stacked/puppet-theatre.scenario";
import { stackRelightArScenario } from "./scenarios/stacked/relight-ar.scenario";
import { stackSayPointTrackScenario } from "./scenarios/stacked/say-point-track.scenario";
import { stackSkyNavScenario } from "./scenarios/stacked/sky-navigation.scenario";
import { stackSmartRoomScenario } from "./scenarios/stacked/smart-room.scenario";
import { stackSunOrbScenario } from "./scenarios/stacked/sun-orb.scenario";
import { stackWorkspaceAiScenario } from "./scenarios/stacked/workspace-ai.scenario";

export const BUILTIN_SOLO_SCENARIOS: ReadonlyArray<GymScenarioPlugin<unknown>> = [
  soloHandsScenario as GymScenarioPlugin<unknown>,
  soloHandsNavScenario as GymScenarioPlugin<unknown>,
  soloHandsChordsScenario as GymScenarioPlugin<unknown>,
  soloHands3dScenario as GymScenarioPlugin<unknown>,
  soloFaceScenario as GymScenarioPlugin<unknown>,
  soloFaceHeadSteerScenario as GymScenarioPlugin<unknown>,
  soloFaceExpressionsScenario as GymScenarioPlugin<unknown>,
  soloFaceHead3dScenario as GymScenarioPlugin<unknown>,
  soloPoseScenario as GymScenarioPlugin<unknown>,
  soloPoseReachScenario as GymScenarioPlugin<unknown>,
  soloPoseBiomechanicsScenario as GymScenarioPlugin<unknown>,
  soloPoseAvatarScenario as GymScenarioPlugin<unknown>,
  soloSubjectsScenario as GymScenarioPlugin<unknown>,
  soloSubjectsRadarScenario as GymScenarioPlugin<unknown>,
  soloDepthScenario as GymScenarioPlugin<unknown>,
  soloDepthPokeScenario as GymScenarioPlugin<unknown>,
  soloDepthSliceScenario as GymScenarioPlugin<unknown>,
  soloSegmentationScenario as GymScenarioPlugin<unknown>,
  soloSegmentationFxScenario as GymScenarioPlugin<unknown>,
  soloObjectsScenario as GymScenarioPlugin<unknown>,
  soloObjectsTriggerScenario as GymScenarioPlugin<unknown>,
  soloObjects6DofWandScenario as GymScenarioPlugin<unknown>,
  soloMotionScenario as GymScenarioPlugin<unknown>,
  soloMotionSwipeScenario as GymScenarioPlugin<unknown>,
  soloMotionPhysicsScenario as GymScenarioPlugin<unknown>,
  soloGeometryScenario as GymScenarioPlugin<unknown>,
  soloGeometryArchitectScenario as GymScenarioPlugin<unknown>,
  soloSemanticsScenario as GymScenarioPlugin<unknown>,
  soloSemanticsLiveDeskScenario as GymScenarioPlugin<unknown>,
  soloAudioScenario as GymScenarioPlugin<unknown>,
  soloAudioSpeechLabScenario as GymScenarioPlugin<unknown>,
  soloPreprocessScenario as GymScenarioPlugin<unknown>,
  soloPreprocessExposureScenario as GymScenarioPlugin<unknown>,
  soloAcousticScenario as GymScenarioPlugin<unknown>,
  soloAcousticRadarScenario as GymScenarioPlugin<unknown>,
  soloAffectScenario as GymScenarioPlugin<unknown>,
  soloAffectYesNoScenario as GymScenarioPlugin<unknown>,
  soloBiometricsScenario as GymScenarioPlugin<unknown>,
  soloBiometricsBreathScenario as GymScenarioPlugin<unknown>,
  soloOpticsScenario as GymScenarioPlugin<unknown>,
  soloOpticsStudioScenario as GymScenarioPlugin<unknown>,
  soloPointTrackScenario as GymScenarioPlugin<unknown>,
  soloPointTrackSliderScenario as GymScenarioPlugin<unknown>,
  soloPointTrackRulerScenario as GymScenarioPlugin<unknown>,
  soloGroundingScenario as GymScenarioPlugin<unknown>,
  soloGroundingLoopScenario as GymScenarioPlugin<unknown>,
  soloScene3dScenario as GymScenarioPlugin<unknown>,
  soloScene3DReliefScenario as GymScenarioPlugin<unknown>,
  soloWildlifeDocsScenario as GymScenarioPlugin<unknown>,
  soloWildlifeDocsStudioScenario as GymScenarioPlugin<unknown>,
  soloCustomScenario as GymScenarioPlugin<unknown>,
];

export const BUILTIN_STACKED_SCENARIOS: ReadonlyArray<GymScenarioPlugin<unknown>> = [
  stackSkyNavScenario as GymScenarioPlugin<unknown>,
  stackClumsyGauntletScenario as GymScenarioPlugin<unknown>,
  stackDepthBrushScenario as GymScenarioPlugin<unknown>,
  stackSunOrbScenario as GymScenarioPlugin<unknown>,
  stackArTabletopScenario as GymScenarioPlugin<unknown>,
  stackSmartRoomScenario as GymScenarioPlugin<unknown>,
  stackDark3WallScenario as GymScenarioPlugin<unknown>,
  stackProjectorAvatarScenario as GymScenarioPlugin<unknown>,
  stackWorkspaceAiScenario as GymScenarioPlugin<unknown>,
  stackLookAndSnapScenario as GymScenarioPlugin<unknown>,
  stackSayPointTrackScenario as GymScenarioPlugin<unknown>,
  stackBioStudioArScenario as GymScenarioPlugin<unknown>,
  stackPuppetTheatreScenario as GymScenarioPlugin<unknown>,
  stackRelightArScenario as GymScenarioPlugin<unknown>,
  stackHandsFreeCockpitScenario as GymScenarioPlugin<unknown>,
  stackDirectorCamScenario as GymScenarioPlugin<unknown>,
  stackCustomScenario as GymScenarioPlugin<unknown>,
];

export const ALL_BUILTIN_GYM_SCENARIOS: ReadonlyArray<GymScenarioPlugin<unknown>> = [
  ...BUILTIN_SOLO_SCENARIOS,
  ...BUILTIN_STACKED_SCENARIOS,
];

/** Backward-compatible map from legacy `ValidationScenarioId`s to modular plugin IDs */
export const LEGACY_SCENARIO_ID_MAP: Readonly<Record<string, string>> = {
  "point-select": "solo-hands",
  "depth-brush": "stack-depth-brush",
  "sun-orb": "stack-sun-orb",
  "ar-tabletop": "stack-ar-tabletop",
  "nav-mastery": "stack-sky-nav",
  "mocap-flow": "solo-pose",
  "clumsy-gauntlet": "stack-clumsy-gauntlet",
  "multi-person-lock": "solo-subjects",
  "matting-cutout": "solo-segmentation",
  "objects-6dof-ai": "stack-workspace-ai",
  "room-geometry-flow": "solo-geometry",
  "dark-room-audio": "stack-dark-3wall",
};

let defaultsRegistered = false;

export function ensureDefaultGymScenariosRegistered(): void {
  if (defaultsRegistered) return;
  defaultsRegistered = true;
  for (const plugin of ALL_BUILTIN_GYM_SCENARIOS) {
    registerGymScenario(plugin, { silent: true });
  }
}

// Register built-in scenarios once when the lazy Gym chunk loads (never during React render!)
ensureDefaultGymScenariosRegistered();

export function resolveGymScenarioId(id: string): string {
  return LEGACY_SCENARIO_ID_MAP[id] ?? id;
}

export function getOrFallbackGymScenario(id: string): GymScenarioPlugin<unknown> {
  ensureDefaultGymScenariosRegistered();
  const resolved = resolveGymScenarioId(id);
  return (
    getGymScenario(resolved) ??
    (resolved.startsWith("solo-")
      ? (soloCustomScenario as GymScenarioPlugin<unknown>)
      : (stackCustomScenario as GymScenarioPlugin<unknown>))
  );
}
