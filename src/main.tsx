import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { OptionalConvexProvider, ensureRuntimeConvexConfig, getConvexUrl } from './lib/convexClient.ts';
import './index.css';

import { registerSW } from 'virtual:pwa-register';

// PWA Service Worker Registration (Workbox via vite-plugin-pwa)
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  registerSW({
    immediate: true,
    onRegistered(registration) {
      if (registration) {
        console.log('Caspla NFC PWA ServiceWorker active:', registration.scope);
      }
    },
    onRegisterError(error) {
      console.warn('Caspla NFC ServiceWorker registration notice:', error);
    },
  });
}

async function mountApp() {
  if (!getConvexUrl() && import.meta.env.VITE_DB_BACKEND === 'convex') {
    await ensureRuntimeConvexConfig();
  }
  const [{ default: App }, { bindConvexAuthToken }] = await Promise.all([
    import('./App.tsx'),
    import('./lib/firebase.ts'),
  ]);
  bindConvexAuthToken();

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <OptionalConvexProvider>
        <HelmetProvider>
          <App />
        </HelmetProvider>
      </OptionalConvexProvider>
    </StrictMode>
  );
}

void mountApp();
