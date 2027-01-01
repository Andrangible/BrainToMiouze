import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { addStaff, createScore, note, writeMeasure } from '../build'
import { buildTestScore } from '../fixtures/testScore'
import type { NoteEvent, Score } from '../model/types'
import { computeBeams, computeDivisions, toMusicXml } from './musicxml'

const score = buildTestScore()
const xml = toMusicXml(score)

/** The `<note>` element with this id. */
function noteXml(id: string): string {
  const match = xml.match(new RegExp(`<note id="${id}">[\\s\\S]*?</note>`))
  if (!match) throw new Error(`No <note id="${id}">`)
  return match[0]
}

/** Note head ids of a measure (1-based), in order. */
function headIds(target: Score, staffIndex: number, measureNumber: number): string[] {
  return target.staves[staffIndex].measures[measureNumber - 1].events.flatMap((e) =>
    e.kind === 'note' ? e.heads.map((h) => h.id) : [],
  )
}

const FLUTE = 0
const PIANO_RIGHT = 1
const PIANO_LEFT = 2
const VIOLA = 3
const CELLO = 4

describe('MusicXML export', () => {
  it('matches the reviewed test score file', async () => {
    await expect(xml).toMatchFileSnapshot('../../../examples/test-score.musicxml')
  })

  it('is valid against the MusicXML 4.0 XSD', (context) => {
    if (spawnSync('xmllint', ['--version']).status !== 0) context.skip()
    const file = join(mkdtempSync(join(tmpdir(), 'btm-')), 'score.musicxml')
    writeFileSync(file, xml)
    const result = spawnSync('xmllint', ['--noout', '--nonet', '--schema', 'tools/musicxml-xsd/musicxml.xsd', file], {
      encoding: 'utf8',
    })
    expect(result.stderr).toContain('validates')
    expect(result.status).toBe(0)
  })

  it('declares parts with instruments and clefs', () => {
    expect(xml).toContain('<part-name>Flûte</part-name>')
    expect(xml).toContain('<instrument-sound>strings.viola</instrument-sound>')
    expect(xml).toMatch(/<part id="p\d+">\s*<measure number="1" id="m\d+">\s*<attributes>\s*<divisions>/)
    expect(xml).toMatch(/<sign>C<\/sign>\s*<line>3<\/line>/)
    expect(xml).toMatch(/<fifths>-3<\/fifths>\s*<mode>minor<\/mode>/)
  })

  it('uses divisions that fit triplets and sixteenths', () => {
    expect(computeDivisions(score)).toBe(12)
    expect(noteXml(headIds(score, CELLO, 1)[0])).toContain('<duration>4</duration>')
  })

  it('prints accidentals against the key and the measure', () => {
    const flute4 = headIds(score, FLUTE, 4)
    expect(noteXml(flute4[3])).toContain('<accidental>sharp</accidental>') // F#5
    expect(noteXml(flute4[5])).toContain('<accidental>natural</accidental>') // F5 after F#5
    expect(noteXml(flute4[2])).not.toContain('<accidental>') // Eb5 is in the key
    const cello4 = headIds(score, CELLO, 4)
    expect(noteXml(cello4[1])).toContain('<accidental>natural</accidental>') // B2 natural
    expect(noteXml(cello4[2])).not.toContain('<accidental>') // second B2 in the same measure
  })

  it('writes ties and the trill wavy line across the barline', () => {
    const [start] = headIds(score, FLUTE, 1)
    const [end] = headIds(score, FLUTE, 2)
    expect(noteXml(start)).toContain('<tie type="start"/>')
    expect(noteXml(start)).toContain('<trill-mark/>')
    expect(noteXml(start)).toContain('<wavy-line type="start" number="1"/>')
    expect(noteXml(end)).toContain('<tie type="stop"/>')
    expect(noteXml(end)).toContain('<wavy-line type="stop" number="1"/>')
    expect(noteXml(end)).not.toContain('<accidental>')
  })

  it('marks the trill auxiliary note when it leaves the key', () => {
    const [trill] = headIds(score, FLUTE, 3)
    expect(noteXml(trill)).toContain('<accidental-mark placement="above">natural</accidental-mark>')
  })

  it('writes triplets with slurs and beams', () => {
    const [first, second, third] = headIds(score, CELLO, 1)
    for (const id of [first, second, third]) {
      expect(noteXml(id)).toContain('<actual-notes>3</actual-notes>')
    }
    expect(noteXml(first)).toContain('<tuplet type="start" number="1" bracket="no"/>')
    expect(noteXml(third)).toContain('<tuplet type="stop" number="1"/>')
    expect(noteXml(first)).toMatch(/<slur type="start" number="1" id="s\d+"\/>/)
    expect(noteXml(third)).toContain('<slur type="stop" number="1"/>')
    expect(noteXml(first)).toContain('<beam number="1">begin</beam>')
    expect(noteXml(second)).toContain('<beam number="1">continue</beam>')
    expect(noteXml(third)).toContain('<beam number="1">end</beam>')
  })

  it('writes chords, tremolos, articulations and ornaments', () => {
    const [low, high] = headIds(score, VIOLA, 3)
    expect(noteXml(low)).toContain('<tremolo type="single">3</tremolo>')
    expect(noteXml(high)).toContain('<chord/>')
    expect(noteXml(high)).not.toContain('<tremolo')
    const flute4 = headIds(score, FLUTE, 4)
    expect(noteXml(flute4[0])).toContain('<staccato/>')
    expect(noteXml(flute4[6])).toMatch(/<accent\/>\s*<tenuto\/>/)
    expect(noteXml(headIds(score, FLUTE, 3)[1])).toContain('<mordent/>')
  })

  it('writes dynamics and hairpins with ids', () => {
    expect(xml).toMatch(/<direction placement="below" id="d\d+">\s*<direction-type>\s*<dynamics>\s*<p\/>/)
    expect(xml).toMatch(/<wedge type="crescendo" number="1" id="s\d+"\/>/)
    expect(xml).toContain('<wedge type="stop" number="1"/>')
  })

  it('adds the final barline once per part', () => {
    expect(xml.match(/<bar-style>light-heavy<\/bar-style>/g)).toHaveLength(4)
  })

  it('writes octave-transposing instruments at written pitch', () => {
    const bass = createScore({
      title: 'Cb',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 4, beatType: 4 },
      measureCount: 1,
    })
    const staff = addStaff(bass, 'contrabass')
    writeMeasure(bass, staff, 1, [note('E1', 'whole')])
    const out = toMusicXml(bass)
    expect(out).toMatch(/<step>E<\/step>\s*<octave>2<\/octave>/)
    expect(out).toContain('<octave-change>-1</octave-change>')
  })

  it('writes the jazz double bass as a plucked bass, an octave above its sound', () => {
    const bass = createScore({
      title: 'Jazz',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 4, beatType: 4 },
      measureCount: 1,
    })
    const staff = addStaff(bass, 'jazz_bass')
    writeMeasure(bass, staff, 1, [note('E1', 'whole')])
    const out = toMusicXml(bass)
    expect(out).toContain('<instrument-sound>pluck.bass.acoustic</instrument-sound>')
    expect(out).toContain('<midi-program>33</midi-program>')
    expect(out).toMatch(/<step>E<\/step>\s*<octave>2<\/octave>/)
    expect(out).toContain('<octave-change>-1</octave-change>')
  })

  it('writes whole-measure rests without a type', () => {
    const empty = createScore({
      title: 'E',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 3, beatType: 4 },
      measureCount: 1,
    })
    addStaff(empty, 'flute')
    expect(toMusicXml(empty)).toMatch(/<rest measure="yes"\/>\s*<duration>3<\/duration>\s*<voice>1<\/voice>\s*<\/note>/)
  })

  it('writes the encoding date only when asked', () => {
    expect(xml).not.toContain('<encoding-date>')
    expect(toMusicXml(score, { encodingDate: '2026-11-27' })).toContain('<encoding-date>2026-11-27</encoding-date>')
  })
})

