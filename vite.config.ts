import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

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

export default defineConfig(({ mode }) => {
  const publicFirebaseWebConfig = loadPublicFirebaseWebConfig();
  const env = loadEnv(mode, __dirname, '');
  const dbBackend = (process.env.VITE_DB_BACKEND || env.VITE_DB_BACKEND || 'd1').trim().toLowerCase();
  const useD1Db = dbBackend !== 'firestore';
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: null,
        includeAssets: [
          'favicon.ico',
          'apple-touch-icon.png',
          'icon.svg',
          'icon-maskable.svg',
          'redeem-manifest.webmanifest',
        ],
        manifest: {
          id: '/',
          name: 'Caspla Bali NFC & Travel Ops',
          short_name: 'Caspla Ops',
          description: 'Universal NFC Reader, Redeem Station, POS Cashier & Travel Operations PWA.',
          theme_color: '#0F766E',
          background_color: '#F8FAFC',
          display: 'standalone',
          orientation: 'portrait-primary',
          start_url: '/',
          scope: '/',
          shortcuts: [
            {
              name: 'Redeem & POS Cashier',
              short_name: 'Caspla POS',
              description: 'Open mobile Redeem Station & Cashier POS',
              url: '/redeem',
              icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
            },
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
          globPatterns: ['**/*.{ico,png,svg,woff,woff2,webmanifest}'],
          globIgnores: ['assets/aistudio/**', '**/*.map'],
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
          cleanupOutdatedCaches: true,
          skipWaiting: true,
          clientsClaim: true,
          navigateFallback: null,
          runtimeCaching: [
            {
              urlPattern: ({ request }) => request.mode === 'navigate',
              handler: 'NetworkFirst',
              options: {
                cacheName: 'pages-cache-v2',
                networkTimeoutSeconds: 4,
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24,
                },
                cacheableResponse: {
                  statuses: [200],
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
          enabled: false,
        },
      }),
      {
        name: 'fix-pwa-dev-hmr-send',
        apply: 'serve',
        transformIndexHtml: {
          order: 'post',
          handler(html, ctx) {
            let nextHtml = html.replace(
              /<script id="vite-plugin-pwa:register-dev-sw"[^>]*>[\s\S]*?<\/script>\s*/g,
              ''
            );
            const reqUrl = ctx?.originalUrl || ctx?.path || '';
            if (reqUrl.startsWith('/redeem') || reqUrl.startsWith('/reader')) {
              if (/<link[^>]*rel="manifest"[^>]*>/i.test(nextHtml)) {
                nextHtml = nextHtml.replace(
                  /<link[^>]*rel="manifest"[^>]*>/i,
                  '<link rel="manifest" href="/redeem-manifest.webmanifest" />'
                );
              } else {
                nextHtml = nextHtml.replace(
                  '</head>',
                  '    <link rel="manifest" href="/redeem-manifest.webmanifest" />\n  </head>'
                );
              }
              nextHtml = nextHtml.replace(
                /<meta\s+name="apple-mobile-web-app-title"\s+content="[^"]*"\s*\/?>/i,
                '<meta name="apple-mobile-web-app-title" content="Caspla POS" />'
              );
              nextHtml = nextHtml.replace(
                /<title>.*?<\/title>/i,
                '<title>Caspla Redeem & POS</title>'
              );
            }
            return nextHtml;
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
        ...(useD1Db
          ? {
              'firebase/firestore': path.resolve(__dirname, 'src/lib/firestoreD1Adapter.ts'),
              'firebase/auth': path.resolve(__dirname, 'src/lib/d1AuthAdapter.ts'),
            }
          : {}),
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
