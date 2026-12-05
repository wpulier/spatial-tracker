/**
 * Per-pixel GPU Depth Occlusion & Relight AR Compositor Shader (GLSL ES 3.00)
 * + Pure TypeScript Torso-Anchored Relative-Depth Calibration Helper.
 *
 * Supports both:
 * 1. Metric depth models (`nearM`/`farM` from DA3-Metric / Depth Pro / LiDAR)
 * 2. Relative disparity models (`da2-coreml`, `da2-onnx`, `depth-anything-webgpu`), anchored
 *    each frame to a known tracked body landmark (torso/pelvis centroid vs virtual 3D torso Z)
 *    so relative depth models also occlude virtual content accurately!
 */

import type { SpatialFrame } from "../../protocol";
import type { SpatialBinaryFieldEntry } from "../../runtime/binary-field-codec";
import { SAMPLE_DEPTH16_GLSL } from "../gl-utils";

export interface DepthCalibrationAnchor {
  mode: "metric" | "relative";
  nearM: number;
  farM: number;
  /** Observed normalized disparity [0..1] at the torso/subject anchor (higher = closer) */
  anchorRealDepth: number;
  /** Known virtual 3D torso/subject distance in meters (default: 1.65m) */
  anchorVirtualDepth: number;
  /** Meters of depth change per unit normalized disparity around the anchor */
  disparityGain: number;
  /** 2D normalized UV where the real depth anchor was sampled */
  anchorUv: { x: number; y: number };
}

/**
 * Samples a single normalized [0..1] depth value at `(u, v)` from a `SpatialBinaryFieldEntry`
 * (`r16u` or `r8`), returning `null` if out-of-bounds or incompatible.
 */
export function sampleBinaryDepthAtUv(
  entry: SpatialBinaryFieldEntry | null | undefined,
  u: number,
  v: number,
): number | null {
  if (!entry || entry.width <= 0 || entry.height <= 0) return null;
  const x = Math.max(0, Math.min(entry.width - 1, Math.round(u * (entry.width - 1))));
  const y = Math.max(0, Math.min(entry.height - 1, Math.round(v * (entry.height - 1))));
  const idx = y * entry.width + x;
  if (entry.format === "r16u") {
    const u16 =
      entry.data instanceof Uint16Array
        ? entry.data
        : new Uint16Array(entry.data.buffer, entry.data.byteOffset, Math.floor(entry.data.byteLength / 2));
    if (idx >= u16.length) return null;
    return u16[idx] / 65535;
  }
  if (entry.format === "r8") {
    const u8 =
      entry.data instanceof Uint8Array
        ? entry.data
        : new Uint8Array(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength);
    if (idx >= u8.length) return null;
    return u8[idx] / 255;
  }
  return null;
}

/**
 * Computes per-frame depth occlusion calibration parameters (metric or torso-anchored relative).
 * Pure math — usable by both `@spatial-tracker/sdk/gpu` and Three.js custom ShaderMaterials.
 */
