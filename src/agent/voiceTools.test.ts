import { describe, expect, it } from 'vitest'
import { addInstrument, createScore, note, rest, writeMeasure } from '../engine/build'
import { performance } from '../engine/capture/performance'
import { formatPitch } from '../engine/model/pitch'
import type { Event, Score, Staff } from '../engine/model/types'
import { addCapture } from '../engine/ops/captures'
import { validateScore } from '../engine/validate'
import { voiceEvents } from '../engine/voices'
import { findTool, toolSpecs } from './tools'

const text = (events: Event[] | undefined) =>
  events
    ?.map((event) => {
      if (event.kind === 'rest') return event.fullMeasure ? 'R' : `r/${event.value}`
      const tie = event.heads.some((head) => head.tieToNext) ? '~' : ''
      return `${event.heads.map((head) => formatPitch(head.pitch)).join('+')}${tie}/${event.value}`
    })
    .join(' ')

/** Voice `number` (1-based) of each measure, as text; undefined where the measure lacks it. */
const voice = (staff: Staff, number: number) => staff.measures.map((measure) => text(voiceEvents(measure, number - 1)))

/** A piano whose right hand has a melody in measures 1–2. */
function piano(): { score: Score; right: Staff } {
  const score = createScore({
    title: 'Voix',
    key: { fifths: 0, mode: 'major' },
    time: { beats: 4, beatType: 4 },
    measureCount: 2,
  })
  const [right] = addInstrument(score, 'piano')
  writeMeasure(score, right, 1, [note('E5', 'half'), note('D5', 'half')])
  writeMeasure(score, right, 2, [note('C5', 'whole')])
  return { score, right }
}

/** Runs a tool as the agent loop does: arguments parsed by its Zod schema first. */
function call(score: Score, name: string, input: unknown) {
  const tool = findTool(name)!
  const result = tool.run(score, tool.schema.parse(input))
  expect(validateScore(score)).toEqual([])
  return result
}

