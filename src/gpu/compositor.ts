/**
 * `SpatialGpuPipeline` — Self-contained, headless WebGL2 pipeline owner for `@spatial-tracker/sdk/gpu`.
 *
 * Manages:
 * - WebGL2 context lifecycle (`webglcontextlost` / `webglcontextrestored`)
 * - DPR-aware canvas resize
 * - `SpatialTextureBank` (zero-base64 binary field uploads + legacy fallback)
 * - Lazily compiled shader passes:
 *     1. `renderMatteComposite(...)` — joint-bilateral alpha + clean-plate / spill suppression
 *     2. `renderDepthOcclusion(...)` — metric & torso-anchored relative-depth Z-occlusion + Relight AR
 *     3. `renderDepthRelief(...)` — 36,864-vertex live RGBD relief mesh / wireframe / point cloud
 *     4. `stepAndRenderFlowParticles(...)` — 65,536-particle Transform Feedback fluid advection
 * - Clean `dispose()` releasing every GPU handle.
 */

import {
  IDENTITY_MAT3,
  invertMat3x3,
  mat3RowMajorToGlColMajor,
} from "../core/spatial-transforms";
import type { SpatialFrame } from "../protocol";
import type { SpatialFieldBank } from "../runtime/field-bank";
import {
  createColorFramebuffer,
  createProgram,
  disposeColorFramebuffer,
  FULLSCREEN_VERT_GLSL,
  type GpuFramebufferTarget,
} from "./gl-utils";
import {
  DEPTH_OCCLUSION_FRAG_GLSL,
  type DepthOcclusionOptions,
} from "./passes/depth-occlusion.glsl";
import {
  buildOrbitMvpMatrix,
  buildReliefGridGeometry,
  DEPTH_RELIEF_FRAG_GLSL,
  DEPTH_RELIEF_VERT_GLSL,
  type DepthReliefOptions,
} from "./passes/depth-relief.glsl";
import {
  buildInitialParticleState,
  DEFAULT_PARTICLE_COUNT,
  FLOW_PARTICLES_RENDER_FRAG_GLSL,
  FLOW_PARTICLES_RENDER_VERT_GLSL,
  FLOW_PARTICLES_UPDATE_FRAG_GLSL,
  FLOW_PARTICLES_UPDATE_VERT_GLSL,
  type FlowParticlesOptions,
  TRAIL_COMPOSITE_FRAG_GLSL,
  TRAIL_FADE_FRAG_GLSL,
} from "./passes/flow-particles.glsl";
import {
  HOMOGRAPHY_WARP_FRAG_GLSL,
  type HomographyWarpOptions,
} from "./passes/homography-warp.glsl";
import {
  MATTE_COMPOSITE_FRAG_GLSL,
  type MatteCompositeOptions,
} from "./passes/matte-composite.glsl";
import { SpatialTextureBank } from "./texture-bank";

export interface SpatialGpuPipelineOptions {
  /** Preserve drawing buffer for screenshot/readPixels capture (default: false) */
  preserveDrawingBuffer?: boolean;
  /** Enable antialiasing (default: true) */
  antialias?: boolean;
  /** Number of GPU fluid particles for `stepAndRenderFlowParticles` (default: 65536) */
  particleCount?: number;
  /** Relief mesh grid resolution `[cols, rows]` (default: [256, 144] = 36,864 vertices) */
  reliefGrid?: [number, number];
  /** Optional hook notified when WebGL context is lost or restored */
  onContextEvent?: (event: "lost" | "restored") => void;
}

interface ReliefGpuResources {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  triEbo: WebGLBuffer;
  wireEbo: WebGLBuffer;
  vertexCount: number;
  triIndexCount: number;
  wireIndexCount: number;
}

interface ParticleGpuResources {
  updateProgram: WebGLProgram;
  renderProgram: WebGLProgram;
  fadeProgram: WebGLProgram;
  compositeProgram: WebGLProgram;
  vaos: [WebGLVertexArrayObject, WebGLVertexArrayObject];
  vbos: [WebGLBuffer, WebGLBuffer];
  tfs: [WebGLTransformFeedback, WebGLTransformFeedback];
  trailFbos: [GpuFramebufferTarget, GpuFramebufferTarget];
  pingPong: 0 | 1;
  count: number;
  elapsedSec: number;
}