export function computeRelativeDepthAnchor(
  frame: SpatialFrame | null | undefined,
  depthEntry?: SpatialBinaryFieldEntry | null,
  virtualTorsoDepthM = 1.65,
  disparityGain = 1.85,
): DepthCalibrationAnchor {
  const depth = frame?.depth;
  const metaMode = depthEntry?.meta?.mode;
  const isMetric =
    depth?.mode === "metric" ||
    metaMode === "metric";
  const nearM =
    typeof depth?.nearM === "number" && Number.isFinite(depth.nearM)
      ? depth.nearM
      : typeof depthEntry?.meta?.nearM === "number"
        ? depthEntry.meta.nearM
        : 0.35;
  const farM =
    typeof depth?.farM === "number" && Number.isFinite(depth.farM)
      ? Math.max(nearM + 0.1, depth.farM)
      : typeof depthEntry?.meta?.farM === "number"
        ? Math.max(nearM + 0.1, depthEntry.meta.farM)
        : 4.5;

  // Locate torso centroid in 2D normalized frame space from tracked pose landmarks if available
  let anchorU = 0.5;
  let anchorV = 0.52;
  const pose = frame?.pose ?? frame?.poses?.[0];
  if (pose?.landmarks && pose.landmarks.length > 0) {
    // MediaPipe / Apple Vision torso indices: shoulders (11,12 or 2,5) & hips (23,24 or 8,11)
    const torsoIndices =
      pose.landmarks.length >= 25
        ? [11, 12, 23, 24]
        : pose.landmarks.length >= 12
          ? [2, 5, 8, 11]
          : [];
    let sx = 0;
    let sy = 0;
    let cnt = 0;
    for (const idx of torsoIndices) {
      const lm = pose.landmarks[idx];
      if (!lm || (typeof lm.visibility === "number" && lm.visibility < 0.25)) continue;
      if (Number.isFinite(lm.x) && Number.isFinite(lm.y)) {
        sx += lm.x;
        sy += lm.y;
        cnt += 1;
      }
    }
    if (cnt > 0) {
      anchorU = Math.max(0.05, Math.min(0.95, sx / cnt));
      anchorV = Math.max(0.05, Math.min(0.95, sy / cnt));
    }
  }

  const sampled = sampleBinaryDepthAtUv(depthEntry, anchorU, anchorV);
  const anchorRealDepth =
    sampled !== null
      ? sampled
      : typeof depth?.subjectDepthNorm === "number" && Number.isFinite(depth.subjectDepthNorm)
        ? depth.subjectDepthNorm
        : 0.5;

  const subjectVirtualZ =
    isMetric && typeof depth?.subjectDepthM === "number" && Number.isFinite(depth.subjectDepthM)
      ? depth.subjectDepthM
      : virtualTorsoDepthM;

  return {
    mode: isMetric ? "metric" : "relative",
    nearM,
    farM,
    anchorRealDepth,
    anchorVirtualDepth: subjectVirtualZ,
    disparityGain,
    anchorUv: { x: anchorU, y: anchorV },
  };
}

export interface DepthOcclusionLight {
  /** Normalized screen-space position (x, y) and virtual depth in meters (z) */
  pos: [number, number, number];
  /** RGB light color [0..1] */
  color: [number, number, number];
  /** Intensity multiplier */
  intensity: number;
}

export interface DepthOcclusionOptions {
  mirrorCamera?: boolean;
  calibration: DepthCalibrationAnchor;
  /** Up to 3 virtual point lights relighting the scene with per-pixel depth occlusion */
  lights?: readonly DepthOcclusionLight[];
  /** Ambient fill level [0..1] (default: 0.72) */
  ambient?: number;
  /** Softness of depth occlusion edge in meters (default: 0.14) */
  occlusionSoftnessM?: number;
  /** Optional debug depth visualization mix [0..1] (default: 0) */
  depthDebugMix?: number;
}

export const DEPTH_OCCLUSION_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uCameraTex;
uniform usampler2D uDepthTex16;
uniform sampler2D uDepthTex8;
uniform sampler2D uNormalsTex;

uniform int uMirrorCamera;
uniform int uDepthIs16Bit;
uniform int uHasDepth;
uniform int uHasNormals;
uniform int uCalibrationMode; // 0 = metric (nearM/farM), 1 = relative disparity anchor

uniform float uNearM;
uniform float uFarM;
uniform float uAnchorRealDepth;
uniform float uAnchorVirtualDepth;
uniform float uDisparityGain;
uniform float uAmbient;
uniform float uOcclusionSoftnessM;
uniform float uDepthDebugMix;

uniform int uLightCount;
uniform vec3 uLightPos[3];
uniform vec3 uLightColor[3];
uniform float uLightIntensity[3];

${SAMPLE_DEPTH16_GLSL}

