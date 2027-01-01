export interface ManifestJsEntry {
  hash?: string;
  imports?: string[];
}

export interface FootpadManifest {
  info?: { commit?: string; debug?: boolean };
  js?: Record<string, string | ManifestJsEntry>;
  hashed?: Record<string, string | { hash?: string }>;
}

export interface AssetSource {
  /** Reads JSON from a manifest/asset URL or path (fetch in browser/worker, fs.readFile in Node). */
  readJson(url: string): Promise<unknown>;
  /** Optional initial manifest URL or path (e.g. preload `<link>` href or disk path). */
  manifestUrl?: string;
}

interface MinimalFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

interface HostGlobals {
  fetch?: (url: string) => Promise<MinimalFetchResponse>;
  document?: {
    querySelector?(selector: string): { getAttribute(name: string): string | null } | null;
  };
}

let activeSource: AssetSource | undefined;
let cachedManifest: FootpadManifest | undefined;
let manifestPromise: Promise<FootpadManifest | undefined> | undefined;

function getSource(): AssetSource {
  if (activeSource) return activeSource;
  const globals = globalThis as unknown as HostGlobals;
  return {
    manifestUrl: globals.document?.querySelector?.('link#footpad-manifest')?.getAttribute('href')
      ?? undefined,
    async readJson(url: string): Promise<unknown> {
      if (!globals.fetch) throw new Error('No AssetSource configured and fetch is unavailable');
      const res = await globals.fetch(url);
      if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
      return res.json();
    },
  };
}

/**
 * Loads and caches the asset manifest once per runtime.
 * Pass a custom `AssetSource` in non-browser runtimes (e.g. Node shard reading from disk).
 */
export function initManifest(sourceOrUrl?: AssetSource | string): Promise<FootpadManifest | undefined> {
  if (manifestPromise) return manifestPromise;
  if (typeof sourceOrUrl === 'object') activeSource = sourceOrUrl;
  const source = getSource();
  const primary = (typeof sourceOrUrl === 'string' ? sourceOrUrl : source.manifestUrl)
    ?? '/assets/manifest.json';

  manifestPromise = tryReadManifest(source, primary)
    .then(m =>
      m
        ?? (primary !== '/assets/js/manifest.json'
          ? tryReadManifest(source, '/assets/js/manifest.json')
          : undefined)
    )
    .then(m => {
      cachedManifest = m;
      return m;
    });
  return manifestPromise;
}

async function tryReadManifest(source: AssetSource, url: string): Promise<FootpadManifest | undefined> {
  try {
    return (await source.readJson(url)) as FootpadManifest;
  } catch {
    return undefined;
  }
}

export async function fetchAssetJson(url: string): Promise<unknown> {
  return getSource().readJson(url);
}

export async function refreshManifest(): Promise<Map<string, string>> {
  await initManifest();
  const next = await fetchAssetJson('/assets/manifest.json') as FootpadManifest;
  if (!next?.hashed || typeof next.hashed !== 'object' || Array.isArray(next.hashed)) {
    throw new Error('Invalid asset manifest');
  }
  const previousUrls = new Map<string, string>();
  const paths = new Set([...Object.keys(cachedManifest?.hashed ?? {}), ...Object.keys(next.hashed)]);
  for (const path of paths) {
    const previous = assetUrl(path);
    if (previous !== resolveAsset(path, next)) previousUrls.set(path, previous);
  }
  cachedManifest = next;
  manifestPromise = Promise.resolve(next);
  return previousUrls;
}

export function isDebugBuild(): boolean {
  return Boolean(cachedManifest?.info?.debug);
}

export function assetUrl(path: string): string {
  return resolveAsset(path, cachedManifest);
}

function resolveAsset(path: string, manifest?: FootpadManifest): string {
  const clean = path.replace(/^\.?\/?(?:assets\/)?/, '');
  const entry = manifest?.hashed?.[clean];
  const hash = typeof entry === 'string' ? entry : entry?.hash;
  return `/assets/${hash ? asHashed(clean, hash) : clean}`;
}

export function jsUrl(name: string): string {
  const key = name.endsWith('.js') ? name.slice(0, -3) : name;
  const entry = cachedManifest?.js?.[key];
  const hash = typeof entry === 'string' ? entry : entry?.hash;
  return `/assets/js/${hash ? `${key}.${hash}` : key}.js`;
}

function asHashed(path: string, hash: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const extPos = name.lastIndexOf('.');
  return `hashed/${
    extPos === -1 ? `${name}.${hash}` : `${name.slice(0, extPos)}.${hash}${name.slice(extPos)}`
  }`;
}
