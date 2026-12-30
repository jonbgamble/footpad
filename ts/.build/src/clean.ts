import fg from 'fast-glob';
import { promises as fs } from 'node:fs';
import pc from 'picocolors';

import { env } from './env.ts';

const globOpts: fg.Options = {
  absolute: true,
  onlyFiles: false,
  followSymbolicLinks: false,
  markDirectories: true,
};

const allGlobs = [
  '**/node_modules',
  'ts/.build/build',
  'ts/*/dist',
  'ts/*/tsconfig.tsbuildinfo',
  'www/js',
  'www/npm',
  'www/hashed',
  'www/manifest.json',
];

export async function clean(globs?: string[] | 'force'): Promise<void> {
  if (!env.clean && !globs) return;

  const startedAt = Date.now();
  const patterns = Array.isArray(globs) ? globs : allGlobs;
  for (const glob of patterns) {
    env.log(`Cleaning '${pc.cyan(glob)}'...`);
  }

  const files = new Set(
    (await Promise.all(patterns.map(glob => fg(glob, { cwd: env.rootDir, ...globOpts }))))
      .flat()
      .filter(f => !f.includes('ts/.build') || f.includes('/build')),
  );
  await Promise.all([...files].map(f => (f.endsWith('/') ? fs.rm(f, { recursive: true }) : fs.unlink(f))));
  env.log(`Done ${pc.gray(`(${((Date.now() - startedAt) / 1000).toFixed(3)}s)`)}`);
}
