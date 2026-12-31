import fs from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { isEquivalent } from './algo.ts';
import { c, env, type Package } from './env.ts';
import { type Manifest, updateManifest } from './manifest.ts';
import { getHash, isClose } from './parse.ts';
import { makeTask } from './task.ts';

export async function hash(): Promise<void> {
  if (!env.begin('hash')) return;
  const hashed: Manifest = {};
  const sharedGlobs: string[] = [];
  const hashRuns: { globs: string[]; catalog?: string; pkg?: Package }[] = [];

  for (const [pkg, { path, catalog }] of env.tasks('hash')) {
    if (catalog) hashRuns.push({ globs: [path], catalog, pkg });
    else sharedGlobs.push(path);
    hashLog(path, '', pkg?.name);
  }
  if (sharedGlobs.length) hashRuns.push({ globs: sharedGlobs });

  await fs.promises.mkdir(env.hashOutDir, { recursive: true }).catch(() => {});
  const symlinkHashes = await symlinkTargetHashes();
  await Promise.all(
    hashRuns.map(({ globs, catalog, pkg }) =>
      makeTask({
        pkg,
        ctx: 'hash',
        debounce: 300,
        root: env.rootDir,
        includes: globs.map(path => ({ cwd: env.rootDir, path })),
        execute: async (files, fullList) => {
          const shouldLog = !isEquivalent(files, fullList);
          await Promise.all(
            files.map(async src => {
              const name = relative(env.outDir, src);
              const hash =
                symlinkHashes[name] && !(await isLinkStale(hashedBasename(name, symlinkHashes[name])))
                  ? symlinkHashes[name]
                  : await hashAndLink(name);
              hashed[name] = { hash };
              if (shouldLog) hashLog(src, hashedBasename(name, hash), pkg?.name);
            }),
          );
          if (catalog && pkg?.root) {
            const replacements: Record<string, string> = {};
            for (const src of fullList.map(f => relative(env.outDir, f))) {
              replacements[src] = `hashed/${hashedBasename(src, hashed[src].hash!)}`;
            }
            const { name, hash } = await replaceAllWithHashUrls(catalog, replacements);
            hashed[name] = { hash };
            if (shouldLog) hashLog(name, hashedBasename(name, hash), pkg.name);
          }
          updateManifest({ hashed });
        },
      })
    ),
  );
}

export async function symlinkTargetHashes(newLinks?: string[]) {
  const targetHashes: Record<string, string> = {};
  if (newLinks?.length === 0) return targetHashes;

  await fs.promises.readdir(env.hashOutDir).then(files =>
    Promise.all(
      files.map(async symlink => {
        const [, hash] = symlink.match(/^.+\.([0-9a-f]{8})(?:\.[^.]*)?$/) ?? [];
        if (!hash || (newLinks && !newLinks.some(l => l.endsWith(symlink)))) return;
        const absSymlink = join(env.hashOutDir, symlink);
        try {
          const [target, stale] = await Promise.all([fs.promises.readlink(absSymlink), isLinkStale(symlink)]);
          if (!stale) targetHashes[relative(env.outDir, resolve(env.hashOutDir, target))] = hash;
        } catch {}
      }),
    )
  );
  return targetHashes;
}

export function hashedBasename(path: string, hash: string) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const extPos = name.lastIndexOf('.');
  return extPos === -1 ? `${name}.${hash}` : `${name.slice(0, extPos)}.${hash}${name.slice(extPos)}`;
}

async function isLinkStale(symlink: string) {
  const absSymlink = join(env.hashOutDir, symlink);
  const [{ mtimeMs: linkMs }, { mtimeMs: targetMs }] = await Promise.all([
    fs.promises.lstat(absSymlink),
    fs.promises.stat(absSymlink),
  ]);
  return !isClose(linkMs, targetMs);
}

async function replaceAllWithHashUrls(name: string, files: Record<string, string>) {
  const result = Object.entries(files).reduce(
    (data, [from, to]) => data.replaceAll(from, to),
    await fs.promises.readFile(name, 'utf8'),
  );
  const hash = getHash(result);
  await fs.promises.writeFile(join(env.hashOutDir, hashedBasename(name, hash)), result);
  return { name: relative(env.outDir, name), hash };
}

async function hashAndLink(name: string) {
  const src = join(env.outDir, name);
  const [content, { mtime }] = await Promise.all([fs.promises.readFile(src), fs.promises.stat(src)]);
  const hash = getHash(content);
  const link = join(env.hashOutDir, hashedBasename(name, hash));
  const target = relative(env.hashOutDir, src);
  try {
    await fs.promises.symlink(target, link);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (await fs.promises.readlink(link) !== target) {
      try {
        await fs.promises.stat(link);
        return hash;
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== 'ENOENT') throw statError;
      }
      await fs.promises.unlink(link);
      await fs.promises.symlink(target, link);
    }
  }
  await fs.promises.lutimes(link, mtime, mtime);
  return hash;
}

const hashLog = (src: string, hashName: string, pkgName?: string): void =>
  env.log(
    `${pkgName ? c.gray(pkgName) + ' ' : ''}'${c.cyan(src)}' -> '${c.cyan(join('www', 'hashed', hashName))}'`,
    'hash',
  );
