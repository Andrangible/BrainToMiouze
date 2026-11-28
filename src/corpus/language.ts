/**
 * Rough language check for the corpus: the commands are in French, so the agent's summary and
 * questions must be too (CLAUDE.md: the agent answers in the language of the command).
 */

/** Frequent English words that are not French words. */
const ENGLISH = new Set(
  'the and with to of in is are was i ve added wrote now it its this that from at by each for which into so has have you your'.split(
    ' ',
  ),
)
/** Frequent French words that are not English words. */
const FRENCH = new Set(
  'le la les et de des du un une à au aux sur avec pour est sont il elle ce cette qui que dans par pas plus ai j vous mesure mesures'.split(
    ' ',
  ),
)

/** True when the text reads as English rather than French. */
export function looksEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/[a-zà-ÿœæ]+/g) ?? []
  const english = words.filter((word) => ENGLISH.has(word)).length
  const french = words.filter((word) => FRENCH.has(word)).length
  return english >= 3 && english > french
}
