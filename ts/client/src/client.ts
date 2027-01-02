import { initManifest } from 'lib/asset.ts';
import { mountClient } from './mountClient.ts';

const host = document.getElementById('client-root') ?? document.body;

initManifest()
  .then(() => {
    const app = mountClient(host);
    window.addEventListener('beforeunload', () => app.dispose());
  })
  .catch(err => console.error('Client boot failed:', err));
