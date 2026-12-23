/**
 * Estimated cost of requests, from the tokens the provider reports and the public prices. Only Claude's
 * prices are known here: the other providers are free tiers or local models.
 */
import type { TokenUsage } from './provider'

/** Claude prices in dollars per million tokens: input, output, cache read, cache write. */
export const CLAUDE_PRICES: Record<string, [number, number, number, number]> = {
  'claude-opus-5-6': [4, 20, 0.2, 5],
  'claude-sonnet-5-6': [2, 10, 0.1, 2.5],
  'claude-opus-5-5': [4, 20, 0.2, 5],
  'claude-sonnet-5-5': [2, 10, 0.1, 2.5],
  'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125],
}

/** Estimated cost of a usage in dollars, 0 for a model without a known price. */
export function claudeCost(model: string, usage: TokenUsage): number {
  const prices = CLAUDE_PRICES[model]
  if (!prices) return 0
  return (
    (usage.inputTokens * prices[0] +
      usage.outputTokens * prices[1] +
      usage.cacheReadTokens * prices[2] +
      usage.cacheWriteTokens * prices[3]) /
    1e6
  )
}

/** Label of the Claude provider, kept with each command of the history: its cost is worked out from it. */
export const claudeLabel = (model: string) => `Claude · ${model}`

/** Cost of a command of the history in dollars; undefined without tokens or without a known price. */
export function entryCost(entry: { provider: string; usage?: TokenUsage }): number | undefined {
  const model = Object.keys(CLAUDE_PRICES).find((name) => entry.provider === claudeLabel(name))
  return model && entry.usage && totalTokens(entry.usage) > 0 ? claudeCost(model, entry.usage) : undefined
}

/** Every token sent and received, cached ones included. */
export function totalTokens(usage: TokenUsage): number {
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
}

const number = (value: number, digits: number) => value.toLocaleString('fr-FR', { maximumFractionDigits: digits })

/** « 0,04 ¢ », « 4,2 ¢ », « 1,05 $ » (US dollars). */
export function costText(dollars: number): string {
  if (dollars >= 1) return `${number(dollars, 2)} $ US`
  const cents = dollars * 100
  return cents < 0.01 ? 'moins de 0,01 ¢ US' : `${number(cents, cents < 0.1 ? 2 : 1)} ¢ US`
}

/** The tokens behind a cost, for the tooltip. */
export function usageText(usage: TokenUsage): string {
  return (
    `Jetons : ${number(usage.inputTokens, 0)} envoyés, ${number(usage.cacheWriteTokens, 0)} mis en cache, ` +
    `${number(usage.cacheReadTokens, 0)} relus du cache, ${number(usage.outputTokens, 0)} reçus`
  )
}
