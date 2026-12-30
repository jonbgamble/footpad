// No dependencies allowed. This is used from ts/.build, node, DOM, pretty much anywhere you can imagine.

export const randomToken = (): string => {
  try {
    const g = globalThis as {
      crypto?: { getRandomValues(arr: Uint8Array): Uint8Array };
      btoa?: (s: string) => string;
    };
    const data = g.crypto?.getRandomValues(new Uint8Array(9));
    if (data && g.btoa) return g.btoa(String.fromCharCode(...data)).replace(/[/+]/g, '_');
  } catch {}
  return Math.random().toString(36).slice(2, 12);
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
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((x, i) => isEquivalent(x, b[i]));
  }
  if (typeof a !== 'object' || a === null || b === null) return false;
  const [aKeys, bKeys] = [Object.keys(a), Object.keys(b)];
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(key => bKeys.includes(key) && isEquivalent(a[key], b[key]));
}

// true if a merge of sub into o would result in no change to o (structural containment)
export function isContained(o: any, sub: any): boolean {
  if (o === sub || sub === undefined) return true;
  if (typeof o !== typeof sub) return false;
  if (Array.isArray(o)) {
    return Array.isArray(sub) && o.length === sub.length && o.every((x, i) => isEquivalent(x, sub[i]));
  }
  if (typeof o !== 'object' || o === null || sub === null) return false;
  const [aKeys, subKeys] = [Object.keys(o), Object.keys(sub)];
  if (aKeys.length < subKeys.length) return false;
  return subKeys.every(key => aKeys.includes(key) && isContained(o[key], sub[key]));
}

export function shallowSort(obj: Record<string, any>): Record<string, any> {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
}

export class MinHeap<T extends { f: number }> {
  private readonly items: T[] = [];

  get size(): number {
    return this.items.length;
  }

  push(item: T): void {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.f <= a[i]!.f) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }

  pop(): T | undefined {
    const a = this.items;
    if (a.length === 0) return undefined;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      const n = a.length;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let s = i;
        if (l < n && a[l]!.f < a[s]!.f) s = l;
        if (r < n && a[r]!.f < a[s]!.f) s = r;
        if (s === i) break;
        [a[i], a[s]] = [a[s]!, a[i]!];
        i = s;
      }
    }
    return top;
  }
}
