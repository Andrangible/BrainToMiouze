/**
 * MusicXML 4.0 (partwise) export. Used both for MuseScore Studio and for on-screen rendering with
 * Verovio, which keeps the `id` attributes: model ids end up in the SVG.
 */
import { onsets } from '../measure'
import { beamCount, beatLength, eventLength, measureLength } from '../model/duration'
import { add, compare, div, equals, type Fraction, frac, lcm, mul, sub, ZERO } from '../model/fraction'
import { getInstrument } from '../model/instruments'
import { diatonicStepAbove, keyAlter, samePitch, transposeOctaves } from '../model/pitch'
import type {
  Articulation,
  ChordSymbol,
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
  StaffMeasure,
} from '../model/types'
import { printsName } from '../query'
import { measureEvents, measureVoices, staffVoiceCount, voiceChain } from '../voices'
import { XmlWriter } from './xml'

export interface MusicXmlOptions {
  /** ISO date written in `<encoding-date>`; omitted when absent (keeps output deterministic). */
  encodingDate?: string
  /** Writes hidden rests as visible ones (the app shows them pale, so that they can be picked again). */
  showHidden?: boolean
  /**
   * Leaves out the `<degree>` of chord symbols: Verovio prints them after the kind's text, which says them
   * already ("7(♭9)(♭9)"). For the display only: MuseScore reads them to play the chord.
   */
  noDegrees?: boolean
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
  /** `<staff>` number in a multi-staff part (1 = top); undefined for a one-staff part. */
  staffNumber?: number
  /** `<voice>` of voice 1: 1 on the top staff, 5 on the second one (MuseScore's numbering); voice n adds n - 1. */
  voice: number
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
  /** Hidden rests are written visible (see MusicXmlOptions). */
  showHidden?: boolean
  noDegrees?: boolean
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

/**
 * `staffIndex` is the staff's position in its part: span numbers of the second staff start at 9, so
 * that slurs, hairpins and trill lines of the two hands never share a number in the part.
 */
function buildStaffContext(score: Score, staff: Staff, staffIndex: number, staffCount: number): StaffContext {
  const numberBase = staffIndex * 8

  // Ties join a note to the next event of the same voice.
  const tieStops = new Set<Id>()
  const tieStarts = new Set<Id>()
  for (let voice = 0; voice < staffVoiceCount(staff); voice++) {
    const chain = voiceChain(staff, voice)
    chain.forEach((entry, index) => {
      const event = entry?.event
      if (event?.kind !== 'note') return
      const next = chain[index + 1]?.event
      for (const head of event.heads) {
        if (!head.tieToNext || next?.kind !== 'note') continue
        const target = next.heads.find((candidate) => samePitch(candidate.pitch, head.pitch))
        if (!target) continue
        tieStarts.add(head.id)
        tieStops.add(target.id)
      }
    })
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

  // Spans are numbered by the time of their events, whatever their voice.
  const onsetOf = new Map<Id, number>()
  staff.measures.forEach((measure, index) => {
    for (const events of measureVoices(measure)) {
      onsets(events).forEach((offset, i) => onsetOf.set(events[i].id, absolute({ measure: index, offset })))
    }
  })
  const position = (id: Id): number => {
    const value = onsetOf.get(id)
    if (value === undefined) throw new Error(`Spanner refers to event ${id}, not found in ${staff.name}`)
    return value
  }
  const flat: Event[] = staff.measures.flatMap(measureEvents)

  const staffSpanners = score.spanners.filter((spanner) => spanner.staffId === staff.id)
  const slurSpans = staffSpanners.filter((s): s is Extract<Spanner, { kind: 'slur' }> => s.kind === 'slur')
  const slurNumbers = allocateNumbers(
    slurSpans,
    (s) => position(s.start),
    (s) => position(s.end),
  )
  const slurs = new Map<Id, SpanMark[]>()
  for (const slur of slurSpans) {
    const number = numberBase + slurNumbers.get(slur)!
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
    wavyLineStarts.set(trill.id, numberBase + trillNumbers.get(trill)!)
    wavyLineStops.set(lineEnd(trill), numberBase + trillNumbers.get(trill)!)
  }

  const hairpins = staffSpanners.filter((s): s is Extract<Spanner, { kind: 'hairpin' }> => s.kind === 'hairpin')
  const wedgeNumbers = allocateNumbers(
    hairpins,
    (h) => absolute(h.start),
    (h) => absolute(h.end),
  )
  const wedges: StaffContext['wedges'] = new Map()
  for (const hairpin of hairpins) {
    const number = numberBase + wedgeNumbers.get(hairpin)!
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
    staffNumber: staffCount > 1 ? staffIndex + 1 : undefined,
    voice: staffIndex * 4 + 1,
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
      for (const event of measureEvents(measure)) {
        const length =
          event.kind === 'rest' && event.fullMeasure ? measureLength(score.measures[index].time) : eventLength(event)
        divisions = lcm(divisions, mul(length, frac(4)).d)
      }
      // A chord symbol may sit between two attacks: its offset must be a whole number of divisions.
      for (const chord of measure.chords ?? []) divisions = lcm(divisions, mul(chord.offset, frac(4)).d)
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
  staves: StaffContext[],
  divisions: number,
): void {
  const keyChanged = !previous || previous.key.fifths !== info.key.fifths || previous.key.mode !== info.key.mode
  // After a hidden time signature (a cadenza), the next one is printed even when it is the same.
  const timeChanged =
    !previous ||
    previous.time.beats !== info.time.beats ||
    previous.time.beatType !== info.time.beatType ||
    !!previous.timeHidden !== !!info.timeHidden
  if (previous && !keyChanged && !timeChanged) return
  xml.open('attributes')
  if (!previous) xml.leaf('divisions', divisions)
  if (keyChanged) {
    xml.open('key').leaf('fifths', info.key.fifths).leaf('mode', info.key.mode).close()
  }
  if (timeChanged) {
    xml
      .open('time', info.timeHidden ? { 'print-object': 'no' } : {})
      .leaf('beats', info.time.beats)
      .leaf('beat-type', info.time.beatType)
      .close()
  }
  if (!previous) {
    if (staves.length > 1) xml.leaf('staves', staves.length).leaf('part-symbol', 'brace')
    for (const { staff, staffNumber } of staves) {
      const clef = CLEFS[staff.clef]
      xml
        .open('clef', staffNumber ? { number: staffNumber } : {})
        .leaf('sign', clef.sign)
        .leaf('line', clef.line)
      xml.close()
    }
    // Octave-transposing instruments (double bass) have one staff.
    const writtenShift = staves[0].writtenShift
    if (writtenShift !== 0) {
      xml.open('transpose').leaf('diatonic', 0).leaf('chromatic', 0).leaf('octave-change', -writtenShift).close()
    }
  }
  xml.close()
}

function writeWedge(xml: XmlWriter, kind: 'crescendo' | 'diminuendo', mark: SpanMark, staffNumber?: number): void {
  xml.open('direction', { placement: 'below' }).open('direction-type')
  xml.leaf('wedge', undefined, {
    type: mark.type === 'stop' ? 'stop' : kind,
    number: mark.number,
    id: mark.id,
  })
  xml.close()
  if (staffNumber) xml.leaf('staff', staffNumber)
  xml.close()
}

function writeHarmony(xml: XmlWriter, chord: ChordSymbol, offset: number | undefined, ctx: StaffContext): void {
  xml.open('harmony', { id: chord.id })
  xml.open('root').leaf('root-step', chord.root.step)
  if (chord.root.alter !== 0) xml.leaf('root-alter', chord.root.alter)
  xml.close()
  xml.leaf('kind', chord.kind, { text: chord.text })
  if (chord.bass) {
    xml.open('bass').leaf('bass-step', chord.bass.step)
    if (chord.bass.alter !== 0) xml.leaf('bass-alter', chord.bass.alter)
    xml.close()
  }
  // The text says it all already: the degrees are there for the meaning (MuseScore's playback), not printed.
  for (const degree of ctx.noDegrees ? [] : (chord.degrees ?? [])) {
    xml
      .open('degree', { 'print-object': 'no' })
      .leaf('degree-value', degree.value)
      .leaf('degree-alter', degree.alter)
      .leaf('degree-type', degree.type)
      .close()
  }
  if (offset !== undefined) xml.leaf('offset', offset)
  if (ctx.staffNumber) xml.leaf('staff', ctx.staffNumber)
  xml.close()
}

interface NoteWriteContext {
  xml: XmlWriter
  ctx: StaffContext
  divisions: number
  accidentals: AccidentalPlan
  /** `<voice>` of the events written. */
  voice: number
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
  const accidental = w.accidentals.heads.get(head.id)

  xml.open('note', { id: head.id })
  if (!isFirst) xml.leaf('chord')
  xml.open('pitch').leaf('step', written.step)
  if (written.alter !== 0) xml.leaf('alter', written.alter)
  xml.leaf('octave', written.octave).close()
  xml.leaf('duration', duration)
  if (tieStop) xml.leaf('tie', undefined, { type: 'stop' })
  if (tieStart) xml.leaf('tie', undefined, { type: 'start' })
  xml.leaf('voice', w.voice)
  xml.leaf('type', event.value)
  for (let i = 0; i < event.dots; i++) xml.leaf('dot')
  if (accidental) xml.leaf('accidental', accidental)
  writeTimeModification(xml, event)
  if (ctx.staffNumber) xml.leaf('staff', ctx.staffNumber)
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
    const ornaments = ornamentWriters(w, event)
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

/** The grace notes of an event: a slashed eighth for one, beamed sixteenths for several. */
function writeGraces(w: NoteWriteContext, event: NoteEvent): void {
  const graces = event.graces ?? []
  const { xml, ctx } = w
  const accidentals = w.accidentals.graces.get(event.id) ?? []
  graces.forEach((grace, i) => {
    const written = transposeOctaves(grace.pitch, ctx.writtenShift)
    xml.open('note')
    xml.leaf('grace', undefined, graces.length === 1 ? { slash: 'yes' } : {})
    xml.open('pitch').leaf('step', written.step)
    if (written.alter !== 0) xml.leaf('alter', written.alter)
    xml.leaf('octave', written.octave).close()
    xml.leaf('voice', w.voice)
    xml.leaf('type', graces.length === 1 ? 'eighth' : '16th')
    if (accidentals[i]) xml.leaf('accidental', accidentals[i])
    if (ctx.staffNumber) xml.leaf('staff', ctx.staffNumber)
    if (graces.length > 1) {
      const beam = i === 0 ? 'begin' : i === graces.length - 1 ? 'end' : 'continue'
      xml.leaf('beam', beam, { number: 1 }).leaf('beam', beam, { number: 2 })
    }
    xml.close()
  })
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

function ornamentWriters(w: NoteWriteContext, event: NoteEvent): (() => void)[] {
  const { xml } = w
  const writers: (() => void)[] = []
  const ornament = event.ornament
  if (ornament?.type === 'trill') {
    writers.push(() => xml.leaf('trill-mark'))
    const number = w.ctx.wavyLineStarts.get(event.id)
    if (number !== undefined) writers.push(() => xml.leaf('wavy-line', undefined, { type: 'start', number }))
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
  const accidentalMark = w.accidentals.trillMarks.get(event.id)
  if (accidentalMark) {
    writers.push(() => xml.leaf('accidental-mark', accidentalMark, { placement: 'above' }))
  }
  return writers
}

interface AccidentalPlan {
  /** Accidental printed on each note head, if any. */
  heads: Map<Id, string | undefined>
  /** Accidental shown above a trill whose upper note leaves the key. */
  trillMarks: Map<Id, string>
  /** Accidentals of the grace notes of an event, in order. */
  graces: Map<Id, (string | undefined)[]>
}

/**
 * Accidentals of one staff in one measure. They hold for every voice of the staff, so they are
 * decided in time order across the voices (voice 1 first at equal onsets).
 */
function planAccidentals(ctx: StaffContext, measure: StaffMeasure, fifths: number): AccidentalPlan {
  const state = new AccidentalState(fifths)
  const plan: AccidentalPlan = { heads: new Map(), trillMarks: new Map(), graces: new Map() }
  const entries = measureVoices(measure).flatMap((events) => {
    const starts = onsets(events)
    return events.map((event, i) => ({ event, onset: starts[i] }))
  })
  entries.sort((a, b) => compare(a.onset, b.onset))
  for (const { event } of entries) {
    if (event.kind !== 'note') continue
    // Grace notes come before their note, and change the accidentals in force like any note.
    if (event.graces?.length) {
      plan.graces.set(
        event.id,
        event.graces.map((grace) => state.apply(transposeOctaves(grace.pitch, ctx.writtenShift))),
      )
    }
    event.heads.forEach((head, h) => {
      const written = transposeOctaves(head.pitch, ctx.writtenShift)
      // A tied continuation never shows an accidental and does not change the accidentals in force.
      plan.heads.set(head.id, ctx.tieStops.has(head.id) ? undefined : state.apply(written))
      const ornament = event.ornament
      if (h !== 0 || ornament?.type !== 'trill' || !ornament.auxiliary) return
      const auxiliary = transposeOctaves(ornament.auxiliary, ctx.writtenShift)
      const defaultAuxiliary = diatonicStepAbove(written, fifths)
      if (auxiliary.step === defaultAuxiliary.step && auxiliary.octave === defaultAuxiliary.octave) {
        if (state.expected(auxiliary) !== auxiliary.alter) plan.trillMarks.set(event.id, ACCIDENTALS[auxiliary.alter])
      }
    })
  }
  return plan
}

function writeRest(w: NoteWriteContext, event: Event & { kind: 'rest' }, duration: number): void {
  const { xml } = w
  xml.open('note', event.hidden && !w.ctx.showHidden ? { id: event.id, 'print-object': 'no' } : { id: event.id })
  xml.leaf('rest', undefined, event.fullMeasure ? { measure: 'yes' } : {})
  xml.leaf('duration', duration)
  xml.leaf('voice', w.voice)
  if (!event.fullMeasure) {
    xml.leaf('type', event.value)
    for (let i = 0; i < event.dots; i++) xml.leaf('dot')
  }
  writeTimeModification(xml, event)
  if (w.ctx.staffNumber) xml.leaf('staff', w.ctx.staffNumber)
  const notations: (() => void)[] = []
  pushTupletNotation(w, notations)
  if (notations.length > 0) {
    xml.open('notations')
    notations.forEach((write) => write())
    xml.close()
  }
  xml.close()
}

/** Writes the events and directions of one staff in a measure. */
function writeStaffMeasure(
  xml: XmlWriter,
  score: Score,
  ctx: StaffContext,
  index: number,
  divisions: number,
  toDivisions: (value: Fraction) => number,
): void {
  const info = score.measures[index]
  const measure = ctx.staff.measures[index]
  const length = measureLength(info.time)

  // Directions are written just before the event that starts at their offset (or at the measure end).
  const wedges = ctx.wedges.get(index) ?? []
  const writeDirectionsAt = (offset: Fraction): void => {
    for (const wedge of wedges) {
      if (wedge.mark.type === 'stop' && equals(wedge.offset, offset))
        writeWedge(xml, wedge.kind, wedge.mark, ctx.staffNumber)
    }
    for (const dynamic of measure.dynamics) {
      if (!equals(dynamic.offset, offset)) continue
      xml.open('direction', { placement: 'below', id: dynamic.id }).open('direction-type')
      xml.open('dynamics').leaf(dynamic.mark).close()
      xml.close()
      if (ctx.staffNumber) xml.leaf('staff', ctx.staffNumber)
      xml.close()
    }
    for (const wedge of wedges) {
      if (wedge.mark.type === 'start' && equals(wedge.offset, offset))
        writeWedge(xml, wedge.kind, wedge.mark, ctx.staffNumber)
    }
  }

  // Directions are written in the first voice that has an event at their offset (voice 1 at the end).
  const voices = measureVoices(measure)
  const voiceStarts = voices.map((events) => onsets(events))
  const ownerOf = (offset: Fraction): number => {
    const owner = voiceStarts.findIndex((starts) => starts.some((start) => equals(start, offset)))
    return owner === -1 ? 0 : owner
  }
  const accidentals = planAccidentals(ctx, measure, info.key.fifths)
  // Chord symbols: before the event that starts at their position, else before the event of voice 1
  // that sounds there, with an <offset>.
  const harmonies = new Map<string, { chord: ChordSymbol; delta: Fraction }[]>()
  for (const chord of measure.chords ?? []) {
    let voice = ownerOf(chord.offset)
    let i = voiceStarts[voice].findIndex((start) => equals(start, chord.offset))
    if (i === -1) {
      voice = 0
      i = voiceStarts[0].findLastIndex((start) => compare(start, chord.offset) <= 0)
    }
    const key = `${voice}:${i}`
    harmonies.set(key, [...(harmonies.get(key) ?? []), { chord, delta: sub(chord.offset, voiceStarts[voice][i]) }])
  }
  voices.forEach((events, voice) => {
    if (voice > 0) xml.open('backup').leaf('duration', toDivisions(length)).close()
    const beams = computeBeams(events, info)
    const starts = voiceStarts[voice]
    events.forEach((event, i) => {
      for (const { chord, delta } of harmonies.get(`${voice}:${i}`) ?? []) {
        writeHarmony(xml, chord, delta.n === 0 ? undefined : toDivisions(delta), ctx)
      }
      if (ownerOf(starts[i]) === voice) writeDirectionsAt(starts[i])
      const previous = events[i - 1]
      const next = events[i + 1]
      const tupletId = event.tuplet?.id
      const groupEvents = tupletId ? events.filter((e) => e.tuplet?.id === tupletId) : []
      const w: NoteWriteContext = {
        xml,
        ctx,
        divisions,
        accidentals,
        voice: ctx.voice + voice,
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
        writeGraces(w, event)
        event.heads.forEach((head, h) => writeHead(w, event, head, h === 0, duration))
      }
    })
    if (voice === 0) writeDirectionsAt(length)
  })
}

/** Writes measure `index` of a part: its staves one after the other, with `<backup>` in between. */
function writeMeasure(xml: XmlWriter, score: Score, staves: StaffContext[], index: number, divisions: number): void {
  const info = score.measures[index]
  const toDivisions = (value: Fraction): number => {
    const result = mul(value, frac(4 * divisions))
    if (result.d !== 1) throw new Error(`Duration not representable with ${divisions} divisions`)
    return result.n
  }
  // Verovio keeps the measure id of the first part only; the top staff's id is used for every part.
  xml.open('measure', { number: index + 1, id: staves[0].staff.measures[index].id })
  writeAttributes(xml, info, score.measures[index - 1], staves, divisions)
  staves.forEach((ctx, position) => {
    if (position > 0)
      xml
        .open('backup')
        .leaf('duration', toDivisions(measureLength(info.time)))
        .close()
    writeStaffMeasure(xml, score, ctx, index, divisions, toDivisions)
  })
  const last = index === score.measures.length - 1
  const barline = info.barline ?? (last ? 'final' : undefined)
  if (barline) {
    xml
      .open('barline', { location: 'right' })
      .leaf('bar-style', barline === 'double' ? 'light-light' : 'light-heavy')
      .close()
  }
  xml.close()
}

/** Staves grouped by part, top to bottom: a multi-staff part (piano) groups its staves. */
export function partsOf(score: Score): Staff[][] {
  const parts: Staff[][] = []
  for (const staff of score.staves) {
    const last = parts.at(-1)
    if (staff.part && last?.[0].part?.id === staff.part.id) last.push(staff)
    else parts.push([staff])
  }
  return parts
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
  const parts = partsOf(score)
  for (const [staff] of parts) {
    const instrument = getInstrument(staff.instrument)
    const partId = staff.part?.id ?? staff.id
    const instrumentId = `${partId}-i1`
    xml.open('score-part', { id: partId })
    const printed = !printsName(score, staff) ? { 'print-object': 'no' } : {}
    xml.leaf('part-name', staff.part?.name ?? staff.name, printed)
    xml.leaf('part-abbreviation', staff.abbreviation, printed)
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

  for (const staves of parts) {
    const contexts = staves.map((staff, index) => ({
      ...buildStaffContext(score, staff, index, staves.length),
      showHidden: options.showHidden,
      noDegrees: options.noDegrees,
    }))
    xml.open('part', { id: staves[0].part?.id ?? staves[0].id })
    score.measures.forEach((_, index) => writeMeasure(xml, score, contexts, index, divisions))
    xml.close()
  }
  xml.close()
  return xml.toString()
}
