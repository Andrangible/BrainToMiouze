/**
 * MusicXML 4.0 (partwise) export. Used both for MuseScore Studio and for on-screen rendering with
 * Verovio, which keeps the `id` attributes: model ids end up in the SVG.
 */
import { onsets } from '../measure'
import { beamCount, beatLength, eventLength, measureLength } from '../model/duration'
import { add, compare, div, equals, type Fraction, frac, lcm, mul, ZERO } from '../model/fraction'
import { getInstrument } from '../model/instruments'
import { diatonicStepAbove, keyAlter, samePitch, transposeOctaves } from '../model/pitch'
import type {
  Articulation,
  Clef,
  Event,
  Id,
  MeasureInfo,
  NoteEvent,
  NoteHead,
  Pitch,
  Score,
  Spanner,
  Staff,
} from '../model/types'
import { XmlWriter } from './xml'

export interface MusicXmlOptions {
  /** ISO date written in `<encoding-date>`; omitted when absent (keeps output deterministic). */
  encodingDate?: string
}

const CLEFS: Record<Clef, { sign: string; line: number }> = {
  treble: { sign: 'G', line: 2 },
  bass: { sign: 'F', line: 4 },
  alto: { sign: 'C', line: 3 },
  tenor: { sign: 'C', line: 4 },
}

const ACCIDENTALS: Record<number, string> = {
  [-2]: 'flat-flat',
  [-1]: 'flat',
  0: 'natural',
  1: 'sharp',
  2: 'double-sharp',
}

const ARTICULATIONS: Record<Articulation, { tag: string; attributes?: Record<string, string> }> = {
  staccato: { tag: 'staccato' },
  staccatissimo: { tag: 'staccatissimo' },
  accent: { tag: 'accent' },
  marcato: { tag: 'strong-accent', attributes: { type: 'up' } },
  tenuto: { tag: 'tenuto' },
}

type BeamType = 'begin' | 'continue' | 'end' | 'forward hook' | 'backward hook'

interface SpanMark {
  type: 'start' | 'stop'
  number: number
  id?: Id
}

/** Everything computed for one staff before writing it. */
interface StaffContext {
  staff: Staff
  writtenShift: number
  /** Note heads that end a tie. */
  tieStops: Set<Id>
  /** Note heads that start a tie (only when the next event has the same pitch). */
  tieStarts: Set<Id>
  slurs: Map<Id, SpanMark[]>
  wavyLineStops: Map<Id, number>
  wavyLineStarts: Map<Id, number>
  /** Per measure index: hairpin marks and their offsets. */
  wedges: Map<number, { offset: Fraction; mark: SpanMark; kind: 'crescendo' | 'diminuendo' }[]>
}

/**
 * Assigns MusicXML `number` attributes (1..16) to overlapping spans, reusing numbers once a span ends.
 * `start` and `end` are comparable positions.
 */
function allocateNumbers<T>(spans: T[], start: (span: T) => number, end: (span: T) => number): Map<T, number> {
  const result = new Map<T, number>()
  const active: { end: number; number: number }[] = []
  for (const span of [...spans].sort((a, b) => start(a) - start(b))) {
    for (let i = active.length - 1; i >= 0; i--) if (active[i].end < start(span)) active.splice(i, 1)
    let number = 1
    while (active.some((entry) => entry.number === number)) number += 1
    active.push({ end: end(span), number })
    result.set(span, number)
  }
  return result
}

function pushMark<K>(map: Map<K, SpanMark[]>, key: K, mark: SpanMark): void {
  const list = map.get(key) ?? []
  list.push(mark)
  map.set(key, list)
}

