/**
 * Chord recognition: names the chord that the notes sounding in a stretch of a measure make, for the
 * chord symbols the engine writes itself. Each note counts for the time it sounds in the stretch; the
 * chord whose notes cover most of that time, with its root and third present, wins, the root in the
 * bass helping. Seventh chords need their seventh, and a stretch without a clear chord gets none. Readings
 * that fit nearly as well (A C E G: Am7 or C6/A, the four names of a diminished seventh) are offered too.
 */
import { onsets } from './measure'
import { chordIntervals, chordText, pitchClassOf, type ChordData, type ChordStyle } from './model/chord'
import { eventLength } from './model/duration'
import { add, compare, type Fraction, sub } from './model/fraction'
import { midiNumber, spellMidi } from './model/pitch'
import type { ChordDegree, ChordKind, KeySignature, Pitch, PitchClassName, Staff } from './model/types'
import { measureVoices } from './voices'

/** A note sounding in the stretch: its pitch, how long it sounds there, whether it sounds at its start. */
export interface SoundingNote {
  pitch: Pitch
  /** Time it sounds in the stretch, in whole notes. */
  weight: number
  /** Sounds at the start of the stretch (struck there, or held from before). */
  atStart: boolean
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
          notes.push({ pitch: head.pitch, weight: overlap.n / overlap.d, atStart: compare(from, start) <= 0 })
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
   * A chord with a ninth, or a seventh over a suspension: it names the chord only when it fits clearly
   * better than the best plain chord (a melody passing over a chord would make one), and is otherwise
   * offered as another reading.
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
  { kind: 'suspended-fourth', degrees: [B7], standard: '7sus4', jazz: '7sus', complexity: 0.14, extended: true },
  { kind: 'augmented-seventh', standard: '7♯5', jazz: '7♯5', complexity: 0.1 },
  { kind: 'major-minor', standard: 'm(maj7)', jazz: '-Δ7', complexity: 0.1 },
  { kind: 'major-sixth', degrees: [ADD9], standard: '6/9', jazz: '69', complexity: 0.16, extended: true },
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
const MARGIN = 0.15

/** How much better than the best plain chord an extended one must fit to name the chord. */
const EXTENDED_LEAD = 0.2

/** At most this many other readings. */
const MAX_ALTERNATIVES = 3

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

/**
 * The chords these notes can be, best first: the best reading, then the others that fit nearly as well
 * (A C E G: Am7, or C6/A). Empty without a clear chord.
 */
export function detectChords(
  notes: readonly SoundingNote[],
  key: KeySignature,
  style: ChordStyle = 'standard',
): DetectedChord[] {
  const weights = new Array<number>(12).fill(0)
  for (const note of notes) weights[((midiNumber(note.pitch) % 12) + 12) % 12] += note.weight
  const total = weights.reduce((a, b) => a + b, 0)
  if (total <= 0 || weights.filter((w) => w > 0).length < 2) return []

  // The bass: the lowest note sounding at the start, else the lowest of the stretch.
  const pool = notes.some((note) => note.atStart) ? notes.filter((note) => note.atStart) : notes
  const lowest = pool.reduce((low, note) => (midiNumber(note.pitch) < midiNumber(low.pitch) ? note : low))
  const bassPc = ((midiNumber(lowest.pitch) % 12) + 12) % 12

  const candidates: { root: number; template: Template; tones: number[]; fit: number }[] = []
  for (const template of TEMPLATES) {
    const intervals = chordIntervals(template)
    for (let root = 0; root < 12; root++) {
      if (weights[root] === 0) continue
      const tones = intervals.map((interval) => (root + interval) % 12)
      const covered = tones.reduce((sum, pc) => sum + weights[pc], 0)
      const missing = tones.reduce(
        (sum, pc, i) =>
          sum +
          (weights[pc] > 0
            ? 0
            : template.kind === 'power' && i === 1
              ? 0.6
              : i === 2 && tones.length > 4
                ? OTHER_IMPORTANCE
                : (IMPORTANCE[i] ?? OTHER_IMPORTANCE)),
        0,
      )
      const bonus = bassPc === root ? 0.12 : tones.includes(bassPc) ? 0.04 : 0
      const fit = (covered - 0.6 * (total - covered)) / total - 0.22 * missing - template.complexity + bonus
      candidates.push({ root, template, tones, fit })
    }
  }
  // Stable sort: on equal fits, the simpler template (earlier in the list) stays first.
  candidates.sort((a, b) => b.fit - a.fit)
  const plain = candidates.find((candidate) => !candidate.template.extended)
  if (plain && candidates[0].template.extended && candidates[0].fit < plain.fit + EXTENDED_LEAD) {
    candidates.splice(candidates.indexOf(plain), 1)
    candidates.unshift(plain)
  }
  const best = candidates[0]
  if (!best || best.fit < THRESHOLD) return []

  const chords: DetectedChord[] = []
  for (const candidate of candidates) {
    if (chords.length > MAX_ALTERNATIVES) break
    if (candidate.fit < Math.max(THRESHOLD, best.fit - MARGIN)) continue
    const { root, template, tones, fit } = candidate
    const bass = bassPc !== root && tones.includes(bassPc) ? spell(notes, bassPc, key) : undefined
    const chord: DetectedChord = {
      root: spell(notes, root, key),
      kind: template.kind,
      text: style === 'jazz' ? template.jazz : template.standard,
      ...(template.degrees ? { degrees: template.degrees.map((degree) => ({ ...degree })) } : {}),
      ...(bass ? { bass } : {}),
      fit,
    }
    // A reading already offered under another name (the same text) is not repeated.
    if (!chords.some((other) => chordText(other) === chordText(chord))) chords.push(chord)
  }
  return chords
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
