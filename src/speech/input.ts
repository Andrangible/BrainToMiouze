/**
 * Voice commands: speech to text behind one small interface, so that the browser's Web Speech API
 * can later be replaced by Whisper running in the browser (private, offline).
 */
export interface SpeechInputHandlers {
  /** What has been heard so far, while the person is speaking. */
  onInterim: (text: string) => void
  /** The whole phrase, once the person stops speaking. Called at most once per start(). */
  onFinal: (text: string) => void
  /** Listening stopped: after the phrase, an error, or stop(). */
  onEnd: () => void
  /** A message in French for the person (microphone refused, nothing heard…). */
  onError: (message: string) => void
}

export interface SpeechInput {
  /** Listens to one phrase. Starting again cancels the phrase being heard. */
  start(handlers: SpeechInputHandlers): void
  /** Stops listening and keeps what was heard (it comes as the final phrase). */
  stop(): void
}

// The Web Speech API is not in every TypeScript DOM library: the few members used here.
interface RecognitionAlternative {
  transcript: string
}
interface RecognitionResult {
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
      recognition.maxAlternatives = 1
      let heard = ''
      let done = false
      const finish = (text: string) => {
        if (done || !text) return
        done = true
        handlers.onFinal(text)
      }
      recognition.onresult = (event) => {
        const results = Array.from({ length: event.results.length }, (_, i) => event.results[i])
        heard = clean(results.map((result) => result[0]?.transcript ?? '').join(' '))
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
