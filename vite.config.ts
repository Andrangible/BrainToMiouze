/// <reference types="vitest/config" />
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig, type Plugin, type Rollup } from 'vite'

/**
 * Writes precache.json: the files the service worker (public/sw.js) keeps for offline use. Only what
 * the app (index.html) reaches: not the test pages (Whisper, pen), nor Whisper itself (its module and ONNX
 * Runtime's 27 MB of WebAssembly), which the app loads only when « Whisper en renfort » is on.
 */
function precacheList(): Plugin {
  return {
    name: 'btm-precache-list',
    apply: 'build',
    generateBundle(_, bundle) {
      const reached = new Set<string>()
      const visit = (fileName: string) => {
        const item = bundle[fileName]
        if (!item || reached.has(fileName) || isOnDemand(item)) return
        reached.add(fileName)
        if (item.type !== 'chunk') return
        const meta = (item as { viteMetadata?: { importedAssets: Set<string>; importedCss: Set<string> } }).viteMetadata
        for (const next of [
          ...item.imports,
          ...item.dynamicImports,
          ...(meta?.importedAssets ?? []),
          ...(meta?.importedCss ?? []),
        ])
          visit(next)
      }
      for (const item of Object.values(bundle))
        if (item.type === 'chunk' && item.isEntry && item.facadeModuleId?.endsWith('/index.html')) visit(item.fileName)
      // Assets of the app not tied to a chunk (fonts, wasm emitted by plugins…) stay precached as before.
      for (const [fileName, item] of Object.entries(bundle))
        if (item.type === 'asset' && !fileName.endsWith('.html') && !isTestPageAsset(fileName, bundle))
          reached.add(fileName)
      reached.add('index.html')
      const files = [...reached, 'manifest.webmanifest', 'favicon.svg', 'icon-192.png', 'icon-512.png']
      this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify(files.sort()) })
    },
  }
}

type Bundle = Rollup.OutputBundle

/** Loaded only when a setting asks for it: kept out of the offline files. */
// By chunk name: shared with the test page, the chunk has no single module behind it (facadeModuleId).
// Onsets & Frames (oafClient): its worker, ONNX Runtime and the model are cached on first use instead.
const ON_DEMAND = new Set(['browserWhisper', 'whisperClient', 'oafClient'])
const isOnDemand = (item: Bundle[string]) => item.type === 'chunk' && ON_DEMAND.has(item.name)

/** An asset that only chunks of the Whisper test page or of on-demand modules use. */
function isTestPageAsset(fileName: string, bundle: Bundle): boolean {
  const users = Object.values(bundle).filter(
    (item) =>
      item.type === 'chunk' &&
      (item as { viteMetadata?: { importedAssets: Set<string> } }).viteMetadata?.importedAssets.has(fileName),
  )
  return users.length > 0 && users.every((item) => item.type === 'chunk' && !isAppChunk(item.fileName, bundle))
}

function isAppChunk(fileName: string, bundle: Bundle): boolean {
  const seen = new Set<string>()
  const roots = Object.values(bundle).filter(
    (item) => item.type === 'chunk' && item.isEntry && item.facadeModuleId?.endsWith('/index.html'),
  )
  const stack = roots.map((item) => item.fileName)
  while (stack.length) {
    const next = stack.pop()!
    if (next === fileName) return true
    if (seen.has(next)) continue
    seen.add(next)
    const item = bundle[next]
    if (item?.type === 'chunk')
      stack.push(...[...item.imports, ...item.dynamicImports].filter((child) => !isOnDemand(bundle[child])))
  }
  return false
}

// https://vite.dev/config/
export default defineConfig({
  // GitHub Pages serves the app under /BrainToMiouze/ (see .github/workflows/pages.yml); elsewhere, at the root.
  base: process.env.BASE_PATH ?? '/',
  plugins: [svelte(), precacheList()],
  // Whisper en renfort's worker imports modules (transformers.js, ONNX Runtime): an ES module worker.
  worker: { format: 'es' },
  // Found in the piano model's worker only when it starts: optimized up front, or the dev server would
  // reload the page in the middle of the first transcription.
  optimizeDeps: { include: ['onnxruntime-web/webgpu'] },
  define: {
    // Which version of the app produced the data (debug export), shown in the settings.
    __APP_BUILD__: JSON.stringify({
      // The run number of the Pages workflow (GitHub Actions); none for a local build.
      number: process.env.GITHUB_RUN_NUMBER ? Number(process.env.GITHUB_RUN_NUMBER) : null,
      commit: (process.env.GITHUB_SHA ?? 'local').slice(0, 7),
      builtAt: new Date().toISOString(),
    }),
  },
  build: {
    // Verovio's WebAssembly module (~8 MB, loaded lazily on first render) is the only large chunk.
    chunkSizeWarningLimit: 9000,
    rollupOptions: {
      // The app, and the pages that try Whisper and the pen on the person's devices (not linked from the app).
      input: { main: 'index.html', 'whisper-test': 'whisper-test.html', 'ink-test': 'ink-test.html' },
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
})
