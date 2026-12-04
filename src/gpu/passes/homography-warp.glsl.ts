/**
 * Opt-in GPU Homography Keystone Warp & Multi-Projector Cosine Edge-Blend Output Pass (GLSL ES 3.00).
 *
 * Consumes a calibrated surface's 3×3 `displayHomography` (inverted to map display UV -> content UV)
 * and `edgeBlendUv` feather ramps (`left`, `right`, `top`, `bottom`, `gamma`) so multi-wall
 * installations warp and seamlessly edge-blend output in a single GPU pass.
 */

import type { EdgeBlendUv, Mat3x3 } from "../../core/spatial-transforms";

export interface HomographyWarpOptions {
  /**
   * 3×3 row-major `displayHomography` mapping content UV -> output display UV.
   * The pass automatically inverts it to sample content UV from display UV.
   */
  displayHomography?: Mat3x3;
  /** Optional cosine projector overlap edge-blend feather widths `[0..0.5]` */
  edgeBlendUv?: EdgeBlendUv | null;
  /** Output border RGB outside warped quad (default: black `[0, 0, 0]`) */
  borderColor?: [number, number, number];
  /** Mirror input texture horizontally before warping (default: false) */
  mirrorInput?: boolean;
}

export const HOMOGRAPHY_WARP_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSourceTex;
uniform mat3 uInvHomography; // display UV -> source content UV
uniform vec4 uEdgeBlendUv;   // (left, right, top, bottom)
uniform float uBlendGamma;
uniform vec3 uBorderColor;
uniform int uMirrorInput;

float cosineRamp(float t, float gamma) {
  float c = clamp(t, 0.0, 1.0);
  // Smooth S-curve cosine overlap ramp with gamma linearization for projector blends
  float s = 0.5 - 0.5 * cos(c * 3.14159265);
  return pow(max(0.0, s), max(0.2, gamma));
}

void main() {
  vec3 warped = uInvHomography * vec3(vUv, 1.0);
  if (abs(warped.z) < 1e-6) {
    fragColor = vec4(uBorderColor, 1.0);
    return;
  }
  vec2 srcUv = warped.xy / warped.z;
  if (srcUv.x < 0.0 || srcUv.x > 1.0 || srcUv.y < 0.0 || srcUv.y > 1.0) {
    fragColor = vec4(uBorderColor, 1.0);
    return;
  }

  vec2 sampleUv = (uMirrorInput == 1) ? vec2(1.0 - srcUv.x, srcUv.y) : srcUv;
  vec4 col = texture(uSourceTex, sampleUv);

  float atten = 1.0;
  if (uEdgeBlendUv.x > 1e-4 && vUv.x < uEdgeBlendUv.x) {
    atten *= cosineRamp(vUv.x / uEdgeBlendUv.x, uBlendGamma);
  }
  if (uEdgeBlendUv.y > 1e-4 && (1.0 - vUv.x) < uEdgeBlendUv.y) {
    atten *= cosineRamp((1.0 - vUv.x) / uEdgeBlendUv.y, uBlendGamma);
  }
  if (uEdgeBlendUv.z > 1e-4 && vUv.y < uEdgeBlendUv.z) {
    atten *= cosineRamp(vUv.y / uEdgeBlendUv.z, uBlendGamma);
  }
  if (uEdgeBlendUv.w > 1e-4 && (1.0 - vUv.y) < uEdgeBlendUv.w) {
    atten *= cosineRamp((1.0 - vUv.y) / uEdgeBlendUv.w, uBlendGamma);
  }

  fragColor = vec4(mix(uBorderColor, col.rgb, atten), col.a);
}
`;
