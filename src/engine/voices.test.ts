import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import { describe, expect, it } from 'vitest'
import { addInstrument, addStaff, createScore, note, rest, triplet, writeMeasure } from './build'
import { toMusicXml } from './export/musicxml'
import { fromMusicXml, type XmlDocument } from './import/musicxml'
import { frac } from './model/fraction'
import { formatPitch } from './model/pitch'
import type { Event, Score, Staff } from './model/types'
import { addArticulation } from './ops/addArticulation'
import { addDynamic } from './ops/addDynamic'
import { deleteSelection } from './ops/delete'
import { double } from './ops/double'
import {
  changeDuration,
  changeStaff,
  changeVoice,
  insertEvent,
  mergeStems,
  movePitches,
  setRestsHidden,
  splitStems,
  toggleTie,
} from './ops/manual'
import { setKeyTime } from './ops/setKeyTime'
import { writeEvents } from './ops/timeline'
import { transpose } from './ops/transpose'
import { scoreView } from './scoreView'
import { validateScore } from './validate'
import { measureOnsets, voiceEvents } from './voices'

const text = (events: Event[] | undefined) =>
  events?.map((event) => {
    const value = `${event.value}${'.'.repeat(event.dots)}`
    if (event.kind === 'rest') return event.fullMeasure ? 'Z' : `r/${value}`
    const tie = event.heads.some((head) => head.tieToNext) ? '~' : ''
    return `${event.heads.map((head) => formatPitch(head.pitch)).join('+')}${tie}/${value}`
  })

/** Voice `voice` (1-based) of each measure of a staff, as text; undefined where the measure lacks it. */
const voice = (staff: Staff, number: number) =>
  staff.measures.map((measure) => text(voiceEvents(measure, number - 1))?.join(' '))

/** A piano: melody in the right hand, an inner voice under it in measures 1–2. */
function piano(): { score: Score; right: Staff; left: Staff; viola: Staff } {
  const score = createScore({
    title: 'Voix',
    key: { fifths: 0, mode: 'major' },
    time: { beats: 4, beatType: 4 },
    measureCount: 3,
  })
  const [right, left] = addInstrument(score, 'piano')
  const viola = addStaff(score, 'viola')
  writeMeasure(score, right, 1, [note('E5', 'half'), note('D5', 'half')])
  writeMeasure(score, right, 2, [note('C5', 'whole')])
  writeMeasure(score, right, 1, [rest('quarter'), note('G4', 'quarter'), note('A4', 'half', { tie: true })], {
    voice: 2,
  })
  writeMeasure(score, right, 2, [note('A4', 'half'), note('G4', 'half')], { voice: 2 })
  return { score, right, left, viola }
}

const ids = (events: Event[] | undefined) =>
  (events ?? []).flatMap((event) => (event.kind === 'note' ? event.heads.map((head) => head.id) : [event.id]))

