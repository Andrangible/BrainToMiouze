/**
 * The page's side of Whisper en renfort: the model loads and reads phrases in a worker
 * (whisperWorker.ts); the page only decodes the sound (it needs an AudioContext) and passes samples.
 */
import type { BoostTranscriber } from './boost'
import { decodeSpeech } from './decode'
import type { WhisperProgress } from './whisper'
import type { WorkerReply, WorkerRequest } from './whisperWorker'

export interface WhisperClient extends BoostTranscriber {
  /** Time of the first reading that compiled the model, for the debug log. */
  warmupMs: number
}

/** Starts the worker and loads the model; rejects when it cannot load. */
export function startWhisperWorker(options: {
  onProgress?: (progress: WhisperProgress) => void
  modelsHost?: string
}): Promise<WhisperClient> {
  const worker = new Worker(new URL('./whisperWorker.ts', import.meta.url), { type: 'module' })
  const send = (message: WorkerRequest, transfer: Transferable[] = []) => worker.postMessage(message, transfer)
  const waiting = new Map<number, { resolve: (text: string) => void; reject: (error: Error) => void }>()
  let nextId = 1
  return new Promise((resolve, reject) => {
    worker.onerror = (event) => {
      reject(new Error(event.message || 'Whisper worker failed'))
      for (const pending of waiting.values()) pending.reject(new Error('Whisper worker failed'))
      waiting.clear()
    }
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (data.type === 'progress') options.onProgress?.(data)
      else if (data.type === 'error') {
        worker.terminate()
        reject(new Error(data.message))
      } else if (data.type === 'ready')
        resolve({
          warmupMs: data.warmupMs,
          async transcribe(sound) {
            const audio = await decodeSpeech(await sound.arrayBuffer())
            const id = nextId++
            return new Promise<string>((done, fail) => {
              waiting.set(id, { resolve: done, reject: fail })
              send({ type: 'transcribe', id, audio }, [audio.buffer])
            })
          },
        })
      else if (data.type === 'result') {
        const pending = waiting.get(data.id)
        waiting.delete(data.id)
        if (data.error !== undefined) pending?.reject(new Error(data.error))
        else pending?.resolve(data.text ?? '')
      }
    }
    send({ type: 'load', modelsHost: options.modelsHost })
  })
}
