/**
 * Whisper in the page (browser only): transformers.js set up to take ONNX Runtime's WebAssembly from
 * the app itself (fixed version, no CDN). Shared by the worker of Whisper en renfort and the test page.
 * Loaded on demand: never in the app's main bundle.
 */
import { env } from '@huggingface/transformers'
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import { loadWhisper, type Whisper, type WhisperProgress } from './whisper'

env.allowLocalModels = false
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm }

/** Another host for the model files, laid out like Hugging Face (tests, mirrors). */
export function useModelsHost(host: string): void {
  env.remoteHost = host.endsWith('/') ? host : `${host}/`
}

/**
 * The model of Whisper en renfort: small, quantized, on the processor. On André's Surface (8 cores)
 * it reads a phrase in about 4 s, as fast as on the graphics card; the Galaxy Tab's graphics card
 * loses the device, and its processor takes 9 s (corpus-dictee/README.md).
 */
export const BOOST_MODEL = { model: 'onnx-community/whisper-small', device: 'wasm', dtype: 'q8' } as const

let loading: Promise<Whisper> | undefined

/** Loads the model once (downloaded the first time, then kept in the browser's cache). */
export function loadBoostWhisper(onProgress?: (progress: WhisperProgress) => void): Promise<Whisper> {
  loading ??= loadWhisper({ ...BOOST_MODEL, onProgress }).catch((error: unknown) => {
    loading = undefined
    throw error
  })
  return loading
}
