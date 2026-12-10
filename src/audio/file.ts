/**
 * Audio files opened as captures (« Ouvrir un fichier… »): a take recorded elsewhere (phone recorder,
 * WhatsApp voice note, WAV of a former take) is transcribed like a recording of the app.
 */
import type { Recording } from './analyze'
import { ANALYSIS_RATE } from './resample'

/** Longer files are cut: Basic Pitch takes a few seconds per minute, and a capture is a passage. */
export const MAX_FILE_SECONDS = 180

const ascii = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length))

/**
 * An audio file, from its first bytes: WAV, AIFF, MP3 (with or without ID3), AAC, M4A / MP4 / 3GP,
 * Ogg (Vorbis, Opus), FLAC, WebM. The browser decodes it; this only tells it from a score or a project.
 */
export function isAudioFile(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false
  const head = ascii(bytes, 0, 4)
  if (head === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return true
  if (head === 'FORM' && /^AIF[FC]$/.test(ascii(bytes, 8, 4))) return true
  if (head === 'OggS' || head === 'fLaC' || head.startsWith('ID3')) return true
  if (ascii(bytes, 4, 4) === 'ftyp') return true
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return true // WebM
  // MPEG audio or AAC frame sync; FF FE is a UTF-16 byte order mark (a MusicXML file).
  return bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && bytes[1] !== 0xfe && bytes[1] !== 0xff
}

/**
 * Decodes an audio file into a mono recording at the rate of the transcription, cut after
 * MAX_FILE_SECONDS (page only: it needs the Web Audio API). Its length before the cut is returned too.
 */
export async function decodeAudioFile(bytes: Uint8Array): Promise<{ recording: Recording; seconds: number }> {
  // decodeAudioData resamples to the rate of its context; the offline render mixes the channels down.
  const decoder = new OfflineAudioContext(1, 1, ANALYSIS_RATE)
  const buffer = await decoder.decodeAudioData(bytes.slice().buffer)
  const length = Math.max(1, Math.ceil(Math.min(buffer.duration, MAX_FILE_SECONDS) * ANALYSIS_RATE))
  const offline = new OfflineAudioContext(1, length, ANALYSIS_RATE)
  const source = offline.createBufferSource()
  source.buffer = buffer
  source.connect(offline.destination)
  source.start()
  const rendered = await offline.startRendering()
  return {
    recording: { samples: rendered.getChannelData(0).slice(), sampleRate: ANALYSIS_RATE },
    seconds: buffer.duration,
  }
}
