import { describe, expect, it } from 'vitest'
import { openBytes } from '../project/open'
import { isAudioFile } from './file'
import { encodeWav } from './wav'

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((part) => (typeof part === 'string' ? [...part].map((c) => c.charCodeAt(0)) : part)))
const padded = (head: Uint8Array) => new Uint8Array([...head, ...new Array(32).fill(0)])

describe('audio files', () => {
  it('are recognized from their first bytes', () => {
    expect(isAudioFile(encodeWav(new Float32Array(100), 22050))).toBe(true)
    expect(isAudioFile(padded(bytes('ID3', [4, 0, 0])))).toBe(true) // MP3 with tags
    expect(isAudioFile(padded(bytes([0xff, 0xfb, 0x90, 0x64])))).toBe(true) // MP3 frame
    expect(isAudioFile(padded(bytes([0xff, 0xf1, 0x50, 0x80])))).toBe(true) // AAC (ADTS)
    expect(isAudioFile(padded(bytes([0, 0, 0, 0x20], 'ftypM4A ')))).toBe(true) // M4A
    expect(isAudioFile(padded(bytes('OggS')))).toBe(true)
    expect(isAudioFile(padded(bytes('fLaC')))).toBe(true)
    expect(isAudioFile(padded(bytes([0x1a, 0x45, 0xdf, 0xa3])))).toBe(true) // WebM
    expect(isAudioFile(padded(bytes('FORM', [0, 0, 0, 0], 'AIFF')))).toBe(true)
  })

  it('are not confused with scores, projects or MIDI files', () => {
    expect(isAudioFile(padded(bytes([0xff, 0xfe], '<\0?\0x\0m\0l\0')))).toBe(false) // UTF-16 MusicXML
    expect(isAudioFile(padded(bytes('<?xml version="1.0"?>')))).toBe(false)
    expect(isAudioFile(padded(bytes('{"format":"braintomiouze"}')))).toBe(false)
    expect(isAudioFile(padded(bytes('PK', [3, 4])))).toBe(false)
    expect(isAudioFile(padded(bytes('MThd', [0, 0, 0, 6])))).toBe(false)
    expect(isAudioFile(bytes('RIFF'))).toBe(false)
  })

  it('open as audio, to be transcribed by the page', () => {
    const wav = encodeWav(new Float32Array(100), 22050)
    expect(openBytes(wav, 'prise.wav')).toEqual({ kind: 'audio', name: 'prise.wav', bytes: wav })
  })
})
