import cps from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import pc from 'picocolors';

import { shallowSort, isContained } from './algo.ts';
import { env } from './env.ts';
import { getHash } from './parse.ts';

const manifest = {
  js: {} as Manifest,
  hashed: {} as Manifest,
  dirty: false,
};
let writeTimer: NodeJS.Timeout;

type SplitAsset = { hash?: string; path?: string; imports?: string[]; inline?: string };

export type Manifest = Record<string, SplitAsset>;
export type ManifestUpdate = Partial<Omit<typeof manifest, 'dirty'>>;

export function stopManifest(clear = false): void {
  clearTimeout(writeTimer);
  if (clear) {
    manifest.js = {};
    manifest.hashed = {};
    manifest.dirty = false;
  }
}

export function updateManifest(update: ManifestUpdate = {}): void {
  for (const [key, partial] of Object.entries(update) as [keyof ManifestUpdate, Manifest][]) {
    const full = manifest[key];
    if (isContained(full, partial)) continue;
    for (const [name, entry] of Object.entries(partial)) {
      full[name] = shallowSort({ ...full[name], ...entry });
    }
    manifest[key] = shallowSort(full);
    manifest.dirty = true;
  }
  if (manifest.dirty) {
    clearTimeout(writeTimer);
    writeTimer = setTimeout(writeManifest, env.watch && !env.startTime ? 750 : 0);
  }
}

async function writeManifest() {
  if (!env.buildOk()) return;

  let commit = 'dev';
  try {
    commit = cps.execSync('git rev-parse -q HEAD', { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {}

  const payload = JSON.stringify(
    {
      info: { commit, debug: !env.prod },
      js: compactManifest(manifest.js),
      hashed: compactManifest(manifest.hashed),
    },
    null,
    env.prod ? undefined : 2,
  );
  const hash = getHash(payload);
  const hashedFile = `manifest.${hash}.json`;
  const tmpLink = `${env.manifestPath}.tmp`;

  await fs.promises.mkdir(env.hashOutDir, { recursive: true });
  await fs.promises.writeFile(join(env.hashOutDir, hashedFile), payload);
  await fs.promises.rm(tmpLink, { force: true });
  await fs.promises.symlink(join('hashed', hashedFile), tmpLink);
  await fs.promises.rename(tmpLink, env.manifestPath);

  manifest.dirty = false;
  env.log(
    `'${pc.cyan('www/manifest.json')}' -> '${pc.cyan(`www/hashed/${hashedFile}`)}'`,
    'manifest',
  );
}

function compactManifest(manifest: Manifest): Record<string, SplitAsset | string> {
  const compacted: Record<string, SplitAsset | string> = {};
  for (const [key, info] of Object.entries(manifest)) {
    const infoKeys = Object.keys(info);
    if (infoKeys.length === 1 && infoKeys[0] === 'hash') compacted[key] = info.hash!;
    else compacted[key] = info;
  }
  return compacted;
}
