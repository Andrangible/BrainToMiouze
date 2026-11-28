import { describe, expect, it } from 'vitest'
import { looksEnglish } from './language'

describe('summary language check', () => {
  it('recognizes the English summaries written for French commands', () => {
    // Summaries from real runs (docs/corpus-runs/2026-11-28-j3-claude-*).
    expect(
      looksEnglish(
        "I wrote the cello arpeggios over measures 1 and 2: C–E♭–G going up, in eighth-note triplets (one triplet per beat). I placed them in the instrument's middle register, from C3.",
      ),
    ).toBe(true)
    expect(
      looksEnglish(
        'I added an empty Oboe staff just below the Flute, as in orchestral score order. It has measures 1 to 3, with only rests for now.',
      ),
    ).toBe(true)
  })

  it('accepts French summaries, even with note names and dynamics', () => {
    expect(looksEnglish('Un *piano* est ajouté aux violoncelles au début de la mesure 1.')).toBe(false)
    expect(
      looksEnglish(
        "J'ai écrit à la flûte un do7 en ronde à la mesure 3. Attention : le do7 est dans l'extrême aigu, au-delà du registre confortable (C4–A6).",
      ),
    ).toBe(false)
    expect(looksEnglish('Annulé : « Transpose tout une tierce mineure plus haut »')).toBe(false)
    expect(looksEnglish('Fait.')).toBe(false)
  })
})
