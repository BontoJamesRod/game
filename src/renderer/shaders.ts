// GLSL ES 3.00 shaders. Pipeline per frame:
//
//   1. BACKGROUND  -> half-resolution target. Domain-warped fractal noise: the
//                     slowly morphing "aurora" behind everything.
//   2. FADE        -> multiplies the trail target toward black, so last frame's
//                     particles linger as motion trails.
//   3. POINTS      -> additively splats every particle into the trail target:
//                     the engine's, then the JS-side effect sprites.
//   4. COMPOSITE   -> screen. Shockwaves refract both layers like a lens; adds
//                     the player, the death-burst ring, chromatic aberration,
//                     vignette, the low-health and nova edge glows, tone
//                     mapping and film grain.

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

// Shared by the prism sprite and the nova glow so the power-up and its blast
// show the same spectrum. Takes a unit direction rather than an angle: atan is
// undefined at the origin, and a single NaN would linger in the trail target.
const SPECTRUM = /* glsl */ `
vec3 spectrum(vec2 dir, float phase) {
  vec3 ph = phase + vec3(0.0, 2.0943951, 4.1887902);
  return clamp(0.5 + 0.75 * (dir.x * cos(ph) - dir.y * sin(ph)), 0.0, 1.0);
}`;

export const POINTS_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec4 aParticle; // x, y, size, tint (kind + brightness)
uniform vec2 uRes;        // canvas size in device pixels
uniform vec2 uOrigin;     // the arena's top-left corner, device pixels from the top left
uniform float uScale;     // device pixels per world pixel
uniform float uTurned;    // 1 when world x runs down the screen
uniform float uMaxPoint;
out float vKind;
out float vBright;
void main() {
  vec2 across = uTurned > 0.5 ? aParticle.yx : aParticle.xy;
  vec2 clip = (uOrigin + across * uScale) / uRes * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  float kind = floor(aParticle.w);
  // The sprite is larger than the particle so its glow has room to fall off.
  // Gaussians (dust, light) need the most; the prism's star fills its sprite.
  float halo = 2.6;
  if (kind < 0.5 || abs(kind - 4.0) < 0.5) halo = 3.0;
  else if (abs(kind - 3.0) < 0.5) halo = 2.4;
  gl_PointSize = aParticle.z > 0.0 ? min(aParticle.z * halo * uScale, uMaxPoint) : 0.0;
  vKind = kind;
  vBright = fract(aParticle.w);
}`;

export const POINTS_FS = /* glsl */ `#version 300 es
precision highp float;
uniform float uTime;
uniform float uPrey;       // 1 when shards are prey rather than a threat
in float vKind;
in float vBright;
out vec4 outColor;
${SPECTRUM}

