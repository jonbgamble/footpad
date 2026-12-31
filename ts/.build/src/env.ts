import fs from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ps from 'node:process';

import { definedUnique, isEquivalent } from './algo.ts';

const sgr = (open: number, close: number) => (s: string) => `\x1b[${open}m${s}\x1b[${close}m`;

export const c = {
  bold: sgr(1, 22),
  dim: sgr(2, 22),
  red: sgr(31, 39),
  green: sgr(32, 39),
  yellow: sgr(33, 39),
  blue: sgr(34, 39),
  magenta: sgr(35, 39),
  cyan: sgr(36, 39),
  gray: sgr(90, 39),
  redBright: sgr(91, 39),
  yellowBright: sgr(93, 39),
};

const colorSupported = Boolean(ps.stdout.isTTY) && !ps.env.NO_COLOR && ps.env.TERM !== 'dumb';

export interface Package {
  root: string; // absolute path to package.json parentdir
  name: string; // dirname of package root
  pkg: any; // package.json object
  bundle: string[]; // esbuild browser entry globs
  dev?: string; // esbuild node dev server entry
  hash: Hash[]; // files to symlink hash
  sync: Sync[]; // pre-bundle filesystem copies from package json
}

export interface Hash {
  path: string; // glob for assets
  catalog?: string; // file to update with hashed filenames
}

export interface Sync {
  src: string; // file glob expression, use <dir>/** to sync entire directories
  dest: string; // directory to copy into
}

