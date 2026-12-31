import { initManifest } from 'lib/asset';
import { mountClient } from './mountClient';

const host = document.getElementById('client-root') ?? document.body;

initManifest()
  .then(() => {
    const app = mountClient(host);
    window.addEventListener('beforeunload', () => app.dispose());
  })
  .catch(err => console.error('Client boot failed:', err));
