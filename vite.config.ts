import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

function loadPublicFirebaseWebConfig(): Record<string, string> {
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      return {
        apiKey: String(parsed.apiKey || ''),
        authDomain: String(parsed.authDomain || ''),
        projectId: String(parsed.projectId || ''),
        storageBucket: String(parsed.storageBucket || ''),
        messagingSenderId: String(parsed.messagingSenderId || ''),
        appId: String(parsed.appId || ''),
        firestoreDatabaseId: String(parsed.firestoreDatabaseId || ''),
      };
    }
  } catch {
    // ignore missing config when env vars are provided
  }
  return {};
}

export default defineConfig(() => {
  const publicFirebaseWebConfig = loadPublicFirebaseWebConfig();
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: null,
        includeAssets: ['favicon.ico', 'apple-touch-icon.png', 'icon.svg', 'icon-maskable.svg'],
        manifest: {
          id: '/',
          name: 'Caspla Bali NFC & Travel Ops',
          short_name: 'Caspla NFC',
          description: 'Universal NFC Reader, Writer & RFID Wristband Operations PWA for Android, iOS, and Desktop.',
          theme_color: '#C2410C',
          background_color: '#F8FAFC',
          display: 'standalone',
          orientation: 'portrait-primary',
          start_url: '/',
          scope: '/',
          shortcuts: [
            {
              name: 'NFC Reader & Writer',
              short_name: 'NFC Studio',
              description: 'Read, inspect, and encode NFC tags & wristbands',
              url: '/nfc',
              icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
            },
            {
              name: 'Admin Operations',
              short_name: 'Admin Ops',
              description: 'Open Caspla Bali Group Operations & RFID Hub',
              url: '/admin',
              icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
            },
          ],
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,ico,png,svg,woff,woff2}'],
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
          navigateFallback: null,
          runtimeCaching: [
            {
              urlPattern: ({ request }) => request.mode === 'navigate',
              handler: 'NetworkFirst',
              options: {
                cacheName: 'pages-cache',
                networkTimeoutSeconds: 3,
                expiration: {
                  maxEntries: 25,
                  maxAgeSeconds: 60 * 60 * 24 * 7,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      {
        name: 'fix-pwa-dev-hmr-send',
        apply: 'serve',
        transformIndexHtml: {
          order: 'post',
          handler(html) {
            return html.replace(
              /<script id="vite-plugin-pwa:register-dev-sw"[^>]*>[\s\S]*?<\/script>\s*/g,
              ''
            );
          },
        },
      },
    ],
    build: {
      sourcemap: false,
    },
    define: {
      __FIREBASE_WEB_CONFIG__: JSON.stringify(publicFirebaseWebConfig),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify — file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      fs: {
        deny: [
          '.env',
          '.env.*',
          'firebase-applet-config.json',
          'firebase-blueprint.json',
          'firestore.rules',
          'server.ts',
        ],
      },
    },
  };
});
