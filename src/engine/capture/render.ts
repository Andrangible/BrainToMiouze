/**
 * From a capture to written notes: onsets are grouped into chords, quantized on a grid and spelled.
 * Pure: it does not change the score, so the same code gives the preview shown to the model and the
 * notes written by `insert_capture`.
 */
import { diatonicStepAbove, formatPitch, midiNumber, parsePitch, spellMidi } from '../model/pitch'
import type { Capture, KeySignature } from '../model/types'
import { soundingNotes } from '../ops/captures'
import { EngineError } from '../ops/errors'
import type { NoteInput } from '../ops/insertNotes'
import { groupOnsets, type Onset, type Voice } from './chords'
import { bassLine, type LineOnset, melodyLine } from './line'
import { estimateTime, estimateTimeOf } from './time'
import { spellingKey } from './key'
import { QUARTER, SIXTEENTH, SIXTEENTH_TRIPLET, type Timeline } from './meter'
import { type Grid, GridPlan, type PlacedOnsets, placeOnsets, type TimedOnset, type TupletWindow } from './quantize'
import { type Span, spell } from './spell'

export const KEEPS = ['both', 'pitches', 'rhythm'] as const
export type Keep = (typeof KEEPS)[number]

export interface RenderOptions {
  capture: Capture
  timeline: Timeline
  /** Tick where the first note (or the count-in downbeat) is written. */
  anchor: number
  grid: Grid
  keep: Keep
  /** Tempo in quarter notes per minute, instead of the count-in or the estimate. */
  qpm?: number
  voice?: Voice
  /**
   * Piano: write only this hand's notes, the capture shared between the hands by `splitHands`. The
   * placement is the same for both hands, so that they stay together.
   */
  hand?: Hand
  /**
   * With `hand`: every note of the capture is this hand's, not shared (a piano on one staff), written
   * in the voices of a hand (its line, held notes).
   */
  wholeHand?: boolean
  /**
   * With `hand`: the voice to write when the hand plays two (`Rendered.layers`): 1 the upper one, 2 the
   * lower one. Without it, the hand is written in one voice.
   */
  layer?: 1 | 2
  /** Octaves added to the captured pitches. */
  octave?: number
  /** keep "rhythm": pitch names with octave, used in turn for the onsets (one entry per onset, chords allowed). */
  sequence?: string[][]
  /**
   * Only the onsets from `from` to `to` (seconds in the capture), written as a take of their own (tempo,
   * time and beats found on them alone); notes still sounding at `to` end there.
   */
  from?: number
  to?: number
  /**
   * "free": measures of their own lengths, found on the downbeats (`Rendered.measures`); "cadenza": one
   * tempo for the whole take, the notes in simple values by their relative lengths.
   */
  time?: CaptureTime
}

export const CAPTURE_TIMES = ['free', 'cadenza'] as const
export type CaptureTime = (typeof CAPTURE_TIMES)[number]

/**
 * The tempo of a cadenza: its typical note (the median time between attacks) is a sixteenth, or an
 * eighth when the notes are slow.
 */
export function cadenzaQpm(onsets: Onset[]): number {
  const gaps = onsets
    .slice(1)
    .map((onset, i) => onset.time - onsets[i].time)
    .sort((a, b) => a - b)
  if (gaps.length === 0) return 60
  const median = gaps[gaps.length >> 1]
  const perQuarter = median < 0.3 ? 4 : 2
  return Math.min(240, Math.max(30, Math.round(60 / (perQuarter * median))))
}

export interface Rendered {
  notes: NoteInput[]
  spans: Span[]
  regionStart: number
  regionEnd: number
  /** Number of notes or chords written. */
  count: number
  /** Tempo used, when the rhythm was kept. */
  qpm?: number
  tempo?: 'click' | 'given' | 'estimated'
  /** Tempo of the count-in, when the player drifted from it. */
  clickQpm?: number
  /** Long takes: slowest and fastest tempos followed (quarter notes per minute). */
  range?: [number, number]
  /** time "free": beats of each measure from the anchor's. */
  measures?: number[]
  /** With `hand`: 2 when the hand plays two voices (a note held under or over the others). */
  layers?: 1 | 2
  /** With two layers: the one that holds the held notes (2 for a bass held under chords). */
  heldLayer?: 1 | 2
  /** Number of beats written in triplets with the auto grid. */
  tripletBeats: number
  warnings: string[]
}

const seconds = (value: number) => `${value.toFixed(2)} s`

/** "c1 note 3 (F#4 at 1.98 s)". */
export function onsetLabel(capture: Capture, onset: Onset, name?: string): string {
  return `${capture.id} note ${onset.notes[0].number} (${name ? `${name} ` : ''}at ${seconds(onset.time)})`
}

export type Hand = 'right' | 'left'

/**
 * Shares the notes of a piano capture between the hands, onset by onset (best effort, before the
 * voice separation of milestone 6). A chord: its top note to the right hand, with the notes it can
 * reach (an octave below it, not under G3); the others to the left hand; a chord low and near the
 * left hand goes to it entirely. A single note: to the hand that played closest to it last.
 */
export function splitHands(onsets: Onset[], timing?: HandTiming): Map<Onset['notes'], Record<Hand, number[]>> {
  const result = splitByRegister(onsets)
  if (timing) melodyFirst(onsets, result, timing)
  return result
}

/** The placed onsets: their ticks, and the tick where a note's key is released. */
export interface HandTiming {
  start: ReadonlyMap<Onset['notes'], number>
  release: (entry: Onset['notes'][number]) => number
}

