import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import pc from 'picocolors';

import { env } from './env.ts';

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
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
};

interface ManifestData {
  js?: Record<string, string | { hash?: string; imports?: string[] }>;
  hashed?: Record<string, string | { hash?: string }>;
}

let manifestMtime = 0;
let manifestData: ManifestData | null = null;

async function getManifest(): Promise<ManifestData | null> {
  const manifestPath = join(env.jsOutDir, 'manifest.json');
  try {
    const info = await stat(manifestPath);
    if (info.mtimeMs !== manifestMtime) {
      manifestData = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifestMtime = info.mtimeMs;
    }
  } catch {
    manifestData = null;
    manifestMtime = 0;
  }
  return manifestData;
}

function hashedAssetUrl(manifest: ManifestData, path: string): string {
  const entry = manifest.hashed?.[path];
  const hash = typeof entry === 'string' ? entry : entry?.hash;
  if (!hash) return `/assets/${path}`;
  const name = path.slice(path.lastIndexOf('/') + 1);
  const extPos = name.lastIndexOf('.');
  return `/assets/hashed/${extPos === -1 ? `${name}.${hash}` : `${name.slice(0, extPos)}.${hash}${name.slice(extPos)}`}`;
}

function jsEntry(manifest: ManifestData, key: string): { url: string; imports: string[] } {
  const entry = manifest.js?.[key];
  if (!entry) return { url: `/assets/js/${key}.js`, imports: [] };
  const hash = typeof entry === 'string' ? entry : entry.hash;
  const imports = typeof entry === 'object' && Array.isArray(entry.imports) ? entry.imports : [];
  return { url: `/assets/js/${hash ? `${key}.${hash}` : key}.js`, imports };
}

async function renderPage(htmlFile: string, cssAsset: string, entryKey: string): Promise<string | null> {
  const indexPath = join(env.htmlOutDir, htmlFile);
  const [template, manifest] = await Promise.all([readFile(indexPath, 'utf8'), getManifest()]);
  if (!manifest) return null;
  const styleUrl = hashedAssetUrl(manifest, cssAsset);
  const manifestJs = jsEntry(manifest, 'manifest').url;
  const mainJs = jsEntry(manifest, entryKey);
  const headTags = [
    `<link rel="stylesheet" href="${styleUrl}">`,
    `<script src="${manifestJs}"></script>`,
    ...mainJs.imports.map(imp => `<link rel="modulepreload" href="/assets/js/${imp}">`),
    `<script type="module" src="${mainJs.url}"></script>`,
  ].join('\n  ');
  return template.replace('<!-- FOOTPAD_ASSETS -->', headTags);
}

const ROUTES: Record<string, { html: string; css: string; entry: string }> = {
  '/': { html: 'index.html', css: 'css/index.css', entry: 'client.main' },
  '/index.html': { html: 'index.html', css: 'css/index.css', entry: 'client.main' },
  '/editor': { html: 'editor.html', css: 'css/editor.css', entry: 'editor.main' },
  '/editor.html': { html: 'editor.html', css: 'css/editor.css', entry: 'editor.main' },
};

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end('Method Not Allowed');
    return;
  }

  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end('Bad Request');
    return;
  }

  const route = ROUTES[pathname];
  if (route) {
    try {
      const html = await renderPage(route.html, route.css, route.entry);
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

  if (!pathname.startsWith('/assets/')) {
    res.writeHead(404).end('Not Found');
    return;
  }

  const rel = pathname.slice('/assets/'.length);
  const filePath = resolve(env.outDir, rel);
  if (!filePath.startsWith(env.outDir + sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      res.writeHead(404).end('Not Found');
      return;
    }
    const immutable =
      rel.startsWith('hashed/') || (rel.startsWith('js/') && rel !== 'js/manifest.json');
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
}

export function startDevServer(): void {
  if (!env.dev) return;
  const port = typeof env.dev === 'string' ? Number(env.dev) : Number(process.env.PORT) || 8000;
  createServer((req, res) => {
    handleRequest(req, res);
  }).listen(port, () => {
    env.log(`Listening on ${pc.cyan(`http://localhost:${port}`)}`, 'web');
  });
}
