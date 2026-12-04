/**
 * `@spatial-tracker/sdk/gpu` — Opt-in, 100% headless WebGL2 texture bank & shader library.
 *
 * Strictly zero React, zero Three.js, zero Gym, zero Studio dependencies.
 * Consumed by visual consumer apps (Projection, Relight AR, Body-Swap Mirrors, Fluid Sim)
 * and Studio Gym GPU stages alike.
 */

export {
  SpatialTextureBank,
  fieldEntryToDataTextureParams,
  type TextureBankSlot,
  type TextureSlotState,
  type ExternalDataTextureParams,
} from "./gpu/texture-bank";

export {
  SpatialGpuPipeline,
  type SpatialGpuPipelineOptions,
} from "./gpu/compositor";

export {
  FULLSCREEN_VERT_GLSL,
  SAMPLE_DEPTH16_GLSL,
  compileShader,
  createProgram,
  createColorFramebuffer,
  disposeColorFramebuffer,
  type GpuFramebufferTarget,
} from "./gpu/gl-utils";

export {
  MATTE_COMPOSITE_FRAG_GLSL,
  type MatteCompositeOptions,
} from "./gpu/passes/matte-composite.glsl";

export {
  DEPTH_OCCLUSION_FRAG_GLSL,
  computeRelativeDepthAnchor,
  sampleBinaryDepthAtUv,
  type DepthCalibrationAnchor,
  type DepthOcclusionLight,
  type DepthOcclusionOptions,
} from "./gpu/passes/depth-occlusion.glsl";

export {
  DEPTH_RELIEF_VERT_GLSL,
  DEPTH_RELIEF_FRAG_GLSL,
  buildReliefGridGeometry,
  buildOrbitMvpMatrix,
  type ReliefRenderMode,
  type ReliefColorMode,
  type DepthReliefOptions,
  type ReliefGridGeometry,
} from "./gpu/passes/depth-relief.glsl";

export {
  DEFAULT_PARTICLE_COUNT,
  buildInitialParticleState,
  FLOW_PARTICLES_UPDATE_VERT_GLSL,
  FLOW_PARTICLES_UPDATE_FRAG_GLSL,
  FLOW_PARTICLES_RENDER_VERT_GLSL,
  FLOW_PARTICLES_RENDER_FRAG_GLSL,
  TRAIL_FADE_FRAG_GLSL,
  TRAIL_COMPOSITE_FRAG_GLSL,
  type FlowParticlesOptions,
} from "./gpu/passes/flow-particles.glsl";

export {
  HOMOGRAPHY_WARP_FRAG_GLSL,
  type HomographyWarpOptions,
} from "./gpu/passes/homography-warp.glsl";
