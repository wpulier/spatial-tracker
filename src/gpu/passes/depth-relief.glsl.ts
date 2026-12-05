/**
 * Vertex-displaced 256×144 (36,864-vertex) live RGBD Relief Mesh / Point-Cloud Pass (GLSL ES 3.00).
 * Includes zero-dependency orbit camera MVP matrix builder + silhouette edge stretch culling.
 */

import { SAMPLE_DEPTH16_GLSL } from "../gl-utils";

export type ReliefRenderMode = "solid" | "wireframe" | "points";
export type ReliefColorMode = "rgb" | "normals" | "depth";

export interface DepthReliefOptions {
  mirrorCamera?: boolean;
  /** Render style: solid displaced mesh, wireframe, or point cloud (default: "solid") */
  renderMode?: ReliefRenderMode;
  /** Surface coloring: live RGB video, surface normals, or depth heatmap (default: "rgb") */
  colorMode?: ReliefColorMode;
  /** Orbit yaw angle in radians (default: 0.25) */
  yawRad?: number;
  /** Orbit pitch angle in radians (default: -0.14) */
  pitchRad?: number;
  /** Orbit camera distance (default: 2.35) */
  distance?: number;
  /** Z displacement extrusion scale (default: 0.95) */
  extrusion?: number;
  /** Maximum local depth gradient before culling stretched silhouette triangles (default: 0.14) */
  maxEdgeJump?: number;
  /** Point sprite size in CSS px when renderMode === "points" (default: 2.5) */
  pointSize?: number;
}

export interface ReliefGridGeometry {
  cols: number;
  rows: number;
  vertexCount: number;
  /** Interleaved normalized UV coordinates `[u0, v0, u1, v1, ...]` */
  uvs: Float32Array;
  /** Triangle list index buffer (`Uint32Array` since 256×144 = 36,864 fits Uint16, Uint32 scales further) */
  triangleIndices: Uint32Array;
  /** Wireframe line-segment index buffer */
  wireIndices: Uint32Array;
}

/**
 * Generates vertex UV grid + triangle/wireframe index buffers for GPU depth displacement.
 */
export function buildReliefGridGeometry(cols = 256, rows = 144): ReliefGridGeometry {
  const w = Math.max(2, Math.floor(cols));
  const h = Math.max(2, Math.floor(rows));
  const vertexCount = w * h;
  const uvs = new Float32Array(vertexCount * 2);
  let ptr = 0;
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x++) {
      uvs[ptr++] = x / (w - 1);
      uvs[ptr++] = v;
    }
  }

  const quadCount = (w - 1) * (h - 1);
  const triangleIndices = new Uint32Array(quadCount * 6);
  const wireIndices = new Uint32Array(quadCount * 4);
  let t = 0;
  let l = 0;
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i00 = y * w + x;
      const i10 = i00 + 1;
      const i01 = i00 + w;
      const i11 = i01 + 1;
      triangleIndices[t++] = i00;
      triangleIndices[t++] = i01;
      triangleIndices[t++] = i10;
      triangleIndices[t++] = i10;
      triangleIndices[t++] = i01;
      triangleIndices[t++] = i11;

      wireIndices[l++] = i00;
      wireIndices[l++] = i10;
      wireIndices[l++] = i00;
      wireIndices[l++] = i01;
    }
  }

  return { cols: w, rows: h, vertexCount, uvs, triangleIndices, wireIndices };
}

/**
 * Pure 4×4 column-major perspective × orbit-camera MVP matrix (zero Three.js).
 */