// The union of two opposed triangles, each the max of three half-planes. Equal
// to the triangles' inradius on the outline; the tips sit at twice that.
float hexagram(vec2 p) {
  const vec2 n1 = vec2(0.8660254, 0.5);
  const vec2 n2 = vec2(-0.8660254, 0.5);
  float up = max(-p.y, max(dot(p, n1), dot(p, n2)));
  float down = max(p.y, max(-dot(p, n1), -dot(p, n2)));
  return min(up, down);
}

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
  } else if (vKind < 2.5) {
    // Shard: a hard-edged diamond so threats read instantly.
    float m = abs(c.x) + abs(c.y);
    float body = smoothstep(0.55, 0.45, m);
    float edge = smoothstep(0.12, 0.0, abs(m - 0.5));
    a = (body * 0.5 + edge * 0.95 + exp(-m * 3.5) * 0.35) * vBright;
    // Red hurts, green is prey (Hunter mode).
    vec3 fill = mix(vec3(1.00, 0.16, 0.40), vec3(0.20, 1.00, 0.45), uPrey);
    vec3 line = mix(vec3(1.00, 0.66, 0.86), vec3(0.78, 1.00, 0.80), uPrey);
    col = mix(fill, line, edge);
  } else if (vKind < 3.5) {
    // Prism: a spinning six-pointed crystal with a white-hot heart. It is the
    // only sprite that changes colour, so the rare power-up reads at a glance;
    // the hue follows the angle around it, like light split by a prism.
    float sn = sin(uTime * 1.3);
    float cs = cos(uTime * 1.3);
    vec2 p = mat2(cs, sn, -sn, cs) * c;
    float r = sqrt(d2);
    float h = hexagram(p);
    float body = 1.0 - smoothstep(0.33, 0.39, h);
    float e = (h - 0.36) * 26.0; // squared by hand: pow() is undefined for a negative base
    float edge = exp(-e * e);
    float glow = exp(-max(h - 0.36, 0.0) * 14.0);
    // Ridges from the heart to each tip, so it reads as cut glass, not a decal.
    float spoke = min(abs(p.x), min(abs(dot(p, vec2(-0.5, 0.8660254))), abs(dot(p, vec2(0.5, 0.8660254)))));
    float facet = exp(-spoke * 30.0) * body;
    float core = exp(-d2 * 30.0);
    // Fades out before the sprite's square edge, which a tip can point at.
    float window = 1.0 - smoothstep(0.78, 1.0, r);
    a = (core * 1.6 + edge * 0.85 + body * 0.3 + facet * 0.45 + glow * 0.3) * window;
    a *= (0.15 + 0.85 * vBright) * (0.9 + 0.1 * sin(uTime * 11.0));
    vec3 hue = spectrum(p / max(r, 1e-4), uTime * 2.2);
    col = mix(hue, vec3(1.0), clamp(core * 1.5 + facet * 0.35, 0.0, 1.0));
  } else if (vKind < 4.5) {
    // Light: motes shed by the player, in the player's own cyan so the wake
    // reads as part of it rather than as something to collect.
    float core = exp(-d2 * 16.0);
    a = (exp(-d2 * 6.0) * 0.7 + core * 0.5) * vBright;
    col = mix(vec3(0.55, 0.95, 1.00), vec3(1.0), core);
  } else {
    // Ember: death-burst debris that cools as it dies, white-hot while bright
    // and rose to magenta as the brightness drains away.
    float core = exp(-d2 * 14.0);
    a = (core + exp(-d2 * 4.5) * 0.3) * vBright;
    vec3 rose = mix(vec3(0.80, 0.08, 0.62), vec3(1.00, 0.28, 0.48), vBright);
    col = mix(rose, vec3(1.00, 0.93, 0.88), smoothstep(0.35, 0.95, vBright) * (0.4 + 0.6 * core));
  }
  if (a < 0.004) discard;
  outColor = vec4(col * a, a);
}`;

export const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uBackground;
uniform sampler2D uTrails;
uniform vec2 uRes;        // canvas size in device pixels
uniform vec2 uOrigin;     // the arena's top-left corner, device pixels from the top left
uniform vec2 uArena;      // arena size in world pixels
uniform float uScale;     // device pixels per world pixel
uniform float uTurned;    // 1 when world x runs down the screen
uniform float uFramed;    // 1 when the arena does not fill the window
uniform float uTime;
uniform vec2 uShake;      // world pixels
uniform float uFlash;
uniform float uAberration;
uniform vec4 uRings[4];   // x, y, radius, strength
uniform vec4 uPlayer;     // x, y, radius, visibility
uniform float uBlink;
uniform float uReady;
uniform float uLowHealth; // 0..1
uniform float uNova;      // 0..1 recent prism blast
uniform vec3 uBurst;      // death burst: x, y (world pixels), seconds since; < 0 = none
out vec4 outColor;
${SPECTRUM}

vec2 toUv(vec2 world) {
  vec2 px = uOrigin + (uTurned > 0.5 ? world.yx : world) * uScale;
  return vec2(px.x, uRes.y - px.y) / uRes;
}

void main() {
  vec2 still = (vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) - uOrigin) / uScale;
  if (uTurned > 0.5) still = still.yx; // swapping axes keeps every distance below
  vec2 world = still - uShake;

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
    // Squared by hand: pow() is undefined for a negative base in GLSL.
    float e = (d - r) / 2.2;
    float edge = exp(-e * e);
    float halo = exp(-max(d - r, 0.0) / (r * 1.6));
    float k = (d - r - 9.0 - sin(uTime * 5.0)) / 1.3;
    float ready = exp(-k * k) * uReady;
    vec3 light = vec3(1.0) * core * 1.3
               + vec3(0.55, 0.95, 1.0) * (halo * 0.85 + edge * 0.7)
               + vec3(1.0, 0.8, 0.45) * ready * 0.8;
    col += light * uPlayer.w * uBlink;
  }

  // Death burst: one wide ring that outruns every shockwave, cooling from the
  // player's cyan-white to ember rose, and a white bloom for the first instant.
  if (uBurst.z >= 0.0 && uBurst.z < 1.2) {
    float t = uBurst.z;
    float life = 1.0 - t / 1.2;
    float dist = length(world - uBurst.xy);
    float band = dist - 900.0 * t;
    float width = 6.0 + 50.0 * t; // the wavefront spreads as it travels
    float wave = exp(-band * band / (width * width))
               + exp(min(band, 0.0) / 140.0) * (1.0 - smoothstep(0.0, width, band)) * 0.2;
    col += mix(vec3(1.0, 0.3, 0.6), vec3(0.8, 0.97, 1.0), life) * wave * life * life * 1.6;
    float bloom = max(1.0 - t / 0.15, 0.0);
    col += vec3(1.0) * bloom * bloom * (0.5 + 2.0 * exp(-dist / 240.0));
  }

  col += vec3(0.9, 0.08, 0.25) * uFlash * 0.45;

  // A fixed arena in a window of another shape: dim what lies outside it and
  // draw its edge, since that is a wall to the player.
  if (uFramed > 0.5) {
    vec2 past = abs(still - uArena * 0.5) - uArena * 0.5;
    float outside = max(past.x, past.y) * uScale; // device pixels; negative inside
    col *= mix(1.0, 0.22, smoothstep(-0.5, 0.5, outside));
    float glow = max(outside, 0.0) / 14.0;
    col += vec3(0.30, 0.62, 0.75) * (exp(-outside * outside / 1.6) * 0.55 + exp(-glow * glow) * step(0.0, outside) * 0.05);
  }

  vec2 q = gl_FragCoord.xy / uRes;
  float vignette = pow(16.0 * q.x * q.y * (1.0 - q.x) * (1.0 - q.y), 0.2);
  col *= mix(0.5, 1.0, vignette);

  // Edge glows come after the vignette, which would otherwise dim them right
  // where they live. Distances are in short-side units so the band is equally
  // wide on any aspect ratio; summing the two axes rounds off the corners.
  vec2 fromEdge = min(q, 1.0 - q) * uRes / min(uRes.x, uRes.y);
  float border = exp(-fromEdge.x * 9.0) + exp(-fromEdge.y * 9.0);

  // Low health: a red heartbeat (~1.6 Hz) held to the border so it warns
  // without hiding the playfield.
  float beat = 0.6 + 0.4 * sin(uTime * 10.05);
  col += vec3(0.9, 0.06, 0.2) * border * beat * uLowHealth * 0.55;

  // Nova: the prism's spectrum blooms in from the edges, hue running around
  // the screen, with a slight lift everywhere so the whole frame feels it.
  vec2 fromCentre = gl_FragCoord.xy - 0.5 * uRes;
  vec3 hue = spectrum(fromCentre / max(length(fromCentre), 1e-4), uTime * 3.0);
  col += (hue * border * 0.9 + 0.07) * uNova;

  col = vec3(1.0) - exp(-col * 1.25); // soft filmic roll-off for additive light

  float grain = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 91.0, vec2(12.9898, 78.233))) * 43758.5453);
  col += (grain - 0.5) * 0.022;

  outColor = vec4(col, 1.0);
}`;
