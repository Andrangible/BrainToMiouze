/// <reference types="vitest/config" />
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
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