describe('several voices per staff', () => {
  it('validates each voice and refuses an empty last voice', () => {
    const { score, right } = piano()
    expect(validateScore(score)).toEqual([])
    voiceEvents(right.measures[0], 1)!.pop()
    expect(validateScore(score)).toContain(`${right.id} m1 voice 2 is not full`)
    right.measures[2].extraVoices = [[{ kind: 'rest', id: 'e999', value: 'whole', dots: 0, fullMeasure: true }]]
    expect(validateScore(score)).toContain(`${right.id} m3 ends with an empty voice`)
  })

  it('writes one voice without touching the others, and drops a voice left with rests only', () => {
    const { score, right } = piano()
    const events: Event[] = [{ kind: 'rest', id: 'e900', value: 'whole', dots: 0 }]
    writeEvents(score, right, 1, frac(0), events, 1)
    expect(voice(right, 1)).toEqual(['E5/half D5/half', 'C5/whole', 'Z'])
    // The tie of measure 1 would lead nowhere: it is removed.
    expect(voice(right, 2)).toEqual(['r/quarter G4/quarter A4/half', undefined, undefined])
    expect(validateScore(score)).toEqual([])
  })

  it('erases notes of the second voice, and whole measures with all their voices', () => {
    const { score, right } = piano()
    const inner = voiceEvents(right.measures[1], 1)!
    deleteSelection(score, { selection: { notes: ids(inner) } })
    expect(voice(right, 2)).toEqual(['r/quarter G4/quarter A4/half', undefined, undefined])
    deleteSelection(score, { selection: { staff: right.id, measures: { from: 1, to: 1 } } })
    expect(voice(right, 1)[0]).toBe('Z')
    expect(right.measures[0].extraVoices).toBeUndefined()
    expect(validateScore(score)).toEqual([])
  })

  it('transposes every voice of a measure range', () => {
    const { score, right } = piano()
    transpose(score, { selection: { staff: right.id, measures: { from: 2, to: 2 } }, interval: '2M' })
    expect(voice(right, 1)[1]).toBe('D5/whole')
    expect(voice(right, 2)[1]).toBe('B4/half A4/half')
    // The tie from measure 1 now leads to another pitch: export shows no tie, the view keeps "~".
    expect(validateScore(score)).toEqual([])
  })

  it('refits every voice to a new time signature', () => {
    const { score, right } = piano()
    setKeyTime(score, { measure: 3, time: { beats: 3, beatType: 4 } })
    writeMeasure(score, right, 3, [note('C4', 'half')], { voice: 2 })
    setKeyTime(score, { measure: 3, time: { beats: 2, beatType: 4 } })
    expect(voice(right, 2)[2]).toBe('C4/half')
    expect(validateScore(score)).toEqual([])
    // Measure 1 of the inner voice ends with a half note on beat 3: it no longer fits in 2/4.
    writeMeasure(score, right, 1, [note('E5', 'half')])
    expect(() => setKeyTime(score, { measure: 1, time: { beats: 2, beatType: 4 } })).toThrow(
      'Measure 1 (voice 2) of Piano main droite has notes that no longer fit',
    )
  })

  it('doubles each voice to the same voice of the target', () => {
    const { score, right, viola } = piano()
    double(score, { selection: { staff: right.id, measures: { from: 1, to: 2 } }, target: viola.id, octaves: -1 })
    expect(voice(viola, 1)).toEqual(['E4/half D4/half', 'C4/whole', 'Z'])
    expect(voice(viola, 2)).toEqual(['r/quarter G3/quarter A3~/half', 'A3/half G3/half', undefined])
    expect(validateScore(score)).toEqual([])
  })

  it('slurs each voice on its own', () => {
    const { score, right } = piano()
    addArticulation(score, {
      selection: { staff: right.id, measures: { from: 1, to: 2 } },
      articulation: 'slur',
      slurGroups: 'measure',
    })
    const slurs = score.spanners.flatMap((spanner) => (spanner.kind === 'slur' ? [[spanner.start, spanner.end]] : []))
    const melody = voiceEvents(right.measures[0], 0)!
    const inner = voiceEvents(right.measures[0], 1)!
    // Melody m1, inner voice m1 (from the G4: the rest is not slurred) and m2; the melody's m2 is one note.
    expect(slurs).toEqual([
      [melody[0].id, melody[1].id],
      [inner[1].id, inner[2].id],
      [voiceEvents(right.measures[1], 1)![0].id, voiceEvents(right.measures[1], 1)![1].id],
    ])
    // Removing the slurs of the inner voice leaves the melody's.
    addArticulation(score, { selection: { notes: [inner[1].id] }, articulation: 'slur', remove: true })
    expect(score.spanners.filter((spanner) => spanner.kind === 'slur')).toHaveLength(2)
  })

  it('places a dynamic where only the second voice has an onset', () => {
    const { score, right } = piano()
    // Beat 2 of measure 1: G4 of the inner voice; the melody holds E5.
    addDynamic(score, { staff: right.id, measure: 1, beat: 2, mark: 'p' })
    expect(measureOnsets(right.measures[0]).map((onset) => `${onset.n}/${onset.d}`)).toEqual(['0/1', '1/4', '1/2'])
    expect(validateScore(score)).toEqual([])
    const xml = toMusicXml(score)
    // Written in the second voice, after the backup, just before the G4.
    const inner = xml.slice(xml.indexOf('<backup>'))
    expect(inner.indexOf('<dynamics>')).toBeLessThan(inner.indexOf('<step>G</step>'))
  })

  it('moves, inserts, changes and ties notes of the second voice from the menu', () => {
    const { score, right } = piano()
    const inner = () => voiceEvents(right.measures[0], 1)!
    // The A4 tied into measure 2 moves with its tie.
    movePitches(score, { selection: { notes: [inner()[2].id] }, by: 'semitone', direction: 1 })
    expect(voice(right, 2).slice(0, 2)).toEqual(['r/quarter G4/quarter A#4~/half', 'A#4/half G4/half'])
    changeDuration(score, { selection: { notes: [inner()[1].id] }, change: { value: 'eighth' } })
    expect(voice(right, 2)[0]).toBe('r/quarter G4/eighth r/eighth A#4~/half')
    insertEvent(score, { selection: { notes: [inner()[1].id] }, where: 'after', rest: false, value: 'eighth' })
    expect(voice(right, 2)[0]).toBe('r/quarter G4/eighth G4/eighth A#4~/half')
    toggleTie(score, { selection: { notes: [inner()[1].id, inner()[2].id] } })
    expect(voice(right, 2)[0]).toBe('r/quarter G4~/eighth G4/eighth A#4~/half')
    expect(voice(right, 1)).toEqual(['E5/half D5/half', 'C5/whole', 'Z'])
    expect(validateScore(score)).toEqual([])
  })

  it('writes a note into a measure without the voice: the voice is created there', () => {
    const { score, right } = piano()
    const last = voiceEvents(right.measures[1], 1)!.at(-1)!
    insertEvent(score, {
      selection: { notes: [last.id] },
      where: 'after',
      rest: false,
      value: 'half',
      mode: 'overwrite',
    })
    expect(voice(right, 2)[2]).toBe('G4/half r/half')
    expect(voice(right, 1)[2]).toBe('Z')
    expect(validateScore(score)).toEqual([])
  })

  it('prints an accidental once per measure across the voices, in time order', () => {
    const score = createScore({
      title: 'Altérations',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 4, beatType: 4 },
      measureCount: 1,
    })
    const [right] = addInstrument(score, 'piano')
    // F#5 in voice 1 on beat 3, F#4 and then F#5 in voice 2 on beats 1 and 4.
    writeMeasure(score, right, 1, [note('A5', 'half'), note('F#5', 'half')])
    writeMeasure(score, right, 1, [note('F#4', 'half'), note('D5', 'quarter'), note('F#5', 'quarter')], { voice: 2 })
    const xml = toMusicXml(score)
    const notes = [...xml.matchAll(/<note id="[^"]+">([\s\S]*?)<\/note>/g)].map((m) => m[1])
    const sharp = (body: string) => body.includes('<accidental>sharp</accidental>')
    const pitched = notes.filter((body) => body.includes('<step>F</step>'))
    // Voice 1 F#5 (beat 3) shows its sharp; voice 2 F#4 (beat 1) shows its own; voice 2 F#5 (beat 4) does not.
    expect(pitched.map(sharp)).toEqual([true, true, false])
  })

  it('exports valid MusicXML and reads it back unchanged', (context) => {
    const { score, right } = piano()
    addDynamic(score, { staff: right.id, measure: 1, beat: 2, mark: 'p' })
    const xml = toMusicXml(score)
    const strip = (value: string) => value.replace(/ id="[^"]+"/g, '')
    const again = fromMusicXml(new DOMParser().parseFromString(xml, 'application/xml') as unknown as XmlDocument)
    expect(again.warnings).toEqual([])
    expect(strip(toMusicXml(again.score))).toBe(strip(xml))
    expect(scoreView(again.score)).toContain('m1: E5h D5h & zq !p!G4q A4h~ | m2: C5w & A4h G4h |')
    if (spawnSync('xmllint', ['--version']).status !== 0) context.skip()
    const file = join(mkdtempSync(join(tmpdir(), 'btm-')), 'voices.musicxml')
    writeFileSync(file, xml)
    const result = spawnSync('xmllint', ['--noout', '--nonet', '--schema', 'tools/musicxml-xsd/musicxml.xsd', file], {
      encoding: 'utf8',
    })
    expect(result.status).toBe(0)
  })

  it('moves notes to another voice, where it has rests', () => {
    const { score, right } = piano()
    const melody = ids(voiceEvents(right.measures[1], 0))
    const result = changeVoice(score, { selection: { notes: melody }, voice: 3 })
    // Measure 2: voice 1 left with a whole-measure rest, the C5 in voice 3, voice 2 as it was.
    expect(voice(right, 1)[1]).toBe('Z')
    expect(voice(right, 2)[1]).toBe('A4/half G4/half')
    expect(voice(right, 3)[1]).toBe('C5/whole')
    expect(result.moved).toEqual(melody)
    expect(validateScore(score)).toEqual([])
  })

  it('refuses a voice that has other notes at that place, and moves a tie chain whole', () => {
    const { score, right } = piano()
    const [, g4, a4] = voiceEvents(right.measures[0], 1)!
    // G4 on beat 2: voice 1 holds E5 there, a half note from beat 1.
    expect(() => changeVoice(score, { selection: { notes: ids([g4]) }, voice: 1 })).toThrow(
      'Impossible de passer ces notes dans la voix 1 (Piano main droite, mesure 1) : elle a déjà des notes',
    )
    // The A4 tied into measure 2 goes to voice 3 with the note it is tied to.
    changeVoice(score, { selection: { notes: ids([a4]) }, voice: 3 })
    expect(voice(right, 3).slice(0, 2)).toEqual(['r/half A4~/half', 'A4/half r/half'])
    expect(voice(right, 2).slice(0, 2)).toEqual(['r/quarter G4/quarter r/half', 'r/half G4/half'])
    expect(validateScore(score)).toEqual([])
  })

  it('moves notes to the other hand, in the first voice where they fit', () => {
    const { score, right, left } = piano()
    // The inner voice of the right hand, measure 2, goes to the empty left hand: its voice 1.
    const inner = ids(voiceEvents(right.measures[1], 1))
    const result = changeStaff(score, { selection: { notes: inner }, staff: left.id })
    expect(voice(left, 1)[1]).toBe('A4/half G4/half')
    // The A4 tied into measure 2 goes with the note it is tied to.
    expect(voice(left, 1)[0]).toBe('r/half A4~/half')
    expect(voice(right, 2).slice(0, 2)).toEqual(['r/quarter G4/quarter r/half', undefined])
    expect(voice(right, 1)[1]).toBe('C5/whole')
    expect(result.moved).toEqual(
      [...ids(voiceEvents(left.measures[0], 0)), ...inner].filter((id) => id.startsWith('n')),
    )
    expect(result.summary).toContain('voice 1')
    expect(validateScore(score)).toEqual([])
  })

  it('makes chords with the notes of the other hand, or takes another voice', () => {
    const { score, right, left } = piano()
    writeMeasure(score, left, 3, [note(['C3', 'E3'], 'half'), note('G2', 'half')])
    writeMeasure(score, right, 3, [note(['G3', 'E5'], 'half'), note('D5', 'quarter'), note('G3', 'quarter')])
    const [chord, , low] = voiceEvents(right.measures[2], 0)!
    const g3 = chord.kind === 'note' ? chord.heads.find((head) => formatPitch(head.pitch) === 'G3')!.id : ''
    // G3 of the chord joins C3–E3 in the left hand; the lone G3 on beat 4 needs voice 2 there.
    expect(changeStaff(score, { selection: { notes: [g3] }, staff: left.id }).merged).toBe(true)
    changeStaff(score, { selection: { notes: ids([low]) }, staff: left.id })
    expect(voice(left, 1)[2]).toBe('C3+E3+G3/half G2/half')
    expect(voice(left, 2)[2]).toBe('r/half r/quarter G3/quarter')
    expect(voice(right, 1)[2]).toBe('E5/half D5/quarter r/quarter')
    expect(validateScore(score)).toEqual([])
    // In a voice given by the user, or nowhere: refused, the score unchanged.
    const [e5, d5] = voiceEvents(right.measures[2], 0)!
    const before = JSON.stringify(score)
    // D5 on beat 3: voice 1 of the left hand holds G2 there, a half note.
    expect(() => changeStaff(score, { selection: { notes: ids([d5]) }, staff: left.id, voice: 1 })).toThrow(
      'Impossible de passer ces notes dans Piano main gauche, voix 1',
    )
    expect(JSON.stringify(score)).toBe(before)
    expect(() => changeStaff(score, { selection: { notes: ids([e5]) }, staff: right.id })).toThrow('déjà sur la portée')
  })

  it('splits the stems of a chord and merges them back', () => {
    const { score, viola } = piano()
    writeMeasure(score, viola, 3, [note(['C4', 'E4', 'G4'], 'half'), note(['D4', 'F4'], 'half')])
    const [first, second] = voiceEvents(viola.measures[2], 0)!
    splitStems(score, { selection: { notes: ids([first]) } })
    expect(voice(viola, 1)[2]).toBe('G4/half D4+F4/half')
    expect(voice(viola, 2)[2]).toBe('C4+E4/half r/half')
    // One head of a chord: that head goes, to the voice chosen.
    const f4 = second.kind === 'note' ? second.heads[1] : undefined
    changeVoice(score, { selection: { notes: [f4!.id] }, voice: 2 })
    expect(voice(viola, 1)[2]).toBe('G4/half D4/half')
    expect(voice(viola, 2)[2]).toBe('C4+E4/half F4/half')
    // Merging from voice 1 takes in the notes of the other voices with the same values.
    const result = mergeStems(score, { selection: { staff: viola.id, measures: { from: 3, to: 3 } } })
    expect(result.merged).toBe(true)
    expect(voice(viola, 1)[2]).toBe('C4+E4+G4/half D4+F4/half')
    expect(viola.measures[2].extraVoices).toBeUndefined()
    expect(validateScore(score)).toEqual([])
    expect(() => mergeStems(score, { selection: { notes: ids([first]) } })).toThrow('Rien à fusionner')
    expect(() => splitStems(score, { selection: { notes: [voiceEvents(viola.measures[1], 0)![0].id] } })).toThrow()
  })

  it('takes the whole tuplet along, its other notes as rests', () => {
    const { score, viola } = piano()
    writeMeasure(score, viola, 3, [
      triplet([note('C4', 'quarter'), note('D4', 'quarter'), note('E4', 'quarter')]),
      note('F4', 'half'),
    ])
    const [, d4] = voiceEvents(viola.measures[2], 0)!
    changeVoice(score, { selection: { notes: ids([d4]) }, voice: 2 })
    expect(voice(viola, 1)[2]).toBe('C4/quarter r/quarter E4/quarter F4/half')
    expect(voice(viola, 2)[2]).toBe('r/quarter D4/quarter r/quarter r/half')
    expect(
      voiceEvents(viola.measures[2], 1)!
        .slice(0, 3)
        .every((event) => event.tuplet?.actual === 3),
    ).toBe(true)
    expect(validateScore(score)).toEqual([])
    // Back to voice 1: the rest there takes the note again, and voice 2 disappears.
    changeVoice(score, { selection: { notes: ids([d4]) }, voice: 1 })
    expect(voice(viola, 1)[2]).toBe('C4/quarter D4/quarter E4/quarter F4/half')
    expect(viola.measures[2].extraVoices).toBeUndefined()
    expect(validateScore(score)).toEqual([])
  })

  it('hides the rests a voice 2 to 4 does not need, by default', () => {
    const { score, viola } = piano()
    const quarter = (id: string, step: 'C' | 'E'): Event => ({
      kind: 'note',
      id,
      value: 'quarter',
      dots: 0,
      heads: [{ id: `n${id}`, pitch: { step, alter: 0, octave: 4 }, tieToNext: false }],
      articulations: [],
    })
    // Voice 3 on beat 2: the rest before the note places it, the rests after it are hidden, and so is
    // voice 2, created empty in between.
    writeEvents(score, viola, 0, frac(1, 4), [quarter('e901', 'C')], 2)
    expect(scoreView(score)).toContain('m1: Z & X & zq C4q xh')
    // A note after the hidden rests: the rest before it is shown again.
    writeEvents(score, viola, 0, frac(3, 4), [quarter('e902', 'E')], 2)
    expect(scoreView(score)).toContain('m1: Z & X & zq C4q zq E4q')
    // Its last note deleted: the rests left after the first note are hidden.
    deleteSelection(score, { selection: { notes: ['ne902'] } })
    expect(scoreView(score)).toContain('m1: Z & X & zq C4q xq xq')
    expect(validateScore(score)).toEqual([])

    // A note moved to voice 3 by the menu: the rest after it there is hidden, the rest it leaves in
    // voice 1 stays printed.
    const { score: other, right } = piano()
    const [e5] = voiceEvents(right.measures[0], 0)!
    changeVoice(other, { selection: { notes: ids([e5]) }, voice: 3 })
    expect(scoreView(other)).toContain('m1: zh D5h & zq G4q A4h~ & E5h xh')
    expect(validateScore(other)).toEqual([])
  })

  it('shows a hidden rest of voice 1 again once no other voice attacks a note in it (André, 11 Dec.)', () => {
    // As a MIDI take writes it: the melody's last eighth (G5) in voice 2, over a hidden rest of voice 1.
    const score = createScore({
      title: 'Prise',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 4, beatType: 4 },
      measureCount: 1,
    })
    const [right] = addInstrument(score, 'piano')
    writeMeasure(score, right, 1, [
      note('B4', 'half'),
      note('A4', 'quarter'),
      note('F#5', 'eighth'),
      rest('eighth', 0, { hidden: true }),
    ])
    writeMeasure(
      score,
      right,
      1,
      [note('C4', 'half'), note('E4', 'quarter', { tie: true }), note('E4', 'eighth'), note('G5', 'eighth')],
      { voice: 2 },
    )
    expect(scoreView(score)).toContain('m1: B4h A4q F#5e xe & C4h E4q~ E4e G5e')
    // Rewriting voice 2 keeps the hidden rest while G5 is there…
    const g5 = voiceEvents(right.measures[0], 1)!.at(-1)!
    writeEvents(
      score,
      right,
      0,
      frac(0),
      [{ ...structuredClone(voiceEvents(right.measures[0], 1)![0]), id: 'e901' }],
      1,
    )
    expect(scoreView(score)).toContain('F#5e xe & C4h')
    // …and shows it once G5 is gone.
    deleteSelection(score, { selection: { notes: ids([g5]) } })
    expect(scoreView(score)).toContain('m1: B4h A4q F#5e ze & C4h E4q~ E4e xe')
    expect(validateScore(score)).toEqual([])
  })

  it('hides rests: print-object="no" in the file, "x" in the view, shown before a written note, read back', () => {
    const { score, right } = piano()
    // A range takes the rests of voices 2 to 4 only.
    setRestsHidden(score, { selection: { staff: right.id, measures: { from: 1, to: 1 } }, hidden: true })
    const [hiddenRest] = voiceEvents(right.measures[0], 1)!
    expect(hiddenRest).toMatchObject({ kind: 'rest', hidden: true })
    expect(toMusicXml(score)).toContain(`<note id="${hiddenRest.id}" print-object="no">`)
    expect(toMusicXml(score, { showHidden: true })).not.toContain('print-object')
    expect(scoreView(score)).toContain('m1: E5h D5h & xq G4q A4h~')
    expect(scoreView(score)).toContain('"x" is a hidden rest')

    const again = fromMusicXml(
      new DOMParser().parseFromString(toMusicXml(score), 'application/xml') as unknown as XmlDocument,
    ).score
    expect(scoreView(again)).toContain('m1: E5h D5h & xq G4q A4h~')

    // A note written in the hidden rest: what is left of it places the note, and is shown.
    writeEvents(
      score,
      right,
      0,
      frac(1, 8),
      [
        {
          kind: 'note',
          id: 'e901',
          value: 'eighth',
          dots: 0,
          heads: [{ id: 'n901', pitch: { step: 'C', alter: 0, octave: 4 }, tieToNext: false }],
          articulations: [],
        },
      ],
      1,
    )
    const [left] = voiceEvents(right.measures[0], 1)!
    expect(left).toMatchObject({ kind: 'rest', value: 'eighth' })
    expect(left).not.toHaveProperty('hidden')

    // Hidden, then shown again by id.
    setRestsHidden(score, { selection: { notes: [left.id] }, hidden: true })
    expect(voiceEvents(right.measures[0], 1)![0]).toMatchObject({ hidden: true })
    setRestsHidden(score, { selection: { notes: [left.id] }, hidden: false })
    expect(voiceEvents(right.measures[0], 1)![0]).not.toHaveProperty('hidden')
    expect(() =>
      setRestsHidden(score, { selection: { notes: ids([voiceEvents(right.measures[1], 0)![0]]) }, hidden: true }),
    ).toThrow('aucun silence')
    expect(validateScore(score)).toEqual([])
  })

  it('reads the gaps of a second voice (rests deleted in MuseScore) as hidden rests', () => {
    const xml = toMusicXml(piano().score).replace(
      /(<note id="[^"]+">\s*<rest\/>\s*<duration>(\d+)<\/duration>\s*<voice>2<\/voice>[\s\S]*?<\/note>)/,
      (_, _note, duration) => `<forward><duration>${duration}</duration><voice>2</voice></forward>`,
    )
    expect(xml).toContain('<forward>')
    const { score } = fromMusicXml(new DOMParser().parseFromString(xml, 'application/xml') as unknown as XmlDocument)
    expect(scoreView(score)).toContain('m1: E5h D5h & xq G4q A4h~')
  })
})