function buildStaffContext(score: Score, staff: Staff): StaffContext {
  const flat: Event[] = staff.measures.flatMap((measure) => measure.events)
  const indexOf = new Map(flat.map((event, index) => [event.id, index]))

  const tieStops = new Set<Id>()
  const tieStarts = new Set<Id>()
  flat.forEach((event, index) => {
    if (event.kind !== 'note') return
    const next = flat[index + 1]
    for (const head of event.heads) {
      if (!head.tieToNext || next?.kind !== 'note') continue
      const target = next.heads.find((candidate) => samePitch(candidate.pitch, head.pitch))
      if (!target) continue
      tieStarts.add(head.id)
      tieStops.add(target.id)
    }
  })

  const position = (id: Id): number => {
    const index = indexOf.get(id)
    if (index === undefined) throw new Error(`Spanner refers to event ${id}, not found in ${staff.name}`)
    return index
  }

  const staffSpanners = score.spanners.filter((spanner) => spanner.staffId === staff.id)
  const slurSpans = staffSpanners.filter((s): s is Extract<Spanner, { kind: 'slur' }> => s.kind === 'slur')
  const slurNumbers = allocateNumbers(
    slurSpans,
    (s) => position(s.start),
    (s) => position(s.end),
  )
  const slurs = new Map<Id, SpanMark[]>()
  for (const slur of slurSpans) {
    const number = slurNumbers.get(slur)!
    pushMark(slurs, slur.start, { type: 'start', number, id: slur.id })
    pushMark(slurs, slur.end, { type: 'stop', number })
  }

  const trills = flat.filter(
    (e): e is NoteEvent => e.kind === 'note' && e.ornament?.type === 'trill' && !!e.ornament.lineEnd,
  )
  const lineEnd = (event: NoteEvent): Id => (event.ornament as { lineEnd: Id }).lineEnd
  const trillNumbers = allocateNumbers(
    trills,
    (e) => position(e.id),
    (e) => position(lineEnd(e)),
  )
  const wavyLineStarts = new Map<Id, number>()
  const wavyLineStops = new Map<Id, number>()
  for (const trill of trills) {
    wavyLineStarts.set(trill.id, trillNumbers.get(trill)!)
    wavyLineStops.set(lineEnd(trill), trillNumbers.get(trill)!)
  }

  const measureStarts: Fraction[] = []
  score.measures.reduce((start, info) => {
    measureStarts.push(start)
    return add(start, measureLength(info.time))
  }, ZERO)
  const absolute = (anchor: { measure: number; offset: Fraction }): number => {
    const value = add(measureStarts[anchor.measure], anchor.offset)
    return value.n / value.d
  }
  const hairpins = staffSpanners.filter((s): s is Extract<Spanner, { kind: 'hairpin' }> => s.kind === 'hairpin')
  const wedgeNumbers = allocateNumbers(
    hairpins,
    (h) => absolute(h.start),
    (h) => absolute(h.end),
  )
  const wedges: StaffContext['wedges'] = new Map()
  for (const hairpin of hairpins) {
    const number = wedgeNumbers.get(hairpin)!
    const push = (measure: number, entry: { offset: Fraction; mark: SpanMark; kind: typeof hairpin.type }) => {
      const list = wedges.get(measure) ?? []
      list.push(entry)
      wedges.set(measure, list)
    }
    push(hairpin.start.measure, {
      offset: hairpin.start.offset,
      mark: { type: 'start', number, id: hairpin.id },
      kind: hairpin.type,
    })
    push(hairpin.end.measure, { offset: hairpin.end.offset, mark: { type: 'stop', number }, kind: hairpin.type })
  }

  return {
    staff,
    writtenShift: getInstrument(staff.instrument).writtenOctaveShift,
    tieStops,
    tieStarts,
    slurs,
    wavyLineStarts,
    wavyLineStops,
    wedges,
  }
}

/** Divisions per quarter note: the smallest value that makes every duration an integer. */
export function computeDivisions(score: Score): number {
  let divisions = 1
  for (const staff of score.staves) {
    for (const [index, measure] of staff.measures.entries()) {
      for (const event of measure.events) {
        const length =
          event.kind === 'rest' && event.fullMeasure ? measureLength(score.measures[index].time) : eventLength(event)
        divisions = lcm(divisions, mul(length, frac(4)).d)
      }
    }
  }
  return divisions
}

/** Beam values per event, level by level (index 0 is beam number 1). */
export function computeBeams(events: readonly Event[], info: MeasureInfo): Map<Id, BeamType[]> {
  const beat = beatLength(info.time)
  const starts = onsets(events)
  const groups: NoteEvent[][] = []
  let current: NoteEvent[] = []
  let currentKey: string | undefined
  events.forEach((event, index) => {
    const beamable = event.kind === 'note' && beamCount(event.value) > 0
    const onset = starts[index]
    const end = add(onset, eventLength(event))
    const beatIndex = Math.floor(div(onset, beat).n / div(onset, beat).d)
    const fitsInBeat = compare(end, mul(beat, frac(beatIndex + 1))) <= 0
    const key = event.tuplet ? `t:${event.tuplet.id}` : fitsInBeat ? `b:${beatIndex}` : undefined
    if (!beamable || key === undefined || key !== currentKey) {
      if (current.length > 1) groups.push(current)
      current = []
      currentKey = undefined
    }
    if (beamable && key !== undefined) {
      current.push(event as NoteEvent)
      currentKey = key
    }
  })
  if (current.length > 1) groups.push(current)

  const beams = new Map<Id, BeamType[]>()
  for (const group of groups) {
    const levels = group.map((event) => beamCount(event.value))
    group.forEach((event, i) => {
      const values: BeamType[] = []
      for (let level = 1; level <= levels[i]; level++) {
        const prev = i > 0 && levels[i - 1] >= level
        const next = i < group.length - 1 && levels[i + 1] >= level
        if (prev && next) values.push('continue')
        else if (prev) values.push('end')
        else if (next) values.push('begin')
        else values.push(i === 0 ? 'forward hook' : 'backward hook')
      }
      beams.set(event.id, values)
    })
  }
  return beams
}

