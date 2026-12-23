import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [react(), VitePWA({
    registerType: 'autoUpdate',
    includeAssets: ['icon.svg'],
    manifest: {
      name: 'Krikbuzz Live',
      short_name: 'Krikbuzz',
      description: 'Every ball, every moment — live cricket with your fan community.',
      theme_color: '#071b18',
      background_color: '#f4f6f3',
      display: 'standalone',
      start_url: '/',
      icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
    },
    workbox: {
      importScripts: ['/push-sw.js'],
      navigateFallback: '/index.html',
      runtimeCaching: [{
        urlPattern: /\/api\/matches(?:\/demo(?:\/balls.*)?)?$/,
        handler: 'NetworkFirst',
        options: { cacheName: 'krikbuzz-scorecard-v1', networkTimeoutSeconds: 2, expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 } },
      }],
    },
  })],
  server: { proxy: { '/api': 'http://localhost:3001', '/ws': { target: 'ws://localhost:3001', ws: true } } },
});
