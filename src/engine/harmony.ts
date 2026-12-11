/**
 * Chord recognition: names the chord that the notes sounding in a stretch of a measure make, for the
 * chord symbols the engine writes itself. Each note counts for the time it sounds in the stretch; the
 * chord whose notes cover most of that time, with its root and third present, wins, the root in the
 * bass helping. Seventh chords need their seventh, and a stretch without a clear chord gets none. The
 * candidates are the engine's templates and the names Tonal's `Chord.detect` gives the notes heard; the
 * readings that fit nearly as well as the best (A C E G: Am7 or C6/A) are offered too, the best one first
 * (recommended), each also under its other name when the root is a black key (F♯7sus4 and G♭7sus4). A
 * chord's notes and bass are spelled from its root (E6/9/F♯, not E6/9/G♭).
 */
import { Chord } from 'tonal'
import { onsets } from './measure'
import {
  chordIntervals,
  chordText,
  parseChordSymbol,
  pitchClassOf,
  pitchClassText,
  type ChordData,
  type ChordStyle,
} from './model/chord'
import { eventLength } from './model/duration'
import { add, compare, type Fraction, sub } from './model/fraction'
import { midiNumber, spellMidi } from './model/pitch'
import type { ChordDegree, ChordKind, KeySignature, Pitch, PitchClassName, Staff, Step } from './model/types'
import { measureVoices } from './voices'

/** A note sounding in the stretch: its pitch, how long it sounds there, whether it sounds at its start. */
export interface SoundingNote {
  pitch: Pitch
  /** Time it sounds in the stretch, in whole notes. */
  weight: number
  /** Sounds at the start of the stretch (struck there, or held from before). */
  atStart: boolean
  /** When it sounds in the stretch, in whole notes from the start of the measure. */
  from: number
  to: number
}

/**
 * The notes of these staves sounding between `start` and `end` of a measure, every voice. With `only`,
 * the events or note heads of those ids alone.
 */
export function soundingNotes(
  staves: readonly Staff[],
  index: number,
  start: Fraction,
  end: Fraction,
  only?: ReadonlySet<string>,
): SoundingNote[] {
  const notes: SoundingNote[] = []
  for (const staff of staves) {
    const measure = staff.measures[index]
    if (!measure) continue
    for (const events of measureVoices(measure)) {
      const starts = onsets(events)
      events.forEach((event, i) => {
        if (event.kind !== 'note') return
        const from = starts[i]
        const to = add(from, eventLength(event))
        const overlapStart = compare(from, start) > 0 ? from : start
        const overlapEnd = compare(to, end) < 0 ? to : end
        const overlap = sub(overlapEnd, overlapStart)
        if (overlap.n <= 0) return
        for (const head of event.heads) {
          if (only && !only.has(head.id) && !only.has(event.id)) continue
          notes.push({
            pitch: head.pitch,
            weight: overlap.n / overlap.d,
            atStart: compare(from, start) <= 0,
            from: overlapStart.n / overlapStart.d,
            to: overlapEnd.n / overlapEnd.d,
          })
        }
      })
    }
  }
  return notes
}

/** A chord the recognition can name: its kind and degrees, its text in each style, how much it costs. */
interface Template {
  kind: ChordKind
  degrees?: ChordDegree[]
  standard: string
  jazz: string
  /** Subtracted from the fit: simpler chords win ties. */
  complexity: number
  /**
   * A chord with a ninth, an added or altered tone, or a seventh over a suspension: it is recommended only
   * when it fits clearly better than the best plain chord (a melody passing over a chord would make one),
   * and is otherwise offered as another reading.
   */
  extended?: boolean
}

const ADD9: ChordDegree = { value: 9, alter: 0, type: 'add' }
const B7: ChordDegree = { value: 7, alter: -1, type: 'add' }

