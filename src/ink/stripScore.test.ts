import { describe, expect, it } from 'vitest'
import { toMusicXml } from '../engine/export/musicxml'
import { buildTestScore } from '../engine/fixtures/testScore'
import { renderStrip, STRIP_SPACE } from '../render/verovio'
import { headerScore, stripScore } from './stripScore'

describe('the staff of the writing strip', () => {
  it('every staff prints on one line, alone, every measure in it', { timeout: 60_000 }, async () => {
    const score = buildTestScore()
    const before = JSON.stringify(score)
    for (const staff of score.staves) {
      const svg = await renderStrip(toMusicXml(stripScore(score, staff.id)!))
      const ids = [...svg.matchAll(/<g id="([^"]+)" class="measure"/g)].map((match) => match[1])
      expect(ids).toHaveLength(staff.measures.length)
      expect(svg.match(/class="system"/g)).toHaveLength(1)
      expect(svg.match(/class="staff"/g)).toHaveLength(staff.measures.length)
      expect(svg).not.toContain(staff.name)
    }
    expect(JSON.stringify(score)).toBe(before)
  })

  it('an empty measure has no rest and the width to write in', { timeout: 60_000 }, async () => {
    const score = buildTestScore()
    const [staff] = score.staves
    staff.measures = staff.measures.map((measure) => ({
      id: measure.id,
      dynamics: [],
      events: [{ id: `${measure.id}r`, kind: 'rest', value: 'whole', dots: 0, fullMeasure: true }],
    }))
    score.spanners = []
    const svg = await renderStrip(toMusicXml(stripScore(score, staff.id)!))
    expect(svg).not.toMatch(/class="(rest|mRest)"/)
    const widths = [...svg.matchAll(/class="staff">\s*<path d="M(\d+) \d+ L(\d+)/g)].map(
      ([, left, right]) => (Number(right) - Number(left)) / (STRIP_SPACE * 10),
    )
    expect(widths).toHaveLength(staff.measures.length)
    expect(Math.min(...widths)).toBeGreaterThan(25)
  })

  it('the clef and key beside the strip, without the time signature', { timeout: 60_000 }, async () => {
    const score = buildTestScore()
    score.measures[1].key = { ...score.measures[1].key, fifths: -3 }
    const svg = await renderStrip(toMusicXml(headerScore(score, score.staves[0].id, 1)!))
    expect(svg).toContain('class="clef"')
    expect(svg.match(/class="keyAccid"/g)).toHaveLength(3)
    expect(svg).not.toMatch(/class="meterSig">/)
    expect(headerScore(score, 'none', 0)).toBeUndefined()
    expect(stripScore(score, 'none')).toBeUndefined()
  })
})
