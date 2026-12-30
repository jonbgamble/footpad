export interface ManifestJsEntry {
  hash?: string;
  imports?: string[];
}

export interface FootpadManifest {
  info?: { commit?: string; debug?: boolean };
  js?: Record<string, string | ManifestJsEntry>;
  hashed?: Record<string, string | { hash?: string }>;
}

let cachedManifest: FootpadManifest | undefined;
let manifestPromise: Promise<FootpadManifest | undefined> | undefined;

export function initManifest(url?: string): Promise<FootpadManifest | undefined> {
  if (manifestPromise) return manifestPromise;
  const doc = (globalThis as { document?: Document }).document;
  const preloadHref = doc?.querySelector<HTMLLinkElement>('link#footpad-manifest')?.getAttribute('href');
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
  try {
    const res = await fetch(url);
    return res.ok ? ((await res.json()) as FootpadManifest) : undefined;
  } catch {
    return undefined;
  }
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
