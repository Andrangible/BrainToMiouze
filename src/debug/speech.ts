/**
 * Speech recognition with a debug log: every phrase (interim text, final text, other readings,
 * errors) goes to the debug log, and, when asked, the sound of the phrase is recorded in parallel
 * (the browser's recognition never gives its audio). The rest of the app sees a plain SpeechInput.
 */
import type { SpeechInput } from '../speech/input'
import { logEvent, saveDictation } from './store'

export interface DebugSpeechOptions {
  /** Record the sound of each dictation (debug setting). */
  keepAudio: () => boolean
  projectId: () => string | undefined
  /** Tests: the microphone. */
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>
}

interface Take {
  stop(): Promise<{ blob: Blob; mimeType: string; durationMs: number } | undefined>
}

async function recordInParallel(getUserMedia: DebugSpeechOptions['getUserMedia']): Promise<Take | undefined> {
  if (typeof MediaRecorder === 'undefined' || !getUserMedia) return undefined
  try {
    const stream = await getUserMedia({ audio: true })
    const recorder = new MediaRecorder(stream)
    const chunks: Blob[] = []
    const started = performance.now()
    recorder.ondataavailable = (event) => chunks.push(event.data)
    const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))
    recorder.start()
    return {
      async stop() {
        if (recorder.state !== 'inactive') recorder.stop()
        await stopped
        stream.getTracks().forEach((track) => track.stop())
        const blob = new Blob(chunks, { type: recorder.mimeType })
        return blob.size
          ? { blob, mimeType: recorder.mimeType, durationMs: Math.round(performance.now() - started) }
          : undefined
      },
    }
  } catch (error) {
    void logEvent('speech', { phase: 'audio-error', message: error instanceof Error ? error.message : String(error) })
    return undefined
  }
}

export function debugSpeechInput(inner: SpeechInput, options: DebugSpeechOptions): SpeechInput {
  const getUserMedia =
    options.getUserMedia ??
    (typeof navigator !== 'undefined' && navigator.mediaDevices
      ? (constraints: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(constraints)
      : undefined)
  return {
    start(handlers, startOptions) {
      const projectId = options.projectId()
      const started = performance.now()
      let interim = ''
      let interims = 0
      /** The interim texts, in order (repeats skipped): shows words the recognizer dropped or rewrote. */
      const trail: string[] = []
      /** When each text of the trail came, in ms from the start: pauses between words. */
      const trailMs: number[] = []
      let final: { text: string; alternatives: string[] } | undefined
      void logEvent('speech', { phase: 'start' }, projectId)
      const take = options.keepAudio() ? recordInParallel(getUserMedia) : undefined
      inner.start(
        {
          onInterim: (text) => {
            interim = text
            interims++
            if (trail.at(-1) !== text && trail.length < 80) {
              trail.push(text)
              trailMs.push(Math.round(performance.now() - started))
            }
            handlers.onInterim(text)
          },
          onFinal: (text, alternatives, later) => {
            final = { text, alternatives }
            void logEvent(
              'speech',
              { phase: 'final', text, alternatives, whisper: !!later, ms: Math.round(performance.now() - started) },
              projectId,
            )
            handlers.onFinal(text, alternatives, later)
          },
          onError: (message) => {
            void logEvent('speech', { phase: 'error', message }, projectId)
            handlers.onError(message)
          },
          onEnd: () => {
            void logEvent(
              'speech',
              {
                phase: 'end',
                interims,
                lastInterim: interim,
                trail,
                trailMs,
                final: !!final,
                ms: Math.round(performance.now() - started),
              },
              projectId,
            )
            handlers.onEnd()
            void take?.then(async (recording) => {
              const sound = await recording?.stop()
              if (sound)
                await saveDictation({
                  at: new Date().toISOString(),
                  projectId,
                  text: final?.text ?? interim,
                  alternatives: final?.alternatives ?? [],
                  ...sound,
                })
            })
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