describe('agent tools and voices', () => {
  it('ask the model for the voice of the writing tools without making it optional', () => {
    for (const name of ['insert_notes', 'insert_pattern', 'insert_capture']) {
      const schema = toolSpecs().find((spec) => spec.name === name)!.inputSchema as { required: string[] }
      expect(schema.required, name).toContain('voice')
    }
  })

  it('write voice 1 when the call omits the voice', () => {
    const { score, right } = piano()
    call(score, 'insert_notes', { staff: right.id, measure: 1, notes: [{ pitch: 'G5', duration: 'half' }] })
    expect(voice(right, 1)).toEqual(['G5/half D5/half', 'C5/whole'])
    expect(voice(right, 2)).toEqual([undefined, undefined])
  })

  it('refuse to erase notes it does not write again, until they are deleted or moved', () => {
    const { score, right } = piano()
    const before = structuredClone(score)
    // A whole note over E5 D5: E5 gives way to G5 at its place, D5 would vanish.
    expect(() =>
      call(score, 'insert_notes', { staff: right.id, measure: 1, notes: [{ pitch: 'G5', duration: 'whole' }] }),
    ).toThrow(
      /Nothing written: this would erase notes of Piano main droite that are not written again: D5 n\d+ \(m\. 1, beat 3\)/,
    )
    expect(score.staves).toEqual(before.staves)
    // The same pitch rewritten, or the note deleted first: written.
    call(score, 'insert_notes', { staff: right.id, measure: 1, notes: [{ chord: ['G5', 'D5'], duration: 'whole' }] })
    expect(voice(right, 1)).toEqual(['G5+D5/whole', 'C5/whole'])
    const ids = right.measures[1].events.flatMap((event) => (event.kind === 'note' ? event.heads.map((h) => h.id) : []))
    call(score, 'delete', { selection: { notes: ids } })
    call(score, 'insert_notes', { staff: right.id, measure: 2, beat: 3, notes: [{ pitch: 'A4', duration: 'half' }] })
    expect(voice(right, 1)[1]).toBe('r/half A4/half')
  })

  it('refuse a write that changes the order of the notes, even after deleting them, until the user confirms', () => {
    // M. 12 of André's ballad: E♭5 tied into beat 4 is the same sound, the notes starting there are B4 then E♭5.
    const { score, right } = piano()
    writeMeasure(score, right, 1, [
      note('E5', 'half'),
      note('Eb5', 'quarter', { tie: true }),
      note('Eb5', '16th'),
      note('B4', '16th'),
      note('Eb5', 'eighth'),
    ])
    const origin = structuredClone(score)
    const context = { origin, confirmed: false }
    const run = (input: unknown, ctx = context) => {
      const tool = findTool('insert_notes')!
      return tool.run(score, tool.schema.parse(input), ctx)
    }
    const beat4 = (pitches: string[]) => ({
      staff: right.id,
      measure: 1,
      beat: 4,
      notes: pitches.map((pitch) => ({ pitch, duration: 'eighth', tuplet: { actual: 3, normal: 2 } })),
    })
    expect(() => run(beat4(['F4', 'Eb5', 'B4']))).toThrow(
      /the notes would no longer come in the same order .*before B4 \(m\. 1, beat 4\.25\), Eb5 \(m\. 1, beat 4\.5\); after Eb5 \(m\. 1, beat 4\.33\), B4/,
    )
    // Deleting them first does not get round it: the order is the one before the command.
    const ids = right.measures[0].events
      .slice(2)
      .flatMap((event) => (event.kind === 'note' ? event.heads.map((h) => h.id) : []))
    call(score, 'delete', { selection: { notes: ids } })
    expect(() => run(beat4(['F4', 'Eb5', 'B4']))).toThrow(/same order/)
    // Kept in order: written. A corrected pitch is not a change of order either.
    run(beat4(['F4', 'B4', 'Eb5']))
    run(beat4(['F4', 'C5', 'Eb5']))
    expect(voice(right, 1)[0]).toBe('E5/half Eb5/quarter F4/eighth C5/eighth Eb5/eighth')
    // After a question answered by the user, a reorder goes through.
    run(beat4(['F4', 'Eb5', 'C5']), { origin, confirmed: true })
    expect(voice(right, 1)[0]).toBe('E5/half Eb5/quarter F4/eighth Eb5/eighth C5/eighth')
  })

  it('hold a chord of the lower voice over a melody note once the note has moved to the upper voice', () => {
    // Measure 11 of André's ballad: a melody note left in the lower voice under a hidden rest of the upper one.
    const { score, right } = piano()
    writeMeasure(score, right, 1, [note('E5', 'half'), note('D5', 'quarter'), note('F5', 'eighth'), rest('eighth')])
    writeMeasure(
      score,
      right,
      1,
      [note('C4', 'half'), note('A3', 'quarter'), note('B3', 'eighth'), note('G5', 'eighth')],
      {
        voice: 2,
      },
    )
    const hold = { staff: right.id, measure: 1, beat: 4, voice: 2, notes: [{ pitch: 'B3', duration: 'quarter' }] }
    expect(() => call(score, 'insert_notes', hold)).toThrow(/G5 n\d+ \(m\. 1, beat 4\.5\)/)
    call(score, 'insert_notes', {
      staff: right.id,
      measure: 1,
      beat: 4.5,
      voice: 1,
      notes: [{ pitch: 'G5', duration: 'eighth' }],
    })
    call(score, 'insert_notes', hold)
    expect(voice(right, 1)[0]).toBe('E5/half D5/quarter F5/eighth G5/eighth')
    expect(voice(right, 2)[0]).toBe('C4/half A3/quarter B3/quarter')
  })

  it('write a second voice under the melody, leaving the melody as it is', () => {
    const { score, right } = piano()
    const result = call(score, 'insert_notes', {
      staff: right.id,
      measure: 1,
      voice: 2,
      notes: [
        { pitch: 'C4', duration: 'half' },
        { pitch: 'B3', duration: 'half' },
      ],
    })
    expect(voice(right, 1)).toEqual(['E5/half D5/half', 'C5/whole'])
    expect(voice(right, 2)).toEqual(['C4/half B3/half', undefined])
    expect(result.summary).toMatch(/"Piano main droite", voice 2, measures 1–1: C4 B3/)
    // Rewriting voice 2 overwrites it only; the voice disappears when only rests are left.
    call(score, 'insert_notes', { staff: right.id, measure: 1, voice: 2, notes: [{ rest: true, duration: 'whole' }] })
    expect(right.measures[0].extraVoices).toBeUndefined()
    expect(voice(right, 1)).toEqual(['E5/half D5/half', 'C5/whole'])
  })

  it('refuse a voice that does not exist', () => {
    const { score, right } = piano()
    const input = { staff: right.id, measure: 1, voice: 5, notes: [{ pitch: 'C4', duration: 'whole' }] }
    expect(() => call(score, 'insert_notes', input)).toThrow('Voice 5 does not exist: a staff has voices 1 to 4')
  })

  it('repeat a pattern in a second voice', () => {
    const { score, right } = piano()
    call(score, 'insert_pattern', {
      staff: right.id,
      measures: { from: 1, to: 2 },
      pitches: ['C4', 'G4'],
      rhythm: 'quarter',
      voice: 2,
    })
    expect(voice(right, 2)).toEqual([
      'C4/quarter G4/quarter C4/quarter G4/quarter',
      'C4/quarter G4/quarter C4/quarter G4/quarter',
    ])
    expect(voice(right, 1)).toEqual(['E5/half D5/half', 'C5/whole'])
  })

  it('draw the trill line of a tied note along its own voice', () => {
    const { score, right } = piano()
    call(score, 'insert_notes', {
      staff: right.id,
      measure: 1,
      voice: 2,
      notes: [
        { pitch: 'G4', duration: 'whole', tie: true, ornament: { type: 'trill' } },
        { pitch: 'G4', duration: 'whole' },
      ],
    })
    const [first] = voiceEvents(right.measures[0], 1)!
    const [last] = voiceEvents(right.measures[1], 1)!
    expect(first.kind === 'note' && first.ornament).toEqual({ type: 'trill', lineEnd: last.id })
    // add_ornament on the measures: the melody gets a trill too, and voice 2 keeps its line.
    call(score, 'add_ornament', { selection: { staff: right.id, measures: { from: 1, to: 2 } }, ornament: 'trill' })
    const melody = voiceEvents(right.measures[0], 0)!
    expect(melody.every((event) => event.kind === 'note' && event.ornament?.type === 'trill')).toBe(true)
    expect(first.kind === 'note' && first.ornament).toEqual({ type: 'trill', lineEnd: last.id })
  })

  it('write a capture in a second voice, with "chords" keeping the lowest notes', () => {
    const { score, right } = piano()
    addCapture(score, performance('<C4 E4>h <B3 D4>h'))
    call(score, 'insert_capture', {
      capture: 'c1',
      staff: right.id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'bottom',
      voice: 2,
    })
    expect(voice(right, 2)[0]).toBe('C4/half B3/half')
    expect(voice(right, 1)[0]).toBe('E5/half D5/half')
  })

  it('apply a rhythm to the notes of one voice', () => {
    const { score, right } = piano()
    call(score, 'insert_notes', {
      staff: right.id,
      measure: 1,
      voice: 2,
      notes: [
        { pitch: 'C4', duration: 'half' },
        { pitch: 'B3', duration: 'half' },
      ],
    })
    addCapture(score, performance('xq xq', { taps: true }))
    // A range applies to voice 1 unless told otherwise.
    const result = call(score, 'apply_rhythm', {
      capture: 'c1',
      selection: { staff: right.id, measures: { from: 1, to: 1 } },
      grid: 'auto',
      voice: 2,
    })
    expect(voice(right, 2)[0]).toBe('C4/quarter B3/quarter C4/quarter B3/quarter')
    expect(voice(right, 1)[0]).toBe('E5/half D5/half')
    expect(result.summary).toMatch(/"Piano main droite", voice 2, measures 1–1/)
    // Note ids: their own voice, without giving it.
    const inner = voiceEvents(right.measures[0], 1)!.slice(0, 2)
    const again = call(score, 'apply_rhythm', {
      capture: 'c1',
      selection: { notes: inner.map((event) => event.id) },
      grid: 'auto',
    })
    expect(again.summary).toMatch(/"Piano main droite", voice 2/)
    expect(voice(right, 1)[0]).toBe('E5/half D5/half')
    // Notes of two voices at once are refused.
    const both = [voiceEvents(right.measures[0], 0)![0].id, voiceEvents(right.measures[0], 1)![0].id]
    expect(() => call(score, 'apply_rhythm', { capture: 'c1', selection: { notes: both }, grid: 'auto' })).toThrow(
      'The selected notes are in voices 1 and 2',
    )
  })

  it('point to the voice that has notes when the one given is empty', () => {
    const { score, right } = piano()
    writeMeasure(score, right, 1, [note('C4', 'whole')], { voice: 2 })
    // Voice 1 empty in measure 2, voice 2 there: write voice 2 notes only.
    writeMeasure(score, right, 2, [note('B3', 'whole')], { voice: 2 })
    writeMeasure(score, right, 1, [rest('whole')])
    writeMeasure(score, right, 2, [rest('whole')])
    addCapture(score, performance('xq xq', { taps: true }))
    expect(() =>
      call(score, 'apply_rhythm', {
        capture: 'c1',
        selection: { staff: right.id, measures: { from: 1, to: 2 } },
        grid: 'auto',
      }),
    ).toThrow('(voice 2 has notes there: pass voice 2)')
  })
})

