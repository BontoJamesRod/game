// Procedural sound: every effect is synthesised with the Web Audio API, so the
// game ships no audio files.

const STORAGE_KEY = 'driftlight:muted';
/** A minor pentatonic scale; sparks climb it as the combo grows. */
const SCALE = [0, 3, 5, 7, 10];

interface ToneOptions {
  type?: OscillatorType;
  gain?: number;
  at?: number;
  attack?: number;
  slideTo?: number;
  destination?: AudioNode;
}

export class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private fx: GainNode | null = null;
  private droneGain: GainNode | null = null;
  private droneFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private isMuted: boolean;
  private volume = 0.8;

  constructor() {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(STORAGE_KEY);
    } catch {
      /* storage blocked: default to sound on */
    }
    this.isMuted = stored === '1';
  }

  get muted(): boolean {
    return this.isMuted;
  }

  /** Must run inside a user gesture the first time (browser autoplay rules). */
  unlock(): void {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.build(this.ctx);
    }
    // Rejects if the page closes first, or if the browser wants another gesture; the next one retries.
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => undefined);
  }

  private build(ctx: AudioContext): void {
    this.master = ctx.createGain();
    this.master.gain.value = this.isMuted ? 0 : this.volume;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.ratio.value = 4;
    this.master.connect(compressor).connect(ctx.destination);

    // Effects bus with a short feedback echo for a sense of space.
    this.fx = ctx.createGain();
    this.fx.gain.value = 0.55;
    const delay = ctx.createDelay(1);
    delay.delayTime.value = 0.19;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.28;
    const wet = ctx.createGain();
    wet.gain.value = 0.22;
    this.fx.connect(this.master);
    this.fx.connect(delay);
    delay.connect(feedback).connect(delay);
    delay.connect(wet).connect(this.master);

    // Low drone whose filter opens as the combo heats up.
    this.droneFilter = ctx.createBiquadFilter();
    this.droneFilter.type = 'lowpass';
    this.droneFilter.frequency.value = 220;
    this.droneFilter.Q.value = 6;
    this.droneGain = ctx.createGain();
    this.droneGain.gain.value = 0;
    this.droneFilter.connect(this.droneGain).connect(this.master);
    for (const [freq, type] of [
      [55, 'sawtooth'],
      [55.35, 'sawtooth'],
      [82.4, 'triangle'],
    ] as const) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = freq;
      osc.connect(this.droneFilter);
      osc.start();
    }

    const len = ctx.sampleRate;
    this.noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }

  toggleMute(): boolean {
    this.isMuted = !this.isMuted;
    try {
      localStorage.setItem(STORAGE_KEY, this.isMuted ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(this.isMuted ? 0 : this.volume, this.ctx.currentTime, 0.05);
    }
    return this.isMuted;
  }

  /** `level` 0..1 drives the drone's volume and brightness. */
  setIntensity(level: number, playing: boolean): void {
    if (!this.ctx || !this.droneGain || !this.droneFilter) return;
    const t = this.ctx.currentTime;
    this.droneGain.gain.setTargetAtTime(playing ? 0.05 + 0.04 * level : 0.03, t, 0.4);
    this.droneFilter.frequency.setTargetAtTime(180 + 1400 * level * level, t, 0.3);
  }

  private tone(freq: number, dur: number, o: ToneOptions = {}): void {
    const ctx = this.ctx;
    if (!ctx || this.isMuted) return;
    const t = ctx.currentTime + (o.at ?? 0);
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (o.slideTo) osc.frequency.exponentialRampToValueAtTime(o.slideTo, t + dur);
    const peak = o.gain ?? 0.2;
    const attack = o.attack ?? 0.005;
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(peak, t + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(env).connect(o.destination ?? this.fx ?? ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  private noise(dur: number, o: { gain?: number; at?: number; freq?: number; to?: number; q?: number; type?: BiquadFilterType } = {}): void {
    const ctx = this.ctx;
    if (!ctx || this.isMuted || !this.noiseBuffer) return;
    const t = ctx.currentTime + (o.at ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = o.type ?? 'bandpass';
    filter.frequency.setValueAtTime(o.freq ?? 1200, t);
    if (o.to) filter.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    filter.Q.value = o.q ?? 1;
    const env = ctx.createGain();
    env.gain.setValueAtTime(o.gain ?? 0.3, t);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(env).connect(this.fx ?? ctx.destination);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.05);
  }

  collect(combo: number): void {
    const step = Math.max(0, combo - 1);
    const semis = SCALE[step % SCALE.length]! + 12 * Math.min(2, Math.floor(step / SCALE.length));
    const freq = 523.25 * 2 ** (semis / 12);
    this.tone(freq, 0.22, { type: 'triangle', gain: 0.13 });
    this.tone(freq * 2, 0.12, { type: 'sine', gain: 0.05, at: 0.01 });
  }

  pulse(): void {
    this.tone(150, 0.45, { type: 'sine', gain: 0.4, slideTo: 38 });
    this.noise(0.4, { gain: 0.22, freq: 300, to: 4000, q: 0.8 });
  }

  shatter(): void {
    const f = 1800 + Math.random() * 900;
    this.tone(f, 0.18, { type: 'square', gain: 0.035 });
    this.tone(f * 1.5, 0.25, { type: 'sine', gain: 0.06, at: 0.01 });
    this.noise(0.12, { gain: 0.14, freq: 5000, q: 2, type: 'highpass' });
  }

  hit(): void {
    this.tone(180, 0.5, { type: 'sawtooth', gain: 0.18, slideTo: 60 });
    this.tone(187, 0.5, { type: 'sawtooth', gain: 0.12, slideTo: 58 });
    this.noise(0.5, { gain: 0.35, freq: 900, to: 120, type: 'lowpass' });
  }

  wave(): void {
    [0, 4, 7, 12].forEach((s, i) => this.tone(261.63 * 2 ** (s / 12), 1.4, { type: 'triangle', gain: 0.07, at: i * 0.08, attack: 0.08 }));
  }

  start(): void {
    [0, 7, 12, 19].forEach((s, i) => this.tone(220 * 2 ** (s / 12), 0.6, { type: 'triangle', gain: 0.09, at: i * 0.07 }));
  }

  gameOver(): void {
    [12, 7, 3, 0].forEach((s, i) => this.tone(220 * 2 ** (s / 12), 0.9, { type: 'triangle', gain: 0.1, at: i * 0.18, attack: 0.02 }));
    this.noise(1.6, { gain: 0.15, freq: 2000, to: 80, type: 'lowpass' });
  }

  /** Master volume 0..1 (default 0.8); applied immediately unless muted. */
  setVolume(v: number): void {
    this.volume = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0.8));
    if (this.ctx && this.master && !this.isMuted) {
      this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
    }
  }

  graze(): void {
    this.noise(0.14, { gain: 0.08, freq: 3000, to: 7000, q: 3 });
    this.tone(2400 + Math.random() * 400, 0.08, { type: 'sine', gain: 0.03 });
  }

  prismSpawn(): void {
    [0, 3, 7, 10].forEach((s, i) => this.tone(1046.5 * 2 ** (s / 12), 0.18, { type: 'sine', gain: 0.04, at: i * 0.05 }));
  }

  nova(): void {
    this.tone(120, 1.0, { type: 'sine', gain: 0.45, slideTo: 30 });
    this.noise(0.9, { gain: 0.25, freq: 200, to: 5000, q: 0.7 });
    [0, 4, 7].forEach((s, i) => this.tone(392 * 2 ** (s / 12), 0.9, { type: 'triangle', gain: 0.07, at: 0.05 + i * 0.04, attack: 0.03, slideTo: 784 * 2 ** (s / 12) }));
  }

  /** The last seconds of a timed run; higher on the final three. */
  tick(secondsLeft: number): void {
    this.tone(secondsLeft <= 3 ? 1318.5 : 880, 0.09, { type: 'square', gain: 0.04 });
  }

  click(): void {
    this.tone(880, 0.06, { type: 'sine', gain: 0.06 });
  }
}
