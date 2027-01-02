import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, readlink, rename, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import ps from 'node:process';

const MAX_DEV_BODY_BYTES = 16 * 1024 * 1024;
const VALID_MAP_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
};

interface RouteSpec {
  html: string;
  css: string[];
  entry: string;
}

const CLIENT_ROUTE: RouteSpec = { html: 'index.html', css: ['css/client.css'], entry: 'client' };
const EDITOR_ROUTE: RouteSpec = {
  html: 'editor.html',
  css: ['css/client.css', 'css/editor.css'],
  entry: 'editor',
};

const ROUTES: Record<string, RouteSpec> = {
  '/': EDITOR_ROUTE,
  '/editor': EDITOR_ROUTE,
  '/encounter': EDITOR_ROUTE,
  '/units': EDITOR_ROUTE,
  '/editor.html': EDITOR_ROUTE,
  '/play': CLIENT_ROUTE,
  '/index.html': CLIENT_ROUTE,
};

interface ManifestData {
  info?: { commit?: string; debug?: boolean };
  js?: Record<string, string | { hash?: string; imports?: string[] }>;
  hashed?: Record<string, string | { hash?: string }>;
}

interface ResolvedManifest {
  data: ManifestData;
  url: string;
}

interface ServerConfig {
  outDir: string;
  manifestPath: string;
  htmlOutDir: string;
  mapsDir: string;
  encountersDir: string;
  host: string;
  port: number;
  logUrl?: string;
}

function parseFlag(argv: string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length);
}

function readConfig(argv: string[]): ServerConfig {
  const outDir = resolve(parseFlag(argv, 'root') ?? 'www');
  const host = parseFlag(argv, 'host') ?? '127.0.0.1';
  const port = Number(parseFlag(argv, 'port') ?? 8000);
  const logUrl = parseFlag(argv, 'log-url');
  return {
    outDir,
    manifestPath: join(outDir, 'manifest.json'),
    htmlOutDir: join(outDir, 'html'),
    mapsDir: join(outDir, 'maps'),
    encountersDir: join(outDir, 'encounters'),
    host,
    port,
    logUrl,
  };
}

function jsLoggerSnippet(url: string): string {
  const safeUrl = JSON.stringify(url);
  return `((u)=>{const o={log:console.log,info:console.info,warn:console.warn,error:console.error,trace:console.trace};for(const s of Object.keys(o))console[s]=(...a)=>r(s,...a);async function r(s,...a){o[s](...a);if(await fetch(u,{method:'POST',body:JSON.stringify({[s]:a})}).then(e=>e.ok).catch(()=>false))return;Object.assign(console,o)}r('log',window.navigator.userAgent)})(${safeUrl});`;
}

function hashedAssetUrl(manifest: ManifestData, path: string): string {
  const entry = manifest.hashed?.[path];
  const hash = typeof entry === 'string' ? entry : entry?.hash;
  if (!hash) return `/assets/${path}`;
  const name = path.slice(path.lastIndexOf('/') + 1);
  const extPos = name.lastIndexOf('.');
  return `/assets/hashed/${
    extPos === -1 ? `${name}.${hash}` : `${name.slice(0, extPos)}.${hash}${name.slice(extPos)}`
  }`;
}

function jsEntry(manifest: ManifestData, key: string): { url: string; imports: string[] } {
  const entry = manifest.js?.[key];
  if (!entry) return { url: `/assets/js/${key}.js`, imports: [] };
  const hash = typeof entry === 'string' ? entry : entry.hash;
  const imports = typeof entry === 'object' && Array.isArray(entry.imports) ? entry.imports : [];
  return { url: `/assets/js/${hash ? `${key}.${hash}` : key}.js`, imports };
}

