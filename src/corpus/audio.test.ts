import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { referenceProvider } from '../agent/providers/scripted'
import { toMusicXml } from '../engine/export/musicxml'
import { validateScore } from '../engine/validate'
import { AUDIO_CORPUS, audioCorpusStart, fixtureCapture } from './audio'
import { transcribedFixture } from './audioFixtures'
import { runCorpus } from './run'

const reference = () => referenceProvider((command) => AUDIO_CORPUS.find((c) => c.command === command)?.reference)

function expectValidXml(score: Parameters<typeof toMusicXml>[0]) {
  expect(validateScore(score)).toEqual([])
  if (spawnSync('xmllint', ['--version']).status !== 0) return
  const file = join(mkdtempSync(join(tmpdir(), 'btm-')), 'audio-corpus.musicxml')
  writeFileSync(file, toMusicXml(score))
  const lint = spawnSync('xmllint', ['--noout', '--nonet', '--schema', 'tools/musicxml-xsd/musicxml.xsd', file], {
    encoding: 'utf8',
  })
  expect(lint.stderr).toContain('validates')
}

describe('audio corpus', () => {
  it('has the recordings of the architecture document, before and during commands', () => {
    expect(AUDIO_CORPUS.map((c) => [c.id, c.audio?.fixture, c.audio?.when])).toEqual([
      ['A1', 'sung-melody', 'before'],
      ['A2', 'hummed-melody', 'before'],
      ['A3', 'taps-count-in', 'before'],
      ['A4', 'taps-free', 'before'],
      ['A5', 'piano-motif', 'during'],
      ['A6', 'piano-chords', 'during'],
      ['A7', 'piano-motif', 'during'],
      ['A8', 'piano-motif', 'during'],
    ])
  })

  it('passes with the reference calls and perfect captures', async () => {
    const { results, progress } = await runCorpus(reference(), AUDIO_CORPUS, {
      start: audioCorpusStart,
      audio: async (name) => fixtureCapture(name),
    })
    for (const result of results) expect(result.problems, `command ${result.entry.id}`).toEqual([])
    expect(progress.state.score.captures?.map((c) => c.id)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'])
    expectValidXml(progress.state.score)
  })

  it('detects a wrong reading', async () => {
    const wrong = AUDIO_CORPUS.slice(0, 1).map((entry) => ({
      ...entry,
      reference: {
        ...entry.reference!,
        toolCalls: [
          {
            name: 'insert_capture',
            input: { capture: 'c1', staff: 'p1', measure: 5, grid: 'quarter', keep: 'pitches' },
          },
        ],
      },
    }))
    const { results } = await runCorpus(
      referenceProvider((command) => wrong.find((c) => c.command === command)?.reference),
      wrong,
      { start: audioCorpusStart, audio: async (name) => fixtureCapture(name) },
    )
    expect(results[0].problems?.join()).toMatch(/flute m5: expected/)
  })

  it('passes with the synthesized recordings transcribed by Basic Pitch', { timeout: 300_000 }, async () => {
    const { results, progress } = await runCorpus(reference(), AUDIO_CORPUS, {
      start: audioCorpusStart,
      audio: transcribedFixture,
    })
    for (const result of results) expect(result.problems, `command ${result.entry.id}`).toEqual([])
    expectValidXml(progress.state.score)
  })
})
