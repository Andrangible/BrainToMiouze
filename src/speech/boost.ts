/**
 * Whisper en renfort: the browser's recognition shows the words as they come; meanwhile the sound
 * is recorded, and at the end of the phrase Whisper (with a music vocabulary) reads it too. The final
 * phrase then carries both readings: Chrome is better at ordinary words, Whisper at note names
 * (corpus-dictee/README.md). The rest of the app sees a plain SpeechInput.
 */
import type { SpeechInput } from './input'

/** Reads a recorded phrase. */
export interface BoostTranscriber {
  transcribe(sound: Blob): Promise<string>
}

/** A recording made next to the browser's recognition. */
export interface ParallelTake {
  stop(): Promise<Blob | undefined>
}

export interface BoostOptions {
  /** The setting is on. */
  enabled: () => boolean
  /** Whisper when it is ready; undefined while it loads or when it cannot run (then the phrase goes as heard). */
  transcriber: () => BoostTranscriber | undefined
  /** Starts recording the microphone; MediaRecorder by default. */
  record?: () => Promise<ParallelTake | undefined>
  /** Whisper's reading is given up after this long (default 20 s). */
  timeoutMs?: number
  /** For the debug log. */
  onResult?: (result: { ms: number; text?: string; error?: string }) => void
}

async function recordMicrophone(): Promise<ParallelTake | undefined> {
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices) return undefined
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const recorder = new MediaRecorder(stream)
  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => chunks.push(event.data)
  const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))
  recorder.start()
  return {
    async stop() {
      if (recorder.state !== 'inactive') recorder.stop()
      await stopped
      stream.getTracks().forEach((track) => track.stop())
      const blob = new Blob(chunks, { type: recorder.mimeType })
      return blob.size > 0 ? blob : undefined
    },
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

/** Lets the page paint « Whisper relit la dictée… » before the transcription keeps the main thread busy. */
const nextFrame = () =>
  new Promise<void>((resolve) =>
    typeof requestAnimationFrame === 'undefined'
      ? setTimeout(resolve, 0)
      : requestAnimationFrame(() => setTimeout(resolve, 0)),
  )

export function whisperBoost(inner: SpeechInput, options: BoostOptions): SpeechInput {
  const record = options.record ?? recordMicrophone
  const timeoutMs = options.timeoutMs ?? 20_000
  return {
    start(handlers, startOptions) {
      // A spoken answer to a question (« la deuxième ») needs no second reading, and no delay.
      const transcriber = options.enabled() && !startOptions?.plain ? options.transcriber() : undefined
      if (!transcriber) {
        inner.start(handlers, startOptions)
        return
      }
      const take = record().catch(() => undefined)
      let final: { text: string; alternatives: string[] } | undefined
      inner.start(
        {
          onInterim: handlers.onInterim,
          onFinal: (text, alternatives) => {
            final = { text, alternatives }
          },
          onError: handlers.onError,
          onEnd: () => {
            void (async () => {
              const sound = await (await take)?.stop().catch(() => undefined)
              if (!final) {
                handlers.onEnd()
                return
              }
              let second: string | undefined
              if (sound) {
                handlers.onChecking?.()
                await nextFrame()
                const started = Date.now()
                try {
                  second = (await withTimeout(transcriber.transcribe(sound), timeoutMs)).trim() || undefined
                  options.onResult?.({ ms: Date.now() - started, text: second })
                } catch (error) {
                  options.onResult?.({ ms: Date.now() - started, error: String(error) })
                }
              }
              handlers.onFinal(final.text, final.alternatives, second)
              handlers.onEnd()
            })()
          },
        },
        startOptions,
      )
    },
    stop() {
      inner.stop()
    },
  }
}
