// Service worker: the app works offline once opened (except the agent when its provider is remote).
// - Pages: network first, the cached page when offline.
// - Build files (precache.json, written by vite.config.ts) and sound samples: cache first.
// - Models (models/, the piano's Onsets & Frames): cache first, kept apart from the build files.
// API calls (Claude, Gemini, Ollama…) are never cached.
const APP = 'btm-app'
const SOUNDS = 'btm-sounds'
const SOUND_HOSTS = ['gleitz.github.io']
/**
 * Transcription models served with the app (models/, tens of MB) and ONNX Runtime's WebAssembly (27 MB,
 * named after its content): kept after their first use, not precached, and not dropped by an update.
 */
const MODELS = 'btm-models'
const isModelFile = (url) => url.pathname.includes('/models/') || /\/ort-wasm[^/]*\.(wasm|mjs)$/.test(url.pathname)
/** A file shared to the app, waiting for the page (see receiveSharedFile). Never part of the app cache. */
const SHARED = 'btm-shared'
const SHARED_KEY = './shared-file'

async function precacheList() {
  const response = await fetch('precache.json', { cache: 'no-store' })
  return response.ok ? await response.json() : []
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP)
      await cache.addAll(['./', ...(await precacheList())])
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Drop the build files of older versions.
      const keep = new Set(['./', ...(await precacheList())].map((path) => new URL(path, self.registration.scope).href))
      const cache = await caches.open(APP)
      for (const request of await cache.keys()) if (!keep.has(request.url)) await cache.delete(request)
      await self.clients.claim()
    })(),
  )
})

async function cacheFirst(cacheName, request) {
  const cache = await caches.open(cacheName)
  // ignoreVary: build files fetched at install carry no Origin header, module scripts do (Vary: Origin).
  const cached = await cache.match(request, { ignoreVary: true })
  if (cached) return cached
  const response = await fetch(request)
  if (response.ok) await cache.put(request, response.clone())
  return response
}

/**
 * Web Share Target (manifest share_target): a file shared from another app (OneDrive, Drive, Files…)
 * is posted here. It is kept in a cache for the page, which opens it at ./?shared=1.
 */
async function receiveSharedFile(request) {
  const scope = self.registration.scope
  try {
    const form = await request.formData()
    const file = form.get('file')
    if (file && typeof file !== 'string') {
      const cache = await caches.open(SHARED)
      await cache.put(
        new URL(SHARED_KEY, scope).href,
        new Response(file, {
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-File-Name': encodeURIComponent(file.name),
          },
        }),
      )
    }
  } catch {
    // Nothing usable was shared: the app opens as usual.
  }
  return Response.redirect(new URL('./?shared=1', scope).href, 303)
}

/** Pages other than the app served with the headers that let WebAssembly use several cores (the app is too). */
const ISOLATED_PAGES = ['whisper-test.html']

/** The app's page: the scope itself or its index.html. Only it is kept for offline use. */
function isAppPage(url) {
  const path = url.href.slice(self.registration.scope.length).split(/[?#]/)[0]
  return path === '' || path === 'index.html'
}

/**
 * Cross-origin isolation (SharedArrayBuffer, so several WebAssembly threads), which GitHub Pages
 * cannot set: "credentialless" still allows the model downloads from other sites.
 */
function isolated(response) {
  // A redirect (opaque, status 0) cannot be rebuilt: it goes through as it is.
  if (response.type === 'opaqueredirect' || response.status === 0) return response
  const headers = new Headers(response.headers)
  headers.set('Cross-Origin-Opener-Policy', 'same-origin')
  headers.set('Cross-Origin-Embedder-Policy', 'credentialless')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method === 'POST' && new URL(request.url).searchParams.has('share-target')) {
    event.respondWith(receiveSharedFile(request))
    return
  }
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (request.mode === 'navigate' && url.href.startsWith(self.registration.scope) && !isAppPage(url)) {
    const page = url.href.slice(self.registration.scope.length).split(/[?#]/)[0]
    if (ISOLATED_PAGES.includes(page)) event.respondWith(fetch(request).then(isolated))
    return
  }
  if (request.mode === 'navigate') {
    // Isolated too, for Whisper en renfort: ONNX Runtime then runs on every core.
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (response.ok) await (await caches.open(APP)).put('./', response.clone())
          return isolated(response)
        })
        .catch(async () => {
          const cached = await caches.match('./', { ignoreVary: true })
          return cached ? isolated(cached) : Response.error()
        }),
    )
  } else if (SOUND_HOSTS.includes(url.hostname)) {
    event.respondWith(cacheFirst(SOUNDS, request))
  } else if (url.origin === self.location.origin && url.href.startsWith(self.registration.scope)) {
    event.respondWith(
      (async () => {
        // The test pages' files (Whisper, ONNX Runtime: tens of MB) stay out of the app's cache.
        const client = event.clientId ? await self.clients.get(event.clientId) : undefined
        if (client && ISOLATED_PAGES.some((page) => new URL(client.url).pathname.endsWith(`/${page}`)))
          return fetch(request)
        // A worker created by an isolated page must be isolated too, or Chrome refuses to run it
        // (Whisper en renfort's worker, and ONNX Runtime's threads).
        const response = await cacheFirst(isModelFile(url) ? MODELS : APP, request)
        return request.destination === 'worker' ? isolated(response) : response
      })(),
    )
  }
})
