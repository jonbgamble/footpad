export const randomToken = (): string => {
  try {
    const data = globalThis.crypto.getRandomValues(new Uint8Array(9));
    return btoa(String.fromCharCode(...data)).replace(/[/+]/g, '_');
  } catch {
    return Math.random().toString(36).slice(2, 12);
  }
};

export function definedMap<T, U>(arr: (T | undefined)[], fn: (v: T) => U | undefined): U[] {
  return arr.map(v => (v !== undefined ? fn(v) : undefined)).filter((v): v is U => v !== undefined);
}

export function definedUnique<T>(items: (T | undefined)[]): T[] {
  return [...new Set(items.filter((item): item is T => item !== undefined))];
}

export function isEquivalent(a: any, b: any): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((x, i) => isEquivalent(x, b[i]));
  if (typeof a !== 'object' || a === null || b === null) return false;
  const [aKeys, bKeys] = [Object.keys(a), Object.keys(b)];
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(key => bKeys.includes(key) && isEquivalent(a[key], b[key]));
}

// true if a merge of sub into o would result in no change to o (structural containment)
export function isContained(o: any, sub: any): boolean {
  if (o === sub || sub === undefined) return true;
  if (typeof o !== typeof sub) return false;
  if (Array.isArray(o))
    return Array.isArray(sub) && o.length === sub.length && o.every((x, i) => isEquivalent(x, sub[i]));
  if (typeof o !== 'object' || o === null || sub === null) return false;
  const [aKeys, subKeys] = [Object.keys(o), Object.keys(sub)];
  if (aKeys.length < subKeys.length) return false;
  return subKeys.every(key => aKeys.includes(key) && isContained(o[key], sub[key]));
}

export function shallowSort(obj: Record<string, any>): Record<string, any> {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
}
