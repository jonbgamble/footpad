import type { MapDef } from 'lib/map';

export async function pickJsonFile(): Promise<{ name: string; data: unknown } | undefined> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(undefined);
        return;
      }
      try {
        resolve({ name: file.name, data: JSON.parse(await file.text()) });
      } catch (err) {
        reject(err);
      }
    });
    input.addEventListener('cancel', () => resolve(undefined));
    input.click();
  });
}

export async function saveJsonFile(suggestedName: string, data: unknown): Promise<boolean> {
  const json = JSON.stringify(data, null, 2) + '\n';
  const picker = (
    window as {
      showSaveFilePicker?: (opts: {
        suggestedName: string;
        types: Array<{ description: string; accept: Record<string, string[]> }>;
      }) => Promise<{ createWritable(): Promise<{ write(s: string): Promise<void>; close(): Promise<void> }> }>;
    }
  ).showSaveFilePicker;

  if (picker) {
    try {
      const handle = await picker({
        suggestedName,
        types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(json);
      await writable.close();
      return true;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return false;
    }
  }

  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedName;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}

export function serializeMapDef(map: MapDef): Record<string, unknown> {
  const terrain =
    map.terrain.kind === 'heightfield'
      ? {
          ...map.terrain,
          heights: Array.from(map.terrain.heights, (h) => Math.round(h * 100) / 100),
        }
      : { ...map.terrain };

  const out: Record<string, unknown> = {
    id: map.id,
    version: map.version,
    bounds: map.bounds,
    terrain,
    props: map.props,
    zones: map.zones,
  };
  if (map.waypoints && Object.keys(map.waypoints).length > 0) {
    out.waypoints = map.waypoints;
  }
  return out;
}
