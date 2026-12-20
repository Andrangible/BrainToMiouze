import { describe, expect, it } from 'vitest'
import { mutedSeconds } from './input'
import { holdScreen } from './wakeLock'

describe('holdScreen', () => {
  it('holds the screen on until released, and takes the lock again when the page comes back', async () => {
    const log: string[] = []
    let visibility: (() => void) | undefined
    const scope = {
      navigator: {
        wakeLock: {
          request: async () => {
            log.push('request')
            const listeners: (() => void)[] = []
            return {
              release: async () => {
                log.push('release')
                listeners.forEach((listener) => listener())
              },
              addEventListener: (_: string, listener: () => void) => listeners.push(listener),
            }
          },
        },
      },
      document: {
        visibilityState: 'visible',
        addEventListener: (_: string, listener: () => void) => (visibility = listener),
        removeEventListener: () => (visibility = undefined),
      },
    }
    const release = holdScreen(scope)
    await Promise.resolve()
    visibility?.()
    await Promise.resolve()
    expect(log).toEqual(['request'])
    release()
    await Promise.resolve()
    expect(log).toEqual(['request', 'release'])
    expect(visibility).toBeUndefined()
  })

  it('does nothing without the Screen Wake Lock API', () => {
    expect(() => holdScreen({})()).not.toThrow()
  })
})

describe('mutedSeconds', () => {
  it('counts the runs of zeros of half a second or more, not the short ones', () => {
    const rate = 1000
    const samples = new Float32Array(5000).fill(0.01)
    samples.fill(0, 1000, 1200)
    samples.fill(0, 2000, 4000)
    expect(mutedSeconds(samples, rate)).toBe(2)
  })
})
