// Service worker: the app works offline once opened (except the agent when its provider is remote).
// - Pages: network first, the cached page when offline.
// - Build files (precache.json, written by vite.config.ts) and sound samples: cache first.
// API calls (Claude, Gemini, Ollama…) are never cached.
const APP = 'btm-app'
const SOUNDS = 'btm-sounds'
const SOUND_HOSTS = ['gleitz.github.io']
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

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method === 'POST' && new URL(request.url).searchParams.has('share-target')) {
    event.respondWith(receiveSharedFile(request))
    return
  }
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (response.ok) await (await caches.open(APP)).put('./', response.clone())
          return response
        })
        .catch(async () => (await caches.match('./', { ignoreVary: true })) ?? Response.error()),
    )
  } else if (SOUND_HOSTS.includes(url.hostname)) {
    event.respondWith(cacheFirst(SOUNDS, request))
  } else if (url.origin === self.location.origin && url.href.startsWith(self.registration.scope)) {
    event.respondWith(cacheFirst(APP, request))
  }
})
