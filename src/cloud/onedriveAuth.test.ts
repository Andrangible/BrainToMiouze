import { describe, expect, it } from 'vitest'
import { keepCacheKey, restoreCacheKey, returnsFromSignIn } from './onedriveAuth'

/** document.cookie as the browser does it: writing adds or replaces one cookie, reading lists them. */
function cookieJar(initial: Record<string, string> = {}) {
  const jar = new Map(Object.entries(initial))
  return {
    jar,
    get cookie() {
      return [...jar].map(([key, value]) => `${key}=${value}`).join('; ')
    },
    set cookie(text: string) {
      const [pair] = text.split(';')
      const at = pair.indexOf('=')
      jar.set(pair.slice(0, at), pair.slice(at + 1))
    },
  }
}

function memory(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>()
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) }
}

describe('MSAL cache key', () => {
  const value = encodeURIComponent(JSON.stringify({ id: 'abc', key: 'k-y_' }))

  it('is kept once MSAL has written it, and put back when the session cookie is gone', () => {
    const storage = memory()
    keepCacheKey(cookieJar({ other: '1', 'msal.cache.encryption': value }), storage)
    const reopened = cookieJar({ other: '1' })
    restoreCacheKey(reopened, storage)
    expect(reopened.jar.get('msal.cache.encryption')).toBe(value)
  })

  it('leaves a key the page already has, and does nothing without a kept key', () => {
    const storage = memory()
    const empty = cookieJar()
    restoreCacheKey(empty, storage)
    expect(empty.cookie).toBe('')
    keepCacheKey(cookieJar({ 'msal.cache.encryption': value }), storage)
    const current = cookieJar({ 'msal.cache.encryption': 'newer' })
    restoreCacheKey(current, storage)
    expect(current.jar.get('msal.cache.encryption')).toBe('newer')
  })
})

describe('returnsFromSignIn', () => {
  it('recognizes the way back from Microsoft', () => {
    expect(returnsFromSignIn('https://x.io/app/#code=1&state=2')).toBe(true)
    expect(returnsFromSignIn('https://x.io/app/#error=login_required&state=2')).toBe(true)
    expect(returnsFromSignIn('https://x.io/app/')).toBe(false)
  })
})