/** The chords the recognition chooses from, simplest first (ties go to the first). */
const TEMPLATES: Template[] = [
  { kind: 'major', standard: '', jazz: '', complexity: 0 },
  { kind: 'minor', standard: 'm', jazz: '-', complexity: 0 },
  { kind: 'dominant', standard: '7', jazz: '7', complexity: 0.04 },
  { kind: 'minor-seventh', standard: 'm7', jazz: '-7', complexity: 0.04 },
  { kind: 'major-seventh', standard: 'maj7', jazz: 'Δ7', complexity: 0.05 },
  { kind: 'diminished', standard: '°', jazz: '°', complexity: 0.05 },
  { kind: 'half-diminished', standard: 'ø7', jazz: 'ø7', complexity: 0.05 },
  { kind: 'diminished-seventh', standard: '°7', jazz: '°7', complexity: 0.06 },
  { kind: 'major-sixth', standard: '6', jazz: '6', complexity: 0.07 },
  { kind: 'minor-sixth', standard: 'm6', jazz: '-6', complexity: 0.07 },
  { kind: 'augmented', standard: '+', jazz: '+', complexity: 0.08 },
  { kind: 'major', degrees: [ADD9], standard: 'add9', jazz: 'add9', complexity: 0.12, extended: true },
  { kind: 'dominant-ninth', standard: '9', jazz: '9', complexity: 0.12, extended: true },
  { kind: 'minor', degrees: [ADD9], standard: 'm(add9)', jazz: '-(add9)', complexity: 0.12, extended: true },
  { kind: 'major-ninth', standard: 'maj9', jazz: 'Δ9', complexity: 0.12, extended: true },
  { kind: 'minor-ninth', standard: 'm9', jazz: '-9', complexity: 0.12, extended: true },
  { kind: 'suspended-fourth', standard: 'sus4', jazz: 'sus', complexity: 0.1 },
  { kind: 'suspended-fourth', degrees: [B7], standard: '7sus4', jazz: '7sus', complexity: 0.12, extended: true },
  { kind: 'augmented-seventh', standard: '7♯5', jazz: '7♯5', complexity: 0.1 },
  { kind: 'major-minor', standard: 'm(maj7)', jazz: '-Δ7', complexity: 0.1 },
  { kind: 'major-sixth', degrees: [ADD9], standard: '6/9', jazz: '69', complexity: 0.14, extended: true },
  { kind: 'minor-sixth', degrees: [ADD9], standard: 'm6/9', jazz: '-69', complexity: 0.14, extended: true },
  {
    kind: 'minor-seventh',
    degrees: [{ value: 4, alter: 0, type: 'add' }],
    standard: 'm7add4',
    jazz: '-7add4',
    complexity: 0.13,
    extended: true,
  },
  {
    kind: 'minor-seventh',
    degrees: [{ value: 6, alter: -1, type: 'add' }],
    standard: 'm7(♭6)',
    jazz: '-7(♭6)',
    complexity: 0.13,
    extended: true,
  },
  {
    kind: 'dominant',
    degrees: [{ value: 11, alter: 1, type: 'add' }],
    standard: '7♯11',
    jazz: '7♯11',
    complexity: 0.13,
    extended: true,
  },
  {
    kind: 'dominant',
    degrees: [{ value: 9, alter: -1, type: 'add' }],
    standard: '7♭9',
    jazz: '7♭9',
    complexity: 0.13,
    extended: true,
  },
  {
    kind: 'dominant',
    degrees: [{ value: 9, alter: 1, type: 'add' }],
    standard: '7♯9',
    jazz: '7♯9',
    complexity: 0.13,
    extended: true,
  },
  {
    kind: 'major-seventh',
    degrees: [{ value: 11, alter: 1, type: 'add' }],
    standard: 'maj7♯11',
    jazz: 'Δ7♯11',
    complexity: 0.13,
    extended: true,
  },
  { kind: 'power', standard: '5', jazz: '5', complexity: 0.15 },
]

/**
 * How much a missing tone costs, by its place in the chord: root, third, fifth, then the others. The fifth
 * of a chord of five notes costs as much as the others: otherwise a passing note makes a ninth chord.
 */
const IMPORTANCE = [1, 1, 0.35]
const OTHER_IMPORTANCE = 0.8

/** Below this, the stretch has no clear chord. */
const THRESHOLD = 0.45

/** Other readings are offered when they fit nearly as well as the best: within this much. */
const MARGIN = 0.3

/** How much better than the best plain chord an extended one must fit to be recommended. */
const EXTENDED_LEAD = 0.2

/** A first bass note that is the bass for less than this share of the stretch only leads to the next. */
const PICKUP_BASS = 0.2

/** Another reading this close to the best one is offered even without one of its tones. */
const CLOSE = 0.1

/** A tone heard less than this share of the notes can be left out of the recommended chord. */
const MINOR_TONE = 0.1

/** At most this many readings (their other names, for black-key roots, come on top). */
const MAX_READINGS = 6

/** A pitch class weighs this share of the notes heard, at least, to be given to Tonal's detection. */
const TONAL_SHARE = 0.04

export interface DetectedChord extends ChordData {
  /** How well the chord fits the notes, about 0 to 1.1. */
  fit: number
}

