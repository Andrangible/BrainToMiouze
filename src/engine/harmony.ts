/**
 * Chord recognition: names the chord that the notes sounding in a stretch of a measure make, for the
 * chord symbols the engine writes itself. Each note counts for the time it sounds in the stretch; the
 * chord whose notes cover most of that time, with its root and third present, wins, the root in the
 * bass helping. Seventh chords need their seventh, and a stretch without a clear chord gets none.
 */
import { onsets } from './measure'
import { kindText, KIND_INTERVALS, pitchClassOf, type ChordData, type ChordStyle } from './model/chord'
import { eventLength } from './model/duration'
import { add, compare, type Fraction, sub } from './model/fraction'
import { midiNumber, spellMidi } from './model/pitch'
import type { ChordKind, KeySignature, Pitch, PitchClassName, Staff } from './model/types'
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

/** The kinds the recognition chooses from, simplest first (ties go to the first). */
const DETECTED: { kind: ChordKind; complexity: number }[] = [
  { kind: 'major', complexity: 0 },
  { kind: 'minor', complexity: 0 },
  { kind: 'dominant', complexity: 0.04 },
  { kind: 'minor-seventh', complexity: 0.04 },
  { kind: 'major-seventh', complexity: 0.05 },
  { kind: 'diminished', complexity: 0.05 },
  { kind: 'half-diminished', complexity: 0.05 },
  { kind: 'diminished-seventh', complexity: 0.06 },
  { kind: 'augmented', complexity: 0.08 },
  { kind: 'suspended-fourth', complexity: 0.1 },
  { kind: 'power', complexity: 0.15 },
]

/** How much a missing tone costs, by its place in the chord: root, third, fifth, seventh. */
const IMPORTANCE = [1, 1, 0.35, 0.8]

/** Below this, the stretch has no clear chord. */
const THRESHOLD = 0.45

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
  const weights = new Array<number>(12).fill(0)
  for (const note of notes) weights[((midiNumber(note.pitch) % 12) + 12) % 12] += note.weight
  const total = weights.reduce((a, b) => a + b, 0)
  if (total <= 0 || weights.filter((w) => w > 0).length < 2) return undefined

  // The bass: the lowest note sounding at the start, else the lowest of the stretch.
  const pool = notes.some((note) => note.atStart) ? notes.filter((note) => note.atStart) : notes
  const lowest = pool.reduce((low, note) => (midiNumber(note.pitch) < midiNumber(low.pitch) ? note : low))
  const bassPc = ((midiNumber(lowest.pitch) % 12) + 12) % 12

  let best: { root: number; kind: ChordKind; fit: number } | undefined
  for (const { kind, complexity } of DETECTED) {
    const intervals = KIND_INTERVALS[kind]
    for (let root = 0; root < 12; root++) {
      const tones = intervals.map((interval) => (root + interval) % 12)
      if (weights[root] === 0) continue
      const covered = tones.reduce((sum, pc) => sum + weights[pc], 0)
      const missing = tones.reduce(
        (sum, pc, i) => sum + (weights[pc] > 0 ? 0 : kind === 'power' && i === 1 ? 0.6 : (IMPORTANCE[i] ?? 0.8)),
        0,
      )
      const bonus = bassPc === root ? 0.12 : tones.includes(bassPc) ? 0.04 : 0
      const fit = (covered - 0.6 * (total - covered)) / total - 0.22 * missing - complexity + bonus
      if (!best || fit > best.fit + 1e-9) best = { root, kind, fit }
    }
  }
  if (!best || best.fit < THRESHOLD) return undefined

  const root = spell(notes, best.root, key)
  const tones = KIND_INTERVALS[best.kind].map((interval) => (best.root + interval) % 12)
  const bass = bassPc !== best.root && tones.includes(bassPc) ? spell(notes, bassPc, key) : undefined
  return { root, kind: best.kind, text: kindText(best.kind, style), ...(bass ? { bass } : {}), fit: best.fit }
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
