/// <reference types="vitest/config" />
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    svelte(),
    // Installable PWA. The service worker precaches the whole app, Verovio, the synthesizer and the
    // sound bank, so everything but a remote LLM provider works offline. Disabled in development.
    VitePWA({
      registerType: 'autoUpdate',
      // The icons are in the precache through globPatterns already.
      includeManifestIcons: false,
      manifest: {
        name: 'BrainToMiouze',
        short_name: 'BrainToMiouze',
        description: 'Notation musicale en langage naturel, dans le navigateur',
        lang: 'fr',
        start_url: './',
        scope: './',
        display: 'standalone',
        background_color: '#f4f2ee',
        theme_color: '#2f6fde',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,sf3}'],
        // Verovio's module is about 8 MB.
        maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
        navigateFallback: 'index.html',
      },
    }),
  ],
  build: {
    // Verovio's WebAssembly module (~8 MB, loaded lazily on first render) is the only large chunk.
    chunkSizeWarningLimit: 9000,
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
})
