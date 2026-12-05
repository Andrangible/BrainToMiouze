/**
 * Whisper in the page (browser only): transformers.js set up to take ONNX Runtime's WebAssembly from
 * the app itself (fixed version, no CDN), and the sound of a phrase decoded to 16 kHz. Shared by the
 * app (Whisper en renfort) and the test page. Loaded on demand: never in the app's main bundle.
 */
import { env } from '@huggingface/transformers'
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import { loadWhisper, WHISPER_VOCABULARY, type Whisper, type WhisperProgress } from './whisper'

env.allowLocalModels = false
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm }

/** Another host for the model files, laid out like Hugging Face (tests, mirrors). */
export function useModelsHost(host: string): void {
  env.remoteHost = host.endsWith('/') ? host : `${host}/`
}

export const SAMPLE_RATE = 16_000
const MAX_SECONDS = 30

/** Mono 16 kHz samples from any audio the browser can decode (recording, m4a, wav…), 30 s at most. */
export async function decodeSpeech(data: ArrayBuffer): Promise<Float32Array> {
  const context = new AudioContext()
  try {
    const buffer = await context.decodeAudioData(data)
    const offline = new OfflineAudioContext(1, Math.ceil(buffer.duration * SAMPLE_RATE), SAMPLE_RATE)
    const source = offline.createBufferSource()
    source.buffer = buffer
    source.connect(offline.destination)
    source.start()
    const rendered = await offline.startRendering()
    return rendered.getChannelData(0).slice(0, MAX_SECONDS * SAMPLE_RATE)
  } finally {
    void context.close()
  }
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

/** Reads a recorded phrase with the music vocabulary. */
export async function transcribeSound(whisper: Whisper, sound: Blob): Promise<string> {
  return whisper.transcribe(await decodeSpeech(await sound.arrayBuffer()), { prompt: WHISPER_VOCABULARY })
}
