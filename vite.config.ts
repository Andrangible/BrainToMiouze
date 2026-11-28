/// <reference types="vitest/config" />
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // GitHub Pages serves the app under /BrainToMiouze/ (see .github/workflows/pages.yml); elsewhere, at the root.
  base: process.env.BASE_PATH ?? '/',
  plugins: [svelte()],
  build: {
    // Verovio's WebAssembly module (~8 MB, loaded lazily on first render) is the only large chunk.
    chunkSizeWarningLimit: 9000,
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
})
