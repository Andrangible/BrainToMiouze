import { describe, expect, it } from 'vitest'
import { failureText, isStaleAppError } from './staleApp'

describe('stale app errors', () => {
  it('recognizes a module of an older version that cannot be loaded', () => {
    const chrome = new TypeError(
      'Failed to fetch dynamically imported module: https://andrangible.github.io/BrainToMiouze/assets/upload-Do1namkp.js',
    )
    expect(isStaleAppError(chrome)).toBe(true)
    expect(isStaleAppError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isStaleAppError(new Error('Jeton refusé par GitHub.'))).toBe(false)
  })

  it('tells the person to reload the page', () => {
    expect(failureText(new TypeError('Failed to fetch dynamically imported module: x.js'))).toMatch(/rechargez-la/)
    expect(failureText(new Error('Jeton refusé par GitHub.'))).toBe('Échec : Jeton refusé par GitHub.')
  })
})