/** The widest span (semitones: a ninth) of the notes the left hand plays or holds at once. */
const LEFT_REACH = 14
const MIDDLE_C = 60
/**
 * A note moves to the left hand only near (semitones: a tone) a pitch of its last onsets: the figure of an
 * accompaniment it repeats (G3 of the waltz's E3–G3), not the bottom of a chord or an octave of the right
 * hand (« Sursis », « Test O & F »).
 */
const FAMILIAR = 2
/** A chord of the right hand this close (semitones: a fifth) is played by it: never torn apart (« Sursis »: A♭3–B3). */
const CLOSE_CHORD = 7
const FIGURE_ONSETS = 4
/**
 * How fast the left hand moves (semitones per second: four octaves) from one onset to the next. With the
 * pedal, a bass need not be held by the finger (André, 21 Dec. 2026): the notes struck together fit
 * in its reach, and the hand has time to move from its last onset (an E2 bass, then E3–G3 a beat later).
 */
const LEFT_SPEED = 48

/**
 * The melody first: the melodic line of the whole capture (`melodyLine`) stays in the right hand, and
 * the other notes of each onset go to the left hand when it can play them (within a ninth, and coming
 * from its last onset in the time between them: the pedal holds the bass) and under the melody; otherwise the onset keeps the split by register. André,
 * 21 Dec. 2026 (a waltz played on the Surface's microphone: C3 then E3–G3 twice under F4 F♯4 G4): « when a
 * melodic line is found and the rest, the accompaniment, can physically be played by the other hand,
 * it goes together in that hand ». The split by register gave G3 to the right hand, under the melody.
 */
function melodyFirst(onsets: Onset[], split: Map<Onset['notes'], Record<Hand, number[]>>, timing: HandTiming) {
  const placed = onsets.filter((onset) => timing.start.has(onset.notes) && onset.midis.length > 0)
  if (placed.length < 2) return
  const line = melodyLine(
    placed.map((onset) => ({
      start: timing.start.get(onset.notes)!,
      notes: onset.notes
        .filter((entry) => entry.note.midi !== undefined)
        .map((entry) => ({
          midi: entry.note.midi!,
          ...(entry.note.velocity !== undefined ? { velocity: entry.note.velocity } : {}),
          release: timing.release(entry),
        })),
    })),
  )
  // The pitches of the left hand's last onsets: its accompaniment figure; and its last onset.
  const figure: number[][] = []
  let last: { midis: number[]; time: number } | undefined
  let melody: number | undefined
  const span = (midis: number[]) => Math.max(...midis) - Math.min(...midis)
  placed.forEach((onset, i) => {
    const recent = figure.slice(-FIGURE_ONSETS).flat()
    // Notes the left hand can strike together, coming from its last onset: within its reach, and the
    // hand moved (beyond its reach) no faster than it can in the time between them.
    const playable = (midis: number[]) =>
      span(midis) <= LEFT_REACH &&
      (!last || span([...midis, ...last.midis]) - LEFT_REACH <= LEFT_SPEED * Math.max(0, onset.time - last.time))
    let top = line[i]
    // Where the melody rests, the line may take a note of the accompaniment (G3 of the waltz): under
    // middle C, struck with other notes the left hand can play with it, or alone not above its figure (a
    // bass: C3 after G♯2 and D♯3–G3).
    if (top !== undefined && top < MIDDLE_C) {
      const others = onset.midis.filter((midi) => midi !== top)
      const accompanies = others.length > 0 || (recent.length > 0 && top <= Math.max(...recent) + FAMILIAR)
      if (accompanies && last && playable([top, ...others])) top = undefined
    }
    if (top !== undefined) melody = top
    const rest = onset.midis.filter((midi) => midi !== top)
    const own = split.get(onset.notes)!
    // The left hand takes the lowest notes it can play, under middle C (unless it has them already); the
    // right hand the others.
    let reach = 0
    while (
      reach < rest.length &&
      (rest[reach] < MIDDLE_C || own.left.includes(rest[reach])) &&
      playable(rest.slice(0, reach + 1))
    )
      reach++
    const right = [...rest.slice(reach), ...(top === undefined ? [] : [top])].sort((a, b) => a - b)
    // Only towards the left hand (a chord too wide for it, a spread bass, keeps the split by register),
    // only under middle C (a chord of the right hand alone stays there), near the left hand's figure and
    // keeping a close chord of the right hand whole when the hands share the onset, and only when the right hand is
    // left with one note: a chord of the right hand under its melody stays whole.
    const moved = rest.slice(0, reach).filter((midi) => !own.left.includes(midi))
    // The whole onset moves (the hands do not share it): no octave under the melody, no chord torn.
    const whole = right.length === 0 && own.left.length === 0
    if (
      reach > 0 &&
      melody !== undefined &&
      rest[reach - 1] < melody &&
      right.length <= 1 &&
      !(
        !whole &&
        own.right.length > 1 &&
        span(own.right) <= CLOSE_CHORD &&
        moved.some((midi) => own.right.includes(midi))
      ) &&
      moved.every((midi) => midi < MIDDLE_C) &&
      (whole || moved.every((midi) => recent.some((other) => Math.abs(other - midi) <= FAMILIAR))) &&
      right.every((midi) => !own.left.includes(midi))
    ) {
      own.left = rest.slice(0, reach)
      own.right = right
    }
    if (own.left.length > 0) {
      figure.push(own.left)
      last = { midis: own.left, time: onset.time }
    }
  })
}

