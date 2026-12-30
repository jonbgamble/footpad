import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import ps from 'node:process';
import { createInterface } from 'node:readline';

import { env } from './env.ts';

let devPs: ChildProcess | undefined;
let restartChain: Promise<void> = Promise.resolve();
let exitHookInstalled = false;

export function restartDevServer(): Promise<void> {
  if (!env.dev) return Promise.resolve();
  restartChain = restartChain.then(async () => {
    await stopDevServer();
    if (!fs.existsSync(env.devServerOut)) return;

    const host = process.env.HOST || '127.0.0.1';
    const port = typeof env.dev === 'string' ? env.dev : process.env.PORT || '8000';
    const args = [env.devServerOut, `--root=${env.outDir}`, `--host=${host}`, `--port=${port}`];
    if (env.remoteLog) {
      const logUrl = typeof env.remoteLog === 'string' ? env.remoteLog : 'http://localhost:8666';
      args.push(`--log-url=${logUrl}`);
    }

    if (!exitHookInstalled) {
      exitHookInstalled = true;
      ps.on('exit', killDevServerSync);
    }

    const child = spawn(process.execPath, args, { cwd: env.rootDir, stdio: 'pipe' });
    devPs = child;

    createInterface({ input: child.stdout }).on('line', line => env.log(line, 'dev'));
    createInterface({ input: child.stderr }).on('line', line => env.log(line, 'dev'));
    child.on('error', err => env.log(`Failed to start dev server: ${err.message}`, 'dev'));
    child.on('exit', (code, signal) => {
      if (devPs === child) {
        devPs = undefined;
        if (code && !signal) env.log(`Dev server exited with code ${code}`, 'dev');
      }
    });
  });
  return restartChain;
}

export async function stopDevServer(): Promise<void> {
  const child = devPs;
  devPs = undefined;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 2000);
    timer.unref();
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

function killDevServerSync(): void {
  if (devPs && devPs.exitCode === null && devPs.signalCode === null) {
    devPs.kill('SIGTERM');
  }
}
