import { FLOATS_PER_PARTICLE } from '../abi';
import type { View } from '../view';
import { createProgram, createTarget, deleteTarget, type Program, type RenderTarget } from './gl';
import { BACKGROUND_FS, COMPOSITE_FS, FADE_FS, FULLSCREEN_VS, POINTS_FS, POINTS_VS } from './shaders';

export interface FrameParams {
  particles: Float32Array;
  particleCount: number;
  /** Where the arena sits in the window. All positions below are in arena units. */
  view: View;
  time: number;
  player: { x: number; y: number; radius: number; visibility: number; blink: number; ready: boolean };
  /** `MAX_RINGS * 4` floats: x, y, radius, strength. */
  rings: Float32Array;
  energy: number;
  danger: number;
  pulse: number;
  flash: number;
  aberration: number;
  shakeX: number;
  shakeY: number;
  /** Fraction of last frame's trails kept this frame (0..1). */
  persistence: number;
  /** JS-side sprites, same [x, y, size, tint] encoding, drawn after the engine particles. */
  extra: Float32Array;
  extraCount: number;
  /** Draw shards as prey rather than as a threat (Hunter mode). */
  prey: boolean;
  /** 0..1: red pulse at the screen edges when a run is nearly over. */
  lowHealth: number;
  /** 0..1: recent nova (prism blast); a brief rainbow bloom at the screen edges. */
  nova: number;
  /** Death burst: world position and seconds since the player died; t < 0 means none. */
  burst: { x: number; y: number; t: number };
}

/** Background is soft, so it renders at a fraction of the screen resolution. */
const BACKGROUND_SCALE = 0.5;