/** Shares the onsets between the hands by register, onset by onset. */
function splitByRegister(onsets: Onset[]): Map<Onset['notes'], Record<Hand, number[]>> {
  const result = new Map<Onset['notes'], Record<Hand, number[]>>()
  let right = 67
  let left = 48
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
  const single = (onset: Onset | undefined) => onset?.midis.length === 1
  // The last single note of the left hand: a line it plays, which the bottom of a chord may continue.
  let line: { midi: number; time: number } | undefined
  // The last chord of the right hand: a note it holds in its chords stays its own.
  let chord: number[] = []
  onsets.forEach((onset, i) => {
    const midis = onset.midis
    const split: Record<Hand, number[]> = { right: [], left: [] }
    // A run of quick single notes (an arpeggio over the keyboard): the hands keep the places they had
    // before it, so that the run changes hands once, where it crosses the middle between them.
    const previous = onsets[i - 1]
    const next = onsets[i + 1]
    const inRun =
      single(onset) &&
      ((single(previous) && onset.time - previous!.time < RUN_IOI) ||
        (single(next) && next!.time - onset.time < RUN_IOI))
    if (midis.length === 1) {
      const [midi] = midis
      // Below D3, a single note is for the left hand.
      const hand = midi < LEFT_BELOW ? 'left' : Math.abs(midi - right) <= Math.abs(midi - left) ? 'right' : 'left'
      split[hand].push(midi)
    } else if (midis.length > 1) {
      const top = midis[midis.length - 1]
      if (top < 60 && Math.abs(top - left) < Math.abs(top - right)) split.left.push(...midis)
      else
        for (const midi of midis) split[midi === top || (midi >= top - 12 && midi >= 55) ? 'right' : 'left'].push(midi)
      // A line of the left hand that climbs into the right hand's register goes on in the bottom of the chords
      // (Chopin, prelude op. 28 no. 6: B2 D3 F♯3 B3, then D4 and C♯4 struck with the chords F♯4 B4):
      // right after its last note, up to a fourth; later, by step, if the right hand's last chord did not have it.
      const [lowest] = midis
      const since = line ? onset.time - line.time : Infinity
      const step = line ? Math.abs(lowest - line.midi) : Infinity
      if (
        split.left.length === 0 &&
        ((since <= LINE_RECENT && step <= LINE_LEAP) ||
          (since <= LINE_GAP && step <= LINE_STEP && !chord.includes(lowest)))
      )
        split.left.push(split.right.shift()!)
    }
    if (split.right.length > 1) chord = split.right
    if (split.left.length === 1) line = { midi: split.left[0], time: onset.time }
    else if (split.left.length > 1) line = undefined
    if (!inRun) {
      if (split.right.length) right = mean(split.right)
      if (split.left.length) left = mean(split.left)
    }
    result.set(onset.notes, split)
  })
  return result
}

/** Single notes closer than this (seconds) make a run, shared between the hands by the places before it. */
const RUN_IOI = 0.15
/** The bottom of a chord continues a line of the left hand up to a fourth this long (seconds) after its last note… */
const LINE_RECENT = 0.6
const LINE_LEAP = 5
/** …or by step (a tone at most) up to this long, if the right hand's last chord did not have it. */
const LINE_GAP = 2
const LINE_STEP = 2
/** A single note below this (D3) goes to the left hand. */
const LEFT_BELOW = 50

/**
 * The placed onsets of one hand. A note lasts until the next one of its hand, or ends earlier on the
 * start or end of another onset, whichever is closest to its last note's end as played.
 */
function handNotes(
  placed: PlacedOnsets,
  midisOf: (onset: Onset) => number[],
  plan: GridPlan,
  endOf: (entry: Onset['notes'][number]) => number = (entry) => entry.note.start + entry.note.duration,
  simple = false,
  /** With `simple`: ticks where a note may also end (the attacks of the hand's other voice). */
  stops?: ReadonlySet<number>,
): TimedOnset[] {
  const all = placed.notes
  const own = all.flatMap((note, index) => (midisOf(note.onset).length ? [index] : []))
  return own.map((index, k) => {
    const note = all[index]
    const next = own[k + 1]
    const midis = new Set(midisOf(note.onset))
    const played = note.onset.notes.filter((entry) => midis.has(entry.note.midi!))
    let x = placed.tickAt(Math.max(...played.map(endOf)))
    if (simple) {
      // Keys struck again (in the melody) end the notes they held: the accompaniment chord ends where half
      // of its notes have been struck again (« Sursis » m. 12: F4 B4 E♭5 under the melody F4 B4 E♭5).
      const struck = new Set<number>()
      const again = all.slice(index + 1).find((other) => {
        for (const midi of other.onset.midis) if (midis.has(midi)) struck.add(midi)
        return struck.size * 2 >= midis.size
      })
      if (again && again.start < x) x = again.start
    }
    const last = next ?? all.length - 1
    const candidates = new Set<number>([note.end])
    for (let m = index + 1; m <= last; m++) candidates.add(all[m].start)
    for (let m = index; m < last; m++) candidates.add(all[m].end)
    if (next === undefined) {
      // After the last onset, also the beats up to the played end.
      for (let tick = all[all.length - 1].end; tick <= x + plan.window(tick).length;) {
        candidates.add(tick)
        tick = plan.window(tick).start + plan.window(tick).length
      }
    }
    const limit = next === undefined ? Infinity : all[next].start
    let points = [...candidates].filter((tick) => tick > note.start && tick <= limit)
    // An accompaniment voice ends on a beat or on its next note: simple values, not the notes of the other voice.
    const plain = points.filter((tick) => tick === limit || plan.window(tick).start === tick || stops?.has(tick))
    if (simple && plain.length > 0) points = plain
    const end = points.reduce((best, tick) => (Math.abs(tick - x) < Math.abs(best - x) ? tick : best))
    return { ...note, end }
  })
}

