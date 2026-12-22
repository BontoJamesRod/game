import './styles.css';
import wasmUrl from './generated/driftlight_engine.wasm?url';
import { Sound } from './audio';
import { Engine } from './engine';
import { Game } from './game';
import { Hud } from './hud';
import { Renderer } from './renderer/renderer';
import { QUALITY_SCALE, type Quality, loadSettings } from './settings';
import { clamp, particleBudget, randomSeed, readNumberParam } from './util';

function viewport() {
  return {
    width: Math.max(1, window.innerWidth),
    height: Math.max(1, window.innerHeight),
    // Cap at 2x: beyond that the extra pixels cost more than they show.
    dpr: Math.min(window.devicePixelRatio || 1, 2),
  };
}

async function boot(): Promise<void> {
  const hud = new Hud();
  try {
    const canvas = document.getElementById('stage') as HTMLCanvasElement;
    const { width, height, dpr } = viewport();
    const params = location.search;
    const settings = loadSettings();
    const override = readNumberParam(params, 'particles');
    const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
    // `?particles=N` pins the budget (for benchmarking); otherwise quality scales it.
    const capacityFor = (quality: Quality) =>
      override !== null
        ? particleBudget(width, height, { override })
        : clamp(Math.round(particleBudget(width, height, { coarsePointer }) * QUALITY_SCALE[quality]), 1_000, 40_000);

    const renderer = new Renderer(canvas);
    const engine = await Engine.load(wasmUrl, {
      seed: randomSeed(),
      width,
      height,
      capacity: capacityFor(settings.quality),
    });
    const game = new Game(engine, renderer, hud, new Sound(), canvas, {
      width,
      height,
      dpr,
      debug: new URLSearchParams(params).has('debug'),
      settings,
      capacityFor,
      newSeed: randomSeed,
    });
    hud.setParticleCount(engine.particleCount);

    let pending = false;
    window.addEventListener('resize', () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        const v = viewport();
        game.resize(v.width, v.height, v.dpr);
      });
    });

    game.run();
    document.body.classList.add('ready');
  } catch (err) {
    console.error(err);
    const message = err instanceof Error ? err.message : String(err);
    hud.fatal(message);
  }
}

void boot();
