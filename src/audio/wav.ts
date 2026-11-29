/** WAV files: 16-bit PCM mono to save recordings, and reading of common PCM and float WAV files. */

/** Encodes mono samples (-1..1) as a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (offset: number, value: string) =>
    [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  samples.forEach((sample, i) => {
    const clipped = Math.max(-1, Math.min(1, sample))
    view.setInt16(44 + i * 2, Math.round(clipped * 32767), true)
  })
  return bytes
}

/** Decodes a PCM (8, 16, 24, 32-bit) or float (32-bit) WAV file, mixed down to mono. */
export function decodeWav(bytes: Uint8Array): { samples: Float32Array; sampleRate: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file')
  let offset = 12
  let format: { code: number; channels: number; sampleRate: number; bits: number } | undefined
  while (offset + 8 <= bytes.length) {
    const id = tag(offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ') {
      format = {
        code: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      }
      // WAVE_FORMAT_EXTENSIBLE: the real format is in the sub-format GUID.
      if (format.code === 0xfffe && size >= 26) format.code = view.getUint16(body + 24, true)
    } else if (id === 'data') {
      if (!format) throw new Error('WAV data before its format')
      const { code, channels, sampleRate, bits } = format
      const width = bits / 8
      const frames = Math.floor(Math.min(size, bytes.length - body) / (width * channels))
      const samples = new Float32Array(frames)
      for (let frame = 0; frame < frames; frame++) {
        let total = 0
        for (let channel = 0; channel < channels; channel++) {
          const at = body + (frame * channels + channel) * width
          if (code === 3 && bits === 32) total += view.getFloat32(at, true)
          else if (code === 1 && bits === 16) total += view.getInt16(at, true) / 32768
          else if (code === 1 && bits === 24) {
            const value = view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getInt8(at + 2) << 16)
            total += value / 8388608
          } else if (code === 1 && bits === 32) total += view.getInt32(at, true) / 2147483648
          else if (code === 1 && bits === 8) total += (view.getUint8(at) - 128) / 128
          else throw new Error(`Unsupported WAV format ${code}, ${bits} bits`)
        }
        samples[frame] = total / channels
      }
      return { samples, sampleRate }
    }
    offset = body + size + (size % 2)
  }
  throw new Error('WAV file without data')
}
