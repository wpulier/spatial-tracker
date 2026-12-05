/**
 * WebGL2 Transform-Feedback Ping-Pong GPU Fluid Particle Advection Pass (GLSL ES 3.00).
 * Drives 65,536 particles at 60fps directly from `uFlowTex` (`rg16f` dense optical flow)
 * with velocity-colored additive point rendering over a decaying trail FBO.
 */

export interface FlowParticlesOptions {
  /** Whether to composite live camera subtly underneath fluid trails (default: true) */
  showCameraBackdrop?: boolean;
  /** Backdrop opacity [0..1] (default: 0.42) */
  backdropAlpha?: number;
  /** Mirror camera horizontally (default: true) */
  mirrorCamera?: boolean;
  /** Frame delta time in seconds (default: 1/60) */
  dtSec?: number;
  /** Optical flow force multiplier (default: 1.8) */
  flowGain?: number;
  /** Velocity damping per frame [0.85..0.995] (default: 0.94) */
  drag?: number;
  /** Trail persistence decay [0.7..0.98] (default: 0.90) */
  trailDecay?: number;
  /** Particle sprite size in px (default: 2.0) */
  pointSize?: number;
}

export const DEFAULT_PARTICLE_COUNT = 65536;

/**
 * Deterministic initial state for `count` particles:
 * interleaved `[x, y, vx, vy, age, life]` (6 floats = 24 bytes per particle).
 */
export function buildInitialParticleState(count = DEFAULT_PARTICLE_COUNT): Float32Array {
  const n = Math.max(64, Math.floor(count));
  const data = new Float32Array(n * 6);
  let seed = 0x1234567;
  const rand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let i = 0; i < n; i++) {
    const o = i * 6;
    data[o] = rand(); // x [0..1]
    data[o + 1] = rand(); // y [0..1]
    data[o + 2] = 0; // vx
    data[o + 3] = 0; // vy
    data[o + 4] = rand(); // age [0..life]
    data[o + 5] = 0.65 + rand() * 1.15; // life seconds
  }
  return data;
}

export const FLOW_PARTICLES_UPDATE_VERT_GLSL = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aVel;
layout(location = 2) in vec2 aAgeLife;

uniform sampler2D uFlowTex;
uniform int uHasFlow;
uniform float uDt;
uniform float uTime;
uniform float uFlowGain;
uniform float uDrag;

out vec2 vPos;
out vec2 vVel;
out vec2 vAgeLife;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 pos = aPos;
  vec2 vel = aVel;
  float age = aAgeLife.x + uDt;
  float life = max(0.25, aAgeLife.y);

  if (uHasFlow == 1) {
    vec2 flow = texture(uFlowTex, clamp(pos, vec2(0.0), vec2(1.0))).rg;
    // Clamp extreme outlier vectors while keeping subtle swirl responsive
    flow = clamp(flow, vec2(-0.25), vec2(0.25));
    vel = vel * uDrag + flow * uFlowGain;
  } else {
    // Gentle ambient curl field when optical flow hasn't arrived yet
    float angle = sin(pos.x * 6.28 + uTime * 0.6) * cos(pos.y * 6.28 - uTime * 0.5) * 3.14159;
    vel = vel * uDrag + vec2(cos(angle), sin(angle)) * 0.002;
  }

  pos += vel * (uDt * 18.0);

  // Respawn particles that expire or leave viewport
  bool outOfBounds = pos.x < -0.02 || pos.x > 1.02 || pos.y < -0.02 || pos.y > 1.02;
  if (age >= life || outOfBounds) {
    float id = float(gl_VertexID);
    pos = vec2(
      hash12(vec2(id * 0.0137, uTime * 1.13 + 0.17)),
      hash12(vec2(id * 0.0291, uTime * 0.79 + 4.31))
    );
    vel = vec2(0.0);
    age = 0.0;
    life = 0.7 + hash12(vec2(id * 0.0073, uTime * 0.37)) * 1.1;
  }

  vPos = pos;
  vVel = vel;
  vAgeLife = vec2(age, life);
}
`;

export const FLOW_PARTICLES_UPDATE_FRAG_GLSL = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(0.0);
}
`;

export const FLOW_PARTICLES_RENDER_VERT_GLSL = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aVel;
layout(location = 2) in vec2 aAgeLife;

uniform float uPointSize;

out float vSpeed;
out float vFade;

void main() {
  vec2 ndc = vec2(aPos.x * 2.0 - 1.0, 1.0 - aPos.y * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  float speed = length(aVel) * 26.0;
  vSpeed = clamp(speed, 0.0, 1.0);
  float lifeNorm = clamp(aAgeLife.x / max(0.05, aAgeLife.y), 0.0, 1.0);
  vFade = sin(lifeNorm * 3.14159265);
  gl_PointSize = uPointSize * (0.75 + vSpeed * 1.45);
}
`;

export const FLOW_PARTICLES_RENDER_FRAG_GLSL = `#version 300 es
precision highp float;

in float vSpeed;
in float vFade;
out vec4 fragColor;

void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float r2 = dot(c, c);
  if (r2 > 0.25) discard;
  float core = exp(-r2 * 14.0);
  vec3 slowCol = vec3(0.14, 0.56, 0.96);
  vec3 midCol = vec3(0.18, 0.92, 0.76);
  vec3 fastCol = vec3(1.0, 0.62, 0.22);
  vec3 col = (vSpeed < 0.5)
    ? mix(slowCol, midCol, vSpeed * 2.0)
    : mix(midCol, fastCol, (vSpeed - 0.5) * 2.0);
  float alpha = core * vFade * (0.28 + 0.72 * vSpeed);
  fragColor = vec4(col * alpha, alpha);
}
`;

export const TRAIL_FADE_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uPrevTrailTex;
uniform float uTrailDecay;

void main() {
  vec4 prev = texture(uPrevTrailTex, vUv);
  fragColor = prev * uTrailDecay;
}
`;

export const TRAIL_COMPOSITE_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uTrailTex;
uniform sampler2D uCameraTex;
uniform int uShowBackdrop;
uniform int uMirrorCamera;
uniform float uBackdropAlpha;

void main() {
  vec3 base = vec3(0.03, 0.05, 0.09);
  if (uShowBackdrop == 1) {
    vec2 camUv = (uMirrorCamera == 1) ? vec2(1.0 - vUv.x, vUv.y) : vUv;
    vec3 cam = texture(uCameraTex, camUv).rgb;
    base = mix(base, cam, clamp(uBackdropAlpha, 0.0, 1.0));
  }
  vec4 trail = texture(uTrailTex, vUv);
  fragColor = vec4(clamp(base + trail.rgb, vec3(0.0), vec3(1.0)), 1.0);
}
`;
