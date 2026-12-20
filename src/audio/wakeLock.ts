/**
 * Keeps the screen on while a take is recorded. On a phone, the screen went off after about a minute
 * of playing without touching it, and from then on Chrome gave the microphone only zeros (20 déc.,
 * Pixel 9 Pro: 35 s of a 99 s take lost). The lock is taken again when the page comes back, as the
 * browser drops it when the page is hidden. Nothing happens where the Screen Wake Lock API is missing.
 */

interface Sentinel {
  release(): Promise<void>
  addEventListener?(type: 'release', listener: () => void): void
}

interface Scope {
  navigator?: { wakeLock?: { request(type: 'screen'): Promise<Sentinel> } }
  document?: {
    visibilityState?: string
    addEventListener?: Document['addEventListener']
    removeEventListener?: Document['removeEventListener']
  }
}

/** Holds the screen on until the returned function is called. */
export function holdScreen(scope: object = globalThis): () => void {
  const global = scope as Scope
  const wakeLock = global.navigator?.wakeLock
  if (!wakeLock) return () => {}
  let sentinel: Sentinel | undefined
  let released = false
  const take = () => {
    if (released || sentinel || global.document?.visibilityState === 'hidden') return
    wakeLock.request('screen').then(
      (lock) => {
        if (released) {
          void lock.release().catch(() => {})
          return
        }
        sentinel = lock
        lock.addEventListener?.('release', () => {
          if (sentinel === lock) sentinel = undefined
        })
      },
      () => {},
    )
  }
  const onVisibility = () => take()
  global.document?.addEventListener?.('visibilitychange', onVisibility)
  take()
  return () => {
    released = true
    global.document?.removeEventListener?.('visibilitychange', onVisibility)
    void sentinel?.release().catch(() => {})
    sentinel = undefined
  }
}
