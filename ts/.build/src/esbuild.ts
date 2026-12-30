import es from 'esbuild';
import fs from 'node:fs';
import pc from 'picocolors';

import { env, errorMark, warnMark } from './env.ts';
import { type Manifest, updateManifest } from './manifest.ts';
import { restartDevServer } from './server.ts';
import { makeTask, stopTask } from './task.ts';

let esbuildCtx: es.BuildContext | undefined;
let devCtx: es.BuildContext | undefined;

export async function esbuild(): Promise<[string, string | undefined] | undefined> {
  if (!env.begin('esbuild')) return undefined;

  const options: es.BuildOptions = {
    bundle: true,
    metafile: true,
    treeShaking: true,
    splitting: true,
    format: 'esm',
    target: 'es2022',
    supported: { bigint: true },
    logLevel: 'silent',
    sourcemap: !env.prod,
    minify: env.prod,
    outdir: env.jsOutDir,
    entryNames: '[name].[hash]',
    chunkNames: 'lib.[hash]',
    conditions: ['source'],
    plugins,
  };

  await fs.promises.mkdir(env.jsOutDir, { recursive: true }).catch(() => {});
  return Promise.all([
    makeTask({
      key: 'bundle',
      ctx: 'esbuild',
      debounce: 300,
      noEnvStatus: true,
      globListOnly: true,
      includes: env.building.flatMap(pkg => pkg.bundle.map(path => ({ cwd: pkg.root, path }))),
      execute: async entryPoints => {
        await esbuildCtx?.dispose();
        entryPoints.sort();
        esbuildCtx = await es.context({ ...options, entryPoints });
        if (env.watch) await esbuildCtx.watch();
        else {
          await esbuildCtx.rebuild();
          await esbuildCtx.dispose();
          esbuildCtx = undefined;
        }
      },
    }),
    devTask(),
  ]);
}

export async function stopEsbuild(): Promise<void> {
  stopTask(['bundle', 'dev']);
  await Promise.all([esbuildCtx?.dispose(), devCtx?.dispose()]);
  esbuildCtx = undefined;
  devCtx = undefined;
}

function devTask(): Promise<string> | undefined {
  const includes = env.building.flatMap(pkg => (pkg.dev ? [{ cwd: pkg.root, path: pkg.dev }] : []));
  if (!includes.length) return undefined;

  return makeTask({
    key: 'dev',
    ctx: 'esbuild',
    debounce: 300,
    noEnvStatus: true,
    globListOnly: true,
    includes,
    execute: async entryPoints => {
      await devCtx?.dispose();
      if (!entryPoints.length) return;
      await fs.promises.mkdir(env.buildTempDir, { recursive: true });
      devCtx = await es.context({
        entryPoints: [entryPoints[0]],
        bundle: true,
        splitting: false,
        platform: 'node',
        format: 'esm',
        target: 'node24',
        logLevel: 'silent',
        outfile: env.devServerOut,
        conditions: ['source'],
        plugins: devPlugins,
      });
      if (env.watch) await devCtx.watch();
      else {
        await devCtx.rebuild();
        await devCtx.dispose();
        devCtx = undefined;
      }
    },
  });
}

function bundleManifest(meta: es.Metafile = { inputs: {}, outputs: {} }) {
  const js: Manifest = {};
  for (const [filename, info] of Object.entries(meta.outputs)) {
    const out = splitPath(filename);
    if (!out || out.name === 'lib') continue;
    const imports: string[] = [];
    for (const imp of info.imports) {
      if (imp.kind === 'import-statement') {
        const path = splitPath(imp.path);
        if (path) imports.push(`${path.name}.${path.hash}.js`);
      }
    }
    js[out.name] = { hash: out.hash, imports };
  }
  updateManifest({ js });
}

function esbuildLog(msgs: es.Message[], error = false): void {
  for (const msg of msgs) {
    const file = msg.location?.file.replace(/^[./]*/, '') ?? '<unknown>';
    const line = msg.location?.line
      ? `:${msg.location.line}`
      : msg.location?.column
      ? `:${msg.location.column}`
      : '';
    const srcText = msg.location?.lineText;
    env.log(`${error ? errorMark : warnMark} - '${pc.cyan(file + line)}' - ${msg.text}`, 'esbuild');
    if (srcText) env.log('  ' + pc.magenta(srcText), 'esbuild');
  }
}

function splitPath(path: string) {
  const match = path.match(/(?:^|\/)www\/js\/(.*)\.([A-Z0-9]+)\.js$/);
  return match ? { name: match[1], hash: match[2] } : undefined;
}

const plugins = [
  {
    name: 'onBundleDone',
    setup(build: es.PluginBuild) {
      build.onEnd(async (result: es.BuildResult) => {
        esbuildLog(result.errors, true);
        esbuildLog(result.warnings);
        env.begin('esbuild');
        env.setStatus('esbuild', result.errors.length > 0 ? -3 : 0);
        if (result.errors.length === 0) bundleManifest(result.metafile);
      });
    },
  },
];

const devPlugins = [
  {
    name: 'onDevDone',
    setup(build: es.PluginBuild) {
      build.onEnd(async (result: es.BuildResult) => {
        esbuildLog(result.errors, true);
        esbuildLog(result.warnings);
        env.setStatus('dev', result.errors.length > 0 ? -3 : 0);
        if (result.errors.length === 0) await restartDevServer();
      });
    },
  },
];
