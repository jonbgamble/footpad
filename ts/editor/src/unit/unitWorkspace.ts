import { objectStorage } from '../objectStorage.ts';
import type { Appearances } from './appearances.ts';
import type { PreviewState } from './unitPreview.ts';

interface Workspace extends PreviewState {
  selected?: string;
  draft?: { previous: Appearances; custom: Appearances };
}

export async function openUnitWorkspace() {
  const store = await objectStorage<Workspace, string>({
    db: 'footpad-unit-editor',
    store: 'workspace',
  });
  const state = await store.getOpt('current') ?? {};
  let timer: number | undefined;

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    store.put('current', state).catch(() => {});
  }

  window.addEventListener('pagehide', flush);
  return {
    state,
    save() {
      clearTimeout(timer);
      timer = window.setTimeout(flush, 100);
    },
    close() {
      window.removeEventListener('pagehide', flush);
      flush();
    },
  };
}