/** A bass note held at least this long (ticks: a beat) past the next onset of its hand makes a voice of its own. */
const BASS_HELD = QUARTER

/** Share of the held onsets of the right hand kept down a beat (`BASS_HELD`) from which they are a held bass. */
const HELD_SHARE = 0.25

/** Whether the held notes of a hand (`heldNotes`) are often held a beat or more past its next onset. */
function holdsBass(
  items: TimedOnset[],
  held: Map<Onset['notes'], Set<number>>,
  placed: PlacedOnsets,
  keyEnd: (entry: Onset['notes'][number]) => number,
): boolean {
  const long = items.filter((item, i) => {
    const next = items[i + 1]
    const midis = held.get(item.onset.notes)
    if (!next || !midis) return false
    const ends = item.onset.notes.filter((entry) => midis.has(entry.note.midi!)).map(keyEnd)
    return placed.tickAt(Math.max(...ends)) >= next.start + BASS_HELD
  })
  return long.length >= HELD_SHARE * held.size
}

/** A note held at least this long (ticks: a sixteenth) past the next attack of its hand is held under or over it. */
const SUSTAIN_TICKS = SIXTEENTH

/**
 * The notes of a hand that make a second voice: held by the finger (not the pedal) past the next attack
 * of the hand, and entirely below (a bass held under chords) or above (a held top note) every other
 * note of the hand that sounds meanwhile. The side found most often wins; the other notes stay in
 * the hand's main voice. Undefined when the hand plays one voice. André, FP-7, 10 Dec. 2026: F2 held
 * under dyads of the left hand, E2 under E3–B2.
 */
function heldNotes(
  items: TimedOnset[],
  midisOf: (onset: Onset) => number[],
  placed: PlacedOnsets,
  keyEnd: (entry: Onset['notes'][number]) => number,
): { side: 'lower' | 'upper'; notes: Map<Onset['notes'], Set<number>> } | undefined {
  const sustained = items.map((item, i) => {
    const next = items[i + 1]
    if (!next) return []
    return item.onset.notes.filter((entry) => {
      const midi = entry.note.midi
      if (midi === undefined || !midisOf(item.onset).includes(midi) || midisOf(next.onset).includes(midi)) return false
      return placed.tickAt(keyEnd(entry)) >= next.start + SUSTAIN_TICKS
    })
  })
  const marks: { notes: Onset['notes']; midi: number; side: 'lower' | 'upper' }[] = []
  items.forEach((item, i) => {
    const held = sustained[i]
    if (held.length === 0) return
    const heldMidis = held.map((entry) => entry.note.midi!)
    const end = Math.max(...held.map((entry) => placed.tickAt(keyEnd(entry))))
    const others = midisOf(item.onset).filter((midi) => !heldMidis.includes(midi))
    for (let j = i + 1; j < items.length && items[j].start < end - SUSTAIN_TICKS; j++) {
      others.push(...midisOf(items[j].onset))
    }
    if (others.length === 0) return
    const side =
      Math.max(...heldMidis) < Math.min(...others)
        ? 'lower'
        : Math.min(...heldMidis) > Math.max(...others)
          ? 'upper'
          : undefined
    if (side) for (const midi of heldMidis) marks.push({ notes: item.onset.notes, midi, side })
  })
  if (marks.length === 0) return undefined
  const lower = marks.filter((mark) => mark.side === 'lower').length
  const side = lower * 2 >= marks.length ? 'lower' : 'upper'
  const notes = new Map<Onset['notes'], Set<number>>()
  for (const mark of marks) {
    if (mark.side !== side) continue
    notes.set(mark.notes, (notes.get(mark.notes) ?? new Set()).add(mark.midi))
  }
  // The line of the held notes goes on: a single note above (or below) every note of the hand still
  // held when it is struck joins them (the melody between its held notes: André, FP-7, 10 Dec.).
  items.forEach((item, i) => {
    const mine = midisOf(item.onset)
    if (mine.length !== 1 || notes.has(item.onset.notes)) return
    const sounding = items
      .filter((other) => other.start < item.start)
      .flatMap((other) =>
        other.onset.notes
          .filter(
            (entry) =>
              midisOf(other.onset).includes(entry.note.midi!) &&
              placed.tickAt(keyEnd(entry)) > item.start + OUTER_RELEASE,
          )
          .map((entry) => entry.note.midi!),
      )
    // Alone (the other notes released): it goes on the line when the note before it was on it.
    const outer =
      sounding.length === 0
        ? i > 0 && notes.has(items[i - 1].onset.notes)
        : side === 'upper'
          ? sounding.every((midi) => midi < mine[0])
          : sounding.every((midi) => midi > mine[0])
    if (outer) notes.set(item.onset.notes, new Set(mine))
  })
  return { side, notes }
}

/**
 * The line of a hand (`melodyLine`, or `bassLine` for the left hand): the note of each onset on it.
 * Undefined when every onset of the hand is a single note on the line (one voice, nothing to separate).
 * `release`: where a note stops sounding for the line (the key for the melody, the pedal for the bass).
 */
