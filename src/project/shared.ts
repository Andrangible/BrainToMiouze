/**
 * A file shared to the installed app from another one (OneDrive, Drive, Files…): the service worker
 * (public/sw.js, Web Share Target) keeps it in a cache and opens the app at ./?shared=1.
 */
export const SHARED_CACHE = 'btm-shared'
const SHARED_KEY = './shared-file'

/** True when the page was opened for a shared file. */
export const openedForSharedFile = (url: string): boolean => new URL(url).searchParams.has('shared')

/** The shared file, removed from the cache; undefined when there is none (or no cache API). */
export async function takeSharedFile(
  base: string,
  storage: CacheStorage | undefined = globalThis.caches,
): Promise<File | undefined> {
  if (!storage) return undefined
  try {
    const cache = await storage.open(SHARED_CACHE)
    const key = new URL(SHARED_KEY, base).href
    const response = await cache.match(key)
    if (!response) return undefined
    await cache.delete(key)
    const name = decodeURIComponent(response.headers.get('X-File-Name') ?? 'fichier partagé')
    const type = response.headers.get('Content-Type') ?? ''
    return new File([await response.blob()], name, { type })
  } catch {
    return undefined
  }
}
