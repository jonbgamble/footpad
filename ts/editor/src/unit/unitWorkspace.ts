import type { Appearances } from './appearances.ts';
import type { PreviewState } from './unitPreview.ts';

interface Workspace extends PreviewState {
  selected?: string;
  draft?: { previous: Appearances; custom: Appearances };
}

export async function openUnitWorkspace() {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('footpad-unit-editor', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('workspace');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const state = await new Promise<Workspace>((resolve, reject) => {
    const request = db.transaction('workspace').objectStore('workspace').get('current');
    request.onsuccess = () => resolve(request.result ?? {});
    request.onerror = () => reject(request.error);
  });
  let timer: number | undefined;
  function flush() {
    clearTimeout(timer);
    db.transaction('workspace', 'readwrite').objectStore('workspace').put(state, 'current');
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
      db.close();
    },
  };
}
