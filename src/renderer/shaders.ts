// GLSL ES 3.00 shaders. Pipeline per frame:
//
//   1. BACKGROUND  -> half-resolution target. Domain-warped fractal noise: the
//                     slowly morphing "aurora" behind everything.
//   2. FADE        -> multiplies the trail target toward black, so last frame's
//                     particles linger as motion trails.
//   3. POINTS      -> additively splats every particle into the trail target.
//   4. COMPOSITE   -> screen. Shockwaves refract both layers like a lens; adds
//                     the player, chromatic aberration, vignette, tone mapping
//                     and film grain.

/** Fullscreen triangle generated from gl_VertexID, so no vertex buffer is needed. */
export const FULLSCREEN_VS = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const BACKGROUND_FS = /* glsl */ `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uEnergy;  // 0..1 combo heat
uniform float uDanger;  // 0..1 swarm pressure
uniform float uPulse;   // 0..1 recent shockwave
out vec4 outColor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) {
    v += a * vnoise(p);
    p = m * p;
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  float t = uTime * (0.03 + 0.05 * uEnergy);
  vec2 p = uv * 1.7;

  // Domain warping: noise displaces the coordinates of more noise, twice.
  vec2 q = vec2(fbm(p + vec2(0.0, t)), fbm(p + vec2(5.2, 1.3) - t));
  vec2 r = vec2(fbm(p + 3.5 * q + vec2(1.7, 9.2) + 1.3 * t),
                fbm(p + 3.5 * q + vec2(8.3, 2.8) - 1.1 * t));
  float f = fbm(p + 3.0 * r);

  vec3 ink    = vec3(0.010, 0.012, 0.030);
  vec3 indigo = vec3(0.080, 0.055, 0.220);
  vec3 teal   = vec3(0.015, 0.230, 0.290);
  vec3 rose   = vec3(0.340, 0.040, 0.200);
  vec3 amber  = vec3(0.520, 0.280, 0.050);

  vec3 col = mix(ink, indigo, smoothstep(0.2, 0.9, f));
  col = mix(col, teal, smoothstep(0.35, 1.0, length(q)) * 0.7);
  col = mix(col, rose, smoothstep(0.55, 1.0, r.y) * (0.2 + 0.65 * uDanger));
  col += amber * pow(smoothstep(0.55, 1.0, r.x), 2.0) * (0.12 + 0.9 * uEnergy);

  // Thin luminous filaments where the warp folds over itself.
  float filament = pow(max(1.0 - abs(f - 0.55) * 4.0, 0.0), 6.0);
  col += vec3(0.25, 0.55, 0.65) * filament * (0.10 + 0.30 * uEnergy + 0.45 * uPulse);

  col *= 0.7 + 0.3 * f;
  outColor = vec4(col, 1.0);
}`;

export const FADE_FS = /* glsl */ `#version 300 es
precision mediump float;
uniform vec4 uColor;
out vec4 outColor;
void main() { outColor = uColor; }`;

