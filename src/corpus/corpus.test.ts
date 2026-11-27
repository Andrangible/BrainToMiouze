import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { referenceProvider } from '../agent/providers/scripted'
import { toMusicXml } from '../engine/export/musicxml'
import { CORPUS, corpusUpTo } from './commands'
import { runCorpus } from './run'

describe('corpus', () => {
  it('lists the 16 commands of the architecture document', () => {
    expect(CORPUS.map((c) => c.id)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1))
    expect(CORPUS.filter((c) => c.milestone === 2).every((c) => c.check && c.reference)).toBe(true)
  })

  it('passes commands 1 to 3 with the reference tool calls (milestone 2)', async () => {
    const provider = referenceProvider((command) => CORPUS.find((c) => c.command === command)?.reference)
    const { results, score } = await runCorpus(provider, corpusUpTo(3))
    for (const result of results) expect(result.problems, `command ${result.entry.id}`).toEqual([])
    // The resulting score exports to valid MusicXML.
    if (spawnSync('xmllint', ['--version']).status === 0) {
      const file = join(mkdtempSync(join(tmpdir(), 'btm-')), 'corpus.musicxml')
      writeFileSync(file, toMusicXml(score))
      const lint = spawnSync('xmllint', ['--noout', '--nonet', '--schema', 'tools/musicxml-xsd/musicxml.xsd', file], {
        encoding: 'utf8',
      })
      expect(lint.stderr).toContain('validates')
    }
  })

  it('detects wrong results', async () => {
    const provider = referenceProvider((command) => {
      const reference = CORPUS.find((c) => c.command === command)?.reference
      if (!reference || !command.startsWith('Violoncelles')) return reference
      const call = reference.toolCalls[0] as { name: string; input: Record<string, unknown> }
      return {
        ...reference,
        toolCalls: [{ name: call.name, input: { ...call.input, rhythm: 'sixteenth', octave: 5 } }],
      }
    })
    const { results } = await runCorpus(provider, corpusUpTo(2))
    expect(results[1].passed).toBe(false)
    expect(results[1].problems).toEqual(
      expect.arrayContaining(['measure 1 is not all eighth-note triplets', 'notes outside the C3–G4 register']),
    )
  })
})
