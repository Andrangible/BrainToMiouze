/**
 * The page's side of Onsets & Frames: one worker for the page (oafWorker.ts), started on demand, which
 * loads the model (31 MB, served with the app, kept offline by the service worker after the first use)
 * and transcribes 16 kHz audio.
 */
import type { PianoTranscriber } from '../analyze'
import type { OafReply, OafRequest } from './oafWorker'
import { OAF_MODEL_FILE } from './run'

export interface OafClient {
  transcribe: PianoTranscriber
  /** Load time and threads, and the time of the last transcription in the worker (debug log). */
  loadMs: number
  threads: number
  lastMs?: number
}

type Notes = Awaited<ReturnType<PianoTranscriber>>

/** Where the model is served: public/models, under the app's base path. */
export const OAF_MODEL_URL = `${import.meta.env.BASE_URL}models/${OAF_MODEL_FILE}`

let starting: Promise<OafClient> | undefined

/** The worker with its model loaded; started once, again after a failure. */
export function onsetsFrames(): Promise<OafClient> {
  starting ??= start().catch((error: unknown) => {
    starting = undefined
    throw error
  })
  return starting
}

/** Load time, threads and last transcription time of the running worker, if any (debug log). */
export async function onsetsFramesInfo(): Promise<Omit<OafClient, 'transcribe'> | undefined> {
  if (!starting) return undefined
  try {
    const { loadMs, threads, lastMs } = await starting
    return { loadMs, threads, lastMs }
  } catch {
    return undefined
  }
}

function start(): Promise<OafClient> {
  const worker = new Worker(new URL('./oafWorker.ts', import.meta.url), { type: 'module' })
  const send = (message: OafRequest, transfer: Transferable[] = []) => worker.postMessage(message, transfer)
  const waiting = new Map<number, { resolve: (notes: Notes) => void; reject: (error: Error) => void }>()
  let nextId = 1
  let client: OafClient | undefined
  const transcribe: PianoTranscriber = (audio) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      waiting.set(id, { resolve, reject })
      // A copy: the caller may still use its samples.
      const copy = Float32Array.from(audio)
      send({ type: 'transcribe', id, audio: copy }, [copy.buffer])
    })
  return new Promise((resolve, reject) => {
    worker.onerror = (event) => {
      const error = new Error(event.message || 'Onsets & Frames worker failed')
      reject(error)
      for (const pending of waiting.values()) pending.reject(error)
      waiting.clear()
      worker.terminate()
      starting = undefined
    }
    worker.onmessage = ({ data }: MessageEvent<OafReply>) => {
      if (data.type === 'error') {
        worker.terminate()
        reject(new Error(`Modèle du piano : ${data.message}`))
      } else if (data.type === 'ready') {
        client = { loadMs: data.loadMs, threads: data.threads, transcribe }
        resolve(client)
      } else if (data.type === 'result') {
        const pending = waiting.get(data.id)
        waiting.delete(data.id)
        if (client && data.ms !== undefined) client.lastMs = data.ms
        if (data.error !== undefined) pending?.reject(new Error(data.error))
        else pending?.resolve(data.notes ?? [])
      }
    }
    send({ type: 'load', model: OAF_MODEL_URL })
  })
}