/** Tracks which accidentals are in force in a measure, per written step and octave. */
class AccidentalState {
  private readonly altered = new Map<string, number>()
  constructor(private readonly fifths: number) {}

  expected(pitch: Pitch): number {
    return this.altered.get(`${pitch.step}${pitch.octave}`) ?? keyAlter(this.fifths, pitch.step)
  }

  /** Returns the accidental to print, if any, and records it. */
  apply(pitch: Pitch): string | undefined {
    if (this.expected(pitch) === pitch.alter) return undefined
    this.altered.set(`${pitch.step}${pitch.octave}`, pitch.alter)
    return ACCIDENTALS[pitch.alter]
  }
}

function writeAttributes(
  xml: XmlWriter,
  info: MeasureInfo,
  previous: MeasureInfo | undefined,
  staff: Staff,
  divisions: number,
  writtenShift: number,
): void {
  const keyChanged = !previous || previous.key.fifths !== info.key.fifths || previous.key.mode !== info.key.mode
  const timeChanged =
    !previous || previous.time.beats !== info.time.beats || previous.time.beatType !== info.time.beatType
  if (previous && !keyChanged && !timeChanged) return
  xml.open('attributes')
  if (!previous) xml.leaf('divisions', divisions)
  if (keyChanged) {
    xml.open('key').leaf('fifths', info.key.fifths).leaf('mode', info.key.mode).close()
  }
  if (timeChanged) {
    xml.open('time').leaf('beats', info.time.beats).leaf('beat-type', info.time.beatType).close()
  }
  if (!previous) {
    const clef = CLEFS[staff.clef]
    xml.open('clef').leaf('sign', clef.sign).leaf('line', clef.line).close()
    if (writtenShift !== 0) {
      xml.open('transpose').leaf('diatonic', 0).leaf('chromatic', 0).leaf('octave-change', -writtenShift).close()
    }
  }
  xml.close()
}

function writeWedge(xml: XmlWriter, kind: 'crescendo' | 'diminuendo', mark: SpanMark): void {
  xml.open('direction', { placement: 'below' }).open('direction-type')
  xml.leaf('wedge', undefined, {
    type: mark.type === 'stop' ? 'stop' : kind,
    number: mark.number,
    id: mark.id,
  })
  xml.close().close()
}

interface NoteWriteContext {
  xml: XmlWriter
  ctx: StaffContext
  divisions: number
  accidentals: AccidentalState
  beams: Map<Id, BeamType[]>
  tupletPosition: 'start' | 'stop' | 'middle' | undefined
  tupletBracket: boolean
  fifths: number
}