export class Renderer {
  hdr = false;
  private readonly gl: WebGL2RenderingContext;
  private background!: Program;
  private fade!: Program;
  private points!: Program;
  private composite!: Program;
  private emptyVao!: WebGLVertexArrayObject;
  private particleVao!: WebGLVertexArrayObject;
  private particleBuffer!: WebGLBuffer;
  private extraVao!: WebGLVertexArrayObject;
  private extraBuffer!: WebGLBuffer;
  private bgTarget: RenderTarget | null = null;
  private trailTarget: RenderTarget | null = null;
  private maxPointSize = 64;
  private width = 0;
  private height = 0;
  /** Device pixels per CSS pixel. */
  private pixelRatio = 1;
  private lost = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.init();

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.bgTarget = null;
      this.trailTarget = null;
      this.init();
      this.allocateTargets();
    });
  }

  /** Builds everything that belongs to the GL context; runs again if it is lost and restored. */
  private init(): void {
    const gl = this.gl;
    // Extensions are enabled per context, so a restored one has to ask again.
    this.hdr = gl.getExtension('EXT_color_buffer_float') !== null;
    this.background = createProgram(gl, FULLSCREEN_VS, BACKGROUND_FS, 'background');
    this.fade = createProgram(gl, FULLSCREEN_VS, FADE_FS, 'fade');
    this.points = createProgram(gl, POINTS_VS, POINTS_FS, 'points');
    this.composite = createProgram(gl, FULLSCREEN_VS, COMPOSITE_FS, 'composite');

    this.emptyVao = gl.createVertexArray()!;
    const pointVao = (buffer: WebGLBuffer): WebGLVertexArrayObject => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, FLOATS_PER_PARTICLE * 4, 0);
      gl.bindVertexArray(null);
      return vao;
    };
    this.particleBuffer = gl.createBuffer()!;
    this.particleVao = pointVao(this.particleBuffer);
    // The effect sprites get their own buffer: a second upload into the engine's
    // in the same frame can stall until the draw still reading it finishes.
    this.extraBuffer = gl.createBuffer()!;
    this.extraVao = pointVao(this.extraBuffer);

    const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | null;
    this.maxPointSize = range?.[1] ?? 64;
  }

  /** Sizes the drawing buffer to `cssWidth x cssHeight` at `dpr` device pixels each. */
  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    this.pixelRatio = w / Math.max(1, cssWidth);
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;
    this.allocateTargets();
  }

  private allocateTargets(): void {
    const gl = this.gl;
    deleteTarget(gl, this.bgTarget);
    deleteTarget(gl, this.trailTarget);
    const bw = Math.max(1, Math.round(this.width * BACKGROUND_SCALE));
    const bh = Math.max(1, Math.round(this.height * BACKGROUND_SCALE));
    this.bgTarget = createTarget(gl, bw, bh, false);
    this.trailTarget = createTarget(gl, this.width, this.height, this.hdr);
  }

  render(f: FrameParams): void {
    const gl = this.gl;
    const bg = this.bgTarget;
    const trails = this.trailTarget;
    if (this.lost || !bg || !trails) return;
    const { view } = f;
    const scale = view.scale * this.pixelRatio;
    const originX = view.x * this.pixelRatio;
    const originY = view.y * this.pixelRatio;
    const turned = view.turned ? 1 : 0;
    const framed = view.x > 0.5 || view.y > 0.5 ? 1 : 0;

    // 1. Background aurora (half resolution, no blending).
    gl.bindVertexArray(this.emptyVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, bg.framebuffer);
    gl.viewport(0, 0, bg.width, bg.height);
    gl.disable(gl.BLEND);
    gl.useProgram(this.background.program);
    gl.uniform2f(this.background.uniform('uRes'), bg.width, bg.height);
    gl.uniform1f(this.background.uniform('uTime'), f.time);
    gl.uniform1f(this.background.uniform('uEnergy'), f.energy);
    gl.uniform1f(this.background.uniform('uDanger'), f.danger);
    gl.uniform1f(this.background.uniform('uPulse'), f.pulse);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. Fade last frame's trails.
    gl.bindFramebuffer(gl.FRAMEBUFFER, trails.framebuffer);
    gl.viewport(0, 0, trails.width, trails.height);
    gl.enable(gl.BLEND);
    gl.useProgram(this.fade.program);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ZERO, gl.SRC_COLOR); // dst *= persistence
    const p = f.persistence;
    gl.uniform4f(this.fade.uniform('uColor'), p, p, p, p);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!this.hdr) {
      // 8-bit targets cannot decay below 1/255 by multiplication alone; a tiny
      // subtraction clears the residue that would otherwise ghost forever.
      gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT);
      gl.blendFunc(gl.ONE, gl.ONE);
      const s = 1.5 / 255;
      gl.uniform4f(this.fade.uniform('uColor'), s, s, s, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.blendEquation(gl.FUNC_ADD);
    }

    // 3. Particles, additive. The data is a view straight into wasm memory.
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(this.points.program);
    gl.uniform2f(this.points.uniform('uRes'), this.width, this.height);
    gl.uniform2f(this.points.uniform('uOrigin'), originX, originY);
    gl.uniform1f(this.points.uniform('uTurned'), turned);
    gl.uniform1f(this.points.uniform('uScale'), scale);
    gl.uniform1f(this.points.uniform('uMaxPoint'), this.maxPointSize);
    gl.uniform1f(this.points.uniform('uTime'), f.time);
    gl.uniform1f(this.points.uniform('uPrey'), f.prey ? 1 : 0);
    gl.bindVertexArray(this.particleVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, f.particles.subarray(0, f.particleCount * FLOATS_PER_PARTICLE), gl.STREAM_DRAW);
    gl.drawArrays(gl.POINTS, 0, f.particleCount);
    // Clamped to the array, since drawing past the uploaded data is a GL error
    // that would drop the whole draw.
    const extraCount = Math.min(f.extraCount, Math.floor(f.extra.length / FLOATS_PER_PARTICLE));
    if (extraCount > 0) {
      gl.bindVertexArray(this.extraVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.extraBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, f.extra.subarray(0, extraCount * FLOATS_PER_PARTICLE), gl.STREAM_DRAW);
      gl.drawArrays(gl.POINTS, 0, extraCount);
    }

    // 4. Composite to the screen.
    gl.bindVertexArray(this.emptyVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    const c = this.composite;
    gl.useProgram(c.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, bg.texture);
    gl.uniform1i(c.uniform('uBackground'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, trails.texture);
    gl.uniform1i(c.uniform('uTrails'), 1);
    gl.uniform2f(c.uniform('uRes'), this.width, this.height);
    gl.uniform2f(c.uniform('uOrigin'), originX, originY);
    gl.uniform2f(c.uniform('uArena'), view.arena.width, view.arena.height);
    gl.uniform1f(c.uniform('uScale'), scale);
    gl.uniform1f(c.uniform('uTurned'), turned);
    gl.uniform1f(c.uniform('uFramed'), framed);
    gl.uniform1f(c.uniform('uTime'), f.time);
    gl.uniform2f(c.uniform('uShake'), f.shakeX, f.shakeY);
    gl.uniform1f(c.uniform('uFlash'), f.flash);
    gl.uniform1f(c.uniform('uAberration'), f.aberration);
    gl.uniform4fv(c.uniform('uRings'), f.rings);
    gl.uniform4f(c.uniform('uPlayer'), f.player.x, f.player.y, f.player.radius, f.player.visibility);
    gl.uniform1f(c.uniform('uBlink'), f.player.blink);
    gl.uniform1f(c.uniform('uReady'), f.player.ready ? 1 : 0);
    gl.uniform1f(c.uniform('uLowHealth'), f.lowHealth);
    gl.uniform1f(c.uniform('uNova'), f.nova);
    gl.uniform3f(c.uniform('uBurst'), f.burst.x, f.burst.y, f.burst.t);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
