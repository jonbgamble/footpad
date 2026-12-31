export interface ManifestJsEntry {
  hash?: string;
  imports?: string[];
}

export interface FootpadManifest {
  info?: { commit?: string; debug?: boolean };
  js?: Record<string, string | ManifestJsEntry>;
  hashed?: Record<string, string | { hash?: string }>;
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

let cachedManifest: FootpadManifest | undefined;
let manifestPromise: Promise<FootpadManifest | undefined> | undefined;

export function initManifest(url?: string): Promise<FootpadManifest | undefined> {
  if (manifestPromise) return manifestPromise;
  const doc = (globalThis as unknown as HostGlobals).document;
  const preloadHref = doc?.querySelector?.('link#footpad-manifest')?.getAttribute('href');
  const primary = url ?? preloadHref ?? '/assets/manifest.json';

  manifestPromise = fetchManifest(primary)
    .then(m =>
      m ?? (primary !== '/assets/js/manifest.json' ? fetchManifest('/assets/js/manifest.json') : undefined)
    )
    .then(m => {
      cachedManifest = m;
      return m;
    });
  return manifestPromise;
}

async function fetchManifest(url: string): Promise<FootpadManifest | undefined> {
  const fetchFn = (globalThis as unknown as HostGlobals).fetch;
  if (!fetchFn) return undefined;
  try {
    const res = await fetchFn(url);
    return res.ok ? ((await res.json()) as FootpadManifest) : undefined;
  } catch {
    return undefined;
  }
}

export async function fetchAssetJson(url: string): Promise<unknown> {
  const fetchFn = (globalThis as unknown as HostGlobals).fetch;
  if (!fetchFn) throw new Error('fetch is unavailable in this runtime');
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  return res.json();
}

export function isDebugBuild(): boolean {
  return Boolean(cachedManifest?.info?.debug);
}

export function assetUrl(path: string): string {
  const clean = path.replace(/^\.?\/?(?:assets\/)?/, '');
  const entry = cachedManifest?.hashed?.[clean];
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