function writeHead(w: NoteWriteContext, event: NoteEvent, head: NoteHead, isFirst: boolean, duration: number): void {
  const { xml, ctx } = w
  const written = transposeOctaves(head.pitch, ctx.writtenShift)
  const tieStop = ctx.tieStops.has(head.id)
  const tieStart = ctx.tieStarts.has(head.id)
  // A tied continuation never shows an accidental and does not change the accidentals in force.
  const accidental = tieStop ? undefined : w.accidentals.apply(written)

  xml.open('note', { id: head.id })
  if (!isFirst) xml.leaf('chord')
  xml.open('pitch').leaf('step', written.step)
  if (written.alter !== 0) xml.leaf('alter', written.alter)
  xml.leaf('octave', written.octave).close()
  xml.leaf('duration', duration)
  if (tieStop) xml.leaf('tie', undefined, { type: 'stop' })
  if (tieStart) xml.leaf('tie', undefined, { type: 'start' })
  xml.leaf('voice', 1)
  xml.leaf('type', event.value)
  for (let i = 0; i < event.dots; i++) xml.leaf('dot')
  if (accidental) xml.leaf('accidental', accidental)
  writeTimeModification(xml, event)
  if (isFirst) {
    ;(w.beams.get(event.id) ?? []).forEach((value, level) => xml.leaf('beam', value, { number: level + 1 }))
  }

  const notations: (() => void)[] = []
  if (tieStop) notations.push(() => xml.leaf('tied', undefined, { type: 'stop' }))
  if (tieStart) notations.push(() => xml.leaf('tied', undefined, { type: 'start' }))
  if (isFirst) {
    const slurs = ctx.slurs.get(event.id) ?? []
    // Stops first, so that a note ending one slur and starting another reads naturally.
    const stopsFirst = [...slurs].sort((a, b) => Number(a.type === 'start') - Number(b.type === 'start'))
    for (const slur of stopsFirst) {
      notations.push(() => xml.leaf('slur', undefined, { type: slur.type, number: slur.number, id: slur.id }))
    }
    pushTupletNotation(w, notations)
    const ornaments = ornamentWriters(w, event, written)
    if (ornaments.length > 0) {
      notations.push(() => {
        xml.open('ornaments')
        ornaments.forEach((write) => write())
        xml.close()
      })
    }
    if (event.articulations.length > 0) {
      notations.push(() => {
        xml.open('articulations')
        for (const articulation of event.articulations) {
          const { tag, attributes } = ARTICULATIONS[articulation]
          xml.leaf(tag, undefined, attributes)
        }
        xml.close()
      })
    }
  }
  if (notations.length > 0) {
    xml.open('notations')
    notations.forEach((write) => write())
    xml.close()
  }
  xml.close()
}

function writeTimeModification(xml: XmlWriter, event: Event): void {
  if (!event.tuplet) return
  xml
    .open('time-modification')
    .leaf('actual-notes', event.tuplet.actual)
    .leaf('normal-notes', event.tuplet.normal)
    .close()
}

function pushTupletNotation(w: NoteWriteContext, notations: (() => void)[]): void {
  if (w.tupletPosition === 'start') {
    notations.push(() =>
      w.xml.leaf('tuplet', undefined, { type: 'start', number: 1, bracket: w.tupletBracket ? 'yes' : 'no' }),
    )
  } else if (w.tupletPosition === 'stop') {
    notations.push(() => w.xml.leaf('tuplet', undefined, { type: 'stop', number: 1 }))
  }
}

function ornamentWriters(w: NoteWriteContext, event: NoteEvent, written: Pitch): (() => void)[] {
  const { xml } = w
  const writers: (() => void)[] = []
  const ornament = event.ornament
  let accidentalMark: string | undefined
  if (ornament?.type === 'trill') {
    writers.push(() => xml.leaf('trill-mark'))
    const number = w.ctx.wavyLineStarts.get(event.id)
    if (number !== undefined) writers.push(() => xml.leaf('wavy-line', undefined, { type: 'start', number }))
    if (ornament.auxiliary) {
      const auxiliary = transposeOctaves(ornament.auxiliary, w.ctx.writtenShift)
      const defaultAuxiliary = diatonicStepAbove(written, w.fifths)
      if (auxiliary.step === defaultAuxiliary.step && auxiliary.octave === defaultAuxiliary.octave) {
        if (w.accidentals.expected(auxiliary) !== auxiliary.alter) accidentalMark = ACCIDENTALS[auxiliary.alter]
      }
    }
  } else if (ornament) {
    writers.push(() => xml.leaf(ornament.type))
  }
  if (event.tremolo) {
    writers.push(() => xml.leaf('tremolo', event.tremolo, { type: 'single' }))
  }
  const stopNumber = w.ctx.wavyLineStops.get(event.id)
  if (stopNumber !== undefined) {
    writers.push(() => xml.leaf('wavy-line', undefined, { type: 'stop', number: stopNumber }))
  }
  if (accidentalMark) {
    const mark = accidentalMark
    writers.push(() => xml.leaf('accidental-mark', mark, { placement: 'above' }))
  }
  return writers
}

function writeRest(w: NoteWriteContext, event: Event & { kind: 'rest' }, duration: number): void {
  const { xml } = w
  xml.open('note', { id: event.id })
  xml.leaf('rest', undefined, event.fullMeasure ? { measure: 'yes' } : {})
  xml.leaf('duration', duration)
  xml.leaf('voice', 1)
  if (!event.fullMeasure) {
    xml.leaf('type', event.value)
    for (let i = 0; i < event.dots; i++) xml.leaf('dot')
  }
  writeTimeModification(xml, event)
  const notations: (() => void)[] = []
  pushTupletNotation(w, notations)
  if (notations.length > 0) {
    xml.open('notations')
    notations.forEach((write) => write())
    xml.close()
  }
  xml.close()
}