export class SpatialGpuPipeline {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  readonly textures: SpatialTextureBank;

  private readonly options: SpatialGpuPipelineOptions;
  private emptyVao: WebGLVertexArrayObject | null = null;
  private matteProgram: WebGLProgram | null = null;
  private occlusionProgram: WebGLProgram | null = null;
  private homographyWarpProgram: WebGLProgram | null = null;
  private relief: ReliefGpuResources | null = null;
  private particles: ParticleGpuResources | null = null;
  private prevAlphaFbo: GpuFramebufferTarget | null = null;

  private contextLost = false;
  private disposed = false;
  private readonly handleContextLost: (ev: Event) => void;
  private readonly handleContextRestored: () => void;

  constructor(canvas: HTMLCanvasElement, options: SpatialGpuPipelineOptions = {}) {
    this.canvas = canvas;
    this.options = options;
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: options.antialias ?? true,
      depth: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
      powerPreference: "high-performance",
    });
    if (!gl) {
      throw new Error("SpatialGpuPipeline: WebGL2 context unavailable");
    }
    this.gl = gl;
    this.textures = new SpatialTextureBank(gl);
    this.emptyVao = gl.createVertexArray();

    this.handleContextLost = (ev: Event): void => {
      ev.preventDefault();
      this.contextLost = true;
      this.options.onContextEvent?.("lost");
    };
    this.handleContextRestored = (): void => {
      this.contextLost = false;
      this.resetProgramsAfterContextRestore();
      this.options.onContextEvent?.("restored");
    };
    canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
    canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);
  }

  /** Returns true when WebGL2 is healthy and ready to render. */
  isReady(): boolean {
    return !this.disposed && !this.contextLost && !this.gl.isContextLost();
  }

  /** Resizes the backing WebGL2 drawing buffer with devicePixelRatio scaling. */
  resize(cssWidth: number, cssHeight: number, dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1): void {
    if (this.disposed) return;
    const effDpr = Math.max(1, Math.min(2, dpr));
    const w = Math.max(1, Math.round(cssWidth * effDpr));
    const h = Math.max(1, Math.round(cssHeight * effDpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  /** Convenience helper combining video frame upload + `SpatialFieldBank` binary texture sync. */
  syncInputs(
    bank: SpatialFieldBank | null | undefined,
    fallbackFrame?: SpatialFrame | null,
    videoSource?: { source: TexImageSource; width: number; height: number } | null,
  ): void {
    if (!this.isReady()) return;
    if (videoSource && videoSource.width > 0 && videoSource.height > 0) {
      this.textures.uploadVideoSource("camera", videoSource.source, videoSource.width, videoSource.height);
    }
    this.textures.syncFromFieldBank(bank, fallbackFrame);
  }

  /** Pass 1: Joint-bilateral GPU matte refinement + clean-plate / spill suppression composite. */
  renderMatteComposite(opts: MatteCompositeOptions = {}): void {
    if (!this.isReady()) return;
    const gl = this.gl;
    if (!this.matteProgram) {
      this.matteProgram = createProgram(gl, FULLSCREEN_VERT_GLSL, MATTE_COMPOSITE_FRAG_GLSL);
    }
    const prog = this.matteProgram;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(prog);

    const cam = this.textures.get("camera");
    const plate = this.textures.get("cleanPlate");
    const segAlpha = this.textures.get("segAlpha");
    const segFgr = this.textures.get("segFgr");
    const zero = this.textures.getFallbackZeroTexture();

    this.bindTex2D(0, cam?.texture ?? zero);
    this.bindTex2D(1, plate?.texture ?? zero);
    this.bindTex2D(2, segAlpha?.texture ?? zero);
    this.bindTex2D(3, segFgr?.texture ?? zero);
    this.bindTex2D(4, this.prevAlphaFbo?.texture ?? zero);

    gl.uniform1i(gl.getUniformLocation(prog, "uCameraTex"), 0);
    gl.uniform1i(gl.getUniformLocation(prog, "uCleanPlateTex"), 1);
    gl.uniform1i(gl.getUniformLocation(prog, "uSegAlphaTex"), 2);
    gl.uniform1i(gl.getUniformLocation(prog, "uSegFgrTex"), 3);
    gl.uniform1i(gl.getUniformLocation(prog, "uPrevAlphaTex"), 4);

    gl.uniform1i(gl.getUniformLocation(prog, "uMirrorCamera"), opts.mirrorCamera === false ? 0 : 1);
    gl.uniform1i(gl.getUniformLocation(prog, "uHasSegAlpha"), segAlpha ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(prog, "uHasSegFgr"), segFgr ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(prog, "uHasCleanPlate"), plate ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(prog, "uHasPrevAlpha"), this.prevAlphaFbo ? 1 : 0);

    const bgMode =
      opts.backgroundMode === "clean-plate"
        ? 1
        : opts.backgroundMode === "solid"
          ? 2
          : opts.backgroundMode === "erase-subject"
            ? 3
            : 0;
    gl.uniform1i(gl.getUniformLocation(prog, "uBackgroundMode"), bgMode);
    gl.uniform1f(gl.getUniformLocation(prog, "uBilateralSigmaColor"), opts.bilateralSigmaColor ?? 0.14);
    const range = opts.alphaRange ?? [0.08, 0.92];
    gl.uniform2f(gl.getUniformLocation(prog, "uAlphaRange"), range[0], range[1]);
    gl.uniform1f(gl.getUniformLocation(prog, "uTemporalBlend"), opts.temporalBlend ?? 0.25);
    gl.uniform1f(gl.getUniformLocation(prog, "uSpillSuppress"), opts.spillSuppress ?? 0.25);
    const solid = opts.solidColor ?? [0.05, 0.07, 0.11];
    gl.uniform3f(gl.getUniformLocation(prog, "uSolidColor"), solid[0], solid[1], solid[2]);
    const oval = opts.headOval ?? [0, 0, 0, 0];
    gl.uniform4f(gl.getUniformLocation(prog, "uHeadOval"), oval[0], oval[1], oval[2], oval[3]);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /** Pass 2: Per-pixel Depth Occlusion + Relight AR compositor (Metric & Relative Disparity Anchor). */
  renderDepthOcclusion(opts: DepthOcclusionOptions): void {
    if (!this.isReady()) return;
    const gl = this.gl;
    if (!this.occlusionProgram) {
      this.occlusionProgram = createProgram(gl, FULLSCREEN_VERT_GLSL, DEPTH_OCCLUSION_FRAG_GLSL);
    }
    const prog = this.occlusionProgram;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(prog);

    const cam = this.textures.get("camera");
    const depth = this.textures.get("depth");
    const normals = this.textures.get("normals");
    const zero = this.textures.getFallbackZeroTexture();
    const depth16Fallback = this.textures.getFallbackDepth16Texture();
    const is16Bit = Boolean(depth && depth.isInteger);

    this.bindTex2D(0, cam?.texture ?? zero);
    this.bindTex2D(1, is16Bit && depth ? depth.texture : depth16Fallback);
    this.bindTex2D(2, !is16Bit && depth ? depth.texture : zero);
    this.bindTex2D(3, normals?.texture ?? zero);

    gl.uniform1i(gl.getUniformLocation(prog, "uCameraTex"), 0);
    gl.uniform1i(gl.getUniformLocation(prog, "uDepthTex16"), 1);
    gl.uniform1i(gl.getUniformLocation(prog, "uDepthTex8"), 2);
    gl.uniform1i(gl.getUniformLocation(prog, "uNormalsTex"), 3);

    gl.uniform1i(gl.getUniformLocation(prog, "uMirrorCamera"), opts.mirrorCamera === false ? 0 : 1);
    gl.uniform1i(gl.getUniformLocation(prog, "uDepthIs16Bit"), is16Bit ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(prog, "uHasDepth"), depth ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(prog, "uHasNormals"), normals ? 1 : 0);
    gl.uniform1i(
      gl.getUniformLocation(prog, "uCalibrationMode"),
      opts.calibration.mode === "metric" ? 0 : 1,
    );
    gl.uniform1f(gl.getUniformLocation(prog, "uNearM"), opts.calibration.nearM);
    gl.uniform1f(gl.getUniformLocation(prog, "uFarM"), opts.calibration.farM);
    gl.uniform1f(gl.getUniformLocation(prog, "uAnchorRealDepth"), opts.calibration.anchorRealDepth);
    gl.uniform1f(gl.getUniformLocation(prog, "uAnchorVirtualDepth"), opts.calibration.anchorVirtualDepth);
    gl.uniform1f(gl.getUniformLocation(prog, "uDisparityGain"), opts.calibration.disparityGain);
    gl.uniform1f(gl.getUniformLocation(prog, "uAmbient"), opts.ambient ?? 0.72);
    gl.uniform1f(gl.getUniformLocation(prog, "uOcclusionSoftnessM"), opts.occlusionSoftnessM ?? 0.14);
    gl.uniform1f(gl.getUniformLocation(prog, "uDepthDebugMix"), opts.depthDebugMix ?? 0);

    const lights = (opts.lights ?? []).slice(0, 3);
    const posFlat = new Float32Array(9);
    const colFlat = new Float32Array(9);
    const intFlat = new Float32Array(3);
    for (let i = 0; i < lights.length; i++) {
      const l = lights[i];
      posFlat[i * 3] = l.pos[0];
      posFlat[i * 3 + 1] = l.pos[1];
      posFlat[i * 3 + 2] = l.pos[2];
      colFlat[i * 3] = l.color[0];
      colFlat[i * 3 + 1] = l.color[1];
      colFlat[i * 3 + 2] = l.color[2];
      intFlat[i] = l.intensity;
    }
    gl.uniform1i(gl.getUniformLocation(prog, "uLightCount"), lights.length);
    gl.uniform3fv(gl.getUniformLocation(prog, "uLightPos[0]"), posFlat);
    gl.uniform3fv(gl.getUniformLocation(prog, "uLightColor[0]"), colFlat);
    gl.uniform1fv(gl.getUniformLocation(prog, "uLightIntensity[0]"), intFlat);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /** Pass 3: Vertex-displaced 256×144 (36,864-vertex) live RGBD relief mesh / wireframe / point cloud. */
  renderDepthRelief(opts: DepthReliefOptions = {}): void {
    if (!this.isReady()) return;
    const gl = this.gl;
    if (!this.relief) {
      this.relief = this.initReliefResources();
    }
    const r = this.relief;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const aspect = w / Math.max(1, h);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.03, 0.05, 0.09, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(r.program);

    const cam = this.textures.get("camera");
    const depth = this.textures.get("depth");
    const normals = this.textures.get("normals");
    const zero = this.textures.getFallbackZeroTexture();
    const depth16Fallback = this.textures.getFallbackDepth16Texture();
    const is16Bit = Boolean(depth && depth.isInteger);

    this.bindTex2D(0, cam?.texture ?? zero);
    this.bindTex2D(1, is16Bit && depth ? depth.texture : depth16Fallback);
    this.bindTex2D(2, !is16Bit && depth ? depth.texture : zero);
    this.bindTex2D(3, normals?.texture ?? zero);

    gl.uniform1i(gl.getUniformLocation(r.program, "uCameraTex"), 0);
    gl.uniform1i(gl.getUniformLocation(r.program, "uDepthTex16"), 1);
    gl.uniform1i(gl.getUniformLocation(r.program, "uDepthTex8"), 2);
    gl.uniform1i(gl.getUniformLocation(r.program, "uNormalsTex"), 3);

    const mvp = buildOrbitMvpMatrix(
      aspect,
      opts.yawRad ?? 0.28,
      opts.pitchRad ?? -0.14,
      opts.distance ?? 2.35,
    );
    gl.uniformMatrix4fv(gl.getUniformLocation(r.program, "uMvp"), false, mvp);
    gl.uniform1i(gl.getUniformLocation(r.program, "uDepthIs16Bit"), is16Bit ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(r.program, "uHasDepth"), depth ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(r.program, "uHasCamera"), cam ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(r.program, "uHasNormals"), normals ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(r.program, "uMirrorCamera"), opts.mirrorCamera === false ? 0 : 1);
    gl.uniform1f(gl.getUniformLocation(r.program, "uExtrusion"), opts.extrusion ?? 0.95);
    gl.uniform1f(gl.getUniformLocation(r.program, "uAspect"), 16 / 9);
    gl.uniform1f(gl.getUniformLocation(r.program, "uPointSize"), opts.pointSize ?? 2.6);
    gl.uniform1f(gl.getUniformLocation(r.program, "uMaxEdgeJump"), opts.maxEdgeJump ?? 0.14);

    const colorMode = opts.colorMode === "normals" ? 1 : opts.colorMode === "depth" ? 2 : 0;
    const renderMode = opts.renderMode ?? "solid";
    gl.uniform1i(gl.getUniformLocation(r.program, "uColorMode"), colorMode);
    gl.uniform1i(gl.getUniformLocation(r.program, "uIsPoints"), renderMode === "points" ? 1 : 0);

    gl.bindVertexArray(r.vao);
    if (renderMode === "points") {
      gl.drawArrays(gl.POINTS, 0, r.vertexCount);
    } else if (renderMode === "wireframe") {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, r.wireEbo);
      gl.drawElements(gl.LINES, r.wireIndexCount, gl.UNSIGNED_INT, 0);
    } else {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, r.triEbo);
      gl.drawElements(gl.TRIANGLES, r.triIndexCount, gl.UNSIGNED_INT, 0);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
  }

  /** Pass 4: WebGL2 Transform-Feedback ping-pong 65,536-particle fluid advection + trail fade FBO. */
  stepAndRenderFlowParticles(opts: FlowParticlesOptions = {}): void {
    if (!this.isReady()) return;
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (!this.particles) {
      this.particles = this.initParticleResources(w, h);
    } else if (
      this.particles.trailFbos[0].width !== w ||
      this.particles.trailFbos[0].height !== h
    ) {
      disposeColorFramebuffer(gl, this.particles.trailFbos[0]);
      disposeColorFramebuffer(gl, this.particles.trailFbos[1]);
      this.particles.trailFbos = [
        createColorFramebuffer(gl, w, h),
        createColorFramebuffer(gl, w, h),
      ];
    }

    const p = this.particles;
    const dt = Math.max(0.004, Math.min(0.05, opts.dtSec ?? 1 / 60));
    p.elapsedSec += dt;
    const srcIdx = p.pingPong;
    const dstIdx: 0 | 1 = srcIdx === 0 ? 1 : 0;

    const flow = this.textures.get("flow");
    const cam = this.textures.get("camera");
    const zero = this.textures.getFallbackZeroTexture();

    // 1. Transform-Feedback particle physics update (no rasterization)
    gl.useProgram(p.updateProgram);
    this.bindTex2D(0, flow?.texture ?? zero);
    gl.uniform1i(gl.getUniformLocation(p.updateProgram, "uFlowTex"), 0);
    gl.uniform1i(gl.getUniformLocation(p.updateProgram, "uHasFlow"), flow ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(p.updateProgram, "uDt"), dt);
    gl.uniform1f(gl.getUniformLocation(p.updateProgram, "uTime"), p.elapsedSec);
    gl.uniform1f(gl.getUniformLocation(p.updateProgram, "uFlowGain"), opts.flowGain ?? 1.85);
    gl.uniform1f(gl.getUniformLocation(p.updateProgram, "uDrag"), opts.drag ?? 0.94);

    gl.enable(gl.RASTERIZER_DISCARD);
    gl.bindVertexArray(p.vaos[srcIdx]);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, p.tfs[dstIdx]);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, p.count);
    gl.endTransformFeedback();
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindVertexArray(null);
    gl.disable(gl.RASTERIZER_DISCARD);

    // 2. Fade previous trail FBO into destination trail FBO
    const prevTrail = p.trailFbos[srcIdx];
    const nextTrail = p.trailFbos[dstIdx];
    gl.bindFramebuffer(gl.FRAMEBUFFER, nextTrail.fbo);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(p.fadeProgram);
    this.bindTex2D(0, prevTrail.texture);
    gl.uniform1i(gl.getUniformLocation(p.fadeProgram, "uPrevTrailTex"), 0);
    gl.uniform1f(gl.getUniformLocation(p.fadeProgram, "uTrailDecay"), opts.trailDecay ?? 0.90);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 3. Render newly updated particles additively onto destination trail FBO
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(p.renderProgram);
    gl.uniform1f(gl.getUniformLocation(p.renderProgram, "uPointSize"), opts.pointSize ?? 2.0);
    gl.bindVertexArray(p.vaos[dstIdx]);
    gl.drawArrays(gl.POINTS, 0, p.count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);

    // 4. Composite trail FBO + optional camera backdrop to default framebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(p.compositeProgram);
    this.bindTex2D(0, nextTrail.texture);
    this.bindTex2D(1, cam?.texture ?? zero);
    gl.uniform1i(gl.getUniformLocation(p.compositeProgram, "uTrailTex"), 0);
    gl.uniform1i(gl.getUniformLocation(p.compositeProgram, "uCameraTex"), 1);
    gl.uniform1i(
      gl.getUniformLocation(p.compositeProgram, "uShowBackdrop"),
      opts.showCameraBackdrop === false || !cam ? 0 : 1,
    );
    gl.uniform1i(gl.getUniformLocation(p.compositeProgram, "uMirrorCamera"), opts.mirrorCamera === false ? 0 : 1);
    gl.uniform1f(gl.getUniformLocation(p.compositeProgram, "uBackdropAlpha"), opts.backdropAlpha ?? 0.42);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    p.pingPong = dstIdx;
  }

  /** Pass 5: Final 3×3 display keystone homography warp + cosine projector edge-blend pass. */
  renderHomographyWarp(opts: HomographyWarpOptions = {}, sourceTexture?: WebGLTexture | null): void {
    if (!this.isReady()) return;
    const gl = this.gl;
    if (!this.homographyWarpProgram) {
      this.homographyWarpProgram = createProgram(gl, FULLSCREEN_VERT_GLSL, HOMOGRAPHY_WARP_FRAG_GLSL);
    }
    const prog = this.homographyWarpProgram;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(prog);

    const tex = sourceTexture ?? this.textures.get("camera")?.texture ?? this.textures.getFallbackZeroTexture();
    this.bindTex2D(0, tex);
    gl.uniform1i(gl.getUniformLocation(prog, "uSourceTex"), 0);

    const invMat = opts.displayHomography
      ? (invertMat3x3(opts.displayHomography) ?? IDENTITY_MAT3)
      : IDENTITY_MAT3;
    gl.uniformMatrix3fv(
      gl.getUniformLocation(prog, "uInvHomography"),
      false,
      mat3RowMajorToGlColMajor(invMat),
    );

    const eb = opts.edgeBlendUv;
    gl.uniform4f(
      gl.getUniformLocation(prog, "uEdgeBlendUv"),
      eb?.left ?? 0,
      eb?.right ?? 0,
      eb?.top ?? 0,
      eb?.bottom ?? 0,
    );
    gl.uniform1f(gl.getUniformLocation(prog, "uBlendGamma"), eb?.gamma ?? 2.2);
    const border = opts.borderColor ?? [0, 0, 0];
    gl.uniform3f(gl.getUniformLocation(prog, "uBorderColor"), border[0], border[1], border[2]);
    gl.uniform1i(gl.getUniformLocation(prog, "uMirrorInput"), opts.mirrorInput ? 1 : 0);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /** Releases all WebGL2 resources and event listeners. Safe to call multiple times. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.handleContextLost, false);
    this.canvas.removeEventListener("webglcontextrestored", this.handleContextRestored, false);

    const gl = this.gl;
    if (this.matteProgram) {
      gl.deleteProgram(this.matteProgram);
      this.matteProgram = null;
    }
    if (this.occlusionProgram) {
      gl.deleteProgram(this.occlusionProgram);
      this.occlusionProgram = null;
    }
    if (this.homographyWarpProgram) {
      gl.deleteProgram(this.homographyWarpProgram);
      this.homographyWarpProgram = null;
    }
    if (this.relief) {
      gl.deleteProgram(this.relief.program);
      gl.deleteVertexArray(this.relief.vao);
      gl.deleteBuffer(this.relief.vbo);
      gl.deleteBuffer(this.relief.triEbo);
      gl.deleteBuffer(this.relief.wireEbo);
      this.relief = null;
    }
    if (this.particles) {
      gl.deleteProgram(this.particles.updateProgram);
      gl.deleteProgram(this.particles.renderProgram);
      gl.deleteProgram(this.particles.fadeProgram);
      gl.deleteProgram(this.particles.compositeProgram);
      gl.deleteVertexArray(this.particles.vaos[0]);
      gl.deleteVertexArray(this.particles.vaos[1]);
      gl.deleteBuffer(this.particles.vbos[0]);
      gl.deleteBuffer(this.particles.vbos[1]);
      gl.deleteTransformFeedback(this.particles.tfs[0]);
      gl.deleteTransformFeedback(this.particles.tfs[1]);
      disposeColorFramebuffer(gl, this.particles.trailFbos[0]);
      disposeColorFramebuffer(gl, this.particles.trailFbos[1]);
      this.particles = null;
    }
    disposeColorFramebuffer(gl, this.prevAlphaFbo);
    this.prevAlphaFbo = null;
    if (this.emptyVao) {
      gl.deleteVertexArray(this.emptyVao);
      this.emptyVao = null;
    }
    this.textures.dispose();
  }

  private bindTex2D(unit: number, tex: WebGLTexture): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, tex);
  }

  private resetProgramsAfterContextRestore(): void {
    this.matteProgram = null;
    this.occlusionProgram = null;
    this.homographyWarpProgram = null;
    this.relief = null;
    this.particles = null;
    this.prevAlphaFbo = null;
    this.emptyVao = this.gl.createVertexArray();
  }

  private initReliefResources(): ReliefGpuResources {
    const gl = this.gl;
    const [cols, rows] = this.options.reliefGrid ?? [256, 144];
    const geo = buildReliefGridGeometry(cols, rows);
    const program = createProgram(gl, DEPTH_RELIEF_VERT_GLSL, DEPTH_RELIEF_FRAG_GLSL);
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const triEbo = gl.createBuffer();
    const wireEbo = gl.createBuffer();
    if (!vao || !vbo || !triEbo || !wireEbo) {
      throw new Error("SpatialGpuPipeline: failed to allocate depth-relief buffers");
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, geo.uvs, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triEbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geo.triangleIndices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireEbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geo.wireIndices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);

    return {
      program,
      vao,
      vbo,
      triEbo,
      wireEbo,
      vertexCount: geo.vertexCount,
      triIndexCount: geo.triangleIndices.length,
      wireIndexCount: geo.wireIndices.length,
    };
  }

  private initParticleResources(width: number, height: number): ParticleGpuResources {
    const gl = this.gl;
    const count = Math.max(64, this.options.particleCount ?? DEFAULT_PARTICLE_COUNT);
    const initData = buildInitialParticleState(count);

    const updateProgram = createProgram(
      gl,
      FLOW_PARTICLES_UPDATE_VERT_GLSL,
      FLOW_PARTICLES_UPDATE_FRAG_GLSL,
      ["vPos", "vVel", "vAgeLife"],
      gl.INTERLEAVED_ATTRIBS,
    );
    const renderProgram = createProgram(
      gl,
      FLOW_PARTICLES_RENDER_VERT_GLSL,
      FLOW_PARTICLES_RENDER_FRAG_GLSL,
    );
    const fadeProgram = createProgram(gl, FULLSCREEN_VERT_GLSL, TRAIL_FADE_FRAG_GLSL);
    const compositeProgram = createProgram(gl, FULLSCREEN_VERT_GLSL, TRAIL_COMPOSITE_FRAG_GLSL);

    const makeBufferPair = (): [WebGLVertexArrayObject, WebGLBuffer, WebGLTransformFeedback] => {
      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      const tf = gl.createTransformFeedback();
      if (!vao || !vbo || !tf) {
        throw new Error("SpatialGpuPipeline: failed to allocate particle buffers");
      }
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, initData, gl.DYNAMIC_COPY);
      const stride = 6 * 4;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 16);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);

      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, vbo);
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
      return [vao, vbo, tf];
    };

    const [vao0, vbo0, tf0] = makeBufferPair();
    const [vao1, vbo1, tf1] = makeBufferPair();
    const fbo0 = createColorFramebuffer(gl, width, height);
    const fbo1 = createColorFramebuffer(gl, width, height);

    return {
      updateProgram,
      renderProgram,
      fadeProgram,
      compositeProgram,
      vaos: [vao0, vao1],
      vbos: [vbo0, vbo1],
      tfs: [tf0, tf1],
      trailFbos: [fbo0, fbo1],
      pingPong: 0,
      count,
      elapsedSec: 0,
    };
  }
}
