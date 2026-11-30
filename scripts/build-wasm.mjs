#!/usr/bin/env node
// Compiles the Rust engine to WebAssembly and copies the module to
// src/generated/, where Vite and the tests pick it up.
//
//   node scripts/build-wasm.mjs           optimised build
//   node scripts/build-wasm.mjs --debug   fast build with debug assertions

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const profile = process.argv.includes('--debug') ? 'debug' : 'release';

const args = ['build', '-p', 'driftlight-engine', '--target', 'wasm32-unknown-unknown'];
if (profile === 'release') args.push('--release');

const result = spawnSync('cargo', args, { cwd: root, stdio: 'inherit' });
if (result.error || result.status !== 0) {
  console.error(
    '\nThe engine did not build. Install Rust from https://rustup.rs, then run:\n' +
      '  rustup target add wasm32-unknown-unknown',
  );
  process.exit(result.status ?? 1);
}

const source = resolve(root, 'target/wasm32-unknown-unknown', profile, 'driftlight_engine.wasm');
const dest = resolve(root, 'src/generated/driftlight_engine.wasm');
mkdirSync(dirname(dest), { recursive: true });
copyFileSync(source, dest);

const kib = (statSync(dest).size / 1024).toFixed(1);
console.log(`engine (${profile}): ${kib} KiB -> ${relative(root, dest)}`);