function writeMeasure(xml: XmlWriter, score: Score, ctx: StaffContext, index: number, divisions: number): void {
  const info = score.measures[index]
  const measure = ctx.staff.measures[index]
  const length = measureLength(info.time)
  const toDivisions = (value: Fraction): number => {
    const result = mul(value, frac(4 * divisions))
    if (result.d !== 1) throw new Error(`Duration not representable with ${divisions} divisions`)
    return result.n
  }

  xml.open('measure', { number: index + 1, id: measure.id })
  writeAttributes(xml, info, score.measures[index - 1], ctx.staff, divisions, ctx.writtenShift)

  // Directions are written just before the event that starts at their offset (or at the measure end).
  const wedges = ctx.wedges.get(index) ?? []
  const writeDirectionsAt = (offset: Fraction): void => {
    for (const wedge of wedges) {
      if (wedge.mark.type === 'stop' && equals(wedge.offset, offset)) writeWedge(xml, wedge.kind, wedge.mark)
    }
    for (const dynamic of measure.dynamics) {
      if (!equals(dynamic.offset, offset)) continue
      xml.open('direction', { placement: 'below', id: dynamic.id }).open('direction-type')
      xml.open('dynamics').leaf(dynamic.mark).close()
      xml.close().close()
    }
    for (const wedge of wedges) {
      if (wedge.mark.type === 'start' && equals(wedge.offset, offset)) writeWedge(xml, wedge.kind, wedge.mark)
    }
  }

  const accidentals = new AccidentalState(info.key.fifths)
  const beams = computeBeams(measure.events, info)
  const starts = onsets(measure.events)
  measure.events.forEach((event, i) => {
    writeDirectionsAt(starts[i])
    const previous = measure.events[i - 1]
    const next = measure.events[i + 1]
    const tupletId = event.tuplet?.id
    const groupEvents = tupletId ? measure.events.filter((e) => e.tuplet?.id === tupletId) : []
    const w: NoteWriteContext = {
      xml,
      ctx,
      divisions,
      accidentals,
      beams,
      fifths: info.key.fifths,
      tupletPosition: !tupletId
        ? undefined
        : previous?.tuplet?.id !== tupletId
          ? 'start'
          : next?.tuplet?.id !== tupletId
            ? 'stop'
            : 'middle',
      tupletBracket: groupEvents.some((e) => e.kind === 'rest' || beamCount(e.value) === 0),
    }
    if (event.kind === 'rest') {
      writeRest(w, event, toDivisions(event.fullMeasure ? length : eventLength(event)))
    } else {
      const duration = toDivisions(eventLength(event))
      event.heads.forEach((head, h) => writeHead(w, event, head, h === 0, duration))
    }
  })
  writeDirectionsAt(length)

  if (index === score.measures.length - 1) {
    xml.open('barline', { location: 'right' }).leaf('bar-style', 'light-heavy').close()
  }
  xml.close()
}

export function toMusicXml(score: Score, options: MusicXmlOptions = {}): string {
  const xml = new XmlWriter([
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
  ])
  const divisions = computeDivisions(score)

  xml.open('score-partwise', { version: '4.0' })
  xml.open('work').leaf('work-title', score.title).close()
  xml.open('identification').open('encoding').leaf('software', 'BrainToMiouze')
  if (options.encodingDate) xml.leaf('encoding-date', options.encodingDate)
  xml.close().close()

  xml.open('part-list')
  let channel = 1
  for (const staff of score.staves) {
    const instrument = getInstrument(staff.instrument)
    const instrumentId = `${staff.id}-i1`
    xml.open('score-part', { id: staff.id })
    xml.leaf('part-name', staff.name)
    xml.leaf('part-abbreviation', staff.abbreviation)
    xml.open('score-instrument', { id: instrumentId })
    xml.leaf('instrument-name', instrument.englishName)
    xml.leaf('instrument-sound', instrument.sound)
    xml.close()
    xml.open('midi-instrument', { id: instrumentId })
    xml.leaf('midi-channel', channel)
    xml.leaf('midi-program', instrument.midiProgram)
    xml.close()
    xml.close()
    channel = channel === 9 ? 11 : (channel % 16) + 1
  }
  xml.close()

  for (const staff of score.staves) {
    const ctx = buildStaffContext(score, staff)
    xml.open('part', { id: staff.id })
    score.measures.forEach((_, index) => writeMeasure(xml, score, ctx, index, divisions))
    xml.close()
  }
  xml.close()
  return xml.toString()
}
