#!/usr/bin/env node
/**
 * Asset pipeline CLI: wraps headless Blender (`blender-asset.py`)
 * to inspect assets, export normalized glTF 2.0 (.glb) meshes & rig-only
 * animations, extract .webp textures, and generate bone-colored UV templates.
 *
 * Usage (from any directory):
 *   node assets/bin/convert-asset.mjs <input> --inspect
 *   node assets/bin/convert-asset.mjs <input> --mesh [name] [--anim [name]]
 *   node assets/bin/convert-asset.mjs <input> --uv-template [out.svg]
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const script = join(import.meta.dirname, 'blender-asset.py');
const args = process.argv.slice(2);
const result = spawnSync('blender', ['--background', '--python', script, '--', ...args], {
  stdio: 'inherit',
});

if (result.error) {
  console.error(`Failed to invoke blender (expected on PATH, e.g. ~/bin/blender): ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
