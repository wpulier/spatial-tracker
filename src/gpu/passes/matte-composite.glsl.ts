/**
 * Single-pass GLSL ES 3.00 GPU matte refinement & compositing shader:
 * - Joint-bilateral alpha edge refinement guided by live camera RGB (kills 64x36/384x216 jagged halo)
 * - Temporal mask stabilization against previous alpha buffer
 * - Color spill suppression + optional RVM `segFgr` foreground composite
 * - Clean-plate subject erasure & optional head-oval preservation mask
 */

export interface MatteCompositeOptions {
  /** Mirror camera horizontally to match mirrored `SpatialFrame` coordinates (default: true) */
  mirrorCamera?: boolean;
  /** Joint-bilateral guidance color sigma (default: 0.14; 0 disables refinement) */
  bilateralSigmaColor?: number;
  /** Alpha threshold low/high soft clip (default: [0.08, 0.92]) */
  alphaRange?: [number, number];
  /** Temporal blend factor with previous frame matte (0 = off, 0.35 = calm) */
  temporalBlend?: number;
  /** Background mode: "camera" | "clean-plate" | "solid" | "erase-subject" */
  backgroundMode?: "camera" | "clean-plate" | "solid" | "erase-subject";
  /** Solid background RGB [0..1] when backgroundMode === "solid" */
  solidColor?: [number, number, number];
  /** Optional RVM foreground spill suppression strength [0..1] */
  spillSuppress?: number;
  /** Optional head-oval preserve mask in normalized coords [cx, cy, rx, ry] */
  headOval?: [number, number, number, number] | null;
}

export const MATTE_COMPOSITE_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uCameraTex;
uniform sampler2D uCleanPlateTex;
uniform sampler2D uSegAlphaTex;
uniform sampler2D uSegFgrTex;
uniform sampler2D uPrevAlphaTex;

uniform int uMirrorCamera;
uniform int uHasSegAlpha;
uniform int uHasSegFgr;
uniform int uHasCleanPlate;
uniform int uHasPrevAlpha;
uniform int uBackgroundMode; // 0=camera, 1=clean-plate, 2=solid, 3=erase-subject
uniform float uBilateralSigmaColor;
uniform vec2 uAlphaRange;
uniform float uTemporalBlend;
uniform float uSpillSuppress;
uniform vec3 uSolidColor;
uniform vec4 uHeadOval; // cx, cy, rx, ry (rx<=0 disables)

float refineAlphaJointBilateral(vec2 uv, vec3 centerRgb, vec2 camTexel) {
  float aCenter = texture(uSegAlphaTex, uv).r;
  if (uBilateralSigmaColor <= 0.001) {
    return aCenter;
  }
  float invTwoSigmaSq = 1.0 / (2.0 * uBilateralSigmaColor * uBilateralSigmaColor);
  float wSum = 1.0;
  float aSum = aCenter;
  for (int dy = -2; dy <= 2; dy++) {
    for (int dx = -2; dx <= 2; dx++) {
      if (dx == 0 && dy == 0) continue;
      vec2 off = vec2(float(dx), float(dy)) * camTexel * 2.0;
      vec2 nbUv = clamp(uv + off, vec2(0.0), vec2(1.0));
      vec2 nbCamUv = (uMirrorCamera == 1) ? vec2(1.0 - nbUv.x, nbUv.y) : nbUv;
      vec3 nbRgb = texture(uCameraTex, nbCamUv).rgb;
      vec3 diff = nbRgb - centerRgb;
      float colorDistSq = dot(diff, diff);
      float spatialW = exp(-float(dx * dx + dy * dy) / 6.0);
      float w = spatialW * exp(-colorDistSq * invTwoSigmaSq);
      wSum += w;
      aSum += texture(uSegAlphaTex, nbUv).r * w;
    }
  }
  return aSum / wSum;
}

void main() {
  vec2 camUv = (uMirrorCamera == 1) ? vec2(1.0 - vUv.x, vUv.y) : vUv;
  vec3 camRgb = texture(uCameraTex, camUv).rgb;
  ivec2 camSz = textureSize(uCameraTex, 0);
  vec2 camTexel = 1.0 / max(vec2(1.0), vec2(camSz));

  float alpha = (uHasSegAlpha == 1)
    ? refineAlphaJointBilateral(vUv, camRgb, camTexel)
    : 1.0;

  if (uHasPrevAlpha == 1 && uTemporalBlend > 0.001) {
    float prevA = texture(uPrevAlphaTex, vUv).r;
    // Motion-adaptive temporal blend: lock static hair edges, stay instant on fast movement
    float diff = abs(alpha - prevA);
    float adaptive = mix(uTemporalBlend, 0.0, smoothstep(0.06, 0.25, diff));
    alpha = mix(alpha, prevA, adaptive);
  }

  alpha = smoothstep(uAlphaRange.x, max(uAlphaRange.x + 0.01, uAlphaRange.y), alpha);

  // Optional head-oval preserve mask (for body-swap mirrors)
  if (uHeadOval.z > 0.001 && uHeadOval.w > 0.001) {
    vec2 rel = (vUv - uHeadOval.xy) / uHeadOval.zw;
    float headKeep = 1.0 - smoothstep(0.82, 1.05, dot(rel, rel));
    alpha = max(alpha, headKeep);
  }

  vec3 fgRgb = (uHasSegFgr == 1) ? texture(uSegFgrTex, vUv).rgb : camRgb;
  if (uSpillSuppress > 0.001) {
    float luma = dot(fgRgb, vec3(0.299, 0.587, 0.114));
    // Gentle edge despill where alpha is semi-transparent
    float edgeMask = 4.0 * alpha * (1.0 - alpha);
    fgRgb = mix(fgRgb, vec3(luma), edgeMask * uSpillSuppress * 0.45);
  }

  vec3 bgRgb = camRgb;
  if (uBackgroundMode == 1 && uHasCleanPlate == 1) {
    bgRgb = texture(uCleanPlateTex, camUv).rgb;
  } else if (uBackgroundMode == 2) {
    bgRgb = uSolidColor;
  } else if (uBackgroundMode == 3) {
    vec3 plate = (uHasCleanPlate == 1) ? texture(uCleanPlateTex, camUv).rgb : uSolidColor;
    // Erase subject using clean plate; keep head oval if specified
    float eraseFactor = (uHeadOval.z > 0.001 && uHeadOval.w > 0.001)
      ? max(0.0, alpha - (1.0 - smoothstep(0.82, 1.05, dot((vUv - uHeadOval.xy) / uHeadOval.zw, (vUv - uHeadOval.xy) / uHeadOval.zw))))
      : alpha;
    fragColor = vec4(mix(camRgb, plate, eraseFactor), 1.0);
    return;
  }

  fragColor = vec4(mix(bgRgb, fgRgb, alpha), alpha);
}
`;
