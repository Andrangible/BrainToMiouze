import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { referenceProvider } from '../agent/providers/scripted'
import { toMusicXml } from '../engine/export/musicxml'
import { validateScore } from '../engine/validate'
import { CORPUS, corpusUpTo } from './commands'
import { runCorpus } from './run'

const reference = () => referenceProvider((command) => CORPUS.find((c) => c.command === command)?.reference)

describe('corpus', () => {
  it('has the 26 commands of the architecture document (15 in two parts), all checked', () => {
    expect(CORPUS.map((c) => c.id)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
      '11',
      '12',
      '13',
      '14',
      '15a',
      '15b',
      '16',
      '17',
      '18',
      '19',
      '20',
      '21',
      '22',
      '23',
      '24',
      '25',
      '26',
    ])
    expect(CORPUS.every((c) => c.check)).toBe(true)
    expect(CORPUS.filter((c) => !c.reference).map((c) => c.id)).toEqual(['10'])
  })

  it('passes all commands with the reference tool calls (milestone 3)', async () => {
    const { results, progress } = await runCorpus(reference(), CORPUS)
    for (const result of results) expect(result.problems, `command ${result.entry.id}`).toEqual([])
    expect(results).toHaveLength(27)
    expect(validateScore(progress.state.score)).toEqual([])
    if (spawnSync('xmllint', ['--version']).status === 0) {
      const file = join(mkdtempSync(join(tmpdir(), 'btm-')), 'corpus.musicxml')
      writeFileSync(file, toMusicXml(progress.state.score))
      const lint = spawnSync('xmllint', ['--noout', '--nonet', '--schema', 'tools/musicxml-xsd/musicxml.xsd', file], {
        encoding: 'utf8',
      })
      expect(lint.stderr).toContain('validates')
    }
  })

  it('resumes a run where it stopped', async () => {
    const first = await runCorpus(reference(), corpusUpTo(9))
    const rest = await runCorpus(reference(), CORPUS.slice(9), { resume: first.progress })
    expect(rest.results.map((r) => r.passed)).toEqual(Array(CORPUS.length - 9).fill(true))
  })

  it('detects wrong results', async () => {
    const provider = referenceProvider((command) => {
      const ref = CORPUS.find((c) => c.command === command)?.reference
      if (!ref || !command.startsWith('Violoncelles : arpèges')) return ref
      const call = ref.toolCalls[0] as { name: string; input: Record<string, unknown> }
      return { ...ref, toolCalls: [{ name: call.name, input: { ...call.input, rhythm: 'sixteenth', octave: 5 } }] }
    })
    const { results } = await runCorpus(provider, corpusUpTo(2))
    expect(results[1].passed).toBe(false)
    expect(results[1].problems).toEqual(
      expect.arrayContaining(['measure 1 is not all eighth-note triplets', 'notes outside the C3–G4 register']),
    )
  })
})