export const env = new (class {
  readonly rootDir = resolve(dirname(new URL(import.meta.url).pathname), '../../..');
  readonly tsDir = join(this.rootDir, 'ts');
  readonly outDir = join(this.rootDir, 'www');
  readonly manifestPath = join(this.outDir, 'manifest.json');
  readonly jsOutDir = join(this.outDir, 'js');
  readonly hashOutDir = join(this.outDir, 'hashed');
  readonly mapsDir = join(this.outDir, 'maps');
  readonly buildDir = join(this.tsDir, '.build');
  readonly lockFile = join(this.buildDir, 'instance.lock');
  readonly buildTempDir = join(this.buildDir, 'build');
  readonly devServerOut = join(this.buildTempDir, 'dev.server.mjs');
  readonly logFile = join(this.buildTempDir, 'dev.log');
  readonly typesDir = join(this.tsDir, '@types');
  readonly cssOutDir = join(this.outDir, 'css');
  readonly htmlOutDir = join(this.outDir, 'html');

  watch = false;
  clean = false;
  prod = false;
  dev: string | boolean = false;
  stdin = false;
  install = true;
  logTime = true;
  logCtx = true;
  noColor = false;
  logSep = ` ${c.dim('-')} `;
  remoteLog: string | boolean = false;
  startTime?: number;

  packages: Map<string, Package> = new Map();
  workspaceDeps: Map<string, string[]> = new Map();
  building: Package[] = [];
  mustSucceed = new Set<() => boolean>();
  onSuccess = new Set<() => void>();

  readonly status = {} as Record<Context, number | false | undefined>;

  *tasks<T extends 'sync' | 'hash' | 'bundle'>(
    t: T,
  ): Generator<[Package, Package[T] extends Array<infer U> ? U : never]> {
    for (const pkg of this.building) {
      for (const item of pkg[t] as (Package[T] extends (infer U)[] ? U : never)[]) {
        yield [pkg, item];
      }
    }
  }

  buildOk(): boolean {
    return (
      [...this.mustSucceed].every(isOk => isOk())
      && isEquivalent(this.building, [...this.packages.values()])
      && (['tsc', 'esbuild'] as const).map(b => this.status[b]).every(x => x === 0)
    );
  }

  deps(pkgName: string): Package[] {
    const depList = (dep: string): string[] => [
      ...(this.workspaceDeps.get(dep) ?? []).flatMap(d => depList(d)),
      dep,
    ];
    return definedUnique(depList(pkgName).map(name => this.packages.get(name)));
  }
  initLog(): void {
    fs.mkdirSync(this.buildTempDir, { recursive: true });
    fs.writeFileSync(this.logFile, '');
  }

  log(d: any, ctx = 'build'): void {
    const text: string = !d || typeof d === 'string' || d instanceof Buffer
      ? String(d)
      : Array.isArray(d)
      ? d.join('\n')
      : JSON.stringify(d);

    const prefix = (
      (this.logTime ? `${c.gray(prettyTime())} ` : '') + (ctx && this.logCtx ? colorForCtx(ctx)(ctx) : '')
    ).trim();
    const lines = trimLines(text).map(line => `${prefix}${prefix ? this.logSep : ''}${line}`);
    for (const line of lines) {
      console.log(colorSupported && !this.noColor ? line : stripEscapes(line));
    }
    if (lines.length) {
      fs.appendFile(this.logFile, lines.map(stripEscapes).join('\n') + '\n', () => {});
    }
  }

  exit(d?: any, ctx = 'build'): void {
    if (d) this.log(d, ctx);
    process.exit(1);
  }

  begin(ctx: Context, enable?: boolean): boolean {
    if (enable === false) this.status[ctx] = false;
    else if (enable === true || this.status[ctx] !== false) {
      this.status[ctx] = undefined;
    }
    return this.status[ctx] !== false;
  }

  setStatus(ctx: Context, code: number | undefined): void {
    if (code !== undefined && code !== this.status[ctx]) {
      this.log(
        `${code === 0 ? 'Done' : c.red('Failed')}${this.watch ? this.logSep + c.gray('Watching…') : ''}`,
        ctx,
      );
    }
    this.status[ctx] = code;
    this.checkBuildOk();
    if (!this.watch && code) process.exit(code);
  }

  checkBuildOk(): void {
    if (!this.buildOk()) return;
    if (this.startTime) {
      const doneMsg = `Done in ${c.green(String(((Date.now() - this.startTime) / 1000).toFixed(3)) + 's')}`;
      this.log(doneMsg + (this.stdin ? `. Press ${c.gray('<space>')} to trigger clean rebuild` : ''));
    }
    this.onSuccess.forEach(yay => yay());
    this.startTime = undefined;
  }

  instanceLock(strategy: 'check' | 'kill' | 'acquire' = 'check'): boolean {
    try {
      const fd = fs.openSync(env.lockFile, 'wx');
      fs.writeFileSync(fd, String(ps.pid), { flag: 'w' });
      fs.closeSync(fd);
      ps.on('exit', () => {
        try {
          if (ps.pid === Number(fs.readFileSync(env.lockFile))) fs.unlinkSync(env.lockFile);
        } catch {}
      });
    } catch {
      const pid = parseInt(fs.readFileSync(env.lockFile, 'utf8'), 10);
      if (!isNaN(pid) && pid > 0 && ps.platform !== 'win32') {
        try {
          ps.kill(pid, strategy === 'kill' ? 'SIGINT' : 0);
          if (strategy === 'check') return false;
        } catch {}
        fs.unlinkSync(env.lockFile); // it's a craplet
        if (strategy !== 'acquire') return this.instanceLock('acquire');
      }
    }
    return true;
  }
})();

export const trimLines = (s: string): string[] => s.split(/[\n\r\f]+/).filter(x => x.trim());

export type Context = 'tsc' | 'esbuild' | 'sync' | 'hash' | 'web' | 'dev';

const contextColors: Record<string, (text: string) => string> = {
  build: c.green,
  tsc: c.yellow,
  esbuild: x => c.bold(c.blue(x)),
  sync: c.cyan,
  hash: c.blue,
  web: x => c.bold(c.magenta(x)),
  dev: c.magenta,
  pnpm: x => c.bold(c.gray(x)),
};

function colorForCtx(ctx: string): (text: string) => string {
  return contextColors[ctx] ?? (x => x);
}

export const errorMark: string = c.red('✘ ') + c.redBright('[ERROR]');
export const warnMark: string = c.yellow('⚠ ') + c.yellowBright('[WARNING]');

const timeFormatter = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function stripEscapes(text: string) {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function prettyTime() {
  return timeFormatter.format(new Date());
}