function sendJson(res: ServerResponse, code: number, body: unknown): void {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(code, {
    'Content-Type': mime['.json'],
    'Content-Length': buf.length,
    'Cache-Control': 'no-cache',
  });
  res.end(buf);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_DEV_BODY_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function createHandler(cfg: ServerConfig) {
  const catalogs = join(cfg.outDir, 'catalogs');
  let savingAppearances = false;

  async function saveAppearances(req: IncomingMessage, res: ServerResponse) {
    if (savingAppearances) return sendJson(res, 409, { error: 'Save in progress' });
    savingAppearances = true;
    try {
      const { previous, appearances } = JSON.parse(await readBody(req));
      const target = join(catalogs, 'appearances.json');
      const current = JSON.parse(await readFile(target, 'utf8'));
      if (JSON.stringify(previous) !== JSON.stringify(current)) {
        return sendJson(res, 409, { error: 'Catalog changed on disk. Refresh assets before saving.' });
      }
      const units = JSON.parse(await readFile(join(catalogs, 'units.json'), 'utf8'));
      const outfits = JSON.parse(await readFile(join(catalogs, 'outfits.json'), 'utf8'));
      if (!appearances || typeof appearances !== 'object' || Array.isArray(appearances)) {
        throw new Error('Expected an appearance catalog');
      }
      for (const [name, value] of Object.entries<any>(appearances)) {
        if (
          !name.trim() || name !== name.trim() || Object.hasOwn(units, name)
          || !Object.hasOwn(units, value.archetype) || !outfits[value.outfit]?.byArchetype?.[value.archetype]
        ) {
          throw new Error(`Invalid appearance: ${name}`);
        }
      }
      await writeFile(`${target}.tmp`, JSON.stringify(appearances, null, 2) + '\n');
      await rename(`${target}.tmp`, target);
      sendJson(res, 200, { ok: true });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid catalog' });
    } finally {
      savingAppearances = false;
    }
  }
  let manifestMtime = 0;
  let cachedManifest: ResolvedManifest | null = null;
  const logScript = cfg.logUrl ? jsLoggerSnippet(cfg.logUrl) : undefined;

  async function getManifest(): Promise<ResolvedManifest | null> {
    try {
      const info = await stat(cfg.manifestPath);
      if (!cachedManifest || info.mtimeMs !== manifestMtime) {
        const [raw, linkTarget] = await Promise.all([
          readFile(cfg.manifestPath, 'utf8'),
          readlink(cfg.manifestPath).catch(() => undefined),
        ]);
        const rel = linkTarget ? linkTarget.replace(/^\.?\//, '') : 'manifest.json';
        cachedManifest = { data: JSON.parse(raw), url: `/assets/${rel}` };
        manifestMtime = info.mtimeMs;
      }
    } catch {
      cachedManifest = null;
      manifestMtime = 0;
    }
    return cachedManifest;
  }

  async function renderPage(route: RouteSpec, forceProd: boolean): Promise<string | null> {
    const resolved = await getManifest();
    if (!resolved) return null;
    const { data: manifest, url: manifestUrl } = resolved;
    const activeRoute = route === EDITOR_ROUTE && (forceProd || manifest.info?.debug === false)
      ? CLIENT_ROUTE
      : route;
    const template = await readFile(join(cfg.htmlOutDir, activeRoute.html), 'utf8');
    const mainJs = jsEntry(manifest, activeRoute.entry);
    const headTags = [
      `<link id="footpad-manifest" rel="preload" as="fetch" crossorigin href="${manifestUrl}">`,
      ...activeRoute.css.map(css => `<link rel="stylesheet" href="${hashedAssetUrl(manifest, css)}">`),
      ...(logScript ? [`<script>${logScript}</script>`] : []),
      ...mainJs.imports.map(imp => `<link rel="modulepreload" href="/assets/js/${imp}">`),
      `<script type="module" src="${mainJs.url}"></script>`,
    ].join('\n  ');
    return template.replace('<!-- FOOTPAD_ASSETS -->', headTags);
  }

  async function handleDevCollection(
    prefix: string,
    dir: string,
    listKey: string,
    exclude: (name: string) => boolean,
    pathname: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    if (pathname === prefix && req.method === 'GET') {
      const entries = await readdir(dir).catch(() => [] as string[]);
      const items = entries
        .filter(f => f.endsWith('.json') && !exclude(f))
        .map(f => f.slice(0, -5))
        .sort();
      sendJson(res, 200, { [listKey]: items });
      return true;
    }

    if (pathname.startsWith(`${prefix}/`) && req.method === 'PUT') {
      const id = pathname.slice(prefix.length + 1);
      if (!VALID_MAP_ID.test(id) || exclude(`${id}.json`)) {
        sendJson(res, 400, { error: `Invalid ${listKey} id` });
        return true;
      }
      try {
        const parsed = JSON.parse(await readBody(req));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          sendJson(res, 400, { error: 'Payload must be a JSON object' });
          return true;
        }
        parsed.id = id;
        await mkdir(dir, { recursive: true });
        const target = join(dir, `${id}.json`);
        const tmp = `${target}.tmp`;
        await writeFile(tmp, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
        await rename(tmp, target);
        console.log(`Saved 'www/${listKey}/${id}.json'`);
        sendJson(res, 200, { ok: true, id });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid JSON' });
      }
      return true;
    }

    return false;
  }

  return async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    let pathname: string;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400).end('Bad Request');
      return;
    }

    if (pathname === '/dev/appearances' && req.method === 'PUT') return saveAppearances(req, res);
    if (pathname === '/dev/maps' || pathname.startsWith('/dev/maps/')) {
      if (
        await handleDevCollection('/dev/maps', cfg.mapsDir, 'maps', f => f === 'props.json', pathname, req,
          res)
      ) {
        return;
      }
    }
    if (pathname === '/dev/encounters' || pathname.startsWith('/dev/encounters/')) {
      if (
        await handleDevCollection('/dev/encounters', cfg.encountersDir, 'encounters', () => false, pathname,
          req, res)
      ) {
        return;
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end('Method Not Allowed');
      return;
    }

    const route = ROUTES[pathname];
    if (route) {
      try {
        const html = await renderPage(route, url.searchParams.has('prod'));
        if (!html) {
          res
            .writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
            .end('Manifest not built yet. Wait for build to finish.');
          return;
        }
        const buf = Buffer.from(html, 'utf8');
        res.writeHead(200, {
          'Content-Type': mime['.html'],
          'Content-Length': buf.length,
          'Cache-Control': 'no-cache',
        });
        res.end(req.method === 'HEAD' ? undefined : buf);
      } catch {
        res.writeHead(500).end('Internal Server Error');
      }
      return;
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }

    if (!pathname.startsWith('/assets/')) {
      res.writeHead(404).end('Not Found');
      return;
    }

    const rel = pathname.slice('/assets/'.length);
    const filePath = resolve(cfg.outDir, rel);
    if (!filePath.startsWith(cfg.outDir + sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }

    try {
      const info = await stat(filePath);
      if (!info.isFile()) {
        res.writeHead(404).end('Not Found');
        return;
      }
      const immutable = rel.startsWith('hashed/') || rel.startsWith('js/');
      res.writeHead(200, {
        'Content-Type': mime[extname(filePath)] ?? 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      createReadStream(filePath).pipe(res);
    } catch (err: any) {
      const notFound = err?.code === 'ENOENT';
      res.writeHead(notFound ? 404 : 500).end(notFound ? 'Not Found' : 'Internal Server Error');
    }
  };
}

const cfg = readConfig(ps.argv.slice(2));
const handler = createHandler(cfg);
const server = createServer((req, res) => {
  handler(req, res);
});

server.listen(cfg.port, cfg.host, () => {
  console.log(`Listening on http://${cfg.host}:${cfg.port}`);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  ps.on(sig, () => {
    server.close(() => ps.exit(0));
    setTimeout(() => ps.exit(0), 1000).unref();
  });
}
