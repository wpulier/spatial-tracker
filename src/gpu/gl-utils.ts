/**
 * Headless WebGL2 shader compilation & shared GLSL ES 3.00 helpers for `@spatial-tracker/sdk/gpu`.
 * Zero React, zero Three.js, zero Gym/Studio dependencies.
 */

export const FULLSCREEN_VERT_GLSL = `#version 300 es
precision highp float;

out vec2 vUv;

void main() {
  // Single full-screen triangle via gl_VertexID (0, 1, 2)
  float x = (gl_VertexID == 1) ? 3.0 : -1.0;
  float y = (gl_VertexID == 2) ? 3.0 : -1.0;
  vUv = vec2(x * 0.5 + 0.5, 1.0 - (y * 0.5 + 0.5));
  gl_Position = vec4(x, y, 0.0, 1.0);
}
`;

/**
 * Shared GLSL ES 3.00 helper for exact 4-tap bilinear sampling of a `gl.R16UI` (`usampler2D`)
 * 16-bit depth texture.
 *
 * WebGL2 forbids hardware `gl.LINEAR` filtering on integer textures (`gl.R16UI` must use
 * `gl.NEAREST` or the texture is incomplete and renders black). This helper performs exact
 * sub-texel bilinear interpolation in shader space and normalizes `[0..65535]` -> `[0.0..1.0]`.
 */
export const SAMPLE_DEPTH16_GLSL = `
float sampleDepth16Bilinear(usampler2D tex, vec2 uv) {
  ivec2 sz = textureSize(tex, 0);
  if (sz.x <= 0 || sz.y <= 0) return 0.5;
  vec2 f = clamp(uv, vec2(0.0), vec2(1.0)) * vec2(sz) - vec2(0.5);
  ivec2 p0 = clamp(ivec2(floor(f)), ivec2(0), sz - ivec2(1));
  ivec2 p1 = clamp(p0 + ivec2(1), ivec2(0), sz - ivec2(1));
  vec2 t = clamp(f - vec2(p0), vec2(0.0), vec2(1.0));
  float d00 = float(texelFetch(tex, ivec2(p0.x, p0.y), 0).r) / 65535.0;
  float d10 = float(texelFetch(tex, ivec2(p1.x, p0.y), 0).r) / 65535.0;
  float d01 = float(texelFetch(tex, ivec2(p0.x, p1.y), 0).r) / 65535.0;
  float d11 = float(texelFetch(tex, ivec2(p1.x, p1.y), 0).r) / 65535.0;
  return mix(mix(d00, d10, t.x), mix(d01, d11, t.x), t.y);
}
`;

export function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("SpatialGpu: failed to allocate WebGLShader");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || "unknown shader compile error";
    gl.deleteShader(shader);
    throw new Error(`SpatialGpu shader compile failed:\n${log}`);
  }
  return shader;
}

export function createProgram(
  gl: WebGL2RenderingContext,
  vertSource: string,
  fragSource: string,
  transformFeedbackVaryings?: readonly string[],
  bufferMode?: number,
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSource);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error("SpatialGpu: failed to allocate WebGLProgram");
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  if (transformFeedbackVaryings && transformFeedbackVaryings.length > 0) {
    gl.transformFeedbackVaryings(
      program,
      [...transformFeedbackVaryings],
      bufferMode ?? gl.INTERLEAVED_ATTRIBS,
    );
  }
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) || "unknown link error";
    gl.deleteProgram(program);
    throw new Error(`SpatialGpu program link failed:\n${log}`);
  }
  return program;
}

export interface GpuFramebufferTarget {
  fbo: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
}

export function createColorFramebuffer(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
): GpuFramebufferTarget {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const texture = gl.createTexture();
  const fbo = gl.createFramebuffer();
  if (!texture || !fbo) {
    if (texture) gl.deleteTexture(texture);
    if (fbo) gl.deleteFramebuffer(fbo);
    throw new Error("SpatialGpu: failed to allocate FBO target");
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { fbo, texture, width: w, height: h };
}

export function disposeColorFramebuffer(
  gl: WebGL2RenderingContext,
  target: GpuFramebufferTarget | null,
): void {
  if (!target) return;
  gl.deleteFramebuffer(target.fbo);
  gl.deleteTexture(target.texture);
}
