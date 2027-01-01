import { describe, expect, it } from 'vitest'
import { guessDeviceName } from './device'

const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/149.0.0.0 Safari/537.36'
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/149.0.0.0 Mobile Safari/537.36'

describe('guessDeviceName', () => {
  it('gives the model when the browser does, otherwise the system', async () => {
    const model = (model: string) => ({ getHighEntropyValues: async () => ({ model }) })
    expect(await guessDeviceName({ userAgent: ANDROID, userAgentData: model('Pixel 9 Pro') })).toBe('Pixel 9 Pro')
    expect(await guessDeviceName({ userAgent: WINDOWS, userAgentData: model('') })).toBe('Ordinateur Windows')
    expect(await guessDeviceName({ userAgent: ANDROID })).toBe('Téléphone Android')
    expect(await guessDeviceName({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 5 })).toBe(
      'iPad',
    )
    const refuses = { getHighEntropyValues: () => Promise.reject(new Error('no')) }
    expect(await guessDeviceName({ userAgent: WINDOWS, userAgentData: refuses })).toBe('Ordinateur Windows')
  })
})