export const POINTS_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec4 aParticle; // x, y, size, tint (kind + brightness)
uniform vec2 uWorld;
uniform float uScale;     // device pixels per world pixel
uniform float uMaxPoint;
out float vKind;
out float vBright;
void main() {
  vec2 clip = aParticle.xy / uWorld * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  float kind = floor(aParticle.w);
  // The sprite is larger than the particle so its glow has room to fall off.
  float halo = kind < 0.5 ? 3.0 : 2.6;
  gl_PointSize = aParticle.z > 0.0 ? min(aParticle.z * halo * uScale, uMaxPoint) : 0.0;
  vKind = kind;
  vBright = fract(aParticle.w);
}`;

export const POINTS_FS = /* glsl */ `#version 300 es
precision highp float;
in float vKind;
in float vBright;
out vec4 outColor;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float d2 = dot(c, c);
  vec3 col;
  float a;
  if (vKind < 0.5) {
    // Dust: soft gaussian motes, cool blue brightening to mint with speed.
    a = exp(-d2 * 7.0) * (0.16 + 0.84 * vBright);
    col = mix(vec3(0.20, 0.42, 1.00), vec3(0.55, 1.00, 0.92), vBright);
  } else if (vKind < 1.5) {
    // Spark: hot core with a four-point lens flare.
    float core = exp(-d2 * 18.0);
    float flare = exp(-abs(c.x) * 22.0) * exp(-abs(c.y) * 3.0)
                + exp(-abs(c.y) * 22.0) * exp(-abs(c.x) * 3.0);
    a = core * 1.4 + flare * 0.55 + exp(-d2 * 3.0) * 0.25;
    col = vec3(1.00, 0.74, 0.34) * (0.7 + 0.5 * vBright);
  } else {
    // Shard: a hard-edged diamond so threats read instantly.
    float m = abs(c.x) + abs(c.y);
    float body = smoothstep(0.55, 0.45, m);
    float edge = smoothstep(0.12, 0.0, abs(m - 0.5));
    a = (body * 0.5 + edge * 0.95 + exp(-m * 3.5) * 0.35) * vBright;
    col = mix(vec3(1.00, 0.16, 0.40), vec3(1.00, 0.66, 0.86), edge);
  }
  if (a < 0.004) discard;
  outColor = vec4(col * a, a);
}`;

export const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uBackground;
uniform sampler2D uTrails;
uniform vec2 uRes;        // canvas size in device pixels
uniform float uScale;     // device pixels per world pixel
uniform float uTime;
uniform vec2 uShake;      // world pixels
uniform float uFlash;
uniform float uAberration;
uniform vec4 uRings[4];   // x, y, radius, strength
uniform vec4 uPlayer;     // x, y, radius, visibility
uniform float uBlink;
uniform float uReady;
out vec4 outColor;

vec2 toUv(vec2 world) {
  return vec2(world.x * uScale / uRes.x, 1.0 - world.y * uScale / uRes.y);
}

void main() {
  vec2 world = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uScale - uShake;

  // Shockwaves act as expanding lenses: sample the scene displaced along the
  // ring normal, and add a bright rim on the wavefront.
  vec2 offset = vec2(0.0);
  float rim = 0.0;
  for (int i = 0; i < 4; i++) {
    vec4 ring = uRings[i];
    if (ring.w <= 0.0) continue;
    vec2 d = world - ring.xy;
    float len = length(d) + 1e-4;
    float band = len - ring.z;
    float lens = exp(-band * band / 450.0);
    offset += d / len * lens * 24.0 * ring.w;
    rim += (exp(-band * band / 14.0) + lens * 0.18) * ring.w;
  }

  vec2 uv = toUv(world - offset);
  vec3 bg = texture(uBackground, uv).rgb;
  vec2 split = (uv - 0.5) * uAberration * 0.012;
  vec3 trails = vec3(texture(uTrails, uv + split).r,
                     texture(uTrails, uv).g,
                     texture(uTrails, uv - split).b);
  vec3 col = bg + trails;
  col += vec3(0.55, 0.92, 1.0) * rim * 0.9;

  // The player: a crisp core, a rim, a wide halo, and a ready ring when a
  // pulse is available. Drawn analytically so it is sharp at any size.
  if (uPlayer.w > 0.0) {
    float d = length(world - uPlayer.xy);
    float r = uPlayer.z;
    float core = smoothstep(r, r - 1.5, d);
    float edge = exp(-pow((d - r) / 2.2, 2.0));
    float halo = exp(-max(d - r, 0.0) / (r * 1.6));
    float ready = exp(-pow((d - r - 9.0 - sin(uTime * 5.0)) / 1.3, 2.0)) * uReady;
    vec3 light = vec3(1.0) * core * 1.3
               + vec3(0.55, 0.95, 1.0) * (halo * 0.85 + edge * 0.7)
               + vec3(1.0, 0.8, 0.45) * ready * 0.8;
    col += light * uPlayer.w * uBlink;
  }

  col += vec3(0.9, 0.08, 0.25) * uFlash * 0.45;

  vec2 q = gl_FragCoord.xy / uRes;
  float vignette = pow(16.0 * q.x * q.y * (1.0 - q.x) * (1.0 - q.y), 0.2);
  col *= mix(0.5, 1.0, vignette);

  col = vec3(1.0) - exp(-col * 1.25); // soft filmic roll-off for additive light

  float grain = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 91.0, vec2(12.9898, 78.233))) * 43758.5453);
  col += (grain - 0.5) * 0.022;

  outColor = vec4(col, 1.0);
}`;