/** Names the chord of these notes, written in this key and style; undefined without a clear chord. */
export function detectChord(
  notes: readonly SoundingNote[],
  key: KeySignature,
  style: ChordStyle = 'standard',
): DetectedChord | undefined {
  return detectChords(notes, key, style)[0]
}

interface Candidate {
  root: number
  kind: ChordKind
  degrees?: ChordDegree[]
  standard: string
  jazz: string
  complexity: number
  extended: boolean
  tones: number[]
  fit: number
}

/**
 * The chords these notes can be, best first (the recommended one), then the others that fit nearly as
 * well (A C E G: Am7, or C6/A), each followed by its other name when its root is a black key. Empty
 * without a clear chord.
 */
export function detectChords(
  notes: readonly SoundingNote[],
  key: KeySignature,
  style: ChordStyle = 'standard',
): DetectedChord[] {
  const weights = new Array<number>(12).fill(0)
  for (const note of notes) weights[pcOfPitch(note.pitch)] += note.weight
  const total = weights.reduce((a, b) => a + b, 0)
  if (total <= 0 || weights.filter((w) => w > 0).length < 2) return []

  // The bass: the note that is the bass longest, else (on a tie) the lowest sounding at the start.
  const pool = notes.some((note) => note.atStart) ? notes.filter((note) => note.atStart) : notes
  const lowest = pool.reduce((low, note) => (midiNumber(note.pitch) < midiNumber(low.pitch) ? note : low))
  const low = lowestShares(notes)
  const longest = low.indexOf(Math.max(...low))
  const bassPc = low[longest] > low[pcOfPitch(lowest.pitch)] ? longest : pcOfPitch(lowest.pitch)

  const fitOf = (root: number, tones: number[], kind: ChordKind, complexity: number): number => {
    const covered = tones.reduce((sum, pc) => sum + weights[pc], 0)
    const missing = tones.reduce(
      (sum, pc, i) =>
        sum +
        (weights[pc] > 0
          ? 0
          : kind === 'power' && i === 1
            ? 0.6
            : i === 2 && tones.length > 4
              ? OTHER_IMPORTANCE
              : (IMPORTANCE[i] ?? OTHER_IMPORTANCE)),
      0,
    )
    // The root in the bass helps: struck at the start, and the lowest note for long.
    const bonus = (bassPc === root ? 0.06 : tones.includes(bassPc) ? 0.04 : 0) + 0.1 * low[root]
    return (covered - 0.6 * (total - covered)) / total - 0.22 * missing - complexity + bonus
  }

  const candidates: Candidate[] = []
  const seen = new Set<string>()
  const consider = (candidate: Omit<Candidate, 'tones' | 'fit'>, intervals: number[]) => {
    const tones = intervals.map((interval) => (candidate.root + interval) % 12)
    const id = `${candidate.root}:${[...tones].sort((a, b) => a - b).join(',')}`
    if (seen.has(id)) return
    seen.add(id)
    candidates.push({ ...candidate, tones, fit: fitOf(candidate.root, tones, candidate.kind, candidate.complexity) })
  }
  for (const template of TEMPLATES) {
    const intervals = chordIntervals(template)
    for (let root = 0; root < 12; root++) {
      if (weights[root] === 0) continue
      consider({ ...template, root, extended: !!template.extended }, intervals)
    }
  }
  for (const reading of tonalReadings(notes, weights, total, bassPc, key)) consider(reading, chordIntervals(reading))

  // Stable sort: on equal fits, the simpler template (earlier in the list) stays first.
  candidates.sort((a, b) => b.fit - a.fit)
  const plain = candidates.find((candidate) => !candidate.extended)
  // A tone struck with others (in a chord, not passing in a melody), held long, a semitone from a tone of
  // the simple chord: the simple chord cannot leave it out (B♮ held in B♭ D F: B♭7♭9, not B♭).
  const struck = new Array<number>(12).fill(0)
  for (const note of notes) {
    if (notes.some((other) => other !== note && other.from === note.from)) struck[pcOfPitch(note.pitch)] += note.weight
  }
  const clashes = (extended: Candidate, simple: Candidate) =>
    extended.tones.some(
      (pc) =>
        !simple.tones.includes(pc) &&
        struck[pc] >= MINOR_TONE * total &&
        simple.tones.some((tone) => (pc - tone + 12) % 12 === 1 || (tone - pc + 12) % 12 === 1),
    )
  if (
    plain &&
    candidates[0].extended &&
    candidates[0].fit < plain.fit + EXTENDED_LEAD &&
    !clashes(candidates[0], plain)
  ) {
    candidates.splice(candidates.indexOf(plain), 1)
    candidates.unshift(plain)
  }
  // A simpler chord on the same root (or on the bass), missing only tones heard little, is recommended
  // instead: F♯7sus4 rather than F♯9sus4 or C♯m7add4/F♯ when G♯ only passes.
  for (;;) {
    const current = candidates[0]
    const simpler = candidates.find(
      (other) =>
        other !== current &&
        (other.root === current.root || other.root === bassPc) &&
        other.fit >= current.fit - EXTENDED_LEAD &&
        other.tones.length < current.tones.length &&
        // Simpler to read too: not B♭add♭9 for B♭7♭9.
        other.complexity <= current.complexity &&
        other.tones.every((pc) => current.tones.includes(pc)) &&
        current.tones.filter((pc) => !other.tones.includes(pc)).reduce((sum, pc) => sum + weights[pc], 0) <
          MINOR_TONE * total,
    )
    if (!simpler) break
    candidates.splice(candidates.indexOf(simpler), 1)
    candidates.unshift(simpler)
  }
  const best = candidates[0]
  if (!best || best.fit < THRESHOLD) return []

  const top = Math.max(...candidates.map((candidate) => candidate.fit))
  const chords: DetectedChord[] = []
  let readings = 0
  for (const candidate of candidates) {
    if (readings >= MAX_READINGS) break
    if (candidate.fit < Math.max(THRESHOLD, best.fit - MARGIN)) continue
    // The other readings name the notes heard: none without one of its tones but the fifth (C E G is not
    // C7), unless it fits nearly as well (F B E♭ C: F7♯11 without its third, next to Fø7).
    if (
      candidate !== best &&
      candidate.fit < top - CLOSE &&
      // The fifth may be left out, but not under another bass: D-7add4/C needs its A.
      candidate.tones.some((pc) => weights[pc] === 0 && (pc !== (candidate.root + 7) % 12 || candidate.root !== bassPc))
    ) {
      continue
    }
    const before = chords.length
    const all = spellings(candidate, notes, bassPc, key, style)
    // The other name of the recommended chord only: the others would double the list.
    const offered = candidate === best ? all : all.slice(0, 1)
    // A first bass note heard only briefly (D before G held: Gm7(♭6)/D) gives the recommended chord
    // another reading over it.
    const startPc = pcOfPitch(lowest.pitch)
    if (
      candidate === best &&
      startPc !== bassPc &&
      startPc !== best.root &&
      best.tones.includes(startPc) &&
      low[startPc] < PICKUP_BASS
    ) {
      offered.splice(1, 0, ...spellings(candidate, notes, startPc, key, style).slice(0, 1))
    }
    for (const chord of offered) {
      // A reading already offered under another name (the same text) is not repeated.
      if (!chords.some((other) => chordText(other) === chordText(chord))) chords.push(chord)
    }
    if (chords.length > before) readings++
  }
  return chords
}

