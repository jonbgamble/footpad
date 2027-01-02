import type { EncounterDef } from 'lib/encounter.ts';
import type { MapDef } from 'lib/map.ts';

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
      }) => Promise<
        { createWritable(): Promise<{ write(s: string): Promise<void>; close(): Promise<void> }> }
      >;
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

export async function fetchServerMapList(): Promise<string[] | undefined> {
  return fetchDevList('/dev/maps', 'maps');
}

export async function saveMapToServer(map: MapDef): Promise<boolean> {
  return putDevJson(`/dev/maps/${encodeURIComponent(map.id)}`, serializeMapDef(map));
}

export async function fetchServerEncounterList(): Promise<string[] | undefined> {
  return fetchDevList('/dev/encounters', 'encounters');
}

export async function saveEncounterToServer(enc: EncounterDef): Promise<boolean> {
  return putDevJson(`/dev/encounters/${encodeURIComponent(enc.id)}`, enc);
}

async function fetchDevList(url: string, key: string): Promise<string[] | undefined> {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return undefined;
    const body = (await res.json()) as Record<string, unknown>;
    const list = body[key];
    return Array.isArray(list) ? list.filter((m): m is string => typeof m === 'string') : undefined;
  } catch {
    return undefined;
  }
}

async function putDevJson(url: string, data: unknown): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function serializeMapDef(map: MapDef): Record<string, unknown> {
  const terrain = {
    ...map.terrain,
    heights: Array.from(map.terrain.heights, h => Math.round(h * 100) / 100),
  };

  return {
    id: map.id,
    version: map.version,
    bounds: map.bounds,
    terrain,
    props: map.props,
  };
}