describe('beams', () => {
  it('beams by beat and adds hooks for mixed values', () => {
    const s = createScore({
      title: 'B',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 2, beatType: 4 },
      measureCount: 1,
    })
    const staff = addStaff(s, 'flute')
    writeMeasure(s, staff, 1, [
      note('C5', 'eighth', { dots: 1 }),
      note('D5', '16th'),
      note('E5', '16th'),
      note('F5', '16th'),
      note('G5', '16th'),
      note('A5', '16th'),
    ])
    const events = staff.measures[0].events as NoteEvent[]
    const beams = computeBeams(events, s.measures[0])
    expect(events.map((e) => beams.get(e.id))).toEqual([
      ['begin'],
      ['end', 'backward hook'],
      ['begin', 'begin'],
      ['continue', 'continue'],
      ['continue', 'continue'],
      ['end', 'end'],
    ])
  })

  describe('piano', () => {
    const right = score.staves[PIANO_RIGHT]
    const left = score.staves[PIANO_LEFT]
    const part = xml.match(new RegExp(`<part id="${right.id}">[\\s\\S]*?</part>`))![0]

    it('writes the two hands as one part with a brace', () => {
      expect(xml.match(/<score-part /g)).toHaveLength(4)
      expect(xml).toContain(`<score-part id="${right.id}">\n      <part-name>Piano</part-name>`)
      expect(xml).not.toContain(`<part id="${left.id}">`)
      expect(part).toMatch(
        /<staves>2<\/staves>\s*<part-symbol>brace<\/part-symbol>\s*<clef number="1">\s*<sign>G<\/sign>\s*<line>2<\/line>\s*<\/clef>\s*<clef number="2">\s*<sign>F<\/sign>/,
      )
    })

    it('puts the left hand after a backup of one measure, on staff 2 and voice 5', () => {
      const measure = part.match(/<measure number="1"[\s\S]*?<\/measure>/)![0]
      expect(measure.match(/<backup>\s*<duration>48<\/duration>\s*<\/backup>/g)).toHaveLength(1)
      const [top, bottom] = measure.split('<backup>')
      expect(top).toContain(`<note id="${headIds(score, PIANO_RIGHT, 1)[0]}">`)
      expect(top).not.toContain('<staff>2</staff>')
      expect(bottom).toContain(`<note id="${headIds(score, PIANO_LEFT, 1)[0]}">`)
      expect(bottom).not.toContain('<staff>1</staff>')
      expect(noteXml(headIds(score, PIANO_LEFT, 1)[1])).toMatch(
        /<chord\/>[\s\S]*<voice>5<\/voice>[\s\S]*<staff>2<\/staff>/,
      )
      expect(noteXml(headIds(score, PIANO_RIGHT, 1)[0])).toMatch(/<voice>1<\/voice>[\s\S]*<staff>1<\/staff>/)
    })

    it('gives directions their staff, and the left hand its own span numbers', () => {
      expect(part).toMatch(/<dynamics>\s*<mp\/>\s*<\/dynamics>\s*<\/direction-type>\s*<staff>1<\/staff>/)
      expect(part).toMatch(/<dynamics>\s*<p\/>\s*<\/dynamics>\s*<\/direction-type>\s*<staff>2<\/staff>/)
      expect(part).toMatch(/<wedge type="crescendo" number="9" id="s\d+"\/>\s*<\/direction-type>\s*<staff>2<\/staff>/)
      expect(part).toMatch(/<slur type="start" number="1"/)
    })

    it('ties the left hand across the barline and prints the B natural', () => {
      expect(noteXml(headIds(score, PIANO_LEFT, 3)[0])).toContain('<tie type="start"/>')
      expect(noteXml(headIds(score, PIANO_LEFT, 4)[0])).toContain('<tie type="stop"/>')
      expect(noteXml(headIds(score, PIANO_LEFT, 2)[4])).toContain('<accidental>natural</accidental>')
    })
  })
})
