/// <reference types="vitest/config" />
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig, type Plugin } from 'vite'

/** Writes precache.json: the files the service worker (public/sw.js) keeps for offline use. */
function precacheList(): Plugin {
  return {
    name: 'btm-precache-list',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = [...Object.keys(bundle), 'manifest.webmanifest', 'favicon.svg', 'icon-192.png', 'icon-512.png']
      this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify(files.sort()) })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  // GitHub Pages serves the app under /BrainToMiouze/ (see .github/workflows/pages.yml); elsewhere, at the root.
  base: process.env.BASE_PATH ?? '/',
  plugins: [svelte(), precacheList()],
  build: {
    // Verovio's WebAssembly module (~8 MB, loaded lazily on first render) is the only large chunk.
    chunkSizeWarningLimit: 9000,
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
})
