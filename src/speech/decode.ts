/** The sound of a spoken phrase, decoded for Whisper (page only: it needs an AudioContext). */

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
