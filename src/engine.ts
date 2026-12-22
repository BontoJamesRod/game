import { ABI_VERSION, FLOATS_PER_PARTICLE, S } from './abi';

/** The raw C ABI exported by engine/src/lib.rs. Pointers are byte offsets. */
interface EngineExports {
  readonly memory: WebAssembly.Memory;
  dl_abi_version(): number;
  dl_state_len(): number;
  dl_world_new(seed: number, width: number, height: number, capacity: number): number;
  dl_world_free(world: number): void;
  dl_resize(world: number, width: number, height: number): void;
  dl_set_target(world: number, x: number, y: number, active: number): void;
  dl_request_pulse(world: number): void;
  dl_start(world: number, mode: number): void;
  dl_start_seeded(world: number, seed: number, mutator: number): void;
  dl_attract(world: number): void;
  dl_step(world: number, dt: number): void;
  dl_clear_events(world: number): void;
  dl_render_ptr(world: number): number;
  dl_particle_count(world: number): number;
  dl_state_ptr(world: number): number;
}

export type WasmSource = string | URL | BufferSource;

export interface WorldOptions {
  seed: number;
  width: number;
  height: number;
  capacity: number;
}

/**
 * Typed wrapper around one simulation world living in WebAssembly memory.
 *
 * `particles` and `state` are zero-copy `Float32Array` views straight into
 * linear memory. They are rebuilt lazily if the memory grows, because growing
 * detaches the old `ArrayBuffer`.
 */
export class Engine {
  private count = 0;
  private handle = 0;
  private buffer: ArrayBuffer | null = null;
  private particleView = new Float32Array(0);
  private stateView = new Float32Array(0);

  private constructor(
    private readonly wasm: EngineExports,
    options: WorldOptions,
  ) {
    const abi = wasm.dl_abi_version();
    if (abi !== ABI_VERSION) {
      throw new Error(`Engine ABI v${abi} does not match the UI (v${ABI_VERSION}). Rebuild the engine.`);
    }
    if (wasm.dl_state_len() !== S.LEN) {
      throw new Error('Engine state layout does not match src/abi.ts.');
    }
    this.create(options);
  }

  private create(options: WorldOptions): void {
    this.handle = this.wasm.dl_world_new(options.seed >>> 0, options.width, options.height, options.capacity);
    this.count = this.wasm.dl_particle_count(this.handle);
    this.buffer = null; // the new world's buffers live elsewhere in memory
  }

  /**
   * Replaces the world with a fresh one (e.g. a new particle budget). Any
   * `particles` / `state` view taken before this call is stale.
   */
  rebuild(options: WorldOptions): void {
    this.dispose();
    this.create(options);
  }

  /** May be a little above the requested capacity: the engine has a minimum. */
  get particleCount(): number {
    return this.count;
  }

  static async load(source: WasmSource, options: WorldOptions): Promise<Engine> {
    const instance = await instantiate(source);
    return new Engine(instance.exports as unknown as EngineExports, options);
  }

  private sync(): void {
    const buffer = this.wasm.memory.buffer;
    if (buffer === this.buffer) return;
    this.buffer = buffer;
    const renderPtr = this.wasm.dl_render_ptr(this.handle) >>> 0;
    const statePtr = this.wasm.dl_state_ptr(this.handle) >>> 0;
    this.particleView = new Float32Array(buffer, renderPtr, this.count * FLOATS_PER_PARTICLE);
    this.stateView = new Float32Array(buffer, statePtr, S.LEN);
  }

  /** `[x, y, size, tint]` per particle. Valid until the next engine call. */
  get particles(): Float32Array {
    this.sync();
    return this.particleView;
  }

  /** The state block; index it with `S`. */
  get state(): Float32Array {
    this.sync();
    return this.stateView;
  }

  get memoryBytes(): number {
    return this.wasm.memory.buffer.byteLength;
  }

  step(dt: number): void {
    this.wasm.dl_step(this.handle, dt);
  }

  /** Starts a run of a mode from src/modes.ts; Classic by default. */
  start(mode = 0): void {
    this.wasm.dl_start(this.handle, mode >>> 0);
  }

  /** Ends any run and returns to the title screen. */
  attract(): void {
    this.wasm.dl_attract(this.handle);
  }

  /** A run that plays out the same for everyone with this seed and arena size. */
  startSeeded(seed: number, mutator: number): void {
    this.wasm.dl_start_seeded(this.handle, seed >>> 0, mutator >>> 0);
  }

  resize(width: number, height: number): void {
    this.wasm.dl_resize(this.handle, width, height);
  }

  setTarget(x: number, y: number, active: boolean): void {
    this.wasm.dl_set_target(this.handle, x, y, active ? 1 : 0);
  }

  pulse(): void {
    this.wasm.dl_request_pulse(this.handle);
  }

  clearEvents(): void {
    this.wasm.dl_clear_events(this.handle);
  }

  dispose(): void {
    if (this.handle !== 0) {
      this.wasm.dl_world_free(this.handle);
      this.handle = 0;
    }
  }
}

async function instantiate(source: WasmSource): Promise<WebAssembly.Instance> {
  if (typeof source === 'string' || source instanceof URL) {
    const response = await fetch(source);
    if (!response.ok) throw new Error(`Could not download the engine (HTTP ${response.status}).`);
    const streamable =
      typeof WebAssembly.instantiateStreaming === 'function' &&
      (response.headers.get('content-type') ?? '').includes('application/wasm');
    if (streamable) {
      return (await WebAssembly.instantiateStreaming(response, {})).instance;
    }
    return (await WebAssembly.instantiate(await response.arrayBuffer(), {})).instance;
  }
  return (await WebAssembly.instantiate(source, {})).instance;
}
