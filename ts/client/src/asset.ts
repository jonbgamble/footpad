export interface FootpadManifest {
  js: Record<string, string>;
  hashed: Record<string, string>;
}

declare global {
  interface Window {
    footpad?: {
      info?: { commit?: string; date?: string };
      debug?: boolean;
      manifest?: FootpadManifest;
    };
  }
}

export function assetUrl(path: string): string {
  const clean = path.replace(/^\.?\/?(?:assets\/)?/, '');
  const hash = (globalThis as { footpad?: Window['footpad'] }).footpad?.manifest?.hashed[clean];
  return `/assets/${hash ? asHashed(clean, hash) : clean}`;
}

export function jsUrl(name: string): string {
  const key = name.endsWith('.js') ? name.slice(0, -3) : name;
  const hash = (globalThis as { footpad?: Window['footpad'] }).footpad?.manifest?.js[key];
  return `/assets/js/${hash ? `${key}.${hash}` : key}.js`;
}

function asHashed(path: string, hash: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const extPos = name.lastIndexOf('.');
  return `hashed/${extPos === -1 ? `${name}.${hash}` : `${name.slice(0, extPos)}.${hash}${name.slice(extPos)}`}`;
}