function lineNotes(
  items: TimedOnset[],
  midisOf: (onset: Onset) => number[],
  placed: PlacedOnsets,
  release: (entry: Onset['notes'][number]) => number,
  find: (onsets: LineOnset[]) => (number | undefined)[] = melodyLine,
): Map<Onset['notes'], number> | undefined {
  const onsets: LineOnset[] = items.map((item) => {
    const mine = new Set(midisOf(item.onset))
    return {
      start: item.start,
      notes: item.onset.notes
        .filter((entry) => entry.note.midi !== undefined && mine.has(entry.note.midi))
        .map((entry) => ({
          midi: entry.note.midi!,
          ...(entry.note.velocity !== undefined ? { velocity: entry.note.velocity } : {}),
          release: placed.tickAt(release(entry)),
        })),
    }
  })
  const line = find(onsets)
  const notes = new Map<Onset['notes'], number>()
  items.forEach((item, i) => {
    if (line[i] !== undefined) notes.set(item.onset.notes, line[i])
  })
  const separate = items.some((item) => midisOf(item.onset).length > (notes.has(item.onset.notes) ? 1 : 0))
  return separate ? notes : undefined
}

/**
 * The two voices of a hand, a second voice only where it is needed: a note of the lower layer goes to
 * the upper one where that one is silent all along it, or joins in a chord a note of the upper layer
 * with the same start and end. What is left in the lower layer overlaps another rhythm of the hand.
 * André, FP-7, 13 Dec. 2026: the right hand's melody and chords were in voice 2 under a voice 1 of
 * hidden whole rests, because only its held top notes made voice 1.
 */
export function mergeLayers(upper: Span[], lower: Span[]): [Span[], Span[]] {
  const merged: Span[] = upper.map((span) => ({ ...span, pitches: [...(span.pitches ?? [])] }))
  const left: Span[] = []
  for (const span of lower) {
    const same = merged.find((other) => other.start === span.start && other.end === span.end)
    if (same) {
      const pitches = new Set([...(same.pitches ?? []), ...(span.pitches ?? [])])
      same.pitches = [...pitches].sort((a, b) => midiNumber(parsePitch(a)) - midiNumber(parsePitch(b)))
      if (span.graces?.length && !same.graces?.length) same.graces = span.graces
      continue
    }
    if (merged.some((other) => other.start < span.end && span.start < other.end)) left.push(span)
    else merged.push(span)
  }
  merged.sort((a, b) => a.start - b.start)
  return [merged, left]
}

/** "from 43.37 s to 50.43 s", "from 43.37 s", "up to 50.43 s". */
export function sectionText(from?: number, to?: number): string {
  if (from !== undefined && to !== undefined) return `from ${seconds(from)} to ${seconds(to)}`
  return from !== undefined ? `from ${seconds(from)}` : to !== undefined ? `up to ${seconds(to)}` : ''
}

/**
 * The onsets of a capture between two times (seconds), for writing a take in sections (André, 13 Dec.
 * 2026: a free rubato part, then a regular one from the middle). Notes keep their numbers; those still
 * sounding at `to` end there; a count-in only counts for a section from the start.
 */
export function captureSection(capture: Capture, from?: number, to?: number) {
  const windowed = from !== undefined || to !== undefined
  const start = from ?? 0
  const end = to ?? Infinity
  if (windowed && !(start >= 0 && end > start)) {
    throw new EngineError(`Invalid section of ${capture.id} (${sectionText(from, to)}): "from" must be before "to"`)
  }
  // An arpeggiated chord may begin a little before the time given.
  const SLACK = 0.03
  const notes = soundingNotes(capture).map((note) =>
    note.start < end && note.start + note.duration > end
      ? { ...note, duration: Math.round((end - note.start) * 1000) / 1000 }
      : note,
  )
  return {
    windowed,
    to: end,
    click: start > SLACK ? undefined : capture.click,
    onsets: (voice: Voice): Onset[] => {
      const all = groupOnsets(notes, voice, capture.click?.qpm)
      return windowed ? all.filter((onset) => onset.time >= start - SLACK && onset.time < end - SLACK) : all
    },
  }
}

/** A note still held less than this after another's attack is being released (legato), in ticks. */
const OUTER_RELEASE = SIXTEENTH_TRIPLET

/** The ornament of a single-note onset, with the trill's upper note when it is not the key's. */
function writtenOrnament(onset: Onset, pitches: string[], key: KeySignature, octave: number): Span['ornament'] {
  const ornament = onset.ornament
  if (!ornament || pitches.length !== 1) return undefined
  if (ornament.type !== 'trill') return { type: ornament.type }
  const above = diatonicStepAbove(parsePitch(pitches[0]), key.fifths)
  const upper = ornament.upper + 12 * octave
  const alter = above.alter + upper - midiNumber(above)
  if (alter === above.alter || Math.abs(alter) > 2) return { type: 'trill' }
  return { type: 'trill', auxiliary: formatPitch({ ...above, alter }) }
}

/** Ornaments and grace notes, told to the model: "c2 notes 25–33 (Eb5 F5 from 16.40 s) written as a trill on Eb5". */
function ornamentNotes(capture: Capture, onsets: Onset[], key: KeySignature): string[] {
  const name = (midi: number | undefined) => (midi === undefined ? 'sound' : formatPitch(spellMidi(midi, key)))
  const numbers = (list: number[]) =>
    list.length === 1 ? `note ${list[0]}` : `notes ${Math.min(...list)}–${Math.max(...list)}`
  const notes: string[] = []
  for (const onset of onsets) {
    const main = onset.notes[0]
    if (onset.ornament && main) {
      const all = [main, ...(onset.folded ?? [])]
      const played = [...new Set(all.map((entry) => entry.note.midi))].map(name).join(' ')
      const kind = onset.ornament.type === 'trill' ? 'a trill' : `a ${onset.ornament.type}`
      notes.push(
        `${capture.id} ${numbers(all.map((entry) => entry.number))} (${played} from ` +
          `${seconds(onset.ornament.from)}) ` +
          `written as ${kind} on ${name(main.note.midi)}`,
      )
    }
    for (const grace of onset.graces ?? []) {
      notes.push(
        `${capture.id} note ${grace.number} (${name(grace.note.midi)} at ${seconds(grace.note.start)}) written as a ` +
          `grace note before ${name(onset.midis.at(-1))}`,
      )
    }
  }
  return notes
}

