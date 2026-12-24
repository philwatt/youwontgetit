import { createApp } from './app.js';

const app = createApp({ root: document.getElementById('app') });
app.start().catch((e) => {
  document.getElementById('app').textContent = `Could not start: ${e.message}`;
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* works without offline cache */ });
}