export function buildOrbitMvpMatrix(
  aspect: number,
  yawRad: number,
  pitchRad: number,
  distance: number,
  fovRad = (45 * Math.PI) / 180,
): Float32Array {
  const near = 0.05;
  const far = 25.0;
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const a = Math.max(0.25, aspect);

  // Perspective matrix (column-major)
  const p = new Float32Array(16);
  p[0] = f / a;
  p[5] = f;
  p[10] = (far + near) / (near - far);
  p[11] = -1;
  p[14] = (2 * far * near) / (near - far);

  // Orbit eye position looking at (0, 0, 0)
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);
  const ex = distance * cp * sy;
  const ey = distance * sp;
  const ez = distance * cp * cy;

  // LookAt basis: zAxis = normalize(eye - target)
  const zLen = Math.hypot(ex, ey, ez) || 1;
  const zx = ex / zLen;
  const zy = ey / zLen;
  const zz = ez / zLen;

  // xAxis = normalize(cross(up=(0,1,0), zAxis))
  let xx = zz;
  let xy = 0;
  let xz = -zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen;
  xy /= xLen;
  xz /= xLen;

  // yAxis = cross(zAxis, xAxis)
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const v = new Float32Array(16);
  v[0] = xx;
  v[1] = yx;
  v[2] = zx;
  v[3] = 0;
  v[4] = xy;
  v[5] = yy;
  v[6] = zy;
  v[7] = 0;
  v[8] = xz;
  v[9] = yz;
  v[10] = zz;
  v[11] = 0;
  v[12] = -(xx * ex + xy * ey + xz * ez);
  v[13] = -(yx * ex + yy * ey + yz * ez);
  v[14] = -(zx * ex + zy * ey + zz * ez);
  v[15] = 1;

  // out = P * V
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        p[0 * 4 + row] * v[col * 4 + 0] +
        p[1 * 4 + row] * v[col * 4 + 1] +
        p[2 * 4 + row] * v[col * 4 + 2] +
        p[3 * 4 + row] * v[col * 4 + 3];
    }
  }
  return out;
}

export const DEPTH_RELIEF_VERT_GLSL = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aUv;

uniform mat4 uMvp;
uniform usampler2D uDepthTex16;
uniform sampler2D uDepthTex8;
uniform int uDepthIs16Bit;
uniform int uHasDepth;
uniform float uExtrusion;
uniform float uAspect;
uniform float uPointSize;

out vec2 vUv;
out float vDepth;
out float vEdgeGrad;

${SAMPLE_DEPTH16_GLSL}

float readDepth(vec2 uv) {
  if (uHasDepth == 0) return 0.5;
  return (uDepthIs16Bit == 1)
    ? sampleDepth16Bilinear(uDepthTex16, uv)
    : texture(uDepthTex8, uv).r;
}

void main() {
  vUv = aUv;
  float d = readDepth(aUv);
  vDepth = d;

  // Measure local depth discontinuity so fragment shader culls stretched silhouette webs
  vec2 stepUv = vec2(1.0 / 256.0, 1.0 / 144.0);
  float dR = readDepth(aUv + vec2(stepUv.x, 0.0));
  float dL = readDepth(aUv - vec2(stepUv.x, 0.0));
  float dD = readDepth(aUv + vec2(0.0, stepUv.y));
  float dU = readDepth(aUv - vec2(0.0, stepUv.y));
  vEdgeGrad = max(max(abs(d - dR), abs(d - dL)), max(abs(d - dD), abs(d - dU)));

  float x = (aUv.x * 2.0 - 1.0) * uAspect * 0.88;
  float y = (1.0 - aUv.y * 2.0) * 0.88;
  float z = (d - 0.5) * uExtrusion;

  gl_Position = uMvp * vec4(x, y, z, 1.0);
  gl_PointSize = uPointSize;
}
`;

export const DEPTH_RELIEF_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 vUv;
in float vDepth;
in float vEdgeGrad;

out vec4 fragColor;

uniform sampler2D uCameraTex;
uniform sampler2D uNormalsTex;
uniform int uMirrorCamera;
uniform int uHasCamera;
uniform int uHasNormals;
uniform int uColorMode; // 0=rgb, 1=normals, 2=depth
uniform int uIsPoints;
uniform float uMaxEdgeJump;

vec3 depthHeatmap(float t) {
  vec3 c = clamp(vec3(
    1.5 - abs(4.0 * t - 3.0),
    1.5 - abs(4.0 * t - 2.0),
    1.5 - abs(4.0 * t - 1.0)
  ), 0.0, 1.0);
  return mix(vec3(0.06, 0.09, 0.18), c, 0.92);
}

void main() {
  if (uIsPoints == 0 && uMaxEdgeJump > 0.001 && vEdgeGrad > uMaxEdgeJump) {
    discard;
  }
  if (uIsPoints == 1) {
    vec2 pc = gl_PointCoord - vec2(0.5);
    if (dot(pc, pc) > 0.25) discard;
  }

  vec3 color;
  if (uColorMode == 1 && uHasNormals == 1) {
    color = texture(uNormalsTex, vUv).rgb;
  } else if (uColorMode == 2 || uHasCamera == 0) {
    color = depthHeatmap(vDepth);
  } else {
    vec2 camUv = (uMirrorCamera == 1) ? vec2(1.0 - vUv.x, vUv.y) : vUv;
    color = texture(uCameraTex, camUv).rgb;
  }
  fragColor = vec4(color, 1.0);
}
`;
