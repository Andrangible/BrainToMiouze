import { describe, expect, it } from 'vitest'
import { costText, entryCost, usageText } from './cost'
import { CLAUDE_MODELS } from './providers/claude'
import { CLAUDE_PRICES } from './cost'
import { EMPTY_USAGE } from './provider'

const usage = { inputTokens: 1000, outputTokens: 2000, cacheReadTokens: 10000, cacheWriteTokens: 4000 }

describe('cost of a command', () => {
  it('comes from the model named by the entry and its tokens', () => {
    expect(entryCost({ provider: 'Claude · claude-sonnet-5-6', usage })).toBeCloseTo(0.033)
    expect(entryCost({ provider: 'Claude · claude-haiku-5-5', usage })).toBeCloseTo(0.0017)
  })

  it('is unknown without a price or without tokens', () => {
    expect(entryCost({ provider: 'Gemini · gemini-3.5-flash', usage })).toBeUndefined()
    expect(entryCost({ provider: 'Claude · claude-sonnet-9', usage })).toBeUndefined()
    expect(entryCost({ provider: 'Claude · claude-haiku-5-5', usage: EMPTY_USAGE })).toBeUndefined()
    expect(entryCost({ provider: 'Claude · claude-haiku-5-5' })).toBeUndefined()
  })

  it('reads in cents, then in dollars', () => {
    expect(costText(0.00002)).toBe('moins de 0,01 ¢ US')
    expect(costText(0.0004)).toBe('0,04 ¢ US')
    expect(costText(0.0423)).toBe('4,2 ¢ US')
    expect(costText(1.054)).toBe('1,05 $ US')
    expect(usageText(usage).replace(/\s/g, ' ')).toBe(
      'Jetons : 1 000 envoyés, 4 000 mis en cache, 10 000 relus du cache, 2 000 reçus',
    )
  })

  it('knows the price of every model offered', () => {
    for (const model of CLAUDE_MODELS) expect(CLAUDE_PRICES).toHaveProperty(model)
  })
})
