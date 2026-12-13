import { describe, expect, it } from 'vitest'
import { toMusicXml } from '../engine/export/musicxml'
import { buildTestScore } from '../engine/fixtures/testScore'
import { measureEvents } from '../engine/voices'
import { renderMusicXml } from './verovio'

describe('Verovio rendering', () => {
  it('renders the test score and keeps the model ids in the SVG', { timeout: 60_000 }, async () => {
    const score = buildTestScore()
    const pages = await renderMusicXml(toMusicXml(score), { width: 1200 })
    expect(pages.length).toBeGreaterThan(0)
    const svg = pages.join('')

    const svgIds = (cls: string) =>
      [...svg.matchAll(new RegExp(`<g id="([^"]+)" class="${cls}"`, 'g'))].map((m) => m[1])
    const headIds = score.staves.flatMap((staff) =>
      staff.measures.flatMap((m) =>
        measureEvents(m).flatMap((e) => (e.kind === 'note' ? e.heads.map((h) => h.id) : [])),
      ),
    )
    const restIds = score.staves.flatMap((staff) =>
      staff.measures.flatMap((m) =>
        measureEvents(m)
          .filter((e) => e.kind === 'rest')
          .map((e) => e.id),
      ),
    )
    const hiddenIds = score.staves.flatMap((staff) =>
      staff.measures.flatMap((m) =>
        measureEvents(m)
          .filter((e) => e.kind === 'rest' && e.hidden)
          .map((e) => e.id),
      ),
    )
    expect(hiddenIds.length).toBeGreaterThan(0)
    // Grace notes have no id in the model: Verovio gives them its own.
    const graceCount = score.staves.flatMap((staff) =>
      staff.measures.flatMap((m) => measureEvents(m).flatMap((e) => (e.kind === 'note' ? (e.graces ?? []) : []))),
    ).length
    expect(graceCount).toBe(3)
    const noteIds = svgIds('note')
    expect(noteIds.filter((id) => headIds.includes(id)).sort()).toEqual([...headIds].sort())
    expect(noteIds.filter((id) => !headIds.includes(id))).toHaveLength(graceCount)
    // A hidden rest becomes a space, with its id; the app draws it (showHidden) to pick it.
    expect(svgIds('rest').sort()).toEqual(restIds.filter((id) => !hiddenIds.includes(id)).sort())
    expect(svgIds('space').sort()).toEqual([...hiddenIds].sort())
    const shown = (await renderMusicXml(toMusicXml(score, { showHidden: true }), { width: 1200 })).join('')
    expect([...shown.matchAll(/<g id="([^"]+)" class="rest"/g)].map((m) => m[1]).sort()).toEqual([...restIds].sort())

    const spannerIds = (kind: string) => score.spanners.filter((s) => s.kind === kind).map((s) => s.id)
    expect(svgIds('slur').sort()).toEqual(spannerIds('slur').sort())
    expect(svgIds('hairpin').sort()).toEqual(spannerIds('hairpin').sort())
    const measureIds = score.staves[0].measures.map((m) => m.id)
    expect(svgIds('measure')).toEqual(measureIds)
  })
})
