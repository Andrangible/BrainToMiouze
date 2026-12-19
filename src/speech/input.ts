/**
 * Voice commands: speech to text behind one small interface, so that the browser's Web Speech API
 * can later be replaced by Whisper running in the browser (private, offline).
 */
export interface SpeechInputHandlers {
  /** What has been heard so far, while the person is speaking. */
  onInterim: (text: string) => void
  /**
   * The whole phrase, once the person stops speaking. Called at most once per start(). `later`: a second
   * recognizer's reading of the same sound (Whisper en renfort), on its way.
   * `alternatives`: other readings of the same phrase by the recognizer (may be empty), sent to the
   * model with the command because note names are often heard as other words ("family d'écart").
   */
  onFinal: (text: string, alternatives: string[], later?: Promise<string | undefined>) => void
  /** Listening stopped: after the phrase, an error, or stop(). */
  onEnd: () => void
  /** A message in French for the person (microphone refused, nothing heard…). */
  onError: (message: string) => void
}

export interface SpeechInput {
  /**
   * Listens to one phrase. Starting again cancels the phrase being heard. `plain`: no second reading
   * (a spoken answer to a question). `continuous`: the phrase goes on through silences until stop().
   */
  start(handlers: SpeechInputHandlers, options?: { plain?: boolean; continuous?: boolean }): void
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
 * The results of a recognition without the ones that the next result repeats: in continuous mode,
 * Chrome under Android adds each growing reading of a phrase as a new result (« mesure »,
 * « mesure 14 », « mesure 14 ça »…) instead of replacing it, and joined they repeated every word
 * (19 déc., Pixel 9 Pro). On a computer, the results of a phrase follow one another without
 * repeating, and they are kept unless the next one starts with most of the same words.
 */
export function withoutRepeats(results: readonly RecognitionResult[]): RecognitionResult[] {
  const text = (result: RecognitionResult) => clean(result[0]?.transcript ?? '').toLowerCase()
  return results.filter((result, i) => {
    const next = results[i + 1]
    if (!next) return true
    const mine = text(result).split(' ')
    const theirs = text(next).split(' ')
    if (mine[0] === '') return false
    // The next reading starts with most of this one (it may have corrected a word: « voie », « voix »).
    let common = 0
    while (common < mine.length && mine[common] === theirs[common]) common++
    return common < Math.max(1, Math.ceil(mine.length * 0.6))
  })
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

  let stopping = false
  return {
    start(handlers, options) {
      if (current) {
        current.onend = null
        current.abort()
      }
      // Continuous (manual mode): the phrase goes on through silences until stop(); the browser
      // still ends a recognition after a while, and a new one picks up where it stopped.
      const continuous = options?.continuous === true
      stopping = false
      let before = ''
      let heard = ''
      let others: string[] = []
      let done = false
      /** Recognitions in a row that heard nothing: after a few, the phrase ends anyway. */
      let empty = 0
      const finish = (text: string) => {
        if (done || !text) return
        done = true
        handlers.onFinal(text, others)
      }
      const listen = () => {
        const recognition = new Constructor()
        current = recognition
        recognition.lang = lang
        recognition.continuous = continuous
        recognition.interimResults = true
        recognition.maxAlternatives = MAX_ALTERNATIVES
        let session = ''
        recognition.onresult = (event) => {
          const results = withoutRepeats(Array.from({ length: event.results.length }, (_, i) => event.results[i]))
          session = clean(results.map((result) => result[0]?.transcript ?? '').join(' '))
          heard = clean(`${before} ${session}`)
          others = otherReadings(results, session).map((reading) => clean(`${before} ${reading}`))
          if (!continuous && results.length > 0 && results.every((result) => result.isFinal)) finish(heard)
          else if (!done) handlers.onInterim(heard)
        }
        recognition.onerror = (event) => {
          if (event.error === 'aborted') return
          // A silence does not end a continuous phrase: only « Stop » does.
          if (continuous && event.error === 'no-speech') return
          done = true
          handlers.onError(ERRORS[event.error] ?? `Erreur de reconnaissance vocale (${event.error}).`)
        }
        recognition.onend = () => {
          empty = session ? 0 : empty + 1
          if (continuous && !stopping && !done && empty < 3) {
            before = heard
            listen()
            return
          }
          // Stopped before the end of the phrase: what was heard so far is the phrase.
          finish(heard)
          if (current === recognition) current = undefined
          handlers.onEnd()
        }
        recognition.start()
      }
      listen()
    },
    stop() {
      stopping = true
      current?.stop()
    },
  }
}
