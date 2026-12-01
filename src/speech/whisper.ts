/**
 * Whisper in the browser (transformers.js), for speech recognition that can be given a vocabulary.
 * Measured on twelve real dictated commands (corpus-dictee/README.md): with a music vocabulary as
 * prompt, Whisper small writes every note name and accidental right, where the browser's
 * recognition writes "family d'écart" for "fa mi bécarre". Loaded only where it is used.
 */
import {
  AutoProcessor,
  AutoTokenizer,
  WhisperForConditionalGeneration,
  type PreTrainedTokenizer,
  type Processor,
  type Tensor,
} from '@huggingface/transformers'

/**
 * Generic vocabulary given to Whisper before each phrase: note names, accidentals, note values,
 * instruments, common words of the commands. No whole command, so that measures stay fair.
 */
export const WHISPER_VOCABULARY =
  'Commandes de partition. Flûte, hautbois, violoncelles, altos, piano main droite, main gauche. ' +
  'Notes : do, ré, mi, fa, sol, la, si ; do dièse, mi bémol, fa dièse, si bémol, mi bécarre, la bécarre. ' +
  'Rondes, blanches, noires, croches, doubles croches, pointées, triolets, arpèges, gamme, accords, trille, ' +
  'crescendo, forte, piano, staccato, mesure 3, une octave plus bas.'

export type WhisperDevice = 'webgpu' | 'wasm' | 'cpu'
export type WhisperDtype = string | Record<string, string>

export interface WhisperModelChoice {
  id: string
  label: string
  /** Weights for WebGPU, and for the CPU (WebAssembly). */
  dtype: { webgpu: WhisperDtype; wasm: WhisperDtype }
  /** Approximate download, for the person. */
  size: { webgpu: string; wasm: string }
}

/** Models offered by the test page. Quantized 8-bit for the CPU; WebGPU prefers a full-precision encoder. */
export const WHISPER_MODELS: WhisperModelChoice[] = [
  {
    id: 'onnx-community/whisper-small',
    label: 'Whisper small',
    dtype: { webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, wasm: 'q8' },
    size: { webgpu: '≈ 500 Mo', wasm: '≈ 250 Mo' },
  },
  {
    id: 'onnx-community/whisper-base',
    label: 'Whisper base (plus petit, moins juste)',
    dtype: { webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, wasm: 'q8' },
    size: { webgpu: '≈ 150 Mo', wasm: '≈ 80 Mo' },
  },
  {
    id: 'onnx-community/whisper-large-v3-turbo',
    label: 'Whisper large v3 turbo (le plus juste, très lourd)',
    dtype: { webgpu: { encoder_model: 'fp16', decoder_model_merged: 'q4' }, wasm: 'q8' },
    size: { webgpu: '≈ 1 Go', wasm: '≈ 900 Mo' },
  },
]

export interface WhisperProgress {
  file: string
  loaded: number
  total: number
}

export interface WhisperLoadOptions {
  model: string
  device: WhisperDevice
  dtype: WhisperDtype
  onProgress?: (progress: WhisperProgress) => void
}

export interface TranscribeOptions {
  /** Language code, "fr" by default. */
  language?: string
  /** Text given before the phrase to steer the vocabulary; none when empty. */
  prompt?: string
}

export interface Whisper {
  /** Mono samples at 16 kHz, 30 s at most. */
  transcribe(audio: Float32Array, options?: TranscribeOptions): Promise<string>
}

/** Whisper keeps at most 223 tokens of previous text. */
const MAX_PROMPT_TOKENS = 223

/**
 * The first decoder tokens: the prompt after <|startofprev|>, then the usual start of a
 * transcription without timestamps. This is what `prompt_ids` does in the Python library, which
 * transformers.js does not offer yet.
 */
export function decoderStart(tokenizer: PreTrainedTokenizer, language: string, prompt: string | undefined): number[] {
  const id = (token: string) => {
    const value = tokenizer.convert_tokens_to_ids(token)
    if (value === undefined || value === null) throw new Error(`Whisper tokenizer has no token ${token}`)
    return value
  }
  const start = [id('<|startoftranscript|>'), id(`<|${language}|>`), id('<|transcribe|>'), id('<|notimestamps|>')]
  const text = prompt?.trim()
  if (!text) return start
  const promptIds = tokenizer.encode(` ${text}`, { add_special_tokens: false }).slice(-MAX_PROMPT_TOKENS)
  return [id('<|startofprev|>'), ...promptIds, ...start]
}

export async function loadWhisper(options: WhisperLoadOptions): Promise<Whisper> {
  const progress_callback = (event: unknown) => {
    const info = event as { status?: string; file?: string; loaded?: number; total?: number }
    if (info.status === 'progress' && info.file)
      options.onProgress?.({ file: info.file, loaded: info.loaded ?? 0, total: info.total ?? 0 })
  }
  const [tokenizer, processor, model] = await Promise.all([
    AutoTokenizer.from_pretrained(options.model, { progress_callback }),
    AutoProcessor.from_pretrained(options.model, { progress_callback }) as Promise<Processor>,
    WhisperForConditionalGeneration.from_pretrained(options.model, {
      device: options.device,
      dtype: options.dtype as never,
      progress_callback,
    }),
  ])

  return {
    async transcribe(audio, transcribeOptions = {}) {
      const start = decoderStart(tokenizer, transcribeOptions.language ?? 'fr', transcribeOptions.prompt)
      const inputs = (await processor(audio)) as { input_features: Tensor }
      const output = (await model.generate({
        inputs: inputs.input_features,
        decoder_input_ids: start,
        max_new_tokens: 128,
      } as never)) as Tensor
      const tokens = Array.from(output.tolist()[0] as (number | bigint)[], Number).slice(start.length)
      return tokenizer.decode(tokens, { skip_special_tokens: true }).trim()
    },
  }
}