function pcOfPitch(pitch: Pitch): number {
  return ((midiNumber(pitch) % 12) + 12) % 12
}

/**
 * For each pitch class, the share of the stretch during which it is the bass. A bass note goes on, as
 * under the pedal, until a note is struck below it, or until a note at most a fourth above it, struck
 * once it has ended, is held longer than it was (G♭2 a beat, then A2 three beats; D2 an eighth, then G2):
 * the notes of an arpeggio (C E♭ G) do not take the bass from its first note.
 */
function lowestShares(notes: readonly SoundingNote[]): number[] {
  const shares = new Array<number>(12).fill(0)
  // A note repeated without a break counts as one note held.
  const attacks: SoundingNote[] = []
  for (const note of [...notes].sort((a, b) => a.from - b.from || midiNumber(a.pitch) - midiNumber(b.pitch))) {
    const held = attacks.find((other) => other.to === note.from && midiNumber(other.pitch) === midiNumber(note.pitch))
    if (held) held.to = note.to
    else attacks.push({ ...note })
  }
  if (attacks.length === 0) return shares
  const start = attacks[0].from
  const end = Math.max(...attacks.map((note) => note.to))
  let bass: SoundingNote | undefined
  for (const note of attacks) {
    const interval = bass ? midiNumber(note.pitch) - midiNumber(bass.pitch) : -1
    const takes =
      !bass ||
      (interval <= 0 && (interval < 0 || note.from > bass.from)) ||
      (interval <= 5 && bass.to <= note.from && note.to - note.from > bass.to - bass.from)
    if (!takes) continue
    if (bass) shares[pcOfPitch(bass.pitch)] += note.from - bass.from
    bass = note
  }
  if (bass) shares[pcOfPitch(bass.pitch)] += end - bass.from
  const length = end - start
  return length > 0 ? shares.map((share) => share / length) : shares
}