float sampleDepthNorm(vec2 uv) {
  if (uHasDepth == 0) return 0.5;
  return (uDepthIs16Bit == 1)
    ? sampleDepth16Bilinear(uDepthTex16, uv)
    : texture(uDepthTex8, uv).r;
}

/**
 * Converts normalized depth disparity [0=far .. 1=near] to estimated depth in meters.
 */
float depthNormToMeters(float dNorm) {
  if (uCalibrationMode == 0) {
    // Metric mode: higher dNorm = closer (nearM), lower dNorm = farther (farM)
    return mix(uFarM, uNearM, clamp(dNorm, 0.0, 1.0));
  }
  // Relative disparity anchor mode: lock torso disparity to known virtual torso distance
  return max(0.15, uAnchorVirtualDepth + (uAnchorRealDepth - dNorm) * uDisparityGain);
}

vec3 turboColormap(float t) {
  vec3 c = clamp(vec3(
    1.5 - abs(4.0 * t - 3.0),
    1.5 - abs(4.0 * t - 2.0),
    1.5 - abs(4.0 * t - 1.0)
  ), 0.0, 1.0);
  return mix(vec3(0.08, 0.1, 0.24), c, 0.85);
}

void main() {
  vec2 camUv = (uMirrorCamera == 1) ? vec2(1.0 - vUv.x, vUv.y) : vUv;
  vec3 camRgb = texture(uCameraTex, camUv).rgb;

  float dNorm = sampleDepthNorm(vUv);
  float realZ = depthNormToMeters(dNorm);

  vec3 normal = vec3(0.0, 0.0, 1.0);
  if (uHasNormals == 1) {
    normal = normalize(texture(uNormalsTex, vUv).rgb * 2.0 - 1.0);
  } else if (uHasDepth == 1) {
    // Derive crisp per-pixel normal directly from 16-bit depth gradient
    vec2 texel = vec2(1.0 / 256.0, 1.0 / 144.0);
    float dx = sampleDepthNorm(vUv + vec2(texel.x, 0.0)) - sampleDepthNorm(vUv - vec2(texel.x, 0.0));
    float dy = sampleDepthNorm(vUv + vec2(0.0, texel.y)) - sampleDepthNorm(vUv - vec2(0.0, texel.y));
    normal = normalize(vec3(-dx * 4.5, dy * 4.5, 1.0));
  }

  vec3 accum = camRgb * uAmbient;
  vec3 orbOverlay = vec3(0.0);

  for (int i = 0; i < 3; i++) {
    if (i >= uLightCount) break;
    vec3 lp = uLightPos[i];
    vec3 lc = uLightColor[i];
    float li = uLightIntensity[i];

    // 3D relighting vector from pixel surface to virtual light
    vec3 toLight = vec3((lp.x - vUv.x) * 1.777, -(lp.y - vUv.y), realZ - lp.z);
    float dist = max(0.08, length(toLight));
    vec3 lDir = toLight / dist;
    float ndotl = max(0.0, dot(normal, lDir));
    float atten = 1.0 / (1.0 + dist * dist * 2.6);
    accum += camRgb * lc * (ndotl * atten * li * 1.65);

    // Virtual light orb with real per-pixel depth occlusion:
    // visible when light is closer than realZ (lp.z < realZ), smoothly occluded behind foreground!
    float orbDist = length(vec2((vUv.x - lp.x) * 1.777, vUv.y - lp.y));
    float orbGlow = exp(-orbDist * 28.0) * 1.2 + exp(-orbDist * 8.5) * 0.32;
    float visibility = smoothstep(lp.z - uOcclusionSoftnessM, lp.z + uOcclusionSoftnessM, realZ);
    orbOverlay += lc * orbGlow * visibility * li;
  }

  vec3 lit = accum + orbOverlay;
  if (uDepthDebugMix > 0.001) {
    lit = mix(lit, turboColormap(dNorm), clamp(uDepthDebugMix, 0.0, 1.0));
  }
  fragColor = vec4(lit, 1.0);
}
`;
