/** Spoken replies: the agent's summary and questions, read by the browser's speech synthesis. */

export interface SpeechOutput {
  speak(text: string): void
  cancel(): void
}

const DYNAMICS: Record<string, string> = {
  ppp: 'pianississimo',
  pp: 'pianissimo',
  p: 'piano',
  mp: 'mezzo piano',
  mf: 'mezzo forte',
  f: 'forte',
  ff: 'fortissimo',
  fff: 'fortississimo',
  sfz: 'sforzando',
  fp: 'forte piano',
}

/**
 * Turns a summary written for the screen into text to read aloud: no markdown, dynamics and note
 * names spelled out (« *p* » → « piano », « mib4 » → « mi bémol 4 », « m. 3 » → « mesure 3 »).
 */
export function speechText(markdown: string): string {
  let text = markdown
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*(ppp|pp|p|mp|mf|fff|ff|f|sfz|fp)\*/g, (_, mark: string) => DYNAMICS[mark])
    .replace(/[*_]/g, '')
  // Headings, quotes and list items: lines become sentences (a « # » elsewhere is a sharp).
  text = text
    .split('\n')
    .map((line) => line.replace(/^\s*(#+|>|[-•])\s+/, '').trim())
    .filter(Boolean)
    .map((line) => (/[.!?:;]$/.test(line) ? line : `${line}.`))
    .join(' ')
  return (
    text
      // « mib4 », « fa#5 », « si♭ », « sol3 » (only with an accidental or an octave: « la » and « si » stay words).
      .replace(
        /\b(do|ré|re|mi|fa|sol|la|si)(b|#|♭|♯)?(\d)?(?![\p{L}\d])/giu,
        (match, name: string, accidental?: string, octave?: string) => {
          if (!accidental && !octave) return match
          const sign = accidental ? (accidental === '#' || accidental === '♯' ? ' dièse' : ' bémol') : ''
          return `${name}${sign}${octave ? ` ${octave}` : ''}`
        },
      )
      .replace(/\bm\.\s?(\d)/g, 'mesure $1')
      .replace(/\s*[–—]\s*/g, ', ')
      .replace(/\s*→\s*/g, ', puis ')
      // « piano (piano) » once the dynamic is spelled out.
      .replace(/([\p{L}]+(?: [\p{L}]+)?) \((\1)\)/giu, '$1')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

interface Synthesis {
  speak(utterance: unknown): void
  cancel(): void
  getVoices(): { lang: string }[]
}
type UtteranceConstructor = new (text: string) => { lang: string; voice: unknown }

/** The browser's speech synthesis in French, or undefined where there is none. `scope` is for tests. */
export function webSpeechOutput(lang = 'fr-FR', scope: object = globalThis): SpeechOutput | undefined {
  const api = scope as { speechSynthesis?: Synthesis; SpeechSynthesisUtterance?: UtteranceConstructor }
  const synthesis = api.speechSynthesis
  const Utterance = api.SpeechSynthesisUtterance
  if (!synthesis || !Utterance) return undefined
  const language = lang.slice(0, 2).toLowerCase()
  return {
    speak(text) {
      const spoken = speechText(text)
      if (!spoken) return
      synthesis.cancel()
      const utterance = new Utterance(spoken)
      utterance.lang = lang
      const voice = synthesis.getVoices().find((candidate) => candidate.lang.toLowerCase().startsWith(language))
      if (voice) utterance.voice = voice
      synthesis.speak(utterance)
    },
    cancel() {
      synthesis.cancel()
    },
  }
}
