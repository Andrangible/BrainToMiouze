/**
 * Whisper en renfort, in a worker of its own: loading the model and reading a phrase take seconds
 * of computation that would otherwise freeze the page while the agent works. ONNX Runtime still uses
 * several cores from here when the page is cross-origin isolated. Messages: see whisperClient.ts.
 */
import { loadBoostWhisper, useModelsHost } from './browserWhisper'
import { WHISPER_VOCABULARY, type Whisper } from './whisper'

export type WorkerRequest =
  { type: 'load'; modelsHost?: string } | { type: 'transcribe'; id: number; audio: Float32Array }

export type WorkerReply =
  | { type: 'progress'; file: string; loaded: number; total: number }
  | { type: 'ready'; warmupMs: number }
  | { type: 'error'; message: string }
  | { type: 'result'; id: number; text?: string; error?: string }

const scope = self as unknown as {
  postMessage(message: WorkerReply): void
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
}
let whisper: Whisper | undefined

/** The message, and where it came from: a load failure is hard to place from « Failed to fetch » alone. */
const describe = (error: unknown) =>
  error instanceof Error
    ? `${error.message}${error.stack ? ` (${error.stack.split('\n').slice(1, 3).join(' ')})` : ''}`
    : String(error)

scope.onmessage = ({ data }) => {
  void (async () => {
    if (data.type === 'load') {
      try {
        if (data.modelsHost) useModelsHost(data.modelsHost)
        whisper = await loadBoostWhisper((progress) => scope.postMessage({ type: 'progress', ...progress }))
        // A first reading compiles the model: done now, so that the first phrase is not slower.
        const started = performance.now()
        await whisper.transcribe(new Float32Array(16_000), { prompt: '' })
        scope.postMessage({ type: 'ready', warmupMs: Math.round(performance.now() - started) })
      } catch (error) {
        scope.postMessage({ type: 'error', message: describe(error) })
      }
      return
    }
    if (!whisper) {
      scope.postMessage({ type: 'result', id: data.id, error: 'Whisper is not loaded' })
      return
    }
    try {
      const text = await whisper.transcribe(data.audio, { prompt: WHISPER_VOCABULARY })
      scope.postMessage({ type: 'result', id: data.id, text })
    } catch (error) {
      scope.postMessage({ type: 'result', id: data.id, error: error instanceof Error ? error.message : String(error) })
    }
  })()
}