export function renderCapture(options: RenderOptions): Rendered {
  const { capture, timeline, anchor, keep } = options
  const section = captureSection(capture, options.from, options.to)
  const onsets = section.onsets(options.voice ?? 'all')
  if (onsets.length === 0) {
    if (section.windowed)
      throw new EngineError(
        `${capture.id} has no note ${sectionText(options.from, options.to)}: ${capture.notes.length} notes in ${seconds(capture.duration)}`,
      )
    throw new EngineError(`${capture.id} is empty: nothing was heard`)
  }
  if (keep !== 'rhythm' && onsets.some((onset) => onset.midis.length === 0)) {
    throw new EngineError(
      `${capture.id} is a rhythm without pitches: use keep "rhythm" with pitches, or apply_rhythm on existing notes`,
    )
  }
  if (keep === 'rhythm' && !options.sequence?.length) {
    throw new EngineError('keep "rhythm" needs pitches: give the pitches to play in this rhythm')
  }
  const plan = new GridPlan(options.grid, timeline)
  const octave = options.octave ?? 0
  if (!Number.isInteger(octave) || Math.abs(octave) > 4) throw new EngineError(`Invalid octave shift ${octave}`)
  // Black keys spelled in the capture's likely key when it is clearly not the score's.
  const keyAt = (tick: number) => spellingKey(capture, timeline.meter(timeline.locate(tick).index).key)
  if (options.hand && keep !== 'both')
    throw new EngineError('chords "split" keeps the notes as played: use keep "both"')
  // Shared between the hands once the onsets are placed (the melody line is found in ticks).
  let hands: Map<Onset['notes'], Record<Hand, number[]>> | undefined
  const handMidis = (onset: Onset) => hands?.get(onset.notes)?.[options.hand!] ?? onset.midis
  // The notes written: the hand's, then those of one of its voices.
  let layerMidis = handMidis
  const names = (onset: Onset, index: number, tick: number): string[] =>
    keep === 'rhythm'
      ? options.sequence![index % options.sequence!.length]
      : layerMidis(onset).map((midi) => {
          const shifted = midi + 12 * octave
          if (shifted < 0 || shifted > 127) throw new EngineError(`Octave shift ${octave} goes out of the MIDI range`)
          return formatPitch(spellMidi(shifted, keyAt(tick)))
        })

  const warnings: string[] = []
  const firstName = (onset: Onset) =>
    onset.midis.length ? formatPitch(spellMidi(onset.midis.at(-1)!, keyAt(anchor))) : undefined
  for (const onset of onsets) {
    for (const { note, number } of onset.notes) {
      if (note.confidence >= 0.5 || keep === 'rhythm') continue
      const name = note.midi !== undefined ? formatPitch(spellMidi(note.midi, keyAt(anchor))) : undefined
      const alt = note.alt !== undefined ? formatPitch(spellMidi(note.alt, keyAt(anchor))) : undefined
      warnings.push(
        `${capture.id} note ${number} (${name ?? 'sound'} at ${seconds(note.start)}) is uncertain` +
          (alt ? `: it may be ${alt}` : ''),
      )
    }
  }

  if (keep !== 'rhythm') warnings.push(...ornamentNotes(capture, onsets, keyAt(anchor)))

  const spans: Span[] = []
  let tuplets: TupletWindow[] = []
  let regionStart: number
  let regionEnd: number
  let qpm: number | undefined
  let tempo: Rendered['tempo']
  let range: [number, number] | undefined
  let measures: number[] | undefined
  let count: number
  let tripletBeats = 0
  let layers: 1 | 2 = 1
  let heldLayer: 1 | 2 | undefined
  // When the key was released (the pedal aside): a held voice ends there.
  const keyEnd = (entry: Onset['notes'][number]) => {
    const played = capture.notes[entry.number - 1]
    return Math.min(section.to, played ? played.start + played.duration : entry.note.start + entry.note.duration)
  }

  if (keep === 'pitches') {
    const spec = plan.spec
    if (spec.kind === 'auto') {
      throw new EngineError('keep "pitches" writes every note with the same value: give a grid such as "eighth"')
    }
    const step = spec.kind === 'binary' ? spec.step : spec.unit
    if (spec.kind === 'ternary' && plan.window(anchor).start !== anchor) {
      throw new EngineError(`Triplets must start on a beat: write ${capture.id} on a beat`)
    }
    onsets.forEach((onset, index) => {
      const start = anchor + index * step
      spans.push({ start, end: start + step, pitches: names(onset, index, start) })
    })
    regionStart = anchor
    regionEnd = anchor + onsets.length * step
    if (spec.kind === 'ternary') {
      const window = plan.window(regionEnd - 1)
      if (regionEnd < window.start + window.length) {
        spans.push({ start: regionEnd, end: window.start + window.length })
        regionEnd = window.start + window.length
      }
      for (let tick = regionStart; tick < regionEnd; tick = plan.window(tick).start + plan.window(tick).length) {
        tuplets.push(plan.window(tick))
      }
    }
    count = onsets.length
  } else {
    const placed = placeOnsets(onsets, {
      plan,
      anchor,
      qpm: options.qpm ?? (options.time === 'cadenza' ? cadenzaQpm(onsets) : undefined),
      click: options.qpm === undefined && !options.time ? section.click : undefined,
      free: options.time === 'free',
      steady: options.time === 'cadenza',
      time: section.windowed ? estimateTimeOf(onsets) : estimateTime(capture),
      taps: capture.kind === 'rhythm',
      label: (onset) => onsetLabel(capture, onset, firstName(onset)),
      ...(options.hand && !options.wholeHand
        ? {
            left: (list, tickAt) => {
              const split = splitHands(
                list.map((entry) => entry.onset),
                {
                  start: new Map(list.map((entry) => [entry.onset.notes, entry.start])),
                  release: (entry) => tickAt(keyEnd(entry)),
                },
              )
              return (onset) => split.get(onset.notes)?.left ?? []
            },
          }
        : {}),
    })
    warnings.push(...placed.warnings)
    qpm = placed.qpm
    // A cadenza's tempo is the engine's choice unless one was given.
    tempo = options.time === 'cadenza' && options.qpm === undefined ? 'estimated' : placed.tempo
    range = placed.range
    measures = placed.measures
    if (options.hand && !options.wholeHand) {
      const { left } = placed
      hands = left
        ? new Map(
            placed.notes.map(({ onset }) => {
              const low = left.get(onset.notes) ?? []
              return [onset.notes, { left: low, right: onset.midis.filter((midi) => !low.includes(midi)) }]
            }),
          )
        : splitHands(onsets, {
            start: new Map(placed.notes.map((note) => [note.onset.notes, note.start])),
            release: (entry) => placed.tickAt(keyEnd(entry)),
          })
    }
    const timed = hands ? handNotes(placed, handMidis, plan) : placed.notes
    if (timed.length === 0) throw new EngineError(`${capture.id} has no note for the ${options.hand} hand`)
    // The notes of a list of timed onsets, as spans (pitches from `midisOf`).
    const noteSpans = (list: TimedOnset[], midisOf: (onset: Onset) => number[]): Span[] => {
      layerMidis = midisOf
      return list.map((note, index) => {
        const pitches = names(note.onset, index, note.start)
        const ornament = keep === 'rhythm' ? undefined : writtenOrnament(note.onset, pitches, keyAt(note.start), octave)
        const graces = keep === 'rhythm' ? [] : gracesOf(note.onset, midisOf, note.start)
        return {
          start: note.start,
          end: note.end,
          pitches,
          ...(ornament ? { ornament } : {}),
          ...(graces.length ? { graces } : {}),
        }
      })
    }
    // Grace notes go with the top note of the hand nearest to them (on its layer), before it.
    const gracesOf = (onset: Onset, midisOf: (onset: Onset) => number[], tick: number): string[] => {
      const own = midisOf(onset)
      const hand = handMidis(onset)
      if (!onset.graces?.length || own.length === 0 || !own.includes(Math.max(...hand))) return []
      const nearest = (midi: number) => {
        if (!hands) return true
        const split = hands.get(onset.notes)!
        const distance = (list: number[]) => Math.min(...list.map((other) => Math.abs(other - midi)), Infinity)
        const mine = distance(split[options.hand!])
        const other = distance(split[options.hand === 'right' ? 'left' : 'right'])
        return mine < other || (mine === other && options.hand === 'right') || other === Infinity
      }
      return onset.graces
        .filter(({ note }) => note.midi !== undefined && nearest(note.midi))
        .map(({ note }) => formatPitch(spellMidi(note.midi! + 12 * octave, keyAt(tick))))
    }
    let held = hands ? heldNotes(timed, handMidis, placed, keyEnd) : undefined
    // Right hand, without a bass really held under the others: its melodic line makes the upper voice. Keys
    // let go a little late are legato, not a bass (André, 23 Dec. 2026: E♭4 released after A♭4, taken for
    // a held voice, left F4 written over it).
    const heldUnder = held?.side === 'lower' && holdsBass(timed, held.notes, placed, keyEnd)
    const line = options.hand === 'right' && !heldUnder ? lineNotes(timed, handMidis, placed, keyEnd) : undefined
    // Left hand, without a top note held over the others: its bass line, held by the finger, makes the
    // lower voice; the notes above it (figuration, inner notes) the upper one, each until the next.
    const bass =
      options.hand === 'left' && held?.side !== 'upper'
        ? lineNotes(timed, handMidis, placed, (entry) => entry.note.start + entry.note.duration, bassLine)
        : undefined
    let written: Span[]
    if (bass && options.layer) {
      const midisOf = (layer: 1 | 2) => (onset: Onset) =>
        handMidis(onset).filter((midi) => (bass.get(onset.notes) === midi) === (layer === 2))
      // A bass note held by the finger less than a beat past the next onset of the hand ends there: it
      // needs no voice of its own (« Sursis » m. 4: D♭2 held a quarter under A♭2 on the second eighth).
      const stops = new Set(timed.map((item) => item.start))
      const ofLayer = (layer: 1 | 2) => {
        let notes = handNotes(placed, midisOf(layer), plan, layer === 2 ? keyEnd : undefined, true, stops)
        if (layer === 1) {
          // The figuration, held by the pedal, ends at the next attack of the hand, the bass's too: it would
          // otherwise cover the next bass (« Test O & F » m. 19: E♭3 over B♭2 on the fourth beat).
          notes = notes.map((note) => {
            const next = timed.find((item) => item.start > note.start)
            return next && next.start < note.end ? { ...note, end: next.start } : note
          })
        } else {
          notes = notes.map((note) => {
            const next = timed.find((item) => item.start > note.start)
            const midi = bass.get(note.onset.notes)!
            const release = Math.max(...note.onset.notes.filter((entry) => midi === entry.note.midi).map(keyEnd))
            // Nor does one under which the hand next plays lower: it is the next bass, the finger only
            // left legato (« Test O & F » m. 19: B♭2 on the fourth beat, then G♭2).
            const lower = next !== undefined && handMidis(next.onset).some((other) => other < midi)
            return next && (lower || placed.tickAt(release) < next.start + BASS_HELD)
              ? { ...note, end: next.start }
              : note
          })
        }
        return noteSpans(notes, midisOf(layer))
      }
      const [upper, lower] = mergeLayers(ofLayer(1), ofLayer(2))
      if (lower.length > 0) {
        layers = 2
        heldLayer = 2
      }
      written = options.layer === 2 ? lower : upper
    } else if (line && options.layer) {
      const midisOf = (layer: 1 | 2) => (onset: Onset) =>
        handMidis(onset).filter((midi) => (line.get(onset.notes) === midi) === (layer === 1))
      const melody = new Map(handNotes(placed, midisOf(1), plan).map((note) => [note.onset.notes, note.end]))
      const ofLayer = (layer: 1 | 2) => {
        const notes = handNotes(placed, midisOf(layer), plan, undefined, layer === 2)
        if (layer === 1) return noteSpans(notes, midisOf(1))
        // Notes struck with a melody note and released by the next one are its chord, not a voice under it:
        // only the pedal prolongs them (André, 23 Dec. 2026: D♭4 under E♭4, then D♭4 alone).
        const joined = notes.map((note) => {
          const end = melody.get(note.onset.notes)
          if (end === undefined || end >= note.end) return note
          const release = Math.max(
            ...note.onset.notes.filter((entry) => midisOf(2)(note.onset).includes(entry.note.midi!)).map(keyEnd),
          )
          return placed.tickAt(release) < end + SUSTAIN_TICKS ? { ...note, end } : note
        })
        return noteSpans(joined, midisOf(2))
      }
      const [upper, lower] = mergeLayers(ofLayer(1), ofLayer(2))
      if (lower.length > 0) {
        layers = 2
        heldLayer = 2
      }
      written = options.layer === 2 ? lower : upper
    } else if (held && options.layer) {
      heldLayer = held.side === 'lower' ? 2 : 1
      const ofLayer = (layer: 1 | 2) => {
        const wantHeld = layer === heldLayer
        const midisOf = (onset: Onset) =>
          handMidis(onset).filter((midi) => (held.notes.get(onset.notes)?.has(midi) ?? false) === wantHeld)
        return noteSpans(handNotes(placed, midisOf, plan, wantHeld ? keyEnd : undefined), midisOf)
      }
      const [upper, lower] = mergeLayers(ofLayer(1), ofLayer(2))
      if (lower.length > 0) layers = 2
      else heldLayer = undefined
      written = options.layer === 2 ? lower : upper
    } else {
      // One voice for the hand (voice 4 is the last of the staff: the held notes stay in it).
      if (held || line || bass) layers = 2
      written = noteSpans(timed, handMidis)
    }
    if (written.length === 0) throw new EngineError(`${capture.id} has no note for the ${options.hand} hand`)
    count = written.length
    const ternaryWindows = (tick: number) => {
      const window = plan.window(tick)
      return plan.spec.kind === 'ternary' || placed.ternary.has(window.start) ? window : undefined
    }
    regionStart = written[0].start
    const startWindow = ternaryWindows(regionStart)
    if (startWindow && startWindow.start < regionStart) regionStart = startWindow.start
    let cursor = regionStart
    for (const span of written) {
      if (span.start > cursor) spans.push({ start: cursor, end: span.start })
      spans.push(span)
      cursor = span.end
    }
    regionEnd = cursor
    const endWindow = ternaryWindows(regionEnd - 1)
    if (endWindow && regionEnd < endWindow.start + endWindow.length) {
      spans.push({ start: regionEnd, end: endWindow.start + endWindow.length })
      regionEnd = endWindow.start + endWindow.length
    }
    for (let tick = regionStart; tick < regionEnd;) {
      const window = ternaryWindows(tick)
      const next = plan.window(tick)
      if (window) tuplets.push(window)
      tick = next.start + next.length
    }
    tripletBeats = plan.spec.kind === 'auto' ? placed.ternary.size : 0
  }
  tuplets = tuplets.filter((window, index) => tuplets.findIndex((other) => other.start === window.start) === index)
  const notes = spell(spans, timeline, tuplets)
  const click = section.click?.qpm
  const drifted = tempo === 'click' && click !== undefined && Math.round(qpm!) !== Math.round(click)
  return {
    notes,
    spans,
    regionStart,
    regionEnd,
    count,
    qpm,
    tempo,
    ...(drifted ? { clickQpm: click } : {}),
    ...(range && Math.round(range[0]) !== Math.round(range[1]) ? { range } : {}),
    ...(measures ? { measures } : {}),
    tripletBeats,
    ...(options.hand ? { layers, ...(heldLayer ? { heldLayer } : {}) } : {}),
    warnings,
  }
}
