import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { chdir } from 'node:process';
import pc from 'picocolors';

import { definedUnique } from './algo.ts';
import { clean } from './clean.ts';
import { env, errorMark } from './env.ts';
import { esbuild, stopEsbuild } from './esbuild.ts';
import { hash } from './hash.ts';
import { stopManifest, updateManifest } from './manifest.ts';
import { parsePackages } from './parse.ts';
import { sync } from './sync.ts';
import { makeTask, stopTask, taskOk } from './task.ts';
import { stopTsc, tsc } from './tsc.ts';

export async function build(pkgs: string[]): Promise<void> {
  env.startTime = Date.now();
  env.mustSucceed.add(taskOk);
  env.onSuccess.add(() => updateManifest());
  try {
    try {
      chdir(env.rootDir);
      if (env.install) {
        env.log(
          execSync(`pnpm install --color=${env.noColor ? 'never' : 'always'}`, {
            encoding: 'utf8',
          }),
          'pnpm',
        );
      }
      if (!pkgs.length) env.log(`Parsing packages in '${pc.cyan(env.tsDir)}'`);

      await Promise.allSettled([parsePackages(), fs.promises.mkdir(env.buildTempDir, { recursive: true })]);

      pkgs
        .filter(x => !env.packages.has(x))
        .forEach(x => env.exit(`${errorMark} - unknown package '${pc.magenta(x)}'`));

      env.building = pkgs.length === 0
        ? [...env.packages.values()]
        : definedUnique(pkgs.flatMap(p => env.deps(p)));

      if (pkgs.length) env.log(`Building ${pc.gray(env.building.map(x => x.name).join(', '))}`);
    } finally {
      monitor(pkgs);
    }
    await Promise.all([sync().then(hash), tsc(), esbuild()]);
  } catch (e) {
    env.log(`${errorMark} ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    if (env.watch) env.log(pc.gray('Watching...'));
    else env.exit();
  }
}

export function stopBuild(): Promise<any> {
  env.mustSucceed.clear();
  env.onSuccess.clear();
  stopTask();
  stopManifest(true);
  return Promise.allSettled([stopTsc(), stopEsbuild()]);
}

function monitor(pkgs: string[]) {
  if (!env.watch) return undefined;
  return makeTask({
    key: 'monitor',
    includes: [
      { cwd: env.rootDir, path: 'package.json' },
      { cwd: env.typesDir, path: '*/package.json' },
      { cwd: env.typesDir, path: '*/*.d.ts' },
      { cwd: env.tsDir, path: '*/package.json' },
      { cwd: env.tsDir, path: '*/tsconfig.json' },
    ],
    debounce: 1000,
    monitorOnly: true,
    execute: async files => {
      const cleanTsc = files.some(name => name.endsWith('tsconfig.json') || name.endsWith('.d.ts'));
      if (files.some(name => name.endsWith('package.json'))) {
        if (!env.install) env.exit('Exiting due to package.json change');
        await stopBuild();
        if (env.clean) await clean();
        else if (cleanTsc) await clean(['ts/*/tsconfig.tsbuildinfo']);
        build(pkgs);
      } else if (cleanTsc) {
        stopManifest();
        await Promise.allSettled([stopTsc(), stopEsbuild()]);
        await clean(['ts/*/tsconfig.tsbuildinfo']);
        tsc();
        esbuild();
      }
    },
  });
}
