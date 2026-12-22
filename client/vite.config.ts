/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { minimal2023Preset } from '@vite-pwa/assets-generator/config';

// Home-screen icons are the Hometown League logo on black, so the padded (maskable and Apple) versions get a black background.
const LOGO_BLACK = '#0E0E0E';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      pwaAssets: {
        preset: {
          ...minimal2023Preset,
          maskable: {
            ...minimal2023Preset.maskable,
            padding: 0.15,
            resizeOptions: { background: LOGO_BLACK, fit: 'contain' },
          },
          apple: {
            ...minimal2023Preset.apple,
            padding: 0.1,
            resizeOptions: { background: LOGO_BLACK, fit: 'contain' },
          },
        },
        image: 'public/app-icon.svg',
        injectThemeColor: true,
      },
      manifest: {
        name: "Oakdale Men's Softball",
        short_name: 'Oakdale MSB',
        description: 'Standings, schedule, and team rosters for the Oakdale Men\'s Softball League.',
        theme_color: '#1d3557',
        background_color: '#0E0E0E',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        scope: '/',
        categories: ['sports'],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webp,woff2}'],
        // Adds the phone-alert handlers (public/push-sw.js) to the generated service worker.
        importScripts: ['push-sw.js'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/device-preview/],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'oakdale-api',
              networkTimeoutSeconds: 5,
              expiration: { maxEntries: 50, maxAgeSeconds: 60 * 60 * 24 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
      devOptions: {
        enabled: true,
        type: 'module',
      },
    }),
  ],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
  },
});
