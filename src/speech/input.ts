/**
 * Voice commands: speech to text behind one small interface, so that the browser's Web Speech API
 * can later be replaced by Whisper running in the browser (private, offline).
 */
export interface SpeechInputHandlers {
  /** What has been heard so far, while the person is speaking. */
  onInterim: (text: string) => void
  /**
   * The whole phrase, once the person stops speaking. Called at most once per start().
   * `alternatives`: other readings of the same phrase by the recognizer (may be empty), sent to the
   * model with the command because note names are often heard as other words ("family d'écart").
   */
  onFinal: (text: string, alternatives: string[], second?: string) => void
  /** The phrase is heard; a second recognizer (Whisper) reads it before the final phrase comes. */
  onChecking?: () => void
  /** Listening stopped: after the phrase, an error, or stop(). */
  onEnd: () => void
  /** A message in French for the person (microphone refused, nothing heard…). */
  onError: (message: string) => void
}

export interface SpeechInput {
  /**
   * Listens to one phrase. Starting again cancels the phrase being heard. `plain`: no second reading
   * (a spoken answer to a question).
   */
  start(handlers: SpeechInputHandlers, options?: { plain?: boolean }): void
  /** Stops listening and keeps what was heard (it comes as the final phrase). */
  stop(): void
}

// The Web Speech API is not in every TypeScript DOM library: the few members used here.
interface RecognitionAlternative {
  transcript: string
}
export interface RecognitionResult {
  readonly isFinal: boolean
  readonly length: number
  readonly [index: number]: RecognitionAlternative
}
interface RecognitionEvent {
  readonly results: { readonly length: number; readonly [index: number]: RecognitionResult }
}
interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  onresult: ((event: RecognitionEvent) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
type RecognitionConstructor = new () => Recognition

const ERRORS: Record<string, string> = {
  'not-allowed': 'Micro refusé : autorisez-le pour ce site dans le navigateur.',
  'service-not-allowed': 'La reconnaissance vocale est bloquée dans ce navigateur.',
  'audio-capture': 'Aucun micro trouvé.',
  'no-speech': 'Je n’ai rien entendu : touchez le micro et parlez.',
  network: 'La reconnaissance vocale demande une connexion au réseau.',
  'language-not-supported': 'Le français n’est pas disponible pour la reconnaissance vocale de ce navigateur.',
}

const clean = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Readings of the phrase asked from the recognizer: the best one and up to 3 others. */
export const MAX_ALTERNATIVES = 4

/**
 * The other readings of a phrase made of several results: alternative k of each result (its best
 * reading when it has fewer), without the best reading itself or duplicates.
 */
export function otherReadings(results: readonly RecognitionResult[], best: string): string[] {
  const most = Math.max(0, ...results.map((result) => result.length))
  const readings: string[] = []
  for (let k = 1; k < most; k++) {
    const reading = clean(results.map((result) => (result[k] ?? result[0])?.transcript ?? '').join(' '))
    if (
      reading &&
      reading.toLowerCase() !== best.toLowerCase() &&
      !readings.some((r) => r.toLowerCase() === reading.toLowerCase())
    )
      readings.push(reading)
  }
  return readings
}

/**
 * The browser's speech recognition (Chrome, Edge, Safari), or undefined where there is none
 * (Firefox): the phone keyboard's dictation is then the fallback. `scope` is for tests.
 */
export function webSpeechInput(lang = 'fr-FR', scope: object = globalThis): SpeechInput | undefined {
  const api = scope as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor }
  const Constructor = api.SpeechRecognition ?? api.webkitSpeechRecognition
  if (!Constructor) return undefined
  let current: Recognition | undefined

  return {
    start(handlers) {
      if (current) {
        current.onend = null
        current.abort()
      }
      const recognition = new Constructor()
      current = recognition
      recognition.lang = lang
      recognition.continuous = false
      recognition.interimResults = true
      recognition.maxAlternatives = MAX_ALTERNATIVES
      let heard = ''
      let others: string[] = []
      let done = false
      const finish = (text: string) => {
        if (done || !text) return
        done = true
        handlers.onFinal(text, others)
      }
      recognition.onresult = (event) => {
        const results = Array.from({ length: event.results.length }, (_, i) => event.results[i])
        heard = clean(results.map((result) => result[0]?.transcript ?? '').join(' '))
        others = otherReadings(results, heard)
        if (results.length > 0 && results.every((result) => result.isFinal)) finish(heard)
        else if (!done) handlers.onInterim(heard)
      }
      recognition.onerror = (event) => {
        if (event.error === 'aborted') return
        done = true
        handlers.onError(ERRORS[event.error] ?? `Erreur de reconnaissance vocale (${event.error}).`)
      }
      recognition.onend = () => {
        // Stopped before the end of the phrase: what was heard so far is the phrase.
        finish(heard)
        if (current === recognition) current = undefined
        handlers.onEnd()
      }
      recognition.start()
    },
    stop() {
      current?.stop()
    },
  }
}