/**
 * The names Tonal gives the pitch classes heard (bass first): "Cm7add11", "Gm7b6/D", "F#9sus4"…, read
 * back as chord symbols. Their cost grows with their number of notes.
 */
function tonalReadings(
  notes: readonly SoundingNote[],
  weights: number[],
  total: number,
  bassPc: number,
  key: KeySignature,
): Omit<Candidate, 'tones' | 'fit'>[] {
  const pcs = weights
    .map((weight, pc) => ({ weight, pc }))
    .filter(({ weight }) => weight >= TONAL_SHARE * total)
    .map(({ pc }) => pc)
    .sort((a, b) => (a === bassPc ? -1 : b === bassPc ? 1 : 0))
  if (pcs.length < 3) return []
  const readings: Omit<Candidate, 'tones' | 'fit'>[] = []
  for (const name of Chord.detect(pcs.map((pc) => pitchClassText(spell(notes, pc, key))))) {
    let data: ChordData
    try {
      data = parseChordSymbol(name.replace(/\/.*$/, ''))
    } catch {
      continue
    }
    const size = chordIntervals(data).length
    // Triads and three-note chords are in the templates; six notes and more read as stacks of names.
    if (size < 4 || size > 5) continue
    // Tonal's "M" for major goes ("DbMadd4" is "Dbadd4"); an alteration alone is put in brackets.
    const text = data.text
      .replace(/^M(?=\d)/, 'maj')
      .replace(/^M(?=[a-z♭♯(])/, '')
      .replace(/^([♭♯]\d+)$/, '($1)')
    if (/sus24|no\d|[A-Z]$/.test(text)) continue
    readings.push({
      root: pitchClassOf(data.root),
      kind: data.kind,
      ...(data.degrees ? { degrees: data.degrees } : {}),
      standard: text,
      jazz: text.replace(/^maj/, 'Δ').replace(/^m(?!a)/, '-'),
      complexity: 0.12 * (size - 2),
      extended: true,
    })
  }
  return readings
}

const STEPS: Step[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B']
const NATURAL: Record<Step, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** The pitch class `steps` letters above a root, `semitones` above it. */
function above(root: PitchClassName, steps: number, semitones: number): PitchClassName {
  const step = STEPS[(STEPS.indexOf(root.step) + steps) % 7]
  const target = (pitchClassOf(root) + semitones) % 12
  const alter = ((target - NATURAL[step] + 18) % 12) - 6
  return { step, alter }
}

/**
 * A tone of a chord spelled from its root: the letter of its degree (a minor third on the third letter,
 * a sharp eleventh on the fourth, a flat thirteenth on the sixth…).
 */
function chordTone(root: PitchClassName, interval: number, tones: readonly number[]): PitchClassName {
  const rootPc = pitchClassOf(root)
  const has = (semitones: number) => tones.includes((rootPc + semitones) % 12)
  const steps: Record<number, number> = {
    0: 0,
    1: 1,
    2: 1,
    3: has(4) ? 1 : 2,
    4: 2,
    5: 3,
    6: has(7) ? 3 : 4,
    7: 4,
    8: has(7) ? 5 : 4,
    9: has(3) && has(6) && !has(10) && !has(7) ? 6 : 5,
    10: 6,
    11: 6,
  }
  return above(root, steps[interval], interval)
}

/** Fifths of the key signature of a major (or minor) key on this tonic. */
function keyFifths(tonic: PitchClassName, minor: boolean): number {
  const fifths: Record<Step, number> = { F: -1, C: 0, G: 1, D: 2, A: 3, E: 4, B: 5 }
  return fifths[tonic.step] + 7 * tonic.alter - (minor ? 3 : 0)
}

/**
 * The other name of a black-key root (F♯ for G♭), unless it is plainly worse: a key of seven accidentals
 * (C♯ major for D♭), or double accidentals.
 */
function enharmonic(root: PitchClassName, tones: readonly number[]): PitchClassName | undefined {
  if (root.alter === 0) return undefined
  const other = above(root, root.alter > 0 ? 1 : 6, 0)
  if (Math.abs(other.alter) !== 1) return undefined
  const rootPc = pitchClassOf(root)
  const minor = tones.includes((rootPc + 3) % 12) && !tones.includes((rootPc + 4) % 12)
  return Math.abs(keyFifths(other, minor)) < 7 ? other : undefined
}

/** C♭, F♭, E♯ and B♯: white keys written as black ones, harder to read. */
function awkward(name: PitchClassName): boolean {
  return (
    (name.alter === -1 && (name.step === 'C' || name.step === 'F')) ||
    (name.alter === 1 && (name.step === 'E' || name.step === 'B'))
  )
}

/**
 * A candidate written out: its root as the notes write it, or its other name (whichever spells more of
 * the notes heard as written), then the other one too, when the root is a black key.
 */
function spellings(
  candidate: Candidate,
  notes: readonly SoundingNote[],
  bassPc: number,
  key: KeySignature,
  style: ChordStyle,
): DetectedChord[] {
  const { root, tones } = candidate
  const fromNotes = spell(notes, root, key)
  const roots = [fromNotes, enharmonic(fromNotes, tones)].filter((name): name is PitchClassName => !!name)
  const written = (name: PitchClassName) => {
    const rootPc = pitchClassOf(name)
    const names = new Map(tones.map((pc) => [pc, chordTone(name, (pc - rootPc + 12) % 12, tones)]))
    // The notes heard that the chord's spelling writes as they are written.
    const agree = notes.reduce((sum, note) => {
      const tone = names.get(pcOfPitch(note.pitch))
      return tone && tone.step === note.pitch.step ? sum + note.weight : sum
    }, 0)
    const valid = [...names.values()].every((tone) => Math.abs(tone.alter) <= 1)
    const odd = [...names.values()].filter(awkward).length
    return { name, names, agree, valid, odd }
  }
  const all = roots.map(written)
  const options = all.some((option) => option.valid) ? all.filter((option) => option.valid) : all.slice(0, 1)
  // Readable first (F♯7sus4 rather than G♭7sus4, which needs C♭ and F♭), then as the notes are written.
  options.sort((a, b) => Number(b.valid) - Number(a.valid) || a.odd - b.odd || b.agree - a.agree)
  return options.map(({ name, names }) => {
    // The bass as the chord spells it, unless that is harder to read than as it is written (B under D°7).
    const named = bassPc !== root && tones.includes(bassPc) ? names.get(bassPc) : undefined
    const asWritten = spell(notes, bassPc, key)
    const bass = named && awkward(named) && !awkward(asWritten) ? asWritten : named
    return {
      root: name,
      kind: candidate.kind,
      text: style === 'jazz' ? candidate.jazz : candidate.standard,
      ...(candidate.degrees ? { degrees: candidate.degrees.map((degree) => ({ ...degree })) } : {}),
      ...(bass ? { bass } : {}),
      fit: candidate.fit,
    }
  })
}

/**
 * How a chord writes its notes, by pitch class: each tone from its root by its degree (E♭ in Cm, D♯ in
 * B, F♯ in E6/9), and the bass as the symbol writes it.
 */
export function chordSpelling(
  chord: Pick<ChordData, 'root' | 'kind' | 'degrees' | 'bass'>,
): Map<number, PitchClassName> {
  const rootPc = pitchClassOf(chord.root)
  const tones = chordIntervals(chord).map((interval) => (rootPc + interval) % 12)
  const names = new Map<number, PitchClassName>()
  for (const pc of tones) {
    const name = chordTone(chord.root, (pc - rootPc + 12) % 12, tones)
    if (Math.abs(name.alter) <= 1) names.set(pc, name)
  }
  if (chord.bass) names.set(pitchClassOf(chord.bass), { ...chord.bass })
  return names
}

/** A pitch class as the notes write it (the spelling heard longest), else as the key writes it. */
function spell(notes: readonly SoundingNote[], pc: number, key: KeySignature): PitchClassName {
  const spellings = new Map<string, { name: PitchClassName; weight: number }>()
  for (const note of notes) {
    const name = { step: note.pitch.step, alter: note.pitch.alter }
    if (pitchClassOf(name) !== pc) continue
    const keyText = `${name.step}${name.alter}`
    const entry = spellings.get(keyText) ?? { name, weight: 0 }
    entry.weight += note.weight
    spellings.set(keyText, entry)
  }
  const found = [...spellings.values()].sort((a, b) => b.weight - a.weight)[0]
  if (found) return found.name
  const pitch = spellMidi(60 + pc, key)
  return { step: pitch.step, alter: pitch.alter }
}
