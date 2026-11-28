// Service worker: the app works offline once opened (except the agent when its provider is remote).
// - Pages: network first, the cached page when offline.
// - Build files (precache.json, written by vite.config.ts) and sound samples: cache first.
// API calls (Claude, Gemini, Ollama…) are never cached.
const APP = 'btm-app'
const SOUNDS = 'btm-sounds'
const SOUND_HOSTS = ['gleitz.github.io']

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

self.addEventListener('fetch', (event) => {
  const { request } = event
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
