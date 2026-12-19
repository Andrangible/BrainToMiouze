/**
 * Onsets & Frames in a worker of its own: the mel spectrogram and the network take seconds of
 * computation that would freeze the page. ONNX Runtime comes from the app (the same files as Whisper),
 * on several cores when the page is cross-origin isolated. Messages: see oafClient.ts.
 */
import * as ort from 'onnxruntime-web/webgpu'
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import type { PitchNote } from '../transcribe'
import { transcribePiano, type OnnxSession, type TensorFactory } from './run'

export type OafRequest = { type: 'load'; model: string } | { type: 'transcribe'; id: number; audio: Float32Array }

export type OafReply =
  | { type: 'ready'; loadMs: number; threads: number }
  | { type: 'error'; message: string }
  | { type: 'result'; id: number; notes?: (PitchNote & { velocity: number })[]; ms?: number; error?: string }

const scope = self as unknown as {
  postMessage(message: OafReply): void
  onmessage: ((event: MessageEvent<OafRequest>) => void) | null
  crossOriginIsolated?: boolean
}

ort.env.wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm }
// Several threads need SharedArrayBuffer (cross-origin isolation, set by the service worker).
const threads = scope.crossOriginIsolated ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1)) : 1
ort.env.wasm.numThreads = threads

const tensor: TensorFactory = (type, data, dims) => new ort.Tensor(type, data, dims)
let session: OnnxSession | undefined

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))

scope.onmessage = ({ data }) => {
  void (async () => {
    if (data.type === 'load') {
      try {
        const started = performance.now()
        const response = await fetch(data.model)
        if (!response.ok) throw new Error(`model: HTTP ${response.status}`)
        const bytes = new Uint8Array(await response.arrayBuffer())
        session = (await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] })) as OnnxSession
        scope.postMessage({ type: 'ready', loadMs: Math.round(performance.now() - started), threads })
      } catch (error) {
        scope.postMessage({ type: 'error', message: describe(error) })
      }
      return
    }
    if (!session) {
      scope.postMessage({ type: 'result', id: data.id, error: 'Onsets & Frames is not loaded' })
      return
    }
    try {
      const started = performance.now()
      const notes = await transcribePiano(session, tensor, data.audio)
      scope.postMessage({ type: 'result', id: data.id, notes, ms: Math.round(performance.now() - started) })
    } catch (error) {
      scope.postMessage({ type: 'result', id: data.id, error: describe(error) })
    }
  })()
}
