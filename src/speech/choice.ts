/** Answers to an ask_user question given by voice: « la deuxième », « 2 », or words of a choice. */

export type SpokenAnswer = { kind: 'choice'; choice: string } | { kind: 'skip' }

const normalize = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const ORDINALS: [RegExp, number][] = [
  [/^(premier|premiere|1|un|une|1er|1re|1ere)$/, 0],
  [/^(deuxieme|second|seconde|2|deux|2e|2eme)$/, 1],
  [/^(troisieme|3|trois|3e|3eme)$/, 2],
  [/^(quatrieme|4|quatre|4e|4eme)$/, 3],
]
const FILLER = new Set([
  'le',
  'la',
  'l',
  'choix',
  'numero',
  'option',
  'reponse',
  'proposition',
  'c',
  'est',
  'je',
  'prends',
])
const SKIP = /^(ignore|ignorer|aucun|aucune|rien|passe|aucune des deux|non merci|non)$/

/** Words that carry meaning (at least 3 letters, not a filler word). */
const contentWords = (text: string): string[] =>
  normalize(text)
    .split(' ')
    .filter((word) => word.length >= 3 && !FILLER.has(word))

/** The choice meant by a spoken answer, « skip » for « ignorer », or undefined when unclear. */
export function matchChoice(spoken: string, choices: readonly string[]): SpokenAnswer | undefined {
  const heard = normalize(spoken)
  if (!heard) return undefined
  if (SKIP.test(heard)) return { kind: 'skip' }

  // The words of a choice come first: « un accord final » is the choice, not « the first one ».
  const exact = choices.find((choice) => normalize(choice) === heard)
  if (exact) return { kind: 'choice', choice: exact }
  const words = contentWords(spoken)
  if (words.length > 0) {
    const scores = choices.map((choice) => {
      const target = new Set(contentWords(choice))
      return words.filter((word) => target.has(word)).length / words.length
    })
    const best = Math.max(...scores)
    if (best >= 0.6 && scores.filter((score) => score === best).length === 1) {
      return { kind: 'choice', choice: choices[scores.indexOf(best)] }
    }
  }

  // « la deuxième », « choix 2 », « le dernier ».
  const rest = heard.split(' ').filter((word) => !FILLER.has(word))
  if (rest.length === 1) {
    if (/^(dernier|derniere)$/.test(rest[0])) return { kind: 'choice', choice: choices[choices.length - 1] }
    const ordinal = ORDINALS.find(([pattern]) => pattern.test(rest[0]))
    if (ordinal && ordinal[1] < choices.length) return { kind: 'choice', choice: choices[ordinal[1]] }
  }
  return undefined
}
