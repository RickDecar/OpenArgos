import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './app/App';
import { hydrateStoresFromUrl } from './features/permalink/usePermalinkSync';
import { registerServiceWorker } from './pwa/registerSw';

hydrateStoresFromUrl(window.location.search);
registerServiceWorker();

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