describe('set_voice', () => {
  it('moves notes to another voice at their place', () => {
    const { score, right } = piano()
    const id = right.measures[0].events[1].kind === 'note' ? right.measures[0].events[1].heads[0].id : ''
    call(score, 'set_voice', { notes: [id], voice: 2 })
    expect(voice(right, 1)[0]).toBe('E5/half r/half')
    expect(voice(right, 2)[0]).toBe('r/half D5/half')
  })

  it('explains in English why notes cannot move', () => {
    const { score } = piano()
    expect(() => call(score, 'set_voice', { notes: ['n999'], voice: 2 })).toThrow(
      /^Could not move these notes to voice 2 \(message for the user: .+\)\. Move fewer notes/,
    )
  })

  it('rewrites the measures in two voices with others: the line above, the chords below', () => {
    const { score, right } = piano()
    // « Test O & F »: the melody spread over chords of voice 1 and notes of voice 2.
    writeMeasure(score, right, 1, [note(['C4', 'E5'], 'half'), note('F5', 'quarter'), note('G5', 'quarter')])
    writeMeasure(score, right, 1, [rest('half'), note('A4', 'half')], { voice: 2 })
    const events = right.measures[0].events
    const heads = events.flatMap((event) => (event.kind === 'note' ? event.heads : []))
    const line = heads.filter((head) => ['E5', 'F5', 'G5'].includes(formatPitch(head.pitch))).map((head) => head.id)
    const result = call(score, 'set_voice', { notes: line, voice: 1, others: 2 })
    expect(voice(right, 1)).toEqual(['E5/half F5/quarter G5/quarter', 'C5/whole'])
    expect(voice(right, 2)[0]).toBe('C4/half A4/half')
    expect(result.summary).toMatch(/3 note\(s\) in voice 1, 2 other note\(s\) in voice 2/)
  })
})

describe('change_staff', () => {
  it('moves notes to the other hand, and explains in English when they do not fit', () => {
    const { score, right } = piano()
    const left = score.staves[1]
    const id = right.measures[0].events[1].kind === 'note' ? right.measures[0].events[1].heads[0].id : ''
    const result = call(score, 'change_staff', { notes: [id], staff: left.id })
    expect(voice(right, 1)[0]).toBe('E5/half r/half')
    expect(voice(left, 1)[0]).toBe('r/half D5/half')
    expect(result.summary).toMatch(/Moved 1 note head\(s\) to p\d+ "Piano main gauche", voice 1/)
    expect(validateScore(score)).toEqual([])
    expect(() => call(score, 'change_staff', { notes: [id], staff: left.id })).toThrow(
      /^Could not move these notes to staff .+ \(message for the user: .+déjà sur la portée.+\)\./,
    )
  })
})

describe('insert_capture after the user chose a time', () => {
  const free = (context: Parameters<NonNullable<ReturnType<typeof findTool>>['run']>[2]) => {
    const score = createScore({
      title: 'Libre',
      key: { fifths: 0, mode: 'major' },
      time: { beats: 4, beatType: 4 },
      measureCount: 1,
    })
    const [right] = addInstrument(score, 'piano')
    addCapture(score, performance('C4q D4q E4q F4q G4h G4h'))
    const tool = findTool('insert_capture')!
    const input = tool.schema.parse({
      capture: 'c1',
      staff: right.id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      chords: 'split',
      voice: 1,
      time: 'cadenza',
    })
    return () => tool.run(score, input, context)
  }
  const origin = createScore({
    title: '',
    key: { fifths: 0, mode: 'major' },
    time: { beats: 4, beatType: 4 },
    measureCount: 1,
  })

  it('refuses free measures once the user chose a time, unless the command or an answer asks for them', () => {
    expect(free({ origin, confirmed: true, command: 'Transcrit', answers: ['4/4 (noire ≈ 115)'] })).toThrow(
      /The user chose a time \("4\/4 \(noire ≈ 115\)"\): write the capture in that time, without time "cadenza"/,
    )
    expect(
      free({ origin, confirmed: true, command: 'Transcrit en rubato', answers: ['4/4 (noire ≈ 115)'] }),
    ).not.toThrow()
    expect(free({ origin, confirmed: true, command: 'Transcrit', answers: ['mesures libres'] })).not.toThrow()
    expect(free({ origin, confirmed: false, command: 'Transcrit', answers: [] })).not.toThrow()
  })
})
